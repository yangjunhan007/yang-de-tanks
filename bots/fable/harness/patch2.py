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


rep("  COMBO: 1,         // bullets + missile combination\n};",
    "  COMBO: 1,         // bullets + missile combination\n  CQ: 1,            // close quarters: keep the gun on him instead of running with my back turned\n  CQW: 1.2,\n  DENY: 1,          // take strong items an enemy is about to get\n};")

# line of sight to the target, used by the close-quarters logic
rep("  TARGET = best;\n  const nA = ALIVE.length;",
    "  TARGET = best;\n  if (best) best.los = segClear(W.mx, W.my, best.x, best.y, BR);\n  const nA = ALIVE.length;")

# item denial: strong weapons are worth taking just so that nobody else has them
rep("    if (de < dm * 0.7 - 40) v *= 0.3; else if (de < dm) v *= 0.8;",
    "    if (de < dm * 0.7 - 40) v *= 0.3; else if (de < dm) v *= 0.8;\n    else if (K.DENY && de < dm + 260 && (it.type === 'laser' || it.type === 'homing' || it.type === 'rapid')) v += 22;")
rep("function itemValueFor(type) {\n  let v = ITEM_VALUE[type] || 0;\n  if (type === 'shield') return W.shield ? 0 : v;",
    "function itemValueFor(type) {\n  let v = ITEM_VALUE[type] || 0;\n  if (type === 'shield') return W.shield ? 0 : v;\n  if (type === 'laser' && LASER_B < 6) v -= 4 * (6 - LASER_B);")

# while my missile is hunting, the hull stays careful: the missile needs me alive to be steered
rep("    if (near < 60) near = 60; if (far < near + 45) far = near + 45;\n  }\n",
    "    if (K.COMBO && msActive && msEta > 0.5) { DNG_SCALE *= 1.25; near += 20; far += 30; }\n    if (near < 60) near = 60; if (far < near + 45) far = near + 45;\n  }\n")

# close quarters
rep("    if (W.weapon === 'laser') {\n      laserPlan();",
    """    if (K.CQ && TARGET && TARGET.los && TARGET.dist < 190 && (W.ammoNext >= 2 || W.weapon === 'rapid') && !TARGET.shield) {
      const f = clamp((190 - TARGET.dist) / 80, 0.25, 1);
      if (!(lastAimOk && aimVal > 0.05)) AIM_T = atan2(TARGET.y - W.my, TARGET.x - W.mx);
      AIM_ON = true; AIM_W = mmax(AIM_W, 26 * f) * (1 + K.CQW * f);
    }
    if (W.weapon === 'laser') {
      laserPlan();""")
rep("  th *= FIRE_SCALE;\n", "  th *= FIRE_SCALE;\n  if (K.CQ && TARGET && TARGET.los && TARGET.dist < 170 && a >= 2) th *= 0.72;\n")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
