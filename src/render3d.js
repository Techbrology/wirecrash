// three.js renderer: rigged car bodies deformed by the soft-body nodes, plus optional wire overlay.
import * as THREE from '../vendor/three/three.min.js';
import { skinWeights, skin, DETACHABLE as DETACH_PARTS } from './models.js';
import { CityView, CITY_OPT } from './cityview.js';
import { GhostView } from './ghostview.js';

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

// upload only the first n values of a buffer attribute (nothing at all when it's empty)
function upload(attr, n) {
  if (n <= 0) return;
  attr.clearUpdateRanges(); attr.addUpdateRange(0, n);
  attr.needsUpdate = true;
}

// world normals -> the car's own frame (R transposed), to keep and turn with the car
function unrotateNormals(src, dst, R) {
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    dst[i] = R[0] * x + R[3] * y + R[6] * z;
    dst[i + 1] = R[1] * x + R[4] * y + R[7] * z;
    dst[i + 2] = R[2] * x + R[5] * y + R[8] * z;
  }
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

// race track surface: asphalt ribbon, white edge lines, checkered start line
function roadMesh(road) {
  const g = new THREE.Group();
  const { pts, width } = road;
  const strip = (inner, outer, y, mat, uvScale = 0) => {
    const n = pts.length, pos = new Float32Array((n + 1) * 6), uv = new Float32Array((n + 1) * 4), idx = [];
    for (let i = 0; i <= n; i++) {
      const p = pts[i % n];
      pos.set([p.x + p.nx * inner, y, p.z + p.nz * inner, p.x + p.nx * outer, y, p.z + p.nz * outer], i * 6);
      const v = (i * road.step) / (uvScale || 1);
      uv.set([0, v, 1, v], i * 4);
      if (i < n) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    // make sure the faces point up whichever way the strip winds
    if (geo.attributes.normal.array[1] < 0) { geo.index.array.reverse(); geo.computeVertexNormals(); }
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true;
    g.add(m);
  };
  const hw = width / 2;
  strip(-hw - 0.9, hw + 0.9, 0.012, ROAD_MAT.asphalt, 8);
  strip(-hw + 0.25, -hw + 0.55, 0.02, ROAD_MAT.line);
  strip(hw - 0.55, hw - 0.25, 0.02, ROAD_MAT.line);
  // start/finish line across pts[0]
  const p = pts[0];
  const c = document.createElement('canvas'); c.width = 16; c.height = 2;
  const x = c.getContext('2d');
  for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { x.fillStyle = (i + j) % 2 ? '#111' : '#f4f4f4'; x.fillRect(i, j, 1, 1); }
  const t = new THREE.CanvasTexture(c); t.magFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace;
  // Build the quad straight from the path frame: the full width runs along the
  // road normal (so the line spans the road) and 2 m runs along the tangent.
  // No object rotation involved, so it cannot end up lying lengthwise.
  const halfW = width / 2, halfL = 1;
  const at = (a, b) => [
    p.x + p.nx * a * halfW + p.tx * b * halfL,
    0.045,
    p.z + p.nz * a * halfW + p.tz * b * halfL,
  ];
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(
    [...at(-1, -1), ...at(1, -1), ...at(1, 1), ...at(-1, 1)], 3));
  lineGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  lineGeo.setIndex([0, 1, 2, 0, 2, 3]);
  lineGeo.computeVertexNormals();
  // make sure the quad faces up whichever way the road normal points
  if (lineGeo.attributes.normal.array[1] < 0) {
    lineGeo.setIndex([0, 2, 1, 0, 3, 2]);
    lineGeo.computeVertexNormals();
  }
  const line = new THREE.Mesh(lineGeo, new THREE.MeshStandardMaterial({
    map: t, roughness: 0.8,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  line.receiveShadow = true;
  g.add(line);
  return g;
}

// Circuit barriers: one continuous mitered strip per side instead of a row of
// boxes. Neighbouring sections share their edge vertices and only the colour
// changes at a joint, so no two faces are ever coplanar and nothing z-fights.
function wallGeometry(wall) {
  const { pts, kinds } = wall;
  const half = wall.half ?? 0.35, H = wall.height ?? 1;
  const n = pts.length;
  const L = [], R = [];
  const norm = (u, v) => {
    const dx = v[0] - u[0], dz = v[1] - u[1], l = Math.hypot(dx, dz) || 1;
    return [dz / l, -dx / l];
  };
  for (let k = 0; k < n; k++) {
    const b = pts[k];
    const n1 = norm(pts[(k - 1 + n) % n], b), n2 = norm(b, pts[(k + 1) % n]);
    const d = 1 + n1[0] * n2[0] + n1[1] * n2[1];
    // mitre along the bisector, lengthened by 1/cos(half the bend) so both
    // faces stay `half` from the centre line right through the corner
    const s = half / (d > 0.2 ? d : 1);
    let mx = (n1[0] + n2[0]) * s, mz = (n1[1] + n2[1]) * s;
    const ml = Math.hypot(mx, mz), lim = half * 3;   // no spikes on a hairpin
    if (ml > lim) { mx *= lim / ml; mz *= lim / ml; }
    L.push([b[0] + mx, b[1] + mz]);
    R.push([b[0] - mx, b[1] - mz]);
  }
  const out = { barrierA: [], barrierB: [] };
  const tri = (arr, a, b, c) => arr.push(...a, ...b, ...c);
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n, arr = out[kinds[k]];
    const l0 = [L[k][0], 0, L[k][1]], l1 = [L[j][0], 0, L[j][1]];
    const lt0 = [l0[0], H, l0[2]], lt1 = [l1[0], H, l1[2]];
    const r0 = [R[k][0], 0, R[k][1]], r1 = [R[j][0], 0, R[j][1]];
    const rt0 = [r0[0], H, r0[2]], rt1 = [r1[0], H, r1[2]];
    tri(arr, l0, lt0, lt1); tri(arr, l0, lt1, l1);     // outer face
    tri(arr, r0, rt1, rt0); tri(arr, r0, r1, rt1);     // inner face
    tri(arr, lt0, rt1, lt1); tri(arr, lt0, rt0, rt1);  // top
  }
  return out;
}

function asphaltTexture() {
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#2c2e31'; g.fillRect(0, 0, S, S);
  const img = g.getImageData(0, 0, S, S), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 22; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

let ROAD_MAT = null;
function initRoadMats() {
  ROAD_MAT = {
    asphalt: new THREE.MeshStandardMaterial({ map: asphaltTexture(), roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    line: new THREE.MeshStandardMaterial({ color: '#e8e8e2', roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  };
}

const STATIC_MAT = {
  barrierA: new THREE.MeshStandardMaterial({ color: '#e9e9e4', roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
  barrierB: new THREE.MeshStandardMaterial({ color: '#d0302a', roughness: 0.7, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  block: new THREE.MeshStandardMaterial({ color: '#a7abb1', roughness: 0.9 }),
  ramp: new THREE.MeshStandardMaterial({ color: '#d49a2a', roughness: 0.7 }),
  pillar: new THREE.MeshStandardMaterial({ color: '#d8d8d2', roughness: 0.8 }),
  road: new THREE.MeshStandardMaterial({ color: '#3b3e44', roughness: 0.95 }),
  hill: new THREE.MeshStandardMaterial({ color: '#7d7466', roughness: 0.95 }),
  hazard: new THREE.MeshStandardMaterial({ color: '#f2b81b', roughness: 0.6 }),
  // city
  sidewalk: new THREE.MeshStandardMaterial({ color: '#aeaaa2', roughness: 0.9 }),
  fountain: new THREE.MeshStandardMaterial({ color: '#c8c2b4', roughness: 0.8 }),
  concrete: new THREE.MeshStandardMaterial({ color: '#9d9b95', roughness: 0.9 }),
  canopy: new THREE.MeshStandardMaterial({ color: '#f0efe9', roughness: 0.6 }),
  dirt: new THREE.MeshStandardMaterial({ color: '#7d6549', roughness: 1 }),
};

export class Renderer {
  constructor(canvas) {
    const gl = (this.gl = new THREE.WebGLRenderer({ canvas, antialias: true }));
    this.resScale = 1; // dynamic resolution (main.js lowers it when the GPU can't keep up)
    gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    gl.toneMappingExposure = 1.05;

    const scene = (this.scene = new THREE.Scene());
    scene.background = skyTexture();
    scene.fog = new THREE.Fog('#c9c0b6', 140, 650);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.5, 1000);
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
    this.frustum = new THREE.Frustum(); this.shadowFrustum = new THREE.Frustum(); this._pm = new THREE.Matrix4();
    this.frustum.planes.forEach((p) => p.set(new THREE.Vector3(), 1e9)); // sees everything until the first frame
    this.shadowFrustum.planes.forEach((p) => p.set(new THREE.Vector3(), 1e9));
    sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03;
    scene.add(sun, sun.target);

    const tex = gridTexture(); tex.repeat.set(200, 200);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    initRoadMats();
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

    // smoke / dust / debris sprites
    const FXN = 1400;
    const fg = new THREE.BufferGeometry();
    this.fxPos = new Float32Array(FXN * 3); this.fxCol = new Float32Array(FXN * 4); this.fxSize = new Float32Array(FXN); this.fxSoft = new Float32Array(FXN);
    fg.setAttribute('position', new THREE.BufferAttribute(this.fxPos, 3).setUsage(THREE.DynamicDrawUsage));
    fg.setAttribute('color', new THREE.BufferAttribute(this.fxCol, 4).setUsage(THREE.DynamicDrawUsage));
    fg.setAttribute('size', new THREE.BufferAttribute(this.fxSize, 1).setUsage(THREE.DynamicDrawUsage));
    fg.setAttribute('soft', new THREE.BufferAttribute(this.fxSoft, 1).setUsage(THREE.DynamicDrawUsage));
    this.fxPoints = new THREE.Points(fg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 600 } },
      vertexShader: `
        attribute float size; attribute float soft; attribute vec4 color;
        uniform float scale; varying vec4 vCol; varying float vSoft;
        void main() {
          vCol = color; vSoft = soft;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(size * scale / -mv.z, 1.5, 90.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec4 vCol; varying float vSoft;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          if (d > 1.0) discard;
          float a = mix(1.0, (1.0 - d * d) * (1.0 - d * 0.5), vSoft);
          gl_FragColor = vec4(vCol.rgb, vCol.a * a);
        }`,
    }));
    this.fxPoints.frustumCulled = false;
    this.fxPoints.renderOrder = 3;
    scene.add(this.fxPoints);

    this.resize();
    addEventListener('resize', () => this.resize());
  }

  // render at a fraction of full resolution (0.5 - 1)
  setResScale(k) {
    k = Math.max(0.5, Math.min(1, k));
    if (Math.abs(k - this.resScale) < 0.01) return;
    this.resScale = k;
    this.resize();
  }

  resize() {
    this.gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2) * this.resScale);
    this.gl.setSize(innerWidth, innerHeight);
    this.camera.aspect = innerWidth / innerHeight;
    if (this.fxPoints) this.fxPoints.material.uniforms.scale.value = innerHeight * this.gl.getPixelRatio() / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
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
    // the circuit draws its barriers as continuous walls (see path.walls), so
    // the overlapping collision boxes of that kind are skipped here
    const walls = world.road && world.road.walls;
    // merge every collider of a kind into one mesh (a race track has hundreds of barrier pieces)
    // (with city optimisation, one mesh per kind per city tile, so tiles out of view are skipped)
    const tiled = this.cityOpt && world.city, tileOf = (g) => {
      if (!tiled) return '';
      const a = g.attributes.position.array; let x = 0, z = 0;
      for (let i = 0; i < a.length; i += 3) { x += a[i]; z += a[i + 2]; }
      const n = a.length / 3 || 1;
      return '|' + Math.floor(x / n / CITY_OPT.TILE) + ',' + Math.floor(z / n / CITY_OPT.TILE);
    };
    const byKind = new Map(), edges = new Map(), stripes = [];
    for (const cv of world.convexes) {
      if (walls && cv.kind.startsWith('barrier')) continue;
      if (cv.kind === 'building') continue; // the city draws its own, with windows
      const g = convexGeometry(cv);
      const k = STATIC_MAT[cv.kind] ? cv.kind : 'block', t = tileOf(g);
      if (!byKind.has(k + t)) byKind.set(k + t, { k, pos: [], nrm: [] });
      const acc = byKind.get(k + t);
      acc.pos.push(g.attributes.position.array); acc.nrm.push(g.attributes.normal.array);
      if (!cv.kind.startsWith('barrier')) { if (!edges.has(t)) edges.set(t, []); edges.get(t).push(new THREE.EdgesGeometry(g, 25).attributes.position.array); }
      g.dispose();
      if (cv.stripes) for (const [a, b] of cv.stripes) stripes.push(...a, ...b);
    }
    const cat = (arrs) => { const out = new Float32Array(arrs.reduce((n, a) => n + a.length, 0)); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
    this.staticTiles = [];
    for (const acc of byKind.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(cat(acc.pos), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(cat(acc.nrm), 3));
      const m = new THREE.Mesh(g, STATIC_MAT[acc.k]);
      m.castShadow = true; m.receiveShadow = true;
      grp.add(m);
      if (tiled) { g.computeBoundingSphere(); this.staticTiles.push(m); }
    }
    for (const arrs of edges.values()) {
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(cat(arrs), 3));
      const l = new THREE.LineSegments(eg, edgeMat);
      grp.add(l);
      if (tiled) { eg.computeBoundingSphere(); this.staticTiles.push(l); }
    }
    if (stripes.length) {
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.Float32BufferAttribute(stripes.map((v, i) => (i % 3 === 1 ? v + 0.01 : v)), 3));
      grp.add(new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: '#2a2216' })));
    }
    if (walls) {
      const acc = { barrierA: [], barrierB: [] };
      for (const w of walls) {
        const a = wallGeometry(w);
        acc.barrierA.push(...a.barrierA);
        acc.barrierB.push(...a.barrierB);
      }
      for (const k of ['barrierA', 'barrierB']) {
        if (!acc[k].length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(acc[k], 3));
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, STATIC_MAT[k]);
        m.castShadow = true; m.receiveShadow = true;
        grp.add(m);
      }
    }
    if (world.road) grp.add(roadMesh(world.road));
    this.cityView = world.city ? new CityView(world.city, world, !!this.cityOpt) : null;
    // with city optimisation the haze comes in closer, hiding where the drawing stops
    this.scene.fog.near = tiled ? 110 : 140; this.scene.fog.far = tiled ? CITY_OPT.FAR + 40 : 650;
    if (this.cityView) grp.add(this.cityView.group);
    const tr = world.city && world.city.traffic;
    this.ghostView = tr && tr.ghosts ? new GhostView(this, tr) : null;
    if (this.ghostView) grp.add(this.ghostView.group);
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
    const v = { car, group: new THREE.Group(), chunks: [], wheels: null, mats: [], brakeMats: [], dented: false, sig: NaN, sphere: new THREE.Sphere() };
    // the car's own radius (plus room for it to bend): its meshes are culled against this sphere
    car.updateFrame && car.updateFrame();
    v.rad = 1.2 + Math.sqrt(Math.max(...car.shell.map((n) => (n.x - car.pos.x) ** 2 + (n.y - car.pos.y) ** 2 + (n.z - car.pos.z) ** 2)));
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
        // skin weights depend on the truss layout, so cache one set per detail level
        c.skins = c.skins || {};
        const key = part ? 'part' : car.detail;
        if (!c.skins[key]) c.skins[key] = skinWeights(c.pos, part ? part.nodes.map((n) => n.local) : shellRest, part ? part.nodes.length : 10);
        const sk = c.skins[key];
        const g = new THREE.BufferGeometry();
        const pos = new Float32Array(c.pos.length);
        pos.set(c.pos);
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(c.nrm), 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('uv', new THREE.BufferAttribute(c.uv, 2));
        let meshMat = v.mats[c.mat];
        if (c.brakeLights) {
          const baseMat = meshMat, brakeMat = baseMat.clone();
          brakeMat.emissive.set(0xff2018);
          brakeMat.emissiveMap = brakeMat.map;
          brakeMat.emissiveIntensity = 0;
          brakeMat.userData.base = { ...baseMat.userData.base };
          v.mats.push(brakeMat);
          v.brakeMats.push(brakeMat);
          // Put ordinary triangles first and taillight triangles second, then
          // use two material groups on this same skinned geometry.
          const ordered = new c.idx.constructor(c.idx.length);
          let o = 0;
          for (let pass = 0; pass < 2; pass++) for (let i = 0; i < c.idx.length; i += 3) {
            if ((c.brakeLights.mask[i / 3] === 1) !== (pass === 1)) continue;
            ordered[o++] = c.idx[i]; ordered[o++] = c.idx[i + 1]; ordered[o++] = c.idx[i + 2];
          }
          g.setIndex(new THREE.BufferAttribute(ordered, 1));
          const normalCount = c.idx.length - c.brakeLights.count * 3;
          if (normalCount) g.addGroup(0, normalCount, 0);
          g.addGroup(normalCount, c.brakeLights.count * 3, 1);
          meshMat = [baseMat, brakeMat];
        } else {
          g.setIndex(new THREE.BufferAttribute(c.idx, 1));
        }
        const mesh = new THREE.Mesh(g, meshMat);
        const glass = c.part.startsWith('glass');
        mesh.castShadow = !glass; mesh.receiveShadow = true;
        // culled against a sphere kept up to date each frame (updateCar), in the main view and the shadow pass
        mesh.frustumCulled = true;
        g.boundingSphere = v.sphere; // a bolted-on part goes with the car; once torn off it gets its own (updateCar)
        v.group.add(mesh);
        const ch = { src: c, sk, mesh, pos, nodes, part, glass, watch: null, broken: false, own: part ? new THREE.Sphere() : null };
        if (glass) ch.watch = glassWatch(car, sk);
        v.chunks.push(ch);
      }
      // a wheel can be several pieces (tyre, rim, disc, caliper): one group, moved as one
      v.wheels = car.wheels.map((w) => {
        const grp = new THREE.Group();
        for (const c of model.chunks) {
          if (c.part !== 'wheel:' + w.corner) continue;
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(c.pos, 3));
          g.setAttribute('normal', new THREE.BufferAttribute(c.nrm, 3));
          g.setAttribute('uv', new THREE.BufferAttribute(c.uv, 2));
          g.setIndex(new THREE.BufferAttribute(c.idx, 1));
          const m = new THREE.Mesh(g, v.mats[c.mat]);
          m.castShadow = true;
          grp.add(m);
        }
        v.group.add(grp);
        return grp;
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
    v.lines.frustumCulled = true;
    lg.boundingSphere = v.sphere;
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

  // hover jets: a glowing cone out of each folded wheel, along its own (maybe bent) axis, as long as it pushes
  updateFlames(v) {
    const car = v.car;
    if (!(car.fold > 0.6) && !v.flames) return;
    if (!v.flames) {
      if (!this.flameGeo) {
        this.flameGeo = new THREE.ConeGeometry(0.2, 1, 14, 1, true).translate(0, 0.5, 0);
        this.flameMats = [new THREE.MeshBasicMaterial({ color: 0x46c8ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
          new THREE.MeshBasicMaterial({ color: 0xfff1c0, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })];
      }
      v.flames = car.wheels.map(() => {
        const g = new THREE.Group(), o = new THREE.Mesh(this.flameGeo, this.flameMats[0]), i = new THREE.Mesh(this.flameGeo, this.flameMats[1]);
        i.scale.set(0.45, 0.55, 0.45);
        g.add(o, i); g.renderOrder = 3; v.group.add(g);
        return g;
      });
    }
    const on = car.fold > 0.6, Y = this._fy || (this._fy = new THREE.Vector3(0, 1, 0)), D = this._fd || (this._fd = new THREE.Vector3());
    const hoverT = car.mass * 9.81 / car.wheels.length;
    car.wheels.forEach((w, i) => {
      const g = v.flames[i], J = w.jet, n = w.node;
      const pw = car.remote ? 1 : J.T / hoverT;
      g.visible = on && n.links > 0 && pw > 0.02;
      if (!g.visible) return;
      D.set(-J.d[0], -J.d[1], -J.d[2]);
      g.quaternion.setFromUnitVectors(Y, D);
      const len = (0.5 + 0.9 * Math.sqrt(pw)) * (0.85 + 0.3 * Math.random());
      g.scale.set(0.8 + 0.4 * Math.min(1.5, pw), len, 0.8 + 0.4 * Math.min(1.5, pw));
      g.position.set(n.x + D.x * 0.12, n.y + D.y * 0.12, n.z + D.z * 0.12);
    });
  }

  disposeCar(v) {
    this.scene.remove(v.group);
    for (const ch of v.chunks) ch.mesh.geometry.dispose();
    if (v.wheels) for (const w of v.wheels) for (const m of w.children) m.geometry.dispose();
    for (const m of v.mats) m.dispose();
    v.lines.geometry.dispose(); v.lines.material.dispose();
  }

  updateCar(v, particles) {
    const car = v.car;
    const braking = car.ctrl.brake > 0 || (car.ctrl.handbrake > 0 && car.speedAbs > 0.5);
    for (const m of v.brakeMats) m.emissiveIntensity = braking ? 3 : 0;
    v.sphere.center.set(car.pos.x, car.pos.y, car.pos.z);
    v.sphere.radius = v.rad;
    // torn-off panels carry their own sphere; a car off screen and out of the shadow area isn't re-skinned
    let seen = this.sees(v.sphere);
    for (const ch of v.chunks) {
      if (!ch.part || ch.broken) continue;
      if (ch.part.gone) { ch.broken = true; ch.mesh.visible = false; continue; }
      if (ch.part.attached) { ch.mesh.geometry.boundingSphere = v.sphere; continue; }
      const S = (ch.mesh.geometry.boundingSphere = ch.own), N = ch.part.nodes;
      let x = 0, y = 0, z = 0;
      for (const n of N) { x += n.x; y += n.y; z += n.z; }
      S.center.set(x / N.length, y / N.length, z / N.length);
      let r = 0;
      for (const n of N) r = Math.max(r, (n.x - S.center.x) ** 2 + (n.y - S.center.y) ** 2 + (n.z - S.center.z) ** 2);
      S.radius = Math.sqrt(r) + 0.3;
      if (!seen && this.sees(S)) seen = true;
    }
    if (!seen) { v.sig = NaN; this.updateFlames(v); return; }
    const meshOn = v.chunks.length && v.chunks[0].mesh.parent && this.view !== 'wires';
    if (meshOn) {
      // skip re-skinning while the car (and its loose panels) sit still
      let sig = 0;
      for (const n of car.shell) sig += n.x * 1.3 + n.y * 1.7 + n.z;
      const parts = v.partList || (v.partList = Object.values(car.parts));
      for (const p of parts) for (const n of p.nodes) sig += n.x + n.y * 2.1 + n.z * 0.7;
      const moved = !(Math.abs(sig - v.sig) < 1e-5);
      v.sig = sig;
      if (!v.dented) v.dented = car.structBeams.some((b) => Math.abs(b.rest / b.rest0 - 1) > 0.006 || b.broken);
      if (moved) {
        // car rotation (model x = car's left = -r)
        const f = car.f, u = car.u, r = car.r;
        const R = v.R || (v.R = new Float32Array(9));
        R[0] = -r.x; R[1] = u.x; R[2] = f.x; R[3] = -r.y; R[4] = u.y; R[5] = f.y; R[6] = -r.z; R[7] = u.z; R[8] = f.z;
        // a dent changes the shape slowly next to how fast the car turns: work a dented chunk's normals out
        // afresh every few frames (staggered between chunks), and in between turn the ones we kept with the car.
        // Torn-off panels tumble on their own, so they're worked out every frame. Right after a new hit, every frame.
        const fresh = this.frameNo - (v.hitFrame ?? -99) < 20;
        if (car.body.brokenCount !== v.broken0) v.hitFrame = this.frameNo;
        v.broken0 = car.body.brokenCount;
        v.chunks.forEach((ch, ci) => {
          if (ch.broken) return;
          skin(ch.sk, ch.nodes, ch.pos);
          const g = ch.mesh.geometry, nrm = g.attributes.normal;
          g.attributes.position.needsUpdate = true;
          const free = ch.part && !ch.part.attached;
          if (free) g.computeVertexNormals();
          else if (!v.dented) rotateNormals(ch.src.nrm, nrm.array, R);
          else if (fresh || !ch.localNrm || (this.frameNo + ci) % 4 === 0) {
            g.computeVertexNormals();
            unrotateNormals(nrm.array, ch.localNrm || (ch.localNrm = new Float32Array(nrm.array.length)), R);
          } else rotateNormals(ch.localNrm, nrm.array, R);
          nrm.needsUpdate = true;
        });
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
    this.updateFlames(v);
    if (v.wheels) {
      const f = car.f, r = car.r, u = car.u;
      const T = this._wt || (this._wt = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), spinQ: new THREE.Quaternion(), X: new THREE.Vector3(1, 0, 0),
        H: new THREE.Vector3(), U: new THREE.Vector3(), A: new THREE.Vector3(), U2: new THREE.Vector3(),
        JX: new THREE.Vector3(), JY: new THREE.Vector3(), JZ: new THREE.Vector3(), q2: new THREE.Quaternion() });
      const { m, q, spinQ, X, H, U, A, U2, JX, JY, JZ, q2 } = T;
      U.set(u.x, u.y, u.z);
      car.wheels.forEach((w, i) => {
        const mesh = v.wheels[i], n = w.node;
        const ang = n.links > 0 ? w.ang : 0;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        H.set(f.x * ca - r.x * sa, f.y * ca - r.y * sa, f.z * ca - r.z * sa);
        A.crossVectors(U, H).normalize();
        U2.crossVectors(H, A);
        m.makeBasis(A, U2, H);
        q.setFromRotationMatrix(m);
        if (car.fold > 0 && w.jet) {
          // hover: the wheel folds flat, hub face down, along its jet's own (maybe bent) axis
          const d = w.jet.d;
          JX.set(-d[0] * w.side, -d[1] * w.side, -d[2] * w.side);
          JZ.set(f.x, f.y, f.z); JZ.addScaledVector(JX, -JZ.dot(JX)).normalize();
          JY.crossVectors(JZ, JX);
          m.makeBasis(JX, JY, JZ);
          q2.setFromRotationMatrix(m);
          const t = car.fold, e = t * t * (3 - 2 * t);
          q.slerp(q2, e);
        }
        spinQ.setFromAxisAngle(X, w.spin);
        mesh.quaternion.copy(q).multiply(spinQ);
        mesh.position.set(n.x, n.y, n.z);
      });
    }
    if (v.lines.visible) {
      const P = v.lpos, C = v.lcol, base = v.base, c = this._lc || (this._lc = new THREE.Color());
      let k = 0;
      const put = (b, bolt) => {
        if (b.broken || b.pushOnly || k >= P.length) return;
        // a door's check strap shows (like a bolt) while it's holding the door
        if (b.pullOnly && (b.a.x - b.b.x) ** 2 + (b.a.y - b.b.y) ** 2 + (b.a.z - b.b.z) ** 2 < (b.rest * 0.97) ** 2) return;
        if (b.pullOnly) bolt = true;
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
      for (const p of v.partList || (v.partList = Object.values(car.parts))) if (!p.attached) for (const b of p.beams) put(b, false);
      const g = v.lines.geometry;
      g.setDrawRange(0, k / 3);
      upload(g.attributes.position, k); upload(g.attributes.color, k);
    }
  }

  // is this sphere in the camera's view or in the sun's shadow box (as of the last frame)?
  sees(sphere) {
    return this.frustum.intersectsSphere(sphere) || (this.gl.shadowMap.enabled && this.shadowFrustum.intersectsSphere(sphere));
  }

  // city optimisation on or off: the city's drawing is rebuilt (next frame)
  setCityOpt(on) {
    on = !!on;
    if (this.cityOpt === on) return;
    this.cityOpt = on;
    if (this.world && this.world.city) this.world = null;
  }

  // shadow quality: 'high' (2048 map), 'low' (1024) or 'off'
  setShadows(q) {
    const on = q !== 'off', gl = this.gl, sun = this.sun;
    if (gl.shadowMap.enabled !== on) {
      gl.shadowMap.enabled = on;
      // every material has to be rebuilt with (or without) shadow lookups
      this.scene.traverse((o) => { const m = o.material; if (m) for (const x of Array.isArray(m) ? m : [m]) x.needsUpdate = true; });
    }
    sun.castShadow = on;
    const size = q === 'low' ? 1024 : 2048;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    }
  }

  // screen position of a world point: [x, y] in CSS pixels, or null if behind the camera
  project(x, y, z) {
    const v = (this._pv || (this._pv = new THREE.Vector3())).set(x, y, z).project(this.camera);
    if (v.z > 1) return null;
    const r = this.gl.domElement.getBoundingClientRect();
    return [r.left + (v.x * 0.5 + 0.5) * r.width, r.top + (-v.y * 0.5 + 0.5) * r.height];
  }

  draw(world, cars, particles, opts = {}) {
    this.frameNo = (this.frameNo || 0) + 1;
    if (world !== this.world) this.buildWorld(world);
    if (this.cityView) this.cityView.update(this.camera.position);
    if (this.staticTiles && this.staticTiles.length) {
      const cp = this.camera.position;
      for (const m of this.staticTiles) { const S = m.geometry.boundingSphere; m.visible = Math.hypot(S.center.x - cp.x, S.center.z - cp.z) - S.radius < CITY_OPT.FAR; }
    }
    if (this.ghostView) this.ghostView.update();
    for (const car of cars) {
      let v = this.carViews.get(car);
      if (!v) { v = this.makeCar(car); this.carViews.set(car, v); }
      this.updateCar(v, particles);
    }
    // cars that left (multiplayer)
    if (this.carViews.size > cars.length) {
      const live = new Set(cars);
      for (const [car, v] of this.carViews) if (!live.has(car)) { this.disposeCar(v); this.carViews.delete(car); }
    }
    // sparks
    let k = 0;
    const SP = this.sparkPos, SC = this.sparkCol;
    const put6 = (A, i, a, b, c, d, e, f) => { A[i] = a; A[i + 1] = b; A[i + 2] = c; A[i + 3] = d; A[i + 4] = e; A[i + 5] = f; };
    for (const p of particles) {
      if (k >= SP.length) break;
      const s = 0.03;
      if (p.glass) put6(SP, k, p.x, p.y, p.z, p.x + 0.04, p.y + 0.03, p.z + 0.02);
      // jet streaks: orientation comes from the exhaust pipe (or jet axis), so drifting doesn't skew them
      else if (p.dx !== undefined) put6(SP, k, p.x, p.y, p.z, p.x + p.dx, p.y + p.dy, p.z + p.dz);
      else put6(SP, k, p.x, p.y, p.z, p.x - p.vx * s, p.y - p.vy * s, p.z - p.vz * s);
      if (p.glass) {
        const a = Math.min(1, p.life) * 0.8;
        put6(SC, k, 0.7 * a, 0.9 * a, a, 0.5 * a, 0.7 * a, 0.8 * a);
      } else if (p.life > 0.25) put6(SC, k, 1, 0.95, 0.7, 1, 0.6, 0.2);
      else put6(SC, k, 1, 0.5, 0.1, 0.4, 0.1, 0);
      k += 6;
    }
    const sg = this.sparks.geometry;
    sg.setDrawRange(0, k / 3);
    upload(sg.attributes.position, k); upload(sg.attributes.color, k);

    // smoke / dust / debris
    if (opts.fx) {
      const F = opts.fx, P = this.fxPos, C = this.fxCol, Z = this.fxSize, X = this.fxSoft;
      let n = 0;
      for (const p of F) {
        if (n >= Z.length) break;
        const t = p.life / p.max;
        P[n * 3] = p.x; P[n * 3 + 1] = p.y; P[n * 3 + 2] = p.z;
        Z[n] = p.size * (1 + p.grow * t);
        if (p.kind === 'debris') {
          const o = n * 4; C[o] = p.shade; C[o + 1] = p.shade; C[o + 2] = p.shade * 1.05; C[o + 3] = Math.min(1, (1 - t) * 4); X[n] = 0;
        } else if (p.kind === 'water') {
          const o = n * 4; C[o] = 0.72; C[o + 1] = 0.84; C[o + 2] = 0.95; C[o + 3] = 0.55 * Math.min(1, p.life * 10) * (1 - t); X[n] = 1;
        } else {
          const fade = Math.min(1, p.life * 8) * (1 - t);
          const a = p.kind === 'wreck' ? 0.6 : p.kind === 'smoke' ? 0.5 : 0.42;
          const r = p.kind === 'dust' ? p.shade * 1.08 : p.shade, g = p.kind === 'dust' ? p.shade * 0.98 : p.shade, b = p.kind === 'dust' ? p.shade * 0.85 : p.shade * 1.02;
          const o = n * 4; C[o] = r; C[o + 1] = g; C[o + 2] = b; C[o + 3] = a * fade; X[n] = 1;
        }
        n++;
      }
      const g = this.fxPoints.geometry;
      g.setDrawRange(0, n);
      upload(g.attributes.position, n * 3); upload(g.attributes.color, n * 4); upload(g.attributes.size, n); upload(g.attributes.soft, n);
    }

    // camera
    const c = this.cam, cam = this.camera;
    const sh = this.shake > 0.001 ? this.shake : 0;
    cam.position.set(c.x + (Math.random() - 0.5) * sh, c.y + (Math.random() - 0.5) * sh, c.z + (Math.random() - 0.5) * sh);
    cam.lookAt(c.tx, c.ty, c.tz);
    // sun follows the action
    // move the shadow area in whole shadow-map texels (in the light's own frame) so shadow edges don't shimmer
    const L = this._lb || (this._lb = (() => {
      const d = new THREE.Vector3(30, 60, 20).normalize();
      const rt = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), d).normalize();
      return { d, rt, up: new THREE.Vector3().crossVectors(d, rt) };
    })());
    const sc = this.sun.shadow.camera, texel = (sc.right - sc.left) / this.sun.shadow.mapSize.x;
    const tv = new THREE.Vector3(c.tx, c.ty, c.tz);
    const a = Math.round(tv.dot(L.rt) / texel) * texel, b = Math.round(tv.dot(L.up) / texel) * texel, dd = tv.dot(L.d);
    tv.copy(L.rt).multiplyScalar(a).addScaledVector(L.up, b).addScaledVector(L.d, dd);
    this.sun.target.position.copy(tv);
    this.sun.position.copy(tv).addScaledVector(L.d, Math.hypot(30, 60, 20));

    this.gl.render(this.scene, cam);
    // for next frame's culling of car skinning (sees)
    cam.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this._pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const scam = this.sun.shadow.camera;
    scam.updateMatrixWorld();
    this.shadowFrustum.setFromProjectionMatrix(this._pm.multiplyMatrices(scam.projectionMatrix, scam.matrixWorldInverse));
  }
}
