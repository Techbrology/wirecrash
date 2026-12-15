// three.js renderer: rigged car bodies deformed by the soft-body nodes, plus optional wire overlay.
import * as THREE from '../vendor/three/three.min.js';
import { WHEEL, skinWeights, skin } from './models.js';

const CLS_COLORS = [null, new THREE.Color('#0d0f14'), new THREE.Color('#c9ced6'), new THREE.Color('#ff2a1a')];
const HOT = new THREE.Color('#ff3b2f');
const WHITE = new THREE.Color('#ffffff');
const VIEWS = ['model', 'xray', 'wires'];

function gridTexture() {
  const S = 512, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#4a4d52'; g.fillRect(0, 0, S, S);
  // asphalt speckle
  const img = g.getImageData(0, 0, S, S), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 26; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 3;
  g.strokeRect(0, 0, S, S);
  g.strokeStyle = 'rgba(255,255,255,0.06)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(S / 2, 0); g.lineTo(S / 2, S); g.moveTo(0, S / 2); g.lineTo(S, S / 2); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function skyTexture() {
  const c = document.createElement('canvas');
  c.width = 2; c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#2b4a7a'); gr.addColorStop(0.55, '#8fb0d6'); gr.addColorStop(0.75, '#e9c9a4'); gr.addColorStop(1, '#c9b8a8');
  g.fillStyle = gr; g.fillRect(0, 0, 2, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// triangulate a Convex from its planes + vertices
function convexGeometry(cv) {
  const pos = [];
  const V = cv.verts;
  const planes = cv.planes.slice();
  if (!planes.some((p) => p.y < -0.9)) planes.push({ x: 0, y: -1, z: 0, d: 0 }); // bottom
  for (const p of planes) {
    const on = V.filter((v) => Math.abs(v[0] * p.x + v[1] * p.y + v[2] * p.z - p.d) < 1e-3);
    if (on.length < 3) continue;
    const c = [0, 0, 0]; on.forEach((v) => { c[0] += v[0]; c[1] += v[1]; c[2] += v[2]; }); c.forEach((_, i) => (c[i] /= on.length));
    // basis in plane
    const n = new THREE.Vector3(p.x, p.y, p.z);
    const u = new THREE.Vector3(on[0][0] - c[0], on[0][1] - c[1], on[0][2] - c[2]).normalize();
    const w = new THREE.Vector3().crossVectors(n, u);
    on.sort((a, b) => {
      const A = Math.atan2((a[0] - c[0]) * w.x + (a[1] - c[1]) * w.y + (a[2] - c[2]) * w.z, (a[0] - c[0]) * u.x + (a[1] - c[1]) * u.y + (a[2] - c[2]) * u.z);
      const B = Math.atan2((b[0] - c[0]) * w.x + (b[1] - c[1]) * w.y + (b[2] - c[2]) * w.z, (b[0] - c[0]) * u.x + (b[1] - c[1]) * u.y + (b[2] - c[2]) * u.z);
      return A - B;
    });
    for (let i = 1; i < on.length - 1; i++) pos.push(...on[0], ...on[i], ...on[i + 1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

const STATIC_MAT = {
  block: new THREE.MeshStandardMaterial({ color: '#a7abb1', roughness: 0.9 }),
  ramp: new THREE.MeshStandardMaterial({ color: '#d49a2a', roughness: 0.7 }),
  pillar: new THREE.MeshStandardMaterial({ color: '#d8d8d2', roughness: 0.8 }),
};

export class Renderer {
  constructor(canvas) {
    const gl = (this.gl = new THREE.WebGLRenderer({ canvas, antialias: true }));
    gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    gl.toneMappingExposure = 1.05;

    const scene = (this.scene = new THREE.Scene());
    scene.background = skyTexture();
    scene.fog = new THREE.Fog('#c9c0b6', 140, 650);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    this.cam = { x: 0, y: 5, z: -10, tx: 0, ty: 0, tz: 0 };
    this.shake = 0;
    this.view = 'model';

    scene.add(new THREE.HemisphereLight('#cfe0ff', '#4a4038', 1.3));
    const sun = (this.sun = new THREE.DirectionalLight('#ffe6c8', 2.6));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera; sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 200;
    sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03;
    scene.add(sun, sun.target);

    const tex = gridTexture(); tex.repeat.set(200, 200);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // shared wheel geometry
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.BufferAttribute(WHEEL.pos, 3));
    const col = new Float32Array(WHEEL.cls.length * 3);
    const rim = new THREE.Color('#b9bec6'), tire = new THREE.Color('#141414');
    WHEEL.cls.forEach((c, i) => (c === 2 ? rim : tire).toArray(col, i * 3));
    wg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    wg.setIndex(new THREE.BufferAttribute(WHEEL.idx, 1));
    wg.computeVertexNormals();
    this.wheelGeo = wg;
    this.wheelMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2 });

    this.worldGroup = null;
    this.carViews = new Map();
    this.world = null;

    // sparks
    const sg = new THREE.BufferGeometry();
    this.sparkPos = new Float32Array(600 * 2 * 3);
    this.sparkCol = new Float32Array(600 * 2 * 3);
    sg.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('color', new THREE.BufferAttribute(this.sparkCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.sparks = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.sparks.frustumCulled = false;
    scene.add(this.sparks);

    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    this.gl.setSize(innerWidth, innerHeight);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  }

  cycleView() {
    this.view = VIEWS[(VIEWS.indexOf(this.view) + 1) % VIEWS.length];
    for (const v of this.carViews.values()) this.applyView(v);
    return this.view;
  }

  // ---------- world (statics) ----------
  buildWorld(world) {
    if (this.worldGroup) {
      this.scene.remove(this.worldGroup);
      this.worldGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    }
    for (const v of this.carViews.values()) this.disposeCar(v);
    this.carViews.clear();
    const grp = (this.worldGroup = new THREE.Group());
    const edgeMat = new THREE.LineBasicMaterial({ color: '#2b2f36', transparent: true, opacity: 0.5 });
    const stripes = [];
    for (const cv of world.convexes) {
      const g = convexGeometry(cv);
      const m = new THREE.Mesh(g, STATIC_MAT[cv.kind] || STATIC_MAT.block);
      m.castShadow = true; m.receiveShadow = true;
      grp.add(m);
      grp.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 25), edgeMat));
      if (cv.stripes) for (const [a, b] of cv.stripes) stripes.push(...a, ...b);
    }
    if (stripes.length) {
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.Float32BufferAttribute(stripes.map((v, i) => (i % 3 === 1 ? v + 0.01 : v)), 3));
      grp.add(new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: '#2a2216' })));
    }
    this.scene.add(grp);
    this.world = world;
  }

  // ---------- cars ----------
  makeCar(car) {
    const v = { car, group: new THREE.Group() };
    const model = car.model;
    const paint = new THREE.Color(car.color);
    if (model) {
      skinWeights(model, car.shell.map((n) => n.local));
      const g = new THREE.BufferGeometry();
      v.pos = new Float32Array(model.pos.length);
      g.setAttribute('position', new THREE.BufferAttribute(v.pos, 3).setUsage(THREE.DynamicDrawUsage));
      const col = new Float32Array(model.cls.length * 3);
      model.cls.forEach((c, i) => (c === 0 ? paint : CLS_COLORS[c] || CLS_COLORS[1]).toArray(col, i * 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(model.idx, 1));
      v.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.15, side: THREE.DoubleSide });
      v.mesh = new THREE.Mesh(g, v.mat);
      v.mesh.castShadow = true; v.mesh.receiveShadow = true;
      v.mesh.frustumCulled = false;
      v.group.add(v.mesh);
      const mw = model.wheels[0];
      v.wheels = car.wheels.map((w) => {
        const m = new THREE.Mesh(this.wheelGeo, this.wheelMat);
        m.castShadow = true;
        m.userData.sx = (mw.w / WHEEL.width) * (w.side > 0 ? 1 : -1);
        v.group.add(m);
        return m;
      });
    }
    // wire overlay
    const beams = car.body.beams;
    const lg = new THREE.BufferGeometry();
    v.lpos = new Float32Array(beams.length * 6);
    v.lcol = new Float32Array(beams.length * 6);
    lg.setAttribute('position', new THREE.BufferAttribute(v.lpos, 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('color', new THREE.BufferAttribute(v.lcol, 3).setUsage(THREE.DynamicDrawUsage));
    v.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    v.lines.frustumCulled = false;
    v.lines.renderOrder = 2;
    v.group.add(v.lines);
    v.base = paint.clone().lerp(WHITE, 0.25);
    this.applyView(v);
    this.scene.add(v.group);
    return v;
  }

  applyView(v) {
    const view = v.car.model ? this.view : 'wires';
    const showMesh = view !== 'wires';
    if (v.mesh) {
      v.mesh.visible = showMesh;
      v.mat.transparent = view === 'xray';
      v.mat.opacity = view === 'xray' ? 0.28 : 1;
      v.mat.depthWrite = view !== 'xray';
      v.mesh.castShadow = showMesh;
    }
    v.lines.visible = view !== 'model';
    const lm = v.lines.material;
    lm.depthTest = view === 'wires';
    lm.opacity = view === 'wires' ? 1 : 0.85;
    lm.blending = view === 'wires' ? THREE.NormalBlending : THREE.AdditiveBlending;
    lm.needsUpdate = true;
  }

  disposeCar(v) {
    this.scene.remove(v.group);
    if (v.mesh) { v.mesh.geometry.dispose(); v.mat.dispose(); }
    v.lines.geometry.dispose(); v.lines.material.dispose();
  }

  updateCar(v) {
    const car = v.car;
    if (v.mesh && v.mesh.visible) {
      skin(car.model, car.shell, v.pos);
      const g = v.mesh.geometry;
      g.attributes.position.needsUpdate = true;
      g.computeVertexNormals();
    }
    if (v.wheels) {
      const f = car.f, r = car.r, u = car.u;
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), spinQ = new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0);
      const H = new THREE.Vector3(), U = new THREE.Vector3(u.x, u.y, u.z), A = new THREE.Vector3();
      car.wheels.forEach((w, i) => {
        const mesh = v.wheels[i], n = w.node;
        const ang = w.front && n.links > 0 ? car.steerAngle : 0;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        H.set(f.x * ca - r.x * sa, f.y * ca - r.y * sa, f.z * ca - r.z * sa);
        A.crossVectors(U, H).normalize();
        const U2 = new THREE.Vector3().crossVectors(H, A);
        m.makeBasis(A, U2, H);
        q.setFromRotationMatrix(m);
        spinQ.setFromAxisAngle(X, w.spin);
        mesh.quaternion.copy(q).multiply(spinQ);
        mesh.position.set(n.x, n.y, n.z);
        const R = n.r;
        mesh.scale.set(mesh.userData.sx, R, R);
      });
    }
    if (v.lines.visible) {
      const P = v.lpos, C = v.lcol, base = v.base, c = new THREE.Color();
      let k = 0;
      for (const b of car.body.beams) {
        if (b.broken) continue;
        const a = b.a, e = b.b;
        P[k] = a.x; P[k + 1] = a.y; P[k + 2] = a.z; P[k + 3] = e.x; P[k + 4] = e.y; P[k + 5] = e.z;
        const dmg = Math.min(1, Math.abs(b.rest / b.rest0 - 1) * 6);
        c.copy(base).lerp(HOT, dmg);
        if (Math.abs(b.strain) > 0.03) c.lerp(WHITE, 0.7);
        if (b.internal) c.multiplyScalar(0.35);
        c.toArray(C, k); c.toArray(C, k + 3);
        k += 6;
      }
      const g = v.lines.geometry;
      g.setDrawRange(0, k / 3);
      g.attributes.position.needsUpdate = true;
      g.attributes.color.needsUpdate = true;
    }
  }

  draw(world, cars, particles, opts = {}) {
    if (world !== this.world) this.buildWorld(world);
    for (const car of cars) {
      let v = this.carViews.get(car);
      if (!v) { v = this.makeCar(car); this.carViews.set(car, v); }
      this.updateCar(v);
    }
    // sparks
    let k = 0;
    for (const p of particles) {
      if (k >= this.sparkPos.length) break;
      const s = 0.03;
      this.sparkPos.set([p.x, p.y, p.z, p.x - p.vx * s, p.y - p.vy * s, p.z - p.vz * s], k);
      const hot = p.life > 0.25;
      this.sparkCol.set(hot ? [1, 0.95, 0.7, 1, 0.6, 0.2] : [1, 0.5, 0.1, 0.4, 0.1, 0], k);
      k += 6;
    }
    const sg = this.sparks.geometry;
    sg.setDrawRange(0, k / 3);
    sg.attributes.position.needsUpdate = true;
    sg.attributes.color.needsUpdate = true;

    // camera
    const c = this.cam, cam = this.camera;
    const sh = this.shake > 0.001 ? this.shake : 0;
    cam.position.set(c.x + (Math.random() - 0.5) * sh, c.y + (Math.random() - 0.5) * sh, c.z + (Math.random() - 0.5) * sh);
    cam.lookAt(c.tx, c.ty, c.tz);
    // sun follows the action
    this.sun.position.set(c.tx + 30, c.ty + 60, c.tz + 20);
    this.sun.target.position.set(c.tx, c.ty, c.tz);

    this.gl.render(this.scene, cam);
  }
}
