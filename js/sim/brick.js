// Brick modes: optional rule sets that encourage laying and smashing blocks.
// In 'classic' none of this is created (game.brick stays null).
(function (GC) {
  'use strict';
  const { B, WEAPONS, GROUND: G } = GC;

  GC.MODES = {
    classic: { name: 'Classic', features: [], blurb: 'The original rules.' },
    stamp_bunker: { name: 'Stamp + Bunker', features: ['stamp', 'bunker'],
      blurb: 'F stamps a whole wall from a brick meter that refills. Walls are flimsy and fade. Planting hands attackers bricks to bunker the cube.' },
    castle: { name: 'Castle siege', features: ['economy', 'forts', 'bunker'],
      blurb: 'Plentiful bricks, base walls you can smash and repair, team-only side doors, and a bunker fight over the planted cube.' },
    stamp: { name: 'Stamp building', features: ['stamp'],
      blurb: 'F stamps a whole wall from a brick meter that refills. Walls are flimsy and fade.' },
    eco_bunker: { name: 'Economy + Bunker', features: ['economy', 'bunker'],
      blurb: 'Plentiful bricks, F raises a wall, R trades bricks for ammo, and a bunker fight over the planted cube.' },
    economy: { name: 'Block economy', features: ['economy'],
      blurb: 'Spawn with bricks, keep half on death, digging pays triple. F raises a wall, R trades bricks for ammo.' },
  };

  const SUPPLY = 'planks'; // the inventory slot shown as "bricks" in brick modes
  const AMMO_PRICE = 12;
  const STAMP_LIFE = 40;
  const BUNKER_LIMIT = 40;

  const clearInventory = (a) => { for (const m of GC.MATERIALS) a.blocks[m] = 0; };

  class Brick {
    constructor(game, features) {
      this.game = game;
      for (const f of ['economy', 'stamp', 'forts', 'bunker']) this[f] = features.includes(f);
      this.decaying = new Map(); // world index -> time laid (stamped walls)
      this.bunkered = new Map(); // world index -> cell
      this.cracked = new Set();
      this.next = 1;
      this.nextDepot = 0.25;
      this.wasPlanted = false;
    }

    give(a, n) { a.blocks[SUPPLY] = Math.min(GC.MAX_STACK, a.blocks[SUPPLY] + n); }

    spend(a, n) {
      if (a.blockCount() < n) return false;
      for (const m of GC.MATERIALS) { const k = Math.min(n, a.blocks[m]); a.blocks[m] -= k; n -= k; }
      return true;
    }

    /** Which world block a placed unit of this material becomes. */
    blockFor(material) {
      if (material !== SUPPLY) return GC.MATERIAL_BLOCK[material];
      return this.stamp ? B.STAMPED : B.CLAY;
    }

    // ------------------------------------------------------------ lifecycle

    spawned(a) {
      const carried = a.carried || 0;
      let n = 0;
      if (this.economy) n = 16 + Math.floor(carried / 2);
      if (this.stamp) n = Math.max(24, carried);
      if (this.forts) n = Math.max(n, Math.min(48, carried));
      this.give(a, n);
      a.material = SUPPLY;
    }

    died(a) {
      a.carried = a.blockCount();
      clearInventory(a); // bricks are a supply, not loot
    }

    broke(a, x, y, z, id) {
      if (this.stamp) {
        a.blocks.dirt = a.blocks.stone = 0;
        if (id !== B.STAMPED) this.give(a, 2);
      } else if (this.economy && a.weapon === 'pickaxe' && GC.BLOCKS[id].drop) this.give(a, 2);
      const enemyWall = a.team === 0 ? [B.REDWALL, B.REDDOOR] : [B.BLUEWALL, B.BLUEDOOR];
      if (enemyWall.includes(id) && (a.wallCount = (a.wallCount || 0) + 1) % 6 === 0) {
        for (const w in a.ammo) a.ammo[w] = Math.min(WEAPONS[w].ammo, a.ammo[w] + 1);
      }
    }

    placed(a, x, y, z) {
      const game = this.game, world = game.world, c = game.cube, i = world.idx(x, y, z);
      if (this.bunker && c.state === 'planted' && a.team === c.team && this.bunkered.size < BUNKER_LIMIT &&
        GC.dist3({ x: x + 0.5, y, z: z + 0.5 }, c.pos) <= 4) {
        world.set(x, y, z, B.BUNKER);
        this.bunkered.set(i, [x, y, z]);
      } else if (this.stamp) this.decaying.set(i, { cell: [x, y, z], at: game.elapsed });
    }

    /** Base walls and doors shrug off bullets, arrows and bolts: only rockets and tools get through. */
    shotProof(x, y, z) {
      if (!this.forts) return false;
      const id = this.game.world.get(x, y, z);
      return id === B.BLUEWALL || id === B.REDWALL || id === B.BLUEDOOR || id === B.REDDOOR;
    }

    /** The first rocket to reach a base wall or door only cracks it. */
    survivesBlast(x, y, z) {
      if (!this.forts) return false;
      const id = this.game.world.get(x, y, z);
      if (id !== B.BLUEWALL && id !== B.REDWALL && id !== B.BLUEDOOR && id !== B.REDDOOR) return false;
      const i = this.game.world.idx(x, y, z);
      if (this.cracked.has(i)) return false;
      this.cracked.add(i);
      return true;
    }

    blasted(owner, destroyed) {
      if (this.economy && owner) this.give(owner, Math.floor(destroyed / 3));
    }

    planted(planter) {
      if (!this.bunker) return;
      this.bunkered.clear();
      for (const a of this.game.actors) if (a.alive && a.team === planter.team) this.give(a, 24);
      this.game.say('Attackers got 24 bricks: bunker the cube!', planter.team);
    }

    /** In bunker modes a defuser has to be able to see the cube. */
    seesCube(a) {
      if (!this.bunker) return true;
      const c = this.game.cube;
      return this.game.world.lineOfSight(a.eye(), { x: c.pos.x, y: c.pos.y + 0.5, z: c.pos.z });
    }

    /** Make a team's own doors passable. Returns a function that shuts them again. */
    openDoors(team) {
      if (!this.forts) return null;
      const world = this.game.world, door = team === 0 ? B.BLUEDOOR : B.REDDOOR, open = [];
      for (const [x, y, z] of world.doors[team]) {
        const i = world.idx(x, y, z);
        if (world.data[i] === door) { world.data[i] = B.AIR; open.push(i); }
      }
      return () => { for (const i of open) if (world.data[i] === B.AIR) world.data[i] = door; };
    }

    update() {
      const game = this.game, world = game.world;
      if (this.stamp && game.elapsed >= this.next) {
        this.next++;
        for (const a of game.actors) if (a.alive) this.give(a, 1);
        for (const [i, { cell, at }] of this.decaying) {
          if (game.elapsed - at <= STAMP_LIFE) continue;
          this.decaying.delete(i);
          if (world.get(...cell) === B.STAMPED) world.set(...cell, B.AIR);
        }
      }
      if (this.forts && game.elapsed >= this.nextDepot) {
        this.nextDepot += 0.25;
        for (const a of game.actors) {
          const pad = world.bases[a.team].pad;
          if (a.alive && Math.hypot(a.pos.x - pad.x, a.pos.z - pad.z) < 8 && a.blockCount() < 48) this.give(a, 1);
        }
      }
      const planted = game.cube.state === 'planted';
      if (this.wasPlanted && !planted) {
        for (const cell of this.bunkered.values()) if (world.get(...cell) === B.BUNKER) world.set(...cell, B.AIR);
        this.bunkered.clear();
      }
      this.wasPlanted = planted;
    }

    // ------------------------------------------------------------ player actions

    /** A 3 wide, 2 high wall, `dist` blocks from the actor towards (dx, dz). */
    wallCells(a, dx, dz, dist = 1.8, width = 3) {
      const len = Math.hypot(dx, dz) || 1;
      const alongX = Math.abs(dz) > Math.abs(dx);
      const bx = Math.floor(a.pos.x + (dx / len) * dist), bz = Math.floor(a.pos.z + (dz / len) * dist);
      const by = Math.floor(a.pos.y + 0.1);
      const out = [];
      for (let j = 0; j < 2; j++)
        for (let i = -(width >> 1); i <= width >> 1; i++) out.push([bx + (alongX ? i : 0), by + j, bz + (alongX ? 0 : i)]);
      return out;
    }

    /** Lay several blocks in one go. Returns how many went down. */
    lay(a, cells) {
      let n = 0;
      for (const c of cells) {
        a.placeCooldown = 0;
        if (this.game.placeBlock(a, ...c)) n++;
      }
      if (n) a.cooldown = Math.max(a.cooldown, 0.5);
      return n;
    }

    /** The one-press wall, in whatever direction the actor is facing. */
    wall(a) {
      if (!a.alive || a.channel || a.cooldown > 0) return 0;
      const d = GC.lookDir(a.yaw, 0);
      return this.lay(a, this.wallCells(a, d.x, d.z));
    }

    /** Trade bricks for a quarter of a weapon's ammo: the held gun, else the emptiest one. */
    trade(a) {
      if (!this.economy || !a.alive) return null;
      const need = (id) => WEAPONS[id].ammo && a.has(id) && a.ammo[id] < WEAPONS[id].ammo;
      const id = need(a.weapon) ? a.weapon
        : a.weapons().filter(need).sort((p, q) => a.ammo[p] / WEAPONS[p].ammo - a.ammo[q] / WEAPONS[q].ammo)[0];
      if (!id || !this.spend(a, AMMO_PRICE)) return null;
      a.ammo[id] = Math.min(WEAPONS[id].ammo, a.ammo[id] + Math.ceil(WEAPONS[id].ammo / 4));
      a.cooldown = Math.max(a.cooldown, 1);
      return id;
    }
  }

  GC.AMMO_PRICE = AMMO_PRICE;
  GC.Brick = Brick;

  /** Swap the fixed base walls for tall breakable ones with team doors. Called by World. */
  GC.buildForts = function (world) {
    world.fort = [[], []];
    world.doors = [[], []];
    for (const team of [0, 1]) {
      const mz = (z) => (team === 0 ? z : GC.L - 1 - z);
      const wall = team === 0 ? B.BLUEWALL : B.REDWALL;
      const door = team === 0 ? B.BLUEDOOR : B.REDDOOR;
      const put = (x, y, z, id) => { world.data[world.idx(x, y, z)] = id; };
      const isDoor = (x, y, z) => y <= G + 3 && ((z === 18 && [22, 23, 41, 42].includes(x)) || ((x === 20 || x === 44) && (z === 9 || z === 10)));
      const build = (x, y, z) => {
        if (isDoor(x, y, z)) {
          put(x, y, mz(z), door);
          world.doors[team].push([x, y, mz(z)]);
        } else {
          put(x, y, mz(z), wall);
          world.fort[team].push([x, y, mz(z)]);
        }
      };
      for (let y = G + 1; y <= G + 4; y++) {
        for (let x = 20; x <= 44; x++) if (x < 31 || x > 33) build(x, y, 18);
        if (y <= G + 3) for (const x of [20, 44]) for (let z = 1; z <= 17; z++) build(x, y, z);
      }
    }
  };
})((globalThis.GC = globalThis.GC || {}));
