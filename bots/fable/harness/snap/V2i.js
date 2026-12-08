/*
 * ============================================================================
 *  Fable 5.2bot  ——  Tank Arena 参赛 bot
 * ============================================================================
 *  核心思路
 *   1. 逐位复刻引擎物理：子弹/碎片/手雷的镜面反弹、坦克与墙的 SAT 推离。
 *      场上每颗弹丸的整条寿命轨迹只算一次并缓存，之后每帧校验。
 *   2. 运动规划：每帧前向模拟一批候选操作序列（延续上一帧计划、寻路、瞄准、
 *      恒定操作、两段/三段 bang-bang），逐帧精确检测与所有弹丸、地雷、追踪弹的
 *      碰撞，选出"活得最久且代价最小"的那一条。
 *   3. 射击：给目标枚举一组机动（保持、停、前进、后退、各种转向），用含任意次
 *      反弹的精确弹道计算这一发能封死多少条逃生路线；全向扇形搜索直射角与
 *      反弹角；开火前验证这发子弹不会在可预见的时间内打回自己。
 *   4. 情报：根据新出现的子弹反推每个敌人的弹药与冷却；对敌人"可能的下一发"
 *      生成假想弹道提前让位；敌人可预测性在线统计。
 *   5. 道具：价值评估与抢夺、激光全向精确扫描、追踪弹/破片弹/地雷的使用时机；
 *      被追踪弹锁定时转身倒车并击落它；预判破片爆炸、规避地雷。
 *   6. 全程自计时并留足余量，任何异常都有兜底动作，保证不超时、不停摆。
 */
var FABLE52 = (function () {
'use strict';

// ============================================================ basics
const PI = Math.PI, TAU = Math.PI * 2;
const abs = Math.abs, sqrt = Math.sqrt, cos = Math.cos, sin = Math.sin, atan2 = Math.atan2;
const floor = Math.floor, ceil = Math.ceil, mmin = Math.min, mmax = Math.max, hypot = Math.hypot;
function rnd() { return Math.random(); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function normAngle(a) { a %= TAU; if (a > PI) a -= TAU; else if (a <= -PI) a += TAU; return a; }
function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
const clock = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
  ? function () { return performance.now(); } : function () { return Date.now(); };

// ============================================================ rules (overwritten in init from info.rules)
let DT = 1 / 60;
let HL = 21, HW = 12, SPD = 130, RSPD = 90, TURN = 3.4, BOUND_R = 24.25;
let AMMO_MAX = 5, REGEN = 1, FIRE_CD = 0.25, PROP_CD = 0.35, MAX_LIVE = 48;
let BSPD = 290, BR = 3.5, BLIFE = 5, BGRACE = 0.25;
let TIME_LIMIT = 60, PICK_R = 12;
let SH_GRACE = 0.5, RAPID_CD = 0.09, TRI_SPREAD = 0.21, LASER_B = 6;
let HM_SPD = 170, HM_TURN = 6, HM_LIFE = 8, HM_R = 5;
let FG_SPD = 200, FG_FUSE = 1.1, FG_R = 5, FG_N = 12, FG_PSPD = 260, FG_PLIFE = 1.2, FG_PR = 2.5, FG_PGRACE = 0.3;
let MN_ARM = 1.5, MN_TRIG = 24, MN_BLAST = 56, MN_LIFE = 30, MN_OM = 2;
const MUZ_GAP = 1;
let MUZ = 25.5;

function loadRules(R) {
  if (!R) return;
  DT = num(R.dt, 1 / num(R.tickRate, 60));
  const T = R.tank || {}, A = R.ammo || {}, Bu = R.bullet || {}, Rd = R.round || {}, It = R.items || {}, Pp = R.props || {};
  HL = num(T.length, 42) / 2; HW = num(T.width, 24) / 2; SPD = num(T.maxSpeed, 130); RSPD = num(T.maxReverseSpeed, 90); TURN = num(T.maxTurnRate, 3.4);
  BOUND_R = hypot(HL, HW) + 0.06;
  AMMO_MAX = num(A.max, 5); REGEN = num(A.regenSeconds, 1); FIRE_CD = num(A.fireCooldown, 0.25); PROP_CD = num(A.propCooldown, 0.35); MAX_LIVE = num(A.maxLiveBullets, 48);
  BSPD = num(Bu.speed, 290); BR = num(Bu.radius, 3.5); BLIFE = num(Bu.life, 5); BGRACE = num(Bu.ownerImmunity, 0.25);
  MUZ = HL + BR + MUZ_GAP;
  TIME_LIMIT = num(Rd.timeLimit, 60); PICK_R = num(It.pickupRadius, 12);
  const sh = Pp.shield || {}, ra = Pp.rapid || {}, tri = Pp.triple || {}, la = Pp.laser || {}, ho = Pp.homing || {}, fr = Pp.frag || {}, mi = Pp.mine || {};
  SH_GRACE = num(sh.grace, 0.5); RAPID_CD = num(ra.cooldown, 0.09); TRI_SPREAD = num(tri.spread, 0.21); LASER_B = num(la.bounces, 6);
  HM_SPD = num(ho.speed, 170); HM_TURN = num(ho.turnRate, 6); HM_LIFE = num(ho.life, 8); HM_R = num(ho.radius, 5);
  FG_SPD = num(fr.speed, 200); FG_FUSE = num(fr.fuse, 1.1); FG_R = num(fr.radius, 5); FG_N = num(fr.pieces, 12) | 0; FG_PSPD = num(fr.pieceSpeed, 260);
  FG_PLIFE = num(fr.pieceLife, 1.2); FG_PR = num(fr.pieceRadius, 2.5); FG_PGRACE = num(fr.pieceGrace, 0.3);
  MN_ARM = num(mi.arm, 1.5); MN_TRIG = num(mi.trigger, 24); MN_BLAST = num(mi.blast, 56); MN_LIFE = num(mi.life, 30); MN_OM = num(mi.ownerMargin, 2);
}

// ============================================================ tunables
const HP = 54;                 // planning horizon (ticks)
const EXT = 28;                // extra ticks checked with the tank parked at the plan's end pose
const HT = HP + EXT, HT1 = HT + 1;
const HE = 72, HE1 = HE + 1;   // enemy track horizon
const TK = 12;                 // maneuvers enumerated for the primary target
const MAXT = 224;              // max threats handed to the planner
const GRAZE = 3;               // px of soft margin around real bullets
const W_NAV = 1.0, W_DNG = 150, W_WALL = 1.5, W_GRAZE = 70, W_EXT = 240, W_KEEP = 6, W_SHIELD = 6000;
const W_VS = 900, W_FRAGV = 2500, W_LASV = 800;
const SWITCH = [5, 11, 18, 28];
const CM = [1, 1, 1, 0, 0, 0, -1, -1, -1], CT = [0, 1, -1, 0, 1, -1, 0, 1, -1];
const MAN_M = [0, 0, 1, -1, 1, 1, -1, -1, 0, 0, 0.5, -0.5], MAN_T = [0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 0, 0];
const ITEM_VALUE = { shield: 130, laser: 190, homing: 115, rapid: 105, triple: 85, frag: 62, mine: 30 };
const WEAPON_RANK = { laser: 6, homing: 5, rapid: 4, triple: 3, frag: 2, mine: 1 };
// V2 behaviour switches / weights (kept in one place so they can be A/B tested)
const K = {
  PB: 1,            // point-blank hypothetical shots
  PBW: 1.0,
  URG: 1,           // time / stalemate pressure
  SHPUSH: 1,        // push while shielded
  HABIT: 1,         // learn dodge habits
  ITEMTRK: 1,       // "drives to the item" target maneuver
  RESERVE: 2,       // ammo reserve curve (2: never run dry in front of a loaded enemy)
  FLANK: 1,         // missile flanking approach
  FINE: 1,          // finer planner candidates
  LOWAM: 1,         // retreat harder when out of ammo
  COMBO: 1,         // bullets + missile combination
  CQ: 1,            // close quarters: keep the gun on him instead of running with my back turned
  CQW: 1.2,
  DENY: 1,          // take strong items an enemy is about to get
  PEEK: 0,          // stalemate: drive to a firing position (measured negative: off)
  LOB: 1,           // stalemate: long bank shots from several directions
  LOBK: 170,
  ADV: 0,           // attack / defend by ammo advantage (measured negative: off)
  SHNEAR: 1,        // with a shield against an unshielded enemy: force the point-blank exchange
  URGT: 16,         // when the clock starts to matter (seconds, plus 10 per enemy)
  HOTPEEK: 1,       // holding laser / rapid / triple: go and get a line of fire
  LZF: 0,           // enemy laser: stay where his beam cannot sweep to quickly (measured useless: the beam is instant)
  LZW: 1.6,
  TAP: 1,           // double-tap shielded enemies
  TANK: 1,          // shield: take the bullet when that lets me land the killing shot
  BARREL: 1,        // danger depends more on where his barrel points
  SWAP: 1,          // item values relative to what I hold
  DUMP: 1,          // use up a single-use prop just before swapping it
  LZDENY: 1,        // a laser cannot be dodged: never let anybody else have one
  RSVA: 0.64,       // reserve curve: how fast the bar rises as the magazine empties
  RSVP: 1.6,
  RSVL: 0.1,        // extra bar for the last two rounds while he can still shoot back
};

// ============================================================ map data
let READY = false;
let MAPW = 0, MAPH = 0, COLS = 0, ROWS = 0, CELL = 110, NC = 0;
let NW = 0, WX1 = null, WY1 = null, WX2 = null, WY2 = null, WCX = null, WCY = null, WHX = null, WHY = null, ALLW = null;
let BS = 55, BW = 0, BH = 0, NB = 0, bkPS = null, bkPL = null, bkTS = null, bkTL = null;
let CG = 11, GW = 0, GH = 0, CLR = null;
let NG = 22, NGW = 0, NGH = 0, NN = 0, NAVOK = null, NAVCL = null, NAVPEN = null, NAVF = null, NAVV = null, NCOST = null;
let cellFlags = null, cellDist = null, bfsDist = null, bfsPrev = null, bfsQ = null;
let VIS = null;
const NDX = [1, -1, 0, 0, 1, 1, -1, -1], NDY = [0, 0, 1, -1, 1, -1, 1, -1];
const NLEN = new Float32Array(8);

// allocation-free ray / axis aligned rectangle test (same arithmetic as the engine's rayRect)
let RRt = 0, RRtmax = 0, RRnx = 0, RRny = 0;
function rayRect(ox, oy, dx, dy, x1, y1, x2, y2) {
  if (dx === 0 && dy === 0) return false;
  let tmin = -Infinity, tmax = Infinity, nx = 0, ny = 0;
  if (dx === 0) { if (ox < x1 || ox > x2) return false; }
  else {
    let ta = (x1 - ox) / dx, tb = (x2 - ox) / dx, n = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = n; ny = 0; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return false;
  }
  if (dy === 0) { if (oy < y1 || oy > y2) return false; }
  else {
    let ta = (y1 - oy) / dy, tb = (y2 - oy) / dy, n = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = 0; ny = n; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return false;
  }
  if (tmax < 0) return false;
  RRt = tmin; RRtmax = tmax; RRnx = nx; RRny = ny;
  return true;
}

function segClear(x1, y1, x2, y2, r) {
  const dx = x2 - x1, dy = y2 - y1;
  const lox = (x1 < x2 ? x1 : x2) - r, hix = (x1 < x2 ? x2 : x1) + r, loy = (y1 < y2 ? y1 : y2) - r, hiy = (y1 < y2 ? y2 : y1) + r;
  for (let w = 0; w < NW; w++) {
    if (WX1[w] > hix || WX2[w] < lox || WY1[w] > hiy || WY2[w] < loy) continue;
    if (rayRect(x1, y1, dx, dy, WX1[w] - r, WY1[w] - r, WX2[w] + r, WY2[w] + r) && RRt <= 1 && RRtmax >= 0) return false;
  }
  return true;
}

function wallDist(px, py) {
  let d = 1e9;
  for (let w = 0; w < NW; w++) {
    const dx = px < WX1[w] ? WX1[w] - px : px > WX2[w] ? px - WX2[w] : 0;
    const dy = py < WY1[w] ? WY1[w] - py : py > WY2[w] ? py - WY2[w] : 0;
    const v = sqrt(dx * dx + dy * dy);
    if (v < d) d = v;
  }
  return d;
}

function blockOf(x, y) {
  let bx = (x / BS) | 0, by = (y / BS) | 0;
  if (bx < 0) bx = 0; else if (bx >= BW) bx = BW - 1;
  if (by < 0) by = 0; else if (by >= BH) by = BH - 1;
  return by * BW + bx;
}
function cellIdx(x, y) {
  let c = floor(x / CELL), r = floor(y / CELL);
  if (c < 0) c = 0; else if (c >= COLS) c = COLS - 1;
  if (r < 0) r = 0; else if (r >= ROWS) r = ROWS - 1;
  return r * COLS + c;
}

function buildBuckets(margin) {
  const start = new Int32Array(NB + 1), tmp = [];
  for (let by = 0; by < BH; by++) for (let bx = 0; bx < BW; bx++) {
    const x1 = bx * BS - margin, y1 = by * BS - margin, x2 = (bx + 1) * BS + margin, y2 = (by + 1) * BS + margin;
    start[by * BW + bx] = tmp.length;
    for (let w = 0; w < NW; w++) if (WX2[w] >= x1 && WX1[w] <= x2 && WY2[w] >= y1 && WY1[w] <= y2) tmp.push(w);
  }
  start[NB] = tmp.length;
  return [start, Int16Array.from(tmp)];
}

// same neighbour order as the engine's bfsCells (east, south, west, north)
function bfsFrom(start) {
  bfsDist.fill(32000); bfsPrev.fill(-1);
  let qh = 0, qt = 0; bfsQ[qt++] = start; bfsDist[start] = 0;
  while (qh < qt) {
    const cur = bfsQ[qh++], c = cur % COLS, r = (cur - c) / COLS, f = cellFlags[cur], nd = bfsDist[cur] + 1;
    if (!(f & 2) && c + 1 < COLS) { const m = cur + 1; if (bfsDist[m] === 32000) { bfsDist[m] = nd; bfsPrev[m] = cur; bfsQ[qt++] = m; } }
    if (!(f & 4) && r + 1 < ROWS) { const m = cur + COLS; if (bfsDist[m] === 32000) { bfsDist[m] = nd; bfsPrev[m] = cur; bfsQ[qt++] = m; } }
    if (!(f & 8) && c > 0) { const m = cur - 1; if (bfsDist[m] === 32000) { bfsDist[m] = nd; bfsPrev[m] = cur; bfsQ[qt++] = m; } }
    if (!(f & 1) && r > 0) { const m = cur - COLS; if (bfsDist[m] === 32000) { bfsDist[m] = nd; bfsPrev[m] = cur; bfsQ[qt++] = m; } }
  }
}

function setupMap(map) {
  MAPW = map.width; MAPH = map.height; COLS = map.cols | 0; ROWS = map.rows | 0; CELL = map.cell; NC = COLS * ROWS;
  const ws = map.walls || []; NW = ws.length;
  WX1 = new Float64Array(NW); WY1 = new Float64Array(NW); WX2 = new Float64Array(NW); WY2 = new Float64Array(NW);
  WCX = new Float64Array(NW); WCY = new Float64Array(NW); WHX = new Float64Array(NW); WHY = new Float64Array(NW);
  ALLW = new Int16Array(NW);
  for (let i = 0; i < NW; i++) {
    const w = ws[i];
    WX1[i] = w.x1; WY1[i] = w.y1; WX2[i] = w.x2; WY2[i] = w.y2;
    WCX[i] = (w.x1 + w.x2) / 2; WCY[i] = (w.y1 + w.y2) / 2; WHX[i] = (w.x2 - w.x1) / 2; WHY[i] = (w.y2 - w.y1) / 2;
    ALLW[i] = i;
  }
  // wall buckets
  BS = CELL / 2; BW = ceil(MAPW / BS); BH = ceil(MAPH / BS); NB = BW * BH;
  let bk = buildBuckets(24); bkPS = bk[0]; bkPL = bk[1];
  bk = buildBuckets(46); bkTS = bk[0]; bkTL = bk[1];
  // conservative clearance grid (skips wall tests for tanks in the open)
  CG = CELL / 10; GW = ceil(MAPW / CG); GH = ceil(MAPH / CG);
  CLR = new Float32Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) CLR[gy * GW + gx] = wallDist((gx + 0.5) * CG, (gy + 0.5) * CG) - CG * 0.7072;
  // navigation grid
  NG = CELL / 5; NGW = Math.round(MAPW / NG); NGH = Math.round(MAPH / NG); NN = NGW * NGH;
  NAVOK = new Uint8Array(NN); NAVCL = new Float32Array(NN); NAVPEN = new Float32Array(NN); NAVF = new Float32Array(NN); NAVV = new Float32Array(NN); NCOST = new Float32Array(NN);
  for (let iy = 0; iy < NGH; iy++) for (let ix = 0; ix < NGW; ix++) {
    const n = iy * NGW + ix, d = wallDist((ix + 0.5) * NG, (iy + 0.5) * NG);
    NAVCL[n] = d; NAVOK[n] = d >= 14.5 ? 1 : 0; NAVPEN[n] = d < 31 ? 0.5 : 0;
  }
  for (let j = 0; j < 8; j++) NLEN[j] = NG * (j < 4 ? 1 : 1.41421356);
  // cell graph
  cellFlags = new Uint8Array(NC);
  const cells = map.cells || [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const cl = (cells[r] && cells[r][c]) || {};
    cellFlags[r * COLS + c] = (cl.n ? 1 : 0) | (cl.e ? 2 : 0) | (cl.s ? 4 : 0) | (cl.w ? 8 : 0);
  }
  bfsDist = new Int16Array(NC); bfsPrev = new Int16Array(NC); bfsQ = new Int16Array(NC + 4);
  cellDist = new Int16Array(NC * NC);
  for (let a = 0; a < NC; a++) { bfsFrom(a); for (let b = 0; b < NC; b++) cellDist[a * NC + b] = bfsDist[b]; }
  // coarse visibility between half-cell blocks
  VIS = new Uint8Array(NB * NB);
  for (let a = 0; a < NB; a++) {
    const ax = (a % BW + 0.5) * BS, ay = (floor(a / BW) + 0.5) * BS;
    VIS[a * NB + a] = 1;
    for (let b = a + 1; b < NB; b++) {
      const bx = (b % BW + 0.5) * BS, by = (floor(b / BW) + 0.5) * BS;
      const dx = bx - ax, dy = by - ay;
      if (dx * dx + dy * dy > 640 * 640) continue;
      if (segClear(ax, ay, bx, by, BR)) { VIS[a * NB + b] = 1; VIS[b * NB + a] = 1; }
    }
  }
  for (let k = 0; k <= HT; k++) reachR[k] = SPD * k * DT + BOUND_R + GRAZE + 2;
  READY = true;
}

// ============================================================ projectile stepping (exact copy of moveBouncing/expelCircle)
let pjx = 0, pjy = 0, pjvx = 0, pjvy = 0;
function pjMove(r, dt, L, s, e) {
  for (let pass = 0; pass < 2; pass++) {
    for (let q = s; q < e; q++) {
      const w = L[q];
      const x1 = WX1[w] - r, y1 = WY1[w] - r, x2 = WX2[w] + r, y2 = WY2[w] + r;
      if (pjx > x1 && pjx < x2 && pjy > y1 && pjy < y2) {
        const dl = pjx - x1, dr = x2 - pjx, du = pjy - y1, dd = y2 - pjy;
        const m = mmin(dl, dr, du, dd);
        if (m === dl) { pjx = x1 - 1e-3; if (pjvx > 0) pjvx = -pjvx; }
        else if (m === dr) { pjx = x2 + 1e-3; if (pjvx < 0) pjvx = -pjvx; }
        else if (m === du) { pjy = y1 - 1e-3; if (pjvy > 0) pjvy = -pjvy; }
        else { pjy = y2 + 1e-3; if (pjvy < 0) pjvy = -pjvy; }
      }
    }
  }
  let remaining = dt;
  for (let iter = 0; iter < 8 && remaining > 1e-9; iter++) {
    const dx = pjvx * remaining, dy = pjvy * remaining;
    let found = false, bt = 0, bnx = 0, bny = 0;
    for (let q = s; q < e; q++) {
      const w = L[q];
      if (rayRect(pjx, pjy, dx, dy, WX1[w] - r, WY1[w] - r, WX2[w] + r, WY2[w] + r) && RRt >= 0 && RRt <= 1 && (!found || RRt < bt)) { found = true; bt = RRt; bnx = RRnx; bny = RRny; }
    }
    if (!found) { pjx += dx; pjy += dy; break; }
    pjx += dx * bt; pjy += dy * bt;
    if (bnx !== 0) pjvx = -pjvx;
    if (bny !== 0) pjvy = -pjvy;
    pjx += bnx * 1e-3; pjy += bny * 1e-3;
    remaining *= (1 - bt);
  }
}
function pjStep(r) {
  const b = blockOf(pjx, pjy), s = bkPS[b], e = bkPS[b + 1];
  if (s === e) { pjx += pjvx * DT; pjy += pjvy * DT; return; }
  pjMove(r, DT, bkPL, s, e);
}
function pjSpawn(x, y, dx, dy, speed, r) {
  pjx = x; pjy = y; pjvx = dx * speed; pjvy = dy * speed;
  pjMove(r, (HL + r + MUZ_GAP) / speed, ALLW, 0, NW);
}

// ============================================================ tank stepping (exact copy of moveTank + pushWalls)
let tkx = 0, tky = 0, tka = 0, tkcs = 1, tksn = 0;
function tkSet(x, y, a) { tkx = x; tky = y; tka = a; tkcs = cos(a); tksn = sin(a); }
function tkPush() {
  const b = blockOf(tkx, tky), s = bkTS[b], e = bkTS[b + 1];
  if (s === e) return false;
  const acs = abs(tkcs), asn = abs(tksn);
  let any = false;
  for (let pass = 0; pass < 24; pass++) {
    let moved = false;
    for (let q = s; q < e; q++) {
      const w = bkTL[q];
      const dx = tkx - WCX[w], dy = tky - WCY[w], rhx = WHX[w], rhy = WHY[w];
      let ov = rhx + acs * HL + asn * HW - abs(dx);
      if (ov <= 1e-7) continue;
      let best = ov, mx = dx >= 0 ? 1 : -1, my = 0;
      ov = rhy + asn * HL + acs * HW - abs(dy);
      if (ov <= 1e-7) continue;
      if (ov < best) { best = ov; mx = 0; my = dy >= 0 ? 1 : -1; }
      const du = dx * tkcs + dy * tksn;
      ov = HL + acs * rhx + asn * rhy - abs(du);
      if (ov <= 1e-7) continue;
      if (ov < best) { best = ov; if (du >= 0) { mx = tkcs; my = tksn; } else { mx = -tkcs; my = -tksn; } }
      const dv = -dx * tksn + dy * tkcs;
      ov = HW + asn * rhx + acs * rhy - abs(dv);
      if (ov <= 1e-7) continue;
      if (ov < best) { best = ov; if (dv >= 0) { mx = -tksn; my = tkcs; } else { mx = tksn; my = -tkcs; } }
      tkx += mx * best; tky += my * best; moved = true;
    }
    if (!moved) break;
    any = true;
  }
  return any;
}
function tkStep(m, t) {
  if (t !== 0) { tka = normAngle(tka + t * TURN * DT); tkcs = cos(tka); tksn = sin(tka); }
  if (m !== 0) { const sp = m >= 0 ? SPD : RSPD; tkx += tkcs * m * sp * DT; tky += tksn * m * sp * DT; }
  let gx = (tkx / CG) | 0, gy = (tky / CG) | 0;
  if (gx < 0) gx = 0; else if (gx >= GW) gx = GW - 1;
  if (gy < 0) gy = 0; else if (gy >= GH) gy = GH - 1;
  if (CLR[gy * GW + gx] < BOUND_R) tkPush();
}
// squared distance from point to an oriented tank hull
function hullD2(px, py, x, y, cs, sn) {
  const dx = px - x, dy = py - y;
  let ex = abs(dx * cs + dy * sn) - HL, ey = abs(dy * cs - dx * sn) - HW;
  if (ex < 0) ex = 0; if (ey < 0) ey = 0;
  return ex * ex + ey * ey;
}

// ============================================================ world state
const W = {
  tick: -1, time: 0, phase: 'countdown', stepped: false, myId: 0, mx: 0, my: 0, ma: 0, alive: true,
  ammo: 0, regenIn: 0, cd: 0, shield: false, inv: 0, invTicks: 0, weapon: null, weaponT: 0,
  canFire: false, canProp: false, fireIn: 1, ammoNext: 0, myBullets: 0, pickAt: 0, lastWeapon: null, enemiesAlive: 0, gap: 1,
};
const EN = [];
let ALIVE = [];
let ITEMS = [], MINES = [], BOMBS = [], MISSILES = [];
const MYM = [];                 // my homing missiles currently in flight (steered via `steer`)
let nMym = 0;
let lastBloodTime = 0, prevAliveCount = 0;
const mineLeft = new Map();     // my own mines: id -> true once I have left the safe radius
const STATS = { desync: 0, plans: 0, stageB: 0, stageC: 0, fires: 0, fallback: 0, errors: 0, lastErr: '', slow: 0, maxMs: 0 };

function newEnemy(id) {
  return {
    id: id, name: '', x: 0, y: 0, a: 0, cs: 1, sn: 0, alive: false, seen: -9, mv: 0, tr: 0, spd: 0,
    shield: false, inv: false, invLeft: 0, weapon: null, prevWeapon: null,
    ammo: AMMO_MAX, timer: 0, cd: 0, errEma: 18, pred: 0.5, hx: new Float32Array(32), hy: new Float32Array(32), hOk: new Uint8Array(32),
    hist: new Float32Array(12), hn: new Float32Array(12), hnSum: 0,
    slot: 0, dist: 0, pathD: 0, los: false, still: 0,
  };
}

// ---- bullet trajectory cache
const TRAJ_CAP = 306;
const BUL = new Map();
const trajPool = [];
let bulArr = [];
const newShots = new Int16Array(64);

function trackBullets(list) {
  bulArr.length = 0;
  const tick = W.tick;
  for (let i = 0; i < list.length; i++) {
    const b = list[i]; if (!b) continue;
    let rec = BUL.get(b.id), fresh = false;
    if (rec) {
      const k = tick - rec.t0;
      if (k < 0 || k > rec.n || abs(rec.xs[k] - b.x) > 1e-4 || abs(rec.ys[k] - b.y) > 1e-4) { fresh = true; STATS.desync++; }
    } else {
      rec = trajPool.length ? trajPool.pop() : { id: 0, owner: 0, frag: false, r: BR, t0: 0, n: 0, u0: 0, grace: 15, seen: 0, xs: new Float64Array(TRAJ_CAP), ys: new Float64Array(TRAJ_CAP) };
      rec.id = b.id; BUL.set(b.id, rec); fresh = true;
      if (b.kind !== 'frag' && b.owner >= 0 && b.owner < 64) newShots[b.owner]++;
    }
    if (fresh) {
      rec.owner = b.owner; rec.frag = b.kind === 'frag';
      rec.r = num(b.radius, rec.frag ? FG_PR : BR);
      const life = rec.frag ? FG_PLIFE : BLIFE, tl = num(b.timeLeft, life);
      rec.t0 = tick; rec.u0 = Math.round((life - tl) / DT);                     // updates already applied
      rec.grace = floor((rec.frag ? FG_PGRACE : BGRACE) / DT + 1e-6);            // owner is immune while updates <= grace
      let n = ceil(tl / DT - 1e-6); if (n > TRAJ_CAP - 1) n = TRAJ_CAP - 1; if (n < 0) n = 0;
      pjx = b.x; pjy = b.y; pjvx = b.vx; pjvy = b.vy;
      const xs = rec.xs, ys = rec.ys, r = rec.r;
      xs[0] = pjx; ys[0] = pjy;
      for (let k = 1; k <= n; k++) { pjStep(r); xs[k] = pjx; ys[k] = pjy; }
      rec.n = n;
    }
    rec.seen = tick;
    bulArr.push(rec);
  }
  if (BUL.size > bulArr.length) {
    for (const kv of BUL) { const rec = kv[1]; if (rec.seen !== tick) { BUL.delete(kv[0]); trajPool.push(rec); } }
  }
}

function readState(s) {
  const me = s.me, tick = s.tick | 0;
  W.gap = tick - W.tick; W.tick = tick;
  const prevTime = W.time; W.time = num(s.time, 0); W.phase = s.phase || 'fight';
  W.stepped = W.time > prevTime + 1e-9;
  W.myId = me.id; W.mx = me.x; W.my = me.y; W.ma = me.angle; W.alive = !!me.alive;
  W.ammo = me.ammo | 0; W.regenIn = num(me.ammoRegenIn, 0); W.cd = num(me.fireCooldown, 0);
  W.shield = !!me.shield; W.inv = num(me.invulnerable, 0); W.invTicks = W.inv > 0 ? mmax(0, ceil(W.inv / DT - 1e-6) - 1) : 0;
  let wp = me.weapon ? me.weapon.type : null, wt = (me.weapon && me.weapon.timeLeft != null) ? me.weapon.timeLeft : 1e9;
  if (wp && wt <= DT + 1e-9) wp = null;           // expires before the next shot
  if (wp !== W.lastWeapon) { W.pickAt = W.time; W.lastWeapon = wp; }
  W.weapon = wp; W.weaponT = wt;

  // ---- bullets first (shot detection feeds the ammo model)
  newShots.fill(0);
  trackBullets(s.bullets || []);
  let mine = 0;
  for (let i = 0; i < bulArr.length; i++) if (bulArr[i].owner === W.myId && !bulArr[i].frag) mine++;
  W.myBullets = mine;

  // ---- my own firing ability at the next engine step
  const cdAfter = mmax(0, W.cd - DT);
  let ammoAfter = W.ammo;
  if (W.ammo < AMMO_MAX && W.regenIn - DT <= 1e-9) ammoAfter++;
  W.ammoNext = ammoAfter;
  W.fireIn = W.cd > DT + 1e-9 ? ceil((W.cd - 1e-9) / DT) : 1;
  W.canFire = cdAfter <= 1e-9 && (wp === 'rapid' || ammoAfter >= 1) && mine < MAX_LIVE;
  W.canProp = cdAfter <= 1e-9;

  // ---- enemies
  const es = s.enemies || [];
  ALIVE.length = 0;
  for (let i = 0; i < es.length; i++) {
    const e = es[i]; if (!e) continue;
    let r = EN[e.id]; if (!r) r = EN[e.id] = newEnemy(e.id);
    const cont = r.seen === tick - 1 && r.alive;
    if (e.alive) {
      if (cont && W.stepped) {
        const tr = normAngle(e.angle - r.a) / (TURN * DT);
        r.tr = abs(tr) < 0.03 ? 0 : clamp(tr, -1, 1);
        const dx = e.x - r.x, dy = e.y - r.y, pr = dx * cos(e.angle) + dy * sin(e.angle);
        const mv = pr >= 0 ? pr / (SPD * DT) : pr / (RSPD * DT);
        r.mv = abs(mv) < 0.03 ? 0 : clamp(mv, -1, 1);
        r.spd = hypot(dx, dy) / DT;
        r.still = (r.spd < 4 && abs(r.tr) < 0.05) ? r.still + 1 : 0;
      } else if (!cont) { r.mv = 0; r.tr = 0; r.spd = 0; r.still = 0; }
      r.prevWeapon = r.weapon;
      r.x = e.x; r.y = e.y; r.a = e.angle; r.cs = cos(e.angle); r.sn = sin(e.angle);
      const inv = !!e.invulnerable;
      if (inv && !r.inv) r.invLeft = floor(SH_GRACE / DT + 0.5); else if (inv) r.invLeft = mmax(1, r.invLeft - 1); else r.invLeft = 0;
      r.inv = inv; r.shield = !!e.shield; r.weapon = e.weapon || null;
      // ammo model: same order as the engine (timers, then fire)
      if (W.stepped) {
        r.cd = mmax(0, r.cd - DT);
        if (r.ammo < AMMO_MAX) { r.timer -= DT; if (r.timer <= 1e-9) { r.ammo++; r.timer = r.ammo < AMMO_MAX ? r.timer + REGEN : 0; } }
        const ns = e.id < 64 ? newShots[e.id] : 0;
        if (ns > 0) {
          const rapid = r.prevWeapon === 'rapid';
          if (!rapid) { const wasFull = r.ammo >= AMMO_MAX; r.ammo = mmax(0, r.ammo - 1); if (wasFull) r.timer = REGEN; else if (r.timer <= 0) r.timer = REGEN; }
          r.cd = rapid ? RAPID_CD : FIRE_CD;
        } else if (r.prevWeapon && r.weapon === null && (r.prevWeapon === 'laser' || r.prevWeapon === 'homing' || r.prevWeapon === 'frag' || r.prevWeapon === 'mine')) {
          r.cd = PROP_CD;
        }
      }
      r.block = blockOf(r.x, r.y);
      r.dist = hypot(r.x - W.mx, r.y - W.my);
      r.alive = true; r.seen = tick; r.name = e.name;
      ALIVE.push(r);
    } else { r.alive = false; r.seen = tick; }
  }
  W.enemiesAlive = ALIVE.length;
  for (let i = 0; i < ALIVE.length; i++) ALIVE[i].slot = i;

  ITEMS = s.items || []; MINES = s.mines || []; BOMBS = s.bombs || []; MISSILES = s.missiles || [];
  nMym = 0;
  for (let i = 0; i < MISSILES.length && nMym < 4; i++) { const m = MISSILES[i]; if (m.owner === W.myId) MYM[nMym++] = m; }
  if (ALIVE.length < prevAliveCount) lastBloodTime = W.time;
  prevAliveCount = ALIVE.length;
  // my own mines stay harmless to me until I first leave their safe radius
  if (MINES.length || mineLeft.size) {
    const mcs = cos(W.ma), msn = sin(W.ma), lim = MN_TRIG + MN_OM;
    const live = new Set();
    for (let i = 0; i < MINES.length; i++) {
      const m = MINES[i]; if (m.owner !== W.myId) continue;
      live.add(m.id);
      if (!mineLeft.has(m.id)) mineLeft.set(m.id, false);
      if (!mineLeft.get(m.id) && hullD2(m.x, m.y, W.mx, W.my, mcs, msn) > lim * lim) mineLeft.set(m.id, true);
    }
    for (const id of mineLeft.keys()) if (!live.has(id)) mineLeft.delete(id);
  }
}

// ============================================================ danger field (exposure to enemy guns)
const DGX = new Float32Array(16), DGY = new Float32Array(16), DGC = new Float32Array(16), DGS = new Float32Array(16), DGW = new Float32Array(16);
const DGB = new Int32Array(16), DGL = new Uint8Array(16);
let nDng = 0;
let TARGET = null;

function enemyGunWeight(e) {
  let w = 1;
  if (e.weapon === 'laser') w = 2.4; else if (e.weapon === 'rapid' || e.weapon === 'triple') w = 1.7; else if (e.weapon === 'homing' || e.weapon === 'frag') w = 1.25;
  else if (e.ammo <= 0) w = e.timer > 0.45 ? 0.35 : 0.6;
  return w;
}
function buildDanger() {
  nDng = 0;
  for (let i = 0; i < ALIVE.length && nDng < 16; i++) {
    const e = ALIVE[i];
    DGX[nDng] = e.x; DGY[nDng] = e.y; DGC[nDng] = e.cs; DGS[nDng] = e.sn; DGB[nDng] = e.block;
    let w = enemyGunWeight(e);
    if (e === TARGET) w *= TARGET_DNG;
    DGL[nDng] = e.weapon === 'laser' ? 1 : 0;
    DGW[nDng] = w; nDng++;
  }
}
// laser sweep field: for every nav node, how far (rad) the nearest laser holder must turn before a beam crosses it
let LZG = null, lzOn = false;
function buildLaserField() {
  lzOn = false;
  if (!K.LZF) return;
  for (let i = 0; i < ALIVE.length; i++) {
    const e = ALIVE[i]; if (e.weapon !== 'laser') continue;
    if (!LZG || LZG.length !== NN) LZG = new Float32Array(NN);
    if (!lzOn) { LZG.fill(9); lzOn = true; }
    const N = 144;
    for (let q = 0; q < N; q++) {
      const ang = q * TAU / N - PI, dl = abs(normAngle(ang - e.a));
      laserPath(e.x, e.y, ang);
      for (let sg = 0; sg + 1 < lzN; sg++) {
        const ax = lzX[sg], ay = lzY[sg], bx = lzX[sg + 1], by = lzY[sg + 1], len = hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        const stp = NG * 0.5, ux = (bx - ax) / len * stp, uy = (by - ay) / len * stp, nst = ceil(len / stp);
        let px = ax, py = ay;
        for (let u = 0; u <= nst; u++, px += ux, py += uy) {
          const ix = (px / NG) | 0, iy = (py / NG) | 0;
          if (ix < 0 || iy < 0 || ix >= NGW || iy >= NGH) continue;
          const n = iy * NGW + ix;
          if (dl < LZG[n]) LZG[n] = dl;
        }
      }
    }
  }
}
function laserExposure(x, y) {
  let ix = (x / NG) | 0, iy = (y / NG) | 0;
  if (ix < 0) ix = 0; else if (ix >= NGW) ix = NGW - 1;
  if (iy < 0) iy = 0; else if (iy >= NGH) iy = NGH - 1;
  let m = LZG[iy * NGW + ix];
  // the hull is wider than one node: look at the four neighbours too
  if (ix > 0 && LZG[iy * NGW + ix - 1] < m) m = LZG[iy * NGW + ix - 1];
  if (ix + 1 < NGW && LZG[iy * NGW + ix + 1] < m) m = LZG[iy * NGW + ix + 1];
  if (iy > 0 && LZG[(iy - 1) * NGW + ix] < m) m = LZG[(iy - 1) * NGW + ix];
  if (iy + 1 < NGH && LZG[(iy + 1) * NGW + ix] < m) m = LZG[(iy + 1) * NGW + ix];
  return m > 8 ? 0 : 1 - 0.55 * (m / PI);
}
function dangerAt(x, y) {
  if (nDng === 0) return 0;
  let d = lzOn ? K.LZW * laserExposure(x, y) : 0; const bp = blockOf(x, y);
  for (let i = 0; i < nDng; i++) {
    const dx = x - DGX[i], dy = y - DGY[i], d2 = dx * dx + dy * dy;
    if (d2 > 176400) continue;
    if (!VIS[DGB[i] * NB + bp]) continue;
    const dist = sqrt(d2);
    let g = dist < 100 ? 1 : dist < 180 ? 1 - (dist - 100) * 0.00625 : dist < 280 ? 0.5 - (dist - 180) * 0.003 : 0.2 - (dist - 280) * 0.0014286;
    if (DGL[i] && !lzOn && g < 0.8) g = 0.8;
    const c = (dx * DGC[i] + dy * DGS[i]) / (dist + 1e-6);
    if (K.BARREL) g *= 0.5 + 0.5 * (c > 0 ? c : 0) + (c > 0.92 ? 0.2 : 0); else g *= 0.6 + 0.4 * (c > 0 ? c : 0);
    d += DGW[i] * g;
  }
  return d;
}

// ============================================================ navigation (Dijkstra cost-to-go field on a 22 px grid)
const HEAP_CAP = 16384;
const hpK = new Float32Array(HEAP_CAP), hpV = new Int32Array(HEAP_CAP);
let hpN = 0, hpTopK = 0;
function hpPush(k, v) {
  if (hpN >= HEAP_CAP) return;
  let i = hpN++;
  while (i > 0) { const p = (i - 1) >> 1; if (hpK[p] <= k) break; hpK[i] = hpK[p]; hpV[i] = hpV[p]; i = p; }
  hpK[i] = k; hpV[i] = v;
}
function hpPop() {
  const v = hpV[0]; hpTopK = hpK[0]; hpN--;
  if (hpN > 0) {
    const k = hpK[hpN], vv = hpV[hpN]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= hpN) break; if (c + 1 < hpN && hpK[c + 1] < hpK[c]) c++; if (hpK[c] >= k) break; hpK[i] = hpK[c]; hpV[i] = hpV[c]; i = c; }
    hpK[i] = k; hpV[i] = vv;
  }
  return v;
}
function nearestWalkable(x, y) {
  let ix = clamp(floor(x / NG), 0, NGW - 1), iy = clamp(floor(y / NG), 0, NGH - 1);
  if (NAVOK[iy * NGW + ix]) return iy * NGW + ix;
  let best = -1, bd = 1e18;
  for (let r = 1; r <= 4 && best < 0; r++) {
    for (let jy = iy - r; jy <= iy + r; jy++) for (let jx = ix - r; jx <= ix + r; jx++) {
      if (jx < 0 || jy < 0 || jx >= NGW || jy >= NGH) continue;
      const n = jy * NGW + jx; if (!NAVOK[n]) continue;
      const dx = (jx + 0.5) * NG - x, dy = (jy + 0.5) * NG - y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = n; }
    }
  }
  return best;
}
// hostile mines as seen by the planner / navigator
const MNX = new Float32Array(16), MNY = new Float32Array(16), MNH2 = new Float32Array(16), MNARM = new Int16Array(16);
let nMn = 0;
function navCompute(gx, gy, useDanger) {
  for (let n = 0; n < NN; n++) {
    NAVF[n] = 1e9;
    if (!NAVOK[n]) { NCOST[n] = -1; continue; }
    NCOST[n] = 1 + NAVPEN[n];
  }
  if (nMn > 0 || (useDanger && nDng > 0)) {
    for (let iy = 0; iy < NGH; iy++) for (let ix = 0; ix < NGW; ix++) {
      const n = iy * NGW + ix; if (NCOST[n] < 0) continue;
      const px = (ix + 0.5) * NG, py = (iy + 0.5) * NG;
      let blocked = false;
      for (let i = 0; i < nMn; i++) { const dx = px - MNX[i], dy = py - MNY[i]; if (dx * dx + dy * dy < 54 * 54) { blocked = true; break; } }
      if (blocked) { NCOST[n] = -1; continue; }
      if (useDanger) NCOST[n] += 0.55 * dangerAt(px, py);
    }
  }
  const g = nearestWalkable(gx, gy);
  if (g < 0) { NAVV.fill(0); return; }
  if (NCOST[g] < 0) NCOST[g] = 1;
  hpN = 0; NAVF[g] = 0; hpPush(0, g);
  while (hpN > 0) {
    const n = hpPop(), d = hpTopK;
    if (d > NAVF[n] + 1e-4) continue;
    const ix = n % NGW, iy = (n - ix) / NGW, cn = NCOST[n];
    for (let j = 0; j < 8; j++) {
      const nx = ix + NDX[j], ny = iy + NDY[j];
      if (nx < 0 || ny < 0 || nx >= NGW || ny >= NGH) continue;
      const m = ny * NGW + nx, cm = NCOST[m];
      if (cm < 0) continue;
      if (j >= 4 && (NCOST[iy * NGW + nx] < 0 || NCOST[ny * NGW + ix] < 0)) continue;
      const nd = d + NLEN[j] * (cm + cn) * 0.5;
      if (nd < NAVF[m]) { NAVF[m] = nd; hpPush(nd, m); }
    }
  }
  // make the field usable for interpolation: blocked / unreachable nodes inherit from neighbours
  let mx = 0;
  for (let n = 0; n < NN; n++) if (NAVF[n] < 1e8 && NAVF[n] > mx) mx = NAVF[n];
  for (let n = 0; n < NN; n++) NAVV[n] = NAVF[n];
  for (let pass = 0; pass < 2; pass++) {
    for (let iy = 0; iy < NGH; iy++) for (let ix = 0; ix < NGW; ix++) {
      const n = iy * NGW + ix; if (NAVV[n] < 1e8) continue;
      let best = 1e9;
      for (let j = 0; j < 8; j++) {
        const nx = ix + NDX[j], ny = iy + NDY[j];
        if (nx < 0 || ny < 0 || nx >= NGW || ny >= NGH) continue;
        const v = NAVV[ny * NGW + nx]; if (v < best) best = v;
      }
      if (best < 1e8) NAVF[n] = best + 34;
    }
    for (let n = 0; n < NN; n++) if (NAVV[n] >= 1e8 && NAVF[n] < 1e8) NAVV[n] = NAVF[n];
  }
  for (let n = 0; n < NN; n++) if (NAVV[n] >= 1e8) NAVV[n] = mx + 260;
}
function navSample(x, y) {
  let fx = x / NG - 0.5, fy = y / NG - 0.5;
  let ix = floor(fx), iy = floor(fy);
  if (ix < 0) { ix = 0; fx = 0; } else if (ix > NGW - 2) { ix = NGW - 2; fx = NGW - 1; }
  if (iy < 0) { iy = 0; fy = 0; } else if (iy > NGH - 2) { iy = NGH - 2; fy = NGH - 1; }
  const tx = fx - ix, ty = fy - iy, i = iy * NGW + ix;
  return (NAVV[i] * (1 - tx) + NAVV[i + 1] * tx) * (1 - ty) + (NAVV[i + NGW] * (1 - tx) + NAVV[i + NGW + 1] * tx) * ty;
}

// goal handling
let GOAL_T = 0;                 // 0 none, 1 point (item), 2 stand-off around the target
let GOAL_X = 0, GOAL_Y = 0, D_NEAR = 170, D_FAR = 250, TARGET_DNG = 0.4, DNG_SCALE = 1;
let navGX = -1e9, navGY = -1e9, navTick = -99, navType = -1;
let SKX = 0, SKY = 0, SK_ON = false;
let goalItem = null, patience = 0, lastShotTime = 0, laserItem = null;
let losSeen = 0, losSince = 0, peekOn = false, peekX = 0, peekY = 0, peekTick = -99, PRESS = 0;

function navTermV(f) {
  if (GOAL_T === 1) return f;
  if (GOAL_T === 2) return f > D_FAR ? f - D_FAR : f < D_NEAR ? (D_NEAR - f) * 1.6 : 0;
  return 0;
}
function pathPx(x1, y1, x2, y2) {
  const d = cellDist[cellIdx(x1, y1) * NC + cellIdx(x2, y2)], e = hypot(x2 - x1, y2 - y1);
  return d <= 0 ? e : mmax(e, d * CELL * 0.92);
}

function nextCell(c, goal) {
  if (c === goal) return c;
  const col = c % COLS, row = (c - col) / COLS, f = cellFlags[c], d = cellDist[c * NC + goal];
  if (!(f & 2) && col + 1 < COLS && cellDist[(c + 1) * NC + goal] < d) return c + 1;
  if (!(f & 4) && row + 1 < ROWS && cellDist[(c + COLS) * NC + goal] < d) return c + COLS;
  if (!(f & 8) && col > 0 && cellDist[(c - 1) * NC + goal] < d) return c - 1;
  if (!(f & 1) && row > 0 && cellDist[(c - COLS) * NC + goal] < d) return c - COLS;
  return c;
}
// the item an enemy is most likely driving to (so that he can be intercepted on the way)
function itemFor(e) {
  let best = null, bd = 430;
  for (let i = 0; i < ITEMS.length; i++) {
    const it = ITEMS[i];
    if (it.type === 'shield' && e.shield) continue;
    let d = pathPx(e.x, e.y, it.x, it.y);
    if (K.LZDENY && it.type === 'laser') d *= 0.6;
    if (d < bd) { bd = d; best = it; }
  }
  return best;
}

// ============================================================ enemy tracks
const oX = new Float32Array(16 * HE1), oY = new Float32Array(16 * HE1), oC = new Float32Array(16 * HE1), oS = new Float32Array(16 * HE1);
const trX = new Float32Array(TK * HE1), trY = new Float32Array(TK * HE1), trC = new Float32Array(TK * HE1), trS = new Float32Array(TK * HE1);
const trW = new Float32Array(TK), trDead = new Int16Array(TK), trHit = new Int16Array(TK);
const oHit = new Int16Array(32);
let trOn = false;

function buildEnemyTracks() {
  const tick = W.tick;
  for (let i = 0; i < ALIVE.length && i < 16; i++) {
    const e = ALIVE[i], base = i * HE1;
    tkSet(e.x, e.y, e.a);
    oX[base] = tkx; oY[base] = tky; oC[base] = tkcs; oS[base] = tksn;
    const mv = e.mv, tr = e.tr;
    if (mv === 0 && tr === 0) {
      for (let k = 1; k <= HE; k++) { oX[base + k] = tkx; oY[base + k] = tky; oC[base + k] = tkcs; oS[base + k] = tksn; }
    } else {
      for (let k = 1; k <= HE; k++) { tkStep(mv, tr); oX[base + k] = tkx; oY[base + k] = tky; oC[base + k] = tkcs; oS[base + k] = tksn; }
    }
    // predictability: compare the position predicted 24 ticks ago with where the enemy actually is
    const hi = tick & 31;
    if (e.hOk[hi] && W.stepped) { const er = hypot(e.hx[hi] - e.x, e.hy[hi] - e.y); e.errEma = e.errEma * 0.95 + er * 0.05; }
    const fi = (tick + 24) & 31;
    e.hx[fi] = oX[base + 24]; e.hy[fi] = oY[base + 24]; e.hOk[fi] = 1;
    e.pred = clamp(0.86 - e.errEma / 50, 0.22, 0.86);
    // dodge habits: which of the 12 maneuvers does this enemy keep choosing?
    if (W.stepped) {
      let hm = 0, hd = 1e9;
      for (let m = 0; m < 12; m++) {
        const dm = e.mv - MAN_M[m], dtr = e.tr - MAN_T[m], dd = dm * dm + dtr * dtr;
        if (dd < hd) { hd = dd; hm = m; }
      }
      let hs = 0;
      for (let m = 0; m < 12; m++) { e.hist[m] *= 0.985; hs += e.hist[m]; }
      e.hist[hm] += 1; hs += 1;
      for (let m = 0; m < 12; m++) e.hn[m] = e.hist[m] / hs;
      e.hnSum = hs;
    }
  }
}

function buildTargetTracks(e) {
  trOn = false;
  if (!e) return;
  const itm = K.ITEMTRK ? itemFor(e) : null;
  let itmW = 0;
  for (let m = 0; m < TK; m++) {
    const base = m * HE1;
    let mv = MAN_M[m], tr = MAN_T[m];
    if (m === 0) { mv = e.mv; tr = e.tr; }
    tkSet(e.x, e.y, e.a);
    trX[base] = tkx; trY[base] = tky; trC[base] = tkcs; trS[base] = tksn;
    if (m === TK - 1 && itm) {
      // drives to the item along the maze
      let wx = itm.x, wy = itm.y;
      const ce = cellIdx(itm.x, itm.y), ts = TURN * DT;
      for (let k = 1; k <= HE; k++) {
        if (k === 1 || (k & 7) === 0) {
          if (segClear(tkx, tky, itm.x, itm.y, 12)) { wx = itm.x; wy = itm.y; }
          else { const nc = nextCell(cellIdx(tkx, tky), ce); wx = (nc % COLS + 0.5) * CELL; wy = (floor(nc / COLS) + 0.5) * CELL; }
          if (k === 1) {
            const hd = abs(normAngle(atan2(wy - e.y, wx - e.x) - (e.mv < 0 ? e.a + PI : e.a)));
            itmW = (e.spd > 40 && hd < 0.6) ? ((itm.type === 'laser' || itm.type === 'homing' || itm.type === 'rapid') ? 6 : 4) : 1.3;
          }
        }
        const dx = wx - tkx, dy = wy - tky;
        if (dx * dx + dy * dy < 49) { mv = 0; tr = 0; }
        else {
          const er = normAngle(atan2(dy, dx) - tka), ae = abs(er);
          tr = clamp(er / ts, -1, 1); mv = ae < 0.45 ? 1 : ae < 1.15 ? 0.4 : 0;
        }
        tkStep(mv, tr); trX[base + k] = tkx; trY[base + k] = tky; trC[base + k] = tkcs; trS[base + k] = tksn;
      }
    }
    else if (mv === 0 && tr === 0) { for (let k = 1; k <= HE; k++) { trX[base + k] = tkx; trY[base + k] = tky; trC[base + k] = tkcs; trS[base + k] = tksn; } }
    else { for (let k = 1; k <= HE; k++) { tkStep(mv, tr); trX[base + k] = tkx; trY[base + k] = tky; trC[base + k] = tkcs; trS[base + k] = tksn; } }
    trDead[m] = 0;
  }
  const wp = e.pred, rest = (1 - wp) / (TK + 0.5);
  // blend in the habits observed so far: an enemy that keeps circling one way is predicted that way
  const hs = e.hnSum || 0;
  for (let m = 0; m < TK; m++) {
    let habit = 1;
    if (K.HABIT && hs > 3) habit = clamp(1 + 1.5 * (e.hn[m] * TK - 1), 0.2, 3.6);
    trW[m] = rest * habit;
  }
  trW[0] = wp + rest; trW[1] = rest * 1.5;
  if (itmW > 0) trW[TK - 1] = rest * itmW;
  // which maneuvers are already doomed by bullets in flight
  const tick = W.tick, ex = e.x, ey = e.y;
  for (let bi = 0; bi < bulArr.length; bi++) {
    const rec = bulArr[bi], off = tick - rec.t0, kmax = mmin(HE, rec.n - off);
    if (kmax < 1) continue;
    const xs = rec.xs, ys = rec.ys, r = rec.r;
    let lo = 0, hi = 0;
    for (let k = 1; k <= kmax; k++) {
      const dx = xs[off + k] - ex, dy = ys[off + k] - ey, rr = SPD * k * DT + BOUND_R + r + 1;
      if (dx * dx + dy * dy <= rr * rr) { if (!lo) lo = k; hi = k; }
    }
    if (!lo) continue;
    if (rec.owner === e.id) { const kg = rec.grace + 1 - rec.u0 - off; if (kg > lo) lo = kg; }
    for (let m = 0; m < TK; m++) {
      const base = m * HE1, lim = trDead[m] ? mmin(hi, trDead[m] - 1) : hi;
      for (let k = lo; k <= lim; k++) {
        const i = base + k, dx = xs[off + k] - trX[i], dy = ys[off + k] - trY[i];
        if (dx > 30 || dx < -30 || dy > 30 || dy < -30) continue;
        const c = trC[i], s = trS[i];
        let ax = abs(dx * c + dy * s) - HL, ay = abs(dy * c - dx * s) - HW;
        if (ax < 0) ax = 0; if (ay < 0) ay = 0;
        if (ax * ax + ay * ay <= r * r) { trDead[m] = k; break; }
      }
    }
  }
  trOn = true;
}

// ---- shot tracing: accumulates which target maneuvers / other enemies a bullet would hit
let shotMinK = 0;
function shotBegin() { for (let m = 0; m < TK; m++) trHit[m] = 0; for (let i = 0; i < 32; i++) oHit[i] = 0; shotMinK = 0; }
// bullet fired during engine step `tau` from (x0,y0) along (dx,dy)
function shotTrace(x0, y0, dx, dy, tau) {
  pjSpawn(x0, y0, dx, dy, BSPD, BR);
  const e = TARGET, r = BR, r2 = r * r, nA = ALIVE.length < 16 ? ALIVE.length : 16;
  const tslot = (trOn && e) ? e.slot : -1;
  for (let j = 1; ; j++) {
    const kk = tau - 1 + j;
    if (kk > HE) break;
    pjStep(r);
    if (tslot >= 0) {
      const dx0 = pjx - e.x, dy0 = pjy - e.y, rr = SPD * kk * DT + BOUND_R + r + 1;
      if (dx0 * dx0 + dy0 * dy0 <= rr * rr) {
        for (let m = 0; m < TK; m++) {
          if (trHit[m]) continue;
          const i = m * HE1 + kk, ddx = pjx - trX[i], ddy = pjy - trY[i];
          if (ddx > 30 || ddx < -30 || ddy > 30 || ddy < -30) continue;
          const c = trC[i], s = trS[i];
          let ax = abs(ddx * c + ddy * s) - HL, ay = abs(ddy * c - ddx * s) - HW;
          if (ax < 0) ax = 0; if (ay < 0) ay = 0;
          if (ax * ax + ay * ay <= r2) { trHit[m] = kk; if (!shotMinK || kk < shotMinK) shotMinK = kk; }
        }
      }
    }
    for (let o = 0; o < nA; o++) {
      if (o === tslot) continue;
      const base = o * HE1;
      // persistence track
      if (!oHit[o * 2]) {
        const i = base + kk, ddx = pjx - oX[i], ddy = pjy - oY[i];
        if (!(ddx > 30 || ddx < -30 || ddy > 30 || ddy < -30)) {
          const c = oC[i], s = oS[i];
          let ax = abs(ddx * c + ddy * s) - HL, ay = abs(ddy * c - ddx * s) - HW;
          if (ax < 0) ax = 0; if (ay < 0) ay = 0;
          if (ax * ax + ay * ay <= r2) oHit[o * 2] = kk;
        }
      }
      // standing still
      if (!oHit[o * 2 + 1]) {
        const ddx = pjx - oX[base], ddy = pjy - oY[base];
        if (!(ddx > 30 || ddx < -30 || ddy > 30 || ddy < -30)) {
          const c = oC[base], s = oS[base];
          let ax = abs(ddx * c + ddy * s) - HL, ay = abs(ddy * c - ddx * s) - HW;
          if (ax < 0) ax = 0; if (ay < 0) ay = 0;
          if (ax * ax + ay * ay <= r2) oHit[o * 2 + 1] = kk;
        }
      }
    }
  }
}
function hitWorth(e, kk) {
  let v = 1 - 0.45 * (kk / HE);                // long flights are less certain than the sampled maneuvers suggest
  if (e.shield) v *= SHIELD_HITW;
  return v;
}
let SV_main = 0, SV_other = 0, SHIELD_HITW = 0.38;
function shotValue() {
  let val = 0;
  SV_main = 0; SV_other = 0;
  if (trOn && TARGET) {
    let numr = 0, den = 0;
    const sh = K.TAP && TARGET.shield;
    for (let m = 0; m < TK; m++) {
      const dead = trDead[m], w = trW[m] * (dead && !sh ? 0.3 : 1);
      den += w;
      if (!trHit[m]) continue;
      if (!dead || trHit[m] <= dead) numr += w * hitWorth(TARGET, trHit[m]);
      else if (sh) numr += w * (1 - 0.45 * (trHit[m] / HE));
    }
    SV_main = den > 0 ? numr / den : 0;
    val = SV_main;
  }
  const nA = ALIVE.length < 16 ? ALIVE.length : 16;
  for (let o = 0; o < nA; o++) {
    const e = ALIVE[o]; if (e === TARGET && trOn) continue;
    let v = 0;
    if (oHit[o * 2]) v += (0.25 + 0.6 * e.pred) * hitWorth(e, oHit[o * 2]);
    if (oHit[o * 2 + 1] && e.still > 20) v += 0.12 * hitWorth(e, oHit[o * 2 + 1]);
    else if (oHit[o * 2 + 1] && !oHit[o * 2]) v += 0.1 * hitWorth(e, oHit[o * 2 + 1]);
    if (v > 0.95) v = 0.95;
    SV_other += v;
    val = 1 - (1 - val) * (1 - v);
  }
  return val;
}

// ============================================================ threats for the planner
const TPX = new Float32Array(MAXT * HT1), TPY = new Float32Array(MAXT * HT1);
const TRAD = new Float32Array(MAXT), TWT = new Float32Array(MAXT);
const TKIND = new Uint8Array(MAXT);            // 0 real, 1 hypothetical enemy shot (fades with time), 2 hypothetical but timed (frag pieces, laser line)
const TLO = new Int16Array(MAXT), THI = new Int16Array(MAXT);
let NT = 0, nReal = 0, soonReal = 0;
const reachR = new Float32Array(HT1);
const stS = new Int32Array(HT1 + 2);
let stL = new Int16Array(8192);
const stCnt = new Int32Array(HT1 + 2);
const VX = new Float64Array(HT1 + 4), VY = new Float64Array(HT1 + 4);

function addThreat(xs, ys, off, kFirst, kLast, r, kind, wt) {
  if (NT >= MAXT || kLast < kFirst) return -1;
  const base = NT * HT1, mx = W.mx, my = W.my;
  let lo = 0, hi = 0;
  for (let k = kFirst; k <= kLast; k++) {
    const px = xs[off + k], py = ys[off + k], dx = px - mx, dy = py - my, rr = reachR[k] + r;
    if (dx * dx + dy * dy <= rr * rr) { if (!lo) lo = k; hi = k; }
    TPX[base + k] = px; TPY[base + k] = py;
  }
  if (!lo) return -1;
  TRAD[NT] = r; TKIND[NT] = kind; TWT[NT] = wt; TLO[NT] = lo; THI[NT] = hi;
  return NT++;
}
function buildStepLists() {
  stCnt.fill(0);
  let total = 0;
  for (let i = 0; i < NT; i++) { for (let k = TLO[i]; k <= THI[i]; k++) stCnt[k]++; total += THI[i] - TLO[i] + 1; }
  if (total > stL.length) stL = new Int16Array(total * 2);
  let acc = 0;
  for (let k = 0; k <= HT + 1; k++) { stS[k] = acc; acc += stCnt[k]; stCnt[k] = stS[k]; }
  for (let i = 0; i < NT; i++) for (let k = TLO[i]; k <= THI[i]; k++) stL[stCnt[k]++] = i;
}

// my own persistence track (what an enemy would lead on)
const myPX = new Float32Array(HP + 2), myPY = new Float32Array(HP + 2);
let lastMove = 0, lastTurn = 0;

function vshot(x, y, dx, dy, kf, wt, limit) {
  if (kf > limit) return;
  pjSpawn(x, y, dx, dy, BSPD, BR);
  for (let j = 1; ; j++) { const k = kf - 1 + j; if (k > limit) break; pjStep(BR); VX[k] = pjx; VY[k] = pjy; }
  addThreat(VX, VY, 0, kf, limit, BR, 1, wt);
}

// missiles that are homing on me (simplified pursuit model inside the planner)
const MSX0 = new Float64Array(3), MSY0 = new Float64Array(3), MSA0 = new Float64Array(3), MSLIFE = new Int16Array(3);
const msx = new Float64Array(3), msy = new Float64Array(3), msa = new Float64Array(3);
const qmsx = new Float64Array(3), qmsy = new Float64Array(3), qmsa = new Float64Array(3);
let nMs = 0, missileNear = null, missileDist = 1e9;
// items that I must not drive over (they would replace a better weapon)
const AVX = new Float32Array(4), AVY = new Float32Array(4);
let nAv = 0;
// nearby tanks treated as soft obstacles
const OTX = new Float32Array(4), OTY = new Float32Array(4);
let nOt = 0;

function missileTargetsMe(m) {
  if (m.owner === W.myId) return false;
  const dm = hypot(W.mx - m.x, W.my - m.y);
  if (dm < 330 && abs(normAngle(atan2(W.my - m.y, W.mx - m.x) - atan2(m.vy, m.vx))) < 0.6) return true;
  if (dm < 120) return true;
  const mc = cellIdx(m.x, m.y);
  let bestKey = cellDist[mc * NC + cellIdx(W.mx, W.my)] * 1e5 + hypot(W.mx - m.x, W.my - m.y);
  for (let i = 0; i < ALIVE.length; i++) {
    const e = ALIVE[i]; if (e.id === m.owner) continue;
    const key = cellDist[mc * NC + cellIdx(e.x, e.y)] * 1e5 + hypot(e.x - m.x, e.y - m.y);
    if (key < bestKey - 1e-9 || (key <= bestKey && e.id < W.myId)) return false;
  }
  return true;
}

function buildThreats() {
  NT = 0; nReal = 0; soonReal = 0;
  const tick = W.tick, myId = W.myId;
  // ---- real bullets and fragments (exact)
  for (let i = 0; i < bulArr.length; i++) {
    const rec = bulArr[i], off = tick - rec.t0, kLast = mmin(HT, rec.n - off);
    let kFirst = 1;
    if (rec.owner === myId) { const kg = rec.grace - rec.u0 - off; if (kg > kFirst) kFirst = kg; }   // one tick conservative
    const id = addThreat(rec.xs, rec.ys, off, kFirst, kLast, rec.r, 0, 1);
    if (id >= 0) { nReal++; if (TLO[id] <= 46) soonReal++; }
  }
  // ---- frag grenades: the body detonates on contact, then hypothetical fragments for four phase samples
  for (let i = 0; i < BOMBS.length; i++) {
    const b = BOMBS[i];
    let ke = ceil(num(b.fuseLeft, FG_FUSE) / DT - 1e-6); if (ke < 1) ke = 1;
    pjx = b.x; pjy = b.y; pjvx = b.vx; pjvy = b.vy;
    const lim = mmin(ke, HT);
    let boomK = 0;
    for (let k = 1; k <= lim && !boomK; k++) {
      pjStep(FG_R); VX[k] = pjx; VY[k] = pjy;
      // contact with any enemy that keeps doing what it is doing
      for (let o = 0; o < ALIVE.length && o < 16; o++) {
        const e = ALIVE[o]; if (e.id === b.owner) continue;
        const ii = o * HE1 + (k < HE ? k : HE);
        if (hullD2(pjx, pjy, oX[ii], oY[ii], oC[ii], oS[ii]) <= FG_R * FG_R) { boomK = k; break; }
      }
    }
    if (!boomK) boomK = ke;
    if (boomK > HT) continue;
    if (b.owner !== myId) { const id = addThreat(VX, VY, 0, 1, boomK, FG_R, 0, 1); if (id >= 0) { nReal++; soonReal++; } }
    const bx = VX[boomK], by = VY[boomK];
    if (hypot(bx - W.mx, by - W.my) > 420 || boomK >= HT - 2) continue;
    const kg = b.owner === myId ? boomK + floor(FG_PGRACE / DT) : boomK + 1;
    for (let ph = 0; ph < 4; ph++) {
      const a0 = (ph + 0.5) / 4 * TAU / FG_N;
      for (let p = 0; p < FG_N; p++) {
        const a = a0 + p * TAU / FG_N;
        pjx = bx; pjy = by; pjvx = cos(a) * FG_PSPD; pjvy = sin(a) * FG_PSPD;
        const kl = mmin(HT, boomK + ceil(FG_PLIFE / DT));
        for (let k = boomK + 1; k <= kl; k++) { pjStep(FG_PR); VX[k] = pjx; VY[k] = pjy; }
        addThreat(VX, VY, 0, kg, kl, FG_PR, 2, W_FRAGV);
      }
    }
  }
  // ---- hypothetical shots from the enemies most able to hurt me right now
  let used = 0;
  if (W.phase !== 'ending') {
    // my persistence track
    tkSet(W.mx, W.my, W.ma); myPX[0] = tkx; myPY[0] = tky;
    for (let k = 1; k <= HP; k++) { tkStep(lastMove, lastTurn); myPX[k] = tkx; myPY[k] = tky; }
    const order = ALIVE.slice().sort(function (p, q) { return p.dist - q.dist; });
    for (let oi = 0; oi < order.length && used < 3; oi++) {
      const e = order[oi];
      if (e.dist > 440) break;
      let kf = e.cd > DT + 1e-9 ? ceil((e.cd - 1e-9) / DT) : 1;
      let pf = 1;
      if (e.weapon !== 'rapid' && e.ammo < 1) { const ka = mmax(1, ceil(e.timer / DT)); if (ka > kf) kf = ka; pf = 0.75; }
      if (kf > 26) continue;
      used++;
      const slot = e.slot, i0 = slot * HE1 + kf;
      const limit = 34;
      // (a) straight down the barrel, from where he will be when he can shoot
      const wa = W_VS * 0.6 * pf;
      vshot(oX[i0], oY[i0], oC[i0], oS[i0], kf, wa, limit);
      if (e.weapon === 'triple') {
        const ba = atan2(oS[i0], oC[i0]);
        vshot(oX[i0], oY[i0], cos(ba + TRI_SPREAD), sin(ba + TRI_SPREAD), kf, wa, limit);
        vshot(oX[i0], oY[i0], cos(ba - TRI_SPREAD), sin(ba - TRI_SPREAD), kf, wa, limit);
      }
      // (b) turned onto my current position, (c) leading my current motion
      const th = atan2(W.my - e.y, W.mx - e.x), kt = ceil(abs(normAngle(th - e.a)) / (TURN * DT));
      if (kt <= 14) {
        const k2 = kf > kt ? kf : (kt < 1 ? 1 : kt), wb = W_VS * 0.42 * pf * (1 - kt / 20);
        if (kt >= 2) vshot(e.x, e.y, cos(th), sin(th), k2, wb, limit);
        let kk = mmin(HP, k2 + ceil(mmax(0, e.dist - MUZ) / (BSPD * DT)));
        let th2 = atan2(myPY[kk] - e.y, myPX[kk] - e.x);
        kk = mmin(HP, k2 + ceil(mmax(0, hypot(myPX[kk] - e.x, myPY[kk] - e.y) - MUZ) / (BSPD * DT)));
        th2 = atan2(myPY[kk] - e.y, myPX[kk] - e.x);
        if (abs(normAngle(th2 - th)) > 0.03) {
          const kt2 = ceil(abs(normAngle(th2 - e.a)) / (TURN * DT));
          if (kt2 <= 14) vshot(e.x, e.y, cos(th2), sin(th2), kf > kt2 ? kf : (kt2 < 1 ? 1 : kt2), wb, limit);
        }
      }
    }
    // ---- point-blank: an enemy this close can fire the moment his cooldown ends
    for (let i = 0; K.PB && i < ALIVE.length && i < 3; i++) {
      const e = ALIVE[i];
      if (e.dist > 210) continue;
      const canNow = e.cd <= DT + 1e-9 && (e.weapon === 'rapid' || e.ammo >= 1);
      const kf = canNow ? 1 : mmax(1, ceil((e.cd - 1e-9) / DT));
      if (kf > 20) continue;
      const th = atan2(W.my - e.y, W.mx - e.x);
      const da = abs(normAngle(th - e.a));
      if (da > 0.95) continue;
      const wgt = K.PBW * W_VS * (da < 0.25 ? 1.7 : 1.05) * (canNow ? 1.15 : 1);
      const kt = ceil(abs(normAngle(th - e.a)) / (TURN * DT));
      const k2 = mmax(kf, mmin(kt, 12));
      if (k2 <= 22) vshot(e.x, e.y, cos(th), sin(th), k2, wgt, 26);
      const kk = mmin(HP, k2 + ceil(mmax(0, e.dist - MUZ) / (BSPD * DT)));
      const th2 = atan2(myPY[kk] - e.y, myPX[kk] - e.x);
      if (abs(normAngle(th2 - th)) > 0.05) {
        const kt2 = ceil(abs(normAngle(th2 - e.a)) / (TURN * DT));
        if (kt2 <= 12) vshot(e.x, e.y, cos(th2), sin(th2), mmax(kf, kt2), wgt * 0.9, 26);
      }
    }
    // ---- an enemy holding a laser: keep off the line his barrel currently draws
    for (let i = 0; i < ALIVE.length; i++) {
      const e = ALIVE[i]; if (e.weapon !== 'laser') continue;
      laserPath(e.x, e.y, e.a);
      let cnt = 0;
      for (let s = 0; s + 1 < lzN && cnt < 48; s++) {
        const ax = lzX[s], ay = lzY[s], bx = lzX[s + 1], by = lzY[s + 1], len = hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        for (let u = 0; u <= len && cnt < 48; u += 9) {
          const px = ax + (bx - ax) * u / len, py = ay + (by - ay) * u / len;
          if (hypot(px - W.mx, py - W.my) > 150) continue;
          for (let k = 1; k <= 26; k++) { VX[k] = px; VY[k] = py; }
          addThreat(VX, VY, 0, 1, 26, 5, 2, W_LASV); cnt++;
        }
      }
    }
  }
  // ---- mines
  nMn = 0;
  const mcs = cos(W.ma), msn = sin(W.ma);
  for (let i = 0; i < MINES.length && nMn < 16; i++) {
    const m = MINES[i];
    if (m.owner === myId && mineLeft.get(m.id) === false) continue;       // still inside my own safe radius
    const age = MN_LIFE - num(m.timeLeft, MN_LIFE);
    MNX[nMn] = m.x; MNY[nMn] = m.y;
    MNARM[nMn] = m.armed ? 0 : mmax(0, ceil((MN_ARM - age) / DT) - 1);
    const dNow = sqrt(hullD2(m.x, m.y, W.mx, W.my, mcs, msn));
    const hard = mmin(MN_TRIG + 5, mmax(MN_TRIG + 0.5, dNow - 1));
    MNH2[nMn] = hard * hard;
    nMn++;
  }
  // ---- missiles homing on me
  nMs = 0; missileNear = null; missileDist = 1e9;
  for (let i = 0; i < MISSILES.length; i++) {
    const m = MISSILES[i];
    if (!missileTargetsMe(m)) continue;
    const d = hypot(m.x - W.mx, m.y - W.my);
    if (d < missileDist) { missileDist = d; missileNear = m; }
    if (nMs < 3) { MSX0[nMs] = m.x; MSY0[nMs] = m.y; MSA0[nMs] = atan2(m.vy, m.vx); MSLIFE[nMs] = ceil(num(m.timeLeft, HM_LIFE) / DT); nMs++; }
  }
  // ---- items I should not touch, tanks I should not ram
  nAv = 0;
  if (W.weapon) {
    const myRank = WEAPON_RANK[W.weapon] || 0;
    const timed = W.weapon === 'rapid' || W.weapon === 'triple';
    for (let i = 0; i < ITEMS.length && nAv < 4; i++) {
      const it = ITEMS[i]; if (it.type === 'shield') continue;
      const rk = WEAPON_RANK[it.type] || 0;
      if (rk < myRank && !(timed && W.weaponT < 1.2)) { AVX[nAv] = it.x; AVY[nAv] = it.y; nAv++; }
    }
  }
  nOt = 0;
  for (let i = 0; i < ALIVE.length && nOt < 4; i++) { const e = ALIVE[i]; if (e.dist < 170) { OTX[nOt] = e.x; OTY[nOt] = e.y; nOt++; } }
  buildStepLists();
}

// ============================================================ laser geometry (exact copy of fireLaser's path)
const lzX = new Float64Array(12), lzY = new Float64Array(12);
let lzN = 0;
function laserPath(x, y, ang) {
  let dx = cos(ang), dy = sin(ang);
  lzX[0] = x; lzY[0] = y; lzN = 1;
  for (let seg = 0; seg <= LASER_B; seg++) {
    let found = false, bt = 0, bnx = 0, bny = 0;
    for (let w = 0; w < NW; w++) {
      if (rayRect(x, y, dx, dy, WX1[w], WY1[w], WX2[w], WY2[w]) && RRt >= 0 && (!found || RRt < bt)) { found = true; bt = RRt; bnx = RRnx; bny = RRny; }
    }
    if (!found) break;
    const ex = x + dx * bt, ey = y + dy * bt;
    lzX[lzN] = ex; lzY[lzN] = ey; lzN++;
    if (bnx !== 0) dx = -dx; else dy = -dy;
    x = ex + bnx * 1e-3; y = ey + bny * 1e-3;
  }
}
function segHitsHull(x1, y1, x2, y2, tx, ty, cs, sn, pad) {
  const ax = (x1 - tx) * cs + (y1 - ty) * sn, ay = -(x1 - tx) * sn + (y1 - ty) * cs;
  const bx = (x2 - tx) * cs + (y2 - ty) * sn, by = -(x2 - tx) * sn + (y2 - ty) * cs;
  if (!rayRect(ax, ay, bx - ax, by - ay, -HL - pad, -HW - pad, HL + pad, HW + pad)) return false;
  return RRt <= 1 && RRtmax >= 0;
}
// how good a laser shot along the path currently stored in lz* is (robust: shrunken hulls, now and one tick ahead)
function laserScore() {
  let sc = 0;
  for (let i = 0; i < ALIVE.length && i < 16; i++) {
    const e = ALIVE[i], b1 = i * HE1 + 1;
    let h0 = false, h1 = false;
    for (let s = 0; s + 1 < lzN; s++) {
      if (!h0 && segHitsHull(lzX[s], lzY[s], lzX[s + 1], lzY[s + 1], e.x, e.y, e.cs, e.sn, -3.5)) h0 = true;
      if (!h1 && segHitsHull(lzX[s], lzY[s], lzX[s + 1], lzY[s + 1], oX[b1], oY[b1], oC[b1], oS[b1], -3.5)) h1 = true;
      if (h0 && h1) break;
    }
    if (h0 && h1) sc += (e.shield ? 0.4 : 1);
  }
  return sc;
}

// ============================================================ motion planner
let sx = 0, sy = 0, sa = 0, scs = 1, ssn = 0, sSoft = 0, sHit = 0, sShield = 0, sInv = 0, sWall = 0, sAim = 0, s1x = 0, s1y = 0, sXu = 0, sMu = 0, qXu = 0, qMu = 0;
let qx = 0, qy = 0, qa = 0, qcs = 1, qsn = 0, qSoft = 0, qShield = 0, qInv = 0, qWall = 0, qAim = 0, q1x = 0, q1y = 0;
const vfl = new Uint8Array(MAXT), qvfl = new Uint8Array(MAXT);
const PMV = new Float32Array(HP + 2), PTR = new Float32Array(HP + 2);
const BMV = new Float32Array(HP + 2), BTR = new Float32Array(HP + 2);
const srcMV = new Float32Array(HP + 2), srcTR = new Float32Array(HP + 2);
const prevMV = new Float32Array(HP + 2), prevTR = new Float32Array(HP + 2);
let prevOk = false;
let bestSc = -1e18, bestHit = 0, bestSoft = 0;
let AIM_ON = false, AIM_T = 0, AIM_W = 0, AIM_K = 22, AIMM = 0;
let GXs = 0, GYs = 0;
// extra real threats: bullets I am about to fire
const XPX = new Float32Array(3 * HT1), XPY = new Float32Array(3 * HT1);
let nX = 0, xLo = 16;
let W_SHIELD_K = W_SHIELD, VS_SCALE = 1, FIRE_SCALE = 1, URG = 0;
const FM = [1, 1, -1, -1, 0.5, -0.5], FT = [0.5, -0.5, 0.5, -0.5, 0, 0];

function resetSim() {
  sx = W.mx; sy = W.my; sa = W.ma; scs = cos(sa); ssn = sin(sa);
  sSoft = 0; sHit = 0; sShield = W.shield ? 1 : 0; sInv = 0; sWall = 0; sAim = 0; s1x = sx; s1y = sy; sXu = 0; sMu = 0;
  for (let i = 0; i < NT; i++) vfl[i] = 0;
  for (let i = 0; i < nMs; i++) { msx[i] = MSX0[i]; msy[i] = MSY0[i]; msa[i] = MSA0[i]; }
}
function snap() {
  qx = sx; qy = sy; qa = sa; qcs = scs; qsn = ssn; qSoft = sSoft; qShield = sShield; qInv = sInv; qWall = sWall; qAim = sAim; q1x = s1x; q1y = s1y; qXu = sXu; qMu = sMu;
  for (let i = 0; i < NT; i++) qvfl[i] = vfl[i];
  for (let i = 0; i < nMs; i++) { qmsx[i] = msx[i]; qmsy[i] = msy[i]; qmsa[i] = msa[i]; }
}
function unsnap() {
  sx = qx; sy = qy; sa = qa; scs = qcs; ssn = qsn; sSoft = qSoft; sShield = qShield; sInv = qInv; sWall = qWall; sAim = qAim; s1x = q1x; s1y = q1y; sHit = 0; sXu = qXu; sMu = qMu;
  for (let i = 0; i < NT; i++) vfl[i] = qvfl[i];
  for (let i = 0; i < nMs; i++) { msx[i] = qmsx[i]; msy[i] = qmsy[i]; msa[i] = qmsa[i]; }
}

// mode 0: constant (cm, ct); 1: replay srcMV/srcTR; 2: drive forward to (GXs,GYs); 3: reverse to it; 4: turn to AIM_T while moving AIMM
function simRun(k0, k1, mode, cm, ct) {
  if (sHit) return false;
  let x = sx, y = sy, a = sa, cs = scs, sn = ssn;
  let soft = sSoft, shield = sShield, inv = sInv, wall = sWall, aimAcc = sAim, hit = 0, xUsed = sXu, mUsed = sMu;
  const turnStep = TURN * DT, aimOn = AIM_ON, aimT = AIM_T, aimK = AIM_K;
  for (let k = k0; k <= k1; k++) {
    let m = cm, t = ct;
    if (mode !== 0) {
      if (mode === 1) { m = srcMV[k - 1]; t = srcTR[k - 1]; }
      else if (mode === 4) { t = clamp(normAngle(aimT - a) / turnStep, -1, 1); m = AIMM; }
      else {
        const dx = GXs - x, dy = GYs - y, d2 = dx * dx + dy * dy;
        if (d2 < 30) { m = 0; t = 0; }
        else {
          const er = normAngle(atan2(dy, dx) - a + (mode === 3 ? PI : 0)), ae = abs(er);
          t = clamp(er / turnStep, -1, 1);
          m = ae < 0.45 ? 1 : ae < 1.15 ? 0.4 : 0;
          if (d2 < 100 && m > 0.6) m = 0.6;
          if (mode === 3) m = -m;
        }
      }
    }
    PMV[k - 1] = m; PTR[k - 1] = t;
    if (t !== 0) { a = normAngle(a + t * TURN * DT); cs = cos(a); sn = sin(a); }
    if (m !== 0) { const sp = m >= 0 ? SPD : RSPD; x += cs * m * sp * DT; y += sn * m * sp * DT; }
    {
      let gx = (x / CG) | 0, gy = (y / CG) | 0;
      if (gx < 0) gx = 0; else if (gx >= GW) gx = GW - 1;
      if (gy < 0) gy = 0; else if (gy >= GH) gy = GH - 1;
      if (CLR[gy * GW + gx] < BOUND_R) { tkx = x; tky = y; tkcs = cs; tksn = sn; if (tkPush()) { x = tkx; y = tky; wall++; } }
    }
    // ---- projectiles
    for (let q = stS[k], qe = stS[k + 1]; q < qe; q++) {
      const i = stL[q];
      const dx = TPX[i * HT1 + k] - x, dy = TPY[i * HT1 + k] - y;
      if (dx > 34 || dx < -34 || dy > 34 || dy < -34) continue;
      let ex = abs(dx * cs + dy * sn) - HL, ey = abs(dy * cs - dx * sn) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      const d2 = ex * ex + ey * ey, r = TRAD[i], kind = TKIND[i];
      if (kind === 0) {
        if (vfl[i]) continue;                       // already absorbed by my shield
        if (d2 <= r * r) {
          if (shield) { shield = 0; vfl[i] = 1; soft += W_SHIELD_K; continue; }
          hit = k; break;
        }
        const g = r + GRAZE;
        if (d2 < g * g) soft += W_GRAZE * (1 - (sqrt(d2) - r) / GRAZE);
      } else if (!vfl[i]) {
        const g = r + 1.5;
        if (d2 <= g * g) {
          vfl[i] = 1;
          if (kind === 1) { if (k < 30) soft += VS_SCALE * TWT[i] * (k <= 12 ? 1 : (30 - k) / 18); }
          else soft += TWT[i];
        }
      }
    }
    if (hit) break;
    // ---- my own bullets fired this tick (checked only when validating a shot)
    if (nX > 0 && k >= xLo) {
      for (let e = 0; e < nX; e++) {
        const dx = XPX[e * HT1 + k] - x, dy = XPY[e * HT1 + k] - y;
        if (dx > 34 || dx < -34 || dy > 34 || dy < -34) continue;
        let ex = abs(dx * cs + dy * sn) - HL, ey = abs(dy * cs - dx * sn) - HW;
        if (ex < 0) ex = 0; if (ey < 0) ey = 0;
        if (ex * ex + ey * ey <= (BR + 1.5) * (BR + 1.5)) {
          if (xUsed & (1 << e)) continue;
          if (shield) { shield = 0; xUsed |= 1 << e; soft += W_SHIELD_K; continue; }
          hit = k; break;
        }
      }
      if (hit) break;
    }
    // ---- mines
    for (let i = 0; i < nMn; i++) {
      const dx = MNX[i] - x, dy = MNY[i] - y;
      if (dx > 84 || dx < -84 || dy > 84 || dy < -84) continue;
      let ex = abs(dx * cs + dy * sn) - HL, ey = abs(dy * cs - dx * sn) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      const d2 = ex * ex + ey * ey;
      if (d2 <= MNH2[i]) {
        if (k >= MNARM[i]) {
          if (mUsed & (1 << i)) continue;
          if (shield) { shield = 0; mUsed |= 1 << i; soft += W_SHIELD_K; continue; }
          hit = k; break;
        }
        soft += 30;
      } else if (d2 <= 3600) soft += 5;
    }
    if (hit) break;
    // ---- homing missiles (pursuit model)
    for (let i = 0; i < nMs; i++) {
      if (k > MSLIFE[i]) continue;
      const df = normAngle(atan2(y - msy[i], x - msx[i]) - msa[i]), st = HM_TURN * DT;
      const na = msa[i] + (df > st ? st : df < -st ? -st : df);
      msa[i] = na;
      let nx = msx[i] + cos(na) * HM_SPD * DT, ny = msy[i] + sin(na) * HM_SPD * DT;
      // slide along walls like the real thing
      const b = blockOf(nx, ny);
      for (let q = bkPS[b], qe = bkPS[b + 1]; q < qe; q++) {
        const w = bkPL[q];
        const cx = nx < WX1[w] ? WX1[w] : nx > WX2[w] ? WX2[w] : nx, cy = ny < WY1[w] ? WY1[w] : ny > WY2[w] ? WY2[w] : ny;
        const ddx = nx - cx, ddy = ny - cy, dd = ddx * ddx + ddy * ddy;
        if (dd >= HM_R * HM_R || dd < 1e-12) continue;
        const d = sqrt(dd); nx += ddx / d * (HM_R - d); ny += ddy / d * (HM_R - d);
      }
      msx[i] = nx; msy[i] = ny;
      const dx = nx - x, dy = ny - y;
      if (dx > 34 || dx < -34 || dy > 34 || dy < -34) continue;
      let ex = abs(dx * cs + dy * sn) - HL, ey = abs(dy * cs - dx * sn) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      if (ex * ex + ey * ey <= (HM_R + 1) * (HM_R + 1)) {
        if (shield) { shield = 0; soft += W_SHIELD_K; msx[i] = 1e7; msy[i] = 1e7; continue; }
        hit = k; break;
      }
    }
    if (hit) break;
    // ---- things not to drive into
    for (let i = 0; i < nAv; i++) {
      const dx = AVX[i] - x, dy = AVY[i] - y;
      if (dx > 40 || dx < -40 || dy > 40 || dy < -40) continue;
      let ex = abs(dx * cs + dy * sn) - HL, ey = abs(dy * cs - dx * sn) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      if (ex * ex + ey * ey <= (PICK_R + 3) * (PICK_R + 3)) soft += 500;
    }
    for (let i = 0; i < nOt; i++) {
      const dx = OTX[i] - x, dy = OTY[i] - y;
      if (dx * dx + dy * dy < 2116) soft += 7;
    }
    if (aimOn && k <= aimK) aimAcc += abs(normAngle(aimT - a)) * (1 - k / (aimK + 6));
    if (k === 16) { s1x = x; s1y = y; }
  }
  sx = x; sy = y; sa = a; scs = cs; ssn = sn; sSoft = soft; sShield = shield; sInv = inv; sWall = wall; sAim = aimAcc; sHit = hit; sXu = xUsed; sMu = mUsed;
  return hit === 0;
}

function planScore() {
  if (sHit) return -1e9 + sHit * 1e5 - sSoft;
  let c = sSoft + sWall * W_WALL;
  // parked at the end pose: would a real bullet arrive soon after?
  let extHit = 0;
  for (let k = HP + 1; k <= HT && !extHit; k++) {
    for (let q = stS[k], qe = stS[k + 1]; q < qe; q++) {
      const i = stL[q]; if (TKIND[i] !== 0 || vfl[i]) continue;
      const dx = TPX[i * HT1 + k] - sx, dy = TPY[i * HT1 + k] - sy;
      if (dx > 34 || dx < -34 || dy > 34 || dy < -34) continue;
      let ex = abs(dx * scs + dy * ssn) - HL, ey = abs(dy * scs - dx * ssn) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      const r = TRAD[i] + 1;
      if (ex * ex + ey * ey <= r * r) { extHit = k; break; }
    }
  }
  if (extHit) c += W_EXT * (1 - (extHit - HP) / (EXT + 2)) * (sShield ? 0.5 : 1);
  if (GOAL_T !== 0) c += W_NAV * navTermV(navSample(sx, sy));
  if (nDng > 0) c += W_DNG * DNG_SCALE * (dangerAt(sx, sy) + 0.5 * dangerAt(s1x, s1y));
  if (AIM_ON) c += sAim * AIM_W;
  return -c;
}
function consider(bonus) {
  const sc = planScore() + bonus;
  STATS.plans++;
  if (sc > bestSc) {
    bestSc = sc; bestHit = sHit; bestSoft = sSoft;
    for (let k = 0; k < HP; k++) { BMV[k] = PMV[k]; BTR[k] = PTR[k]; }
    if (sHit) for (let k = sHit; k < HP; k++) { BMV[k] = 0; BTR[k] = 0; }
    return true;
  }
  return false;
}

function planMotion(tStart, budgetMs) {
  bestSc = -1e18; bestHit = 0; nX = 0;
  // --- stage A: cheap, always
  if (prevOk) {
    for (let k = 0; k < HP - 1; k++) { srcMV[k] = prevMV[k + 1]; srcTR[k] = prevTR[k + 1]; }
    srcMV[HP - 1] = 0; srcTR[HP - 1] = 0;
    resetSim(); simRun(1, HP, 1, 0, 0); consider(W_KEEP);
  }
  if (SK_ON) {
    GXs = SKX; GYs = SKY;
    resetSim(); simRun(1, HP, 2, 0, 0); consider(2);
    resetSim(); simRun(1, HP, 3, 0, 0); consider(0);
  }
  if (AIM_ON) {
    AIMM = 0; resetSim(); simRun(1, HP, 4, 0, 0); consider(1);
    AIMM = 1; resetSim(); simRun(1, HP, 4, 0, 0); consider(0);
    AIMM = -1; resetSim(); simRun(1, HP, 4, 0, 0); consider(0);
    if (SK_ON) {
      // turn onto the firing angle first, then go on to the seek point
      AIMM = 0; resetSim();
      if (simRun(1, mmin(HP, AIM_K), 4, 0, 0)) { simRun(mmin(HP, AIM_K) + 1, HP, 2, 0, 0); }
      consider(0);
    }
  }
  for (let c = 0; c < 9; c++) { resetSim(); simRun(1, HP, 0, CM[c], CT[c]); consider(0); }
  if (K.FINE) for (let c = 0; c < 6; c++) { resetSim(); simRun(1, HP, 0, FM[c], FT[c]); consider(0); }
  // --- stage B: two-segment plans, when bullets are near or nothing safe has been found yet
  const needB = bestHit > 0 || soonReal > 0 || nMs > 0 || bestSoft > 250;
  if (needB && clock() - tStart < budgetMs * 0.55) {
    STATS.stageB++;
    outer:
    for (let c1 = 0; c1 < 9; c1++) {
      resetSim();
      let kPrev = 1;
      for (let si = 0; si < SWITCH.length; si++) {
        const n1 = SWITCH[si];
        if (!simRun(kPrev, n1, 0, CM[c1], CT[c1])) break;
        kPrev = n1 + 1;
        snap();
        for (let c2 = 0; c2 < 9; c2++) {
          if (c2 === c1) continue;
          unsnap(); simRun(n1 + 1, HP, 0, CM[c2], CT[c2]); consider(0);
        }
        unsnap();
        if (clock() - tStart > budgetMs * 0.8) break outer;
      }
    }
  }
  // --- stage C: still doomed -> randomised three-segment search
  if (bestHit > 0 && clock() - tStart < budgetMs * 0.8) {
    STATS.stageC++;
    for (let it = 0; it < 220; it++) {
      const n1 = 1 + floor(rnd() * 14), n2 = n1 + 2 + floor(rnd() * 20);
      const c1 = floor(rnd() * 9), c2 = floor(rnd() * 9), c3 = floor(rnd() * 9);
      const f1 = rnd() < 0.3 ? 0.5 : 1, f2 = rnd() < 0.3 ? 0.5 : 1;
      resetSim();
      if (simRun(1, n1, 0, CM[c1], CT[c1] * f1) && simRun(n1 + 1, mmin(HP, n2), 0, CM[c2] * f2, CT[c2]) && n2 < HP) simRun(n2 + 1, HP, 0, CM[c3], CT[c3]);
      consider(0);
      if (bestHit === 0 && it > 40) break;
      if ((it & 15) === 15 && clock() - tStart > budgetMs) break;
    }
  }
}

// ============================================================ stalemate breaking
// a spot with a clear line of fire to the enemy, cheap to reach and off his barrel line
function findPeek(e) {
  const ex = e.x, ey = e.y, R = 300;
  const ix0 = clamp(floor((ex - R) / NG), 0, NGW - 1), ix1 = clamp(floor((ex + R) / NG), 0, NGW - 1);
  const iy0 = clamp(floor((ey - R) / NG), 0, NGH - 1), iy1 = clamp(floor((ey + R) / NG), 0, NGH - 1);
  let best = -1, bs = 1e18;
  for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) {
    const n = iy * NGW + ix; if (!NAVOK[n] || NAVCL[n] < 24) continue;
    const px = (ix + 0.5) * NG, py = (iy + 0.5) * NG, dx = px - ex, dy = py - ey, d = hypot(dx, dy);
    if (d < 125 || d > R) continue;
    if (!VIS[blockOf(px, py) * NB + e.block]) continue;
    let sc = pathPx(W.mx, W.my, px, py) + 0.35 * abs(d - 195);
    const c = (dx * e.cs + dy * e.sn) / d; if (c > 0) sc += 70 * c;
    if (sc >= bs) continue;
    let bad = false;
    for (let i = 0; i < nMn; i++) { const mx = px - MNX[i], my = py - MNY[i]; if (mx * mx + my * my < 70 * 70) { bad = true; break; } }
    if (bad || !segClear(px, py, ex, ey, BR)) continue;
    bs = sc; best = n;
  }
  if (best < 0) return false;
  peekX = (best % NGW + 0.5) * NG; peekY = (floor(best / NGW) + 0.5) * NG;
  return true;
}
// long bank shots: a bullet fired from (x,y) along ang that reaches the enemy's present hull within maxK ticks
let lobA = 0, lobK = 0, lobOk = false, lobScan = 0, lobLastA = 9, lobLastT = -9;
function lobHit(x, y, ang, e, maxK) {
  pjSpawn(x, y, cos(ang), sin(ang), BSPD, BR);
  const ex = e.x, ey = e.y, cs = e.cs, sn = e.sn, r2 = BR * BR;
  for (let k = 1; k <= maxK; k++) {
    pjStep(BR);
    const dx = pjx - ex, dy = pjy - ey;
    if (dx > 30 || dx < -30 || dy > 30 || dy < -30) {
      if (k > 18) { const mx = pjx - x, my = pjy - y; if (mx * mx + my * my < 1600) return 0; }   // comes back through where I stand
      continue;
    }
    let ax = abs(dx * cs + dy * sn) - HL, ay = abs(dy * cs - dx * sn) - HW;
    if (ax < 0) ax = 0; if (ay < 0) ay = 0;
    if (ax * ax + ay * ay <= r2) return k;
  }
  return 0;
}
function lobSearch(e) {
  const maxK = K.LOBK | 0, N = 240, per = 30;
  if (lobOk) { lobK = lobHit(W.mx, W.my, lobA, e, maxK); if (!lobK) lobOk = false; }
  const fresh = W.time - lobLastT < 2.2;
  for (let i = 0; i < per; i++) {
    const idx = (lobScan + i) % N, ang = idx * TAU / N - PI;
    if (fresh && abs(normAngle(ang - lobLastA)) < 0.14) continue;       // the next one comes from another side
    const k = lobHit(W.mx, W.my, ang, e, maxK);
    if (!k) continue;
    // cost: flight time plus the time it takes to turn onto it
    const cost = k + abs(normAngle(ang - W.ma)) / (TURN * DT);
    if (!lobOk || cost < lobK + abs(normAngle(lobA - W.ma)) / (TURN * DT) - 4) {
      let a2 = ang;
      const st = TAU / N / 3;
      const up = lobHit(W.mx, W.my, ang + st, e, maxK), dn = lobHit(W.mx, W.my, ang - st, e, maxK);
      if (up && !dn) a2 = ang + st * 0.5; else if (dn && !up) a2 = ang - st * 0.5;
      lobA = normAngle(a2); lobK = k; lobOk = true;
    }
  }
  lobScan = (lobScan + per) % N;
}
function lobWanted() {
  const e = TARGET;
  if (!K.LOB || !e || W.weapon === 'triple' || W.weapon === 'laser' || W.phase !== 'fight') return false;
  if (e.los && e.dist < 330) return false;                             // ordinary gunnery does this better
  const a = W.ammoNext;
  if (W.weapon === 'rapid' || a >= AMMO_MAX) return true;
  if (e.still > 45 && a >= 3) return true;
  return PRESS > 0.25 && a >= AMMO_MAX - 2;
}
function lobFire(act) {
  const e = TARGET;
  if (!lobOk || !W.canFire || !e || bestHit > 0) return false;
  const t = normAngle(lobA - W.ma) / (TURN * DT);
  if (t < -1 || t > 1) return false;
  poseAfter(BMV[0], t);
  if (!lobHit(p1x, p1y, p1a, e, K.LOBK | 0)) return false;
  if (!shotIsSafe(t, false)) return false;
  act.fire = true; act.turn = t; BTR[0] = t; STATS.fires++;
  lobLastA = lobA; lobLastT = W.time; lobOk = false;
  return true;
}

// ============================================================ strategy
function itemValueFor(type) {
  let v = ITEM_VALUE[type] || 0;
  if (type === 'shield') return W.shield ? 0 : v + (K.LZDENY && (anyEnemyHas('laser') || laserItem) ? 50 : 0);
  if (W.weapon && K.SWAP) {
    const timed = W.weapon === 'rapid' || W.weapon === 'triple';
    if ((WEAPON_RANK[type] || 0) <= (WEAPON_RANK[W.weapon] || 0) && !(timed && W.weaponT < 1.5)) return 0;
    const cur = (ITEM_VALUE[W.weapon] || 0) * (timed ? clamp(W.weaponT / 7, 0, 1) : 1);
    v -= 0.75 * cur;
    return v > 0 ? v : 0;
  }
  if (W.weapon) {
    const mine = WEAPON_RANK[W.weapon] || 0, rk = WEAPON_RANK[type] || 0;
    const timed = W.weapon === 'rapid' || W.weapon === 'triple';
    if (timed && W.weaponT < 1.5) return v;
    if (rk <= mine) return 0;
    v *= 0.5;
  }
  return v;
}

function strategy() {
  // ---- pick the enemy to work on
  laserItem = null;
  for (let i = 0; i < ITEMS.length; i++) if (ITEMS[i].type === 'laser') laserItem = ITEMS[i];
  let best = null, bs = -1e18;
  for (let i = 0; i < ALIVE.length; i++) {
    const e = ALIVE[i];
    e.pathD = pathPx(W.mx, W.my, e.x, e.y);
    let sc = -e.pathD;
    if (e.shield) sc -= 150;
    if (e.inv) sc -= 60;
    if (e.ammo <= 0) sc += 70; else if (e.ammo <= 1) sc += 25;
    sc += e.pred * 90;
    if (e.still > 40) sc += 60;
    if (e === TARGET) sc += 80;
    if (msActive && e === msTarget) sc += 70;
    if (K.LZDENY) {
      if (e.weapon === 'laser') sc += 110;
      else if (laserItem) { const dl = pathPx(e.x, e.y, laserItem.x, laserItem.y); if (dl < 340) sc += 130 - dl * 0.3; }
    }
    if (sc > bs) { bs = sc; best = e; }
  }
  TARGET = best;
  if (best) best.los = segClear(W.mx, W.my, best.x, best.y, BR);
  const nA = ALIVE.length;
  // ---- items
  let bItem = null, bis = 0;
  for (let i = 0; i < ITEMS.length; i++) {
    const it = ITEMS[i];
    let v = itemValueFor(it.type); if (v <= 0) continue;
    const dm = pathPx(W.mx, W.my, it.x, it.y), tm = dm / (SPD * 0.8);
    if (tm > num(it.timeLeft, 16) - 0.4) continue;
    let de = 1e9;
    for (let j = 0; j < nA; j++) { const d = pathPx(ALIVE[j].x, ALIVE[j].y, it.x, it.y); if (d < de) de = d; }
    const lz = K.LZDENY && it.type === 'laser';
    if (de < dm * 0.7 - 40) v *= lz ? 0.5 : 0.3; else if (de < dm) v *= lz ? 1 : 0.8;
    else if (K.DENY && de < dm + 320 && (it.type === 'laser' || it.type === 'homing' || it.type === 'rapid')) v += lz ? 45 : 30;
    let sc = v - dm * 0.15;
    if (goalItem && goalItem.id === it.id) sc += 18;
    if (sc > bis) { bis = sc; bItem = it; }
  }
  goalItem = (bItem && bis > 22) ? bItem : null;

  // ---- stand-off distances and how much risk to take
  let near = 175, far = 255;
  TARGET_DNG = 0.4; DNG_SCALE = 1; VS_SCALE = 1; W_SHIELD_K = W_SHIELD; FIRE_SCALE = 1;
  SHIELD_HITW = W.ammoNext >= 5 ? (K.TAP ? 0.62 : 0.5) : W.ammoNext >= 3 && K.TAP ? 0.48 : 0.38;
  if (nA >= 4) { near = 215; far = 320; DNG_SCALE = 1.25; }
  else if (nA >= 2) { near = 195; far = 285; DNG_SCALE = 1.1; }
  // only the last tank standing scores: once the clock runs down a draw is worth as little as a loss
  URG = 0;
  if (K.URG && nA > 0) {
    const left = TIME_LIMIT - W.time, t1 = 10 * nA + K.URGT, t0 = 4 * nA + 5;
    URG = clamp((t1 - left) / (t1 - t0), 0, 1);
  }
  const e = TARGET;
  if (e) {
    const empty = e.weapon !== 'rapid' && e.ammo <= 0 && e.timer > 0.5;
    if (e.weapon === 'laser') { near += 60; far += 90; TARGET_DNG = 1.4; }
    else if (e.weapon === 'rapid' || e.weapon === 'triple') { near += 45; far += 70; TARGET_DNG = e.weapon === 'rapid' ? 1.2 : 0.9; }
    else if (empty && nA <= 2) { near = 70; far = 125; TARGET_DNG = 0.15; }
    else if (e.ammo <= 1 && nA <= 2) { near -= 25; far -= 30; }
    if (W.shield && nA <= 2) { near -= 35; far -= 45; }
    if (K.SHPUSH && W.shield && !e.shield && e.weapon !== 'laser' && W.ammoNext >= 2) {
      // a shield buys one mistake: lean on it to force the exchange
      near -= 25; far -= 35; VS_SCALE *= 0.6; TARGET_DNG *= 0.7;
      if (nA <= 1) W_SHIELD_K = 3200;
      if (K.SHNEAR && nA <= 1 && e.weapon !== 'rapid' && e.weapon !== 'triple' && W.ammoNext >= 3) { near = mmin(near, 95); far = mmin(far, 150); }
    }
    if (K.ADV && nA <= 2 && e.weapon !== 'laser') {
      // attack while I can out-shoot him, give ground while he can out-shoot me
      const mine = W.weapon === 'rapid' ? AMMO_MAX : W.ammoNext, his = e.weapon === 'rapid' ? AMMO_MAX : e.ammo;
      const adv = clamp((mine - his) / (AMMO_MAX * 0.5), -1, 1);
      if (adv > 0.2 && mine >= 3) { const f = (adv - 0.2) * K.ADV; near -= 75 * f; far -= 95 * f; TARGET_DNG *= 1 - 0.5 * f; VS_SCALE *= 1 - 0.3 * f; }
      else if (adv < -0.2) { const f = (-adv - 0.2) * K.ADV; near += 45 * f; far += 60 * f; DNG_SCALE *= 1 + 0.35 * f; }
    }
    if (W.weapon === 'rapid' || W.weapon === 'triple') { near -= 30; far -= 40; TARGET_DNG *= 0.6; }
    if (W.weapon === 'rapid' && K.SHPUSH && e.weapon !== 'laser') { near -= 20; far -= 30; }
    if (W.ammoNext <= 0 && W.weapon !== 'rapid') { near += 70; far += 90; TARGET_DNG = 1; if (K.LOWAM && !empty) DNG_SCALE *= 1.5; }
    else if (K.LOWAM && W.ammoNext <= 1 && W.weapon !== 'rapid' && e.ammo >= 2) { near += 35; far += 45; DNG_SCALE *= 1.2; }
    // nothing to shoot at for a while: close in a little
    const idle = W.time - lastShotTime;
    if (idle > 5 && nA <= 2) { const cut = mmin(90, (idle - 5) * 12); far -= cut; near -= cut * 0.6; }
    // how long has this been a stand-off?
    if (e.los) { if (losSince === 0) losSince = W.time; losSeen = W.time; } else losSince = 0;
    const noLos = W.time - losSeen;
    PRESS = URG;
    if (nA <= 2 && W.ammoNext >= 4) PRESS = mmax(PRESS, clamp((noLos - 4) / 9, 0, 0.6));
    const hot = K.HOTPEEK && ((W.weapon === 'laser' && !laserAimOk) || W.weapon === 'rapid' || (W.weapon === 'triple' && W.ammoNext >= 2));
    if ((K.PEEK || hot) && !goalItem && nMs === 0 && (hot || (e.weapon !== 'laser' && (nA <= 2 || URG > 0.3)))) {
      if (!peekOn && (hot ? noLos > 0.6 : (noLos > 3.2 && W.ammoNext >= mmin(AMMO_MAX, 5)))) { peekOn = true; peekTick = -99; }
      else if (peekOn && ((e.los && W.time - losSince > 0.9) || (!hot && W.ammoNext < 3))) peekOn = false;
    } else peekOn = false;
    if (URG > 0 && W.ammoNext >= 2) {
      const f = 1 - 0.45 * URG;
      near *= f; far *= f; DNG_SCALE *= 1 - 0.6 * URG; VS_SCALE *= 1 - 0.5 * URG; FIRE_SCALE = 1 - 0.55 * URG;
    }
    if (K.COMBO && msActive && msEta > 0.5) { DNG_SCALE *= 1.25; near += 20; far += 30; }
    if (near < 60) near = 60; if (far < near + 45) far = near + 45;
  }
  if (K.LZDENY && goalItem && goalItem.type === 'laser') DNG_SCALE *= 0.7;      // worth some risk
  D_NEAR = near; D_FAR = far;
  buildLaserField();
  buildDanger();

  // ---- goal and cost-to-go field
  let gt = 0, gx = W.mx, gy = W.my;
  if (goalItem) { gt = 1; gx = goalItem.x; gy = goalItem.y; }
  else if (e) {
    gt = 2; gx = e.x; gy = e.y;
    if (peekOn) {
      if (W.tick - peekTick >= 20) { if (findPeek(e)) peekTick = W.tick; else peekOn = false; }
      if (peekOn) { gt = 1; gx = peekX; gy = peekY; }
    }
  }
  GOAL_T = gt; GOAL_X = gx; GOAL_Y = gy;
  if (gt !== 0) {
    const moved = hypot(gx - navGX, gy - navGY);
    if (gt !== navType || moved > 30 || W.tick - navTick >= 10 || (moved > 6 && W.tick - navTick >= 4)) {
      navCompute(gx, gy, true);
      navGX = gx; navGY = gy; navTick = W.tick; navType = gt;
    }
  } else navType = 0;

  // ---- local seek point: the best reachable node around me
  SK_ON = false;
  const cx = clamp(floor(W.mx / NG), 0, NGW - 1), cy = clamp(floor(W.my / NG), 0, NGH - 1), R = 6;
  let c0 = -1, c1 = -1, c2 = -1, u0 = -1e18, u1 = -1e18, u2 = -1e18;
  for (let iy = cy - R; iy <= cy + R; iy++) {
    if (iy < 0 || iy >= NGH) continue;
    for (let ix = cx - R; ix <= cx + R; ix++) {
      if (ix < 0 || ix >= NGW) continue;
      const n = iy * NGW + ix; if (!NAVOK[n]) continue;
      const px = (ix + 0.5) * NG, py = (iy + 0.5) * NG;
      let u = -0.2 * hypot(px - W.mx, py - W.my) - W_DNG * DNG_SCALE * dangerAt(px, py) - NAVPEN[n] * 14;
      if (gt !== 0) u -= W_NAV * navTermV(NAVV[n]);
      let bad = false;
      for (let i = 0; i < nMn; i++) { const dx = px - MNX[i], dy = py - MNY[i]; if (dx * dx + dy * dy < 62 * 62) { bad = true; break; } }
      if (bad) continue;
      if (u > u0) { u2 = u1; c2 = c1; u1 = u0; c1 = c0; u0 = u; c0 = n; }
      else if (u > u1) { u2 = u1; c2 = c1; u1 = u; c1 = n; }
      else if (u > u2) { u2 = u; c2 = n; }
    }
  }
  const cand = [c0, c1, c2];
  for (let i = 0; i < 3 && !SK_ON; i++) {
    const n = cand[i]; if (n < 0) continue;
    const px = (n % NGW + 0.5) * NG, py = (floor(n / NGW) + 0.5) * NG;
    if (segClear(W.mx, W.my, px, py, 13) || segClear(W.mx, W.my, px, py, 6)) { SKX = px; SKY = py; SK_ON = true; }
  }
  if (!SK_ON && gt !== 0) {
    // walk down the cost field from where I stand
    let n = nearestWalkable(W.mx, W.my), lastGood = -1;
    for (let step = 0; step < 7 && n >= 0; step++) {
      const ix = n % NGW, iy = (n - ix) / NGW;
      let bn = -1, bv = NAVV[n];
      for (let j = 0; j < 8; j++) {
        const nx = ix + NDX[j], ny = iy + NDY[j];
        if (nx < 0 || ny < 0 || nx >= NGW || ny >= NGH) continue;
        const m = ny * NGW + nx; if (!NAVOK[m]) continue;
        if (NAVV[m] < bv) { bv = NAVV[m]; bn = m; }
      }
      if (bn < 0) break;
      n = bn;
      if (segClear(W.mx, W.my, (n % NGW + 0.5) * NG, (floor(n / NGW) + 0.5) * NG, 6)) lastGood = n; else break;
    }
    if (lastGood >= 0) { SKX = (lastGood % NGW + 0.5) * NG; SKY = (floor(lastGood / NGW) + 0.5) * NG; SK_ON = true; }
  }
}

// ============================================================ aiming
const plX = new Float64Array(10), plY = new Float64Array(10), plL = new Float64Array(10);
let plN = 0;
function castPoly(x, y, ang, maxLen, maxSeg) {
  let dx = cos(ang), dy = sin(ang), L = 0;
  plX[0] = x; plY[0] = y; plL[0] = 0; plN = 1;
  for (let seg = 0; seg < maxSeg; seg++) {
    let found = false, bt = 0, bnx = 0, bny = 0;
    for (let w = 0; w < NW; w++) {
      if (rayRect(x, y, dx, dy, WX1[w] - BR, WY1[w] - BR, WX2[w] + BR, WY2[w] + BR) && RRt >= 0 && (!found || RRt < bt)) { found = true; bt = RRt; bnx = RRnx; bny = RRny; }
    }
    if (!found || L + bt >= maxLen) {
      const rem = maxLen - L;
      plX[plN] = x + dx * rem; plY[plN] = y + dy * rem; plL[plN] = maxLen; plN++;
      return;
    }
    x += dx * bt; y += dy * bt; L += bt;
    plX[plN] = x; plY[plN] = y; plL[plN] = L; plN++;
    if (bnx !== 0) dx = -dx; else dy = -dy;
    x += bnx * 1e-3; y += bny * 1e-3;
  }
}
// smallest distance between the polyline (bullet) and a moving track, the track being sampled at the bullet's arrival time
function polyMiss(base, X, Y, tau) {
  let best = 1e18;
  for (let s = 0; s + 1 < plN; s++) {
    const ax = plX[s], ay = plY[s], bx = plX[s + 1], by = plY[s + 1];
    const ux = bx - ax, uy = by - ay, len2 = ux * ux + uy * uy;
    if (len2 < 1e-9) continue;
    let kk = tau - 1 + (plL[s] - MUZ) / (BSPD * DT);
    for (let it = 0; it < 2; it++) {
      let ki = kk < 0 ? 0 : kk > HE ? HE : (kk | 0);
      const tx = X[base + ki], ty = Y[base + ki];
      let u = ((tx - ax) * ux + (ty - ay) * uy) / len2;
      if (u < 0) u = 0; else if (u > 1) u = 1;
      const px = ax + ux * u, py = ay + uy * u, d = hypot(tx - px, ty - py);
      kk = tau - 1 + (plL[s] + sqrt(len2) * u - MUZ) / (BSPD * DT);
      if (it === 1 || kk > HE + 6) { if (kk <= HE + 6 && d < best) best = d; }
    }
  }
  return best;
}

const CAND_MAX = 40;
const candA = new Float64Array(CAND_MAX);
let nCand = 0, fanPhase = 0, lastAim = 0, lastAimOk = false, aimVal = 0, aimTau = 0;
function addCand(a) { if (nCand < CAND_MAX) candA[nCand++] = a; }

function directAngle(base, X, Y, speed, muz) {
  let ang = atan2(Y[base] - W.my, X[base] - W.mx), kk = 1;
  for (let it = 0; it < 4; it++) {
    const tau = mmax(W.fireIn, ceil(abs(normAngle(ang - W.ma)) / (TURN * DT) - 1e-6), 1);
    const i = base + (kk > HE ? HE : kk), dx = X[i] - W.mx, dy = Y[i] - W.my;
    ang = atan2(dy, dx);
    kk = tau - 1 + mmax(1, ceil((hypot(dx, dy) - muz) / (speed * DT)));
  }
  return ang;
}

function aimSearch() {
  aimVal = 0; nCand = 0;
  const e = TARGET;
  if (!e || !trOn) { lastAimOk = false; return; }
  // direct solutions on a few maneuvers
  addCand(directAngle(0, trX, trY, BSPD, MUZ));
  addCand(directAngle(HE1, trX, trY, BSPD, MUZ));
  addCand(directAngle(2 * HE1, trX, trY, BSPD, MUZ));
  addCand(directAngle(3 * HE1, trX, trY, BSPD, MUZ));
  if (lastAimOk) addCand(lastAim);
  // fan of rays (half of it per tick) looking for bank shots
  const NF = 72, half = NF / 2;
  fanPhase ^= 1;
  let s0 = -1, s1 = -1, m0 = 1e9, m1 = 1e9;
  for (let i = 0; i < half; i++) {
    const ang = (2 * i + fanPhase) * TAU / NF - PI;
    const tau = mmax(W.fireIn, ceil(abs(normAngle(ang - W.ma)) / (TURN * DT)), 1);
    if (tau > 46) continue;
    castPoly(W.mx, W.my, ang, 620, 4);
    if (plN <= 2) continue;                       // no bounce: covered by the direct solutions
    const ms = mmin(polyMiss(0, trX, trY, tau), polyMiss(HE1, trX, trY, tau));
    if (ms < m0) { m1 = m0; s1 = s0; m0 = ms; s0 = i; } else if (ms < m1) { m1 = ms; s1 = i; }
  }
  for (let q = 0; q < 2; q++) {
    const si = q === 0 ? s0 : s1, sm = q === 0 ? m0 : m1;
    if (si < 0 || sm > 70) continue;
    let ang = (2 * si + fanPhase) * TAU / NF - PI, bm = sm, step = TAU / NF * 0.5;
    for (let it = 0; it < 6; it++) {
      for (let sg = -1; sg <= 1; sg += 2) {
        const a2 = ang + sg * step, tau = mmax(W.fireIn, ceil(abs(normAngle(a2 - W.ma)) / (TURN * DT)), 1);
        castPoly(W.mx, W.my, a2, 620, 4);
        const ms = mmin(polyMiss(0, trX, trY, tau), polyMiss(HE1, trX, trY, tau));
        if (ms < bm) { bm = ms; ang = a2; }
      }
      step *= 0.5;
    }
    if (bm < 26) addCand(normAngle(ang));
  }
  // exact evaluation of every candidate
  let bestV = 0, bestA = 0, bestTau = 0, bestRaw = 0;
  for (let i = 0; i < nCand; i++) {
    const ang = candA[i], tau = mmax(W.fireIn, ceil(abs(normAngle(ang - W.ma)) / (TURN * DT) - 1e-6), 1);
    if (tau > 46) continue;
    shotBegin(); shotTrace(W.mx, W.my, cos(ang), sin(ang), tau);
    if (W.weapon === 'triple') { shotTrace(W.mx, W.my, cos(ang + TRI_SPREAD), sin(ang + TRI_SPREAD), tau); shotTrace(W.mx, W.my, cos(ang - TRI_SPREAD), sin(ang - TRI_SPREAD), tau); }
    const raw = shotValue(), v = raw * Math.pow(0.985, tau);
    if (v > bestV) { bestV = v; bestA = ang; bestTau = tau; bestRaw = raw; }
  }
  if (bestV > 0.03) { lastAim = bestA; lastAimOk = true; aimVal = bestRaw; aimTau = bestTau; }
  else lastAimOk = false;
}

// ============================================================ deciding what to do with the trigger
let fireTurn = 0;
const candT = new Float64Array(24);
function fireThreshold(dying) {
  if (dying) return 0.02;
  if (W.weapon === 'rapid') return 0.06;
  const a = W.ammoNext;
  let th;
  if (K.RESERVE === 2) {
    // spend freely while the magazine is full (regeneration is wasted then); an empty magazine invites a rush,
    // so the last rounds only go on shots that should kill
    if (a >= AMMO_MAX) th = 0.09;
    else th = 0.11 + K.RSVA * Math.pow(1 - a / AMMO_MAX, K.RSVP);
    const e = TARGET;
    if (e) {
      const heEmpty = e.weapon !== 'rapid' && e.ammo <= 0 && e.timer > 0.4;
      if (heEmpty) th *= 0.8;
      else if (a <= 2) th += K.RSVL;
    }
  } else if (K.RESERVE) {
    if (a >= AMMO_MAX) th = 0.09;
    else th = 0.10 + 0.50 * Math.pow((AMMO_MAX - a) / mmax(1, AMMO_MAX - 1), 1.25);
  } else th = a >= AMMO_MAX ? 0.10 : a === AMMO_MAX - 1 ? 0.17 : a === AMMO_MAX - 2 ? 0.25 : a === 2 ? 0.38 : 0.55;
  if (W.weapon === 'triple') th *= 0.75;
  if (a <= 1 && (nMs > 0 || anyEnemyHas('homing'))) th = 0.8;
  if (W.enemiesAlive >= 4) th += 0.03;
  th *= FIRE_SCALE;
  if (K.CQ && TARGET && TARGET.los && TARGET.dist < 170 && a >= (K.RESERVE === 2 ? 3 : 2)) th *= 0.72;
  if (K.COMBO && msActive && msTarget === TARGET && msEta < 1.6 && a >= 2) th *= 0.55;   // he is busy with my missile
  return th;
}
function anyEnemyHas(type) { for (let i = 0; i < ALIVE.length; i++) if (ALIVE[i].weapon === type) return true; return false; }

// pose after this tick's (move, turn), exactly as the engine will compute it (ignoring other tanks)
let p1x = 0, p1y = 0, p1a = 0, p1c = 1, p1s = 0;
function poseAfter(m, t) { tkSet(W.mx, W.my, W.ma); tkStep(m, t); p1x = tkx; p1y = tky; p1a = tka; p1c = tkcs; p1s = tksn; }

function traceOwn(idx, x, y, dx, dy) {
  pjSpawn(x, y, dx, dy, BSPD, BR);
  const base = idx * HT1;
  for (let k = 1; k <= HT; k++) { pjStep(BR); XPX[base + k] = pjx; XPY[base + k] = pjy; }
}
// would firing along p1a from (p1x,p1y) with this first turn get me killed by my own bullet(s)?
function shotIsSafe(turn, triple) {
  traceOwn(0, p1x, p1y, p1c, p1s); nX = 1;
  if (triple) {
    traceOwn(1, p1x, p1y, cos(p1a + TRI_SPREAD), sin(p1a + TRI_SPREAD));
    traceOwn(2, p1x, p1y, cos(p1a - TRI_SPREAD), sin(p1a - TRI_SPREAD)); nX = 3;
  }
  xLo = floor(BGRACE / DT + 1e-6);
  for (let k = 0; k < HP; k++) { srcMV[k] = BMV[k]; srcTR[k] = BTR[k]; }
  srcTR[0] = turn;
  resetSim();
  let ok = simRun(1, HP, 1, 0, 0);
  if (ok) {
    // parked at the end: does one of my new bullets come back within the extension?
    for (let k = HP + 1; k <= HT && ok; k++) for (let e = 0; e < nX; e++) {
      if (hullD2(XPX[e * HT1 + k], XPY[e * HT1 + k], sx, sy, scs, ssn) <= (BR + 2) * (BR + 2)) { ok = false; break; }
    }
  }
  if (!ok) {
    // the current plan dies to it; is there any simple way out? (then the shot is still acceptable)
    for (let c = 0; c < 9 && !ok; c++) {
      resetSim(); srcTR[0] = turn;
      if (simRun(1, 1, 0, BMV[0], turn) && simRun(2, HP, 0, CM[c], CT[c])) {
        let good = true;
        for (let k = HP + 1; k <= HT && good; k++) for (let e = 0; e < nX; e++) {
          if (hullD2(XPX[e * HT1 + k], XPY[e * HT1 + k], sx, sy, scs, ssn) <= (BR + 2) * (BR + 2)) { good = false; break; }
        }
        if (good && sSoft < 2000) {
          ok = true;
          for (let k = 1; k < HP; k++) { BMV[k] = CM[c]; BTR[k] = CT[c]; }
        }
      }
    }
  }
  nX = 0;
  return ok;
}

function fireDecision(act) {
  if (!W.canFire || W.phase !== 'fight' || ALIVE.length === 0) return;
  const m1 = BMV[0], t1 = BTR[0], triple = W.weapon === 'triple';
  let n = 0;
  candT[n++] = t1;
  for (let i = -3; i <= 3; i++) { const t = i / 3; if (abs(t - t1) > 0.02) candT[n++] = t; }
  for (let i = 0; i < nCand && n < 22; i++) {
    const t = normAngle(candA[i] - W.ma) / (TURN * DT);
    if (t >= -1 && t <= 1) candT[n++] = t;
  }
  let bestV = 0, bestT = t1;
  for (let i = 0; i < n; i++) {
    const t = candT[i];
    poseAfter(m1, t);
    shotBegin(); shotTrace(p1x, p1y, p1c, p1s, 1);
    if (triple) { shotTrace(p1x, p1y, cos(p1a + TRI_SPREAD), sin(p1a + TRI_SPREAD), 1); shotTrace(p1x, p1y, cos(p1a - TRI_SPREAD), sin(p1a - TRI_SPREAD), 1); }
    let v = shotValue();
    if (i === 0) v += 0.004;
    if (v > bestV) { bestV = v; bestT = t; }
  }
  const th = fireThreshold(bestHit > 0);
  if (bestV < th) return;
  poseAfter(m1, bestT);
  if (bestHit === 0 && !shotIsSafe(bestT, triple)) return;
  act.fire = true; act.turn = bestT; BTR[0] = bestT;
  lastShotTime = W.time; STATS.fires++;
}

// ---- shooting down a homing missile that is after me
function missileDefense(act) {
  const m = missileNear;
  if (!m || !W.canFire) return false;
  if (missileDist > 330 || !segClear(W.mx, W.my, m.x, m.y, BR)) return false;
  const m1 = BMV[0];
  let bestT = 2, bestD = 1e9;
  for (let i = -4; i <= 4; i++) {
    const t = i / 4;
    poseAfter(m1, t);
    // my bullet against the missile flying at me
    pjSpawn(p1x, p1y, p1c, p1s, BSPD, BR);
    let x = m.x, y = m.y, a = atan2(m.vy, m.vx), md = 1e9;
    for (let k = 1; k <= 60; k++) {
      pjStep(BR);
      const df = normAngle(atan2(p1y - y, p1x - x) - a), st = HM_TURN * DT;
      a += df > st ? st : df < -st ? -st : df;
      x += cos(a) * HM_SPD * DT; y += sin(a) * HM_SPD * DT;
      const d = hypot(pjx - x, pjy - y);
      if (d < md) md = d;
      if (d > md + 12) break;
    }
    if (md < bestD) { bestD = md; bestT = t; }
  }
  // exact turn onto the bearing if it is reachable this tick
  const tb = normAngle(atan2(m.y - W.my, m.x - W.mx) - W.ma) / (TURN * DT);
  if (tb >= -1 && tb <= 1) {
    poseAfter(m1, tb);
    pjSpawn(p1x, p1y, p1c, p1s, BSPD, BR);
    let x = m.x, y = m.y, a = atan2(m.vy, m.vx), md = 1e9;
    for (let k = 1; k <= 60; k++) {
      pjStep(BR);
      const df = normAngle(atan2(p1y - y, p1x - x) - a), st = HM_TURN * DT;
      a += df > st ? st : df < -st ? -st : df;
      x += cos(a) * HM_SPD * DT; y += sin(a) * HM_SPD * DT;
      const d = hypot(pjx - x, pjy - y);
      if (d < md) md = d;
      if (d > md + 12) break;
    }
    if (md <= bestD + 0.5) { bestD = md; bestT = tb; }
  }
  if (bestD <= BR + HM_R - 2.5) {
    poseAfter(m1, bestT);
    if (bestHit === 0 && !shotIsSafe(bestT, W.weapon === 'triple')) return false;
    act.fire = true; act.turn = bestT; BTR[0] = bestT; STATS.fires++;
    return true;
  }
  return false;
}

// ---- steering my own homing missiles (the engine turns every missile I own by the same `steer`)
let msActive = false, msTarget = null, msEta = 1e9, msSteer = 0;
// ticks until a hostile bullet would shoot the missile down if it flies: `nb` ticks of constant `bias`, then pursuit of (tx,ty)
function msFlight(m, ma, bias, nb, tx, ty) {
  let x = m.x, y = m.y, a = ma;
  const tick = W.tick, myId = W.myId, st = HM_TURN * DT, rr0 = HM_R + 1.5;
  for (let k = 1; k <= 24; k++) {
    const s = k <= nb ? bias : clamp(normAngle(atan2(ty - y, tx - x) - a) / st, -1, 1);
    a += s * st; x += cos(a) * HM_SPD * DT; y += sin(a) * HM_SPD * DT;
    for (let i = 0; i < bulArr.length; i++) {
      const rec = bulArr[i]; if (rec.owner === myId) continue;
      const off = tick - rec.t0 + k; if (off > rec.n) continue;
      const dx = rec.xs[off] - x, dy = rec.ys[off] - y, rr = rec.r + rr0;
      if (dx * dx + dy * dy <= rr * rr) return k;
    }
  }
  return 99;
}
function missileGuide() {
  msActive = false; msEta = 1e9; msSteer = 0;
  if (nMym === 0 || ALIVE.length === 0) { msTarget = null; return 0; }
  let bm = null, be = null, bk = 1e18, bp = 0;
  for (let i = 0; i < nMym; i++) {
    const m = MYM[i], reach = num(m.timeLeft, HM_LIFE) * HM_SPD;
    for (let j = 0; j < ALIVE.length && j < 16; j++) {
      const e = ALIVE[j], pd = pathPx(m.x, m.y, e.x, e.y);
      const key = pd + (pd > reach + 20 ? 5000 : 0) + (e.shield ? 220 : 0) - (e === msTarget ? 90 : 0) - (e === TARGET ? 30 : 0);
      if (key < bk) { bk = key; bm = m; be = e; bp = pd; }
    }
  }
  if (!bm) { msTarget = null; return 0; }
  msTarget = be; msActive = true; msEta = bp / HM_SPD;
  const ma = num(bm.angle, atan2(num(bm.vy, 0), num(bm.vx, 1)));
  const d = hypot(be.x - bm.x, be.y - bm.y), cl = HM_R + 1.5;
  // lead him along his own track, less so the less predictable he is
  const k = clamp(ceil(d / (HM_SPD * DT)), 1, HE), bi = be.slot * HE1 + k, lead = 0.3 + 0.7 * be.pred;
  const lx = be.x + (oX[bi] - be.x) * lead, ly = be.y + (oY[bi] - be.y) * lead;
  let tx = be.x, ty = be.y, direct = false;
  if (segClear(bm.x, bm.y, lx, ly, cl)) { tx = lx; ty = ly; direct = true; }
  else if (segClear(bm.x, bm.y, be.x, be.y, cl)) direct = true;
  else {
    // through the maze: the farthest cell centre on the shortest path that the missile can fly straight to
    const ce = cellIdx(be.x, be.y);
    let c = cellIdx(bm.x, bm.y), got = false;
    tx = (c % COLS + 0.5) * CELL; ty = (floor(c / COLS) + 0.5) * CELL;
    for (let stp = 0; stp < 7 && c !== ce; stp++) {
      const nc = nextCell(c, ce); if (nc === c) break;
      const nx = (nc % COLS + 0.5) * CELL, ny = (floor(nc / COLS) + 0.5) * CELL;
      if (!segClear(bm.x, bm.y, nx, ny, cl + 1)) break;
      tx = nx; ty = ny; c = nc; got = true;
    }
    if (!got && hypot(tx - bm.x, ty - bm.y) < 12) { const nc = nextCell(c, ce); tx = (nc % COLS + 0.5) * CELL; ty = (floor(nc / COLS) + 0.5) * CELL; }
  }
  if (K.FLANK && direct && d > 130) {
    // do not come in along my own line of fire: swing out so that bullets and missile arrive from two sides
    const bx = be.x - W.mx, by = be.y - W.my, bl = hypot(bx, by) + 1e-6;
    const ux = (be.x - bm.x) / d, uy = (be.y - bm.y) / d;
    if ((bx * ux + by * uy) / bl > 0.82 && segClear(W.mx, W.my, be.x, be.y, BR)) {
      const side = (bx * (bm.y - W.my) - by * (bm.x - W.mx)) >= 0 ? 1 : -1, off = mmin(95, d * 0.5);
      for (let q = 0; q < 2; q++) {
        const sg = q === 0 ? side : -side, ax = tx - by / bl * sg * off, ay = ty + bx / bl * sg * off;
        if (segClear(bm.x, bm.y, ax, ay, cl) && segClear(ax, ay, be.x, be.y, cl)) { tx = ax; ty = ay; break; }
      }
    }
  }
  const st = HM_TURN * DT;
  let steer = clamp(normAngle(atan2(ty - bm.y, tx - bm.x) - ma) / st, -1, 1);
  // weave around bullets that would shoot it down
  if (bulArr.length > W.myBullets) {
    let bestK = msFlight(bm, ma, 0, 0, tx, ty);
    if (bestK < 99) {
      const BI = [1, -1, 1, -1, 0.5, -0.5, 0, 1, -1], BN = [5, 5, 10, 10, 8, 8, 8, 16, 16];
      for (let q = 0; q < 9; q++) {
        const kk = msFlight(bm, ma, BI[q], BN[q], tx, ty);
        if (kk > bestK) { bestK = kk; steer = BI[q]; if (kk >= 99) break; }
      }
    }
  }
  msSteer = steer;
  return steer;
}

// ---- single-use props
let laserAim = 0, laserAimOk = false, laserScan = 0;
function laserPlan() {
  // scan the whole circle for the nearest angle whose beam (with all its bounces) passes through somebody
  const N = 240, per = 80;
  let bestCost = 1e9, bestAng = 0;
  // the solution found on earlier ticks stays as long as it still hits
  if (laserAimOk) {
    laserPath(W.mx, W.my, laserAim);
    const sc0 = laserScore();
    if (sc0 > 0) { bestCost = abs(normAngle(laserAim - W.ma)) - sc0 * 0.5 - 0.05; bestAng = laserAim; }
  }
  laserAimOk = false;
  // angles around the barrel every tick, the rest of the circle a third at a time
  for (let i = -8; i <= 8; i++) {
    const ang = W.ma + i * TAU / N;
    laserPath(W.mx, W.my, ang);
    const sc = laserScore();
    if (sc <= 0) continue;
    const cost = abs(normAngle(ang - W.ma)) - sc * 0.5;
    if (cost < bestCost) { bestCost = cost; bestAng = ang; }
  }
  for (let j = 0; j < per; j++) {
    const i = (laserScan + j) % N, ang = i * TAU / N - PI;
    laserPath(W.mx, W.my, ang);
    const sc = laserScore();
    if (sc <= 0) continue;
    const cost = abs(normAngle(ang - W.ma)) - sc * 0.5;
    if (cost < bestCost) { bestCost = cost; bestAng = ang; }
  }
  laserScan = (laserScan + per) % N;
  if (bestCost < 1e8) {
    // centre the angle inside its hitting interval
    let lo = bestAng, hi = bestAng;
    const st = TAU / N / 6;
    for (let j = 0; j < 12; j++) { laserPath(W.mx, W.my, lo - st); if (laserScore() > 0) lo -= st; else break; }
    for (let j = 0; j < 12; j++) { laserPath(W.mx, W.my, hi + st); if (laserScore() > 0) hi += st; else break; }
    laserAim = normAngle((lo + hi) / 2); laserAimOk = true;
  }
}
function useLaser(act) {
  if (!W.canProp) return false;
  const m1 = BMV[0];
  let run = 0, bestRun = 0, bestMid = 0, startI = 0;
  const N = 16;
  for (let i = -N; i <= N; i++) {
    const t = i / N;
    poseAfter(m1, t);
    laserPath(p1x, p1y, p1a);
    const sc = laserScore();
    if (sc > 0) { if (run === 0) startI = i; run++; if (run > bestRun) { bestRun = run; bestMid = (startI + i) / 2 / N; } }
    else run = 0;
  }
  if (bestRun >= 2 || (bestRun >= 1 && W.time - W.pickAt > 2.5)) {
    act.useProp = true; act.fire = false; act.turn = bestMid; BTR[0] = bestMid;
    return true;
  }
  return false;
}
function useHoming(act) {
  if (!W.canProp || ALIVE.length === 0) return false;
  poseAfter(BMV[0], BTR[0]);
  pjSpawn(p1x, p1y, p1c, p1s, HM_SPD, HM_R);            // where the engine will put the missile
  const sx0 = pjx, sy0 = pjy, held = W.time - W.pickAt, reach = HM_SPD * HM_LIFE;
  let best = null, bd = 1e9;
  for (let i = 0; i < ALIVE.length; i++) {
    const e = ALIVE[i], pd = pathPx(sx0, sy0, e.x, e.y) + (e.shield ? 150 : 0);
    if (pd < bd) { bd = pd; best = e; }
  }
  if (!best) return false;
  const pd = pathPx(sx0, sy0, best.x, best.y);
  if (pd > reach * (held > 5 ? 0.9 : 0.72)) return false;                 // too far to be guided there in time
  if (best.dist < 55) return false;
  // not into a bullet that would swat it straight away
  if (held < 2.5) {
    const fake = { x: sx0, y: sy0 };
    if (msFlight(fake, p1a, 0, 0, best.x, best.y) < 14) return false;
  }
  act.useProp = true; act.fire = false;
  return true;
}
function useFrag(act) {
  if (!W.canProp || ALIVE.length === 0) return false;
  const m1 = BMV[0];
  let bestV = 0, bestT = BTR[0];
  for (let i = -3; i <= 3; i++) {
    const t = i / 3;
    poseAfter(m1, t);
    pjSpawn(p1x, p1y, p1c, p1s, FG_SPD, FG_R);
    const ke = ceil(FG_FUSE / DT - 1e-6);
    let boomK = 0, direct = false;
    for (let k = 1; k <= ke && !boomK; k++) {
      pjStep(FG_R);
      for (let o = 0; o < ALIVE.length && o < 16; o++) {
        const ii = o * HE1 + (k < HE ? k : HE);
        if (hullD2(pjx, pjy, oX[ii], oY[ii], oC[ii], oS[ii]) <= FG_R * FG_R) { boomK = k; direct = true; break; }
      }
    }
    if (!boomK) boomK = ke;
    const bx = pjx, by = pjy;
    let v = 0;
    for (let o = 0; o < ALIVE.length && o < 16; o++) {
      const e = ALIVE[o], ii = o * HE1 + (boomK < HE ? boomK : HE);
      const d = sqrt(hullD2(bx, by, oX[ii], oY[ii], oC[ii], oS[ii]));
      if (d > 150 || !segClear(bx, by, oX[ii], oY[ii], FG_PR)) continue;
      let p = d < 14 ? 1 : d < 50 ? 0.9 : d < 85 ? 0.62 : d < 120 ? 0.36 : 0.15;
      p *= (0.5 + 0.5 * e.pred) * (e.shield ? 0.4 : 1);
      v = 1 - (1 - v) * (1 - p);
    }
    if (direct) v = mmax(v, 0.95);
    // my own safety: far enough from the blast or behind a wall
    const dme = hypot(bx - p1x, by - p1y);
    if (dme < 120 && segClear(bx, by, p1x, p1y, FG_PR)) v *= dme < 70 ? 0 : 0.35;
    if (v > bestV) { bestV = v; bestT = t; }
  }
  if (bestV >= mmax(0.3, 0.55 - 0.03 * mmax(0, W.time - W.pickAt - 3))) { act.useProp = true; act.fire = false; act.turn = bestT; BTR[0] = bestT; return true; }
  return false;
}
function useMine(act) {
  if (!W.canProp) return false;
  if (BMV[0] < 0.5) return false;                       // drop it only while driving away from it
  const held = W.time - W.pickAt;
  let nearE = 1e9, pathE = 1e9;
  for (let i = 0; i < ALIVE.length; i++) { const e = ALIVE[i]; if (e.dist < nearE) nearE = e.dist; if (e.pathD < pathE) pathE = e.pathD; }
  if (nearE < 95) return false;
  // doorway: close to a cell boundary that is open
  const fx = W.mx / CELL, fy = W.my / CELL, ddx = abs(fx - Math.round(fx)) * CELL, ddy = abs(fy - Math.round(fy)) * CELL;
  const door = (ddx < 18 || ddy < 18) && wallDist(W.mx, W.my) > 16;
  const chased = pathE < 360;
  if ((door && (chased || held > 3)) || held > 11 || (chased && held > 6)) { act.useProp = true; act.fire = false; return true; }
  return false;
}

// ============================================================ main per-tick pipeline
const IDLE = { move: 0, turn: 0, fire: false, useProp: false };
let budgetMs = 7, slowStreak = 0;

function core(state) {
  const tStart = clock();
  readState(state);
  if (!W.alive) return IDLE;
  if (W.gap !== 1) prevOk = false;
  buildEnemyTracks();
  strategy();
  buildTargetTracks(TARGET);
  buildThreats();
  const steer = missileGuide();

  // ---- what should the barrel be doing?
  AIM_ON = false; AIM_W = 0; AIM_K = 22;
  const fighting = W.phase !== 'ending' && ALIVE.length > 0;
  let missileMode = false;
  if (fighting) {
    aimSearch();
    if (lastAimOk && aimVal > 0.05) {
      AIM_ON = true; AIM_T = lastAim;
      AIM_W = 16 + 60 * aimVal;
      if (W.ammoNext <= 0 && W.weapon !== 'rapid') AIM_W *= 0.4;
    } else if (TARGET) {
      // nothing to shoot yet: keep the barrel roughly on the target so that a chance is not wasted on turning
      AIM_ON = true; AIM_T = atan2(TARGET.y - W.my, TARGET.x - W.mx); AIM_W = TARGET.dist < 320 ? 5 : 1.5;
    }
    if (K.CQ && TARGET && TARGET.los && TARGET.dist < 190 && (W.ammoNext >= 2 || W.weapon === 'rapid') && !TARGET.shield) {
      const f = clamp((190 - TARGET.dist) / 80, 0.25, 1);
      if (!(lastAimOk && aimVal > 0.05)) AIM_T = atan2(TARGET.y - W.my, TARGET.x - W.mx);
      AIM_ON = true; AIM_W = mmax(AIM_W, 26 * f) * (1 + K.CQW * f);
    }
    if (lobWanted() && clock() - tStart < 3.0) {
      lobSearch(TARGET);
      if (lobOk && !(lastAimOk && aimVal > 0.09)) { AIM_ON = true; AIM_T = lobA; AIM_W = mmax(AIM_W, 34); AIM_K = 26; }
    } else lobOk = false;
    if (W.weapon === 'laser') {
      laserPlan();
      if (laserAimOk) { AIM_ON = true; AIM_T = laserAim; AIM_W = 120; AIM_K = 30; }
    }
  }
  if (missileNear && missileDist < 420) {
    // face the missile and back away from it; it is shot down as soon as the barrel is on it
    missileMode = true;
    AIM_ON = true; AIM_T = atan2(missileNear.y - W.my, missileNear.x - W.mx); AIM_W = 150; AIM_K = 26;
  }

  if (K.TANK && W.shield && TARGET && !TARGET.shield && lastAimOk && aimVal >= 0.4 && aimTau <= 12 && W.ammoNext >= 1 && (ALIVE.length <= 2 || TARGET.dist < 260)) W_SHIELD_K = 450;
  planMotion(tStart, budgetMs);

  const act = { move: BMV[0], turn: BTR[0], fire: false, useProp: false, steer: steer };
  if (W.phase === 'fight') {
    let done = false;
    if (missileMode) done = missileDefense(act);
    if (!done && fighting) {
      const wp = W.weapon;
      if (K.DUMP && goalItem && goalItem.type !== 'shield' && W.canProp && (wp === 'homing' || wp === 'mine') && hypot(goalItem.x - W.mx, goalItem.y - W.my) < 62) {
        poseAfter(BMV[0], BTR[0]);
        if (wp === 'mine' || segClear(p1x, p1y, p1x + p1c * 46, p1y + p1s * 46, HM_R)) { act.useProp = true; act.fire = false; done = true; }
      }
      if (done) { /* prop released */ }
      else if (wp === 'laser') done = useLaser(act);
      else if (wp === 'homing') done = useHoming(act);
      else if (wp === 'frag') done = useFrag(act);
      else if (wp === 'mine') done = useMine(act);
      if (!done && !(missileMode && W.ammoNext <= 1 && missileDist < 300)) { fireDecision(act); if (!act.fire && lobOk && lobWanted()) lobFire(act); }
    }
  }
  act.move = BMV[0];
  for (let k = 0; k < HP; k++) { prevMV[k] = BMV[k]; prevTR[k] = BTR[k]; }
  prevTR[0] = act.turn;
  prevOk = true;
  lastMove = act.move; lastTurn = act.turn;

  const ms = clock() - tStart;
  if (ms > STATS.maxMs) STATS.maxMs = ms;
  // adaptive budget: back off hard if this machine is slow
  if (ms > 12) { slowStreak += 3; STATS.slow++; } else if (ms > 8) slowStreak++; else if (slowStreak > 0) slowStreak--;
  budgetMs = slowStreak > 12 ? 2.5 : slowStreak > 5 ? 4 : 6.5;
  return act;
}

// ---- last-resort behaviour if the main pipeline ever throws
let fbAct = { move: 0, turn: 0, fire: false, useProp: false };
function fallback(state) {
  try {
    const me = state.me, es = state.enemies || [];
    let best = null, bd = 1e9;
    for (let i = 0; i < es.length; i++) { const e = es[i]; if (!e || !e.alive) continue; const d = hypot(e.x - me.x, e.y - me.y); if (d < bd) { bd = d; best = e; } }
    if (!best) return { move: 0, turn: 0, fire: false, useProp: false };
    const d = normAngle(atan2(best.y - me.y, best.x - me.x) - me.angle);
    fbAct = { move: bd > 260 ? 0.6 : 0, turn: clamp(d * 4, -1, 1), fire: abs(d) < 0.07 && bd < 420, useProp: false };
    return fbAct;
  } catch (err) { return { move: 0, turn: 0, fire: false, useProp: false }; }
}

function resetRound() {
  W.tick = -1; W.time = 0; W.pickAt = 0; W.lastWeapon = null;
  EN.length = 0; ALIVE.length = 0;
  for (const kv of BUL) trajPool.push(kv[1]);
  BUL.clear(); bulArr.length = 0; mineLeft.clear();
  msActive = false; msTarget = null; msEta = 1e9; nMym = 0; lastBloodTime = 0; prevAliveCount = 0;
  laserItem = null; lzOn = false; laserAimOk = false; laserScan = 0; losSeen = 0; losSince = 0; peekOn = false; peekTick = -99; PRESS = 0; lobOk = false; lobLastT = -9; lobScan = 0;
  TARGET = null; goalItem = null; prevOk = false; lastAimOk = false; lastMove = 0; lastTurn = 0; lastShotTime = 0;
  navGX = -1e9; navGY = -1e9; navTick = -99; navType = -1; NT = 0; nX = 0; nMn = 0; nMs = 0; nDng = 0;
  budgetMs = 7; slowStreak = 0;
}

// exercise every hot path once so that the JIT has compiled it before the fight starts
function warmup() {
  const t0 = clock();
  try {
    const free = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) free.push([(c + 0.5) * CELL, (r + 0.5) * CELL]);
    const pick = function () { return free[floor(rnd() * free.length)]; };
    let id = 1000;
    for (let it = 0; it < 60 && clock() - t0 < 220; it++) {
      const p = pick();
      const st = {
        tick: it, time: it > 2 ? (it - 2) * DT : 0, phase: it > 2 ? 'fight' : 'countdown',
        me: { id: 0, name: 'w', x: p[0], y: p[1], angle: rnd() * TAU - PI, alive: true, ammo: (it % 3) === 0 ? AMMO_MAX : 3 + (it & 1), ammoRegenIn: 0.5, fireCooldown: 0, shield: (it % 7) === 0, invulnerable: 0,
          weapon: (it % 5) === 1 ? { type: 'laser', timeLeft: null } : (it % 5) === 2 ? { type: 'triple', timeLeft: 5 } : (it % 5) === 3 ? { type: 'frag', timeLeft: null } : null },
        enemies: [], bullets: [], bombs: [], missiles: [], mines: [], items: [],
      };
      for (let e = 1; e <= 4; e++) { const q = pick(); st.enemies.push({ id: e, name: 'e' + e, x: q[0] + rnd() * 20 - 10, y: q[1] + rnd() * 20 - 10, angle: rnd() * TAU - PI, alive: true, shield: false, invulnerable: false, weapon: e === 2 && (it & 3) === 0 ? 'laser' : null }); }
      for (let b = 0; b < 26; b++) {
        const q = b < 8 ? [p[0] + rnd() * 200 - 100, p[1] + rnd() * 200 - 100] : pick(), a = rnd() * TAU;
        const x = clamp(q[0] + rnd() * 30 - 15, 12, MAPW - 12), y = clamp(q[1] + rnd() * 30 - 15, 12, MAPH - 12);
        st.bullets.push({ id: id++, owner: 1 + (b % 4), kind: b % 9 === 0 ? 'frag' : 'bullet', x: x, y: y, vx: cos(a) * BSPD, vy: sin(a) * BSPD, radius: b % 9 === 0 ? FG_PR : BR, timeLeft: 1 + rnd() * 3.9 });
      }
      const q1 = pick(), q2 = pick(), q3 = pick(), q4 = pick();
      st.bombs.push({ id: id++, owner: 2, x: q1[0], y: q1[1], vx: FG_SPD * 0.6, vy: FG_SPD * 0.8, fuseLeft: 0.5 });
      st.missiles.push({ id: id++, owner: (it & 3) === 0 ? 0 : 3, x: q2[0], y: q2[1], angle: 0, vx: HM_SPD, vy: 0, timeLeft: 5 });
      st.mines.push({ id: id++, owner: 1, x: q3[0], y: q3[1], armed: true, timeLeft: 20 });
      st.items.push({ id: id++, type: 'shield', x: q4[0], y: q4[1], timeLeft: 9 });
      core(st);
    }
  } catch (err) { STATS.lastErr = 'warmup: ' + (err && err.message); }
  resetRound();
  STATS.plans = 0; STATS.stageB = 0; STATS.stageC = 0; STATS.fires = 0; STATS.desync = 0; STATS.maxMs = 0; STATS.slow = 0;
}

function init(info) {
  READY = false;
  if (!info || !info.map) return;
  loadRules(info.rules);
  setupMap(info.map);
  resetRound();
  warmup();
}

function decide(state) {
  if (!state || !state.me) return { move: 0, turn: 0, fire: false, useProp: false };
  if (!READY) return fallback(state);
  let a;
  try { a = core(state); }
  catch (err) {
    STATS.errors++; STATS.lastErr = String(err && err.stack || err).slice(0, 400);
    prevOk = false;
    if (STATS.errors <= 3) { try { console.log('Fable err: ' + STATS.lastErr); } catch (e2) { /* ignore */ } }
    a = fallback(state);
  }
  const mv = num(a.move, 0), tr = num(a.turn, 0);
  return { move: clamp(mv, -1, 1), turn: clamp(tr, -1, 1), fire: !!a.fire, useProp: !!a.useProp, steer: clamp(num(a.steer, 0), -1, 1) };
}

return { init: init, decide: decide, stats: STATS };
})();

function init(info) { FABLE52.init(info); }
function decide(state) { return FABLE52.decide(state); }
