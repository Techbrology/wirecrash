// Race circuit: a closed spline sampled into evenly spaced waypoints, walled on both sides.
import { boxConvex, orientedBoxConvex, prismConvex, roadPieceConvex, wedgeConvex } from './physics.js';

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
  // Collision keeps one box per ~6 m, overlapping its neighbours by 0.5 m so
  // the wall is continuous round the bends. Rendering does not use those boxes:
  // the renderer draws `path.walls` below as one mitered strip per side,
  // because a row of overlapping boxes shared coplanar side and top faces at
  // every joint, which z-fought.
  const walls = [];
  for (const side of [-1, 1]) {
    const edge = [];
    for (let i = 0; i < pts.length; i += 2) {
      const p = pts[i];
      edge.push([p.x + p.nx * off * side, p.z + p.nz * off * side]);
    }
    for (let k = 0; k < edge.length; k++) {
      const a = edge[k], b = edge[(k + 1) % edge.length];
      const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
      if (L < 1e-6) continue;
      const cv = boxConvex((a[0] + b[0]) / 2, 0.5, (a[1] + b[1]) / 2,
        0.35, 0.5, L / 2 + 0.25, Math.atan2(dx, dz));
      cv.kind = k % 2 ? 'barrierA' : 'barrierB';
      world.addConvex(cv);
    }
    walls.push({
      pts: edge,
      kinds: edge.map((_, k) => (k % 2 ? 'barrierA' : 'barrierB')),
      half: 0.35, height: 1,
    });
  }
  path.width = width;
  path.walls = walls;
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
    // same trick as the circuit: the white rail sits a shade proud of the red
    // one so the overlapping ends don't share coplanar faces
    const white = k % 2 === 1, grow = white ? 0.02 : 0;
    for (const side of [-1, 1]) add(orientedBoxConvex(at(side * (W / 2 + 0.35), 0.45 + grow / 2), f.ex, f.ey, f.ez, 0.3 + grow, 0.55 + grow / 2, f.len / 2 + 0.35, white ? 'barrierA' : 'barrierB').seam());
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

  planGaps(pts, obstacles, W);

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

// where a car's center can be at each point: the gaps between obstacles from 20 m behind to 27 m ahead
function planGaps(pts, obstacles, W) {
  const edge = W / 2 - 1.8, n = pts.length;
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
    pts[i].ai = Math.abs(wide[0] + wide[1]) / 2 < 0.01 ? 0 : (wide[0] + wide[1]) / 2;
  }
}

// ---------------- the big slope: one wide, straight, steady hillside ----------------
// A flat deck at the top, an 80 m wide slope falling at 17 %, a run-off and a tyre wall at the bottom.
// Driving downhill is toward -z. Blocks and pillars to dodge, kicker ramps to launch off.
export const SLOPE = { length: 850, grade: 0.17, width: 80 };

export function buildSlope(world, { length: L, grade, width: W } = SLOPE) {
  const H = L * grade, deck = 50, runoff = 130, hw = W / 2;
  const add = (cv) => { world.addConvex(cv); return cv; };
  const surfY0 = (z) => (z >= L ? H : z <= 0 ? 0 : (H * z) / L);
  // ground height including the rounded crest (20 m either side of the top edge)
  const BF = 35; // the bottom is rounded over 35 m either side (it sits on top of the hill and the ground)
  const surfY = (z) => {
    if (z > -BF && z < BF) {
      const yb = surfY0(BF), t = (BF - z) / (2 * BF); // z is linear in t here (control point midway)
      return (1 - t) * (1 - t) * yb;
    }
    if (z <= L - 20 || z >= L + 20) return surfY0(z);
    // solve the crest curve's z(t) for t (quadratic), then its y
    const a = (L + 20) - 2 * L + (L - 20), b = -2 * (L + 20) + 2 * L, c = (L + 20) - z;
    const t = Math.abs(a) < 1e-9 ? -c / b : (-b - Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
    const u = 1 - t;
    return u * u * H + 2 * u * t * H + t * t * surfY0(L - 20);
  };

  // the hill itself, the flat deck, and a rounded crest between them (R ~240 m, so cars don't take off
  // there): the crest pieces follow a curve from FIL m before the corner to FIL m after it.
  // Faces where pieces meet never push.
  const FIL = 20, z1 = L - FIL, z2 = L + FIL, y1 = surfY(z1);
  const hill = add(wedgeConvex(0, 0, W + 4, z1, y1));
  hill.kind = 'hill';
  hill.planes[1].seam = true;
  const top = add(boxConvex(0, H / 2, z2 + (L + deck - z2) / 2, hw + 2, H / 2, (L + deck - z2) / 2));
  top.kind = 'hill';
  top.planes[3].seam = true;
  const fill = add(boxConvex(0, (y1 - 1) / 2, L, hw + 2, (y1 - 1) / 2, FIL));
  fill.kind = 'hill';
  const crest = (t) => { // quadratic curve from (z2, H) over the corner (L, H) to (z1, y1)
    const u = 1 - t;
    return { x: 0, y: u * u * H + 2 * u * t * H + t * t * y1, z: u * u * z2 + 2 * u * t * L + t * t * z1 };
  };
  const CN = 8;
  for (let k = 0; k < CN; k++) {
    const A = crest(k / CN), B = crest((k + 1) / CN), Pm = crest(Math.max(0, k - 1) / CN), Pn = crest(Math.min(CN, k + 2) / CN);
    const d = (a, b) => { const v = [b.x - a.x, b.y - a.y, b.z - a.z], l = Math.hypot(...v); return v.map((x) => x / l); };
    const din = k === 0 ? [0, 0, -1] : d(Pm, A), dout = k === CN - 1 ? [0, -H / Math.hypot(L, H), -L / Math.hypot(L, H)] : d(B, Pn);
    add(roadPieceConvex([A.x, A.y, A.z], [B.x, B.y, B.z], din, dout, hw + 2, 3, 'hill'));
  }
  // the rounded bottom: curve pieces from the slope at z = BF to the flat at z = -BF
  {
    const yb = surfY0(BF), slopeDir = [0, -H / Math.hypot(L, H), -L / Math.hypot(L, H)];
    const P = (t) => ({ x: 0, y: (1 - t) * (1 - t) * yb, z: BF - 2 * BF * t });
    const BN = 10, d = (a, b) => { const v = [b.x - a.x, b.y - a.y, b.z - a.z], l = Math.hypot(...v); return v.map((x) => x / l); };
    for (let k = 0; k < BN; k++) {
      const A = P(k / BN), B = P((k + 1) / BN);
      const din = k === 0 ? slopeDir : d(P((k - 1) / BN), A), dout = k === BN - 1 ? [0, 0, -1] : d(B, P((k + 2) / BN));
      add(roadPieceConvex([A.x, A.y, A.z], [B.x, B.y, B.z], din, dout, hw + 2, 3, 'hill'));
    }
  }
  // markings: a line across every 25 m, edge lines, and a checkered finish
  const at = (x, z) => [x, surfY(z) + 0.04, z];
  hill.stripes = [];
  for (let z = 50; z < z1; z += 25) hill.stripes.push([at(-hw + 1, z), at(hw - 1, z)]);
  for (const x of [-hw + 1, hw - 1]) hill.stripes.push([at(x, BF), at(x, z1)]);
  for (let x = -hw + 1; x < hw - 1; x += 4) hill.stripes.push([at(x, -15), at(x + 2, -15)]);

  // rails down both sides (one piece per section; end faces are seams)
  const slopeLen = Math.hypot(L, H), dn = [0, -H / slopeLen, -L / slopeLen]; // downhill unit vector
  const nrm = [0, L / slopeLen, -H / slopeLen];                              // the slope's "up"
  for (const side of [-1, 1]) {
    const x = side * (hw + 0.5);
    // (reaching 1 m below the surface lines, so there's no gap under them over the rounded crest)
    add(orientedBoxConvex([x, H + 0.2, L + deck / 2], [1, 0, 0], [0, 1, 0], [0, 0, -1], 0.5, 1.2, deck / 2 + 0.5, 'barrierA').seam());
    add(orientedBoxConvex([x, H / 2 + nrm[1] * 0.2, L / 2 + nrm[2] * 0.2], [1, 0, 0], nrm, dn, 0.5, 1.2, slopeLen / 2 + 0.5, side > 0 ? 'barrierB' : 'barrierA').seam());
    add(orientedBoxConvex([x, 0.6, -runoff / 2], [1, 0, 0], [0, 1, 0], [0, 0, -1], 0.5, 0.8, runoff / 2 + 0.5, 'barrierA').seam());
  }
  // tyre wall at the bottom of the run-off
  add(boxConvex(0, 1.2, -runoff - 1, hw + 1, 1.2, 1)).kind = 'barrierB';

  // the line down the middle, as race waypoints (every 3 m of ground distance)
  const step = 3, pts = [];
  for (let z = L + deck - 6; z >= -runoff + 6; z -= step) pts.push({ x: 0, y: surfY(z), z, tx: 0, tz: -1, nx: -1, nz: 0, k: 0 });
  pts.forEach((p, i) => (p.s = i * step));
  const n = pts.length, idxAt = (z) => Math.round((L + deck - 6 - z) / step);
  const start = idxAt(L), finish = idxAt(-15);

  // seeded random, so every player gets the same hill
  let seed = 917;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const on = (z, lat, up = 0) => [-lat + nrm[0] * up, surfY(z) + nrm[1] * up, z + nrm[2] * up]; // lat is along the path normal (-x)
  const obstacles = [];
  const ex = [1, 0, 0];
  for (let z = L - 60; z > 40; z -= 26 + rnd() * 10) {
    const count = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < count; k++) {
      const lat = (rnd() * 2 - 1) * (hw - 6), kind = rnd();
      const i = idxAt(z);
      if (kind < 0.45) {
        const hx = 1.2 + rnd() * 2;
        add(orientedBoxConvex(on(z, lat, 0.5), ex, nrm, dn, hx, 1.0, 1.0, 'hazard'));
        obstacles.push({ i, lat, half: hx });
      } else if (kind < 0.8) {
        const [px, , pz] = on(z, lat);
        add(prismConvex(px, pz, 0.9, surfY(pz) + 2.6, 8));
        obstacles.push({ i, lat, half: 0.9 });
      } else {
        // kicker: a ramp tipped up 14 degrees from the slope, its uphill end flush with the surface
        const a = 0.24, ca = Math.cos(a), sa = Math.sin(a), len = 7, hy = 1.5;
        const ez = dn.map((v, j) => v * ca + nrm[j] * sa), ey = nrm.map((v, j) => v * ca - dn[j] * sa);
        const P = on(z + 1, lat, -0.04), c = P.map((v, j) => v + ez[j] * len / 2 - ey[j] * hy);
        const kick = add(orientedBoxConvex(c, ex, ey, ez, 2.2, hy, len / 2, 'ramp'));
        kick.planes[3].seam = true; // the uphill end, buried in the slope
        obstacles.push({ i: idxAt(z - len / 2), lat, half: 2.2 }); // the AI goes round; jumps are for players
      }
    }
  }
  planGaps(pts, obstacles, W);
  return { pts, step, width: W, length: L, open: true, start, finish, obstacles };
}
