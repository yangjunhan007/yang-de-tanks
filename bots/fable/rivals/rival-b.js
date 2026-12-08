var G = null;
function init(info) {
  var m = info.map;
  G = { cols: m.cols, rows: m.rows, cell: m.cell, cells: m.cells, walls: m.walls, W: m.width, H: m.height,
        me: info.you.id, prev: {}, stuck: 0, lastX: 0, lastY: 0, back: 0, backTurn: 1, last: { move: 0, turn: 0 }, myMines: {} };
}
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function angDiff(a, b) { var d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; }
function circWall(cx, cy, r) {
  var w = G.walls;
  for (var i = 0; i < w.length; i++) {
    var q = w[i];
    var nx = cx < q.x1 ? q.x1 : (cx > q.x2 ? q.x2 : cx), ny = cy < q.y1 ? q.y1 : (cy > q.y2 ? q.y2 : cy);
    var dx = cx - nx, dy = cy - ny;
    if (dx * dx + dy * dy < r * r) return q;
  }
  return null;
}
// advance bouncing projectile one step; p = {x,y,vx,vy}
function stepBounce(p, dt, r) {
  p.x += p.vx * dt; p.y += p.vy * dt;
  var q = circWall(p.x, p.y, r);
  if (q) {
    var nx = clamp(p.x, q.x1, q.x2), ny = clamp(p.y, q.y1, q.y2);
    var dx = p.x - nx, dy = p.y - ny, d = Math.sqrt(dx * dx + dy * dy), ux, uy;
    if (d > 1e-6) { ux = dx / d; uy = dy / d; }
    else {
      var l = p.x - q.x1, rr = q.x2 - p.x, t = p.y - q.y1, b = q.y2 - p.y, m = Math.min(l, rr, t, b);
      if (m === l) { ux = -1; uy = 0; } else if (m === rr) { ux = 1; uy = 0; } else if (m === t) { ux = 0; uy = -1; } else { ux = 0; uy = 1; }
    }
    var dot = p.vx * ux + p.vy * uy;
    if (dot < 0) { p.vx -= 2 * dot * ux; p.vy -= 2 * dot * uy; }
    p.x = nx + ux * (r + 0.5); p.y = ny + uy * (r + 0.5);
  }
}
function segClear(x0, y0, x1, y1, c) {
  var w = G.walls, dx = x1 - x0, dy = y1 - y0;
  for (var i = 0; i < w.length; i++) {
    var q = w[i], tmin = 0, tmax = 1;
    var a1 = q.x1 - c, a2 = q.x2 + c, b1 = q.y1 - c, b2 = q.y2 + c, ok = true;
    if (Math.abs(dx) < 1e-9) { if (x0 < a1 || x0 > a2) ok = false; }
    else { var t1 = (a1 - x0) / dx, t2 = (a2 - x0) / dx; if (t1 > t2) { var s = t1; t1 = t2; t2 = s; } if (t1 > tmin) tmin = t1; if (t2 < tmax) tmax = t2; if (tmin > tmax) ok = false; }
    if (ok) {
      if (Math.abs(dy) < 1e-9) { if (y0 < b1 || y0 > b2) ok = false; }
      else { var u1 = (b1 - y0) / dy, u2 = (b2 - y0) / dy; if (u1 > u2) { var s2 = u1; u1 = u2; u2 = s2; } if (u1 > tmin) tmin = u1; if (u2 < tmax) tmax = u2; if (tmin > tmax) ok = false; }
    }
    if (ok) return false;
  }
  return true;
}
function cellOf(x, y) { return { c: clamp(Math.floor(x / G.cell), 0, G.cols - 1), r: clamp(Math.floor(y / G.cell), 0, G.rows - 1) }; }
function bfs(gc, gr) {
  var d = new Array(G.cols * G.rows).fill(9999), q = [gr * G.cols + gc];
  d[q[0]] = 0;
  for (var h = 0; h < q.length; h++) {
    var id = q[h], c = id % G.cols, r = (id - c) / G.cols, cl = G.cells[r][c], dd = d[id] + 1, nb = [];
    if (!cl.n && r > 0) nb.push(id - G.cols);
    if (!cl.s && r < G.rows - 1) nb.push(id + G.cols);
    if (!cl.w && c > 0) nb.push(id - 1);
    if (!cl.e && c < G.cols - 1) nb.push(id + 1);
    for (var k = 0; k < nb.length; k++) if (d[nb[k]] > dd) { d[nb[k]] = dd; q.push(nb[k]); }
  }
  return d;
}
// next waypoint going down the distance field
function waypoint(d, x, y) {
  var cc = cellOf(x, y), id = cc.r * G.cols + cc.c, best = null, px = x, py = y, tx = G.cell * (cc.c + 0.5), ty = G.cell * (cc.r + 0.5);
  var cur = id, tgt = { x: tx, y: ty }, steps = 0;
  while (d[cur] > 0 && steps < 5) {
    var c = cur % G.cols, r = (cur - c) / G.cols, cl = G.cells[r][c], bd = d[cur], bn = -1;
    if (!cl.n && r > 0 && d[cur - G.cols] < bd) { bd = d[cur - G.cols]; bn = cur - G.cols; }
    if (!cl.s && r < G.rows - 1 && d[cur + G.cols] < bd) { bd = d[cur + G.cols]; bn = cur + G.cols; }
    if (!cl.w && c > 0 && d[cur - 1] < bd) { bd = d[cur - 1]; bn = cur - 1; }
    if (!cl.e && c < G.cols - 1 && d[cur + 1] < bd) { bd = d[cur + 1]; bn = cur + 1; }
    if (bn < 0) break;
    var nc = bn % G.cols, nr = (bn - nc) / G.cols, nx = G.cell * (nc + 0.5), ny = G.cell * (nr + 0.5);
    if (steps > 0 && !segClear(x, y, nx, ny, 16)) break;
    tgt = { x: nx, y: ny }; cur = bn; steps++;
  }
  return tgt;
}
function laserHits(me, enemies) {
  var p = { x: me.x, y: me.y, vx: Math.cos(me.angle) * 290, vy: Math.sin(me.angle) * 290 };
  var hits = 0, seen = {};
  for (var i = 0; i < 380; i++) {
    stepBounce(p, 1 / 72.5, 0);
    for (var k = 0; k < enemies.length; k++) {
      var e = enemies[k];
      if (!e.alive || seen[e.id]) continue;
      if (Math.abs(p.x - e.x) < 14 && Math.abs(p.y - e.y) < 14) { seen[e.id] = 1; hits++; }
    }
  }
  return hits;
}
function decide(state) {
  var out = { move: 0, turn: 0, fire: false, useProp: false };
  try { out = think(state); } catch (e) { }
  G.last = { move: out.move, turn: out.turn };
  return out;
}
function think(state) {
  var me = state.me, out = { move: 0, turn: 0, fire: false, useProp: false };
  if (state.phase !== "fight" || !me.alive) return out;
  var dt = state.tick > 0 ? 1 / 60 : 1 / 60;
  var i, k;
  // enemy velocity tracking
  var en = [], alive = [];
  for (i = 0; i < state.enemies.length; i++) {
    var e = state.enemies[i], pv = G.prev[e.id], vx = 0, vy = 0;
    if (pv) { vx = (e.x - pv.x) / dt; vy = (e.y - pv.y) / dt; vx = clamp(vx, -130, 130); vy = clamp(vy, -130, 130); vx = 0.5 * vx + 0.5 * pv.vx; vy = 0.5 * vy + 0.5 * pv.vy; }
    G.prev[e.id] = { x: e.x, y: e.y, vx: vx, vy: vy };
    e.vx = vx; e.vy = vy;
    if (e.alive) alive.push(e);
  }
  // stuck detection
  if (G.back > 0) G.back--;
  var mv = Math.hypot(me.x - G.lastX, me.y - G.lastY);
  if (Math.abs(G.last.move) > 0.5 && mv < 0.3) G.stuck++; else G.stuck = Math.max(0, G.stuck - 2);
  G.lastX = me.x; G.lastY = me.y;
  if (G.stuck > 40) { G.stuck = 0; G.back = 25; G.backTurn = Math.random() < 0.5 ? 1 : -1; }

  // pick nearest enemy by path
  var myc = cellOf(me.x, me.y), target = null, tdist = 1e9, tpath = 9999, ed = null;
  for (i = 0; i < alive.length; i++) {
    var ec = cellOf(alive[i].x, alive[i].y);
    var dd = bfs(ec.c, ec.r), pd = dd[myc.r * G.cols + myc.c];
    var eu = Math.hypot(alive[i].x - me.x, alive[i].y - me.y);
    var score = pd * 110 + eu * 0.2;
    if (score < tdist) { tdist = score; target = alive[i]; tpath = pd; ed = dd; }
  }
  // mode
  var aimAng = null, los = false, dist = 0, aimPt = null;
  if (target) {
    dist = Math.hypot(target.x - me.x, target.y - me.y);
    los = dist < 800 && segClear(me.x, me.y, target.x, target.y, 5);
    if (los) {
      var t = dist / 290, px = target.x, py = target.y;
      for (k = 0; k < 4; k++) { px = target.x + target.vx * t; py = target.y + target.vy * t; t = Math.hypot(px - me.x, py - me.y) / 290; }
      if (!segClear(me.x, me.y, px, py, 5)) { px = target.x; py = target.y; }
      aimPt = { x: px, y: py };
      aimAng = Math.atan2(py - me.y, px - me.x);
    }
  }
  // item goal
  var goalPt = null, goalD = null, itemGoal = false;
  if (state.items.length) {
    var bi = null, bs = 1e9;
    for (i = 0; i < state.items.length; i++) {
      var it = state.items[i], ic = cellOf(it.x, it.y), idd = bfs(ic.c, ic.r), p2 = idd[myc.r * G.cols + myc.c];
      var secs = p2 * 110 / 120;
      if (secs > it.timeLeft) continue;
      var bonus = it.type === "shield" ? 2 : 0;
      var sc = p2 - bonus;
      if (p2 <= 5 + bonus && sc < bs) { bs = sc; bi = it; goalD = idd; }
    }
    if (bi && !(los && dist < 250)) { itemGoal = true; goalPt = { x: bi.x, y: bi.y }; }
  }
  if (!itemGoal) goalD = ed;
  var wp = null;
  if (goalD) wp = waypoint(goalD, me.x, me.y);
  if (itemGoal) {
    var cc = cellOf(me.x, me.y), ic2 = cellOf(goalPt.x, goalPt.y);
    if (cc.c === ic2.c && cc.r === ic2.r) wp = goalPt;
  }
  var aimMode = los && !itemGoal;

  // bullet trajectories
  var N = 21, DT = 1 / 30, trajs = [];
  var all = state.bullets;
  for (i = 0; i < all.length; i++) {
    var b = all[i], p = { x: b.x, y: b.y, vx: b.vx, vy: b.vy }, tr = [];
    var imm = (b.owner === me.id) ? Math.max(0, b.timeLeft - 4.75 + 0) : 0; // approximate
    var own = b.owner === me.id && b.kind === "bullet";
    var age = 5 - b.timeLeft;
    for (k = 1; k <= N; k++) {
      stepBounce(p, DT, b.radius);
      tr.push(p.x, p.y);
    }
    trajs.push({ tr: tr, r: b.radius, tl: b.timeLeft, own: own, age: age });
  }
  for (i = 0; i < state.missiles.length; i++) {
    var ms = state.missiles[i];
    if (ms.owner === me.id) continue;
    var tr2 = [];
    for (k = 1; k <= N; k++) tr2.push(ms.x + ms.vx * DT * k, ms.y + ms.vy * DT * k);
    trajs.push({ tr: tr2, r: 5, tl: ms.timeLeft, own: false, age: 9 });
  }
  for (i = 0; i < state.bombs.length; i++) {
    var bm = state.bombs[i];
    var pb = { x: bm.x, y: bm.y, vx: bm.vx, vy: bm.vy }, tr3 = [];
    for (k = 1; k <= N; k++) { stepBounce(pb, DT, 5); tr3.push(pb.x, pb.y); }
    trajs.push({ tr: tr3, r: 40, tl: bm.fuseLeft, own: false, age: 9 });
  }
  var mines = [];
  for (i = 0; i < state.mines.length; i++) {
    var mi = state.mines[i];
    if (mi.owner === me.id && Math.hypot(mi.x - me.x, mi.y - me.y) < 32) continue;
    mines.push(mi);
  }
  // candidates
  var moves = [1, 0, -1, 0.5], turns = [-1, 0, 1], bestScore = -1e18, best = { move: 0, turn: 0 };
  if (G.back > 0) { best = { move: -1, turn: G.backTurn }; }
  else {
    for (var a = 0; a < moves.length; a++) for (var c2 = 0; c2 < turns.length; c2++) {
      var mvv = moves[a], tn = turns[c2];
      var x = me.x, y = me.y, ang = me.angle, pen = 0, spd = mvv > 0 ? 130 * mvv : 90 * mvv;
      var hitK = -1, prox = 0;
      for (k = 1; k <= N; k++) {
        ang += tn * 3.4 * DT;
        var nx = x + Math.cos(ang) * spd * DT, ny = y + Math.sin(ang) * spd * DT;
        if (!circWall(nx, ny, 16)) { x = nx; y = ny; }
        var tt = k * DT;
        for (var j = 0; j < trajs.length; j++) {
          var T = trajs[j];
          if (tt > T.tl) continue;
          if (T.own && T.age + tt < 0.3) continue;
          var ddx = T.tr[2 * k - 2] - x, ddy = T.tr[2 * k - 1] - y, dd2 = Math.sqrt(ddx * ddx + ddy * ddy), lim = 17 + T.r;
          if (dd2 < lim) { if (hitK < 0) hitK = k; }
          else if (dd2 < lim + 22) prox += (lim + 22 - dd2);
        }
        for (j = 0; j < mines.length; j++) {
          var dm = Math.hypot(mines[j].x - x, mines[j].y - y);
          if (dm < 70) pen += (70 - dm) * 6;
        }
      }
      var sc = 0;
      if (hitK > 0) sc -= (me.shield || me.invulnerable ? 300 : 6000) - hitK * 60;
      sc -= prox * 2 + pen;
      // goal
      if (aimMode) {
        var ta = Math.atan2(aimPt.y - y, aimPt.x - x), ae = Math.abs(angDiff(ta, ang));
        var dn = Math.hypot(aimPt.x - x, aimPt.y - y);
        sc -= ae * 120;
        sc -= Math.abs(dn - 230) * 0.4;
        if (me.ammo < 1 && dn < 300) sc -= (300 - dn) * 1.5;
        if (!segClear(x, y, aimPt.x, aimPt.y, 5)) sc -= 40;
      } else if (wp) {
        var gd = Math.hypot(wp.x - x, wp.y - y), ta2 = Math.atan2(wp.y - y, wp.x - x);
        sc -= gd * 1.0 + Math.abs(angDiff(ta2, ang)) * 25;
      }
      if (mvv === G.last.move && tn === G.last.turn) sc += 6;
      if (sc > bestScore) { bestScore = sc; best = { move: mvv, turn: tn }; }
    }
  }
  out.move = best.move; out.turn = best.turn;
  // fire
  var w = me.weapon ? me.weapon.type : null;
  if (aimMode && aimAng !== null) {
    var tol = Math.max(0.04, Math.atan2(12, dist));
    var aligned = Math.abs(angDiff(aimAng, me.angle)) < tol;
    var tshield = target.shield || target.invulnerable;
    if (aligned && me.fireCooldown <= 0.02 && me.ammo >= 1 && (!tshield || me.ammo >= 4 || w === "rapid")) {
      // avoid close wall in front (rebound suicide)
      var mx = me.x + Math.cos(me.angle) * 30, my = me.y + Math.sin(me.angle) * 30;
      if (segClear(me.x, me.y, mx, my, 4)) out.fire = true;
    }
  }
  if (w === "laser") { if (laserHits(me, alive) > 0 && (alive.length)) { out.useProp = true; out.fire = false; } }
  else if (w === "homing") { if (target && segClear(me.x, me.y, me.x + Math.cos(me.angle) * 40, me.y + Math.sin(me.angle) * 40, 6)) { out.useProp = true; out.fire = false; } }
  else if (w === "frag") { if (aimMode && dist < 330 && dist > 120 && aimAng !== null && Math.abs(angDiff(aimAng, me.angle)) < 0.25) { out.useProp = true; out.fire = false; } }
  else if (w === "mine") { if (target && dist < 260 && tpath <= 3) { out.useProp = true; out.fire = false; } }
  return out;
}
