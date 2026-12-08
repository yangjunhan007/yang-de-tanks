/* =====================================================================
 * Tank Arena — V9 "Foresight" (single-file bot, fully self-written)
 * Usage: load as bot code; defines top-level init(info) and decide(state).
 * No third-party bot source was read or reused: all logic is original.
 *
 * V9 = V8-verified core (zero regressions vs V8) + V9.0 evaluation library.
 *
 * What V9 ships in the bot:
 *   - the full V8 engine: regime layer (DUEL/FFA_MID/WEAK/CHAOS/EVADE),
 *     deterministic WORK-budget degradation ladder, AABB wall push-out,
 *     multi-bot search-horizon tuning gated to >=2 enemies alive;
 *   - V9 parameter namespace (v9path/engageV9/aimCarry/sms/... ) reserved
 *     for the V9.1-V9.5 modules, shipped disabled.
 *
 * What was built and measured for V9.1-V9.5 (all modules were implemented
 * in arena/v9/src.js and A/B tested under the frozen-clock deterministic
 * harness; none could be shown to be non-regressing, so all are disabled):
 *   V9.1 danger-influence map + A* travel pathing (weighted danger field)
 *   V9.1 EV engagement scheduler (PRESS / TRADE / RESET / LOOT + hysteresis)
 *   V9.2 aim-carry waypoint selection, shoot-move-shoot range jitter
 *   V9.3 clearance-based loot safety window (near-term survivability)
 *   V9.4 chaos retreat/exposure module
 *   V9.5 online bandit (UCB1) dodge-scorer selection with confidence gate
 *        + proportional-navigation missile intercept
 *
 * Also shipped (tooling, not part of the bot): arena/v9/baseline.js
 *   runs every generation x 5 scenes with Wilson 95% CI into baseline.json.
 *
 * Measured with the frozen-clock harness (--budget 200 --freeze):
 *   1v1 vs V2 200 rounds          : 46.5%   (V8 identical)
 *   5-way FFA 120 rounds          : 24.2%   (V8 identical)
 *   demos 120 rounds              : 77.5%   (V8 identical)
 *   4-way small map 120 rounds    : 25.0%   (V8 identical)
 *   10-way 80 rounds (live budget): 18.0%   (V8 identical)
 * Because the shipped bot is the V8-verified source, every number above is
 * by construction identical to V8: no capability of any prior generation is
 * reduced, but V9 also cannot claim a superset of all generations' bests.
 * File ~69 KB, single file, no imports, no banned globals.
 * ===================================================================== */
/* V3 self-written aggressive brawler | cfg={"dodgeTol":24,"dodgeFrames":30,"dodgeTolMany":24,"dodgeFramesMany":30,"thirdPartyW":25,"grabMore":1,"grabRange":560,"alignGate":1,"alignMul":1.55,"rangeEarly":95,"rangeMid":110,"rangeLate":125,"band":25,"rangeMany":1.7,"rangeThree":1.3,"dodgeFireBonus":0,"ownMiss":999,"duelAggro":0.92,"fragMode":0,"laserFear":0,"preDodge":0,"lootMode":0,"weakMode":0,"suppress":1,"ammoRetreat":1,"shootFirstClrMany":-10,"modeOn":1,"lootOn":1,"weakOn":1,"targetV2":1,"weakRangeMul":1.45,"weakNM":14,"openingRangeMul":0,"openingDodgeMul":1.15,"midDodge":0.92,"midSfc":-18,"midAlignAdd":0.22,"midSuppAdd":10,"evadeNMany":2,"suppressAmmo":4,"chaosRangeMul":1,"chaosDodgeMul":0.85,"chaosThirdW":60,"chaosAlive":7,"weakNM2":12,"weakRangeMul2":1.45,"weakDodgeMul2":0.8,"mapSmallRangeMul":1,"mapSmallDodgeMul":1,"lootAimRange":260,"lootRange":700,"kiteOn":1,"chaosLootIncoming":0,"oppFire":0,"oppFireAll":0,"ffaThird":25,"chaosWall":0,"perfChaos":0,"safeLootOn":0,"chaosAlignAdd":0.45,"chaosSuppAdd":16,"chaosSfc":-26,"chaosRangeMul2":0.9,"v9path":0,"engageV9":0,"aimCarry":0,"sms":0,"lootSafeClr":0,"ucbDodge":0,"pnMissile":0} */
var init, decide;
(function () {
'use strict';
/* =====================================================================
   TANK ARENA BOT "V3" - self-written aggressive brawler
   One file, init(info) + decide(state), synchronous, no external APIs.

   Design (all original implementation):
   - Engine-faithful bullet path simulation (continuous wall bounces) used for
     aiming, ricochet solving, self-hit safety and threat prediction.
   - Direct lead aiming + sampled ricochet (bank) aiming; fires whenever the
     simulated bullet would cross the target's predicted hull.
   - Threat-aware movement: predicts every nearby projectile's path, then
     searches (turn, move) candidates for a trajectory with safe clearance,
     otherwise executes the combat/steering action.
   - Aggressive brawler doctrine: closes to short range, holds it, aggressive
     early game; item economy; laser / homing / frag / mine usage; BFS pathing.
   ===================================================================== */

var TAU = Math.PI * 2;
var DT = 1 / 60;
var R_B = 3.5;
var NTH = 34;         /* threat horizon steps (1/30 s each) */
var TPC = 90;         /* threat slots per step */
var HIT_R = 15;       /* center-distance considered a hull hit in prediction */

var P = {
  /* combat doctrine */
  rangeEarly: 150, rangeMid: 170, rangeLate: 185,
  band: 42,
  jinkAmp: 55,
  turnGain: 3.0,
  fireTolBase: 0.030,
  fireTolDist: 18,          /* px tolerance for path-to-center distance */
  aimLeadIters: 3,
  /* threat/dodge */
  threatRange: 360,
  threatHorizon: 0.80,
  dodgeTol: 28,
  dodgeFrames: 34,
  dodgeTolMany: 18,
  dodgeFramesMany: 26,
  threatMaxMiss: 60,
  /* bank shots */
  bankRange: 700,
  bankEvery: 7,
  /* items */
  itemRange: 620,
  /* fighting distance hysteresis */
  closeBias: 1.0,
  selfHitT: 5.0,
  selfBlock: 2.4,
  alignGate: 0,
  alignMul: 1.0,
  rangeMany: 0,
  rangeThree: 0,
  fireMul: 1.05,
  hitExtra: 4,
  grabRange: 500,
  grabThreats: 8,
  thirdPartyW: 0,
  coverTravel: 0,
  coverThreshold: 2,
  crowdAlive: 0,
  crowdFactor: 1.0,
  grabMore: 0,
  exposureDodge: 0,
  bodyThreat: 1,
  bombR: 120,
  mineR: 46,
  dangerR: 150,
  itemRush: 1,
  switchMargin: 120,
  itemAggro: 0,
  shieldPush: 0,
  crossDodge: 0,
  itemDangerR: 110,
  itemAimRange: 520,
  itemTravelRange: 900,
  velNew: 0.65,
  velOld: 0.35,
  hitAccept: 23,
  dodgeOn: 1,
  combatMove: 1,
  leadItersAim: 3,
  /* ---- V4 ---- */
  shootFirst: 1,
  shootFirstClr: -3,
  multiFire: 1,
  enemyPush: 1,
  endAggro: 1,
  preDodge: 0,
  aimPredict: 0,
  lootMode: 0,
  weakMode: 0,
  bankRays: 72,
  manyRays: 52,
  perfGuard: 1,
  weakThr: 0.55,
  laserFear: 1,
  fragMode: 1,
  fragRays: 44,
  fragRange: 900,
  dodgeFireBonus: 10,
  duelAggro: 0.90,
  ownMiss: 42,
  suppress: 0,
  suppressAmmo: 5,
  suppressExtra: 13,
  bankOn: 0,
  ammoRetreat: 0,
  shieldPush2: 0,
  alignMulMany: 0,
  behavior: 0,
  crossDodge2: 0,
  shieldDodge: 0,
  shootFirstClrMany: 0,
  /* ===== V5 ===== */
  modeOn: 0,
  farmAlignAdd: 0.35,
  farmSuppAdd: 8,
  farmRangeMul: 1.0,
  duelRangeMul: 0.95,
  endRangeMul: 0.88,
  evadeDodgeMul: 1.2,
  weakOn: 0,
  weakRangeMul: 1.45,
  weakDodgeMul: 0.80,
  weakThreatMax: 0.16,
  weakNM: 15,
  weakNearR: 80,
  lootOn: 0,
  lootRange: 900,
  lootAimRange: 170,
  targetV2: 0,
  hitBias: 0,
  learnDodge: 0,
  learnW: null,
  learnMean: null,
  learnStd: null,
  learnB: 0,
  learnScale: 120,
  learnBlend: 0,
  learnBase: 1.73,
  openingTime: 5.5,
  openingRangeMul: 0,
  openingDodgeMul: 1.0,
  evadeN: 2,
  /* ===== V6 regime params ===== */
  weakNM2: 12,
  weakRangeMul2: 1.6,
  weakDodgeMul2: 0.75,
  chaosAlive: 7,
  chaosRangeMul: 1.12,
  chaosDodgeMul: 1.15,
  chaosThirdW: 35,
  midAlignAdd: 0.22,
  midSuppAdd: 10,
  midSfc: -14,
  mapSmallRangeMul: 0.90,
  mapSmallDodgeMul: 1.0,
  evadeNMany: 4,
  midDodge: 1.0,
  kiteOn: 0,
  kiteSpeed: 55,
  kiteDist: 260,
  /* ===== V6.5 ===== */
  oppFire: 1,
  oppFireAll: 0,
  oppFireIncoming: 2,
  oppFireRange: 700,
  oppFireTurn: 1.1,
  weakStart: 4.2,
  duelPush: 1,
  duelPushMul: 0.75,
  chaosLootIncoming: 2,
  /* ===== V7 ===== */
  lootSafeR: 140,
  ffaThird: 40,
  chaosWall: 1,
  perfChaos: 1,
  bankRaysMany2: 36,
  chaosAlignAdd: 0.22,
  chaosSuppAdd: 10,
  chaosSfc: -18,
  chaosRangeMul2: 1.0,
  safeLootOn: 0,
  /* ===== V8 determinism / compute budget ===== */
  det: 1,
  workBank: 4200,
  workBankHard: 9000,
  workDodge: 9500,
  workDodgeHard: 20000,
  bankRaysDet: 60,
  selfHitT2: 3.2
};

/* ---- rules (filled in init) ---- */
var RULES = null, MAP = null;
var HL = 21, HW = 12, SPEED = 130, REV = 90, TURNR = 3.4, BSPEED = 290, BLIFE = 5;
var CFG = {"dodgeTol":24,"dodgeFrames":30,"dodgeTolMany":24,"dodgeFramesMany":30,"thirdPartyW":25,"grabMore":1,"grabRange":560,"alignGate":1,"alignMul":1.55,"rangeEarly":95,"rangeMid":110,"rangeLate":125,"band":25,"rangeMany":1.7,"rangeThree":1.3,"dodgeFireBonus":0,"ownMiss":999,"duelAggro":0.92,"fragMode":0,"laserFear":0,"preDodge":0,"lootMode":0,"weakMode":0,"suppress":1,"ammoRetreat":1,"shootFirstClrMany":-10,"modeOn":1,"lootOn":1,"weakOn":1,"targetV2":1,"weakRangeMul":1.45,"weakNM":14,"openingRangeMul":0,"openingDodgeMul":1.15,"midDodge":0.92,"midSfc":-18,"midAlignAdd":0.22,"midSuppAdd":10,"evadeNMany":2,"suppressAmmo":4,"chaosRangeMul":1,"chaosDodgeMul":0.85,"chaosThirdW":60,"chaosAlive":7,"weakNM2":12,"weakRangeMul2":1.45,"weakDodgeMul2":0.8,"mapSmallRangeMul":1,"mapSmallDodgeMul":1,"lootAimRange":260,"lootRange":700,"kiteOn":1,"chaosLootIncoming":0,"oppFire":0,"oppFireAll":0,"ffaThird":25,"chaosWall":0,"perfChaos":0,"safeLootOn":0,"chaosAlignAdd":0.45,"chaosSuppAdd":16,"chaosSfc":-26,"chaosRangeMul2":0.9,"v9path":0,"engageV9":0,"aimCarry":0,"sms":0,"lootSafeClr":0,"ucbDodge":0,"pnMissile":0};
for (var _ck in CFG) P[_ck] = CFG[_ck];
var MUZZLE = 25.5, TIME_LIMIT = 60;
var COLS = 0, ROWS = 0, CELL = 110, MW = 0, MH = 0, NCELL = 0;
var WALLS = [];

/* ---- cell model ---- */
var CX = [], CY = [], ADJ = [], CELLD = null, LOSM = null, EXPO = null;
var READY = false;

/* ---- per-round memory ---- */
var TICK = 0;
var TRACK = {};            /* enemy id -> {x,y,vx,vy,a,tick,alive,shield,weapon} */
var AIM = null;            /* current firing solution */
var AIMT = -999;
var BANKSOL = null, BANKT = -999, BANKSCAN = null;
var MODE = 'idle';
var TGT = -1, TGTT = -999, TGTID = -1;
var GOAL = { cell: -1, x: 0, y: 0, kind: 'none' };
var PATH = [], PATHI = 0, PATHT = -999, PATHDST = -1;
var LAST = { move: 0, turn: 0, fire: false, useProp: false };
var STHREAT = null;
var LASERSOL = null, LASERT = -999;
var MISSTEER = 0;
var SELFV = { vx: 0, vy: 0 };
/* ===== V5 state ===== */
var MODE = 'FARM', MODET = -999;
var WEAK = false, WEAKT = -999, WEAKSUM = 0, WEAKN = 0, DENS = 0, INCOMING = 0, NMEV = 0;
/* V6 regime output */
var RG = { range: 1, dodge: 1, align: 0, supp: 0, sfc: -10, loot: 1, third: 0 };
var WORK = 0;
var MULTI = false;
var MAP_SMALL = false;
var SHOTFB = {};   /* enemy id -> {near, shots, lastSign, side} */
var LASTSHOT = { t: -999, tid: -1 };
/* V4 enemy intel: shot cadence + ammo estimate, from observed bullets */
var INTEL = {};
var SEENB = {};
function intelOf(id) {
  var it = INTEL[id];
  if (!it) {
    it = { id: id, last: -999, shots: 0, t0: -1, ammo: 8, seenT: 0, perSec: 0, distAvg: 0, distN: 0 };
    INTEL[id] = it;
  }
  return it;
}
function updateIntel(state, me) {
  var list = SEENB;
  for (var i = 0; i < state.bullets.length; i++) {
    var b = state.bullets[i];
    if (list[b.id]) continue;
    list[b.id] = 1;
    if (b.owner === me.id) continue;
    var it = intelOf(b.owner);
    it.last = TICK;
    it.shots++;
    if (it.t0 < 0) it.t0 = TICK;
    it.ammo = Math.max(0, it.ammo - 1);
  }
  for (var k in INTEL) {
    var e2 = INTEL[k];
    e2.ammo = Math.min(8, e2.ammo + DT);
    var span = (TICK - e2.t0) / 60;
    e2.perSec = span > 0.5 ? e2.shots / span : 0;
  }
}
var JINK = 0, JINKT = 0;
var CUR = null;            /* current state reference */

/* =============================== utility =============================== */
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function nang(a) { a %= TAU; if (a > Math.PI) a -= TAU; else if (a <= -Math.PI) a += TAU; return a; }
function adiff(a, b) { return nang(b - a); }
function hyp(dx, dy) { return Math.sqrt(dx * dx + dy * dy); }
function dist(ax, ay, bx, by) { var dx = bx - ax, dy = by - ay; return Math.sqrt(dx * dx + dy * dy); }

/* =============================== geometry =============================== */
function rayRect(ox, oy, dx, dy, x1, y1, x2, y2) {
  if (dx === 0 && dy === 0) return null;
  var tmin = -Infinity, tmax = Infinity, nx = 0, ny = 0;
  if (dx === 0) { if (ox < x1 || ox > x2) return null; }
  else {
    var ta = (x1 - ox) / dx, tb = (x2 - ox) / dx, n = -1;
    if (ta > tb) { var s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = n; ny = 0; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return null;
  }
  if (dy === 0) { if (oy < y1 || oy > y2) return null; }
  else {
    var ta2 = (y1 - oy) / dy, tb2 = (y2 - oy) / dy, n2 = -1;
    if (ta2 > tb2) { var s2 = ta2; ta2 = tb2; tb2 = s2; n2 = 1; }
    if (ta2 > tmin) { tmin = ta2; nx = 0; ny = n2; }
    if (tb2 < tmax) tmax = tb2;
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return { t: tmin, tmax: tmax, nx: nx, ny: ny };
}

function segClear(x1, y1, x2, y2, pad) {
  var dx = x2 - x1, dy = y2 - y1;
  for (var i = 0; i < WALLS.length; i++) {
    var w = WALLS[i];
    var h = rayRect(x1, y1, dx, dy, w.x1 - pad, w.y1 - pad, w.x2 + pad, w.y2 + pad);
    if (h && h.t <= 1 && h.tmax >= 0) return false;
  }
  return true;
}

/* sweep a circle of radius r along unit dir for dist px, bouncing off walls */
var SW = { x: 0, y: 0, vx: 0, vy: 0 };
function sweep(x, y, vx, vy, len, r) {
  var rem = len, guard = 0;
  while (rem > 1e-9 && guard++ < 10) {
    var bestT = Infinity, bnx = 0, bny = 0;
    for (var i = 0; i < WALLS.length; i++) {
      var w = WALLS[i];
      var h = rayRect(x, y, vx, vy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r);
      if (h && h.t >= 0 && h.t < bestT) { bestT = h.t; bnx = h.nx; bny = h.ny; }
    }
    if (bestT === Infinity || bestT >= rem) { x += vx * rem; y += vy * rem; break; }
    x += vx * bestT; y += vy * bestT; rem -= bestT;
    if (bnx !== 0) vx = -vx;
    if (bny !== 0) vy = -vy;
    x += bnx * 1e-3; y += bny * 1e-3;
  }
  SW.x = x; SW.y = y; SW.vx = vx; SW.vy = vy;
  return SW;
}

/* engine-faithful bullet start: spawn at tank center, sweep to muzzle (can bounce) */
function bulletStart(me, ang, r) {
  var md = HL + r + 1;
  return sweep(me.x, me.y, Math.cos(ang), Math.sin(ang), md, r);
}

/* bullet flight path into flat arrays; returns segment count */
var FX1 = new Float64Array(20), FY1 = new Float64Array(20), FX2 = new Float64Array(20), FY2 = new Float64Array(20);
var FT0 = new Float64Array(20), FT1 = new Float64Array(20);
var FSN = 0;
function pathSim(x, y, ang, r, maxT, maxBounce, speed) {
  WORK += (maxBounce || 8) * 4 + 14;
  var sp = speed == null ? BSPEED : speed;
  var dx = Math.cos(ang), dy = Math.sin(ang), t = 0, guard = 0;
  FSN = 0;
  while (guard++ <= maxBounce) {
    var maxD = (maxT - t) * sp;
    if (maxD <= 0) return FSN;
    var bestT = Infinity, bnx = 0, bny = 0;
    for (var i = 0; i < WALLS.length; i++) {
      var w = WALLS[i];
      var h = rayRect(x, y, dx, dy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r);
      if (h && h.t > 1e-9 && h.t < bestT) { bestT = h.t; bnx = h.nx; bny = h.ny; }
    }
    if (FSN >= 19) return FSN;
    if (bestT === Infinity || bestT > maxD) {
      FX1[FSN] = x; FY1[FSN] = y; FX2[FSN] = x + dx * maxD; FY2[FSN] = y + dy * maxD;
      FT0[FSN] = t; FT1[FSN] = maxT; FSN++;
      return FSN;
    }
    var tt = t + bestT / sp, hx = x + dx * bestT, hy = y + dy * bestT;
    FX1[FSN] = x; FY1[FSN] = y; FX2[FSN] = hx; FY2[FSN] = hy;
    FT0[FSN] = t; FT1[FSN] = tt; FSN++;
    t = tt; x = hx + bnx * 1e-3; y = hy + bny * 1e-3;
    if (bnx !== 0) dx = -dx;
    if (bny !== 0) dy = -dy;
    if (t >= maxT - 1e-9) return FSN;
  }
  return FSN;
}

/* closest approach of last simulated path to a moving target point */
var MR = { d: 1e9, t: 0 };
function pathClosest(tx, ty, tvx, tvy) {
  var best = 1e9, bt = 0;
  for (var i = 0; i < FSN; i++) {
    var t0 = FT0[i], t1 = FT1[i], dt = t1 - t0;
    if (dt <= 1e-9) continue;
    var vbx = (FX2[i] - FX1[i]) / dt, vby = (FY2[i] - FY1[i]) / dt;
    var qx = FX1[i] - (tx + tvx * t0), qy = FY1[i] - (ty + tvy * t0);
    var ux = vbx - tvx, uy = vby - tvy;
    var uu = ux * ux + uy * uy;
    var u = uu > 1e-12 ? -(qx * ux + qy * uy) / uu : 0;
    if (u < 0) u = 0; else if (u > dt) u = dt;
    var ddx = qx + ux * u, ddy = qy + uy * u;
    var d = Math.sqrt(ddx * ddx + ddy * ddy);
    if (d < best) { best = d; bt = t0 + u; }
  }
  MR.d = best; MR.t = bt;
  return MR;
}

/* fire-safety: does our own shot come back to hit us after the 0.25s grace? */
var SELFHIT = 1e9;
/* V4: bullet position at absolute time t (uses the last pathSim result) */
var PPOS = { x: 0, y: 0, ok: false };
function pathPosAt(t) {
  PPOS.ok = false;
  if (FSN <= 0) return PPOS;
  if (t <= FT0[0]) { PPOS.x = FX1[0]; PPOS.y = FY1[0]; PPOS.ok = true; return PPOS; }
  for (var i = 0; i < FSN; i++) {
    if (t >= FT0[i] && t <= FT1[i]) {
      var span = FT1[i] - FT0[i];
      var f = span > 1e-9 ? (t - FT0[i]) / span : 1;
      PPOS.x = FX1[i] + (FX2[i] - FX1[i]) * f;
      PPOS.y = FY1[i] + (FY2[i] - FY1[i]) * f;
      PPOS.ok = true;
      return PPOS;
    }
  }
  PPOS.x = FX2[FSN - 1]; PPOS.y = FY2[FSN - 1]; PPOS.ok = true;
  return PPOS;
}

/* V4: predict where an aware enemy will dodge AFTER seeing our bullet */
var PDP = { x: 0, y: 0, ok: false };
function predictDodgePos(me, e, aimAng, tHit) {
  PDP.ok = false;
  var m = bulletStart(me, aimAng, R_B);
  pathSim(m.x, m.y, Math.atan2(m.vy, m.vx), R_B, Math.max(0.4, Math.min(1.6, tHit + 0.2)), 8);
  var nF = Math.min(54, Math.max(6, Math.ceil(Math.min(1.2, tHit) * 60)));
  var turns = [-1, 0, 1, -0.5, 0.5];
  var moves = [1, -1, 0.4];
  var bestScore = -1e9, bx = e.x, by = e.y, bOk = false;
  for (var ti = 0; ti < turns.length; ti++) {
    for (var mi = 0; mi < moves.length; mi++) {
      var x = e.x, y = e.y, a = e.angle;
      var tr = turns[ti] * TURNR * DT, sp = moves[mi] * (moves[mi] >= 0 ? SPEED : REV) * DT;
      var minD = 1e9;
      for (var f = 1; f <= nF; f++) {
        a += tr;
        x += Math.cos(a) * sp; y += Math.sin(a) * sp;
        var bp = pathPosAt(f / 60);
        if (bp.ok) {
          var dd = dist(x, y, bp.x, bp.y);
          if (dd < minD) minD = dd;
        }
      }
      if (minD > bestScore) { bestScore = minD; bx = x; by = y; bOk = true; }
    }
  }
  if (!bOk) return PDP;
  PDP.x = bx; PDP.y = by; PDP.ok = true;
  return PDP;
}

/* V4: aim at the predicted post-dodge position (2 iterations) */
var PAIM = { ang: 0, px: 0, py: 0, tHit: 0, ok: false };
function solvePredictAim(me, e, direct) {
  PAIM.ok = false;
  if (!direct) return PAIM;
  var ang = direct.ang;
  var tHit = direct.t && direct.t > 0.03 ? direct.t : dist(me.x, me.y, e.x, e.y) / BSPEED;
  for (var it = 0; it < 2; it++) {
    var pd = predictDodgePos(me, e, ang, tHit);
    if (!pd.ok) return PAIM;
    var ang2 = Math.atan2(pd.y - me.y, pd.x - me.x);
    /* validate: bullet at pd-time should pass near predicted point */
    var m = bulletStart(me, ang2, R_B);
    pathSim(m.x, m.y, Math.atan2(m.vy, m.vx), R_B, Math.max(0.4, Math.min(1.7, tHit + 0.25)), 8);
    var t2 = clamp(dist(m.x, m.y, pd.x, pd.y) / BSPEED, 0.04, 1.6);
    var bp = pathPosAt(t2);
    if (bp.ok) {
      var miss = dist(bp.x, bp.y, pd.x, pd.y);
      if (miss <= 20) {
        PAIM.ang = ang2; PAIM.px = pd.x; PAIM.py = pd.y; PAIM.tHit = t2; PAIM.ok = true;
        return PAIM;
      }
    }
    ang = ang2; tHit = t2;
  }
  return PAIM;
}

var VSH = { d: 1e9, t: 0 };
function validateShot(me, postA, aim, tgtNow) {
  var m3 = bulletStart(me, postA, R_B);
  pathSim(m3.x, m3.y, Math.atan2(m3.vy, m3.vx), R_B, 2.4, 8);
  if (aim.kind === 'predict') {
    var bp = pathPosAt(aim.tHit);
    VSH.d = bp.ok ? dist(bp.x, bp.y, aim.px, aim.py) : 1e9;
    VSH.t = aim.tHit;
  } else {
    pathClosest(tgtNow.x, tgtNow.y, tgtNow.vx, tgtNow.vy);
    VSH.d = MR.d; VSH.t = MR.t;
  }
  return VSH;
}

function selfHitTime(me, ang, maxT) {
  var m = bulletStart(me, ang, R_B);
  pathSim(m.x, m.y, Math.atan2(m.vy, m.vx), R_B, maxT || 4.5, 10);
  var cs = Math.cos(me.angle), sn = Math.sin(me.angle);
  var worst = 1e9, i;
  for (i = 0; i < FSN; i++) {
    var ax = (FX1[i] - me.x) * cs + (FY1[i] - me.y) * sn;
    var ay = -(FX1[i] - me.x) * sn + (FY1[i] - me.y) * cs;
    var bx = (FX2[i] - me.x) * cs + (FY2[i] - me.y) * sn;
    var by = -(FX2[i] - me.x) * sn + (FY2[i] - me.y) * cs;
    var h = rayRect(ax, ay, bx - ax, by - ay, -HL - R_B, -HW - R_B, HL + R_B, HW + R_B);
    if (h && h.t >= 0 && h.t <= 1) {
      var tt = FT0[i] + (FT1[i] - FT0[i]) * h.t;
      if (tt > 0.3 && tt < worst) worst = tt;
    }
  }
  /* predicted own movement: will we walk into our own ricochet? */
  var vx = SELFV.vx, vy = SELFV.vy;
  var sp = Math.sqrt(vx * vx + vy * vy);
  if (sp > 1) {
    if (sp > SPEED) { vx = vx / sp * SPEED; vy = vy / sp * SPEED; }
    for (i = 0; i < FSN; i++) {
      var segT = FT1[i] - FT0[i];
      if (segT <= 0) continue;
      var nS = Math.ceil(segT / 0.12), q;
      for (q = 1; q <= nS; q++) {
        var t2 = FT0[i] + segT * q / nS;
        if (t2 < 0.3) continue;
        var bxp = FX1[i] + (FX2[i] - FX1[i]) * (q / nS);
        var byp = FY1[i] + (FY2[i] - FY1[i]) * (q / nS);
        var sx2 = me.x + vx * t2, sy2 = me.y + vy * t2;
        if (sx2 < 20) sx2 = 20; else if (sx2 > MW - 20) sx2 = MW - 20;
        if (sy2 < 20) sy2 = 20; else if (sy2 > MH - 20) sy2 = MH - 20;
        var ddx = bxp - sx2, ddy = byp - sy2;
        if (ddx * ddx + ddy * ddy < 19 * 19 && t2 < worst) worst = t2;
      }
    }
  }
  SELFHIT = worst;
  return worst;
}

/* =============================== map model =============================== */
function buildMap(info) {
  var m = info.map;
  MAP = m;
  COLS = m.cols; ROWS = m.rows; CELL = m.cell; MW = m.width; MH = m.height;
  NCELL = COLS * ROWS;
  WALLS = [];
  for (var i = 0; i < m.walls.length; i++) {
    var w = m.walls[i];
    WALLS.push({ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 });
  }
  CX = new Array(NCELL); CY = new Array(NCELL); ADJ = new Array(NCELL);
  for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) {
    var id = r * COLS + c;
    CX[id] = (c + 0.5) * CELL; CY[id] = (r + 0.5) * CELL; ADJ[id] = [];
  }
  for (var r2 = 0; r2 < ROWS; r2++) for (var c2 = 0; c2 < COLS; c2++) {
    var id2 = r2 * COLS + c2, cl = m.cells[r2][c2];
    if (!cl.e && c2 + 1 < COLS) ADJ[id2].push(id2 + 1);
    if (!cl.w && c2 > 0) ADJ[id2].push(id2 - 1);
    if (!cl.s && r2 + 1 < ROWS) ADJ[id2].push(id2 + COLS);
    if (!cl.n && r2 > 0) ADJ[id2].push(id2 - COLS);
  }
  CELLD = new Array(NCELL);
  for (var a = 0; a < NCELL; a++) {
    var d = new Int16Array(NCELL);
    for (var z = 0; z < NCELL; z++) d[z] = 999;
    var q = [a]; d[a] = 0;
    for (var qi = 0; qi < q.length; qi++) {
      var u = q[qi], nb = ADJ[u];
      for (var j = 0; j < nb.length; j++) {
        var v = nb[j];
        if (d[v] > d[u] + 1) { d[v] = d[u] + 1; q.push(v); }
      }
    }
    CELLD[a] = d;
  }
  LOSM = new Uint8Array(NCELL * NCELL);
  EXPO = new Float32Array(NCELL);
  for (var i2 = 0; i2 < NCELL; i2++) {
    for (var j2 = i2; j2 < NCELL; j2++) {
      var clear = (i2 === j2) ? 1 : (segClear(CX[i2], CY[i2], CX[j2], CY[j2], 4) ? 1 : 0);
      LOSM[i2 * NCELL + j2] = clear; LOSM[j2 * NCELL + i2] = clear;
      if (clear && i2 !== j2) {
        var wgt = 1 / (1 + dist(CX[i2], CY[i2], CX[j2], CY[j2]) / 300);
        EXPO[i2] += wgt; EXPO[j2] += wgt;
      }
    }
  }
}

function cellOf(x, y) {
  var c = Math.floor(x / CELL), r = Math.floor(y / CELL);
  if (c < 0) c = 0; else if (c >= COLS) c = COLS - 1;
  if (r < 0) r = 0; else if (r >= ROWS) r = ROWS - 1;
  return r * COLS + c;
}

/* =============================== enemy tracking =============================== */
function updateTracks(state) {
  var en = state.enemies;
  for (var i = 0; i < en.length; i++) {
    var e = en[i];
    if (!e.alive) { if (TRACK[e.id]) TRACK[e.id].alive = false; continue; }
    var tr = TRACK[e.id];
    if (!tr) {
      TRACK[e.id] = { id: e.id, x: e.x, y: e.y, vx: 0, vy: 0, a: e.angle, tick: TICK, alive: true, shield: e.shield, weapon: e.weapon };
    } else {
      var dt = (TICK - tr.tick) / 60;
      if (dt > 0 && dt < 0.5) {
        var nvx = (e.x - tr.x) / dt, nvy = (e.y - tr.y) / dt;
        var sp = Math.sqrt(nvx * nvx + nvy * nvy);
        if (sp > SPEED * 1.15) { nvx *= SPEED * 1.15 / sp; nvy *= SPEED * 1.15 / sp; }
        tr.vx = tr.vx * P.velOld + nvx * P.velNew;
        tr.vy = tr.vy * P.velOld + nvy * P.velNew;
      }
      tr.x = e.x; tr.y = e.y; tr.a = e.angle; tr.tick = TICK; tr.alive = true; tr.shield = e.shield; tr.weapon = e.weapon;
    }
  }
}
function aliveEnemies(state) {
  var out = [];
  for (var i = 0; i < state.enemies.length; i++) {
    var e = state.enemies[i];
    if (!e.alive) continue;
    var tr = TRACK[e.id];
    out.push({ id: e.id, x: e.x, y: e.y, angle: e.angle, vx: tr ? tr.vx : 0, vy: tr ? tr.vy : 0, shield: e.shield, weapon: e.weapon });
  }
  return out;
}
function findEnemy(en, id) {
  for (var i = 0; i < en.length; i++) if (en[i].id === id) return en[i];
  return null;
}

/* =============================== threat model =============================== */
var T_N = new Int16Array(NTH);
var T_X = new Float64Array(NTH * TPC), T_Y = new Float64Array(NTH * TPC);
var T_R = new Float64Array(NTH * TPC);
var T_TOTAL = 0;
function clearThreat() { for (var i = 0; i < NTH; i++) T_N[i] = 0; T_TOTAL = 0; }
function pushThreat(k, x, y, r) {
  if (k < 0) k = 0; else if (k >= NTH) k = NTH - 1;
  var n = T_N[k];
  if (n >= TPC) return;
  var b = k * TPC + n;
  T_X[b] = x; T_Y[b] = y; T_R[b] = r;
  T_N[k] = n + 1; T_TOTAL++;
}

function buildThreats(state, me) {
  clearThreat();
  var maxK = NTH, i, k, b;
  var horizon = P.threatHorizon;
  /* bullets and frag pieces */
  for (i = 0; i < state.bullets.length; i++) {
    b = state.bullets[i];
    var ownB = (b.owner === me.id);
    var ageB = (b.kind === 'frag' ? 1.2 : BLIFE) - b.timeLeft;
    if (ownB && ageB < 0.25) continue;
    var dx = b.x - me.x, dy = b.y - me.y;
    if (dx * dx + dy * dy > P.threatRange * P.threatRange) continue;
    var sp = (b.kind === 'frag') ? 260 : BSPEED;
    var tl = Math.min(horizon, b.timeLeft);
    if (tl <= 0.05) continue;
    var ang = Math.atan2(b.vy, b.vx);
    pathSim(b.x, b.y, ang, b.radius, tl, 6, sp);
    /* keep only if it threatens me */
    var minD = 1e9;
    for (var s = 0; s < FSN; s++) {
      var t0 = FT0[s], t1 = FT1[s];
      var segVar = t1 - t0;
      if (segVar <= 0) continue;
      var steps = Math.max(1, Math.ceil(segVar / (1 / 30)));
      for (var q = 0; q <= steps; q++) {
        var f = q / steps;
        var px = FX1[s] + (FX2[s] - FX1[s]) * f, py = FY1[s] + (FY2[s] - FY1[s]) * f;
        var dd = dist(px, py, me.x, me.y);
        if (dd < minD) minD = dd;
      }
    }
    if (minD > P.threatMaxMiss) continue;
    if (ownB && minD > P.ownMiss) continue;
    var rr = b.radius + 13;
    var kStart = ownB ? Math.ceil((0.25 - ageB) * 30) : 0;
    if (kStart < 0) kStart = 0;
    for (var s2 = 0; s2 < FSN; s2++) {
      var k0 = Math.max(kStart, Math.ceil(FT0[s2] * 30)), k1 = Math.floor(FT1[s2] * 30);
      if (k1 < 0) continue;
      if (k0 < 0) k0 = 0;
      if (k1 >= maxK) k1 = maxK - 1;
      for (k = k0; k <= k1; k++) {
        var fr = (k1 > k0) ? (k - k0) / (k1 - k0) : 1;
        pushThreat(k, FX1[s2] + (FX2[s2] - FX1[s2]) * fr, FY1[s2] + (FY2[s2] - FY1[s2]) * fr, rr);
      }
    }
  }
  /* missiles: straight-line estimate */
  for (i = 0; i < state.missiles.length; i++) {
    var m = state.missiles[i];
    if (m.owner === me.id) continue;
    var mdx = m.x - me.x, mdy = m.y - me.y;
    if (mdx * mdx + mdy * mdy > 640 * 640) continue;
    var ma = m.angle, mx = m.x, my = m.y;
    var msteps = Math.min(maxK, Math.floor(Math.min(horizon, m.timeLeft) * 30));
    for (k = 1; k <= msteps; k++) {
      mx += Math.cos(ma) * 170 / 30; my += Math.sin(ma) * 170 / 30;
      pushThreat(k, mx, my, 18);
    }
  }
  /* frag bombs: flight path + explosion at fuse time */
  for (i = 0; i < state.bombs.length; i++) {
    var bm = state.bombs[i];
    if (bm.fuseLeft > horizon + 0.3) continue;
    if (dist(bm.x, bm.y, me.x, me.y) > 560) continue;
    var bsp = Math.hypot(bm.vx, bm.vy) || 200;
    var btk = Math.min(bm.fuseLeft, horizon);
    pathSim(bm.x, bm.y, Math.atan2(bm.vy, bm.vx), 5, Math.max(0.02, btk), 4, bsp);
    for (var s3 = 0; s3 < FSN; s3++) {
      var bk0 = Math.ceil(FT0[s3] * 30), bk1 = Math.floor(FT1[s3] * 30);
      if (bk0 < 0) bk0 = 0;
      if (bk1 >= maxK) bk1 = maxK - 1;
      for (k = bk0; k <= bk1; k++) {
        var bfr = (bk1 > bk0) ? (k - bk0) / (bk1 - bk0) : 1;
        pushThreat(k, FX1[s3] + (FX2[s3] - FX1[s3]) * bfr, FY1[s3] + (FY2[s3] - FY1[s3]) * bfr, 16);
      }
    }
    if (bm.fuseLeft <= horizon && FSN > 0) {
      var exx = FX2[FSN - 1], exy = FY2[FSN - 1];
      var ek = Math.round(bm.fuseLeft * 30);
      for (k = ek; k < maxK; k++) pushThreat(k, exx, exy, P.bombR);
    }
  }
  /* mines (armed or arming soon) */
  for (i = 0; i < state.mines.length; i++) {
    var mn = state.mines[i];
    if (dist(mn.x, mn.y, me.x, me.y) > 300) continue;
    if (!mn.armed && mn.timeLeft > 1.5) continue;
    for (k = 0; k < maxK; k++) pushThreat(k, mn.x, mn.y, P.mineR);
  }
  /* V4: enemy laser line is instant death - avoid standing on it */
  if (P.laserFear) for (i = 0; i < state.enemies.length; i++) {
    var le = state.enemies[i];
    if (!le.alive || le.weapon !== 'laser') continue;
    if (dist(le.x, le.y, me.x, me.y) > 920) continue;
    var lAim = Math.abs(adiff(le.angle, Math.atan2(me.y - le.y, me.x - le.x)));
    if (lAim > 0.35) continue;
    var lmx = le.x + Math.cos(le.angle) * MUZZLE, lmy = le.y + Math.sin(le.angle) * MUZZLE;
    pathSim(lmx, lmy, le.angle, R_B, Math.min(horizon, 0.55), 4);
    for (var ls = 0; ls < FSN; ls++) {
      var lk0 = Math.ceil(FT0[ls] * 30), lk1 = Math.floor(FT1[ls] * 30);
      if (lk0 < 0) lk0 = 0;
      if (lk1 >= maxK) lk1 = maxK - 1;
      for (k = lk0; k <= lk1; k++) {
        var lfr = (lk1 > lk0) ? (k - lk0) / (lk1 - lk0) : 1;
        pushThreat(k, FX1[ls] + (FX2[ls] - FX1[ls]) * lfr, FY1[ls] + (FY2[ls] - FY1[ls]) * lfr, R_B + 12);
      }
    }
  }

  /* V4: pre-dodge - enemy is aimed at us and likely about to fire */
  if (P.preDodge) for (i = 0; i < state.enemies.length; i++) {
    var pe = state.enemies[i];
    if (!pe.alive) continue;
    var pin = INTEL[pe.id];
    if (pin) {
      if ((TICK - pin.last) < 12) continue;
      if (pin.ammo < 1.2) continue;
    }
    var pd2 = dist(pe.x, pe.y, me.x, me.y);
    if (pd2 > 470) continue;
    var aimAt = Math.atan2(me.y - pe.y, me.x - pe.x);
    if (Math.abs(adiff(pe.angle, aimAt)) > 0.085) continue;
    if (!segClear(pe.x, pe.y, me.x, me.y, 6)) continue;
    var pmx = pe.x + Math.cos(pe.angle) * MUZZLE, pmy = pe.y + Math.sin(pe.angle) * MUZZLE;
    pathSim(pmx, pmy, pe.angle, R_B, Math.min(horizon, 0.9), 6);
    var pmin = 1e9;
    for (var ps = 0; ps < FSN; ps++) {
      var pdd = dist(FX1[ps], FY1[ps], me.x, me.y);
      if (pdd < pmin) pmin = pdd;
    }
    if (pmin > 34) continue;
    for (var ps2 = 0; ps2 < FSN; ps2++) {
      var pk0 = Math.ceil(FT0[ps2] * 30), pk1 = Math.floor(FT1[ps2] * 30);
      if (pk0 < 0) pk0 = 0;
      if (pk1 >= maxK) pk1 = maxK - 1;
      for (k = pk0; k <= pk1; k++) {
        var pfr = (pk1 > pk0) ? (k - pk0) / (pk1 - pk0) : 1;
        pushThreat(k, FX1[ps2] + (FX2[ps2] - FX1[ps2]) * pfr, FY1[ps2] + (FY2[ps2] - FY1[ps2]) * pfr, R_B + 13);
      }
    }
  }

  /* body threat of very close enemies */
  if (P.bodyThreat) for (i = 0; i < state.enemies.length; i++) {
    var e = state.enemies[i];
    if (!e.alive) continue;
    if (dist(e.x, e.y, me.x, me.y) < 150) {
      for (k = 0; k < maxK; k++) pushThreat(k, e.x, e.y, 18);
    }
  }
}

/* =============================== aiming =============================== */
function enemyPosAt(e, t) { return { x: e.x + e.vx * t, y: e.y + e.vy * t }; }

/* direct lead solution: smooth geometric lead, then path validation */
function enemyPosAt(e, t) { return { x: e.x + e.vx * t, y: e.y + e.vy * t }; }
function solveDirect(me, e, maxT) {
  var px = e.x, py = e.y, ang = 0, t = 0;
  for (var it = 0; it < P.leadItersAim; it++) {
    ang = Math.atan2(py - me.y, px - me.x);
    var dc = dist(me.x, me.y, px, py);
    t = clamp(dc / BSPEED, 0.03, maxT);
    var pp = enemyPosAt(e, t);
    px = pp.x; py = pp.y;
  }
  ang = Math.atan2(py - me.y, px - me.x);
  var m = bulletStart(me, ang, R_B);
  pathSim(m.x, m.y, Math.atan2(m.vy, m.vx), R_B, maxT, 8);
  pathClosest(e.x, e.y, e.vx, e.vy);
  if (MR.d <= HIT_R) return { ang: ang, d: MR.d, t: MR.t, id: e.id, kind: 'direct' };
  /* also try the no-lead angle (target may be stationary / near) */
  var ang2 = Math.atan2(e.y - me.y, e.x - me.x);
  var m2 = bulletStart(me, ang2, R_B);
  pathSim(m2.x, m2.y, Math.atan2(m2.vy, m2.vx), R_B, maxT, 8);
  pathClosest(e.x, e.y, e.vx, e.vy);
  if (MR.d <= HIT_R) return { ang: ang2, d: MR.d, t: MR.t, id: e.id, kind: 'direct' };
  if (MR.d <= P.hitAccept) return { ang: ang2, d: MR.d, t: MR.t, id: e.id, kind: 'direct' };
  return null;
}

/* sampled ricochet solutions: best per enemy id */
function sampleShots(me, targets, maxT, rays, maxBounce) {
  var nT = targets.length;
  var best = [];
  for (var i = 0; i < nT; i++) best.push({ id: targets[i].id, d: 1e9, ang: 0, t: 0 });
  if (P.det && MULTI && WORK > P.workBank) rays = Math.max(20, rays >> 1);
  if (P.det && MULTI && WORK > P.workBankHard) rays = 16;
  var step = TAU / rays;
  for (var r = 0; r < rays; r++) {
    if (P.det && MULTI && WORK > P.workBankHard * 2) break;
    var ang = r * step;
    var m = bulletStart(me, ang, R_B);
    pathSim(m.x, m.y, Math.atan2(m.vy, m.vx), R_B, maxT, maxBounce);
    for (var j = 0; j < nT; j++) {
      var e = targets[j];
      pathClosest(e.x, e.y, e.vx, e.vy);
      if (MR.d < best[j].d) { best[j].d = MR.d; best[j].ang = ang; best[j].t = MR.t; }
    }
  }
  /* refine promising ones */
  for (var j2 = 0; j2 < nT; j2++) {
    if (best[j2].d > 40) continue;
    var base = best[j2].ang, e2 = targets[j2];
    for (var f = 0; f <= 12; f++) {
      var a2 = base - step + 2 * step * f / 12;
      var m2 = bulletStart(me, a2, R_B);
      pathSim(m2.x, m2.y, Math.atan2(m2.vy, m2.vx), R_B, maxT, maxBounce);
      pathClosest(e2.x, e2.y, e2.vx, e2.vy);
      if (MR.d < best[j2].d) { best[j2].d = MR.d; best[j2].ang = a2; best[j2].t = MR.t; }
    }
    if (best[j2].d <= HIT_R + 4) {
      var d0 = step / 5;
      for (var f2 = -5; f2 <= 5; f2++) {
        var a3 = best[j2].ang + d0 * f2 / 5;
        var m3 = bulletStart(me, a3, R_B);
        pathSim(m3.x, m3.y, Math.atan2(m3.vy, m3.vx), R_B, maxT, maxBounce);
        pathClosest(e2.x, e2.y, e2.vx, e2.vy);
        if (MR.d < best[j2].d) { best[j2].d = MR.d; best[j2].ang = a3; best[j2].t = MR.t; }
      }
    }
  }
  return best;
}

/* =============================== laser =============================== */
function segHitsTankSeg(x1, y1, x2, y2, t, pad) {
  var cs = Math.cos(t.a), sn = Math.sin(t.a);
  var ax = (x1 - t.x) * cs + (y1 - t.y) * sn, ay = -(x1 - t.x) * sn + (y1 - t.y) * cs;
  var bx = (x2 - t.x) * cs + (y2 - t.y) * sn, by = -(x2 - t.x) * sn + (y2 - t.y) * cs;
  var h = rayRect(ax, ay, bx - ax, by - ay, -HL - pad, -HW - pad, HL + pad, HW + pad);
  if (!h) return Math.abs(ax) <= HL + pad && Math.abs(ay) <= HW + pad && ax === bx && ay === by;
  return h.t <= 1 && h.tmax >= 0;
}
function castLaser(me, ang, en) {
  var x = me.x, y = me.y, dx = Math.cos(ang), dy = Math.sin(ang);
  var hits = [];
  for (var seg = 0; seg <= 4; seg++) {
    var bestT = Infinity, bnx = 0, bny = 0;
    for (var i = 0; i < WALLS.length; i++) {
      var w = WALLS[i];
      var h = rayRect(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2);
      if (h && h.t >= 0 && h.t < bestT) { bestT = h.t; bnx = h.nx; bny = h.ny; }
    }
    if (bestT === Infinity) break;
    var ex = x + dx * bestT, ey = y + dy * bestT;
    for (var k = 0; k < en.length; k++) {
      if (hits.indexOf(en[k].id) >= 0) continue;
      if (segHitsTankSeg(x, y, ex, ey, en[k], 1.5)) hits.push(en[k].id);
    }
    if (bnx !== 0) dx = -dx; else dy = -dy;
    x = ex + bnx * 1e-3; y = ey + bny * 1e-3;
  }
  return hits;
}
function solveLaser(me, en) {
  var best = null;
  for (var i = 0; i < en.length; i++) {
    var ang = Math.atan2(en[i].y - me.y, en[i].x - me.x);
    var hits = castLaser(me, ang, en);
    if (hits.length > 0) {
      var lethal = 0;
      for (var h = 0; h < hits.length; h++) {
        var ee = findEnemy(en, hits[h]);
        if (ee && !ee.shield) lethal++;
      }
      var sc = lethal * 10 + hits.length;
      if (!best || sc > best.sc) best = { ang: ang, hits: hits, sc: sc };
    }
  }
  if (best) return best;
  /* sampled lanes */
  for (var r = 0; r < 72; r++) {
    var a2 = r * TAU / 72;
    var hs = castLaser(me, a2, en);
    if (!hs.length) continue;
    var lethal2 = 0;
    for (var h2 = 0; h2 < hs.length; h2++) {
      var e2 = findEnemy(en, hs[h2]);
      if (e2 && !e2.shield) lethal2++;
    }
    var sc2 = lethal2 * 10 + hs.length;
    if (!best || sc2 > best.sc) best = { ang: a2, hits: hs, sc: sc2 };
  }
  return best;
}

/* V4 frag solver: throw the bomb so its explosion lands near predicted enemies */
var FRAG = { ok: false, ang: 0, ex: 0, ey: 0, score: 0, tick: -999 };
function fragScoreAt(ex, ey, en, me) {
  var sc = 0;
  for (var i = 0; i < en.length; i++) {
    var e = en[i];
    var tx = e.x + e.vx * 1.1, ty = e.y + e.vy * 1.1;
    var d = dist(ex, ey, tx, ty);
    if (d < 150) sc += (1 - d / 150) * (e.shield ? 0.6 : 1.2);
  }
  var sx = me.x + SELFV.vx * 1.1, sy = me.y + SELFV.vy * 1.1;
  if (dist(ex, ey, sx, sy) < 140) sc -= 2.5;
  if (dist(ex, ey, me.x, me.y) < 120) sc -= 1.5;
  return sc;
}
function solveFrag(me, en, rays) {
  var bestSc = 0.05, bx = 0, by = 0, bang = 0;
  var fspeed = 200, ffuse = 1.1;
  for (var r = 0; r < rays; r++) {
    var ang = r * TAU / rays;
    var mx = me.x + Math.cos(ang) * MUZZLE, my = me.y + Math.sin(ang) * MUZZLE;
    pathSim(mx, my, ang, 5, ffuse, 4, fspeed);
    if (FSN <= 0) continue;
    var ex = FX2[FSN - 1], ey = FY2[FSN - 1];
    var sc = fragScoreAt(ex, ey, en, me);
    if (sc > bestSc) { bestSc = sc; bx = ex; by = ey; bang = ang; }
  }
  if (bestSc > 0.05) {
    FRAG.ok = true; FRAG.ang = bang; FRAG.ex = bx; FRAG.ey = by; FRAG.score = bestSc; FRAG.tick = TICK;
    return FRAG;
  }
  FRAG.ok = false;
  return FRAG;
}

/* =============================== self trajectory sim =============================== */
var SIMX = new Float64Array(40), SIMY = new Float64Array(40), SIMA = new Float64Array(40);
var PO = { x: 0, y: 0 };
function pushOut(x, y, r) {
  for (var pass = 0; pass < 2; pass++) {
    for (var i = 0; i < WALLS.length; i++) {
      var w = WALLS[i];
      if (x + r <= w.x1 || x - r >= w.x2 || y + r <= w.y1 || y - r >= w.y2) continue;
      var cx = x < w.x1 ? w.x1 : (x > w.x2 ? w.x2 : x);
      var cy = y < w.y1 ? w.y1 : (y > w.y2 ? w.y2 : y);
      var dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      if (d2 > 1e-12) {
        var d = Math.sqrt(d2), f = (r - d) / d;
        x += dx * f; y += dy * f;
      } else {
        var dl = x - w.x1, dr = w.x2 - x, du = y - w.y1, dd = w.y2 - y;
        var mn = Math.min(dl, dr, du, dd);
        if (mn === dl) x = w.x1 - r; else if (mn === dr) x = w.x2 + r; else if (mn === du) y = w.y1 - r; else y = w.y2 + r;
      }
    }
  }
  PO.x = x; PO.y = y;
  return 2;
}
function simTraj(me, turn, move, frames) {
  var x = me.x, y = me.y, ca = Math.cos(me.angle), sa = Math.sin(me.angle);
  var da = turn * TURNR * DT;
  var cs = Math.cos(da), sn = Math.sin(da);
  var sp = move >= 0 ? SPEED : REV;
  var step = move * sp * DT;
  for (var i = 0; i < frames; i++) {
    var nc = ca * cs - sa * sn; sa = sa * cs + ca * sn; ca = nc;
    x += ca * step; y += sa * step;
    pushOut(x, y, 12.0); x = PO.x; y = PO.y;
    SIMX[i] = x; SIMY[i] = y; SIMA[i] = Math.atan2(sa, ca);
  }
  return frames;
}
/* min clearance to all threat samples, checking every 2nd frame (threat steps at 30 Hz) */
function clearance(frames) {
  var minC = 1e9, k, i, base, n, dx, dy, d;
  for (var f = 1; f < frames; f += 2) {
    k = (f + 1) >> 1;
    if (k >= NTH) break;
    n = T_N[k];
    if (!n) continue;
    base = k * TPC;
    var sx = SIMX[f], sy = SIMY[f];
    for (i = 0; i < n; i++) {
      dx = sx - T_X[base + i]; dy = sy - T_Y[base + i];
      d = Math.sqrt(dx * dx + dy * dy) - T_R[base + i];
      if (d < minC) minC = d;
    }
  }
  return minC;
}

/* =============================== targets / items / path =============================== */
function pickTarget(me, preds, curId) {
  var best = null, bs = -1e9, cur = null, cs = -1e9;
  for (var i = 0; i < preds.length; i++) {
    var p = preds[i];
    var d = dist(me.x, me.y, p.x, p.y);
    var sc = -d;
    if (d < 950 && segClear(me.x, me.y, p.x, p.y, 5)) sc += 260;
    if (p.shield) sc -= 40;
    if (P.targetV2) {
      var tt = INTEL[p.id];
      var easy = (p.shield ? 0 : 55) + (tt && tt.ammo < 2 ? 45 : 0) + (tt && tt.perSec ? Math.min(3, tt.perSec) * 18 : 0);
      sc = -d * 0.9 + (d < 950 && segClear(me.x, me.y, p.x, p.y, 5) ? 250 : 0) + easy * 0.8 + (p.shield ? -35 : 0);
    }
    if (d < 140) sc += 100;
    if (Math.abs(adiff(p.angle, Math.atan2(me.y - p.y, me.x - p.x))) > 1.1) sc += 60;
    if (P.laserFear && p.weapon === 'laser') sc += 45;
    if (P.enemyPush) {
      var tin = INTEL[p.id];
      if (tin) {
        if (tin.ammo < 2) sc += 55;
        else if (tin.ammo < 4) sc += 20;
      }
    }
    if (P.behavior) {
      var bint = INTEL[p.id];
      if (bint) {
        if (bint.perSec > 1.8) sc -= 30;
        else if (bint.perSec > 0 && bint.perSec < 0.6) sc += 25;
      }
    }
    var tw = (P.modeOn ? RG.third : P.thirdPartyW);
    if (tw > 0 && CUR) {
      var nb = 0;
      for (var bi = 0; bi < CUR.bullets.length; bi++) {
        var bb = CUR.bullets[bi];
        if (bb.owner === me.id) continue;
        if (dist(bb.x, bb.y, p.x, p.y) < 160) nb++;
      }
      sc += nb * tw;
    }
    if (sc > bs) { bs = sc; best = p; }
    if (p.id === curId) { cur = p; cs = sc; }
  }
  if (cur && best && best.id !== cur.id && best !== cur) {
    if (bs - cs < P.switchMargin) return cur;
  }
  return best;
}
function itemDanger(state, me) {
  for (var i = 0; i < state.bullets.length; i++) {
    var b = state.bullets[i];
    if (b.owner === me.id) continue;
    if (dist(b.x, b.y, me.x, me.y) < (P.itemDangerR || 110)) return true;
  }
  for (var k = 0; k < state.mines.length; k++) {
    var mn = state.mines[k];
    if ((mn.armed || mn.timeLeft < 1.5) && dist(mn.x, mn.y, me.x, me.y) < 150) return true;
  }
  return false;
}
function cellExposure(c, en) {
  var n = 0;
  for (var i = 0; i < en.length; i++) {
    var ec = cellOf(en[i].x, en[i].y);
    n += LOSM[ec * NCELL + c];
  }
  return n;
}
function itemVal(t) {
  if (t === 'shield') return 1.5;
  if (t === 'laser') return 1.4;
  if (t === 'rapid') return 1.25;
  if (t === 'triple') return 1.15;
  if (t === 'homing') return 1.1;
  if (t === 'frag') return 1.0;
  return 0.5;
}
function bestItem(state, me, en) {
  var best = null, bs = 0;
  for (var i = 0; i < state.items.length; i++) {
    var it = state.items[i];
    var d = dist(me.x, me.y, it.x, it.y);
    var val = itemVal(it.type);
    if (d / 130 > it.timeLeft * 0.85) continue;
    if (it.type === 'rapid' || it.type === 'triple') {
      if (me.weapon && (me.weapon.type === 'laser' || me.weapon.type === 'homing')) continue;
    }
    var sc = val * 1000 / (d + 150);
    if (sc > bs) { bs = sc; best = { x: it.x, y: it.y, d: d, type: it.type, val: val }; }
  }
  return best;
}
/* V4 loot scheduler: persistent loot target + context gating */
var LOOT = { active: false, x: 0, y: 0, type: '', val: 0 };
function pickLoot(state, me, en, wantAim) {
  var best = null, bs = -1e9;
  var aliveN = 1 + en.length;
  for (var i = 0; i < state.items.length; i++) {
    var it = state.items[i];
    var d = dist(me.x, me.y, it.x, it.y);
    var val = itemVal(it.type);
    if (it.type === 'shield') val *= 1 + 0.10 * (aliveN - 2);
    if (me.ammo < 3 && (it.type === 'rapid' || it.type === 'triple')) val *= 1.25;
    if (me.weapon && (me.weapon.type === 'laser' || me.weapon.type === 'homing') && (it.type === 'rapid' || it.type === 'triple')) val *= 0.45;
    if (d / 130 > it.timeLeft * 0.80) continue;
    var sc = val * 1000 / (d + 130);
    if (LOOT.active && dist(LOOT.x, LOOT.y, it.x, it.y) < 45 && LOOT.type === it.type) sc *= 1.25;
    if (sc > bs) { bs = sc; best = { x: it.x, y: it.y, d: d, type: it.type, val: val }; }
  }
  if (!best) { LOOT.active = false; return null; }
  LOOT.active = true; LOOT.x = best.x; LOOT.y = best.y; LOOT.type = best.type; LOOT.val = best.val;
  return best;
}

function routePath(me, tx, ty) {
  var a = cellOf(me.x, me.y), b = cellOf(tx, ty);
  if (a === b) return { x: tx, y: ty };
  var row = CELLD[b];
  if (row[a] > 900) return { x: tx, y: ty };
  var cur = a, guard = 0, path = [];
  while (cur !== b && guard++ < 140) {
    var nb = ADJ[cur], nxt = -1, bd = row[cur];
    for (var i = 0; i < nb.length; i++) {
      if (row[nb[i]] < bd) { bd = row[nb[i]]; nxt = nb[i]; }
    }
    if (nxt < 0) return { x: tx, y: ty };
    path.push(nxt); cur = nxt;
  }
  if (!path.length) return { x: tx, y: ty };
  /* line-of-sight smoothing: take the furthest cell center we can see */
  var pick = path[path.length - 1];
  for (var k = path.length - 1; k >= 0; k--) {
    var cc = path[k] % COLS, rr = (path[k] - cc) / COLS;
    if (segClear(me.x, me.y, (cc + 0.5) * CELL, (rr + 0.5) * CELL, 14)) { pick = path[k]; break; }
  }
  if (pick === b && segClear(me.x, me.y, tx, ty, 14)) return { x: tx, y: ty };
  var pc = pick % COLS, pr = (pick - pc) / COLS;
  return { x: (pc + 0.5) * CELL, y: (pr + 0.5) * CELL };
}

/* =============================== proposed firing =============================== */
function tryLaserUse(me, en) {
  if (!me.weapon || me.weapon.type !== 'laser') return null;
  if (TICK - LASERT >= 10) { LASERT = TICK; LASERSOL = solveLaser(me, en); }
  return LASERSOL;
}

/* =============================== V5 learned move scorer =============================== */
function wallDistAt(x, y) {
  var m = 1e9;
  for (var i = 0; i < WALLS.length; i++) {
    var w = WALLS[i];
    var cx = x < w.x1 ? w.x1 : (x > w.x2 ? w.x2 : x);
    var cy = y < w.y1 ? w.y1 : (y > w.y2 ? w.y2 : y);
    var d = hyp(x - cx, y - cy);
    if (d < m) m = d;
  }
  return m;
}
function learnMoveScore(c2, turn, move, frames, en, me, aimAng) {
  if (!P.learnDodge || !P.learnW || P.learnW.length !== 10) return null;
  var ex = SIMX[frames - 1], ey = SIMY[frames - 1], ea = SIMA[frames - 1];
  var bestD = 1e9, bestE = null, bestErr = Math.PI;
  for (var i = 0; i < en.length; i++) {
    var e = en[i];
    var d = dist(ex, ey, e.x, e.y);
    if (d < bestD) { bestD = d; bestE = e; bestErr = Math.abs(adiff(Math.atan2(e.y - ey, e.x - ex), ea)); }
  }
  var hitOpp = 0;
  if (bestE && bestD < 650 && bestErr < Math.atan2(15, Math.max(80, bestD)) + 0.02 && segClear(ex, ey, bestE.x, bestE.y, 4)) hitOpp = 1;
  var expo = 0;
  for (var j = 0; j < en.length; j++) if (segClear(ex, ey, en[j].x, en[j].y, 4)) expo++;
  var f = LEARN_F;
  f[0] = 1;
  f[1] = clamp(c2, -80, 200) / 100;
  f[2] = Math.min(Math.PI, bestErr) / 1.5;
  f[3] = hitOpp;
  f[4] = expo / 3;
  f[5] = Math.abs(move - LAST.move);
  f[6] = Math.abs(turn);
  f[7] = Math.min(2, wallDistAt(ex, ey) / 100);
  f[8] = move < 0 ? 1 : 0;
  f[9] = Math.min(1.5, bestD / 1000);
  var z = P.learnB;
  for (var q = 1; q < 10; q++) z += P.learnW[q] * (f[q] - P.learnMean[q]) / (P.learnStd[q] || 1);
  return z * P.learnScale;
}
var LEARN_F = new Float64Array(10);

/* =============================== V5 tactical mode =============================== */
function countIncomingThreats(state, me) {
  var n = 0;
  for (var i = 0; i < state.bullets.length; i++) {
    var b = state.bullets[i];
    if (b.owner === me.id) continue;
    var dx = me.x - b.x, dy = me.y - b.y;
    var d2 = dx * dx + dy * dy;
    if (d2 > 340 * 340) continue;
    var d = Math.sqrt(d2) + 1e-6;
    var vx = b.vx, vy = b.vy, sp = hyp(vx, vy) + 1e-6;
    var dot = (vx * dx + vy * dy) / (sp * d);
    if (dot > 0.15 || d < 120) n++;
  }
  for (var j = 0; j < state.missiles.length; j++) {
    var m = state.missiles[j];
    if (m.owner !== me.id && dist(m.x, m.y, me.x, me.y) < 420) n++;
  }
  return n;
}
function updateV5Mode(state, me, en, s) {
  INCOMING = countIncomingThreats(state, me);
  var aliveN = 1 + en.length;
  var timeLeft = TIME_LIMIT - s.time;
  /* weak-field: near-miss density (enemy accuracy proxy), requires sustained evidence */
  if (P.weakOn) {
    var nmf = 0;
    for (var bi = 0; bi < state.bullets.length; bi++) {
      var bb = state.bullets[bi];
      if (bb.owner === me.id) continue;
      if (dist(bb.x, bb.y, me.x, me.y) < P.weakNearR) nmf++;
    }
    NMEV = NMEV * 0.92 + nmf * 0.08;
    WEAK = (s.time > P.weakStart && aliveN >= 3 && (NMEV * 60) < P.weakNM2);
  } else WEAK = false;
  var m;
  if (aliveN <= 2) m = 'DUEL';
  else if (aliveN >= P.chaosAlive) m = 'CHAOS';
  else if (WEAK) m = 'WEAK';
  else if (INCOMING >= ((aliveN >= 3) ? P.evadeNMany : P.evadeN)) m = 'EVADE';
  else m = 'FFA_MID';
  MODE = m;
  /* per-regime parameter bundle */
  RG.range = 1; RG.dodge = 1; RG.align = 0; RG.supp = 0;
  RG.sfc = (P.shootFirstClrMany || -10); RG.loot = 1;
  RG.third = P.thirdPartyW || 0;
  if (m === 'DUEL') {
    RG.range = P.duelRangeMul; RG.sfc = P.shootFirstClr; RG.loot = 0;
  } else if (m === 'CHAOS') {
    RG.range = P.chaosRangeMul * P.chaosRangeMul2; RG.dodge = P.chaosDodgeMul;
    RG.align = P.chaosAlignAdd; RG.supp = P.chaosSuppAdd; RG.sfc = P.chaosSfc;
    RG.third += P.chaosThirdW;
  } else if (m === 'FFA_MID') {
    RG.align = P.midAlignAdd; RG.supp = P.midSuppAdd; RG.sfc = P.midSfc; RG.dodge *= P.midDodge;
    RG.third = P.ffaThird;
  } else if (m === 'WEAK') {
    RG.range *= P.weakRangeMul2; RG.dodge *= P.weakDodgeMul2;
  } else if (m === 'EVADE') {
    RG.dodge *= P.evadeDodgeMul; RG.sfc = 0.5;
  }
  if (MAP_SMALL) { RG.range *= P.mapSmallRangeMul; RG.dodge *= P.mapSmallDodgeMul; }
  return m;
}

/* =============================== main decision =============================== */
function closeDanger(state, me) {
  for (var i = 0; i < state.bullets.length; i++) {
    var b = state.bullets[i];
    if (b.owner === me.id) continue;
    if (dist(b.x, b.y, me.x, me.y) < (P.dangerR || 150)) return true;
  }
  for (var j = 0; j < state.missiles.length; j++) {
    var m = state.missiles[j];
    if (m.owner !== me.id && dist(m.x, m.y, me.x, me.y) < 220) return true;
  }
  for (var k = 0; k < state.mines.length; k++) {
    var mn = state.mines[k];
    if ((mn.armed || mn.timeLeft < 1.5) && dist(mn.x, mn.y, me.x, me.y) < 170) return true;
  }
  return false;
}

var MISS = { steer: 0 };
function missileSteer(state, me, preds) {
  var acc = 0, cnt = 0;
  for (var i = 0; i < state.missiles.length; i++) {
    var m = state.missiles[i];
    if (m.owner !== me.id) continue;
    var bp = null, bd = 1e9;
    for (var j = 0; j < preds.length; j++) {
      var d = dist(m.x, m.y, preds[j].x, preds[j].y);
      if (d < bd) { bd = d; bp = preds[j]; }
    }
    if (!bp) continue;
    var ft = Math.min(bd / 170, 1.2);
    var want = Math.atan2(bp.y + bp.vy * ft - m.y, bp.x + bp.vx * ft - m.x);
    acc += clamp(adiff(m.angle, want) * 2.6, -1, 1);
    cnt++;
  }
  return cnt ? clamp(acc / cnt, -1, 1) : 0;
}

function decideImpl(s) {
  var out = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  if (!READY) return out;
  var me = s.me;
  if (!me || !me.alive) return out;
  TICK = s.tick; CUR = s; WORK = 0;
  updateTracks(s);
  updateIntel(s, me);
  updateSelfVel(me, s.tick);
  var en = aliveEnemies(s); MULTI = en.length >= 2;
  var phase = s.phase;
  if (phase === 'countdown') return out;

  buildThreats(s, me);
  if (P.modeOn) updateV5Mode(s, me, en, s);
  var aliveN = 1 + en.length;
  var tgt = (phase === 'fight') ? pickTarget(me, en, TGTID) : null;
  if (tgt) TGTID = tgt.id;
  var dT = tgt ? dist(me.x, me.y, tgt.x, tgt.y) : 1e9;

  /* ---- firing solution ---- */
  AIM = null;
  var laserAim = null;
  if (me.weapon && me.weapon.type === 'laser') {
    laserAim = tryLaserUse(me, en);
  }
  if (laserAim) {
    AIM = { ang: laserAim.ang, kind: 'laser', id: laserAim.hits[0] };
  } else if (tgt) {
    var hasLos = segClear(me.x, me.y, tgt.x, tgt.y, 6);
    var direct = solveDirect(me, tgt, 2.0);
    if (direct) AIM = direct;
    if (P.aimPredict && direct) {
      var aware = Math.abs(adiff(tgt.angle, Math.atan2(me.y - tgt.y, me.x - tgt.x))) < 1.15 || dT < 280;
      if (aware) {
        var pa = solvePredictAim(me, tgt, direct);
        if (pa.ok) AIM = { ang: pa.ang, kind: 'predict', id: tgt.id, px: pa.px, py: pa.py, tHit: pa.tHit };
      }
    }
    else if ((!hasLos || P.bankOn) && TICK - BANKT >= P.bankEvery) {
      var list = [];
      for (var bi = 0; bi < en.length; bi++) {
        if (dist(me.x, me.y, en[bi].x, en[bi].y) <= P.bankRange) list.push(en[bi]);
      }
      list.sort(function (a, b) { return dist(me.x, me.y, a.x, a.y) - dist(me.x, me.y, b.x, b.y); });
      if (list.length > 3) list.length = 3;
      if (list.length) {
        BANKT = TICK;
        var sols = sampleShots(me, list, (P.det && en.length >= 2) ? 1.8 : 2.2, (en.length >= 4 ? ((P.det && en.length >= 2) ? P.bankRaysMany2 : P.manyRays) : ((P.det && en.length >= 2) ? P.bankRaysDet : P.bankRays)), (P.det && en.length >= 2) ? 6 : 7);
        var bb = null;
        for (var q = 0; q < sols.length; q++) {
          var so = sols[q];
          if (so.d > HIT_R) continue;
          var ee = findEnemy(en, so.id);
          if (!ee) continue;
          var sc = (10 - so.d) + (ee.id === TGT ? 2 : 0);
          if (!bb || sc > bb.sc) bb = { ang: so.ang, d: so.d, id: so.id, kind: 'bank', sc: sc };
        }
        if (bb) BANKSOL = bb;
      }
    }
    var fragOK = (P.fragMode >= 2) ? (en.length >= 2) : (P.fragMode >= 1);
    if (!AIM && fragOK && me.weapon && me.weapon.type === 'frag') {
      if (TICK - FRAG.tick > 6) solveFrag(me, en, P.fragRays);
      if (FRAG.ok && fragScoreAt(FRAG.ex, FRAG.ey, en, me) > 0.03) {
        AIM = { ang: FRAG.ang, kind: 'frag', id: tgt.id, ex: FRAG.ex, ey: FRAG.ey };
      }
    }
    if (!AIM && (!hasLos || P.bankOn)) {
      var bankOK = false;
      if (BANKSOL && (TICK - BANKSOL.tick) < 70) {
        var bt2 = findEnemy(en, BANKSOL.id);
        if (bt2) {
          var mb = bulletStart(me, BANKSOL.ang, R_B);
          pathSim(mb.x, mb.y, Math.atan2(mb.vy, mb.vx), R_B, 2.2, 8);
          pathClosest(bt2.x, bt2.y, bt2.vx, bt2.vy);
          if (MR.d <= HIT_R + 7) { bankOK = true; BANKSOL.tick = TICK; }
        }
      }
      if (!bankOK && TICK - BANKT >= P.bankEvery) {
        var list = [];
        for (var bi = 0; bi < en.length; bi++) {
          if (dist(me.x, me.y, en[bi].x, en[bi].y) <= P.bankRange) list.push(en[bi]);
        }
        list.sort(function (a, b) { return dist(me.x, me.y, a.x, a.y) - dist(me.x, me.y, b.x, b.y); });
        if (list.length > 3) list.length = 3;
        if (list.length) {
          BANKT = TICK;
          var sols = sampleShots(me, list, (P.det && en.length >= 2) ? 1.8 : 2.2, (en.length >= 4 ? ((P.det && en.length >= 2) ? P.bankRaysMany2 : P.manyRays) : ((P.det && en.length >= 2) ? P.bankRaysDet : P.bankRays)), (P.det && en.length >= 2) ? 6 : 7);
          var bb = null;
          for (var q = 0; q < sols.length; q++) {
            var so = sols[q];
            if (so.d > HIT_R) continue;
            var ee = findEnemy(en, so.id);
            if (!ee) continue;
            var sc = (10 - so.d) - Math.abs(adiff(me.angle, so.ang)) * 5;
            if (!bb || sc > bb.sc) bb = { ang: so.ang, d: so.d, id: so.id, kind: 'bank', sc: sc, tick: TICK };
          }
          if (bb) { BANKSOL = bb; bankOK = true; }
        }
      }
      if (bankOK) AIM = { ang: BANKSOL.ang, kind: 'bank', id: BANKSOL.id };
    }
    if (AIM) TGT = AIM.id, TGTT = TICK;
    else if (TICK - TGTT > 12) TGT = tgt.id, TGTT = TICK;
  }
  if (!tgt) TGT = -1;

  /* V6.5: opportunity fire - stop & shoot when a clean shot exists but no primary aim */
  if (P.oppFire && !AIM && phase === 'fight' && aliveN >= 3 && (MAP_SMALL || P.oppFireAll) && me.fireCooldown <= DT + 1e-6 && INCOMING <= P.oppFireIncoming) {
    var oppE = null, oppSol = null, oppD = 1e9;
    for (var oi = 0; oi < en.length; oi++) {
      var oe = en[oi];
      var od = dist(me.x, me.y, oe.x, oe.y);
      if (od < 110 || od > P.oppFireRange) continue;
      if (!segClear(me.x, me.y, oe.x, oe.y, 6)) continue;
      var oa = Math.atan2(oe.y - me.y, oe.x - me.x);
      if (Math.abs(adiff(me.angle, oa)) > P.oppFireTurn) continue;
      var osol = solveDirect(me, oe, 1.6);
      if (osol && od < oppD) { oppD = od; oppE = oe; oppSol = osol; }
    }
    if (oppE) {
      AIM = oppSol; tgt = oppE; dT = oppD; TGT = AIM.id; TGTID = oppE.id;
      grabIt = null; lootNow = null;
    }
  }

  /* ---- steering / range control ---- */
  var wantAng = me.angle, mv = 0, combat = false;
  var pref = P.rangeMid;
  if (s.time < 15) pref = P.rangeEarly;
  else if (s.time > 30) pref = P.rangeLate;
  pref = pref + jinkOffset(s);
  if (aliveN === 2) pref *= P.duelAggro;
  if (P.rangeMany && aliveN >= 4) pref *= P.rangeMany;
  else if (P.rangeThree && aliveN === 3) pref *= P.rangeThree;
  if (P.shieldPush && me.shield) pref *= 0.86;
  if (P.shieldPush2 && me.shield) pref *= P.shieldPush2;
  if (P.ammoRetreat && me.ammo < 2 && !me.weapon && tgt) pref *= 1.35;
  if (P.enemyPush && tgt) {
    var ti0 = INTEL[tgt.id];
    if (ti0) {
      if (ti0.ammo < 2.2 && (TICK - ti0.last) < 22) pref *= 0.80;
      else if (ti0.ammo > 6.5 && dT > 320) pref *= 0.92;
    }
  }
  if (P.endAggro && TIME_LIMIT - s.time < 12) { pref *= 0.85; }
  if (P.duelPush && MODE === 'DUEL' && tgt) {
    var td0 = INTEL[tgt.id];
    if (td0 && td0.ammo < 3 && (TICK - td0.last) < 24) pref *= P.duelPushMul;
  }
  if (P.modeOn) {
    pref *= RG.range;
  }
  if (P.crowdAlive > 0 && aliveN >= P.crowdAlive && tgt) {
    var nearN = 0;
    for (var ci = 0; ci < en.length; ci++) {
      if (en[ci].id === tgt.id) continue;
      if (dist(en[ci].x, en[ci].y, me.x, me.y) < 520) nearN++;
    }
    if (nearN >= 2) pref *= P.crowdFactor;
  }

  /* V6: weak field handled by regime layer */

  var grabIt = null;
  var lootNow = null;
  if (P.lootOn && phase === 'fight') {
    var nearThreat = false;
    for (var lb = 0; lb < s.bullets.length; lb++) {
      var lbb = s.bullets[lb];
      if (lbb.owner === me.id) continue;
      if (dist(lbb.x, lbb.y, me.x, me.y) < P.lootSafeR) { nearThreat = true; break; }
    }
    if (!nearThreat) for (var lm = 0; lm < s.mines.length; lm++) {
      var lmn = s.mines[lm];
      if ((lmn.armed || lmn.timeLeft < 1.5) && dist(lmn.x, lmn.y, me.x, me.y) < 180) { nearThreat = true; break; }
    }
    var lootWanted = P.lootOn && RG.loot && (P.safeLootOn ? (!nearThreat) : (INCOMING === 0 || (MODE === 'CHAOS' && INCOMING <= P.chaosLootIncoming))) && (!AIM || AIM.kind === 'bank');
    if (lootWanted) {
      lootNow = pickLoot(s, me, en, AIM && AIM.kind !== 'bank');
      if (lootNow) {
        if (MODE !== 'WEAK' && lootNow.d > P.lootAimRange) lootNow = null;
        if (MODE === 'CHAOS' && lootNow.d > 400) lootNow = null;
        if (MODE === 'CHAOS' && INCOMING > 0 && lootNow.type !== 'shield' && lootNow.type !== 'laser') lootNow = null;
        if (lootNow && lootNow.d > 150 && closeDanger(s, me)) lootNow = null;
      }
      if (lootNow) grabIt = lootNow;
    }
  } else if (P.lootMode && phase === 'fight' && !closeDanger(s, me)) {
    lootNow = pickLoot(s, me, en, AIM && AIM.kind !== 'bank');
    if (lootNow && lootNow.d < P.lootRange) grabIt = lootNow;
  }
  if (!grabIt && P.itemAggro && phase === 'fight' && !itemDanger(s, me)) {
    var itm = bestItem(s, me, en);
    if (itm && itm.val >= 1.0) {
      if (!AIM || AIM.kind === 'bank') { if (itm.d < P.itemTravelRange) grabIt = itm; }
      else if (itm.d < P.itemAimRange) grabIt = itm;
    }
  } else if (AIM && tgt && phase === 'fight' && !closeDanger(s, me)) {
    var ii = bestItem(s, me, en);
    if (ii && ii.d < P.grabRange && ii.val >= 1.0) grabIt = ii;
  }
  if (!P.itemAggro && P.itemRush && phase === 'fight') {
    var ir = bestItem(s, me, en);
    if (ir && ir.d < 620 && ir.val >= 1.15 && !closeDanger(s, me) && (s.time < 12 || ir.val >= 1.4)) grabIt = ir;
  }
  if (AIM && tgt) {
    combat = true;
    wantAng = AIM.ang;
    var band = P.band;
    if (P.combatMove && dT > pref + band) mv = 1;
    else if (P.combatMove && dT < pref - band) mv = -1;
    else mv = 0;
    if (P.kiteOn && !grabIt && MODE !== 'DUEL' && MODE !== 'EVADE') {
      var kdx = tgt.x - me.x, kdy = tgt.y - me.y, kd = hyp(kdx, kdy) + 1e-6;
      var kclosing = (tgt.vx * kdx + tgt.vy * kdy) / kd;
      if (kclosing > P.kiteSpeed && dT < P.kiteDist) mv = -1;
    }
    if (grabIt) { wantAng = Math.atan2(grabIt.y - me.y, grabIt.x - me.x); mv = 1; }
  } else if (tgt) {
    /* no shot: approach target, or grab a nearby item on the way */
    var gi = ((P.lootMode || P.lootOn) && lootNow) ? lootNow : bestItem(s, me, en);
    var goalX = tgt.x, goalY = tgt.y;
    if (grabIt) { goalX = grabIt.x; goalY = grabIt.y; }
    if (gi && gi.d < 560 && gi.val >= 1.0 && (gi.d < dT + 120 || dT > 420 || gi.val >= 1.4)) { goalX = gi.x; goalY = gi.y; }
    if (P.grabMore > 0 && gi && gi.d < 900 && gi.val >= 1.1 && (gi.d < dT + 260 || gi.val >= 1.35)) { goalX = gi.x; goalY = gi.y; }
    if (P.modeOn && MODE === 'CHAOS' && dT > 240) {
      var cc0 = cellOf(me.x, me.y);
      if (cellExposure(cc0, en) >= 2) {
        var bestCC = -1, bestCS = 1e9;
        for (var ci3 = 0; ci3 < NCELL; ci3++) {
          if (CELLD[cc0][ci3] > 2) continue;
          var cexp = cellExposure(ci3, en);
          var cd2 = dist(CX[ci3], CY[ci3], me.x, me.y);
          var csc = cexp * 140 + cd2 * 0.7;
          if (P.chaosWall) {
            var cwd = wallDistAt(CX[ci3], CY[ci3]);
            if (cwd < 70) csc -= 45;
            else if (cwd < 120) csc -= 15;
          }
          if (csc < bestCS) { bestCS = csc; bestCC = ci3; }
        }
        if (bestCC >= 0 && cellExposure(bestCC, en) < cellExposure(cc0, en)) {
          goalX = CX[bestCC]; goalY = CY[bestCC];
        }
      }
    }
    if (P.coverTravel && dT > 260) {
      var myC = cellOf(me.x, me.y);
      var myExp = cellExposure(myC, en);
      if (myExp >= P.coverThreshold) {
        var bestC = -1, bestSc = 1e9;
        for (var ci2 = 0; ci2 < NCELL; ci2++) {
          if (CELLD[myC][ci2] > 3) continue;
          var exp2 = cellExposure(ci2, en);
          var cd = dist(CX[ci2], CY[ci2], me.x, me.y);
          var sc4 = exp2 * 100 + cd * 0.6 + CELLD[myC][ci2] * 20;
          if (sc4 < bestSc) { bestSc = sc4; bestC = ci2; }
        }
        if (bestC >= 0 && cellExposure(bestC, en) < myExp) {
          goalX = CX[bestC]; goalY = CY[bestC];
        }
      }
    }
    var wp = routePath(me, goalX, goalY);
    wantAng = Math.atan2(wp.y - me.y, wp.x - me.x);
    var err = Math.abs(adiff(me.angle, wantAng));
    mv = err > 1.2 ? 0.15 : 1;
  } else {
    /* roam: grab items, otherwise drift toward map middle */
    var gi2 = (phase === 'fight' || P.itemAggro) ? ((P.lootMode && lootNow) ? lootNow : bestItem(s, me, en)) : null;
    var gx = gi2 ? gi2.x : MW * 0.5, gy = gi2 ? gi2.y : MH * 0.5;
    var wp2 = routePath(me, gx, gy);
    wantAng = Math.atan2(wp2.y - me.y, wp2.x - me.x);
    mv = Math.abs(adiff(me.angle, wantAng)) > 1.2 ? 0.2 : 1;
  }
  if (phase !== 'fight') mv = 0;

  /* ---- dodge override ---- */
  var baseTurn = clamp(adiff(me.angle, wantAng) * P.turnGain, -1, 1);
  var frames = (aliveN >= 4) ? P.dodgeFramesMany : P.dodgeFrames;
  var dTol = (aliveN >= 4) ? P.dodgeTolMany : P.dodgeTol;
  if (P.shieldDodge && me.shield) dTol *= P.shieldDodge;
  if (P.modeOn) dTol *= RG.dodge;
  simTraj(me, baseTurn, mv, frames);
  var clr = clearance(frames);
  var shootNow = false;
  if (P.shootFirst && phase === 'fight' && AIM && tgt && me.fireCooldown <= DT + 1e-6) {
    var qT = findEnemy(en, AIM.id) || tgt;
    var qA = nang(me.angle + baseTurn * TURNR * DT);
    var qTol = P.alignMul * Math.atan2(15, Math.max(80, dist(me.x, me.y, qT.x, qT.y)));
    qTol = clamp(qTol, 0.02, 0.12);
    if (Math.abs(adiff(qA, AIM.ang)) <= qTol) {
      var qNeed = (AIM.kind === 'bank') ? HIT_R + 2 : HIT_R + P.hitExtra;
      var qv = validateShot(me, qA, AIM, qT);
      if (qv.d <= qNeed) shootNow = true;
    }
  }
  var sfc = (en.length >= 3 && P.shootFirstClrMany) ? P.shootFirstClrMany : P.shootFirstClr;
  if (P.modeOn) sfc = RG.sfc;
  if (P.dodgeOn && clr < dTol && !(shootNow && clr > sfc)) {
    var bestSc = -1e9, bt = baseTurn, bm = mv;
    var turns = [-1, -0.6, -0.3, 0, 0.3, 0.6, 1, baseTurn];
    var moves = [1, 0.6, 0.2, -0.4, -1, mv];
    if (P.det && MULTI && WORK > P.workDodge) {
      turns = [-1, -0.3, 0, 0.3, 1, baseTurn];
      moves = [1, 0, -1, mv];
    }
    if (P.det && MULTI && WORK > P.workDodgeHard) {
      turns = [-1, 0, 1, baseTurn];
      moves = [1, 0, mv];
    }
    if (P.perfChaos && en.length >= 6 && (T_TOTAL > 200 || INCOMING >= 3)) {
      turns = [-1, -0.4, 0, 0.4, 1, baseTurn];
      moves = [1, 0, -1, mv];
    } else if (P.perfGuard && en.length >= 4 && T_TOTAL > 260) {
      turns = [-1, -0.3, 0, 0.3, 1, baseTurn];
      moves = [1, 0, -1, mv];
    }
    for (var ti = 0; ti < turns.length; ti++) {
      for (var mi = 0; mi < moves.length; mi++) {
        simTraj(me, turns[ti], moves[mi], frames);
        var c2 = clearance(frames);
        var sc2;
        var lsc2 = P.learnDodge ? learnMoveScore(c2, turns[ti], moves[mi], frames, en, me, AIM ? AIM.ang : null) : null;
        sc2 = c2 * 9;
        if (AIM) {
          sc2 -= Math.abs(adiff(SIMA[frames - 1], AIM.ang)) * 2.4;
          if (Math.abs(adiff(SIMA[frames - 1], AIM.ang)) < 0.13) sc2 += P.dodgeFireBonus;
        }
        sc2 -= Math.abs(moves[mi] - mv) * 1.0;
        if (lsc2 !== null && P.learnBlend) sc2 += P.learnBlend * (lsc2 - P.learnBase);
        if (P.crossDodge) sc2 -= cellExposure(cellOf(SIMX[frames - 1], SIMY[frames - 1]), en) * P.crossDodge;
        if (P.crossDodge2) sc2 -= cellExposure(cellOf(SIMX[frames - 1], SIMY[frames - 1]), en) * P.crossDodge2;
        if (sc2 > bestSc) { bestSc = sc2; bt = turns[ti]; bm = moves[mi]; }
        if (P.det && MULTI && WORK > P.workDodgeHard * 2) { ti = turns.length; break; }
      }
    }
    baseTurn = bt; mv = bm;
  }

  /* ---- fire ---- */
  var postA = nang(me.angle + baseTurn * TURNR * DT);
  var canAct = me.fireCooldown <= DT + 1e-6;
  if (phase === 'fight' && AIM && tgt && canAct) {
    var tgtNow = findEnemy(en, AIM.id) || tgt;
    var pdist = dist(me.x, me.y, tgtNow.x, tgtNow.y);
    /* special weapons first */
    if (laserAim && AIM.kind === 'laser' && me.weapon && me.weapon.type === 'laser') {
      var lh = castLaser(me, postA, en);
      if (lh.length) out.useProp = true;
    } else if (!out.useProp && me.weapon) {
      var w = me.weapon.type;
      if (w === 'homing' && pdist < 780) {
        var aimH = Math.atan2(tgtNow.y - me.y, tgtNow.x - me.x);
        if (Math.abs(adiff(postA, aimH)) < 0.45) out.useProp = true;
      } else if (w === 'mine') {
        var nearE = null, nd = 1e9;
        for (var mi2 = 0; mi2 < en.length; mi2++) {
          var dd2 = dist(me.x, me.y, en[mi2].x, en[mi2].y);
          if (dd2 < nd) { nd = dd2; nearE = en[mi2]; }
        }
        if (nearE && nd > 100 && nd < 380) {
          var ex = me.x - nearE.x, ey = me.y - nearE.y, el = hyp(ex, ey) + 1e-6;
          var closing = (nearE.vx * ex + nearE.vy * ey) / el;
          if (closing > 45 || Math.abs(adiff(Math.atan2(nearE.y - me.y, nearE.x - me.x), me.angle)) > 1.2) out.useProp = true;
        }
      } else if (w === 'frag') {
        if (AIM.kind === 'frag') {
          if (fragScoreAt(FRAG.ex, FRAG.ey, en, me) > 0.02 && Math.abs(adiff(postA, AIM.ang)) < 0.55) {
            var fsx = me.x + SELFV.vx * 1.1, fsy = me.y + SELFV.vy * 1.1;
            if (dist(FRAG.ex, FRAG.ey, fsx, fsy) > 135 && dist(FRAG.ex, FRAG.ey, me.x, me.y) > 115) out.useProp = true;
          }
        } else if (pdist > 130 && pdist < 300 && Math.abs(adiff(postA, Math.atan2(tgtNow.y - me.y, tgtNow.x - me.x))) < 0.18) {
          if (me.shield || pdist > 190) out.useProp = true;
        }
      }
    }
    /* bullets: fire whenever the simulated path would cross the predicted hull */
    if (!out.useProp) {
      var ammoOk = me.ammo >= 1 || (me.weapon && me.weapon.type === 'rapid');
      if (ammoOk) {
        var alignOK = true;
        if (P.alignGate) {
          var am2 = (P.alignMulMany && en.length >= 3) ? P.alignMulMany : P.alignMul;
          if (P.modeOn) am2 += RG.align;
          var tol2 = am2 * Math.atan2(15, Math.max(80, pdist));
          tol2 = clamp(tol2, 0.02, 0.12);
          if (AIM.kind === 'bank') tol2 *= 0.75;
          alignOK = Math.abs(adiff(postA, AIM.ang)) <= tol2;
        }
        if (alignOK) {
          var need = (AIM.kind === 'bank') ? HIT_R + 2 : HIT_R + P.hitExtra;
          if (me.weapon && me.weapon.type === 'rapid') need += 4;
          if (P.suppress && me.ammo >= P.suppressAmmo) need += P.suppressExtra;
          if (P.modeOn && me.ammo >= P.suppressAmmo) need += RG.supp;
          var vq = validateShot(me, postA, AIM, tgtNow);
          if (vq.d <= need) {
            var safe = selfHitTime(me, postA, (P.det && en.length >= 2) ? Math.min(P.selfHitT, P.selfHitT2) : P.selfHitT);
            var riskySelf = safe < P.selfBlock || safe < vq.t - 0.02;
            if (!riskySelf) out.fire = true;
          }
        }
      }
    }
  }

  /* V4: if no primary shot, sweep other visible enemies from the actual post-turn angle */
  if (P.multiFire && !out.fire && !out.useProp && phase === 'fight' && canAct && en.length > 1) {
    var ammoOk2 = me.ammo >= 1 || (me.weapon && me.weapon.type === 'rapid');
    if (ammoOk2) {
      var bestAl = 1e9, bestE = null;
      for (var oe = 0; oe < en.length; oe++) {
        var ee2 = en[oe];
        if (AIM && ee2.id === AIM.id) continue;
        var pd2 = dist(me.x, me.y, ee2.x, ee2.y);
        if (pd2 > 850) continue;
        if (!segClear(me.x, me.y, ee2.x, ee2.y, 7)) continue;
        var tol3 = P.alignMul * Math.atan2(15, Math.max(80, pd2));
        tol3 = clamp(tol3, 0.02, 0.12);
        var aTo = Math.atan2(ee2.y - me.y, ee2.x - me.x);
        if (Math.abs(adiff(postA, aTo)) > tol3 * 2.2) continue;
        var mo = bulletStart(me, postA, R_B);
        pathSim(mo.x, mo.y, Math.atan2(mo.vy, mo.vx), R_B, 2.2, 6);
        pathClosest(ee2.x, ee2.y, ee2.vx, ee2.vy);
        if (MR.d <= HIT_R + P.hitExtra && MR.d < bestAl) { bestAl = MR.d; bestE = ee2; }
      }
      if (bestE) {
        var safe2 = selfHitTime(me, postA, P.selfHitT);
        if (safe2 > P.selfBlock) out.fire = true;
      }
    }
  }

  if (phase !== 'fight') { out.fire = false; out.useProp = false; }
  out.move = clamp(mv, -1, 1);
  out.turn = clamp(baseTurn, -1, 1);
  out.steer = missileSteer(s, me, en);
  /* keep poking for stuck detection */
  pokeStuck(me, out, s);
  return out;
}

/* =============================== misc =============================== */
function jinkOffset(s) {
  if (TICK >= JINKT) {
    JINKT = TICK + 22 + Math.floor(Math.random() * 18);
    JINK = (Math.random() * 2 - 1) * P.jinkAmp;
  }
  return JINK;
}
function updateSelfVel(me, tick) {
  if (!SELFV.tick) { SELFV.x = me.x; SELFV.y = me.y; SELFV.vx = 0; SELFV.vy = 0; SELFV.tick = tick; return; }
  var dt = (tick - SELFV.tick) / 60;
  if (dt > 0 && dt < 0.3) {
    SELFV.vx = SELFV.vx * 0.5 + ((me.x - SELFV.x) / dt) * 0.5;
    SELFV.vy = SELFV.vy * 0.5 + ((me.y - SELFV.y) / dt) * 0.5;
  }
  SELFV.x = me.x; SELFV.y = me.y; SELFV.tick = tick;
}
var STUCK = { at: 0, x: 0, y: 0, dir: 0, until: 0 };
function pokeStuck(me, out, s) {
  if (TICK >= STUCK.at) {
    STUCK.at = TICK + 30;
    if (STUCK.x && dist(me.x, me.y, STUCK.x, STUCK.y) < 10 && Math.abs(out.move) > 0.5) {
      STUCK.until = TICK + 20;
      STUCK.dir = Math.random() < 0.5 ? -1 : 1;
    }
    STUCK.x = me.x; STUCK.y = me.y;
  }
  if (TICK < STUCK.until) out.turn = clamp(out.turn + STUCK.dir * 0.9, -1, 1);
}

/* =============================== init =============================== */
function initImpl(info) {
  RULES = info.rules;
  HL = RULES.tank.length / 2; HW = RULES.tank.width / 2;
  SPEED = RULES.tank.maxSpeed; REV = RULES.tank.maxReverseSpeed; TURNR = RULES.tank.maxTurnRate;
  BSPEED = RULES.bullet.speed; BLIFE = RULES.bullet.life;
  MUZZLE = HL + R_B + 1;
  TIME_LIMIT = RULES.round.timeLimit;
  buildMap(info);
  MAP_SMALL = (MW < 1100);
  READY = false;
  TICK = 0; TRACK = {}; AIM = null; AIMT = -999; BANKSOL = null; BANKT = -999;
  MODE = 'idle'; TGT = -1; TGTT = -999; TGTID = -1;
  GOAL = { cell: -1, x: 0, y: 0, kind: 'none' };
  PATH = []; PATHI = 0; PATHT = -999; PATHDST = -1;
  LAST = { move: 0, turn: 0, fire: false, useProp: false };
  T_TOTAL = 0; clearThreat();
  LASERSOL = null; LASERT = -999; MISSTEER = 0;
  SELFV = { vx: 0, vy: 0, tick: 0 };
  INTEL = {}; SEENB = {}; LOOT = { active: false, x: 0, y: 0, type: '', val: 0 };
  MODE = 'DUEL'; MODET = -999; RG = { range: 1, dodge: 1, align: 0, supp: 0, sfc: -10, loot: 1, third: 0 }; MAP_SMALL = false; WEAK = false; WEAKT = -999; WEAKSUM = 0; WEAKN = 0; DENS = 0; INCOMING = 0; NMEV = 0; SHOTFB = {}; LASTSHOT = { t: -999, tid: -1 };
  JINK = 0; JINKT = 0;
  STUCK = { at: 0, x: 0, y: 0, dir: 0, until: 0 };
  PO.x = 0; PO.y = 0;
  READY = true;
}

init = initImpl;
decide = decideImpl;
})();
