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


rep("  LZDENY: 1,        // a laser cannot be dodged: never let anybody else have one\n};",
    "  LZDENY: 1,        // a laser cannot be dodged: never let anybody else have one\n  RSVA: 0.64,       // reserve curve: how fast the bar rises as the magazine empties\n  RSVP: 1.6,\n  RSVL: 0.1,        // extra bar for the last two rounds while he can still shoot back\n};")
rep("  RESERVE: 1,       // ammo reserve curve", "  RESERVE: 2,       // ammo reserve curve (2: never run dry in front of a loaded enemy)")

rep("""  if (K.RESERVE) {
    // spend freely while the magazine is full (regeneration is wasted then), hold the last rounds for sure things
    if (a >= AMMO_MAX) th = 0.09;
    else th = 0.10 + 0.50 * Math.pow((AMMO_MAX - a) / mmax(1, AMMO_MAX - 1), 1.25);
  }""", """  if (K.RESERVE === 2) {
    // spend freely while the magazine is full (regeneration is wasted then); an empty magazine invites a rush,
    // so the last rounds only go on shots that should kill
    if (a >= AMMO_MAX) th = 0.09;
    else th = 0.11 + K.RSVA * Math.pow(1 - a / AMMO_MAX, K.RSVP);
    const e = TARGET;
    if (e) {
      const heEmpty = e.weapon !== 'rapid' && e.ammo <= 0 && e.timer > 0.4;
      if (heEmpty) th *= 0.8;
      else if (a <= 2) th += K.RSVL;
    }
  } else if (K.RESERVE) {
    if (a >= AMMO_MAX) th = 0.09;
    else th = 0.10 + 0.50 * Math.pow((AMMO_MAX - a) / mmax(1, AMMO_MAX - 1), 1.25);
  }""")
rep("  if (K.CQ && TARGET && TARGET.los && TARGET.dist < 170 && a >= 2) th *= 0.72;",
    "  if (K.CQ && TARGET && TARGET.los && TARGET.dist < 170 && a >= (K.RESERVE === 2 ? 3 : 2)) th *= 0.72;")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
