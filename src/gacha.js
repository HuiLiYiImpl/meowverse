/**
 * Gacha pull engine for MEOWVERSE Series 01.
 * Rates: R 60%, SR 30%, SSR 9%, UR 1%.
 * True random pulls (using crypto.getRandomValues when available, never rigged to always drop UR).
 * Highest rarity card is always placed in the final reveal slot.
 * Supports SSR / UR cinematic preview pulls (marked isPreview=true, never recorded in formal history).
 */

export const RARITY_RANK = { R: 1, SR: 2, SSR: 3, UR: 4 };

// UR 软+硬保底默认曲线配置：正式抽卡由后端全权计算并通过 /api/config 下发；
// 此处纯函数仅用于离线演示卡池及前端概率显示补全（50 抽起递增，74 抽约 93%，80 抽 100% 必出 UR）
export const DEFAULT_UR_PITY_LIMIT = 80;
export const ACTIVE_UR_PITY_LIMIT = DEFAULT_UR_PITY_LIMIT;

export function getUrSoftPityStart(hardLimit = DEFAULT_UR_PITY_LIMIT) {
  const limit = Math.max(2, Math.floor(Number(hardLimit) || DEFAULT_UR_PITY_LIMIT));
  return Math.max(1, Math.round(limit * 0.625)); // 80 -> 50 抽起递增；10 -> 6 抽起递增
}

/**
 * Modern soft-pity + hard-pity UR probability curve for the N-th pull since last UR (1-indexed).
 * - For hardLimit = 80 (softStart = 50):
 *     1..50: 1.0% | 55: 12% | 60: 23% | 68: 55% | 72: 80% | 74: 93% | 75..79: 95~99% | 80: 100%
 * - For hardLimit = 10 (softStart = 6):
 *     1..6:  1.0% |  7: 17% |  8: 39% |  9: 86% | 10: 100%
 */
export function getUrProbabilityForPull(pullNumber, hardLimit = DEFAULT_UR_PITY_LIMIT) {
  const limit = Math.max(1, Math.floor(Number(hardLimit) || DEFAULT_UR_PITY_LIMIT));
  const n = Math.max(1, Math.floor(Number(pullNumber) || 1));
  if (n >= limit) return 1.0;

  const softStart = getUrSoftPityStart(limit);
  if (n <= softStart) return 0.01;

  const prog = (n - softStart) / Math.max(1, limit - softStart);
  if (prog <= 0.45) {
    // Early soft-pity ramp: 1% -> 30%
    return 0.01 + (prog / 0.45) * 0.29;
  }
  if (prog <= 0.78) {
    // Steep modern-gacha acceleration: 30% -> 92% (hits ~93% around pull 74/80)
    return 0.30 + ((prog - 0.45) / 0.33) * 0.62;
  }
  // Final tail before 100% hard floor: 92% -> 99%
  return Math.min(0.99, 0.92 + ((prog - 0.78) / 0.22) * 0.07);
}

export const RARITY_META = {
  R: {
    label: 'RARE',
    cnLabel: '薄荷糖藏',
    short: 'R',
    colorHex: '#6EC5E8',
    glowColor: 0x7fd4f5,
    accentHex: '#DEF5FF',
    rate: 0.60,
  },
  SR: {
    label: 'SUPER RARE',
    cnLabel: '香芋甜心',
    short: 'SR',
    colorHex: '#B68EFF',
    glowColor: 0xc4a2ff,
    accentHex: '#EFE6FF',
    rate: 0.30,
  },
  SSR: {
    label: 'SUPER SPECIAL RARE',
    cnLabel: '蜜桃玫瑰金',
    short: 'SSR',
    colorHex: '#F39E84',
    glowColor: 0xffb79a,
    accentHex: '#FFF0E4',
    rate: 0.09,
  },
  UR: {
    label: 'ULTRA RARE',
    cnLabel: '草莓极光',
    short: 'UR',
    colorHex: '#FF7BB4',
    glowColor: 0xff94c4,
    accentHex: '#FFF0F6',
    rate: 0.01,
  },
};

function secureRandomFloat() {
  if (window.crypto && window.crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return arr[0] / 4294967296;
  }
  return Math.random();
}

function secureRandomSeed() {
  if (window.crypto && window.crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return arr[0] || 104729;
  }
  return ((Math.random() * 0xffffffff) >>> 0) || 104729;
}

export class GachaEngine {
  constructor(cats) {
    this.cats = cats;
    this.byRarity = { R: [], SR: [], SSR: [], UR: [] };
    for (const c of cats) {
      if (this.byRarity[c.rarity]) this.byRarity[c.rarity].push(c);
    }
    this.byId = new Map(cats.map((c) => [c.id, c]));
  }

  _rollRarity(randFn = secureRandomFloat) {
    const r = randFn();
    if (r < 0.01) return 'UR';
    if (r < 0.10) return 'SSR';
    if (r < 0.40) return 'SR';
    return 'R';
  }

  _pickFromRarity(rarity, randFn = secureRandomFloat, excludeIds = null) {
    const pool = this.byRarity[rarity];
    if (!pool || pool.length === 0) return this.cats[0];
    let candidates = pool;
    if (excludeIds && pool.length > 1) {
      const filtered = pool.filter((c) => !excludeIds.has(c.id));
      if (filtered.length > 0) candidates = filtered;
    }
    const idx = Math.floor(randFn() * candidates.length);
    return candidates[Math.min(idx, candidates.length - 1)];
  }

  /**
   * Perform a genuine random pull (1 or 6 cards), pre-calculating and freezing
   * all results and the deterministic animation seed before animation begins.
   */
  draw(mode = 'six', { pityCounter = 0, pityLimit = ACTIVE_UR_PITY_LIMIT } = {}) {
    const count = mode === 'single' ? 1 : 6;
    const rawCards = [];
    const seen = new Set();
    let counter = Math.max(0, Number(pityCounter) || 0);
    const limit = Math.max(1, Number(pityLimit) || ACTIVE_UR_PITY_LIMIT);
    let pityTriggered = false;

    for (let i = 0; i < count; i++) {
      counter += 1;
      const urProb = getUrProbabilityForPull(counter, limit);
      const r = secureRandomFloat();
      let rarity;
      let isPityUr = false;
      let pityKind = null;
      if (r < urProb) {
        rarity = 'UR';
        if (counter >= limit) {
          isPityUr = true;
          pityKind = 'hard';
          pityTriggered = true;
        } else if (urProb > 0.011) {
          isPityUr = true;
          pityKind = 'soft';
          pityTriggered = true;
        }
        counter = 0;
      } else {
        // Remaining non-UR rarity share (SSR 9% / SR 30% / R 60%)
        const nr = secureRandomFloat() * 0.99;
        rarity = nr < 0.09 ? 'SSR' : nr < 0.39 ? 'SR' : 'R';
      }
      // Gently reduce immediate duplicates within the same 6-card pack if pool permits,
      // while keeping pure rarity probabilities untouched.
      const picked = this._pickFromRarity(rarity, secureRandomFloat, seen);
      const card = isPityUr ? { ...picked, isPityUr: true, pityKind } : picked;
      seen.add(card.id);
      rawCards.push(card);
    }

    const ordered = this._orderHighestLast(rawCards);
    const highestRarity = ordered[ordered.length - 1].rarity;

    return {
      mode,
      isPreview: false,
      seed: secureRandomSeed(),
      cards: ordered,
      highestRarity,
      pityCounter: counter,
      pityTriggered,
      committed: false,
    };
  }

  /**
   * Build a curated cinematic preview pack featuring a guaranteed SSR or UR
   * in the final slot (using the starter showcase deck when default).
   * Marked isPreview = true so it is NEVER counted in formal pull records or collection.
   */
  buildPreview(targetRarity = 'UR', fixedSeed = 20260501) {
    const pick = (id, fallbackRarity) =>
      this.byId.get(id) || this._pickFromRarity(fallbackRarity, () => 0);

    let cards;
    if (targetRarity === 'UR') {
      // Iconic 6-card showcase deck from Series 01 with Austin (UR) at final slot
      cards = [
        pick('cat-r-01', 'R'),     // 橘座 (R)
        pick('cat-r-02', 'R'),     // 黑白团子 (R)
        pick('cat-sr-01', 'SR'),   // 花花 (SR)
        pick('cat-sr-02', 'SR'),   // 蓝胖子 (SR)
        pick('cat-ssr-01', 'SSR'), // 星眠 (SSR)
        pick('cat-ur-01', 'UR'),   // 奥斯汀 (UR)
      ];
    } else {
      // SSR showcase deck with 星眠 (SSR) at final slot
      cards = [
        pick('cat-r-01', 'R'),     // 橘座 (R)
        pick('cat-r-02', 'R'),     // 黑白团子 (R)
        pick('cat-r-04', 'R'),     // 大橘为重 (R)
        pick('cat-sr-01', 'SR'),   // 花花 (SR)
        pick('cat-sr-02', 'SR'),   // 蓝胖子 (SR)
        pick('cat-ssr-01', 'SSR'), // 星眠 (SSR)
      ];
    }

    return {
      mode: 'six',
      isPreview: true,
      previewRarity: targetRarity,
      seed: fixedSeed,
      cards,
      highestRarity: targetRarity,
      committed: true, // Never write preview to storage
    };
  }

  _orderHighestLast(cards) {
    if (cards.length <= 1) return cards.slice();
    let bestIdx = 0;
    let bestRank = RARITY_RANK[cards[0].rarity] || 0;
    for (let i = 1; i < cards.length; i++) {
      const rank = RARITY_RANK[cards[i].rarity] || 0;
      if (rank >= bestRank) {
        bestRank = rank;
        bestIdx = i;
      }
    }
    const result = cards.slice();
    const [hero] = result.splice(bestIdx, 1);
    result.push(hero);
    return result;
  }
}
