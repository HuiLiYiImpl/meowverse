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

    this.bgCache = new Map();      // bgId -> { sharpTex, blurTex, img }
    this.fxCache = new Map();      // effectId -> Texture
    this.frameCache = new Map();   // frameKey -> Texture
    this.subjectCache = new Map(); // url -> { tex, shadowTex, img, refCount, transient }
    this.cardBackTex = null;
    this.cardBackReliefTex = null;
    this.emptyTex = null;
    this.tableShadowTex = null;
    this.auraTex = null;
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
    if (!this.cardBackTex || !this.cardBackReliefTex) {
      const { colorMap, reliefMap } = createCardBackTextures();
      colorMap.colorSpace = THREE.NoColorSpace;
      colorMap.needsUpdate = true;
      reliefMap.colorSpace = THREE.NoColorSpace;
      reliefMap.needsUpdate = true;
      this.cardBackTex = colorMap;
      this.cardBackReliefTex = reliefMap;
    }
    return { backTex: this.cardBackTex, backReliefTex: this.cardBackReliefTex };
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

  loadImageSafe(url) {
    return new Promise((resolve) => {
      if (!url) {
        resolve(null);
        return;
      }
      const tryLoad = (src, retried) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => resolve(img);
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
   * Preload all 9 fixed background templates & 9 original effect textures at startup.
   */
  async preloadTemplates(backgroundsList, effectsMap, onProgress = null) {
    const bgItems = backgroundsList || [];
    const fxEntries = Object.entries(effectsMap || {});
    const total = bgItems.length + fxEntries.length + 1;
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
   * Load a transparent cat subject texture on demand (with soft shadow texture for depth lift).
   * Preserves original natural colors, fur, whiskers, and alpha transparency!
   */
  async loadSubject(url, { transient = false } = {}) {
    if (!url) return null;
    if (this.subjectCache.has(url)) {
      const entry = this.subjectCache.get(url);
      entry.refCount++;
      if (!transient) entry.transient = false;
      return entry;
    }

    const img = await this.loadImageSafe(url);
    if (!img) return null;

    // Fit subject cleanly onto a card-aspect 1024x1430 transparent canvas preserving exact aspect ratio!
    const canvas = document.createElement('canvas');
    canvas.width = LAYER_W;
    canvas.height = LAYER_H;
    const ctx = canvas.getContext('2d');
    const iw = img.naturalWidth || img.width || 1024;
    const ih = img.naturalHeight || img.height || 1024;
    const imgAspect = iw / ih;
    const dstAspect = LAYER_W / LAYER_H;

    let dw = LAYER_W;
    let dh = LAYER_H;
    let dx = 0;
    let dy = 0;
    if (imgAspect > dstAspect) {
      dw = LAYER_W * 0.94;
      dh = dw / imgAspect;
      dx = (LAYER_W - dw) * 0.5;
      dy = (LAYER_H - dh) * 0.46;
    } else {
      dh = LAYER_H * 0.88;
      dw = dh * imgAspect;
      dx = (LAYER_W - dw) * 0.5;
      dy = (LAYER_H - dh) * 0.44;
    }
    ctx.drawImage(img, dx, dy, dw, dh);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;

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

    const shadowTex = new THREE.CanvasTexture(sh);
    shadowTex.colorSpace = THREE.NoColorSpace;
    shadowTex.needsUpdate = true;

    const entry = { tex, shadowTex, img, canvas, refCount: 1, transient };
    this.subjectCache.set(url, entry);
    return entry;
  }

  releaseSubject(url) {
    const entry = this.subjectCache.get(url);
    if (!entry) return;
    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount === 0 && entry.transient) {
      entry.tex.dispose();
      entry.shadowTex.dispose();
      this.subjectCache.delete(url);
    }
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

    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(154, 92, 122, 0.74)';
    ctx.font = '700 19px "Cinzel", "Segoe UI", sans-serif';
    ctx.fillText('MEOWVERSE · PLUSH EDITION', W - padX, footY + 42);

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
  exportCompositePng(card, bgImg, subjectCanvasOrImg, frameTex, textTex) {
    const out = document.createElement('canvas');
    out.width = LAYER_W;
    out.height = LAYER_H;
    const ctx = out.getContext('2d');

    drawRoundRect(ctx, 0, 0, LAYER_W, LAYER_H, 46);
    ctx.clip();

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
    if (frameTex?.image) ctx.drawImage(frameTex.image, 0, 0, LAYER_W, LAYER_H);
    if (textTex?.image) ctx.drawImage(textTex.image, 0, 0, LAYER_W, LAYER_H);

    return out.toDataURL('image/png');
  }
}
