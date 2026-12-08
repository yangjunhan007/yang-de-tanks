// Gemini Hydrogen — Tank Arena AI Bot (V20, 225px Grand Quick-Draw, Bank-Muzzle Safety, Best-Proximity Frag & 10-Tank Hardening)
// APSP + Wall Clearance Field + Guided Cruise Missile (steer) + 2-Phase Rollout Dodging +
// Mirror-Reflection & 28-Ray 2-Bounce Bank Shots + 8-Ammo Pressure + No-Grace Shield Awareness

let R = null;
let M = null;
let WALLS = [];
let CELLS = [];
let COLS = 0;
let ROWS = 0;
let CELL = 110;
let HL = 21;
let HW = 12;
let MUZZLE = 25.5;
let B_SPEED = 290;
let B_RADIUS = 3.5;
let B_LIFE = 5.0;
let B_GRACE = 0.25;

// Precomputed navigation & geometry
let N_CELLS = 0;
let CELL_DIST = null;
let NEXT_HOP = null;
let CLEAR_GRID = null;
const CG_STEP = 10;
let CG_W = 0;
let CG_H = 0;
let CELL_OPEN_SIDES = null;

// Per-round dynamic tracking
const prevEnemies = new Map();
const enemyVel = new Map();
const enemySpd = new Map();
const enemyTurn = new Map();
const enemyAmmo = new Map();
const enemyLastFire = new Map();
const seenBullets = new Set();
let lastTime = 0;
let lastTargetId = -1;

const TAU = 6.283185307179586;
const PI = 3.141592653589793;

function normAngle(a) {
  a %= TAU;
  if (a > PI) a -= TAU;
  else if (a <= -PI) a += TAU;
  return a;
}

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function rayRect(ox, oy, dx, dy, x1, y1, x2, y2) {
  if (dx === 0 && dy === 0) return null;
  let tmin = -1e18, tmax = 1e18, nx = 0, ny = 0;
  if (dx === 0) {
    if (ox < x1 || ox > x2) return null;
  } else {
    const inv = 1 / dx;
    let ta = (x1 - ox) * inv, tb = (x2 - ox) * inv, n = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = n; ny = 0; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return null;
  }
  if (dy === 0) {
    if (oy < y1 || oy > y2) return null;
  } else {
    const inv = 1 / dy;
    let ta = (y1 - oy) * inv, tb = (y2 - oy) * inv, n = -1;
    if (ta > tb) { const s = ta; ta = tb; tb = s; n = 1; }
    if (ta > tmin) { tmin = ta; nx = 0; ny = n; }
    if (tb < tmax) tmax = tb;
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return { t: tmin, tmax, nx, ny };
}

function segmentClear(x1, y1, x2, y2, r) {
  const dx = x2 - x1, dy = y2 - y1;
  const minX = (x1 < x2 ? x1 : x2) - r, maxX = (x1 > x2 ? x1 : x2) + r;
  const minY = (y1 < y2 ? y1 : y2) - r, maxY = (y1 > y2 ? y1 : y2) + r;
  for (let i = 0; i < WALLS.length; i++) {
    const w = WALLS[i];
    if (w.x2 < minX || w.x1 > maxX || w.y2 < minY || w.y1 > maxY) continue;
    const h = rayRect(x1, y1, dx, dy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r);
    if (h && h.t <= 1 && h.tmax >= 0) return false;
  }
  return true;
}

function distPointTank(px, py, tx, ty, ta, hl, hw) {
  const dx = px - tx, dy = py - ty;
  const cs = Math.cos(ta), sn = Math.sin(ta);
  const lx = dx * cs + dy * sn;
  const ly = -dx * sn + dy * cs;
  const ex = Math.max(Math.abs(lx) - hl, 0);
  const ey = Math.max(Math.abs(ly) - hw, 0);
  return Math.sqrt(ex * ex + ey * ey);
}

function circleHitsTank(px, py, r, tx, ty, ta, hl, hw) {
  const dx = px - tx, dy = py - ty;
  const cs = Math.cos(ta), sn = Math.sin(ta);
  const lx = dx * cs + dy * sn;
  const ly = -dx * sn + dy * cs;
  const ex = Math.max(Math.abs(lx) - hl, 0);
  const ey = Math.max(Math.abs(ly) - hw, 0);
  return ex * ex + ey * ey <= r * r;
}

function segHitsTank(x1, y1, x2, y2, tx, ty, ta, hl, hw, pad) {
  const cs = Math.cos(ta), sn = Math.sin(ta);
  const ax = (x1 - tx) * cs + (y1 - ty) * sn;
  const ay = -(x1 - tx) * sn + (y1 - ty) * cs;
  const bx = (x2 - tx) * cs + (y2 - ty) * sn;
  const by = -(x2 - tx) * sn + (y2 - ty) * cs;
  const h = rayRect(ax, ay, bx - ax, by - ay, -hl - pad, -hw - pad, hl + pad, hw + pad);
  if (!h) return Math.abs(ax) <= hl + pad && Math.abs(ay) <= hw + pad && ax === bx && ay === by;
  return h.t <= 1 && h.tmax >= 0;
}

function obbRectMTV(cx, cy, a, hl, hw, w) {
  const cs = Math.cos(a), sn = Math.sin(a);
  const rx = (w.x1 + w.x2) * 0.5, ry = (w.y1 + w.y2) * 0.5;
  const rhx = (w.x2 - w.x1) * 0.5, rhy = (w.y2 - w.y1) * 0.5;
  const dx = cx - rx, dy = cy - ry;
  const EPS = 1e-7;
  let best = 1e18, mx = 0, my = 0;

  let ov = rhx + Math.abs(cs) * hl + Math.abs(sn) * hw - Math.abs(dx);
  if (ov <= EPS) return null;
  best = ov; mx = dx >= 0 ? 1 : -1; my = 0;

  ov = rhy + Math.abs(sn) * hl + Math.abs(cs) * hw - Math.abs(dy);
  if (ov <= EPS) return null;
  if (ov < best) { best = ov; mx = 0; my = dy >= 0 ? 1 : -1; }

  const du = dx * cs + dy * sn;
  ov = hl + Math.abs(cs) * rhx + Math.abs(sn) * rhy - Math.abs(du);
  if (ov <= EPS) return null;
  if (ov < best) { best = ov; mx = du >= 0 ? cs : -cs; my = du >= 0 ? sn : -sn; }

  const dv = -dx * sn + dy * cs;
  ov = hw + Math.abs(sn) * rhx + Math.abs(cs) * rhy - Math.abs(dv);
  if (ov <= EPS) return null;
  if (ov < best) { best = ov; mx = dv >= 0 ? -sn : sn; my = dv >= 0 ? cs : -cs; }

  return { x: mx * best, y: my * best };
}

function pushTankWalls(t, nearbyWalls) {
  for (let k = 0; k < 3; k++) {
    let moved = false;
    for (let i = 0; i < nearbyWalls.length; i++) {
      const p = obbRectMTV(t.x, t.y, t.a, HL, HW, nearbyWalls[i]);
      if (p) { t.x += p.x; t.y += p.y; moved = true; }
    }
    if (!moved) break;
  }
}

function pushPointOutWalls(p, r) {
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < WALLS.length; i++) {
      const w = WALLS[i];
      const cx = clamp(p.x, w.x1, w.x2), cy = clamp(p.y, w.y1, w.y2);
      const dx = p.x - cx, dy = p.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 < r * r) {
        if (d2 > 1e-9) {
          const d = Math.sqrt(d2);
          p.x += (dx / d) * (r - d);
          p.y += (dy / d) * (r - d);
        } else {
          p.x = w.x1 - r;
        }
      }
    }
  }
}

function expelCircle(b) {
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < WALLS.length; i++) {
      const w = WALLS[i];
      const x1 = w.x1 - b.r, y1 = w.y1 - b.r, x2 = w.x2 + b.r, y2 = w.y2 + b.r;
      if (b.x > x1 && b.x < x2 && b.y > y1 && b.y < y2) {
        const dl = b.x - x1, dr = x2 - b.x, du = b.y - y1, dd = y2 - b.y;
        const m = Math.min(dl, dr, du, dd);
        if (m === dl) { b.x = x1 - 1e-3; if (b.vx > 0) b.vx = -b.vx; }
        else if (m === dr) { b.x = x2 + 1e-3; if (b.vx < 0) b.vx = -b.vx; }
        else if (m === du) { b.y = y1 - 1e-3; if (b.vy > 0) b.vy = -b.vy; }
        else { b.y = y2 + 1e-3; if (b.vy < 0) b.vy = -b.vy; }
      }
    }
  }
}

function moveBouncing(b, dt) {
  expelCircle(b);
  let rem = dt;
  for (let iter = 0; iter < 5 && rem > 1e-9; iter++) {
    const dx = b.vx * rem, dy = b.vy * rem;
    let best = null;
    const r = b.r;
    const minX = (dx >= 0 ? b.x : b.x + dx) - r, maxX = (dx >= 0 ? b.x + dx : b.x) + r;
    const minY = (dy >= 0 ? b.y : b.y + dy) - r, maxY = (dy >= 0 ? b.y + dy : b.y) + r;
    for (let i = 0; i < WALLS.length; i++) {
      const w = WALLS[i];
      if (w.x2 < minX || w.x1 > maxX || w.y2 < minY || w.y1 > maxY) continue;
      const h = rayRect(b.x, b.y, dx, dy, w.x1 - r, w.y1 - r, w.x2 + r, w.y2 + r);
      if (h && h.t >= 0 && h.t <= 1 && (!best || h.t < best.t)) best = h;
    }
    if (!best) { b.x += dx; b.y += dy; break; }
    b.x += dx * best.t; b.y += dy * best.t;
    if (best.nx !== 0) b.vx = -b.vx;
    if (best.ny !== 0) b.vy = -b.vy;
    b.x += best.nx * 1e-3; b.y += best.ny * 1e-3;
    rem *= (1 - best.t);
  }
}

function cellIdx(x, y) {
  const c = clamp(Math.floor(x / CELL), 0, COLS - 1);
  const r = clamp(Math.floor(y / CELL), 0, ROWS - 1);
  return r * COLS + c;
}

function getClearance(x, y) {
  const gx = clamp(Math.round(x / CG_STEP), 0, CG_W - 1);
  const gy = clamp(Math.round(y / CG_STEP), 0, CG_H - 1);
  return CLEAR_GRID[gy * CG_W + gx];
}

function init(info) {
  R = info.rules;
  M = info.map;
  WALLS = M.walls;
  CELLS = M.cells;
  COLS = M.cols;
  ROWS = M.rows;
  CELL = M.cell;
  HL = R.tank.length * 0.5;
  HW = R.tank.width * 0.5;
  B_SPEED = R.bullet.speed;
  B_RADIUS = R.bullet.radius;
  B_LIFE = R.bullet.life;
  B_GRACE = R.bullet.ownerImmunity;
  MUZZLE = HL + B_RADIUS + 1;

  N_CELLS = COLS * ROWS;
  CELL_DIST = new Int16Array(N_CELLS * N_CELLS);
  NEXT_HOP = new Int16Array(N_CELLS * N_CELLS);
  CELL_DIST.fill(9999);
  NEXT_HOP.fill(-1);
  CELL_OPEN_SIDES = new Uint8Array(N_CELLS);

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const cl = CELLS[r][c];
      CELL_OPEN_SIDES[r * COLS + c] = (!cl.n ? 1 : 0) + (!cl.e ? 1 : 0) + (!cl.s ? 1 : 0) + (!cl.w ? 1 : 0);
    }
  }

  const q = new Int16Array(N_CELLS);
  for (let s = 0; s < N_CELLS; s++) {
    const off = s * N_CELLS;
    CELL_DIST[off + s] = 0;
    NEXT_HOP[off + s] = s;
    let head = 0, tail = 0;
    q[tail++] = s;
    while (head < tail) {
      const cur = q[head++];
      const c = cur % COLS, r = (cur - c) / COLS;
      const cl = CELLS[r][c];
      const dNext = CELL_DIST[off + cur] + 1;
      const tryAdd = (nb) => {
        if (CELL_DIST[off + nb] === 9999) {
          CELL_DIST[off + nb] = dNext;
          NEXT_HOP[off + nb] = (cur === s) ? nb : NEXT_HOP[off + cur];
          q[tail++] = nb;
        }
      };
      if (!cl.e && c + 1 < COLS) tryAdd(cur + 1);
      if (!cl.s && r + 1 < ROWS) tryAdd(cur + COLS);
      if (!cl.w && c > 0) tryAdd(cur - 1);
      if (!cl.n && r > 0) tryAdd(cur - COLS);
    }
  }

  CG_W = Math.ceil(M.width / CG_STEP) + 1;
  CG_H = Math.ceil(M.height / CG_STEP) + 1;
  CLEAR_GRID = new Float32Array(CG_W * CG_H);
  for (let gy = 0; gy < CG_H; gy++) {
    const py = gy * CG_STEP;
    for (let gx = 0; gx < CG_W; gx++) {
      const px = gx * CG_STEP;
      let md = 1e9;
      for (let i = 0; i < WALLS.length; i++) {
        const w = WALLS[i];
        const cx = clamp(px, w.x1, w.x2);
        const cy = clamp(py, w.y1, w.y2);
        const d = Math.hypot(px - cx, py - cy);
        if (d < md) md = d;
      }
      CLEAR_GRID[gy * CG_W + gx] = md;
    }
  }

  prevEnemies.clear();
  enemyVel.clear();
  enemySpd.clear();
  enemyTurn.clear();
  enemyAmmo.clear();
  enemyLastFire.clear();
  seenBullets.clear();
  lastTime = 0;
  lastTargetId = -1;
}

function updateTracking(state) {
  const dt = Math.max(1 / 60, state.time - lastTime);
  lastTime = state.time;

  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (!enemyAmmo.has(e.id)) enemyAmmo.set(e.id, { count: R.ammo.max, regen: 0 });
    if (!e.alive) {
      prevEnemies.delete(e.id);
      enemyVel.set(e.id, { vx: 0, vy: 0 });
      continue;
    }
    const prev = prevEnemies.get(e.id);
    if (prev && state.phase === 'fight') {
      const vx = (e.x - prev.x) / dt;
      const vy = (e.y - prev.y) / dt;
      const old = enemyVel.get(e.id) || { vx: 0, vy: 0 };
      enemyVel.set(e.id, { vx: old.vx * 0.25 + vx * 0.75, vy: old.vy * 0.25 + vy * 0.75 });
    } else {
      enemyVel.set(e.id, { vx: 0, vy: 0 });
    }
    prevEnemies.set(e.id, { x: e.x, y: e.y, angle: e.angle });

    const ea = enemyAmmo.get(e.id);
    if (ea.count < R.ammo.max) {
      ea.regen -= dt;
      if (ea.regen <= 0) {
        ea.count++;
        ea.regen = ea.count < R.ammo.max ? ea.regen + R.ammo.regenSeconds : 0;
      }
    }
  }

  for (let i = 0; i < state.bullets.length; i++) {
    const b = state.bullets[i];
    if (!seenBullets.has(b.id)) {
      seenBullets.add(b.id);
      if (b.owner !== state.me.id && b.kind === 'bullet') {
        const ea = enemyAmmo.get(b.owner);
        const ownerEnemy = state.enemies.find((e) => e.id === b.owner);
        enemyLastFire.set(b.owner, state.time);
        if (ea && (!ownerEnemy || ownerEnemy.weapon !== 'rapid')) {
          if (ea.count >= R.ammo.max) ea.regen = R.ammo.regenSeconds;
          ea.count = Math.max(0, ea.count - 1);
        }
      }
    }
  }
}

function isShotSafe(x, y, ang, curMove, curTurn, isFrag) {
  const speed = isFrag ? R.props.frag.speed : B_SPEED;
  const rad = isFrag ? R.props.frag.radius : B_RADIUS;
  const grace = isFrag ? R.props.frag.pieceGrace : B_GRACE;
  const muzzle = HL + rad + 1;
  const b = { x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, r: rad };
  moveBouncing(b, muzzle / speed);

  const sp = curMove >= 0 ? R.tank.maxSpeed : R.tank.maxReverseSpeed;
  let tx = x, ty = y, ta = ang;
  const stepDt = 2 / 60;
  const maxSteps = isFrag ? 30 : 22;
  for (let k = 1; k <= maxSteps; k++) {
    const tAge = muzzle / speed + k * stepDt;
    moveBouncing(b, stepDt);
    ta = normAngle(ta + curTurn * R.tank.maxTurnRate * stepDt);
    tx += Math.cos(ta) * curMove * sp * stepDt;
    ty += Math.sin(ta) * curMove * sp * stepDt;
    if (tAge >= grace - 0.04) {
      if (circleHitsTank(b.x, b.y, b.r + 3, tx, ty, ta, HL, HW)) return false;
    }
  }
  return true;
}

function traceShot(ox, oy, ang, maxBounces, enemies, meId, pad) {
  let x = ox, y = oy, dx = Math.cos(ang), dy = Math.sin(ang);
  const hits = [];
  let totalDist = 0;
  for (let seg = 0; seg <= maxBounces; seg++) {
    let best = null;
    for (let i = 0; i < WALLS.length; i++) {
      const w = WALLS[i];
      const h = rayRect(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2);
      if (h && h.t >= 0 && (!best || h.t < best.t)) best = h;
    }
    if (!best) break;
    const ex = x + dx * best.t, ey = y + dy * best.t;
    for (let j = 0; j < enemies.length; j++) {
      const e = enemies[j];
      if (!e.alive || e.id === meId) continue;
      if (segHitsTank(x, y, ex, ey, e.x, e.y, e.angle, HL, HW, pad)) {
        if (!hits.includes(e.id)) hits.push(e.id);
      }
    }
    totalDist += best.t;
    if (hits.length && maxBounces < 4) return { hits, dist: totalDist, seg };
    if (best.nx !== 0) dx = -dx; else dy = -dy;
    x = ex + best.nx * 1e-3;
    y = ey + best.ny * 1e-3;
  }
  return { hits, dist: totalDist, seg: maxBounces };
}

function findMirrorBankAngles(ox, oy, ex, ey, padRadius) {
  const out = [];
  const minX = Math.min(ox, ex) - 240, maxX = Math.max(ox, ex) + 240;
  const minY = Math.min(oy, ey) - 240, maxY = Math.max(oy, ey) + 240;
  for (let i = 0; i < WALLS.length; i++) {
    const w = WALLS[i];
    if (w.x2 < minX || w.x1 > maxX || w.y2 < minY || w.y1 > maxY) continue;
    if (oy < w.y1 && ey < w.y1) out.push(Math.atan2(2 * (w.y1 - padRadius) - ey - oy, ex - ox));
    else if (oy > w.y2 && ey > w.y2) out.push(Math.atan2(2 * (w.y2 + padRadius) - ey - oy, ex - ox));
    if (ox < w.x1 && ex < w.x1) out.push(Math.atan2(ey - oy, 2 * (w.x1 - padRadius) - ex - ox));
    else if (ox > w.x2 && ex > w.x2) out.push(Math.atan2(ey - oy, 2 * (w.x2 + padRadius) - ex - ox));
  }
  return out;
}

const H_STEPS = 22;
const STEP_DT = 2 / 60;

function simulateThreats(state) {
  const me = state.me;
  const bulletPaths = [];
  const bRadii = [];
  let closestBullet = null;

  const nearBullets = [];
  for (let i = 0; i < state.bullets.length; i++) {
    const b = state.bullets[i];
    const d = Math.hypot(b.x - me.x, b.y - me.y);
    if (d <= 350) nearBullets.push({ b, d });
  }
  if (nearBullets.length > 20) {
    nearBullets.sort((a, c) => a.d - c.d);
    nearBullets.length = 20;
  }
  if (nearBullets.length > 0) {
    let minD = 1e9;
    for (let i = 0; i < nearBullets.length; i++) {
      if (nearBullets[i].d < minD) { minD = nearBullets[i].d; closestBullet = nearBullets[i].b; }
    }
  }

  for (let i = 0; i < nearBullets.length; i++) {
    const b = nearBullets[i].b;
    const lifeTotal = b.kind === 'frag' ? R.props.frag.pieceLife : B_LIFE;
    const grace = b.kind === 'frag' ? R.props.frag.pieceGrace : B_GRACE;
    const age0 = lifeTotal - b.timeLeft;
    const isMine = b.owner === me.id;

    const sim = { x: b.x, y: b.y, vx: b.vx, vy: b.vy, r: b.radius };
    const path = new Float32Array(H_STEPS * 3);
    for (let k = 0; k < H_STEPS; k++) {
      moveBouncing(sim, STEP_DT);
      const tFuture = (k + 1) * STEP_DT;
      const active = tFuture <= b.timeLeft && (!isMine || (age0 + tFuture >= grace - 0.04));
      path[k * 3] = sim.x;
      path[k * 3 + 1] = sim.y;
      path[k * 3 + 2] = active ? 1 : 0;
    }
    bulletPaths.push(path);
    bRadii.push(b.radius + 2.5);
  }

  const missilePaths = [];
  for (let i = 0; i < state.missiles.length; i++) {
    const m = state.missiles[i];
    if (m.owner === me.id) continue;
    const path = new Float32Array(H_STEPS * 3);
    let mx = m.x, my = m.y, ma = m.angle != null ? m.angle : Math.atan2(m.vy, m.vx);
    const mSpeed = R.props.homing.speed;
    const mTurn = R.props.homing.turnRate;
    for (let k = 0; k < H_STEPS; k++) {
      const want = Math.atan2(me.y - my, me.x - mx);
      const diff = normAngle(want - ma);
      const step = mTurn * STEP_DT;
      ma = normAngle(ma + clamp(diff, -step, step));
      const nx = mx + Math.cos(ma) * mSpeed * STEP_DT;
      const ny = my + Math.sin(ma) * mSpeed * STEP_DT;
      if (!segmentClear(mx, my, nx, ny, 3)) {
        const pTmp = { x: nx, y: ny };
        pushPointOutWalls(pTmp, 5);
        mx = pTmp.x; my = pTmp.y;
      } else {
        mx = nx; my = ny;
      }
      path[k * 3] = mx;
      path[k * 3 + 1] = my;
      path[k * 3 + 2] = ((k + 1) * STEP_DT <= m.timeLeft) ? 1 : 0;
    }
    missilePaths.push(path);
  }

  const bombHazards = [];
  for (let i = 0; i < state.bombs.length; i++) {
    const b = state.bombs[i];
    const sim = { x: b.x, y: b.y, vx: b.vx, vy: b.vy, r: R.props.frag.radius };
    const stepsToBoom = Math.ceil(b.fuseLeft / STEP_DT);
    for (let k = 0; k < Math.min(stepsToBoom, H_STEPS); k++) moveBouncing(sim, STEP_DT);
    if (b.fuseLeft < 0.9) bombHazards.push({ x: sim.x, y: sim.y, boomAt: b.fuseLeft, isMine: b.owner === me.id });
  }

  const mineHazards = [];
  for (let i = 0; i < state.mines.length; i++) {
    const m = state.mines[i];
    if (m.armed || m.timeLeft < R.props.mine.life - R.props.mine.arm + 0.6) {
      mineHazards.push({ x: m.x, y: m.y, trigger: R.props.mine.trigger + 6 });
    }
  }

  const aimLines = [];
  const losEnemies = [];
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (!e.alive) continue;
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < 400 && segmentClear(e.x, e.y, me.x, me.y, 2)) {
      if (d < 320) losEnemies.push(e);
      const toMe = Math.atan2(me.y - e.y, me.x - e.x);
      const ad = Math.abs(normAngle(toMe - e.angle));
      if (ad < 0.4) {
        aimLines.push({ x: e.x, y: e.y, dx: Math.cos(e.angle), dy: Math.sin(e.angle), dist: d, wt: e.weapon === 'laser' ? 30 : 16 });
        const ea = enemyAmmo.get(e.id);
        const eHasAmmo = !ea || ea.count >= 1 || e.weapon === 'rapid';
        const lf = enemyLastFire.get(e.id);
        const eReady = e.weapon === 'rapid' || lf == null || (state.time - lf >= 0.21);
        const vDist = COLS >= 10 ? 240 : 165;
        const vAng = COLS >= 10 ? 0.22 : 0.14;
        if (d < vDist && ad < vAng && eHasAmmo && eReady && bulletPaths.length < 22) {
          const vSim = { x: e.x + Math.cos(e.angle) * MUZZLE, y: e.y + Math.sin(e.angle) * MUZZLE, vx: Math.cos(e.angle) * B_SPEED, vy: Math.sin(e.angle) * B_SPEED, r: B_RADIUS };
          const vPath = new Float32Array(H_STEPS * 3);
          for (let k = 0; k < H_STEPS; k++) {
            moveBouncing(vSim, STEP_DT);
            vPath[k * 3] = vSim.x; vPath[k * 3 + 1] = vSim.y; vPath[k * 3 + 2] = 1;
          }
          bulletPaths.push(vPath);
          bRadii.push(B_RADIUS + 1.5);
        }
      }
    }
  }

  return { bulletPaths, bRadii, missilePaths, bombHazards, mineHazards, aimLines, losEnemies, closestBullet };
}

function getSmartWaypoint(ox, oy, targetX, targetY, rad) {
  if (segmentClear(ox, oy, targetX, targetY, rad)) return { x: targetX, y: targetY };
  const sIdx = cellIdx(ox, oy);
  const tIdx = cellIdx(targetX, targetY);
  if (sIdx === tIdx) return { x: targetX, y: targetY };

  let cur = sIdx;
  let bestWp = null;
  for (let step = 0; step < 5; step++) {
    const nxt = NEXT_HOP[cur * N_CELLS + tIdx];
    if (nxt < 0 || nxt === cur) break;
    const nc = nxt % COLS, nr = (nxt - nc) / COLS;
    const wx = (nc + 0.5) * CELL, wy = (nr + 0.5) * CELL;
    if (segmentClear(ox, oy, wx, wy, rad)) bestWp = { x: wx, y: wy };
    else if (bestWp) break;
    cur = nxt;
    if (cur === tIdx) {
      if (segmentClear(ox, oy, targetX, targetY, rad)) bestWp = { x: targetX, y: targetY };
      break;
    }
  }
  if (bestWp) return bestWp;

  const nxt = NEXT_HOP[sIdx * N_CELLS + tIdx];
  if (nxt >= 0) {
    const nc = nxt % COLS, nr = (nxt - nc) / COLS;
    return { x: (nc + 0.5) * CELL, y: (nr + 0.5) * CELL };
  }
  return { x: targetX, y: targetY };
}

function chooseGoal(state, alive) {
  const me = state.me;
  const myCell = cellIdx(me.x, me.y);

  const tierVal = { laser: 130, triple: 122, rapid: 112, homing: 110, frag: 80, mine: 50 };
  const curW = me.weapon;
  const curTier = curW ? ((curW.timeLeft != null && curW.timeLeft < 2.2) ? 40 : (tierVal[curW.type] || 0)) : 0;

  let bestItem = null, bestItemScore = -1e9;
  for (let i = 0; i < state.items.length; i++) {
    const it = state.items[i];
    let val = 0;
    if (it.type === 'shield') {
      val = me.shield ? 0 : (me.ammo <= 3 ? 136 : 128);
    } else {
      const iv = tierVal[it.type] || 50;
      if (curTier > 0 && iv <= curTier) continue;
      val = iv;
    }
    if (val <= 10) continue;
    if (state.mines.some((m) => m.armed && Math.hypot(m.x - it.x, m.y - it.y) < 42)) continue;

    const itCell = cellIdx(it.x, it.y);
    const cDist = CELL_DIST[myCell * N_CELLS + itCell];
    const travelTime = (cDist * CELL) / R.tank.maxSpeed;
    if (travelTime > it.timeLeft - 0.5) continue;

    let enemyCloser = false, enemyOnIt = false;
    const myItDist = Math.hypot(it.x - me.x, it.y - me.y);
    for (let j = 0; j < alive.length; j++) {
      const e = alive[j];
      if (Math.hypot(e.x - it.x, e.y - it.y) < 75 && myItDist > 155) { enemyOnIt = true; break; }
      if (CELL_DIST[cellIdx(e.x, e.y) * N_CELLS + itCell] + 1 < cDist) { enemyCloser = true; }
    }
    if (enemyOnIt) continue;
    const score = val - travelTime * 14 - (enemyCloser ? 28 : 0);
    if (score > bestItemScore) { bestItemScore = score; bestItem = it; }
  }

  let bestEnemy = null, bestEnemyScore = -1e9;
  for (let i = 0; i < alive.length; i++) {
    const e = alive[i];
    const eCell = cellIdx(e.x, e.y);
    const cDist = CELL_DIST[myCell * N_CELLS + eCell];
    const ea = enemyAmmo.get(e.id);
    const lowAmmoBonus = ea && ea.count <= 2 ? 38 : 0;
    const noShieldBonus = !e.shield ? 22 : 0;
    const hystBonus = (e.id === lastTargetId) ? 20 : 0;
    let crowd = 0;
    if (alive.length >= 3) {
      const cRad = COLS >= 10 ? 230 : 180;
      for (let j = 0; j < alive.length; j++) {
        if (i !== j && Math.hypot(alive[j].x - e.x, alive[j].y - e.y) < cRad) crowd++;
      }
    }
    const finishBonus = (!e.shield && ea && ea.count <= 2) ? 24 : 0;
    const score = 200 - cDist * 28 + lowAmmoBonus + noShieldBonus + finishBonus + hystBonus - crowd * 22;
    if (score > bestEnemyScore) { bestEnemyScore = score; bestEnemy = e; }
  }

  if (bestItem && bestItemScore > 30 && (!bestEnemy || Math.hypot(bestEnemy.x - me.x, bestEnemy.y - me.y) > (bestItem.type === 'shield' ? 95 : 140))) {
    return { x: bestItem.x, y: bestItem.y, type: 'item', target: bestItem };
  }
  if (bestEnemy) {
    lastTargetId = bestEnemy.id;
    const distE = Math.hypot(bestEnemy.x - me.x, bestEnemy.y - me.y);
    const hasRapid = me.weapon && me.weapon.type === 'rapid';
    if (me.ammo === 0 && !hasRapid && !me.weapon && distE < 220) {
      const mc = myCell % COLS, mr = (myCell - mc) / COLS;
      const cl = CELLS[mr][mc];
      const eCell = cellIdx(bestEnemy.x, bestEnemy.y);
      const nbs = [];
      if (!cl.e && mc + 1 < COLS) nbs.push(myCell + 1);
      if (!cl.s && mr + 1 < ROWS) nbs.push(myCell + COLS);
      if (!cl.w && mc > 0) nbs.push(myCell - 1);
      if (!cl.n && mr > 0) nbs.push(myCell - COLS);
      let bestKite = myCell, bestKiteScore = -1e9;
      for (let ni = 0; ni < nbs.length; ni++) {
        const nb = nbs[ni];
        const ks = CELL_DIST[nb * N_CELLS + eCell] * 10 + CELL_OPEN_SIDES[nb] * 3;
        if (ks > bestKiteScore) { bestKiteScore = ks; bestKite = nb; }
      }
      const kc = bestKite % COLS, kr = (bestKite - kc) / COLS;
      return { x: (kc + 0.5) * CELL, y: (kr + 0.5) * CELL, type: 'kite', target: bestEnemy };
    }
    return { x: bestEnemy.x, y: bestEnemy.y, type: 'enemy', target: bestEnemy };
  }
  return { x: M.width * 0.5, y: M.height * 0.5, type: 'center', target: null };
}

function chooseMovement(state, threats, goal, aimPlan) {
  const me = state.me;
  const skipFarBankAim = aimPlan.mode === 'bank' && aimPlan.dist > 380 && me.ammo < 6 && Math.abs(normAngle(aimPlan.aimAngle - me.angle)) > 0.7;
  const desiredAimAngle = skipFarBankAim ? null : aimPlan.aimAngle;
  const wp = getSmartWaypoint(me.x, me.y, goal.x, goal.y, 19);
  const toWp = Math.atan2(wp.y - me.y, wp.x - me.x);
  const diffWp = normAngle(toWp - me.angle);

  const nearbyWalls = [];
  for (let i = 0; i < WALLS.length; i++) {
    const w = WALLS[i];
    if (w.x2 >= me.x - 160 && w.x1 <= me.x + 160 && w.y2 >= me.y - 160 && w.y1 <= me.y + 160) nearbyWalls.push(w);
  }

  const candidates = [];
  const addCand = (m, t, t2, sw) => candidates.push({
    move: m,
    turn: clamp(t, -1, 1),
    turn2: t2 == null ? clamp(t, -1, 1) : clamp(t2, -1, 1),
    sw: sw || 6,
  });

  addCand(Math.abs(diffWp) > 1.25 ? 0.25 : 1, diffWp * 3.0);
  if (Math.abs(diffWp) > 1.8) {
    addCand(0, diffWp >= 0 ? 1 : -1);
  }
  if (desiredAimAngle !== null) {
    const aimDiff = normAngle(desiredAimAngle - me.angle);
    addCand(0.85, aimDiff * 3.5);
    addCand(0, aimDiff * 4.0);
    addCand(-0.75, aimDiff * 3.5);
  }

  if (threats.closestBullet) {
    const cb = threats.closestBullet;
    const p1 = Math.atan2(cb.vx, -cb.vy);
    const p2 = Math.atan2(-cb.vx, cb.vy);
    for (const pa of [p1, p2]) {
      const dFwd = normAngle(pa - me.angle);
      const dRev = normAngle(pa - normAngle(me.angle + PI));
      if (Math.abs(dFwd) <= Math.abs(dRev)) addCand(1, dFwd * 3.2, 0, 7);
      else addCand(-1, dRev * 3.2, 0, 7);
    }
  }

  addCand(0, 0);
  addCand(1, 0); addCand(1, 1); addCand(1, -1); addCand(1, 0.5); addCand(1, -0.5);
  addCand(0.5, 1); addCand(0.5, -1); addCand(0, 1); addCand(0, -1);
  addCand(-1, 0); addCand(-1, 1); addCand(-1, -1); addCand(-0.6, 0.5); addCand(-0.6, -0.5);

  addCand(1, 1, 0, 6); addCand(1, -1, 0, 6);
  addCand(1, 1, 0, 9); addCand(1, -1, 0, 9);
  addCand(-1, 1, 0, 6); addCand(-1, -1, 0, 6);
  addCand(1, 0.5, 0, 6); addCand(1, -0.5, 0, 6);

  const distGoal0 = Math.hypot(wp.x - me.x, wp.y - me.y);
  let inDuel = false;
  if (goal.type === 'enemy' && goal.target &&
    Math.hypot(goal.target.x - me.x, goal.target.y - me.y) < 200 &&
    segmentClear(me.x, me.y, goal.target.x, goal.target.y, 6)) {
    const e = goal.target;
    const toMe = Math.atan2(me.y - e.y, me.x - e.x);
    const eAimedAtMe = Math.abs(normAngle(toMe - e.angle)) < 0.75;
    const ea = enemyAmmo.get(e.id);
    const eHasAmmo = !ea || ea.count > 1 || e.weapon === 'rapid';
    if (eAimedAtMe && eHasAmmo) inDuel = true;
  }

  const readyDirect = aimPlan.mode === 'direct' && aimPlan.dist < (COLS < 10 ? 280 : 225) && me.fireCooldown <= 0.05 && (me.ammo >= 1 || (me.weapon && me.weapon.type === 'rapid'));
  const laserAimMult = aimPlan.mode === 'laser' ? 54 : (inDuel ? (readyDirect ? 44 : 34) : (readyDirect ? 42 : 20));
  const hitWeight = me.shield ? 70000 : 100000;

  let bestAct = candidates[0], bestScore = -1e18;

  for (let ci = 0; ci < candidates.length; ci++) {
    const act = candidates[ci];
    const sim = { x: me.x, y: me.y, a: me.angle };
    const sp = act.move >= 0 ? R.tank.maxSpeed : R.tank.maxReverseSpeed;

    let hitPenalty = 0, nearDanger = 0, minClear = 999;

    for (let k = 0; k < H_STEPS; k++) {
      const trn = k < act.sw ? act.turn : act.turn2;
      sim.a = normAngle(sim.a + trn * R.tank.maxTurnRate * STEP_DT);
      sim.x += Math.cos(sim.a) * act.move * sp * STEP_DT;
      sim.y += Math.sin(sim.a) * act.move * sp * STEP_DT;
      pushTankWalls(sim, nearbyWalls);

      for (let bi = 0; bi < threats.bulletPaths.length; bi++) {
        const bp = threats.bulletPaths[bi];
        if (bp[k * 3 + 2] === 0) continue;
        const br = threats.bRadii[bi];
        const d = distPointTank(bp[k * 3], bp[k * 3 + 1], sim.x, sim.y, sim.a, HL, HW);
        if (d <= br) hitPenalty += hitWeight - k * (hitWeight * 0.025);
        else if (d < br + 16) nearDanger += (br + 16 - d) * (H_STEPS - k) * 4;
      }

      for (let mi = 0; mi < threats.missilePaths.length; mi++) {
        const mp = threats.missilePaths[mi];
        if (mp[k * 3 + 2] === 0) continue;
        const d = distPointTank(mp[k * 3], mp[k * 3 + 1], sim.x, sim.y, sim.a, HL, HW);
        if (d <= R.props.homing.radius + 3) hitPenalty += hitWeight * 0.9 - k * 2000;
        else if (d < 30) nearDanger += (30 - d) * 15;
      }

      for (let mi = 0; mi < threats.mineHazards.length; mi++) {
        const mh = threats.mineHazards[mi];
        const d = distPointTank(mh.x, mh.y, sim.x, sim.y, sim.a, HL, HW);
        if (d <= mh.trigger) hitPenalty += 95000 - k * 2000;
        else if (d < mh.trigger + 20) nearDanger += (mh.trigger + 20 - d) * 18;
      }

      for (let bi = 0; bi < threats.bombHazards.length; bi++) {
        const bh = threats.bombHazards[bi];
        const tNow = (k + 1) * STEP_DT;
        if (tNow >= bh.boomAt && (!bh.isMine || tNow >= bh.boomAt + R.props.frag.pieceGrace)) {
          const d = Math.hypot(sim.x - bh.x, sim.y - bh.y);
          if (d < 130 && segmentClear(bh.x, bh.y, sim.x, sim.y, 2)) nearDanger += (130 - d) * 12;
        }
      }

      if (k === 4 || k === 8) {
        const cl = getClearance(sim.x, sim.y);
        if (cl < minClear) minClear = cl;
      }
    }

    for (let ai = 0; ai < threats.aimLines.length; ai++) {
      const al = threats.aimLines[ai];
      const vx = sim.x - al.x, vy = sim.y - al.y;
      const proj = vx * al.dx + vy * al.dy;
      if (proj > 0 && proj < al.dist + 40) {
        const perp = Math.abs(vx * al.dy - vy * al.dx);
        if (perp < 22) nearDanger += (22 - perp) * al.wt;
      }
    }

    const distGoalEnd = Math.hypot(wp.x - sim.x, wp.y - sim.y);
    const progress = inDuel ? 0 : (distGoal0 - distGoalEnd) * 2.2;
    const clearBonus = Math.min(minClear, 36) * 1.15 - (minClear < 16 ? (16 - minClear) * 3 : 0);
    const aimBonus = desiredAimAngle !== null
      ? (1 - Math.abs(normAngle(desiredAimAngle - sim.a)) / PI) * laserAimMult
      : 0;
    const inThreat = threats.bulletPaths.length > 0 || threats.missilePaths.length > 0 || threats.mineHazards.length > 0 || threats.aimLines.length > 0;
    const moveBonus = act.move > 0.5 ? 7 : act.move < -0.1 ? (inThreat ? 0 : -18) : (act.move === 0 ? -3 : 0);

    let crossfirePen = 0;
    if (threats.losEnemies.length >= 2) {
      let nLos = 0, a0 = 0, pincer = false;
      for (let li = 0; li < threats.losEnemies.length; li++) {
        const le = threats.losEnemies[li];
        if (Math.hypot(le.x - sim.x, le.y - sim.y) < 310 && segmentClear(le.x, le.y, sim.x, sim.y, 2)) {
          const ang = Math.atan2(le.y - sim.y, le.x - sim.x);
          if (nLos === 0) a0 = ang;
          else if (Math.abs(normAngle(ang - a0)) > 0.75) pincer = true;
          nLos++;
        }
      }
      if (nLos >= 2 && pincer) crossfirePen = (nLos - 1) * (COLS >= 10 ? (me.shield ? 35 : 65) : (me.shield ? 10 : 18));
    }
    const score = -hitPenalty - nearDanger - crossfirePen + progress + clearBonus + aimBonus + moveBonus;
    if (score > bestScore) { bestScore = score; bestAct = act; }
  }

  return bestAct;
}

function planAim(state, alive) {
  const me = state.me;
  if (!alive.length) return { aimAngle: null, mode: 'none', target: null, dist: 1e9 };

  const weapon = me.weapon ? me.weapon.type : null;

  // 1. Laser (4 bounces)
  if (weapon === 'laser') {
    const curTrace = traceShot(me.x, me.y, me.angle, R.props.laser.bounces, alive, me.id, -0.2);
    if (curTrace.hits.length > 0) return { aimAngle: me.angle, mode: 'laser', hits: curTrace.hits.length };
    let bestAng = null, bestHits = 0, bestTurn = 99;
    const testLaserAngle = (a) => {
      const tr = traceShot(me.x, me.y, a, R.props.laser.bounces, alive, me.id, -0.2);
      if (tr.hits.length > 0) {
        const td = Math.abs(normAngle(a - me.angle));
        if (tr.hits.length > bestHits || (tr.hits.length === bestHits && td < bestTurn)) {
          bestHits = tr.hits.length;
          bestAng = a;
          bestTurn = td;
        }
      }
    };
    for (let i = 0; i < alive.length; i++) {
      testLaserAngle(Math.atan2(alive[i].y - me.y, alive[i].x - me.x));
      const mAngs = findMirrorBankAngles(me.x, me.y, alive[i].x, alive[i].y, 0);
      for (let j = 0; j < mAngs.length; j++) testLaserAngle(mAngs[j]);
    }
    const lRays = state.enemies.length <= 4 ? 72 : 48;
    for (let i = 0; i < lRays; i++) testLaserAngle(-PI + (i * TAU) / lRays);
    if (bestAng !== null) return { aimAngle: bestAng, mode: 'laser', hits: bestHits };
  }

  // 2. Shoot down incoming homing missile
  for (let i = 0; i < state.missiles.length; i++) {
    const m = state.missiles[i];
    if (m.owner === me.id) continue;
    const d = Math.hypot(m.x - me.x, m.y - me.y);
    const towardMe = (me.x - m.x) * m.vx + (me.y - m.y) * m.vy > 0;
    if (d < 240 && (towardMe || d < 140) && segmentClear(me.x, me.y, m.x, m.y, 2)) {
      const leadT = d / B_SPEED;
      const ang = Math.atan2(m.y + m.vy * leadT * 0.5 - me.y, m.x + m.vx * leadT * 0.5 - me.x);
      return { aimAngle: ang, mode: 'missile', dist: d };
    }
  }

  // 3. Direct LoS lead target (gentle priority for unshielded / aligned)
  let bestDirect = null, bestDist = 1e9, bestKey = 1e9;
  for (let i = 0; i < alive.length; i++) {
    const e = alive[i];
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (segmentClear(me.x, me.y, e.x, e.y, B_RADIUS)) {
      const ang = Math.atan2(e.y - me.y, e.x - me.x);
      const aligned = Math.abs(normAngle(ang - me.angle)) < 0.22 ? 20 : 0;
      const noSh = !e.shield ? 24 : 0;
      const key = d - aligned - noSh;
      if (key < bestKey) {
        bestKey = key;
        bestDist = d;
        bestDirect = e;
      }
    }
  }
  if (bestDirect) {
    const vel = enemyVel.get(bestDirect.id) || { vx: 0, vy: 0 };
    const eSpd = enemySpd.get(bestDirect.id);
    const eTrn = enemyTurn.get(bestDirect.id) || 0;
    let leadScale = bestDist < 170 ? 0.92 : (bestDist < 240 ? 1.0 : 0.82);
    if (eSpd != null && eSpd < 25) leadScale *= 0.6;
    else if (eSpd != null && eSpd > 85 && eTrn < 1.2) leadScale *= 1.04;
    const tFlight = Math.max(0, (bestDist - MUZZLE) / B_SPEED) * leadScale;
    const pred = { x: bestDirect.x + vel.vx * tFlight, y: bestDirect.y + vel.vy * tFlight };
    pushPointOutWalls(pred, 14);
    if (!segmentClear(me.x, me.y, pred.x, pred.y, B_RADIUS)) {
      pred.x = bestDirect.x;
      pred.y = bestDirect.y;
    }
    return { aimAngle: Math.atan2(pred.y - me.y, pred.x - me.x), mode: 'direct', target: bestDirect, dist: bestDist };
  }

  // 4. Corner-bounce Frag target solver
  if (weapon === 'frag') {
    let bestFA = null, bestFD = 110, bestFE = 0;
    for (let i = 0; i < 32; i++) {
      const a = -PI + (i * TAU) / 32;
      const fSim = { x: me.x, y: me.y, vx: Math.cos(a) * R.props.frag.speed, vy: Math.sin(a) * R.props.frag.speed, r: R.props.frag.radius };
      moveBouncing(fSim, (HL + R.props.frag.radius + 1) / R.props.frag.speed);
      moveBouncing(fSim, R.props.frag.fuse);
      for (let j = 0; j < alive.length; j++) {
        const fd = Math.hypot(alive[j].x - fSim.x, alive[j].y - fSim.y);
        if (fd < bestFD && segmentClear(fSim.x, fSim.y, alive[j].x, alive[j].y, 2)) {
          bestFD = fd; bestFA = a; bestFE = Math.hypot(alive[j].x - me.x, alive[j].y - me.y);
        }
      }
    }
    if (bestFA !== null) return { aimAngle: bestFA, mode: 'frag', dist: bestFE };
  }

  // 5. Exact mirror-reflection 1-bounce bank shot + 28-ray 2-bounce scan
  let bestBankAng = null, bestBankDist = 620;
  for (let i = 0; i < alive.length; i++) {
    const e = alive[i];
    const mAngs = findMirrorBankAngles(me.x, me.y, e.x, e.y, B_RADIUS);
    for (let j = 0; j < mAngs.length; j++) {
      const tr = traceShot(me.x, me.y, mAngs[j], 1, alive, me.id, 0.5);
      if (tr.hits.length > 0 && tr.dist < bestBankDist) {
        bestBankDist = tr.dist;
        bestBankAng = mAngs[j];
      }
    }
  }
  if (bestBankAng === null) {
    for (let i = 0; i < 28; i++) {
      const a = -PI + (i * TAU) / 28;
      const tr = traceShot(me.x, me.y, a, 2, alive, me.id, 0.8);
      if (tr.hits.length > 0 && tr.dist < bestBankDist) {
        bestBankDist = tr.dist;
        bestBankAng = a;
      }
    }
  }
  return { aimAngle: bestBankAng, mode: bestBankAng !== null ? 'bank' : 'none', dist: bestBankDist };
}

function resolveCombat(state, alive, nextPose, aimPlan, moveAct) {
  const me = state.me;
  if (!alive.length) return { fire: false, useProp: false };

  const weapon = me.weapon ? me.weapon.type : null;
  const rapid = weapon === 'rapid';
  const triple = weapon === 'triple';
  const canFire = me.fireCooldown <= 1e-9 && (rapid || me.ammo >= 1);
  const canProp = me.fireCooldown <= 1e-9 && weapon && !rapid && !triple;

  // Laser: verify exact nextPose.a hits an enemy
  if (weapon === 'laser' && canProp) {
    const tr = traceShot(nextPose.x, nextPose.y, nextPose.a, R.props.laser.bounces, alive, me.id, -0.2);
    if (tr.hits.length > 0) return { fire: false, useProp: true };
  }

  // Homing: launch early when > 130px so our guided cruise missile starts hunting immediately
  if (weapon === 'homing' && canProp) {
    const minD = Math.min(...alive.map((e) => Math.hypot(e.x - me.x, e.y - me.y)));
    if (minD > 130 || aimPlan.mode !== 'direct' || me.ammo === 0) {
      return { fire: false, useProp: true };
    }
  }

  // Mine: drop at chokepoints, near items, or when chased while moving forward
  if (weapon === 'mine' && canProp && moveAct.move > 0.4) {
    const nearEnemy = alive.some((e) => Math.hypot(e.x - me.x, e.y - me.y) < 175);
    const nearItem = state.items.some((it) => Math.hypot(it.x - me.x, it.y - me.y) < 48);
    const farFromMines = state.mines.every((m) => Math.hypot(m.x - me.x, m.y - me.y) > 70);
    const myCell = cellIdx(me.x, me.y);
    const isChoke = CELL_OPEN_SIDES[myCell] === 2 && getClearance(me.x, me.y) > 22;
    if ((nearEnemy || isChoke || nearItem) && farFromMines) {
      return { fire: false, useProp: true };
    }
  }

  // Frag: direct or corner-bounce throw
  if (weapon === 'frag' && canProp) {
    let throwFrag = false;
    if (aimPlan.mode === 'direct' && aimPlan.dist < 260 && (aimPlan.dist > 105 || me.shield) && Math.abs(normAngle(aimPlan.aimAngle - nextPose.a)) < 0.22) {
      throwFrag = true;
    } else {
      const fSim = { x: nextPose.x, y: nextPose.y, vx: Math.cos(nextPose.a) * R.props.frag.speed, vy: Math.sin(nextPose.a) * R.props.frag.speed, r: R.props.frag.radius };
      moveBouncing(fSim, (HL + R.props.frag.radius + 1) / R.props.frag.speed);
      moveBouncing(fSim, R.props.frag.fuse);
      for (let i = 0; i < alive.length; i++) {
        if (Math.hypot(alive[i].x - fSim.x, alive[i].y - fSim.y) < 110 && segmentClear(fSim.x, fSim.y, alive[i].x, alive[i].y, 2)) {
          throwFrag = true;
          break;
        }
      }
    }
    if (throwFrag && isShotSafe(nextPose.x, nextPose.y, nextPose.a, moveAct.move, moveAct.turn, true)) {
      return { fire: false, useProp: true };
    }
  }

  if (!canFire) return { fire: false, useProp: false };

  // Shoot down incoming homing missile
  if (aimPlan.mode === 'missile' && Math.abs(normAngle(aimPlan.aimAngle - nextPose.a)) < 0.14 && isShotSafe(nextPose.x, nextPose.y, nextPose.a, moveAct.move, moveAct.turn, false)) {
    return { fire: true, useProp: false };
  }

  // Direct shot (with 8 max ammo, slightly wider tolerance when ammo >= 5)
  if (aimPlan.mode === 'direct') {
    const diff = Math.abs(normAngle(aimPlan.aimAngle - nextPose.a));
    const ammoPad = me.ammo >= 5 ? 16 : 14;
    const hitTol = (triple ? R.props.triple.spread * 0.95 : 0) + Math.atan2(rapid ? 28 : ammoPad, Math.max(30, aimPlan.dist));
    if (diff < hitTol) {
      if (isShotSafe(nextPose.x, nextPose.y, nextPose.a, moveAct.move, moveAct.turn, false)) {
        if (!triple || (isShotSafe(nextPose.x, nextPose.y, nextPose.a - R.props.triple.spread, moveAct.move, moveAct.turn, false) &&
          isShotSafe(nextPose.x, nextPose.y, nextPose.a + R.props.triple.spread, moveAct.move, moveAct.turn, false))) {
          return { fire: true, useProp: false };
        }
      }
    }
  }

  // Bank shot
  const maxB = rapid ? 2 : 1;
  const maxD = rapid ? 720 : 580;
  const bankPad = rapid ? 10.0 : 0.5;
  let bankHit = traceShot(nextPose.x, nextPose.y, nextPose.a, maxB, alive, me.id, bankPad);
  let bankOk = bankHit.hits.length > 0 && bankHit.dist < maxD;
  if (!bankOk && triple) {
    const t1 = traceShot(nextPose.x, nextPose.y, nextPose.a - R.props.triple.spread, 1, alive, me.id, 0.5);
    const t2 = traceShot(nextPose.x, nextPose.y, nextPose.a + R.props.triple.spread, 1, alive, me.id, 0.5);
    if ((t1.hits.length > 0 && t1.dist < 520) || (t2.hits.length > 0 && t2.dist < 520)) bankOk = true;
  }
  if (bankOk && segmentClear(nextPose.x, nextPose.y, nextPose.x + Math.cos(nextPose.a) * 46, nextPose.y + Math.sin(nextPose.a) * 46, B_RADIUS)) {
    if (isShotSafe(nextPose.x, nextPose.y, nextPose.a, moveAct.move, moveAct.turn, false)) {
      if (!triple || (isShotSafe(nextPose.x, nextPose.y, nextPose.a - R.props.triple.spread, moveAct.move, moveAct.turn, false) &&
        isShotSafe(nextPose.x, nextPose.y, nextPose.a + R.props.triple.spread, moveAct.move, moveAct.turn, false))) {
        return { fire: true, useProp: false };
      }
    }
  }

  return { fire: false, useProp: false };
}

function computeMissileSteer(state, alive) {
  if (!alive.length || !state.missiles.length) return 0;
  const myId = state.me.id;
  let myM = null;
  for (let i = 0; i < state.missiles.length; i++) {
    if (state.missiles[i].owner === myId) { myM = state.missiles[i]; break; }
  }
  if (!myM) return 0;

  const mCell = cellIdx(myM.x, myM.y);
  let bestE = null, bestKey = 1e9;
  for (let i = 0; i < alive.length; i++) {
    const e = alive[i];
    const dCell = CELL_DIST[mCell * N_CELLS + cellIdx(e.x, e.y)];
    const key = dCell * 1e4 + Math.hypot(e.x - myM.x, e.y - myM.y);
    if (key < bestKey) { bestKey = key; bestE = e; }
  }
  if (!bestE) return 0;

  const mRad = 3;
  let tx = bestE.x, ty = bestE.y;
  if (segmentClear(myM.x, myM.y, tx, ty, mRad)) {
    const d = Math.hypot(tx - myM.x, ty - myM.y);
    const vel = enemyVel.get(bestE.id) || { vx: 0, vy: 0 };
    const tLead = Math.min(0.55, d / R.props.homing.speed * 0.45);
    const pred = { x: tx + vel.vx * tLead, y: ty + vel.vy * tLead };
    pushPointOutWalls(pred, 14);
    if (segmentClear(myM.x, myM.y, pred.x, pred.y, mRad)) { tx = pred.x; ty = pred.y; }
  } else {
    const wp = getSmartWaypoint(myM.x, myM.y, tx, ty, 6);
    tx = wp.x; ty = wp.y;
  }

  const mAngle = myM.angle != null ? myM.angle : Math.atan2(myM.vy, myM.vx);
  const want = Math.atan2(ty - myM.y, tx - myM.x);
  const diff = normAngle(want - mAngle);
  const maxStep = R.props.homing.turnRate * R.dt;
  return clamp(diff / maxStep, -1, 1);
}

function decide(state) {
  const me = state.me;
  if (!me.alive) return { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };

  updateTracking(state);
  const alive = state.enemies.filter((e) => e.alive);

  if (state.phase === 'countdown') {
    if (alive.length) {
      let near = alive[0], nd = Math.hypot(near.x - me.x, near.y - me.y);
      for (let i = 1; i < alive.length; i++) {
        const d = Math.hypot(alive[i].x - me.x, alive[i].y - me.y);
        if (d < nd) { nd = d; near = alive[i]; }
      }
      const diff = normAngle(Math.atan2(near.y - me.y, near.x - me.x) - me.angle);
      return { move: 0, turn: clamp(diff * 3, -1, 1), fire: false, useProp: false, steer: 0 };
    }
    return { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  }

  const threats = simulateThreats(state);
  const goal = chooseGoal(state, alive);
  const aimPlan = planAim(state, alive);
  const moveAct = chooseMovement(state, threats, goal, aimPlan);

  const dt = R.dt;
  const sp = moveAct.move >= 0 ? R.tank.maxSpeed : R.tank.maxReverseSpeed;
  const nextA = normAngle(me.angle + moveAct.turn * R.tank.maxTurnRate * dt);
  const nextPose = {
    x: me.x + Math.cos(nextA) * moveAct.move * sp * dt,
    y: me.y + Math.sin(nextA) * moveAct.move * sp * dt,
    a: nextA,
  };

  const combat = resolveCombat(state, alive, nextPose, aimPlan, moveAct);
  const steer = computeMissileSteer(state, alive);

  return {
    move: moveAct.move,
    turn: moveAct.turn,
    fire: combat.fire,
    useProp: combat.useProp,
    steer: steer,
  };
}
