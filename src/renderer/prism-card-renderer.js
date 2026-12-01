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
import { clamp, lerp } from '../prng.js';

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

    this.setLayerOrder(0);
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

    // Hide front-only floating popout layers cleanly when viewing card back!
    const facingFront = this.uniforms.uView.value.z > -0.04;
    this.subjectMesh.visible = facingFront;
    this.subjectShadowMesh.visible = facingFront && this.subjectShadowMat.opacity > 0.01;
    this.fxMesh.visible = facingFront && this.uniforms.uFxOpacity.value > 0.01;
    this.textMesh.visible = facingFront;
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
    const canBreak = Boolean(app.subjectTransform?.canPopout);
    const baseDepth = app.depth?.subject ?? 0.22;
    const maxBreakDepth = app.depth?.foreground ?? 0.55;
    const pop = clamp(popAmount, 0, 1);

    this.uniforms.uTime.value = time;
    this.uniforms.uCrackGlow.value = crackGlow;
    this.uniforms.uRiftOpen.value = riftOpen;
    this.uniforms.uRevealShimmer.value = revealShimmer;
    this.uniforms.uPop.value = pop;
    this.uniforms.uBreathTime.value = breathTime;
    this.uniforms.uFxOpacity.value = fxOpacity;

    // Layer 4 -> Layer 7 compact coherent Z elevation (3D depth comes from shader parallax + pop scale/lift;
    // keeping physical Z snug prevents a card's cat body from ever slicing through neighboring cards!)
    const curZ = PRISM_CARD_D * 0.5 + lerp(0.068 + baseDepth * 0.05, 0.095 + maxBreakDepth * (canBreak ? 0.16 : 0.08), pop);
    const liftY = canBreak ? (this.isUR ? 0.54 : 0.24) * pop : 0.06 * pop;
    const popScale = canBreak ? lerp(1.0, this.isUR ? 1.13 : 1.06, pop) : lerp(1.0, 1.03, pop);

    this.subjectMesh.position.set(0, liftY, curZ);
    this.subjectMesh.scale.set(popScale, popScale, 1);

    // Dynamic refined contact shadow tightly aligned beneath elevated subject (hidden in Full-Art JPEG mode)
    this.subjectMesh.visible = !this.isOpaquePhoto;
    this.subjectShadowMesh.visible = !this.isOpaquePhoto;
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

    // Effects plane behind subject
    this.fxMesh.position.z = PRISM_CARD_D * 0.5 + 0.036;

    if (camera) this.updateViewVector(camera);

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
    if (this.textureLoader) {
      for (const k of this._trackedSubjectKeys) {
        this.textureLoader.releaseSubject(k);
      }
      this._trackedSubjectKeys.clear();
    }
  }
}
