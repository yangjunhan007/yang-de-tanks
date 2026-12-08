'use strict';
// single-process timing profile: node harness/perf.js "V2:A:B:C" grand 1 6
const H = require('./harness');
const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', A: 'rivalA.js', B: 'rivalB.js', C: 'rivalC.js' };
const names = process.argv[2].split(':'), map = process.argv[3], s0 = +process.argv[4], s1 = +process.argv[5];
const bots = names.map((n) => ({ name: n, code: H.loadBotFile(FILES[n] || n) }));
const all = [];
let errs = 0, msg = '';
for (let seed = s0; seed <= s1; seed++) {
  const r = H.runRound(seed, map, bots, { times: 0 });
  for (const v of r.times) all.push(v);
  errs += r.errors[0]; if (r.errMsg[0]) msg = r.errMsg[0];
}
all.sort((a, b) => a - b);
const q = (p) => all[Math.min(all.length - 1, Math.floor(all.length * p))];
const cnt = (t) => all.filter((v) => v > t).length;
console.log(names[0], map, 'ticks', all.length, 'avg', (all.reduce((a, b) => a + b, 0) / all.length).toFixed(2), 'p50', q(0.5).toFixed(2), 'p90', q(0.9).toFixed(2), 'p99', q(0.99).toFixed(2), 'p999', q(0.999).toFixed(2), 'max', all[all.length - 1].toFixed(2),
  '>6ms', cnt(6), '>8ms', cnt(8), '>10ms', cnt(10), '>14ms', cnt(14), '>20ms', cnt(20), 'err', errs, msg);
