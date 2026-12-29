// Asset tool (run with node; paths inside point at a local working folder: edit them before use).
// GLB vehicle packs -> wirecrash assets/cars/<name>.json + .bin (+ assets/tex/<id>.webp)
// usage: node conv2.mjs <pack|civil> [write]
import fs from 'fs';
import crypto from 'crypto';
import { execFileSync } from 'child_process';

const PACK = process.argv[2], WRITE = process.argv[3] === 'write';
const OUT = '/home/user/wirecrash/assets/';
const SC = '/tmp/claude-0/s/861792372740/scratchpad/';
const CFG = {
  pack: {
    file: SC + 'sf/dl/pack/model.glb',
    // vehicle -> game name, real length (m), flip (front is the other way)
    cars: {
      'Compact': ['compact', 3.9], 'Coupe': ['coupe', 4.4], 'Hatchback': ['hatchback', 4.1], 'minivan': ['minivan', 4.8],
      'Offroad': ['offroad', 4.3], 'Pickup': ['pickup', 5.2], 'Sedan': ['sedan', 4.7], 'Sport': ['sport', 4.4], 'SUV': ['suv', 4.8], 'Wagon': ['wagon', 4.7],
    },
    group: (name) => { const m = name.match(/^(.*?) [Bb]ody_/); return m ? m[1] : null; },
    wheelPrims: true,
  },
  civil: {
    file: SC + 'sf/dl/civil/model.glb',
    cars: {
      ambulance: ['ambulance', 6.0], citybus: ['citybus', 11.5], fire_truck: ['firetruck', 9.0], garbage_truck: ['garbagetruck', 8.5],
      police_sedan: ['police', 4.9], rdservtruck: ['servicetruck', 6.5], school_bus: ['schoolbus', 10.5], taxi: ['taxi', 4.9], towtruck: ['towtruck', 6.5], postvan: ['postvan', 5.2],
    },
    group: (name) => { for (const k of ['ambulance', 'citybus', 'fire_truck', 'garbage_truck', 'police_sedan', 'rdservtruck', 'school_bus', 'taxi', 'towtruck', 'postvan']) if (name.startsWith(k + '_')) return k; return null; },
    wheelPrims: false,
  },
  xj: {
    file: SC + 'sf/dl/xj/model.glb',
    cars: { xj: ['panthera', 4.93] },
    group: () => 'xj',
    wheelMats: /^(tyre|rims|caliper|disk)$/i,
  },
}[PACK];
const FLIP = JSON.parse(process.env.FLIP || '{}');

// ---- GLB ----
const b = fs.readFileSync(CFG.file);
const jl = b.readUInt32LE(12), J = JSON.parse(b.slice(20, 20 + jl).toString());
const bin = b.slice(20 + jl + 8);
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function acc(i) {
  const a = J.accessors[i], bv = J.bufferViews[a.bufferView], n = NC[a.type];
  const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array, 5122: Int16Array, 5120: Int8Array }[a.componentType];
  const off = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || n * T.BYTES_PER_ELEMENT;
  const out = new Float64Array(a.count * n);
  const dv = new DataView(bin.buffer, bin.byteOffset);
  const get = { 5126: (o) => dv.getFloat32(o, true), 5125: (o) => dv.getUint32(o, true), 5123: (o) => dv.getUint16(o, true), 5121: (o) => dv.getUint8(o), 5122: (o) => dv.getInt16(o, true), 5120: (o) => dv.getInt8(o) }[a.componentType];
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[k * n + c] = get(off + k * stride + c * T.BYTES_PER_ELEMENT);
  if (a.normalized) { const m = { 5121: 255, 5123: 65535, 5120: 127, 5122: 32767 }[a.componentType]; for (let k = 0; k < out.length; k++) out[k] /= m; }
  return out;
}
const mul = (A, B) => { const C = new Array(16).fill(0); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) C[c * 4 + r] += A[k * 4 + r] * B[c * 4 + k]; return C; };
function local(n) {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], [tx, ty, tz] = n.translation || [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
}
const prims = [];
function walk(i, M) {
  const n = J.nodes[i], W = mul(M, local(n));
  if (n.mesh != null) J.meshes[n.mesh].primitives.forEach((p) => {
    const P = acc(p.attributes.POSITION), N = p.attributes.NORMAL != null ? acc(p.attributes.NORMAL) : null, U = p.attributes.TEXCOORD_0 != null ? acc(p.attributes.TEXCOORD_0) : new Float64Array(P.length / 3 * 2);
    const I = p.indices != null ? acc(p.indices) : Float64Array.from({ length: P.length / 3 }, (_, k) => k);
    const pos = new Float64Array(P.length), nrm = new Float64Array(P.length);
    for (let k = 0; k < P.length; k += 3) for (let r = 0; r < 3; r++) {
      pos[k + r] = W[r] * P[k] + W[4 + r] * P[k + 1] + W[8 + r] * P[k + 2] + W[12 + r];
      if (N) nrm[k + r] = W[r] * N[k] + W[4 + r] * N[k + 1] + W[8 + r] * N[k + 2];
    }
    for (let k = 0; k < nrm.length; k += 3) { const l = Math.hypot(nrm[k], nrm[k + 1], nrm[k + 2]) || 1; nrm[k] /= l; nrm[k + 1] /= l; nrm[k + 2] /= l; }
    const det = W[0] * (W[5] * W[10] - W[9] * W[6]) - W[4] * (W[1] * W[10] - W[9] * W[2]) + W[8] * (W[1] * W[6] - W[5] * W[2]);
    const idx = Array.from(I);
    if (det < 0) for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; }
    prims.push({ name: n.name || '', mat: p.material, pos, nrm, uv: Array.from(U), idx, hasN: !!N });
  });
  (n.children || []).forEach((c) => walk(c, W));
}
J.scenes[J.scene || 0].nodes.forEach((i) => walk(i, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
const bbox = (pos) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let k = 0; k < pos.length; k += 3) for (let r = 0; r < 3; r++) { mn[r] = Math.min(mn[r], pos[k + r]); mx[r] = Math.max(mx[r], pos[k + r]); } return { mn, mx, c: mn.map((v, r) => (v + mx[r]) / 2), e: mn.map((v, r) => mx[r] - v) }; };
for (const p of prims) p.bb = bbox(p.pos);
for (let i = prims.length - 1; i >= 0; i--) if (prims[i].idx.length <= 6 && Math.max(...prims[i].bb.e) > 8) prims.splice(i, 1); // shadow planes

// ---- vehicles ----
const veh = {};
for (const p of prims) { const g = CFG.group(p.name); if (g && CFG.cars[g]) (veh[g] = veh[g] || { prims: [] }).prims.push(p); }
for (const [g, V] of Object.entries(veh)) V.bb = bbox(Float64Array.from(V.prims.flatMap((p) => Array.from(p.pos))));
if (process.env.BB) for (const p of prims) console.log("prim", p.name, (J.materials[p.mat]||{}).name, p.idx.length / 3, p.bb.e.map(v => v.toFixed(2)).join(" "), "c", p.bb.c.map(v => v.toFixed(2)).join(" "));
// loose prims (wheels): into the vehicle whose box holds their centre
for (const p of prims) {
  if (CFG.group(p.name)) continue;
  for (const V of Object.values(veh)) { const { mn, mx } = V.bb; if (p.bb.c.every((v, r) => v > mn[r] - 0.05 * V.bb.e[r] && v < mx[r] + 0.05 * V.bb.e[r])) { V.prims.push(p); p.loose = true; break; } }
}

// straighten each vehicle: its long axis (from the spread of its vertices) onto +x
for (const V of Object.values(veh)) {
  let sx = 0, sz = 0, n = 0;
  for (const p of V.prims) for (let k = 0; k < p.pos.length; k += 3) { sx += p.pos[k]; sz += p.pos[k + 2]; n++; }
  const cx = sx / n, cz = sz / n;
  let xx = 0, zz = 0, xz = 0;
  for (const p of V.prims) for (let k = 0; k < p.pos.length; k += 3) { const dx = p.pos[k] - cx, dz = p.pos[k + 2] - cz; xx += dx * dx; zz += dz * dz; xz += dx * dz; }
  const th = 0.5 * Math.atan2(2 * xz, xx - zz);
  // snap to a whole degree: these are laid out by hand at round angles
  const t = -th, c = Math.cos(t), s2 = Math.sin(t);
  for (const p of V.prims) {
    for (const arr of [p.pos, p.nrm]) for (let k = 0; k < arr.length; k += 3) {
      const ox = arr === p.pos ? cx : 0, oz = arr === p.pos ? cz : 0;
      const dx = arr[k] - ox, dz = arr[k + 2] - oz;
      arr[k] = ox + dx * c - dz * s2; arr[k + 2] = oz + dx * s2 + dz * c;
    }
    p.bb = bbox(p.pos);
  }
  V.bb = bbox(Float64Array.from(V.prims.flatMap((p) => Array.from(p.pos))));
  V.angle = th * 180 / Math.PI;
}

// split a prim into connected pieces (welding by position)
function pieces(p) {
  const n = p.pos.length / 3, par = Int32Array.from({ length: n }, (_, i) => i);
  const root = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const key = new Map();
  for (let v = 0; v < n; v++) { const k = `${Math.round(p.pos[v * 3] * 2000)},${Math.round(p.pos[v * 3 + 1] * 2000)},${Math.round(p.pos[v * 3 + 2] * 2000)}`; const o = key.get(k); if (o === undefined) key.set(k, v); else par[root(v)] = root(o); }
  for (let t = 0; t < p.idx.length; t += 3) { const a = root(p.idx[t]); par[root(p.idx[t + 1])] = a; par[root(p.idx[t + 2])] = a; }
  const groups = new Map();
  for (let t = 0; t < p.idx.length; t += 3) { const r = root(p.idx[t]); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
  return [...groups.values()].map((tris) => {
    const vs = new Set(); for (const t of tris) { vs.add(p.idx[t]); vs.add(p.idx[t + 1]); vs.add(p.idx[t + 2]); }
    const pts = []; for (const v of vs) pts.push(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]);
    return { tris, bb: bbox(pts) };
  });
}
const subPrim = (p, tris) => ({ ...p, idx: tris.flatMap((t) => [p.idx[t], p.idx[t + 1], p.idx[t + 2]]) });

const results = [];
for (const [g, V] of Object.entries(veh)) {
  const [name, realLen] = CFG.cars[g];
  const { bb } = V;
  // up is +y (glTF); the long horizontal axis is forward
  const longX = bb.e[0] > bb.e[2];
  const sgn = FLIP[name] ? -1 : 1;
  const fwd = longX ? [sgn, 0, 0] : [0, 0, sgn];
  const left = [fwd[2], 0, -fwd[0]]; // up x fwd
  const scale = realLen / Math.max(bb.e[0], bb.e[2]);
  // wheels
  let wheelParts = [];
  const body = [];
  if (CFG.wheelMats) {
    for (const p of V.prims) {
      if (!CFG.wheelMats.test((J.materials[p.mat] || {}).name || '')) { body.push(p); continue; }
      for (const q of pieces(p)) wheelParts.push({ p: subPrim(p, q.tris), bb: q.bb });
    }
  } else if (CFG.wheelPrims) {
    for (const p of V.prims) { if (/^Wheel_/i.test(p.name) && p.loose) { if (p.idx.length / 3 > 100) wheelParts.push({ p, bb: p.bb }); } else if (!p.loose || !/^Wheel_/i.test(p.name)) body.push(p); }
  } else {
    const H = bb.e[1], latE = longX ? 2 : 0, longE = longX ? 0 : 2;
    for (const p of V.prims) {
      const ps = pieces(p), keep = [], wh = [];
      for (const q of ps) {
        const e = q.bb.e;
        if (process.env.DBG === name && q.bb.mn[1] < bb.mn[1] + 0.3 * H && e[1] > 0.05 * H) console.log("piece", e.map(v => (v * (CFG.cars[g][1] / bb.e[0])).toFixed(2)).join(" "), "c", q.bb.c.map(v => v.toFixed(1)).join(","), "minY+", ((q.bb.mn[1] - bb.mn[1]) / H).toFixed(2), "tris", q.tris.length);
        const round = e[1] > 0.06 * H && e[1] < 0.5 * H && Math.abs(e[longE] / e[1] - 1) < 0.25 && e[latE] < 0.95 * e[1] && q.bb.mn[1] < bb.mn[1] + 0.04 * H;
        (round ? wh : keep).push(q);
      }
      if (keep.length) body.push(subPrim(p, keep.flatMap((q) => q.tris)));
      for (const q of wh) wheelParts.push({ p: subPrim(p, q.tris), bb: q.bb });
    }
  }
  // group wheel pieces into wheels (same hub), then keep the front-most and rear-most axle on each side
  const wheels = [];
  for (const w of wheelParts) {
    const hit = wheels.find((h) => Math.hypot(h.c[0] - w.bb.c[0], h.c[2] - w.bb.c[2]) < h.r * 0.8 && Math.abs(h.c[1] - w.bb.c[1]) < h.r * 0.8);
    if (hit) { hit.parts.push(w); const pts = hit.parts.flatMap((q) => [...q.bb.mn, ...q.bb.mx]); const B = bbox(pts); hit.c = B.c; hit.r = B.e[1] / 2; hit.e = B.e; }
    else wheels.push({ parts: [w], c: w.bb.c.slice(), r: w.bb.e[1] / 2, e: w.bb.e.slice() });
  }
  const along = (c) => (c[0] - bb.c[0]) * fwd[0] + (c[2] - bb.c[2]) * fwd[2];
  const side = (c) => (c[0] - bb.c[0]) * left[0] + (c[2] - bb.c[2]) * left[2];
  const pick = [];
  for (const s of [1, -1]) {
    const mine = wheels.filter((w) => Math.sign(side(w.c)) === s).sort((a, b2) => along(b2.c) - along(a.c));
    if (mine.length < 2) continue;
    pick.push([mine[0], s > 0 ? 'FL' : 'FR'], [mine[mine.length - 1], s > 0 ? 'RL' : 'RR']);
    for (const w of mine.slice(1, -1)) body.push(...w.parts.map((q) => q.p)); // middle axles stay on the body
  }
  for (const w of wheels) if (!pick.some(([q]) => q === w) && !body.some(() => false)) { if (!wheels.filter((x) => Math.sign(side(x.c)) === Math.sign(side(w.c))).slice(1, -1).includes(w)) body.push(...w.parts.map((q) => q.p)); }
  const groundY = Math.min(...pick.map(([w]) => w.c[1] - w.r), bb.mn[1]);
  const toM = (x, y, z) => { const dx = x - bb.c[0], dz = z - bb.c[2]; return [(dx * left[0] + dz * left[2]) * scale, (y - groundY) * scale, (dx * fwd[0] + dz * fwd[2]) * scale]; };
  const toN = (x, y, z) => [x * left[0] + z * left[2], y, x * fwd[0] + z * fwd[2]];
  results.push({ g, name, V, body, pick, toM, toN, scale, nWheels: wheels.length });
  console.log(name.padEnd(13), 'len', (Math.max(bb.e[0], bb.e[2]) * scale).toFixed(2), 'h', (bb.e[1] * scale).toFixed(2), 'w', (Math.min(bb.e[0], bb.e[2]) * scale).toFixed(2), 'wheels found', wheels.length, 'picked', pick.map(([w, c]) => c + '@' + toM(...w.c).map((v) => v.toFixed(2)).join(',') + ' r' + (w.r * scale).toFixed(2)).join(' '), 'tris', V.prims.reduce((s, p) => s + p.idx.length / 3, 0));
}

// ---- side-view sheet (to check which way is front) ----
if (!WRITE) {
  const W = 360, Hh = 160, cols = 4, rows = Math.ceil(results.length / cols);
  const lines = [];
  results.forEach((R, k) => {
    const ox = (k % cols) * W, oy = Math.floor(k / cols) * Hh;
    const s = 300 / 12 * (PACK === 'civil' ? 1 : 2.4);
    const seg = [];
    for (const p of R.body.concat(R.pick.flatMap(([w]) => w.parts.map((q) => q.p)))) {
      const mat = J.materials[p.mat] || {}, mn = (mat.name || '').toLowerCase();
      const col = /glass/.test(mn) ? 'blue' : /optic/.test(mn) ? 'orange' : /wheel|wheek/.test(mn) ? 'black' : 'gray';
      for (let t = 0; t < p.idx.length; t += 3 * 4) {
        const a = R.toM(p.pos[p.idx[t] * 3], p.pos[p.idx[t] * 3 + 1], p.pos[p.idx[t] * 3 + 2]);
        const c = R.toM(p.pos[p.idx[t + 1] * 3], p.pos[p.idx[t + 1] * 3 + 1], p.pos[p.idx[t + 1] * 3 + 2]);
        seg.push(`${col} ${ox + W / 2 + a[2] * s} ${oy + Hh - 20 - a[1] * s} ${ox + W / 2 + c[2] * s} ${oy + Hh - 20 - c[1] * s}`);
      }
    }
    lines.push(`T ${ox + 5} ${oy + 15} ${R.name} (front ->)`, ...seg);
  });
  fs.writeFileSync(SC + 'sheet.txt', `${W * cols} ${Hh * rows}\n` + lines.join('\n'));
  execFileSync('python3', ['-c', `
from PIL import Image, ImageDraw
L=open('${SC}sheet.txt').read().split('\\n'); w,h=map(int,L[0].split()); im=Image.new('RGB',(w,h),'white'); d=ImageDraw.Draw(im)
for l in L[1:]:
    p=l.split(' ')
    if p[0]=='T': d.text((float(p[1]),float(p[2])),' '.join(p[3:]),fill='red')
    else: d.line([float(v) for v in p[1:5]],fill=p[0],width=1)
im.save('${SC}sheet-${PACK}.png')`]);
  console.log('sheet written');
  process.exit(0);
}

// ---- write ----
const texIds = new Map();
function texture(ti) {
  if (texIds.has(ti)) return texIds.get(ti);
  const img = J.images[J.textures[ti].source], bv = J.bufferViews[img.bufferView];
  const bytes = bin.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  const id = 'c' + crypto.createHash('md5').update(bytes).digest('hex').slice(0, 7);
  const src = SC + 'tex_' + id + (img.mimeType === 'image/png' ? '.png' : '.jpg');
  fs.writeFileSync(src, bytes);
  execFileSync('python3', ['-c', `
from PIL import Image
im=Image.open('${src}'); im=im.convert('RGBA' if im.mode in ('RGBA','LA','P') else 'RGB')
if max(im.size)>1024: im.thumbnail((1024,1024))
im.save('${OUT}tex/${id}.webp','WEBP',quality=86,method=6)`]);
  texIds.set(ti, id);
  return id;
}
const hex = (f) => '#' + f.slice(0, 3).map((v) => Math.round(Math.min(1, v) ** (1 / 2.2) * 255).toString(16).padStart(2, '0')).join('');
for (const R of results) {
  const matMap = new Map(), materials = [];
  const matOf = (mi) => {
    if (matMap.has(mi)) return matMap.get(mi);
    const m = J.materials[mi] || { name: 'none' }, pb = m.pbrMetallicRoughness || {};
    const f = pb.baseColorFactor || [1, 1, 1, 1];
    const glass = /glass/i.test(m.name);
    const d = { name: m.name, paint: false, map: pb.baseColorTexture ? texture(pb.baseColorTexture.index) : null, color: hex(f),
      transparent: m.alphaMode === 'BLEND' || m.alphaMode === 'MASK', opacity: m.alphaMode === 'BLEND' ? (glass ? Math.max(0.55, f[3]) : 0.995) : 1,
      metal: pb.metallicFactor ?? 0.3, rough: pb.roughnessFactor ?? 0.6 };
    if (m.alphaMode === 'MASK') d.opacity = 1; // alpha-tested
    if (glass && !d.map && f[3] < 1) d.color = '#1a2026';
    matMap.set(mi, materials.length); materials.push(d); return matMap.get(mi);
  };
  const chunks = [];
  const add = (part, p, center = null) => {
    // compact the vertices this triangle set uses
    const used = new Map(), pos = [], nrm = [], uv = [], idx = [];
    for (const v of p.idx) {
      if (!used.has(v)) {
        used.set(v, used.size);
        let q = R.toM(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]);
        if (center) q = [q[0] - center[0], q[1] - center[1], q[2] - center[2]];
        pos.push(...q); nrm.push(...R.toN(p.nrm[v * 3], p.nrm[v * 3 + 1], p.nrm[v * 3 + 2])); uv.push(p.uv[v * 2], p.uv[v * 2 + 1]);
      }
      idx.push(used.get(v));
    }
    if (!p.hasN) { // flat-ish normals from faces
      nrm.fill(0);
      for (let t = 0; t < idx.length; t += 3) { const [a, b2, c] = [idx[t], idx[t + 1], idx[t + 2]].map((i) => pos.slice(i * 3, i * 3 + 3)); const u = [b2[0] - a[0], b2[1] - a[1], b2[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]; const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; for (const i of [idx[t], idx[t + 1], idx[t + 2]]) for (let r = 0; r < 3; r++) nrm[i * 3 + r] += n[r]; }
      for (let k = 0; k < nrm.length; k += 3) { const l = Math.hypot(nrm[k], nrm[k + 1], nrm[k + 2]) || 1; nrm[k] /= l; nrm[k + 1] /= l; nrm[k + 2] /= l; }
    }
    chunks.push({ part, mat: matOf(p.mat), pos, nrm, uv, idx });
  };
  // body and glass (glass split into windows by which way each piece faces)
  for (const p of R.body) {
    const m = J.materials[p.mat] || {};
    if (!/glass/i.test(m.name || '')) { add('body', p); continue; }
    const by = {};
    for (const q of pieces(p)) {
      let nx = 0, nz = 0;
      for (const t of q.tris) for (const v of [p.idx[t]]) { const n = R.toN(p.nrm[v * 3], p.nrm[v * 3 + 1], p.nrm[v * 3 + 2]); nx += n[0]; nz += n[2]; }
      const c = R.toM(...q.bb.c);
      const part = Math.abs(nz) > Math.abs(nx) ? (c[2] > 0 ? 'glass:front' : 'glass:rear') : 'glass:side';
      (by[part] = by[part] || []).push(...q.tris);
    }
    for (const [part, tris] of Object.entries(by)) add(part, subPrim(p, tris));
  }
  const wheels = [];
  for (const [w, corner] of R.pick) {
    const c = R.toM(...w.c), r = w.r * R.scale;
    // one chunk per wheel (the renderer draws one): the wheel's biggest material
    const parts = w.parts.map((q) => q.p);
    const byMat = new Map(); for (const p of parts) byMat.set(p.mat, (byMat.get(p.mat) || []).concat([p]));
    for (const main of [...byMat.values()]) {
    const merged = { ...main[0], pos: Float64Array.from(main.flatMap((p) => Array.from(p.pos))), nrm: Float64Array.from(main.flatMap((p) => Array.from(p.nrm))), uv: main.flatMap((p) => p.uv), idx: [] };
    let base = 0; for (const p of main) { merged.idx.push(...p.idx.map((i) => i + base)); base += p.pos.length / 3; }
    add('wheel:' + corner, merged, c);
    }
    wheels.push({ corner, x: +c[0].toFixed(3), y: +c[1].toFixed(3), z: +c[2].toFixed(3), r: +r.toFixed(3), w: +(w.e[R.V.bb.e[0] > R.V.bb.e[2] ? 2 : 0] * R.scale).toFixed(3) });
  }
  // ---- cut the hood, trunk and bumpers out of the body, so they dent apart and tear off ----
  {
    const ext = (part, k, f) => { let v = f === 'max' ? -Infinity : Infinity; for (const c of chunks) if (c.part === part) for (let i = k; i < c.pos.length; i += 3) v = Math[f](v, c.pos[i]); return v; };
    const z1 = ext('body', 2, 'max'), z0 = ext('body', 2, 'min'), x1 = ext('body', 0, 'max');
    const wsF = ext('glass:front', 2, 'max'), rgR = ext('glass:rear', 2, 'min');
    const BZ = Math.min(0.32, (z1 - z0) * 0.07);
    const tri = (c, t) => { const P = [0, 1, 2].map((j) => c.pos.slice(c.idx[t + j] * 3, c.idx[t + j] * 3 + 3)); const u = [0, 1, 2].map((k) => P[1][k] - P[0][k]), w = [0, 1, 2].map((k) => P[2][k] - P[0][k]); const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; const l = Math.hypot(...n) || 1; return { c: [0, 1, 2].map((k) => (P[0][k] + P[1][k] + P[2][k]) / 3), ny: Math.abs(n[1] / l), nx: Math.abs(n[0] / l) }; };
    // top of the body over a stretch of z
    const topIn = (za, zb) => { let y = 0; for (const c of chunks) if (c.part === 'body') for (let i = 0; i < c.pos.length; i += 3) if (c.pos[i + 2] > za && c.pos[i + 2] < zb && Math.abs(c.pos[i]) < x1 * 0.5) y = Math.max(y, c.pos[i + 1]); return y; };
    const hoodTop = isFinite(wsF) ? topIn(wsF, z1 - BZ) : 0, deckTop = isFinite(rgR) ? topIn(z0 + BZ, rgR) : 0;
    // front doors: the side panel (and its window) behind the front wheel arch
    const wF = wheels.find((w) => w.corner === 'FL'), wR = wheels.find((w) => w.corner === 'RL');
    const noDoors = ['citybus', 'schoolbus', 'firetruck', 'garbagetruck'].includes(R.name);
    const dz1 = wF ? wF.z - wF.r - 0.1 : 0, span = wF && wR ? dz1 - (wR.z + wR.r + 0.1) : 0;
    const dz0 = dz1 - Math.min(1.25, span * 0.55);
    const sill = wF ? wF.y - wF.r * 0.35 : 0;
    const door = (sgn) => (true || noDoors || span < 1.2) ? null : (q, glass) => Math.sign(q.c[0]) === sgn && q.c[2] > dz0 && q.c[2] < dz1 && q.c[1] > sill &&
      (glass ? Math.abs(q.c[0]) > x1 * 0.55 && q.nx > 0.35 : q.nx > 0.5 && Math.abs(q.c[0]) > x1 * 0.6);
    const want = {
      hood: isFinite(wsF) && z1 - BZ - wsF > 0.45 ? (q) => q.c[2] > wsF - 0.02 && q.c[2] < z1 - BZ && q.c[1] > hoodTop - 0.14 && q.ny > 0.55 && Math.abs(q.c[0]) < x1 - 0.06 : null,
      trunk: isFinite(rgR) && rgR - z0 - BZ > 0.4 ? (q) => q.c[2] < rgR + 0.02 && q.c[2] > z0 + BZ && q.c[1] > deckTop - 0.14 && q.ny > 0.55 && Math.abs(q.c[0]) < x1 - 0.06 : null,
      bumperF: (q) => q.c[2] > z1 - BZ && q.c[1] > 0.1 && q.c[1] < Math.max(0.75, (hoodTop || 1.2) - 0.08),
      bumperR: (q) => q.c[2] < z0 + BZ && q.c[1] > 0.1 && q.c[1] < Math.max(0.75, (deckTop || 1.2) - 0.08),
      doorL: door(1),
      doorR: door(-1),
    };
    const out = [];
    for (const c of chunks) {
      const glass = c.part === 'glass:side';
      if (c.part !== 'body' && !glass) { out.push(c); continue; }
      const by = { [c.part]: [] };
      for (let t = 0; t < c.idx.length; t += 3) {
        const q = tri(c, t);
        const part = glass ? (['doorL', 'doorR'].find((k) => want[k] && want[k](q, true)) || c.part)
          : Object.keys(want).find((k) => want[k] && want[k](q)) || 'body';
        (by[part] = by[part] || []).push(c.idx[t], c.idx[t + 1], c.idx[t + 2]);
      }
      for (const [part, idx] of Object.entries(by)) {
        if (!idx.length) continue;
        // compact
        const map = new Map(), pos = [], nrm = [], uv = [], ni = [];
        for (const v of idx) { if (!map.has(v)) { map.set(v, map.size); pos.push(...c.pos.slice(v * 3, v * 3 + 3)); nrm.push(...c.nrm.slice(v * 3, v * 3 + 3)); uv.push(...c.uv.slice(v * 2, v * 2 + 2)); } ni.push(map.get(v)); }
        out.push({ ...c, part, pos, nrm, uv, idx: ni, orig: c.part });
      }
    }
    // drop a part that came out as a few stray triangles
    const tris = {}; for (const c of out) tris[c.part] = (tris[c.part] || 0) + c.idx.length / 3;
    for (const c of out) if (want[c.part] !== undefined && tris[c.part] < 40) c.part = c.orig || 'body';
    chunks.length = 0; chunks.push(...out);
    // a dark inner panel behind each part, set in a little: hidden while it's on, seen through the hole once it's off
    const cav = materials.length;
    materials.push({ name: 'cavity', paint: false, map: null, color: '#1c1d20', transparent: false, opacity: 1, metal: 0.1, rough: 0.95 });
    for (const c of out.slice()) {
      if (!want[c.part] || c.idx.length / 3 < 40 || /glass/i.test(materials[c.mat].name)) continue;
      const pos = c.pos.map((v, i) => v - c.nrm[i] * 0.05);
      chunks.push({ part: 'body', mat: cav, pos, nrm: c.nrm.slice(), uv: new Array(c.uv.length).fill(0), idx: c.idx.slice() });
    }
    R.cut = Object.keys(want).filter((k) => tris[k] >= 40).map((k) => k + ':' + tris[k]).join(' ');
  }
  // binary
  const bufs = []; let off = 0;
  const put = (ta) => { const pad = (4 - (off % 4)) % 4; if (pad) { bufs.push(Buffer.alloc(pad)); off += pad; } const o = off; const bb2 = Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength); bufs.push(bb2); off += bb2.length; return o; };
  const head = chunks.map((c) => {
    const verts = c.pos.length / 3, tris = c.idx.length / 3, big = verts > 65535;
    return { part: c.part, mat: c.mat, verts, tris, pos: put(Float32Array.from(c.pos)), uv: put(Float32Array.from(c.uv)), idx: put(big ? Uint32Array.from(c.idx) : Uint16Array.from(c.idx)), idx32: big, nrm: put(Int8Array.from(c.nrm.map((v) => Math.round(v * 127)))) };
  });
  fs.writeFileSync(OUT + `cars/${R.name}.bin`, Buffer.concat(bufs));
  fs.writeFileSync(OUT + `cars/${R.name}.json`, JSON.stringify({ name: R.name, materials, chunks: head, wheels }));
  console.log('wrote', R.name, R.cut, chunks.length, 'chunks', chunks.reduce((s, c) => s + c.idx.length / 3, 0), 'tris', (off / 1024).toFixed(0) + 'KB', 'parts', [...new Set(chunks.map((c) => c.part))].join(' '));
}
