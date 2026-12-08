# -*- coding: utf-8 -*-
import io, sys
p = 'Fable 5.2bot V2.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new):
    global s
    if s.count(old) != 1:
        print('MISMATCH', s.count(old), repr(old[:90]))
        sys.exit(1)
    s = s.replace(old, new)


def between(a, b):
    i = s.index(a)
    j = s.index(b, i)
    return s[i:j]


rep("const SHIELD_TICKS = 0;\nlet W_SHIELD_K = W_SHIELD, VS_SCALE = 1;",
    "let W_SHIELD_K = W_SHIELD, VS_SCALE = 1, FIRE_SCALE = 1, URG = 0;\nconst FM = [1, 1, -1, -1, 0.5, -0.5], FT = [0.5, -0.5, 0.5, -0.5, 0, 0];")

# ---------- point-blank gate
rep("    for (let i = 0; i < ALIVE.length && i < 3; i++) {\n      const e = ALIVE[i];\n      if (e.dist > 210) continue;",
    "    for (let i = 0; K.PB && i < ALIVE.length && i < 3; i++) {\n      const e = ALIVE[i];\n      if (e.dist > 210) continue;")
rep("const wgt = W_VS * (da < 0.25 ? 1.7 : 1.05) * (canNow ? 1.15 : 1);",
    "const wgt = K.PBW * W_VS * (da < 0.25 ? 1.7 : 1.05) * (canNow ? 1.15 : 1);")

# ---------- habits gate
rep("if (hs > 3) habit = clamp(", "if (K.HABIT && hs > 3) habit = clamp(")

# ---------- laser holders are dangerous at any range
rep("const DGB = new Int32Array(16);", "const DGB = new Int32Array(16), DGL = new Uint8Array(16);")
rep("    if (e === TARGET) w *= TARGET_DNG;\n    DGW[nDng] = w; nDng++;",
    "    if (e === TARGET) w *= TARGET_DNG;\n    DGL[nDng] = e.weapon === 'laser' ? 1 : 0;\n    DGW[nDng] = w; nDng++;")
rep("    const c = (dx * DGC[i] + dy * DGS[i]) / (dist + 1e-6);\n    g *= 0.6 + 0.4 * (c > 0 ? c : 0);",
    "    if (DGL[i] && g < 0.8) g = 0.8;\n    const c = (dx * DGC[i] + dy * DGS[i]) / (dist + 1e-6);\n    g *= 0.6 + 0.4 * (c > 0 ? c : 0);")

# ---------- cell path helper + item track
rep("// ============================================================ enemy tracks",
    """function nextCell(c, goal) {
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
    const d = pathPx(e.x, e.y, it.x, it.y);
    if (d < bd) { bd = d; best = it; }
  }
  return best;
}

// ============================================================ enemy tracks""")
rep("""  for (let m = 0; m < TK; m++) {
    const base = m * HE1;
    let mv = MAN_M[m], tr = MAN_T[m];
    if (m === 0) { mv = e.mv; tr = e.tr; }
    tkSet(e.x, e.y, e.a);
    trX[base] = tkx; trY[base] = tky; trC[base] = tkcs; trS[base] = tksn;
    if (mv === 0 && tr === 0)""", """  const itm = K.ITEMTRK ? itemFor(e) : null;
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
            itmW = (e.spd > 40 && hd < 0.6) ? 4 : 1.3;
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
    else if (mv === 0 && tr === 0)""")
rep("  trW[0] = wp + rest; trW[1] = rest * 1.5;\n  // which maneuvers",
    "  trW[0] = wp + rest; trW[1] = rest * 1.5;\n  if (itmW > 0) trW[TK - 1] = rest * itmW;\n  // which maneuvers")

# ---------- enemy missiles are steered by their owner now
rep("""  const mc = cellIdx(m.x, m.y);
  let bestKey""", """  const dm = hypot(W.mx - m.x, W.my - m.y);
  if (dm < 330 && abs(normAngle(atan2(W.my - m.y, W.mx - m.x) - atan2(m.vy, m.vx))) < 0.6) return true;
  if (dm < 120) return true;
  const mc = cellIdx(m.x, m.y);
  let bestKey""")

# ---------- planner: finer candidates
rep("  for (let c = 0; c < 9; c++) { resetSim(); simRun(1, HP, 0, CM[c], CT[c]); consider(0); }\n  // --- stage B",
    "  for (let c = 0; c < 9; c++) { resetSim(); simRun(1, HP, 0, CM[c], CT[c]); consider(0); }\n  if (K.FINE) for (let c = 0; c < 6; c++) { resetSim(); simRun(1, HP, 0, FM[c], FT[c]); consider(0); }\n  // --- stage B")

# ---------- strategy: target choice + stand-off
rep("    if (e === TARGET) sc += 80;\n    if (sc > bs) { bs = sc; best = e; }",
    "    if (e === TARGET) sc += 80;\n    if (msActive && e === msTarget) sc += 70;\n    if (sc > bs) { bs = sc; best = e; }")
old = between("  // ---- stand-off distances", "  D_NEAR = near; D_FAR = far;")
new = """  // ---- stand-off distances and how much risk to take
  let near = 175, far = 255;
  TARGET_DNG = 0.4; DNG_SCALE = 1; VS_SCALE = 1; W_SHIELD_K = W_SHIELD; FIRE_SCALE = 1;
  SHIELD_HITW = W.ammoNext >= 5 ? 0.5 : 0.38;
  if (nA >= 4) { near = 215; far = 320; DNG_SCALE = 1.25; }
  else if (nA >= 2) { near = 195; far = 285; DNG_SCALE = 1.1; }
  // only the last tank standing scores: once the clock runs down a draw is worth as little as a loss
  URG = 0;
  if (K.URG && nA > 0) {
    const left = TIME_LIMIT - W.time, t1 = 10 * nA + 16, t0 = 4 * nA + 5;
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
    }
    if (W.weapon === 'rapid' || W.weapon === 'triple') { near -= 30; far -= 40; TARGET_DNG *= 0.6; }
    if (W.weapon === 'rapid' && K.SHPUSH && e.weapon !== 'laser') { near -= 20; far -= 30; }
    if (W.ammoNext <= 0 && W.weapon !== 'rapid') { near += 70; far += 90; TARGET_DNG = 1; if (K.LOWAM && !empty) DNG_SCALE *= 1.5; }
    else if (K.LOWAM && W.ammoNext <= 1 && W.weapon !== 'rapid' && e.ammo >= 2) { near += 35; far += 45; DNG_SCALE *= 1.2; }
    // nothing to shoot at for a while: close in a little
    const idle = W.time - lastShotTime;
    if (idle > 5 && nA <= 2) { const cut = mmin(90, (idle - 5) * 12); far -= cut; near -= cut * 0.6; }
    if (URG > 0 && W.ammoNext >= 2) {
      const f = 1 - 0.45 * URG;
      near *= f; far *= f; DNG_SCALE *= 1 - 0.6 * URG; VS_SCALE *= 1 - 0.5 * URG; FIRE_SCALE = 1 - 0.55 * URG;
    }
    if (near < 60) near = 60; if (far < near + 45) far = near + 45;
  }
"""
s = s.replace(old, new)

# ---------- fire threshold
old = between("function fireThreshold(dying) {", "function anyEnemyHas(type)")
new = """function fireThreshold(dying) {
  if (dying) return 0.02;
  if (W.weapon === 'rapid') return 0.06;
  const a = W.ammoNext;
  let th;
  if (K.RESERVE) {
    // spend freely while the magazine is full (regeneration is wasted then), hold the last rounds for sure things
    if (a >= AMMO_MAX) th = 0.09;
    else th = 0.10 + 0.50 * Math.pow((AMMO_MAX - a) / mmax(1, AMMO_MAX - 1), 1.25);
  } else th = a >= AMMO_MAX ? 0.10 : a === AMMO_MAX - 1 ? 0.17 : a === AMMO_MAX - 2 ? 0.25 : a === 2 ? 0.38 : 0.55;
  if (W.weapon === 'triple') th *= 0.75;
  if (a <= 1 && (nMs > 0 || anyEnemyHas('homing'))) th = 0.8;
  if (W.enemiesAlive >= 4) th += 0.03;
  th *= FIRE_SCALE;
  if (K.COMBO && msActive && msTarget === TARGET && msEta < 1.6 && a >= 2) th *= 0.55;   // he is busy with my missile
  return th;
}
"""
s = s.replace(old, new)

# ---------- missile guidance (replace placeholder)
old = between("// ---- steering my own homing missiles", "// ---- single-use props")
new = """// ---- steering my own homing missiles (the engine turns every missile I own by the same `steer`)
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

"""
s = s.replace(old, new)

# ---------- homing launch
old = between("function useHoming(act) {", "function useFrag(act) {")
new = """function useHoming(act) {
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
"""
s = s.replace(old, new)

# ---------- core wiring
rep("  buildThreats();\n\n  // ---- what should the barrel be doing?",
    "  buildThreats();\n  const steer = missileGuide();\n\n  // ---- what should the barrel be doing?")
rep("  const act = { move: BMV[0], turn: BTR[0], fire: false, useProp: false };\n  if (W.phase === 'fight') {",
    "  const act = { move: BMV[0], turn: BTR[0], fire: false, useProp: false, steer: steer };\n  if (W.phase === 'fight') {")
rep("  return { move: clamp(mv, -1, 1), turn: clamp(tr, -1, 1), fire: !!a.fire, useProp: !!a.useProp };",
    "  return { move: clamp(mv, -1, 1), turn: clamp(tr, -1, 1), fire: !!a.fire, useProp: !!a.useProp, steer: clamp(num(a.steer, 0), -1, 1) };")
rep("  TARGET = null; goalItem = null; prevOk = false;",
    "  msActive = false; msTarget = null; msEta = 1e9; nMym = 0; lastBloodTime = 0; prevAliveCount = 0;\n  TARGET = null; goalItem = null; prevOk = false;")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
