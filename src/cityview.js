// Draws the city: asphalt and road markings, buildings with windows, roofs, and the street furniture
// (instanced, posed from each prop's nodes; only props that are awake need new matrices).
import * as THREE from '../vendor/three/three.min.js';

function canvas(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// a 4 x 4 block of window cells; walls are white (tinted per building), glass is dark
function facadeTexture(style) {
  return canvas(256, 256, (g, W) => {
    const C = W / 4;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, W);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const x = i * C, y = j * C, lit = Math.random() < 0.18;
      if (style === 'tower') {
        g.fillStyle = lit ? '#c9d7e2' : ['#38495c', '#2f3f52', '#41566b'][(i + j * 3) % 3];
        g.fillRect(x + 3, y + 3, C - 6, C - 8);
        g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x + 3, y + 3, (C - 6) * 0.45, C - 8);
        g.fillStyle = '#9aa3ab'; g.fillRect(x, y + C - 5, C, 5);
      } else if (style === 'house') {
        if ((i + j) % 2) continue;
        g.fillStyle = '#f4f1ea'; g.fillRect(x + 14, y + 14, C - 28, C - 22);
        g.fillStyle = lit ? '#e8d9a6' : '#3b4a57'; g.fillRect(x + 18, y + 18, C - 36, C - 30);
        g.fillStyle = '#f4f1ea'; g.fillRect(x + C / 2 - 1.5, y + 18, 3, C - 30);
      } else if (style === 'shop') {
        g.fillStyle = '#2f3d4a'; g.fillRect(x + 2, y + 6, C - 4, C - 10);
        g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(x + 2, y + 6, C * 0.4, C - 10);
      } else {
        g.fillStyle = 'rgba(0,0,0,0.06)';
        for (let k = 0; k < C; k += 6) g.fillRect(x, y + k, C, 1);
        g.fillStyle = '#ece7de'; g.fillRect(x + 12, y + 10, C - 24, C - 18);
        g.fillStyle = lit ? '#e6d49a' : '#33414e'; g.fillRect(x + 15, y + 13, C - 30, C - 24);
        g.fillStyle = '#ece7de'; g.fillRect(x + 15, y + C / 2 - 4, C - 30, 2);
      }
    }
  });
}

const CELL = { tower: [3.4, 3.6], brick: [3.2, 3.3], house: [2.6, 1.7], shop: [3.4, 4.6] };

function asphaltTexture() {
  return canvas(256, 256, (g, S) => {
    g.fillStyle = '#34363a'; g.fillRect(0, 0, S, S);
    const img = g.getImageData(0, 0, S, S), d = img.data;
    for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 20; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
    g.putImageData(img, 0, 0);
  });
}

function stopTexture() {
  return canvas(128, 128, (g, S) => {
    g.fillStyle = '#c3161c'; g.fillRect(0, 0, S, S);
    g.fillStyle = '#ffffff'; g.font = 'bold 38px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('STOP', S / 2, S / 2 + 2);
  });
}
function stripeTexture() {
  return canvas(128, 32, (g, W, H) => {
    g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#e8541a';
    for (let x = -H; x < W; x += 32) { g.beginPath(); g.moveTo(x, H); g.lineTo(x + 16, H); g.lineTo(x + 16 + H, 0); g.lineTo(x + H, 0); g.fill(); }
  });
}

const std = (o) => new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.05, ...o });
function propMaterials() {
  return {
    pole: std({ color: '#5f646a', metalness: 0.5, roughness: 0.45 }),
    lamphead: std({ color: '#3a3d42', metalness: 0.4 }),
    lamp: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.45, 1.1) }),
    signalbox: std({ color: '#2e3529' }),
    bulb: new THREE.MeshBasicMaterial({ color: '#ffffff' }),
    hydrant: std({ color: '#c62a24', roughness: 0.5 }),
    hydrantcap: std({ color: '#d8d8d2', metalness: 0.4, roughness: 0.4 }),
    stop: std({ map: stopTexture(), roughness: 0.5 }),
    streetsign: std({ color: '#1d7240', roughness: 0.5 }),
    meter: std({ color: '#7d838a', metalness: 0.5, roughness: 0.4 }),
    bin: std({ color: '#2f5c3c' }),
    binlid: std({ color: '#24282c' }),
    news: std({ color: '#2a62b5', roughness: 0.5 }),
    glass: std({ color: '#a8c2d4', roughness: 0.15, metalness: 0.2 }),
    wood: std({ color: '#9a6a3c', roughness: 0.85 }),
    cone: std({ color: '#ff6b12', roughness: 0.55 }),
    stripe: std({ map: stripeTexture(), roughness: 0.6 }),
    bark: std({ color: '#5b4330', roughness: 0.95 }),
    leaf: std({ color: '#3d7a33', roughness: 0.9, flatShading: true }),
    leaf2: std({ color: '#4f8f3b', roughness: 0.9, flatShading: true }),
    dumpster: std({ color: '#2d6a4b', metalness: 0.3, roughness: 0.6 }),
    dumplid: std({ color: '#1f2924' }),
    pump: std({ color: '#d63b2b', roughness: 0.45 }),
    screen: std({ color: '#1d2b38', roughness: 0.2 }),
    pumptop: std({ color: '#f2f2ee' }),
  };
}
function propGeometries(lite) {
  // (low detail: fewer sides all round)
  const oct = new THREE.CylinderGeometry(0.5, 0.5, 1, 8); oct.rotateY(Math.PI / 8); oct.rotateX(Math.PI / 2);
  const cyl90 = new THREE.CylinderGeometry(0.5, 0.5, 1, lite ? 6 : 10); cyl90.rotateZ(Math.PI / 2);
  return {
    box: new THREE.BoxGeometry(1, 1, 1),
    sphere: new THREE.IcosahedronGeometry(0.5, lite ? 0 : 1),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, lite ? 6 : 12),
    cyl90, oct,
    segcyl: new THREE.CylinderGeometry(1, 1, 1, lite ? 5 : 8, 1, true),
    segcone: new THREE.ConeGeometry(1, 1, lite ? 5 : 10),
  };
}

const BULB = {
  r: [new THREE.Color(2.2, 0.25, 0.15), new THREE.Color(0.22, 0.05, 0.04)],
  y: [new THREE.Color(2.2, 1.3, 0.15), new THREE.Color(0.22, 0.15, 0.03)],
  g: [new THREE.Color(0.25, 2.2, 0.9), new THREE.Color(0.03, 0.2, 0.1)],
};

// City optimisation (a setting): the city is built in TILE-metre squares instead of whole-map meshes, so
// three.js skips the tiles out of view (and out of the shadow area when drawing shadows); tiles past
// FAR aren't drawn at all, and street furniture only within PROP_FAR.
export const CITY_OPT = { TILE: 60, FAR: 380, MARK_FAR: 220, PROP_FAR: 140, GHOST_FAR: 170 };
const tileKey = (x, z) => Math.floor(x / CITY_OPT.TILE) + ',' + Math.floor(z / CITY_OPT.TILE);

export class CityView {
  constructor(city, world, opt = false) {
    this.city = city;
    this.opt = opt;
    this.tiles = [];   // { mesh, far } for the draw-distance check (opt only)
    this.group = new THREE.Group();
    this.buildGround();
    this.buildMarks();
    this.buildBuildings();
    this.buildRoofs();
    this.buildProps();
  }

  addTile(m, far) {
    this.group.add(m);
    if (!this.opt) return;
    m.geometry.computeBoundingSphere();
    this.tiles.push({ mesh: m, far });
  }

  buildGround() {
    const size = this.city.bounds * 2 + 40;
    const tex = asphaltTexture(); tex.repeat.set(size / 9, size / 9);
    const g = new THREE.PlaneGeometry(size, size); g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, std({ map: tex, roughness: 0.93, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    m.position.y = 0.003; m.receiveShadow = true;
    this.group.add(m);
  }

  buildMarks() {
    const by = new Map(), c = new THREE.Color();
    for (const mk of this.city.marks) {
      c.set(mk.color);
      const P = mk.poly, key = this.opt ? tileKey(P[0][0], P[0][1]) : '';
      if (!by.has(key)) by.set(key, { pos: [], col: [] });
      const { pos, col } = by.get(key);
      for (let i = 1; i < P.length - 1; i++) for (const q of [P[0], P[i + 1], P[i]]) { pos.push(q[0], mk.y, q[1]); col.push(c.r, c.g, c.b); }
    }
    const mat = std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    for (const { pos, col } of by.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true;
      this.addTile(m, CITY_OPT.MARK_FAR);
    }
  }

  buildBuildings() {
    const by = new Map(), c = new THREE.Color(), roof = new THREE.Color();
    for (const b of this.city.buildings) {
      const key = b.style + (this.opt ? '|' + tileKey((b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2) : '');
      if (!by.has(key)) by.set(key, { style: b.style, pos: [], nrm: [], uv: [], col: [] });
      const A = by.get(key), [cw, ch] = CELL[b.style] || CELL.brick;
      c.set(b.color); roof.copy(c).multiplyScalar(0.55);
      const { x0, x1, z0, z1, y0, y1 } = b;
      const quad = (p, n, uv, col) => {
        for (const k of [0, 1, 2, 0, 2, 3]) { A.pos.push(...p[k]); A.nrm.push(...n); A.uv.push(...uv[k]); A.col.push(col.r, col.g, col.b); }
      };
      const U = (d) => d / (4 * cw), V = (y) => (y - y0) / (4 * ch);
      // sides (u runs along the wall, v up)
      quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], [[0, 0], [U(x1 - x0), 0], [U(x1 - x0), V(y1)], [0, V(y1)]], c);
      quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], [[0, 0], [U(x1 - x0), 0], [U(x1 - x0), V(y1)], [0, V(y1)]], c);
      quad([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], [[0, 0], [U(z1 - z0), 0], [U(z1 - z0), V(y1)], [0, V(y1)]], c);
      quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], [[0, 0], [U(z1 - z0), 0], [U(z1 - z0), V(y1)], [0, V(y1)]], c);
      quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], [[0.004, 0.004], [0.004, 0.004], [0.004, 0.004], [0.004, 0.004]], roof);
    }
    const mats = new Map();
    for (const A of by.values()) {
      const style = A.style;
      // (the low-detail city: plain walls, no windows)
      if (!mats.has(style)) mats.set(style, this.city.lite ? std({ vertexColors: true, roughness: 0.9, flatShading: true })
        : std({ map: facadeTexture(style), vertexColors: true, roughness: style === 'tower' ? 0.35 : 0.85, metalness: style === 'tower' ? 0.25 : 0 }));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(A.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(A.nrm, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(A.uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(A.col, 3));
      const m = new THREE.Mesh(g, mats.get(style));
      m.castShadow = true; m.receiveShadow = true;
      this.addTile(m, CITY_OPT.FAR);
    }
  }

  buildRoofs() {
    const by = new Map(), c = new THREE.Color();
    for (const r of this.city.roofs) {
      c.set(r.color);
      const { x, z, hx, hz, y, h } = r;
      const key = this.opt ? tileKey(x, z) : '';
      if (!by.has(key)) by.set(key, { pos: [], col: [] });
      const { pos, col } = by.get(key);
      // ridge along the long axis
      const alongX = r.axis === 'x';
      const P = alongX
        ? { a: [x - hx, y, z - hz], b: [x + hx, y, z - hz], c: [x + hx, y, z + hz], d: [x - hx, y, z + hz], r1: [x - hx, y + h, z], r2: [x + hx, y + h, z] }
        : { a: [x - hx, y, z - hz], b: [x + hx, y, z - hz], c: [x + hx, y, z + hz], d: [x - hx, y, z + hz], r1: [x, y + h, z - hz], r2: [x, y + h, z + hz] };
      const tri = (...v) => { for (const p of v) { pos.push(...p); col.push(c.r, c.g, c.b); } };
      if (alongX) { tri(P.a, P.r1, P.r2); tri(P.a, P.r2, P.b); tri(P.c, P.r2, P.r1); tri(P.c, P.r1, P.d); tri(P.d, P.r1, P.a); tri(P.b, P.r2, P.c); }
      else { tri(P.a, P.r1, P.d); tri(P.r1, P.r2, P.d); tri(P.b, P.c, P.r1); tri(P.r1, P.c, P.r2); tri(P.a, P.b, P.r1); tri(P.c, P.d, P.r2); }
    }
    const mat = std({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
    for (const { pos, col } of by.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat);
      m.castShadow = true; m.receiveShadow = true;
      this.addTile(m, CITY_OPT.FAR);
    }
  }

  buildProps() {
    const mats = (this.mats = propMaterials()), geos = propGeometries(this.city.lite);
    const count = new Map();
    const keyOf = (pt) => (pt.seg ? (pt.geo === 'cone' ? 'segcone' : 'segcyl') : pt.geo) + '|' + pt.mat;
    for (const p of this.city.props.list) for (const pt of p.parts) { const k = keyOf(pt); count.set(k, (count.get(k) || 0) + 1); }
    this.meshes = new Map();
    for (const [k, n] of count) {
      const [geo, mat] = k.split('|');
      const m = new THREE.InstancedMesh(geos[geo], mats[mat], n);
      m.castShadow = mat !== 'lamp' && mat !== 'bulb';
      m.receiveShadow = false;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.userData.next = 0;
      this.meshes.set(k, m);
      this.group.add(m);
    }
    for (const p of this.city.props.list) {
      p.view = p.parts.map((pt) => { const m = this.meshes.get(keyOf(pt)); return { pt, m, i: m.userData.next++ }; });
      p.dirty = 2;
    }
    this.bulbs = [];
    for (const p of this.city.props.list) if (p.signal) for (const v of p.view) if (v.pt.bulb) this.bulbs.push({ p, v });
    const white = new THREE.Color(1, 1, 1);
    for (const { v } of this.bulbs) v.m.setColorAt(v.i, white);
    this.update();
  }

  // (opt) which props are near enough to draw: those get packed at the front of their instanced mesh
  // and the mesh draws only that many; the rest aren't drawn (or posed) at all
  cullProps(cam) {
    const far2 = CITY_OPT.PROP_FAR ** 2;
    for (const m of this.meshes.values()) m.userData.next = 0;
    for (const p of this.city.props.list) {
      const n = p.nodes[0], near = (n.x - cam.x) ** 2 + (n.z - cam.z) ** 2 < far2;
      for (const v of p.view) {
        const i = near ? v.m.userData.next++ : -1;
        if (i !== v.i) { v.i = i; if (near) p.dirty = Math.max(p.dirty, 1); }
      }
    }
    for (const m of this.meshes.values()) {
      m.count = m.userData.next;
      // instance colours (signal bulbs) moved about: back to white, the bulbs are recoloured every frame
      if (m.instanceColor) { m.instanceColor.array.fill(1); m.instanceColor.needsUpdate = true; }
    }
  }

  update(cam) {
    if (this.opt && cam) {
      // draw distance for whole tiles (their own bounding sphere), and every 15 frames for the props
      for (const t of this.tiles) {
        const S = t.mesh.geometry.boundingSphere;
        t.mesh.visible = Math.hypot(S.center.x - cam.x, S.center.z - cam.z) - S.radius < t.far;
      }
      if (!this._cull || ++this._cull > 15 || Math.hypot(cam.x - this._cx, cam.z - this._cz) > 25) {
        this._cull = 1; this._cx = cam.x; this._cz = cam.z;
        this.cullProps(cam);
      }
    }
    const touched = new Set();
    for (const p of this.city.props.list) {
      if (!p.awake && p.dirty <= 0) continue;
      if (p.dirty > 0) p.dirty--;
      for (const v of p.view) { this.pose(p, v); touched.add(v.m); }
    }
    for (const m of touched) m.instanceMatrix.needsUpdate = true;
    // signal heads
    const city = this.city;
    let bm = null;
    for (const { p, v } of this.bulbs) {
      if (v.i < 0) continue;
      const s = p.freed ? 'off' : city.signal(p.signal.inter, p.signal.axis);
      const on = s === v.pt.bulb;
      v.m.setColorAt(v.i, BULB[v.pt.bulb][on ? 0 : 1]);
      bm = v.m;
    }
    if (bm && bm.instanceColor) bm.instanceColor.needsUpdate = true;
  }

  pose(p, v) {
    if (v.i < 0) return; // (not drawn: too far away)
    const N = p.nodes, pt = v.pt;
    const T = this._t || (this._t = { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), X: new THREE.Vector3(), Y: new THREE.Vector3(), Z: new THREE.Vector3(), M: new THREE.Matrix4(), q: new THREE.Quaternion(), s: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) });
    const cen = (g, out) => {
      if (typeof g === 'number') return out.set(N[g].x, N[g].y, N[g].z);
      out.set(0, 0, 0);
      for (const i of g) { const n = N[i]; out.x += n.x; out.y += n.y; out.z += n.z; }
      return out.multiplyScalar(1 / g.length);
    };
    if (pt.seg) {
      cen(pt.seg[0], T.a); cen(pt.seg[1], T.b);
      T.c.subVectors(T.b, T.a);
      const len = T.c.length() || 1e-3;
      T.q.setFromUnitVectors(T.up, T.c.multiplyScalar(1 / len));
      T.s.set(pt.r, len, pt.r);
      T.a.add(T.b).multiplyScalar(0.5);
      T.M.compose(T.a, T.q, T.s);
    } else {
      const f = pt.frame;
      cen(f.x[1], T.X); cen(f.x[0], T.a); T.X.sub(T.a).normalize();
      cen(f.y[1], T.Y); cen(f.y[0], T.a); T.Y.sub(T.a);
      T.Y.addScaledVector(T.X, -T.Y.dot(T.X)).normalize();
      T.Z.crossVectors(T.X, T.Y);
      cen(f.at, T.c);
      const o = pt.off, s = pt.size;
      T.c.addScaledVector(T.X, o[0]).addScaledVector(T.Y, o[1]).addScaledVector(T.Z, o[2]);
      T.M.set(
        T.X.x * s[0], T.Y.x * s[1], T.Z.x * s[2], T.c.x,
        T.X.y * s[0], T.Y.y * s[1], T.Z.y * s[2], T.c.y,
        T.X.z * s[0], T.Y.z * s[1], T.Z.z * s[2], T.c.z,
        0, 0, 0, 1,
      );
    }
    if (v.i >= 0) v.m.setMatrixAt(v.i, T.M);
  }
}
