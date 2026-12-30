// The city: a grid of streets with sidewalks, buildings, a park, a parking lot, a gas station and a
// construction site; breakable street furniture (props.js); signals; and traffic that follows the lanes.
import { Convex, boxConvex, wedgeConvex, prismConvex, GRAVITY } from './physics.js';
import { Props } from './props.js';

export const CITY = {
  S: 75,          // grid spacing (center line to center line)
  N: 2,           // grid lines at -N..N in x and z
  W: 14,          // curb to curb
  SW: 4,          // sidewalk width
  CH: 5,          // corner chamfer (rounded corners so turns clear the curb)
  CURB: 0.06,     // sidewalk height (low, with a sloped edge: you can drive up onto it)
  CURB_BEVEL: 0.3,
  LANES: [1.75, 5.25], // lane centers right of the center line
  STOP: 12,       // stop line, from the intersection center
  vmax: 13,
};
const { S, N, W, SW, CH, CURB, CURB_BEVEL, LANES, STOP } = CITY;
const L = S * N;            // outermost street center line
const HW = W / 2;
const EDGE = L + HW + SW;   // outer edge of the outer sidewalk

// ---------- small helpers ----------
function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rightOf = (d) => [-d[1], d[0]];
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const at = (C, d, a, b) => { const r = rightOf(d); return [C[0] + d[0] * a + r[0] * b, C[1] + d[1] * a + r[1] * b]; };

// a flat-topped convex slab from a polygon (x, z points, any winding). With `bevel`, the edges slope up over
// that width instead of a vertical step (a sidewalk curb you can roll up onto)
function slabConvex(poly, y0, y1, kind, bevel = 0) {
  const pts = poly.filter((p, i) => { const q = poly[(i + 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
  const n = pts.length;
  let cx = 0, cz = 0; for (const p of pts) { cx += p[0] / n; cz += p[1] / n; }
  // outward normal of each edge i (pts[i] -> pts[i+1])
  const nrm = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    let nx = b[1] - a[1], nz = -(b[0] - a[0]);
    const l = Math.hypot(nx, nz); nx /= l; nz /= l;
    if ((a[0] - cx) * nx + (a[1] - cz) * nz < 0) { nx = -nx; nz = -nz; }
    return [nx, nz];
  });
  // the top outline, inset by the bevel
  const top = pts.map((p, i) => {
    if (!bevel) return p;
    const a = nrm[(i + n - 1) % n], b = nrm[i], k = bevel / (1 + a[0] * b[0] + a[1] * b[1]);
    return [p[0] - (a[0] + b[0]) * k, p[1] - (a[1] + b[1]) * k];
  });
  const verts = [], edges = [], planes = [];
  for (const p of pts) verts.push([p[0], y0, p[1]]);
  for (const p of top) verts.push([p[0], y1, p[1]]);
  const H = y1 - y0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], [nx, nz] = nrm[i];
    if (bevel) {
      const l = Math.hypot(H, bevel), px = (nx * H) / l, py = bevel / l, pz = (nz * H) / l;
      planes.push({ x: px, y: py, z: pz, d: px * a[0] + py * y0 + pz * a[1] });
    } else planes.push({ x: nx, y: 0, z: nz, d: nx * a[0] + nz * a[1] });
    edges.push([i, (i + 1) % n], [i + n, ((i + 1) % n) + n], [i, i + n]);
  }
  planes.push({ x: 0, y: 1, z: 0, d: y1 });
  if (y0 > 0.01) planes.push({ x: 0, y: -1, z: 0, d: -y0 });
  return new Convex(planes, verts, edges, kind);
}
const curbSlab = (poly) => slabConvex(poly, 0, CURB, 'sidewalk', CURB_BEVEL);
// rectangle with optional chamfered corners: c = [x0z0, x1z0, x1z1, x0z1]
function chamferRect(x0, z0, x1, z1, c = [CH, CH, CH, CH]) {
  return [[x0 + c[0], z0], [x1 - c[1], z0], [x1, z0 + c[1]], [x1, z1 - c[2]], [x1 - c[2], z1], [x0 + c[3], z1], [x0, z1 - c[3]], [x0, z0 + c[0]]];
}

// ---------- block plan ----------
// 4 x 4 blocks; (bi, bj) counts from -x / -z
const BLOCKS = {
  '1,1': 'downtown', '2,1': 'downtown', '2,2': 'downtown',
  '1,2': 'park', '0,0': 'parking', '3,3': 'construction', '3,0': 'gas',
  '1,0': 'midrise', '2,0': 'midrise', '3,1': 'midrise', '3,2': 'midrise', '2,3': 'midrise',
  '0,1': 'houses', '0,2': 'houses', '0,3': 'houses', '1,3': 'houses',
};
const PALETTE = {
  downtown: ['#8fa3b5', '#6f8296', '#a9b4bd', '#5d6e7e', '#b7b0a3', '#7b8a8f'],
  midrise: ['#a8654a', '#8e5a43', '#b98b6b', '#c4b59c', '#8c7a6b', '#9b4f3d', '#ae9c84'],
  houses: ['#e6dcc6', '#c9d6c4', '#d9c3a5', '#bfcbd6', '#e8d29a', '#d6b4a8'],
};

export function buildCity(world, { seed = 7, host = true } = {}) {
  const rnd = mulberry(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const add = (cv, kind) => { if (kind) cv.kind = kind; world.addConvex(cv); return cv; };
  const props = new Props(world);
  const city = {
    props, marks: [], buildings: [], roofs: [], inters: new Map(), lots: [], parkedSpots: [], time: 0,
    traffic: [], stats: { smashed: 0, wrecked: 0, redLights: 0 }, bounds: EDGE + 14, lifts: [],
  };
  world.city = city;
  const mark = (poly, color, y = 0.012) => city.marks.push({ poly, color, y });
  const rect = (x0, z0, x1, z1, color, y) => mark([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], color, y);
  // a strip along direction d from `C`: a in [a0, a1] along, b in [b0, b1] across (right)
  const strip = (C, d, a0, a1, b0, b1, color, y) => mark([at(C, d, a0, b0), at(C, d, a1, b0), at(C, d, a1, b1), at(C, d, a0, b1)], color, y);

  // ---------- intersections ----------
  const key = (i, j) => `${i},${j}`;
  for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) {
    const edge = Math.abs(i) === N || Math.abs(j) === N, corner = Math.abs(i) === N && Math.abs(j) === N;
    city.inters.set(key(i, j), {
      i, j, x: i * S, z: j * S, kind: corner ? 'corner' : edge ? 'tee' : 'signal',
      // along the ring road at a tee: that axis has priority
      ringAxis: Math.abs(i) === N ? 1 : Math.abs(j) === N ? 0 : -1,
      offset: rnd() * 29, signals: [], out: false,
    });
  }
  city.inter = (i, j) => city.inters.get(key(i, j));
  city.neighbors = (I) => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter((d) => city.inters.has(key(I.i + d[0], I.j + d[1])));

  // ---------- road markings ----------
  const YEL = '#e2b52a', WHT = '#e9e9e4';
  for (const I of city.inters.values()) {
    const C = [I.x, I.z];
    for (const d of city.neighbors(I)) {
      // each street is drawn once, from its -x / -z end
      if (d[0] < 0 || d[1] < 0) continue;
      const a0 = STOP, a1 = S - STOP;
      strip(C, d, a0, a1, -0.27, -0.09, YEL); strip(C, d, a0, a1, 0.09, 0.27, YEL);
      for (let a = a0 + 1; a + 3 < a1; a += 9) { strip(C, d, a, a + 3, 3.43, 3.57, WHT); strip(C, d, a, a + 3, -3.57, -3.43, WHT); }
      // stop lines (right-hand side of each approach)
      strip(C, d, S - STOP, S - STOP + 0.45, 0.1, HW - 0.3, WHT);
      strip(C, d, STOP - 0.45, STOP, -HW + 0.3, -0.1, WHT);
    }
    // zebra crossings on every leg
    for (const d of city.neighbors(I)) {
      for (let b = -HW + 0.8; b < HW - 0.5; b += 1.3) strip(C, d, HW + 1, HW + 4.2, b, b + 0.65, WHT);
    }
  }

  // ---------- blocks ----------
  const blockRect = (bi, bj) => [S * (bi - N) + HW, S * (bj - N) + HW, S * (bi - N + 1) - HW, S * (bj - N + 1) - HW];
  const sides = []; // sidewalk edges along streets, for street furniture
  for (let bi = 0; bi < 2 * N; bi++) for (let bj = 0; bj < 2 * N; bj++) {
    const type = BLOCKS[`${bi},${bj}`] || 'midrise';
    const [x0, z0, x1, z1] = blockRect(bi, bj);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const block = { bi, bj, type, x0, z0, x1, z1, gaps: { S: [], N: [], W: [], E: [] } };
    // an alley through some built-up blocks (at street level, so you can cut through)
    const alley = (type === 'midrise' || (type === 'downtown' && rnd() < 0.6)) ? (rnd() < 0.5 ? 'x' : 'z') : null;
    if (type === 'parking') buildParking(block);
    else if (type === 'construction') buildConstruction(block);
    else if (alley === 'x') {
      // runs along x at z = cz
      add(curbSlab(chamferRect(x0, z0, x1, cz - 3.5, [CH, CH, 0, 0])));
      add(curbSlab(chamferRect(x0, cz + 3.5, x1, z1, [0, 0, CH, CH])));
      block.gaps.W.push([cz - 4.5, cz + 4.5]); block.gaps.E.push([cz - 4.5, cz + 4.5]);
      buildLots(block, [x0, z0, x1, cz - 3.5], ['S', 'W', 'E'], 'N');
      buildLots(block, [x0, cz + 3.5, x1, z1], ['N', 'W', 'E'], 'S');
      alleyStuff(block, [cx, cz], [1, 0]);
    } else if (alley === 'z') {
      add(curbSlab(chamferRect(x0, z0, cx - 3.5, z1, [CH, 0, 0, CH])));
      add(curbSlab(chamferRect(cx + 3.5, z0, x1, z1, [0, CH, CH, 0])));
      block.gaps.S.push([cx - 4.5, cx + 4.5]); block.gaps.N.push([cx - 4.5, cx + 4.5]);
      buildLots(block, [x0, z0, cx - 3.5, z1], ['S', 'N', 'W'], 'E');
      buildLots(block, [cx + 3.5, z0, x1, z1], ['S', 'N', 'E'], 'W');
      alleyStuff(block, [cx, cz], [0, 1]);
    } else {
      add(curbSlab(chamferRect(x0, z0, x1, z1)));
      if (type === 'park') buildPark(block);
      else if (type === 'gas') buildGas(block);
      else buildLots(block, [x0, z0, x1, z1], ['S', 'N', 'W', 'E'], null);
    }
    if (type !== 'construction') {
      sides.push({ block, C: [cx, z0], n: [0, -1], t: [1, 0], half: (x1 - x0) / 2, gaps: block.gaps.S.map(([a, b]) => [a - cx, b - cx]) });
      sides.push({ block, C: [cx, z1], n: [0, 1], t: [-1, 0], half: (x1 - x0) / 2, gaps: block.gaps.N.map(([a, b]) => [cx - b, cx - a]) });
      sides.push({ block, C: [x0, cz], n: [-1, 0], t: [0, -1], half: (z1 - z0) / 2, gaps: block.gaps.W.map(([a, b]) => [cz - b, cz - a]) });
      sides.push({ block, C: [x1, cz], n: [1, 0], t: [0, 1], half: (z1 - z0) / 2, gaps: block.gaps.E.map(([a, b]) => [a - cz, b - cz]) });
    }
  }

  // lots of buildings inside a sidewalk slab; `streets` are the sides facing a street (a 4 m sidewalk),
  // `alley` the side facing the alley (buildings come right up to it)
  function buildLots(block, [x0, z0, x1, z1], streets, alley) {
    const ins = { S: streets.includes('S') ? SW : 1, N: streets.includes('N') ? SW : 1, W: streets.includes('W') ? SW : 1, E: streets.includes('E') ? SW : 1 };
    if (alley) ins[alley] = 1.2;
    const bx0 = x0 + ins.W, bx1 = x1 - ins.E, bz0 = z0 + ins.S, bz1 = z1 - ins.N;
    const type = block.type;
    if (type === 'houses') {
      // a row of houses along each street side, with front yards and trees
      const per = 4, w = (bx1 - bx0) / per;
      for (let k = 0; k < per; k++) {
        for (const side of ['S', 'N']) {
          if (!streets.includes(side) && side !== alley) continue;
          const hx = 4 + rnd() * 1.2, hz = 4.5 + rnd() * 1;
          const x = bx0 + w * (k + 0.5), zEdge = side === 'S' ? bz0 + 5 : bz1 - 5, z = side === 'S' ? zEdge + hz : zEdge - hz;
          house(x, z, hx, hz, side === 'S' ? 0 : Math.PI);
          if (rnd() < 0.7) props.add('tree', x + hx + 1.6, CURB, side === 'S' ? bz0 + 2.2 : bz1 - 2.2, [1, 0], { scale: 0.8 + rnd() * 0.4 });
        }
      }
      return;
    }
    // split into 2 x 2 (or 2 x 1 along a long side) lots with gaps between buildings
    const nx = bx1 - bx0 > 30 ? 2 : 1, nz = bz1 - bz0 > 30 ? 2 : 1;
    const sx = (bx1 - bx0) / nx, sz = (bz1 - bz0) / nz;
    for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) {
      if (type === 'downtown' && nx * nz === 4 && rnd() < 0.12) { plaza(bx0 + sx * a, bz0 + sz * b, bx0 + sx * (a + 1), bz0 + sz * (b + 1)); continue; }
      const gx = 0.8 + rnd() * 1.5, gz = 0.8 + rnd() * 1.5;
      const lx0 = bx0 + sx * a + (a ? gx : 0), lx1 = bx0 + sx * (a + 1) - (a < nx - 1 ? gx : 0);
      const lz0 = bz0 + sz * b + (b ? gz : 0), lz1 = bz0 + sz * (b + 1) - (b < nz - 1 ? gz : 0);
      const h = type === 'downtown' ? 26 + rnd() * 48 : 10 + rnd() * 13;
      building(lx0, lz0, lx1, lz1, h, type === 'downtown' ? 'tower' : 'brick', pick(PALETTE[type]));
      // a setback upper section on some towers
      if (type === 'downtown' && rnd() < 0.5) {
        const m = 3 + rnd() * 3;
        if (lx1 - lx0 > 2 * m + 6 && lz1 - lz0 > 2 * m + 6) building(lx0 + m, lz0 + m, lx1 - m, lz1 - m, h + 10 + rnd() * 25, 'tower', pick(PALETTE.downtown), h);
      }
    }
  }

  function building(x0, z0, x1, z1, h, style, color, base = 0) {
    add(boxConvex((x0 + x1) / 2, (base + h) / 2, (z0 + z1) / 2, (x1 - x0) / 2, (h - base) / 2, (z1 - z0) / 2), 'building');
    city.buildings.push({ x0, z0, x1, z1, y0: base, y1: h, style, color });
  }
  function house(x, z, hx, hz, yaw) {
    const h = 3.2 + rnd() * 0.6;
    building(x - hx, z - hz, x + hx, z + hz, h + CURB, 'house', pick(PALETTE.houses));
    city.roofs.push({ x, z, hx: hx + 0.4, hz: hz + 0.4, y: h + CURB, h: 2 + rnd() * 0.6, axis: rnd() < 0.5 ? 'x' : 'z', color: pick(['#6b3b2e', '#4a4f57', '#7a5a3a', '#3d4a3a']) });
    // a short path to the door, a mailbox at the street
    const fz = yaw === 0 ? -1 : 1;
    mark([[x - 0.7, z + fz * hz], [x + 0.7, z + fz * hz], [x + 0.7, z + fz * (hz + 4.6)], [x - 0.7, z + fz * (hz + 4.6)]], '#bdb8ad', CURB + 0.004);
    mark([[x - hx - 0.5, z - hz - 0.5], [x + hx + 0.5, z - hz - 0.5], [x + hx + 0.5, z + hz + 0.5], [x - hx - 0.5, z + hz + 0.5]], '#5f8a45', CURB + 0.002);
  }
  function plaza(x0, z0, x1, z1) {
    rect(x0, z0, x1, z1, '#b9b2a6', CURB + 0.003);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    add(prismConvex(cx, cz, 2.6, CURB + 0.7, 10), 'fountain');
    for (const [dx, dz] of [[-6, -6], [6, -6], [-6, 6], [6, 6]]) props.add('tree', cx + dx, CURB, cz + dz, [1, 0], { scale: 0.8 });
    props.add('bench', cx, CURB, cz - 5, [1, 0]); props.add('bench', cx, CURB, cz + 5, [-1, 0]);
  }
  function alleyStuff(block, C, d) {
    // dumpsters and bins down the alley; trash on the ground
    const r = rightOf(d), len = (d[0] ? block.x1 - block.x0 : block.z1 - block.z0) / 2;
    for (let a = -len + 8; a < len - 6; a += 9 + rnd() * 8) {
      const side = rnd() < 0.5 ? -1 : 1, p = at(C, d, a, side * 2.6);
      props.add(rnd() < 0.55 ? 'dumpster' : 'trashcan', p[0], 0, p[1], d);
    }
    strip(C, d, -len, len, -3.5, 3.5, '#34363a', 0.006);
  }

  function buildPark(block) {
    const { x0, z0, x1, z1 } = block, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    // grass inside the sidewalk ring, crossing paths, a fountain
    rect(x0 + SW, z0 + SW, x1 - SW, z1 - SW, '#4f8a3c', CURB + 0.002);
    rect(cx - 1.6, z0 + SW, cx + 1.6, z1 - SW, '#c9bfa8', CURB + 0.004);
    rect(x0 + SW, cz - 1.6, x1 - SW, cz + 1.6, '#c9bfa8', CURB + 0.004);
    add(prismConvex(cx, cz, 6, CURB + 0.55, 16), 'fountain');
    add(prismConvex(cx, cz, 0.8, CURB + 2.6, 8), 'pillar');
    for (let k = 0; k < 26; k++) {
      const x = x0 + SW + 2 + rnd() * (x1 - x0 - 2 * SW - 4), z = z0 + SW + 2 + rnd() * (z1 - z0 - 2 * SW - 4);
      if (Math.abs(x - cx) < 4 || Math.abs(z - cz) < 4 || Math.hypot(x - cx, z - cz) < 9) continue;
      props.add('tree', x, CURB, z, [1, 0], { scale: 0.8 + rnd() * 0.6 });
    }
    for (const s of [-1, 1]) {
      for (const a of [12, 20]) {
        props.add('bench', cx + 2.6, CURB, cz + s * a, [0, -1]);
        props.add('bench', cx + s * a, CURB, cz - 2.6, [1, 0]);
      }
      props.add('streetlight', cx - 2.4, CURB, cz + s * 16, [1, 0]);
      props.add('streetlight', cx + s * 16, CURB, cz + 2.4, [0, 1]);
      props.add('trashcan', cx + 2.4, CURB, cz + s * 8, [1, 0]);
    }
  }

  function buildParking(block) {
    const { x0, z0, x1, z1 } = block, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    // a raised lot (hop the curb to get in) with two painted driveways
    add(curbSlab(chamferRect(x0, z0, x1, z1)));
    block.gaps.S.push([cx - 5, cx + 5]); block.gaps.W.push([cz - 5, cz + 5]);
    rect(x0 + SW, z0 + SW, x1 - SW, z1 - SW, '#36383c', CURB + 0.003);
    rect(cx - 4, z0, cx + 4, z0 + SW, '#36383c', CURB + 0.003);
    rect(x0, cz - 4, x0 + SW, cz + 4, '#36383c', CURB + 0.003);
    // stalls: rows facing each other across two aisles
    for (const rowZ of [z0 + SW + 8, cz + 2.5, z1 - SW - 3]) {
      for (let x = x0 + SW + 4; x < x1 - SW - 2; x += 3) rect(x, rowZ - 5, x + 0.12, rowZ, WHT, CURB + 0.008);
      for (let x = x0 + SW + 5.5; x < x1 - SW - 3; x += 3) city.parkedSpots.push({ x, z: rowZ - 2.6, yaw: 0 });
    }
    // a booth and some cones
    building(x0 + SW + 1, z0 + SW + 0.5, x0 + SW + 3.5, z0 + SW + 2.8, 2.6, 'house', '#d8d2c4');
    for (let k = 0; k < 5; k++) props.add('cone', cx - 6 + k * 3, CURB, z0 + SW + 2, [1, 0]);
  }

  function buildConstruction(block) {
    const { x0, z0, x1, z1 } = block, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    rect(x0, z0, x1, z1, '#8a7356', 0.006);
    // a fence of barriers with gaps, open toward the -x street
    // (the corners stay clear: the signal poles stand there)
    for (let a = x0 + 9; a < x1 - 8; a += 2.05) { if (Math.abs(a - cx) > 6) props.add('barrier', a, 0, z0 + 1, [1, 0]); props.add('barrier', a, 0, z1 - 1, [1, 0]); }
    for (let a = z0 + 9; a < z1 - 8; a += 2.05) { if (Math.abs(a - cz) > 6) props.add('barrier', x0 + 1, 0, a, [0, 1]); props.add('barrier', x1 - 1, 0, a, [0, 1]); }
    // half-built deck on pillars, reached by a long ramp: drive up and fly off
    const dx0 = cx - 4, dx1 = cx + 18, dz0 = cz - 4, dz1 = cz + 14, H = 4.2;
    add(boxConvex((dx0 + dx1) / 2, H - 0.2, (dz0 + dz1) / 2, (dx1 - dx0) / 2, 0.2, (dz1 - dz0) / 2, 0, false), 'concrete');
    for (const px of [dx0 + 1, (dx0 + dx1) / 2, dx1 - 1]) for (const pz of [dz0 + 1, dz1 - 1]) add(prismConvex(px, pz, 0.45, H - 0.4, 6), 'concrete');
    add(wedgeConvex(dx0 + 3, dz0 - 24, 8, 24, H), 'ramp');
    city.lifts = [{ x0: dx0, x1: dx1, z0: dz0, z1: dz1, y: H }];
    // dirt mounds and a gravel jump
    add(wedgeConvex(cx - 18, cz - 10, 9, 8, 1.8), 'dirt');
    add(wedgeConvex(cx - 18, cz + 6, 9, 8, 1.8, Math.PI), 'dirt');
    // pipes and stuff to smash
    for (let k = 0; k < 6; k++) props.add('cone', cx - 20 + rnd() * 10, 0, cz - 24 + rnd() * 6, [1, 0]);
    for (let k = 0; k < 3; k++) props.add('dumpster', x1 - 6, 0, z0 + 8 + k * 4, [0, 1]);
    for (let k = 0; k < 4; k++) props.add('barrier', cx - 22 + k * 1.9, 0, cz + 22, [1, 0]);
  }

  function buildGas(block) {
    const { x0, z0, x1, z1 } = block, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    rect(x0 + SW, z0 + SW, x1 - SW, z1 - SW, '#4a4c50', CURB + 0.003);
    // canopy on four columns over two pump islands
    const H = 5.4, gx = cx - 4, gz = cz - 6;
    add(boxConvex(gx, H + 0.35, gz, 10, 0.35, 7, 0, false), 'canopy');
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(prismConvex(gx + sx * 7, gz + sz * 4, 0.35, H, 8), 'pillar');
    for (const sz of [-1, 1]) for (const sx of [-4, 0, 4]) props.add('pump', gx + sx, CURB, gz + sz * 2.2, [1, 0]);
    // the shop
    building(x0 + SW + 2, z1 - SW - 12, x1 - SW - 4, z1 - SW - 1, 4.6 + CURB, 'shop', '#e8e1d0');
    rect(cx - 20, z1 - SW - 12.6, cx + 22, z1 - SW - 12.3, '#c2402e', 4.4);
    for (let k = 0; k < 3; k++) props.add('trashcan', x0 + SW + 4 + k * 8, CURB, z1 - SW - 13.5, [1, 0]);
    props.add('newsbox', x1 - SW - 6, CURB, z1 - SW - 13.5, [1, 0]);
  }

  // ---------- the edge: outer sidewalk and a row of tall buildings ----------
  const GAP = HW + SW; // the middle street runs on north through the edge, out to the highway
  for (const s of [-1, 1]) {
    if (s > 0) {
      add(curbSlab(chamferRect(-EDGE, L + HW, -HW, EDGE, [0, 0, 0, 0])));
      add(curbSlab(chamferRect(HW, L + HW, EDGE, EDGE, [0, 0, 0, 0])));
    } else add(curbSlab(chamferRect(-EDGE, -EDGE, EDGE, -L - HW, [0, 0, 0, 0])));
    add(curbSlab(chamferRect(s > 0 ? L + HW : -EDGE, -L - HW, s > 0 ? EDGE : -L - HW, L + HW, [0, 0, 0, 0])));
    for (let a = -EDGE; a < EDGE - 1; ) {
      const w = 14 + rnd() * 16, b = Math.min(EDGE, a + w), h = 14 + rnd() * 30, st = rnd() < 0.5 ? 'brick' : 'tower';
      const col = pick(st === 'brick' ? PALETTE.midrise : PALETTE.downtown);
      if (s > 0 && a < GAP && b > -GAP) { // split around the opening
        if (-GAP - a > 3) building(a, EDGE, -GAP, EDGE + 14, h, st, col);
        if (b - GAP > 3) building(GAP, EDGE, b, EDGE + 14, h, st, col);
      } else building(a, s > 0 ? EDGE : -EDGE - 14, b, s > 0 ? EDGE + 14 : -EDGE, h, st, col);
      building(s > 0 ? EDGE : -EDGE - 14, a, s > 0 ? EDGE + 14 : -EDGE, b, h * (0.8 + rnd() * 0.4), st, pick(st === 'brick' ? PALETTE.midrise : PALETTE.downtown));
      a = b + 0.6;
    }
  }
  // the outer sidewalk's street furniture: lamps facing the ring road
  for (const [n, t] of [[[0, 1], [1, 0]], [[0, -1], [-1, 0]], [[1, 0], [0, -1]], [[-1, 0], [0, 1]]]) {
    const C = [n[0] * (L + HW), n[1] * (L + HW)];
    sides.push({ block: { type: 'outer' }, C, n: [-n[0], -n[1]], t, half: L - 10, gaps: n[1] > 0 ? [[-GAP - 1, GAP + 1]] : [], outer: true });
  }

  buildHighway();
  // ---------- past the north edge: an elevated highway with an on-ramp ----------
  // (its own random numbers, so the city itself comes out exactly as before)
  function buildHighway() {
    const r2 = mulberry(seed + 101), pick2 = (a) => a[Math.floor(r2() * a.length)];
    const H = 8, ZC = 230, HWD = 8;            // deck height, centre line, half width (4 lanes)
    const X1 = 260, RAMP = 90;                 // deck runs -X1..X1, ramps down at both ends
    const Z0 = ZC - HWD, Z1 = ZC + HWD;
    const deck = (x0, x1, z0, z1) => add(boxConvex((x0 + x1) / 2, H - 0.3, (z0 + z1) / 2, (x1 - x0) / 2, 0.3, (z1 - z0) / 2, 0, false), 'concrete');
    const rail = (x0, x1, z0, z1) => add(boxConvex((x0 + x1) / 2, H + 0.5, (z0 + z1) / 2, (x1 - x0) / 2, 0.5, (z1 - z0) / 2, 0, false), 'concrete');
    const top = (x0, z0, x1, z1, color, y = 0.006) => rect(x0, z0, x1, z1, color, H + y);
    // where two pieces meet (deck and ramp), the hidden joining faces must never push: a wheel rolling over
    // the joint would catch on them (same as the seams between race track pieces)
    const seam = (cv, sx) => { for (const p of cv.planes) if (Math.abs(p.x) > 0.9 && (!sx || Math.sign(p.x) === sx)) p.seam = true; return cv; };
    // the deck, on a row of pillars down its middle
    seam(deck(-X1, X1, Z0, Z1));
    for (let x = -X1 + 16; x < X1 - 8; x += 32) add(prismConvex(x, ZC, 1.1, H - 0.6, 10), 'concrete');
    top(-X1, Z0 + 0.4, X1, Z1 - 0.4, '#3b3e44');
    for (const z of [ZC - 0.27, ZC + 0.09]) top(-X1, z, X1, z + 0.18, YEL, 0.012);
    for (const z of [Z0 + 0.8, Z1 - 0.95]) top(-X1, z, X1, z + 0.15, WHT, 0.012);
    for (let x = -X1 + 4; x < X1 - 4; x += 12) for (const z of [ZC - 4.07, ZC + 3.93]) top(x, z, x + 4, z + 0.14, WHT, 0.012);
    // ramps down to the ground at both ends
    seam(add(wedgeConvex(X1 + RAMP, ZC, 2 * HWD, RAMP, H, -Math.PI / 2), 'concrete'));
    seam(add(wedgeConvex(-X1 - RAMP, ZC, 2 * HWD, RAMP, H, Math.PI / 2), 'concrete'));
    // the on-ramp: right where the middle street comes out, turn right and climb east beside the deck,
    // then a merge lane joins it
    const OZ0 = Z0 - 8, OX0 = 14, OL = 80, MX1 = OX0 + OL + 44;
    seam(add(wedgeConvex(OX0, (OZ0 + Z0) / 2, 8, OL, H, Math.PI / 2), 'concrete'));
    seam(deck(OX0 + OL, MX1, OZ0, Z0), -1); // (its far end is a real end, behind a railing)
    for (const x of [OX0 + OL + 10, MX1 - 10]) add(prismConvex(x, (OZ0 + Z0) / 2, 0.9, H - 0.6, 10), 'concrete');
    top(OX0 + OL, OZ0 + 0.4, MX1, Z0 + 0.4, '#3b3e44');
    for (let x = OX0 + OL + 2; x < MX1 - 4; x += 6) top(x, Z0 - 0.1, x + 3, Z0 + 0.05, WHT, 0.012);
    // railings: the deck's edges (open where the merge lane joins), the merge lane's outside and end
    rail(-X1, X1, Z1 - 0.4, Z1);
    rail(-X1, OX0 + OL, Z0, Z0 + 0.4); rail(MX1, X1, Z0, Z0 + 0.4);
    // the merge lane tapers: its outside railing angles in over the last 30 m and steers you onto the deck
    const TX = MX1 - 30;
    rail(OX0 + OL, TX, OZ0, OZ0 + 0.4);
    {
      const ax = MX1 - TX, az = Z0 - OZ0 - 0.4, len = Math.hypot(ax, az), yaw = -Math.atan2(az, ax);
      add(boxConvex((TX + MX1) / 2, H + 0.5, OZ0 + 0.2 + az / 2, len / 2, 0.5, 0.2, yaw, false), 'concrete');
    }
    city.lifts.push({ x0: -X1, x1: X1, z0: Z0, z1: Z1, y: H }, { x0: OX0 + OL, x1: MX1, z0: OZ0, z1: Z0, y: H });

    // the street out through the gap, and a street under the highway
    for (const x of [-0.27, 0.09]) rect(x, L + HW + 6, x + 0.18, OZ0 - 6, YEL);
    for (const z of [Z0 - 6, Z1 + 6]) rect(-X1 - RAMP, z, X1 + RAMP, z + 0.15, WHT);
    for (let x = -X1 - RAMP + 4; x < X1 + RAMP - 4; x += 12) for (const z of [ZC - 3.5, ZC + 3.4]) rect(x, z, x + 4, z + 0.12, WHT);
    // lamps along the deck
    for (let x = -X1 + 30; x < X1 - 20; x += 40) {
      props.add('streetlight', x, H, Z1 - 0.9, [0, 1]);
      // (south side: not where the merge lane joins, nor past the deck's end)
      const xs = x + 20;
      if (xs < X1 - 20 && (xs < OX0 + OL - 2 || xs > MX1 + 2)) props.add('streetlight', xs, H, Z0 + 0.9, [0, -1]);
    }

    // a row of buildings beyond, with a sidewalk in front
    const BZ = Z1 + 26;
    add(curbSlab(chamferRect(-X1, BZ - SW, X1, BZ, [0, 0, 0, 0])));
    for (let a = -X1; a < X1 - 1; ) {
      const w = 16 + r2() * 18, b = Math.min(X1, a + w), h = 12 + r2() * 34, st = r2() < 0.5 ? 'brick' : 'tower';
      building(a, BZ, b, BZ + 16, h, st, pick2(st === 'brick' ? PALETTE.midrise : PALETTE.downtown));
      a = b + 0.6 + r2() * 3;
    }
    city.bounds = X1 + RAMP + 10; // the ground reaches out to the highway's ends
  }

  // ---------- street furniture along every sidewalk ----------
  for (const side of sides) furnish(side);
  function furnish(side) {
    const { C, n, t, half, gaps, block } = side;
    const free = (u, m = 1) => !gaps.some(([a, b]) => u > a - m && u < b + m);
    // curb line point u along the side, `inset` back from the curb
    const P = (u, inset) => [C[0] + t[0] * u - n[0] * inset, C[1] + t[1] * u - n[1] * inset];
    const y = CURB;
    const faceRoad = [-n[1], n[0]]; // ax whose local -z faces the road (benches, boxes)
    const used = [];
    const put = (type, u, inset, ax, o) => { if (!free(u, 1.2) || used.some((v) => Math.abs(v - u) < 1.6)) return; used.push(u); const p = P(u, inset); props.add(type, p[0], y, p[1], ax, o); };
    const lampStep = side.outer ? 25 : 18;
    for (let u = -half + (side.outer ? 6 : half % lampStep || lampStep); u <= half - 8; u += lampStep) if (Math.abs(u) <= half - 8) put('streetlight', u, 0.9, n);
    const type = block.type;
    put('hydrant', (rnd() * 2 - 1) * (half - 12), 0.8, t);
    if (side.outer) return;
    if (type === 'downtown' || type === 'midrise' || type === 'gas') {
      if (rnd() < 0.7) put('newsbox', 8 + rnd() * 6, 1.3, faceRoad);
      if (rnd() < 0.5) put('newsbox', -8 - rnd() * 6, 1.3, faceRoad);
      put('trashcan', half - 10, 1.0, t); put('trashcan', -half + 10, 1.0, t);
      if (rnd() < 0.6) for (let u = 3; u < 14; u += 2.6) put('meter', u, 0.45, faceRoad);
      if (rnd() < 0.5) put('bench', -4 - rnd() * 5, 2.3, faceRoad);
      if (type === 'downtown' && rnd() < 0.7) for (const u of [-12, 12]) put('tree', u + 4, 2.0, t, { scale: 0.75 });
    } else if (type === 'houses') {
      for (let u = -half + 10; u < half - 8; u += 11) put('tree', u + 5, 1.9, t, { scale: 0.8 + rnd() * 0.35 });
      if (rnd() < 0.6) put('trashcan', (rnd() * 2 - 1) * 20, 0.8, t);
    } else if (type === 'park') {
      for (let u = -half + 8; u < half - 6; u += 9) put('tree', u + 4, 2.0, t, { scale: 0.9 });
      put('bench', -5, 2.4, faceRoad); put('bench', 5, 2.4, faceRoad);
    } else if (type === 'parking') {
      put('sign', -half + 12, 0.6, [-n[1], n[0]], { kind: 'street' });
    }
  }

  // ---------- signals and stop signs ----------
  const site = city.site = [];
  for (let bi = 0; bi < 2 * N; bi++) for (let bj = 0; bj < 2 * N; bj++) if (BLOCKS[`${bi},${bj}`] === 'construction') site.push(blockRect(bi, bj));
  const groundY = (p) => (site.some(([x0, z0, x1, z1]) => p[0] > x0 && p[0] < x1 && p[1] > z0 && p[1] < z1) ? 0 : CURB);
  for (const I of city.inters.values()) {
    const C = [I.x, I.z];
    for (const out of city.neighbors(I)) {
      const d = [-out[0], -out[1]]; // traffic arriving from that neighbor travels along d
      const ax = [d[1], -d[0]];     // a prop's local -z faces -d: toward the arriving traffic
      if (I.kind === 'signal') {
        // mast arm on the far right corner, head over this approach's lanes
        const p = at(C, d, HW + 1.2, HW + 5.6);
        const sp = props.add('trafficlight', p[0], groundY(p), p[1], ax, { arm: 8.4, signal: { inter: I, axis: d[0] ? 0 : 1 } });
        I.signals.push(sp);
        // and a street sign on the near right corner (clear of the other approach's pole)
        const q = at(C, d, -HW - 2.2, HW + 6.2);
        props.add('sign', q[0], groundY(q), q[1], ax, { kind: 'street' });
      } else if (I.kind === 'tee' && (d[0] ? 0 : 1) !== I.ringAxis) {
        const q = at(C, d, -STOP - 0.6, HW + 1.0);
        props.add('sign', q[0], groundY(q), q[1], ax, { kind: 'stop' });
      }
    }
  }

  // ---------- traffic signals ----------
  // cycle (s): axis 0 (along x) green 0-10, yellow 10-13, red after; axis 1 green 14.5-24.5, yellow -27.5
  city.signal = (I, axis) => {
    if (I.out) return Math.floor(city.time * 1.6) % 2 ? 'y' : 'off';
    const t = (city.time + I.offset) % 29, u = axis === 0 ? t : (t + 14.5) % 29;
    return u < 10 ? 'g' : u < 13 ? 'y' : 'r';
  };

  city.update = (dt, humans = []) => {
    city.time += dt;
    props.update(dt);
    // traffic: which cars are real and which are ghosts, wrecks, towing (traffic.js)
    if (city.traffic) city.traffic.update(dt, humans);
    // a knocked-down signal takes the intersection out: lights flash yellow, everyone treats it as a stop
    for (const I of city.inters.values()) if (!I.out && I.signals.some((p) => p.smashed)) I.out = true;
    city.stats.smashed = props.smashed;
    // running a red: entering the box of a signal intersection while your direction shows red
    for (const h of humans) {
      const v = Math.hypot(h.vel.x, h.vel.z);
      const I = city.inter(Math.round(h.pos.x / S), Math.round(h.pos.z / S));
      const inside = I && Math.abs(h.pos.x - I.x) < HW && Math.abs(h.pos.z - I.z) < HW;
      const st = h._cityBox;
      if (inside && st !== I && I.kind === 'signal' && v > 4) {
        const axis = Math.abs(h.vel.x) > Math.abs(h.vel.z) ? 0 : 1;
        if (city.signal(I, axis) === 'r') { city.stats.redLights++; city.events.push({ type: 'redlight', car: h }); }
      }
      h._cityBox = inside ? I : null;
    }
  };
  city.events = [];

  // where traffic can be: a lane spot (x, z, yaw) from segment A->B at distance s
  city.laneSpot = (A, d, s, lane) => { const p = at([A.x, A.z], d, s, LANES[lane]); return { x: p[0], z: p[1], yaw: Math.atan2(d[0], d[1]) }; };

  return city;
}

// ---------------- traffic ----------------
const TURN_V = { right: 4.6, left: 6.5 };
const A_BRAKE = 3.6;      // comfortable braking (m/s^2)
const A_STOP = 5.5;       // the most it will use for a light

// who's driving: each traffic car gets one of these (w = how common)
//  vmax: share of the speed limit; gap: following time gap (s); acc: how hard it pulls away (m/s^2);
//  react: seconds to get going when the way clears; yellow: what it does at a yellow light;
//  halt: seconds stopped at a stop sign (roll: doesn't quite stop); turn: corner speed; leftGap: how far
//  away an oncoming car has to be before it turns left across it; patience: seconds stuck behind
//  something before it goes round; honk: how likely it leans on the horn
export const PERSONALITIES = {
  calm:       { w: 0.32, vmax: [0.88, 1.0], gap: 1.6, acc: 1.9, react: [0.6, 1.1], yellow: 'stop', halt: 1.8, roll: false, turn: 1.0, leftGap: 44, patience: 8, honk: 0.05 },
  normal:     { w: 0.40, vmax: [0.98, 1.1], gap: 1.2, acc: 2.5, react: [0.4, 0.8], yellow: 'judge', halt: 1.4, roll: false, turn: 1.0, leftGap: 40, patience: 6, honk: 0.3 },
  aggressive: { w: 0.08, vmax: [1.05, 1.15], gap: 1.0, acc: 2.9, react: [0.25, 0.5], yellow: 'judge', halt: 1.0, roll: false, turn: 1.05, leftGap: 36, patience: 4, honk: 0.7 },
  timid:      { w: 0.12, vmax: [0.72, 0.85], gap: 2.3, acc: 1.4, react: [0.8, 1.4], yellow: 'stop', halt: 2.6, roll: false, turn: 0.85, leftGap: 55, patience: 12, honk: 0 },
  distracted: { w: 0.08, vmax: [0.95, 1.1], gap: 1.0, acc: 2.2, react: [1.6, 3.2], yellow: 'judge', halt: 1.2, roll: false, turn: 1.0, leftGap: 38, patience: 7, honk: 0.1 },
};
export function pickPersonality(rnd = Math.random) {
  let r = rnd();
  for (const [k, p] of Object.entries(PERSONALITIES)) { if ((r -= p.w) <= 0) return k; }
  return 'normal';
}

// half the length of a car or a ghost (buses and trucks are long)
const halfOf = (o) => o.half ?? (o.model && o.model.halfLen) ?? 2.4;

function turnOf(d1, d2) {
  if (same(d1, d2)) return 'straight';
  const r = rightOf(d1);
  if (same(d2, r)) return 'right';
  if (same(d2, [-r[0], -r[1]])) return 'left';
  return 'uturn';
}

// A traffic driver. It drives a real car (`live`) near the players; further away it's a "ghost": no
// physics, it just moves along its lane path with the same rules (lights, signs, the car ahead) and
// is drawn as a cheap copy. `g` is the ghost's state, shaped like a car's (pos, vel, f, r, speed).
export class TrafficDriver {
  constructor(car, city, o = {}) {
    this.car = car;
    this.live = !!car;
    this.city = city;
    this.rnd = o.rnd || Math.random;
    this.kind = o.kind || pickPersonality(this.rnd);
    const p = (this.p = PERSONALITIES[this.kind]);
    const lerp = (a) => a[0] + this.rnd() * (a[1] - a[0]);
    this.vmax = o.vmax ?? CITY.vmax * lerp(p.vmax);
    this.react = lerp(p.react);
    this.model = o.model || (car && car.model) || null;
    this.color = o.color || (car && car.color) || '#888';
    this.pref = this.rnd() < 0.5 ? 0 : 1;   // lane it keeps going straight
    this.others = o.others || (() => []);
    this.pts = []; this.idx = 0;
    this.reverseT = 0; this.stuck = 0; this.flipT = 0; this.wreckT = 0;
    this.wrecked = false; this.halted = null; this.commit = null;
    this.launchT = 0; this.prevTarget = 0; this.shockT = 0; this.honkT = 0; this.humanBlockT = 0;
    this.g = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, f: { x: 0, y: 0, z: 1 }, r: { x: -1, y: 0, z: 0 }, u: { x: 0, y: 1, z: 0 }, speed: 0, speedAbs: 0, yaw: 0, ghost: true };
    this.gs = 0; this.ga = 0; this.off = { x: 0, z: 0 };
    this.half = this.model && this.model.halfLen ? this.model.halfLen : 2.4;
    this.g.half = this.half;
    if (o.from) {
      this.plan(o.from, o.dir, o.s ?? 20, o.lane);
      if (!car) { this.g.speed = o.speed ?? 0; this.ghostPose(0); }
    }
  }

  // what the others see: the car, or the ghost
  get me() { return this.live ? this.car : this.g; }

  // a fresh car takes over this driver (towing)
  reset(car, sp) {
    this.car = car; this.live = !!car;
    this.wrecked = false; this.towT = 0; this.wreckT = 0; this.flipT = 0; this.stuck = 0; this.reverseT = 0; this.blockedT = 0; this.lostT = 0;
    this.launchT = 0; this.shockT = 0;
    this.plan(sp.A, sp.d, sp.s, sp.lane);
    if (!car) { this.gs = 6; this.g.speed = 4; this.off.x = this.off.z = 0; this.ghostPose(0); }
  }

  // start on the street from intersection `A` heading `d`, s m along it
  plan(A, d, s, lane) {
    const city = this.city;
    this.route = [A, city.inter(A.i + d[0], A.j + d[1])];
    this.pts = []; this.idx = 0; this.halted = null; this.commit = null; this.gs = 0;
    this.chooseNext(); this.chooseNext();
    const turn = this.turnAt(1);
    this.lane = lane ?? this.laneFor(turn);
    this.addStraight(A, d, Math.max(4, s - 6), this.lane);
  }

  laneFor(turn) { return turn === 'right' ? 1 : turn === 'left' ? 0 : this.pref; }
  dirOf(A, B) { return [Math.sign(B.i - A.i), Math.sign(B.j - A.j)]; }
  turnAt(k) { const R = this.route; return turnOf(this.dirOf(R[k - 1], R[k]), this.dirOf(R[k], R[k + 1])); }

  chooseNext() {
    const R = this.route, B = R[R.length - 1], A = R[R.length - 2];
    const d1 = this.dirOf(A, B);
    const opts = this.city.neighbors(B).filter((d) => !(B.i + d[0] === A.i && B.j + d[1] === A.j));
    let total = 0;
    const w = opts.map((d) => { const t = turnOf(d1, d); const x = t === 'straight' ? 2 : 1; total += x; return x; });
    let r = this.rnd() * total, k = 0;
    while (k < w.length - 1 && r > w[k]) { r -= w[k]; k++; }
    const d = opts[k];
    R.push(this.city.inter(B.i + d[0], B.j + d[1]));
  }

  push(x, z, v, stop = null) {
    const P = this.pts, last = P[P.length - 1];
    const s = last ? last.s + Math.hypot(x - last.x, z - last.z) : 0;
    P.push({ x, z, v, s, stop });
  }

  // the straight run from s0 to the stop line, then the turn through the intersection
  addStraight(A, d, s0, lane, from = lane) {
    const off = CITY.LANES[lane], offA = CITY.LANES[from], C = [A.x, A.z];
    const s1 = S - STOP;
    // changing lanes: drift across over ~25 m, starting a little after the corner
    const lc0 = s0 + 6, lc1 = Math.min(s1 - 8, s0 + 31);
    const offAt = (s) => { if (from === lane || s >= lc1) return off; if (s <= lc0) return offA; const t = (s - lc0) / (lc1 - lc0); return offA + (off - offA) * t * t * (3 - 2 * t); };
    for (let s = s0; s < s1; s += 3) { const p = at(C, d, s, offAt(s)); this.push(p[0], p[1], this.vmax); }
    const p = at(C, d, s1, off);
    const R = this.route, B = R[1];
    this.push(p[0], p[1], this.vmax, { inter: B, d, turn: this.turnAt(1) });
    // the turn
    const turn = this.turnAt(1), d2 = this.dirOf(B, R[2]);
    const nextTurn = this.turnAt(2), lane2 = this.laneFor(nextTurn);
    // a turn ends in the nearest lane (right into the outside one, left into the inside one), straight stays in lane
    const laneT = turn === 'right' ? 1 : turn === 'left' ? 0 : lane;
    const off2 = CITY.LANES[laneT];
    const Bc = [B.x, B.z];
    const eOut = turn === 'left' ? HW + 1.5 : STOP;
    const P0 = at(Bc, d, -STOP, off), P2 = at(Bc, d2, eOut, off2);
    let K;
    if (turn === 'straight') K = [(P0[0] + P2[0]) / 2, (P0[1] + P2[1]) / 2];
    else { const t = (P2[0] - P0[0]) * d[0] + (P2[1] - P0[1]) * d[1]; K = [P0[0] + d[0] * t, P0[1] + d[1] * t]; }
    const v = turn === 'straight' ? this.vmax : (TURN_V[turn] || 5) * this.p.turn;
    const nSeg = turn === 'straight' ? 8 : 10;
    for (let k = 1; k <= nSeg; k++) {
      const t = k / nSeg, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t;
      this.push(a * P0[0] + b * K[0] + c * P2[0], a * P0[1] + b * K[1] + c * P2[1], v);
    }
    // move on: the next street starts where the turn ended
    R.shift();
    this.chooseNext();
    this.nextStart = { A: B, d: d2, s: eOut + 3, lane: lane2, from: laneT };
    this.lane = lane2;
  }

  // keep ~70 m of route ahead
  extend() {
    const P = this.pts;
    while (P.length && P[P.length - 1].s - P[this.idx].s < 70) {
      const n = this.nextStart;
      this.addStraight(n.A, n.d, n.s, n.lane, n.from);
    }
    if (this.idx > 60) { P.splice(0, this.idx - 2); this.idx = 2; }
  }

  // knocked off the route (or going round something): pick up the nearest lane going roughly our way
  replan(otherLane = false) {
    const c = this.me, city = this.city;
    let best = null, bc = Infinity;
    for (const A of city.inters.values()) for (const d of city.neighbors(A)) {
      const s = (c.pos.x - A.x) * d[0] + (c.pos.z - A.z) * d[1];
      if (s < 4 || s > S - 16) continue;
      for (let lane = 0; lane < 2; lane++) {
        const p = at([A.x, A.z], d, s, CITY.LANES[lane]);
        const dist = Math.hypot(c.pos.x - p[0], c.pos.z - p[1]);
        const head = c.f.x * d[0] + c.f.z * d[1];
        const cost = dist + (1 - head) * 12;
        if (cost < bc) { bc = cost; best = { A, d, s, lane }; }
      }
    }
    if (!best) return;
    const ox = c.pos.x, oz = c.pos.z;
    this.plan(best.A, best.d, best.s + 6, otherLane ? 1 - best.lane : best.lane);
    if (!this.live) {
      // a ghost slides across to its new lane rather than jumping
      this.ghostPose(0);
      this.off.x += ox - this.g.pos.x; this.off.z += oz - this.g.pos.z;
      this.ghostPose(0);
    }
  }

  // anyone in the intersection box, or coming at it fast (except from behind us)
  boxBusy(I, d, onlyOncoming, careful = false) {
    const me = this.me;
    for (const o of this.others()) {
      if (o === me) continue;
      const rx = o.pos.x - I.x, rz = o.pos.z - I.z;
      if (Math.abs(rx) > 60 || Math.abs(rz) > 60) continue;
      const dist = Math.hypot(rx, rz);
      if (Math.abs(rx) < HW + 1 && Math.abs(rz) < HW + 1) { if (o.speedAbs > 0.5 || dist < HW) return true; continue; }
      if (dist > (onlyOncoming ? this.p.leftGap : careful ? 70 : 38)) continue;
      const vin = -(o.vel.x * rx + o.vel.z * rz) / dist;
      if (vin < (careful ? 1.5 : 2.5)) continue;
      const along = rx * d[0] + rz * d[1];
      if (onlyOncoming) { if (along > 0 && Math.abs(rx * d[1] - rz * d[0]) < HW + 1) return true; continue; }
      if (along < -HW) continue; // behind us, same approach
      if (dist / vin < (careful ? 6.5 : 4.5)) return true;
    }
    return false;
  }

  // how fast it wants to go now: the route's limits and curves, lights and signs, the car ahead
  speedTarget(c, sNow, v) {
    const P = this.pts;
    let target = this.vmax, stopNear = false, blocked = false, ahead = null;
    for (let j = this.idx; j < P.length; j++) {
      const dist = P[j].s - sNow;
      if (dist > 60) break;
      const allowed = Math.sqrt(P[j].v * P[j].v + 2 * A_BRAKE * Math.max(0, dist));
      if (allowed < target) target = allowed;
      const st = P[j].stop;
      if (st && dist > -1) {
        if (dist < 45) stopNear = true;
        const stopAt = dist - this.half - 0.2; // the front bumper at the line
        if (this.mustStop(st, stopAt, v)) target = Math.min(target, Math.sqrt(2 * A_STOP * Math.max(0, stopAt - 0.5)) * (stopAt < 0.5 ? 0 : 1));
        break;
      }
    }
    // the car ahead: settle at a gap that grows with speed (each driver has their own idea of how big)
    for (const o of this.others()) {
      if (o === c) continue;
      const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z;
      if (Math.abs(rx) > 40 || Math.abs(rz) > 40) continue;
      const fa = rx * c.f.x + rz * c.f.z;
      const gap0 = this.half + halfOf(o) + 1.4; // centre to centre, stopped (bumper to bumper ~1.4 m)
      if (fa <= 0 || fa > gap0 + 2.8 + v * 1.8) continue;
      const lat = rx * c.r.x + rz * c.r.z;
      if (Math.abs(lat) > 2.1) continue;
      const ov = Math.max(0, o.vel.x * c.f.x + o.vel.z * c.f.z);
      const want = gap0 + this.p.gap * ov;
      const fv = Math.max(0, Math.min(ov + (fa - want) * 0.6, Math.sqrt(ov * ov + 2 * A_STOP * Math.max(0, fa - gap0))));
      if (fv < target) { target = fv; blocked = fa < gap0 + 2.8 + this.p.gap * 2; ahead = o; }
    }
    // anyone else on a collision course (crossing, cutting in, coming out of a turn): ease off for them.
    // Ties go to whoever comes from the right; for anyone on our left we only brake when it's imminent.
    const vi = Math.max(v, 4), mvx = c.f.x * vi, mvz = c.f.z * vi;
    for (const o of this.others()) {
      if (o === c) continue;
      const rx = o.pos.x - c.pos.x, rz = o.pos.z - c.pos.z;
      if (Math.abs(rx) > 30 || Math.abs(rz) > 30) continue;
      const fa = rx * c.f.x + rz * c.f.z, lat = rx * c.r.x + rz * c.r.z;
      if (fa < 1) continue;                                  // beside or behind: theirs to avoid
      if (Math.abs(lat) <= 2.1) continue;                    // the car in front: handled above
      const wx = o.vel.x - mvx, wz = o.vel.z - mvz, w2 = wx * wx + wz * wz;
      if (w2 < 0.5) continue;
      const tc = Math.max(0, Math.min(3, -(rx * wx + rz * wz) / w2));
      const dx = rx + wx * tc, dz = rz + wz * tc;
      if (dx * dx + dz * dz > 2.6 * 2.6) continue;
      if (lat < 0 && tc > 1.2) continue;                     // on our left and not imminent: they yield
      const cap = Math.max(0, (tc - 0.9) * 3.5);
      if (cap < target) { target = cap; ahead = o; }
    }
    return { target, stopNear, blocked, ahead };
  }

  // after a stop, it takes a moment to react when the way clears (a queue pulls away one car at a time)
  launch(target, v, dt) {
    if (v < 0.4 && this.prevTarget < 0.6 && target > 1.2) this.launchT = this.react;
    this.prevTarget = target;
    if (this.launchT > 0) { this.launchT -= dt; return 0; }
    return target;
  }

  // honk at whoever's in the way (only matters near players: it's a sound)
  honk(dt, ahead, v) {
    this.honkT -= dt;
    const human = ahead && !ahead.ghost && ahead.isAI !== true && ahead.name !== 'traffic' && ahead.name !== 'parked';
    this.humanBlockT = human && v < 1 ? this.humanBlockT + dt : 0;
    if (this.honkT <= 0 && this.humanBlockT > this.p.patience * 0.5 && this.rnd() < this.p.honk) {
      this.city.events.push({ type: 'honk', x: this.me.pos.x, z: this.me.pos.z, long: this.kind === 'aggressive' });
      this.honkT = 3 + this.rnd() * 4;
    }
  }

  update(dt) {
    this.dt = dt;
    if (this.live) this.updateCar(dt); else this.updateGhost(dt);
  }

  // ---- as a ghost: along the path, no physics ----
  pathAt(s) {
    const P = this.pts;
    if (!P.length) return { x: this.g.pos.x, z: this.g.pos.z };
    let i = Math.max(0, Math.min(this.idx, P.length - 1));
    while (i > 0 && P[i].s > s) i--;
    while (i < P.length - 2 && P[i + 1].s <= s) i++;
    const a = P[i], b = P[Math.min(P.length - 1, i + 1)];
    const t = b.s > a.s ? Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s))) : 0;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }

  ghostPose(dt) {
    const g = this.g, P = this.pts;
    while (this.idx < P.length - 2 && P[this.idx + 1].s <= this.gs) this.idx++;
    const p = this.pathAt(this.gs), q1 = this.pathAt(this.gs - 1.5), q2 = this.pathAt(this.gs + 1.5);
    const yaw = Math.atan2(q2.x - q1.x, q2.z - q1.z);
    const k = Math.exp(-dt / 0.9);
    this.off.x *= k; this.off.z *= k;
    const s = Math.sin(yaw), c = Math.cos(yaw);
    g.yaw = yaw;
    g.f.x = s; g.f.z = c; g.r.x = -c; g.r.z = s;
    g.pos.x = p.x + this.off.x; g.pos.z = p.z + this.off.z;
    g.vel.x = s * g.speed; g.vel.z = c * g.speed;
    g.speedAbs = g.speed;
  }

  updateGhost(dt) {
    const g = this.g;
    if (this.wrecked) { g.speed = 0; g.speedAbs = 0; g.vel.x = g.vel.z = 0; return; }
    if (!this.pts.length) this.replan();
    this.extend();
    const v = g.speed;
    const T = this.speedTarget(g, this.gs, v);
    const target = this.launch(T.target, v, dt);
    // pull away gently (each driver as hard as they like), brake as hard as it takes; no sudden jolts
    const want = target > v ? Math.min(this.p.acc * (1 - 0.5 * (v / (this.vmax + 1)) ** 2), (target - v) * 1.2) : Math.max(-A_STOP * 1.6, (target - v) * 2.2);
    this.ga = want > this.ga ? Math.min(want, this.ga + 5 * dt) : Math.max(want, this.ga - 14 * dt);
    g.speed = Math.max(0, v + this.ga * dt);
    if (target < 0.05 && g.speed < 0.3) { g.speed = 0; this.ga = Math.min(this.ga, 0); }
    this.gs += g.speed * dt;
    this.ghostPose(dt);
    // stuck behind something: go round it
    this.blockedT = T.blocked && g.speed < 0.6 && (!T.stopNear || T.ahead && T.ahead.speedAbs < 0.2) ? (this.blockedT || 0) + dt : 0;
    const wait = T.stopNear ? Math.max(12, this.p.patience * 2) : this.p.patience;
    if (this.blockedT > wait) { this.blockedT = 0; this.replan(true); }
    // not getting anywhere for a long time (gridlock, a wreck in the way): the manager moves it elsewhere
    this.lostT = g.speed < 0.3 ? (this.lostT || 0) + dt : 0;
  }

  // ---- driving a real car ----
  updateCar(dt) {
    const c = this.car, ctrl = c.ctrl;
    ctrl.handbrake = 0; ctrl.boost = 0; ctrl.lift = 0;
    // wrecked: sit there with the hazards on
    this.flipT = c.u.y < 0.35 ? this.flipT + dt : 0;
    const integ = c.integrity();
    if (!this.wrecked && (integ < 0.35 || this.flipT > 2.5 || this.wreckT > 25)) { this.wrecked = true; this.city.stats.wrecked++; }
    // a fresh dent: it stops dead for a few seconds (and some drivers let you know about it)
    if (this.integ != null && this.integ - integ > 0.015 && !this.wrecked) {
      this.shockT = 2 + this.rnd() * 3;
      if (this.rnd() < this.p.honk + 0.2) { this.city.events.push({ type: 'honk', x: c.pos.x, z: c.pos.z, long: true }); this.honkT = 4; }
    }
    this.integ = integ;
    if (this.wrecked) { ctrl.throttle = 0; ctrl.brake = 0; ctrl.handbrake = 1; ctrl.steer = 0; return; }
    if (!this.pts.length) this.replan();
    this.extend();
    const P = this.pts;
    // progress along the route
    let t = 0;
    while (this.idx < P.length - 1) {
      const p = P[this.idx], q = P[this.idx + 1];
      const ex = q.x - p.x, ez = q.z - p.z, l2 = ex * ex + ez * ez || 1;
      t = ((c.pos.x - p.x) * ex + (c.pos.z - p.z) * ez) / l2;
      if (t > 1) this.idx++; else break;
    }
    const p0 = P[this.idx], p1 = P[Math.min(P.length - 1, this.idx + 1)];
    const sNow = p0.s + Math.max(0, Math.min(1, t)) * (p1.s - p0.s);
    this.gs = sNow;
    const offX = c.pos.x - (p0.x + (p1.x - p0.x) * Math.max(0, Math.min(1, t))), offZ = c.pos.z - (p0.z + (p1.z - p0.z) * Math.max(0, Math.min(1, t)));
    if (Math.hypot(offX, offZ) > 7) { this.replan(); return; }
    const v = Math.max(0, c.speed);

    // steering: a point ahead on the route
    const look = (p0.v < this.vmax - 0.1 ? 3 : 4.5) + v * 0.45;
    let k = this.idx;
    while (k < P.length - 1 && P[k].s - sNow < look) k++;
    const tg = P[k];
    const dx = tg.x - c.pos.x, dz = tg.z - c.pos.z;
    const ahead = dx * c.f.x + dz * c.f.z, right = dx * c.r.x + dz * c.r.z;
    const ang = Math.atan2(-right, ahead);

    if (this.reverseT > 0) {
      this.reverseT -= dt;
      ctrl.throttle = 0; ctrl.brake = 1; ctrl.steer = -Math.sign(ang) || 1;
      return;
    }
    ctrl.steer = Math.max(-1, Math.min(1, ang * 2.4 - c.toeBias() / c.steerLock()));

    const T = this.speedTarget(c, sNow, v);
    let target = this.launch(T.target, v, dt);
    if (this.shockT > 0) { this.shockT -= dt; target = 0; }
    this.honk(dt, T.ahead, v);

    const punch = Math.min(1, this.p.acc / 2.5);
    if (v < target - 0.4) { ctrl.throttle = (Math.abs(ang) > 0.8 ? 0.45 : target - v > 4 ? 0.9 : 0.55) * punch; ctrl.brake = 0; }
    else if (v > target + 0.8) { ctrl.throttle = 0; ctrl.brake = Math.min(1, (v - target) / 4); }
    else { ctrl.throttle = target < 0.3 ? 0 : 0.25; ctrl.brake = target < 0.3 ? 0.6 : 0; }
    if (target < 0.3 && v < 0.6) { ctrl.handbrake = 1; ctrl.throttle = 0; }

    // wants to go but can't move (pushed against something): back off and try again
    if (target > 3 && c.speedAbs < 0.8) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (this.stuck > 2.5) { this.reverseT = 1.3; this.stuck = 0; }
    // stopped behind something that isn't a queue at a light: go round it in the other lane
    this.blockedT = T.blocked && c.speedAbs < 0.6 && (!T.stopNear || T.ahead && T.ahead.speedAbs < 0.2) ? (this.blockedT || 0) + dt : 0;
    const wait = T.stopNear ? Math.max(12, this.p.patience * 2) : this.p.patience;
    if (this.blockedT > wait) { this.blockedT = 0; this.replan(true); }
    // not getting anywhere for ages: counts as wrecked (it gets towed)
    this.wreckT = c.speedAbs < 0.5 && (target > 3 || this.blockedT > 0) && this.shockT <= 0 ? this.wreckT + dt : 0;
  }

  mustStop(st, dist, v) {
    const I = st.inter, city = this.city, axis = st.d[0] ? 0 : 1, p = this.p;
    if (this.commit === st) return false;
    if (dist < -0.5) return false;
    const go = () => { if (dist < 6) this.commit = st; return false; };
    // a stop sign (or a dead signal): stop at the line, then go when it's clear
    const stopSign = (I.kind === 'tee' && axis !== I.ringAxis) || (I.kind === 'signal' && I.out);
    if (stopSign) {
      if (this.halted !== st) {
        if (dist < 1.5 && v < 0.4) { this.halted = st; this.haltT = 0; (I.stopQ ||= []).push({ drv: this, st }); }
        return true;
      }
      this.haltT += this.dt || 1 / 60;
      // whoever stopped first goes first (entries still waiting there; anyone gone or wrecked drops out)
      const Q = (I.stopQ ||= []);
      while (Q.length && (Q[0].drv.halted !== Q[0].st || Q[0].drv.commit === Q[0].st || Q[0].drv.wrecked)) Q.shift();
      const first = !Q.length || Q[0].drv === this;
      if (this.haltT > p.halt && first && !this.boxBusy(I, st.d, false, true)) { const i = Q.findIndex((e) => e.drv === this); if (i >= 0) Q.splice(i, 1); this.commit = st; return false; }
      return true;
    }
    if (I.kind === 'signal') {
      const s = city.signal(I, axis);
      if (s === 'r') return dist > -0.5;
      if (s === 'y') {
        // timid and calm drivers brake for it if they can; the aggressive put their foot down
        const limit = p.yellow === 'stop' ? (v * v) / (2 * A_STOP * 1.25) + 0.5 : p.yellow === 'go' ? Math.max((v * v) / (2 * A_STOP) + 1, v * 3.2) : (v * v) / (2 * A_STOP) + 1;
        if (dist > limit) return true;
        return go();
      }
      if (st.turn === 'left' && this.boxBusy(I, st.d, true)) return dist < 25;
      return go();
    }
    // along the ring at a tee: turning left across the oncoming lane means waiting for a gap
    if (I.kind === 'tee' && st.turn === 'left' && this.boxBusy(I, st.d, true)) return dist < 25;
    return false;
  }
}
