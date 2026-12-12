// DOM heads-up display: score, objective, inventory, minimap, markers and overlays.
(function (GC) {
  'use strict';
  const { W, L, WEAPONS, WEAPON_ORDER } = GC;
  const $ = (id) => document.getElementById(id);
  const hex = (c) => '#' + c.toString(16).padStart(6, '0');
  const clock = (s) => {
    s = Math.max(0, Math.ceil(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const CAUSE = (c) => (WEAPONS[c] ? WEAPONS[c].name : c === 'cube' ? 'the Golden Cube' : c === 'fall' ? 'gravity' : c);
  const MAP_COLORS = [null, '#5f9a40', '#86603f', '#808084', '#68502f', '#3c7a30', '#b28c56', '#33343a',
    '#8c7870', '#3a5cc4', '#bc3e36', '#9ab8ff', '#ffa89c', '#d2c28c',
    '#b0503a', '#d06a42', '#6e4a44', '#4262be', '#b8423a', '#7f93c8', '#c88a80'];
  const SCALE = 2;

  class HUD {
    constructor() {
      this.map = $('minimap');
      this.showMap = false; // no minimap unless the console's "minimap" cheat turns it on
      this.map.style.display = 'none';
      this.map.width = W * SCALE;
      this.map.height = L * SCALE;
      this.terrain = document.createElement('canvas');
      this.terrain.width = this.map.width;
      this.terrain.height = this.map.height;
      this.cache = {};
    }

    /** Only touch the DOM when content changes. */
    set(id, html) {
      if (this.cache[id] === html) return;
      this.cache[id] = html;
      $(id).innerHTML = html;
    }

    load(game) {
      this.game = game;
      this.cache = {};
      this.feed = [];
      this.messages = [];
      this.hitT = 0;
      this.hurtT = 0;
      for (let x = 0; x < W; x++) for (let z = 0; z < L; z++) this.drawColumn(x, z);
      game.world.listeners.push((x, y, z) => this.drawColumn(x, z));
    }

    // Blue base sits at the bottom of the map.
    mx(x) { return (W - x) * SCALE; }
    mz(z) { return (L - z) * SCALE; }

    drawColumn(x, z) {
      const ctx = this.terrain.getContext('2d');
      const y = this.game.world.surface(x, z);
      const px = (W - 1 - x) * SCALE, py = (L - 1 - z) * SCALE;
      ctx.fillStyle = MAP_COLORS[this.game.world.get(x, y, z)] || '#000';
      ctx.fillRect(px, py, SCALE, SCALE);
      const shade = (y - GC.GROUND) * 0.07;
      ctx.fillStyle = shade > 0 ? `rgba(255,255,255,${Math.min(0.4, shade)})` : `rgba(0,0,0,${Math.min(0.5, -shade)})`;
      ctx.fillRect(px, py, SCALE, SCALE);
    }

    drawMap(viewer) {
      const game = this.game, ctx = this.map.getContext('2d');
      ctx.drawImage(this.terrain, 0, 0);
      const dot = (pos, color, r) => {
        ctx.fillStyle = color;
        ctx.fillRect(this.mx(pos.x) - r, this.mz(pos.z) - r, r * 2, r * 2);
      };
      for (const p of game.pickups) if (p.type === 'part') dot(p.pos, hex(WEAPONS[p.weapon].color), 1.5);
      for (const a of game.actors) {
        if (!a.alive || a === viewer) continue;
        // Enemies show up when they shoot, carry the cube, or a teammate is close.
        const spotted = a.team === viewer.team || game.cube.carrier === a || a.cooldown > 0.2 ||
          game.actors.some((f) => f.alive && f.team === viewer.team && GC.dist3(f.pos, a.pos) < 14);
        if (spotted) dot(a.pos, a.team === 0 ? '#4d7dff' : '#ff4a3c', 3);
      }
      const blink = game.cube.state === 'planted' && Math.floor(game.elapsed * 4) % 2;
      if (game.cube.state !== 'exploded') {
        dot(game.cube.pos, '#000', 5);
        dot(game.cube.pos, blink ? '#fff' : '#ffd23c', 4);
      }
      ctx.save();
      ctx.translate(this.mx(viewer.pos.x), this.mz(viewer.pos.z));
      ctx.rotate(-viewer.yaw + Math.PI);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#000';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(4.5, 5);
      ctx.lineTo(-4.5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    message(text, team) {
      this.messages.push({ text, team, t: 4 });
      if (this.messages.length > 4) this.messages.shift();
    }

    kill(victim, attacker, cause) {
      const name = (a) => `<b class="t${a.team}">${a.name}</b>`;
      const html = attacker && attacker !== victim
        ? `${name(attacker)} <i>${CAUSE(cause)}</i> ${name(victim)}`
        : `${name(victim)} <i>died to ${CAUSE(cause)}</i>`;
      this.feed.push({ html, t: 6 });
      if (this.feed.length > 5) this.feed.shift();
    }

    deathText(me, killer, cause) {
      const d = me.lastDrop;
      const got = d.dropped.map((it) => (it.weapon
        ? `${WEAPONS[it.weapon].name} ${WEAPONS[it.weapon].parts[it.index]}`
        : `${it.count} ${it.material}`));
      this.deathInfo = `<h2>${killer && killer !== me ? `${killer.name} got you` : 'You died'}</h2>
        <p>with ${CAUSE(cause)}</p>
        <p class="drop">${got.length ? 'Dropped here: ' + got.join(', ') : 'You had nothing to drop.'}</p>
        ${d.destroyed ? `<p class="lost">${d.destroyed} other item${d.destroyed > 1 ? 's were' : ' was'} destroyed.</p>` : ''}`;
    }

    objective(viewer) {
      const game = this.game, c = game.cube, mine = viewer.team;
      if (c.state === 'planted') {
        const t = `<b>${Math.ceil(c.fuse)}s</b>`;
        return c.team === mine ? `Cube planted! Defend it ${t}` : `<span class="warn">DEFUSE the cube at your base ${t}</span>`;
      }
      if (c.state === 'exploded') return 'Boom! The cube is reforming…';
      if (c.carrier === viewer) return 'You have the cube: plant it on the enemy target';
      if (c.carrier) {
        return c.carrier.team === mine ? `Escort ${c.carrier.name} to the enemy base`
          : `<span class="warn">${c.carrier.name} has the cube: stop them</span>`;
      }
      if (viewer.tier() === 0) return 'Gather weapon parts, then take the Golden Cube';
      return c.state === 'dropped' ? `Grab the dropped cube (returns in ${Math.ceil(c.timer)}s)` : 'Take the Golden Cube from the centre';
    }

    inventory(me) {
      const slots = WEAPON_ORDER.map((id, i) => {
        const w = WEAPONS[id];
        const owned = me.has(id), n = me.partCount(id);
        const pips = w.parts.map((name, k) => {
          const have = me.parts.has(id + ':' + k);
          return `<span class="pip${have ? ' on' : ''}" style="${have ? `background:${hex(w.color)}` : ''}">${name}</span>`;
        }).join('');
        const info = w.ammo !== undefined && owned ? `<em>${me.ammo[id]}</em>` : '';
        const cls = ['slot', owned ? 'owned' : n ? 'partial' : 'locked', me.weapon === id ? 'active' : ''].join(' ');
        return `<div class="${cls}"><kbd>${i + 1}</kbd><strong style="color:${hex(w.color)}">${w.name}</strong>${info}
          <div class="pips">${pips || '<span class="pip on">always yours</span>'}</div></div>`;
      }).join('');
      this.set('hotbar', slots);
      const brick = this.game.brick;
      const shown = brick && brick.stamp ? ['planks'] : GC.MATERIALS;
      const hint = !brick ? 'Q to switch · right-click to build'
        : `F wall · right-click block${brick.economy ? ' · R ammo' : ' · Q to switch'}`;
      this.set('materials', shown.map((m) =>
        `<span class="${me.material === m ? 'active' : ''}">${brick && m === 'planks' ? 'bricks' : m} <b>${me.blocks[m]}</b></span>`).join('') +
        `<small>${brick && brick.stamp ? 'F wall · right-click block' : hint}</small>`);
    }

    markers(viewer, camera) {
      const game = this.game, c = game.cube, list = [];
      const target = game.targetPad(viewer.team), home = game.world.bases[viewer.team].pad;
      if (c.state === 'carried') {
        if (c.carrier === viewer) list.push({ pos: target, label: 'PLANT', cls: 'gold', up: 1 });
        else list.push({ pos: c.carrier.pos, label: 'CUBE', cls: 't' + c.carrier.team, up: 2.7 });
      } else if (c.state !== 'exploded') {
        list.push({ pos: c.pos, label: c.state === 'planted' ? (c.team === viewer.team ? 'DEFEND' : 'DEFUSE') : 'CUBE', cls: 'gold', up: 1.4 });
      }
      if (c.carrier !== viewer) list.push({ pos: target, label: 'ENEMY', cls: 't' + (1 - viewer.team), up: 7 });
      list.push({ pos: home, label: 'HOME', cls: 't' + viewer.team, up: 3 });

      const w = window.innerWidth, h = window.innerHeight, v = new THREE.Vector3();
      camera.updateMatrixWorld();
      this.set('markers', list.map((m) => {
        v.set(m.pos.x, m.pos.y + m.up, m.pos.z).applyMatrix4(camera.matrixWorldInverse);
        const behind = v.z > 0;
        const dist = Math.round(GC.dist3(viewer.pos, m.pos));
        v.applyMatrix4(camera.projectionMatrix);
        let x = v.x, y = v.y;
        if (behind) { x = -x; y = -1; if (Math.abs(x) < 0.3) x = x < 0 ? -0.9 : 0.9; }
        x = GC.clamp(x, -0.92, 0.92);
        y = GC.clamp(y, -0.55, 0.78);
        return `<div class="marker ${m.cls}" style="left:${Math.round((x * 0.5 + 0.5) * w)}px;top:${Math.round((0.5 - y * 0.5) * h)}px">◆<span>${m.label} ${dist}m</span></div>`;
      }).join(''));
    }

    scoreboard() {
      const rows = (team) => this.game.actors.filter((a) => a.team === team)
        .sort((a, b) => b.kills - a.kills)
        .map((a) => `<tr><td>${a.name}</td><td>${a.difficulty ? GC.DIFFICULTY[a.difficulty].label : 'Human'}</td>
          <td>${a.kills}</td><td>${a.deaths}</td><td>${a.plants}</td><td>${a.defuses}</td></tr>`).join('');
      return [0, 1].map((t) => `<table><caption class="t${t}">${GC.TEAM_NAMES[t]} · ${this.game.score[t]}</caption>
        <tr><th>Player</th><th>Skill</th><th>K</th><th>D</th><th>Plants</th><th>Defuses</th></tr>${rows(t)}</table>`).join('');
    }

    update(dt, viewer, camera, showScores) {
      const game = this.game;
      this.set('score0', String(game.score[0]));
      this.set('score1', String(game.score[1]));
      this.set('timer', (game.overtime ? 'OT ' : '') + clock(game.time));
      this.set('limit', `first to ${game.opts.scoreLimit}`);
      this.set('objective', this.objective(viewer));

      for (const list of [this.feed, this.messages]) {
        for (let i = list.length - 1; i >= 0; i--) if ((list[i].t -= dt) <= 0) list.splice(i, 1);
      }
      this.set('feed', this.feed.map((f) => `<div>${f.html}</div>`).join(''));
      this.set('messages', this.messages.map((m) => `<div class="${m.team === null ? '' : 't' + m.team}">${m.text}</div>`).join(''));

      this.set('hpnum', String(Math.ceil(viewer.hp)));
      $('hpfill').style.width = `${Math.max(0, viewer.hp)}%`;
      this.inventory(viewer);
      this.map.style.display = this.showMap ? '' : 'none';
      if (this.showMap) this.drawMap(viewer);
      if (viewer.alive) this.markers(viewer, camera);
      else this.set('markers', '');

      this.hitT = Math.max(0, this.hitT - dt);
      this.hurtT = Math.max(0, this.hurtT - dt);
      $('hitmarker').style.opacity = this.hitT > 0 ? 1 : 0;
      $('vignette').style.opacity = Math.max(this.hurtT * 1.8, viewer.alive && viewer.hp < 35 ? 0.45 : 0);

      let prompt = '', progress = null;
      if (viewer.alive) {
        if (viewer.channel) {
          progress = viewer.channel.progress;
          prompt = viewer.channel.type === 'plant' ? 'Planting…' : 'Defusing…';
        } else if (game.cube.carrier === viewer && game.onPad(viewer)) prompt = 'Hold <kbd>E</kbd> to plant the cube';
        else if (game.brick && game.brick.bunker && game.cube.state === 'planted' && game.cube.team !== viewer.team &&
          GC.dist3(viewer.pos, game.cube.pos) < 3.5 && !game.brick.seesCube(viewer)) prompt = 'Dig until you can see the cube';
        else if (game.canDefuse(viewer)) prompt = 'Hold <kbd>E</kbd> to defuse';
        else if (game.cube.carrier === viewer) prompt = '<kbd>G</kbd> drop cube';
      }
      this.set('prompt', prompt);
      $('progress').style.display = progress === null ? 'none' : 'block';
      if (progress !== null) $('progressfill').style.width = `${progress * 100}%`;

      $('death').style.display = viewer.alive ? 'none' : 'flex';
      if (!viewer.alive) this.set('death', `${this.deathInfo || ''}<p class="count">Respawning in ${Math.ceil(viewer.respawnT)}</p>`);

      $('scores').style.display = showScores ? 'flex' : 'none';
      if (showScores) this.set('scores', this.scoreboard());
    }
  }

  GC.HUD = HUD;
})((globalThis.GC = globalThis.GC || {}));
