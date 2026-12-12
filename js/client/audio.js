// Synthesised sound effects (Web Audio). Sounds with a world position are panned relative to the
// way the listener faces, and get quieter and duller with distance.
(function (GC) {
  'use strict';

  // ---------------------------------------------------------------- synth primitives
  // A voice `v` is { ctx, out, t, noise }. `at` is seconds after the start of the sound.

  function envelope(v, gain, at, dur, attack = 0.002) {
    const g = v.ctx.createGain(), t = v.t + at;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(gain * 0.02, t + dur * 0.94);
    g.gain.linearRampToValueAtTime(0, t + dur);
    g.connect(v.out);
    return g;
  }

  /** Oscillator sweeping from f0 to f1. */
  function tone(v, type, f0, f1, gain, dur, at = 0, attack) {
    const o = v.ctx.createOscillator(), t = v.t + at;
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    o.connect(envelope(v, gain, at, dur, attack));
    o.start(t);
    o.stop(t + dur);
    return o;
  }

  /** Filtered white noise whose filter sweeps from f0 to f1. */
  function noise(v, filter, f0, f1, q, gain, dur, at = 0, attack) {
    const src = v.ctx.createBufferSource(), f = v.ctx.createBiquadFilter(), t = v.t + at;
    src.buffer = v.noise;
    src.loop = true;
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    src.connect(f).connect(envelope(v, gain, at, dur, attack));
    src.start(t, Math.random() * 0.8);
    src.stop(t + dur);
  }

  /** Wobble an oscillator's pitch (bow string, motor). */
  function vibrato(v, osc, rate, depth, dur) {
    const lfo = v.ctx.createOscillator(), amount = v.ctx.createGain();
    lfo.frequency.value = rate;
    amount.gain.value = depth;
    lfo.connect(amount).connect(osc.frequency);
    lfo.start(v.t);
    lfo.stop(v.t + dur);
  }

  /** Inharmonic partials: struck metal. */
  function ring(v, freqs, gain, dur, at = 0) {
    freqs.forEach((f, i) => tone(v, 'sine', f, f * 0.995, gain / (i + 1), dur * (1 - i * 0.2), at));
  }

  /** A scatter of tiny noise bursts: rubble, pellets, sparks, leaves. */
  function grains(v, n, spread, f, q, gain, dur, at = 0) {
    for (let i = 0; i < n; i++) {
      const freq = f * (0.6 + Math.random() * 0.8);
      noise(v, 'bandpass', freq, freq, q, gain * (0.5 + Math.random() * 0.5), dur, at + (i + Math.random()) * (spread / n));
    }
  }

  // ---------------------------------------------------------------- surfaces

  const MATERIAL = { // block id -> sound family
    1: 'grass', 2: 'dirt', 3: 'stone', 4: 'wood', 5: 'leaves', 6: 'wood',
    7: 'stone', 8: 'stone', 9: 'stone', 10: 'stone', 11: 'stone', 12: 'stone', 13: 'sand',
    19: 'wood', 20: 'wood',
  };

  // Surface character for digging, breaking and placing blocks, each about equally loud.
  const SURFACE = {
    grass(v, k) { noise(v, 'bandpass', 900, 600, 0.9, 0.9 * k, 0.1, 0, 0.012); grains(v, 3, 0.07, 3200, 2, 0.35 * k, 0.025); },
    dirt(v, k) { noise(v, 'lowpass', 600, 180, 1, 0.9 * k, 0.12); tone(v, 'sine', 110, 60, 0.35 * k, 0.08); },
    stone(v, k) { noise(v, 'highpass', 2200, 2200, 1, 0.55 * k, 0.035); noise(v, 'bandpass', 900, 700, 4, 1.1 * k, 0.07, 0.006); },
    wood(v, k) { tone(v, 'triangle', 210, 130, 0.6 * k, 0.11); tone(v, 'sine', 420, 300, 0.2 * k, 0.07); noise(v, 'bandpass', 1500, 900, 3, 0.4 * k, 0.03); },
    sand(v, k) { noise(v, 'highpass', 3800, 2200, 0.7, 0.55 * k, 0.17, 0, 0.035); noise(v, 'lowpass', 350, 200, 1, 0.4 * k, 0.1); },
    leaves(v, k) { grains(v, 7, 0.13, 4500, 3, 0.8 * k, 0.025); },
  };

  // ---------------------------------------------------------------- footsteps
  // Rendered sample by sample: a footstep is noise texture and damped knocks, never a pitched tone.

  const rnd = (a, b) => a + Math.random() * (b - a);

  /** Add a decaying, filtered noise burst to a buffer. */
  function burst(out, rate, at, type, freq, q, amp, decay, attack = 0.001) {
    const w = (2 * Math.PI * Math.min(freq, rate * 0.45)) / rate;
    const alpha = Math.sin(w) / (2 * q), cos = Math.cos(w);
    const [b0, b1, b2] = type === 'lowpass' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
      : type === 'highpass' ? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2] : [alpha, 0, -alpha];
    const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
    const start = Math.floor(at * rate), length = Math.floor((attack + decay * 7) * rate);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < length && start + i < out.length; i++) {
      const t = i / rate;
      const env = t < attack ? t / attack : Math.exp(-(t - attack) / decay);
      const x = (Math.random() * 2 - 1) * env;
      const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      out[start + i] += y * amp;
    }
  }

  // One contact of a boot on each surface.
  const CONTACT = {
    stone(out, r, at, k) { // sharp, dry click over a short heavy tap
      burst(out, r, at, 'highpass', 2200, 0.7, 0.9 * k, 0.003);
      burst(out, r, at, 'bandpass', rnd(2300, 2900), 3, 1.6 * k, 0.007);
      burst(out, r, at, 'lowpass', 240, 0.8, 1.6 * k, 0.014);
    },
    wood(out, r, at, k) { // hollow knock: the plank rings low
      burst(out, r, at, 'bandpass', rnd(165, 200), 11, 9 * k, 0.028);
      burst(out, r, at, 'bandpass', rnd(390, 460), 9, 4 * k, 0.018);
      burst(out, r, at, 'lowpass', 2200, 0.7, 0.35 * k, 0.003);
    },
    dirt(out, r, at, k) { // dull thud with a little grit
      burst(out, r, at, 'lowpass', 420, 0.8, 2.4 * k, 0.022, 0.004);
      for (let i = 0; i < 9; i++) burst(out, r, at + rnd(0, 0.05), 'bandpass', rnd(700, 1700), 2, rnd(0.2, 0.55) * k, 0.003);
    },
    grass(out, r, at, k) { // soft thud under a rustle of blades
      burst(out, r, at, 'lowpass', 280, 0.7, 1.1 * k, 0.018, 0.006);
      burst(out, r, at, 'bandpass', 2600, 0.7, 0.7 * k, 0.03, 0.022);
      for (let i = 0; i < 14; i++) burst(out, r, at + rnd(0, 0.08), 'highpass', rnd(3000, 5500), 0.8, rnd(0.08, 0.25) * k, 0.0018);
    },
    sand(out, r, at, k) { // long granular shush, no knock
      burst(out, r, at, 'bandpass', 3200, 0.5, 0.8 * k, 0.045, 0.035);
      for (let i = 0; i < 70; i++) burst(out, r, at + rnd(0, 0.13), 'bandpass', rnd(2000, 6500), 1.2, rnd(0.05, 0.3) * k, 0.0012);
    },
    leaves(out, r, at, k) { // dry, irregular crackle
      for (let i = 0; i < 26; i++) burst(out, r, at + rnd(0, 0.12), 'bandpass', rnd(2800, 7500), 3.5, rnd(0.2, 1.6) * k * (Math.random() < 0.2 ? 2 : 1), 0.0022);
    },
  };

  /** Heel then toe for a step; both feet and body weight at once for a landing. */
  function renderFootfall(material, landing, rate) {
    const out = new Float32Array(Math.floor(rate * 0.32));
    const contact = CONTACT[material];
    contact(out, rate, 0, 1);
    contact(out, rate, landing ? rnd(0.012, 0.025) : rnd(0.065, 0.09), landing ? 0.9 : 0.55);
    if (landing) burst(out, rate, 0, 'lowpass', 140, 0.8, 5, 0.035, 0.006);
    // Even out loudness across materials by the loudest 30ms, not by the tallest spike.
    const window = Math.floor(rate * 0.03);
    let loudest = 0;
    for (let i = 0; i + window <= out.length; i += window >> 1) {
      let sum = 0;
      for (let j = i; j < i + window; j++) sum += out[j] * out[j];
      loudest = Math.max(loudest, Math.sqrt(sum / window));
    }
    for (let i = 0; i < out.length; i++) out[i] = Math.tanh((out[i] * 0.22) / loudest);
    return out;
  }

  const rendered = new WeakMap(); // context -> name -> variations
  function footfall(v, material, landing) {
    let cache = rendered.get(v.ctx);
    if (!cache) rendered.set(v.ctx, (cache = {}));
    const name = material + (landing ? ':land' : '');
    const takes = cache[name] || (cache[name] = [0, 1, 2, 3, 4].map(() => {
      const data = renderFootfall(material, landing, v.ctx.sampleRate);
      const buffer = v.ctx.createBuffer(1, data.length, v.ctx.sampleRate);
      buffer.getChannelData(0).set(data);
      return buffer;
    }));
    const src = v.ctx.createBufferSource();
    src.buffer = takes[Math.floor(Math.random() * takes.length)];
    src.playbackRate.value = rnd(0.93, 1.07);
    src.connect(v.out);
    src.start(v.t);
  }

  // ---------------------------------------------------------------- recipes

  // name: [audible range in blocks, level, recipe]
  const SOUNDS = {
    // Swinging or firing. Every weapon has its own.
    'use:pickaxe': [30, 1, (v) => { // short whoosh and the chime of the iron head
      noise(v, 'bandpass', 500, 1500, 2, 0.8, 0.14, 0, 0.05);
      ring(v, [1480, 2350, 3900], 0.3, 0.2, 0.06);
    }],
    'use:sword': [30, 1, (v) => { // long bright rising swish
      noise(v, 'bandpass', 1300, 7500, 3.5, 1.5, 0.22, 0, 0.09);
      tone(v, 'sine', 2600, 3500, 0.09, 0.2, 0.05, 0.05);
    }],
    'use:hammer': [45, 1, (v) => { // slow deep heave
      noise(v, 'bandpass', 110, 480, 2, 1.8, 0.36, 0, 0.18);
      tone(v, 'sine', 70, 115, 0.45, 0.32, 0, 0.16);
    }],
    'use:drill': [48, 1, (v) => { // snarling motor with a whine; back-to-back pulses run together
      vibrato(v, tone(v, 'sawtooth', 105, 118, 0.42, 0.19, 0, 0.015), 38, 45, 0.19);
      vibrato(v, tone(v, 'square', 940, 1010, 0.11, 0.18, 0, 0.015), 38, 70, 0.18);
    }],
    'use:bow': [38, 1, (v) => { // wobbling string twang and arrow hiss
      vibrato(v, tone(v, 'triangle', 240, 175, 0.8, 0.34), 31, 28, 0.34);
      tone(v, 'sine', 480, 350, 0.25, 0.18);
      noise(v, 'bandpass', 3000, 1200, 2, 0.45, 0.2, 0.02, 0.03);
    }],
    'use:rifle': [70, 1, (v) => { // sharp supersonic crack, a short boom, then the bolt cycling
      noise(v, 'highpass', 3500, 1800, 0.7, 1.5, 0.05);
      tone(v, 'sine', 170, 52, 0.85, 0.2);
      noise(v, 'lowpass', 2600, 280, 0.7, 0.55, 0.5, 0.03, 0.01);
      noise(v, 'bandpass', 2300, 1500, 4, 0.3, 0.05, 0.42);
      noise(v, 'bandpass', 1700, 1200, 4, 0.3, 0.06, 0.55);
    }],
    'use:blunderbuss': [90, 1, (v) => { // fat powder boom with a smoky tail
      noise(v, 'lowpass', 6000, 400, 0.7, 1.4, 0.28);
      tone(v, 'sine', 150, 42, 0.9, 0.3);
      noise(v, 'lowpass', 900, 160, 0.7, 0.45, 0.65, 0.07, 0.03);
    }],
    'use:rocket': [95, 1, (v) => { // thump, then a roar that tears away
      tone(v, 'sine', 120, 50, 0.7, 0.2);
      noise(v, 'bandpass', 280, 2600, 0.9, 1.5, 0.85, 0.03, 0.2);
      noise(v, 'lowpass', 420, 200, 1, 0.7, 0.6, 0, 0.04);
    }],
    'use:rail': [105, 1, (v) => { // electric crack and a falling zap
      noise(v, 'highpass', 5000, 2500, 0.7, 0.8, 0.07);
      tone(v, 'sawtooth', 3200, 90, 0.4, 0.45);
      tone(v, 'square', 1610, 55, 0.22, 0.5, 0.01);
      grains(v, 8, 0.3, 6500, 6, 0.55, 0.018, 0.04);
      tone(v, 'sine', 70, 35, 0.5, 0.4);
    }],

    // Landing on a person.
    'hit:pickaxe': [30, 1, (v) => { tone(v, 'sine', 160, 70, 0.7, 0.11); ring(v, [2100, 3350], 0.35, 0.13); noise(v, 'bandpass', 1400, 900, 2, 0.6, 0.04); }],
    'hit:sword': [32, 1, (v) => { noise(v, 'highpass', 5500, 1500, 0.8, 1, 0.13); ring(v, [3100, 4650], 0.22, 0.24); tone(v, 'sine', 190, 90, 0.35, 0.08); }],
    'hit:hammer': [45, 1, (v) => { tone(v, 'sine', 125, 38, 1, 0.4); noise(v, 'lowpass', 1100, 150, 1, 1, 0.18); ring(v, [320, 515], 0.3, 0.3); }],
    'hit:drill': [34, 1, (v) => { noise(v, 'bandpass', 2400, 1800, 5, 1.4, 0.09); tone(v, 'sawtooth', 170, 130, 0.3, 0.09); }],
    'hit:bow': [32, 1, (v) => { noise(v, 'bandpass', 800, 400, 2, 1.1, 0.06); tone(v, 'triangle', 330, 150, 0.45, 0.09); }],
    'hit:rifle': [34, 1, (v) => { noise(v, 'lowpass', 1800, 250, 1, 1.2, 0.1); tone(v, 'square', 130, 55, 0.35, 0.14); }],
    'hit:blunderbuss': [34, 1, (v) => { grains(v, 6, 0.07, 1300, 2, 1.2, 0.035); tone(v, 'sine', 140, 70, 0.4, 0.1); }],
    'hit:rail': [40, 1, (v) => { grains(v, 10, 0.2, 5000, 5, 1.1, 0.022); tone(v, 'sawtooth', 900, 200, 0.3, 0.18); }],

    // Projectiles striking a block (rockets explode instead).
    'wall:bow': [28, 1, (v) => { tone(v, 'triangle', 520, 250, 0.5, 0.06); vibrato(v, tone(v, 'triangle', 190, 165, 0.35, 0.22, 0.02), 45, 20, 0.24); }],
    'wall:rifle': [30, 1, (v) => { noise(v, 'bandpass', 1900, 1000, 5, 1.6, 0.06); tone(v, 'sine', 2800, 1300, 0.18, 0.22, 0.01); }],
    'wall:blunderbuss': [28, 1, (v) => { grains(v, 7, 0.1, 3000, 4, 1, 0.022); }],
    'wall:rail': [40, 1, (v) => { noise(v, 'highpass', 6000, 3000, 0.7, 0.7, 0.22); tone(v, 'square', 2400, 300, 0.15, 0.16); }],

    // The tool's own noise while digging.
    'dig:pickaxe': [30, 1, (v) => { ring(v, [1750, 2790, 4200], 0.45, 0.11); noise(v, 'highpass', 3000, 3000, 1, 0.5, 0.02); }],
    'dig:sword': [24, 1, (v) => { noise(v, 'bandpass', 4200, 2600, 5, 0.9, 0.12, 0, 0.02); }],
    'dig:drill': [48, 1, (v) => {
      vibrato(v, tone(v, 'sawtooth', 135, 125, 0.4, 0.26, 0, 0.015), 52, 55, 0.26);
      noise(v, 'bandpass', 2000, 1500, 3, 0.7, 0.24, 0, 0.015);
    }],

    smash: [60, 1, (v) => { tone(v, 'sine', 95, 32, 0.9, 0.35); noise(v, 'lowpass', 1800, 200, 0.8, 1, 0.3); grains(v, 12, 0.4, 900, 2, 0.8, 0.05, 0.05); }],
    explosion: [130, 1, (v) => {
      noise(v, 'lowpass', 4000, 90, 0.7, 1.5, 1.3);
      tone(v, 'sine', 90, 26, 1, 0.9);
      grains(v, 14, 0.8, 700, 1.5, 0.6, 0.07, 0.1);
    }],
    confirm: [0, 1, (v) => { tone(v, 'square', 1250, 1250, 0.5, 0.035); tone(v, 'square', 1870, 1870, 0.4, 0.04, 0.035); }],
    hurt: [0, 1, (v) => { tone(v, 'sawtooth', 230, 105, 0.6, 0.2); noise(v, 'lowpass', 800, 300, 1, 0.5, 0.12); }],
    pickup: [0, 1, (v) => { tone(v, 'triangle', 600, 1200, 0.6, 0.12); }],
    assemble: [0, 1, (v) => { [523, 659, 784, 1047].forEach((f, i) => tone(v, 'square', f, f, 0.4, 0.16, i * 0.09)); }],
    alarm: [0, 1, (v) => { [0, 0.25, 0.5].forEach((d) => tone(v, 'sawtooth', 880, 440, 0.5, 0.2, d)); }],
    beep: [110, 1, (v) => { tone(v, 'square', 1400, 1400, 0.5, 0.07); }],
    cube: [0, 1, (v) => { tone(v, 'triangle', 440, 880, 0.6, 0.3); }],
    empty: [0, 1, (v) => { noise(v, 'highpass', 3000, 3000, 1, 0.6, 0.02); tone(v, 'square', 150, 140, 0.4, 0.05, 0.02); }],
  };

  for (const m in SURFACE) {
    const step = SURFACE[m];
    SOUNDS['step:' + m] = [22, 1, (v) => footfall(v, m, false)];
    SOUNDS['land:' + m] = [26, 1, (v) => footfall(v, m, true)];
    // Chipping at, breaking and placing a block reuse the surface's character.
    SOUNDS['block:' + m] = [30, 1, (v) => step(v, 1)];
    SOUNDS['break:' + m] = [36, 1, (v) => { step(v, 1.2); grains(v, 6, 0.16, m === 'stone' ? 1600 : 900, 2, 0.7, 0.045, 0.02); }];
    SOUNDS['place:' + m] = [28, 1, (v) => { step(v, 0.9); tone(v, 'triangle', 190, 90, 0.5, 0.09); }];
  }

  // Per-sound gain, calibrated from offline renders: weapons loudest, then hits; footsteps are
  // deliberately far quieter than either.
  const LEVEL = {
    'use:pickaxe': 1.07, 'use:sword': 1.05, 'use:hammer': 1.01, 'use:drill': 1.23, 'use:bow': 0.49,
    'use:rifle': 0.91, 'use:blunderbuss': 0.5, 'use:rocket': 0.85, 'use:rail': 0.51, 'hit:pickaxe': 0.4,
    'hit:sword': 0.34, 'hit:hammer': 0.34, 'hit:drill': 1.12, 'hit:bow': 0.93, 'hit:rifle': 0.58,
    'hit:blunderbuss': 0.78, 'hit:rail': 1.2, 'wall:bow': 0.49, 'wall:rifle': 0.73, 'wall:blunderbuss': 1.5,
    'wall:rail': 0.29, 'dig:pickaxe': 0.4, 'dig:sword': 1.26, 'dig:drill': 0.58, smash: 0.42, explosion: 0.44,
    confirm: 0.43, hurt: 0.61, pickup: 0.43, assemble: 0.49, alarm: 0.74, beep: 0.46, cube: 0.39, empty: 0.49,
    'step:grass': 0.14, 'land:grass': 0.34, 'block:grass': 0.75, 'break:grass': 0.91, 'place:grass': 0.47,
    'step:dirt': 0.14, 'land:dirt': 0.34, 'block:dirt': 0.39, 'break:dirt': 0.53, 'place:dirt': 0.4,
    'step:stone': 0.14, 'land:stone': 0.34, 'block:stone': 0.36, 'break:stone': 0.52, 'place:stone': 0.43,
    'step:wood': 0.14, 'land:wood': 0.34, 'block:wood': 0.27, 'break:wood': 0.36, 'place:wood': 0.3,
    'step:sand': 0.14, 'land:sand': 0.34, 'block:sand': 0.23, 'break:sand': 0.3, 'place:sand': 0.3,
    'step:leaves': 0.14, 'land:leaves': 0.34, 'block:leaves': 0.71, 'break:leaves': 1.21, 'place:leaves': 0.5,
  };
  for (const name in SOUNDS) SOUNDS[name][1] = LEVEL[name];

  class Audio {
    constructor() {
      this.muted = false;
      this.ctx = null;
      this.last = new Map();
      this.live = []; // end times of voices still sounding
      this.ear = { x: 0, y: 0, z: 0, yaw: 0 };
    }

    unlock() {
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        this.init(new Ctx());
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    }

    /** Build the output chain: compressor to tame pile-ups, then a soft ceiling so nothing clips. */
    init(ctx) {
      this.ctx = ctx;
      this.noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

      this.master = ctx.createGain();
      this.master.gain.value = 0.65; // offsets the compressor's built-in make-up gain
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 8;
      comp.ratio.value = 12;
      comp.attack.value = 0.002;
      comp.release.value = 0.18;
      const limit = ctx.createWaveShaper();
      const curve = new Float32Array(2049);
      for (let i = 0; i < curve.length; i++) {
        const x = i / 1024 - 1, a = Math.abs(x);
        curve[i] = Math.sign(x) * (a < 0.75 ? a : 0.75 + 0.22 * Math.tanh((a - 0.75) / 0.22));
      }
      limit.curve = curve;
      this.master.connect(comp).connect(limit).connect(ctx.destination);
    }

    setListener(pos, yaw) {
      Object.assign(this.ear, { x: pos.x, y: pos.y, z: pos.z, yaw });
    }

    /** How a sound at `pos` reaches the listener: volume, stereo pan and low-pass cutoff. */
    spatial(pos, range) {
      const dx = pos.x - this.ear.x, dy = pos.y - this.ear.y, dz = pos.z - this.ear.z;
      const d = Math.hypot(dx, dy, dz);
      const near = GC.clamp(1 - d / range, 0, 1);
      const flat = Math.hypot(dx, dz) || 1;
      const sin = Math.sin(this.ear.yaw), cos = Math.cos(this.ear.yaw);
      const right = (dx * cos - dz * sin) / flat;
      const front = (-dx * sin - dz * cos) / flat;
      const width = Math.min(1, flat / 2.5); // no hard panning for things on top of you
      return {
        gain: Math.pow(near, 1.4),
        pan: right * 0.9 * width,
        // Distant sounds lose their highs; so, a little, do sounds from behind.
        cutoff: (700 + 17000 * near * near) * (front < 0 ? 1 + 0.55 * front * width : 1),
      };
    }

    /**
     * opts.pos: world position (omit for your own or interface sounds).
     * opts.by: who is making it; repeats of one sound by one source within 40ms are merged.
     * opts.gain: extra volume factor.
     */
    play(name, opts = {}) {
      const sound = SOUNDS[name];
      if (!this.ctx || this.muted || !sound) return false;
      const [range, level, recipe] = sound;
      const at = opts.pos && this.spatial(opts.pos, range);
      const gain = level * (opts.gain === undefined ? 1 : opts.gain) * (at ? at.gain : 1);
      if (gain < 0.012) return false;

      const now = this.ctx.currentTime;
      const key = name + '|' + (opts.by === undefined ? '' : opts.by);
      const before = this.last.get(key);
      if (before !== undefined && now - before < 0.04) return false;
      // With a crowd already sounding, skip faint ones first.
      this.live = this.live.filter((end) => end > now);
      if (at && (this.live.length >= 48 || (this.live.length >= 28 && gain < 0.12))) return false;
      this.last.set(key, now);
      this.live.push(now + 0.4);

      const out = this.ctx.createGain();
      out.gain.value = gain;
      if (at) {
        const muffle = this.ctx.createBiquadFilter();
        muffle.type = 'lowpass';
        muffle.frequency.value = Math.min(at.cutoff, this.ctx.sampleRate / 2);
        muffle.Q.value = 0.5;
        const panner = this.ctx.createStereoPanner();
        panner.pan.value = GC.clamp(at.pan, -1, 1);
        out.connect(muffle).connect(panner).connect(this.master);
      } else out.connect(this.master);
      recipe({ ctx: this.ctx, out, t: now, noise: this.noiseBuffer });
      return true;
    }
  }

  GC.Audio = Audio;
  GC.SOUNDS = SOUNDS;
  GC.soundMaterial = (block) => MATERIAL[block] || 'stone';
})((globalThis.GC = globalThis.GC || {}));
