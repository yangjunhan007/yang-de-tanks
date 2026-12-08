'use strict';
// node harness/replay.js "V1:C" grand 7 [victim=0] [ticksBack=150]
const H = require('./harness');
const E = H.ENGINE;
const vm = require('vm');
const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', A: 'rivalA.js', B: 'rivalB.js', C: 'rivalC.js' };
const names = process.argv[2].split(':'), map = process.argv[3], seed = +process.argv[4], vic = +(process.argv[5] || 0), back = +(process.argv[6] || 150);
const bots = names.map((n) => ({ name: n, code: H.loadBotFile(FILES[n] || n) }));
const r = H.runRound(seed, map, bots, { trace: true });
const T = r.trace;
let end = T.length - 1;
const d = r.deathLog.find((x) => x.victim === vic);
console.log('result', r.winner, r.reason, r.time.toFixed(2), JSON.stringify(r.deathLog));
if (d) end = T.findIndex((x) => x.t >= d.t - 1e-6);
if (end < 0) end = T.length - 1;
const na = (a) => { a %= 2 * Math.PI; if (a > Math.PI) a -= 2 * Math.PI; else if (a <= -Math.PI) a += 2 * Math.PI; return a; };
for (let i = Math.max(0, end - back); i <= end; i++) {
  const s = T[i], me = s.tanks[vic];
  if (!(i % 4 === 0 || s.fires.length || i >= end - 3)) continue;
  let line = s.t.toFixed(2).padStart(6) + ' me(' + me.x.toFixed(0) + ',' + me.y.toFixed(0) + ') am' + me.ammo + (me.shield ? 'S' : '') + (me.weapon ? '[' + me.weapon + ']' : '') + ' mv' + (s.acts[vic] ? s.acts[vic].move.toFixed(1) + '/' + s.acts[vic].turn.toFixed(1) : '--');
  for (let j = 0; j < s.tanks.length; j++) {
    if (j === vic || !s.tanks[j].alive) continue;
    const o = s.tanks[j], dist = Math.hypot(o.x - me.x, o.y - me.y);
    const myOff = na(Math.atan2(o.y - me.y, o.x - me.x) - me.a), hisOff = na(Math.atan2(me.y - o.y, me.x - o.x) - o.a);
    line += ' | e' + j + ' d' + dist.toFixed(0) + ' am' + o.ammo + (o.shield ? 'S' : '') + (o.weapon ? '[' + o.weapon + ']' : '') + ' myOff' + myOff.toFixed(2) + ' hisOff' + hisOff.toFixed(2) + ' los' + (s.los[j] ? 1 : 0);
  }
  if (s.fires.length) line += '  FIRE:' + s.fires.join(',');
  line += ' nb' + s.nb;
  console.log(line);
}
