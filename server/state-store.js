/**
 * Atomic Persistent State Store (`storage/db.json`, v3 multi-player isolated schema).
 *
 * Architecture:
 * - Global shared catalog (`collectorMap`, `cards`, `nextLocalSeq`) + `AssetCache` (`storage/cats/`)
 *   so cat images & canonical encyclopedia metadata are downloaded once and shared across all players.
 * - Per-player isolated profiles (`players[playerId]`): each browser gets its own independent
 *   `collection` (owned cards + unlocked craft variants), `wallet`, `pity`, `history`, `stats`,
 *   `requests` idempotency ledger, and a human-friendly `recoveryCode` (`MEOW-XXXXX-XXXXX`) for
 *   zero-login cross-device progress transfer.
 * - Seamless v2 -> v3 migration preserves any existing global progress under `players.default`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getCraftRank } from '../src/renderer/card-composition-factory.js';

export const DEFAULT_PLAYER_ID = 'default';
const PLAYER_ID_RE = /^p_[A-Za-z0-9_-]{12,64}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (exact divisor of 256 -> zero modulo bias)
const CODE_BODY_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/;

export function isValidPlayerId(raw) {
  if (typeof raw !== 'string') return false;
  return raw === DEFAULT_PLAYER_ID || PLAYER_ID_RE.test(raw);
}

export function normalizePlayerId(raw) {
  if (typeof raw !== 'string') return DEFAULT_PLAYER_ID;
  const trimmed = raw.trim();
  return isValidPlayerId(trimmed) ? trimmed : DEFAULT_PLAYER_ID;
}

export function normalizeRecoveryCode(raw) {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('MEOW')) cleaned = cleaned.slice(4);
  if (!CODE_BODY_RE.test(cleaned)) return null;
  return `MEOW-${cleaned.slice(0, 5)}-${cleaned.slice(5, 10)}`;
}

function generateRecoveryCode(usedCodes = new Set()) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = crypto.randomBytes(10);
    let body = '';
    for (let i = 0; i < 10; i++) {
      body += CODE_ALPHABET[bytes[i] & 31];
    }
    const formatted = `MEOW-${body.slice(0, 5)}-${body.slice(5, 10)}`;
    if (!usedCodes.has(formatted)) return formatted;
  }
  // Extremely unlikely fallback
  const bytes = crypto.randomBytes(10);
  let body = '';
  for (let i = 0; i < 10; i++) body += CODE_ALPHABET[bytes[i] & 31];
  return `MEOW-${body.slice(0, 5)}-${body.slice(5, 10)}`;
}

function createDefaultPlayerState(playerId, recoveryCode = null, now = Date.now()) {
  return {
    id: playerId,
    recoveryCode,
    createdAt: now,
    lastActiveAt: now,
    collection: {}, // { [stableId]: { count, firstObtainedAt, lastObtainedAt, unlockedVariants, bestVariant, variantCounts } }
    pity: {
      urCounter: 0,
      totalPityUrs: 0,
      lastUrAt: null,
    },
    history: [], // [{ requestId, timestamp, mode, sourceMode, cost, cards: [...] }]
    stats: {
      totalPulls: 0,
      totalPacks: 0,
      byRarity: { R: 0, SR: 0, SSR: 0, UR: 0 },
    },
    wallet: {
      tickets: 600,
      spent: 0,
    },
    requests: {}, // { [requestId]: { status, createdAt, completedAt, response } }
  };
}

function normalizePlayerState(playerId, raw, usedCodes) {
  const now = Date.now();
  const base = createDefaultPlayerState(playerId, null, now);
  const existingCode = normalizeRecoveryCode(raw?.recoveryCode);
  const recoveryCode = existingCode || generateRecoveryCode(usedCodes);
  usedCodes.add(recoveryCode);

  return {
    ...base,
    id: playerId,
    recoveryCode,
    createdAt: Number(raw?.createdAt) || now,
    lastActiveAt: Number(raw?.lastActiveAt) || now,
    collection: raw?.collection && typeof raw.collection === 'object' ? raw.collection : {},
    pity: {
      urCounter: Math.max(0, Math.floor(Number(raw?.pity?.urCounter || 0))),
      totalPityUrs: Math.max(0, Math.floor(Number(raw?.pity?.totalPityUrs || 0))),
      lastUrAt: raw?.pity?.lastUrAt || null,
    },
    history: Array.isArray(raw?.history) ? raw.history : [],
    stats: {
      totalPulls: Number(raw?.stats?.totalPulls || 0),
      totalPacks: Number(raw?.stats?.totalPacks || 0),
      byRarity: {
        R: Number(raw?.stats?.byRarity?.R || 0),
        SR: Number(raw?.stats?.byRarity?.SR || 0),
        SSR: Number(raw?.stats?.byRarity?.SSR || 0),
        UR: Number(raw?.stats?.byRarity?.UR || 0),
      },
    },
    wallet: {
      tickets: Number.isFinite(raw?.wallet?.tickets) ? raw.wallet.tickets : 600,
      spent: Number(raw?.wallet?.spent || 0),
    },
    requests: raw?.requests && typeof raw.requests === 'object' ? raw.requests : {},
  };
}

function createEmptyDb() {
  const used = new Set();
  const players = {};
  players[DEFAULT_PLAYER_ID] = normalizePlayerState(DEFAULT_PLAYER_ID, null, used);
  return {
    version: 3,
    nextLocalSeq: 1,
    collectorMap: {}, // { [collectorId]: stableId }
    cards: {},        // { [stableId]: UnifiedCardRecord } (shared global encyclopedia catalog)
    players,          // { [playerId]: PlayerProfileState }
  };
}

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

function attachLegacyAccessors(data) {
  // Non-enumerable backward-compatible alias so legacy test helpers reading/writing
  // `stateStore.data.pity` transparently operate on `players.default.pity` without polluting db.json!
  Object.defineProperty(data, 'pity', {
    enumerable: false,
    configurable: true,
    get() {
      return this.players[DEFAULT_PLAYER_ID].pity;
    },
    set(val) {
      this.players[DEFAULT_PLAYER_ID].pity = val;
    },
  });
  return data;
}

export class StateStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const { data, migrated } = this._load();
    this.data = attachLegacyAccessors(data);
    if (migrated) {
      this.save();
    }
  }

  _load() {
    if (!fs.existsSync(this.dbPath)) {
      return { data: createEmptyDb(), migrated: false };
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      const usedCodes = new Set();
      const isLegacyV2 = !raw.players || typeof raw.players !== 'object' || Number(raw.version || 0) < 3;

      const players = {};
      if (isLegacyV2) {
        // Migrate existing single-global v2 database cleanly into `players.default`
        players[DEFAULT_PLAYER_ID] = normalizePlayerState(DEFAULT_PLAYER_ID, raw, usedCodes);
      } else {
        for (const [pid, pRaw] of Object.entries(raw.players)) {
          if (!isValidPlayerId(pid)) continue;
          players[pid] = normalizePlayerState(pid, pRaw, usedCodes);
        }
        if (!Object.prototype.hasOwnProperty.call(players, DEFAULT_PLAYER_ID)) {
          players[DEFAULT_PLAYER_ID] = normalizePlayerState(DEFAULT_PLAYER_ID, null, usedCodes);
        }
      }

      const data = {
        version: 3,
        nextLocalSeq: Math.max(1, Math.floor(Number(raw.nextLocalSeq || 1))),
        collectorMap: raw.collectorMap && typeof raw.collectorMap === 'object' ? raw.collectorMap : {},
        cards: raw.cards && typeof raw.cards === 'object' ? raw.cards : {},
        players,
      };
      return { data, migrated: isLegacyV2 };
    } catch {
      return { data: createEmptyDb(), migrated: false };
    }
  }

  save() {
    const tmp = `${this.dbPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbPath);
  }

  _getExistingPlayer(playerId = DEFAULT_PLAYER_ID) {
    const pid = normalizePlayerId(playerId);
    if (Object.prototype.hasOwnProperty.call(this.data.players, pid)) {
      return this.data.players[pid];
    }
    return null;
  }

  _getUsedRecoveryCodes() {
    const used = new Set();
    for (const p of Object.values(this.data.players)) {
      if (p?.recoveryCode) used.add(p.recoveryCode);
    }
    return used;
  }

  /**
   * Persist/create a player profile on demand (only called on mutating actions or explicit code request
   * so read-only bot/crawler hits with random headers never bloat storage/db.json).
   */
  ensurePlayer(playerId = DEFAULT_PLAYER_ID, { saveIfCreated = false } = {}) {
    const pid = normalizePlayerId(playerId);
    const existing = this._getExistingPlayer(pid);
    if (existing) {
      if (!existing.recoveryCode) {
        existing.recoveryCode = generateRecoveryCode(this._getUsedRecoveryCodes());
        if (saveIfCreated) this.save();
      }
      return existing;
    }
    const now = Date.now();
    const recoveryCode = generateRecoveryCode(this._getUsedRecoveryCodes());
    const created = createDefaultPlayerState(pid, recoveryCode, now);
    this.data.players[pid] = created;
    if (saveIfCreated) this.save();
    return created;
  }

  getPlayerSummary(playerId = DEFAULT_PLAYER_ID) {
    const pid = normalizePlayerId(playerId);
    const existing = this._getExistingPlayer(pid);
    return {
      id: pid,
      recoveryCode: existing?.recoveryCode || null,
      persisted: Boolean(existing),
      collectionCount: existing ? Object.keys(existing.collection || {}).length : 0,
    };
  }

  findPlayerByRecoveryCode(rawCode) {
    const target = normalizeRecoveryCode(rawCode);
    if (!target) return null;
    const targetBuf = Buffer.from(target, 'utf8');
    let matched = null;
    for (const player of Object.values(this.data.players)) {
      if (!player?.recoveryCode) continue;
      const candBuf = Buffer.from(player.recoveryCode, 'utf8');
      if (candBuf.length === targetBuf.length && crypto.timingSafeEqual(candBuf, targetBuf)) {
        matched = player;
      }
    }
    return matched;
  }

  getRequest(requestId, playerId = DEFAULT_PLAYER_ID) {
    const player = this._getExistingPlayer(playerId);
    if (!player || !player.requests) return null;
    return Object.prototype.hasOwnProperty.call(player.requests, requestId)
      ? player.requests[requestId]
      : null;
  }

  getExistingCardByCollectorId(collectorId) {
    const stableId = this.data.collectorMap[collectorId];
    if (!stableId) return null;
    return this.data.cards[stableId] || null;
  }

  getCardByStableId(stableId) {
    return this.data.cards[stableId] || null;
  }

  /**
   * Persist live collector-authored metadata updates (`name`, `breed`, `title`, `desc`, `stats`)
   * back onto global catalog cards without EVER modifying immutable `appearance` or asset URLs.
   */
  syncCardProfiles(updatedCards) {
    let changed = false;
    for (const nextCard of updatedCards || []) {
      const existing = nextCard?.id ? this.data.cards[nextCard.id] : null;
      if (!existing) continue;
      const fields = ['name', 'originalName', 'breed', 'breedGroup', 'title', 'desc', 'artStyle', 'hasAlpha'];
      let cardDirty = false;
      for (const f of fields) {
        if (nextCard[f] !== undefined && nextCard[f] !== existing[f]) {
          existing[f] = nextCard[f];
          cardDirty = true;
        }
      }
      if (nextCard.stats && JSON.stringify(nextCard.stats) !== JSON.stringify(existing.stats)) {
        existing.stats = { ...nextCard.stats };
        cardDirty = true;
      }
      if (cardDirty) changed = true;
    }
    if (changed) this.save();
    return changed;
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
    for (const player of Object.values(this.data.players)) {
      for (const request of Object.values(player.requests || {})) {
        if (request.response?.cards) request.response.cards = request.response.cards.map(sync);
      }
    }
    if (changed) this.save();
    return changed;
  }

  peekNextStableId(offset = 0) {
    const seq = this.data.nextLocalSeq + offset;
    return `cat_${String(seq).padStart(6, '0')}`;
  }

  getWallet(playerId = DEFAULT_PLAYER_ID) {
    const player = this._getExistingPlayer(playerId);
    if (!player) return { tickets: 600, spent: 0 };
    return { ...player.wallet };
  }

  getPityState(playerId = DEFAULT_PLAYER_ID) {
    const player = this._getExistingPlayer(playerId);
    if (!player) return { urCounter: 0, totalPityUrs: 0, lastUrAt: null };
    if (!player.pity) {
      player.pity = { urCounter: 0, totalPityUrs: 0, lastUrAt: null };
    }
    return { ...player.pity };
  }

  refillWallet(amount = 60, playerId = DEFAULT_PLAYER_ID) {
    const player = this.ensurePlayer(playerId);
    player.wallet.tickets += Math.max(1, Math.min(600, Number(amount) || 60));
    player.lastActiveAt = Date.now();
    this.save();
    return { ...player.wallet };
  }

  /**
   * Atomically commit a verified draw for `playerId`:
   * deducts player's cost, registers new collector cats into global shared catalog,
   * updates ONLY this player's collection, unlocked crafts, UR pity state, history,
   * stats, and per-player idempotency ledger!
   */
  commitDrawTransaction({
    playerId = DEFAULT_PLAYER_ID,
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
    const player = this.ensurePlayer(playerId);
    if (player.wallet.tickets < cost) {
      throw Object.assign(new Error('抽卡券不足'), { code: 'INSUFFICIENT_TICKETS', httpStatus: 400 });
    }

    const now = Date.now();
    const newlyUnlocked = [];
    const committedCards = [];

    for (const item of preparedCards) {
      let stableId = this.data.collectorMap[item.collectorId];
      let cardRecord;

      if (stableId && this.data.cards[stableId]) {
        // Already in global encyclopedia: strictly preserve original fixed visual appearance,
        // while syncing latest collector-authored text/stats metadata cleanly!
        cardRecord = {
          ...this.data.cards[stableId],
          name: item.cardRecord.name || this.data.cards[stableId].name,
          originalName: item.cardRecord.originalName ?? this.data.cards[stableId].originalName,
          breed: item.cardRecord.breed || this.data.cards[stableId].breed,
          breedGroup: item.cardRecord.breedGroup || this.data.cards[stableId].breedGroup,
          title: item.cardRecord.title || this.data.cards[stableId].title,
          desc: item.cardRecord.desc || this.data.cards[stableId].desc,
          stats: item.cardRecord.stats || this.data.cards[stableId].stats,
          stars: item.cardRecord.stars ?? this.data.cards[stableId].stars,
          sources: item.cardRecord.sources || this.data.cards[stableId].sources,
          artStyle: item.cardRecord.artStyle || this.data.cards[stableId].artStyle,
          hasAlpha:
            typeof item.cardRecord.hasAlpha === 'boolean'
              ? item.cardRecord.hasAlpha
              : this.data.cards[stableId].hasAlpha,
        };
      } else {
        // First time any player obtains this collector cat: allocate stable ID & fix appearance permanently!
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

      let col = player.collection[stableId];
      if (!col) {
        col = {
          count: 1,
          firstObtainedAt: now,
          lastObtainedAt: now,
          unlockedVariants: [],
          bestVariant: null,
          variantCounts: {},
        };
        player.collection[stableId] = col;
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

      player.stats.totalPulls += 1;
      if (player.stats.byRarity[cardRecord.rarity] !== undefined) {
        player.stats.byRarity[cardRecord.rarity] += 1;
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

    player.wallet.tickets -= cost;
    player.wallet.spent += cost;
    player.stats.totalPacks += 1;
    player.lastActiveAt = now;

    // Atomically commit player's UR pity state only now that the entire draw succeeded
    if (!player.pity) {
      player.pity = { urCounter: 0, totalPityUrs: 0, lastUrAt: null };
    }
    if (pityUpdate) {
      player.pity.urCounter = Math.max(0, Math.floor(Number(pityUpdate.nextUrCounter) || 0));
      if (pityUpdate.pityTriggeredCount > 0) {
        player.pity.totalPityUrs =
          (player.pity.totalPityUrs || 0) + Math.floor(pityUpdate.pityTriggeredCount);
      }
      if (pityUpdate.hitAnyUr || pityUpdate.pityTriggeredCount > 0) {
        player.pity.lastUrAt = now;
      }
    }
    const pitySnapshot =
      typeof buildPitySnapshot === 'function' ? buildPitySnapshot({ ...player.pity }) : null;

    player.history.unshift({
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
    if (player.history.length > 150) {
      player.history.length = 150;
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
      wallet: { ...player.wallet },
      ...(pitySnapshot ? { pity: pitySnapshot } : {}),
      pityTriggered: Boolean(pityUpdate?.pityTriggeredCount > 0),
      newlyUnlocked,
      cards: committedCards,
      stats: clone(player.stats),
      player: this.getPlayerSummary(player.id),
    };

    player.requests[requestId] = {
      status: 'completed',
      createdAt: now,
      completedAt: now,
      response: responsePayload,
    };

    // Prune oldest idempotency entries per player beyond 200
    const reqKeys = Object.keys(player.requests);
    if (reqKeys.length > 200) {
      reqKeys
        .sort((a, b) => (player.requests[a].createdAt || 0) - (player.requests[b].createdAt || 0))
        .slice(0, reqKeys.length - 200)
        .forEach((k) => delete player.requests[k]);
    }

    this.save();
    return responsePayload;
  }

  getCollectionSnapshot(pitySnapshot = null, playerId = DEFAULT_PLAYER_ID) {
    const pid = normalizePlayerId(playerId);
    const player = this._getExistingPlayer(pid);

    if (!player) {
      return {
        cards: [],
        collection: {},
        history: [],
        stats: {
          totalPulls: 0,
          totalPacks: 0,
          byRarity: { R: 0, SR: 0, SSR: 0, UR: 0 },
        },
        wallet: { tickets: 600, spent: 0 },
        ...(pitySnapshot ? { pity: pitySnapshot } : {}),
        player: this.getPlayerSummary(pid),
      };
    }

    // Strictly return ONLY the cards collected by THIS player!
    const cardsList = [];
    for (const [stableId, col] of Object.entries(player.collection || {})) {
      const card = this.data.cards[stableId];
      if (!card) continue;
      cardsList.push({
        ...normalizeCardUrls(card),
        variantId: col.bestVariant || null,
        unlockedVariants: Array.isArray(col.unlockedVariants) ? [...col.unlockedVariants] : [],
        ownedCount: col.count || 0,
        firstObtainedAt: col.firstObtainedAt || 0,
        lastObtainedAt: col.lastObtainedAt || 0,
      });
    }

    return {
      cards: cardsList,
      collection: clone(player.collection),
      history: clone(player.history),
      stats: clone(player.stats),
      wallet: { ...player.wallet },
      ...(pitySnapshot ? { pity: pitySnapshot } : {}),
      player: this.getPlayerSummary(pid),
    };
  }
}
