/**
 * Explicitly Marked Local Mock Cat PNG Collector Server.
 *
 * Used ONLY when ENABLE_MOCK_COLLECTOR=true for local development or automated
 * API & error-path verification when no real CAT_COLLECTOR_TOKEN is configured.
 * NEVER claims mock responses represent real live collector integration.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { PROJECT_ROOT } from './config.js';

export const MOCK_BEARER_TOKEN = 'mock_local_collector_token_not_for_prod';

function buildMockCatalog() {
  const cutoutsDir = path.join(PROJECT_ROOT, 'assets', 'cutouts');
  const catsJson = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'data', 'cats.json'), 'utf8'));
  const cutoutCats = catsJson.cats.filter((c) => c.cutout && fs.existsSync(path.join(PROJECT_ROOT, c.cutout)));
  const fallbackPool = cutoutCats.length > 0 ? cutoutCats : catsJson.cats.slice(0, 9);

  // Build transparent mock catalog across stars 1..5 (enough unique IDs for any 6-pull combination!)
  const catalog = [];
  const starNames = {
    1: ['小橘团', '奶盖喵', '豆沙爪', '米糕喵', '脆脆团', '暖阳爪', '布丁卷', '麻薯喵'],
    2: ['云朵团', '焦糖喵', '芝麻爪', '松饼喵', '泡芙团', '拿铁喵', '糖霜爪', '年糕喵'],
    3: ['月影喵', '星尘爪', '银雾团', '紫晶喵', '琥珀绒', '极光影', '晨露喵'],
    4: ['星眠·典藏', '琥珀王·典藏', '银霜·典藏', '绯豹·典藏', '雪狮·典藏', '夜影·典藏'],
    5: ['奥斯汀·星王', '苍穹·双瞳', '霜刃·极光'],
  };

  for (let stars = 1; stars <= 5; stars++) {
    const names = starNames[stars];
    for (let i = 0; i < names.length; i++) {
      const srcCat = fallbackPool[(stars * 3 + i) % fallbackPool.length];
      const filePath = path.join(PROJECT_ROOT, srcCat.cutout || srcCat.image);
      const id = `mock_s${stars}_${String(i + 1).padStart(3, '0')}`;
      catalog.push({
        id,
        stars,
        name: names[i],
        version: 'mock-v1',
        diskPath: filePath,
        sources: [
          {
            site: 'Wikimedia Commons (Local Mock Collector)',
            url: 'https://commons.wikimedia.org/',
            author: 'Wikimedia Commons contributor',
            license: 'CC BY-SA 4.0',
          },
        ],
      });
    }
  }
  return catalog;
}

export function createMockCollectorServer({ token = MOCK_BEARER_TOKEN } = {}) {
  const catalog = buildMockCatalog();
  const byId = new Map(catalog.map((c) => [c.id, c]));

  // Fault injection state for automated server test suite
  const faults = {
    mode: null, // '409' | '401' | 'timeout' | 'bad_license' | 'corrupt_image' | 'wrong_star' | 'duplicate_id' | 'external_redirect' | 'image_500'
    emptyStars: new Set(),
    rejectedIds: new Set(),
    unlicensedIds: new Set(),
    profileOverrides: new Map(), // collectorId -> { customName, breed, cardTitle, cardDesc, cardStats }
    delayMs: 0,
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');

    if (faults.delayMs > 0) {
      await new Promise((r) => setTimeout(r, faults.delayMs));
      if (req.destroyed || res.destroyed) return;
    }

    // Strict Bearer check
    const auth = req.headers.authorization || '';
    if (faults.mode === '401' || auth !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: '需要有效的抽卡接口令牌。' }));
      return;
    }

    const availability = urlObj.pathname === '/cats/integration/v1/availability';
    if (req.method === 'POST' && (availability || urlObj.pathname === '/cats/integration/v1/draw')) {
      const chunks = [];
      try {
        for await (const ch of req) chunks.push(ch);
      } catch {
        return; // Client aborted (e.g. timeout test)
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Invalid JSON body' }));
        return;
      }

      if (availability) {
        const ids = body.ids.filter(id => byId.has(id) && !faults.rejectedIds.has(id) && !faults.unlicensedIds.has(id));
        const resp = { ids };
        if (body.include_profiles) {
          resp.profiles = {};
          for (const id of ids) {
            const baseItem = byId.get(id);
            const ov = faults.profileOverrides.get(id) || {};
            resp.profiles[id] = {
              name: ov.customName || ov.name || baseItem.name,
              customName: ov.customName !== undefined ? ov.customName : '',
              breed: ov.breed !== undefined ? ov.breed : (baseItem.breed || ''),
              cardTitle: ov.cardTitle !== undefined ? ov.cardTitle : (baseItem.cardTitle || ''),
              cardDesc: ov.cardDesc !== undefined ? ov.cardDesc : (baseItem.cardDesc || ''),
              cardStats: ov.cardStats !== undefined ? ov.cardStats : (baseItem.cardStats || {}),
              stars: baseItem.stars,
              artStyle: baseItem.artStyle || 'cutout',
              hasAlpha: typeof baseItem.hasAlpha === 'boolean' ? baseItem.hasAlpha : true,
            };
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(resp));
        return;
      }

      const slots = Array.isArray(body.slots) ? body.slots.map(Number) : [];
      if (slots.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'slots is required' }));
        return;
      }

      if (faults.mode === '409' || slots.some((s) => faults.emptyStars.has(s))) {
        const missing = faults.emptyStars.size > 0
          ? [...new Set(slots.filter((s) => faults.emptyStars.has(s)))]
          : [slots[slots.length - 1]];
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          detail: `工坊星级库存不足，缺少 ${missing.join(', ')} 星素材`,
          missing_stars: missing,
        }));
        return;
      }

      const used = new Set();
      const items = [];
      for (let i = 0; i < slots.length; i++) {
        const reqStar = slots[i];
        const candidates = catalog.filter((c) => c.stars === reqStar && !used.has(c.id)
          && !faults.rejectedIds.has(c.id) && !faults.unlicensedIds.has(c.id));
        if (candidates.length === 0) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: `缺少 ${reqStar} 星不重复素材`, missing_stars: [reqStar] }));
          return;
        }
        const pick = candidates[Math.floor(Math.random() * candidates.length)];
        used.add(pick.id);

        let retId = pick.id;
        let retStars = pick.stars;
        let retSources = pick.sources;

        if (faults.mode === 'duplicate_id' && i > 0) {
          retId = items[0].id;
        }
        if (faults.mode === 'wrong_star' && i === 0) {
          retStars = reqStar === 5 ? 1 : 5;
        }
        if (faults.mode === 'bad_license' && i === 0) {
          retSources = [{ site: 'Unknown', url: '', author: 'Unknown', license: 'ALL RIGHTS RESERVED' }];
        }

        if (faults.mode === 'full_art_jpeg' && reqStar === 5) {
          const fullArtId = 'mock_s5_fullart_jpg';
          const srcWebp = path.join(PROJECT_ROOT, 'assets', 'cats', 'cat-r-02.webp');
          const jpegBuf = fs.existsSync(srcWebp)
            ? await sharp(srcWebp).flatten({ background: { r: 248, g: 210, b: 230 } }).jpeg({ quality: 88 }).toBuffer()
            : await sharp({ create: { width: 640, height: 860, channels: 3, background: { r: 248, g: 210, b: 230 } } })
                .jpeg({ quality: 88 })
                .toBuffer();
          byId.set(fullArtId, {
            id: fullArtId,
            stars: 5,
            name: '满版极光喵',
            version: 'mock-jpg-v1',
            buffer: jpegBuf,
            mime: 'image/jpeg',
            sources: retSources,
          });
          items.push({
            id: fullArtId,
            stars: 5,
            name: '满版极光喵',
            version: 'mock-jpg-v1',
            art_style: 'full_art',
            has_alpha: false,
            images: {
              jpeg: { path: `images/${fullArtId}/subject.jpg` },
            },
            sources: retSources,
          });
          continue;
        }

        const ov = faults.profileOverrides.get(pick.id) || {};
        items.push({
          id: retId,
          stars: retStars,
          name: ov.customName || ov.name || pick.name,
          customName: ov.customName !== undefined ? ov.customName : '',
          breed: ov.breed !== undefined ? ov.breed : '',
          cardTitle: ov.cardTitle !== undefined ? ov.cardTitle : '',
          cardDesc: ov.cardDesc !== undefined ? ov.cardDesc : '',
          cardStats: ov.cardStats !== undefined ? ov.cardStats : {},
          version: pick.version,
          images: {
            webp: { path: `images/${pick.id}/subject.webp` },
            thumbnail: { path: `images/${pick.id}/thumbnail.webp` },
          },
          sources: retSources,
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items }));
      return;
    }

    // GET /cats/integration/v1/images/:id/:file
    const m = urlObj.pathname.match(/^\/cats\/integration\/v1\/images\/([^/]+)\/([^/]+)$/);
    if (req.method === 'GET' && m) {
      if (faults.mode === 'external_redirect') {
        res.writeHead(302, { Location: 'https://evil.example.invalid/steal-token.webp' });
        res.end();
        return;
      }
      if (faults.mode === 'image_500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Upstream storage error');
        return;
      }
      if (faults.mode === 'corrupt_image') {
        res.writeHead(200, { 'Content-Type': 'image/webp' });
        res.end(Buffer.from('NOT_A_VALID_WEBP_FILE_1234567890_CORRUPT'));
        return;
      }
      const item = byId.get(m[1]);
      if (!item || (!item.buffer && !fs.existsSync(item.diskPath))) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Image not found' }));
        return;
      }
      const buf = item.buffer || fs.readFileSync(item.diskPath);
      res.writeHead(200, { 'Content-Type': item.mime || 'image/webp', 'Content-Length': String(buf.length) });
      res.end(buf);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Not Found' }));
  });

  return {
    server,
    faults,
    start(port = 0) {
      return new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          resolve({
            port: addr.port,
            baseUrl: `http://127.0.0.1:${addr.port}/cats/integration/v1/`,
            token,
          });
        });
      });
    },
    stop() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
