// Race circuit: a closed spline sampled into evenly spaced waypoints, walled on both sides.
import { boxConvex } from './physics.js';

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
