// rivalA - Tank Arena bot
var RU = null, MP = null, MYID = -1, CS = 110, COLS = 12, ROWS = 8, WALLS = [], WGRID = [];
var DT = 1 / 60, PI = Math.PI;
var HL = 21, HW = 12;
var enPrev = {}, enVel = {};
var myMinesLeft = {};
var stuckCnt = 0, unstickT = 0, unstickTurn = 1, lastX = 0, lastY = 0;
var aimCache = null, aimTick = -999, laserCache = null, laserTick = -999;
var lastOut = { move: 0, turn: 0, fire: false, useProp: false };
var gTick = 0;

function init(info) {
  RU = info.rules; MP = info.map; MYID = info.you.id;
  CS = MP.cell; COLS = MP.cols; ROWS = MP.rows; WALLS = MP.walls;
  if (RU && RU.tank) { HL = RU.tank.length / 2; HW = RU.tank.width / 2; }
  WGRID = [];
  var E = 30;
  for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) {
    var x1 = c * CS - E, y1 = r * CS - E, x2 = (c + 1) * CS + E, y2 = (r + 1) * CS + E;
    var L = [];
    for (var i = 0; i < WALLS.length; i++) {
      var w = WALLS[i];
      if (w.x2 > x1 && w.x1 < x2 && w.y2 > y1 && w.y1 < y2) L.push(w);
    }
    WGRID.push(L);
  }
  enPrev = {}; enVel = {}; myMinesLeft = {};
}
function ensureInit(state) {
  if (RU) return;
  RU = { tank: { length: 42, width: 24, maxSpeed: 130, maxReverseSpeed: 90, maxTurnRate: 3.4 }, ammo: { max: 5, fireCooldown: 0.25 }, bullet: { speed: 290, radius: 3.5, life: 5, ownerImmunity: 0.25 }, props: { frag: { pieceLife: 1.2, pieceGrace: 0.3 } } };
}
function wrap(a) { while (a > PI) a -= 2 * PI; while (a <= -PI) a += 2 * PI; return a; }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function cellOf(x, y) {
  var c = Math.floor(x / CS), r = Math.floor(y / CS);
  if (c < 0) c = 0; if (c >= COLS) c = COLS - 1; if (r < 0) r = 0; if (r >= ROWS) r = ROWS - 1;
  return r * COLS + c;
}
function wallsAt(x, y) { return WGRID[cellOf(x, y)]; }
function inWall(x, y, m) {
  var L = wallsAt(x, y);
  for (var i = 0; i < L.length; i++) {
    var w = L[i];
    if (x > w.x1 - m && x < w.x2 + m && y > w.y1 - m && y < w.y2 + m) return true;
  }
  return false;
}
// advance projectile b {x,y,vx,vy} by dt with reflection; returns number of bounces
function bstep(b, dt, r) {
  var nx = b.x + b.vx * dt, ny = b.y + b.vy * dt, nb = 0;
  for (var it = 0; it < 3; it++) {
    var L = wallsAt(nx, ny), hit = false;
    for (var i = 0; i < L.length; i++) {
      var w = L[i];
      var ax1 = w.x1 - r, ax2 = w.x2 + r, ay1 = w.y1 - r, ay2 = w.y2 + r;
      if (nx > ax1 && nx < ax2 && ny > ay1 && ny < ay2) {
        var inX = b.x > ax1 && b.x < ax2, inY = b.y > ay1 && b.y < ay2;
        var flipX;
        if (!inX && inY) flipX = true;
        else if (inX && !inY) flipX = false;
        else {
          var px = b.vx > 0 ? nx - ax1 : ax2 - nx, py = b.vy > 0 ? ny - ay1 : ay2 - ny;
          flipX = px < py;
        }
        if (flipX) { if (b.vx > 0) nx = 2 * ax1 - nx; else nx = 2 * ax2 - nx; b.vx = -b.vx; }
        else { if (b.vy > 0) ny = 2 * ay1 - ny; else ny = 2 * ay2 - ny; b.vy = -b.vy; }
        hit = true; nb++; break;
      }
    }
    if (!hit) break;
  }
  b.x = nx; b.y = ny;
  return nb;
}
function rectHit(px, py, tx, ty, ang, m) {
  var dx = px - tx, dy = py - ty, c = Math.cos(ang), s = Math.sin(ang);
  var lx = dx * c + dy * s, ly = -dx * s + dy * c;
  return Math.abs(lx) <= HL + m && Math.abs(ly) <= HW + m;
}
function los(x1, y1, x2, y2, rad) {
  var dx = x2 - x1, dy = y2 - y1, d = Math.sqrt(dx * dx + dy * dy);
  var n = Math.ceil(d / 5);
  for (var i = 1; i < n; i++) {
    var t = i / n;
    if (inWall(x1 + dx * t, y1 + dy * t, rad)) return false;
  }
  return true;
}
// ---------- graph ----------
function neighbors(ci) {
  var r = (ci / COLS) | 0, c = ci % COLS, cl = MP.cells[r][c], out = [];
  if (!cl.n && r > 0) out.push(ci - COLS);
  if (!cl.s && r < ROWS - 1) out.push(ci + COLS);
  if (!cl.w && c > 0) out.push(ci - 1);
  if (!cl.e && c < COLS - 1) out.push(ci + 1);
  return out;
}
var NB = null;
var DALL = null;
function buildNB() { NB = []; for (var i = 0; i < COLS * ROWS; i++) NB.push(neighbors(i)); DALL = []; for (var i = 0; i < COLS * ROWS; i++) DALL.push(dijkstra(i, null)); }
function dijkstra(src, pen) {
  var N = COLS * ROWS, d = new Float64Array(N), done = new Uint8Array(N);
  for (var i = 0; i < N; i++) d[i] = 1e9;
  d[src] = 0;
  for (var k = 0; k < N; k++) {
    var u = -1, best = 1e9;
    for (var i = 0; i < N; i++) if (!done[i] && d[i] < best) { best = d[i]; u = i; }
    if (u < 0) break;
    done[u] = 1;
    var L = NB[u];
    for (var j = 0; j < L.length; j++) {
      var v = L[j], nd = d[u] + 1 + (pen ? pen[v] : 0);
      if (nd < d[v]) d[v] = nd;
    }
  }
  return d;
}
function cc(ci) { return [(ci % COLS + 0.5) * CS, (((ci / COLS) | 0) + 0.5) * CS]; }

// ---------- threats ----------
var H = 48;
var FRAME0 = 0;
function near(P, from, to, me) {
  for (var k = from; k < to; k++) {
    var reach = 40 + k * 2.3;
    var dx = P[2 * k] - me.x, dy = P[2 * k + 1] - me.y;
    if (dx * dx + dy * dy < reach * reach) return true;
  }
  return false;
}
function buildThreats(st, me) {
  var T = [];
  var maxR = 290 * H / 60 + 80;
  var bl = st.bullets || [];
  var blife = RU.bullet.life || 5, bimm = RU.bullet.ownerImmunity || 0.25;
  var plife = (RU.props && RU.props.frag && RU.props.frag.pieceLife) || 1.2, pgr = (RU.props && RU.props.frag && RU.props.frag.pieceGrace) || 0.3;
  for (var i = 0; i < bl.length; i++) {
    var b = bl[i];
    var dx = b.x - me.x, dy = b.y - me.y;
    if (dx * dx + dy * dy > maxR * maxR) continue;
    var from = 0;
    if (b.owner === MYID) {
      var g = b.kind === "frag" ? pgr - (plife - b.timeLeft) : bimm - (blife - b.timeLeft);
      if (g > 0) from = Math.ceil(g * 60);
    }
    var n = Math.min(H, Math.floor(b.timeLeft * 60));
    if (n <= from) continue;
    var P = new Float32Array(H * 2), o = { x: b.x, y: b.y, vx: b.vx, vy: b.vy };
    var r = b.radius || 3.5;
    for (var k = 0; k < H; k++) {
      if (k < n) { bstep(o, DT, r); P[2 * k] = o.x; P[2 * k + 1] = o.y; }
      else { P[2 * k] = -9999; P[2 * k + 1] = -9999; }
    }
    if (near(P, from, n, me)) T.push({ P: P, from: from, to: n, r: r });
  }
  var ms = st.missiles || [];
  for (var i = 0; i < ms.length; i++) {
    var m = ms[i];
    if (m.owner === MYID) continue;
    var P = new Float32Array(H * 2), x = m.x, y = m.y, vx = m.vx, vy = m.vy, sp = Math.sqrt(vx * vx + vy * vy) || 170;
    var ang = Math.atan2(vy, vx);
    for (var k = 0; k < H; k++) {
      var want = Math.atan2(me.y - y, me.x - x), da = wrap(want - ang);
      ang += clamp(da, -6 * DT, 6 * DT);
      x += Math.cos(ang) * sp * DT; y += Math.sin(ang) * sp * DT;
      P[2 * k] = x; P[2 * k + 1] = y;
    }
    T.push({ P: P, from: 0, to: H, r: 6 });
  }
  var bs = st.bombs || [];
  for (var i = 0; i < bs.length; i++) {
    var bb = bs[i];
    var dx = bb.x - me.x, dy = bb.y - me.y;
    if (dx * dx + dy * dy > 500 * 500) continue;
    var o = { x: bb.x, y: bb.y, vx: bb.vx, vy: bb.vy };
    var fk = Math.max(0, Math.round(bb.fuseLeft * 60));
    if (fk >= H) continue;
    for (var k = 0; k < fk; k++) bstep(o, DT, 5);
    var NP = 20;
    for (var p = 0; p < NP; p++) {
      var a = p * 2 * PI / NP;
      var q = { x: o.x, y: o.y, vx: Math.cos(a) * 260, vy: Math.sin(a) * 260 };
      var P = new Float32Array(H * 2);
      for (var k = 0; k < H; k++) {
        if (k >= fk) { bstep(q, DT, 2.5); P[2 * k] = q.x; P[2 * k + 1] = q.y; }
        else { P[2 * k] = -9999; P[2 * k + 1] = -9999; }
      }
      var from = fk + (bb.owner === MYID ? 18 : 0);
      if (near(P, from, Math.min(H, fk + 72), me)) T.push({ P: P, from: from, to: Math.min(H, fk + 72), r: 3 });
    }
  }
  return T;
}
function mineList(st, me) {
  var out = [], mn = st.mines || [];
  for (var i = 0; i < mn.length; i++) {
    var m = mn[i];
    if (m.owner === MYID && !myMinesLeft[m.id]) continue;
    var age = 30 - m.timeLeft;
    var armK = m.armed ? 0 : Math.max(0, Math.ceil((1.5 - age) * 60) - 6);
    out.push({ x: m.x, y: m.y, armK: armK });
  }
  return out;
}
// simulate tank plan; plan = [m1,t1,m2,t2,sw]
var SIMX = new Float32Array(H), SIMY = new Float32Array(H), SIMA = new Float32Array(H);
var TPTS = null;
function tankBlocked(x, y, a) {
  var c = Math.cos(a), s = Math.sin(a);
  var pts = TPTS || (TPTS = [[HL, HW], [HL, -HW], [-HL, HW], [-HL, -HW], [HL, 0], [-HL, 0], [0, HW], [0, -HW], [HL / 2, HW], [HL / 2, -HW], [-HL / 2, HW], [-HL / 2, -HW]]);
  for (var i = 0; i < pts.length; i++) {
    var px = x + pts[i][0] * c - pts[i][1] * s, py = y + pts[i][0] * s + pts[i][1] * c;
    if (inWall(px, py, 0.5)) return true;
  }
  return false;
}
function simTank(me, plan) {
  var x = me.x, y = me.y, a = me.angle;
  for (var k = 0; k < H; k++) {
    var mv = k < plan[4] ? plan[0] : plan[2], tn = k < plan[4] ? plan[1] : plan[3];
    var na = a + tn * 3.4 * DT;
    var sp = mv > 0 ? mv * 130 : mv * 90;
    var nx = x + Math.cos(na) * sp * DT, ny = y + Math.sin(na) * sp * DT;
    if (sp !== 0 && (k % 2 === 0 || k < 4)) {
      if (tankBlocked(nx, ny, na)) {
        if (!tankBlocked(nx, y, na)) ny = y;
        else if (!tankBlocked(x, ny, na)) nx = x;
        else { nx = x; ny = y; }
      }
    }
    x = nx; y = ny; a = na;
    SIMX[k] = x; SIMY[k] = y; SIMA[k] = a;
  }
}
function evalPlan(me, plan, T, mines) {
  simTank(me, plan);
  var hitK = 999, minClr = 99;
  for (var k = 0; k < H && k < hitK; k++) {
    var tx = SIMX[k], ty = SIMY[k], c = Math.cos(SIMA[k]), s = Math.sin(SIMA[k]);
    var grow = k * 0.06;
    for (var i = 0; i < T.length; i++) {
      var t = T[i];
      if (k < t.from || k >= t.to) continue;
      var dx = t.P[2 * k] - tx, dy = t.P[2 * k + 1] - ty;
      if (dx > 70 || dx < -70 || dy > 70 || dy < -70) continue;
      var lx = Math.abs(dx * c + dy * s) - HL - t.r, ly = Math.abs(-dx * s + dy * c) - HW - t.r;
      var e = lx > ly ? lx : ly;
      if (e < 1.5 + grow) { hitK = k; break; }
      if (e < minClr) minClr = e;
    }
    for (var j = 0; j < mines.length; j++) {
      var mm = mines[j];
      if (k < mm.armK) continue;
      var dx = mm.x - tx, dy = mm.y - ty;
      var lx = Math.abs(dx * c + dy * s) - HL, ly = Math.abs(-dx * s + dy * c) - HW;
      var e = Math.max(lx, ly);
      if (e < 28) { hitK = Math.min(hitK, k); break; }
    }
  }
  return { hitK: hitK, clr: minClr, ex: SIMX[H - 1], ey: SIMY[H - 1] };
}
var ACTS = [[1, 0], [1, 1], [1, -1], [0, 1], [0, -1], [-1, 0], [-1, 1], [-1, -1], [0, 0]];
function chooseSafe(me, des, T, mines) {
  var dm = des.move, dtn = des.turn;
  var base = evalPlan(me, [dm, dtn, dm, dtn, H], T, mines);
  if (base.hitK === 999 && base.clr > 5) return des;
  if (T.length === 0 && mines.length === 0) return des;
  var best = null, bestS = -1e18;
  var firsts = [[dm, dtn]].concat(ACTS);
  for (var i = 1; i < firsts.length; i++) {
    var f = firsts[i];
    var r = evalPlan(me, [f[0], f[1], f[0], f[1], H], T, mines);
    if (r.hitK === 999) {
      var sc = Math.min(r.clr, 18) * 10 - (Math.abs(f[0] - dm) + Math.abs(f[1] - dtn)) * 6;
      if (sc > bestS) { bestS = sc; best = { move: f[0], turn: f[1] }; }
    }
  }
  if (best && bestS > 40) return best;
  var t0 = Date.now();
  for (var i = 0; i < firsts.length; i++) {
    if (i > 1 && (Date.now() - t0 > 7 || Date.now() - FRAME0 > 12)) break;
    for (var j = 0; j < ACTS.length; j++) {
      var f = firsts[i], s2 = ACTS[j];
      var sw = i === 0 ? 10 : 14;
      var r = evalPlan(me, [f[0], f[1], s2[0], s2[1], sw], T, mines);
      var sc;
      if (r.hitK < 999) sc = -100000 + r.hitK * 1000 + Math.min(r.clr, 20);
      else sc = Math.min(r.clr, 18) * 10 - (Math.abs(f[0] - dm) + Math.abs(f[1] - dtn)) * 6;
      if (sc > bestS) { bestS = sc; best = { move: f[0], turn: f[1] }; }
    }
  }
  return best || des;
}

// ---------- shooting ----------
var MUZ = 25.5;
function predEnemy(e, t) {
  var v = enVel[e.id] || [0, 0], tt = Math.min(t, 0.5);
  return [e.x + v[0] * tt, e.y + v[1] * tt];
}
var EPX = new Float64Array(16), EPY = new Float64Array(16), EVX = new Float64Array(16), EVY = new Float64Array(16), EC = new Float64Array(16), ES = new Float64Array(16);
function prepEnemies(enemies) {
  for (var i = 0; i < enemies.length && i < 16; i++) {
    var e = enemies[i], v = enVel[e.id] || [0, 0];
    EPX[i] = e.x; EPY[i] = e.y; EVX[i] = v[0]; EVY[i] = v[1]; EC[i] = Math.cos(e.angle); ES[i] = Math.sin(e.angle);
  }
}
var SB = { x: 0, y: 0, vx: 0, vy: 0 };
function shotSim(me, ang, maxK, enemies, missiles, strict) {
  var c = Math.cos(ang), s = Math.sin(ang);
  var mx = me.x + c * MUZ, my = me.y + s * MUZ;
  if (inWall(mx, my, 4.5)) return null;
  if (!los(me.x, me.y, mx, my, 3.5)) return null;
  var o = SB; o.x = mx; o.y = my; o.vx = c * 290; o.vy = s * 290;
  var res = { t: 99, tgt: null, self: 99, missile: false };
  var mc = Math.cos(me.angle), msn = Math.sin(me.angle);
  var ne = Math.min(enemies.length, 16);
  var m = strict ? 1.0 : 2.5;
  var LX = HL + 3.5 + m, LY = HW + 3.5 + m, LX6 = HL + 9.5, LY6 = HW + 9.5;
  var SX = HL + 3.5 + 9, SY = HW + 3.5 + 9;
  for (var k = 1; k <= maxK; k++) {
    bstep(o, DT, 3.5);
    var t = k / 60;
    var bx = o.x, by = o.y;
    if (res.tgt === null) {
      var tt = t < 0.5 ? t : 0.5;
      for (var i = 0; i < ne; i++) {
        var px = EPX[i] + EVX[i] * tt, py = EPY[i] + EVY[i] * tt;
        var dx = bx - px, dy = by - py;
        if (dx > 30 || dx < -30 || dy > 30 || dy < -30) continue;
        var e = enemies[i];
        if (e.invulnerable && t < 0.55) continue;
        var lx = dx * EC[i] + dy * ES[i], ly = -dx * ES[i] + dy * EC[i];
        if (Math.abs(lx) <= LX && Math.abs(ly) <= LY) {
          if (strict && t > 0.25) {
            var dx2 = bx - EPX[i], dy2 = by - EPY[i];
            var lx2 = dx2 * EC[i] + dy2 * ES[i], ly2 = -dx2 * ES[i] + dy2 * EC[i];
            if (!(Math.abs(lx2) <= LX6 && Math.abs(ly2) <= LY6)) continue;
          }
          res.t = t; res.tgt = e; break;
        }
      }
      if (res.tgt === null && missiles) {
        for (var i = 0; i < missiles.length; i++) {
          var mm = missiles[i];
          var dx = bx - (mm.x + mm.vx * t), dy = by - (mm.y + mm.vy * t);
          if (dx * dx + dy * dy < 100) { res.t = t; res.tgt = mm; res.missile = true; break; }
        }
      }
    }
    if (k > 15) {
      var dx = bx - me.x, dy = by - me.y;
      if (dx < 40 && dx > -40 && dy < 40 && dy > -40) {
        var lx = dx * mc + dy * msn, ly = -dx * msn + dy * mc;
        if (Math.abs(lx) <= SX && Math.abs(ly) <= SY) { res.self = t; break; }
      }
    }
    if (res.tgt && k > res.t * 60 + 40) break;
  }
  return res;
}
function shotOK(r, rapid) {
  if (!r || !r.tgt) return false;
  var lim = rapid ? 1.6 : 1.3;
  if (r.t > lim) return false;
  if (r.self < r.t) return false;
  if (r.self < 99 && r.t > 0.3 && r.self < r.t + 0.6) return false;
  return true;
}
function laserSim(me, ang, enemies) {
  var o = { x: me.x, y: me.y, vx: Math.cos(ang), vy: Math.sin(ang) };
  var bounces = 0, STEP = 6;
  for (var k = 0; k < 700; k++) {
    var nb = bstep(o, STEP, 0.01);
    if (nb) { bounces += nb; if (bounces > 6) return null; }
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      if (e.invulnerable) continue;
      if (rectHit(o.x, o.y, e.x, e.y, e.angle, 0)) return e;
    }
  }
  return null;
}
function fragSim(me, ang, enemies) {
  var c = Math.cos(ang), s = Math.sin(ang);
  var mx = me.x + c * MUZ, my = me.y + s * MUZ;
  if (inWall(mx, my, 6)) return false;
  var o = { x: mx, y: my, vx: c * 200, vy: s * 200 };
  var ex = 0, ey = 0;
  for (var k = 1; k <= 66; k++) {
    bstep(o, DT, 5);
    ex = o.x; ey = o.y;
    var hitE = false;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      if (rectHit(o.x, o.y, e.x, e.y, e.angle, 5)) { hitE = true; break; }
    }
    if (hitE) break;
  }
  var dme = Math.hypot(ex - me.x, ey - me.y);
  if (dme < 170 && los(ex, ey, me.x, me.y, 2)) return false;
  for (var i = 0; i < enemies.length; i++) {
    var e = enemies[i];
    if (e.shield) continue;
    var d = Math.hypot(e.x - ex, e.y - ey);
    if (d < 55 && los(ex, ey, e.x, e.y, 2)) return true;
  }
  return false;
}

var AIMN = 72, aimPart = [], aimPhase = 0;
function aimScan(me, enemies, missiles, rapid) {
  // evaluate a third of the angles each call; keep per-angle results
  var best = null, bestS = 1e9;
  var lo = aimPhase * 24, hi = lo + 24;
  aimPhase = (aimPhase + 1) % 3;
  for (var i = lo; i < hi; i++) {
    var a = -PI + i * 2 * PI / AIMN + 0.001;
    var r = shotSim(me, a, 84, enemies, missiles, true);
    aimPart[i] = shotOK(r, rapid) ? { a: a, t: r.t, sh: r.tgt && r.tgt.shield, mi: r.missile, tk: gTick } : null;
  }
  var extra = [];
  for (var i = 0; i < enemies.length; i++) extra.push(Math.atan2(enemies[i].y - me.y, enemies[i].x - me.x));
  if (missiles) for (var i = 0; i < missiles.length; i++) extra.push(Math.atan2(missiles[i].y - me.y, missiles[i].x - me.x));
  var cands = [];
  for (var i = 0; i < extra.length; i++) {
    var r = shotSim(me, extra[i], 84, enemies, missiles, true);
    if (shotOK(r, rapid)) cands.push({ a: extra[i], t: r.t, sh: r.tgt && r.tgt.shield, mi: r.missile, tk: gTick });
  }
  for (var i = 0; i < AIMN; i++) if (aimPart[i] && gTick - aimPart[i].tk < 8) cands.push(aimPart[i]);
  for (var i = 0; i < cands.length; i++) {
    var q = cands[i];
    var sc = Math.abs(wrap(q.a - me.angle)) / 3.4 + q.t * 0.8 + (q.sh ? 0.4 : 0) - (q.mi ? 0.5 : 0);
    if (sc < bestS) { bestS = sc; best = { a: q.a, s: sc, t: q.t }; }
  }
  return best;
}
function laserScan(me, enemies) {
  var best = null, bestS = 1e9, N = 72;
  for (var i = 0; i < N; i++) {
    var a = -PI + i * 2 * PI / N;
    var e = laserSim(me, a, enemies);
    if (!e) continue;
    var sc = Math.abs(wrap(a - me.angle)) + (e.shield ? 1 : 0);
    if (sc < bestS) { bestS = sc; best = { a: a, s: sc }; }
  }
  return best;
}

// ---------- steering ----------
function steerTo(me, tx, ty, allowRev) {
  var dx = tx - me.x, dy = ty - me.y, dist = Math.sqrt(dx * dx + dy * dy);
  var d = wrap(Math.atan2(dy, dx) - me.angle);
  if (allowRev && Math.abs(d) > 2.3 && dist < 160) {
    var d2 = wrap(d + PI);
    return { move: Math.abs(d2) < 0.5 ? -1 : -0.3, turn: clamp(d2 * 3, -1, 1) };
  }
  var ad = Math.abs(d), mv;
  if (ad < 0.3) mv = 1; else if (ad < 0.7) mv = 0.7; else if (ad < 1.3) mv = 0.25; else mv = 0;
  if (dist < 12) mv = Math.min(mv, dist / 12);
  return { move: mv, turn: clamp(d * 3, -1, 1) };
}
function waypoint(me, goalCell, gx, gy, pen) {
  var mc = cellOf(me.x, me.y);
  if (mc === goalCell) return [gx, gy];
  var d = dijkstra(goalCell, pen);
  var path = [mc], cur = mc;
  for (var s = 0; s < 30 && cur !== goalCell; s++) {
    var L = NB[cur], nb = -1, bd = d[cur];
    for (var j = 0; j < L.length; j++) if (d[L[j]] < bd) { bd = d[L[j]]; nb = L[j]; }
    if (nb < 0) break;
    cur = nb; path.push(cur);
  }
  var wp = cc(path[Math.min(1, path.length - 1)]);
  for (var i = Math.min(path.length - 1, 5); i >= 1; i--) {
    var p = path[i] === goalCell ? [gx, gy] : cc(path[i]);
    if (los(me.x, me.y, p[0], p[1], 15)) { wp = p; break; }
  }
  return wp;
}

function decide(st) {
  ensureInit(st);
  FRAME0 = Date.now();
  if (!NB) buildNB();
  gTick++;
  var me = st.me;
  var out = { move: 0, turn: 0, fire: false, useProp: false };
  if (!me || !me.alive) return out;
  // enemy velocity
  var enemies = [];
  for (var i = 0; i < st.enemies.length; i++) {
    var e = st.enemies[i];
    if (!e.alive) continue;
    var pv = enPrev[e.id];
    if (pv) {
      var vx = (e.x - pv[0]) * 60, vy = (e.y - pv[1]) * 60;
      if (Math.abs(vx) > 200 || Math.abs(vy) > 200) { vx = 0; vy = 0; }
      var ov = enVel[e.id] || [0, 0];
      enVel[e.id] = [ov[0] * 0.5 + vx * 0.5, ov[1] * 0.5 + vy * 0.5];
    }
    enPrev[e.id] = [e.x, e.y];
    enemies.push(e);
  }
  // mine bookkeeping
  var mn = st.mines || [];
  for (var i = 0; i < mn.length; i++) {
    var m = mn[i];
    if (m.owner === MYID && !myMinesLeft[m.id]) {
      var c = Math.cos(me.angle), s = Math.sin(me.angle), dx = m.x - me.x, dy = m.y - me.y;
      var lx = Math.abs(dx * c + dy * s) - HL, ly = Math.abs(-dx * s + dy * c) - HW;
      if (Math.max(lx, ly) > 28) myMinesLeft[m.id] = true;
    }
  }
  if (st.phase === "countdown") return out;

  var weapon = me.weapon ? me.weapon.type : null;
  var rapid = weapon === "rapid";
  var enemyMissiles = [];
  var ms = st.missiles || [];
  for (var i = 0; i < ms.length; i++) if (ms[i].owner !== MYID) enemyMissiles.push(ms[i]);

  // ---- navigation goal ----
  var mc = cellOf(me.x, me.y);
  var pen = new Float64Array(COLS * ROWS);
  var ml = mineList(st, me);
  for (var i = 0; i < ml.length; i++) pen[cellOf(ml[i].x, ml[i].y)] += 6;
  var dMe = DALL[mc];
  var des = null, goalCell = -1, gx = 0, gy = 0;
  var nearestE = null, nearestD = 1e9;
  for (var i = 0; i < enemies.length; i++) {
    var dd = dMe[cellOf(enemies[i].x, enemies[i].y)] + Math.hypot(enemies[i].x - me.x, enemies[i].y - me.y) / 1000;
    if (dd < nearestD) { nearestD = dd; nearestE = enemies[i]; }
  }
  // items
  var items = st.items || [];
  var bestItem = null, bestIV = -1e9;
  var VAL = { shield: 3.2, laser: 3, rapid: 2.4, triple: 2, homing: 2.2, frag: 1.4, mine: 1 };
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (it.type === "shield" && me.shield) continue;
    if (weapon && it.type !== "shield" && (VAL[weapon] || 0) >= (VAL[it.type] || 0) && weapon !== "rapid" && weapon !== "triple") continue;
    var ic = cellOf(it.x, it.y), myd = dMe[ic];
    if (myd > 9) continue;
    var tl = it.timeLeft == null ? 16 : it.timeLeft;
    if (myd * CS / 110 > tl) continue;
    var ed = 1e9;
    for (var j = 0; j < enemies.length; j++) {
      var de = DALL[cellOf(enemies[j].x, enemies[j].y)][ic];
      if (de < ed) ed = de;
    }
    if (myd > ed + 0.5) continue;
    var v = (VAL[it.type] || 1) - myd * 0.3;
    if (v > bestIV) { bestIV = v; bestItem = it; }
  }
  if (bestItem) { goalCell = cellOf(bestItem.x, bestItem.y); gx = bestItem.x; gy = bestItem.y; }
  else if (nearestE) { goalCell = cellOf(nearestE.x, nearestE.y); gx = nearestE.x; gy = nearestE.y; }

  // ---- aiming ----
  prepEnemies(enemies);
  var aimA = null;
  if (weapon === "laser" && enemies.length) {
    if (gTick - laserTick >= 4) { laserCache = laserScan(me, enemies); laserTick = gTick; }
    var le = laserSim(me, me.angle, enemies);
    if (le && me.fireCooldown <= 0) { out.useProp = true; }
    if (laserCache) aimA = laserCache.a;
  }
  if (aimA === null && enemies.length) {
    if (gTick - aimTick >= 1) { aimCache = aimScan(me, enemies, enemyMissiles, rapid); aimTick = gTick; }
    if (aimCache && aimCache.s < 1.6) aimA = aimCache.a;
  }
  // fire check at current angle
  if (!out.useProp && enemies.length && me.fireCooldown <= 0 && (me.ammo >= 1 || rapid)) {
    var r = shotSim(me, me.angle, 100, enemies, enemyMissiles, false);
    var ok = shotOK(r, rapid);
    if (ok && weapon === "triple") {
      for (var sgn = -1; sgn <= 1; sgn += 2) {
        var r2 = shotSim(me, me.angle + sgn * 0.21, 100, [], null, false);
        if (r2 === null || r2.self < 1.2) { ok = false; }
      }
    }
    if (ok && !rapid && me.ammo < 2 && r.t > 0.7) ok = false;
    if (ok) out.fire = true;
  }
  // other props
  if (!out.useProp && !out.fire && me.fireCooldown <= 0 && enemies.length) {
    if (weapon === "homing") {
      if (nearestD < 10) out.useProp = true;
    } else if (weapon === "frag") {
      if (fragSim(me, me.angle, enemies)) out.useProp = true;
    } else if (weapon === "mine") {
      if (nearestD <= 3 && nearestD >= 1 && !inWall(me.x - Math.cos(me.angle) * 30, me.y - Math.sin(me.angle) * 30, 8)) out.useProp = true;
    }
  }

  // ---- desired motion ----
  if (aimA !== null) {
    var d = wrap(aimA - me.angle);
    des = { move: 0, turn: clamp(d * 4, -1, 1) };
  } else if (goalCell >= 0) {
    var holdNear = !bestItem && nearestE && nearestD <= 1.2 && los(me.x, me.y, nearestE.x, nearestE.y, 4);
    if (holdNear) {
      var d = wrap(Math.atan2(nearestE.y - me.y, nearestE.x - me.x) - me.angle);
      des = { move: 0, turn: clamp(d * 4, -1, 1) };
    } else if (weapon === "frag" && nearestE && nearestD <= 3 && los(me.x, me.y, nearestE.x, nearestE.y, 5)) {
      var d = wrap(Math.atan2(nearestE.y - me.y, nearestE.x - me.x) - me.angle);
      des = { move: 0, turn: clamp(d * 4, -1, 1) };
    } else {
      var wp = waypoint(me, goalCell, gx, gy, pen);
      des = steerTo(me, wp[0], wp[1], true);
    }
  } else {
    des = { move: 0, turn: 0 };
  }
  // stuck handling
  if (unstickT > 0) {
    unstickT--;
    des = { move: -1, turn: unstickTurn };
  } else {
    var moved = Math.hypot(me.x - lastX, me.y - lastY);
    if (Math.abs(lastOut.move) > 0.3 && moved < 0.4) stuckCnt++; else stuckCnt = 0;
    if (stuckCnt > 25) { stuckCnt = 0; unstickT = 18; unstickTurn = Math.random() < 0.5 ? 1 : -1; }
  }
  lastX = me.x; lastY = me.y;

  // ---- safety ----
  var T = buildThreats(st, me);
  var act = chooseSafe(me, des, T, ml);
  out.move = act.move; out.turn = act.turn;
  lastOut = out;
  return out;
}
