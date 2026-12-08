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


rep("  TAP: 1,           // double-tap shielded enemies\n};",
    "  TAP: 1,           // double-tap shielded enemies\n  TANK: 1,          // shield: take the bullet when that lets me land the killing shot\n  BARREL: 1,        // danger depends more on where his barrel points\n  SWAP: 1,          // item values relative to what I hold\n  DUMP: 1,          // use up a single-use prop just before swapping it\n  LZDENY: 1,        // a laser cannot be dodged: never let anybody else have one\n};")
rep("  LZF: 1,           // enemy laser: stay where his beam cannot sweep to quickly",
    "  LZF: 0,           // enemy laser: stay where his beam cannot sweep to quickly (measured useless: the beam is instant)")

# ---------- laser denial
rep("const ITEM_VALUE = { shield: 130, laser: 150, homing: 115, rapid: 105, triple: 85, frag: 62, mine: 30 };",
    "const ITEM_VALUE = { shield: 130, laser: 190, homing: 115, rapid: 105, triple: 85, frag: 62, mine: 30 };")
rep("  if (type === 'shield') return W.shield ? 0 : v;\n  if (type === 'laser' && LASER_B < 6) v -= 4 * (6 - LASER_B);",
    "  if (type === 'shield') return W.shield ? 0 : v + (K.LZDENY && (anyEnemyHas('laser') || laserItem) ? 50 : 0);")
rep("    if (de < dm * 0.7 - 40) v *= 0.3; else if (de < dm) v *= 0.8;\n    else if (K.DENY && de < dm + 320 && (it.type === 'laser' || it.type === 'homing' || it.type === 'rapid')) v += 30;",
    "    const lz = K.LZDENY && it.type === 'laser';\n    if (de < dm * 0.7 - 40) v *= lz ? 0.5 : 0.3; else if (de < dm) v *= lz ? 1 : 0.8;\n    else if (K.DENY && de < dm + 320 && (it.type === 'laser' || it.type === 'homing' || it.type === 'rapid')) v += lz ? 45 : 30;")
rep("  // ---- pick the enemy to work on\n  let best = null, bs = -1e18;",
    "  // ---- pick the enemy to work on\n  laserItem = null;\n  for (let i = 0; i < ITEMS.length; i++) if (ITEMS[i].type === 'laser') laserItem = ITEMS[i];\n  let best = null, bs = -1e18;")
rep("    if (msActive && e === msTarget) sc += 70;",
    "    if (msActive && e === msTarget) sc += 70;\n    if (K.LZDENY) {\n      if (e.weapon === 'laser') sc += 110;\n      else if (laserItem) { const dl = pathPx(e.x, e.y, laserItem.x, laserItem.y); if (dl < 340) sc += 130 - dl * 0.3; }\n    }")
rep("let goalItem = null, patience = 0, lastShotTime = 0;", "let goalItem = null, patience = 0, lastShotTime = 0, laserItem = null;")
rep("    const d = pathPx(e.x, e.y, it.x, it.y);\n    if (d < bd) { bd = d; best = it; }",
    "    let d = pathPx(e.x, e.y, it.x, it.y);\n    if (K.LZDENY && it.type === 'laser') d *= 0.6;\n    if (d < bd) { bd = d; best = it; }")
rep("  D_NEAR = near; D_FAR = far;\n  buildLaserField();",
    "  if (K.LZDENY && goalItem && goalItem.type === 'laser') DNG_SCALE *= 0.7;      // worth some risk\n  D_NEAR = near; D_FAR = far;\n  buildLaserField();")

# ---------- double tap: the bullet already on its way only strips the shield, the next one kills
rep("""    for (let m = 0; m < TK; m++) {
      const w = trW[m] * (trDead[m] ? 0.3 : 1);
      den += w;
      if (trHit[m] && (!trDead[m] || trHit[m] <= trDead[m])) numr += w * hitWorth(TARGET, trHit[m]);
    }""", """    const sh = K.TAP && TARGET.shield;
    for (let m = 0; m < TK; m++) {
      const dead = trDead[m], w = trW[m] * (dead && !sh ? 0.3 : 1);
      den += w;
      if (!trHit[m]) continue;
      if (!dead || trHit[m] <= dead) numr += w * hitWorth(TARGET, trHit[m]);
      else if (sh) numr += w * (1 - 0.45 * (trHit[m] / HE));
    }""")

# ---------- barrel-aware danger
rep("    const c = (dx * DGC[i] + dy * DGS[i]) / (dist + 1e-6);\n    g *= 0.6 + 0.4 * (c > 0 ? c : 0);",
    "    const c = (dx * DGC[i] + dy * DGS[i]) / (dist + 1e-6);\n    if (K.BARREL) g *= 0.5 + 0.5 * (c > 0 ? c : 0) + (c > 0.92 ? 0.2 : 0); else g *= 0.6 + 0.4 * (c > 0 ? c : 0);")

# ---------- item value relative to the weapon in hand
rep("""  if (W.weapon) {
    const mine = WEAPON_RANK[W.weapon] || 0, rk = WEAPON_RANK[type] || 0;
    const timed = W.weapon === 'rapid' || W.weapon === 'triple';
    if (timed && W.weaponT < 1.5) return v;""", """  if (W.weapon && K.SWAP) {
    const timed = W.weapon === 'rapid' || W.weapon === 'triple';
    if ((WEAPON_RANK[type] || 0) <= (WEAPON_RANK[W.weapon] || 0) && !(timed && W.weaponT < 1.5)) return 0;
    const cur = (ITEM_VALUE[W.weapon] || 0) * (timed ? clamp(W.weaponT / 7, 0, 1) : 1);
    v -= 0.75 * cur;
    return v > 0 ? v : 0;
  }
  if (W.weapon) {
    const mine = WEAPON_RANK[W.weapon] || 0, rk = WEAPON_RANK[type] || 0;
    const timed = W.weapon === 'rapid' || W.weapon === 'triple';
    if (timed && W.weaponT < 1.5) return v;""")

# ---------- frag: the longer it is held the less perfect the throw has to be
rep("  if (bestV >= 0.55) { act.useProp = true; act.fire = false; act.turn = bestT; BTR[0] = bestT; return true; }",
    "  if (bestV >= mmax(0.3, 0.55 - 0.03 * mmax(0, W.time - W.pickAt - 3))) { act.useProp = true; act.fire = false; act.turn = bestT; BTR[0] = bestT; return true; }")

# ---------- shield tanking, decided once the firing solution is known
rep("  planMotion(tStart, budgetMs);\n\n  const act =",
    """  if (K.TANK && W.shield && TARGET && !TARGET.shield && lastAimOk && aimVal >= 0.4 && aimTau <= 12 && W.ammoNext >= 1 && (ALIVE.length <= 2 || TARGET.dist < 260)) W_SHIELD_K = 450;
  planMotion(tStart, budgetMs);

  const act =""")

# ---------- dump a single-use prop that is about to be replaced
rep("      if (wp === 'laser') done = useLaser(act);",
    """      if (K.DUMP && goalItem && goalItem.type !== 'shield' && W.canProp && (wp === 'homing' || wp === 'mine') && hypot(goalItem.x - W.mx, goalItem.y - W.my) < 62) {
        poseAfter(BMV[0], BTR[0]);
        if (wp === 'mine' || segClear(p1x, p1y, p1x + p1c * 46, p1y + p1s * 46, HM_R)) { act.useProp = true; act.fire = false; done = true; }
      }
      if (done) { /* prop released */ }
      else if (wp === 'laser') done = useLaser(act);""")

# ---------- warm-up covers the new code paths
rep("st.missiles.push({ id: id++, owner: 3, x: q2[0], y: q2[1], vx: HM_SPD, vy: 0, timeLeft: 5 });",
    "st.missiles.push({ id: id++, owner: (it & 3) === 0 ? 0 : 3, x: q2[0], y: q2[1], angle: 0, vx: HM_SPD, vy: 0, timeLeft: 5 });")
rep("alive: true, ammo: 3 + (it & 1), ammoRegenIn: 0.5,", "alive: true, ammo: (it % 3) === 0 ? AMMO_MAX : 3 + (it & 1), ammoRegenIn: 0.5,")
rep("  lzOn = false; losSeen = 0;", "  laserItem = null; lzOn = false; losSeen = 0;")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
