/**
 * Same-Origin API Route Handlers (`/api/*`).
 * - Never exposes CAT_COLLECTOR_TOKEN or private server paths.
 * - Zero-friction per-player isolation via HttpOnly Cookie (`meow_pid`) + `X-Meow-Player-Id` backup,
 *   plus cross-device recovery code endpoints (`/api/profile/code`, `/api/profile/restore`).
 */

import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { CollectorError } from '../collector-client.js';
import {
  DEFAULT_PLAYER_ID,
  isValidPlayerId,
  normalizeRecoveryCode,
} from '../state-store.js';
import { CRAFT_VARIANTS } from '../../src/renderer/card-composition-factory.js';

const PLAYER_COOKIE_NAME = 'meow_pid';
const PLAYER_COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 10; // 10 years

const CRAFT_RATES = Object.fromEntries(
  Object.entries(CRAFT_VARIANTS).map(([id, spec]) => [id, spec.rate])
);

function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isHttpsRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function buildPlayerCookieHeader(playerId, req) {
  const parts = [
    `${PLAYER_COOKIE_NAME}=${encodeURIComponent(playerId)}`,
    'Path=/',
    `Max-Age=${PLAYER_COOKIE_MAX_AGE}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Resolve player identity with dual-persistence fallback:
 * 1. HttpOnly Cookie `meow_pid` (survives localStorage clear)
 * 2. Header `X-Meow-Player-Id` (survives cookie clear; server re-issues cookie automatically)
 * 3. `default` fallback (preserves headless/curl & legacy integration test compatibility)
 */
function resolvePlayerIdentity(req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawCookie = cookies[PLAYER_COOKIE_NAME];
  const rawHeader = typeof req.headers['x-meow-player-id'] === 'string'
    ? req.headers['x-meow-player-id'].trim()
    : '';

  if (rawCookie && isValidPlayerId(rawCookie)) {
    return { playerId: rawCookie, cookieToSet: null };
  }
  if (rawHeader && isValidPlayerId(rawHeader)) {
    return { playerId: rawHeader, cookieToSet: buildPlayerCookieHeader(rawHeader, req) };
  }
  return { playerId: DEFAULT_PLAYER_ID, cookieToSet: null };
}

function sendJson(res, status, obj, extraHeaders = null) {
  const body = JSON.stringify(obj);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Cookie, X-Meow-Player-Id',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  };
  res.writeHead(status, headers);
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

export function createApiHandler({ config, collectorClient, drawService, stateStore, assetCache, rarityConfig, sourceMode }) {
  // Simple per-IP sliding window rate limiter for recovery-code restore attempts (15 / min)
  const restoreAttempts = new Map();
  const checkRestoreRateLimit = (req) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
      .split(',')[0]
      .trim();
    const now = Date.now();
    const list = (restoreAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
    if (list.length >= 15) {
      throw new CollectorError('RATE_LIMITED', 429, '尝试恢复同步码过于频繁，请 1 分钟后再试');
    }
    list.push(now);
    restoreAttempts.set(ip, list);
    if (restoreAttempts.size > 500) {
      for (const [k, arr] of restoreAttempts.entries()) {
        if (!arr.some((ts) => now - ts < 60_000)) restoreAttempts.delete(k);
      }
    }
  };

  return async function handleApi(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const { playerId, cookieToSet } = resolvePlayerIdentity(req);
    const cookieHeader = cookieToSet ? { 'Set-Cookie': cookieToSet } : null;

    try {
      // GET /api/config — public non-secret runtime metadata + caller's personal wallet/pity/player info
      if (req.method === 'GET' && pathname === '/api/config') {
        sendJson(
          res,
          200,
          {
            ok: true,
            version: 2,
            series: rarityConfig.series,
            sourceMode, // 'real' | 'mock' | 'unconfigured'
            collectorConfigured: sourceMode === 'real',
            mockMode: sourceMode === 'mock',
            rates: rarityConfig.rates,
            craftRates: CRAFT_RATES,
            starMapping: rarityConfig.starMapping,
            wallet: stateStore.getWallet(playerId),
            pity: drawService.getPityStatus(null, playerId),
            player: stateStore.getPlayerSummary(playerId),
          },
          cookieHeader
        );
        return true;
      }

      // GET /api/collection — caller's isolated collected cards, history, stats, wallet & UR pity
      if (req.method === 'GET' && pathname === '/api/collection') {
        const snapshot = stateStore.getCollectionSnapshot(drawService.getPityStatus(null, playerId), playerId);
        const { ids: visible, profiles } = await collectorClient.checkAvailability(
          snapshot.cards.map(card => card.collectorId),
          { includeProfiles: true }
        );
        snapshot.cards = snapshot.cards.filter(card => visible.has(card.collectorId));
        if (profiles.size > 0) {
          snapshot.cards = drawService.syncCardsWithProfiles(snapshot.cards, profiles);
        }
        const cardById = new Map(snapshot.cards.map(card => [card.id, card]));
        const cardIds = new Set(cardById.keys());
        snapshot.collection = Object.fromEntries(Object.entries(snapshot.collection).filter(([id]) => cardIds.has(id)));
        snapshot.history = snapshot.history.map(entry => ({
          ...entry,
          cards: (entry.cards || [])
            .filter(card => cardIds.has(card.id))
            .map(card => ({ ...card, name: cardById.get(card.id)?.name || card.name })),
        })).filter(entry => entry.cards.length);
        sendJson(
          res,
          200,
          {
            ok: true,
            sourceMode,
            ...snapshot,
          },
          cookieHeader
        );
        return true;
      }

      // POST /api/draw — idempotent formal draw scoped to caller's isolated profile
      if (req.method === 'POST' && pathname === '/api/draw') {
        const body = await readJsonBody(req);
        const mode = body.mode === 'single' ? 'single' : 'six';
        const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
        const result = await drawService.executeDraw({ mode, requestId, playerId });
        sendJson(res, 200, result, cookieHeader);
        return true;
      }

      // POST /api/wallet/refill — playful local draw-ticket refill scoped to caller's profile
      if (req.method === 'POST' && pathname === '/api/wallet/refill') {
        const wallet = stateStore.refillWallet(60, playerId);
        sendJson(res, 200, { ok: true, wallet, player: stateStore.getPlayerSummary(playerId) }, cookieHeader);
        return true;
      }

      // POST /api/profile/code — ensure caller's profile is persisted & return personal recovery code
      if (req.method === 'POST' && pathname === '/api/profile/code') {
        stateStore.ensurePlayer(playerId, { saveIfCreated: true });
        sendJson(
          res,
          200,
          {
            ok: true,
            player: stateStore.getPlayerSummary(playerId),
          },
          cookieHeader
        );
        return true;
      }

      // POST /api/profile/restore — bind browser to an existing profile via personal recovery code
      if (req.method === 'POST' && pathname === '/api/profile/restore') {
        checkRestoreRateLimit(req);
        const body = await readJsonBody(req);
        const normalized = normalizeRecoveryCode(body.recoveryCode || body.code || '');
        if (!normalized) {
          sendJson(res, 400, {
            ok: false,
            error: 'INVALID_RECOVERY_CODE',
            message: '同步码格式不正确，请输入类似 MEOW-XXXXX-XXXXX 的 10 位同步码',
          });
          return true;
        }
        const matched = stateStore.findPlayerByRecoveryCode(normalized);
        if (!matched) {
          sendJson(res, 404, {
            ok: false,
            error: 'PROFILE_NOT_FOUND',
            message: '未找到该同步码对应的档案，请核对后重试',
          });
          return true;
        }
        const restoredCookie = buildPlayerCookieHeader(matched.id, req);
        sendJson(
          res,
          200,
          {
            ok: true,
            player: stateStore.getPlayerSummary(matched.id),
            wallet: stateStore.getWallet(matched.id),
            pity: drawService.getPityStatus(null, matched.id),
          },
          { 'Set-Cookie': restoredCookie }
        );
        return true;
      }

      // GET /api/assets/cats/:stableId/:filename — stream shared cached image from storage/cats/
      const assetMatch = pathname.match(/^\/api\/assets\/cats\/([^/]+)\/([^/]+)$/);
      if ((req.method === 'GET' || req.method === 'HEAD') && assetMatch) {
        const stableId = decodeURIComponent(assetMatch[1]);
        const filename = decodeURIComponent(assetMatch[2]);
        const card = stateStore.getCardByStableId(stableId);
        if (!card?.collectorId || !(await collectorClient.eligibleIds([card.collectorId])).has(card.collectorId)) {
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
        sendJson(
          res,
          err.httpStatus || 500,
          {
            ok: false,
            error: err.code || 'DRAW_FAILED',
            message: err.message,
            details: err.details || {},
            wallet: stateStore.getWallet(playerId),
            pity: drawService.getPityStatus(null, playerId),
          },
          cookieHeader
        );
        return true;
      }
      console.error('[MEOWVERSE API Error]', err.message);
      sendJson(
        res,
        500,
        {
          ok: false,
          error: 'INTERNAL_ERROR',
          message: '服务器内部错误，本次抽卡未扣费，请稍后重试',
          wallet: stateStore.getWallet(playerId),
          pity: drawService.getPityStatus(null, playerId),
        },
        cookieHeader
      );
      return true;
    }
  };
}
