// Checks for the core rules: node test/rules.js
'use strict';
for (const f of ['config', 'world', 'nav', 'game', 'bot']) require(`../js/sim/${f}.js`);
require('../js/client/footsteps.js');
const assert = require('assert');
const GC = globalThis.GC;
const { WEAPONS, B } = GC;

const fresh = () => {
  const game = new GC.Game({ seed: 5 });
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

const tests = {
  'teams are you + 4 against 5, everyone with only a pickaxe'() {
    const g = fresh();
    assert.deepStrictEqual([0, 1].map((t) => g.actors.filter((a) => a.team === t).length), [5, 5]);
    for (const a of g.actors) assert.deepStrictEqual(a.weapons(), ['pickaxe']);
  },
  'every weapon past the pickaxe needs 2-4 parts, with melee and projectile options'() {
    const rest = GC.WEAPON_ORDER.slice(1).map((id) => WEAPONS[id]);
    assert(rest.every((w) => w.parts.length >= 2 && w.parts.length <= 4));
    for (const n of [2, 3, 4]) {
      const tier = rest.filter((w) => w.parts.length === n);
      assert(tier.some((w) => w.kind === 'melee') && tier.some((w) => w.kind === 'ranged'), 'tier ' + n);
    }
  },
  'death drops the 3 most valuable items and respawns with a pickaxe'() {
    const g = fresh(), p = g.player;
    give(p, 'sword');
    give(p, 'rocket');
    p.blocks.dirt = 40;
    p.protectT = 0;
    p.pos = { x: 5.5, y: 14, z: 40.5 }; // away from spawn, so the drops aren't re-collected
    g.damage(p, 999, g.actors[5], 'sword');
    assert.strictEqual(g.pickups.length, 3);
    assert(g.pickups.every((i) => i.weapon === 'rocket'));
    run(g, GC.RULES.respawn + 0.5);
    assert(p.alive && p.parts.size === 0 && p.blockCount() === 0);
  },
  'blocks drop only when there are fewer than 3 parts'() {
    const g = fresh(), p = g.player;
    p.parts.add('bow:0');
    p.blocks.stone = 9;
    p.protectT = 0;
    g.damage(p, 999, null, 'fall');
    assert.deepStrictEqual(g.pickups.map((i) => i.type).sort(), ['blocks', 'part']);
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
  'hammer, drill and rocket destroy several blocks; base blocks survive'() {
    for (const weapon of ['hammer', 'drill', 'rocket']) {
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
    WEAPONS.crossbow.parts.forEach((_, index) => {
      assert(!p.has('crossbow'));
      g.collect(p, { type: 'part', weapon: 'crossbow', index });
    });
    assert(p.has('crossbow') && p.ammo.crossbow === WEAPONS.crossbow.ammo);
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
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
process.exit(failed ? 1 : 0);
