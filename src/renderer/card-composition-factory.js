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
