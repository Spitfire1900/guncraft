// Watches actors after each sim step and reports footfalls and landings. Purely an observer, so
// the sim emits nothing extra and headless matches pay nothing.
(function (GC) {
  'use strict';

  const MOVING = 1.5;      // blocks per second below which nobody makes a step
  const SPRINTING = 5.2;   // walking is 4.8, sprinting 6.6
  const LAND_SPEED = 5;    // falling slower than this lands silently

  class Footsteps {
    /** opts.jumps: also report take-offs ({ kind: 'jump' }). */
    constructor(opts = {}) {
      this.tracks = new WeakMap();
      this.jumps = !!opts.jumps;
    }

    /** Block id under an actor's feet (checking the corners when hanging over a ledge). */
    ground(world, p) {
      const y = Math.floor(p.y - 0.05), r = GC.ACTOR.HALF - 0.01;
      for (const [dx, dz] of [[0, 0], [-r, -r], [r, -r], [-r, r], [r, r]]) {
        const id = world.get(Math.floor(p.x + dx), y, Math.floor(p.z + dz));
        if (id) return id;
      }
      return 0;
    }

    /** Calls report({ actor, kind: 'step'|'land'|'jump', block, strength }) for whatever just happened. */
    update(game, dt, report) {
      for (const a of game.actors) {
        let t = this.tracks.get(a);
        const p = a.pos;
        const moved = t ? Math.hypot(p.x - t.x, p.z - t.z) : 0;
        // New, dead or just respawned/teleported: start over without making a sound.
        if (!t || !a.alive || !t.alive || moved > 2) {
          this.tracks.set(a, { x: p.x, z: p.z, alive: a.alive, onGround: true, vy: 0, walked: 1.4 });
          continue;
        }
        t.x = p.x;
        t.z = p.z;
        if (!a.onGround) {
          // Leaving the ground upward under your own power is a jump; walking off a ledge is silent.
          if (this.jumps && t.onGround && a.input.jump && a.vel.y > 3) {
            const under = { x: p.x, y: p.y - a.vel.y * dt, z: p.z };
            report({ actor: a, kind: 'jump', block: this.ground(game.world, under) || 2, strength: 1 });
          }
          t.onGround = false;
          t.vy = a.vel.y; // the sim zeroes this on touchdown, so remember it
          continue;
        }
        const fall = t.onGround ? 0 : -t.vy;
        t.onGround = true;
        if (fall > LAND_SPEED) {
          t.walked = 0;
          report({ actor: a, kind: 'land', block: this.ground(game.world, p), strength: GC.clamp(fall / 12, 0.5, 1.3) });
          continue;
        }
        const speed = moved / dt;
        if (speed < MOVING || !(a.input.forward || a.input.strafe)) {
          t.walked = 1.4; // the first step after standing comes quickly
          continue;
        }
        const sprint = speed > SPRINTING;
        t.walked += moved;
        if (t.walked < (sprint ? 2.3 : 2)) continue;
        t.walked = 0;
        report({ actor: a, kind: 'step', block: this.ground(game.world, p), strength: sprint ? 1.25 : a.crouching ? 0.3 : 0.8 });
      }
    }
  }

  GC.Footsteps = Footsteps;
})((globalThis.GC = globalThis.GC || {}));
