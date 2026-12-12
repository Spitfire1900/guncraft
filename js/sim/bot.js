// CPU players. They drive the same Actor.input / yaw / pitch the human does.
(function (GC) {
  'use strict';
  const { WEAPONS, DIFFICULTY, dist3, clamp } = GC;

  const ROLES = ['attacker', 'attacker', 'support', 'support', 'defender'];
  // Ranges at which each weapon is worth using.
  const RANGE = {
    pickaxe: [0, 4], sword: [0, 6], hammer: [0, 6], drill: [0, 6], bow: [3, 40], rifle: [2, 70],
    blunderbuss: [0, 13], rocket: [6, 40], rail: [2, 75],
  };

  const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

  class Bot {
    constructor(game, actor, slot) {
      this.game = game;
      this.a = actor;
      this.cfg = DIFFICULTY[actor.difficulty];
      this.role = ROLES[slot % ROLES.length];
      this.rand = GC.rng(game.opts.seed + actor.id * 977);
      this.thinkT = this.rand() * 0.3;
      this.reset();
    }

    reset() {
      this.goal = null;
      this.path = [];
      this.pathT = 0;
      this.pathGoal = null;
      this.target = null;
      this.seenFor = 0;
      this.lostFor = 0;
      this.errX = 0; this.errY = 0; this.errT = 0;
      this.strafeDir = 1; this.strafeT = 0;
      this.stuckT = 0;
      this.lastPos = null;
      this.giveUp = new Map();
      this.goalT = 0;
      this.job = null;
    }

    onHurt(attacker) {
      if (this.game.brick) this.brickHurt(attacker);
      // Being shot reveals the shooter, even from behind.
      if (!this.target || !this.target.alive) {
        this.target = attacker;
        this.seenFor = 0;
        this.lostFor = 0;
      }
    }

    update(dt) {
      const a = this.a;
      if (!a.alive) { if (this.goal || this.target) this.reset(); return; }
      const inp = a.input;
      inp.forward = inp.strafe = 0;
      inp.jump = inp.attack = inp.place = inp.interact = false;
      inp.sprint = true;
      inp.mineCell = null;

      this.thinkT -= dt;
      this.pathT -= dt;
      this.goalT += dt;
      if (this.thinkT <= 0) {
        this.thinkT = this.cfg.think * (0.8 + this.rand() * 0.4);
        this.perceive();
        this.decide();
      }
      if (this.target) {
        const visible = this.target.alive && this.canSee(this.target, true);
        if (visible) { this.seenFor += dt; this.lostFor = 0; } else { this.lostFor += dt; }
        if (!this.target.alive || this.lostFor > 2.5) { this.target = null; this.seenFor = 0; }
      }
      this.act(dt);
    }

    canSee(e, ignoreFov) {
      const a = this.a, eye = a.eye(), c = e.center();
      const d = dist3(eye, c);
      // A crouching enemy is hard to pick out: spotted at about half range, and kept in sight a little closer.
      const range = this.cfg.vision * (e.crouching ? (ignoreFov ? 0.8 : 0.55) : 1);
      if (d > range) return false;
      if (!ignoreFov && d > (e.crouching ? 3 : 6)) {
        const yaw = Math.atan2(-(c.x - eye.x), -(c.z - eye.z));
        if (Math.abs(angleDiff(yaw, a.yaw)) > this.cfg.fov / 2) return false;
      }
      // A target behind (or inside) a bank of powder smoke can't be made out.
      if (this.game.smokeBlocks(eye, c) && this.game.smokeBlocks(eye, e.eye())) return false;
      return this.game.world.lineOfSight(eye, c) || this.game.world.lineOfSight(eye, e.eye());
    }

    perceive() {
      const game = this.game, a = this.a;
      let best = null, bestScore = Infinity;
      for (const e of game.actors) {
        if (e.team === a.team || !e.alive || e.protectT > 0) continue;
        if (!this.canSee(e, e === this.target)) continue;
        let score = dist3(a.pos, e.pos);
        if (this.cfg.smartGear > 0.4 && game.cube.carrier === e) score -= 25;
        if (this.cfg.smartGear > 0.7) score -= (100 - e.hp) * 0.12;
        if (e === this.target) score -= 6;
        if (score < bestScore) { best = e; bestScore = score; }
      }
      if (best && best !== this.target) { this.target = best; this.seenFor = 0; this.lostFor = 0; }
    }

    // -------------------------------------------------------------- strategy

    bestPart(maxDist) {
      const game = this.game, a = this.a;
      const tier = a.tier();
      let best = null, bestScore = Infinity;
      for (const p of game.pickups) {
        if (!game.wants(a, p) || (this.giveUp.get(p.id) || 0) > game.elapsed) continue;
        let d = Math.hypot(p.pos.x - a.pos.x, p.pos.z - a.pos.z) + Math.abs(p.pos.y - a.pos.y) * 3;
        if (d > maxDist) continue;
        let score = d;
        if (p.type === 'part') {
          const w = WEAPONS[p.weapon];
          if (a.has(p.weapon)) score += 25;
          else if (this.rand() < this.cfg.smartGear) {
            // Prefer finishing what is already started.
            score -= a.partCount(p.weapon) * 14;
            if (w.parts.length <= tier) score += 15;
          }
        } else score += 20;
        score += this.rand() * (1 - this.cfg.smartGear) * 30;
        if (score < bestScore) { best = p; bestScore = score; }
      }
      return best;
    }

    decide() {
      const game = this.game, a = this.a, c = game.cube;
      const home = game.world.bases[a.team].pad;
      const enemyPad = game.targetPad(a.team);
      const spread = (pos, r) => {
        const angle = a.id * 2.4;
        return { x: pos.x + Math.cos(angle) * r, y: pos.y, z: pos.z + Math.sin(angle) * r };
      };
      let goal = null;

      if (c.carrier === a) goal = { type: 'plant', pos: enemyPad };
      else if (c.state === 'planted' && c.team !== a.team) goal = { type: 'defuse', pos: c.pos };
      else if (c.state === 'planted') goal = { type: 'guard', pos: spread(c.pos, 5) };

      const armed = a.tier() > 0;
      if (!goal) {
        // Everyone grabs a weapon first; defenders and support keep upgrading.
        const wantTier = this.role === 'attacker' ? 2 : this.role === 'support' ? 3 : 2;
        const urgent = c.carrier && c.carrier.team !== a.team;
        if ((!urgent || !armed) && a.tier() < wantTier) {
          const reach = !armed ? (urgent ? 22 : 60) : 32;
          const p = this.bestPart(reach);
          if (p) goal = { type: 'loot', pos: p.pos, pickup: p };
        }
        if (!goal && !urgent) {
          const p = this.bestPart(9); // grab anything handy
          if (p) goal = { type: 'loot', pos: p.pos, pickup: p };
        }
      }

      if (!goal) {
        const cubeLoose = c.state === 'home' || c.state === 'dropped';
        if (c.carrier && c.carrier.team === a.team) {
          goal = this.role === 'defender' ? { type: 'guard', pos: spread(home, 6) }
            : { type: 'escort', pos: spread(c.carrier.pos, 2.5) };
        } else if (c.carrier) {
          // Skilled defenders cut the carrier off at home.
          const cut = this.role === 'defender' && this.cfg.smartGear > 0.4 && dist3(c.carrier.pos, home) > 18;
          goal = cut ? { type: 'guard', pos: spread(home, 4) } : { type: 'hunt', pos: c.carrier.pos };
        } else if (cubeLoose && (this.role !== 'defender' || dist3(c.pos, home) < 40)) {
          goal = { type: 'cube', pos: c.pos };
        } else if (this.role === 'defender') {
          goal = { type: 'guard', pos: spread(home, 7) };
        } else {
          const p = this.bestPart(70);
          goal = p ? { type: 'loot', pos: p.pos, pickup: p } : { type: 'roam', pos: spread(c.pos, 8) };
        }
      }

      const same = this.goal && this.goal.type === goal.type &&
        (goal.pickup ? this.goal.pickup === goal.pickup : true);
      if (!same) { this.goalT = 0; this.pathT = 0; }
      // Abandon loot that can't be reached.
      if (same && goal.pickup && this.goalT > 22) {
        this.giveUp.set(goal.pickup.id, game.elapsed + 40);
        this.goalT = 0;
      }
      this.goal = goal;
    }

    // -------------------------------------------------------------- actions

    pickWeapon(d) {
      const a = this.a;
      let best = 'pickaxe', bestScore = -1;
      for (const id of a.weapons()) {
        const w = WEAPONS[id];
        if (w.kind === 'ranged' && !a.ammo[id]) continue;
        const [lo, hi] = RANGE[id];
        let score = w.parts.length * 2 + (d >= lo && d <= hi ? 20 : 0);
        if (id === 'blunderbuss' && d < 8) score += 5;
        if (id === 'rocket' && d < 6) score = 0;
        if (score > bestScore) { best = id; bestScore = score; }
      }
      return best;
    }

    turnTo(yaw, pitch, dt, speed) {
      const a = this.a;
      const max = (speed || this.cfg.turn) * dt;
      a.yaw += clamp(angleDiff(yaw, a.yaw), -max, max);
      a.pitch += clamp(pitch - a.pitch, -max, max);
    }

    /** Walk toward a world-space direction regardless of where we're looking. */
    steer(dx, dz) {
      const a = this.a;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) return;
      const sin = Math.sin(a.yaw), cos = Math.cos(a.yaw);
      a.input.forward = (-sin * dx - cos * dz) / len;
      a.input.strafe = (cos * dx - sin * dz) / len;
    }

    act(dt) {
      if (!this.goal) return;
      if (!this.game.brick) this.pursue(dt);
      else if (!this.brickBefore(dt)) {
        this.pursue(dt);
        this.brickAfter();
      }
    }

    /** The normal objective: plant, defuse, fight or travel. */
    pursue(dt) {
      const a = this.a, game = this.game, inp = a.input, goal = this.goal;

      // Plant / defuse.
      if (goal.type === 'plant' && game.onPad(a)) {
        const pad = game.targetPad(a.team);
        if (Math.hypot(a.pos.x - pad.x, a.pos.z - pad.z) < 2) { inp.interact = true; return; }
      }
      if (goal.type === 'defuse' && game.canDefuse(a)) {
        const threat = this.target && dist3(a.pos, this.target.pos) < 5;
        if (!threat || game.cube.fuse < 8) { inp.interact = true; return; }
      }

      const t = this.target;
      const d = t ? dist3(a.pos, t.pos) : Infinity;
      const busy = goal.type === 'plant' || goal.type === 'defuse';
      // Unarmed bots don't chase fights they can't win.
      let engage = t && this.lostFor < 0.4;
      if (engage) {
        const w = this.pickWeapon(d);
        if (WEAPONS[w].kind === 'melee') engage = d < (w === 'pickaxe' ? (busy || goal.type === 'loot' ? 3.5 : 7) : (busy ? 5 : 16));
        else engage = d <= RANGE[w][1] && (!busy || d < 22);
        if (engage) a.weapon = w;
      }

      if (engage) this.fight(dt, t, d, busy);
      else this.travel(dt, goal.pos, true);
    }

    fight(dt, t, d, busy) {
      const a = this.a, cfg = this.cfg, inp = a.input;
      const w = WEAPONS[a.weapon];

      this.errT -= dt;
      if (this.errT <= 0) {
        this.errT = 0.25 + this.rand() * 0.35;
        this.errX = (this.rand() - 0.5) * 2 * cfg.aimError;
        this.errY = (this.rand() - 0.5) * 2 * cfg.aimError;
      }

      const eye = a.eye();
      const head = this.rand() < cfg.headAim ? 1.55 : 1.0;
      let aim = { x: t.pos.x, y: t.pos.y + (w.splash ? 0.15 : head), z: t.pos.z };
      if (w.kind === 'ranged') {
        const time = dist3(eye, aim) / w.speed;
        aim.x += t.vel.x * time * cfg.lead;
        aim.z += t.vel.z * time * cfg.lead;
        // Gravity compensation; weaker bots under-estimate the drop.
        aim.y += 0.5 * w.gravity * time * time * (0.4 + 0.6 * cfg.lead);
      }
      const dx = aim.x - eye.x, dy = aim.y - eye.y, dz = aim.z - eye.z;
      const yaw = Math.atan2(-dx, -dz) + this.errX;
      const pitch = Math.atan2(dy, Math.hypot(dx, dz)) + this.errY;
      this.turnTo(yaw, pitch, dt);

      const off = Math.abs(angleDiff(yaw, a.yaw)) + Math.abs(pitch - a.pitch);
      const ready = this.seenFor >= cfg.reaction;

      if (w.kind === 'melee') {
        if (ready && d < w.range + 0.3 && off < 0.35) inp.attack = true;
        if (d > w.range - 1) {
          if (busy) this.travel(dt, this.goal.pos, false); // never get lured off the objective
          else if (d > 3.5 || Math.abs(t.pos.y - a.pos.y) > 1) this.travel(dt, t.pos, false);
          else this.steer(t.pos.x - a.pos.x, t.pos.z - a.pos.z);
        }
      } else {
        const safe = !w.splash || d > 4;
        if (ready && off < 0.12 && safe && this.game.world.lineOfSight(eye, t.center())) inp.attack = true;
        if (busy) this.travel(dt, this.goal.pos, false);
        else {
          const ideal = a.weapon === 'blunderbuss' ? 5 : 16;
          let mx = 0, mz = 0;
          const tx = (t.pos.x - a.pos.x) / d, tz = (t.pos.z - a.pos.z) / d;
          if (d > ideal + 6) { mx += tx; mz += tz; } else if (d < ideal - 5) { mx -= tx; mz -= tz; }
          this.strafeT -= dt;
          if (this.strafeT <= 0) { this.strafeT = 0.5 + this.rand(); this.strafeDir = this.rand() < 0.5 ? -1 : 1; }
          mx += -tz * this.strafeDir * cfg.strafe;
          mz += tx * this.strafeDir * cfg.strafe;
          if (!this.safeStep(mx, mz)) { this.strafeDir *= -1; return; }
          this.steer(mx, mz);
        }
      }
      if (a.onGround && this.rand() < cfg.jumpy * dt * 2) inp.jump = true;

      // Experts throw up cover when badly hurt.
      if (a.hp < 45 && a.blockCount() > 1 && d > 8 && this.rand() < cfg.cover * dt * 3) {
        const bx = Math.floor(a.pos.x + ((t.pos.x - a.pos.x) / d) * 1.4);
        const bz = Math.floor(a.pos.z + ((t.pos.z - a.pos.z) / d) * 1.4);
        const by = Math.floor(a.pos.y);
        this.game.placeBlock(a, bx, by, bz);
        a.placeCooldown = 0;
        this.game.placeBlock(a, bx, by + 1, bz);
      }
    }

    /** Don't strafe off ledges or into holes. */
    safeStep(mx, mz) {
      const len = Math.hypot(mx, mz);
      if (len < 0.05) return true;
      const a = this.a, w = this.game.world;
      const x = Math.floor(a.pos.x + (mx / len) * 0.9), z = Math.floor(a.pos.z + (mz / len) * 0.9);
      const y = Math.floor(a.pos.y + 0.1);
      return w.solid(x, y - 1, z) || w.solid(x, y - 2, z) || w.solid(x, y - 3, z);
    }

    travel(dt, dest, look) {
      const a = this.a, game = this.game, world = game.world, inp = a.input;
      const flat = Math.hypot(dest.x - a.pos.x, dest.z - a.pos.z);
      if (flat < 0.6 && Math.abs(dest.y - a.pos.y) < 1.5) {
        if (look) this.turnTo(a.yaw + dt, 0, dt, 1);
        return;
      }

      const moved = !this.pathGoal || Math.hypot(this.pathGoal.x - dest.x, this.pathGoal.z - dest.z) > 3;
      if (this.pathT <= 0 || moved || !this.path.length) {
        if (a.onGround || !this.path.length) {
          this.path = GC.findPath(world, a.pos, dest, a.blockCount() > 0);
          this.pathGoal = { ...dest };
          this.pathT = 1.4 + this.rand() * 0.8;
        }
      }

      // Drop waypoints we've reached.
      while (this.path.length) {
        const n = this.path[0];
        const reached = Math.hypot(n.x + 0.5 - a.pos.x, n.z + 0.5 - a.pos.z) < 0.35 && Math.abs(n.y - a.pos.y) < 0.7;
        const skipped = this.path.length > 1 && n.kind === 0 &&
          Math.hypot(this.path[1].x + 0.5 - a.pos.x, this.path[1].z + 0.5 - a.pos.z) < 0.6 && Math.abs(this.path[1].y - a.pos.y) < 0.5;
        if (reached || skipped) this.path.shift();
        else break;
      }

      const n = this.path[0];
      if (!n) { this.steer(dest.x - a.pos.x, dest.z - a.pos.z); return; }

      const cx = n.x + 0.5, cz = n.z + 0.5;
      const dx = cx - a.pos.x, dz = cz - a.pos.z;
      const hd = Math.hypot(dx, dz);
      const feet = Math.floor(a.pos.y + 0.1);
      const yaw = Math.atan2(-dx, -dz);
      if (look && hd > 0.2) this.turnTo(yaw, 0, dt, Math.max(8, this.cfg.turn));

      // Clear blocks in the way.
      const obstacles = [];
      if (n.y > feet) obstacles.push([Math.floor(a.pos.x), feet + 2, Math.floor(a.pos.z)]);
      obstacles.push([n.x, n.y + 1, n.z], [n.x, n.y, n.z]);
      if (n.y < feet) obstacles.push([n.x, n.y + 2, n.z]);
      for (const [ox, oy, oz] of obstacles) {
        if (!world.solid(ox, oy, oz)) continue;
        if (world.breakable(ox, oy, oz) && hd < 2.2) {
          if (WEAPONS[a.weapon].kind !== 'melee') a.weapon = 'pickaxe';
          inp.mineCell = [ox, oy, oz];
          if (look) this.turnTo(yaw, Math.atan2(oy + 0.5 - (a.pos.y + 1.62), Math.max(hd, 0.3)), dt, 10);
          // stay centred while digging
          this.steer(Math.floor(a.pos.x) + 0.5 - a.pos.x, Math.floor(a.pos.z) + 0.5 - a.pos.z);
          if (Math.hypot(Math.floor(a.pos.x) + 0.5 - a.pos.x, Math.floor(a.pos.z) + 0.5 - a.pos.z) < 0.2) inp.forward = inp.strafe = 0;
          return;
        }
        if (!world.breakable(ox, oy, oz)) { this.pathT = Math.min(this.pathT, 0.3); }
        break;
      }

      if (n.kind === GC.NAV.PILLAR && n.y > feet) {
        this.steer(dx, dz);
        if (hd < 0.15) inp.forward = inp.strafe = 0;
        if (a.onGround && hd < 0.3) inp.jump = true;
        if (a.pos.y >= n.y - 0.02) game.placeBlock(a, n.x, n.y - 1, n.z);
      } else {
        if (n.kind === GC.NAV.BRIDGE && !world.solid(n.x, n.y - 1, n.z)) {
          game.placeBlock(a, n.x, n.y - 1, n.z);
          if (!world.solid(n.x, n.y - 1, n.z) && hd < 0.9) return;
        }
        this.steer(dx, dz);
        if (n.y > feet && a.onGround && hd < 1.35) inp.jump = true;
      }

      // Unstick.
      this.stuckT += dt;
      if (this.stuckT > 1.2) {
        if (this.lastPos && dist3(this.lastPos, a.pos) < 0.5) {
          inp.jump = true;
          this.pathT = 0;
          this.path = [];
          a.vel.x += (this.rand() - 0.5) * 6;
          a.vel.z += (this.rand() - 0.5) * 6;
        }
        this.lastPos = { ...a.pos };
        this.stuckT = 0;
      }
    }
  }

  GC.Bot = Bot;
})((globalThis.GC = globalThis.GC || {}));
