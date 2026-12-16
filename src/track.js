// Race circuit: a closed spline sampled into evenly spaced waypoints, walled on both sides.
import { boxConvex, orientedBoxConvex, prismConvex, roadPieceConvex } from './physics.js';

// control points (x, z) of the circuit, driven in this order
export const CIRCUIT = [
  [0, -150], [0, -40], [0, 70], [14, 128], [62, 152], [112, 128], [122, 78],
  [92, 46], [98, 6], [150, -6], [196, -40], [192, -112], [148, -136], [108, -116],
  [74, -146], [54, -196], [20, -214], [-4, -190],
];

// easy: a wide oval with long straights and gentle constant-radius ends
export const OVAL = [
  [0, -110], [0, 0], [0, 110], [22, 162], [75, 182], [128, 162], [150, 110],
  [150, 0], [150, -110], [128, -162], [75, -182], [22, -162],
];

// medium-easy: a flowing country loop, all sweeping bends
export const COUNTRY = [
  [0, -120], [0, -20], [4, 70], [34, 140], [100, 170], [170, 150], [210, 90],
  [204, 22], [176, -30], [172, -96], [140, -160], [70, -190], [18, -172],
];

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3));
}

// evenly spaced samples along the closed curve, with tangent, normal and curvature
export function samplePath(ctrl, spacing = 3) {
  const n = ctrl.length, dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    for (let j = 0; j < 60; j++) dense.push(catmull(p0, p1, p2, p3, j / 60));
  }
  // arc-length resample
  const cum = [0];
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[dense.length];
  const count = Math.round(total / spacing), step = total / count;
  const pts = [];
  let j = 0;
  for (let i = 0; i < count; i++) {
    const s = i * step;
    while (cum[j + 1] < s) j++;
    const a = dense[j], b = dense[(j + 1) % dense.length], t = (s - cum[j]) / (cum[j + 1] - cum[j] || 1);
    pts.push({ x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, s });
  }
  for (let i = 0; i < count; i++) {
    const a = pts[(i - 1 + count) % count], p = pts[i], b = pts[(i + 1) % count];
    let tx = b.x - a.x, tz = b.z - a.z;
    const l = Math.hypot(tx, tz); tx /= l; tz /= l;
    p.tx = tx; p.tz = tz;
    p.nx = tz; p.nz = -tx; // left-hand normal (toward +x when heading +z... i.e. the driver's left is -n)
  }
  for (let i = 0; i < count; i++) {
    const a = pts[(i - 1 + count) % count], p = pts[i], b = pts[(i + 1) % count];
    const cross = a.tx * b.tz - a.tz * b.tx, dot = a.tx * b.tx + a.tz * b.tz;
    p.k = Math.atan2(cross, dot) / (2 * step); // signed curvature
  }
  return { pts, length: total, step };
}

// add barriers along both edges; returns the path
export function buildCircuit(world, ctrl = CIRCUIT, width = 16) {
  const path = samplePath(ctrl, 3);
  const { pts } = path;
  const off = width / 2 + 0.9;
  for (const side of [-1, 1]) {
    const edge = pts.map((p) => [p.x + p.nx * off * side, p.z + p.nz * off * side]);
    // skip every other sample: walls ~6 m long
    for (let i = 0; i < edge.length; i += 2) {
      const a = edge[i], b = edge[(i + 2) % edge.length];
      const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
      const cv = boxConvex((a[0] + b[0]) / 2, 0.5, (a[1] + b[1]) / 2, 0.35, 0.5, L / 2 + 0.25, Math.atan2(dx, dz));
      cv.kind = (i / 2) % 2 ? 'barrierA' : 'barrierB';
      world.addConvex(cv);
    }
  }
  path.width = width;
  world.road = path;
  return path;
}

// ---------------- downhill: a point-to-point road down a hillside, with obstacles ----------------
// The road is a chain of thick tilted slabs (with rails) from a flat start deck high up to the valley floor.
export const DOWNHILL = { length: 720, height: 46, width: 16 };

export function buildDownhill(world, { length: L, height: H0, width: W } = DOWNHILL) {
  const step = 3, s0 = -45, s1 = L + 90;
  const sm = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const X = (s) => (24 * Math.sin(s / 115) + 7 * Math.sin(s / 47)) * sm(s / 80);
  const Y = (s) => {
    if (s <= 0) return H0;
    if (s >= L) return 0;
    const t = s / L, base = H0 * (1 - (t - (0.8 * Math.sin(2 * Math.PI * t)) / (2 * Math.PI)));
    return base + 1.6 * Math.sin((2 * Math.PI * s) / 95) * Math.sin(Math.PI * t) ** 2;
  };
  const pts = [];
  for (let s = s0; s <= s1 + 1e-6; s += step) pts.push({ x: X(s), y: Y(s), z: s, s: s - s0 });
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], p = pts[i];
    let tx = b.x - a.x, tz = b.z - a.z;
    const l = Math.hypot(tx, tz); tx /= l; tz /= l;
    p.tx = tx; p.tz = tz; p.nx = tz; p.nz = -tx;
  }
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], p = pts[i];
    p.k = Math.atan2(a.tx * b.tz - a.tz * b.tx, a.tx * b.tx + a.tz * b.tz) / (2 * step);
  }
  const start = Math.round(-s0 / step), finish = Math.round((L - s0) / step);

  // road frame between two points: ez along the road (tilted), ex level across it, ey its "up"
  const frame = (A, B) => {
    let ez = [B.x - A.x, B.y - A.y, B.z - A.z];
    const lz = Math.hypot(...ez); ez = ez.map((v) => v / lz);
    let ex = [ez[2], 0, -ez[0]];
    const lx = Math.hypot(...ex); ex = ex.map((v) => v / lx);
    const ey = [ez[1] * ex[2] - ez[2] * ex[1], ez[2] * ex[0] - ez[0] * ex[2], ez[0] * ex[1] - ez[1] * ex[0]];
    return { ex, ey: ey[1] < 0 ? ey.map((v) => -v) : ey, ez, len: lz };
  };
  const add = (cv) => { world.addConvex(cv); return cv; };

  // road: mitred 6 m pieces, one smooth surface; rails (12 m, overlapping) and legs
  const P3 = (p) => [p.x, p.y, p.z];
  const dir = (a, b) => { const v = [b.x - a.x, b.y - a.y, b.z - a.z], l = Math.hypot(...v); return v.map((x) => x / l); };
  for (let i = 0; i < n - 1; i += 2) {
    const j = Math.min(n - 1, i + 2), A = pts[i], B = pts[j];
    const din = i >= 2 ? dir(pts[i - 2], A) : dir(A, B), dout = j + 2 < n ? dir(B, pts[j + 2]) : dir(A, B);
    const cv = add(roadPieceConvex(P3(A), P3(B), din, dout, W / 2 + 0.9, 1.6));
    // lane markings: dashed center line, solid edges
    const { ex, ey } = cv.frame;
    const at = (p, lat) => [p.x + ex[0] * lat + ey[0] * 0.03, p.y + ex[1] * lat + ey[1] * 0.03, p.z + ex[2] * lat + ey[2] * 0.03];
    const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, z: (A.z + B.z) / 2 };
    cv.stripes = [[at(A, W / 2 - 0.4), at(B, W / 2 - 0.4)], [at(A, -W / 2 + 0.4), at(B, -W / 2 + 0.4)]];
    if ((i / 2) % 2 === 0) cv.stripes.push([at(A, 0), at(mid, 0)]);
  }
  for (let i = 0, k = 0; i < n - 1; i += 4, k++) {
    const A = pts[i], B = pts[Math.min(n - 1, i + 4)], f = frame(A, B);
    const m = [(A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2];
    const at = (lat, up) => [m[0] + f.ex[0] * lat + f.ey[0] * up, m[1] + f.ex[1] * lat + f.ey[1] * up, m[2] + f.ex[2] * lat + f.ey[2] * up];
    for (const side of [-1, 1]) add(orientedBoxConvex(at(side * (W / 2 + 0.35), 0.45), f.ex, f.ey, f.ez, 0.3, 0.55, f.len / 2 + 0.35, k % 2 ? 'barrierA' : 'barrierB').seam());
    // concrete legs holding the road up
    if (k % 4 === 2 && A.y > 5) add(prismConvex(A.x, A.z, 1.3, A.y - 1.75, 8));
  }

  // obstacles: one pattern every ~42 m, always leaving a gap of at least 5 m
  const obstacles = [];
  const block = (i, lat, hx, hz = 1.0) => {
    const A = pts[i], B = pts[Math.min(n - 1, i + 1)], f = frame(A, B);
    const c = [A.x + f.ex[0] * lat + f.ey[0] * 0.6, A.y + f.ey[1] * 0.6, A.z + f.ex[2] * lat + f.ey[2] * 0.6];
    add(orientedBoxConvex(c, f.ex, f.ey, f.ez, hx, 0.9, hz, 'hazard'));
    obstacles.push({ i, lat, half: hx });
  };
  const pillar = (i, lat) => {
    const A = pts[i];
    add(prismConvex(A.x + A.nx * lat, A.z + A.nz * lat, 0.8, A.y + 2.4, 8));
    obstacles.push({ i, lat, half: 0.8 });
  };
  const SEQ = 'ACBDEBACDEABCE';
  let s = 70, q = 0;
  while (s < L - 50) {
    const i = Math.round((s - s0) / step), kind = SEQ[q++ % SEQ.length];
    if (kind === 'A') block(i, 4.2, 3.0);
    else if (kind === 'B') block(i, -4.2, 3.0);
    else if (kind === 'C') block(i, 0, 2.6);
    else if (kind === 'D') { block(i, 5.6, 2.0); block(i, -5.6, 2.0); }
    else { pillar(i, 3.5); pillar(i + 4, -3.5); pillar(i + 8, 3.5); s += 12; }
    s += 42;
  }

  // where a car's center can be at each point: the gaps between obstacles from 20 m behind to 27 m ahead
  const edge = W / 2 - 1.8;
  for (let i = 0; i < n; i++) {
    const near = obstacles.filter((o) => o.i >= i - 7 && o.i <= i + 9);
    const free = [];
    let lo = null;
    for (let c = -edge; c <= edge + 1e-6; c += 0.2) {
      const ok = near.every((o) => Math.abs(c - o.lat) >= o.half + 2.0);
      if (ok && lo == null) lo = c;
      if (!ok && lo != null) { free.push([lo, c - 0.2]); lo = null; }
    }
    if (lo != null) free.push([lo, edge]);
    pts[i].free = free.length ? free : [[-0.5, 0.5]];
    const wide = pts[i].free.reduce((a, f) => (f[1] - f[0] > a[1] - a[0] ? f : a));
    pts[i].ai = (wide[0] + wide[1]) / 2;
  }

  // start and finish gantries, a checkered line at the finish
  for (const [i, kind] of [[start, 'barrierA'], [finish, 'barrierB']]) {
    const A = pts[i], B = pts[i + 1], f = frame(A, B);
    for (const side of [-1, 1]) add(prismConvex(A.x + A.nx * side * (W / 2 + 1.4), A.z + A.nz * side * (W / 2 + 1.4), 0.5, A.y + 6, 6));
    const hz = Math.hypot(f.ez[0], f.ez[2]);
    const bar = add(orientedBoxConvex([A.x, A.y + 6.2, A.z], f.ex, [0, 1, 0], [f.ez[0] / hz, 0, f.ez[2] / hz], W / 2 + 1.9, 0.6, 0.4, kind));
    if (i === finish) {
      bar.stripes = [];
      for (let j = -4; j < 4; j++) bar.stripes.push([[A.x + A.nx * j * 2, A.y + 0.05, A.z + A.nz * j * 2], [A.x + A.nx * (j * 2 + 1), A.y + 0.05, A.z + A.nz * (j * 2 + 1)]]);
    }
  }

  return { pts, step, width: W, length: L, open: true, start, finish, obstacles };
}
