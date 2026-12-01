/**
 * PrismCardRenderer — Real 3D 9-Layer Naked-Eye Holographic Cat Collector Card.
 *
 * Reuses PrismDeck Forge's `assets/card-models/card.glb` + dual-layer A+B sunken background +
 * 8 optical finishes + view-local `uView` parallax + floating 3D effects + alpha contour rim glow +
 * coherent non-ghosting pop-out subject + crisp top-plane typography!
 *
 * Layer Stack:
 *   Layer 0: Solid 3D Card Body (`card.glb` cloned geometry or rounded ExtrudeGeometry fallback)
 *   Layer 1: Blurred Gaussian Ambient Backdrop (`tBackgroundBlur`, zero parallax gaps)
 *   Layer 2: Sunken Background Art (`tBackground`, 9 templates)
 *   Layer 3: Dynamic Ambient Effects (`fxMesh`, behind subject, never occludes face)
 *   Layer 4 + 5 + 7: Transparent Cat Subject (original fur/eyes, alpha rim contour, masked pop-out border break)
 *   Layer 6: Separate Rarity Metallic Frame (`tFrame`, composited on card surface plane)
 *   Layer 8: Crisp Typography Overlay (`textMesh`, top plane, never obscured by holo glare)
 */

import * as THREE from 'three';
import { createStarRingHaloMaterial } from '../shaders.js';
import { clamp, lerp, smoothstep, mulberry32, hashString } from '../prng.js';

export const PRISM_CARD_W = 6.30;
export const PRISM_CARD_H = 8.80;
export const PRISM_CARD_D = 0.045;

const RARITY_TIER = { R: 1, SR: 2, SSR: 3, UR: 4 };

// Shared fallback rounded ExtrudeGeometry if GLB ever unavailable
let sharedFallbackBodyGeo = null;
let sharedFallbackFaceGeo = null;
function getFallbackGeometries() {
  if (!sharedFallbackBodyGeo) {
    const hw = PRISM_CARD_W * 0.5;
    const hh = PRISM_CARD_H * 0.5;
    const r = 0.30;
    const s = new THREE.Shape();
    s.moveTo(-hw + r, -hh);
    s.lineTo(hw - r, -hh);
    s.quadraticCurveTo(hw, -hh, hw, -hh + r);
    s.lineTo(hw, hh - r);
    s.quadraticCurveTo(hw, hh, hw - r, hh);
    s.lineTo(-hw + r, hh);
    s.quadraticCurveTo(-hw, hh, -hw, hh - r);
    s.lineTo(-hw, -hh + r);
    s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

    sharedFallbackBodyGeo = new THREE.ExtrudeGeometry(s, {
      depth: PRISM_CARD_D,
      bevelEnabled: true,
      bevelThickness: 0.008,
      bevelSize: 0.008,
      bevelSegments: 2,
      curveSegments: 14,
    });
    sharedFallbackBodyGeo.translate(0, 0, -PRISM_CARD_D * 0.5);

    sharedFallbackFaceGeo = new THREE.ShapeGeometry(s, 14);
    const pos = sharedFallbackFaceGeo.attributes.position;
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = (pos.getX(i) + hw) / PRISM_CARD_W;
      uvs[i * 2 + 1] = (pos.getY(i) + hh) / PRISM_CARD_H;
    }
    sharedFallbackFaceGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  return { bodyGeo: sharedFallbackBodyGeo, faceGeo: sharedFallbackFaceGeo };
}

// Shared geometries for floating layers & accents (reused across all cards -> zero per-draw GPU geometry churn!)
const sharedLayerPlane = new THREE.PlaneGeometry(PRISM_CARD_W, PRISM_CARD_H, 1, 1);
const sharedSubjPlane = new THREE.PlaneGeometry(PRISM_CARD_W, PRISM_CARD_H, 18, 26);
const sharedStarRingPlane = new THREE.PlaneGeometry(1, 1);
const sharedAuraPlane = new THREE.PlaneGeometry(9.8, 9.8);
const sharedBeamPlane = new THREE.PlaneGeometry(4.4, 18.0);
const sharedTableShadowPlane = new THREE.PlaneGeometry(PRISM_CARD_W * 1.38, PRISM_CARD_H * 1.24);
const sharedPomClaspGeo = new THREE.TorusGeometry(0.20, 0.045, 8, 18);
const sharedPomCoreGeo = new THREE.SphereGeometry(0.32, 12, 10);
const sharedPomTuftGeo = new THREE.SphereGeometry(0.15, 8, 6);

const _invMatrix = new THREE.Matrix4();
const _instDummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();

const SURFACE_PALETTES = {
  snow: [0xffffff, 0xe4f6ff, 0xcbeeff, 0xf2ecff],
  stars: [0xffe796, 0xffa6d8, 0xffffff, 0xd8beff, 0xa2f0ff],
  flowers: [0xffb4d8, 0xfff4f9, 0xffd0ba, 0xe8ccff, 0xff94c4],
  glint: [0xfff2c2, 0xffb8dc, 0xffffff, 0xd9c6ff],
};

export class PrismCardRenderer {
  constructor({ card, profile, textures, materialFactory, textureLoader, transientSubjectUrl = null, trackedSubjectKeys = null }) {
    this.cat = card;
    this.card = card;
    this.profile = profile;
    this.rarity = card.rarity || 'R';
    this.isUR = this.rarity === 'UR';
    this.isSSR = this.rarity === 'SSR';
    this.craftVariant = profile.craftVariant || null;
    this.craftCode = profile.craftCode || 0;
    this.materialFactory = materialFactory;
    this.textureLoader = textureLoader;
    this._disposed = false;
    this._trackedSubjectKeys = new Set();
    if (transientSubjectUrl) this._trackedSubjectKeys.add(transientSubjectUrl);
    if (Array.isArray(trackedSubjectKeys)) {
      for (const k of trackedSubjectKeys) if (k) this._trackedSubjectKeys.add(k);
    }

    this.group = new THREE.Group();
    this.cardPivot = new THREE.Group();
    this.group.add(this.cardPivot);

    // Per-card unique Layer 8 typography texture (disposed when card is disposed)
    this.textTex = textures.textTex;
    this._origBackgroundTex = textures.backgroundTex;
    this._origBackgroundBlurTex = textures.backgroundBlurTex;
    this.isOpaquePhoto = Boolean(textures.isOpaquePhoto);

    const sharedBack = textureLoader.getCardBackTextures();
    this.matSet = materialFactory.createCardMaterialSet({
      backgroundTex: this.isOpaquePhoto ? textures.subjectTex : textures.backgroundTex,
      backgroundBlurTex: this.isOpaquePhoto ? (textures.subjectBlurTex || textures.subjectTex) : textures.backgroundBlurTex,
      subjectTex: textures.subjectTex,
      frameTex: textures.frameTex,
      effectTex: textures.effectTex,
      textTex: this.textTex,
      backTex: textures.backTex || sharedBack.backTex,
      backReliefTex: textures.backReliefTex || sharedBack.backReliefTex,
      backNormalTex: textures.backNormalTex || sharedBack.backNormalTex,
      forgedMetalTex: textures.forgedMetalTex || sharedBack.forgedMetalTex,
      profile,
      rarityTier: RARITY_TIER[this.rarity] || 1,
    });
    this.uniforms = this.matSet.uniforms;
    this.uniforms.uFullArtMode.value = this.isOpaquePhoto ? 1.0 : 0.0;

    // --- LAYER 0: Solid 3D Card Body from PrismDeck Forge `card.glb` ---
    this._bodyMeshes = [];
    this._buildSolidCardBody(textures.cardModelTemplate);

    // --- LAYER 3: Floating 3D Ambient Effects Mesh (behind cat subject!) ---
    this.fxMesh = new THREE.Mesh(sharedLayerPlane, this.matSet.effectsMat);
    this.fxMesh.position.set(0, 0, PRISM_CARD_D * 0.5 + 0.036);
    this.cardPivot.add(this.fxMesh);

    // --- Soft Contact Shadow directly beneath elevated Cat Subject ---
    this.subjectShadowMat = new THREE.MeshBasicMaterial({
      map: textures.subjectShadowTex || textureLoader.getEmptyTexture(),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.subjectShadowMesh = new THREE.Mesh(sharedLayerPlane, this.subjectShadowMat);
    this.subjectShadowMesh.position.set(0, 0, PRISM_CARD_D * 0.5 + 0.046);
    this.subjectShadowMesh.visible = !this.isOpaquePhoto;
    this.cardPivot.add(this.subjectShadowMesh);

    // --- LAYERS 4 + 5 + 7: Coherent Elevated Cat Subject (Zero Double-Ghosting; hidden in Full-Art JPEG mode!) ---
    this.subjectMesh = new THREE.Mesh(sharedSubjPlane, this.matSet.subjectMat);
    this.subjectMesh.position.set(0, 0, PRISM_CARD_D * 0.5 + 0.095);
    this.subjectMesh.visible = !this.isOpaquePhoto;
    this.subjectMesh.userData.cardRef = this;
    this.cardPivot.add(this.subjectMesh);

    // --- LAYER 8: Crisp Non-Occluded Typography Overlay ---
    this.textMesh = new THREE.Mesh(sharedLayerPlane, this.matSet.textMat);
    this.textMesh.position.set(0, 0, PRISM_CARD_D * 0.5 + 0.058);
    this.cardPivot.add(this.textMesh);

    // --- UR / SSR & Holo Laser / Diamond Prism Star Rings strictly behind card (z = -2.35 -> zero clipping!) ---
    this.starRingsGroup = null;
    this.starRingMats = [];
    if (this.isUR || this.isSSR || this.craftCode >= 2) {
      this.starRingsGroup = new THREE.Group();
      this.starRingsGroup.position.set(0, 0.3, -2.35);
      const cfgs = (this.isUR || this.craftCode >= 3)
        ? [
            { size: 12.2, tint: this.craftCode >= 3 ? 0x9ce8ff : 0xff62ab, tiltX: 0.12, tiltY: -0.14, tiltZ: 0.32 },
            { size: 10.6, tint: this.craftCode >= 3 ? 0xd2a8ff : 0xa982ff, tiltX: -0.14, tiltY: 0.16, tiltZ: -0.38 },
            { size: 13.8, tint: this.craftCode >= 3 ? 0xffa8de : 0xffb57d, tiltX: 0.06, tiltY: 0.10, tiltZ: 0.14 },
          ]
        : [
            {
              size: 10.6,
              tint: this.craftCode === 2 ? 0x76e8ff : 0xff9476,
              tiltX: 0.10,
              tiltY: -0.10,
              tiltZ: 0.20,
            },
          ];
      for (const cfg of cfgs) {
        const mat = createStarRingHaloMaterial(cfg.tint);
        const mesh = new THREE.Mesh(sharedStarRingPlane, mat);
        mesh.rotation.set(cfg.tiltX, cfg.tiltY, cfg.tiltZ);
        mesh.userData.baseRot = { x: cfg.tiltX, y: cfg.tiltY, z: cfg.tiltZ };
        mesh.userData.baseSize = cfg.size;
        mesh.scale.setScalar(cfg.size);
        this.starRingsGroup.add(mesh);
        this.starRingMats.push({ mesh, mat });
      }
      this.starRingsGroup.visible = false;
      this.cardPivot.add(this.starRingsGroup);
    }

    // --- Cute 3D Fluffy Plush Pom-Pom Corner Charm on SSR & UR Cards! ---
    this.pomCharmGroup = null;
    this._pomMats = [];
    if (this.isUR || this.isSSR) {
      this.pomCharmGroup = new THREE.Group();
      const ringMat = new THREE.MeshStandardMaterial({
        color: this.isUR ? 0xffb4d4 : 0xf4b698,
        metalness: 0.85,
        roughness: 0.22,
        fog: false,
      });
      const pomMat = new THREE.MeshPhysicalMaterial({
        color: this.isUR ? 0xffbddb : 0xffdac6,
        roughness: 0.92,
        metalness: 0.0,
        sheen: 1.0,
        sheenColor: new THREE.Color(0xffffff),
        sheenRoughness: 0.68,
        fog: false,
      });
      this._pomMats.push(ringMat, pomMat);
      const clasp = new THREE.Mesh(sharedPomClaspGeo, ringMat);
      clasp.position.set(0, 0.18, 0);
      this.pomCharmGroup.add(clasp);

      const core = new THREE.Mesh(sharedPomCoreGeo, pomMat);
      core.position.set(0.06, -0.14, 0.04);
      this.pomCharmGroup.add(core);
      // Tiny outer fuzz tufts around the pom-pom for fluffy silhouette!
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        const tuft = new THREE.Mesh(sharedPomTuftGeo, pomMat);
        tuft.position.set(0.06 + Math.cos(a) * 0.22, -0.14 + Math.sin(a) * 0.22, 0.06 + (i % 2) * 0.06);
        this.pomCharmGroup.add(tuft);
      }
      this.pomCharmGroup.position.set(PRISM_CARD_W * 0.5 + 0.12, PRISM_CARD_H * 0.5 - 0.58, 0.08);
      this.cardPivot.add(this.pomCharmGroup);
    }

    // --- Rarity Reveal Ring Aura, SSR Beam & Soft Rosy Table Shadow ---
    const { tableShadowTex, auraTex } = textureLoader.getUtilityTextures();
    const auraColor =
      this.craftCode === 3 ? 0xb4eeff :
      this.craftCode === 2 ? 0x86e8ff :
      this.craftCode === 1 ? 0xffe296 :
      this.rarity === 'UR' ? 0xff94c6 :
      this.rarity === 'SSR' ? 0xffb89c :
      this.rarity === 'SR' ? 0xc8a8ff : 0x86d5f4;

    this.auraMat = new THREE.MeshBasicMaterial({
      map: auraTex,
      color: auraColor,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.auraMesh = new THREE.Mesh(sharedAuraPlane, this.auraMat);
    this.auraMesh.position.set(0, 0, -0.14);
    this.cardPivot.add(this.auraMesh);

    this.beamMat = null;
    if (this.isSSR || this.isUR) {
      this.beamMat = new THREE.MeshBasicMaterial({
        color: this.isUR ? 0xffb0d6 : 0xffc9ae,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      this.beamMesh = new THREE.Mesh(sharedBeamPlane, this.beamMat);
      this.beamMesh.position.set(0, 1.4, -0.35);
      this.cardPivot.add(this.beamMesh);
    }

    this.tableShadowMat = new THREE.MeshBasicMaterial({
      map: tableShadowTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.tableShadowMesh = new THREE.Mesh(sharedTableShadowPlane, this.tableShadowMat);
    this.tableShadowMesh.position.set(0.18, -0.26, -0.24);
    this.cardPivot.add(this.tableShadowMesh);

    // --- 3D Card-Face Animated Floating & Bouncing Layer (UR: Snow / Stars / Flowers; JPG: Subtle 3D Glints) ---
    this.surfaceAnimMesh = null;
    this.surfaceAnimMat = null;
    this._surfaceAnimGeo = null;
    this._surfaceAnimAttr = null;
    this._surfaceParticles = [];
    this.surfaceAnimTheme = null;
    if (this.isUR || this.isOpaquePhoto) {
      this._initSurfaceAnimation();
    }

    this.setLayerOrder(0);
  }

  _resolveSurfaceAnimTheme() {
    if (!this.isUR) return 'glint';
    const fxId = this.profile?.appearance?.effectId || '';
    const bgId = this.profile?.appearance?.backgroundId || '';
    if (fxId === 'snow_flakes') return 'snow';
    if (fxId === 'sakura_petals') return 'flowers';
    if (fxId === 'star_dust' || fxId === 'star_glint' || fxId === 'holo_grating') return 'stars';
    if (this.isOpaquePhoto) {
      const themes = ['snow', 'stars', 'flowers'];
      const h = hashString(String(this.card?.collectorId || this.card?.id || this.card?.name || 'ur'));
      return themes[h % themes.length];
    }
    if (bgId === 'aurora') return 'snow';
    if (['sakura', 'strawberry-cloud', 'peach-ribbon', 'fluffy-plush', 'warm-room'].includes(bgId)) {
      return 'flowers';
    }
    return 'stars';
  }

  _initSurfaceAnimation() {
    if (this.surfaceAnimMesh || !this.textureLoader || !this.materialFactory) return;
    const theme = this._resolveSurfaceAnimTheme();
    this.surfaceAnimTheme = theme;
    const count = this.isUR ? 28 : this.isSSR ? 14 : 10;
    const atlasTex = this.textureLoader.getSurfaceParticleAtlas();

    const geo = new THREE.PlaneGeometry(1, 1);
    const cellAlphaArr = new Float32Array(count * 2);
    const cellAlphaAttr = new THREE.InstancedBufferAttribute(cellAlphaArr, 2);
    cellAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aCellAlpha', cellAlphaAttr);

    const mat = this.materialFactory.createSurfaceAnimMaterial(atlasTex);
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;

    const seed = hashString(`surf:${this.card?.collectorId || this.card?.id || this.card?.name || 'card'}:${theme}`);
    const rng = mulberry32(seed);
    const palette = SURFACE_PALETTES[theme] || SURFACE_PALETTES.stars;

    this._surfaceParticles = [];
    for (let i = 0; i < count; i++) {
      _tmpColor.setHex(palette[i % palette.length]);
      mesh.setColorAt(i, _tmpColor);

      // Keep ~72% along upper/outer frame bands so cat face stays crisp & unobstructed, 28% delicate drift across window
      const inPerimeter = i < Math.ceil(count * 0.72);
      let baseX;
      if (inPerimeter) {
        const side = i % 2 === 0 ? -1 : 1;
        baseX = side * lerp(1.65, 2.90, rng());
      } else {
        baseX = lerp(-2.10, 2.10, rng());
      }

      let cell = 1;
      let isBouncer = false;
      if (theme === 'snow') {
        cell = i % 5 < 3 ? 0 : 3;
      } else if (theme === 'flowers') {
        cell = i % 5 < 3 ? 2 : 3;
      } else if (theme === 'stars') {
        cell = i % 3 !== 2 ? 1 : 3;
        isBouncer = i % 2 === 0;
      } else {
        cell = i % 3 !== 2 ? 1 : 3;
        isBouncer = true;
      }

      const sizeBase =
        theme === 'glint'
          ? lerp(0.22, 0.40, rng())
          : cell === 3
            ? lerp(0.24, 0.42, rng())
            : lerp(0.38, 0.68, rng());

      this._surfaceParticles.push({
        cell,
        isBouncer,
        baseX,
        baseY: lerp(-2.15, 3.35, rng()),
        baseZ: PRISM_CARD_D * 0.5 + lerp(0.11, this.isUR ? 0.44 : 0.26, rng()),
        size: sizeBase * (inPerimeter ? 1.04 : 0.78),
        phase: rng() * Math.PI * 2,
        fallPhase: rng(),
        fallSpeed: theme === 'snow' ? lerp(0.10, 0.19, rng()) : theme === 'flowers' ? lerp(0.09, 0.17, rng()) : lerp(0.13, 0.22, rng()),
        swayAmp: theme === 'flowers' ? lerp(0.32, 0.68, rng()) : lerp(0.14, 0.36, rng()),
        swayFreq: lerp(1.1, 2.4, rng()),
        hopAmp: theme === 'stars' ? lerp(0.22, 0.48, rng()) : theme === 'glint' ? lerp(0.14, 0.30, rng()) : lerp(0.08, 0.18, rng()),
        hopFreq: lerp(1.6, 3.1, rng()),
        zBobAmp: lerp(0.04, 0.11, rng()),
        spinX: (rng() - 0.5) * (theme === 'flowers' ? 2.4 : 1.5),
        spinY: (rng() - 0.5) * (theme === 'flowers' ? 2.8 : 1.8),
        spinZ: (rng() - 0.5) * (theme === 'snow' ? 1.4 : 2.2),
        twinkleFreq: lerp(2.2, 4.8, rng()),
      });

      cellAlphaArr[i * 2] = cell;
      cellAlphaArr[i * 2 + 1] = 0.85;
      _instDummy.position.set(baseX, 0, PRISM_CARD_D * 0.5 + 0.14);
      _instDummy.rotation.set(0, 0, 0);
      _instDummy.scale.setScalar(0.001);
      _instDummy.updateMatrix();
      mesh.setMatrixAt(i, _instDummy.matrix);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.instanceMatrix.needsUpdate = true;
    cellAlphaAttr.needsUpdate = true;

    this._surfaceAnimGeo = geo;
    this._surfaceAnimAttr = cellAlphaAttr;
    this.surfaceAnimMat = mat;
    this.surfaceAnimMesh = mesh;
    this.cardPivot.add(mesh);
  }

  _updateSurfaceAnimation(time, facingFront) {
    if (!this.surfaceAnimMesh || !this._surfaceParticles.length) return;
    const fxOp = this.uniforms?.uFxOpacity?.value ?? 0.85;
    const show = facingFront && fxOp > 0.02;
    this.surfaceAnimMesh.visible = show;
    if (!show) return;

    this.surfaceAnimMat.uniforms.uOpacity.value = clamp(fxOp * (this.isUR ? 1.05 : 0.82), 0, 1);
    const arr = this._surfaceAnimAttr.array;
    const theme = this.surfaceAnimTheme;
    const topY = 3.72;
    const botY = -2.52;
    const spanY = topY - botY;

    for (let i = 0; i < this._surfaceParticles.length; i++) {
      const p = this._surfaceParticles[i];
      let x, y, z, rx, ry, rz, sc, alpha;

      if (p.isBouncer) {
        // Joyful 3D elastic bounce & twinkle in front of the card face!
        const hopSin = Math.abs(Math.sin(time * p.hopFreq + p.phase));
        const hopLift = Math.pow(hopSin, 0.72) * p.hopAmp;
        const twinkle = 0.52 + 0.48 * Math.sin(time * p.twinkleFreq + p.phase * 1.7);
        x = p.baseX + Math.sin(time * p.swayFreq * 0.75 + p.phase) * p.swayAmp * 0.55;
        y = p.baseY + hopLift;
        z = p.baseZ + Math.sin(time * p.hopFreq + p.phase) * p.zBobAmp;
        rx = Math.sin(time * p.spinX + p.phase) * 0.45;
        ry = Math.cos(time * p.spinY + p.phase) * 0.55;
        rz = time * p.spinZ * 0.65 + p.phase;
        sc = p.size * (0.72 + 0.42 * twinkle + hopSin * 0.16);
        alpha = (0.45 + 0.55 * twinkle) * (theme === 'glint' ? 0.78 : 0.96);
      } else {
        // Continuous 3D falling shower (snowflakes / blossoms / starfall) with figure-8 flutter & bounce!
        const prog = (((p.fallPhase + time * p.fallSpeed) % 1) + 1) % 1;
        const edgeFade = smoothstep(0.0, 0.14, prog) * (1.0 - smoothstep(0.78, 1.0, prog));
        const flutter =
          Math.sin(time * p.swayFreq + p.phase) * p.swayAmp +
          Math.cos(time * p.swayFreq * 1.9 + p.phase * 0.6) * p.swayAmp * 0.28;
        const miniBounce = Math.abs(Math.sin(time * p.hopFreq + p.phase)) * p.hopAmp * 0.65;

        x = clamp(p.baseX + flutter, -3.02, 3.02);
        y = topY - prog * spanY + miniBounce;
        z = p.baseZ + Math.sin(time * p.swayFreq * 1.2 + p.phase) * p.zBobAmp;

        if (theme === 'flowers') {
          rx = time * p.spinX + Math.sin(time * 2.1 + p.phase) * 0.5;
          ry = time * p.spinY + p.phase;
          rz = time * p.spinZ;
        } else if (theme === 'snow') {
          rx = Math.sin(time * p.spinX + p.phase) * 0.65;
          ry = Math.cos(time * p.spinY + p.phase) * 0.65;
          rz = time * p.spinZ + p.phase;
        } else {
          rx = Math.sin(time * p.spinX + p.phase) * 0.4;
          ry = Math.cos(time * p.spinY + p.phase) * 0.4;
          rz = time * p.spinZ + p.phase;
        }

        const twinkle = 0.72 + 0.28 * Math.sin(time * p.twinkleFreq + p.phase);
        sc = p.size * (0.78 + 0.30 * twinkle) * (0.65 + 0.35 * edgeFade);
        alpha = edgeFade * (0.62 + 0.38 * twinkle);
      }

      // Softly attenuate particles passing directly over the center cat face so eyes stay crystal clear
      const faceDist = Math.hypot(x / 1.35, (y - 0.55) / 1.45);
      const faceClear = lerp(0.42, 1.0, smoothstep(0.45, 1.15, faceDist));

      _instDummy.position.set(x, y, z);
      _instDummy.rotation.set(rx, ry, rz);
      _instDummy.scale.setScalar(sc * lerp(0.76, 1.0, faceClear));
      _instDummy.updateMatrix();
      this.surfaceAnimMesh.setMatrixAt(i, _instDummy.matrix);
      arr[i * 2] = p.cell;
      arr[i * 2 + 1] = alpha * faceClear;
    }

    this.surfaceAnimMesh.instanceMatrix.needsUpdate = true;
    this._surfaceAnimAttr.needsUpdate = true;
  }

  /**
   * Assign an exclusive atomic renderOrder band to this entire card (body + fx + shadow + text + cat + charm)
   * so cards strictly layer back-to-front as single cohesive units and NEVER interleave sub-layers across cards!
   */
  setLayerOrder(cardRank = 0) {
    const base = 20 + Math.max(0, Math.floor(cardRank)) * 20;
    if (this._lastLayerBase === base) return;
    this._lastLayerBase = base;

    for (const { mesh } of this.starRingMats) mesh.renderOrder = base + 0;
    if (this.tableShadowMesh) this.tableShadowMesh.renderOrder = base + 1;
    if (this.beamMesh) this.beamMesh.renderOrder = base + 2;
    if (this.auraMesh) this.auraMesh.renderOrder = base + 3;
    for (const m of this._bodyMeshes) m.renderOrder = base + 4;
    if (this.fxMesh) this.fxMesh.renderOrder = base + 6;
    if (this.subjectShadowMesh) this.subjectShadowMesh.renderOrder = base + 7;
    if (this.textMesh) this.textMesh.renderOrder = base + 8;
    if (this.subjectMesh) this.subjectMesh.renderOrder = base + 9;
    if (this.pomCharmGroup) {
      this.pomCharmGroup.traverse((ob) => {
        if (ob.isMesh) ob.renderOrder = base + 10;
      });
    }
    if (this.surfaceAnimMesh) this.surfaceAnimMesh.renderOrder = base + 11;
  }

  _buildSolidCardBody(glbTemplate) {
    if (glbTemplate) {
      const cloned = glbTemplate.clone(true);
      // PrismDeck Forge `card.glb` is 6.30 wide × 9.45 tall (in XZ, rotated +90°X inside GLB).
      // Scale Y by 8.80/9.45 so it matches exact 6.3 × 8.8 collector card dimensions seamlessly!
      const glbHolder = new THREE.Group();
      glbHolder.scale.set(1.0, PRISM_CARD_H / 9.45, 1.0);
      glbHolder.position.set(0, 0, PRISM_CARD_D * 0.5);

      const roleMap = {
        web_front: this.matSet.frontMat,
        web_back: this.matSet.backMat,
        web_edge: this.matSet.edgeMat,
        web_gold: this.matSet.goldTrimMat,
      };
      let mappedFront = false;
      cloned.traverse((ob) => {
        if (!ob.isMesh) return;
        const role = ob.material?.name;
        if (role === 'web_front') mappedFront = true;
        ob.material = roleMap[role] || this.matSet.edgeMat;
        ob.castShadow = true;
        ob.receiveShadow = true;
        ob.userData.cardRef = this;
        this._bodyMeshes.push(ob);
      });
      if (mappedFront) {
        glbHolder.add(cloned);
        this.cardPivot.add(glbHolder);
        this.modelRoot = glbHolder;
        return;
      }
      this._bodyMeshes.length = 0;
    }

    // Fallback rounded extruded card geometry
    const { bodyGeo, faceGeo } = getFallbackGeometries();
    const body = new THREE.Mesh(bodyGeo, this.matSet.edgeMat);
    body.castShadow = true;
    body.receiveShadow = true;
    body.userData.cardRef = this;

    const front = new THREE.Mesh(faceGeo, this.matSet.frontMat);
    front.position.z = PRISM_CARD_D * 0.5 + 0.01;
    front.userData.cardRef = this;

    const back = new THREE.Mesh(faceGeo, this.matSet.backMat);
    back.rotation.y = Math.PI;
    back.position.z = -(PRISM_CARD_D * 0.5 + 0.01);
    back.userData.cardRef = this;

    this._bodyMeshes.push(body, front, back);
    this.cardPivot.add(body, front, back);
  }

  /**
   * Update card-local viewing direction `uView` (PrismDeck Forge exact formula)
   * so parallax, A+B background depth, and holographic diffraction react to real camera angle!
   */
  updateViewVector(camera) {
    if (!camera) return;
    this.cardPivot.updateWorldMatrix(true, false);
    _invMatrix.copy(this.cardPivot.matrixWorld).invert();
    this.uniforms.uView.value
      .copy(camera.position)
      .applyMatrix4(_invMatrix)
      .normalize();

    // Hide front-only floating popout layers cleanly when viewing card back,
    // AND NEVER float subjectMesh/subjectShadowMesh on opaque JPG full-art cards!
    const facingFront = this.uniforms.uView.value.z > -0.04;
    const showFloatingSubject = facingFront && !this.isOpaquePhoto;
    this.subjectMesh.visible = showFloatingSubject;
    this.subjectShadowMesh.visible = showFloatingSubject && this.subjectShadowMat.opacity > 0.01;
    this.fxMesh.visible = facingFront && this.uniforms.uFxOpacity.value > 0.01;
    this.textMesh.visible = facingFront;
    if (this.surfaceAnimMesh) {
      this.surfaceAnimMesh.visible = facingFront && this.uniforms.uFxOpacity.value > 0.02;
    }
  }

  /**
   * Synchronize all deterministic shader uniforms, subject depth elevation, pop-out border break,
   * breathing motion, effects, star rings, and shadows!
   */
  setEffects({
    camera = null,
    time = 0,
    popAmount = 0,
    breathTime = 0,
    crackGlow = 0,
    riftOpen = 0,
    revealShimmer = 0,
    auraOpacity = 0,
    auraScale = 1,
    beamOpacity = 0,
    starRingsOpacity = 0,
    shadowOpacity = 0.42,
    fxOpacity = 0.85,
  } = {}) {
    const app = this.profile.appearance;
    const canBreak = !this.isOpaquePhoto && Boolean(app.subjectTransform?.canPopout);
    const baseDepth = app.depth?.subject ?? 0.22;
    const maxBreakDepth = app.depth?.foreground ?? 0.55;
    const pop = this.isOpaquePhoto ? 0 : clamp(popAmount, 0, 1);

    this.uniforms.uTime.value = time;
    this.uniforms.uCrackGlow.value = crackGlow;
    this.uniforms.uRiftOpen.value = riftOpen;
    this.uniforms.uRevealShimmer.value = revealShimmer;
    this.uniforms.uPop.value = pop;
    this.uniforms.uBreathTime.value = breathTime;
    this.uniforms.uFxOpacity.value = fxOpacity;

    // Layer 4 -> Layer 7 compact coherent Z elevation ONLY for transparent cutout PNGs (disabled for opaque JPGs!)
    if (!this.isOpaquePhoto) {
      const curZ = PRISM_CARD_D * 0.5 + lerp(0.068 + baseDepth * 0.05, 0.095 + maxBreakDepth * (canBreak ? 0.16 : 0.08), pop);
      const liftY = canBreak ? (this.isUR ? 0.54 : 0.24) * pop : 0.06 * pop;
      const popScale = canBreak ? lerp(1.0, this.isUR ? 1.13 : 1.06, pop) : lerp(1.0, 1.03, pop);

      this.subjectMesh.position.set(0, liftY, curZ);
      this.subjectMesh.scale.set(popScale, popScale, 1);

      const tr = app.subjectTransform || { scale: 1.0, x: 0, y: 0 };
      const shadowVis = clamp(0.14 + pop * (this.isUR ? 0.20 : 0.14), 0, 0.34);
      this.subjectShadowMesh.position.set(
        (tr.x || 0) * PRISM_CARD_W - 0.10 * (0.4 + pop),
        liftY - (tr.y || 0) * PRISM_CARD_H - 0.12 * (0.4 + pop),
        PRISM_CARD_D * 0.5 + 0.046
      );
      const shScale = popScale * clamp(tr.scale || 1.0, 0.72, 1.12);
      this.subjectShadowMesh.scale.set(shScale, shScale, 1);
      this.subjectShadowMat.opacity = shadowVis;
    } else {
      this.subjectMesh.visible = false;
      this.subjectShadowMesh.visible = false;
      this.subjectShadowMat.opacity = 0;
    }

    // Effects plane behind subject
    this.fxMesh.position.z = PRISM_CARD_D * 0.5 + 0.036;

    if (camera) this.updateViewVector(camera);

    const facingFront = this.uniforms.uView.value.z > -0.04;
    this._updateSurfaceAnimation(time, facingFront);

    // Cosmic star rings behind UR/SSR card
    if (this.starRingsGroup) {
      this.starRingsGroup.visible = starRingsOpacity > 0.005;
      if (this.starRingsGroup.visible) {
        this.starRingMats.forEach(({ mesh, mat }, idx) => {
          mat.uniforms.uOpacity.value = starRingsOpacity * (idx === 2 ? 0.55 : 0.85);
          mat.uniforms.uTime.value = time;
          const dir = idx % 2 === 0 ? 1 : -1;
          const b = mesh.userData.baseRot;
          mesh.rotation.set(
            b.x + Math.sin(time * 0.35 + idx) * 0.05,
            b.y + Math.cos(time * 0.3 + idx) * 0.05,
            b.z + dir * time * (0.28 + idx * 0.1)
          );
          mesh.scale.setScalar((mesh.userData.baseSize || 12) * lerp(0.55, 1.0, clamp(starRingsOpacity * 1.25, 0, 1)));
        });
      }
    }

    // Rarity landing aura
    this.auraMesh.visible = auraOpacity > 0.005;
    if (this.auraMesh.visible) {
      this.auraMat.opacity = auraOpacity;
      this.auraMesh.scale.setScalar(auraScale);
      this.auraMesh.rotation.z = time * 0.45;
    }

    if (this.beamMat) {
      this.beamMesh.visible = beamOpacity > 0.005;
      this.beamMat.opacity = beamOpacity;
    }

    if (this.pomCharmGroup) {
      this.pomCharmGroup.rotation.z = Math.sin(time * 2.1) * 0.14;
      this.pomCharmGroup.rotation.y = Math.cos(time * 1.5) * 0.10;
    }

    this.tableShadowMesh.visible = shadowOpacity > 0.005;
    this.tableShadowMat.opacity = shadowOpacity;
  }

  /**
   * Seamlessly hot-swap subject & shadow GPU textures in place (e.g. preview thumbnail -> HD subject)
   * with zero mesh rebuild, zero shader recompilation, and zero frame flicker!
   */
  setSubjectTextures(subjectTex, subjectShadowTex, subjectKey = null, { isOpaquePhoto = false, blurTex = null } = {}) {
    if (this._disposed) {
      if (subjectKey && this.textureLoader) this.textureLoader.releaseSubject(subjectKey);
      return false;
    }
    if (subjectKey) {
      if (this._trackedSubjectKeys.has(subjectKey)) {
        // Already tracked once; release duplicate retain increment
        this.textureLoader?.releaseSubject(subjectKey);
      } else {
        this._trackedSubjectKeys.add(subjectKey);
      }
    }
    this.isOpaquePhoto = Boolean(isOpaquePhoto);
    if (this.uniforms?.uFullArtMode) {
      this.uniforms.uFullArtMode.value = this.isOpaquePhoto ? 1.0 : 0.0;
    }
    if (this.isOpaquePhoto) {
      if (subjectTex && this.uniforms?.tBackground) {
        this.uniforms.tBackground.value = subjectTex;
      }
      if (this.uniforms?.tBackgroundBlur) {
        this.uniforms.tBackgroundBlur.value = blurTex || subjectTex || this._origBackgroundBlurTex;
      }
      if (this.subjectMesh) this.subjectMesh.visible = false;
      if (this.subjectShadowMesh) this.subjectShadowMesh.visible = false;
      if (this.uniforms?.uPop) this.uniforms.uPop.value = 0;
      if (!this.surfaceAnimMesh) {
        this._initSurfaceAnimation();
        if (this.surfaceAnimMesh && this._lastLayerBase !== undefined) {
          this.surfaceAnimMesh.renderOrder = this._lastLayerBase + 11;
        }
      }
    } else {
      if (this.uniforms?.tBackground) this.uniforms.tBackground.value = this._origBackgroundTex;
      if (this.uniforms?.tBackgroundBlur) this.uniforms.tBackgroundBlur.value = this._origBackgroundBlurTex;
      if (subjectTex && this.uniforms?.tSubject) {
        this.uniforms.tSubject.value = subjectTex;
      }
      if (subjectShadowTex && this.subjectShadowMat) {
        this.subjectShadowMat.map = subjectShadowTex;
        this.subjectShadowMat.needsUpdate = true;
      }
      if (this.subjectMesh) this.subjectMesh.visible = true;
      if (this.subjectShadowMesh) this.subjectShadowMesh.visible = true;
    }
    return true;
  }

  /**
   * Live-switch special craft finish (normal / foil_star / holo_laser / prism_crystal) in 3D Inspector!
   */
  setCraftVariant(craftMeta, newTextTex = null) {
    if (this._disposed) {
      newTextTex?.dispose();
      return;
    }
    this.craftVariant = craftMeta || null;
    this.craftCode = craftMeta?.craftCode || 0;
    if (this.uniforms?.uCraftType) {
      this.uniforms.uCraftType.value = this.craftCode;
    }
    if (newTextTex && this.uniforms?.tText) {
      if (this.textTex && this.textTex !== newTextTex) this.textTex.dispose();
      this.textTex = newTextTex;
      this.uniforms.tText.value = newTextTex;
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this.matSet.dispose();
    if (this.textTex && this.textTex !== this.textureLoader?.emptyTex) this.textTex.dispose();
    this.subjectShadowMat.dispose();
    this.auraMat.dispose();
    if (this.beamMat) this.beamMat.dispose();
    this.tableShadowMat.dispose();
    for (const { mat } of this.starRingMats) mat.dispose();
    if (Array.isArray(this._pomMats)) {
      for (const m of this._pomMats) m?.dispose();
      this._pomMats.length = 0;
    }
    if (this.surfaceAnimMat) this.surfaceAnimMat.dispose();
    if (this._surfaceAnimGeo) this._surfaceAnimGeo.dispose();
    if (this.textureLoader) {
      for (const k of this._trackedSubjectKeys) {
        this.textureLoader.releaseSubject(k);
      }
      this._trackedSubjectKeys.clear();
    }
  }
}
