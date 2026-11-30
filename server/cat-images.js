import crypto from 'node:crypto';
import fs from 'node:fs';
import sharp from 'sharp';
import { CollectorError } from './collector-client.js';

export const ENCODING_VERSION = 1;
export const SUBJECT_MAX_EDGE = 960;
export const THUMB_MAX_EDGE = 320;
export const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

export function writeAtomic(filename, contents) {
  const temp = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx' });
    fs.renameSync(temp, filename);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function isLosslessWebp(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return false;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    if (buffer.toString('ascii', offset, offset + 4) === 'VP8L') return true;
    const size = buffer.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
  }
  return false;
}

function inspectAlpha(data, width, height) {
  let left = width, top = height, right = -1, bottom = -1, transparent = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha < 20) transparent++;
      if (alpha <= 38) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) throw new CollectorError('EMPTY_SUBJECT_ALPHA', 502, '下载的透明猫咪素材缺少有效主体像素');
  const hasTransparency = transparent / (width * height) > 0.04;
  const ratio = (n, size) => Number((n / size).toFixed(4));
  return {
    width, height, hasTransparency,
    alphaBBox: {
      xMin: ratio(left, width), yMin: ratio(top, height),
      xMax: ratio(right + 1, width), yMax: ratio(bottom + 1, height),
      hasTransparency,
    },
  };
}

const fit = (max) => ({ width: max, height: max, fit: 'inside', withoutEnlargement: true });
const subjectOptions = { lossless: false, quality: 82, alphaQuality: 90, effort: 5, smartSubsample: true };
const thumbnailOptions = { lossless: false, quality: 76, alphaQuality: 84, effort: 4 };

export async function encodeCatImages(buffer, previous = null, options = {}) {
  // Decode the source once. Both WebP encoders reuse these oriented RGBA pixels.
  const pixels = await sharp(buffer, { failOn: 'error' })
    .rotate().resize(fit(SUBJECT_MAX_EDGE)).toColourspace('srgb').ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height } = pixels.info;
  const pipeline = () => sharp(pixels.data, { raw: { width, height, channels: 4 } });
  const inspection = inspectAlpha(pixels.data, width, height);
  if (previous?.alphaBBox) {
    inspection.alphaBBox = previous.alphaBBox;
    inspection.hasTransparency = previous.hasTransparency ?? previous.alphaBBox.hasTransparency;
  }
  const explicitOpaque = options?.artStyle === 'full_art' || options?.hasAlpha === false;
  if (explicitOpaque) {
    inspection.hasTransparency = false;
    inspection.alphaBBox = { ...inspection.alphaBBox, hasTransparency: false };
  }
  const hasAlpha = Boolean(inspection.hasTransparency);
  inspection.hasAlpha = hasAlpha;
  inspection.artStyle = options?.artStyle || (hasAlpha ? 'cutout' : 'full_art');

  const encodeSubject = (edge, quality, alphaQuality) => pipeline()
    .resize(fit(edge)).webp({ ...subjectOptions, quality, alphaQuality })
    .toBuffer({ resolveWithObject: true });

  const [initial, preview] = await Promise.all([
    pipeline().webp(subjectOptions).toBuffer({ resolveWithObject: true }),
    pipeline().resize(fit(THUMB_MAX_EDGE)).webp(thumbnailOptions).toBuffer(),
  ]);
  // Full-art opaque photos carry detailed backgrounds (e.g., 5-star JPEG URs), so grant a slightly
  // roomier byte budget (~220 KB) to preserve crispness while cutouts stay under 100 KB.
  const byteBudget = hasAlpha ? 100_000 : 220_000;
  let subject = initial;
  for (const [edge, quality, alpha] of [
    [960, 76, 90], [960, 70, 88], [960, 64, 86],
    [840, 72, 88], [720, 72, 88], [600, 70, 86], [480, 68, 84], [320, 64, 82], [240, 64, 82],
  ]) {
    if (subject.data.length < byteBudget) break;
    subject = await encodeSubject(edge, quality, alpha);
  }
  // A downshifted subject remains on the same canvas ratio. Match its integer rounding.
  const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(subject.info.width, subject.info.height));
  const thumbnail = subject.info.width === width && subject.info.height === height
    ? preview
    : pipeline().resize({
      width: Math.max(1, Math.round(subject.info.width * scale)),
      height: Math.max(1, Math.round(subject.info.height * scale)),
      fit: 'fill',
    }).webp(thumbnailOptions).toBuffer();
  return {
    subject: subject.data,
    thumbnail: await thumbnail,
    inspection: { ...inspection, width: subject.info.width, height: subject.info.height },
  };
}

export function saveCatImages(folder, encoded, originalMetadata) {
  const fileHashes = { 'subject.webp': sha256(encoded.subject), 'thumbnail.webp': sha256(encoded.thumbnail) };
  const metadata = {
    ...originalMetadata,
    ...encoded.inspection,
    sha256: fileHashes['subject.webp'],
    fileHashes,
    encodingVersion: ENCODING_VERSION,
    files: {
      ...originalMetadata.files,
      subject: 'subject.webp', subjectMime: 'image/webp',
      thumbnail: 'thumbnail.webp', thumbnailMime: 'image/webp',
    },
  };
  writeAtomic(`${folder}/subject.webp`, encoded.subject);
  writeAtomic(`${folder}/thumbnail.webp`, encoded.thumbnail);
  writeAtomic(`${folder}/metadata.json`, JSON.stringify(metadata, null, 2));
  return metadata;
}
