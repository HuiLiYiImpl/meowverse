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

  await test('Selected and licensed assets are checked on collection, image and replay', async () => {
    const old = app.stateStore.getCollectionSnapshot();
    const [, other] = old.cards;
    mock.faults.rejectedIds.add(firstCard.collectorId);
    mock.faults.unlicensedIds.add(other.collectorId);
    try {
      const response = await fetch(`${base}/api/collection`);
      assert.equal(response.status, 200);
      const snapshot = await response.json();
      for (const card of [firstCard, other]) {
        assert.ok(!snapshot.cards.some(item => item.id === card.id));
        assert.equal(snapshot.collection[card.id], undefined);
        assert.ok(!snapshot.history.some(entry => entry.cards.some(item => item.id === card.id)));
        assert.equal((await fetch(`${base}/${card.image}`)).status, 404);
      }
      const replay = await postDraw({ mode: 'single', requestId: 'req-single-001' });
      assert.equal(replay.status, 409);
      assert.equal(replay.json.error, 'ASSET_NO_LONGER_AVAILABLE');
      assert.deepEqual(app.stateStore.getCollectionSnapshot(), old);
    } finally {
      mock.faults.rejectedIds.clear();
      mock.faults.unlicensedIds.clear();
    }
    const restored = await fetch(`${base}/api/collection`).then(response => response.json());
    assert.ok(restored.cards.some(card => card.id === firstCard.id));
  });

  await test('15. Fail closed on offline collector + Server restart persistence + Zero token/file leak', async () => {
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
    const colRes = app.stateStore.getCollectionSnapshot();
    assert.equal(colRes.stats.totalPulls, snapBeforeRestart.stats.totalPulls);
    assert.equal(colRes.wallet.tickets, snapBeforeRestart.wallet.tickets);
    const found = colRes.cards.find((c) => c.id === savedCard.id);
    assert.ok(found);
    assert.deepEqual(found.appearance, savedCard.appearance);

    // Public endpoints only return assets after checking the current approval and license.
    const unavailable = await fetch(`${base}/api/collection`);
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).error, 'ASSET_STATUS_UNAVAILABLE');
    const imgRes = await fetch(`${base}/${savedCard.image}`);
    assert.equal(imgRes.status, 503);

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
      // Pull a 5★ card repeatedly with forced craft variants on an isolated playerId until hitting duplicate with 2 crafts
      const craftPlayerId = 'player-craft-test-19';
      const seen = new Map();
      let verifiedUpgrade = false;
      for (let i = 0; i < 8; i++) {
        const variant = i % 2 === 0 ? 'foil_star' : 'prism_crystal';
        const res = await app2.drawService.executeDraw({
          playerId: craftPlayerId,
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
            const colSnap = await fetch(`${base2}/api/collection`, {
              headers: { 'X-Meowverse-Player': craftPlayerId },
            }).then((r) => r.json());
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

    await test('21. Per-player isolation: Player A & Player B have separate collection, wallet, pity, history & shared asset cache', async () => {
      const aliceId = 'p_alice_isolation_0001';
      const bobId = 'p_bob_isolation_000002';

      // Brand-new Bob starts clean with 0 cards, 600 tickets, 0 pity, and is NOT persisted on read-only GET!
      const bobInitRes = await fetch(`${base2}/api/collection`, {
        headers: { 'X-Meow-Player-Id': bobId },
      });
      assert.equal(bobInitRes.status, 200);
      assert.ok((bobInitRes.headers.get('set-cookie') || '').includes(`meow_pid=${bobId}`));
      assert.ok((bobInitRes.headers.get('set-cookie') || '').includes('HttpOnly'));
      const bobInit = await bobInitRes.json();
      assert.equal(bobInit.cards.length, 0);
      assert.equal(bobInit.wallet.tickets, 600);
      assert.equal(bobInit.pity.urCounter, 0);
      assert.equal(bobInit.player.persisted, false);
      assert.equal(Object.prototype.hasOwnProperty.call(app2.stateStore.data.players, bobId), false);

      // Alice performs a 6-pull
      const aliceDrawRes = await fetch(`${base2}/api/draw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Meow-Player-Id': aliceId },
        body: JSON.stringify({ mode: 'six', requestId: 'req-alice-six-1' }),
      });
      assert.equal(aliceDrawRes.status, 200);
      const aliceDraw = await aliceDrawRes.json();
      assert.equal(aliceDraw.cards.length, 6);
      assert.equal(aliceDraw.wallet.tickets, 594);
      assert.equal(aliceDraw.player.id, aliceId);
      assert.match(aliceDraw.player.recoveryCode, /^MEOW-[A-Z2-9]{5}-[A-Z2-9]{5}$/);

      // Bob is still completely isolated (0 cards, 600 tickets, 0 pity)
      const bobAfterAlice = await fetch(`${base2}/api/collection`, {
        headers: { 'X-Meow-Player-Id': bobId },
      }).then((r) => r.json());
      assert.equal(bobAfterAlice.cards.length, 0);
      assert.equal(bobAfterAlice.wallet.tickets, 600);
      assert.equal(bobAfterAlice.pity.urCounter, 0);
      assert.equal(bobAfterAlice.history.length, 0);

      // Bob performs a 1-pull; gets own recoveryCode; Alice remains unaffected
      const bobDraw = await fetch(`${base2}/api/draw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Meow-Player-Id': bobId },
        body: JSON.stringify({ mode: 'single', requestId: 'req-bob-single-1' }),
      }).then((r) => r.json());
      assert.equal(bobDraw.ok, true);
      assert.equal(bobDraw.wallet.tickets, 599);
      assert.notEqual(bobDraw.player.recoveryCode, aliceDraw.player.recoveryCode);

      const aliceCol = await fetch(`${base2}/api/collection`, {
        headers: { 'X-Meow-Player-Id': aliceId },
      }).then((r) => r.json());
      assert.equal(aliceCol.wallet.tickets, 594);
      assert.equal(aliceCol.stats.totalPulls, 6);
      assert.equal(aliceCol.cards.length, 6);

      // Shared AssetCache serves Alice's and Bob's images without auth headers
      const sharedImg = await fetch(`${base2}/${aliceDraw.cards[0].image}`);
      assert.equal(sharedImg.status, 200);
    });

    await test('22. Dual-persistence (Cookie/Header fallback) & Cross-device Recovery Code restore', async () => {
      const aliceId = 'p_alice_isolation_0001';
      const aliceCol = await fetch(`${base2}/api/collection`, {
        headers: { 'X-Meow-Player-Id': aliceId },
      }).then((r) => r.json());
      const aliceCode = aliceCol.player.recoveryCode;
      assert.ok(aliceCode);

      // Case A: localStorage cleared (new random header) while HttpOnly cookie still present -> Cookie wins!
      const cookieWins = await fetch(`${base2}/api/config`, {
        headers: {
          Cookie: `meow_pid=${aliceId}`,
          'X-Meow-Player-Id': 'p_fresh_cleared_localstorage',
        },
      }).then((r) => r.json());
      assert.equal(cookieWins.player.id, aliceId);
      assert.equal(cookieWins.wallet.tickets, 594);

      // Case B: Cookie cleared while localStorage header still present -> Header wins & re-issues Cookie!
      const headerWinsRes = await fetch(`${base2}/api/config`, {
        headers: { 'X-Meow-Player-Id': aliceId },
      });
      assert.ok((headerWinsRes.headers.get('set-cookie') || '').includes(`meow_pid=${aliceId}`));
      const headerWins = await headerWinsRes.json();
      assert.equal(headerWins.player.id, aliceId);

      // Case C: Brand-new device restores Alice's profile using flexible lowercase/no-prefix code
      const looseCode = aliceCode.replace('MEOW-', '').replace('-', ' ').toLowerCase();
      const restoreRes = await fetch(`${base2}/api/profile/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Meow-Player-Id': 'p_brand_new_phone_9999' },
        body: JSON.stringify({ recoveryCode: looseCode }),
      });
      assert.equal(restoreRes.status, 200);
      assert.ok((restoreRes.headers.get('set-cookie') || '').includes(`meow_pid=${aliceId}`));
      const restored = await restoreRes.json();
      assert.equal(restored.player.id, aliceId);
      assert.equal(restored.wallet.tickets, 594);

      // Case D: Invalid format -> 400; unknown valid code -> 404
      const badFmt = await fetch(`${base2}/api/profile/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recoveryCode: 'BAD' }),
      });
      assert.equal(badFmt.status, 400);

      const notFound = await fetch(`${base2}/api/profile/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recoveryCode: 'MEOW-AAAAA-BBBBB' }),
      });
      assert.equal(notFound.status, 404);
    });

    await test('23. Malformed playerId security & read-only bot requests do not bloat players store', async () => {
      const beforePlayerCount = Object.keys(app2.stateStore.data.players).length;
      for (const badId of ['__proto__', 'constructor', 'prototype', '../etc/passwd', 'short']) {
        const res = await fetch(`${base2}/api/config`, {
          headers: { 'X-Meow-Player-Id': badId },
        });
        assert.equal(res.status, 200);
        const j = await res.json();
        assert.equal(j.player.id, 'default');
      }
      for (let i = 0; i < 15; i++) {
        const r = await fetch(`${base2}/api/config`, {
          headers: { 'X-Meow-Player-Id': `p_crawler_bot_probe_${String(i).padStart(4, '0')}` },
        });
        assert.equal(r.status, 200);
      }
      assert.equal(Object.keys(app2.stateStore.data.players).length, beforePlayerCount);
    });

    await test('24. Legacy v2 global db.json migrates cleanly to v3 default profile without leaking into new players', async () => {
      const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meowverse-v2-mig-'));
      try {
        const legacyDb = {
          version: 2,
          nextLocalSeq: 2,
          collectorMap: { leg_cat_1: 'cat_000001' },
          cards: {
            cat_000001: {
              id: 'cat_000001',
              collectorId: 'leg_cat_1',
              name: '旧档元老喵',
              rarity: 'UR',
              stars: 5,
              image: 'api/assets/cats/cat_000001/subject.webp',
              thumbnail: 'api/assets/cats/cat_000001/thumbnail.webp',
              appearance: { backgroundId: 'pink-nebula' },
            },
          },
          collection: {
            cat_000001: { count: 3, firstObtainedAt: 1000, lastObtainedAt: 2000, unlockedVariants: ['foil_star'], bestVariant: 'foil_star', variantCounts: { foil_star: 1 } },
          },
          pity: { urCounter: 42, totalPityUrs: 1, lastUrAt: 1500 },
          history: [{ requestId: 'old-1', timestamp: 2000, mode: 'single', cost: 1, cards: [] }],
          stats: { totalPulls: 43, totalPacks: 8, byRarity: { R: 25, SR: 12, SSR: 5, UR: 1 } },
          wallet: { tickets: 210, spent: 390 },
          requests: {},
        };
        fs.writeFileSync(path.join(migDir, 'db.json'), JSON.stringify(legacyDb, null, 2));

        const appMig = await createMeowverseServer({
          PORT: '0',
          HOST: '127.0.0.1',
          CAT_COLLECTOR_BASE_URL: mock2Info.baseUrl,
          CAT_COLLECTOR_TOKEN: mock2Info.token,
          STORAGE_DIR: migDir,
        });
        try {
          // Legacy default profile keeps 100% of old progress + gets a recovery code!
          const defSnap = appMig.stateStore.getCollectionSnapshot(null, 'default');
          assert.equal(defSnap.cards.length, 1);
          assert.equal(defSnap.cards[0].name, '旧档元老喵');
          assert.equal(defSnap.wallet.tickets, 210);
          assert.equal(appMig.stateStore.getPityState('default').urCounter, 42);
          assert.match(defSnap.player.recoveryCode, /^MEOW-[A-Z2-9]{5}-[A-Z2-9]{5}$/);

          // Brand-new browser player starts cleanly isolated with 0 cards & 600 tickets!
          const newSnap = appMig.stateStore.getCollectionSnapshot(null, 'p_brand_new_visitor_01');
          assert.equal(newSnap.cards.length, 0);
          assert.equal(newSnap.wallet.tickets, 600);
          assert.equal(appMig.stateStore.getPityState('p_brand_new_visitor_01').urCounter, 0);
        } finally {
          await appMig.stop().catch(() => {});
        }
      } finally {
        fs.rmSync(migDir, { recursive: true, force: true });
      }
    });

    await test('25. Collector-authored card profile fields hot-sync on /api/collection & revert cleanly when cleared', async () => {
      const syncPlayerId = 'p_profile_hotsync_0001';
      // Draw a 5-star card first using default fallback metadata
      const draw1 = await app2.drawService.executeDraw({
        playerId: syncPlayerId,
        mode: 'single',
        requestId: 'req-profile-sync-1',
        forcedSlots: [5],
      });
      const card0 = draw1.cards[0];
      const baseAppearance = JSON.parse(JSON.stringify(card0.appearance));
      const defaultTitle = card0.title;
      const defaultDesc = card0.desc;
      const defaultAppetite = card0.stats.appetite;

      try {
        // Admin edits card profile in Collector (custom name, breed, title, desc, partial stats)
        mock2.faults.profileOverrides.set(card0.collectorId, {
          customName: 'Niveous·本尊',
          breed: '神',
          cardTitle: '雪域猫神',
          cardDesc: '从沙发顶俯瞰全家的黑白大魔王',
          cardStats: { cuteness: 99, chaos: 12 },
        });

        const col1 = await fetch(`${base2}/api/collection`, {
          headers: { 'X-Meow-Player-Id': syncPlayerId },
        }).then((r) => r.json());
        const synced = col1.cards.find((c) => c.id === card0.id);
        assert.ok(synced);
        assert.equal(synced.name, 'Niveous·本尊');
        assert.equal(synced.breed, '神');
        assert.equal(synced.title, '雪域猫神');
        assert.equal(synced.desc, '从沙发顶俯瞰全家的黑白大魔王');
        assert.equal(synced.stats.cuteness, 99);
        assert.equal(synced.stats.chaos, 12);
        assert.equal(synced.stats.appetite, defaultAppetite, 'Unset stat must keep deterministic fallback');
        assert.deepEqual(synced.appearance, baseAppearance, 'Immutable base appearance must NEVER change');
        assert.equal(col1.history[0].cards[0].name, 'Niveous·本尊');

        // Clearing custom title/desc/stats back to empty in Collector cleanly restores deterministic fallbacks!
        mock2.faults.profileOverrides.set(card0.collectorId, {
          customName: 'Niveous·本尊',
          breed: '',
          cardTitle: '',
          cardDesc: '',
          cardStats: {},
        });
        const col2 = await fetch(`${base2}/api/collection`, {
          headers: { 'X-Meow-Player-Id': syncPlayerId },
        }).then((r) => r.json());
        const reverted = col2.cards.find((c) => c.id === card0.id);
        assert.equal(reverted.title, defaultTitle);
        assert.equal(reverted.desc, defaultDesc);
        assert.equal(reverted.breed, '5星甄选猫咪');
        assert.equal(reverted.stats.appetite, defaultAppetite);
        assert.deepEqual(reverted.appearance, baseAppearance);
      } finally {
        mock2.faults.profileOverrides.delete(card0.collectorId);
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
