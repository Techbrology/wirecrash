// three.js renderer: rigged car bodies deformed by the soft-body nodes, plus optional wire overlay.
import * as THREE from '../vendor/three/three.min.js';
import { skinWeights, skin, DETACHABLE as DETACH_PARTS } from './models.js';

const BOLT = new THREE.Color('#ffd23f');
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

function rotateNormals(src, dst, R) {
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    dst[i] = R[0] * x + R[1] * y + R[2] * z;
    dst[i + 1] = R[3] * x + R[4] * y + R[5] * z;
    dst[i + 2] = R[6] * x + R[7] * y + R[8] * z;
  }
}

// shell beams whose ends both drive this pane: if any of them bends or snaps, the glass goes
function glassWatch(car, sk) {
  const used = new Set();
  for (let i = 0; i < sk.idx.length; i++) if (sk.wt[i] > 0.08) used.add(car.shell[sk.idx[i]]);
  return car.structBeams.filter((b) => used.has(b.a) && used.has(b.b));
}

function shatter(pos, vel, particles) {
  const n = pos.length / 3;
  for (let i = 0; i < 70 && particles.length < 600; i++) {
    const k = Math.floor(Math.random() * n) * 3;
    const s = 1.5 + Math.random() * 3;
    particles.push({
      x: pos[k], y: pos[k + 1], z: pos[k + 2],
      vx: vel.x * 0.8 + (Math.random() - 0.5) * s, vy: vel.y * 0.8 + Math.random() * s, vz: vel.z * 0.8 + (Math.random() - 0.5) * s,
      life: 0.8 + Math.random() * 1.2, glass: true,
    });
  }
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

    // reflections for paint and glass: a blurred copy of sky + ground
    {
      const env = new THREE.Scene();
      const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ map: scene.background, side: THREE.BackSide }));
      env.add(sky);
      const gnd = new THREE.Mesh(new THREE.CircleGeometry(49, 32), new THREE.MeshBasicMaterial({ color: '#3d3b39' }));
      gnd.rotation.x = -Math.PI / 2; gnd.position.y = -2;
      env.add(gnd);
      const sunDisk = new THREE.Mesh(new THREE.SphereGeometry(4, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(8, 7, 6) }));
      sunDisk.position.set(25, 35, 15);
      env.add(sunDisk);
      const pm = new THREE.PMREMGenerator(gl);
      scene.environment = pm.fromScene(env, 0.02).texture;
      pm.dispose();
    }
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
  material(def, paint) {
    let m;
    if (def.paint) {
      m = new THREE.MeshPhysicalMaterial({ color: paint, metalness: 0.35, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08 });
    } else {
      m = new THREE.MeshStandardMaterial({ color: def.color || '#ffffff', metalness: Math.min(def.metal, 0.25), roughness: Math.max(0.25, def.rough) });
      if (def.map) m.map = this.texture(def.map);
      if (def.transparent) {
        if (def.opacity < 0.99) { m.transparent = true; m.opacity = def.opacity; m.depthWrite = false; m.roughness = 0.05; m.metalness = 0.1; }
        else m.alphaTest = 0.5;
      }
    }
    m.envMapIntensity = def.paint ? 1 : 0.6;
    m.userData.base = { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite };
    return m;
  }

  texture(id) {
    this.texCache = this.texCache || new Map();
    let t = this.texCache.get(id);
    if (!t) {
      t = new THREE.TextureLoader().load(`assets/tex/${id}.webp`);
      t.flipY = false;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      this.texCache.set(id, t);
    }
    return t;
  }

  makeCar(car) {
    const v = { car, group: new THREE.Group(), chunks: [], wheels: null, mats: [], dented: false, sig: NaN };
    const model = car.model;
    const paint = new THREE.Color(car.color);
    if (model) {
      v.mats = model.materials.map((d) => this.material(d, paint));
      const shellRest = car.shell.map((n) => n.local);
      for (const c of model.chunks) {
        if (c.part.startsWith('wheel:')) continue;
        const partName = DETACH_PARTS.includes(c.part) ? c.part : null;
        const part = partName ? car.parts[partName] : null;
        const nodes = part ? part.nodes : car.shell;
        if (!c.skin) c.skin = skinWeights(c.pos, part ? part.nodes.map((n) => n.local) : shellRest, part ? part.nodes.length : 10);
        const g = new THREE.BufferGeometry();
        const pos = new Float32Array(c.pos.length);
        pos.set(c.pos);
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(c.nrm), 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('uv', new THREE.BufferAttribute(c.uv, 2));
        g.setIndex(new THREE.BufferAttribute(c.idx, 1));
        const mesh = new THREE.Mesh(g, v.mats[c.mat]);
        const glass = c.part.startsWith('glass');
        mesh.castShadow = !glass; mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        v.group.add(mesh);
        const ch = { src: c, mesh, pos, nodes, part, glass, watch: null, broken: false };
        if (glass) ch.watch = glassWatch(car, c.skin);
        v.chunks.push(ch);
      }
      v.wheels = car.wheels.map((w) => {
        const c = model.chunks.find((k) => k.part === 'wheel:' + w.corner);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(c.pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(c.nrm, 3));
        g.setAttribute('uv', new THREE.BufferAttribute(c.uv, 2));
        g.setIndex(new THREE.BufferAttribute(c.idx, 1));
        const m = new THREE.Mesh(g, v.mats[c.mat]);
        m.castShadow = true;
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
    const xray = view === 'xray';
    for (const ch of v.chunks) { ch.mesh.visible = showMesh && !ch.broken; ch.mesh.castShadow = showMesh && !ch.glass; }
    if (v.wheels) for (const w of v.wheels) w.visible = showMesh;
    for (const m of v.mats) {
      const b = m.userData.base;
      m.transparent = xray || b.transparent;
      m.opacity = xray ? 0.25 * (b.transparent ? b.opacity : 1) : b.opacity;
      m.depthWrite = xray ? false : b.depthWrite;
      m.needsUpdate = true;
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
    for (const ch of v.chunks) ch.mesh.geometry.dispose();
    if (v.wheels) for (const w of v.wheels) w.geometry.dispose();
    for (const m of v.mats) m.dispose();
    v.lines.geometry.dispose(); v.lines.material.dispose();
  }

  updateCar(v, particles) {
    const car = v.car;
    const meshOn = v.chunks.length && v.chunks[0].mesh.parent && this.view !== 'wires';
    if (meshOn) {
      // skip re-skinning while the car (and its loose panels) sit still
      let sig = 0;
      for (const n of car.shell) sig += n.x * 1.3 + n.y * 1.7 + n.z;
      for (const p of Object.values(car.parts)) for (const n of p.nodes) sig += n.x + n.y * 2.1 + n.z * 0.7;
      const moved = !(Math.abs(sig - v.sig) < 1e-5);
      v.sig = sig;
      if (!v.dented) v.dented = car.structBeams.some((b) => Math.abs(b.rest / b.rest0 - 1) > 0.006 || b.broken);
      if (moved) {
        // car rotation (model x = car's left = -r)
        const f = car.f, u = car.u, r = car.r;
        const R = [-r.x, u.x, f.x, -r.y, u.y, f.y, -r.z, u.z, f.z];
        for (const ch of v.chunks) {
          if (ch.broken) continue;
          skin(ch.src.skin, ch.nodes, ch.pos);
          const g = ch.mesh.geometry;
          g.attributes.position.needsUpdate = true;
          const free = ch.part && !ch.part.attached;
          if (v.dented || free) g.computeVertexNormals();
          else rotateNormals(ch.src.nrm, g.attributes.normal.array, R);
          g.attributes.normal.needsUpdate = true;
        }
      }
      // glass
      for (const ch of v.chunks) {
        if (!ch.glass || ch.broken) continue;
        if (ch.watch.some((b) => b.broken || Math.abs(b.rest / b.rest0 - 1) > 0.06)) {
          ch.broken = true;
          ch.mesh.visible = false;
          shatter(ch.pos, car.vel, particles);
          this.onGlass && this.onGlass(car);
        }
      }
    }
    if (v.wheels) {
      const f = car.f, r = car.r, u = car.u;
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), spinQ = new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0);
      const H = new THREE.Vector3(), U = new THREE.Vector3(u.x, u.y, u.z), A = new THREE.Vector3(), U2 = new THREE.Vector3();
      car.wheels.forEach((w, i) => {
        const mesh = v.wheels[i], n = w.node;
        const ang = w.front && n.links > 0 ? car.steerAngle : 0;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        H.set(f.x * ca - r.x * sa, f.y * ca - r.y * sa, f.z * ca - r.z * sa);
        A.crossVectors(U, H).normalize();
        U2.crossVectors(H, A);
        m.makeBasis(A, U2, H);
        q.setFromRotationMatrix(m);
        spinQ.setFromAxisAngle(X, w.spin);
        mesh.quaternion.copy(q).multiply(spinQ);
        mesh.position.set(n.x, n.y, n.z);
      });
    }
    if (v.lines.visible) {
      const P = v.lpos, C = v.lcol, base = v.base, c = new THREE.Color();
      let k = 0;
      const put = (b, bolt) => {
        if (b.broken || k >= P.length) return;
        const a = b.a, e = b.b;
        P[k] = a.x; P[k + 1] = a.y; P[k + 2] = a.z; P[k + 3] = e.x; P[k + 4] = e.y; P[k + 5] = e.z;
        const dmg = Math.min(1, Math.abs(b.rest / b.rest0 - 1) * 6);
        if (bolt) c.copy(BOLT); else c.copy(base).lerp(HOT, dmg);
        if (Math.abs(b.strain) > 0.03) c.lerp(WHITE, 0.7);
        if (b.internal && !bolt) c.multiplyScalar(0.35);
        c.toArray(C, k); c.toArray(C, k + 3);
        k += 6;
      };
      for (const b of car.body.beams) put(b, b.bolt);
      for (const p of Object.values(car.parts)) if (!p.attached) for (const b of p.beams) put(b, false);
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
      this.updateCar(v, particles);
    }
    // sparks
    let k = 0;
    for (const p of particles) {
      if (k >= this.sparkPos.length) break;
      const s = 0.03;
      this.sparkPos.set([p.x, p.y, p.z, p.x - p.vx * s, p.y - p.vy * s, p.z - p.vz * s], k);
      if (p.glass) {
        const a = Math.min(1, p.life) * 0.8;
        this.sparkPos.set([p.x, p.y, p.z, p.x + 0.04, p.y + 0.03, p.z + 0.02], k);
        this.sparkCol.set([0.7 * a, 0.9 * a, a, 0.5 * a, 0.7 * a, 0.8 * a], k);
      } else {
        const hot = p.life > 0.25;
        this.sparkCol.set(hot ? [1, 0.95, 0.7, 1, 0.6, 0.2] : [1, 0.5, 0.1, 0.4, 0.1, 0], k);
      }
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
