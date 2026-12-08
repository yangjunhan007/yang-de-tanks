'use strict';
// coarse timeline of a round: node harness/stale.js "V2:C" grand 15 [everyTicks=60]
const H = require('./harness');
const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', A: 'rivalA.js', B: 'rivalB.js', C: 'rivalC.js' };
const names = process.argv[2].split(':'), map = process.argv[3], seed = +process.argv[4], every = +(process.argv[5] || 60);
const bots = names.map((n) => ({ name: n, code: H.loadBotFile(FILES[n] || n) }));
const r = H.runRound(seed, map, bots, { trace: true });
console.log('result', r.winner, r.reason, r.time.toFixed(1), 'shots', r.shots.join('/'));
const T = r.trace;
let losN = 0, n = 0, fires = [0, 0], moved = 0, px = 0, py = 0, dsum = 0;
for (let i = 0; i < T.length; i++) {
  const s = T[i], me = s.tanks[0], o = s.tanks[1];
  if (!me.alive || !o.alive) break;
  n++; if (s.los[1]) losN++;
  for (const f of s.fires) fires[+f.split(':')[0]]++;
  if (i > 0) moved += Math.hypot(me.x - px, me.y - py);
  px = me.x; py = me.y; dsum += Math.hypot(o.x - me.x, o.y - me.y);
  if (n === every) {
    console.log(s.t.toFixed(0).padStart(4) + 's d' + (dsum / n).toFixed(0).padStart(4) + ' los' + (100 * losN / n).toFixed(0).padStart(3) + '% myShots ' + fires[0] + ' his ' + fires[1] + ' moved ' + moved.toFixed(0).padStart(4) + ' am ' + me.ammo + '/' + o.ammo + (me.weapon ? ' me[' + me.weapon + ']' : '') + (o.weapon ? ' he[' + o.weapon + ']' : '') + (me.shield ? ' meS' : '') + (o.shield ? ' heS' : ''));
    n = 0; losN = 0; fires = [0, 0]; moved = 0; dsum = 0;
  }
}
