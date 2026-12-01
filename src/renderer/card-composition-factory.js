/**
 * CardCompositionFactory — Deterministic Seeded 3D Card Appearance Generator.
 * Shared identically between Node.js server (at draw commit time) and browser client.
 * Zero AI / zero LLM dependencies: uses seeded Mulberry32 PRNG, compatibility weights,
 * Alpha bounding-box framing math, and local curated name lexicon.
 */

import { mulberry32, hashString, clamp } from '../prng.js';

export const CRAFT_VARIANTS = {
  foil_star: {
    id: 'foil_star',
    craftCode: 1,
    rank: 1,
    rate: 0.12,
    name: '星碎闪卡',
    shortName: '星碎闪',
    enName: 'STARLIGHT FOIL',
    icon: '✨',
    badgeColors: ['#FFD875', '#FF92C2'],
    glowColor: '#FFE08A',
  },
  holo_laser: {
    id: 'holo_laser',
    craftCode: 2,
    rank: 2,
    rate: 0.055,
    name: '虹彩镭射卡',
    shortName: '虹彩镭射',
    enName: 'RAINBOW LASER',
    icon: '🌈',
    badgeColors: ['#FF72BC', '#72E8FF', '#B686FF'],
    glowColor: '#7CEEFF',
  },
  prism_crystal: {
    id: 'prism_crystal',
    craftCode: 3,
    rank: 3,
    rate: 0.025,
    name: '碎钻折光卡',
    shortName: '碎钻折光',
    enName: 'DIAMOND PRISM',
    icon: '💎',
    badgeColors: ['#E8F7FF', '#B7D8FF', '#FFB8E6'],
    glowColor: '#D6F4FF',
  },
};

export const CRAFT_VARIANT_ORDER = ['foil_star', 'holo_laser', 'prism_crystal'];

export function getCraftVariantMeta(variantId) {
  if (!variantId || typeof variantId !== 'string') return null;
  return CRAFT_VARIANTS[variantId] || null;
}

export function getCraftRank(variantId) {
  return getCraftVariantMeta(variantId)?.rank || 0;
}

/**
 * 6 Distinct "Celestial Jewel & Saturn Ring" Halo Archetypes mapped across all 9 Card Backgrounds.
 * Style codes match `uStyle` in `createStarRingHaloMaterial()` (single Uber-Shader -> gl.linkProgram = 0!):
 *   0 = 星轨六芒星盘 (Astrolabe Hexagram)
 *   1 = 花瓣蕾丝环   (Petal Lace Crown)
 *   2 = 月相六芒星环 (Lunar Crescent Hexagram)
 *   3 = 极光雪晶棱镜 (Aurora Snow Crystal)
 *   4 = 云朵猫爪星环 (Cloudy Paw & Heart Halo)
 *   5 = 暖阳圣光神轮 (Sunburst Halo)
 */
export const HALO_THEMES = {
  'pink-nebula': {
    style: 0,
    name: '星轨六芒星盘',
    icon: '✡',
    primary: '#FF5FA8',
    secondary: '#9E78FF',
    accent: '#FFD882',
    saturnTilt: { x: 1.24, y: 0.08, z: -0.34 },
  },
  sakura: {
    style: 1,
    name: '樱花蕾丝环',
    icon: '🌸',
    primary: '#FF74B2',
    secondary: '#FFEAF5',
    accent: '#FF9FCE',
    saturnTilt: { x: 1.22, y: -0.06, z: 0.30 },
  },
  'peach-ribbon': {
    style: 1,
    name: '蜜桃蕾丝环',
    icon: '🍑',
    primary: '#FF9272',
    secondary: '#FFE2C2',
    accent: '#FF76AA',
    saturnTilt: { x: 1.20, y: 0.07, z: 0.34 },
  },
  moonlight: {
    style: 2,
    name: '月相六芒星环',
    icon: '🌙',
    primary: '#7870F2',
    secondary: '#E6E0FF',
    accent: '#B694FF',
    saturnTilt: { x: 1.25, y: -0.08, z: -0.30 },
  },
  aurora: {
    style: 3,
    name: '极光雪晶棱镜',
    icon: '❄️',
    primary: '#46D4F2',
    secondary: '#B284FF',
    accent: '#E8FCFF',
    saturnTilt: { x: 1.23, y: 0.07, z: -0.36 },
  },
  'strawberry-cloud': {
    style: 4,
    name: '草莓云爪星环',
    icon: '🐾',
    primary: '#FF66A6',
    secondary: '#FFF0F7',
    accent: '#FFA888',
    saturnTilt: { x: 1.21, y: -0.06, z: 0.28 },
  },
  'fluffy-plush': {
    style: 4,
    name: '绒绒云爪星环',
    icon: '🐾',
    primary: '#FF8EB6',
    secondary: '#FFF5EB',
    accent: '#FFD4A2',
    saturnTilt: { x: 1.21, y: 0.06, z: -0.26 },
  },
  'macaron-dream': {
    style: 4,
    name: '马卡龙云爪环',
    icon: '🐾',
    primary: '#FF7EC0',
    secondary: '#62E2CE',
    accent: '#C29EFF',
    saturnTilt: { x: 1.22, y: -0.07, z: 0.32 },
  },
  'warm-room': {
    style: 5,
    name: '暖阳圣光神轮',
    icon: '☀️',
    primary: '#F29E38',
    secondary: '#FFE69E',
    accent: '#FF7E5E',
    saturnTilt: { x: 1.24, y: 0.06, z: 0.32 },
  },
};

export function resolveHaloTheme(backgroundId) {
  return HALO_THEMES[backgroundId] || HALO_THEMES['pink-nebula'];
}

/**
 * Halo layer tier by rarity & craft variant:
 *   3 = UR or prism_crystal (Back Emblem + 3D Orbiting Saturn Ring + Outer Ethereal Corona)
 *   2 = SSR or holo_laser   (Back Emblem + 3D Orbiting Saturn Ring)
 *   1 = foil_star           (Lightweight 1-layer Starlight Halo)
 *   0 = Regular R / SR      (Clean, zero halo clutter)
 */
export function resolveHaloTier(rarity, craftCode = 0) {
  if (rarity === 'UR' || craftCode >= 3) return 3;
  if (rarity === 'SSR' || craftCode === 2) return 2;
  if (craftCode >= 1) return 1;
  return 0;
}

/**
 * Dynamic 3D Stage Environment Transformation Palettes (SSR Luminous Twilight + UR Deep Cosmos Aurora).
 * Mapped deterministically from the draw's Hero Card backgroundId so the entire 3D world matches the card!
 */
const ENV_PRESETS = {
  cosmic_rose: {
    id: 'cosmic_rose',
    ssr: {
      skyTop: '#D482C8', skyMid: '#FFA8C4', skyLow: '#FFE2B8', rayCol: '#FFF2C8',
      fog: '#F6C6D8', velvet: [1.02, 0.89, 0.89], sheen: '#FFE8F4', rim: '#FFB69A', keyTint: '#FFF0E2',
    },
    ur: {
      skyTop: '#140B2A', skyMid: '#361750', skyLow: '#762C6A', auroraA: '#FF5EB0', auroraB: '#8E74FF',
      fog: '#3C1B4E', velvet: [0.56, 0.35, 0.56], sheen: '#FFAEE0', rim: '#FF78CA', keyTint: '#FFE6F6',
    },
  },
  arctic_aurora: {
    id: 'arctic_aurora',
    ssr: {
      skyTop: '#82C2E6', skyMid: '#BCECF6', skyLow: '#F4E4FA', rayCol: '#E6FCFF',
      fog: '#D0ECF6', velvet: [0.88, 0.96, 1.02], sheen: '#E8FCFF', rim: '#84E4FF', keyTint: '#EEF8FF',
    },
    ur: {
      skyTop: '#08142A', skyMid: '#133252', skyLow: '#23546E', auroraA: '#3BE8D4', auroraB: '#9E7AFF',
      fog: '#1A3A54', velvet: [0.36, 0.54, 0.66], sheen: '#A4F6FF', rim: '#5CE8FF', keyTint: '#E2F8FF',
    },
  },
  lunar_midnight: {
    id: 'lunar_midnight',
    ssr: {
      skyTop: '#9286DF', skyMid: '#C8B6F6', skyLow: '#F8DCF4', rayCol: '#EFEAFF',
      fog: '#DACCF6', velvet: [0.90, 0.88, 1.04], sheen: '#EAE4FF', rim: '#B4A0FF', keyTint: '#F2EEFF',
    },
    ur: {
      skyTop: '#0C102E', skyMid: '#202460', skyLow: '#4B3D8C', auroraA: '#86A8FF', auroraB: '#D8B6FF',
      fog: '#282A64', velvet: [0.40, 0.42, 0.68], sheen: '#D8D4FF', rim: '#9CB4FF', keyTint: '#E8ECFF',
    },
  },
  golden_sanctuary: {
    id: 'golden_sanctuary',
    ssr: {
      skyTop: '#DE8E86', skyMid: '#FFBC92', skyLow: '#FFF0B8', rayCol: '#FFF4C4',
      fog: '#FCD4B8', velvet: [1.06, 0.92, 0.80], sheen: '#FFF0D0', rim: '#FFD084', keyTint: '#FFF4DA',
    },
    ur: {
      skyTop: '#200E24', skyMid: '#522042', skyLow: '#A44C58', auroraA: '#FFB862', auroraB: '#FF6EB0',
      fog: '#4C223C', velvet: [0.64, 0.40, 0.44], sheen: '#FFDEA8', rim: '#FFC278', keyTint: '#FFF0DC',
    },
  },
};

const BG_TO_ENV = {
  'pink-nebula': 'cosmic_rose',
  'strawberry-cloud': 'cosmic_rose',
  'fluffy-plush': 'cosmic_rose',
  'macaron-dream': 'cosmic_rose',
  aurora: 'arctic_aurora',
  moonlight: 'lunar_midnight',
  'warm-room': 'golden_sanctuary',
  'peach-ribbon': 'golden_sanctuary',
  sakura: 'golden_sanctuary',
};

export function resolveEnvTheme(backgroundId) {
  const key = BG_TO_ENV[backgroundId] || 'cosmic_rose';
  return ENV_PRESETS[key] || ENV_PRESETS.cosmic_rose;
}

/**
 * Independently roll a special craft finish across ANY rarity tier (R / SR / SSR / UR):
 * - prism_crystal (碎钻折光卡): 2.5%
 * - holo_laser    (虹彩镭射卡): 5.5%
 * - foil_star     (星碎闪卡)  : 12.0%
 * - total special craft chance: 20.0%
 */
export function rollCraftVariant(rngFn = null) {
  let r;
  if (typeof rngFn === 'function') {
    r = rngFn();
  } else if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    r = arr[0] / 4294967296;
  } else {
    r = Math.random();
  }
  if (r < CRAFT_VARIANTS.prism_crystal.rate) return 'prism_crystal';
  if (r < CRAFT_VARIANTS.prism_crystal.rate + CRAFT_VARIANTS.holo_laser.rate) return 'holo_laser';
  if (r < CRAFT_VARIANTS.prism_crystal.rate + CRAFT_VARIANTS.holo_laser.rate + CRAFT_VARIANTS.foil_star.rate) {
    return 'foil_star';
  }
  return null;
}

export class CardCompositionFactory {
  constructor({ backgrounds, templates, rarityConfig }) {
    this.backgrounds = Array.isArray(backgrounds?.backgrounds)
      ? backgrounds.backgrounds
      : Array.isArray(backgrounds)
        ? backgrounds
        : [];
    this.bgById = new Map(this.backgrounds.map((b) => [b.id, b]));
    this.templates = templates;
    this.rarityConfig = rarityConfig;
  }

  /**
   * Deterministic weighted pick using provided rng().
   */
  _weightedPick(items, weightFn, rng) {
    if (!items || items.length === 0) return null;
    const weights = items.map((it) => Math.max(0.01, Number(weightFn(it)) || 0.01));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rng() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  /**
   * Compute natural portrait transform & pop-out suitability strictly from Alpha bounding box.
   * Preserves ears, whiskers, paws, and tail without stretching or clipping!
   */
  computeSubjectTransform(alphaBBox, rarity) {
    const rSpec = this.rarityConfig.rarities[rarity] || this.rarityConfig.rarities.R;
    if (!alphaBBox || typeof alphaBBox.xMin !== 'number') {
      // Never assume rectangular pop-out without verified transparency metadata
      const hasAlpha = alphaBBox?.hasTransparency === true;
      const canPopout = Boolean(rSpec.allowBorderBreak && hasAlpha);
      return {
        scale: 1.0,
        x: 0,
        y: -0.02,
        canPopout,
        popoutMode: canPopout ? 'border-break' : 'float',
      };
    }

    const bw = Math.max(0.08, alphaBBox.xMax - alphaBBox.xMin);
    const bh = Math.max(0.08, alphaBBox.yMax - alphaBBox.yMin);
    const cx = (alphaBBox.xMin + alphaBBox.xMax) * 0.5;
    const cy = (alphaBBox.yMin + alphaBBox.yMax) * 0.5;

    // Fit subject harmoniously within card portrait safe window (~72% width, ~68% height)
    const targetW = rarity === 'UR' ? 0.78 : rarity === 'SSR' ? 0.74 : 0.70;
    const targetH = rarity === 'UR' ? 0.72 : rarity === 'SSR' ? 0.69 : 0.65;
    const rawScale = Math.min(targetW / bw, targetH / bh);
    const scale = Number(clamp(rawScale, 0.76, 1.24).toFixed(3));

    // Center horizontally around alpha centroid; place vertically with subtle headroom for top header & bottom plaque
    const x = Number(clamp((0.5 - cx) * 0.65, -0.14, 0.14).toFixed(3));
    const targetCenterY = 0.485; // slightly upper-middle so lower text plaque stays unobstructed
    const y = Number(clamp((targetCenterY - cy) * 0.60, -0.12, 0.10).toFixed(3));

    // Only trigger aggressive border-break foreground when alpha subject has clean transparent margins
    // (fits tightly-trimmed collector PNGs ~2-5% padding while still rejecting flat edge-clipped rectangles!)
    const hasCleanTopEdge = alphaBBox.yMin > 0.008;
    const hasGoodCoverage = bw >= 0.16 && bw <= 0.985 && bh >= 0.18 && bh <= 0.985;
    const hasAlpha = alphaBBox.hasTransparency !== false;
    const canPopout = Boolean(rSpec.allowBorderBreak && hasAlpha && hasCleanTopEdge && hasGoodCoverage);

    return {
      scale,
      x,
      y,
      canPopout,
      popoutMode: canPopout ? 'border-break' : 'float',
    };
  }

  /**
   * Generate a deterministic, stable Chinese name, title, description & playful stats
   * when the collector asset doesn't provide them (zero LLM, zero guessed breed!).
   */
  generateFallbackMeta(seed, rarity, stars, providedName = '') {
    const rng = mulberry32((seed ^ 0x45d9f3b) >>> 0);
    const lex = this.templates.nameLexicon;
    let name = (providedName || '').trim();
    // Filter out raw scraping/stock filenames (e.g. "Cat large resolution 2215x2089 PNG picture")
    const looksLikeRawFileTitle =
      !name ||
      /\b(png|jpg|jpeg|webp|picture|photo|image|resolution|transparent|clipart|download|kitten|cat)\b|\d{3,4}\s*[x×]\s*\d{3,4}/i.test(name) ||
      (!/[\u4e00-\u9fff]/.test(name) && name.length > 12);
    if (looksLikeRawFileTitle) {
      const pre = lex.prefixes[Math.floor(rng() * lex.prefixes.length)];
      const suf = lex.suffixes[Math.floor(rng() * lex.suffixes.length)];
      name = pre.length >= 2 && rng() > 0.45 ? pre : `${pre}${suf}`;
    }

    const titles = lex.titlesByRarity[rarity] || lex.titlesByRarity.R;
    const descs = lex.descsByRarity[rarity] || lex.descsByRarity.R;
    const title = titles[Math.floor(rng() * titles.length)];
    const desc = descs[Math.floor(rng() * descs.length)];

    const statBase = rarity === 'UR' ? 76 : rarity === 'SSR' ? 68 : rarity === 'SR' ? 58 : 48;
    const rollStat = () => Math.min(100, Math.round(statBase + rng() * (100 - statBase)));

    return {
      name,
      title,
      desc,
      stats: {
        cuteness: rollStat(),
        clinginess: rollStat(),
        appetite: rollStat(),
        chaos: Math.round(30 + rng() * 70),
      },
      starsLabel: '★'.repeat(clamp(stars || 1, 1, 5)),
    };
  }

  /**
   * Build a complete, deterministic, persistable card `appearance` configuration.
   * Same (seed, rarity, alphaBBox) ALWAYS produces the exact same visual card!
   */
  compose({
    seed,
    collectorId = '',
    rarity = 'R',
    stars = 1,
    alphaBBox = null,
    forcedBackgroundId = null,
    forcedVariantId = null,
  }) {
    const resolvedSeed = (Number(seed) || hashString(`${collectorId}:${rarity}:${stars}`)) >>> 0;
    const rng = mulberry32(resolvedSeed);
    const rSpec = this.rarityConfig.rarities[rarity] || this.rarityConfig.rarities.R;

    // 1. Background selection — ALL 9 backgrounds shared across ALL rarities, with gentle mood weights
    let bg = forcedBackgroundId ? this.bgById.get(forcedBackgroundId) : null;
    if (!bg) {
      bg = this._weightedPick(
        this.backgrounds,
        (candidate) => {
          let w = 1.0;
          // Gentle compatibility preference without excluding any background from any rarity!
          const sharedMat = candidate.materials.some((m) => rSpec.materials.includes(m));
          const sharedFx = candidate.effects.some((e) => rSpec.effects.includes(e));
          if (sharedMat) w += 0.35;
          if (sharedFx) w += 0.25;
          // Slightly favor darker rich backdrops for UR/SSR holo pop while keeping bright sakura/warm-room possible
          if ((rarity === 'UR' || rarity === 'SSR') && candidate.brightness <= 0.5) w += 0.25;
          return w;
        },
        rng
      ) || this.backgrounds[0];
    }

    // 2. Frame selection by rarity
    const framePool = rSpec.frames || ['silver_classic'];
    const frameId = framePool[Math.floor(rng() * framePool.length)];

    // 3. Compatible material finish (intersect background + rarity compatible finishes)
    const compatibleMats = rSpec.materials.filter((m) => bg?.materials?.includes(m));
    const matPool = compatibleMats.length > 0 ? compatibleMats : rSpec.materials;
    const materialId = matPool[Math.floor(rng() * matPool.length)] || 'pearl';

    // 4. Compatible ambient dynamic effect
    const compatibleFx = rSpec.effects.filter((e) => bg?.effects?.includes(e));
    const fxPool = compatibleFx.length > 0 ? compatibleFx : rSpec.effects;
    const effectId = fxPool[Math.floor(rng() * fxPool.length)] || 'star_dust';

    // 5. Subject transform & pop-out depth computed cleanly from Alpha bounding box
    const subjectTransform = this.computeSubjectTransform(alphaBBox, rarity);
    const depthMult = bg?.depthStrength ?? 0.9;

    const depth = {
      background: Number((rSpec.depth.background * depthMult).toFixed(3)),
      subject: Number(rSpec.depth.subject.toFixed(3)),
      foreground: Number((subjectTransform.canPopout ? rSpec.depth.foreground : rSpec.depth.subject + 0.04).toFixed(3)),
      effects: Number(rSpec.depth.effects.toFixed(3)),
      diff: Number(rSpec.depth.diff.toFixed(2)),
    };

    const matDef = this.templates.materials[materialId] || this.templates.materials.pearl;

    return {
      version: 1,
      seed: resolvedSeed,
      variantId: getCraftVariantMeta(forcedVariantId)?.id || null,
      backgroundId: bg?.id || 'galaxy',
      frameId,
      materialId,
      finishCode: matDef.finishCode,
      effectId,
      backId: 'meowverse_default',
      foil: Number(clamp(rSpec.foil * (matDef.foilBoost || 1.0), 0.15, 0.96).toFixed(2)),
      fxGlow: Number(rSpec.fxGlow.toFixed(2)),
      popoutStrength: subjectTransform.canPopout ? rSpec.popoutStrength : Math.min(0.28, rSpec.popoutStrength),
      subjectTransform,
      depth,
    };
  }

  /**
   * Resolve full PrismDeck Forge rendering configuration from a card record.
   */
  resolveRenderProfile(card) {
    const app = card.appearance || this.compose({
      seed: hashString(card.id || card.collectorId || 'meow'),
      collectorId: card.collectorId || card.id,
      rarity: card.rarity || 'R',
      stars: card.stars || 1,
      alphaBBox: card.alphaBBox || card.cutoutBBox || null,
    });
    // Map legacy V1/V2 dark background IDs smoothly to cute strawberry-pastel equivalents
    const legacyBgAlias = {
      galaxy: 'pink-nebula',
      forest: 'fluffy-plush',
      temple: 'peach-ribbon',
      ocean: 'macaron-dream',
      cyber: 'strawberry-cloud',
    };
    const resolvedBgId = legacyBgAlias[app.backgroundId] || app.backgroundId;
    const bg = this.bgById.get(resolvedBgId) || this.backgrounds[0];
    const frame = this.templates.frames[app.frameId] || this.templates.frames.silver_classic;
    const material = this.templates.materials[app.materialId] || this.templates.materials.pearl;
    const effect = this.templates.effects[app.effectId] || this.templates.effects.star_dust;
    const raritySpec = this.rarityConfig.rarities[card.rarity] || this.rarityConfig.rarities.R;
    const rawVariantId = card.variantId || app.variantId || null;
    const craftVariant =
      (rawVariantId && (this.templates.variants?.[rawVariantId] || getCraftVariantMeta(rawVariantId))) || null;

    return {
      appearance: app,
      background: bg,
      frame,
      material,
      effect,
      raritySpec,
      craftVariant,
      craftCode: craftVariant?.craftCode || 0,
    };
  }
}
