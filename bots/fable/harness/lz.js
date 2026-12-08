'use strict';
const H = require('./harness');
const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', C: 'rivalC.js', A: 'rivalA.js' };
const map = process.argv[2] || 'grand', n = +(process.argv[3] || 8), opp = process.argv[4] || 'C';
const bots = [{ name: opp, code: H.loadBotFile(FILES[opp]) }, { name: 'V2', code: H.loadBotFile(FILES.V2) }];
for (let seed = 1; seed <= n; seed++) {
  const r = H.runRound(seed, map, bots, { give: { id: 0, type: 'laser', at: 3 }, trace: true });
  const d = r.deathLog.find((x) => x.victim === 1);
  if (!d) { console.log(seed, 'survived', r.reason); continue; }
  const T = r.trace, end = T.findIndex((x) => x.t >= d.t - 1e-6);
  const s0 = T[Math.max(0, end - 1)], me = s0.tanks[1], he = s0.tanks[0];
  // how long between him getting the laser and firing, and was I visible / moving
  let moved = 0; for (let i = Math.max(1, end - 30); i <= end - 1; i++) moved += Math.hypot(T[i].tanks[1].x - T[i - 1].tanks[1].x, T[i].tanks[1].y - T[i - 1].tanks[1].y);
  console.log(seed, d.cause, 't', d.t, 'dist', d.dist, 'directLOS', H.ENGINE.geom.segmentClear(H.ENGINE.buildMap(H.ENGINE.MAPS[map], H.ENGINE.CONFIG).walls, me.x, me.y, he.x, he.y, 0), 'movedLast30', moved.toFixed(0), 'hisTurnLast30', (() => { let a = 0; for (let i = Math.max(1, end - 30); i <= end - 1; i++) a += Math.abs(T[i].tanks[0].a - T[i - 1].tanks[0].a); return a.toFixed(2); })());
}
