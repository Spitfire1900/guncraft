// The land around the arena, built from the same blocks as the arena so it meshes and shades identically:
// a flat meadow apron by the walls, hills rising into wooded ridges, and lakes sitting in blocky sandy basins.
// Scenery only: nothing here is part of the simulation.
(function (GC) {
  'use strict';
  const { W, L, B, GROUND: G } = GC;
  const PAD = 80, TOP = 48;
  const smooth = (a, b, v) => { const t = GC.clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  // Lakes past both ends (so each team looks down the arena onto water) and one off each side.
  const LAKES = [[W / 2, -44, 40, 22], [W / 2 + 6, L + 45, 36, 24], [-42, L * 0.33, 22, 32], [W + 44, L * 0.64, 24, 36]];

  class Outskirts {
    constructor(seed = 21) {
      this.x0 = -PAD; this.z0 = -PAD; this.x1 = W + PAD; this.z1 = L + PAD;
      this.H = TOP;
      this.yMin = G - 4; // everything below is solid stone nobody can see
      this.sx = this.x1 - this.x0; this.sz = this.z1 - this.z0;
      this.data = new Uint8Array(this.sx * this.sz * TOP);
      this.top = new Uint8Array(this.sx * this.sz); // highest solid y per column, so meshing skips the empty sky
      this.ground = new Uint8Array(this.sx * this.sz).fill(G); // surface height per column
      this.rand = GC.rng(seed);
      this.lattice = Float32Array.from({ length: 64 * 64 }, () => this.rand());
      this.generate();
    }

    noise(x, z, s) {
      x /= s; z /= s;
      const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
      const v = (i, j) => this.lattice[(i & 63) * 64 + (j & 63)];
      const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
      const a = v(xi, zi) + (v(xi + 1, zi) - v(xi, zi)) * sx;
      const b = v(xi, zi + 1) + (v(xi + 1, zi + 1) - v(xi, zi + 1)) * sx;
      return a + (b - a) * sz;
    }

    inArena(x, z) { return x >= 0 && x < W && z >= 0 && z < L; }
    inside(x, z) { return x >= this.x0 && x < this.x1 && z >= this.z0 && z < this.z1; }
    idx(x, y, z) { return (x - this.x0) + this.sx * ((z - this.z0) + this.sz * y); }

    get(x, y, z) {
      if (y < 0 || y >= TOP) return B.AIR;
      if (this.inArena(x, z) || !this.inside(x, z)) return y <= G ? B.STONE : B.AIR;
      if (y < this.yMin) return B.STONE;
      return this.data[this.idx(x, y, z)];
    }
    solid(x, y, z) { return this.get(x, y, z) !== B.AIR; }
    set(x, y, z, id) {
      if (y < this.yMin || y >= TOP || !this.inside(x, z) || this.inArena(x, z)) return;
      this.data[this.idx(x, y, z)] = id;
      const c = (x - this.x0) + this.sx * (z - this.z0);
      if (id && y > this.top[c]) this.top[c] = y;
    }
    /** Highest y worth meshing in a column. */
    colTop(x, z) { return this.inside(x, z) ? this.top[(x - this.x0) + this.sx * (z - this.z0)] : G; }
    surface(x, z) { return this.inside(x, z) && !this.inArena(x, z) ? this.ground[(x - this.x0) + this.sx * (z - this.z0)] : G; }
    /** Lowest y with a face that can show: nothing under the lowest neighbouring surface is ever seen. */
    colBottom(x, z) {
      return Math.max(this.yMin, Math.min(this.surface(x, z), this.surface(x - 1, z), this.surface(x + 1, z), this.surface(x, z - 1), this.surface(x, z + 1)));
    }
    fill(x0, y0, z0, x1, y1, z1, id) {
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) this.set(x, y, z, id);
    }

    /** Blocks from the arena's edge. */
    dist(x, z) {
      const dx = Math.max(-x, x - (W - 1), 0), dz = Math.max(-z, z - (L - 1), 0);
      return Math.hypot(dx, dz);
    }

    /** > 0 inside a lake, rising towards its middle; a little below 0 is the beach. */
    lake(x, z) {
      let m = -Infinity;
      for (const [cx, cz, rx, rz] of LAKES) m = Math.max(m, 1 - Math.hypot((x - cx) / rx, (z - cz) / rz));
      return m + (this.noise(x + 300, z + 300, 7) - 0.5) * 0.3;
    }

    /** Grass tufts thin out with distance so the far hills don't drown in cards nobody can see. */
    decorAt(x, z) {
      const d = this.dist(x, z);
      if (d < 14) return true;
      const h = (Math.imul(x, 2654435761) ^ Math.imul(z, 1597334677)) >>> 0;
      return (h & 1023) / 1024 < Math.exp(-(d - 14) / 9);
    }

    generate() {
      this.tops = new Map();
      for (let x = this.x0; x < this.x1; x++)
        for (let z = this.z0; z < this.z1; z++) {
          if (this.inArena(x, z)) continue;
          const d = this.dist(x, z), m = this.lake(x, z);
          const n1 = this.noise(x, z, 22), n2 = this.noise(x + 100, z - 50, 9);
          let hill = smooth(8, 44, d) * (4 + 9 * n1) + smooth(4, 16, d) * (n2 - 0.3) * 2.2;
          hill *= 1 - smooth(66, 80, d);            // ease back down to meet the far meadow
          hill *= 1 - smooth(-0.45, 0.02, m);       // land flattens out towards the shore
          let h = G + Math.max(0, Math.round(hill)), top = B.GRASS;
          if (d <= 2) h = G;                        // level apron against the wall
          if (m > 0.04) { h = G - 1 - Math.min(2, Math.floor(m * 5)); top = B.SAND; }
          else if (m > -0.12) { h = G; top = B.SAND; }
          this.fill(x, this.yMin, z, x, h - 4, z, B.STONE);
          this.fill(x, Math.max(this.yMin, h - 3), z, x, h - 1, z, top === B.SAND ? B.SAND : B.DIRT);
          this.set(x, h, z, top);
          this.tops.set(x * 4096 + z, { h, top, d, m });
          this.ground[(x - this.x0) + this.sx * (z - this.z0)] = h;
        }
      this.plantTrees();
    }

    plantTrees() {
      const rand = this.rand, placed = [];
      for (let i = 0; i < 4000 && placed.length < 230; i++) {
        const x = this.x0 + 2 + Math.floor(rand() * (this.sx - 4)), z = this.z0 + 2 + Math.floor(rand() * (this.sz - 4));
        const t = this.tops.get(x * 4096 + z);
        if (!t || t.top !== B.GRASS || t.d < 5 || t.d > 74 || t.m > -0.25) continue;
        const forest = this.noise(x - 200, z + 90, 26);
        if (rand() > 0.12 + 0.88 * smooth(0.42, 0.68, forest)) continue;
        if (placed.some(([px, pz]) => Math.abs(px - x) < 5 && Math.abs(pz - z) < 5)) continue;
        placed.push([x, z]);
        this.tree(x, t.h + 1, z, rand);
      }
    }

    /** The arena's two tree kinds: a round oak and a tiered pine. */
    tree(x, y, z, rand) {
      const th = 3 + Math.floor(rand() * 2);
      if (rand() < 0.4) {
        const top = y + th + 4;
        for (let t = 0; t < 4; t++) {
          const r = 3 - t, ly = top - t * 2 - 1;
          this.fill(x - r, ly, z - Math.max(1, r - 1), x + r, ly + 1, z + Math.max(1, r - 1), B.LEAVES);
          this.fill(x - Math.max(1, r - 1), ly, z - r, x + Math.max(1, r - 1), ly + 1, z + r, B.LEAVES);
        }
        this.fill(x, top + 1, z, x, top + 1, z, B.LEAVES);
        this.fill(x, y, z, x, top, z, B.WOOD);
        return;
      }
      this.fill(x - 2, y + th - 1, z - 1, x + 2, y + th, z + 1, B.LEAVES);
      this.fill(x - 1, y + th - 1, z - 2, x + 1, y + th, z + 2, B.LEAVES);
      this.fill(x - 2, y + th + 1, z - 2, x + 2, y + th + 1, z + 2, B.LEAVES);
      this.fill(x - 1, y + th + 2, z - 1, x + 1, y + th + 2, z + 1, B.LEAVES);
      this.fill(x, y, z, x, y + th + 1, z, B.WOOD);
    }
  }

  GC.Outskirts = Outskirts;
})((globalThis.GC = globalThis.GC || {}));
