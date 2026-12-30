// Car models: loading, fitting a node lattice to each body, and "rigging" (skinning)
// the visual mesh to the soft-body nodes.
//
// Each model is split into parts (see tools/README): the main body (rigged to the main
// lattice), detachable parts (hood, trunk, bumpers: each rigged only to its own small
// set of nodes, bolted to the lattice), glass that can shatter, and four wheels.
//
// Rigging uses moving-least-squares affine weights: each vertex follows the best-fit
// affine motion of its nearest nodes. The fit is linear in the node positions, so the
// weights are precomputed once and per frame a vertex is just a weighted sum of nodes.

export const MODELS = {};
export const MODEL_NAMES = ['phoenix', 'kiri', 'fairheaven', 'illinois', 'negotiator', 'riverside', 'roadster', 'colby',
  'duke', 'maureen', 'cheetah', 'rancher', 'exterminator', 'canyon',
  // realistic everyday cars and service vehicles (Comrade1280)
  'sedan', 'hatchback', 'compact', 'coupe', 'wagon', 'minivan', 'suv', 'offroad', 'pickup', 'sport', 'panthera',
  'police', 'taxi', 'postvan', 'ambulance', 'towtruck', 'servicetruck', 'citybus', 'schoolbus', 'firetruck', 'garbagetruck'];
export const MODEL_INFO = {
  phoenix: { label: 'Phoenix' },
  kiri: { label: 'Kiri' },
  fairheaven: { label: 'Fairheaven' },
  illinois: { label: 'Illinois' },
  negotiator: { label: 'Negotiator' },
  riverside: { label: 'Riverside' },
  roadster: { label: 'Roadster' },
  colby: { label: 'Colby' },
  duke: { label: 'Duke' },
  maureen: { label: 'Maureen' },
  cheetah: { label: 'Cheetah' },
  rancher: { label: 'Rancher' },
  exterminator: { label: 'Interceptor' },
  canyon: { label: 'Canyon' },
  sedan: { label: 'Sedan' }, hatchback: { label: 'Hatchback' }, compact: { label: 'Compact' }, coupe: { label: 'Coupe' },
  wagon: { label: 'Wagon' }, minivan: { label: 'Minivan' }, suv: { label: 'SUV' }, offroad: { label: 'Off-roader' },
  pickup: { label: 'Pickup' }, sport: { label: 'Sports car' }, panthera: { label: "Panthera '91" }, police: { label: 'Police' }, taxi: { label: 'Taxi' },
  postvan: { label: 'Mail van' }, ambulance: { label: 'Ambulance' }, towtruck: { label: 'Tow truck' }, servicetruck: { label: 'Service truck' },
  // too big for races and derbies (still yours to pick, and they drive around the city)
  citybus: { label: 'City bus', big: true }, schoolbus: { label: 'School bus', big: true },
  firetruck: { label: 'Fire truck', big: true }, garbagetruck: { label: 'Garbage truck', big: true },
};
export const RACE_MODELS = MODEL_NAMES.filter((n) => !MODEL_INFO[n].big);
export const DETACHABLE = ['hood', 'trunk', 'bumperF', 'bumperR', 'doorL', 'doorR'];

// The opaque light material contains both headlights and taillights in one chunk.
// Find the disconnected rear, low components so braking can emissive-light only the
// taillights, not the headlights or rear window. The mask is cached on each chunk.
function brakeLightTriangles(c, material) {
  if (material?.name !== 'UCB_Lights_and_Glass') return null;
  const n = c.pos.length / 3, idx = c.idx, triangles = idx.length / 3;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const root = (i) => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const join = (a, b) => { a = root(a); b = root(b); if (a !== b) parent[b] = a; };
  for (let i = 0; i < idx.length; i += 3) { join(idx[i], idx[i + 1]); join(idx[i], idx[i + 2]); }
  const maxY = new Float64Array(n).fill(-Infinity), maxZ = new Float64Array(n).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const r = root(i), y = c.pos[i * 3 + 1], z = c.pos[i * 3 + 2];
    if (y > maxY[r]) maxY[r] = y;
    if (z > maxZ[r]) maxZ[r] = z;
  }
  const mask = new Uint8Array(triangles);
  let count = 0;
  for (let t = 0; t < triangles; t++) {
    const r = root(idx[t * 3]);
    // Model space is x=left, y=up, z=forward. Rear lights sit behind the
    // cabin and below the rear glass; the high central brake lamp is included.
    if (maxZ[r] < -0.5 && maxY[r] < 1.0) { mask[t] = 1; count++; }
  }
  return count ? { mask, count } : null;
}

// fetchers can be swapped for node (tests)
export async function loadModels(base = 'assets/', io = null) {
  const getJSON = io ? io.json : async (p) => (await fetch(p)).json();
  const getBin = io ? io.bin : async (p) => (await fetch(p)).arrayBuffer();
  await Promise.all(MODEL_NAMES.map(async (name) => {
    const asset = name + '-panels';
    const [h, buf] = await Promise.all([getJSON(`${base}cars/${asset}.json`), getBin(`${base}cars/${asset}.bin`)]);
    const model = { name, materials: h.materials, wheels: h.wheels, chunks: [] };
    for (const c of h.chunks) {
      const pos = new Float32Array(buf, c.pos, c.verts * 3);
      const uv = new Float32Array(buf, c.uv, c.verts * 2);
      const idx = c.idx32 ? new Uint32Array(buf, c.idx, c.tris * 3) : new Uint16Array(buf, c.idx, c.tris * 3);
      const n8 = new Int8Array(buf, c.nrm, c.verts * 3);
      const nrm = new Float32Array(c.verts * 3);
      for (let i = 0; i < nrm.length; i++) nrm[i] = n8[i] / 127;
      const chunk = { part: c.part, mat: c.mat, pos, uv, idx, nrm };
      chunk.brakeLights = brakeLightTriangles(chunk, h.materials[c.mat]);
      model.chunks.push(chunk);
    }
    // A cosmetic recut carries the original rig, including traffic bounds.
    if (h.rig) {
      const { halfLen, halfWid, lattice, parts } = h.rig;
      Object.assign(model, { halfLen, halfWid, lattice, parts });
    } else {
      // half its length (traffic keeps its distance and stops at the line by this)
      let z0 = Infinity, z1 = -Infinity;
      for (const c of model.chunks) if (c.part === 'body') for (let i = 2; i < c.pos.length; i += 3) { if (c.pos[i] < z0) z0 = c.pos[i]; if (c.pos[i] > z1) z1 = c.pos[i]; }
      model.halfLen = (z1 - z0) / 2;
      let x1 = 0;
      for (const c of model.chunks) if (c.part === 'body') for (let i = 0; i < c.pos.length; i += 3) x1 = Math.max(x1, Math.abs(c.pos[i]));
      model.halfWid = Math.min(x1, 1.3);
      model.lattice = fitLattice(model);
      model.parts = {};
      for (const p of DETACHABLE) {
        const verts = model.chunks.filter((c) => c.part === p).map((c) => c.pos);
        if (verts.length) model.parts[p] = { nodes: partNodes(p, verts) };
      }
    }
    if (model.parts.hood) model.parts.hood = hoodGrid(model.parts.hood);
    model.lattices = { std: model.lattice, fine: refineLattice(model.lattice) };
    model.exhaust = exhaustTips(model);
    model.key = name;
    MODELS[name] = model;
  }));
  return MODELS;
}

// The source meshes do not have named exhaust nodes. These are the exhaust openings
// of the cylindrical pipe islands already baked into the models, in model-local
// coordinates (x = left, y = up, z = forward). Do not add replacement pipe meshes:
// the flames should come out of the geometry the artist already provided. An optional
// fourth through sixth entry is the outlet axis in the same local coordinate system;
// without one, the flame uses the car's rear axis. Models without a clearly identifiable
// pipe return null and use the tail fallback.
const BAKED_EXHAUST = {
  phoenix: [[-0.50243, 0.39602, -2.37717], [0.50434, 0.39777, -2.37717]],
  canyon: [[-0.50338, 0.22956, -2.56915], [0.50339, 0.22956, -2.56915]],
  duke: [[-0.4168, 0.39603, -2.47185], [0.41363, 0.39603, -2.47185]],
  rancher: [[-0.40189, 0.32909, -2.38033], [0.40189, 0.32909, -2.38033]],
  fairheaven: [[-0.39967, 0.27253, -2.32938], [0.40053, 0.27308, -2.32938]],
  illinois: [[-0.5149, 0.33074, -2.51193], [0.5149, 0.33074, -2.51193]],
  kiri: [[-0.39234, 0.32233, -2.10381], [0.39347, 0.32311, -2.10381]],
  maureen: [[-0.15409, 0.47296, -1.9647], [0.15409, 0.47296, -1.9647]],
  negotiator: [[0.39047, 0.28009, -2.08888]],
  riverside: [[0.39006, 0.30599, -2.19512]],
  cheetah: [[-0.49989, 0.2281, -2.10127], [-0.38614, 0.2281, -2.10127], [0.38614, 0.2281, -2.10127], [0.49989, 0.2281, -2.10127]],
  roadster: [[0, 0.3451, -1.8711], [0, 0.4181, -1.8696]],
  // The Interceptor has a pair of bent side pipes on each side. These are the
  // outer mouth rims, with axes following each pipe from its inner end outward
  // and rearward; they are not trunk or bumper fallback positions.
  exterminator: [
    [-0.793044, 0.152026, -0.653334, -0.792566, -0.032583, -0.608915],
    [-0.793044, 0.152918, -0.784625, -0.792566, -0.032583, -0.608915],
    [0.793044, 0.152026, -0.653334, 0.792566, -0.032583, -0.608915],
    [0.793044, 0.152918, -0.784625, 0.792566, -0.032583, -0.608915],
  ],
};
function exhaustTips(model) {
  const tips = BAKED_EXHAUST[model.name];
  return tips ? tips.map(([x, y, z, dx, dy, dz]) => ({ x, y, z, ...(dx === undefined ? {} : { dx, dy, dz }) })) : null;
}

function eachVert(arrs, f) { for (const a of arrs) for (let i = 0; i < a.length; i += 3) f(a[i], a[i + 1], a[i + 2]); }

// Build a node lattice that sits just inside the body shell.
function fitLattice(model) {
  const bodyArr = model.chunks.filter((c) => c.part === 'body').map((c) => c.pos);
  const shellArr = model.chunks.filter((c) => !c.part.startsWith('wheel') && !c.part.startsWith('glass')).map((c) => c.pos);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  eachVert(bodyArr, (x, y, z) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; });
  const L = z1 - z0, W = x1 - x0;
  // roofline profile along the center strip
  const bins = 24, prof = new Array(bins).fill(0);
  eachVert(shellArr, (x, y, z) => {
    if (Math.abs(x) > W * 0.3 || z < z0 || z > z1) return;
    const b = Math.min(bins - 1, Math.max(0, Math.floor(((z - z0) / L) * bins)));
    if (y > prof[b]) prof[b] = y;
  });
  const top = Math.max(...prof);
  const front = Math.max(...prof.slice(Math.floor(bins * 0.8)));
  const rear = Math.max(...prof.slice(0, Math.ceil(bins * 0.2)));
  const ws = model.wheels;
  const r = ws.reduce((s, w) => s + w.r, 0) / ws.length;
  const wy = ws.reduce((s, w) => s + w.y, 0) / ws.length;
  const wx = ws.reduce((s, w) => s + Math.abs(w.x), 0) / ws.length;
  const zF = Math.max(...ws.map((w) => w.z)), zR = Math.min(...ws.map((w) => w.z));
  // keep the box tall enough to stay stiff, even on low cars (nodes may poke slightly out of the skin)
  const floorY = wy + 0.12;
  const beltY = Math.max(floorY + 0.45, Math.min(front, rear) - 0.12);
  const roofY = Math.max(beltY + 0.3, top - 0.1);
  let rz0 = Infinity, rz1 = -Infinity;
  prof.forEach((y, b) => { if (y > top - 0.12) { const z = z0 + ((b + 0.5) / bins) * L; rz0 = Math.min(rz0, z); rz1 = Math.max(rz1, z); } });
  rz0 += 0.1; rz1 -= 0.1;
  if (rz1 - rz0 < 0.6) { const c = (rz0 + rz1) / 2; rz0 = c - 0.3; rz1 = c + 0.3; }
  let roofHW = 0;
  eachVert(shellArr, (x, y) => { if (y > top - 0.15 && Math.abs(x) > roofHW) roofHW = Math.abs(x); });
  roofHW *= 0.8;
  const hw = (W / 2) * 0.8;
  const zs = []; for (let i = 0; i < 5; i++) zs.push(+(z0 + 0.3 + (i / 4) * (L - 0.6)).toFixed(3));
  const roofZ = rz1 - rz0 > 1.4 ? [rz0, (rz0 + rz1) / 2, rz1] : [rz0, rz1];
  return {
    xs: [-hw, 0, hw], ys: [floorY, beltY], zs,
    roof: roofZ.flatMap((z) => [[-roofHW, roofY, z], [roofHW, roofY, z]]),
    wheels: ws.map((w) => [Math.sign(w.x) * wx, wy, w.z > 0 ? zF : zR, w.z > 0, w.corner]),
    wheelR: r,
  };
}

// Fine truss: halve the spacing everywhere (5 x 3 x 9 box + a 3-wide roof grid).
export function refineLattice(L) {
  const mid = (a) => a.flatMap((v, i) => (i < a.length - 1 ? [v, (v + a[i + 1]) / 2] : [v]));
  const roofZ = [...new Set(L.roof.map((r) => r[2]))].sort((a, b) => a - b);
  const roofY = L.roof[0][1], rw = Math.abs(L.roof[0][0]);
  const roof = mid(roofZ).flatMap((z) => [[-rw, roofY, z], [0, roofY + 0.04, z], [rw, roofY, z]]);
  // keep the wheels hung from the same reach as the standard truss
  const reach = Math.hypot(L.xs[2], L.ys[1] - L.ys[0], L.zs[1] - L.zs[0]);
  return { ...L, xs: mid(L.xs), ys: mid(L.ys), zs: mid(L.zs), roof, reach, fine: true };
}

// 4 nodes spanning the panel's face + 1 node set back toward the car (so the set isn't flat).
// Bumpers face along z (set back toward the middle); hood and trunk face up (set back downward).
function partNodes(name, arrs) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  eachVert(arrs, (x, y, z) => { const v = [x, y, z]; for (let k = 0; k < 3; k++) { if (v[k] < mn[k]) mn[k] = v[k]; if (v[k] > mx[k]) mx[k] = v[k]; } });
  const c = [0, 1, 2].map((k) => (mn[k] + mx[k]) / 2), e = [0, 1, 2].map((k) => mx[k] - mn[k]);
  const bumper = name.startsWith('bumper'), door = name.startsWith('door');
  const back = bumper ? 2 : door ? 0 : 1;
  const [a, b] = [0, 1, 2].filter((k) => k !== back);
  const nodes = [];
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) {
    const p = c.slice(); p[a] += sa * e[a] * 0.38; p[b] += sb * e[b] * 0.38; nodes.push(p);
  }
  const inner = c.slice();
  if (bumper) inner[2] -= Math.sign(c[2]) * Math.max(0.3, e[2] * 0.5);
  else if (door) inner[0] -= Math.sign(c[0]) * 0.3;
  else inner[1] = Math.max(0.3, inner[1] - 0.3);
  nodes.push(inner);
  return nodes;
}

// The hood as a 3 x 3 grid that can fold and stay bent: the four corners (nodes 0-3, kept first: the
// hinges and latch use them), the set-back node (4), then the edge midpoints and the centre (5-9).
// Corner k sits at grid (ia, ib) = CORNER[k].
const CORNER = [[0, 0], [0, 2], [2, 0], [2, 2]];
function hoodGrid(pd) {
  if (pd.grid) return pd;
  const C = pd.nodes.slice(0, 4), mid = (a, b) => a.map((v, k) => (v + b[k]) / 2);
  const G = [[C[0], null, C[1]], [null, null, null], [C[2], null, C[3]]];
  G[0][1] = mid(C[0], C[1]); G[2][1] = mid(C[2], C[3]); G[1][0] = mid(C[0], C[2]); G[1][2] = mid(C[1], C[3]);
  G[1][1] = mid(G[1][0], G[1][2]);
  const extra = [[0, 1], [1, 0], [1, 2], [2, 1], [1, 1]];
  const at = [...CORNER, null, ...extra];
  return { ...pd, nodes: [...pd.nodes, ...extra.map(([a, b]) => G[a][b])], grid: at };
}

// Precompute MLS-affine skin weights of positions against rest node positions.
export function skinWeights(pos, restNodes, K = 8) {
  const n = pos.length / 3, N = restNodes.length;
  K = Math.min(K, N);
  const idx = new Uint16Array(n * K), wt = new Float32Array(n * K);
  const d2 = new Float64Array(N), order = new Array(N);
  for (let v = 0; v < n; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    for (let j = 0; j < N; j++) { const p = restNodes[j]; d2[j] = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2; order[j] = j; }
    order.sort((a, b) => d2[a] - d2[b]);
    const sel = order.slice(0, K);
    const om = sel.map((j) => 1 / (d2[j] + 0.05));
    let sw = 0; for (const o of om) sw += o;
    let cx = 0, cy = 0, cz = 0;
    sel.forEach((j, k) => { const p = restNodes[j]; cx += p[0] * om[k]; cy += p[1] * om[k]; cz += p[2] * om[k]; });
    cx /= sw; cy /= sw; cz /= sw;
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const ph = sel.map((j) => { const p = restNodes[j]; return [p[0] - cx, p[1] - cy, p[2] - cz]; });
    ph.forEach((q, k) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a * 3 + b] += om[k] * q[a] * q[b]; });
    for (let a = 0; a < 3; a++) M[a * 4] += 1e-4;
    const Mi = inv3(M);
    const dv = [x - cx, y - cy, z - cz];
    const r = [0, 1, 2].map((b) => dv[0] * Mi[b] + dv[1] * Mi[3 + b] + dv[2] * Mi[6 + b]);
    sel.forEach((j, k) => {
      idx[v * K + k] = j;
      wt[v * K + k] = om[k] / sw + om[k] * (r[0] * ph[k][0] + r[1] * ph[k][1] + r[2] * ph[k][2]);
    });
  }
  return { idx, wt, K };
}

function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const id = 1 / (a * A + b * B + c * C);
  return [A * id, -(b * i - c * h) * id, (b * f - c * e) * id,
          B * id, (a * i - c * g) * id, -(a * f - c * d) * id,
          C * id, -(a * h - b * g) * id, (a * e - b * d) * id];
}

// Deform: write skinned positions into out (Float32Array, n*3)
export function skin(sk, nodes, out) {
  const { idx, wt, K } = sk;
  const n = out.length / 3;
  for (let v = 0, o = 0; v < n; v++, o += K) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < K; k++) {
      const p = nodes[idx[o + k]], w = wt[o + k];
      x += p.x * w; y += p.y * w; z += p.z * w;
    }
    out[v * 3] = x; out[v * 3 + 1] = y; out[v * 3 + 2] = z;
  }
}

// map each vertex to the first vertex at the same position (for smooth recomputed normals)
export function weldMap(pos) {
  const n = pos.length / 3, map = new Int32Array(n), seen = new Map();
  for (let v = 0; v < n; v++) {
    const k = `${Math.round(pos[v * 3] * 1e4)},${Math.round(pos[v * 3 + 1] * 1e4)},${Math.round(pos[v * 3 + 2] * 1e4)}`;
    const f = seen.get(k);
    if (f === undefined) { seen.set(k, v); map[v] = v; } else map[v] = f;
  }
  return map;
}
