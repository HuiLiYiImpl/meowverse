/**
 * Web Audio API sound engine + real Wikimedia Commons cat meow & purr recordings.
 * Lazily unlocks AudioContext on first user gesture; handles mute and decode failures gracefully.
 */

const AUDIO_FILES = {
  meows: [
    'assets/audio/meow-1.ogg',
    'assets/audio/meow-2.ogg',
    'assets/audio/meow-3.ogg',
  ],
  purrs: [
    'assets/audio/purr-1.ogg',
    'assets/audio/purr-2.ogg',
  ],
};

export class AudioEngine {
  constructor(enabled = true) {
    this.enabled = enabled;
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.meowBuffers = [];
    this.purrBuffers = [];
    this._rawSamplesPromise = null;
    this._rawMeows = null;
    this._rawPurrs = null;
    this._loadingPromise = null;
    this._activePurr = null;
    this._lastScrubMs = 0;
  }

  /**
   * Prefetch raw OGG audio bytes on page load (no AudioContext gesture required),
   * so decoding is instantaneous once the first user gesture unlocks WebAudio.
   */
  prefetchSamples() {
    if (this._rawSamplesPromise) return this._rawSamplesPromise;
    const fetchList = async (paths) => {
      const out = [];
      for (const path of paths) {
        try {
          const resp = await fetch(path);
          if (!resp.ok) continue;
          out.push(await resp.arrayBuffer());
        } catch {
          // Graceful fallback handled by procedural synth
        }
      }
      return out;
    };
    this._rawSamplesPromise = Promise.all([
      fetchList(AUDIO_FILES.meows),
      fetchList(AUDIO_FILES.purrs),
    ]).then(([meows, purrs]) => {
      this._rawMeows = meows;
      this._rawPurrs = purrs;
      return { meows, purrs };
    });
    return this._rawSamplesPromise;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (this.master && this.ctx) {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(this.enabled ? 0.82 : 0.0001, now, 0.04);
    }
    if (!this.enabled) this.stopPurr();
  }

  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? 0.82 : 0.0001;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.16;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(2.0);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this._loadingPromise) {
      this._loadingPromise = this._preloadSamples();
    }
    return this.ctx;
  }

  async _preloadSamples() {
    if (!this.ctx) return;
    const raw = await this.prefetchSamples();
    const decodeRawList = async (rawList) => {
      const out = [];
      for (const arr of rawList || []) {
        try {
          const buf = await this.ctx.decodeAudioData(arr.slice(0));
          if (buf && buf.duration > 0.08) out.push(buf);
        } catch {
          // Graceful fallback handled by procedural synth
        }
      }
      return out;
    };
    const [meows, purrs] = await Promise.all([
      decodeRawList(raw.meows),
      decodeRawList(raw.purrs),
    ]);
    this.meowBuffers = meows;
    this.purrBuffers = purrs;
  }

  _createNoiseBuffer(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(1, len, sr);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  _ready() {
    if (!this.enabled) return false;
    const ctx = this.unlock();
    return Boolean(ctx && ctx.state !== 'closed');
  }

  /**
   * Short tactile foil crinkle burst during manual drag-to-tear.
   */
  playFoilScrub(progress = 0.5) {
    if (!this._ready()) return;
    const nowMs = performance.now();
    if (nowMs - this._lastScrubMs < 52) return;
    this._lastScrubMs = nowMs;

    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2400 + progress * 2200 + Math.random() * 700, t);
    bp.Q.value = 3.2;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1400;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.16, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);

    src.connect(bp);
    bp.connect(hp);
    hp.connect(gain);
    gain.connect(this.master);
    src.start(t, Math.random() * 0.9, 0.085);
  }

  /**
   * Realistic metallic mylar-paper foil booster pack tear (~1.15s).
   */
  playFoilTear() {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    // Layer 1: Continuous jagged tearing rip (high-pass + sweeping bandpass noise)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1900, t0);
    bp.frequency.exponentialRampToValueAtTime(4800, t0 + 0.45);
    bp.frequency.exponentialRampToValueAtTime(2700, t0 + 0.95);
    bp.frequency.exponentialRampToValueAtTime(5600, t0 + 1.15);
    bp.Q.value = 1.9;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(0.28, t0 + 0.06);
    gain.gain.setValueAtTime(0.24, t0 + 0.35);
    gain.gain.linearRampToValueAtTime(0.32, t0 + 0.72);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + 1.18);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.master);
    src.start(t0, 0, 1.2);

    // Layer 2: Micro-fiber snap impulses along jagged edge
    const snapTimes = [0.05, 0.14, 0.22, 0.34, 0.46, 0.58, 0.69, 0.81, 0.94, 1.04];
    for (let i = 0; i < snapTimes.length; i++) {
      const st = t0 + snapTimes[i];
      const s2 = ctx.createBufferSource();
      s2.buffer = this.noiseBuffer;
      const f2 = ctx.createBiquadFilter();
      f2.type = 'highpass';
      f2.frequency.value = 3600 + (i % 3) * 1100;
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.001, st);
      g2.gain.linearRampToValueAtTime(0.14 + (i === snapTimes.length - 1 ? 0.1 : 0), st + 0.008);
      g2.gain.exponentialRampToValueAtTime(0.001, st + 0.055);
      s2.connect(f2);
      f2.connect(g2);
      g2.connect(this.master);
      s2.start(st, (i * 0.17) % 1.4, 0.06);
    }

    // Layer 3: Subtle metallic foil resonance ping on strip detachment
    this.playMetallicResonance(0.35, t0 + 0.92, 920);
  }

  /**
   * Card sliding / whoosh through air.
   */
  playCardSlide(pitchScale = 1.0) {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(750 * pitchScale, t0);
    f.frequency.exponentialRampToValueAtTime(2400 * pitchScale, t0 + 0.11);
    f.frequency.exponentialRampToValueAtTime(600 * pitchScale, t0 + 0.28);
    f.Q.value = 2.4;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.15, t0 + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.29);

    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t0, Math.random() * 0.8, 0.3);
  }

  /**
   * Crisp cardstock landing snap onto velvet cloth.
   */
  playCardLand(rarity = 'R') {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    // Soft velvet thud
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145, t0);
    osc.frequency.exponentialRampToValueAtTime(48, t0 + 0.095);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.24, t0);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);
    osc.connect(og);
    og.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + 0.12);

    // Glossy cardstock crisp flick
    const n = ctx.createBufferSource();
    n.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2800;
    bp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.16, t0);
    ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.045);
    n.connect(bp);
    bp.connect(ng);
    ng.connect(this.master);
    n.start(t0, Math.random() * 0.7, 0.055);

    if (rarity === 'SR') {
      this._playBellNote(659.25, t0 + 0.02, 0.45, 0.09);
      this._playBellNote(987.77, t0 + 0.07, 0.55, 0.08);
    } else if (rarity === 'SSR' || rarity === 'UR') {
      this._playBellNote(783.99, t0 + 0.01, 0.55, 0.11);
      this._playBellNote(1174.66, t0 + 0.06, 0.65, 0.10);
      this._playBellNote(1567.98, t0 + 0.12, 0.75, 0.09);
    }
  }

  /**
   * Metallic chime resonance (pack seal, borders, banner reveal).
   */
  playMetallicResonance(intensity = 0.5, startTime = null, baseFreq = 680) {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = startTime ?? ctx.currentTime;
    const ratios = [1.0, 2.756, 5.404];
    ratios.forEach((r, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq * r, t0);
      const g = ctx.createGain();
      const peak = (0.11 * intensity) / (idx + 1);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.15 / (idx * 0.7 + 1));
      osc.connect(g);
      g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + 1.25);
    });
  }

  /**
   * Sweet rising music-box & celesta chime anticipation (6.0s - 7.5s).
   */
  playEnergyCharge(rarity = 'UR') {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const dur = rarity === 'UR' ? 1.55 : rarity === 'SSR' ? 1.35 : 0.95;
    const strength = rarity === 'UR' ? 1.0 : rarity === 'SSR' ? 0.78 : rarity === 'SR' ? 0.55 : 0.35;

    // Gentle dreamy music-box rising melody (replaces heavy dark sub-bass!)
    const scale = rarity === 'UR'
      ? [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98]
      : rarity === 'SSR'
        ? [523.25, 659.25, 783.99, 987.77, 1174.66, 1318.51]
        : [523.25, 659.25, 783.99, 1046.5];
    scale.forEach((freq, i) => {
      const dt = (i / Math.max(1, scale.length - 1)) * (dur * 0.88);
      this._playBellNote(freq, t0 + dt, 0.65, 0.085 * strength);
    });

    // Soft pastel fairy pad swell
    this._playWarmPad([523.25, 659.25, 783.99], t0, dur + 0.25, 0.045 * strength);
  }

  /**
   * Cute music-box & sparkling wind-chime reveal chords per rarity (7.5s-9.2s).
   */
  playRarityReveal(rarity = 'R') {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    if (rarity === 'R') {
      // Cute bouncy two-note music-box chime
      this._playBellNote(783.99, t0, 0.65, 0.11);
      this._playBellNote(1046.5, t0 + 0.08, 0.85, 0.11);
      return;
    }

    if (rarity === 'SR') {
      // Sweet taro-lavender music-box arpeggio
      const notes = [659.25, 783.99, 987.77, 1318.51];
      notes.forEach((n, i) => this._playBellNote(n, t0 + i * 0.065, 1.1, 0.11));
      this.playMetallicResonance(0.35, t0 + 0.04, 1046.5);
      return;
    }

    if (rarity === 'SSR') {
      // Sparkling peach-gold music-box waltz chord
      const notes = [587.33, 739.99, 880.0, 1174.66, 1479.98, 1760.0];
      notes.forEach((n, i) => this._playBellNote(n, t0 + i * 0.055, 1.5, 0.115));
      this._playWarmPad([293.66, 440.0, 587.33], t0, 2.0, 0.065);
      this.playParticleBurst('SSR', t0 + 0.15);
      return;
    }

    // UR: Dreamy Strawberry-Aurora Music-Box Fanfare + twinkling wind-chime shower!
    this.playMetallicResonance(0.65, t0, 1046.5);
    this._playWarmPad([261.63, 329.63, 392.0, 493.88, 587.33], t0, 2.9, 0.068);
    const fanfare = [
      [659.25, 0.00], [783.99, 0.065], [1046.5, 0.13],
      [1174.66, 0.21], [1318.51, 0.29], [1567.98, 0.38], [2093.0, 0.49], [2637.0, 0.62],
    ];
    fanfare.forEach(([freq, dt]) => this._playBellNote(freq, t0 + dt, 2.0, 0.115));
    this.playParticleBurst('UR', t0 + 0.22);
  }

  /**
   * Magical cascading particle sparkle burst.
   */
  playParticleBurst(rarity = 'UR', startTime = null) {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = startTime ?? ctx.currentTime;
    const pentatonic = [1046.5, 1174.66, 1318.5, 1567.98, 1760.0, 2093.0, 2349.3, 2637.0];
    const count = rarity === 'UR' ? 14 : 8;
    for (let i = 0; i < count; i++) {
      const f = pentatonic[i % pentatonic.length] * (i >= pentatonic.length ? 1.5 : 1);
      const dt = i * 0.055 + (i % 3) * 0.014;
      this._playBellNote(f, t0 + dt, 0.55, 0.042);
    }
  }

  /**
   * Play a real Wikimedia Commons cat meow (with formant synth fallback).
   */
  playRandomMeow(seedIndex = null) {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    if (this.meowBuffers.length > 0) {
      const idx = seedIndex !== null
        ? Math.abs(seedIndex) % this.meowBuffers.length
        : Math.floor(Math.random() * this.meowBuffers.length);
      const buf = this.meowBuffers[idx];
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = 0.96 + Math.random() * 0.09;
      const gain = ctx.createGain();
      const maxDur = Math.min(buf.duration, 1.35);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.62, t0 + 0.03);
      gain.gain.setValueAtTime(0.58, t0 + Math.max(0.05, maxDur - 0.18));
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + maxDur);
      src.connect(gain);
      gain.connect(this.master);
      src.start(t0, 0, maxDur + 0.02);
      return;
    }

    // Fallback: realistic vocal-tract formant-filtered cat meow
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(480, t0);
    osc.frequency.linearRampToValueAtTime(790, t0 + 0.14);
    osc.frequency.exponentialRampToValueAtTime(430, t0 + 0.52);

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(1100, t0);
    formant.frequency.linearRampToValueAtTime(1950, t0 + 0.15);
    formant.frequency.exponentialRampToValueAtTime(950, t0 + 0.52);
    formant.Q.value = 3.8;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.24, t0 + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.54);

    osc.connect(formant);
    formant.connect(g);
    g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + 0.56);
  }

  /**
   * Play a gentle, soothing real cat purr during 3D inspection.
   */
  playGentlePurr(durationSec = 2.6) {
    if (!this._ready()) return;
    this.stopPurr();
    const ctx = this.ctx;
    const t0 = ctx.currentTime;

    if (this.purrBuffers.length > 0) {
      const buf = this.purrBuffers[Math.floor(Math.random() * this.purrBuffers.length)];
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 520;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.28, t0 + 0.45);
      g.gain.setValueAtTime(0.24, t0 + Math.max(0.5, durationSec - 0.55));
      g.gain.exponentialRampToValueAtTime(0.001, t0 + durationSec);
      src.connect(lp);
      lp.connect(g);
      g.connect(this.master);
      src.start(t0);
      src.stop(t0 + durationSec + 0.05);
      this._activePurr = { src, g };
      return;
    }

    // Fallback subtle 26Hz amplitude-modulated purr
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 26;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(0.11, t0 + 0.4);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + durationSec);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + durationSec + 0.05);
    this._activePurr = { src: osc, g };
  }

  stopPurr() {
    if (this._activePurr && this.ctx) {
      try {
        const now = this.ctx.currentTime;
        this._activePurr.g.gain.cancelScheduledValues(now);
        this._activePurr.g.gain.setTargetAtTime(0.0001, now, 0.08);
        this._activePurr.src.stop(now + 0.25);
      } catch {
        // already stopped
      }
      this._activePurr = null;
    }
  }

  _playBellNote(freq, startTime, duration, peakGain) {
    const ctx = this.ctx;
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    o1.type = 'sine';
    o2.type = 'triangle';
    o1.frequency.setValueAtTime(freq, startTime);
    o2.frequency.setValueAtTime(freq * 2.0, startTime);

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    g1.gain.setValueAtTime(0.0001, startTime);
    g1.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    g1.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    g2.gain.setValueAtTime(0.0001, startTime);
    g2.gain.linearRampToValueAtTime(peakGain * 0.28, startTime + 0.008);
    g2.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.45);

    o1.connect(g1);
    o2.connect(g2);
    g1.connect(this.master);
    g2.connect(this.master);
    o1.start(startTime);
    o2.start(startTime);
    o1.stop(startTime + duration + 0.05);
    o2.stop(startTime + duration * 0.5 + 0.05);
  }

  _playWarmPad(freqs, startTime, duration, gainEach) {
    const ctx = this.ctx;
    freqs.forEach((f) => {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f, startTime);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(950, startTime);
      lp.frequency.linearRampToValueAtTime(2200, startTime + duration * 0.45);
      lp.frequency.exponentialRampToValueAtTime(600, startTime + duration);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.linearRampToValueAtTime(gainEach, startTime + 0.28);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      o.connect(lp);
      lp.connect(g);
      g.connect(this.master);
      o.start(startTime);
      o.stop(startTime + duration + 0.08);
    });
  }

  /**
   * Synchronize timeline cues cleanly as playback crosses timestamps in live mode.
   */
  syncTimeline(prevT, currT, drawResult) {
    if (!this.enabled || currT <= prevT || !drawResult) return;
    const crossed = (mark) => prevT < mark && currT >= mark;
    const cards = drawResult.cards;
    const hero = cards[cards.length - 1];
    const isSingle = cards.length === 1;

    if (crossed(1.22)) this.playFoilTear();
    if (crossed(2.55)) this.playCardSlide(0.85);

    if (!isSingle) {
      // 5 supporting cards reveal between 3.3s and 6.0s (every 0.48s)
      for (let i = 0; i < 5; i++) {
        const launchT = 3.32 + i * 0.46;
        const landT = launchT + 0.48;
        if (crossed(launchT)) this.playCardSlide(0.95 + i * 0.06);
        if (crossed(landT)) this.playCardLand(cards[i].rarity);
      }
    }

    // Final hero card anticipation & reveal
    if (crossed(6.05)) this.playEnergyCharge(drawResult._fakeoutActive ? (drawResult._fakeoutRarity || 'SSR') : hero.rarity);
    if (drawResult._fakeoutActive && crossed(7.42)) {
      this.playFakeoutShatter(drawResult._fakeoutKind || 'ur_reversal');
    }
    if (crossed(7.52)) this.playCardSlide(0.75);
    if (crossed(7.85)) this.playRarityReveal(hero.rarity);
    if (crossed(8.72)) {
      this.playConfettiPop(hero.rarity);
      if (hero.rarity === 'UR') {
        this.playMetallicResonance(0.9, null, 440);
        this.playParticleBurst('UR');
        this.playRandomMeow(0);
      } else if (hero.rarity === 'SSR') {
        this.playMetallicResonance(0.65, null, 587.33);
        this.playRandomMeow(1);
      } else {
        this.playCardLand(hero.rarity);
      }
    }
  }

  /**
   * Dramatic crystalline shell-shatter + sub-drop + rainbow harp flourish when Fake-out Reversal triggers!
   */
  playFakeoutShatter(kind = 'ur_reversal') {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const isUR = kind === 'ur_reversal';

    // 1. Crisp crystal crack transient
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(3400, t0);
      hp.frequency.exponentialRampToValueAtTime(1600, t0 + 0.16);
      hp.Q.value = 1.8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(isUR ? 0.28 : 0.18, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      src.connect(hp);
      hp.connect(g);
      g.connect(this.master);
      src.start(t0, Math.random() * 0.25, 0.2);
    }

    // 2. Heart-stopping warm sub-bass impact drop
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(isUR ? 165 : 140, t0);
    sub.frequency.exponentialRampToValueAtTime(48, t0 + 0.34);
    const subG = ctx.createGain();
    subG.gain.setValueAtTime(0.001, t0);
    subG.gain.linearRampToValueAtTime(isUR ? 0.24 : 0.15, t0 + 0.014);
    subG.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.38);
    sub.connect(subG);
    subG.connect(this.master);
    sub.start(t0);
    sub.stop(t0 + 0.4);

    // 3. Ascending prismatic music-box reversal glissando
    const notes = isUR
      ? [783.99, 987.77, 1174.66, 1567.98, 1975.53, 2349.32, 3135.96]
      : [659.25, 880.0, 1174.66, 1567.98, 2093.0];
    notes.forEach((freq, idx) => {
      this._playBellNote(freq, t0 + 0.02 + idx * 0.042, 0.72, isUR ? 0.095 : 0.068);
    });
  }

  /**
   * Joyful celebratory party-popper puff + sparkling firework chime glissando on card reveal!
   */
  playConfettiPop(rarity = 'R') {
    if (!this._ready()) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const isHigh = rarity === 'UR' || rarity === 'SSR';

    // 1. Crisp soft party-popper "pop!" burst
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1400, t0);
      bp.frequency.exponentialRampToValueAtTime(3600, t0 + 0.09);
      bp.Q.value = 1.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(isHigh ? 0.24 : 0.16, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.master);
      src.start(t0, Math.random() * 0.4, 0.16);
    }

    // 2. Sparkling ascending celebratory chimes (gentle firework crackle bells)
    const notes = rarity === 'UR'
      ? [1046.5, 1318.5, 1567.98, 2093.0, 2637.0]
      : rarity === 'SSR'
        ? [880.0, 1174.66, 1567.98, 2093.0]
        : [783.99, 1046.5, 1318.5];
    notes.forEach((freq, idx) => {
      this._playBellNote(freq, t0 + 0.04 + idx * 0.055, isHigh ? 0.55 : 0.38, isHigh ? 0.085 : 0.055);
    });
  }
}
