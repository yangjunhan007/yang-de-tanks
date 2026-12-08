'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./harness');

const V1 = H.loadBotFile('Fable 5.2bot(V1)(1).js');
const A = H.loadBotFile('rivalA.js');
const B = H.loadBotFile('rivalB.js');
const C = H.loadBotFile('rivalC.js');

const N = +(process.argv[2] || 50);
const only = process.argv[3] || 'all';
const seeds = []; for (let i = 1; i <= N; i++) seeds.push(i);

const scenarios = [
  ['S1 vs A', [{ name: 'FableV1', code: V1 }, { name: 'rivalA', code: A }]],
  ['S2 vs B', [{ name: 'FableV1', code: V1 }, { name: 'rivalB', code: B }]],
  ['S3 vs C', [{ name: 'FableV1', code: V1 }, { name: 'rivalC', code: C }]],
  ['S4 four', [{ name: 'FableV1', code: V1 }, { name: 'rivalA', code: A }, { name: 'rivalB', code: B }, { name: 'rivalC', code: C }]],
];

const out = [];
const t0 = Date.now();
for (const [label, bots] of scenarios) {
  if (only !== 'all' && !label.includes(only)) continue;
  for (const map of ['grand', 'small']) {
    out.push(H.runSeries(label, map, bots, seeds));
  }
}
fs.writeFileSync(path.join(__dirname, 'baseline-v1.json'), JSON.stringify(out, null, 1));
console.log('\nElapsed', ((Date.now() - t0) / 1000).toFixed(1) + 's');
