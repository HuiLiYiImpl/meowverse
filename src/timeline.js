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
import { resolveEnvTheme } from './renderer/card-composition-factory.js';
import {
  createSummoningCircleMaterial,
  createShockwaveMaterial,
} from './shaders.js';

export const TIMELINE_DURATION = 12.0;
export const SINGLE_TIMELINE_DURATION = 6.8;

const FAN_ANGLES_DEG = [-24, -12, 0, 12, 24];

// Clean 2×3 Collector Showcase Grid with natural 3/4 perspective tilt showing thick stuffed-card volume!
const SIX_PACK_SLOTS = [
  { x: -5.45, y:  3.50, z: -0.55, rotY:  0.28, rotZ:  0.025 }, // 0: top-left
  { x:  0.00, y:  3.62, z: -0.15, rotY:  0.18, rotZ: -0.010 }, // 1: top-center
  { x:  5.45, y:  3.50, z: -0.55, rotY: -0.26, rotZ: -0.025 }, // 2: top-right
  { x: -5.45, y: -2.60, z:  0.35, rotY:  0.26, rotZ: -0.020 }, // 3: bottom-left
  { x:  5.45, y: -2.60, z:  0.35, rotY: -0.26, rotZ:  0.020 }, // 4: bottom-right
  { x:  0.00, y: -2.52, z:  0.88, rotY:  0.22, rotZ:  0.010 }, // 5: bottom-center (Hero)
];
const SIX_PACK_SCALE = 0.415;
const SINGLE_PACK_SCALE = 0.84;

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

function createFireworkStarTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.28, 'rgba(255, 252, 255, 0.92)');
  g.addColorStop(0.62, 'rgba(255, 232, 244, 0.36)');
  g.addColorStop(1, 'rgba(255, 220, 236, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);

  // Crisp 4-point firework diamond glint
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? 27 : 6.5;
    const px = 32 + Math.cos(a) * r;
    const py = 32 + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GachaTimeline {
  constructor(scene, camera, packOrPacks, rendererDeps, stageRefs) {
    this.scene = scene;
    this.camera = camera;
    this.packs = Array.isArray(packOrPacks) ? packOrPacks : [packOrPacks];
    this.pack = this.packs[0];
    this.textureLoader = rendererDeps.textureLoader;
    this.materialFactory = rendererDeps.materialFactory;
    this.compositionFactory = rendererDeps.compositionFactory;
    this.effectController = rendererDeps.effectController;
    this.renderer = rendererDeps.renderer || null;
    if (this.renderer && this.textureLoader?.setRenderer) {
      this.textureLoader.setRenderer(this.renderer);
    }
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
    this.fireworkTex = createFireworkStarTexture();

    this._initSummoningCircles();
    this._initShockwave();
    this._initInwardParticles();
    this._initBurstParticles();
    this._initCrystalShards();
    this._initConfettiCannons();
    this._initFireworkBlooms();
    this._initAmbientStardust();

    this._vCamPos = new THREE.Vector3();
    this._vCamLook = new THREE.Vector3();
    this._vTmp = { x: 0, y: 0, z: 0 };
    this._dummyObj = new THREE.Object3D();
    this._shaderAnchorCard = null;

    // Live state-transition pose/camera/dust smoothing (zero per-frame heap allocation; cleared in seek())
    this._transition = null;
    this._transitionWeight = 1;
    this._transitionCamFromPos = new THREE.Vector3();
    this._transitionCamFromQuat = new THREE.Quaternion();
    this._transitionCamToQuat = new THREE.Quaternion();
    this._transitionPackSlots = this.packs.map(() => ({
      active: false,
      pos: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      scale: new THREE.Vector3(1, 1, 1),
      toQuat: new THREE.Quaternion(),
    }));
    this._transitionTmpEuler = new THREE.Euler();
    this._lastDustTime = 0;
    this.dustTimeOffset = 0;
    this._frameSlotQueue = Promise.resolve();

    // Deterministic fake-out reversal state & pre-allocated climax palette (zero per-frame alloc!)
    this._fakeout = { active: false, fakeRarity: null, kind: null };
    this._climaxCols = {
      srA: new THREE.Color(0x9b72ff),
      srB: new THREE.Color(0xd2b8ff),
      ssrA: new THREE.Color(0xff9e78),
      ssrB: new THREE.Color(0xffd7a8),
      urA: new THREE.Color(0xff6da8),
      urB: new THREE.Color(0xb48eff),
      urC: new THREE.Color(0xffb396),
      prismA: new THREE.Color(0x7ee8ff),
      prismB: new THREE.Color(0xd49eff),
      innerWarm: new THREE.Color(0xfff4f8),
    };

    // Pre-allocated dynamic 3D environment state & scratch colors (ZERO per-frame heap allocations!)
    this._heroEnvTheme = resolveEnvTheme('pink-nebula');
    this._envActiveThemeId = null;
    this._envCurrent = { ssr: 0, ur: 0, theme: this._heroEnvTheme };
    this._envCols = {
      idleFog: new THREE.Color(0xfbd6e8),
      idleSheen: new THREE.Color(0xfff5fa),
      idleRim: new THREE.Color(0xff9cc8),
      idleKey: new THREE.Color(0xfff2e8),
      idleHemiSky: new THREE.Color(0xfff4f8),
      idleHemiGnd: new THREE.Color(0xe8a4c4),
      idleSoftL: new THREE.Color(0xfff0ea),
      idleSoftR: new THREE.Color(0xebd0ff),
      ssrFog: new THREE.Color(),
      ssrSheen: new THREE.Color(),
      ssrRim: new THREE.Color(),
      ssrKey: new THREE.Color(),
      urFog: new THREE.Color(),
      urSheen: new THREE.Color(),
      urRim: new THREE.Color(),
      urKey: new THREE.Color(),
      urHemiSky: new THREE.Color(0xc8a4f2),
      urHemiGnd: new THREE.Color(0x4a2458),
      urSoftL: new THREE.Color(0xff8ed0),
      urSoftR: new THREE.Color(0x88b4ff),
      tmp: new THREE.Color(),
    };
    this._syncEnvThemeColors(this._heroEnvTheme);

    // Seed confetti instanceColor & particle buffers upfront so USE_INSTANCING_COLOR
    // and vertex attributes are finalized BEFORE shader precompilation!
    this._seedDeterministicParticles(this.seed, 'UR');

    this.uiState = {
      introTitleOpacity: 0,
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'idle',
    };
  }

  /**
   * Build a permanent hidden UR shader-anchor card (never disposed!) and precompile EVERY
   * WebGL shader & D3D11/ANGLE pipeline state object during startup preloading:
   * - Matches EffectComposer's HalfFloat linear readBuffer render target (`compileAsync`)
   * - Warms both front-face & back-face card shaders, shadow depth shaders, pack tear fibers/glow/flakes,
   *   summoning circles, shockwave, particles, pom-pom shards, instanced confetti & fireworks.
   * - Keeps `_shaderAnchorCard` permanently alive so `clearCards()` NEVER drops WebGLProgram `usedTimes` to 0!
   */
  async warmupShaders(renderer, composer) {
    if (!renderer || !composer) return;
    this.renderer = renderer;
    this.textureLoader?.setRenderer?.(renderer);
    this.textureLoader?.preuploadTemplates?.(renderer);

    if (!this._shaderAnchorCard) {
      const cardModelTemplate = await this.textureLoader.loadCardModel();
      const { backTex, backReliefTex } = this.textureLoader.getCardBackTextures();
      const emptyTex = this.textureLoader.getEmptyTexture();
      const dummyCat = {
        id: '__shader_anchor__',
        name: 'Anchor',
        rarity: 'UR',
        stars: 5,
        variantId: 'prism_crystal',
        appearance: this.compositionFactory.compose({
          seed: 1,
          collectorId: '__shader_anchor__',
          rarity: 'UR',
          stars: 5,
          forcedVariantId: 'prism_crystal',
        }),
      };
      const profile = this.compositionFactory.resolveRenderProfile(dummyCat);
      const bgEntry = await this.textureLoader.loadBackground(profile.background);
      const fxTex = await this.textureLoader.loadEffect(profile.appearance.effectId, profile.effect.image);
      const frameTex = this.textureLoader.getFrameTexture(profile.appearance.frameId, profile.frame, 'UR');

      this._shaderAnchorCard = new PrismCardRenderer({
        card: dummyCat,
        profile,
        textures: {
          cardModelTemplate,
          backgroundTex: bgEntry?.sharpTex || emptyTex,
          backgroundBlurTex: bgEntry?.blurTex || emptyTex,
          subjectTex: emptyTex,
          subjectShadowTex: emptyTex,
          subjectBlurTex: null,
          isOpaquePhoto: false,
          frameTex,
          effectTex: fxTex || emptyTex,
          textTex: emptyTex,
          backTex,
          backReliefTex,
        },
        materialFactory: this.materialFactory,
        textureLoader: this.textureLoader,
        trackedSubjectKeys: [],
      });
      this._shaderAnchorCard.group.visible = false;
      this.scene.add(this._shaderAnchorCard.group);
    }

    await this.recompileShaders(renderer, composer);
  }

  /**
   * Compile all scene shaders for the current EffectComposer readBuffer & shadow state,
   * then execute 2 tiny hidden warmup passes (front + back) to lock in GPU/ANGLE PSOs.
   */
  async recompileShaders(renderer, composer) {
    if (!renderer || !composer) return;
    const anchor = this._shaderAnchorCard;
    const pk0 = this.packs[0];

    // Save current visibility/transform state of lazy-shown elements
    const saved = [];
    const showTemp = (obj, extraRestore = null) => {
      if (!obj) return;
      saved.push({ obj, visible: obj.visible, extraRestore });
      obj.visible = true;
    };

    // Place anchor card inside camera frustum at tiny 0.0001 scale so zero visual artifacts occur
    if (anchor) {
      showTemp(anchor.group, () => {
        anchor.group.position.set(0, 0, 0);
        anchor.group.scale.setScalar(1);
        anchor.cardPivot.rotation.set(0, 0, 0);
      });
      anchor.group.position.set(0, 0.5, 4.0);
      anchor.group.scale.setScalar(0.0001);
      anchor.cardPivot.rotation.set(0, 0, 0);
      showTemp(anchor.subjectMesh);
      showTemp(anchor.subjectShadowMesh);
      showTemp(anchor.fxMesh);
      showTemp(anchor.textMesh);
      showTemp(anchor.auraMesh);
      showTemp(anchor.beamMesh);
      showTemp(anchor.tableShadowMesh);
      showTemp(anchor.starRingsGroup);
      showTemp(anchor.saturnGroup);
      showTemp(anchor.pomCharmGroup);
      showTemp(anchor.surfaceAnimMesh);
      anchor.uniforms.uFxOpacity.value = 0.85;
      anchor.uniforms.uPop.value = 1.0;
      anchor.uniforms.uCrackGlow.value = 0.5;
      anchor.uniforms.uRiftOpen.value = 1.0;
      anchor.uniforms.uRevealShimmer.value = 0.5;
      anchor.uniforms.uCraftType.value = 3.0;
      if (anchor.subjectShadowMat) anchor.subjectShadowMat.opacity = 0.2;
      if (anchor.auraMat) anchor.auraMat.opacity = 0.2;
      if (anchor.beamMat) anchor.beamMat.opacity = 0.2;
    }

    // Temporarily reveal lazy pack tear meshes (fibers, internal glow, all 3 flake/fluff materials)
    if (pk0) {
      showTemp(pk0.group);
      showTemp(pk0.fiberFrontMesh);
      showTemp(pk0.fiberBackMesh);
      showTemp(pk0.stripFiberMesh);
      showTemp(pk0.innerGlowPlane);
      for (let i = 0; i < Math.min(3, pk0.flakes.length); i++) {
        const fl = pk0.flakes[i];
        showTemp(fl, () => fl.scale.setScalar(1));
        fl.scale.setScalar(0.0001);
      }
    }

    // Temporarily reveal all lazy timeline FX meshes (circles, shockwave, particles, pom shards, confetti, fireworks)
    const fxScaleRestore = (obj) => {
      const sx = obj.scale.x, sy = obj.scale.y, sz = obj.scale.z;
      obj.scale.setScalar(0.0001);
      return () => obj.scale.set(sx, sy, sz);
    };
    showTemp(this.circleGroup, fxScaleRestore(this.circleGroup));
    for (const layer of this.circleLayers) showTemp(layer.mesh);
    showTemp(this.shockwaveMesh, fxScaleRestore(this.shockwaveMesh));
    showTemp(this.inwardPoints, fxScaleRestore(this.inwardPoints));
    showTemp(this.burstPoints, fxScaleRestore(this.burstPoints));
    showTemp(this.shardsGroup, fxScaleRestore(this.shardsGroup));
    for (let i = 0; i < Math.min(5, this.shardMeshes.length); i++) showTemp(this.shardMeshes[i]);
    showTemp(this.confettiMesh, fxScaleRestore(this.confettiMesh));
    showTemp(this.miniConfettiMesh, fxScaleRestore(this.miniConfettiMesh));
    showTemp(this.fireworkPoints, fxScaleRestore(this.fireworkPoints));

    // Seed at least instance 0 matrix on InstancedMeshes so the draw executes valid non-zero transform
    this._dummyObj.position.set(0, 0, 0);
    this._dummyObj.rotation.set(0, 0, 0);
    this._dummyObj.scale.setScalar(0.0001);
    this._dummyObj.updateMatrix();
    this.confettiMesh.setMatrixAt(0, this._dummyObj.matrix);
    this.confettiMesh.instanceMatrix.needsUpdate = true;
    this.miniConfettiMesh.setMatrixAt(0, this._dummyObj.matrix);
    this.miniConfettiMesh.instanceMatrix.needsUpdate = true;

    const prevTarget = renderer.getRenderTarget();
    try {
      // 1. Parallel async compile targeting EffectComposer's exact HalfFloat linear readBuffer!
      renderer.setRenderTarget(composer.readBuffer);
      if (typeof renderer.compileAsync === 'function') {
        await renderer.compileAsync(this.scene, this.camera);
      } else {
        renderer.compile(this.scene, this.camera);
      }
      renderer.setRenderTarget(prevTarget);

      // 2. Execute 2 hidden warmup frames (front-facing + back-facing) to finalize shadow-map depth
      //    shaders, UnrealBloomPass, OutputPass, and Windows ANGLE D3D11 PSOs upfront!
      composer.render();
      if (anchor) {
        anchor.cardPivot.rotation.y = Math.PI;
        composer.render();
      }
    } catch (err) {
      renderer.setRenderTarget(prevTarget);
      console.warn('[GachaTimeline] shader warmup warning:', err);
    } finally {
      for (let i = saved.length - 1; i >= 0; i--) {
        const s = saved[i];
        s.obj.visible = s.visible;
        if (s.extraRestore) s.extraRestore();
      }
      if (anchor) anchor.group.visible = false;
    }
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

  _initConfettiCannons() {
    // 3D tumbling metallic foil confetti ribbons & party streamers (dual cannons + center pop)
    this.confettiCount = 176;
    const geo = new THREE.PlaneGeometry(0.42, 0.20, 2, 1);
    // Gentle 3D curved ribbon arch so tumbling strips catch specular highlights
    const posAttr = geo.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      posAttr.setZ(i, Math.abs(x) < 0.01 ? 0.045 : -0.02);
    }
    geo.computeVertexNormals();

    this.confettiMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.26,
      metalness: 0.44,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1,
      fog: false,
    });
    this.confettiMesh = new THREE.InstancedMesh(geo, this.confettiMat, this.confettiCount);
    this.confettiMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.confettiMesh.frustumCulled = false;
    this.confettiMesh.visible = false;
    this.fxGroup.add(this.confettiMesh);
    this._confettiMeta = [];

    // Mini confetti pops for supporting fan cards in 6-pull mode
    this.miniConfettiCount = 45;
    this.miniConfettiMat = this.confettiMat.clone();
    this.miniConfettiMesh = new THREE.InstancedMesh(geo, this.miniConfettiMat, this.miniConfettiCount);
    this.miniConfettiMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.miniConfettiMesh.frustumCulled = false;
    this.miniConfettiMesh.visible = false;
    this.fxGroup.add(this.miniConfettiMesh);
    this._miniConfettiMeta = [];
  }

  _initFireworkBlooms() {
    // 3 staggered aerial starburst firework blooms (礼花绽放) behind/above the revealed card
    this.fireworkCount = 240;
    const pos = new Float32Array(this.fireworkCount * 3);
    const col = new Float32Array(this.fireworkCount * 3);
    this.fireworkGeo = new THREE.BufferGeometry();
    this.fireworkGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.fireworkGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.fireworkMat = new THREE.PointsMaterial({
      size: 0.92,
      map: this.fireworkTex,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.NormalBlending,
      fog: false,
    });
    this.fireworkPoints = new THREE.Points(this.fireworkGeo, this.fireworkMat);
    this.fireworkPoints.frustumCulled = false;
    this.fireworkPoints.visible = false;
    this.fxGroup.add(this.fireworkPoints);
    this._fireworkMeta = [];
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

  _nextFrame() {
    return new Promise((resolve) => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => resolve());
      } else {
        setTimeout(resolve, 16);
      }
    });
  }

  _acquireFrameSlot(loadToken) {
    const next = this._frameSlotQueue.then(() => this._nextFrame());
    this._frameSlotQueue = next.catch(() => {});
    return next.then(() => loadToken === this._drawLoadToken);
  }

  _preuploadCardTextures(cardRenderer, subjEntry = null) {
    if (!this.renderer || !this.textureLoader || !cardRenderer) return;
    const tl = this.textureLoader;
    tl.preuploadTexture(cardRenderer.textTex, this.renderer);
    const u = cardRenderer.uniforms;
    if (u) {
      tl.preuploadTexture(u.tSubject?.value, this.renderer);
      tl.preuploadTexture(u.tBackground?.value, this.renderer);
      tl.preuploadTexture(u.tBackgroundBlur?.value, this.renderer);
      tl.preuploadTexture(u.tFrame?.value, this.renderer);
      tl.preuploadTexture(u.tEffect?.value, this.renderer);
    }
    if (cardRenderer.subjectShadowMat?.map) {
      tl.preuploadTexture(cardRenderer.subjectShadowMat.map, this.renderer);
    }
    if (subjEntry) {
      tl.preuploadTexture(subjEntry.tex, this.renderer);
      if (subjEntry.shadowTex) tl.preuploadTexture(subjEntry.shadowTex, this.renderer);
      if (subjEntry.blurTex) tl.preuploadTexture(subjEntry.blurTex, this.renderer);
    }
  }

  /**
   * Snapshot current live pack & camera poses before a mode switch (`idle -> preparing`,
   * `preparing -> playing`, or `showcase -> preparing`) so the next phase blends smoothly
   * over `durationSec` instead of snapping or teleporting.
   */
  captureTransition(durationSec = 0.28, { includePacks = true, includeCamera = true } = {}) {
    const dur = Math.max(0.05, Number(durationSec) || 0.28);
    this.camera.updateMatrixWorld(true);
    this._transitionCamFromPos.copy(this.camera.position);
    this._transitionCamFromQuat.copy(this.camera.quaternion);

    let anyPack = false;
    for (let i = 0; i < this.packs.length; i++) {
      const pk = this.packs[i];
      const slot = this._transitionPackSlots[i];
      if (includePacks && pk && pk.group.visible) {
        slot.active = true;
        slot.pos.copy(pk.group.position);
        slot.quat.copy(pk.group.quaternion);
        slot.scale.copy(pk.group.scale);
        anyPack = true;
      } else {
        slot.active = false;
      }
    }

    if (!includeCamera && !anyPack) {
      this._transition = null;
      this._transitionWeight = 1;
      return;
    }

    this._transition = {
      elapsed: 0,
      dur,
      includeCamera: Boolean(includeCamera),
      includePacks: Boolean(includePacks && anyPack),
    };
    this._transitionWeight = 0;
  }

  /**
   * Advance active live transition blend by `dt` seconds.
   * Only called from the live `_animate()` loop; `window.seek()` clears transitions.
   */
  stepTransition(dt) {
    if (!this._transition) return;
    this._transition.elapsed += Math.max(0, dt);
    const rawP = clamp(this._transition.elapsed / this._transition.dur, 0, 1);
    this._transitionWeight = smoothstep(0, 1, rawP);
    if (rawP >= 1) {
      this._transition = null;
      this._transitionWeight = 1;
    }
  }

  clearTransition() {
    this._transition = null;
    this._transitionWeight = 1;
    this.dustTimeOffset = 0;
    this._envCurrent.ssr = 0;
    this._envCurrent.ur = 0;
  }

  /**
   * Smoothly decay any active SSR/UR sky & stage lighting back to warm strawberry studio (~0.9s).
   */
  stepEnvironmentDecay(dt) {
    const step = Math.max(0, dt || 0);
    if (this._envCurrent.ssr <= 0.002 && this._envCurrent.ur <= 0.002) {
      this._envCurrent.ssr = 0;
      this._envCurrent.ur = 0;
      return;
    }
    const factor = Math.exp(-step * 4.2);
    this._envCurrent.ssr *= factor;
    this._envCurrent.ur *= factor;
    if (this._envCurrent.ssr < 0.003) this._envCurrent.ssr = 0;
    if (this._envCurrent.ur < 0.003) this._envCurrent.ur = 0;
  }

  _syncEnvThemeColors(theme) {
    if (!theme || this._envActiveThemeId === theme.id) return;
    this._envActiveThemeId = theme.id;
    const ec = this._envCols;
    ec.ssrFog.set(theme.ssr.fog);
    ec.ssrSheen.set(theme.ssr.sheen);
    ec.ssrRim.set(theme.ssr.rim);
    ec.ssrKey.set(theme.ssr.keyTint);
    ec.urFog.set(theme.ur.fog);
    ec.urSheen.set(theme.ur.sheen);
    ec.urRim.set(theme.ur.rim);
    ec.urKey.set(theme.ur.keyTint);
    ec.urSoftL.set(theme.ur.auroraA);
    ec.urSoftR.set(theme.ur.auroraB);

    const skyU = this.stage?.skyDomeMat?.uniforms;
    if (skyU) {
      skyU.uSsrTop.value.set(theme.ssr.skyTop);
      skyU.uSsrMid.value.set(theme.ssr.skyMid);
      skyU.uSsrLow.value.set(theme.ssr.skyLow);
      skyU.uSsrRay.value.set(theme.ssr.rayCol);
      skyU.uUrTop.value.set(theme.ur.skyTop);
      skyU.uUrMid.value.set(theme.ur.skyMid);
      skyU.uUrLow.value.set(theme.ur.skyLow);
      skyU.uAuroraA.value.set(theme.ur.auroraA);
      skyU.uAuroraB.value.set(theme.ur.auroraB);
    }
  }

  /**
   * Align ambient stardust time across state transitions so particles keep drifting smoothly forward.
   */
  syncDustContinuity(nextBaseTime) {
    this.dustTimeOffset = this._lastDustTime - (Number(nextBaseTime) || 0);
  }

  _applyCameraTransitionBlend() {
    if (!this._transition || !this._transition.includeCamera || this._transitionWeight >= 0.9999) return;
    const w = this._transitionWeight;
    this.camera.position.lerpVectors(this._transitionCamFromPos, this.camera.position, w);
    this._transitionCamToQuat.copy(this.camera.quaternion);
    this.camera.quaternion.slerpQuaternions(this._transitionCamFromQuat, this._transitionCamToQuat, w);
    this.camera.updateMatrixWorld(true);
  }

  _applyPacksTransitionBlend() {
    if (!this._transition || !this._transition.includePacks || this._transitionWeight >= 0.9999) return;
    const w = this._transitionWeight;
    for (let i = 0; i < this.packs.length; i++) {
      const slot = this._transitionPackSlots[i];
      const pk = this.packs[i];
      if (!slot.active || !pk || !pk.group.visible) continue;

      pk.group.position.lerpVectors(slot.pos, pk.group.position, w);
      slot.toQuat.copy(pk.group.quaternion);
      pk.group.quaternion.slerpQuaternions(slot.quat, slot.toQuat, w);
      pk.group.scale.lerpVectors(slot.scale, pk.group.scale, w);
      pk.syncLightPosition();

      if (this._packPoses && this._packPoses[i]) {
        this._transitionTmpEuler.setFromQuaternion(pk.group.quaternion, 'XYZ');
        this._packPoses[i].x = pk.group.position.x;
        this._packPoses[i].y = pk.group.position.y;
        this._packPoses[i].z = pk.group.position.z;
        this._packPoses[i].rotX = this._transitionTmpEuler.x;
        this._packPoses[i].rotY = this._transitionTmpEuler.y;
        this._packPoses[i].rotZ = this._transitionTmpEuler.z;
      }
    }
  }

  /**
   * Two-phase progressive card loading with frame-paced canvas & GPU texture uploads:
   * - Phase 1a: Launches all network downloads & off-thread `img.decode()` in parallel.
   * - Phase 1b: Builds each card's 2D canvases and incrementally pre-uploads GPU textures
   *   (`renderer.initTexture()`) spread across animation frames when `stagger: true` so the
   *   pack-opening animation never suffers a 60–120ms multi-card build/upload burst!
   * - Phase 2: Streams full-resolution `subject.webp` in the background (Hero card strictly first,
   *   concurrency = 2 for downloads, serialized 1-per-frame canvas & GPU upload gates) and hot-swaps in place.
   */
  async loadDraw(drawResult, { stagger = false } = {}) {
    this.clearCards();
    const loadToken = (this._drawLoadToken = (this._drawLoadToken || 0) + 1);
    this.drawResult = drawResult;
    this.seed = (drawResult.seed >>> 0) || 20260501;

    const isSix = drawResult.cards.length > 1;
    const heroSpec = drawResult.cards[drawResult.cards.length - 1];
    const heroSpecCraft = heroSpec?.variantId || heroSpec?.appearance?.variantId || null;
    this._heroEnvTheme = resolveEnvTheme(heroSpec?.appearance?.backgroundId || null);
    const fakeRng = mulberry32((this.seed ^ 0x7135a9c3) >>> 0);
    let fakeout = { active: false, fakeRarity: null, kind: null };
    if (drawResult.forceFakeout && heroSpec?.rarity === 'UR') {
      fakeout = { active: true, fakeRarity: fakeRng() < 0.5 ? 'SR' : 'SSR', kind: 'ur_reversal' };
    } else if (heroSpec?.rarity === 'UR' && fakeRng() < 0.25) {
      fakeout = { active: true, fakeRarity: fakeRng() < 0.5 ? 'SR' : 'SSR', kind: 'ur_reversal' };
    } else if (heroSpecCraft === 'prism_crystal' && heroSpec?.rarity !== 'UR') {
      fakeout = { active: true, fakeRarity: heroSpec?.rarity || 'SR', kind: 'prism_shatter' };
    }
    this._fakeout = fakeout;
    drawResult._fakeoutActive = fakeout.active;
    drawResult._fakeoutRarity = fakeout.fakeRarity;
    drawResult._fakeoutKind = fakeout.kind;

    const heroPackIdx = isSix ? 5 : 0;
    this.packs.forEach((pk, idx) => {
      pk.reseedFlakes(this.seed + idx * 7919);
      const cardForPack = isSix ? (drawResult.cards[idx] || heroSpec) : drawResult.cards[0];
      const packCraft = cardForPack?.variantId || cardForPack?.appearance?.variantId || null;
      if (idx === heroPackIdx && fakeout.active && fakeout.kind === 'ur_reversal') {
        // Disguise hero pack slit glow as SR/SSR until the dramatic shatter reversal at t=7.42s!
        pk.setRarityColor(fakeout.fakeRarity, { isPrism: false });
      } else {
        pk.setRarityColor(cardForPack?.rarity || drawResult.highestRarity, {
          isPrism: packCraft === 'prism_crystal',
        });
      }
    });

    this.textureLoader.setPrefetchPaused(true);

    const cardModelTemplate = await this.textureLoader.loadCardModel();
    if (loadToken !== this._drawLoadToken) return;
    const { backTex, backReliefTex } = this.textureLoader.getCardBackTextures();

    // Phase 1a: Kick off all image downloads & off-thread decoding concurrently
    const cardSpecs = drawResult.cards.map((cat, idx) => {
      const profile = this.compositionFactory.resolveRenderProfile(cat);
      const subjectUrl = cat.cutout || cat.image;
      const thumbnailUrl = cat.thumbnail || null;
      const artStyle = cat.artStyle || null;
      const hasAlpha = typeof cat.hasAlpha === 'boolean' ? cat.hasAlpha : null;
      const forceOpaque = artStyle === 'full_art' || hasAlpha === false;

      let rawImgPromise = Promise.resolve(null);
      const hasHd = Boolean(this.textureLoader.getCachedSubject(subjectUrl, { isPreview: false, forceOpaque }));
      if (!hasHd) {
        const useThumb = Boolean(thumbnailUrl && thumbnailUrl !== subjectUrl);
        const targetUrl = useThumb ? thumbnailUrl : subjectUrl;
        if (!this.textureLoader.getCachedSubject(targetUrl, { isPreview: useThumb, forceOpaque })) {
          rawImgPromise = this.textureLoader.loadImageSafe(targetUrl, { priority: 'high' });
        }
      }

      return {
        cat,
        idx,
        profile,
        subjectUrl,
        thumbnailUrl,
        artStyle,
        hasAlpha,
        bgPromise: this.textureLoader.loadBackground(profile.background),
        fxPromise: this.textureLoader.loadEffect(profile.appearance.effectId, profile.effect.image),
        rawImgPromise,
      };
    });

    // Phase 1b: Build cards & incrementally pre-upload GPU textures across separate frames when `stagger` is true
    const pendingUpgrades = [];
    const builtCards = [];

    for (let i = 0; i < cardSpecs.length; i++) {
      const spec = cardSpecs[i];
      const [bgEntry, fxTex, preloadedImg] = await Promise.all([
        spec.bgPromise,
        spec.fxPromise,
        spec.rawImgPromise,
      ]);
      if (loadToken !== this._drawLoadToken) {
        for (const c of builtCards) c.dispose();
        return;
      }

      const subjInit = await this.textureLoader.loadSubjectInitial({
        subjectUrl: spec.subjectUrl,
        thumbnailUrl: spec.thumbnailUrl,
        priority: 'high',
        artStyle: spec.artStyle,
        hasAlpha: spec.hasAlpha,
        preloadedImg,
      });
      if (loadToken !== this._drawLoadToken) {
        if (subjInit?.key) this.textureLoader.releaseSubject(subjInit.key);
        for (const c of builtCards) c.dispose();
        return;
      }

      const subjEntry = subjInit?.entry || null;
      const frameTex = this.textureLoader.getFrameTexture(
        spec.profile.appearance.frameId,
        spec.profile.frame,
        spec.cat.rarity
      );
      const textTex = this.textureLoader.createTextOverlayTexture(spec.cat);

      const cardRenderer = new PrismCardRenderer({
        card: spec.cat,
        profile: spec.profile,
        textures: {
          cardModelTemplate,
          backgroundTex: bgEntry?.sharpTex || this.textureLoader.getEmptyTexture(),
          backgroundBlurTex: bgEntry?.blurTex || this.textureLoader.getEmptyTexture(),
          subjectTex: subjEntry?.tex || this.textureLoader.getEmptyTexture(),
          subjectShadowTex: subjEntry?.shadowTex || this.textureLoader.getEmptyTexture(),
          subjectBlurTex: subjEntry?.blurTex || null,
          isOpaquePhoto: Boolean(subjEntry?.isOpaquePhoto),
          frameTex,
          effectTex: fxTex,
          textTex,
          backTex,
          backReliefTex,
        },
        materialFactory: this.materialFactory,
        textureLoader: this.textureLoader,
        trackedSubjectKeys: subjInit?.key ? [subjInit.key] : [],
      });

      builtCards.push(cardRenderer);

      if (subjInit?.needsUpgrade && spec.subjectUrl) {
        pendingUpgrades.push({
          idx: spec.idx,
          isHero: spec.idx === drawResult.cards.length - 1,
          subjectUrl: spec.subjectUrl,
          artStyle: spec.artStyle,
          hasAlpha: spec.hasAlpha,
          renderer: cardRenderer,
        });
      }

      // Separate canvas generation from GPU `texImage2D` upload across frames in live mode
      if (stagger) {
        await this._nextFrame();
        if (loadToken !== this._drawLoadToken) {
          for (const c of builtCards) c.dispose();
          return;
        }
      }

      this._preuploadCardTextures(cardRenderer, subjEntry);

      if (stagger && i < cardSpecs.length - 1) {
        await this._nextFrame();
        if (loadToken !== this._drawLoadToken) {
          for (const c of builtCards) c.dispose();
          return;
        }
      }
    }

    // Guard if another draw or clearCards ran while Phase 1 awaited
    if (loadToken !== this._drawLoadToken) {
      for (const c of builtCards) c.dispose();
      return;
    }

    for (const c of builtCards) {
      this.cards.push(c);
      this.cardsGroup.add(c.group);
    }

    this._seedDeterministicParticles(this.seed, drawResult.highestRarity);

    // Phase 2: Stream full-res HD textures while pack tears & cards reveal (Hero first, max concurrency 2,
    // with serialized 1-per-frame canvas resample & GPU pre-upload gates!)
    if (pendingUpgrades.length > 0) {
      this._streamHdUpgrades(pendingUpgrades, loadToken, { stagger });
    } else {
      this.textureLoader.setPrefetchPaused(false);
    }
  }

  _streamHdUpgrades(tasks, loadToken, { stagger = false } = {}) {
    // Hero centerpiece card always upgrades first, followed by supporting cards
    const queue = [...tasks].sort((a, b) => Number(b.isHero) - Number(a.isHero));
    const concurrency = Math.min(2, queue.length);
    let cursor = 0;

    const worker = async () => {
      while (cursor < queue.length && loadToken === this._drawLoadToken) {
        const item = queue[cursor++];
        try {
          const hdEntry = await this.textureLoader.loadSubject(item.subjectUrl, {
            isPreview: false,
            priority: item.isHero ? 'high' : 'auto',
            retain: true,
            artStyle: item.artStyle || null,
            hasAlpha: typeof item.hasAlpha === 'boolean' ? item.hasAlpha : null,
            waitBeforeCanvas: stagger ? () => this._acquireFrameSlot(loadToken) : null,
          });
          if (!hdEntry) continue;
          if (loadToken !== this._drawLoadToken || item.renderer._disposed) {
            this.textureLoader.releaseSubject(hdEntry.key);
            continue;
          }
          if (stagger) {
            const alive = await this._acquireFrameSlot(loadToken);
            if (!alive || item.renderer._disposed) {
              this.textureLoader.releaseSubject(hdEntry.key);
              continue;
            }
          }
          if (this.renderer) {
            this.textureLoader.preuploadTexture(hdEntry.tex, this.renderer);
            if (hdEntry.shadowTex) this.textureLoader.preuploadTexture(hdEntry.shadowTex, this.renderer);
            if (hdEntry.blurTex) this.textureLoader.preuploadTexture(hdEntry.blurTex, this.renderer);
          }
          item.renderer.setSubjectTextures(hdEntry.tex, hdEntry.shadowTex, hdEntry.key, {
            isOpaquePhoto: Boolean(hdEntry.isOpaquePhoto),
            blurTex: hdEntry.blurTex || null,
          });
        } catch {
          // Keep thumbnail smoothly rendered if HD fetch transiently fails
        }
      }
    };

    Promise.all(Array.from({ length: concurrency }, () => worker())).finally(() => {
      if (loadToken === this._drawLoadToken) {
        this.textureLoader.setPrefetchPaused(false);
      }
    });
  }

  clearCards() {
    this._drawLoadToken = (this._drawLoadToken || 0) + 1;
    this.textureLoader?.setPrefetchPaused(false);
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

    // Seed festive metallic confetti cannons (left cannon + right cannon + center fountain)
    const confettiPalette = [
      new THREE.Color(0xff4a96), // vibrant strawberry pink
      new THREE.Color(0xffbe3d), // champagne gold
      new THREE.Color(0x9b6cff), // taro lavender
      new THREE.Color(0x32c8eb), // crystal mint-sky
      new THREE.Color(0xff7d61), // sweet coral peach
      new THREE.Color(0xff80c2), // sakura candy
      new THREE.Color(0xfff6fa), // pearl milk-cream
    ];
    this._confettiMeta = [];
    for (let i = 0; i < this.confettiCount; i++) {
      const col = confettiPalette[i % confettiPalette.length];
      this.confettiMesh.setColorAt(i, col);

      const zone = i % 3; // 0 = left cannon, 1 = right cannon, 2 = center crown fountain
      let x0, y0, z0, vx, vy, vz, delay;
      if (zone === 0) {
        x0 = -10.8 + (rng() - 0.5) * 1.4;
        y0 = -4.6 + (rng() - 0.5) * 1.2;
        z0 = 2.6 + (rng() - 0.5) * 1.8;
        const ang = 0.62 + rng() * 0.54;
        const spd = 12.2 + rng() * 10.5;
        vx = Math.cos(ang) * spd;
        vy = Math.sin(ang) * spd + 3.4;
        vz = (rng() - 0.5) * 2.2;
        delay = rng() * 0.22;
      } else if (zone === 1) {
        x0 = 10.8 + (rng() - 0.5) * 1.4;
        y0 = -4.6 + (rng() - 0.5) * 1.2;
        z0 = 2.6 + (rng() - 0.5) * 1.8;
        const ang = Math.PI - (0.62 + rng() * 0.54);
        const spd = 12.2 + rng() * 10.5;
        vx = Math.cos(ang) * spd;
        vy = Math.sin(ang) * spd + 3.4;
        vz = (rng() - 0.5) * 2.2;
        delay = rng() * 0.22;
      } else {
        const ang = rng() * Math.PI * 2;
        const rad = 3.5 + rng() * 1.8;
        x0 = Math.cos(ang) * rad;
        y0 = 0.8 + Math.sin(ang) * rad * 0.85;
        z0 = 2.2 + (rng() - 0.5) * 1.6;
        const spd = 6.0 + rng() * 8.2;
        vx = Math.cos(ang) * spd * 1.18;
        vy = Math.sin(ang) * spd * 0.85 + 6.4 + rng() * 4.4;
        vz = (rng() - 0.5) * 2.0;
        delay = rng() * 0.16;
      }

      const isStreamer = i % 5 === 0;
      this._confettiMeta.push({
        x0, y0, z0, vx, vy, vz, delay,
        drag: 1.05 + rng() * 0.75,
        fallSpeed: 1.55 + rng() * 1.45,
        flutterFreq: 3.4 + rng() * 4.6,
        flutterAmp: 0.45 + rng() * 0.85,
        phase: rng() * Math.PI * 2,
        rotX0: rng() * Math.PI * 2,
        rotY0: rng() * Math.PI * 2,
        rotZ0: rng() * Math.PI * 2,
        spinX: (rng() - 0.5) * 11.0,
        spinY: (rng() - 0.5) * 11.0,
        spinZ: (rng() - 0.5) * 9.0,
        sx: isStreamer ? 1.55 + rng() * 0.9 : 0.72 + rng() * 0.65,
        sy: isStreamer ? 0.52 + rng() * 0.25 : 0.75 + rng() * 0.65,
      });
    }
    if (this.confettiMesh.instanceColor) this.confettiMesh.instanceColor.needsUpdate = true;

    // Seed mini fan-card landing confetti pops (9 pieces per supporting card slot 0..4)
    this._miniConfettiMeta = [];
    for (let i = 0; i < this.miniConfettiCount; i++) {
      const slot = Math.floor(i / 9);
      const col = confettiPalette[(i + slot * 2) % confettiPalette.length];
      this.miniConfettiMesh.setColorAt(i, col);
      const fanX = (slot - 2) * 5.25;
      const fanY = -1.15 - Math.abs(slot - 2) * 0.62;
      const fanZ = -1.2 + slot * 0.16;
      const ang = (i % 9) * ((Math.PI * 2) / 9) + (rng() - 0.5) * 0.35;
      const spd = 3.2 + rng() * 4.4;
      this._miniConfettiMeta.push({
        slot,
        x0: fanX + Math.cos(ang) * 1.2,
        y0: fanY + Math.sin(ang) * 1.5,
        z0: fanZ + 0.6,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd + 2.6,
        vz: 1.0 + rng() * 2.0,
        drag: 1.35 + rng() * 0.6,
        spinX: (rng() - 0.5) * 12,
        spinY: (rng() - 0.5) * 12,
        spinZ: (rng() - 0.5) * 10,
        scale: 0.62 + rng() * 0.42,
      });
    }
    if (this.miniConfettiMesh.instanceColor) this.miniConfettiMesh.instanceColor.needsUpdate = true;

    // Seed 3 staggered aerial firework starburst blooms (80 sparks per shell)
    const shells = [
      { cx: -6.4, cy: 4.5, cz: 1.6, delay: 0.04, cols: [0xff4a96, 0xffbe3d, 0xff8bc4] },
      { cx:  6.4, cy: 4.8, cz: 1.6, delay: 0.38, cols: [0x9b6cff, 0x32c8eb, 0xff8ec8] },
      { cx:  0.0, cy: 6.1, cz: 1.0, delay: 0.72, cols: [0xffbe3d, 0xff529c, 0xfff4d6] },
    ];
    const fwColAttr = this.fireworkGeo.attributes.color.array;
    this._fireworkMeta = [];
    const perShell = Math.floor(this.fireworkCount / shells.length);
    for (let i = 0; i < this.fireworkCount; i++) {
      const sIdx = Math.min(Math.floor(i / perShell), shells.length - 1);
      const sh = shells[sIdx];
      const localIdx = i - sIdx * perShell;
      const isInnerRing = localIdx >= perShell * 0.68;

      const cHex = sh.cols[localIdx % sh.cols.length];
      const c = new THREE.Color(cHex);
      fwColAttr[i * 3] = c.r;
      fwColAttr[i * 3 + 1] = c.g;
      fwColAttr[i * 3 + 2] = c.b;

      // Distribute cleanly in a 3D chrysanthemum burst sphere
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      const speed = isInnerRing ? (2.8 + rng() * 2.2) : (5.4 + rng() * 3.6);
      this._fireworkMeta.push({
        shellIdx: sIdx,
        cx: sh.cx,
        cy: sh.cy,
        cz: sh.cz,
        delay: sh.delay + (isInnerRing ? 0.06 : 0),
        vx: Math.sin(phi) * Math.cos(theta) * speed,
        vy: Math.cos(phi) * speed * 0.92 + 0.55,
        vz: Math.sin(phi) * Math.sin(theta) * speed * 0.55,
        drag: isInnerRing ? 1.55 : 1.18 + rng() * 0.32,
        gravity: 1.45 + rng() * 0.65,
        twinklePhase: rng() * Math.PI * 2,
      });
    }
    this.fireworkGeo.attributes.color.needsUpdate = true;
  }

  evaluateIdle(elapsedSec, mouseX = 0, mouseY = 0, manualTearP = 0, sixBlend = 0) {
    this.cardsGroup.visible = false;
    this.circleGroup.visible = false;
    this.shockwaveMesh.visible = false;
    this.inwardPoints.visible = false;
    this.burstPoints.visible = false;
    this.shardsGroup.visible = false;
    this.confettiMesh.visible = false;
    this.miniConfettiMesh.visible = false;
    this.fireworkPoints.visible = false;

    const sb = clamp(sixBlend, 0, 1);
    const easedSb = easeInOutCubic(sb);
    const singleY = 0.36 + Math.sin(elapsedSec * 1.55) * 0.12;
    // Natural 3/4 studio presentation angle (~17 deg) so thick stuffed-card volume & fuzzy silhouette pop immediately!
    const singleRotX = -0.055 + mouseY * 0.16 + Math.sin(elapsedSec * 0.9) * 0.022;
    const singleRotY = 0.29 + mouseX * 0.34 + Math.sin(elapsedSec * 0.72) * 0.095;
    const singleRotZ = -0.022 - mouseX * 0.035;

    for (let i = 0; i < this.packs.length; i++) {
      const pk = this.packs[i];
      const slot = SIX_PACK_SLOTS[i] || SIX_PACK_SLOTS[0];
      const phase = elapsedSec * 1.55 + i * 0.85;
      const bob = Math.sin(phase) * 0.11;

      if (i === 0) {
        pk.group.visible = true;
        pk.group.position.set(
          lerp(0, slot.x, easedSb),
          lerp(singleY, slot.y + bob, easedSb),
          lerp(0, slot.z, easedSb)
        );
        pk.group.rotation.set(
          lerp(singleRotX, -0.05 + mouseY * 0.14 + Math.sin(elapsedSec * 0.85 + i) * 0.02, easedSb),
          lerp(singleRotY, slot.rotY + mouseX * 0.26 + Math.sin(elapsedSec * 0.7 + i) * 0.06, easedSb),
          lerp(singleRotZ, slot.rotZ - mouseX * 0.025, easedSb)
        );
        pk.group.scale.setScalar(lerp(SINGLE_PACK_SCALE, SIX_PACK_SCALE, easedSb));
        pk.updateShellCulling(sb > 0.015);
        pk.setTearState(manualTearP, 0, manualTearP * 0.95);
        pk.syncLightPosition();
      } else {
        pk.group.visible = sb > 0.015;
        if (!pk.group.visible) continue;
        const localBlend = easeOutCubic(clamp((sb - i * 0.04) / 0.80, 0, 1));
        pk.group.position.set(
          lerp(0, slot.x, localBlend),
          lerp(singleY, slot.y + bob, localBlend),
          lerp(-0.45, slot.z, localBlend)
        );
        pk.group.rotation.set(
          -0.05 + mouseY * 0.14 + Math.sin(elapsedSec * 0.85 + i) * 0.02,
          slot.rotY + mouseX * 0.26 + Math.sin(elapsedSec * 0.7 + i) * 0.06,
          slot.rotZ - mouseX * 0.025
        );
        pk.group.scale.setScalar(lerp(0.18, SIX_PACK_SCALE, localBlend));
        pk.updateShellCulling(true);
        const cascadeTear = clamp(manualTearP * 1.15 - i * 0.06, 0, 1);
        pk.setTearState(cascadeTear, 0, cascadeTear * 0.95);
        pk.syncLightPosition();
      }
    }

    this.camera.position.set(mouseX * 0.55, 0.85 + mouseY * 0.35, lerp(29.2, 28.4, easedSb));
    this.camera.lookAt(0, lerp(0.30, 0.45, easedSb), 0);

    this._updateAmbientDust(elapsedSec);
    this._applyEnvironment({
      ssrBlend: this._envCurrent.ssr,
      urBlend: this._envCurrent.ur,
      flash: 0,
      time: elapsedSec,
      theme: this._envCurrent.theme,
    });

    this.uiState = {
      introTitleOpacity: 0,
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'idle',
    };
  }

  /**
   * Evaluate the pre-tear booster pack entrance (0.0s -> 1.18s) immediately on click
   * while server draw & card textures finalize concurrently in the background.
   */
  evaluateIntro(rawT, { hold = false, holdClock = 0, isSix = false } = {}) {
    const t = clamp(Number(rawT) || 0, 0, 1.85);

    this.cardsGroup.visible = false;
    this.circleGroup.visible = false;
    this.shockwaveMesh.visible = false;
    this.inwardPoints.visible = false;
    this.burstPoints.visible = false;
    this.shardsGroup.visible = false;
    this.confettiMesh.visible = false;
    this.miniConfettiMesh.visible = false;
    this.fireworkPoints.visible = false;

    this._updateCamera(t, 'R', 0, 0, isSix);
    this._applyCameraTransitionBlend();
    this._updateAmbientDust(t + holdClock * 1.45 + this.dustTimeOffset);
    this._applyEnvironment({
      ssrBlend: this._envCurrent.ssr,
      urBlend: this._envCurrent.ur,
      flash: 0,
      time: t + holdClock,
      theme: this._envCurrent.theme,
    });

    this._layoutPacksAt(t, isSix, { hold, holdClock, preparing: true });
    this._applyPacksTransitionBlend();

    this.uiState = {
      introTitleOpacity: smoothstep(0.12, 0.55, t) * (1 - smoothstep(1.08, 1.48, t)),
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'preparing',
    };
  }

  /**
   * Playful rhythmic "excited kitten inside plush bag" wiggle offsets while waiting for cards to load.
   * Produces lively double-shake bursts + soft plush squash-and-stretch + tiny hops!
   */
  _computeWaitShake(holdClock, idx = 0, ampScale = 1.0) {
    const ramp = smoothstep(0.0, 0.18, holdClock);
    const phase = holdClock + idx * 0.21;
    const cycleLen = 1.05;
    const cyc = (phase % cycleLen) / cycleLen;
    // Energetic burst during first 62% of each 1.05s cycle, brief playful breather during last 38%
    const burstEnv = cyc < 0.62 ? Math.sin((cyc / 0.62) * Math.PI) : 0.0;
    const burst = Math.pow(Math.max(burstEnv, 0), 0.72) * ramp * ampScale;
    const idleTremble = ramp * ampScale * 0.24;

    const dx = Math.sin(phase * 34.0) * 0.13 * burst;
    const dy = Math.abs(Math.sin(phase * 17.0)) * 0.24 * burst + Math.sin(phase * 6.5) * 0.05 * ramp;
    const rotZ = Math.sin(phase * 28.0) * 0.088 * burst + Math.sin(phase * 13.0) * 0.022 * idleTremble;
    const rotY = Math.cos(phase * 21.0) * 0.115 * burst + Math.sin(phase * 5.2) * 0.04 * ramp;
    const rotX = Math.sin(phase * 24.0 + 0.8) * 0.042 * burst;
    const squeeze = Math.sin(phase * 28.0) * 0.036 * burst;
    return { dx, dy, rotX, rotY, rotZ, squeeze };
  }

  _layoutPacksAt(t, isSix, { hold = false, holdClock = 0, preparing = false } = {}) {
    this._packPoses = [];
    if (t >= 3.48) {
      for (const pk of this.packs) {
        pk.group.visible = false;
        if (pk.innerPointLight) pk.innerPointLight.intensity = 0;
      }
      return;
    }

    if (!isSix) {
      // Single plush booster pack centered — stays strictly upright & parallel while card slides out!
      for (let i = 1; i < this.packs.length; i++) this.packs[i].group.visible = false;
      const pk = this.packs[0];
      const doneDrop = t >= 3.08;
      pk.group.visible = !doneDrop;
      pk.group.scale.setScalar(SINGLE_PACK_SCALE);

      const landP = easeOutCubic(mapRange(t, 0.0, 1.05));
      const hoverY = 0.48 + Math.sin((t + holdClock) * 2.4) * 0.11 * smoothstep(0.6, 1.2, t + holdClock) * (1 - smoothstep(1.85, 2.05, t));
      let packX = 0;
      let packY = lerp(14.5, hoverY, landP);
      let packZ = lerp(-2.2, 0.0, landP);
      let packRotX = lerp(0.28, 0.0, landP);
      let packRotY = Math.sin(t * 2.6) * 0.26 * (1 - smoothstep(1.0, 1.25, t));
      let packRotZ = lerp(-0.14, 0.0, landP);

      if (hold) {
        const w = this._computeWaitShake(holdClock, 0, 1.0);
        packX += w.dx;
        packY += w.dy;
        packRotX += w.rotX;
        packRotY += w.rotY;
        packRotZ += w.rotZ;
        pk.group.scale.set(
          SINGLE_PACK_SCALE * (1 + w.squeeze),
          SINGLE_PACK_SCALE * (1 - w.squeeze),
          SINGLE_PACK_SCALE * (1 + w.squeeze * 0.45)
        );
      } else if (preparing && t > 0.85) {
        // Gentle pre-shake anticipation right as pack lands while server draw is in flight
        const preRamp = smoothstep(0.85, 1.18, t);
        const w = this._computeWaitShake((t - 0.85) * 1.4, 0, 0.45 * preRamp);
        packX += w.dx;
        packY += w.dy;
        packRotZ += w.rotZ;
        packRotY += w.rotY;
      }

      const tearP = easeInOutCubic(mapRange(t, 1.20, 1.92));
      const detachP = mapRange(t, 1.88, 2.44);
      pk.setTearState(tearP, detachP, Math.max(0, t - 1.20));

      if (t >= 1.20 && t < 2.02) {
        const pullWave = Math.sin(tearP * Math.PI);
        packRotZ += pullWave * 0.04;
        packRotY -= pullWave * 0.10;
      }

      // Phase B (2.02 -> 2.68): Slide empty pouch straight DOWN along its own plane (zero tilt into card!)
      const extractP = easeInOutCubic(mapRange(t, 2.02, 2.68));
      packY -= extractP * 5.35;

      // Phase C (2.68 -> 3.08): Only AFTER card has 100% cleared the mouth, pouch drops briskly backward off-screen!
      if (t >= 2.68) {
        const dropRaw = mapRange(t, 2.68, 3.08);
        const dropP = dropRaw * dropRaw;
        packY -= dropRaw * 6.5 + dropP * 14.5;
        packZ -= smoothstep(0, 0.35, dropRaw) * 1.4 + dropP * 1.8;
        packRotX -= dropP * 0.24; // tilts gently BACKWARD away from card, never forward into it!
        packRotZ -= dropP * 0.16;
      }
      pk.group.position.set(packX, packY, packZ);
      pk.group.rotation.set(packRotX, packRotY, packRotZ);
      pk.updateShellCulling(false);
      pk.syncLightPosition();
      this._packPoses[0] = { x: packX, y: packY, z: packZ, rotX: packRotX, rotY: packRotY, rotZ: packRotZ, scale: SINGLE_PACK_SCALE };
      return;
    }

    // 6-Pull Mode: All 6 Plush Packs in 2×3 Showcase Formation with Cascade Foil Tear & Clean Slide-Out!
    for (let i = 0; i < this.packs.length; i++) {
      const pk = this.packs[i];
      const slot = SIX_PACK_SLOTS[i] || SIX_PACK_SLOTS[0];

      const enterDelay = i * 0.05;
      const landP = easeOutCubic(mapRange(t, enterDelay, 0.92 + enterDelay));
      const settleHold = 1 - smoothstep(1.75 + i * 0.06, 1.95 + i * 0.06, t);
      const hoverY = slot.y + Math.sin((t + holdClock) * 2.2 + i * 0.8) * 0.09 * smoothstep(0.6, 1.2, t + holdClock) * settleHold;
      let packX = slot.x;
      let packY = lerp(slot.y + 11.5, hoverY, landP);
      let packZ = lerp(slot.z - 2.0, slot.z, landP);
      let packRotX = lerp(0.26, 0.0, landP);
      let packRotY = slot.rotY + Math.sin(t * 2.2 + i) * 0.14 * (1 - smoothstep(0.95, 1.2, t));
      let packRotZ = lerp(slot.rotZ - 0.10, slot.rotZ, landP);
      let squeeze = 0;

      if (hold) {
        const w = this._computeWaitShake(holdClock, i, 0.92);
        packX += w.dx * 0.72;
        packY += w.dy * 0.78;
        packRotX += w.rotX;
        packRotY += w.rotY;
        packRotZ += w.rotZ;
        squeeze = w.squeeze;
      } else if (preparing && t > 0.82) {
        const preRamp = smoothstep(0.82, 1.18, t);
        const w = this._computeWaitShake((t - 0.82) * 1.4, i, 0.42 * preRamp);
        packX += w.dx * 0.72;
        packY += w.dy * 0.78;
        packRotZ += w.rotZ;
        packRotY += w.rotY;
        squeeze = w.squeeze;
      }

      // Staggered cascade tear across all 6 plush packs (1.12s -> 2.14s)
      const tearStart = 1.12 + i * 0.075;
      const tearP = easeInOutCubic(mapRange(t, tearStart, tearStart + 0.64));
      const detachP = mapRange(t, tearStart + 0.60, tearStart + 1.08);
      pk.setTearState(tearP, detachP, Math.max(0, t - tearStart));

      const extractStart = 1.88 + i * 0.06;
      const extractEnd = extractStart + 0.68;

      if (t >= tearStart && t < extractStart) {
        const pullWave = Math.sin(tearP * Math.PI);
        packRotZ += pullWave * 0.036;
        packRotY -= pullWave * 0.08;
      }

      // Phase B: Pull empty pouch straight DOWN parallel to its card while card slides UP out of the mouth!
      const extractP = easeInOutCubic(mapRange(t, extractStart, extractEnd));
      const downDist = extractP * 2.25;
      packX += Math.sin(packRotZ) * downDist;
      packY -= Math.cos(packRotZ) * downDist;

      // Phase C: Only AFTER card has 100% cleared the mouth, drop pouch briskly downward & slightly backward!
      const dropEnd = extractEnd + 0.52;
      const doneDrop = t >= dropEnd;
      pk.group.visible = !doneDrop;
      if (Math.abs(squeeze) > 1e-4) {
        pk.group.scale.set(
          SIX_PACK_SCALE * (1 + squeeze),
          SIX_PACK_SCALE * (1 - squeeze),
          SIX_PACK_SCALE * (1 + squeeze * 0.45)
        );
      } else {
        pk.group.scale.setScalar(SIX_PACK_SCALE);
      }

      if (t >= extractEnd) {
        const dropRaw = mapRange(t, extractEnd, dropEnd);
        const dropP = dropRaw * dropRaw;
        packY -= dropRaw * 6.5 + dropP * 15.5;
        packZ -= smoothstep(0, 0.35, dropRaw) * 1.2 + dropP * 1.8;
        packRotX -= dropP * 0.24; // tilts gently BACKWARD away from cards, never forward!
        packRotZ -= dropP * 0.14;
      }

      pk.group.position.set(packX, packY, packZ);
      pk.group.rotation.set(packRotX, packRotY, packRotZ);
      pk.updateShellCulling(true);
      pk.syncLightPosition();
      this._packPoses[i] = {
        x: packX,
        y: packY,
        z: packZ,
        rotX: packRotX,
        rotY: packRotY,
        rotZ: packRotZ,
        scale: SIX_PACK_SCALE,
        extractStart,
        extractEnd,
      };
    }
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
    const heroCraft = heroCard.craftVariant || null;
    const heroCraftCode = heroCard.craftCode || 0;
    const maxCraftCodeInDraw = cards.reduce((m, c) => Math.max(m, c.craftCode || 0), 0);
    const effectiveCelebrateRarity =
      isUR || maxCraftCodeInDraw >= 3 ? 'UR' :
      isSSR || maxCraftCodeInDraw >= 2 ? 'SSR' :
      heroRarity === 'SR' || maxCraftCodeInDraw >= 1 ? 'SR' : 'R';

    const preset = this.effectController?.getPreset() || { particleScale: 1.0, fxOpacity: 0.9 };
    const liveTime = liveOverrides && typeof liveOverrides.liveTime === 'number' ? liveOverrides.liveTime : t;
    const liveMouseX = liveOverrides && typeof liveOverrides.mouseX === 'number' ? liveOverrides.mouseX : 0;
    const liveMouseY = liveOverrides && typeof liveOverrides.mouseY === 'number' ? liveOverrides.mouseY : 0;
    const hoveredIdx = liveOverrides && typeof liveOverrides.hoveredCardIdx === 'number' ? liveOverrides.hoveredCardIdx : -1;
    const dustOffset = liveOverrides && typeof liveOverrides.dustOffset === 'number' ? liveOverrides.dustOffset : 0;

    this.uiState = {
      introTitleOpacity: 0,
      revealToast: null,
      mythicBanner: null,
      showActions: false,
      actionsOpacity: 0,
      phase: 'playing',
    };

    const fakeActive = Boolean(this._fakeout?.active);
    const isFakeUR = fakeActive && this._fakeout.kind === 'ur_reversal';
    const isHighClimax = isUR || heroCraftCode >= 3;
    const isReversedNow = !fakeActive || t >= 7.42;
    const effectiveMoodUR = isUR && isReversedNow;

    // --- 1. CAMERA FIRST (so PrismCardRenderer computes exact `uView` parallax for current frame!) ---
    this._updateCamera(t, heroRarity, liveMouseX, liveMouseY, !isSingle, {
      isHighClimax,
      isFakeout: fakeActive,
    });
    if (liveOverrides) this._applyCameraTransitionBlend();

    // --- 2. AMBIENT STARDUST & DYNAMIC 3D ENVIRONMENT TRANSFORMATION ---
    this._updateAmbientDust(t + dustOffset);
    const hasUrEnv = isUR || heroCraftCode >= 3;
    const hasSsrEnv = !hasUrEnv && (isSSR || heroCraftCode >= 2);
    let targetSsr = 0;
    let targetUr = 0;
    let targetFlash = 0;

    if (isFakeUR) {
      // Anti-spoiler Fake-out Reversal: disguise until t=7.42s, then INSTANT SKY-CRACK into deep cosmos!
      if (t < 7.42) {
        const fakeScale = this._fakeout.fakeRarity === 'SSR' ? 0.42 : 0.16;
        targetSsr = smoothstep(6.0, 7.35, t) * fakeScale;
      } else {
        const crackAge = t - 7.42;
        const surge = easeOutCubic(clamp(crackAge / 0.38, 0, 1));
        const showcaseLift = lerp(1.0, 0.85, smoothstep(10.0, 11.4, t));
        targetUr = lerp(0.32, 1.0, surge) * showcaseLift;
        targetSsr = (1 - surge) * 0.32;
        const shatterPulse = Math.exp(-crackAge * 7.0) * 1.0;
        const revealPulse = t >= 8.70 ? Math.exp(-(t - 8.70) * 6.8) * 0.68 : 0;
        targetFlash = Math.max(shatterPulse, revealPulse);
      }
    } else if (hasUrEnv) {
      // Two-stage UR / Prism Crystal transformation: ominous cosmic dusk (6.0-7.55s) -> full Aurora Cosmos (7.6-9.05s) -> 15% showcase lift
      const stage1 = smoothstep(5.95, 7.55, t) * 0.54;
      const stage2 = smoothstep(7.60, 9.05, t) * 0.46;
      const showcaseLift = lerp(1.0, 0.85, smoothstep(10.0, 11.4, t));
      targetUr = (stage1 + stage2) * showcaseLift;
      const prismPulse = fakeActive && t >= 7.42 ? Math.exp(-(t - 7.42) * 8.0) * 0.72 : 0;
      const revealPulse = t >= 8.70 ? Math.exp(-(t - 8.70) * 6.8) * (isUR ? 0.78 : 0.56) : 0;
      targetFlash = Math.max(prismPulse, revealPulse);
    } else if (hasSsrEnv) {
      // Two-stage SSR / Holo Laser luminous twilight: warm dusk (6.0-7.55s) -> radiant Tyndall sunset (7.8-9.05s)
      const stage1 = smoothstep(6.0, 7.55, t) * 0.48;
      const stage2 = smoothstep(7.80, 9.05, t) * 0.52;
      const showcaseHold = lerp(1.0, 0.88, smoothstep(10.0, 11.4, t));
      targetSsr = (stage1 + stage2) * showcaseHold;
      targetFlash = t >= 8.70 ? Math.exp(-(t - 8.70) * 7.5) * 0.30 : 0;
    }

    // Preserve silky ~0.9s fade-out when clicking "再来一袋" directly from an SSR/UR showcase (live mode only!)
    const useDecayCarry =
      Boolean(liveOverrides) &&
      t < 2.4 &&
      targetSsr < 0.005 &&
      targetUr < 0.005 &&
      (this._envCurrent.ssr > 0.004 || this._envCurrent.ur > 0.004);

    if (useDecayCarry) {
      this._applyEnvironment({
        ssrBlend: this._envCurrent.ssr,
        urBlend: this._envCurrent.ur,
        flash: 0,
        time: liveTime,
        theme: this._envCurrent.theme,
      });
    } else {
      this._envCurrent.ssr = targetSsr;
      this._envCurrent.ur = targetUr;
      this._envCurrent.theme = this._heroEnvTheme;
      this._applyEnvironment({
        ssrBlend: targetSsr,
        urBlend: targetUr,
        flash: targetFlash,
        time: liveTime,
        theme: this._heroEnvTheme,
      });
    }

    // --- 3. PLUSH BOOSTER PACK(S) (0.0s - 3.45s: 1 pack for single, 6 packs 2×3 cascade for six!) ---
    this._layoutPacksAt(t, !isSingle);
    if (liveOverrides) this._applyPacksTransitionBlend();

    this.uiState.introTitleOpacity =
      smoothstep(0.12, 0.55, t) * (1 - smoothstep(1.08, 1.48, t));

    // --- 4. PRISMDECK FORGE 3D CARDS LIFECYCLE (1.86s - 12.0s: True Inside-Pouch Vertical Slide-Out!) ---
    this.cardsGroup.visible = t >= 1.86;
    if (this.cardsGroup.visible) {
      const sixInPackScale = 0.82 * SIX_PACK_SCALE;     // 0.340 -> card width 2.14 << pack width 2.99!
      const singleInPackScale = 0.82 * SINGLE_PACK_SCALE; // 0.689 -> card width 4.34 << pack width 6.05!

      if (!isSingle) {
        for (let i = 0; i < 5; i++) {
          const card = cards[i];
          const srcSlot = SIX_PACK_SLOTS[i] || SIX_PACK_SLOTS[0];
          const extractStart = 1.88 + i * 0.06;
          const extractEnd = extractStart + 0.68;
          const extractP = easeInOutCubic(mapRange(t, extractStart, extractEnd));
          // Let the empty pouch clear cleanly below before card expands to pre-launch scale!
          const bloomP = easeOutCubic(mapRange(t, extractEnd + 0.14, 3.28));

          const slideLift = lerp(-0.28, 1.85, extractP);
          const readyX = srcSlot.x - Math.sin(srcSlot.rotZ) * slideLift * (1 - bloomP);
          const readyY = srcSlot.y + Math.cos(srcSlot.rotZ) * slideLift;
          const readyZ = srcSlot.z; // Strictly coplanar with pack's exact Z center -> ZERO wall clipping!

          const launchT = 3.30 + i * 0.46;
          const flyDur = 0.58;
          const flyP = mapRange(t, launchT, launchT + flyDur);

          const fanAngleRad = THREE.MathUtils.degToRad(FAN_ANGLES_DEG[i]);
          const fanX = (i - 2) * 5.25;
          const fanY = -1.15 - Math.abs(i - 2) * 0.62;
          const fanZ = -2.4 + i * 0.42;

          const sideDir = i < 2 ? -1 : i > 2 ? 1 : -1;
          const flankPositions = [
            { x: -13.2, y: -1.1, z: -4.2, rotY: 0.18, rotZ: 0.10 },
            { x: -8.6,  y: -1.9, z: -2.6, rotY: 0.14, rotZ: 0.05 },
            { x: -10.8, y:  2.8, z: -5.8, rotY: 0.16, rotZ: -0.05 },
            { x:  8.6,  y: -1.9, z: -2.6, rotY: -0.14, rotZ: -0.05 },
            { x: 13.2,  y: -1.1, z: -4.2, rotY: -0.18, rotZ: -0.10 },
          ];
          const fl = flankPositions[i];

          let posX = readyX, posY = readyY, posZ = readyZ;
          let rotX = 0;
          let rotY = Math.PI + lerp(srcSlot.rotY, 0, bloomP);
          // Because rotY adds Math.PI (face-down), negating rotZ keeps the card 100% coplanar with its pack!
          let rotZ = lerp(-srcSlot.rotZ, 0, bloomP);
          let scale = lerp(sixInPackScale, 0.68, bloomP);
          let auraOpacity = 0, auraScale = 0.7, beamOpacity = 0, revealShimmer = 0, popAmt = 0;

          if (t < launchT) {
            card.group.visible = t >= extractStart;
            if (extractP > 0.18 && t < extractEnd + 0.35) {
              // Subtle magical emergence gleam right as card exits the plush mouth
              auraOpacity = Math.sin(clamp((t - extractStart) / (extractEnd - extractStart + 0.35), 0, 1) * Math.PI) * 0.32;
              auraScale = lerp(0.52, 0.92, extractP);
            }
          } else if (t < 6.0) {
            card.group.visible = true;
            const ep = easeInOutCubic(flyP);
            evalCubicBezier3(
              { x: readyX, y: readyY, z: readyZ },
              { x: lerp(readyX, fanX, 0.42), y: Math.max(readyY, fanY) + 3.0, z: 3.4 },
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
            scale = lerp(0.68, 1.0, ep);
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
              const cf = card.craftVariant;
              this.uiState.revealToast = {
                name: cf ? `${card.cat.name} · ${cf.icon}${cf.shortName}` : card.cat.name,
                title: card.cat.title,
                breed: card.cat.breed || `${card.cat.stars || 2}星猫咪`,
                rarity: card.cat.rarity,
                craftVariant: cf,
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
            const hoverBoost = t >= 10.2 && hoveredIdx === i ? 1.0 : 0.0;
            posY = lerp(fanY, lerp(fl.y, fl.y + 0.25, showcaseP), partP) + Math.sin(liveTime * 1.4 + i * 1.1) * 0.08 * showcaseP + hoverBoost * 0.28;
            posZ = lerp(fanZ, lerp(fl.z, fl.z + 0.5, showcaseP) - climaxRecess * 4.0, partP) + hoverBoost * 0.28;
            rotY = lerp(0, fl.rotY, partP) * (1 - hoverBoost * 0.35);
            rotZ = lerp(-fanAngleRad, fl.rotZ, partP);
            scale = lerp(1.0, 0.80, partP) * (1 + hoverBoost * 0.06);
            popAmt = card.rarity === 'SSR' ? 0.62 : card.rarity === 'SR' ? 0.32 : 0.16;
          }

          card.group.position.set(posX, posY, posZ);
          card.cardPivot.rotation.set(rotX, rotY, rotZ);
          card.group.scale.setScalar(scale);
          // Supporting side cards keep compact Back Emblem Halo ONLY (no wide Saturn ring collision on 6-card stage!)
          const sideHaloVis = card.haloTier > 0 && t >= 10.2
            ? easeOutCubic(mapRange(t, 10.2, 11.1)) * (card.haloTier >= 3 ? 0.56 : card.haloTier === 2 ? 0.44 : 0.34)
            : 0;
          card.setEffects({
            camera: this.camera,
            time: liveTime,
            popAmount: popAmt,
            breathTime: liveTime + i * 0.9,
            revealShimmer,
            starRingsOpacity: sideHaloVis,
            allowSaturnWrap: false,
            compactHalo: true,
            auraOpacity,
            auraScale,
            beamOpacity,
            shadowOpacity: t < extractEnd ? 0 : (t >= 3.3 && t < 6.4 ? 0.45 : 0.22 * bloomP),
            fxOpacity: preset.fxOpacity,
          });
        }
      }

      // --- FINAL HIGHEST-RARITY HERO CARD (True Inside-Pouch Slide-Out -> Clean Bloom!) ---
      const heroSlot = SIX_PACK_SLOTS[5];
      let hX = 0, hY = 0, hZ = 0;
      let hRotX = 0, hRotY = Math.PI, hRotZ = 0;
      let hScale = 1.0;
      let hCrack = 0, hRift = 0, hPop = 0, hShimmer = 0, hStarRings = 0, hAuraOp = 0, hAuraSc = 1.0, hBeamOp = 0;

      if (t < 6.0) {
        if (isSingle) {
          // Single-pull: card sits strictly inside centered plush pouch (z = 0, width 4.34 << pack 6.05),
          // glides straight UP out of open mouth (1.98 -> 2.68) as pouch slides straight DOWN,
          // then blooms seamlessly (2.68 -> 3.10) to match t=6.0 pose with zero jump!
          const extractP = easeInOutCubic(mapRange(t, 1.98, 2.68));
          const postClearP = easeOutCubic(mapRange(t, 2.74, 3.10));
          hX = 0;
          hY = lerp(lerp(-0.07, 2.55, extractP), 1.45, postClearP);
          hZ = lerp(0.0, -0.4, postClearP);
          hRotY = Math.PI;
          hRotZ = 0;
          hScale = lerp(singleInPackScale, 1.0, postClearP);
          heroCard.group.visible = t >= 1.96;
          if (extractP > 0.15 && t < 3.0) {
            hAuraOp = Math.sin(clamp((t - 1.98) / 1.02, 0, 1) * Math.PI) * 0.36;
            hAuraSc = lerp(0.65, 1.15, extractP);
          }
        } else {
          // Six-pull Hero (Slot 5, bottom-center): slides strictly UP inside Slot 5's coplanar interior,
          // then blooms & ascends cleanly to center stage after all 6 pouches have dropped away!
          const extractStart = 1.88 + 5 * 0.06; // 2.18s
          const extractEnd = extractStart + 0.68; // 2.86s
          const extractP = easeInOutCubic(mapRange(t, extractStart, extractEnd));
          const bloomP = easeOutCubic(mapRange(t, extractEnd + 0.14, 3.32));
          const settleCenterP = easeInOutCubic(mapRange(t, 3.32, 4.30));

          const slideLift = lerp(-0.28, 1.95, extractP);
          const readyX = heroSlot.x - Math.sin(heroSlot.rotZ) * slideLift * (1 - bloomP);
          const readyY = heroSlot.y + Math.cos(heroSlot.rotZ) * slideLift;
          const readyZ = heroSlot.z;

          hX = lerp(readyX, 0, settleCenterP);
          hY = lerp(readyY, 4.25, settleCenterP) + Math.sin(t * 2.1) * 0.09 * settleCenterP;
          hZ = lerp(readyZ, -3.2, settleCenterP);
          hRotY = Math.PI + lerp(heroSlot.rotY, 0, bloomP);
          hRotZ = lerp(-heroSlot.rotZ, 0, bloomP);
          hScale = lerp(sixInPackScale, 0.78, bloomP);
          heroCard.group.visible = t >= extractStart;
          if (extractP > 0.18 && t < extractEnd + 0.35) {
            hAuraOp = Math.sin(clamp((t - extractStart) / (extractEnd - extractStart + 0.35), 0, 1) * Math.PI) * 0.38;
            hAuraSc = lerp(0.55, 1.0, extractP);
          }
        }
      } else if (t < 7.5) {
        heroCard.group.visible = true;
        const buildP = mapRange(t, 6.0, 7.5);
        const eBuild = easeInOutCubic(buildP);
        // Tense high-frequency pre-flip charge tremor + dramatic 140ms hit-stop coil at t=7.42s!
        const tremorEnv = isHighClimax ? smoothstep(7.05, 7.40, t) * (1 - smoothstep(7.42, 7.49, t)) : 0;
        const tremorX = tremorEnv * Math.sin(t * 68.0) * (fakeActive ? 0.09 : 0.055);
        const tremorY = tremorEnv * Math.cos(t * 59.0) * (fakeActive ? 0.06 : 0.038);
        const hitStopCoil = isHighClimax && t >= 7.42
          ? Math.sin(clamp((t - 7.42) / 0.08, 0, 1) * Math.PI) * (fakeActive ? 0.085 : 0.05)
          : 0;
        hX = tremorX;
        hY = lerp(isSingle ? 1.45 : 4.25, 0.75, eBuild) + Math.sin(t * 4.2) * 0.08 * (1 - buildP * 0.5) + tremorY;
        hZ = lerp(isSingle ? -0.4 : -3.2, 2.5, eBuild) - hitStopCoil * 3.8;
        hRotY = Math.PI + Math.sin(buildP * Math.PI * 2.0) * (isUR ? 0.14 : 0.06);
        hRotX = lerp(0, -0.05, eBuild);
        hRotZ = Math.sin(buildP * Math.PI) * (isUR ? 0.04 : 0.015) + tremorX * 0.45;
        hScale = lerp(isSingle ? 1.0 : 0.78, isHighClimax ? 1.06 : 1.02, eBuild) * (1 - hitStopCoil);

        const crackMult = isFakeUR && t < 7.42
          ? (this._fakeout.fakeRarity === 'SSR' ? 0.52 : 0.25)
          : (isUR ? 1.0 : (isSSR || heroCraftCode >= 3) ? 0.65 : 0);
        const shatterCrackBoost = fakeActive && t >= 7.42 ? 1.0 : 0;
        hCrack = Math.max(smoothstep(0.12, 0.95, buildP) * crackMult, shatterCrackBoost);
        hAuraOp = smoothstep(0.05, 0.85, buildP) * (
          isFakeUR && t < 7.42
            ? (this._fakeout.fakeRarity === 'SSR' ? 0.58 : 0.40)
            : (isUR ? 0.88 : isSSR || heroCraftCode >= 3 ? 0.66 : heroRarity === 'SR' ? 0.42 : 0.22)
        );
        hAuraSc = lerp(0.85, isHighClimax ? 1.58 : 1.25, eBuild) + (fakeActive && t >= 7.42 ? 0.35 : 0);
      } else if (t < 8.7) {
        heroCard.group.visible = true;
        const flipRaw = mapRange(t, 7.5, 8.7);
        const approachP = easeOutCubic(flipRaw);
        const turnP = easeInOutQuart(mapRange(t, 7.52, 8.48));
        const launchPop = isHighClimax ? Math.exp(-Math.max(0, t - 7.50) * 11.0) * (fakeActive ? 0.10 : 0.06) : 0;

        hY = lerp(0.75, 0.48, approachP);
        hZ = lerp(2.5, 5.4, approachP);
        hRotY = lerp(Math.PI, 0.0, turnP);
        hRotX = Math.sin(turnP * Math.PI) * -0.14;
        hRotZ = Math.sin(turnP * Math.PI) * 0.08;
        hScale = lerp(isHighClimax ? 1.06 : 1.02, 1.11, approachP) * (1 + launchPop);

        hShimmer = mapRange(t, 7.82, 8.65);
        hCrack = isHighClimax ? (1 - smoothstep(7.55, 8.2, t)) : 0;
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
        const craftRingScale = heroCraftCode >= 3 ? 0.86 : heroCraftCode >= 2 ? 0.68 : heroCraftCode >= 1 ? 0.52 : 0;
        hStarRings = isUR
          ? easeOutCubic(mapRange(t, 8.70, 9.45)) * 0.94
          : (isSSR || heroCraftCode >= 1)
            ? easeOutCubic(mapRange(t, 8.75, 9.5)) * Math.max(isSSR ? 0.74 : 0, craftRingScale)
            : 0;
        hAuraOp = (1 - smoothstep(9.0, 10.0, t)) * Math.max(
          isUR ? 0.88 : isSSR ? 0.62 : heroRarity === 'SR' ? 0.45 : 0.22,
          heroCraftCode >= 3 ? 0.86 : heroCraftCode >= 2 ? 0.66 : heroCraftCode >= 1 ? 0.50 : 0
        );
        hAuraSc = lerp(1.65, 2.25, climaxP);
        hBeamOp = isSSR ? (1 - smoothstep(8.9, 9.9, t)) * 0.45 : 0;
      } else {
        heroCard.group.visible = true;
        const settleP = easeInOutCubic(mapRange(t, 10.0, 11.4));
        const idlePhase = liveTime - 10.0;
        const heroHover = t >= 10.2 && hoveredIdx === cards.length - 1 ? 1.0 : 0.0;
        hY = lerp(0.42, 0.22, settleP) + Math.sin(idlePhase * 1.45) * 0.12 + heroHover * 0.16;
        hZ = lerp(5.6, 4.4, settleP) + heroHover * 0.35;
        hRotY = Math.sin(idlePhase * 0.92) * 0.20 + liveMouseX * 0.28;
        hRotX = Math.cos(idlePhase * 0.75) * 0.06 + liveMouseY * 0.18;
        hRotZ = -liveMouseX * 0.03;
        hScale = lerp(1.12, 1.04, settleP) * (1 + heroHover * 0.035);

        hRift = isUR ? 1.0 : 0;
        hPop = isUR ? 1.0 : isSSR ? 0.80 : heroRarity === 'SR' ? 0.45 : 0.24;
        hStarRings = isUR
          ? 0.84
          : Math.max(isSSR ? 0.64 : 0, heroCraftCode >= 3 ? 0.78 : heroCraftCode >= 2 ? 0.58 : heroCraftCode >= 1 ? 0.44 : 0);
        hAuraOp = isUR ? 0.22 : Math.max(isSSR ? 0.16 : 0, heroCraftCode >= 2 ? 0.20 : heroCraftCode >= 1 ? 0.12 : 0);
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
        allowSaturnWrap: true,
        saturnScale: isSingle ? 0.96 : 0.80,
        compactHalo: false,
        auraOpacity: hAuraOp,
        auraScale: hAuraSc,
        beamOpacity: hBeamOp,
        shadowOpacity: t < (isSingle ? 2.72 : 2.90) ? 0 : (t >= 7.5 ? 0.18 : 0.40),
        fxOpacity: preset.fxOpacity,
      });

      // Enforce strictly atomic per-card renderOrder back-to-front by Z so NO card's cat body,
      // text, shadow, or effects can ever draw over a card positioned in front of it!
      const ordered = cards
        .map((c, idx) => ({ c, z: c.group.position.z, idx }))
        .sort((a, b) => (a.z - b.z) || (a.idx - b.idx));
      for (let rank = 0; rank < ordered.length; rank++) {
        ordered[rank].c.setLayerOrder(rank);
      }
    }

    // --- 5. SUMMONING CIRCLES, INWARD PARTICLES, MYTHIC BURST & CELEBRATION CONFETTI/FIREWORKS ---
    this._updateSummoningCircles(t, heroRarity, heroCraftCode);
    this._updateInwardParticles(t, heroRarity, preset.particleScale);
    this._updateMythicArrival(t, heroRarity, preset.particleScale, heroCraftCode);
    const celebrateAge = liveOverrides && typeof liveOverrides.celebrateAge === 'number'
      ? liveOverrides.celebrateAge
      : (Math.max(t, liveTime) - 8.62);
    this._updateCelebrationConfetti(t, celebrateAge, effectiveCelebrateRarity, isSingle, preset.particleScale);
    this._updateFireworkBlooms(celebrateAge, effectiveCelebrateRarity, preset.particleScale);

    // --- 6. LUXURY METALLIC BANNER & RESULT ACTIONS ---
    if (t >= 8.70) {
      const meta = RARITY_META[heroRarity] || RARITY_META.R;
      const bIn = easeOutCubic(mapRange(t, 8.72, 9.28));
      const bStay = isUR || isSSR ? lerp(1.0, 0.92, smoothstep(10.0, 11.2, t)) : lerp(1.0, 0.85, smoothstep(10.0, 11.2, t));
      const parts = [meta.label];
      if (isFakeUR) parts.push('⚡ 逆转变彩');
      if (heroCard.cat.isPityUr) {
        parts.push(heroCard.cat.pityKind === 'soft' ? '★ 概率UP UR' : '★ 保底 UR');
      }
      if (heroCraft) parts.push(`${heroCraft.icon} ${heroCraft.name}`);
      this.uiState.mythicBanner = {
        superLabel: parts.join(' · '),
        mainLabel: `${heroCard.cat.title} · ${heroCard.cat.name}`,
        breedLabel: `${heroCard.cat.breed || (heroCard.cat.stars + '星甄选猫咪')}  ·  ${heroCard.cat.code || heroCard.cat.id}`,
        rarity: heroRarity,
        craftVariant: heroCraft,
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

  _updateCamera(t, heroRarity, mouseX = 0, mouseY = 0, isSix = false, { isHighClimax = false, isFakeout = false } = {}) {
    const isUR = heroRarity === 'UR';
    const keys = isSix
      ? [
          { t: 0.00, pos: [0.0, 2.2, 31.2], look: [0.0, 0.45, 0.0] },
          { t: 1.20, pos: [0.0, 0.9, 27.6], look: [0.0, 0.45, 0.0] },
          { t: 1.85, pos: [0.4, 1.2, 26.2], look: [0.0, 0.55, 0.0] },
          { t: 2.55, pos: [0.0, 1.9, 27.2], look: [0.0, 0.50, 0.0] },
          { t: 3.40, pos: [0.0, 5.2, 27.6], look: [0.0, -0.3, -0.8] },
          { t: 5.95, pos: [0.0, 4.6, 26.8], look: [0.0, -0.4, -0.8] },
          { t: 7.45, pos: [0.0, 1.4, isUR ? 18.8 : 20.0], look: [0.0, 0.85, 2.2] },
          { t: 8.70, pos: [0.0, 1.55, isUR ? 23.4 : 23.8], look: [0.0, 0.88, 5.4] },
          { t: 10.0, pos: [0.0, 1.15, isUR ? 24.0 : 24.4], look: [0.0, 0.52, 5.0] },
          { t: 11.4, pos: [0.0, 0.95, 25.8], look: [0.0, 0.22, 2.4] },
          { t: 12.0, pos: [0.0, 0.95, 25.8], look: [0.0, 0.22, 2.4] },
        ]
      : [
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

    // Deterministic climax camera charge-in, fake-out shatter punch & UR arrival micro-shake
    let shakeX = 0;
    let shakeY = 0;
    let punchZ = 0;
    if (isHighClimax) {
      if (t >= 7.05 && t < 7.42) {
        const chargeP = smoothstep(7.05, 7.42, t);
        shakeX += Math.sin(t * 62.0) * 0.045 * chargeP;
        shakeY += Math.cos(t * 53.0) * 0.032 * chargeP;
        punchZ -= 0.42 * chargeP;
      }
      if (isFakeout && t >= 7.42 && t < 8.05) {
        const age = t - 7.42;
        const env = Math.exp(-age * 7.8);
        shakeX += Math.sin(age * 52.0) * 0.24 * env;
        shakeY += Math.cos(age * 46.0) * 0.18 * env;
        punchZ -= 0.92 * Math.exp(-age * 6.5);
      }
      if (t >= 8.70 && t < 9.32) {
        const age = t - 8.70;
        const env = Math.exp(-age * 8.2);
        const amp = isUR ? 0.16 : 0.10;
        shakeX += Math.sin(age * 48.0) * amp * env;
        shakeY += Math.cos(age * 42.0) * amp * 0.78 * env;
        punchZ -= (isUR ? 0.55 : 0.32) * Math.exp(-age * 7.5);
      }
    }

    this._vCamPos.set(
      lerp(a.pos[0], b.pos[0], localP) + mouseX * 0.65 + shakeX,
      lerp(a.pos[1], b.pos[1], localP) + mouseY * 0.35 + shakeY,
      lerp(a.pos[2], b.pos[2], localP) + punchZ
    );
    this._vCamLook.set(
      lerp(a.look[0], b.look[0], localP) + shakeX * 0.35,
      lerp(a.look[1], b.look[1], localP) + shakeY * 0.35,
      lerp(a.look[2], b.look[2], localP)
    );

    this.camera.position.copy(this._vCamPos);
    this.camera.lookAt(this._vCamLook);
    this.camera.updateMatrixWorld(true);
  }

  _updateSummoningCircles(t, rarity, heroCraftCode = 0) {
    const fakeActive = Boolean(this._fakeout?.active);
    const isFakeUR = fakeActive && this._fakeout.kind === 'ur_reversal';
    const isPrism = heroCraftCode >= 3;
    const showCircle = rarity === 'UR' || rarity === 'SSR' || isPrism || isFakeUR;
    if (!showCircle) {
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

    const preFakeDisguise = isFakeUR && t < 7.42;
    const postFakeSnap = fakeActive && t >= 7.42;
    const snapPulse = postFakeSnap ? Math.exp(-(t - 7.42) * 8.5) : 0;
    const activeLayers = preFakeDisguise ? 1 : (rarity === 'UR' || isPrism ? 3 : 1);
    const C = this._climaxCols;

    this.circleLayers.forEach((layer, idx) => {
      layer.mesh.visible = idx < activeLayers;
      if (!layer.mesh.visible) return;
      const stagger = preFakeDisguise
        ? smoothstep(6.05, 6.65, t)
        : (postFakeSnap && idx > 0
            ? smoothstep(7.42 + idx * 0.04, 7.68 + idx * 0.04, t)
            : smoothstep(6.05 + idx * 0.22, 6.65 + idx * 0.22, t));
      layer.mesh.scale.setScalar(lerp(0.38, 1.0, easeOutCubic(stagger)) * (1 + snapPulse * 0.18));
      layer.mesh.rotation.z = (t - 6.0) * layer.speed * (postFakeSnap ? 1.85 : 1.4);

      if (preFakeDisguise) {
        const isFakeSR = this._fakeout.fakeRarity === 'SR';
        layer.mat.uniforms.uColorA.value.copy(isFakeSR ? C.srA : C.ssrA);
        layer.mat.uniforms.uColorB.value.copy(isFakeSR ? C.srB : C.ssrB);
      } else if (isPrism && rarity !== 'UR') {
        layer.mat.uniforms.uColorA.value.copy(C.prismA);
        layer.mat.uniforms.uColorB.value.copy(C.prismB);
      } else if (rarity === 'SSR') {
        layer.mat.uniforms.uColorA.value.copy(C.ssrA);
        layer.mat.uniforms.uColorB.value.copy(C.ssrB);
      } else {
        layer.mat.uniforms.uColorA.value.copy(C.urA);
        layer.mat.uniforms.uColorB.value.copy(idx === 1 ? C.urB : C.urC);
      }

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

  _updateMythicArrival(t, rarity, pScale = 1.0, heroCraftCode = 0) {
    const isUR = rarity === 'UR';
    const isSSR = rarity === 'SSR';
    const isSR = rarity === 'SR';
    const isPrism = heroCraftCode >= 3;
    const fakeActive = Boolean(this._fakeout?.active);
    const C = this._climaxCols;

    if (fakeActive && t >= 7.42 && t <= 8.22) {
      // Pre-flip Fake-out Shatter Wave: dramatic prismatic shell crack before the 180-deg flip!
      const sp = mapRange(t, 7.42, 8.22);
      const isFakeUR = this._fakeout.kind === 'ur_reversal';
      this.shockwaveMesh.visible = true;
      this.shockwaveMat.uniforms.uProgress.value = easeOutQuint(sp);
      this.shockwaveMat.uniforms.uOpacity.value =
        smoothstep(0.0, 0.06, sp) * (1 - smoothstep(0.30, 1.0, sp)) * (isFakeUR ? 0.96 : 0.72);
      this.shockwaveMat.uniforms.uChromatic.value = 1.0;
      this.shockwaveMat.uniforms.uShatter.value = isFakeUR ? 1.0 : 0.75;
      this.shockwaveMat.uniforms.uColorOuter.value.copy(isFakeUR ? C.urA : C.prismA);
      this.shockwaveMat.uniforms.uColorAccent.value.copy(isFakeUR ? C.urB : C.prismB);
      this.shockwaveMesh.scale.setScalar(isFakeUR ? 1.12 : 0.92);
    } else if ((isUR || isSSR || isPrism) && t >= 8.68 && t <= 10.05) {
      const sp = mapRange(t, 8.68, 9.98);
      this.shockwaveMesh.visible = true;
      this.shockwaveMat.uniforms.uProgress.value = easeOutQuint(sp);
      this.shockwaveMat.uniforms.uOpacity.value =
        smoothstep(0.0, 0.08, sp) * (1 - smoothstep(0.35, 1.0, sp)) * (isUR ? 0.92 : isPrism ? 0.78 : 0.48);
      this.shockwaveMat.uniforms.uChromatic.value = isUR || isPrism ? 0.95 : 0.25;
      this.shockwaveMat.uniforms.uShatter.value = isUR || isPrism ? 0.36 : 0.0;
      this.shockwaveMat.uniforms.uColorOuter.value.copy(isUR ? C.urA : isPrism ? C.prismA : C.ssrA);
      this.shockwaveMat.uniforms.uColorAccent.value.copy(isUR ? C.urB : isPrism ? C.prismB : C.ssrB);
      this.shockwaveMesh.scale.setScalar(isUR ? 1.08 : isPrism ? 0.96 : 0.76);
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

  _updateCelebrationConfetti(t, celebrateAge, heroRarity, isSingle, pScale = 1.0) {
    // 1. Mini celebratory confetti pops as supporting fan cards land (6-pull mode: 3.85s..6.6s)
    if (!isSingle && t >= 3.80 && t <= 6.85) {
      let anyMini = false;
      const maxPerSlot = Math.max(3, Math.floor(9 * pScale));
      for (let i = 0; i < this.miniConfettiCount; i++) {
        const m = this._miniConfettiMeta[i];
        const card = this.cards[m.slot];
        const cardAge = t - (3.30 + m.slot * 0.46 + 0.56);
        const slotIdx = i % 9;
        const rarityLimit = card?.rarity === 'SSR' || card?.rarity === 'UR' ? maxPerSlot : card?.rarity === 'SR' ? Math.ceil(maxPerSlot * 0.72) : Math.ceil(maxPerSlot * 0.45);
        if (cardAge < 0 || cardAge > 1.35 || slotIdx >= rarityLimit) {
          this._dummyObj.position.set(0, -999, -999);
          this._dummyObj.scale.setScalar(0.0001);
          this._dummyObj.updateMatrix();
          this.miniConfettiMesh.setMatrixAt(i, this._dummyObj.matrix);
          continue;
        }
        anyMini = true;
        const dampT = (1 - Math.exp(-m.drag * cardAge)) / m.drag;
        const fade = smoothstep(0.0, 0.08, cardAge) * (1 - smoothstep(0.75, 1.35, cardAge));
        this._dummyObj.position.set(
          m.x0 + m.vx * dampT,
          m.y0 + m.vy * dampT - 1.35 * cardAge * cardAge,
          m.z0 + m.vz * dampT
        );
        this._dummyObj.rotation.set(m.spinX * cardAge, m.spinY * cardAge, m.spinZ * cardAge);
        this._dummyObj.scale.setScalar(m.scale * fade);
        this._dummyObj.updateMatrix();
        this.miniConfettiMesh.setMatrixAt(i, this._dummyObj.matrix);
      }
      this.miniConfettiMesh.visible = anyMini;
      if (anyMini) this.miniConfettiMesh.instanceMatrix.needsUpdate = true;
    } else {
      this.miniConfettiMesh.visible = false;
    }

    // 2. Hero card grand celebration confetti cannons (fires on reveal & flutters smoothly into showcase!)
    const maxLife = heroRarity === 'UR' ? 5.6 : heroRarity === 'SSR' ? 5.0 : heroRarity === 'SR' ? 4.4 : 3.9;
    if (celebrateAge < 0 || celebrateAge > maxLife) {
      this.confettiMesh.visible = false;
      return;
    }

    const tierFrac = heroRarity === 'UR' ? 1.0 : heroRarity === 'SSR' ? 0.84 : heroRarity === 'SR' ? 0.64 : 0.46;
    const activeCount = Math.floor(this.confettiCount * tierFrac * pScale);
    let anyActive = false;

    for (let i = 0; i < this.confettiCount; i++) {
      const m = this._confettiMeta[i];
      const age = celebrateAge - m.delay;
      if (i >= activeCount || age <= 0 || age > maxLife - 0.15) {
        this._dummyObj.position.set(0, -999, -999);
        this._dummyObj.scale.setScalar(0.0001);
        this._dummyObj.updateMatrix();
        this.confettiMesh.setMatrixAt(i, this._dummyObj.matrix);
        continue;
      }

      anyActive = true;
      const dampT = (1 - Math.exp(-m.drag * age)) / m.drag;
      const flutter = Math.sin(age * m.flutterFreq + m.phase) * m.flutterAmp * smoothstep(0.15, 0.8, age);
      const settleFall = m.fallSpeed * Math.max(0, age - 0.32) * smoothstep(0.25, 1.15, age);
      const popIn = smoothstep(0.0, 0.08, age);
      const fadeOut = 1 - smoothstep(maxLife - 1.35, maxLife - 0.18, age);
      const sc = popIn * fadeOut;

      this._dummyObj.position.set(
        m.x0 + m.vx * dampT + flutter,
        m.y0 + m.vy * dampT - settleFall - 0.42 * age * age * 0.25,
        m.z0 + m.vz * dampT + Math.cos(age * m.flutterFreq * 0.7 + m.phase) * 0.28
      );
      this._dummyObj.rotation.set(
        m.rotX0 + m.spinX * age,
        m.rotY0 + m.spinY * age,
        m.rotZ0 + m.spinZ * age + Math.sin(age * m.flutterFreq) * 0.4
      );
      this._dummyObj.scale.set(m.sx * sc, m.sy * sc, sc);
      this._dummyObj.updateMatrix();
      this.confettiMesh.setMatrixAt(i, this._dummyObj.matrix);
    }

    this.confettiMesh.visible = anyActive;
    if (anyActive) {
      this.confettiMat.opacity = 0.96;
      this.confettiMesh.instanceMatrix.needsUpdate = true;
    }
  }

  _updateFireworkBlooms(celebrateAge, heroRarity, pScale = 1.0) {
    // Aerial starburst fireworks (礼花绽放): UR = 3 shells, SSR = 2 shells, SR = 1 shell, R = 1 gentle mini bloom
    const shellLimit = heroRarity === 'UR' ? 3 : heroRarity === 'SSR' ? 2 : 1;
    const bloomDur = heroRarity === 'UR' ? 2.55 : heroRarity === 'SSR' ? 2.25 : 1.85;
    if (celebrateAge < 0 || celebrateAge > bloomDur + 0.95) {
      this.fireworkPoints.visible = false;
      return;
    }

    const perShell = Math.floor(this.fireworkCount / 3);
    const keepPerShell = Math.floor(perShell * (heroRarity === 'R' ? 0.55 : 1.0) * pScale);
    const arr = this.fireworkGeo.attributes.position.array;
    let maxEnv = 0;

    for (let i = 0; i < this.fireworkCount; i++) {
      const m = this._fireworkMeta[i];
      const localIdx = i % perShell;
      const age = celebrateAge - m.delay;
      if (m.shellIdx >= shellLimit || localIdx >= keepPerShell || age < 0 || age > bloomDur) {
        arr[i * 3] = 0;
        arr[i * 3 + 1] = -999;
        arr[i * 3 + 2] = -999;
        continue;
      }

      const env = smoothstep(0.0, 0.08, age) * (1 - smoothstep(bloomDur * 0.48, bloomDur, age));
      const twinkle = 0.65 + 0.35 * Math.sin(age * 16.0 + m.twinklePhase);
      if (env * twinkle > maxEnv) maxEnv = env * twinkle;

      const dampT = (1 - Math.exp(-m.drag * age)) / m.drag;
      const scaleR = heroRarity === 'R' ? 0.72 : 1.0;
      arr[i * 3] = m.cx + m.vx * dampT * scaleR;
      arr[i * 3 + 1] = m.cy + m.vy * dampT * scaleR - 0.5 * m.gravity * age * age * 0.55;
      arr[i * 3 + 2] = m.cz + m.vz * dampT * scaleR;
    }

    this.fireworkPoints.visible = maxEnv > 0.01;
    if (this.fireworkPoints.visible) {
      this.fireworkMat.opacity = clamp(maxEnv * (heroRarity === 'UR' ? 0.96 : heroRarity === 'SSR' ? 0.88 : 0.76), 0, 1);
      this.fireworkMat.size = heroRarity === 'UR' ? 0.98 : heroRarity === 'SSR' ? 0.88 : 0.76;
      this.fireworkGeo.attributes.position.needsUpdate = true;
    }
  }

  _updateAmbientDust(t) {
    this._lastDustTime = t;
    const arr = this.dustGeo.attributes.position.array;
    for (let i = 0; i < this.dustCount; i++) {
      const m = this._dustMeta[i];
      arr[i * 3] = m.x + Math.sin(t * 0.45 + m.phase) * 0.65 + m.driftX * t;
      arr[i * 3 + 1] = ((m.y + m.driftY * t + 9) % 18) - 9;
      arr[i * 3 + 2] = m.z + Math.cos(t * 0.35 + m.phase) * 0.45;
    }
    this.dustGeo.attributes.position.needsUpdate = true;
  }

  _applyEnvironment({ ssrBlend = 0, urBlend = 0, flash = 0, time = 0, theme = null } = {}) {
    const s = clamp(ssrBlend, 0, 1);
    const u = clamp(urBlend, 0, 1);
    const fl = clamp(flash, 0, 1);
    const th = theme || this._heroEnvTheme;
    this._syncEnvThemeColors(th);

    const ec = this._envCols;

    // 1. 3D Procedural Sky Dome uniforms
    const skyU = this.stage?.skyDomeMat?.uniforms;
    if (skyU) {
      skyU.uTime.value = time;
      skyU.uSsrBlend.value = s;
      skyU.uUrBlend.value = u;
      skyU.uFlash.value = fl;
    }

    // 2. Synced Atmospheric Fog
    if (this.stage.fog) {
      ec.tmp.copy(ec.idleFog);
      if (s > 0.004) ec.tmp.lerp(ec.ssrFog, s);
      if (u > 0.004) ec.tmp.lerp(ec.urFog, u);
      this.stage.fog.color.copy(ec.tmp);
      this.stage.fog.density = lerp(0.0055, 0.0072, u);
    }

    // 3. Plush Velvet Floor dramatic coloration & glowing starlit sheen
    if (this.stage.velvetMesh) {
      const mat = this.stage.velvetMesh.material;
      let vr = lerp(1.0, th.ssr.velvet[0], s);
      let vg = lerp(1.0, th.ssr.velvet[1], s);
      let vb = lerp(1.0, th.ssr.velvet[2], s);
      vr = lerp(vr, th.ur.velvet[0], u) + fl * 0.22;
      vg = lerp(vg, th.ur.velvet[1], u) + fl * 0.18;
      vb = lerp(vb, th.ur.velvet[2], u) + fl * 0.26;
      mat.color.setRGB(clamp(vr, 0.15, 1.35), clamp(vg, 0.15, 1.35), clamp(vb, 0.15, 1.35));

      ec.tmp.copy(ec.idleSheen);
      if (s > 0.004) ec.tmp.lerp(ec.ssrSheen, s);
      if (u > 0.004) ec.tmp.lerp(ec.urSheen, u);
      mat.sheenColor.copy(ec.tmp);
    }

    // 4. Studio Lighting Harmony (keeps central 3D cards radiant while cosmos deepens behind them!)
    if (this.stage.hemiLight) {
      ec.tmp.copy(ec.idleHemiSky).lerp(ec.urHemiSky, u * 0.85);
      this.stage.hemiLight.color.copy(ec.tmp);
      ec.tmp.copy(ec.idleHemiGnd).lerp(ec.urHemiGnd, u * 0.90);
      this.stage.hemiLight.groundColor.copy(ec.tmp);
      this.stage.hemiLight.intensity = lerp(0.85, 0.56, u) + s * 0.08 + fl * 0.25;
    }
    if (this.stage.keyLight) {
      ec.tmp.copy(ec.idleKey);
      if (s > 0.004) ec.tmp.lerp(ec.ssrKey, s);
      if (u > 0.004) ec.tmp.lerp(ec.urKey, u);
      this.stage.keyLight.color.copy(ec.tmp);
      this.stage.keyLight.intensity = lerp(1.48, 1.98, Math.max(s * 0.65, u)) + fl * 0.85;
    }
    if (this.stage.rimLight) {
      ec.tmp.copy(ec.idleRim);
      if (s > 0.004) ec.tmp.lerp(ec.ssrRim, s);
      if (u > 0.004) ec.tmp.lerp(ec.urRim, u);
      this.stage.rimLight.color.copy(ec.tmp);
      this.stage.rimLight.intensity = lerp(0.85, 1.65, Math.max(s * 0.45, u)) + fl * 0.65;
    }
    if (this.stage.softboxL) {
      ec.tmp.copy(ec.idleSoftL).lerp(ec.urSoftL, u * 0.68);
      this.stage.softboxL.color.copy(ec.tmp);
      this.stage.softboxL.intensity = lerp(1.25, 1.55, u) + s * 0.16;
    }
    if (this.stage.softboxR) {
      ec.tmp.copy(ec.idleSoftR).lerp(ec.urSoftR, u * 0.72);
      this.stage.softboxR.color.copy(ec.tmp);
      this.stage.softboxR.intensity = lerp(1.05, 1.48, u) + s * 0.14;
    }

    // 5. Ambient 3D Bokeh / Starfield sparkle surge
    if (this.stage.starfieldMat) {
      this.stage.starfieldMat.opacity = clamp(lerp(0.65, 1.0, Math.max(s * 0.5, u)) + fl * 0.15, 0, 1);
      this.stage.starfieldMat.size = lerp(0.42, 0.58, u);
    }
  }
}
