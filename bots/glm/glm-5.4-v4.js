// =====================================================================
//  TANK ARENA BOT  ·  GLM-5.4 V4  ·  codename "ORION"
//  ---------------------------------------------------------------------
//  设计要点（全部自主设计）
//   1. 精确物理预测：把场上每一颗子弹/手雷/导弹按引擎的反弹规则逐帧推演，
//      精确知道它们何时、何处会碰到自己（含自己打出去的跳弹）。
//   2. 滚动视界轨迹采样：27 条"前 6 帧控制 × 3 种终端策略"的轨迹，
//      致命威胁一票否决，其余软代价（导航、瞄准线暴露、开阔度、贴近敌人、
//      残留威胁等）塑形；终端控制器解决了"该转身却一直拖"的问题。
//   3. 多假设提前量瞄准（直线 / 静止 / 转弯弧线）+ 两发括号射击，
//      直射与一次反弹跳弹射击解，带滞回防止瞄准角来回跳。
//   4. 交战节奏：对齐→开火→侧移脱离对方火线；对方贴近时"面对并后退边打"；
//      走廊/死角自动换位；残局主动追猎；1v1 僵持时改为伏击。
//   5. 道具：护盾时更激进、破盾后立即规避；激光用光束精确模拟（直射+反弹），
//      并对敌方激光的可达光路做预判规避；追踪弹用迷宫导航制导；
//      破片弹/地雷带自伤检查；还能用子弹击落来袭追踪弹。
//   6. 每发子弹发射前预演自伤风险；持续帧预算 <1ms，峰值 <10ms。
// =====================================================================
var init = null, decide = null;
(function () {
'use strict';

// ---------------- math ----------------
const PI = Math.PI, TAU = PI * 2;
const cos = Math.cos, sin = Math.sin, atan2 = Math.atan2, floor = Math.floor, ceil = Math.ceil;
const abs = Math.abs, min = Math.min, max = Math.max, sqrt = Math.sqrt;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function normA(a) { a %= TAU; if (a > PI) a -= TAU; else if (a <= -PI) a += TAU; return a; }
function angTo(a, b) { return normA(b - a); }
function dist(x1, y1, x2, y2) { const dx = x2 - x1, dy = y2 - y1; return sqrt(dx * dx + dy * dy); }

// ---------------- rules (defaults; refreshed from init(info).rules) ----------------
const R = {
  tick: 60, len: 42, wid: 24, spd: 130, rev: 90, turn: 3.4,
  ammoMax: 8, regen: 1, cd: 0.25, propCd: 0.35,
  bSpd: 290, bR: 3.5, bLife: 5, grace: 0.25, timeLimit: 75,
  props: {
    rapid: { duration: 7, cooldown: 0.09 }, triple: { duration: 7, spread: 0.21 },
    laser: { bounces: 4 }, homing: { speed: 170, turnRate: 6, life: 8, radius: 5 },
    frag: { speed: 200, fuse: 1.1, radius: 5, pieces: 12, pieceSpeed: 260, pieceLife: 1.2, pieceRadius: 2.5, pieceGrace: 0.3 },
    mine: { arm: 1.5, trigger: 24, blast: 56, life: 30, radius: 8, ownerMargin: 2 },
  },
};
let DT = 1 / 60, TURN_STEP = 3.4 / 60, HL = 21, HW = 12, MUZZLE = 25.5, RAD = 24.2;

// ---------------- geometry (mirrors the engine's physics) ----------------
// allocation-free ray vs rect: returns entry t (Infinity on miss); side outputs in _tmax/_nx/_ny
let _tmax = 0, _nx = 0, _ny = 0;
function rayHit(ox, oy, dx, dy, x1, y1, x2, y2) {
  let tmin = -Infinity; _tmax = Infinity; _nx = 0; _ny = 0;
  if (dx === 0) { if (ox < x1 || ox > x2) return Infinity; }
  else {
    let ta = (x1 - ox) / dx, tb = (x2 - ox) / dx, n = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; _nx = n; }
    if (tb < _tmax) _tmax = tb;
    if (tmin > _tmax) return Infinity;
  }
  if (dy === 0) { if (oy < y1 || oy > y2) return Infinity; }
  else {
    let ta = (y1 - oy) / dy, tb = (y2 - oy) / dy, n = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; _nx = 0; _ny = n; }
    if (tb < _tmax) _tmax = tb;
    if (tmin > _tmax) return Infinity;
  }
  if (_tmax < 0) return Infinity;
  return tmin;
}
function segRect(x1, y1, x2, y2, rx1, ry1, rx2, ry2) {
  const t = rayHit(x1, y1, x2 - x1, y2 - y1, rx1, ry1, rx2, ry2);
  return t !== Infinity && t <= 1;
}
function segClear(x1, y1, x2, y2, r, skip) {
  const dx = x2 - x1, dy = y2 - y1, W = M.walls;
  const mnx = min(x1, x2) - r, mxx = max(x1, x2) + r, mny = min(y1, y2) - r, mxy = max(y1, y2) + r;
  for (let i = 0; i < W.length; i++) {
    if (i === skip) continue;
    const w = W[i];
    if (w.x2 < mnx || w.x1 > mxx || w.y2 < mny || w.y1 > mxy) continue;
    if (segRect(x1, y1, x2, y2, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r)) return false;
  }
  return true;
}
function obbMTV(cx, cy, cs, sn, w) {
  const rx = (w.x1 + w.x2) / 2, ry = (w.y1 + w.y2) / 2, rhx = (w.x2 - w.x1) / 2, rhy = (w.y2 - w.y1) / 2;
  const dx = cx - rx, dy = cy - ry;
  let best = Infinity, mx = 0, my = 0, ov;
  ov = rhx + abs(cs) * HL + abs(sn) * HW - abs(dx);
  if (ov <= 1e-7) return null;
  best = ov; mx = dx >= 0 ? 1 : -1; my = 0;
  ov = rhy + abs(sn) * HL + abs(cs) * HW - abs(dy);
  if (ov <= 1e-7) return null;
  if (ov < best) { best = ov; mx = 0; my = dy >= 0 ? 1 : -1; }
  const du = dx * cs + dy * sn;
  ov = HL + abs(cs) * rhx + abs(sn) * rhy - abs(du);
  if (ov <= 1e-7) return null;
  if (ov < best) { best = ov; mx = du >= 0 ? cs : -cs; my = du >= 0 ? sn : -sn; }
  const dv = -dx * sn + dy * cs;
  ov = HW + abs(sn) * rhx + abs(cs) * rhy - abs(dv);
  if (ov <= 1e-7) return null;
  if (ov < best) { best = ov; mx = dv >= 0 ? -sn : sn; my = dv >= 0 ? cs : -cs; }
  return { x: mx * best, y: my * best, depth: best };
}
function circleHits(px, py, r, tx, ty, cs, sn) {
  const dx = px - tx, dy = py - ty;
  const lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
  const ex = max(abs(lx) - HL, 0), ey = max(abs(ly) - HW, 0);
  return ex * ex + ey * ey <= r * r;
}
function distTank(px, py, tx, ty, cs, sn) {
  const dx = px - tx, dy = py - ty;
  const lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
  const ex = max(abs(lx) - HL, 0), ey = max(abs(ly) - HW, 0);
  return sqrt(ex * ex + ey * ey);
}
function distTankA(px, py, tx, ty, ta) { return distTank(px, py, tx, ty, cos(ta), sin(ta)); }
function segHitsTank(x1, y1, x2, y2, tx, ty, cs, sn, pad) {
  const ax = (x1 - tx) * cs + (y1 - ty) * sn, ay = -(x1 - tx) * sn + (y1 - ty) * cs;
  const bx = (x2 - tx) * cs + (y2 - ty) * sn, by = -(x2 - tx) * sn + (y2 - ty) * cs;
  if (ax === bx && ay === by) return abs(ax) <= HL + pad && abs(ay) <= HW + pad;
  return segRect(ax, ay, bx, by, -HL - pad, -HW - pad, HL + pad, HW + pad);
}
// projectile stepping (exact port of the engine's circle-vs-wall bounce), over a wall subset W
function expelCircle(b, r, W) {
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < W.length; i++) {
      const w = W[i], x1 = w.x1 - r, y1 = w.y1 - r, x2 = w.x2 + r, y2 = w.y2 + r;
      if (b.x > x1 && b.x < x2 && b.y > y1 && b.y < y2) {
        const dl = b.x - x1, dr = x2 - b.x, du = b.y - y1, dd = y2 - b.y, m = min(dl, dr, du, dd);
        if (m === dl) { b.x = x1 - 1e-3; if (b.vx > 0) b.vx = -b.vx; }
        else if (m === dr) { b.x = x2 + 1e-3; if (b.vx < 0) b.vx = -b.vx; }
        else if (m === du) { b.y = y1 - 1e-3; if (b.vy > 0) b.vy = -b.vy; }
        else { b.y = y2 + 1e-3; if (b.vy < 0) b.vy = -b.vy; }
      }
    }
  }
}
function stepCircle(b, r, dt, W) {
  expelCircle(b, r, W);
  let remaining = dt;
  for (let iter = 0; iter < 8 && remaining > 1e-9; iter++) {
    const dx = b.vx * remaining, dy = b.vy * remaining;
    let bt = Infinity, bnx = 0, bny = 0;
    const mnx = min(b.x, b.x + dx) - r, mxx = max(b.x, b.x + dx) + r, mny = min(b.y, b.y + dy) - r, mxy = max(b.y, b.y + dy) + r;
    for (let i = 0; i < W.length; i++) {
      const w = W[i];
      if (w.x2 < mnx || w.x1 > mxx || w.y2 < mny || w.y1 > mxy) continue;
      const t = rayHit(b.x, b.y, dx, dy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r);
      if (t >= 0 && t <= 1 && t < bt) { bt = t; bnx = _nx; bny = _ny; }
    }
    if (bt === Infinity) { b.x += dx; b.y += dy; break; }
    b.x += dx * bt; b.y += dy * bt;
    if (bnx !== 0) b.vx = -b.vx;
    if (bny !== 0) b.vy = -b.vy;
    b.x += bnx * 1e-3; b.y += bny * 1e-3;
    remaining *= (1 - bt);
  }
}
function pushOutCircle(p, r) {
  const W = M.walls;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < W.length; i++) {
      const w = W[i];
      const cx = clamp(p.x, w.x1, w.x2), cy = clamp(p.y, w.y1, w.y2);
      const dx = p.x - cx, dy = p.y - cy, d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      if (d2 > 1e-12) { const d = sqrt(d2); p.x += dx / d * (r - d); p.y += dy / d * (r - d); }
      else {
        const dl = p.x - w.x1, dr = w.x2 - p.x, du = p.y - w.y1, dd = w.y2 - p.y, m = min(dl, dr, du, dd);
        if (m === dl) p.x = w.x1 - r; else if (m === dr) p.x = w.x2 + r; else if (m === du) p.y = w.y1 - r; else p.y = w.y2 + r;
      }
    }
  }
}
function laserPath(x, y, ang) {
  const L = R.props.laser.bounces, W = M.walls;
  let dx = cos(ang), dy = sin(ang);
  const pts = [[x, y]];
  for (let seg = 0; seg <= L; seg++) {
    let bt = Infinity, bnx = 0, bny = 0;
    for (let i = 0; i < W.length; i++) {
      const w = W[i];
      const t = rayHit(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2);
      if (t >= 0 && t < bt) { bt = t; bnx = _nx; bny = _ny; }
    }
    if (bt === Infinity) break;
    x += dx * bt; y += dy * bt;
    pts.push([x, y]);
    if (bnx !== 0) dx = -dx; else dy = -dy;
    x += bnx * 1e-3; y += bny * 1e-3;
  }
  return pts;
}
function beamTri(bm, tx, ty, cs, sn, pad) { return beamHits(bm.pts, tx, ty, cs, sn, pad) || beamHits(bm.p2, tx, ty, cs, sn, pad) || beamHits(bm.p3, tx, ty, cs, sn, pad); }
function beamHits(pts, tx, ty, cs, sn, pad) {
  for (let i = 0; i + 1 < pts.length; i++) if (segHitsTank(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], tx, ty, cs, sn, pad)) return true;
  return false;
}
function wallsIn(x1, y1, x2, y2, out) {
  out.length = 0; const W = M.walls;
  for (let i = 0; i < W.length; i++) { const w = W[i]; if (w.x2 >= x1 && w.x1 <= x2 && w.y2 >= y1 && w.y1 <= y2) out.push(w); }
  return out;
}

// ---------------- map ----------------
const M = { walls: [], n: 0, cols: 0, rows: 0, cell: 110, w: 0, h: 0, cells: null, open: null, next: null, dist: null, cx: null, cy: null };
function cellIdx(x, y) {
  return clamp(floor(y / M.cell), 0, M.rows - 1) * M.cols + clamp(floor(x / M.cell), 0, M.cols - 1);
}
function initMap(im) {
  M.walls = im.walls.map((w) => ({ x1: +w.x1, y1: +w.y1, x2: +w.x2, y2: +w.y2 }));
  M.cols = im.cols; M.rows = im.rows; M.cell = im.cell; M.w = im.width; M.h = im.height; M.cells = im.cells;
  const n = M.cols * M.rows; M.n = n;
  M.open = new Uint8Array(n); M.cx = new Float32Array(n); M.cy = new Float32Array(n);
  for (let r = 0; r < M.rows; r++) for (let c = 0; c < M.cols; c++) {
    const i = r * M.cols + c, cl = M.cells[r][c];
    M.open[i] = (cl.n ? 0 : 1) + (cl.e ? 0 : 1) + (cl.s ? 0 : 1) + (cl.w ? 0 : 1);
    M.cx[i] = (c + 0.5) * M.cell; M.cy[i] = (r + 0.5) * M.cell;
  }
  M.next = new Int16Array(n * n).fill(-1); M.dist = new Int16Array(n * n).fill(9999);
  const q = new Int32Array(n), nb = [0, 0, 0, 0];
  for (let s = 0; s < n; s++) {
    const base = s * n; M.dist[base + s] = 0; q[0] = s; let qh = 0, qt = 1;
    while (qh < qt) {
      const cur = q[qh++], c = cur % M.cols, r = (cur - c) / M.cols, cl = M.cells[r][c];
      let nn = 0;
      if (!cl.e && c + 1 < M.cols) nb[nn++] = cur + 1;
      if (!cl.s && r + 1 < M.rows) nb[nn++] = cur + M.cols;
      if (!cl.w && c > 0) nb[nn++] = cur - 1;
      if (!cl.n && r > 0) nb[nn++] = cur - M.cols;
      for (let k = 0; k < nn; k++) {
        const m = nb[k];
        if (M.dist[base + m] === 9999) { M.dist[base + m] = M.dist[base + cur] + 1; M.next[base + m] = cur === s ? m : M.next[base + cur]; q[qt++] = m; }
      }
    }
  }
}
const WP = { x: 0, y: 0 };
function navWaypoint(x, y, tx, ty, clear) {
  const si = cellIdx(x, y), ti = cellIdx(tx, ty), n = M.n;
  let bx = tx, by = ty;
  if (si !== ti) {
    let cur = si, found = false;
    for (let cnt = 0; cnt < 8; cnt++) {
      const nx = M.next[cur * n + ti];
      if (nx < 0) break;
      cur = nx;
      const px = cur === ti ? tx : M.cx[cur], py = cur === ti ? ty : M.cy[cur];
      if (!segClear(x, y, px, py, clear, -1)) break;
      bx = px; by = py; found = true;
      if (cur === ti) break;
    }
    if (!found) { const nx = M.next[si * n + ti]; if (nx >= 0) { bx = M.cx[nx]; by = M.cy[nx]; } }
  } else if (!segClear(x, y, tx, ty, clear, -1)) { bx = M.cx[si]; by = M.cy[si]; }
  WP.x = bx; WP.y = by; return WP;
}
function pointFree(x, y, r) {
  const W = M.walls;
  for (let i = 0; i < W.length; i++) { const w = W[i]; if (x > w.x1 - r && x < w.x2 + r && y > w.y1 - r && y < w.y2 + r) return false; }
  return true;
}

// ---------------- per-tick state ----------------
const S = {
  tick: 0, time: 0, phase: '',
  enemies: [], rays: [], beams: [], threats: [], areas: [], mines: [], mineAreas: [], safeMines: [], unwanted: [],
  target: null, sol: null, solHyp: 0, solMode: 0, solHold: 0, lastSolAng: null, lastSolTick: -99,
  mode: 'engage', navX: 0, navY: 0, alignAng: null, alignW: 0,
  danger: -1, dangerSoft: 0, dNear: 1e9, nearWalls: [], wallBox: [],
  last: { move: 0, turn: 0 },
  jinkUntil: 1.2, jinkPhase: 0, jinkSide: 1, shotsAt: [],
  kiteUntil: 0, kiteX: 0, kiteY: 0, escUntil: 0, escX: 0, escY: 0, escOk: false, alignStart: 0, alignShots: 0, jinkX: 0, jinkY: 0,
  stuckCheck: 0, lastX: 0, lastY: 0, unstickUntil: 0, unstickDir: 1,
  shotIdx: 0, bracket: false, bracketUntil: 0, shieldOn: false, shieldLostAt: -9, seen: 0, aimedAtMe: 0, evadeHold: 0, ownMines: new Map(), 
};
function resetState() {
  S.last.move = 0; S.last.turn = 0; S.jinkUntil = 1.2; S.jinkPhase = 0; S.kiteUntil = 0; S.stuckCheck = 0; S.unstickUntil = 0; S.shotIdx = 0;
  S.ownMines.clear(); TRK.clear(); S.shotsAt = [];
  S.threats = []; S.areas = []; S.mines = []; S.mineAreas = []; S.safeMines = []; S.unwanted = [];
  S.target = null; S.sol = null; S.alignAng = null; S.alignW = 0; S.danger = -1; S.solMode = 0; S.solHold = 0; S.lastSolAng = null; S.lastSolTick = -99; S.escUntil = 0; S.escOk = false; S.alignStart = 0; S.alignShots = 0; S.bracket = false; S.shieldOn = false; S.shieldLostAt = -9;
}

// ---------------- enemy tracker ----------------
const TRK = new Map();
function track(s) {
  const tick = s.tick;
  for (let i = 0; i < s.enemies.length; i++) {
    const e = s.enemies[i];
    let t = TRK.get(e.id);
    if (!t) { t = { id: e.id, x: e.x, y: e.y, a: e.angle, vx: 0, vy: 0, om: 0, sp: 0, mv: 0, vp: 0, tick: tick - 1, alive: e.alive, shield: !!e.shield, weapon: e.weapon || null, d: 0, err: PI }; TRK.set(e.id, t); }
    const dk = tick - t.tick;
    if (dk >= 1 && dk <= 4 && e.alive && t.alive) {
      const dt = dk * DT;
      let ivx = (e.x - t.x) / dt, ivy = (e.y - t.y) / dt;
      const sp = sqrt(ivx * ivx + ivy * ivy);
      if (sp > R.spd + 2) { const f = (R.spd + 2) / sp; ivx *= f; ivy *= f; }
      const al = 0.5;
      // displacement is exactly along the tank's heading, so project onto it (kills lateral noise)
      t.vp += ((e.x - t.x) * cos(e.angle) + (e.y - t.y) * sin(e.angle) / dt - t.vp) * al;
      t.vx = t.vp * cos(e.angle); t.vy = t.vp * sin(e.angle);
      const iom = clamp(normA(e.angle - t.a) / dt, -R.turn, R.turn);
      t.om += (iom - t.om) * 0.35;
    } else if (dk > 4) { t.vx = 0; t.vy = 0; t.om = 0; t.vp = 0; }
    t.x = e.x; t.y = e.y; t.a = e.angle; t.tick = tick; t.alive = e.alive; t.shield = !!e.shield; t.weapon = e.weapon || null;
    t.sp = abs(t.vp);
    t.mv = t.vp / R.spd;
  }
}
const PR0 = { x: 0, y: 0, a: 0 }, PR1 = { x: 0, y: 0, a: 0 };
function predict(t, tt, h, out) {
  if (tt <= 0 || h === 1 || t.sp < 2) { out.x = t.x; out.y = t.y; out.a = t.a; return out; }
  if (h === 2 && abs(t.om) > 0.7) {
    const th0 = atan2(t.vy, t.vx), k = t.sp / t.om, th = th0 + t.om * tt;
    out.x = t.x + k * (sin(th) - sin(th0)); out.y = t.y - k * (cos(th) - cos(th0)); out.a = normA(t.a + t.om * tt); return out;
  }
  out.x = t.x + t.vx * tt; out.y = t.y + t.vy * tt; out.a = normA(t.a + t.om * tt); return out;
}

// ---------------- firing solutions ----------------
function solveDirect(mx, my, tr, h, speed) {
  let d = dist(mx, my, tr.x, tr.y);
  for (let it = 0; it < 3; it++) { predict(tr, d / speed, h, PR0); d = dist(mx, my, PR0.x, PR0.y); }
  predict(tr, d / speed, h, PR0);
  if (!segClear(mx, my, PR0.x, PR0.y, R.bR + 5, -1)) return null;
  return { ang: atan2(PR0.y - my, PR0.x - mx), len: d, kind: 0, bx: 0, by: 0 };
}
function bounceGeom(mx, my, tx, ty, f, L, Rr, T, B, wi) {
  let bx, by;
  if (f < 2) {
    const X = f === 0 ? L : Rr;
    if (f === 0 && !(mx < X && tx < X)) return null;
    if (f === 1 && !(mx > X && tx > X)) return null;
    const mxs = 2 * X - mx;
    const yb = my + (ty - my) * (X - mxs) / (tx - mxs);
    if (yb < T + 3 || yb > B - 3) return null;
    bx = X; by = yb;
  } else {
    const Y = f === 2 ? T : B;
    if (f === 2 && !(my < Y && ty < Y)) return null;
    if (f === 3 && !(my > Y && ty > Y)) return null;
    const mys = 2 * Y - my;
    const xb = mx + (tx - mx) * (Y - mys) / (ty - mys);
    if (xb < L + 3 || xb > Rr - 3) return null;
    bx = xb; by = Y;
  }
  const d1 = dist(mx, my, bx, by);
  if (d1 < 14) return null;
  if (!segClear(mx, my, bx, by, R.bR, wi)) return null;
  if (!segClear(bx, by, tx, ty, R.bR, wi)) return null;
  return { ang: atan2(by - my, bx - mx), len: d1 + dist(tx, ty, bx, by), kind: 1, bx: bx, by: by };
}
function solveBounce(mx, my, tr, h, speed) {
  const W = M.walls, r = R.bR; let best = null;
  for (let i = 0; i < W.length; i++) {
    const w = W[i], L = w.x1 - r, Rr = w.x2 + r, T = w.y1 - r, B = w.y2 + r;
    for (let f = 0; f < 4; f++) {
      let sol = bounceGeom(mx, my, tr.x, tr.y, f, L, Rr, T, B, i);
      if (!sol) continue;
      for (let it = 0; it < 2; it++) {
        predict(tr, sol.len / speed, h, PR0);
        sol = bounceGeom(mx, my, PR0.x, PR0.y, f, L, Rr, T, B, i);
        if (!sol) break;
      }
      if (sol && (!best || sol.len < best.len)) best = sol;
    }
  }
  return best;
}
const SB = { x: 0, y: 0, vx: 0, vy: 0 };
// exact simulation of a bullet fired this tick from (px,py) along ang; returns the tick it hits the predicted target OBB, or -1
function simShot(px, py, ang, tr, h, maxTicks, pad, W) {
  SB.x = px; SB.y = py; SB.vx = cos(ang) * R.bSpd; SB.vy = sin(ang) * R.bSpd;
  stepCircle(SB, R.bR, MUZZLE / R.bSpd, W);
  for (let k = 1; k <= maxTicks; k++) {
    stepCircle(SB, R.bR, DT, W);
    predict(tr, k * DT, h, PR1);
    if (circleHits(SB.x, SB.y, R.bR + pad, PR1.x, PR1.y, cos(PR1.a), sin(PR1.a))) return k;
  }
  return -1;
}

// ---------------- threat field ----------------
const TB = { x: 0, y: 0, vx: 0, vy: 0 }, WB = [], WB2 = [];
function buildThreats(s, me) {
  const T = S.threats; T.length = 0; S.areas.length = 0; S.mines.length = 0; S.mineAreas.length = 0; S.safeMines.length = 0;
  const H = 48, mx = me.x, my = me.y, P = R.props;
  for (let i = 0; i < s.bullets.length; i++) {
    const b = s.bullets[i], own = b.owner === me.id, isFrag = b.kind === 'frag';
    if (own) { const grace = isFrag ? P.frag.pieceGrace : R.grace, life = isFrag ? P.frag.pieceLife : R.bLife; if (b.timeLeft > life - grace - 0.03) continue; }
    const sp = sqrt(b.vx * b.vx + b.vy * b.vy); if (sp < 1) continue;
    const maxT = min(H, floor(b.timeLeft / DT));
    if (dist(b.x, b.y, mx, my) - sp * maxT * DT > 60) continue;
    const reach = sp * maxT * DT + 6;
    const W = wallsIn(b.x - reach, b.y - reach, b.x + reach, b.y + reach, WB);
    const pts = new Float32Array(2 * (H + 1)); pts[0] = b.x; pts[1] = b.y;
    TB.x = b.x; TB.y = b.y; TB.vx = b.vx; TB.vy = b.vy;
    let n = 0;
    for (let k = 1; k <= maxT; k++) { stepCircle(TB, b.radius, DT, W); pts[2 * k] = TB.x; pts[2 * k + 1] = TB.y; n = k; if (dist(TB.x, TB.y, mx, my) > 520) break; }
    T.push({ pts: pts, n: n, r: b.radius, m: 3 });
  }
  for (let i = 0; i < s.bombs.length; i++) {
    const b = s.bombs[i];
    const maxT = min(H, ceil0(b.fuseLeft / DT));
    const reach = P.frag.speed * maxT * DT + 6;
    const W = wallsIn(b.x - reach, b.y - reach, b.x + reach, b.y + reach, WB);
    const pts = new Float32Array(2 * (H + 1)); pts[0] = b.x; pts[1] = b.y;
    TB.x = b.x; TB.y = b.y; TB.vx = b.vx; TB.vy = b.vy;
    for (let k = 1; k <= maxT; k++) { stepCircle(TB, P.frag.radius, DT, W); pts[2 * k] = TB.x; pts[2 * k + 1] = TB.y; }
    if (b.owner !== me.id) T.push({ pts: pts, n: maxT, r: P.frag.radius, m: 3 });
    S.areas.push({ x: TB.x, y: TB.y, at: maxT, rad: 80 });
  }
  for (let i = 0; i < s.missiles.length; i++) {
    const m = s.missiles[i]; if (m.owner === me.id) continue;
    const maxT = min(H, floor(m.timeLeft / DT));
    const pts = new Float32Array(2 * (H + 1)); pts[0] = m.x; pts[1] = m.y;
    TB.x = m.x; TB.y = m.y;
    const sp = sqrt(m.vx * m.vx + m.vy * m.vy), vx = m.vx / sp * P.homing.speed, vy = m.vy / sp * P.homing.speed;
    let n = 0;
    for (let k = 1; k <= maxT; k++) { TB.x += vx * DT; TB.y += vy * DT; pushOutCircle(TB, P.homing.radius); pts[2 * k] = TB.x; pts[2 * k + 1] = TB.y; n = k; if (dist(TB.x, TB.y, mx, my) > 520) break; }
    T.push({ pts: pts, n: n, r: P.homing.radius, m: 7 });
  }
  for (let i = 0; i < s.mines.length; i++) {
    const m = s.mines[i], own = m.owner === me.id;
    let dangerous = true;
    if (own) {
      let rec = S.ownMines.get(m.id);
      const d = distTankA(m.x, m.y, me.x, me.y, me.angle);
      if (!rec) { rec = { hot: d > P.mine.trigger + P.mine.ownerMargin + 1 }; S.ownMines.set(m.id, rec); }
      if (d > P.mine.trigger + P.mine.ownerMargin) rec.hot = true;
      dangerous = rec.hot;
    }
    if (dangerous) { S.mines.push({ x: m.x, y: m.y, rad: P.mine.trigger + 5 }); if (m.armed) S.mineAreas.push({ x: m.x, y: m.y }); }
    else S.safeMines.push(m);
  }
}
function ceil0(v) { return v <= 0 ? 0 : ceil(v); }
function buildEnemies(s, me) {
  S.enemies = []; S.rays = []; S.beams = [];
  for (let i = 0; i < s.enemies.length; i++) {
    const e = s.enemies[i]; if (!e.alive) continue;
    const tr = TRK.get(e.id); S.enemies.push(tr);
    const d = dist(e.x, e.y, me.x, me.y); tr.d = d;
    tr.err = abs(angTo(e.angle, atan2(me.y - e.y, me.x - e.x)));
    const dx = cos(e.angle), dy = sin(e.angle); let best = 700;
    for (let k = 0; k < M.walls.length; k++) { const w = M.walls[k]; const h = rayHit(e.x, e.y, dx, dy, w.x1 - R.bR, w.y1 - R.bR, w.x2 + R.bR, w.y2 + R.bR); if (h >= 0 && h < best) best = h; }
    if (d < 650) S.rays.push({ x1: e.x, y1: e.y, x2: e.x + dx * best, y2: e.y + dy * best, d: d, err: tr.err, w: !!e.weapon });
    if (e.weapon === 'laser') {
      const b = { pts: laserPath(e.x, e.y, e.angle), p2: laserPath(e.x, e.y, e.angle + 2 * TURN_STEP), p3: laserPath(e.x, e.y, e.angle - 2 * TURN_STEP), e: tr };
      S.beams.push(b);
      S.rays[S.rays.length - 1] = { beam: b, d: d, err: err, w: true };
      // which beam angles would reach me right now (direct or one bounce)?
      const ls = solveDirect(e.x, e.y, me, 1, 1e9) || solveBounce(e.x, e.y, me, 1, 1e9);
      tr.laserReach = ls;
    }
  }
  S.dNear = 1e9; for (let i = 0; i < S.enemies.length; i++) if (S.enemies[i].d < S.dNear) S.dNear = S.enemies[i].d;
}
function nearWalls(me) {
  const out = S.nearWalls, rad = 130; out.length = 0;
  for (let i = 0; i < M.walls.length; i++) { const w = M.walls[i]; if (me.x > w.x1 - rad && me.x < w.x2 + rad && me.y > w.y1 - rad && me.y < w.y2 + rad) out.push(w); }
  S.nearWalls = out;
}
// continue the last action: when would something lethal touch us?
function assessDanger(me) {
  let x = me.x, y = me.y, a = me.angle, hitAt = -1, soft = 0;
  const m = S.last.move, t = S.last.turn, NW = S.nearWalls;
  const T = S.threats, minD = new Float32Array(T.length).fill(1e9);
  for (let k = 1; k <= 48; k++) {
    if (t) a = normA(a + t * TURN_STEP);
    if (m) { const sp = m >= 0 ? R.spd : R.rev; x += cos(a) * m * sp * DT; y += sin(a) * m * sp * DT; }
    const cs = cos(a), sn = sin(a);
    for (let p = 0; p < 2; p++) { let moved = false; for (let wi = 0; wi < NW.length; wi++) { const mtv = obbMTV(x, y, cs, sn, NW[wi]); if (mtv) { x += mtv.x; y += mtv.y; moved = true; } } if (!moved) break; }
    for (let ti = 0; ti < T.length; ti++) {
      const th = T[ti]; if (k > th.n) continue;
      const px = th.pts[2 * k], py = th.pts[2 * k + 1];
      if (circleHits(px, py, th.r + th.m, x, y, cs, sn)) { if (hitAt < 0 || k < hitAt) hitAt = k; continue; }
      const dd = distTank(px, py, x, y, cs, sn) - th.r; if (dd < minD[ti]) minD[ti] = dd;
    }
    if (hitAt < 0) {
      for (let mi = 0; mi < S.mines.length; mi++) { const mn = S.mines[mi]; if (distTank(mn.x, mn.y, x, y, cs, sn) < mn.rad) { hitAt = k; break; } }
      if (hitAt < 0) for (let ai = 0; ai < S.areas.length; ai++) { const ar = S.areas[ai]; if (k >= ar.at && distTank(ar.x, ar.y, x, y, cs, sn) < ar.rad) { hitAt = k; break; } }
      if (hitAt < 0) for (let bi = 0; bi < S.beams.length; bi++) if (beamTri(S.beams[bi], x, y, cs, sn, 3)) { hitAt = k; break; }
    }
  }
  for (let ti = 0; ti < T.length; ti++) if (minD[ti] < 30) soft++;
  for (let bi = 0; bi < S.beams.length; bi++) { const bm = S.beams[bi]; if (bm.e.err < 0.5 && bm.e.d < 500) soft += 2; }
  S.danger = hitAt; S.dangerSoft = soft;
}

// ---------------- planner ----------------
const C1 = [[1, 0], [1, 1], [1, -1], [0, 1], [0, -1], [-1, 0], [-1, 1], [-1, -1], [0, 0]];
// 27 rollouts: 9 first-phase controls (6 ticks) x 3 second-phase policies
//   p=0 continue the same control, p=1 follow a terminal controller (turn toward nav/aim, drive to nav), p=2 stop
function plan(me, act) {
  const H = 48, HM = 24, H1 = 6, x0 = me.x, y0 = me.y, a0 = me.angle;
  const useNav = S.mode !== 'ending', navW = S.mode === 'evade' ? 0.5 : 1.2;
  const navX = S.navX, navY = S.navY, alignAng = S.alignAng, alignW = S.alignW;
  const aimMode = alignAng !== null && alignW >= 0.99;
  const T = S.threats, mines = S.mines, areas = S.areas, rays = S.rays, beams = S.beams, enemies = S.enemies, target = S.target, NW = S.nearWalls;
  const unwanted = S.unwanted, mineAreas = S.mineAreas;
  const nearF = S.dNear < 500 ? 1 : 0.25, shieldF = me.shield ? 0.5 : 1, lm = S.last.move, lt = S.last.turn, nE = enemies.length;
  let best = 0, bestCost = 1e18;
  for (let i = 0; i < 9; i++) for (let p = 0; p < 3; p++) {
    const m1 = C1[i][0], t1 = C1[i][1];
    let x = x0, y = y0, a = a0, hitAt = -1, wallHits = 0, arriveK = 0;
    for (let k = 1; k <= H; k++) {
      let mv, tn;
      if (k <= H1 || p === 0) { mv = m1; tn = t1; }
      else if (p === 2 || arriveK) { mv = 0; tn = 0; }
      else {
        let des = a;
        if (aimMode) des = alignAng;
        else if (useNav) des = atan2(navY - y, navX - x);
        tn = clamp(angTo(a, des) * 4, -1, 1);
        const nd = useNav ? dist(x, y, navX, navY) : 0;
        mv = (useNav && nd > 30 && abs(angTo(a, atan2(navY - y, navX - x))) < 1.3) ? 1 : 0;
      }
      if (tn) a = normA(a + tn * TURN_STEP);
      const cs = cos(a), sn = sin(a);
      if (mv) { const sp = mv >= 0 ? R.spd : R.rev; x += cs * mv * sp * DT; y += sn * mv * sp * DT; }
      if (k <= HM) for (let q = 0; q < 2; q++) {
        let moved = false;
        for (let wi = 0; wi < NW.length; wi++) {
          const w = NW[wi];
          if (x + RAD < w.x1 || x - RAD > w.x2 || y + RAD < w.y1 || y - RAD > w.y2) continue;
          const mtv = obbMTV(x, y, cs, sn, w); if (mtv) { x += mtv.x; y += mtv.y; moved = true; wallHits++; }
        }
        if (!moved) break;
      }
      if (useNav && !arriveK && dist(x, y, navX, navY) <= 24) arriveK = k;
      if (hitAt < 0) {
        for (let ti = 0; ti < T.length; ti++) { const th = T[ti]; if (k > th.n) continue; if (circleHits(th.pts[2 * k], th.pts[2 * k + 1], th.r + th.m, x, y, cs, sn)) { hitAt = k; break; } }
        if (hitAt < 0) for (let mi = 0; mi < mines.length; mi++) { const mn = mines[mi]; if (distTank(mn.x, mn.y, x, y, cs, sn) < mn.rad) { hitAt = k; break; } }
        if (hitAt < 0) for (let ai = 0; ai < areas.length; ai++) { const ar = areas[ai]; if (k >= ar.at && distTank(ar.x, ar.y, x, y, cs, sn) < ar.rad) { hitAt = k; break; } }
        if (hitAt < 0) for (let bi = 0; bi < beams.length; bi++) if (beamTri(beams[bi], x, y, cs, sn, 3)) { hitAt = k; break; }
      }
    }
    let cThreat = 0, cWall = wallHits * 1.5, cNav = 0, cAlign = 0, cRay = 0, cBeam = 0, cExp = 0, cArea = 0, cOpen = 0, cUnw = 0, cProx = 0;
    if (hitAt >= 0) cThreat = 2000 + 20 * (H - hitAt);
    if (useNav) cNav = arriveK ? navW * 0.7 * arriveK : navW * dist(navX, navY, x, y);
    if (alignAng !== null && alignW > 0) cAlign = alignW * 120 * (1 - cos(angTo(a, alignAng)));
    const cs = cos(a), sn = sin(a);
    for (let ri = 0; ri < rays.length; ri++) {
      const ry = rays[ri];
      const inLine = ry.beam ? beamTri(ry.beam, x, y, cs, sn, 20) : segHitsTank(ry.x1, ry.y1, ry.x2, ry.y2, x, y, cs, sn, 22);
      if (inLine) { const f = max(0, 1.3 - ry.d / 400) * max(0, 1 - ry.err / 0.5); if (f > 0) cRay += 130 * f * (ry.w ? 1.4 : 1) * shieldF; }
    }
    for (let bi = 0; bi < beams.length; bi++) {
      const bm = beams[bi];
      if (beamTri(bm, x, y, cs, sn, 3)) cBeam += 800;
      else if (segClear(bm.e.x, bm.e.y, x, y, R.bR, -1)) cBeam += 90 * (bm.e.err < 0.5 ? 2 : 1);
      const lr = bm.e.laserReach;
      if (lr) {
        // the holder could aim a beam at my position within ~0.5 s: get off that line
        const diff = abs(angTo(bm.e.a, lr.ang));
        if (diff < 1.0) {
          const ex2 = lr.kind === 0 ? bm.e.x + cos(lr.ang) * 900 : lr.bx, ey2 = lr.kind === 0 ? bm.e.y + sin(lr.ang) * 900 : lr.by;
          const onSeg = lr.kind === 0 ? segHitsTank(bm.e.x, bm.e.y, ex2, ey2, x, y, cs, sn, 26) : beamHits(laserPath(bm.e.x, bm.e.y, lr.ang), x, y, cs, sn, 26);
          if (onSeg) cBeam += (lr.kind === 0 ? 170 : 120) * (1.2 - diff) * shieldF;
        }
      }
    }
    for (let ei = 0; ei < nE; ei++) {
      const e = enemies[ei]; if (e === target) continue;
      const d = dist(e.x, e.y, x, y);
      if (d < 650 && segClear(e.x, e.y, x, y, R.bR, -1)) cExp += (e.weapon === 'laser' ? 70 : e.weapon === 'frag' || e.weapon === 'homing' ? 35 : e.weapon ? 18 : 12) * (e.err < 0.5 ? 1.6 : 1) * shieldF;
    }
    for (let ai = 0; ai < areas.length; ai++) { const ar = areas[ai]; const d = distTank(ar.x, ar.y, x, y, cs, sn); if (d < 320 && segClear(ar.x, ar.y, x, y, 0, -1)) cArea += 60 * (1 - d / 320); }
    for (let ai = 0; ai < mineAreas.length; ai++) { const ar = mineAreas[ai]; const d = distTank(ar.x, ar.y, x, y, cs, sn); if (d < P_blast + 30 && segClear(ar.x, ar.y, x, y, 0, -1)) cArea += 60 * (1 - d / (P_blast + 30)); }
    for (let ti = 0; ti < T.length; ti++) { const th = T[ti]; if (th.n < H) continue; const dd = dist(th.pts[2 * H], th.pts[2 * H + 1], x, y); if (dd < 220) cThreat += 260 * (1 - dd / 220); }
    const o = M.open[cellIdx(x, y)];
    const tf = (T.length > 0 || S.danger >= 0) ? 2.5 : 1;
    if (o <= 1) cOpen = 120 * nearF * tf; else if (o === 2) cOpen = 30 * nearF * tf;
    for (let ui = 0; ui < unwanted.length; ui++) if (distTank(unwanted[ui].x, unwanted[ui].y, x, y, cs, sn) < 30) cUnw += 40;
    for (let ei = 0; ei < nE; ei++) {
      const e = enemies[ei], d = dist(e.x, e.y, x, y);
      if (d < 120) cProx += (120 - d) * 2.5;
      if (d < 220 && (e.err < 0.9 || (cos(e.a) * (x - e.x) + sin(e.a) * (y - e.y)) > 0)) cProx += (220 - d) * (e === target ? 1.0 : 0.7);
    }
    let cost = cThreat + cWall + cNav + cAlign + cRay + cBeam + cExp + cArea + cOpen + cUnw + cProx + 3 * abs(m1 - lm) + 2 * abs(t1 - lt) + (m1 === lm && t1 === lt ? -4 : 0);
    if (m1 * lm < -0.01) cost += 6;
    const nd0 = dist(navX, navY, x0, y0);
    if (m1 === 0 && useNav && S.mode !== 'evade' && nd0 > 40) cost += 7; // don't procrastinate
    if (useNav && nd0 > 30 && S.mode !== 'evade') {
      // start making progress now instead of deferring to the terminal controller
      const need = angTo(a0, atan2(navY - y0, navX - x0));
      if (t1 * need < -0.01) cost += 5;
      else if (t1 === 0 && abs(need) > 0.25) cost += 2.5;
      if (abs(need) < 1.0 && m1 < 0) cost += 3;
      if (abs(need) > 2.2 && m1 > 0) cost += 3;
    }
    if (cost < bestCost) { bestCost = cost; best = i * 3 + p; }
  }
  const bi = floor(best / 3);
  act.move = C1[bi][0]; act.turn = C1[bi][1];
}
let P_blast = 56;

// ---------------- strategy ----------------
function mainHyp(t) {
  if (t.sp < 25) return 1;
  if (t.sp < 0.7 * R.spd && S.shotIdx % 3 === 2) return 1;
  return abs(t.om) > 1.5 && t.sp > 40 ? 2 : 0;
}
function chooseTarget(me) {
  let best = null, bs = -1e9; const prev = S.target;
  for (let i = 0; i < S.enemies.length; i++) {
    const e = S.enemies[i], d = e.d;
    let sc = 300 / (d + 100);
    if (e.weapon) sc += (e.weapon === 'laser' || e.weapon === 'homing' || e.weapon === 'frag') ? 1.6 : 1.0;
    if (!e.shield) sc += 0.4;
    if (e.err < 0.5 && d < 500) sc += 0.8 * (1 - e.err / 0.5);
    if (e === prev) sc += 0.6;
    if (sc > bs) { bs = sc; best = e; }
  }
  S.target = best;
}
const ITEM_BASE = { shield: 1.0, laser: 0.95, triple: 0.9, rapid: 0.85, homing: 0.8, frag: 0.7, mine: 0.55 };
function itemValue(type, held, shield) {
  let v = ITEM_BASE[type] || 0.5;
  if (type === 'shield' && shield) v = 0.15;
  if (held && ITEM_BASE[held] && v < ITEM_BASE[held] - 0.12) v *= 0.25;
  return v;
}
function pickItem(s, me) {
  S.items = s.items; S.unwanted = [];
  const held = me.weapon ? me.weapon.type : null;
  const myCell = cellIdx(me.x, me.y), n = M.n;
  let best = null, bs = 0;
  for (let i = 0; i < s.items.length; i++) {
    const it = s.items[i], v = itemValue(it.type, held, me.shield);
    if (v < 0.2) { S.unwanted.push(it); continue; }
    const ic = cellIdx(it.x, it.y), dMe = M.dist[myCell * n + ic]; if (dMe >= 9999) continue;
    let dEn = 9999;
    for (let k = 0; k < S.enemies.length; k++) { const e = S.enemies[k]; const d = M.dist[cellIdx(e.x, e.y) * n + ic]; if (d < dEn) dEn = d; }
    const tMe = dMe * M.cell / R.spd + 0.5;
    if (tMe > it.timeLeft - 0.6) continue;
    const margin = dEn - dMe;
    const far = S.dNear > 320 || dMe + 2 <= dEn;
    const sc = v * (margin >= 1 ? 1 : margin === 0 ? 0.7 : 0.3) / (1 + dMe * 0.16) * (far ? 1 : 0.5);
    if (sc > bs) { bs = sc; best = it; }
  }
  return best ? { it: best, score: bs } : null;
}
function freePoint(me, ang, len, r) {
  const px = me.x + cos(ang) * len, py = me.y + sin(ang) * len;
  if (px > 16 && px < M.w - 16 && py > 16 && py < M.h - 16 && segClear(me.x, me.y, px, py, r, -1) && pointFree(px, py, r)) return { x: px, y: py };
  return null;
}
function awayPoint(me, T, len) {
  const away = atan2(me.y - T.y, me.x - T.x);
  for (let k = 0; k < 8; k++) {
    const p = freePoint(me, away + (k % 2 ? 1 : -1) * floor((k + 1) / 2) * 0.5, len, 18);
    if (p) return p;
  }
  return { x: me.x, y: me.y };
}
function setJink(me, aimAng, ux, uy, backBias) {
  const base = atan2(uy, ux) + (backBias ? PI * 0.75 : PI * 0.5);
  for (let len = 90; len >= 45; len -= 15) for (let side = 0; side < 2; side++) {
    const perp = backBias ? (atan2(uy, ux) + PI + S.jinkSide * PI * 0.25) : (atan2(uy, ux) + S.jinkSide * PI * 0.5);
    const p = freePoint(me, perp, len, 16);
    if (p) { S.navX = p.x; S.navY = p.y; return; }
    S.jinkSide = -S.jinkSide;
  }
  const back = freePoint(me, aimAng + PI, 60, 18), fwd = freePoint(me, aimAng, 60, 18);
  const back2 = back ? freePoint(me, aimAng + PI, 130, 18) : null, fwd2 = fwd ? freePoint(me, aimAng, 130, 18) : null;
  if (back && (!fwd || back2)) { S.navX = back.x; S.navY = back.y; return; }
  if (fwd) { S.navX = fwd.x; S.navY = fwd.y; return; }
  S.navX = me.x; S.navY = me.y;
}
function kitePoint(me) {
  const si = cellIdx(me.x, me.y), n = M.n; let best = -1, bs = -1e9;
  for (let c = 0; c < n; c++) {
    const dm = M.dist[si * n + c]; if (dm > 5) continue;
    let dmin = 99, los = 0;
    for (let k = 0; k < S.enemies.length; k++) { const e = S.enemies[k]; const d = M.dist[cellIdx(e.x, e.y) * n + c]; if (d < dmin) dmin = d; if (segClear(e.x, e.y, M.cx[c], M.cy[c], R.bR, -1)) los++; }
    const sc = dmin * 3 - los * 2.5 - dm * 0.4;
    if (sc > bs) { bs = sc; best = c; }
  }
  return best >= 0 ? { x: M.cx[best], y: M.cy[best] } : { x: me.x, y: me.y };
}
// leave dead-ends / corridors when an enemy is near
function escapeCell(me) {
  const si = cellIdx(me.x, me.y), n = M.n; let best = -1, bs = -1e9;
  for (let c = 0; c < n; c++) {
    if (M.open[c] < 3) continue;
    const dm = M.dist[si * n + c]; if (dm > 4) continue;
    let dEn = 99;
    for (let k = 0; k < S.enemies.length; k++) { const e = S.enemies[k]; const d = M.dist[cellIdx(e.x, e.y) * n + c]; if (d < dEn) dEn = d; }
    const sc = -dm * 1.0 + min(dEn, 3) * 0.9;
    if (sc > bs) { bs = sc; best = c; }
  }
  return best >= 0 ? { x: M.cx[best], y: M.cy[best] } : null;
}
function shotSolution(me, T) {
  // bracket: the shot after a lead shot aims where the target is now (covers stop-and-go movers)
  const hyp = (S.bracket && S.time < S.bracketUntil && T.sp > 40) ? 1 : mainHyp(T);
  const direct = solveDirect(me.x, me.y, T, hyp, R.bSpd);
  let sol = null;
  if (direct) {
    if (S.solMode === 1) { S.solHold++; if (S.solHold >= 6) { S.solMode = 0; } } else S.solHold = 0;
    if (S.solMode === 0) sol = direct;
  } else {
    if (S.solMode === 0) { S.solHold++; if (S.solHold >= 4) { S.solMode = 1; S.lastSolAng = null; } } else S.solHold = 0;
  }
  if (!sol && (S.solMode === 1 || !direct) && T.d < 420) {
    const b = solveBounce(me.x, me.y, T, hyp, R.bSpd);
    if (b && b.len < 520) sol = b;
    else if (S.solMode === 1 && S.lastSolAng !== null && S.tick - S.lastSolTick < 5) sol = { ang: S.lastSolAng, len: 400, kind: 1, stale: 1 };
  }
  if (!sol && !direct && S.solMode === 0 && S.lastSolAng !== null && S.tick - S.lastSolTick < 5) sol = { ang: S.lastSolAng, len: 400, kind: 0, stale: 1 };
  if (sol && !sol.stale) { S.lastSolAng = sol.ang; S.lastSolTick = S.tick; }
  S.sol = sol; S.solHyp = hyp;
  return sol;
}
function strategy(s, me) {
  const E = S.enemies, T = S.target;
  S.navX = me.x; S.navY = me.y; S.alignAng = null; S.alignW = 0; S.tooClose = false;
  if (me.shield) S.shieldOn = true; else if (S.shieldOn) { S.shieldOn = false; S.shieldLostAt = S.time; }
  const tLeft = R.timeLimit - s.time, w = me.weapon ? me.weapon.type : null, dNear = S.dNear;
  if (s.phase === 'ending' || !E.length) { S.mode = 'ending'; const ci = cellIdx(me.x, me.y); S.navX = M.cx[ci]; S.navY = M.cy[ci]; return; }
  const sol = shotSolution(me, T);
  if (S.danger >= 0) S.evadeHold = 8; else if (S.evadeHold > 0) S.evadeHold--;
  const urgent = S.danger >= 0 || S.evadeHold > 0;
  const item = pickItem(s, me);
  const lowAmmo = me.ammo <= 1 && w !== 'rapid';
  let mode;
  const justLostShield = S.shieldLostAt >= 0 && S.time - S.shieldLostAt < 1.0;
  if (urgent || justLostShield) mode = 'evade';
  else if (item && item.score >= 0.3 && !(dNear < 220 && S.dangerSoft > 0) && !(dNear < 160)) mode = 'collect';
  else if (lowAmmo && dNear < 520 && tLeft > 12) mode = 'kite';
  else if (w === 'laser' && sol) mode = 'snipe';
  else mode = 'engage';
  S.mode = mode;
  const aimAng = T ? atan2(T.y - me.y, T.x - me.x) : me.angle;
  if (mode === 'evade') {
    if (S.time >= S.escUntil) { S.escUntil = S.time + 0.5; const ep = goodCell(me, T, E, cellIdx(me.x, me.y), true); S.escX = ep.x; S.escY = ep.y; S.escOk = ep.ok; }
    if (S.escOk) { const wp = navWaypoint(me.x, me.y, S.escX, S.escY, 18); S.navX = wp.x; S.navY = wp.y; }
    if (sol && !sol.stale && S.danger > 14) { S.alignAng = sol.ang; S.alignW = 0.3; }
    return;
  }
  if (mode === 'collect') {
    const wp = navWaypoint(me.x, me.y, item.it.x, item.it.y, 18); S.navX = wp.x; S.navY = wp.y;
    if (sol && !sol.stale) { S.alignAng = sol.ang; S.alignW = 0.35; } else { S.alignAng = aimAng; S.alignW = 0.15; }
    return;
  }
  if (mode === 'kite') {
    if (S.time >= S.kiteUntil) { S.kiteUntil = S.time + 0.5; const kp = kitePoint(me); S.kiteX = kp.x; S.kiteY = kp.y; }
    const wp = navWaypoint(me.x, me.y, S.kiteX, S.kiteY, 18); S.navX = wp.x; S.navY = wp.y;
    if (sol && !sol.stale) { S.alignAng = sol.ang; S.alignW = 0.6; }
    return;
  }
  if (mode === 'snipe') {
    if (T.d > 520) { const wp = navWaypoint(me.x, me.y, T.x, T.y, 20); S.navX = wp.x; S.navY = wp.y; }
    else { const p = freePoint(me, sol.ang, 40, 18); if (p) { S.navX = p.x; S.navY = p.y; } }
    S.alignAng = sol.ang; S.alignW = 1.5;
    return;
  }
  // engage
  const d = T.d;
  const losDirect = segClear(me.x, me.y, T.x, T.y, R.bR, -1);
  const lastDuel = E.length === 1;
  let Rd = 300; if (w === 'rapid' || w === 'triple') Rd = 320; if (me.shield) Rd -= 90;
  if (lastDuel && tLeft < 30) Rd = 220; if (lastDuel && tLeft < 12) Rd = 120;
  const hunt = lastDuel && tLeft < 22;
  const dxT = T.x - me.x, dyT = T.y - me.y, dT = sqrt(dxT * dxT + dyT * dyT) || 1, ux = dxT / dT, uy = dyT / dT;
  // is the target coming to me?
  const approaching = T.vp > 40 && (cos(T.a) * ux + sin(T.a) * uy) < 0 && T.sp > 40;
  const enemyAimed = T.err < 0.5 && losDirect && d < 480;
  const myCellI = cellIdx(me.x, me.y);
  if (!sol) {
    // no firing solution. If a lone enemy is the one coming to me, stop chasing and ambush its approach
    const chasing = T.vp > 40 && (cos(T.a) * ux + sin(T.a) * uy) < 0;
    if (lastDuel && chasing && tLeft < 45 && S.time - S.lastSolTick > 1.2) {
      S.navX = me.x; S.navY = me.y; S.alignAng = aimAng; S.alignW = 0.9; S.mode = 'ambush';
      return;
    }
    const wp = navWaypoint(me.x, me.y, T.x, T.y, 20); S.navX = wp.x; S.navY = wp.y;
    S.alignAng = aimAng; S.alignW = 0.3;
    S.mode = 'approach';
    return;
  }
  // bad fighting spot? (dead-end, or no lateral room against its line of fire)
  const latRoom = lateralRoom(me, ux, uy);
  const badSpot = (M.open[myCellI] <= 1 && d < 600) || (latRoom === 0 && losDirect && d < 520) || (M.open[myCellI] === 2 && latRoom <= 1 && losDirect && d < 400);
  if (badSpot && !me.shield) {
    if (S.time >= S.escUntil) { S.escUntil = S.time + 0.5; const ep = goodCell(me, T, E, myCellI); S.escX = ep.x; S.escY = ep.y; S.escOk = ep.ok; }
    if (S.escOk) {
      const wp = navWaypoint(me.x, me.y, S.escX, S.escY, 18); S.navX = wp.x; S.navY = wp.y;
      S.alignAng = sol.ang; S.alignW = 0.6;
      S.mode = 'reposition';
      return;
    }
  }
  // in-place fight: align / jink cycle
  S.mode = 'engage';
  const aimErr0 = abs(angTo(me.angle, sol.ang));
  const tooClose = d < Rd - 60;
  if (S.jinkPhase === 0) {
    const alignMin = aimErr0 / R.turn + 0.25;
    const alignMax = max(0.6, alignMin);
    const due = (S.time - S.alignStart) > alignMax || S.alignShots >= 1;
    if (due && (enemyAimed || S.dangerSoft > 0) && !(tooClose && d < 190) && !(hunt && S.dangerSoft === 0) && !(me.shield && S.dangerSoft < 3)) { S.jinkPhase = 1; S.jinkSide = Math.random() < 0.5 ? -1 : 1; S.jinkUntil = S.time + 0.9; S.jinkX = me.x; S.jinkY = me.y; }
    else if (S.time - S.alignStart > 2.5) { S.jinkPhase = 1; S.jinkSide = Math.random() < 0.5 ? -1 : 1; S.jinkUntil = S.time + 0.7; S.jinkX = me.x; S.jinkY = me.y; }
  } else {
    // committed: until we are clearly off the enemy's line of fire (or time cap, or it gets too close)
    const lx = me.x - S.jinkX, ly = me.y - S.jinkY, lat = abs(lx * -uy + ly * ux);
    if (S.time >= S.jinkUntil || lat >= 38 || (tooClose && d < 170)) { S.jinkPhase = 0; S.alignStart = S.time; S.alignShots = 0; }
  }
  if (S.jinkPhase === 1) { setJink(me, sol.ang, ux, uy, tooClose ? 1 : 0); return; }
  if (tooClose) {
    // face it and back off along the aim line: keep shooting while opening the range
    S.tooClose = true;
    let p = freePoint(me, sol.ang + PI, 90, 16) || freePoint(me, sol.ang + PI, 50, 14);
    if (!p) p = awayPoint(me, T, 90);
    S.navX = p.x; S.navY = p.y;
    S.alignAng = sol.ang; S.alignW = 1;
    return;
  }
  if (d > Rd + 110 && !approaching) { const p = freePoint(me, sol.ang, 60, 18); if (p) { S.navX = p.x; S.navY = p.y; } }
  S.alignAng = sol.ang; S.alignW = 1;
}
// free sides (>= 30px) perpendicular to the enemy direction: 0, 1 or 2
function lateralRoom(me, ux, uy) {
  let n = 0;
  for (let sgn = -1; sgn <= 1; sgn += 2) {
    const px = me.x + -uy * sgn * 32, py = me.y + ux * sgn * 32;
    if (px > 20 && px < M.w - 20 && py > 20 && py < M.h - 20 && segClear(me.x, me.y, px, py, 16, -1) && pointFree(px, py, 16)) n++;
  }
  return n;
}
// nearest cell that is open, has lateral room against the target and (ideally) keeps a line of fire
function goodCell(me, T, E, myCellI, evade) {
  const n = M.n; let best = -1, bs = -1e9;
  const dxT = T.x - me.x, dyT = T.y - me.y, dT = sqrt(dxT * dxT + dyT * dyT) || 1, ux = dxT / dT, uy = dyT / dT;
  for (let c = 0; c < n; c++) {
    const dm = M.dist[myCellI * n + c]; if (dm > 3) continue;
    const o = M.open[c]; if (o < 3) continue;
    const cx = M.cx[c], cy = M.cy[c];
    let lat = 0;
    for (let sgn = -1; sgn <= 1; sgn += 2) { const px = cx - uy * sgn * 32, py = cy + ux * sgn * 32; if (segClear(cx, cy, px, py, 16, -1) && pointFree(px, py, 16)) lat++; }
    if (lat === 0) continue;
    const los = segClear(cx, cy, T.x, T.y, R.bR, -1) ? 1 : 0;
    const eu = dist(cx, cy, T.x, T.y);
    let sc = (evade ? -1.0 * los : 1.2 * los) + 0.5 * lat - 0.6 * dm + (evade ? 0 : (eu > 200 && eu < 500 ? 0.6 : eu <= 200 ? -0.4 : 0.2));
    if (evade) { for (let k = 0; k < E.length; k++) { const e = E[k]; if (e.err < 0.6 && segClear(cx, cy, e.x, e.y, R.bR, -1)) sc -= 1.0; } }
    for (let k = 0; k < E.length; k++) { const e = E[k]; if (e !== T && segClear(cx, cy, e.x, e.y, R.bR, -1)) sc -= 0.8; }
    if (sc > bs) { bs = sc; best = c; }
  }
  if (best < 0) return { x: me.x, y: me.y, ok: false };
  return { x: M.cx[best], y: M.cy[best], ok: true };
}
// ---------------- weapons ----------------
function weapons(s, me, act) {
  const w = me.weapon ? me.weapon.type : null, T = S.target, cd = me.fireCooldown <= DT + 1e-9;
  if (w === 'laser' && cd && S.enemies.length) {
    let bestErr = 1e9, bestAng = null;
    for (let i = 0; i < S.enemies.length; i++) {
      const e = S.enemies[i];
      const sol = solveDirect(me.x, me.y, e, 1, 1e9) || solveBounce(me.x, me.y, e, 1, 1e9);
      if (!sol) continue;
      const err = angTo(me.angle, sol.ang);
      if (abs(err) < abs(bestErr)) { bestErr = err; bestAng = sol.ang; }
    }
    if (bestAng !== null) {
      if (abs(bestErr) <= TURN_STEP && (S.danger < 0 || S.danger > 12)) {
        const a2 = bestAng, sp = act.move >= 0 ? R.spd : R.rev;
        const pts = laserPath(me.x + cos(a2) * act.move * sp * DT, me.y + sin(a2) * act.move * sp * DT, a2);
        for (let i = 0; i < S.enemies.length; i++) {
          const e = S.enemies[i]; predict(e, DT, 0, PR1);
          if (beamHits(pts, PR1.x, PR1.y, cos(PR1.a), sin(PR1.a), 4)) { act.turn = clamp(bestErr / TURN_STEP, -1, 1); act.useProp = true; act.fire = false; return; }
        }
      }
      S.alignAng = bestAng; S.alignW = max(S.alignW, 1.5);
    }
  }
  if (w === 'homing' && cd && T) {
    const err = angTo(me.angle, atan2(T.y - me.y, T.x - me.x));
    if (abs(err) < 0.45 && T.d < 900) { act.useProp = true; act.fire = false; return; }
    if (abs(err) < 1.3) { S.alignAng = atan2(T.y - me.y, T.x - me.x); S.alignW = max(S.alignW, 1.2); }
  }
  if (w === 'frag' && cd && T) {
    const sol = solveDirect(me.x, me.y, T, 1, R.props.frag.speed) || solveBounce(me.x, me.y, T, 1, R.props.frag.speed);
    if (sol && sol.len < 205 && T.d >= 115) {
      const dMe = T.d, shielded = !segClear(me.x, me.y, T.x, T.y, 0, -1);
      if (dMe >= 135 || shielded) {
        const err = angTo(me.angle, sol.ang);
        if (abs(err) <= TURN_STEP && (S.danger < 0 || S.danger > 12)) { act.turn = clamp(err / TURN_STEP, -1, 1); act.useProp = true; act.fire = false; return; }
        S.alignAng = sol.ang; S.alignW = max(S.alignW, 1.3);
      }
    }
  }
  if (w === 'mine' && cd) {
    let drop = false;
    for (let i = 0; i < S.enemies.length; i++) {
      const e = S.enemies[i], dx = e.x - me.x, dy = e.y - me.y, d = sqrt(dx * dx + dy * dy);
      if (d > 240) continue;
      const rel = abs(angTo(me.angle + PI, atan2(dy, dx)));
      const closing = (e.vx * -dx + e.vy * -dy) > 15;
      if (rel < 1.0 && closing) drop = true;
    }
    if (S.mode === 'kite' && S.dNear < 320) drop = true;
    if (S.mode === 'engage' && S.tooClose && S.dNear < 230) drop = true;
    if (drop) { act.useProp = true; act.fire = false; return; }
  }
}
function guide(s, me, act) {
  let m = null;
  for (let i = 0; i < s.missiles.length; i++) if (s.missiles[i].owner === me.id) { m = s.missiles[i]; break; }
  if (!m) return;
  let T = null, bd = 1e9;
  for (let i = 0; i < S.enemies.length; i++) { const e = S.enemies[i]; const d = dist(e.x, e.y, m.x, m.y); if (d < bd) { bd = d; T = e; } }
  if (!T) { act.steer = 0; return; }
  let dx, dy;
  if (segClear(m.x, m.y, T.x, T.y, 6, -1)) { const t = bd / R.props.homing.speed; dx = T.x + T.vx * t * 0.85 - m.x; dy = T.y + T.vy * t * 0.85 - m.y; }
  else { const wp = navWaypoint(m.x, m.y, T.x, T.y, 8); dx = wp.x - m.x; dy = wp.y - m.y; }
  act.steer = clamp(angTo(m.angle, atan2(dy, dx)) / (R.props.homing.turnRate * DT), -1, 1);
}
function missileIntercept(s, me, px, py) {
  let m = null, bd = 1e9;
  for (let i = 0; i < s.missiles.length; i++) {
    const mm = s.missiles[i]; if (mm.owner === me.id) continue;
    const d = dist(mm.x, mm.y, me.x, me.y);
    if (((mm.x - me.x) * mm.vx + (mm.y - me.y) * mm.vy) < 0 && d < 380 && d < bd) { bd = d; m = mm; }
  }
  if (!m) return 0;
  let t = bd / R.bSpd, tx = m.x, ty = m.y;
  for (let it = 0; it < 3; it++) { tx = m.x + m.vx * t; ty = m.y + m.vy * t; t = dist(tx, ty, px, py) / R.bSpd; }
  const ang = atan2(ty - py, tx - px), err = angTo(me.angle, ang);
  if (abs(err) <= TURN_STEP) { if (segClear(px, py, tx, ty, R.bR, -1)) return 1; return 0; }
  S.alignAng = ang; S.alignW = max(S.alignW, 1.4);
  return -1;
}
// would my own bullet (if it misses everything) come back and hit me while I keep doing `act`?
const SELF = { x: 0, y: 0, vx: 0, vy: 0 };
function selfRisk(px, py, ang, act, me) {
  const W = wallsIn(min(px, me.x) - 420, min(py, me.y) - 420, max(px, me.x) + 420, max(py, me.y) + 420, WB2);
  SELF.x = px; SELF.y = py; SELF.vx = cos(ang) * R.bSpd; SELF.vy = sin(ang) * R.bSpd;
  stepCircle(SELF, R.bR, MUZZLE / R.bSpd, W);
  let x = me.x, y = me.y, a = me.angle;
  const NW = S.nearWalls, mv = act.move, tn = act.turn, sp = mv >= 0 ? R.spd : R.rev;
  for (let k = 1; k <= 100; k++) {
    stepCircle(SELF, R.bR, DT, W);
    if (tn) a = normA(a + tn * TURN_STEP);
    const cs = cos(a), sn = sin(a);
    if (mv) { x += cs * mv * sp * DT; y += sn * mv * sp * DT; }
    for (let wi = 0; wi < NW.length; wi++) { if (x + RAD < NW[wi].x1 || x - RAD > NW[wi].x2 || y + RAD < NW[wi].y1 || y - RAD > NW[wi].y2) continue; const mtv = obbMTV(x, y, cs, sn, NW[wi]); if (mtv) { x += mtv.x; y += mtv.y; } }
    if (k * DT >= R.grace && circleHits(SELF.x, SELF.y, R.bR + 2, x, y, cs, sn)) return k;
  }
  return -1;
}
function fireDecision(s, me, act) {
  const w = me.weapon ? me.weapon.type : null, rapid = w === 'rapid';
  if (me.fireCooldown > DT + 1e-9) { return false; }
  if (act.useProp) { return false; }
  if (!rapid && me.ammo < 1 && me.ammoRegenIn > DT) { return false; }
  const a2 = normA(me.angle + act.turn * TURN_STEP), sp = act.move >= 0 ? R.spd : R.rev;
  const px = me.x + cos(a2) * act.move * sp * DT, py = me.y + sin(a2) * act.move * sp * DT;
  const mi = missileIntercept(s, me, px, py);
  if (mi === 1) return true;
  if (mi === -1) { return false; }
  const T = S.target; if (!T) { return false; }
  const sol = S.sol;
  if (sol && abs(angTo(a2, sol.ang)) > 0.14) { return false; }
  const maxT = sol ? ceil(sol.len / R.bSpd / DT) + 8 : 60;
  const W = wallsIn(min(px, T.x) - 60, min(py, T.y) - 60, max(px, T.x) + 60, max(py, T.y) + 60, WB);
  let k = simShot(px, py, a2, T, S.solHyp, maxT, 0, W);
  if (k < 0 && (rapid || S.solHyp !== 0)) k = simShot(px, py, a2, T, 0, maxT, 0, W);
  if (k < 0 && rapid) k = simShot(px, py, a2, T, 1, maxT, 0, W);
  if (k < 0) return false;
  // self-hit pre-check (only matters if the target dodges)
  const sr = selfRisk(px, py, a2, act, me);
  if (sr >= 0 && sr < 45) return false;
  S.shotIdx++; S.shotsAt.push(S.time); S.alignShots++;
  if (!S.bracket && S.solHyp === 0 && T.sp > 40) { S.bracket = true; S.bracketUntil = S.time + 0.5; } else S.bracket = false;
  if (rapid) return true;
  const ammo = me.ammo, d = T.d;
  if (ammo >= 4) return true;
  if (ammo === 3) return k <= 55 || d < 250;
  if (ammo === 2) return k <= 45 || d < 200;
  return (k <= 30 && d < 220) || d < 120;
}

// ---------------- main ----------------
function think(s) {
  S.tick = s.tick; S.time = s.time; S.phase = s.phase;
  const me = s.me;
  const act = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  track(s);
  nearWalls(me);
  buildThreats(s, me);
  buildEnemies(s, me);
  chooseTarget(me);
  assessDanger(me);
  strategy(s, me);
  if (s.phase === 'countdown') return act;
  plan(me, act);
  weapons(s, me, act);
  if (S.alignAng !== null && S.alignW >= 0.99 && S.danger < 0 && !act.useProp) act.turn = clamp(angTo(me.angle, S.alignAng) / TURN_STEP, -1, 1);
  act.fire = fireDecision(s, me, act);
  guide(s, me, act);
  if (S.time >= S.stuckCheck) {
    if (S.stuckCheck > 0 && dist(me.x, me.y, S.lastX, S.lastY) < 12 && dist(S.navX, S.navY, me.x, me.y) > 50 && (S.mode === 'reposition' || S.mode === 'collect' || S.mode === 'kite' || abs(act.move) > 0.3)) { S.unstickUntil = S.time + 0.6; S.unstickDir = Math.random() < 0.5 ? -1 : 1; }
    S.lastX = me.x; S.lastY = me.y; S.stuckCheck = S.time + 1.0;
  }
  if (S.time < S.unstickUntil && S.danger < 0) { act.move = -0.6; act.turn = S.unstickDir; act.fire = false; }
  S.last.move = act.move; S.last.turn = act.turn;
  return act;
}
init = function (info) {
  try {
    const r = info && info.rules;
    if (r) {
      if (r.tickRate) R.tick = r.tickRate;
      if (r.tank) { R.len = r.tank.length; R.wid = r.tank.width; R.spd = r.tank.maxSpeed; R.rev = r.tank.maxReverseSpeed; R.turn = r.tank.maxTurnRate; }
      if (r.ammo) { R.ammoMax = r.ammo.max; R.regen = r.ammo.regenSeconds; R.cd = r.ammo.fireCooldown; R.propCd = r.ammo.propCooldown; }
      if (r.bullet) { R.bSpd = r.bullet.speed; R.bR = r.bullet.radius; R.bLife = r.bullet.life; R.grace = r.bullet.ownerImmunity; }
      if (r.round && r.round.timeLimit) R.timeLimit = r.round.timeLimit;
      if (r.props) for (const k in R.props) if (r.props[k]) Object.assign(R.props[k], r.props[k]);
    }
    DT = 1 / R.tick; TURN_STEP = R.turn * DT; HL = R.len / 2; HW = R.wid / 2; MUZZLE = HL + R.bR + 1; RAD = sqrt(HL * HL + HW * HW); P_blast = R.props.mine.blast;
    if (info && info.map) initMap(info.map);
    resetState();
  } catch (e) { /* keep defaults */ }
};
decide = function (s) {
  try { return think(s); } catch (e) { return { move: S.last.move * 0.5, turn: 0, fire: false, useProp: false, steer: 0 }; }
};
})();
