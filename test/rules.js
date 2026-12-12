// Checks for the core rules: node test/rules.js
'use strict';
for (const f of ['config', 'world', 'nav', 'game', 'bot', 'brick', 'brickbot']) require(`../js/sim/${f}.js`);
require('../js/client/footsteps.js');
const assert = require('assert');
const GC = globalThis.GC;
const { WEAPONS, B } = GC;

const fresh = (mode) => {
  const game = new GC.Game({ seed: 5, mode });
  game.brains.length = 0; // freeze the CPUs
  game.pickups.length = 0;
  for (const s of game.spawners) s.wait = 1e9, s.pickup = null;
  return game;
};
const give = (a, w) => {
  WEAPONS[w].parts.forEach((_, i) => a.parts.add(w + ':' + i));
  if (WEAPONS[w].ammo) a.ammo[w] = WEAPONS[w].ammo;
};
const run = (game, seconds) => { for (let i = 0; i < seconds * 60; i++) game.update(1 / 60); };
/** A cleared lane out from (10.5, 30.5), the player holding a weapon and facing +z down it. */
const range = (w) => {
  const g = fresh(), p = g.player, y = GC.GROUND + 1;
  for (let x = 7; x <= 13; x++) for (let z = 28; z <= 42; z++) for (let dy = 0; dy < 6; dy++) g.world.set(x, y + dy, z, B.AIR);
  for (let x = 7; x <= 13; x++) for (let z = 28; z <= 42; z++) g.world.set(x, y - 1, z, B.STONE);
  give(p, w);
  p.weapon = w;
  p.protectT = 0;
  Object.assign(p.pos, { x: 10.5, y, z: 30.5 });
  p.yaw = Math.PI; p.pitch = 0;
  return { g, p, y };
};

const tests = {
  'teams are you + 4 against 5, everyone with only a pickaxe'() {
    const g = fresh();
    assert.deepStrictEqual([0, 1].map((t) => g.actors.filter((a) => a.team === t).length), [5, 5]);
    for (const a of g.actors) assert.deepStrictEqual(a.weapons(), ['pickaxe']);
  },
  'every weapon past the pickaxe needs 2-4 parts; tiers 2 and 3 have melee and projectile options'() {
    const rest = GC.WEAPON_ORDER.slice(1).map((id) => WEAPONS[id]);
    assert(rest.every((w) => w.parts.length >= 2 && w.parts.length <= 4));
    for (const n of [2, 3, 4]) {
      const tier = rest.filter((w) => w.parts.length === n);
      assert(tier.some((w) => w.kind === 'ranged'), 'tier ' + n);
      if (n < 4) assert(tier.some((w) => w.kind === 'melee'), 'tier ' + n); // the top tier is all guns
    }
  },
  'death drops a pair from each of the top two tiers and respawns with a pickaxe'() {
    const g = fresh(), p = g.player;
    give(p, 'sword');
    give(p, 'rocket');
    p.blocks.dirt = 40;
    p.protectT = 0;
    p.pos = { x: 5.5, y: 14, z: 40.5 }; // away from spawn, so the drops aren't re-collected
    g.damage(p, 999, g.actors[5], 'sword');
    assert.deepStrictEqual(g.pickups.map((i) => i.weapon).sort(), ['rocket', 'rocket', 'sword', 'sword']);
    run(g, GC.RULES.respawn + 0.5);
    assert(p.alive && p.parts.size === 0 && p.blockCount() === 0);
  },
  'drops: one 2-, one 3- and two 4-part weapons give two of a random 4-part weapon and two of the 3-part'() {
    const g = fresh(), p = g.player, seen = new Set();
    give(p, 'sword'); give(p, 'rifle'); give(p, 'rocket'); give(p, 'rail');
    for (let i = 0; i < 20; i++) {
      g.pickups.length = 0;
      g.dropInventory(p);
      const all = g.pickups.map((it) => it.weapon);
      assert.strictEqual(all.length, 4);
      assert.strictEqual(all.filter((x) => x === 'rifle').length, 2);
      const w = all.filter((x) => x !== 'rifle');
      w.unshift('rifle', 'rifle');
      assert(w[2] === w[3] && ['rocket', 'rail'].includes(w[2]), all.join());
      assert.strictEqual(new Set(g.pickups.map((it) => it.weapon + it.index)).size, 4);
      seen.add(w[2]);
    }
    assert.strictEqual(seen.size, 2, 'the 4-part weapon is picked at random');
  },
  'drops: one 2- and one 3-part weapon give two of the 3-part and all of the 2-part'() {
    const g = fresh(), p = g.player;
    give(p, 'bow'); give(p, 'hammer');
    g.dropInventory(p);
    assert.deepStrictEqual(g.pickups.map((it) => it.weapon).sort(), ['bow', 'bow', 'hammer', 'hammer']);
  },
  'drops: with only 4-part parts, up to four of them drop'() {
    const g = fresh(), p = g.player;
    give(p, 'blunderbuss');
    p.parts.add('rail:0');
    g.dropInventory(p);
    const w = g.pickups.map((it) => it.weapon);
    assert.strictEqual(w.length, 4);
    assert(w.filter((x) => x === 'blunderbuss').length >= 3);
  },
  'blocks drop only when there are fewer than 4 parts'() {
    const g = fresh(), p = g.player;
    p.parts.add('bow:0');
    p.blocks.stone = 9;
    p.protectT = 0;
    g.damage(p, 999, null, 'fall');
    assert.deepStrictEqual(g.pickups.map((i) => i.type).sort(), ['blocks', 'part']);
  },
  'each spawner keeps its weapon and part, changing part only every 2 minutes'() {
    const g = new GC.Game({ seed: 7, humanPlayer: false });
    g.brains.length = 0;
    const per = {};
    for (const s of g.spawners) per[s.weapon] = (per[s.weapon] || 0) + 1;
    assert.deepStrictEqual(per, { sword: 8, bow: 8, hammer: 6, rifle: 6, drill: 6, blunderbuss: 4, rocket: 4, rail: 4 });
    const shown = () => g.spawners.map((s) => s.pickup && s.pickup.weapon + ':' + s.pickup.index);
    assert(g.spawners.every((s) => s.pickup && s.pickup.weapon === s.weapon));
    // Mirrored spawners show both teams the same part; a weapon's spawners show different parts.
    for (const w of ['hammer', 'rifle', 'drill', 'blunderbuss', 'rail']) {
      const units = new Map();
      for (const s of g.spawners.filter((s) => s.weapon === w)) {
        if (units.has(s.unit)) assert.strictEqual(units.get(s.unit), s.index);
        units.set(s.unit, s.index);
      }
      assert.strictEqual(new Set(units.values()).size, units.size, w);
    }
    // Every part of every weapon is out somewhere, so any weapon can be completed.
    for (const w of GC.WEAPON_ORDER.slice(1)) {
      const out = new Set(g.spawners.filter((s) => s.weapon === w).map((s) => s.index));
      assert.strictEqual(out.size, WEAPONS[w].parts.length, w);
    }
    const first = shown();
    // Take a part: it comes back the same part.
    const s0 = g.spawners.find((s) => s.weapon === 'rifle');
    g.pickups.splice(g.pickups.indexOf(s0.pickup), 1);
    s0.pickup = null;
    s0.wait = 1;
    run(g, 2);
    assert.deepStrictEqual(shown(), first);
    run(g, GC.RULES.partRotate - 1.5);
    const later = shown();
    assert(g.spawners.every((s, i) => later[i] !== first[i] && s.pickup.weapon === s.weapon), 'every spawner rotated');
  },
  'crouching lowers the eye, slows you and stops you walking off a ledge'() {
    const g = fresh(), p = g.player;
    run(g, 0.5);
    // Stand on a lone pillar so every direction is a ledge.
    const x = 6, z = 40, top = g.world.surface(x, z) + 4;
    g.world.set(x, top, z, B.STONE);
    p.pos = { x: x + 0.5, y: top + 1, z: z + 0.5 };
    p.vel = { x: 0, y: 0, z: 0 };
    p.input.crouch = true;
    run(g, 0.3);
    assert(p.eye().y - p.pos.y < GC.ACTOR.EYE - 0.3);
    p.input.forward = 1;
    run(g, 2);
    // You may lean out over the edge by up to half your width, but never step off.
    assert(Math.abs(p.pos.x - x - 0.5) < 0.85 && Math.abs(p.pos.z - z - 0.5) < 0.85 && p.pos.y >= top + 1 - 1e-3, 'stayed on the pillar');
    p.input.crouch = false;
    run(g, 1.5);
    assert(p.pos.y < top, 'walks off once standing');
  },
  'vault staircases never need more than a one-block step'() {
    for (const seed of [5, 11, 3]) {
      const w = new GC.World(seed, {});
      for (const [vx, vz] of [[10, 38], [53, 42]]) for (const mirrored of [false, true]) {
        let prev = null;
        for (let k = 0; k < 22; k++) {
          const z = mirrored ? GC.L - 1 - (vz + 2 + k) : vz + 2 + k;
          let y = 3; // lowest standable spot in this column of the stairway
          while (y < GC.H - 2 && !(w.solid(vx, y - 1, z) && !w.solid(vx, y, z) && !w.solid(vx, y + 1, z))) y++;
          if (prev !== null) assert(y - prev <= 1, `seed ${seed} vault ${vx} step of ${y - prev}`);
          prev = y;
          if (k > 8 && y >= w.surface(vx, z) + 1) break;
        }
      }
    }
  },
  'pickaxe digs a block over time and collects it'() {
    const g = fresh(), p = g.player;
    run(g, 0.5);
    p.pos = { x: 10.5, y: g.world.surface(10, 30) + 1, z: 30.5 };
    p.pitch = -Math.PI / 2 + 0.001;
    p.input.attack = true;
    run(g, 0.8);
    p.input.attack = false;
    assert(p.blocks.dirt >= 1);
  },
  'power drill digs one block at a time, much faster than the pickaxe'() {
    const { g, p, y } = range('drill');
    for (let x = 9; x <= 11; x++) for (let dy = 0; dy < 3; dy++) g.world.set(x, y + dy, 32, B.STONE);
    p.pitch = Math.atan2((y + 1.5) - p.eye().y, 1.5); // the middle of a 3x3 wall
    p.input.attack = true;
    const wallCount = () => [9, 10, 11].reduce((n, x) => n + [0, 1, 2].filter((dy) => g.world.get(x, y + dy, 32) === B.STONE).length, 0);
    for (let i = 0; i < 60 && wallCount() === 9; i++) g.update(1 / 60);
    assert.strictEqual(wallCount(), 8, 'one block, not a 3x3 face');
    assert(g.elapsed < GC.BLOCKS[B.STONE].hardness / 3, 'quick: ' + g.elapsed.toFixed(2));
  },
  'hammer aim predicts exactly the blocks a swing smashes'() {
    const { g, p, y } = range('hammer');
    for (let x = 8; x <= 12; x++) for (let dy = 0; dy < 4; dy++) for (const z of [33, 34]) g.world.set(x, y + dy, z, B.STONE);
    p.pitch = Math.atan2((y + 1.5) - p.eye().y, 2.5);
    const aim = g.hammerAim(p);
    assert(aim && aim.cells && !aim.victim);
    const key = (c) => c.join(',');
    const predicted = new Set(aim.cells.map(key));
    let smashed = null;
    const emit = g.emit.bind(g);
    g.emit = (type, e) => { if (type === 'smash') smashed = e.cells.map(key); return emit(type, e); };
    p.input.attack = true;
    run(g, 0.05);
    assert(smashed && smashed.length === predicted.size && smashed.every((c) => predicted.has(c)));
  },
  'hammer and rocket destroy several blocks; base blocks survive'() {
    for (const weapon of ['hammer', 'rocket']) {
      const g = fresh(), p = g.player;
      give(p, weapon);
      p.weapon = weapon;
      p.pos = { x: 10.5, y: g.world.surface(10, 30) + 1, z: 30.5 };
      p.pitch = -1.2;
      const count = () => g.world.data.reduce((n, id) => n + (id !== B.AIR), 0);
      const before = count();
      p.input.attack = true;
      run(g, 0.6);
      assert(before - count() >= 5, weapon + ' only removed ' + (before - count()));
      g.smash(p, { x: 20.5, y: GC.GROUND + 2, z: 18.5 }, 2);
      assert.strictEqual(g.world.get(20, GC.GROUND + 2, 18), B.BLUE);
    }
  },
  'collecting every part assembles the weapon'() {
    const g = fresh(), p = g.player;
    run(g, 0.5);
    WEAPONS.rifle.parts.forEach((_, index) => {
      assert(!p.has('rifle'));
      g.collect(p, { type: 'part', weapon: 'rifle', index });
    });
    assert(p.has('rifle') && p.ammo.rifle === WEAPONS.rifle.ammo);
  },
  'cube: take, plant on the enemy target, detonate, score'() {
    const g = fresh(), p = g.player;
    p.pos = { ...g.world.cubeHome };
    run(g, 0.2);
    assert.strictEqual(g.cube.carrier, p);
    p.pos = { ...g.targetPad(0) };
    p.input.interact = true;
    run(g, GC.RULES.plantTime + 0.5);
    assert.strictEqual(g.cube.state, 'planted');
    p.input.interact = false;
    p.pos = { x: 5.5, y: 12, z: 30.5 };
    run(g, GC.RULES.fuse + 0.5);
    assert.deepStrictEqual(g.score, [1, 0]);
  },
  'cube: defenders can defuse'() {
    const g = fresh(), p = g.player, enemy = g.actors[5];
    Object.assign(g.cube, { state: 'planted', team: 1, fuse: 30, pos: { ...g.targetPad(1) } });
    p.pos = { ...g.cube.pos };
    enemy.pos = { x: 5.5, y: 12, z: 60.5 };
    p.input.interact = true;
    run(g, GC.RULES.defuseTime + 0.5);
    assert.strictEqual(g.cube.team, null);
    assert.strictEqual(p.defuses, 1);
  },
  'footsteps: only when moving on the ground, plus landings'() {
    const g = fresh(), p = g.player, steps = new GC.Footsteps(), heard = [];
    const walk = (seconds) => {
      heard.length = 0;
      for (let i = 0; i < seconds * 60; i++) {
        g.update(1 / 60);
        steps.update(g, 1 / 60, (f) => { if (f.actor === p) heard.push(f); });
      }
      return heard.map((f) => f.kind);
    };
    walk(0.5);
    assert.deepStrictEqual(walk(1), []); // standing
    p.input.forward = 1;
    const kinds = walk(1);
    assert(kinds.length >= 2 && kinds.every((k) => k === 'step'), 'walking: ' + kinds);
    assert(heard.every((f) => f.block));
    p.input.forward = 0;
    walk(0.5);
    p.input.jump = true;
    assert.deepStrictEqual(walk(0.3), []); // airborne
    p.input.jump = false;
    assert.deepStrictEqual(walk(1), ['land']);
  },
  'a tie at 20 minutes goes to sudden death'() {
    const g = fresh();
    assert.strictEqual(g.time, 20 * 60);
    g.time = 0.01;
    run(g, 0.1);
    assert(g.overtime && !g.over);
  },
  'classic mode has no brick rules'() {
    const g = fresh();
    assert.strictEqual(g.brick, null);
    assert.strictEqual(g.world.get(25, GC.GROUND + 1, 18), B.BLUE);
  },
  'stamp: spawn with bricks, one press lays a wall that later fades'() {
    const g = fresh('stamp'), p = g.player;
    assert.strictEqual(p.blockCount(), 24);
    p.pos = { x: 32.5, y: GC.GROUND + 1, z: 40.5 };
    p.protectT = 0;
    run(g, 0.3);
    assert.strictEqual(g.brick.wall(p), 6);
    const count = () => g.world.data.reduce((n, id) => n + (id === B.STAMPED), 0);
    assert.strictEqual(count(), 6);
    run(g, 42);
    assert.strictEqual(count(), 0);
    assert(p.blockCount() > 50, 'meter refills');
  },
  'economy: keep half on death, trade bricks for ammo'() {
    const g = fresh('economy'), p = g.player;
    assert.strictEqual(p.blockCount(), 16);
    give(p, 'bow');
    p.ammo.bow = 0;
    p.weapon = 'bow';
    assert.strictEqual(g.brick.trade(p), 'bow');
    assert.deepStrictEqual([p.ammo.bow, p.blockCount()], [6, 4]);
    p.blocks.planks = 40;
    p.protectT = 0;
    g.damage(p, 999, null, 'fall');
    assert(g.pickups.every((i) => i.type !== 'blocks'));
    run(g, GC.RULES.respawn + 0.5);
    assert.strictEqual(p.blockCount(), 36);
  },
  'spawners showing the same part sit far apart, on every rotation'() {
    for (const seed of [5, 11, 2016]) {
      const g = new GC.Game({ seed });
      for (let epoch = 0; epoch < 4; epoch++) {
        for (const a of g.spawners)
          for (const b of g.spawners)
            if (a !== b && a.weapon === b.weapon && a.index === b.index)
              assert(Math.hypot(a.x - b.x, a.z - b.z) >= 25, `${a.weapon} ${a.index} at ${a.x},${a.z} and ${b.x},${b.z}`);
        g.elapsed += GC.RULES.partRotate;
        g.rotateParts();
      }
    }
  },
  'every projectile knocks out the block it hits'() {
    for (const w of ['bow', 'rifle', 'blunderbuss', 'rail']) {
      const { g, p, y } = range(w);
      g.world.set(10, y + 1, 36, B.STONE);
      p.input.attack = true;
      run(g, 0.05);
      p.input.attack = false;
      run(g, 1);
      assert.strictEqual(g.world.get(10, y + 1, 36), B.AIR, w);
      assert.strictEqual(p.ammo[w], WEAPONS[w].ammo - 1, w);
    }
  },
  'right click digs with any weapon in hand, without firing it'() {
    const { g, p, y } = range('bow');
    g.world.set(10, y + 1, 32, B.STONE);
    p.input.dig = true;
    run(g, GC.BLOCKS[B.STONE].hardness + 0.2);
    assert.strictEqual(g.world.get(10, y + 1, 32), B.AIR);
    assert.strictEqual(p.ammo.bow, WEAPONS.bow.ammo);
    assert(p.blocks.stone > 0);
  },
  'the mid-field trench is one step deep'() {
    const g = fresh(), G = GC.GROUND;
    let cols = 0;
    for (const z of [GC.L / 2 - 15, GC.L / 2 + 14])
      for (let x = 0; x < GC.W; x++) {
        if (g.world.get(x, G - 1, z) !== B.SAND || g.world.get(x, G, z) !== B.AIR) continue;
        cols++;
        assert.strictEqual(g.world.surface(x, z), G - 1, `trench at ${x},${z}`);
      }
    assert(cols > 40, 'found the trench');
  },
  'walking into a one-block ledge steps up onto it; two blocks still need a jump'() {
    for (const [height, climbs] of [[1, true], [2, false]]) {
      const { g, p, y } = range('sword');
      for (let dy = 0; dy < height; dy++) for (let x = 7; x <= 13; x++) g.world.set(x, y + dy, 33, B.STONE);
      p.input.forward = 1;
      run(g, 1.5);
      p.input.forward = 0;
      assert.strictEqual(p.pos.z > 33.5, climbs, `ledge ${height}: z ${p.pos.z.toFixed(2)}`);
      if (climbs) assert(Math.abs(p.pos.y - (y + 1)) < 0.01 || p.pos.y === y, 'stands on top, then walks off');
    }
  },
  'thunder rail: through every enemy in line, headshots always kill'() {
    const { g, p, y } = range('rail');
    const foes = g.actors.filter((a) => a.team !== p.team).slice(0, 3);
    foes.forEach((f, i) => { Object.assign(f.pos, { x: 10.5, y, z: 33.5 + i * 2 }); f.protectT = 0; });
    p.pitch = Math.atan2(GC.ACTOR.EYE - GC.ACTOR.EYE, 1); // level: the bolt runs at eye height, through the heads
    p.input.attack = true;
    run(g, 0.05);
    p.input.attack = false;
    run(g, 0.5);
    assert(foes.every((f) => !f.alive), foes.map((f) => f.hp).join());
  },
  'thunder rail: bores through three blocks, weakening with each, and stops at the third'() {
    const { g, p, y } = range('rail');
    for (const z of [33, 35, 37, 39]) g.world.set(10, y, z, B.STONE);
    const foe = g.actors.find((a) => a.team !== p.team);
    Object.assign(foe.pos, { x: 10.5, y, z: 36.5 }); // in the gap behind two blocks
    foe.protectT = 0;
    p.pitch = -0.32; // low: chest and legs, not the head
    p.pos.z = 30.5;
    const shoot = () => { p.cooldown = 0; p.input.attack = true; run(g, 0.05); p.input.attack = false; run(g, 0.5); };
    // aim along the lane at body height
    p.pitch = Math.atan2((y + 0.5) - (p.eye().y - 0.08), 6);
    shoot();
    const broken = [33, 35, 37, 39].filter((z) => g.world.get(10, y, z) === B.AIR);
    assert.deepStrictEqual(broken, [33, 35, 37], 'three blocks bored, the fourth stops nothing');
    assert(foe.alive && foe.hp < 100 && foe.hp > 100 - WEAPONS.rail.dmg, `weakened hit: hp ${foe.hp.toFixed(1)}`);
  },
  'crouching enemies are spotted at about half range'() {
    const g = new GC.Game({ seed: 5 }), bot = g.brains[0], me = bot.a;
    const foe = g.actors.find((a) => a.team !== me.team);
    const far = bot.cfg.vision * 0.75;
    Object.assign(me.pos, { x: 32, y: 40, z: 20 }); me.yaw = Math.PI; me.pitch = 0;
    Object.assign(foe.pos, { x: 32, y: 40, z: 20 + far });
    for (let x = 28; x <= 36; x++) for (let z = 18; z <= 22 + far; z++) for (let yy = 40; yy < 44; yy++) g.world.set(x, yy, z, B.AIR);
    foe.crouching = false;
    assert(bot.canSee(foe, false), 'standing: seen');
    foe.crouching = true;
    assert(!bot.canSee(foe, false), 'crouching: missed');
    foe.pos.z = 20 + bot.cfg.vision * 0.4;
    assert(bot.canSee(foe, false), 'crouching up close: seen');
  },
  'powder smoke from a shot hides players from bots until it drifts off'() {
    const g = new GC.Game({ seed: 5 }), bot = g.brains[0], me = bot.a;
    const foe = g.actors.find((a) => a.team !== me.team);
    for (let x = 20; x <= 44; x++) for (let z = 14; z <= 40; z++) for (let yy = 40; yy < 45; yy++) g.world.set(x, yy, z, B.AIR);
    Object.assign(me.pos, { x: 32, y: 40, z: 18 }); me.yaw = Math.PI; me.pitch = 0;
    Object.assign(foe.pos, { x: 32, y: 40, z: 32 }); foe.yaw = 0; foe.pitch = 0;
    assert(bot.canSee(foe, false), 'clear air');
    give(foe, 'blunderbuss'); foe.weapon = 'blunderbuss';
    g.fire(foe, WEAPONS.blunderbuss, 'blunderbuss');
    assert(!bot.canSee(foe, false), 'hidden by the shooter\'s own smoke');
    g.elapsed += GC.SMOKE.blunderbuss[1] + 0.1;
    g.update(1 / 60);
    assert(bot.canSee(foe, false), 'seen again once it clears');
  },
  'castle: team doors, walls that crack before they break'() {
    const g = fresh('castle'), p = g.player, y = GC.GROUND + 1;
    assert.strictEqual(g.world.get(22, y, 18), B.BLUEDOOR);
    const walkThrough = (a) => {
      Object.assign(a.pos, { x: 23, y, z: 16.5 });
      a.yaw = Math.PI; // towards +z
      a.input.forward = 1;
      run(g, 1);
      a.input.forward = 0;
      return a.pos.z > 19;
    };
    assert(walkThrough(p), 'own door');
    assert(!walkThrough(g.actors[5]), 'enemy door');
    assert.strictEqual(g.world.get(22, y, 18), B.BLUEDOOR);
    const at = { x: 28.5, y: y + 1.5, z: 19 };
    const walls = () => g.world.data.reduce((n, id) => n + (id === B.BLUEWALL), 0);
    const before = walls();
    g.explode(at, 4, 2.4, 0, null, 'rocket');
    assert.strictEqual(walls(), before);
    g.explode(at, 4, 2.4, 0, null, 'rocket');
    assert(walls() < before);
  },
  'castle: shots bounce off base walls'() {
    const g = fresh('castle'), p = g.player, y = GC.GROUND + 1;
    give(p, 'rifle');
    p.weapon = 'rifle';
    p.protectT = 0;
    g.world.set(28, y + 1, 18, B.BLUEWALL);
    for (let z = 19; z < 26; z++) for (let dy = 0; dy < 3; dy++) g.world.set(28, y + dy, z, B.AIR);
    Object.assign(p.pos, { x: 28.5, y, z: 24.5 });
    p.yaw = 0; p.pitch = 0; // towards -z
    p.input.attack = true;
    run(g, 0.05);
    p.input.attack = false;
    run(g, 0.5);
    assert.strictEqual(p.ammo.rifle, WEAPONS.rifle.ammo - 1);
    assert.strictEqual(g.world.get(28, y + 1, 18), B.BLUEWALL);
  },
  'bunker: bricks by the planted cube are tough, block the defuse, then vanish'() {
    const g = fresh('eco_bunker'), p = g.player, foe = g.actors[5];
    const pad = g.targetPad(0);
    Object.assign(p.pos, { x: pad.x + 1.5, y: pad.y, z: pad.z });
    g.cube.state = 'carried';
    g.cube.carrier = p;
    p.input.interact = true;
    run(g, GC.RULES.plantTime + 0.5);
    assert.strictEqual(g.cube.state, 'planted');
    p.input.interact = false;
    assert.strictEqual(p.blockCount(), 40);
    Object.assign(foe.pos, { x: pad.x - 2, y: pad.y, z: pad.z });
    assert(g.canDefuse(foe));
    const x = Math.floor(pad.x) - 1, z = Math.floor(pad.z);
    for (const y of [pad.y, pad.y + 1]) for (const dz of [-1, 0, 1]) { p.placeCooldown = 0; g.placeBlock(p, x, y, z + dz); }
    assert.strictEqual(g.world.get(x, pad.y, z), B.BUNKER);
    assert(!g.canDefuse(foe));
    Object.assign(p.pos, { x: 5.5, y: 14, z: 30.5 });
    run(g, GC.RULES.fuse + 0.5);
    assert.strictEqual(g.world.get(x, pad.y, z), B.AIR);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
process.exit(failed ? 1 : 0);
