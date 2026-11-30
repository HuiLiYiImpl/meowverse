/**
 * Deterministic Cinematic Gacha Timeline Engine (V2 — PrismDeck Forge Integrated).
 *
 * - Six-pull mode: full 12.0s sequence (pack descend -> jagged foil tear -> 6 thick cards rise ->
 *   5-card Bezier fan -> suspense buildup -> weighted 180° flip + naked-eye 3D pop-out ->
 *   rarity burst -> stable showcase).
 * - Single-pull mode: shortened 6.8s sequence (skips the 5-card fan phase seamlessly).
 * - Every card uses PrismCardRenderer (`card.glb`, A+B sunken background, 8 finishes, floating effects,
 *   alpha rim glow, non-ghosting pop-out subject, crisp Layer 8 text) with real-time `uView` parallax!
 * - window.seek(t) restores any timestamp deterministically; seek(12) === seek(13) bit-for-bit!
 */

import * as THREE from 'three';
import {
  mulberry32,
  clamp,
  lerp,
  smoothstep,
  smootherstep,
  mapRange,
  easeOutCubic,
  easeInCubic,
  easeInOutCubic,
  easeInOutQuart,
  easeOutQuint,
  easeOutElasticSoft,
  evalCubicBezier3,
} from './prng.js';
import { RARITY_META } from './gacha.js';
import { PrismCardRenderer } from './renderer/prism-card-renderer.js';
import {
  createSummoningCircleMaterial,
  createShockwaveMaterial,
} from './shaders.js';

export const TIMELINE_DURATION = 12.0;
export const SINGLE_TIMELINE_DURATION = 6.8;

const FAN_ANGLES_DEG = [-24, -12, 0, 12, 24];

function createSoftGlowSpriteTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  // Soft fluffy pastel heart-sparkle puff sprite (reads crisply on bright strawberry stage!)
  const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  g.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
  g.addColorStop(0.45, 'rgba(255, 232, 244, 0.85)');
  g.addColorStop(0.80, 'rgba(255, 180, 214, 0.32)');
  g.addColorStop(1, 'rgba(255, 180, 214, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);

  // Tiny crisp heart center
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.moveTo(32, 42);
  ctx.bezierCurveTo(16, 30, 18, 16, 32, 25);
  ctx.bezierCurveTo(46, 16, 48, 30, 32, 42);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCutePawSpriteTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.shadowColor = 'rgba(255, 148, 194, 0.65)';
  ctx.shadowBlur = 8;
  // Plump main pad
  ctx.beginPath();
  ctx.ellipse(32, 39, 13, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  // 4 cute toe beans
  const toes = [[17, 27, 5, 6.5], [27, 19, 5.2, 6.8], [37, 19, 5.2, 6.8], [47, 27, 5, 6.5]];
  for (const [tx, ty, rx, ry] of toes) {
    ctx.beginPath();
    ctx.ellipse(tx, ty, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GachaTimeline {
  constructor(scene, camera, pack, rendererDeps, stageRefs) {
    this.scene = scene;
    this.camera = camera;
    this.pack = pack;
    this.textureLoader = rendererDeps.textureLoader;
    this.materialFactory = rendererDeps.materialFactory;
    this.compositionFactory = rendererDeps.compositionFactory;
    this.effectController = rendererDeps.effectController;
    this.stage = stageRefs;

    this.cardsGroup = new THREE.Group();
    this.fxGroup = new THREE.Group();
    this.scene.add(this.cardsGroup);
    this.scene.add(this.fxGroup);

    this.cards = [];
    this.drawResult = null;
    this.seed = 20260501;

    this.particleTex = createSoftGlowSpriteTexture();
    this.pawTex = createCutePawSpriteTexture();

    this._initSummoningCircles();
    this._initShockwave();
    this._initInwardParticles();
    this._initBurstParticles();
    this._initCrystalShards();
    this._initAmbientStardust();

    this._vCamPos = new THREE.Vector3();
    this._vCamLook = new THREE.Vector3();
    this._vTmp = { x: 0, y: 0, z: 0 };

    this.uiState = {
      introTitleOpacity: 0,
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'idle',
    };
  }

  getDuration() {
    if (this.drawResult && this.drawResult.cards.length === 1) {
      return SINGLE_TIMELINE_DURATION;
    }
    return TIMELINE_DURATION;
  }

  /**
   * Map shortened single-pull time [0..6.8s] cleanly onto the canonical 12.0s choreography
   * by smoothly bypassing the unused 5-card fan interval (3.3s -> 6.0s) and trimming excess tail!
   */
  _toCanonicalTime(rawT) {
    if (!this.drawResult || this.drawResult.cards.length > 1) {
      return clamp(rawT, 0, TIMELINE_DURATION);
    }
    const st = clamp(rawT, 0, SINGLE_TIMELINE_DURATION);
    if (st <= 3.1) return st; // 0..3.1s: pack drop -> jagged tear -> single card rise
    // Compress 6.0..12.0s (6s) smoothly into 3.1..6.8s (3.7s)
    const p = (st - 3.1) / (SINGLE_TIMELINE_DURATION - 3.1);
    return lerp(6.0, TIMELINE_DURATION, clamp(p, 0, 1));
  }

  _initSummoningCircles() {
    this.circleGroup = new THREE.Group();
    this.circleLayers = [];
    const specs = [
      { size: 13.5, z: -1.3, variant: 0, speed: 0.42 },
      { size: 17.6, z: -2.4, variant: 1, speed: -0.30 },
      { size: 22.0, z: -3.6, variant: 2, speed: 0.22 },
    ];
    for (const sp of specs) {
      const mat = createSummoningCircleMaterial({ variant: sp.variant });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sp.size, sp.size), mat);
      mesh.position.set(0, 0.8, sp.z);
      this.circleGroup.add(mesh);
      this.circleLayers.push({ mesh, mat, speed: sp.speed, baseZ: sp.z });
    }
    this.circleGroup.visible = false;
    this.fxGroup.add(this.circleGroup);
  }

  _initShockwave() {
    this.shockwaveMat = createShockwaveMaterial();
    this.shockwaveMesh = new THREE.Mesh(new THREE.PlaneGeometry(28, 28), this.shockwaveMat);
    this.shockwaveMesh.position.set(0, 0.65, 4.1);
    this.shockwaveMesh.visible = false;
    this.fxGroup.add(this.shockwaveMesh);
  }

  _initInwardParticles() {
    this.inwardCount = 160;
    const pos = new Float32Array(this.inwardCount * 3);
    const col = new Float32Array(this.inwardCount * 3);
    this.inwardGeo = new THREE.BufferGeometry();
    this.inwardGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.inwardGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.inwardMat = new THREE.PointsMaterial({
      size: 0.62,
      map: this.particleTex,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.inwardPoints = new THREE.Points(this.inwardGeo, this.inwardMat);
    this.inwardPoints.visible = false;
    this.fxGroup.add(this.inwardPoints);
    this._inwardMeta = [];
  }

  _initBurstParticles() {
    this.burstCount = 260;
    const pos = new Float32Array(this.burstCount * 3);
    const col = new Float32Array(this.burstCount * 3);
    this.burstGeo = new THREE.BufferGeometry();
    this.burstGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.burstGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.burstMat = new THREE.PointsMaterial({
      size: 0.72,
      map: this.pawTex,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.burstPoints = new THREE.Points(this.burstGeo, this.burstMat);
    this.burstPoints.visible = false;
    this.fxGroup.add(this.burstPoints);
    this._burstMeta = [];
  }

  _initCrystalShards() {
    // Cute pastel fluffy 3D plush pom-pom fireworks bursting out on UR reveal!
    this.shardCount = 36;
    const pomGeo = new THREE.SphereGeometry(0.26, 12, 10);
    const pomColors = [0xffa6cd, 0xfff5f9, 0xd4bfff, 0xffd7b0, 0xa8ecde];
    this.shardMat = new THREE.MeshPhysicalMaterial({
      color: 0xffb8d8,
      roughness: 0.94,
      metalness: 0.0,
      sheen: 1.0,
      sheenColor: new THREE.Color(0xffffff),
      sheenRoughness: 0.72,
      transparent: true,
      opacity: 0,
    });
    this.shardMats = pomColors.map((hex) => {
      const mat = this.shardMat.clone();
      mat.color.setHex(hex);
      return mat;
    });
    this.shardMeshes = [];
    this.shardsGroup = new THREE.Group();
    for (let i = 0; i < this.shardCount; i++) {
      const m = new THREE.Mesh(pomGeo, this.shardMats[i % this.shardMats.length]);
      m.visible = false;
      this.shardsGroup.add(m);
      this.shardMeshes.push(m);
    }
    this.shardsGroup.visible = false;
    this.fxGroup.add(this.shardsGroup);
    this._shardMeta = [];
  }

  _initAmbientStardust() {
    this.dustCount = 110;
    const pos = new Float32Array(this.dustCount * 3);
    const col = new Float32Array(this.dustCount * 3);
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.dustGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.dustMat = new THREE.PointsMaterial({
      size: 0.44,
      map: this.particleTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.fxGroup.add(this.dustPoints);
    this._dustMeta = [];
    this._seedAmbientDust(9001);
  }

  _seedAmbientDust(seed) {
    const rng = mulberry32(seed);
    const colAttr = this.dustGeo.attributes.color.array;
    const palette = [
      new THREE.Color(0xff94c4),
      new THREE.Color(0xffffff),
      new THREE.Color(0xcfb8ff),
      new THREE.Color(0xffcfa8),
    ];
    this._dustMeta = [];
    for (let i = 0; i < this.dustCount; i++) {
      const c = palette[i % palette.length];
      colAttr[i * 3] = c.r;
      colAttr[i * 3 + 1] = c.g;
      colAttr[i * 3 + 2] = c.b;
      this._dustMeta.push({
        x: (rng() - 0.5) * 34,
        y: (rng() - 0.5) * 18,
        z: -12 + rng() * 16,
        driftX: (rng() - 0.5) * 0.25,
        driftY: 0.14 + rng() * 0.24,
        phase: rng() * Math.PI * 2,
      });
    }
    this.dustGeo.attributes.color.needsUpdate = true;
  }

  /**
   * Async preload all transparent cat subjects, backgrounds, frames, and GLB model
   * BEFORE the gacha animation starts, guaranteeing silky 60 FPS with zero pop-in!
   */
  async loadDraw(drawResult) {
    this.clearCards();
    this.drawResult = drawResult;
    this.seed = (drawResult.seed >>> 0) || 20260501;

    this.pack.reseedFlakes(this.seed);
    this.pack.setRarityColor(drawResult.highestRarity);

    const cardModelTemplate = await this.textureLoader.loadCardModel();
    const { backTex, backReliefTex } = this.textureLoader.getCardBackTextures();

    // Load all cards' textures concurrently before playback begins
    const builtCards = await Promise.all(
      drawResult.cards.map(async (cat) => {
        const profile = this.compositionFactory.resolveRenderProfile(cat);
        const subjectUrl = cat.cutout || cat.image;

        const [bgEntry, fxTex, subjEntry] = await Promise.all([
          this.textureLoader.loadBackground(profile.background),
          this.textureLoader.loadEffect(profile.appearance.effectId, profile.effect.image),
          this.textureLoader.loadSubject(subjectUrl, { transient: false }),
        ]);

        const frameTex = this.textureLoader.getFrameTexture(
          profile.appearance.frameId,
          profile.frame,
          cat.rarity
        );
        const textTex = this.textureLoader.createTextOverlayTexture(cat);

        return new PrismCardRenderer({
          card: cat,
          profile,
          textures: {
            cardModelTemplate,
            backgroundTex: bgEntry?.sharpTex || this.textureLoader.getEmptyTexture(),
            backgroundBlurTex: bgEntry?.blurTex || this.textureLoader.getEmptyTexture(),
            subjectTex: subjEntry?.tex || this.textureLoader.getEmptyTexture(),
            subjectShadowTex: subjEntry?.shadowTex || this.textureLoader.getEmptyTexture(),
            frameTex,
            effectTex: fxTex,
            textTex,
            backTex,
            backReliefTex,
          },
          materialFactory: this.materialFactory,
          textureLoader: this.textureLoader,
        });
      })
    );

    for (const c of builtCards) {
      this.cards.push(c);
      this.cardsGroup.add(c.group);
    }

    this._seedDeterministicParticles(this.seed, drawResult.highestRarity);
  }

  clearCards() {
    for (const c of this.cards) {
      this.cardsGroup.remove(c.group);
      c.dispose();
    }
    this.cards = [];
  }

  _seedDeterministicParticles(seed, heroRarity) {
    const rng = mulberry32(seed ^ 0x9e3779b9);

    const inCol = this.inwardGeo.attributes.color.array;
    const berry = new THREE.Color(0xff6ea8);
    const peach = new THREE.Color(0xffb48e);
    const cream = new THREE.Color(0xfff8fb);
    const violet = new THREE.Color(0xb88eff);
    const mint = new THREE.Color(0x76d6ec);
    const cMain = heroRarity === 'UR' ? berry : heroRarity === 'SSR' ? peach : heroRarity === 'SR' ? violet : mint;

    this._inwardMeta = [];
    for (let i = 0; i < this.inwardCount; i++) {
      const c = i % 3 === 0 ? cream : i % 3 === 1 ? cMain : (heroRarity === 'UR' ? violet : peach);
      inCol[i * 3] = c.r;
      inCol[i * 3 + 1] = c.g;
      inCol[i * 3 + 2] = c.b;
      this._inwardMeta.push({
        angle: rng() * Math.PI * 2,
        radius: 6.5 + rng() * 10.5,
        zStart: -4.5 + rng() * 6.5,
        spin: (rng() > 0.5 ? 1 : -1) * (1.8 + rng() * 2.2),
        delay: rng() * 0.45,
      });
    }
    this.inwardGeo.attributes.color.needsUpdate = true;

    const bCol = this.burstGeo.attributes.color.array;
    const macaronPal = [berry, violet, peach, mint, cream];
    this._burstMeta = [];
    for (let i = 0; i < this.burstCount; i++) {
      const c = macaronPal[i % macaronPal.length];
      bCol[i * 3] = c.r;
      bCol[i * 3 + 1] = c.g;
      bCol[i * 3 + 2] = c.b;

      const angle = rng() * Math.PI * 2;
      const ringR = 2.6 + rng() * 1.4;
      const speed = 3.8 + rng() * 7.8;
      this._burstMeta.push({
        x0: Math.cos(angle) * ringR * 0.9,
        y0: 0.6 + Math.sin(angle) * ringR * 1.1,
        z0: 3.6 + (rng() - 0.5) * 1.6,
        vx: Math.cos(angle) * speed * (1.05 + rng() * 0.35),
        vy: Math.sin(angle) * speed * 0.92 + (0.6 + rng() * 1.6),
        vz: (rng() - 0.65) * 4.5,
        gravity: 2.2 + rng() * 2.1,
        drag: 0.55 + rng() * 0.45,
      });
    }
    this.burstGeo.attributes.color.needsUpdate = true;

    this._shardMeta = [];
    for (let i = 0; i < this.shardCount; i++) {
      const angle = (i / this.shardCount) * Math.PI * 2 + (rng() - 0.5) * 0.25;
      const r0 = 3.5 + rng() * 1.2;
      this._shardMeta.push({
        x0: Math.cos(angle) * r0,
        y0: 0.6 + Math.sin(angle) * r0 * 1.15,
        z0: 3.2 + (rng() - 0.5) * 1.4,
        vx: Math.cos(angle) * (3.2 + rng() * 3.8),
        vy: Math.sin(angle) * (2.6 + rng() * 3.2),
        vz: -1.4 - rng() * 2.2,
        rotX: (rng() - 0.5) * 8,
        rotY: (rng() - 0.5) * 9,
        rotZ: (rng() - 0.5) * 6,
        scale: 0.55 + rng() * 0.9,
      });
    }
  }

  evaluateIdle(elapsedSec, mouseX = 0, mouseY = 0, manualTearP = 0) {
    this.cardsGroup.visible = false;
    this.circleGroup.visible = false;
    this.shockwaveMesh.visible = false;
    this.inwardPoints.visible = false;
    this.burstPoints.visible = false;
    this.shardsGroup.visible = false;

    this.pack.group.visible = true;
    this.pack.group.position.set(0, 0.36 + Math.sin(elapsedSec * 1.55) * 0.12, 0);
    this.pack.group.rotation.set(
      mouseY * 0.15 + Math.sin(elapsedSec * 0.9) * 0.022,
      mouseX * 0.32 + Math.sin(elapsedSec * 0.7) * 0.09,
      -mouseX * 0.035
    );
    this.pack.group.scale.setScalar(0.84);
    this.pack.setTearState(manualTearP, 0, manualTearP * 0.95);

    this.camera.position.set(mouseX * 0.55, 0.85 + mouseY * 0.35, 29.2);
    this.camera.lookAt(0, 0.30, 0);

    this._updateAmbientDust(elapsedSec);
    this._setCosmosMood(0.0);

    this.uiState = {
      introTitleOpacity: 0,
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'idle',
    };
  }

  evaluateAt(rawT, liveOverrides = null) {
    if (!this.drawResult || this.cards.length === 0) return;

    const t = this._toCanonicalTime(rawT);
    const cards = this.cards;
    const isSingle = cards.length === 1;
    const heroCard = cards[cards.length - 1];
    const heroRarity = heroCard.rarity;
    const isUR = heroRarity === 'UR';
    const isSSR = heroRarity === 'SSR';

    const preset = this.effectController?.getPreset() || { particleScale: 1.0, fxOpacity: 0.9 };
    const liveTime = liveOverrides ? liveOverrides.liveTime : t;
    const liveMouseX = liveOverrides ? liveOverrides.mouseX : 0;
    const liveMouseY = liveOverrides ? liveOverrides.mouseY : 0;

    this.uiState = {
      introTitleOpacity: 0,
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'playing',
    };

    // --- 1. CAMERA FIRST (so PrismCardRenderer computes exact `uView` parallax for current frame!) ---
    this._updateCamera(t, heroRarity, liveMouseX, liveMouseY);

    // --- 2. AMBIENT STARDUST & COSMIC MOOD ---
    this._updateAmbientDust(t);
    const cosmosIn = isUR ? smoothstep(5.9, 7.2, t) : isSSR ? smoothstep(6.0, 7.3, t) * 0.52 : smoothstep(6.0, 7.3, t) * 0.22;
    const cosmosHold = isUR ? lerp(1.0, 0.82, smoothstep(10.0, 11.4, t)) : lerp(1.0, 0.55, smoothstep(10.0, 11.4, t));
    this._setCosmosMood(cosmosIn * cosmosHold);

    // --- 3. FOIL BOOSTER PACK (0.0s - 3.35s) ---
    if (t < 3.45) {
      this.pack.group.visible = true;
      const landP = easeOutCubic(mapRange(t, 0.0, 1.05));
      const hoverY = 0.48 + Math.sin(t * 2.4) * 0.11 * smoothstep(0.6, 1.2, t);
      let packY = lerp(14.5, hoverY, landP);
      let packZ = lerp(-2.2, 0.0, landP);
      let packRotX = lerp(0.28, 0.0, landP);
      let packRotY = Math.sin(t * 2.6) * 0.26 * (1 - smoothstep(1.0, 1.25, t));
      let packRotZ = lerp(-0.14, 0.0, landP);

      const tearP = easeInOutCubic(mapRange(t, 1.20, 2.02));
      const detachP = mapRange(t, 1.98, 2.58);
      this.pack.setTearState(tearP, detachP, Math.max(0, t - 1.20));

      if (t >= 1.20 && t < 2.5) {
        const pullWave = Math.sin(tearP * Math.PI);
        packRotZ += pullWave * 0.045;
        packRotY -= pullWave * 0.12;
      }

      if (t >= 2.48) {
        const dropP = easeInCubic(mapRange(t, 2.48, 3.35));
        packY -= dropP * 21.0;
        packZ -= smoothstep(2.48, 2.75, t) * 1.35 + dropP * 2.2;
        packRotX += dropP * 0.55;
        packRotZ -= dropP * 0.22;
      }

      this.pack.group.position.set(0, packY, packZ);
      this.pack.group.rotation.set(packRotX, packRotY, packRotZ);
    } else {
      this.pack.group.visible = false;
    }

    this.uiState.introTitleOpacity =
      smoothstep(0.12, 0.55, t) * (1 - smoothstep(1.08, 1.48, t));

    // --- 4. PRISMDECK FORGE 3D CARDS LIFECYCLE (2.48s - 12.0s) ---
    this.cardsGroup.visible = t >= 2.45;
    if (this.cardsGroup.visible) {
      const riseP = easeOutCubic(mapRange(t, 2.48, 3.28));
      const stackBaseY = lerp(1.2, 2.8, riseP);
      const stackYaw = lerp(0.0, 0.24, smoothstep(2.55, 3.18, t)) * (1 - smoothstep(3.2, 3.45, t));

      if (!isSingle) {
        for (let i = 0; i < 5; i++) {
          const card = cards[i];
          const stackZ = 0.22 + (i - 2.5) * 0.095;
          const launchT = 3.30 + i * 0.46;
          const flyDur = 0.58;
          const flyP = mapRange(t, launchT, launchT + flyDur);

          const fanAngleRad = THREE.MathUtils.degToRad(FAN_ANGLES_DEG[i]);
          const fanX = (i - 2) * 5.25;
          const fanY = -1.15 - Math.abs(i - 2) * 0.62;
          const fanZ = -1.6 + i * 0.16;

          const sideDir = i < 2 ? -1 : i > 2 ? 1 : -1;
          const flankPositions = [
            { x: -13.0, y: -1.1, z: -4.2, rotY: 0.28, rotZ: 0.12 },
            { x: -8.6,  y: -1.9, z: -3.2, rotY: 0.20, rotZ: 0.06 },
            { x: -10.8, y:  2.7, z: -5.2, rotY: 0.24, rotZ: -0.05 },
            { x:  8.6,  y: -1.9, z: -3.2, rotY: -0.20, rotZ: -0.06 },
            { x:  13.0, y: -1.1, z: -4.2, rotY: -0.28, rotZ: -0.12 },
          ];
          const fl = flankPositions[i];

          let posX = 0, posY = stackBaseY, posZ = stackZ;
          let rotX = 0, rotY = Math.PI + stackYaw, rotZ = 0;
          let scale = 1.0;
          let auraOpacity = 0, auraScale = 0.7, beamOpacity = 0, revealShimmer = 0, popAmt = 0;

          if (t < launchT) {
            card.group.visible = riseP > 0.02;
          } else if (t < 6.0) {
            card.group.visible = true;
            const ep = easeInOutCubic(flyP);
            evalCubicBezier3(
              { x: 0, y: stackBaseY, z: stackZ },
              { x: fanX * 0.35, y: stackBaseY + 3.2, z: 3.4 },
              { x: fanX * 0.92, y: fanY + 2.3, z: fanZ + 2.4 },
              { x: fanX, y: fanY, z: fanZ },
              ep,
              this._vTmp
            );
            const afterLand = t - (launchT + flyDur);
            const bounceY = afterLand > 0 && afterLand < 0.45
              ? (easeOutElasticSoft(afterLand / 0.45) - 1) * 0.65
              : 0;

            posX = this._vTmp.x;
            posY = this._vTmp.y + bounceY;
            posZ = this._vTmp.z;
            rotY = lerp(Math.PI, 0, easeInOutQuart(mapRange(flyP, 0.12, 0.90)));
            rotZ = lerp(0, -fanAngleRad, ep);
            rotX = Math.sin(flyP * Math.PI) * -0.18;
            revealShimmer = mapRange(flyP, 0.35, 0.95);

            const landFlash = smoothstep(0.0, 0.12, afterLand) * (1 - smoothstep(0.18, 0.95, afterLand));
            if (afterLand >= 0) {
              auraOpacity = landFlash * (card.rarity === 'SSR' ? 0.95 : card.rarity === 'SR' ? 0.78 : 0.48);
              auraScale = lerp(0.55, card.rarity === 'SSR' ? 1.48 : 1.24, smoothstep(0.0, 0.75, afterLand));
              if (card.rarity === 'SSR') {
                beamOpacity = landFlash * 0.58;
                popAmt = smoothstep(0.05, 0.55, afterLand) * 0.62;
              } else if (card.rarity === 'SR') {
                popAmt = smoothstep(0.05, 0.55, afterLand) * 0.32;
              }
            }

            if (t >= launchT + flyDur * 0.55 && t < launchT + flyDur + 0.55) {
              this.uiState.revealToast = {
                name: card.cat.name,
                title: card.cat.title,
                breed: card.cat.breed || `${card.cat.stars || 2}星猫咪`,
                rarity: card.cat.rarity,
              };
            }
          } else {
            card.group.visible = true;
            const partP = easeInOutCubic(mapRange(t, 6.0, 7.15));
            const showcaseP = easeInOutCubic(mapRange(t, 10.0, 11.4));
            const climaxRecess = isUR
              ? smoothstep(7.2, 8.2, t) * (1 - smoothstep(9.8, 11.0, t))
              : 0;

            posX = lerp(fanX, lerp(fl.x, fl.x * 1.06, showcaseP) + sideDir * climaxRecess * 4.5, partP);
            posY = lerp(fanY, lerp(fl.y, fl.y + 0.25, showcaseP), partP) + Math.sin(liveTime * 1.4 + i * 1.1) * 0.08 * showcaseP;
            posZ = lerp(fanZ, lerp(fl.z, fl.z + 0.5, showcaseP) - climaxRecess * 4.0, partP);
            rotY = lerp(0, fl.rotY, partP);
            rotZ = lerp(-fanAngleRad, fl.rotZ, partP);
            scale = lerp(1.0, 0.80, partP);
            popAmt = card.rarity === 'SSR' ? 0.62 : card.rarity === 'SR' ? 0.32 : 0.16;
          }

          card.group.position.set(posX, posY, posZ);
          card.cardPivot.rotation.set(rotX, rotY, rotZ);
          card.group.scale.setScalar(scale);
          card.setEffects({
            camera: this.camera,
            time: liveTime,
            popAmount: popAmt,
            breathTime: liveTime + i * 0.9,
            revealShimmer,
            auraOpacity,
            auraScale,
            beamOpacity,
            shadowOpacity: t >= 3.3 && t < 6.4 ? 0.45 : 0.22,
            fxOpacity: preset.fxOpacity,
          });
        }
      }

      // --- FINAL HIGHEST-RARITY HERO CARD ---
      const heroStackZ = isSingle ? 0.25 : 0.56;
      let hX = 0, hY = stackBaseY, hZ = heroStackZ;
      let hRotX = 0, hRotY = Math.PI + stackYaw, hRotZ = 0;
      let hScale = 1.0;
      let hCrack = 0, hRift = 0, hPop = 0, hShimmer = 0, hStarRings = 0, hAuraOp = 0, hAuraSc = 1.0, hBeamOp = 0;

      if (t < 6.0) {
        const settleCenterP = easeInOutCubic(mapRange(t, 3.3, 4.3));
        hY = lerp(stackBaseY, isSingle ? 1.45 : 4.25, settleCenterP) + Math.sin(t * 2.1) * 0.09 * settleCenterP;
        hZ = lerp(heroStackZ, isSingle ? -0.4 : -3.2, settleCenterP);
        hRotY = Math.PI + stackYaw * (1 - settleCenterP);
        hScale = lerp(1.0, isSingle ? 1.0 : 0.78, settleCenterP);
        heroCard.group.visible = riseP > 0.02;
      } else if (t < 7.5) {
        heroCard.group.visible = true;
        const buildP = mapRange(t, 6.0, 7.5);
        const eBuild = easeInOutCubic(buildP);
        hY = lerp(isSingle ? 1.45 : 4.25, 0.75, eBuild) + Math.sin(t * 4.2) * 0.08 * (1 - buildP * 0.5);
        hZ = lerp(isSingle ? -0.4 : -3.2, 2.5, eBuild);
        hRotY = Math.PI + Math.sin(buildP * Math.PI * 2.0) * (isUR ? 0.14 : 0.06);
        hRotX = lerp(0, -0.05, eBuild);
        hRotZ = Math.sin(buildP * Math.PI) * (isUR ? 0.04 : 0.015);
        hScale = lerp(isSingle ? 1.0 : 0.78, isUR ? 1.06 : 1.02, eBuild);

        hCrack = isUR ? smoothstep(0.12, 0.95, buildP) : isSSR ? smoothstep(0.25, 0.95, buildP) * 0.55 : 0;
        hAuraOp = smoothstep(0.05, 0.85, buildP) * (isUR ? 0.85 : isSSR ? 0.62 : heroRarity === 'SR' ? 0.42 : 0.22);
        hAuraSc = lerp(0.85, isUR ? 1.55 : 1.25, eBuild);
      } else if (t < 8.7) {
        heroCard.group.visible = true;
        const flipRaw = mapRange(t, 7.5, 8.7);
        const approachP = easeOutCubic(flipRaw);
        const turnP = easeInOutQuart(mapRange(t, 7.52, 8.48));

        hY = lerp(0.75, 0.48, approachP);
        hZ = lerp(2.5, 5.4, approachP);
        hRotY = lerp(Math.PI, 0.0, turnP);
        hRotX = Math.sin(turnP * Math.PI) * -0.14;
        hRotZ = Math.sin(turnP * Math.PI) * 0.08;
        hScale = lerp(isUR ? 1.06 : 1.02, 1.11, approachP);

        hShimmer = mapRange(t, 7.82, 8.65);
        hCrack = isUR ? (1 - smoothstep(7.55, 8.2, t)) : 0;
        if (isUR) {
          hRift = smootherstep(7.88, 8.70, t);
          hPop = easeOutCubic(mapRange(t, 8.02, 8.95));
        } else if (isSSR) {
          hPop = easeOutCubic(mapRange(t, 8.10, 8.85)) * 0.78;
        } else {
          hPop = easeOutCubic(mapRange(t, 8.15, 8.85)) * (heroRarity === 'SR' ? 0.42 : 0.22);
        }
        hAuraOp = lerp(isUR ? 0.85 : 0.55, isUR ? 0.95 : 0.50, flipRaw);
        hAuraSc = lerp(1.4, 1.65, flipRaw);
      } else if (t < 10.0) {
        heroCard.group.visible = true;
        const climaxP = mapRange(t, 8.7, 10.0);
        hY = 0.48 + Math.sin(climaxP * Math.PI) * 0.16;
        hZ = lerp(5.4, 5.6, easeOutCubic(climaxP));
        hRotY = Math.sin(climaxP * Math.PI * 1.5) * 0.22;
        hRotX = Math.cos(climaxP * Math.PI) * -0.06;
        hScale = lerp(1.11, 1.13, easeOutCubic(climaxP));

        hRift = isUR ? 1.0 : 0;
        hPop = isUR ? easeOutCubic(mapRange(t, 8.02, 9.10)) : isSSR ? 0.80 : heroRarity === 'SR' ? 0.45 : 0.24;
        hStarRings = isUR ? easeOutCubic(mapRange(t, 8.70, 9.45)) : isSSR ? easeOutCubic(mapRange(t, 8.75, 9.5)) * 0.62 : 0;
        hAuraOp = (1 - smoothstep(9.0, 10.0, t)) * (isUR ? 0.88 : isSSR ? 0.62 : heroRarity === 'SR' ? 0.45 : 0.22);
        hAuraSc = lerp(1.65, 2.25, climaxP);
        hBeamOp = isSSR ? (1 - smoothstep(8.9, 9.9, t)) * 0.45 : 0;
      } else {
        heroCard.group.visible = true;
        const settleP = easeInOutCubic(mapRange(t, 10.0, 11.4));
        const idlePhase = liveTime - 10.0;
        hY = lerp(0.42, 0.22, settleP) + Math.sin(idlePhase * 1.45) * 0.12;
        hZ = lerp(5.6, 4.4, settleP);
        hRotY = Math.sin(idlePhase * 0.92) * 0.20 + liveMouseX * 0.28;
        hRotX = Math.cos(idlePhase * 0.75) * 0.06 + liveMouseY * 0.18;
        hRotZ = -liveMouseX * 0.03;
        hScale = lerp(1.12, 1.04, settleP);

        hRift = isUR ? 1.0 : 0;
        hPop = isUR ? 1.0 : isSSR ? 0.80 : heroRarity === 'SR' ? 0.45 : 0.24;
        hStarRings = isUR ? 0.72 : isSSR ? 0.44 : 0;
        hAuraOp = isUR ? 0.22 : isSSR ? 0.16 : 0;
        hAuraSc = 1.42;
      }

      heroCard.group.position.set(hX, hY, hZ);
      heroCard.cardPivot.rotation.set(hRotX, hRotY, hRotZ);
      heroCard.group.scale.setScalar(hScale);
      heroCard.setEffects({
        camera: this.camera,
        time: liveTime,
        popAmount: hPop,
        breathTime: liveTime,
        crackGlow: hCrack,
        riftOpen: hRift,
        revealShimmer: hShimmer,
        starRingsOpacity: hStarRings,
        auraOpacity: hAuraOp,
        auraScale: hAuraSc,
        beamOpacity: hBeamOp,
        shadowOpacity: t >= 7.5 ? 0.18 : 0.40,
        fxOpacity: preset.fxOpacity,
      });
    }

    // --- 5. SUMMONING CIRCLES, INWARD PARTICLES & MYTHIC BURST ---
    this._updateSummoningCircles(t, heroRarity);
    this._updateInwardParticles(t, heroRarity, preset.particleScale);
    this._updateMythicArrival(t, heroRarity, preset.particleScale);

    // --- 6. LUXURY METALLIC BANNER & RESULT ACTIONS ---
    if (t >= 8.70) {
      const meta = RARITY_META[heroRarity] || RARITY_META.R;
      const bIn = easeOutCubic(mapRange(t, 8.72, 9.28));
      const bStay = isUR || isSSR ? lerp(1.0, 0.92, smoothstep(10.0, 11.2, t)) : lerp(1.0, 0.85, smoothstep(10.0, 11.2, t));
      this.uiState.mythicBanner = {
        superLabel: meta.label,
        mainLabel: `${heroCard.cat.title} · ${heroCard.cat.name}`,
        breedLabel: `${heroCard.cat.breed || (heroCard.cat.stars + '星甄选猫咪')}  ·  ${heroCard.cat.code || heroCard.cat.id}`,
        rarity: heroRarity,
        opacity: bIn * bStay,
        progress: bIn,
      };
    }

    if (t >= 10.15) {
      this.uiState.showActions = true;
      this.uiState.actionsOpacity = easeOutCubic(mapRange(t, 10.15, 10.95));
      this.uiState.phase = t >= 11.98 ? 'complete' : 'showcase';
    }
  }

  _updateCamera(t, heroRarity, mouseX = 0, mouseY = 0) {
    const isUR = heroRarity === 'UR';
    const keys = [
      { t: 0.00, pos: [0.0, 3.6, 31.0], look: [0.0, 0.6, 0.0] },
      { t: 1.20, pos: [0.0, 1.0, 22.8], look: [0.0, 0.4, 0.0] },
      { t: 1.85, pos: [1.1, 4.1, 16.2], look: [0.2, 4.3, 0.0] },
      { t: 2.55, pos: [0.0, 2.8, 19.8], look: [0.0, 2.2, 0.0] },
      { t: 3.40, pos: [0.0, 5.2, 27.6], look: [0.0, -0.3, -0.8] },
      { t: 5.95, pos: [0.0, 4.6, 26.8], look: [0.0, -0.4, -0.8] },
      { t: 7.45, pos: [0.0, 1.4, isUR ? 18.8 : 20.0], look: [0.0, 0.85, 2.2] },
      { t: 8.70, pos: [0.0, 1.55, isUR ? 23.4 : 23.8], look: [0.0, 0.88, 5.4] },
      { t: 10.0, pos: [0.0, 1.15, isUR ? 24.0 : 24.4], look: [0.0, 0.52, 5.0] },
      { t: 11.4, pos: [0.0, 0.95, 25.8], look: [0.0, 0.22, 2.4] },
      { t: 12.0, pos: [0.0, 0.95, 25.8], look: [0.0, 0.22, 2.4] },
    ];

    let seg = 0;
    for (let i = 0; i < keys.length - 1; i++) {
      if (t >= keys[i].t && t <= keys[i + 1].t) {
        seg = i;
        break;
      }
    }
    const a = keys[seg];
    const b = keys[Math.min(seg + 1, keys.length - 1)];
    const localP = smootherstep(a.t, b.t, t);

    this._vCamPos.set(
      lerp(a.pos[0], b.pos[0], localP) + mouseX * 0.65,
      lerp(a.pos[1], b.pos[1], localP) + mouseY * 0.35,
      lerp(a.pos[2], b.pos[2], localP)
    );
    this._vCamLook.set(
      lerp(a.look[0], b.look[0], localP),
      lerp(a.look[1], b.look[1], localP),
      lerp(a.look[2], b.look[2], localP)
    );

    this.camera.position.copy(this._vCamPos);
    this.camera.lookAt(this._vCamLook);
    this.camera.updateMatrixWorld(true);
  }

  _updateSummoningCircles(t, rarity) {
    if (rarity !== 'UR' && rarity !== 'SSR') {
      this.circleGroup.visible = false;
      return;
    }
    const fadeIn = smoothstep(6.05, 6.75, t);
    const fadeOut = 1 - smoothstep(8.35, 9.6, t);
    const op = fadeIn * fadeOut;
    if (op <= 0.005) {
      this.circleGroup.visible = false;
      return;
    }
    this.circleGroup.visible = true;
    const activeLayers = rarity === 'UR' ? 3 : 1;

    this.circleLayers.forEach((layer, idx) => {
      layer.mesh.visible = idx < activeLayers;
      if (!layer.mesh.visible) return;
      const stagger = smoothstep(6.05 + idx * 0.22, 6.65 + idx * 0.22, t);
      layer.mesh.scale.setScalar(lerp(0.38, 1.0, easeOutCubic(stagger)));
      layer.mesh.rotation.z = (t - 6.0) * layer.speed * 1.4;
      layer.mat.uniforms.uTime.value = t;
      layer.mat.uniforms.uOpacity.value = op * stagger * (idx === 0 ? 0.92 : idx === 1 ? 0.72 : 0.56);
    });
  }

  _updateInwardParticles(t, rarity, pScale = 1.0) {
    if (t < 6.0 || t > 7.95) {
      this.inwardPoints.visible = false;
      return;
    }
    const p = mapRange(t, 6.0, 7.65);
    const fade = smoothstep(6.0, 6.3, t) * (1 - smoothstep(7.45, 7.92, t));
    const strength = rarity === 'UR' ? 0.92 : rarity === 'SSR' ? 0.62 : rarity === 'SR' ? 0.35 : 0.16;
    this.inwardPoints.visible = fade > 0.01;
    this.inwardMat.opacity = fade * strength;

    const active = Math.floor(this.inwardCount * pScale);
    const arr = this.inwardGeo.attributes.position.array;
    for (let i = 0; i < this.inwardCount; i++) {
      if (i >= active) {
        arr[i * 3] = 0; arr[i * 3 + 1] = -999; arr[i * 3 + 2] = -999;
        continue;
      }
      const m = this._inwardMeta[i];
      const lp = clamp((p - m.delay * 0.45) / (1 - m.delay * 0.45), 0, 1);
      const pull = easeInCubic(lp);
      const r = lerp(m.radius, 0.35, pull);
      const a = m.angle + lp * m.spin;
      arr[i * 3] = Math.cos(a) * r;
      arr[i * 3 + 1] = 0.8 + Math.sin(a) * r * 0.85;
      arr[i * 3 + 2] = lerp(m.zStart, 2.3, pull);
    }
    this.inwardGeo.attributes.position.needsUpdate = true;
  }

  _updateMythicArrival(t, rarity, pScale = 1.0) {
    const isUR = rarity === 'UR';
    const isSSR = rarity === 'SSR';
    const isSR = rarity === 'SR';

    if ((isUR || isSSR) && t >= 8.68 && t <= 10.05) {
      const sp = mapRange(t, 8.68, 9.98);
      this.shockwaveMesh.visible = true;
      this.shockwaveMat.uniforms.uProgress.value = easeOutQuint(sp);
      this.shockwaveMat.uniforms.uOpacity.value =
        smoothstep(0.0, 0.08, sp) * (1 - smoothstep(0.35, 1.0, sp)) * (isUR ? 0.88 : 0.45);
      this.shockwaveMesh.scale.setScalar(isUR ? 1.0 : 0.72);
    } else {
      this.shockwaveMesh.visible = false;
    }

    if (t >= 8.70 && (isUR || isSSR || isSR)) {
      const age = t - 8.70;
      const baseCount = isUR ? this.burstCount : isSSR ? 110 : 48;
      const activeCount = Math.floor(baseCount * pScale);
      const fade = smoothstep(0.0, 0.06, age) * (1 - smoothstep(1.35, 3.25, age));
      this.burstPoints.visible = fade > 0.008;
      this.burstMat.opacity = fade * (isUR ? 0.94 : isSSR ? 0.68 : 0.42);

      const arr = this.burstGeo.attributes.position.array;
      for (let i = 0; i < this.burstCount; i++) {
        if (i >= activeCount) {
          arr[i * 3] = 0; arr[i * 3 + 1] = -999; arr[i * 3 + 2] = -999;
          continue;
        }
        const m = this._burstMeta[i];
        const dampT = (1 - Math.exp(-m.drag * age)) / m.drag;
        arr[i * 3] = m.x0 + m.vx * dampT;
        arr[i * 3 + 1] = m.y0 + m.vy * dampT - 0.5 * m.gravity * age * age * 0.42;
        arr[i * 3 + 2] = m.z0 + m.vz * dampT;
      }
      this.burstGeo.attributes.position.needsUpdate = true;
    } else {
      this.burstPoints.visible = false;
    }

    if (isUR && t >= 8.70 && t <= 10.45) {
      const age = t - 8.70;
      const fade = smoothstep(0.0, 0.12, age) * (1 - smoothstep(0.95, 1.72, age));
      const activeShards = Math.floor(this.shardCount * pScale);
      this.shardsGroup.visible = fade > 0.01;
      for (const sm of this.shardMats) sm.opacity = fade * 0.94;

      for (let i = 0; i < this.shardCount; i++) {
        const mesh = this.shardMeshes[i];
        if (i >= activeShards || fade <= 0.01) {
          mesh.visible = false;
          continue;
        }
        const m = this._shardMeta[i];
        mesh.visible = true;
        const dT = easeOutCubic(clamp(age / 1.65, 0, 1)) * 1.45;
        mesh.position.set(
          m.x0 + m.vx * dT,
          m.y0 + m.vy * dT - 0.4 * age * age,
          m.z0 + m.vz * dT
        );
        mesh.rotation.set(m.rotX * age + i, m.rotY * age, m.rotZ * age);
        mesh.scale.setScalar(m.scale * (0.45 + 0.55 * fade));
      }
    } else {
      this.shardsGroup.visible = false;
    }
  }

  _updateAmbientDust(t) {
    const arr = this.dustGeo.attributes.position.array;
    for (let i = 0; i < this.dustCount; i++) {
      const m = this._dustMeta[i];
      arr[i * 3] = m.x + Math.sin(t * 0.45 + m.phase) * 0.65 + m.driftX * t;
      arr[i * 3 + 1] = ((m.y + m.driftY * t + 9) % 18) - 9;
      arr[i * 3 + 2] = m.z + Math.cos(t * 0.35 + m.phase) * 0.45;
    }
    this.dustGeo.attributes.position.needsUpdate = true;
  }

  _setCosmosMood(cosmosAmount) {
    const c = clamp(cosmosAmount, 0, 1);
    // Gently shift the bright strawberry-milk studio toward dreamy cotton-candy rosy-lavender twilight on UR climax!
    if (this.stage.velvetMesh) {
      this.stage.velvetMesh.material.color.setRGB(
        lerp(1.0, 0.92, c),
        lerp(1.0, 0.78, c),
        lerp(1.0, 0.95, c)
      );
    }
    if (this.stage.starfieldMat) {
      this.stage.starfieldMat.opacity = lerp(0.65, 0.98, c);
    }
    if (this.stage.keyLight) {
      this.stage.keyLight.intensity = lerp(1.75, 2.05, c);
    }
  }
}
