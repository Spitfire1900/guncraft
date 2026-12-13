// Synthesised sound (Web Audio). Every sound is rendered sample by sample into a few varied takes
// when first needed, loudness-matched, then played through a spatial chain: HRTF direction,
// distance (quieter, duller, later by the speed of sound), blocks in the way, and reverb that
// follows where the listener stands (open air with distant echoes, or a tight tunnel).
(function (GC) {
  'use strict';

  /**
   * Everything that turns a recipe into samples. It refers to nothing outside itself, so the same
   * source also runs in a worker (see Renderer) and the game never stalls rendering a sound.
   */
  function synth() {
    'use strict';
    const TAU = Math.PI * 2;
    const rnd = (a, b) => a + Math.random() * (b - a);
    const chance = (p) => Math.random() < p;
    const white = () => (Math.random() * 2 - 1) * 1.7320508; // unit variance

    // ================================================================ offline synthesis

    /** Amplitude envelopes: functions of seconds since the layer started. */
    const E = {
      flat: () => 1,
      /** Near-instant rise, then exponential decay with time constant `decay`. */
      hit: (attack, decay) => (t) => (t < attack ? t / attack : Math.exp(-(t - attack) / decay)),
      /** Smooth rise, then exponential decay. */
      swell: (rise, decay) => (t) => (t < rise ? Math.sin((t / rise) * Math.PI * 0.5) ** 2 : Math.exp(-(t - rise) / decay)),
      /** Bell curve peaking at `peak`: air speed past a swung blade. */
      bell: (peak, rise, fall) => (t) => { const u = (t - peak) / (t < peak ? rise : fall); return Math.exp(-u * u); },
      /** Rise, hold, then decay. */
      gate: (attack, hold, release) => (t) => (t < attack ? t / attack : t < attack + hold ? 1 : Math.exp(-(t - attack - hold) / release)),
    };

    class Biquad {
      constructor(type, rate, q = 0.707, db = 0) {
        Object.assign(this, { type, rate, q, db, x1: 0, x2: 0, y1: 0, y2: 0 });
      }

      set(f) {
        const w = (TAU * Math.min(Math.max(f, 8), this.rate * 0.46)) / this.rate;
        const cos = Math.cos(w), alpha = Math.sin(w) / (2 * this.q), A = Math.pow(10, this.db / 40), sq = 2 * Math.sqrt(A) * alpha;
        let b0, b1, b2, a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
        switch (this.type) {
          case 'lp': b0 = b2 = (1 - cos) / 2; b1 = 1 - cos; break;
          case 'hp': b0 = b2 = (1 + cos) / 2; b1 = -(1 + cos); break;
          case 'bp': b0 = alpha; b1 = 0; b2 = -alpha; break;
          case 'peak': b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a2 = 1 - alpha / A; break;
          case 'hs':
            b0 = A * (A + 1 + (A - 1) * cos + sq); b1 = -2 * A * (A - 1 + (A + 1) * cos); b2 = A * (A + 1 + (A - 1) * cos - sq);
            a0 = A + 1 - (A - 1) * cos + sq; a1 = 2 * (A - 1 - (A + 1) * cos); a2 = A + 1 - (A - 1) * cos - sq;
            break;
          default: // 'ls'
            b0 = A * (A + 1 - (A - 1) * cos + sq); b1 = 2 * A * (A - 1 - (A + 1) * cos); b2 = A * (A + 1 - (A - 1) * cos - sq);
            a0 = A + 1 + (A - 1) * cos + sq; a1 = -2 * (A - 1 + (A + 1) * cos); a2 = A + 1 + (A - 1) * cos - sq;
        }
        this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
        return this;
      }

      run(x) {
        const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
        this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
        return y;
      }
    }

    /** Gain that brings unit-variance white noise through a filter back to unit RMS, so layer levels read as RMS. */
    function bandGain(type, f, q, rate) {
      const ny = rate / 2;
      const bw = type === 'bp' ? (Math.PI / 2) * (f / q) : type === 'lp' ? 1.11 * f : type === 'hp' ? ny - f : ny;
      return Math.sqrt(ny / Math.min(ny, Math.max(bw, ny * 0.002)));
    }

    function polyblep(t, dt) {
      if (t < dt) { t /= dt; return t + t - t * t - 1; }
      if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
      return 0;
    }

    /** Run a chain of filters and shapers over a signal in place. */
    function processChain(data, rate, ops) {
      for (const [op, a, b, c] of ops) {
        if (op === 'gain') { for (let i = 0; i < data.length; i++) data[i] *= a; continue; }
        if (op === 'drive') { // soft saturation: thickens and glues layers, the way a loud real sound overloads air and mics
          const norm = 1 / Math.tanh(a);
          for (let i = 0; i < data.length; i++) data[i] = Math.tanh(data[i] * a) * norm;
          continue;
        }
        const f = new Biquad(op, rate, b === undefined ? 0.707 : b, c || 0).set(a);
        for (let i = 0; i < data.length; i++) data[i] = f.run(data[i]);
      }
    }

    /** A mono buffer that layers are added into. Times are seconds from the start of the sound. */
    class Score {
      constructor(rate, seconds) {
        this.rate = rate;
        this.out = new Float32Array(Math.ceil(rate * seconds));
      }

      span(at, dur) {
        const s = Math.max(0, Math.round(at * this.rate));
        return [s, Math.max(0, Math.min(this.out.length - s, Math.round(dur * this.rate)))];
      }

      /** Filtered noise. f may be a function of time; otherwise it glides exponentially from f to f1. `amp` is RMS. */
      noise({ at = 0, dur = 0.2, amp = 1, env, type = 'bp', f = 1000, f1 = f, glide = dur, q = 0.707, mod = null, raw = false }) {
        const r = this.rate, out = this.out, [s, n] = this.span(at, dur);
        env = env || E.hit(0.001, dur / 6);
        const filt = type ? new Biquad(type, r, q) : null;
        const sweep = typeof f === 'function' || f1 !== f;
        const fade = Math.max(1, Math.min(Math.round(n * 0.15), Math.round(0.04 * r)));
        let g = 1;
        for (let i = 0; i < n; i++) {
          const t = i / r;
          if (filt && (i === 0 || (sweep && (i & 15) === 0))) {
            const fc = typeof f === 'function' ? f(t) : f1 === f ? f : f * Math.pow(f1 / f, Math.min(t / glide, 1));
            filt.set(fc);
            g = raw ? 1 : bandGain(type, fc, q, r);
          }
          let x = white();
          if (filt) x = filt.run(x) * g;
          let a = amp * env(t);
          if (mod) a *= mod(t);
          if (i > n - fade) a *= (n - i) / fade;
          out[s + i] += x * a;
        }
      }

      /** Oscillator. Pitch: f(t) function, a `drop` toward f1 with that time constant, or an exponential glide. */
      tone({ at = 0, dur = 0.2, amp = 1, env, wave = 'sine', f = 440, f1 = f, glide = dur, drop = 0, vib = null, jitter = 0, phase = 0 }) {
        const r = this.rate, out = this.out, [s, n] = this.span(at, dur);
        env = env || E.hit(0.002, dur / 5);
        const fade = Math.max(1, Math.min(Math.round(n * 0.15), Math.round(0.04 * r)));
        let p = phase, drift = 0;
        for (let i = 0; i < n; i++) {
          const t = i / r;
          let fr = typeof f === 'function' ? f(t) : drop ? f1 + (f - f1) * Math.exp(-t / drop) : f1 === f ? f : f * Math.pow(f1 / f, Math.min(t / glide, 1));
          if (vib) fr *= 1 + vib[1] * Math.sin(TAU * vib[0] * t);
          if (jitter) { drift = drift * 0.995 + white() * 0.005; fr *= 1 + jitter * drift * 4; }
          const dt = fr / r;
          p += dt;
          p -= Math.floor(p);
          let x;
          if (wave === 'sine') x = Math.sin(TAU * p);
          else if (wave === 'tri') x = 1 - 4 * Math.abs(p - 0.5);
          else if (wave === 'saw') x = 2 * p - 1 - polyblep(p, dt);
          else x = (p < 0.5 ? 1 : -1) + polyblep(p, dt) - polyblep((p + 0.5) % 1, dt);
          let a = amp * env(t);
          if (i > n - fade) a *= (n - i) / fade;
          out[s + i] += x * a;
        }
      }

      /** Struck object: a sum of exponentially decaying partials [freq, decay, gain]. */
      modes({ at = 0, amp = 1, list, attack = 0.0004, spread = 0.01 }) {
        const r = this.rate, out = this.out;
        for (const [freq, decay, gain] of list) {
          const fr = freq * (1 + rnd(-spread, spread));
          if (fr >= r * 0.46) continue;
          const [s, n] = this.span(at, decay * 7);
          const c = Math.exp(-1 / (decay * r)), w = (TAU * fr) / r;
          const cr = c * Math.cos(w), ci = c * Math.sin(w), A = amp * gain, na = Math.max(1, attack * r);
          let re = 1, im = 0;
          for (let i = 0; i < n; i++) {
            out[s + i] += im * A * (i < na ? i / na : 1);
            const nr = re * cr - im * ci;
            im = re * ci + im * cr;
            re = nr;
          }
        }
      }

      /** Plucked string (Karplus–Strong); `decay` is the time constant of the string's ring, in seconds. */
      pluck({ at = 0, f = 110, dur = 0.5, amp = 1, decay = 0.1, bright = 0.6 }) {
        const r = this.rate, out = this.out, [s, n] = this.span(at, dur);
        const N = Math.max(2, Math.round(r / f)), line = new Float32Array(N);
        const loss = Math.exp(-1 / ((r / N) * decay)); // per trip round the string
        let lp = 0;
        for (let i = 0; i < N; i++) line[i] = lp += bright * (white() - lp);
        let idx = 0;
        const fade = Math.max(1, Math.min(n, Math.round(0.004 * r)));
        for (let i = 0; i < n; i++) {
          const next = (idx + 1) % N, y = line[idx];
          line[idx] = loss * 0.5 * (y + line[next]);
          idx = next;
          out[s + i] += y * amp * (i > n - fade ? (n - i) / fade : 1);
        }
      }

      /** Friedlander blast wave: the shape of a real pressure pulse from a gunshot or explosion. */
      blast({ at = 0, amp = 1, T = 0.004, b = 1.4, soft = 7000 }) {
        const r = this.rate, out = this.out, [s, n] = this.span(at, T * 14);
        const k = 1 - Math.exp((-TAU * soft) / r);
        let y = 0;
        for (let i = 0; i < n; i++) {
          const t = i / r;
          y += k * ((1 - t / T) * Math.exp((-b * t) / T) - y);
          out[s + i] += y * amp * (i > n - 32 ? (n - i) / 32 : 1);
        }
      }

      /** N-wave: the sharp double crack of a shock front (a supersonic bullet, an arc). */
      crack({ at = 0, amp = 1, len = 0.0005 }) {
        const [s, n] = this.span(at, len);
        for (let i = 0; i < n; i++) this.out[s + i] += amp * (1 - (2 * i) / Math.max(1, n - 1));
      }

      /** Times for `n` scattered events after `at` over `spread`; `bias` > 1 crowds them early. Calls fn(t, u). */
      scatter(n, at, spread, bias, fn) {
        for (let i = 0; i < n; i++) {
          const u = Math.pow((i + Math.random()) / n, bias);
          fn(at + u * spread, u);
        }
      }

      /** Render some layers separately, run them through a chain, then mix them in. */
      bus(fn, ops) {
        const sub = new Score(this.rate, this.out.length / this.rate);
        fn(sub);
        processChain(sub.out, this.rate, ops);
        for (let i = 0; i < this.out.length; i++) this.out[i] += sub.out[i];
      }

      post(ops) { processChain(this.out, this.rate, ops); }
    }

    /** Peak short-term loudness in dB: K-weighted (as broadcast meters hear it), 50 ms windows. */
    function loudness(data, rate) {
      const k = data.slice();
      processChain(k, rate, [['hs', 1500, 0.707, 4], ['hp', 40, 0.5]]);
      const win = Math.round(rate * 0.05), hop = Math.round(rate * 0.0125);
      let best = 1e-12;
      for (let i = 0; i + win <= k.length || i === 0; i += hop) {
        let sum = 0;
        const end = Math.min(k.length, i + win);
        for (let j = i; j < end; j++) sum += k[j] * k[j];
        best = Math.max(best, sum / win);
        if (end === k.length) break;
      }
      return 10 * Math.log10(best);
    }

    /** Finish a take: strip DC, bring it to its target loudness, trim the silent tail. */
    function master(data, rate, target) {
      // DC blocker: blast pulses and thuds leave an offset that would only waste headroom.
      const R = Math.exp((-TAU * 12) / rate);
      let px = 0, py = 0;
      for (let i = 0; i < data.length; i++) { const x = data[i]; py = x - px + R * py; px = x; data[i] = py; }
      const gain = Math.pow(10, (target - loudness(data, rate)) / 20);
      let peak = 0;
      for (let i = 0; i < data.length; i++) { data[i] *= gain; peak = Math.max(peak, Math.abs(data[i])); }
      let end = data.length;
      while (end > 1 && Math.abs(data[end - 1]) < peak * 0.0003) end--;
      const out = data.slice(0, Math.min(data.length, end + 64));
      const fade = Math.min(out.length, Math.round(rate * 0.004));
      for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
      return out;
    }

    // ================================================================ building blocks

    /** Sub-bass punch: a sine whose pitch drops fast, like a kick drum. Gives a sound its weight. */
    const kick = (s, at, f, f1, drop, decay, amp) =>
      s.tone({ at, dur: decay * 7, amp, f, f1, drop, env: E.hit(0.0012, decay) });

    /** A small piece of steel striking steel: triggers, bolts, latches. */
    function click(s, at, amp, base = 2600) {
      s.modes({ at, amp, list: [[base * rnd(0.92, 1.08), 0.007, 1], [base * rnd(1.55, 1.8), 0.005, 0.8], [base * rnd(2.5, 2.9), 0.004, 0.6], [base * rnd(3.7, 4.2), 0.003, 0.4]] });
      s.noise({ at, dur: 0.008, amp: amp * 0.6, type: 'hp', f: 3500, env: E.hit(0.0001, 0.0012) });
    }

    /** Metal sliding on metal: a bolt drawn back, a part pushed home. */
    const slide = (s, at, dur, amp, f = 2400) =>
      s.noise({ at, dur, amp, type: 'bp', f, f1: f * 1.25, q: 2.5, env: E.gate(0.01, dur * 0.5, dur * 0.2), mod: (t) => 0.7 + 0.3 * Math.sin(TAU * 90 * t) });

    /** Air torn by something swung: a band of noise that peaks with the speed of the swing. */
    const whoosh = (s, at, dur, f0, f1, amp, q = 1.2) =>
      s.noise({ at, dur, amp, type: 'bp', f: f0, f1, q, env: E.bell(dur * 0.45, dur * 0.28, dur * 0.22) });

    const stoneModes = () => [[rnd(780, 1100), 0.012, 1], [rnd(1700, 2300), 0.008, 0.75], [rnd(2900, 3700), 0.006, 0.55], [rnd(4300, 5400), 0.004, 0.4]];
    const woodModes = () => [[rnd(165, 210), 0.05, 1], [rnd(385, 455), 0.032, 0.65], [rnd(700, 820), 0.02, 0.45], [rnd(1100, 1350), 0.012, 0.3]];

    /** Stone chips and grit pattering down. */
    function grit(s, at, n, spread, amp, f = 3000) {
      s.scatter(n, at, spread, 1.6, (t, u) =>
        s.noise({ at: t, dur: 0.012, amp: amp * (1 - 0.7 * u) * rnd(0.4, 1), type: 'bp', f: f * rnd(0.6, 1.5), q: 3, env: E.hit(0.0002, 0.0018) }));
    }

    /** Rubble: chunks that fall, hit and bounce, crowded early and thinning out. */
    function rubble(s, at, spread, n, amp, hard = true, size = 1) {
      s.scatter(n, at, spread, 1.8, (t, u) => {
        const k = amp * (1 - 0.75 * u) * rnd(0.35, 1);
        if (hard) {
          s.modes({ at: t, amp: k * 0.5, list: [[rnd(900, 2600) / size, rnd(0.004, 0.012), 1], [rnd(2800, 5200) / size, 0.004, 0.6]] });
          s.noise({ at: t, dur: 0.03, amp: k * 0.5, type: 'bp', f: rnd(500, 1400) / size, q: 1.2, env: E.hit(0.0004, 0.005) });
        } else s.noise({ at: t, dur: 0.05, amp: k, type: 'lp', f: rnd(350, 800) / size, env: E.hit(0.001, 0.008) });
      });
    }

    /** A blow landing on a body: a dull thud through flesh and cloth. */
    function body(s, at, k, weight = 1) {
      kick(s, at, 150 / Math.sqrt(weight), 60 / Math.sqrt(weight), 0.012, 0.045 * weight, 0.9 * k);
      s.noise({ at, dur: 0.14, amp: 0.7 * k, type: 'lp', f: 1500, f1: 450, env: E.hit(0.0008, 0.02 * weight) });
      s.noise({ at, dur: 0.08, amp: 0.35 * k, type: 'bp', f: 950, q: 1, env: E.hit(0.0005, 0.011) });
    }

    /** Electric arc: a dense, irregular crackle of tiny sparks. */
    function crackle(s, at, spread, n, amp, f = 5000) {
      s.scatter(n, at, spread, 1.4, (t, u) => {
        const k = amp * (1 - 0.8 * u) * (chance(0.15) ? 2 : rnd(0.3, 1));
        s.noise({ at: t, dur: 0.006, amp: k, type: 'hp', f: f * rnd(0.5, 1.4), q: 0.7, env: E.hit(0.0001, 0.0009) });
      });
    }

    /** Ringing metal bell partials (pickups, UI chimes): inharmonic like a real bell. */
    const chime = (s, at, f, amp, decay = 0.35) =>
      s.modes({ at, amp, list: [[f, decay, 1], [f * 2.76, decay * 0.5, 0.35], [f * 5.4, decay * 0.28, 0.18], [f * 8.93, decay * 0.15, 0.08]], spread: 0.002 });

    /** A short voiced "uh": a buzzing glottis through the formants of the vowel. */
    function grunt(s, at, k) {
      s.bus((b) => {
        b.tone({ at, dur: 0.24, amp: 1, wave: 'saw', f: rnd(150, 175), f1: rnd(92, 108), env: E.swell(0.025, 0.07), jitter: 0.03 });
        b.noise({ at, dur: 0.2, amp: 0.25, type: 'hp', f: 1200, env: E.swell(0.015, 0.05) });
      }, [['peak', rnd(600, 700), 3, 14], ['peak', rnd(1050, 1200), 4, 10], ['peak', 2500, 5, 6], ['lp', 3200], ['gain', 0.12 * k]]);
    }

    // ================================================================ surfaces


    // How each surface answers a tool (chip), gives way (break) and is set down (place).
    const SURFACE = {
      stone: {
        chip(s, at, k) { // dry stony crack with grit spraying off
          s.noise({ at, dur: 0.03, amp: 1.1 * k, type: 'hp', f: 2500, env: E.hit(0.0002, 0.004) });
          s.modes({ at, amp: 0.55 * k, list: stoneModes() });
          s.noise({ at, dur: 0.12, amp: 0.55 * k, type: 'bp', f: 900, q: 1.5, env: E.hit(0.0008, 0.016) });
          kick(s, at, 190, 90, 0.008, 0.022, 0.45 * k);
          grit(s, at + 0.004, 7, 0.07, 0.35 * k);
        },
        break(s, at, k) { // the block cracks through, drops, and its rubble rattles down
          this.chip(s, at, k);
          kick(s, at + 0.01, 120, 48, 0.02, 0.07, 0.9 * k);
          s.noise({ at: at + 0.01, dur: 0.3, amp: 0.8 * k, type: 'lp', f: 1800, f1: 260, env: E.hit(0.001, 0.06) });
          rubble(s, at + 0.04, 0.5, 22, 0.8 * k, true);
          s.noise({ at: at + 0.02, dur: 0.5, amp: 0.12 * k, type: 'bp', f: 3500, q: 0.7, env: E.swell(0.03, 0.14) });
        },
        place(s, at, k) { // a heavy block settling with a grind of grit
          kick(s, at, 125, 58, 0.012, 0.05, 1 * k);
          s.noise({ at, dur: 0.1, amp: 0.6 * k, type: 'lp', f: 900, env: E.hit(0.001, 0.02) });
          s.modes({ at, amp: 0.3 * k, list: stoneModes() });
          s.noise({ at, dur: 0.09, amp: 0.25 * k, type: 'bp', f: 2600, q: 1, env: E.hit(0.003, 0.025) });
        },
      },
      wood: {
        chip(s, at, k) { // a hollow "thock": the timber rings low
          s.noise({ at, dur: 0.02, amp: 0.7 * k, type: 'bp', f: 1600, q: 1, env: E.hit(0.0002, 0.004) });
          s.modes({ at, amp: 0.9 * k, list: woodModes() });
          kick(s, at, 230, 120, 0.008, 0.025, 0.4 * k);
          grit(s, at + 0.003, 4, 0.03, 0.2 * k, 2200);
        },
        break(s, at, k) { // fibres splinter in a rush, a last creak, then planks clatter
          this.chip(s, at, k);
          s.scatter(34, at, 0.13, 0.6, (t, u) =>
            s.noise({ at: t, dur: 0.01, amp: k * rnd(0.25, 0.9) * (0.4 + u), type: 'bp', f: rnd(1800, 6000), q: 3, env: E.hit(0.0001, 0.0015) }));
          s.noise({ at: at + 0.02, dur: 0.16, amp: 0.3 * k, type: 'bp', f: 420, f1: 300, q: 9, env: E.swell(0.04, 0.05), mod: (t) => 0.5 + 0.5 * Math.sin(TAU * 38 * t) });
          kick(s, at + 0.03, 150, 70, 0.015, 0.06, 0.7 * k);
          s.scatter(4, at + 0.17, 0.4, 1.3, (t, u) => s.modes({ at: t, amp: 0.5 * k * (1 - 0.6 * u), list: woodModes() }));
        },
        place(s, at, k) {
          kick(s, at, 170, 90, 0.01, 0.035, 0.8 * k);
          s.modes({ at, amp: 1 * k, list: woodModes() });
          s.noise({ at, dur: 0.02, amp: 0.4 * k, type: 'bp', f: 1400, q: 1, env: E.hit(0.0003, 0.004) });
        },
      },
      dirt: {
        chip(s, at, k) { // a dull bite into packed earth, crumbs flicking off
          s.noise({ at, dur: 0.14, amp: 1 * k, type: 'lp', f: 650, f1: 220, env: E.hit(0.002, 0.025) });
          kick(s, at, 120, 65, 0.01, 0.03, 0.55 * k);
          rubble(s, at + 0.01, 0.09, 7, 0.35 * k, false, 0.6);
        },
        break(s, at, k) { // the clod gives way and crumbles
          this.chip(s, at, k);
          kick(s, at + 0.015, 95, 45, 0.02, 0.06, 0.8 * k);
          rubble(s, at + 0.03, 0.35, 24, 0.65 * k, false);
          s.noise({ at: at + 0.02, dur: 0.3, amp: 0.14 * k, type: 'bp', f: 2400, q: 0.6, env: E.swell(0.03, 0.07) });
        },
        place(s, at, k) { // soft packed "plop"
          kick(s, at, 110, 55, 0.012, 0.04, 0.9 * k);
          s.noise({ at, dur: 0.12, amp: 0.8 * k, type: 'lp', f: 450, env: E.hit(0.002, 0.025) });
          rubble(s, at + 0.01, 0.05, 4, 0.2 * k, false);
        },
      },
      grass: {
        chip(s, at, k) { // earth under a mat of roots that tear
          SURFACE.dirt.chip(s, at, 0.8 * k);
          s.noise({ at, dur: 0.11, amp: 0.4 * k, type: 'bp', f: 2300, q: 2, env: E.swell(0.01, 0.03), mod: () => (chance(0.3) ? 1 : 0.25) });
          grit(s, at, 8, 0.08, 0.15 * k, 5000);
        },
        break(s, at, k) {
          SURFACE.dirt.break(s, at, 0.85 * k);
          s.noise({ at, dur: 0.18, amp: 0.45 * k, type: 'bp', f: 2000, q: 2, env: E.swell(0.02, 0.05), mod: () => (chance(0.3) ? 1 : 0.2) });
        },
        place(s, at, k) {
          SURFACE.dirt.place(s, at, k);
          grit(s, at, 10, 0.07, 0.12 * k, 5000);
        },
      },
      sand: {
        chip(s, at, k) { // a scoop of sand: a granular shush
          s.noise({ at, dur: 0.16, amp: 0.5 * k, type: 'bp', f: 3200, q: 0.6, env: E.swell(0.012, 0.04) });
          grit(s, at, 30, 0.12, 0.3 * k, 4200);
          s.noise({ at, dur: 0.1, amp: 0.4 * k, type: 'lp', f: 300, env: E.hit(0.003, 0.02) });
        },
        break(s, at, k) { // the block slumps and pours away
          s.noise({ at, dur: 0.55, amp: 0.45 * k, type: 'hp', f: 2000, env: E.swell(0.06, 0.14) });
          grit(s, at, 110, 0.45, 0.28 * k, 4200);
          kick(s, at, 90, 45, 0.02, 0.05, 0.5 * k);
          s.noise({ at, dur: 0.3, amp: 0.4 * k, type: 'lp', f: 350, env: E.swell(0.02, 0.06) });
        },
        place(s, at, k) {
          kick(s, at, 100, 50, 0.012, 0.035, 0.6 * k);
          s.noise({ at, dur: 0.14, amp: 0.4 * k, type: 'hp', f: 2500, env: E.swell(0.008, 0.035) });
          grit(s, at, 25, 0.1, 0.2 * k, 4500);
        },
      },
      leaves: {
        chip(s, at, k) { // a swat through foliage: rustle and a twig snap
          s.scatter(16, at, 0.1, 1.2, (t) => s.noise({ at: t, dur: 0.008, amp: k * rnd(0.3, 1), type: 'bp', f: rnd(2800, 7500), q: 3.5, env: E.hit(0.0002, 0.0022) }));
          s.noise({ at, dur: 0.14, amp: 0.25 * k, type: 'bp', f: 4000, q: 0.8, env: E.swell(0.015, 0.035) });
          if (chance(0.6)) click(s, at + rnd(0, 0.04), 0.3 * k, rnd(1400, 2200));
        },
        break(s, at, k) {
          s.scatter(50, at, 0.3, 1.5, (t, u) => s.noise({ at: t, dur: 0.008, amp: k * rnd(0.3, 1) * (1 - 0.6 * u), type: 'bp', f: rnd(2500, 7500), q: 3.5, env: E.hit(0.0002, 0.0022) }));
          s.noise({ at, dur: 0.35, amp: 0.3 * k, type: 'bp', f: 3500, q: 0.7, env: E.swell(0.03, 0.08) });
          for (let i = 0; i < 3; i++) click(s, at + rnd(0, 0.15), 0.35 * k, rnd(1200, 2200));
        },
        place(s, at, k) {
          s.scatter(18, at, 0.12, 1.3, (t) => s.noise({ at: t, dur: 0.008, amp: k * rnd(0.3, 1), type: 'bp', f: rnd(2500, 7000), q: 3.5, env: E.hit(0.0002, 0.002) }));
          s.noise({ at, dur: 0.06, amp: 0.4 * k, type: 'lp', f: 400, env: E.hit(0.002, 0.012) });
        },
      },
    };

    // ---------------------------------------------------------------- footsteps
    // A footfall is noise texture and damped knocks, never a pitched tone. `raw` keeps these hand-balanced.

    const burst = (s, at, type, f, q, amp, decay, attack = 0.001) =>
      s.noise({ at, dur: attack + decay * 7, amp, type, f, q, raw: true, env: E.hit(attack, decay) });

    // One contact of a boot with each surface.
    const CONTACT = {
      stone(s, at, k) { // sharp, dry click over a short heavy tap, a little grit underfoot
        burst(s, at, 'hp', 2200, 0.7, 0.9 * k, 0.003);
        burst(s, at, 'bp', rnd(2300, 2900), 3, 1.6 * k, 0.007);
        burst(s, at, 'lp', 240, 0.8, 1.6 * k, 0.014);
        for (let i = 0; i < 4; i++) burst(s, at + rnd(0.005, 0.04), 'bp', rnd(3000, 6000), 3, rnd(0.1, 0.3) * k, 0.0012);
      },
      wood(s, at, k) { // hollow knock: the plank rings low
        burst(s, at, 'bp', rnd(165, 200), 11, 9 * k, 0.028);
        burst(s, at, 'bp', rnd(390, 460), 9, 4 * k, 0.018);
        burst(s, at, 'lp', 2200, 0.7, 0.35 * k, 0.003);
      },
      dirt(s, at, k) { // dull thud with a little grit
        burst(s, at, 'lp', 420, 0.8, 2.4 * k, 0.022, 0.004);
        for (let i = 0; i < 9; i++) burst(s, at + rnd(0, 0.05), 'bp', rnd(700, 1700), 2, rnd(0.2, 0.55) * k, 0.003);
      },
      grass(s, at, k) { // soft thud under a rustle of blades
        burst(s, at, 'lp', 280, 0.7, 1.1 * k, 0.018, 0.006);
        burst(s, at, 'bp', 2600, 0.7, 0.7 * k, 0.03, 0.022);
        for (let i = 0; i < 14; i++) burst(s, at + rnd(0, 0.08), 'hp', rnd(3000, 5500), 0.8, rnd(0.08, 0.25) * k, 0.0018);
      },
      sand(s, at, k) { // long granular shush, no knock
        burst(s, at, 'bp', 3200, 0.5, 0.8 * k, 0.045, 0.035);
        for (let i = 0; i < 70; i++) burst(s, at + rnd(0, 0.13), 'bp', rnd(2000, 6500), 1.2, rnd(0.05, 0.3) * k, 0.0012);
      },
      leaves(s, at, k) { // dry, irregular crackle
        for (let i = 0; i < 26; i++) burst(s, at + rnd(0, 0.12), 'bp', rnd(2800, 7500), 3.5, rnd(0.2, 1.6) * k * (chance(0.2) ? 2 : 1), 0.0022);
      },
    };

    /** Clothes and kit moving with the body: a soft swish, and on a run a jingle of buckles. */
    function foley(s, at, k, jingle) {
      s.noise({ at, dur: 0.16, amp: 0.05 * k, type: 'bp', f: rnd(1100, 1900), q: 0.8, raw: true, env: E.bell(0.05, 0.035, 0.05) });
      if (jingle) s.modes({ at: at + rnd(0.01, 0.05), amp: 0.03 * k, list: [[rnd(3400, 4400), 0.025, 1], [rnd(5400, 6600), 0.018, 0.7], [rnd(7600, 8800), 0.012, 0.4]] });
    }

    function footfall(s, m, kind) {
      const c = CONTACT[m];
      if (kind === 'step') { // heel, then toe
        c(s, 0, 1);
        c(s, rnd(0.065, 0.09), 0.55);
        foley(s, 0, 1, false);
      } else if (kind === 'run') { // a hard heel strike, quick toe and the weight coming down
        c(s, 0, 1.25);
        c(s, rnd(0.04, 0.055), 0.75);
        burst(s, 0.004, 'lp', 160, 0.8, 1.6, 0.016, 0.003);
        foley(s, 0, 1.4, true);
      } else if (kind === 'sneak') { // rolled slowly from heel to toe, everything muted
        s.bus((b) => { c(b, 0.012, 0.6); c(b, rnd(0.11, 0.14), 0.5); }, [['lp', 2400, 0.6]]);
        foley(s, 0, 0.5, false);
      } else if (kind === 'jump') { // the push off the ground: a toe scuff and a rush of cloth
        c(s, 0, 0.7);
        s.noise({ at: 0.005, dur: 0.1, amp: 0.25, type: 'bp', f: m === 'stone' ? 2800 : 1500, q: 0.9, raw: true, env: E.swell(0.015, 0.03) });
        foley(s, 0.01, 1.8, false);
      } else { // landing: both feet and the body's weight, kit rattling
        c(s, 0, 1);
        c(s, rnd(0.012, 0.025), 0.9);
        burst(s, 0, 'lp', 140, 0.8, 5, 0.035, 0.006);
        foley(s, 0.005, 2.2, true);
      }
    }

    // ================================================================ weapons

    const WEAPON = {
      // ---- swinging and firing
      'use:pickaxe'(s) { // a short whoosh with the weight of the iron head behind it
        whoosh(s, 0, 0.2, 380, 950, 0.9, 1.1);
        whoosh(s, 0.01, 0.2, 170, 320, 0.6, 0.9);
        s.noise({ at: 0, dur: 0.12, amp: 0.12, type: 'bp', f: 1500, q: 0.8, env: E.swell(0.02, 0.04) });
      },
      'use:sword'(s) { // a long bright swish that rises and falls, the edge singing
        const f = (t) => 1200 + 4200 * Math.exp(-(((t - 0.1) / 0.06) ** 2));
        s.noise({ dur: 0.3, amp: 1, type: 'bp', f, q: 2.2, env: E.bell(0.1, 0.06, 0.07) });
        s.noise({ dur: 0.3, amp: 0.4, type: 'bp', f: (t) => f(t) * 0.45, q: 1.2, env: E.bell(0.1, 0.06, 0.08) });
        s.noise({ dur: 0.3, amp: 0.22, type: 'bp', f: (t) => f(t) * 1.6, q: 14, env: E.bell(0.105, 0.05, 0.06) });
        s.modes({ at: 0.02, amp: 0.035, list: [[rnd(3000, 3300), 0.25, 1], [rnd(4500, 4800), 0.18, 0.6], [rnd(6900, 7300), 0.12, 0.3]] });
      },
      'use:hammer'(s) { // a slow, deep heave of a great weight through the air
        whoosh(s, 0, 0.5, 110, 420, 1.1, 1.3);
        whoosh(s, 0.04, 0.45, 300, 900, 0.45, 1.5);
        // The air shoved aside by the head: a deep "vwoom" you feel more than hear.
      s.tone({ dur: 0.5, amp: 3, f: (t) => 55 + 45 * Math.exp(-(((t - 0.22) / 0.1) ** 2)), env: E.bell(0.22, 0.12, 0.12) });
      s.noise({ dur: 0.5, amp: 1.1, type: 'lp', f: 170, env: E.bell(0.22, 0.12, 0.1) });
        s.noise({ at: 0.02, dur: 0.12, amp: 0.1, type: 'bp', f: 1800, q: 6, env: E.swell(0.04, 0.03) }); // the haft creaks
        s.post([['drive', 1.4]]);
      },
      'use:bow'(s) { // the string slaps forward and stops: a hard "thwack", a short buzzing twang, the arrow fwipping away
        // Release: the string snapping out of the fingers and slamming into its stop.
        s.noise({ dur: 0.02, amp: 1.2, type: 'bp', f: 2600, q: 0.9, env: E.hit(0.0002, 0.003) });
        click(s, 0.001, 0.25, 1700);
        // The limbs whipping forward: a woody, chesty thunk.
        s.bus((b) => {
          kick(b, 0.002, 150, 62, 0.012, 0.045, 1.3);
          b.noise({ at: 0.002, dur: 0.15, amp: 1, type: 'lp', f: 420, env: E.hit(0.001, 0.028) });
          b.modes({ at: 0.002, amp: 0.5, list: woodModes() });
        }, [['drive', 1.8]]);
        // The string's twang: pitch settling as it stops, buzzing against the limbs, damped fast.
        const f = rnd(135, 160);
        s.tone({ at: 0.003, dur: 0.2, amp: 0.5, wave: 'tri', f: f * 1.5, f1: f, drop: 0.012, env: E.hit(0.001, 0.045), vib: [rnd(30, 36), 0.04] });
        s.tone({ at: 0.003, dur: 0.12, amp: 0.25, wave: 'saw', f: f * 3, f1: f * 2, drop: 0.01, env: E.hit(0.001, 0.02) });
        s.noise({ at: 0.004, dur: 0.12, amp: 0.3, type: 'bp', f: 900, q: 3, env: E.hit(0.001, 0.025), mod: (t) => (Math.sin(TAU * f * t) > 0.6 ? 1 : 0.2) });
        // The arrow leaving: a fletched "fwip" that drops in pitch as it goes.
        s.noise({ at: 0.012, dur: 0.22, amp: 0.55, type: 'bp', f: 3400, f1: 800, q: 1.6, env: E.bell(0.05, 0.025, 0.05), mod: (t) => 0.7 + 0.3 * Math.sin(TAU * 75 * t) });
      },
      'use:rifle'(s) { // supersonic crack over a heavy muzzle blast, a ringing action, then the bolt worked
        s.crack({ amp: 1.3, len: rnd(0.0003, 0.0005) });
        s.noise({ dur: 0.03, amp: 0.8, type: 'hp', f: 3000, env: E.hit(0.0001, 0.004) });
        s.bus((b) => {
          b.blast({ amp: 2.2, T: 0.0028, soft: 9000 });
          b.noise({ dur: 0.3, amp: 1.3, type: 'lp', f: 9000, f1: 400, glide: 0.08, env: E.hit(0.0003, 0.028) });
          kick(b, 0, 150, 45, 0.02, 0.075, 1.2);
          kick(b, 0.002, 70, 38, 0.04, 0.1, 0.5);
          b.noise({ dur: 0.4, amp: 0.9, type: 'lp', f: 220, env: E.hit(0.001, 0.07) }); // the chest-thump of the blast
          b.noise({ dur: 0.2, amp: 0.6, type: 'bp', f: 850, q: 1, env: E.hit(0.0005, 0.03) });
        }, [['drive', 2.6]]);
        s.modes({ at: 0.001, amp: 0.06, list: [[rnd(1200, 1320), 0.06, 1], [rnd(2700, 2850), 0.035, 0.7], [rnd(4050, 4250), 0.02, 0.5]] });
        s.noise({ at: 0.01, dur: 0.5, amp: 0.2, type: 'lp', f: 1400, f1: 180, env: E.swell(0.02, 0.12) }); // gas and air rushing
        // Bolt: lift, draw back, push home, turn down.
        const b = rnd(0.42, 0.47);
        click(s, b, 0.16, 2100);
        slide(s, b + 0.03, 0.07, 0.07, 2300);
        click(s, b + 0.1, 0.22, 1800);
        slide(s, b + 0.19, 0.06, 0.06, 2600);
        click(s, b + 0.25, 0.2, 2000);
        click(s, b + 0.3, 0.18, 1600);
        kick(s, b + 0.3, 220, 140, 0.01, 0.02, 0.06);
      },
      'use:blunderbuss'(s) { // flint snaps, the pan flashes, then a huge black-powder roar with a smoky tail
        click(s, 0, 0.35, 1500);
        s.noise({ dur: 0.02, amp: 0.4, type: 'bp', f: 4200, q: 2, env: E.hit(0.0002, 0.005) });
        s.noise({ at: 0.012, dur: 0.06, amp: 0.3, type: 'hp', f: 1500, env: E.swell(0.008, 0.012) });
        const d = rnd(0.04, 0.05); // lock time
        s.bus((b) => {
          b.blast({ at: d, amp: 2.6, T: 0.0045, soft: 6000 });
          b.noise({ at: d, dur: 0.5, amp: 1.4, type: 'lp', f: 6000, f1: 280, glide: 0.15, env: E.hit(0.0006, 0.06) });
          kick(b, d, 115, 36, 0.035, 0.12, 1.3);
          kick(b, d + 0.004, 55, 30, 0.06, 0.16, 0.6);
          b.noise({ at: d, dur: 0.7, amp: 1, type: 'lp', f: 200, env: E.hit(0.002, 0.12) });
          b.noise({ at: d, dur: 0.3, amp: 0.5, type: 'bp', f: 650, q: 0.9, env: E.hit(0.001, 0.05) });
        }, [['drive', 2.2]]);
        s.modes({ at: d, amp: 0.05, list: [[rnd(400, 440), 0.25, 1], [rnd(1100, 1160), 0.15, 0.6], [rnd(2180, 2260), 0.1, 0.4]] }); // the brass bell mouth
        grit(s, d + 0.005, 10, 0.04, 0.18, 3500); // pellets and wadding leaving
        s.noise({ at: d + 0.05, dur: 1.2, amp: 0.3, type: 'lp', f: 700, f1: 120, env: E.swell(0.05, 0.3), mod: (t) => 0.75 + 0.25 * Math.sin(TAU * 7 * t + 1) });
      },
      'use:rocket'(s) { // the motor lights with a thump and a blast out the back of the tube
        click(s, 0, 0.25, 1800);
        s.bus((b) => {
          b.blast({ at: 0.012, amp: 2.6, T: 0.009, soft: 3500 });
          kick(b, 0.012, 85, 30, 0.04, 0.16, 1.7);
          kick(b, 0.016, 45, 26, 0.08, 0.2, 0.8);
          b.noise({ at: 0.012, dur: 0.8, amp: 1.2, type: 'lp', f: 200, env: E.hit(0.002, 0.14) }); // the shove of the back-blast
          b.noise({ at: 0.012, dur: 0.6, amp: 1.2, type: 'lp', f: 4500, f1: 500, glide: 0.25, env: E.hit(0.004, 0.09) });
          b.noise({ at: 0.012, dur: 0.5, amp: 0.6, type: 'bp', f: 220, q: 5, env: E.hit(0.002, 0.08) }); // the tube booms
        }, [['drive', 2.4]]);
        s.noise({ at: 0.03, dur: 0.75, amp: 0.4, type: 'bp', f: 1400, f1: 900, q: 1, env: E.swell(0.06, 0.12), mod: () => (chance(0.25) ? 1.5 : 0.8) });
      },
      'use:rail'(s) { // a thunderclap of discharge: shock crack, arcing, a deep roll, the rails ringing, then the coil recharging
        s.crack({ amp: 1.4, len: 0.0004 });
        s.noise({ dur: 0.06, amp: 1.1, type: 'hp', f: 1800, env: E.hit(0.0001, 0.012) });
        crackle(s, 0.002, 0.28, 90, 0.5, 5500);
        s.bus((b) => {
          b.blast({ amp: 1.8, T: 0.005, soft: 5000 });
          kick(b, 0, 95, 32, 0.045, 0.14, 1.2);
          b.noise({ dur: 1, amp: 0.7, type: 'lp', f: 420, f1: 80, env: E.hit(0.004, 0.22), mod: (t) => 0.6 + 0.4 * Math.abs(Math.sin(TAU * 4.5 * t + Math.sin(TAU * 1.7 * t))) });
          b.tone({ dur: 0.4, amp: 0.45, wave: 'saw', f: 180, f1: 55, drop: 0.08, env: E.hit(0.002, 0.08), jitter: 0.06 });
        }, [['drive', 2.4]]);
        // The old rail's signature: a bright falling zap, now riding on the thunder.
        s.noise({ dur: 0.07, amp: 0.5, type: 'hp', f: 5000, f1: 2500, env: E.hit(0.001, 0.016) });
        s.tone({ dur: 0.45, amp: 0.42, wave: 'saw', f: 3200, f1: 90, env: E.hit(0.002, 0.11) });
        s.tone({ at: 0.01, dur: 0.5, amp: 0.24, wave: 'square', f: 1610, f1: 55, env: E.hit(0.002, 0.12) });
        s.tone({ dur: 0.4, amp: 0.4, f: 70, f1: 35, env: E.hit(0.002, 0.1) });
        s.modes({ at: 0.003, amp: 0.05, list: [[rnd(1820, 1900), 0.4, 1], [rnd(2950, 3050), 0.3, 0.7], [rnd(4380, 4460), 0.22, 0.5], [rnd(6180, 6280), 0.15, 0.3]] });
        // Capacitor recharge: a thin rising whine.
        s.tone({ at: 0.3, dur: 0.95, amp: 0.035, f: 700, f1: 4600, env: E.gate(0.15, 0.6, 0.06), vib: [23, 0.01] });
        s.tone({ at: 0.3, dur: 0.95, amp: 0.012, f: 1400, f1: 9200, env: E.gate(0.15, 0.6, 0.06) });
      },

      // ---- landing on a person
      'hit:pickaxe'(s) { body(s, 0, 1); s.modes({ amp: 0.3, list: [[rnd(1400, 1550), 0.06, 1], [rnd(2250, 2450), 0.04, 0.7], [rnd(3800, 4000), 0.025, 0.4]] }); },
      'hit:sword'(s) { // a slicing "shhk", the steel ringing, the weight of the blow
        body(s, 0.004, 0.75);
        s.noise({ dur: 0.12, amp: 0.8, type: 'hp', f: 6500, f1: 2400, env: E.swell(0.004, 0.025) });
        s.noise({ dur: 0.08, amp: 0.4, type: 'bp', f: 3000, q: 2, env: E.hit(0.001, 0.015) });
        s.modes({ amp: 0.09, list: [[rnd(3050, 3150), 0.3, 1], [rnd(4600, 4700), 0.22, 0.6], [rnd(6950, 7100), 0.14, 0.35]] });
      },
      'hit:hammer'(s) { // a crushing blow: deep impact, cracks, and the iron head's clang
        s.bus((b) => {
          body(b, 0, 1.2, 1.6);
          kick(b, 0, 105, 36, 0.03, 0.08, 1.2);
          b.noise({ dur: 0.35, amp: 0.9, type: 'lp', f: 200, env: E.hit(0.001, 0.06) });
          b.blast({ amp: 1.2, T: 0.006, soft: 3500 });
        }, [['drive', 2]]);
        s.scatter(4, 0.003, 0.03, 1, (t) => s.noise({ at: t, dur: 0.012, amp: rnd(0.3, 0.6), type: 'bp', f: rnd(1200, 2600), q: 2, env: E.hit(0.0002, 0.002) }));
        s.modes({ amp: 0.12, list: [[rnd(310, 330), 0.3, 1], [rnd(505, 525), 0.2, 0.7], [rnd(870, 910), 0.12, 0.4]] });
      },
      'hit:drill'(s) { // the bit tearing in, the motor bogging down
        body(s, 0, 0.7);
        s.noise({ dur: 0.2, amp: 0.6, type: 'bp', f: 2400, f1: 1600, q: 3, env: E.swell(0.005, 0.05), mod: (t) => 0.5 + 0.5 * Math.sin(TAU * 62 * t) });
        s.tone({ dur: 0.2, amp: 0.2, wave: 'saw', f: 170, f1: 115, env: E.swell(0.005, 0.06) });
      },
      'hit:bow'(s) { // an arrowhead punches in and the shaft quivers
        body(s, 0, 0.9);
        kick(s, 0, 240, 95, 0.006, 0.025, 0.6);
        s.tone({ at: 0.004, dur: 0.25, amp: 0.12, wave: 'tri', f: rnd(150, 190), env: E.hit(0.002, 0.06), vib: [rnd(28, 34), 0.06] });
      },
      'hit:rifle'(s) { // the round smacks home: a sharp snap and a heavy thud
        s.noise({ dur: 0.015, amp: 0.7, type: 'hp', f: 3500, env: E.hit(0.0001, 0.002) });
        body(s, 0.001, 1.1, 1.4);
      },
      'hit:blunderbuss'(s) { // a spray of pellets peppering a body
        s.scatter(9, 0, 0.035, 1.2, (t) => { kick(s, t, 180, 90, 0.006, 0.012, rnd(0.15, 0.3)); s.noise({ at: t, dur: 0.02, amp: rnd(0.25, 0.5), type: 'bp', f: rnd(900, 1800), q: 1.5, env: E.hit(0.0003, 0.004) }); });
        body(s, 0, 0.8, 1.3);
      },
      'hit:rail'(s) { // a searing zap: sparks, sizzle, a hum dying away
        body(s, 0, 0.9);
        crackle(s, 0, 0.18, 50, 0.5, 4500);
        s.noise({ dur: 0.35, amp: 0.25, type: 'hp', f: 4000, env: E.swell(0.005, 0.1) });
        s.tone({ dur: 0.3, amp: 0.25, wave: 'saw', f: 900, f1: 110, glide: 0.2, env: E.hit(0.001, 0.08) });
      },
      'hit:rocket'(s) { body(s, 0, 1.1, 1.8); grit(s, 0.005, 12, 0.08, 0.25, 2400); },
      'hit:cube'(s) { body(s, 0, 1.2, 2); },
      'hit:fall'(s) { // a bad landing: a jarring thump and a grunt
        body(s, 0, 1.2, 2);
        grunt(s, 0.02, 1);
      },

      // ---- projectiles striking a block (rockets explode instead)
      'wall:bow'(s) { // the head bites into the block and the shaft quivers
        s.noise({ dur: 0.02, amp: 0.8, type: 'bp', f: 1800, q: 1.2, env: E.hit(0.0002, 0.003) });
        kick(s, 0, 300, 140, 0.006, 0.02, 0.6);
        s.tone({ at: 0.003, dur: 0.32, amp: 0.3, wave: 'tri', f: rnd(160, 200), env: E.hit(0.002, 0.08), vib: [rnd(40, 48), 0.07] });
      },
      'wall:rifle'(s) { // a hard "tchk" and spray of chips, sometimes a ricochet's whine
        s.noise({ dur: 0.03, amp: 1, type: 'hp', f: 2500, env: E.hit(0.0001, 0.004) });
        s.noise({ dur: 0.08, amp: 0.7, type: 'bp', f: 1900, f1: 1100, q: 3, env: E.hit(0.0004, 0.014) });
        kick(s, 0, 200, 90, 0.008, 0.025, 0.5);
        grit(s, 0.004, 10, 0.12, 0.35, 3000);
        if (chance(0.4)) s.tone({ at: 0.006, dur: 0.3, amp: 0.1, f: rnd(2600, 3400), f1: rnd(900, 1400), env: E.hit(0.004, 0.08), vib: [rnd(30, 60), 0.02] });
      },
      'wall:blunderbuss'(s) { // pellets spattering a wall
        s.scatter(9, 0, 0.03, 1.1, (t) => { s.noise({ at: t, dur: 0.012, amp: rnd(0.4, 0.9), type: 'bp', f: rnd(1800, 4200), q: 3, env: E.hit(0.0002, 0.0025) }); });
        grit(s, 0.01, 10, 0.1, 0.25, 2600);
      },
      'wall:rail'(s) { // the bolt bores in: a sizzling flash and a muffled thump
        s.crack({ amp: 0.6, len: 0.0003 });
        crackle(s, 0, 0.2, 60, 0.5, 6000);
        s.noise({ dur: 0.3, amp: 0.4, type: 'hp', f: 5500, f1: 3000, env: E.swell(0.003, 0.07) });
        kick(s, 0, 140, 50, 0.015, 0.06, 0.6);
        s.tone({ dur: 0.18, amp: 0.15, wave: 'square', f: 2400, f1: 300, env: E.hit(0.001, 0.04) });
      },

      // ---- something passing close to your head
      'flyby:rifle'(s) { // the snap of a supersonic round and a fast zip
        s.crack({ amp: 1.2, len: 0.00035 });
        s.noise({ dur: 0.012, amp: 0.6, type: 'hp', f: 4000, env: E.hit(0.0001, 0.0015) });
        s.noise({ dur: 0.08, amp: 0.4, type: 'bp', f: 4200, f1: 1600, q: 2.5, env: E.swell(0.005, 0.015) });
      },
      'flyby:rail'(s) { // a crackling, buzzing tear through the air
        s.crack({ amp: 1.1, len: 0.0004 });
        crackle(s, 0, 0.12, 40, 0.5, 6000);
        s.tone({ dur: 0.2, amp: 0.3, wave: 'saw', f: 220, f1: 120, env: E.swell(0.01, 0.04), jitter: 0.1 });
        s.noise({ dur: 0.2, amp: 0.5, type: 'bp', f: 3000, f1: 1100, q: 1.5, env: E.swell(0.015, 0.04) });
      },
      'flyby:bow'(s) { // the fletching's flutter: a "fwip" past your ear
        s.noise({ dur: 0.18, amp: 1, type: 'bp', f: 1900, f1: 700, q: 1.6, env: E.bell(0.06, 0.03, 0.05), mod: (t) => 0.7 + 0.3 * Math.sin(TAU * 85 * t) });
      },
      'flyby:blunderbuss'(s) { // pellets whizzing by
        s.scatter(3, 0, 0.04, 1, (t) => s.noise({ at: t, dur: 0.07, amp: rnd(0.5, 1), type: 'bp', f: rnd(3000, 3800), f1: rnd(1600, 2000), q: 6, env: E.bell(0.025, 0.012, 0.025) }));
      },

      // ---- the tool's own noise while digging
      'dig:pickaxe'(s) { // the iron point rings off something hard
        s.modes({ amp: 0.7, list: [[rnd(1700, 1800), 0.06, 1], [rnd(2720, 2860), 0.045, 0.7], [rnd(4100, 4300), 0.03, 0.45], [rnd(5900, 6200), 0.02, 0.25]] });
        s.noise({ dur: 0.02, amp: 0.5, type: 'hp', f: 3000, env: E.hit(0.0001, 0.003) });
        kick(s, 0, 220, 120, 0.006, 0.02, 0.3);
      },
      'dig:pickaxe:soft'(s) { // into something soft: mostly the thud of the haft
        kick(s, 0, 160, 80, 0.01, 0.03, 0.8);
        s.noise({ dur: 0.08, amp: 0.4, type: 'lp', f: 900, env: E.hit(0.001, 0.015) });
        s.modes({ amp: 0.1, list: [[rnd(1700, 1800), 0.03, 1], [rnd(2720, 2860), 0.02, 0.6]] });
      },
      'dig:sword'(s) { // the blade hacks and scrapes
        s.noise({ dur: 0.12, amp: 0.8, type: 'bp', f: 4200, f1: 2600, q: 4, env: E.hit(0.003, 0.03) });
        s.modes({ amp: 0.15, list: [[rnd(3050, 3150), 0.12, 1], [rnd(4600, 4700), 0.08, 0.6]] });
        kick(s, 0, 200, 100, 0.006, 0.02, 0.35);
      },
      'drill:start'(s) { click(s, 0, 0.6, 1900); kick(s, 0, 180, 120, 0.006, 0.015, 0.2); },

      // ---- bigger events
      smash(s) { // the war hammer shatters a chunk of the world: a deep blow, a crash, and a rain of rubble
        s.bus((b) => {
          b.blast({ amp: 2, T: 0.008, soft: 3000 });
          kick(b, 0, 85, 28, 0.045, 0.2, 1.5);
          kick(b, 0.003, 46, 26, 0.08, 0.22, 0.6);
          b.noise({ dur: 0.9, amp: 0.9, type: 'lp', f: 180, env: E.hit(0.002, 0.18) });
          b.noise({ dur: 0.6, amp: 1.2, type: 'lp', f: 3000, f1: 220, glide: 0.25, env: E.hit(0.0008, 0.1) });
        }, [['drive', 2.4]]);
        s.noise({ dur: 0.05, amp: 0.7, type: 'hp', f: 2000, env: E.hit(0.0002, 0.006) });
        for (let i = 0; i < 6; i++) s.modes({ at: rnd(0, 0.03), amp: 0.25, list: stoneModes() });
        rubble(s, 0.05, 1.2, 70, 0.6, true, 1);
        rubble(s, 0.05, 0.8, 18, 0.7, true, 2.2);
        s.noise({ at: 0.03, dur: 1.4, amp: 0.15, type: 'bp', f: 3000, q: 0.6, env: E.swell(0.05, 0.4) });
      },
      explosion(s) { // pressure wave, fireball roar, a long rolling boom and debris falling all around
        s.bus((b) => {
          b.blast({ amp: 2.6, T: 0.016, soft: 2500 });
          kick(b, 0, 70, 24, 0.09, 0.35, 1.4);
          kick(b, 0.005, 40, 22, 0.15, 0.4, 0.6);
          b.noise({ dur: 1.2, amp: 1.5, type: 'lp', f: 5000, f1: 140, glide: 0.5, env: E.hit(0.001, 0.2) });
          b.noise({ dur: 3, amp: 0.7, type: 'lp', f: 320, f1: 60, env: E.swell(0.06, 0.75), mod: (t) => 0.55 + 0.45 * Math.abs(Math.sin(TAU * 2.3 * t + 2 * Math.sin(TAU * 0.9 * t))) });
        }, [['drive', 2.6]]);
        s.noise({ dur: 0.04, amp: 1, type: 'hp', f: 2200, env: E.hit(0.0002, 0.007) });
        s.noise({ at: 0.02, dur: 0.6, amp: 0.25, type: 'bp', f: 1200, q: 0.7, env: E.hit(0.01, 0.12), mod: () => (chance(0.2) ? 1.6 : 0.7) }); // crackling fire
        rubble(s, 0.2, 2.2, 90, 0.45, true, 1);
        rubble(s, 0.15, 1.6, 30, 0.6, false, 1.6);
        s.noise({ at: 0.15, dur: 2.8, amp: 0.1, type: 'bp', f: 3200, q: 0.6, env: E.swell(0.2, 0.45) });
      },
      hurt(s) { // a blow lands on you: a muffled thump inside the head and a grunt
        body(s, 0, 1, 1.5);
        s.post([['lp', 1800]]);
        grunt(s, 0.015, 1);
      },

      // ---- interface cues
      confirm(s) { // hit marker: a crisp, dry tick
        s.noise({ dur: 0.01, amp: 0.8, type: 'bp', f: 5200, q: 2, env: E.hit(0.0001, 0.0015) });
        s.tone({ dur: 0.05, amp: 0.35, f: 1900, env: E.hit(0.0005, 0.012) });
        s.tone({ at: 0.028, dur: 0.05, amp: 0.25, f: 2850, env: E.hit(0.0005, 0.01) });
      },
      pickup(s) { // a soft chime and the clink of a part pocketed
        chime(s, 0, 1318, 0.5, 0.3);
        chime(s, 0.07, 1976, 0.4, 0.4);
        click(s, 0.005, 0.15, 3000);
      },
      assemble(s) { // parts clacking home, the action locking, a bright rising chime
        click(s, 0, 0.5, 1700);
        slide(s, 0.05, 0.08, 0.15, 2000);
        click(s, 0.14, 0.6, 1500);
        kick(s, 0.14, 200, 100, 0.01, 0.04, 0.5);
        [523, 659, 784, 1047].forEach((f, i) => chime(s, 0.22 + i * 0.075, f, 0.35, 0.45));
      },
      alarm(s) { // klaxon: three hard, nasal blasts
        s.bus((b) => {
          for (const d of [0, 0.27, 0.54]) {
            b.tone({ at: d, dur: 0.22, amp: 0.5, wave: 'saw', f: 620, f1: 470, env: E.gate(0.01, 0.17, 0.02) });
            b.tone({ at: d, dur: 0.22, amp: 0.35, wave: 'square', f: 932, f1: 705, env: E.gate(0.01, 0.17, 0.02) });
          }
        }, [['peak', 1300, 2, 10], ['peak', 2600, 3, 6], ['drive', 1.6], ['hp', 250]]);
      },
      beep(s) { // the planted cube's piezo beep
        s.tone({ dur: 0.08, amp: 0.6, wave: 'square', f: 2730, env: E.gate(0.002, 0.065, 0.004) });
        s.post([['bp', 2730, 3]]);
      },
      cube(s) { // a shimmer of the cube's power: a bright arpeggio over an airy swell
        [880, 1109, 1319, 1760].forEach((f, i) => chime(s, i * 0.05, f, 0.3, 0.5));
        s.noise({ dur: 0.6, amp: 0.15, type: 'bp', f: 2000, f1: 7000, q: 2, env: E.swell(0.25, 0.12) });
      },
      empty(s) { // dry fire: the hammer falls on nothing
        click(s, 0, 0.9, 2300);
        kick(s, 0, 260, 160, 0.004, 0.01, 0.25);
        click(s, 0.09, 0.4, 1900);
      },
    };

    // ================================================================ catalogue

    // Each sound: range (blocks it carries), loud (target loudness, dB), send (reverb), takes,
    // dur (seconds rendered), pitch (random playback-rate spread), render(score).
    const SOUNDS = {};
    const def = (name, range, loud, send, dur, render, extra) =>
      (SOUNDS[name] = Object.assign({ range, loud, send, dur, render, takes: 4, pitch: 0.035 }, extra));

    def('use:pickaxe', 30, -14, 0.15, 0.3, WEAPON['use:pickaxe']);
    def('use:sword', 30, -11.5, 0.15, 0.35, WEAPON['use:sword']);
    def('use:hammer', 45, -8.5, 0.2, 0.6, WEAPON['use:hammer']);
    def('use:bow', 38, -9, 0.2, 0.5, WEAPON['use:bow']);
    def('use:rifle', 75, -8, 0.6, 0.95, WEAPON['use:rifle'], { pitch: 0.025 });
    def('use:blunderbuss', 90, -7, 0.65, 1.4, WEAPON['use:blunderbuss'], { pitch: 0.03 });
    def('use:rocket', 95, -7, 0.65, 0.9, WEAPON['use:rocket']);
    def('use:rail', 105, -8, 0.6, 1.3, WEAPON['use:rail'], { pitch: 0.02 });
    for (const w of ['pickaxe', 'sword', 'hammer', 'drill', 'bow', 'rifle', 'blunderbuss', 'rail', 'rocket', 'cube', 'fall']) {
      def('hit:' + w, w === 'hammer' ? 45 : 34, w === 'hammer' ? -10 : -13, 0.15, w === 'fall' ? 0.4 : 0.45, WEAPON['hit:' + w]);
    }
    def('wall:bow', 28, -16, 0.15, 0.4, WEAPON['wall:bow']);
    def('wall:rifle', 32, -14, 0.2, 0.35, WEAPON['wall:rifle']);
    def('wall:blunderbuss', 28, -16, 0.15, 0.2, WEAPON['wall:blunderbuss']);
    def('wall:rail', 42, -13, 0.25, 0.35, WEAPON['wall:rail']);
    def('flyby:rifle', 8, -12, 0.1, 0.12, WEAPON['flyby:rifle']);
    def('flyby:rail', 8, -12, 0.1, 0.25, WEAPON['flyby:rail']);
    def('flyby:bow', 6, -18, 0, 0.2, WEAPON['flyby:bow']);
    def('flyby:blunderbuss', 6, -18, 0, 0.12, WEAPON['flyby:blunderbuss']);
    def('dig:pickaxe', 30, -17, 0.12, 0.3, WEAPON['dig:pickaxe']);
    def('dig:pickaxe:soft', 26, -19, 0.08, 0.2, WEAPON['dig:pickaxe:soft']);
    def('dig:sword', 24, -17, 0.1, 0.3, WEAPON['dig:sword']);
    def('drill:start', 30, -20, 0.05, 0.08, WEAPON['drill:start']);
    def('smash', 65, -7, 0.55, 1.6, WEAPON.smash, { takes: 3 });
    def('explosion', 130, -5, 0.7, 3, WEAPON.explosion, { takes: 3, deafen: 1, pitch: 0.06 });
    def('hurt', 0, -13, 0, 0.3, WEAPON.hurt);
    def('confirm', 0, -16, 0, 0.09, WEAPON.confirm, { takes: 2, pitch: 0.01 });
    def('pickup', 0, -17, 0, 0.6, WEAPON.pickup, { takes: 2, pitch: 0.01 });
    def('assemble', 0, -14, 0, 1, WEAPON.assemble, { takes: 1, pitch: 0 });
    def('alarm', 0, -12, 0, 0.8, WEAPON.alarm, { takes: 1, pitch: 0 });
    def('beep', 110, -16, 0.15, 0.1, WEAPON.beep, { takes: 1, pitch: 0 });
    def('cube', 0, -16, 0, 0.8, WEAPON.cube, { takes: 1, pitch: 0 });
    def('empty', 0, -17, 0, 0.15, WEAPON.empty, { takes: 2 });
    // The drill's motor runs as a held voice (see SUSTAIN); these names route to it.
    // Held just past the next event (swings every 0.14 s, digs every 0.25 s), so it stops with the action.
    def('use:drill', 48, 0, 0, 0, null, { sustain: 'drill', load: 0, hold: 0.145 });
    def('dig:drill', 48, 0, 0, 0, null, { sustain: 'drill', load: 1, hold: 0.26 });

    for (const m in SURFACE) {
      const sf = SURFACE[m];
      // Chipping at, breaking and placing a block.
      def('block:' + m, 30, -16, 0.12, 0.25, (s) => sf.chip(s, 0, 1));
      def('break:' + m, 38, -13, 0.2, m === 'sand' ? 0.7 : 0.75, (s) => sf.break(s, 0, 1), { takes: 3 });
      def('place:' + m, 28, -16, 0.1, m === 'wood' ? 0.4 : 0.3, (s) => sf.place(s, 0, 1), { takes: 3 });
      // Footsteps: deliberately far quieter than weapons. Own steps are turned down again in main.js.
      const foot = { takes: 6, pitch: 0.06 };
      def('step:' + m, 22, -26, 0.06, 0.32, (s) => footfall(s, m, 'step'), foot);
      def('run:' + m, 26, -23, 0.06, 0.3, (s) => footfall(s, m, 'run'), foot);
      def('sneak:' + m, 12, -35, 0.04, 0.34, (s) => footfall(s, m, 'sneak'), foot);
      def('jump:' + m, 20, -29, 0.05, 0.25, (s) => footfall(s, m, 'jump'), foot);
      def('land:' + m, 28, -19, 0.08, 0.32, (s) => footfall(s, m, 'land'), foot);
    }

    // Seamless loops for held voices. Partials complete whole cycles in the loop so it repeats cleanly.
    const LOOPS = {
      'drill:motor': [1, -12, (s) => { // brushed motor snarl and gear whine
        const f = 148;
        s.tone({ dur: 1.1, amp: 0.5, wave: 'saw', f, env: E.flat, vib: [6, 0.005] });
        s.tone({ dur: 1.1, amp: 0.25, wave: 'square', f: f * 2, env: E.flat, vib: [6, 0.005] });
        s.tone({ dur: 1.1, amp: 0.09, f: f * 12, env: E.flat, vib: [6, 0.008] });
        s.tone({ dur: 1.1, amp: 0.05, f: f * 19, env: E.flat });
        s.noise({ dur: 1.1, amp: 0.35, type: 'bp', f: 3500, q: 0.8, env: E.flat, mod: (t) => 0.55 + 0.45 * Math.sin(TAU * f * t) });
        s.noise({ dur: 1.1, amp: 0.2, type: 'lp', f: 250, env: E.flat });
        s.post([['peak', 300, 1, 4], ['drive', 1.6]]);
      }],
      'drill:grind': [1, -14, (s) => { // the bit chewing into a block: chatter and crunch
        s.noise({ dur: 1.1, amp: 0.6, type: 'bp', f: 2200, q: 1.4, env: E.flat, mod: (t) => 0.6 + 0.4 * Math.sin(TAU * 37 * t) });
        s.noise({ dur: 1.1, amp: 0.45, type: 'lp', f: 320, env: E.flat, mod: (t) => 0.7 + 0.3 * Math.sin(TAU * 11 * t) });
        s.scatter(60, 0, 1.1, 1, (t) => s.noise({ at: t, dur: 0.012, amp: rnd(0.3, 0.8), type: 'bp', f: rnd(1200, 4000), q: 2, env: E.hit(0.0002, 0.002) }));
        s.post([['drive', 1.4]]);
      }],
      'rocket:flight': [1.2, -10, (s) => { // the motor's ragged roar
        s.noise({ dur: 1.3, amp: 0.8, type: 'lp', f: 900, env: E.flat, mod: (t) => 0.8 + 0.2 * Math.sin(TAU * 5 * t) });
        s.noise({ dur: 1.3, amp: 0.45, type: 'bp', f: 1800, q: 1.2, env: E.flat });
        s.noise({ dur: 1.3, amp: 0.4, type: 'hp', f: 2500, env: E.flat, mod: () => (chance(0.08) ? 2.5 : 0.4) });
        s.tone({ dur: 1.3, amp: 0.5, f: 55, env: E.flat, jitter: 0.05 });
        s.noise({ dur: 1.3, amp: 0.7, type: 'lp', f: 160, env: E.flat, mod: (t) => 0.75 + 0.25 * Math.sin(TAU * 3 * t) });
        s.post([['drive', 1.8]]);
      }],
    };

    /** Render one take of a sound (or a loop) as a mono Float32Array. */
    function renderTake(name, rate) {
      const loop = LOOPS[name];
      if (loop) {
        const [seconds, loud, recipe] = loop, xf = 0.08;
        const s = new Score(rate, seconds + xf);
        recipe(s);
        const L = Math.round(seconds * rate), X = Math.round(xf * rate), a = s.out, out = new Float32Array(L);
        out.set(a.subarray(0, L));
        for (let i = 0; i < X; i++) { const w = Math.sin(((i / X) * Math.PI) / 2); out[i] = a[i] * w + a[L + i] * Math.sqrt(1 - w * w); }
        processChain(out, rate, [['gain', Math.pow(10, (loud - loudness(out, rate)) / 20)]]);
        return out;
      }
      const d = SOUNDS[name];
      const s = new Score(rate, d.dur);
      d.render(s);
      return master(s.out, rate, d.loud);
    }

    return { SOUNDS, LOOPS, SURFACE, Score, renderTake, loudness };
  }

  const TAU = Math.PI * 2;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const white = () => (Math.random() * 2 - 1) * 1.7320508;
  const lib = synth();
  const { SOUNDS, LOOPS } = lib;

  // Held voices: started by a sound and kept alive while it keeps being asked for.
  const SUSTAIN = {
    drill: { range: 48, send: 0.06, layers: ['drill:motor', 'drill:grind'], start: 'drill:start', spinUp: 0.55, attack: 0.008, release: 0.022, spinDown: 0.6, rise: 0.03 },
    rocket: { range: 95, send: 0.3, layers: ['rocket:flight'], spinUp: 1, attack: 0.03, release: 0.03, spinDown: 1, rise: 0.05 },
  };

  const MATERIAL = { // block id -> sound family
    1: 'grass', 2: 'dirt', 3: 'stone', 4: 'wood', 5: 'leaves', 6: 'wood',
    7: 'stone', 8: 'stone', 9: 'stone', 10: 'stone', 11: 'stone', 12: 'stone', 13: 'sand',
    19: 'wood', 20: 'wood',
  };
  const HARD = { stone: true, wood: true };

  // ================================================================ spaces

  /** A stereo impulse response: a diffuse tail whose highs die first, plus discrete echoes. Unit energy per channel. */
  function impulse(ctx, { seconds, rt60, bright, damp, tail, early }) {
    const rate = ctx.sampleRate, n = Math.ceil(seconds * rate), buf = ctx.createBuffer(2, n, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0, k = 0;
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        if ((i & 31) === 0) k = 1 - Math.exp((-TAU * (200 + bright * Math.exp(-t / damp))) / rate);
        lp += k * (white() - lp);
        d[i] = lp * Math.exp((-6.91 * t) / rt60) * Math.min(1, t / 0.025) * tail;
      }
      for (const [at, g, f] of early) {
        const s = Math.floor((at * rnd(0.96, 1.04) + (ch ? rnd(0, 0.006) : 0)) * rate), len = Math.floor(rate * 0.012);
        const kk = 1 - Math.exp((-TAU * f) / rate);
        let y = 0;
        for (let i = 0; i < len && s + i < n; i++) { y += kk * (white() - y); d[s + i] += y * g * Math.exp(-i / (rate * 0.002)); }
      }
      let e = 0;
      for (let i = 0; i < n; i++) e += d[i] * d[i];
      const norm = 1 / Math.sqrt(e);
      for (let i = 0; i < n; i++) d[i] *= norm;
    }
    return buf;
  }

  // Open air: a sparse tail and distinct slap-backs off pillars, forts and the far treeline.
  const OPEN = {
    seconds: 2.2, rt60: 1.7, bright: 2600, damp: 0.35, tail: 0.35,
    early: [[0.03, 1, 5000], [0.075, 0.7, 4000], [0.14, 0.6, 3000], [0.27, 0.65, 2000], [0.45, 0.5, 1400], [0.78, 0.38, 1000], [1.2, 0.22, 700]],
  };
  // Enclosed (tunnels, bunkers): dense, quick, boomy reflections.
  const ROOM = {
    seconds: 1, rt60: 0.6, bright: 6500, damp: 0.2, tail: 1,
    early: Array.from({ length: 16 }, (_, i) => [0.003 + i * 0.0028 + Math.random() * 0.002, 0.9 - i * 0.04, 5000]),
  };

  // ================================================================ runtime

  const SPEED_OF_SOUND = 343; // blocks per second: a block is a metre
  const OWN_WET = 0.35;       // reverb on your own sounds, relative to a sound a few blocks away
  // Weighted count of blocks between a sound and you -> how much of it gets through.
  const OCCLUDE = { gain: [1, 0.5, 0.32, 0.22], cutoff: [1, 0.16, 0.08, 0.05], wet: [1, 0.8, 0.65, 0.55] };

  class Audio {
    constructor() {
      this._muted = false;
      this.ctx = null;
      this.last = new Map();     // name|source -> last start time
      this.live = [];            // end times of voices still sounding
      this.bank = new Map();     // name -> rendered AudioBuffers
      this.lastTake = new Map(); // name -> index of the take played last
      this.held = new Map();     // key -> held voice
      this.flight = new WeakMap(); // projectile -> where it was last frame
      this.ear = { x: 0, y: 0, z: 0, yaw: 0 };
      this.world = null;
      this.room = 0;             // 0 open air .. 1 enclosed
      this.probeT = 0;
    }

    get muted() { return this._muted; }
    set muted(v) {
      this._muted = !!v;
      if (this.ctx) this.out.gain.setTargetAtTime(v ? 0 : 1, this.ctx.currentTime, 0.02);
    }

    unlock() {
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        this.init(new Ctx());
        this.warm();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    }

    /**
     * Output chain. Voices -> bus; reverb sends -> two convolvers (open air, enclosed) crossfaded by
     * where you stand; both -> "hearing" (a low-pass that closes when a blast deafens you) -> compressor
     * to tame pile-ups -> soft ceiling so nothing clips.
     */
    init(ctx) {
      this.ctx = ctx;
      const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
      this.out = g(this._muted ? 0 : 1);
      this.hearing = ctx.createBiquadFilter();
      this.hearing.type = 'lowpass';
      this.hearing.frequency.value = 20000;
      this.hearing.Q.value = 0.5;
      this.bus = g(0.8);
      this.reverbIn = g(1);
      this.openVerb = ctx.createConvolver();
      this.openVerb.normalize = false;
      this.openVerb.buffer = impulse(ctx, OPEN);
      this.roomVerb = ctx.createConvolver();
      this.roomVerb.normalize = false;
      this.roomVerb.buffer = impulse(ctx, ROOM);
      this.openRet = g(0.55);
      this.roomRet = g(0);
      this.reverbIn.connect(this.openVerb).connect(this.openRet).connect(this.hearing);
      this.reverbIn.connect(this.roomVerb).connect(this.roomRet).connect(this.hearing);
      this.bus.connect(this.hearing);

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 10;
      comp.ratio.value = 8;
      comp.attack.value = 0.003;
      comp.release.value = 0.25;
      const limit = ctx.createWaveShaper();
      const curve = new Float32Array(2049);
      for (let i = 0; i < curve.length; i++) {
        const x = i / 1024 - 1, a = Math.abs(x);
        curve[i] = Math.sign(x) * (a < 0.75 ? a : 0.75 + 0.22 * Math.tanh((a - 0.75) / 0.22));
      }
      limit.curve = curve;
      const trim = g(0.7); // offsets the compressor's built-in make-up gain
      this.hearing.connect(trim).connect(comp).connect(limit).connect(this.out).connect(ctx.destination);

      // Ringing ears after a close blast: a faint high tone that fades.
      this.ringing = g(0);
      const tin = ctx.createOscillator();
      tin.frequency.value = 3900;
      tin.connect(this.ringing).connect(this.out);
      tin.start();
    }

    // ---------------------------------------------------------------- the sound bank

    /** Takes of a sound. If none has arrived from the background yet, render one now. */
    takes(name) {
      const list = this.bank.get(name);
      if (list && list.length) return list;
      this.store(name, lib.renderTake(name, this.ctx.sampleRate));
      return this.bank.get(name);
    }

    store(name, data) {
      let list = this.bank.get(name);
      if (!list) this.bank.set(name, (list = []));
      if (list.length >= (LOOPS[name] ? 1 : SOUNDS[name].takes)) return;
      const b = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
      b.getChannelData(0).set(data);
      list.push(b);
    }

    /**
     * Fill the bank in the background, commonest sounds first and every sound's first take before
     * any second: in worker threads, or failing that a few milliseconds at a time on this one.
     */
    warm() {
      const first = ['use:pickaxe', 'dig:pickaxe', 'dig:pickaxe:soft', 'hit:pickaxe', 'confirm', 'hurt', 'pickup'];
      for (const m in lib.SURFACE) first.push('step:' + m, 'run:' + m, 'land:' + m, 'block:' + m, 'break:' + m);
      const names = [...new Set([...first, ...Object.keys(SOUNDS).filter((n) => SOUNDS[n].render), ...Object.keys(LOOPS)])];
      const jobs = [...names];
      for (const n of names) for (let i = 1; i < (LOOPS[n] ? 1 : SOUNDS[n].takes); i++) jobs.push(n);
      try { this.workers(jobs); } catch { this.slowly(jobs); }
    }

    workers(jobs) {
      const code = `'use strict';const lib=(${synth.toString()})();onmessage=(e)=>{const d=lib.renderTake(e.data.name,e.data.rate);postMessage({name:e.data.name,data:d},[d.buffer]);};`;
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const n = GC.clamp((navigator.hardwareConcurrency || 2) - 1, 1, 3);
      let left = jobs.length, failed = false;
      const pool = [];
      for (let i = 0; i < n; i++) {
        const w = new Worker(url);
        w.onmessage = (e) => {
          this.store(e.data.name, e.data.data);
          if (--left === 0) pool.forEach((p) => p.terminate());
        };
        w.onerror = (err) => {
          if (err.preventDefault) err.preventDefault();
          if (failed) return;
          failed = true;
          pool.forEach((p) => p.terminate());
          this.slowly(jobs);
        };
        pool.push(w);
      }
      jobs.forEach((name, i) => pool[i % n].postMessage({ name, rate: this.ctx.sampleRate }));
    }

    slowly(jobs) {
      const queue = [...jobs];
      const idle = window.requestIdleCallback ? (fn) => window.requestIdleCallback(fn, { timeout: 100 }) : (fn) => setTimeout(fn, 16);
      const work = () => {
        const until = performance.now() + 6;
        while (queue.length && performance.now() < until) {
          const name = queue.shift(), list = this.bank.get(name);
          if (!list || list.length < (LOOPS[name] ? 1 : SOUNDS[name].takes)) this.store(name, lib.renderTake(name, this.ctx.sampleRate));
        }
        if (queue.length) idle(work);
      };
      idle(work);
    }

    /** A take, never the same one twice running. */
    pickTake(name) {
      const list = this.takes(name);
      let i = Math.floor(Math.random() * list.length);
      if (list.length > 1 && i === this.lastTake.get(name)) i = (i + 1) % list.length;
      this.lastTake.set(name, i);
      return list[i];
    }

    // ---------------------------------------------------------------- space

    setListener(pos, yaw) {
      Object.assign(this.ear, { x: pos.x, y: pos.y, z: pos.z, yaw });
    }

    /** Weighted count of solid blocks on the line from the listener to a point (leaves count a little). */
    occlusion(pos) {
      const w = this.world;
      if (!w) return 0;
      const count = (tx, ty, tz) => {
        const ox = this.ear.x, oy = this.ear.y, oz = this.ear.z;
        const dx = tx - ox, dy = ty - oy, dz = tz - oz, d = Math.hypot(dx, dy, dz);
        if (d < 1.2) return 0;
        const steps = Math.ceil(d * 2), skip = 0.8; // ignore the cells right at either end
        let n = 0, last = -1;
        for (let i = 1; i < steps; i++) {
          const u = i / steps;
          if (u * d < skip || (1 - u) * d < skip) continue;
          const x = Math.floor(ox + dx * u), y = Math.floor(oy + dy * u), z = Math.floor(oz + dz * u);
          const key = (x * 4096 + z) * 256 + y;
          if (key === last) continue;
          last = key;
          const id = w.get(x, y, z);
          if (id) n += id === 5 ? 0.25 : 1;
          if (n >= 3) return 3;
        }
        return n;
      };
      // Sounds at ground level (footsteps, digging) also count as heard if their upper part is in view.
      return Math.min(count(pos.x, pos.y, pos.z), count(pos.x, pos.y + 0.9, pos.z));
    }

    /** How a sound at `pos` reaches the listener. */
    spatial(pos, range) {
      const dx = pos.x - this.ear.x, dy = pos.y - this.ear.y, dz = pos.z - this.ear.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > range) return null;
      const fade = 1 - (d / range) ** 2;
      const near = 1 / (1 + d / (range * 0.16));
      const flat = Math.hypot(dx, dz) || 1e-6;
      const sin = Math.sin(this.ear.yaw), cos = Math.cos(this.ear.yaw);
      const right = (dx * cos - dz * sin) / flat, front = (-dx * sin - dz * cos) / flat;
      const width = Math.min(1, flat / 2.5); // nothing hard-panned when it is right on top of you
      const occ = Math.min(3, this.occlusion(pos));
      const lo = Math.floor(occ), fr = occ - lo, hi = Math.min(3, lo + 1);
      const mix = (k) => OCCLUDE[k][lo] + (OCCLUDE[k][hi] - OCCLUDE[k][lo]) * fr;
      const el = Math.atan2(dy, flat);
      return {
        gain: near * fade * mix('gain'),
        // Reverb dies away more slowly than the direct sound: far things are mostly echo.
        wet: Math.sqrt(fade) * (0.45 + 0.55 * (1 - near)) * mix('wet'),
        // Air dulls distant sounds; walls dull them far more; a little off the back.
        cutoff: Math.max(240, (900 + 19000 * fade * fade * near) * (front < 0 ? 1 + 0.3 * front * width : 1) * mix('cutoff')),
        delay: d / SPEED_OF_SOUND,
        dir: { x: right * width * Math.cos(el), y: Math.sin(el) + (1 - width) * 0.3, z: -front * width * Math.cos(el) - (1 - width) * 0.5 },
        dist: d,
      };
    }

    /** Sample what is around the listener to pick the reverb: open sky, or walls and a roof. */
    probe() {
      const w = this.world;
      if (!w) return;
      const e = this.ear;
      let hits = 0, n = 0;
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU;
        for (const up of [0, 0.7]) {
          const c = Math.cos(up);
          n++;
          if (w.raycast(e.x, e.y, e.z, Math.cos(a) * c, Math.sin(up), Math.sin(a) * c, 9)) hits++;
        }
      }
      const roof = w.raycast(e.x, e.y, e.z, 0, 1, 0, 8) ? 1 : 0;
      const room = GC.clamp(((hits / n) * 0.7 + roof * 0.3 - 0.45) / 0.45, 0, 1);
      if (Math.abs(room - this.room) > 0.02) {
        this.room = room;
        const t = this.ctx.currentTime;
        this.roomRet.gain.setTargetAtTime(0.75 * room, t, 0.25);
        this.openRet.gain.setTargetAtTime(0.55 * (1 - 0.8 * room), t, 0.25);
      }
    }

    /** A blast close by dulls your hearing for a moment and leaves your ears ringing. */
    deafen(k) {
      const t = this.ctx.currentTime, f = this.hearing.frequency;
      f.cancelScheduledValues(t);
      f.setValueAtTime(f.value, t);
      f.setTargetAtTime(500 + 3000 * (1 - k), t, 0.01);
      f.setTargetAtTime(20000, t + 0.15 + 0.3 * k, 0.4 + 0.8 * k);
      const r = this.ringing.gain;
      r.cancelScheduledValues(t);
      r.setValueAtTime(r.value, t);
      r.setTargetAtTime(0.012 * k, t, 0.05);
      r.setTargetAtTime(0, t + 0.3, 0.5 + 1.2 * k);
    }

    // ---------------------------------------------------------------- voices

    /** Dry path (filter + 3D panner when placed in the world) and reverb send for a voice. */
    route(sp, live) {
      const ctx = this.ctx;
      const r = { input: ctx.createGain(), dry: ctx.createGain(), wet: ctx.createGain() };
      r.input.connect(r.dry);
      r.input.connect(r.wet).connect(this.reverbIn);
      if (sp) {
        r.filt = ctx.createBiquadFilter();
        r.filt.type = 'lowpass';
        r.filt.Q.value = 0.5;
        r.pan = ctx.createPanner();
        // HRTF gives real direction, above and behind included; plain panning when it gets crowded.
        r.pan.panningModel = live < 22 ? 'HRTF' : 'equalpower';
        r.pan.distanceModel = 'inverse';
        r.pan.rolloffFactor = 0; // distance is handled here
        r.dry.connect(r.filt).connect(r.pan).connect(this.bus);
      } else r.dry.connect(this.bus);
      return r;
    }

    /** Point a route at a spatial result. `smooth` glides for voices that move. */
    aim(r, sp, level, send, smooth) {
      const t = this.ctx.currentTime;
      const set = (param, v) => (smooth ? param.setTargetAtTime(v, t, 0.04) : (param.value = v));
      set(r.dry.gain, level * (sp ? sp.gain : 1));
      set(r.wet.gain, level * send * (sp ? sp.wet : OWN_WET));
      if (!sp) return;
      set(r.filt.frequency, Math.min(sp.cutoff, this.ctx.sampleRate / 2));
      const p = r.pan, { x, y, z } = sp.dir;
      if (p.positionX) { set(p.positionX, x); set(p.positionY, y); set(p.positionZ, z); }
      else p.setPosition(x, y, z);
    }

    /**
     * opts.pos: world position (omit for your own or interface sounds).
     * opts.by: who is making it; repeats of one sound by one source within 40ms are merged.
     * opts.gain: extra volume factor.
     */
    play(name, opts = {}) {
      const sound = SOUNDS[name];
      if (!this.ctx || this._muted || !sound) return false;
      if (sound.sustain) return this.hold(sound.sustain + '|' + (opts.by === undefined ? '' : opts.by), sound.sustain, opts, sound);
      const sp = opts.pos ? this.spatial(opts.pos, sound.range) : null;
      if (opts.pos && !sp) return false;
      const level = opts.gain === undefined ? 1 : opts.gain;
      const heard = level * (sp ? Math.max(sp.gain, sp.wet * sound.send * 0.5) : 1);
      if (heard < 0.006) return false;

      const now = this.ctx.currentTime;
      const key = name + '|' + (opts.by === undefined ? '' : opts.by);
      const before = this.last.get(key);
      if (before !== undefined && now - before < 0.04) return false;
      // With a crowd already sounding, skip faint ones first.
      this.live = this.live.filter((end) => end > now);
      if (sp && (this.live.length >= 48 || (this.live.length >= 28 && heard < 0.12))) return false;
      this.last.set(key, now);

      const src = this.ctx.createBufferSource();
      src.buffer = this.pickTake(name);
      src.playbackRate.value = 1 + rnd(-1, 1) * sound.pitch;
      const r = this.route(sp, this.live.length);
      this.aim(r, sp, level * Math.pow(10, rnd(-0.8, 0.8) / 20), sound.send, false);
      src.connect(r.input);
      const start = now + (sp ? sp.delay : 0);
      src.start(start);
      src.onended = () => { src.disconnect(); r.input.disconnect(); r.dry.disconnect(); if (r.pan) r.pan.disconnect(); };
      this.live.push(start + src.buffer.duration / src.playbackRate.value);
      if (sound.deafen) {
        const k = sp ? sp.gain * (1 - sp.dist / 12) : 1;
        if (k > 0.15) setTimeout(() => this.deafen(Math.min(1, k * sound.deafen)), (start - now) * 1000);
      }
      return true;
    }

    /**
     * Keep a held voice going (drill motor, rocket in flight); it starts if it isn't running and dies
     * away once nobody has asked for it for `hold` seconds. opts.load: 0..1 strain (the drill biting).
     * opts.rate: playback rate (Doppler).
     */
    hold(key, kind, opts, sound = {}) {
      if (!this.ctx || this._muted) return false;
      const k = SUSTAIN[kind], now = this.ctx.currentTime;
      const sp = opts.pos ? this.spatial(opts.pos, k.range) : null;
      let v = this.held.get(key);
      if (opts.pos && !sp) { if (v) v.until = 0; return false; }
      const load = opts.load !== undefined ? opts.load : sound.load || 0;
      const rate = (opts.rate || 1) * (1 - 0.1 * load);
      if (!v) {
        v = { kind, route: this.route(sp, this.live.length), layers: [], placed: !!sp };
        for (const name of k.layers) {
          const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
          src.buffer = this.takes(name)[0];
          src.loop = true;
          src.playbackRate.value = rate * k.spinUp;
          g.gain.value = 0;
          src.connect(g).connect(v.route.input);
          src.start(now, Math.random() * src.buffer.duration);
          v.layers.push({ src, g });
        }
        this.aim(v.route, sp, opts.gain === undefined ? 1 : opts.gain, k.send, false);
        if (k.start) this.play(k.start, opts);
        this.held.set(key, v);
      } else if (!!sp === v.placed) this.aim(v.route, sp, opts.gain === undefined ? 1 : opts.gain, k.send, true);
      v.until = now + (opts.hold || sound.hold || 0.2);
      v.layers.forEach((l, i) => {
        l.src.playbackRate.setTargetAtTime(rate, now, k.rise);
        l.g.gain.setTargetAtTime(i === 0 ? 1 : load, now, i === 0 ? k.attack : 0.05);
      });
      return true;
    }

    /** Let a held voice go early (the drill's block just broke): it stops within `after` seconds unless asked for again. */
    ease(kind, by, after = 0.05) {
      const v = this.held.get(kind + '|' + by);
      if (v && this.ctx) v.until = Math.min(v.until, this.ctx.currentTime + after);
    }

    /** Let go of held voices nobody is asking for any more. */
    release(now) {
      for (const [key, v] of this.held) {
        if (now < v.until) continue;
        const k = SUSTAIN[v.kind];
        for (const l of v.layers) {
          l.src.playbackRate.setTargetAtTime(l.src.playbackRate.value * k.spinDown, now, k.release * 1.5);
          l.g.gain.setTargetAtTime(0, now, k.release);
          l.src.stop(now + k.release * 7);
        }
        v.layers[0].src.onended = () => { v.route.input.disconnect(); v.route.dry.disconnect(); if (v.route.pan) v.route.pan.disconnect(); };
        this.held.delete(key);
      }
    }

    /** Projectiles in the air: a rocket's roar follows it (with Doppler); close passes snap or whizz by. */
    track(game, me) {
      const e = this.ear;
      for (const p of game.projectiles) {
        const cur = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
        const prev = this.flight.get(p);
        if (p.type === 'rocket') {
          const dx = e.x - cur.x, dy = e.y - cur.y, dz = e.z - cur.z, d = Math.hypot(dx, dy, dz) || 1;
          const toward = (p.vel.x * dx + p.vel.y * dy + p.vel.z * dz) / d;
          this.hold('rocket|' + p.id, 'rocket', { pos: cur, rate: SPEED_OF_SOUND / (SPEED_OF_SOUND - GC.clamp(toward, -150, 150)), hold: 0.1 });
        }
        let passed = prev ? prev.passed : false;
        if (prev && !passed && p.owner !== me && SOUNDS['flyby:' + p.type]) {
          const sx = cur.x - prev.x, sy = cur.y - prev.y, sz = cur.z - prev.z, len2 = sx * sx + sy * sy + sz * sz;
          if (len2 > 1e-6) {
            const u = GC.clamp(((e.x - prev.x) * sx + (e.y - prev.y) * sy + (e.z - prev.z) * sz) / len2, 0, 1);
            const c = { x: prev.x + sx * u, y: prev.y + sy * u, z: prev.z + sz * u };
            const d = Math.hypot(e.x - c.x, e.y - c.y, e.z - c.z), R = SOUNDS['flyby:' + p.type].range * 0.5;
            if (u < 1 && d < R) {
              passed = true;
              this.play('flyby:' + p.type, { pos: c, by: p.owner.id, gain: 1 - (0.6 * d) / R });
            }
          }
        }
        this.flight.set(p, { x: cur.x, y: cur.y, z: cur.z, passed });
      }
    }

    /** Once a frame: listen to the space around you, keep held voices honest, follow projectiles. */
    tick(game, me, playing) {
      if (!this.ctx) return;
      this.world = game.world;
      const now = this.ctx.currentTime;
      if (playing) {
        if (now - this.probeT > 0.25) { this.probeT = now; this.probe(); }
        if (!this._muted) this.track(game, me);
      }
      this.release(now);
    }
  }

  GC.Audio = Audio;
  GC.SOUNDS = SOUNDS;
  GC.soundMaterial = (block) => MATERIAL[block] || 'stone';
  GC.hardMaterial = (material) => !!HARD[material];
  // For offline checks (test tools render and measure sounds without a browser).
  GC.audioLab = lib;
})((globalThis.GC = globalThis.GC || {}));
