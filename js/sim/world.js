// Voxel storage, arena generation and ray casting.
(function (GC) {
  'use strict';
  const { W, H, L, B, GROUND: G } = GC;

  // Part spawners, listed for the blue half and mirrored. Each one only ever offers parts of its
  // own weapon. For 2- and 3-part weapons a mirrored pair shares a unit, so both teams see the same
  // part there. A 4-part weapon has only four spawners, so each is its own unit and all four parts
  // are always out: two on each half, swapping as parts rotate. Per weapon: 2-part 8, 3-part 6,
  // 4-part 4. Every spot is open ground or the watchtower top (stairs); trees and ruined walls
  // are kept off them. The 4-part spawners by the vaults sit beside the top of each staircase.
  const SPOTS = [
    ['sword', 23, 4], ['bow', 41, 4], ['bow', 14, 9], ['sword', 50, 9],
    ['sword', 12, 24], ['bow', 52, 20], ['bow', 27, 24], ['sword', 38, 26],
    ['hammer', 6, 30], ['rifle', 58, 31], ['blunderbuss', 21, 35], ['hammer', 43, 37],
    ['rifle', 50, 26, G + 6], ['blunderbuss', 32, 28],
    ['blunderbuss', 8, 16], ['hammer', 56, 15], ['rifle', 32, 21],
    ['drill', 13, 47], ['rocket', 56, 51], ['rail', 32, 45], ['rocket', 5, 51], ['drill', 59, 52],
  ];
  const nearSpot = (x, z, r) => SPOTS.some(([, sx, sz, fy]) => fy === undefined && Math.abs(sx - x) <= r && Math.abs(sz - z) <= r);

  class World {
    /** features: { forts, bunker } from the brick mode, if any. */
    constructor(seed, features = {}) {
      this.features = features;
      this.data = new Uint8Array(W * H * L);
      this.listeners = [];
      this.rand = GC.rng(seed);
      // Layout: team 0 is built, team 1 is its mirror image.
      this.bases = [0, 1].map((team) => {
        const mz = (z) => (team === 0 ? z : L - 1 - z);
        return {
          team,
          pad: { x: 32.5, y: G + 1, z: mz(12) + 0.5 },
          spawns: [-6, -3, 0, 3, 6].map((dx) => ({ x: 32.5 + dx, y: G + 1, z: mz(5) + 0.5 })),
        };
      });
      this.cubeHome = { x: 32.5, y: G + 2, z: L / 2 };
      this.spawnerSpots = [];
      this.generate();
      if (features.forts) GC.buildForts(this);
    }

    idx(x, y, z) { return x + W * (z + L * y); }
    inside(x, y, z) { return x >= 0 && x < W && y >= 0 && y < H && z >= 0 && z < L; }

    get(x, y, z) {
      if (y >= H) return B.AIR;
      if (x < 0 || x >= W || z < 0 || z >= L || y < 0) return B.BEDROCK;
      return this.data[x + W * (z + L * y)];
    }
    solid(x, y, z) { return this.get(x, y, z) !== B.AIR; }
    breakable(x, y, z) {
      const id = this.get(x, y, z);
      return id !== B.AIR && GC.BLOCKS[id].hardness < Infinity;
    }
    set(x, y, z, id) {
      if (!this.inside(x, y, z)) return;
      this.data[this.idx(x, y, z)] = id;
      for (const fn of this.listeners) fn(x, y, z, id);
    }

    /** Highest solid block y in a column, or -1. */
    surface(x, z) {
      for (let y = H - 1; y >= 0; y--) if (this.solid(x, y, z)) return y;
      return -1;
    }

    /** Pads and spawn points can't be built over. */
    isProtected(x, y, z) {
      for (const base of this.bases) {
        if (Math.abs(x - Math.floor(base.pad.x)) <= 2 && Math.abs(z - Math.floor(base.pad.z)) <= 2 && y <= G + 4) {
          // Bunker modes open the pad to building, except where the cube sits.
          if (!this.features.bunker) return true;
          return x === Math.floor(base.pad.x) && z === Math.floor(base.pad.z) && y === G + 1;
        }
        for (const s of base.spawns) {
          if (Math.abs(x - Math.floor(s.x)) <= 1 && Math.abs(z - Math.floor(s.z)) <= 1 && y <= G + 3) return true;
        }
      }
      const c = this.cubeHome;
      return Math.abs(x - Math.floor(c.x)) <= 1 && Math.abs(z + 0.5 - c.z) <= 1.5 && y >= G + 1 && y <= G + 4;
    }

    generate() {
      const rand = this.rand;
      const half = L / 2;
      const fill = (x0, y0, z0, x1, y1, z1, id) => {
        for (let x = x0; x <= x1; x++)
          for (let y = y0; y <= y1; y++)
            for (let z = z0; z <= z1; z++) if (this.inside(x, y, z)) this.data[this.idx(x, y, z)] = id;
      };

      // Value noise for gentle hills.
      const lattice = [];
      for (let i = 0; i < 20 * 20; i++) lattice.push(rand());
      const noise = (x, z) => {
        const fx = x / 9, fz = z / 9, ix = Math.floor(fx), iz = Math.floor(fz);
        const s = (t) => t * t * (3 - 2 * t);
        const tx = s(fx - ix), tz = s(fz - iz);
        const v = (a, b) => lattice[((a % 20) + 20) % 20 + 20 * (((b % 20) + 20) % 20)];
        const a = v(ix, iz) + (v(ix + 1, iz) - v(ix, iz)) * tx;
        const b = v(ix, iz + 1) + (v(ix + 1, iz + 1) - v(ix, iz + 1)) * tx;
        return a + (b - a) * tz;
      };

      for (let x = 0; x < W; x++) {
        for (let z = 0; z < half; z++) {
          let h = G;
          if (z > 22 && Math.hypot(x - 32, z - half) > 12) h += Math.max(0, Math.floor((noise(x, z) - 0.42) * 7));
          for (let y = 0; y <= h; y++) {
            let id = y === 0 ? B.BEDROCK : y < h - 2 ? B.STONE : y < h ? B.DIRT : B.GRASS;
            this.data[this.idx(x, y, z)] = id;
          }
        }
      }

      // Trees.
      for (let i = 0; i < 18; i++) {
        const x = 3 + Math.floor(rand() * (W - 6));
        const z = 22 + Math.floor(rand() * (half - 34));
        if (Math.abs(x - 32) < 5) continue;
        const y = this.surface(x, z) + 1;
        const th = 3 + Math.floor(rand() * 2);
        // Keep a clearing around the shrine so it stands open under the sky, trees framing it at the sides.
        if (Math.abs(x - 32) < 14 && z > half - 24) continue;
        if (nearSpot(x, z, 3)) continue; // no spawner up in a canopy
        if ((x + z) % 3 === 0) {
          // Pine: a tall trunk wrapped in tapering tiers of needles.
          const top = y + th + 4;
          for (let t = 0; t < 4; t++) {
            const r = 3 - t;
            const ly = top - t * 2 - 1;
            fill(x - r, ly, z - Math.max(1, r - 1), x + r, ly + 1, z + Math.max(1, r - 1), B.LEAVES);
            fill(x - Math.max(1, r - 1), ly, z - r, x + Math.max(1, r - 1), ly + 1, z + r, B.LEAVES);
          }
          fill(x, top + 1, z, x, top + 1, z, B.LEAVES);
          fill(x, y, z, x, top, z, B.WOOD);
          continue;
        }
        fill(x - 2, y + th - 1, z - 1, x + 2, y + th, z + 1, B.LEAVES);
        fill(x - 1, y + th - 1, z - 2, x + 1, y + th, z + 2, B.LEAVES);
        fill(x - 2, y + th + 1, z - 2, x + 2, y + th + 1, z + 2, B.LEAVES);
        fill(x - 1, y + th + 2, z - 1, x + 1, y + th + 2, z + 1, B.LEAVES);
        fill(x, y, z, x, y + th + 1, z, B.WOOD);
      }

      // Ruined walls for cover.
      for (let i = 0; i < 14; i++) {
        const x = 4 + Math.floor(rand() * (W - 12));
        const z = 23 + Math.floor(rand() * (half - 31));
        const along = rand() < 0.65;
        const len = 3 + Math.floor(rand() * 4);
        const id = rand() < 0.6 ? B.BRICK : B.PLANKS;
        for (let j = 0; j < len; j++) {
          const bx = along ? x + j : x, bz = along ? z : z + j;
          if (Math.abs(bx - 32) < 3) continue;
          const y = this.surface(bx, bz) + 1;
          const top = y + (rand() < 0.3 ? 0 : 1 + Math.floor(rand() * 2));
          if (!nearSpot(bx, bz, 1)) fill(bx, y, bz, bx, top, bz, id);
        }
      }

      // Watchtower with a staircase.
      const tx = 50, tz = 26;
      fill(tx - 2, G + 1, tz - 2, tx + 2, G + 12, tz + 2, B.AIR);
      for (const [cx, cz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) fill(tx + cx, G + 1, tz + cz, tx + cx, G + 4, tz + cz, B.WOOD);
      fill(tx - 2, G + 5, tz - 2, tx + 2, G + 5, tz + 2, B.PLANKS);
      for (let i = 0; i < 5; i++) fill(tx - 8 + i + 1, G + 1, tz, tx - 8 + i + 1, G + 1 + i, tz, B.PLANKS);

      // Shallow sandy trench across mid-field: crouch in it for cover, hop straight out of it.
      for (let x = 6; x < W - 6; x++) {
        if (Math.abs(x - 32) < 7 || (x > 16 && x < 22)) continue;
        const z = half - 15;
        const y = this.surface(x, z);
        fill(x, G, z, x, y + 6, z + 1, B.AIR);
        fill(x, G - 1, z, x, G - 1, z + 1, B.SAND);
      }

      // Buried vaults holding top-tier parts, each reached by a staircase.
      for (const [vx, vz, shaft] of [[10, 38, true], [53, 42, true]]) {
        fill(vx - 3, 2, vz - 3, vx + 3, 6, vz + 3, B.BRICK);
        fill(vx - 2, 3, vz - 2, vx + 2, 5, vz + 2, B.AIR);
        if (shaft) {
          // Stairs down so you can walk out again.
          for (let i = 0; i < 7; i++) {
            const sz = vz + 8 - i, floor = G - i - 1;
            fill(vx, floor, sz, vx + 1, floor, sz, B.PLANKS);
            fill(vx, floor + 1, sz, vx + 1, floor + 4, sz, B.AIR);
          }
          // Where the ground rises above the top step, keep climbing until it is one step away.
          for (let k = 1; k < 10; k++) {
            const sz = vz + 8 + k, floor = G - 1 + k;
            if (Math.max(this.surface(vx, sz), this.surface(vx + 1, sz)) <= floor) break;
            fill(vx, floor, sz, vx + 1, floor, sz, B.PLANKS);
            fill(vx, floor + 1, sz, vx + 1, floor + 4, sz, B.AIR);
          }
          fill(vx, 3, vz + 1, vx + 1, 5, vz + 2, B.AIR);
        } else {
          const y = this.surface(vx, vz) + 1;
          fill(vx, y, vz, vx, y, vz, B.BRICK); // tell-tale marker stone
        }
      }

      // Mirror the built half.
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
          for (let z = 0; z < half; z++) this.data[this.idx(x, y, L - 1 - z)] = this.data[this.idx(x, y, z)];

      // Central plaza and cube pedestal.
      for (let x = 22; x <= 42; x++)
        for (let z = half - 10; z <= half + 9; z++) {
          if (Math.hypot(x - 32, z + 0.5 - half) > 9.5) continue;
          fill(x, G + 1, z, x, G + 8, z, B.AIR);
          fill(x, G, z, x, G, z, B.STONE);
        }
      fill(31, G + 1, half - 1, 33, G + 1, half, B.BRICK);
      for (const [px, pz] of [[25, half - 6], [38, half - 6], [25, half + 4], [38, half + 4]]) {
        fill(px, G + 1, pz, px, G + 5, pz, B.BRICK); // slim, tall stacked-stone shrine pillars
      }
      fill(28, G + 1, half - 8, 30, G + 2, half - 8, B.BRICK);
      fill(34, G + 1, half + 7, 36, G + 2, half + 7, B.BRICK);

      // Bases.
      for (const team of [0, 1]) {
        const mz = (z) => (team === 0 ? z : L - 1 - z);
        const box = (x0, y0, z0, x1, y1, z1, id) => fill(x0, y0, Math.min(mz(z0), mz(z1)), x1, y1, Math.max(mz(z0), mz(z1)), id);
        const wall = team === 0 ? B.BLUE : B.RED;
        const pad = team === 0 ? B.BLUEPAD : B.REDPAD;
        box(20, G + 1, 1, 44, G + 10, 18, B.AIR);
        box(20, 1, 1, 44, G - 1, 18, B.STONE);
        box(20, G, 1, 44, G, 18, B.STONE);
        box(26, G - 3, 8, 38, G - 1, 16, B.BEDROCK); // can't undermine the target
        box(24, G, 2, 40, G, 8, wall);
        box(30, G, 10, 34, G, 14, pad);
        // front wall with three gates
        box(20, G + 1, 18, 44, G + 3, 18, wall);
        for (const gx of [22, 31, 41]) box(gx, G + 1, 18, gx + (gx === 31 ? 2 : 1), G + 3, 18, B.AIR);
        // side walls with one gate each
        for (const sx of [20, 44]) {
          box(sx, G + 1, 1, sx, G + 3, 18, wall);
          box(sx, G + 1, 9, sx, G + 3, 10, B.AIR);
        }
        // battlement steps behind the front wall
        for (const sx of [25, 37]) {
          box(sx, G + 1, 17, sx + 2, G + 1, 17, B.PLANKS);
          box(sx, G + 1, 16, sx, G + 1, 16, B.PLANKS);
        }
      }

      const spot = (weapon, x, y, z, unit) =>
        this.spawnerSpots.push({ weapon, tier: GC.WEAPONS[weapon].parts.length, unit, x: x + 0.5, y, z: z + 0.5 });
      SPOTS.forEach(([weapon, x, z, fixedY], unit) => {
        for (const mirrored of [false, true]) {
          const sz = mirrored ? L - 1 - z : z;
          const y = fixedY !== undefined ? fixedY : this.surface(x, z) + 1;
          if (fixedY === undefined) fill(x, y, sz, x, y + 2, sz, B.AIR);
          spot(weapon, x, y, sz, GC.WEAPONS[weapon].parts.length === 4 ? `${unit}${mirrored ? 'r' : 'b'}` : unit);
        }
      });
      for (const x of [23, 41]) spot('rail', x, G + 1, half - 0.5, SPOTS.length + (x > 32 ? 1 : 0));
    }

    /** Voxel DDA. dir must be normalised. */
    raycast(ox, oy, oz, dx, dy, dz, maxDist) {
      let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
      const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
      const tdx = sx ? Math.abs(1 / dx) : Infinity;
      const tdy = sy ? Math.abs(1 / dy) : Infinity;
      const tdz = sz ? Math.abs(1 / dz) : Infinity;
      let tx = sx ? (sx > 0 ? x + 1 - ox : ox - x) * tdx : Infinity;
      let ty = sy ? (sy > 0 ? y + 1 - oy : oy - y) * tdy : Infinity;
      let tz = sz ? (sz > 0 ? z + 1 - oz : oz - z) * tdz : Infinity;
      let nx = 0, ny = 0, nz = 0, t = 0;
      while (t <= maxDist) {
        const id = this.get(x, y, z);
        if (id !== B.AIR) return { x, y, z, nx, ny, nz, dist: t, id };
        if (tx < ty && tx < tz) { x += sx; t = tx; tx += tdx; nx = -sx; ny = 0; nz = 0; }
        else if (ty < tz) { y += sy; t = ty; ty += tdy; nx = 0; ny = -sy; nz = 0; }
        else { z += sz; t = tz; tz += tdz; nx = 0; ny = 0; nz = -sz; }
      }
      return null;
    }

    lineOfSight(a, b) {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 0.01) return true;
      return !this.raycast(a.x, a.y, a.z, dx / d, dy / d, dz / d, d);
    }
  }

  GC.World = World;
})((globalThis.GC = globalThis.GC || {}));
