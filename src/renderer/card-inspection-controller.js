/**
 * CardInspectionController — Full-Screen 3D Holographic Card Inspection Mode.
 *
 * Directly reuses PrismDeck Forge's interaction engine (MIT, commit 82dbce68):
 * - Subtle mouse-move parallax
 * - 360° mouse & touch drag rotation + pinch zoom
 * - Mouse wheel zoom
 * - Double-click (or button) smooth 180° front/back flip
 * - Gentle auto-rotate toggle
 * - Mobile DeviceOrientation gyroscope with explicit iOS permission flow & drift compensation
 * - High-resolution 3D WebGL screenshot export (1400×1960)
 * - Clean GPU texture/material disposal upon exit
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { clamp, lerp } from '../prng.js';
import { PrismCardRenderer } from './prism-card-renderer.js';
import { getCraftVariantMeta } from './card-composition-factory.js';

export class CardInspectionController {
  constructor({ canvas, textureLoader, materialFactory, compositionFactory, onMeow, onPet, onToast, onFlipChange }) {
    this.canvas = canvas;
    this.textureLoader = textureLoader;
    this.materialFactory = materialFactory;
    this.compositionFactory = compositionFactory;
    this.onMeow = onMeow;
    this.onPet = onPet;
    this.onToast = onToast;
    this.onFlipChange = onFlipChange;

    this.active = false;
    this.cardData = null;
    this.card3d = null;
    this._shaderAnchorCard = null;
    this.elapsed = 0;

    // Interactive "Pet the Cat" 3D hearts/stardust particle fountain + elastic spring Q-bounce
    this._raycaster = new THREE.Raycaster();
    this._ndcTmp = new THREE.Vector2();
    this._localHitTmp = new THREE.Vector3();
    this._petDummy = new THREE.Object3D();
    this._petBounce = 0;
    this._petBounceVel = 0;
    this._petNodX = 0;
    this._petNodY = 0;
    this._lastPetAudioMs = 0;
    this._petPool = [];
    this._petMesh = null;
    this._petGeo = null;
    this._petMat = null;
    this._petAttr = null;

    // PrismDeck Forge pose & interaction state
    this.flipped = false;
    this.autoRotate = true;
    this.zoom = 1.0;
    this.userRotX = -0.04;
    this.userRotY = 0.14;
    this.targetX = -0.04;
    this.targetY = 0.14;
    this.curX = -0.04;
    this.curY = 0.14;
    this.hoverParallaxX = 0;
    this.hoverParallaxY = 0;

    // Pointer & pinch tracking
    this.activePointers = new Map();
    this.dragging = false;
    this.lastPointer = { x: 0, y: 0 };
    this.initialPinchDist = null;
    this.initialPinchZoom = 1.0;
    this.dragMoved = 0;

    // Mobile DeviceOrientation gyroscope state (from PrismDeck Forge app.js)
    this.gyroEnabled = false;
    this.neutralBeta = null;
    this.neutralGamma = null;
    this.gyroDeltaX = 0;
    this.gyroDeltaY = 0;
    this._boundOrientation = (e) => this._onDeviceOrientation(e);

    this._initRenderer();
    this._bindCanvasEvents();
  }

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const env = new RoomEnvironment();
    this.envRT = pmrem.fromScene(env, 0.04);
    this.scene.environment = this.envRT.texture;
    env.dispose();
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(31, 1, 0.2, 80);
    this.camera.position.set(0, 0.2, 20.4);
    this.camera.lookAt(0, 0.1, 0);

    this.scene.add(new THREE.HemisphereLight(0xfff5fa, 0xf2bfd6, 1.05));
    const key = new THREE.DirectionalLight(0xfff3ea, 1.85);
    key.position.set(8, 10, 14);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffb4d8, 1.05);
    rim.position.set(-9, 4, 9);
    this.scene.add(rim);
    this._initPetParticles();
  }

  _initPetParticles() {
    const count = 48;
    const baseGeo = new THREE.PlaneGeometry(0.66, 0.66);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseGeo.index;
    geo.attributes.position = baseGeo.attributes.position;
    geo.attributes.uv = baseGeo.attributes.uv;
    baseGeo.dispose();

    // Matches SURFACE_ANIM_VERTEX_GLSL `attribute vec2 aCellAlpha` (x = cell 0..3, y = alpha)
    const params = new Float32Array(count * 2);
    const attr = new THREE.InstancedBufferAttribute(params, 2);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aCellAlpha', attr);

    const atlas = this.textureLoader.getPetParticleAtlas();
    const mat = this.materialFactory.createSurfaceAnimMaterial(atlas);
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = 60;
    mesh.visible = false;

    const palette = [
      new THREE.Color(0xff7ec0), // dreamy strawberry pink (post-gamma pastel)
      new THREE.Color(0xffa6d8), // sakura blush
      new THREE.Color(0xffe07d), // champagne gold star
      new THREE.Color(0xc8a4ff), // taro lavender paw
      new THREE.Color(0x88e6ff), // ice diamond sparkle
    ];
    for (let i = 0; i < count; i++) {
      mesh.setColorAt(i, palette[i % palette.length]);
      this._petDummy.position.set(0, -999, -999);
      this._petDummy.scale.setScalar(0.0001);
      this._petDummy.updateMatrix();
      mesh.setMatrixAt(i, this._petDummy.matrix);
      this._petPool.push({
        active: false,
        age: 0,
        life: 1.0,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        rot: 0, rotVel: 0,
        scale: 1,
        swayFreq: 3, swayAmp: 0.2,
        tile: 0,
      });
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.instanceMatrix.needsUpdate = true;

    this._petGeo = geo;
    this._petMat = mat;
    this._petAttr = attr;
    this._petMesh = mesh;
    this.scene.add(mesh);
  }

  _spawnPetBurst(worldPt, localX = 0, localY = 0) {
    if (!this._petMesh) return;
    const toSpawn = 12;
    let spawned = 0;
    const tileOrder = [0, 1, 2, 0, 3, 1, 0, 2, 3, 0, 1, 2]; // balanced hearts + stars + paws + sparkles
    for (let i = 0; i < this._petPool.length && spawned < toSpawn; i++) {
      const p = this._petPool[i];
      if (p.active) continue;
      const angle = (spawned / toSpawn) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const initR = 0.42 + Math.random() * 0.55;
      const speed = 2.0 + Math.random() * 2.1;
      p.active = true;
      p.age = 0;
      p.life = 0.92 + Math.random() * 0.52;
      p.x = worldPt.x + Math.cos(angle) * initR;
      p.y = worldPt.y + Math.sin(angle) * initR * 0.85;
      p.z = worldPt.z + 0.52 + Math.random() * 0.34;
      p.vx = Math.cos(angle) * speed * 1.05;
      p.vy = 1.95 + Math.abs(Math.sin(angle)) * speed * 0.92 + Math.random() * 0.65;
      p.vz = 0.45 + Math.random() * 0.65;
      p.rot = (Math.random() - 0.5) * 0.45;
      p.rotVel = (Math.random() - 0.5) * 1.9;
      p.scale = 0.54 + Math.random() * 0.52;
      p.swayFreq = 3.2 + Math.random() * 2.6;
      p.swayAmp = 0.22 + Math.random() * 0.24;
      p.tile = tileOrder[spawned % tileOrder.length];
      spawned++;
    }
    // Elastic Q-bounce press + gentle playful tilt toward touch point
    this._petBounceVel = -0.62;
    this._petNodY = clamp(localX * 0.045, -0.14, 0.14);
    this._petNodX = clamp(-localY * 0.032, -0.10, 0.10);
  }

  _updatePetParticles(dt) {
    if (!this._petMesh) return;
    let anyActive = false;
    const arr = this._petAttr.array;
    const dummy = this._petDummy;
    for (let i = 0; i < this._petPool.length; i++) {
      const p = this._petPool[i];
      if (!p.active) {
        arr[i * 2 + 1] = 0;
        continue;
      }
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        arr[i * 2 + 1] = 0;
        dummy.position.set(0, -999, -999);
        dummy.scale.setScalar(0.0001);
        dummy.updateMatrix();
        this._petMesh.setMatrixAt(i, dummy.matrix);
        continue;
      }
      anyActive = true;
      const prog = p.age / p.life;
      const drag = Math.exp(-p.age * 2.0);
      p.x += p.vx * drag * dt;
      p.y += p.vy * (0.45 + 0.55 * drag) * dt;
      p.z += p.vz * drag * dt;
      p.rot += p.rotVel * dt;

      const swayX = Math.sin(p.age * p.swayFreq + i) * p.swayAmp * prog;
      const popIn = Math.min(1, p.age / 0.10);
      const fadeOut = prog < 0.58 ? 1.0 : Math.max(0, 1.0 - (prog - 0.58) / 0.42);
      const sc = p.scale * (0.68 + 0.32 * popIn) * (0.78 + 0.22 * fadeOut);

      dummy.position.set(p.x + swayX, p.y, p.z);
      dummy.rotation.set(0, 0, p.rot);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      this._petMesh.setMatrixAt(i, dummy.matrix);

      arr[i * 2] = p.tile;
      arr[i * 2 + 1] = fadeOut * 0.96;
    }
    this._petMesh.visible = anyActive;
    if (anyActive) {
      this._petMesh.instanceMatrix.needsUpdate = true;
      this._petAttr.needsUpdate = true;
    }
  }

  _tryPetCardAt(clientX, clientY) {
    if (!this.active || !this.card3d || this.flipped) return false;
    const rect = this.canvas.getBoundingClientRect();
    this._ndcTmp.set(
      ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1,
      -(((clientY - rect.top) / Math.max(rect.height, 1)) * 2 - 1)
    );
    this._raycaster.setFromCamera(this._ndcTmp, this.camera);
    const hits = this._raycaster.intersectObject(this.card3d.group, true);
    if (!hits.length) return false;

    const hitPt = hits[0].point;
    this._localHitTmp.copy(hitPt);
    this.card3d.cardPivot.worldToLocal(this._localHitTmp);
    const uvX = clamp(this._localHitTmp.x / 6.3 + 0.5, 0.08, 0.92);
    const uvY = clamp(this._localHitTmp.y / 8.8 + 0.5, 0.12, 0.92);

    this.card3d.triggerRipple(uvX, uvY);
    this._spawnPetBurst(hitPt, this._localHitTmp.x, this._localHitTmp.y);

    const now = performance.now();
    if (now - this._lastPetAudioMs > 620) {
      this._lastPetAudioMs = now;
      if (this.onPet) this.onPet();
      else this.onMeow?.();
    }
    return true;
  }

  resize() {
    if (!this.active || !this.canvas?.parentElement) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(320, Math.floor(rect.height));
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.78 ? 39 : 31;
    this.camera.position.z = 20.4 / this.zoom;
    this.camera.updateProjectionMatrix();
  }

  async open(cardData) {
    this.close();
    const openSeq = (this._openSeq = (this._openSeq || 0) + 1);
    this.cardData = cardData;
    this.active = true;
    this.flipped = false;
    this.autoRotate = true;
    this.zoom = 1.0;
    this.userRotX = -0.04;
    this.userRotY = 0.12;
    this.curX = -0.04;
    this.curY = 0.12;
    this.targetX = -0.04;
    this.targetY = 0.12;
    this.elapsed = 0;

    const profile = this.compositionFactory.resolveRenderProfile(cardData);
    const subjectUrl = cardData.cutout || cardData.image;
    const thumbnailUrl = cardData.thumbnail || null;
    const artStyle = cardData.artStyle || null;
    const hasAlpha = typeof cardData.hasAlpha === 'boolean' ? cardData.hasAlpha : null;

    this.textureLoader.setPrefetchPaused(true);
    const [cardModelTemplate, bgEntry, fxTex, subjInit] = await Promise.all([
      this.textureLoader.loadCardModel(),
      this.textureLoader.loadBackground(profile.background),
      this.textureLoader.loadEffect(profile.appearance.effectId, profile.effect.image),
      this.textureLoader.loadSubjectInitial({ subjectUrl, thumbnailUrl, priority: 'high', artStyle, hasAlpha }),
    ]);

    if (!this.active || this._openSeq !== openSeq || this.cardData !== cardData) {
      if (subjInit?.key) this.textureLoader.releaseSubject(subjInit.key);
      this.textureLoader.setPrefetchPaused(false);
      return;
    }

    const subjEntry = subjInit?.entry || null;
    const frameTex = this.textureLoader.getFrameTexture(
      profile.appearance.frameId,
      profile.frame,
      cardData.rarity
    );
    const textTex = this.textureLoader.createTextOverlayTexture(cardData);
    const { backTex, backReliefTex } = this.textureLoader.getCardBackTextures();

    this.card3d = new PrismCardRenderer({
      card: cardData,
      profile,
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

    this.scene.add(this.card3d.group);
    this._ensureShaderAnchor(cardModelTemplate, bgEntry, fxTex, frameTex, backTex, backReliefTex);
    this.resize();
    this.onFlipChange?.(false);

    // Phase 2: If displayed via instant thumbnail, upgrade smoothly to full HD subject in background!
    if (subjInit?.needsUpgrade && subjectUrl) {
      const targetCard3d = this.card3d;
      this.textureLoader
        .loadSubject(subjectUrl, { isPreview: false, priority: 'high', retain: true, artStyle, hasAlpha })
        .then((hdEntry) => {
          if (!hdEntry) return;
          if (!this.active || this._openSeq !== openSeq || this.card3d !== targetCard3d) {
            this.textureLoader.releaseSubject(hdEntry.key);
            return;
          }
          targetCard3d.setSubjectTextures(hdEntry.tex, hdEntry.shadowTex, hdEntry.key, {
            isOpaquePhoto: Boolean(hdEntry.isOpaquePhoto),
            blurTex: hdEntry.blurTex || null,
          });
        })
        .catch(() => {})
        .finally(() => {
          if (this._openSeq === openSeq) this.textureLoader.setPrefetchPaused(false);
        });
    } else {
      this.textureLoader.setPrefetchPaused(false);
    }
  }

  switchCraftVariant(variantId = null) {
    if (!this.active || !this.card3d || !this.cardData) return;
    const craftMeta = getCraftVariantMeta(variantId);
    const updatedCard = {
      ...this.cardData,
      variantId: craftMeta?.id || null,
      appearance: {
        ...(this.cardData.appearance || {}),
        variantId: craftMeta?.id || null,
      },
    };
    this.cardData = updatedCard;
    const newTextTex = this.textureLoader.createTextOverlayTexture(updatedCard);
    this.card3d.setCraftVariant(craftMeta, newTextTex);
  }

  _ensureShaderAnchor(cardModelTemplate, bgEntry, fxTex, frameTex, backTex, backReliefTex) {
    if (this._shaderAnchorCard) return;
    const emptyTex = this.textureLoader.getEmptyTexture();
    const anchorCat = {
      id: '__inspector_anchor__',
      name: 'Anchor',
      rarity: 'UR',
      stars: 5,
      variantId: 'prism_crystal',
      appearance: this.compositionFactory.compose({
        seed: 2,
        collectorId: '__inspector_anchor__',
        rarity: 'UR',
        stars: 5,
        forcedVariantId: 'prism_crystal',
      }),
    };
    const profile = this.compositionFactory.resolveRenderProfile(anchorCat);
    this._shaderAnchorCard = new PrismCardRenderer({
      card: anchorCat,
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
    // Compile all card shaders + dual-system halo Uber-Shader + pet particle shader
    // and pin them permanently so closing & reopening different cards NEVER recompiles!
    const prevPetVis = this._petMesh?.visible;
    if (this._petMesh) this._petMesh.visible = true;
    this._shaderAnchorCard.starRingsGroup.visible = true;
    this._shaderAnchorCard.saturnGroup.visible = true;
    try {
      this.renderer.compile(this.scene, this.camera);
    } catch {}
    this._shaderAnchorCard.starRingsGroup.visible = false;
    this._shaderAnchorCard.saturnGroup.visible = false;
    if (this._petMesh) this._petMesh.visible = Boolean(prevPetVis);
  }

  close() {
    this._openSeq = (this._openSeq || 0) + 1;
    this.active = false;
    this.cardData = null;
    this._petBounce = 0;
    this._petBounceVel = 0;
    this._petNodX = 0;
    this._petNodY = 0;
    for (const p of this._petPool) p.active = false;
    if (this._petMesh) this._petMesh.visible = false;
    this.textureLoader?.setPrefetchPaused(false);
    if (this.gyroEnabled) this.toggleGyro(false);
    if (this.card3d) {
      this.scene.remove(this.card3d.group);
      this.card3d.dispose();
      this.card3d = null;
    }
  }

  flip(forceBack = null) {
    this.flipped = typeof forceBack === 'boolean' ? forceBack : !this.flipped;
    this.autoRotate = false;
    this.userRotY = this.flipped ? Math.PI : 0;
    this.userRotX = -0.02;
    this.targetY = this.userRotY + this.gyroDeltaY;
    this.targetX = this.userRotX + this.gyroDeltaX;
    this.onFlipChange?.(this.flipped);
    return this.flipped;
  }

  toggleAutoRotate(force = null) {
    this.autoRotate = typeof force === 'boolean' ? force : !this.autoRotate;
    return this.autoRotate;
  }

  resetView() {
    this.flipped = false;
    this.zoom = 1.0;
    this.userRotX = -0.04;
    this.userRotY = 0.0;
    this.gyroDeltaX = 0;
    this.gyroDeltaY = 0;
    this.neutralBeta = null;
    this.neutralGamma = null;
    this.targetX = -0.04;
    this.targetY = 0.0;
    this.resize();
    this.onFlipChange?.(false);
  }

  async toggleGyro(force = null) {
    const next = typeof force === 'boolean' ? force : !this.gyroEnabled;
    if (next) {
      if (typeof window.DeviceOrientationEvent === 'undefined') {
        this.onToast?.('当前设备或浏览器不支持陀螺仪体感');
        return false;
      }
      if (typeof window.DeviceOrientationEvent.requestPermission === 'function') {
        try {
          const perm = await window.DeviceOrientationEvent.requestPermission();
          if (perm !== 'granted') {
            this.onToast?.('未授予设备陀螺仪权限');
            return false;
          }
        } catch {
          this.onToast?.('陀螺仪权限请求需要在 HTTPS 或用户点击下授权');
          return false;
        }
      }
      this.gyroEnabled = true;
      this.neutralBeta = null;
      this.neutralGamma = null;
      this.autoRotate = false;
      window.addEventListener('deviceorientation', this._boundOrientation, true);
      this.onToast?.('已开启体感陀螺仪 · 轻晃设备欣赏裸眼 3D 光泽');
      return true;
    }
    this.gyroEnabled = false;
    window.removeEventListener('deviceorientation', this._boundOrientation, true);
    this.gyroDeltaX = 0;
    this.gyroDeltaY = 0;
    this.targetX = this.userRotX;
    this.targetY = this.userRotY;
    return false;
  }

  _onDeviceOrientation(e) {
    if (!this.gyroEnabled || this.dragging) return;
    if (e.beta === null || e.gamma === null) return;
    if (this.neutralBeta === null) {
      this.neutralBeta = e.beta;
      this.neutralGamma = e.gamma;
    }
    // Gentle drift recentering from PrismDeck Forge
    this.neutralBeta = this.neutralBeta * 0.992 + 50 * 0.008;
    const dGamma = clamp(e.gamma - (this.neutralGamma || 0), -35, 35);
    const dBeta = clamp(e.beta - this.neutralBeta, -30, 30);
    this.gyroDeltaY = (dGamma / 35) * 0.42;
    this.gyroDeltaX = (dBeta / 30) * 0.28;
    this.targetY = this.userRotY + this.gyroDeltaY;
    this.targetX = this.userRotX + this.gyroDeltaX;
  }

  /**
   * High-resolution 3D WebGL screenshot export (captures live 3D depth, holo sheen & front/back state!).
   */
  captureHighResPng() {
    if (!this.active || !this.card3d) return null;
    const origSize = new THREE.Vector2();
    this.renderer.getSize(origSize);
    const origPr = this.renderer.getPixelRatio();
    const origAspect = this.camera.aspect;
    const origFov = this.camera.fov;
    const origZ = this.camera.position.z;

    const prevPetVis = this._petMesh?.visible;
    try {
      if (this._petMesh) this._petMesh.visible = false;
      const W = 1200;
      const H = 1680;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(W, H, false);
      this.camera.aspect = W / H;
      this.camera.fov = 30;
      this.camera.position.z = 21.2;
      this.camera.updateProjectionMatrix();
      this.card3d.updateViewVector(this.camera);
      this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL('image/png');
    } finally {
      if (this._petMesh) this._petMesh.visible = Boolean(prevPetVis);
      this.camera.aspect = origAspect;
      this.camera.fov = origFov;
      this.camera.position.z = origZ;
      this.camera.updateProjectionMatrix();
      this.renderer.setPixelRatio(origPr);
      this.renderer.setSize(origSize.x, origSize.y, false);
      this.card3d.updateViewVector(this.camera);
      this.renderer.render(this.scene, this.camera);
    }
  }

  _bindCanvasEvents() {
    const c = this.canvas;

    c.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { c.setPointerCapture?.(e.pointerId); } catch {}
      this.autoRotate = false;
      this.dragMoved = 0;

      if (this.activePointers.size === 1) {
        this.dragging = true;
        this.userRotX = this.curX - this.gyroDeltaX;
        this.userRotY = this.curY - this.gyroDeltaY;
        this.lastPointer = { x: e.clientX, y: e.clientY };
      } else if (this.activePointers.size === 2) {
        this.dragging = false;
        const pts = [...this.activePointers.values()];
        this.initialPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        this.initialPinchZoom = this.zoom;
      }
    });

    c.addEventListener('pointermove', (e) => {
      if (!this.active) return;

      // Subtle hover parallax when pointer moves without dragging
      if (!this.dragging && this.activePointers.size === 0) {
        const rect = c.getBoundingClientRect();
        const nx = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
        const ny = ((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2 - 1;
        this.hoverParallaxY = nx * 0.14;
        this.hoverParallaxX = ny * 0.10;
        return;
      }

      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 2 && this.initialPinchDist) {
        const pts = [...this.activePointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.initialPinchDist > 8) {
          this.zoom = clamp(this.initialPinchZoom * (dist / this.initialPinchDist), 0.75, 1.45);
          this.resize();
        }
        return;
      }

      if (this.dragging && this.activePointers.size === 1) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        this.dragMoved += Math.abs(dx) + Math.abs(dy);
        this.userRotY += dx * 0.008;
        this.userRotX = clamp(this.userRotX + dy * 0.006, -0.68, 0.68);
        this.targetY = this.userRotY + this.gyroDeltaY;
        this.targetX = this.userRotX + this.gyroDeltaX;
        this.lastPointer = { x: e.clientX, y: e.clientY };

        // Sync front/back indicator accurately when rotated past 90° (cos < 0 means viewing back face!)
        const nowBack = Math.cos(this.userRotY) < 0;
        if (nowBack !== this.flipped) {
          this.flipped = nowBack;
          this.onFlipChange?.(this.flipped);
        }
      }
    });

    const release = (e) => {
      const wasSingleTap =
        e.type === 'pointerup' &&
        this.active &&
        this.dragging &&
        this.activePointers.size === 1 &&
        this.dragMoved <= 7;
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size === 0) {
        this.dragging = false;
        this.initialPinchDist = null;
        if (wasSingleTap) {
          this._tryPetCardAt(e.clientX, e.clientY);
        }
      } else if (this.activePointers.size === 1) {
        const [rem] = this.activePointers.values();
        this.lastPointer = { x: rem.x, y: rem.y };
        this.dragging = true;
        this.initialPinchDist = null;
      }
    };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => c.addEventListener(ev, release));

    c.addEventListener('pointerleave', () => {
      this.hoverParallaxX = 0;
      this.hoverParallaxY = 0;
    });

    c.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        this.zoom = clamp(this.zoom - e.deltaY * 0.0009, 0.75, 1.45);
        this.resize();
      },
      { passive: false }
    );

    // Double-click smoothly flips front/back (Section 10)
    c.addEventListener('dblclick', () => {
      if (!this.active) return;
      this.flip();
      this.onMeow?.();
    });
  }

  update(dt) {
    if (!this.active || !this.card3d) return;
    this.elapsed += dt;

    if (this.autoRotate && !this.dragging && !this.gyroEnabled) {
      const base = this.flipped ? Math.PI : 0;
      this.targetY = base + Math.sin(this.elapsed * 0.55) * 0.28 + this.hoverParallaxY;
      this.targetX = Math.sin(this.elapsed * 0.70) * 0.08 - 0.02 + this.hoverParallaxX;
    } else if (!this.dragging) {
      this.targetY = this.userRotY + this.gyroDeltaY + this.hoverParallaxY;
      this.targetX = clamp(this.userRotX + this.gyroDeltaX + this.hoverParallaxX, -0.72, 0.72);
    }

    const ease = 1 - Math.exp(-dt * 9);
    this.curX = lerp(this.curX, this.targetX, ease);
    this.curY = lerp(this.curY, this.targetY, ease);

    // Damped spring Q-bounce & playful nod when petting the cat
    const kSpring = 180;
    const damp = 14;
    this._petBounceVel += (-kSpring * this._petBounce - damp * this._petBounceVel) * dt;
    this._petBounce = clamp(this._petBounce + this._petBounceVel * dt, -0.075, 0.06);
    const nodDecay = Math.exp(-dt * 10);
    this._petNodX *= nodDecay;
    this._petNodY *= nodDecay;

    const bounceScale = 1.0 + this._petBounce;
    this.card3d.cardPivot.rotation.set(this.curX + this._petNodX, this.curY + this._petNodY, 0);
    this.card3d.group.scale.setScalar(bounceScale);
    this.card3d.group.position.set(0, Math.sin(this.elapsed * 1.45) * 0.07, this._petBounce * 1.4);
    this.card3d.stepRipple(dt);
    this._updatePetParticles(dt);
    const haloTier = this.card3d.haloTier || 0;
    const haloOp = haloTier >= 3 ? 0.88 : haloTier === 2 ? 0.74 : haloTier === 1 ? 0.56 : 0;
    this.card3d.setEffects({
      camera: this.camera,
      time: this.elapsed,
      popAmount: this.card3d.isOpaquePhoto ? 0 : (this.card3d.isUR ? 1.0 : this.card3d.isSSR ? 0.82 : 0.45),
      breathTime: this.elapsed,
      riftOpen: this.card3d.isUR ? 0.9 : 0,
      starRingsOpacity: haloOp,
      allowSaturnWrap: true,
      compactHalo: false,
      shadowOpacity: 0,
      fxOpacity: 0.9,
    });

    this.renderer.render(this.scene, this.camera);
  }
}
