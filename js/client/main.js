// Menus, input and the main loop.
(function (GC) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const STEP = 1 / 60;

  const canvas = $('view');
  const renderer = new GC.Renderer(canvas);
  const hud = new GC.HUD();
  const audio = new GC.Audio();
  const footsteps = new GC.Footsteps({ jumps: true });
  GC.audio = audio; // reachable from the developer console
  const keys = new Set();
  const mouse = { left: false, right: false };

  let game = null;
  let state = 'menu'; // menu | playing | paused | over | console
  let timeScale = 1;
  const devConsole = new GC.DevConsole({
    game: () => game,
    newGame: (opts) => { newGame(opts); },
    timeScale: (v) => { if (v !== undefined) timeScale = v; return timeScale; },
    close: () => closeConsole(),
    hud,
  });

  function openConsole() {
    if (state !== 'playing' || demo) return;
    state = 'console';
    keys.clear();
    mouse.left = mouse.right = false;
    devConsole.open();
    document.exitPointerLock();
  }

  function closeConsole() {
    if (state !== 'console') return;
    devConsole.close();
    if (game.over) return;
    state = 'playing';
    keys.clear();
    lock();
  }
  let demo = false;
  let acc = 0, last = performance.now(), beepT = 0;

  const settings = { mode: 'stamp_bunker', ally: 'medium', enemy: 'medium', limit: '3', sens: '1' };
  for (const [id, m] of Object.entries(GC.MODES)) $('opt-mode').add(new Option(m.name, id));
  try { Object.assign(settings, JSON.parse(localStorage.getItem('guncraft') || '{}')); } catch { /* storage unavailable */ }
  // ?mode=castle opens straight into a mode.
  const asked = new URLSearchParams(location.search).get('mode');
  if (asked) settings.mode = asked;
  if (!GC.MODES[settings.mode]) settings.mode = 'stamp_bunker';
  const describe = () => { $('mode-blurb').textContent = GC.MODES[settings.mode].blurb; };
  describe();
  for (const key of Object.keys(settings)) {
    const el = $('opt-' + key);
    el.value = settings[key];
    el.addEventListener('input', () => {
      settings[key] = el.value;
      describe();
      try { localStorage.setItem('guncraft', JSON.stringify(settings)); } catch { /* ignore */ }
    });
  }

  function newGame(opts = {}) {
    game = new GC.Game(Object.assign({
      seed: Math.floor(Math.random() * 1e6),
      mode: settings.mode,
      allyDiff: settings.ally,
      enemyDiff: settings.enemy,
      scoreLimit: +settings.limit,
      humanPlayer: !demo,
    }, opts));
    renderer.load(game);
    hud.load(game);
    GC.current = game;
    acc = 0;
  }

  const viewer = () => game.player || game.actors[0];

  function showMenu(mode) {
    $('menu').style.display = mode ? 'flex' : 'none';
    document.body.dataset.mode = mode || 'playing';
    $('resume').style.display = mode === 'paused' ? '' : 'none';
    $('start').textContent = mode === 'menu' ? 'Start match' : 'New match';
    $('result').style.display = mode === 'over' ? 'block' : 'none';
  }

  function lock() {
    try {
      const p = canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    } catch { /* needs a click */ }
  }

  function play() {
    audio.unlock();
    state = 'playing';
    keys.clear();
    mouse.left = mouse.right = false;
    showMenu(null);
    lock();
  }

  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    showMenu('paused');
  }

  $('start').addEventListener('click', () => { demo = false; newGame(); play(); });
  $('resume').addEventListener('click', play);
  canvas.addEventListener('click', () => { if (state === 'playing' && !document.pointerLockElement) lock(); });
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && !demo) pause(); });
  window.addEventListener('blur', () => { keys.clear(); mouse.left = mouse.right = false; });

  document.addEventListener('mousemove', (e) => {
    if (state !== 'playing' || !document.pointerLockElement || !game.player || !game.player.alive) return;
    const s = 0.0022 * +settings.sens;
    game.player.yaw -= e.movementX * s;
    game.player.pitch = GC.clamp(game.player.pitch - e.movementY * s, -1.55, 1.55);
  });
  document.addEventListener('mousedown', (e) => {
    if (state !== 'playing' || !document.pointerLockElement) return;
    if (e.button === 0) mouse.left = true;
    if (e.button === 2) mouse.right = true;
    if (e.button === 1) { e.preventDefault(); buildWall(); }
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouse.left = false;
    if (e.button === 2) mouse.right = false;
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('wheel', (e) => {
    if (state !== 'playing' || !game.player) return;
    const p = game.player, owned = p.weapons();
    const i = owned.indexOf(p.weapon);
    p.weapon = owned[(i + (e.deltaY > 0 ? 1 : -1) + owned.length) % owned.length];
  }, { passive: true });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Backquote' && state === 'playing') { e.preventDefault(); openConsole(); return; }
    if (state !== 'playing') return;
    if (['Tab', 'Space', 'KeyW', 'KeyS', 'KeyD', 'KeyC', 'ControlLeft', 'ControlRight'].includes(e.code)) e.preventDefault();
    keys.add(e.code);
    const p = game.player;
    if (e.code === 'KeyM') audio.muted = !audio.muted;
    if (e.code === 'KeyP' || (e.code === 'Escape' && !document.pointerLockElement)) {
      document.exitPointerLock();
      pause();
    }
    if (!p || !p.alive) return;
    const n = /^Digit([1-9])$/.exec(e.code);
    if (n) {
      const id = GC.WEAPON_ORDER[+n[1] - 1];
      if (p.has(id)) p.weapon = id;
      else hud.message(`${GC.WEAPONS[id].name} needs ${GC.WEAPONS[id].parts.length} parts (${p.partCount(id)} found)`, null);
    }
    if (e.code === 'KeyQ') p.material = GC.MATERIALS[(GC.MATERIALS.indexOf(p.material) + 1) % 3];
    if (e.code === 'KeyG' && game.cube.carrier === p) game.dropCube();
    if (e.code === 'KeyF') buildWall();
    if (e.code === 'KeyR' && game.brick && game.brick.economy) {
      const id = game.brick.trade(p);
      hud.message(id ? `Traded ${GC.AMMO_PRICE} bricks for ${GC.WEAPONS[id].name} ammo`
        : `Needs ${GC.AMMO_PRICE} bricks and a gun that is low on ammo`, null);
    }
  });
  document.addEventListener('keyup', (e) => keys.delete(e.code));

  function buildWall() {
    const p = game.player;
    if (!game.brick || !p || !p.alive) return;
    if (!p.blockCount()) hud.message('Out of bricks', null);
    else game.brick.wall(p);
  }

  function applyInput() {
    const p = game.player;
    if (!p) return;
    const k = (c) => (keys.has(c) ? 1 : 0);
    p.input.forward = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown');
    p.input.strafe = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft');
    p.input.jump = keys.has('Space');
    p.input.sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    p.input.crouch = keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight');
    p.input.attack = mouse.left;
    p.input.dig = mouse.right; // right click always digs, so a bow or gun never leaves you stuck
    p.input.place = keys.has('KeyB');
    p.input.interact = keys.has('KeyE');
  }

  /** Sound options for something an actor does: yours is centred, anyone else's comes from them. */
  const from = (actor, me, own = 1, pos = actor.pos) =>
    (actor === me ? { by: actor.id, gain: own } : { by: actor.id, pos });

  function handleFootsteps() {
    const me = viewer();
    footsteps.update(game, STEP, (f) => {
      const opts = from(f.actor, me, 0.45);
      // Sprinting, walking and sneaking each have their own footfall; landings scale with the drop.
      const kind = f.kind !== 'step' ? f.kind : f.strength > 1 ? 'run' : f.strength < 0.5 ? 'sneak' : 'step';
      if (f.kind === 'land') opts.gain = (opts.gain === undefined ? 1 : opts.gain) * f.strength;
      audio.play(`${kind}:${GC.soundMaterial(f.block)}`, opts);
    });
  }

  function handleEvents() {
    const me = viewer();
    // Ears are at the player's head, even while the death camera hovers above.
    audio.setListener(me.eye(), me.yaw);
    for (const e of game.events) {
      switch (e.type) {
        case 'dig': {
          const at = { x: e.x + 0.5, y: e.y + 0.5, z: e.z + 0.5 };
          const material = GC.soundMaterial(game.world.get(e.x, e.y, e.z));
          // A pickaxe rings off stone and wood but only thuds into earth.
          const tool = e.actor.weapon === 'pickaxe' && !GC.hardMaterial(material) ? 'pickaxe:soft' : e.actor.weapon;
          audio.play('dig:' + tool, from(e.actor, me, 1, at));
          audio.play('block:' + material, from(e.actor, me, 1, at));
          break;
        }
        case 'break': {
          const color = [0, 0x5f9a40, 0x86603f, 0x808084, 0x68502f, 0x3c7a30, 0xb28c56, 0, 0x8c7870, 0, 0, 0, 0, 0xd2c28c,
            0xb0503a, 0xd06a42, 0x6e4a44, 0x3a5cc4, 0xbc3e36, 0x4a6ab0, 0xb05a50][e.block];
          const at = { x: e.x + 0.5, y: e.y + 0.5, z: e.z + 0.5 };
          renderer.burst(at, color, 8, 2.5, 0.13);
          audio.play('break:' + GC.soundMaterial(e.block), from(e.actor, me, 1, at));
          if (e.actor.weapon === 'drill') audio.ease('drill', e.actor.id); // the motor stops with the block
          break;
        }
        case 'place':
          audio.play('place:' + GC.soundMaterial(game.world.get(e.x, e.y, e.z)),
            from(e.actor, me, 1, { x: e.x + 0.5, y: e.y + 0.5, z: e.z + 0.5 }));
          break;
        case 'swing':
        case 'shoot':
          if (e.actor === me) renderer.swing = 1;
          if (e.type === 'shoot') renderer.muzzle(e.actor, e.weapon, e.actor === me);
          if (e.type === 'swing' && e.weapon === 'hammer') renderer.hammerWave(e.actor, e);
          audio.play('use:' + e.weapon, from(e.actor, me, 1, e.actor.eye()));
          break;
        case 'empty':
          if (e.actor === me) { audio.play('empty'); hud.message('Out of ammo: restock at your base or grab a matching part', null); }
          break;
        case 'hurt': {
          if (e.victim !== me) renderer.burst(e.victim.center(), 0xc81e1e, 6, 2, 0.1);
          const mine = e.attacker === me && e.victim !== me;
          // What hit them. You hear your own hits at full volume however far away they are.
          audio.play('hit:' + e.cause, { by: e.victim.id, pos: e.victim === me || mine ? undefined : e.victim.center() });
          if (e.victim === me) { hud.hurtT = 0.35; audio.play('hurt'); }
          if (mine) { hud.hitT = 0.15; audio.play('confirm'); }
          break;
        }
        case 'death':
          hud.kill(e.victim, e.attacker, e.cause);
          if (e.victim === me) hud.deathText(me, e.attacker, e.cause);
          break;
        case 'pickup':
          if (e.actor === me) {
            audio.play('pickup');
            if (e.item.type === 'part') {
              const w = GC.WEAPONS[e.item.weapon];
              hud.message(e.ammo ? `Ammo for ${w.name}` : `${w.name}: ${w.parts[e.item.index]} (${me.partCount(e.item.weapon)}/${w.parts.length})`, null);
            }
          }
          break;
        case 'assemble':
          if (e.actor === me) { audio.play('assemble'); hud.message(`${GC.WEAPONS[e.weapon].name.toUpperCase()} ASSEMBLED`, null); }
          break;
        case 'smash':
          renderer.smashFlash(e.pos, GC.WEAPONS.hammer.smash, e.cells);
          renderer.burst(e.pos, 0xbbaa99, 14, 3.5, 0.16);
          audio.play('smash', e.by === me.id ? { by: e.by } : { by: e.by, pos: e.pos });
          break;
        case 'impact':
          renderer.impact(e.pos, e.weapon);
          audio.play('wall:' + e.weapon, { by: e.by, pos: e.pos });
          break;
        case 'trail': renderer.trail(e.from, e.to, e.id); break;
        case 'explosion': renderer.explosion(e.pos, e.radius); audio.play('explosion', { by: `${e.pos.x},${e.pos.z}`, pos: e.pos }); break;
        case 'message': hud.message(e.text, e.team); break;
        case 'cube':
          if (e.what === 'plant') audio.play('alarm');
          else audio.play('cube');
          break;
        case 'over': finish(e.winner); break;
      }
    }
    game.events.length = 0;
  }

  function finish(winner) {
    state = 'over';
    const me = viewer();
    const title = winner === null ? 'Draw' : winner === me.team ? 'Victory!' : 'Defeat';
    $('result').innerHTML = `<h2>${title}</h2><p>Blue ${game.score[0]} – ${game.score[1]} Red</p><div class="board">${hud.scoreboard()}</div>`;
    showMenu('over');
    document.exitPointerLock();
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!game) return;
    if (state === 'playing') {
      acc += dt * timeScale;
      while (acc >= STEP && state === 'playing') {
        applyInput();
        game.update(STEP);
        handleEvents();
        handleFootsteps();
        acc -= STEP;
      }
      if (game.cube.state === 'planted' && (beepT -= dt) <= 0) {
        beepT = GC.clamp(game.cube.fuse / 20, 0.12, 1);
        audio.play('beep', { pos: game.cube.pos });
      }
    }
    devConsole.tick(dt);
    const me = viewer();
    audio.tick(game, me, state === 'playing');
    if (state === 'menu') {
      // Slow fly-over behind the menu.
      const t = now / 14000;
      renderer.camera.position.set(32 + Math.sin(t) * 38, 34, 56 + Math.cos(t) * 52);
      renderer.camera.lookAt(32, 8, 56);
      renderer.render(dt, null, 0);
      return;
    }
    renderer.setView(me);
    renderer.render(state === 'playing' ? dt : 0, me, me.team);
    hud.update(state === 'playing' ? dt : 0, me, renderer.camera, keys.has('Tab'));
  }

  // ?demo watches a bot play from its eyes.
  demo = new URLSearchParams(location.search).has('demo');
  newGame();
  if (demo) { state = 'playing'; showMenu(null); }
  else showMenu('menu');
  requestAnimationFrame(frame);
})((globalThis.GC = globalThis.GC || {}));
