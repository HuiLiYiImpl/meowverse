/**
 * Transactional Formal Draw Service.
 *
 * Pipeline:
 * 1. Request-level idempotency check (same requestId never double-draws or double-charges).
 * 2. Roll rarities from rarity-config.json (R 60%, SR 30%, SSR 9%, UR 1%) & map to collector stars.
 * 3. Single batch POST draw to Cat PNG Collector.
 * 4. Validate response, unique IDs, exact star alignment, and license allowlist.
 * 5. Download & verify all transparent subject images + thumbnails into AssetCache (bounded concurrency).
 * 6. Generate deterministic fixed CardCompositionFactory appearance (or reuse existing for duplicates).
 * 7. Reorder highest rarity into final reveal slot.
 * 8. Atomically commit ticket deduction + collection + history + idempotency ledger ONLY after 100% success!
 */

import crypto from 'node:crypto';
import { CollectorError } from './collector-client.js';
import { DEFAULT_PLAYER_ID, normalizePlayerId } from './state-store.js';
import {
  rollCraftVariant,
  getCraftRank,
  getCraftVariantMeta,
} from '../src/renderer/card-composition-factory.js';

const RARITY_RANK = { R: 1, SR: 2, SSR: 3, UR: 4 };

/**
 * Modern soft-pity + hard-pity UR probability curve for the N-th pull since last UR (1-indexed).
 * - Default 80/50 curve:
 *     1..50: 1.0% | 55: 12% | 60: 23% | 68: 55% | 72: 80% | 74: ~93% | 75..79: 95~99% | 80: 100%
 * - Test 10/6 curve:
 *     1..6:  1.0% |  7: 17% |  8: 39% |  9: 86% | 10: 100%
 */
export function computeUrProbabilityForPull(pullNumber, { limit = 80, softStart = 50, baseRate = 0.01 } = {}) {
  const safeLimit = Math.max(1, Math.floor(Number(limit) || 80));
  const safeBase = Math.max(0.0001, Math.min(0.99, Number(baseRate) || 0.01));
  const safeSoft =
    safeLimit <= 1
      ? 1
      : Math.max(1, Math.min(safeLimit - 1, Math.floor(Number(softStart) || Math.round(safeLimit * 0.625))));
  const n = Math.max(1, Math.floor(Number(pullNumber) || 1));

  if (n >= safeLimit) return 1.0;
  if (n <= safeSoft) return safeBase;

  const prog = (n - safeSoft) / Math.max(1, safeLimit - safeSoft);
  if (prog <= 0.45) {
    return safeBase + (prog / 0.45) * Math.max(0, 0.30 - safeBase);
  }
  if (prog <= 0.78) {
    return 0.30 + ((prog - 0.45) / 0.33) * 0.62;
  }
  return Math.min(0.99, 0.92 + ((prog - 0.78) / 0.22) * 0.07);
}

export function buildPitySnapshot(pityState, { limit = 80, softStart = 50, baseRate = 0.01 } = {}) {
  const safeLimit = Math.max(1, Math.floor(Number(limit) || 80));
  const safeSoft =
    safeLimit <= 1
      ? 1
      : Math.max(1, Math.min(safeLimit - 1, Math.floor(Number(softStart) || Math.round(safeLimit * 0.625))));
  const urCounter = Math.max(0, Math.floor(Number(pityState?.urCounter || 0)));
  const totalPityUrs = Math.max(0, Math.floor(Number(pityState?.totalPityUrs || 0)));
  const nextPullNum = urCounter + 1;
  const nextUrProb = computeUrProbabilityForPull(nextPullNum, {
    limit: safeLimit,
    softStart: safeSoft,
    baseRate,
  });
  return {
    urCounter,
    limit: safeLimit,
    softStart: safeSoft,
    nextUrProb: Number(nextUrProb.toFixed(4)),
    inSoftPity: nextPullNum > safeSoft || nextPullNum >= safeLimit,
    totalPityUrs,
  };
}

function cryptoRandFloat() {
  return crypto.randomBytes(4).readUInt32BE(0) / 4294967296;
}

function cryptoSeed() {
  return crypto.randomBytes(4).readUInt32BE(0) || 20260501;
}

async function mapWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function runner() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await workerFn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

export class DrawService {
  constructor({ config, collectorClient, assetCache, stateStore, compositionFactory, rarityConfig, sourceMode }) {
    this.config = config;
    this.collectorClient = collectorClient;
    this.assetCache = assetCache;
    this.stateStore = stateStore;
    this.compositionFactory = compositionFactory;
    this.rarityConfig = rarityConfig;
    this.sourceMode = sourceMode; // 'real' | 'mock' | 'unconfigured'
    this.inFlight = new Map(); // requestId -> Promise
  }

  getPityConfig() {
    return {
      limit: this.config.urPityLimit || 80,
      softStart: this.config.urSoftPityStart || 50,
      baseRate: Number(this.rarityConfig?.rates?.UR ?? 0.01),
    };
  }

  getPityStatus(pityStateOverride = null, playerId = DEFAULT_PLAYER_ID) {
    return buildPitySnapshot(pityStateOverride || this.stateStore.getPityState(playerId), this.getPityConfig());
  }

  rollNonUrRarity() {
    const rates = this.rarityConfig.rates;
    const ssr = Math.max(0, Number(rates.SSR ?? 0.09));
    const sr = Math.max(0, Number(rates.SR ?? 0.30));
    const rRate = Math.max(0, Number(rates.R ?? 0.60));
    const total = ssr + sr + rRate;
    if (total <= 0) return 'R';
    const x = cryptoRandFloat() * total;
    if (x < ssr) return 'SSR';
    if (x < ssr + sr) return 'SR';
    return 'R';
  }

  rollBatchPlan(count, startCounter, forcedSlots = null) {
    const pityCfg = this.getPityConfig();
    let counter = Math.max(0, Math.floor(Number(startCounter) || 0));
    let pityTriggeredCount = 0;
    let hitAnyUr = false;
    const slotRarities = [];
    const slots = [];
    const slotPityMeta = [];

    if (Array.isArray(forcedSlots) && forcedSlots.length > 0) {
      for (const rawStar of forcedSlots) {
        const star = Number(rawStar);
        const rarity = star >= 5 ? 'UR' : star === 4 ? 'SSR' : star === 3 ? 'SR' : 'R';
        if (rarity === 'UR') {
          const nextPull = counter + 1;
          const isHard = nextPull >= pityCfg.limit;
          const isSoft = !isHard && nextPull > pityCfg.softStart;
          const isPityUr = isHard || isSoft;
          const pityKind = isHard ? 'hard' : isSoft ? 'soft' : null;
          counter = 0;
          hitAnyUr = true;
          if (isPityUr) pityTriggeredCount += 1;
          slotPityMeta.push({ isPityUr, pityKind });
        } else {
          counter += 1;
          slotPityMeta.push({ isPityUr: false, pityKind: null });
        }
        slots.push(star);
        slotRarities.push(rarity);
      }
    } else {
      for (let i = 0; i < count; i++) {
        const nextPull = counter + 1;
        const urProb = computeUrProbabilityForPull(nextPull, pityCfg);
        if (cryptoRandFloat() < urProb) {
          const isHard = nextPull >= pityCfg.limit;
          const isSoft = !isHard && nextPull > pityCfg.softStart;
          const isPityUr = isHard || isSoft;
          const pityKind = isHard ? 'hard' : isSoft ? 'soft' : null;
          counter = 0;
          hitAnyUr = true;
          if (isPityUr) pityTriggeredCount += 1;
          slotRarities.push('UR');
          slots.push(5);
          slotPityMeta.push({ isPityUr, pityKind });
        } else {
          counter = nextPull;
          const rarity = this.rollNonUrRarity();
          slotRarities.push(rarity);
          slots.push(this.rarityToStar(rarity));
          slotPityMeta.push({ isPityUr: false, pityKind: null });
        }
      }
    }

    return {
      slotRarities,
      slots,
      slotPityMeta,
      pityUpdate: {
        nextUrCounter: counter,
        pityTriggeredCount,
        hitAnyUr,
      },
    };
  }

  rarityToStar(rarity) {
    if (rarity === 'UR') return 5;
    if (rarity === 'SSR') return 4;
    if (rarity === 'SR') return 3;
    // R -> 1 or 2 stars with configurable weights (default equal 50/50)
    const [w1, w2] = this.config.rStarWeights;
    const total = w1 + w2;
    if (total <= 0) return cryptoRandFloat() < 0.5 ? 1 : 2;
    return cryptoRandFloat() * total < w1 ? 1 : 2;
  }

  /**
   * Execute an idempotent formal draw scoped to `playerId`.
   * Accepts optional `forcedSlots` / `forcedVariants` strictly for automated server verification tests.
   */
  async executeDraw({ mode = 'six', requestId = '', playerId = DEFAULT_PLAYER_ID, forcedSlots = null, forcedVariants = null }) {
    const cleanPlayerId = normalizePlayerId(playerId);
    const cleanMode = mode === 'single' ? 'single' : 'six';
    const cleanReqId = String(requestId || '').trim() || `req_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const flightKey = `${cleanPlayerId}::${cleanReqId}`;

    // 1. Idempotency replay for already-completed request (scoped per player)
    const existingReq = this.stateStore.getRequest(cleanReqId, cleanPlayerId);
    if (existingReq && existingReq.status === 'completed' && existingReq.response) {
      const profiles = await this.requireEligible(existingReq.response.cards, { includeProfiles: true });
      const syncedCards = profiles.size > 0
        ? this.syncCardsWithProfiles(existingReq.response.cards, profiles)
        : existingReq.response.cards;
      return {
        ...existingReq.response,
        cards: syncedCards,
        idempotentReplay: true,
      };
    }

    // 2. Deduplicate concurrent identical requestId for this player
    if (this.inFlight.has(flightKey)) {
      return this.inFlight.get(flightKey);
    }

    const promise = this._runDrawInternal({
      playerId: cleanPlayerId,
      mode: cleanMode,
      requestId: cleanReqId,
      forcedSlots,
      forcedVariants,
    });
    this.inFlight.set(flightKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(flightKey);
    }
  }

  /**
   * Merge Collector-authored profile fields (`customName`, `breed`, `cardTitle`, `cardDesc`, `cardStats`)
   * cleanly over deterministic rarity fallbacks derived from `card.appearance.seed`.
   * Any field left blank in Collector falls back cleanly; clearing a custom field restores its default!
   * NEVER mutates `card.appearance`.
   */
  applyCollectorProfile(card, profile, { fallbackMeta = null } = {}) {
    if (!card) return card;
    const rarity = card.rarity || 'R';
    const stars = card.stars || (rarity === 'UR' ? 5 : rarity === 'SSR' ? 4 : rarity === 'SR' ? 3 : 2);
    const seed = Number(card.appearance?.seed) || 20260501;
    const meta =
      fallbackMeta ||
      this.compositionFactory.generateFallbackMeta(seed, rarity, stars, profile?.name || card.originalName || card.name);

    const customName = typeof profile?.customName === 'string' ? profile.customName.trim() : '';
    const customBreed = typeof profile?.breed === 'string' ? profile.breed.trim() : '';
    const customTitle = typeof profile?.cardTitle === 'string' ? profile.cardTitle.trim() : '';
    const customDesc = typeof profile?.cardDesc === 'string' ? profile.cardDesc.trim() : '';
    const customStats = profile?.cardStats && typeof profile.cardStats === 'object' ? profile.cardStats : {};

    const resolvedStats = {};
    for (const key of ['cuteness', 'clinginess', 'appetite', 'chaos']) {
      const val = customStats[key];
      resolvedStats[key] =
        typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100
          ? Math.round(val)
          : meta.stats[key];
    }

    return {
      ...card,
      name: customName || card.name || meta.name,
      originalName: profile?.name ?? card.originalName ?? '',
      breed: customBreed || `${stars}星甄选猫咪`,
      breedGroup: customBreed || `${stars}星猫咪`,
      title: customTitle || meta.title,
      desc: customDesc || meta.desc,
      stats: resolvedStats,
      ...(profile?.artStyle ? { artStyle: profile.artStyle } : {}),
      ...(typeof profile?.hasAlpha === 'boolean' ? { hasAlpha: profile.hasAlpha } : {}),
    };
  }

  syncCardsWithProfiles(cards, profilesMap) {
    if (!Array.isArray(cards) || !profilesMap || profilesMap.size === 0) return cards;
    const updated = cards.map((card) => {
      const profile = profilesMap.get(card.collectorId);
      return profile ? this.applyCollectorProfile(card, profile) : card;
    });
    this.stateStore.syncCardProfiles(updated);
    return updated;
  }

  async requireEligible(cards, { includeProfiles = false } = {}) {
    const ids = cards.map(card => card.collectorId);
    const { ids: available, profiles } = await this.collectorClient.checkAvailability(ids, { includeProfiles });
    if (ids.some(id => !available.has(id))) {
      throw new CollectorError('ASSET_NO_LONGER_AVAILABLE', 409, '抽卡结果含已撤回或缺少授权的素材');
    }
    return profiles;
  }

  async _runDrawInternal({ playerId, mode, requestId, forcedSlots, forcedVariants }) {
    const count = mode === 'single' ? 1 : 6;
    const cost = count;

    // Pre-check player's ticket balance (NOT deducted yet!)
    if (this.stateStore.getWallet(playerId).tickets < cost) {
      throw new CollectorError('INSUFFICIENT_TICKETS', 400, `抽卡券不足（需要 ${cost} 张）`);
    }

    if (this.sourceMode === 'unconfigured') {
      throw new CollectorError(
        'COLLECTOR_UNCONFIGURED',
        503,
        '服务端尚未配置 CAT_COLLECTOR_TOKEN，请在 .env 中配置真实工坊令牌后进行正式抽卡，或点击顶部「演出预览」体验 3D 抽卡。'
      );
    }

    // 1. Plan rarities, soft/hard pity progression, and collector star slots BEFORE mutating stateStore!
    // If upstream returns HTTP 409 / timeout / error, player's pity remains 100% untouched.
    const startPity = this.stateStore.getPityState(playerId);
    const { slotRarities, slots, slotPityMeta, pityUpdate } = this.rollBatchPlan(
      count,
      startPity.urCounter,
      forcedSlots
    );

    // 2. Single batch draw request to Cat PNG Collector (strict validation inside CollectorClient)
    const collectorItems = await this.collectorClient.draw(slots, slotRarities);

    // 3. Download & cache ALL images with bounded concurrency BEFORE committing any balance or records!
    const preparedList = await mapWithConcurrency(collectorItems, 3, async (item, idx) => {
      const rarity = slotRarities[idx];
      const existingCard = this.stateStore.getExistingCardByCollectorId(item.collectorId);
      const tentativeStableId = existingCard?.id || this.stateStore.peekNextStableId(idx);

      const cacheMeta = await this.assetCache.ensureCached(item, tentativeStableId, this.collectorClient);
      const hasAlpha =
        typeof item.hasAlpha === 'boolean'
          ? item.hasAlpha
          : typeof cacheMeta.hasAlpha === 'boolean'
            ? cacheMeta.hasAlpha
            : Boolean(cacheMeta.hasTransparency);
      const artStyle = item.artStyle || cacheMeta.artStyle || (hasAlpha ? 'cutout' : 'full_art');

      // Independent 3-tier special craft roll across ALL rarities (12% 星碎闪 / 5.5% 虹彩镭射 / 2.5% 碎钻折光)
      const rolledVariantId =
        Array.isArray(forcedVariants) && idx < forcedVariants.length
          ? getCraftVariantMeta(forcedVariants[idx])?.id || null
          : rollCraftVariant(cryptoRandFloat);

      let cardRecord;
      if (existingCard) {
        // Duplicate pull: preserve first-obtained base visual appearance verbatim,
        // while applying any updated collector-authored name/breed/title/desc/stats!
        cardRecord = this.applyCollectorProfile(
          {
            ...existingCard,
            stars: item.stars,
            sources: item.sources,
            artStyle,
            hasAlpha,
            alphaBBox: cacheMeta.alphaBBox,
            dimensions: { width: cacheMeta.width, height: cacheMeta.height },
          },
          item
        );
      } else {
        const appearanceSeed = cryptoSeed();
        const appearance = this.compositionFactory.compose({
          seed: appearanceSeed,
          collectorId: item.collectorId,
          rarity,
          stars: item.stars,
          alphaBBox: cacheMeta.alphaBBox,
        });
        const usedNames = new Set(Object.values(this.stateStore.data?.cards || {}).map((c) => c.name));
        let meta = this.compositionFactory.generateFallbackMeta(
          appearanceSeed,
          rarity,
          item.stars,
          item.name
        );
        if (!item.customName) {
          for (let attempt = 1; attempt <= 12 && usedNames.has(meta.name); attempt++) {
            meta = this.compositionFactory.generateFallbackMeta(
              (appearanceSeed + attempt * 2654435761) >>> 0,
              rarity,
              item.stars,
              item.name
            );
          }
        }

        const baseRecord = {
          id: tentativeStableId,
          collectorId: item.collectorId,
          sourceType: 'collector',
          name: item.customName || meta.name,
          originalName: item.name || '',
          enName: `STAR ${item.stars} · ${rarity}`,
          breed: `${item.stars}星甄选猫咪`,
          breedGroup: `${item.stars}星猫咪`,
          title: meta.title,
          desc: meta.desc,
          stats: meta.stats,
          stars: item.stars,
          rarity,
          variantId: null,
          artStyle,
          hasAlpha,
          appearance,
          alphaBBox: cacheMeta.alphaBBox,
          dimensions: { width: cacheMeta.width, height: cacheMeta.height },
          sources: item.sources,
          sha256: cacheMeta.sha256,
        };
        cardRecord = this.applyCollectorProfile(baseRecord, item, { fallbackMeta: meta });
      }

      const pityInfo = slotPityMeta[idx] || { isPityUr: false, pityKind: null };

      return {
        slotIndex: idx,
        collectorId: item.collectorId,
        rarity: cardRecord.rarity,
        rolledVariantId,
        isPityUr: Boolean(pityInfo.isPityUr),
        pityKind: pityInfo.pityKind || null,
        cardRecord,
        cacheMeta,
      };
    });

    // 4. Keep slot correspondence verified, then place highest-rarity card (preferring pity UR / higher craft) into final reveal slot
    const heroScore = (it) =>
      (RARITY_RANK[it.rarity] || 0) * 100 +
      (it.isPityUr ? 20 : 0) +
      getCraftRank(it.rolledVariantId);
    let bestIdx = 0;
    let bestScore = heroScore(preparedList[0]);
    for (let i = 1; i < preparedList.length; i++) {
      const sc = heroScore(preparedList[i]);
      if (sc >= bestScore) {
        bestScore = sc;
        bestIdx = i;
      }
    }
    const ordered = preparedList.slice();
    if (ordered.length > 1) {
      const [hero] = ordered.splice(bestIdx, 1);
      ordered.push(hero);
    }

    const highestRarity = ordered[ordered.length - 1].rarity;
    const animationSeed = cryptoSeed();

    // 5. Atomic commit (deduct player's tickets + save collection & unlocked crafts + commit UR pity + history + idempotency)
    await this.requireEligible(ordered);
    return this.stateStore.commitDrawTransaction({
      playerId,
      requestId,
      mode,
      cost,
      sourceMode: this.sourceMode,
      seed: animationSeed,
      preparedCards: ordered,
      highestRarity,
      pityUpdate,
      buildPitySnapshot: (pityState) => this.getPityStatus(pityState, playerId),
    });
  }
}
