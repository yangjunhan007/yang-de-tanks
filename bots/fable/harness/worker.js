'use strict';
const H = require('./harness');
const cache = {};
// "file.js@PB=0;URG=0" rewrites the K switches of a bot so that variants can be A/B tested
function code(f) {
  if (cache[f]) return cache[f];
  const at = f.indexOf('@');
  let src = H.loadBotFile(at < 0 ? f : f.slice(0, at));
  if (at >= 0) for (const kv of f.slice(at + 1).split(';')) {
    const parts = kv.split('=');
    const re = new RegExp('(\\b' + parts[0] + ': )[-0-9.]+');
    if (!re.test(src)) throw new Error('no switch ' + parts[0]);
    src = src.replace(re, '$1' + parts[1]);
  }
  return (cache[f] = src);
}
process.on('message', (job) => {
  if (job.exit) process.exit(0);
  let r;
  try { r = H.runRound(job.seed, job.map, job.bots.map((b) => ({ name: b.name, code: code(b.file) }))); }
  catch (e) { r = { fatal: String((e && e.stack) || e) }; }
  process.send({ id: job.id, r });
});
process.send({ ready: true });
