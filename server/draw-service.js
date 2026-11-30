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

const RARITY_RANK = { R: 1, SR: 2, SSR: 3, UR: 4 };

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

  rollRarity() {
    const rates = this.rarityConfig.rates;
    const r = cryptoRandFloat();
    let acc = rates.UR;
    if (r < acc) return 'UR';
    acc += rates.SSR;
    if (r < acc) return 'SSR';
    acc += rates.SR;
    if (r < acc) return 'SR';
    return 'R';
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
   * Execute an idempotent formal draw.
   * Accepts optional `forcedSlots` strictly for automated verification tests when running inside server tests.
   */
  async executeDraw({ mode = 'six', requestId = '', forcedSlots = null }) {
    const cleanMode = mode === 'single' ? 'single' : 'six';
    const cleanReqId = String(requestId || '').trim() || `req_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

    // 1. Idempotency replay for already-completed request
    const existingReq = this.stateStore.getRequest(cleanReqId);
    if (existingReq && existingReq.status === 'completed' && existingReq.response) {
      return {
        ...existingReq.response,
        idempotentReplay: true,
      };
    }

    // 2. Deduplicate concurrent identical requestId
    if (this.inFlight.has(cleanReqId)) {
      return this.inFlight.get(cleanReqId);
    }

    const promise = this._runDrawInternal({ mode: cleanMode, requestId: cleanReqId, forcedSlots });
    this.inFlight.set(cleanReqId, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(cleanReqId);
    }
  }

  async _runDrawInternal({ mode, requestId, forcedSlots }) {
    const count = mode === 'single' ? 1 : 6;
    const cost = count;

    // Pre-check ticket balance (NOT deducted yet!)
    if (this.stateStore.getWallet().tickets < cost) {
      throw new CollectorError('INSUFFICIENT_TICKETS', 400, `抽卡券不足（需要 ${cost} 张）`);
    }

    if (this.sourceMode === 'unconfigured') {
      throw new CollectorError(
        'COLLECTOR_UNCONFIGURED',
        503,
        '服务端尚未配置 CAT_COLLECTOR_TOKEN，请在 .env 中配置真实工坊令牌后进行正式抽卡，或点击顶部「演出预览」体验 3D 抽卡。'
      );
    }

    // 1. Roll rarities & corresponding collector star slots before requesting collector
    let slotRarities;
    let slots;
    if (Array.isArray(forcedSlots) && forcedSlots.length > 0) {
      slots = forcedSlots.map((s) => Number(s));
      slotRarities = slots.map((s) => (s >= 5 ? 'UR' : s === 4 ? 'SSR' : s === 3 ? 'SR' : 'R'));
    } else {
      slotRarities = Array.from({ length: count }, () => this.rollRarity());
      slots = slotRarities.map((rar) => this.rarityToStar(rar));
    }

    // 2. Single batch draw request to Cat PNG Collector (strict validation inside CollectorClient)
    const collectorItems = await this.collectorClient.draw(slots, slotRarities);

    // 3. Download & cache ALL images with bounded concurrency BEFORE committing any balance or records!
    const preparedList = await mapWithConcurrency(collectorItems, 3, async (item, idx) => {
      const rarity = slotRarities[idx];
      const existingCard = this.stateStore.getExistingCardByCollectorId(item.collectorId);
      const tentativeStableId = existingCard?.id || this.stateStore.peekNextStableId(idx);

      const cacheMeta = await this.assetCache.ensureCached(item, tentativeStableId, this.collectorClient);

      let cardRecord;
      if (existingCard) {
        // Duplicate pull: preserve first-obtained appearance verbatim!
        cardRecord = {
          ...existingCard,
          stars: item.stars,
          sources: item.sources,
          alphaBBox: cacheMeta.alphaBBox,
          dimensions: { width: cacheMeta.width, height: cacheMeta.height },
        };
      } else {
        const appearanceSeed = cryptoSeed();
        const appearance = this.compositionFactory.compose({
          seed: appearanceSeed,
          collectorId: item.collectorId,
          rarity,
          stars: item.stars,
          alphaBBox: cacheMeta.alphaBBox,
        });
        const usedNames = new Set(Object.values(this.stateStore.db?.cards || {}).map((c) => c.name));
        let meta = this.compositionFactory.generateFallbackMeta(
          appearanceSeed,
          rarity,
          item.stars,
          item.name
        );
        for (let attempt = 1; attempt <= 12 && usedNames.has(meta.name); attempt++) {
          meta = this.compositionFactory.generateFallbackMeta(
            (appearanceSeed + attempt * 2654435761) >>> 0,
            rarity,
            item.stars,
            item.name
          );
        }

        cardRecord = {
          id: tentativeStableId,
          collectorId: item.collectorId,
          sourceType: 'collector',
          name: meta.name,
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
          appearance,
          alphaBBox: cacheMeta.alphaBBox,
          dimensions: { width: cacheMeta.width, height: cacheMeta.height },
          sources: item.sources,
          sha256: cacheMeta.sha256,
        };
      }

      return {
        slotIndex: idx,
        collectorId: item.collectorId,
        rarity: cardRecord.rarity,
        cardRecord,
        cacheFiles: cacheMeta.files,
      };
    });

    // 4. Keep slot correspondence verified, then place highest-rarity card into final reveal slot
    let bestIdx = 0;
    let bestRank = RARITY_RANK[preparedList[0].rarity] || 0;
    for (let i = 1; i < preparedList.length; i++) {
      const rank = RARITY_RANK[preparedList[i].rarity] || 0;
      if (rank >= bestRank) {
        bestRank = rank;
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

    // 5. Atomic commit (deduct tickets + save collection + save history + record idempotency)
    return this.stateStore.commitDrawTransaction({
      requestId,
      mode,
      cost,
      sourceMode: this.sourceMode,
      seed: animationSeed,
      preparedCards: ordered,
      highestRarity,
    });
  }
}
