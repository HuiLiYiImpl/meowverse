/**
 * MEOWVERSE V2 Same-Origin Server Entrypoint (Lightweight Node.js, 4C4G Linux CPU ready, zero AI deps).
 *
 * Serves:
 * - Static frontend files (index.html, src/, assets/, data/, vendor/) — NEVER server/, .env, storage/, third-party/
 * - Same-origin API endpoints (/api/config, /api/collection, /api/draw, /api/assets/cats/...)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';

import { loadConfig, maskToken, PROJECT_ROOT } from './config.js';
import { CollectorClient } from './collector-client.js';
import { AssetCache } from './asset-cache.js';
import { StateStore } from './state-store.js';
import { DrawService } from './draw-service.js';
import { createApiHandler } from './routes/api.js';
import { createMockCollectorServer, MOCK_BEARER_TOKEN } from './mock-collector.js';
import { CardCompositionFactory } from '../src/renderer/card-composition-factory.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
};

// Strictly allowlist public static roots so .env, server/, storage/, node_modules/, third-party/ can NEVER be served!
const ALLOWED_STATIC_PREFIXES = ['/assets/', '/data/', '/src/', '/vendor/'];
const ALLOWED_ROOT_FILES = new Set(['/', '/index.html', '/LICENSE', '/NOTICE.md']);

export async function createMeowverseServer(configOverrides = {}) {
  const config = loadConfig(configOverrides);

  const backgrounds = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, 'assets', 'card-backgrounds', 'backgrounds.json'), 'utf8')
  );
  const templates = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, 'data', 'card-templates.json'), 'utf8')
  );
  const rarityConfig = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, 'data', 'rarity-config.json'), 'utf8')
  );

  let mockServerHandle = null;
  let effectiveConfig = { ...config };
  let sourceMode = 'unconfigured';

  if (config.collectorToken) {
    sourceMode = 'real';
  } else if (config.enableMockCollector) {
    const mock = createMockCollectorServer({ token: MOCK_BEARER_TOKEN });
    const started = await mock.start(0);
    mockServerHandle = mock;
    effectiveConfig = {
      ...config,
      collectorBaseUrl: started.baseUrl,
      collectorOrigin: new URL(started.baseUrl).origin,
      collectorToken: started.token,
    };
    sourceMode = 'mock';
  }

  const collectorClient = new CollectorClient(effectiveConfig);
  const assetCache = new AssetCache(effectiveConfig.catsCacheDir);
  const stateStore = new StateStore(effectiveConfig.dbPath);
  const compositionFactory = new CardCompositionFactory({ backgrounds, templates, rarityConfig });
  const drawService = new DrawService({
    config: effectiveConfig,
    collectorClient,
    assetCache,
    stateStore,
    compositionFactory,
    rarityConfig,
    sourceMode,
  });

  const handleApi = createApiHandler({
    config: effectiveConfig,
    collectorClient,
    drawService,
    stateStore,
    assetCache,
    rarityConfig,
    sourceMode,
  });

  const server = http.createServer(async (req, res) => {
    let urlObj;
    let pathname;
    try {
      urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      pathname = decodeURIComponent(urlObj.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    // Strict static allowlist check
    const isAllowed =
      ALLOWED_ROOT_FILES.has(pathname) ||
      ALLOWED_STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
    if (!isAllowed || pathname.includes('..')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.slice(1);
    const fullPath = path.resolve(PROJECT_ROOT, relPath);
    if (!fullPath.startsWith(PROJECT_ROOT + path.sep) && fullPath !== path.join(PROJECT_ROOT, 'index.html')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const stat = fs.statSync(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': String(stat.size),
      'Cache-Control': ext === '.html' || ext === '.js' ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(fullPath).pipe(res);
  });

  return {
    server,
    config: effectiveConfig,
    sourceMode,
    stateStore,
    assetCache,
    drawService,
    collectorClient,
    mockServerHandle,
    start(port = effectiveConfig.port, host = effectiveConfig.host) {
      return new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ port: addr.port, host: addr.address, sourceMode });
        });
      });
    },
    async stop() {
      collectorClient.close();
      await new Promise((resolve) => server.close(() => resolve()));
      if (mockServerHandle) await mockServerHandle.stop();
    },
  };
}

// Run directly when executed as main entry
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  createMeowverseServer().then(async (app) => {
    const info = await app.start();
    console.log(`[MEOWVERSE V2] Listening at http://${info.host}:${info.port}/`);
    console.log(
      `[MEOWVERSE V2] Collector mode=${app.sourceMode}, baseUrl=${app.config.collectorBaseUrl}, token=${maskToken(app.config.collectorToken)}`
    );
  }).catch((err) => {
    console.error('[MEOWVERSE V2] Fatal startup error:', err);
    process.exit(1);
  });
}
