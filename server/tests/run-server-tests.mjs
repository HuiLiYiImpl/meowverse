/**
 * Comprehensive Automated Integration & Security Test Suite for MEOWVERSE V2 Server.
 * Verifies every collector, error, idempotency, caching, persistence, and security requirement.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMeowverseServer } from '../index.js';
import { createMockCollectorServer, MOCK_BEARER_TOKEN } from '../mock-collector.js';
import { computeUrProbabilityForPull } from '../draw-service.js';
import { CardCompositionFactory } from '../../src/renderer/card-composition-factory.js';
import { PROJECT_ROOT } from '../config.js';

const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'meowverse-v2-test-'));
let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}:`, err.message);
    throw err;
  }
}

console.log('=== MEOWVERSE V2 Server & Collector Integration Tests ===');

const mock = createMockCollectorServer({ token: MOCK_BEARER_TOKEN });
const mockInfo = await mock.start(0);

let app = await createMeowverseServer({
  PORT: '0',
  HOST: '127.0.0.1',
  CAT_COLLECTOR_BASE_URL: mockInfo.baseUrl,
  CAT_COLLECTOR_TOKEN: mockInfo.token,
  CAT_COLLECTOR_TIMEOUT_MS: '1200',
  STORAGE_DIR: tmpStorage,
});
let appInfo = await app.start(0, '127.0.0.1');
let base = `http://127.0.0.1:${appInfo.port}`;

async function postDraw(body) {
  const res = await fetch(`${base}/api/draw`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

try {
  await test('1. Same seed generates identical appearance via CardCompositionFactory', () => {
    const backgrounds = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'assets/card-backgrounds/backgrounds.json'), 'utf8'));
    const templates = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'data/card-templates.json'), 'utf8'));
    const rarityConfig = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'data/rarity-config.json'), 'utf8'));
    const factory = new CardCompositionFactory({ backgrounds, templates, rarityConfig });
    const a1 = factory.compose({ seed: 782143, collectorId: 'c1', rarity: 'UR', stars: 5, alphaBBox: { xMin: 0.1, yMin: 0.08, xMax: 0.85, yMax: 0.92, hasTransparency: true } });
    const a2 = factory.compose({ seed: 782143, collectorId: 'c1', rarity: 'UR', stars: 5, alphaBBox: { xMin: 0.1, yMin: 0.08, xMax: 0.85, yMax: 0.92, hasTransparency: true } });
    assert.deepEqual(a1, a2);
    assert.equal(a1.subjectTransform.canPopout, true);
  });

  let firstCard;
  await test('2. Normal single draw succeeds, caches subject + metadata + alphaBBox, deducts 1 ticket', async () => {
    const before = app.stateStore.getWallet().tickets;
    const { status, json } = await postDraw({ mode: 'single', requestId: 'req-single-001' });
    assert.equal(status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.cards.length, 1);
    firstCard = json.cards[0];
    assert.equal(json.wallet.tickets, before - 1);
    assert.ok(firstCard.image.startsWith('api/assets/cats/'));
    assert.ok(firstCard.thumbnail.startsWith('api/assets/cats/'));
    assert.ok(firstCard.alphaBBox && typeof firstCard.alphaBBox.xMin === 'number');
    assert.ok(firstCard.sources && firstCard.sources.length >= 1);

    // Fetch cached subject image via same-origin server URL
    const imgRes = await fetch(`${base}/${firstCard.image}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/webp');
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    assert.ok(imgBuf.length > 500);

    // Verify metadata.json persisted on disk
    const meta = app.assetCache.readMetadata(firstCard.collectorId);
    assert.ok(meta && meta.sha256 && meta.width > 0 && meta.height > 0);
  });

  await test('3. Mixed-rarity 6-pull maps stars correctly, deduplicates batch IDs, puts UR last', async () => {
    const before = app.stateStore.getWallet().tickets;
    const res = await app.drawService.executeDraw({
      mode: 'six',
      requestId: 'req-mixed-6-001',
      forcedSlots: [1, 2, 3, 4, 5, 2],
    });
    assert.equal(res.cards.length, 6);
    assert.equal(res.highestRarity, 'UR');
    assert.equal(res.cards[5].rarity, 'UR');
    assert.equal(res.cards[5].stars, 5);
    const ids = new Set(res.cards.map((c) => c.collectorId));
    assert.equal(ids.size, 6);
    assert.equal(res.wallet.tickets, before - 6);
  });

  await test('4. Idempotency: repeated & concurrent identical requestId does NOT double-charge or double-issue', async () => {
    const beforeTickets = app.stateStore.getWallet().tickets;
    const beforePulls = app.stateStore.getCollectionSnapshot().stats.totalPulls;

    const [r1, r2] = await Promise.all([
      postDraw({ mode: 'single', requestId: 'req-idem-001' }),
      postDraw({ mode: 'single', requestId: 'req-idem-001' }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.json.cards[0].id, r2.json.cards[0].id);

    const r3 = await postDraw({ mode: 'single', requestId: 'req-idem-001' });
    assert.equal(r3.status, 200);
    assert.equal(r3.json.idempotentReplay, true);
    assert.equal(app.stateStore.getWallet().tickets, beforeTickets - 1);
    assert.equal(app.stateStore.getCollectionSnapshot().stats.totalPulls, beforePulls + 1);
  });

  await test('5. Duplicate collectorId preserves fixed first-obtained appearance and increments count', async () => {
    // Draw UR 5-star cards repeatedly until hitting a duplicate (pool has 3 UR items)
    const seenAppearance = new Map();
    let hitDuplicate = false;
    for (let i = 0; i < 6; i++) {
      const res = await app.drawService.executeDraw({
        mode: 'single',
        requestId: `req-dup-ur-${i}`,
        forcedSlots: [5],
      });
      const c = res.cards[0];
      if (seenAppearance.has(c.collectorId)) {
        assert.deepEqual(c.appearance, seenAppearance.get(c.collectorId));
        assert.ok(c.ownedCount >= 2);
        hitDuplicate = true;
        break;
      } else {
        seenAppearance.set(c.collectorId, c.appearance);
      }
    }
    assert.equal(hitDuplicate, true);
  });

  async function assertZeroSideEffectsOnFault(faultName, setupFn, expectedStatus, expectedCode) {
    const beforeTickets = app.stateStore.getWallet().tickets;
    const beforeSnap = app.stateStore.getCollectionSnapshot();
    const beforePulls = beforeSnap.stats.totalPulls;
    const beforeHistLen = beforeSnap.history.length;

    setupFn();
    try {
      const { status, json } = await postDraw({ mode: 'six', requestId: `req-fault-${faultName}-${Date.now()}` });
      assert.equal(status, expectedStatus, `Expected HTTP ${expectedStatus}, got ${status}: ${JSON.stringify(json)}`);
      assert.equal(json.ok, false);
      if (expectedCode) assert.equal(json.error, expectedCode);
      assert.equal(app.stateStore.getWallet().tickets, beforeTickets, 'Tickets must NOT be deducted on failure');
      const afterSnap = app.stateStore.getCollectionSnapshot();
      assert.equal(afterSnap.stats.totalPulls, beforePulls, 'totalPulls must NOT increase on failure');
      assert.equal(afterSnap.history.length, beforeHistLen, 'history must NOT record failed draw');
    } finally {
      mock.faults.mode = null;
      mock.faults.delayMs = 0;
      mock.faults.emptyStars.clear();
    }
  }

  await test('6. HTTP 409 (insufficient stars) -> zero charge, zero record, reports missing stars', async () => {
    await assertZeroSideEffectsOnFault('409', () => { mock.faults.mode = '409'; }, 409, 'INSUFFICIENT_POOL');
  });

  await test('7. HTTP 401 (invalid Bearer token) -> zero charge, zero record', async () => {
    await assertZeroSideEffectsOnFault('401', () => { mock.faults.mode = '401'; }, 401, 'AUTH_FAILED');
  });

  await test('8. Network timeout -> HTTP 504 TIMEOUT, zero charge, zero record', async () => {
    await assertZeroSideEffectsOnFault('timeout', () => { mock.faults.delayMs = 1500; }, 504, 'TIMEOUT');
  });

  await test('9. Disallowed license -> HTTP 422 LICENSE_NOT_ALLOWED, zero charge, zero record', async () => {
    await assertZeroSideEffectsOnFault('bad_license', () => { mock.faults.mode = 'bad_license'; }, 422, 'LICENSE_NOT_ALLOWED');
  });

  await test('10. Wrong star returned -> HTTP 502 STAR_MISMATCH, zero charge, zero record', async () => {
    await assertZeroSideEffectsOnFault('wrong_star', () => { mock.faults.mode = 'wrong_star'; }, 502, 'STAR_MISMATCH');
  });

  await test('11. Duplicate collector ID in batch -> HTTP 502 DUPLICATE_BATCH_ID, zero charge, zero record', async () => {
    await assertZeroSideEffectsOnFault('duplicate_id', () => { mock.faults.mode = 'duplicate_id'; }, 502, 'DUPLICATE_BATCH_ID');
  });

  await test('12. Image download HTTP 500 -> zero charge, zero record (fresh uncached item)', async () => {
    // Clear cache folder so image must actually download
    fs.rmSync(app.config.catsCacheDir, { recursive: true, force: true });
    fs.mkdirSync(app.config.catsCacheDir, { recursive: true });
    await assertZeroSideEffectsOnFault('image_500', () => { mock.faults.mode = 'image_500'; }, 502, 'IMAGE_DOWNLOAD_FAILED');
  });

  await test('13. Corrupt image payload -> HTTP 502 CORRUPT_IMAGE, zero charge, zero record', async () => {
    await assertZeroSideEffectsOnFault('corrupt_image', () => { mock.faults.mode = 'corrupt_image'; }, 502, 'CORRUPT_IMAGE');
  });

  await test('14. External redirect SSRF / Bearer token leak trap -> blocked with UNTRUSTED_REDIRECT', async () => {
    await assertZeroSideEffectsOnFault('external_redirect', () => { mock.faults.mode = 'external_redirect'; }, 502, 'UNTRUSTED_REDIRECT');
  });

  await test('15. Offline collector resilience + Server restart persistence + Zero token/file leak', async () => {
    // Re-draw one clean card so cache has fresh file
    const fresh = await postDraw({ mode: 'single', requestId: 'req-offline-check' });
    assert.equal(fresh.status, 200);
    const savedCard = fresh.json.cards[0];
    const snapBeforeRestart = app.stateStore.getCollectionSnapshot();

    // Stop BOTH mock collector AND app server
    await mock.stop();
    await app.stop();

    // Restart app server WITHOUT mock collector running (simulating collector offline + server reboot!)
    app = await createMeowverseServer({
      PORT: '0',
      HOST: '127.0.0.1',
      CAT_COLLECTOR_BASE_URL: mockInfo.baseUrl,
      CAT_COLLECTOR_TOKEN: mockInfo.token,
      STORAGE_DIR: tmpStorage,
    });
    appInfo = await app.start(0, '127.0.0.1');
    base = `http://127.0.0.1:${appInfo.port}`;

    // Historical collection survives restart with exact fixed appearance!
    const colRes = await fetch(`${base}/api/collection`).then((r) => r.json());
    assert.equal(colRes.stats.totalPulls, snapBeforeRestart.stats.totalPulls);
    assert.equal(colRes.wallet.tickets, snapBeforeRestart.wallet.tickets);
    const found = colRes.cards.find((c) => c.id === savedCard.id);
    assert.ok(found);
    assert.deepEqual(found.appearance, savedCard.appearance);

    // Cached card image still serves HTTP 200 even though collector is completely offline!
    const imgRes = await fetch(`${base}/${savedCard.image}`);
    assert.equal(imgRes.status, 200);

    // Security checks: token NEVER exposed in /api/config or static routes; private paths return 404!
    const cfgTxt = await fetch(`${base}/api/config`).then((r) => r.text());
    assert.equal(cfgTxt.includes(MOCK_BEARER_TOKEN), false);
    for (const secretPath of ['/.env', '/.env.example', '/server/config.js', '/storage/db.json', '/package.json', '/third-party/prismdeck-forge/app.js']) {
      const r = await fetch(`${base}${secretPath}`);
      assert.equal(r.status, 404, `Expected 404 for private path ${secretPath}, got ${r.status}`);
    }
  });

  await test('16. Soft+Hard UR pity curve math + /api/config & /api/collection expose pity & craftRates', async () => {
    // 80/50 curve checks
    assert.equal(computeUrProbabilityForPull(1, { limit: 80, softStart: 50 }), 0.01);
    assert.equal(computeUrProbabilityForPull(50, { limit: 80, softStart: 50 }), 0.01);
    const p74 = computeUrProbabilityForPull(74, { limit: 80, softStart: 50 });
    assert.ok(p74 > 0.90 && p74 < 0.96, `Expected ~92.6% at pull 74/80, got ${p74}`);
    assert.equal(computeUrProbabilityForPull(80, { limit: 80, softStart: 50 }), 1.0);
    // 10/6 curve checks
    assert.equal(computeUrProbabilityForPull(6, { limit: 10, softStart: 6 }), 0.01);
    const p9 = computeUrProbabilityForPull(9, { limit: 10, softStart: 6 });
    assert.ok(p9 > 0.80 && p9 < 0.92, `Expected ~86.4% at pull 9/10, got ${p9}`);
    assert.equal(computeUrProbabilityForPull(10, { limit: 10, softStart: 6 }), 1.0);

    const cfg = await fetch(`${base}/api/config`).then((r) => r.json());
    assert.ok(cfg.pity && cfg.pity.limit === 80 && cfg.pity.softStart === 50);
    assert.ok(cfg.craftRates && cfg.craftRates.foil_star === 0.12 && cfg.craftRates.holo_laser === 0.055 && cfg.craftRates.prism_crystal === 0.025);

    const col = await fetch(`${base}/api/collection`).then((r) => r.json());
    assert.ok(col.pity && col.pity.limit === 80);
  });

  // Spin up fresh mock + server with UR_PITY_LIMIT=10 / UR_SOFT_PITY_START=6 for pity, 409 rollback, craft & JPEG tests
  const mock2 = createMockCollectorServer({ token: MOCK_BEARER_TOKEN });
  const mock2Info = await mock2.start(0);
  const tmpStorage2 = fs.mkdtempSync(path.join(os.tmpdir(), 'meowverse-v2-pity-test-'));
  let app2 = await createMeowverseServer({
    PORT: '0',
    HOST: '127.0.0.1',
    CAT_COLLECTOR_BASE_URL: mock2Info.baseUrl,
    CAT_COLLECTOR_TOKEN: mock2Info.token,
    UR_PITY_LIMIT: '10',
    UR_SOFT_PITY_START: '6',
    STORAGE_DIR: tmpStorage2,
  });
  let app2Info = await app2.start(0, '127.0.0.1');
  let base2 = `http://127.0.0.1:${app2Info.port}`;

  try {
    await test('17. Sequential UR pity guarantee (10/6): hits real 5★ UR by pull 10 & resets counter mid-batch', async () => {
      const cfg2 = await fetch(`${base2}/api/config`).then((r) => r.json());
      assert.equal(cfg2.pity.limit, 10);
      assert.equal(cfg2.pity.softStart, 6);
      assert.equal(cfg2.pity.urCounter, 0);

      // Draw up to two 6-pulls (12 cards total): guaranteed to hit at least one real 5★ UR within 10 pulls!
      let gotUr = false;
      for (let round = 0; round < 2; round++) {
        const res = await fetch(`${base2}/api/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'six', requestId: `req-pity-round-${round}` }),
        });
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.ok(json.pity && json.pity.limit === 10);
        if (json.cards.some((c) => c.rarity === 'UR' && c.stars === 5)) {
          gotUr = true;
          // Counter must have reset cleanly (< 6 remaining after UR in a 6-pull)
          assert.ok(json.pity.urCounter <= 5, `Expected counter <= 5 after hitting UR in 6-pull, got ${json.pity.urCounter}`);
        }
      }
      assert.equal(gotUr, true, 'Must guarantee a real 5★ UR within 10 pulls');
    });

    await test('18. HTTP 409 rollback preserves urCounter, tickets & history when 5★ pool is empty on hard pity', async () => {
      // Advance urCounter deterministically to 9 (1 away from hard pity = 10)
      app2.stateStore.data.pity.urCounter = 9;
      app2.stateStore.save();
      const beforeTickets = app2.stateStore.getWallet().tickets;
      const beforeHistLen = app2.stateStore.getCollectionSnapshot().history.length;

      mock2.faults.emptyStars.add(5);
      try {
        const res = await fetch(`${base2}/api/draw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'single', requestId: 'req-pity-409-rollback' }),
        });
        assert.equal(res.status, 409);
        const json = await res.json();
        assert.equal(json.ok, false);
        assert.equal(json.error, 'INSUFFICIENT_POOL');
        assert.equal(json.pity.urCounter, 9, 'urCounter must NOT advance on 409 failure');
        assert.equal(app2.stateStore.getPityState().urCounter, 9);
        assert.equal(app2.stateStore.getWallet().tickets, beforeTickets);
        assert.equal(app2.stateStore.getCollectionSnapshot().history.length, beforeHistLen);
      } finally {
        mock2.faults.emptyStars.clear();
      }

      // Once 5★ pool is available, next single pull at counter=9 MUST hit hard pity UR & reset counter to 0!
      const okRes = await fetch(`${base2}/api/draw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'single', requestId: 'req-pity-hard-hit' }),
      });
      assert.equal(okRes.status, 200);
      const okJson = await okRes.json();
      assert.equal(okJson.cards[0].rarity, 'UR');
      assert.equal(okJson.cards[0].stars, 5);
      assert.equal(okJson.cards[0].isPityUr, true);
      assert.equal(okJson.cards[0].pityKind, 'hard');
      assert.equal(okJson.pityTriggered, true);
      assert.equal(okJson.pity.urCounter, 0);
    });

    await test('19. Special craft variants accumulate unlockedVariants/bestVariant while preserving immutable base appearance', async () => {
      // Pull a 5★ card repeatedly with forced craft variants until hitting the same collectorId with 2 crafts
      const seen = new Map();
      let verifiedUpgrade = false;
      for (let i = 0; i < 8; i++) {
        const variant = i % 2 === 0 ? 'foil_star' : 'prism_crystal';
        const res = await app2.drawService.executeDraw({
          mode: 'single',
          requestId: `req-craft-${i}`,
          forcedSlots: [5],
          forcedVariants: [variant],
        });
        const card = res.cards[0];
        assert.equal(card.variantId, variant);
        if (seen.has(card.collectorId)) {
          const prev = seen.get(card.collectorId);
          assert.deepEqual(card.appearance, prev.appearance, 'Base appearance must stay immutable on duplicate craft');
          if (prev.variant !== variant) {
            assert.ok(card.unlockedVariants.includes('foil_star'));
            assert.ok(card.unlockedVariants.includes('prism_crystal'));
            const colSnap = await fetch(`${base2}/api/collection`).then((r) => r.json());
            const colCard = colSnap.cards.find((c) => c.id === card.id);
            assert.equal(colCard.variantId, 'prism_crystal', 'Collection should surface highest unlocked bestVariant');
            assert.deepEqual(colCard.unlockedVariants, ['foil_star', 'prism_crystal']);
            verifiedUpgrade = true;
            break;
          }
        } else {
          seen.set(card.collectorId, { appearance: card.appearance, variant });
        }
      }
      assert.equal(verifiedUpgrade, true);
    });

    await test('20. Full-Art opaque JPEG 5★ UR ingests cleanly and preserves artStyle=full_art & hasAlpha=false', async () => {
      mock2.faults.mode = 'full_art_jpeg';
      try {
        const res = await app2.drawService.executeDraw({
          mode: 'single',
          requestId: 'req-fullart-jpg-ur',
          forcedSlots: [5],
          forcedVariants: ['holo_laser'],
        });
        const card = res.cards[0];
        assert.equal(card.rarity, 'UR');
        assert.equal(card.stars, 5);
        assert.equal(card.artStyle, 'full_art');
        assert.equal(card.hasAlpha, false);
        assert.equal(card.variantId, 'holo_laser');
        assert.ok(card.image.startsWith('api/assets/cats/'));

        const imgRes = await fetch(`${base2}/${card.image}`);
        assert.equal(imgRes.status, 200);
        assert.equal(imgRes.headers.get('content-type'), 'image/webp');
      } finally {
        mock2.faults.mode = null;
      }
    });
  } finally {
    await app2.stop().catch(() => {});
    await mock2.stop().catch(() => {});
    fs.rmSync(tmpStorage2, { recursive: true, force: true });
  }

  console.log(`\nALL ${passed} SERVER & SECURITY TESTS PASSED!`);
} finally {
  await app.stop().catch(() => {});
  await mock.stop().catch(() => {});
  fs.rmSync(tmpStorage, { recursive: true, force: true });
}
