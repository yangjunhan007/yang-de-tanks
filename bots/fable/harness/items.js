'use strict';
// item conversion analysis: node harness/items.js v2a v1base
const agg = {};
for (const tag of process.argv.slice(2)) {
  const d = require('./out-' + tag + '.json');
  for (const g of d.rounds) {
    const n = g.spec.split(':').length;
    const kind = n === 2 ? '1v1' : 'ffa';
    for (const r of g.res) {
      if (!r.picks) continue;
      for (let i = 0; i < n; i++) {
        const who = (i === 0 ? 'ME' : 'OPP') + ' ' + kind;
        const A = agg[who] || (agg[who] = {});
        const any = Object.keys(r.picks[i]).length > 0;
        const keys = any ? Object.keys(r.picks[i]) : ['(none)'];
        for (const k of keys) {
          const a = A[k] || (A[k] = { n: 0, win: 0, die: 0 });
          a.n++; if (r.winner === i) a.win++; if (r.deaths[i]) a.die++;
        }
      }
      // kills by cause for bot 0
      const K = agg['KILLS_BY_ME ' + kind] || (agg['KILLS_BY_ME ' + kind] = {});
      for (const dl of r.deathLog) if (dl.killer === 0 && dl.victim !== 0) { const c = dl.cause + (dl.kWeapon && dl.cause === 'bullet' ? '+' + dl.kWeapon : ''); K[c] = (K[c] || { n: 0 }); K[c].n++; }
    }
  }
}
for (const who of Object.keys(agg).sort()) {
  console.log(who + ': ' + Object.keys(agg[who]).sort().map((k) => { const a = agg[who][k]; return k + ' n' + a.n + (a.win != null ? ' w' + (100 * a.win / a.n).toFixed(0) + '% d' + (100 * a.die / a.n).toFixed(0) + '%' : ''); }).join(' | '));
}
