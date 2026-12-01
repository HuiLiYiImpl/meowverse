/**
 * True 3D Short-Pile Plush Booster Pack (7.2 × 12.6 × 0.82 cm)
 * with Multi-Layer 3D Shell Fur Shader, Deeply Recessed Pink Satin-Stitched Cat Paw Embroidery,
 * Real Jagged Right-to-Left Tearing, Soft Plush Inner Batting Fibers,
 * Curling & Flying Fuzzy Tear Strip, Internal Rarity Glow, and Fluffy Flake Shedding.
 */

import * as THREE from 'three';
import { clamp, lerp, smoothstep, easeOutCubic, mulberry32 } from './prng.js';
import { RARITY_META } from './gacha.js';

export const PACK_W = 7.2;
export const PACK_H = 12.6;
export const PACK_THICK = 1.66; // Chunky, plump 3D stuffed-card plush volume!
export const PACK_SEAL_H = 1.15; // Soft cushioned plush top & bottom stitched hems
export const TEAR_Y_BASE = PACK_H * 0.5 - PACK_SEAL_H - 0.14; // ~ +5.01 cm

const SEG_X = 44;
const SEG_Y_BODY = 28;
const SEG_Y_STRIP = 8;
const WORLEY_PERIOD = 16.0;

/**
 * Deterministic jagged tear offset along u in [0, 1] (0=left, 1=right).
 */
function jaggedOffset(u) {
  const s1 = Math.sin(u * 47.0 + 0.4) * 0.045;
  const s2 = Math.sin(u * 113.0 + 1.9) * 0.028;
  const s3 = Math.cos(u * 211.0 + 0.7) * 0.016;
  const notch = smoothstep(0.93, 1.0, u) * -0.10;
  return s1 + s2 + s3 + notch;
}

/**
 * Plump 3D Stuffed-Card Plush Contour:
 * - Cushioned rounded plush hems (NO paper-thin plastic foil edges!)
 * - Distinct softly-beveled rectangular hard-card plateau (6.3×8.8 ratio) pushing visibly
 *   outward inside the plush pouch, surrounded by realistic pinched cushion margins & corner folds!
 */
function pillowHalfZ(u, v) {
  const y = (v - 0.5) * PACK_H;
  const sealBot = -PACK_H * 0.5 + PACK_SEAL_H;
  const sealTop = PACK_H * 0.5 - PACK_SEAL_H;

  // Softly cushioned rounded plush top & bottom hems (tapers smoothly at extreme tip)
  const edgeRoundX = Math.pow(Math.sin(clamp(u, 0, 1) * Math.PI), 0.28);
  if (y <= sealBot || y >= sealTop) {
    const tipDist = y <= sealBot ? (y + PACK_H * 0.5) / PACK_SEAL_H : (PACK_H * 0.5 - y) / PACK_SEAL_H;
    const tipRound = Math.pow(clamp(tipDist, 0, 1), 0.45);
    const quiltPleat = Math.sin(u * Math.PI * 28) * 0.018;
    return (0.24 * tipRound + quiltPleat) * edgeRoundX + 0.04;
  }

  const vBody = (y - sealBot) / (sealTop - sealBot); // 0..1 inside main stuffed pouch

  // 1. Soft overall plump plush pillow swell
  const envX = Math.pow(Math.sin(clamp(u, 0, 1) * Math.PI), 0.36);
  const envY = Math.pow(Math.sin(clamp(vBody, 0, 1) * Math.PI), 0.32);
  const softPillow = 0.20 + (PACK_THICK * 0.30) * envX * envY;

  // 2. Unmistakable rigid collectible card plateau stuffed tightly inside the plush bag!
  const cardX = smoothstep(0.065, 0.165, u) * smoothstep(0.935, 0.835, u);
  const cardY = smoothstep(0.060, 0.155, vBody) * smoothstep(0.940, 0.845, vBody);
  const cardPlateau = cardX * cardY;
  // Subtle taut fabric pinch trough right around the outer border of the inner card
  const borderRim = smoothstep(0.02, 0.08, u) * smoothstep(0.98, 0.92, u) * (1 - cardPlateau);
  const cornerFold = Math.sin((u - 0.5) * 26.0 + Math.sin(vBody * 14.0)) * borderRim * 0.032;

  return (softPillow + cardPlateau * (PACK_THICK * 0.25) - borderRim * 0.045 + cornerFold) * Math.pow(Math.sin(clamp(u, 0, 1) * Math.PI), 0.18);
}

/**
 * Build subdivided plush pouch shell geometry (front +1 or back -1) with subtle serrated cut rim.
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
    const ty = iy / segY;
    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX;
      const tearY = TEAR_Y_BASE + jaggedOffset(u);
      const yMin = isStrip ? tearY : -PACK_H * 0.5;
      const yMax = isStrip ? PACK_H * 0.5 : tearY;

      let x = (u - 0.5) * PACK_W;
      let y = lerp(yMin, yMax, ty);

      // Softly rounded plush blind-bag corners (NO harsh sharp plastic corners or jagged teeth!)
      const cornerU = Math.min(u, 1 - u);
      const vRaw = clamp((y + PACK_H * 0.5) / PACK_H, 0, 1);
      const cornerV = Math.min(vRaw, 1 - vRaw);
      if (cornerU < 0.075 && cornerV < 0.045) {
        const cu = 1 - cornerU / 0.075;
        const cv = 1 - cornerV / 0.045;
        const pull = cu * cv * 0.32;
        x *= 1 - pull * 0.14;
        y *= 1 - pull * 0.07;
      }

      const vGlobal = clamp((y + PACK_H * 0.5) / PACK_H, 0, 1);

      // Crisp right-top V-shaped tear notch at (x=+PACK_W/2, y=TEAR_Y_BASE)
      const distFromNotchY = Math.abs(y - (TEAR_Y_BASE - 0.04));
      if (u > 0.92 && distFromNotchY < 0.28) {
        const notchDepth = (1 - distFromNotchY / 0.28) * 0.34 * smoothstep(0.92, 1.0, u);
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
  geo.userData.baseNormals = new Float32Array(geo.attributes.normal.array);
  geo.userData.cols = cols;
  geo.userData.rows = rows;
  geo.userData.deformStartRow = isStrip ? 0 : Math.max(0, Math.floor(0.68 * (rows - 1)));
  return geo;
}

/**
 * Zero-allocation grid-neighbor vertex normal recomputation strictly for deformed rows [startRow..endRow].
 * Replaces full-mesh `geo.computeVertexNormals()` during live 6-pack tearing (>15x CPU speedup!).
 */
function recomputeGridNormals(geo, startRow, endRow, sideSign) {
  const pos = geo.attributes.position.array;
  const norm = geo.attributes.normal.array;
  const cols = geo.userData.cols;
  const rows = geo.userData.rows;
  const r0 = Math.max(0, startRow);
  const r1 = Math.min(rows - 1, endRow);
  const s = sideSign > 0 ? 1 : -1;

  for (let iy = r0; iy <= r1; iy++) {
    const ym = iy > 0 ? iy - 1 : 0;
    const yp = iy < rows - 1 ? iy + 1 : rows - 1;
    const rowOff = iy * cols;
    const rowM = ym * cols;
    const rowP = yp * cols;
    for (let ix = 0; ix < cols; ix++) {
      const xm = ix > 0 ? ix - 1 : 0;
      const xp = ix < cols - 1 ? ix + 1 : cols - 1;

      const iL = (rowOff + xm) * 3;
      const iR = (rowOff + xp) * 3;
      const iD = (rowM + ix) * 3;
      const iU = (rowP + ix) * 3;

      const txX = pos[iR] - pos[iL];
      const txY = pos[iR + 1] - pos[iL + 1];
      const txZ = pos[iR + 2] - pos[iL + 2];

      const tyX = pos[iU] - pos[iD];
      const tyY = pos[iU + 1] - pos[iD + 1];
      const tyZ = pos[iU + 2] - pos[iD + 2];

      const nx = (txY * tyZ - txZ * tyY) * s;
      const ny = (txZ * tyX - txX * tyZ) * s;
      const nz = (txX * tyY - txY * tyX) * s;
      const len = Math.hypot(nx, ny, nz);

      const idx = (rowOff + ix) * 3;
      if (len > 1e-6) {
        const inv = 1 / len;
        norm[idx] = nx * inv;
        norm[idx + 1] = ny * inv;
        norm[idx + 2] = nz * inv;
      } else {
        norm[idx] = 0;
        norm[idx + 1] = 0;
        norm[idx + 2] = s;
      }
    }
  }
  geo.attributes.normal.needsUpdate = true;
}

/**
 * Build jagged exposed soft white plush cotton-batting fibers along the torn lip.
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
    const fiberH = 0.09 + Math.abs(Math.sin(u * 167.0)) * 0.12;

    const i0 = ix * 2;
    positions[i0 * 3] = x;
    positions[i0 * 3 + 1] = tearY - 0.035;
    positions[i0 * 3 + 2] = z + sideSign * 0.010;

    const i1 = ix * 2 + 1;
    positions[i1 * 3] = x;
    positions[i1 * 3 + 1] = tearY + fiberH;
    positions[i1 * 3 + 2] = z + sideSign * 0.014;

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

/**
 * Base plush fabric + physically recessed pink satin-stitch cat paw embroidery shader (Shell 0).
 * Physically indents vertices inward at the cat paw hollow + adds anisotropic satin thread sheen!
 */
function createPlushBaseMaterial(colorMap, furMaskMap, normalMap, { hasDeboss = true } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      tMap: { value: colorMap },
      tFurMask: { value: furMaskMap },
      tNormal: { value: normalMap },
      uDebossDepth: { value: hasDeboss ? 0.16 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform sampler2D tFurMask;
      uniform float uDebossDepth;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec3 pos = position;
        vec3 safeN = length(normal) > 1e-4 ? normalize(normal) : vec3(0.0, 0.0, 1.0);
        if (uDebossDepth > 0.001) {
          // Real 3D inward depression inside the recessed pink cat paw embroidery pocket!
          float debossH = texture2D(tFurMask, uv).g;
          float indent = 1.0 - smoothstep(0.10, 0.78, debossH);
          pos -= safeN * indent * uDebossDepth;
        }
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vec3 wn = mat3(modelMatrix) * safeN;
        vWorldNormal = length(wn) > 1e-4 ? normalize(wn) : vec3(0.0, 0.0, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tMap;
      uniform sampler2D tFurMask;
      uniform sampler2D tNormal;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 baseCol = max(texture2D(tMap, vUv).rgb, vec3(0.0));
        vec4 mask = texture2D(tFurMask, vUv);
        float furLen = mask.r;
        float debossH = mask.g;
        float embMask = mask.b;

        // Strong sculpted Sherpa wool-curl & satin stitch normal relief!
        vec3 nTex = texture2D(tNormal, vUv).rgb * 2.0 - 1.0;
        vec3 rawN = vWorldNormal + vec3(nTex.x * 0.48, nTex.y * 0.48, 0.0);
        vec3 N = length(rawN) > 1e-4 ? normalize(rawN) : vec3(0.0, 0.0, 1.0);
        vec3 rawV = cameraPosition - vWorldPos;
        vec3 V = length(rawV) > 1e-4 ? normalize(rawV) : vec3(0.0, 0.0, 1.0);

        // Directional studio side-key light (upper-left) -> strong 3D volume shading across thick stuffed card!
        vec3 L1 = normalize(vec3(-0.68, 0.62, 0.74));
        vec3 L2 = normalize(vec3(0.76, -0.18, 0.56));
        float keyDiff = clamp((dot(N, L1) + 0.36) / 1.36, 0.0, 1.0);
        float fillDiff = clamp((dot(N, L2) + 0.35) / 1.35, 0.0, 1.0);

        // Deeper warm rose plush undercoat shadows so the 3D Sherpa curls above pop dramatically!
        float undercoatAO = mix(1.0, 0.72, smoothstep(0.18, 0.85, furLen));
        float cavityAO = mix(0.60, 1.0, smoothstep(0.06, 0.76, debossH));
        vec3 warmKey = vec3(1.04, 0.98, 0.96) * keyDiff * 0.74;
        vec3 coolBounce = vec3(0.92, 0.76, 0.96) * fillDiff * 0.22;
        vec3 col = baseCol * undercoatAO * cavityAO * (0.34 + warmKey + coolBounce);

        // Soft velvet grazing rim light emphasizing 3D rounded sides
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float velvetRim = pow(max(1.0 - ndotv, 1e-4), 2.1);
        col += vec3(1.0, 0.90, 0.95) * velvetRim * 0.24 * (1.0 - embMask * 0.65);

        // Tactile matte-satin embroidery silk thread sheen strictly on the recessed pink cat paw!
        if (embMask > 0.05) {
          vec3 H1 = normalize(L1 + V);
          float threadLine = 0.5 + 0.5 * sin((vUv.x * 200.0 + vUv.y * 320.0) * 3.14159);
          float satinSpec = pow(max(dot(N, H1), 1e-4), 10.0) * (0.45 + 0.55 * threadLine);
          col += vec3(1.0, 0.74, 0.88) * satinSpec * 0.20 * embMask;
        }

        gl_FragColor = vec4(clamp(col, 0.0, 4.0), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.FrontSide,
  });
}

/**
 * Multi-Layer 3D Teddy Sherpa (泰迪羊羔绒) Short-Pile Shell Fur Shader (Shells 1..N).
 * Renders puffy curly Sherpa wool tufts with real 3D height, visible fuzzy silhouette hair spikes
 * sprouting cleanly past the pouch outline, directional side-key volume shading, backlit rim fuzz,
 * and pixel-sharp carving around the deeply recessed pink cat paw embroidery!
 */
function createShortFurShellMaterial(colorMap, furMaskMap, worleyMap, shellIndex, shellCount, furLength = 0.34) {
  const frac = shellIndex / shellCount;
  return new THREE.ShaderMaterial({
    uniforms: {
      tMap: { value: colorMap },
      tFurMask: { value: furMaskMap },
      tWorley: { value: worleyMap },
      uShellFrac: { value: frac },
      uFurLength: { value: furLength },
    },
    vertexShader: /* glsl */ `
      uniform float uShellFrac;
      uniform float uFurLength;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying float vEdgeZone;

      void main() {
        vUv = uv;
        vec3 n = length(normal) > 1e-4 ? normalize(normal) : vec3(0.0, 0.0, 1.0);

        // Strong outward radial puff along left, right, top & bottom contours so fluffy curly
        // Sherpa tufts & fuzzy short hairs unmistakably sprout past the entire pouch silhouette!
        float leftEdge = smoothstep(0.11, 0.0, uv.x);
        float rightEdge = smoothstep(0.89, 1.0, uv.x);
        float botEdge = smoothstep(0.07, 0.0, uv.y);
        float topEdge = smoothstep(0.93, 1.0, uv.y);
        vEdgeZone = clamp(max(max(leftEdge, rightEdge), max(botEdge, topEdge)), 0.0, 1.0);

        vec3 edgeOut = vec3((rightEdge - leftEdge) * 1.15, (topEdge - botEdge) * 0.95, 0.0);
        vec3 rawGrow = n + edgeOut * 1.35;
        vec3 growDir = length(rawGrow) > 1e-4 ? normalize(rawGrow) : n;

        // Curly Sherpa wavy growth sway along the tuft
        float h = uShellFrac * uFurLength;
        vec3 pos = position + growDir * h;
        pos.x += sin(uv.y * 54.0 + uv.x * 32.0 + uShellFrac * 3.1) * 0.022 * uShellFrac;
        pos.y += cos(uv.x * 48.0 - uv.y * 36.0 + uShellFrac * 2.8) * 0.018 * uShellFrac - uShellFrac * uShellFrac * 0.024;

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vec3 wn = mat3(modelMatrix) * growDir;
        vWorldNormal = length(wn) > 1e-4 ? normalize(wn) : vec3(0.0, 0.0, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tMap;
      uniform sampler2D tFurMask;
      uniform sampler2D tWorley;
      uniform float uShellFrac;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying float vEdgeZone;

      void main() {
        vec4 mask = texture2D(tFurMask, vUv);
        float maxH = max(mask.r, vEdgeZone * 0.96);
        // Razor-crisp pixel carve: zero Sherpa fur grows inside the recessed pink cat paw embroidery!
        if (maxH < 0.04 || uShellFrac > maxH) discard;

        // Pre-baked seamless 512×512 Worley LUT (replaces 2×9 GLSL loops per shell with 2 texture taps!)
        vec2 curlSample = texture2D(tWorley, vUv * vec2(38.0 / ${WORLEY_PERIOD.toFixed(1)}, 66.0 / ${WORLEY_PERIOD.toFixed(1)})).rg;
        float curlMinD = curlSample.x * 1.2;
        float curlRand = curlSample.y;
        float curlDome = clamp(1.0 - curlMinD * 1.12, 0.0, 1.0);

        // Decorrelated fine spiky fuzzy short hairs sprouting out of each Sherpa wool curl!
        vec2 hairUv = vUv * vec2(96.0 / ${WORLEY_PERIOD.toFixed(1)}, 168.0 / ${WORLEY_PERIOD.toFixed(1)})
                    + vec2(sin(uShellFrac * 4.5 + curlRand * 6.28318), cos(uShellFrac * 4.0)) * (0.14 / ${WORLEY_PERIOD.toFixed(1)});
        vec2 hairSample = texture2D(tWorley, hairUv).ba;
        float hairMinD = hairSample.x * 1.2;
        float hairRand = hairSample.y;
        float hairHeight = (0.42 + 0.58 * hairRand) * (0.68 + 0.32 * curlDome) * maxH;

        // At lower shells (0.1..0.55) show puffy volumetric Sherpa wool curls; at upper shells (0.55..1.0)
        // taper cleanly into delicate fuzzy curly wool tips & perimeter stray fuzz!
        float radiusCurl = mix(0.84, 0.24, pow(max(uShellFrac, 0.001), 0.78));
        float curlCov = smoothstep(radiusCurl, radiusCurl * 0.30, curlMinD);

        float radiusHair = mix(0.74, 0.14, pow(max(uShellFrac, 0.001), 0.85));
        float hairCov = smoothstep(radiusHair, radiusHair * 0.22, hairMinD) * step(uShellFrac, hairHeight);

        float cov = max(curlCov * smoothstep(0.95, 0.25, uShellFrac) * 0.92, hairCov);
        if (cov < 0.05) discard;

        vec3 baseCol = max(texture2D(tMap, vUv).rgb, vec3(0.0));
        vec3 N = length(vWorldNormal) > 1e-4 ? normalize(vWorldNormal) : vec3(0.0, 0.0, 1.0);
        vec3 rawV = cameraPosition - vWorldPos;
        vec3 V = length(rawV) > 1e-4 ? normalize(rawV) : vec3(0.0, 0.0, 1.0);

        // Directional upper-left studio key light matching base mesh -> rich 3D volume & curl relief!
        vec3 L1 = normalize(vec3(-0.68, 0.62, 0.74));
        vec3 L2 = normalize(vec3(0.76, -0.18, 0.56));
        float keyDiff = clamp((dot(N, L1) + 0.42) / 1.42, 0.0, 1.0);
        float fillDiff = clamp((dot(N, L2) + 0.40) / 1.40, 0.0, 1.0);

        // Deep cozy wool root-to-tip self-shadowing + curly tuft dome contrast + recessed paw rim AO!
        float rootAO = mix(0.58, 1.14, pow(max(uShellFrac, 0.001), 0.72));
        float curlContrast = 0.78 + 0.34 * curlDome;
        float cavityWallAO = mix(0.56, 1.0, smoothstep(0.06, 0.70, mask.r));

        vec3 warmKey = vec3(1.05, 0.98, 0.96) * keyDiff * 0.74;
        vec3 coolBounce = vec3(0.92, 0.78, 0.98) * fillDiff * 0.22;
        vec3 col = baseCol * rootAO * curlContrast * cavityWallAO * (0.34 + warmKey + coolBounce);

        // Unmistakable creamy-white fuzzy backlit Teddy Sherpa halo around silhouette & curled tips!
        float absNdotV = clamp(abs(dot(N, V)), 0.0, 1.0);
        float rimFuzz = pow(max(1.0 - absNdotV, 1e-4), 1.8);
        float tipLift = smoothstep(0.18, 1.0, uShellFrac);
        col += vec3(1.0, 0.95, 0.98) * ((rimFuzz * 0.62 + vEdgeZone * 0.34) * (0.35 + 0.65 * tipLift) + tipLift * 0.08);

        float alpha = clamp(cov * mix(0.98, 0.76, uShellFrac), 0.0, 1.0);
        gl_FragColor = vec4(clamp(col, 0.0, 4.0), alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
}

export class FoilBoosterPack {
  constructor(packTextures, seed = 2026, { sharedAssets = null, enableLight = true, lightParent = null, shellCount = 8 } = {}) {
    this.group = new THREE.Group();
    this.bodyGroup = new THREE.Group();
    this.stripGroup = new THREE.Group();
    this.group.add(this.bodyGroup);
    this.group.add(this.stripGroup);
    this._lightLocalOffset = new THREE.Vector3(0, TEAR_Y_BASE + 0.3, 0.6);
    this._lightWorldTmp = new THREE.Vector3();
    this._lightExternal = Boolean(lightParent);

    this.shellCount = shellCount;

    if (sharedAssets) {
      this._shared = sharedAssets;
    } else {
      const frontBaseMat = createPlushBaseMaterial(
        packTextures.frontMap,
        packTextures.furMaskMap,
        packTextures.normalMap,
        { hasDeboss: true }
      );
      const backBaseMat = createPlushBaseMaterial(
        packTextures.backMap,
        packTextures.backFurMaskMap || packTextures.furMaskMap,
        packTextures.normalMap,
        { hasDeboss: false }
      );
      const frontShellMats = [];
      const backShellMats = [];
      const worleyMap = packTextures.sherpaWorleyMap;
      for (let s = 1; s <= shellCount; s++) {
        frontShellMats.push(
          createShortFurShellMaterial(packTextures.frontMap, packTextures.furMaskMap, worleyMap, s, shellCount, 0.34)
        );
        backShellMats.push(
          createShortFurShellMaterial(
            packTextures.backMap,
            packTextures.backFurMaskMap || packTextures.furMaskMap,
            worleyMap,
            s,
            shellCount,
            0.30
          )
        );
      }

      // Soft grounded drop shadow & tabletop contact shadow grounding each plump 3D plush pack!
      const shC = document.createElement('canvas');
      shC.width = 256;
      shC.height = 256;
      const shCtx = shC.getContext('2d');
      const shG = shCtx.createRadialGradient(128, 128, 16, 128, 128, 124);
      shG.addColorStop(0, 'rgba(130, 36, 86, 0.44)');
      shG.addColorStop(0.52, 'rgba(156, 62, 110, 0.22)');
      shG.addColorStop(1, 'rgba(182, 92, 138, 0)');
      shCtx.fillStyle = shG;
      shCtx.fillRect(0, 0, 256, 256);
      const dropShadowTex = new THREE.CanvasTexture(shC);
      const dropShadowMat = new THREE.MeshBasicMaterial({
        map: dropShadowTex,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        fog: false,
      });
      const dropShadowGeo = new THREE.PlaneGeometry(PACK_W * 1.48, PACK_H * 1.24);
      const floorShadowGeo = new THREE.PlaneGeometry(PACK_W * 1.38, 3.2);

      const innerLinerMat = new THREE.MeshStandardMaterial({
        color: 0xffedf5,
        metalness: 0.25,
        roughness: 0.62,
        fog: false,
        side: THREE.BackSide,
      });

      const fiberMat = new THREE.MeshStandardMaterial({
        color: 0xfff8fb,
        roughness: 0.96,
        metalness: 0.0,
        fog: false,
        side: THREE.DoubleSide,
      });

      const flakeGeo = new THREE.BufferGeometry();
      flakeGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(
          new Float32Array([
            -0.085, -0.045, 0,
             0.095, -0.025, 0,
             0.035,  0.075, 0,
            -0.065,  0.055, 0,
          ]),
          3
        )
      );
      flakeGeo.setIndex([0, 1, 2, 0, 2, 3]);
      flakeGeo.computeVertexNormals();

      const fluffGeo = new THREE.SphereGeometry(0.085, 8, 6);
      const flakeMatGold = new THREE.MeshStandardMaterial({
        color: 0xffd7b0,
        metalness: 0.85,
        roughness: 0.22,
        fog: false,
        side: THREE.DoubleSide,
      });
      const fluffMatPink = new THREE.MeshPhysicalMaterial({
        color: 0xffbad8,
        roughness: 0.96,
        metalness: 0.0,
        sheen: 1.0,
        sheenColor: new THREE.Color(0xffffff),
        sheenRoughness: 0.72,
        fog: false,
      });
      const fluffMatCream = new THREE.MeshPhysicalMaterial({
        color: 0xfff4f8,
        roughness: 0.96,
        metalness: 0.0,
        sheen: 1.0,
        sheenColor: new THREE.Color(0xffffff),
        sheenRoughness: 0.72,
        fog: false,
      });

      this._shared = {
        frontBaseMat,
        backBaseMat,
        frontShellMats,
        backShellMats,
        innerLinerMat,
        fiberMat,
        flakeGeo,
        fluffGeo,
        flakeMatGold,
        fluffMatPink,
        fluffMatCream,
        dropShadowMat,
        dropShadowGeo,
        floorShadowGeo,
      };
    }

    const sh = this._shared;
    this.frontMat = sh.frontBaseMat;
    this.backMat = sh.backBaseMat;

    // Grounded 3D volumetric soft drop shadow slightly behind & lower-right of the plump plush pack!
    this.dropShadowMesh = new THREE.Mesh(sh.dropShadowGeo, sh.dropShadowMat);
    this.dropShadowMesh.position.set(1.02, -0.78, -1.25);
    this.dropShadowMesh.renderOrder = 0;
    this.bodyGroup.add(this.dropShadowMesh);

    // Soft elliptical tabletop contact shadow grounding the pack over the fleece surface
    this.floorShadowMesh = new THREE.Mesh(sh.floorShadowGeo, sh.dropShadowMat);
    this.floorShadowMesh.position.set(0.32, -PACK_H * 0.5 - 0.72, -0.2);
    this.floorShadowMesh.rotation.x = -Math.PI * 0.44;
    this.floorShadowMesh.renderOrder = 0;
    this.bodyGroup.add(this.floorShadowMesh);

    // --- BODY (Lower plush pouch up to jagged tear line) ---
    this.bodyFrontGeo = buildFoilShellGeometry(SEG_X, SEG_Y_BODY, false, 1);
    this.bodyBackGeo = buildFoilShellGeometry(SEG_X, SEG_Y_BODY, false, -1);

    this.bodyFrontMesh = new THREE.Mesh(this.bodyFrontGeo, sh.frontBaseMat);
    this.bodyFrontMesh.castShadow = true;
    this.bodyFrontMesh.receiveShadow = true;

    this.bodyBackMesh = new THREE.Mesh(this.bodyBackGeo, sh.backBaseMat);
    this.bodyBackMesh.castShadow = true;
    this.bodyBackMesh.receiveShadow = true;

    this.bodyInnerFront = new THREE.Mesh(this.bodyFrontGeo, sh.innerLinerMat);
    this.bodyInnerBack = new THREE.Mesh(this.bodyBackGeo, sh.innerLinerMat);

    this.fiberFrontGeo = buildWhiteFiberEdge(SEG_X, 1);
    this.fiberBackGeo = buildWhiteFiberEdge(SEG_X, -1);
    this.fiberFrontMesh = new THREE.Mesh(this.fiberFrontGeo, sh.fiberMat);
    this.fiberBackMesh = new THREE.Mesh(this.fiberBackGeo, sh.fiberMat);

    this.bodyGroup.add(
      this.bodyFrontMesh,
      this.bodyBackMesh,
      this.bodyInnerFront,
      this.bodyInnerBack,
      this.fiberFrontMesh,
      this.fiberBackMesh
    );

    // Add 3D short-pile Shell Fur layers sharing the exact live-deforming body geometries!
    this.frontBodyShells = [];
    this.backBodyShells = [];
    for (let s = 0; s < sh.frontShellMats.length; s++) {
      const fShell = new THREE.Mesh(this.bodyFrontGeo, sh.frontShellMats[s]);
      fShell.renderOrder = s + 1;
      const bShell = new THREE.Mesh(this.bodyBackGeo, sh.backShellMats[s]);
      bShell.renderOrder = s + 1;
      this.frontBodyShells.push(fShell);
      this.backBodyShells.push(bShell);
      this.bodyGroup.add(fShell, bShell);
    }

    // --- TOP TEAR STRIP (Peels, curls & flies off to the left with its own growing short fur!) ---
    this.stripFrontGeo = buildFoilShellGeometry(SEG_X, SEG_Y_STRIP, true, 1);
    this.stripBackGeo = buildFoilShellGeometry(SEG_X, SEG_Y_STRIP, true, -1);
    this.stripFrontMesh = new THREE.Mesh(this.stripFrontGeo, sh.frontBaseMat);
    this.stripFrontMesh.castShadow = true;
    this.stripBackMesh = new THREE.Mesh(this.stripBackGeo, sh.backBaseMat);
    this.stripInnerFront = new THREE.Mesh(this.stripFrontGeo, sh.innerLinerMat);
    this.stripInnerBack = new THREE.Mesh(this.stripBackGeo, sh.innerLinerMat);

    this.stripFiberGeo = buildWhiteFiberEdge(SEG_X, 1);
    this.stripFiberMesh = new THREE.Mesh(this.stripFiberGeo, sh.fiberMat);

    this.stripGroup.add(
      this.stripFrontMesh,
      this.stripBackMesh,
      this.stripInnerFront,
      this.stripInnerBack,
      this.stripFiberMesh
    );

    this.frontStripShells = [];
    this.backStripShells = [];
    for (let s = 0; s < sh.frontShellMats.length; s++) {
      const sfShell = new THREE.Mesh(this.stripFrontGeo, sh.frontShellMats[s]);
      sfShell.renderOrder = s + 1;
      const sbShell = new THREE.Mesh(this.stripBackGeo, sh.backShellMats[s]);
      sbShell.renderOrder = s + 1;
      this.frontStripShells.push(sfShell);
      this.backStripShells.push(sbShell);
      this.stripGroup.add(sfShell, sbShell);
    }
    this._activeShellMask = new Array(sh.frontShellMats.length).fill(true);
    this._activeShellCount = sh.frontShellMats.length;
    this._lastShowBackShells = null;
    this._lastMultiPack = null;

    // --- INTERNAL RARITY VOLUMETRIC SLIT LIGHT BEAMS (Shines dramatically out of the opened plush mouth!) ---
    this.innerGlowMat = new THREE.ShaderMaterial({
      uniforms: {
        uColorA: { value: new THREE.Color(0x5da0ff) },
        uColorB: { value: new THREE.Color(0xfff1db) },
        uIntensity: { value: 0 },
        uProgress: { value: 0 },
        uIsUR: { value: 0 },
        uPrism: { value: 0 },
        uBeamBoost: { value: 0.25 },
        uTime: { value: 0 },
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
        uniform float uPrism;
        uniform float uBeamBoost;
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float tornMask = smoothstep(1.0 - uProgress - 0.04, 1.0 - uProgress + 0.09, vUv.x);
          // Intense glowing core right at the opened tear slit (vUv.y ~ 0.14)
          float dy = (vUv.y - 0.14) * 3.6;
          float mouthCore = exp(-(dy * dy)) * smoothstep(0.0, 0.12, vUv.y);
          float horizEdge = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);

          // Upward-fanning volumetric god-rays projecting from the slit (strongest on SSR / UR / Prism!)
          vec2 rayOrig = vec2(vUv.x - 0.5, max(vUv.y - 0.08, 0.001));
          float rayFan = rayOrig.x / (rayOrig.y * 0.72 + 0.42);
          float rayEnv = smoothstep(0.06, 0.22, vUv.y) * smoothstep(1.0, 0.24, vUv.y) * exp(-abs(rayFan) * 1.35);
          float shaft1 = 0.5 + 0.5 * sin(rayFan * 18.0 + uTime * 2.4);
          float shaft2 = 0.5 + 0.5 * sin(rayFan * 31.0 - uTime * 3.2 + 1.4);
          float rays = rayEnv * (0.36 + 0.44 * pow(shaft1, 2.2) + 0.26 * pow(shaft2, 2.5)) * uBeamBoost;

          vec3 col = mix(uColorA, uColorB, smoothstep(0.0, 0.55, 1.0 - vUv.y));
          if (uIsUR > 0.5 || uPrism > 0.5) {
            vec3 iri = 0.65 + 0.35 * cos(6.28318 * (vUv.x * 1.85 - vUv.y * 0.55 + uTime * 0.42 + vec3(0.05, 0.35, 0.68)));
            col = mix(col, iri, uPrism > 0.5 ? 0.58 : 0.46);
          }

          float energy = (mouthCore * (0.95 + uBeamBoost * 0.32) + rays) * horizEdge * tornMask;
          float alpha = clamp(energy * uIntensity, 0.0, 1.0);
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(clamp(col * (1.42 + uBeamBoost * 0.28), 0.0, 4.2), alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const glowGeo = new THREE.PlaneGeometry(PACK_W * 1.14, 4.4);
    this.innerGlowPlane = new THREE.Mesh(glowGeo, this.innerGlowMat);
    this.innerGlowPlane.position.set(0, TEAR_Y_BASE + 1.68, 0.18);
    this.innerGlowPlane.renderOrder = 14;
    this.bodyGroup.add(this.innerGlowPlane);

    this.innerPointLight = null;
    if (enableLight) {
      this.innerPointLight = new THREE.PointLight(0x5da0ff, 0, 14, 1.8);
      this.innerPointLight.position.copy(this._lightLocalOffset);
      // Mount light directly on scene when lightParent is provided so hiding the pack
      // NEVER changes scene NUM_POINT_LIGHTS and triggers mid-animation shader recompilation!
      (lightParent || this.bodyGroup).add(this.innerPointLight);
    }

    // --- DETERMINISTIC GRAVITY-FALLING SOFT PLUSH FLUFF WISPS & SPARKLES ---
    this.flakeCount = 24;
    this.flakes = [];
    this._flakeData = [];
    this.flakesGroup = new THREE.Group();
    this.group.add(this.flakesGroup);

    for (let i = 0; i < this.flakeCount; i++) {
      let m;
      if (i % 3 === 0) {
        m = new THREE.Mesh(sh.flakeGeo, sh.flakeMatGold);
      } else {
        m = new THREE.Mesh(sh.fluffGeo, i % 2 === 0 ? sh.fluffMatPink : sh.fluffMatCream);
      }
      m.visible = false;
      this.flakesGroup.add(m);
      this.flakes.push(m);
    }

    this._lastTearP = -1;
    this._lastDetachP = -1;
    this.reseedFlakes(seed);
    this.setRarityColor('R');
    this.setTearState(0, 0, 0);
  }

  syncLightPosition() {
    if (!this.innerPointLight || !this._lightExternal) return;
    if (!this.group.visible || this.innerPointLight.intensity <= 0.001) {
      this.innerPointLight.intensity = 0;
      return;
    }
    this.bodyGroup.updateWorldMatrix(true, false);
    this._lightWorldTmp.copy(this._lightLocalOffset).applyMatrix4(this.bodyGroup.matrixWorld);
    this.innerPointLight.position.copy(this._lightWorldTmp);
  }

  getSharedAssets() {
    return this._shared;
  }

  /**
   * Dynamically toggle evenly-spaced Shell Fur layers to match High/Medium/Low quality presets
   * without rebuilding geometry or recompiling shaders!
   */
  setActiveShellCount(targetCount) {
    const total = this.frontBodyShells.length;
    const count = Math.max(1, Math.min(total, Math.round(Number(targetCount) || total)));
    this._activeShellCount = count;
    const mask = new Array(total).fill(false);
    if (count >= total) {
      mask.fill(true);
    } else if (count === 1) {
      mask[total - 1] = true;
    } else {
      for (let i = 0; i < count; i++) {
        const idx = Math.round((i * (total - 1)) / (count - 1));
        mask[idx] = true;
      }
    }
    this._activeShellMask = mask;
    this._lastShowBackShells = null;
    this.updateShellCulling(Boolean(this._lastMultiPack));
  }

  /**
   * Hide back-facing fur shells whenever the pouch faces the camera (cuts 50% of fur overdraw & draw calls!),
   * and apply active quality shell subset cleanly.
   */
  updateShellCulling(isMultiPack = false) {
    // Only show back-facing fur shells when the pack rotates near or past 75° (cos(rotY) < 0.25)
    const showBack = Math.cos(this.group.rotation.y) < 0.25;
    if (showBack === this._lastShowBackShells && isMultiPack === this._lastMultiPack) return;
    this._lastShowBackShells = showBack;
    this._lastMultiPack = isMultiPack;

    const total = this.frontBodyShells.length;
    const mask = this._activeShellMask;
    // In 6-pack mode, thin out strip shells slightly (strip is small & curls away rapidly) while preserving full body look
    const stripStride = isMultiPack && this._activeShellCount > 6 ? 2 : 1;
    for (let s = 0; s < total; s++) {
      const on = Boolean(mask[s]);
      this.frontBodyShells[s].visible = on;
      this.backBodyShells[s].visible = on && showBack;
      const stripOn = on && (stripStride === 1 || s % stripStride === 0 || s === total - 1);
      this.frontStripShells[s].visible = stripOn;
      this.backStripShells[s].visible = stripOn && showBack;
    }
  }

  reseedFlakes(seed) {
    const rng = mulberry32(seed ^ 0x5f3759df);
    this._flakeData = [];
    for (let i = 0; i < this.flakeCount; i++) {
      const spawnP = (i + rng() * 0.6) / this.flakeCount;
      const u = 1.0 - spawnP;
      this._flakeData.push({
        spawnP,
        x0: (u - 0.5) * PACK_W + (rng() - 0.5) * 0.25,
        y0: TEAR_Y_BASE + jaggedOffset(u) + (rng() - 0.5) * 0.14,
        z0: (rng() - 0.5) * 0.35 + 0.15,
        vx: (rng() - 0.62) * 1.5,
        vy: 0.45 + rng() * 1.15,
        vz: 0.35 + rng() * 0.85,
        gravity: 2.8 + rng() * 1.8,
        rotSpeedX: (rng() - 0.5) * 10,
        rotSpeedY: (rng() - 0.5) * 12,
        rotSpeedZ: (rng() - 0.5) * 8,
        scale: 0.55 + rng() * 0.85,
        flutterFreq: 3.5 + rng() * 4.0,
        flutterAmp: 0.20 + rng() * 0.28,
      });
    }
  }

  setRarityColor(rarity, { isPrism = false } = {}) {
    const meta = RARITY_META[rarity] || RARITY_META.R;
    const isUR = rarity === 'UR';
    const colA = new THREE.Color(isPrism && !isUR ? 0x86e8ff : meta.glowColor);
    const colB = new THREE.Color(
      isUR ? 0xfff3d1 :
      isPrism ? 0xe5c7ff :
      rarity === 'SSR' ? 0xffe4a0 :
      rarity === 'SR' ? 0xd9c7ff : 0xb8dcff
    );
    const beamBoost =
      isUR || isPrism ? 1.25 :
      rarity === 'SSR' ? 0.85 :
      rarity === 'SR' ? 0.42 : 0.14;
    this.innerGlowMat.uniforms.uColorA.value.copy(colA);
    this.innerGlowMat.uniforms.uColorB.value.copy(colB);
    this.innerGlowMat.uniforms.uIsUR.value = isUR ? 1.0 : 0.0;
    this.innerGlowMat.uniforms.uPrism.value = isPrism ? 1.0 : 0.0;
    this.innerGlowMat.uniforms.uBeamBoost.value = beamBoost;
    if (this.innerPointLight) this.innerPointLight.color.copy(colA);
  }

  setTearState(tearP, detachP = 0, tearElapsed = 0) {
    const p = clamp(tearP, 0, 1);
    const d = clamp(detachP, 0, 1);
    const pDirty = Math.abs(p - this._lastTearP) > 1e-4;
    const dDirty = Math.abs(d - this._lastDetachP) > 1e-4;
    if (pDirty || dDirty) {
      this._lastTearP = p;
      this._lastDetachP = d;

      const splitU = 1.0 - p;
      const splitX = (splitU - 0.5) * PACK_W;

      // Body & body-fibers ONLY depend on tearP (skip completely when strip is flying off with p=1!)
      if (pDirty) {
        this._deformBody(this.bodyFrontGeo, splitU, p, 1);
        this._deformBody(this.bodyBackGeo, splitU, p, -1);

        this._deformFibers(this.fiberFrontGeo, splitU, p, 1, false);
        this._deformFibers(this.fiberBackGeo, splitU, p, -1, false);
        this.fiberFrontMesh.visible = p > 0.01;
        this.fiberBackMesh.visible = p > 0.01;
        if (this.floorShadowMesh) this.floorShadowMesh.visible = p < 0.08;
      }

      // Skip strip deformation once detached strip has flown off-screen (d >= 0.98)
      if (d < 0.98) {
        this._deformStrip(this.stripFrontGeo, splitX, p, d, 1);
        this._deformStrip(this.stripBackGeo, splitX, p, d, -1);
        this._deformFibers(this.stripFiberGeo, splitU, p, 1, true, splitX, d);
      }
      this.stripFiberMesh.visible = p > 0.02 && d < 0.96;
    }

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

    const glowStrength = smoothstep(0.05, 0.45, p) * (1.0 - smoothstep(0.55, 1.0, d) * 0.25);
    this.innerGlowMat.uniforms.uProgress.value = p;
    this.innerGlowMat.uniforms.uIntensity.value = glowStrength * 0.96;
    this.innerGlowMat.uniforms.uTime.value = tearElapsed;
    this.innerGlowPlane.visible = glowStrength > 0.005;
    if (this.innerPointLight) {
      this.innerPointLight.intensity = this.group.visible ? glowStrength * 5.2 : 0;
    }

    for (let i = 0; i < this.flakeCount; i++) {
      const f = this._flakeData[i];
      const m = this.flakes[i];
      const spawnTime = f.spawnP * 0.95;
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
    const startRow = geo.userData.deformStartRow || 0;

    // Fast restore when reset back to untorn idle (p === 0)
    if (p <= 1e-4) {
      const startOff = startRow * cols * 3;
      const endOff = rows * cols * 3;
      pos.set(base.subarray(startOff, endOff), startOff);
      geo.attributes.position.needsUpdate = true;
      const norm = geo.attributes.normal.array;
      const baseN = geo.userData.baseNormals;
      const nStart = Math.max(0, startRow - 1) * cols * 3;
      norm.set(baseN.subarray(nStart, endOff), nStart);
      geo.attributes.normal.needsUpdate = true;
      return;
    }

    const pEnv = smoothstep(0.0, 0.12, p);
    const invCols = 1 / (cols - 1);
    const invRows = 1 / (rows - 1);
    const u0 = splitU - 0.06;
    const u1 = splitU + 0.08;

    // Only deform top ~30% rows where lipFactor > 0 (bottom 70% never moves!)
    for (let iy = startRow; iy < rows; iy++) {
      const ty = iy * invRows;
      const lipFactor = smoothstep(0.70, 1.0, ty);
      const lipZScale = lipFactor * 0.64 * sideSign;
      const lipYScale = lipFactor * lipFactor * 0.08;
      const rowBase = iy * cols;

      for (let ix = 0; ix < cols; ix++) {
        const u = ix * invCols;
        const idx = (rowBase + ix) * 3;
        const torn = smoothstep(u0, u1, u) * pEnv;

        pos[idx] = base[idx];
        pos[idx + 1] = base[idx + 1] - torn * lipYScale;
        pos[idx + 2] = base[idx + 2] + torn * lipZScale;
      }
    }
    geo.attributes.position.needsUpdate = true;
    recomputeGridNormals(geo, Math.max(0, startRow - 1), rows - 1, sideSign);
  }

  _deformStrip(geo, splitX, p, detachP, sideSign) {
    const pos = geo.attributes.position.array;
    const base = geo.userData.basePositions;
    const cols = geo.userData.cols;
    const rows = geo.userData.rows;

    if (p <= 1e-4 && detachP <= 1e-4) {
      pos.set(base);
      geo.attributes.position.needsUpdate = true;
      geo.attributes.normal.array.set(geo.userData.baseNormals);
      geo.attributes.normal.needsUpdate = true;
      return;
    }

    const extraCurl = detachP * 1.4;
    const curlRadius = 0.72;
    const invCurlRadius = 1 / curlRadius;
    const maxTheta = Math.PI * 1.85;
    const invRows = 1 / (rows - 1);
    const sideOff = sideSign * 0.025;

    for (let iy = 0; iy < rows; iy++) {
      const ty = iy * invRows;
      const rowBase = iy * cols;
      for (let ix = 0; ix < cols; ix++) {
        const idx = (rowBase + ix) * 3;
        const bx = base[idx];
        const by = base[idx + 1];
        const bz = base[idx + 2];

        if (bx <= splitX && p < 0.999) {
          pos[idx] = bx;
          pos[idx + 1] = by;
          pos[idx + 2] = bz;
        } else {
          const dist = (bx > splitX ? bx - splitX : 0) + extraCurl;
          const rawTheta = dist * invCurlRadius;
          const theta = rawTheta < maxTheta ? rawTheta : maxTheta;
          const remaining = dist > theta * curlRadius ? dist - theta * curlRadius : 0;
          const sinT = Math.sin(theta);
          const oneMinusCosT = 1 - Math.cos(theta);

          pos[idx] = splitX + sinT * curlRadius - remaining * 0.25;
          pos[idx + 1] = by + oneMinusCosT * 0.62 + dist * 0.22 + ty * Math.sin(theta * 0.5) * 0.18;
          pos[idx + 2] = bz + oneMinusCosT * curlRadius * 0.95 + sinT * bz * 1.2 + sideOff;
        }
      }
    }
    geo.attributes.position.needsUpdate = true;
    recomputeGridNormals(geo, 0, rows - 1, sideSign);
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
          const show = k === 1 ? torn : 1.0;
          const y0 = base[(ix * 2) * 3 + 1];
          pos[idx] = bx;
          pos[idx + 1] = lerp(y0, by, show) - torn * 0.08;
          pos[idx + 2] = bz + torn * 0.44 * sideSign;
        } else {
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
