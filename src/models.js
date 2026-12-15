// Car models: decoding, fitting a node lattice to each body, and "rigging" (skinning)
// the visual mesh to the soft-body nodes.
//
// Rigging uses moving-least-squares affine weights: each vertex follows the best-fit
// affine motion of its 8 nearest nodes. Because the fit is linear in the node positions,
// the weights are precomputed once, and per frame a vertex is just a weighted sum of nodes.

const b64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };

export const MODELS = {};
export let WHEEL = null;

export const MODEL_INFO = {
  sport: { label: 'Sport' },
  hatch: { label: 'Hatchback' },
  coupe: { label: 'Coupe' },
};

export async function loadModels(url = 'assets/cars.json') {
  const data = typeof url === 'string' ? await (await fetch(url)).json() : url;
  for (const m of data.models) {
    const model = {
      name: m.name,
      pos: new Float32Array(b64(m.pos)),
      cls: new Uint8Array(b64(m.cls)),
      idx: m.idx32 ? new Uint32Array(b64(m.idx)) : new Uint16Array(b64(m.idx)),
      min: m.min, max: m.max,
      wheels: m.wheels,
    };
    model.lattice = fitLattice(model);
    MODELS[m.name] = model;
  }
  const w = data.wheel;
  WHEEL = { pos: new Float32Array(b64(w.pos)), cls: new Uint8Array(b64(w.cls)), idx: new Uint16Array(b64(w.idx)), width: w.width };
  return MODELS;
}

// Build a node lattice that sits just inside the body shell.
function fitLattice(model) {
  const P = model.pos, n = P.length / 3;
  const [x0, , z0] = model.min, [x1, y1, z1] = model.max;
  const L = z1 - z0, W = x1 - x0;
  // roofline profile along the center strip
  const bins = 24, prof = new Array(bins).fill(0);
  for (let i = 0; i < n; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    if (Math.abs(x) > W * 0.3) continue;
    const b = Math.min(bins - 1, Math.max(0, Math.floor(((z - z0) / L) * bins)));
    prof[b] = Math.max(prof[b], y);
  }
  const top = Math.max(...prof);
  const front = Math.max(...prof.slice(Math.floor(bins * 0.8)));
  const rear = Math.max(...prof.slice(0, Math.ceil(bins * 0.2)));
  // wheels: symmetric per axle
  const ws = model.wheels;
  const r = ws.reduce((s, w) => s + w.r, 0) / ws.length;
  const wy = ws.reduce((s, w) => s + w.y, 0) / ws.length;
  const wx = ws.reduce((s, w) => s + Math.abs(w.x), 0) / ws.length;
  const zF = Math.max(...ws.map((w) => w.z)), zR = Math.min(...ws.map((w) => w.z));
  const floorY = wy + 0.14;
  const beltY = Math.max(floorY + 0.32, Math.min(front, rear) - 0.12);
  const roofY = Math.max(beltY + 0.25, top - 0.1);
  // roof span: where the profile is near the top
  let rz0 = Infinity, rz1 = -Infinity;
  prof.forEach((y, b) => { if (y > top - 0.12) { const z = z0 + ((b + 0.5) / bins) * L; rz0 = Math.min(rz0, z); rz1 = Math.max(rz1, z); } });
  rz0 += 0.1; rz1 -= 0.1;
  if (rz1 - rz0 < 0.6) { const c = (rz0 + rz1) / 2; rz0 = c - 0.3; rz1 = c + 0.3; }
  let roofHW = 0;
  for (let i = 0; i < n; i++) if (P[i * 3 + 1] > top - 0.15) roofHW = Math.max(roofHW, Math.abs(P[i * 3]));
  roofHW *= 0.8;
  const hw = (W / 2) * 0.8;
  const zs = []; for (let i = 0; i < 5; i++) zs.push(+(z0 + 0.3 + (i / 4) * (L - 0.6)).toFixed(3));
  const roofZ = rz1 - rz0 > 1.4 ? [rz0, (rz0 + rz1) / 2, rz1] : [rz0, rz1];
  return {
    xs: [-hw, 0, hw], ys: [floorY, beltY], zs,
    roof: roofZ.flatMap((z) => [[-roofHW, roofY, z], [roofHW, roofY, z]]),
    wheels: ws.map((w) => [Math.sign(w.x) * wx, wy, w.z > 0 ? zF : zR, w.z > 0]),
    wheelR: r,
  };
}

// Precompute skin weights for a model against the rest positions of its shell nodes.
export function skinWeights(model, restNodes) {
  if (model.skin) return model.skin;
  const P = model.pos, n = P.length / 3, K = 8;
  const N = restNodes.length;
  const idx = new Uint16Array(n * K), wt = new Float32Array(n * K);
  const d2 = new Float64Array(N), order = new Array(N);
  for (let v = 0; v < n; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    for (let j = 0; j < N; j++) { const p = restNodes[j]; d2[j] = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2; order[j] = j; }
    order.sort((a, b) => d2[a] - d2[b]);
    const sel = order.slice(0, K);
    const om = sel.map((j) => 1 / (d2[j] + 0.05));
    let sw = 0; for (const o of om) sw += o;
    // weighted centroid
    let cx = 0, cy = 0, cz = 0;
    sel.forEach((j, k) => { const p = restNodes[j]; cx += p[0] * om[k]; cy += p[1] * om[k]; cz += p[2] * om[k]; });
    cx /= sw; cy /= sw; cz /= sw;
    // M = sum w * ph ph^T
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const ph = sel.map((j) => { const p = restNodes[j]; return [p[0] - cx, p[1] - cy, p[2] - cz]; });
    ph.forEach((q, k) => { for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a * 3 + b] += om[k] * q[a] * q[b]; });
    for (let a = 0; a < 3; a++) M[a * 4] += 1e-4; // regularize
    const Mi = inv3(M);
    const dv = [x - cx, y - cy, z - cz];
    // row vector r = dv^T Mi
    const r = [0, 1, 2].map((b) => dv[0] * Mi[b] + dv[1] * Mi[3 + b] + dv[2] * Mi[6 + b]);
    sel.forEach((j, k) => {
      idx[v * K + k] = j;
      wt[v * K + k] = om[k] / sw + om[k] * (r[0] * ph[k][0] + r[1] * ph[k][1] + r[2] * ph[k][2]);
    });
  }
  model.skin = { idx, wt, K };
  return model.skin;
}

function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const id = 1 / det;
  return [A * id, -(b * i - c * h) * id, (b * f - c * e) * id,
          B * id, (a * i - c * g) * id, -(a * f - c * d) * id,
          C * id, -(a * h - b * g) * id, (a * e - b * d) * id];
}

// Deform: write skinned positions into out (Float32Array, n*3)
export function skin(model, nodes, out) {
  const { idx, wt, K } = model.skin;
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
