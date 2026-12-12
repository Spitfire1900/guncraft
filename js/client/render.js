// Three.js view of a Game: chunk meshes, characters, items, effects and the first-person hand.
(function (GC) {
  'use strict';
  const { W, H, L, WEAPONS } = GC;
  const CHUNK = 16;

  // Face corners with outward normal; two tangent axes drive ambient occlusion.
  const DIRS = [
    { n: [1, 0, 0], shade: 0.9, face: 1, c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { n: [-1, 0, 0], shade: 0.9, face: 1, c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { n: [0, 1, 0], shade: 1.0, face: 0, c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { n: [0, -1, 0], shade: 0.75, face: 2, c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], shade: 0.86, face: 1, c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { n: [0, 0, -1], shade: 0.86, face: 1, c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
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
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.1;

      this.atlas = M.makeAtlas();
      const tex = new THREE.CanvasTexture(this.atlas);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.chunkMat = new THREE.MeshLambertMaterial({ map: tex, vertexColors: true });
      // Grass tufts and flowers: cut-out cross quads sharing the block atlas.
      this.decorMat = new THREE.MeshLambertMaterial({ map: tex, color: 0xfff0ea, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide });
      this.beamTex = this.makeBeamTexture();

      this.camera = new THREE.PerspectiveCamera(78, 1, 0.08, 500);
      this.camera.rotation.order = 'YXZ';
      this.handScene = new THREE.Scene();
      this.handCamera = new THREE.PerspectiveCamera(60, 1, 0.02, 10);
      // Same light as the world: warm low sun from the upper left, sky fill from above, ground bounce below.
      this.handScene.add(new THREE.HemisphereLight(0xcfe0ff, 0x7a6a4a, 1.5));
      const handSun = new THREE.DirectionalLight(0xffe2b8, 2.6);
      handSun.position.set(-1.2, 1.6, 0.9);
      this.handScene.add(handSun);
      const handRim = new THREE.DirectionalLight(0xbcd4ff, 0.7);
      handRim.position.set(1, 0.3, -1);
      this.handScene.add(handRim);
      this.hand = new THREE.Group();
      this.hand.scale.setScalar(0.65);
      this.handScene.add(this.hand);

      window.addEventListener('resize', () => this.resize());
      this.resize();
    }

    /** Offscreen scene target plus half-res ping-pong targets for a cheap bloom. */
    initBloom() {
      const opts = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true };
      this.rt = new THREE.WebGLRenderTarget(4, 4, opts);
      this.rt.texture.generateMipmaps = false;
      this.rt.depthTexture = new THREE.DepthTexture(4, 4);
      this.dof = new THREE.WebGLRenderTarget(4, 4, { ...opts, depthBuffer: false });
      this.glow = new THREE.WebGLRenderTarget(4, 4, { ...opts, depthBuffer: false });
      this.blur = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, { ...opts, depthBuffer: false }));
      this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const quad = (frag, uniforms) => {
        const m = new THREE.ShaderMaterial({
          uniforms, depthTest: false, depthWrite: false,
          vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
          fragmentShader: 'varying vec2 u;' + frag,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
        const sc = new THREE.Scene();
        sc.add(mesh);
        return { sc, m };
      };
      this.passBright = quad('uniform sampler2D t; void main(){ vec3 c = texture2D(t,u).rgb; float l = max(c.r,max(c.g,c.b)); gl_FragColor = vec4(c * smoothstep(1.05, 1.9, l), 1.0); }', { t: { value: null } });
      this.passBlur = quad('uniform sampler2D t; uniform vec2 d; void main(){ vec3 c = texture2D(t,u).rgb*0.227; c += (texture2D(t,u+d*1.38).rgb+texture2D(t,u-d*1.38).rgb)*0.316; c += (texture2D(t,u+d*3.23).rgb+texture2D(t,u-d*3.23).rgb)*0.070; gl_FragColor = vec4(c,1.0); }', { t: { value: null }, d: { value: new THREE.Vector2() } });
      this.passCopy = quad('uniform sampler2D t; void main(){ gl_FragColor = vec4(texture2D(t,u).rgb, 1.0); }', { t: { value: null } });
      // Kuwahara filter: each pixel takes the mean of its calmest neighbouring quadrant, which flattens
      // texture noise into brush-like patches while keeping edges sharp (a painted look).
      const KUW = 'vec3 kq(sampler2D t, vec2 uv, vec2 o, vec2 px, out float v){ vec3 m = vec3(0.0), q = vec3(0.0);'
        + ' for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) { vec3 c = texture2D(t, uv + (o * vec2(float(i), float(j))) * px).rgb; m += c; q += c * c; }'
        + ' m /= 9.0; q = q / 9.0 - m * m; v = q.r + q.g + q.b; return m; }'
        + ' vec3 kuw(sampler2D t, vec2 uv, vec2 px){ float v0, v1, v2, v3;'
        + ' vec3 a = kq(t, uv, vec2(-1.0, -1.0), px, v0), b = kq(t, uv, vec2(1.0, -1.0), px, v1), c = kq(t, uv, vec2(-1.0, 1.0), px, v2), d = kq(t, uv, vec2(1.0, 1.0), px, v3);'
        + ' vec3 r = a; float bv = v0; if (v1 < bv) { bv = v1; r = b; } if (v2 < bv) { bv = v2; r = c; } if (v3 < bv) { r = d; } return r; }';
      this.passComp = quad('uniform sampler2D t; uniform sampler2D b; uniform sampler2D z; uniform sampler2D f; uniform vec2 px; uniform float paint; uniform float sharp; uniform vec3 sunScr;' + KUW + ' void main(){ float ld0 = 0.08 / max(1.0 - texture2D(z,u).r * (1.0 - 0.08 / 500.0), 0.0001); vec3 raw = texture2D(t,u).rgb;'
        + ' vec3 c = mix(raw, kuw(t, u, px), paint * smoothstep(1.5, 7.0, ld0));'
        + ' vec3 nb = (texture2D(t, u + vec2(px.x, 0.0)).rgb + texture2D(t, u - vec2(px.x, 0.0)).rgb + texture2D(t, u + vec2(0.0, px.y)).rgb + texture2D(t, u - vec2(0.0, px.y)).rgb) * 0.25;'
        + ' c = max(c + (raw - nb) * sharp, 0.0); vec3 g = texture2D(b,u).rgb;'
        + ' float dz = texture2D(z,u).r; float ld = 0.08 / max(1.0 - dz * (1.0 - 0.08 / 500.0), 0.0001);'
        + ' float far = smoothstep(70.0, 200.0, ld) * 0.25; float near = 0.0; c = mix(c, texture2D(f,u).rgb, max(far, near));'
        + ' c += vec3(1.0, 0.86, 0.66) * sunScr.z * exp(-2.4 * length((u - sunScr.xy) * vec2(px.y / px.x, 1.0)));'
        + ' c += g * 0.7; float skyM = step(0.99999, dz); vec3 pre = c; c *= 1.05; c = clamp((c*(2.51*c+0.03))/(c*(2.43*c+0.59)+0.14), 0.0, 1.0); c = mix(c, pre, skyM); c = clamp((c - 0.45) * 1.08 + 0.45, 0.0, 1.0); float v = distance(u, vec2(0.5)); c *= 1.0 - smoothstep(0.45, 0.95, v) * 0.35;'
        + ' c = mix(vec3(dot(c, vec3(0.299,0.587,0.114))), c, 0.82); c *= mix(vec3(1.04, 1.0, 0.94), vec3(1.0), skyM); c += (fract(sin(dot(u, vec2(12.9898,78.233))) * 43758.5453) - 0.5) * 0.025; gl_FragColor = vec4(c, 1.0); }',
        { t: { value: null }, b: { value: null }, z: { value: null }, f: { value: null }, px: { value: new THREE.Vector2() }, paint: { value: 0.85 }, sharp: { value: 2.0 }, sunScr: { value: new THREE.Vector3() } });
    }

    bloom() {
      const r = this.renderer, run = (p, target) => { r.setRenderTarget(target); r.render(p.sc, this.fsCam); };
      // Veiling glare from the low sun: a warm wash centred where the sun sits on (or just off) the screen.
      const cam = this.camera, v = this.sunDir.clone().transformDirection(cam.matrixWorldInverse);
      const f = Math.max(-v.z + 0.35, 0.6), ty = Math.tan(cam.fov * Math.PI / 360), tx = ty * cam.aspect;
      this.passComp.m.uniforms.sunScr.value.set(0.5 + v.x / (f * tx) * 0.5, 0.5 + v.y / (f * ty) * 0.5,
        0.75 * GC.clamp((-v.z + 0.9) / 0.9, 0, 1));
      this.passBright.m.uniforms.t.value = this.rt.texture;
      run(this.passBright, this.blur[0]);
      const bw = this.blur[0].width, bh = this.blur[0].height;
      for (let i = 0; i < 2; i++) {
        this.passBlur.m.uniforms.t.value = this.blur[0].texture;
        this.passBlur.m.uniforms.d.value.set(1 / bw, 0);
        run(this.passBlur, this.blur[1]);
        this.passBlur.m.uniforms.t.value = this.blur[1].texture;
        this.passBlur.m.uniforms.d.value.set(0, 1 / bh);
        run(this.passBlur, this.blur[0]);
      }
      this.passCopy.m.uniforms.t.value = this.blur[0].texture;
      run(this.passCopy, this.glow);
      // Depth of field: blur a copy of the whole frame, mixed in by distance.
      this.passCopy.m.uniforms.t.value = this.rt.texture;
      run(this.passCopy, this.blur[0]);
      for (let i = 0; i < 2; i++) {
        this.passBlur.m.uniforms.t.value = this.blur[0].texture;
        this.passBlur.m.uniforms.d.value.set(1.5 / bw, 0);
        run(this.passBlur, this.blur[1]);
        this.passBlur.m.uniforms.t.value = this.blur[1].texture;
        this.passBlur.m.uniforms.d.value.set(0, 1.5 / bh);
        run(this.passBlur, i ? this.dof : this.blur[0]);
      }
      this.passComp.m.uniforms.t.value = this.rt.texture;
      this.passComp.m.uniforms.z.value = this.rt.depthTexture;
      this.passComp.m.uniforms.f.value = this.dof.texture;
      this.passComp.m.uniforms.b.value = this.glow.texture;
      this.passComp.m.uniforms.px.value.set(1 / this.rt.width, 1 / this.rt.height);
      run(this.passComp, null);
    }

    resize() {
      const w = window.innerWidth, h = window.innerHeight;
      this.renderer.setSize(w, h);
      if (!this.rt) this.initBloom();
      const pr = this.renderer.getPixelRatio();
      this.rt.setSize(w * pr, h * pr);
      this.rt.depthTexture.image = { width: Math.floor(w * pr), height: Math.floor(h * pr) };
      for (const b of [...this.blur, this.dof, this.glow]) b.setSize(Math.ceil((w * pr) / 2), Math.ceil((h * pr) / 2));
      // Keep the horizontal view under ~110 degrees so ultrawide screens don't stretch the edges and shrink the centre.
      this.camera.fov = Math.min(78, 2 * Math.atan(Math.tan(55 * Math.PI / 180) / (w / h)) * 180 / Math.PI);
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
      const haze = 0xb8d0f4;
      this.scene.fog = new THREE.Fog(haze, 28, 230);
      this.scene.add(new THREE.HemisphereLight(0xbcd2f0, 0xa09070, 1.85));
      this.sunBase = new THREE.Vector3(0.85, 0.42, -0.32).normalize(); // low golden-hour sun from the left, a little behind
      this.sunDir = this.sunBase.clone();
      this.sun = new THREE.DirectionalLight(0xffc488, 6.0);
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(2048, 2048);
      const sc = this.sun.shadow.camera;
      sc.left = sc.bottom = -44;
      sc.right = sc.top = 44;
      sc.near = 1;
      sc.far = 200;
      this.sun.shadow.bias = -0.0006;
      this.sun.shadow.normalBias = 0.04;
      this.scene.add(this.sun, this.sun.target);
      this.buildSky(haze);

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
      this.buildScenery();
      this.buildHorizon();

      this.avatars = new Map();
      for (const a of game.actors) this.addAvatar(a);
      this.pickupMeshes = new Map();
      this.projectileMeshes = new Map();
      this.particles = [];
      this.effects = [];
      this.smoke = [];
      this.trails = new Map();
      this.rocketSmoke = new Map();

      this.cubeGroup = new THREE.Group();
      this.cubeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85),
        new THREE.MeshLambertMaterial({ color: 0xffd23c, emissive: 0x7a5200 }));
      this.cubeMesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(this.cubeMesh.geometry),
        new THREE.LineBasicMaterial({ color: 0xfff6c0 })));
      this.cubeBeam = this.beam(0xffc21a, 0.26, 90, 0.42);
      this.cubeBeam.position.y += 1.0; // rise from the cube's top so it doesn't wash the cube out
      // Warm glow around the cube itself, like light pouring off a hot gold block.
      this.cubeGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.softTexture(), color: 0xffa820, transparent: true,
        opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      this.cubeGlow.scale.setScalar(3.2);
      this.cubeGroup.add(this.cubeMesh, this.cubeBeam, this.cubeGlow);
      this.scene.add(this.cubeGroup);

      // Beacons over the two target pads.
      for (const base of game.world.bases) {
        const b = this.beam(base.team === 0 ? 0x3c6cff : 0xff3a2c, 0.18, 90, 0.38);
        b.position.set(base.pad.x, base.pad.y + 45, base.pad.z);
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
      if (o.geometry && o.geometry.type !== 'BoxGeometry' && !o.geometry.userData.shared) o.geometry.dispose();
      if (o.isSprite) { o.material.map.dispose(); o.material.dispose(); }
    }

    makeBeamTexture() {
      const c = document.createElement('canvas');
      c.width = 4;
      c.height = 64;
      const ctx = c.getContext('2d');
      const g = ctx.createLinearGradient(0, 64, 0, 0);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.7, 'rgba(255,255,255,0.7)');
      g.addColorStop(1, 'rgba(255,255,255,0.15)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 4, 64);
      return new THREE.CanvasTexture(c);
    }

    /** Light shaft: a saturated coloured core wrapped in a soft additive glow. */
    beam(color, radius, height, opacity) {
      const g = new THREE.Group();
      const core = new THREE.Color(color);
      const layers = [
        [radius * 0.45, new THREE.Color(1, 1, 1).lerp(core, 0.55), Math.min(1, opacity * 2.2), THREE.AdditiveBlending],
        [radius, core, Math.min(0.85, opacity * 2.0), THREE.NormalBlending],
        [radius * 2.6, core, opacity * 0.35, THREE.AdditiveBlending],
      ];
      for (const [r, c, o, blending] of layers) {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, height, 12, 1, true),
          new THREE.MeshBasicMaterial({ color: c, map: this.beamTex, transparent: true, opacity: o, depthWrite: false,
            blending, fog: false, side: THREE.DoubleSide }));
        g.add(m);
      }
      g.position.y = height / 2;
      return g;
    }

    /** Gradient sky dome with a sun disc, plus drifting blocky clouds. */
    buildSky(haze) {
      const sky = new THREE.Mesh(new THREE.SphereGeometry(400, 24, 16), new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: { sun: { value: this.sunDir }, haze: { value: new THREE.Color(haze) } },
        vertexShader: 'varying vec3 d; void main(){ d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: `varying vec3 d; uniform vec3 sun; uniform vec3 haze;
          void main(){
            float h = clamp(d.y, 0.0, 1.0);
            vec3 col = mix(vec3(0.78, 0.86, 0.97), vec3(0.3, 0.5, 0.94), pow(h, 0.3));
            float s = max(dot(normalize(d), normalize(sun)), 0.0);
            col += vec3(1.0, 0.82, 0.55) * (pow(s, 6.0) * 0.35 + pow(s, 400.0) * 3.0);
            vec2 sh = normalize(sun.xz), dh = normalize(d.xz + 1e-5);
            col += vec3(1.0, 0.84, 0.58) * pow(max(dot(dh, sh), 0.0), 1.5) * 0.45 * (1.0 - h);
            col += vec3(1.0, 0.8, 0.52) * pow(s, 3.0) * 0.4;
            if (d.y < 0.0) col = haze;
            gl_FragColor = vec4(col, 1.0);
          }`,
      }));
      sky.renderOrder = -10;
      sky.frustumCulled = false;
      this.sky = sky;
      this.scene.add(sky);

      // Soft cumulus puffs: billboards of overlapping lit blobs with greyer undersides.
      this.clouds = new THREE.Group();
      const rand = GC.rng(7);
      const cloudTex = [];
      for (let v = 0; v < 4; v++) {
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 256;
        const ctx = c.getContext('2d');
        const lobes = [];
        const n = 26 + Math.floor(rand() * 12);
        for (let i = 0; i < n; i++) {
          const t = rand(), arch = Math.sin(t * Math.PI);
          lobes.push([70 + t * 372, 176 - arch * (60 + rand() * 50) + rand() * 20, 14 + arch * 34 + rand() * 16]);
        }
        const blob = (x, y, r, inner, outer) => {
          const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.05, x, y, r);
          g.addColorStop(0, inner);
          g.addColorStop(0.75, outer);
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        };
        for (const [x, y, r] of lobes) blob(x, y + r * 0.35, r * 1.05, 'rgba(196,208,228,0.9)', 'rgba(186,200,222,0.55)'); // shaded base
        for (const [x, y, r] of lobes) blob(x, y, r * 0.9, 'rgba(255,255,255,1)', 'rgba(244,247,252,0.7)');            // lit body
        for (const [x, y, r] of lobes) for (let k = 0; k < 3; k++)                                                  // crisp crowns
          blob(x + (rand() - 0.5) * r, y - r * (0.35 + rand() * 0.35), r * (0.18 + rand() * 0.2), 'rgba(255,255,255,1)', 'rgba(255,255,255,0.8)');
        const tex = new THREE.CanvasTexture(c);
        cloudTex.push(tex);
      }
      for (let i = 0; i < 110; i++) {
        const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex[i % 4], transparent: true, depthWrite: false, fog: false, opacity: 0.95 }));
        const d = 140 + rand() * 240, w = (16 + rand() * 34) * (d / 220);
        m.scale.set(w, w / 2, 1);
        const a2 = rand() * Math.PI * 2;
        m.position.set(W / 2 + Math.cos(a2) * d, 28 + rand() * 60 * (d / 300), L / 2 + Math.sin(a2) * d);
        this.clouds.add(m);
      }
      this.scene.add(this.clouds);
    }

    buildWalls() {
      // Perimeter: weathered stone brick, tiled along each wall.
      const M = GC.models, size = 16;
      const tile = document.createElement('canvas');
      tile.width = tile.height = size;
      tile.getContext('2d').drawImage(this.atlas, M.FACES[GC.B.BRICK][1] * size, 0, size, size, 0, 0, size, size);
      const top = new THREE.MeshLambertMaterial({ color: 0x8a8e96 });
      const height = GC.GROUND + 2.5;
      for (const [w, d, x, z] of [[W + 2, 1, W / 2, -0.5], [W + 2, 1, W / 2, L + 0.5], [1, L, -0.5, L / 2], [1, L, W + 0.5, L / 2]]) {
        const t = new THREE.CanvasTexture(tile);
        t.magFilter = t.minFilter = THREE.NearestFilter;
        t.generateMipmaps = false;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(Math.max(w, d), height);
        const mat = new THREE.MeshLambertMaterial({ map: t, color: 0xd8d0c8, side: THREE.DoubleSide });
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, height, d), [mat, mat, top, mat, mat, mat]);
        m.position.set(x, height / 2, z);
        m.castShadow = m.receiveShadow = true;
        this.scene.add(m);
        // Wooden fence on top: posts every two blocks with two rails.
        const wood = new THREE.MeshLambertMaterial({ color: 0xa87c48 });
        const len = Math.max(w, d), alongX = w > d;
        for (const ry of [0.45, 1.0]) {
          const rail = new THREE.Mesh(M.geo(alongX ? len : 0.18, 0.2, alongX ? 0.18 : len), wood);
          rail.position.set(x, height + ry, z);
          rail.castShadow = true;
          this.scene.add(rail);
        }
        for (let i = 0; i <= len; i += 2) {
          const post = new THREE.Mesh(M.geo(0.3, 1.4, 0.3), wood);
          post.position.set(alongX ? x - len / 2 + i : x, height + 0.7, alongX ? z : z - len / 2 + i);
          post.castShadow = true;
          this.scene.add(post);
        }
      }
    }

    /** Scenery beyond the fence: meadow, a lake and rolling hills in the haze. */
    /** Painted far landscape: a ring of hazy wooded hills with open water at their feet, always on the horizon. */
    buildHorizon() {
      const c = document.createElement('canvas');
      c.width = 2048;
      c.height = 256;
      const ctx = c.getContext('2d'), rand = GC.rng(41);
      const ridge = (base, amp, freq, phase, color, bumps) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, 256);
        for (let x = 0; x <= 2048; x += 4) {
          // Wrap exactly so the ring has no seam.
          const t = x / 2048 * Math.PI * 2;
          let y = base - amp * (0.55 * Math.sin(t * freq + phase) + 0.3 * Math.sin(t * freq * 2.3 + phase * 1.7) + 0.15 * Math.sin(t * freq * 5 + phase));
          if (bumps) y -= Math.abs(Math.sin(x * 0.21 + phase)) * bumps;   // tree crowns along the crest
          ctx.lineTo(x, y);
        }
        ctx.lineTo(2048, 256);
        ctx.fill();
      };
      ridge(150, 46, 3, 0.4, 'rgba(150,178,200,1)', 2);   // farthest hills, almost sky-coloured
      ridge(172, 34, 5, 1.9, 'rgba(112,148,140,1)', 4);
      ridge(192, 22, 7, 3.1, 'rgba(84,122,92,1)', 6);     // nearest wooded ridge
      // Open water below the hills, with sun glints.
      const g = ctx.createLinearGradient(0, 200, 0, 256);
      g.addColorStop(0, 'rgb(120,170,214)');
      g.addColorStop(1, 'rgb(60,120,190)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 204, 2048, 52);
      ctx.fillStyle = 'rgba(255,248,220,0.7)';
      for (let i = 0; i < 260; i++) ctx.fillRect(rand() * 2048, 206 + rand() * 46, 3 + rand() * 10, 1);
      ctx.fillStyle = 'rgba(70,100,70,1)';
      ctx.fillRect(0, 200, 2048, 5);                       // far shoreline
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = THREE.RepeatWrapping;
      tex.repeat.x = 3;
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(330, 330, 46, 64, 1, true), new THREE.MeshBasicMaterial({
        map: tex, transparent: true, side: THREE.BackSide, depthWrite: false, fog: false, color: 0xe8eef4 }));
      ring.geometry.translate(0, 20, 0);                   // water sits just below eye level, hills rise above
      ring.renderOrder = -9;
      ring.frustumCulled = false;
      this.horizon = ring;
      this.scene.add(ring);
    }

    /** The land beyond the fence: voxel meadow, hills, woods and lakes, meshed exactly like the arena. */
    buildScenery() {
      // The outskirts never change, so they are meshed once per page and reused by every match.
      if (!this.outskirts) {
        const out = new GC.Outskirts(21), T = 32, parts = [];
        for (let cx = Math.floor(out.x0 / T); cx * T < out.x1; cx++)
          for (let cz = Math.floor(out.z0 / T); cz * T < out.z1; cz++) {
            const { g, decor } = this.buildChunk(cx, cz, out, T);
            if (!g.index || !g.index.count) { g.dispose(); decor.dispose(); continue; }
            g.userData.shared = decor.userData.shared = true;
            parts.push([g, decor]);
          }
        this.outskirts = { out, parts };
      }
      const { out, parts } = this.outskirts;
      for (const [g, decor] of parts) {
        const mesh = new THREE.Mesh(g, this.chunkMat);
        mesh.castShadow = mesh.receiveShadow = true;
        const d = new THREE.Mesh(decor, this.decorMat);
        d.receiveShadow = true;
        this.scene.add(mesh, d);
      }
      // One water sheet around the arena (never over it, or it would flood the trench and vault stairs):
      // it shows only where the lake basins dip below it.
      const water = new THREE.MeshPhongMaterial({ color: 0x2f7fc4, shininess: 90, specular: 0xbfe0ff, transparent: true, opacity: 0.88 });
      const sheet = (x0, x1, z0, z1, mat, y) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
        m.receiveShadow = true;
        this.scene.add(m);
      };
      for (const [x0, x1, z0, z1] of [[out.x0, 0, out.z0, out.z1], [W, out.x1, out.z0, out.z1], [0, W, out.z0, 0], [0, W, L, out.z1]]) {
        sheet(x0, x1, z0, z1, water, GC.GROUND + 0.8);
      }
      // Past the hills, flat meadow to the horizon, wearing the same grass tile as every block top.
      const size = this.atlas.height, tile = document.createElement('canvas');
      tile.width = tile.height = size;
      tile.getContext('2d').drawImage(this.atlas, GC.models.FACES[GC.B.GRASS][0] * size, 0, size, size, 0, 0, size, size);
      const R = 450;
      for (const [x0, x1, z0, z1] of [[-R, out.x0, -R, L + R], [out.x1, W + R, -R, L + R], [out.x0, out.x1, -R, out.z0], [out.x0, out.x1, out.z1, L + R]]) {
        const t = new THREE.CanvasTexture(tile);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.magFilter = THREE.NearestFilter;
        t.repeat.set(x1 - x0, z1 - z0);
        sheet(x0, x1, z0, z1, new THREE.MeshLambertMaterial({ map: t, color: 0xa8bc84 }), GC.GROUND + 1);
      }
    }

    /** Mesh one square of a voxel world: the arena's own, or the scenery around it (which has its own bounds). */
    buildChunk(cx, cz, world = this.game.world, size = CHUNK) {
      const M = GC.models;
      this.meshWorld = world;
      const pos = [], uv = [], col = [], nor = [], index = [];
      const dpos = [], duv = [], dcol = [], dnor = [], dindex = [];
      const xEnd = Math.min((cx + 1) * size, world.x1 === undefined ? Infinity : world.x1);
      const zEnd = Math.min((cz + 1) * size, world.z1 === undefined ? Infinity : world.z1);
      const yMin = world.yMin || 0, yMax = world.H || H;
      for (let x = cx * size; x < xEnd; x++)
        for (let z = cz * size; z < zEnd; z++) {
          if (world.inArena && world.inArena(x, z)) continue;
          const yTop = world.colTop ? world.colTop(x, z) + 1 : yMax;
          for (let y = world.colBottom ? world.colBottom(x, z) : yMin; y < yTop; y++) {
            const id = world.get(x, y, z);
            if (!id) continue;
            if (id === GC.B.GRASS && !world.get(x, y + 1, z)) {
              if (!world.decorAt || world.decorAt(x, z)) this.addDecor(x, y + 1, z, dpos, duv, dcol, dnor, dindex);
            }
            else if (id === GC.B.LEAVES && DIRS.some((d) => !world.get(x + d.n[0], y + d.n[1], z + d.n[2]))) this.addLeaves(x, y, z, dpos, duv, dcol, dnor, dindex);
            for (const d of DIRS) {
              const [nx, ny, nz] = d.n;
              if (world.get(x + nx, y + ny, z + nz)) continue;
              let tile = M.FACES[id][d.face];
              if (id === GC.B.STONE && d.face === 0) {
                const hh = Math.imul(x * 31 + 7, 2654435761) ^ Math.imul(z * 17 + 3, 2246822519);
                if (((hh >>> 7) & 255) < 45) tile = 27;
              }
              const base = pos.length / 3;
              const ao = [];
              // Underground faces are darker.
              const depth = GC.clamp(1 - (GC.GROUND - (y + ny)) * 0.07, 0.45, 1);
              d.c.forEach((c, i) => {
                pos.push(x + c[0], y + c[1], z + c[2]);
                nor.push(nx, ny, nz);
                uv.push((tile + 0.01 + UV[i][0] * 0.98) / M.TILES, 0.01 + UV[i][1] * 0.98);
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
              if (id === GC.B.WOOD && ny === 0 && world.get(x, y + 1, z) !== GC.B.PLANKS) this.addBark(x, y, z, d, tile, (col[col.length - 1] + col[col.length - 4]) / 2, pos, uv, col, nor, index);
              if (id === GC.B.BRICK && ny === 0) this.addStones(x, y, z, d, tile, (col[col.length - 1] + col[col.length - 4]) / 2, pos, uv, col, nor, index);
            }
          }
        }
      this.meshWorld = null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(index);
      const decor = new THREE.BufferGeometry();
      decor.setAttribute('position', new THREE.Float32BufferAttribute(dpos, 3));
      decor.setAttribute('uv', new THREE.Float32BufferAttribute(duv, 2));
      decor.setAttribute('color', new THREE.Float32BufferAttribute(dcol, 3));
      decor.setAttribute('normal', new THREE.Float32BufferAttribute(dnor, 3));
      decor.setIndex(dindex);
      return { g, decor };
    }

    /** Rough stacked stones: each stone drawn on a pillar face juts out by its own amount, textured to line up with the tile. */
    addStones(x, y, z, d, tile, light, pos, uv, col, nor, index) {
      const [nx, , nz] = d.n;
      for (let row = 0; row < 2; row++) {
        const off = row ? 14 / 64 : 0, v0 = row ? 0.04 : 0.54, v1 = row ? 0.46 : 0.96;
        for (let k = 0; k < 3; k++) {
          const ua = Math.max(0, k * 0.5 - off) + 0.035, ub = Math.min(1, (k + 1) * 0.5 - off) - 0.035;
          if (ub - ua < 0.15) continue;
          let h = (Math.imul(x, 73856093) ^ Math.imul(y * 4 + row, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(k * 7 + nx * 3 + nz * 5 + 11, 2654435761)) >>> 0;
          h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
          if ((h & 255) < 90) continue;
          const p = 0.04 + ((h >>> 8) & 255) / 255 * 0.14, tint = light * (0.88 + ((h >>> 16) & 255) / 255 * 0.24);
          const lift = (((h >>> 24) & 15) / 15 - 0.5) * 0.03;
          this.slab(x, y, z, d, tile, ua, ub, v0 + lift, v1 + lift, p, tint, pos, uv, col, nor, index);
        }
      }
    }

    /** Gnarled bark: raised vertical ridges on tree trunks so they read thicker and rougher than a plain block. */
    addBark(x, y, z, d, tile, light, pos, uv, col, nor, index) {
      const [nx, , nz] = d.n;
      for (let k = 0; k < 3; k++) {
        let h = (Math.imul(x, 73856093) ^ Math.imul(z, 83492791) ^ Math.imul(k * 7 + nx * 3 + nz * 5 + 5, 2654435761)) >>> 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
        const w = 0.22 + (h & 63) / 63 * 0.14, c = (k + 0.5) / 3 + (((h >>> 6) & 63) / 63 - 0.5) * 0.1;
        const p = 0.06 + ((h >>> 12) & 255) / 255 * 0.12, tint = light * (0.85 + ((h >>> 20) & 255) / 255 * 0.25);
        this.slab(x, y, z, d, tile, Math.max(0.02, c - w / 2), Math.min(0.98, c + w / 2), 0, 1, p, tint, pos, uv, col, nor, index);
      }
    }

    /** A raised slab on one side face of block (x,y,z): face rect u in [ua,ub], v in [v0,v1], standing out p. */
    slab(x, y, z, d, tile, ua, ub, v0, v1, p, tint, pos, uv, col, nor, index) {
      const M = GC.models, [nx, , nz] = d.n;
      const o = d.c[0], U = [d.c[1][0] - o[0], 0, d.c[1][2] - o[2]];
      const at = (u, v, q) => [x + o[0] + U[0] * u + nx * q, y + v, z + o[2] + U[2] * u + nz * q];
      const tu = (u) => (tile + 0.01 + u * 0.98) / M.TILES, tv = (v) => 0.01 + Math.min(1, Math.max(0, v)) * 0.98;
      const quad = (a, b, c2, e, uvs, k, n) => {
        const base = pos.length / 3;
        for (const [i, q] of [a, b, c2, e].entries()) {
          pos.push(q[0], q[1], q[2]);
          nor.push(n[0], n[1], n[2]);
          uv.push(uvs[i][0], uvs[i][1]);
          col.push(k, k, k);
        }
        index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      };
      quad(at(ua, v0, p), at(ub, v0, p), at(ub, v1, p), at(ua, v1, p), [[tu(ua), tv(v0)], [tu(ub), tv(v0)], [tu(ub), tv(v1)], [tu(ua), tv(v1)]], tint * 1.04, d.n);
      // Sides, back to the wall: the top catches sky light, the rest are in shade.
      const edgeUV = [[tu(ua), tv(v1)], [tu(ub), tv(v1)], [tu(ub), tv(v1 - 0.06)], [tu(ua), tv(v1 - 0.06)]];
      const sideUV = [[tu(ua), tv(v0)], [tu(ua), tv(v1)], [tu(ua + 0.06), tv(v1)], [tu(ua + 0.06), tv(v0)]];
      if (v1 < 1) quad(at(ua, v1, p), at(ub, v1, p), at(ub, v1, 0), at(ua, v1, 0), edgeUV, tint * 1.12, [0, 1, 0]);
      if (v0 > 0) quad(at(ub, v0, p), at(ua, v0, p), at(ua, v0, 0), at(ub, v0, 0), edgeUV, tint * 0.55, [0, -1, 0]);
      quad(at(ub, v0, 0), at(ub, v1, 0), at(ub, v1, p), at(ub, v0, p), sideUV, tint * 0.75, U);
      quad(at(ua, v1, 0), at(ua, v0, 0), at(ua, v0, p), at(ua, v1, p), sideUV, tint * 0.75, [-U[0], 0, -U[2]]);
    }

    /** One upright cross of two cards using atlas tile `tile` (rocks). */
    addCard(cx, y, cz, tile, size, hgt, yaw, pos, uv, col, nor, index) {
      const M = GC.models;
      for (const a of [yaw, yaw + Math.PI / 2]) {
        const base = pos.length / 3, hx = Math.cos(a) * size / 2, hz = Math.sin(a) * size / 2;
        for (const [sx, top] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
          pos.push(cx + sx * hx, y + top * hgt * size * 0.7, cz + sx * hz);
          uv.push((tile + 0.01 + (sx > 0 ? 0.98 : 0)) / M.TILES, 0.01 + top * 0.98);
          col.push(1, 1, 1);
          nor.push(0, 1, 0);
        }
        index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }

    /** Fluffy foliage: three randomly oriented leaf cards over a leaf block. */
    addLeaves(x, y, z, pos, uv, col, nor, index, scale = 1) {
      const M = GC.models, world = this.meshWorld || this.game.world;
      // Canopy volume: sunlit on top, darker underneath and inside, like the reference's foliage.
      const above = world.get(x, y + 1, z) === GC.B.LEAVES, below = world.get(x, y - 1, z) === GC.B.LEAVES;
      const shadeK = above ? (below ? 0.62 : 0.5) : 1.15;
      // Push the cards out toward open air so the canopy edge is ragged rather than a cube.
      let ox = 0, oy = 0, oz = 0;
      for (const d of DIRS) if (!world.get(x + d.n[0], y + d.n[1], z + d.n[2])) { ox += d.n[0]; oy += d.n[1]; oz += d.n[2]; }
      const ol = Math.hypot(ox, oy, oz) || 1, push = 0.32 * scale;
      ox = ox / ol * push; oy = oy / ol * push; oz = oz / ol * push;
      const cards = scale < 1 ? 3 : 5;
      for (let k = 0; k < cards; k++) {
        let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(k + 1, 2654435761)) >>> 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
        const a = ((h & 1023) / 1024) * Math.PI, t = (((h >>> 10) & 1023) / 1024 - 0.5) * 1.6, sz = (1.15 + (((h >>> 20) & 255) / 255) * 0.7) * scale;
        const ux = Math.cos(a) * sz, uz = Math.sin(a) * sz;
        const vx = Math.sin(a) * Math.sin(t) * sz, vy = Math.cos(t) * sz, vz = -Math.cos(a) * Math.sin(t) * sz;
        const cx = x + 0.5 + ox + (((h >>> 6) & 15) / 15 - 0.5) * 0.7, cy = y + 0.5 + oy + (((h >>> 14) & 15) / 15 - 0.5) * 0.6, cz = z + 0.5 + oz + (((h >>> 22) & 15) / 15 - 0.5) * 0.7;
        const base = pos.length / 3, tint = (0.75 + (((h >>> 3) & 255) / 255) * 0.5) * shadeK;
        for (const [su, sv, u, v] of [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]]) {
          pos.push(cx + ux * su * 0.5 + vx * sv * 0.5, cy + vy * sv * 0.5, cz + uz * su * 0.5 + vz * sv * 0.5);
          uv.push((28 + 0.01 + u * 0.98) / M.TILES, 0.01 + v * 0.98);
          col.push(tint, tint, tint);
          nor.push(0, 1, 0);
        }
        index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }

    /** Scatter a tuft or flower (two crossed quads) on top of a grass block, deterministically. */
    addDecor(x, y, z, pos, uv, col, nor, index) {
      let h = (Math.imul(x, 73856093) ^ Math.imul(z, 83492791) ^ Math.imul(y, 19349663)) >>> 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
      const r = (h & 1023) / 1024, r2 = ((h >>> 10) & 1023) / 1024, r3 = ((h >>> 20) & 1023) / 1024;
      if (r > 0.985) return this.addCard(x + 0.5, y, z + 0.5, 29, 1.1 + r3 * 0.8, 0.85, r2 * Math.PI, pos, uv, col, nor, index);
      if (r > 0.95) { for (let k = 0; k < 2; k++) this.addLeaves(x, y - 0.5 + k * 0.15, z, pos, uv, col, nor, index, 0.7); return; }
      // Two or three finer tufts per block, with daisies (most common) and other flowers mixed in.
      const M = GC.models;
      const n = r < 0.45 ? 4 : 3;
      for (let k = 0; k < n; k++) {
        let q = Math.imul(h ^ Math.imul(k + 1, 2654435761), 1274126177) >>> 0;
        q = (q ^ (q >>> 15)) >>> 0;
        const a1 = (q & 255) / 255, a2 = ((q >>> 8) & 255) / 255, a3 = ((q >>> 16) & 255) / 255, a4 = (q >>> 24) / 255;
        const flower = a4 > 0.84;
        const tile = flower ? (a3 < 0.55 ? 23 : 24 + Math.floor(a3 * 3) % 3) : 22;
        const size = flower ? 0.55 : 0.6 + a3 * 0.25, hgt = flower ? 0.55 + a1 * 0.2 : 0.5 + a3 * 0.35;
        const cx = x + 0.15 + a1 * 0.7, cz = z + 0.15 + a2 * 0.7;
        const tint = flower ? 1 : 0.95 + a2 * 0.3;
        const yaw = a1 * Math.PI;
        for (const ang of [yaw, yaw + Math.PI / 2]) {
          const base = pos.length / 3, hx = Math.cos(ang) * size / 2, hz = Math.sin(ang) * size / 2;
          for (const [sx, top] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
            pos.push(cx + sx * hx + top * (a2 - 0.5) * 0.12, y + top * hgt, cz + sx * hz);
            uv.push((tile + 0.01 + (sx > 0 ? 0.98 : 0)) / M.TILES, 0.01 + top * 0.98);
            const k = flower ? tint : tint * (top ? 1.08 : 0.42); // dark at the roots, sunlit at the tips
            col.push(k, k, k);
            nor.push(0, 1, 0);
          }
          index.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }

    rebuild(limit) {
      for (const key of this.dirty) {
        if (limit-- <= 0) break;
        this.dirty.delete(key);
        const { g, decor } = this.buildChunk(...key.split(',').map(Number));
        let mesh = this.chunks.get(key);
        if (mesh) {
          mesh.geometry.dispose();
          mesh.geometry = g;
          mesh.userData.decor.geometry.dispose();
          mesh.userData.decor.geometry = decor;
        } else {
          mesh = new THREE.Mesh(g, this.chunkMat);
          mesh.castShadow = mesh.receiveShadow = true;
          const d = new THREE.Mesh(decor, this.decorMat);
          d.receiveShadow = true;
          mesh.userData.decor = d;
          this.chunks.set(key, mesh);
          this.scene.add(mesh, d);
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
      av.root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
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
        av.crouch = (av.crouch || 0) + ((a.crouching ? 1 : 0) - (av.crouch || 0)) * Math.min(1, dt * 12);
        av.root.scale.y = 1 - 0.2 * av.crouch;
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
        av.tag.visible = friend ? d < 80 : d < 35 && !a.crouching; // crouching hides an enemy's tag
        const hp = Math.ceil(a.hp / 4) * 4;
        if (av.tagHp !== hp) { av.tagHp = hp; av.tag.userData.redraw(hp); }
      }
    }

    updatePickups(dt, viewer) {
      const M = GC.models, live = new Set();
      for (const p of this.game.pickups) {
        live.add(p.id);
        let m = this.pickupMeshes.get(p.id);
        if (!m) {
          const group = new THREE.Group();
          const spin = new THREE.Group();
          group.add(spin);
          let label = null, beam = null;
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
            // Every part has a beacon; the more parts its weapon needs, the bigger and taller it is.
            beam = this.beam(w.color, { 2: 0.03, 3: 0.035, 4: 0.06 }[n], { 2: 6, 3: 8, 4: 70 }[n], 0.42);
            for (const c of beam.children) c.material.userData.base = c.material.opacity;
            group.add(beam);
          } else {
            M.box(spin, 0.3, 0.3, 0.3, 0x86603f, -0.06, 0, 0);
            M.box(spin, 0.2, 0.2, 0.2, 0x808084, 0.16, 0.08, 0.05);
          }
          this.scene.add(group);
          m = { group, spin, label, beam, owned: false };
          this.pickupMeshes.set(p.id, m);
        }
        m.group.position.set(p.pos.x, p.pos.y, p.pos.z);
        m.spin.position.y = 0.45 + Math.sin(this.game.elapsed * 3 + p.id) * 0.08;
        m.spin.rotation.y += dt * 2;
        if (m.label) m.label.visible = this.camera.position.distanceTo(m.group.position) < 11;
        // A part the viewer already holds gets a faint, thin beacon; a part they still need stays bright.
        const owned = !!(viewer && p.type === 'part' && viewer.parts.has(p.weapon + ':' + p.index));
        if (m.beam && m.owned !== owned) {
          m.owned = owned;
          for (const c of m.beam.children) c.material.opacity = c.material.userData.base * (owned ? 0.16 : 1);
          m.beam.scale.set(owned ? 0.5 : 1, 1, owned ? 0.5 : 1);
        }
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
          m = M.projectile(p.type);
          this.scene.add(m);
          this.projectileMeshes.set(p.id, m);
        }
        m.position.set(p.pos.x, p.pos.y, p.pos.z);
        m.lookAt(p.pos.x - p.vel.x, p.pos.y - p.vel.y, p.pos.z - p.vel.z);
        if (p.type === 'rocket') {
          // Smoke puffs left behind, plus a flicker of flame at the nozzle.
          const back = new THREE.Vector3(p.vel.x, p.vel.y, p.vel.z).normalize().multiplyScalar(-0.5);
          const at = { x: p.pos.x + back.x, y: p.pos.y + back.y, z: p.pos.z + back.z };
          // A thick trail of exhaust smoke that hangs in the air long after the rocket has gone.
          const last = this.rocketSmoke.get(p.id) || at;
          const gap = Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z);
          if (gap >= 0.5 || !this.rocketSmoke.has(p.id)) {
            const n = Math.max(1, Math.min(6, Math.round(gap / 0.5)));
            for (let k = 0; k < n; k++) {
              const f = n === 1 ? 0 : k / n;
              const q = { x: at.x + (last.x - at.x) * f, y: at.y + (last.y - at.y) * f, z: at.z + (last.z - at.z) * f };
              this.smokePuff(q, { x: (Math.random() - 0.5) * 0.6, y: 0.2, z: (Math.random() - 0.5) * 0.6 }, 0.35,
                1.4 + Math.random() * 0.9, 6 + Math.random() * 3, 0.5, Math.random() < 0.3 ? 0xbcb8b0 : 0xd6d2ca);
            }
            this.rocketSmoke.set(p.id, at);
          }
          this.puff(at, 0xff9a3a, 0.4, 0.12, 0.6, 0.9, true);
          m.children[m.children.length - 2].scale.z = 0.8 + Math.random() * 0.5;
        } else if (p.type === 'rail' && Math.random() < 0.5) this.puff(p.pos, 0xc77dff, 0.25, 0.25, 0.5, 0.6, true);
      }
      for (const [id, m] of this.projectileMeshes) {
        if (!live.has(id)) { this.scene.remove(m); this.projectileMeshes.delete(id); this.rocketSmoke.delete(id); }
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

    /** Soft round sprite texture shared by smoke, fire and flashes. */
    softTexture() {
      if (this.soft) return this.soft;
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.75)');
      g.addColorStop(0.7, 'rgba(255,255,255,0.22)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      this.soft = new THREE.CanvasTexture(c);
      return this.soft;
    }

    /** A soft billboard that grows and fades: smoke (false), light (true) or solid unlit fire ('fire'). */
    puff(pos, color, size, life, grow, opacity, additive, vel) {
      const fire = additive === 'fire';
      if (fire) additive = false;
      if (this.effects.length > 400) return;
      const m = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.softTexture(), color, transparent: true, opacity, depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, fog: !additive && !fire }));
      m.position.set(pos.x, pos.y, pos.z);
      m.scale.setScalar(size);
      m.material.rotation = Math.random() * 6.28;
      this.scene.add(m);
      this.effects.push({ m, life, max: life, grow, base: size, alpha: opacity, sprite: true,
        v: vel ? new THREE.Vector3(vel.x, vel.y, vel.z) : null });
    }

    /** Hot sparks: small unlit cubes that fall and fade. */
    sparks(pos, color, count, speed) {
      if (this.particles.length > 500) return;
      for (let i = 0; i < count; i++) {
        const m = new THREE.Mesh(GC.models.geo(1, 1, 1), GC.models.light(color, 1));
        m.scale.set(0.04, 0.04, 0.04 + Math.random() * 0.1);
        m.position.set(pos.x, pos.y, pos.z);
        this.scene.add(m);
        const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.5 + Math.random()));
        m.lookAt(pos.x + v.x, pos.y + v.y, pos.z + v.z);
        this.particles.push({ m, life: 0.2 + Math.random() * 0.3, v, spark: true });
      }
    }

    impact(pos, weapon) {
      this.burst(pos, 0xb8b0a4, 3, 1.5, 0.07);
      this.puff(pos, 0xcfc6b8, 0.3, 0.6, 1.0, 0.5, false, { x: 0, y: 0.4, z: 0 });
      const hot = weapon === 'rail' ? 0xc77dff : weapon === 'rifle' ? 0x35c9c0 : 0xffc060;
      this.sparks(pos, hot, weapon === 'blunderbuss' ? 2 : 6, 4);
      if (weapon === 'rail') this.puff(pos, hot, 0.3, 0.3, 1.6, 0.9, true);
    }

    /** Muzzle flash for a ranged shot: in the first-person hand for the viewer, at the barrel for everyone else. */
    muzzle(actor, weapon, isViewer) {
      const color = { blunderbuss: 0xffb050, rocket: 0xff8a30, rail: 0xd090ff, rifle: 0x60e0d8 }[weapon];
      if (!color) return;
      this.shotSmoke(actor, weapon, isViewer);
      if (isViewer) { this.flashT = 0.07; this.flashColor = color; return; }
      const e = actor.eye(), d = GC.lookDir(actor.yaw, actor.pitch);
      const at = { x: e.x + d.x * 0.9 - Math.cos(actor.yaw) * 0.3, y: e.y - 0.3 + d.y * 0.9, z: e.z + d.z * 0.9 + Math.sin(actor.yaw) * 0.3 };
      this.puff(at, color, 0.5, 0.08, 0.6, 1, true);
    }

    // ---------------------------------------------------------------- powder smoke

    /** Billowy smoke sprites: a few lumpy cloud shapes, so a bank of puffs never looks like repeated discs. */
    smokeTextures() {
      if (this.smokeTex) return this.smokeTex;
      const rand = GC.rng(77);
      this.smokeTex = [0, 1, 2, 3].map(() => {
        const c = document.createElement('canvas');
        c.width = c.height = 128;
        const ctx = c.getContext('2d');
        for (let i = 0; i < 14; i++) {
          const a = rand() * Math.PI * 2, r = rand() * 30, s = 18 + rand() * 26;
          const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
          const g = ctx.createRadialGradient(x, y, 0, x, y, s);
          const v = 0.55 + rand() * 0.45, shade = Math.round(205 + rand() * 50);
          g.addColorStop(0, `rgba(${shade},${shade},${shade},${v * 0.8})`);
          g.addColorStop(0.6, `rgba(${shade},${shade},${shade},${v * 0.45})`);
          g.addColorStop(1, `rgba(${shade},${shade},${shade},0)`);
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, 128, 128);
        }
        const t = new THREE.CanvasTexture(c);
        t.userData.shared = true;
        return t;
      });
      return this.smokeTex;
    }

    /**
     * One puff of powder smoke. It leaves with `vel`, is dragged to a stop within a second or so,
     * then swells, rises and drifts on the breeze for `life` seconds, fading only towards the end.
     */
    smokePuff(pos, vel, size, grow, life, alpha, color = 0xdedad3) {
      if (this.smoke.length > 800) { const old = this.smoke.shift(); this.scene.remove(old.m); old.m.material.dispose(); }
      const tex = this.smokeTextures();
      const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex[Math.floor(Math.random() * tex.length)], color,
        transparent: true, opacity: 0, depthWrite: false, fog: true }));
      m.position.set(pos.x, pos.y, pos.z);
      m.scale.setScalar(size);
      m.material.rotation = Math.random() * 6.28;
      m.renderOrder = 2;
      this.scene.add(m);
      this.smoke.push({ m, v: new THREE.Vector3(vel.x, vel.y, vel.z), size, grow, life, max: life, alpha,
        spin: (Math.random() - 0.5) * 0.25, rise: 0.25 + Math.random() * 0.35 });
    }

    /** Black-powder style: a gun or launcher belches a big, lingering cloud that obscures the view through it. */
    shotSmoke(actor, weapon, isViewer) {
      const spec = {
        blunderbuss: { n: 34, speed: [3, 11], cone: 0.35, size: 0.9, grow: [3.6, 5.2], life: [8, 11], alpha: 0.78 },
        rifle: { n: 22, speed: [3, 9], cone: 0.18, size: 0.8, grow: [2.8, 4.0], life: [7, 10], alpha: 0.74 },
        rocket: { n: 18, speed: [2, 6], cone: 0.3, size: 0.9, grow: [3.0, 4.4], life: [8, 11], alpha: 0.74 },
      }[weapon];
      if (!spec) return;
      const e = actor.eye(), d = GC.lookDir(actor.yaw, actor.pitch);
      const right = { x: Math.cos(actor.yaw), z: -Math.sin(actor.yaw) };
      // Your own smoke obscures your view as much as anyone's: it rolls out of the muzzle right in front of you.
      const out = 0.95;
      const at = { x: e.x + d.x * out + right.x * 0.25, y: e.y - 0.2 + d.y * out, z: e.z + d.z * out + right.z * 0.25 };
      const r = (lo, hi) => lo + Math.random() * (hi - lo);
      for (let i = 0; i < spec.n; i++) {
        const sp = r(...spec.speed) * (i < spec.n * 0.3 ? 0.25 : 1); // some of it hangs right at the muzzle
        const jx = (Math.random() - 0.5) * 2 * spec.cone, jy = (Math.random() - 0.5) * 2 * spec.cone, jz = (Math.random() - 0.5) * 2 * spec.cone;
        const shade = Math.random() < 0.3 ? 0xc4c0b8 : 0xe2ded6;
        this.smokePuff(at, { x: (d.x + jx) * sp, y: (d.y + jy) * sp + 0.3, z: (d.z + jz) * sp }, spec.size,
          r(...spec.grow), r(...spec.life), spec.alpha * r(0.75, 1), shade);
      }
      if (weapon === 'rocket') {
        // Back-blast: a second cloud kicked out behind the tube.
        const back = { x: e.x - d.x * 0.9 + right.x * 0.25, y: e.y - 0.15 - d.y * 0.9, z: e.z - d.z * 0.9 + right.z * 0.25 };
        for (let i = 0; i < 20; i++) {
          const sp = r(2, 8);
          this.smokePuff(back, { x: (-d.x + (Math.random() - 0.5) * 0.7) * sp, y: (-d.y + (Math.random() - 0.5) * 0.5) * sp + 0.4, z: (-d.z + (Math.random() - 0.5) * 0.7) * sp },
            0.9, r(3.0, 4.4), r(8, 11), 0.74 * r(0.8, 1), Math.random() < 0.3 ? 0xbcb8b0 : 0xd8d4cc);
        }
      }
    }

    updateSmoke(dt) {
      const wind = this.wind || (this.wind = new THREE.Vector3(GC.WIND.x, 0, GC.WIND.z));
      for (let i = this.smoke.length - 1; i >= 0; i--) {
        const s = this.smoke[i];
        s.life -= dt;
        if (s.life <= 0) { this.scene.remove(s.m); s.m.material.dispose(); this.smoke.splice(i, 1); continue; }
        const t = 1 - s.life / s.max;
        s.v.multiplyScalar(Math.exp(-dt * 2.6));              // the kick dies quickly...
        s.v.y += s.rise * dt * 0.6;                              // ...then it lifts
        s.m.position.addScaledVector(s.v, dt).addScaledVector(wind, dt);
        s.m.scale.setScalar(s.size + s.grow * (1 - Math.pow(1 - t, 2.2)));
        s.m.material.rotation += s.spin * dt;
        // Thick almost at once, holding for most of its life (as long as the sim treats it as cover), then thinning out.
        const fadeIn = Math.min(1, t * s.max / 0.08), fadeOut = 1 - Math.pow(Math.max(0, (t - 0.65) / 0.35), 1.3);
        s.m.material.opacity = s.alpha * fadeIn * fadeOut;
      }
    }


    explosion(pos, radius) {
      // Flash, rolling fireballs, a ground shock ring, dark smoke and debris.
      this.puff(pos, 0xffe0a0, radius * 0.9, 0.15, radius * 2.2, 0.9, true);
      for (let i = 0; i < 12; i++) {
        const o = { x: pos.x + (Math.random() - 0.5) * radius * 0.6, y: pos.y + Math.random() * radius * 0.4, z: pos.z + (Math.random() - 0.5) * radius * 0.6 };
        this.puff(o, [0xff7a1a, 0xffa030, 0xffd060, 0xe0501a][i % 4], radius * 0.4, 0.4 + Math.random() * 0.3, radius * 0.8, 1, 'fire',
          { x: (o.x - pos.x) * 2, y: 1 + Math.random() * 2, z: (o.z - pos.z) * 2 });
      }
      for (let i = 0; i < 9; i++) {
        const o = { x: pos.x + (Math.random() - 0.5) * radius * 0.8, y: pos.y + Math.random() * radius * 0.3, z: pos.z + (Math.random() - 0.5) * radius * 0.8 };
        this.puff(o, i % 2 ? 0x3a3632 : 0x58524a, radius * 0.45, 1.4 + Math.random() * 0.8, radius * 1.3, 0.8, false,
          { x: (o.x - pos.x) * 0.8, y: 1.2 + Math.random(), z: (o.z - pos.z) * 0.8 });
      }
      // A grey-brown smoke column that keeps rolling upward and hangs over the crater.
      for (let i = 0; i < 24; i++) {
        const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 3;
        this.smokePuff({ x: pos.x, y: pos.y + Math.random() * 0.8, z: pos.z },
          { x: Math.cos(a) * sp, y: 1.5 + Math.random() * 3, z: Math.sin(a) * sp }, radius * 0.4, radius * (1.2 + Math.random() * 0.8),
          9 + Math.random() * 4, 0.9, i % 3 ? 0x8a847c : 0x6a645c);
      }
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 1, 32), GC.models.light(0xff9a40, 1).clone());
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(pos.x, pos.y + 0.1, pos.z);
      this.scene.add(ring);
      this.effects.push({ m: ring, life: 0.35, max: 0.35, grow: radius * 1.6, alpha: 0.6 });
      this.sparks(pos, 0xffb040, 16, radius * 2.5);
      this.burst(pos, 0x5a4a3a, 18, radius, 0.22);
    }

    /**
     * War hammer swing: a narrow shockwave rolls from the swing to exactly where the blow lands
     * (the enemy it hits, or the block it smashes) and stops there. A swing at nothing fades at the hammer's reach.
     */
    hammerWave(actor, e = {}) {
      const eye = actor.eye(), life = 0.2, half = 0.3;
      let yaw = actor.yaw, pitch = actor.pitch, reach = GC.WEAPONS.hammer.range;
      if (e.at) {
        const dx = e.at.x - eye.x, dy = e.at.y - eye.y, dz = e.at.z - eye.z;
        reach = Math.max(0.8, Math.hypot(dx, dy, dz) - (e.victim ? 0.35 : 0.6));
        yaw = Math.atan2(-dx, -dz);
        pitch = Math.atan2(dy, Math.hypot(dx, dz));
      }
      // Soft edges: vertex alpha falls off towards the top, bottom and tips.
      const soften = (geo, h) => {
        const pos = geo.attributes.position, col = [];
        for (let i = 0; i < pos.count; i++) {
          const tip = Math.abs(Math.atan2(pos.getX(i), -pos.getZ(i))) / half;
          const v = Math.max(0, 1 - tip * tip) * Math.pow(Math.max(0, 1 - Math.abs(2 * pos.getY(i) / h)), 0.9);
          col.push(1, 1, 1, v);
        }
        geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
        return geo;
      };
      for (const [h, color, alpha] of [[0.5, 0xfffaf0, 0.8], [1.0, 0xffd8a0, 0.35]]) {
        const geo = soften(new THREE.CylinderGeometry(1, 1, h, 12, 4, true, Math.PI - half, half * 2), h);
        const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, toneMapped: false,
          side: THREE.DoubleSide, vertexColors: true }));
        m.position.set(eye.x, eye.y, eye.z);
        m.rotation.order = 'YXZ';
        m.rotation.set(pitch, yaw, 0);
        this.scene.add(m);
        this.effects.push({ m, life, max: life, alpha, wave: [0.5, reach] });
      }
      if (e.victim) {
        // A ring of force closing on the enemy struck: only them, nobody beside them.
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 28), GC.models.light(0xfff0d0, 1).clone());
        ring.material.side = THREE.DoubleSide;
        ring.position.set(e.at.x, e.at.y, e.at.z);
        ring.lookAt(eye.x, eye.y, eye.z);
        this.scene.add(ring);
        this.effects.push({ m: ring, life: 0.25, max: 0.25, grow: 0.7, alpha: 0.8 });
      }
    }

    /** The blocks a hammer just shattered flash in place, inside a shell the size of the smash. */
    smashFlash(at, radius, cells = []) {
      const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), GC.models.light(0xffd8a0, 1).clone());
      shell.position.set(at.x, at.y, at.z);
      this.scene.add(shell);
      this.effects.push({ m: shell, life: 0.3, max: 0.3, grow: radius - 0.3, alpha: 0.28 });
      for (const [x, y, z] of cells) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(1.02, 1.02, 1.02), GC.models.light(0xffe6b8, 1).clone());
        m.position.set(x + 0.5, y + 0.5, z + 0.5);
        this.scene.add(m);
        this.effects.push({ m, life: 0.22, max: 0.22, alpha: 0.45 });
      }
    }

    /**
     * Rail shot: a hot white core inside a violet beam, with sparks along it. One beam per bolt (extended as the bolt
     * flies on) that hangs in the air for 5 seconds, slowly thinning and fading.
     */
    trail(from, to, id) {
      const LINGER = 5;
      for (const [k, t] of this.trails) if (t.parts[0].life <= 0) this.trails.delete(k);
      let t = id !== undefined ? this.trails.get(id) : null;
      if (!t) {
        t = { from: new THREE.Vector3(from.x, from.y, from.z), parts: [] };
        for (const [r, color, alpha] of [[0.025, 0xffffff, 1], [0.09, 0xc77dff, 0.6], [0.22, 0x8a50ff, 0.25]]) {
          const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 8, 1, true), GC.models.light(color, 1).clone());
          this.scene.add(m);
          const e = { m, life: LINGER, max: LINGER, grow: 0, alpha, thin: true, linger: true, len: 1 };
          this.effects.push(e);
          t.parts.push(e);
        }
        if (id !== undefined) this.trails.set(id, t);
      }
      const a = t.from, b = new THREE.Vector3(to.x, to.y, to.z);
      const len = Math.max(0.01, a.distanceTo(b)), mid = a.clone().add(b).multiplyScalar(0.5);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      for (const e of t.parts) {
        e.m.position.copy(mid);
        e.m.quaternion.copy(q);
        e.len = len;
        e.life = e.max; // the 5 seconds count from the bolt's last stretch
        e.m.scale.set(1, len, 1);
      }
      // Sparks only along the new stretch.
      const s0 = new THREE.Vector3(from.x, from.y, from.z), seg = s0.distanceTo(b);
      const n = Math.min(40, Math.floor(seg / 1.2));
      for (let i = 0; i < n; i++) {
        const p = s0.clone().lerp(b, i / n);
        this.puff(p, 0xc77dff, 0.18, 0.3 + i / n * 0.2, 0.5, 0.7, true);
      }
    }

    updateEffects(dt) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= dt;
        p.v.y -= (p.spark ? 7 : 14) * dt;
        p.m.position.addScaledVector(p.v, dt);
        if (p.spark) p.m.scale.multiplyScalar(0.97);
        if (p.life <= 0) { this.scene.remove(p.m); this.particles.splice(i, 1); }
      }
      for (let i = this.effects.length - 1; i >= 0; i--) {
        const e = this.effects[i];
        e.life -= dt;
        const k = Math.max(0, e.life / e.max);
        const fade = e.wave ? Math.sqrt(k) : e.linger ? Math.min(1, k / 0.35) * (0.65 + 0.35 * k) : k;
        e.m.material.opacity = fade * (e.alpha === undefined ? 0.8 : e.alpha);
        if (e.v) { e.m.position.addScaledVector(e.v, dt); e.v.multiplyScalar(Math.max(0, 1 - dt * 2)); }
        if (e.wave) { const r = e.wave[0] + (e.wave[1] - e.wave[0]) * (1 - k * k); e.m.scale.set(r, 1, r); }
        else if (e.sprite) e.m.scale.setScalar(e.base + (1 - k * k) * e.grow);
        else if (e.thin) { const w = e.linger ? 0.3 + 0.7 * k : k; e.m.scale.set(w, e.len || 1, w); }
        else if (e.grow) e.m.scale.setScalar(0.3 + (1 - k) * e.grow);
        if (e.life <= 0) {
          this.scene.remove(e.m);
          if (!e.sprite) e.m.geometry.dispose();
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
      this.cubeGlow.position.y = this.cubeMesh.position.y;
      this.cubeMesh.rotation.y = this.game.elapsed * 1.2;
      if (c.state === 'planted') {
        const rate = c.fuse < 10 ? 12 : 4;
        this.cubeMesh.material.emissive.setHex(Math.sin(this.game.elapsed * rate) > 0 ? 0xcc2200 : 0x7a5200);
      } else this.cubeMesh.material.emissive.setHex(0xb07800);
    }

    setView(viewer) {
      if (viewer.alive) {
        // Ease the eye down and up as you crouch and stand.
        const eyeH = viewer.eye().y - viewer.pos.y;
        this.eyeH = this.eyeH === undefined ? eyeH : this.eyeH + (eyeH - this.eyeH) * 0.25;
        // Stepping up a block lifts you instantly; the camera glides up after it.
        if (this.stepSeen !== undefined && viewer === this.stepViewer && (viewer.stepped || 0) > this.stepSeen) this.stepLift = (this.stepLift || 0) - ((viewer.stepped || 0) - this.stepSeen);
        this.stepViewer = viewer;
        this.stepSeen = viewer.stepped || 0;
        this.stepLift = (this.stepLift || 0) * 0.78;
        if (Math.abs(this.stepLift) < 0.01) this.stepLift = 0;
        this.camera.position.set(viewer.pos.x, viewer.pos.y + this.eyeH + this.stepLift, viewer.pos.z);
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
      if (!show) { this.showHammerAim(null); return; }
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
      if (!this.handFlash) {
        this.handFlash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.softTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        this.handScene.add(this.handFlash);
      }
      this.flashT = Math.max(0, (this.flashT || 0) - dt);
      this.handFlash.visible = this.flashT > 0;
      if (this.flashT > 0) {
        this.hand.updateMatrixWorld();
        this.handFlash.position.copy(this.hand.localToWorld(new THREE.Vector3(0, 0.04, -0.85)));
        this.handFlash.material.color.setHex(this.flashColor);
        this.handFlash.material.rotation = Math.random() * 6.28;
        this.handFlash.scale.setScalar(0.25 + Math.random() * 0.15);
      }

      // Block under the crosshair. The war hammer instead outlines everything its swing would hit.
      const eye = viewer.eye(), d = GC.lookDir(viewer.yaw, viewer.pitch);
      const hit = this.game.world.raycast(eye.x, eye.y, eye.z, d.x, d.y, d.z, 5);
      const aim = this.game.hammerAim ? this.game.hammerAim(viewer) : null;
      this.showHammerAim(aim);
      if (hit && !WEAPONS[viewer.weapon].smash) {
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

    /** Warm outlines on the blocks (or the enemy) a war hammer swing would hit right now. */
    showHammerAim(aim) {
      if (!this.aimPool) {
        this.aimPool = [];
        this.aimMat = new THREE.LineBasicMaterial({ color: 0xffc860, transparent: true, opacity: 0.85 });
        this.aimEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.01, 1.01, 1.01));
        this.aimEdges.userData.shared = true;
        const body = new THREE.EdgesGeometry(new THREE.BoxGeometry(GC.ACTOR.HALF * 2 + 0.2, 1, GC.ACTOR.HALF * 2 + 0.2));
        body.userData.shared = true;
        this.aimBody = new THREE.LineSegments(body, new THREE.LineBasicMaterial({ color: 0xff7050, depthTest: false, transparent: true }));
        this.aimBody.renderOrder = 5;
      }
      if (this.aimBody.parent !== this.scene) this.scene.add(this.aimBody);
      const cells = aim && aim.cells ? aim.cells : [];
      while (this.aimPool.length < cells.length) this.aimPool.push(new THREE.LineSegments(this.aimEdges, this.aimMat));
      this.aimPool.forEach((m, i) => {
        if (m.parent !== this.scene) this.scene.add(m);
        m.visible = i < cells.length;
        if (m.visible) m.position.set(cells[i][0] + 0.5, cells[i][1] + 0.5, cells[i][2] + 0.5);
      });
      this.aimBody.visible = !!(aim && aim.victim);
      if (this.aimBody.visible) {
        const v = aim.victim, h = v.tall() + 0.1;
        this.aimBody.position.set(v.pos.x, v.pos.y + h / 2, v.pos.z);
        this.aimBody.scale.set(1, h, 1);
      }
    }

    /** Drop the painterly filter (the costliest pass) if frames stay slower than ~45 fps for 3 seconds. */
    watchFrameRate() {
      const now = performance.now(), ft = this.lastFrame ? (now - this.lastFrame) / 1000 : 0;
      this.lastFrame = now;
      if (this.lowFx || ft > 0.5) return; // ignore pauses and tab switches
      this.slowT = ft > 1 / 45 ? (this.slowT || 0) + ft : 0;
      if (this.slowT > 3) {
        this.lowFx = true;
        const m = this.passComp.m;
        m.fragmentShader = m.fragmentShader.replace('kuw(t, u, px)', 'raw');
        m.needsUpdate = true;
      }
    }

    render(dt, viewer, viewTeam) {
      this.watchFrameRate();
      // Red faces the other way down the arena, so mirror the sun to keep it low on the left of every player.
      const flip = viewTeam === 1 ? -1 : 1;
      this.sunDir.set(this.sunBase.x * flip, this.sunBase.y, this.sunBase.z * flip);
      if (this.cloudFlip !== flip) {
        // Clouds toward the sun glow gold; those away from it stay cool white.
        this.cloudFlip = flip;
        for (const c of this.clouds.children) {
          const dx = c.position.x - W / 2, dz = c.position.z - L / 2, len = Math.hypot(dx, dz) || 1;
          const k = Math.max(0, (dx * this.sunDir.x + dz * this.sunDir.z) / len / Math.hypot(this.sunDir.x, this.sunDir.z));
          c.material.color.setRGB(1, 1 - 0.12 * k * k, 1 - 0.3 * k * k);
        }
      }
      this.rebuild(4);
      this.updateAvatars(dt, viewer, viewTeam);
      this.updatePickups(dt, viewer);
      this.updateProjectiles();
      this.updateEffects(dt);
      this.updateSmoke(dt);
      this.updateCube();
      this.updateHand(dt, viewer);
      const cp = this.camera.position;
      this.sky.position.copy(cp);
      this.horizon.position.set(cp.x, GC.GROUND + 1, cp.z);
      const t = new THREE.Vector3(Math.round(cp.x), Math.round(cp.y), Math.round(cp.z));
      this.sun.target.position.copy(t);
      this.sun.position.copy(t).addScaledVector(this.sunDir, 90);
      for (const c of this.clouds.children) {
        c.position.x += dt * 1.2;
        if (c.position.x > W / 2 + 360) c.position.x -= 720;
      }
      this.renderer.setRenderTarget(this.rt);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.bloom();
      if (viewer) {
        this.renderer.clearDepth();
        this.renderer.render(this.handScene, this.handCamera);
      }
    }
  }

  GC.Renderer = Renderer;
})((globalThis.GC = globalThis.GC || {}));
