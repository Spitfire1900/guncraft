// Developer console: press ~ (backquote) for debug commands and cheats. Type "help" for the list.
(function (GC) {
  'use strict';

  const WEAPON_IDS = () => GC.WEAPON_ORDER.filter((id) => GC.WEAPONS[id].parts.length);
  const fmt = (n) => (Math.round(n * 100) / 100).toString();

  class DevConsole {
    /** ctx: { game(), newGame(opts), timeScale(value?), close(), hud } */
    constructor(ctx) {
      this.ctx = ctx;
      this.history = [];
      this.cursor = 0;
      this.frozen = null; // bot brains parked by "freeze"
      this.isOpen = false;
      this.statsOn = false;
      this.fpsT = 0; this.frames = 0; this.fps = 0;

      const style = document.createElement('style');
      style.textContent = `
        #devconsole { position: fixed; left: 0; right: 0; top: 0; height: 42vh; display: none; flex-direction: column;
          background: rgba(10, 12, 20, .9); border-bottom: 2px solid var(--gold, #ffd23c); z-index: 50;
          font: 13px ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace; color: #dde; user-select: text; }
        #devconsole .log { flex: 1; overflow-y: auto; padding: 8px 12px; white-space: pre-wrap; }
        #devconsole .log .cmd { color: var(--gold, #ffd23c); }
        #devconsole .log .err { color: var(--red, #ff7b6e); }
        #devconsole .log .ok { color: #9fe39a; }
        #devconsole .row { display: flex; align-items: center; border-top: 1px solid rgba(255,255,255,.15); padding: 6px 12px; }
        #devconsole .row b { color: var(--gold, #ffd23c); margin-right: 8px; }
        #devconsole input { flex: 1; background: transparent; border: 0; outline: 0; color: #fff; font: inherit; }
        #devstats { position: fixed; left: 10px; top: 120px; z-index: 40; pointer-events: none; display: none;
          background: rgba(14, 16, 24, .72); border-radius: 4px; padding: 6px 9px; white-space: pre;
          font: 12px ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace; color: #dde; text-shadow: 1px 1px 2px #000; }`;
      document.head.appendChild(style);

      this.el = document.createElement('div');
      this.el.id = 'devconsole';
      this.el.innerHTML = '<div class="log"></div><div class="row"><b>&gt;</b><input spellcheck="false" autocomplete="off"></div>';
      document.body.appendChild(this.el);
      this.logEl = this.el.querySelector('.log');
      this.input = this.el.querySelector('input');
      this.statsEl = document.createElement('div');
      this.statsEl.id = 'devstats';
      document.body.appendChild(this.statsEl);

      this.input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.code === 'Backquote' || e.code === 'Escape') { e.preventDefault(); this.ctx.close(); return; }
        if (e.code === 'Enter') { this.submit(this.input.value); this.input.value = ''; }
        else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
          e.preventDefault();
          if (!this.history.length) return;
          this.cursor = GC.clamp(this.cursor + (e.code === 'ArrowUp' ? -1 : 1), 0, this.history.length);
          this.input.value = this.history[this.cursor] || '';
        } else if (e.code === 'Tab') { e.preventDefault(); this.complete(); }
      });
      this.input.addEventListener('keyup', (e) => e.stopPropagation());

      this.commands = this.buildCommands();
      this.print('Guncraft console. Type "help" for commands, Tab to complete, ~ or Esc to close.', 'ok');
    }

    open() {
      this.isOpen = true;
      this.el.style.display = 'flex';
      this.input.value = '';
      setTimeout(() => this.input.focus(), 0);
    }

    close() {
      this.isOpen = false;
      this.el.style.display = 'none';
      this.input.blur();
    }

    print(text, cls) {
      const line = document.createElement('div');
      if (cls) line.className = cls;
      line.textContent = text;
      this.logEl.appendChild(line);
      while (this.logEl.childNodes.length > 400) this.logEl.firstChild.remove();
      this.logEl.scrollTop = this.logEl.scrollHeight;
    }

    submit(text) {
      text = text.trim();
      if (!text) return;
      this.history.push(text);
      if (this.history.length > 100) this.history.shift();
      this.cursor = this.history.length;
      this.print('> ' + text, 'cmd');
      const [name, ...args] = text.split(/\s+/);
      const cmd = this.commands[name.toLowerCase()];
      if (!cmd) { this.print(`Unknown command "${name}". Try "help".`, 'err'); return; }
      try {
        const out = cmd.run(args);
        if (out) this.print(out, 'ok');
      } catch (err) {
        this.print(err.message || String(err), 'err');
      }
    }

    complete() {
      const parts = this.input.value.split(/\s+/);
      let pool;
      if (parts.length <= 1) pool = Object.keys(this.commands);
      else {
        const cmd = this.commands[parts[0].toLowerCase()];
        pool = cmd && cmd.complete ? cmd.complete() : [];
      }
      const word = parts[parts.length - 1].toLowerCase();
      const hits = pool.filter((p) => p.toLowerCase().startsWith(word));
      if (hits.length === 1) {
        parts[parts.length - 1] = hits[0];
        this.input.value = parts.join(' ') + ' ';
      } else if (hits.length > 1) {
        this.print(hits.join('  '));
        let pre = hits[0];
        for (const h of hits) while (!h.toLowerCase().startsWith(pre.toLowerCase())) pre = pre.slice(0, -1);
        parts[parts.length - 1] = pre;
        this.input.value = parts.join(' ');
      }
    }

    /** Called every frame: keeps the stats overlay current. */
    tick(dt) {
      this.frames++;
      if ((this.fpsT += dt) >= 0.5) { this.fps = this.frames / this.fpsT; this.frames = 0; this.fpsT = 0; }
      this.statsEl.style.display = this.statsOn ? 'block' : 'none';
      if (!this.statsOn) return;
      const g = this.ctx.game(), p = g && (g.player || g.actors[0]);
      if (!p) return;
      const on = Object.entries(p.cheats).filter(([, v]) => v).map(([k, v]) => (v === true ? k : `${k}×${v}`));
      const epoch = Math.floor(g.elapsed / GC.RULES.partRotate);
      this.statsEl.textContent = [
        `fps ${this.fps.toFixed(0)}  timescale ${fmt(this.ctx.timeScale())}`,
        `pos ${fmt(p.pos.x)} ${fmt(p.pos.y)} ${fmt(p.pos.z)}  yaw ${fmt(p.yaw)} pitch ${fmt(p.pitch)}`,
        `hp ${Math.ceil(p.hp)}  weapon ${p.weapon}  ground ${p.onGround}`,
        `elapsed ${fmt(g.elapsed)}s  part rotation #${epoch} in ${fmt(GC.RULES.partRotate - (g.elapsed % GC.RULES.partRotate))}s`,
        `actors ${g.actors.filter((a) => a.alive).length}/${g.actors.length} alive  pickups ${g.pickups.length}  projectiles ${g.projectiles.length}`,
        `bots ${this.frozen ? 'frozen' : 'thinking'}  cheats ${on.join(' ') || 'none'}`,
      ].join('\n');
    }

    // ------------------------------------------------------------ commands

    buildCommands() {
      const game = () => {
        const g = this.ctx.game();
        if (!g) throw new Error('No match running.');
        return g;
      };
      const me = () => {
        const p = game().player;
        if (!p) throw new Error('No player in this match (demo mode).');
        return p;
      };
      const weaponArg = (id) => {
        if (!id) throw new Error('Name a weapon: ' + WEAPON_IDS().join(', '));
        id = id.toLowerCase();
        if (!GC.WEAPONS[id] || !GC.WEAPONS[id].parts.length) throw new Error(`No weapon "${id}". Weapons: ${WEAPON_IDS().join(', ')}`);
        return id;
      };
      const actorsBy = (who) => {
        const g = game(), p = g.player;
        who = (who || 'me').toLowerCase();
        if (who === 'me') return [me()];
        if (who === 'all') return g.actors.filter((a) => a !== p);
        if (who === 'enemies') return g.actors.filter((a) => p ? a.team !== p.team : a.team === 1);
        if (who === 'allies') return g.actors.filter((a) => a !== p && p && a.team === p.team);
        const hit = g.actors.filter((a) => a.name.toLowerCase().startsWith(who));
        if (!hit.length) throw new Error(`Nobody called "${who}". Try: ${g.actors.map((a) => a.name.split(' ')[0]).join(', ')}`);
        return hit;
      };
      const toggle = (key, label, value = true) => {
        const p = me();
        p.cheats[key] = p.cheats[key] ? false : value;
        return `${label} ${p.cheats[key] ? 'ON' : 'OFF'}`;
      };
      const names = () => game().actors.map((a) => a.name.split(' ')[0].toLowerCase());
      const give = (p, id) => {
        GC.WEAPONS[id].parts.forEach((_, index) => game().collect(p, { type: 'part', weapon: id, index }));
        if (GC.WEAPONS[id].ammo) p.ammo[id] = GC.WEAPONS[id].ammo;
      };

      const C = {};
      const def = (name, usage, about, run, complete) => { C[name] = { usage, about, run, complete }; };

      def('help', 'help [command]', 'List commands, or explain one.', ([name]) => {
        if (name) {
          const c = C[name.toLowerCase()];
          if (!c) throw new Error(`No command "${name}".`);
          return `${c.usage}\n  ${c.about}`;
        }
        const width = Math.max(...Object.values(C).map((c) => c.usage.length));
        return Object.values(C).map((c) => `${c.usage.padEnd(width)}  ${c.about}`).join('\n');
      }, () => Object.keys(C));
      def('clear', 'clear', 'Clear the console.', () => { this.logEl.innerHTML = ''; });

      // Cheats.
      def('give', 'give <weapon|all>', 'Assemble a weapon (or every weapon) with full ammo.', ([w]) => {
        const p = me();
        const ids = w && w.toLowerCase() === 'all' ? WEAPON_IDS() : [weaponArg(w)];
        for (const id of ids) give(p, id);
        p.weapon = ids[ids.length - 1];
        return `Gave ${ids.map((id) => GC.WEAPONS[id].name).join(', ')}`;
      }, () => ['all', ...WEAPON_IDS()]);
      def('part', 'part <weapon> <index>', 'Pick up a single weapon part (index from 0).', ([w, i]) => {
        const id = weaponArg(w), n = GC.WEAPONS[id].parts.length, index = +i;
        if (!(index >= 0 && index < n)) throw new Error(`${GC.WEAPONS[id].name} parts: ${GC.WEAPONS[id].parts.map((x, k) => `${k}=${x}`).join(', ')}`);
        game().collect(me(), { type: 'part', weapon: id, index });
        return `Picked up ${GC.WEAPONS[id].name} ${GC.WEAPONS[id].parts[index]} (${me().partCount(id)}/${n})`;
      }, () => WEAPON_IDS());
      def('ammo', 'ammo', 'Refill every assembled weapon.', () => {
        const p = me();
        for (const id of WEAPON_IDS()) if (p.has(id) && GC.WEAPONS[id].ammo) p.ammo[id] = GC.WEAPONS[id].ammo;
        return 'Ammo refilled';
      });
      def('blocks', 'blocks [n]', 'Set every block type you carry to n (default the max stack).', ([n]) => {
        const p = me(), v = GC.clamp(n === undefined ? GC.MAX_STACK : +n || 0, 0, GC.MAX_STACK);
        for (const m of GC.MATERIALS) p.blocks[m] = v;
        return `${v} of each block`;
      });
      def('heal', 'heal', 'Restore full health.', () => { me().hp = 100; return 'Healed'; });
      def('god', 'god', 'Toggle invulnerability.', () => toggle('god', 'God mode'));
      def('fly', 'fly', 'Toggle noclip flight (Space up, C down, Shift fast).', () => toggle('fly', 'Fly / noclip'));
      def('noclip', 'noclip', 'Same as fly.', () => toggle('fly', 'Fly / noclip'));
      def('infammo', 'infammo', 'Toggle infinite ammo.', () => toggle('ammo', 'Infinite ammo'));
      def('instadig', 'instadig', 'Toggle breaking blocks instantly.', () => toggle('dig', 'Instant dig'));
      def('speed', 'speed <x>', 'Movement speed multiplier (1 = normal).', ([x]) => {
        const v = +x;
        if (!(v > 0 && v <= 10)) throw new Error('Give a multiplier between 0 and 10.');
        me().cheats.speed = v === 1 ? 0 : v;
        return `Speed ×${v}`;
      });
      def('kill', 'kill [me|all|enemies|allies|<name>]', 'Kill actors (default yourself).', ([who]) => {
        const g = game(), list = actorsBy(who).filter((a) => a.alive);
        for (const a of list) g.kill(a, null, 'console');
        return `Killed ${list.length}`;
      }, () => ['me', 'all', 'enemies', 'allies', ...names()]);
      def('tp', 'tp <x> <y> <z> | tp <base|enemybase|cube|name>', 'Teleport yourself.', (args) => {
        const g = game(), p = me();
        let to;
        if (args.length >= 3) to = { x: +args[0], y: +args[1], z: +args[2] };
        else if (args.length === 2) {
          const x = +args[0], z = +args[1];
          to = { x, y: g.world.surface(Math.floor(x), Math.floor(z)) + 1, z };
        } else {
          const where = (args[0] || '').toLowerCase();
          if (where === 'base' || where === 'enemybase') {
            const team = where === 'base' ? p.team : 1 - p.team, pad = g.world.bases[team].pad;
            to = { x: pad.x + 3, y: g.world.surface(Math.floor(pad.x + 3), Math.floor(pad.z)) + 1, z: pad.z };
          } else if (where === 'cube') to = { x: g.cube.pos.x + 1.5, y: g.cube.pos.y, z: g.cube.pos.z };
          else {
            const a = actorsBy(where)[0];
            to = { x: a.pos.x + 1.5, y: a.pos.y, z: a.pos.z };
          }
        }
        if (![to.x, to.y, to.z].every(Number.isFinite)) throw new Error('Usage: tp <x> <y> <z>, tp <x> <z>, or tp base|enemybase|cube|<name>');
        Object.assign(p.pos, to);
        p.vel.x = p.vel.y = p.vel.z = 0;
        return `Teleported to ${fmt(to.x)} ${fmt(to.y)} ${fmt(to.z)}`;
      }, () => ['base', 'enemybase', 'cube', ...names()]);
      def('cube', 'cube', 'Take the Golden Cube.', () => {
        const g = game(), p = me(), c = g.cube;
        if (c.state === 'exploded' || c.state === 'planted') throw new Error(`The cube is ${c.state}.`);
        if (c.carrier && c.carrier !== p) c.carrier = null;
        c.state = 'carried';
        c.carrier = p;
        return 'You have the Golden Cube';
      });

      // Match control.
      def('score', 'score <blue> <red>', 'Set the score.', ([a, b]) => {
        const g = game();
        if (!Number.isFinite(+a) || !Number.isFinite(+b)) throw new Error('Usage: score <blue> <red>');
        g.score[0] = +a; g.score[1] = +b;
        return `Score ${a}–${b}`;
      });
      def('win', 'win [blue|red|draw]', 'End the match now (default: your team wins).', ([t]) => {
        const g = game();
        const team = t === 'blue' ? 0 : t === 'red' ? 1 : t === 'draw' ? null : (g.player ? g.player.team : 0);
        this.ctx.close();
        g.finish(team);
        return '';
      }, () => ['blue', 'red', 'draw']);
      def('skip', 'skip <seconds>', 'Jump the match clock forward (parts rotate on schedule).', ([s]) => {
        const g = game(), v = +s;
        if (!(v > 0)) throw new Error('Usage: skip <seconds>');
        g.elapsed += v;
        g.time -= v;
        return `Skipped ${v}s (elapsed ${fmt(g.elapsed)}s)`;
      });
      def('rotate', 'rotate', 'Rotate every spawner to a new part now.', () => {
        const g = game();
        g.elapsed = (Math.floor(g.elapsed / GC.RULES.partRotate) + 1) * GC.RULES.partRotate;
        g.rotateParts();
        return 'Spawner parts rotated';
      });
      def('spawners', 'spawners [weapon]', 'List spawners: weapon, part on offer and position.', ([w]) => {
        const g = game(), id = w ? weaponArg(w) : null;
        const p = g.player;
        return g.spawners.filter((s) => !id || s.weapon === id).map((s) => {
          const d = p ? `  ${fmt(Math.hypot(s.x - p.pos.x, s.z - p.pos.z))}m away` : '';
          return `${s.weapon.padEnd(12)} ${GC.WEAPONS[s.weapon].parts[s.index].padEnd(10)} ${s.pickup ? 'ready  ' : 'taken  '} ${fmt(s.x)} ${fmt(s.y)} ${fmt(s.z)}${d}`;
        }).join('\n');
      }, () => WEAPON_IDS());
      def('freeze', 'freeze', 'Toggle the bots thinking (frozen bots stand still).', () => {
        const g = game();
        if (this.frozen && this.frozen.game === g) {
          g.brains.push(...this.frozen.brains);
          this.frozen = null;
          return 'Bots unfrozen';
        }
        this.frozen = { game: g, brains: g.brains.splice(0) };
        for (const a of g.actors) if (a !== g.player) Object.assign(a.input, { forward: 0, strafe: 0, jump: false, attack: false, dig: false, place: false, interact: false, mineCell: null });
        return 'Bots frozen';
      });
      def('timescale', 'timescale <x>', 'Game speed (0.1 to 8; 1 = normal).', ([x]) => {
        const v = +x;
        if (!(v >= 0.1 && v <= 8)) throw new Error('Give a value from 0.1 to 8.');
        this.ctx.timeScale(v);
        return `Time scale ${v}`;
      });
      def('restart', 'restart [seed] [mode]', 'Start a new match, optionally on a given map seed and mode.', ([seed, mode]) => {
        if (mode && !GC.MODES[mode]) throw new Error(`Modes: ${Object.keys(GC.MODES).join(', ')}`);
        const opts = {};
        if (seed !== undefined && seed !== '-') opts.seed = +seed;
        if (mode) opts.mode = mode;
        this.frozen = null;
        this.ctx.newGame(opts);
        return `New match, seed ${this.ctx.game().opts.seed}, mode ${this.ctx.game().opts.mode}`;
      }, () => Object.keys(GC.MODES));

      // Debug info.
      def('minimap', 'minimap', 'Toggle the minimap (off by default).', () => {
        const hud = this.ctx.hud;
        if (!hud) throw new Error('No HUD.');
        hud.showMap = !hud.showMap;
        return `Minimap ${hud.showMap ? 'ON' : 'OFF'}`;
      });
      def('stats', 'stats', 'Toggle the debug overlay (fps, position, timers, counts).', () => {
        this.statsOn = !this.statsOn;
        return `Stats overlay ${this.statsOn ? 'ON' : 'OFF'}`;
      });
      def('pos', 'pos', 'Print your position and view angles.', () => {
        const p = me();
        return `pos ${fmt(p.pos.x)} ${fmt(p.pos.y)} ${fmt(p.pos.z)}  yaw ${fmt(p.yaw)}  pitch ${fmt(p.pitch)}`;
      });
      def('seed', 'seed', 'Print the map seed and mode.', () => `seed ${game().opts.seed}, mode ${game().opts.mode}`);
      def('modes', 'modes', 'List game modes.', () => Object.entries(GC.MODES).map(([id, m]) => `${id.padEnd(14)} ${m.name}`).join('\n'));
      def('who', 'who', 'List every actor: team, health, weapon, kills/deaths.', () =>
        game().actors.map((a) => `${(a.team ? 'RED ' : 'BLUE').padEnd(5)} ${a.name.padEnd(16)} ${a.alive ? `hp ${String(Math.ceil(a.hp)).padStart(3)}` : 'dead  '}  ${a.weapon.padEnd(12)} ${a.kills}/${a.deaths}`).join('\n'));
      return C;
    }
  }

  GC.DevConsole = DevConsole;
})((globalThis.GC = globalThis.GC || {}));
