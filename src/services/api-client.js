/**
 * Same-Origin Frontend API Client for MEOWVERSE V2.
 * Strictly communicates ONLY with our own server (`/api/*`).
 * NEVER touches, stores, or transmits CAT_COLLECTOR_TOKEN in the browser.
 */

export function createRequestId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return `draw_${window.crypto.randomUUID()}`;
  }
  return `draw_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export class MeowverseApiClient {
  async getConfig() {
    const res = await fetch('./api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async getCollection() {
    const res = await fetch('./api/collection', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async refillTickets() {
    const res = await fetch('./api/wallet/refill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.message || '补充失败'), { status: res.status, data });
    return data;
  }

  /**
   * Perform an idempotent formal draw via same-origin server.
   * Rejects with structured error details on HTTP 409 (missing stars/rarity), 401, 503, 504, etc.
   */
  async draw({ mode = 'six', requestId = createRequestId() }) {
    const res = await fetch('./api/draw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    return data;
  }
}
