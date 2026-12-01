/**
 * CardEffectController — Manages dynamic per-card holographic effects,
 * rarity reveal rings/beams, UR cosmic star rings, and High/Medium/Low quality scaling.
 */

export const QUALITY_PRESETS = {
  high: {
    id: 'high',
    label: '高画质',
    maxPixelRatio: 2,
    bloomEnabled: true,
    bloomStrength: 0.11,
    particleScale: 1.0,
    shadowsEnabled: true,
    fxOpacity: 0.92,
    packShells: 10,
  },
  medium: {
    id: 'medium',
    label: '中画质',
    maxPixelRatio: 1.5,
    bloomEnabled: true,
    bloomStrength: 0.07,
    particleScale: 0.65,
    shadowsEnabled: true,
    fxOpacity: 0.78,
    packShells: 6,
  },
  low: {
    id: 'low',
    label: '省电低画质',
    maxPixelRatio: 1.0,
    bloomEnabled: false,
    bloomStrength: 0.0,
    particleScale: 0.38,
    shadowsEnabled: false,
    fxOpacity: 0.55,
    packShells: 4,
  },
};

export class CardEffectController {
  constructor(initialQuality = null) {
    this.quality = initialQuality || this.detectDefaultQuality();
  }

  detectDefaultQuality() {
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    if (isMobile && (cores <= 4 || mem <= 4)) return 'low';
    if (isMobile || cores <= 4) return 'medium';
    return 'high';
  }

  getPreset() {
    return QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.high;
  }

  setQuality(level) {
    if (QUALITY_PRESETS[level]) {
      this.quality = level;
    }
    return this.getPreset();
  }

  applyToRenderer(renderer, bloomPass, isRenderMode = false) {
    const preset = this.getPreset();
    if (renderer) {
      const targetPr = isRenderMode
        ? 1
        : Math.min(window.devicePixelRatio || 1, preset.maxPixelRatio);
      renderer.setPixelRatio(targetPr);
      renderer.shadowMap.enabled = preset.shadowsEnabled;
    }
    if (bloomPass) {
      bloomPass.enabled = preset.bloomEnabled;
      bloomPass.strength = preset.bloomStrength;
    }
    return preset;
  }
}
