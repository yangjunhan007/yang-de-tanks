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


# ---------- switches: the two features that measured negative are off by default
rep("  PEEK: 1,          // stalemate: drive to a firing position", "  PEEK: 0,          // stalemate: drive to a firing position (measured negative: off)")
rep("  ADV: 1,           // attack / defend by ammo advantage", "  ADV: 0,           // attack / defend by ammo advantage (measured negative: off)")
rep("  HOTPEEK: 1,       // holding laser / rapid / triple: go and get a line of fire\n};",
    "  HOTPEEK: 1,       // holding laser / rapid / triple: go and get a line of fire\n  LZF: 1,           // enemy laser: stay where his beam cannot sweep to quickly\n  LZW: 1.6,\n  TAP: 1,           // double-tap shielded enemies\n};")

# ---------- item values (measured: a laser decides the round, a guided missile is strong)
rep("const ITEM_VALUE = { shield: 130, laser: 100, homing: 108, rapid: 96, triple: 82, frag: 62, mine: 30 };",
    "const ITEM_VALUE = { shield: 130, laser: 150, homing: 115, rapid: 105, triple: 85, frag: 62, mine: 30 };")
rep("    else if (K.DENY && de < dm + 260 && (it.type === 'laser' || it.type === 'homing' || it.type === 'rapid')) v += 22;",
    "    else if (K.DENY && de < dm + 320 && (it.type === 'laser' || it.type === 'homing' || it.type === 'rapid')) v += 30;")

# ---------- hot weapons look for a line of fire even though plain peeking is off
rep("    if (K.PEEK && !goalItem && nMs === 0 && (hot || (e.weapon !== 'laser' && (nA <= 2 || URG > 0.3)))) {",
    "    if ((K.PEEK || hot) && !goalItem && nMs === 0 && (hot || (e.weapon !== 'laser' && (nA <= 2 || URG > 0.3)))) {")

# ---------- shielded enemies: two quick hits are needed, so do not be shy about the first
rep("  SHIELD_HITW = W.ammoNext >= 5 ? 0.5 : 0.38;",
    "  SHIELD_HITW = W.ammoNext >= 5 ? (K.TAP ? 0.62 : 0.5) : W.ammoNext >= 3 && K.TAP ? 0.48 : 0.38;")

# ---------- laser sweep field
rep("function dangerAt(x, y) {\n  if (nDng === 0) return 0;\n  let d = 0; const bp = blockOf(x, y);",
    """// laser sweep field: for every nav node, how far (rad) the nearest laser holder must turn before a beam crosses it
let LZG = null, lzOn = false;
function buildLaserField() {
  lzOn = false;
  if (!K.LZF) return;
  for (let i = 0; i < ALIVE.length; i++) {
    const e = ALIVE[i]; if (e.weapon !== 'laser') continue;
    if (!LZG || LZG.length !== NN) LZG = new Float32Array(NN);
    if (!lzOn) { LZG.fill(9); lzOn = true; }
    const N = 144;
    for (let q = 0; q < N; q++) {
      const ang = q * TAU / N - PI, dl = abs(normAngle(ang - e.a));
      laserPath(e.x, e.y, ang);
      for (let sg = 0; sg + 1 < lzN; sg++) {
        const ax = lzX[sg], ay = lzY[sg], bx = lzX[sg + 1], by = lzY[sg + 1], len = hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        const stp = NG * 0.5, ux = (bx - ax) / len * stp, uy = (by - ay) / len * stp, nst = ceil(len / stp);
        let px = ax, py = ay;
        for (let u = 0; u <= nst; u++, px += ux, py += uy) {
          const ix = (px / NG) | 0, iy = (py / NG) | 0;
          if (ix < 0 || iy < 0 || ix >= NGW || iy >= NGH) continue;
          const n = iy * NGW + ix;
          if (dl < LZG[n]) LZG[n] = dl;
        }
      }
    }
  }
}
function laserExposure(x, y) {
  let ix = (x / NG) | 0, iy = (y / NG) | 0;
  if (ix < 0) ix = 0; else if (ix >= NGW) ix = NGW - 1;
  if (iy < 0) iy = 0; else if (iy >= NGH) iy = NGH - 1;
  let m = LZG[iy * NGW + ix];
  // the hull is wider than one node: look at the four neighbours too
  if (ix > 0 && LZG[iy * NGW + ix - 1] < m) m = LZG[iy * NGW + ix - 1];
  if (ix + 1 < NGW && LZG[iy * NGW + ix + 1] < m) m = LZG[iy * NGW + ix + 1];
  if (iy > 0 && LZG[(iy - 1) * NGW + ix] < m) m = LZG[(iy - 1) * NGW + ix];
  if (iy + 1 < NGH && LZG[(iy + 1) * NGW + ix] < m) m = LZG[(iy + 1) * NGW + ix];
  return m > 8 ? 0 : 1 - 0.55 * (m / PI);
}
function dangerAt(x, y) {
  if (nDng === 0) return 0;
  let d = lzOn ? K.LZW * laserExposure(x, y) : 0; const bp = blockOf(x, y);""")
rep("    if (DGL[i] && g < 0.8) g = 0.8;\n", "    if (DGL[i] && !lzOn && g < 0.8) g = 0.8;\n")
rep("  D_NEAR = near; D_FAR = far;\n  buildDanger();", "  D_NEAR = near; D_FAR = far;\n  buildLaserField();\n  buildDanger();")

# an enemy that is about to pick up a strong weapon is a prime target while he drives there
rep("            itmW = (e.spd > 40 && hd < 0.6) ? 4 : 1.3;",
    "            itmW = (e.spd > 40 && hd < 0.6) ? ((itm.type === 'laser' || itm.type === 'homing' || itm.type === 'rapid') ? 6 : 4) : 1.3;")

rep("  losSeen = 0; losSince = 0; peekOn = false;", "  lzOn = false; losSeen = 0; losSince = 0; peekOn = false;")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
