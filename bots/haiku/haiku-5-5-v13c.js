// =====================================================================
// haiku 5.5 — Tank Arena bot
//
// 每帧 decide 的流程：
//   1. 追踪敌人：位置、朝向、护盾、无敌，并由相邻两帧估计速度
//   2. 登记危险：敌方子弹与碎片、己方飞行中的子弹（它们可能绕回来打到自己）、
//      追踪弹、手雷、地雷、敌方激光
//   3. 求射击方案：直射（含提前量）、墙面反弹（按角度采样后逐一验证）、
//      拦截敌方追踪弹，以及激光与手雷的专用方案
//   4. 选目标：有价值的道具优先，否则追击最近且容易命中的敌人
//   5. 枚举 29 个候选动作（移动 × 转向，外加朝瞄准方向转），各自逐帧模拟 0.4 秒，
//      按致命命中、被敌人瞄准、瞄准敌人、朝目标推进、地雷爆炸范围打分，取最高者
//   6. 按最终朝向决定开火或使用道具；开火前沿完整弹道检查会不会打回自己
//
// 容错：init 失败时退回简单追击；decide 内部出错时沿用上一帧动作，不会让整局瘫痪。
// 性能：热点循环不分配新对象，常规一次决策远低于 1 毫秒。
// =====================================================================

// ---------------------------------------------------------------- 常量与状态

var TAU = Math.PI * 2;
var H = 36;                  // 前瞻帧数（约 0.6 秒）
var NS = 120;                // 墙面反弹的采样角度数
var MV = [1, 0.5, 0, -0.5, -1];
var WOFF = 45, WCONE = 55;   // 进攻与暴露的权重
var AGG_START = 0.25, AGG_SPAN = 0.5;  // 攻击性随时间上升：从 TLIMIT*AGG_START 开始，经过 TLIMIT*AGG_SPAN 升满
var DUEL_AGG = 0;            // 只剩一个敌人时的最低攻击性（决斗）
var EXPO_AGG = 0.5;          // 攻击性对暴露惩罚的减弱程度
var ENGAGE_D = 160, ENGAGE_SHRINK = 80;  // 有视线时的交战距离：ENGAGE_D - ENGAGE_SHRINK*攻击性
var USE_ARC = 0;            // 1：按敌人的转向速度用圆弧预测提前量；0：按直线速度预测
var ENDGAME_T = 0;          // 剩余时间少于该秒数时进入终局（0 表示关闭）
var ENDGAME_PEN = 0.3;      // 终局时致命风险的权重倍数
var ENDGAME_EXPO = 0;       // 终局时暴露惩罚的倍数
var ENDGAME = false;
var ITEM_REPLACE_ON = 1;    // 1：手上的道具价值低时允许替换为明显更好的道具；0：拿着道具时不再拾取（原规则）
var MINE_D = 260, MINE_ANG = 1.6;   // 放地雷：身后 MINE_D 像素内、与车头夹角大于 MINE_ANG 弧度的敌人
var VAL_LASER = 3.6, VAL_HOMING = 3.2, VAL_SHIELD = 3.4;   // 道具拾取价值（激光、导弹、护盾）
var PICK_HI = 20;          // 价值不低于 3.0 的道具，允许的最远路径（格）
var FRAG_RANGE_K = 1;      // 手雷安全检查中碎片射程的比例（1 为原规则）
var FRAG_PRIO = 0;         // 1：手雷可以投掷时，瞄准手雷方向优先于普通射击
var SHIELD_PEN = 350;      // 持有护盾时，第一次命中的评估惩罚（原为 350）
var HOMING_RANGE = 900, HOMING_PATH = 14;   // 导弹发射条件：最近敌人的距离上限与格子路径上限
var CLOSE_D = 140, CLOSE_EXPO = 1.5;   // 近距离（像素）内，暴露惩罚的倍数
var SEE_W = 10;             // 每个能看到我的敌人（有视线、600 像素内）扣分
var CROWD_PEN = 30;         // 260 像素内有两个以上敌人时，每多一个扣分
var SHIELD_EXPO = 0.7;      // 持有护盾时，暴露惩罚的倍数
var WALL_CLR = 40, WALL_PEN = 25;   // 离墙不足 WALL_CLR 像素时扣分
var OPEN_T = 4;             // 开局前 OPEN_T 秒内不主动追击敌人（只拿道具）
var MULTI_OFF = 0.7, MULTI_GOAL = 0.6, MULTI_SKIP = 1;   // 三人以上：进攻倍数、追击倍数、攻击性低时是否不主动追击
var THREAT_KEY = 40;        // 正在瞄准我的敌人，在目标选择中的加分
var FIRE_LAT = 60;
var RAND_P = 0.35, RAND_DELTA = 6;   // V13c：每帧以 RAND_P 的概率，在分差不超过 RAND_DELTA 的候选里随机选一个（让对方的提前量预判失准）          // 远距离（超过 150 像素）开火时，目标横向速度超过该值（像素/秒）则不开火
var AMMO_KEEP = 2, AMMO_VAL = 0.25;   // 弹药不超过 AMMO_KEEP 时，只开价值不低于 AMMO_VAL 的火
var BOUNCE_PEN = 0.18;      // 每次墙面反弹的射击惩罚（原 0.12）
var GUIDE_PATH = 1;         // 导弹制导的目标按格子路径距离选择
var MINE_VAL = 0.5;         // 地雷的拾取价值（原 2.0）
var FRAG_CLOSE_D = 90;      // 手雷目标在该距离（像素）内时，即使碎片不安全也可以投掷（0 为关闭）
var LASER_SHIELD_W = 0.7;   // 激光选方向时，有护盾的敌人权重
var SHIELD_VAL_NEAR = 3.8, SHIELD_VAL_FAR = 2.8;   // 护盾拾取价值：附近 400 像素内有敌人 / 没有
var FINE = 0, FINE_THREAT = 1;    // FINE：始终用细粒度动作；FINE_THREAT：有威胁时用细粒度动作
var MVF = [1, 0.75, 0.5, 0.25, 0, -0.25, -0.5, -0.75, -1];
var TVF = [1, 0.6, 0.3, 0, -0.3, -0.6, -1];
var THREATNOW = false, MOK = 1, MGK = 1;
var BULLET_R = 240, MISSILE_R = 300;   // 子弹与导弹的检测半径（像素）
var CLOSE_D2 = 100, CLOSE_EXPO2 = 2.5;   // 100 像素内、正面对着我的敌人：暴露惩罚倍数（比 CLOSE_D 内更强）
var ESC_W = 6;              // 逃生评分：候选位置所在格子的出口数（减 2）乘以该系数，死角扣分
var TRIPLE_TOL_NEAR = 0.22; // 三连发：150 像素内敌人的瞄准容差（原 0.16）
var FRAG_VAL = 0.9;         // 手雷拾取价值（原 2.2）：诊断中 24 次拾取只用 7 次，击杀 1 次
var PICK_MIN = 1.0;         // 拾取价值低于该值的道具不主动去拿（地雷 0 击杀，诊断中拾取后几乎无价值）
var DUEL_EXPO = 0;           // 决斗（只剩一个敌人）时暴露惩罚的倍数；0 表示决斗中完全不在意被瞄准
var SELF_PAD = 40;          // 自伤检查时给自己的碰撞体加宽的余量（像素），补偿移动
var SELF_PAD_DUEL = 40;      // 只剩一个敌人（决斗）时的自伤余量：决斗中死亡与超时对得分的影响相同，可以放宽
var MINE_ZONE_PEN = 6;       // 每帧：处在已武装地雷的爆炸范围内，且附近有敌人

var READY = false;
var DT = 1 / 60, HL = 21, HW = 12, RH = 24.7, MUZZLE = 25.5;
var TANK_SPEED = 130, TANK_REV = 90, TANK_TURN = 3.4;
var B_SPEED = 290, B_RADIUS = 3.5, B_LIFE = 5, B_GRACE = 0.25;
var TLIMIT = 75;
var P = null;                // info.rules.props

var WALLS = [], WC = [];
var COLS = 0, ROWS = 0, CELL = 110, NCELL = 0, NB = [], DIST = null;
var CRES = 4, CGW = 0, CGH = 0, CLR = null;

var NX = 0, NY = 0;          // wallT 命中时的入射面法线
var OX = 0, OY = 0;          // pushOut 的输出

var prevPos = {}, MINE_UNSAFE = {};
var lastMove = 0, lastTurn = 0;
var NOW = 0, BOUNCE_AT = -100, BOUNCE_LIST = [];

var EN = [], ENI = new Int8Array(32).fill(-1);
var TG = [], TGN = [], TGF = [];
var ME = null, NEAR = null;
var TR_B = [], TR_M = [], TR_K = [], TR_N = [], BEAMS = [];
var SHOTS = [], TOP = null, LASER = null, FRAG = null;
var GOAL = null, GOAL_W = 1.2, AGG = 0;
var TX = new Float64Array(H + 1), TY = new Float64Array(H + 1), TA = new Float64Array(H + 1);
var CM = new Float64Array(96), CT = new Float64Array(96);
var HB = new Uint8Array(256), HM = new Uint8Array(64), HK = new Uint8Array(64), HN = new Uint8Array(64);
var HV = new Int8Array(NS);
var TMP = [];
var GUIDE_ID = -1;           // 当前追踪目标的敌人编号（保持目标稳定，避免来回摇摆）

// ---------------------------------------------------------------- 基础工具

function normAngle(a) {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  else if (a <= -Math.PI) a += TAU;
  return a;
}
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function angGap(from, to) { return Math.abs(normAngle(to - from)); }

// ---------------------------------------------------------------- 初始化

function setup(info) {
  var rl = info.rules, mp = info.map;
  var i, j, r, c, s, q, qi, u, v, du, base, cl, id, list, w, hx, hy;
  DT = 1 / rl.tickRate;
  HL = rl.tank.length / 2;
  HW = rl.tank.width / 2;
  RH = Math.sqrt(HL * HL + HW * HW);
  TANK_SPEED = rl.tank.maxSpeed;
  TANK_REV = rl.tank.maxReverseSpeed;
  TANK_TURN = rl.tank.maxTurnRate;
  B_SPEED = rl.bullet.speed;
  B_RADIUS = rl.bullet.radius;
  B_LIFE = rl.bullet.life;
  B_GRACE = rl.bullet.ownerImmunity;
  MUZZLE = HL + B_RADIUS + 1;            // 炮口间隙 1 像素，与引擎一致
  P = rl.props;
  TLIMIT = (rl.round && rl.round.timeLimit) || 60;

  WALLS = []; WC = [];
  for (i = 0; i < mp.walls.length; i++) {
    w = mp.walls[i];
    hx = (w.x2 - w.x1) / 2; hy = (w.y2 - w.y1) / 2;
    WALLS.push({ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 });
    WC.push({ cx: w.x1 + hx, cy: w.y1 + hy, hx: hx, hy: hy });
  }

  COLS = mp.cols; ROWS = mp.rows; CELL = mp.cell; NCELL = COLS * ROWS;
  NB = [];
  for (r = 0; r < ROWS; r++) {
    for (c = 0; c < COLS; c++) {
      cl = mp.cells[r][c]; id = r * COLS + c; list = [];
      if (!cl.e && c + 1 < COLS) list.push(id + 1);
      if (!cl.s && r + 1 < ROWS) list.push(id + COLS);
      if (!cl.w && c > 0) list.push(id - 1);
      if (!cl.n && r > 0) list.push(id - COLS);
      NB.push(list);
    }
  }
  DIST = new Int32Array(NCELL * NCELL).fill(1000000);
  for (s = 0; s < NCELL; s++) {
    base = s * NCELL; q = [s]; DIST[base + s] = 0;
    for (qi = 0; qi < q.length; qi++) {
      u = q[qi]; du = DIST[base + u];
      for (j = 0; j < NB[u].length; j++) {
        v = NB[u][j];
        if (DIST[base + v] > du + 1) { DIST[base + v] = du + 1; q.push(v); }
      }
    }
  }
  buildClearance();
  prevPos = {}; MINE_UNSAFE = {};
  lastMove = 0; lastTurn = 0;
  BOUNCE_AT = -100; BOUNCE_LIST = [];
  GUIDE_ID = -1;
  READY = true;
}

function init(info) {
  try { setup(info); }
  catch (e) { READY = false; }
}

// 墙体距离场（4 像素一格）：坦克中心离墙超过 RH 时不可能与墙重叠，可直接跳过推出计算
function buildClearance() {
  var gx, gy, k, px, py, best, wq, ex, ey, d2;
  CGW = Math.ceil(COLS * CELL / CRES) + 2;
  CGH = Math.ceil(ROWS * CELL / CRES) + 2;
  CLR = new Float32Array(CGW * CGH);
  for (gy = 0; gy < CGH; gy++) {
    for (gx = 0; gx < CGW; gx++) {
      px = gx * CRES; py = gy * CRES; best = 1e12;
      for (k = 0; k < WC.length; k++) {
        wq = WC[k];
        ex = Math.abs(px - wq.cx) - wq.hx; if (ex < 0) ex = 0;
        ey = Math.abs(py - wq.cy) - wq.hy; if (ey < 0) ey = 0;
        d2 = ex * ex + ey * ey;
        if (d2 < best) best = d2;
      }
      CLR[gy * CGW + gx] = Math.sqrt(best);
    }
  }
}

function clearanceAt(x, y) {
  var gx = Math.round(x / CRES), gy = Math.round(y / CRES);
  if (gx < 0) gx = 0; else if (gx >= CGW) gx = CGW - 1;
  if (gy < 0) gy = 0; else if (gy >= CGH) gy = CGH - 1;
  return CLR[gy * CGW + gx];
}

// ---------------------------------------------------------------- 几何与碰撞（与引擎逐行一致）

// 射线 (ox,oy)+t·(dx,dy) 与轴对齐矩形的首个入射参数 t；无命中返回 Infinity。入射面法线写入 NX、NY
function wallT(ox, oy, dx, dy, x1, y1, x2, y2) {
  if (dx === 0 && dy === 0) return Infinity;
  var tmin = -Infinity, tmax = Infinity, nx = 0, ny = 0, ta, tb, tt, sy;
  if (dx === 0) {
    if (ox < x1 || ox > x2) return Infinity;
  } else {
    ta = (x1 - ox) / dx; tb = (x2 - ox) / dx; nx = -1;
    if (ta > tb) { tt = ta; ta = tb; tb = tt; nx = 1; }
    tmin = ta; tmax = tb;
  }
  if (dy === 0) {
    if (oy < y1 || oy > y2) return Infinity;
  } else {
    ta = (y1 - oy) / dy; tb = (y2 - oy) / dy; sy = -1;
    if (ta > tb) { tt = ta; ta = tb; tb = tt; sy = 1; }
    if (ta > tmin) { tmin = ta; nx = 0; ny = sy; }
    if (tb < tmax) tmax = tb;
  }
  if (tmin > tmax || tmax < 0) return Infinity;
  NX = nx; NY = ny;
  return tmin;
}

// 圆形体与墙的推挤（与引擎 expelCircle 相同）
function expelCircle(b, W) {
  var pass, i, w, x1, y1, x2, y2, dl, dr, du, dd, m;
  for (pass = 0; pass < 2; pass++) {
    for (i = 0; i < W.length; i++) {
      w = W[i];
      x1 = w.x1 - b.r; y1 = w.y1 - b.r; x2 = w.x2 + b.r; y2 = w.y2 + b.r;
      if (b.x > x1 && b.x < x2 && b.y > y1 && b.y < y2) {
        dl = b.x - x1; dr = x2 - b.x; du = b.y - y1; dd = y2 - b.y;
        m = Math.min(dl, dr, du, dd);
        if (m === dl) { b.x = x1 - 1e-3; if (b.vx > 0) b.vx = -b.vx; }
        else if (m === dr) { b.x = x2 + 1e-3; if (b.vx < 0) b.vx = -b.vx; }
        else if (m === du) { b.y = y1 - 1e-3; if (b.vy > 0) b.vy = -b.vy; }
        else { b.y = y2 + 1e-3; if (b.vy < 0) b.vy = -b.vy; }
      }
    }
  }
}

// 圆形弹丸或手雷在墙间镜面反弹地移动 dt 秒（与引擎 moveBouncing 相同）；W 为需要考虑的墙
function moveBouncing(b, dt, W) {
  var rem = dt, it, dx, dy, bt, bnx, bny, i, w, t;
  expelCircle(b, W);
  for (it = 0; it < 8 && rem > 1e-9; it++) {
    dx = b.vx * rem; dy = b.vy * rem; bt = 2; bnx = 0; bny = 0;
    for (i = 0; i < W.length; i++) {
      w = W[i];
      t = wallT(b.x, b.y, dx, dy, w.x1 - b.r, w.y1 - b.r, w.x2 + b.r, w.y2 + b.r);
      if (t >= 0 && t <= 1 && t < bt) { bt = t; bnx = NX; bny = NY; }
    }
    if (bt > 1) { b.x += dx; b.y += dy; break; }
    b.x += dx * bt; b.y += dy * bt;
    if (bnx !== 0) b.vx = -b.vx;
    if (bny !== 0) b.vy = -b.vy;
    b.x += bnx * 1e-3; b.y += bny * 1e-3;
    rem *= (1 - bt);
  }
}

// 坦克矩形与一面墙的最小平移向量（分离轴法，与引擎 obbRectMTV 相同）
function hullMTV(cx, cy, cs, sn, w) {
  var rx = (w.x1 + w.x2) / 2, ry = (w.y1 + w.y2) / 2;
  var rhx = (w.x2 - w.x1) / 2, rhy = (w.y2 - w.y1) / 2;
  var dx = cx - rx, dy = cy - ry, EPS = 1e-7;
  var ov = rhx + Math.abs(cs) * HL + Math.abs(sn) * HW - Math.abs(dx);
  if (ov <= EPS) return null;
  var best = ov, mx = dx >= 0 ? 1 : -1, my = 0;
  ov = rhy + Math.abs(sn) * HL + Math.abs(cs) * HW - Math.abs(dy);
  if (ov <= EPS) return null;
  if (ov < best) { best = ov; mx = 0; my = dy >= 0 ? 1 : -1; }
  var du = dx * cs + dy * sn;
  ov = HL + Math.abs(cs) * rhx + Math.abs(sn) * rhy - Math.abs(du);
  if (ov <= EPS) return null;
  if (ov < best) { best = ov; mx = du >= 0 ? cs : -cs; my = du >= 0 ? sn : -sn; }
  var dv = -dx * sn + dy * cs;
  ov = HW + Math.abs(sn) * rhx + Math.abs(cs) * rhy - Math.abs(dv);
  if (ov <= EPS) return null;
  if (ov < best) { best = ov; mx = dv >= 0 ? -sn : sn; my = dv >= 0 ? cs : -cs; }
  return { x: mx * best, y: my * best };
}

// 把坦克推出所有墙（结果写入 OX、OY）；离墙足够远时直接返回
function pushOut(x, y, cs, sn) {
  var pass, moved, i, wc, ex, ey, p;
  if (clearanceAt(x, y) > RH + 3) { OX = x; OY = y; return; }
  for (pass = 0; pass < 3; pass++) {
    moved = false;
    for (i = 0; i < WALLS.length; i++) {
      wc = WC[i];
      ex = Math.abs(x - wc.cx) - wc.hx; if (ex < 0) ex = 0;
      ey = Math.abs(y - wc.cy) - wc.hy; if (ey < 0) ey = 0;
      if (ex * ex + ey * ey >= RH * RH) continue;
      p = hullMTV(x, y, cs, sn, WALLS[i]);
      if (p) { x += p.x; y += p.y; moved = true; }
    }
    if (!moved) break;
  }
  OX = x; OY = y;
}

// 半径 r 的圆是否与坦克（中心 x,y，朝向 cs,sn）相交
function hitsHull(px, py, r, x, y, cs, sn) {
  var dx = px - x, dy = py - y;
  var lx = dx * cs + dy * sn, ly = dy * cs - dx * sn;
  var ex = Math.abs(lx) - HL; if (ex < 0) ex = 0;
  var ey = Math.abs(ly) - HW; if (ey < 0) ey = 0;
  return ex * ex + ey * ey <= r * r;
}

// 点到坦克矩形的距离
function distHull(px, py, x, y, cs, sn) {
  var dx = px - x, dy = py - y;
  var lx = dx * cs + dy * sn, ly = dy * cs - dx * sn;
  var ex = Math.abs(lx) - HL; if (ex < 0) ex = 0;
  var ey = Math.abs(ly) - HW; if (ey < 0) ey = 0;
  return Math.sqrt(ex * ex + ey * ey);
}

// 线段是否穿过坦克（矩形向外扩 pad）
function segHitsHull(x1, y1, x2, y2, x, y, cs, sn, pad) {
  var ax = (x1 - x) * cs + (y1 - y) * sn, ay = (y1 - y) * cs - (x1 - x) * sn;
  var bx = (x2 - x) * cs + (y2 - y) * sn, by = (y2 - y) * cs - (x2 - x) * sn;
  var ex = HL + pad, ey = HW + pad;
  return wallT(ax, ay, bx - ax, by - ay, -ex, -ey, ex, ey) <= 1;
}

// 两点之间是否没有墙（视线）；先用包围盒快速排除远处的墙
function clearLine(x1, y1, x2, y2) {
  var dx = x2 - x1, dy = y2 - y1, i, w, t;
  var minx = x1 < x2 ? x1 : x2, maxx = x1 < x2 ? x2 : x1;
  var miny = y1 < y2 ? y1 : y2, maxy = y1 < y2 ? y2 : y1;
  for (i = 0; i < WALLS.length; i++) {
    w = WALLS[i];
    if (w.x2 < minx || w.x1 > maxx || w.y2 < miny || w.y1 > maxy) continue;
    t = wallT(x1, y1, dx, dy, w.x1, w.y1, w.x2, w.y2);
    if (t <= 1) return false;
  }
  return true;
}

// 圆弧预测：敌人以当前前进速度 sp 和转向速度 w 运动，t 秒后的位置
function predictEnemy(e, t) {
  var w = e.w, th = e.a, sp = e.sp;
  if (Math.abs(w) < 1e-3) return { x: e.x + sp * Math.cos(th) * t, y: e.y + sp * Math.sin(th) * t };
  var a1 = th + w * t;
  return { x: e.x + sp / w * (Math.sin(a1) - Math.sin(th)), y: e.y - sp / w * (Math.cos(a1) - Math.cos(th)) };
}

// ---------------------------------------------------------------- 格子与寻路

function cellIndex(x, y) {
  var c = Math.floor(x / CELL), r = Math.floor(y / CELL);
  if (c < 0) c = 0; else if (c >= COLS) c = COLS - 1;
  if (r < 0) r = 0; else if (r >= ROWS) r = ROWS - 1;
  return r * COLS + c;
}

function cellCenter(id) {
  var r = Math.floor(id / COLS), c = id - r * COLS;
  return { x: (c + 0.5) * CELL, y: (r + 0.5) * CELL };
}

function pathDist(ax, ay, bx, by) {
  return DIST[cellIndex(ax, ay) * NCELL + cellIndex(bx, by)];
}

// 沿格子最短路，朝 (tx,ty) 走的下一个路点
function waypointTo(x, y, tx, ty) {
  var c0 = cellIndex(x, y), c1 = cellIndex(tx, ty);
  if (c0 === c1) return { x: tx, y: ty };
  var d0 = DIST[c0 * NCELL + c1], best = -1, bs = Infinity, i, n, p, sc;
  for (i = 0; i < NB[c0].length; i++) {
    n = NB[c0][i];
    if (DIST[n * NCELL + c1] === d0 - 1) {
      p = cellCenter(n);
      sc = Math.hypot(p.x - tx, p.y - ty);
      if (sc < bs) { bs = sc; best = n; }
    }
  }
  return best < 0 ? { x: tx, y: ty } : cellCenter(best);
}

// ---------------------------------------------------------------- 弹道推演与光路

// 逐帧推演一颗弹丸在前瞻时间内的位置（含墙面反弹），只考虑可能碰到的墙
function buildTrack(x, y, vx, vy, r) {
  var reach = Math.sqrt(vx * vx + vy * vy) * H * DT + r + 1;
  var W = [], i, wc, ex, ey, k;
  for (i = 0; i < WALLS.length; i++) {
    wc = WC[i];
    ex = Math.abs(x - wc.cx) - wc.hx; if (ex < 0) ex = 0;
    ey = Math.abs(y - wc.cy) - wc.hy; if (ey < 0) ey = 0;
    if (ex * ex + ey * ey <= reach * reach) W.push(WALLS[i]);
  }
  var b = { x: x, y: y, vx: vx, vy: vy, r: r };
  var px = new Float64Array(H + 1), py = new Float64Array(H + 1);
  px[0] = x; py[0] = y;
  for (k = 1; k <= H; k++) {
    moveBouncing(b, DT, W);
    px[k] = b.x; py[k] = b.y;
  }
  return { px: px, py: py, r: r };
}

// 直线弹道（含墙面反弹）。targets: [{x,y,cs,sn,idx,self}]
// 返回首个命中目标的 idx（无命中为 -1）、是否命中自己 self、飞行距离 len、反弹次数 bounces。
// 自己（self）在 graceLen 距离内不会被击中，与引擎的发射者保护一致
function traceBullet(ox, oy, ang, maxLen, targets, graceLen, maxBounce) {
  var x = ox, y = oy, ux = Math.cos(ang), uy = Math.sin(ang), L = maxLen, travel = 0;
  var rr = B_RADIUS, bounce, i, j, w, t, tw, bnx, bny, tt, hit, hitSelf, g, lx, ly, ldx, ldy, st;
  for (bounce = 0; ; bounce++) {
    tw = Infinity; bnx = 0; bny = 0;
    for (i = 0; i < WALLS.length; i++) {
      w = WALLS[i];
      t = wallT(x, y, ux * L, uy * L, w.x1 - rr, w.y1 - rr, w.x2 + rr, w.y2 + rr);
      if (t >= 0 && t <= 1 && t < tw) { tw = t; bnx = NX; bny = NY; }
    }
    tt = Infinity; hit = -1; hitSelf = false;
    for (j = 0; j < targets.length; j++) {
      g = targets[j];
      lx = (x - g.x) * g.cs + (y - g.y) * g.sn;
      ly = (y - g.y) * g.cs - (x - g.x) * g.sn;
      ldx = ux * g.cs + uy * g.sn;
      ldy = uy * g.cs - ux * g.sn;
      t = wallT(lx, ly, ldx * L, ldy * L, -HL - rr, -HW - rr, HL + rr, HW + rr);
      if (!(t >= 0 && t <= 1)) continue;
      if (g.self && travel + t * L < graceLen) continue;
      if (t < tt) { tt = t; hit = g.idx; hitSelf = !!g.self; }
    }
    if (hit !== -1 && tt < tw) return { idx: hit, self: hitSelf, len: travel + tt * L, bounces: bounce };
    if (tw === Infinity || bounce >= maxBounce) {
      return { idx: -1, self: false, len: travel + (tw === Infinity ? L : tw * L), bounces: bounce };
    }
    st = tw * L;
    x += ux * st; y += uy * st; travel += st; L -= st;
    if (bnx !== 0) ux = -ux;
    if (bny !== 0) uy = -uy;
    x += bnx * 1e-3; y += bny * 1e-3;
    if (L <= 1e-6) return { idx: -1, self: false, len: travel, bounces: bounce };
  }
}

// 激光：不停止，最多反弹 nb 次。hits 收集被照到的敌人 idx；out 收集光束线段（扁平数组 x1,y1,x2,y2）
function laserTrace(ox, oy, ang, nb, hits, out) {
  var x = ox, y = oy, ux = Math.cos(ang), uy = Math.sin(ang);
  var seg, i, j, w, t, tw, bnx, bny, L, ex, ey, e;
  for (seg = 0; seg <= nb; seg++) {
    tw = Infinity; bnx = 0; bny = 0;
    for (i = 0; i < WALLS.length; i++) {
      w = WALLS[i];
      t = wallT(x, y, ux, uy, w.x1, w.y1, w.x2, w.y2);
      if (t >= 0 && t < tw) { tw = t; bnx = NX; bny = NY; }
    }
    L = tw === Infinity ? 4000 : tw;
    ex = x + ux * L; ey = y + uy * L;
    if (out) out.push(x, y, ex, ey);
    if (hits) {
      for (j = 0; j < EN.length; j++) {
        e = EN[j];
        if (hits.indexOf(e.idx) < 0 && segHitsHull(x, y, ex, ey, e.x, e.y, e.cs, e.sn, 1.5)) hits.push(e.idx);
      }
    }
    if (tw === Infinity) break;
    if (bnx !== 0) ux = -ux;
    if (bny !== 0) uy = -uy;
    x = ex + bnx * 1e-3; y = ey + bny * 1e-3;
  }
}

// 从 (sx,sy) 朝 ang 发射激光，返回被照到的敌人数量
function laserCountAt(sx, sy, ang) {
  TMP.length = 0;
  laserTrace(sx, sy, ang, P.laser.bounces, TMP, null);
  return TMP.length;
}

// ---------------------------------------------------------------- 射击方案

// 登记一个射击方案：ang 为发射角，len 为弹道长度，bounces 为反弹次数
function addShot(e, ang, len, bounces) {
  if (e.inv) return;
  var tol = clamp(0.8 * (HW + B_RADIUS) / Math.max(len, 40), 0.02, 0.12);
  var val = (e.shield ? 0.55 : 1) * (1 - BOUNCE_PEN * bounces) * (1 - Math.min(len, 1200) / 1800)
          - 0.6 * angGap(ME.a, ang);
  SHOTS.push({ ang: ang, tol: tol, id: e.id, val: val, missile: false });
}

// 按角度采样墙面反弹弹道，找出能打到被遮挡敌人的方向（每段连续区间取中点再验证）
function sampleBounceShots(mx, my, MAXL, GR) {
  var i, a, v, jj, mid, am, r3;
  BOUNCE_LIST = [];
  for (i = 0; i < NS; i++) {
    a = -Math.PI + (i + 0.5) * TAU / NS;
    HV[i] = traceBullet(mx, my, a, MAXL, TG, GR, 4).idx;
  }
  i = 0;
  while (i < NS) {
    v = HV[i];
    if (v < 0) { i++; continue; }
    jj = i;
    while (jj + 1 < NS && HV[jj + 1] === v) jj++;
    mid = (i + jj) >> 1;
    am = -Math.PI + (mid + 0.5) * TAU / NS;
    r3 = traceBullet(mx, my, am, MAXL, TG, GR, 4);
    if (r3.idx === v && !r3.self) BOUNCE_LIST.push({ id: EN[v].id, ang: am });
    i = jj + 1;
  }
}

// 本帧的全部射击方案：直射（含提前量）、反弹（采样结果每 4 帧刷新，其间用当前位置重新验证）、
// 拦截敌方追踪弹、激光的最佳方向、手雷的直线方向。结果写入 SHOTS、TOP、LASER、FRAG、NEAR
function findShots(state) {
  var mx = ME.x, my = ME.y, wt = ME.weapon ? ME.weapon.type : null;
  var MAXL = B_SPEED * B_LIFE, GR = MUZZLE + B_GRACE * B_SPEED;
  var i, j, k, e, dd, tt, px, py, pp, ang, res, ix, bc, ba, al, fe, fs, ft, fx, fy, fa, q2, wsum;
  var nearD = Infinity, anyNear = false, hidden = false;
  var ms, dxm, dym, A, Bq, Cq, disc, sq, t1, t2, tI, qx, qy, am2;
  SHOTS = []; TOP = null; LASER = null; FRAG = null; NEAR = null;

  for (j = 0; j < EN.length; j++) {
    dd = Math.hypot(EN[j].x - mx, EN[j].y - my);
    if (!EN[j].inv && dd < nearD) { nearD = dd; NEAR = { e: EN[j], d: dd }; }
  }

  // 直射：按敌人的当前速度做提前量迭代，只有弹道先打中该敌人才算方案
  for (j = 0; j < EN.length; j++) {
    e = EN[j];
    dd = Math.hypot(e.x - mx, e.y - my);
    if (dd > 950) continue;
    anyNear = true;
    if (!clearLine(mx, my, e.x, e.y)) hidden = true;
    if (e.inv) continue;
    tt = dd / B_SPEED; px = e.x; py = e.y;
    for (k = 0; k < 3; k++) {
      pp = USE_ARC ? predictEnemy(e, tt) : { x: e.x + e.vx * tt, y: e.y + e.vy * tt };
      px = pp.x; py = pp.y;
      tt = Math.hypot(px - mx, py - my) / B_SPEED;
    }
    ang = Math.atan2(py - my, px - mx);
    res = traceBullet(mx, my, ang, MAXL, TG, GR, 4);
    if (res.idx === e.idx) addShot(e, ang, res.len, res.bounces);
  }

  // 反弹：只有存在被墙挡住的敌人时才需要采样
  if (anyNear) {
    if (NOW - BOUNCE_AT >= 4 || NOW < BOUNCE_AT) {
      sampleBounceShots(mx, my, MAXL, GR);
      BOUNCE_AT = NOW;
    }
    for (k = 0; k < BOUNCE_LIST.length; k++) {
      ix = ENI[BOUNCE_LIST[k].id];
      if (ix < 0) continue;
      res = traceBullet(mx, my, BOUNCE_LIST[k].ang, MAXL, TG, GR, 4);
      if (res.idx === ix) addShot(EN[ix], BOUNCE_LIST[k].ang, res.len, res.bounces);
    }
  }

  // 拦截敌方追踪弹：解二次方程得到子弹与追踪弹相遇的时刻，朝相遇点开火即可击落它
  ms = state.missiles || [];
  for (k = 0; k < ms.length; k++) {
    if (ms[k].owner === ME.id) continue;
    dxm = ms[k].x - mx; dym = ms[k].y - my;
    if (dxm * dxm + dym * dym > MISSILE_R * MISSILE_R) continue;
    A = ms[k].vx * ms[k].vx + ms[k].vy * ms[k].vy - B_SPEED * B_SPEED;
    Bq = 2 * (dxm * ms[k].vx + dym * ms[k].vy);
    Cq = dxm * dxm + dym * dym;
    tI = -1;
    if (Math.abs(A) < 1e-6) {
      if (Bq < 0) tI = -Cq / Bq;
    } else {
      disc = Bq * Bq - 4 * A * Cq;
      if (disc >= 0) {
        sq = Math.sqrt(disc);
        t1 = (-Bq - sq) / (2 * A); t2 = (-Bq + sq) / (2 * A);
        if (t1 >= 0 && (t2 < 0 || t1 < t2)) tI = t1;
        else if (t2 >= 0) tI = t2;
      }
    }
    if (tI < 0 || tI > 1.5) continue;
    qx = ms[k].x + ms[k].vx * tI; qy = ms[k].y + ms[k].vy * tI;
    if (!clearLine(mx, my, qx, qy)) continue;
    am2 = Math.atan2(qy - my, qx - mx);
    SHOTS.push({ ang: am2, tol: 0.09, id: -5, val: 1.2 - 0.6 * angGap(ME.a, am2), missile: true });
  }

  // 激光：240 个方向中找能照到最多敌人的那一个（仅在持有激光且可用时计算）
  if (wt === 'laser' && ME.cd <= 1e-9) {
    bc = 0; ba = 0;
    for (i = 0; i < 240; i++) {
      al = -Math.PI + (i + 0.5) * TAU / 240;
      TMP.length = 0;
      laserTrace(mx, my, al, P.laser.bounces, TMP, null);
      wsum = 0;
      for (q2 = 0; q2 < TMP.length; q2++) wsum += EN[TMP[q2]].shield ? LASER_SHIELD_W : 1;
      if (TMP.length > 0 && wsum > bc) { bc = wsum; ba = al; }
    }
    if (bc > 0) LASER = { ang: ba, count: bc };
  }

  // 手雷：只看最近的敌人；提前量迭代后，若直线（允许反弹）能碰到它，记为投掷方案（安全性在 think 里再查）
  if (wt === 'frag' && ME.cd <= 1e-9 && NEAR && NEAR.d < 210 && !NEAR.e.inv) {
    fe = NEAR.e; fs = P.frag.speed; ft = NEAR.d / fs; fx = fe.x; fy = fe.y;
    for (k = 0; k < 3; k++) {
      fx = fe.x + fe.vx * ft; fy = fe.y + fe.vy * ft;
      ft = Math.hypot(fx - mx, fy - my) / fs;
    }
    fa = Math.atan2(fy - my, fx - mx);
    res = traceBullet(mx, my, fa, fs * P.frag.fuse, TGN, 0, 2);
    if (res.idx === fe.idx && fragReady(mx, my, fa)) FRAG = { ang: fa, idx: fe.idx };
  }

  for (k = 0; k < SHOTS.length; k++) if (!TOP || SHOTS[k].val > TOP.val) TOP = SHOTS[k];
  if (TOP && TOP.val < -0.8) TOP = null;
}

// ---------------------------------------------------------------- 危险登记与目标选择

// 把本帧所有危险预先展开成未来轨迹（每帧一次）
function buildHazards(state) {
  var i, b, tr, k, mt, bo, mn, own, hot, j, bl, ms, bs, mns;
  bl = state.bullets || []; ms = state.missiles || []; bs = state.bombs || []; mns = state.mines || [];
  TR_B = []; TR_M = []; TR_K = []; TR_N = []; BEAMS = [];

  // 子弹与碎片：己方的也登记（它们可能绕回来），并记录已存活时间与保护期
  for (i = 0; i < bl.length; i++) {
    b = bl[i];
    if (Math.hypot(b.x - ME.x, b.y - ME.y) > BULLET_R) continue;
    tr = buildTrack(b.x, b.y, b.vx, b.vy, b.radius);
    tr.own = b.owner === ME.id;
    tr.frag = b.kind === 'frag';
    tr.life = b.timeLeft;
    tr.age0 = (tr.frag ? P.frag.pieceLife : B_LIFE) - b.timeLeft;
    tr.grace = tr.own ? (tr.frag ? P.frag.pieceGrace : B_GRACE) : 0;
    TR_B.push(tr);
  }

  // 追踪弹：按直线外推（它会转向，这里只是近似）
  for (i = 0; i < ms.length; i++) {
    mt = ms[i];
    if (mt.owner === ME.id || Math.hypot(mt.x - ME.x, mt.y - ME.y) > 300) continue;
    tr = { px: new Float64Array(H + 1), py: new Float64Array(H + 1), r: P.homing.radius, life: mt.timeLeft };
    for (k = 0; k <= H; k++) {
      tr.px[k] = mt.x + mt.vx * k * DT;
      tr.py[k] = mt.y + mt.vy * k * DT;
    }
    TR_M.push(tr);
  }

  // 手雷：记录引信到期的帧，碰到我时的引爆在评估里按接触处理
  for (i = 0; i < bs.length; i++) {
    bo = bs[i];
    if (Math.hypot(bo.x - ME.x, bo.y - ME.y) > 260) continue;
    tr = buildTrack(bo.x, bo.y, bo.vx, bo.vy, P.frag.radius);
    tr.own = bo.owner === ME.id;
    tr.kx = Math.max(1, Math.ceil(bo.fuseLeft / DT - 1e-9));
    TR_K.push(tr);
  }

  // 地雷：己方地雷只有在主人已离开过安全距离（MINE_UNSAFE）后才会伤到自己；敌方地雷始终是威胁
  for (i = 0; i < mns.length; i++) {
    mn = mns[i];
    own = mn.owner === ME.id;
    if (own && !MINE_UNSAFE[mn.id] &&
        distHull(mn.x, mn.y, ME.x, ME.y, ME.cs, ME.sn) > P.mine.trigger + P.mine.ownerMargin) {
      MINE_UNSAFE[mn.id] = true;
    }
    hot = false;
    for (j = 0; j < EN.length; j++) {
      if (Math.hypot(EN[j].x - mn.x, EN[j].y - mn.y) < 300) { hot = true; break; }
    }
    TR_N.push({
      x: mn.x, y: mn.y,
      threat: !own || !!MINE_UNSAFE[mn.id],
      hot: hot,
      armTick: mn.armed ? 0 : Math.max(1, Math.ceil((P.mine.arm - (P.mine.life - mn.timeLeft)) / DT))
    });
  }

  // 敌方持有激光时，把它当前朝向的光束当作威胁线段
  for (i = 0; i < EN.length; i++) {
    if (EN[i].weapon === 'laser') laserTrace(EN[i].x, EN[i].y, EN[i].a, P.laser.bounces, null, BEAMS);
  }

  // 数组不够大时扩容（扩容只在这里发生，热循环里不分配）
  if (TR_B.length > HB.length) HB = new Uint8Array(TR_B.length * 2);
  if (TR_M.length > HM.length) HM = new Uint8Array(TR_M.length * 2);
  if (TR_K.length > HK.length) HK = new Uint8Array(TR_K.length * 2);
  if (TR_N.length > HN.length) HN = new Uint8Array(TR_N.length * 2);
}

// 道具的价值：已经持有道具时不抢（新道具会顶掉旧的）；护盾只在没有护盾时有价值
function enemyWithin(R) {
  for (var i = 0; i < EN.length; i++) { if (Math.hypot(EN[i].x - ME.x, EN[i].y - ME.y) < R) return true; }
  return false;
}

function propValue(type) {
  if (type === 'laser') return VAL_LASER;
  if (type === 'homing') return VAL_HOMING;
  if (type === 'triple') return 2.6;
  if (type === 'rapid') return 2.4;
  if (type === 'frag') return FRAG_VAL;
  return MINE_VAL;                 // 地雷
}

// 手上已经持有的道具的价值（地雷较少用到，价值低，容易被替换）
function heldValue(type) {
  if (type === 'mine') return 1.2;
  return propValue(type);
}

// 道具的价值：护盾只在没有护盾时有价值；持有道具时，只有明显更好的道具才替换（ITEM_REPLACE_ON）
function itemValue(type) {
  if (type === 'shield') return ME.shield ? 0 : (enemyWithin(400) ? SHIELD_VAL_NEAR : SHIELD_VAL_FAR);
  if (!ME.weapon) return propValue(type);
  if (!ITEM_REPLACE_ON || ME.weapon.type === type) return 0;
  var v = propValue(type);
  return v > heldValue(ME.weapon.type) + 0.5 ? v : 0;
}

// 选移动目标：先看能否在时限内拿到道具；否则追击最近且容易打的敌人，有视线时保持交战距离
function pickGoal(state) {
  var items = state.items || [], bestI = null, bs = 0, i, it, val, steps, sc;
  var tgt = null, tk = Infinity, e, key, d, s, facing;
  GOAL = null; GOAL_W = 1.2;
  for (i = 0; i < items.length; i++) {
    it = items[i];
    val = itemValue(it.type);
    if (val < PICK_MIN) continue;
    steps = pathDist(ME.x, ME.y, it.x, it.y) + 1;
    if (steps > (val >= 3.0 ? PICK_HI : 12)) continue;
    if (steps * CELL / TANK_SPEED > it.timeLeft * 0.8) continue;
    sc = val / (1 + steps * 0.2);
    if (sc > bs) { bs = sc; bestI = it; }
  }
  if (bestI) {
    GOAL = waypointTo(ME.x, ME.y, bestI.x, bestI.y);
    GOAL_W = 1.0;
    return;
  }
  if ((state.time || 0) < OPEN_T) return;                    // 开局阶段：只拿道具，不主动追击
  if (MULTI_SKIP && EN.length >= 3 && AGG < 0.5) return;     // 三人以上且攻击性低：让别人先打
  for (i = 0; i < EN.length; i++) {
    e = EN[i];
    if (e.inv) continue;
    d = Math.hypot(e.x - ME.x, e.y - ME.y);
    facing = (d < 500 && angGap(e.a, Math.atan2(ME.y - e.y, ME.x - e.x)) < 0.5) ? THREAT_KEY : 0;
    key = pathDist(ME.x, ME.y, e.x, e.y) * 100 + d * 0.2 + (e.shield ? 60 : 0) - facing;
    if (key < tk) { tk = key; tgt = e; }
  }
  if (!tgt) return;
  d = Math.hypot(tgt.x - ME.x, tgt.y - ME.y);
  if (d < 400 && clearLine(ME.x, ME.y, tgt.x, tgt.y)) {
    s = (ENGAGE_D - ENGAGE_SHRINK * AGG) / Math.max(d, 1);
    GOAL = { x: tgt.x + (ME.x - tgt.x) * s, y: tgt.y + (ME.y - tgt.y) * s };
    GOAL_W = 0.6;
  } else {
    GOAL = waypointTo(ME.x, ME.y, tgt.x, tgt.y);
    GOAL_W = 1.2 + 0.8 * AGG;
  }
}

// ---------------------------------------------------------------- 自伤检查

// 沿计划姿态（TX[1],TY[1]）发射一颗子弹，模拟整条弹道（含墙面反弹与保护期）。
// 若它在保护期之后会打回自己，返回真。假设前瞻时间之后我们保持最后的姿态
function bulletReturnsToSelf(ang) {
  var cs = Math.cos(ang), sn = Math.sin(ang);
  var b = { x: TX[1] + cs * MUZZLE, y: TY[1] + sn * MUZZLE, vx: cs * B_SPEED, vy: sn * B_SPEED, r: B_RADIUS };
  var K = Math.round(B_LIFE / DT), k, p, i, e;
  for (k = 1; k <= K; k++) {
    moveBouncing(b, DT, WALLS);
    for (i = 0; i < EN.length; i++) {
      e = EN[i];
      if (hitsHull(b.x, b.y, b.r, e.x, e.y, e.cs, e.sn)) return false;   // 先打中敌人，子弹就消失了
    }
    if (k * DT < B_GRACE) continue;                                      // 保护期内不会伤到自己
    p = k <= H ? k : H;
    if (hitsHull(b.x, b.y, b.r + (EN.length === 1 ? SELF_PAD_DUEL : SELF_PAD), TX[p], TY[p], Math.cos(TA[p]), Math.sin(TA[p]))) return true;
  }
  return false;
}

// 开火是否安全：三连发要把三颗子弹都检查一遍
function firingSafe(ang, triple) {
  if (bulletReturnsToSelf(ang)) return false;
  if (triple && (bulletReturnsToSelf(ang - P.triple.spread) || bulletReturnsToSelf(ang + P.triple.spread))) return false;
  return true;
}

// 手雷安全检查：模拟手雷从 (sx,sy) 沿 ang 飞出，直到碰到敌人或引信到期，得到爆炸点；
// 然后从爆炸点向 72 个方向发射碎片（引擎的碎片起始角带随机偏移，这里取最坏情况）。
// 任一块碎片在保护期之后会打中自己，就返回假
function fragIsSafe(sx, sy, ang) {
  var cs = Math.cos(ang), sn = Math.sin(ang), i, k, e, px, py, K, g, range, grace, a, boom;
  g = { x: sx + cs * MUZZLE, y: sy + sn * MUZZLE, vx: cs * P.frag.speed, vy: sn * P.frag.speed, r: P.frag.radius };
  K = Math.ceil(P.frag.fuse / DT);
  for (k = 1; k <= K; k++) {
    moveBouncing(g, DT, WALLS);
    boom = false;
    for (i = 0; i < EN.length; i++) {
      e = EN[i];
      if (hitsHull(g.x, g.y, g.r, e.x, e.y, e.cs, e.sn)) { boom = true; break; }
    }
    if (boom) break;
  }
  px = g.x; py = g.y;
  TGF.length = 0;
  for (i = 0; i < TGN.length; i++) TGF.push(TGN[i]);
  TGF.push({ x: sx, y: sy, cs: cs, sn: sn, idx: -2, self: true });
  range = P.frag.pieceSpeed * P.frag.pieceLife * FRAG_RANGE_K;
  grace = P.frag.pieceGrace * P.frag.pieceSpeed;
  for (i = 0; i < 72; i++) {
    a = i * TAU / 72;
    if (traceBullet(px, py, a, range, TGF, grace, 3).self) return false;
  }
  return true;
}

// 手雷能否现在投掷：直线（允许反弹）碰到敌人，并且碎片安全
function fragReady(sx, sy, ang) {
  var r = traceBullet(sx, sy, ang, P.frag.speed * P.frag.fuse, TGN, 0, 2);
  if (r.idx < 0) return false;
  if (FRAG_CLOSE_D > 0 && r.len < FRAG_CLOSE_D) return true;
  return fragIsSafe(sx, sy, ang);
}

// 放地雷的条件：身后 170 像素内有敌人（放下的雷能挡住追兵）
function mineSpotOK() {
  var j, e, dx, dy;
  for (j = 0; j < EN.length; j++) {
    e = EN[j];
    if (e.inv) continue;
    dx = e.x - TX[1]; dy = e.y - TY[1];
    if (Math.sqrt(dx * dx + dy * dy) < MINE_D && angGap(TA[1], Math.atan2(dy, dx)) > MINE_ANG) return true;
  }
  return false;
}

// ---------------------------------------------------------------- 候选动作的逐帧模拟与评分

// 以恒定 (m, tau) 模拟 H 帧，统计致命命中、被瞄准的暴露、瞄准敌人的机会与朝目标的推进。
// record 为真时把逐帧位置保存到 TX、TY、TA（供开火检查）。返回分数，越高越好
function evalCandidate(m, tau, record, same) {
  var x = ME.x, y = ME.y, a = ME.a, k, i, j, t, inv, cs = 0, sn = 0;
  var step = m * (m >= 0 ? TANK_SPEED : TANK_REV) * DT;
  var nB = TR_B.length, nM = TR_M.length, nK = TR_K.length, nN = TR_N.length;
  var pen = 0, nl = 0, beamHit = false, first = ME.shield ? SHIELD_PEN : 1000;
  var PK = ENDGAME ? ENDGAME_PEN : 1;   // 终局时降低致命风险的权重
  var bt, mt, bo, mn, hitNow, dk, dd;
  for (i = 0; i < nB; i++) HB[i] = 0;
  for (i = 0; i < nM; i++) HM[i] = 0;
  for (i = 0; i < nK; i++) HK[i] = 0;
  for (i = 0; i < nN; i++) HN[i] = 0;

  for (k = 1; k <= H; k++) {
    a = normAngle(a + tau * TANK_TURN * DT);
    cs = Math.cos(a); sn = Math.sin(a);
    pushOut(x + cs * step, y + sn * step, cs, sn);
    x = OX; y = OY;
    if (record) { TX[k] = x; TY[k] = y; TA[k] = a; }
    t = k * DT;
    inv = t < ME.inv;

    // 子弹与碎片：自己的子弹在保护期内不伤自己
    for (i = 0; i < nB; i++) {
      bt = TR_B[i];
      if (HB[i] || t >= bt.life) continue;
      if (bt.own && t + bt.age0 < bt.grace) continue;
      if (hitsHull(bt.px[k], bt.py[k], bt.r, x, y, cs, sn)) {
        HB[i] = 1;
        if (!inv) { nl++; pen += (nl === 1 ? first : 1000) * PK; }
      }
    }
    // 追踪弹
    for (i = 0; i < nM; i++) {
      mt = TR_M[i];
      if (HM[i] || t >= mt.life) continue;
      if (hitsHull(mt.px[k], mt.py[k], mt.r, x, y, cs, sn)) {
        HM[i] = 1;
        if (!inv) { nl++; pen += (nl === 1 ? first : 1000) * PK; }
      }
    }
    // 手雷：敌方的碰到我就引爆；引信到期时我若在爆炸范围内（约 90 像素）也算致命
    for (i = 0; i < nK; i++) {
      bo = TR_K[i];
      if (HK[i]) continue;
      hitNow = !bo.own && hitsHull(bo.px[k], bo.py[k], bo.r, x, y, cs, sn);
      dk = bo.kx;
      if (!hitNow && k === dk && dk <= H && distHull(bo.px[dk], bo.py[dk], x, y, cs, sn) <= 90) hitNow = true;
      if (hitNow) {
        HK[i] = 1;
        if (!inv) { nl++; pen += (nl === 1 ? first : 1000) * PK; }
      }
    }
    // 地雷：威胁型地雷在触发距离内即引爆；已武装的地雷若附近有敌人，则爆炸范围内逐帧扣分
    for (i = 0; i < nN; i++) {
      mn = TR_N[i];
      if (HN[i] || k < mn.armTick || !mn.threat) continue;
      dd = distHull(mn.x, mn.y, x, y, cs, sn);
      if (dd <= P.mine.trigger) {
        HN[i] = 1;
        if (!inv) { nl++; pen += (nl === 1 ? first : 1000) * PK; }
      } else if (mn.hot && dd <= P.mine.blast) {
        pen += MINE_ZONE_PEN;
      }
    }
    // 敌方激光：只扣一次
    if (!beamHit) {
      for (i = 0; i < BEAMS.length; i += 4) {
        if (segHitsHull(BEAMS[i], BEAMS[i + 1], BEAMS[i + 2], BEAMS[i + 3], x, y, cs, sn, 0)) {
          beamHit = true;
          if (!inv) { nl++; pen += 500 * PK; }
          break;
        }
      }
    }
  }

  // 视界末端：进攻（瞄准敌人）、暴露（被敌人瞄准）、逼近（可能相撞）
  var off = 0, expo = 0, prox = 0, e, dx, dy, d, los, da, ao, ds, vv, de, ce, fx, fy;
  var seen = 0, crowd = 0;
  for (j = 0; j < EN.length; j++) {
    e = EN[j];
    dx = e.x - x; dy = e.y - y;
    d = Math.sqrt(dx * dx + dy * dy);
    if (d > 800) continue;
    los = clearLine(x, y, e.x, e.y);
    if (!e.inv && d > 1) {
      da = angGap(a, Math.atan2(dy, dx));
      ao = 1 - da / 0.4;
      if (ao > 0) {
        ds = d < 90 ? 0.6 : (d < 420 ? 1 : (d < 700 ? 0.55 : 0.2));
        vv = ao * ds * (los ? 1 : 0.25) * (e.shield ? 0.6 : 1);
        if (vv > off) off = vv;
      }
    }
    if (los && d < 640) {
      de = angGap(e.a, Math.atan2(y - e.y, x - e.x));
      ce = 1 - de / 0.45;
      if (ce > 0) expo += ce * (1 - d / 700) * (d < CLOSE_D2 ? CLOSE_EXPO2 : (d < CLOSE_D ? CLOSE_EXPO : 1));
    }
    if (los && d < 600) seen++;
    if (d < 260) crowd++;
    fx = e.x + e.vx * H * DT - x; fy = e.y + e.vy * H * DT - y;
    if (fx * fx + fy * fy < 42 * 42) prox++;
  }
  pen += 20 * prox + CROWD_PEN * (crowd >= 2 ? crowd - 1 : 0);

  var prog = 0;
  if (GOAL) {
    prog = clamp(Math.hypot(ME.x - GOAL.x, ME.y - GOAL.y) - Math.hypot(x - GOAL.x, y - GOAL.y), -40, 40);
  }
  var score = -pen + WOFF * off * MOK - WCONE * (1 - EXPO_AGG * AGG) * (EN.length === 1 ? DUEL_EXPO : 1) * (ENDGAME ? ENDGAME_EXPO : 1) * expo * (ME.shield ? SHIELD_EXPO : 1) + GOAL_W * MGK * 1.5 * prog - SEE_W * seen - (clearanceAt(x, y) < WALL_CLR ? WALL_PEN : 0) + ESC_W * (NB[cellIndex(x, y)].length - 2);
  if (m > 0) score += 0.4;
  if (same) score += 0.8;
  return score;
}

// 枚举候选动作：25 个（移动 × 转向）加 4 个“转向瞄准”组合，返回得分最高者。
// 瞄准方向优先级：激光 > 普通射击 > 手雷（手雷只在没有普通射击方案时才作为瞄准方向）
function chooseAction() {
  var aimAng = LASER ? LASER.ang : ((FRAG_PRIO && FRAG) ? FRAG.ang : (TOP ? TOP.ang : (FRAG ? FRAG.ang : null)));
  var tauAim = aimAng === null ? null : clamp(normAngle(aimAng - ME.a) / (TANK_TURN * DT) * 0.9, -1, 1);
  var fine = FINE || (FINE_THREAT && THREATNOW);
  var MOVES = fine ? MVF : MV, TURNS = fine ? TVF : MV, nAim = fine ? MVF.length : 4;
  var n = 0, mi, ti, c, bi = 0, bs = -Infinity, sc, same;
  for (mi = 0; mi < MOVES.length; mi++) {
    for (ti = 0; ti < TURNS.length; ti++) { CM[n] = MOVES[mi]; CT[n] = TURNS[ti]; n++; }
  }
  if (tauAim !== null) {
    for (mi = 0; mi < nAim; mi++) { CM[n] = MOVES[mi]; CT[n] = tauAim; n++; }
  }
  var scs = [];
  for (c = 0; c < n; c++) {
    same = CM[c] === lastMove && Math.abs(CT[c] - lastTurn) < 1e-9;
    sc = evalCandidate(CM[c], CT[c], false, same);
    scs[c] = sc;
    if (sc > bs) { bs = sc; bi = c; }
  }
  if (RAND_P > 0 && Math.random() < RAND_P) {
    var pool = [];
    for (c = 0; c < n; c++) if (scs[c] >= bs - RAND_DELTA) pool.push(c);
    if (pool.length > 1) bi = pool[Math.floor(Math.random() * pool.length)];
  }
  evalCandidate(CM[bi], CT[bi], true, false);   // 记录最优方案的逐帧位置，供开火检查
  return { m: CM[bi], tau: CT[bi] };
}

// ---------------------------------------------------------------- 追踪弹操控（新规则：发射者每帧用 steer 操控）

// 追踪弹能否现在发射：最近的存活敌人在 900 像素内，且格子路径不超过 14 格
function homingReady() {
  if (!NEAR || NEAR.d > HOMING_RANGE) return false;
  return pathDist(ME.x, ME.y, NEAR.e.x, NEAR.e.y) <= HOMING_PATH;
}

// 给位于 (mx,my)、朝向 ang 的一枚追踪弹计算本帧 steer（-1..1）。
// 目标：同一个敌人优先，否则取最近的存活敌人；有视线时瞄准预测的拦截点，否则沿格子路径走向。
function guideSteer(mx, my, ang) {
  var tgt = null, td = Infinity, i, e, d, sp, tt, px, py, pp, k, ax, ay, wp, want, diff, step;
  if (GUIDE_ID >= 0 && ENI[GUIDE_ID] >= 0) tgt = EN[ENI[GUIDE_ID]];
  if (!tgt) {
    for (i = 0; i < EN.length; i++) {
      e = EN[i];
      d = GUIDE_PATH ? pathDist(mx, my, e.x, e.y) : Math.hypot(e.x - mx, e.y - my);
      if (d < td) { td = d; tgt = e; }
    }
  }
  if (!tgt) return 0;
  GUIDE_ID = tgt.id;
  sp = P.homing.speed;
  tt = Math.hypot(tgt.x - mx, tgt.y - my) / sp;
  px = tgt.x; py = tgt.y;
  for (k = 0; k < 3; k++) {
    pp = USE_ARC ? predictEnemy(tgt, tt) : { x: tgt.x + tgt.vx * tt, y: tgt.y + tgt.vy * tt };
    px = pp.x; py = pp.y;
    tt = Math.hypot(px - mx, py - my) / sp;
  }
  ax = px; ay = py;
  if (!clearLine(mx, my, px, py)) {
    wp = waypointTo(mx, my, tgt.x, tgt.y);
    ax = wp.x; ay = wp.y;
  }
  want = Math.atan2(ay - my, ax - mx);
  diff = normAngle(want - ang);
  step = P.homing.turnRate * DT;
  return clamp(diff / step * 0.9, -1, 1);
}

// ---------------------------------------------------------------- 主流程与入口

function think(state) {
  var out = { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
  var me = state.me, raw = state.enemies || [], tick = state.tick | 0;
  var i, er, pv, el, vx, vy, w, sp, nextPos = {}, best, ang1, ready, wt, k, s, bestS, tolBoost;

  NOW = tick;

  // 1) 敌人追踪：速度取相邻两帧的差分（间隔超过 4 帧就不估计）
  EN = []; ENI.fill(-1);
  for (i = 0; i < raw.length; i++) {
    er = raw[i];
    nextPos[er.id] = { x: er.x, y: er.y, tick: tick, angle: er.angle };
    if (!er.alive) continue;
    pv = prevPos[er.id]; vx = 0; vy = 0; w = 0; sp = 0;
    if (pv && tick > pv.tick && tick - pv.tick <= 4) {
      el = (tick - pv.tick) * DT;
      vx = (er.x - pv.x) / el;
      vy = (er.y - pv.y) / el;
      w = normAngle(er.angle - pv.angle) / el;
      sp = ((er.x - pv.x) * Math.cos(er.angle) + (er.y - pv.y) * Math.sin(er.angle)) / el;
    }
    ENI[er.id] = EN.length;
    EN.push({
      id: er.id, idx: EN.length, x: er.x, y: er.y, a: er.angle,
      cs: Math.cos(er.angle), sn: Math.sin(er.angle), vx: vx, vy: vy, w: w, sp: sp,
      shield: !!er.shield, inv: !!er.invulnerable, weapon: er.weapon || null
    });
  }
  prevPos = nextPos;

  // 没有存活的敌人时（例如对局结束倒计时中）仍然要躲避飞行中的子弹，所以只在自己已死亡时才停止
  if (!me || !me.alive) return out;

  // 2) 己方状态
  ME = {
    id: me.id, x: me.x, y: me.y, a: me.angle, cs: Math.cos(me.angle), sn: Math.sin(me.angle),
    cd: me.fireCooldown || 0, ammo: me.ammo | 0, weapon: me.weapon || null,
    shield: !!me.shield, inv: me.invulnerable || 0
  };
  wt = ME.weapon ? ME.weapon.type : null;
  AGG = clamp(((state.time || 0) - TLIMIT * AGG_START) / (TLIMIT * AGG_SPAN), 0, 1);
  if (EN.length === 1) AGG = Math.max(AGG, DUEL_AGG);
  ENDGAME = ENDGAME_T > 0 && TLIMIT - (state.time || 0) < ENDGAME_T;
  if (ENDGAME) AGG = 1;

  TG = [];
  for (i = 0; i < EN.length; i++) {
    TG.push({ x: EN[i].x, y: EN[i].y, cs: EN[i].cs, sn: EN[i].sn, idx: EN[i].idx, self: false });
  }
  TGN = TG.slice(0);
  TG.push({ x: ME.x, y: ME.y, cs: ME.cs, sn: ME.sn, idx: -2, self: true });

  // 3) 危险、射击方案、目标、动作
  buildHazards(state);
  THREATNOW = TR_M.length > 0 || BEAMS.length > 0 || TR_B.some(function (t) { return !t.own; });
  MOK = EN.length >= 3 ? MULTI_OFF : 1;
  MGK = EN.length >= 3 ? MULTI_GOAL : 1;
  findShots(state);
  pickGoal(state);
  best = chooseAction();
  lastMove = best.m; lastTurn = best.tau;
  ang1 = TA[1];
  ready = ME.cd <= 1e-9;

  // 倒计时期间引擎会忽略动作：这里只做计算（用来预热），不输出动作
  if (state.phase === 'countdown') return out;

  out.move = best.m; out.turn = best.tau;

  // 4) 道具：使用时机以转向后的姿态为准
  if (ready) {
    if (wt === 'laser' && laserCountAt(TX[1], TY[1], ang1) > 0) out.useProp = true;
    else if (wt === 'frag' && fragReady(TX[1], TY[1], ang1)) out.useProp = true;
    else if (wt === 'homing' && homingReady()) out.useProp = true;
    else if (wt === 'mine' && mineSpotOK()) out.useProp = true;
  }

  // 追踪弹操控（新规则）：刚发射的按发射点计算；否则按自己第一枚在飞的追踪弹计算。steer 对自己所有追踪弹都生效
  if (out.useProp && wt === 'homing') {
    out.steer = guideSteer(TX[1] + Math.cos(ang1) * MUZZLE, TY[1] + Math.sin(ang1) * MUZZLE, ang1);
  } else {
    var ownM = null, qm;
    for (qm = 0; qm < (state.missiles || []).length; qm++) {
      if (state.missiles[qm].owner === me.id) { ownM = state.missiles[qm]; break; }
    }
    if (ownM) out.steer = guideSteer(ownM.x, ownM.y, ownM.angle);
  }

  // 5) 开火：在本帧的射击方案里选价值最高的，开火前做自伤检查
  if (!out.useProp && ready && (wt === 'rapid' || ME.ammo >= 1)) {
    tolBoost = wt === 'triple' ? (NEAR && NEAR.d < 150 ? TRIPLE_TOL_NEAR : 0.16) : 0;
    bestS = null;
    for (k = 0; k < SHOTS.length; k++) {
      s = SHOTS[k];
      if (angGap(ang1, s.ang) <= Math.max(s.tol, tolBoost) && (!bestS || s.val > bestS.val)) bestS = s;
    }
    if (bestS && AMMO_KEEP > 0 && ME.ammo <= AMMO_KEEP && wt !== 'rapid' && bestS.val < AMMO_VAL) bestS = null;
    if (bestS && bestS.id >= 0 && wt !== 'rapid' && wt !== 'triple' && ENI[bestS.id] >= 0) {
      var te = EN[ENI[bestS.id]];
      var dte = Math.hypot(te.x - ME.x, te.y - ME.y);
      var vlat = Math.abs(te.vx * Math.sin(bestS.ang) - te.vy * Math.cos(bestS.ang));
      if (dte > 150 && vlat > FIRE_LAT) bestS = null;
    }
    if (bestS && firingSafe(ang1, wt === 'triple')) out.fire = true;
  }
  return out;
}

// 初始化失败时的保底行为：朝最近的敌人转身，足够近时开火
function fallbackAction(state) {
  var me = state.me, enemies = state.enemies || [], best = null, bd = Infinity, i, e, d, da;
  for (i = 0; i < enemies.length; i++) {
    e = enemies[i];
    if (!e.alive) continue;
    d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < bd) { bd = d; best = e; }
  }
  if (!best) return { move: 0, turn: 0, fire: false, useProp: false };
  da = normAngle(Math.atan2(best.y - me.y, best.x - me.x) - me.angle);
  return { move: 0.5, turn: clamp(da * 3, -1, 1), fire: Math.abs(da) < 0.1 && bd < 500, useProp: false };
}

// 平台每帧调用的入口。内部出错时沿用上一帧的动作，保证这局 bot 仍然能动
function decide(state) {
  try {
    if (!READY) return fallbackAction(state);
    return think(state);
  } catch (err) {
    return { move: lastMove, turn: lastTurn, fire: false, useProp: false, steer: 0 };
  }
}
