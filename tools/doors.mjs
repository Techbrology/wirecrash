// Asset tool (run with node; paths inside point at a local working folder: edit them before use).
// Post-process car assets: cut front doors (if the car has none) and give every door an inside face.
// usage: node doors.mjs <name>...
import fs from 'fs';
const DIR = '/home/user/wirecrash/assets/cars/';
const NO_DOORS = new Set(['citybus', 'schoolbus', 'firetruck', 'garbagetruck']);

function load(name) {
  const H = JSON.parse(fs.readFileSync(DIR + name + '.json'));
  const B = fs.readFileSync(DIR + name + '.bin');
  const ab = B.buffer.slice(B.byteOffset, B.byteOffset + B.length);
  const chunks = H.chunks.map((c) => ({
    part: c.part, mat: c.mat,
    pos: Array.from(new Float32Array(ab, c.pos, c.verts * 3)),
    uv: Array.from(new Float32Array(ab, c.uv, c.verts * 2)),
    idx: Array.from(c.idx32 ? new Uint32Array(ab, c.idx, c.tris * 3) : new Uint16Array(ab, c.idx, c.tris * 3)),
    nrm: Array.from(new Int8Array(ab, c.nrm, c.verts * 3), (v) => v / 127),
  }));
  return { H, chunks };
}
function save(name, H, chunks) {
  const bufs = []; let off = 0;
  const put = (ta) => { const pad = (4 - (off % 4)) % 4; if (pad) { bufs.push(Buffer.alloc(pad)); off += pad; } const o = off; const b = Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength); bufs.push(b); off += b.length; return o; };
  H.chunks = chunks.map((c) => {
    const verts = c.pos.length / 3, big = verts > 65535;
    return { part: c.part, mat: c.mat, verts, tris: c.idx.length / 3, pos: put(Float32Array.from(c.pos)), uv: put(Float32Array.from(c.uv)), idx: put(big ? Uint32Array.from(c.idx) : Uint16Array.from(c.idx)), idx32: big, nrm: put(Int8Array.from(c.nrm.map((v) => Math.round(Math.max(-1, Math.min(1, v)) * 127)))) };
  });
  fs.writeFileSync(DIR + name + '.bin', Buffer.concat(bufs));
  fs.writeFileSync(DIR + name + '.json', JSON.stringify(H));
  return off;
}
function split(c, pick) { // -> { part: chunk } using pick(triangle) -> part name
  const by = {};
  for (let t = 0; t < c.idx.length; t += 3) {
    const v = [c.idx[t], c.idx[t + 1], c.idx[t + 2]];
    const cen = [0, 1, 2].map((k) => (c.pos[v[0] * 3 + k] + c.pos[v[1] * 3 + k] + c.pos[v[2] * 3 + k]) / 3);
    const nx = (c.nrm[v[0] * 3] + c.nrm[v[1] * 3] + c.nrm[v[2] * 3]) / 3;
    const part = pick({ c: cen, out: nx * Math.sign(cen[0]) });
    (by[part] = by[part] || []).push(...v);
  }
  const res = {};
  for (const [part, idx] of Object.entries(by)) {
    const map = new Map(), pos = [], nrm = [], uv = [], ni = [];
    for (const v of idx) { if (!map.has(v)) { map.set(v, map.size); pos.push(...c.pos.slice(v * 3, v * 3 + 3)); nrm.push(...c.nrm.slice(v * 3, v * 3 + 3)); uv.push(...c.uv.slice(v * 2, v * 2 + 2)); } ni.push(map.get(v)); }
    res[part] = { ...c, part, pos, nrm, uv, idx: ni };
  }
  return res;
}

// cut every triangle that crosses the plane (axis k = v) into pieces that don't, so a part gets a clean edge
function slice(c, k, v) {
  const pos = c.pos.slice(), nrm = c.nrm.slice(), uv = c.uv.slice(), idx = [];
  const lerp = (a, b, t) => {
    for (let j = 0; j < 3; j++) { pos.push(pos[a * 3 + j] + (pos[b * 3 + j] - pos[a * 3 + j]) * t); nrm.push(nrm[a * 3 + j] + (nrm[b * 3 + j] - nrm[a * 3 + j]) * t); }
    for (let j = 0; j < 2; j++) uv.push(uv[a * 2 + j] + (uv[b * 2 + j] - uv[a * 2 + j]) * t);
    return pos.length / 3 - 1;
  };
  for (let t = 0; t < c.idx.length; t += 3) {
    const T = [c.idx[t], c.idx[t + 1], c.idx[t + 2]], d = T.map((i) => pos[i * 3 + k] - v);
    const sg = d.map((x) => (x > 1e-5 ? 1 : x < -1e-5 ? -1 : 0));
    if (!(sg.includes(1) && sg.includes(-1))) { idx.push(...T); continue; }
    // rotate so the lone vertex (the one on its own side) comes first, keeping the winding
    let r = [0, 1, 2].find((i) => sg[i] !== 0 && sg[(i + 1) % 3] !== sg[i] && sg[(i + 2) % 3] !== sg[i]);
    if (r === undefined) { // one vertex on the plane: split in two through it
      const z = sg.indexOf(0), a = (z + 1) % 3, b = (z + 2) % 3;
      const m = lerp(T[a], T[b], d[a] / (d[a] - d[b]));
      idx.push(T[z], T[a], m, T[z], m, T[b]);
      continue;
    }
    const A = T[r], B = T[(r + 1) % 3], C = T[(r + 2) % 3], dA = d[r], dB = d[(r + 1) % 3], dC = d[(r + 2) % 3];
    const ab = lerp(A, B, dA / (dA - dB)), ac = lerp(A, C, dA / (dA - dC));
    idx.push(A, ab, ac, ab, B, C, ab, C, ac);
  }
  return { ...c, pos, nrm, uv, idx };
}

for (const name of process.argv.slice(2)) {
  const { H, chunks } = load(name);
  const mats = H.materials;
  const log = [];
  let out = chunks;
  if (!chunks.some((c) => c.part.startsWith('door')) && !NO_DOORS.has(name)) {
    let x1 = 0; for (const c of chunks) if (c.part === 'body') for (let i = 0; i < c.pos.length; i += 3) x1 = Math.max(x1, Math.abs(c.pos[i]));
    const wF = H.wheels.find((w) => w.corner === 'FL'), wR = H.wheels.find((w) => w.corner === 'RL');
    const dz1 = wF.z - wF.r - 0.1, span = dz1 - (wR.z + wR.r + 0.1);
    const dz0 = dz1 - Math.min(1.25, span * 0.55), sill = wF.y - wF.r * 0.35;
    const inDoor = (q) => q.c[2] > dz0 && q.c[2] < dz1 && q.c[1] > sill;
    const skin = (m) => !/interior|bottom|tire|tyre|cavity/i.test(mats[m].name);
    out = [];
    for (let c of chunks) {
      const glass = c.part === 'glass:side';
      if (!(c.part === 'body' && skin(c.mat)) && !glass) { out.push(c); continue; }
      c = slice(slice(slice(c, 2, dz0), 2, dz1), 1, sill);
      const parts = split(c, (q) => {
        if (!inDoor(q)) return c.part;
        if (glass) return Math.abs(q.c[0]) > x1 * 0.55 && q.out > 0.35 ? (q.c[0] > 0 ? 'doorL' : 'doorR') : c.part;
        return q.out > 0.5 && Math.abs(q.c[0]) > x1 * 0.6 ? (q.c[0] > 0 ? 'doorL' : 'doorR') : c.part;
      });
      for (const p of Object.values(parts)) out.push({ ...p, orig: c.part });
    }
    const tris = {}; for (const c of out) tris[c.part] = (tris[c.part] || 0) + c.idx.length / 3;
    for (const c of out) if (c.part.startsWith('door') && tris[c.part] < 40) c.part = c.orig;
    log.push(`cut doorL:${tris.doorL || 0} doorR:${tris.doorR || 0}`);
  }
  const cav = mats.findIndex((m) => m.name === 'cavity');
  if (cav >= 0 && log.length) for (const c of out.slice()) {
    if (!c.part.startsWith('door') || mats[c.mat].transparent || /glass/i.test(mats[c.mat].name)) continue;
    out.push({ part: 'body', mat: cav, pos: c.pos.map((v, i) => v - c.nrm[i] * 0.05), nrm: c.nrm.slice(), uv: new Array(c.uv.length).fill(0), idx: c.idx.slice() });
  }
  // the inside of each door: its skin turned around and set in 2 cm, in a dark trim colour
  if (!mats.some((m) => m.name === 'doorInner')) {
    const inner = mats.length;
    mats.push({ name: 'doorInner', paint: false, map: null, color: '#26272a', transparent: false, opacity: 1, metal: 0.1, rough: 0.9 });
    for (const c of out.slice()) {
      if (!c.part.startsWith('door') || mats[c.mat].transparent || /glass/i.test(mats[c.mat].name)) continue;
      const pos = c.pos.map((v, i) => v - c.nrm[i] * 0.02);
      const idx = []; for (let t = 0; t < c.idx.length; t += 3) idx.push(c.idx[t], c.idx[t + 2], c.idx[t + 1]);
      out.push({ part: c.part, mat: inner, pos, nrm: c.nrm.map((v) => -v), uv: new Array(c.uv.length).fill(0), idx });
    }
    log.push('door insides added');
  }
  const kb = save(name, H, out.map(({ orig, ...c }) => c)) >> 10;
  console.log(name, log.join(', '), kb + 'KB');
}
