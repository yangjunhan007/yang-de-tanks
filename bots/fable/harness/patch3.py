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


rep("  DENY: 1,          // take strong items an enemy is about to get\n};",
    "  DENY: 1,          // take strong items an enemy is about to get\n  PEEK: 1,          // stalemate: drive to a firing position\n  LOB: 1,           // stalemate: long bank shots from several directions\n  LOBK: 200,\n};")

# ---------- stalemate state
rep("let goalItem = null, patience = 0, lastShotTime = 0;",
    "let goalItem = null, patience = 0, lastShotTime = 0;\nlet losSeen = 0, losSince = 0, peekOn = false, peekX = 0, peekY = 0, peekTick = -99, PRESS = 0;")

rep("// ============================================================ strategy",
    """// ============================================================ stalemate breaking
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
  const maxK = K.LOBK | 0, N = 240, per = 48;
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

// ============================================================ strategy""")

# ---------- pressure and peek goal
rep("    if (URG > 0 && W.ammoNext >= 2) {\n      const f = 1 - 0.45 * URG;",
    """    // how long has this been a stand-off?
    if (e.los) { if (losSince === 0) losSince = W.time; losSeen = W.time; } else losSince = 0;
    const noLos = W.time - losSeen;
    PRESS = URG;
    if (nA <= 2 && W.ammoNext >= 4) PRESS = mmax(PRESS, clamp((noLos - 4) / 9, 0, 0.6));
    if (K.PEEK && !goalItem && e.weapon !== 'laser' && nMs === 0 && (nA <= 2 || URG > 0.3)) {
      if (!peekOn && noLos > 3.2 && W.ammoNext >= mmin(AMMO_MAX, 5)) { peekOn = true; peekTick = -99; }
      else if (peekOn && ((e.los && W.time - losSince > 0.9) || W.ammoNext < 3)) peekOn = false;
    } else peekOn = false;
    if (URG > 0 && W.ammoNext >= 2) {
      const f = 1 - 0.45 * URG;""")
rep("  else if (e) { gt = 2; gx = e.x; gy = e.y; }\n  GOAL_T = gt; GOAL_X = gx; GOAL_Y = gy;",
    """  else if (e) {
    gt = 2; gx = e.x; gy = e.y;
    if (peekOn) {
      if (W.tick - peekTick >= 20) { if (findPeek(e)) peekTick = W.tick; else peekOn = false; }
      if (peekOn) { gt = 1; gx = peekX; gy = peekY; }
    }
  }
  GOAL_T = gt; GOAL_X = gx; GOAL_Y = gy;""")

# ---------- barrel + trigger
rep("    if (W.weapon === 'laser') {\n      laserPlan();",
    """    if (lobWanted()) {
      lobSearch(TARGET);
      if (lobOk && !(lastAimOk && aimVal > 0.09)) { AIM_ON = true; AIM_T = lobA; AIM_W = mmax(AIM_W, 34); AIM_K = 26; }
    } else lobOk = false;
    if (W.weapon === 'laser') {
      laserPlan();""")
rep("      if (!done && !(missileMode && W.ammoNext <= 1 && missileDist < 300)) fireDecision(act);",
    "      if (!done && !(missileMode && W.ammoNext <= 1 && missileDist < 300)) { fireDecision(act); if (!act.fire && lobOk && lobWanted()) lobFire(act); }")
rep("  msActive = false; msTarget = null; msEta = 1e9; nMym = 0; lastBloodTime = 0; prevAliveCount = 0;",
    "  msActive = false; msTarget = null; msEta = 1e9; nMym = 0; lastBloodTime = 0; prevAliveCount = 0;\n  losSeen = 0; losSince = 0; peekOn = false; peekTick = -99; PRESS = 0; lobOk = false; lobLastT = -9; lobScan = 0;")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
