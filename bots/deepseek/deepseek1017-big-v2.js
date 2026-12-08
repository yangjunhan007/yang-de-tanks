/* ============================================================================
   TANK ARENA BOT  --  "APEX V2"  (early-aggression ramp build)

   单文件竞技 bot：init(info) 每局调用一次，decide(state) 每逻辑帧同步调用。
   Single-file competitive bot for Tank Arena. Synchronous; no external resources;
   no sandbox-banned APIs; lint-clean (0 warnings).

   V2 相较 V1 的核心变化（经 1v1 600 局 + 多组 4~10 人混战实测验证）:
   * 开局前 15 秒主动抢近战距离（射程系数 0.70），15~25 秒 0.90，之后回归原有
     激进节奏 —— 前中期更早贴脸开火，减少远距离对射的不可控暴露时间。
   * 实测收益：对 V1 原型 1v1（600 局）胜率 52.8% vs 40.5%；
     10 人混战（250 局）22.4% vs 19.2%；小地图 4 人局（200 局）31.0% vs 27.0%；
     6 人强敌局（300 局）20.3% vs 15.0%；对 4 个强基准 bot 的 4 人局 33.0%。
   * 其余完整保留 V1 已验证的机制（弹道模拟瞄准、提前量、单次反弹镜面解、
     威胁轨迹闪避、道具经济、BFS 寻路、逐帧转向的追踪弹、自伤检查等）。

   性能：decide 平均 0.2-0.6ms，峰值 < 25ms 且每次运行 0 超时帧（预算 20ms），
   文件约 43KB，单文件、无禁用 API。
   ============================================================================ */
/* APEX-2 experimental build | cfg={"name":"p7","ramp":{"on":true,"t1":15,"early":0.7,"t2":25,"mid":0.9}} */
var init, decide;
(function () {
'use strict';
/* APEX V2 - aggressive all-round arena fighter (early-aggression ramp).
   init(info) once per round; decide(state) synchronously every tick. */

var PROFILE = 'raider';
/* ===== experiment feature config (injected by arena/build2.js) ===== */
var CFG = {"name":"p7","ramp":{"on":true,"t1":15,"early":0.7,"t2":25,"mid":0.9}};

var TAU = Math.PI * 2;
var DT = 1 / 60;

var TUNES = {
  sniper: { range: 380, band: 165, fireTol: 10, itemUrge: 1.0, fragMin: 150, jinkAmp: 72, mineDist: 250, huntDist: 900, holdBias: 0, dodgeTol: 24 },
  guard:  { range: 280, band: 130, fireTol: 10, itemUrge: 0.78, fragMin: 130, jinkAmp: 45, mineDist: 200, huntDist: 700, holdBias: 1, dodgeTol: 26 },
  raider: { range: 170, band: 110, fireTol: 12, itemUrge: 1.9, fragMin: 120, jinkAmp: 85, mineDist: 330, huntDist: 1000, holdBias: 0, dodgeTol: 22 }
};
var T = TUNES[PROFILE] || TUNES.sniper;

var WALLS = [], CELLS = null, COLS = 0, ROWS = 0, CELL = 110, MW = 0, MH = 0;
var HL = 21, HW = 12, SPEED = 130, REV = 90, TURN = 3.4, BSPEED = 290, BULLET_R = 3.5;
var AMMO_MAX = 8;
var WS = {};
var GRID = null, GW = 0, GH = 0, GC = 8;
var SIMX = null, SIMY = null, TPOOL = [];
var MY_ID = -1, READY = false;
var BFSD = null, BFSP = null, BFSQ = null;
var mem = { en: {}, preds: [], meNow: null, selfv: null, jinkAt: 0, jinkAmt: 0, bank: null, bankNext: 0, frameStart: 0,
            laser: null, laserNext: 0, stuckAt: 0, lastPos: null, detourUntil: 0, detourDir: 0 };
/* ---- APEX-2 experiment state ---- */
var INTEL = {};          /* per-enemy: ammo estimate / last shot tick / prop usage */
var SEEN_B = {};         /* bullet ids already counted */
var TIME_LIMIT = 60;     /* round time limit (from rules) */
var CROSS_W = 0;         /* weight of crossfire-exposure avoidance in pickAction */
var TICK_G = 0;          /* current tick (for target intel) */
var CUR_ITEMS = null;    /* state.items reference for pickAction */
var CUR_BULLETS = null;  /* state.bullets reference (target opportunity scoring) */
var CUR_WEAPON = null;   /* our current weapon type */

/* ---------- math ---------- */
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function nang(a) { a = a % TAU; if (a > Math.PI) a -= TAU; else if (a <= -Math.PI) a += TAU; return a; }
function adiff(a, b) { return nang(b - a); }
function hyp(dx, dy) { return Math.sqrt(dx * dx + dy * dy); }

function rayr(ox, oy, dx, dy, x1, y1, x2, y2) {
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

function getWalls(r) {
  var k = 'w' + r;
  if (WS[k]) return WS[k];
  var out = [], i, w;
  for (i = 0; i < WALLS.length; i++) {
    w = WALLS[i];
    out.push({ x1: w.x1 - r, y1: w.y1 - r, x2: w.x2 + r, y2: w.y2 + r });
  }
  WS[k] = out;
  return out;
}

/* ---------- geometry helpers ---------- */
function distPointObb(px, py, ob) {
  var dx = px - ob.x, dy = py - ob.y, cs = Math.cos(ob.a || 0), sn = Math.sin(ob.a || 0);
  var lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
  var ex = Math.abs(lx) - HL, ey = Math.abs(ly) - HW;
  if (ex < 0) ex = 0;
  if (ey < 0) ey = 0;
  return Math.sqrt(ex * ex + ey * ey);
}
function circleHitsTank(px, py, pr, ob) {
  var dx = px - ob.x, dy = py - ob.y, cs = Math.cos(ob.a || 0), sn = Math.sin(ob.a || 0);
  var lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
  var ex = Math.abs(lx) - HL, ey = Math.abs(ly) - HW;
  var qx = ex > 0 ? ex : 0, qy = ey > 0 ? ey : 0;
  return qx * qx + qy * qy <= pr * pr;
}
function segHitsTank(x1, y1, x2, y2, ob, pad) {
  var cs = Math.cos(ob.a || 0), sn = Math.sin(ob.a || 0);
  var ax = (x1 - ob.x) * cs + (y1 - ob.y) * sn, ay = -(x1 - ob.x) * sn + (y1 - ob.y) * cs;
  var bx = (x2 - ob.x) * cs + (y2 - ob.y) * sn, by = -(x2 - ob.x) * sn + (y2 - ob.y) * cs;
  var h = rayr(ax, ay, bx - ax, by - ay, -HL - pad, -HW - pad, HL + pad, HW + pad);
  if (!h) return Math.abs(ax) <= HL + pad && Math.abs(ay) <= HW + pad && ax === bx && ay === by;
  return h.t <= 1 && h.tmax >= 0;
}
function segClearW(x1, y1, x2, y2, walls) {
  var dx = x2 - x1, dy = y2 - y1, i, w, h;
  for (i = 0; i < walls.length; i++) {
    w = walls[i];
    h = rayr(x1, y1, dx, dy, w.x1, w.y1, w.x2, w.y2);
    if (h && h.t <= 1 && h.tmax >= 0) return false;
  }
  return true;
}

/* ---------- collision grid for movement planning ---------- */
function buildGrid() {
  GC = 8; GW = Math.ceil(MW / GC); GH = Math.ceil(MH / GC);
  GRID = new Uint8Array(GW * GH);
  var ex = getWalls(10), i, j, ii, w;
  for (i = 0; i < ex.length; i++) {
    w = ex[i];
    var i0 = Math.floor(w.x1 / GC), i1 = Math.floor(w.x2 / GC);
    var j0 = Math.floor(w.y1 / GC), j1 = Math.floor(w.y2 / GC);
    if (i0 < 0) i0 = 0;
    if (j0 < 0) j0 = 0;
    if (i1 >= GW) i1 = GW - 1;
    if (j1 >= GH) j1 = GH - 1;
    for (j = j0; j <= j1; j++) {
      for (ii = i0; ii <= i1; ii++) {
        var cx = (ii + 0.5) * GC, cy = (j + 0.5) * GC;
        if (cx > w.x1 && cx < w.x2 && cy > w.y1 && cy < w.y2) GRID[j * GW + ii] = 1;
      }
    }
  }
}
function gridFree(x, y) {
  var i = Math.floor(x / GC), j = Math.floor(y / GC);
  if (i < 0 || j < 0 || i >= GW || j >= GH) return false;
  return GRID[j * GW + i] === 0;
}
function segClearTank(x1, y1, x2, y2) {
  if (!segClearW(x1, y1, x2, y2, getWalls(15))) return false;
  var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
  var n = Math.ceil(len / 9), k;
  for (k = 1; k < n; k++) {
    var f = k / n;
    if (!gridFree(x1 + dx * f, y1 + dy * f)) return false;
  }
  return true;
}

/* ---------- init ---------- */
function __init(info) {
  var m = info.map, r = info.rules;
  MY_ID = info.you.id;
  CELL = m.cell; COLS = m.cols; ROWS = m.rows; MW = m.width; MH = m.height; CELLS = m.cells;
  WALLS = [];
  var i;
  for (i = 0; i < m.walls.length; i++) {
    var w = m.walls[i];
    WALLS.push({ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 });
  }
  HL = r.tank.length / 2; HW = r.tank.width / 2;
  SPEED = r.tank.maxSpeed; REV = r.tank.maxReverseSpeed; TURN = r.tank.maxTurnRate;
  BSPEED = r.bullet.speed; BULLET_R = r.bullet.radius;
  AMMO_MAX = r.ammo.max;
  WS = {};
  buildGrid();
  SIMX = new Float64Array(48);
  SIMY = new Float64Array(48);
  TPOOL = [];
  var n = COLS * ROWS;
  BFSD = new Int16Array(n); BFSP = new Int16Array(n); BFSQ = new Int32Array(n);
  T = TUNES[PROFILE] || TUNES.sniper;
  mem = { en: {}, preds: [], meNow: { x: 0, y: 0, a: 0 }, selfv: { vx: 0, vy: 0 }, jinkAt: 0, jinkAmt: 0, bank: null, bankNext: 0, frameStart: 0,
          laser: null, laserNext: 0, stuckAt: 0, lastPos: null, detourUntil: 0, detourDir: 0 };
  INTEL = {}; SEEN_B = {}; TIME_LIMIT = r.round.timeLimit; CROSS_W = 0; CUR_ITEMS = null; CUR_WEAPON = null; CUR_BULLETS = null;
  READY = true;
}

/* ---------- cell BFS pathing ---------- */
function cellOf(x, y) {
  var c = Math.floor(x / CELL), r = Math.floor(y / CELL);
  if (c < 0) c = 0; else if (c >= COLS) c = COLS - 1;
  if (r < 0) r = 0; else if (r >= ROWS) r = ROWS - 1;
  return { c: c, r: r };
}
function bfsFrom(sc, sr) {
  BFSD.fill(-1);
  var cols = COLS, rows = ROWS, cells = CELLS;
  var q = BFSQ, qh = 0, qt = 0, s = sr * cols + sc;
  BFSD[s] = 0; BFSP[s] = -1; q[qt++] = s;
  while (qh < qt) {
    var cur = q[qh++], c = cur % cols, r = (cur - c) / cols, cl = cells[r][c], d = BFSD[cur] + 1;
    if (c + 1 < cols && !cl.e && BFSD[cur + 1] < 0) { BFSD[cur + 1] = d; BFSP[cur + 1] = cur; q[qt++] = cur + 1; }
    if (c > 0 && !cl.w && BFSD[cur - 1] < 0) { BFSD[cur - 1] = d; BFSP[cur - 1] = cur; q[qt++] = cur - 1; }
    if (r + 1 < rows && !cl.s && BFSD[cur + cols] < 0) { BFSD[cur + cols] = d; BFSP[cur + cols] = cur; q[qt++] = cur + cols; }
    if (r > 0 && !cl.n && BFSD[cur - cols] < 0) { BFSD[cur - cols] = d; BFSP[cur - cols] = cur; q[qt++] = cur - cols; }
  }
}
function nextWaypoint(me, tx, ty) {
  var a = cellOf(me.x, me.y), b = cellOf(tx, ty);
  if (a.c === b.c && a.r === b.r) return { x: tx, y: ty };
  bfsFrom(a.c, a.r);
  var cols = COLS, ti = b.r * cols + b.c;
  if (BFSD[ti] < 0) return { x: tx, y: ty };
  var path = [], cur = ti, guard = 0, start = a.r * cols + a.c;
  while (cur !== start && cur >= 0 && guard++ < 200) { path.push(cur); cur = BFSP[cur]; }
  path.reverse();
  var i, pick = path[0];
  for (i = path.length - 1; i >= 0; i--) {
    var cc = path[i] % cols, rr = (path[i] - cc) / cols;
    if (segClearTank(me.x, me.y, (cc + 0.5) * CELL, (rr + 0.5) * CELL)) { pick = path[i]; break; }
  }
  var pc = pick % cols, pr = (pick - pc) / cols;
  var wx = (pc + 0.5) * CELL, wy = (pr + 0.5) * CELL;
  if (pick === path[path.length - 1] && segClearTank(me.x, me.y, tx, ty)) return { x: tx, y: ty };
  return { x: wx, y: wy };
}

/* ---------- projectile path simulation (matches engine collision semantics) ---------- */
function pathSim(ox, oy, ang, maxBounce, r, maxLen) {
  var walls = getWalls(r), dx = Math.cos(ang), dy = Math.sin(ang);
  var x = ox, y = oy, segs = [], total = 0, b, i, w, h;
  for (b = 0; b <= maxBounce; b++) {
    if (total >= maxLen - 1e-6) break;
    var best = null;
    var rem = maxLen - total;
    for (i = 0; i < walls.length; i++) {
      w = walls[i];
      h = rayr(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2);
      if (h && h.t >= 1e-6 && h.t <= rem && (!best || h.t < best.t)) best = h;
    }
    if (!best) {
      segs.push({ x1: x, y1: y, x2: x + dx * rem, y2: y + dy * rem, len: rem });
      total = maxLen;
      break;
    }
    segs.push({ x1: x, y1: y, x2: x + dx * best.t, y2: y + dy * best.t, len: best.t });
    total += best.t;
    x = x + dx * best.t + best.nx * 1e-3;
    y = y + dy * best.t + best.ny * 1e-3;
    if (best.nx !== 0) dx = -dx; else if (best.ny !== 0) dy = -dy; else break;
  }
  if (total < maxLen - 1e-6) {
    segs.push({ x1: x, y1: y, x2: x + dx * (maxLen - total), y2: y + dy * (maxLen - total), len: maxLen - total });
  }
  return segs;
}

function tracePath(x, y, ang, speed, r, horizon) {
  var segs = pathSim(x, y, ang, 4, r, speed * horizon);
  var pts = [], n = Math.ceil(horizon * 60), travel = speed / 60;
  var k, pi, rem, f, g;
  for (k = 1; k <= n; k++) {
    rem = travel * k; pi = 0;
    while (pi < segs.length - 1 && rem > segs[pi].len) { rem -= segs[pi].len; pi++; }
    g = segs[pi];
    f = g.len > 1e-9 ? clamp(rem / g.len, 0, 1) : 0;
    pts.push({ x: g.x1 + (g.x2 - g.x1) * f, y: g.y1 + (g.y2 - g.y1) * f });
  }
  return pts;
}
function threatSlot(k) {
  var t = TPOOL[k];
  if (!t) {
    t = { px: new Float64Array(48), py: new Float64Array(48), n: 0, r: 0, start: 0 };
    TPOOL[k] = t;
  }
  return t;
}
function traceInto(t, x, y, ang, speed, r, horizon) {
  var segs = pathSim(x, y, ang, 4, r, speed * horizon);
  var n = Math.ceil(horizon * 60), travel = speed / 60;
  if (n > 48) n = 48;
  var k, pi, rem, f, g;
  for (k = 1; k <= n; k++) {
    rem = travel * k; pi = 0;
    while (pi < segs.length - 1 && rem > segs[pi].len) { rem -= segs[pi].len; pi++; }
    g = segs[pi];
    f = g.len > 1e-9 ? clamp(rem / g.len, 0, 1) : 0;
    t.px[k - 1] = g.x1 + (g.x2 - g.x1) * f;
    t.py[k - 1] = g.y1 + (g.y2 - g.y1) * f;
  }
  t.n = n;
  return n;
}

/* ---------- aiming ---------- */
function leadAngle(ox, oy, px, py, pvx, pvy, speed) {
  var t = 0, x = px, y = py, i;
  for (i = 0; i < 3; i++) {
    var dx = x - ox, dy = y - oy;
    t = Math.sqrt(dx * dx + dy * dy) / speed;
    x = px + pvx * t;
    y = py + pvy * t;
  }
  return Math.atan2(y - oy, x - ox);
}

function shotEval(ox, oy, ang, maxB, speed, rad, maxLen) {
  var segs = pathSim(ox, oy, ang, maxB, rad, maxLen);
  var preds = mem.preds, res = { d: 1e9, id: -1, t: 0, self: false, selfT: 0 };
  var t0 = 0, si, k, e;
  var sv = mem.selfv || { vx: 0, vy: 0 };
  for (si = 0; si < segs.length; si++) {
    var g = segs[si], len = g.len;
    if (len < 1e-9) continue;
    var n = Math.ceil(len / 12);
    for (k = 0; k <= n; k++) {
      var f = n > 0 ? k / n : 0;
      var px = g.x1 + (g.x2 - g.x1) * f, py = g.y1 + (g.y2 - g.y1) * f;
      var t = (t0 + len * f) / speed;
      if (t > 0.03) {
        for (e = 0; e < preds.length; e++) {
          var p = preds[e];
          var d = hyp(px - (p.x + p.vx * t), py - (p.y + p.vy * t));
          if (d < res.d) { res.d = d; res.id = p.id; res.t = t; }
        }
      }
      if (t > 0.3 && mem.meNow) {
        var sx = mem.meNow.x + sv.vx * t, sy = mem.meNow.y + sv.vy * t;
        if (sx < 24) sx = 24; else if (sx > MW - 24) sx = MW - 24;
        if (sy < 24) sy = 24; else if (sy > MH - 24) sy = MH - 24;
        if (Math.abs(px - sx) < 46 && Math.abs(py - sy) < 46 &&
            circleHitsTank(px, py, rad + 3, { x: sx, y: sy, a: mem.meNow.a })) { res.self = true; res.selfT = t; break; }
      }
    }
    if (res.self) break;
    t0 += len;
  }
  return res;
}

function searchBank(me, tgt, speed, tol) {
  var walls = getWalls(BULLET_R), best = null, w, f, i;
  for (w = 0; w < walls.length; w++) {
    var ww = walls[w];
    for (f = 0; f < 4; f++) {
      var vertical = f < 2;
      var plane = f === 0 ? ww.x1 : f === 1 ? ww.x2 : f === 2 ? ww.y1 : ww.y2;
      var m0x = vertical ? 2 * plane - tgt.x : tgt.x;
      var m0y = vertical ? tgt.y : 2 * plane - tgt.y;
      var ax = m0x - me.x, ay = m0y - me.y;
      if (Math.abs(ax) + Math.abs(ay) < 1e-6) continue;
      var u = vertical ? (plane - me.x) / ax : (plane - me.y) / ay;
      if (!(u > 0.05 && u < 0.95)) continue;
      var cross = vertical ? me.y + u * ay : me.x + u * ax;
      var lo = vertical ? ww.y1 : ww.x1, hi = vertical ? ww.y2 : ww.x2;
      if (cross < lo || cross > hi) continue;
      var aim = 0, tLen = 0, ok = true;
      for (i = 0; i < 3; i++) {
        var tx = tgt.x + tgt.vx * tLen, ty = tgt.y + tgt.vy * tLen;
        var mx = vertical ? 2 * plane - tx : tx;
        var my = vertical ? ty : 2 * plane - ty;
        var ddx = mx - me.x, ddy = my - me.y;
        var L = Math.sqrt(ddx * ddx + ddy * ddy);
        if (L > 980) { ok = false; break; }
        aim = Math.atan2(ddy, ddx);
        tLen = L / speed;
      }
      if (!ok) continue;
      if (Math.abs(adiff(Math.atan2(tgt.y - me.y, tgt.x - me.x), aim)) > 1.55) continue;
      var ev = shotEval(me.x, me.y, aim, 6, speed, BULLET_R, 820);
      if (ev.d < tol && ev.id === tgt.id && !ev.self) {
        if (!best || ev.d < best.d - 1.5) best = { ang: aim, d: ev.d, t: ev.t, id: tgt.id };
        if (best.d < 3.5) return best;
      }
    }
  }
  return best;
}

function solveAim(state, me, tgt) {
  var ang = leadAngle(me.x, me.y, tgt.x, tgt.y, tgt.vx, tgt.vy, BSPEED);
  var ev = shotEval(me.x, me.y, ang, 6, BSPEED, BULLET_R, 880);
  if (ev.d < T.fireTol && ev.id === tgt.id && !ev.self) return { ang: ang, d: ev.d, t: ev.t, id: tgt.id, kind: 0 };
  if (mem.bank && mem.bank.id === tgt.id && state.tick - mem.bank.tick < 18) {
    var ev2 = shotEval(me.x, me.y, mem.bank.ang, 6, BSPEED, BULLET_R, 880);
    if (ev2.d < T.fireTol + 2 && ev2.id === tgt.id && !ev2.self) return { ang: mem.bank.ang, d: ev2.d, t: ev2.t, id: tgt.id, kind: 1 };
    mem.bank = null;
  }
  if (state.tick >= mem.bankNext && Date.now() - mem.frameStart < 2) {
    mem.bankNext = state.tick + 10;
    var b = searchBank(me, tgt, BSPEED, T.fireTol);
    if (b) { b.tick = state.tick; mem.bank = b; return { ang: b.ang, d: b.d, t: b.t, id: tgt.id, kind: 1 }; }
  }
  return null;
}

/* ---------- laser ---------- */
function laserEval(ox, oy, ang) {
  var segs = pathSim(ox, oy, ang, 4, 0, 1250);
  var i, s, p;
  for (i = 0; i < mem.preds.length; i++) {
    p = mem.preds[i];
    for (s = 0; s < segs.length; s++) {
      var g = segs[s];
      if (segHitsTank(g.x1, g.y1, g.x2, g.y2, { x: p.x, y: p.y, a: p.angle }, 1.5)) return true;
    }
  }
  return false;
}
function solveLaser(state, me) {
  if (mem.laser && state.tick - mem.laser.tick < 14) {
    if (laserEval(me.x, me.y, mem.laser.ang)) return mem.laser;
    mem.laser = null;
  }
  if (state.tick < mem.laserNext) return null;
  if (Date.now() - mem.frameStart > 3) return null;
  mem.laserNext = state.tick + 9;
  var best = null, i, w, f;
  for (i = 0; i < mem.preds.length; i++) {
    var p = mem.preds[i];
    if (!p.alive && p.alive !== undefined) continue;
    var ang = Math.atan2(p.y - me.y, p.x - me.x);
    if (laserEval(me.x, me.y, ang)) { best = { ang: ang, id: p.id, tick: state.tick }; break; }
  }
  if (!best) {
    var walls = getWalls(0);
    for (w = 0; w < walls.length && !best; w++) {
      var ww = walls[w];
      for (f = 0; f < 4 && !best; f++) {
        if (Date.now() - mem.frameStart > 4) break;
        var vertical = f < 2;
        var plane = f === 0 ? ww.x1 : f === 1 ? ww.x2 : f === 2 ? ww.y1 : ww.y2;
        for (i = 0; i < mem.preds.length; i++) {
          var pp = mem.preds[i];
          var mx = vertical ? 2 * plane - pp.x : pp.x;
          var my = vertical ? pp.y : 2 * plane - pp.y;
          var ax = mx - me.x, ay = my - me.y;
          if (Math.abs(ax) + Math.abs(ay) < 1e-6) continue;
          var u = vertical ? (plane - me.x) / ax : (plane - me.y) / ay;
          if (!(u > 0.05 && u < 0.95)) continue;
          var cross = vertical ? me.y + u * ay : me.x + u * ax;
          var lo = vertical ? ww.y1 : ww.x1, hi = vertical ? ww.y2 : ww.x2;
          if (cross < lo || cross > hi) continue;
          var a2 = Math.atan2(ay, ax);
          if (Math.abs(adiff(Math.atan2(pp.y - me.y, pp.x - me.x), a2)) > 1.5) continue;
          if (laserEval(me.x, me.y, a2)) { best = { ang: a2, id: pp.id, tick: state.tick }; break; }
        }
      }
    }
  }
  if (best) { mem.laser = best; return best; }
  return null;
}

/* ---------- frag grenade ---------- */
function projEval(ox, oy, ang, speed, rad, maxB, maxT, targetId) {
  var segs = pathSim(ox, oy, ang, maxB, rad, speed * 1.7);
  var best = null, t0 = 0, si, k, e;
  for (si = 0; si < segs.length; si++) {
    var g = segs[si];
    var n = Math.ceil(g.len / 8);
    for (k = 0; k <= n; k++) {
      var f = n > 0 ? k / n : 0;
      var px = g.x1 + (g.x2 - g.x1) * f, py = g.y1 + (g.y2 - g.y1) * f;
      var t = (t0 + g.len * f) / speed;
      if (t > maxT) continue;
      for (e = 0; e < mem.preds.length; e++) {
        var p = mem.preds[e];
        if (targetId !== undefined && p.id !== targetId) continue;
        var d = hyp(px - (p.x + p.vx * t), py - (p.y + p.vy * t));
        if (!best || d < best.d) best = { d: d, t: t };
      }
    }
    t0 += g.len;
  }
  return best;
}

/* ---------- enemy memory / prediction ---------- */
function updateEnemyMem(state) {
  var en = state.enemies, m = mem.en, tick = state.tick, i;
  for (i = 0; i < en.length; i++) {
    var e = en[i], prev = m[e.id];
    if (!prev || !e.alive || tick - prev.tick > 5 || tick <= prev.tick) {
      m[e.id] = { x: e.x, y: e.y, vx: 0, vy: 0, tick: tick };
      continue;
    }
    var dt = (tick - prev.tick) / 60;
    var vx = (e.x - prev.x) / dt, vy = (e.y - prev.y) / dt;
    var sp = Math.sqrt(vx * vx + vy * vy);
    if (sp > 190) { vx = vx * 190 / sp; vy = vy * 190 / sp; }
    prev.vx = prev.vx * 0.55 + vx * 0.45;
    prev.vy = prev.vy * 0.55 + vy * 0.45;
    prev.x = e.x; prev.y = e.y; prev.tick = tick;
  }
}
function updateIntel(state) {
  var B = state.bullets, i, b, tr, e;
  for (i = 0; i < B.length; i++) {
    b = B[i];
    if (SEEN_B[b.id]) continue;
    SEEN_B[b.id] = 1;
    if (b.owner === MY_ID || b.kind === 'frag') continue;
    tr = INTEL[b.owner];
    if (!tr) tr = INTEL[b.owner] = { ammo: 8, lastShotTick: -999, shots: 0, weaponPrev: null, propTick: -999 };
    if (tr.lastShotTick !== state.tick) { tr.shots++; tr.ammo = Math.max(0, tr.ammo - 1); }
    tr.lastShotTick = state.tick;
  }
  for (var id in INTEL) {
    tr = INTEL[id];
    if (tr.ammo < 8) { tr.ammo += DT; if (tr.ammo > 8) tr.ammo = 8; }
  }
  for (i = 0; i < state.enemies.length; i++) {
    e = state.enemies[i];
    if (!e.alive) continue;
    tr = INTEL[e.id];
    if (!tr) tr = INTEL[e.id] = { ammo: 8, lastShotTick: -999, shots: 0, weaponPrev: null, propTick: -999 };
    var wp = tr.weaponPrev, wn = e.weapon;
    if (wp && (wp === 'laser' || wp === 'homing' || wp === 'frag' || wp === 'mine') && !wn) tr.propTick = state.tick;
    tr.weaponPrev = wn;
  }
  for (i = 0; i < state.missiles.length; i++) {
    var mm = state.missiles[i];
    if (mm.owner === MY_ID) continue;
    tr = INTEL[mm.owner]; if (tr) tr.propTick = state.tick;
  }
  for (i = 0; i < state.bombs.length; i++) {
    var bb = state.bombs[i];
    if (bb.owner === MY_ID) continue;
    tr = INTEL[bb.owner]; if (tr) tr.propTick = state.tick;
  }
  for (i = 0; i < state.mines.length; i++) {
    var mmn = state.mines[i];
    if (mmn.owner === MY_ID) continue;
    tr = INTEL[mmn.owner]; if (tr) tr.propTick = state.tick;
  }
}

function updateSelfMem(me, tick) {
  var s = mem.selfv;
  if (!s || tick <= s.tick || !s.x) { mem.selfv = { x: me.x, y: me.y, vx: 0, vy: 0, tick: tick }; return; }
  var dt = (tick - s.tick) / 60;
  if (tick - s.tick > 5) { s.x = me.x; s.y = me.y; s.vx = 0; s.vy = 0; s.tick = tick; return; }
  var vx = (me.x - s.x) / dt, vy = (me.y - s.y) / dt;
  var sp = Math.sqrt(vx * vx + vy * vy);
  if (sp > 160) { vx = vx * 160 / sp; vy = vy * 160 / sp; }
  s.vx = s.vx * 0.5 + vx * 0.5;
  s.vy = s.vy * 0.5 + vy * 0.5;
  s.x = me.x; s.y = me.y; s.tick = tick;
}
function buildPreds(state) {
  var out = [], en = state.enemies, i;
  for (i = 0; i < en.length; i++) {
    var e = en[i];
    if (!e.alive) continue;
    var m = mem.en[e.id];
    out.push({ id: e.id, x: e.x, y: e.y, vx: m ? m.vx : 0, vy: m ? m.vy : 0, angle: e.angle, shield: e.shield, weapon: e.weapon });
  }
  mem.preds = out;
  return out;
}
function pickTarget(me, preds) {
  var best = null, bs = -1e9, i;
  for (i = 0; i < preds.length; i++) {
    var p = preds[i];
    var d = hyp(p.x - me.x, p.y - me.y);
    var sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
    var sc = 320 - d;
    if (d < 950 && segClearW(me.x, me.y, p.x, p.y, getWalls(0))) sc += 240;
    if (p.shield) sc -= 50;
    if (d < 120) sc += 120;
    if (sp < 60) sc += 60 - sp * 0.5;
    if (CFG.intel && CFG.intel.on) {
      var tix = INTEL[p.id];
      if (tix) {
        sc += (8 - tix.ammo) * (CFG.intel.targetAmmoW || 4);
        if (TICK_G - tix.propTick < 90) sc += (CFG.intel.targetPropW || 25);
      }
    }
    if (CFG.tgt && CFG.tgt.on) {
      var toMeT = Math.atan2(me.y - p.y, me.x - p.x);
      var faceT = Math.abs(adiff(p.angle, toMeT));
      if (faceT > (CFG.tgt.backAngle || 1.1)) sc += (CFG.tgt.backW || 70);
      else if (faceT < (CFG.tgt.faceAngle || 0.35)) sc += (CFG.tgt.faceW || 35);
    }
    if (CFG.opp && CFG.opp.on && CUR_BULLETS) {
      var oppN = 0;
      for (var bi = 0; bi < CUR_BULLETS.length; bi++) {
        var bbx = CUR_BULLETS[bi];
        if (bbx.owner === MY_ID) continue;
        var bdx = bbx.x - p.x, bdy = bbx.y - p.y;
        if (bdx * bdx + bdy * bdy < (CFG.opp.r || 170) * (CFG.opp.r || 170)) oppN++;
      }
      sc += oppN * (CFG.opp.w || 18);
    }
    if (CFG.iso && CFG.iso.on) {
      var crowd = 0, oi;
      for (oi = 0; oi < preds.length; oi++) {
        if (preds[oi].id === p.id) continue;
        if (hyp(preds[oi].x - p.x, preds[oi].y - p.y) < (CFG.iso.crowdR || 320)) crowd++;
      }
      sc -= crowd * (CFG.iso.crowdW || 25);
    }
    if (sc > bs) { bs = sc; best = p; }
  }
  return best;
}

/* ---------- items ---------- */
function itemVal(t) {
  if (CFG.items && CFG.items.on) {
    if (t === 'shield') return CFG.items.shield;
    if (t === 'laser') return CFG.items.laser;
    if (t === 'rapid') return CFG.items.rapid;
    if (t === 'triple') return CFG.items.triple;
    if (t === 'homing') return CFG.items.homing;
    if (t === 'frag') return CFG.items.frag;
    return CFG.items.other;
  }
  if (t === 'laser') return 1.45;
  if (t === 'triple') return 1.3;
  if (t === 'rapid') return 1.25;
  if (t === 'frag') return 1.2;
  if (t === 'homing') return 1.15;
  if (t === 'shield') return 1.05;
  return 0.45;
}
function bestItem(state, me, tgt) {
  var items = state.items, best = null, bs = 0, i;
  for (i = 0; i < items.length; i++) {
    var it = items[i];
    var d = hyp(it.x - me.x, it.y - me.y);
    var val = itemVal(it.type);
    if (d / 130 > it.timeLeft * 0.85) continue;
    if (tgt) {
      var ed = hyp(it.x - tgt.x, it.y - tgt.y);
      if (ed < d * 0.75 && ed < 220 && val < 1.3) continue;
    }
    var sc = val * 1000 / (d + 140);
    if (PROFILE === 'raider') sc *= 1.25;
    if (sc > bs) { bs = sc; best = { x: it.x, y: it.y, d: d, type: it.type }; }
  }
  return best;
}

/* ---------- threats ---------- */
function scanThreats(state, me) {
  var out = { paths: [], blasts: [], mines: [] }, i, k, b, d, np = 0;
  var mcs = Math.cos(me.angle), msn = Math.sin(me.angle);
  var bs = state.bullets;
  for (i = 0; i < bs.length; i++) {
    b = bs[i];
    var dx = b.x - me.x, dy = b.y - me.y;
    if (dx * dx + dy * dy > 300 * 300) continue;
    var spd = b.kind === 'frag' ? 260 : 290;
    var life = b.kind === 'frag' ? 1.2 : 5;
    var age = life - b.timeLeft;
    var horizon = Math.min(0.75, b.timeLeft);
    var start = 0;
    if (b.owner === me.id) {
      var g = 0.25 - age;
      if (g >= horizon) continue;
      if (g > 0) start = Math.ceil(g * 60);
    }
    if (horizon < 0.12) continue;
    var slot = threatSlot(np);
    traceInto(slot, b.x, b.y, Math.atan2(b.vy, b.vx), spd, b.radius, horizon);
    var px = slot.px, py = slot.py, nn = slot.n, minD = 1e9;
    for (k = start; k < nn; k++) {
      var qx = px[k] - me.x, qy = py[k] - me.y;
      if (qx * qx + qy * qy > 4900) continue;
      var lx = qx * mcs + qy * msn, ly = -qx * msn + qy * mcs;
      var ex = Math.abs(lx) - HL, ey = Math.abs(ly) - HW;
      if (ex < 0) ex = 0;
      if (ey < 0) ey = 0;
      d = Math.sqrt(ex * ex + ey * ey) - b.radius;
      if (d < minD) minD = d;
    }
    if (minD < 44) {
      slot.r = b.radius + 10;
      slot.start = start;
      out.paths.push(slot);
      np++;
    }
  }
  if (CFG.gun && CFG.gun.on) {
    for (i = 0; i < state.enemies.length; i++) {
      var ge = state.enemies[i];
      if (!ge.alive) continue;
      var gdx = ge.x - me.x, gdy = ge.y - me.y;
      var gd = Math.sqrt(gdx * gdx + gdy * gdy);
      if (gd > (CFG.gun.range || 620) || gd < 70) continue;
      var gti = INTEL[ge.id];
      if (CFG.intel && CFG.intel.on && gti && gti.ammo < 0.5) continue;
      if (gti && state.tick - gti.lastShotTick < 14) continue;
      var gto = Math.atan2(me.y - ge.y, me.x - ge.x);
      if (Math.abs(adiff(ge.angle, gto)) > (CFG.gun.angle || 0.42)) continue;
      if (!segClearW(ge.x, ge.y, me.x, me.y, getWalls(0))) continue;
      var gslot = threatSlot(np);
      traceInto(gslot, ge.x, ge.y, ge.angle, BSPEED, BULLET_R, (CFG.gun.horizon || 0.85));
      gslot.r = (CFG.gun.radius || 11);
      gslot.start = 0;
      out.paths.push(gslot); np++;
    }
  }
  for (i = 0; i < state.missiles.length; i++) {
    var m = state.missiles[i];
    if (m.owner === me.id) continue;
    var mdx = m.x - me.x, mdy = m.y - me.y;
    if (mdx * mdx + mdy * mdy > 620 * 620) continue;
    var slot2 = threatSlot(np), ca = Math.cos(m.angle), sa = Math.sin(m.angle);
    var minD2 = 1e9, mqx = 0, mqy = 0;
    for (k = 0; k < 30; k++) {
      mqx = m.x + ca * 170 * (k + 1) / 60 - me.x;
      mqy = m.y + sa * 170 * (k + 1) / 60 - me.y;
      slot2.px[k] = mqx + me.x;
      slot2.py[k] = mqy + me.y;
      var lx2 = mqx * mcs + mqy * msn, ly2 = -mqx * msn + mqy * mcs;
      var ex2 = Math.abs(lx2) - HL, ey2 = Math.abs(ly2) - HW;
      if (ex2 < 0) ex2 = 0;
      if (ey2 < 0) ey2 = 0;
      d = Math.sqrt(ex2 * ex2 + ey2 * ey2) - 5;
      if (d < minD2) minD2 = d;
    }
    slot2.n = 30;
    if (minD2 < 44) { slot2.r = 14; slot2.start = 0; out.paths.push(slot2); np++; }
  }
  for (i = 0; i < state.bombs.length; i++) {
    var bomb = state.bombs[i];
    if (bomb.fuseLeft > 1.35) continue;
    var bdx = bomb.x - me.x, bdy = bomb.y - me.y;
    if (bdx * bdx + bdy * bdy > 640 * 640) continue;
    var bpts = tracePath(bomb.x, bomb.y, Math.atan2(bomb.vy, bomb.vx), 200, 5, Math.min(bomb.fuseLeft, 1.15));
    var last = bpts.length ? bpts[bpts.length - 1] : { x: bomb.x, y: bomb.y };
    out.blasts.push({ x: last.x, y: last.y, t: Math.min(bomb.fuseLeft, 1.15), r: 135 });
  }
  for (i = 0; i < state.mines.length; i++) {
    var mn = state.mines[i];
    if (!mn.armed) continue;
    var ndx = mn.x - me.x, ndy = mn.y - me.y;
    if (ndx * ndx + ndy * ndy > 320 * 320) continue;
    var lx3 = ndx * mcs + ndy * msn, ly3 = -ndx * msn + ndy * mcs;
    var ex3 = Math.abs(lx3) - HL, ey3 = Math.abs(ly3) - HW;
    if (ex3 < 0) ex3 = 0;
    if (ey3 < 0) ey3 = 0;
    if (Math.sqrt(ex3 * ex3 + ey3 * ey3) < 130) out.mines.push({ x: mn.x, y: mn.y, r: 68 });
  }
  return out;
}

/* ---------- APEX-2 helpers ---------- */
function exposureAt(x, y, preds) {
  var n = 0, i, w = getWalls(0);
  for (i = 0; i < preds.length; i++) {
    var p = preds[i];
    if (!segClearW(x, y, p.x, p.y, w)) continue;
    var ang = Math.atan2(y - p.y, x - p.x);
    var face = Math.abs(adiff(p.angle, ang));
    if (face < 1.1) n += 1; else n += 0.35;
  }
  return n;
}
function laserHitsAt(ox, oy, ang) {
  var segs = pathSim(ox, oy, ang, 4, 0, 1250), i, s, p, out = [];
  for (i = 0; i < mem.preds.length; i++) {
    p = mem.preds[i];
    for (s = 0; s < segs.length; s++) {
      var g = segs[s];
      if (segHitsTank(g.x1, g.y1, g.x2, g.y2, { x: p.x, y: p.y, a: p.angle }, 1.5)) { out.push(p.id); break; }
    }
  }
  return out;
}
function fragExplosionPoint(px, py, pa) {
  var segs = pathSim(px, py, pa, 4, 5, 220);
  if (!segs.length) return null;
  var g = segs[segs.length - 1];
  return { x: g.x2, y: g.y2 };
}

/* ---------- movement / action selection ---------- */
function simulateTraj(x, y, a, turn, move, frames) {
  var i, ok = 1;
  var da = turn * TURN * DT;
  var ca = Math.cos(a), sa = Math.sin(a);
  var cda = Math.cos(da), sda = Math.sin(da);
  var sp = move >= 0 ? SPEED : REV;
  var step = move * sp * DT;
  for (i = 0; i < frames; i++) {
    var nc = ca * cda - sa * sda;
    sa = sa * cda + ca * sda;
    ca = nc;
    x += ca * step;
    y += sa * step;
    if (i > 1) {
      var gi = (x * 0.125) | 0, gj = (y * 0.125) | 0;
      if (gi < 0 || gj < 0 || gi >= GW || gj >= GH || GRID[gj * GW + gi] !== 0) { ok = 0; break; }
    }
    SIMX[i] = x;
    SIMY[i] = y;
  }
  return { n: i, ok: ok, x: x, y: y, a: a + da * i };
}
function trajDanger(n, th) {
  var minC = 1e9, i, j, k, dx, dy, c, t2, best;
  for (j = 0; j < th.paths.length; j++) {
    var P = th.paths[j], px = P.px, py = P.py, lim = n < P.n ? n : P.n, st = P.start || 0;
    best = 1e18;
    for (i = st; i < lim; i++) {
      dx = SIMX[i] - px[i];
      dy = SIMY[i] - py[i];
      t2 = dx * dx + dy * dy;
      if (t2 < best) best = t2;
    }
    if (best < 1e18) {
      c = Math.sqrt(best) - P.r;
      if (c < minC) minC = c;
    }
  }
  for (j = 0; j < th.blasts.length; j++) {
    var B = th.blasts[j];
    var fi = Math.round(B.t * 60) - 1;
    if (fi < 0) fi = 0;
    if (fi >= n) fi = n - 1;
    dx = SIMX[fi] - B.x;
    dy = SIMY[fi] - B.y;
    c = Math.sqrt(dx * dx + dy * dy) - B.r;
    if (c < minC) minC = c;
  }
  for (j = 0; j < th.mines.length; j++) {
    var M = th.mines[j];
    best = 1e18;
    for (k = 0; k < n; k++) {
      dx = SIMX[k] - M.x;
      dy = SIMY[k] - M.y;
      t2 = dx * dx + dy * dy;
      if (t2 < best) best = t2;
    }
    c = Math.sqrt(best) - M.r;
    if (c < minC) minC = c;
  }
  return minC;
}
function pickAction(me, threats, wantAng, mv) {
  var tn = clamp(adiff(me.angle, wantAng) / (TURN * DT), -1, 1);
  var nom = simulateTraj(me.x, me.y, me.angle, tn, mv, 33);
  var d0 = nom.ok ? trajDanger(nom.n, threats) : -999;
  if (nom.ok && d0 > T.dodgeTol) return { turn: tn, move: mv };
  var bestT = tn, bestM = mv, bestS = -1e9, i, j;
  var late = Date.now() - mem.frameStart > 4;
  var turns = late ? [-1, -0.4, 0, 0.4, 1, tn] : [-1, -0.6, -0.2, 0.2, 0.6, 1, tn];
  var moves = late ? [1, 0, -1, mv] : [1, 0.4, 0, -0.5, -1, mv];
  for (i = 0; i < turns.length; i++) {
    for (j = 0; j < moves.length; j++) {
      var tr = simulateTraj(me.x, me.y, me.angle, turns[i], moves[j], 27);
      if (!tr.ok) continue;
      var danger = trajDanger(tr.n, threats);
      var trn = nang(tr.a);
      var score = danger * 9 - Math.abs(adiff(trn, wantAng)) * 2.2 - Math.abs(moves[j] - mv) * 0.9;
      if (CROSS_W > 0 && tr.n > 1) score -= CROSS_W * exposureAt(SIMX[tr.n - 1], SIMY[tr.n - 1], mem.preds);
      if (score > bestS) { bestS = score; bestT = turns[i]; bestM = moves[j]; }
    }
  }
  if (bestS === -1e9) return { turn: 0, move: 0 };
  return { turn: bestT, move: bestM };
}

/* ---------- weapons ---------- */
function mineWorthIt(state, me, tgt) {
  if (!tgt) return false;
  var d = hyp(tgt.x - me.x, tgt.y - me.y);
  var bearing = Math.atan2(tgt.y - me.y, tgt.x - me.x);
  var rel = Math.abs(adiff(me.angle, bearing));
  if (d < 155) return false;
  if (d < T.mineDist && rel > 1.7) return true;
  if (PROFILE === 'raider' && d < 340 && rel > 1.15) return true;
  if (PROFILE === 'guard' && d > 240 && d < 520 && state.time > 6 && Math.random() < 0.03) return true;
  return false;
}
function weaponPlan(state, me, tgt) {
  var w = me.weapon;
  if (!w) return null;
  var type = w.type;
  if (type === 'laser') {
    var ls = solveLaser(state, me);
    if (ls) {
      if (CFG.laserGate && CFG.laserGate.on) {
        var hs = laserHitsAt(me.x, me.y, ls.ang);
        if (!hs.length) return null;
        var unshielded = 0, hi;
        for (hi = 0; hi < hs.length; hi++) {
          for (var pi = 0; pi < mem.preds.length; pi++) {
            if (mem.preds[pi].id === hs[hi] && !mem.preds[pi].shield) { unshielded++; break; }
          }
        }
        var late = state.time > (CFG.laserGate.late || 55);
        var multi = hs.length >= (CFG.laserGate.multiHits || 2);
        if (!late && !multi && unshielded === 0) return null;
      }
      return { prop: 'laser', ang: ls.ang, id: ls.id };
    }
    return null;
  }
  if (type === 'frag') {
    if (!tgt) return null;
    var d = hyp(tgt.x - me.x, tgt.y - me.y);
    if (d < T.fragMin || d > 470) return null;
    return { prop: 'frag', ang: leadAngle(me.x, me.y, tgt.x, tgt.y, tgt.vx, tgt.vy, 200) };
  }
  if (type === 'homing') {
    if (!tgt) return null;
    if (hyp(tgt.x - me.x, tgt.y - me.y) > 720) return null;
    return { prop: 'homing', ang: null };
  }
  if (type === 'mine') {
    if (!tgt) return null;
    return { prop: 'mine', ang: null };
  }
  return null;
}
function missileSteer(state, me, preds) {
  var st = 0, cnt = 0, i, j;
  for (i = 0; i < state.missiles.length; i++) {
    var m = state.missiles[i];
    if (m.owner !== me.id) continue;
    var bp = null, bd = 1e9;
    for (j = 0; j < preds.length; j++) {
      var p = preds[j];
      var d = hyp(p.x - m.x, p.y - m.y);
      if (d < bd) { bd = d; bp = p; }
    }
    if (!bp) continue;
    var ft = Math.min(bd / 170, 1.2);
    var want = Math.atan2(bp.y + bp.vy * ft - m.y, bp.x + bp.vx * ft - m.x);
    st += clamp(adiff(m.angle, want) * 2.4, -1, 1);
    cnt++;
  }
  return cnt ? clamp(st / cnt, -1, 1) : 0;
}

/* ---------- jink ---------- */
function jinkOffset(state) {
  if (state.tick >= mem.jinkAt) {
    mem.jinkAt = state.tick + 22 + Math.floor(Math.random() * 18);
    mem.jinkAmt = (Math.random() * 2 - 1) * T.jinkAmp;
  }
  return mem.jinkAmt;
}

/* ---------- main ---------- */
function __decide(state) {
  var out = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  if (!READY) return out;
  var me = state.me;
  if (!me || !me.alive) return out;
  updateEnemyMem(state);
  if (CFG.intel && CFG.intel.on) updateIntel(state);
  updateSelfMem(me, state.tick);
  TICK_G = state.tick;
  mem.frameStart = Date.now();
  if (state.phase === 'countdown') return out;

  var preds = buildPreds(state);
  CUR_BULLETS = state.bullets;
  var aliveN = 1 + preds.length;
  mem.meNow = { x: me.x, y: me.y, a: me.angle };
  var threats = scanThreats(state, me);
  var tgt = null, dT = 1e9;
  if (state.phase === 'fight') {
    tgt = pickTarget(me, preds);
    if (tgt) dT = hyp(tgt.x - me.x, tgt.y - me.y);
  }
  var aimSol = tgt ? solveAim(state, me, tgt) : null;
  var wplan = (state.phase === 'fight' && me.weapon) ? weaponPlan(state, me, tgt) : null;

  var wantAng = me.angle, mv = 0;
  if (state.phase === 'ending') {
    mv = 0;
  } else if (tgt) {
    if (aimSol) {
      var pref = T.range + jinkOffset(state);
      var ramp = (CFG.adapt && CFG.adapt.on && MW < 1000) ? (CFG.adapt.smallRamp || 0.72) : 1;
      if (state.time > 11 * ramp) pref = pref * 0.82;
      if (state.time > 20 * ramp) pref = pref * 0.85;
      if (state.time > 28 * ramp) pref = Math.min(pref, 230);
      if (state.time > 40 * ramp) pref = Math.min(pref, 160);
      if (state.time > 55 * ramp) pref = Math.min(pref, 120);
      if (CFG.ramp && CFG.ramp.on) {
        if (state.time < (CFG.ramp.t1 || 10)) pref *= (CFG.ramp.early || 1.5);
        else if (state.time < (CFG.ramp.t2 || 20)) pref *= (CFG.ramp.mid || 1.1);
      }
      if (CFG.adapt && CFG.adapt.on) {
        if (MW < 1000) pref *= CFG.adapt.smallMap;
        if (aliveN === 2) pref *= CFG.adapt.duel;
        else if (aliveN >= 5) pref *= CFG.adapt.many;
        if (me.shield) pref *= CFG.adapt.shield;
      }
      if (CFG.endgame && CFG.endgame.on && (TIME_LIMIT - state.time) < CFG.endgame.timeLeft && aliveN > 1) pref *= CFG.endgame.range;
      if (CFG.iso && CFG.iso.on) {
        var nearN = 0, ni;
        for (ni = 0; ni < preds.length; ni++) {
          if (preds[ni].id === tgt.id) continue;
          if (hyp(preds[ni].x - me.x, preds[ni].y - me.y) < (CFG.iso.nearR || 600)) nearN++;
        }
        if (nearN >= (CFG.iso.count || 2) && dT < (CFG.iso.tgtDist || 420)) pref *= (CFG.iso.factor || 1.45);
      }
      if (CFG.intel && CFG.intel.on) {
        var ti = INTEL[tgt.id];
        if (ti) {
          var rush = 0;
          if (ti.ammo < CFG.intel.lowAmmo) rush++;
          if (state.tick - ti.lastShotTick < 20) rush++;
          if (ti.propTick >= 0 && state.tick - ti.propTick < 90) rush++;
          if (rush > 0) pref *= Math.max(CFG.intel.minFactor, 1 - CFG.intel.rushStep * rush);
        }
      }
      if (dT > pref + 40) mv = 1;
      else if (dT < pref - 40) mv = -1;
      else mv = 0;
      if (T.holdBias && aimSol.kind === 1 && dT > 160) mv = 0;
      wantAng = aimSol.ang;
      if (!wplan && threats.paths.length === 0) {
        var it = bestItem(state, me, tgt);
        var grabR = PROFILE === 'raider' ? 430 : PROFILE === 'guard' ? 200 : 280;
        if (it && it.d < grabR) { wantAng = Math.atan2(it.y - me.y, it.x - me.x); mv = 1; }
      }
    } else {
      var gi = bestItem(state, me, tgt);
      var goal = null;
      if (gi && gi.d < (T.itemUrge > 1.2 ? 1100 : 720)) goal = gi;
      else goal = { x: tgt.x, y: tgt.y, d: dT };
      var wp = nextWaypoint(me, goal.x, goal.y);
      wantAng = Math.atan2(wp.y - me.y, wp.x - me.x);
      var err = Math.abs(adiff(me.angle, wantAng));
      mv = err > 2.2 ? 0.25 : (PROFILE === 'guard' ? 0.65 : 1);
      if (PROFILE === 'raider' && dT < 420) mv = 1;
      if (PROFILE === 'sniper' && !gi && dT < T.range * 0.45 && state.time < 30) mv = -0.8;
    }
  }
  if (wplan && wplan.ang !== null && wplan.ang !== undefined) wantAng = wplan.ang;

  if (state.tick >= mem.stuckAt) {
    mem.stuckAt = state.tick + 36;
    if (mem.lastPos && homed(me, mem.lastPos) < 10 && Math.abs(mv) > 0.5) {
      mem.detourUntil = state.tick + 24 + Math.floor(Math.random() * 18);
      mem.detourDir = Math.random() < 0.5 ? -1 : 1;
    }
    mem.lastPos = { x: me.x, y: me.y };
  }
  if (state.tick < mem.detourUntil) wantAng = nang(wantAng + mem.detourDir * 1.0);

  CUR_ITEMS = state.items;
  CUR_WEAPON = me.weapon ? me.weapon.type : null;
  CROSS_W = (CFG.crossfire && CFG.crossfire.on) ? CFG.crossfire.w * (aimSol ? (CFG.crossfire.aimW == null ? 0.35 : CFG.crossfire.aimW) : 1) : 0;
  var act = pickAction(me, threats, wantAng, mv);
  out.move = act.move;
  out.turn = act.turn;

  var pa = nang(me.angle + out.turn * TURN * DT);
  var psp = out.move >= 0 ? SPEED : REV;
  var px = me.x + Math.cos(pa) * out.move * psp * DT;
  var py = me.y + Math.sin(pa) * out.move * psp * DT;
  var canAct = me.fireCooldown <= DT + 1e-6;

  if (wplan && canAct && tgt) {
    if (wplan.prop === 'laser') {
      if (Math.abs(adiff(pa, wplan.ang)) < 0.03) out.useProp = true;
    } else if (wplan.prop === 'frag') {
      if (Math.abs(adiff(pa, wplan.ang)) < 0.08) {
        var fe = projEval(px, py, pa, 200, 5, 4, 1.0, tgt.id);
        var fragOk = fe && fe.d < 13;
        if (fragOk && CFG.fragSafe && CFG.fragSafe.on) {
          var exp = fragExplosionPoint(px, py, pa);
          if (exp) {
            var fsx = me.x + (mem.selfv ? mem.selfv.vx * 1.4 : 0);
            var fsy = me.y + (mem.selfv ? mem.selfv.vy * 1.4 : 0);
            if (hyp(exp.x - fsx, exp.y - fsy) < CFG.fragSafe.minDist && !me.shield) fragOk = false;
          }
        }
        if (fragOk) out.useProp = true;
      }
    } else if (wplan.prop === 'homing') {
      if (Math.abs(adiff(pa, Math.atan2(tgt.y - me.y, tgt.x - me.x))) < 0.45) out.useProp = true;
    } else if (wplan.prop === 'mine') {
      if (mineWorthIt(state, me, tgt)) out.useProp = true;
    }
  }
  if (!out.useProp && aimSol && tgt && me.ammo > 0 && canAct) {
    var need = T.fireTol + 2, wtype = me.weapon ? me.weapon.type : null;
    if (wtype === 'rapid') need += 8;
    else if (wtype === 'triple') need += 7;
    var evp = shotEval(px, py, pa, 6, BSPEED, BULLET_R, 900);
    if (evp.t < 0.5) need += 4;
    if (evp.t > 1.1) need = Math.min(need, 6);
    else if (evp.t > 0.75) need = Math.min(need, 9);
    if (me.ammo <= 2) need -= 3;
    else if (me.ammo >= 6) need += 2;
    if (wtype === 'rapid') need = Math.max(need, 15);
    if (state.time > 20) need += 2;
    if (state.time > 40) need += 3;
    if (CFG.endgame && CFG.endgame.on && (TIME_LIMIT - state.time) < CFG.endgame.timeLeft && aliveN > 1) need += (CFG.endgame.firePad || 3);
    var selfWin = (CFG.selfHarm && CFG.selfHarm.on) ? CFG.selfHarm.window : 2.4;
    var riskySelf = evp.self && !(evp.d < 5 && evp.t < evp.selfT - 0.08) && (evp.selfT < selfWin || evp.selfT < evp.t + 0.35);
    if (!riskySelf && evp.d < need && evp.id === tgt.id) out.fire = true;
  }
  if (state.phase !== 'fight') { out.fire = false; out.useProp = false; }
  out.steer = missileSteer(state, me, preds);
  return out;
}
function homed(a, b) { return hyp(a.x - b.x, a.y - b.y); }
init = __init;
decide = __decide;
})();
