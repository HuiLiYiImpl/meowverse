/**
 * Server configuration loader (.env + process.env).
 * Keeps CAT_COLLECTOR_TOKEN strictly server-side; NEVER disables TLS certificate verification.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function maskToken(token) {
  if (!token) return '[UNSET]';
  if (token.length <= 6) return '***';
  return `***${token.slice(-4)}`;
}

export function loadConfig(overrides = {}) {
  loadDotEnv(path.join(PROJECT_ROOT, '.env'));

  const env = { ...process.env, ...overrides };

  let baseUrl = (env.CAT_COLLECTOR_BASE_URL || 'https://111.230.235.242/cats/integration/v1/').trim();
  if (!baseUrl.endsWith('/')) baseUrl += '/';

  // Validate URL scheme (allow https:, or localhost/127.0.0.1 http: strictly for local testing)
  const parsed = new URL(baseUrl);
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error(`Unsafe CAT_COLLECTOR_BASE_URL protocol: ${parsed.protocol}`);
  }

  let caCert = null;
  if (env.CAT_COLLECTOR_CA_CERT_PATH) {
    const caPath = path.resolve(PROJECT_ROOT, env.CAT_COLLECTOR_CA_CERT_PATH);
    if (fs.existsSync(caPath)) {
      caCert = fs.readFileSync(caPath, 'utf8');
    }
  }

  const allowedLicenses = (
    env.ALLOWED_LICENSES ||
    'CC0,CC-BY,CC BY,CC BY-SA,CC-BY-SA,CC BY-NC,CC-BY-NC,PUREPNG,PUBLIC DOMAIN,PD,MIT,UNSPLASH,PEXELS,PIXABAY'
  )
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  const r1 = Number(env.R_STAR_1_WEIGHT ?? 0.5);
  const r2 = Number(env.R_STAR_2_WEIGHT ?? 0.5);

  const rawPityLimit = Number(env.UR_PITY_LIMIT);
  const urPityLimit =
    Number.isFinite(rawPityLimit) && rawPityLimit >= 1 && rawPityLimit <= 500
      ? Math.floor(rawPityLimit)
      : 80;
  const rawSoftStart = Number(env.UR_SOFT_PITY_START);
  const urSoftPityStart =
    urPityLimit <= 1
      ? 1
      : Number.isFinite(rawSoftStart) && rawSoftStart >= 1 && rawSoftStart < urPityLimit
        ? Math.floor(rawSoftStart)
        : Math.max(1, Math.min(urPityLimit - 1, Math.round(urPityLimit * 0.625)));

  const storageDir = env.STORAGE_DIR
    ? path.resolve(PROJECT_ROOT, env.STORAGE_DIR)
    : path.join(PROJECT_ROOT, 'storage');

  return {
    port: Number(env.PORT || 8765),
    host: env.HOST || '127.0.0.1',
    collectorBaseUrl: baseUrl,
    collectorOrigin: parsed.origin,
    collectorToken: (env.CAT_COLLECTOR_TOKEN || '').trim(),
    collectorCaCert: caCert,
    timeoutMs: Math.max(1000, Number(env.CAT_COLLECTOR_TIMEOUT_MS || 15000)),
    maxImageBytes: Math.max(1024 * 1024, Number(env.MAX_IMAGE_BYTES || 15 * 1024 * 1024)),
    allowedLicenses,
    rStarWeights: [Number.isFinite(r1) && r1 >= 0 ? r1 : 0.5, Number.isFinite(r2) && r2 >= 0 ? r2 : 0.5],
    urPityLimit,
    urSoftPityStart,
    enableMockCollector: String(env.ENABLE_MOCK_COLLECTOR || 'false').toLowerCase() === 'true',
    storageDir,
    catsCacheDir: path.join(storageDir, 'cats'),
    dbPath: path.join(storageDir, 'db.json'),
  };
}
