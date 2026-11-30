/**
 * True 3D Extruded Collector Card (6.3 × 8.8 × 0.03 cm, corner radius 0.3 cm)
 * with GLSL view-dependent holographic diffraction, per-rarity metallic edges,
 * contact shadows, rarity landing rings, and multi-depth 2.5D pop-out cat layers for UR/SSR.
 */

import * as THREE from 'three';
import {
  renderCardCanvases,
  createPopoutCutoutTexture,
  exportCardToPngDataUrl,
} from './textures.js';
import {
  createCardFrontHoloMaterial,
  createPopoutCatMaterial,
  createStarRingHaloMaterial,
} from './shaders.js';
import { clamp, lerp } from './prng.js';

export const CARD_W = 6.3;
export const CARD_H = 8.8;
export const CARD_D = 0.03;
export const CARD_R = 0.30;

const RARITY_TO_LEVEL = { R: 0, SR: 1, SSR: 2, UR: 3 };

function createRoundedCardShape(w = CARD_W, h = CARD_H, r = CARD_R) {
  const hw = w * 0.5;
  const hh = h * 0.5;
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
  return s;
}

/**
 * Shared immutable geometries for all cards (memory-efficient & razor crisp).
 */
export function createSharedCardGeometries() {
  const shape = createRoundedCardShape(CARD_W, CARD_H, CARD_R);

  // 1. Extruded physical body with subtle metallic bevel
  const bodyGeo = new THREE.ExtrudeGeometry(shape, {
    depth: CARD_D,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2,
    curveSegments: 14,
  });
  bodyGeo.translate(0, 0, -CARD_D * 0.5);
  bodyGeo.computeVertexNormals();

  // 2. Normalized UV front & back rounded-rectangle face caps
  const faceGeo = new THREE.ShapeGeometry(shape, 14);
  const posAttr = faceGeo.attributes.position;
  const uvArr = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    uvArr[i * 2] = (x + CARD_W * 0.5) / CARD_W;
    uvArr[i * 2 + 1] = (y + CARD_H * 0.5) / CARD_H;
  }
  faceGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));

  // 3. Soft radial contact shadow geometry (for table landing)
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 256;
  shadowCanvas.height = 256;
  const sctx = shadowCanvas.getContext('2d');
  const g = sctx.createRadialGradient(128, 128, 18, 128, 128, 122);
  g.addColorStop(0, 'rgba(3, 5, 14, 0.72)');
  g.addColorStop(0.55, 'rgba(5, 8, 22, 0.36)');
  g.addColorStop(1, 'rgba(5, 8, 22, 0)');
  sctx.fillStyle = g;
  sctx.fillRect(0, 0, 256, 256);
  const tableShadowTex = new THREE.CanvasTexture(shadowCanvas);

  // 4. Rarity landing aura texture
  const auraCanvas = document.createElement('canvas');
  auraCanvas.width = 256;
  auraCanvas.height = 256;
  const actx = auraCanvas.getContext('2d');
  const ag = actx.createRadialGradient(128, 128, 52, 128, 128, 124);
  ag.addColorStop(0, 'rgba(255,255,255,0)');
  ag.addColorStop(0.55, 'rgba(255,255,255,0.68)');
  ag.addColorStop(0.75, 'rgba(255,255,255,0.28)');
  ag.addColorStop(1, 'rgba(255,255,255,0)');
  actx.fillStyle = ag;
  actx.fillRect(0, 0, 256, 256);
  actx.strokeStyle = 'rgba(255,255,255,0.85)';
  actx.lineWidth = 3;
  actx.beginPath();
  actx.arc(128, 128, 92, 0, Math.PI * 2);
  actx.stroke();
  const auraTex = new THREE.CanvasTexture(auraCanvas);

  return { bodyGeo, faceGeo, tableShadowTex, auraTex };
}

/**
 * Asset preloader & card texture cache.
 * Preloads all local WebP cat portraits & cutouts BEFORE animation starts.
 */
export class CardAssetPool {
  constructor(cats, cardBackTex, holoTex) {
    this.cats = cats;
    this.cardBackTex = cardBackTex;
    this.holoTex = holoTex;
    this.sharedGeo = createSharedCardGeometries();

    this.photos = new Map();     // catId -> HTMLImageElement
    this.cutouts = new Map();    // catId -> HTMLImageElement
    this.textureCache = new Map(); // catId -> { frontTex, maskTex, popoutData }
    this.failedAssets = [];

    // Per-rarity metallic rim materials
    this.edgeMaterials = {
      R: new THREE.MeshStandardMaterial({ color: 0xb9cce6, metalness: 0.86, roughness: 0.28 }),
      SR: new THREE.MeshStandardMaterial({ color: 0xb69aff, metalness: 0.90, roughness: 0.22 }),
      SSR: new THREE.MeshStandardMaterial({ color: 0xe6bf6e, metalness: 0.94, roughness: 0.18 }),
      UR: new THREE.MeshStandardMaterial({ color: 0xf7df9c, metalness: 0.96, roughness: 0.14 }),
    };

    this.backMaterial = new THREE.MeshPhysicalMaterial({
      map: this.cardBackTex,
      metalness: 0.42,
      roughness: 0.34,
      clearcoat: 0.45,
      clearcoatRoughness: 0.22,
      envMapIntensity: 1.0,
    });
  }

  async preloadAll(onProgress = null) {
    const tasks = [];
    for (const cat of this.cats) {
      tasks.push({ type: 'photo', id: cat.id, url: cat.image });
      if (cat.cutout) {
        tasks.push({ type: 'cutout', id: cat.id, url: cat.cutout });
      }
    }
    let done = 0;
    const total = tasks.length;

    const loadImg = (url) =>
      new Promise((resolve) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
      });

    // Load in balanced concurrent batches of 8 for silky startup
    const batchSize = 8;
    for (let i = 0; i < tasks.length; i += batchSize) {
      const slice = tasks.slice(i, i + batchSize);
      const imgs = await Promise.all(slice.map((t) => loadImg(t.url)));
      slice.forEach((t, idx) => {
        const img = imgs[idx];
        if (img) {
          if (t.type === 'photo') this.photos.set(t.id, img);
          else this.cutouts.set(t.id, img);
        } else {
          this.failedAssets.push(t.url);
        }
        done += 1;
        if (onProgress) onProgress(done / total, done, total);
      });
    }
    return { total, failed: this.failedAssets.length };
  }

  getCardTextures(cat) {
    if (this.textureCache.has(cat.id)) {
      return this.textureCache.get(cat.id);
    }
    const photoImg = this.photos.get(cat.id) || null;
    const cutoutImg = this.cutouts.get(cat.id) || null;

    // For UR/SSR cards with transparent cutouts, keep crisp full photograph on the card face
    // so before pop-out it is seamless, and as the cutout lifts forward the background seamlessly stays natural/rift!
    const { frontCanvas, maskCanvas, crop } = renderCardCanvases(cat, photoImg, cutoutImg, {
      omitPortraitSubject: false,
    });

    const frontTex = new THREE.CanvasTexture(frontCanvas);
    frontTex.colorSpace = THREE.SRGBColorSpace;
    frontTex.anisotropy = 8;

    const maskTex = new THREE.CanvasTexture(maskCanvas);
    maskTex.anisotropy = 4;

    let popoutData = null;
    if (cutoutImg && (cat.rarity === 'UR' || cat.rarity === 'SSR')) {
      popoutData = createPopoutCutoutTexture(cat, cutoutImg, crop);
    }

    const entry = { frontTex, maskTex, popoutData };
    this.textureCache.set(cat.id, entry);
    return entry;
  }

  exportCardPng(cat) {
    const photoImg = this.photos.get(cat.id) || null;
    const cutoutImg = this.cutouts.get(cat.id) || null;
    return exportCardToPngDataUrl(cat, photoImg, cutoutImg);
  }
}

/**
 * A single live 3D collectible cat card instance.
 */
export class CollectorCard3D {
  constructor(cat, assetPool) {
    this.cat = cat;
    this.assetPool = assetPool;
    this.rarity = cat.rarity;
    this.isUR = cat.rarity === 'UR';
    this.isSSR = cat.rarity === 'SSR';

    this.group = new THREE.Group();
    this.cardPivot = new THREE.Group(); // Holds card body + popout layers (tilts/flips cleanly)
    this.group.add(this.cardPivot);

    const { bodyGeo, faceGeo, tableShadowTex, auraTex } = assetPool.sharedGeo;
    const { frontTex, maskTex, popoutData } = assetPool.getCardTextures(cat);

    // 1. Extruded physical metallic rim body
    this.bodyMesh = new THREE.Mesh(bodyGeo, assetPool.edgeMaterials[cat.rarity] || assetPool.edgeMaterials.R);
    this.bodyMesh.castShadow = true;
    this.bodyMesh.receiveShadow = true;
    this.bodyMesh.userData.cardRef = this;
    this.cardPivot.add(this.bodyMesh);

    // 2. Front face with custom view-dependent GLSL Holographic Shader
    this.frontMat = createCardFrontHoloMaterial({
      cardMap: frontTex,
      maskMap: maskTex,
      holoTex: assetPool.holoTex,
      rarityLevel: RARITY_TO_LEVEL[cat.rarity] ?? 0,
    });
    this.frontMesh = new THREE.Mesh(faceGeo, this.frontMat);
    this.frontMesh.position.z = CARD_D * 0.5 + 0.011;
    this.frontMesh.userData.cardRef = this;
    this.cardPivot.add(this.frontMesh);

    // 3. Back face (unified midnight-blue golden paw crest)
    this.backMesh = new THREE.Mesh(faceGeo, assetPool.backMaterial);
    this.backMesh.rotation.y = Math.PI;
    this.backMesh.position.z = -(CARD_D * 0.5 + 0.011);
    this.backMesh.userData.cardRef = this;
    this.cardPivot.add(this.backMesh);

    // 4. 2.5D Multi-Layer Pop-Out Cutout Stack (for UR & SSR cats!)
    this.popoutGroup = null;
    this.popoutBodyMat = null;
    this.popoutUpperMat = null;
    this.popoutShadowMat = null;

    if (popoutData) {
      this.popoutGroup = new THREE.Group();
      this.cardPivot.add(this.popoutGroup);

      const pw = CARD_W * popoutData.padRatioX;
      const ph = CARD_H * popoutData.padRatioY;

      // Soft contact shadow directly cast onto card face/borders beneath lifted cat
      this.popoutShadowMat = new THREE.MeshBasicMaterial({
        map: popoutData.shadowTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.popoutShadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), this.popoutShadowMat);
      this.popoutShadowMesh.position.set(0, 0, CARD_D * 0.5 + 0.022);
      this.popoutGroup.add(this.popoutShadowMesh);

      // Main cat body cutout mesh (subdivided for smooth breathing, rigid face zone!)
      this.popoutBodyMat = createPopoutCatMaterial({
        cutoutMap: popoutData.cutoutTex,
        isUpperParallaxLayer: false,
        isUR: this.isUR,
      });
      this.popoutBodyMesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph, 24, 32), this.popoutBodyMat);
      this.popoutBodyMesh.position.set(0, 0, CARD_D * 0.5 + 0.028);
      this.popoutBodyMesh.renderOrder = 4;
      this.popoutBodyMesh.userData.cardRef = this;
      this.popoutGroup.add(this.popoutBodyMesh);

      // Elevated ears / crown / foreground paws stereoscopic parallax layer (UR)
      if (this.isUR) {
        this.popoutUpperMat = createPopoutCatMaterial({
          cutoutMap: popoutData.cutoutTex,
          isUpperParallaxLayer: true,
          isUR: true,
        });
        this.popoutUpperMesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph, 20, 24), this.popoutUpperMat);
        this.popoutUpperMesh.position.set(0, 0, CARD_D * 0.5 + 0.032);
        this.popoutUpperMesh.renderOrder = 5;
        this.popoutGroup.add(this.popoutUpperMesh);
      }

      this.popoutGroup.visible = false;
    }

    // 5. Multi-layer Cosmic Star Rings strictly behind UR/SSR hero card (z = -2.3 -> ZERO card intersection!)
    this.starRingsGroup = null;
    this.starRingMats = [];
    if (this.isUR || this.isSSR) {
      this.starRingsGroup = new THREE.Group();
      this.starRingsGroup.position.set(0, 0.35, -2.35);
      const configs = this.isUR
        ? [
            { size: 12.2, tint: 0xebcb87, tiltX: 0.12, tiltY: -0.14, tiltZ: 0.32 },
            { size: 10.6, tint: 0xb8a8ff, tiltX: -0.14, tiltY: 0.16, tiltZ: -0.38 },
            { size: 14.0, tint: 0xfff1db, tiltX: 0.06, tiltY: 0.10, tiltZ: 0.14 },
          ]
        : [
            { size: 10.4, tint: 0xebcb87, tiltX: 0.10, tiltY: -0.10, tiltZ: 0.20 },
          ];
      for (const cfg of configs) {
        const mat = createStarRingHaloMaterial(cfg.tint);
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(cfg.size, cfg.size), mat);
        mesh.rotation.set(cfg.tiltX, cfg.tiltY, cfg.tiltZ);
        mesh.userData.baseRot = { x: cfg.tiltX, y: cfg.tiltY, z: cfg.tiltZ };
        this.starRingsGroup.add(mesh);
        this.starRingMats.push({ mesh, mat });
      }
      this.starRingsGroup.visible = false;
      this.cardPivot.add(this.starRingsGroup);
    }

    // 6. Rarity landing aura disc + localized golden light beam (for SSR / SR / R fan reveals)
    const auraColor =
      cat.rarity === 'UR' ? 0xffe299 :
      cat.rarity === 'SSR' ? 0xf2c96b :
      cat.rarity === 'SR' ? 0xb595ff : 0x7cb4f8;

    this.auraMat = new THREE.MeshBasicMaterial({
      map: auraTex,
      color: auraColor,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.auraMesh = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 9.6), this.auraMat);
    this.auraMesh.position.set(0, 0, -0.12);
    this.cardPivot.add(this.auraMesh);

    // Optional golden pillar glow for SSR card reveals (restrained, localized!)
    this.beamMat = null;
    if (this.isSSR || this.isUR) {
      this.beamMat = new THREE.MeshBasicMaterial({
        color: this.isUR ? 0xffe6a3 : 0xf0c25d,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      this.beamMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 18.0), this.beamMat);
      this.beamMesh.position.set(0, 1.5, -0.35);
      this.cardPivot.add(this.beamMesh);
    }

    // Soft contact shadow sitting directly behind/under card when hovering above velvet
    this.tableShadowMat = new THREE.MeshBasicMaterial({
      map: tableShadowTex,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.tableShadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W * 1.38, CARD_H * 1.24), this.tableShadowMat);
    this.tableShadowMesh.position.set(0.18, -0.26, -0.22);
    this.cardPivot.add(this.tableShadowMesh);
  }

  /**
   * Update 2.5D pop-out emergence, breathing phase, cosmic rift, edge cracks, and star rings.
   */
  setEffects({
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
    holoIntensity = 1.0,
  } = {}) {
    const pop = clamp(popAmount, 0, 1);

    this.frontMat.uniforms.uTime.value = time;
    this.frontMat.uniforms.uCrackGlow.value = crackGlow;
    this.frontMat.uniforms.uRiftOpen.value = riftOpen;
    this.frontMat.uniforms.uRevealShimmer.value = revealShimmer;
    this.frontMat.uniforms.uHoloIntensity.value = holoIntensity;

    // Update 2.5D pop-out cutout layers (ears/head/paws cleanly cross borders without facial distortion!)
    if (this.popoutGroup) {
      this.popoutGroup.visible = pop > 0.004;
      if (this.popoutGroup.visible) {
        const maxZ = this.isUR ? 0.84 : 0.32;
        const maxScale = this.isUR ? 1.19 : 1.06;
        const liftY = this.isUR ? 0.76 : 0.18; // Lifts lynx ears & head cleanly OVER the top silver-gold portrait & header frame!

        const curZ = lerp(CARD_D * 0.5 + 0.028, CARD_D * 0.5 + maxZ, pop);
        const curScale = lerp(1.0, maxScale, pop);
        const curY = liftY * pop;

        this.popoutBodyMesh.position.set(0, curY, curZ);
        this.popoutBodyMesh.scale.set(curScale, curScale, 1);
        this.popoutBodyMat.uniforms.uPop.value = pop;
        this.popoutBodyMat.uniforms.uBreathTime.value = breathTime;
        this.popoutBodyMat.uniforms.uOpacity.value = clamp(pop * 4.5, 0, 1);

        // Contact shadow cast onto card face & engraved gold top border right underneath lifted cat
        this.popoutShadowMesh.position.set(
          -0.18 * pop,
          curY - 0.22 * pop,
          CARD_D * 0.5 + 0.022
        );
        this.popoutShadowMesh.scale.set(lerp(1.0, curScale * 1.02, pop), lerp(1.0, curScale * 1.02, pop), 1);
        this.popoutShadowMat.opacity = pop * (this.isUR ? 0.66 : 0.42);

        // Layer 4: Elevated ears & foreground paws parallax layer
        if (this.popoutUpperMesh && this.popoutUpperMat) {
          this.popoutUpperMesh.position.set(0, curY + 0.05 * pop, curZ + 0.20 * pop);
          this.popoutUpperMesh.scale.set(curScale * (1 + 0.015 * pop), curScale * (1 + 0.015 * pop), 1);
          this.popoutUpperMat.uniforms.uPop.value = pop;
          this.popoutUpperMat.uniforms.uBreathTime.value = breathTime;
          this.popoutUpperMat.uniforms.uOpacity.value = clamp(pop * 2.5, 0, 1) * 0.92;
        }
      }
    }

    // Cosmic star rings behind UR/SSR hero card
    if (this.starRingsGroup) {
      this.starRingsGroup.visible = starRingsOpacity > 0.005;
      if (this.starRingsGroup.visible) {
        this.starRingMats.forEach(({ mesh, mat }, idx) => {
          mat.uniforms.uOpacity.value = starRingsOpacity * (idx === 2 ? 0.55 : 0.88);
          mat.uniforms.uTime.value = time;
          const dir = idx % 2 === 0 ? 1 : -1;
          const b = mesh.userData.baseRot;
          mesh.rotation.set(
            b.x + Math.sin(time * 0.35 + idx) * 0.06,
            b.y + Math.cos(time * 0.3 + idx) * 0.06,
            b.z + dir * time * (0.28 + idx * 0.1)
          );
          const s = lerp(0.55, 1.0, clamp(starRingsOpacity * 1.25, 0, 1));
          mesh.scale.setScalar(s);
        });
      }
    }

    // Rarity landing aura ring
    this.auraMesh.visible = auraOpacity > 0.005;
    if (this.auraMesh.visible) {
      this.auraMat.opacity = auraOpacity;
      this.auraMesh.scale.setScalar(auraScale);
      this.auraMesh.rotation.z = time * 0.45;
    }

    // Localized golden reveal light beam
    if (this.beamMat) {
      this.beamMesh.visible = beamOpacity > 0.005;
      this.beamMat.opacity = beamOpacity;
    }

    // Table contact shadow
    this.tableShadowMesh.visible = shadowOpacity > 0.005;
    this.tableShadowMat.opacity = shadowOpacity;
  }

  dispose() {
    this.frontMat.dispose();
    if (this.popoutBodyMat) this.popoutBodyMat.dispose();
    if (this.popoutUpperMat) this.popoutUpperMat.dispose();
    if (this.popoutShadowMat) this.popoutShadowMat.dispose();
    this.auraMat.dispose();
    if (this.beamMat) this.beamMat.dispose();
    this.tableShadowMat.dispose();
    for (const { mat } of this.starRingMats) mat.dispose();
  }
}
