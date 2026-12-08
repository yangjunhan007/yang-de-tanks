'use strict';
// compact summary of one or more out-*.json: node harness/sum.js v2a v2b
for (const tag of process.argv.slice(2)) {
  const d = require('./out-' + tag + '.json');
  console.log('## ' + tag);
  let tw = 0, tn = 0;
  for (const g of d.summary) {
    const b = g.bots[0];
    tw += b.wins; tn += g.n;
    const others = g.bots.slice(1).map((o) => o.name.replace(/^.*[\/]/, '') + ':' + o.wins).join(' ');
    console.log((g.spec.replace(/harness\/snap\//g, '') + ' ' + g.map).padEnd(30) + ' win ' + String(b.wins).padStart(3) + '/' + g.n + ' deaths ' + String(b.deaths).padStart(2) + ' self ' + b.suicides + ' TO ' + String(g.timeouts).padStart(2) + ' draw ' + g.draws + ' kills ' + String(b.kills).padStart(3) + ' shots ' + String(b.shots).padStart(4) + ' max ' + b.msMax.toFixed(0) + 'ms ov ' + b.over + ' err ' + b.errors + ' | ' + others + ' | died ' + JSON.stringify(b.causes));
  }
  console.log('TOTAL wins ' + tw + '/' + tn + ' = ' + (100 * tw / tn).toFixed(1) + '%');
}
