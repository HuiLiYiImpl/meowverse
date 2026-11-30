#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { loadConfig } from '../server/config.js';
import { ENCODING_VERSION, SUBJECT_MAX_EDGE, THUMB_MAX_EDGE, encodeCatImages,
  isLosslessWebp, saveCatImages, sha256 } from '../server/cat-images.js';
import { StateStore } from '../server/state-store.js';

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--dry-run')) {
  console.error('Usage: node scripts/compress-existing-cats.mjs [--dry-run]');
  process.exit(2);
}
const dryRun = args.includes('--dry-run');
const { catsCacheDir, dbPath } = loadConfig();
if (fs.existsSync(dbPath)) JSON.parse(fs.readFileSync(dbPath, 'utf8'));
const ready = new Map();
let before = 0, after = 0, changes = 0, skipped = 0, failed = 0;

if (fs.existsSync(catsCacheDir)) {
  const dirs = fs.readdirSync(catsCacheDir, { withFileTypes: true }).filter(entry => entry.isDirectory());
  for (const { name } of dirs.sort((left, right) => left.name.localeCompare(right.name))) {
    const folder = path.join(catsCacheDir, name);
    const legacyName = ['webp', 'png', 'jpg', 'jpeg'].map(ext => `subject.${ext}`)
      .find(file => fs.existsSync(path.join(folder, file)));
    if (!legacyName) continue;
    try {
      const metaPath = path.join(folder, 'metadata.json');
      const previous = fs.existsSync(metaPath)
        ? JSON.parse(fs.readFileSync(metaPath, 'utf8'))
        : { collectorId: name, assetVersion: '1', files: {} };
      const inputName = previous.files?.subject || legacyName;
      const input = fs.readFileSync(path.join(folder, inputName));
      const dimensions = await sharp(input).metadata();
      const thumbPath = path.join(folder, 'thumbnail.webp');
      const thumb = fs.existsSync(thumbPath) ? fs.readFileSync(thumbPath) : null;
      const thumbnailMeta = thumb ? await sharp(thumb).metadata() : null;
      const current = previous.encodingVersion === ENCODING_VERSION &&
        inputName === 'subject.webp' && !isLosslessWebp(input) &&
        Math.max(dimensions.width, dimensions.height) <= SUBJECT_MAX_EDGE && input.length < 100_000 &&
        previous.width === dimensions.width && previous.height === dimensions.height &&
        thumb && !isLosslessWebp(thumb) && Math.max(thumbnailMeta.width, thumbnailMeta.height) <= THUMB_MAX_EDGE &&
        sha256(input) === previous.fileHashes?.['subject.webp'] && sha256(thumb) === previous.fileHashes?.['thumbnail.webp'];
      before += input.length;
      const size = `${dimensions.width}x${dimensions.height} ${input.length} B`;
      if (current) {
        after += input.length;
        skipped++;
        ready.set(previous.collectorId || name, previous);
        console.log(`${name} ${size} [already optimized]`);
        continue;
      }
      const encoded = await encodeCatImages(input, previous);
      const next = { ...previous, collectorId: previous.collectorId || name,
        sourceSha256: previous.sourceSha256 || sha256(input) };
      if (!dryRun) ready.set(next.collectorId, saveCatImages(folder, encoded, next));
      const { width, height } = encoded.inspection;
      console.log(`${name} ${size} -> ${width}x${height} ${encoded.subject.length} B${dryRun ? ' [estimate]' : ''}`);
      after += encoded.subject.length;
      changes++;
    } catch (error) {
      console.error(`${name}: ${error.message}`);
      failed++;
    }
  }
}

if (!dryRun && ready.size && fs.existsSync(dbPath)) new StateStore(dbPath).syncCachedAssets(ready);
console.log(JSON.stringify({ dryRun, changes, skipped, failed, subjectBytesBefore: before, subjectBytesAfter: after }));
if (failed) process.exitCode = 1;
