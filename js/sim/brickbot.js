// How CPU players use the brick modes. Only called when game.brick exists.
(function (GC) {
  'use strict';
  const { WEAPONS, dist3 } = GC;
  const P = GC.Bot.prototype;

  const clearInput = (i) => { i.forward = i.strafe = 0; i.jump = i.attack = i.interact = false; i.mineCell = null; };
  const hdist = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);

  /** Lowest, then nearest, cells within range. */
  const nearest = (cells, pos, n, range) => cells
    .map((c) => ({ c, d: Math.hypot(c[0] + 0.5 - pos.x, c[1] - pos.y, c[2] + 0.5 - pos.z) }))
    .filter((o) => o.d < range).sort((p, q) => p.c[1] - q.c[1] || p.d - q.d).slice(0, n).map((o) => o.c);

  /** No enemy close enough to make a job dangerous. */
  P.idle = function () {
    return !(this.target && this.lostFor < 0.4 && dist3(this.a.pos, this.target.pos) < 7);
  };

  /** A short job: dig or build a list of cells, walking to them if needed. */
  P.setJob = function (kind, cells, secs) {
    if (cells.length) this.job = { kind, cells, until: this.game.elapsed + secs, fails: 0 };
  };

  P.runJob = function (dt) {
    const job = this.job, a = this.a, game = this.game, world = game.world;
    if (!job) return false;
    const objective = this.goal.type === 'plant' || this.goal.type === 'defuse';
    if (game.elapsed > job.until || !this.idle() || objective || game.cube.carrier === a ||
      (job.kind === 'build' && !a.blockCount())) { this.job = null; return false; }
    job.cells = job.cells.filter((c) => (job.kind === 'dig' ? world.breakable(...c) : world.inside(...c) && !world.solid(...c)));
    const c = job.cells[0];
    if (!c) { this.job = null; return false; }
    const mid = { x: c[0] + 0.5, y: c[1] + 0.5, z: c[2] + 0.5 };
    const eye = a.eye();
    clearInput(a.input);
    if (dist3(eye, mid) > 4.8) { this.travel(dt, { x: mid.x, y: a.pos.y, z: mid.z }, true); return true; }
    this.turnTo(Math.atan2(-(mid.x - eye.x), -(mid.z - eye.z)), Math.atan2(mid.y - eye.y, hdist(mid, eye)), dt, 12);
    if (job.kind === 'dig') { a.weapon = 'pickaxe'; a.input.mineCell = c; }
    else if (a.placeCooldown <= 0 && !game.placeBlock(a, ...c)) {
      // blocked (often by ourselves): step back and try another cell
      this.steer(a.pos.x - mid.x, a.pos.z - mid.z);
      job.cells.push(job.cells.shift());
      if (++job.fails > 12) this.job = null;
    }
    return true;
  };

  /** Mode-specific priorities. True means this tick's actions are decided. */
  P.brickBefore = function (dt) {
    const game = this.game, brick = game.brick, a = this.a, c = game.cube;
    const free = () => !this.job && this.idle() && c.carrier !== a && this.goal.type !== 'plant' && this.goal.type !== 'defuse';
    const roll = (perSec) => this.rand() < perSec * dt;

    if (brick.forts && free() && roll(1)) {
      const pad = game.world.bases[a.team].pad;
      if (this.role !== 'attacker' && a.blockCount() > 3 && !this.target && hdist(a.pos, pad) < 20) {
        const gaps = game.world.fort[a.team].filter((s) => !game.world.solid(...s));
        this.setJob('build', nearest(gaps, a.pos, 6, 14), 7);
      } else if (this.role !== 'defender' && this.goal.type !== 'loot') {
        const base = game.world.fort[1 - a.team].filter((s) => s[1] === GC.GROUND + 1 && game.world.breakable(...s));
        const [s] = nearest(base, a.pos, 1, 8);
        if (s) this.setJob('dig', [[s[0], s[1] + 1, s[2]], s].filter((x) => game.world.solid(...x)), 9);
      }
    }

    if (brick.bunker && c.state === 'planted') {
      if (c.team === a.team) {
        // wall the cube in
        if (!this.job && this.idle() && a.blockCount() && roll(4)) {
          const px = Math.floor(c.pos.x), py = Math.floor(c.pos.y), pz = Math.floor(c.pos.z), ring = [];
          for (let dy = 0; dy <= 2; dy++)
            for (let dx = -1; dx <= 1; dx++)
              for (let dz = -1; dz <= 1; dz++) if (dy === 2 || dx || dz) ring.push([px + dx, py + dy, pz + dz]);
          this.setJob('build', ring.filter((s) => !game.world.solid(...s)).slice(0, 12), 10);
        }
      } else if (this.goal.type === 'defuse' && dist3(a.pos, c.pos) <= 4.5 && !game.canDefuse(a) && this.idle()) {
        // dig a sight line to the cube
        const eye = a.eye(), t = { x: c.pos.x, y: c.pos.y + 0.5, z: c.pos.z }, d = dist3(eye, t);
        const hit = game.world.raycast(eye.x, eye.y, eye.z, (t.x - eye.x) / d, (t.y - eye.y) / d, (t.z - eye.z) / d, d);
        if (hit && game.world.breakable(hit.x, hit.y, hit.z)) {
          clearInput(a.input);
          this.turnTo(Math.atan2(-(t.x - eye.x), -(t.z - eye.z)), Math.atan2(t.y - eye.y, hdist(eye, t)), dt, 12);
          a.weapon = 'pickaxe';
          a.input.mineCell = [hit.x, hit.y, hit.z];
          return true;
        }
      }
    }
    return this.runJob(dt);
  };

  /** Extras layered on top of the normal fight/travel decision. */
  P.brickAfter = function () {
    const game = this.game, brick = game.brick, a = this.a, t = this.target, inp = a.input;

    // Wall in on three sides while starting a plant.
    if (brick.stamp && inp.interact && !a.channel && game.cube.carrier === a && game.onPad(a)) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, a.team ? -1 : 1]]) brick.lay(a, brick.wallCells(a, dx, dz, 2.2));
    }

    // Break the cover a target is hiding behind.
    if (t && t.alive && this.lostFor >= 0.4 && this.lostFor <= 2.5) {
      const eye = a.eye(), c = t.center(), d = dist3(eye, c);
      const hit = game.world.raycast(eye.x, eye.y, eye.z, (c.x - eye.x) / d, (c.y - eye.y) / d, (c.z - eye.z) / d, d);
      if (hit && game.world.breakable(hit.x, hit.y, hit.z)) {
        const rocket = a.weapons().find((id) => WEAPONS[id].splash && a.ammo[id]);
        if (rocket && hit.dist > 5) {
          const dx = hit.x + 0.5 - eye.x, dy = hit.y + 0.5 - eye.y, dz = hit.z + 0.5 - eye.z;
          a.weapon = rocket;
          a.yaw = Math.atan2(-dx, -dz);
          a.pitch = Math.atan2(dy, Math.hypot(dx, dz));
          inp.attack = true;
        } else if (hit.dist < 5) {
          if (WEAPONS[a.weapon].kind !== 'melee') a.weapon = 'pickaxe';
          inp.mineCell = [hit.x, hit.y, hit.z];
        }
      }
    }

    // Spare bricks buy ammo when a gun is nearly dry.
    if (brick.economy && a.blockCount() >= GC.AMMO_PRICE &&
      a.weapons().some((id) => WEAPONS[id].ammo && a.ammo[id] <= WEAPONS[id].ammo * 0.25)) brick.trade(a);
  };

  /** Throw up a wall when shot from range. */
  P.brickHurt = function (attacker) {
    const game = this.game, brick = game.brick, a = this.a;
    if (a.hp <= 0 || game.cube.carrier === a || game.elapsed < (a.wallAt || 0) || a.blockCount() < 2) return;
    if (dist3(a.pos, attacker.pos) <= 6) return;
    a.wallAt = game.elapsed + 4;
    const dx = attacker.pos.x - a.pos.x, dz = attacker.pos.z - a.pos.z;
    brick.lay(a, brick.wallCells(a, dx, dz, 1.8, a.blockCount() >= 4 ? 3 : 1));
  };
})((globalThis.GC = globalThis.GC || {}));
