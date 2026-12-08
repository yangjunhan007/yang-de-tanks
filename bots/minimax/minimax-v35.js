var BOT = (function () {
// ============================================================================
//  TANK ARENA  ·  "PREDICTOR"
//  Every decision comes from forward simulation of the real engine physics.
//
//   1. DANGER MAP    every bullet, fragment and enemy missile is traced exactly
//                    (wall ricochets included) for the next 2.2 s.
//   2. AIM SOLVER    the bullet we would fire is simulated against 5 motion
//                    hypotheses per enemy for 2.2 s of flight, so direct shots,
//                    bank shots and double bank shots all come out of the same
//                    code.  A shot is refused when it could ricochet back into us.
//   3. LETHALITY     for every candidate manoeuvre we also ask the exact
//                    question "if each enemy swings its gun onto me and fires
//                    with a sensible lead, does it hit the path I just chose?"
//   4. PLANNER       ~140 candidate manoeuvres (constant, two phase, aim
//                    seeking) are rolled out for 0.75 s and scored on bullet
//                    hits, near misses, ricochets that will sweep the spot we
//                    are heading to, lethal enemy shots, mines, grenades,
//                    progress toward the goal and alignment with the best shot.
//   5. GOALS         fight (kite at a safe distance), hunt, grab items, hide;
//                    extra caution while the field is crowded.
//   6. PROPS         laser (aimed, multi hit), homing (steered along the cell
//                    path), frag (aimed, checked against self damage), mine.
//
//  Timing: 0.3 - 0.5 ms per decide() in a browser worker (budget 20 ms).
// ============================================================================
var TAU = Math.PI * 2;

// ------------------------------------------------------------------ tunables
var CFG = {
  W_DEATH: 1e6,
  W_SHIELD: 400,
  W_NEAR: 3,
  NEAR_D: 14,
  W_FUT: 120,
  W_EXPO: 60,
  W_GOAL: 0.55,
  W_AIM: 110,
  W_AIM_IDLE: 45,
  W_LETHAL: 260,
  W_HAZ: 700,
  W_RAM: 40,
  W_STUCK: 30,
  EXPOSURE_T: 0.9,
  FIRE_W: 0.4,
  FIRE_W_DUEL: 0.2,
  HUNT_DIST: 130,
  KITE_DIST: 175,
};

// ------------------------------------------------------------------ world
var R = null, M = null;
var walls = [], cols = 0, rows = 0, cell = 110, mapW = 0, mapH = 0, nCells = 0;
var HL = 21, HW = 12, VMAX = 130, VREV = 90, TURN = 3.4;
var BSPEED = 290, BR = 3.5, BLIFE = 5, BGRACE = 0.25;
var DT = 1 / 60, MUZZLE = 25.5;
var AMMO_MAX = 8, FIRE_CD = 0.25;
var P_HOMING_SPEED = 170, P_HOMING_TURN = 6, P_HOMING_R = 5;
var P_FRAG_SPEED = 200, P_FRAG_FUSE = 1.1, P_FRAG_R = 5, P_FRAG_PIECE = 260, P_FRAG_PIECE_LIFE = 1.2;
var P_MINE_ARM = 1.5, P_MINE_TRIG = 24, P_MINE_BLAST = 56, P_MINE_MARGIN = 2, P_MINE_LIFE = 30;
var P_LASER_BOUNCE = 4;
var PICK_R = 12, ITEM_LIFE = 16;
var TIME_LIMIT = 60;

var HOR = 45;      // planning horizon (ticks)
var SHOT_T = 130;   // shot evaluation horizon (ticks)
var NH = 5;        // motion hypotheses per enemy
var HWGT = [0.4, 0.2, 0.15, 0.125, 0.125];
var HS = SHOT_T + 2;

var nowFn = (typeof performance !== 'undefined' && performance && performance.now)
  ? function () { return performance.now(); } : function () { return Date.now(); };

var gT = 0, gNx = 0, gNy = 0, gMx = 0, gMy = 0;
var plX = new Float64Array(96), plY = new Float64Array(96), plN = 0;
var IDLE = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
var ACOS = new Float64Array(257);

var bSize = 55, bCols = 1, bRows = 1, wallBuckets = [];
var cRes = 4, cCols = 1, cRows = 1, clr = null;
var adj = [];
var vis = null;
var bfsCache = {};

var myId = -1, meX = 0, meY = 0, meA = 0, meShield = false, meAmmo = 0, meCd = 0, meWeapon = null;
var gameTime = 0, gameTick = 0;
var enemies = [], enemyN = 0;
var dng = [], dngN = 0, dngPool = [], rel = [], relN = 0, fut = [], futN = 0;
var haz = [], hazN = 0;
var trajX = new Float64Array(HOR + 2), trajY = new Float64Array(HOR + 2), trajA = new Float64Array(HOR + 2);
var trajC = new Float64Array(HOR + 2), trajS = new Float64Array(HOR + 2);
var sBuf = new Float64Array((SHOT_T + 2) * 2);
var track = {}, mineLeft = {};
var tStart = 0;
var scanBest = { ang: 0, w: 0, pw: 0, tick: -99 };
var lastFireTick = -99, laserAim = null, lastMove = 0, lastDur = 0, fragAim = null;
var openCaution = 0;
var bankTh = new Uint8Array(16), nearWalls = [];

// ------------------------------------------------------------------ helpers
function normA(a) { a %= TAU; if (a > Math.PI) a -= TAU; else if (a <= -Math.PI) a += TAU; return a; }
function angTo(a, b) { return normA(b - a); }
function cellIdx(x, y) {
  var c = (x / cell) | 0, r = (y / cell) | 0;
  if (c < 0) c = 0; else if (c >= cols) c = cols - 1;
  if (r < 0) r = 0; else if (r >= rows) r = rows - 1;
  return r * cols + c;
}
function cellCx(i) { return ((i % cols) + 0.5) * cell; }
function cellCy(i) { return (((i / cols) | 0) + 0.5) * cell; }

function rayRect(ox, oy, dx, dy, x1, y1, x2, y2) {
  if (dx === 0 && dy === 0) return false;
  var tmin = -Infinity, tmax = Infinity, nx = 0, ny = 0, ta, tb, n, s;
  if (dx === 0) { if (ox < x1 || ox > x2) return false; }
  else {
    ta = (x1 - ox) / dx; tb = (x2 - ox) / dx; n = -1;
    if (ta > tb) { s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = n; ny = 0; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return false;
  }
  if (dy === 0) { if (oy < y1 || oy > y2) return false; }
  else {
    ta = (y1 - oy) / dy; tb = (y2 - oy) / dy; n = -1;
    if (ta > tb) { s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = 0; ny = n; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return false;
  }
  if (tmax < 0) return false;
  gT = tmin; gNx = nx; gNy = ny;
  return true;
}

function obbRectMTV(cx, cy, a, w) {
  return obbRectMTVc(cx, cy, Math.cos(a), Math.sin(a), w);
}

// same test with the orientation already resolved (the hot path)
function obbRectMTVc(cx, cy, cs, sn, w) {
  var rx = (w.x1 + w.x2) * 0.5, ry = (w.y1 + w.y2) * 0.5, rhx = (w.x2 - w.x1) * 0.5, rhy = (w.y2 - w.y1) * 0.5;
  var dx = cx - rx, dy = cy - ry, EPS = 1e-7;
  var best = Infinity, mx = 0, my = 0, ov, du, dv;
  ov = rhx + Math.abs(cs) * HL + Math.abs(sn) * HW - Math.abs(dx);
  if (ov <= EPS) return 0;
  best = ov; mx = dx >= 0 ? 1 : -1; my = 0;
  ov = rhy + Math.abs(sn) * HL + Math.abs(cs) * HW - Math.abs(dy);
  if (ov <= EPS) return 0;
  if (ov < best) { best = ov; mx = 0; my = dy >= 0 ? 1 : -1; }
  du = dx * cs + dy * sn;
  ov = HL + Math.abs(cs) * rhx + Math.abs(sn) * rhy - Math.abs(du);
  if (ov <= EPS) return 0;
  if (ov < best) { best = ov; mx = du >= 0 ? cs : -cs; my = du >= 0 ? sn : -sn; }
  dv = -dx * sn + dy * cs;
  ov = HW + Math.abs(sn) * rhx + Math.abs(cs) * rhy - Math.abs(dv);
  if (ov <= EPS) return 0;
  if (ov < best) { best = ov; mx = dv >= 0 ? -sn : sn; my = dv >= 0 ? cs : -cs; }
  gMx = mx * best; gMy = my * best;
  return best;
}

function segClear(x1, y1, x2, y2, r) { return segClearX(x1, y1, x2, y2, r, null); }
function segClearX(x1, y1, x2, y2, r, skip) {
  var dx = x2 - x1, dy = y2 - y1;
  for (var i = 0; i < walls.length; i++) {
    var w = walls[i];
    if (w === skip) continue;
    if (rayRect(x1, y1, dx, dy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r)) { if (gT <= 1 && gT >= -1e-9) return false; }
  }
  return true;
}

function tracePoly(x, y, ux, uy, maxDist, r) {
  var n = 1, remain = maxDist, guard = 0, i, w, bestT, bnx, bny;
  plX[0] = x; plY[0] = y;
  while (remain > 1e-6 && guard++ < 40) {
    bestT = Infinity; bnx = 0; bny = 0;
    for (i = 0; i < walls.length; i++) {
      w = walls[i];
      if (rayRect(x, y, ux, uy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r)) {
        if (gT >= 0 && gT < bestT) { bestT = gT; bnx = gNx; bny = gNy; }
      }
    }
    if (bestT === Infinity || bestT >= remain) {
      x += ux * remain; y += uy * remain; plX[n] = x; plY[n] = y; n++; break;
    }
    x += ux * bestT; y += uy * bestT; plX[n] = x; plY[n] = y; n++;
    remain -= bestT;
    if (bnx !== 0) ux = -ux;
    if (bny !== 0) uy = -uy;
    x += bnx * 1e-3; y += bny * 1e-3;
  }
  plN = n;
  return n;
}

// sample the current polyline at arc lengths startS + k*stepS, k=1..count -> buf[k*2], buf[k*2+1]
function samplePoly(buf, startS, stepS, count) {
  var seg = 1, acc = 0, k, s, u, sx, sy;
  var segLen = Math.sqrt((plX[1] - plX[0]) * (plX[1] - plX[0]) + (plY[1] - plY[0]) * (plY[1] - plY[0]));
  for (k = 1; k <= count; k++) {
    s = startS + stepS * k;
    while (seg < plN - 1 && acc + segLen < s) {
      acc += segLen; seg++;
      sx = plX[seg] - plX[seg - 1]; sy = plY[seg] - plY[seg - 1];
      segLen = Math.sqrt(sx * sx + sy * sy);
    }
    u = segLen > 1e-9 ? (s - acc) / segLen : 0;
    if (u > 1) u = 1;
    buf[k * 2] = plX[seg - 1] + (plX[seg] - plX[seg - 1]) * u;
    buf[k * 2 + 1] = plY[seg - 1] + (plY[seg] - plY[seg - 1]) * u;
  }
}

// ------------------------------------------------------------------ init
function init(info) {
  R = info.rules; M = info.map;
  walls = M.walls; cols = M.cols; rows = M.rows; cell = M.cell; mapW = M.width; mapH = M.height;
  nCells = cols * rows;
  HL = R.tank.length / 2; HW = R.tank.width / 2;
  VMAX = R.tank.maxSpeed; VREV = R.tank.maxReverseSpeed; TURN = R.tank.maxTurnRate;
  BSPEED = R.bullet.speed; BR = R.bullet.radius; BLIFE = R.bullet.life; BGRACE = R.bullet.ownerImmunity;
  AMMO_MAX = R.ammo.max; FIRE_CD = R.ammo.fireCooldown;
  DT = R.dt; MUZZLE = HL + BR + 1;
  var P = R.props;
  P_HOMING_SPEED = P.homing.speed; P_HOMING_TURN = P.homing.turnRate; P_HOMING_R = P.homing.radius;
  P_FRAG_SPEED = P.frag.speed; P_FRAG_FUSE = P.frag.fuse; P_FRAG_R = P.frag.radius;
  P_FRAG_PIECE = P.frag.pieceSpeed; P_FRAG_PIECE_LIFE = P.frag.pieceLife;
  P_MINE_ARM = P.mine.arm; P_MINE_TRIG = P.mine.trigger; P_MINE_BLAST = P.mine.blast; P_MINE_MARGIN = P.mine.ownerMargin; P_MINE_LIFE = P.mine.life;
  P_LASER_BOUNCE = P.laser.bounces;
  PICK_R = R.items.pickupRadius; ITEM_LIFE = R.items.life;
  TIME_LIMIT = R.round.timeLimit;
  myId = info.you.id;
  var i, j, k;
  for (i = 0; i <= 256; i++) ACOS[i] = Math.acos(-1 + i / 128);

  bSize = 55; bCols = Math.ceil(mapW / bSize); bRows = Math.ceil(mapH / bSize);
  wallBuckets = [];
  for (i = 0; i < bCols * bRows; i++) wallBuckets.push([]);
  for (i = 0; i < walls.length; i++) {
    var w = walls[i];
    var bx1 = Math.max(0, Math.floor((w.x1 - 30) / bSize)), bx2 = Math.min(bCols - 1, Math.floor((w.x2 + 30) / bSize));
    var by1 = Math.max(0, Math.floor((w.y1 - 30) / bSize)), by2 = Math.min(bRows - 1, Math.floor((w.y2 + 30) / bSize));
    for (j = by1; j <= by2; j++) for (k = bx1; k <= bx2; k++) wallBuckets[j * bCols + k].push(w);
  }
  // occupancy + chamfer distance to nearest wall
  cRes = 4; cCols = Math.ceil(mapW / cRes) + 2; cRows = Math.ceil(mapH / cRes) + 2;
  var d = new Float32Array(cCols * cRows), INF = 1e5;
  for (i = 0; i < cCols * cRows; i++) d[i] = INF;
  for (i = 0; i < walls.length; i++) {
    var ww = walls[i];
    var gx1 = Math.max(0, Math.floor(ww.x1 / cRes)), gx2 = Math.min(cCols - 1, Math.ceil(ww.x2 / cRes));
    var gy1 = Math.max(0, Math.floor(ww.y1 / cRes)), gy2 = Math.min(cRows - 1, Math.ceil(ww.y2 / cRes));
    for (j = gy1; j <= gy2; j++) for (k = gx1; k <= gx2; k++) d[j * cCols + k] = 0;
  }
  var x, y, v;
  for (y = 0; y < cRows; y++) for (x = 0; x < cCols; x++) {
    i = y * cCols + x; v = d[i];
    if (x > 0 && d[i - 1] + 3 < v) v = d[i - 1] + 3;
    if (y > 0 && d[i - cCols] + 3 < v) v = d[i - cCols] + 3;
    if (x > 0 && y > 0 && d[i - cCols - 1] + 4 < v) v = d[i - cCols - 1] + 4;
    if (x < cCols - 1 && y > 0 && d[i - cCols + 1] + 4 < v) v = d[i - cCols + 1] + 4;
    d[i] = v;
  }
  for (y = cRows - 1; y >= 0; y--) for (x = cCols - 1; x >= 0; x--) {
    i = y * cCols + x; v = d[i];
    if (x < cCols - 1 && d[i + 1] + 3 < v) v = d[i + 1] + 3;
    if (y < cRows - 1 && d[i + cCols] + 3 < v) v = d[i + cCols] + 3;
    if (x < cCols - 1 && y < cRows - 1 && d[i + cCols + 1] + 4 < v) v = d[i + cCols + 1] + 4;
    if (x > 0 && y < cRows - 1 && d[i + cCols - 1] + 4 < v) v = d[i + cCols - 1] + 4;
    d[i] = v;
  }
  clr = new Float32Array(cCols * cRows);
  for (i = 0; i < cCols * cRows; i++) clr[i] = d[i] * cRes / 3;
  // adjacency
  adj = [];
  for (i = 0; i < nCells; i++) adj.push([]);
  for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
    var cl = M.cells[r][c], idx = r * cols + c;
    if (!cl.n && r > 0) adj[idx].push(idx - cols);
    if (!cl.e && c < cols - 1) adj[idx].push(idx + 1);
    if (!cl.s && r < rows - 1) adj[idx].push(idx + cols);
    if (!cl.w && c > 0) adj[idx].push(idx - 1);
  }
  vis = new Uint8Array(nCells * nCells);
  for (i = 0; i < nCells; i++) for (j = 0; j < nCells; j++) {
    vis[i * nCells + j] = segClear(cellCx(i), cellCy(i), cellCx(j), cellCy(j), BR + 1.5) ? 1 : 0;
  }
  bfsCache = {}; track = {}; mineLeft = {};
  enemies = [];
  for (i = 0; i < 12; i++) {
    enemies.push({ id: -1, x: 0, y: 0, a: 0, alive: false, shield: false, weapon: null, sp: 0, w: 0,
      hx: new Float32Array(NH * HS), hy: new Float32Array(NH * HS), hc: new Float32Array(NH * HS), hs: new Float32Array(NH * HS) });
  }
  haz = [];
  for (i = 0; i < 16; i++) haz.push({ x: 0, y: 0, r: 0, w: 0 });
  scanBest.tick = -99;
}

function bfsField(goal) {
  var f = bfsCache[goal];
  if (f) return f;
  var dist = new Int16Array(nCells), i, q = [goal];
  for (i = 0; i < nCells; i++) dist[i] = -1;
  dist[goal] = 0;
  for (i = 0; i < q.length; i++) {
    var cur = q[i], nb = adj[cur];
    for (var k = 0; k < nb.length; k++) { var m = nb[k]; if (dist[m] < 0) { dist[m] = dist[cur] + 1; q.push(m); } }
  }
  bfsCache[goal] = dist;
  return dist;
}

function navDist(x, y, field, gx, gy) {
  var ci = cellIdx(x, y), d = field[ci];
  if (d < 0) return 4000;
  if (d === 0) { var ex = x - gx, ey = y - gy; return Math.sqrt(ex * ex + ey * ey); }
  var best = 1e9, nb = adj[ci];
  for (var k = 0; k < nb.length; k++) {
    var m = nb[k];
    if (field[m] === d - 1) { var vx = x - cellCx(m), vy = y - cellCy(m), v = Math.sqrt(vx * vx + vy * vy); if (v < best) best = v; }
  }
  return (d - 1) * cell + best;
}

// ------------------------------------------------------------------ tank stepping
function clearAt(x, y) {
  var gx = (x / cRes) | 0, gy = (y / cRes) | 0;
  if (gx < 0) gx = 0; else if (gx >= cCols) gx = cCols - 1;
  if (gy < 0) gy = 0; else if (gy >= cRows) gy = cRows - 1;
  return clr[gy * cCols + gx];
}

function pushOutWalls(p) {
  if (clearAt(p.x, p.y) > 28) return;
  var bx = (p.x / bSize) | 0, by = (p.y / bSize) | 0;
  if (bx < 0) bx = 0; else if (bx >= bCols) bx = bCols - 1;
  if (by < 0) by = 0; else if (by >= bRows) by = bRows - 1;
  var list = wallBuckets[by * bCols + bx];
  var cs = Math.cos(p.a), sn = Math.sin(p.a);
  for (var it = 0; it < 4; it++) {
    var moved = false;
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (p.x < w.x1 - 26 || p.x > w.x2 + 26 || p.y < w.y1 - 26 || p.y > w.y2 + 26) continue;
      if (obbRectMTVc(p.x, p.y, cs, sn, w) > 0) { p.x += gMx; p.y += gMy; moved = true; }
    }
    if (!moved) break;
  }
}

function poseFree(x, y, a) {
  if (clearAt(x, y) > 28) return true;
  var bx = (x / bSize) | 0, by = (y / bSize) | 0;
  if (bx < 0) bx = 0; else if (bx >= bCols) bx = bCols - 1;
  if (by < 0) by = 0; else if (by >= bRows) by = bRows - 1;
  var list = wallBuckets[by * bCols + bx];
  var cs = Math.cos(a), sn = Math.sin(a);
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (x < w.x1 - 26 || x > w.x2 + 26 || y < w.y1 - 26 || y > w.y2 + 26) continue;
    if (obbRectMTVc(x, y, cs, sn, w) > 0) return false;
  }
  return true;
}

// ------------------------------------------------------------------ per tick
function updateTrack(s) {
  var i, o, en, tr;
  enemyN = 0;
  for (i = 0; i < s.enemies.length; i++) {
    o = s.enemies[i];
    if (!o.alive) continue;
    en = enemies[enemyN++];
    en.id = o.id; en.x = o.x; en.y = o.y; en.a = o.angle; en.alive = true; en.shield = o.shield; en.weapon = o.weapon;
    tr = track[o.id];
    if (tr && s.tick - tr.tick === 1) {
      var vx = (o.x - tr.x) / DT, vy = (o.y - tr.y) / DT;
      var fs = vx * Math.cos(o.angle) + vy * Math.sin(o.angle);
      var w = angTo(tr.a, o.angle) / DT;
      en.sp = 0.55 * fs + 0.45 * tr.fs;
      en.w = 0.55 * w + 0.45 * tr.w;
    } else if (tr) { en.sp = tr.fs; en.w = tr.w; }
    else { en.sp = 0; en.w = 0; }
    if (en.sp > VMAX) en.sp = VMAX; else if (en.sp < -VREV) en.sp = -VREV;
    if (en.w > TURN) en.w = TURN; else if (en.w < -TURN) en.w = -TURN;
    track[o.id] = { x: o.x, y: o.y, a: o.angle, fs: en.sp, w: en.w, tick: s.tick };
  }
}

function buildHyps() {
  var i, h, k, off, sp, w, x, y, a, c, s, cd, sd, nx, ny;
  for (i = 0; i < enemyN; i++) {
    var e = enemies[i];
    for (h = 0; h < NH; h++) {
      off = h * HS;
      if (h === 0) { sp = e.sp; w = e.w; }
      else if (h === 1) { sp = 0; w = 0; }
      else if (h === 2) { sp = -VREV * 0.8; w = 0; }
      else if (h === 3) { sp = VMAX; w = TURN; }
      else if (h === 4) { sp = VMAX; w = -TURN; }
      else if (h === 5) { sp = VMAX; w = TURN * 0.5; }
      else { sp = VMAX; w = -TURN * 0.5; }
      x = e.x; y = e.y; a = e.a; c = Math.cos(a); s = Math.sin(a);
      cd = Math.cos(w * DT); sd = Math.sin(w * DT);
      var stepLen = sp * DT;
      e.hx[off] = x; e.hy[off] = y; e.hc[off] = c; e.hs[off] = s;
      for (k = 1; k <= SHOT_T; k++) {
        var nc = c * cd - s * sd, ns = s * cd + c * sd;
        c = nc; s = ns;
        nx = x + c * stepLen; ny = y + s * stepLen;
        if (poseFree(nx, ny, Math.atan2(s, c))) { x = nx; y = ny; }
        e.hx[off + k] = x; e.hy[off + k] = y; e.hc[off + k] = c; e.hs[off + k] = s;
      }
    }
  }
}

// ------------------------------------------------------------------ danger map
var DNG_T = 130;     // how far ahead bullet paths are traced
var PL_MAX = 28;
var plPool = [];
function addDanger(x, y, vx, vy, r, nTicks, owner, graceTicks) {
  var sp = Math.sqrt(vx * vx + vy * vy);
  if (sp < 1e-6) return;
  var n = tracePoly(x, y, vx / sp, vy / sp, sp * DT * nTicks + 2, r);
  var buf = dngPool[dngN] || (dngPool[dngN] = new Float32Array((HOR + 2) * 2));
  samplePoly(buf, 0, sp * DT, Math.min(HOR, nTicks));
  var minD = 1e9, k, dx, dy, d2, hk = Math.min(HOR, nTicks);
  for (k = 1; k <= hk; k += 3) { dx = buf[k * 2] - meX; dy = buf[k * 2 + 1] - meY; d2 = dx * dx + dy * dy; if (d2 < minD) minD = d2; }
  // keep the polyline for the long range look ahead
  var pl = plPool[dngN] || (plPool[dngN] = new Float32Array(PL_MAX * 3));
  var pn = n < PL_MAX ? n : PL_MAX, acc = 0;
  for (k = 0; k < pn; k++) {
    pl[k * 3] = plX[k]; pl[k * 3 + 1] = plY[k];
    if (k > 0) { dx = plX[k] - plX[k - 1]; dy = plY[k] - plY[k - 1]; acc += Math.sqrt(dx * dx + dy * dy); }
    pl[k * 3 + 2] = acc;
  }
  var o = dng[dngN] || (dng[dngN] = {});
  o.buf = buf; o.n = hk; o.r = r; o.owner = owner; o.grace = graceTicks; o.minD = Math.sqrt(minD);
  o.pl = pl; o.pn = pn; o.x0 = x; o.y0 = y; o.sp = sp;
  // distance from the far part of the path to us (for the long range look ahead list)
  var futD = 1e9, arc0 = BSPEED * DT * HOR;
  for (k = 1; k < pn; k++) {
    if (pl[k * 3 + 2] <= arc0) continue;
    var fx0 = pl[(k - 1) * 3], fy0 = pl[(k - 1) * 3 + 1], fsx = pl[k * 3] - fx0, fsy = pl[k * 3 + 1] - fy0;
    var fsl = fsx * fsx + fsy * fsy;
    if (fsl < 1e-9) continue;
    var ftt = ((meX - fx0) * fsx + (meY - fy0) * fsy) / fsl;
    if (ftt < 0) ftt = 0; else if (ftt > 1) ftt = 1;
    var fqx = fx0 + fsx * ftt - meX, fqy = fy0 + fsy * ftt - meY, fq = fqx * fqx + fqy * fqy;
    if (fq < futD) futD = fq;
  }
  o.futD = Math.sqrt(futD);
  dngN++;
}

function buildDanger(s) {
  var i, b, grace, life, age;
  dngN = 0;
  for (i = 0; i < s.bullets.length; i++) {
    b = s.bullets[i];
    life = b.kind === 'frag' ? P_FRAG_PIECE_LIFE : BLIFE;
    age = life - b.timeLeft;
    grace = 0;
    if (b.owner === myId) grace = Math.max(0, Math.ceil((b.kind === 'frag' ? 0.3 : BGRACE - age) / DT));
    addDanger(b.x, b.y, b.vx, b.vy, b.radius, Math.min(DNG_T, Math.ceil(b.timeLeft / DT)), b.owner, grace);
  }
  for (i = 0; i < s.missiles.length; i++) {
    var m = s.missiles[i];
    if (m.owner === myId) continue;
    addDanger(m.x, m.y, m.vx, m.vy, P_HOMING_R + 10, Math.min(DNG_T, Math.ceil(m.timeLeft / DT)), m.owner, 0);
  }
  refreshRel();
}

function refreshRel() {
  var i, reach = VMAX * HOR * DT + 34, reach2 = VMAX * HOR * DT + 70;
  relN = 0; futN = 0;
  for (i = 0; i < dngN; i++) {
    if (dng[i].minD < reach + dng[i].r) rel[relN++] = dng[i];
    if (dng[i].futD < reach2) fut[futN++] = dng[i];
  }
}

// ------------------------------------------------------------------ hazards (mines, bombs)
function buildHazards(s) {
  var i, n = 0, h, dm;
  for (i = 0; i < s.mines.length; i++) {
    var m = s.mines[i];
    if (m.owner === myId) {
      if (!mineLeft[m.id]) { dm = rectPointDist(m.x, m.y, meX, meY, meA); if (dm > P_MINE_TRIG + P_MINE_MARGIN) mineLeft[m.id] = 1; }
      if (!mineLeft[m.id]) continue;
    }
    var age = P_MINE_LIFE - m.timeLeft;
    if (age < P_MINE_ARM - 0.5) continue;
    h = haz[n++]; h.x = m.x; h.y = m.y; h.r = P_MINE_BLAST + 22; h.w = 1;
  }
  for (i = 0; i < s.bombs.length; i++) {
    var bm = s.bombs[i];
    var sp = Math.sqrt(bm.vx * bm.vx + bm.vy * bm.vy);
    if (sp < 1e-6) continue;
    var np = tracePoly(bm.x, bm.y, bm.vx / sp, bm.vy / sp, sp * bm.fuseLeft, P_FRAG_R);
    h = haz[n++]; h.x = plX[np - 1]; h.y = plY[np - 1]; h.r = 130; h.w = bm.fuseLeft < 0.45 ? 1 : 0.45;
  }
  hazN = n;
}

function rectPointDist(px, py, x, y, a) {
  var dx = px - x, dy = py - y, cs = Math.cos(a), sn = Math.sin(a);
  var lx = dx * cs + dy * sn, ly = -dx * sn + dy * cs;
  var ex = Math.abs(lx) - HL, ey = Math.abs(ly) - HW;
  if (ex < 0) ex = 0; if (ey < 0) ey = 0;
  return Math.sqrt(ex * ex + ey * ey);
}

// ------------------------------------------------------------------ bank shot threat
// Can enemy i hit us with a single ricochet?  Mirror our position across every wall face
// near us and check whether the straight line from the enemy to that image is clear.
function bankViaFaceX(ex, ey, X, y1, y2, w) {
  if ((ex - X) * (meX - X) <= 0) return false;
  var ix = 2 * X - meX, t = (X - ex) / (ix - ex);
  if (t <= 0.02 || t >= 0.98) return false;
  var by = ey + (meY - ey) * t;
  if (by < y1 + 2 || by > y2 - 2) return false;
  return segClearX(ex, ey, X, by, BR, w) && segClearX(X, by, meX, meY, BR, w);
}
function bankViaFaceY(ex, ey, Y, x1, x2, w) {
  if ((ey - Y) * (meY - Y) <= 0) return false;
  var iy = 2 * Y - meY, t = (Y - ey) / (iy - ey);
  if (t <= 0.02 || t >= 0.98) return false;
  var bx = ex + (meX - ex) * t;
  if (bx < x1 + 2 || bx > x2 - 2) return false;
  return segClearX(ex, ey, bx, Y, BR, w) && segClearX(bx, Y, meX, meY, BR, w);
}
function computeBankThreat() {
  var i, k, w, e, n = 0;
  nearWalls.length = 0;
  for (i = 0; i < walls.length; i++) {
    w = walls[i];
    if (w.x2 < meX - 330 || w.x1 > meX + 330 || w.y2 < meY - 330 || w.y1 > meY + 330) continue;
    nearWalls.push(w);
  }
  var myC = cellIdx(meX, meY);
  for (i = 0; i < enemyN; i++) {
    e = enemies[i];
    bankTh[i] = 0;
    if (vis[myC * nCells + cellIdx(e.x, e.y)]) continue;      // direct line of sight already counts
    for (k = 0; k < nearWalls.length; k++) {
      w = nearWalls[k];
      if (Math.abs(w.x2 - w.x1) < 12) {                        // vertical slab
        if (bankViaFaceX(e.x, e.y, w.x1, w.y1, w.y2, w) || bankViaFaceX(e.x, e.y, w.x2, w.y1, w.y2, w)) { bankTh[i] = 1; break; }
      } else if (Math.abs(w.y2 - w.y1) < 12) {                 // horizontal slab
        if (bankViaFaceY(e.x, e.y, w.y1, w.x1, w.x2, w) || bankViaFaceY(e.x, e.y, w.y2, w.x1, w.x2, w)) { bankTh[i] = 1; break; }
      }
    }
  }
}

// ------------------------------------------------------------------ threat
// How dangerous is it to be at (px,py) at tick k?  An enemy that can already aim at us
// (small turn time) and is close (short bullet flight) is lethal.
function threatAt(px, py, k) {
  var sum = 0, seen = 0, ci = cellIdx(px, py), i, e, dx, dy, d2, d, dot, ai, tt, th, pf;
  for (i = 0; i < enemyN; i++) {
    e = enemies[i];
    dx = px - e.hx[k]; dy = py - e.hy[k];
    d2 = dx * dx + dy * dy;
    if (d2 > 160000) continue;
    if (!vis[ci * nCells + cellIdx(e.hx[k], e.hy[k])]) continue;
    seen++;
    d = Math.sqrt(d2) + 1e-6;
    dot = (dx * e.hc[k] + dy * e.hs[k]) / d;
    ai = ((dot + 1) * 128) | 0;
    if (ai < 0) ai = 0; else if (ai > 256) ai = 256;
    tt = ACOS[ai] / TURN + d / BSPEED;
    if (tt < 0.22) th = 1; else { th = 1 - (tt - 0.22) / CFG.EXPOSURE_T; if (th < 0) continue; }
    pf = d < 130 ? 1 : d > 380 ? 0.35 : 1 - 0.65 * (d - 130) / 250;
    if (i === fightIdx) pf *= 0.45;      // we are duelling this one on purpose
    sum += th * pf;
    if (bankTh[i]) sum += 0.55 * (d < 260 ? 1 : 0.6);
  }
  if (seen > 1) sum *= 1 + 0.45 * (seen - 1);      // crossfire
  return sum;
}

// ------------------------------------------------------------------ shot evaluation
var reachR = 30;
var priW = 1;
function evalShot(ang, maxT) {
  var n = tracePoly(meX, meY, Math.cos(ang), Math.sin(ang), MUZZLE + BSPEED * DT * maxT, BR);
  samplePoly(sBuf, MUZZLE, BSPEED * DT, maxT);
  var i, h, k, e, off, wsum = 0, psum = 0, bestW = 0, bestTgt = -1, bestTick = -1;
  var reach = reachR + VMAX * maxT * DT;
  for (i = 0; i < enemyN; i++) {
    e = enemies[i];
    // cheap reject: does the path come anywhere near the enemy?
    var near = false;
    for (k = 1; k < n; k++) {
      var sx = plX[k] - plX[k - 1], sy = plY[k] - plY[k - 1], sl = sx * sx + sy * sy;
      var t = sl > 1e-9 ? ((e.x - plX[k - 1]) * sx + (e.y - plY[k - 1]) * sy) / sl : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      var qx = plX[k - 1] + sx * t - e.x, qy = plY[k - 1] + sy * t - e.y;
      if (qx * qx + qy * qy < reach * reach) { near = true; break; }
    }
    if (!near) continue;
    priW = i === fightIdx ? 1.7 : 1;
    for (h = 0; h < NH; h++) {
      off = h * HS;
      for (k = 1; k <= maxT; k++) {
        var dx = sBuf[k * 2] - e.hx[off + k], dy = sBuf[k * 2 + 1] - e.hy[off + k];
        if (dx > 45 || dx < -45 || dy > 45 || dy < -45) continue;
        var lx = dx * e.hc[off + k] + dy * e.hs[off + k], ly = -dx * e.hs[off + k] + dy * e.hc[off + k];
        var ex = Math.abs(lx) - HL, ey = Math.abs(ly) - HW;
        if (ex < 0) ex = 0; if (ey < 0) ey = 0;
        if (ex * ex + ey * ey <= BR * BR) {
          wsum += HWGT[h]; psum += HWGT[h] * priW;
          if (HWGT[h] * priW > bestW || bestTgt < 0) { bestW = HWGT[h] * priW; bestTgt = i; bestTick = k; }
          break;
        }
      }
    }
  }
  shotTmp.w = wsum; shotTmp.pw = psum; shotTmp.tgt = bestTgt; shotTmp.tick = bestTick;
  return shotTmp;
}
var shotCur = { w: 0, pw: 0, tgt: -1, tick: -1 }, shotTmp = { w: 0, pw: 0, tgt: -1, tick: -1 };

function selfRisk(ang, maxT) {
  tracePoly(meX, meY, Math.cos(ang), Math.sin(ang), MUZZLE + BSPEED * DT * maxT, BR);
  samplePoly(sBuf, MUZZLE, BSPEED * DT, maxT);
  var graceT = Math.ceil(BGRACE / DT) + 2, minD = 1e9, k, dx, dy, d2;
  for (k = graceT; k <= maxT; k++) { dx = sBuf[k * 2] - meX; dy = sBuf[k * 2 + 1] - meY; d2 = dx * dx + dy * dy; if (d2 < minD) minD = d2; }
  return Math.sqrt(minD);
}

// ------------------------------------------------------------------ goal
var fightIdx = -1;
function pickGoal(s) {
  var i, j, best = null, bestScore = -1e9, field, d, val, sc;
  var late = gameTime > TIME_LIMIT * 0.62;
  var myCell = cellIdx(meX, meY);
  // fight mode: nearest enemy that can see us
  fightIdx = -1;
  var fd = 1e9;
  for (i = 0; i < enemyN; i++) {
    var fe0 = enemies[i];
    var dd0 = Math.hypot(fe0.x - meX, fe0.y - meY);
    if (dd0 < 240 && vis[myCell * nCells + cellIdx(fe0.x, fe0.y)]) {
      var sc0 = dd0 + (fe0.shield ? 60 : 0);
      if (sc0 < fd) { fd = sc0; fightIdx = i; }
    }
  }
  for (i = 0; i < s.items.length; i++) {
    var it = s.items[i];
    field = bfsField(cellIdx(it.x, it.y));
    d = navDist(meX, meY, field, it.x, it.y);
    if (d > it.timeLeft * VMAX + 40) continue;
    val = it.type === 'shield' ? 3.2 : (it.type === 'rapid' || it.type === 'triple') ? 1.3 : (it.type === 'laser') ? 1.7 : (it.type === 'homing') ? 1.4 : (it.type === 'frag') ? 1.0 : 0.7;
    if (meWeapon && it.type !== 'shield') val *= 0.45;
    if (meShield && it.type === 'shield') val *= 0.35;
    var stolen = false;
    for (j = 0; j < enemyN; j++) { if (navDist(enemies[j].x, enemies[j].y, field, it.x, it.y) < d * 0.7) { stolen = true; break; } }
    if (stolen) val *= 0.4;
    sc = val * 1000 / (d + 120);
    if (sc > bestScore) { bestScore = sc; best = { x: it.x, y: it.y, field: field, kind: 'item', stop: 0, direct: 0 }; }
  }
  if (fightIdx >= 0) {
    var fe = enemies[fightIdx];
    var ux = meX - fe.x, uy = meY - fe.y, ud = Math.sqrt(ux * ux + uy * uy) || 1;
    var kx = fe.x + ux / ud * CFG.KITE_DIST, ky = fe.y + uy / ud * CFG.KITE_DIST;
    if (kx < 30) kx = 30; else if (kx > mapW - 30) kx = mapW - 30;
    if (ky < 30) ky = 30; else if (ky > mapH - 30) ky = mapH - 30;
    var fsc = 12;
    if (best && bestScore > fsc) return best;
    return { x: kx, y: ky, field: null, kind: 'fight', stop: 0, direct: 1, target: fightIdx };
  }
  if (enemyN <= 2 || late || meShield) {
    var bd = 1e9, bi = -1;
    for (i = 0; i < enemyN; i++) {
      var ef = bfsField(cellIdx(enemies[i].x, enemies[i].y));
      var ed = navDist(meX, meY, ef, enemies[i].x, enemies[i].y) + (enemies[i].shield ? 120 : 0);
      if (ed < bd) { bd = ed; bi = i; }
    }
    if (bi >= 0) {
      var te = enemies[bi];
      sc = 1000 * (enemyN === 1 ? 1.4 : 1.0) / (bd + 200);
      if (sc > bestScore) { bestScore = sc; best = { x: te.x, y: te.y, field: bfsField(cellIdx(te.x, te.y)), kind: 'hunt', stop: CFG.HUNT_DIST, direct: 0 }; }
    }
  }
  if (openCaution && gameTime < 3 && enemyN >= 4 && enemyN > nCells * 0.15) {
    var own0 = bfsField(myCell), bc0 = myCell, bv0 = 1e9;
    for (i = 0; i < nCells; i++) {
      if (own0[i] < 0 || own0[i] > 3) continue;
      var seen0 = 0, near0 = 0;
      for (j = 0; j < enemyN; j++) {
        var ej = enemies[j];
        if (vis[i * nCells + cellIdx(ej.x, ej.y)]) seen0++;
        var dj = Math.hypot(ej.x - cellCx(i), ej.y - cellCy(i));
        if (dj < near0 || near0 === 0) near0 = dj;
      }
      var v0 = seen0 * 120 - Math.min(near0, 400) + own0[i] * 15;
      if (v0 < bv0) { bv0 = v0; bc0 = i; }
    }
    return { x: cellCx(bc0), y: cellCy(bc0), field: bfsField(bc0), kind: 'open', stop: 0, direct: 0 };
  }
  if (!best) {
    var bestCell = myCell, bestV = -1e9, own = bfsField(myCell);
    for (i = 0; i < nCells; i++) {
      var minE = 1e9, f3, v;
      for (j = 0; j < enemyN; j++) { f3 = bfsField(cellIdx(enemies[j].x, enemies[j].y)); v = f3[i] < 0 ? 30 : f3[i]; if (v < minE) minE = v; }
      var vv = minE * 60 - Math.abs(own[i] - 2) * 30;
      if (vv > bestV) { bestV = vv; bestCell = i; }
    }
    best = { x: cellCx(bestCell), y: cellCy(bestCell), field: bfsField(bestCell), kind: 'hide', stop: 0, direct: 0 };
  }
  return best;
}

// ------------------------------------------------------------------ lethal threat
// Would a bullet fired by enemy e (after swinging its gun onto us) hit the planned trajectory?
function enemyCanHit(e) {
  var j, k, ang, n, seg, acc, segLen, t, t0, turn, s2, u, px, py, dx, dy, lx, ly, ex, ey, c, sn;
  for (j = 0; j < 5; j++) {
    k = 4 + j * 8;                       // aim at where we will be in 4, 12, 20, 28, 36 ticks
    if (k > HOR) break;
    dx = trajX[k] - e.x; dy = trajY[k] - e.y;
    if (dx * dx + dy * dy > 300 * 300) continue;
    ang = Math.atan2(dy, dx);
    turn = Math.abs(angTo(e.a, ang)) / TURN; t0 = Math.ceil(turn / DT);
    if (t0 >= HOR) continue;
    n = tracePoly(e.x, e.y, Math.cos(ang), Math.sin(ang), MUZZLE + BSPEED * DT * HOR, BR);
    seg = 1; acc = 0;
    segLen = Math.sqrt((plX[1] - plX[0]) * (plX[1] - plX[0]) + (plY[1] - plY[0]) * (plY[1] - plY[0]));
    for (t = t0 + 1; t <= HOR; t++) {
      s2 = MUZZLE + BSPEED * DT * (t - t0);
      while (seg < n - 1 && acc + segLen < s2) {
        acc += segLen; seg++;
        segLen = Math.sqrt((plX[seg] - plX[seg - 1]) * (plX[seg] - plX[seg - 1]) + (plY[seg] - plY[seg - 1]) * (plY[seg] - plY[seg - 1]));
      }
      u = segLen > 1e-9 ? (s2 - acc) / segLen : 0;
      if (u > 1) u = 1;
      px = plX[seg - 1] + (plX[seg] - plX[seg - 1]) * u;
      py = plY[seg - 1] + (plY[seg] - plY[seg - 1]) * u;
      dx = px - trajX[t]; dy = py - trajY[t];
      if (dx > 40 || dx < -40 || dy > 40 || dy < -40) continue;
      c = trajC[t]; sn = trajS[t];
      lx = dx * c + dy * sn; ly = -dx * sn + dy * c;
      ex = Math.abs(lx) - HL; ey = Math.abs(ly) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      if (ex * ex + ey * ey <= BR * BR) return t;
    }
  }
  return 0;
}

// ------------------------------------------------------------------ planner
var CAND_TURN = [-1, -0.5, 0, 0.5, 1];
var CAND_MOVE = [1, 0.5, 0, -0.5, -1];
var EM_TURN = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1];
var EM_MOVE = [1, 0.75, 0.5, 0.25, 0, -0.25, -0.5, -0.75, -1];
var pose = { x: 0, y: 0, a: 0 };
var planScores = [], planPool = [];
for (var pi = 0; pi < 80; pi++) planPool.push({ t1: 0, m1: 0, sc: 0 });
var EXP_K = [6, 12, 18, 24, 30, 36, 42];

function scorePlan(goal, aim) {
  var k, j, i, d, buf, dx, dy, lx, ly, ex, ey, d2, c, sn;
  var hits = 0, hitTick = -1, minClear = 1e9;
  for (k = 1; k <= HOR; k++) {
    var x = trajX[k], y = trajY[k];
    c = trajC[k]; sn = trajS[k];
    for (j = 0; j < relN; j++) {
      d = rel[j]; buf = d.buf;
      dx = buf[k * 2] - x; dy = buf[k * 2 + 1] - y;
      if (dx > 60 || dx < -60 || dy > 60 || dy < -60) continue;
      if (d.grace >= k && d.owner === myId) continue;
      lx = dx * c + dy * sn; ly = -dx * sn + dy * c;
      ex = Math.abs(lx) - HL; ey = Math.abs(ly) - HW;
      if (ex < 0) ex = 0; if (ey < 0) ey = 0;
      d2 = ex * ex + ey * ey;
      if (d2 <= d.r * d.r) { hits++; if (hitTick < 0 || k < hitTick) hitTick = k; }
      else { var cl = Math.sqrt(d2) - d.r; if (cl < minClear) minClear = cl; }
    }
  }
  var sc = 0;
  if (hits > 0) {
    if (meShield && hits === 1) sc -= CFG.W_SHIELD;
    else sc -= CFG.W_DEATH * (1 + (HOR - hitTick) / HOR * 0.5);
  }
  if (minClear < CFG.NEAR_D) sc -= CFG.W_NEAR * (CFG.NEAR_D - minClear);
  // long range look ahead: bullets that will sweep through where this plan ends
  var fxp = trajX[HOR], fyp = trajY[HOR], futPen = 0;
  var arc0 = BSPEED * DT * HOR, arcMax = BSPEED * DT * DNG_T;
  for (j = 0; j < futN; j++) {
    d = fut[j];
    var pl = d.pl, pn = d.pn, bestD2 = 1e9, bestArc = 0;
    for (k = 1; k < pn; k++) {
      var a0 = pl[(k - 1) * 3 + 2], a1 = pl[k * 3 + 2];
      if (a1 <= arc0) continue;
      var sx2 = pl[k * 3] - pl[(k - 1) * 3], sy2 = pl[k * 3 + 1] - pl[(k - 1) * 3 + 1];
      var sl2 = sx2 * sx2 + sy2 * sy2;
      if (sl2 < 1e-9) continue;
      var tt = ((fxp - pl[(k - 1) * 3]) * sx2 + (fyp - pl[(k - 1) * 3 + 1]) * sy2) / sl2;
      if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
      var qx2 = pl[(k - 1) * 3] + sx2 * tt - fxp, qy2 = pl[(k - 1) * 3 + 1] + sy2 * tt - fyp;
      var qd2 = qx2 * qx2 + qy2 * qy2;
      if (qd2 < bestD2) { bestD2 = qd2; bestArc = a0 + (a1 - a0) * tt; }
    }
    if (bestD2 < 2500) {
      var fd = Math.sqrt(bestD2) - 22 - d.r;
      if (fd < 0) fd = 0;
      var ftw = 1 - (bestArc - arc0) / (arcMax - arc0);
      futPen += (1 - fd / 28) * (0.35 + 0.65 * ftw);
    }
  }
  sc -= CFG.W_FUT * futPen;
  var expo = 0;
  for (i = 0; i < EXP_K.length; i++) expo += threatAt(trajX[EXP_K[i]], trajY[EXP_K[i]], EXP_K[i]);
  expo /= EXP_K.length;
  sc -= CFG.W_EXPO * (openCaution ? 3.4 : 1) * expo * (meShield ? 0.6 : 1) * (aim.w >= CFG.FIRE_W ? 0.6 : 1);
  var fx = trajX[HOR], fy = trajY[HOR];
  var gd;
  if (goal.direct) { var gx = fx - goal.x, gy = fy - goal.y; gd = Math.sqrt(gx * gx + gy * gy); }
  else gd = navDist(fx, fy, goal.field, goal.x, goal.y);
  if (goal.stop) { gd -= goal.stop; if (gd < 0) gd = 0; }
  sc -= CFG.W_GOAL * (openCaution ? 0.55 : 1) * gd;
  if (aim.ang !== null) {
    var mis = Math.abs(angTo(trajA[HOR], aim.ang)) / Math.PI;
    sc -= (aim.w >= CFG.FIRE_W ? CFG.W_AIM : CFG.W_AIM_IDLE) * mis * aim.pri;
  }
  for (i = 0; i < hazN; i++) {
    var hz = haz[i];
    var hx = fx - hz.x, hy = fy - hz.y, hr = hz.r + 26;
    if (hx * hx + hy * hy < hr * hr) sc -= CFG.W_HAZ * hz.w * (1 - Math.sqrt(hx * hx + hy * hy) / hr);
  }
  for (i = 0; i < enemyN; i++) {
    var e = enemies[i];
    dx = fx - e.x; dy = fy - e.y;
    if (dx * dx + dy * dy < 2116) sc -= CFG.W_RAM;
  }
  var mvx = fx - trajX[0], mvy = fy - trajY[0];
  if (mvx * mvx + mvy * mvy < 36) sc -= CFG.W_STUCK;
  return sc;
}

var sCd = 0, sSd = 0;
function simulate(turn1, move1, t1, turn2, move2) {
  var p = pose, k, c, s, nc, ns, da, stepLen;
  p.x = meX; p.y = meY; p.a = meA;
  c = Math.cos(p.a); s = Math.sin(p.a);
  trajX[0] = p.x; trajY[0] = p.y; trajA[0] = p.a; trajC[0] = c; trajS[0] = s;
  for (k = 1; k <= HOR; k++) {
    if (k === t1 + 1) { da = turn2 * TURN * DT; stepLen = (move2 >= 0 ? VMAX : VREV) * move2 * DT; sCd = Math.cos(da); sSd = Math.sin(da); }
    else if (k === 1) { da = turn1 * TURN * DT; stepLen = (move1 >= 0 ? VMAX : VREV) * move1 * DT; sCd = Math.cos(da); sSd = Math.sin(da); }
    nc = c * sCd - s * sSd; ns = s * sCd + c * sSd; c = nc; s = ns;
    p.a += da;
    p.x += c * stepLen; p.y += s * stepLen;
    pushOutWalls(p);
    trajX[k] = p.x; trajY[k] = p.y; trajA[k] = p.a; trajC[k] = c; trajS[k] = s;
  }
}

function plan(goal, aim) {
  var i, j, q, sc, m, lvl = lastDur > 11 ? 0 : lastDur > 7 ? 1 : 2;
  var nT = lvl === 0 ? 3 : 5, nM = lvl === 0 ? 3 : 5, np = 0, e;
  planScores.length = 0;
  for (i = 0; i < nT; i++) for (j = 0; j < nM; j++) {
    var ti = lvl === 0 ? i * 2 : i, mj = lvl === 0 ? j * 2 : j;
    simulate(CAND_TURN[ti], CAND_MOVE[mj], HOR, CAND_TURN[ti], CAND_MOVE[mj]);
    sc = scorePlan(goal, aim);
    e = planPool[np++]; e.t1 = CAND_TURN[ti]; e.m1 = CAND_MOVE[mj]; e.sc = sc;
    planScores.push(e);
  }
  // aim seeking candidates: rotate exactly as far as needed to line up the shot
  if (aim.ang !== null) {
    var diff = angTo(meA, aim.ang);
    var tFull = diff / (TURN * HOR * DT), tFast = diff / (TURN * 12 * DT);
    if (tFull > 1) tFull = 1; else if (tFull < -1) tFull = -1;
    if (tFast > 1) tFast = 1; else if (tFast < -1) tFast = -1;
    for (j = 0; j < nM; j++) {
      m = CAND_MOVE[lvl === 0 ? j * 2 : j];
      simulate(tFull, m, HOR, tFull, m);
      e = planPool[np++]; e.t1 = tFull; e.m1 = m; e.sc = scorePlan(goal, aim); planScores.push(e);
      simulate(tFast, m, 12, 0, m);
      e = planPool[np++]; e.t1 = tFast; e.m1 = m; e.sc = scorePlan(goal, aim); planScores.push(e);
    }
  }
  if (lvl > 0 && enemyN > 0 && !meShield) {
    var q3, e3, hit3, pen3, i3, cd3;
    for (q3 = 0; q3 < planScores.length; q3++) {
      cd3 = planScores[q3];
      simulate(cd3.t1, cd3.m1, HOR, cd3.t1, cd3.m1);
      pen3 = 0;
      for (i3 = 0; i3 < enemyN; i3++) {
        e3 = enemies[i3];
        if ((e3.x - meX) * (e3.x - meX) + (e3.y - meY) * (e3.y - meY) > 300 * 300) continue;
        hit3 = enemyCanHit(e3);
        if (hit3) pen3 += CFG.W_LETHAL * (1 + (HOR - hit3) / HOR);
      }
      cd3.sc -= pen3;
    }
  }
  planScores.sort(function (a, b) { return b.sc - a.sc; });
  var best = { turn: planScores[0].t1, move: planScores[0].m1, sc: planScores[0].sc };
  // emergency: if even the best plan is fatal, search a much finer action grid with a quick reaction
  if (best.sc < -1e5) {
    var be = { turn: best.turn, move: best.move, sc: best.sc }, ie, je, se2, te;
    for (ie = 0; ie < EM_TURN.length; ie++) for (je = 0; je < EM_MOVE.length; je++) {
      simulate(EM_TURN[ie], EM_MOVE[je], HOR, EM_TURN[ie], EM_MOVE[je]);
      se2 = scorePlan(goal, aim);
      if (se2 > be.sc) be = { turn: EM_TURN[ie], move: EM_MOVE[je], sc: se2 };
    }
    for (var tq = 4; tq <= 12; tq += 4) {
      for (ie = 0; ie < EM_TURN.length; ie++) for (je = 0; je < EM_MOVE.length; je++) {
        simulate(EM_TURN[ie], EM_MOVE[je], tq, 0, 0);
        se2 = scorePlan(goal, aim);
        if (se2 > be.sc) be = { turn: EM_TURN[ie], move: EM_MOVE[je], sc: se2 };
      }
    }
    best = be;
  }
  var T1 = 15, top = Math.min(lvl === 0 ? 0 : lvl === 1 ? 1 : 3, planScores.length);
  for (q = 0; q < top; q++) {
    if (nowFn() - tStart > 9) break;
    var base = planScores[q];
    for (i = 0; i < CAND_TURN.length; i++) for (j = 0; j < CAND_MOVE.length; j++) {
      simulate(base.t1, base.m1, T1, CAND_TURN[i], CAND_MOVE[j]);
      sc = scorePlan(goal, aim);
      if (lvl > 0 && enemyN > 0 && !meShield) {
        for (var i4 = 0; i4 < enemyN; i4++) {
          var e4 = enemies[i4];
          if ((e4.x - meX) * (e4.x - meX) + (e4.y - meY) * (e4.y - meY) > 300 * 300) continue;
          var h4 = enemyCanHit(e4);
          if (h4) sc -= CFG.W_LETHAL * (1 + (HOR - h4) / HOR);
        }
      }
      if (sc > best.sc) { best = { turn: base.t1, move: base.m1, sc: sc }; }
    }
  }
  return best;
}

// ------------------------------------------------------------------ props
function segHitTank(x1, y1, x2, y2, tx, ty, ta, pad) {
  var cs = Math.cos(ta), sn = Math.sin(ta);
  var ax = (x1 - tx) * cs + (y1 - ty) * sn, ay = -(x1 - tx) * sn + (y1 - ty) * cs;
  var bx = (x2 - tx) * cs + (y2 - ty) * sn, by = -(x2 - tx) * sn + (y2 - ty) * cs;
  if (rayRect(ax, ay, bx - ax, by - ay, -HL - pad, -HW - pad, HL + pad, HW + pad)) return gT <= 1 && gT >= -1e-9;
  return Math.abs(ax) <= HL + pad && Math.abs(ay) <= HW + pad && ax === bx && ay === by;
}

function laserHits(ang) {
  var x = meX, y = meY, dx = Math.cos(ang), dy = Math.sin(ang), n = 0, i, k;
  var hitIds = [];
  for (var seg = 0; seg <= P_LASER_BOUNCE; seg++) {
    var bestT = Infinity, bnx = 0, bny = 0;
    for (i = 0; i < walls.length; i++) {
      var w = walls[i];
      if (rayRect(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2)) { if (gT >= 0 && gT < bestT) { bestT = gT; bnx = gNx; bny = gNy; } }
    }
    if (bestT === Infinity) break;
    var ex = x + dx * bestT, ey = y + dy * bestT;
    for (i = 0; i < enemyN; i++) {
      var e = enemies[i];
      if (hitIds.indexOf(e.id) >= 0) continue;
      if (segHitTank(x, y, ex, ey, e.x, e.y, e.a, 1.5)) { hitIds.push(e.id); n++; }
    }
    if (bnx !== 0) dx = -dx; else dy = -dy;
    x = ex + bnx * 1e-3; y = ey + bny * 1e-3;
  }
  return n;
}

function fragGood(ang) {
  var n = tracePoly(meX, meY, Math.cos(ang), Math.sin(ang), MUZZLE + P_FRAG_SPEED * P_FRAG_FUSE, P_FRAG_R);
  var ex = plX[n - 1], ey = plY[n - 1];
  // never blow ourselves up: the pieces fly for 1.2 s
  if (Math.hypot(ex - meX, ey - meY) < 170 && segClear(ex, ey, meX, meY, 0)) return false;
  for (var iq = 0; iq < enemyN; iq++) { var eq = enemies[iq]; if (Math.hypot(eq.x - meX, eq.y - meY) < 125) return false; }
  for (var i = 0; i < enemyN; i++) {
    var e = enemies[i];
    if (Math.hypot(e.x - ex, e.y - ey) < 70 && segClear(ex, ey, e.x, e.y, 0)) return true;
    for (var k = 1; k < n; k++) {
      if (segHitTank(plX[k - 1], plY[k - 1], plX[k], plY[k], e.x, e.y, e.a, P_FRAG_R)) {
        var bx = plX[k - 1], by = plY[k - 1];
        if (Math.hypot(bx - meX, by - meY) > 170 || !segClear(bx, by, meX, meY, 0)) return true;
      }
    }
  }
  return false;
}

function steerMissile(s) {
  var best = null, bd = 1e9, i, m = null;
  for (i = 0; i < s.missiles.length; i++) if (s.missiles[i].owner === myId) { m = s.missiles[i]; break; }
  if (!m) return 0;
  for (i = 0; i < enemyN; i++) { var e = enemies[i], d = Math.hypot(e.x - m.x, e.y - m.y); if (d < bd) { bd = d; best = e; } }
  if (!best) return 0;
  var field = bfsField(cellIdx(best.x, best.y));
  var ci = cellIdx(m.x, m.y), d2 = field[ci], tx = best.x, ty = best.y;
  if (d2 > 0) {
    var nb = adj[ci], bv = 1e9;
    for (i = 0; i < nb.length; i++) if (field[nb[i]] === d2 - 1) {
      var v = Math.hypot(cellCx(nb[i]) - m.x, cellCy(nb[i]) - m.y);
      if (v < bv) { bv = v; tx = cellCx(nb[i]); ty = cellCy(nb[i]); }
    }
  }
  var diff = angTo(m.angle, Math.atan2(ty - m.y, tx - m.x));
  return diff > 0.25 ? 1 : diff < -0.25 ? -1 : diff / 0.25;
}

// ------------------------------------------------------------------ decide
function decide(s) {
  tStart = nowFn();
  if (!s.me.alive) return IDLE;
  var me = s.me;
  myId = me.id; meX = me.x; meY = me.y; meA = me.angle; meShield = me.shield; meAmmo = me.ammo; meCd = me.fireCooldown;
  meWeapon = me.weapon; gameTime = s.time; gameTick = s.tick;
  updateTrack(s);
  buildHyps();
  buildDanger(s);
  buildHazards(s);
  computeBankThreat();
  openCaution = (enemyN >= 3 && gameTime < 5) ? 1 : 0;

  var wtype = meWeapon ? meWeapon.type : null;
  var useProp = false, fire = false, steer = 0;
  var goal = pickGoal(s);

  // ---- aim
  var aim = { ang: null, w: 0, pri: 1, tgt: -1 };
  var cur = evalShot(meA, SHOT_T);
  shotCur.w = cur.w; shotCur.pw = cur.pw; shotCur.tgt = cur.tgt; shotCur.tick = cur.tick;
  aim.ang = meA; aim.w = shotCur.w; aim.tgt = shotCur.tgt;
  if (shotCur.w < 0.999) {
    // staggered scan: 16 angles per tick over 64 slots
    var NS = 64, PER = 16, base = (gameTick % 4) * PER, i;
    if (nowFn() - tStart > 7) PER = 0;
    for (i = 0; i < PER; i++) {
      var a = -Math.PI + ((base + i) + 0.5) * TAU / NS;
      var r = evalShot(a, SHOT_T);
      if (r.pw > scanBest.pw || gameTick - scanBest.tick > 6) { scanBest.pw = r.pw; scanBest.w = r.w; scanBest.ang = a; scanBest.tick = gameTick; }
      if (nowFn() - tStart > 8) break;
    }
    if (gameTick - scanBest.tick <= 6 && scanBest.w > shotCur.w) {
      // refine around the best scanned angle
      var bw = scanBest.w, ba = scanBest.ang, bp = scanBest.pw;
      for (var st = -2; st <= 2; st++) {
        if (st === 0) continue;
        var r2 = evalShot(ba + st * 0.03, SHOT_T);
        if (r2.pw > bp) { bw = r2.w; bp = r2.pw; ba = ba + st * 0.03; }
      }
      aim.ang = ba; aim.w = bw;
    }
  }
  if (aim.w < CFG.FIRE_W) {
    var bi = fightIdx;
    if (bi < 0) {
      var bd = 1e9;
      for (var i2 = 0; i2 < enemyN; i2++) { var e2 = enemies[i2], dd = Math.hypot(e2.x - meX, e2.y - meY); if (dd < bd) { bd = dd; bi = i2; } }
    }
    if (bi >= 0) { aim.ang = Math.atan2(enemies[bi].y - meY, enemies[bi].x - meX); aim.pri = fightIdx >= 0 ? 1 : 0.6; }
  }

  // ---- fire
  // how threatening is the closest enemy with line of sight?
  var duel = 0, nearE = 1e9, i4, e4, d4;
  for (i4 = 0; i4 < enemyN; i4++) {
    e4 = enemies[i4]; d4 = Math.hypot(e4.x - meX, e4.y - meY);
    if (d4 < nearE) nearE = d4;
    if (d4 < 240 && (vis[cellIdx(meX, meY) * nCells + cellIdx(e4.x, e4.y)] || bankTh[i4])) duel = 1;
  }
  var thr = CFG.FIRE_W;
  if (duel) thr = CFG.FIRE_W_DUEL;
  if (meAmmo >= 6) thr *= 0.85;
  if (meAmmo <= 2) thr = Math.max(thr, 0.4);
  if (lastFireTick >= 0 && gameTick - lastFireTick <= 20 && duel) thr = Math.min(thr, 0.14);
  if (wtype === 'rapid' || wtype === 'triple') thr = Math.min(thr, 0.12);
  if (openCaution && wtype !== 'rapid' && wtype !== 'triple') thr = Math.max(thr, gameTime < 1.5 ? 0.7 : 0.55);
  // long shots must be good shots: the flight time tells how much the target can change course
  if (shotCur.tick > 0) {
    var ft = shotCur.tick * DT;
    if (ft > 0.75) thr = Math.max(thr, 0.55);
    else if (ft > 0.5) thr = Math.max(thr, 0.4);
    else if (ft < 0.3) thr = Math.min(thr, 0.2);
  }
  if ((meAmmo >= 1 || wtype === 'rapid') && meCd <= 0.02 && shotCur.w >= thr) {
    if (selfRisk(meA, 190) > 34 || (meShield && selfRisk(meA, 60) > 26)) { fire = true; lastFireTick = gameTick; }
  }
  // ---- props
  if (wtype === 'laser') {
    if (laserHits(meA) > 0) useProp = true;
    else {
      if (gameTick % 4 === 0) {
        var bestN = 0, bestA = 0;
        for (var li = 0; li < 48; li++) {
          var la = -Math.PI + (li + 0.5) * TAU / 48;
          var ln = laserHits(la);
          if (ln > bestN) { bestN = ln; bestA = la; }
        }
        laserAim = bestN > 0 ? bestA : null;
      }
      if (laserAim !== null && aim.w < CFG.FIRE_W) { aim.ang = laserAim; aim.pri = 1.3; }
    }
  } else if (wtype === 'homing') {
    var haveM = false;
    for (var mi = 0; mi < s.missiles.length; mi++) if (s.missiles[mi].owner === myId) haveM = true;
    if (!haveM && enemyN > 0) {
      var md = 1e9;
      for (var i3 = 0; i3 < enemyN; i3++) { var e3 = enemies[i3], d3 = Math.hypot(e3.x - meX, e3.y - meY); if (d3 < md) md = d3; }
      if (md < 430) useProp = true;
    }
  } else if (wtype === 'frag') {
    if (fragGood(meA)) useProp = true;
    else {
      if (gameTick % 4 === 0) {
        fragAim = null;
        for (var fi = 0; fi < 48; fi++) {
          var fa = -Math.PI + (fi + 0.5) * TAU / 48;
          if (fragGood(fa)) { fragAim = fa; break; }
        }
      }
      if (fragAim !== null && aim.w < CFG.FIRE_W) { aim.ang = fragAim; aim.pri = 1.25; }
    }
  } else if (wtype === 'mine') {
    var near = 1e9;
    for (var i5 = 0; i5 < enemyN; i5++) { var e5 = enemies[i5], d5 = Math.hypot(e5.x - meX, e5.y - meY); if (d5 < near) near = d5; }
    var closing = 0;
    for (var i6 = 0; i6 < enemyN; i6++) {
      var e6 = enemies[i6], dx6 = meX - e6.x, dy6 = meY - e6.y, dd6 = Math.sqrt(dx6 * dx6 + dy6 * dy6) || 1;
      var cs6 = (dx6 * Math.cos(e6.a) + dy6 * Math.sin(e6.a)) * e6.sp / dd6;
      if (dd6 < 320 && cs6 > closing) closing = cs6;
    }
    if (lastMove >= 0 && ((near < 250 && closing > 15) || near < 130 || (enemyN === 1 && near < 340))) useProp = true;
  }
  if (useProp) fire = false;
  if (fire) {
    addDanger(meX, meY, Math.cos(meA) * BSPEED, Math.sin(meA) * BSPEED, BR, HOR, myId, Math.ceil(BGRACE / DT));
    refreshRel();
  }

  var goal2 = goal;
  var mv = plan(goal, aim);
  if (s.phase === 'countdown') return IDLE;   // warm up the JIT, the engine ignores this frame anyway
  steer = steerMissile(s);
  lastMove = mv.move;
  lastDur = nowFn() - tStart;
  return { move: mv.move, turn: mv.turn, fire: fire, useProp: useProp, steer: steer };
}

return { init: init, decide: decide };
})();

function init(info) { return BOT.init(info); }
function decide(s) { return BOT.decide(s); }
