'use strict';
// node harness/find.js "V1:C" small 1 30 [maxDist=150] [back=60]  -> first seed where bot 0 dies close, with trace
const H = require('./harness');
const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', A: 'rivalA.js', B: 'rivalB.js', C: 'rivalC.js' };
const names = process.argv[2].split(':'), map = process.argv[3], s0 = +process.argv[4], s1 = +process.argv[5], maxD = +(process.argv[6] || 150), back = +(process.argv[7] || 60), skip = +(process.argv[8] || 0);
const bots = names.map((n) => ({ name: n, code: H.loadBotFile(FILES[n] || n) }));
const na = (a) => { a %= 2 * Math.PI; if (a > Math.PI) a -= 2 * Math.PI; else if (a <= -Math.PI) a += 2 * Math.PI; return a; };
let found = 0;
for (let seed = s0; seed <= s1; seed++) {
  const r = H.runRound(seed, map, bots, { trace: true });
  const d = r.deathLog.find((x) => x.victim === 0 && !x.suicide && x.dist >= 0 && x.dist <= maxD);
  if (!d) continue;
  if (found++ < skip) continue;
  console.log('seed', seed, JSON.stringify(d));
  const T = r.trace, end = T.findIndex((x) => x.t >= d.t - 1e-6);
  for (let i = Math.max(0, end - back); i <= end; i++) {
    const s = T[i], me = s.tanks[0];
    if (!(i % 3 === 0 || s.fires.length || i >= end - 2)) continue;
    let line = s.t.toFixed(2).padStart(6) + ' me(' + me.x.toFixed(0) + ',' + me.y.toFixed(0) + ') am' + me.ammo + (me.shield ? 'S' : '') + (me.weapon ? '[' + me.weapon + ']' : '') + ' mv' + (s.acts[0] ? s.acts[0].move.toFixed(1) + '/' + s.acts[0].turn.toFixed(1) : '--');
    for (let j = 1; j < s.tanks.length; j++) {
      if (!s.tanks[j].alive) continue;
      const o = s.tanks[j], dist = Math.hypot(o.x - me.x, o.y - me.y);
      line += ' | e' + j + '(' + o.x.toFixed(0) + ',' + o.y.toFixed(0) + ') d' + dist.toFixed(0) + ' am' + o.ammo + (o.shield ? 'S' : '') + (o.weapon ? '[' + o.weapon + ']' : '') + ' myOff' + na(Math.atan2(o.y - me.y, o.x - me.x) - me.a).toFixed(2) + ' hisOff' + na(Math.atan2(me.y - o.y, me.x - o.x) - o.a).toFixed(2) + ' los' + (s.los[j] ? 1 : 0);
    }
    if (s.fires.length) line += '  FIRE:' + s.fires.join(',');
    console.log(line + ' nb' + s.nb);
  }
  break;
}
