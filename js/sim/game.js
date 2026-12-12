// Match state: actors, physics, combat, parts/inventory and the sabotage objective.
(function (GC) {
  'use strict';
  const { W, L, B, WEAPONS, RULES, clamp } = GC;

  const HALF = 0.3, HEIGHT = 1.8, EYE = 1.62, GRAVITY = 28, JUMP = 8.7;
  // Crouching: a lower eye, a smaller target, slow careful steps that never walk off a ledge.
  const CROUCH = { eye: 1.27, height: 1.45, head: 1.05, speed: 1.9 };
  const REACH = 5;
  GC.ACTOR = { HALF, HEIGHT, EYE, CROUCH };

  const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  GC.dist3 = dist3;

  GC.lookDir = (yaw, pitch) => ({
    x: -Math.sin(yaw) * Math.cos(pitch),
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * Math.cos(pitch),
  });

  function rayBox(o, d, min, max, maxT) {
    let t0 = 0, t1 = maxT;
    for (const k of ['x', 'y', 'z']) {
      if (Math.abs(d[k]) < 1e-9) {
        if (o[k] < min[k] || o[k] > max[k]) return null;
        continue;
      }
      let a = (min[k] - o[k]) / d[k], b = (max[k] - o[k]) / d[k];
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      if (t0 > t1) return null;
    }
    return t0;
  }

  class Actor {
    constructor(id, name, team, isPlayer, difficulty) {
      Object.assign(this, { id, name, team, isPlayer, difficulty });
      this.pos = { x: 0, y: 0, z: 0 };
      this.vel = { x: 0, y: 0, z: 0 };
      this.kills = 0; this.deaths = 0; this.plants = 0; this.defuses = 0;
      this.material = 'dirt';
      this.cheats = {}; // console toggles (god, fly, speed, ammo, dig); they survive respawns
      this.reset();
    }
    reset() {
      this.hp = 100;
      this.alive = true;
      this.yaw = this.team === 0 ? Math.PI : 0;
      this.pitch = 0;
      this.vel.x = this.vel.y = this.vel.z = 0;
      this.onGround = false;
      // Everyone always spawns with just a pickaxe.
      this.parts = new Set();
      this.ammo = {};
      this.blocks = { dirt: 0, stone: 0, planks: 0 };
      this.weapon = 'pickaxe';
      this.cooldown = 0;
      this.placeCooldown = 0;
      this.respawnT = 0;
      this.protectT = RULES.spawnProtect;
      this.sinceHurt = 99;
      this.mining = null;
      this.channel = null;
      this.lastDrop = null;
      this.crouching = false;
      this.input = { forward: 0, strafe: 0, jump: false, sprint: false, crouch: false, attack: false, dig: false, place: false, interact: false, mineCell: null };
    }
    eye() { return { x: this.pos.x, y: this.pos.y + (this.crouching ? CROUCH.eye : EYE), z: this.pos.z }; }
    /** Height of the body you can hit, and where the head starts. */
    tall() { return this.crouching ? CROUCH.height : HEIGHT; }
    headY() { return this.pos.y + (this.crouching ? CROUCH.head : 1.4); }
    center() { return { x: this.pos.x, y: this.pos.y + 0.9, z: this.pos.z }; }
    has(weapon) { return WEAPONS[weapon].parts.every((_, i) => this.parts.has(weapon + ':' + i)); }
    partCount(weapon) { return WEAPONS[weapon].parts.reduce((n, _, i) => n + (this.parts.has(weapon + ':' + i) ? 1 : 0), 0); }
    weapons() { return GC.WEAPON_ORDER.filter((w) => this.has(w)); }
    blockCount() { return this.blocks.dirt + this.blocks.stone + this.blocks.planks; }
    /** Parts required by the best assembled weapon. */
    tier() { return this.weapons().reduce((t, w) => Math.max(t, WEAPONS[w].parts.length), 0); }
  }

  class Game {
    constructor(opts = {}) {
      this.opts = Object.assign({
        seed: 1234, allyDiff: 'medium', enemyDiff: 'medium', scoreLimit: RULES.scoreLimit,
        duration: RULES.duration, humanPlayer: true, mode: 'classic',
      }, opts);
      this.rand = GC.rng(this.opts.seed * 7 + 3);
      // brick.js is optional: without it every match is classic.
      const mode = GC.MODES && GC.MODES[this.opts.mode];
      const features = mode ? mode.features : [];
      this.brick = features.length ? new GC.Brick(this, features) : null;
      this.world = new GC.World(this.opts.seed, this.brick || {});
      this.events = [];
      this.actors = [];
      this.brains = [];
      this.projectiles = [];
      this.smokes = []; // powder smoke banks: nobody sees through them
      this.pickups = [];
      this.nextId = 1;
      this.time = this.opts.duration;
      this.elapsed = 0;
      this.overtime = false;
      this.over = false;
      this.winner = null;
      this.score = [0, 0];
      this.cube = { state: 'home', pos: { ...this.world.cubeHome }, carrier: null, team: null, fuse: 0, timer: 0 };
      this.spawners = this.world.spawnerSpots.map((s) => ({ ...s, pickup: null, wait: 0, index: 0 }));
      this.partEpoch = -1;
      this.partBase = {};
      this.partSlot = this.assignPartSlots();
      this.rotateParts();

      const levels = Object.keys(GC.DIFFICULTY);
      const pick = (d) => (d === 'mixed' ? levels[Math.floor(this.rand() * levels.length)] : d);
      for (let team = 0; team < 2; team++) {
        let bot = 0;
        for (let i = 0; i < 5; i++) {
          const isPlayer = team === 0 && i === 0 && this.opts.humanPlayer;
          const diff = isPlayer ? null : pick(team === 0 ? this.opts.allyDiff : this.opts.enemyDiff);
          const name = isPlayer ? 'You' : (GC.BOT_NAMES[team][bot++] || 'Rook');
          const a = new Actor(this.nextId++, name, team, isPlayer, diff);
          this.actors.push(a);
          this.spawn(a, i);
          if (!isPlayer) this.brains.push(new GC.Bot(this, a, i));
        }
      }
      this.player = this.opts.humanPlayer ? this.actors[0] : null;
    }

    emit(type, data = {}) {
      this.events.push({ type, ...data });
      if (this.events.length > 400) this.events.shift();
    }
    say(text, team = null) { this.emit('message', { text, team }); }

    spawn(a, slot) {
      const spawns = this.world.bases[a.team].spawns;
      const s = spawns[slot !== undefined ? slot % spawns.length : Math.floor(this.rand() * spawns.length)];
      a.reset();
      Object.assign(a.pos, s);
      if (this.brick) this.brick.spawned(a);
      this.emit('spawn', { actor: a });
    }

    // ---------------------------------------------------------------- parts

    /**
     * Every spawner always offers parts of its own weapon, and keeps offering the same part until
     * the next rotation (RULES.partRotate seconds), so camping one spot never completes a weapon.
     * At each rotation every spawner switches to a different part. A weapon's spawners show
     * different parts from each other, and a mirrored pair shows the same part to both teams.
     */
    /**
     * Where a weapon has more spawner units than parts, some units must show the same part.
     * Pick which ones so those twins sit as far apart as possible: per weapon, unit -> slot.
     */
    assignPartSlots() {
      const slots = {};
      for (const weapon of GC.WEAPON_ORDER) {
        const n = WEAPONS[weapon].parts.length;
        const spots = this.spawners.filter((s) => s.weapon === weapon);
        const units = [...new Set(spots.map((s) => s.unit))];
        slots[weapon] = {};
        if (!n || !units.length) continue;
        let best = units.map((_, i) => i % n), bestScore = -1;
        if (units.length > n && n ** units.length <= 1 << 16) {
          const at = units.map((u) => spots.filter((s) => s.unit === u));
          const gap = (i, j) => Math.min(...at[i].flatMap((a) => at[j].map((b) => Math.hypot(a.x - b.x, a.z - b.z))));
          const pick = new Array(units.length).fill(0);
          for (let k = 0; k < n ** units.length; k++) {
            for (let i = 0, r = k; i < units.length; i++, r = Math.floor(r / n)) pick[i] = r % n;
            const counts = new Array(n).fill(0);
            pick.forEach((p) => counts[p]++);
            if (Math.max(...counts) - Math.min(...counts) > 1) continue; // every part out, evenly
            let score = Infinity;
            for (let i = 0; i < units.length; i++)
              for (let j = i + 1; j < units.length; j++) if (pick[i] === pick[j]) score = Math.min(score, gap(i, j));
            if (score > bestScore) { bestScore = score; best = [...pick]; }
          }
        }
        units.forEach((u, i) => { slots[weapon][u] = best[i]; });
      }
      return slots;
    }

    rotateParts() {
      this.partEpoch = Math.floor(this.elapsed / RULES.partRotate);
      for (const weapon of GC.WEAPON_ORDER) {
        const n = WEAPONS[weapon].parts.length;
        if (!n) continue;
        const prev = this.partBase[weapon];
        this.partBase[weapon] = prev === undefined ? Math.floor(this.rand() * n) : (prev + 1 + Math.floor(this.rand() * (n - 1))) % n;
      }
      for (const s of this.spawners) {
        const index = (this.partBase[s.weapon] + this.partSlot[s.weapon][s.unit]) % s.tier;
        if (index === s.index && s.pickup) continue;
        s.index = index;
        if (s.pickup) { // swap the part waiting there for the new one
          this.pickups.splice(this.pickups.indexOf(s.pickup), 1);
          s.pickup = null;
          this.fillSpawner(s);
        } else if (this.partEpoch === 0) this.fillSpawner(s);
      }
    }

    fillSpawner(s) {
      s.pickup = this.addPickup({ type: 'part', weapon: s.weapon, index: s.index, pos: { x: s.x, y: s.y, z: s.z }, spawner: s });
    }

    addPickup(p) {
      p.id = this.nextId++;
      p.ttl = p.spawner ? Infinity : RULES.dropTtl;
      p.vy = p.spawner ? 0 : 4;
      p.delay = p.spawner ? 0 : 0.8;
      this.pickups.push(p);
      return p;
    }

    /** Nearest living actor within a horizontal radius that passes the filter. */
    closest(pos, radius, ok) {
      let best = null, bestD = radius;
      for (const a of this.actors) {
        const d = Math.hypot(a.pos.x - pos.x, a.pos.z - pos.z);
        if (a.alive && d <= bestD && ok(a)) { best = a; bestD = d; }
      }
      return best;
    }

    wants(a, p) {
      if (p.type === 'blocks') return GC.MATERIALS.some((m) => p.blocks[m] > 0 && a.blocks[m] < GC.MAX_STACK);
      if (!a.parts.has(p.weapon + ':' + p.index)) return true;
      const w = WEAPONS[p.weapon];
      return w.ammo !== undefined && a.has(p.weapon) && a.ammo[p.weapon] < w.ammo;
    }

    collect(a, p) {
      if (p.type === 'blocks') {
        for (const m of GC.MATERIALS) a.blocks[m] = Math.min(GC.MAX_STACK, a.blocks[m] + (p.blocks[m] || 0));
        this.emit('pickup', { actor: a, item: p });
        return;
      }
      const w = WEAPONS[p.weapon];
      const key = p.weapon + ':' + p.index;
      if (!a.parts.has(key)) {
        a.parts.add(key);
        this.emit('pickup', { actor: a, item: p });
        if (a.has(p.weapon)) {
          if (w.ammo !== undefined) a.ammo[p.weapon] = w.ammo;
          this.emit('assemble', { actor: a, weapon: p.weapon });
          if (a.weapon === 'pickaxe' && a.isPlayer) a.weapon = p.weapon;
        }
      } else {
        a.ammo[p.weapon] = Math.min(w.ammo, a.ammo[p.weapon] + Math.ceil(w.ammo / 2));
        this.emit('pickup', { actor: a, item: p, ammo: true });
      }
    }

    updatePickups(dt) {
      if (Math.floor(this.elapsed / RULES.partRotate) !== this.partEpoch) this.rotateParts();
      for (const s of this.spawners) {
        if (!s.pickup && (s.wait -= dt) <= 0) this.fillSpawner(s);
      }
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const p = this.pickups[i];
        p.ttl -= dt;
        p.delay -= dt;
        // Fall until resting on something.
        const x = Math.floor(p.pos.x), z = Math.floor(p.pos.z);
        if (p.vy > 0 || !this.world.solid(x, Math.floor(p.pos.y - 0.05), z)) {
          p.vy = Math.max(-18, p.vy - GRAVITY * 0.6 * dt);
          const ny = p.pos.y + p.vy * dt;
          if (this.world.solid(x, Math.floor(ny), z)) {
            if (p.vy < 0) p.pos.y = Math.floor(ny) + 1;
            p.vy = 0;
          } else p.pos.y = ny;
        }
        let taken = false;
        if (p.delay <= 0) {
          const a = this.closest(p.pos, 1.15, (c) =>
            p.pos.y >= c.pos.y - 1 && p.pos.y <= c.pos.y + 1.9 && this.wants(c, p));
          if (a) { this.collect(a, p); taken = true; }
        }
        if (taken || p.ttl <= 0) {
          this.pickups.splice(i, 1);
          if (p.spawner) { p.spawner.pickup = null; p.spawner.wait = RULES.partRespawn; }
        }
      }
    }

    /**
     * Up to RULES.deathDrops parts hit the ground and the rest is destroyed. Drops come in pairs
     * from one weapon, highest tier first, at most two parts per tier: a random 4-part weapon
     * gives two parts, then a 3-part weapon two, then a 2-part weapon. Only when the lower tiers
     * run out does a tier give more than two. Block stacks, biggest first, fill any slots left.
     */
    dropInventory(a) {
      const shuffle = (list) => {
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(this.rand() * (i + 1));
          [list[i], list[j]] = [list[j], list[i]];
        }
        return list;
      };
      const tiers = { 2: [], 3: [], 4: [] }; // per tier: { weapon, left: [part indices, shuffled] }
      for (const key of a.parts) {
        const [weapon, index] = key.split(':');
        const list = tiers[WEAPONS[weapon].parts.length];
        let group = list.find((g) => g.weapon === weapon);
        if (!group) list.push((group = { weapon, left: [] }));
        group.left.push(+index);
      }
      for (const list of Object.values(tiers)) for (const g of list) shuffle(g.left);

      const items = [];
      const take = (tier, max) => {
        for (let n = 0; n < max && items.length < RULES.deathDrops;) {
          const groups = tiers[tier].filter((g) => g.left.length);
          if (!groups.length) return;
          const want = Math.min(2, max - n, RULES.deathDrops - items.length);
          const pairs = groups.filter((g) => g.left.length >= want);
          const pool = pairs.length ? pairs : groups;
          const g = pool[Math.floor(this.rand() * pool.length)];
          for (let k = Math.min(want, g.left.length); k > 0; k--, n++) items.push({ weapon: g.weapon, index: g.left.pop() });
        }
      };
      for (const tier of [4, 3, 2]) take(tier, 2);
      for (const tier of [4, 3, 2]) take(tier, Infinity); // too few parts elsewhere: more of one tier
      const stacks = GC.MATERIALS.filter((m) => a.blocks[m]).map((m) => ({ material: m, count: a.blocks[m] }))
        .sort((p, q) => q.count - p.count);
      const total = a.parts.size + stacks.length;
      items.push(...stacks.slice(0, Math.max(0, RULES.deathDrops - items.length)));

      const scatter = () => {
        const x = a.pos.x + (this.rand() - 0.5) * 2, z = a.pos.z + (this.rand() - 0.5) * 2;
        const y = a.pos.y + 0.5;
        return this.world.solid(Math.floor(x), Math.floor(y), Math.floor(z)) ? { x: a.pos.x, y, z: a.pos.z } : { x, y, z };
      };
      const dropped = items;
      for (const it of dropped) {
        if (it.weapon) this.addPickup({ type: 'part', weapon: it.weapon, index: it.index, pos: scatter() });
        else this.addPickup({ type: 'blocks', blocks: { dirt: 0, stone: 0, planks: 0, [it.material]: it.count }, pos: scatter() });
      }
      return { dropped, destroyed: total - dropped.length };
    }

    // ---------------------------------------------------------------- combat

    damage(victim, amount, attacker, cause) {
      if (!victim.alive || this.over || victim.protectT > 0 || victim.cheats.god) return false;
      if (attacker && attacker !== victim && attacker.team === victim.team) return false;
      // The Golden Cube shields whoever carries it.
      if (this.cube.carrier === victim && cause !== 'cube') amount *= RULES.carrierArmor;
      victim.hp -= amount;
      victim.sinceHurt = 0;
      this.emit('hurt', { victim, attacker, amount, cause });
      if (attacker && attacker !== victim) {
        const brain = this.brains.find((b) => b.a === victim);
        if (brain) brain.onHurt(attacker);
      }
      if (victim.hp <= 0) this.kill(victim, attacker, cause);
      return true;
    }

    kill(victim, attacker, cause) {
      victim.alive = false;
      victim.hp = 0;
      victim.deaths++;
      const underSiege = this.cube.state === 'planted' && this.cube.team !== victim.team;
      victim.respawnT = underSiege ? RULES.plantedRespawn : RULES.respawn;
      victim.mining = victim.channel = null;
      if (attacker && attacker !== victim) attacker.kills++;
      if (this.cube.carrier === victim) this.dropCube();
      if (this.brick) this.brick.died(victim);
      victim.lastDrop = this.dropInventory(victim);
      this.emit('death', { victim, attacker, cause });
    }

    /** Nearest enemy actor hit by a ray. */
    rayActors(origin, dir, maxDist, shooter, skip) {
      let best = null;
      for (const a of this.actors) {
        if (a === shooter || !a.alive || a.team === shooter.team || (skip && skip.has(a))) continue;
        const t = rayBox(origin, dir,
          { x: a.pos.x - HALF - 0.08, y: a.pos.y, z: a.pos.z - HALF - 0.08 },
          { x: a.pos.x + HALF + 0.08, y: a.pos.y + a.tall() + 0.05, z: a.pos.z + HALF + 0.08 }, maxDist);
        if (t !== null && (!best || t < best.dist)) best = { actor: a, dist: t };
      }
      return best;
    }

    fire(a, w, id) {
      if (!a.cheats.ammo) a.ammo[id]--;
      const eye = a.eye();
      const f = GC.lookDir(a.yaw, a.pitch);
      for (let i = 0; i < w.count; i++) {
        const r = () => (this.rand() - 0.5) * 2 * w.spread;
        const d = { x: f.x + r(), y: f.y + r(), z: f.z + r() };
        const n = Math.hypot(d.x, d.y, d.z);
        this.projectiles.push({
          id: this.nextId++, type: id, owner: a, life: w.life,
          pos: { x: eye.x, y: eye.y - 0.08, z: eye.z },
          vel: { x: (d.x / n) * w.speed, y: (d.y / n) * w.speed, z: (d.z / n) * w.speed },
        });
      }
      this.emit('shoot', { actor: a, weapon: id });
      const sm = GC.SMOKE[id];
      if (sm) {
        // The cloud rolls out from the muzzle, obscuring the shooter's own view as much as anyone's.
        this.addSmoke({ x: eye.x + f.x * sm[0] * 0.8, y: eye.y + f.y * sm[0] * 0.8, z: eye.z + f.z * sm[0] * 0.8 }, sm[0], sm[1]);
        if (id === 'rocket') this.addSmoke({ x: eye.x - f.x * 2, y: eye.y - f.y * 2, z: eye.z - f.z * 2 }, sm[0] * 0.9, sm[1]); // back-blast
      }
    }

    updateProjectiles(dt) {
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const p = this.projectiles[i];
        const w = WEAPONS[p.type];
        p.life -= dt;
        p.vel.y -= w.gravity * dt;
        const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        const d = { x: p.vel.x / speed, y: p.vel.y / speed, z: p.vel.z / speed };
        const step = speed * dt;
        if (w.pierce) { if (this.pierce(p, w, d, step)) this.projectiles.splice(i, 1); continue; }
        const wall = this.world.raycast(p.pos.x, p.pos.y, p.pos.z, d.x, d.y, d.z, step);
        const hit = this.rayActors(p.pos, d, wall ? wall.dist : step, p.owner);
        const t = hit ? hit.dist : wall ? wall.dist : step;
        const start = { ...p.pos };
        p.pos.x += d.x * t; p.pos.y += d.y * t; p.pos.z += d.z * t;
        if (p.type === 'rail') this.emit('trail', { from: start, to: { ...p.pos }, id: p.id });
        if (hit || wall || p.life <= 0) {
          if (w.splash) {
            const at = { x: p.pos.x - d.x * 0.2, y: p.pos.y - d.y * 0.2, z: p.pos.z - d.z * 0.2 };
            this.explode(at, w.splash, w.blast, w.dmg, p.owner, p.type);
          } else if (hit) {
            const head = p.pos.y > hit.actor.headY();
            this.damage(hit.actor, w.dmg * (head ? w.head : 1), p.owner, p.type);
          } else if (wall) {
            this.emit('impact', { pos: { ...p.pos }, block: wall.id, weapon: p.type, by: p.owner.id });
            // Every shot that lands on a block knocks it out.
            if (this.world.breakable(wall.x, wall.y, wall.z) && !(this.brick && this.brick.shotProof(wall.x, wall.y, wall.z))) {
              this.breakBlock(p.owner, wall.x, wall.y, wall.z);
            }
          }
          this.projectiles.splice(i, 1);
        }
      }
    }

    /**
     * Thunder rail: the bolt runs through every enemy in its path and bores through up to `pierce` blocks,
     * breaking each and losing an equal share of its power; the last block it breaks stops it.
     * A headshot always kills. Returns true once the bolt is spent.
     */
    pierce(p, w, d, step) {
      p.hits = p.hits || new Set();
      p.bored = p.bored || 0;
      const start = { ...p.pos };
      let left = step, spent = p.life <= 0;
      while (left > 1e-6 && !spent) {
        const wall = this.world.raycast(p.pos.x, p.pos.y, p.pos.z, d.x, d.y, d.z, left);
        const hit = this.rayActors(p.pos, d, wall ? wall.dist : left, p.owner, p.hits);
        const t = hit ? hit.dist : wall ? wall.dist : left;
        p.pos.x += d.x * t; p.pos.y += d.y * t; p.pos.z += d.z * t;
        left -= t;
        if (hit) {
          p.hits.add(hit.actor);
          const head = p.pos.y > hit.actor.headY();
          const power = 1 - p.bored / w.pierce;
          this.damage(hit.actor, head ? 1e6 : w.dmg * power, p.owner, p.type);
        } else if (wall) {
          this.emit('impact', { pos: { ...p.pos }, block: wall.id, weapon: p.type, by: p.owner.id });
          if (!this.world.breakable(wall.x, wall.y, wall.z) || (this.brick && this.brick.shotProof(wall.x, wall.y, wall.z))) spent = true;
          else {
            this.breakBlock(p.owner, wall.x, wall.y, wall.z);
            if (++p.bored >= w.pierce) spent = true;
          }
        }
      }
      this.emit('trail', { from: start, to: { ...p.pos }, id: p.id });
      return spent;
    }

    addSmoke(at, radius, life) {
      this.smokes.push({ at: { ...at }, radius, life, born: this.elapsed });
      if (this.smokes.length > 60) this.smokes.shift();
    }

    /** Where a smoke bank is now: it drifts on the wind, rises a little and swells as it spreads. */
    smokeNow(s) {
      const age = this.elapsed - s.born;
      return { x: s.at.x + GC.WIND.x * age, y: s.at.y + 0.15 * age, z: s.at.z + GC.WIND.z * age,
        r: s.radius * (0.7 + 0.3 * Math.min(1, age / 1.5)) };
    }

    /** True if the dense core of a smoke bank (its inner three quarters) lies on the line between two points. */
    smokeBlocks(a, b) {
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, len2 = dx * dx + dy * dy + dz * dz || 1e-9;
      for (const s of this.smokes) {
        if (this.elapsed - s.born > s.life) continue;
        const c = this.smokeNow(s);
        const t = clamp(((c.x - a.x) * dx + (c.y - a.y) * dy + (c.z - a.z) * dz) / len2, 0, 1);
        if (Math.hypot(a.x + dx * t - c.x, a.y + dy * t - c.y, a.z + dz * t - c.z) < c.r * 0.75) return true;
      }
      return false;
    }

    explode(at, splash, blast, dmg, owner, cause) {
      this.emit('explosion', { pos: at, radius: splash });
      this.addSmoke({ x: at.x, y: at.y + 1, z: at.z }, GC.SMOKE.explosion[0], GC.SMOKE.explosion[1]);
      for (const a of this.actors) {
        if (!a.alive) continue;
        const c = a.center();
        const d = dist3(at, c);
        if (d > splash) continue;
        // Walls soak most of a blast.
        const cover = this.world.lineOfSight(at, c) || this.world.lineOfSight(at, a.eye()) ? 1 : 0.3;
        const amount = dmg * clamp(1.15 - d / splash, 0, 1) * cover * (owner && a === owner ? 0.4 : 1);
        if (amount > 1) {
          const k = 7 / Math.max(d, 1);
          if (this.damage(a, amount, owner, cause) && a.alive) {
            a.vel.x += (c.x - at.x) * k; a.vel.z += (c.z - at.z) * k; a.vel.y += 4;
          }
        }
      }
      const r = Math.ceil(blast);
      let destroyed = 0;
      for (let x = Math.floor(at.x) - r; x <= Math.floor(at.x) + r; x++)
        for (let y = Math.floor(at.y) - r; y <= Math.floor(at.y) + r; y++)
          for (let z = Math.floor(at.z) - r; z <= Math.floor(at.z) + r; z++) {
            if (!this.world.breakable(x, y, z)) continue;
            if (Math.hypot(x + 0.5 - at.x, y + 0.5 - at.y, z + 0.5 - at.z) > blast) continue;
            if (this.brick && this.brick.survivesBlast(x, y, z)) continue;
            this.world.set(x, y, z, B.AIR);
            destroyed++;
          }
      if (this.brick) this.brick.blasted(owner, destroyed);
    }

    // ---------------------------------------------------------------- actions

    breakBlock(a, x, y, z) {
      const info = GC.BLOCKS[this.world.get(x, y, z)];
      const id = this.world.get(x, y, z);
      this.world.set(x, y, z, B.AIR);
      if (info.drop) a.blocks[info.drop] = Math.min(GC.MAX_STACK, a.blocks[info.drop] + 1);
      if (this.brick) this.brick.broke(a, x, y, z, id);
      this.emit('break', { x, y, z, block: id, actor: a });
    }

    /** Every breakable block whose centre lies within a radius of a point. */
    smashCells(at, radius) {
      const r = Math.ceil(radius), cells = [];
      for (let x = Math.floor(at.x) - r; x <= Math.floor(at.x) + r; x++)
        for (let y = Math.floor(at.y) - r; y <= Math.floor(at.y) + r; y++)
          for (let z = Math.floor(at.z) - r; z <= Math.floor(at.z) + r; z++) {
            if (this.world.breakable(x, y, z) && Math.hypot(x + 0.5 - at.x, y + 0.5 - at.y, z + 0.5 - at.z) <= radius) cells.push([x, y, z]);
          }
      return cells;
    }

    /** Destroy every breakable block within a radius. */
    smash(a, at, radius) {
      const cells = this.smashCells(at, radius);
      for (const [x, y, z] of cells) this.breakBlock(a, x, y, z);
      this.emit('smash', { pos: at, by: a.id, cells });
    }

    /**
     * What a war hammer swing would hit right now, by the same rules the swing uses:
     * { victim, at } for an enemy in reach, { at, cells } for a chunk of blocks, or null.
     */
    hammerAim(a) {
      const w = WEAPONS[a.weapon];
      if (!w || !w.smash) return null;
      const eye = a.eye(), dir = GC.lookDir(a.yaw, a.pitch);
      const wall = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, REACH);
      const hit = this.rayActors(eye, dir, Math.min(w.range, wall ? wall.dist : w.range), a);
      if (hit) return { victim: hit.actor, at: hit.actor.center() };
      const cell = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, w.range + 0.5);
      if (!cell || GC.BLOCKS[cell.id].hardness === Infinity) return null;
      const at = { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 };
      return { at, cells: this.smashCells(at, w.smash) };
    }

    canPlace(x, y, z) {
      if (!this.world.inside(x, y, z) || y > GC.H - 5 || this.world.solid(x, y, z)) return false;
      if (this.world.isProtected(x, y, z)) return false;
      return !this.actors.some((a) => a.alive &&
        a.pos.x + HALF > x && a.pos.x - HALF < x + 1 &&
        a.pos.y + HEIGHT > y && a.pos.y < y + 1 &&
        a.pos.z + HALF > z && a.pos.z - HALF < z + 1);
    }

    placeBlock(a, x, y, z) {
      if (a.placeCooldown > 0) return false;
      let m = a.material;
      if (!a.blocks[m]) m = GC.MATERIALS.find((k) => a.blocks[k] > 0);
      if (!m || !this.canPlace(x, y, z)) return false;
      if (dist3(a.eye(), { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH + 0.5) return false;
      a.blocks[m]--;
      a.placeCooldown = 0.2;
      this.world.set(x, y, z, this.brick ? this.brick.blockFor(m) : GC.MATERIAL_BLOCK[m]);
      if (this.brick) this.brick.placed(a, x, y, z);
      this.emit('place', { x, y, z, actor: a });
      return true;
    }

    updateActions(a, dt) {
      const inp = a.input;
      a.cooldown -= dt;
      a.placeCooldown -= dt;
      if (!a.has(a.weapon)) a.weapon = 'pickaxe';
      const w = WEAPONS[a.weapon];
      let mineTarget = null;

      if (inp.mineCell) {
        const [x, y, z] = inp.mineCell;
        if (this.world.breakable(x, y, z) && dist3(a.eye(), { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) <= REACH + 0.5) {
          mineTarget = { x, y, z };
        }
      }

      if (inp.attack) {
        a.protectT = 0;
        if (w.kind === 'ranged') {
          if (a.cooldown <= 0 && a.ammo[a.weapon] > 0) {
            const mult = a.difficulty ? GC.DIFFICULTY[a.difficulty].fireDelay : 1;
            a.cooldown = w.cooldown * mult;
            this.fire(a, w, a.weapon);
          } else if (a.cooldown <= 0) {
            a.cooldown = 0.5;
            this.emit('empty', { actor: a });
          }
        } else {
          const eye = a.eye(), dir = GC.lookDir(a.yaw, a.pitch);
          const wall = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, REACH);
          const hit = this.rayActors(eye, dir, Math.min(w.range, wall ? wall.dist : w.range), a);
          if (hit) {
            if (a.cooldown <= 0) {
              const mult = a.difficulty ? GC.DIFFICULTY[a.difficulty].fireDelay : 1;
              a.cooldown = w.cooldown * mult;
              this.emit('swing', { actor: a, weapon: a.weapon, at: hit.actor.center(), victim: hit.actor });
              if (this.damage(hit.actor, w.dmg, a, a.weapon) && hit.actor.alive) {
                hit.actor.vel.x += dir.x * 6; hit.actor.vel.z += dir.z * 6; hit.actor.vel.y += 3;
              }
            }
          } else if (!inp.mineCell) {
            if (!w.smash && wall && GC.BLOCKS[wall.id].hardness < Infinity) mineTarget = { x: wall.x, y: wall.y, z: wall.z };
            else if (a.cooldown <= 0 && !(w.smash && wall && GC.BLOCKS[wall.id].hardness < Infinity)) {
              a.cooldown = w.cooldown;
              this.emit('swing', { actor: a, weapon: a.weapon });
            }
          }
        }
      }

      // Right click digs whatever is in hand: melee tools at their own pace, anything ranged like a pickaxe.
      if (inp.dig && !inp.attack && !mineTarget) {
        const eye = a.eye(), dir = GC.lookDir(a.yaw, a.pitch);
        const wall = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, REACH);
        if (wall && this.world.breakable(wall.x, wall.y, wall.z)) mineTarget = { x: wall.x, y: wall.y, z: wall.z };
      }

      // The hammer doesn't chip away: each swing shatters a whole chunk.
      if (w.smash && (inp.attack || inp.dig) && a.cooldown <= 0) {
        const eye = a.eye(), dir = GC.lookDir(a.yaw, a.pitch);
        const wall = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, w.range + 0.5);
        const cell = mineTarget || (wall && GC.BLOCKS[wall.id].hardness < Infinity ? wall : null);
        if (cell) {
          a.cooldown = w.cooldown;
          const at = { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 };
          this.emit('swing', { actor: a, weapon: a.weapon, at, radius: w.smash });
          this.smash(a, at, w.smash);
        }
      }
      if (w.smash) mineTarget = null;

      if (mineTarget) {
        const m = a.mining;
        if (!m || m.x !== mineTarget.x || m.y !== mineTarget.y || m.z !== mineTarget.z) {
          a.mining = { ...mineTarget, progress: 0, tick: 0 };
        }
        const cur = a.mining;
        const speed = a.difficulty ? GC.DIFFICULTY[a.difficulty].digSpeed : 1;
        cur.progress += (dt * speed * (w.digRate || 1)) / GC.BLOCKS[this.world.get(cur.x, cur.y, cur.z)].hardness;
        if (a.cheats.dig) cur.progress = 1;
        if ((cur.tick -= dt) <= 0) { cur.tick = 0.25; this.emit('dig', { actor: a, x: cur.x, y: cur.y, z: cur.z }); }
        if (cur.progress >= 1) {
          this.breakBlock(a, cur.x, cur.y, cur.z);
          a.mining = null;
        }
      } else a.mining = null;

      if (inp.place && a.placeCooldown <= 0) {
        const eye = a.eye(), dir = GC.lookDir(a.yaw, a.pitch);
        const hit = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, REACH);
        if (hit && (hit.nx || hit.ny || hit.nz)) this.placeBlock(a, hit.x + hit.nx, hit.y + hit.ny, hit.z + hit.nz);
      }
    }

    // ---------------------------------------------------------------- physics

    /** Console noclip: fly where you look, straight through blocks. Jump rises, crouch sinks. */
    fly(a, dt) {
      const inp = a.input, d = GC.lookDir(a.yaw, a.pitch);
      const speed = (inp.sprint ? 26 : 11) * (a.cheats.speed || 1) * dt;
      const sin = Math.sin(a.yaw), cos = Math.cos(a.yaw);
      a.pos.x += (d.x * inp.forward + cos * inp.strafe) * speed;
      a.pos.y += (d.y * inp.forward + (inp.jump ? 1 : 0) - (inp.crouch ? 1 : 0)) * speed;
      a.pos.z += (d.z * inp.forward - sin * inp.strafe) * speed;
      a.pos.x = clamp(a.pos.x, 0.5, GC.W - 0.5);
      a.pos.y = clamp(a.pos.y, 1, GC.H - 2);
      a.pos.z = clamp(a.pos.z, 0.5, GC.L - 0.5);
      a.vel.x = a.vel.y = a.vel.z = 0;
      a.onGround = false;
      a.crouching = false;
    }

    collides(x, y, z) {
      const x0 = Math.floor(x - HALF), x1 = Math.floor(x + HALF - 1e-6);
      const y0 = Math.floor(y), y1 = Math.floor(y + HEIGHT - 1e-6);
      const z0 = Math.floor(z - HALF), z1 = Math.floor(z + HALF - 1e-6);
      for (let i = x0; i <= x1; i++)
        for (let j = y0; j <= y1; j++)
          for (let k = z0; k <= z1; k++) if (this.world.solid(i, j, k)) return true;
      return false;
    }

    move(a, dt) {
      const inp = a.input;
      if (a.cheats.fly) return this.fly(a, dt);
      const carrying = this.cube.carrier === a;
      a.crouching = !!inp.crouch;
      let speed = inp.sprint && !carrying && inp.forward > 0 ? 6.6 : 4.8;
      if (carrying) speed = inp.sprint && inp.forward > 0 ? 5.6 : 4.8;
      if (a.crouching) speed = CROUCH.speed;
      if (a.channel) speed = 0;
      speed *= a.cheats.speed || 1;
      const len = Math.max(1, Math.hypot(inp.forward, inp.strafe));
      const f = inp.forward / len, s = inp.strafe / len;
      const sin = Math.sin(a.yaw), cos = Math.cos(a.yaw);
      const tx = (-sin * f + cos * s) * speed;
      const tz = (-cos * f - sin * s) * speed;
      const k = Math.min(1, dt * (a.onGround ? 14 : 5));
      a.vel.x += (tx - a.vel.x) * k;
      a.vel.z += (tz - a.vel.z) * k;
      if (inp.jump && a.onGround && !a.channel) { a.vel.y = JUMP; a.onGround = false; }
      a.vel.y = Math.max(-40, a.vel.y - GRAVITY * dt);

      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(a.vel.x), Math.abs(a.vel.y), Math.abs(a.vel.z)) * dt / 0.3));
      const h = dt / steps;
      const p = a.pos;
      // Crouched on the ground, a step that would leave nothing underfoot is refused.
      const edgeGuard = a.crouching && a.onGround;
      const footing = (x, z) => {
        const y = Math.floor(p.y - 0.05), r = HALF - 0.02;
        return [[-r, -r], [r, -r], [-r, r], [r, r]].some(([dx, dz]) => this.world.solid(Math.floor(x + dx), y, Math.floor(z + dz)));
      };
      // Walking into a one-block ledge steps straight up onto it, as long as there is headroom.
      const grounded = a.onGround;
      const stepUp = (x, z) => {
        if (!grounded || a.vel.y > 0.5) return false;
        const top = Math.floor(p.y) + 1;
        if (top - p.y > 1.01 || this.collides(p.x, top, p.z) || this.collides(x, top, z)) return false;
        p.y = top;
        a.stepped = (a.stepped || 0) + 1; // the camera eases over the lift
        return true;
      };
      a.onGround = false;
      for (let i = 0; i < steps; i++) {
        let nx = p.x + a.vel.x * h;
        if (edgeGuard && !footing(nx, p.z)) { nx = p.x; a.vel.x = 0; }
        if (edgeGuard) { const nz = p.z + a.vel.z * h; if (!footing(nx, nz)) a.vel.z = 0; }
        if (this.collides(nx, p.y, p.z) && stepUp(nx, p.z)) p.x = nx;
        else if (this.collides(nx, p.y, p.z)) {
          p.x = a.vel.x > 0 ? Math.floor(nx + HALF) - HALF - 1e-4 : Math.floor(nx - HALF) + 1 + HALF + 1e-4;
          a.vel.x = 0;
        } else p.x = nx;
        const nz = p.z + a.vel.z * h;
        if (this.collides(p.x, p.y, nz) && stepUp(p.x, nz)) p.z = nz;
        else if (this.collides(p.x, p.y, nz)) {
          p.z = a.vel.z > 0 ? Math.floor(nz + HALF) - HALF - 1e-4 : Math.floor(nz - HALF) + 1 + HALF + 1e-4;
          a.vel.z = 0;
        } else p.z = nz;
        const ny = p.y + a.vel.y * h;
        if (this.collides(p.x, ny, p.z)) {
          if (a.vel.y < 0) {
            p.y = Math.floor(ny) + 1;
            a.onGround = true;
            if (a.vel.y < -16) this.damage(a, (-a.vel.y - 16) * 6, null, 'fall');
          } else p.y = Math.floor(ny + HEIGHT) - HEIGHT - 1e-4;
          a.vel.y = 0;
        } else p.y = ny;
      }
      p.x = clamp(p.x, HALF, W - HALF);
      p.z = clamp(p.z, HALF, L - HALF);
    }

    // ---------------------------------------------------------------- objective

    dropCube() {
      const c = this.cube, a = c.carrier;
      if (!a) return;
      c.carrier = null;
      c.state = 'dropped';
      c.timer = RULES.cubeReturn;
      c.noPickup = { actor: a, t: 1.5 };
      c.pos = { x: a.pos.x, y: a.pos.y, z: a.pos.z };
      this.say(`${a.name} dropped the Golden Cube`);
      this.emit('cube', { what: 'drop' });
    }

    resetCube() {
      const home = this.world.cubeHome;
      Object.assign(this.cube, { state: 'home', carrier: null, team: null, noPickup: null, pos: { ...home } });
      this.say('The Golden Cube is back at the centre');
      this.emit('cube', { what: 'reset' });
    }

    /** The pad a team has to deliver the cube to. */
    targetPad(team) { return this.world.bases[1 - team].pad; }

    onPad(a) {
      const pad = this.targetPad(a.team);
      return Math.abs(a.pos.x - pad.x) <= 2.5 && Math.abs(a.pos.z - pad.z) <= 2.5 && Math.abs(a.pos.y - pad.y) < 1.5;
    }

    canDefuse(a) {
      const c = this.cube;
      return a.alive && c.state === 'planted' && c.team !== a.team && dist3(a.pos, c.pos) < 2.6 &&
        (!this.brick || this.brick.seesCube(a));
    }

    updateChannel(a, dt) {
      const c = this.cube;
      let type = null;
      if (a.input.interact && a.alive && a.onGround) {
        if (c.carrier === a && this.onPad(a)) type = 'plant';
        else if (this.canDefuse(a)) type = 'defuse';
      }
      if (!type) { a.channel = null; return; }
      if (!a.channel || a.channel.type !== type) {
        a.channel = { type, progress: 0 };
        if (type === 'defuse') this.say(`${a.name} is defusing!`);
      }
      a.channel.progress += dt / (type === 'plant' ? RULES.plantTime : RULES.defuseTime);
      if (a.channel.progress < 1) return;
      a.channel = null;
      if (type === 'plant') {
        c.state = 'planted';
        c.team = a.team;
        c.carrier = null;
        c.fuse = RULES.fuse;
        c.pos = { ...this.targetPad(a.team) };
        a.plants++;
        this.say(`${GC.TEAM_NAMES[a.team]} planted the cube!`, a.team);
        this.emit('cube', { what: 'plant', team: a.team });
        if (this.brick) this.brick.planted(a);
      } else {
        c.state = 'dropped';
        c.team = null;
        c.timer = RULES.cubeReturn;
        c.noPickup = { actor: a, t: 1.5 };
        a.defuses++;
        this.say(`${a.name} defused the cube!`, a.team);
        this.emit('cube', { what: 'defuse', team: a.team });
      }
    }

    updateCube(dt) {
      const c = this.cube;
      if (c.noPickup && (c.noPickup.t -= dt) <= 0) c.noPickup = null;
      if (c.state === 'carried') {
        c.pos = { ...c.carrier.pos };
      } else if (c.state === 'planted') {
        c.fuse -= dt;
        if (c.fuse <= 0) this.detonate();
      } else if (c.state === 'exploded') {
        if ((c.timer -= dt) <= 0) this.resetCube();
      } else {
        if (c.state === 'dropped') {
          const x = Math.floor(c.pos.x), z = Math.floor(c.pos.z);
          if (!this.world.solid(x, Math.floor(c.pos.y - 0.05), z)) c.pos.y = Math.max(1, c.pos.y - 10 * dt);
          else c.pos.y = Math.floor(c.pos.y - 0.05) + 1;
          if ((c.timer -= dt) <= 0) { this.resetCube(); return; }
        }
        const a = this.closest(c.pos, 1.3, (p) =>
          Math.abs(p.pos.y - c.pos.y) <= 2 && !(c.noPickup && c.noPickup.actor === p));
        if (a) {
          c.state = 'carried';
          c.carrier = a;
          a.protectT = 0;
          this.say(`${a.name} has the Golden Cube`, a.team);
          this.emit('cube', { what: 'take', team: a.team });
        }
      }
    }

    detonate() {
      const c = this.cube, team = c.team;
      c.state = 'exploded';
      c.timer = RULES.cubeReset;
      this.score[team]++;
      const at = { x: c.pos.x, y: c.pos.y + 1, z: c.pos.z };
      this.emit('explosion', { pos: at, radius: 12 });
      for (const a of this.actors) if (a.alive && dist3(a.pos, at) < 9) { a.protectT = 0; this.damage(a, 500, null, 'cube'); }
      this.say(`${GC.TEAM_NAMES[team]} scores!`, team);
      this.emit('cube', { what: 'score', team });
      if (this.overtime || this.score[team] >= this.opts.scoreLimit) this.finish(team);
    }

    finish(winner) {
      if (this.over) return;
      this.over = true;
      this.winner = winner;
      this.emit('over', { winner });
    }

    // ---------------------------------------------------------------- loop

    separate() {
      for (let i = 0; i < this.actors.length; i++)
        for (let j = i + 1; j < this.actors.length; j++) {
          const a = this.actors[i], b = this.actors[j];
          if (!a.alive || !b.alive || Math.abs(a.pos.y - b.pos.y) > 1.5) continue;
          const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
          const d = Math.hypot(dx, dz);
          if (d >= 0.6) continue;
          const push = (0.6 - d) * 3;
          const nx = d > 0.001 ? dx / d : 1, nz = d > 0.001 ? dz / d : 0;
          a.vel.x -= nx * push; a.vel.z -= nz * push;
          b.vel.x += nx * push; b.vel.z += nz * push;
        }
    }

    update(dt) {
      if (this.over) return;
      this.elapsed += dt;
      this.time -= dt;
      if (this.smokes.length) this.smokes = this.smokes.filter((s) => this.elapsed - s.born <= s.life);
      if (this.brick) this.brick.update();
      for (const brain of this.brains) {
        const shut = this.brick && this.brick.openDoors(brain.a.team);
        brain.update(dt);
        if (shut) shut();
      }
      for (const a of this.actors) {
        if (!a.alive) {
          if ((a.respawnT -= dt) <= 0) this.spawn(a);
          continue;
        }
        a.protectT = Math.max(0, a.protectT - dt);
        a.sinceHurt += dt;
        if (a.sinceHurt > RULES.regenDelay) a.hp = Math.min(100, a.hp + RULES.regenRate * dt);
        // Standing at your own base slowly restocks ammo.
        const pad = this.world.bases[a.team].pad;
        if (Math.abs(a.pos.x - pad.x) < 12 && Math.abs(a.pos.z - pad.z) < 10) {
          a.restock = (a.restock || 0) + dt;
          if (a.restock > 1) {
            a.restock = 0;
            for (const id in a.ammo) if (a.has(id)) a.ammo[id] = Math.min(WEAPONS[id].ammo, a.ammo[id] + 1);
          }
        }
        this.updateChannel(a, dt);
        const shut = this.brick && this.brick.openDoors(a.team);
        this.move(a, dt);
        if (shut) shut();
        if (a.alive) this.updateActions(a, dt);
      }
      this.separate();
      this.updateProjectiles(dt);
      this.updatePickups(dt);
      this.updateCube(dt);

      // A live plant always plays out before the clock can end the match.
      if (!this.over && this.time <= 0 && this.cube.state !== 'planted') {
        if (this.score[0] !== this.score[1]) this.finish(this.score[0] > this.score[1] ? 0 : 1);
        else if (!this.overtime) {
          this.overtime = true;
          this.time = RULES.overtime;
          this.say('SUDDEN DEATH: next detonation wins');
        } else this.finish(null);
      }
    }
  }

  GC.Actor = Actor;
  GC.Game = Game;
})((globalThis.GC = globalThis.GC || {}));
