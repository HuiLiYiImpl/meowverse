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
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float a = atan(p.y, p.x);

        float radius = mix(0.08, 0.94, uProgress);
        float thickness = mix(0.09, 0.035, uProgress);
        float dMain = (r - radius) / thickness;
        float dEcho = (r - radius * 0.80) / (thickness * 0.7);
        float mainRing = exp(-(dMain * dMain));
        float echoRing = exp(-(dEcho * dEcho)) * 0.45;
        float rays = 0.75 + 0.25 * sin(a * 16.0 + uProgress * 4.0);

        vec3 col = mix(uColorOuter, uColorInner, mainRing);
        col = mix(col, uColorAccent, echoRing * 0.55);

        float edgeFade = smoothstep(1.0, 0.85, r);
        float alpha = (mainRing * rays + echoRing) * edgeFade * uOpacity;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col * 1.12, alpha * 0.92);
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
 * Pastel rose-gold & cotton-candy star-ring halo behind UR/SSR cards after reveal.
 */
export function createStarRingHaloMaterial(tintHex = 0xff88bc) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(tintHex) },
      uOpacity: { value: 0 },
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
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float a = atan(p.y, p.x);

        float ring1 = smoothstep(0.026, 0.004, abs(r - 0.86));
        float ring2 = smoothstep(0.016, 0.003, abs(r - 0.79));
        float arc = 0.56 + 0.44 * sin(a * 2.0 + uTime * 0.85);
        float dGlow = (r - 0.835) * 13.0;
        float glow = exp(-(dGlow * dGlow)) * 0.42;

        float alpha = clamp((ring1 * arc + ring2 * 0.78 + glow) * uOpacity, 0.0, 1.0);
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(uColor * (1.02 + ring1 * 0.14), alpha * 0.86);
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
