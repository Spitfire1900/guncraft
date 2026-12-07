// A* over standable cells. Paths may walk, jump, drop, dig through, bridge or pillar up.
(function (GC) {
  'use strict';
  const { W, H, L } = GC;
  const SIZE = W * H * L;
  const MAX_NODES = 7000;

  const g = new Float32Array(SIZE);
  const parent = new Int32Array(SIZE);
  const kind = new Uint8Array(SIZE);
  const seen = new Uint32Array(SIZE);
  const closed = new Uint32Array(SIZE);
  let generation = 0;

  const heapI = [], heapF = [];
  function push(i, f) {
    let n = heapI.length;
    heapI.push(i); heapF.push(f);
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (heapF[p] <= f) break;
      heapI[n] = heapI[p]; heapF[n] = heapF[p]; n = p;
    }
    heapI[n] = i; heapF[n] = f;
  }
  function pop() {
    const top = heapI[0];
    const i = heapI.pop(), f = heapF.pop();
    const len = heapI.length;
    if (len) {
      let n = 0;
      for (;;) {
        let c = 2 * n + 1;
        if (c >= len) break;
        if (c + 1 < len && heapF[c + 1] < heapF[c]) c++;
        if (heapF[c] >= f) break;
        heapI[n] = heapI[c]; heapF[n] = heapF[c]; n = c;
      }
      heapI[n] = i; heapF[n] = f;
    }
    return top;
  }

  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  GC.NAV = { WALK: 0, BRIDGE: 1, PILLAR: 2 };

  /**
   * Returns [{x,y,z,kind}] from just after start toward goal (possibly partial).
   * canBuild: the bot is holding blocks.
   */
  GC.findPath = function (world, start, goal, canBuild) {
    generation++;
    heapI.length = 0; heapF.length = 0;

    const sx = GC.clamp(Math.floor(start.x), 0, W - 1);
    const sy = GC.clamp(Math.floor(start.y + 0.1), 1, H - 3);
    const sz = GC.clamp(Math.floor(start.z), 0, L - 1);
    const gx = Math.floor(goal.x), gy = Math.floor(goal.y + 0.1), gz = Math.floor(goal.z);

    const heur = (x, y, z) => {
      const dx = Math.abs(x - gx), dz = Math.abs(z - gz);
      return Math.max(dx, dz) + 0.414 * Math.min(dx, dz) + Math.abs(y - gy) * 1.2;
    };

    // Cost of making a cell passable: 0 if air, Infinity if unbreakable.
    const clear = (x, y, z) => {
      const id = world.get(x, y, z);
      return id === 0 ? 0 : 0.6 + GC.BLOCKS[id].hardness * 3.5;
    };

    const start_i = sx + W * (sz + L * sy);
    seen[start_i] = generation;
    g[start_i] = 0;
    parent[start_i] = -1;
    push(start_i, heur(sx, sy, sz));

    let best = start_i, bestH = heur(sx, sy, sz), expanded = 0;

    const relax = (from, x, y, z, cost, k) => {
      if (x < 0 || x >= W || z < 0 || z >= L || y < 1 || y > H - 3 || cost === Infinity) return;
      const i = x + W * (z + L * y);
      if (closed[i] === generation) return;
      const ng = g[from] + cost;
      if (seen[i] === generation && g[i] <= ng) return;
      seen[i] = generation;
      g[i] = ng;
      parent[i] = from;
      kind[i] = k;
      push(i, ng + heur(x, y, z) * 1.25);
    };

    while (heapI.length && expanded < MAX_NODES) {
      const i = pop();
      if (closed[i] === generation) continue;
      closed[i] = generation;
      expanded++;
      const x = i % W, z = Math.floor(i / W) % L, y = Math.floor(i / (W * L));
      const h = heur(x, y, z);
      if (h < bestH) { bestH = h; best = i; }
      if (x === gx && z === gz && Math.abs(y - gy) <= 1) { best = i; break; }

      for (const [dx, dz] of DIRS) {
        const nx = x + dx, nz = z + dz;
        const body = clear(nx, y, nz) + clear(nx, y + 1, nz);
        if (world.solid(nx, y - 1, nz)) {
          relax(i, nx, y, nz, 1 + body, 0);
        } else if (body === 0) {
          let drop = 1;
          while (drop <= 6 && !world.solid(nx, y - 1 - drop, nz)) drop++;
          if (drop <= 6) relax(i, nx, y - drop, nz, 1 + drop * 0.3 + (drop > 3 ? 4 : 0), 0);
          if (canBuild) relax(i, nx, y, nz, 3.2, 1);
        }
        // step up one block
        if (world.solid(nx, y, nz)) {
          relax(i, nx, y + 1, nz, 1.5 + clear(x, y + 2, z) + clear(nx, y + 1, nz) + clear(nx, y + 2, nz), 0);
        }
        // step down while digging (tunnelling downward)
        if (body > 0 && y > 2 && world.solid(nx, y - 2, nz)) {
          relax(i, nx, y - 1, nz, 1.4 + body + clear(nx, y - 1, nz), 0);
        }
      }
      for (const [dx, dz] of DIAG) {
        const nx = x + dx, nz = z + dz;
        if (!world.solid(nx, y - 1, nz) || world.solid(nx, y, nz) || world.solid(nx, y + 1, nz)) continue;
        if (world.solid(x + dx, y, z) || world.solid(x + dx, y + 1, z) || world.solid(x, y, z + dz) || world.solid(x, y + 1, z + dz)) continue;
        if (!world.solid(x + dx, y - 1, z) || !world.solid(x, y - 1, z + dz)) continue;
        relax(i, nx, y, nz, 1.414, 0);
      }
      if (canBuild) relax(i, x, y + 1, z, 3.5 + clear(x, y + 2, z), 2);
    }

    const path = [];
    for (let i = best; i !== -1 && i !== start_i; i = parent[i]) {
      path.push({ x: i % W, y: Math.floor(i / (W * L)), z: Math.floor(i / W) % L, kind: kind[i] });
    }
    return path.reverse();
  };
})((globalThis.GC = globalThis.GC || {}));
