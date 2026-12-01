/**
 * CardMaterialFactory — Adapted directly from PrismDeck Forge (MIT, commit 82dbce68).
 *
 * Implements:
 * - A+B dual-layer sunken background with bleed overscan + mirrored Gaussian ambient backing
 *   (prevents empty gaps at extreme parallax angles!).
 * - All 8 PrismDeck Forge physical/optical finishes (pearl, silver, original, gold, matte, gloss, brushed, holo).
 * - View-local parallax (`uView`) & sweeping holographic diffraction grating (NEVER flat rainbow!).
 * - Alpha-channel morphological silhouette contour rim glow (Layer 5) without cheap sticker white edges.
 * - Floating 3D holographic effect layer shader (`effectsFragment`, Layer 3).
 * - Crisp non-occluded typography shader (`textFragment`, Layer 8) & metallic edge/back shaders.
 */

import * as THREE from 'three';

// For PrismDeck Forge card.glb (top has glTF uv.y=0, bottom has uv.y=1) -> invert Y so vUv.y=1 is TOP, 0 is BOTTOM!
const PRISM_GLB_VERTEX_GLSL = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = vec2(uv.x, 1.0 - uv.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// For Three.js PlaneGeometry floating layers (top already has uv.y=1, bottom has uv.y=0) -> matches vUv.y=1 TOP, 0 BOTTOM!
const PRISM_PLANE_VERTEX_GLSL = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Reused core shader math from PrismDeck Forge app.js (MIT)
const PRISM_COMMON_GLSL = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform float uTime, uFoil, uScale, uDepth, uBgDepth, uFinish, uDiff, uFxDepth, uHasFx, uFxGlow;
uniform float uCrackGlow, uRevealShimmer, uRarityTier, uCraftType, uFullArtMode, uRippleAge;
uniform vec2 uSubjOffset, uRippleCenter;
uniform vec3 uView, uEdgeTint;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float inside(vec2 p) { return step(0.0, p.x) * step(0.0, p.y) * step(p.x, 1.0) * step(p.y, 1.0); }

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// Dreamy Strawberry-Macaron Cotton-Candy Liquid-Prism Palette
// (strawberry pink -> champagne rose-gold -> pastel sky-mint -> taro lavender -> sakura rose)
vec3 auroraPrism(float t) {
  vec3 c1 = vec3(1.00, 0.44, 0.74); // sweet strawberry pink
  vec3 c2 = vec3(1.00, 0.84, 0.56); // champagne rose-gold
  vec3 c3 = vec3(0.42, 0.92, 1.00); // pastel ice-mint sky
  vec3 c4 = vec3(0.76, 0.54, 1.00); // taro lavender
  vec3 c5 = vec3(1.00, 0.62, 0.86); // cherry blossom candy
  float x = fract(t) * 5.0;
  if (x < 1.0) return mix(c1, c2, smoothstep(0.0, 1.0, x));
  if (x < 2.0) return mix(c2, c3, smoothstep(0.0, 1.0, x - 1.0));
  if (x < 3.0) return mix(c3, c4, smoothstep(0.0, 1.0, x - 2.0));
  if (x < 4.0) return mix(c4, c5, smoothstep(0.0, 1.0, x - 3.0));
  return mix(c5, c1, smoothstep(0.0, 1.0, x - 4.0));
}

vec2 parallax(vec2 uv, float depth) {
  return uv + uView.xy / max(abs(uView.z), 0.42) * depth * uDiff * 0.095;
}

vec3 spectrum(float phase) {
  vec3 c = 0.64 + 0.28 * cos(6.28318 * (phase + vec3(0.0, 0.33, 0.67)));
  return mix(c, vec3(0.96, 0.85, 0.60), 0.22);
}

// uFinish: 0 pearl, 1 silver, 2 original, 3 gold, 4 matte, 5 gloss, 6 brushed, 7 holo
float strength() {
  if (abs(uFinish - 2.0) < 0.05) return 0.0;
  if (abs(uFinish - 4.0) < 0.05) return uFoil * 0.35;
  if (abs(uFinish - 5.0) < 0.05) return uFoil * 1.28;
  if (abs(uFinish - 6.0) < 0.05) return uFoil * 1.12;
  if (abs(uFinish - 7.0) < 0.05) return uFoil * 1.42;
  return uFoil;
}

vec3 film(vec2 uv) {
  float phase = uv.x * 0.85 + uv.y * 0.55 + uView.x * 1.55 - uView.y * 0.92;
  if (abs(uFinish - 3.0) < 0.05) {
    // 烫金 (gold foil)
    float hi = 0.5 + 0.5 * sin(phase * 6.28318);
    float glint = 0.5 + 0.5 * cos((phase + 0.25) * 6.28318);
    return mix(vec3(0.74, 0.52, 0.22), vec3(1.0, 0.91, 0.62), hi * 0.7 + glint * 0.3);
  }
  if (abs(uFinish - 4.0) < 0.05) {
    // 磨砂 (matte paper)
    return vec3(0.95, 0.94, 0.91);
  }
  if (abs(uFinish - 5.0) < 0.05) {
    // 清漆 (gloss clearcoat)
    return mix(vec3(1.0), spectrum(phase * 0.5), 0.18);
  }
  if (abs(uFinish - 6.0) < 0.05) {
    // 拉丝 (brushed metal)
    float hair = 0.5 + 0.5 * sin(uv.y * 360.0 + uView.x * 10.0);
    return mix(vec3(0.82, 0.88, 0.94), vec3(1.0, 0.98, 0.95), hair * 0.4);
  }
  if (abs(uFinish - 7.0) < 0.05) {
    // 全息光栅 (diffraction holo grating)
    float gratingPhase = phase * 2.35 + sin(uv.x * 22.0 + uView.x * 3.4) * 0.26;
    return spectrum(gratingPhase);
  }
  vec3 color = spectrum(phase);
  // 0 pearl (iridescent), 1 silver (desaturated metallic silver foil)
  return mix(color, vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), step(0.5, uFinish));
}

float sweep(vec2 uv) {
  float arg = (uv.x * 0.72 + uv.y * 0.45 + uView.x * 1.25 + uView.y * 0.62) * 6.28318;
  float s0 = max(0.5 + 0.5 * sin(arg), 1e-4);
  if (abs(uFinish - 5.0) < 0.05) return pow(s0, 26.0);
  if (abs(uFinish - 4.0) < 0.05) return pow(s0, 3.5);
  if (abs(uFinish - 6.0) < 0.05) {
    float baseSweep = pow(max(0.5 + 0.5 * sin((uv.x * 0.3 + uv.y * 0.9 + uView.x * 1.4) * 6.28318), 1e-4), 8.0);
    return baseSweep * (0.65 + 0.35 * (0.5 + 0.5 * sin(uv.y * 480.0)));
  }
  if (abs(uFinish - 7.0) < 0.05) {
    float b1 = pow(s0, 8.0);
    float b2 = pow(max(0.5 + 0.5 * sin(arg + 1.88), 1e-4), 14.0);
    return b1 + b2 * 0.65;
  }
  return pow(s0, 10.0);
}

// --- SPECIAL CRAFT VARIANT SHADER KERNELS (100% NaN-safe across ANGLE / UnrealBloomPass!) ---
// Vivid full-spectrum rainbow diffraction palette for Holo Laser & Diamond Prism cards
vec3 rainbowLaser(float t) {
  return 0.54 + 0.46 * cos(6.28318 * (t + vec3(0.00, 0.33, 0.67)));
}

// Craft 1 (星碎闪卡): Multi-scale twinkling 4-point starlight foil sparkles
float starGlintLayer(vec2 uv, vec2 grid, float seedOff, float speed) {
  vec2 gv = uv * grid;
  vec2 id = floor(gv);
  vec2 f = fract(gv) - 0.5;
  vec2 rnd = hash22(id + seedOff);
  float present = step(0.46, rnd.x);
  vec2 center = (rnd - 0.5) * 0.58;
  vec2 d = f - center;
  // Crisp 4-point diamond star cross + pinpoint core
  float armX = exp(-abs(d.x) * 6.5) * exp(-abs(d.y) * 26.0);
  float armY = exp(-abs(d.y) * 6.5) * exp(-abs(d.x) * 26.0);
  float core = exp(-dot(d, d) * 85.0);
  float shape = clamp((armX + armY) * 0.78 + core * 1.15, 0.0, 1.4);
  float twinkleArg = rnd.y * 42.0 + uView.x * 16.5 - uView.y * 12.0 + uTime * speed;
  float twinkle = pow(max(0.5 + 0.5 * sin(twinkleArg), 1e-4), 6.0);
  return present * shape * (0.14 + 0.86 * twinkle);
}

// Craft 2 (虹彩镭射卡): Dual-axis diffraction grating + angled sweeping rainbow laser beams
vec3 holoLaserColor(vec2 uv) {
  float tilt = uView.x * 2.15 - uView.y * 1.35 + uTime * 0.24;
  float diag1 = uv.x * 1.15 + uv.y * 0.82;
  float diag2 = uv.x * 0.85 - uv.y * 1.12;
  // Fine physical laser diffraction grooves
  float microGroove = 0.78 + 0.22 * sin((uv.x * 0.68 - uv.y * 0.73) * 290.0 + uView.x * 18.0);
  float beam1 = pow(max(0.5 + 0.5 * sin((diag1 * 2.2 + tilt) * 6.28318), 1e-4), 4.5);
  float beam2 = pow(max(0.5 + 0.5 * sin((diag2 * 1.8 - tilt * 0.82 + 0.4) * 6.28318), 1e-4), 6.0);
  float beam3 = pow(max(0.5 + 0.5 * sin((uv.x * 3.1 + uv.y * 0.45 + tilt * 1.25) * 6.28318), 1e-4), 9.0);
  vec3 specA = rainbowLaser(diag1 * 1.35 + tilt * 0.65);
  vec3 specB = rainbowLaser(diag2 * 1.10 - tilt * 0.55 + 0.36);
  vec3 laserCol = specA * (0.34 + beam1 * 0.95) + specB * (beam2 * 0.75 + beam3 * 0.55);
  return laserCol * microGroove;
}

// Craft 3 (碎钻折光卡): Procedural Voronoi faceted cracked-ice / diamond crystal mosaic
// Returns vec3(facetFlash, facetEdgeFire, facetHueSeed)
vec3 crystalFacetEval(vec2 uv, vec2 scale) {
  vec2 p = uv * scale;
  vec2 n = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  vec2 bestRand = vec2(0.5);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 r = hash22(n + g);
      vec2 pt = g + 0.14 + 0.72 * r;
      vec2 diff = pt - f;
      float dist = dot(diff, diff);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
        bestRand = r;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  float edgeDist = sqrt(max(d2, 1e-5)) - sqrt(max(d1, 1e-5));
  float ridge = 1.0 - smoothstep(0.015, 0.105, edgeDist);
  // Each polygonal crystal shard has its own tilted 3D facet normal!
  vec3 shardN = normalize(vec3((bestRand.x - 0.5) * 1.55, (bestRand.y - 0.5) * 1.55, 0.92));
  vec3 viewDir = normalize(vec3(uView.x * 1.55 + sin(uTime * 0.65) * 0.22, uView.y * 1.55 + cos(uTime * 0.52) * 0.18, 0.86));
  vec3 lightA = normalize(vec3(0.55, 0.65, 0.85));
  vec3 lightB = normalize(vec3(-0.62, -0.32, 0.80));
  float specA = pow(max(dot(shardN, normalize(lightA + viewDir)), 1e-4), 16.0);
  float specB = pow(max(dot(shardN, normalize(lightB + viewDir)), 1e-4), 12.0);
  float flash = clamp(specA * 1.35 + specB * 0.85, 0.0, 1.8);
  float hue = bestRand.x * 0.72 + bestRand.y * 0.48 + dot(shardN.xy, viewDir.xy) * 1.4 + uTime * 0.12;
  return vec3(flash, ridge, hue);
}

// Interactive 3D Inspector "Pet the Cat" expanding holographic water-ripple shimmer (0 cost when uRippleAge < 0)
vec3 petRippleGlow(vec2 uv) {
  if (uRippleAge < 0.0 || uRippleAge > 1.25) return vec3(0.0);
  vec2 delta = (uv - uRippleCenter) * vec2(0.716, 1.0);
  float d = length(delta);
  float r1 = uRippleAge * 0.88;
  float r2 = max(0.0, uRippleAge - 0.14) * 0.74;
  float w1 = exp(-pow((d - r1) * 20.0, 2.0));
  float w2 = uRippleAge > 0.14 ? exp(-pow((d - r2) * 26.0, 2.0)) * 0.72 : 0.0;
  float coreFlash = exp(-d * d * 18.0) * max(0.0, 1.0 - uRippleAge * 3.2);
  float env = smoothstep(0.0, 0.04, uRippleAge) * (1.0 - smoothstep(0.36, 1.22, uRippleAge));
  vec3 tint = mix(auroraPrism(d * 3.4 - uRippleAge * 2.4), vec3(1.0, 0.78, 0.94), 0.28);
  return tint * ((w1 + w2) * 0.76 * env + coreFlash * 0.48);
}
`;

// Layer 1 (Blurred Ambient Backing) + Layer 2 (Sunken Background Art) + Layer 6 (Metallic Frame) + Holo Finish
const FRONT_FRAGMENT_GLSL = PRISM_COMMON_GLSL + /* glsl */ `
uniform sampler2D tBackground, tBackgroundBlur, tFrame, tForgedMetal;
uniform float uRiftOpen;

void main() {
  vec2 uv = vUv;

  // PrismDeck Forge A+B Dual-Layer Sunken Background Depth Model:
  // Transparent cutout cards preserve deep sunken parallax; opaque JPG full-art cards stay
  // cleanly anchored flush inside the portrait window (zero awkward floating/swimming photo edges!).
  float effBgDepth = mix(uBgDepth, 0.0, uFullArtMode);
  float bgBleed = clamp(abs(effBgDepth) * uDiff * 0.075, 0.03, 0.09) * (1.0 - uFullArtMode);
  vec2 buA = (parallax(uv, effBgDepth) - 0.5) * (1.0 / (1.0 + bgBleed * 2.0)) + 0.5;
  vec2 buB = parallax(uv, effBgDepth * 0.70);

  vec2 mirBuB = abs(fract(buB * 0.5 + 0.25) * 2.0 - 1.0);
  vec3 colB = texture2D(tBackgroundBlur, mirBuB).rgb;

  float edgeDist = min(min(buA.x, 1.0 - buA.x), min(buA.y, 1.0 - buA.y));
  float insideA = smoothstep(-0.015, 0.015, edgeDist);
  vec3 colA = texture2D(tBackground, clamp(buA, 0.001, 0.999)).rgb;

  vec3 col = mix(colB * 0.88, colA, insideA);

  // Subtle UR pastel rose-gold & lavender star rings woven into deep background when UR rift opens
  if (uRarityTier >= 3.5 && uRiftOpen > 0.01) {
    vec2 pUv = (buA - vec2(0.5, 0.56)) * vec2(1.12, 1.48);
    float r = length(pUv);
    float ring1 = smoothstep(0.014, 0.0, abs(length(pUv * vec2(1.0, 2.2)) - 0.56));
    float ring2 = smoothstep(0.011, 0.0, abs(length(pUv * vec2(1.85, 1.0)) - 0.48));
    float ring3 = smoothstep(0.010, 0.0, abs(r - 0.36));
    vec3 riftGlow = vec3(1.00, 0.68, 0.84) * (ring1 * 0.42 + ring2 * 0.32) + vec3(0.86, 0.74, 1.0) * ring3 * 0.28;
    float riftStrength = uFullArtMode > 0.5 ? 0.44 : 0.82;
    col = mix(col, col * mix(0.90, 0.96, uFullArtMode) + riftGlow, uRiftOpen * riftStrength);
  }

  // Finish tinting & tactile surface micro-texture (restrained in Full-Art photo mode so natural photo tones pop!)
  if (abs(uFinish - 3.0) < 0.05) col = col * mix(vec3(1.02, 0.96, 0.82), vec3(1.01, 0.99, 0.94), uFullArtMode) + vec3(0.035, 0.012, 0.0) * (1.0 - uFullArtMode * 0.65);
  if (abs(uFinish - 4.0) < 0.05) {
    vec2 pCell = floor(uv * vec2(520.0, 740.0));
    col += (hash(pCell) - 0.5) * 0.028;
  }

  // Pre-baked hammered metal micro-relief normal + scrolling tileable FBM flow (ZERO real-time noise loops!)
  vec4 fmSample = texture2D(tForgedMetal, buA * vec2(1.0, 1.4));
  vec2 fmNxy = (fmSample.rg * 2.0 - 1.0) * 1.15;
  vec3 frontN = normalize(vec3(fmNxy, sqrt(max(1.0 - dot(fmNxy, fmNxy), 0.12))));
  vec3 frontV = normalize(vec3(uView.x, uView.y, max(abs(uView.z), 0.32)));
  vec3 frontL = normalize(vec3(0.45 + sin(uTime * 0.55) * 0.35, 0.65, 0.82));
  vec3 frontH = normalize(frontL + frontV);
  float bumpSpec = pow(max(dot(frontN, frontH), 1e-4), 22.0);
  float bumpDiff = clamp(dot(frontN, frontL) * 0.5 + 0.5, 0.0, 1.0);

  // Subtle flowing iridescent color stream refracted by uneven metal normal (kept restrained so cat photo pops!)
  float flowWave = texture2D(tForgedMetal, buA * vec2(0.95, 1.35) + vec2(uTime * 0.036, -uTime * 0.026)).b;
  float flowPhase = buA.x * 0.7 + buA.y * 0.55 + flowWave * 0.95 + uTime * 0.11
                  + dot(frontN.xy, vec2(1.4, 1.1)) + uView.x * 0.95 - uView.y * 0.55;
  vec3 liquidFlow = auroraPrism(flowPhase);
  float streamMask = pow(max(0.5 + 0.5 * sin((buA.x * 1.4 - buA.y * 0.9 + flowWave * 1.8 + uTime * 0.18 + uView.x * 0.7) * 6.28318), 1e-4), 3.0);

  // Dynamic angle-dependent holographic sheen & pinpoint micro-flakes on background
  vec3 foil = film(uv);
  float amount = strength();
  float band = sweep(uv);
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float boost = abs(uFinish - 3.0) < 0.05 ? 1.55
              : abs(uFinish - 7.0) < 0.05 ? 1.40
              : abs(uFinish - 5.0) < 0.05 ? 1.35
              : abs(uFinish - 4.0) < 0.05 ? 0.45 : 1.0;

  // Apply gentle hammered-metal micro-shading + liquid flowing color on background (never washes out bright photos)
  float bgMetalStrength = clamp(0.22 + amount * 0.34 + uRarityTier * 0.06, 0.18, 0.72) * mix(1.0, 0.48, uFullArtMode);
  col *= mix(1.0, 0.88 + bumpDiff * 0.24, bgMetalStrength * 0.55);
  col *= 1.0 - amount * mix(0.16, 0.06, uFullArtMode) * (1.0 - foil) * (0.2 + band * 0.8);
  col += foil * amount * band * boost * (0.055 + 0.095 * (1.0 - lum)) * mix(1.0, 0.72, uFullArtMode);
  col += liquidFlow * (streamMask * 0.11 + bumpSpec * 0.18) * bgMetalStrength * (0.45 + 0.55 * (1.0 - lum));

  // Fine pinpoint diamond micro-sparkles (high frequency 420x600 -> zero blocky pixels!)
  vec2 cell = floor(uv * vec2(420.0, 600.0));
  float flake = step(0.994, hash(cell)) * pow(max(0.5 + 0.5 * sin(hash(cell + 8.0) * 30.0 + uView.x * 18.0 + uTime * 0.8), 1e-4), 10.0);
  col += mix(foil, liquidFlow, 0.45) * flake * (amount * 0.16 + 0.06);

  // --- SPECIAL CRAFT FRONT LAYER (1: 星碎闪卡 | 2: 虹彩镭射 | 3: 碎钻折光) ---
  vec3 craftOverlayBg = vec3(0.0);
  vec3 craftEdgeBoost = vec3(0.0);
  if (uCraftType > 0.5 && uCraftType < 1.5) {
    // 1. 星碎闪卡 (Starlight Foil): multi-scale 4-point twinkling stars + warm champagne-sakura sweep
    float starsCoarse = starGlintLayer(buA, vec2(17.0, 24.0), 11.3, 2.6);
    float starsFine   = starGlintLayer(uv,  vec2(38.0, 54.0), 47.9, 3.8);
    float starsDust   = starGlintLayer(uv,  vec2(72.0, 102.0), 91.7, 5.0);
    float ribbon = pow(max(0.5 + 0.5 * sin((uv.x * 0.95 + uv.y * 0.65 + uView.x * 1.65 - uView.y * 0.95 + uTime * 0.28) * 6.28318), 1e-4), 6.0);
    vec3 starTint = mix(vec3(1.00, 0.92, 0.68), vec3(1.00, 0.72, 0.90), 0.5 + 0.5 * sin(uv.y * 5.0 + uView.x * 4.0));
    craftOverlayBg = starTint * (starsCoarse * 0.58 + starsFine * 0.44 + starsDust * 0.28)
                   + mix(vec3(1.0, 0.94, 0.78), auroraPrism(uv.x + uv.y + uView.x), 0.45) * ribbon * 0.24;
    craftEdgeBoost = mix(vec3(1.0, 0.88, 0.56), vec3(1.0, 0.70, 0.88), 0.45) * (0.42 + ribbon * 0.48 + starsFine * 0.35);
  } else if (uCraftType >= 1.5 && uCraftType < 2.5) {
    // 2. 虹彩镭射卡 (Rainbow Holo Laser): vivid angle-shifting diffraction laser bands
    vec3 laser = holoLaserColor(uv);
    float laserGlint = starGlintLayer(uv, vec2(44.0, 62.0), 63.1, 3.2);
    craftOverlayBg = laser * (0.36 + 0.28 * (1.0 - lum)) + rainbowLaser(uv.x * 1.8 - uv.y + uView.x) * laserGlint * 0.38;
    craftEdgeBoost = laser * 0.78;
  } else if (uCraftType >= 2.5) {
    // 3. 碎钻折光卡 (Cracked-Ice Diamond Prism): Voronoi faceted crystal shards + prismatic fire!
    vec3 fLarge = crystalFacetEval(buA, vec2(10.5, 14.8));
    vec3 fSmall = crystalFacetEval(uv,  vec2(22.0, 31.0));
    vec3 prismFireA = rainbowLaser(fLarge.z);
    vec3 prismFireB = rainbowLaser(fSmall.z + 0.32);
    vec3 whiteSpark = vec3(0.96, 0.98, 1.0);
    // Individual diamond shards flare cleanly + bright dispersive crystal ridges
    craftOverlayBg = mix(prismFireA, whiteSpark, 0.46) * fLarge.x * 0.44
                   + mix(prismFireB, whiteSpark, 0.58) * fSmall.x * 0.30
                   + mix(prismFireA, whiteSpark, 0.38) * (fLarge.y * 0.26 + fSmall.y * 0.16) * (0.45 + 0.55 * fLarge.x);
    craftEdgeBoost = mix(prismFireA, whiteSpark, 0.48) * (0.48 + fLarge.x * 0.52 + fLarge.y * 0.35);
  }
  // Keep Full-Art JPEG photo faces clear while preserving rich craft sparkle on edges/bezel!
  col += craftOverlayBg * mix(1.0, 0.54, uFullArtMode);

  // Composite Layer 6: Creamy Pastel Metallic Frame + Frosted Strawberry-Milk Plaque
  // Keep frosted milk-glass header & bottom plaque cleanly readable; apply metallic bump shimmer strictly to bezel!
  vec4 frame = texture2D(tFrame, uv);
  float inBottomPlaque = step(0.06, uv.x) * step(uv.x, 0.94) * step(0.04, uv.y) * step(uv.y, 0.22);
  float inTopPlaque = step(0.06, uv.x) * step(uv.x, 0.94) * step(0.905, uv.y) * step(uv.y, 0.962);
  float bezelMask = clamp(1.0 - max(inBottomPlaque, inTopPlaque), 0.0, 1.0);
  vec3 frameCol = frame.rgb * mix(1.0, 0.94 + bumpDiff * 0.14, bezelMask)
                + mix(foil, liquidFlow, 0.55) * (band * amount * 0.24 + bumpSpec * 0.28) * bezelMask
                + craftOverlayBg * (bezelMask * 0.72 + (1.0 - bezelMask) * 0.08);
  col = mix(col, frameCol, frame.a);

  // Balanced holographic outer edge shimmer (elevated cleanly for special craft cards across all rarities!)
  float edge = 1.0 - smoothstep(0.014, 0.056, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
  float baseEdgeGlint = uRarityTier >= 3.5 ? 0.46 : uRarityTier >= 2.5 ? 0.34 : uRarityTier >= 1.5 ? 0.22 : 0.13;
  float edgeGlint = uCraftType > 0.5 ? max(baseEdgeGlint, 0.38 + uCraftType * 0.07) : baseEdgeGlint;
  vec3 edgeShimmer = uCraftType > 0.5 ? mix(mix(foil, liquidFlow, 0.52), craftEdgeBoost, 0.65) : mix(foil, liquidFlow, 0.52);
  col = mix(col, edgeShimmer * 0.78 + 0.20, edge * clamp(amount * 0.85 + (uCraftType > 0.5 ? 0.42 : 0.18), 0.0, 1.0) * edgeGlint);

  // Flip reveal sweep glint (NaN-safe squared Gaussian!)
  if (uRevealShimmer > 0.001) {
    float diag = uv.x * 0.8 + uv.y * 0.55;
    float sweepPos = mix(-0.3, 1.55, uRevealShimmer);
    float dSweep = (diag - sweepPos) * 8.0;
    float sBand = exp(-(dSweep * dSweep));
    col += mix(vec3(1.0, 0.93, 0.75), foil, 0.5) * sBand * (0.26 + 0.10 * uRarityTier);
  }

  // UR/SSR anticipation edge energy cracks
  if (uCrackGlow > 0.005) {
    vec2 edgeD = min(uv, 1.0 - uv);
    float borderBand = smoothstep(0.14, 0.0, min(edgeD.x, edgeD.y));
    float vein = abs(sin((uv.y * 28.0 + uv.x * 9.0) * 3.14159));
    float crack = smoothstep(0.91, 0.995, 1.0 - vein * 0.65) * borderBand;
    float rimPulse = smoothstep(0.045, 0.0, min(edgeD.x, edgeD.y));
    col += mix(vec3(0.96, 0.82, 0.50), foil, 0.55) * (crack * 1.1 + rimPulse * 0.85) * uCrackGlow;
  }

  // Interactive holographic touch ripple in 3D Inspector
  col += petRippleGlow(uv);

  gl_FragColor = vec4(pow(clamp(col, 1e-5, 1.0), vec3(2.2)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Layer 4 + Layer 5 + Layer 7 (Coherent Elevated Cat Subject with Alpha Contour Glow & Lower-Plaque Masking -> ZERO Double-Ghosting!)
// Unified UV convention: vUv.y = 1.0 is TOP of card, vUv.y = 0.0 is BOTTOM of card.
const SUBJECT_VERTEX_GLSL = /* glsl */ `
uniform float uPop;
uniform float uBreathTime;
varying vec2 vUv;

void main() {
  vUv = uv;
  vec3 pos = position;

  // Rigid head/face zone (vUv.y ~ 0.54..0.82 near top) -> ZERO facial stretching!
  // Gentle chest breathing ONLY in lower torso (vUv.y in 0.24..0.52)
  float chestZone = smoothstep(0.54, 0.34, vUv.y) * smoothstep(0.14, 0.28, vUv.y);
  float breath = sin(uBreathTime * 2.05) * 0.5 + 0.5;
  pos.z += chestZone * breath * 0.045 * uPop;
  pos.x *= 1.0 + chestZone * (breath - 0.5) * 0.009 * uPop;

  // Subtle rigid forward peek & gentle vertical float
  pos.z += sin(uBreathTime * 1.15) * 0.02 * uPop;
  pos.y += sin(uBreathTime * 2.05 - 0.4) * 0.012 * uPop;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const SUBJECT_FRAGMENT_GLSL = PRISM_COMMON_GLSL + /* glsl */ `
uniform sampler2D tSubject;
uniform float uPop;
uniform float uAllowBorderBreak;
uniform float uOpacity;
uniform vec3 uRimColor;

void main() {
  // Single coherent subject transform + parallax UV (same coordinates as Layer 4 & Layer 7 -> ZERO ghosting!)
  vec2 pUv = parallax(vUv, uDepth * 0.55);
  // Note: uSubjOffset.y is positive downward in canvas coords -> negate in bottom-up vUv space
  vec2 su = (pUv - 0.5 - vec2(uSubjOffset.x, -uSubjOffset.y)) / max(uScale, 0.25) + 0.5;
  float inBounds = inside(su);
  if (inBounds < 0.5) discard;

  vec4 art = texture2D(tSubject, clamp(su, 0.001, 0.999));
  float alpha = art.a * inBounds;

  // Keep lower collector text plaque (vUv.y < 0.228 from bottom) cleanly unobstructed so cat emerges FROM portrait window!
  float bottomClip = smoothstep(0.225, 0.268, vUv.y);
  alpha *= bottomClip;

  // If material/rarity does NOT allow border-break, clip cleanly inside portrait aperture (top = 0.892)
  if (uAllowBorderBreak < 0.5 || uPop < 0.15) {
    float topClip = 1.0 - smoothstep(0.888, 0.902, vUv.y);
    float sideClip = smoothstep(0.056, 0.068, vUv.x) * smoothstep(0.944, 0.932, vUv.x);
    float maskMix = uAllowBorderBreak > 0.5 ? (1.0 - smoothstep(0.15, 0.45, uPop)) : 1.0;
    alpha *= mix(1.0, topClip * sideClip, maskMix);
  }

  if (alpha < 0.03) discard;

  // Layer 5: PrismDeck Forge Alpha-channel morphological silhouette contour rim glow
  // Preserves semi-transparent fur whiskers cleanly — NO thick white sticker outline!
  vec2 px = 1.0 / vec2(1024.0, 1430.0);
  float aL = texture2D(tSubject, clamp(su - vec2(px.x * 2.2, 0.0), 0.0, 1.0)).a;
  float aR = texture2D(tSubject, clamp(su + vec2(px.x * 2.2, 0.0), 0.0, 1.0)).a;
  float aU = texture2D(tSubject, clamp(su - vec2(0.0, px.y * 2.2), 0.0, 1.0)).a;
  float aD = texture2D(tSubject, clamp(su + vec2(0.0, px.y * 2.2), 0.0, 1.0)).a;
  float inner = min(min(aL, aR), min(aU, aD));
  float contour = clamp(alpha - inner, 0.0, 1.0);

  // Preserve 100% authentic cat coat, eyes & photography tones!
  vec3 col = art.rgb;
  // Subtle natural lacquer specular catchlight ONLY (never washes fur in rainbow!)
  col += film(vUv) * sweep(vUv) * strength() * 0.045;

  // Sheer full-art protective craft glaze over cat subject (light translucent sweep, NEVER blurs cat face!)
  if (uCraftType > 0.5 && uCraftType < 1.5) {
    float subStar = starGlintLayer(vUv, vec2(32.0, 46.0), 29.4, 3.4);
    float subSweep = pow(max(0.5 + 0.5 * sin((vUv.x * 0.95 + vUv.y * 0.65 + uView.x * 1.65 - uView.y * 0.95 + uTime * 0.28) * 6.28318), 1e-4), 9.0);
    col += vec3(1.0, 0.94, 0.78) * (subStar * (0.14 + 0.32 * contour) + subSweep * 0.065);
  } else if (uCraftType >= 1.5 && uCraftType < 2.5) {
    vec3 subLaser = holoLaserColor(vUv);
    col += subLaser * (0.115 + 0.32 * contour);
  } else if (uCraftType >= 2.5) {
    vec3 subFacet = crystalFacetEval(vUv, vec2(15.0, 21.0));
    vec3 fire = mix(rainbowLaser(subFacet.z), vec3(1.0), 0.52);
    col += fire * (subFacet.x * 0.12 + subFacet.y * 0.09) * (0.65 + 1.35 * contour);
  }

  // Delicate rim backlight along outer fur contour (upgraded prism rim on special craft cards!)
  vec3 rimSrgb = pow(max(uRimColor, vec3(1e-5)), vec3(1.0 / 2.2));
  if (uCraftType > 0.5 && uCraftType < 1.5) {
    rimSrgb = mix(rimSrgb, vec3(1.0, 0.92, 0.68), 0.55);
  } else if (uCraftType >= 1.5 && uCraftType < 2.5) {
    rimSrgb = mix(rimSrgb, rainbowLaser(vUv.x * 1.4 + vUv.y * 1.1 + uView.x * 1.8), 0.72);
  } else if (uCraftType >= 2.5) {
    rimSrgb = mix(rimSrgb, mix(rainbowLaser(vUv.y * 2.2 + uView.x * 1.6), vec3(0.95, 0.98, 1.0), 0.50), 0.75);
  }
  float rimStrength = (0.14 + 0.18 * uPop + (uCraftType > 0.5 ? 0.14 : 0.0)) * clamp(uRarityTier / 3.0, uCraftType > 0.5 ? 0.68 : 0.35, 1.0);
  col = mix(col, rimSrgb, contour * rimStrength);
  col += petRippleGlow(vUv) * 0.68;

  gl_FragColor = vec4(pow(clamp(col, 1e-5, 1.0), vec3(2.2)), alpha * uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Layer 3: PrismDeck Forge Floating 3D Holographic Effects Shader (positioned behind cat subject!)
const EFFECTS_FRAGMENT_GLSL = PRISM_COMMON_GLSL + /* glsl */ `
uniform sampler2D tEffects;
uniform float uFxOpacity;

void main() {
  if (uHasFx < 0.5 || uFxOpacity < 0.01 || uFullArtMode > 0.5) discard;
  vec2 eu = parallax(vUv, uFxDepth);
  vec2 driftUv = clamp(eu + vec2(sin(uTime * 0.25) * 0.008, cos(uTime * 0.22) * 0.008), 0.001, 0.999);
  vec4 art = texture2D(tEffects, driftUv);
  float alpha = art.a * inside(eu);
  // Keep effect neatly inside inner portrait window (vUv.y in 0.23..0.89)
  float winMask = smoothstep(0.055, 0.075, vUv.x) * smoothstep(0.945, 0.925, vUv.x)
                * smoothstep(0.225, 0.255, vUv.y) * smoothstep(0.900, 0.875, vUv.y);
  alpha *= winMask * uFxOpacity;
  if (alpha < 0.015) discard;

  vec3 foil = film(eu);
  float amount = strength();
  float band = sweep(eu);
  float fxGlint = pow(max(0.5 + 0.5 * sin((eu.x * 2.5 + eu.y * 3.5 + uView.x * 4.0 + uView.y * 2.0) * 6.28318), 1e-4), 6.0);
  vec3 fxPrism = mix(art.rgb, foil, 0.38);
  vec3 fxGleam = fxPrism * (1.15 + fxGlint * 1.45 + amount * 0.65);
  vec3 glowCol = art.rgb + fxGleam * (0.30 + 0.55 * band);
  vec3 col = mix(art.rgb, glowCol, clamp(uFxGlow, 0.0, 1.0));

  gl_FragColor = vec4(pow(clamp(col, 1e-5, 1.0), vec3(2.2)), alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Layer 8: Crisp Typography Overlay Shader (unaffected by holo washout!)
const TEXT_FRAGMENT_GLSL = PRISM_COMMON_GLSL + /* glsl */ `
uniform sampler2D tText;
void main() {
  vec4 art = texture2D(tText, vUv);
  if (art.a < 0.02) discard;
  gl_FragColor = vec4(pow(clamp(art.rgb, 1e-5, 1.0), vec3(2.2)), art.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Layer 0: Tactile Brushed & Liquid-Prism Beveled Metallic Edge (exact sRGB-linear parity across stage & inspector!)
const EDGE_FRAGMENT_GLSL = PRISM_COMMON_GLSL + /* glsl */ `
void main() {
  float grain = 0.90 + 0.20 * vnoise(vUv * vec2(260.0, 26.0));
  vec3 edgeSrgb = pow(max(uEdgeTint, vec3(1e-5)), vec3(1.0 / 2.2));
  vec3 flow = uCraftType >= 1.5
    ? rainbowLaser(vUv.y * 2.1 + vUv.x * 0.8 + uTime * 0.24 + uView.x * 1.85)
    : auroraPrism(vUv.y * 1.45 + vUv.x * 0.40 + uTime * 0.18 + uView.x * 1.35);
  float flowMix = clamp(strength() * 0.56 + (uCraftType > 0.5 ? 0.46 : 0.26), 0.24, 0.92);
  vec3 metalBase = mix(edgeSrgb * 0.88, flow * 0.78 + edgeSrgb * 0.22, flowMix);
  vec3 col = metalBase * grain + flow * sweep(vUv) * (uCraftType > 0.5 ? 0.52 : 0.34);
  if (uCraftType > 0.5) {
    col += vec3(1.0, 0.96, 0.90) * starGlintLayer(vUv, vec2(8.0, 48.0), 17.5, 4.2) * 0.42;
  }
  gl_FragColor = vec4(pow(clamp(col, 1e-5, 1.0), vec3(2.2)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Layer 0 Back Face: Sculpted Hand-Forged Embossed Metal + Rich Flowing Liquid-Prism Aurora Streams!
// Uses pre-baked 512×715 Sobel normal map + seamless 256×256 tileable FBM flow LUT (0 procedural noise loops!)
const BACK_FRAGMENT_GLSL = PRISM_COMMON_GLSL + /* glsl */ `
uniform sampler2D tBack;
uniform sampler2D tBackRelief;
uniform sampler2D tBackNormal;
uniform sampler2D tForgedMetal;

void main() {
  vec2 uv = vec2(1.0 - vUv.x, vUv.y);
  vec4 art = texture2D(tBack, uv);
  vec4 rel = texture2D(tBackRelief, uv);
  vec4 bn = texture2D(tBackNormal, uv);
  float foilMask = rel.g;
  float smoothness = rel.b;
  float isGoldCrest = smoothstep(0.66, 0.88, rel.r);

  // Reconstruct pre-baked 3×3 Sobel relief + hammered dome normal in 1 texture fetch!
  vec2 nxy = bn.rg * 2.0 - 1.0;
  vec3 N = normalize(vec3(nxy, sqrt(max(1.0 - dot(nxy, nxy), 0.05))));
  float bevelSlope = bn.b;

  // Back-face local view vector (tilts dynamically with drag / auto-rotate / gyroscope!)
  vec3 V = normalize(vec3(-uView.x, uView.y, max(abs(uView.z), 0.26)));
  float NdotV = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(max(1.0 - NdotV, 1e-4), 2.2);

  // Three directional metallic studio lights
  vec3 L1 = normalize(vec3(0.58, 0.72, 0.76));
  vec3 L2 = normalize(vec3(-0.68, -0.45, 0.68));
  vec3 L3 = normalize(vec3(sin(uTime * 0.68) * 0.85, cos(uTime * 0.48) * 0.62, 0.62));

  float specPow = mix(18.0, 72.0, smoothness);
  float d1 = max(dot(N, L1), 0.0);
  float d2 = max(dot(N, L2), 0.0);
  float s1 = pow(max(dot(N, normalize(L1 + V)), 1e-4), specPow);
  float s2 = pow(max(dot(N, normalize(L2 + V)), 1e-4), specPow * 0.72);
  float s3 = pow(max(dot(N, normalize(L3 + V)), 1e-4), specPow * 0.55);

  // Vivid domain-warped flowing liquid-prism aurora streams sampled from seamless pre-baked FBM LUT!
  float warpA = texture2D(tForgedMetal, uv * vec2(0.75, 1.05) + vec2(uTime * 0.036, -uTime * 0.028)).b;
  float warpB = texture2D(tForgedMetal, uv * vec2(1.10, 1.50) - vec2(uTime * 0.024, uTime * 0.034) + warpA * 0.22).a;
  float iridPhase = uv.x * 0.92 + uv.y * 0.76
                  + warpA * 0.92 + warpB * 0.48
                  + uTime * 0.14
                  + dot(N.xy, vec2(1.95, 1.65))
                  + V.x * 1.55 - V.y * 1.05;

  vec3 prismA = auroraPrism(iridPhase);
  vec3 prismB = auroraPrism(iridPhase + 0.38 + warpB * 0.24);

  // Broad sweeping liquid-aurora light rivers gliding diagonally across dark forged metal & raised gold crest
  float ribbon1 = pow(max(0.5 + 0.5 * sin((uv.x * 1.45 - uv.y * 1.05 + warpA * 1.35 + uTime * 0.22 + V.x * 0.95 + N.x * 0.48) * 6.28318), 1e-4), 2.6);
  float ribbon2 = pow(max(0.5 + 0.5 * sin((uv.x * 0.85 + uv.y * 1.35 - warpB * 1.25 - uTime * 0.18 - V.y * 0.80 + N.y * 0.48) * 6.28318), 1e-4), 3.4);
  float flowEnergy = clamp(ribbon1 * 0.88 + ribbon2 * 0.62, 0.0, 1.35);

  // Deep forged obsidian shadows contrasting against glowing embossed gold & flowing iridescent light!
  float reliefAO = mix(0.32, 1.18, smoothstep(0.18, 0.92, rel.r));
  vec3 obsidianLit = art.rgb * reliefAO * (0.28 + d1 * 0.85 + d2 * 0.28);

  // Rich chromatic liquid-prism flow dancing across hammered metal craters & engraved astrolabe channels
  vec3 liquidAurora = mix(prismA, prismB, ribbon2 * 0.65)
                    * (0.10 + flowEnergy * 0.46 + fresnel * 0.42)
                    * (0.42 + foilMask * 0.58);

  // Tactile hammered-dome metallic sheen: colored specular highlights rolling over bumpy uneven metal!
  vec3 goldKeySpec = mix(vec3(1.0, 0.88, 0.54), prismA, mix(0.68, 0.24, isGoldCrest))
                   * s1 * (0.42 + foilMask * 0.65 + isGoldCrest * 0.35);
  vec3 cyanRimSpec = mix(prismB, vec3(0.35, 0.92, 1.0), 0.45)
                   * s2 * (0.36 + foilMask * 0.48);
  vec3 sweepSpec   = mix(prismA, vec3(1.0, 0.94, 0.82), 0.25)
                   * s3 * (0.26 + bevelSlope * 0.52);

  // Razor-crisp chamfered bevel catchlights on raised paw crest, moon, rings, bezel & hammered ridges
  vec3 bevelGlow = mix(prismA, vec3(1.0, 0.88, 0.56), isGoldCrest * 0.62)
                 * bevelSlope * (0.22 + flowEnergy * 0.52 + s1 * 0.42) * (0.48 + foilMask * 0.52);

  // Pinpoint diamond micro-sparkles glinting selectively on high embossed ridges
  vec2 spCell = floor(uv * vec2(320.0, 448.0));
  float spSeed = hash(spCell);
  float sparkle = step(0.994, spSeed)
                * pow(max(0.5 + 0.5 * sin(spSeed * 42.0 + V.x * 16.0 - V.y * 12.0 + uTime * 2.2), 1e-4), 10.0)
                * (0.35 + isGoldCrest * 0.85 + bevelSlope * 0.55);

  vec3 col = obsidianLit + liquidAurora + goldKeySpec + cyanRimSpec + sweepSpec + bevelGlow + prismB * sparkle * 0.85;

  // Flowing prismatic metallic outer bevel halo
  float perim = 1.0 - smoothstep(0.012, 0.056, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
  col += mix(prismA, vec3(1.0, 0.88, 0.56), 0.34) * perim * (0.24 + fresnel * 0.55);

  // Matching craft foil/laser/diamond luster on card back for special editions!
  if (uCraftType > 0.5 && uCraftType < 1.5) {
    col += vec3(1.0, 0.92, 0.72) * starGlintLayer(uv, vec2(26.0, 36.0), 53.2, 3.0) * 0.42;
  } else if (uCraftType >= 1.5 && uCraftType < 2.5) {
    col += holoLaserColor(uv) * (0.16 + 0.22 * foilMask);
  } else if (uCraftType >= 2.5) {
    vec3 bf = crystalFacetEval(uv, vec2(12.0, 16.5));
    col += mix(rainbowLaser(bf.z), vec3(1.0), 0.45) * (bf.x * 0.28 + bf.y * 0.16);
  }

  // UR/SSR anticipation edge energy cracks during gacha reveal
  if (uCrackGlow > 0.005) {
    vec2 edgeD = min(vUv, 1.0 - vUv);
    float rim = smoothstep(0.06, 0.0, min(edgeD.x, edgeD.y));
    col += mix(vec3(0.95, 0.82, 0.50), prismA, 0.5) * rim * uCrackGlow * 0.95;
  }

  // Gentle highlight rolloff preserving deep rich saturated aurora colors!
  col = col / (1.0 + col * 0.20);
  gl_FragColor = vec4(pow(clamp(col, 1e-5, 1.0), vec3(2.2)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// 3D Card-Face Floating & Bouncing Particle InstancedMesh Shader (UR Snow / Stars / Flowers + JPG Glints)
const SURFACE_ANIM_VERTEX_GLSL = /* glsl */ `
attribute vec2 aCellAlpha;
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;

void main() {
  float cell = floor(aCellAlpha.x + 0.5);
  float col = mod(cell, 2.0);
  float row = floor(cell * 0.5);
  vec2 cellOrigin = vec2(col * 0.5, (1.0 - row) * 0.5);
  vUv = cellOrigin + (0.02 + uv * 0.96) * 0.5;
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(1.0);
  #endif
  vAlpha = aCellAlpha.y;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const SURFACE_ANIM_FRAGMENT_GLSL = /* glsl */ `
precision highp float;
uniform sampler2D tAtlas;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 tex = texture2D(tAtlas, vUv);
  float a = tex.a * vAlpha * uOpacity;
  if (a < 0.015) discard;
  vec3 col = tex.rgb * vColor;
  gl_FragColor = vec4(pow(clamp(col, 1e-5, 1.0), vec3(2.2)), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class CardMaterialFactory {
  /**
   * Create single-draw-call InstancedMesh ShaderMaterial for 3D card-face animated snow / stars / flowers.
   */
  createSurfaceAnimMaterial(atlasTex) {
    return new THREE.ShaderMaterial({
      uniforms: {
        tAtlas: { value: atlasTex },
        uOpacity: { value: 1.0 },
      },
      vertexShader: SURFACE_ANIM_VERTEX_GLSL,
      fragmentShader: SURFACE_ANIM_FRAGMENT_GLSL,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  /**
   * Create shared per-card uniforms + complete PrismDeck Forge material set for a single 3D card.
   */
  createCardMaterialSet({
    backgroundTex,
    backgroundBlurTex,
    subjectTex,
    frameTex,
    effectTex,
    textTex,
    backTex,
    backReliefTex,
    backNormalTex,
    forgedMetalTex,
    profile,
    rarityTier = 1,
  }) {
    const app = profile.appearance;
    const edgeColor = new THREE.Color(profile.material?.edgeColor || '#D5DCF0');
    const rimColor = new THREE.Color(profile.background?.lightColor || '#FFE9BD');

    const uniforms = {
      tBackground: { value: backgroundTex },
      tBackgroundBlur: { value: backgroundBlurTex },
      tSubject: { value: subjectTex },
      tFrame: { value: frameTex },
      tEffects: { value: effectTex },
      tText: { value: textTex },
      tBack: { value: backTex },
      tBackRelief: { value: backReliefTex || backTex },
      tBackNormal: { value: backNormalTex || backReliefTex || backTex },
      tForgedMetal: { value: forgedMetalTex || backReliefTex || backTex },
      uTime: { value: 0 },
      uView: { value: new THREE.Vector3(0, 0, 1) },
      uFoil: { value: app.foil ?? 0.52 },
      uScale: { value: app.subjectTransform?.scale ?? 1.0 },
      uSubjOffset: {
        value: new THREE.Vector2(
          app.subjectTransform?.x ?? 0,
          app.subjectTransform?.y ?? 0
        ),
      },
      uDepth: { value: app.depth?.subject ?? 0.25 },
      uBgDepth: { value: app.depth?.background ?? -0.35 },
      uFxDepth: { value: app.depth?.effects ?? 0.14 },
      uDiff: { value: app.depth?.diff ?? 1.5 },
      uFinish: { value: app.finishCode ?? 0 },
      uHasFx: { value: effectTex ? 1.0 : 0.0 },
      uFxGlow: { value: app.fxGlow ?? 0.5 },
      uFxOpacity: { value: 0.85 },
      uCrackGlow: { value: 0 },
      uRiftOpen: { value: 0 },
      uRevealShimmer: { value: 0 },
      uRarityTier: { value: rarityTier },
      uCraftType: { value: profile.craftCode ?? 0 },
      uFullArtMode: { value: 0.0 },
      uRippleCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uRippleAge: { value: -1.0 },
      uPop: { value: 0 },
      uBreathTime: { value: 0 },
      uAllowBorderBreak: { value: app.subjectTransform?.canPopout ? 1.0 : 0.0 },
      uOpacity: { value: 1.0 },
      uEdgeTint: { value: edgeColor },
      uRimColor: { value: rimColor },
    };

    const frontMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PRISM_GLB_VERTEX_GLSL,
      fragmentShader: FRONT_FRAGMENT_GLSL,
      side: THREE.FrontSide,
    });

    const backMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PRISM_GLB_VERTEX_GLSL,
      fragmentShader: BACK_FRAGMENT_GLSL,
      side: THREE.FrontSide,
    });

    const edgeMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PRISM_GLB_VERTEX_GLSL,
      fragmentShader: EDGE_FRAGMENT_GLSL,
      side: THREE.FrontSide,
    });

    const goldTrimMat = new THREE.MeshStandardMaterial({
      color: rarityTier >= 4 ? 0xff9ec8 : rarityTier === 3 ? 0xf5b190 : rarityTier === 2 ? 0xc6a8ff : 0x9cdbf5,
      metalness: 0.74,
      roughness: 0.24,
      fog: false,
    });

    const effectsMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PRISM_PLANE_VERTEX_GLSL,
      fragmentShader: EFFECTS_FRAGMENT_GLSL,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });

    const subjectMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: SUBJECT_VERTEX_GLSL,
      fragmentShader: SUBJECT_FRAGMENT_GLSL,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });

    const textMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PRISM_PLANE_VERTEX_GLSL,
      fragmentShader: TEXT_FRAGMENT_GLSL,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });

    return {
      uniforms,
      frontMat,
      backMat,
      edgeMat,
      goldTrimMat,
      effectsMat,
      subjectMat,
      textMat,
      dispose() {
        frontMat.dispose();
        backMat.dispose();
        edgeMat.dispose();
        goldTrimMat.dispose();
        effectsMat.dispose();
        subjectMat.dispose();
        textMat.dispose();
      },
    };
  }
}
