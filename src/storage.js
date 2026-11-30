/**
 * Persistent localStorage manager for collection, pull history, counts, and settings.
 */

const STORAGE_KEY = 'meowverse_s01_state_v1';

const DEFAULT_STATE = {
  collection: {}, // { [catId]: { count, firstObtainedAt, lastObtainedAt } }
  history: [],    // [{ timestamp, mode: 'six'|'single', cards: [{ id, rarity, name }] }]
  stats: {
    totalPulls: 0,
    totalPacks: 0,
    byRarity: { R: 0, SR: 0, SSR: 0, UR: 0 },
  },
  settings: {
    soundEnabled: true,
    pullMode: 'six', // 'six' | 'single'
  },
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export class StorageManager {
  constructor() {
    this.state = this._load();
  }

  _load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return deepClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      return {
        collection: parsed.collection && typeof parsed.collection === 'object' ? parsed.collection : {},
        history: Array.isArray(parsed.history) ? parsed.history : [],
        stats: {
          totalPulls: Number(parsed.stats?.totalPulls || 0),
          totalPacks: Number(parsed.stats?.totalPacks || 0),
          byRarity: {
            R: Number(parsed.stats?.byRarity?.R || 0),
            SR: Number(parsed.stats?.byRarity?.SR || 0),
            SSR: Number(parsed.stats?.byRarity?.SSR || 0),
            UR: Number(parsed.stats?.byRarity?.UR || 0),
          },
        },
        settings: {
          soundEnabled: parsed.settings?.soundEnabled !== false,
          pullMode: parsed.settings?.pullMode === 'single' ? 'single' : 'six',
        },
      };
    } catch {
      return deepClone(DEFAULT_STATE);
    }
  }

  _save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore quota / privacy mode storage exceptions gracefully
    }
  }

  recordPull(cards, mode = 'six') {
    const now = Date.now();
    const newlyUnlocked = [];

    for (const cat of cards) {
      const existing = this.state.collection[cat.id];
      if (!existing) {
        this.state.collection[cat.id] = {
          count: 1,
          firstObtainedAt: now,
          lastObtainedAt: now,
        };
        newlyUnlocked.push(cat.id);
      } else {
        existing.count += 1;
        existing.lastObtainedAt = now;
      }
      this.state.stats.totalPulls += 1;
      if (this.state.stats.byRarity[cat.rarity] !== undefined) {
        this.state.stats.byRarity[cat.rarity] += 1;
      }
    }

    this.state.stats.totalPacks += 1;
    this.state.history.unshift({
      timestamp: now,
      mode,
      cards: cards.map((c) => ({
        id: c.id,
        name: c.name,
        rarity: c.rarity,
        breed: c.breed,
      })),
    });

    if (this.state.history.length > 80) {
      this.state.history.length = 80;
    }

    this._save();
    return newlyUnlocked;
  }

  getEntry(catId) {
    return this.state.collection[catId] || null;
  }

  getOwnedCount() {
    return Object.keys(this.state.collection).length;
  }

  getStats() {
    return this.state.stats;
  }

  getHistory() {
    return this.state.history;
  }

  isSoundEnabled() {
    return this.state.settings.soundEnabled;
  }

  setSoundEnabled(enabled) {
    this.state.settings.soundEnabled = Boolean(enabled);
    this._save();
  }

  getPullMode() {
    return this.state.settings.pullMode;
  }

  setPullMode(mode) {
    this.state.settings.pullMode = mode === 'single' ? 'single' : 'six';
    this._save();
  }
}
