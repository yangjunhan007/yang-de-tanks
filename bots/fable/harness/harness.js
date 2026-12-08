// Offline Tank Arena harness: loads the engine out of Tank Arena.html,
// runs bot files in isolated vm contexts (like the page's workers), and
// reports per-bot round statistics.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const HTML = path.join(ROOT, 'Tank Arena.html');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadEngine() {
  const html = fs.readFileSync(HTML, 'utf8');
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const whole = blocks.find((b) => b.includes('TankEngine'));
  if (!whole) throw new Error('engine script not found');
  const cut = whole.indexOf('/* Bot sandbox (browser)');
  const src = cut > 0 ? whole.slice(0, cut) : whole;
  const ctx = { module: { exports: {} }, console, self: {} };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: 'TankArena.engine.js' });
  const E = ctx.module.exports;
  if (!E || !E.Game) throw new Error('engine export missing');
  return E;
}

const ENGINE = loadEngine();

// page placeholder bots (SENTRY / HUNTER / WANDERER) pulled from the same HTML
function loadPlaceholders() {
  const html = fs.readFileSync(HTML, 'utf8');
  const s = html.indexOf('const HUNTER');
  const e = html.indexOf('root.TankDemoBots');
  if (s < 0 || e < 0) return {};
  const src = html.slice(s, e).replace(/`;\s*$/, '`;') + '\nmodule.exports = { HUNTER, WANDERER, SENTRY };\n';
  const ctx = { module: { exports: {} }, console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: 'placeholders.js' });
  const out = {};
  const M = ctx.module.exports;
  if (M) {
    out.hunter = { name: 'hunter', code: M.HUNTER };
    out.wanderer = { name: 'wanderer', code: M.WANDERER };
    out.sentry = { name: 'sentry', code: M.SENTRY };
  }
  return out;
}
let PLACEHOLDERS = null;
try { PLACEHOLDERS = loadPlaceholders(); } catch (e) { PLACEHOLDERS = {}; }

function loadBotFile(file) {
  const full = path.isAbsolute(file) ? file : path.join(ROOT, file);
  return fs.readFileSync(full, 'utf8');
}

// one bot instance = one vm context (fresh per round, like the page)
function instantiate(code, seed) {
  const rng = mulberry32(seed);
  // FAKECLOCK=1 freezes the bots' clocks: every bot always gets its full search budget, so results do not
  // depend on how loaded this machine is (real timings are measured separately with perf.js)
  const fake = process.env.FAKECLOCK === '1';
  let tickClock = 0;
  const realNow = () => Number(process.hrtime.bigint() / 1000n) / 1000;
  const sandbox = {
    console: process.env.BOTLOG ? { log: (...x) => { if (String(x[0]).startsWith('SLOW')) console.log(...x); }, warn() {}, error() {} } : { log() {}, warn() {}, error() {} },
    performance: { now: fake ? () => (tickClock += 1e-4) : realNow },
  };
  if (fake) {
    const FD = function (...a) { return new Date(...a); };
    FD.now = () => 1700000000000 + Math.floor(tickClock += 1e-4);
    sandbox.Date = FD;
  } else sandbox.Date = Date;
  sandbox.Math = Object.create(Math);
  sandbox.Math.random = rng;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'bot.js', timeout: 2000 });
  if (typeof sandbox.init !== 'function' || typeof sandbox.decide !== 'function') {
    throw new Error('bot must define init() and decide()');
  }
  return sandbox;
}

function runRound(seed, mapKey, bots, opts) {
  opts = opts || {};
  const slots = bots.map((b, i) => ({ id: i, name: b.name }));
  const game = new ENGINE.Game({ slots, map: ENGINE.MAPS[mapKey] });
  game.beginRound(seed);
  const inst = [];
  const stats = bots.map(() => ({ calls: 0, msSum: 0, msMax: 0, over: 0, errors: 0, errMsg: '' }));
  for (let i = 0; i < bots.length; i++) {
    inst[i] = instantiate(bots[i].code, (seed ^ Math.imul(i + 1, 0x85EBCA6B)) >>> 0);
    try { inst[i].init(game.info(i)); } catch (e) { stats[i].errors++; stats[i].errMsg = 'init: ' + e.message; }
  }
  const deaths = [], picks = bots.map(() => ({})), uses = bots.map(() => ({})), trace = [];
  const times = [];
  const bInfo = new Map();
  let guard = 0;
  while (!game.roundOver && guard++ < 20000) {
    const obs = game.tanks.map((t, i) => (t.alive ? game.observe(i) : null));
    const acts = [];
    for (let i = 0; i < bots.length; i++) {
      if (!obs[i]) { acts[i] = null; continue; }
      const t0 = process.hrtime.bigint();
      let a = null;
      try { a = inst[i].decide(obs[i]); } catch (e) { stats[i].errors++; stats[i].errMsg = 'decide: ' + String((e && e.stack) || e).slice(0, 300); }
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      stats[i].calls++; stats[i].msSum += ms; if (ms > stats[i].msMax) stats[i].msMax = ms;
      if (ms > 20) stats[i].over++;
      if (opts.times === i) times.push(ms);
      acts[i] = a;
    }
    // pre-step snapshot for death forensics
    const pre = game.tanks.map((t) => ({ x: t.x, y: t.y, a: t.a, alive: t.alive, ammo: t.ammo, shield: t.shield, weapon: t.weapon ? t.weapon.type : null }));
    const preB = game.bullets.map((b) => ({ id: b.id, owner: b.owner, x: b.x, y: b.y, age: b.age }));
    for (const b of game.bullets) {
      const r = bInfo.get(b.id);
      if (!r) bInfo.set(b.id, { vx: b.vx, vy: b.vy, bounces: 0 });
      else if (r.vx !== b.vx || r.vy !== b.vy) { r.bounces++; r.vx = b.vx; r.vy = b.vy; }
    }
    if (opts.give && !opts.give.done && game.phase === 'fight' && game.time >= opts.give.at) {
      const gt = game.tanks[opts.give.id], ty = opts.give.type;
      if (gt.alive) {
        if (ty === 'shield') gt.shield = true;
        else gt.weapon = { type: ty, t: (ty === 'rapid' || ty === 'triple') ? game.cfg.props[ty].duration : null };
      }
      opts.give.done = true;
    }
    game.step(acts);
    if (opts.trace) {
      const me0 = game.tanks[0];
      trace.push({
        t: game.time, tanks: game.tanks.map((t) => ({ x: t.x, y: t.y, a: t.a, alive: t.alive, ammo: t.ammo, shield: t.shield, weapon: t.weapon ? t.weapon.type : null })),
        acts: acts.map((a) => (a ? { move: +a.move || 0, turn: +a.turn || 0, fire: !!a.fire } : null)),
        fires: game.events.filter((e) => e.type === 'fire').map((e) => e.id + ':' + e.kind),
        los: game.tanks.map((t) => ENGINE.geom.segmentClear(game.map.walls, me0.x, me0.y, t.x, t.y, 3.5)),
        nb: game.bullets.length,
      });
    }
    for (const e of game.events) {
      if (e.type === 'pickup') picks[e.id][e.item] = (picks[e.id][e.item] || 0) + 1;
      else if (e.type === 'fire' && e.kind !== 'bullet') uses[e.id][e.kind] = (uses[e.id][e.kind] || 0) + 1;
      else if (e.type === 'kill') {
        const v = pre[e.victim], k = e.killer != null && e.killer >= 0 ? pre[e.killer] : null;
        const live = new Set(game.bullets.map((b) => b.id));
        let bb = null, bd = 1e9;
        for (const b of preB) {
          if (live.has(b.id) || b.owner !== e.killer) continue;
          const d = Math.hypot(b.x - v.x, b.y - v.y);
          if (d < bd) { bd = d; bb = b; }
        }
        deaths.push({
          victim: e.victim, killer: e.killer, cause: e.cause, suicide: !!e.suicide, t: +game.time.toFixed(2),
          dist: k ? Math.round(Math.hypot(k.x - v.x, k.y - v.y)) : -1,
          bAge: bb ? +bb.age.toFixed(2) : -1, bBounces: bb && bInfo.get(bb.id) ? bInfo.get(bb.id).bounces : -1,
          vAmmo: v.ammo, vWeapon: v.weapon, vShield: v.shield, kWeapon: k ? k.weapon : null,
          alive: pre.filter((p) => p.alive).length,
        });
      }
    }
  }
  const res = game.result || { winner: null, reason: 'stuck' };
  return {
    deathLog: deaths, picks, uses, trace: opts.trace ? trace : undefined, times,
    seed, map: mapKey, winner: res.winner, reason: res.reason, time: game.time,
    deaths: game.totals.map((t) => t.deaths),
    kills: game.totals.map((t) => t.kills),
    suicides: game.totals.map((t) => t.suicides),
    shots: game.totals.map((t) => t.shots),
    ms: stats.map((s) => s.calls ? s.msSum / s.calls : 0),
    msMax: stats.map((s) => s.msMax),
    over: stats.map((s) => s.over),
    errors: stats.map((s) => s.errors),
    errMsg: stats.map((s) => s.errMsg),
  };
}

function runSeries(label, mapKey, bots, seeds) {
  const agg = bots.map((b) => ({ name: b.name, wins: 0, points: 0, kills: 0, deaths: 0, suicides: 0, shots: 0, rounds: 0, timeouts: 0, msSum: 0, msMax: 0, over: 0, errors: 0, errMsg: '' }));
  const rounds = [];
  for (const seed of seeds) {
    const r = runRound(seed, mapKey, bots);
    rounds.push(r);
    for (let i = 0; i < bots.length; i++) {
      const a = agg[i];
      a.rounds++;
      if (r.winner === i) { a.wins++; a.points++; }
      if (r.reason === 'timeout') a.timeouts++;
      a.kills += r.kills[i]; a.deaths += r.deaths[i]; a.suicides += r.suicides[i]; a.shots += r.shots[i];
      a.msSum += r.ms[i]; if (r.msMax[i] > a.msMax) a.msMax = r.msMax[i];
      a.over += r.over[i]; a.errors += r.errors[i];
      if (r.errMsg[i]) a.errMsg = r.errMsg[i];
    }
  }
  const n = seeds.length;
  console.log(`\n== ${label} · ${mapKey} · ${n} rounds ==`);
  for (let i = 0; i < bots.length; i++) {
    const a = agg[i];
    console.log(`${a.name.padEnd(22)} wins ${String(a.wins).padStart(4)} (${(100 * a.wins / n).toFixed(1)}%)  kills ${a.kills} deaths ${a.deaths} suicides ${a.suicides} shots ${a.shots} timeouts ${a.timeouts} avg ${(a.msSum / n).toFixed(2)}ms max ${a.msMax.toFixed(1)}ms over20 ${a.over} err ${a.errors}${a.errMsg ? ' [' + a.errMsg + ']' : ''}`);
  }
  return { label, map: mapKey, n, agg, rounds };
}

module.exports = { ENGINE, runRound, runSeries, loadBotFile, PLACEHOLDERS };
