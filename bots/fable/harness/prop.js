'use strict';
// Scenario tests that hand a bot a prop directly (items are too rare to measure otherwise).
// node harness/prop.js "V2:C" homing 60 [maps]  -> bot 0 starts with the prop; prints how the round went
const { fork } = require('child_process');
const path = require('path');
const os = require('os');
if (process.argv[2] === '--child') {
  const H = require('./harness');
  const FILES = { V1: 'Fable 5.2bot(V1)(1).js', V2: 'Fable 5.2bot V2.js', A: 'rivalA.js', B: 'rivalB.js', C: 'rivalC.js' };
  const cache = {};
  const code = (n) => {
    if (cache[n]) return cache[n];
    const at = n.indexOf('@'), base = at < 0 ? n : n.slice(0, at);
    let src = H.loadBotFile(FILES[base] || base);
    if (at >= 0) for (const kv of n.slice(at + 1).split(';')) {
      const parts = kv.split('=');
      const re = new RegExp('(\\b' + parts[0] + ': )[-0-9.]+');
      if (!re.test(src)) throw new Error('no switch ' + parts[0]);
      src = src.replace(re, '$1' + parts[1]);
    }
    return (cache[n] = src);
  };
  process.on('message', (job) => {
    if (job.exit) process.exit(0);
    const bots = job.names.map((n) => ({ name: n, code: code(n) }));
    const r = H.runRound(job.seed, job.map, bots, { give: { id: job.who, type: job.prop, at: job.at } });
    process.send({ id: job.id, r: { winner: r.winner, reason: r.reason, deathLog: r.deathLog, uses: r.uses, errors: r.errors, errMsg: r.errMsg, time: r.time } });
  });
  process.send({ ready: true });
} else {
  const names = process.argv[2].split(':'), prop = process.argv[3], N = +(process.argv[4] || 40), maps = (process.argv[5] || 'grand,small').split(','), who = +(process.argv[6] || 0), at = +(process.argv[7] || 3);
  const jobs = [];
  for (const map of maps) for (let s = 1; s <= N; s++) jobs.push({ id: jobs.length, names, map, seed: s, prop, who, at });
  const res = jobs.map(() => null);
  let next = 0, done = 0;
  const NP = Math.min(jobs.length, +(process.env.NP || 10), os.cpus().length - 4);
  const report = () => {
    for (const map of maps) {
      const rs = jobs.filter((j) => j.map === map).map((j) => res[j.id]);
      let win = 0, lose = 0, to = 0, used = 0, killsBy = 0, died = 0, selfk = 0, err = 0, tUse = 0;
      const causes = {};
      for (const r of rs) {
        if (r.winner === who) win++; else if (r.winner != null) lose++; if (r.reason === 'timeout') to++;
        const key = prop === 'rapid' || prop === 'triple' ? prop : prop;
        if (r.uses[who][key]) used++;
        err += r.errors[who];
        for (const d of r.deathLog) {
          if (d.killer === who && d.victim !== who) { const c = d.cause + (d.kWeapon ? '+' + d.kWeapon : ''); causes[c] = (causes[c] || 0) + 1; killsBy++; }
          if (d.victim === who) { died++; if (d.suicide) selfk++; }
        }
      }
      console.log(names.join(':') + ' ' + map + ' [' + names[who] + ' gets ' + prop + ' @' + at + 's] n' + rs.length + ' win ' + win + ' lose ' + lose + ' timeout ' + to + ' usedProp ' + used + ' died ' + died + ' self ' + selfk + ' err ' + err + ' kills ' + JSON.stringify(causes));
    }
  };
  for (let p = 0; p < NP; p++) {
    const w = fork(__filename, ['--child']);
    const give = () => { if (next < jobs.length) w.send(jobs[next++]); else w.send({ exit: true }); };
    w.on('message', (m) => { if (m.ready) return give(); res[m.id] = m.r; done++; if (done === jobs.length) report(); give(); });
  }
}
