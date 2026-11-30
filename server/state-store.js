/**
 * Atomic Persistent State Store (`storage/db.json`).
 * Persists collected collector cards (with fixed first-obtained appearance),
 * collection counts, pull history, rarity statistics, draw ticket balance,
 * and request-level idempotency records across server restarts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getCraftRank } from '../src/renderer/card-composition-factory.js';

const DEFAULT_DB = {
  version: 2,
  nextLocalSeq: 1,
  collectorMap: {}, // { [collectorId]: stableId }
  cards: {},        // { [stableId]: UnifiedCardRecord }
  collection: {},   // { [stableId]: { count, firstObtainedAt, lastObtainedAt, unlockedVariants, bestVariant, variantCounts } }
  pity: {
    urCounter: 0,
    totalPityUrs: 0,
    lastUrAt: null,
  },
  history: [],      // [{ requestId, timestamp, mode, sourceMode, cost, cards: [...] }]
  stats: {
    totalPulls: 0,
    totalPacks: 0,
    byRarity: { R: 0, SR: 0, SSR: 0, UR: 0 },
  },
  wallet: {
    tickets: 600,
    spent: 0,
  },
  requests: {},     // { [requestId]: { status, createdAt, completedAt, response } }
};

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function toRelativeApiUrl(url) {
  if (typeof url === 'string' && url.startsWith('/api/')) {
    return url.slice(1);
  }
  return url;
}

function normalizeCardUrls(card) {
  if (!card || typeof card !== 'object') return card;
  return {
    ...card,
    image: toRelativeApiUrl(card.image),
    losslessImage: toRelativeApiUrl(card.losslessImage),
    thumbnail: toRelativeApiUrl(card.thumbnail),
  };
}

function withCachedAssets(card, meta) {
  const assetUrl = (filename) => {
    if (!filename) return null;
    const url = `api/assets/cats/${encodeURIComponent(card.id)}/${encodeURIComponent(filename)}`;
    const version = meta.fileHashes?.[filename]?.slice(0, 12);
    return version ? `${url}?v=${version}` : url;
  };
  const hasAlpha =
    typeof card.hasAlpha === 'boolean'
      ? card.hasAlpha
      : typeof meta.hasAlpha === 'boolean'
        ? meta.hasAlpha
        : typeof meta.hasTransparency === 'boolean'
          ? meta.hasTransparency
          : true;
  const artStyle = card.artStyle || meta.artStyle || (hasAlpha ? 'cutout' : 'full_art');
  return {
    ...card,
    image: assetUrl(meta.files.subject),
    losslessImage: assetUrl(meta.files.lossless),
    thumbnail: assetUrl(meta.files.thumbnail),
    dimensions: { width: meta.width, height: meta.height },
    alphaBBox: meta.alphaBBox ?? card.alphaBBox,
    artStyle,
    hasAlpha,
    sha256: meta.sha256,
  };
}

export class StateStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.data = this._load();
  }

  _load() {
    if (!fs.existsSync(this.dbPath)) {
      return clone(DEFAULT_DB);
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      return {
        ...clone(DEFAULT_DB),
        ...raw,
        pity: {
          urCounter: Math.max(0, Math.floor(Number(raw.pity?.urCounter || 0))),
          totalPityUrs: Math.max(0, Math.floor(Number(raw.pity?.totalPityUrs || 0))),
          lastUrAt: raw.pity?.lastUrAt || null,
        },
        stats: {
          totalPulls: Number(raw.stats?.totalPulls || 0),
          totalPacks: Number(raw.stats?.totalPacks || 0),
          byRarity: {
            R: Number(raw.stats?.byRarity?.R || 0),
            SR: Number(raw.stats?.byRarity?.SR || 0),
            SSR: Number(raw.stats?.byRarity?.SSR || 0),
            UR: Number(raw.stats?.byRarity?.UR || 0),
          },
        },
        wallet: {
          tickets: Number.isFinite(raw.wallet?.tickets) ? raw.wallet.tickets : 600,
          spent: Number(raw.wallet?.spent || 0),
        },
      };
    } catch {
      return clone(DEFAULT_DB);
    }
  }

  save() {
    const tmp = `${this.dbPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbPath);
  }

  getRequest(requestId) {
    return this.data.requests[requestId] || null;
  }

  getExistingCardByCollectorId(collectorId) {
    const stableId = this.data.collectorMap[collectorId];
    if (!stableId) return null;
    return this.data.cards[stableId] || null;
  }

  getCardByStableId(stableId) {
    return this.data.cards[stableId] || null;
  }

  syncCachedAssets(byCollectorId) {
    let changed = false;
    const sync = (card) => {
      const meta = byCollectorId.get(card.collectorId);
      if (!meta) return card;
      const next = withCachedAssets(card, meta);
      if (JSON.stringify(next) !== JSON.stringify(card)) changed = true;
      return next;
    };
    for (const [id, card] of Object.entries(this.data.cards)) this.data.cards[id] = sync(card);
    for (const request of Object.values(this.data.requests)) {
      if (request.response?.cards) request.response.cards = request.response.cards.map(sync);
    }
    if (changed) this.save();
    return changed;
  }

  peekNextStableId(offset = 0) {
    const seq = this.data.nextLocalSeq + offset;
    return `cat_${String(seq).padStart(6, '0')}`;
  }

  getWallet() {
    return { ...this.data.wallet };
  }

  getPityState() {
    if (!this.data.pity) {
      this.data.pity = { urCounter: 0, totalPityUrs: 0, lastUrAt: null };
    }
    return { ...this.data.pity };
  }

  refillWallet(amount = 60) {
    this.data.wallet.tickets += Math.max(1, Math.min(600, Number(amount) || 60));
    this.save();
    return this.getWallet();
  }

  /**
   * Atomically commit a verified draw:
   * deducts cost, creates/updates cards (fixing base appearance on first obtain!),
   * accumulates unlocked special craft variants, updates UR pity state,
   * increments duplicate counts, writes history & stats, and persists idempotency response.
   */
  commitDrawTransaction({
    requestId,
    mode,
    cost,
    sourceMode,
    seed,
    preparedCards,
    highestRarity,
    pityUpdate = null,
    buildPitySnapshot = null,
  }) {
    if (this.data.wallet.tickets < cost) {
      throw Object.assign(new Error('抽卡券不足'), { code: 'INSUFFICIENT_TICKETS', httpStatus: 400 });
    }

    const now = Date.now();
    const newlyUnlocked = [];
    const committedCards = [];

    for (const item of preparedCards) {
      let stableId = this.data.collectorMap[item.collectorId];
      let cardRecord;

      if (stableId && this.data.cards[stableId]) {
        // Already owned: strictly preserve original fixed visual appearance!
        cardRecord = {
          ...this.data.cards[stableId],
          stars: item.cardRecord.stars ?? this.data.cards[stableId].stars,
          sources: item.cardRecord.sources || this.data.cards[stableId].sources,
          artStyle: item.cardRecord.artStyle || this.data.cards[stableId].artStyle,
          hasAlpha:
            typeof item.cardRecord.hasAlpha === 'boolean'
              ? item.cardRecord.hasAlpha
              : this.data.cards[stableId].hasAlpha,
        };
      } else {
        // First time obtaining this collector cat: allocate stable ID & fix appearance permanently!
        stableId = `cat_${String(this.data.nextLocalSeq++).padStart(6, '0')}`;
        this.data.collectorMap[item.collectorId] = stableId;
        cardRecord = {
          ...item.cardRecord,
          id: stableId,
          code: `MV02-${String(this.data.nextLocalSeq - 1).padStart(4, '0')}`,
        };
      }
      cardRecord = withCachedAssets(cardRecord, item.cacheMeta);
      this.data.cards[stableId] = cardRecord;

      let col = this.data.collection[stableId];
      if (!col) {
        col = {
          count: 1,
          firstObtainedAt: now,
          lastObtainedAt: now,
          unlockedVariants: [],
          bestVariant: null,
          variantCounts: {},
        };
        this.data.collection[stableId] = col;
        newlyUnlocked.push(stableId);
      } else {
        col.count += 1;
        col.lastObtainedAt = now;
        if (!Array.isArray(col.unlockedVariants)) col.unlockedVariants = [];
        if (!col.variantCounts || typeof col.variantCounts !== 'object') col.variantCounts = {};
        if (col.bestVariant === undefined) col.bestVariant = null;
      }

      const rolledVariant = item.rolledVariantId && getCraftRank(item.rolledVariantId) > 0
        ? item.rolledVariantId
        : null;
      if (rolledVariant) {
        if (!col.unlockedVariants.includes(rolledVariant)) {
          col.unlockedVariants.push(rolledVariant);
          col.unlockedVariants.sort((a, b) => getCraftRank(a) - getCraftRank(b));
        }
        col.variantCounts[rolledVariant] = (col.variantCounts[rolledVariant] || 0) + 1;
        if (getCraftRank(rolledVariant) >= getCraftRank(col.bestVariant)) {
          col.bestVariant = rolledVariant;
        }
      }

      this.data.stats.totalPulls += 1;
      if (this.data.stats.byRarity[cardRecord.rarity] !== undefined) {
        this.data.stats.byRarity[cardRecord.rarity] += 1;
      }

      committedCards.push({
        ...normalizeCardUrls(cardRecord),
        variantId: rolledVariant,
        unlockedVariants: [...col.unlockedVariants],
        isPityUr: Boolean(item.isPityUr),
        pityKind: item.pityKind || null,
        ownedCount: col.count,
        isNew: newlyUnlocked.includes(stableId),
      });
    }

    this.data.wallet.tickets -= cost;
    this.data.wallet.spent += cost;
    this.data.stats.totalPacks += 1;

    // Atomically commit UR pity state only now that the entire draw succeeded
    if (!this.data.pity) {
      this.data.pity = { urCounter: 0, totalPityUrs: 0, lastUrAt: null };
    }
    if (pityUpdate) {
      this.data.pity.urCounter = Math.max(0, Math.floor(Number(pityUpdate.nextUrCounter) || 0));
      if (pityUpdate.pityTriggeredCount > 0) {
        this.data.pity.totalPityUrs =
          (this.data.pity.totalPityUrs || 0) + Math.floor(pityUpdate.pityTriggeredCount);
      }
      if (pityUpdate.hitAnyUr || pityUpdate.pityTriggeredCount > 0) {
        this.data.pity.lastUrAt = now;
      }
    }
    const pitySnapshot =
      typeof buildPitySnapshot === 'function' ? buildPitySnapshot(this.getPityState()) : null;

    this.data.history.unshift({
      requestId,
      timestamp: now,
      mode,
      sourceMode,
      cost,
      pityTriggered: Boolean(pityUpdate?.pityTriggeredCount > 0),
      cards: committedCards.map((c) => ({
        id: c.id,
        collectorId: c.collectorId,
        name: c.name,
        rarity: c.rarity,
        stars: c.stars,
        variantId: c.variantId || null,
        isPityUr: Boolean(c.isPityUr),
        pityKind: c.pityKind || null,
        backgroundId: c.appearance?.backgroundId,
      })),
    });
    if (this.data.history.length > 150) {
      this.data.history.length = 150;
    }

    const responsePayload = {
      ok: true,
      requestId,
      mode,
      sourceMode,
      isPreview: false,
      seed,
      highestRarity,
      cost,
      wallet: this.getWallet(),
      ...(pitySnapshot ? { pity: pitySnapshot } : {}),
      pityTriggered: Boolean(pityUpdate?.pityTriggeredCount > 0),
      newlyUnlocked,
      cards: committedCards,
      stats: clone(this.data.stats),
    };

    this.data.requests[requestId] = {
      status: 'completed',
      createdAt: now,
      completedAt: now,
      response: responsePayload,
    };

    // Prune oldest idempotency entries beyond 300
    const reqKeys = Object.keys(this.data.requests);
    if (reqKeys.length > 300) {
      reqKeys
        .sort((a, b) => (this.data.requests[a].createdAt || 0) - (this.data.requests[b].createdAt || 0))
        .slice(0, reqKeys.length - 300)
        .forEach((k) => delete this.data.requests[k]);
    }

    this.save();
    return responsePayload;
  }

  getCollectionSnapshot(pitySnapshot = null) {
    const cardsList = Object.values(this.data.cards).map((card) => {
      const col = this.data.collection[card.id] || {
        count: 0,
        firstObtainedAt: 0,
        lastObtainedAt: 0,
        unlockedVariants: [],
        bestVariant: null,
      };
      return {
        ...normalizeCardUrls(card),
        variantId: col.bestVariant || null,
        unlockedVariants: Array.isArray(col.unlockedVariants) ? [...col.unlockedVariants] : [],
        ownedCount: col.count,
        firstObtainedAt: col.firstObtainedAt,
        lastObtainedAt: col.lastObtainedAt,
      };
    });
    return {
      cards: cardsList,
      collection: clone(this.data.collection),
      history: clone(this.data.history),
      stats: clone(this.data.stats),
      wallet: this.getWallet(),
      ...(pitySnapshot ? { pity: pitySnapshot } : {}),
    };
  }
}
