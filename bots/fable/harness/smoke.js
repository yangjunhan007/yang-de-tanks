'use strict';
const H = require('./harness');

const V1 = H.loadBotFile('Fable 5.2bot(V1)(1).js');
const A = H.loadBotFile('rivalA.js');
const B = H.loadBotFile('rivalB.js');
const C = H.loadBotFile('rivalC.js');

const bots = [{ name: 'FableV1', code: V1 }, { name: 'rivalB', code: B }];
const seeds = [1, 2, 3];
for (const map of ['small', 'grand']) {
  for (const s of seeds) {
    const r = H.runRound(s, map, bots);
    console.log(map, s, 'winner', r.winner, 'reason', r.reason, 't', r.time.toFixed(1), 'msg', r.errMsg);
  }
}
