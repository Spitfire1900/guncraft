// Procedural textures and box models: no image assets needed.
(function (GC) {
  'use strict';
  const TILES = 30, PX = 16, HI = 64;

  // [top, side, bottom] atlas tile for each block id.
  const FACES = [null, [0, 1, 2], [2, 2, 2], [3, 3, 3], [5, 4, 5], [6, 6, 6], [7, 7, 7], [8, 8, 8],
    [9, 9, 9], [10, 10, 10], [11, 11, 11], [12, 10, 10], [13, 11, 11], [14, 14, 14],
    [15, 15, 15], [16, 16, 16], [17, 17, 17], [18, 18, 18], [19, 19, 19], [20, 20, 20], [21, 21, 21]];

  /** Double the atlas resolution and add fine grain and soft cell shading so blocks read as detailed, not flat pixels. */
  function supersample(src) {
    const out = document.createElement('canvas');
    const K = HI / PX;
    out.width = src.width * K;
    out.height = src.height * K;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, out.width, out.height);
    const img = ctx.getImageData(0, 0, out.width, out.height), d = img.data;
    for (let y = 0; y < out.height; y++)
      for (let x = 0; x < out.width; x++) {
        const i = (y * out.width + x) * 4;
        if (d[i + 3] < 255) continue;
        let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) >>> 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
        const n = ((h & 255) / 255 - 0.5) * 14;
        // Bevel: lit top-left, shaded bottom-right inside each original pixel.
        const bev = x % K === 0 || y % K === 0 ? 6 : x % K === K - 1 || y % K === K - 1 ? -7 : 0;
        for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, d[i + c] + n + bev));
      }
    ctx.putImageData(img, 0, 0);
    return out;
  }

  // ---- 64px hand-built tiles: layered noise, Voronoi stones, real brick courses ----
  const hh = (x, y, s = 0) => { let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s, 2246822519)) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const smooth = (t) => t * t * (3 - 2 * t);
  const vnoise = (x, y, s) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = smooth(x - xi), fy = smooth(y - yi);
    const a = hh(xi, yi, s), b = hh(xi + 1, yi, s), c = hh(xi, yi + 1, s), d = hh(xi + 1, yi + 1, s);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  // Tileable fractal noise in 0..1 over a HI x HI tile.
  const fbm = (x, y, s) => {
    let v = 0, amp = 0.5, f = 4, tot = 0;
    for (let o = 0; o < 4; o++) {
      const per = f;
      const xi = (x / HI) * f, yi = (y / HI) * f;
      const x0 = Math.floor(xi), y0 = Math.floor(yi), fx = smooth(xi - x0), fy = smooth(yi - y0);
      const g = (a, b) => hh(((a % per) + per) % per, ((b % per) + per) % per, s + o);
      const a = g(x0, y0), b = g(x0 + 1, y0), c = g(x0, y0 + 1), d = g(x0 + 1, y0 + 1);
      v += amp * (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy);
      tot += amp; amp *= 0.5; f *= 2;
    }
    return v / tot;
  };
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const shade = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

  function hiRes(ctx) {
    const put = (tile, fn) => {
      const img = ctx.createImageData(HI, HI);
      for (let y = 0; y < HI; y++)
        for (let x = 0; x < HI; x++) {
          const c = fn(x, y), i = (y * HI + x) * 4;
          img.data[i] = Math.max(0, Math.min(255, c[0]));
          img.data[i + 1] = Math.max(0, Math.min(255, c[1]));
          img.data[i + 2] = Math.max(0, Math.min(255, c[2]));
          img.data[i + 3] = 255;
        }
      ctx.putImageData(img, tile * HI, 0);
    };
    const dirtAt = (x, y, s) => {
      const n = fbm(x, y, s);
      let c = mix([108, 76, 50], [150, 108, 72], n);
      if (hh(x >> 1, y >> 1, s + 3) > 0.93) c = mix(c, [176, 160, 140], 0.6); // pebbles
      return shade(c, 0.85 + fbm(x, y, s + 9) * 0.3);
    };
    const grassAt = (x, y, s) => {
      const n = fbm(x, y, s);
      let c = mix([62, 106, 30], [132, 170, 54], n);
      // Short blade strokes in a few lengths and tones.
      const b = hh(x >> 1, 0, s + 5), len = 6 + Math.floor(hh(x >> 1, 1, s) * 10), yy = Math.floor(hh(x >> 1, 2, s) * HI);
      const dy = (y - yy + HI) % HI;
      if (b > 0.35 && dy < len) c = mix(c, b > 0.7 ? [168, 214, 84] : [36, 88, 26], 0.55 * (1 - dy / len) + 0.2);
      return shade(c, 0.9 + fbm(x, y, s + 4) * 0.25);
    };
    put(0, (x, y) => grassAt(x, y, 1));
    put(2, (x, y) => dirtAt(x, y, 2));
    put(1, (x, y) => {
      const edge = 14 + fbm(x, 0, 7) * 10 + Math.sin(x * 0.9) * 2;
      if (y < edge) return shade(grassAt(x, y, 1), 0.95);
      if (y < edge + 3) return shade(dirtAt(x, y, 2), 0.55);
      return dirtAt(x, y, 2);
    });
    // Cobble: jittered Voronoi stones, tone per stone, dark seams, optional moss.
    const cobble = (moss) => (x, y) => {
      const N = 5, cell = HI / N;
      let d1 = 1e9, d2 = 1e9, id = 0;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++) {
          const gx = cx + i, gy = cy + j, wx = ((gx % N) + N) % N, wy = ((gy % N) + N) % N;
          const px = (gx + 0.2 + hh(wx, wy, 1) * 0.6) * cell, py = (gy + 0.2 + hh(wx, wy, 2) * 0.6) * cell;
          const d = Math.hypot(x - px, (y - py) * 1.25);
          if (d < d1) { d2 = d1; d1 = d; id = wx * 7 + wy; } else if (d < d2) d2 = d;
        }
      const edge = d2 - d1;
      const tone = 0.78 + hh(id, 5, 3) * 0.4;
      let c = mix([122, 112, 100], [162, 146, 124], hh(id, 9, 3));
      c = shade(c, tone * (0.85 + fbm(x, y, 11) * 0.35));
      if (edge < 3.2) c = shade(c, 0.45 + edge * 0.12);
      else if (edge < 6) c = shade(c, 0.85 + (edge - 3.2) * 0.05);
      if (moss) {
        const m = fbm(x, y, 21) + (edge < 4 ? 0.28 : 0) + (hh(id, 4, 6) > 0.8 ? 0.3 : 0);
        if (m > 0.66) c = mix(c, mix([46, 78, 30], [84, 120, 50], fbm(x, y, 22)), Math.min(0.85, (m - 0.66) * 4));
      }
      return c;
    };
    put(3, cobble(false));
    put(27, cobble(true));
    // Bark and wood top.
    put(4, (x, y) => {
      const n = fbm(x * 0.3, y, 31), groove = Math.sin(x * 0.55 + fbm(x, y, 32) * 4) * 0.5 + 0.5;
      return shade(mix([62, 44, 28], [124, 90, 56], n), 0.6 + groove * 0.55);
    });
    put(5, (x, y) => {
      const r = Math.hypot(x - 32, y - 32) + fbm(x, y, 33) * 5;
      return shade(mix([150, 116, 72], [196, 158, 104], 0.5 + Math.sin(r * 0.9) * 0.5), 0.9 + fbm(x, y, 34) * 0.2);
    });
    // Leaves: dense overlapping leaf flecks, dark underneath, sun-yellow on top.
    put(6, (x, y) => {
      const n = fbm(x, y, 41);
      let c = mix([40, 78, 22], [112, 150, 42], n);
      const lx = Math.floor(x / 5), ly = Math.floor(y / 5), r = hh(lx, ly, 42);
      const dx = (x % 5) - 2, dy = (y % 5) - 2;
      if (Math.hypot(dx, dy * 1.4) < 2.4) c = mix(c, r > 0.6 ? [184, 204, 76] : [62, 112, 36], 0.55 + r * 0.3);
      return shade(c, 0.8 + fbm(x, y, 43) * 0.45);
    });
    // Decor tiles (transparent): curved tapering blades and petalled flowers.
    const tile0 = (t) => t * HI;
    const clearTile = (t) => ctx.clearRect(tile0(t), 0, HI, HI);
    clearTile(22);
    for (let i = 0; i < 46; i++) {
      const bx = 4 + hh(i, 1, 60) * (HI - 8), h = 22 + hh(i, 2, 60) * 40, lean = (hh(i, 3, 60) - 0.5) * 22, w = 1.1 + hh(i, 4, 60) * 1.5;
      const dark = hh(i, 5, 60);
      const g = ctx.createLinearGradient(0, HI, 0, HI - h);
      g.addColorStop(0, `rgb(${70 + dark * 26},${114 + dark * 24},32)`);
      g.addColorStop(1, `rgb(${150 + dark * 40},${200 + dark * 20},${66 + dark * 20})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(tile0(22) + bx - w, HI);
      ctx.quadraticCurveTo(tile0(22) + bx - w * 0.6 + lean * 0.3, HI - h * 0.6, tile0(22) + bx + lean, HI - h);
      ctx.quadraticCurveTo(tile0(22) + bx + w * 0.6 + lean * 0.3, HI - h * 0.6, tile0(22) + bx + w, HI);
      ctx.fill();
    }
    const bloom = (t, petal, core, n) => {
      clearTile(t);
      const ox = tile0(t) + 32;
      ctx.strokeStyle = '#3f8a2a';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(ox, HI); ctx.quadraticCurveTo(ox + 4, 44, ox, 24); ctx.stroke();
      ctx.fillStyle = '#4f9c32';
      ctx.beginPath(); ctx.ellipse(ox - 9, 46, 9, 3.5, -0.6, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.ellipse(ox + 10, 40, 9, 3.5, 0.6, 0, 7); ctx.fill();
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        ctx.fillStyle = petal;
        ctx.beginPath(); ctx.ellipse(ox + Math.cos(a) * 9, 20 + Math.sin(a) * 9, 7, 3.6, a, 0, 7); ctx.fill();
      }
      ctx.fillStyle = core;
      ctx.beginPath(); ctx.arc(ox, 20, 4.2, 0, 7); ctx.fill();
    };
    bloom(23, '#ffffff', '#ffc933', 8);
    bloom(24, '#ffd62e', '#c76a00', 9);
    bloom(25, '#a77bff', '#fff3b0', 6);
    bloom(26, '#ff4a4a', '#ffe070', 5);
    // Leaf card: a fluffy cluster of overlapping leaves on a transparent background.
    clearTile(28);
    for (let i = 0; i < 110; i++) {
      const a = hh(i, 1, 70) * Math.PI * 2, rr = Math.sqrt(hh(i, 2, 70)) * 27;
      const x = 32 + Math.cos(a) * rr, y = 32 + Math.sin(a) * rr;
      const l = hh(i, 3, 70);
      ctx.fillStyle = `rgb(${44 + l * 104},${80 + l * 104},${20 + l * 34})`;
      ctx.beginPath();
      ctx.ellipse(tile0(28) + x, y, 5.5 + hh(i, 4, 70) * 3.5, 3 + hh(i, 5, 70) * 2, hh(i, 6, 70) * 3.14, 0, 7);
      ctx.fill();
    }
    // Boulder sprite: a lumpy shaded stone with lit top and moss.
    clearTile(29);
    {
      const ox = tile0(29), g = ctx.createRadialGradient(ox + 26, 36, 4, ox + 32, 46, 30);
      g.addColorStop(0, '#b8b2a6'); g.addColorStop(0.6, '#837d74'); g.addColorStop(1, '#4e4a44');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.ellipse(ox + 32, 48, 27, 15, 0, Math.PI, 0); ctx.fill();
      ctx.fillRect(ox + 5, 48, 54, 16);
      ctx.fillStyle = 'rgba(70,118,44,0.85)';
      for (let i = 0; i < 14; i++) { ctx.beginPath(); ctx.ellipse(ox + 14 + hh(i, 1, 80) * 36, 36 + hh(i, 2, 80) * 8, 5, 2.6, 0, 0, 7); ctx.fill(); }
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(ox, 60, 64, 4);
    }
    // Rough-cut stone blocks: two courses of chunky, individually bevelled and chipped stones.
    put(9, (x, y) => {
      const bh = 32, bw = 32, row = Math.floor(y / bh), off = row % 2 ? 14 : 0;
      const bx = Math.floor((x + off) / bw), fx = (x + off) % bw, fy = y % bh;
      const edge = Math.min(fx, bw - 1 - fx, fy, bh - 1 - fy);
      const id = bx * 3 + row;
      const warm = hh(id, 1, 51);
      const kind = hh(id, 7, 51);
      // Each stone its own colour: tan, warm grey or cool grey, like weathered sandstone and granite.
      const lo = kind < 0.45 ? [120, 102, 80] : kind < 0.8 ? [108, 102, 96] : [96, 96, 98];
      const hi = kind < 0.45 ? [182, 160, 128] : kind < 0.8 ? [166, 156, 144] : [150, 150, 152];
      let c = mix(lo, hi, warm * 0.6 + fbm(x, y, 52) * 0.55);
      c = shade(c, 0.78 + fbm(x * 2, y * 2, 53) * 0.45 + (hh(x, y, 55) - 0.5) * 0.14);
      const wob = fbm(x, y, 56) * 3.2;
      if (edge + wob < 2.5) return shade([58, 52, 48], 0.8 + fbm(x, y, 54) * 0.4);
      if (edge + wob < 6) c = shade(c, 0.62 + (edge + wob - 2.5) * 0.11);   // rounded, shadowed rim
      else if (fy < 9 && fx > 4 && fx < bw - 5) c = shade(c, 1.12);         // sun-catching top face
      if (hh(x >> 2, y >> 2, 57) > 0.93) c = shade(c, 0.78);                 // pits
      return c;
    });
  }

  function makeAtlas() {
    const canvas = document.createElement('canvas');
    canvas.width = TILES * PX;
    canvas.height = PX;
    const ctx = canvas.getContext('2d');
    const rand = GC.rng(99);
    const paint = (tile, rgb, jitter, extra) => {
      for (let x = 0; x < PX; x++)
        for (let y = 0; y < PX; y++) {
          const j = (rand() - 0.5) * jitter;
          let c = rgb;
          if (extra) c = extra(x, y, rgb) || rgb;
          ctx.fillStyle = `rgb(${c.map((v) => Math.round(GC.clamp(v + j, 0, 255))).join(',')})`;
          ctx.fillRect(tile * PX + x, y, 1, 1);
        }
    };
    const dirt = [134, 96, 66], grass = [92, 158, 48];
    const hash = (a, b) => { let h = (a * 374761393 + b * 668265263) >>> 0; h = ((h ^ (h >>> 13)) * 1274126177) >>> 0; return (h ^ (h >>> 16)) / 4294967296; };
    // Sun-bright grass: darker blades and pale tips over a saturated base.
    const blades = (x, y, rgb) => {
      const h = hash(x, y);
      if (h < 0.18) return [rgb[0] - 34, rgb[1] - 36, rgb[2] - 22];
      if (h > 0.9) return [rgb[0] + 38, rgb[1] + 34, rgb[2] + 8];
      return null;
    };
    paint(0, grass, 26, blades);
    paint(1, dirt, 30, (x, y) => {
      const edge = 3 + Math.floor(hash(x, 7) * 3);
      if (y < edge) return blades(x, y, grass) || grass;
      return hash(x, y) > 0.9 ? [108, 76, 52] : null;
    });
    paint(2, dirt, 30, (x, y) => (hash(x, y) > 0.88 ? [110, 78, 54] : null));
    // Cobble stone: uneven stones with dark seams and per-stone tone.
    paint(3, [128, 128, 132], 14, (x, y) => {
      const row = Math.floor(y / 5), off = (row % 2) * 3, cx = Math.floor((x + off) / 6);
      if (y % 5 === 4 || (x + off) % 6 === 5) return [82, 82, 88];
      const t = (hash(cx, row) - 0.5) * 44;
      return [128 + t, 126 + t, 130 + t];
    });
    // Mossy cobble: the same stones with moss creeping over the seams and some stones.
    paint(27, [128, 128, 132], 14, (x, y) => {
      const row = Math.floor(y / 5), off = (row % 2) * 3, cx = Math.floor((x + off) / 6);
      const seam = y % 5 === 4 || (x + off) % 6 === 5;
      const moss = hash(x + 31, y + 17) < (seam ? 0.7 : 0.16) || hash(cx + 9, row + 9) > 0.86;
      if (moss) return [62 + hash(x, y) * 30, 108 + hash(y, x) * 36, 46];
      if (seam) return [82, 82, 88];
      const t = (hash(cx, row) - 0.5) * 44;
      return [128 + t, 126 + t, 130 + t];
    });
    paint(4, [104, 78, 48], 16, (x, y) => (x % 4 === 0 ? [74, 54, 34] : hash(x, y) > 0.92 ? [128, 98, 62] : null));
    paint(5, [168, 134, 84], 14, (x, y) => (Math.floor(Math.hypot(x - 7.5, y - 7.5)) % 3 === 0 ? [122, 94, 58] : null));
    // Leaves: deep green clumps with bright sunlit specks and see-through gaps shaded dark.
    paint(6, [66, 150, 40], 26, (x, y) => {
      const h = hash(x, y);
      if (h < 0.16) return [28, 78, 24];
      if (h > 0.82) return [112, 184, 58];
      return null;
    });
    paint(7, [178, 140, 86], 14, (x, y) => (y % 4 === 3 || (x + Math.floor(y / 4) * 6) % 16 === 0 ? [126, 96, 58] : null));
    paint(8, [60, 60, 66], 50);
    // Stone brick: pale weathered blocks, each with its own tone, dark mortar.
    paint(9, [172, 152, 130], 10, (x, y) => {
      const row = Math.floor(y / 4), off = (row % 2) * 4, bx = Math.floor((x + off) / 8);
      if (y % 4 === 3 || (x + off) % 8 === 7) return [86, 78, 72];
      const t = (hash(bx, row + 40) - 0.5) * 46;
      return [176 + t, 156 + t, 132 + t * 0.9];
    });
    const trim = (x, y) => x === 0 || y === 0 || x === 15 || y === 15;
    paint(10, [58, 92, 196], 18, (x, y) => (trim(x, y) ? [34, 56, 130] : null));
    paint(11, [188, 62, 54], 18, (x, y) => (trim(x, y) ? [120, 36, 32] : null));
    const ring = (light, base) => (x, y) => {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      return d > 6 || (d > 2 && d < 4) ? light : base;
    };
    paint(12, [58, 92, 196], 12, ring([190, 214, 255], [58, 92, 196]));
    paint(13, [188, 62, 54], 12, ring([255, 200, 190], [188, 62, 54]));
    paint(14, [210, 194, 140], 22);
    // brick modes: clay, stamped and bunker bricks, then team walls and doors
    const courses = (mortar) => (x, y) => (y % 4 === 3 || (x + (Math.floor(y / 4) % 2) * 4) % 8 === 0 ? mortar : null);
    paint(15, [170, 74, 54], 22, courses([200, 184, 168]));
    paint(16, [212, 108, 66], 20, courses([240, 214, 180]));
    paint(17, [104, 66, 62], 14, courses([40, 34, 36]));
    paint(18, [66, 98, 190], 18, courses([30, 44, 100]));
    paint(19, [184, 66, 58], 18, courses([96, 30, 28]));
    const door = (frame) => (x, y) => (x % 5 === 0 || y === 0 || y === 15 ? frame : x === 12 && y === 8 ? [250, 220, 90] : null);
    paint(20, [140, 110, 78], 14, door([58, 92, 196]));
    paint(21, [140, 110, 78], 14, door([188, 62, 54]));
    // Transparent decor tiles: grass tufts and flowers.
    const px = (tile, x, y, c) => { ctx.fillStyle = c; ctx.fillRect(tile * PX + x, y, 1, 1); };
    for (let x = 1; x < 15; x += 2) {
      const h = 5 + Math.floor(hash(x, 3) * 9);
      for (let y = 16 - h; y < 16; y++) {
        px(22, x, y, y < 16 - h + 3 ? '#9ee05a' : '#58a834');
        if (x + 1 < 16 && y > 16 - h + 2) px(22, x + 1, y, '#3f8a2a');
      }
    }
    const flower = (tile, petal, core) => {
      for (let y = 7; y < 16; y++) px(tile, 8, y, '#3f8a2a');
      px(tile, 7, 12, '#58a834'); px(tile, 6, 11, '#58a834'); px(tile, 9, 13, '#58a834'); px(tile, 10, 12, '#58a834');
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) px(tile, 8 + dx, 5 + dy, petal);
      px(tile, 8, 5, core);
    };
    flower(23, '#ffffff', '#ffd23c');
    flower(24, '#ffd62e', '#e08a00');
    flower(25, '#b07cff', '#ffffff');
    flower(26, '#ff4a4a', '#ffe070');
    const out = supersample(canvas);
    hiRes(out.getContext('2d'));
    return out;
  }

  const mats = new Map();
  const mat = (color) => {
    if (!mats.has(color)) mats.set(color, new THREE.MeshLambertMaterial({ color }));
    return mats.get(color);
  };
  const geos = new Map();
  const geo = (w, h, d) => {
    const k = `${w},${h},${d}`;
    if (!geos.has(k)) geos.set(k, new THREE.BoxGeometry(w, h, d));
    return geos.get(k);
  };
  function box(parent, w, h, d, color, x, y, z) {
    const m = new THREE.Mesh(geo(w, h, d), mat(color));
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  }

  /** Weapon pointing down -z with the grip at the origin. */
  function weapon(id) {
    const g = new THREE.Group();
    const wood = 0x8b5a2b, dark = 0x4a3320, iron = 0xb8c0c8, steel = 0x6b7280;
    const c = GC.WEAPONS[id].color;
    if (id === 'pickaxe') {
      const haft = 0xb5692a, band = 0x7a8089, bright = 0xe4e8ee, mid = 0xaeb4bd;
      box(g, 0.085, 0.085, 0.82, haft, 0, 0, -0.28);
      box(g, 0.095, 0.095, 0.2, 0x5a3a1c, 0, 0, 0.1);              // grip wrap
      for (const z of [0.04, 0.1, 0.16]) box(g, 0.1, 0.1, 0.02, 0x3a2410, 0, 0, z);
      box(g, 0.13, 0.19, 0.14, band, 0, 0, -0.66);                  // socket
      box(g, 0.15, 0.05, 0.05, bright, 0, 0.1, -0.7);
      for (const s of [1, -1]) {
        box(g, 0.1, 0.17, 0.12, mid, 0, s * 0.17, -0.66);
        box(g, 0.085, 0.14, 0.1, bright, 0, s * 0.3, -0.6);
        box(g, 0.065, 0.11, 0.085, mid, 0, s * 0.41, -0.53);
        box(g, 0.045, 0.08, 0.065, bright, 0, s * 0.5, -0.46);
      }
      for (const z of [-0.4, -0.5]) box(g, 0.1, 0.1, 0.03, band, 0, 0, z);   // haft bands
    } else if (id === 'sword') {
      box(g, 0.05, 0.05, 0.18, dark, 0, 0, 0.02);
      box(g, 0.24, 0.06, 0.05, 0xd4a62a, 0, 0, -0.1);
      box(g, 0.1, 0.03, 0.66, c, 0, 0, -0.45);
    } else if (id === 'hammer') {
      box(g, 0.07, 0.07, 0.7, wood, 0, 0, -0.22);
      box(g, 0.34, 0.22, 0.2, steel, 0, 0, -0.56);
      box(g, 0.06, 0.25, 0.23, c, 0.18, 0, -0.56);
      box(g, 0.06, 0.25, 0.23, c, -0.18, 0, -0.56);
    } else if (id === 'drill') {
      box(g, 0.18, 0.18, 0.32, c, 0, 0.02, -0.08);
      box(g, 0.07, 0.18, 0.09, dark, 0, -0.14, 0);
      box(g, 0.13, 0.13, 0.14, steel, 0, 0.02, -0.3);
      box(g, 0.09, 0.09, 0.14, iron, 0, 0.02, -0.43);
      box(g, 0.045, 0.045, 0.14, iron, 0, 0.02, -0.56);
    } else if (id === 'bow') {
      box(g, 0.05, 0.4, 0.06, wood, 0, 0, -0.2);
      box(g, 0.05, 0.22, 0.05, c, 0, 0.28, -0.12);
      box(g, 0.05, 0.22, 0.05, c, 0, -0.28, -0.12);
      box(g, 0.01, 0.76, 0.01, 0xeeeeee, 0, 0, -0.03);
    } else if (id === 'crossbow') {
      box(g, 0.08, 0.1, 0.56, wood, 0, 0, -0.18);
      box(g, 0.56, 0.05, 0.06, c, 0, 0.04, -0.42);
      box(g, 0.02, 0.02, 0.4, iron, 0, 0.07, -0.26);
    } else if (id === 'blunderbuss') {
      box(g, 0.09, 0.13, 0.32, wood, 0, -0.02, 0.02);
      box(g, 0.1, 0.1, 0.42, steel, 0, 0.03, -0.3);
      box(g, 0.18, 0.18, 0.1, c, 0, 0.03, -0.54);
    } else if (id === 'rocket') {
      box(g, 0.2, 0.2, 0.82, 0x4d5d3a, 0, 0.04, -0.2);
      box(g, 0.24, 0.24, 0.1, c, 0, 0.04, -0.62);
      box(g, 0.06, 0.16, 0.08, dark, 0, -0.14, -0.05);
      box(g, 0.05, 0.08, 0.12, iron, 0.08, 0.18, -0.2);
    } else {
      box(g, 0.1, 0.16, 0.4, steel, 0, 0, 0);
      box(g, 0.04, 0.04, 0.66, iron, -0.05, 0.06, -0.38);
      box(g, 0.04, 0.04, 0.66, iron, 0.05, 0.06, -0.38);
      for (const z of [-0.24, -0.42, -0.6]) box(g, 0.17, 0.09, 0.05, c, 0, 0.06, z);
    }
    return g;
  }

  /** Blocky humanoid. Origin at the feet, facing -z. */
  function humanoid(team) {
    const root = new THREE.Group();
    const shirt = team === 0 ? 0x3d6bff : 0xe0443a;
    const pants = team === 0 ? 0x27387a : 0x6e2622;
    const skin = 0xd9a47a;
    const trim = team === 0 ? 0x1c2a66 : 0x5a1a17;
    const limb = (x, y, w, h, color, tail, cuff) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, 0);
      box(pivot, w, h, w, color, 0, -h / 2, 0);
      if (tail) box(pivot, w + 0.03, 0.17, w + 0.05, tail, 0, -h + 0.085, -0.01); // boots / gloves
      if (cuff) box(pivot, w + 0.03, 0.08, w + 0.03, cuff, 0, -h + 0.22, 0);
      root.add(pivot);
      return pivot;
    };
    const legL = limb(-0.13, 0.7, 0.23, 0.7, pants, 0x3a2a20);
    const legR = limb(0.13, 0.7, 0.23, 0.7, pants, 0x3a2a20);
    box(root, 0.5, 0.66, 0.27, shirt, 0, 1.03, 0);
    box(root, 0.52, 0.09, 0.29, 0x3a2a20, 0, 0.74, 0);      // belt
    box(root, 0.09, 0.1, 0.03, 0xd4a62a, 0, 0.74, -0.15);   // buckle
    box(root, 0.42, 0.3, 0.05, trim, 0, 1.16, -0.15);       // chest plate
    box(root, 0.16, 0.1, 0.05, 0xd8dde4, 0, 1.28, -0.17);   // plate highlight
    const armL = limb(-0.36, 1.34, 0.2, 0.62, shirt, skin, trim);
    const armR = limb(0.36, 1.34, 0.2, 0.62, shirt, skin, trim);
    box(armL, 0.27, 0.12, 0.27, trim, 0, 0.0, 0);           // shoulder pads
    box(armR, 0.27, 0.12, 0.27, trim, 0, 0.0, 0);
    const head = new THREE.Group();
    head.position.set(0, 1.58, 0);
    root.add(head);
    box(head, 0.44, 0.44, 0.44, skin, 0, 0, 0);
    box(head, 0.47, 0.13, 0.47, shirt, 0, 0.19, 0); // team helmet
    box(head, 0.1, 0.07, 0.02, 0xffffff, -0.1, 0.02, -0.225);
    box(head, 0.1, 0.07, 0.02, 0xffffff, 0.1, 0.02, -0.225);
    box(head, 0.05, 0.06, 0.025, 0x2a3d7a, -0.1, 0.02, -0.232);
    box(head, 0.05, 0.06, 0.025, 0x2a3d7a, 0.1, 0.02, -0.232);
    box(head, 0.14, 0.03, 0.02, 0x7a3a2a, 0, -0.1, -0.225); // mouth
    box(head, 0.47, 0.2, 0.1, 0x4a3020, 0, 0.1, 0.19);      // hair at the back
    box(head, 0.06, 0.09, 0.06, 0xc48a60, 0, -0.04, -0.24);  // nose
    const hand = new THREE.Group();
    hand.position.set(0, -0.58, -0.06);
    armR.add(hand);
    const cube = box(root, 0.36, 0.36, 0.36, 0xffd23c, 0, 1.1, 0.33);
    cube.visible = false;
    return { root, head, armL, armR, legL, legR, hand, cube, weapon: null, phase: 0 };
  }

  function textSprite(draw, w, h, scale) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
    sprite.scale.set((w / h) * scale, scale, 1);
    sprite.userData.redraw = (...args) => {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      draw(ctx, ...args);
      texture.needsUpdate = true;
    };
    return sprite;
  }

  GC.models = { FACES, TILES, makeAtlas, box, mat, geo, weapon, humanoid, textSprite };
})((globalThis.GC = globalThis.GC || {}));
