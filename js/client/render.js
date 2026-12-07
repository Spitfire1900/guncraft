// Three.js view of a Game: chunk meshes, characters, items, effects and the first-person hand.
(function (GC) {
  'use strict';
  const { W, H, L, WEAPONS } = GC;
  const CHUNK = 16;

  // Face corners with outward normal; two tangent axes drive ambient occlusion.
  const DIRS = [
    { n: [1, 0, 0], shade: 0.8, face: 1, c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { n: [-1, 0, 0], shade: 0.8, face: 1, c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { n: [0, 1, 0], shade: 1.0, face: 0, c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { n: [0, -1, 0], shade: 0.5, face: 2, c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], shade: 0.68, face: 1, c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { n: [0, 0, -1], shade: 0.68, face: 1, c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
  ];
  const UV = [[0, 0], [1, 0], [1, 1], [0, 1]];

  class Renderer {
    constructor(canvas) {
      const M = GC.models;
      THREE.ColorManagement.enabled = false;
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
      this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      this.renderer.autoClear = false;

      this.atlas = M.makeAtlas();
      const tex = new THREE.CanvasTexture(this.atlas);
      tex.magFilter = tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      this.chunkMat = new THREE.MeshBasicMaterial({ map: tex, vertexColors: true });

      this.camera = new THREE.PerspectiveCamera(78, 1, 0.08, 220);
      this.camera.rotation.order = 'YXZ';
      this.handScene = new THREE.Scene();
      this.handCamera = new THREE.PerspectiveCamera(60, 1, 0.02, 10);
      this.handScene.add(new THREE.AmbientLight(0xffffff, 2.2));
      const handSun = new THREE.DirectionalLight(0xffffff, 1.2);
      handSun.position.set(1, 2, 1);
      this.handScene.add(handSun);
      this.hand = new THREE.Group();
      this.hand.scale.setScalar(0.65);
      this.handScene.add(this.hand);

      window.addEventListener('resize', () => this.resize());
      this.resize();
    }

    resize() {
      const w = window.innerWidth, h = window.innerHeight;
      this.renderer.setSize(w, h);
      for (const c of [this.camera, this.handCamera]) {
        c.aspect = w / h;
        c.updateProjectionMatrix();
      }
    }

    /** Build a fresh scene for a new match. */
    load(game) {
      this.game = game;
      if (this.scene) this.scene.traverse((o) => this.release(o));
      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x8ec9f0);
      this.scene.fog = new THREE.Fog(0x8ec9f0, 55, 130);
      this.scene.add(new THREE.AmbientLight(0xffffff, 2.0));
      const sun = new THREE.DirectionalLight(0xffffff, 1.3);
      sun.position.set(0.5, 1, 0.3);
      this.scene.add(sun);

      this.chunks = new Map();
      this.dirty = new Set();
      for (let cx = 0; cx < W / CHUNK; cx++)
        for (let cz = 0; cz < L / CHUNK; cz++) this.dirty.add(cx + ',' + cz);
      game.world.listeners.push((x, y, z) => {
        for (const dx of [-1, 0, 1])
          for (const dz of [-1, 0, 1]) {
            const cx = Math.floor((x + dx) / CHUNK), cz = Math.floor((z + dz) / CHUNK);
            if (cx >= 0 && cz >= 0 && cx < W / CHUNK && cz < L / CHUNK) this.dirty.add(cx + ',' + cz);
          }
      });
      this.rebuild(Infinity);
      this.buildWalls();

      this.avatars = new Map();
      for (const a of game.actors) this.addAvatar(a);
      this.pickupMeshes = new Map();
      this.projectileMeshes = new Map();
      this.particles = [];
      this.effects = [];

      this.cubeGroup = new THREE.Group();
      this.cubeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7),
        new THREE.MeshLambertMaterial({ color: 0xffd23c, emissive: 0x7a5200 }));
      this.cubeMesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(this.cubeMesh.geometry),
        new THREE.LineBasicMaterial({ color: 0xfff6c0 })));
      this.cubeBeam = this.beam(0xffd23c, 0.16, 30, 0.4);
      this.cubeGroup.add(this.cubeMesh, this.cubeBeam);
      this.scene.add(this.cubeGroup);

      // Beacons over the two target pads.
      for (const base of game.world.bases) {
        const b = this.beam(base.team === 0 ? 0x5c8cff : 0xff6a5c, 0.09, 24, 0.28);
        b.position.set(base.pad.x, base.pad.y + 12, base.pad.z);
        this.scene.add(b);
      }

      this.highlight = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.005, 1.005, 1.005)),
        new THREE.LineBasicMaterial({ color: 0x111111 }));
      this.crack = new THREE.Mesh(new THREE.BoxGeometry(1.01, 1.01, 1.01),
        new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, depthWrite: false }));
      this.scene.add(this.highlight, this.crack);
      this.handWeapon = null;
      this.swing = 0;
      this.bob = 0;
    }

    /** Free GPU resources owned by one object (box geometry and materials are shared and kept). */
    release(o) {
      if (o.geometry && o.geometry.type !== 'BoxGeometry') o.geometry.dispose();
      if (o.isSprite) { o.material.map.dispose(); o.material.dispose(); }
    }

    beam(color, radius, height, opacity) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 6, 1, true),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
      m.position.y = height / 2;
      return m;
    }

    buildWalls() {
      const mat = new THREE.MeshBasicMaterial({ color: 0x4a4f5c, side: THREE.DoubleSide });
      const top = new THREE.MeshBasicMaterial({ color: 0x31343d });
      const height = GC.GROUND + 7;
      for (const [w, d, x, z] of [[W + 2, 1, W / 2, -0.5], [W + 2, 1, W / 2, L + 0.5], [1, L, -0.5, L / 2], [1, L, W + 0.5, L / 2]]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, height, d), [mat, mat, top, mat, mat, mat]);
        m.position.set(x, height / 2, z);
        this.scene.add(m);
      }
    }

    buildChunk(cx, cz) {
      const world = this.game.world, M = GC.models;
      const pos = [], uv = [], col = [], index = [];
      for (let x = cx * CHUNK; x < (cx + 1) * CHUNK; x++)
        for (let z = cz * CHUNK; z < (cz + 1) * CHUNK; z++)
          for (let y = 0; y < H; y++) {
            const id = world.get(x, y, z);
            if (!id) continue;
            for (const d of DIRS) {
              const [nx, ny, nz] = d.n;
              if (world.get(x + nx, y + ny, z + nz)) continue;
              const tile = M.FACES[id][d.face];
              const base = pos.length / 3;
              const ao = [];
              // Underground faces are darker.
              const depth = GC.clamp(1 - (GC.GROUND - (y + ny)) * 0.07, 0.45, 1);
              d.c.forEach((c, i) => {
                pos.push(x + c[0], y + c[1], z + c[2]);
                uv.push((tile + 0.002 + UV[i][0] * 0.996) / M.TILES, 0.002 + UV[i][1] * 0.996);
                const o = [x + nx, y + ny, z + nz];
                const axes = [0, 1, 2].filter((k) => d.n[k] === 0);
                const s1 = o.slice(), s2 = o.slice(), cr = o.slice();
                s1[axes[0]] += c[axes[0]] * 2 - 1;
                s2[axes[1]] += c[axes[1]] * 2 - 1;
                cr[axes[0]] += c[axes[0]] * 2 - 1;
                cr[axes[1]] += c[axes[1]] * 2 - 1;
                const a = world.solid(...s1) ? 1 : 0, b = world.solid(...s2) ? 1 : 0;
                const k = a && b ? 3 : a + b + (world.solid(...cr) ? 1 : 0);
                ao.push(k);
                const l = d.shade * (1 - k * 0.14) * depth;
                col.push(l, l, l);
              });
              if (ao[0] + ao[2] <= ao[1] + ao[3]) index.push(base, base + 1, base + 2, base, base + 2, base + 3);
              else index.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
            }
          }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(index);
      return g;
    }

    rebuild(limit) {
      for (const key of this.dirty) {
        if (limit-- <= 0) break;
        this.dirty.delete(key);
        const geometry = this.buildChunk(...key.split(',').map(Number));
        let mesh = this.chunks.get(key);
        if (mesh) {
          mesh.geometry.dispose();
          mesh.geometry = geometry;
        } else {
          mesh = new THREE.Mesh(geometry, this.chunkMat);
          this.chunks.set(key, mesh);
          this.scene.add(mesh);
        }
      }
    }

    addAvatar(a) {
      const M = GC.models;
      const av = M.humanoid(a.team);
      av.tag = M.textSprite((ctx, hp) => {
        ctx.font = 'bold 26px monospace';
        ctx.textAlign = 'center';
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#000';
        const label = a.difficulty ? `${a.name} · ${GC.DIFFICULTY[a.difficulty].label}` : a.name;
        ctx.strokeText(label, 128, 28);
        ctx.fillStyle = a.team === 0 ? '#9fc0ff' : '#ffb0a8';
        ctx.fillText(label, 128, 28);
        ctx.fillStyle = '#000';
        ctx.fillRect(64, 40, 128, 10);
        ctx.fillStyle = hp > 50 ? '#6ee05a' : hp > 25 ? '#ffcc33' : '#ff5040';
        ctx.fillRect(66, 42, (124 * Math.max(0, hp)) / 100, 6);
      }, 256, 56, 0.42);
      av.tag.position.y = 2.15;
      av.tagHp = null;
      av.root.add(av.tag);
      this.scene.add(av.root);
      this.avatars.set(a.id, av);
    }

    updateAvatars(dt, viewer, viewTeam) {
      const camPos = this.camera.position;
      for (const a of this.game.actors) {
        const av = this.avatars.get(a.id);
        av.root.visible = a.alive && a !== viewer;
        if (!av.root.visible) continue;
        av.root.position.set(a.pos.x, a.pos.y, a.pos.z);
        av.root.rotation.y = a.yaw;
        av.head.rotation.x = a.pitch;
        const speed = Math.hypot(a.vel.x, a.vel.z);
        av.phase += dt * speed * 2.2;
        const swing = Math.sin(av.phase) * Math.min(1, speed / 4) * 0.8;
        av.legL.rotation.x = swing;
        av.legR.rotation.x = -swing;
        av.armL.rotation.x = -swing;
        const ranged = WEAPONS[a.weapon].kind === 'ranged';
        av.armR.rotation.x = ranged ? Math.PI / 2 + a.pitch : 0.5 + (a.mining || a.input.attack ? Math.sin(this.game.elapsed * 16) * 0.7 : swing * 0.6);
        if (av.weapon !== a.weapon) {
          av.hand.clear();
          const w = GC.models.weapon(a.weapon);
          av.hand.add(w);
          av.weapon = a.weapon;
        }
        av.hand.rotation.x = ranged ? -Math.PI / 2 : 0;
        av.cube.visible = this.game.cube.carrier === a;
        const flash = a.protectT > 0 && Math.floor(this.game.elapsed * 8) % 2 === 0;
        av.head.visible = !flash;
        // Friendly tags are always readable; enemy tags only when actually in sight.
        const d = camPos.distanceTo(av.root.position);
        const friend = a.team === viewTeam;
        av.tag.material.depthTest = !friend;
        av.tag.visible = friend ? d < 80 : d < 35;
        const hp = Math.ceil(a.hp / 4) * 4;
        if (av.tagHp !== hp) { av.tagHp = hp; av.tag.userData.redraw(hp); }
      }
    }

    updatePickups(dt) {
      const M = GC.models, live = new Set();
      for (const p of this.game.pickups) {
        live.add(p.id);
        let m = this.pickupMeshes.get(p.id);
        if (!m) {
          const group = new THREE.Group();
          const spin = new THREE.Group();
          group.add(spin);
          let label = null;
          if (p.type === 'part') {
            const w = WEAPONS[p.weapon];
            const n = w.parts.length;
            M.box(spin, 0.34, 0.34, 0.34, w.color, 0, 0, 0);
            const icon = M.weapon(p.weapon);
            icon.scale.setScalar(0.55);
            icon.rotation.y = Math.PI / 2;
            icon.position.set(0, 0.32, 0);
            spin.add(icon);
            label = M.textSprite((ctx) => {
              ctx.textAlign = 'center';
              ctx.lineWidth = 5;
              ctx.strokeStyle = '#000';
              ctx.fillStyle = '#fff';
              ctx.font = 'bold 24px monospace';
              for (const [text, y] of [[`${w.name}`, 24], [`${w.parts[p.index]} (${n} parts)`, 50]]) {
                ctx.strokeText(text, 160, y);
                ctx.fillText(text, 160, y);
              }
            }, 320, 60, 0.4);
            label.userData.redraw();
            label.position.y = 1.15;
            group.add(label);
            if (n > 2) {
              const b = this.beam(w.color, n === 4 ? 0.07 : 0.035, n === 4 ? 18 : 6, 0.35);
              group.add(b);
            }
          } else {
            M.box(spin, 0.3, 0.3, 0.3, 0x86603f, -0.06, 0, 0);
            M.box(spin, 0.2, 0.2, 0.2, 0x808084, 0.16, 0.08, 0.05);
          }
          this.scene.add(group);
          m = { group, spin, label };
          this.pickupMeshes.set(p.id, m);
        }
        m.group.position.set(p.pos.x, p.pos.y, p.pos.z);
        m.spin.position.y = 0.45 + Math.sin(this.game.elapsed * 3 + p.id) * 0.08;
        m.spin.rotation.y += dt * 2;
        if (m.label) m.label.visible = this.camera.position.distanceTo(m.group.position) < 11;
      }
      for (const [id, m] of this.pickupMeshes) {
        if (!live.has(id)) { m.group.traverse((o) => this.release(o)); this.scene.remove(m.group); this.pickupMeshes.delete(id); }
      }
    }

    updateProjectiles() {
      const M = GC.models, live = new Set();
      for (const p of this.game.projectiles) {
        live.add(p.id);
        let m = this.projectileMeshes.get(p.id);
        if (!m) {
          m = new THREE.Group();
          if (p.type === 'rocket') {
            M.box(m, 0.18, 0.18, 0.5, 0x555f40, 0, 0, 0);
            M.box(m, 0.14, 0.14, 0.25, 0xffa020, 0, 0, 0.34);
          } else if (p.type === 'blunderbuss') M.box(m, 0.07, 0.07, 0.07, 0xffd080, 0, 0, 0);
          else if (p.type === 'rail') M.box(m, 0.1, 0.1, 0.9, 0xe0b0ff, 0, 0, 0);
          else {
            M.box(m, 0.045, 0.045, 0.7, 0xcaa472, 0, 0, 0);
            M.box(m, 0.1, 0.1, 0.1, p.type === 'bow' ? 0xeeeeee : 0x35c9c0, 0, 0, 0.32);
          }
          this.scene.add(m);
          this.projectileMeshes.set(p.id, m);
        }
        m.position.set(p.pos.x, p.pos.y, p.pos.z);
        m.lookAt(p.pos.x - p.vel.x, p.pos.y - p.vel.y, p.pos.z - p.vel.z);
        if (p.type === 'rocket' && Math.random() < 0.6) this.burst(p.pos, 0x999999, 1, 0.6, 0.12);
      }
      for (const [id, m] of this.projectileMeshes) {
        if (!live.has(id)) { this.scene.remove(m); this.projectileMeshes.delete(id); }
      }
    }

    burst(pos, color, count, speed, size) {
      if (this.particles.length > 500) return;
      const M = GC.models;
      for (let i = 0; i < count; i++) {
        const m = new THREE.Mesh(M.geo(1, 1, 1), M.mat(color));
        m.scale.setScalar(size * (0.6 + Math.random() * 0.8));
        m.position.set(pos.x, pos.y, pos.z);
        this.scene.add(m);
        this.particles.push({
          m, life: 0.35 + Math.random() * 0.5,
          v: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).multiplyScalar(speed * 2),
        });
      }
    }

    explosion(pos, radius) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8),
        new THREE.MeshBasicMaterial({ color: 0xffb040, transparent: true, opacity: 0.8, depthWrite: false }));
      m.position.set(pos.x, pos.y, pos.z);
      this.scene.add(m);
      this.effects.push({ m, life: 0.4, max: 0.4, grow: radius * 0.8 });
      this.burst(pos, 0xff7020, 30, radius * 1.4, 0.22);
      this.burst(pos, 0x555555, 24, radius, 0.28);
    }

    trail(from, to) {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(from.x, from.y, from.z), new THREE.Vector3(to.x, to.y, to.z)]);
      const m = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xd08cff, transparent: true }));
      this.scene.add(m);
      this.effects.push({ m, life: 0.3, max: 0.3, grow: 0 });
    }

    updateEffects(dt) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= dt;
        p.v.y -= 14 * dt;
        p.m.position.addScaledVector(p.v, dt);
        if (p.life <= 0) { this.scene.remove(p.m); this.particles.splice(i, 1); }
      }
      for (let i = this.effects.length - 1; i >= 0; i--) {
        const e = this.effects[i];
        e.life -= dt;
        const k = Math.max(0, e.life / e.max);
        e.m.material.opacity = k * 0.8;
        if (e.grow) e.m.scale.setScalar(0.3 + (1 - k) * e.grow);
        if (e.life <= 0) {
          this.scene.remove(e.m);
          e.m.geometry.dispose();
          e.m.material.dispose();
          this.effects.splice(i, 1);
        }
      }
    }

    updateCube() {
      const c = this.game.cube;
      this.cubeGroup.visible = c.state !== 'exploded' && c.state !== 'carried';
      this.cubeGroup.position.set(c.pos.x, c.pos.y, c.pos.z);
      this.cubeMesh.position.y = 0.5 + Math.sin(this.game.elapsed * 2.5) * 0.08;
      this.cubeMesh.rotation.y = this.game.elapsed * 1.2;
      if (c.state === 'planted') {
        const rate = c.fuse < 10 ? 12 : 4;
        this.cubeMesh.material.emissive.setHex(Math.sin(this.game.elapsed * rate) > 0 ? 0xcc2200 : 0x7a5200);
      } else this.cubeMesh.material.emissive.setHex(0x7a5200);
    }

    setView(viewer) {
      if (viewer.alive) {
        this.camera.position.set(viewer.pos.x, viewer.pos.y + 1.62, viewer.pos.z);
        this.camera.rotation.set(viewer.pitch, viewer.yaw, 0);
      } else {
        // Hover above the body so you can see where your gear fell.
        const eye = viewer.eye();
        const roof = this.game.world.raycast(eye.x, viewer.pos.y + 1, eye.z, 0, 1, 0, 7);
        this.camera.position.set(eye.x, viewer.pos.y + 1 + (roof ? Math.max(0, roof.dist - 0.3) : 7), eye.z);
        this.camera.rotation.set(-1.45, viewer.yaw, 0);
      }
    }

    updateHand(dt, viewer) {
      const show = viewer && viewer.alive;
      this.hand.visible = !!show;
      this.highlight.visible = this.crack.visible = false;
      if (!show) return;
      if (this.handWeapon !== viewer.weapon) {
        this.hand.clear();
        this.hand.add(GC.models.weapon(viewer.weapon));
        this.handWeapon = viewer.weapon;
        this.swing = 0.6;
      }
      this.swing = Math.max(0, this.swing - dt * 4);
      if (viewer.mining && this.swing === 0) this.swing = 1;
      const speed = viewer.onGround ? Math.hypot(viewer.vel.x, viewer.vel.z) : 0;
      this.bob += dt * speed * 1.8;
      const ranged = WEAPONS[viewer.weapon].kind === 'ranged';
      const s = Math.sin(this.swing * Math.PI);
      this.hand.position.set(0.42 + Math.sin(this.bob) * 0.015, -0.34 + Math.abs(Math.cos(this.bob)) * 0.015 - (ranged ? 0 : s * 0.08),
        -0.55 + (ranged ? this.swing * 0.1 : -s * 0.18));
      this.hand.rotation.set(ranged ? this.swing * 0.2 : 0.5 - s * 1.2, ranged ? 0.04 : 0.25, 0);

      // Block under the crosshair.
      const eye = viewer.eye(), d = GC.lookDir(viewer.yaw, viewer.pitch);
      const hit = this.game.world.raycast(eye.x, eye.y, eye.z, d.x, d.y, d.z, 5);
      if (hit) {
        this.highlight.visible = true;
        this.highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
      }
      if (viewer.mining) {
        const m = viewer.mining;
        this.crack.visible = true;
        this.crack.position.set(m.x + 0.5, m.y + 0.5, m.z + 0.5);
        this.crack.material.opacity = m.progress * 0.55;
      }
    }

    render(dt, viewer, viewTeam) {
      this.rebuild(4);
      this.updateAvatars(dt, viewer, viewTeam);
      this.updatePickups(dt);
      this.updateProjectiles();
      this.updateEffects(dt);
      this.updateCube();
      this.updateHand(dt, viewer);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      if (viewer) {
        this.renderer.clearDepth();
        this.renderer.render(this.handScene, this.handCamera);
      }
    }
  }

  GC.Renderer = Renderer;
})((globalThis.GC = globalThis.GC || {}));
