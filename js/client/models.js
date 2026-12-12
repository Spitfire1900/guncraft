// Procedural textures and box models: no image assets needed.
(function (GC) {
  'use strict';
  const TILES = 28, PX = 16;

  // [top, side, bottom] atlas tile for each block id.
  const FACES = [null, [0, 1, 2], [2, 2, 2], [3, 3, 3], [5, 4, 5], [6, 6, 6], [7, 7, 7], [8, 8, 8],
    [9, 9, 9], [10, 10, 10], [11, 11, 11], [12, 10, 10], [13, 11, 11], [14, 14, 14],
    [15, 15, 15], [16, 16, 16], [17, 17, 17], [18, 18, 18], [19, 19, 19], [20, 20, 20], [21, 21, 21]];

  /** Double the atlas resolution and add fine grain and soft cell shading so blocks read as detailed, not flat pixels. */
  function supersample(src) {
    const out = document.createElement('canvas');
    out.width = src.width * 2;
    out.height = src.height * 2;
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
        const n = ((h & 255) / 255 - 0.5) * 22;
        // Bevel: lit top-left, shaded bottom-right inside each original pixel.
        const bev = (x & 1) === 0 && (y & 1) === 0 ? 7 : (x & 1) && (y & 1) ? -9 : 0;
        for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, d[i + c] + n + bev));
      }
    ctx.putImageData(img, 0, 0);
    return out;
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
    return supersample(canvas);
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
      box(g, 0.06, 0.06, 0.75, wood, 0, 0, -0.25);
      box(g, 0.09, 0.14, 0.11, steel, 0, 0, -0.6);
      // Two picks stepping back towards the grip, giving the head its curve.
      for (const s of [1, -1]) {
        box(g, 0.065, 0.13, 0.085, iron, 0, s * 0.13, -0.585);
        box(g, 0.05, 0.11, 0.065, iron, 0, s * 0.235, -0.545);
        box(g, 0.035, 0.08, 0.045, iron, 0, s * 0.31, -0.495);
      }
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
    const limb = (x, y, w, h, color) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, 0);
      box(pivot, w, h, w, color, 0, -h / 2, 0);
      root.add(pivot);
      return pivot;
    };
    const legL = limb(-0.13, 0.7, 0.23, 0.7, pants);
    const legR = limb(0.13, 0.7, 0.23, 0.7, pants);
    box(root, 0.5, 0.66, 0.27, shirt, 0, 1.03, 0);
    const armL = limb(-0.36, 1.34, 0.2, 0.62, shirt);
    const armR = limb(0.36, 1.34, 0.2, 0.62, shirt);
    const head = new THREE.Group();
    head.position.set(0, 1.58, 0);
    root.add(head);
    box(head, 0.44, 0.44, 0.44, skin, 0, 0, 0);
    box(head, 0.47, 0.13, 0.47, shirt, 0, 0.19, 0); // team helmet
    box(head, 0.08, 0.06, 0.02, 0x222222, -0.1, 0.02, -0.225);
    box(head, 0.08, 0.06, 0.02, 0x222222, 0.1, 0.02, -0.225);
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
