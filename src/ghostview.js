// Draws the city's ghost traffic (traffic.js): every far-away car that isn't a real soft body.
// Each car model is baked once into a rigid mesh (the real car, built and settled on its springs, then
// skinned) and every ghost of that model is one instance of it: a handful of draw calls for the lot.
// Ghosts that have been dented aren't drawn here: they keep their own (real) car, drawn as usual.
import * as THREE from '../vendor/three/three.min.js';
import { World } from './physics.js';
import { Car } from './car.js';
import { skin } from './models.js';
import { CITY_OPT } from './cityview.js';

const bakes = new Map(); // model -> per-material arrays, kept between visits to the city
const LODS = [{ cell: 0.06, upTo: 110 }, { cell: 0.14, upTo: Infinity }]; // simplified: ghosts are never close

// a simpler mesh by vertex clustering: vertices in the same `cell`-sized box merge into one, and
// triangles that collapse go (a far-away car loses detail you couldn't see anyway)
function simplify(A, cell) {
  const map = new Map(), keep = [], remap = new Int32Array(A.pos.length / 3);
  for (let v = 0; v < remap.length; v++) {
    const k = Math.floor(A.pos[v * 3] / cell) + ',' + Math.floor(A.pos[v * 3 + 1] / cell) + ',' + Math.floor(A.pos[v * 3 + 2] / cell);
    let r = map.get(k);
    if (r === undefined) { r = keep.length; keep.push(v); map.set(k, r); }
    remap[v] = r;
  }
  const out = { pos: [], nrm: [], uv: [], idx: [] }, seen = new Set();
  for (const v of keep) {
    out.pos.push(A.pos[v * 3], A.pos[v * 3 + 1], A.pos[v * 3 + 2]);
    out.nrm.push(A.nrm[v * 3], A.nrm[v * 3 + 1], A.nrm[v * 3 + 2]);
    out.uv.push(A.uv[v * 2], A.uv[v * 2 + 1]);
  }
  for (let i = 0; i < A.idx.length; i += 3) {
    const a = remap[A.idx[i]], b = remap[A.idx[i + 1]], c = remap[A.idx[i + 2]];
    if (a === b || b === c || a === c) continue;
    // same triangle the same way round (the inside and outside of a panel collapse onto each other: keep both)
    const key = a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.idx.push(a, b, c);
  }
  return out;
}

export class GhostView {
  constructor(renderer, traffic) {
    this.R = renderer;
    this.traffic = traffic;
    this.group = new THREE.Group();
    this.models = new Map();
    this.col = new THREE.Color();
    // room for every ghost of each model
    const count = new Map();
    for (const d of traffic.drivers) if (d.model) count.set(d.model, (count.get(d.model) || 0) + 1);
    for (const [model, n] of count) this.models.set(model, LODS.map((L) => this.build(model, n + 2, L.cell)));
    this.sphere = new THREE.Sphere(new THREE.Vector3(), 3.2);
  }

  // the car's surface, settled on its wheels at the origin facing +z, per material (model-local:
  // x = the car's left, y = height above the road, z = forward)
  bake(model) {
    let B = bakes.get(model);
    if (B) return B;
    const w = new World();
    const car = new Car(w, { model, color: '#ffffff', detail: 'std' });
    car.ctrl.handbrake = 1;
    for (let i = 0; i < 40; i++) { car.updateSteering(1 / 60); w.step(1 / 60); car.flushDetached(); car.updateFrame(); }
    const v = this.R.makeCar(car);
    const P = car.pos, f = car.f, r = car.r;
    const L = (x, y, z) => { const dx = x - P.x, dz = z - P.z; return [-(dx * r.x + dz * r.z), y, dx * f.x + dz * f.z]; };
    B = new Map();
    const put = (mat, pos, nrm, uv, idx, at = null) => {
      let A = B.get(mat);
      if (!A) B.set(mat, (A = { pos: [], nrm: [], uv: [], idx: [] }));
      const base = A.pos.length / 3;
      for (let i = 0; i < pos.length; i += 3) {
        const p = at ? [pos[i] + at[0], pos[i + 1] + at[1], pos[i + 2] + at[2]] : L(pos[i], pos[i + 1], pos[i + 2]);
        A.pos.push(p[0], p[1], p[2]);
      }
      for (let i = 0; i < nrm.length; i++) A.nrm.push(nrm[i]);
      for (let i = 0; i < uv.length; i++) A.uv.push(uv[i]);
      for (let i = 0; i < idx.length; i++) A.idx.push(idx[i] + base);
    };
    for (const ch of v.chunks) {
      skin(ch.sk, ch.nodes, ch.pos);
      const c = ch.src;
      put(c.mat, ch.pos, c.nrm, c.uv, c.idx);
    }
    // wheels: their meshes are centred on the hub, upright and facing forward
    car.wheels.forEach((wh) => {
      for (const c of model.chunks) if (c.part === 'wheel:' + wh.corner) put(c.mat, c.pos, c.nrm, c.uv, c.idx, L(wh.node.x, wh.node.y, wh.node.z));
    });
    this.R.disposeCar(v);
    bakes.set(model, B);
    return B;
  }

  build(model, cap, cell) {
    const B = this.bake(model);
    const matrix = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16);
    const color = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    matrix.setUsage(THREE.DynamicDrawUsage); color.setUsage(THREE.DynamicDrawUsage);
    const meshes = [];
    for (const [mat, full] of B) {
      const def = model.materials[mat];
      const A = (full.lod || (full.lod = {}))[cell] || (full.lod[cell] = simplify(full, cell));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(A.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(A.nrm, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(A.uv, 2));
      g.setIndex(A.idx);
      const m = new THREE.InstancedMesh(g, this.R.material(def, new THREE.Color('#ffffff')), cap);
      m.instanceMatrix = matrix;
      if (def.paint) m.instanceColor = color; // paint takes each car's colour
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = false; m.receiveShadow = true;
      this.group.add(m);
      meshes.push(m);
    }
    return { meshes, matrix, color, cap, n: 0 };
  }

  update() {
    const cam = this.R.camera.position, F = this.R.frustum, S = this.sphere;
    for (const lods of this.models.values()) for (const M of lods) M.n = 0;
    for (const d of this.traffic.drivers) {
      if (d.live || d.car) continue;
      const lods = this.models.get(d.model);
      if (!lods) continue;
      const g = d.g;
      // only what the camera can see, in less detail further away
      S.center.set(g.pos.x, (g.pos.y || 0) + 0.8, g.pos.z);
      if (!F.intersectsSphere(S)) continue;
      const dist = Math.hypot(g.pos.x - cam.x, g.pos.z - cam.z);
      if (this.R.cityOpt && dist > CITY_OPT.GHOST_FAR) continue;
      let k = 0;
      // (the low-detail city uses the coarse shape from 50 m)
      while (dist > (this.traffic.city && this.traffic.city.lite && k === 0 ? 50 : LODS[k].upTo)) k++;
      const M = lods[k];
      if (M.n >= M.cap) continue;
      const s = Math.sin(g.yaw), c = Math.cos(g.yaw), e = M.matrix.array, o = M.n * 16;
      // rotation about y by yaw, then the ghost's position (on the road, or up on the freeway)
      e[o] = c; e[o + 1] = 0; e[o + 2] = -s; e[o + 3] = 0;
      e[o + 4] = 0; e[o + 5] = 1; e[o + 6] = 0; e[o + 7] = 0;
      e[o + 8] = s; e[o + 9] = 0; e[o + 10] = c; e[o + 11] = 0;
      e[o + 12] = g.pos.x; e[o + 13] = g.pos.y || 0; e[o + 14] = g.pos.z; e[o + 15] = 1;
      if (d._col !== d.color) { d._colObj = new THREE.Color(d.color); d._col = d.color; }
      M.color.array[M.n * 3] = d._colObj.r; M.color.array[M.n * 3 + 1] = d._colObj.g; M.color.array[M.n * 3 + 2] = d._colObj.b;
      M.n++;
    }
    for (const lods of this.models.values()) for (const M of lods) {
      for (const m of M.meshes) m.count = M.n;
      if (M.n) { M.matrix.needsUpdate = true; M.color.needsUpdate = true; }
    }
  }
}
