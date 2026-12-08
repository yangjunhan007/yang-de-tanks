/*
 * GPT 6Astra V7.1 — Benchmark-Driven Predictive Combat Intelligence
 * V1–V6 integrated base; V7 predictive layer; V7.1 benchmark-driven targeting, movement, survival and route corrections.
 * Tank Arena API: init(info), decide(state); ES2020; synchronous; no external APIs.
 * Core: robust opponent telemetry, predictive ballistics, risk-field navigation,
 * finite-horizon action evaluation, resource-aware weapon logic, and safe fallbacks.
 */
'use strict';

const A6 = {
  info: null, rules: null, map: null, walls: [], cells: [],
  width: 0, height: 0, cols: 0, rows: 0, cell: 110, wallBuckets: [],
  lastTick: -1, lastPos: null, stuck: 0, stuckSign: 1,
  enemies: Object.create(null), bulletSeen: Object.create(null),
  targetId: -1, mode: 'hunt', modeSince: 0, dangerMemory: 0,
  itemTarget: -1, lastAction: { move: 0, turn: 0 },
  stats: { decisions: 0, samples: 0, shotsSeen: 0, modeChanges: 0 },
  constants: { TAU: Math.PI * 2, EPS: 1e-7 }
};

function a6clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function a6num(v, d) { return Number.isFinite(v) ? v : d; }
function a6angle(v) { const t = A6.constants.TAU; v = (v + Math.PI) % t; if (v < 0) v += t; return v - Math.PI; }
function a6dist2(x1, y1, x2, y2) { const x = x2 - x1, y = y2 - y1; return x * x + y * y; }
function a6dist(x1, y1, x2, y2) { return Math.sqrt(a6dist2(x1, y1, x2, y2)); }
function a6angleTo(x1, y1, x2, y2) { return Math.atan2(y2 - y1, x2 - x1); }
function a6unit(x, y) { const n = Math.hypot(x, y) || 1; return { x: x / n, y: y / n }; }
function a6dot(ax, ay, bx, by) { return ax * bx + ay * by; }
function a6alive(state) { let n = 0; for (const e of state.enemies) if (e.alive) n++; return n; }

function a6nearWallIndices(x, y) {
  if (!A6.wallBuckets.length) return null;
  const c = a6clamp(Math.floor(x / A6.cell), 0, A6.cols - 1), r = a6clamp(Math.floor(y / A6.cell), 0, A6.rows - 1);
  return A6.wallBuckets[r * A6.cols + c] || null;
}
function a6insideWall(x, y, pad) {
  const ids = a6nearWallIndices(x, y);
  if (!ids) { for (const w of A6.walls) if (x >= w.x1 - pad && x <= w.x2 + pad && y >= w.y1 - pad && y <= w.y2 + pad) return true; return false; }
  for (let k = 0; k < ids.length; k++) { const w = A6.walls[ids[k]]; if (x >= w.x1 - pad && x <= w.x2 + pad && y >= w.y1 - pad && y <= w.y2 + pad) return true; }
  return false;
}
function a6segmentClear(x1, y1, x2, y2, pad) {
  const dx = x2 - x1, dy = y2 - y1;
  for (const w of A6.walls) {
    const xlo = w.x1 - pad, xhi = w.x2 + pad, ylo = w.y1 - pad, yhi = w.y2 + pad;
    let t0 = 0, t1 = 1;
    const p = [-dx, dx, -dy, dy], q = [x1 - xlo, xhi - x1, y1 - ylo, yhi - y1];
    let hit = true;
    for (let k = 0; k < 4; k++) {
      if (Math.abs(p[k]) < 1e-9) { if (q[k] < 0) { hit = false; break; } }
      else {
        const t = q[k] / p[k];
        if (p[k] < 0) { if (t > t1) { hit = false; break; } if (t > t0) t0 = t; }
        else { if (t < t0) { hit = false; break; } if (t < t1) t1 = t; }
      }
    }
    if (hit && t0 <= t1 && t1 >= 0 && t0 <= 1) return false;
  }
  return true;
}
function a6cell(x, y) {
  return { c: a6clamp(Math.floor(x / A6.cell), 0, A6.cols - 1), r: a6clamp(Math.floor(y / A6.cell), 0, A6.rows - 1) };
}
function a6path(sx, sy, tx, ty) {
  const m = A6.map, start = a6cell(sx, sy), goal = a6cell(tx, ty);
  if (!m || !A6.cells.length) return { x: tx, y: ty, steps: a6dist(sx, sy, tx, ty) / A6.cell, reachable: a6segmentClear(sx, sy, tx, ty, 18) };
  const id = (c, r) => r * A6.cols + c, s = id(start.c, start.r), g = id(goal.c, goal.r);
  if (s === g) return { x: tx, y: ty, steps: 0, reachable: true };
  const total = A6.cols * A6.rows, prev = new Int32Array(total); prev.fill(-1);
  const queue = new Int32Array(total); let head = 0, tail = 0; queue[tail++] = s; prev[s] = s;
  const dirs = [[0,-1,'n','s'],[1,0,'e','w'],[0,1,'s','n'],[-1,0,'w','e']];
  while (head < tail && prev[g] === -1) {
    const cur = queue[head++], c = cur % A6.cols, r = Math.floor(cur / A6.cols), cell = A6.cells[r] && A6.cells[r][c];
    if (!cell) continue;
    for (const d of dirs) {
      const nc = c + d[0], nr = r + d[1];
      if (nc < 0 || nr < 0 || nc >= A6.cols || nr >= A6.rows || cell[d[2]]) continue;
      const nextCell = A6.cells[nr] && A6.cells[nr][nc]; if (!nextCell || nextCell[d[3]]) continue;
      const ni = id(nc, nr); if (prev[ni] !== -1) continue; prev[ni] = cur; queue[tail++] = ni;
    }
  }
  if (prev[g] === -1) return { x: tx, y: ty, steps: 999, reachable: false };
  let cur = g, steps = 0, before = g;
  while (cur !== s) { before = cur; cur = prev[cur]; steps++; }
  return { x: (before % A6.cols + 0.5) * A6.cell, y: (Math.floor(before / A6.cols) + 0.5) * A6.cell, steps, reachable: true };
}

function a6profile(e) {
  let p = A6.enemies[e.id];
  if (!p) p = A6.enemies[e.id] = {
    id: e.id, samples: 0, confidence: 0, lastTick: -1, lastX: e.x, lastY: e.y, lastAngle: e.angle,
    vx: 0, vy: 0, ax: 0, ay: 0, speed: 0, turnRate: 0,
    approach: 0, retreat: 0, orbit: 0, orbitSign: 0, zigzag: 0, aim: 0,
    fireRate: 0, lastBulletIds: [], weaponThreat: 0, predictability: 0.5,
    style: 'unknown', lastRange: 0, lastBearing: 0, lastFacing: 0,
    dodgesLeft: 0, dodgesRight: 0, lastDodgeSign: 0, stationary: 0,
    lastWeapon: null
  };
  return p;
}
function a6trackEnemies(state) {
  const me = state.me, tick = state.tick, rate = A6.rules.tickRate || 60;
  for (const e of state.enemies) {
    if (!e.alive) continue;
    const p = a6profile(e), dt = p.lastTick >= 0 ? (tick - p.lastTick) / rate : 0;
    if (dt > 0 && dt <= 0.65) {
      const rawVx = a6clamp((e.x - p.lastX) / dt, -A6.rules.tank.maxSpeed * 1.8, A6.rules.tank.maxSpeed * 1.8);
      const rawVy = a6clamp((e.y - p.lastY) / dt, -A6.rules.tank.maxSpeed * 1.8, A6.rules.tank.maxSpeed * 1.8);
      const alpha = dt > 0.16 ? 0.72 : 0.38;
      const oldVx = p.vx, oldVy = p.vy;
      p.vx = oldVx * (1 - alpha) + rawVx * alpha;
      p.vy = oldVy * (1 - alpha) + rawVy * alpha;
      p.ax = a6clamp(p.ax * 0.68 + ((p.vx - oldVx) / dt) * 0.32, -520, 520);
      p.ay = a6clamp(p.ay * 0.68 + ((p.vy - oldVy) / dt) * 0.32, -520, 520);
      const speed = Math.hypot(p.vx, p.vy), dx = me.x - e.x, dy = me.y - e.y, range = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / range, uy = dy / range, closing = p.vx * ux + p.vy * uy;
      const lateral = p.vx * (-uy) + p.vy * ux;
      const turn = a6angle(e.angle - p.lastAngle);
      const bearing = a6angleTo(e.x, e.y, me.x, me.y);
      const facing = Math.abs(a6angle(bearing - e.angle));
      const rangeDelta = range - p.lastRange;
      p.speed = p.speed * 0.72 + speed * 0.28;
      p.approach = p.approach * 0.91 + a6clamp(closing / 130, -1, 1) * 0.09;
      p.retreat = p.retreat * 0.92 + (closing < -32 ? 1 : 0) * 0.08;
      p.orbit = p.orbit * 0.92 + a6clamp(Math.abs(lateral) / 125, 0, 1) * 0.08;
      if (Math.abs(lateral) > 10) p.orbitSign = p.orbitSign * 0.84 + Math.sign(lateral) * 0.16;
      p.zigzag = p.zigzag * 0.92 + a6clamp(Math.hypot(p.ax, p.ay) / 520, 0, 1) * 0.08;
      p.aim = p.aim * 0.9 + (facing < 0.36 && range < 900 ? 1 : 0) * 0.1;
      p.turnRate = p.turnRate * 0.8 + (turn / dt) * 0.2;
      p.stationary = p.stationary * 0.9 + (speed < 12 ? 0.1 : 0);
      p.lastRange = range; p.lastBearing = bearing; p.lastFacing = facing;
      p.predictability = a6clamp(1 - p.zigzag * 0.78 - p.orbit * 0.12, 0.12, 1);
    }
    // New bullet IDs are direct public evidence of enemy firing; retain a bounded history.
    const current = [];
    for (const b of state.bullets) if (b.owner === e.id && b.kind === 'bullet') current.push(b.id);
    const oldIds = p.lastBulletIds;
    let newShots = 0;
    for (const id of current) if (oldIds.indexOf(id) < 0) newShots++;
    if (dt > 0) p.fireRate = p.fireRate * 0.9 + Math.min(4, newShots / Math.max(dt, 0.05)) * 0.1;
    p.lastBulletIds = current.slice(-64);
    const weaponRisk = e.weapon === 'laser' ? 1 : e.weapon === 'homing' ? 0.95 : e.weapon === 'frag' ? 0.78 : e.weapon === 'mine' ? 0.34 : e.weapon === 'triple' ? 0.3 : e.weapon === 'rapid' ? 0.4 : 0;
    p.weaponThreat = p.weaponThreat * 0.86 + weaponRisk * 0.14;
    p.lastWeapon = e.weapon;
    p.style = p.approach > 0.28 ? 'rusher' : p.retreat > 0.46 ? 'kiter' : p.orbit > 0.56 ? 'orbiter' : p.zigzag > 0.52 ? 'erratic' : p.aim > 0.52 ? 'shooter' : p.stationary > 0.7 ? 'sentry' : 'balanced';
    p.samples = Math.min(240, p.samples + (dt > 0 ? 1 : 0));
    p.confidence = a6clamp(p.samples / 42, 0, 1);
    p.lastX = e.x; p.lastY = e.y; p.lastAngle = e.angle; p.lastTick = tick;
  }
}

function a6predict(e, p, horizon, bounceAware) {
  const trust = p ? a6clamp(p.predictability * (0.35 + p.confidence * 0.65), 0.12, 0.92) : 0.25;
  let x = e.x + (p ? p.vx : 0) * horizon + 0.5 * (p ? p.ax : 0) * trust * horizon * horizon;
  let y = e.y + (p ? p.vy : 0) * horizon + 0.5 * (p ? p.ay : 0) * trust * horizon * horizon;
  x = a6clamp(x, 18, A6.width - 18); y = a6clamp(y, 18, A6.height - 18);
  if (bounceAware && !a6segmentClear(e.x, e.y, x, y, 18)) {
    // A wall-crossing prediction is unreliable; blend back toward a short safe lead.
    x = e.x + (p ? p.vx : 0) * horizon * 0.35;
    y = e.y + (p ? p.vy : 0) * horizon * 0.35;
  }
  return { x, y };
}
function a6intercept(me, e, p, speed) {
  const rx = e.x - me.x, ry = e.y - me.y;
  const vx = p ? p.vx : 0, vy = p ? p.vy : 0;
  const aa = vx * vx + vy * vy - speed * speed, bb = 2 * (rx * vx + ry * vy), cc = rx * rx + ry * ry;
  let t = 0;
  if (Math.abs(aa) < 1e-8) { if (Math.abs(bb) > 1e-8) t = -cc / bb; }
  else { const disc = bb * bb - 4 * aa * cc; if (disc >= 0) { const s = Math.sqrt(disc), t1 = (-bb - s) / (2 * aa), t2 = (-bb + s) / (2 * aa); t = t1 > 0 ? t1 : t2 > 0 ? t2 : 0; } }
  t = a6clamp(t || Math.sqrt(cc) / speed, 0.035, 1.5);
  let pt = a6predict(e, p, t, true);
  for (let i = 0; i < 3; i++) { t = a6clamp(a6dist(me.x, me.y, pt.x, pt.y) / speed, 0.035, 1.5); pt = a6predict(e, p, t, true); }
  return { x: pt.x, y: pt.y, time: t, distance: a6dist(me.x, me.y, pt.x, pt.y) };
}

function a6target(state) {
  const me = state.me; let best = null, bestScore = Infinity;
  for (const e of state.enemies) {
    if (!e.alive) continue;
    const d = a6dist(me.x, me.y, e.x, e.y), p = A6.enemies[e.id];
    const los = a6segmentClear(me.x, me.y, e.x, e.y, 5);
    const facing = Math.abs(a6angle(a6angleTo(e.x, e.y, me.x, me.y) - e.angle));
    const dangerWeapon = e.weapon === 'laser' || e.weapon === 'homing' || e.weapon === 'frag';
    let score = d + (e.shield ? 78 : 0) + (los ? 0 : 115) - (facing < 0.42 && d < 850 ? 54 : 0);
    if (dangerWeapon) score -= d < 850 ? 74 : 26;
    if (p && p.confidence > 0.12) {
      score -= p.aim * 72 * p.confidence;
      score -= Math.max(0, p.approach) * 42 * p.confidence;
      score -= p.weaponThreat * 55 * p.confidence;
      score -= Math.min(40, p.fireRate * 10) * p.confidence;
      score += p.zigzag * 18 * p.confidence;
      if (p.style === 'rusher' && d < 620) score -= 30;
      if (p.style === 'sentry' && los) score -= 16;
    }
    if (e.id === A6.targetId) score -= 20;
    if (score < bestScore) { bestScore = score; best = e; }
  }
  if (best) A6.targetId = best.id;
  return best;
}

function a6projectileRelevant(x, y, vx, vy, me) {
  const rx = x - me.x, ry = y - me.y, d2 = rx * rx + ry * ry;
  if (d2 < 185 * 185) return true;
  const vv = vx * vx + vy * vy;
  if (vv < 1) return d2 < 260 * 260;
  const t = a6clamp(-(rx * vx + ry * vy) / vv, 0, 1.05);
  const cx = rx + vx * t, cy = ry + vy * t;
  return (d2 < 620 * 620 && t > 0.02 && cx * cx + cy * cy < 270 * 270);
}
function a6dangerForecast(state) {
  const me = state.me, dt = 0.08, count = 9, list = [];
  const grace = (A6.rules.bullet.ownerImmunity || 0.25) + 0.05;
  for (const b of state.bullets) {
    if (b.owner === me.id && b.kind === 'bullet' && (A6.rules.bullet.life - b.timeLeft) < grace) continue;
    if (!a6projectileRelevant(b.x, b.y, b.vx, b.vy, me)) continue;
    const arr = []; let x = b.x, y = b.y, vx = b.vx, vy = b.vy;
    for (let k = 1; k <= count; k++) {
      const nx = x + vx * dt, ny = y + vy * dt;
      // Bullets reflect from walls. Small substeps keep collision/reflection stable.
      let hit = null; const wallIds = a6nearWallIndices(nx, ny), wallList = wallIds || A6.walls.map((_, wi) => wi);
      for (let wi = 0; wi < wallList.length; wi++) {
        const w = A6.walls[wallList[wi]];
        if (nx >= w.x1 - (b.radius || 3) && nx <= w.x2 + (b.radius || 3) && ny >= w.y1 - (b.radius || 3) && ny <= w.y2 + (b.radius || 3)) {
          const dl = Math.abs(nx - (w.x1 - (b.radius || 3))), dr = Math.abs((w.x2 + (b.radius || 3)) - nx);
          const dtp = Math.abs(ny - (w.y1 - (b.radius || 3))), db = Math.abs((w.y2 + (b.radius || 3)) - ny);
          const mn = Math.min(dl, dr, dtp, db); hit = mn === dl || mn === dr ? 'x' : 'y'; break;
        }
      }
      if (hit === 'x') vx = -vx; else if (hit === 'y') vy = -vy; else { x = nx; y = ny; }
      arr.push({ x, y, t: k * dt });
    }
    list.push({ type: b.kind === 'frag' ? 'fragment' : 'bullet', owner: b.owner, radius: (b.radius || 3) + 17, points: arr, weight: b.kind === 'frag' ? 1.15 : 1 });
  }
  for (const m of state.missiles) {
    if (m.owner === me.id || !a6projectileRelevant(m.x, m.y, m.vx, m.vy, me)) continue;
    const arr = []; for (let k = 1; k <= count; k++) arr.push({ x: m.x + m.vx * dt * k, y: m.y + m.vy * dt * k, t: k * dt });
    list.push({ type: 'missile', owner: m.owner, radius: 29, points: arr, weight: 1.45 });
  }
  for (const b of state.bombs) {
    if (b.owner === me.id) continue;
    const fuse = Math.max(0, b.fuseLeft), px = b.x + b.vx * fuse, py = b.y + b.vy * fuse;
    if (!a6projectileRelevant(b.x, b.y, b.vx, b.vy, me) && a6dist(me.x, me.y, px, py) > 235) continue;
    const arr = [];
    for (let k = 1; k <= count; k++) {
      const t = k * dt, travel = Math.min(t, fuse);
      arr.push({ x: b.x + b.vx * travel, y: b.y + b.vy * travel, t, radius: t >= fuse ? 72 : 23, weight: t >= fuse ? 1.45 : 0.82 });
    }
    list.push({ type: 'bomb', owner: b.owner, radius: 23, points: arr, weight: 1.0 });
  }
  return list;
}
function a6mineRisk(state, x, y, t) {
  let risk = 0;
  for (const m of state.mines) {
    if (!m.armed || m.timeLeft < t) continue;
    if (m.owner === state.me.id && a6dist(state.me.x, state.me.y, m.x, m.y) < (A6.rules.props.mine.trigger + A6.rules.props.mine.ownerMargin + 4)) continue;
    const d = a6dist(x, y, m.x, m.y);
    if (d < A6.rules.props.mine.trigger + 38) risk += (1 - d / (A6.rules.props.mine.trigger + 38)) * 2.4;
  }
  return risk;
}
function a6projectileRisk(forecast, x, y, t) {
  let risk = 0;
  const index = a6clamp(Math.round(t / 0.08) - 1, 0, 8);
  for (let i = 0; i < forecast.length; i++) {
    const th = forecast[i], q = th.points[index];
    if (!q) continue;
    const d2 = a6dist2(x, y, q.x, q.y), rr = (q.radius || th.radius) + 8;
    if (d2 < rr * rr) {
      const d = Math.sqrt(d2);
      risk += (1 - d / rr) * (q.weight || th.weight) * (1.15 - Math.min(0.7, q.t * 0.25));
    }
  }
  return risk;
}

function a6pressure(state, target, forecast) {
  const me = state.me; let value = 0, nearest = Infinity, aimers = 0;
  for (const e of state.enemies) if (e.alive) {
    const d = a6dist(me.x, me.y, e.x, e.y); nearest = Math.min(nearest, d);
    const p = A6.enemies[e.id];
    if (d < 240) value += (240 - d) / 240 * 0.38;
    else if (d < 500) value += (500 - d) / 500 * 0.12;
    if (p) { aimers += p.aim * p.confidence; value += p.weaponThreat * p.confidence * (d < 800 ? 0.11 : 0.04); }
  }
  value += Math.min(0.28, aimers * 0.1);
  for (const t of forecast) if (t.type === 'missile' || t.type === 'bomb') value += t.type === 'missile' ? 0.12 : 0.08;
  if (me.shield) value *= 0.68;
  return { value: a6clamp(value, 0, 1), nearest, aimers };
}
function a6chooseMode(state, target, pressure, danger) {
  const me = state.me, alive = a6alive(state), remaining = Math.max(0, A6.rules.round.timeLimit - state.time);
  let next = 'hunt';
  if (state.phase === 'ending' || remaining < 10 || (alive === 0 && target)) next = 'survive';
  else if (danger > 0.78 || pressure.value > 0.78) next = 'evade';
  else if (target && pressure.value > 0.48 && !me.shield) next = 'kite';
  else if (target && me.shield && pressure.value < 0.42) next = 'pressure';
  else if (target && A6.enemies[target.id] && A6.enemies[target.id].style === 'erratic') next = 'intercept';
  else if (!target) next = 'patrol';
  // Hysteresis only for non-emergency changes; urgent states can preempt immediately.
  const urgent = next === 'evade' || next === 'survive';
  if (next !== A6.mode && (urgent || state.tick - A6.modeSince >= 18)) {
    A6.mode = next; A6.modeSince = state.tick; A6.stats.modeChanges++;
  }
  return { mode: A6.mode, pressure, alive, remaining };
}

function a6strategicGoal(state, target, mode, forecast) {
  const me = state.me;
  // Score item value against detour, expiry, danger and tactical opportunity cost.
  let bestItem = null, bestItemScore = Infinity;
  for (const it of state.items) {
    const d = a6dist(me.x, me.y, it.x, it.y); if (d > 850) continue;
    const route = a6path(me.x, me.y, it.x, it.y); if (!route.reachable || route.steps > 12) continue;
    let value = it.type === 'shield' ? (me.shield ? 0.18 : 2.25) :
      it.type === 'rapid' ? 1.7 : it.type === 'triple' ? 1.55 :
      it.type === 'laser' ? (!me.weapon ? 1.7 : 0.7) : it.type === 'homing' ? (!me.weapon ? 1.8 : 0.72) :
      it.type === 'frag' ? 0.9 : 0.65;
    const expiry = a6clamp(it.timeLeft / 7, 0.25, 1);
    const enemyDist = target ? a6dist(target.x, target.y, it.x, it.y) : 9999;
    const contest = enemyDist < d + 70 ? 1.45 : 1;
    let risk = a6mineRisk(state, it.x, it.y, d / 100);
    for (const th of forecast) for (const q of th.points) if (Math.abs(q.t - d / 130) < 0.12 && a6dist(it.x, it.y, q.x, q.y) < th.radius + 12) risk += 0.5;
    const score = (d + route.steps * A6.cell * 0.28 + risk * 90) * contest / (value * expiry);
    if (score < bestItemScore) { bestItemScore = score; bestItem = it; }
  }
  if (bestItem && mode !== 'evade' && mode !== 'survive' && !(target && a6dist(me.x, me.y, target.x, target.y) < 190 && !me.shield)) {
    A6.itemTarget = bestItem.id; return a6path(me.x, me.y, bestItem.x, bestItem.y);
  }
  A6.itemTarget = -1;
  if (!target) {
    const cx = A6.width * 0.5, cy = A6.height * 0.5;
    const angle = a6angleTo(me.x, me.y, cx, cy) + A6.stuckSign * 0.8;
    return a6path(me.x, me.y, cx + Math.cos(angle) * 160, cy + Math.sin(angle) * 160);
  }
  const p = A6.enemies[target.id] || {}, d = a6dist(me.x, me.y, target.x, target.y);
  let preferred = target.weapon === 'laser' || target.weapon === 'homing' ? 440 : 365;
  preferred += a6clamp(p.approach || 0, 0, 1) * 90 + (p.aim || 0) * 35 + (p.weaponThreat || 0) * 45;
  if (p.style === 'rusher') preferred += 55;
  if (p.style === 'kiter') preferred -= 35;
  if (mode === 'kite' || mode === 'survive') preferred += 130;
  if (mode === 'pressure') preferred -= 65;
  preferred = a6clamp(preferred, 260, 590);
  if (d > preferred + 65) return a6path(me.x, me.y, target.x, target.y);
  const radial = a6angleTo(target.x, target.y, me.x, me.y);
  if (d < preferred - 85 || mode === 'kite' || mode === 'survive') {
    return { x: me.x + Math.cos(radial) * 190, y: me.y + Math.sin(radial) * 190, steps: 2, reachable: true };
  }
  const learned = Math.sign(p.orbitSign || 0);
  const side = p.orbit > 0.48 && learned ? -learned : A6.stuckSign;
  const flank = radial + side * (mode === 'intercept' ? 0.72 : 1.0);
  return a6path(me.x, me.y, me.x + Math.cos(flank) * 185, me.y + Math.sin(flank) * 185);
}

function a6wallRisk(x, y, angle) {
  const hl = (A6.rules.tank.length || 42) * 0.5, hw = (A6.rules.tank.width || 24) * 0.5;
  const r = Math.hypot(hl, hw) + 4;
  if (x < r || y < r || x > A6.width - r || y > A6.height - r) return 2.8;
  let risk = 0; const ids = a6nearWallIndices(x, y);
  if (ids) {
    for (let k = 0; k < ids.length; k++) {
      const w = A6.walls[ids[k]], cx = a6clamp(x, w.x1, w.x2), cy = a6clamp(y, w.y1, w.y2);
      const dx = x - cx, dy = y - cy, d = Math.sqrt(dx * dx + dy * dy);
      if (d < r + 8) risk += (r + 8 - d) / (r + 8) * 1.8;
    }
  }
  return risk;
}
function a6candidateCost(state, forecast, target, goal, control, mode, aim, steps) {
  const me = state.me, dt = 0.08;
  let x = me.x, y = me.y, a = me.angle, cost = 0;
  const maxTurn = A6.rules.tank.maxTurnRate, maxF = A6.rules.tank.maxSpeed, maxR = A6.rules.tank.maxReverseSpeed;
  const hl = A6.rules.tank.length * 0.5, hw = A6.rules.tank.width * 0.5;
  for (let k = 1; k <= steps; k++) {
    a = a6angle(a + control.turn * maxTurn * dt);
    const speed = control.move >= 0 ? control.move * maxF : control.move * maxR;
    const nx = x + Math.cos(a) * speed * dt, ny = y + Math.sin(a) * speed * dt;
    const t = k * dt;
    if (a6wallRisk(nx, ny, a) > 1.7 || a6insideWall(nx, ny, 10)) cost += 7.5;
    cost += a6wallRisk(nx, ny, a) * (0.18 + k * 0.018);
    for (const e of state.enemies) if (e.alive) {
      const d = a6dist(nx, ny, e.x, e.y);
      if (d < 58) cost += (58 - d) * 0.085;
    }
    cost += a6projectileRisk(forecast, nx, ny, t) * (1.05 + (mode === 'evade' ? 1.4 : 0.55));
    cost += a6mineRisk(state, nx, ny, t) * 0.9;
    if (target) {
      const d = a6dist(nx, ny, target.x, target.y);
      const pref = mode === 'kite' || mode === 'survive' ? 475 : mode === 'pressure' ? 315 : 390;
      cost += Math.abs(d - pref) * 0.0018;
    }
    x = nx; y = ny;
  }
  const goalD0 = a6dist(me.x, me.y, goal.x, goal.y), goalD1 = a6dist(x, y, goal.x, goal.y);
  cost += (goalD1 - goalD0) * (mode === 'evade' ? 0.0012 : 0.0065);
  const finalGoalAngle = a6angleTo(x, y, goal.x, goal.y);
  cost += Math.abs(a6angle(finalGoalAngle - a)) * (mode === 'evade' ? 2.0 : 0.85);
  // Shared hull/gun heading: when a target has a clean lane, explicitly optimize
  // the final facing angle toward its predicted intercept instead of only steering to the waypoint.
  if (target && aim && aim.clear && mode !== 'evade') {
    cost += Math.abs(a6angle(aim.angle - a)) * (mode === 'survive' ? 1.15 : 2.35);
  }
  // Penalize unnecessary reversing and oscillatory control, but preserve emergency escape.
  if (control.move < -0.1 && mode !== 'evade' && mode !== 'survive') cost += 0.22;
  if (Math.abs(control.turn - A6.lastAction.turn) > 0.8) cost += 0.08;
  if (Math.abs(control.move) < 0.05) cost += 0.12;
  return cost;
}
function a6move(state, forecast, target, goal, mode, aim) {
  const alive = a6alive(state), heavy = forecast.length > 16 || alive > 3;
  const moves = [-1, 0, 1], turns = [-1, 0, 1];
  const planningSteps = heavy ? 5 : 9;
  let best = { move: 0, turn: 0, cost: Infinity };
  for (const mv of moves) for (const tr of turns) {
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, planningSteps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  // Four-axis refinement is used in small duels; crowded battles use a bounded coarse search.
  const refinements = heavy ? [] : [[0, -0.18], [0, 0.18], [-0.18, 0], [0.18, 0]];
  for (const offset of refinements) {
    const mv = a6clamp(best.move + offset[0], -1, 1), tr = a6clamp(best.turn + offset[1], -1, 1);
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, planningSteps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  return best;
}

function a6segmentClearExcept(x1, y1, x2, y2, pad, skip) {
  const dx = x2 - x1, dy = y2 - y1;
  for (let i = 0; i < A6.walls.length; i++) {
    if (i === skip) continue;
    const w = A6.walls[i], ax = w.x1 - pad, ay = w.y1 - pad, bx = w.x2 + pad, by = w.y2 + pad;
    let t0 = 0, t1 = 1, hit = true;
    const p = [-dx, dx, -dy, dy], q = [x1 - ax, bx - x1, y1 - ay, by - y1];
    for (let k = 0; k < 4; k++) {
      if (Math.abs(p[k]) < 1e-9) { if (q[k] < 0) { hit = false; break; } }
      else { const t = q[k] / p[k]; if (p[k] < 0) { if (t > t1) { hit = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { hit = false; break; } if (t < t1) t1 = t; } }
    }
    if (hit && t0 <= t1 && t1 >= 0 && t0 <= 1) return false;
  }
  return true;
}
function a6firstBlocker(x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1; let best = -1, bestT = Infinity;
  for (let i = 0; i < A6.walls.length; i++) {
    const w = A6.walls[i]; let t0 = 0, t1 = 1, hit = true;
    const p = [-dx, dx, -dy, dy], q = [x1 - w.x1, w.x2 - x1, y1 - w.y1, w.y2 - y1];
    for (let k = 0; k < 4; k++) {
      if (Math.abs(p[k]) < 1e-9) { if (q[k] < 0) { hit = false; break; } }
      else { const t = q[k] / p[k]; if (p[k] < 0) { if (t > t1) { hit = false; break; } if (t > t0) t0 = t; } else { if (t < t0) { hit = false; break; } if (t < t1) t1 = t; } }
    }
    if (hit && t0 <= t1 && t1 >= 0 && t0 < bestT && t0 <= 1) { bestT = t0; best = i; }
  }
  return best;
}
function a6oneBounce(me, point) {
  const wi = a6firstBlocker(me.x, me.y, point.x, point.y);
  if (wi < 0) return null;
  const w = A6.walls[wi]; let best = null;
  const candidates = [
    { x: point.x, y: 2 * w.y1 - point.y, axis: 'h', line: w.y1, lo: w.x1, hi: w.x2 },
    { x: point.x, y: 2 * w.y2 - point.y, axis: 'h', line: w.y2, lo: w.x1, hi: w.x2 },
    { x: 2 * w.x1 - point.x, y: point.y, axis: 'v', line: w.x1, lo: w.y1, hi: w.y2 },
    { x: 2 * w.x2 - point.x, y: point.y, axis: 'v', line: w.x2, lo: w.y1, hi: w.y2 }
  ];
  for (const c of candidates) {
    const dx = c.x - me.x, dy = c.y - me.y, den = c.axis === 'h' ? dy : dx;
    if (Math.abs(den) < 1e-7) continue;
    const t = (c.line - (c.axis === 'h' ? me.y : me.x)) / den;
    if (t <= 0.025 || t >= 0.975) continue;
    const bx = me.x + dx * t, by = me.y + dy * t, span = c.axis === 'h' ? bx : by;
    if (span < c.lo + 3 || span > c.hi - 3) continue;
    if (!a6segmentClearExcept(me.x, me.y, bx, by, 2, wi)) continue;
    const len = a6dist(bx, by, point.x, point.y) || 1;
    const sx = bx + (point.x - bx) / len * 1.5, sy = by + (point.y - by) / len * 1.5;
    if (!a6segmentClearExcept(sx, sy, point.x, point.y, 2, wi)) continue;
    const distance = a6dist(me.x, me.y, bx, by) + len;
    if (!best || distance < best.distance) best = { x: c.x, y: c.y, distance, bounce: true };
  }
  return best;
}

function a6aim(me, target) {
  const p = A6.enemies[target.id] || { vx: 0, vy: 0, ax: 0, ay: 0, predictability: 0.5, confidence: 0 };
  const speed = A6.rules.bullet.speed || 290;
  const intercept = a6intercept(me, target, p, speed);
  const angle = a6angleTo(me.x, me.y, intercept.x, intercept.y);
  const direct = a6segmentClear(me.x, me.y, intercept.x, intercept.y, 5);
  if (direct) return { x: intercept.x, y: intercept.y, angle, diff: a6angle(angle - me.angle), distance: intercept.distance, time: intercept.time, clear: true, bounce: false, confidence: p.confidence };
  const bank = a6oneBounce(me, intercept);
  if (bank) {
    const bankAngle = a6angleTo(me.x, me.y, bank.x, bank.y);
    return { x: bank.x, y: bank.y, angle: bankAngle, diff: a6angle(bankAngle - me.angle), distance: bank.distance, time: bank.distance / speed, clear: true, bounce: true, confidence: p.confidence };
  }
  return { x: intercept.x, y: intercept.y, angle, diff: a6angle(angle - me.angle), distance: intercept.distance, time: intercept.time, clear: false, bounce: false, confidence: p.confidence };
}
function a6shouldFire(state, target, aim, mode) {
  if (!target || !aim || !aim.clear) return false;
  const me = state.me, weapon = me.weapon ? me.weapon.type : null;
  if (me.fireCooldown > 0.02) return false;
  if (me.ammo <= 0 && weapon !== 'rapid') return false;
  const p = A6.enemies[target.id] || {};
  const tol = (weapon === 'triple' ? 0.16 : weapon === 'rapid' ? 0.105 : 0.078) * (p.confidence > 0.2 ? 0.92 + (p.predictability || 0.5) * 0.16 : 1);
  const range = weapon === 'rapid' ? 780 : weapon === 'triple' ? 700 : 650;
  if (aim.distance > range) return false;
  if (Math.abs(aim.diff) < tol) return true;
  if (weapon === 'triple' && aim.distance < 430 && Math.abs(aim.diff) < 0.19) return true;
  if ((mode === 'survive' || A6.stats.decisions < 100) && aim.distance < 420 && Math.abs(aim.diff) < 0.13) return true;
  return false;
}
function a6useProp(state, target, aim, mode, forecast) {
  const me = state.me, w = me.weapon;
  if (!w || me.fireCooldown > 0.02) return false;
  const type = w.type;
  if (type === 'rapid' || type === 'triple') return false; // automatically active
  if (!target) return false;
  const d = a6dist(me.x, me.y, target.x, target.y), diff = aim ? Math.abs(aim.diff) : Math.PI;
  if (type === 'laser') return !!(aim && aim.clear && diff < 0.16 && d < 1150 && !forecast.some(t => t.type === 'missile' && t.points[2] && a6dist(me.x, me.y, t.points[2].x, t.points[2].y) < 80));
  if (type === 'homing') return d > 185 && d < 1200 && diff < (A6.enemies[target.id] && A6.enemies[target.id].zigzag > 0.55 ? 1.05 : 0.8);
  if (type === 'frag') return d < 390 && aim && aim.clear && diff < 0.32 && mode !== 'evade';
  if (type === 'mine') {
    const behind = a6angle(a6angleTo(me.x, me.y, target.x, target.y) - me.angle);
    return d < 145 && Math.abs(behind) > 1.2 && (mode === 'kite' || mode === 'evade' || mode === 'survive');
  }
  return false;
}
function a6steerMissile(state) {
  const me = state.me; let best = null, score = Infinity, seen = 0;
  for (const m of state.missiles) {
    if (m.owner !== me.id) continue;
    if (++seen > 5) break;
    for (const e of state.enemies) if (e.alive) {
      const p = A6.enemies[e.id] || { vx: 0, vy: 0, ax: 0, ay: 0 };
      const d = a6dist(m.x, m.y, e.x, e.y), t = a6clamp(d / (A6.rules.props.homing.speed || 170), 0.08, 0.85);
      const pt = a6predict(e, p, t, true), bearing = a6angleTo(m.x, m.y, pt.x, pt.y);
      const turn = Math.abs(a6angle(bearing - m.angle));
      const s = d + turn * 175 + (e.shield ? 65 : 0) + (p.style === 'erratic' ? 12 : 0);
      if (s < score) { score = s; best = { m, e, pt }; }
    }
  }
  if (!best) return 0;
  const desired = a6angleTo(best.m.x, best.m.y, best.pt.x, best.pt.y);
  const diff = a6angle(desired - best.m.angle);
  return a6clamp(diff * (Math.abs(diff) > 0.55 ? 1.5 : 1.18), -1, 1);
}


/* ========================= GPT 6Astra V7 predictive layer =========================
 * V7 upgrades prediction quality rather than merely adding named features:
 * - multiple enemy motion hypotheses (CV / acceleration / orbit / turning)
 * - uncertainty-aware aim point selection
 * - bounded, wall-aware projectile integration
 * - conservative steerable-missile threat envelope
 * - joint steering optimization for all own homing missiles (one steer controls all)
 * - bounded computation with graceful fallback to the V6 tactical layer
 */
function a7predictTarget(e, p, horizon, me) {
  const t = a6clamp(horizon, 0, 1.35), conf = p ? a6clamp(p.confidence || 0, 0, 1) : 0;
  if (!p || t <= 0) return { x: e.x, y: e.y };
  const speed = Math.min(A6.rules.tank.maxSpeed * 1.35, Math.hypot(p.vx || 0, p.vy || 0));
  const cv = { x: e.x + (p.vx || 0) * t, y: e.y + (p.vy || 0) * t };
  const trust = a6clamp((p.predictability || 0.4) * (0.22 + conf * 0.68), 0.08, 0.86);
  const ca = { x: e.x + (p.vx || 0) * t + 0.5 * (p.ax || 0) * trust * t * t,
               y: e.y + (p.vy || 0) * t + 0.5 * (p.ay || 0) * trust * t * t };
  let orbit = cv;
  if (me) {
    const rx = e.x - me.x, ry = e.y - me.y, rr = Math.max(80, rx * rx + ry * ry);
    const omega = a6clamp(((rx * (p.vy || 0) - ry * (p.vx || 0)) / rr), -2.3, 2.3);
    const ang = omega * t * (p.orbit > 0.28 ? 0.82 : 0.36), cs = Math.cos(ang), sn = Math.sin(ang);
    const tangential = { x: rx * cs - ry * sn, y: rx * sn + ry * cs };
    const radialSpeed = ((p.vx || 0) * rx + (p.vy || 0) * ry) / Math.sqrt(rr);
    const rad = Math.max(60, Math.sqrt(rr) + radialSpeed * t * 0.45);
    const n = Math.max(1, Math.hypot(tangential.x, tangential.y));
    orbit = { x: me.x + tangential.x / n * rad, y: me.y + tangential.y / n * rad };
  }
  const turn = a6clamp(p.turnRate || 0, -3.4, 3.4), heading = a6angle(e.angle + turn * t * 0.52);
  const turning = { x: e.x + Math.cos(heading) * speed * t * 0.78, y: e.y + Math.sin(heading) * speed * t * 0.78 };
  let wcv = 0.25, wca = 0.25, worbit = 0.18, wturn = 0.12;
  if (p.style === 'rusher') { wcv = 0.34; wca = 0.38; worbit = 0.08; wturn = 0.12; }
  else if (p.style === 'kiter') { wcv = 0.30; wca = 0.13; worbit = 0.38; wturn = 0.11; }
  else if (p.style === 'orbiter') { wcv = 0.17; wca = 0.12; worbit = 0.57; wturn = 0.06; }
  else if (p.style === 'erratic') { wcv = 0.48; wca = 0.10; worbit = 0.16; wturn = 0.18; }
  else if (p.style === 'sentry') { wcv = 0.58; wca = 0.08; worbit = 0.10; wturn = 0.16; }
  const learned = conf;
  wca *= 0.25 + learned * 0.75; worbit *= 0.25 + learned * 0.75; wturn *= 0.35 + learned * 0.65;
  wcv = Math.max(0.18, wcv); const sum = wcv + wca + worbit + wturn;
  let x = (cv.x*wcv + ca.x*wca + orbit.x*worbit + turning.x*wturn)/sum;
  let y = (cv.y*wcv + ca.y*wca + orbit.y*worbit + turning.y*wturn)/sum;
  x = a6clamp(x, 22, A6.width - 22); y = a6clamp(y, 22, A6.height - 22);
  // Tank motion cannot pass through walls. If the high-lead estimate crosses one,
  // trust the conservative constant-velocity estimate more than the extrapolation.
  let pathOK = true;
  for (let k=1;k<=4;k++) { const qx=e.x+(x-e.x)*k/4, qy=e.y+(y-e.y)*k/4; if (a6insideWall(qx,qy,20)) { pathOK=false; break; } }
  if (!pathOK) {
    x = cv.x * 0.72 + e.x * 0.28; y = cv.y * 0.72 + e.y * 0.28;
    x = a6clamp(x, 22, A6.width - 22); y = a6clamp(y, 22, A6.height - 22);
  }
  return { x, y };
}

function a7rayAabb(x, y, dx, dy, w, pad) {
  const x1=w.x1-pad, x2=w.x2+pad, y1=w.y1-pad, y2=w.y2+pad;
  let lo=0, hi=1, nx=0, ny=0;
  const tests=[[-dx,x-x1,-1,0],[dx,x2-x,1,0],[-dy,y-y1,0,-1],[dy,y2-y,0,1]];
  for (let i=0;i<4;i++) { const q=tests[i], den=q[0], num=q[1];
    if (Math.abs(den)<1e-9) { if (num<0) return null; continue; }
    const t=num/den;
    if (den<0) { if(t>hi)return null; if(t>lo){lo=t;nx=q[2];ny=q[3];} }
    else { if(t<lo)return null; if(t<hi)hi=t; }
  }
  return lo>=0&&lo<=1&&lo<=hi?{t:lo,nx,ny}:null;
}
function a7moveBounce(x,y,vx,vy,dt,radius) {
  const initial=a6nearWallIndices(x,y)||[];
  for(let pass=0;pass<2;pass++) for(let ii=0;ii<initial.length;ii++) {
    const w=A6.walls[initial[ii]],x1=w.x1-radius,y1=w.y1-radius,x2=w.x2+radius,y2=w.y2+radius;
    if(x>x1&&x<x2&&y>y1&&y<y2) {
      const dl=x-x1,dr=x2-x,du=y-y1,dd=y2-y,m=Math.min(dl,dr,du,dd);
      if(m===dl){x=x1-0.001;if(vx>0)vx=-vx;}else if(m===dr){x=x2+0.001;if(vx<0)vx=-vx;}
      else if(m===du){y=y1-0.001;if(vy>0)vy=-vy;}else{y=y2+0.001;if(vy<0)vy=-vy;}
    }
  }
  let left=dt, bounces=0;
  while(left>1e-5 && bounces<4) {
    const dx=vx*left,dy=vy*left; let best=null;
    const ids0=a6nearWallIndices(x,y), ids1=a6nearWallIndices(x+dx,y+dy), ids=[];
    if(ids0) for(let z=0;z<ids0.length;z++) ids.push(ids0[z]);
    if(ids1) for(let z=0;z<ids1.length;z++) if(!ids.includes(ids1[z])) ids.push(ids1[z]);
    for(let i=0;i<ids.length;i++) { const h=a7rayAabb(x,y,dx,dy,A6.walls[ids[i]],radius); if(h&&(!best||h.t<best.t))best=h; }
    if(!best){x+=dx;y+=dy;left=0;break;}
    x+=dx*best.t;y+=dy*best.t; if(best.nx)vx=-vx;if(best.ny)vy=-vy;
    x+=best.nx*0.002;y+=best.ny*0.002;left*=1-best.t;bounces++;
  }
  return {x,y,vx,vy};
}
function a7slidePoint(x,y,r) {
  const ids=a6nearWallIndices(x,y)||[];
  for(let pass=0;pass<2;pass++) for(let ii=0;ii<ids.length;ii++) { const w=A6.walls[ids[ii]];
    const cx=a6clamp(x,w.x1,w.x2),cy=a6clamp(y,w.y1,w.y2),dx=x-cx,dy=y-cy,d2=dx*dx+dy*dy;
    if(d2>=r*r)continue;
    if(d2>1e-8){const d=Math.sqrt(d2);x+=dx/d*(r-d);y+=dy/d*(r-d);}
    else {const a=x-w.x1,b=w.x2-x,c=y-w.y1,d=w.y2-y,m=Math.min(a,b,c,d);if(m===a)x=w.x1-r;else if(m===b)x=w.x2+r;else if(m===c)y=w.y1-r;else y=w.y2+r;}
  }
  return {x:a6clamp(x,16,A6.width-16),y:a6clamp(y,16,A6.height-16)};
}

function a6dangerForecast(state) {
  const me=state.me, dt=0.055, count=13, list=[], grace=(A6.rules.bullet.ownerImmunity||0.25)+0.05;
  const nearbyBullets=state.bullets.filter(b=>!(b.owner===me.id&&b.kind==='bullet'&&(A6.rules.bullet.life-b.timeLeft)<grace)&&a6projectileRelevant(b.x,b.y,b.vx,b.vy,me));
  nearbyBullets.sort((a,b)=>a6dist2(me.x,me.y,a.x,a.y)-a6dist2(me.x,me.y,b.x,b.y));
  for(let bi=0;bi<Math.min(36,nearbyBullets.length);bi++) { const b=nearbyBullets[bi];
    let x=b.x,y=b.y,vx=b.vx,vy=b.vy;const arr=[];
    for(let k=1;k<=count;k++){const q=a7moveBounce(x,y,vx,vy,dt,b.radius||3);x=q.x;y=q.y;vx=q.vx;vy=q.vy;arr.push({x,y,t:k*dt});}
    list.push({type:b.kind==='frag'?'fragment':'bullet',owner:b.owner,radius:(b.radius||3)+19,points:arr,weight:b.kind==='frag'?1.22:1});
  }
  let bombCount=0; for(const b of state.bombs) {
    if(b.owner===me.id)continue; if(bombCount++>=8)break;
    const fuse=Math.max(0,b.fuseLeft),px=b.x+b.vx*fuse,py=b.y+b.vy*fuse;
    if(!a6projectileRelevant(b.x,b.y,b.vx,b.vy,me)&&a6dist(me.x,me.y,px,py)>260)continue;
    let x=b.x,y=b.y,vx=b.vx,vy=b.vy;const arr=[];
    for(let k=1;k<=count;k++){const t=k*dt,q=a7moveBounce(x,y,vx,vy,dt,5);x=q.x;y=q.y;vx=q.vx;vy=q.vy;arr.push({x,y,t,radius:t>=fuse?78:24,weight:t>=fuse?1.55:0.85});}
    list.push({type:'bomb',owner:b.owner,radius:24,points:arr,weight:1.05});
  }
  const h=A6.rules.props.homing, turnRate=h.turnRate||6, speed=h.speed||170;
  let missileCount=0; for(const m of state.missiles) {
    if(m.owner===me.id||!a6projectileRelevant(m.x,m.y,m.vx,m.vy,me))continue; if(missileCount++>=4)break;
    // A missile's owner can steer it every frame. Forecast a conservative pursuit
    // arc toward our projected position, plus its current straight-line alternative.
    const paths=[];
    for(let mode=0;mode<2;mode++) {
      let x=m.x,y=m.y,a=m.angle;const pts=[];
      for(let k=1;k<=count;k++) {
        const t=k*dt;
        if(mode===1) {
          const tx=me.x+(A6.lastAction.move||0)*Math.cos(me.angle)*A6.rules.tank.maxSpeed*t*0.35;
          const ty=me.y+(A6.lastAction.move||0)*Math.sin(me.angle)*A6.rules.tank.maxSpeed*t*0.35;
          const desired=a6angleTo(x,y,tx,ty),diff=a6angle(desired-a);
          a=a6angle(a+a6clamp(diff,-turnRate*dt,turnRate*dt));
        }
        const q=a7slidePoint(x+Math.cos(a)*speed*dt,y+Math.sin(a)*speed*dt, h.radius||5);x=q.x;y=q.y;
        pts.push({x,y,t,radius:31,weight:mode===1?1.35:0.62});
      }
      paths.push({type:'missile',owner:m.owner,radius:31,points:pts,weight:mode===1?1.25:0.62});
    }
    list.push(paths[0],paths[1]);
  }
  return list;
}
function a6projectileRisk(forecast,x,y,t) {
  let risk=0;const index=a6clamp(Math.round(t/0.055)-1,0,12);
  for(let i=0;i<forecast.length;i++){const th=forecast[i],q=th.points[index];if(!q)continue;const rr=(q.radius||th.radius)+10,d2=a6dist2(x,y,q.x,q.y);if(d2<rr*rr){const d=Math.sqrt(d2);risk+=(1-d/rr)*(q.weight||th.weight)*(1.2-Math.min(0.72,q.t*0.22));}}
  return risk;
}

function a6intercept(me,e,p,speed) {
  let t=a6clamp(a6dist(me.x,me.y,e.x,e.y)/Math.max(1,speed),0.04,1.3),pt={x:e.x,y:e.y};
  for(let i=0;i<5;i++){pt=a7predictTarget(e,p,t,me);t=a6clamp(a6dist(me.x,me.y,pt.x,pt.y)/Math.max(1,speed),0.04,1.3);}
  return {x:pt.x,y:pt.y,time:t,distance:a6dist(me.x,me.y,pt.x,pt.y)};
}
function a6aim(me,target) {
  const p=A6.enemies[target.id]||{vx:0,vy:0,ax:0,ay:0,predictability:0.35,confidence:0};
  const speed=A6.rules.bullet.speed||290, base=a6intercept(me,target,p,speed);
  const scenarios=[
    {pt:a7predictTarget(target,p,base.time,me),w:0.48},
    {pt:{x:target.x+(p.vx||0)*base.time,y:target.y+(p.vy||0)*base.time},w:0.24},
    {pt:a7predictTarget(target,Object.assign({},p,{style:'orbiter'}),base.time,me),w:p.style==='orbiter'?0.2:0.10},
    {pt:a7predictTarget(target,Object.assign({},p,{style:'erratic',predictability:0.2}),base.time,me),w:p.style==='erratic'?0.2:0.08}
  ];
  let px=0,py=0,sw=0;for(const s of scenarios){px+=s.pt.x*s.w;py+=s.pt.y*s.w;sw+=s.w;}px/=sw;py/=sw;
  let spread=0;for(const s of scenarios)spread+=s.w*a6dist(px,py,s.pt.x,s.pt.y);spread/=sw;
  const hitScore=a6clamp((0.94-spread/92)*(0.62+0.38*(p.confidence||0)),0.12,0.94);
  let point={x:px,y:py},direct=a6segmentClear(me.x,me.y,point.x,point.y,5),angle=a6angleTo(me.x,me.y,point.x,point.y),bounce=false,clear=direct;
  if(!direct){const bank=a6oneBounce(me,point);if(bank){point={x:bank.x,y:bank.y};angle=a6angleTo(me.x,me.y,point.x,point.y);clear=true;bounce=true;}}
  // Prediction uncertainty widens the acceptable firing cone only at short range;
  // long uncertain shots are deliberately withheld rather than sprayed blindly.
  const uncertainty=(1-(p.confidence||0))*0.10+(p.zigzag||0)*0.075;
  return {x:point.x,y:point.y,angle,diff:a6angle(angle-me.angle),distance:a6dist(me.x,me.y,point.x,point.y),time:base.time,clear,bounce,confidence:p.confidence||0,uncertainty,spread,hitScore};
}
function a6shouldFire(state,target,aim,mode) {
  if(!target||!aim||!aim.clear)return false;
  const me=state.me,w=me.weapon?me.weapon.type:null;
  if(me.fireCooldown>0.02||me.ammo<=0&&w!=='rapid')return false;
  const p=A6.enemies[target.id]||{},d=aim.distance;
  const base=w==='triple'?0.145:w==='rapid'?0.10:0.067;
  const confidenceFactor=0.72+0.28*(p.confidence||0), score=aim.hitScore==null?0.62:aim.hitScore;
  const tol=base*confidenceFactor*(0.78+0.22*score)+(d<280?0.025:0);
  const range=w==='rapid'?780:w==='triple'?700:620;
  if(d>range)return false;
  if(score<0.20&&d>260&&w!=='rapid')return false;
  if(score<0.31&&d>430&&w!=='rapid')return false;
  if(Math.abs(aim.diff)<tol)return true;
  if(w==='triple'&&d<390&&Math.abs(aim.diff)<0.17)return true;
  if((mode==='survive'||A6.stats.decisions<100)&&d<350&&Math.abs(aim.diff)<0.12)return true;
  return false;
}

function a6steerMissile(state) {
  const all=state.missiles.filter(m=>m.owner===state.me.id);if(!all.length)return 0;
  const enemies=state.enemies.filter(e=>e.alive);if(!enemies.length)return 0;
  const own=all.map(m=>({m,near:Math.min(...enemies.map(e=>a6dist(m.x,m.y,e.x,e.y)))})).sort((a,b)=>a.near-b.near).slice(0,4).map(v=>v.m),turnRate=A6.rules.props.homing.turnRate||6,speed=A6.rules.props.homing.speed||170,dt=0.07,steps=9;
  const predicted=[];
  for(let k=1;k<=steps;k++){const row=[];for(const e of enemies){const p=A6.enemies[e.id]||{};row.push(a7predictTarget(e,p,k*dt,state.me));}predicted.push(row);}
  const candidates=[-1,-0.62,-0.28,0,0.28,0.62,1];let best=0,bestScore=Infinity;
  for(const control of candidates){let total=0;
    for(let mi=0;mi<own.length;mi++){
      const m=own[mi];let x=m.x,y=m.y,a=m.angle,miss=Infinity,hitValue=0;
      for(let k=1;k<=steps;k++){
        a=a6angle(a+control*turnRate*dt);const q=a7slidePoint(x+Math.cos(a)*speed*dt,y+Math.sin(a)*speed*dt,A6.rules.props.homing.radius||5);x=q.x;y=q.y;
        for(let ei=0;ei<enemies.length;ei++){const d=a6dist(x,y,predicted[k-1][ei].x,predicted[k-1][ei].y);if(d<miss)miss=d;}
        if(miss<27){hitValue=1;break;}
      }
      total+=Math.min(380,miss)+(hitValue?-220:0);
    }
    total+=Math.abs(control-(A6.lastSteer||0))*2.5;
    if(total<bestScore){bestScore=total;best=control;}
  }
  A6.lastSteer=best;return best;
}

function init(info) {
  A6.info = info; A6.rules = info.rules; A6.map = info.map;
  A6.walls = info.map.walls || []; A6.cells = info.map.cells || [];
  A6.width = info.map.width; A6.height = info.map.height; A6.cols = info.map.cols; A6.rows = info.map.rows; A6.cell = info.map.cell || 110;
  A6.wallBuckets = new Array(A6.cols * A6.rows);
  for (let i = 0; i < A6.wallBuckets.length; i++) A6.wallBuckets[i] = [];
  const margin = Math.hypot(A6.rules.tank.length * 0.5, A6.rules.tank.width * 0.5) + 20;
  for (let wi = 0; wi < A6.walls.length; wi++) {
    const w = A6.walls[wi];
    const c0 = a6clamp(Math.floor((w.x1 - margin) / A6.cell), 0, A6.cols - 1), c1 = a6clamp(Math.floor((w.x2 + margin) / A6.cell), 0, A6.cols - 1);
    const r0 = a6clamp(Math.floor((w.y1 - margin) / A6.cell), 0, A6.rows - 1), r1 = a6clamp(Math.floor((w.y2 + margin) / A6.cell), 0, A6.rows - 1);
    for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) A6.wallBuckets[rr * A6.cols + cc].push(wi);
  }
  A6.lastTick = -1; A6.lastPos = null; A6.stuck = 0; A6.stuckSign = info.you.id % 2 === 0 ? 1 : -1;
  A6.enemies = Object.create(null); A6.bulletSeen = Object.create(null); A6.targetId = -1;
  A6.mode = 'hunt'; A6.modeSince = 0; A6.dangerMemory = 0; A6.itemTarget = -1;
  A6.lastAction = { move: 0, turn: 0 }; A6.lastSteer = 0; A6.stats = { decisions: 0, samples: 0, shotsSeen: 0, modeChanges: 0 };
  A6.visits = new Array(A6.cols * A6.rows).fill(0); A6.vantageCache = null; A6.patrolGoal = null; A6.patrolUntil = 0;
  if (typeof A71CACHE !== 'undefined') { A71CACHE.enemyPred = []; A71CACHE.targetPred = []; A71CACHE.steps = 0; }
}

function decide(state) {
  const idle = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  try {
    const me = state && state.me;
    if (!me || !me.alive || state.phase !== 'fight') return idle;
    A6.stats.decisions++;
    a6trackEnemies(state);
    if (A6.lastPos && state.tick > A6.lastTick) {
      const moved = a6dist(me.x, me.y, A6.lastPos.x, A6.lastPos.y);
      if (moved < 0.8 && state.time > 0.3) A6.stuck++; else A6.stuck = Math.max(0, A6.stuck - 2);
      if (A6.stuck > 12) { A6.stuck = 0; A6.stuckSign *= -1; }
    }
    A6.lastPos = { x: me.x, y: me.y }; A6.lastTick = state.tick;

    const target = a6target(state);
    const forecast = a6dangerForecast(state);
    const pressure = a6pressure(state, target, forecast);
    let immediateDanger = 0;
    for (const th of forecast) for (const q of th.points) {
      if (q.t > 0.55) continue;
      const d = a6dist(me.x, me.y, q.x, q.y);
      if (d < th.radius + 24) immediateDanger = Math.max(immediateDanger, (1 - d / (th.radius + 24)) * th.weight);
    }
    const modePlan = a6chooseMode(state, target, pressure, immediateDanger);
    const goal = a6strategicGoal(state, target, modePlan.mode, forecast);
    const aim = target ? a6aim(me, target) : null;
    const action = a6move(state, forecast, target, goal, modePlan.mode, aim);
    let move = action.move, turn = action.turn;

    // If wedged, explicitly reverse and rotate; the planner's normal smooth solution can otherwise repeat.
    if (A6.stuck > 5) { move = -0.78; turn = A6.stuckSign; }
    // A strong projectile emergency overrides the strategic destination, not the entire movement model.
    if (immediateDanger > 0.72) {
      const away = { x: 0, y: 0 };
      for (const th of forecast) for (const q of th.points) if (q.t < 0.45) {
        const dx = me.x - q.x, dy = me.y - q.y, d2 = dx * dx + dy * dy;
        if (d2 < 190 * 190) { away.x += dx / Math.max(1, d2) * 2200; away.y += dy / Math.max(1, d2) * 2200; }
      }
      if (Math.hypot(away.x, away.y) > 0.01) {
        const escapeAngle = a6angleTo(0, 0, away.x, away.y), diff = a6angle(escapeAngle - me.angle);
        turn = a6clamp(diff / Math.max(0.03, A6.rules.tank.maxTurnRate * A6.rules.dt), -1, 1);
        move = Math.abs(diff) < 1.25 ? 1 : -0.75;
      }
    }
    A6.dangerMemory = immediateDanger > 0.15 ? Math.max(A6.dangerMemory * 0.65, immediateDanger) : A6.dangerMemory * 0.78;

    let fire = a6shouldFire(state, target, aim, modePlan.mode);
    let useProp = a6useProp(state, target, aim, modePlan.mode, forecast);
    if (useProp) fire = false;
    const steer = a6steerMissile(state);
    // Ammo conservation: when ammo is low, only fire at high-confidence shots.
    if (me.ammo <= 2 && (!me.weapon || me.weapon.type !== 'rapid') && aim && Math.abs(aim.diff) > 0.055) fire = false;
    // Do not spend a single-use weapon while its firing lane is blocked.
    if (useProp && me.weapon && (me.weapon.type === 'laser' || me.weapon.type === 'frag') && (!aim || !aim.clear)) useProp = false;

    A6.lastAction = { move, turn };
    return {
      move: a6clamp(a6num(move, 0), -1, 1),
      turn: a6clamp(a6num(turn, 0), -1, 1),
      fire: !!fire, useProp: !!useProp,
      steer: a6clamp(a6num(steer, 0), -1, 1)
    };
  } catch (err) {
    // Fail-safe: never let a malformed observation disable the bot.
    return { move: a6clamp(A6.lastAction.move || 0, -0.65, 0.65), turn: a6clamp(A6.lastAction.turn || A6.stuckSign * 0.25, -0.65, 0.65), fire: false, useProp: false, steer: 0 };
  }
}
/* ================= GPT 6Astra V7.1 — benchmark-driven combat correction =================
 * Built from the supplied V7 and the 20-game V6/V7 benchmark.
 * Main corrections: continuous gun-heading servo, multi-candidate LOS aiming,
 * OBB-aware movement evaluation, firing-lane positioning, route-cost item utility,
 * less brittle firing gates, and bounded candidate search.
 */
function a71obbRectHit(cx, cy, angle, wall, extra) {
  const hl = A6.rules.tank.length * 0.5, hw = A6.rules.tank.width * 0.5;
  const ux = Math.cos(angle), uy = Math.sin(angle), vx = -uy, vy = ux;
  const wx = (wall.x1 + wall.x2) * 0.5, wy = (wall.y1 + wall.y2) * 0.5;
  const dx = wx - cx, dy = wy - cy, ex = (wall.x2 - wall.x1) * 0.5 + extra, ey = (wall.y2 - wall.y1) * 0.5 + extra;
  const axes = [[ux, uy], [vx, vy], [1, 0], [0, 1]];
  for (let i = 0; i < 4; i++) {
    const ax = axes[i][0], ay = axes[i][1];
    const center = Math.abs(dx * ax + dy * ay);
    const ra = hl * Math.abs(ux * ax + uy * ay) + hw * Math.abs(vx * ax + vy * ay);
    const rb = ex * Math.abs(ax) + ey * Math.abs(ay);
    if (center > ra + rb) return false;
  }
  return true;
}
function a71wallCollision(x, y, a, extra) {
  const ids = a6nearWallIndices(x, y);
  const list = ids || A6.walls.map((_, i) => i);
  for (let i = 0; i < list.length; i++) if (a71obbRectHit(x, y, a, A6.walls[list[i]], extra || 0)) return true;
  return false;
}
function a71visibleFrom(x, y, tx, ty) {
  return a6segmentClear(x, y, tx, ty, 14);
}
function a6strategicGoal(state, target, mode, forecast) {
  const me = state.me;
  // Route-aware item utility: compare actual maze path length and ETA, not straight-line distance.
  let bestItem = null, bestUtility = -Infinity, bestRoute = null;
  if (mode !== 'evade' && mode !== 'survive' && !(target && a6dist(me.x, me.y, target.x, target.y) < 235 && !me.shield)) {
    for (const it of state.items) {
      const route = a6path(me.x, me.y, it.x, it.y);
      if (!route.reachable || route.steps > 14) continue;
      const pathDist = route.steps * A6.cell + a6dist((Math.floor(me.x / A6.cell) + 0.5) * A6.cell, (Math.floor(me.y / A6.cell) + 0.5) * A6.cell, it.x, it.y) * 0.22;
      const direct = a6dist(me.x, me.y, it.x, it.y);
      const travel = Math.max(direct, pathDist), eta = travel / 92 + 0.28;
      if (it.timeLeft < eta + 0.35) continue;
      let value = it.type === 'shield' ? (me.shield ? 0.25 : 3.35) :
        it.type === 'rapid' ? 2.65 : it.type === 'triple' ? 2.45 :
        it.type === 'laser' ? (!me.weapon ? 2.55 : 0.62) :
        it.type === 'homing' ? (!me.weapon ? 2.65 : 0.66) :
        it.type === 'frag' ? 1.55 : 0.92;
      if (me.weapon && (me.weapon.type === 'rapid' || me.weapon.type === 'triple') && me.weapon.timeLeft > eta) value *= 0.55;
      const enemyDist = target ? a6dist(target.x, target.y, it.x, it.y) : 9999;
      const contested = enemyDist + 25 < direct ? 0.52 : 1;
      let risk = a6mineRisk(state, it.x, it.y, eta);
      for (const th of forecast) {
        const idx = a6clamp(Math.round(eta / 0.055) - 1, 0, 12);
        const q = th.points[idx];
        if (q && a6dist(it.x, it.y, q.x, q.y) < (q.radius || th.radius) + 25) risk += 0.7;
      }
      const urgency = a6clamp((it.timeLeft - eta) / 5, 0.35, 1);
      const utility = (value * 185 * urgency * contested) - travel - risk * 105;
      if (utility > bestUtility) { bestUtility = utility; bestItem = it; bestRoute = route; }
    }
  }
  if (bestItem && bestUtility > 12) { A6.itemTarget = bestItem.id; return bestRoute; }
  A6.itemTarget = -1;

  if (!target) {
    // Explore under-visited reachable cells instead of orbiting a fixed point.
    if (!A6.visits) A6.visits = new Array(A6.cols * A6.rows).fill(0);
    const c0 = a6clamp(Math.floor(me.x / A6.cell), 0, A6.cols - 1), r0 = a6clamp(Math.floor(me.y / A6.cell), 0, A6.rows - 1);
    A6.visits[r0 * A6.cols + c0] = Math.min(1000, A6.visits[r0 * A6.cols + c0] + 1);
    let best = null, score = Infinity;
    for (let r = 0; r < A6.rows; r++) for (let c = 0; c < A6.cols; c++) {
      const idx = r * A6.cols + c, x = (c + 0.5) * A6.cell, y = (r + 0.5) * A6.cell;
      const route = a6path(me.x, me.y, x, y); if (!route.reachable) continue;
      const s = route.steps * A6.cell + (A6.visits[idx] || 0) * 155 + a6mineRisk(state, x, y, route.steps * 0.9) * 100;
      if (s < score) { score = s; best = route; }
    }
    if (best) return best;
    const cx = A6.width * 0.5, cy = A6.height * 0.5;
    return a6path(me.x, me.y, cx + Math.cos(A6.stuckSign) * 160, cy + Math.sin(A6.stuckSign) * 160);
  }

  const p = A6.enemies[target.id] || {}, d = a6dist(me.x, me.y, target.x, target.y);
  let preferred = target.weapon === 'laser' || target.weapon === 'homing' ? 455 : 365;
  preferred += a6clamp(p.approach || 0, 0, 1) * 70 + (p.aim || 0) * 28 + (p.weaponThreat || 0) * 38;
  if (p.style === 'rusher') preferred += 42;
  if (p.style === 'kiter') preferred -= 28;
  if (mode === 'kite' || mode === 'survive') preferred += 105;
  if (mode === 'pressure') preferred -= 55;
  preferred = a6clamp(preferred, 270, 560);

  const predicted = a7predictTarget(target, p, a6clamp(d / 520, 0.12, 0.62), me);
  const hasLane = a71visibleFrom(me.x, me.y, predicted.x, predicted.y) || a71visibleFrom(me.x, me.y, target.x, target.y);
  if (d > preferred + 75 && hasLane) return a6path(me.x, me.y, target.x, target.y);
  if (hasLane && d >= preferred - 75 && d <= preferred + 75) {
    const radial = a6angleTo(target.x, target.y, me.x, me.y), side = p.orbit > 0.35 && Math.abs(p.orbitSign || 0) > 0.2 ? -Math.sign(p.orbitSign) : A6.stuckSign;
    return a6path(me.x, me.y, me.x + Math.cos(radial + side * 0.72) * 145, me.y + Math.sin(radial + side * 0.72) * 145);
  }

  // If a wall blocks the target, seek a reachable firing lane around the target.
  let bestVantage = null, bestScore = Infinity;
  const base = a6angleTo(target.x, target.y, me.x, me.y);
  for (let k = 0; k < 16; k++) {
    const ang = base + k * Math.PI * 2 / 16;
    const radius = preferred + (k % 2 ? 28 : -18);
    const x = a6clamp(target.x + Math.cos(ang) * radius, 28, A6.width - 28);
    const y = a6clamp(target.y + Math.sin(ang) * radius, 28, A6.height - 28);
    if (a6insideWall(x, y, 22)) continue;
    const route = a6path(me.x, me.y, x, y); if (!route.reachable || route.steps > 18) continue;
    const los = a71visibleFrom(x, y, target.x, target.y);
    const predictedLos = a71visibleFrom(x, y, predicted.x, predicted.y);
    let s = route.steps * A6.cell + a6dist(x, y, me.x, me.y) * 0.12 + Math.abs(radius - preferred) * 1.2;
    s += a6mineRisk(state, x, y, route.steps * 0.8) * 130;
    if (los || predictedLos) s -= 150;
    else s += 280;
    if (s < bestScore) { bestScore = s; bestVantage = route; }
  }
  if (bestVantage) return bestVantage;
  const radial = a6angleTo(target.x, target.y, me.x, me.y);
  return a6path(me.x, me.y, me.x + Math.cos(radial + A6.stuckSign * 1.1) * 210, me.y + Math.sin(radial + A6.stuckSign * 1.1) * 210);
}
function a6candidateCost(state, forecast, target, goal, control, mode, aim, steps) {
  const me = state.me, dt = 0.08;
  let x = me.x, y = me.y, a = me.angle, cost = 0;
  const maxTurn = A6.rules.tank.maxTurnRate, maxF = A6.rules.tank.maxSpeed, maxR = A6.rules.tank.maxReverseSpeed;
  const nEnemies = state.enemies.length;
  for (let k = 1; k <= steps; k++) {
    a = a6angle(a + control.turn * maxTurn * dt);
    const speed = control.move >= 0 ? control.move * maxF : control.move * maxR;
    const nx = x + Math.cos(a) * speed * dt, ny = y + Math.sin(a) * speed * dt;
    const t = k * dt;
    if (a71wallCollision(nx, ny, a, 0)) cost += 34;
    else if (a71wallCollision(nx, ny, a, 5)) cost += 1.25;
    cost += a6wallRisk(nx, ny, a) * 0.12;
    for (let ei = 0; ei < nEnemies; ei++) {
      const e = state.enemies[ei]; if (!e.alive) continue;
      const ep = A6.enemies[e.id] || { vx: 0, vy: 0 };
      const pred = a7predictTarget(e, ep, t, me), d = a6dist(nx, ny, pred.x, pred.y);
      if (d < 70) cost += (70 - d) * 0.13;
      if (d < 240 && ep.aim > 0.35) cost += (240 - d) * 0.0018;
    }
    cost += a6projectileRisk(forecast, nx, ny, t) * (1.25 + (mode === 'evade' ? 1.8 : 0.55));
    cost += a6mineRisk(state, nx, ny, t) * 1.05;
    if (target) {
      const tp = A6.enemies[target.id] || {};
      const pred = a7predictTarget(target, tp, t, me), d = a6dist(nx, ny, pred.x, pred.y);
      const pref = mode === 'kite' || mode === 'survive' ? 470 : mode === 'pressure' ? 315 : 385;
      cost += Math.abs(d - pref) * 0.0016;
    }
    x = nx; y = ny;
  }
  const goalD0 = a6dist(me.x, me.y, goal.x, goal.y), goalD1 = a6dist(x, y, goal.x, goal.y);
  cost += (goalD1 - goalD0) * (mode === 'evade' ? 0.0013 : 0.0075);
  const goalAngle = a6angleTo(x, y, goal.x, goal.y);
  cost += Math.abs(a6angle(goalAngle - a)) * (mode === 'evade' ? 1.5 : 0.52);
  if (target) {
    const p = A6.enemies[target.id] || {}, pred = a7predictTarget(target, p, steps * dt, me);
    const los = a71visibleFrom(x, y, pred.x, pred.y);
    const aimAngle = a6angleTo(x, y, pred.x, pred.y);
    cost += Math.abs(a6angle(aimAngle - a)) * (los ? 2.15 : 0.65);
    if (los) cost -= 0.48;
    else cost += 0.42;
  }
  if (control.move < -0.1 && mode !== 'evade' && mode !== 'survive') cost += 0.16;
  if (Math.abs(control.turn - A6.lastAction.turn) > 0.95) cost += 0.045;
  if (Math.abs(control.move) < 0.04) cost += 0.10;
  return cost;
}
function a6move(state, forecast, target, goal, mode, aim) {
  const heavy = forecast.length > 20 || a6alive(state) > 4;
  const moves = heavy ? [-1, 0, 1] : [-1, -0.45, 0, 0.45, 1];
  const turns = heavy ? [-1, 0, 1] : [-1, -0.5, 0, 0.5, 1];
  const steps = heavy ? 5 : 8;
  let best = { move: 0, turn: 0, cost: Infinity };
  for (let i = 0; i < moves.length; i++) for (let j = 0; j < turns.length; j++) {
    const mv = moves[i], tr = turns[j];
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, steps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  // Local continuous refinement around the best coarse action.
  for (const dm of [-0.22, 0, 0.22]) for (const dt of [-0.22, 0, 0.22]) {
    if (dm === 0 && dt === 0) continue;
    const mv = a6clamp(best.move + dm, -1, 1), tr = a6clamp(best.turn + dt, -1, 1);
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, steps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  return best;
}
function a6aim(me, target) {
  const p = A6.enemies[target.id] || { vx: 0, vy: 0, ax: 0, ay: 0, predictability: 0.35, confidence: 0 };
  const speed = A6.rules.bullet.speed || 290;
  const base = a6intercept(me, target, p, speed);
  const t = base.time;
  const scenarios = [
    { pt: a7predictTarget(target, p, t, me), w: 0.42, label: 'blend' },
    { pt: { x: target.x + (p.vx || 0) * t, y: target.y + (p.vy || 0) * t }, w: 0.23, label: 'cv' },
    { pt: { x: target.x + (p.vx || 0) * t + 0.5 * (p.ax || 0) * t * t, y: target.y + (p.vy || 0) * t + 0.5 * (p.ay || 0) * t * t }, w: 0.16, label: 'ca' },
    { pt: { x: target.x, y: target.y }, w: 0.19, label: 'current' }
  ];
  let px = 0, py = 0, sw = 0;
  for (const s of scenarios) { px += s.pt.x * s.w; py += s.pt.y * s.w; sw += s.w; }
  px /= sw; py /= sw;
  const mean = { x: a6clamp(px, 22, A6.width - 22), y: a6clamp(py, 22, A6.height - 22) };
  let spread = 0; for (const s of scenarios) spread += s.w * a6dist(mean.x, mean.y, s.pt.x, s.pt.y); spread /= sw;
  const candidates = [{ pt: mean, weight: 0, label: 'mean' }].concat(scenarios);
  let best = null, bestScore = Infinity;
  for (const c of candidates) {
    const pt = { x: a6clamp(c.pt.x, 22, A6.width - 22), y: a6clamp(c.pt.y, 22, A6.height - 22) };
    const direct = a6segmentClear(me.x, me.y, pt.x, pt.y, 5);
    let shot = { x: pt.x, y: pt.y, distance: a6dist(me.x, me.y, pt.x, pt.y), bounce: false }, clear = direct;
    if (!direct) {
      const bank = a6oneBounce(me, pt);
      if (bank) { shot = bank; clear = true; }
    }
    if (!clear) continue;
    const angle = a6angleTo(me.x, me.y, shot.x, shot.y), diff = a6angle(angle - me.angle);
    const deviation = a6dist(pt.x, pt.y, mean.x, mean.y);
    const score = deviation * (0.48 + 0.35 * (1 - (p.confidence || 0))) + shot.distance * 0.025 + Math.abs(diff) * 9 + (shot.bounce ? 18 : 0) - c.weight * 12;
    if (score < bestScore) { bestScore = score; best = { x: shot.x, y: shot.y, angle, diff, distance: shot.distance, time: shot.distance / speed, clear, bounce: shot.bounce, confidence: p.confidence || 0, spread, hitScore: a6clamp(0.92 - spread / 105 - (p.zigzag || 0) * 0.14, 0.18, 0.94), label: c.label }; }
  }
  if (best) {
    best.uncertainty = (1 - (p.confidence || 0)) * 0.075 + (p.zigzag || 0) * 0.055;
    return best;
  }
  const angle = a6angleTo(me.x, me.y, mean.x, mean.y);
  return { x: mean.x, y: mean.y, angle, diff: a6angle(angle - me.angle), distance: a6dist(me.x, me.y, mean.x, mean.y), time: t, clear: false, bounce: false, confidence: p.confidence || 0, spread, hitScore: 0.1, uncertainty: 0.15 };
}
function a6shouldFire(state, target, aim, mode) {
  if (!target || !aim || !aim.clear) return false;
  const me = state.me, weapon = me.weapon ? me.weapon.type : null;
  if (me.fireCooldown > 0.025 || (me.ammo <= 0 && weapon !== 'rapid')) return false;
  const p = A6.enemies[target.id] || {}, d = aim.distance;
  const range = weapon === 'rapid' ? 850 : weapon === 'triple' ? 760 : 690;
  if (d > range) return false;
  const hitRadius = A6.rules.tank.width * 0.5 + A6.rules.bullet.radius + 1.5;
  const geometric = Math.atan2(hitRadius, Math.max(80, d));
  const spreadAllowance = weapon === 'triple' ? 0.055 : weapon === 'rapid' ? 0.018 : 0;
  const uncertainty = (1 - (p.confidence || 0)) * 0.018 + (p.zigzag || 0) * 0.026;
  const tol = a6clamp(geometric + 0.012 + spreadAllowance + uncertainty, 0.035, weapon === 'triple' ? 0.20 : 0.105);
  if (aim.hitScore < 0.18 && d > 300 && weapon !== 'rapid') return false;
  if (Math.abs(aim.diff) <= tol) return true;
  if (weapon === 'triple' && d < 430 && Math.abs(aim.diff) < 0.22) return true;
  if (weapon === 'rapid' && d < 520 && Math.abs(aim.diff) < 0.13) return true;
  if (me.ammo <= 1 && d > 500 && (p.confidence || 0) < 0.35) return false;
  return false;
}
function a6useProp(state, target, aim, mode, forecast) {
  const me = state.me, w = me.weapon;
  if (!w || me.fireCooldown > 0.025 || !target) return false;
  const type = w.type, d = a6dist(me.x, me.y, target.x, target.y), diff = aim ? Math.abs(aim.diff) : Math.PI;
  if (type === 'rapid' || type === 'triple') return false;
  if (type === 'laser') return !!(aim && aim.clear && diff < 0.20 && d < 1250);
  if (type === 'homing') return d > 155 && d < 1350 && diff < 1.05;
  if (type === 'frag') return d < 430 && aim && aim.clear && diff < 0.42 && mode !== 'evade';
  if (type === 'mine') {
    const bearing = a6angleTo(me.x, me.y, target.x, target.y), relative = Math.abs(a6angle(bearing - me.angle));
    return d < 165 && relative > 1.45 && (mode === 'kite' || mode === 'evade' || mode === 'survive');
  }
  return false;
}
function decide(state) {
  const idle = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  try {
    const me = state && state.me;
    if (!me || !me.alive || state.phase !== 'fight') return idle;
    A6.stats.decisions++;
    a6trackEnemies(state);
    if (A6.lastPos && state.tick > A6.lastTick) {
      const moved = a6dist(me.x, me.y, A6.lastPos.x, A6.lastPos.y);
      if (moved < 0.55 && state.time > 0.25) A6.stuck++; else A6.stuck = Math.max(0, A6.stuck - 1.5);
      if (A6.stuck > 14) { A6.stuck = 0; A6.stuckSign *= -1; }
    }
    A6.lastPos = { x: me.x, y: me.y }; A6.lastTick = state.tick;
    if (!A6.visits) A6.visits = new Array(A6.cols * A6.rows).fill(0);
    const vc = a6clamp(Math.floor(me.x / A6.cell), 0, A6.cols - 1), vr = a6clamp(Math.floor(me.y / A6.cell), 0, A6.rows - 1);
    A6.visits[vr * A6.cols + vc] = Math.min(1000, A6.visits[vr * A6.cols + vc] + 0.015);

    const target = a6target(state), forecast = a6dangerForecast(state), pressure = a6pressure(state, target, forecast);
    let immediateDanger = 0;
    for (const th of forecast) for (const q of th.points) {
      if (q.t > 0.42) continue;
      const d = a6dist(me.x, me.y, q.x, q.y);
      if (d < th.radius + 30) immediateDanger = Math.max(immediateDanger, (1 - d / (th.radius + 30)) * th.weight);
    }
    const modePlan = a6chooseMode(state, target, pressure, immediateDanger);
    const goal = a6strategicGoal(state, target, modePlan.mode, forecast);
    const aim = target ? a6aim(me, target) : null;
    const planned = a6move(state, forecast, target, goal, modePlan.mode, aim);
    let move = planned.move, turn = planned.turn;

    // Continuous proportional heading control converts a valid firing lane into actual shots.
    // It is blended with navigation to avoid sacrificing movement in blocked/unsafe situations.
    if (target && aim && aim.clear && immediateDanger < 0.58 && aim.distance < 900) {
      const servo = a6clamp(aim.diff / (A6.rules.tank.maxTurnRate * 0.105), -1, 1);
      const blend = aim.bounce ? 0.42 : (aim.distance < 520 ? 0.62 : 0.52);
      turn = a6clamp(planned.turn * (1 - blend) + servo * blend, -1, 1);
      if (Math.abs(aim.diff) > 0.72 && planned.move > 0.35) move *= 0.68;
    }
    if (A6.stuck > 6) { move = -0.88; turn = A6.stuckSign; }
    if (immediateDanger > 0.72) {
      let ax = 0, ay = 0;
      for (const th of forecast) for (const q of th.points) if (q.t < 0.34) {
        const dx = me.x - q.x, dy = me.y - q.y, d2 = dx * dx + dy * dy;
        if (d2 < 220 * 220) { ax += dx / Math.max(100, d2) * 2800; ay += dy / Math.max(100, d2) * 2800; }
      }
      if (Math.hypot(ax, ay) > 0.01) {
        const escape = a6angleTo(0, 0, ax, ay), diff = a6angle(escape - me.angle);
        turn = a6clamp(diff / Math.max(0.035, A6.rules.tank.maxTurnRate * 0.12), -1, 1);
        move = Math.abs(diff) < 1.35 ? 1 : -0.78;
      }
    }
    A6.dangerMemory = immediateDanger > 0.12 ? Math.max(A6.dangerMemory * 0.66, immediateDanger) : A6.dangerMemory * 0.8;
    let fire = a6shouldFire(state, target, aim, modePlan.mode);
    let useProp = a6useProp(state, target, aim, modePlan.mode, forecast);
    if (useProp) fire = false;
    const steer = a6steerMissile(state);
    if (useProp && me.weapon && (me.weapon.type === 'laser' || me.weapon.type === 'frag') && (!aim || !aim.clear)) useProp = false;
    A6.lastAction = { move, turn };
    return { move: a6clamp(a6num(move, 0), -1, 1), turn: a6clamp(a6num(turn, 0), -1, 1), fire: !!fire, useProp: !!useProp, steer: a6clamp(a6num(steer, 0), -1, 1) };
  } catch (err) {
    return { move: a6clamp(A6.lastAction.move || 0, -0.65, 0.65), turn: a6clamp(A6.lastAction.turn || A6.stuckSign * 0.25, -0.65, 0.65), fire: false, useProp: false, steer: 0 };
  }
}

/* V7.1 performance pass: reuse enemy rollout predictions across candidate actions. */
var A71CACHE = { enemyPred: [], targetPred: [], steps: 0 };
function a8BaseCandidateCostFn(state, forecast, target, goal, control, mode, aim, steps) {
  const me = state.me, dt = 0.08;
  let x = me.x, y = me.y, a = me.angle, cost = 0;
  const maxTurn = A6.rules.tank.maxTurnRate, maxF = A6.rules.tank.maxSpeed, maxR = A6.rules.tank.maxReverseSpeed;
  for (let k = 1; k <= steps; k++) {
    a = a6angle(a + control.turn * maxTurn * dt);
    const speed = control.move >= 0 ? control.move * maxF : control.move * maxR;
    const nx = x + Math.cos(a) * speed * dt, ny = y + Math.sin(a) * speed * dt, t = k * dt;
    if (a71wallCollision(nx, ny, a, 0)) cost += 34;
    else if (a71wallCollision(nx, ny, a, 4)) cost += 0.85;
    cost += a6wallRisk(nx, ny, a) * 0.10;
    for (let ei = 0; ei < state.enemies.length; ei++) {
      const e = state.enemies[ei]; if (!e.alive) continue;
      const row = A71CACHE.enemyPred[ei], pred = row && row[k - 1] ? row[k - 1] : e;
      const d = a6dist(nx, ny, pred.x, pred.y), ep = A6.enemies[e.id];
      if (d < 68) cost += (68 - d) * 0.15;
      if (ep) {
        if (d < 250 && ep.aim > 0.3) cost += (250 - d) * 0.0022;
        const enemyHeading = a6angle(e.angle + a6clamp(ep.turnRate || 0, -3.4, 3.4) * t * 0.35);
        const enemyBearing = a6angleTo(pred.x, pred.y, nx, ny);
        const facingError = Math.abs(a6angle(enemyBearing - enemyHeading));
        if (d < 720 && facingError < 0.58) {
          const weaponBoost = e.weapon === 'laser' || e.weapon === 'homing' ? 0.75 : e.weapon === 'frag' ? 0.42 : 0.12;
          cost += (1 - facingError / 0.58) * (1 - d / 720) * (0.55 + ep.aim * 1.1 + ep.weaponThreat * 0.45 + weaponBoost);
        }
      }
    }
    cost += a6projectileRisk(forecast, nx, ny, t) * (1.38 + (mode === 'evade' ? 2.0 : mode === 'kite' ? 0.82 : 0.48));
    cost += a6mineRisk(state, nx, ny, t) * 0.95;
    if (target) {
      const row = A71CACHE.targetPred, pred = row[k - 1] || target;
      const d = a6dist(nx, ny, pred.x, pred.y), pref = mode === 'kite' || mode === 'survive' ? 465 : mode === 'pressure' ? 315 : 380;
      cost += Math.abs(d - pref) * 0.00155;
    }
    x = nx; y = ny;
  }
  const gd0 = a6dist(me.x, me.y, goal.x, goal.y), gd1 = a6dist(x, y, goal.x, goal.y);
  cost += (gd1 - gd0) * (mode === 'evade' ? 0.00125 : 0.0072);
  cost += Math.abs(a6angle(a6angleTo(x, y, goal.x, goal.y) - a)) * (mode === 'evade' ? 1.45 : 0.50);
  if (target) {
    const pred = A71CACHE.targetPred[steps - 1] || target, los = a71visibleFrom(x, y, pred.x, pred.y);
    cost += Math.abs(a6angle(a6angleTo(x, y, pred.x, pred.y) - a)) * (los ? 2.05 : 0.62);
    cost += los ? -0.42 : 0.36;
  }
  if (control.move < -0.1 && mode !== 'evade' && mode !== 'survive') cost += 0.15;
  if (Math.abs(control.turn - A6.lastAction.turn) > 0.95) cost += 0.04;
  if (Math.abs(control.move) < 0.04) cost += 0.09;
  return cost;
}
function a6move(state, forecast, target, goal, mode, aim) {
  const me = state.me;
  const heavy = forecast.length > 14 || state.enemies.length >= 3 || a6alive(state) > 3, steps = heavy ? 5 : 6;
  A71CACHE.steps = steps; A71CACHE.enemyPred = new Array(state.enemies.length);
  for (let ei = 0; ei < state.enemies.length; ei++) {
    const e = state.enemies[ei], p = A6.enemies[e.id] || { vx: 0, vy: 0, ax: 0, ay: 0, confidence: 0, predictability: 0.2 };
    const row = new Array(steps);
    for (let k = 1; k <= steps; k++) row[k - 1] = e.alive ? a7predictTarget(e, p, k * 0.08, me) : e;
    A71CACHE.enemyPred[ei] = row;
  }
  A71CACHE.targetPred = target ? (A71CACHE.enemyPred[state.enemies.findIndex(e => e.id === target.id)] || []) : [];
  const moves = [-1, 0, 1], turns = heavy ? [-1, 0, 1] : [-1, -0.5, 0, 0.5, 1];
  let best = { move: 0, turn: 0, cost: Infinity };
  for (let i = 0; i < moves.length; i++) for (let j = 0; j < turns.length; j++) {
    const mv = moves[i], tr = turns[j], c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, steps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  for (const [dm, dt] of [[0, -0.2], [0, 0.2], [-0.2, 0], [0.2, 0]]) {
    const mv = a6clamp(best.move + dm, -1, 1), tr = a6clamp(best.turn + dt, -1, 1);
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, steps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  return best;
}
function a6strategicGoal(state, target, mode, forecast) {
  const me = state.me;
  let bestItem = null, bestUtility = -Infinity, bestRoute = null;
  if (mode !== 'evade' && mode !== 'survive' && !(target && a6dist(me.x, me.y, target.x, target.y) < 235 && !me.shield)) {
    for (const it of state.items) {
      const route = a6path(me.x, me.y, it.x, it.y); if (!route.reachable || route.steps > 14) continue;
      const d = a6dist(me.x, me.y, it.x, it.y), travel = Math.max(d, route.steps * A6.cell), eta = travel / 95 + 0.25;
      if (it.timeLeft < eta + 0.35) continue;
      let value = it.type === 'shield' ? (me.shield ? 0.2 : 3.2) : it.type === 'rapid' ? 2.5 : it.type === 'triple' ? 2.35 : it.type === 'laser' || it.type === 'homing' ? (!me.weapon ? 2.5 : 0.58) : it.type === 'frag' ? 1.5 : 0.85;
      if (me.weapon && (me.weapon.type === 'rapid' || me.weapon.type === 'triple') && me.weapon.timeLeft > eta) value *= 0.55;
      const enemyDist = target ? a6dist(target.x, target.y, it.x, it.y) : 9999, contest = enemyDist + 25 < d ? 0.55 : 1;
      let risk = a6mineRisk(state, it.x, it.y, eta);
      const idx = a6clamp(Math.round(eta / 0.055) - 1, 0, 12);
      for (const th of forecast) { const q = th.points[idx]; if (q && a6dist(it.x, it.y, q.x, q.y) < (q.radius || th.radius) + 24) risk += 0.6; }
      const utility = value * 180 * contest - travel - risk * 105;
      if (utility > bestUtility) { bestUtility = utility; bestItem = it; bestRoute = route; }
    }
  }
  if (bestItem && bestUtility > 8) { A6.itemTarget = bestItem.id; return bestRoute; }
  A6.itemTarget = -1;
  if (!target) {
    if (!A6.visits) A6.visits = new Array(A6.cols * A6.rows).fill(0);
    if (!A6.patrolGoal || a6dist(me.x, me.y, A6.patrolGoal.x, A6.patrolGoal.y) < 42 || state.tick >= (A6.patrolUntil || 0)) {
      let best = null, score = Infinity;
      for (let r = 0; r < A6.rows; r++) for (let c = 0; c < A6.cols; c++) {
        const idx = r * A6.cols + c, x = (c + 0.5) * A6.cell, y = (r + 0.5) * A6.cell;
        const s = a6dist(me.x, me.y, x, y) + (A6.visits[idx] || 0) * 180;
        if (s < score && !a6insideWall(x, y, 22)) { score = s; best = { x, y, idx }; }
      }
      if (best) { A6.patrolGoal = { x: best.x, y: best.y }; A6.patrolUntil = state.tick + 24; }
    }
    const c = a6clamp(Math.floor(me.x / A6.cell), 0, A6.cols - 1), r = a6clamp(Math.floor(me.y / A6.cell), 0, A6.rows - 1);
    A6.visits[r * A6.cols + c] = Math.min(1000, (A6.visits[r * A6.cols + c] || 0) + 0.02);
    return A6.patrolGoal ? a6path(me.x, me.y, A6.patrolGoal.x, A6.patrolGoal.y) : { x: A6.width / 2, y: A6.height / 2, reachable: true };
  }
  const p = A6.enemies[target.id] || {}, d = a6dist(me.x, me.y, target.x, target.y);
  let preferred = target.weapon === 'laser' || target.weapon === 'homing' ? 450 : 365;
  preferred += a6clamp(p.approach || 0, 0, 1) * 68 + (p.aim || 0) * 28 + (p.weaponThreat || 0) * 36;
  if (p.style === 'rusher') preferred += 40; if (p.style === 'kiter') preferred -= 25;
  if (mode === 'kite' || mode === 'survive') preferred += 105; if (mode === 'pressure') preferred -= 55;
  preferred = a6clamp(preferred, 270, 555);
  const pred = a7predictTarget(target, p, a6clamp(d / 540, 0.12, 0.55), me);
  const visible = a71visibleFrom(me.x, me.y, pred.x, pred.y) || a71visibleFrom(me.x, me.y, target.x, target.y);
  if (visible && d > preferred + 75) return a6path(me.x, me.y, target.x, target.y);
  if (visible && d >= preferred - 75 && d <= preferred + 75) {
    const radial = a6angleTo(target.x, target.y, me.x, me.y), side = p.orbit > 0.35 ? -Math.sign(p.orbitSign || A6.stuckSign) : A6.stuckSign;
    return a6path(me.x, me.y, me.x + Math.cos(radial + side * 0.72) * 145, me.y + Math.sin(radial + side * 0.72) * 145);
  }
  const myCell = Math.floor(me.x / A6.cell) + Math.floor(me.y / A6.cell) * A6.cols;
  const targetCell = Math.floor(target.x / A6.cell) + Math.floor(target.y / A6.cell) * A6.cols;
  const key = target.id + ':' + myCell + ':' + targetCell;
  if (A6.vantageCache && A6.vantageCache.key === key && state.tick - A6.vantageCache.tick < 9) return A6.vantageCache.route;
  let vantageRoute = null, bestScore = Infinity, base = a6angleTo(target.x, target.y, me.x, me.y);
  for (let k = 0; k < 8; k++) {
    const ang = base + k * Math.PI / 4, radius = preferred + (k % 2 ? 24 : -16);
    const x = a6clamp(target.x + Math.cos(ang) * radius, 28, A6.width - 28), y = a6clamp(target.y + Math.sin(ang) * radius, 28, A6.height - 28);
    if (a6insideWall(x, y, 22)) continue;
    const route = a6path(me.x, me.y, x, y); if (!route.reachable || route.steps > 18) continue;
    const los = a71visibleFrom(x, y, target.x, target.y) || a71visibleFrom(x, y, pred.x, pred.y);
    const s = route.steps * A6.cell + a6dist(me.x, me.y, x, y) * 0.08 + Math.abs(radius - preferred) * 1.1 + a6mineRisk(state, x, y, route.steps * 0.8) * 115 + (los ? -145 : 260);
    if (s < bestScore) { bestScore = s; vantageRoute = route; }
  }
  if (vantageRoute) { A6.vantageCache = { key, tick: state.tick, route: vantageRoute }; return vantageRoute; }
  return a6path(me.x, me.y, target.x, target.y);
}
function a6target(state) {
  const me = state.me; let best = null, bestScore = Infinity;
  for (const e of state.enemies) {
    if (!e.alive) continue;
    const d = a6dist(me.x, me.y, e.x, e.y), p = A6.enemies[e.id];
    const direct = a6segmentClear(me.x, me.y, e.x, e.y, 8);
    const pred = p ? a7predictTarget(e, p, 0.22, me) : e;
    const predLane = a71visibleFrom(me.x, me.y, pred.x, pred.y);
    const lane = direct || predLane;
    const facing = Math.abs(a6angle(a6angleTo(e.x, e.y, me.x, me.y) - e.angle));
    let score = d + (lane ? 0 : 245) + (e.shield ? 62 : 0);
    if (facing < 0.42 && d < 900) score -= 42;
    if (e.weapon === 'laser' || e.weapon === 'homing') score -= d < 900 ? 90 : 35;
    else if (e.weapon === 'frag') score -= d < 500 ? 52 : 18;
    if (p && p.confidence > 0.1) {
      score -= p.aim * 62 * p.confidence;
      score -= Math.max(0, p.approach) * 38 * p.confidence;
      score -= p.weaponThreat * 50 * p.confidence;
      score -= Math.min(34, p.fireRate * 8) * p.confidence;
      score += p.zigzag * 15 * p.confidence;
      if (p.style === 'rusher' && d < 650) score -= 22;
    }
    if (e.id === A6.targetId) score -= 24;
    if (score < bestScore) { bestScore = score; best = e; }
  }
  if (best) A6.targetId = best.id;
  return best;
}
function a6chooseMode(state, target, pressure, danger) {
  const me = state.me, alive = a6alive(state), remaining = Math.max(0, A6.rules.round.timeLimit - state.time);
  const p = target ? A6.enemies[target.id] : null;
  let next = 'hunt';
  if (state.phase === 'ending' || remaining < 9 || (!target && alive <= 1)) next = 'survive';
  else if (danger > 0.64 || pressure.value > 0.84) next = 'evade';
  else if (target && !me.shield && ((p && p.aim > 0.58 && a6dist(me.x, me.y, target.x, target.y) < 610) || pressure.value > 0.43)) next = 'kite';
  else if (target && me.shield && pressure.value < 0.48) next = 'pressure';
  else if (target && p && p.style === 'erratic') next = 'intercept';
  else if (!target) next = 'patrol';
  const urgent = next === 'evade' || next === 'survive';
  if (next !== A6.mode && (urgent || state.tick - A6.modeSince >= 14)) { A6.mode = next; A6.modeSince = state.tick; A6.stats.modeChanges++; }
  return { mode: A6.mode, pressure, alive, remaining };
}
/* ================= GPT 6Astra V8 — multi-threat tactical planner =================
 * V8 adds crossfire-aware movement, threat-weighted target selection, adaptive
 * maneuver sampling, and predictive missile avoidance while preserving V7.1 APIs.
 */
const A8 = { version: '8.0', lastThreat: 0, lastTargetScore: 0 };

function a8enemyThreat(me, e, p) {
  if (!e || !e.alive) return 0;
  const d = a6dist(me.x, me.y, e.x, e.y);
  const bearing = a6angleTo(e.x, e.y, me.x, me.y);
  const face = Math.abs(a6angle(bearing - e.angle));
  const aim = p ? (p.aim || 0) * (p.confidence || 0) : 0;
  const weapon = e.weapon === 'homing' || e.weapon === 'laser' ? 1.0 : e.weapon === 'frag' ? 0.8 : e.weapon === 'mine' ? 0.35 : 0.45;
  const range = d < 260 ? 1 : d < 520 ? 0.82 : d < 850 ? 0.48 : 0.18;
  const facing = Math.max(0, 1 - face / 1.15);
  return range * (0.25 + aim * 0.75 + facing * weapon * 0.65) * (e.shield ? 0.82 : 1);
}

function a6target(state) {
  const me = state.me;
  let best = null, bestScore = Infinity;
  for (const e of state.enemies) {
    if (!e.alive) continue;
    const d = a6dist(me.x, me.y, e.x, e.y);
    const p = A6.enemies[e.id];
    const pred = p ? a7predictTarget(e, p, 0.20, me) : e;
    const losNow = a71visibleFrom(me.x, me.y, e.x, e.y);
    const losPred = a71visibleFrom(me.x, me.y, pred.x, pred.y);
    const aimAngle = Math.abs(a6angle(a6angleTo(me.x, me.y, pred.x, pred.y) - me.angle));
    const threat = a8enemyThreat(me, e, p);
    const rangePenalty = d > 1250 ? (d - 1250) * 0.18 : 0;
    let score = d * 0.82 + rangePenalty + (losNow || losPred ? 0 : 185);
    score += aimAngle * (d < 700 ? 44 : 20);
    score -= threat * 165;
    if (e.weapon === 'laser' || e.weapon === 'homing') score -= d < 950 ? 76 : 25;
    if (e.shield) score += 55;
    if (p && p.confidence > 0.15) {
      score -= (p.aim || 0) * p.confidence * 45;
      score -= Math.max(0, p.approach || 0) * p.confidence * 22;
      score += (p.zigzag || 0) * p.confidence * 12;
    }
    if (e.id === A6.targetId) score -= 30;
    // Avoid selecting a geometrically close but completely sealed target over a clear lane.
    if (!losNow && !losPred) {
      const route = a6path(me.x, me.y, e.x, e.y);
      score += route.reachable ? Math.min(180, route.steps * 7) : 260;
    }
    if (score < bestScore) { bestScore = score; best = e; }
  }
  if (best) { A6.targetId = best.id; A8.lastTargetScore = bestScore; }
  return best;
}

function a6pressure(state, target, forecast) {
  const me = state.me;
  let value = 0, nearest = Infinity, aimers = 0, threatSum = 0, closeCount = 0;
  for (const e of state.enemies) if (e.alive) {
    const d = a6dist(me.x, me.y, e.x, e.y), p = A6.enemies[e.id];
    nearest = Math.min(nearest, d);
    if (d < 300) closeCount++;
    const t = a8enemyThreat(me, e, p); threatSum += t;
    if (p) aimers += (p.aim || 0) * (p.confidence || 0);
    value += t * 0.22;
    if (d < 220) value += (220 - d) / 220 * 0.24;
  }
  value += Math.min(0.28, aimers * 0.09) + Math.max(0, closeCount - 1) * 0.10;
  for (const t of forecast) {
    if (t.type === 'missile') value += 0.18;
    else if (t.type === 'bomb') value += 0.12;
    else if (t.type === 'fragment') value += 0.06;
  }
  if (me.shield) value *= 0.70;
  A8.lastThreat = a6clamp(value, 0, 1);
  return { value: A8.lastThreat, nearest, aimers, threatSum, closeCount };
}

function a6chooseMode(state, target, pressure, danger) {
  const me = state.me, alive = a6alive(state);
  const remaining = Math.max(0, A6.rules.round.timeLimit - state.time);
  let next = 'hunt';
  if (state.phase === 'ending' || remaining < 8 || (!target && alive <= 1)) next = 'survive';
  else if (danger > 0.62 || pressure.value > 0.76 || pressure.closeCount >= 2) next = 'evade';
  else if (target && !me.shield && (pressure.value > 0.37 || (A6.enemies[target.id] && A6.enemies[target.id].aim > 0.52))) next = 'kite';
  else if (target && me.shield && pressure.value < 0.52) next = 'pressure';
  else if (target && A6.enemies[target.id] && A6.enemies[target.id].style === 'erratic') next = 'intercept';
  else if (!target) next = 'patrol';
  const urgent = next === 'evade' || next === 'survive';
  if (next !== A6.mode && (urgent || state.tick - A6.modeSince >= 10)) {
    A6.mode = next; A6.modeSince = state.tick; A6.stats.modeChanges++;
  }
  return { mode: A6.mode, pressure, alive, remaining };
}

function a6candidateCost(state, forecast, target, goal, control, mode, aim, steps) {
  let cost = a8BaseCandidateCostFn(state, forecast, target, goal, control, mode, aim, steps);
  const me = state.me, dt = 0.08;
  let x = me.x, y = me.y, a = me.angle;
  const maxTurn = A6.rules.tank.maxTurnRate, maxF = A6.rules.tank.maxSpeed, maxR = A6.rules.tank.maxReverseSpeed;
  for (let k = 1; k <= Math.min(4, steps); k++) {
    a = a6angle(a + control.turn * maxTurn * dt);
    const speed = control.move >= 0 ? control.move * maxF : control.move * maxR;
    x += Math.cos(a) * speed * dt; y += Math.sin(a) * speed * dt;
    const t = k * dt;
    let crossfire = 0, nearest = Infinity;
    for (let ei = 0; ei < state.enemies.length; ei++) {
      const e = state.enemies[ei]; if (!e.alive) continue;
      const predRow = A71CACHE.enemyPred[ei], ep = predRow && predRow[k - 1] ? predRow[k - 1] : e;
      const d = a6dist(x, y, ep.x, ep.y); nearest = Math.min(nearest, d);
      const profile = A6.enemies[e.id];
      const facing = Math.abs(a6angle(a6angleTo(ep.x, ep.y, x, y) - e.angle));
      const weaponW = e.weapon === 'laser' || e.weapon === 'homing' ? 1.25 : e.weapon === 'frag' ? 1.05 : 0.72;
      if (d < 760 && facing < 0.9) {
        const confidence = profile ? (0.35 + (profile.confidence || 0) * 0.65) : 0.35;
        crossfire += (1 - d / 760) * (1 - facing / 0.9) * weaponW * confidence;
      }
    }
    // Multiple simultaneous firing lanes are much more dangerous than one isolated threat.
    cost += crossfire * (mode === 'evade' || mode === 'survive' ? 1.85 : 1.18) / Math.max(1, steps);
    if (nearest < 175) cost += (175 - nearest) * (mode === 'pressure' ? 0.014 : 0.023) / Math.max(1, steps);
  }
  return cost;
}

function a6move(state, forecast, target, goal, mode, aim) {
  const me = state.me;
  const heavy = forecast.length > 10 || state.enemies.length >= 3;
  const steps = heavy ? 4 : 5;
  A71CACHE.steps = steps;
  A71CACHE.enemyPred = new Array(state.enemies.length);
  for (let ei = 0; ei < state.enemies.length; ei++) {
    const e = state.enemies[ei], p = A6.enemies[e.id] || { vx: 0, vy: 0, ax: 0, ay: 0, confidence: 0, predictability: 0.2 };
    const row = new Array(steps);
    for (let k = 1; k <= steps; k++) row[k - 1] = e.alive ? a7predictTarget(e, p, k * 0.08, me) : e;
    A71CACHE.enemyPred[ei] = row;
  }
  A71CACHE.targetPred = target ? (A71CACHE.enemyPred[state.enemies.findIndex(e => e.id === target.id)] || []) : [];
  const moves = [-1, 0, 1];
  const turns = [-1, -0.5, 0, 0.5, 1];
  let best = { move: 0, turn: 0, cost: Infinity };
  for (let i = 0; i < moves.length; i++) for (let j = 0; j < turns.length; j++) {
    const mv = moves[i], tr = turns[j];
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, steps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  // Small local refinement around the best coarse action.
  for (const [dm, dt] of [[0, -0.18], [0, 0.18], [-0.18, 0], [0.18, 0]]) {
    const mv = a6clamp(best.move + dm, -1, 1), tr = a6clamp(best.turn + dt, -1, 1);
    const c = a6candidateCost(state, forecast, target, goal, { move: mv, turn: tr }, mode, aim, steps);
    if (c < best.cost) best = { move: mv, turn: tr, cost: c };
  }
  return best;
}
/* GPT 6Astra V8.1 — escape geometry, anti-trap and threat horizon pass */
const A81 = { version: '8.1', decisions: 0, escapeBias: 0, lastGoalDist: 0, stagnation: 0 };

function a81segmentRisk(x1, y1, x2, y2, pad) {
  const dx = x2 - x1, dy = y2 - y1;
  let risk = 0;
  const n = 4;
  for (let i = 1; i <= n; i++) {
    const t = i / n, x = x1 + dx * t, y = y1 + dy * t;
    if (a6insideWall(x, y, pad)) risk += (n - i + 1) * 3.5;
  }
  return risk;
}

function a81escapePotential(x, y, angle, me, state) {
  const dirs = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI];
  let best = -Infinity;
  for (let i = 0; i < dirs.length; i++) {
    const a = angle + dirs[i], nx = x + Math.cos(a) * 92, ny = y + Math.sin(a) * 92;
    if (nx < 28 || ny < 28 || nx > A6.width - 28 || ny > A6.height - 28 || a6insideWall(nx, ny, 24)) continue;
    let clearance = 0;
    for (const w of A6.walls) {
      const cx = a6clamp(nx, w.x1, w.x2), cy = a6clamp(ny, w.y1, w.y2);
      clearance = Math.max(clearance, Math.min(130, a6dist(nx, ny, cx, cy)));
    }
    let enemyGap = 800;
    for (const e of state.enemies) if (e.alive) enemyGap = Math.min(enemyGap, a6dist(nx, ny, e.x, e.y));
    const score = Math.min(130, clearance) * 0.22 + Math.min(700, enemyGap) * 0.10 - a81segmentRisk(x, y, nx, ny, 22);
    if (score > best) best = score;
  }
  return best === -Infinity ? -40 : best;
}

function a6candidateCost(state, forecast, target, goal, control, mode, aim, steps) {
  const me = state.me, dt = 0.08;
  let x = me.x, y = me.y, a = me.angle;
  let cost = a8BaseCandidateCostFn(state, forecast, target, goal, control, mode, aim, steps);
  const maxTurn = A6.rules.tank.maxTurnRate;
  const speed = control.move >= 0 ? control.move * A6.rules.tank.maxSpeed : control.move * A6.rules.tank.maxReverseSpeed;
  a = a6angle(a + control.turn * maxTurn * dt * steps);
  x += Math.cos(a) * speed * dt * steps;
  y += Math.sin(a) * speed * dt * steps;
  let nearest = Infinity, crossfire = 0;
  for (const e of state.enemies) if (e.alive) {
    const d = a6dist(x, y, e.x, e.y); nearest = Math.min(nearest, d);
    const p = A6.enemies[e.id];
    const face = Math.abs(a6angle(a6angleTo(e.x, e.y, x, y) - e.angle));
    if (d < 700 && face < 0.82) crossfire += (1 - d / 700) * (1 - face / 0.82) * (p ? 0.55 + (p.confidence || 0) * 0.45 : 0.55);
  }
  cost += crossfire * (mode === 'evade' || mode === 'survive' ? 1.35 : 0.72);
  if (nearest < 190) cost += (190 - nearest) * (mode === 'pressure' && me.shield ? 0.002 : 0.006);
  if (A6.stuck > 3) {
    let exits = 0;
    for (const da of [0, 1.57, 3.14, -1.57]) {
      const ex = x + Math.cos(a + da) * 76, ey = y + Math.sin(a + da) * 76;
      if (ex > 24 && ey > 24 && ex < A6.width - 24 && ey < A6.height - 24 && !a6insideWall(ex, ey, 22)) exits++;
    }
    cost -= exits * 0.055;
    if (control.move < -0.2) cost -= 0.12;
  }
  if (control.move < -0.2 && mode !== 'evade' && mode !== 'survive' && nearest > 260) cost += 0.12;
  return Number.isFinite(cost) ? cost : 1e6;
}

// V8.1 retains the V8 movement sampler; only its evaluation becomes more escape-aware.
