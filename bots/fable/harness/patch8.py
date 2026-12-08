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


# ---------- laser scan: bounded work per tick (the full 240-angle scan with 5 segments x every wall cost 10 ms)
rep("""  laserAimOk = false;
  const N = 240;
  let bestCost = 1e9, bestAng = 0;
  for (let i = 0; i < N; i++) {
    const ang = i * TAU / N - PI;
    laserPath(W.mx, W.my, ang);
    const sc = laserScore();
    if (sc <= 0) continue;
    const cost = abs(normAngle(ang - W.ma)) - sc * 0.5;
    if (cost < bestCost) { bestCost = cost; bestAng = ang; }
  }""", """  const N = 240, per = 80;
  let bestCost = 1e9, bestAng = 0;
  // the solution found on earlier ticks stays as long as it still hits
  if (laserAimOk) {
    laserPath(W.mx, W.my, laserAim);
    const sc0 = laserScore();
    if (sc0 > 0) { bestCost = abs(normAngle(laserAim - W.ma)) - sc0 * 0.5 - 0.05; bestAng = laserAim; }
  }
  laserAimOk = false;
  // angles around the barrel every tick, the rest of the circle a third at a time
  for (let i = -8; i <= 8; i++) {
    const ang = W.ma + i * TAU / N;
    laserPath(W.mx, W.my, ang);
    const sc = laserScore();
    if (sc <= 0) continue;
    const cost = abs(normAngle(ang - W.ma)) - sc * 0.5;
    if (cost < bestCost) { bestCost = cost; bestAng = ang; }
  }
  for (let j = 0; j < per; j++) {
    const i = (laserScan + j) % N, ang = i * TAU / N - PI;
    laserPath(W.mx, W.my, ang);
    const sc = laserScore();
    if (sc <= 0) continue;
    const cost = abs(normAngle(ang - W.ma)) - sc * 0.5;
    if (cost < bestCost) { bestCost = cost; bestAng = ang; }
  }
  laserScan = (laserScan + per) % N;""")
rep("  if (bestRun >= 2 || (bestRun >= 1 && W.time - W.pickAt > 4)) {\n    act.useProp = true; act.fire = false; act.turn = bestMid; BTR[0] = bestMid;",
    "  if (bestRun >= 2 || (bestRun >= 1 && W.time - W.pickAt > 2.5)) {\n    act.useProp = true; act.fire = false; act.turn = bestMid; BTR[0] = bestMid;")

# ---------- hard guard: every optional search checks the clock
rep("    if (lobWanted() && clock() - tStart < 3.2) {", "    if (lobWanted() && clock() - tStart < 3.0) {")
rep("  let budgetMs = 7, slowStreak = 0;", "  let budgetMs = 7, slowStreak = 0;") if False else None
rep("  budgetMs = slowStreak > 12 ? 2.5 : slowStreak > 5 ? 4 : 7;", "  budgetMs = slowStreak > 12 ? 2.5 : slowStreak > 5 ? 4 : 6.5;")
rep("  laserItem = null; lzOn = false; losSeen = 0;", "  laserItem = null; lzOn = false; laserAimOk = false; laserScan = 0; losSeen = 0;")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched', len(s))
