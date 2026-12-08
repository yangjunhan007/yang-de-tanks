// doubao.bot - Tank Arena 强力AI Bot
let infoCache = null;
let cellGraph = null;
let lastCell = null;

// 角度归一化 [-π, π]
function normAng(a) {
    a = a % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a <= -Math.PI) a += Math.PI * 2;
    return a;
}

// 两点最短角度差
function angDelta(from, to) {
    let d = to - from;
    return normAng(d);
}

function distSq(x1, y1, x2, y2) {
    const dx = x1 - x2;
    const dy = y1 - y2;
    return dx * dx + dy * dy;
}

function dist(x1, y1, x2, y2) {
    return Math.sqrt(distSq(x1, y1, x2, y2));
}

function getCell(map, x, y) {
    const c = Math.floor(x / map.cell);
    const r = Math.floor(y / map.cell);
    return { c, r, key: `${c},${r}` };
}

// BFS寻路，仅当格子切换才执行
function buildBFS(map, startC, startR) {
    const cols = map.cols;
    const rows = map.rows;
    const dist = new Map();
    const prev = new Map();
    const queue = [];
    const startKey = `${startC},${startR}`;
    queue.push({ c: startC, r: startR });
    dist.set(startKey, 0);
    prev.set(startKey, null);

    while (queue.length > 0) {
        const cur = queue.shift();
        const ck = `${cur.c},${cur.r}`;
        const cell = map.cells[cur.r][cur.c];
        const neighbors = [];
        if (!cell.e && cur.c + 1 < cols) neighbors.push({ c: cur.c + 1, r: cur.r });
        if (!cell.w && cur.c - 1 >= 0) neighbors.push({ c: cur.c - 1, r: cur.r });
        if (!cell.s && cur.r + 1 < rows) neighbors.push({ c: cur.c, r: cur.r + 1 });
        if (!cell.n && cur.r - 1 >= 0) neighbors.push({ c: cur.c, r: cur.r - 1 });

        for (const nb of neighbors) {
            const nk = `${nb.c},${nb.r}`;
            if (!dist.has(nk)) {
                dist.set(nk, dist.get(ck) + 1);
                prev.set(nk, ck);
                queue.push(nb);
            }
        }
    }
    return { dist, prev };
}

// 获取路径下一个路点
function getNextWaypoint(map, bfsResult, targetX, targetY) {
    const tc = Math.floor(targetX / map.cell);
    const tr = Math.floor(targetY / map.cell);
    const targetKey = `${tc},${tr}`;
    let curKey = targetKey;
    const prev = bfsResult.prev;
    if (!prev.has(curKey)) {
        return { x: targetX, y: targetY };
    }
    while (prev.get(curKey) !== null) {
        const p = prev.get(curKey);
        if (prev.get(p) === null) break;
        curKey = p;
    }
    const [cc, cr] = curKey.split(',').map(Number);
    return {
        x: (cc + 0.5) * map.cell,
        y: (cr + 0.5) * map.cell
    };
}

// 视线检测，判断两点之间是否被墙挡住
function lineBlocked(walls, x1, y1, x2, y2) {
    for (const w of walls) {
        const xmin = w.x1;
        const xmax = w.x2;
        const ymin = w.y1;
        const ymax = w.y2;
        const dx = x2 - x1;
        const dy = y2 - y1;
        let tmin = -1e20;
        let tmax = 1e20;
        if (Math.abs(dx) > 0.0001) {
            let t1 = (xmin - x1) / dx;
            let t2 = (xmax - x1) / dx;
            if (t1 > t2) [t1, t2] = [t2, t1];
            tmin = Math.max(tmin, t1);
            tmax = Math.min(tmax, t2);
        } else {
            if (x1 < xmin || x1 > xmax) return true;
        }
        if (Math.abs(dy) > 0.0001) {
            let t1 = (ymin - y1) / dy;
            let t2 = (ymax - y1) / dy;
            if (t1 > t2) [t1, t2] = [t2, t1];
            tmin = Math.max(tmin, t1);
            tmax = Math.min(tmax, t2);
        } else {
            if (y1 < ymin || y1 > ymax) return true;
        }
        if (tmin <= tmax && tmax >= 0 && tmin <= 1) return true;
    }
    return false;
}

function init(info) {
    infoCache = info;
    lastCell = null;
    cellGraph = null;
}

function decide(state) {
    const me = state.me;
    if (!me.alive) return { move: 0, turn: 0, fire: false, useProp: false, steer: 0 };
    const map = infoCache.map;
    const walls = map.walls;

    const myCell = getCell(map, me.x, me.y);
    // 仅跨格子的时候重建BFS，极大减少运算量，防止超时
    if (!lastCell || lastCell.key !== myCell.key) {
        cellGraph = buildBFS(map, myCell.c, myCell.r);
        lastCell = myCell;
    }

    // 筛选存活敌人
    let aliveEnemies = state.enemies.filter(e => e.alive);
    let bestEnemy = null;
    let minEnemyDist = Infinity;
    for (const e of aliveEnemies) {
        const d = dist(me.x, me.y, e.x, e.y);
        if (d < minEnemyDist) {
            minEnemyDist = d;
            bestEnemy = e;
        }
    }

    // 寻找最近道具
    let bestItem = null;
    let minItemDist = Infinity;
    for (const it of state.items) {
        const d = dist(me.x, me.y, it.x, it.y);
        if (d < minItemDist) {
            minItemDist = d;
            bestItem = it;
        }
    }

    // 目标优先级
    let targetX, targetY;
    if (bestItem && minItemDist < 220 && (!me.weapon || minItemDist * 0.7 < minEnemyDist)) {
        targetX = bestItem.x;
        targetY = bestItem.y;
    } else if (bestEnemy) {
        targetX = bestEnemy.x;
        targetY = bestEnemy.y;
    } else {
        targetX = me.x + 140 * Math.cos(me.angle);
        targetY = me.y + 140 * Math.sin(me.angle);
    }

    const wp = getNextWaypoint(map, cellGraph, targetX, targetY);
    const desiredAngle = Math.atan2(wp.y - me.y, wp.x - me.x);
    let turnDelta = angDelta(me.angle, desiredAngle);
    let turn = Math.max(-1, Math.min(1, turnDelta * 2.8));

    let move = 0;
    const wpDist = dist(me.x, me.y, wp.x, wp.y);
    if (Math.abs(turnDelta) < 0.75) {
        move = 1;
    } else {
        move = 0.25;
    }

    let fire = false;
    let useProp = false;
    let steer = 0;

    if (bestEnemy) {
        const enemyAngle = Math.atan2(bestEnemy.y - me.y, bestEnemy.x - me.x);
        const aimError = Math.abs(angDelta(me.angle, enemyAngle));
        const canShootDirect = !lineBlocked(walls, me.x, me.y, bestEnemy.x, bestEnemy.y);

        if (aimError < 0.14 && canShootDirect && me.ammo >= 1) {
            fire = true;
        }

        if (me.weapon) {
            const wt = me.weapon.type;
            if (["laser", "homing", "frag", "mine"].includes(wt)) {
                if (aimError < 0.22 && minEnemyDist < 450) {
                    useProp = true;
                }
            }
        }

        steer = Math.max(-1, Math.min(1, angDelta(me.angle, enemyAngle) * 2.2));
    }

    // 躲避飞来子弹
    for (const bullet of state.bullets) {
        const bulletDist = dist(me.x, me.y, bullet.x, bullet.y);
        if (bulletDist < 90) {
            turn = turn > 0 ? -1 : 1;
            move = 0.4;
            fire = false;
        }
    }

    // 躲避地雷
    for (const mine of state.mines) {
        const md = dist(me.x, me.y, mine.x, mine.y);
        if (md < 110) {
            turn = turn > 0 ? -1 : 1;
            move = -0.3;
            fire = false;
        }
    }

    // 弹药低，优先捡道具，减少开火
    if (me.ammo <= 2 && bestItem && minItemDist < 320) {
        fire = false;
    }

    // 边界防卡墙
    const margin = 36;
    if (me.x < margin) { turn = 0.8; move = 0.3; }
    if (me.x > map.width - margin) { turn = -0.8; move = 0.3; }
    if (me.y < margin) { turn = -0.8; move = 0.3; }
    if (me.y > map.height - margin) { turn = 0.8; move = 0.3; }

    return {
        move: move,
        turn: turn,
        fire: fire,
        useProp: useProp,
        steer: steer
    };
}
