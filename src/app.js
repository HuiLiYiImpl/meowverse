/**
 * MEOWVERSE V2 · 喵喵召唤
 * Cat PNG Collector (Same-Origin Backend) + PrismDeck Forge (Real 9-Layer Naked-Eye 3D Cards).
 *
 * Preserves full V1 pack tearing, 12s cinematic (6.8s single), preview mode, legacy collection,
 * and adds server-backed formal draws, idempotency, error handling (409/401/timeout),
 * 9 fixed vertical WebP backgrounds, High/Medium/Low quality tiers, and full-screen
 * PrismDeck Forge 3D inspection with mouse parallax, drag, zoom, front/back flip & gyroscope.
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { mulberry32, hashString, clamp, lerp } from './prng.js';
import { StorageManager } from './storage.js';
import {
  GachaEngine,
  RARITY_META,
  RARITY_RANK,
  getUrSoftPityStart,
  getUrProbabilityForPull,
} from './gacha.js';
import { AudioEngine } from './audio.js';
import { createVelvetTextures, createPackTextures } from './textures.js';
import { createDynamicSkyMaterial } from './shaders.js';
import { FoilBoosterPack } from './pack.js';
import { GachaTimeline, TIMELINE_DURATION } from './timeline.js';
import { MeowverseApiClient, createRequestId } from './services/api-client.js';
import { CardTextureLoader } from './renderer/card-texture-loader.js';
import { CardMaterialFactory } from './renderer/card-material-factory.js';
import {
  CardCompositionFactory,
  CRAFT_VARIANT_ORDER,
  getCraftVariantMeta,
  resolveHaloTheme,
  resolveHaloTier,
} from './renderer/card-composition-factory.js';
import { CardEffectController, QUALITY_PRESETS } from './renderer/card-effect-controller.js';
import { CardInspectionController } from './renderer/card-inspection-controller.js';

const params = new URLSearchParams(window.location.search);
const IS_RENDER_MODE = params.has('render');
const RENDER_RARITY = (params.get('rarity') || 'UR').toUpperCase();
const RENDER_INIT_T = params.has('t') ? Number(params.get('t')) : 0;
const RENDER_BG = params.get('bg') || null;

const QUALITY_STORAGE_KEY = 'meowverse_v2_quality';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

class MeowverseV2App {
  constructor() {
    this.storage = new StorageManager();
    this.serverPity = null; // Strictly backend-authoritative UR pity snapshot (from /api/config, /api/draw, /api/collection)
    this.api = new MeowverseApiClient();
    this.audio = new AudioEngine(this.storage.isSoundEnabled());

    // Static configs & catalogs
    this.legacyCats = [];
    this.backgroundsData = null;
    this.templatesData = null;
    this.rarityConfig = null;
    this.credits = null;
    this.serverConfig = {
      sourceMode: 'unconfigured',
      collectorConfigured: false,
      mockMode: false,
      wallet: { tickets: 600, spent: 0 },
    };

    // Server-persisted V2 formal collection snapshot
    this.serverCollection = {
      cards: [],
      collection: {},
      history: [],
      stats: { totalPulls: 0, totalPacks: 0, byRarity: { R: 0, SR: 0, SSR: 0, UR: 0 } },
      wallet: { tickets: 600, spent: 0 },
    };

    // Render modules
    this.textureLoader = new CardTextureLoader();
    this.materialFactory = new CardMaterialFactory();
    this.compositionFactory = null;
    this.effectController = new CardEffectController(this._loadQualityPref());
    this.inspector = null;
    this.gacha = null;

    // Runtime state
    this.mode = 'loading'; // loading | idle | preparing | playing | showcase | render
    this.pullMode = this.storage.getPullMode();
    this.currentDraw = null;
    this.timelineT = 0;
    this.preparingHoldClock = 0;
    this.liveShowcaseClock = 0;
    this.celebrateOffset = 0;
    this.hoveredCardIdx = -1;
    this._hoverRayDirty = false;
    this.idleClock = 0;
    this.idleSixBlend = this.pullMode === 'six' ? 1 : 0;
    this.preparingIsSix = this.pullMode === 'six';
    this.lastFrameMs = performance.now();
    this.isDrawingBusy = false;
    this.isConnected = false;
    this.playerProfile = null;
    this._displayedTickets = null;
    this._ticketRollRaf = 0;
    this._petToastCursor = 0;
    this._modalCloseTimers = new WeakMap();
    this._pendingSkip = false;
    this._drawSeq = 0;

    // Pointer & drag-to-tear
    this.mouseNdc = { x: 0, y: 0 };
    this.smoothMouse = { x: 0, y: 0 };
    this.isDraggingTear = false;
    this.tearStartX = 0;
    this.manualTearP = 0;

    // Compendium UI state
    this.compTab = 'collector'; // collector | legacy | history
    this.filterRarity = 'ALL';
    this.filterCraft = 'ALL';
    this.filterBreed = 'ALL';
    this.sortBy = 'newest';

    this.raycaster = new THREE.Raycaster();
    this.dom = this._bindDom();
    this._init();
  }

  _loadQualityPref() {
    try {
      const q = window.localStorage.getItem(QUALITY_STORAGE_KEY);
      return QUALITY_PRESETS[q] ? q : null;
    } catch {
      return null;
    }
  }

  _saveQualityPref(q) {
    try {
      window.localStorage.setItem(QUALITY_STORAGE_KEY, q);
    } catch {}
  }

  _bindDom() {
    const q = (id) => document.getElementById(id);
    return {
      canvasWrap: q('stage-wrap'),
      canvas: q('webgl-canvas'),
      loader: q('preloader'),
      loaderBar: q('loader-bar'),
      loaderText: q('loader-text'),
      webglFallback: q('webgl-fallback'),
      // Top HUD
      collectionBadge: q('collection-count-badge'),
      ticketBadge: q('ticket-count-badge'),
      sourceStatusBadge: q('source-status-badge'),
      btnCompendium: q('btn-compendium'),
      btnPreviewMenu: q('btn-preview-menu'),
      previewDropdown: q('preview-dropdown'),
      btnPreviewFakeout: q('btn-preview-fakeout'),
      btnPreviewCraft: q('btn-preview-craft'),
      btnPreviewSSR: q('btn-preview-ssr'),
      btnPreviewUR: q('btn-preview-ur'),
      qualitySelect: q('quality-select'),
      btnSound: q('btn-sound'),
      previewTag: q('preview-mode-tag'),
      // Idle controls & error banner
      idleControls: q('idle-controls'),
      pityPill: q('pity-pill'),
      pityText: q('pity-text'),
      pityFill: q('pity-fill'),
      modeSingle: q('mode-single'),
      modeSix: q('mode-six'),
      btnSummon: q('btn-summon'),
      tearHint: q('tear-hint'),
      drawErrorBox: q('draw-error-box'),
      drawErrorMsg: q('draw-error-msg'),
      btnErrorRetry: q('btn-error-retry'),
      btnErrorPreview: q('btn-error-preview'),
      btnErrorClose: q('btn-error-close'),
      // Cinematic overlays
      introCaption: q('intro-caption'),
      revealToast: q('reveal-toast'),
      revealToastRarity: q('reveal-toast-rarity'),
      revealToastName: q('reveal-toast-name'),
      revealToastSub: q('reveal-toast-sub'),
      mythicBanner: q('mythic-banner'),
      bannerSuper: q('banner-super'),
      bannerMain: q('banner-main'),
      bannerSub: q('banner-sub'),
      btnSkip: q('btn-skip'),
      // Result showcase controls
      resultControls: q('result-controls'),
      resultTray: q('result-tray'),
      btnAgain: q('btn-again'),
      btnToCompendium: q('btn-to-compendium'),
      btnShare: q('btn-share'),
      // 3D Inspector modal (PrismDeck Forge full controls)
      inspectorModal: q('inspector-modal'),
      inspectorCanvas: q('inspector-canvas'),
      inspectorClose: q('inspector-close'),
      inspectorRarity: q('inspector-rarity'),
      inspectorName: q('inspector-name'),
      inspectorTitle: q('inspector-title'),
      inspectorBreed: q('inspector-breed'),
      inspectorTags: q('inspector-tags'),
      inspectorCraftBar: q('inspector-craft-bar'),
      inspectorDesc: q('inspector-desc'),
      inspectorStats: q('inspector-stats'),
      inspectorOwned: q('inspector-owned'),
      inspectorCredit: q('inspector-credit'),
      inspectorFlipBtn: q('inspector-flip-btn'),
      inspectorAutoBtn: q('inspector-auto-btn'),
      inspectorGyroBtn: q('inspector-gyro-btn'),
      inspectorResetBtn: q('inspector-reset-btn'),
      inspectorMeowBtn: q('inspector-meow-btn'),
      inspectorExportBtn: q('inspector-export-png'),
      inspectorToast: q('inspector-toast'),
      // Compendium modal
      compModal: q('compendium-modal'),
      compClose: q('comp-close'),
      compProgressText: q('comp-progress-text'),
      compProgressFill: q('comp-progress-fill'),
      profileRecoveryCode: q('profile-recovery-code'),
      btnCopyRecovery: q('btn-copy-recovery'),
      btnToggleRestore: q('btn-toggle-restore'),
      profileRestoreRow: q('profile-restore-row'),
      profileRestoreInput: q('profile-restore-input'),
      btnConfirmRestore: q('btn-confirm-restore'),
      btnCancelRestore: q('btn-cancel-restore'),
      compTabCollector: q('comp-tab-collector'),
      compTabLegacy: q('comp-tab-legacy'),
      compTabHistory: q('comp-tab-history'),
      compFilters: q('comp-filters'),
      compRarityBar: q('comp-rarity-bar'),
      compCraftSelect: q('comp-craft-select'),
      compBreedSelect: q('comp-breed-select'),
      compSortSelect: q('comp-sort-select'),
      compGrid: q('comp-grid'),
      compHistoryView: q('comp-history-view'),
      compStatsSummary: q('comp-stats-summary'),
      compHistoryList: q('comp-history-list'),
      toast: q('global-toast'),
    };
  }

  async _init() {
    if (IS_RENDER_MODE) document.body.classList.add('render-mode');
    try {
      this._setLoader(0.08, '正在连接星域工坊并加载配置...');
      // Prefetch audio files immediately on page entry so sound is ready before first click
      this.audio.prefetchSamples();

      const [catsResp, bgResp, tplResp, rarResp, credResp, srvCfg, srvCol] = await Promise.all([
        fetch('data/cats.json'),
        fetch('assets/card-backgrounds/backgrounds.json'),
        fetch('data/card-templates.json'),
        fetch('data/rarity-config.json'),
        fetch('assets/credits.json').catch(() => null),
        this.api.getConfig().catch(() => null),
        this.api.getCollection().catch(() => null),
      ]);

      this.legacyCats = (await catsResp.json()).cats || [];
      this.backgroundsData = await bgResp.json();
      this.templatesData = await tplResp.json();
      this.rarityConfig = await rarResp.json();
      if (credResp && credResp.ok) this.credits = await credResp.json();
      if (srvCfg && srvCfg.ok) {
        this.serverConfig = srvCfg;
        this.isConnected = true;
        if (srvCfg.pity) this._syncServerPity(srvCfg.pity);
        if (srvCfg.player) this.playerProfile = srvCfg.player;
      }
      if (srvCol && srvCol.ok) {
        this.serverCollection = srvCol;
        if (srvCol.pity) this._syncServerPity(srvCol.pity);
        if (srvCol.player) this.playerProfile = srvCol.player;
      }

      this.compositionFactory = new CardCompositionFactory({
        backgrounds: this.backgroundsData,
        templates: this.templatesData,
        rarityConfig: this.rarityConfig,
      });

      // Attach deterministic V2 PrismDeck Forge appearances to legacy showcase/preview cats!
      const previewBgOrder = {
        'cat-ur-01': 'pink-nebula',
        'cat-ur-02': 'aurora',
        'cat-ur-03': 'moonlight',
        'cat-ssr-01': 'peach-ribbon',
        'cat-ssr-02': 'warm-room',
        'cat-ssr-03': 'moonlight',
        'cat-ssr-04': 'fluffy-plush',
        'cat-ssr-05': 'sakura',
        'cat-ssr-06': 'strawberry-cloud',
        'cat-sr-01': 'sakura',
        'cat-sr-02': 'macaron-dream',
        'cat-r-01': 'warm-room',
        'cat-r-02': 'fluffy-plush',
      };
      this.legacyCats = this.legacyCats.map((cat) => {
        const stars = cat.rarity === 'UR' ? 5 : cat.rarity === 'SSR' ? 4 : cat.rarity === 'SR' ? 3 : 2;
        const appearance = this.compositionFactory.compose({
          seed: hashString(cat.id),
          collectorId: cat.id,
          rarity: cat.rarity,
          stars,
          alphaBBox: cat.cutoutBBox || null,
          forcedBackgroundId: previewBgOrder[cat.id] || null,
        });
        return { ...cat, stars, sourceType: 'legacy', appearance };
      });

      this.gacha = new GachaEngine(this.legacyCats);
      this._populateBreedFilter();

      if (!this._checkWebGL()) {
        this._showWebGLFallback();
        return;
      }

      this._setLoader(0.22, '正在初始化摄影棚光学与 PrismDeck Forge 3D 引擎...');
      this._initThreeScene();

      // Build velvet table + 6 shared-material 3D short-pile plush booster packs!
      const velvetTex = createVelvetTextures();
      const packTex = createPackTextures();
      this._buildStageProps(velvetTex);

      this.packsGroup = new THREE.Group();
      this.packs = [];
      const maxShellCount = QUALITY_PRESETS.high.packShells;
      const activeShells = this.effectController.getPreset().packShells;
      const firstPack = new FoilBoosterPack(packTex, 20260501, {
        enableLight: true,
        lightParent: this.scene,
        shellCount: maxShellCount,
      });
      firstPack.setActiveShellCount(activeShells);
      const sharedPackAssets = firstPack.getSharedAssets();
      this.packs.push(firstPack);
      this.packsGroup.add(firstPack.group);
      for (let i = 1; i < 6; i++) {
        const extraPack = new FoilBoosterPack(packTex, 20260501 + i * 7919, {
          sharedAssets: sharedPackAssets,
          enableLight: false,
          shellCount: maxShellCount,
        });
        extraPack.setActiveShellCount(activeShells);
        extraPack.group.visible = this.pullMode === 'six';
        this.packs.push(extraPack);
        this.packsGroup.add(extraPack.group);
      }
      this.pack = firstPack;
      this.scene.add(this.packsGroup);

      // Preload shared card.glb + all 9 fixed WebP backgrounds + 9 original effects + card back & frames
      await this.textureLoader.preloadTemplates(
        this.backgroundsData.backgrounds,
        this.templatesData.effects,
        (p, done, total) => {
          this._setLoader(0.26 + p * 0.68, `正在预加载 3D 卡模、9 套背景、卡背与边框 (${done}/${total})...`);
        },
        { templates: this.templatesData, rarityConfig: this.rarityConfig }
      );

      this.timeline = new GachaTimeline(
        this.scene,
        this.camera,
        this.packs,
        {
          textureLoader: this.textureLoader,
          materialFactory: this.materialFactory,
          compositionFactory: this.compositionFactory,
          effectController: this.effectController,
          renderer: this.renderer,
        },
        this.stageRefs
      );

      this.inspector = new CardInspectionController({
        canvas: this.dom.inspectorCanvas,
        textureLoader: this.textureLoader,
        materialFactory: this.materialFactory,
        compositionFactory: this.compositionFactory,
        onMeow: () => this._triggerInspectorMeow(),
        onPet: () => this._triggerInspectorPet(),
        onToast: (msg) => this._showInspectorToast(msg),
        onFlipChange: (isBack) => {
          if (this.dom.inspectorFlipBtn) {
            this.dom.inspectorFlipBtn.textContent = isBack ? '切换正面' : '翻转卡背';
          }
        },
      });

      this._bindUIEvents();
      this._syncQualityUI();
      this._updateHudCounters();
      this._syncSoundIcon();
      this._syncPullModeButtons();
      this._exposeRenderApi();

      this._setLoader(0.95, '正在预编译 3D 全息着色器与光影管线...');
      await this.timeline.warmupShaders(this.renderer, this.composer);

      this._setLoader(1.0, '星环校准完成');

      if (IS_RENDER_MODE) {
        const target = ['UR', 'SSR'].includes(RENDER_RARITY) ? RENDER_RARITY : 'UR';
        this.currentDraw = this._buildPreviewDraw(target, 20260501, RENDER_BG);
        await this.timeline.loadDraw(this.currentDraw);
        this.mode = 'render';
        this.dom.loader.classList.add('hidden');
        this.dom.idleControls.classList.add('hidden');
        this.dom.tearHint.classList.add('hidden');
        this.dom.btnSkip.classList.add('hidden');
        this.seek(Number.isFinite(RENDER_INIT_T) ? RENDER_INIT_T : 0);
        window.__MEOWVERSE_READY__ = true;
      } else {
        this.mode = 'idle';
        this.dom.introCaption.classList.add('hidden');
        setTimeout(() => this.dom.loader.classList.add('hidden'), 220);
        window.__MEOWVERSE_READY__ = true;
        this._bindEarlyAudioUnlock();
        this._startConnectionMonitor();
        // Silently warm up recent workshop thumbnails + HTTP image cache in idle frames (yields automatically on draw!)
        this._prewarmLiveCollection();
        this.textureLoader.warmImageCache(this.legacyCats.map((c) => c.cutout || c.image));
        this._animate();
      }
    } catch (err) {
      console.error('[MEOWVERSE V2 init error]', err);
      this._setLoader(1.0, `初始化失败：${err.message || err}`);
    }
  }

  _bindEarlyAudioUnlock() {
    const unlockOnce = () => {
      this.audio.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });
  }

  async _syncBackendConnection() {
    try {
      const [srvCfg, srvCol] = await Promise.all([
        this.api.getConfig().catch(() => null),
        this.api.getCollection().catch(() => null),
      ]);
      if (srvCfg && srvCfg.ok) {
        this.serverConfig = srvCfg;
        this.isConnected = true;
        if (srvCfg.pity) this._syncServerPity(srvCfg.pity);
        if (srvCfg.player) this.playerProfile = srvCfg.player;
      }
      if (srvCol && srvCol.ok) {
        this.serverCollection = srvCol;
        if (srvCol.pity) this._syncServerPity(srvCol.pity);
        if (srvCol.player) this.playerProfile = srvCol.player;
        this._prewarmLiveCollection();
      }
      this._updateHudCounters();
      this._updatePityUI();
      this._syncProfileUI();
    } catch {
      // Keep current state; will retry automatically
    }
  }

  _prewarmLiveCollection() {
    const cards = this.serverCollection?.cards;
    if (!Array.isArray(cards) || cards.length === 0) return;

    const recentSorted = [...cards].sort((a, b) => (b.lastObtainedAt || 0) - (a.lastObtainedAt || 0));

    // 1. Pre-warm top 16 recent tiny thumbnails (~20 KB, 512x715) within LRU ceiling without thrashing
    const thumbUrls = recentSorted
      .slice(0, 16)
      .map((c) => c.thumbnail)
      .filter(Boolean);
    if (thumbUrls.length > 0) {
      this.textureLoader.prefetchSubjects(thumbUrls, { batchSize: 1, isPreview: true });
    }

    // 2. Warm HTTP/decode cache off-thread for top 6 most-recently-obtained HD subjects (zero idle GPU flush!)
    const recentHd = recentSorted
      .slice(0, 6)
      .map((c) => c.cutout || c.image)
      .filter(Boolean);
    if (recentHd.length > 0) {
      this.textureLoader.warmImageCache(recentHd);
    }
  }

  _startConnectionMonitor() {
    // If initial connection missed (e.g. server still booting), auto-connect in background on page entry
    if (!this.isConnected) {
      let attempts = 0;
      const timer = setInterval(async () => {
        attempts += 1;
        await this._syncBackendConnection();
        if (this.isConnected || attempts >= 10) clearInterval(timer);
      }, 2000);
    }
    window.addEventListener('online', () => this._syncBackendConnection());
  }

  /**
   * Normalize backend-authoritative UR pity state from `/api/config`, `/api/draw`, or `/api/collection`.
   * Frontend NEVER fabricates or mutates pity counters locally.
   */
  _syncServerPity(rawPity) {
    if (!rawPity || typeof rawPity !== 'object') return;
    const limit = Math.floor(Number(rawPity.limit));
    if (!Number.isFinite(limit) || limit < 1) return;
    const urCounter = Math.max(0, Math.floor(Number(rawPity.urCounter ?? rawPity.counter ?? 0)));
    const softStart =
      Number.isFinite(Number(rawPity.softStart)) && Number(rawPity.softStart) >= 1
        ? Math.floor(Number(rawPity.softStart))
        : getUrSoftPityStart(limit);
    const nextPullNum = urCounter + 1;
    const nextUrProb = Number.isFinite(Number(rawPity.nextUrProb))
      ? clamp(Number(rawPity.nextUrProb), 0, 1)
      : getUrProbabilityForPull(nextPullNum, limit);
    const inSoftPity =
      typeof rawPity.inSoftPity === 'boolean' ? rawPity.inSoftPity : nextPullNum > softStart;
    this.serverPity = {
      urCounter,
      limit,
      softStart,
      nextUrProb,
      inSoftPity,
      totalPityUrs: Math.max(0, Math.floor(Number(rawPity.totalPityUrs ?? rawPity.totalPityTriggers ?? 0))),
    };
  }

  /**
   * Read-only normalizer for server cards: NEVER mutates rarity, stars, or random craft variants.
   * Only synchronizes backend `variantId` / `unlockedVariants` fields cleanly for rendering.
   */
  _normalizeServerCard(card) {
    if (!card) return card;
    const colEntry = this.serverCollection?.collection?.[card.id];
    const hasExplicitVariant = Object.prototype.hasOwnProperty.call(card, 'variantId');
    const resolvedVariant = hasExplicitVariant
      ? (card.variantId || null)
      : (card.appearance?.variantId || colEntry?.bestVariant || colEntry?.variantId || null);
    const unlockedVariants = Array.isArray(card.unlockedVariants)
      ? card.unlockedVariants
      : Array.isArray(colEntry?.unlockedVariants)
        ? colEntry.unlockedVariants
        : resolvedVariant
          ? [resolvedVariant]
          : [];

    if (!resolvedVariant && unlockedVariants.length === 0) return card;
    return {
      ...card,
      variantId: resolvedVariant,
      unlockedVariants,
      appearance:
        card.appearance && resolvedVariant
          ? { ...card.appearance, variantId: resolvedVariant }
          : card.appearance,
    };
  }

  _updatePityUI() {
    if (!this.dom.pityPill || !this.dom.pityText || !this.dom.pityFill) return;
    // Only display UR pity bar when backend explicitly reports authoritative pity state
    if (!this.serverPity) {
      this.dom.pityPill.classList.add('hidden');
      return;
    }

    const { urCounter: cur, limit, softStart, nextUrProb, inSoftPity } = this.serverPity;
    const clampedCur = Math.min(cur, limit);
    const remaining = Math.max(1, limit - cur);
    const nextProbPct = Math.round(nextUrProb * 100);
    const pullBatch = this.pullMode === 'six' ? 6 : 1;
    const willHitThisPull = remaining <= pullBatch;

    this.dom.pityPill.classList.remove('hidden');
    const pct = Math.min(100, Math.round((clampedCur / limit) * 100));
    this.dom.pityFill.style.width = `${pct}%`;
    this.dom.pityPill.classList.toggle('pity-ready', inSoftPity || willHitThisPull);

    if (remaining === 1) {
      this.dom.pityText.textContent = `${cur}/${limit} 抽 · ✨ 下抽 100% 必出 UR！`;
    } else if (inSoftPity) {
      this.dom.pityText.textContent = `${cur}/${limit} 抽 · 🔥 概率UP！下抽 UR ${nextProbPct}%`;
    } else if (willHitThisPull && this.pullMode === 'six') {
      this.dom.pityText.textContent = `${cur}/${limit} 抽 · ✨ 本次六连必出 UR`;
    } else {
      this.dom.pityText.textContent = `${cur}/${limit} 抽 · ${softStart}抽起递增，${limit}抽必出UR`;
    }
  }

  /**
   * Preview-only craft assignment (used exclusively for local offline showcase demos, NEVER formal draws).
   */
  _applyPreviewCrafts(cards, { previewCraftShowcase = false } = {}) {
    if (!Array.isArray(cards) || !previewCraftShowcase) return cards;
    const showcaseLineup = ['foil_star', 'holo_laser', 'prism_crystal', 'foil_star', 'holo_laser', 'prism_crystal'];
    return cards.map((card, idx) => {
      const variantId = showcaseLineup[idx % showcaseLineup.length];
      return {
        ...card,
        variantId,
        appearance: card.appearance ? { ...card.appearance, variantId } : card.appearance,
      };
    });
  }

  _buildPreviewDraw(targetRarity = 'UR', seed = 20260501, forcedHeroBg = null, { previewCraftShowcase = false, previewFakeout = false } = {}) {
    const base = this.gacha.buildPreview(targetRarity, seed);
    if (forcedHeroBg) {
      const heroIdx = base.cards.length - 1;
      const hero = base.cards[heroIdx];
      base.cards[heroIdx] = {
        ...hero,
        appearance: this.compositionFactory.compose({
          seed: hashString(`${hero.id}:${forcedHeroBg}`),
          collectorId: hero.id,
          rarity: hero.rarity,
          stars: hero.stars,
          alphaBBox: hero.cutoutBBox || null,
          forcedBackgroundId: forcedHeroBg,
        }),
      };
    }
    base.cards = this._applyPreviewCrafts(base.cards, { previewCraftShowcase });
    base.previewCraftShowcase = Boolean(previewCraftShowcase);
    base.previewFakeout = Boolean(previewFakeout);
    base.forceFakeout = Boolean(previewFakeout);
    return base;
  }

  _checkWebGL() {
    try {
      const c = document.createElement('canvas');
      return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch {
      return false;
    }
  }

  _showWebGLFallback() {
    this.dom.loader.classList.add('hidden');
    this.dom.webglFallback.classList.remove('hidden');
    this._bindUIEvents();
    this._updateHudCounters();
  }

  _setLoader(progress, text) {
    if (this.dom.loaderBar) this.dom.loaderBar.style.width = `${Math.round(clamp(progress) * 100)}%`;
    if (this.dom.loaderText && text) this.dom.loaderText.textContent = text;
  }

  _initThreeScene() {
    RectAreaLightUniformsLib.init();
    const width = this.dom.canvasWrap.clientWidth || window.innerWidth;
    const height = this.dom.canvasWrap.clientHeight || window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.dom.canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: IS_RENDER_MODE,
    });
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xfbd6e8);
    this.scene.fog = new THREE.FogExp2(0xfbd6e8, 0.0055);

    // Procedural 3D Dynamic Sky Dome (Idle strawberry studio <-> SSR twilight <-> UR cosmic aurora + meteors)
    const skyDomeMat = createDynamicSkyMaterial();
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(96, 32, 20), skyDomeMat);
    skyDome.position.set(0, 2, 0);
    skyDome.frustumCulled = false;
    skyDome.renderOrder = -100;
    this.scene.add(skyDome);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    const roomEnv = new RoomEnvironment();
    this.envRT = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    roomEnv.dispose();
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(34, width / Math.max(height, 1), 0.2, 160);
    this.camera.position.set(0, 1.0, 29.2);
    this._adjustCameraForAspect(width / Math.max(height, 1));

    const hemiLight = new THREE.HemisphereLight(0xfff4f8, 0xe8a4c4, 0.85);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff2e8, 1.48);
    keyLight.position.set(9.5, 14.5, 13.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 48;
    keyLight.shadow.camera.left = -18;
    keyLight.shadow.camera.right = 18;
    keyLight.shadow.camera.top = 14;
    keyLight.shadow.camera.bottom = -14;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.radius = 5;
    this.scene.add(keyLight);

    const softboxL = new THREE.RectAreaLight(0xfff0ea, 1.25, 12, 18);
    softboxL.position.set(-12, 6.5, 10.5);
    softboxL.lookAt(0, 0.5, 0);
    this.scene.add(softboxL);

    const softboxR = new THREE.RectAreaLight(0xebd0ff, 1.05, 12, 16);
    softboxR.position.set(13, 4.5, 9.0);
    softboxR.lookAt(0, 0.5, 0);
    this.scene.add(softboxR);

    const rimLight = new THREE.DirectionalLight(0xff9cc8, 0.85);
    rimLight.position.set(-6, 9, -12);
    this.scene.add(rimLight);

    this.stageRefs = {
      hemiLight,
      keyLight,
      softboxL,
      softboxR,
      rimLight,
      fog: this.scene.fog,
      skyDome,
      skyDomeMat,
    };

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.11, 0.42, 0.96);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.effectController.applyToRenderer(this.renderer, this.bloomPass, IS_RENDER_MODE);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(width, height);
  }

  _createStrawberryStudioBackdrop() {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, 512);
    g.addColorStop(0.0, '#F8C4DC');
    g.addColorStop(0.36, '#FDDCEB');
    g.addColorStop(0.72, '#FEEAF3');
    g.addColorStop(1.0, '#EEBBD6');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);

    const sun = ctx.createRadialGradient(256, 210, 18, 256, 210, 265);
    sun.addColorStop(0, 'rgba(255, 250, 253, 0.72)');
    sun.addColorStop(0.55, 'rgba(255, 218, 236, 0.28)');
    sun.addColorStop(1, 'rgba(244, 182, 214, 0)');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, 512, 512);

    const lav = ctx.createRadialGradient(426, 94, 10, 426, 94, 220);
    lav.addColorStop(0, 'rgba(206, 178, 255, 0.46)');
    lav.addColorStop(1, 'rgba(206, 178, 255, 0)');
    ctx.fillStyle = lav;
    ctx.fillRect(0, 0, 512, 512);

    const peach = ctx.createRadialGradient(78, 120, 10, 78, 120, 200);
    peach.addColorStop(0, 'rgba(255, 208, 196, 0.36)');
    peach.addColorStop(1, 'rgba(255, 208, 196, 0)');
    ctx.fillStyle = peach;
    ctx.fillRect(0, 0, 512, 512);

    // Soft dreamy pastel bokeh circles in background
    const orbs = [
      [82, 96, 46, 'rgba(255,255,255,0.42)'],
      [428, 128, 52, 'rgba(255,250,253,0.38)'],
      [148, 210, 26, 'rgba(255,204,228,0.42)'],
      [376, 240, 34, 'rgba(232,212,255,0.38)'],
      [64, 310, 38, 'rgba(255,255,255,0.35)'],
      [448, 330, 42, 'rgba(255,220,236,0.38)'],
    ];
    for (const [ox, oy, or, col] of orbs) {
      const og = ctx.createRadialGradient(ox, oy, 2, ox, oy, or);
      og.addColorStop(0, col);
      og.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = og;
      ctx.beginPath();
      ctx.arc(ox, oy, or, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildStageProps(velvetTex) {
    // Plush strawberry-pink long-pile fleece blanket with soft velvety grazing sheen!
    const velvetMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(58, 42),
      new THREE.MeshPhysicalMaterial({
        map: velvetTex.map,
        normalMap: velvetTex.normalMap,
        normalScale: new THREE.Vector2(1.42, 1.42),
        roughness: 0.96,
        metalness: 0.0,
        sheen: 1.0,
        sheenColor: new THREE.Color(0xfff5fa),
        sheenRoughness: 0.62,
        envMapIntensity: 0.28,
      })
    );
    velvetMesh.position.set(0, -7.2, -3.0);
    velvetMesh.rotation.x = -Math.PI * 0.44;
    velvetMesh.receiveShadow = true;
    this.scene.add(velvetMesh);
    this.stageRefs.velvetMesh = velvetMesh;

    // Soft floating pastel cream/pink/lavender bokeh puffs in the studio air
    const starCount = 320;
    const rng = mulberry32(424242);
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const palette = [new THREE.Color(0xffffff), new THREE.Color(0xff9ac8), new THREE.Color(0xd2baff), new THREE.Color(0xffd2b8)];

    for (let i = 0; i < starCount; i++) {
      const r = 30 + rng() * 48;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi) * 0.65 + 4;
      positions[i * 3 + 2] = -Math.abs(r * Math.sin(phi) * Math.sin(theta)) - 14;
      const c = palette[i % palette.length];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const starMat = new THREE.PointsMaterial({
      size: 0.42,
      vertexColors: true,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.scene.add(new THREE.Points(starGeo, starMat));
    this.stageRefs.starfieldMat = starMat;
  }

  _adjustCameraForAspect(aspect) {
    if (!this.camera) return;
    const targetFov = aspect < 1.0 ? clamp(34 / Math.max(aspect, 0.56), 34, 56) : 34;
    this.camera.fov = targetFov;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  _onResize() {
    if (!this.renderer || !this.composer) return;
    const width = this.dom.canvasWrap.clientWidth || window.innerWidth;
    const height = this.dom.canvasWrap.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.composer.setSize(width, height);
    this._adjustCameraForAspect(width / Math.max(height, 1));
    if (this.mode === 'render') this.composer.render();
    this.inspector?.resize();
  }

  _exposeRenderApi() {
    window.seek = (t) => this.seek(t);
    window.meowverse = {
      seek: (t) => this.seek(t),
      preview: async (rarity = 'UR', seed = 20260501, forcedBg = null) => {
        this.dom.resultTray.innerHTML = '';
        this.currentDraw = this._buildPreviewDraw(rarity, seed, forcedBg);
        await this.timeline.loadDraw(this.currentDraw);
        this.seek(0);
        return this.currentDraw;
      },
      setQuality: (q) => this.setQuality(q),
      getDraw: () => this.currentDraw,
      getServerConfig: () => this.serverConfig,
      getCollection: () => this.serverCollection,
      openInspector: (card) => this.openInspector(card),
      flipInspector: (back) => this.inspector?.flip(back),
      testRandomness: (n = 2000) => {
        const counts = { R: 0, SR: 0, SSR: 0, UR: 0 };
        for (let i = 0; i < n; i++) {
          const d = this.gacha.draw('single');
          counts[d.cards[0].rarity] += 1;
        }
        return counts;
      },
    };
  }

  seek(t) {
    if (!this.timeline || !this.currentDraw) return null;
    const dur = this.timeline.getDuration();
    const clampedT = clamp(Number(t) || 0, 0, dur);
    this.timelineT = clampedT;
    this.mode = IS_RENDER_MODE ? 'render' : (clampedT >= dur ? 'showcase' : 'playing');

    this.timeline.clearTransition();
    this.timeline.evaluateAt(clampedT, null);
    this._syncCinematicOverlays();
    this.composer.render();

    return {
      requestedT: t,
      clampedT,
      duration: dur,
      phase: this.timeline.uiState.phase,
      hero: this.currentDraw.cards[this.currentDraw.cards.length - 1].name,
      rarity: this.currentDraw.highestRarity,
      backgroundId: this.currentDraw.cards[this.currentDraw.cards.length - 1].appearance?.backgroundId,
    };
  }

  // --- FORMAL SERVER DRAW + PREVIEW MODE ---

  _enterPreparingStage(startAtT = 0.0, isSix = true) {
    this.timelineT = startAtT;
    this.preparingHoldClock = 0;
    this.preparingIsSix = Boolean(isSix);
    this.liveShowcaseClock = 0;
    this.celebrateOffset = 0;
    this.hoveredCardIdx = -1;
    this._hoverRayDirty = false;
    this._pendingSkip = false;
    this.mode = 'preparing';
    if (this.dom.canvas) this.dom.canvas.style.cursor = 'grab';

    this.dom.resultTray.innerHTML = '';
    this.dom.idleControls.classList.add('hidden');
    this.dom.tearHint.classList.add('hidden');
    this.dom.resultControls.classList.add('hidden');
    this.dom.mythicBanner.classList.add('hidden');
    this.dom.revealToast.classList.add('hidden');
    this.dom.btnSkip.classList.remove('hidden');

    if (startAtT >= 1.2) this.audio.playFoilTear();
  }

  _restoreIdleStage() {
    this.mode = 'idle';
    this.manualTearP = 0;
    this.hoveredCardIdx = -1;
    this._hoverRayDirty = false;
    this._pendingSkip = false;
    this.timeline?.clearTransition?.();
    this.textureLoader?.setPrefetchPaused(false);
    for (const pk of this.packs || [this.pack]) pk?.setTearState(0, 0, 0);
    this.dom.introCaption.classList.add('hidden');
    this.dom.btnSkip.classList.add('hidden');
    this.dom.previewTag.classList.add('hidden');
    this.dom.idleControls.classList.remove('hidden');
    this.dom.tearHint.classList.remove('hidden');
  }

  async startSummon({ isPreview = false, previewRarity = 'UR', previewCraftShowcase = false, previewFakeout = false, startAtT = 0.0 } = {}) {
    if (this.isDrawingBusy) return;
    this.audio.unlock();
    this._closePreviewDropdown();
    this._hideDrawError();

    const seq = ++this._drawSeq;
    this.isDrawingBusy = true;
    // Pause low-priority background prefetch immediately so /api/draw & fast thumbnails own 100% bandwidth
    this.textureLoader.setPrefetchPaused(true);
    const isSixLaunch = isPreview ? true : this.pullMode === 'six';
    const fromIdle = this.mode === 'idle';
    const idleMatchesPackCount =
      fromIdle &&
      isSixLaunch === (this.pullMode === 'six') &&
      (isSixLaunch ? this.idleSixBlend > 0.92 : this.idleSixBlend < 0.08);
    let effectiveStartT = startAtT;
    if (effectiveStartT === 0 && idleMatchesPackCount) {
      // Packs are already resting on stage in idle — blend smoothly into pre-tear anticipation
      // rather than teleporting the exact same packs to y + 11.5 to re-drop!
      effectiveStartT = isSixLaunch ? 0.84 : 0.88;
    }

    if (!IS_RENDER_MODE && this.timeline) {
      const blendPacks = idleMatchesPackCount || (fromIdle && startAtT > 0);
      const blendDur = effectiveStartT >= 1.4 ? 0.22 : 0.28;
      this.timeline.captureTransition(blendDur, { includePacks: blendPacks, includeCamera: true });
      this.timeline.syncDustContinuity(effectiveStartT);
    }

    // Start the pack-opening entrance animation IMMEDIATELY (0ms delay, no "connecting..." pause!)
    this._enterPreparingStage(effectiveStartT, isSixLaunch);

    if (isPreview) {
      try {
        const draw = this._buildPreviewDraw(
          previewRarity,
          ((Date.now() & 0xfffffff) ^ 0x517cc1b7) >>> 0,
          null,
          { previewCraftShowcase, previewFakeout }
        );
        this.currentDraw = draw;
        await this.timeline.loadDraw(draw, { stagger: !IS_RENDER_MODE });
        if (seq !== this._drawSeq) return;
        this._beginPlayback(this.timelineT);
      } catch (err) {
        if (seq === this._drawSeq) {
          this._restoreIdleStage();
          this._showDrawError(err);
        }
      } finally {
        if (seq === this._drawSeq) this.isDrawingBusy = false;
      }
      return;
    }

    // Formal draw: connection & templates are already warm from page entry; run /api/draw concurrently with pack intro
    try {
      const requestId = createRequestId();
      const result = await this.api.draw({ mode: this.pullMode, requestId });
      if (seq !== this._drawSeq) return;

      this.isConnected = true;
      this.serverConfig.wallet = result.wallet || this.serverConfig.wallet;
      if (result.pity) this._syncServerPity(result.pity);
      if (result.player) this.playerProfile = result.player;
      this._updateHudCounters();
      this._updatePityUI();
      this._syncProfileUI();

      // Refresh server collection snapshot in background so it NEVER stalls pack opening
      this.api.getCollection().then((col) => {
        if (col && col.ok) {
          this.serverCollection = col;
          if (col.pity) this._syncServerPity(col.pity);
          if (col.player) this.playerProfile = col.player;
          this._updateHudCounters();
          this._updatePityUI();
          this._syncProfileUI();
          this._prewarmLiveCollection();
        }
      }).catch(() => {});

      // Pure backend-authoritative rendering: never mutate rarity, stars, or craft variants on client
      const serverCards = (result.cards || []).map((c) => this._normalizeServerCard(c));

      this.currentDraw = {
        ...result,
        cards: serverCards,
        highestRarity: result.highestRarity || serverCards[serverCards.length - 1]?.rarity || 'R',
        pityTriggered: Boolean(result.pityTriggered || serverCards.some((c) => c.isPityUr)),
        isPreview: false,
        newlyUnlocked: new Set(result.newlyUnlocked || []),
      };

      await this.timeline.loadDraw(this.currentDraw, { stagger: !IS_RENDER_MODE });
      if (seq !== this._drawSeq) return;

      this._beginPlayback(this.timelineT);
    } catch (err) {
      if (seq !== this._drawSeq) return;
      this.textureLoader.setPrefetchPaused(false);
      if (err.wallet) {
        this.serverConfig.wallet = err.wallet;
        this._updateHudCounters();
      }
      this._restoreIdleStage();
      this._showDrawError(err);
    } finally {
      if (seq === this._drawSeq) this.isDrawingBusy = false;
    }
  }

  _beginPlayback(startAtT = 0) {
    if (!IS_RENDER_MODE && this.timeline) {
      const handoffDur = startAtT >= 1.55 ? 0.20 : 0.28;
      this.timeline.captureTransition(handoffDur, { includePacks: true, includeCamera: true });
      this.timeline.syncDustContinuity(startAtT);
    }
    this.timelineT = startAtT;
    this.liveShowcaseClock = 0;
    this.lastFrameMs = performance.now();
    this.mode = 'playing';

    this.dom.resultTray.innerHTML = '';
    this.dom.idleControls.classList.add('hidden');
    this.dom.tearHint.classList.add('hidden');
    this.dom.resultControls.classList.add('hidden');
    this.dom.btnSkip.classList.remove('hidden');

    if (this.currentDraw.isPreview) {
      this.dom.previewTag.classList.remove('hidden');
      this.dom.previewTag.textContent = this.currentDraw.previewFakeout
        ? '⚡ 逆转变彩 UR 惊喜预览 · 不计入正式图鉴与记录'
        : this.currentDraw.previewCraftShowcase
          ? '✨ 全工艺闪卡 / 镭射 / 碎钻 3D 预览 · 不计入正式图鉴与记录'
          : `${this.currentDraw.previewRarity} 演出预览 · 不计入正式图鉴与记录`;
    } else if (this.currentDraw.sourceMode === 'mock') {
      this.dom.previewTag.classList.remove('hidden');
      this.dom.previewTag.textContent = 'LOCAL MOCK COLLECTOR 模式 · 非真实工坊线上数据';
    } else {
      this.dom.previewTag.classList.add('hidden');
    }

    if (this._pendingSkip) {
      this._pendingSkip = false;
      this.skipAnimation();
    }
  }

  _showDrawError(err) {
    let text = err.message || '本次抽卡未成功，未扣费且未写入记录，请重试。';
    if (err.status === 409) {
      text = `${err.message || '工坊可用素材库存不足'}。已取消本次扣费，未消耗抽卡券且未写入记录。`;
    } else if (err.code === 'TIMEOUT') {
      text = '连接 Cat PNG Collector 超时，本次抽卡未扣费、未发放不完整卡包，请重试。';
    } else if (err.code === 'AUTH_FAILED') {
      text = '服务端工坊令牌认证失败（HTTP 401/403），未扣费，请检查服务端 .env 中的 CAT_COLLECTOR_TOKEN。';
    }
    this.dom.drawErrorMsg.textContent = text;
    this.dom.drawErrorBox.classList.remove('hidden');
  }

  _hideDrawError() {
    this.dom.drawErrorBox.classList.add('hidden');
  }

  skipAnimation() {
    if (this.mode === 'preparing') {
      this._pendingSkip = true;
      return;
    }
    if (this.mode !== 'playing' || !this.currentDraw) return;
    this.audio.unlock();
    const dur = this.timeline.getDuration();
    this.timelineT = dur;
    this.liveShowcaseClock = TIMELINE_DURATION;
    // Trigger a fresh celebratory confetti & firework burst immediately upon skipping to reveal!
    this.celebrateOffset = 8.62 - TIMELINE_DURATION;
    this.mode = 'showcase';
    this._hoverRayDirty = true;
    this.timeline.clearTransition();
    this.timeline.evaluateAt(dur, {
      liveTime: TIMELINE_DURATION,
      celebrateAge: 0.02,
      hoveredCardIdx: this.hoveredCardIdx,
      mouseX: this.smoothMouse.x,
      mouseY: this.smoothMouse.y,
      dustOffset: this.timeline.dustTimeOffset,
    });
    this._syncCinematicOverlays();
    this._populateResultTray();
    const hero = this.currentDraw.cards[this.currentDraw.cards.length - 1];
    this.audio.playRarityReveal(hero.rarity);
    this.audio.playConfettiPop(hero.rarity);
  }

  // --- FULL-SCREEN PRISMDECK FORGE 3D CARD INSPECTOR ---

  async openInspector(card) {
    if (!card) return;
    this.audio.unlock();
    const resolvedCard = this._normalizeServerCard(card);
    this.inspectorCat = resolvedCard;

    const meta = RARITY_META[resolvedCard.rarity] || RARITY_META.R;
    const profile = this.compositionFactory.resolveRenderProfile(resolvedCard);
    const stars = resolvedCard.stars || (resolvedCard.rarity === 'UR' ? 5 : resolvedCard.rarity === 'SSR' ? 4 : resolvedCard.rarity === 'SR' ? 3 : 2);
    const activeCraft = profile.craftVariant;

    this.dom.inspectorRarity.textContent = activeCraft
      ? `${resolvedCard.rarity} · ${meta.label} · ${'★'.repeat(stars)} · ${activeCraft.icon} ${activeCraft.name}`
      : `${resolvedCard.rarity} · ${meta.label} · ${'★'.repeat(stars)}`;
    this.dom.inspectorRarity.className = `rarity-tag rarity-${resolvedCard.rarity.toLowerCase()}`;
    this.dom.inspectorName.textContent = resolvedCard.name;
    this.dom.inspectorTitle.textContent = `♥ ${resolvedCard.title || '草莓绒绒收藏喵'}`;
    this.dom.inspectorBreed.textContent = `${resolvedCard.breed || `${stars}星甄选猫咪`}  ·  ${resolvedCard.code || resolvedCard.id}`;
    this.dom.inspectorDesc.textContent = resolvedCard.desc || '';

    // Show PrismDeck Forge combination recipe badges cleanly (craft + background + finish + effect)
    this._renderInspectorRecipeTags(profile, activeCraft);
    this._renderInspectorCraftBar(resolvedCard, activeCraft?.id || null);

    const ownedCount = resolvedCard.ownedCount || this.serverCollection.collection?.[resolvedCard.id]?.count || this.storage.getEntry(resolvedCard.id)?.count || 0;
    this.dom.inspectorOwned.textContent = ownedCount > 0 ? `图鉴已收录 ×${ownedCount}` : '预览鉴赏（未收录）';

    const st = resolvedCard.stats || { cuteness: 88, clinginess: 80, appetite: 84, chaos: 62 };
    this.dom.inspectorStats.innerHTML = [
      { k: '可爱值', v: st.cuteness },
      { k: '粘人值', v: st.clinginess },
      { k: '干饭值', v: st.appetite },
      { k: '拆家值', v: st.chaos },
    ]
      .map(
        (s) => `
      <div class="insp-stat-row">
        <span class="insp-stat-label">${s.k}</span>
        <div class="insp-stat-track"><div class="insp-stat-fill rarity-bg-${resolvedCard.rarity.toLowerCase()}" style="width:${s.v}%"></div></div>
        <span class="insp-stat-num">${s.v}</span>
      </div>`
      )
      .join('');

    // Display verified attribution from collector `sources` OR Wikimedia `credits.json`
    if (Array.isArray(resolvedCard.sources) && resolvedCard.sources.length > 0) {
      const s0 = resolvedCard.sources[0];
      this.dom.inspectorCredit.textContent = `素材来源：${s0.author} · ${s0.site} (${s0.license})`;
    } else {
      const cred = this.credits?.images?.find((c) => c.id === resolvedCard.id);
      this.dom.inspectorCredit.textContent = cred
        ? `摄影素材：${cred.author} (${cred.license})`
        : '透明猫咪摄影素材 · 授权已校验';
    }

    this._openModalAnimated(this.dom.inspectorModal);
    this.dom.inspectorAutoBtn.classList.add('active');
    this.dom.inspectorGyroBtn.classList.remove('active');
    await this.inspector?.open(resolvedCard);
    this.audio.playGentlePurr(2.2);
  }

  _openModalAnimated(el) {
    if (!el) return;
    clearTimeout(this._modalCloseTimers.get(el));
    el.classList.remove('hidden', 'modal-leaving');
    void el.offsetWidth;
    el.classList.add('modal-entering');
    document.body.classList.add('modal-open');
  }

  _closeModalAnimated(el, onClosed = null) {
    if (!el || el.classList.contains('hidden')) {
      onClosed?.();
      return;
    }
    clearTimeout(this._modalCloseTimers.get(el));
    el.classList.remove('modal-entering');
    el.classList.add('modal-leaving');
    const otherOpen =
      (el === this.dom.inspectorModal && !this.dom.compModal.classList.contains('hidden')) ||
      (el === this.dom.compModal && !this.dom.inspectorModal.classList.contains('hidden'));
    if (!otherOpen) document.body.classList.remove('modal-open');
    const timer = setTimeout(() => {
      el.classList.add('hidden');
      el.classList.remove('modal-leaving');
      onClosed?.();
    }, 185);
    this._modalCloseTimers.set(el, timer);
  }

  _renderInspectorRecipeTags(profile, activeCraft) {
    const craftChip = activeCraft
      ? `<span class="craft-badge craft-${activeCraft.id}">${activeCraft.icon} ${activeCraft.name}</span>`
      : `<span class="recipe-chip">工艺：常规版</span>`;
    const rarity = this.inspectorCat?.rarity || 'R';
    const haloTier = resolveHaloTier(rarity, activeCraft?.craftCode || 0);
    const halo = haloTier > 0
      ? resolveHaloTheme(profile.background?.id || profile.appearance?.backgroundId)
      : null;
    const haloChip = halo
      ? `<span class="recipe-chip halo-chip">${halo.icon} 光环：${halo.name}</span>`
      : '';
    this.dom.inspectorTags.innerHTML = `
      ${craftChip}
      ${haloChip}
      <span class="recipe-chip">背景：${profile.background?.name || '星河幻境'}</span>
      <span class="recipe-chip">材质：${profile.material?.name || '珠光'}</span>
      <span class="recipe-chip">特效：${profile.effect?.name || '星尘流光'}</span>
    `;
  }

  _renderInspectorCraftBar(card, activeVariantId) {
    const bar = this.dom.inspectorCraftBar;
    if (!bar) return;
    const isDemoOrPreview = card.sourceType === 'legacy' || Boolean(this.currentDraw?.isPreview);
    const colEntry = this.serverCollection?.collection?.[card.id];
    const serverUnlocked = Array.isArray(card.unlockedVariants)
      ? card.unlockedVariants
      : Array.isArray(colEntry?.unlockedVariants)
        ? colEntry.unlockedVariants
        : [];
    const unlocked = new Set(serverUnlocked);
    if (activeVariantId) unlocked.add(activeVariantId);

    const availableVariants = isDemoOrPreview
      ? CRAFT_VARIANT_ORDER
      : CRAFT_VARIANT_ORDER.filter((vid) => unlocked.has(vid));

    if (availableVariants.length === 0) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }

    const opts = [
      { id: '', label: '普通版', cls: '' },
      ...availableVariants.map((vid) => {
        const m = getCraftVariantMeta(vid);
        return { id: vid, label: `${m.icon} ${m.shortName}`, cls: `craft-${vid}` };
      }),
    ];

    bar.classList.remove('hidden');
    bar.innerHTML =
      `<span class="craft-bar-lbl">${isDemoOrPreview ? '工艺试看：' : '已解锁工艺：'}</span>` +
      opts
        .map(
          (o) =>
            `<button class="craft-switch-btn ${o.cls} ${(activeVariantId || '') === o.id ? 'active' : ''}" data-craft-id="${o.id}" type="button">${o.label}</button>`
        )
        .join('');

    bar.querySelectorAll('.craft-switch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.craftId || null;
        const nextCraft = getCraftVariantMeta(nextId);
        this.inspectorCat = {
          ...this.inspectorCat,
          variantId: nextId,
          appearance: this.inspectorCat.appearance
            ? { ...this.inspectorCat.appearance, variantId: nextId }
            : this.inspectorCat.appearance,
        };
        const meta = RARITY_META[this.inspectorCat.rarity] || RARITY_META.R;
        const stars = this.inspectorCat.stars || 2;
        this.dom.inspectorRarity.textContent = nextCraft
          ? `${this.inspectorCat.rarity} · ${meta.label} · ${'★'.repeat(stars)} · ${nextCraft.icon} ${nextCraft.name}`
          : `${this.inspectorCat.rarity} · ${meta.label} · ${'★'.repeat(stars)}`;
        const prof = this.compositionFactory.resolveRenderProfile(this.inspectorCat);
        this._renderInspectorRecipeTags(prof, nextCraft);
        bar.querySelectorAll('.craft-switch-btn').forEach((b) =>
          b.classList.toggle('active', (b.dataset.craftId || null) === nextId)
        );
        this.inspector?.switchCraftVariant(nextId);
      });
    });
  }

  closeInspector() {
    this.audio.stopPurr();
    this._closeModalAnimated(this.dom.inspectorModal, () => {
      this.inspector?.close();
      this.inspectorCat = null;
    });
  }

  exportInspectorHighResPng() {
    if (!this.inspectorCat) return;
    const dataUrl = this.inspector?.captureHighResPng();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `MEOWVERSE_${this.inspectorCat.code || this.inspectorCat.id}_${this.inspectorCat.name}_${this.inspectorCat.rarity}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    this._showToast(`已导出 3D 高清收藏卡截图：${this.inspectorCat.name}`);
  }

  async exportCardStaticPng(card) {
    if (!card) return;
    const profile = this.compositionFactory.resolveRenderProfile(card);
    const subjectUrl = card.cutout || card.image;
    const artStyle = card.artStyle || null;
    const hasAlpha = typeof card.hasAlpha === 'boolean' ? card.hasAlpha : null;
    const [bgEntry, subjEntry] = await Promise.all([
      this.textureLoader.loadBackground(profile.background),
      this.textureLoader.loadSubject(subjectUrl, { isPreview: false, priority: 'high', retain: true, artStyle, hasAlpha }),
    ]);
    const frameTex = this.textureLoader.getFrameTexture(profile.appearance.frameId, profile.frame, card.rarity);
    const textTex = this.textureLoader.createTextOverlayTexture(card);
    const dataUrl = this.textureLoader.exportCompositePng(
      card,
      bgEntry?.img,
      subjEntry?.canvas || subjEntry?.img,
      frameTex,
      textTex,
      { isOpaquePhoto: Boolean(subjEntry?.isOpaquePhoto) }
    );
    textTex.dispose();
    this.textureLoader.releaseSubject(subjEntry?.key || subjectUrl);

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `MEOWVERSE_${card.code || card.id}_${card.name}_${card.rarity}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    this._showToast(`已导出完整收藏卡 PNG：${card.name} (${card.rarity})`);
  }

  // --- UNIFIED COMPENDIUM (V2 COLLECTOR CARDS + LEGACY DEMO + FORMAL HISTORY) ---

  async openCompendium(tab = null) {
    this.audio.unlock();
    const freshCol = await this.api.getCollection().catch(() => null);
    if (freshCol && freshCol.ok) {
      this.serverCollection = freshCol;
      this.serverConfig.wallet = freshCol.wallet || this.serverConfig.wallet;
      if (freshCol.pity) this._syncServerPity(freshCol.pity);
      if (freshCol.player) this.playerProfile = freshCol.player;
      this._updateHudCounters();
      this._updatePityUI();
      this._syncProfileUI();
    }
    if (tab) {
      this.compTab = tab;
    } else {
      this.compTab = this.serverCollection.cards.length > 0 ? 'collector' : 'legacy';
    }
    this._openModalAnimated(this.dom.compModal);
    this._renderCompendium();
  }

  closeCompendium() {
    this._closeModalAnimated(this.dom.compModal);
  }

  _populateBreedFilter() {
    const breeds = [...new Set(this.legacyCats.map((c) => c.breedGroup || c.breed))];
    if (!this.dom.compBreedSelect) return;
    this.dom.compBreedSelect.innerHTML =
      `<option value="ALL">全部品种 (${breeds.length})</option>` +
      breeds.map((b) => `<option value="${b}">${b}</option>`).join('');
  }

  _syncProfileUI() {
    if (!this.dom.profileRecoveryCode || !this.dom.btnCopyRecovery) return;
    const code = this.playerProfile?.recoveryCode || null;
    if (code) {
      this.dom.profileRecoveryCode.textContent = code;
      this.dom.btnCopyRecovery.textContent = '复制同步码';
    } else {
      this.dom.profileRecoveryCode.textContent = '首次拆袋后生成';
      this.dom.btnCopyRecovery.textContent = '生成并复制';
    }
  }

  async _copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  async _handleCopyRecoveryCode() {
    try {
      let code = this.playerProfile?.recoveryCode || null;
      if (!code) {
        const res = await this.api.ensureProfileCode();
        if (res?.player) this.playerProfile = res.player;
        code = this.playerProfile?.recoveryCode || null;
        this._syncProfileUI();
      }
      if (!code) {
        this._showToast('当前离线，暂无法生成同步码');
        return;
      }
      const copied = await this._copyTextToClipboard(code);
      this._showToast(
        copied
          ? `已复制同步码 ${code}，换设备或清缓存后可随时找回档案！`
          : `您的专属同步码：${code}（请手动选中复制）`
      );
    } catch (err) {
      this._showToast(err?.message || '生成同步码失败，请稍后重试');
    }
  }

  async _handleRestoreProfile() {
    const raw = (this.dom.profileRestoreInput?.value || '').trim();
    if (!raw) {
      this._showToast('请先输入跨设备同步码（如 MEOW-XXXXX-XXXXX）');
      this.dom.profileRestoreInput?.focus();
      return;
    }
    if (this.dom.btnConfirmRestore) this.dom.btnConfirmRestore.disabled = true;
    try {
      const res = await this.api.restoreProfile(raw);
      if (res?.player) this.playerProfile = res.player;
      await this._syncBackendConnection();
      this.dom.profileRestoreRow?.classList.add('hidden');
      if (this.dom.profileRestoreInput) this.dom.profileRestoreInput.value = '';
      if ((this.serverCollection?.cards?.length || 0) > 0) {
        this.compTab = 'collector';
      }
      this._renderCompendium();
      this._showToast(
        `已恢复个人档案（收录 ${this.serverCollection?.cards?.length || 0} 只猫咪 · 剩余 ${this.serverConfig?.wallet?.tickets ?? 0} 券）`
      );
    } catch (err) {
      this._showToast(err?.message || '恢复档案失败，请核对同步码');
    } finally {
      if (this.dom.btnConfirmRestore) this.dom.btnConfirmRestore.disabled = false;
    }
  }

  _renderCompendium() {
    this._syncProfileUI();
    const v2Count = this.serverCollection.cards.length;
    const legacyOwned = this.storage.getOwnedCount();
    const pct = this.compTab === 'legacy'
      ? Math.round((legacyOwned / Math.max(this.legacyCats.length, 1)) * 100)
      : Math.min(100, Math.round((v2Count / 32) * 100));

    this.dom.compProgressText.textContent = this.compTab === 'legacy'
      ? `演示卡册 ${legacyOwned} / ${this.legacyCats.length} (${pct}%)`
      : `工坊已收录 ${v2Count} 只（累计抽卡 ${this.serverCollection.stats.totalPulls} 张）`;
    this.dom.compProgressFill.style.width = `${pct}%`;

    this.dom.compTabCollector.classList.toggle('active', this.compTab === 'collector');
    this.dom.compTabLegacy.classList.toggle('active', this.compTab === 'legacy');
    this.dom.compTabHistory.classList.toggle('active', this.compTab === 'history');

    if (this.compTab === 'history') {
      this.dom.compFilters.classList.add('hidden');
      this.dom.compGrid.classList.add('hidden');
      this.dom.compHistoryView.classList.remove('hidden');
      this._renderHistoryView();
    } else {
      this.dom.compFilters.classList.remove('hidden');
      this.dom.compBreedSelect.classList.toggle('hidden', this.compTab === 'collector');
      this.dom.compGrid.classList.remove('hidden');
      this.dom.compHistoryView.classList.add('hidden');
      if (this.compTab === 'collector') this._renderCollectorGrid();
      else this._renderLegacyGrid();
    }
  }

  _renderCollectorGrid() {
    let list = (this.serverCollection.cards || []).map((c) => this._normalizeServerCard(c));
    if (this.filterRarity !== 'ALL') {
      list = list.filter((c) => c.rarity === this.filterRarity);
    }
    if (this.filterCraft !== 'ALL') {
      list = list.filter((c) => {
        const vid = c.variantId || c.appearance?.variantId || null;
        const unlocked = Array.isArray(c.unlockedVariants) ? c.unlockedVariants : [];
        if (this.filterCraft === 'SPECIAL') return Boolean(vid) || unlocked.length > 0;
        return vid === this.filterCraft || unlocked.includes(this.filterCraft);
      });
    }
    list.sort((a, b) => {
      if (this.sortBy === 'oldest') return (a.firstObtainedAt || 0) - (b.firstObtainedAt || 0);
      if (this.sortBy === 'count') return (b.ownedCount || 0) - (a.ownedCount || 0);
      if (this.sortBy === 'code') return (RARITY_RANK[b.rarity] - RARITY_RANK[a.rarity]) || String(a.id).localeCompare(String(b.id));
      return (b.lastObtainedAt || 0) - (a.lastObtainedAt || 0);
    });

    if (list.length === 0) {
      this.dom.compGrid.innerHTML = this.filterCraft !== 'ALL'
        ? `<div class="empty-history" style="grid-column:1/-1;">当前筛选条件下暂无已解锁的特殊工艺猫咪。任意稀有度抽卡均有 20% 概率爆出 ✨ 星碎闪卡 / 🌈 虹彩镭射 / 💎 碎钻折光！</div>`
        : `<div class="empty-history" style="grid-column:1/-1;">尚未通过正式工坊抽卡收录猫咪。开启卡包后，所有新猫咪都将保留固定裸眼 3D 外观与缩略图于此（切换「演示卡册」可查看全部 32 只 Series 01 演示猫）。</div>`;
      return;
    }

    this.dom.compGrid.innerHTML = list
      .map((cat, idx) => {
        const bg = this.compositionFactory.bgById.get(cat.appearance?.backgroundId);
        const bgUrl = bg?.image || 'assets/card-backgrounds/galaxy.webp';
        const isNew = this.currentDraw?.newlyUnlocked?.has(cat.id);
        const craft = getCraftVariantMeta(cat.variantId || cat.appearance?.variantId || null);
        const isFullArt = cat.artStyle === 'full_art' || cat.hasAlpha === false;
        const imgStyle = isFullArt ? 'object-fit:cover;padding:0;' : 'object-fit:contain;padding:8px;';
        const safeName = escapeHtml(cat.name);
        const subText = escapeHtml(craft ? `${craft.icon} ${craft.name}` : (cat.title || bg?.name || '星河幻境'));
        const safeCode = escapeHtml(cat.code || cat.id);
        return `
        <button class="comp-card unlocked rarity-border-${cat.rarity.toLowerCase()} ${craft ? `has-craft-${craft.id}` : ''}" data-cat-id="${escapeHtml(cat.id)}" style="--stagger-i:${Math.min(idx, 12)}">
          <div class="comp-card-media" style="background-image:url('${bgUrl}');background-size:cover;background-position:center;">
            <img src="${escapeHtml(cat.thumbnail || cat.image)}" alt="${safeName}" loading="lazy" style="${imgStyle}" />
            <span class="comp-rarity rarity-${cat.rarity.toLowerCase()}">${cat.rarity} · ${'★'.repeat(cat.stars || 1)}</span>
            <span class="comp-count">×${cat.ownedCount || 1}</span>
            ${craft ? `<span class="comp-craft-tag craft-${craft.id}">${craft.icon} ${craft.shortName}</span>` : ''}
            ${isNew ? '<span class="comp-new">NEW</span>' : ''}
          </div>
          <div class="comp-card-meta">
            <div class="comp-card-name">${safeName}</div>
            <div class="comp-card-sub">${subText} · ${safeCode}</div>
          </div>
        </button>`;
      })
      .join('');

    const byId = new Map(list.map((c) => [c.id, c]));
    this.dom.compGrid.querySelectorAll('.comp-card.unlocked').forEach((btn) => {
      btn.addEventListener('click', () => {
        const card = byId.get(btn.dataset.catId);
        if (card) this.openInspector(card);
      });
    });
  }

  _renderLegacyGrid() {
    let list = this.legacyCats.map((c) => this._normalizeServerCard(c));
    if (this.filterRarity !== 'ALL') list = list.filter((c) => c.rarity === this.filterRarity);
    if (this.filterCraft !== 'ALL') {
      list = list.filter((c) => {
        const vid = c.variantId || c.appearance?.variantId || null;
        if (this.filterCraft === 'SPECIAL') return Boolean(vid);
        return vid === this.filterCraft;
      });
    }
    if (this.filterBreed !== 'ALL') list = list.filter((c) => (c.breedGroup || c.breed) === this.filterBreed);
    list.sort((a, b) => a.code.localeCompare(b.code));

    this.dom.compGrid.innerHTML = list
      .map((cat, idx) => {
        const entry = this.storage.getEntry(cat.id);
        const unlocked = Boolean(entry);
        const craft = getCraftVariantMeta(cat.variantId || cat.appearance?.variantId || null);
        return `
        <button class="comp-card unlocked rarity-border-${cat.rarity.toLowerCase()} ${craft ? `has-craft-${craft.id}` : ''}" data-legacy-id="${cat.id}" style="--stagger-i:${Math.min(idx, 12)}">
          <div class="comp-card-media">
            <img src="${cat.image}" alt="${cat.name}" loading="lazy" />
            <span class="comp-rarity rarity-${cat.rarity.toLowerCase()}">${cat.rarity}</span>
            ${craft ? `<span class="comp-craft-tag craft-${craft.id}">${craft.icon} ${craft.shortName}</span>` : ''}
            ${unlocked ? `<span class="comp-count">×${entry.count}</span>` : '<span class="comp-count">演示</span>'}
          </div>
          <div class="comp-card-meta">
            <div class="comp-card-name">${cat.name}</div>
            <div class="comp-card-sub">${craft ? `${craft.icon} ${craft.name}` : cat.breed} · ${cat.code}</div>
          </div>
        </button>`;
      })
      .join('');

    this.dom.compGrid.querySelectorAll('.comp-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = this.gacha.byId.get(btn.dataset.legacyId);
        if (cat) this.openInspector(cat);
      });
    });
  }

  _renderHistoryView() {
    const stats = this.serverCollection.stats;
    const total = stats.totalPulls || 0;
    const pct = (n) => (total > 0 ? ((n / total) * 100).toFixed(1) + '%' : '0.0%');
    const pityStatHtml = this.serverPity
      ? `<div class="stat-box rarity-text-ur"><div class="stat-val">${this.serverPity.urCounter} / ${this.serverPity.limit}</div><div class="stat-lbl">UR 保底进度</div></div>`
      : '';

    this.dom.compStatsSummary.innerHTML = `
      <div class="stat-box"><div class="stat-val">${total}</div><div class="stat-lbl">正式召唤张数</div></div>
      <div class="stat-box"><div class="stat-val">${stats.totalPacks}</div><div class="stat-lbl">累计拆包数</div></div>
      <div class="stat-box"><div class="stat-val">${this.serverConfig.wallet?.tickets ?? 0}</div><div class="stat-lbl">剩余抽卡券</div></div>
      ${pityStatHtml}
      <div class="stat-box rarity-text-ur"><div class="stat-val">${stats.byRarity.UR} <small>(${pct(stats.byRarity.UR)})</small></div><div class="stat-lbl">UR (5★)</div></div>
      <div class="stat-box rarity-text-ssr"><div class="stat-val">${stats.byRarity.SSR} <small>(${pct(stats.byRarity.SSR)})</small></div><div class="stat-lbl">SSR (4★)</div></div>
      <div class="stat-box rarity-text-sr"><div class="stat-val">${stats.byRarity.SR} <small>(${pct(stats.byRarity.SR)})</small></div><div class="stat-lbl">SR (3★)</div></div>
      <div class="stat-box rarity-text-r"><div class="stat-val">${stats.byRarity.R} <small>(${pct(stats.byRarity.R)})</small></div><div class="stat-lbl">R (1-2★)</div></div>
    `;

    const hist = this.serverCollection.history || [];
    if (hist.length === 0) {
      this.dom.compHistoryList.innerHTML = '<div class="empty-history">暂无正式服务端召唤记录（演出预览不计入正式记录）。</div>';
      return;
    }

    const cardMap = new Map(this.serverCollection.cards.map((c) => [c.id, c]));
    this.dom.compHistoryList.innerHTML = hist
      .map((item) => {
        const dt = new Date(item.timestamp);
        const ts = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
        const pills = item.cards
          .map((c) => {
            const craft = getCraftVariantMeta(c.variantId || c.appearance?.variantId || null);
            const craftIcon = craft ? `${craft.icon} ` : '';
            return `<span class="hist-pill rarity-${c.rarity.toLowerCase()}" data-card-id="${escapeHtml(c.id)}"><b>${escapeHtml(c.rarity)}</b> ${craftIcon}${escapeHtml(c.name)}</span>`;
          })
          .join('');
        return `
        <div class="hist-row">
          <div class="hist-meta">
            <span class="hist-mode">${item.mode === 'single' ? '单抽' : '六连抽'} · ${item.sourceMode === 'mock' ? 'MOCK' : '工坊'}</span>
            <span class="hist-time">${ts}</span>
          </div>
          <div class="hist-pills">${pills}</div>
        </div>`;
      })
      .join('');

    this.dom.compHistoryList.querySelectorAll('.hist-pill').forEach((el) => {
      el.addEventListener('click', () => {
        const c = cardMap.get(el.dataset.cardId);
        if (c) this.openInspector(c);
      });
    });
  }

  _populateResultTray() {
    if (!this.currentDraw) return;
    this.dom.resultTray.innerHTML = this.currentDraw.cards
      .map((cat, idx) => {
        const bg = this.compositionFactory.bgById.get(cat.appearance?.backgroundId);
        const isFullArt = cat.artStyle === 'full_art' || cat.hasAlpha === false;
        const bgStyle = isFullArt
          ? 'object-fit:cover;padding:0;'
          : (bg ? `background-image:url('${bg.image}');background-size:cover;` : '');
        const craft = getCraftVariantMeta(cat.variantId || cat.appearance?.variantId || null);
        const safeName = escapeHtml(cat.name);
        return `
        <button class="tray-card rarity-border-${cat.rarity.toLowerCase()} ${idx === this.currentDraw.cards.length - 1 ? 'hero-pill' : ''} ${craft ? 'has-craft' : ''}" data-idx="${idx}" style="--tray-i:${idx}">
          <img src="${escapeHtml(cat.thumbnail || cat.image)}" alt="${safeName}" style="${bgStyle}" />
          ${craft ? `<span class="tray-craft-dot craft-${craft.id}">${craft.icon}${craft.shortName}</span>` : ''}
          <div class="tray-card-info">
            <span class="tray-rarity rarity-${cat.rarity.toLowerCase()}">${escapeHtml(cat.rarity)}</span>
            <span class="tray-name">${safeName}</span>
          </div>
        </button>`;
      })
      .join('');

    this.dom.resultTray.querySelectorAll('.tray-card').forEach((btn) => {
      const idx = Number(btn.dataset.idx);
      btn.addEventListener('click', () => {
        const cat = this.currentDraw.cards[idx];
        if (cat) this.openInspector(cat);
      });
      // Bidirectional hover sync: hovering a tray card elevates the corresponding 3D card on stage!
      btn.addEventListener('pointerenter', () => {
        if (this.mode === 'showcase') {
          this.hoveredCardIdx = idx;
          this._syncTrayHoverHighlight(idx);
        }
      });
      btn.addEventListener('pointerleave', () => {
        if (this.mode === 'showcase' && this.hoveredCardIdx === idx) {
          this.hoveredCardIdx = -1;
          this._syncTrayHoverHighlight(-1);
        }
      });
    });
  }

  _syncTrayHoverHighlight(activeIdx) {
    if (!this.dom.resultTray) return;
    this.dom.resultTray.querySelectorAll('.tray-card').forEach((el) => {
      el.classList.toggle('tray-active', Number(el.dataset.idx) === activeIdx);
    });
  }

  _syncCinematicOverlays() {
    const ui = this.timeline.uiState;
    if (ui.introTitleOpacity > 0.01) {
      this.dom.introCaption.classList.remove('hidden');
      this.dom.introCaption.style.opacity = ui.introTitleOpacity.toFixed(3);
    } else {
      this.dom.introCaption.classList.add('hidden');
    }

    if (ui.revealToast) {
      this.dom.revealToast.classList.remove('hidden');
      this.dom.revealToastRarity.textContent = ui.revealToast.rarity;
      this.dom.revealToastRarity.className = `toast-rarity rarity-${ui.revealToast.rarity.toLowerCase()}`;
      this.dom.revealToastName.textContent = ui.revealToast.name;
      this.dom.revealToastSub.textContent = `${ui.revealToast.title} · ${ui.revealToast.breed}`;
    } else {
      this.dom.revealToast.classList.add('hidden');
    }

    if (ui.mythicBanner && ui.mythicBanner.opacity > 0.01) {
      const b = ui.mythicBanner;
      this.dom.mythicBanner.classList.remove('hidden');
      this.dom.mythicBanner.className = `mythic-banner banner-${b.rarity.toLowerCase()}`;
      this.dom.mythicBanner.style.opacity = b.opacity.toFixed(3);
      this.dom.mythicBanner.style.transform = `translate(-50%, ${(1 - b.progress) * 12}px)`;
      this.dom.bannerSuper.textContent = b.superLabel;
      this.dom.bannerMain.textContent = b.mainLabel;
      this.dom.bannerSub.textContent = b.breedLabel;
    } else {
      this.dom.mythicBanner.classList.add('hidden');
    }

    if (ui.showActions && ui.actionsOpacity > 0.01) {
      this.dom.resultControls.classList.remove('hidden');
      this.dom.resultControls.style.opacity = ui.actionsOpacity.toFixed(3);
      if (!this.dom.resultTray.children.length) this._populateResultTray();
      if (!IS_RENDER_MODE) this.dom.btnSkip.classList.add('hidden');
    } else {
      this.dom.resultControls.classList.add('hidden');
    }
  }

  setQuality(level) {
    const prevShadows = this.renderer?.shadowMap?.enabled;
    const preset = this.effectController.setQuality(level);
    this._saveQualityPref(preset.id);
    this.effectController.applyToRenderer(this.renderer, this.bloomPass, IS_RENDER_MODE);
    if (this.composer && this.renderer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
    }
    if (Array.isArray(this.packs)) {
      for (const pk of this.packs) pk.setActiveShellCount(preset.packShells);
    }
    if (this.renderer && prevShadows !== this.renderer.shadowMap.enabled) {
      this.timeline?.recompileShaders(this.renderer, this.composer);
    }
    this._syncQualityUI();
    this._showToast(`已切换至 ${preset.label}`);
  }

  _syncQualityUI() {
    if (this.dom.qualitySelect) {
      this.dom.qualitySelect.value = this.effectController.quality;
    }
  }

  // --- EVENTS ---

  _bindUIEvents() {
    window.addEventListener('resize', () => this._onResize());
    if (this.dom.canvas && this.pack) this._bindCanvasPointerEvents();

    this.dom.modeSingle.addEventListener('click', () => {
      this.audio.unlock();
      this.pullMode = 'single';
      this.storage.setPullMode('single');
      this._syncPullModeButtons();
    });
    this.dom.modeSix.addEventListener('click', () => {
      this.audio.unlock();
      this.pullMode = 'six';
      this.storage.setPullMode('six');
      this._syncPullModeButtons();
    });

    this.dom.btnSummon.addEventListener('click', () => this.startSummon({ isPreview: false }));
    this.dom.btnSkip.addEventListener('click', () => this.skipAnimation());

    this.dom.btnErrorRetry.addEventListener('click', () => this.startSummon({ isPreview: false }));
    this.dom.btnErrorPreview.addEventListener('click', () => {
      this._hideDrawError();
      this.startSummon({ isPreview: true, previewRarity: 'UR' });
    });
    this.dom.btnErrorClose.addEventListener('click', () => this._hideDrawError());

    this.dom.btnAgain.addEventListener('click', () => {
      const wasPreview = this.currentDraw?.isPreview;
      const prevRarity = this.currentDraw?.previewRarity || 'UR';
      const prevCraft = Boolean(this.currentDraw?.previewCraftShowcase);
      const prevFakeout = Boolean(this.currentDraw?.previewFakeout);
      this.startSummon({
        isPreview: Boolean(wasPreview),
        previewRarity: prevRarity,
        previewCraftShowcase: prevCraft,
        previewFakeout: prevFakeout,
      });
    });
    this.dom.btnToCompendium.addEventListener('click', () => this.openCompendium());
    this.dom.btnShare.addEventListener('click', () => {
      if (!this.currentDraw) return;
      const hero = this.currentDraw.cards[this.currentDraw.cards.length - 1];
      this.exportCardStaticPng(hero);
    });

    this.dom.btnCompendium.addEventListener('click', () => this.openCompendium());
    this.dom.btnPreviewMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dom.previewDropdown.classList.toggle('hidden');
    });
    document.addEventListener('click', () => this._closePreviewDropdown());
    this.dom.btnPreviewFakeout?.addEventListener('click', () =>
      this.startSummon({ isPreview: true, previewRarity: 'UR', previewFakeout: true })
    );
    this.dom.btnPreviewCraft?.addEventListener('click', () =>
      this.startSummon({ isPreview: true, previewRarity: 'UR', previewCraftShowcase: true })
    );
    this.dom.btnPreviewSSR.addEventListener('click', () => this.startSummon({ isPreview: true, previewRarity: 'SSR' }));
    this.dom.btnPreviewUR.addEventListener('click', () => this.startSummon({ isPreview: true, previewRarity: 'UR' }));

    this.dom.qualitySelect?.addEventListener('change', (e) => this.setQuality(e.target.value));

    this.dom.btnSound.addEventListener('click', () => {
      const next = !this.audio.enabled;
      this.audio.setEnabled(next);
      this.storage.setSoundEnabled(next);
      this._syncSoundIcon();
      if (next) {
        this.audio.unlock();
        this.audio.playMetallicResonance(0.28, null, 780);
      }
    });

    // Inspector modal controls
    this.dom.inspectorClose.addEventListener('click', () => this.closeInspector());
    this.dom.inspectorModal.addEventListener('click', (e) => {
      if (e.target === this.dom.inspectorModal) this.closeInspector();
    });
    this.dom.inspectorFlipBtn.addEventListener('click', () => this.inspector?.flip());
    this.dom.inspectorAutoBtn.addEventListener('click', () => {
      const on = this.inspector?.toggleAutoRotate();
      this.dom.inspectorAutoBtn.classList.toggle('active', Boolean(on));
    });
    this.dom.inspectorGyroBtn.addEventListener('click', async () => {
      const on = await this.inspector?.toggleGyro();
      this.dom.inspectorGyroBtn.classList.toggle('active', Boolean(on));
    });
    this.dom.inspectorResetBtn.addEventListener('click', () => this.inspector?.resetView());
    this.dom.inspectorMeowBtn.addEventListener('click', () => this._triggerInspectorMeow());
    this.dom.inspectorExportBtn.addEventListener('click', () => this.exportInspectorHighResPng());

    // Compendium tabs & filters
    this.dom.compClose.addEventListener('click', () => this.closeCompendium());
    this.dom.compModal.addEventListener('click', (e) => {
      if (e.target === this.dom.compModal) this.closeCompendium();
    });
    this.dom.compTabCollector.addEventListener('click', () => { this.compTab = 'collector'; this._renderCompendium(); });
    this.dom.compTabLegacy.addEventListener('click', () => { this.compTab = 'legacy'; this._renderCompendium(); });
    this.dom.compTabHistory.addEventListener('click', () => { this.compTab = 'history'; this._renderCompendium(); });
    this.dom.btnCopyRecovery?.addEventListener('click', () => this._handleCopyRecoveryCode());
    this.dom.btnToggleRestore?.addEventListener('click', () => {
      const hidden = this.dom.profileRestoreRow?.classList.toggle('hidden');
      if (!hidden) {
        setTimeout(() => this.dom.profileRestoreInput?.focus(), 30);
      }
    });
    this.dom.btnCancelRestore?.addEventListener('click', () => {
      this.dom.profileRestoreRow?.classList.add('hidden');
      if (this.dom.profileRestoreInput) this.dom.profileRestoreInput.value = '';
    });
    this.dom.btnConfirmRestore?.addEventListener('click', () => this._handleRestoreProfile());
    this.dom.profileRestoreInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._handleRestoreProfile();
      }
    });
    this.dom.compRarityBar.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filterRarity = btn.dataset.rarity;
        this.dom.compRarityBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        this._renderCompendium();
      });
    });
    this.dom.compCraftSelect?.addEventListener('change', (e) => { this.filterCraft = e.target.value; this._renderCompendium(); });
    this.dom.compBreedSelect.addEventListener('change', (e) => { this.filterBreed = e.target.value; this._renderCompendium(); });
    this.dom.compSortSelect.addEventListener('change', (e) => { this.sortBy = e.target.value; this._renderCompendium(); });
    this._bindCompendiumTilt();

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!this.dom.inspectorModal.classList.contains('hidden')) this.closeInspector();
        else if (!this.dom.compModal.classList.contains('hidden')) this.closeCompendium();
        return;
      }
      const modalOpen = !this.dom.inspectorModal.classList.contains('hidden') || !this.dom.compModal.classList.contains('hidden');
      if (modalOpen) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (e.code === 'Space' || e.key === 'Enter') {
        if (this.mode === 'idle' && !this.isDrawingBusy) {
          e.preventDefault();
          this.startSummon({ isPreview: false });
        } else if (e.code === 'Space' && (this.mode === 'playing' || this.mode === 'preparing')) {
          e.preventDefault();
          this.skipAnimation();
        }
      }
    });
  }

  _bindCanvasPointerEvents() {
    const canvas = this.dom.canvas;
    const updatePointer = (e) => {
      const rect = canvas.getBoundingClientRect();
      this.mouseNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.mouseNdc.y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    };

    canvas.addEventListener('pointermove', (e) => {
      updatePointer(e);
      if (this.isDraggingTear && this.mode === 'idle' && !this.isDrawingBusy) {
        const rect = canvas.getBoundingClientRect();
        const dx = this.tearStartX - e.clientX;
        const absDx = Math.abs(e.clientX - this.tearStartX);
        const dragSpan = Math.min(rect.width * 0.28, 240);
        const rawProgress = clamp((dx > 12 ? dx : absDx * 0.85) / dragSpan, 0, 1);
        if (rawProgress > this.manualTearP + 0.015) this.audio.playFoilScrub(rawProgress);
        this.manualTearP = Math.max(this.manualTearP, rawProgress);

        if (this.manualTearP >= 0.46) {
          this.isDraggingTear = false;
          const handoffT =
            this.pullMode === 'six'
              ? lerp(1.12, 1.76, this.manualTearP)
              : lerp(1.20, 1.92, this.manualTearP);
          this.manualTearP = 0;
          this.startSummon({ isPreview: false, startAtT: handoffT });
        }
      } else if (this.mode === 'showcase' && this.timeline?.cards?.length) {
        // Defer hover raycasting to at most once per animation frame inside `_animate()`
        this._hoverRayDirty = true;
      }
    });

    canvas.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      updatePointer(e);

      if (this.mode === 'idle' && !this.isDrawingBusy) {
        this.raycaster.setFromCamera(this.mouseNdc, this.camera);
        const hits = this.raycaster.intersectObject(this.packsGroup || this.pack.group, true);
        if (hits.length > 0) {
          // Find which pack was touched and check its local upper tear zone
          let hitPack = this.pack;
          for (const pk of this.packs || [this.pack]) {
            let cur = hits[0].object;
            while (cur) {
              if (cur === pk.group) { hitPack = pk; break; }
              cur = cur.parent;
            }
          }
          const localPt = hitPack.group.worldToLocal(hits[0].point.clone());
          if (localPt.y > 0.8) {
            this.isDraggingTear = true;
            this.tearStartX = e.clientX;
            this.manualTearP = 0.04;
            this.audio.playFoilScrub(0.05);
            canvas.setPointerCapture?.(e.pointerId);
          }
        }
      } else if (this.mode === 'showcase') {
        this.raycaster.setFromCamera(this.mouseNdc, this.camera);
        const hits = this.raycaster.intersectObject(this.timeline.cardsGroup, true);
        for (const h of hits) {
          const ref = h.object.userData?.cardRef;
          if (ref && ref.cat) {
            this.openInspector(ref.cat);
            break;
          }
        }
      }
    });

    const releaseTear = () => {
      if (this.isDraggingTear) {
        this.isDraggingTear = false;
        this.manualTearP = 0;
        for (const pk of this.packs || [this.pack]) pk?.setTearState(0, 0, 0);
      }
    };
    canvas.addEventListener('pointerup', releaseTear);
    canvas.addEventListener('pointercancel', releaseTear);
  }

  _bindCompendiumTilt() {
    const grid = this.dom.compGrid;
    if (!grid || !window.matchMedia?.('(hover: hover)').matches) return;
    let activeCard = null;
    let rafId = 0;
    let lastEvent = null;

    const resetCard = (card) => {
      if (!card) return;
      card.classList.remove('tilting');
      card.style.transform = '';
      card.style.setProperty('--sheen-op', '0');
    };

    const applyTilt = () => {
      rafId = 0;
      if (!lastEvent) return;
      const card = lastEvent.target?.closest?.('.comp-card');
      if (card !== activeCard) {
        resetCard(activeCard);
        activeCard = card;
      }
      if (!card) return;
      const rect = card.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const px = clamp((lastEvent.clientX - rect.left) / rect.width, 0, 1);
      const py = clamp((lastEvent.clientY - rect.top) / rect.height, 0, 1);
      const rotY = (px - 0.5) * 14;
      const rotX = (0.5 - py) * 12;
      card.classList.add('tilting');
      card.style.transform = `perspective(720px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) translateY(-5px) scale(1.025)`;
      card.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
      card.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
      card.style.setProperty('--sheen-op', '1');
    };

    grid.addEventListener('pointermove', (e) => {
      lastEvent = e;
      if (!rafId) rafId = requestAnimationFrame(applyTilt);
    });
    grid.addEventListener('pointerleave', () => {
      lastEvent = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      resetCard(activeCard);
      activeCard = null;
    });
  }

  _triggerInspectorMeow() {
    this.audio.playRandomMeow();
    if (this.inspectorCat) {
      this._showInspectorToast(`「喵~」 ${this.inspectorCat.name} 回应了你`);
    }
  }

  _triggerInspectorPet() {
    this.audio.unlock();
    if (this._petToastCursor % 2 === 0) {
      this.audio.playRandomMeow();
    } else {
      this.audio.playGentlePurr(1.5);
    }
    if (this.inspectorCat) {
      const name = this.inspectorCat.name;
      const lines = [
        `「呼噜呼噜~」 ${name} 开心得蹭了蹭你的手心 ♥`,
        `「喵呜~」 ${name} 竖起毛绒尾巴向你撒娇 ✨`,
        `「贴贴~」 ${name} 享受地眯起了眼睛 ♥`,
        `「咪呀~」 ${name} 轻轻踩了踩奶 🐾`,
      ];
      const msg = lines[this._petToastCursor++ % lines.length];
      this._showInspectorToast(msg);
    }
  }

  _showInspectorToast(msg) {
    this.dom.inspectorToast.textContent = msg;
    this.dom.inspectorToast.classList.add('show');
    clearTimeout(this._inspToastTimer);
    this._inspToastTimer = setTimeout(() => this.dom.inspectorToast.classList.remove('show'), 1800);
  }

  _closePreviewDropdown() {
    this.dom.previewDropdown?.classList.add('hidden');
  }

  _updateHudCounters() {
    const count = this.serverCollection.cards?.length || 0;
    this.dom.collectionBadge.textContent = `${count}只`;
    if (this.dom.ticketBadge) {
      const nextTickets = Number(this.serverConfig.wallet?.tickets ?? 0);
      if (this._displayedTickets === null || IS_RENDER_MODE) {
        this._displayedTickets = nextTickets;
        this.dom.ticketBadge.textContent = `${nextTickets}`;
      } else if (this._displayedTickets !== nextTickets) {
        this._animateTicketBadge(this._displayedTickets, nextTickets);
        this._displayedTickets = nextTickets;
      }
    }
    if (this.dom.sourceStatusBadge) {
      const m = this.serverConfig.sourceMode;
      this.dom.sourceStatusBadge.textContent =
        m === 'real' ? '工坊在线' : m === 'mock' ? 'MOCK 模式' : '待配令牌';
      this.dom.sourceStatusBadge.className = `status-pill status-${m}`;
    }
  }

  _animateTicketBadge(fromVal, toVal) {
    if (!this.dom.ticketBadge) return;
    if (this._ticketRollRaf) cancelAnimationFrame(this._ticketRollRaf);
    const pill = this.dom.ticketBadge.closest('.ticket-pill');
    if (pill) {
      pill.classList.remove('ticket-pop');
      void pill.offsetWidth;
      pill.classList.add('ticket-pop');
      setTimeout(() => pill.classList.remove('ticket-pop'), 240);
    }
    const startMs = performance.now();
    const dur = 360;
    const step = (now) => {
      const p = clamp((now - startMs) / dur, 0, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      const cur = Math.round(lerp(fromVal, toVal, eased));
      this.dom.ticketBadge.textContent = `${cur}`;
      if (p < 1) {
        this._ticketRollRaf = requestAnimationFrame(step);
      } else {
        this._ticketRollRaf = 0;
      }
    };
    this._ticketRollRaf = requestAnimationFrame(step);
  }

  _syncSoundIcon() {
    const on = this.audio.enabled;
    this.dom.btnSound.setAttribute('aria-pressed', String(on));
    this.dom.btnSound.innerHTML = on
      ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg><span>音效</span>`
      : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg><span>静音</span>`;
  }

  _syncPullModeButtons() {
    this.dom.modeSingle.classList.toggle('active', this.pullMode === 'single');
    this.dom.modeSix.classList.toggle('active', this.pullMode === 'six');
    const sub = this.dom.btnSummon.querySelector('.cta-sub');
    if (sub) {
      sub.textContent = this.pullMode === 'single' ? '消耗 1 券 · 拆开 1 个毛绒猫爪卡包' : '消耗 6 券 · 连锁拆开 6 个毛绒猫爪卡包';
    }
    this.dom.tearHint?.querySelector('span:last-child') && (
      this.dom.tearHint.querySelector('span:last-child').textContent = this.pullMode === 'single'
        ? '沿毛绒卡包顶部向左滑动撕开 · 或点击下方拆袋'
        : '滑动任意毛绒卡包顶部撕开 · 6 个毛绒卡包连锁齐拆'
    );
    this._updatePityUI();
  }

  _showToast(msg) {
    this.dom.toast.textContent = msg;
    this.dom.toast.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.dom.toast.classList.remove('show'), 2600);
  }

  _updateShowcaseHover() {
    if (!this.timeline?.cards?.length || !this.dom.canvas) return;
    this.raycaster.setFromCamera(this.mouseNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.timeline.cardsGroup, true);
    let foundIdx = -1;
    for (const h of hits) {
      const ref = h.object.userData?.cardRef;
      if (ref) {
        foundIdx = this.timeline.cards.indexOf(ref);
        if (foundIdx >= 0) break;
      }
    }
    this.hoveredCardIdx = foundIdx;
    this.dom.canvas.style.cursor = foundIdx >= 0 ? 'pointer' : 'grab';
    this._syncTrayHoverHighlight(foundIdx);
  }

  _animate() {
    requestAnimationFrame(() => this._animate());

    const now = performance.now();
    const dt = Math.min((now - this.lastFrameMs) / 1000, 0.05);
    this.lastFrameMs = now;

    this.smoothMouse.x = lerp(this.smoothMouse.x, this.mouseNdc.x, Math.min(1, dt * 6));
    this.smoothMouse.y = lerp(this.smoothMouse.y, this.mouseNdc.y, Math.min(1, dt * 6));

    if (this.mode === 'idle') {
      this.idleClock += dt;
      const targetSix = this.pullMode === 'six' ? 1 : 0;
      this.idleSixBlend = lerp(this.idleSixBlend, targetSix, Math.min(1, dt * 7.5));
      if (Math.abs(this.idleSixBlend - targetSix) < 0.002) this.idleSixBlend = targetSix;
      this.timeline.stepEnvironmentDecay(dt);
      this.timeline.evaluateIdle(this.idleClock, this.smoothMouse.x, this.smoothMouse.y, this.manualTearP, this.idleSixBlend);
      this.composer.render();
    } else if (this.mode === 'preparing') {
      this.timeline.stepTransition(dt);
      this.timeline.stepEnvironmentDecay(dt);
      const capT = this.timelineT >= 1.2 ? 1.85 : 1.18;
      if (this.timelineT < capT) {
        this.timelineT = Math.min(this.timelineT + dt, capT);
        this.timeline.evaluateIntro(this.timelineT, { hold: false, holdClock: 0, isSix: this.preparingIsSix });
      } else {
        this.preparingHoldClock += dt;
        this.timeline.evaluateIntro(this.timelineT, { hold: true, holdClock: this.preparingHoldClock, isSix: this.preparingIsSix });
      }
      this._syncCinematicOverlays();
      this.composer.render();
    } else if (this.mode === 'playing') {
      this.timeline.stepTransition(dt);
      this.timeline.stepEnvironmentDecay(dt);
      const prevT = this.timelineT;
      const dur = this.timeline.getDuration();
      this.timelineT = Math.min(this.timelineT + dt, dur);
      const prevCanon = this.timeline._toCanonicalTime(prevT);
      const currCanon = this.timeline._toCanonicalTime(this.timelineT);
      this.audio.syncTimeline(prevCanon, currCanon, this.currentDraw);

      if (this.timelineT >= dur) {
        this.mode = 'showcase';
        this.liveShowcaseClock = TIMELINE_DURATION;
        this._hoverRayDirty = true;
        this._populateResultTray();
      }

      this.timeline.evaluateAt(this.timelineT, {
        dustOffset: this.timeline.dustTimeOffset,
      });
      this._syncCinematicOverlays();
      this.composer.render();
    } else if (this.mode === 'showcase') {
      this.liveShowcaseClock += dt;
      if (this._hoverRayDirty && this.timeline?.cards?.length) {
        this._hoverRayDirty = false;
        this._updateShowcaseHover();
      }
      this.timeline.evaluateAt(this.timeline.getDuration(), {
        liveTime: this.liveShowcaseClock,
        celebrateAge: this.liveShowcaseClock + this.celebrateOffset - 8.62,
        hoveredCardIdx: this.hoveredCardIdx,
        mouseX: this.smoothMouse.x,
        mouseY: this.smoothMouse.y,
        dustOffset: this.timeline.dustTimeOffset + (this.liveShowcaseClock - TIMELINE_DURATION),
      });
      this._syncCinematicOverlays();
      this.composer.render();
    }

    if (this.inspector?.active) {
      this.inspector.update(dt);
    }
  }
}

new MeowverseV2App();
