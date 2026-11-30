/** Local cache for collector subjects, thumbnails, and their provenance. */

import fs from 'node:fs';
import path from 'node:path';
import { CollectorError } from './collector-client.js';
import { ENCODING_VERSION, encodeCatImages, saveCatImages, sha256, writeAtomic } from './cat-images.js';

export function sanitizeFolderId(rawId) {
  const id = String(rawId || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
  return id === '.' || id === '..' ? '_' + id : id;
}

function detectImageFormat(buffer) {
  if (buffer.length < 16) return null;
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpg';
  return null;
}

export class AssetCache {
  constructor(catsCacheDir) {
    this.catsCacheDir = catsCacheDir;
    this.pending = new Map();
    this.encoding = new Map();
    this.bySourceHash = new Map();
    this.active = 0;
    this.waiters = [];
    fs.mkdirSync(this.catsCacheDir, { recursive: true });
    for (const entry of fs.readdirSync(catsCacheDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const meta = this.readMetadata(entry.name);
      if (meta?.sourceSha256 && this.hasEncodedFiles(entry.name, meta)) {
        this.bySourceHash.set(meta.sourceSha256, { id: entry.name, meta });
      }
    }
  }

  getFolder(collectorId) {
    return path.join(this.catsCacheDir, sanitizeFolderId(collectorId));
  }

  readMetadata(collectorId) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.getFolder(collectorId), 'metadata.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  hasEncodedFiles(id, meta) {
    return meta?.encodingVersion === ENCODING_VERSION &&
      ['subject.webp', 'thumbnail.webp'].every(name => meta.fileHashes?.[name] &&
        fs.existsSync(path.join(this.getFolder(id), name)));
  }

  async withSlot(worker) {
    if (this.active >= 3) await new Promise(resolve => this.waiters.push(resolve));
    else this.active++;
    try {
      return await worker();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    }
  }

  async ensureCached(item, stableId, collectorClient) {
    const key = sanitizeFolderId(item.collectorId);
    const pending = this.pending.get(key);
    if (pending) {
      const metadata = await pending;
      if (metadata.assetVersion === item.version) return metadata;
      return this.ensureCached(item, stableId, collectorClient);
    }

    const current = this.readMetadata(key);
    if (current?.assetVersion === item.version && this.hasEncodedFiles(key, current)) return current;
    const job = this.withSlot(() => this.prepare(item, stableId, collectorClient));
    this.pending.set(key, job);
    try {
      return await job;
    } finally {
      this.pending.delete(key);
    }
  }

  async downloadSubject(item, client) {
    const candidates = [item.images.webp, item.images.png, item.images.jpg].filter(Boolean);
    if (candidates.length === 0) {
      throw new CollectorError('MISSING_IMAGE_PATH', 502, '工坊素材无可用图片');
    }
    let lastError = null;
    for (const url of candidates) {
      try {
        return (await client.downloadImage(url)).buffer;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  async prepare(item, stableId, client) {
    const id = item.collectorId;
    const folder = this.getFolder(id);
    const existing = this.readMetadata(id);
    const cached = existing?.assetVersion === item.version && existing.files?.subject
      ? this.resolveCachedFile(id, existing.files.subject, existing) : null;
    const local = cached && fs.existsSync(cached.fullPath) ? cached : null;
    const input = local ? fs.readFileSync(local.fullPath) : await this.downloadSubject(item, client);
    if (!detectImageFormat(input)) throw new CollectorError('CORRUPT_IMAGE', 502, '工坊素材格式校验失败');

    fs.mkdirSync(folder, { recursive: true });
    const sourceSha256 = local ? existing.sourceSha256 || existing.sha256 || sha256(input) : sha256(input);
    const metadata = {
      collectorId: id, stableId, stars: item.stars, sources: item.sources,
      artStyle: item.artStyle || existing?.artStyle || null,
      hasAlpha: typeof item.hasAlpha === 'boolean' ? item.hasAlpha : existing?.hasAlpha ?? null,
      downloadedAt: local ? existing.downloadedAt : new Date().toISOString(),
      assetVersion: item.version, sourceSha256,
      files: { lossless: local ? existing.files.lossless : null },
    };
    let job = this.encoding.get(sourceSha256);
    if (!job) {
      const reused = this.bySourceHash.get(sourceSha256);
      if (reused && this.hasEncodedFiles(reused.id, reused.meta)) {
        const previous = this.getFolder(reused.id);
        job = Promise.resolve({
          subject: fs.readFileSync(path.join(previous, 'subject.webp')),
          thumbnail: fs.readFileSync(path.join(previous, 'thumbnail.webp')),
          inspection: {
            width: reused.meta.width, height: reused.meta.height,
            hasTransparency: reused.meta.hasTransparency, alphaBBox: reused.meta.alphaBBox,
            hasAlpha: typeof reused.meta.hasAlpha === 'boolean' ? reused.meta.hasAlpha : Boolean(reused.meta.hasTransparency),
            artStyle: reused.meta.artStyle || (reused.meta.hasTransparency === false ? 'full_art' : 'cutout'),
          },
        });
      } else {
        job = encodeCatImages(input, local ? existing : null, {
          artStyle: item.artStyle || null,
          hasAlpha: typeof item.hasAlpha === 'boolean' ? item.hasAlpha : null,
        });
      }
      this.encoding.set(sourceSha256, job);
    }

    try {
      const encoded = await job;
      if (String(process.env.CACHE_LOSSLESS_PNG).toLowerCase() === 'true' && !local &&
          item.images.png && item.images.webp && item.images.png.href !== item.images.webp.href) {
        try {
          const backup = (await client.downloadImage(item.images.png)).buffer;
          if (detectImageFormat(backup) === 'png') {
            metadata.files.lossless = 'subject_lossless.png';
            writeAtomic(path.join(folder, metadata.files.lossless), backup);
          }
        } catch {
          // An optional original does not block availability of the two WebP variants.
        }
      }
      const saved = saveCatImages(folder, encoded, metadata);
      this.bySourceHash.set(sourceSha256, { id, meta: saved });
      return saved;
    } catch (error) {
      if (error instanceof CollectorError) throw error;
      throw new CollectorError('CORRUPT_IMAGE', 502, '工坊素材转码失败：' + error.message);
    } finally {
      if (this.encoding.get(sourceSha256) === job) this.encoding.delete(sourceSha256);
    }
  }

  resolveCachedFile(collectorId, filename, metadata = this.readMetadata(collectorId)) {
    if (!/^(?:subject(?:_lossless)?|thumbnail)\.(?:webp|png|jpe?g)$/.test(filename)) return null;
    const fullPath = path.join(this.getFolder(collectorId), filename);
    const ext = path.extname(filename).slice(1);
    const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
    return { fullPath, mime, hash: metadata?.fileHashes?.[filename] };
  }
}
