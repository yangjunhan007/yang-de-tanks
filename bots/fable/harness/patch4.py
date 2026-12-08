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


rep("  LOBK: 170,\n};",
    "  LOBK: 170,\n  ADV: 1,           // attack / defend by ammo advantage\n  SHNEAR: 1,        // with a shield against an unshielded enemy: force the point-blank exchange\n  URGT: 16,         // when the clock starts to matter (seconds, plus 10 per enemy)\n  HOTPEEK: 1,       // holding laser / rapid / triple: go and get a line of fire\n};")

rep("    const left = TIME_LIMIT - W.time, t1 = 10 * nA + 16, t0 = 4 * nA + 5;",
    "    const left = TIME_LIMIT - W.time, t1 = 10 * nA + K.URGT, t0 = 4 * nA + 5;")

rep("      if (nA <= 1) W_SHIELD_K = 3200;\n    }",
    """      if (nA <= 1) W_SHIELD_K = 3200;
      if (K.SHNEAR && nA <= 1 && e.weapon !== 'rapid' && e.weapon !== 'triple' && W.ammoNext >= 3) { near = mmin(near, 95); far = mmin(far, 150); }
    }
    if (K.ADV && nA <= 2 && e.weapon !== 'laser') {
      // attack while I can out-shoot him, give ground while he can out-shoot me
      const mine = W.weapon === 'rapid' ? AMMO_MAX : W.ammoNext, his = e.weapon === 'rapid' ? AMMO_MAX : e.ammo;
      const adv = clamp((mine - his) / (AMMO_MAX * 0.5), -1, 1);
      if (adv > 0.2 && mine >= 3) { const f = (adv - 0.2) * K.ADV; near -= 75 * f; far -= 95 * f; TARGET_DNG *= 1 - 0.5 * f; VS_SCALE *= 1 - 0.3 * f; }
      else if (adv < -0.2) { const f = (-adv - 0.2) * K.ADV; near += 45 * f; far += 60 * f; DNG_SCALE *= 1 + 0.35 * f; }
    }""")

rep("""    if (K.PEEK && !goalItem && e.weapon !== 'laser' && nMs === 0 && (nA <= 2 || URG > 0.3)) {
      if (!peekOn && noLos > 3.2 && W.ammoNext >= mmin(AMMO_MAX, 5)) { peekOn = true; peekTick = -99; }
      else if (peekOn && ((e.los && W.time - losSince > 0.9) || W.ammoNext < 3)) peekOn = false;
    } else peekOn = false;""",
    """    const hot = K.HOTPEEK && ((W.weapon === 'laser' && !laserAimOk) || W.weapon === 'rapid' || (W.weapon === 'triple' && W.ammoNext >= 2));
    if (K.PEEK && !goalItem && nMs === 0 && (hot || (e.weapon !== 'laser' && (nA <= 2 || URG > 0.3)))) {
      if (!peekOn && (hot ? noLos > 0.6 : (noLos > 3.2 && W.ammoNext >= mmin(AMMO_MAX, 5)))) { peekOn = true; peekTick = -99; }
      else if (peekOn && ((e.los && W.time - losSince > 0.9) || (!hot && W.ammoNext < 3))) peekOn = false;
    } else peekOn = false;""")

# keep the optional searches inside the time budget
rep("    if (lobWanted()) {\n      lobSearch(TARGET);",
    "    if (lobWanted() && clock() - tStart < 3.2) {\n      lobSearch(TARGET);")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
