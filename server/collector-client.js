/**
 * Cat PNG Collector Integration Client (Server-Side Only).
 *
 * Security & Reliability Guarantees:
 * - Always enforces TLS certificate validation (rejectUnauthorized: true).
 * - Resolves relative image paths strictly via `new URL(relPath, baseUrl)` with trailing slash.
 * - Prevents SSRF and Bearer token leakage: refuses external origins and cross-origin redirects!
 * - Validates HTTP 409 (insufficient stars), 401/403 (auth), timeout, unique batch IDs,
 *   exact slot order & star correspondence, and license allowlist before issuing any card.
 */

import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

const CARD_STAT_KEYS = ['cuteness', 'clinginess', 'appetite', 'chaos'];

function normalizeCollectorStats(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const key of CARD_STAT_KEYS) {
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      const n = Math.round(val);
      if (n >= 0 && n <= 100) out[key] = n;
    }
  }
  return out;
}

function normalizeCollectorProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawArtStyle = raw.art_style || raw.artStyle || null;
  const artStyle = rawArtStyle === 'full_art' || rawArtStyle === 'cutout' ? rawArtStyle : null;
  const rawHasAlpha = raw.has_alpha !== undefined ? raw.has_alpha : raw.hasAlpha;
  const hasAlpha = typeof rawHasAlpha === 'boolean' ? rawHasAlpha : null;
  return {
    name: typeof raw.name === 'string' ? raw.name.trim() : '',
    customName: typeof (raw.customName ?? raw.custom_name) === 'string'
      ? String(raw.customName ?? raw.custom_name).trim()
      : '',
    breed: typeof raw.breed === 'string' ? raw.breed.trim() : '',
    cardTitle: typeof (raw.cardTitle ?? raw.card_title) === 'string'
      ? String(raw.cardTitle ?? raw.card_title).trim()
      : '',
    cardDesc: typeof (raw.cardDesc ?? raw.card_desc) === 'string'
      ? String(raw.cardDesc ?? raw.card_desc).trim()
      : '',
    cardStats: normalizeCollectorStats(raw.cardStats ?? raw.card_stats),
    stars: Number.isInteger(Number(raw.stars)) ? Number(raw.stars) : null,
    artStyle,
    hasAlpha,
  };
}

export class CollectorError extends Error {
  constructor(code, httpStatus, message, details = {}) {
    super(message);
    this.name = 'CollectorError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export class CollectorClient {
  constructor(config) {
    this.baseUrl = config.collectorBaseUrl.endsWith('/')
      ? config.collectorBaseUrl
      : `${config.collectorBaseUrl}/`;
    this.parsedBase = new URL(this.baseUrl);
    this.baseOrigin = this.parsedBase.origin;
    this.token = config.collectorToken;
    this.caCert = config.collectorCaCert || null;
    this.timeoutMs = config.timeoutMs || 15000;
    this.maxImageBytes = config.maxImageBytes || 15 * 1024 * 1024;
    this.allowedLicenses = config.allowedLicenses || [];
    // Persistent keep-alive connection pooling avoids repeated TCP/TLS handshakes during batch asset checks
    this.httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16, keepAliveMsecs: 15000 });
    this.httpsAgent = new https.Agent({
      keepAlive: true,
      maxSockets: 16,
      keepAliveMsecs: 15000,
      rejectUnauthorized: true,
      ...(this.caCert ? { ca: this.caCert } : {}),
    });
  }

  close() {
    this.httpAgent?.destroy();
    this.httpsAgent?.destroy();
  }

  /**
   * Resolve a relative path against configured baseUrl and strictly verify same-origin
   * so Bearer token is NEVER sent to an untrusted host or SSRF target.
   */
  resolveTrustedUrl(relativeOrPath) {
    if (!relativeOrPath || typeof relativeOrPath !== 'string') {
      throw new CollectorError('INVALID_IMAGE_PATH', 502, '工坊返回的图片路径为空或无效');
    }
    let resolved;
    try {
      resolved = new URL(relativeOrPath, this.baseUrl);
    } catch {
      throw new CollectorError('INVALID_IMAGE_PATH', 502, '工坊返回的图片地址格式非法');
    }
    if (resolved.origin !== this.baseOrigin) {
      throw new CollectorError(
        'UNTRUSTED_IMAGE_ORIGIN',
        502,
        '检测到非可信工坊域名的图片地址，已拦截下载',
        { expectedOrigin: this.baseOrigin, gotOrigin: resolved.origin }
      );
    }
    if (!['https:', 'http:'].includes(resolved.protocol)) {
      throw new CollectorError('UNTRUSTED_PROTOCOL', 502, '不支持的图片下载协议');
    }
    if (resolved.pathname.includes('..')) {
      throw new CollectorError('INVALID_IMAGE_PATH', 502, '图片路径包含非法目录穿越');
    }
    return resolved;
  }

  /**
   * Check whether an item's license metadata satisfies the configured allowlist.
   * Prevents CC BY from accidentally matching CC BY-NC unless NC is explicitly allowed.
   */
  validateLicenses(item) {
    const sources = Array.isArray(item.sources) ? item.sources : [];
    const licenses = [];
    for (const s of sources) {
      const status = String(s?.license_status || '').trim().toLowerCase();
      if (status && ['unknown', 'missing', 'unverified', 'restricted', 'forbidden'].includes(status)) {
        throw new CollectorError(
          'LICENSE_UNSPECIFIED',
          422,
          `工坊素材 ${item.id || 'unknown'} 授权状态不明确 (${status})，禁止进入正式发卡流程`,
          { collectorId: item.id, licenseStatus: status }
        );
      }
      const lic = (s?.license || s?.license_name || s?.licenseName || '').trim();
      if (lic) licenses.push(lic);
    }
    if (typeof item.license === 'string' && item.license.trim()) {
      licenses.push(item.license.trim());
    }
    if (licenses.length === 0) {
      throw new CollectorError(
        'LICENSE_UNSPECIFIED',
        422,
        `工坊素材 ${item.id || 'unknown'} 缺少明确授权信息，禁止进入正式发卡流程`,
        { collectorId: item.id }
      );
    }
    if (this.allowedLicenses.length > 0) {
      const allValid = licenses.every((lic) => {
        const up = lic.toUpperCase();
        const isNC = /\bNC\b|-NC\b/i.test(up);
        return this.allowedLicenses.some((allowed) => {
          if (isNC && !/\bNC\b|-NC\b/i.test(allowed)) return false;
          return up.includes(allowed);
        });
      });
      if (!allValid) {
        throw new CollectorError(
          'LICENSE_NOT_ALLOWED',
          422,
          `工坊素材 ${item.id || 'unknown'} 授权协议不在允许范围内 (${licenses.join(', ')})`,
          { collectorId: item.id, licenses }
        );
      }
    }
    return licenses;
  }

  /**
   * Low-level HTTPS/HTTP request with strict TLS verification, timeout, size cap,
   * and safe same-origin-only redirect handling.
   */
  _request(urlObj, { method = 'GET', body = null, headers = {}, maxBytes = 2 * 1024 * 1024, redirectsLeft = 3 } = {}) {
    return new Promise((resolve, reject) => {
      if (urlObj.origin !== this.baseOrigin) {
        reject(new CollectorError('UNTRUSTED_REDIRECT', 502, '拒绝向非工坊域名发送鉴权请求'));
        return;
      }

      const isHttps = urlObj.protocol === 'https:';
      const mod = isHttps ? https : http;
      const reqHeaders = {
        Accept: 'application/json, image/webp, image/png, image/jpeg, image/*;q=0.8',
        'User-Agent': 'Meowverse-Server/2.0',
        ...headers,
      };
      if (this.token) {
        reqHeaders.Authorization = `Bearer ${this.token}`;
      }

      let payloadBuf = null;
      if (body !== null) {
        payloadBuf = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8');
        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = String(payloadBuf.length);
      }

      const options = {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers: reqHeaders,
        agent: isHttps ? this.httpsAgent : this.httpAgent,
        timeout: this.timeoutMs,
        ...(isHttps
          ? {
              rejectUnauthorized: true, // NEVER disable TLS certificate validation!
              ...(this.caCert ? { ca: this.caCert } : {}),
            }
          : {}),
      };

      const req = mod.request(options, (res) => {
        const status = res.statusCode || 0;

        // Safe redirect handling: NEVER send Bearer token to a different origin!
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new CollectorError('TOO_MANY_REDIRECTS', 502, '工坊请求重定向次数过多'));
            return;
          }
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, urlObj);
          } catch {
            reject(new CollectorError('INVALID_REDIRECT', 502, '工坊返回了非法重定向地址'));
            return;
          }
          if (nextUrl.origin !== this.baseOrigin) {
            reject(
              new CollectorError('UNTRUSTED_REDIRECT', 502, '工坊重定向至外部域名，已阻止令牌泄露', {
                redirectOrigin: nextUrl.origin,
              })
            );
            return;
          }
          this._request(nextUrl, {
            method: status === 303 ? 'GET' : method,
            body: status === 303 ? null : body,
            headers,
            maxBytes,
            redirectsLeft: redirectsLeft - 1,
          })
            .then(resolve)
            .catch(reject);
          return;
        }

        const chunks = [];
        let received = 0;
        let aborted = false;

        res.on('data', (chunk) => {
          received += chunk.length;
          if (received > maxBytes) {
            aborted = true;
            res.destroy();
            reject(new CollectorError('RESPONSE_TOO_LARGE', 502, '工坊返回内容超过允许大小限制'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (aborted) return;
          resolve({
            status,
            headers: res.headers,
            buffer: Buffer.concat(chunks),
          });
        });

        res.on('error', (err) => {
          if (aborted) return;
          reject(new CollectorError('NETWORK_ERROR', 502, `工坊连接中断：${err.message}`));
        });
      });

      req.on('timeout', () => {
        req.destroy();
        reject(new CollectorError('TIMEOUT', 504, '连接 Cat PNG Collector 超时，请稍后重试'));
      });

      req.on('error', (err) => {
        const isTls =
          /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|HOSTNAME/i.test(err.code || '') ||
          /certificate|TLS|SSL/i.test(err.message || '');
        if (isTls) {
          reject(
            new CollectorError(
              'TLS_VERIFICATION_FAILED',
              502,
              `HTTPS 证书校验失败（${err.code || err.message}），请配置可信域名或受信任 CA 证书`,
              { tlsCode: err.code }
            )
          );
          return;
        }
        reject(new CollectorError('NETWORK_ERROR', 502, `无法连接 Cat PNG Collector：${err.message}`));
      });

      if (payloadBuf) req.write(payloadBuf);
      req.end();
    });
  }

  /**
   * Call POST <baseUrl>draw with `{ slots: number[] }` and strictly validate the response.
   */
  async checkAvailability(ids, { includeProfiles = false } = {}) {
    const unique = [...new Set(ids)];
    const available = new Set();
    const profiles = new Map();
    for (let start = 0; start < unique.length; start += 500) {
      const batch = unique.slice(start, start + 500);
      let confirmed;
      let batchProfiles = null;
      try {
        const reqBody = includeProfiles
          ? { ids: batch, license_allowlist: this.allowedLicenses, include_profiles: true }
          : { ids: batch, license_allowlist: this.allowedLicenses };
        const res = await this._request(new URL('availability', this.baseUrl), {
          method: 'POST',
          body: reqBody,
          maxBytes: includeProfiles ? 1024 * 1024 : 128 * 1024,
        });
        if (res.status === 200) {
          const parsed = JSON.parse(res.buffer.toString('utf8'));
          confirmed = parsed.ids;
          if (includeProfiles && parsed.profiles && typeof parsed.profiles === 'object') {
            batchProfiles = parsed.profiles;
          }
        }
      } catch {
        // A network error or malformed reply cannot authorize cached cards.
      }
      const requested = new Set(batch);
      if (!Array.isArray(confirmed) || confirmed.some(id => !requested.has(id))) {
        throw new CollectorError('ASSET_STATUS_UNAVAILABLE', 503, '暂时无法核对工坊素材的审核和授权状态');
      }
      for (const id of confirmed) {
        available.add(id);
        if (batchProfiles && Object.prototype.hasOwnProperty.call(batchProfiles, id)) {
          const prof = normalizeCollectorProfile(batchProfiles[id]);
          if (prof) profiles.set(id, prof);
        }
      }
    }
    return { ids: available, profiles };
  }

  async eligibleIds(ids) {
    const { ids: available } = await this.checkAvailability(ids, { includeProfiles: false });
    return available;
  }

  async draw(slots, slotRarities = []) {
    if (!this.token) {
      throw new CollectorError(
        'MISSING_TOKEN',
        503,
        '服务端未配置 CAT_COLLECTOR_TOKEN，无法执行正式工坊抽卡'
      );
    }
    if (!Array.isArray(slots) || slots.length === 0) {
      throw new CollectorError('INVALID_SLOTS', 400, '抽卡卡位 slots 不能为空');
    }

    const drawUrl = new URL('draw', this.baseUrl);
    const res = await this._request(drawUrl, {
      method: 'POST',
      body: { slots, license_allowlist: this.allowedLicenses },
      maxBytes: 2 * 1024 * 1024,
    });

    let payload = null;
    try {
      payload = JSON.parse(res.buffer.toString('utf8'));
    } catch {
      payload = null;
    }

    if (res.status === 401 || res.status === 403) {
      throw new CollectorError(
        'AUTH_FAILED',
        res.status,
        payload?.detail || 'Cat PNG Collector 令牌无效或无访问权限'
      );
    }

    if (res.status === 409) {
      const shortages = Array.isArray(payload?.detail?.shortages)
        ? payload.detail.shortages
        : Array.isArray(payload?.shortages)
          ? payload.shortages
          : null;
      const missingStars = shortages
        ? shortages.map((s) => Number(s.stars)).filter((n) => Number.isFinite(n))
        : payload?.missing_stars ||
          payload?.missingStars ||
          payload?.detail?.missing_stars ||
          slots;
      const starToRar = (st) => (st >= 5 ? 'UR' : st === 4 ? 'SSR' : st === 3 ? 'SR' : 'R');
      const missingRarities = Array.isArray(missingStars)
        ? [...new Set(missingStars.map(starToRar))]
        : [...new Set(slotRarities)];
      const shortageDesc = shortages
        ? shortages
            .map((s) => `${s.stars}星(${starToRar(Number(s.stars))}) 需${s.requested}张/可用${s.available}张`)
            .join('；')
        : null;
      const detailText =
        shortageDesc
          ? `工坊库存不足：${shortageDesc}`
          : typeof payload?.detail === 'string'
            ? payload.detail
            : payload?.message || `工坊可用素材不足，缺少星级：${JSON.stringify(missingStars)}`;
      throw new CollectorError('INSUFFICIENT_POOL', 409, detailText, {
        missingStars,
        missingRarities,
        shortages: shortages || undefined,
      });
    }

    if (res.status < 200 || res.status >= 300) {
      throw new CollectorError(
        'COLLECTOR_HTTP_ERROR',
        502,
        `工坊接口返回异常状态 HTTP ${res.status}`,
        { upstreamStatus: res.status }
      );
    }

    // Support both `{ items: [...] }` and `{ results: [...] }` or top-level array per REST conventions
    const items = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload?.results)
          ? payload.results
          : Array.isArray(payload?.cats)
            ? payload.cats
            : null;

    if (!items || items.length !== slots.length) {
      throw new CollectorError(
        'INVALID_RESPONSE_SHAPE',
        502,
        `工坊返回数量异常（请求 ${slots.length} 张，实际返回 ${items ? items.length : 0} 张）`
      );
    }

    const seenIds = new Set();
    const normalized = [];

    for (let i = 0; i < slots.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') {
        throw new CollectorError('INVALID_RESPONSE_ITEM', 502, `第 ${i + 1} 张素材数据结构无效`);
      }

      const collectorId = String(item.id ?? item.cat_id ?? item.collector_id ?? '').trim();
      if (!collectorId) {
        throw new CollectorError('MISSING_COLLECTOR_ID', 502, `第 ${i + 1} 张素材缺少工坊 ID`);
      }
      if (seenIds.has(collectorId)) {
        throw new CollectorError(
          'DUPLICATE_BATCH_ID',
          502,
          `同一批次返回了重复工坊素材 ID：${collectorId}`
        );
      }
      seenIds.add(collectorId);

      const stars = Number(item.stars);
      const requestedStar = slots[i];
      if (!Number.isInteger(stars) || stars !== requestedStar) {
        throw new CollectorError(
          'STAR_MISMATCH',
          502,
          `第 ${i + 1} 个卡位星级不匹配（请求 ${requestedStar} 星，实际返回 ${item.stars} 星）`,
          { slotIndex: i, requestedStar, gotStars: item.stars }
        );
      }

      // Strictly enforce license allowlist
      const validatedLicenses = this.validateLicenses(item);

      // Extract relative paths safely (support WebP, PNG, and opaque Full-Art JPEG/original)
      const webpPath = item.images?.webp?.path || item.images?.webp?.url || null;
      const pngPath = item.images?.png?.path || item.images?.png?.url || null;
      const jpgPath =
        item.images?.jpeg?.path ||
        item.images?.jpeg?.url ||
        item.images?.jpg?.path ||
        item.images?.jpg?.url ||
        item.images?.original?.path ||
        item.images?.original?.url ||
        null;
      const thumbPath = item.images?.thumbnail?.path || item.images?.thumbnail?.url || null;

      if (!webpPath && !pngPath && !jpgPath) {
        throw new CollectorError(
          'MISSING_IMAGE_PATH',
          502,
          `素材 ${collectorId} 缺少可用的 WebP/PNG/JPEG 图片路径`
        );
      }

      const profile = normalizeCollectorProfile(item);

      normalized.push({
        collectorId,
        stars,
        name: profile.name,
        customName: profile.customName,
        breed: profile.breed,
        cardTitle: profile.cardTitle,
        cardDesc: profile.cardDesc,
        cardStats: profile.cardStats,
        version: String(item.version ?? item.updated_at ?? item.etag ?? '1'),
        artStyle: profile.artStyle,
        hasAlpha: profile.hasAlpha,
        images: {
          webp: webpPath ? this.resolveTrustedUrl(webpPath) : null,
          png: pngPath ? this.resolveTrustedUrl(pngPath) : null,
          jpg: jpgPath ? this.resolveTrustedUrl(jpgPath) : null,
          thumbnail: thumbPath ? this.resolveTrustedUrl(thumbPath) : null,
        },
        sources: Array.isArray(item.sources)
          ? item.sources.map((s) => ({
              site: s.website || s.site || s.source || s.provider || 'Cat PNG Collector',
              sourceUrl: s.page_url || s.url || s.source_url || '',
              author: s.author || s.creator || 'Unknown',
              license: s.license || s.license_name || validatedLicenses[0] || '',
              licenseUrl: s.license_url || '',
              licenseStatus: s.license_status || '',
            }))
          : [
              {
                site: 'Cat PNG Collector',
                sourceUrl: item.source_url || '',
                author: item.author || 'Unknown',
                license: validatedLicenses[0] || '',
                licenseUrl: '',
                licenseStatus: '',
              },
            ],
      });
    }

    return normalized;
  }

  /**
   * Download an authenticated image strictly from the trusted collector origin.
   */
  async downloadImage(trustedUrl) {
    const urlObj = trustedUrl instanceof URL ? trustedUrl : this.resolveTrustedUrl(String(trustedUrl));
    const res = await this._request(urlObj, {
      method: 'GET',
      maxBytes: this.maxImageBytes,
    });

    if (res.status === 401 || res.status === 403) {
      throw new CollectorError('AUTH_FAILED', res.status, '图片下载鉴权失败');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new CollectorError('IMAGE_DOWNLOAD_FAILED', 502, `图片下载失败 (HTTP ${res.status})`);
    }
    if (!res.buffer || res.buffer.length < 24) {
      throw new CollectorError('CORRUPT_IMAGE', 502, '下载的图片文件为空或已损坏');
    }

    return {
      buffer: res.buffer,
      contentType: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(),
    };
  }
}
