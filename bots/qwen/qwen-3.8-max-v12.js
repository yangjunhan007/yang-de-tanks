// APEX v1 — Tank Arena bot
// Architecture: perception (velocity tracking) -> threat analysis (bullet/missile/bomb/mine simulation)
// -> goal selection (items / hunt / combat / roam) -> A* pathfinding with LOS smoothing
// -> reactive wall avoidance -> lead targeting -> prop usage (laser mirror shots, homing guidance, mines).
'use strict';

// ==================== constants & state ====================
let CFG = null, MAP = null, MY_ID = 0;
let walls = [], cell = 110, cols = 0, rows = 0;
let centers = [];            // cell centers, index r*cols+c
let cellDist = null;         // Int16Array, all-pairs BFS cell distances

let lastObs = null;
let tracks = new Map();      // enemy id -> {x,y,vx,vy,angle,shield,weapon}
let myPrev = null, myVx = 0, myVy = 0;

let path = [], pathGoal = '', repathAt = 0;
let roamCell = -1, roamUntil = 0;
let strafeSign = 1, strafeFlipAt = 0;
let radialMode = 0;          // hysteresis: -1 back off, +1 close in, 0 hold
let stuckTicks = 0;
let laserCache = { at: -1, sol: null };
let weaveSeed = 0;

// spatial index over static walls for the hot bullet-simulation loop
const GCELL = 64;
let wallGrid = null, gridW = 0, gridH = 0;
const globalWalls = [];
let wallStamp = 1;
const nearWalls = [];

const PROF = (typeof __PROF__ !== 'undefined' && __PROF__) ? __PROF__ : null;
const tnow = (typeof performance !== 'undefined' && performance.now) ? () => performance.now() : () => Date.now();
function tmark(tag, t0) { if (PROF) { const dt = tnow() - t0; PROF[tag] = (PROF[tag] || 0) + dt; const mk = tag + '!'; if (!(PROF[mk] > dt)) PROF[mk] = dt; } }

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function normAngle(a) { a %= TAU; if (a > Math.PI) a -= TAU; else if (a <= -Math.PI) a += TAU; return a; }

// ==================== init ====================
function init(info) {
  CFG = info.rules; MAP = info.map; MY_ID = info.you.id;
  walls = MAP.walls; cell = MAP.cell; cols = MAP.cols; rows = MAP.rows;
  weaveSeed = Math.random() * TAU;
  centers = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) centers.push({ x: (c + 0.5) * cell, y: (r + 0.5) * cell });
  // all-pairs BFS over open cell edges
  const n = cols * rows;
  cellDist = new Int16Array(n * n);
  for (let s = 0; s < n; s++) {
    const d = new Int16Array(n).fill(-1);
    const q = [s]; d[s] = 0;
    for (let i = 0; i < q.length; i++) {
      const cur = q[i], c = cur % cols, r = (cur / cols) | 0, cl = MAP.cells[r][c];
      const nb = [];
      if (!cl.e && c + 1 < cols) nb.push(cur + 1);
      if (!cl.w && c > 0) nb.push(cur - 1);
      if (!cl.s && r + 1 < rows) nb.push(cur + cols);
      if (!cl.n && r > 0) nb.push(cur - cols);
      for (const m of nb) if (d[m] < 0) { d[m] = d[cur] + 1; q.push(m); }
    }
    for (let i = 0; i < n; i++) cellDist[s * n + i] = d[i] < 0 ? 30000 : d[i];
  }
  buildWallGrid();
}

function buildWallGrid() {
  gridW = Math.ceil(MAP.width / GCELL); gridH = Math.ceil(MAP.height / GCELL);
  wallGrid = new Array(gridW * gridH);
  globalWalls.length = 0;
  for (const w of walls) {
    w._s = 0;
    const c1 = clamp(Math.floor(w.x1 / GCELL), 0, gridW - 1), c2 = clamp(Math.floor(w.x2 / GCELL), 0, gridW - 1);
    const r1 = clamp(Math.floor(w.y1 / GCELL), 0, gridH - 1), r2 = clamp(Math.floor(w.y2 / GCELL), 0, gridH - 1);
    if ((c2 - c1 + 1) * (r2 - r1 + 1) > 6) { globalWalls.push(w); continue; } // long wall: always checked
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      const i = r * gridW + c;
      if (!wallGrid[i]) wallGrid[i] = [];
      wallGrid[i].push(w);
    }
  }
}

// walls that can touch a short step segment (start/mid/end cell + long walls)
function wallsAlong(x1, y1, x2, y2) {
  wallStamp++;
  nearWalls.length = 0;
  for (let i = 0; i < globalWalls.length; i++) nearWalls.push(globalWalls[i]);
  const mx = (x1 + x2) * 0.5, my = (y1 + y2) * 0.5;
  for (let k = 0; k < 3; k++) {
    const px = k === 0 ? x1 : k === 1 ? x2 : mx;
    const py = k === 0 ? y1 : k === 1 ? y2 : my;
    const c = clamp(Math.floor(px / GCELL), 0, gridW - 1);
    const r = clamp(Math.floor(py / GCELL), 0, gridH - 1);
    const list = wallGrid[r * gridW + c];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (w._s !== wallStamp) { w._s = wallStamp; nearWalls.push(w); }
    }
  }
  return nearWalls;
}

// ==================== geometry ====================
function rayRect(ox, oy, dx, dy, x1, y1, x2, y2) {
  if (dx === 0 && dy === 0) return null;
  let tmin = -Infinity, tmax = Infinity, nx = 0, ny = 0;
  if (dx === 0) { if (ox < x1 || ox > x2) return null; }
  else {
    let ta = (x1 - ox) / dx, tb = (x2 - ox) / dx, nn = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; nn = 1; }
    if (ta > tmin) { tmin = ta; nx = nn; ny = 0; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return null;
  }
  if (dy === 0) { if (oy < y1 || oy > y2) return null; }
  else {
    let ta = (y1 - oy) / dy, tb = (y2 - oy) / dy, nn = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; nn = 1; }
    if (ta > tmin) { tmin = ta; nx = 0; ny = nn; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return { t: tmin, tmax, nx, ny };
}

function segClear(x1, y1, x2, y2, r) {
  const dx = x2 - x1, dy = y2 - y1;
  for (const w of walls) {
    const h = rayRect(x1, y1, dx, dy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r);
    if (h && h.t <= 1 && h.tmax >= 0) return false;
  }
  return true;
}

function segHitsTank(x1, y1, x2, y2, t, hl, hw, pad) {
  const cs = Math.cos(t.angle), sn = Math.sin(t.angle);
  const ax = (x1 - t.x) * cs + (y1 - t.y) * sn, ay = -(x1 - t.x) * sn + (y1 - t.y) * cs;
  const bx = (x2 - t.x) * cs + (y2 - t.y) * sn, by = -(x2 - t.x) * sn + (y2 - t.y) * cs;
  const h = rayRect(ax, ay, bx - ax, by - ay, -hl - pad, -hw - pad, hl + pad, hw + pad);
  if (!h) return Math.abs(ax) <= hl + pad && Math.abs(ay) <= hw + pad && ax === bx && ay === by;
  return h.t <= 1 && h.tmax >= 0;
}

function cellIdx(x, y) {
  const c = clamp(Math.floor(x / cell), 0, cols - 1), r = clamp(Math.floor(y / cell), 0, rows - 1);
  return r * cols + c;
}
function dist2(b, me) { const dx = me.x - b.x, dy = me.y - b.y; return dx * dx + dy * dy; }
function routeDist(x1, y1, x2, y2) {
  return cellDist[cellIdx(x1, y1) * cols * rows + cellIdx(x2, y2)] * cell;
}

// step a bouncing point by dt (bullets/bombs); mirrors engine behaviour
function stepBounce(p, dt) {
  let remaining = dt;
  for (let iter = 0; iter < 3 && remaining > 1e-9; iter++) {
    const dx = p.vx * remaining, dy = p.vy * remaining;
    const wl = wallsAlong(p.x, p.y, p.x + dx, p.y + dy);
    let best = null;
    for (let wi = 0; wi < wl.length; wi++) {
      const w = wl[wi];
      const h = rayRect(p.x, p.y, dx, dy, w.x1 - p.r, w.y1 - p.r, w.x2 + p.r, w.y2 + p.r);
      if (h && h.t >= 0 && h.t <= 1 && (!best || h.t < best.t)) best = h;
    }
    if (!best) { p.x += dx; p.y += dy; return; }
    p.x += dx * best.t; p.y += dy * best.t;
    if (best.nx !== 0) p.vx = -p.vx;
    if (best.ny !== 0) p.vy = -p.vy;
    p.x += best.nx * 1e-3; p.y += best.ny * 1e-3;
    remaining *= (1 - best.t);
  }
}

function aheadClear(x, y, ang, dist, margin) {
  for (let s = 14; s <= dist; s += 12) {
    const px = x + Math.cos(ang) * s, py = y + Math.sin(ang) * s;
    for (const w of walls) {
      if (px > w.x1 - margin && px < w.x2 + margin && py > w.y1 - margin && py < w.y2 + margin) return false;
    }
  }
  return true;
}

// Serpentine weave while traversing open ground under enemy observation: makes us a
// hard target against bots that aim at our current position without lead.
function weaveAngle(state, me, enemies, baseAngle) {
  let seen = false;
  for (const e of enemies) {
    const dx = e.x - me.x, dy = e.y - me.y;
    if (dx * dx + dy * dy < 620 * 620 && segClear(e.x, e.y, me.x, me.y, 2)) { seen = true; break; }
  }
  if (!seen) return baseAngle;
  const w = 0.42 * Math.sin(state.time * 2.5 + weaveSeed);
  const a = baseAngle + w;
  if (aheadClear(me.x, me.y, a, 56, 14)) return a;
  const b = baseAngle - w;
  if (aheadClear(me.x, me.y, b, 56, 14)) return b;
  return baseAngle;
}

// Resolve a desired heading into a drivable one: if it points into a wall, fan out
// to the nearest open heading. Prevents turn-jitter deadlock against walls.
function feasibleAngle(me, ang) {
  if (aheadClear(me.x, me.y, ang, 54, 14)) return ang;
  let bestA = null, bestDot = -2;
  for (let oi = 1; oi <= 6; oi++) {
    const off = oi * 0.55;
    for (let s = 0; s < 2; s++) {
      const cand = ang + (s === 0 ? off : -off);
      if (!aheadClear(me.x, me.y, cand, 54, 14)) continue;
      const dot = Math.cos(off);
      if (dot > bestDot) { bestDot = dot; bestA = cand; }
    }
    if (bestA != null) break;
  }
  return bestA == null ? ang : bestA;
}

// ==================== perception ====================
function updateTracks(state) {
  const dt = lastObs ? state.time - lastObs.time : 0;
  for (const e of state.enemies) {
    let tr = tracks.get(e.id);
    if (!tr) { tr = { x: e.x, y: e.y, vx: 0, vy: 0, ax: 0, ay: 0 }; tracks.set(e.id, tr); }
    if (dt > 1e-6 && e.alive) {
      let vx = (e.x - tr.x) / dt, vy = (e.y - tr.y) / dt;
      const sp = Math.hypot(vx, vy);
      if (sp > 145) { vx *= 145 / sp; vy *= 145 / sp; }
      // clamped, blended acceleration estimate for second-order lead prediction
      let ax = (vx - tr.vx) / dt, ay = (vy - tr.vy) / dt;
      const am = Math.hypot(ax, ay);
      if (am > 520) { ax *= 520 / am; ay *= 520 / am; }
      tr.ax = tr.ax * 0.5 + ax * 0.5;
      tr.ay = tr.ay * 0.5 + ay * 0.5;
      tr.vx = tr.vx * 0.3 + vx * 0.7;
      tr.vy = tr.vy * 0.3 + vy * 0.7;
    }
    tr.x = e.x; tr.y = e.y; tr.angle = e.angle; tr.shield = e.shield; tr.weapon = e.weapon; tr.alive = e.alive;
  }
  const me = state.me;
  if (myPrev && dt > 1e-6) { myVx = (me.x - myPrev.x) / dt; myVy = (me.y - myPrev.y) / dt; }
  myPrev = { x: me.x, y: me.y };
}

// ==================== threat analysis ====================
// scratch buffers reused every frame to keep the hot path allocation-free
const _cands = new Array(64);
const _sim = { x: 0, y: 0, vx: 0, vy: 0, r: 0 };
const _justFired = new Set();

// Returns { ax, ay, mag, tMin } — avoidance direction, urgency, earliest impact time
function analyzeThreats(state) {
  const me = state.me;
  let ax = 0, ay = 0, mag = 0, tMin = Infinity;
  const add = (x, y, w) => { ax += x * w; ay += y * w; mag += w; };

  // --- bullets (enemy and own stale ones) ---
  // cheap pre-filter, then simulate only the nearest candidates to bound worst-case cost
  let candN = 0;
  for (const b of state.bullets) {
    if (b.owner === MY_ID) {
      const life = b.kind === 'bullet' ? CFG.bullet.life : CFG.props.frag.pieceLife;
      if (life - b.timeLeft < CFG.bullet.ownerImmunity) continue;
    }
    const dx = me.x - b.x, dy = me.y - b.y, d2 = dx * dx + dy * dy;
    if (d2 > 640 * 640) continue;
    const d = Math.sqrt(d2) || 1;
    // moving away is only safe to ignore at distance: close bullets bounce back fast
    if ((b.vx * dx + b.vy * dy) / d < -60 && d2 > 350 * 350) continue;
    _cands[candN++] = b;
    if (candN >= 64) break;
  }
  const nSim = Math.min(candN, 12);
  for (let i = 0; i < nSim; i++) {
    // partial selection: bring the i-th nearest bullet to position i
    let bi = i;
    let bd = dist2(_cands[i], me);
    for (let j = i + 1; j < candN; j++) {
      const dj = dist2(_cands[j], me);
      if (dj < bd) { bd = dj; bi = j; }
    }
    if (bi !== i) { const t = _cands[i]; _cands[i] = _cands[bi]; _cands[bi] = t; }
    const b = _cands[i];
    const sim = _sim;
    sim.x = b.x; sim.y = b.y; sim.vx = b.vx; sim.vy = b.vy; sim.r = b.radius;
    const horizon = Math.min(b.timeLeft, 1.25);
    const steps = Math.ceil(horizon * 30);
    let hitT = -1, hx = 0, hy = 0, hvx = 0, hvy = 0;
    for (let k = 1; k <= steps; k++) {
      stepBounce(sim, 1 / 30);
      const ex = sim.x - me.x, ey = sim.y - me.y;
      if (ex * ex + ey * ey < 30 * 30) { hitT = k / 30; hx = sim.x; hy = sim.y; hvx = sim.vx; hvy = sim.vy; break; }
    }
    if (hitT < 0) continue;
    if (hitT < tMin) tMin = hitT;
    // dodge perpendicular to bullet velocity, on the side away from the trajectory
    let px = -hvy, py = hvx;
    const pn = Math.hypot(px, py) || 1; px /= pn; py /= pn;
    const side = (me.x - hx) * px + (me.y - hy) * py;
    if (side < 0) { px = -px; py = -py; }
    add(px, py, 1.25 / (0.1 + hitT));
  }

  // --- enemy missiles: dodge + they home via steering; treat as urgent ---
  for (const m of state.missiles) {
    if (m.owner === MY_ID) continue;
    const dx = me.x - m.x, dy = me.y - m.y, d = Math.hypot(dx, dy);
    if (d > 360) continue;
    if (d < 250) {
      const closing = (m.vx * dx + m.vy * dy) / (d || 1);
      const tImp = d / Math.max(closing, 60);
      if (tImp < tMin) tMin = tImp;
    }
    let px = -m.vy, py = m.vx;
    const pn = Math.hypot(px, py) || 1; px /= pn; py /= pn;
    if ((me.x - m.x) * px + (me.y - m.y) * py < 0) { px = -px; py = -py; }
    add(px, py, 1.6 / (0.15 + d / 300));
  }

  // --- frag bombs: dodge the body in flight AND the blast where it will explode ---
  for (const b of state.bombs) {
    if (b.owner === MY_ID) continue;
    const sim = _sim;
    sim.x = b.x; sim.y = b.y; sim.vx = b.vx; sim.vy = b.vy; sim.r = CFG.props.frag.radius;
    const steps = Math.ceil(Math.min(b.fuseLeft, 1.2) * 30);
    let bodyT = -1, bvx = 0, bvy = 0, bx = 0, by = 0;
    for (let i = 1; i <= steps; i++) {
      stepBounce(sim, 1 / 30);
      if (bodyT < 0) {
        const ex = sim.x - me.x, ey = sim.y - me.y;
        if (ex * ex + ey * ey < 42 * 42) { bodyT = i / 30; bvx = sim.vx; bvy = sim.vy; bx = sim.x; by = sim.y; }
      }
    }
    if (bodyT > 0) {
      // the grenade itself will run into us: dodge perpendicular to its flight
      if (bodyT < tMin) tMin = bodyT;
      let px = -bvy, py = bvx;
      const pn = Math.hypot(px, py) || 1; px /= pn; py /= pn;
      if ((me.x - bx) * px + (me.y - by) * py < 0) { px = -px; py = -py; }
      add(px, py, 1.4 / (0.1 + bodyT));
      continue;
    }
    const d = Math.hypot(me.x - sim.x, me.y - sim.y);
    if (d < 170) {
      if (b.fuseLeft < tMin) tMin = b.fuseLeft;
      const ux = (me.x - sim.x) / (d || 1), uy = (me.y - sim.y) / (d || 1);
      add(ux, uy, 1.5 * (1 - d / 170) + 0.3);
    }
  }

  // --- mines ---
  for (const m of state.mines) {
    const d = Math.hypot(me.x - m.x, me.y - m.y);
    const own = m.owner === MY_ID;
    const danger = m.armed ? (own ? 84 : 62) : 34;
    if (d < danger && !(own && d < 26)) {
      const ux = (me.x - m.x) / (d || 1), uy = (me.y - m.y) / (d || 1);
      // our own armed mines are the ones we most stupidly run over: fear them extra
      add(ux, uy, (m.armed ? (own ? 1.7 : 1.1) : 0.5) * (1 - d / danger) + 0.25);
      if (own && m.armed && d < 55) tMin = Math.min(tMin, 0.4); // urgent: get off our own mine
    }
  }

  // --- enemies aiming at me (laser holders are instant-death threats) ---
  for (const e of state.enemies) {
    if (!e.alive) continue;
    const tr = tracks.get(e.id);
    const d = Math.hypot(me.x - e.x, me.y - e.y);
    if (d > 560) continue;
    const ang = Math.atan2(me.y - e.y, me.x - e.x);
    const err = Math.abs(normAngle(ang - e.angle));
    if (err < 0.14 && segClear(e.x, e.y, me.x, me.y, 2)) {
      if (e.weapon === 'laser') {
        let px = -Math.sin(e.angle), py = Math.cos(e.angle);
        if ((me.x - e.x) * px + (me.y - e.y) * py < 0) { px = -px; py = -py; }
        add(px, py, 2.4);
        if (0.05 < tMin) tMin = 0.05; // instant weapon: treat as already fired
      } else {
        // enemy lined up on us: strafe hard so their un-leaded shot misses
        let px = -Math.sin(e.angle), py = Math.cos(e.angle);
        if ((me.x - e.x) * px + (me.y - e.y) * py < 0) { px = -px; py = -py; }
        add(px, py, d < 260 ? 0.85 : 0.5);
      }
    }
  }

  if (mag <= 0) return { ax: 0, ay: 0, mag: 0, tMin };
  const n = Math.hypot(ax, ay) || 1;
  return { ax: ax / n, ay: ay / n, mag, tMin };
}

// ==================== pathfinding ====================
function findPath(sx, sy, tx, ty) {
  const sc = cellIdx(sx, sy), tc = cellIdx(tx, ty);
  if (sc === tc) return [{ x: tx, y: ty }];
  const n = cols * rows;
  const g = new Float64Array(n).fill(Infinity);
  const prev = new Int16Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const tcC = tc % cols, tcR = (tc / cols) | 0;
  const h = (i) => Math.abs(i % cols - tcC) + Math.abs(((i / cols) | 0) - tcR);
  const open = [sc]; g[sc] = 0;
  let found = false;
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (g[open[i]] + h(open[i]) < g[open[bi]] + h(open[bi])) bi = i;
    const cur = open.splice(bi, 1)[0];
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === tc) { found = true; break; }
    const c = cur % cols, r = (cur / cols) | 0, cl = MAP.cells[r][c];
    const nb = [];
    if (!cl.e && c + 1 < cols) nb.push(cur + 1);
    if (!cl.w && c > 0) nb.push(cur - 1);
    if (!cl.s && r + 1 < rows) nb.push(cur + cols);
    if (!cl.n && r > 0) nb.push(cur - cols);
    for (const m of nb) {
      if (closed[m]) continue;
      const ng = g[cur] + 1;
      if (ng < g[m]) { g[m] = ng; prev[m] = cur; if (open.indexOf(m) < 0) open.push(m); }
    }
  }
  if (!found) return null;
  const cp = [];
  for (let cur = tc; cur !== sc; cur = prev[cur]) cp.push(cur);
  cp.push(sc);
  cp.reverse();
  const wps = [];
  for (let i = 1; i < cp.length; i++) wps.push({ x: centers[cp[i]].x, y: centers[cp[i]].y });
  wps.push({ x: tx, y: ty });
  // LOS smoothing
  const out = [];
  let cx = sx, cy = sy, i = 0;
  while (i < wps.length) {
    let j = wps.length - 1;
    for (; j > i; j--) if (segClear(cx, cy, wps[j].x, wps[j].y, 21)) break;
    out.push(wps[j]);
    cx = wps[j].x; cy = wps[j].y;
    i = j + 1;
  }
  return out;
}

function followPath(me, threat) {
  if (!path.length) return null;
  let wp = path[0];
  while (path.length > 1 && Math.hypot(wp.x - me.x, wp.y - me.y) < 30) { path.shift(); wp = path[0]; }
  const d = Math.hypot(wp.x - me.x, wp.y - me.y);
  if (d < 26 && path.length === 1) { path = []; return null; }
  return Math.atan2(wp.y - me.y, wp.x - me.x);
}

// ==================== goals ====================
function itemValue(type, me, enemies) {
  switch (type) {
    case 'shield': {
      if (me.shield) return 0.4;
      // a shield is worth even more when the enemy holds an unstoppable weapon
      for (const e of enemies) {
        if (e.weapon === 'laser' || e.weapon === 'homing' || e.weapon === 'frag') return 4.2;
      }
      return 3.2;
    }
    case 'laser': return 3.0;
    case 'rapid': return 2.8;
    case 'triple': return 2.6;
    case 'homing': return 2.4;
    case 'frag': return 2.0;
    case 'mine': return 1.4;
  }
  return 1;
}

function pickPrimary(me, enemies) {
  let best = null, bs = -1e9;
  for (const e of enemies) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    let s = 500 - d;
    if (segClear(me.x, me.y, e.x, e.y, 3)) s += 400;
    if (e.weapon === 'laser') s += 90;
    if (e.weapon === 'rapid') s += 80;
    if (e.weapon === 'triple') s += 55;
    if (e.weapon === 'homing') s += 40;
    if (e.shield) s -= 60;
    if (s > bs) { bs = s; best = e; }
  }
  return best;
}

function chooseGoal(state, enemies) {
  const me = state.me;
  // items: they decide fights — go for almost anything reachable that we can get first
  let bestItem = null, bestScore = -150; // threshold
  for (const it of state.items) {
    const v = itemValue(it.type, me, enemies) * (me.weapon && it.type !== 'shield' ? 0.7 : 1);
    const myD = routeDist(me.x, me.y, it.x, it.y);
    if (myD >= 30000 * cell) continue;
    const eta = myD / CFG.tank.speed;
    if (eta > it.timeLeft - 0.4) continue;
    let enemyD = Infinity;
    for (const e of enemies) { const d = routeDist(e.x, e.y, it.x, it.y); if (d < enemyD) enemyD = d; }
    let score = v * 160 - myD;
    if (enemyD < myD - 120) score -= 500;      // enemy clearly gets it first: don't walk into an ambush
    else if (enemyD < myD) score -= 150;       // tight race: slight caution
    if (score > bestScore) { bestScore = score; bestItem = it; }
  }
  if (bestItem) return { kind: 'item', x: bestItem.x, y: bestItem.y, item: bestItem };
  if (enemies.length) return { kind: 'combat', target: pickPrimary(me, enemies) };
  return { kind: 'roam' };
}

// how exposed a strafe direction is: sum of radialness toward every enemy that can see us
function strafeExposure(me, enemies, sx, sy) {
  let ex = 0;
  for (const e of enemies) {
    const dx = e.x - me.x, dy = e.y - me.y, d = Math.hypot(dx, dy) || 1;
    if (d > 720) continue;
    if (!segClear(e.x, e.y, me.x, me.y, 2)) continue;
    const radial = Math.abs((dx / d) * sx + (dy / d) * sy); // 1 = moving along their firing line
    ex += radial * (1 - d / 720);
  }
  return ex;
}

// ==================== laser ====================
function laserBeamHit(x, y, ang, enemies) {
  let dx = Math.cos(ang), dy = Math.sin(ang);
  const L = CFG.props.laser;
  for (let seg = 0; seg <= L.bounces; seg++) {
    let best = null;
    for (const w of walls) {
      const h = rayRect(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2);
      if (h && h.t >= 0 && (!best || h.t < best.t)) best = h;
    }
    if (!best) return null;
    const ex = x + dx * best.t, ey = y + dy * best.t;
    for (const e of enemies) if (segHitsTank(x, y, ex, ey, e, 21, 12, 1.5)) return e;
    if (best.nx !== 0) dx = -dx; else dy = -dy;
    x = ex + best.nx * 1e-3; y = ey + best.ny * 1e-3;
  }
  return null;
}

// find an angle (direct or single-bounce mirror) whose beam hits an enemy
function findLaserSolution(me, enemies) {
  // direct shots first
  for (const e of enemies) {
    const ang = Math.atan2(e.y - me.y, e.x - me.x);
    if (laserBeamHit(me.x, me.y, ang, enemies) != null) return ang;
  }
  // mirror shots off each wall face
  for (const e of enemies) {
    for (const w of walls) {
      if (Math.abs((w.x1 + w.x2) / 2 - me.x) > 760 || Math.abs((w.y1 + w.y2) / 2 - me.y) > 760) continue;
      const faces = [
        { fx: w.x1, axis: 'x', lo: w.y1, hi: w.y2, img: (px, py) => [2 * w.x1 - px, py] },
        { fx: w.x2, axis: 'x', lo: w.y1, hi: w.y2, img: (px, py) => [2 * w.x2 - px, py] },
        { fx: w.y1, axis: 'y', lo: w.x1, hi: w.x2, img: (px, py) => [px, 2 * w.y1 - py] },
        { fx: w.y2, axis: 'y', lo: w.x1, hi: w.x2, img: (px, py) => [px, 2 * w.y2 - py] },
      ];
      for (const f of faces) {
        const im = f.img(e.x, e.y);
        // intersection of segment me->image with the face plane
        let bx, by;
        if (f.axis === 'x') {
          if ((me.x - f.fx) * (im[0] - f.fx) >= 0) continue; // same side
          const t = (f.fx - me.x) / (im[0] - me.x);
          by = me.y + (im[1] - me.y) * t; bx = f.fx;
          if (by < f.lo || by > f.hi) continue;
        } else {
          if ((me.y - f.fx) * (im[1] - f.fx) >= 0) continue;
          const t = (f.fx - me.y) / (im[1] - me.y);
          bx = me.x + (im[0] - me.x) * t; by = f.fx;
          if (bx < f.lo || bx > f.hi) continue;
        }
        const ang = Math.atan2(by - me.y, bx - me.x);
        if (laserBeamHit(me.x, me.y, ang, enemies)) return ang;
      }
    }
  }
  return null; // only verified firing solutions
}

// ==================== targeting ====================
// second-order intercept: extrapolate with velocity AND (clamped) acceleration,
// which tracks weaving/strafing targets far better than constant velocity
function leadShot(me, tx, ty, tvx, tvy, tax, tay, hitR) {
  let t = Math.hypot(tx - me.x, ty - me.y) / CFG.bullet.speed;
  let px = tx, py = ty;
  for (let i = 0; i < 3; i++) {
    const ta = Math.min(t, 0.5); // don't let the accel term run away on long flights
    px = tx + tvx * t + 0.5 * tax * ta * ta;
    py = ty + tvy * t + 0.5 * tay * ta * ta;
    t = Math.hypot(px - me.x, py - me.y) / CFG.bullet.speed;
  }
  const d = Math.hypot(px - me.x, py - me.y);
  if (d > CFG.bullet.speed * CFG.bullet.life * 0.75) return null;
  return { x: px, y: py, dist: d, angle: Math.atan2(py - me.y, px - me.x), tol: Math.atan2(hitR, Math.max(30, d)) };
}

function computeAim(state, enemies) {
  const me = state.me;
  const rapid = me.weapon && me.weapon.type === 'rapid';
  const triple = me.weapon && me.weapon.type === 'triple';
  const out = { fire: false, target: null, angle: null };
  const canFire = me.fireCooldown <= 1 / 60 + 1e-6 && (rapid || me.ammo >= 1);

  // priority 1: shoot down incoming enemy missiles
  let mBest = null, mD = 430;
  for (const m of state.missiles) {
    if (m.owner === MY_ID) continue;
    const d = Math.hypot(m.x - me.x, m.y - me.y);
    if (d < mD) { mD = d; mBest = m; }
  }
  if (mBest && canFire) {
    const sol = leadShot(me, mBest.x, mBest.y, mBest.vx, mBest.vy, 0, 0, 9);
    if (sol && Math.abs(normAngle(sol.angle - me.angle)) < sol.tol + 0.035 &&
        segClear(me.x + Math.cos(sol.angle) * 26, me.y + Math.sin(sol.angle) * 26, sol.x, sol.y, 4)) {
      out.fire = true; out.angle = sol.angle; return out;
    }
  }

  // priority 2: tank targets with lead prediction
  // enemies who fired in the last ~0.12s are inside their 0.25s cooldown: prime windows
  _justFired.clear();
  for (const b of state.bullets) {
    if (b.kind !== 'bullet') continue;
    if (CFG.bullet.life - b.timeLeft < 0.12) _justFired.add(b.owner);
  }
  const maxRange = rapid ? 850 : 660;
  let best = null, near = null;
  for (const e of enemies) {
    const tr = tracks.get(e.id);
    const sol = leadShot(me, e.x, e.y, tr ? tr.vx : 0, tr ? tr.vy : 0, tr ? tr.ax : 0, tr ? tr.ay : 0, 15);
    if (!sol || sol.dist > maxRange) continue;
    if (!segClear(me.x + Math.cos(sol.angle) * 26, me.y + Math.sin(sol.angle) * 26, sol.x, sol.y, 4)) continue;
    const err = Math.abs(normAngle(sol.angle - me.angle));
    let tol = sol.tol;
    if (triple) tol = Math.max(tol, 0.19);
    if (rapid) tol *= 1.3;
    if (err >= tol * 2.2) continue;
    if (!ownShotSafe(me, sol.angle)) continue; // the ricochet would come back at us
    if (triple && (!ownShotSafe(me, sol.angle + CFG.props.triple.spread) ||
                   !ownShotSafe(me, sol.angle - CFG.props.triple.spread))) continue; // side shots too
    // near-miss candidate: worth steadying ourselves for the shot
    if (!near || err / tol < near.err / near.tol) near = { e, sol, err, tol };
    if (err >= tol) continue;
    // shield discipline: don't trade shots with a shielded enemy unless we can follow up
    if (e.shield && !rapid && me.ammo < 3 && sol.dist > 200) continue;
    let score = (tol - err) * 120 - sol.dist * 0.02 + (e.shield ? -0.8 : 0);
    if (e.weapon === 'laser') score += 1.8;
    if (e.weapon === 'rapid') score += 1.5;
    if (e.weapon === 'triple') score += 1.0;
    const faceErr = Math.abs(normAngle(Math.atan2(me.y - e.y, me.x - e.x) - e.angle));
    if (faceErr > 1.2) score += 1.4;          // facing away: cannot retaliate instantly
    if (_justFired.has(e.id)) score += 1.6;   // inside fire cooldown: punish now
    if (!best || score > best.score) best = { e, sol, score };
  }
  if (best && canFire) { out.fire = true; out.target = best.e; out.angle = best.sol.angle; }
  else if (best) { out.target = best.e; out.angle = best.sol.angle; }
  if (near) { out.nearAngle = near.sol.angle; out.nearErr = near.err; out.nearTol = near.tol; out.target = out.target || near.e; }
  return out;
}

// ==================== prop usage ====================
function computeProp(state, enemies, aim, threat) {
  const me = state.me;
  const w = me.weapon;
  if (!w) return { useProp: false, wantAngle: null };
  const t = w.type;
  if (t === 'rapid' || t === 'triple' || t === 'shield') return { useProp: false, wantAngle: null };

  if (t === 'laser') {
    if (laserBeamHit(me.x, me.y, me.angle, enemies)) return { useProp: true, wantAngle: me.angle };
    // search a firing solution every few frames and steer toward it
    if (state.tick - laserCache.at >= 4) {
      laserCache = { at: state.tick, sol: enemies.length ? findLaserSolution(me, enemies) : null };
    }
    if (laserCache.sol != null) return { useProp: false, wantAngle: laserCache.sol };
    return { useProp: false, wantAngle: null };
  }

  if (t === 'homing') {
    let tgt = aim.target, bd = Infinity;
    if (!tgt) for (const e of enemies) { const d = Math.hypot(e.x - me.x, e.y - me.y); if (d < bd) { bd = d; tgt = e; } }
    if (tgt) {
      const ang = Math.atan2(tgt.y - me.y, tgt.x - me.x);
      if (Math.abs(normAngle(ang - me.angle)) < 0.4) return { useProp: true, wantAngle: null };
      return { useProp: false, wantAngle: null };
    }
    return { useProp: false, wantAngle: null };
  }

  if (t === 'frag') {
    let tgt = null, bd = Infinity;
    for (const e of enemies) { const d = Math.hypot(e.x - me.x, e.y - me.y); if (d < bd) { bd = d; tgt = e; } }
    if (tgt && bd < 250 && (bd > 130 || me.shield)) {
      const tr = tracks.get(tgt.id);
      const sol = leadShot(me, tgt.x, tgt.y, tr ? tr.vx : 0, tr ? tr.vy : 0, tr ? tr.ax : 0, tr ? tr.ay : 0, 10);
      if (sol && sol.dist < 235 && Math.abs(normAngle(sol.angle - me.angle)) < 0.12 &&
          segClear(me.x + Math.cos(sol.angle) * 26, me.y + Math.sin(sol.angle) * 26, sol.x, sol.y, 5)) {
        return { useProp: true, wantAngle: null };
      }
    }
    return { useProp: false, wantAngle: null };
  }

  if (t === 'mine') {
    let near = null, bd = Infinity;
    for (const e of enemies) { const d = Math.hypot(e.x - me.x, e.y - me.y); if (d < bd) { bd = d; near = e; } }
    if (near && bd < 300) {
      const tr = tracks.get(near.id);
      if (tr) {
        const ux = (me.x - near.x) / (bd || 1), uy = (me.y - near.y) / (bd || 1);
        const closing = tr.vx * ux + tr.vy * uy; // >0: moving toward me
        if (closing > 40) return { useProp: true, wantAngle: null };
      }
    }
    if (state.time > 28) return { useProp: true, wantAngle: null };
    return { useProp: false, wantAngle: null };
  }
  return { useProp: false, wantAngle: null };
}

// ==================== missile guidance ====================
function computeSteer(state, enemies) {
  let myM = null;
  for (const m of state.missiles) if (m.owner === MY_ID) { myM = m; break; }
  if (!myM || !enemies.length) return 0;
  let best = null, bd = Infinity;
  for (const e of enemies) { const d = Math.hypot(e.x - myM.x, e.y - myM.y); if (d < bd) { bd = d; best = e; } }
  if (!best) return 0;
  const tr = tracks.get(best.id);
  const tt = Math.min(bd / CFG.props.homing.speed, 0.6);
  const px = best.x + (tr ? tr.vx : 0) * tt + (tr ? 0.5 * tr.ax * tt * tt : 0);
  const py = best.y + (tr ? tr.vy : 0) * tt + (tr ? 0.5 * tr.ay * tt * tt : 0);
  const want = Math.atan2(py - myM.y, px - myM.x);
  return clamp(normAngle(want - myM.angle) * 2.6, -1, 1);
}

// ==================== movement ====================
function steerToward(me, wantAngle, speed) {
  const diff = normAngle(wantAngle - me.angle);
  const turn = clamp(diff * 3.4, -1, 1);
  const ad = Math.abs(diff);
  let move;
  if (ad < 0.5) move = 1;
  else if (ad < 1.15) move = 0.55;
  else if (aheadClear(me.x, me.y, me.angle + Math.PI, 58, 15)) move = -0.7; // reverse beats standing still
  else move = 0.2;
  return { move: move * speed, turn };
}

function computeMovement(state, enemies, goal, threat, propWantAngle, aim) {
  const me = state.me;
  const timeLeft = CFG.round.timeLimit - state.time;
  let wantAngle = null, speed = 1, ambushAngle = null;

  if (propWantAngle != null) {
    wantAngle = propWantAngle;
    speed = Math.abs(normAngle(propWantAngle - me.angle)) < 0.5 ? 0.35 : 0.8;
  } else if (goal.kind === 'item') {
    const key = 'i' + cellIdx(goal.x, goal.y);
    if (key !== pathGoal || !path.length || state.time >= repathAt) {
      const p = findPath(me.x, me.y, goal.x, goal.y);
      if (p) { path = p; pathGoal = key; repathAt = state.time + 0.8; }
    }
    wantAngle = followPath(me, threat);
    if (wantAngle == null) wantAngle = Math.atan2(goal.y - me.y, goal.x - me.x);
    wantAngle = weaveAngle(state, me, enemies, wantAngle);
  } else if (goal.kind === 'combat') {
    const t = goal.target;
    const dx = t.x - me.x, dy = t.y - me.y, d = Math.hypot(dx, dy) || 1;
    const ux = dx / d, uy = dy / d;
    // nearest enemy (even without LOS) governs our personal-space safety
    let near = t, nd = d;
    for (const e of enemies) {
      const ed = Math.hypot(e.x - me.x, e.y - me.y);
      if (ed < nd) { nd = ed; near = e; }
    }
    const nux = (near.x - me.x) / (nd || 1), nuy = (near.y - me.y) / (nd || 1);
    const los = segClear(me.x, me.y, t.x, t.y, 3);
    const endgame = timeLeft < 15;
    const aggressive = endgame || (me.shield && !t.shield);
    const crowd = Math.min(3, Math.max(0, enemies.length - 1));
    let dMin, dMax;
    if (enemies.length === 1) {
      // 1v1: squeeze the band as the clock runs down so the fight resolves before timeout
      const squeeze = clamp(1 - timeLeft / CFG.round.timeLimit, 0, 1);
      dMin = 150 - squeeze * 60;   // 150 -> 90
      dMax = 340 - squeeze * 140;  // 340 -> 200
      if (me.shield && !t.shield) { dMin = Math.min(dMin, 110); dMax = Math.min(dMax, 250); } // shield edge: force the trade
      if (timeLeft < 12) { dMin = 90; dMax = 210; }
    } else if (aggressive || (me.weapon && me.weapon.type === 'rapid')) {
      // rapid fire spends no ammo: close in and win the volume trade
      dMin = 110; dMax = 280;
    } else {
      dMin = 210 + crowd * 35; dMax = 440 + crowd * 45;
    }
    // never stay in the open crossfire of several enemies: back off until only one can see us
    let exposed = 0;
    if (enemies.length >= 2 && !aggressive) {
      for (const e of enemies) {
        const ed = Math.hypot(e.x - me.x, e.y - me.y);
        if (ed < 520 && segClear(e.x, e.y, me.x, me.y, 2)) exposed++;
      }
    }
    if (d > dMax) radialMode = 1;
    else if (d < dMin) radialMode = -1;
    if (nd < Math.max(170, dMin - 40)) radialMode = -1; // someone got too close, regardless of who it is
    if (exposed >= 2) radialMode = -1;
    // strafe timing: pick the side that is most perpendicular to every visible threat
    if (state.time >= strafeFlipAt) {
      const e1 = strafeExposure(me, enemies, -uy, ux);
      const e2 = strafeExposure(me, enemies, uy, -ux);
      if (e1 < e2 - 0.22) strafeSign = 1;
      else if (e2 < e1 - 0.22) strafeSign = -1;
      else strafeSign = Math.random() < 0.5 ? -strafeSign : strafeSign; // balanced: stay unpredictable
      strafeFlipAt = state.time + 0.5 + Math.random() * 0.7;
    }
    // don't strafe into walls
    const sx = -uy * strafeSign, sy = ux * strafeSign;
    if (!aheadClear(me.x, me.y, Math.atan2(sy, sx), 58, 15)) {
      strafeSign = -strafeSign;
      strafeFlipAt = state.time + 0.4 + Math.random() * 0.6;
    }
    const px = -uy * strafeSign, py = ux * strafeSign;
    let vx = px * 0.95 + ux * radialMode * 0.75;
    let vy = py * 0.95 + uy * radialMode * 0.75;
    // ambush awareness: an enemy we cannot see is close and closing — face them and
    // back away so we win the quick-draw the moment line of sight opens
    if (near !== t && nd < 330) {
      const ntr = tracks.get(near.id);
      const closing = ntr ? -(ntr.vx * nux + ntr.vy * nuy) : 0;
      if (closing > 30 || nd < 150) ambushAngle = Math.atan2(near.y - me.y, near.x - me.x);
    }
    if (!los) {
      // hunt via path; slow down near corners so we are never surprised point-blank
      const key = 'h' + cellIdx(t.x, t.y);
      if (key !== pathGoal || !path.length || state.time >= repathAt) {
        const p = findPath(me.x, me.y, t.x, t.y);
        if (p) { path = p; pathGoal = key; repathAt = state.time + 0.7; }
      }
      const wa = followPath(me, threat);
      if (wa != null) { vx = Math.cos(wa); vy = Math.sin(wa); }
      const wv = weaveAngle(state, me, enemies, Math.atan2(vy, vx));
      vx = Math.cos(wv); vy = Math.sin(wv);
      if (d < 300) speed = 0.6;
    } else {
      path = []; pathGoal = '';
    }
    const vn = Math.hypot(vx, vy) || 1;
    wantAngle = Math.atan2(vy / vn, vx / vn);
  } else {
    // roam: pick a cell away from enemies, wander
    if (roamCell < 0 || cellIdx(me.x, me.y) === roamCell || state.time > roamUntil || !path.length) {
      const n = cols * rows, cand = [];
      for (let i = 0; i < n; i++) {
        let ok = true;
        for (const e of enemies) if (routeDist(me.x, me.y, centers[i].x, centers[i].y) < 2.2 * cell) { ok = false; break; }
        if (ok) cand.push(i);
      }
      roamCell = cand.length ? cand[(Math.random() * cand.length) | 0] : (Math.random() * n) | 0;
      roamUntil = state.time + 5;
      const p = findPath(me.x, me.y, centers[roamCell].x, centers[roamCell].y);
      path = p || []; pathGoal = 'r' + roamCell;
    }
    wantAngle = followPath(me, threat);
    if (wantAngle == null) { roamCell = -1; wantAngle = me.angle; }
    wantAngle = weaveAngle(state, me, enemies, wantAngle);
    speed = 0.9;
  }

  // blend threat avoidance, gated by time-to-impact:
  // imminent hits get a full dodge; distant ones only bias us while we keep fighting
  if (threat.mag > 0.05) {
    let k;
    if (threat.tMin < 0.85) k = 1;
    else if (propWantAngle != null) k = 0;   // prop aiming (laser) takes priority over soft threats
    else if (threat.tMin < 1.3) k = 0.3 * clamp(threat.mag, 0, 1);
    else k = 0.12 * clamp(threat.mag, 0, 1);
    if (k > 0) {
      const wx = Math.cos(wantAngle) * (1 - k) + threat.ax * k;
      const wy = Math.sin(wantAngle) * (1 - k) + threat.ay * k;
      wantAngle = Math.atan2(wy, wx);
      if (k >= 1 && threat.mag > 0.55) speed = 1;
    }
  }

  // firing window: a shot is almost lined up and the gun is nearly ready — steady briefly
  if (threat.tMin >= 0.85 && propWantAngle == null && ambushAngle == null &&
      aim.nearAngle != null && aim.nearErr < aim.nearTol * 2.0 &&
      me.fireCooldown < 0.13 && ((me.weapon && me.weapon.type === 'rapid') || me.ammo > 0)) {
    wantAngle = aim.nearAngle;
    if (speed > 0.4) speed = 0.4;
  }

  // never command a heading into a wall (prevents turn-jitter deaths)
  wantAngle = feasibleAngle(me, wantAngle);

  const st = steerToward(me, wantAngle, speed);

  // ambush override: face the close hidden threat, back away if there is room (and no mine behind us)
  if (ambushAngle != null) {
    const back = normAngle(ambushAngle + Math.PI);
    if (aheadClear(me.x, me.y, back, 60, 15) && !mineAlong(state, me.x, me.y, back, 140)) {
      st.turn = clamp(normAngle(ambushAngle - me.angle) * 3.4, -1, 1);
      st.move = -0.8;
    } else {
      // retreat blocked by wall or mine: sidestep while still facing the threat
      const s1 = normAngle(back + 0.9), s2 = normAngle(back - 0.9);
      const ok1 = aheadClear(me.x, me.y, s1, 55, 14) && !mineAlong(state, me.x, me.y, s1, 120);
      const esc = ok1 ? s1 : s2;
      st.turn = clamp(normAngle(esc - me.angle) * 3.4, -1, 1);
      st.move = 0.9;
    }
  }

  // last-resort: completely boxed in, creep-turn out
  if (st.move > 0 && !aheadClear(me.x, me.y, me.angle, 46, 13)) st.move = 0.2;

  // stuck detection
  if (Math.abs(st.move) > 0.3) {
    const moved = myPrev ? Math.hypot(me.x - myPrev.x, me.y - myPrev.y) : 1;
    if (moved < 0.6) stuckTicks++; else stuckTicks = 0;
    if (stuckTicks > 25) { stuckTicks = 0; path = []; pathGoal = ''; roamCell = -1; strafeSign = -strafeSign; }
  }
  return st;
}

// would a shot along ang bounce off a wall and come back at us (past the owner grace)?
function ownShotSafe(me, ang) {
  const sim = _sim;
  sim.x = me.x + Math.cos(ang) * 26; sim.y = me.y + Math.sin(ang) * 26;
  sim.vx = Math.cos(ang) * CFG.bullet.speed; sim.vy = Math.sin(ang) * CFG.bullet.speed;
  sim.r = CFG.bullet.radius;
  for (let i = 1; i <= 60; i++) { // 2 s of flight: most killer ricochets return within this
    stepBounce(sim, 1 / 30);
    if (i <= 8) continue; // inside the 0.25 s owner grace
    const dx = sim.x - me.x, dy = sim.y - me.y;
    if (dx * dx + dy * dy < 26 * 26) return false;
  }
  return true;
}

// true when a mine sits on (or next to) the ray segment from (x,y) along ang
function mineAlong(state, x, y, ang, dist) {
  const ca = Math.cos(ang), sa = Math.sin(ang);
  for (const m of state.mines) {
    const dx = m.x - x, dy = m.y - y;
    const t = clamp(dx * ca + dy * sa, 0, dist);
    const px = x + ca * t, py = y + sa * t;
    if (Math.hypot(m.x - px, m.y - py) < 46) return true;
  }
  return false;
}

// ==================== main ====================
function decide(state) {
  const t_start = PROF ? tnow() : 0;
  const me = state.me;
  if (!me.alive) return {};
  updateTracks(state);
  if (state.phase === 'countdown') { lastObs = state; return {}; }

  const enemies = [];
  for (const e of state.enemies) if (e.alive) enemies.push(e);

  let t0 = PROF ? tnow() : 0;
  const threat = analyzeThreats(state);
  if (PROF) tmark('threat', t0);
  t0 = PROF ? tnow() : 0;
  const goal = chooseGoal(state, enemies);
  if (PROF) tmark('goal', t0);
  t0 = PROF ? tnow() : 0;
  const aim = computeAim(state, enemies);
  if (PROF) tmark('aim', t0);
  t0 = PROF ? tnow() : 0;
  const prop = computeProp(state, enemies, aim, threat);
  if (PROF) tmark('prop', t0);
  t0 = PROF ? tnow() : 0;
  const mv = computeMovement(state, enemies, goal, threat, prop.wantAngle, aim);
  if (PROF) tmark('move', t0);
  t0 = PROF ? tnow() : 0;
  const steer = computeSteer(state, enemies);
  if (PROF) tmark('steer', t0);

  lastObs = state;
  if (PROF) tmark('total', t_start);
  return { move: mv.move, turn: mv.turn, fire: aim.fire, useProp: prop.useProp, steer };
}
