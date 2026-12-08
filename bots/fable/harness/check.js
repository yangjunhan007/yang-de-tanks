'use strict';
// Delivery checks for a bot file: the page's own lint, size, init time, and a fuzz run with malformed states.
// node harness/check.js "Fable 5.2bot V2.js"
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const H = require('./harness');
const file = process.argv[2] || 'Fable 5.2bot V2.js';
const code = H.loadBotFile(file);
console.log('file', file, 'bytes', Buffer.byteLength(code, 'utf8'), '(limit 204800)');

// ---- the page's lint
const html = fs.readFileSync(path.join(__dirname, '..', 'Tank Arena.html'), 'utf8');
const a = html.indexOf('/* Bot sandbox (browser)'), b = html.indexOf('/* Builds the text that is handed to each AI');
const ctx = { console };
ctx.self = ctx;
vm.createContext(ctx);
try {
  vm.runInContext(html.slice(a, b), ctx, { filename: 'sandbox.js' });
  const lint = ctx.TankBots.lintBot(code);
  console.log('lint ok:', lint.ok, 'errors:', JSON.stringify(lint.errors), 'warnings:', JSON.stringify(lint.warnings));
} catch (e) { console.log('lint could not run:', e.message); }

// ---- init time + fuzz
const E = H.ENGINE;
function fresh() {
  const sb = { console: { log() {}, warn() {}, error() {} }, performance: { now: () => Number(process.hrtime.bigint() / 1000n) / 1000 }, Date };
  sb.Math = Object.create(Math);
  vm.createContext(sb);
  vm.runInContext(code, sb, { filename: 'bot.js' });
  return sb;
}
for (const key of ['grand', 'small']) {
  const game = new E.Game({ slots: [0, 1, 2, 3].map((i) => ({ id: i, name: 'b' + i })), map: E.MAPS[key] });
  game.beginRound(7);
  const t0 = process.hrtime.bigint();
  const sb = fresh();
  sb.init(game.info(0));
  console.log(key, 'top-level + init ms', (Number(process.hrtime.bigint() - t0) / 1e6).toFixed(0), '(limit 2000)');
  let thrown = 0, bad = 0, n = 0, maxMs = 0;
  const rnd = E.mulberry32(99);
  const junk = [undefined, null, NaN, Infinity, -Infinity, 'x', {}, [], -1, 1e12];
  const pick = () => junk[Math.floor(rnd() * junk.length)];
  const call = (st) => {
    n++;
    const t = process.hrtime.bigint();
    let r;
    try { r = sb.decide(st); } catch (e) { thrown++; if (thrown <= 3) console.log('  THROW', String(e && e.stack || e).slice(0, 200)); return; }
    const ms = Number(process.hrtime.bigint() - t) / 1e6; if (ms > maxMs) maxMs = ms;
    if (!r || typeof r !== 'object' || !isFinite(r.move) || !isFinite(r.turn) || !isFinite(r.steer) || Math.abs(r.move) > 1 || Math.abs(r.turn) > 1 || Math.abs(r.steer) > 1 || typeof r.fire !== 'boolean' || typeof r.useProp !== 'boolean') { bad++; if (bad <= 3) console.log('  BAD', JSON.stringify(r)); }
  };
  // play a real round against idle tanks, corrupting the observation now and then
  for (let k = 0; k < 1500 && !game.roundOver; k++) {
    const st = game.observe(0);
    const mode = k % 9;
    if (mode === 3) { const keys = ['enemies', 'bullets', 'bombs', 'missiles', 'mines', 'items']; delete st[keys[k % keys.length]]; }
    else if (mode === 5 && st.enemies.length) { const e = st.enemies[k % st.enemies.length]; e.x = pick(); e.angle = pick(); e.weapon = pick(); }
    else if (mode === 6) { st.me.ammo = pick(); st.me.ammoRegenIn = pick(); st.me.fireCooldown = pick(); st.me.weapon = k % 2 ? { type: 'laser' } : { type: 'bogus', timeLeft: pick() }; }
    else if (mode === 7) { st.bullets.push({ id: pick(), owner: pick(), kind: 'frag', x: pick(), y: pick(), vx: pick(), vy: pick(), radius: pick(), timeLeft: pick() }); st.missiles.push({ id: 9e6 + k, owner: 2, x: pick(), y: pick(), vx: pick(), vy: pick(), timeLeft: pick() }); st.mines.push({ id: 8e6 + k, owner: 1, x: pick(), y: pick(), armed: pick(), timeLeft: pick() }); st.items.push({ id: 7e6 + k, type: pick(), x: pick(), y: pick(), timeLeft: pick() }); st.bombs.push({ id: 6e6 + k, owner: 3, x: pick(), y: pick(), vx: pick(), vy: pick(), fuseLeft: pick() }); }
    else if (mode === 8 && k % 27 === 8) { st.tick += 5; }
    call(st);
    const act = (i) => ({ move: i === 1 ? 1 : 0, turn: i === 2 ? 1 : 0.3, fire: (k + i * 7) % 20 === 0, useProp: false });
    game.step([sb.decide(game.observe(0)), act(1), act(2), act(3)]);
    if (k === 200) for (const t of game.tanks) if (t.id) t.weapon = { type: ['laser', 'homing', 'frag', 'mine'][t.id], t: null };
    if (k === 400) game.tanks[0].weapon = { type: 'homing', t: null };
    if (!game.tanks[0].alive) break;
  }
  call(null); call(undefined); call({}); call({ me: null }); call({ me: {} }); call({ me: { id: 0, alive: true }, enemies: [null, {}] });
  console.log(key, 'fuzz calls', n, 'thrown', thrown, 'bad outputs', bad, 'max ms', maxMs.toFixed(1));
}
