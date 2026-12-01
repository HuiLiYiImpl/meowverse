/**
 * Custom GLSL ShaderMaterials for MEOWVERSE:
 * 1. Physically inspired view-dependent Holographic Diffraction Card Shader (R / SR / SSR / UR)
 *    with strict mask separation so real cat photography stays natural and never washed by rainbow gradients.
 * 2. 2.5D Pop-out Cat Cutout Shader with rigid face/eyes preservation, subtle chest breathing,
 *    ear-tip micro-sway, and delicate rim backlighting.
 * 3. Procedural Golden Cat-Paw Summoning Circle Shader (multi-layer counter-rotating UR ritual rings).
 * 4. Restrained Mythic Shockwave Ring Shader & Cosmic Portal Star-Ring Shader.
 */

import * as THREE from 'three';

export function createCardFrontHoloMaterial({
  cardMap,
  maskMap,
  holoTex,
  rarityLevel = 0, // 0=R, 1=SR, 2=SSR, 3=UR
}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uCardMap: { value: cardMap },
      uMaskMap: { value: maskMap },
      uHoloTex: { value: holoTex },
      uRarityLevel: { value: rarityLevel },
      uTime: { value: 0 },
      uLightDir: { value: new THREE.Vector3(0.45, 0.72, 0.88).normalize() },
      uLightDir2: { value: new THREE.Vector3(-0.65, 0.35, 0.65).normalize() },
      uCrackGlow: { value: 0 },
      uRiftOpen: { value: 0 },
      uRevealShimmer: { value: 0 },
      uHoloIntensity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        mat3 nMat = mat3(modelMatrix);
        vWorldNormal = normalize(nMat * normal);
        vWorldTangent = normalize(nMat * vec3(1.0, 0.0, 0.0));
        vWorldBitangent = normalize(nMat * vec3(0.0, 1.0, 0.0));
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uCardMap;
      uniform sampler2D uMaskMap;
      uniform sampler2D uHoloTex;
      uniform float uRarityLevel;
      uniform float uTime;
      uniform vec3 uLightDir;
      uniform vec3 uLightDir2;
      uniform float uCrackGlow;
      uniform float uRiftOpen;
      uniform float uRevealShimmer;
      uniform float uHoloIntensity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vWorldTangent;
      varying vec3 vWorldBitangent;

      // Luxury iridescent palette (champagne gold, lavender, pearl cyan, rose-cream)
      vec3 holoSpectrum(float t) {
        vec3 a = vec3(0.62, 0.58, 0.72);
        vec3 b = vec3(0.38, 0.36, 0.34);
        vec3 c = vec3(1.0, 1.0, 1.0);
        vec3 d = vec3(0.08, 0.34, 0.64);
        vec3 col = a + b * cos(6.28318 * (c * t + d));
        // Shift subtly toward warm gold & astral lavender rather than cheap neon RGB
        return mix(col, vec3(0.95, 0.84, 0.58), 0.28);
      }

      // Hash for cosmic stars inside UR rift
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Ultra-fine procedural pinpoint star-glints (NO blocky texture squares!)
      float microGlint(vec2 uv, vec2 viewShift) {
        vec2 grid = uv * vec2(170.0, 238.0);
        vec2 id = floor(grid);
        vec2 f = fract(grid) - 0.5;
        float h = hash21(id);
        if (h < 0.945) return 0.0;
        vec2 jitter = (vec2(hash21(id + 11.3), hash21(id + 27.9)) - 0.5) * 0.42;
        float d = length(f - jitter);
        float dotSpark = smoothstep(0.24, 0.02, d);
        float twinkle = pow(0.5 + 0.5 * sin(h * 62.8 + viewShift.x * 16.0 - viewShift.y * 12.0), 3.0);
        return dotSpark * twinkle;
      }

      void main() {
        vec4 baseTex = texture2D(uCardMap, vUv);
        vec3 mask = texture2D(uMaskMap, vUv).rgb;
        float frameMask = mask.r;      // Metallic border & ornaments
        float bgHoloMask = mask.g;     // Portrait backdrop outside cat silhouette
        float catProtect = mask.b;     // 1.0 on real cat fur, eyes & typography -> protect contrast!

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 T = normalize(vWorldTangent);
        vec3 B = normalize(vWorldBitangent);

        float ndotv = max(dot(N, V), 0.001);
        float fresnel = pow(1.0 - ndotv, 2.6);

        // Directional studio lighting (warm champagne key + cool indigo rim)
        vec3 L1 = normalize(uLightDir);
        vec3 L2 = normalize(uLightDir2);
        vec3 H1 = normalize(V + L1);
        vec3 H2 = normalize(V + L2);
        float diff1 = max(dot(N, L1), 0.0);
        float diff2 = max(dot(N, L2), 0.0);
        float spec1 = pow(max(dot(N, H1), 0.0), 32.0);
        float spec2 = pow(max(dot(N, H2), 0.0), 22.0);

        // Rich studio contrast keeping shadows velvety and whites crisp
        vec3 color = baseTex.rgb * (0.74 + 0.24 * diff1 + 0.08 * diff2);

        // UR Dimensional Cosmic Rift inside ENTIRE portrait window behind the 2.5D popped-out cat!
        // Because the real cat cutout floats in front as a separate 3D layer, replacing the whole aperture
        // eliminates any double-image ghost and gives museum-grade dark-cosmos contrast behind the cat!
        float inPortrait = smoothstep(0.065, 0.072, vUv.x) * smoothstep(0.935, 0.928, vUv.x)
                         * smoothstep(0.236, 0.244, vUv.y) * smoothstep(0.892, 0.884, vUv.y);
        if (uRarityLevel > 2.5 && uRiftOpen > 0.005 && inPortrait > 0.01) {
          vec2 pUv = (vUv - vec2(0.5, 0.563)) * vec2(1.16, 1.54);
          float r = length(pUv);
          float ang = atan(pUv.y, pUv.x);
          float swirlMix = smoothstep(0.0, 0.34, r);
          float swirl = (sin(ang * 3.0 - r * 7.2 + uTime * 0.95) * 0.5 + 0.5) * swirlMix + (1.0 - swirlMix) * 0.65;
          float nebula = sin(r * 8.5 - uTime * 0.65 + swirl * 1.6) * 0.5 + 0.5;
          // Deep royal obsidian-indigo cosmic rift so silver-white & bright cats pop dramatically!
          vec3 riftCol = mix(vec3(0.025, 0.04, 0.13), vec3(0.15, 0.09, 0.32), swirl * 0.72);
          riftCol += vec3(0.78, 0.62, 0.34) * smoothstep(0.72, 0.98, nebula) * 0.25 * exp(-r * 1.4);
          // Fine engraved golden & astral-violet astrolabe rings inside dimensional rift
          float ring1 = smoothstep(0.013, 0.0, abs(length(pUv * vec2(1.0, 2.25)) - 0.56));
          float ring2 = smoothstep(0.011, 0.0, abs(length(pUv * vec2(1.85, 1.0)) - 0.48));
          float ring3 = smoothstep(0.009, 0.0, abs(r - 0.38));
          riftCol += vec3(0.90, 0.76, 0.46) * (ring1 * 0.46 + ring2 * 0.36) + vec3(0.72, 0.65, 1.0) * ring3 * 0.32;
          // Crisp pinpoint cosmic stars
          vec2 cell = floor((pUv + 2.0) * 58.0);
          vec2 cf = fract((pUv + 2.0) * 58.0) - 0.5;
          float sh = hash21(cell);
          float star = smoothstep(0.968, 0.999, sh) * smoothstep(0.28, 0.04, length(cf));
          riftCol += vec3(1.0, 0.94, 0.82) * star * 0.92;

          color = mix(color, riftCol, clamp(inPortrait * uRiftOpen * 0.97, 0.0, 0.97));
        }

        // Micro-diffraction grating texture sampling with view-angle parallax (smooth continuous flow, no blocky cells!)
        vec2 viewShift = vec2(dot(V, T), dot(V, B));
        vec3 holoSample = texture2D(uHoloTex, vUv * vec2(1.4, 1.9) + viewShift * 0.14).rgb;
        float grating = holoSample.r;
        float flow = holoSample.b;
        float fineSparkle = microGlint(vUv, viewShift);

        // Angle-dependent optical diffraction phase
        float phase = dot(V, T) * 3.1 + dot(V, B) * 2.15 + (1.0 - ndotv) * 2.5 + grating * 0.85 + flow * 0.50;
        vec3 diffSpec = holoSpectrum(phase);

        // Directional metallic sweeping sheen ribbon coupled to view angle
        float sweepAngle = dot(vUv - 0.5, normalize(vec2(0.72, 0.68))) + dot(V, T) * 0.95 - dot(V, B) * 0.50;
        float ribbon = exp(-pow(fract(sweepAngle * 0.68 + 0.5) - 0.5, 2.0) * 30.0);

        float nonCat = 1.0 - catProtect * 0.97;

        if (uRarityLevel < 0.5) {
          // R: Restrained brushed silver-blue reflection on border only
          vec3 rTint = vec3(0.68, 0.82, 0.98);
          float rSheen = (spec1 * 0.34 + ribbon * 0.16 + fresnel * 0.12) * frameMask * nonCat;
          color += rTint * rSheen * 0.45;
        } else if (uRarityLevel < 1.5) {
          // SR: Amethyst crystal border with flowing violet sheen
          vec3 srTint = mix(vec3(0.64, 0.48, 0.98), vec3(0.88, 0.80, 1.0), ribbon);
          float srSheen = (spec1 * 0.44 + ribbon * 0.30 + fresnel * 0.20) * (frameMask * 0.95 + bgHoloMask * 0.22);
          color += srTint * srSheen * nonCat * 0.56;
          color += vec3(0.86, 0.78, 1.0) * fineSparkle * frameMask * nonCat * 0.65;
        } else if (uRarityLevel < 2.5) {
          // SSR: Sculpted antique-gold filigree + localized warm pearlescent diffraction + micro stardust
          vec3 goldDiffract = mix(vec3(0.92, 0.76, 0.42), diffSpec, 0.42);
          float ssrWeight = (frameMask * 0.92 + bgHoloMask * 0.56) * nonCat;
          float angleGain = (0.18 + 0.62 * fresnel + ribbon * 0.58 + spec1 * 0.55);
          color += goldDiffract * ssrWeight * angleGain * 0.38 * uHoloIntensity;
          color += vec3(1.0, 0.93, 0.76) * fineSparkle * (0.45 + ribbon) * ssrWeight * 0.78;
        } else {
          // UR: Luxurious optical diffraction grating on silver-gold frame & dark cosmic portal (restrained, never washed-out white!)
          float urWeight = (frameMask * 0.95 + bgHoloMask * 0.72) * nonCat;
          float angleResponse = 0.14 + 0.72 * fresnel + ribbon * 0.72 + spec1 * 0.62 + spec2 * 0.34;
          vec3 urHolo = mix(diffSpec, vec3(0.92, 0.80, 0.52), 0.26);
          color += urHolo * urWeight * angleResponse * 0.36 * uHoloIntensity;

          // Secondary opposing prismatic glint strictly on outer metallic frame bevels
          vec3 secondOrder = holoSpectrum(phase * 1.7 + 0.35);
          color += secondOrder * frameMask * nonCat * (spec2 * 0.52 + fresnel * 0.32) * 0.34 * uHoloIntensity;

          // Fine diamond pinpoint micro-glints reacting sharply to view tilt
          color += mix(vec3(1.0, 0.95, 0.82), diffSpec, 0.42) * fineSparkle * (0.45 + ribbon * 0.85) * urWeight * 0.95;
        }

        // Ultra-subtle natural photographic gloss on cat coat & eyes
        color += vec3(1.0, 0.97, 0.92) * spec1 * 0.035 * catProtect;

        // Flip reveal sweep glint (runs across card face during 180-deg flip)
        if (uRevealShimmer > 0.001) {
          float diag = vUv.x * 0.8 + vUv.y * 0.55;
          float sweepPos = mix(-0.3, 1.55, uRevealShimmer);
          float band = exp(-pow((diag - sweepPos) * 8.5, 2.0));
          vec3 sweepCol = uRarityLevel > 2.5 ? holoSpectrum(diag * 2.4 + 0.15) : vec3(1.0, 0.92, 0.72);
          color += sweepCol * band * (0.28 + 0.16 * uRarityLevel) * (0.25 + 0.75 * nonCat);
        }

        // Holographic energy cracks along card edges during 6.0-7.5s UR anticipation
        if (uCrackGlow > 0.005) {
          vec2 edgeD = min(vUv, 1.0 - vUv);
          float borderBand = smoothstep(0.14, 0.0, min(edgeD.x, edgeD.y));
          float vein = abs(sin((vUv.y * 26.0 + grating * 6.5) * 3.14159));
          float crack = smoothstep(0.92, 0.995, 1.0 - vein * 0.65) * borderBand;
          float rimPulse = smoothstep(0.045, 0.0, min(edgeD.x, edgeD.y));
          vec3 crackCol = mix(vec3(0.94, 0.80, 0.48), holoSpectrum(vUv.y * 2.5 + uTime * 0.4), 0.52);
          color += crackCol * (crack * 1.15 + rimPulse * 0.82) * uCrackGlow;
        }

        gl_FragColor = vec4(color, baseTex.a);
      }
    `,
    side: THREE.FrontSide,
  });
}

/**
 * 2.5D Pop-out Cat Cutout Shader:
 * - Preserves authentic facial proportions strictly (rigid head/eye zone, ZERO stretching!).
 * - Subtle breathing expansion limited to lower chest/torso + micro ear-tip liveliness.
 * - Optional feathered mask for Layer 4 (elevated ears/crown/foreground paws parallax).
 */
export function createPopoutCatMaterial({
  cutoutMap,
  isUpperParallaxLayer = false,
  isUR = true,
}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: cutoutMap },
      uPop: { value: 0 },
      uBreathTime: { value: 0 },
      uUpperOnly: { value: isUpperParallaxLayer ? 1.0 : 0.0 },
      uRimTint: { value: new THREE.Color(isUR ? 0xffe4a8 : 0xe9c985) },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uPop;
      uniform float uBreathTime;
      uniform float uUpperOnly;
      varying vec2 vUv;
      varying vec3 vNormalDir;
      varying vec3 vViewDir;

      void main() {
        vUv = uv;
        vec3 pos = position;

        // Breathing & liveliness deformation strictly preserving facial geometry:
        // uv.y: 0=bottom, 1=top. Face/eyes sit around uv.y in [0.50, 0.72].
        float chestZone = smoothstep(0.54, 0.24, uv.y) * smoothstep(0.08, 0.22, uv.y);
        float breath = sin(uBreathTime * 2.05) * 0.5 + 0.5;
        // Subtle natural chest expansion outward in Z and tiny lateral rib swell
        pos.z += chestZone * breath * 0.055 * uPop;
        pos.x *= 1.0 + chestZone * (breath - 0.5) * 0.011 * uPop;

        // Rigid subtle forward peek of the entire cat (zero facial distortion!)
        float peek = sin(uBreathTime * 1.15) * 0.025 * uPop;
        pos.z += peek;
        pos.y += sin(uBreathTime * 2.05 - 0.4) * 0.014 * uPop;

        // Micro ear-tip liveliness ONLY above crown (uv.y > 0.76)
        float earZone = smoothstep(0.75, 0.94, uv.y);
        pos.x += earZone * sin(uBreathTime * 1.7 + sign(uv.x - 0.5) * 0.6) * 0.018 * uPop;

        // Subtle curved 2.5D sculptural relief (center slightly prouder than outer edges, without warping face)
        float centerRelief = 1.0 - clamp(length((uv - vec2(0.5, 0.52)) * 1.5), 0.0, 1.0);
        pos.z += centerRelief * 0.09 * uPop;

        vec4 worldPos = modelMatrix * vec4(pos, 1.0);
        vNormalDir = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uPop;
      uniform float uUpperOnly;
      uniform vec3 uRimTint;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalDir;
      varying vec3 vViewDir;

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        float alpha = tex.a;

        // Layer 4 isolates elevated ears, crown, and outer paws softly for stereoscopic parallax
        if (uUpperOnly > 0.5) {
          float upperMask = smoothstep(0.64, 0.78, vUv.y);
          float sidePawMask = smoothstep(0.24, 0.42, abs(vUv.x - 0.5)) * smoothstep(0.20, 0.55, vUv.y);
          alpha *= clamp(upperMask + sidePawMask * 0.55, 0.0, 1.0);
        }

        if (alpha < 0.03) discard;

        vec3 col = tex.rgb;

        // Subtle warm magic edge rim light along soft fur perimeter when popped out
        float edgeRim = smoothstep(0.82, 0.20, tex.a) * uPop;
        float viewGrazing = pow(1.0 - max(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0), 2.0);
        col += uRimTint * (edgeRim * 0.32 + viewGrazing * 0.08 * uPop);

        // Slight crisp studio presence boost when popped out
        col = mix(col, col * 1.045, uPop * 0.65);

        gl_FragColor = vec4(col, alpha * uOpacity);
      }
    `,
    transparent: true,
    depthWrite: !isUpperParallaxLayer,
    side: THREE.FrontSide,
  });
}

/**
 * Procedural Golden Cat-Paw Summoning Circle Shader (for UR 6.0-7.5s anticipation).
 * Crisp astronomical rings, runes, crescents, and central paw sigil.
 */
export function createSummoningCircleMaterial({ variant = 0 } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uColorA: { value: new THREE.Color(0xff6da8) },
      uColorB: { value: new THREE.Color(variant === 1 ? 0xb48eff : 0xffb396) },
      uVariant: { value: variant },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform float uVariant;
      varying vec2 vUv;

      float ring(float r, float radius, float width) {
        return smoothstep(width, width * 0.25, abs(r - radius));
      }

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float a = atan(p.y, p.x);
        if (r > 1.0) discard;

        float pattern = 0.0;
        // Double outer astronomical rings
        pattern += ring(r, 0.94, 0.015);
        pattern += ring(r, 0.87, 0.008);
        pattern += ring(r, 0.72, 0.012);
        pattern += ring(r, 0.48, 0.009);

        // Degree ticks between outer rings
        float tickFreq = uVariant < 0.5 ? 24.0 : (uVariant < 1.5 ? 36.0 : 12.0);
        float ticks = smoothstep(0.86, 0.96, cos(a * tickFreq)) * smoothstep(0.87, 0.885, r) * smoothstep(0.94, 0.925, r);
        pattern += ticks * 0.9;

        // Arcane star polygon (hexagram / octagram)
        float sides = uVariant < 0.5 ? 6.0 : (uVariant < 1.5 ? 8.0 : 3.0);
        float sector = 6.28318 / sides;
        float ha = mod(a + 3.14159, sector) - sector * 0.5;
        float polyR = cos(sector * 0.5) / max(cos(ha), 0.15);
        pattern += smoothstep(0.014, 0.003, abs(r - 0.72 * polyR)) * 0.85;

        // Second rotated polygon for sacred geometry weave
        float ha2 = mod(a + 3.14159 + sector * 0.5, sector) - sector * 0.5;
        float polyR2 = cos(sector * 0.5) / max(cos(ha2), 0.15);
        pattern += smoothstep(0.012, 0.003, abs(r - 0.72 * polyR2)) * 0.65;

        // Stylized cat paw sigil inside center of Layer 0
        if (uVariant < 0.5) {
          // Main pad
          float pad = smoothstep(0.16, 0.145, length((p - vec2(0.0, -0.05)) * vec2(0.85, 1.15)));
          float padLine = smoothstep(0.015, 0.004, abs(length((p - vec2(0.0, -0.05)) * vec2(0.85, 1.15)) - 0.155));
          // 4 toe beans
          float t1 = smoothstep(0.012, 0.003, abs(length((p - vec2(-0.18, 0.09)) * vec2(1.2, 0.9)) - 0.062));
          float t2 = smoothstep(0.012, 0.003, abs(length((p - vec2(-0.07, 0.19)) * vec2(1.2, 0.85)) - 0.066));
          float t3 = smoothstep(0.012, 0.003, abs(length((p - vec2(0.07, 0.19)) * vec2(1.2, 0.85)) - 0.066));
          float t4 = smoothstep(0.012, 0.003, abs(length((p - vec2(0.18, 0.09)) * vec2(1.2, 0.9)) - 0.062));
          pattern += pad * 0.16 + padLine * 0.95 + (t1 + t2 + t3 + t4) * 0.95;
        }

        // Orbiting rune nodes
        float nodeAng = mod(a + 3.14159, 6.28318 / 6.0) - 3.14159 / 6.0;
        vec2 nodeP = vec2(cos(nodeAng), sin(nodeAng)) * r - vec2(0.795, 0.0);
        pattern += smoothstep(0.036, 0.012, length(nodeP)) * 0.9;

        // Soft inner aura (NaN-safe squared distance!)
        float drAura = r - 0.72;
        float aura = exp(-(drAura * drAura) * 18.0) * 0.22;

        float pulse = 0.88 + 0.12 * sin(uTime * 3.4 + r * 6.0);
        vec3 col = mix(uColorA, uColorB, smoothstep(0.35, 0.92, r) * 0.45);
        float alpha = clamp((pattern + aura) * pulse, 0.0, 1.0) * uOpacity;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col * (1.05 + pattern * 0.25), alpha * 0.92);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
}

/**
 * Dreamy pastel macaron shockwave ring shader (expands cleanly on UR/SSR reveal on bright strawberry stage!).
 */
export function createShockwaveMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
      uColorInner: { value: new THREE.Color(0xfff4f8) },
      uColorOuter: { value: new THREE.Color(0xff72b0) },
      uColorAccent: { value: new THREE.Color(0xb896ff) },
      uChromatic: { value: 0 },
      uShatter: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uProgress;
      uniform float uOpacity;
      uniform vec3 uColorInner;
      uniform vec3 uColorOuter;
      uniform vec3 uColorAccent;
      uniform float uChromatic;
      uniform float uShatter;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float a = atan(p.y, p.x);

        float radius = mix(0.08, 0.95, uProgress);
        float thickness = mix(0.095, 0.032, uProgress);
        float dMain = (r - radius) / thickness;
        float dEcho = (r - radius * 0.78) / (thickness * 0.68);
        float mainRing = exp(-(dMain * dMain));
        float echoRing = exp(-(dEcho * dEcho)) * 0.48;
        float rays = 0.74 + 0.26 * sin(a * 16.0 + uProgress * 4.5);

        vec3 col = mix(uColorOuter, uColorInner, mainRing);
        col = mix(col, uColorAccent, echoRing * 0.55);

        // Chromatic optical dispersion fringes + prismatic shatter spears on UR / Fake-out reversal!
        float extraAlpha = 0.0;
        if (uChromatic > 0.01) {
          float spread = mix(0.028, 0.052, uProgress) * uChromatic;
          float dR = (r - (radius + spread)) / (thickness * 0.85);
          float dB = (r - (radius - spread)) / (thickness * 0.85);
          float fringeR = exp(-(dR * dR));
          float fringeB = exp(-(dB * dB));
          vec3 prismHue = 0.68 + 0.32 * cos(6.28318 * (a * 0.48 + uProgress * 1.2 + vec3(0.0, 0.33, 0.67)));
          col += vec3(1.0, 0.48, 0.76) * fringeR * 0.52 * uChromatic;
          col += vec3(0.45, 0.86, 1.0) * fringeB * 0.56 * uChromatic;
          col = mix(col, prismHue * 1.18, mainRing * 0.35 * uChromatic);
          extraAlpha += (fringeR + fringeB) * 0.28 * uChromatic;
        }
        if (uShatter > 0.01) {
          float spears = pow(max(0.0, cos(a * 12.0 + uProgress * 3.0)), 6.0)
                       * smoothstep(0.05, 0.25, r) * smoothstep(radius + 0.14, radius * 0.35, r);
          float crackArc = exp(-pow((r - radius * 0.90) / 0.022, 2.0)) * step(0.15, sin(a * 9.0 + 1.2));
          col += vec3(1.0, 0.96, 0.98) * (spears * 0.75 + crackArc * 0.95) * uShatter;
          extraAlpha += (spears * 0.42 + crackArc * 0.55) * uShatter;
        }

        float edgeFade = smoothstep(1.0, 0.84, r);
        float alpha = clamp((mainRing * rays + echoRing + extraAlpha) * edgeFade * uOpacity, 0.0, 1.0);
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col * (1.12 + uChromatic * 0.18), alpha * 0.92);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
}

/**
 * Dual-System Celestial Jewel & True-3D Orbiting Saturn Ring Uber-Shader.
 * Single WebGLProgram for all 6 background-matched halo archetypes + 3 craft overlays + front/back split:
 *   uMode      : 0.0 = Back Emblem Halo / Outer Corona, 1.0 = True-3D Orbiting Saturn Ring
 *   uStyle     : 0=星轨六芒星盘, 1=花瓣蕾丝环, 2=月相六芒星环, 3=极光雪晶棱镜, 4=云朵猫爪星环, 5=暖阳圣光神轮
 *   uLayerIdx  : 0.0 = Main Back Emblem, 1.0 = Saturn Ring, 2.0 = Outer Ethereal Corona
 *   uDepthPass : 0.0 = Full, -1.0 = Back half behind card center, +1.0 = Front half in front of card center
 *   uCraftType : 0=Normal, 1=foil_star, 2=holo_laser, 3=prism_crystal
 */
export function createStarRingHaloMaterial({
  colorA = 0xff66b2,
  colorB = 0xa882ff,
  colorC = 0xffd882,
  style = 0,
  mode = 0,
  layerIdx = 0,
  depthPass = 0,
  craftType = 0,
  ringVariant = 0,
} = {}) {
  // Backwards-compatible support if a single hex number is ever passed
  const cA = typeof colorA === 'number' || typeof colorA === 'string' ? colorA : 0xff66b2;
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(cA) },
      uColorB: { value: new THREE.Color(colorB) },
      uColorC: { value: new THREE.Color(colorC) },
      uStyle: { value: style },
      uMode: { value: mode },
      uLayerIdx: { value: layerIdx },
      uDepthPass: { value: depthPass },
      uCraftType: { value: craftType },
      uRingVariant: { value: ringVariant },
      uOpacity: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vRelZ;
      varying vec2 vViewXY;
      void main() {
        vUv = uv;
        vec4 mvCenter = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vRelZ = mvPos.z - mvCenter.z;
        vViewXY = mvPos.xy - mvCenter.xy;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      uniform float uStyle;
      uniform float uMode;
      uniform float uLayerIdx;
      uniform float uDepthPass;
      uniform float uCraftType;
      uniform float uRingVariant;
      uniform float uOpacity;
      uniform float uTime;

      varying vec2 vUv;
      varying float vRelZ;
      varying vec2 vViewXY;

      const float PI = 3.14159265;
      const float TAU = 6.28318530;

      mat2 rot2(float a) {
        float c = cos(a), s = sin(a);
        return mat2(c, -s, s, c);
      }

      float hash11(float n) {
        return fract(sin(n * 127.1 + 311.7) * 43758.5453);
      }

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Exact equilateral triangle SDF (Inigo Quilez)
      float sdEqTri(vec2 p, float r) {
        const float k = 1.7320508;
        p.x = abs(p.x) - r;
        p.y = p.y + r / k;
        if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) * 0.5;
        p.x -= clamp(p.x, -2.0 * r, 0.0);
        return -length(p) * sign(p.y);
      }

      // Crisp 4-point diamond star glint
      float star4(vec2 p, float s) {
        vec2 q = abs(p) / max(s, 1e-4);
        float d1 = length(vec2(q.x * 3.4, q.y * 0.85));
        float d2 = length(vec2(q.x * 0.85, q.y * 3.4));
        float core = exp(-dot(q, q) * 3.8);
        return clamp(exp(-d1 * 2.2) + exp(-d2 * 2.2) + core * 0.7, 0.0, 1.5);
      }

      // Micro-sculpted cat paw print (pad + 4 cute toe beans)
      float pawMask(vec2 p, float s) {
        vec2 q = p / max(s, 1e-4);
        float pad = smoothstep(0.46, 0.24, length(vec2(q.x * 0.86, (q.y + 0.20) * 1.12)));
        float t1 = smoothstep(0.24, 0.10, length(q - vec2(-0.50,  0.14)));
        float t2 = smoothstep(0.25, 0.10, length(q - vec2(-0.19,  0.42)));
        float t3 = smoothstep(0.25, 0.10, length(q - vec2( 0.19,  0.42)));
        float t4 = smoothstep(0.24, 0.10, length(q - vec2( 0.50,  0.14)));
        return clamp(max(pad, max(max(t1, t2), max(t3, t4))), 0.0, 1.0);
      }

      // Plump glossy micro-heart
      float heartMask(vec2 p, float s) {
        vec2 q = p / max(s, 1e-4);
        q.y -= 0.12;
        q.x = abs(q.x);
        float d = length(q - vec2(0.26, 0.24)) - 0.34;
        float tip = length(q - vec2(0.0, -0.32)) - 0.28;
        float body = smoothstep(0.08, -0.06, min(d, length(vec2(q.x * 1.25, q.y + 0.06)) - 0.42));
        float pinch = smoothstep(0.06, -0.08, q.y - 0.22 - sqrt(max(0.18 - q.x * q.x, 0.0)) + 0.32);
        return clamp(max(body * pinch, smoothstep(0.10, -0.06, tip) * 0.6), 0.0, 1.0);
      }

      // Tapered botanical flower petal
      float petalMask(vec2 p, float s) {
        vec2 q = p / max(s, 1e-4);
        float d = length(vec2(q.x * 1.75, q.y * 0.92 - 0.12 * q.x * q.x));
        return smoothstep(0.62, 0.28, d);
      }

      // Faceted diamond shard
      float diamondMask(vec2 p, float s) {
        vec2 q = abs(p) / max(s, 1e-4);
        float d = q.x * 1.35 + q.y * 0.85;
        return smoothstep(0.76, 0.32, d);
      }

      // Polar repetition cell helper -> returns vec3(localX, localY, sectorId)
      vec3 polarCell(vec2 p, float rOrbit, float count, float rotOff) {
        float a = atan(p.y, p.x) + rotOff;
        float stepA = TAU / count;
        float id = floor((a + stepA * 0.5) / stepA);
        float ca = id * stepA;
        vec2 center = vec2(cos(ca), sin(ca)) * rOrbit;
        vec2 diff = p - center;
        // Align local Y radially outward, local X tangentially
        vec2 radDir = vec2(cos(ca), sin(ca));
        vec2 tanDir = vec2(-radDir.y, radDir.x);
        return vec3(dot(diff, tanDir), dot(diff, radDir), mod(id + count * 4.0, count));
      }

      vec3 rainbowPrism(float t) {
        return 0.62 + 0.38 * cos(TAU * (t + vec3(0.0, 0.33, 0.67)));
      }

      void main() {
        // Strict view-space front/back split for true 3D wrapping Saturn rings (zero sorting seam!)
        if (uDepthPass < -0.5 && vRelZ > 0.0) discard;
        if (uDepthPass >  0.5 && vRelZ <= 0.0) discard;

        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        float a = atan(p.y, p.x);

        vec3 col = uColor;
        float alpha = 0.0;
        float bright = 0.0;

        if (uMode > 0.5) {
          // =========================================================================
          // MODE 1: TRUE-3D DUAL CROSSING ORBITING SATURN RINGS
          //   uRingVariant < 0.5 -> Ring A: Wide sculpted Saturn dust belt + Cassini gap + theme motifs
          //   uRingVariant > 0.5 -> Ring B: Sleek agile counter-swirl ribbon + reverse comet tail + jewel beads
          // Strictly r in [0.58, 0.99] so inner hole completely clears the 3D card!
          // =========================================================================
          float holeMask = smoothstep(0.56, 0.61, r) * smoothstep(1.0, 0.94, r);
          if (holeMask < 0.004) discard;

          if (uRingVariant > 0.5) {
            // --- RING B (副灵动交叉流光环): Sleek twin braided filaments + reverse comet + jewel beads ---
            float warpB = 0.018 * cos(a * 3.0 + uTime * 0.48) - 0.012 * sin(a * 2.0 - uTime * 0.36);
            float rwB = r + warpB;

            // Twin slender sculpted braided light filaments with organic pinch & swell
            float wSilA = 0.022 + 0.014 * sin(a * 2.0 + uTime * 0.62);
            float wSilB = 0.016 + 0.010 * cos(a * 3.0 - uTime * 0.54 + 1.2);
            float track1 = exp(-pow((rwB - 0.775) / wSilA, 2.0)) * (0.58 + 0.42 * sin(a * 4.0 + uTime * 0.9));
            float track2 = exp(-pow((rwB - 0.848) / wSilB, 2.0)) * (0.50 + 0.50 * cos(a * 3.0 - uTime * 0.75));
            float fineCore = smoothstep(0.009, 0.002, abs(rwB - 0.775)) * 0.78
                           + smoothstep(0.007, 0.002, abs(rwB - 0.855)) * 0.52;

            // Fast reverse-orbiting luminous comet ribbon with blazing head & wispy tail!
            float revComet = fract((-a + uTime * 0.66) / TAU);
            float revTail = smoothstep(0.04, 0.62, revComet) * smoothstep(1.0, 0.91, revComet);
            float revHead = exp(-pow((revComet - 0.91) / 0.035, 2.0));
            float cometRibbon = exp(-pow((rwB - 0.812) / 0.024, 2.0)) * (revTail * 0.86 + revHead * 1.15);

            // Second opposing comet sliver for continuous asymmetrical sparkle
            float revComet2 = fract((-a + uTime * 0.66 + PI) / TAU);
            float revTail2 = smoothstep(0.18, 0.75, revComet2) * smoothstep(1.0, 0.88, revComet2);
            float cometRibbon2 = exp(-pow((rwB - 0.735) / 0.016, 2.0)) * revTail2 * 0.68;

            // Delicate orbiting jewel bead chain + twinkling 4-point star sparkles (counter-rotating!)
            vec3 cBead = polarCell(p, 0.812, 22.0, uTime * 0.34);
            float bead = smoothstep(0.025, 0.008, length(cBead.xy)) * (0.55 + 0.45 * sin(uTime * 3.2 + cBead.z * 1.7));
            vec3 cSpark = polarCell(p, 0.862, 8.0, uTime * 0.44);
            float sp4 = star4(cSpark.xy, 0.068 + 0.014 * sin(uTime * 3.6 + cSpark.z));

            float ringBBase = track1 * 0.72 + track2 * 0.56 + fineCore + cometRibbon + cometRibbon2;
            float ringBElem = max(bead * 0.86, sp4 * 0.98);

            // Contrasting accent-forward jewel palette (uColorC + uColorB with uColor glow)
            float gMixB = 0.5 + 0.5 * cos(a * 2.0 + uTime * 0.68);
            col = mix(uColorB, uColorC, 0.35 + gMixB * 0.52);
            col = mix(col, uColor, clamp(track2 * 0.38, 0.0, 0.42));
            col = mix(col, vec3(1.0, 0.98, 1.0), clamp(revHead * 0.75 + sp4 * 0.55, 0.0, 0.85));
            bright = cometRibbon * 0.34 + sp4 * 0.38 + fineCore * 0.24;
            alpha = clamp((ringBBase * 0.78 + ringBElem * 0.94) * holeMask, 0.0, 1.0);
          } else {
            // --- RING A (主宽带土星环): Sculpted wide dust belt + Cassini gap + theme elements ---
            float warp = 0.022 * sin(a * 2.0 - uTime * 0.35) + 0.013 * cos(a * 3.0 + uTime * 0.25) + 0.008 * sin(a * 5.0 + 0.6);
            float rw = r + warp;

            // Inner sculpted wide Saturn ribbon (r ~ 0.63..0.75) with bold thick-to-thin taper
            float wInner = 0.048 + 0.026 * sin(a * 2.0 + 0.8 - uTime * 0.45);
            float dInner = (rw - 0.688) / wInner;
            float innerBand = exp(-(dInner * dInner)) * (0.48 + 0.52 * sin(a * 3.0 - uTime * 0.65 + rw * 20.0));

            // Cassini Division dark gap around r ~ 0.768 (sharp planetary division!)
            float cassini = 1.0 - 0.88 * exp(-pow((rw - 0.768) / 0.020, 2.0));

            // Outer main wide Saturn dust belt (r ~ 0.78..0.93) with braided ringlets & dusty pebble clumps
            float wOuter = 0.062 + 0.030 * cos(a * 2.0 - uTime * 0.32 + 0.5);
            float dOuter = (rw - 0.850) / wOuter;
            float outerBand = exp(-(dOuter * dOuter));
            float ringlets = 0.52 + 0.48 * sin(rw * 145.0 + sin(a * 4.0) * 2.0);
            float dustGrain = 0.65 + 0.35 * hash21(floor(vec2(a * 36.0, rw * 78.0)));
            float clumps = 0.62 + 0.38 * sin(a * 7.0 - uTime * 0.4 + sin(a * 11.0));

            // Asymmetric glowing comet ribbon arc sweeping swiftly along the belt
            float cometPhase = fract((a + uTime * 0.48) / TAU);
            float cometTail = smoothstep(0.0, 0.52, cometPhase) * smoothstep(1.0, 0.88, cometPhase);
            float cometArc = exp(-pow((rw - 0.828) / 0.024, 2.0)) * cometTail;

            // Secondary opposing broken wispy arc on inner track
            float wispPhase = fract((-a + uTime * 0.34 + 1.9) / TAU);
            float wispTail = smoothstep(0.12, 0.70, wispPhase) * smoothstep(0.98, 0.84, wispPhase);
            float wispArc = exp(-pow((rw - 0.665) / 0.016, 2.0)) * wispTail;

            // Fine crisp jewel hairline rim inside the wide dusty belt
            float crispEdge = smoothstep(0.011, 0.002, abs(rw - 0.735)) * (0.45 + 0.55 * cometTail)
                            + smoothstep(0.009, 0.002, abs(rw - 0.896)) * (0.40 + 0.60 * wispTail);

            float saturnBase = (innerBand * 0.58 + outerBand * ringlets * dustGrain * clumps * 0.78) * cassini
                             + cometArc * 0.72 + wispArc * 0.54 + crispEdge * 0.64;

            // Heterogeneous orbiting theme elements embedded inside the Saturn ring!
            float elem = 0.0;
            float elemAccent = 0.0;
            if (uStyle < 0.5) {
              vec3 c1 = polarCell(p, 0.848, 10.0, -uTime * 0.22);
              float s1 = star4(c1.xy, 0.072 + 0.018 * sin(c1.z * 2.1 + uTime * 2.5));
              vec3 c2 = polarCell(p, 0.688, 14.0, uTime * 0.30);
              float d2 = diamondMask(rot2(c2.z * 0.7) * c2.xy, 0.042);
              elem = max(s1 * 0.96, d2 * 0.88);
              elemAccent = s1;
            } else if (uStyle < 1.5) {
              vec3 c1 = polarCell(p, 0.850, 12.0, -uTime * 0.20);
              float pt = petalMask(rot2(0.55 + sin(c1.z) * 0.3) * c1.xy, 0.074);
              vec3 c2 = polarCell(p, 0.688, 16.0, uTime * 0.26);
              float pearl = smoothstep(0.030, 0.010, length(c2.xy));
              elem = max(pt * 0.98, pearl * 0.92);
              elemAccent = pearl;
            } else if (uStyle < 2.5) {
              vec3 c1 = polarCell(p, 0.845, 8.0, -uTime * 0.18);
              float moonOuter = smoothstep(0.058, 0.034, length(c1.xy));
              float moonCut = smoothstep(0.046, 0.028, length(c1.xy - vec2(0.020, 0.012)));
              float miniMoon = clamp(moonOuter - moonCut * 0.90, 0.0, 1.0);
              vec3 c2 = polarCell(p, 0.692, 14.0, uTime * 0.28);
              float starDot = star4(c2.xy, 0.050);
              elem = max(miniMoon * 1.0, starDot * 0.86);
              elemAccent = miniMoon;
            } else if (uStyle < 3.5) {
              vec3 c1 = polarCell(p, 0.848, 12.0, -uTime * 0.24);
              float shard = diamondMask(rot2(0.42 * sin(c1.z * 1.7)) * c1.xy, 0.068);
              vec3 c2 = polarCell(p, 0.690, 14.0, uTime * 0.34);
              float glint = star4(c2.xy, 0.058);
              elem = max(shard * 0.98, glint * 0.92);
              elemAccent = glint;
            } else if (uStyle < 4.5) {
              vec3 c1 = polarCell(p, 0.848, 10.0, -uTime * 0.20);
              float isPaw = step(0.5, mod(c1.z, 2.0));
              float motif = mix(heartMask(c1.xy, 0.064), pawMask(c1.xy, 0.066), isPaw);
              vec3 c2 = polarCell(p, 0.692, 16.0, uTime * 0.26);
              float puff = smoothstep(0.032, 0.010, length(c2.xy));
              elem = max(motif * 1.0, puff * 0.84);
              elemAccent = motif;
            } else {
              vec3 c1 = polarCell(p, 0.848, 12.0, -uTime * 0.24);
              float sunGem = max(diamondMask(c1.xy, 0.062), star4(c1.xy, 0.068) * 0.86);
              vec3 c2 = polarCell(p, 0.692, 14.0, uTime * 0.30);
              float mote = smoothstep(0.030, 0.008, length(c2.xy));
              elem = max(sunGem * 0.98, mote * 0.88);
              elemAccent = sunGem;
            }

            float gradMix = 0.5 + 0.5 * sin(a * 2.0 - uTime * 0.55 + rw * 5.0);
            col = mix(uColor, uColorB, gradMix * 0.58);
            col = mix(col, uColorC, clamp(cometArc * 0.65 + elemAccent * 0.72, 0.0, 0.88));
            bright = cometArc * 0.26 + elem * 0.32 + crispEdge * 0.20;
            alpha = clamp((saturnBase * 0.84 + elem * 0.96) * holeMask, 0.0, 1.0);
          }

          // Front-of-card gentle transparency veil + cat-face zone protection so front arcs NEVER obscure cat eyes!
          if (uDepthPass > 0.5) {
            float edgeRich = smoothstep(0.5, 3.8, abs(vViewXY.x));
            float faceZone = smoothstep(3.1, 1.3, abs(vViewXY.x)) * smoothstep(-0.65, 0.65, vViewXY.y);
            alpha *= mix(0.56, 0.96, edgeRich) * (1.0 - faceZone * 0.56);
          } else if (uDepthPass < -0.5) {
            alpha *= 0.86;
          }
        } else if (uLayerIdx > 1.5) {
          // =========================================================================
          // MODE 0 / LAYER 2: OUTER ETHEREAL CORONA (UR & Prism Crystal Grandeur)
          // Wide wispy irregular outer ring + floating constellation motes
          // =========================================================================
          float warp = 0.018 * sin(a * 3.0 + uTime * 0.30) + 0.010 * cos(a * 5.0 - uTime * 0.22);
          float rw = r + warp;
          float bandW = 0.055 + 0.022 * sin(a * 2.0 - uTime * 0.42);
          float outerMist = exp(-pow((rw - 0.84) / bandW, 2.0)) * (0.48 + 0.52 * sin(a * 3.0 + uTime * 0.45));
          float fineArc = smoothstep(0.011, 0.002, abs(rw - 0.905)) * smoothstep(0.1, 0.85, 0.5 + 0.5 * sin(a * 2.0 - uTime * 0.5));
          vec3 cStar = polarCell(p, 0.885, 12.0, uTime * 0.14);
          float spark = star4(cStar.xy, 0.044) * (0.45 + 0.55 * sin(uTime * 2.6 + cStar.z * 1.9));

          col = mix(uColorB, uColorC, 0.5 + 0.5 * sin(a * 2.0 + uTime * 0.35));
          col = mix(col, vec3(1.0, 0.98, 1.0), spark * 0.45);
          bright = spark * 0.32 + fineArc * 0.24;
          alpha = clamp((outerMist * 0.48 + fineArc * 0.55 + spark * 0.72) * smoothstep(1.0, 0.92, r), 0.0, 1.0);
        } else {
          // =========================================================================
          // MODE 0 / LAYER 0: BACK EMBLEM HALO (6 Distinct Sculpted Themes with
          // wide variable ribbons, interlocking Hexagrams, lace petals, moons,
          // snowflakes, cat paws, sunbursts — protruding cleanly outside card edges!)
          // =========================================================================
          vec2 pSlow = rot2(uTime * 0.12) * p;
          vec2 pCounter = rot2(-uTime * 0.16) * p;

          if (uStyle < 0.5) {
            // --- 0. 星轨六芒星盘 (Astrolabe Hexagram) ---
            // Bold double-lined interlocking Hexagram (六芒星): circumradius R = 0.79 * 1.1547 = 0.91 -> all 6 spears protrude heroically outside card!
            float triA = sdEqTri(pSlow, 0.79);
            float triB = sdEqTri(vec2(pSlow.x, -pSlow.y), 0.79);
            float hexLine = smoothstep(0.020, 0.004, abs(triA)) + smoothstep(0.020, 0.004, abs(triB));
            float hexInner = smoothstep(0.011, 0.003, abs(triA + 0.048)) + smoothstep(0.011, 0.003, abs(triB + 0.048));
            float hexGlow = (exp(-pow(triA / 0.046, 2.0)) + exp(-pow(triB / 0.046, 2.0))) * 0.42;

            // Wide variable-width cosmic astrolabe ribbon + precision degree ticks
            float wBand = 0.052 + 0.022 * sin(a * 3.0 + uTime * 0.5);
            float wideBand = exp(-pow((r - 0.76) / wBand, 2.0)) * (0.55 + 0.45 * cos(a * 2.0 - uTime * 0.4));
            float innerTrack = smoothstep(0.013, 0.003, abs(r - 0.67));
            float outerTrack = smoothstep(0.016, 0.003, abs(r - 0.865)) * (0.55 + 0.45 * sin(a * 6.0 + uTime * 0.8));
            float ticks = smoothstep(0.82, 0.96, cos(a * 36.0 + uTime * 0.25)) * smoothstep(0.038, 0.008, abs(r - 0.818));

            // 6 glowing jewel seals & 4-point stars right on the 6 Hexagram vertices (r = 0.91)!
            vec3 cVert = polarCell(pSlow, 0.905, 6.0, PI * 0.5);
            float vertRing = smoothstep(0.012, 0.003, abs(length(cVert.xy) - 0.052));
            float vertStar = star4(cVert.xy, 0.082);

            float pat = clamp(hexLine * 0.96 + hexInner * 0.55 + hexGlow + wideBand * 0.58 + innerTrack * 0.48 + outerTrack * 0.62 + ticks * 0.48 + vertRing * 0.85 + vertStar * 0.96, 0.0, 1.0);
            col = mix(uColor, uColorB, 0.5 + 0.5 * sin(a * 2.0 + r * 4.0 - uTime * 0.4));
            col = mix(col, uColorC, clamp(hexLine * 0.64 + vertStar * 0.78 + vertRing * 0.6 + ticks * 0.5, 0.0, 0.92));
            bright = hexLine * 0.30 + vertStar * 0.38;
            alpha = pat * smoothstep(1.0, 0.94, r);
          } else if (uStyle < 1.5) {
            // --- 1. 花瓣蕾丝环 (Petal Lace Crown — Sakura & Peach Ribbon) ---
            float aRot = atan(pSlow.y, pSlow.x);
            // 6-petal undulating lace wave ribbon with thick luminous silk body + crisp scalloped edge
            float wave1 = 0.785 + 0.086 * cos(aRot * 6.0);
            float wave2 = 0.745 - 0.068 * cos(aRot * 6.0);
            float silkBand = exp(-pow((r - wave1) / 0.052, 2.0)) * 0.78 + exp(-pow((r - wave2) / 0.036, 2.0)) * 0.62;
            float laceEdge1 = smoothstep(0.018, 0.003, abs(r - wave1));
            float laceEdge2 = smoothstep(0.013, 0.003, abs(r - wave2));
            // Sculpted blossoms + lace pearls
            vec3 cPet = polarCell(pSlow, 0.872, 6.0, 0.0);
            float blossom = petalMask(cPet.xy, 0.115);
            vec3 cMid = polarCell(pCounter, 0.750, 12.0, PI / 12.0);
            float pearl = smoothstep(0.032, 0.010, length(cMid.xy));
            float tinyStar = star4(cPet.xy - vec2(0.0, 0.045), 0.058);

            float pat = clamp(silkBand * 0.78 + laceEdge1 * 0.90 + laceEdge2 * 0.60 + blossom * 0.94 + pearl * 0.82 + tinyStar * 0.84, 0.0, 1.0);
            col = mix(uColor, uColorC, 0.35 + 0.45 * smoothstep(0.66, 0.90, r));
            col = mix(col, uColorB, clamp(tinyStar * 0.72 + pearl * 0.55, 0.0, 0.80));
            bright = laceEdge1 * 0.22 + tinyStar * 0.32;
            alpha = pat * smoothstep(1.0, 0.94, r);
          } else if (uStyle < 2.5) {
            // --- 2. 月相六芒星环 (Lunar Crescent Hexagram — Moonlight) ---
            // Sweeping asymmetric glowing crescent arc wrapping left/top side!
            float cOuter = smoothstep(0.905, 0.860, length(p - vec2(-0.04, 0.02)));
            float cInner = smoothstep(0.765, 0.710, length(p - vec2(0.11, -0.05)));
            float crescent = clamp(cOuter - cInner, 0.0, 1.0) * smoothstep(0.60, 0.74, r);
            float crescentRim = smoothstep(0.018, 0.003, abs(length(p - vec2(-0.04, 0.02)) - 0.885)) * smoothstep(0.70, 0.80, length(p - vec2(0.11, -0.05)));

            // Full-scale counter-rotating arcane Hexagram (R = 0.77 * 1.1547 = 0.89 -> all 6 spears visible outside card!)
            float triA = sdEqTri(pCounter, 0.77);
            float triB = sdEqTri(vec2(pCounter.x, -pCounter.y), 0.77);
            float hexLine = (smoothstep(0.016, 0.003, abs(triA)) + smoothstep(0.016, 0.003, abs(triB))) * 0.86;
            float hexGlow = (exp(-pow(triA / 0.040, 2.0)) + exp(-pow(triB / 0.040, 2.0))) * 0.32;

            // Broken moonlit mist belt + 8 lunar phase beads
            float mistBand = exp(-pow((r - 0.77) / 0.052, 2.0)) * (0.48 + 0.52 * sin(a * 2.0 + 1.1 - uTime * 0.35));
            vec3 cOrb = polarCell(pSlow, 0.855, 8.0, 0.25);
            float orb = smoothstep(0.038, 0.014, length(cOrb.xy));
            float orbSpark = star4(cOrb.xy, 0.068);

            float pat = clamp(crescent * 0.80 + crescentRim * 0.90 + hexLine + hexGlow + mistBand * 0.58 + orb * 0.88 + orbSpark * 0.80, 0.0, 1.0);
            col = mix(uColor, uColorC, 0.45 + 0.55 * sin(a + uTime * 0.3));
            col = mix(col, uColorB, clamp(crescent * 0.78 + crescentRim * 0.85 + orbSpark * 0.65, 0.0, 0.92));
            bright = crescentRim * 0.32 + orbSpark * 0.30 + hexLine * 0.22;
            alpha = pat * smoothstep(1.0, 0.94, r);
          } else if (uStyle < 3.5) {
            // --- 3. 极光雪晶棱镜 (Aurora Snow Crystal) ---
            float aRot = atan(pSlow.y, pSlow.x);
            // 6 major crystalline snowflake spears + crystal V-branches reaching r = 0.95
            float fold6 = abs(mod(aRot + PI / 6.0, PI / 3.0) - PI / 6.0);
            float spearDist = r * sin(fold6);
            float majorSpear = smoothstep(0.024 * (1.05 - r * 0.6), 0.004, spearDist) * smoothstep(0.55, 0.66, r) * smoothstep(0.96, 0.88, r);
            float branch = smoothstep(0.016, 0.003, abs(spearDist - abs(r - 0.78) * 0.65)) * smoothstep(0.72, 0.78, r) * smoothstep(0.92, 0.85, r);
            // Full-scale 6-point hexagonal crystal Hexagram protruding outside card!
            float hexA = sdEqTri(pSlow, 0.76);
            float hexB = sdEqTri(vec2(pSlow.x, -pSlow.y), 0.76);
            float crystalFrame = (smoothstep(0.016, 0.003, abs(hexA)) + smoothstep(0.016, 0.003, abs(hexB))) * 0.82;

            // Shimmering wide aurora curtain band
            float auroraRipple = 0.755 + 0.030 * sin(aRot * 6.0 + uTime * 0.9);
            float auroraBand = exp(-pow((r - auroraRipple) / 0.058, 2.0)) * (0.55 + 0.45 * sin(a * 3.0 - uTime * 0.7));
            vec3 cDia = polarCell(pCounter, 0.85, 12.0, 0.0);
            float iceGem = diamondMask(cDia.xy, 0.058);

            float pat = clamp(auroraBand * 0.70 + majorSpear * 0.94 + branch * 0.82 + crystalFrame + iceGem * 0.90, 0.0, 1.0);
            col = mix(uColor, uColorB, 0.5 + 0.5 * sin(a * 2.0 + r * 5.0 - uTime * 0.65));
            col = mix(col, uColorC, clamp(majorSpear * 0.75 + branch * 0.70 + iceGem * 0.68, 0.0, 0.92));
            bright = majorSpear * 0.34 + iceGem * 0.28;
            alpha = pat * smoothstep(1.0, 0.94, r);
          } else if (uStyle < 4.5) {
            // --- 4. 云朵猫爪星环 (Cloudy Paw & Heart Halo — Strawberry / Plush / Macaron) ---
            float aRot = atan(pSlow.y, pSlow.x);
            // Plump 10-lobe scalloped cloud cushion wide band
            float cloudR = 0.765 + 0.052 * abs(sin(aRot * 5.0));
            float cloudBand = exp(-pow((r - cloudR) / 0.054, 2.0)) * 0.78;
            float cloudRim = smoothstep(0.018, 0.003, abs(r - (cloudR + 0.026))) * 0.88;
            float innerRibbon = exp(-pow((r - 0.675) / 0.026, 2.0)) * 0.56;

            // Crisp vivid sculpted cat paws & plump hearts crowning the outer orbit!
            vec3 cMotif = polarCell(pSlow, 0.865, 10.0, 0.0);
            float isPaw = step(0.5, mod(cMotif.z, 2.0));
            float cuteMotif = mix(heartMask(cMotif.xy, 0.082), pawMask(cMotif.xy, 0.084), isPaw);
            vec3 cDot = polarCell(pCounter, 0.745, 20.0, 0.0);
            float sugarPearl = smoothstep(0.025, 0.008, length(cDot.xy)) * (0.58 + 0.42 * sin(uTime * 2.2 + cDot.z));

            float pat = clamp(cloudBand + cloudRim + innerRibbon + cuteMotif * 1.0 + sugarPearl * 0.76, 0.0, 1.0);
            col = mix(uColor, uColorC, 0.35 + 0.45 * smoothstep(0.68, 0.88, r));
            col = mix(col, uColor * 0.92, clamp(cuteMotif * 0.75, 0.0, 0.85));
            col = mix(col, uColorB, clamp(sugarPearl * 0.65, 0.0, 0.72));
            bright = cloudRim * 0.18 + cuteMotif * 0.16;
            alpha = pat * smoothstep(1.0, 0.94, r);
          } else {
            // --- 5. 暖阳圣光神轮 (Sunburst Halo — Warm Room) ---
            float aRot = atan(pSlow.y, pSlow.x);
            // Alternating long & medium cathedral golden sunburst rays reaching r = 0.96
            float rayLong = pow(max(0.5 + 0.5 * cos(aRot * 12.0), 1e-4), 10.0) * smoothstep(0.58, 0.70, r) * smoothstep(0.97, 0.82, r);
            float rayMed  = pow(max(0.5 + 0.5 * cos(aRot * 12.0 + PI), 1e-4), 14.0) * smoothstep(0.60, 0.72, r) * smoothstep(0.89, 0.76, r);
            // Full-scale golden Sun-Hexagram filigree protruding cleanly around the card!
            float triA = sdEqTri(pCounter, 0.75);
            float triB = sdEqTri(vec2(pCounter.x, -pCounter.y), 0.75);
            float sunHex = (smoothstep(0.016, 0.003, abs(triA)) + smoothstep(0.016, 0.003, abs(triB))) * 0.88;
            // Warm wide amber dust belt
            float amberBand = exp(-pow((r - 0.745) / 0.058, 2.0)) * (0.65 + 0.35 * sin(a * 3.0 + uTime * 0.45));
            float ringRim = smoothstep(0.015, 0.003, abs(r - 0.805));
            vec3 cSun = polarCell(pSlow, 0.870, 12.0, 0.0);
            float sunMote = star4(cSun.xy, 0.060);

            float pat = clamp(amberBand * 0.72 + rayLong * 0.90 + rayMed * 0.66 + sunHex + ringRim * 0.76 + sunMote * 0.84, 0.0, 1.0);
            col = mix(uColor, uColorC, 0.40 + 0.40 * sin(a * 2.0 - uTime * 0.35));
            col = mix(col, uColorB, clamp(rayLong * 0.72 + sunHex * 0.65 + sunMote * 0.78, 0.0, 0.92));
            bright = rayLong * 0.32 + sunHex * 0.25;
            alpha = pat * smoothstep(1.0, 0.94, r);
          }
        }

        // =========================================================================
        // SPECIAL CRAFT OVERLAYS (real-time live switching with 0 shader recompile!)
        // =========================================================================
        if (uCraftType > 0.5 && alpha > 0.02) {
          if (uCraftType < 1.5) {
            // 1. 星碎闪卡 (Starlight Foil): sparkling micro-stars dancing along the halo
            vec3 cCraft = polarCell(p, clamp(r, 0.65, 0.92), 18.0, uTime * 0.42);
            float tw = 0.5 + 0.5 * sin(uTime * 4.5 + cCraft.z * 2.3 + r * 12.0);
            float sp = star4(cCraft.xy, 0.048) * tw;
            col = mix(col, vec3(1.0, 0.95, 0.76), sp * 0.68);
            bright += sp * 0.42;
            alpha = clamp(alpha + sp * 0.30 * smoothstep(0.55, 0.70, r) * smoothstep(1.0, 0.92, r), 0.0, 1.0);
          } else if (uCraftType < 2.5) {
            // 2. 虹彩镭射卡 (Holo Laser): flowing prismatic aurora diffraction sweep
            vec3 laser = rainbowPrism(a * 0.48 + r * 1.9 - uTime * 0.42);
            float sweep = pow(max(0.5 + 0.5 * sin(a * 2.0 + r * 6.0 - uTime * 1.8), 1e-4), 3.0);
            col = mix(col, laser, 0.42 + sweep * 0.34);
            bright += sweep * 0.30;
          } else {
            // 3. 碎钻折光卡 (Diamond Prism): faceted rainbow dispersion + crisp diamond fire
            vec3 prism = rainbowPrism(a * 0.75 - r * 2.6 + uTime * 0.38);
            vec3 cDia = polarCell(p, clamp(r, 0.64, 0.92), 16.0, -uTime * 0.36);
            float fire = star4(cDia.xy, 0.062) * pow(max(0.5 + 0.5 * sin(uTime * 5.2 + cDia.z * 3.1), 1e-4), 2.0);
            col = mix(col, prism, 0.48);
            col += mix(vec3(1.0), prism, 0.4) * fire * 0.65;
            bright += 0.16 + fire * 0.48;
            alpha = clamp(alpha + fire * 0.34 * smoothstep(0.55, 0.68, r) * smoothstep(1.0, 0.92, r), 0.0, 1.0);
          }
        }

        float finalAlpha = clamp(alpha * uOpacity, 0.0, 1.0);
        if (finalAlpha < 0.008) discard;
        gl_FragColor = vec4(col * (1.02 + bright), finalAlpha * 0.92);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
}

/**
 * Procedural 3D Dynamic Stage Sky Dome Shader:
 * Seamlessly transforms the entire 3D world environment with ZERO texture swaps & ZERO shader recompiles!
 *   uSsrBlend : 0..1 luminous twilight sky + diagonal Tyndall sunbeams (SSR / Holo Laser)
 *   uUrBlend  : 0..1 deep velvety royal cosmos + flowing multi-layer Aurora Curtains + twinkling stars + meteors (UR / Prism)
 *   uFlash    : 0..1 seismic full-sky flash pulse on Fake-out shatter (t=7.42s) & UR reveal (t=8.70s)
 */
export function createDynamicSkyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSsrBlend: { value: 0 },
      uUrBlend: { value: 0 },
      uFlash: { value: 0 },
      // Idle warm strawberry-milk studio palette
      uIdleTop: { value: new THREE.Color('#F8C4DC') },
      uIdleMid: { value: new THREE.Color('#FDDCEB') },
      uIdleLow: { value: new THREE.Color('#FEEAF3') },
      uIdleBot: { value: new THREE.Color('#EEBBD6') },
      // Theme-matched SSR luminous twilight palette
      uSsrTop: { value: new THREE.Color('#D482C8') },
      uSsrMid: { value: new THREE.Color('#FFA8C4') },
      uSsrLow: { value: new THREE.Color('#FFE2B8') },
      uSsrRay: { value: new THREE.Color('#FFF2C8') },
      // Theme-matched UR deep cosmos + dual aurora palette
      uUrTop: { value: new THREE.Color('#140B2A') },
      uUrMid: { value: new THREE.Color('#361750') },
      uUrLow: { value: new THREE.Color('#762C6A') },
      uAuroraA: { value: new THREE.Color('#FF5EB0') },
      uAuroraB: { value: new THREE.Color('#8E74FF') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalDir;
      void main() {
        vLocalDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSsrBlend;
      uniform float uUrBlend;
      uniform float uFlash;
      uniform vec3 uIdleTop;
      uniform vec3 uIdleMid;
      uniform vec3 uIdleLow;
      uniform vec3 uIdleBot;
      uniform vec3 uSsrTop;
      uniform vec3 uSsrMid;
      uniform vec3 uSsrLow;
      uniform vec3 uSsrRay;
      uniform vec3 uUrTop;
      uniform vec3 uUrMid;
      uniform vec3 uUrLow;
      uniform vec3 uAuroraA;
      uniform vec3 uAuroraB;

      varying vec3 vLocalDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Smooth 2D value noise for silky flowing aurora & twilight clouds
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      // Deterministic diagonal shooting star streak (100% reproducible for seek(t)!)
      float shootingStar(vec2 uv, float t, float period, float phase, vec2 origin, vec2 dir) {
        float cyc = mod(t + phase, period);
        float dur = 0.82;
        if (cyc > dur) return 0.0;
        float p = cyc / dur;
        vec2 head = origin + dir * (p * 0.95);
        vec2 rel = uv - head;
        vec2 dNorm = normalize(dir);
        vec2 perp = vec2(-dNorm.y, dNorm.x);
        float along = dot(rel, dNorm); // <= 0 behind head
        float across = abs(dot(rel, perp));
        float tailLen = 0.24;
        float inTail = smoothstep(-tailLen, 0.0, along) * smoothstep(0.012, -0.004, along);
        float core = exp(-across * 185.0) * inTail;
        float headGlow = exp(-dot(rel, rel) * 1400.0);
        float env = smoothstep(0.0, 0.14, p) * (1.0 - smoothstep(0.55, 1.0, p));
        return (core * 1.15 + headGlow * 1.65) * env;
      }

      void main() {
        vec3 d = normalize(vLocalDir);
        // Screen-tuned sky coordinates spanning camera's vertical & horizontal field of view
        float sy = clamp((d.y + 0.34) / 0.72, 0.0, 1.0);
        float sx = d.x / max(abs(d.z) + 0.22, 0.45);
        vec2 skyUV = vec2(sx, sy);

        // =====================================================================
        // 1. IDLE WARM STRAWBERRY-MILK STUDIO SKY (exact match with original!)
        // =====================================================================
        vec3 idleCol = mix(uIdleBot, uIdleLow, smoothstep(0.0, 0.28, sy));
        idleCol = mix(idleCol, uIdleMid, smoothstep(0.28, 0.64, sy));
        idleCol = mix(idleCol, uIdleTop, smoothstep(0.64, 1.0, sy));

        // Dreamy studio center sun + lavender right puff + peach left glow
        float sunD = length((skyUV - vec2(0.0, 0.58)) * vec2(1.0, 1.15));
        idleCol += vec3(0.18, 0.14, 0.16) * exp(-sunD * sunD * 3.8);
        float lavD = length(skyUV - vec2(0.46, 0.78));
        idleCol = mix(idleCol, vec3(0.66, 0.50, 0.96), exp(-lavD * lavD * 5.2) * 0.24);
        float pchD = length(skyUV - vec2(-0.46, 0.72));
        idleCol = mix(idleCol, vec3(0.98, 0.66, 0.58), exp(-pchD * pchD * 5.5) * 0.18);

        // Subtle floating pastel bokeh circles in idle studio air
        float bk1 = smoothstep(0.11, 0.01, length(skyUV - vec2(-0.48, 0.76 + sin(uTime * 0.28) * 0.02)));
        float bk2 = smoothstep(0.13, 0.01, length(skyUV - vec2( 0.44, 0.72 + cos(uTime * 0.24) * 0.02)));
        float bk3 = smoothstep(0.09, 0.01, length(skyUV - vec2( 0.32, 0.48 + sin(uTime * 0.31) * 0.02)));
        idleCol += vec3(0.14, 0.12, 0.14) * (bk1 * 0.45 + bk2 * 0.40 + bk3 * 0.35);

        vec3 col = idleCol;

        // =====================================================================
        // 2. SSR LUMINOUS TWILIGHT & TYNDALL SUNBEAMS (warm, bright, radiant!)
        // =====================================================================
        if (uSsrBlend > 0.005) {
          vec3 ssrSky = mix(uSsrLow, uSsrMid, smoothstep(0.08, 0.56, sy));
          ssrSky = mix(ssrSky, uSsrTop, smoothstep(0.56, 1.0, sy));

          // Soft warm twilight cloud strata drifting gently
          float cl = vnoise(vec2(sx * 3.2 - uTime * 0.06, sy * 4.5)) * 0.6
                   + vnoise(vec2(sx * 6.5 + uTime * 0.04, sy * 7.0)) * 0.4;
          ssrSky = mix(ssrSky, uSsrLow * 1.12, smoothstep(0.42, 0.85, cl) * smoothstep(0.15, 0.75, sy) * 0.28);

          // Diagonal Tyndall sunbeams fanning softly from upper sky
          float beamCoord = sx * 4.6 + (1.0 - sy) * 2.2 - uTime * 0.12;
          float ray1 = pow(max(0.5 + 0.5 * sin(beamCoord * 3.2), 1e-4), 5.0);
          float ray2 = pow(max(0.5 + 0.5 * sin(beamCoord * 5.8 + 1.4), 1e-4), 7.0);
          float rayMask = smoothstep(0.18, 0.88, sy) * exp(-sx * sx * 1.35);
          ssrSky += uSsrRay * (ray1 * 0.24 + ray2 * 0.16) * rayMask;

          // Radiant warm horizon sunset bloom
          float hor = exp(-pow((sy - 0.24) * 3.6, 2.0));
          ssrSky += uSsrRay * hor * 0.16;

          col = mix(col, ssrSky, clamp(uSsrBlend, 0.0, 1.0));
        }

        // =====================================================================
        // 3. UR DEEP ROYAL COSMOS + FLOWING AURORA CURTAINS + SHOOTING STARS!
        // =====================================================================
        if (uUrBlend > 0.005) {
          vec3 urSky = mix(uUrLow, uUrMid, smoothstep(0.04, 0.48, sy));
          urSky = mix(urSky, uUrTop, smoothstep(0.48, 0.98, sy));

          // Swirling deep cosmic nebula glow behind the central card
          float neb1 = vnoise(vec2(sx * 2.6 + uTime * 0.04, sy * 3.2 - uTime * 0.03));
          float neb2 = vnoise(vec2(sx * 5.2 - uTime * 0.05, sy * 5.4 + neb1 * 1.4));
          float nebGlow = smoothstep(0.32, 0.88, neb1 * 0.55 + neb2 * 0.45) * smoothstep(0.06, 0.65, sy);
          urSky += mix(uAuroraA, uAuroraB, neb2) * nebGlow * 0.26;

          // Dual undulating vertical-curtain Aurora Borealis ribbons across upper cosmos!
          float waveA = 0.62 + 0.11 * sin(sx * 3.6 + uTime * 0.42) + 0.05 * cos(sx * 7.2 - uTime * 0.30);
          float distA = sy - waveA;
          // Sharp luminous bottom fold fading smoothly upward like real atmospheric aurora curtains!
          float curtainA = smoothstep(-0.06, 0.015, distA) * exp(-max(distA, 0.0) * 5.4);
          float streaksA = 0.52 + 0.48 * sin(sx * 24.0 + uTime * 0.9 + neb1 * 4.5);
          urSky += uAuroraA * curtainA * streaksA * 0.72 * (0.55 + 0.45 * exp(-sx * sx * 0.65));

          float waveB = 0.74 + 0.09 * cos(sx * 4.2 - uTime * 0.36 + 1.1) + 0.04 * sin(sx * 8.4 + uTime * 0.28);
          float distB = sy - waveB;
          float curtainB = smoothstep(-0.05, 0.015, distB) * exp(-max(distB, 0.0) * 6.2);
          float streaksB = 0.50 + 0.50 * cos(sx * 30.0 - uTime * 1.1 + neb2 * 4.0);
          urSky += uAuroraB * curtainB * streaksB * 0.66 * (0.50 + 0.50 * exp(-sx * sx * 0.55));

          // Multi-scale crisp twinkling cosmic starfield (zero boxy pixels!)
          vec2 stGrid1 = skyUV * vec2(34.0, 22.0);
          vec2 id1 = floor(stGrid1);
          vec2 f1 = fract(stGrid1) - 0.5;
          float h1 = hash21(id1);
          float starMask1 = step(0.84, h1);
          vec2 jitter1 = (vec2(hash21(id1 + 7.1), hash21(id1 + 19.3)) - 0.5) * 0.64;
          float sd1 = length(f1 - jitter1);
          float twinkle1 = 0.48 + 0.52 * sin(uTime * (2.0 + h1 * 3.5) + h1 * 42.0);
          float star1 = smoothstep(0.14, 0.01, sd1) * starMask1 * twinkle1;

          vec2 stGrid2 = skyUV * vec2(74.0, 48.0);
          vec2 id2 = floor(stGrid2);
          vec2 f2 = fract(stGrid2) - 0.5;
          float h2 = hash21(id2 + 53.7);
          float star2 = smoothstep(0.18, 0.02, length(f2)) * step(0.92, h2) * (0.5 + 0.5 * sin(uTime * 3.2 + h2 * 60.0));

          float upperStarFade = smoothstep(0.16, 0.45, sy);
          vec3 starCol = mix(vec3(1.0, 0.96, 1.0), mix(uAuroraA, uAuroraB, h1), 0.32);
          urSky += starCol * (star1 * 0.95 + star2 * 0.55) * upperStarFade;

          // 3 Staggered diagonal shooting stars streaking across the upper night sky!
          float m1 = shootingStar(skyUV, uTime, 3.6, 0.4, vec2(-0.55, 0.92), vec2(0.75, -0.34));
          float m2 = shootingStar(skyUV, uTime, 4.3, 2.1, vec2( 0.58, 0.88), vec2(-0.72, -0.30));
          float m3 = shootingStar(skyUV, uTime, 5.1, 3.4, vec2(-0.22, 0.96), vec2(0.66, -0.38));
          vec3 meteorCol = mix(vec3(1.0, 0.98, 1.0), uAuroraA, 0.25);
          urSky += meteorCol * (m1 + m2 + m3) * 0.95 * upperStarFade;

          // Subtle luminous horizon band where velvet floor meets cosmos
          float horGlow = exp(-pow((sy - 0.14) * 5.2, 2.0));
          urSky += mix(uAuroraA, uAuroraB, 0.5) * horGlow * 0.18;

          col = mix(col, urSky, clamp(uUrBlend, 0.0, 1.0));
        }

        // =====================================================================
        // 4. SEISMIC SKY-CRACK FLASH (Fake-out t=7.42s shatter & UR reveal!)
        // =====================================================================
        if (uFlash > 0.005) {
          float cDist = length((skyUV - vec2(0.0, 0.48)) * vec2(0.9, 1.15));
          float radial = exp(-cDist * cDist * 2.4);
          vec3 flashCol = mix(vec3(1.0, 0.95, 0.98), mix(uAuroraA, uAuroraB, 0.5), 0.35);
          col += flashCol * uFlash * (0.32 + radial * 0.65);
        }

        gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
}
