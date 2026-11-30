/**
 * True 3D Metallic Foil Booster Pack (7.2 × 12.6 × 0.8 cm, 1.2 cm top & bottom crimped seals)
 * with real jagged right-to-left tearing, exposed white internal foil fibers,
 * dynamically curling & flying top tear strip, internal rarity energy glow,
 * and deterministic gravity-falling aluminum foil flakes.
 */

import * as THREE from 'three';
import { clamp, lerp, smoothstep, easeOutCubic, mulberry32 } from './prng.js';
import { RARITY_META } from './gacha.js';

export const PACK_W = 7.2;
export const PACK_H = 12.6;
export const PACK_THICK = 0.80; // Middle bulge thickness
export const PACK_SEAL_H = 1.2; // Top & bottom crimped seal bands
export const TEAR_Y_BASE = PACK_H * 0.5 - PACK_SEAL_H - 0.14; // ~ +4.96 cm

const SEG_X = 64;
const SEG_Y_BODY = 44;
const SEG_Y_STRIP = 12;

/**
 * Deterministic jagged tear offset along u in [0, 1] (0=left, 1=right).
 */
function jaggedOffset(u) {
  const s1 = Math.sin(u * 47.0 + 0.4) * 0.045;
  const s2 = Math.sin(u * 113.0 + 1.9) * 0.028;
  const s3 = Math.cos(u * 211.0 + 0.7) * 0.016;
  // Taper cleanly near right tear notch
  const notch = smoothstep(0.93, 1.0, u) * -0.10;
  return s1 + s2 + s3 + notch;
}

/**
 * Evaluate natural pillow-pouch Z half-thickness at normalized (u, v) where u in [0,1], v in [0,1] (bottom->top).
 */
function pillowHalfZ(u, v) {
  const y = (v - 0.5) * PACK_H;
  const sealBot = -PACK_H * 0.5 + PACK_SEAL_H;
  const sealTop = PACK_H * 0.5 - PACK_SEAL_H;

  // Flat crimped heat-seals at top and bottom with tiny fluted corrugation
  if (y <= sealBot || y >= sealTop) {
    const flute = Math.sin(u * Math.PI * 64) * 0.012;
    return 0.032 + flute;
  }

  // Smooth inner pouch bulge (natural stuffed-with-6-cards pillow contour)
  const vBody = (y - sealBot) / (sealTop - sealBot); // 0..1
  const envX = Math.pow(Math.sin(clamp(u, 0, 1) * Math.PI), 0.52);
  const envY = Math.pow(Math.sin(clamp(vBody, 0, 1) * Math.PI), 0.40);
  // Subtle rounded edges + gentle organic foil crease displacement
  const crinkle =
    Math.sin(u * 19.0 + vBody * 11.0) * 0.012 +
    Math.cos(u * 31.0 - vBody * 17.0) * 0.008;
  const sideFlat = smoothstep(0.0, 0.055, u) * smoothstep(1.0, 0.945, u);
  return 0.032 + (PACK_THICK * 0.5 - 0.032) * envX * envY * sideFlat + crinkle * envX * envY;
}

/**
 * Build a subdivided double-sided foil pouch mesh (front + back + sealed side rims)
 * between normalized vStart(u) and vEnd(u).
 */
function buildFoilShellGeometry(segX, segY, isStrip, sideSign) {
  const cols = segX + 1;
  const rows = segY + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const basePositions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  for (let iy = 0; iy < rows; iy++) {
    const ty = iy / segY; // 0 = bottom of shell, 1 = top of shell
    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX; // 0 = left (-PACK_W/2), 1 = right (+PACK_W/2)
      const tearY = TEAR_Y_BASE + jaggedOffset(u);
      const yMin = isStrip ? tearY : -PACK_H * 0.5;
      const yMax = isStrip ? PACK_H * 0.5 : tearY;

      let x = (u - 0.5) * PACK_W;
      const y = lerp(yMin, yMax, ty);
      const vGlobal = (y + PACK_H * 0.5) / PACK_H;

      // Carve a crisp right-top V-shaped tear notch right at (x=+PACK_W/2, y=TEAR_Y_BASE)
      const distFromNotchY = Math.abs(y - (TEAR_Y_BASE - 0.04));
      if (u > 0.94 && distFromNotchY < 0.24) {
        const notchDepth = (1 - distFromNotchY / 0.24) * 0.34 * smoothstep(0.94, 1.0, u);
        x -= notchDepth;
      }

      const z = pillowHalfZ(u, vGlobal) * sideSign;
      const idx = iy * cols + ix;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;
      basePositions[idx * 3] = x;
      basePositions[idx * 3 + 1] = y;
      basePositions[idx * 3 + 2] = z;

      // Map UV properly for front (+1) and back (-1)
      uvs[idx * 2] = sideSign > 0 ? u : 1 - u;
      uvs[idx * 2 + 1] = vGlobal;
    }
  }

  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      if (sideSign > 0) {
        indices.push(a, b, d, a, d, c);
      } else {
        indices.push(a, d, b, a, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.userData.basePositions = basePositions;
  geo.userData.cols = cols;
  geo.userData.rows = rows;
  return geo;
}

/**
 * Build jagged exposed white paper-plastic fiber strip sitting directly along the tear edge.
 */
function buildWhiteFiberEdge(segX, sideSign) {
  const cols = segX + 1;
  const positions = new Float32Array(cols * 2 * 3);
  const basePositions = new Float32Array(cols * 2 * 3);
  const indices = [];

  for (let ix = 0; ix < cols; ix++) {
    const u = ix / segX;
    const x = (u - 0.5) * PACK_W;
    const tearY = TEAR_Y_BASE + jaggedOffset(u);
    const vGlobal = (tearY + PACK_H * 0.5) / PACK_H;
    const z = pillowHalfZ(u, vGlobal) * sideSign;
    const fiberH = 0.08 + Math.abs(Math.sin(u * 167.0)) * 0.11;

    // Bottom anchor inside foil
    const i0 = ix * 2;
    positions[i0 * 3] = x;
    positions[i0 * 3 + 1] = tearY - 0.035;
    positions[i0 * 3 + 2] = z + sideSign * 0.008;

    // Jagged white fibrous tip
    const i1 = ix * 2 + 1;
    positions[i1 * 3] = x;
    positions[i1 * 3 + 1] = tearY + fiberH;
    positions[i1 * 3 + 2] = z + sideSign * 0.012;

    for (let k = 0; k < 3; k++) {
      basePositions[i0 * 3 + k] = positions[i0 * 3 + k];
      basePositions[i1 * 3 + k] = positions[i1 * 3 + k];
    }
  }

  for (let ix = 0; ix < segX; ix++) {
    const a = ix * 2;
    const b = a + 2;
    const c = a + 1;
    const d = b + 1;
    indices.push(a, b, d, a, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.userData.basePositions = basePositions;
  geo.userData.cols = cols;
  return geo;
}

export class FoilBoosterPack {
  constructor(packTextures, seed = 2026) {
    this.group = new THREE.Group();
    this.bodyGroup = new THREE.Group();
    this.stripGroup = new THREE.Group();
    this.group.add(this.bodyGroup);
    this.group.add(this.stripGroup);

    // Creamy strawberry pearl + velvety plush sheen physical material!
    this.frontMat = new THREE.MeshPhysicalMaterial({
      map: packTextures.frontMap,
      normalMap: packTextures.normalMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughnessMap: packTextures.roughnessMap,
      metalness: 0.34,
      roughness: 0.36,
      clearcoat: 0.72,
      clearcoatRoughness: 0.24,
      sheen: 0.85,
      sheenColor: new THREE.Color(0xffeaf2),
      sheenRoughness: 0.55,
      envMapIntensity: 0.88,
      side: THREE.FrontSide,
    });

    this.backMat = new THREE.MeshPhysicalMaterial({
      map: packTextures.backMap,
      normalMap: packTextures.normalMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughnessMap: packTextures.roughnessMap,
      metalness: 0.34,
      roughness: 0.36,
      clearcoat: 0.72,
      clearcoatRoughness: 0.24,
      sheen: 0.85,
      sheenColor: new THREE.Color(0xffeaf2),
      sheenRoughness: 0.55,
      envMapIntensity: 0.88,
      side: THREE.FrontSide,
    });

    // Rose-pearl interior liner seen inside the torn pouch mouth
    this.innerLinerMat = new THREE.MeshStandardMaterial({
      color: 0xffeef5,
      metalness: 0.48,
      roughness: 0.32,
      side: THREE.BackSide,
    });

    // Exposed jagged cream-white plush inner tear fiber material
    this.fiberMat = new THREE.MeshStandardMaterial({
      color: 0xfff8fb,
      roughness: 0.92,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });

    // --- BODY (Lower pouch up to jagged tear line) ---
    this.bodyFrontGeo = buildFoilShellGeometry(SEG_X, SEG_Y_BODY, false, 1);
    this.bodyBackGeo = buildFoilShellGeometry(SEG_X, SEG_Y_BODY, false, -1);

    this.bodyFrontMesh = new THREE.Mesh(this.bodyFrontGeo, this.frontMat);
    this.bodyFrontMesh.castShadow = true;
    this.bodyFrontMesh.receiveShadow = true;

    this.bodyBackMesh = new THREE.Mesh(this.bodyBackGeo, this.backMat);
    this.bodyBackMesh.castShadow = true;
    this.bodyBackMesh.receiveShadow = true;

    // Inner metallic foil backing (visible when mouth spreads open!)
    this.bodyInnerFront = new THREE.Mesh(this.bodyFrontGeo, this.innerLinerMat);
    this.bodyInnerBack = new THREE.Mesh(this.bodyBackGeo, this.innerLinerMat);

    // Jagged exposed white fibers along torn body rim
    this.fiberFrontGeo = buildWhiteFiberEdge(SEG_X, 1);
    this.fiberBackGeo = buildWhiteFiberEdge(SEG_X, -1);
    this.fiberFrontMesh = new THREE.Mesh(this.fiberFrontGeo, this.fiberMat);
    this.fiberBackMesh = new THREE.Mesh(this.fiberBackGeo, this.fiberMat);

    this.bodyGroup.add(
      this.bodyFrontMesh,
      this.bodyBackMesh,
      this.bodyInnerFront,
      this.bodyInnerBack,
      this.fiberFrontMesh,
      this.fiberBackMesh
    );

    // --- TOP TEAR STRIP (Peels, curls & flies off to the left) ---
    this.stripFrontGeo = buildFoilShellGeometry(SEG_X, SEG_Y_STRIP, true, 1);
    this.stripBackGeo = buildFoilShellGeometry(SEG_X, SEG_Y_STRIP, true, -1);
    this.stripFrontMesh = new THREE.Mesh(this.stripFrontGeo, this.frontMat);
    this.stripFrontMesh.castShadow = true;
    this.stripBackMesh = new THREE.Mesh(this.stripBackGeo, this.backMat);
    this.stripInnerFront = new THREE.Mesh(this.stripFrontGeo, this.innerLinerMat);
    this.stripInnerBack = new THREE.Mesh(this.stripBackGeo, this.innerLinerMat);

    // White fibrous bottom rim attached to the underside of the peeled strip
    this.stripFiberGeo = buildWhiteFiberEdge(SEG_X, 1);
    this.stripFiberMesh = new THREE.Mesh(this.stripFiberGeo, this.fiberMat);

    this.stripGroup.add(
      this.stripFrontMesh,
      this.stripBackMesh,
      this.stripInnerFront,
      this.stripInnerBack,
      this.stripFiberMesh
    );

    // --- 3D SCULPTED FLUFFY PLUSH CAT EARS (perched on top strip — wobble & fly off when torn!) ---
    this._addPlushCatEarsAndRibbon();

    // --- INTERNAL RARITY ENERGY GLOW (Shines softly out of the opened pouch mouth) ---
    this.innerGlowMat = new THREE.ShaderMaterial({
      uniforms: {
        uColorA: { value: new THREE.Color(0x5da0ff) },
        uColorB: { value: new THREE.Color(0xfff1db) },
        uIntensity: { value: 0 },
        uProgress: { value: 0 },
        uIsUR: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        uniform float uIntensity;
        uniform float uProgress;
        uniform float uIsUR;
        varying vec2 vUv;
        void main() {
          // Only reveal glow on the right portion that has already been torn open
          float tornMask = smoothstep(1.0 - uProgress - 0.04, 1.0 - uProgress + 0.08, vUv.x);
          float vert = exp(-pow((vUv.y - 0.14) * 3.2, 2.0)) * smoothstep(0.0, 0.16, vUv.y);
          float horizEdge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
          vec3 col = mix(uColorA, uColorB, smoothstep(0.0, 0.45, 1.0 - vUv.y));
          if (uIsUR > 0.5) {
            vec3 iri = 0.65 + 0.35 * cos(6.28318 * (vUv.x * 1.6 + vec3(0.05, 0.35, 0.68)));
            col = mix(col, iri, 0.42);
          }
          float alpha = vert * horizEdge * tornMask * uIntensity;
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(col * 1.45, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const glowGeo = new THREE.PlaneGeometry(PACK_W * 0.92, 2.8);
    this.innerGlowPlane = new THREE.Mesh(glowGeo, this.innerGlowMat);
    this.innerGlowPlane.position.set(0, TEAR_Y_BASE + 1.05, 0.02);
    this.bodyGroup.add(this.innerGlowPlane);

    // Subtle interior point light illuminating cards & foil lips (capped to prevent overexposure)
    this.innerPointLight = new THREE.PointLight(0x5da0ff, 0, 12, 1.8);
    this.innerPointLight.position.set(0, TEAR_Y_BASE + 0.3, 0.6);
    this.bodyGroup.add(this.innerPointLight);

    // --- DETERMINISTIC GRAVITY-FALLING ALUMINUM FOIL FLAKES ---
    this.flakeCount = 36;
    this.flakes = [];
    this._flakeData = [];
    this.flakesGroup = new THREE.Group();
    this.group.add(this.flakesGroup);

    const flakeGeo = new THREE.BufferGeometry();
    flakeGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([
          -0.09, -0.05, 0,
           0.10, -0.03, 0,
           0.04,  0.08, 0,
          -0.07,  0.06, 0,
        ]),
        3
      )
    );
    flakeGeo.setIndex([0, 1, 2, 0, 2, 3]);
    flakeGeo.computeVertexNormals();

    this.flakeMatPink = new THREE.MeshStandardMaterial({
      color: 0xffa6cd,
      metalness: 0.45,
      roughness: 0.35,
      side: THREE.DoubleSide,
    });
    this.flakeMatGold = new THREE.MeshStandardMaterial({
      color: 0xf7cfa8,
      metalness: 0.82,
      roughness: 0.22,
      side: THREE.DoubleSide,
    });
    const pomGeo = new THREE.SphereGeometry(0.11, 10, 8);
    this.pomMatCream = new THREE.MeshPhysicalMaterial({
      color: 0xfff5f9,
      roughness: 0.94,
      metalness: 0.0,
      sheen: 1.0,
      sheenColor: new THREE.Color(0xffffff),
      sheenRoughness: 0.72,
    });
    this.pomMatPink = new THREE.MeshPhysicalMaterial({
      color: 0xffc2dc,
      roughness: 0.94,
      metalness: 0.0,
      sheen: 1.0,
      sheenColor: new THREE.Color(0xfff0f6),
      sheenRoughness: 0.72,
    });

    for (let i = 0; i < this.flakeCount; i++) {
      let m;
      if (i % 4 === 0) {
        m = new THREE.Mesh(pomGeo, i % 8 === 0 ? this.pomMatCream : this.pomMatPink);
      } else {
        m = new THREE.Mesh(flakeGeo, i % 3 === 0 ? this.flakeMatGold : this.flakeMatPink);
      }
      m.visible = false;
      this.flakesGroup.add(m);
      this.flakes.push(m);
    }

    this.reseedFlakes(seed);
    this.setRarityColor('R');
    this.setTearState(0, 0, 0);
  }

  _addPlushCatEarsAndRibbon() {
    // Soft plush velvet outer ear (richer strawberry-pink so ears pop cleanly on bright sunlit studio!)
    const plushOuterMat = new THREE.MeshPhysicalMaterial({
      color: 0xff8bb8,
      roughness: 0.90,
      metalness: 0.02,
      sheen: 1.0,
      sheenColor: new THREE.Color(0xfff0f6),
      sheenRoughness: 0.62,
    });
    const plushInnerMat = new THREE.MeshPhysicalMaterial({
      color: 0xffc6df,
      roughness: 0.95,
      metalness: 0.0,
      sheen: 0.9,
      sheenColor: new THREE.Color(0xffffff),
      sheenRoughness: 0.7,
    });
    const fuzzRimMat = new THREE.MeshPhysicalMaterial({
      color: 0xffeef5,
      roughness: 0.96,
      metalness: 0.0,
      sheen: 1.0,
      sheenColor: new THREE.Color(0xffffff),
      sheenRoughness: 0.75,
    });

    const outerEarShape = new THREE.Shape();
    outerEarShape.moveTo(-0.88, 0);
    outerEarShape.quadraticCurveTo(-0.92, 0.92, -0.14, 1.56);
    outerEarShape.quadraticCurveTo(0.0, 1.72, 0.14, 1.56);
    outerEarShape.quadraticCurveTo(0.92, 0.92, 0.88, 0);
    outerEarShape.closePath();

    const earGeo = new THREE.ExtrudeGeometry(outerEarShape, {
      depth: 0.34,
      bevelEnabled: true,
      bevelThickness: 0.22,
      bevelSize: 0.18,
      bevelSegments: 5,
      curveSegments: 14,
    });
    earGeo.center();

    const innerEarShape = new THREE.Shape();
    innerEarShape.moveTo(-0.54, -0.10);
    innerEarShape.quadraticCurveTo(-0.52, 0.56, 0.0, 0.98);
    innerEarShape.quadraticCurveTo(0.52, 0.56, 0.54, -0.10);
    innerEarShape.closePath();
    const innerGeo = new THREE.ExtrudeGeometry(innerEarShape, {
      depth: 0.08,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.06,
      bevelSegments: 3,
      curveSegments: 12,
    });
    innerGeo.center();

    const puffGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.catEars = [];

    for (const side of [-1, 1]) {
      const ear = new THREE.Group();
      const outerMesh = new THREE.Mesh(earGeo, plushOuterMat);
      outerMesh.castShadow = true;
      ear.add(outerMesh);

      const innerMesh = new THREE.Mesh(innerGeo, plushInnerMat);
      innerMesh.position.set(0, -0.06, 0.24);
      ear.add(innerMesh);

      // Fluffy cream-white plush puffs tucked along base of ear for authentic tactile毛茸茸 silhouette!
      const puffPts = [
        [-0.58, -0.58, 0.16, 1.05],
        [-0.24, -0.66, 0.22, 1.18],
        [0.14, -0.66, 0.22, 1.15],
        [0.52, -0.58, 0.16, 1.02],
        [-0.78, -0.22, 0.10, 0.78],
        [0.78, -0.22, 0.10, 0.78],
        [0.0, 0.86, 0.08, 0.64],
      ];
      for (const [px, py, pz, ps] of puffPts) {
        const puff = new THREE.Mesh(puffGeo, fuzzRimMat);
        puff.position.set(px, py, pz);
        puff.scale.setScalar(ps);
        ear.add(puff);
      }

      ear.position.set(side * 2.38, PACK_H * 0.5 + 0.42, 0.02);
      ear.rotation.z = -side * 0.28;
      ear.rotation.y = side * 0.08;
      this.stripGroup.add(ear);
      this.catEars.push(ear);
    }

    // --- 3D SATIN RIBBON BOW + FLUFFY PEARL POM-POM KNOT ON FRONT OF POUCH ---
    const ribbonMat = new THREE.MeshPhysicalMaterial({
      color: 0xf4609d,
      roughness: 0.32,
      metalness: 0.16,
      clearcoat: 0.55,
      sheen: 0.9,
      sheenColor: new THREE.Color(0xffc8e0),
      sheenRoughness: 0.4,
    });
    const bowGroup = new THREE.Group();
    const loopGeo = new THREE.TorusGeometry(0.46, 0.16, 12, 24);
    for (const side of [-1, 1]) {
      const loop = new THREE.Mesh(loopGeo, ribbonMat);
      loop.scale.set(1.25, 0.78, 0.52);
      loop.position.set(side * 0.56, 0.04, 0);
      loop.rotation.z = side * 0.22;
      loop.rotation.y = -side * 0.26;
      bowGroup.add(loop);

      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.92, 0.06), ribbonMat);
      tail.position.set(side * 0.28, -0.52, -0.04);
      tail.rotation.z = side * 0.32;
      bowGroup.add(tail);
    }
    const knotPom = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12), fuzzRimMat);
    knotPom.position.set(0, 0.02, 0.12);
    bowGroup.add(knotPom);

    // Subtle fluffy micro-pom ring around bow knot
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const mini = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), fuzzRimMat);
      mini.position.set(Math.cos(a) * 0.18, Math.sin(a) * 0.18 + 0.02, 0.14);
      bowGroup.add(mini);
    }

    bowGroup.scale.setScalar(0.80);
    bowGroup.position.set(0, TEAR_Y_BASE - 0.12, PACK_THICK * 0.5 + 0.08);
    this.bodyGroup.add(bowGroup);
    this.bowGroup = bowGroup;
  }

  reseedFlakes(seed) {
    const rng = mulberry32(seed ^ 0x5f3759df);
    this._flakeData = [];
    for (let i = 0; i < this.flakeCount; i++) {
      const spawnP = (i + rng() * 0.6) / this.flakeCount; // Progress [0..1] when torn past
      const u = 1.0 - spawnP;
      this._flakeData.push({
        spawnP,
        x0: (u - 0.5) * PACK_W + (rng() - 0.5) * 0.25,
        y0: TEAR_Y_BASE + jaggedOffset(u) + (rng() - 0.5) * 0.14,
        z0: (rng() - 0.5) * 0.35 + 0.15,
        vx: (rng() - 0.62) * 1.5,
        vy: 0.4 + rng() * 1.15,
        vz: 0.35 + rng() * 0.9,
        gravity: 3.6 + rng() * 2.2,
        rotSpeedX: (rng() - 0.5) * 10,
        rotSpeedY: (rng() - 0.5) * 12,
        rotSpeedZ: (rng() - 0.5) * 8,
        scale: 0.55 + rng() * 0.95,
        flutterFreq: 3.5 + rng() * 4.0,
        flutterAmp: 0.18 + rng() * 0.28,
      });
    }
  }

  setRarityColor(rarity) {
    const meta = RARITY_META[rarity] || RARITY_META.R;
    const isUR = rarity === 'UR';
    const colA = new THREE.Color(meta.glowColor);
    const colB = new THREE.Color(isUR ? 0xfff3d1 : rarity === 'SSR' ? 0xffe4a0 : rarity === 'SR' ? 0xd9c7ff : 0xb8dcff);
    this.innerGlowMat.uniforms.uColorA.value.copy(colA);
    this.innerGlowMat.uniforms.uColorB.value.copy(colB);
    this.innerGlowMat.uniforms.uIsUR.value = isUR ? 1.0 : 0.0;
    this.innerPointLight.color.copy(colA);
  }

  /**
   * Deterministically update the foil pack tear geometry, curling strip, white fibers,
   * pouch mouth opening, internal glow, and falling aluminum flakes.
   *
   * @param {number} tearP       0..1 horizontal tear progress (right -> left)
   * @param {number} detachP     0..1 post-tear strip fly-off progress
   * @param {number} tearElapsed Seconds since tear started (drives analytic gravity flakes)
   */
  setTearState(tearP, detachP = 0, tearElapsed = 0) {
    const p = clamp(tearP, 0, 1);
    const d = clamp(detachP, 0, 1);
    const splitU = 1.0 - p; // 1 = right edge, 0 = left edge
    const splitX = (splitU - 0.5) * PACK_W;

    // 1. Part open the body pouch lips along the already-torn segment
    this._deformBody(this.bodyFrontGeo, splitU, p, 1);
    this._deformBody(this.bodyBackGeo, splitU, p, -1);

    // 2. Expose white paper-plastic tear fibers cleanly only along the torn length
    this._deformFibers(this.fiberFrontGeo, splitU, p, 1, false);
    this._deformFibers(this.fiberBackGeo, splitU, p, -1, false);
    this.fiberFrontMesh.visible = p > 0.01;
    this.fiberBackMesh.visible = p > 0.01;

    // 3. Dynamically peel, curl, and twist the top tear strip (NEVER opacity fade!)
    this._deformStrip(this.stripFrontGeo, splitX, p, d, 1);
    this._deformStrip(this.stripBackGeo, splitX, p, d, -1);
    this._deformFibers(this.stripFiberGeo, splitU, p, 1, true, splitX, d);
    this.stripFiberMesh.visible = p > 0.02 && d < 0.96;

    // Follow right-to-left peel curl on the 3D plush cat ears perched atop the strip
    if (this.catEars && this.catEars.length === 2) {
      const [leftEar, rightEar] = this.catEars;
      const rightPeel = smoothstep(0.08, 0.55, p);
      const leftPeel = smoothstep(0.55, 0.98, p);
      rightEar.position.set(2.38 - rightPeel * 1.15, PACK_H * 0.5 + 0.42 + rightPeel * 0.95, 0.02 + rightPeel * 0.85);
      rightEar.rotation.set(rightPeel * 0.65, 0.08 - rightPeel * 0.4, -0.28 + rightPeel * 0.55);
      leftEar.position.set(-2.38 - leftPeel * 0.35, PACK_H * 0.5 + 0.42 + leftPeel * 0.55, 0.02 + leftPeel * 0.55);
      leftEar.rotation.set(leftPeel * 0.45, -0.08 - leftPeel * 0.25, 0.28 + leftPeel * 0.35);
    }
    if (this.bowGroup) {
      // Subtle cute tilt on the bow as pouch lips open
      const openTilt = smoothstep(0.35, 0.85, p);
      this.bowGroup.position.z = PACK_THICK * 0.5 + 0.08 + openTilt * 0.26;
      this.bowGroup.rotation.x = openTilt * 0.22;
    }

    // Fly the curled strip leftward, flipping & tumbling out of frame once detached
    if (d > 0) {
      const ed = easeOutCubic(d);
      this.stripGroup.position.set(
        -ed * 11.5,
        ed * 4.2 - d * d * 2.8,
        ed * 3.8
      );
      this.stripGroup.rotation.set(
        ed * 1.65,
        -ed * 2.4,
        ed * 1.9
      );
      this.stripGroup.visible = d < 0.98;
    } else {
      this.stripGroup.position.set(0, 0, 0);
      this.stripGroup.rotation.set(0, 0, 0);
      this.stripGroup.visible = true;
    }

    // 4. Internal rarity energy glow spilling from torn seam
    const glowStrength = smoothstep(0.05, 0.45, p) * (1.0 - smoothstep(0.55, 1.0, d) * 0.25);
    this.innerGlowMat.uniforms.uProgress.value = p;
    this.innerGlowMat.uniforms.uIntensity.value = glowStrength * 0.85;
    this.innerGlowPlane.visible = glowStrength > 0.005;
    this.innerPointLight.intensity = glowStrength * 5.2;

    // 5. Analytic gravity-falling aluminum foil flakes (100% deterministic for window.seek)
    for (let i = 0; i < this.flakeCount; i++) {
      const f = this._flakeData[i];
      const m = this.flakes[i];
      const spawnTime = f.spawnP * 0.95; // Flakes shed along the 0..0.95s tear duration
      const age = tearElapsed - spawnTime;
      if (p < f.spawnP || age <= 0 || age > 2.4) {
        m.visible = false;
        continue;
      }
      m.visible = true;
      const flutter = Math.sin(age * f.flutterFreq + i) * f.flutterAmp;
      m.position.set(
        f.x0 + f.vx * age + flutter,
        f.y0 + f.vy * age - 0.5 * f.gravity * age * age,
        f.z0 + f.vz * age
      );
      m.rotation.set(
        age * f.rotSpeedX + i,
        age * f.rotSpeedY,
        age * f.rotSpeedZ
      );
      const fadeOut = 1.0 - smoothstep(1.65, 2.35, age);
      m.scale.setScalar(f.scale * fadeOut);
    }
  }

  _deformBody(geo, splitU, p, sideSign) {
    const pos = geo.attributes.position.array;
    const base = geo.userData.basePositions;
    const cols = geo.userData.cols;
    const rows = geo.userData.rows;

    for (let iy = 0; iy < rows; iy++) {
      const ty = iy / (rows - 1); // 0=bottom, 1=tear edge
      const lipFactor = smoothstep(0.70, 1.0, ty);
      for (let ix = 0; ix < cols; ix++) {
        const u = ix / (cols - 1);
        const idx = (iy * cols + ix) * 3;
        const bx = base[idx];
        const by = base[idx + 1];
        const bz = base[idx + 2];

        const torn = smoothstep(splitU - 0.06, splitU + 0.08, u) * smoothstep(0.0, 0.12, p);
        // Gentle mouth opening & slight outward foil curl at the torn lip
        const openZ = torn * lipFactor * 0.44 * sideSign;
        const lipDrop = torn * lipFactor * lipFactor * 0.08;

        pos[idx] = bx;
        pos[idx + 1] = by - lipDrop;
        pos[idx + 2] = bz + openZ;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  }

  _deformStrip(geo, splitX, p, detachP, sideSign) {
    const pos = geo.attributes.position.array;
    const base = geo.userData.basePositions;
    const cols = geo.userData.cols;
    const rows = geo.userData.rows;

    // Effective hinge x slides right->left; continues tightening roll during detach
    const extraCurl = detachP * 1.4;

    for (let iy = 0; iy < rows; iy++) {
      const ty = iy / (rows - 1);
      for (let ix = 0; ix < cols; ix++) {
        const idx = (iy * cols + ix) * 3;
        const bx = base[idx];
        const by = base[idx + 1];
        const bz = base[idx + 2];

        if (bx <= splitX && p < 0.999) {
          pos[idx] = bx;
          pos[idx + 1] = by;
          pos[idx + 2] = bz;
        } else {
          // Real cylindrical mylar curling peel starting from the live tear tip!
          const dist = Math.max(0, bx - splitX) + extraCurl;
          const curlRadius = 0.72;
          const theta = Math.min(dist / curlRadius, Math.PI * 1.85);
          const remaining = Math.max(0, dist - theta * curlRadius);

          // Roll back & slightly up/forward toward camera with organic upward twist
          const cx = splitX + Math.sin(theta) * curlRadius - remaining * 0.25;
          const liftY = (1 - Math.cos(theta)) * 0.62 + dist * 0.22 + ty * Math.sin(theta * 0.5) * 0.18;
          const curlZ = (1 - Math.cos(theta)) * curlRadius * 0.95 + Math.sin(theta) * bz * 1.2 + sideSign * 0.025;

          pos[idx] = cx;
          pos[idx + 1] = by + liftY;
          pos[idx + 2] = bz + curlZ;
        }
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  }

  _deformFibers(geo, splitU, p, sideSign, onStrip, splitX = 0, detachP = 0) {
    const pos = geo.attributes.position.array;
    const base = geo.userData.basePositions;
    const cols = geo.userData.cols;

    for (let ix = 0; ix < cols; ix++) {
      const u = ix / (cols - 1);
      const torn = smoothstep(splitU - 0.02, splitU + 0.03, u) * smoothstep(0.0, 0.08, p);
      for (let k = 0; k < 2; k++) {
        const idx = (ix * 2 + k) * 3;
        const bx = base[idx];
        const by = base[idx + 1];
        const bz = base[idx + 2];
        if (!onStrip) {
          // Hide untorn fibers cleanly inside pouch wall; reveal along torn lip
          const show = k === 1 ? torn : 1.0;
          const y0 = base[(ix * 2) * 3 + 1];
          pos[idx] = bx;
          pos[idx + 1] = lerp(y0, by, show) - torn * 0.08;
          pos[idx + 2] = bz + torn * 0.44 * sideSign;
        } else {
          // Follow curled bottom edge of the torn strip
          const dist = Math.max(0, bx - splitX) + detachP * 1.4;
          const curlRadius = 0.72;
          const theta = Math.min(dist / curlRadius, Math.PI * 1.85);
          const remaining = Math.max(0, dist - theta * curlRadius);
          const cx = bx <= splitX && p < 0.999 ? bx : splitX + Math.sin(theta) * curlRadius - remaining * 0.25;
          const liftY = bx <= splitX && p < 0.999 ? 0 : (1 - Math.cos(theta)) * 0.62 + dist * 0.22;
          const curlZ = bx <= splitX && p < 0.999 ? 0 : (1 - Math.cos(theta)) * curlRadius * 0.95;
          const y0 = base[(ix * 2) * 3 + 1];
          pos[idx] = cx;
          pos[idx + 1] = lerp(y0, by - 0.14, k === 1 ? torn : 1.0) + liftY;
          pos[idx + 2] = bz + curlZ;
        }
      }
    }
    geo.attributes.position.needsUpdate = true;
  }
}
