// Tunable constants. Everything under js/sim is DOM-free so it can run in Node.
(function (GC) {
  'use strict';

  GC.W = 64;   // arena width (x)
  GC.H = 32;   // height (y)
  GC.L = 112;  // length (z), blue base at low z, red base at high z
  GC.GROUND = 9; // y of the topmost ground block on flat terrain

  GC.B = {
    AIR: 0, GRASS: 1, DIRT: 2, STONE: 3, WOOD: 4, LEAVES: 5, PLANKS: 6,
    BEDROCK: 7, BRICK: 8, BLUE: 9, RED: 10, BLUEPAD: 11, REDPAD: 12, SAND: 13,
    // brick modes only
    CLAY: 14, STAMPED: 15, BUNKER: 16, BLUEWALL: 17, REDWALL: 18, BLUEDOOR: 19, REDDOOR: 20,
  };

  // hardness = seconds to break with the pickaxe. Infinity = unbreakable.
  GC.BLOCKS = [
    { name: 'air', hardness: 0 },
    { name: 'grass', hardness: 0.45, drop: 'dirt' },
    { name: 'dirt', hardness: 0.4, drop: 'dirt' },
    { name: 'stone', hardness: 1.1, drop: 'stone' },
    { name: 'wood', hardness: 0.8, drop: 'planks' },
    { name: 'leaves', hardness: 0.15 },
    { name: 'planks', hardness: 0.7, drop: 'planks' },
    { name: 'bedrock', hardness: Infinity },
    { name: 'brick', hardness: 1.3, drop: 'stone' },
    { name: 'blue base', hardness: Infinity },
    { name: 'red base', hardness: Infinity },
    { name: 'blue target', hardness: Infinity },
    { name: 'red target', hardness: Infinity },
    { name: 'sand', hardness: 0.35, drop: 'dirt' },
    { name: 'clay brick', hardness: 0.7, drop: 'planks' },
    { name: 'stamped brick', hardness: 0.15 },
    { name: 'bunker brick', hardness: 1.5 },
    { name: 'blue wall', hardness: 2.5, drop: 'stone' },
    { name: 'red wall', hardness: 2.5, drop: 'stone' },
    { name: 'blue door', hardness: 2.5, drop: 'planks' },
    { name: 'red door', hardness: 2.5, drop: 'planks' },
  ];

  GC.MATERIALS = ['dirt', 'stone', 'planks'];
  GC.MATERIAL_BLOCK = { dirt: GC.B.DIRT, stone: GC.B.STONE, planks: GC.B.PLANKS };
  GC.MAX_STACK = 64;

  // Weapons are assembled from parts: more parts = more powerful.
  GC.WEAPONS = {
    pickaxe: { name: 'Pickaxe', kind: 'melee', parts: [], dmg: 12, range: 3.0, cooldown: 0.45, color: 0x9c7a4a },
    sword: { name: 'Sword', kind: 'melee', parts: ['Blade', 'Hilt'], dmg: 36, range: 3.4, cooldown: 0.45, color: 0xcfe8ff },
    bow: { name: 'Bow', kind: 'ranged', parts: ['Limb', 'String'], dmg: 30, cooldown: 0.85, ammo: 24,
      speed: 44, gravity: 14, count: 1, spread: 0.004, life: 3, head: 1.5, color: 0x7cd65a },
    hammer: { name: 'War Hammer', kind: 'melee', parts: ['Head', 'Haft', 'Binding'], dmg: 65, range: 3.5, cooldown: 0.9,
      smash: 1.7, color: 0xffd9a0 },
    drill: { name: 'Power Drill', kind: 'melee', parts: ['Motor', 'Bit', 'Battery'], dmg: 24, range: 3.2, cooldown: 0.14,
      digRate: 6, color: 0xffe84a }, // digs one block at a time, just very fast
    rifle: { name: 'Rifle', kind: 'ranged', parts: ['Stock', 'Barrel', 'Bolt'], dmg: 55, cooldown: 1.1, ammo: 18,
      speed: 120, gravity: 2, count: 1, spread: 0.0015, life: 2, head: 1.6, color: 0x35c9c0 },
    blunderbuss: { name: 'Blunderbuss', kind: 'ranged', parts: ['Barrel', 'Stock', 'Flintlock', 'Powder Horn'], dmg: 11, cooldown: 1.0, ammo: 14,
      speed: 55, gravity: 4, count: 10, spread: 0.07, life: 0.4, head: 1.2, color: 0xff9b3d },
    rocket: { name: 'Rocket Launcher', kind: 'ranged', parts: ['Tube', 'Grip', 'Sight', 'Warhead'], dmg: 110, cooldown: 1.7, ammo: 8,
      speed: 30, gravity: 0, count: 1, spread: 0.003, life: 4, head: 1, splash: 4.2, blast: 2.4, color: 0xff4d4d },
    rail: { name: 'Thunder Rail', kind: 'ranged', parts: ['Coil', 'Capacitor', 'Rails', 'Core'], dmg: 90, cooldown: 1.4, ammo: 12,
      speed: 170, gravity: 0, count: 1, spread: 0.0008, life: 1, head: 1.7, pierce: 3, color: 0xc77dff },
  };
  // A light breeze that carries gun smoke off across the field (blocks per second).
  GC.WIND = { x: 0.45, z: 0.2 };
  // Black-powder smoke banks: [radius, seconds it stays thick enough to hide behind].
  GC.SMOKE = { blunderbuss: [2.8, 7], rifle: [2.0, 6], rocket: [2.4, 7], explosion: [3.4, 8] };

  GC.WEAPON_ORDER = ['pickaxe', 'sword', 'bow', 'hammer', 'rifle', 'drill', 'blunderbuss', 'rocket', 'rail'];

  // Bot skill levels.
  GC.DIFFICULTY = {
    easy:   { label: 'Easy', reaction: 0.95, aimError: 0.12, turn: 3.2, vision: 30, fov: 1.9, fireDelay: 1.7,
      lead: 0, strafe: 0, jumpy: 0, headAim: 0, cover: 0, digSpeed: 0.8, think: 0.55, smartGear: 0 },
    medium: { label: 'Medium', reaction: 0.55, aimError: 0.065, turn: 5, vision: 40, fov: 2.2, fireDelay: 1.3,
      lead: 0.45, strafe: 0.35, jumpy: 0.05, headAim: 0, cover: 0, digSpeed: 0.9, think: 0.4, smartGear: 0.5 },
    hard:   { label: 'Hard', reaction: 0.3, aimError: 0.032, turn: 8, vision: 55, fov: 2.6, fireDelay: 1.08,
      lead: 0.85, strafe: 0.75, jumpy: 0.2, headAim: 0.3, cover: 0.3, digSpeed: 1, think: 0.28, smartGear: 0.8 },
    expert: { label: 'Expert', reaction: 0.15, aimError: 0.012, turn: 13, vision: 72, fov: 3.4, fireDelay: 1.0,
      lead: 1, strafe: 1, jumpy: 0.45, headAim: 0.8, cover: 0.8, digSpeed: 1.1, think: 0.18, smartGear: 1 },
  };

  GC.RULES = {
    duration: 20 * 60,
    overtime: 5 * 60,
    scoreLimit: 3,
    respawn: 6,
    carrierArmor: 0.45,
    spawnProtect: 2.5,
    plantTime: 4,
    defuseTime: 7,
    fuse: 30,
    plantedRespawn: 11, // defenders respawn slower while the cube ticks in their base
    cubeReturn: 30,
    cubeReset: 8,
    partRespawn: 15,
    dropTtl: 60,
    deathDrops: 4, // parts left behind on death: two per tier, highest tier first
    partRotate: 120, // seconds a spawner keeps offering the same part
    regenDelay: 6,
    regenRate: 12,
  };

  GC.TEAM_NAMES = ['Blue', 'Red'];
  GC.BOT_NAMES = [
    ['Bram', 'Juniper', 'Otto', 'Pixel'],
    ['Grimm', 'Vex', 'Mortar', 'Sable', 'Kragg'],
  ];

  GC.rng = function (seed) {
    let a = seed >>> 0 || 1;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  GC.clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
})((globalThis.GC = globalThis.GC || {}));
