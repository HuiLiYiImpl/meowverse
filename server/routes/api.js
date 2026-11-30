/**
 * Same-Origin API Route Handlers (`/api/*`).
 * Never exposes CAT_COLLECTOR_TOKEN or private server paths.
 */

import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { CollectorError } from '../collector-client.js';
import { CRAFT_VARIANTS } from '../../src/renderer/card-composition-factory.js';

const CRAFT_RATES = Object.fromEntries(
  Object.entries(CRAFT_VARIANTS).map(([id, spec]) => [id, spec.rate])
);

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const ch of req) {
    total += ch.length;
    if (total > maxBytes) {
      throw new CollectorError('PAYLOAD_TOO_LARGE', 413, '请求体过大');
    }
    chunks.push(ch);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new CollectorError('INVALID_JSON', 400, '请求体不是有效的 JSON');
  }
}

export function createApiHandler({ config, drawService, stateStore, assetCache, rarityConfig, sourceMode }) {
  return async function handleApi(req, res, urlObj) {
    const pathname = urlObj.pathname;

    try {
      // GET /api/config — public non-secret runtime metadata (NEVER includes token!)
      if (req.method === 'GET' && pathname === '/api/config') {
        sendJson(res, 200, {
          ok: true,
          version: 2,
          series: rarityConfig.series,
          sourceMode, // 'real' | 'mock' | 'unconfigured'
          collectorConfigured: sourceMode === 'real',
          mockMode: sourceMode === 'mock',
          rates: rarityConfig.rates,
          craftRates: CRAFT_RATES,
          starMapping: rarityConfig.starMapping,
          wallet: stateStore.getWallet(),
          pity: drawService.getPityStatus(),
        });
        return true;
      }

      // GET /api/collection — persisted collected cards, history, stats, wallet & UR pity
      if (req.method === 'GET' && pathname === '/api/collection') {
        sendJson(res, 200, {
          ok: true,
          sourceMode,
          ...stateStore.getCollectionSnapshot(drawService.getPityStatus()),
        });
        return true;
      }

      // POST /api/draw — idempotent formal draw via server -> Cat PNG Collector
      if (req.method === 'POST' && pathname === '/api/draw') {
        const body = await readJsonBody(req);
        const mode = body.mode === 'single' ? 'single' : 'six';
        const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
        const result = await drawService.executeDraw({ mode, requestId });
        sendJson(res, 200, result);
        return true;
      }

      // POST /api/wallet/refill — playful local draw-ticket refill (no real payment)
      if (req.method === 'POST' && pathname === '/api/wallet/refill') {
        const wallet = stateStore.refillWallet(60);
        sendJson(res, 200, { ok: true, wallet });
        return true;
      }

      // GET /api/assets/cats/:stableId/:filename — stream locally cached image from storage/cats/
      const assetMatch = pathname.match(/^\/api\/assets\/cats\/([^/]+)\/([^/]+)$/);
      if ((req.method === 'GET' || req.method === 'HEAD') && assetMatch) {
        const stableId = decodeURIComponent(assetMatch[1]);
        const filename = decodeURIComponent(assetMatch[2]);
        const card = stateStore.getCardByStableId(stableId);
        if (!card || !card.collectorId) {
          sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: '未找到对应的收藏卡牌资源' });
          return true;
        }
        const resolved = assetCache.resolveCachedFile(card.collectorId, filename);
        if (!resolved) {
          sendJson(res, 404, { ok: false, error: 'ASSET_MISSING', message: '本地缓存图片不存在' });
          return true;
        }
        let file;
        try {
          file = await open(resolved.fullPath, 'r');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          sendJson(res, 404, { ok: false, error: 'ASSET_MISSING', message: '本地缓存图片不存在' });
          return true;
        }
        const stat = await file.stat();
        const etag = resolved.hash ? `"${resolved.hash}"` : `W/"${stat.size}-${stat.mtimeMs}"`;
        const cacheHeaders = {
          ETag: etag,
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        };
        const ifNoneMatch = req.headers['if-none-match']?.split(',').map(tag => tag.trim().replace(/^W\//, ''));
        if (ifNoneMatch?.some(tag => tag === '*' || tag === etag.replace(/^W\//, ''))) {
          await file.close();
          res.writeHead(304, cacheHeaders).end();
          return true;
        }
        res.writeHead(200, { ...cacheHeaders, 'Content-Type': resolved.mime, 'Content-Length': String(stat.size) });
        if (req.method === 'HEAD') {
          await file.close();
          res.end();
        } else {
          await pipeline(file.createReadStream(), res);
        }
        return true;
      }

      sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: 'API 端点不存在' });
      return true;
    } catch (err) {
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return true;
      }
      if (err instanceof CollectorError || err.httpStatus) {
        sendJson(res, err.httpStatus || 500, {
          ok: false,
          error: err.code || 'DRAW_FAILED',
          message: err.message,
          details: err.details || {},
          wallet: stateStore.getWallet(),
          pity: drawService.getPityStatus(),
        });
        return true;
      }
      console.error('[MEOWVERSE API Error]', err.message);
      sendJson(res, 500, {
        ok: false,
        error: 'INTERNAL_ERROR',
        message: '服务器内部错误，本次抽卡未扣费，请稍后重试',
        wallet: stateStore.getWallet(),
        pity: drawService.getPityStatus(),
      });
      return true;
    }
  };
}
