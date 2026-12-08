'use strict';
// node harness/par.js "V2:A,V2:C,V2:A:B:C" 40 [maps=grand,small] [seedStart=1] [tag]
const { fork } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', A: 'rivalA.js', B: 'rivalB.js', C: 'rivalC.js' };
const specs = (process.argv[2] || 'V2:A').split(',');
const N = +(process.argv[3] || 20);
const maps = (process.argv[4] || 'grand,small').split(',');
const seed0 = +(process.argv[5] || 1);
const tag = process.argv[6] || '';
const jobs = [];
const groups = [];
for (const spec of specs) for (const map of maps) {
  const names = spec.split(':');
  const bots = names.map((n, i) => { const at = n.indexOf('@'), b = at < 0 ? n : n.slice(0, at); return { name: n + (names.indexOf(n) !== i ? '#' + i : ''), file: (FILES[b] || b) + (at < 0 ? '' : n.slice(at)) }; });
  groups.push({ spec, map, bots, res: [] });
  for (let s = 0; s < N; s++) jobs.push({ id: jobs.length, g: groups.length - 1, seed: seed0 + s, map, bots });
}
const NP = Math.min(jobs.length, Math.max(2, Math.min(+(process.env.NP || 10), os.cpus().length - 4)));
let next = 0, done = 0;
const t0 = Date.now();
function report() {
  const out = [];
  for (const g of groups) {
    const n = g.res.length;
    console.log('\n== ' + g.spec + ' · ' + g.map + ' · ' + n + ' rounds ==');
    let to = 0, draw = 0;
    for (const r of g.res) { if (r.reason === 'timeout') to++; else if (r.reason === 'draw') draw++; }
    const row = { spec: g.spec, map: g.map, n, timeouts: to, draws: draw, bots: [] };
    g.bots.forEach((b, i) => {
      let w = 0, k = 0, d = 0, su = 0, sh = 0, ms = 0, mx = 0, ov = 0, er = 0, em = '';
      const causes = {}, pk = {}, us = {};
      for (const r of g.res) {
        if (r.winner === i) w++;
        k += r.kills[i]; d += r.deaths[i]; su += r.suicides[i]; sh += r.shots[i]; ms += r.ms[i]; if (r.msMax[i] > mx) mx = r.msMax[i]; ov += r.over[i]; er += r.errors[i]; if (r.errMsg[i]) em = r.errMsg[i];
        for (const dl of r.deathLog) if (dl.victim === i) { const c = dl.suicide ? 'self-' + dl.cause : dl.cause; causes[c] = (causes[c] || 0) + 1; }
        if (r.picks) for (const t in r.picks[i]) pk[t] = (pk[t] || 0) + r.picks[i][t];
        if (r.uses) for (const t in r.uses[i]) us[t] = (us[t] || 0) + r.uses[i][t];
      }
      console.log(b.name.padEnd(8) + ' win ' + String(w).padStart(3) + ' (' + (100 * w / n).toFixed(1).padStart(5) + '%) kills ' + String(k).padStart(3) + ' deaths ' + String(d).padStart(3) + ' self ' + su + ' shots ' + String(sh).padStart(5) + ' avg ' + (ms / n).toFixed(2) + 'ms max ' + mx.toFixed(1) + ' over20 ' + ov + ' err ' + er + ' died:' + JSON.stringify(causes) + ' picks:' + JSON.stringify(pk) + ' used:' + JSON.stringify(us) + (em ? ' [' + em + ']' : ''));
      row.bots.push({ name: b.name, wins: w, kills: k, deaths: d, suicides: su, shots: sh, ms: ms / n, msMax: mx, over: ov, errors: er, causes, picks: pk, uses: us });
    });
    console.log('timeouts ' + to + ' draws ' + draw);
    out.push(row);
  }
  console.log('\nElapsed ' + ((Date.now() - t0) / 1000).toFixed(1) + 's with ' + NP + ' procs');
  if (tag) fs.writeFileSync(path.join(__dirname, 'out-' + tag + '.json'), JSON.stringify({ summary: out, rounds: groups.map((g) => ({ spec: g.spec, map: g.map, res: g.res })) }));
}
for (let p = 0; p < NP; p++) {
  const w = fork(path.join(__dirname, 'worker.js'));
  const give = () => { if (next < jobs.length) w.send(jobs[next++]); else w.send({ exit: true }); };
  w.on('message', (m) => {
    if (m.ready) return give();
    const job = jobs[m.id];
    if (m.r.fatal) {
      console.log('FATAL', job.seed, m.r.fatal);
      const z = () => job.bots.map(() => 0);
      m.r = { winner: null, reason: 'fatal', kills: z(), deaths: z(), suicides: z(), shots: z(), ms: z(), msMax: z(), over: z(), errors: job.bots.map(() => 1), errMsg: job.bots.map(() => 'fatal'), deathLog: [], seed: job.seed };
    }
    groups[job.g].res.push(m.r);
    done++;
    if (tag && done % 40 === 0 && done < jobs.length) {
      const lines = groups.map((g) => g.spec + ' ' + g.map + ' n' + g.res.length + ' ' + g.bots.map((b, i) => g.res.filter((r) => r.winner === i).length).join('-') + ' to' + g.res.filter((r) => r.reason === 'timeout').length);
      fs.writeFileSync(path.join(__dirname, 'prog-' + tag + '.txt'), done + '/' + jobs.length + ' ' + ((Date.now() - t0) / 1000).toFixed(0) + 's\n' + lines.join('\n') + '\n');
    }
    if (done === jobs.length) report();
    give();
  });
}
