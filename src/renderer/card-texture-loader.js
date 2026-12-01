/**
 * CardTextureLoader — Shared GPU Texture & GLB Model Cache + Frame/Text Canvas Generator.
 *
 * Optimizations (Section 12):
 * - Loads `assets/card-models/card.glb` ONCE and shares immutable geometries across all cards.
 * - Caches all 9 background textures + Layer B Gaussian ambient blurred counterparts.
 * - Caches all 9 self-authored dynamic effect textures and unified card back texture.
 * - Loads transparent cat subject textures on demand with retry and clean disposal for inspector exit.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createCardBackTextures } from '../textures.js';
import { clamp } from '../prng.js';
import { getCraftVariantMeta } from './card-composition-factory.js';

export const LAYER_W = 1024;
export const LAYER_H = 1430; // Exact 6.3 : 8.8 ratio (matches card physical proportions)

function drawRoundRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawFourStar(ctx, cx, cy, ro, ri, col) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = col;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? ro : ri;
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export class CardTextureLoader {
  constructor() {
    this.gltfLoader = new GLTFLoader();
    this.cardModelTemplate = null;
    this.cardModelPromise = null;

    this.bgCache = new Map();        // bgId -> { sharpTex, blurTex, img }
    this.fxCache = new Map();        // effectId -> Texture
    this.frameCache = new Map();     // frameKey -> Texture
    this.subjectCache = new Map();   // cacheKey -> { tex, shadowTex, img, canvas, refCount, lastUsed, isPreview }
    this.subjectPending = new Map(); // cacheKey -> Promise<entry|null>
    this.maxSubjectCache = 36;       // LRU ceiling so recently drawn/inspected HD cats stay instant
    this._prefetchPaused = false;
    this._prefetchQueue = [];
    this._prefetchRunning = false;
    this._renderer = null;
    this._uploadedTexVersion = new WeakMap();
    this.cardBackTex = null;
    this.cardBackReliefTex = null;
    this.cardBackNormalTex = null;
    this.forgedMetalTex = null;
    this.emptyTex = null;
    this.tableShadowTex = null;
    this.auraTex = null;
    this.surfaceParticleAtlas = null;
    this.petParticleAtlas = null;
  }

  getEmptyTexture() {
    if (!this.emptyTex) {
      this.emptyTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
      this.emptyTex.colorSpace = THREE.NoColorSpace;
      this.emptyTex.needsUpdate = true;
    }
    return this.emptyTex;
  }

  getCardBackTextures() {
    if (!this.cardBackTex || !this.cardBackReliefTex || !this.cardBackNormalTex || !this.forgedMetalTex) {
      const { colorMap, reliefMap, backNormalMap, forgedMetalMap } = createCardBackTextures();
      colorMap.colorSpace = THREE.NoColorSpace;
      colorMap.needsUpdate = true;
      reliefMap.colorSpace = THREE.NoColorSpace;
      reliefMap.needsUpdate = true;
      this.cardBackTex = colorMap;
      this.cardBackReliefTex = reliefMap;
      this.cardBackNormalTex = backNormalMap;
      this.forgedMetalTex = forgedMetalMap;
    }
    return {
      backTex: this.cardBackTex,
      backReliefTex: this.cardBackReliefTex,
      backNormalTex: this.cardBackNormalTex,
      forgedMetalTex: this.forgedMetalTex,
    };
  }

  getCardBackTexture() {
    return this.getCardBackTextures().backTex;
  }

  getUtilityTextures() {
    if (!this.tableShadowTex) {
      const sc = document.createElement('canvas');
      sc.width = 256;
      sc.height = 256;
      const sctx = sc.getContext('2d');
      const g = sctx.createRadialGradient(128, 128, 16, 128, 128, 122);
      g.addColorStop(0, 'rgba(156, 92, 126, 0.42)');
      g.addColorStop(0.55, 'rgba(182, 118, 152, 0.18)');
      g.addColorStop(1, 'rgba(210, 150, 180, 0)');
      sctx.fillStyle = g;
      sctx.fillRect(0, 0, 256, 256);
      this.tableShadowTex = new THREE.CanvasTexture(sc);
    }
    if (!this.auraTex) {
      const ac = document.createElement('canvas');
      ac.width = 256;
      ac.height = 256;
      const actx = ac.getContext('2d');
      const ag = actx.createRadialGradient(128, 128, 52, 128, 128, 124);
      ag.addColorStop(0, 'rgba(255,255,255,0)');
      ag.addColorStop(0.55, 'rgba(255,255,255,0.68)');
      ag.addColorStop(0.75, 'rgba(255,255,255,0.26)');
      ag.addColorStop(1, 'rgba(255,255,255,0)');
      actx.fillStyle = ag;
      actx.fillRect(0, 0, 256, 256);
      actx.strokeStyle = 'rgba(255,255,255,0.85)';
      actx.lineWidth = 3;
      actx.beginPath();
      actx.arc(128, 128, 92, 0, Math.PI * 2);
      actx.stroke();
      this.auraTex = new THREE.CanvasTexture(ac);
    }
    return { tableShadowTex: this.tableShadowTex, auraTex: this.auraTex };
  }

  /**
   * 512×512 2×2 High-DPI Procedural Sprite Atlas for 3D Card-Face Floating/Bouncing Animations:
   * - Cell 0 (top-left):     6-branch crystal snowflake (❄️)
   * - Cell 1 (top-right):    sparkling 4-point star charm (✨)
   * - Cell 2 (bottom-left):  cute 5-petal blossom flower (🌸)
   * - Cell 3 (bottom-right): soft fluttering sakura petal / glowing gem orb
   */
  getSurfaceParticleAtlas() {
    if (this.surfaceParticleAtlas) return this.surfaceParticleAtlas;

    const S = 512;
    const Q = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');

    // --- Cell 0 (0, 0): Detailed 6-branch Crystal Snowflake ---
    {
      const cx = Q * 0.5;
      const cy = Q * 0.5;
      ctx.save();
      ctx.translate(cx, cy);
      // Soft icy glow halo
      const halo = ctx.createRadialGradient(0, 0, 10, 0, 0, 114);
      halo.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
      halo.addColorStop(0.45, 'rgba(220, 244, 255, 0.32)');
      halo.addColorStop(1, 'rgba(220, 244, 255, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, 114, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(180, 232, 255, 0.9)';
      ctx.shadowBlur = 10;
      for (let i = 0; i < 6; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 3);
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -96);
        ctx.stroke();

        // Twin crystalline chevron twigs
        ctx.lineWidth = 7.5;
        for (const [ry, len] of [[-44, 28], [-72, 22]]) {
          ctx.beginPath();
          ctx.moveTo(-len, ry - len * 0.62);
          ctx.lineTo(0, ry);
          ctx.lineTo(len, ry - len * 0.62);
          ctx.stroke();
        }
        // Tip diamond dot
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(0, -98, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      // Hexagonal crystal core
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        const px = Math.cos(a) * 20;
        const py = Math.sin(a) * 20;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // --- Cell 1 (Q, 0): Plump Sparkling 4-Point Star + Cute Starburst Core ---
    {
      const cx = Q + Q * 0.5;
      const cy = Q * 0.5;
      ctx.save();
      ctx.translate(cx, cy);
      const halo = ctx.createRadialGradient(0, 0, 8, 0, 0, 116);
      halo.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      halo.addColorStop(0.32, 'rgba(255, 246, 224, 0.62)');
      halo.addColorStop(0.68, 'rgba(255, 224, 244, 0.18)');
      halo.addColorStop(1, 'rgba(255, 224, 244, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, 116, 0, Math.PI * 2);
      ctx.fill();

      // Secondary diagonal sparkle rays
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 4;
        const r = i % 2 === 0 ? 58 : 16;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Primary crisp 4-point star
      ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const r = i % 2 === 0 ? 102 : 24;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // --- Cell 2 (0, Q): Cute 5-Petal Sakura / Blossom Flower ---
    {
      const cx = Q * 0.5;
      const cy = Q + Q * 0.5;
      ctx.save();
      ctx.translate(cx, cy);
      const halo = ctx.createRadialGradient(0, 0, 14, 0, 0, 114);
      halo.addColorStop(0, 'rgba(255, 245, 250, 0.55)');
      halo.addColorStop(0.65, 'rgba(255, 212, 232, 0.20)');
      halo.addColorStop(1, 'rgba(255, 212, 232, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, 114, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowColor = 'rgba(255, 198, 224, 0.65)';
      ctx.shadowBlur = 10;
      for (let i = 0; i < 5; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI * 2) / 5 - Math.PI * 0.5);
        const pg = ctx.createLinearGradient(0, -10, 0, -96);
        pg.addColorStop(0, '#FFE4F0');
        pg.addColorStop(0.55, '#FFF5FA');
        pg.addColorStop(1, '#FFFFFF');
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.moveTo(0, -12);
        ctx.bezierCurveTo(-40, -34, -44, -84, -10, -96);
        // Cute sakura petal cleft notch
        ctx.lineTo(0, -82);
        ctx.lineTo(10, -96);
        ctx.bezierCurveTo(44, -84, 40, -34, 0, -12);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // Golden-cream flower center & delicate stamen dots
      const coreG = ctx.createRadialGradient(0, 0, 3, 0, 0, 24);
      coreG.addColorStop(0, '#FFF8D6');
      coreG.addColorStop(0.65, '#FFD584');
      coreG.addColorStop(1, '#FFB4C8');
      ctx.fillStyle = coreG;
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFDF5';
      for (let i = 0; i < 5; i++) {
        const a = (i * Math.PI * 2) / 5;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 14, Math.sin(a) * 14, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // --- Cell 3 (Q, Q): Soft Floating Petal / Glowing Dewdrop Spark ---
    {
      const cx = Q + Q * 0.5;
      const cy = Q + Q * 0.5;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.35);
      const halo = ctx.createRadialGradient(0, 0, 10, 0, 0, 104);
      halo.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      halo.addColorStop(0.50, 'rgba(255, 240, 248, 0.45)');
      halo.addColorStop(1, 'rgba(255, 240, 248, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, 104, 0, Math.PI * 2);
      ctx.fill();

      // Cute plump single sakura petal / teardrop sparkle
      const g = ctx.createLinearGradient(0, 74, 0, -82);
      g.addColorStop(0, '#FFE8F4');
      g.addColorStop(0.5, '#FFF8FC');
      g.addColorStop(1, '#FFFFFF');
      ctx.fillStyle = g;
      ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(0, 76);
      ctx.bezierCurveTo(-56, 40, -60, -44, -12, -80);
      ctx.lineTo(0, -62);
      ctx.lineTo(12, -80);
      ctx.bezierCurveTo(60, -44, 56, 40, 0, 76);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    this.surfaceParticleAtlas = tex;
    return tex;
  }

  /**
   * Procedural 512x512 2x2 sprite atlas for 3D Inspector "Pet the Cat" floating particles:
   *  [0] Top-Left:     Plump pastel heart ♥
   *  [1] Top-Right:    4-point sparkle star ✦
   *  [2] Bottom-Left:  Cute mini cat paw 🐾
   *  [3] Bottom-Right: Glowing bokeh sparkle ✨
   */
  getPetParticleAtlas() {
    if (this.petParticleAtlas) return this.petParticleAtlas;

    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);

    // [0] Top-Left (128, 128): Plump glossy heart
    ctx.save();
    ctx.translate(128, 134);
    const hg = ctx.createRadialGradient(-20, -34, 8, 0, 0, 108);
    hg.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    hg.addColorStop(0.55, 'rgba(255, 236, 246, 0.96)');
    hg.addColorStop(1, 'rgba(255, 208, 230, 0.88)');
    ctx.fillStyle = hg;
    ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.moveTo(0, 82);
    ctx.bezierCurveTo(-110, 18, -110, -76, -48, -76);
    ctx.bezierCurveTo(-16, -76, 0, -48, 0, -32);
    ctx.bezierCurveTo(0, -48, 16, -76, 48, -76);
    ctx.bezierCurveTo(110, -76, 110, 18, 0, 82);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // [1] Top-Right (384, 128): Crisp 4-point diamond star
    ctx.save();
    ctx.translate(384, 128);
    const sg = ctx.createRadialGradient(0, 0, 6, 0, 0, 105);
    sg.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    sg.addColorStop(0.45, 'rgba(255, 248, 230, 0.85)');
    sg.addColorStop(1, 'rgba(255, 240, 210, 0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(0, 0, 102, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const r = i % 2 === 0 ? 96 : 24;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // [2] Bottom-Left (128, 384): Cute cat paw
    ctx.save();
    ctx.translate(128, 384);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.shadowColor = 'rgba(255, 236, 246, 0.8)';
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.ellipse(0, 24, 48, 38, 0, 0, Math.PI * 2);
    ctx.fill();
    for (const [tx, ty, rx, ry] of [[-56, -18, 19, 25], [-20, -48, 20, 26], [20, -48, 20, 26], [56, -18, 19, 25]]) {
      ctx.beginPath();
      ctx.ellipse(tx, ty, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // [3] Bottom-Right (384, 384): Soft glowing sparkle orb
    ctx.save();
    ctx.translate(384, 384);
    const og = ctx.createRadialGradient(0, 0, 6, 0, 0, 96);
    og.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    og.addColorStop(0.35, 'rgba(255, 245, 252, 0.82)');
    og.addColorStop(0.75, 'rgba(255, 218, 240, 0.28)');
    og.addColorStop(1, 'rgba(255, 218, 240, 0)');
    ctx.fillStyle = og;
    ctx.beginPath();
    ctx.arc(0, 0, 96, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    this.petParticleAtlas = tex;
    return tex;
  }

  /**
   * Load PrismDeck Forge's `assets/card-models/card.glb` once and cache for cloning.
   */
  async loadCardModel(url = 'assets/card-models/card.glb') {
    if (this.cardModelTemplate) return this.cardModelTemplate;
    if (!this.cardModelPromise) {
      this.cardModelPromise = this.gltfLoader
        .loadAsync(url)
        .then((gltf) => {
          this.cardModelTemplate = gltf.scene;
          return this.cardModelTemplate;
        })
        .catch((err) => {
          console.warn('[CardTextureLoader] card.glb failed, will use rounded ExtrudeGeometry fallback:', err);
          return null;
        });
    }
    return this.cardModelPromise;
  }

  loadImageSafe(url, { priority = 'auto' } = {}) {
    return new Promise((resolve) => {
      if (!url) {
        resolve(null);
        return;
      }
      const tryLoad = (src, retried) => {
        const img = new Image();
        img.decoding = 'async';
        if ('fetchPriority' in img && priority !== 'auto') {
          img.fetchPriority = priority;
        }
        img.onload = () => {
          // Decode off the main draw path so huge WebPs never stall the render loop
          if (typeof img.decode === 'function') {
            img.decode().catch(() => {}).finally(() => resolve(img));
          } else {
            resolve(img);
          }
        };
        img.onerror = () => {
          if (!retried) {
            const sep = src.includes('?') ? '&' : '?';
            tryLoad(`${src}${sep}r=${Date.now()}`, true);
          } else {
            resolve(null);
          }
        };
        img.src = src;
      };
      tryLoad(url, false);
    });
  }

  /**
   * Build low-frequency Gaussian ambient backdrop texture (Layer B from PrismDeck Forge)
   * using ultra-fast downsample-upsample (zero slow software ctx.filter stall!).
   */
  _buildBlurTexture(img) {
    const tiny = document.createElement('canvas');
    tiny.width = 40;
    tiny.height = 56;
    const tctx = tiny.getContext('2d');
    tctx.drawImage(img, -3, -4, 46, 64);

    const mid = document.createElement('canvas');
    mid.width = 256;
    mid.height = 358;
    const mctx = mid.getContext('2d');
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(tiny, 0, 0, mid.width, mid.height);

    const tex = new THREE.CanvasTexture(mid);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.MirroredRepeatWrapping;
    tex.wrapT = THREE.MirroredRepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Load & cache a background template (returns BOTH Layer A sharp texture and Layer B blurred backdrop).
   */
  async loadBackground(bgSpec) {
    if (!bgSpec) return null;
    if (this.bgCache.has(bgSpec.id)) return this.bgCache.get(bgSpec.id);

    const img = await this.loadImageSafe(bgSpec.image);
    if (!img) return null;

    const sharpTex = new THREE.Texture(img);
    sharpTex.colorSpace = THREE.NoColorSpace;
    sharpTex.wrapS = THREE.MirroredRepeatWrapping;
    sharpTex.wrapT = THREE.MirroredRepeatWrapping;
    sharpTex.anisotropy = 8;
    sharpTex.needsUpdate = true;

    const blurTex = this._buildBlurTexture(img);
    const entry = { sharpTex, blurTex, img };
    this.bgCache.set(bgSpec.id, entry);
    return entry;
  }

  /**
   * Preload all 9 fixed background templates, 9 original effect textures, card back,
   * utility textures, and rarity frames at startup so clicking summon has zero stall.
   */
  async preloadTemplates(backgroundsList, effectsMap, onProgress = null, { templates = null, rarityConfig = null } = {}) {
    const bgItems = backgroundsList || [];
    const fxEntries = Object.entries(effectsMap || {});
    const total = bgItems.length + fxEntries.length + 2;
    let done = 0;
    const tick = () => {
      done++;
      if (onProgress) onProgress(done / total, done, total);
    };

    await this.loadCardModel().finally(tick);
    await Promise.all(bgItems.map((bg) => this.loadBackground(bg).finally(tick)));
    await Promise.all(
      fxEntries.map(([id, fx]) => this.loadEffect(id, fx.image).finally(tick))
    );

    // Pre-generate procedural card back, utility textures, 3D surface particle atlas & rarity frames upfront
    this.getCardBackTextures();
    this.getUtilityTextures();
    this.getSurfaceParticleAtlas();
    if (templates?.frames && rarityConfig?.rarities) {
      for (const [rarity, rSpec] of Object.entries(rarityConfig.rarities)) {
        for (const frameId of rSpec.frames || []) {
          const frameSpec = templates.frames[frameId];
          if (frameSpec) this.getFrameTexture(frameId, frameSpec, rarity);
        }
      }
    }
    tick();
  }

  /**
   * Bind the WebGLRenderer so shared & per-card textures can be incrementally pre-uploaded
   * via `renderer.initTexture()` before first draw, preventing multi-texture GPU upload bursts.
   */
  setRenderer(renderer) {
    this._renderer = renderer || null;
  }

  /**
   * Upload a single texture to GPU memory if its current version has not been uploaded yet.
   * Safe O(1) no-op on already-resident textures.
   */
  preuploadTexture(tex, renderer = null) {
    const r = renderer || this._renderer;
    if (!r || !tex) return false;
    const ver = tex.version;
    if (this._uploadedTexVersion.get(tex) === ver) return false;
    r.initTexture(tex);
    this._uploadedTexVersion.set(tex, ver);
    return true;
  }

  /**
   * Pre-upload all cached shared templates (9 backgrounds + blur backings, 9 effects,
   * rarity frames, card back maps, utility sprites, 3D surface atlas) during startup warmup
   * so the first draw never pays a synchronous `texImage2D` spike at card reveal.
   */
  preuploadTemplates(renderer = null) {
    const r = renderer || this._renderer;
    if (!r) return;
    if (renderer) this._renderer = renderer;

    this.preuploadTexture(this.getEmptyTexture(), r);
    const back = this.getCardBackTextures();
    this.preuploadTexture(back.backTex, r);
    this.preuploadTexture(back.backReliefTex, r);
    this.preuploadTexture(back.backNormalTex, r);
    this.preuploadTexture(back.forgedMetalTex, r);

    const util = this.getUtilityTextures();
    this.preuploadTexture(util.tableShadowTex, r);
    this.preuploadTexture(util.auraTex, r);
    this.preuploadTexture(this.getSurfaceParticleAtlas(), r);

    for (const bg of this.bgCache.values()) {
      this.preuploadTexture(bg.sharpTex, r);
      this.preuploadTexture(bg.blurTex, r);
    }
    for (const fxTex of this.fxCache.values()) {
      this.preuploadTexture(fxTex, r);
    }
    for (const frameTex of this.frameCache.values()) {
      this.preuploadTexture(frameTex, r);
    }
  }

  _subjectCacheKey(url, isPreview = false, forceOpaque = false) {
    const prefix = `${isPreview ? 'preview' : 'hd'}${forceOpaque ? ':fullart' : ''}::`;
    return `${prefix}${url}`;
  }

  /**
   * Synchronous cache lookup (never triggers network).
   */
  getCachedSubject(url, { isPreview = false, forceOpaque = false } = {}) {
    if (!url) return null;
    const key = this._subjectCacheKey(url, isPreview, forceOpaque);
    const entry = this.subjectCache.get(key);
    if (entry) {
      entry.lastUsed = performance.now();
      return entry;
    }
    return null;
  }

  /**
   * Pause or resume idle background subject pre-warming so live draws/inspector loads get 100% bandwidth.
   */
  setPrefetchPaused(paused) {
    this._prefetchPaused = Boolean(paused);
    if (!this._prefetchPaused && this._prefetchQueue.length > 0 && !this._prefetchRunning) {
      this._schedulePrefetchPump();
    }
  }

  /**
   * Quietly pre-warm cat subject / thumbnail textures in staggered idle slices.
   * Pass `httpOnly: true` (or use `warmImageCache`) to warm browser HTTP cache off-thread
   * without allocating 1024x1430 2D canvases or triggering Skia/WebGL flushes during idle.
   */
  prefetchSubjects(urls = [], { batchSize = 1, isPreview = false, httpOnly = false } = {}) {
    const items = [...new Set((urls || []).filter(Boolean))]
      .map((url) => ({
        url,
        isPreview,
        httpOnly: Boolean(httpOnly),
        key: httpOnly ? `http::${url}` : this._subjectCacheKey(url, isPreview),
      }))
      .filter(({ key, httpOnly: isHttp }) => isHttp || (!this.subjectCache.has(key) && !this.subjectPending.has(key)));
    if (items.length === 0) return;

    const existingKeys = new Set(this._prefetchQueue.map((it) => it.key));
    for (const it of items) {
      if (!existingKeys.has(it.key)) {
        this._prefetchQueue.push({ ...it, batchSize: Math.max(1, batchSize) });
        existingKeys.add(it.key);
      }
    }
    if (!this._prefetchRunning && !this._prefetchPaused) {
      this._schedulePrefetchPump();
    }
  }

  /**
   * Warm browser HTTP/decode cache for HD subjects strictly off-thread with zero 2D Canvas
   * or WebGL texture upload stalls during idle animation.
   */
  warmImageCache(urls = []) {
    this.prefetchSubjects(urls, { batchSize: 1, isPreview: false, httpOnly: true });
  }

  _waitIdleSlice(minRemainingMs = 4, timeout = 700) {
    return new Promise((resolve) => {
      if (this._prefetchPaused) {
        resolve(false);
        return;
      }
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        const ask = () => {
          window.requestIdleCallback((deadline) => {
            if (this._prefetchPaused) {
              resolve(false);
              return;
            }
            if (!deadline.didTimeout && deadline.timeRemaining() < minRemainingMs) {
              ask();
              return;
            }
            resolve(true);
          }, { timeout });
        };
        ask();
      } else {
        setTimeout(() => resolve(!this._prefetchPaused), 110);
      }
    });
  }

  _schedulePrefetchPump() {
    if (this._prefetchRunning || this._prefetchPaused || this._prefetchQueue.length === 0) return;
    this._prefetchRunning = true;

    const pump = async () => {
      try {
        while (!this._prefetchPaused && this._prefetchQueue.length > 0) {
          const okStart = await this._waitIdleSlice(4, 700);
          if (!okStart || this._prefetchPaused || this._prefetchQueue.length === 0) break;

          // Process strictly 1 item per idle cycle to keep idle 3D rendering completely stutter-free
          const item = this._prefetchQueue.shift();
          if (!item) continue;
          if (!item.httpOnly && (this.subjectCache.has(item.key) || this.subjectPending.has(item.key))) continue;

          // Step 1: Download & decode off the main thread
          const img = await this.loadImageSafe(item.url, { priority: 'low' });
          if (!img) continue;
          if (this._prefetchPaused) {
            this._prefetchQueue.unshift(item);
            break;
          }

          // HTTP-only cache warming skips 2D canvas allocation & WebGL flushes entirely
          if (!item.httpOnly) {
            // Step 2: Wait for a fresh idle slice before running lightweight thumbnail canvas resampling
            const okCanvas = await this._waitIdleSlice(4, 700);
            if (!okCanvas || this._prefetchPaused) {
              this._prefetchQueue.unshift(item);
              break;
            }

            await this.loadSubject(item.url, {
              isPreview: item.isPreview,
              priority: 'low',
              retain: false,
              preloadedImg: img,
            }).catch(() => null);
          }

          // Brief breathing gap so idle prefetch never crowds back-to-back rAF frames
          await new Promise((r) => setTimeout(r, 95));
        }
      } finally {
        this._prefetchRunning = false;
        if (!this._prefetchPaused && this._prefetchQueue.length > 0) {
          setTimeout(() => this._schedulePrefetchPump(), 120);
        }
      }
    };

    pump();
  }

  _evictSubjectsIfNeeded() {
    if (this.subjectCache.size <= this.maxSubjectCache) return;
    const evictable = [];
    for (const [key, entry] of this.subjectCache.entries()) {
      if (entry.refCount <= 0) evictable.push([key, entry]);
    }
    // Evict preview thumbnails first, then oldest unused HD subjects
    evictable.sort((a, b) => {
      if (a[1].isPreview !== b[1].isPreview) return a[1].isPreview ? -1 : 1;
      return a[1].lastUsed - b[1].lastUsed;
    });
    while (this.subjectCache.size > this.maxSubjectCache && evictable.length > 0) {
      const [key, entry] = evictable.shift();
      entry.tex?.dispose();
      if (entry.shadowTex && entry.shadowTex !== this.emptyTex) entry.shadowTex.dispose();
      if (entry.blurTex && entry.blurTex !== this.emptyTex) entry.blurTex.dispose();
      this.subjectCache.delete(key);
    }
  }

  /**
   * Fast (< 0.2ms) alpha probe to distinguish transparent cat cutouts from opaque JPEGs with backgrounds.
   * Opaque photos automatically switch to Full-Art portrait-cover 3D parallax mode!
   */
  _detectImageTransparency(img, url = '') {
    // Fast-path: .jpg / .jpeg cannot carry an alpha channel
    if (/\.(jpe?g)(?:$|\?)/i.test(url || '')) return false;
    try {
      const s = 32;
      const c = document.createElement('canvas');
      c.width = s;
      c.height = s;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, s, s);
      ctx.drawImage(img, 0, 0, s, s);
      const data = ctx.getImageData(0, 0, s, s).data;

      // Check 4 corners first (cutouts almost always have transparent corners)
      const corners = [0, s - 1, (s - 1) * s, s * s - 1];
      let transparentCorners = 0;
      for (const idx of corners) {
        if (data[idx * 4 + 3] < 235) transparentCorners++;
      }
      if (transparentCorners >= 2) return true;

      // Fallback: count transparent pixels across the entire 32x32 sample
      let transCount = 0;
      const total = s * s;
      for (let i = 0; i < total; i++) {
        if (data[i * 4 + 3] < 240) transCount++;
      }
      return transCount / total >= 0.035;
    } catch {
      return true;
    }
  }

  async loadEffect(effectId, url) {
    if (this.fxCache.has(effectId)) return this.fxCache.get(effectId);
    const img = await this.loadImageSafe(url);
    if (!img) return this.getEmptyTexture();

    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.fxCache.set(effectId, tex);
    return tex;
  }

  /**
   * Load a cat subject texture on demand with in-flight deduplication and LRU caching.
   * Supports transparent cutouts AND opaque full-art photos (honoring explicit `artStyle: 'full_art'`
   * / `hasAlpha: false` metadata from Collector/Backend as well as automatic alpha detection).
   */
  async loadSubject(url, { isPreview = false, priority = 'auto', retain = true, artStyle = null, hasAlpha = null, preloadedImg = null, waitBeforeCanvas = null } = {}) {
    if (!url) return null;
    const forceOpaque = artStyle === 'full_art' || hasAlpha === false;
    const key = this._subjectCacheKey(url, isPreview, forceOpaque);

    if (this.subjectCache.has(key)) {
      const entry = this.subjectCache.get(key);
      if (retain) entry.refCount++;
      entry.lastUsed = performance.now();
      return entry;
    }

    if (this.subjectPending.has(key)) {
      const entry = await this.subjectPending.get(key);
      if (entry) {
        if (retain) entry.refCount++;
        entry.lastUsed = performance.now();
      }
      return entry;
    }

    const work = (async () => {
      const img = preloadedImg || (await this.loadImageSafe(url, { priority }));
      if (!img) return null;
      if (typeof waitBeforeCanvas === 'function') {
        const proceed = await waitBeforeCanvas();
        if (proceed === false) return null;
      }

      // Preview thumbnails upload 4x faster at 512x715 with identical aspect & UV mapping!
      const dstW = isPreview ? 512 : LAYER_W;
      const dstH = isPreview ? 715 : LAYER_H;

      const hasTransparency = forceOpaque ? false : this._detectImageTransparency(img, url);
      const isOpaquePhoto = !hasTransparency;

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      const iw = img.naturalWidth || img.width || dstW;
      const ih = img.naturalHeight || img.height || dstH;
      const imgAspect = iw / ih;
      const dstAspect = dstW / dstH;

      if (isOpaquePhoto) {
        // Full-Art Mode for opaque JPEGs with backgrounds:
        // 1. Soft ambient blurred fill behind top header & frosted bottom plaque (zero harsh edge!)
        const amb = document.createElement('canvas');
        amb.width = 48;
        amb.height = 67;
        const actx = amb.getContext('2d');
        const ambScale = Math.max(amb.width / iw, amb.height / ih);
        const aw = iw * ambScale;
        const ah = ih * ambScale;
        actx.drawImage(img, (amb.width - aw) * 0.5, (amb.height - ah) * 0.42, aw, ah);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(amb, 0, 0, dstW, dstH);

        // 2. Smart portrait-window-centered full-bleed cover fill (fills entire rounded window edge-to-edge
        //    without over-zooming landscape/square cat photos!)
        const minCoverH = dstH * 0.78;
        const coverScale = Math.max(dstW / iw, minCoverH / ih);
        const cw = iw * coverScale;
        const ch = ih * coverScale;
        const cx = (dstW - cw) * 0.5;
        // Anchor comfortably centered on portrait window (y ≈ 0.435 of card height), clamped to top
        const desiredCy = dstH * 0.44 - ch * 0.5;
        const cy = ch >= dstH ? clamp(desiredCy, dstH - ch, 0) : Math.min(dstH * 0.04, desiredCy);
        ctx.drawImage(img, cx, cy, cw, ch);
      } else {
        let dw = dstW;
        let dh = dstH;
        let dx = 0;
        let dy = 0;
        if (imgAspect > dstAspect) {
          dw = dstW * 0.94;
          dh = dw / imgAspect;
          dx = (dstW - dw) * 0.5;
          dy = (dstH - dh) * 0.46;
        } else {
          dh = dstH * 0.88;
          dw = dh * imgAspect;
          dx = (dstW - dw) * 0.5;
          dy = (dstH - dh) * 0.44;
        }
        ctx.drawImage(img, dx, dy, dw, dh);
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.NoColorSpace;
      tex.anisotropy = isPreview ? 4 : 8;
      if (isOpaquePhoto) {
        tex.wrapS = THREE.MirroredRepeatWrapping;
        tex.wrapT = THREE.MirroredRepeatWrapping;
      }
      tex.needsUpdate = true;

      let shadowTex = this.getEmptyTexture();
      let blurTex = null;

      if (isOpaquePhoto) {
        // Layer B mirrored Gaussian ambient backing for zero-gap sunken 3D parallax!
        blurTex = this._buildBlurTexture(canvas);
      } else {
        // Soft silhouette contact shadow via fast downsample-upsample
        const tiny = document.createElement('canvas');
        tiny.width = 48;
        tiny.height = 67;
        const tctx = tiny.getContext('2d');
        tctx.drawImage(canvas, 0, 0, tiny.width, tiny.height);
        tctx.globalCompositeOperation = 'source-in';
        tctx.fillStyle = 'rgba(4, 6, 18, 0.85)';
        tctx.fillRect(0, 0, tiny.width, tiny.height);

        const sh = document.createElement('canvas');
        sh.width = 256;
        sh.height = 358;
        const sctx = sh.getContext('2d');
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(tiny, 0, 0, sh.width, sh.height);

        shadowTex = new THREE.CanvasTexture(sh);
        shadowTex.colorSpace = THREE.NoColorSpace;
        shadowTex.needsUpdate = true;
      }

      const entry = {
        key,
        url,
        tex,
        shadowTex,
        blurTex,
        isOpaquePhoto,
        img,
        canvas,
        refCount: 0,
        lastUsed: performance.now(),
        isPreview,
      };
      this.subjectCache.set(key, entry);
      this._evictSubjectsIfNeeded();
      return entry;
    })();

    this.subjectPending.set(key, work);
    try {
      const entry = await work;
      if (entry) {
        if (retain) entry.refCount++;
        entry.lastUsed = performance.now();
      }
      return entry;
    } finally {
      this.subjectPending.delete(key);
    }
  }

  /**
   * Two-phase progressive loader:
   * - If HD `subjectUrl` is already cached, returns it in 0 ms!
   * - Otherwise loads tiny `thumbnailUrl` (~20 KB) immediately so card reveal has near-zero wait,
   *   and lets the caller schedule HD upgrade without saturating the initial thumbnail burst.
   */
  async loadSubjectInitial({ subjectUrl, thumbnailUrl = null, priority = 'high', artStyle = null, hasAlpha = null, preloadedImg = null } = {}) {
    const forceOpaque = artStyle === 'full_art' || hasAlpha === false;
    const cachedHd = this.getCachedSubject(subjectUrl, { isPreview: false, forceOpaque });
    if (cachedHd) {
      cachedHd.refCount++;
      return { entry: cachedHd, needsUpgrade: false, key: cachedHd.key };
    }

    if (thumbnailUrl && thumbnailUrl !== subjectUrl) {
      const thumbEntry = await this.loadSubject(thumbnailUrl, { isPreview: true, priority, retain: true, artStyle, hasAlpha, preloadedImg });
      if (thumbEntry) {
        return { entry: thumbEntry, needsUpgrade: true, key: thumbEntry.key };
      }
    }

    // Fallback: no thumbnail available (e.g. legacy local demo cats), load HD directly
    const hdImg = thumbnailUrl && thumbnailUrl !== subjectUrl ? null : preloadedImg;
    const hdEntry = await this.loadSubject(subjectUrl, { isPreview: false, priority, retain: true, artStyle, hasAlpha, preloadedImg: hdImg });
    return { entry: hdEntry, needsUpgrade: false, key: hdEntry?.key || null };
  }

  releaseSubject(urlOrKey) {
    if (!urlOrKey) return;
    const entry = this.subjectCache.get(urlOrKey);
    if (!entry) return;
    entry.refCount = Math.max(0, entry.refCount - 1);
    entry.lastUsed = performance.now();
    this._evictSubjectsIfNeeded();
  }

  /**
   * Layer 6: Creamy Cute Pastel Metallic Frame + Delicate Fluffy Outer Cloud Trim + Frosted Strawberry-Milk Plaque.
   */
  getFrameTexture(frameId, frameSpec, rarity) {
    const key = `${rarity}:${frameId}`;
    if (this.frameCache.has(key)) return this.frameCache.get(key);

    const W = LAYER_W;
    const H = LAYER_H;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    const primary = frameSpec?.primary || '#BEE9FA';
    const secondary = frameSpec?.secondary || '#7BC8E8';
    const accent = frameSpec?.accent || '#FFE3A8';

    const borderGrad = ctx.createLinearGradient(0, 0, W, H);
    if (rarity === 'UR') {
      borderGrad.addColorStop(0, '#FFF1F7');
      borderGrad.addColorStop(0.24, '#FFA4CC');
      borderGrad.addColorStop(0.50, accent);
      borderGrad.addColorStop(0.76, '#D8C2FF');
      borderGrad.addColorStop(1, '#FF88BA');
    } else if (rarity === 'SSR') {
      borderGrad.addColorStop(0, '#FFF1E6');
      borderGrad.addColorStop(0.32, primary);
      borderGrad.addColorStop(0.62, secondary);
      borderGrad.addColorStop(1, '#F7BE9B');
    } else if (rarity === 'SR') {
      borderGrad.addColorStop(0, '#F6EEFF');
      borderGrad.addColorStop(0.42, primary);
      borderGrad.addColorStop(0.76, secondary);
      borderGrad.addColorStop(1, '#D4B6FF');
    } else {
      borderGrad.addColorStop(0, '#EEF9FF');
      borderGrad.addColorStop(0.48, primary);
      borderGrad.addColorStop(1, secondary);
    }

    // Soft fluffy cream outer pillow-rim halo
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
    ctx.shadowBlur = 14;
    ctx.strokeStyle = 'rgba(255, 252, 254, 0.96)';
    ctx.lineWidth = rarity === 'UR' ? 32 : rarity === 'SSR' ? 28 : 24;
    drawRoundRect(ctx, 18, 18, W - 36, H - 36, 54);
    ctx.stroke();
    ctx.restore();

    // Pastel metallic candy outer bezel
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = rarity === 'UR' ? 22 : rarity === 'SSR' ? 19 : rarity === 'SR' ? 16 : 13;
    drawRoundRect(ctx, 20, 20, W - 40, H - 40, 52);
    ctx.stroke();

    // Delicate stitched cream pearl inner hairline
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = 3.2;
    ctx.setLineDash([9, 8]);
    drawRoundRect(ctx, 38, 38, W - 76, H - 76, 40);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Inner portrait aperture trim (rounded cute window!)
    const px = 62, py = 152, pw = W - 124, ph = 936;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = 9;
    drawRoundRect(ctx, px, py, pw, ph, 36);
    ctx.stroke();
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = rarity === 'UR' ? 6 : rarity === 'SSR' ? 5 : 4;
    drawRoundRect(ctx, px, py, pw, ph, 36);
    ctx.stroke();

    // Top frosted strawberry-milk header pill
    drawRoundRect(ctx, 54, 48, W - 108, 90, 26);
    ctx.fillStyle = 'rgba(255, 249, 252, 0.90)';
    ctx.fill();
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // Bottom frosted strawberry-milk collector plaque (high-contrast light glass!)
    drawRoundRect(ctx, 54, 1106, W - 108, 272, 28);
    ctx.fillStyle = 'rgba(255, 248, 251, 0.92)';
    ctx.fill();
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Cute heart & star ornaments on corners
    const drawMiniHeart = (hx, hy, s, col) => {
      ctx.save();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(hx, hy + s * 0.42);
      ctx.bezierCurveTo(hx - s * 0.9, hy - s * 0.14, hx - s * 0.62, hy - s * 0.92, hx, hy - s * 0.28);
      ctx.bezierCurveTo(hx + s * 0.62, hy - s * 0.92, hx + s * 0.9, hy - s * 0.14, hx, hy + s * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    if (rarity === 'R') {
      drawMiniHeart(44, 520, 10, secondary);
      drawMiniHeart(W - 44, 520, 10, secondary);
    } else if (rarity === 'SR') {
      for (const ry of [320, 560, 800]) {
        drawFourStar(ctx, 42, ry, 11, 3.6, secondary);
        drawFourStar(ctx, W - 42, ry, 11, 3.6, secondary);
      }
    } else if (rarity === 'SSR' || rarity === 'UR') {
      const drawClasp = (cx, cy, sx, sy) => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(sx, sy);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(0, 44);
        ctx.quadraticCurveTo(0, 0, 44, 0);
        ctx.stroke();
        ctx.strokeStyle = rarity === 'UR' ? '#FF88BA' : '#F2A184';
        ctx.lineWidth = 3.2;
        ctx.stroke();
        ctx.restore();
        drawMiniHeart(cx + sx * 12, cy + sy * 12, rarity === 'UR' ? 14 : 11, rarity === 'UR' ? '#FF7CB4' : '#F5A68C');
        drawFourStar(ctx, cx + sx * 34, cy + sy * 10, 9, 3, '#FFF8EE');
      };
      drawClasp(px - 2, py - 2, 1, 1);
      drawClasp(px + pw + 2, py - 2, -1, 1);
      drawClasp(px - 2, py + ph + 2, 1, -1);
      drawClasp(px + pw + 2, py + ph + 2, -1, -1);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    this.frameCache.set(key, tex);
    return tex;
  }

  /**
   * Layer 8: Crisp Cute Cocoa-Plum Typography on Frosted Strawberry-Milk Plaque.
   */
  createTextOverlayTexture(card) {
    const W = LAYER_W;
    const H = LAYER_H;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const rarity = card.rarity || 'R';
    const stars = clamp(card.stars || (rarity === 'UR' ? 5 : rarity === 'SSR' ? 4 : rarity === 'SR' ? 3 : 2), 1, 5);
    const craftMeta = getCraftVariantMeta(card.variantId || card.appearance?.variantId || null);

    // 1. Top Header: Pastel Candy Rarity Pill + Cocoa Cat Name + Stars + Code
    const bx = 72, by = 63, bw = rarity === 'SSR' ? 128 : 110, bh = 58;
    const bg = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
    if (rarity === 'UR') {
      bg.addColorStop(0, '#FF88BC');
      bg.addColorStop(0.55, '#FFA8D0');
      bg.addColorStop(1, '#D69BFF');
    } else if (rarity === 'SSR') {
      bg.addColorStop(0, '#F5A386');
      bg.addColorStop(1, '#FFCA9E');
    } else if (rarity === 'SR') {
      bg.addColorStop(0, '#B88EFF');
      bg.addColorStop(1, '#D8B8FF');
    } else {
      bg.addColorStop(0, '#72C7E8');
      bg.addColorStop(1, '#A6E1F5');
    }
    drawRoundRect(ctx, bx, by, bw, bh, 22);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 33px "Cinzel", "PingFang SC", "Segoe UI", sans-serif';
    ctx.fillText(rarity, bx + bw * 0.5, by + bh * 0.53);

    // Cat Name in warm deep cocoa-plum (crystal clear on frosted strawberry-milk!)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#542B40';
    let nameSize = 46;
    ctx.font = `700 ${nameSize}px "PingFang SC", "YouYuan", "Microsoft YaHei", sans-serif`;
    while (ctx.measureText(card.name || '喵喵').width > 420 && nameSize > 28) {
      nameSize -= 2;
      ctx.font = `700 ${nameSize}px "PingFang SC", "YouYuan", "Microsoft YaHei", sans-serif`;
    }
    ctx.fillText(card.name || '喵喵', bx + bw + 20, by + 45);

    // Right side: Star rating & serial number
    ctx.textAlign = 'right';
    ctx.fillStyle = rarity === 'UR' ? '#FF6CA8' : rarity === 'SSR' ? '#E88B6E' : rarity === 'SR' ? '#9B72E8' : '#58AED4';
    ctx.font = '700 24px "Segoe UI", sans-serif';
    ctx.fillText('★'.repeat(stars), W - 74, by + 26);

    ctx.fillStyle = 'rgba(122, 68, 96, 0.78)';
    ctx.font = '600 20px "Cinzel", "Segoe UI", monospace';
    ctx.fillText(card.code || card.id || 'MV02-0001', W - 74, by + 56);

    // 2. Bottom Frosted Strawberry-Milk Plaque Typography (y = 1106..1378)
    const padX = 82;
    const footY = 1112;
    const footW = W - 164;

    ctx.textAlign = 'left';
    ctx.fillStyle = rarity === 'UR' ? '#D94D8B' : rarity === 'SSR' ? '#C96E52' : rarity === 'SR' ? '#7D54C8' : '#3C8DB5';
    ctx.font = '700 31px "PingFang SC", "YouYuan", "Microsoft YaHei", sans-serif';
    ctx.fillText(`♥ ${card.title || '草莓绒绒收藏喵'}`, padX, footY + 44);

    if (craftMeta) {
      // Luxury shimmering Craft Edition Pill placed inside frosted bottom plaque header (NEVER occluded by subject!)
      const cw = 216, ch = 42;
      const cx = W - padX - cw;
      const cy = footY + 11;
      ctx.save();
      const cg = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
      if (craftMeta.id === 'prism_crystal') {
        cg.addColorStop(0, '#4E82EA');
        cg.addColorStop(0.5, '#7EC8FF');
        cg.addColorStop(1, '#D282EB');
      } else if (craftMeta.id === 'holo_laser') {
        cg.addColorStop(0, '#EA54A8');
        cg.addColorStop(0.5, '#3EC2EC');
        cg.addColorStop(1, '#9866F2');
      } else {
        cg.addColorStop(0, '#F09D42');
        cg.addColorStop(0.55, '#F874AC');
        cg.addColorStop(1, '#E69C44');
      }
      ctx.shadowColor = 'rgba(116, 46, 98, 0.24)';
      ctx.shadowBlur = 8;
      drawRoundRect(ctx, cx, cy, cw, ch, 21);
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.lineWidth = 2.6;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 22px "PingFang SC", "YouYuan", "Microsoft YaHei", sans-serif';
      ctx.fillText(`${craftMeta.icon} ${craftMeta.name}`, cx + cw * 0.5, cy + ch * 0.52);
      ctx.restore();
    } else {
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(154, 92, 122, 0.74)';
      ctx.font = '700 19px "Cinzel", "Segoe UI", sans-serif';
      ctx.fillText('MEOWVERSE · PLUSH EDITION', W - padX, footY + 42);
    }

    ctx.strokeStyle = 'rgba(242, 166, 198, 0.45)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(padX, footY + 60);
    ctx.lineTo(W - padX, footY + 60);
    ctx.stroke();
    ctx.setLineDash([]);

    // Short flavor description in deep warm cocoa
    ctx.textAlign = 'left';
    ctx.fillStyle = '#6B3D54';
    const desc = card.desc || '来自草莓绒绒猫舍的典藏裸眼 3D 猫咪';
    let descSz = 24;
    ctx.font = `500 ${descSz}px "PingFang SC", "Microsoft YaHei", sans-serif`;
    while (ctx.measureText(desc).width > footW && descSz > 18) {
      descSz--;
      ctx.font = `500 ${descSz}px "PingFang SC", "Microsoft YaHei", sans-serif`;
    }
    ctx.fillText(desc, padX, footY + 100);

    // Cute rounded pastel 2x2 mini stat bars
    const st = card.stats || { cuteness: 88, clinginess: 80, appetite: 85, chaos: 62 };
    const statList = [
      { label: '可爱', val: st.cuteness ?? 85 },
      { label: '粘人', val: st.clinginess ?? 78 },
      { label: '干饭', val: st.appetite ?? 84 },
      { label: '拆家', val: st.chaos ?? 60 },
    ];
    const barCol = rarity === 'UR' ? '#FF7CB4' : rarity === 'SSR' ? '#F39E84' : rarity === 'SR' ? '#B288FF' : '#6EC5E8';
    const colW = (footW - 28) * 0.5;
    statList.forEach((item, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const sx = padX + col * (colW + 28);
      const sy = footY + 142 + row * 40;

      ctx.textAlign = 'left';
      ctx.fillStyle = '#7E4B64';
      ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(item.label, sx, sy);

      const tx = sx + 54;
      const ty = sy - 13;
      const tw = colW - 102;
      drawRoundRect(ctx, tx, ty, tw, 10, 5);
      ctx.fillStyle = 'rgba(235, 178, 204, 0.34)';
      ctx.fill();

      drawRoundRect(ctx, tx, ty, Math.max(8, (clamp(item.val, 0, 100) / 100) * tw), 10, 5);
      ctx.fillStyle = barCol;
      ctx.fill();

      ctx.textAlign = 'right';
      ctx.fillStyle = '#5B3146';
      ctx.font = '700 19px "Segoe UI", monospace';
      ctx.fillText(String(item.val), sx + colW, sy);
    });

    // Bottom subtle source & edition footer
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(176, 102, 136, 0.85)';
    ctx.font = '700 17px "Cinzel", "Segoe UI", sans-serif';
    ctx.fillText(`STRAWBERRY PRISM EDITION · ${card.appearance?.backgroundId?.toUpperCase() || 'SAKURA'}`, padX, footY + 240);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Generate a flat high-res composite PNG DataURL for sharing/exporting OR non-WebGL fallback!
   */
  exportCompositePng(card, bgImg, subjectCanvasOrImg, frameTex, textTex, { isOpaquePhoto = false } = {}) {
    const out = document.createElement('canvas');
    out.width = LAYER_W;
    out.height = LAYER_H;
    const ctx = out.getContext('2d');

    drawRoundRect(ctx, 0, 0, LAYER_W, LAYER_H, 46);
    ctx.clip();

    if (isOpaquePhoto && subjectCanvasOrImg) {
      ctx.drawImage(subjectCanvasOrImg, 0, 0, LAYER_W, LAYER_H);
    } else {
      if (bgImg) {
        ctx.drawImage(bgImg, 0, 0, LAYER_W, LAYER_H);
      } else {
        ctx.fillStyle = '#0D1226';
        ctx.fillRect(0, 0, LAYER_W, LAYER_H);
      }
      if (subjectCanvasOrImg) {
        const tr = card.appearance?.subjectTransform || { scale: 1, x: 0, y: 0 };
        ctx.save();
        ctx.translate(LAYER_W * (0.5 + (tr.x || 0)), LAYER_H * (0.5 + (tr.y || 0)));
        ctx.scale(tr.scale || 1, tr.scale || 1);
        ctx.drawImage(subjectCanvasOrImg, -LAYER_W * 0.5, -LAYER_H * 0.5, LAYER_W, LAYER_H);
        ctx.restore();
      }
    }
    if (frameTex?.image) ctx.drawImage(frameTex.image, 0, 0, LAYER_W, LAYER_H);
    if (textTex?.image) ctx.drawImage(textTex.image, 0, 0, LAYER_W, LAYER_H);

    return out.toDataURL('image/png');
  }
}
