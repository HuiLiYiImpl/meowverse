/**
 * Same-Origin Frontend API Client for MEOWVERSE V2.
 * - Strictly communicates ONLY with our own server (`/api/*`).
 * - NEVER touches, stores, or transmits CAT_COLLECTOR_TOKEN in the browser.
 * - Zero-friction per-player isolation: persists a random anonymous `playerId` in localStorage
 *   and sends it via `X-Meow-Player-Id` alongside the server's HttpOnly `meow_pid` cookie.
 */

const PLAYER_ID_STORAGE_KEY = 'meowverse_player_id_v1';
const VALID_PLAYER_ID_RE = /^(default|p_[A-Za-z0-9_-]{12,64})$/;

export function createRequestId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return `draw_${window.crypto.randomUUID()}`;
  }
  return `draw_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function generatePlayerId() {
  try {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(12);
      window.crypto.getRandomValues(bytes);
      let hex = '';
      for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
      return `p_${hex}`;
    }
  } catch {}
  return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 10)}`;
}

function loadOrCreatePlayerId() {
  try {
    const saved = window.localStorage.getItem(PLAYER_ID_STORAGE_KEY);
    if (saved && VALID_PLAYER_ID_RE.test(saved)) return saved;
  } catch {}
  const fresh = generatePlayerId();
  try {
    window.localStorage.setItem(PLAYER_ID_STORAGE_KEY, fresh);
  } catch {}
  return fresh;
}

export class MeowverseApiClient {
  constructor() {
    this.playerId = loadOrCreatePlayerId();
  }

  getPlayerId() {
    return this.playerId;
  }

  setPlayerId(nextId) {
    if (!nextId || !VALID_PLAYER_ID_RE.test(nextId)) return;
    this.playerId = nextId;
    try {
      window.localStorage.setItem(PLAYER_ID_STORAGE_KEY, nextId);
    } catch {}
  }

  _syncPlayerFromResponse(data) {
    if (data?.player?.id && VALID_PLAYER_ID_RE.test(data.player.id) && data.player.id !== this.playerId) {
      this.setPlayerId(data.player.id);
    }
  }

  _buildHeaders(extra = null) {
    const headers = { ...(extra || {}) };
    if (this.playerId && VALID_PLAYER_ID_RE.test(this.playerId)) {
      headers['X-Meow-Player-Id'] = this.playerId;
    }
    return headers;
  }

  async getConfig() {
    const res = await fetch('./api/config', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: this._buildHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    this._syncPlayerFromResponse(data);
    return data;
  }

  async getCollection() {
    const res = await fetch('./api/collection', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: this._buildHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    this._syncPlayerFromResponse(data);
    return data;
  }

  async refillTickets() {
    const res = await fetch('./api/wallet/refill', {
      method: 'POST',
      credentials: 'same-origin',
      headers: this._buildHeaders({ 'Content-Type': 'application/json' }),
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.message || '补充失败'), { status: res.status, data });
    this._syncPlayerFromResponse(data);
    return data;
  }

  async ensureProfileCode() {
    const res = await fetch('./api/profile/code', {
      method: 'POST',
      credentials: 'same-origin',
      headers: this._buildHeaders({ 'Content-Type': 'application/json' }),
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw Object.assign(new Error(data.message || '生成同步码失败'), { status: res.status, data });
    }
    this._syncPlayerFromResponse(data);
    return data;
  }

  async restoreProfile(recoveryCode) {
    const res = await fetch('./api/profile/restore', {
      method: 'POST',
      credentials: 'same-origin',
      headers: this._buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ recoveryCode: String(recoveryCode || '').trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw Object.assign(new Error(data.message || '恢复档案失败'), {
        status: res.status,
        code: data.error || 'RESTORE_FAILED',
        data,
      });
    }
    this._syncPlayerFromResponse(data);
    return data;
  }

  /**
   * Perform an idempotent formal draw via same-origin server.
   * Rejects with structured error details on HTTP 409 (missing stars/rarity), 401, 503, 504, etc.
   */
  async draw({ mode = 'six', requestId = createRequestId() }) {
    const res = await fetch('./api/draw', {
      method: 'POST',
      credentials: 'same-origin',
      headers: this._buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ mode, requestId }),
    });
    const data = await res.json().catch(() => ({
      ok: false,
      error: 'INVALID_RESPONSE',
      message: '服务端响应异常，本次抽卡未扣费，请稍后重试',
    }));
    if (!res.ok || !data.ok) {
      const err = new Error(data.message || `抽卡请求失败 (HTTP ${res.status})`);
      err.status = res.status;
      err.code = data.error || 'DRAW_FAILED';
      err.details = data.details || {};
      err.wallet = data.wallet || null;
      err.requestId = requestId;
      throw err;
    }
    this._syncPlayerFromResponse(data);
    return data;
  }
}
