// Ricochet Hunter (rivalC) - single file, no imports.
var __rc = (function () {
var M_abs = Math.abs, M_atan2 = Math.atan2, M_ceil = Math.ceil, M_cos = Math.cos, M_exp = Math.exp, M_max = Math.max, M_min = Math.min, M_round = Math.round, M_sin = Math.sin, M_sqrt = Math.sqrt;
var D_now = Date.now;
// ===================== Ricochet Hunter (rivalC) =====================
// Aggressive hunter: exact forward simulation of bullets (mirror bounces on
// wall boxes inflated by the projectile radius) and of tank motion (SAT
// push-out), escape-set based fire control (direct + bank shots), duel-aware
// positioning and simulated dodging.
var PI = Math.PI, TAU = Math.PI * 2;
var DT = 1 / 60, VF = 130 / 60, VR = 90 / 60, WT = 3.4 / 60;
var HL = 21, HW = 12, TRAD = 24.2, MUZ = 25.5;
var BSTEP = 290 / 60, BR = 3.5, BLIFE = 300, IMM = 15, CDT = 15, AMAX = 5, REGEN = 60;
var FRAG_LIFE = 72, FRAG_IMM = 18, FRAG_STEP = 260 / 60, FRAG_R = 2.5, FRAG_N = 12, BOMB_R = 5;
var MSPD = 170 / 60, MTURN = 0.1, MRAD = 5;
var MW = 1320, MH = 880, COLS = 12, ROWS = 8, CELL = 110, INVC = 1 / 110, NC = 96;
var NW = 0, WX1 = null, WY1 = null, WX2 = null, WY2 = null, cellWalls = null;
var CD = null, COPEN = null;
var READY = false, MYID = -1, RULES = null;
var TICK = 0;
var DEV = false;
var DBG_ON = false;
var TEL = { bmis: 0, bchk: 0, tmis: 0, tchk: 0, maxMs: 0, notes: [] };
var DBG = [];
var DBG_HOOK = null;
function __setHook(f) { DBG_HOOK = f; }

// ---------------- tunables ----------------
var P = {
  H: 64,            // planning horizon (ticks)
  HE: 90,           // enemy escape-set horizon
  hitMargin: 0.8,   // extra clearance required against real bullets (px)
  vMargin: 3.0,     // clearance against anticipated bullets
  vWeight: 260,     // base penalty of an anticipated enemy shot
  clrW: 18,         // penalty per px of clearance below 6
  navW: 1.0,
  alignW: 5.0,
  aimMin: 0.08,
  readyW: 1.2,
  closeDist: 170, closeAimW: 8,
  prefDist: 205,
  lowAmmoDist: 300,
  rushDist: 70,
  dkz: 185,         // duel "kill zone" radius
  duelW: 300,
  duelBonus: 110,
  contBonus: 12,
  sweepN: 60,
  thr5: 0.14, thr4: 0.25, thr3: 0.4, thr2: 0.55, thr1: 0.75,     // fire thresholds with an enemy nearby (by ammo)
  far5: 0.14, far4: 0.2, far3: 0.3, far2: 0.42, far1: 0.6,       // ... and with nobody close enough to punish me
  nearDist: 300, lastTick: 16, last2Tick: 40,
  contAmmo: 4, contTick: 60,
  futW: 40,         // penalty per bullet that will cross my end position after the horizon
  futR: 32,
  wallW: 60, wallD: 52,   // stay off the walls when bullets are about (ricochets double the density there)
  laserW: 420,
  emergency: 1, pressN: 0, pressKeep: 3, shotKeep: 0.6,
  aggrStart: 30, aggrFull: 12, aggrStart1: 38, aggrFull1: 16, aggrFire: 0,
  breadthW: 0,
  itemShield: 1000, itemLaser: 2000, itemGun: 600, itemHoming: 400, itemMinor: 260,
  pacifist: 0
};

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function angDiff(a, b) {
  var d = a - b;
  while (d > PI) d -= TAU;
  while (d < -PI) d += TAU;
  return d;
}

// ---------------- map ----------------
var INF = {};
function inflated(r) {
  var key = "" + r, A = INF[key];
  if (A) return A;
  A = { x1: new Float64Array(NW), y1: new Float64Array(NW), x2: new Float64Array(NW), y2: new Float64Array(NW) };
  for (var i = 0; i < NW; i++) { A.x1[i] = WX1[i] - r; A.y1[i] = WY1[i] - r; A.x2[i] = WX2[i] + r; A.y2[i] = WY2[i] + r; }
  INF[key] = A;
  return A;
}
var INF_B = null, INF_NAV = null, INF_0 = null, INF_M = null;

function initMap(map) {
  MW = map.width; MH = map.height; COLS = map.cols; ROWS = map.rows; CELL = map.cell; INVC = 1 / CELL; NC = COLS * ROWS;
  var ws = map.walls, i, cx, cy;
  NW = ws.length;
  WX1 = new Float64Array(NW); WY1 = new Float64Array(NW); WX2 = new Float64Array(NW); WY2 = new Float64Array(NW);
  for (i = 0; i < NW; i++) { WX1[i] = ws[i].x1; WY1[i] = ws[i].y1; WX2[i] = ws[i].x2; WY2[i] = ws[i].y2; }
  INF = {};
  INF_B = inflated(BR); INF_NAV = inflated(15); INF_0 = inflated(0); INF_M = inflated(MRAD);
  cellWalls = new Array(NC);
  for (cy = 0; cy < ROWS; cy++) for (cx = 0; cx < COLS; cx++) {
    var list = [];
    for (i = 0; i < NW; i++) {
      if (WX2[i] >= cx * CELL - 32 && WX1[i] <= (cx + 1) * CELL + 32 && WY2[i] >= cy * CELL - 32 && WY1[i] <= (cy + 1) * CELL + 32) list.push(i);
    }
    cellWalls[cy * COLS + cx] = list;
  }
  COPEN = new Uint8Array(NC * 4);
  var cells = map.cells;
  for (cy = 0; cy < ROWS; cy++) for (cx = 0; cx < COLS; cx++) {
    var ci = cy * COLS + cx, k = cells && cells[cy] ? cells[cy][cx] : null;
    var n, e, s, w;
    if (k) { n = !k.n; e = !k.e; s = !k.s; w = !k.w; }
    else {
      var mx = (cx + 0.5) * CELL, my = (cy + 0.5) * CELL;
      n = rayBox(INF_0, mx, my, 0, -CELL, 1) < 0; e = rayBox(INF_0, mx, my, CELL, 0, 1) < 0;
      s = rayBox(INF_0, mx, my, 0, CELL, 1) < 0; w = rayBox(INF_0, mx, my, -CELL, 0, 1) < 0;
    }
    COPEN[ci * 4] = (n && cy > 0) ? 1 : 0; COPEN[ci * 4 + 1] = (e && cx < COLS - 1) ? 1 : 0;
    COPEN[ci * 4 + 2] = (s && cy < ROWS - 1) ? 1 : 0; COPEN[ci * 4 + 3] = (w && cx > 0) ? 1 : 0;
  }
  CD = new Int16Array(NC * NC);
  for (i = 0; i < NC * NC; i++) CD[i] = -1;
  var queue = new Int32Array(NC);
  for (var src = 0; src < NC; src++) {
    var qh = 0, qt = 0, base = src * NC;
    CD[base + src] = 0; queue[qt++] = src;
    while (qh < qt) {
      var c = queue[qh++], d = CD[base + c] + 1, nb;
      if (COPEN[c * 4] && CD[base + (nb = c - COLS)] < 0) { CD[base + nb] = d; queue[qt++] = nb; }
      if (COPEN[c * 4 + 1] && CD[base + (nb = c + 1)] < 0) { CD[base + nb] = d; queue[qt++] = nb; }
      if (COPEN[c * 4 + 2] && CD[base + (nb = c + COLS)] < 0) { CD[base + nb] = d; queue[qt++] = nb; }
      if (COPEN[c * 4 + 3] && CD[base + (nb = c - 1)] < 0) { CD[base + nb] = d; queue[qt++] = nb; }
    }
  }
}
function cellOf(x, y) {
  var cx = (x * INVC) | 0, cy = (y * INVC) | 0;
  if (cx < 0) cx = 0; else if (cx >= COLS) cx = COLS - 1;
  if (cy < 0) cy = 0; else if (cy >= ROWS) cy = ROWS - 1;
  return cy * COLS + cx;
}

// ---------------- ray casting ----------------
var RC_AXIS = -1;
function rayBox(A, x, y, dx, dy, tmax) {
  var X1 = A.x1, X2 = A.x2, Y1 = A.y1, Y2 = A.y2;
  var best = tmax, axis = -1, tx1, tx2, ty1, ty2, te, tl, i;
  var idx = dx !== 0 ? 1 / dx : 0, idy = dy !== 0 ? 1 / dy : 0;
  for (i = 0; i < NW; i++) {
    if (dx > 0) { tx1 = (X1[i] - x) * idx; tx2 = (X2[i] - x) * idx; }
    else if (dx < 0) { tx1 = (X2[i] - x) * idx; tx2 = (X1[i] - x) * idx; }
    else { if (x <= X1[i] || x >= X2[i]) continue; tx1 = -1e30; tx2 = 1e30; }
    if (tx1 >= best || tx2 <= 0) continue;
    if (dy > 0) { ty1 = (Y1[i] - y) * idy; ty2 = (Y2[i] - y) * idy; }
    else if (dy < 0) { ty1 = (Y2[i] - y) * idy; ty2 = (Y1[i] - y) * idy; }
    else { if (y <= Y1[i] || y >= Y2[i]) continue; ty1 = -1e30; ty2 = 1e30; }
    if (ty1 >= best || ty2 <= 0) continue;
    te = tx1 > ty1 ? tx1 : ty1; tl = tx2 < ty2 ? tx2 : ty2;
    if (te < tl && te >= -1e-9) { best = te; axis = tx1 > ty1 ? 0 : 1; }
  }
  RC_AXIS = axis;
  return axis < 0 ? -1 : (best < 0 ? 0 : best);
}
function inBoxes(A, x, y) {
  var X1 = A.x1, X2 = A.x2, Y1 = A.y1, Y2 = A.y2;
  for (var i = 0; i < NW; i++) if (x > X1[i] && x < X2[i] && y > Y1[i] && y < Y2[i]) return true;
  return false;
}
// polyline of a bouncing projectile; time unit = ticks, (dx,dy) = displacement per tick
var SEGMAX = 96;
var SGT = new Float64Array(SEGMAX + 1), SGX = new Float64Array(SEGMAX + 1), SGY = new Float64Array(SEGMAX + 1), SGDX = new Float64Array(SEGMAX + 1), SGDY = new Float64Array(SEGMAX + 1);
var SGN = 0, SGEND = 0;
function tracePoly(A, x, y, dx, dy, maxT, maxBounce) {
  var t = 0, n = 0, th;
  for (;;) {
    SGT[n] = t; SGX[n] = x; SGY[n] = y; SGDX[n] = dx; SGDY[n] = dy; n++;
    th = rayBox(A, x, y, dx, dy, maxT - t);
    if (th < 0) { SGEND = maxT; break; }
    if (n > maxBounce || n >= SEGMAX) { SGEND = t + th; break; }
    x += dx * th; y += dy * th; t += th;
    if (RC_AXIS === 0) dx = -dx; else dy = -dy;
  }
  SGN = n;
}
function samplePoly(arr, offX, offY, n) {
  var si = 0, k, tt;
  for (k = 0; k <= n; k++) {
    while (si + 1 < SGN && SGT[si + 1] <= k) si++;
    tt = k - SGT[si];
    arr[offX + k] = SGX[si] + SGDX[si] * tt;
    arr[offY + k] = SGY[si] + SGDY[si] * tt;
  }
}

// ---------------- exact tank step ----------------
var SX = 0, SY = 0, SA = 0, SC = 1, SS = 0, COSW = M_cos(3.4 / 60), SINW = M_sin(3.4 / 60);
function tankStep(x, y, a, mv, tr) {
  var c, s;
  if (a !== SA) {
    a += tr * WT;
    if (a > PI) a -= TAU; else if (a <= -PI) a += TAU;
    c = M_cos(a); s = M_sin(a);
  } else if (tr === 0) { c = SC; s = SS; }
  else {
    // continuing the previous pose: rotate the cached direction instead of calling cos/sin
    if (tr === 1) { c = SC * COSW - SS * SINW; s = SS * COSW + SC * SINW; }
    else if (tr === -1) { c = SC * COSW + SS * SINW; s = SS * COSW - SC * SINW; }
    else { a += tr * WT; c = M_cos(a); s = M_sin(a); a -= tr * WT; }
    a += tr * WT;
    if (a > PI) a -= TAU; else if (a <= -PI) a += TAU;
  }
  var sp = mv >= 0 ? mv * VF : mv * VR;
  x += c * sp; y += s * sp;
  var cx = (x * INVC) | 0, cy = (y * INVC) | 0;
  if (cx < 0) cx = 0; else if (cx >= COLS) cx = COLS - 1;
  if (cy < 0) cy = 0; else if (cy >= ROWS) cy = ROWS - 1;
  var list = cellWalls[cy * COLS + cx], n = list.length;
  if (n) {
    var ac = c < 0 ? -c : c, as = s < 0 ? -s : s;
    var ex = ac * HL + as * HW, ey = as * HL + ac * HW;
    for (var i = 0; i < n; i++) {
      var w = list[i];
      var x1 = WX1[w], x2 = WX2[w];
      var d1 = x + ex - x1, d2 = x2 - x + ex;
      if (d1 <= 0 || d2 <= 0) continue;
      var y1 = WY1[w], y2 = WY2[w];
      var e1 = y + ey - y1, e2 = y2 - y + ey;
      if (e1 <= 0 || e2 <= 0) continue;
      var bd, bx, by;
      if (d1 < d2) { bd = d1; bx = -d1; by = 0; } else { bd = d2; bx = d2; by = 0; }
      if (e1 < bd || e2 < bd) { if (e1 < e2) { bd = e1; bx = 0; by = -e1; } else { bd = e2; bx = 0; by = e2; } }
      var wcx = (x1 + x2) * 0.5, wcy = (y1 + y2) * 0.5, whx = (x2 - x1) * 0.5, why = (y2 - y1) * 0.5;
      var p = x * c + y * s, wp = wcx * c + wcy * s, wr = whx * ac + why * as;
      var f1 = p + HL - (wp - wr), f2 = wp + wr - (p - HL);
      if (f1 <= 0 || f2 <= 0) continue;
      if (f1 < bd || f2 < bd) { if (f1 < f2) { bd = f1; bx = -f1 * c; by = -f1 * s; } else { bd = f2; bx = f2 * c; by = f2 * s; } }
      p = y * c - x * s; wp = wcy * c - wcx * s; wr = whx * as + why * ac;
      var g1 = p + HW - (wp - wr), g2 = wp + wr - (p - HW);
      if (g1 <= 0 || g2 <= 0) continue;
      if (g1 < bd || g2 < bd) { if (g1 < g2) { bd = g1; bx = g1 * s; by = -g1 * c; } else { bd = g2; bx = -g2 * s; by = g2 * c; } }
      x += bx; y += by;
    }
  }
  SX = x; SY = y; SA = a; SC = c; SS = s;
}
// distance from point to tank box (negative inside)
function obbDist(px, py, x, y, c, s) {
  var dx = px - x, dy = py - y;
  var u = dx * c + dy * s; if (u < 0) u = -u; u -= HL;
  var v = dy * c - dx * s; if (v < 0) v = -v; v -= HW;
  if (u <= 0) return v <= 0 ? (u > v ? u : v) : v;
  return v <= 0 ? u : M_sqrt(u * u + v * v);
}

// ---------------- projectile tracking ----------------
var TRK = {}, TRKL = [], POOL = [];
var TLEN = 304;
function makeTrack(b, tick) {
  var n = M_round(b.timeLeft / DT);
  if (n > 300) n = 300; if (n < 0) n = 0;
  var arr = POOL.length ? POOL.pop() : new Float64Array(TLEN * 2);
  tracePoly(inflated(b.radius), b.x, b.y, b.vx * DT, b.vy * DT, n, 9999);
  samplePoly(arr, 0, TLEN, n);
  var frag = b.kind === "frag";
  return { id: b.id, owner: b.owner, r: b.radius, frag: frag, t0: tick, n: n, p: arr, m0: (frag ? FRAG_LIFE : BLIFE) - n, seen: tick };
}
function updateBullets(state) {
  var bs = state.bullets, tick = state.tick, i, b, t, k;
  for (i = 0; i < bs.length; i++) {
    b = bs[i];
    t = TRK[b.id];
    if (t) {
      k = tick - t.t0;
      if (k > t.n || M_abs(t.p[k] - b.x) + M_abs(t.p[TLEN + k] - b.y) > 0.02) {
        if (DEV) { TEL.bmis++; if (TEL.notes.length < 12) TEL.notes.push(["bmis", tick, b.id, k, t.n, k <= t.n ? t.p[k] : -1, k <= t.n ? t.p[TLEN + k] : -1, b.x, b.y, b.vx, b.vy, k > 0 ? t.p[k - 1] : -1, k > 0 ? t.p[TLEN + k - 1] : -1]); }
        POOL.push(t.p);
        t = TRK[b.id] = makeTrack(b, tick);
      } else { t.seen = tick; if (DEV) TEL.bchk++; }
    } else {
      t = TRK[b.id] = makeTrack(b, tick);
      // shot bookkeeping for enemy ammo / cooldown estimates
      if (!t.frag && t.m0 <= 2 && b.owner !== MYID) {
        var en = ENS[b.owner];
        if (en && en.shotTick !== tick) {
          en.shotTick = tick;
          if (en.weapon !== "rapid") { if (en.ammo >= AMAX) en.regen = REGEN; if (en.ammo > 0) en.ammo--; en.cd = CDT; } else en.cd = 6;
        }
      }
    }
  }
  TRKL.length = 0;
  for (var id in TRK) {
    t = TRK[id];
    if (t.seen !== tick) { POOL.push(t.p); delete TRK[id]; } else TRKL.push(t);
  }
}

// ---------------- enemies ----------------
var ENS = {}, ENL = [];
function updateEnemies(state) {
  var es = state.enemies, i, e, t;
  ENL.length = 0;
  for (i = 0; i < es.length; i++) {
    e = es[i]; t = ENS[e.id];
    if (!t) t = ENS[e.id] = { id: e.id, x: e.x, y: e.y, a: e.angle, mv: 0, tr: 0, ammo: AMAX, regen: 0, cd: 0, steady: 0, still: 0, alive: e.alive, shield: false, inv: false, weapon: null, shotTick: -1, slot: -1, dist: 0, pd: 0, los: false };
    if (e.alive) {
      var dx = e.x - t.x, dy = e.y - t.y, c = M_cos(e.angle), s = M_sin(e.angle);
      var f = dx * c + dy * s;
      var mv = clamp(f >= 0 ? f / VF : f / VR, -1, 1);
      var tr = clamp(angDiff(e.angle, t.a) / WT, -1, 1);
      if (M_abs(mv - t.mv) < 0.3 && M_abs(tr - t.tr) < 0.3) t.steady++; else t.steady = 0;
      if (M_abs(mv) < 0.05 && M_abs(tr) < 0.05) t.still++; else t.still = 0;
      t.mv = mv; t.tr = tr;
      if (t.ammo < AMAX) { t.regen--; if (t.regen <= 0) { t.ammo++; t.regen = REGEN; } }
      if (t.cd > 0) t.cd--;
      ENL.push(t);
    }
    t.x = e.x; t.y = e.y; t.a = e.angle; t.alive = e.alive; t.shield = !!e.shield; t.inv = !!e.invulnerable; t.weapon = e.weapon || null; t.slot = -1;
  }
}

// ---------------- threats (generic collector) ----------------
// copies the future positions (k = 0..hor) of every projectile that may come near (cx,cy)
function collectThreats(cx, cy, hor, ownerId, X, Y, R, K0, K1, W, stride, n0, maxN, OWN) {
  var n = n0, i, t, k, base, off, kmax, near, dx, dy, lim, p;
  for (i = 0; i < TRKL.length && n < maxN; i++) {
    t = TRKL[i]; p = t.p;
    off = TICK - t.t0; kmax = t.n - off; if (kmax > hor) kmax = hor;
    if (kmax < 1) continue;
    near = false;
    for (k = 1; k <= kmax; k += 2) {
      dx = p[off + k] - cx; dy = p[TLEN + off + k] - cy; lim = k * VF + 42;
      if (dx * dx + dy * dy < lim * lim) { near = true; break; }
    }
    if (!near) continue;
    base = n * stride;
    for (k = 0; k <= kmax; k++) { X[base + k] = p[off + k]; Y[base + k] = p[TLEN + off + k]; }
    R[n] = t.r; K1[n] = kmax; W[n] = 0;
    var imm = 1;
    if (t.owner === ownerId) { imm = (t.frag ? FRAG_IMM : IMM) + 1 - (t.m0 + off); if (imm < 1) imm = 1; }
    K0[n] = imm;
    if (OWN) OWN[n] = t.owner === MYID ? 1 : 0;
    n++;
  }
  return n;
}

// ---------------- enemy escape sets ----------------
var NM = 12, MAXS = 3, HE = 90, HE1 = 91;
var EMX = null, EMY = null, EMC = null, EMS = null, EMDEAD = null, EMMINE = null, EMW = null, SLOTW = null;
var SLOTS = [], NSLOT = 0;
var MM1 = [0, 0, 1, -1, 1, 1, -1, -1, 1, 1, -1, -1], MT1 = [0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1], MN1 = [0, 0, 999, 999, 999, 999, 999, 999, 14, 14, 14, 14];
var MM2 = [0, 0, 1, -1, 1, 1, -1, -1, 1, 1, -1, -1];
var ETX = null, ETY = null, ETR = null, ETK0 = null, ETK1 = null, ETW = null, ETOWN = null, ET_MAX = 20;
var BBX0 = null, BBX1 = null, BBY0 = null, BBY1 = null, GBX0 = new Float64Array(8), GBX1 = new Float64Array(8), GBY0 = new Float64Array(8), GBY1 = new Float64Array(8);   // per slot & tick: box around all live escape poses
function simSlot(sl, t) {
  var nth = collectThreats(t.x, t.y, HE, t.id, ETX, ETY, ETR, ETK0, ETK1, ETW, HE1, 0, ET_MAX, ETOWN);
  var j, m, k, x, y, a, mv, tr, base, dead, mine, c, s, dx, dy, d;
  var still = M_abs(t.mv) < 0.05 && M_abs(t.tr) < 0.05;
  var wsum = 0, nm = t.dist > 540 ? 1 : NM;
  for (m = nm; m < NM; m++) { EMW[sl * NM + m] = 0; EMDEAD[sl * NM + m] = 0; }
  for (m = 0; m < nm; m++) {
    x = t.x; y = t.y; a = t.a; base = (sl * NM + m) * HE1;
    EMX[base] = x; EMY[base] = y; EMC[base] = M_cos(a); EMS[base] = M_sin(a);
    dead = 9999; mine = 9999;
    for (k = 1; k <= HE; k++) {
      if (m === 0) { mv = t.mv; tr = k <= 15 ? t.tr : 0; }
      else if (k <= MN1[m]) { mv = MM1[m]; tr = MT1[m]; } else { mv = MM2[m]; tr = 0; }
      tankStep(x, y, a, mv, tr); x = SX; y = SY; a = SA; c = SC; s = SS;
      EMX[base + k] = x; EMY[base + k] = y; EMC[base + k] = c; EMS[base + k] = s;
      for (j = 0; j < nth; j++) {
        if (k < ETK0[j] || k > ETK1[j]) continue;
        dx = ETX[j * HE1 + k] - x; dy = ETY[j * HE1 + k] - y;
        if (dx * dx + dy * dy > 900) continue;
        d = obbDist(ETX[j * HE1 + k], ETY[j * HE1 + k], x, y, c, s);
        if (d <= ETR[j]) { if (ETOWN[j]) { if (k < mine) mine = k; } else if (k < dead) dead = k; }
      }
      if (mine < 9999 || dead < 9999) break;
    }
    // (entries after the death tick are never read)
    EMDEAD[sl * NM + m] = dead < mine ? dead : mine;
    EMMINE[sl * NM + m] = mine;
    var w = 1;
    if (m === 0) w = 3 + M_min(3, t.steady / 20);
    else if (m === 1 && still) w = 0;
    if (mine < 9999) w = 0;   // already covered by one of my bullets
    EMW[sl * NM + m] = w; wsum += w;
  }
  SLOTW[sl] = wsum;
  // bounding boxes of the escape poses per tick (for fast rejection in shot evaluation)
  var bb = sl * HE1, x0, x1, y0, y1, gx0 = 1e9, gx1 = -1e9, gy0 = 1e9, gy1 = -1e9;
  for (k = 1; k <= HE; k++) {
    x0 = 1e9; x1 = -1e9; y0 = 1e9; y1 = -1e9;
    for (m = 0; m < nm; m++) {
      if (k >= EMDEAD[sl * NM + m] || EMW[sl * NM + m] === 0) continue;
      base = (sl * NM + m) * HE1 + k;
      x = EMX[base]; y = EMY[base];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    BBX0[bb + k] = x0 - 28; BBX1[bb + k] = x1 + 28; BBY0[bb + k] = y0 - 28; BBY1[bb + k] = y1 + 28;
    if (x0 - 28 < gx0) gx0 = x0 - 28; if (x1 + 28 > gx1) gx1 = x1 + 28; if (y0 - 28 < gy0) gy0 = y0 - 28; if (y1 + 28 > gy1) gy1 = y1 + 28;
  }
  if (EMDEAD[sl * NM] > HE && EMW[sl * NM] > 0) {
    // long-shot continuation (up to tick 150)
    base = sl * NM * HE1 + HE;
    x = EMX[base] + (EMX[base] - EMX[base - 1]) * 60; y = EMY[base] + (EMY[base] - EMY[base - 1]) * 60;
    if (x - 14 < gx0) gx0 = x - 14; if (x + 14 > gx1) gx1 = x + 14; if (y - 14 < gy0) gy0 = y - 14; if (y + 14 > gy1) gy1 = y + 14;
  }
  GBX0[sl] = gx0; GBX1[sl] = gx1; GBY0[sl] = gy0; GBY1[sl] = gy1;
}

// ---------------- shot evaluation ----------------
var RV_FRAC = 0, RV_SLOT = -1, RV_TICK = 0, RV_SELF = 0, RV_BOUNCE = 0, RV_CONT = false, RV_BAD = false, RV_V = 0;
var RMASK = new Int32Array(8), RTICK = new Int32Array(8), RVAL = new Float64Array(8);
var TARGET = null, TARGET_SLOT = -1;
// evaluates a bullet fired from a tank centred at (ox,oy) with heading th
function evalRay(ox, oy, th, maxT, accumulate) {
  var c = M_cos(th), s = M_sin(th);
  var mx = ox + c * MUZ, my = oy + s * MUZ;
  RV_FRAC = 0; RV_SLOT = -1; RV_TICK = 0; RV_SELF = 0; RV_BOUNCE = 0; RV_CONT = false; RV_BAD = false; RV_V = 0;
  if (inBoxes(INF_B, mx, my) || rayBox(INF_0, ox, oy, c * MUZ, s * MUZ, 1) >= 0) { RV_BAD = true; return 0; }
  tracePoly(INF_B, mx, my, c * BSTEP, s * BSTEP, maxT, 9999);
  var si, k, k0, k1, bx, by, tt, sl, dx, dy, m, base, mb, d, e, t0, xa, ya, xb, yb, lox, hix, loy, hiy, act, sx, sy, sdx, sdy;
  if (!accumulate) for (sl = 0; sl < NSLOT; sl++) { RMASK[sl] = 0; RTICK[sl] = 0; RVAL[sl] = 0; }
  var selfR = TRAD + BR + 1, selfR2 = selfR * selfR;
  for (si = 0; si < SGN; si++) {
    t0 = SGT[si];
    k0 = M_ceil(t0); if (k0 < 1) k0 = 1;
    k1 = si + 1 < SGN ? M_ceil(SGT[si + 1]) - 1 : maxT;
    if (k1 > maxT) k1 = maxT;
    if (k0 > k1) continue;
    sx = SGX[si]; sy = SGY[si]; sdx = SGDX[si]; sdy = SGDY[si];
    xa = sx + sdx * (k0 - t0); ya = sy + sdy * (k0 - t0); xb = sx + sdx * (k1 - t0); yb = sy + sdy * (k1 - t0);
    if (xa < xb) { lox = xa; hix = xb; } else { lox = xb; hix = xa; }
    if (ya < yb) { loy = ya; hiy = yb; } else { loy = yb; hiy = ya; }
    act = 0;
    if (k1 > IMM && !RV_SELF && lox < ox + selfR && hix > ox - selfR && loy < oy + selfR && hiy > oy - selfR) act = 1;
    for (sl = 0; sl < NSLOT; sl++) {
      if (lox < GBX1[sl] && hix > GBX0[sl] && loy < GBY1[sl] && hiy > GBY0[sl]) act |= (2 << sl);
    }
    if (!act) continue;
    for (k = k0; k <= k1; k++) {
      tt = k - t0;
      bx = sx + sdx * tt; by = sy + sdy * tt;
      if ((act & 1) && k > IMM && !RV_SELF) {
        dx = bx - ox; dy = by - oy;
        if (dx * dx + dy * dy < selfR2 && obbDist(bx, by, ox, oy, c, s) <= BR + 1) RV_SELF = k;
      }
      for (sl = 0; sl < NSLOT; sl++) {
        if (!(act & (2 << sl))) continue;
        if (k <= HE) {
          mb = sl * HE1 + k;
          if (bx < BBX0[mb] || bx > BBX1[mb] || by < BBY0[mb] || by > BBY1[mb]) continue;
          mb = sl * NM;
          for (m = 0; m < NM; m++) {
            if (RMASK[sl] & (1 << m)) continue;
            if (k >= EMDEAD[mb + m] || EMW[mb + m] === 0) continue;
            base = (mb + m) * HE1 + k;
            dx = bx - EMX[base]; dy = by - EMY[base];
            if (dx * dx + dy * dy > 780) continue;
            d = obbDist(bx, by, EMX[base], EMY[base], EMC[base], EMS[base]);
            if (d <= BR - 0.3) {
              RMASK[sl] |= (1 << m); RVAL[sl] += EMW[mb + m];
              if (!RTICK[sl]) { RTICK[sl] = k; if (si > RV_BOUNCE) RV_BOUNCE = si; }
            }
          }
        } else if (!(RMASK[sl] & 1) && EMDEAD[sl * NM] > HE && EMW[sl * NM] > 0) {
          // long shot: linear continuation of the "keeps doing what it does" trajectory
          base = sl * NM * HE1 + HE;
          dx = bx - (EMX[base] + (EMX[base] - EMX[base - 1]) * (k - HE)); dy = by - (EMY[base] + (EMY[base] - EMY[base - 1]) * (k - HE));
          if (dx * dx + dy * dy < 150) { RMASK[sl] |= 1; RVAL[sl] += EMW[sl * NM] * 0.5; if (!RTICK[sl]) { RTICK[sl] = k; if (si > RV_BOUNCE) RV_BOUNCE = si; } }
        }
      }
    }
  }
  var best = 0;
  for (sl = 0; sl < NSLOT; sl++) {
    if (SLOTW[sl] <= 0) continue;
    var fr = RVAL[sl] / SLOTW[sl];
    e = SLOTS[sl];
    var pr = fr * (e.shield ? 0.6 : 1) * (e.inv ? 0.3 : 1) * (sl === TARGET_SLOT ? 1 : 0.85);
    if (pr > best) { best = pr; RV_FRAC = fr; RV_SLOT = sl; RV_TICK = RTICK[sl]; RV_CONT = (RMASK[sl] & 1) !== 0; RV_V = RVAL[sl]; }
  }
  return best;
}

// ---------------- planner ----------------
var H = 64, H1 = 65;
var MAXTH = 128;
var THX = null, THY = null, TH_R = null, TH_K0 = null, TH_K1 = null, TH_W = null, VSEEN = null, TH_N = 0;
var MAXC = 128;
var C_TYPE = new Int8Array(MAXC), C_N1 = new Int16Array(MAXC), C_M1 = new Float64Array(MAXC), C_T1 = new Float64Array(MAXC), C_M2 = new Float64Array(MAXC), C_T2 = new Float64Array(MAXC), C_PH = new Float64Array(MAXC), C_GX = new Float64Array(MAXC), C_GY = new Float64Array(MAXC);
var BIN_N = new Int32Array(9), BIN_S = new Int32Array(9), C_BIN = new Int8Array(MAXC);
var C_SC = new Float64Array(MAXC), C_FM = new Float64Array(MAXC), C_FT = new Float64Array(MAXC), C_HIT = new Int32Array(MAXC), C_CLR = new Float64Array(MAXC);
var NCAND = 0, NSTATIC = 0;
function addOL(n1, m1, t1, m2, t2) { var i = NCAND++; C_TYPE[i] = 0; C_N1[i] = n1; C_M1[i] = m1; C_T1[i] = t1; C_M2[i] = m2; C_T2[i] = t2; return i; }
function addHead(type, phi, mv) { var i = NCAND++; C_TYPE[i] = type; C_PH[i] = phi; C_M1[i] = mv; return i; }
function addPoint(gx, gy) { var i = NCAND++; C_TYPE[i] = 2; C_GX[i] = gx; C_GY[i] = gy; return i; }
function buildStatic() {
  NCAND = 1;   // slot 0 = continuation of the previous plan
  var m, t, n;
  var ms = [1, -1, 0], ts = [0, 1, -1];
  for (m = 0; m < 3; m++) for (t = 0; t < 3; t++) addOL(999, ms[m], ts[t], ms[m], ts[t]);
  var ns = [7, 14, 21, 28];
  for (n = 0; n < 4; n++) for (m = 0; m < 2; m++) for (t = 1; t < 3; t++) addOL(ns[n], ms[m], ts[t], ms[m], 0);
  var ns2 = [9, 18, 27];
  for (n = 0; n < 3; n++) for (m = 0; m < 2; m++) for (t = 1; t < 3; t++) addOL(ns2[n], 0, ts[t], ms[m], 0);
  var ns3 = [8, 16, 26];
  for (n = 0; n < 3; n++) for (m = 0; m < 2; m++) addOL(ns3[n], ms[m], 0, 0, 0);
  NSTATIC = NCAND;
}
var EV_FM = 0, EV_FT = 0, EV_HIT = 0, EV_CLR = 0, EV_X = 0, EV_Y = 0, EV_A = 0;
var G = { aimOn: false, aimTh: 0, aimW: 0, navOn: false, navX: 0, navY: 0, navRemain: 0, navPref: 0, navW: 1, retreat: false };
var MINES = [];
var OV_ON = false, OV_M = 0, OV_T = 0;
var LASTC = { type: -1, n1: 0, m1: 0, t1: 0, m2: 0, t2: 0, ph: 0, gx: 0, gy: 0 };
var MYCD = 0, MYAMMO = 5, MYREGEN = 0, MYSHIELD = false;
var MIS = [];       // incoming missiles treated as hard threats
var FD_S = 20, FD_MAX = 48, FD_N = 0, FDX = new Float64Array(FD_MAX * FD_S), FDY = new Float64Array(FD_MAX * FD_S);
// bullets that will still be flying around my neighbourhood after the planning horizon
function collectFuture(cx, cy) {
  var n = 0, i, t, p, off, s, k, dx, dy, near, lim = H * VF + 70, base;
  for (i = 0; i < TRKL.length && n < FD_MAX; i++) {
    t = TRKL[i]; p = t.p; off = TICK - t.t0;
    if (t.n - off <= H + 3) continue;
    near = false; base = n * FD_S;
    for (s = 0; s < FD_S; s++) {
      k = off + H + 3 * (s + 1);
      if (k > t.n) { FDX[base + s] = 1e9; FDY[base + s] = 1e9; continue; }
      dx = p[k] - cx; dy = p[TLEN + k] - cy;
      FDX[base + s] = p[k]; FDY[base + s] = p[TLEN + k];
      if (dx * dx + dy * dy < lim * lim) near = true;
    }
    if (near) n++;
  }
  FD_N = n;
}
function futureDanger(x, y) {
  var pen = 0, j, s, dx, dy, r2 = P.futR * P.futR, base;
  for (j = 0; j < FD_N; j++) {
    base = j * FD_S;
    for (s = 0; s < FD_S; s++) {
      dx = FDX[base + s] - x; dy = FDY[base + s] - y;
      if (dx * dx + dy * dy < r2) { pen += 1 - 0.03 * s; break; }
    }
  }
  return pen;
}
var LASERS = [];    // enemies holding a laser
var K_S1 = 10, K_S2 = 24, AM_ON = false, HIDE_T = 0, WALL_F = 1, AGGR = 0;

// where a homing missile at (px,py) steers when its target at (tx,ty) is hidden: next cell centre on the maze path
var MWX = 0, MWY = 0;
function missileWaypoint(px, py, tx, ty) {
  var mc = cellOf(px, py), tc = cellOf(tx, ty), d0 = CD[mc * NC + tc], nb = -1;
  if (d0 > 0) {
    if (COPEN[mc * 4] && CD[(mc - COLS) * NC + tc] === d0 - 1) nb = mc - COLS;
    else if (COPEN[mc * 4 + 1] && CD[(mc + 1) * NC + tc] === d0 - 1) nb = mc + 1;
    else if (COPEN[mc * 4 + 2] && CD[(mc + COLS) * NC + tc] === d0 - 1) nb = mc + COLS;
    else if (COPEN[mc * 4 + 3] && CD[(mc - 1) * NC + tc] === d0 - 1) nb = mc - 1;
  }
  if (nb < 0) { MWX = tx; MWY = ty; return; }
  MWX = (nb % COLS + 0.5) * CELL; MWY = (((nb / COLS) | 0) + 0.5) * CELL;
}
// predicted track of a missile hunting a (stationary) target at (tx,ty)
var MPN = 150, MPX = new Float64Array(MPN + 1), MPY = new Float64Array(MPN + 1), MP_LOS = -1, MP_HIT = -1;
function missileTrack(ms, tx, ty) {
  var x = ms.x, y = ms.y, a = M_atan2(ms.vy, ms.vx), k, d, dx, dy, los = false;
  MP_LOS = -1; MP_HIT = -1;
  MPX[0] = x; MPY[0] = y;
  for (k = 1; k <= MPN; k++) {
    if (!los && (k % 2) === 1) { los = rayBox(INF_0, x, y, tx - x, ty - y, 1) < 0; if (los) MP_LOS = k - 1; }
    if (los) d = angDiff(M_atan2(ty - y, tx - x), a);
    else { missileWaypoint(x, y, tx, ty); d = angDiff(M_atan2(MWY - y, MWX - x), a); }
    if (d > MTURN) d = MTURN; else if (d < -MTURN) d = -MTURN;
    a += d; dx = M_cos(a) * MSPD; dy = M_sin(a) * MSPD;
    x += dx; y += dy;
    if (inBoxes(INF_M, x, y)) { if (!inBoxes(INF_M, x - dx, y)) x -= dx; else if (!inBoxes(INF_M, x, y - dy)) y -= dy; else { x -= dx; y -= dy; } }
    MPX[k] = x; MPY[k] = y;
    if (MP_HIT < 0 && (x - tx) * (x - tx) + (y - ty) * (y - ty) < 26 * 26) { MP_HIT = k; }
  }
}

// duel model: at close range the first accurate shot wins.  Compares (measured from now) the time until
// my bullet can land on an enemy with the time until that enemy can fire at me.  (>0 = bad for me)
function duelTerm(x, y, a, k) {
  var pen = 0, sl, e, base, dx, dy, d2, d, brg, tm, te, f, adv, close, w;
  var dk = P.dkz, dk2 = dk * dk;
  for (sl = 0; sl < NSLOT; sl++) {
    if (k >= EMDEAD[sl * NM]) continue;
    e = SLOTS[sl]; base = sl * NM * HE1 + k;
    dx = EMX[base] - x; dy = EMY[base] - y; d2 = dx * dx + dy * dy;
    if (d2 > dk2) continue;
    if (rayBox(INF_B, x, y, dx, dy, 1) >= 0) continue;
    d = M_sqrt(d2); brg = M_atan2(dy, dx);
    f = (d - 46) / BSTEP; if (f < 0) f = 0;
    w = MYCD > k ? MYCD - k : 0;
    if (MYAMMO < 1 && MYREGEN - k > w) w = MYREGEN - k;
    tm = k + M_abs(angDiff(brg, a)) / WT + w + f;
    if (e.shield) tm += 22;
    te = M_abs(angDiff(brg + PI, e.a)) / WT;
    if (e.cd > te) te = e.cd;
    if (e.ammo < 1 && e.weapon !== "rapid" && e.regen > te) te = e.regen;
    adv = te - tm;
    close = 1 - d / dk;
    if (adv > 2) pen -= P.duelBonus * close * (adv > 12 ? 1 : adv / 12);
    else pen += P.duelW * (0.25 + close) * (adv < -10 ? 1 : (2 - adv) / 12) * (MYSHIELD ? 0.4 : 1) * (1 - 0.92 * AGGR);
  }
  return pen;
}

function evalCand(i, x, y, a) {
  var type = C_TYPE[i], n1 = C_N1[i], m1 = C_M1[i], t1 = C_T1[i], m2 = C_M2[i], t2 = C_T2[i], ph = C_PH[i], gx = C_GX[i], gy = C_GY[i];
  var hitK = 0, minClr = 99, vpen = 0, alignK = -1, mv = 0, tr = 0, d, k, j, c, s, dx, dy, q, u, v, dist, w;
  var nav = 0, pen = 0, hm = P.hitMargin, vm = P.vMargin;
  var aimOn = G.aimOn, aimTh = G.aimTh;
  var nmis = MIS.length, mxs = 0, mys = 0, mas = 0, mhit = 0, mlos = false;
  if (nmis) { mxs = MIS[0].x; mys = MIS[0].y; mas = MIS[0].a; }
  for (k = 1; k <= H; k++) {
    if (type === 0) { if (k <= n1) { mv = m1; tr = t1; } else { mv = m2; tr = t2; } }
    else if (type === 2) {
      dx = gx - x; dy = gy - y; q = dx * dx + dy * dy;
      if (q < 36) { mv = 0; tr = 0; }
      else {
        d = angDiff(M_atan2(dy, dx), a);
        if ((d > 2.0 || d < -2.0) && q < 14400) { d = d > 0 ? d - PI : d + PI; tr = d / WT; mv = (d < 0.7 && d > -0.7) ? -1 : -0.2; }
        else { tr = d / WT; mv = (d < 0.7 && d > -0.7) ? 1 : ((d < 1.3 && d > -1.3) ? 0.5 : 0.1); }
        if (tr > 1) tr = 1; else if (tr < -1) tr = -1;
      }
    } else { d = angDiff(ph, a); tr = d / WT; if (tr > 1) tr = 1; else if (tr < -1) tr = -1; mv = m1; }
    if (k === 1) { if (OV_ON) { mv = OV_M; tr = OV_T; } EV_FM = mv; EV_FT = tr; }
    tankStep(x, y, a, mv, tr); x = SX; y = SY; a = SA; c = SC; s = SS;
    for (j = 0; j < TH_N; j++) {
      if (k < TH_K0[j] || k > TH_K1[j]) continue;
      dx = THX[j * H1 + k] - x; dy = THY[j * H1 + k] - y;
      q = dx * dx + dy * dy;
      if (q > 1300) continue;
      u = dx * c + dy * s; if (u < 0) u = -u; u -= HL;
      v = dy * c - dx * s; if (v < 0) v = -v; v -= HW;
      if (u <= 0) dist = v <= 0 ? (u > v ? u : v) : v; else dist = v <= 0 ? u : M_sqrt(u * u + v * v);
      dist -= TH_R[j];
      w = TH_W[j];
      if (w === 0) { if (dist <= hm) { hitK = k; break; } if (dist < minClr) minClr = dist; }
      else if (dist <= vm && VSEEN[j] !== i) { VSEEN[j] = i; vpen += w * (k <= 24 ? 1 : 1 - 0.7 * (k - 24) / (H - 24)); }
    }
    if (hitK) break;
    if (nmis && !mhit) {
      // homing missile chasing me: follows cell centres until it sees me, then flies straight at me
      if (!mlos && (k % 3) === 1) mlos = rayBox(INF_0, mxs, mys, x - mxs, y - mys, 1) < 0;
      if (mlos) d = angDiff(M_atan2(y - mys, x - mxs), mas);
      else { missileWaypoint(mxs, mys, x, y); d = angDiff(M_atan2(MWY - mys, MWX - mxs), mas); }
      if (d > MTURN) d = MTURN; else if (d < -MTURN) d = -MTURN;
      mas += d; dx = M_cos(mas) * MSPD; dy = M_sin(mas) * MSPD;
      mxs += dx; mys += dy;
      if (inBoxes(INF_M, mxs, mys)) { if (!inBoxes(INF_M, mxs - dx, mys)) mxs -= dx; else if (!inBoxes(INF_M, mxs, mys - dy)) mys -= dy; else { mxs -= dx; mys -= dy; } }
      dx = mxs - x; dy = mys - y;
      if (dx * dx + dy * dy < 1100 && obbDist(mxs, mys, x, y, c, s) <= MRAD + 1.5) mhit = k;
    }
    if ((k & 3) === 0 && MINES.length) {
      for (j = 0; j < MINES.length; j++) {
        var mn = MINES[j];
        dx = mn.x - x; dy = mn.y - y;
        if (dx * dx + dy * dy > 8100 || mn.grace) continue;
        dist = obbDist(mn.x, mn.y, x, y, c, s);
        if (dist < 29 && k >= mn.armK) { hitK = k; break; }
        if (dist < 64) pen += 5;
      }
      if (hitK) break;
    }
    if (aimOn && alignK < 0) { d = angDiff(aimTh, a); if (d < 0.02 && d > -0.02) alignK = k; }
    if (k === K_S1 || k === K_S2 || k === H) {
      if (G.navOn) {
        dx = G.navX - x; dy = G.navY - y; d = M_sqrt(dx * dx + dy * dy) + G.navRemain;
        if (d > G.navPref) d = d - G.navPref; else d = (G.navPref - d) * (G.retreat ? 1.0 : 0.3);
        nav += d * (k === K_S1 ? 0.25 : (k === K_S2 ? 0.35 : 0.4));
      }
      if (k !== H) {
        pen += duelTerm(x, y, a, k) * (k === K_S1 ? 0.6 : 0.4);
        for (j = 0; j < LASERS.length; j++) {
          var lz = LASERS[j];
          if (rayBox(INF_0, x, y, lz.x - x, lz.y - y, 1) < 0) pen += P.laserW * 0.5 * (MYSHIELD ? 0.3 : 1);
        }
      }
      if (P.wallW > 0 && k !== K_S1) { d = wallDist(x, y); if (d < P.wallD) pen += P.wallW * (P.wallD - d) / P.wallD * WALL_F; }
      if (k !== K_S2) for (j = 0; j < ENL.length; j++) {
        dx = ENL[j].x - x; dy = ENL[j].y - y; q = dx * dx + dy * dy;
        if (q < 3600) pen += (60 - M_sqrt(q)) * 3;
      }
    }
  }
  EV_HIT = hitK; EV_CLR = minClr; EV_X = x; EV_Y = y; EV_A = a;
  if (hitK) return -1e6 + hitK * 2000 - vpen;
  var sc = -vpen - pen - nav * G.navW;
  if (mhit && !(AM_ON && alignK >= 0 && alignK + MYCD + 4 < mhit)) sc -= 5000 - mhit * 60;
  if (minClr < 6) sc -= (6 - minClr) * P.clrW;
  if (P.futW > 0 && FD_N > 0) sc -= P.futW * futureDanger(x, y);
  if (aimOn) sc -= G.aimW * (alignK < 0 ? H + 20 * M_abs(angDiff(aimTh, a)) : alignK);
  return sc;
}

// distance from (x,y) to the nearest wall rectangle (looks only at walls near the cell; capped at 60)
function wallDist(x, y) {
  var list = cellWalls[cellOf(x, y)], best = 3600, i, w, dx, dy, d;
  for (i = 0; i < list.length; i++) {
    w = list[i];
    dx = x < WX1[w] ? WX1[w] - x : (x > WX2[w] ? x - WX2[w] : 0);
    dy = y < WY1[w] ? WY1[w] - y : (y > WY2[w] ? y - WY2[w] : 0);
    d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return M_sqrt(best);
}

// ---------------- emergency tree search ----------------
// When every regular maneuver gets hit: depth-3 search over all 9 controls per stage.
var EM_L = [10, 14, 24], EM_CM = [1, 1, 1, -1, -1, -1, 0, 0, 0], EM_CT = [0, 1, -1, 0, 1, -1, 0, 1, -1];
var EM_SCORE = -1e18, EM_M = 0, EM_T = 0, EM_HIT = 0, EM_NODES = 0, EM_PM = 0, EM_PT = 0, EM_DONE = false, EM_FULL = false, EM_C0 = 0;
var EM_CNT = new Int32Array(9), EM_BCLR = new Float64Array(9), EM_LATE = new Int32Array(9);
function emNode(x, y, a, k0, depth, minClr, vpen, fm, ft) {
  var L = EM_L[depth], ci, k, kk, j, mv, tr, c, s, dx, dy, q, u, v, dist, w, hit, cx, cy, ca, clr, vp, sc;
  var hm = P.hitMargin, vm = P.vMargin;
  for (ci = 0; ci < 9 && !EM_DONE; ci++) {
    mv = EM_CM[ci]; tr = EM_CT[ci];
    cx = x; cy = y; ca = a; clr = minClr; vp = vpen; hit = 0;
    for (k = 1; k <= L; k++) {
      kk = k0 + k;
      tankStep(cx, cy, ca, mv, tr); cx = SX; cy = SY; ca = SA; c = SC; s = SS;
      for (j = 0; j < TH_N; j++) {
        if (kk < TH_K0[j] || kk > TH_K1[j]) continue;
        dx = THX[j * H1 + kk] - cx; dy = THY[j * H1 + kk] - cy;
        q = dx * dx + dy * dy;
        if (q > 1300) continue;
        u = dx * c + dy * s; if (u < 0) u = -u; u -= HL;
        v = dy * c - dx * s; if (v < 0) v = -v; v -= HW;
        if (u <= 0) dist = v <= 0 ? (u > v ? u : v) : v; else dist = v <= 0 ? u : M_sqrt(u * u + v * v);
        dist -= TH_R[j];
        w = TH_W[j];
        if (w === 0) { if (dist <= hm) { hit = kk; break; } if (dist < clr) clr = dist; }
        else if (dist <= vm) vp += w * 0.05;
      }
      if (hit) break;
      if ((kk & 3) === 0 && MINES.length) {
        for (j = 0; j < MINES.length; j++) {
          var mn = MINES[j];
          if (mn.grace) continue;
          dx = mn.x - cx; dy = mn.y - cy;
          if (dx * dx + dy * dy > 8100) continue;
          if (obbDist(mn.x, mn.y, cx, cy, c, s) < 29 && kk >= mn.armK) { hit = kk; break; }
        }
        if (hit) break;
      }
    }
    EM_NODES++;
    if (depth === 0) { fm = mv; ft = tr; EM_C0 = ci; }
    if (hit) {
      if (hit > EM_LATE[EM_C0]) EM_LATE[EM_C0] = hit;
      sc = hit * 100 - (fm === EM_PM && ft === EM_PT ? 0 : 3);
      if (sc > EM_SCORE) { EM_SCORE = sc; EM_M = fm; EM_T = ft; EM_HIT = hit; }
    } else if (depth === 2) {
      EM_CNT[EM_C0]++; if (clr > EM_BCLR[EM_C0]) EM_BCLR[EM_C0] = clr;
      sc = 1e6 + (clr > 8 ? 8 : clr) * 60 - vp - (fm === EM_PM && ft === EM_PT ? 0 : 25);
      if (sc > EM_SCORE) { EM_SCORE = sc; EM_M = fm; EM_T = ft; EM_HIT = 0; if (!EM_FULL && clr >= 6 && vp < 30) EM_DONE = true; }
    } else emNode(cx, cy, ca, k0 + L, depth + 1, clr, vp, fm, ft);
  }
}

// ---------------- navigation helpers ----------------
function fatFree(x0, y0, x1, y1) { return rayBox(INF_NAV, x0, y0, x1 - x0, y1 - y0, 1) < 0; }
function losFree(x0, y0, x1, y1) { return rayBox(INF_B, x0, y0, x1 - x0, y1 - y0, 1) < 0; }
function pathDist(x0, y0, x1, y1) {
  var e = M_sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
  if (fatFree(x0, y0, x1, y1)) return e;
  var d = CD[cellOf(x0, y0) * NC + cellOf(x1, y1)];
  if (d < 0) return 99999;
  d = d * CELL;
  return d > e * 1.15 ? d : e * 1.15;
}
var WPX = 0, WPY = 0, WPR = 0;
function waypoint(px, py, gx, gy) {
  if (fatFree(px, py, gx, gy)) { WPX = gx; WPY = gy; WPR = 0; return; }
  var mc = cellOf(px, py), gc = cellOf(gx, gy), md = CD[mc * NC + gc];
  if (md <= 0) { WPX = gx; WPY = gy; WPR = 0; return; }
  var best = 1e9, bc = -1, c, d, cx, cy, cost;
  for (c = 0; c < NC; c++) {
    d = CD[c * NC + gc];
    if (d < 0 || d >= md) continue;
    cx = (c % COLS + 0.5) * CELL; cy = (((c / COLS) | 0) + 0.5) * CELL;
    cost = M_sqrt((cx - px) * (cx - px) + (cy - py) * (cy - py)) + d * CELL;
    if (cost >= best) continue;
    if (!fatFree(px, py, cx, cy)) continue;
    best = cost; bc = c;
  }
  if (bc < 0) {
    var nb = -1, dir;
    for (dir = 0; dir < 4; dir++) {
      if (!COPEN[mc * 4 + dir]) continue;
      c = dir === 0 ? mc - COLS : (dir === 1 ? mc + 1 : (dir === 2 ? mc + COLS : mc - 1));
      if (CD[c * NC + gc] === md - 1) { nb = c; break; }
    }
    if (nb < 0) { WPX = gx; WPY = gy; WPR = 0; return; }
    WPX = (nb % COLS + 0.5) * CELL; WPY = (((nb / COLS) | 0) + 0.5) * CELL; WPR = (md - 1) * CELL;
    return;
  }
  WPX = (bc % COLS + 0.5) * CELL; WPY = (((bc / COLS) | 0) + 0.5) * CELL; WPR = CD[bc * NC + gc] * CELL;
}

// ---------------- anticipated threats ----------------
function addVirtual(e, me) {
  // anticipated shots of enemy e along its "keeps doing what it does" trajectory
  if (e.slot < 0 || TH_N >= MAXTH) return;
  if (e.ammo <= 0 && e.regen > 20 && e.weapon !== "rapid") return;
  var sl = e.slot, base0 = sl * NM * HE1, dead = EMDEAD[sl * NM];
  var j0 = e.cd > 1 ? e.cd : 1;
  if (e.ammo <= 0 && e.regen > j0) j0 = e.regen;
  var bearing = M_atan2(me.y - e.y, me.x - e.x);
  for (var j = j0, cnt = 0; j <= j0 + 20 && j < H - 6 && TH_N < MAXTH && cnt < 5; j += 5, cnt++) {
    if (j >= dead) break;
    // shot fired during step j: at index j the bullet has made one move from the muzzle of pose j
    var x = EMX[base0 + j], y = EMY[base0 + j], c = EMC[base0 + j], s = EMS[base0 + j];
    var mx = x + c * MUZ, my = y + s * MUZ;
    if (inBoxes(INF_B, mx, my)) continue;
    var off = M_abs(angDiff(M_atan2(s, c), bearing));
    var n = H - j + 1;
    tracePoly(INF_B, mx, my, c * BSTEP, s * BSTEP, n, 3);
    var tn = TH_N, b = tn * H1 + j - 1, si = 0, k, tt, near = false;
    for (k = 1; k <= n; k++) {
      while (si + 1 < SGN && SGT[si + 1] <= k) si++;
      if (k > SGEND) { n = k - 1; break; }
      tt = k - SGT[si];
      var bx = SGX[si] + SGDX[si] * tt, by = SGY[si] + SGDY[si] * tt;
      THX[b + k] = bx; THY[b + k] = by;
      var dx = bx - me.x, dy = by - me.y, lim = (j + k) * VF + 45;
      if (dx * dx + dy * dy < lim * lim) near = true;
    }
    if (!near || n < 1) continue;
    TH_R[tn] = BR; TH_K0[tn] = j; TH_K1[tn] = j + n - 1;
    TH_W[tn] = P.vWeight * M_exp(-(j - j0) / 14) * (off < 0.6 ? 1 : 0.6);
    TH_N++;
  }
}
// flying frag grenade: the body (contact = point-blank burst) and the predicted fragment ring
function addBomb(b, me) {
  var fuse = M_round(b.fuseLeft / DT);
  if (fuse < 0) fuse = 0;
  var dx = b.x - me.x, dy = b.y - me.y;
  if (dx * dx + dy * dy > 520 * 520) return;
  tracePoly(inflated(BOMB_R), b.x, b.y, b.vx * DT, b.vy * DT, fuse > 0 ? fuse : 0.001, 9999);
  var n = fuse < H ? fuse : H, si = 0, k, tt, tn, base;
  var own = b.owner === MYID;
  if (!own && TH_N < MAXTH && n >= 1) {
    tn = TH_N; base = tn * H1;
    for (k = 0; k <= n; k++) {
      while (si + 1 < SGN && SGT[si + 1] <= k) si++;
      tt = k - SGT[si];
      THX[base + k] = SGX[si] + SGDX[si] * tt; THY[base + k] = SGY[si] + SGDY[si] * tt;
    }
    TH_R[tn] = BOMB_R + 2; TH_K0[tn] = 1; TH_K1[tn] = n; TH_W[tn] = 0; TH_N++;
  }
  if (fuse >= H - 2) return;
  // explosion point
  si = SGN - 1; tt = fuse - SGT[si];
  var ex = SGX[si] + SGDX[si] * tt, ey = SGY[si] + SGDY[si] * tt;
  var A = inflated(FRAG_R), nd = 24, i;
  for (i = 0; i < nd && TH_N < MAXTH; i++) {
    var ang = i * TAU / nd, c = M_cos(ang), s = M_sin(ang);
    // only the pieces that fly roughly toward where I can be matter
    var tx = me.x - ex, ty = me.y - ey, tl = M_sqrt(tx * tx + ty * ty);
    if (tl > 60 && (tx * c + ty * s) / tl < 0.3) continue;
    var life = FRAG_LIFE; if (fuse + life > H) life = H - fuse;
    if (life < 1) break;
    tracePoly(A, ex, ey, c * FRAG_STEP, s * FRAG_STEP, life, 3);
    tn = TH_N; base = tn * H1 + fuse; si = 0;
    for (k = 1; k <= life; k++) {
      while (si + 1 < SGN && SGT[si + 1] <= k) si++;
      if (k > SGEND) { life = k - 1; break; }
      tt = k - SGT[si];
      THX[base + k] = SGX[si] + SGDX[si] * tt; THY[base + k] = SGY[si] + SGDY[si] * tt;
    }
    if (life < 1) continue;
    TH_R[tn] = FRAG_R + 3; TH_K0[tn] = fuse + 1 + (own ? FRAG_IMM : 0); TH_K1[tn] = fuse + life; TH_W[tn] = 170;
    if (TH_K0[tn] > TH_K1[tn]) continue;
    TH_N++;
  }
}

// ---------------- countdown warm-up ----------------
// The countdown calls are ignored by the engine, so they are used to run every hot code path once
// (with made-up bullets) and get it compiled before the first real shot is in the air.
var WARM_ID = -1000;
function warmState(state) {
  var me = state.me, fake = [], i, a, d;
  for (i = 0; i < 7; i++) {
    a = (state.tick * 0.37 + i * 0.9) % TAU; d = 60 + ((state.tick * 13 + i * 29) % 90);
    var bx = me.x + M_cos(a) * d, by = me.y + M_sin(a) * d;
    if (bx < 12 || by < 12 || bx > MW - 12 || by > MH - 12 || inBoxes(INF_B, bx, by)) continue;
    var va = a + PI + ((i % 3) - 1) * 0.25;
    fake.push({ id: WARM_ID--, owner: -99, kind: i === 6 ? "frag" : "bullet", x: bx, y: by, vx: M_cos(va) * 290, vy: M_sin(va) * 290, radius: i === 6 ? FRAG_R : BR, timeLeft: i === 6 ? 1.0 : 4.0 });
  }
  return { tick: state.tick, bullets: fake };
}
function warmExtra(state, x, y, a, bestI, fm, ft) {
  var i, e = ENL.length ? ENL[0] : null;
  evalRay(x, y, a, 150, false);
  FA[0] = a; shotSafe(x, y, 1, bestI, x, y, a, fm, ft, false);
  EM_SCORE = -1e18; EM_NODES = 0; EM_DONE = false; EM_HIT = 0; EM_FULL = (state.tick % 9) === 0;
  for (i = 0; i < 9; i++) { EM_CNT[i] = 0; EM_BCLR[i] = 0; EM_LATE[i] = 0; }
  emNode(x, y, a, 0, 0, 99, 0, 0, 0);
  laserScan(x, y, a);
  if (e) {
    missileTrack({ x: e.x, y: e.y, vx: 100, vy: 50 }, x, y); missileShot(x, y, a);
    fragGood(x, y, a, e);
    var saveN = TH_N; addBomb({ x: e.x, y: e.y, vx: 150, vy: -120, fuseLeft: 0.6, owner: -99 }, state.me); TH_N = saveN;
  }
  futureDanger(x, y); wallDist(x, y);
}

// ---------------- main ----------------
var AIM = { th: 0, score: 0, tick: -99, slot: -1 };
var SWEEP_PHASE = 0;
var LAST_OUT = { move: 0, turn: 0, fire: false, useProp: false };
var PRED = null;
var OWN_MINES = {};
var SCAN = new Float64Array(512);
var FA = new Float64Array(4);

function init(info) {
  RULES = info.rules || {};
  var r = RULES;
  if (r.dt) DT = r.dt;
  if (r.tank) { HL = r.tank.length / 2; HW = r.tank.width / 2; VF = r.tank.maxSpeed * DT; VR = r.tank.maxReverseSpeed * DT; WT = r.tank.maxTurnRate * DT; TRAD = M_sqrt(HL * HL + HW * HW); }
  if (r.bullet) { BSTEP = r.bullet.speed * DT; BR = r.bullet.radius; BLIFE = M_round(r.bullet.life / DT); IMM = M_round(r.bullet.ownerImmunity / DT); MUZ = HL + BR + 1; }
  if (r.ammo) { AMAX = r.ammo.max; REGEN = M_round(r.ammo.regenSeconds / DT); CDT = M_round(r.ammo.fireCooldown / DT); }
  if (r.props && r.props.frag) { var fr = r.props.frag; FRAG_LIFE = M_round(fr.pieceLife / DT); FRAG_IMM = M_round(fr.pieceGrace / DT); FRAG_STEP = fr.pieceSpeed * DT; FRAG_R = fr.pieceRadius; FRAG_N = fr.pieces; BOMB_R = fr.radius; }
  if (r.props && r.props.homing) { MSPD = r.props.homing.speed * DT; MTURN = r.props.homing.turnRate * DT; MRAD = r.props.homing.radius; }
  COSW = M_cos(WT); SINW = M_sin(WT);
  MYID = info.you.id;
  initMap(info.map);
  H = P.H; H1 = H + 1; HE = P.HE; HE1 = HE + 1;
  THX = new Float64Array(MAXTH * H1); THY = new Float64Array(MAXTH * H1); TH_R = new Float64Array(MAXTH); TH_K0 = new Int32Array(MAXTH); TH_K1 = new Int32Array(MAXTH); TH_W = new Float64Array(MAXTH); VSEEN = new Int32Array(MAXTH);
  EMX = new Float64Array(MAXS * NM * HE1); EMY = new Float64Array(MAXS * NM * HE1); EMC = new Float64Array(MAXS * NM * HE1); EMS = new Float64Array(MAXS * NM * HE1);
  EMDEAD = new Int32Array(MAXS * NM); EMMINE = new Int32Array(MAXS * NM); EMW = new Float64Array(MAXS * NM); SLOTW = new Float64Array(MAXS);
  BBX0 = new Float64Array(MAXS * HE1); BBX1 = new Float64Array(MAXS * HE1); BBY0 = new Float64Array(MAXS * HE1); BBY1 = new Float64Array(MAXS * HE1);
  ETX = new Float64Array(ET_MAX * HE1); ETY = new Float64Array(ET_MAX * HE1); ETR = new Float64Array(ET_MAX); ETK0 = new Int32Array(ET_MAX); ETK1 = new Int32Array(ET_MAX); ETW = new Float64Array(ET_MAX); ETOWN = new Int8Array(ET_MAX);
  buildStatic();
  TRK = {}; TRKL = []; ENS = {}; ENL = [];
  READY = true;
}

function decide(state) {
  if (DEV) return decideImpl(state);
  try { return decideImpl(state); } catch (err) { return LAST_OUT; }
}

function rayScore(th, ma, maxT) {
  var sc = evalRay(SCX, SCY, th, maxT, false);
  if (sc <= 0) return 0;
  var turnT = M_abs(angDiff(th, ma)) / WT;
  sc = sc / (1 + turnT / 25) * (1 - 0.25 * RV_TICK / maxT) * (RV_BOUNCE === 0 ? 1 : (RV_BOUNCE === 1 ? 0.92 : 0.8));
  if (RV_SELF) sc *= (RV_SELF < 45 ? 0.1 : 0.5);
  return sc;
}
var SCX = 0, SCY = 0;

function decideImpl(state) {
  var out = { move: 0, turn: 0, fire: false, useProp: false };
  if (!READY) return out;
  var t0 = DEV ? D_now() : 0;
  var me = state.me, tick = state.tick, i, j, e;
  TICK = tick;
  var fight = state.phase === "fight";
  updateEnemies(state);
  if (!fight && state.phase === "countdown" && (!state.bullets || state.bullets.length === 0)) updateBullets(warmState(state));
  else updateBullets(state);
  if (!me.alive) return out;
  if (DEV && PRED) {
    TEL.tchk++;
    if (M_abs(PRED.x - me.x) + M_abs(PRED.y - me.y) + M_abs(angDiff(PRED.a, me.angle)) > 1e-6 && state.phase !== "countdown") { TEL.tmis++; }
  }
  var mx = me.x, my = me.y, ma = me.angle;
  if (DEV) devObserve(state);
  MYCD = M_round(me.fireCooldown / DT); MYAMMO = me.ammo; MYREGEN = M_round(me.ammoRegenIn / DT); MYSHIELD = !!me.shield;
  var wtype = me.weapon ? me.weapon.type : null;

  // ---- time pressure: a round that times out pays nothing, so risk appetite grows as the clock runs down ----
  var tl = (RULES.round && RULES.round.timeLimit) || 75, left = tl - state.time;
  var nAl = 0; for (i = 0; i < ENL.length; i++) nAl++;
  var a0 = nAl <= 1 ? P.aggrStart1 : P.aggrStart, a1 = nAl <= 1 ? P.aggrFull1 : P.aggrFull;
  AGGR = left >= a0 ? 0 : (left <= a1 ? 1 : (a0 - left) / (a0 - a1));
  if (!fight || nAl === 0) AGGR = 0;
  // ---- enemy slots (nearest alive enemies) ----
  LASERS.length = 0;
  for (i = 0; i < ENL.length; i++) {
    e = ENL[i]; e.dist = M_sqrt((e.x - mx) * (e.x - mx) + (e.y - my) * (e.y - my)); e.pd = pathDist(mx, my, e.x, e.y);
    e.los = losFree(mx, my, e.x, e.y);
    if (e.weapon === "laser") LASERS.push(e);
  }
  ENL.sort(function (p, q) { return p.dist - q.dist; });
  NSLOT = 0; SLOTS.length = 0;
  for (i = 0; i < ENL.length && NSLOT < MAXS; i++) {
    e = ENL[i];
    if (e.dist > 760) break;
    e.slot = NSLOT; SLOTS.push(e); simSlot(NSLOT, e); NSLOT++;
  }

  // ---- target selection ----
  var tgt = null, bs = 1e9;
  for (i = 0; i < ENL.length; i++) {
    e = ENL[i];
    var sc0 = e.pd - (TARGET === e ? 120 : 0);
    if (sc0 < bs) { bs = sc0; tgt = e; }
  }
  TARGET = tgt; TARGET_SLOT = tgt ? tgt.slot : -1;

  // ---- threats ----
  TH_N = collectThreats(mx, my, H, MYID, THX, THY, TH_R, TH_K0, TH_K1, TH_W, H1, 0, 64, null);
  var nReal = TH_N;
  for (i = 0; i < NSLOT; i++) addVirtual(SLOTS[i], me);
  var bombs = state.bombs || [];
  for (i = 0; i < bombs.length; i++) addBomb(bombs[i], me);
  WALL_F = TRKL.length >= 6 ? 1 : (0.3 + TRKL.length * 0.12);
  for (i = 0; i < TH_N; i++) VSEEN[i] = -1;
  if (P.futW > 0) collectFuture(mx, my);

  // ---- mines ----
  MINES.length = 0;
  var mines = state.mines || [];
  for (i = 0; i < mines.length; i++) {
    var mn = mines[i];
    var armK = mn.armed ? 0 : M_max(0, M_round((mn.timeLeft - 28.5) / DT));
    var grace = false;
    if (mn.owner === MYID) {
      var key = "m" + mn.id;
      if (!OWN_MINES[key]) OWN_MINES[key] = { left: false };
      if (!OWN_MINES[key].left && obbDist(mn.x, mn.y, mx, my, M_cos(ma), M_sin(ma)) > 27) OWN_MINES[key].left = true;
      grace = !OWN_MINES[key].left;
    }
    MINES.push({ x: mn.x, y: mn.y, armK: armK, grace: grace });
  }

  // ---- homing missiles aimed at me ----
  MIS.length = 0;
  var missiles = state.missiles || [], amOn = false, amTh = 0, amDist = 1e9, amMis = null;
  for (i = 0; i < missiles.length; i++) {
    var ms = missiles[i];
    if (ms.owner === MYID) continue;
    // am I its target? (nearest alive non-owner tank by maze distance)
    var mcell = cellOf(ms.x, ms.y), myD = CD[mcell * NC + cellOf(mx, my)] * 1000 + M_sqrt((ms.x - mx) * (ms.x - mx) + (ms.y - my) * (ms.y - my)), mineT = true;
    for (j = 0; j < ENL.length; j++) {
      e = ENL[j]; if (e.id === ms.owner) continue;
      var oD = CD[mcell * NC + cellOf(e.x, e.y)] * 1000 + M_sqrt((ms.x - e.x) * (ms.x - e.x) + (ms.y - e.y) * (ms.y - e.y));
      if (oD < myD - 1) mineT = false;
    }
    if (!mineT) continue;
    var md = M_sqrt((ms.x - mx) * (ms.x - mx) + (ms.y - my) * (ms.y - my));
    if (md < amDist) { amDist = md; amMis = ms; }
  }
  if (amMis) {
    missileTrack(amMis, mx, my);
    var eta = MP_HIT > 0 ? MP_HIT : 999;
    if (eta < 400) {
      // pick the interception point on its track: bullet flight time == missile time (after I have turned)
      var bk = -1, be = 1e9, kq, er, tq;
      for (kq = (MP_LOS >= 0 ? MP_LOS : 0) + 2; kq <= MPN && kq < eta; kq += 2) {
        if (rayBox(INF_B, mx, my, MPX[kq] - mx, MPY[kq] - my, 1) >= 0) continue;
        tq = M_abs(angDiff(M_atan2(MPY[kq] - my, MPX[kq] - mx), ma)) / WT + (MYCD > 1 ? MYCD : 1);
        er = tq + (M_sqrt((MPX[kq] - mx) * (MPX[kq] - mx) + (MPY[kq] - my) * (MPY[kq] - my)) - MUZ) / BSTEP - kq;
        if (er <= 0) { bk = kq; break; }
        if (er < be) { be = er; bk = kq; }
      }
      if (bk > 0 && (me.ammo >= 1 || MYREGEN < eta - 25)) { amOn = true; amTh = M_atan2(MPY[bk] - my, MPX[bk] - mx); }
      if (eta < 90 || !amOn) MIS.push({ x: amMis.x, y: amMis.y, a: M_atan2(amMis.vy, amMis.vx) });
    }
  }

  AM_ON = amOn;
  // ---- aim scan ----
  var canShootSoon = me.ammo >= 1 || me.ammoRegenIn < 0.4 || wtype === "rapid" || (ENL.length > 0 && ENL[0].dist < 220);
  var bestTh = 0, bestSc = 0, th, sc;
  var maxT = me.ammo >= 4 ? 150 : HE;
  SCX = mx; SCY = my;
  if (NSLOT > 0 && canShootSoon && !amOn) {
    var cands = SCAN, nc = 0, keep = (tick - AIM.tick <= 2 && AIM.score > 0);
    if (keep) { cands[nc++] = AIM.th; cands[nc++] = AIM.th + 0.01; cands[nc++] = AIM.th - 0.01; cands[nc++] = AIM.th + 0.025; cands[nc++] = AIM.th - 0.025; cands[nc++] = AIM.th + 0.05; cands[nc++] = AIM.th - 0.05; }
    cands[nc++] = ma;
    var odd = (tick & 1) === 1;
    if (odd || !keep) for (i = 0; i < NSLOT; i++) {
      e = SLOTS[i];
      for (var m = 0; m < NM; m++) {
        if (EMW[i * NM + m] === 0) continue;
        var kk = M_round((e.dist - MUZ) / BSTEP), dead = EMDEAD[i * NM + m], bidx = 0;
        for (var it = 0; it < 3; it++) {
          if (kk > HE) kk = HE; if (kk >= dead) kk = dead - 1; if (kk < 1) kk = 1;
          bidx = (i * NM + m) * HE1 + kk;
          if (it < 2) { var ddx = EMX[bidx] - mx, ddy = EMY[bidx] - my; kk = M_round((M_sqrt(ddx * ddx + ddy * ddy) - MUZ) / BSTEP); }
        }
        cands[nc++] = M_atan2(EMY[bidx] - my, EMX[bidx] - mx);
      }
    }
    if (!odd) {
      SWEEP_PHASE = (SWEEP_PHASE + 1) & 3;
      var ph = SWEEP_PHASE === 0 ? 0 : (SWEEP_PHASE === 1 ? 0.5 : (SWEEP_PHASE === 2 ? 0.25 : 0.75));
      for (i = 0; i < P.sweepN; i++) cands[nc++] = (i + ph) * TAU / P.sweepN - PI;
    }
    for (i = 0; i < nc; i++) {
      th = cands[i];
      sc = rayScore(th, ma, maxT);
      if (sc <= 0) continue;
      if (keep && i < 7) sc *= 1.2;
      if (sc > bestSc) { bestSc = sc; bestTh = th; }
    }
    if (bestSc > 0) {
      var step = 0.012;
      for (var rf = 0; rf < 2; rf++) {
        for (var sgn = -1; sgn <= 1; sgn += 2) {
          th = bestTh + sgn * step;
          sc = rayScore(th, ma, maxT);
          if (sc > bestSc) { bestSc = sc; bestTh = th; }
        }
        step *= 0.5;
      }
    }
  }
  if (bestSc > 0) { AIM.th = bestTh; AIM.score = bestSc; AIM.tick = tick; }

  // ---- goals ----
  G.aimOn = false; G.navOn = false; G.retreat = false; G.navW = P.navW;
  var lzAim = false;
  if (wtype === "laser" && fight && ENL.length > 0 && laserScan(mx, my, ma)) lzAim = true;
  if (amOn) { G.aimOn = true; G.aimTh = amTh; G.aimW = 14; }
  else if (lzAim) { G.aimOn = true; G.aimTh = LZ_TH; G.aimW = 12; }
  else if (bestSc >= P.aimMin) { G.aimOn = true; G.aimTh = bestTh; G.aimW = P.alignW * M_min(1, bestSc / 0.2); }
  else if (tgt && tgt.los && tgt.dist < 340) { G.aimOn = true; G.aimTh = M_atan2(tgt.y - my, tgt.x - mx); G.aimW = P.readyW; }
  if (!amOn && !lzAim) {
    // an enemy at knife range: the gun stays on it, whatever else is going on
    for (i = 0; i < ENL.length; i++) {
      e = ENL[i];
      if (e.dist > P.closeDist || !e.los) continue;
      if (!(G.aimOn && bestSc >= P.aimMin)) { G.aimOn = true; G.aimTh = M_atan2(e.y - my, e.x - mx); G.aimW = P.closeAimW; }
      else if (G.aimW < P.closeAimW) G.aimW = P.closeAimW;
      break;
    }
  }
  var goalX = 0, goalY = 0, hasGoal = false, pref = 0;
  var items = state.items || [], bestItem = null, bi = 1e9;
  var holdGood = wtype === "laser" || wtype === "rapid" || wtype === "triple";
  for (i = 0; i < items.length; i++) {
    var it2 = items[i];
    var isShield = it2.type === "shield";
    if (isShield && me.shield) continue;
    if (!isShield && (holdGood || (wtype && (it2.type === "mine" || it2.type === "frag")))) continue;
    var dI = pathDist(mx, my, it2.x, it2.y);
    var val = isShield ? P.itemShield : (it2.type === "laser" ? P.itemLaser : (it2.type === "triple" || it2.type === "rapid" ? P.itemGun : (it2.type === "homing" ? P.itemHoming : P.itemMinor)));
    if (P.pacifist) val = 3000;
    if (dI > val) continue;
    if (dI / VF > it2.timeLeft / DT - 10) continue;
    // somebody else gets there clearly first?
    var beaten = false;
    for (j = 0; j < ENL.length; j++) { var dE = pathDist(ENL[j].x, ENL[j].y, it2.x, it2.y); if (dE < dI - 60 || (dE < 70 && dI > 120)) beaten = true; }
    if (beaten) continue;
    if (dI - val < bi) { bi = dI - val; bestItem = it2; }
  }
  if (bestItem) { goalX = bestItem.x; goalY = bestItem.y; hasGoal = true; pref = 0; if (G.aimOn && !amOn && bestSc < 0.3) G.aimW *= 0.3; }
  else if (tgt) {
    goalX = tgt.x; goalY = tgt.y; hasGoal = true;
    pref = P.prefDist;
    if (me.ammo <= 1 && wtype !== "rapid") { pref = P.lowAmmoDist; G.retreat = true; }
    else if (tgt.ammo <= 0 && tgt.weapon !== "rapid" && tgt.regen > M_max(M_abs(angDiff(M_atan2(tgt.y - my, tgt.x - mx), ma)) / WT, MYCD, tgt.dist > 130 ? (tgt.dist - 130) / VF : 0) + 22) pref = P.rushDist;
    else {
      // rush when I clearly win the draw: my shot from ~130px lands before it can turn its gun on me
      var brg0 = M_atan2(tgt.y - my, tgt.x - mx);
      var tm0 = M_max(M_abs(angDiff(brg0, ma)) / WT, MYCD, tgt.dist > 130 ? (tgt.dist - 130) / VF : 0) + 18;
      var te0 = M_max(M_abs(angDiff(brg0 + PI, tgt.a)) / WT, tgt.cd);
      if (te0 > tm0 + 5 && tgt.los) pref = P.rushDist;
    }
    if (me.shield && pref > 150 && !G.retreat) pref = 150;
    if (AGGR > 0) { if (AGGR > 0.5) G.retreat = false; pref = pref * (1 - AGGR) + P.rushDist * AGGR; }
  }
  if (LASERS.length && !me.shield && !bestItem) {
    // somebody carries a laser: get out of every direct line to it (unless I can kill it right now)
    var exposed = false;
    for (i = 0; i < LASERS.length; i++) if (rayBox(INF_0, mx, my, LASERS[i].x - mx, LASERS[i].y - my, 1) < 0 || LASERS[i].dist < 260) exposed = true;
    if (exposed || HIDE_T > tick) {
      var hb = 1e9, hx = 0, hy = 0, cc, ccx, ccy, cdist, okc;
      for (cc = 0; cc < NC; cc++) {
        ccx = (cc % COLS + 0.5) * CELL; ccy = (((cc / COLS) | 0) + 0.5) * CELL;
        cdist = pathDist(mx, my, ccx, ccy);
        if (cdist > 520 || cdist >= hb) continue;
        okc = true;
        for (i = 0; i < LASERS.length && okc; i++) {
          if (rayBox(INF_0, ccx, ccy, LASERS[i].x - ccx, LASERS[i].y - ccy, 1) < 0) okc = false;
          else if (pathDist(LASERS[i].x, LASERS[i].y, ccx, ccy) < 200) okc = false;
        }
        if (okc) { hb = cdist; hx = ccx; hy = ccy; }
      }
      if (hb < 1e8) { goalX = hx; goalY = hy; hasGoal = true; pref = 0; G.retreat = false; if (exposed) HIDE_T = tick + 30; if (G.aimOn && bestSc < 0.35 && !lzAim && !amOn) G.aimW *= 0.25; }
    }
  }
  if (hasGoal) {
    waypoint(mx, my, goalX, goalY);
    G.navOn = true; G.navX = WPX; G.navY = WPY; G.navRemain = WPR; G.navPref = (WPR === 0 && WPX === goalX && WPY === goalY) ? pref : 0;
    if (WPR > 0) G.navRemain = M_max(0, WPR - pref);
    if (G.aimOn && bestSc >= P.aimMin && !bestItem) G.navW = P.navW * 0.5;
  }

  // ---- candidates ----
  NCAND = NSTATIC;
  if (LASTC.type >= 0) {
    C_TYPE[0] = LASTC.type; C_N1[0] = LASTC.n1 >= 900 ? 999 : (LASTC.n1 > 0 ? LASTC.n1 - 1 : 0); C_M1[0] = LASTC.m1; C_T1[0] = LASTC.t1; C_M2[0] = LASTC.m2; C_T2[0] = LASTC.t2; C_PH[0] = LASTC.ph; C_GX[0] = LASTC.gx; C_GY[0] = LASTC.gy;
    if (LASTC.type === 2 && G.navOn) { C_GX[0] = G.navX; C_GY[0] = G.navY; }
    if (LASTC.type === 3 && G.aimOn) C_PH[0] = G.aimTh;
  } else { C_TYPE[0] = 0; C_N1[0] = 999; C_M1[0] = 0; C_T1[0] = 0; C_M2[0] = 0; C_T2[0] = 0; }
  for (i = 0; i < 8; i++) { addHead(1, i * TAU / 8 - PI, 1); addHead(1, i * TAU / 8 - PI, -1); }
  if (G.navOn) addPoint(G.navX, G.navY);
  if (G.aimOn) { addHead(3, G.aimTh, 0); addHead(3, G.aimTh, 1); addHead(3, G.aimTh, -1); }

  var bestI = 0, bestV = -1e18, v, bin;
  for (i = 0; i < 9; i++) { BIN_N[i] = 0; BIN_S[i] = 0; }
  for (i = 0; i < NCAND; i++) {
    v = evalCand(i, mx, my, ma);
    if (i === 0) v += P.contBonus;
    C_SC[i] = v; C_FM[i] = EV_FM; C_FT[i] = EV_FT; C_HIT[i] = EV_HIT; C_CLR[i] = EV_CLR;
    bin = (EV_FM > 0.3 ? 0 : (EV_FM < -0.3 ? 3 : 6)) + (EV_FT > 0.3 ? 1 : (EV_FT < -0.3 ? 2 : 0));
    C_BIN[i] = bin; BIN_N[bin]++; if (EV_HIT === 0) BIN_S[bin]++;
  }
  // breadth: prefer first moves that keep the most distinct escape routes open
  var nSafeAll = 0;
  for (i = 0; i < 9; i++) nSafeAll += BIN_S[i];
  var bw = (P.breadthW > 0 && nSafeAll < NCAND * 0.6) ? P.breadthW : 0;
  for (i = 0; i < NCAND; i++) {
    v = C_SC[i];
    if (bw > 0 && C_HIT[i] === 0) v += bw * BIN_S[C_BIN[i]] / (BIN_N[C_BIN[i]] + 2);
    if (v > bestV) { bestV = v; bestI = i; }
  }
  out.move = C_FM[bestI]; out.turn = C_FT[bestI];
  var emUsed = false, pressure = nSafeAll <= P.pressN && nReal > 0;
  if ((C_HIT[bestI] !== 0 || pressure) && P.emergency) {
    EM_SCORE = -1e18; EM_NODES = 0; EM_DONE = false; EM_HIT = 0; EM_FULL = pressure;
    EM_PM = LAST_OUT.move; EM_PT = LAST_OUT.turn;
    for (i = 0; i < 9; i++) { EM_CNT[i] = 0; EM_BCLR[i] = 0; EM_LATE[i] = 0; }
    emNode(mx, my, ma, 0, 0, 99, 0, 0, 0);
    var useEm = false;
    if (EM_SCORE > -1e17) {
      if (pressure) {
        // under pressure: take the first control that keeps the most escape routes alive
        var bc = -1, bcs = -1, cs;
        for (i = 0; i < 9; i++) {
          cs = EM_CNT[i] * 10 + (EM_BCLR[i] > 8 ? 8 : EM_BCLR[i]) + (EM_CM[i] === EM_PM && EM_CT[i] === EM_PT ? 6 : 0);
          if (C_HIT[bestI] === 0 && EM_CM[i] === (out.move > 0.3 ? 1 : (out.move < -0.3 ? -1 : 0)) && EM_CT[i] === (out.turn > 0.3 ? 1 : (out.turn < -0.3 ? -1 : 0))) cs += EM_CNT[i] * P.pressKeep;
          if (EM_CNT[i] > 0 && cs > bcs) { bcs = cs; bc = i; }
        }
        if (bc >= 0) { EM_M = EM_CM[bc]; EM_T = EM_CT[bc]; EM_HIT = 0; useEm = true; }
        else if (C_HIT[bestI] !== 0 && EM_HIT > C_HIT[bestI]) useEm = true;
      } else if (EM_HIT === 0 || EM_HIT > C_HIT[bestI]) useEm = true;
    }
    if (useEm) {
      out.move = EM_M; out.turn = EM_T; emUsed = true;
      // make the regular machinery continue this control next tick
      C_TYPE[bestI = 0] = 0; C_N1[0] = 999; C_M1[0] = EM_M; C_T1[0] = EM_T; C_M2[0] = EM_M; C_T2[0] = EM_T; C_HIT[0] = EM_HIT; C_CLR[0] = 0;
    }
  }
  LASTC.type = C_TYPE[bestI]; LASTC.n1 = C_N1[bestI]; LASTC.m1 = C_M1[bestI]; LASTC.t1 = C_T1[bestI]; LASTC.m2 = C_M2[bestI]; LASTC.t2 = C_T2[bestI]; LASTC.ph = C_PH[bestI]; LASTC.gx = C_GX[bestI]; LASTC.gy = C_GY[bestI];

  if (DEV || DBG_ON) {
    var nsafe = 0; for (i = 0; i < NCAND; i++) if (C_HIT[i] === 0) nsafe++;
    DBG.push({ tick: tick, x: mx, y: my, a: ma, best: bestI, type: C_TYPE[bestI], hit: C_HIT[bestI], clr: C_CLR[bestI], sc: bestV, em: emUsed ? (EM_HIT || -1) : 0, nsafe: nsafe, ncand: NCAND, nReal: nReal, nTh: TH_N, mv: out.move, tr: out.turn, aim: G.aimOn ? G.aimTh : null, aimSc: bestSc, ammo: me.ammo });
    if (DBG.length > 400) DBG.shift();
  }
  if (DBG_HOOK) DBG_HOOK({ tick: tick, me: me, TH_N: TH_N, nReal: nReal, THX: THX, THY: THY, TH_R: TH_R, TH_K0: TH_K0, TH_K1: TH_K1, TH_W: TH_W, H1: H1, C_HIT: C_HIT, NCAND: NCAND, bestI: bestI, out: out, TRKL: TRKL, MINES: MINES, MIS: MIS });
  // ---- pose after this tick ----
  tankStep(mx, my, ma, clamp(out.move, -1, 1), clamp(out.turn, -1, 1));
  var nx = SX, ny = SY, na = SA;
  if (DEV) PRED = { x: nx, y: ny, a: na };

  // ---- fire control ----
  var canFire = fight && me.fireCooldown <= DT + 1e-9 && (me.ammo >= 1 || wtype === "rapid");
  if (canFire && amMis && me.ammo >= 1) {
    // anti-missile shot: bullet line must pass through the missile's predicted track
    if (missileShot(nx, ny, na)) out.fire = true;
  }
  if (canFire && !out.fire && NSLOT > 0) {
    var rapid = wtype === "rapid", triple = wtype === "triple";
    var spread = (RULES.props && RULES.props.triple && RULES.props.triple.spread) || 0.21;
    evalRay(nx, ny, na, maxT, false);
    var frac = RV_FRAC, cont = RV_CONT, bad = RV_BAD, htick = RV_TICK;
    if (triple && !bad) {
      evalRay(nx, ny, na + spread, maxT, true); if (RV_BAD) bad = true;
      cont = cont || RV_CONT; if (!htick || (RV_TICK && RV_TICK < htick)) htick = RV_TICK;
      evalRay(nx, ny, na - spread, maxT, true); if (RV_BAD) bad = true;
      cont = cont || RV_CONT; if (!htick || (RV_TICK && RV_TICK < htick)) htick = RV_TICK;
      frac = RV_FRAC;
    }
    var want = false;
    if (!bad && frac > 0) {
      var a5 = me.ammo, near = false;
      for (i = 0; i < ENL.length; i++) if (ENL[i].dist < P.nearDist && (ENL[i].los || ENL[i].pd < P.nearDist + 40)) near = true;
      var thr;
      if (near) thr = a5 >= 5 ? P.thr5 : (a5 === 4 ? P.thr4 : (a5 === 3 ? P.thr3 : (a5 === 2 ? P.thr2 : P.thr1)));
      else thr = a5 >= 5 ? P.far5 : (a5 === 4 ? P.far4 : (a5 === 3 ? P.far3 : (a5 === 2 ? P.far2 : P.far1)));
      if (rapid) thr = 0.01;
      if (AGGR > 0 && P.aggrFire > 0) { thr *= (1 - P.aggrFire * AGGR); }
      if (frac >= thr) want = true;
      else if (cont && a5 >= P.contAmmo && htick <= P.contTick) want = true;
      if (htick > HE && a5 < 4) want = false;
      // the last round is a deterrent: only spend it on a shot that cannot be dodged
      if (want && near && !rapid && a5 === 1 && htick > P.lastTick) want = false;
      if (want && near && !rapid && a5 === 2 && htick > P.last2Tick) want = false;
    }
    if (want) {
      if (C_HIT[bestI] !== 0) out.fire = true;   // already in trouble: shoot anyway
      else {
        FA[0] = na; var nfa = 1;
        if (triple) { FA[1] = na + spread; FA[2] = na - spread; nfa = 3; }
        if (shotSafe(nx, ny, nfa, bestI, mx, my, ma, out.move, out.turn, frac >= 0.7 && htick <= 20)) out.fire = true;
      }
    }
  }
  // ---- one-shot props ----
  if (fight && wtype && (wtype === "laser" || wtype === "homing" || wtype === "frag" || wtype === "mine")) {
    if (useProp(wtype, me, nx, ny, na, tgt)) { out.useProp = true; out.fire = false; }
  }
  if (P.pacifist) {
    out.fire = false;
    out.useProp = !!(wtype && fight && me.fireCooldown <= DT + 1e-9 && (TICK % 7) === 0);
    if (out.useProp && DEV && TEL.obs && TEL.obs.lz.length < 8) TEL.obs.lz.push([tick, wtype, M_round(nx * 1000) / 1000, M_round(ny * 1000) / 1000, M_round(na * 10000) / 10000]);
  }
  if (state.phase === "countdown") { warmExtra(state, mx, my, ma, bestI, out.move, out.turn); out.move = 0; out.turn = 0; out.fire = false; out.useProp = false; LASTC.type = -1; }
  LAST_OUT = out;
  if (DEV) {
    var el = D_now() - t0; if (el > TEL.maxMs) TEL.maxMs = el;
    if (!TEL.slow) TEL.slow = [];
    if (el >= 3) TEL.slow.push([tick, el, emUsed ? 1 : 0, NSLOT, TH_N, EM_NODES]);
    if (state.phase === "ending" || (tick % 300) === 299) { TEL.tick = tick; PRED = null; throw new Error("DIAG " + JSON.stringify(TEL)); }
  }
  return out;
}

// bullet from pose (x,y,a) vs. the predicted missile track (MPX/MPY): true when they meet
function missileShot(x, y, a) {
  var c = M_cos(a), s = M_sin(a);
  var bx = x + c * MUZ, by = y + s * MUZ, k, dx, dy, lim = (MRAD + BR - 2.5) * (MRAD + BR - 2.5);
  if (inBoxes(INF_B, bx, by)) return false;
  var tw = rayBox(INF_B, bx, by, c * BSTEP, s * BSTEP, 200);
  if (tw < 0) tw = 200;
  for (k = 1; k <= MPN && k <= tw; k++) {
    bx += c * BSTEP; by += s * BSTEP;
    dx = MPX[k] - bx; dy = MPY[k] - by;
    if (dx * dx + dy * dy <= lim) return true;
  }
  return false;
}

// would firing (headings FA[0..n-1]) from the post-move pose keep my plan alive?
function shotSafe(x, y, nfa, ci, px, py, pa, fm, ft, sure) {
  var saveN = TH_N, ok = false, f, i;
  if (TH_N + nfa > MAXTH) return false;
  for (f = 0; f < nfa; f++) {
    var a = FA[f], c = M_cos(a), s = M_sin(a);
    tracePoly(INF_B, x + c * MUZ, y + s * MUZ, c * BSTEP, s * BSTEP, H, 9999);
    var tn = TH_N, b = tn * H1, si = 0, k, tt;
    for (k = 1; k <= H; k++) {
      while (si + 1 < SGN && SGT[si + 1] <= k) si++;
      tt = k - SGT[si];
      THX[b + k] = SGX[si] + SGDX[si] * tt; THY[b + k] = SGY[si] + SGDY[si] * tt;
    }
    TH_R[tn] = BR; TH_K0[tn] = IMM + 1; TH_K1[tn] = H; TH_W[tn] = 0;
    TH_N++;
  }
  OV_ON = true; OV_M = fm; OV_T = ft;
  evalCand(ci, px, py, pa);
  var planOk = EV_HIT === 0 && EV_CLR >= M_min(C_CLR[ci], 2.5) - 1e-6;
  // the new bullet must not eat my escape routes: count how many clean maneuvers survive it
  var before = 0, after = 0;
  for (i = 0; i < NCAND; i++) {
    if (C_HIT[i] !== 0) continue;
    before++;
    evalCand(i, px, py, pa);
    if (EV_HIT === 0 && EV_CLR > 1.5) after++;
  }
  if (sure) ok = planOk || after >= 2;
  else ok = (planOk || after >= 3) && after >= before * P.shotKeep && after >= (before < 4 ? before : 4);
  OV_ON = false;
  TH_N = saveN;
  return ok;
}

// ---------------- one-shot props ----------------
var HELD_SINCE = -1, HELD_TYPE = null;
function segHitsTank(x0, y0, x1, y1, e, pad) {
  var c = M_cos(e.a), s = M_sin(e.a);
  var ax = (x0 - e.x) * c + (y0 - e.y) * s, ay = (y0 - e.y) * c - (x0 - e.x) * s;
  var bx = (x1 - e.x) * c + (y1 - e.y) * s, by = (y1 - e.y) * c - (x1 - e.x) * s;
  var dx = bx - ax, dy = by - ay, t0 = 0, t1 = 1, hx = HL + pad, hy = HW + pad, a, b, t;
  if (dx === 0) { if (ax < -hx || ax > hx) return false; }
  else { a = (-hx - ax) / dx; b = (hx - ax) / dx; if (a > b) { t = a; a = b; b = t; } if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return false; }
  if (dy === 0) { if (ay < -hy || ay > hy) return false; }
  else { a = (-hy - ay) / dy; b = (hy - ay) / dy; if (a > b) { t = a; a = b; b = t; } if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return false; }
  return true;
}
var LZ_KILL = 0;
function laserHits(x, y, a) {
  var nb = (RULES.props && RULES.props.laser && RULES.props.laser.bounces) || 6;
  var c = M_cos(a), s = M_sin(a);
  tracePoly(INF_0, x, y, c * 100, s * 100, 1e6, nb);
  var hits = 0, i, j, e, x1, y1, tend;
  LZ_KILL = 0;
  for (j = 0; j < ENL.length; j++) {
    e = ENL[j];
    for (i = 0; i < SGN; i++) {
      tend = (i + 1 < SGN ? SGT[i + 1] : SGEND) - SGT[i];
      if (tend > 1e5) tend = 30;
      x1 = SGX[i] + SGDX[i] * tend; y1 = SGY[i] + SGDY[i] * tend;
      if (segHitsTank(SGX[i], SGY[i], x1, y1, e, -0.5)) { hits++; if (!e.shield && !e.inv) LZ_KILL++; break; }
    }
  }
  return hits;
}
// find the heading closest to `a` whose laser beam kills somebody (LZ_TH), using predicted enemy poses
var LZ_TH = 0, LZ_FOUND = false, LZ_LAST = 0, LZ_PHASE = 0;
function laserScan(x, y, a) {
  var best = 1e9, bt = 0, i, th, d, n = 0, C = SCAN;
  if (LZ_FOUND) { for (i = -6; i <= 6; i++) C[n++] = LZ_LAST + i * 0.008; }
  for (i = 0; i < ENL.length; i++) { th = M_atan2(ENL[i].y - y, ENL[i].x - x); C[n++] = th; C[n++] = th + 0.02; C[n++] = th - 0.02; }
  LZ_PHASE = (LZ_PHASE + 1) % 6;
  for (i = 0; i < 90; i++) C[n++] = (i + LZ_PHASE / 6) * TAU / 90 - PI;
  for (i = 0; i < n; i++) {
    th = C[i];
    laserHits(x, y, th);
    if (LZ_KILL <= 0) continue;
    d = M_abs(angDiff(th, a)) - (LZ_KILL - 1) * 0.3;
    if (d < best) { best = d; bt = th; }
  }
  if (best < 1e8) {
    // centre the solution inside its hit window
    var lo = bt, hi = bt, st;
    for (st = 1; st <= 6; st++) { laserHits(x, y, bt - st * 0.004); if (LZ_KILL > 0) lo = bt - st * 0.004; else break; }
    for (st = 1; st <= 6; st++) { laserHits(x, y, bt + st * 0.004); if (LZ_KILL > 0) hi = bt + st * 0.004; else break; }
    LZ_TH = (lo + hi) / 2; LZ_FOUND = true; LZ_LAST = LZ_TH;
  } else LZ_FOUND = false;
  return LZ_FOUND;
}
// frag grenade thrown from pose (x,y,a): where does it burst, relative to the target?
function fragGood(x, y, a, tgt) {
  var c = M_cos(a), s = M_sin(a), fuse = M_round(((RULES.props && RULES.props.frag && RULES.props.frag.fuse) || 1.1) / DT);
  var sp = ((RULES.props && RULES.props.frag && RULES.props.frag.speed) || 200) * DT;
  var bx = x + c * MUZ, by = y + s * MUZ;
  tracePoly(inflated(BOMB_R), bx, by, c * sp, s * sp, fuse, 9999);
  var si = 0, k, tt, px = bx, py = by, sl = tgt.slot, base, ex = tgt.x, ey = tgt.y, hit = false;
  for (k = 1; k <= fuse; k++) {
    while (si + 1 < SGN && SGT[si + 1] <= k) si++;
    tt = k - SGT[si];
    px = SGX[si] + SGDX[si] * tt; py = SGY[si] + SGDY[si] * tt;
    if (sl >= 0 && k <= HE && k < EMDEAD[sl * NM]) {
      base = sl * NM * HE1 + k; ex = EMX[base]; ey = EMY[base];
      if (obbDist(px, py, ex, ey, EMC[base], EMS[base]) <= BOMB_R) { hit = true; break; }
    }
  }
  var dT = M_sqrt((px - ex) * (px - ex) + (py - ey) * (py - ey)), dM = M_sqrt((px - x) * (px - x) + (py - y) * (py - y));
  if (dM < 120 && rayBox(INF_0, x, y, px - x, py - y, 1) < 0) return false;
  return hit || (dT < 48 && rayBox(INF_0, px, py, ex - px, ey - py, 1) < 0);
}
function useProp(wtype, me, x, y, a, tgt) {
  if (HELD_TYPE !== wtype) { HELD_TYPE = wtype; HELD_SINCE = TICK; }
  if (me.fireCooldown > DT + 1e-9) return false;
  var c = M_cos(a), s = M_sin(a);
  if (wtype === "laser") {
    var h = laserHits(x, y, a);
    return LZ_KILL > 0 || (h > 0 && TICK - HELD_SINCE > 240);
  }
  if (!tgt) return false;
  var blocked = inBoxes(INF_M, x + c * MUZ, y + s * MUZ) || rayBox(INF_0, x, y, c * MUZ, s * MUZ, 1) >= 0;
  if (wtype === "homing") return !blocked && (tgt.pd < 460 || TICK - HELD_SINCE > 480);
  if (wtype === "frag") {
    if (blocked) return false;
    return fragGood(x, y, a, tgt);
  }
  if (wtype === "mine") return tgt.dist < 230 || TICK - HELD_SINCE > 420;
  return false;
}

// ---------------- dev-only observation of props (physics calibration) ----------------
var OBS = { bombs: {}, frags: [], mis: {}, misLog: [], mines: [], lasers: [], ew: {}, picks: {} };
function devObserve(state) {
  var i, b, r3 = function (v) { return M_round(v * 1000) / 1000; };
  if (!TEL.obs) TEL.obs = { nb: 0, nm: 0, nmine: 0, frags: [], mis: [], mines: [], ew: {}, picks: {}, lz: [] };
  var O = TEL.obs;
  var bombs = state.bombs || [], seenB = {};
  for (i = 0; i < bombs.length; i++) { b = bombs[i]; seenB[b.id] = 1; if (!OBS.bombs[b.id]) { O.nb++; OBS.bombs[b.id] = { first: [state.tick, r3(b.x), r3(b.y), r3(b.vx), r3(b.vy), r3(b.fuseLeft), b.owner] }; } OBS.bombs[b.id].last = [state.tick, r3(b.x), r3(b.y), r3(b.vx), r3(b.vy), r3(b.fuseLeft)]; }
  // new frag pieces this tick
  var nf = [];
  for (i = 0; i < state.bullets.length; i++) { b = state.bullets[i]; if (b.kind === "frag" && !OBS.frags[b.id]) { OBS.frags[b.id] = 1; nf.push([r3(b.x), r3(b.y), r3(b.vx), r3(b.vy), r3(b.timeLeft), b.owner, r3(b.radius)]); } }
  if (nf.length && O.frags.length < 3) {
    var lastB = null; for (var id in OBS.bombs) if (!seenB[id] && !OBS.bombs[id].done) { lastB = OBS.bombs[id]; OBS.bombs[id].done = 1; }
    O.frags.push({ tick: state.tick, bomb: lastB, pieces: nf, tanks: state.enemies.concat([state.me]).map(function (t) { return [t.id, r3(t.x), r3(t.y), r3(t.angle), t.alive ? 1 : 0]; }) });
  }
  var ms = state.missiles || [];
  for (i = 0; i < ms.length; i++) {
    b = ms[i];
    if (!OBS.mis[b.id]) { OBS.mis[b.id] = { n: 0 }; O.nm++; }
    var q = OBS.mis[b.id]; q.n++;
    if (O.mis.length < 150 && (q.n <= 50 || q.n % 10 === 0)) O.mis.push([state.tick, b.id, b.owner, r3(b.x), r3(b.y), r3(b.vx), r3(b.vy), r3(b.timeLeft)].concat(state.enemies.concat([state.me]).filter(function (t) { return t.alive && t.id !== b.owner; }).map(function (t) { return [t.id, M_round(t.x), M_round(t.y)]; })));
  }
  var mn = state.mines || [];
  for (i = 0; i < mn.length; i++) { b = mn[i]; if (!OBS.mines[b.id]) { OBS.mines[b.id] = 1; O.nmine++; if (O.mines.length < 6) { var ow = b.owner === state.me.id ? state.me : null; for (var j = 0; j < state.enemies.length; j++) if (state.enemies[j].id === b.owner) ow = state.enemies[j]; O.mines.push([state.tick, b.id, b.owner, r3(b.x), r3(b.y), b.armed ? 1 : 0, r3(b.timeLeft), ow ? [r3(ow.x), r3(ow.y), r3(ow.angle)] : null]); } } }
  for (i = 0; i < state.enemies.length; i++) { var e = state.enemies[i]; if (e.weapon) O.ew[e.weapon] = (O.ew[e.weapon] || 0) + 1; }
  if (state.me.weapon) O.picks[state.me.weapon.type] = (O.picks[state.me.weapon.type] || 0) + 1;
}

return { init: init, decide: decide };
})();
function init(info) { __rc.init(info); }
function decide(state) { return __rc.decide(state); }
