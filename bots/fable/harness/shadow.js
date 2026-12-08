'use strict';
// How much of the map can a laser fired from a given cell centre NOT reach, at any angle?
const H = require('./harness');
const E = H.ENGINE, G = E.geom;
for (const key of ['grand', 'small']) {
  const map = E.buildMap(E.MAPS[key], E.CONFIG), walls = map.walls, B = E.CONFIG.props.laser.bounces;
  const NG = 22, gw = Math.round(map.width / NG), gh = Math.round(map.height / NG);
  const fr = [];
  for (let r = 0; r < map.rows; r++) for (let c = 0; c < map.cols; c++) {
    const sx = (c + 0.5) * map.cell, sy = (r + 0.5) * map.cell;
    const hit = new Uint8Array(gw * gh);
    for (let q = 0; q < 720; q++) {
      const ang = q * Math.PI * 2 / 720;
      let x = sx, y = sy, dx = Math.cos(ang), dy = Math.sin(ang);
      for (let seg = 0; seg <= B; seg++) {
        let best = null;
        for (const w of walls) { const h = G.rayRect(x, y, dx, dy, w.x1, w.y1, w.x2, w.y2); if (h && h.t >= 0 && (!best || h.t < best.t)) best = h; }
        if (!best) break;
        for (let u = 0; u <= best.t; u += 8) {
          const px = x + dx * u, py = y + dy * u;
          // a hull is about 24 wide: mark the nodes within 14 px
          for (let oy = -14; oy <= 14; oy += 14) for (let ox = -14; ox <= 14; ox += 14) {
            const ix = Math.floor((px + ox) / NG), iy = Math.floor((py + oy) / NG);
            if (ix >= 0 && iy >= 0 && ix < gw && iy < gh) hit[iy * gw + ix] = 1;
          }
        }
        const ex = x + dx * best.t, ey = y + dy * best.t;
        if (best.nx !== 0) dx = -dx; else dy = -dy;
        x = ex + best.nx * 1e-3; y = ey + best.ny * 1e-3;
      }
    }
    let n = 0; for (let i = 0; i < hit.length; i++) n += hit[i];
    fr.push(1 - n / hit.length);
  }
  fr.sort((a, b) => a - b);
  console.log(key, 'safe fraction of the map from a laser at a cell centre: min', (100 * fr[0]).toFixed(1) + '%', 'median', (100 * fr[fr.length >> 1]).toFixed(1) + '%', 'max', (100 * fr[fr.length - 1]).toFixed(1) + '%');
}
