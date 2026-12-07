// Headless bot-vs-bot matches: node test/sim.js [matches] [blueDiff] [redDiff]
'use strict';
for (const f of ['config', 'world', 'nav', 'game', 'bot']) require(`../js/sim/${f}.js`);
const GC = globalThis.GC;

const [matches = 1, blue = 'medium', red = 'medium'] = process.argv.slice(2);

for (let m = 0; m < +matches; m++) {
  const game = new GC.Game({ seed: 100 + m, allyDiff: blue, enemyDiff: red, humanPlayer: false });
  const stats = {};
  const bump = (k) => (stats[k] = (stats[k] || 0) + 1);
  const best = [99, 99];
  const t0 = Date.now();
  const dt = 1 / 30;
  while (!game.over && game.elapsed < 1800) {
    game.update(dt);
    for (const e of game.events) {
      if (e.type === 'assemble') bump('built:' + e.weapon);
      else if (e.type === 'cube') bump('cube:' + e.what);
      else if (e.type === 'death') bump('death:' + e.cause);
      else if (e.type === 'break' || e.type === 'place') bump(e.type);
    }
    game.events.length = 0;
    const c = game.cube.carrier;
    if (c) {
      const left = Math.abs(game.targetPad(c.team).z - c.pos.z);
      best[c.team] = Math.min(best[c.team], left);
    }
    for (const a of game.actors) {
      if (![a.pos.x, a.pos.y, a.pos.z, a.yaw].every(Number.isFinite)) throw new Error('NaN actor ' + a.name);
    }
  }
  const team = (t) => game.actors.filter((a) => a.team === t);
  const sum = (t, k) => team(t).reduce((n, a) => n + a[k], 0);
  console.log(`match ${m}: ${blue} vs ${red} -> score ${game.score.join('-')} winner ${game.winner} ` +
    `at ${(game.elapsed / 60).toFixed(1)}min, kills ${sum(0, 'kills')}-${sum(1, 'kills')}, wall ${(Date.now() - t0) / 1000}s`);
  console.log('   closest carry to target (blocks):', best.map(Math.round).join(' / '));
  console.log('  ', Object.entries(stats).sort().map(([k, v]) => `${k}=${v}`).join(' '));
}
