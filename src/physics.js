// Soft-body "node & beam" physics.
// Verlet integration + position-based beam constraints with plasticity and fracture.
// No DOM access here, so it can run headless (node) for testing.

export const GRAVITY = 9.81;
export const SUBSTEP = 1 / 720; // fixed physics substep (seconds)

let NEXT_ID = 0;

export class Node {
  constructor(x, y, z, o = {}) {
    this.id = NEXT_ID++;
    this.x = x; this.y = y; this.z = z;
    this.px = x; this.py = y; this.pz = z;
    this.mass = o.mass ?? 1;
    this.pin = !!o.pin;        // fixed in place (the ground end of a bolted-down prop): never moves
    this.im = this.pin ? 0 : 1 / this.mass;
    this.r = o.r ?? 0.25;      // radius vs. static world
    this.hr = o.hr ?? 0.42;    // radius vs. other bodies
    this.mu = o.mu ?? 0.5;     // friction vs. static world
    this.body = null;
    this.contact = false;
    this.nx = 0; this.ny = 1; this.nz = 0; // last contact normal
    this.jn = 0;               // normal push from contacts this substep (m of velocity*h): load = mass*jn/h^2
    this.links = 0;            // intact beams attached
    // set by car.js (declared here so every node has the same shape, which keeps the hot loops fast)
    this.local = null; this.g = null; this.part = null; this.wheel = false; this.roof = false; this.structBeams = null;
    this.ri = 0; // index in its car's allNodes (multiplayer snapshots)
  }
}

export class Beam {
  constructor(a, b, o = {}) {
    this.a = a; this.b = b;
    const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    this.rest = d; this.rest0 = d;
    this.k = o.k ?? 1;                 // stiffness 0..1 (fraction projected per iteration)
    this.compliance = o.compliance ?? 0; // XPBD compliance (1/spring stiffness); 0 = rigid link
    this.damp = o.damp ?? 0;           // fraction of stretch-velocity removed per substep
    this.yieldS = o.yieldS ?? 0.02;    // strain before permanent deformation
    this.plastic = o.plastic ?? 0.6;   // how fast rest length flows past yield
    this.breakS = o.breakS ?? 0.45;    // total stretch (vs. original) that snaps it
    this.breakC = o.breakC ?? 0;       // total compression that snaps it (0 = never)
    this.breakP = o.breakP ?? 0;       // permanent length change (m) that snaps it (0 = never)
    this.bolt = !!o.bolt;
    this.pushOnly = !!o.pushOnly;
    this.pullOnly = !!o.pullOnly;      // a strap: only resists being stretched past its rest length      // a stop: only resists being squashed below its rest length
    this.crush = o.crush ?? 0;         // anchor-crush strain that tears it out (bolts; 0 = default)              // holds a detachable part on
    this.minRatio = o.minRatio ?? 0.3;
    this.maxRatio = o.maxRatio ?? 1.4;
    this.internal = !!o.internal;      // render hint
    this.solid = !!o.solid;            // collides with other bodies' joints
    this.broken = false;
    this.strain = 0;
    this.part = null; this.onBreak = null;
    a.links++; b.links++;
  }
}

export class Body {
  constructor() {
    this.nodes = [];
    this.beams = [];
    this.minX = 0; this.minY = 0; this.minZ = 0;
    this.maxX = 0; this.maxY = 0; this.maxZ = 0;
    this.brokenCount = 0;
    this.car = null; this.part = null; this.ignore = null;
    this.fixed = false; // bolted to the ground (a city prop still standing): skips other fixed bodies
    this.touchT = -1; // world time of the last contact with another body
  }
  addNode(n) { n.body = this; this.nodes.push(n); return n; }
  addBeam(b) { this.beams.push(b); return b; }
  updateAABB() {
    let a = Infinity, b = Infinity, c = Infinity, d = -Infinity, e = -Infinity, f = -Infinity;
    for (const n of this.nodes) {
      if (n.x < a) a = n.x; if (n.x > d) d = n.x;
      if (n.y < b) b = n.y; if (n.y > e) e = n.y;
      if (n.z < c) c = n.z; if (n.z > f) f = n.z;
    }
    this.minX = a; this.minY = b; this.minZ = c;
    this.maxX = d; this.maxY = e; this.maxZ = f;
  }
}

// ---------- Static convex colliders (planes) ----------

export class Convex {
  // planes: [{x,y,z,d}] outward normals, inside when dot(n,p) - d < 0
  constructor(planes, verts, edges, kind = 'block') {
    this.planes = planes;
    this.verts = verts;
    this.edges = edges;
    this.kind = kind;
    let cx = 0, cy = 0, cz = 0;
    for (const v of verts) { cx += v[0]; cy += v[1]; cz += v[2]; }
    cx /= verts.length; cy /= verts.length; cz /= verts.length;
    let r = 0;
    for (const v of verts) r = Math.max(r, Math.hypot(v[0] - cx, v[1] - cy, v[2] - cz));
    this.cx = cx; this.cy = cy; this.cz = cz; this.rad = r;
  }
}

function plane(nx, ny, nz, px, py, pz) {
  const l = Math.hypot(nx, ny, nz);
  nx /= l; ny /= l; nz /= l;
  return { x: nx, y: ny, z: nz, d: nx * px + ny * py + nz * pz };
}

// local (lx,ly,lz) about origin (ox,oy,oz) rotated by yaw around Y
function xf(ox, oy, oz, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return {
    p: (lx, ly, lz) => [ox + lx * c + lz * s, oy + ly, oz - lx * s + lz * c],
    d: (lx, ly, lz) => [lx * c + lz * s, ly, -lx * s + lz * c],
  };
}

const BOX_EDGES = [[0,1],[1,3],[3,2],[2,0],[4,5],[5,7],[7,6],[6,4],[0,4],[1,5],[2,6],[3,7]];

export function boxConvex(cx, cy, cz, hx, hy, hz, yaw = 0, grounded = true) {
  const T = xf(cx, cy, cz, yaw);
  const verts = [];
  for (const sy of [-1, 1]) for (const sz of [-1, 1]) for (const sx of [-1, 1]) verts.push(T.p(sx * hx, sy * hy, sz * hz));
  const planes = [];
  for (const [ax, ay, az, h] of [[1,0,0,hx],[-1,0,0,hx],[0,0,1,hz],[0,0,-1,hz],[0,1,0,hy],[0,-1,0,hy]]) {
    if (grounded && ay === -1 && cy - hy <= 0.01) continue; // sits on ground: no bottom face
    const n = T.d(ax, ay, az);
    const p = T.p(ax * h, ay * h, az * h);
    planes.push(plane(n[0], n[1], n[2], p[0], p[1], p[2]));
  }
  return new Convex(planes, verts, BOX_EDGES, 'block');
}

// Box with arbitrary unit axes ex, ey, ez (for pieces of a sloping road, rails and blocks on it)
export function orientedBoxConvex(c, ex, ey, ez, hx, hy, hz, kind = 'block') {
  const P = (a, b, d) => [c[0] + ex[0] * a + ey[0] * b + ez[0] * d, c[1] + ex[1] * a + ey[1] * b + ez[1] * d, c[2] + ex[2] * a + ey[2] * b + ez[2] * d];
  const verts = [];
  for (const sy of [-1, 1]) for (const sz of [-1, 1]) for (const sx of [-1, 1]) verts.push(P(sx * hx, sy * hy, sz * hz));
  const planes = [];
  for (const [ax, h, sg] of [[ex, hx, 1], [ex, hx, -1], [ez, hz, 1], [ez, hz, -1], [ey, hy, 1], [ey, hy, -1]]) {
    const n = [ax[0] * sg, ax[1] * sg, ax[2] * sg];
    planes.push(plane(n[0], n[1], n[2], c[0] + n[0] * h, c[1] + n[1] * h, c[2] + n[2] * h));
  }
  const cv = new Convex(planes, verts, BOX_EDGES, kind);
  cv.P = P;
  // pieces laid end to end (road slabs, rails): their end faces are hidden in the next piece and must not push
  cv.seam = () => { planes[2].seam = planes[3].seam = true; return cv; };
  return cv;
}

// A road piece from A to B (points [x,y,z]) whose ends are mitred against the pieces before and after it
// (dirIn, dirOut: unit directions of the neighbours), so a chain of them is one smooth surface with no lips.
// Top face runs through A-B; the piece is 2*hw wide and `thick` deep. End faces never push (seams).
export function roadPieceConvex(A, B, dirIn, dirOut, hw, thick, kind = 'road') {
  let ez = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
  const L = Math.hypot(...ez); ez = ez.map((v) => v / L);
  let ex = [ez[2], 0, -ez[0]]; const lx = Math.hypot(...ex); ex = ex.map((v) => v / lx);
  const ey = [ez[1] * ex[2] - ez[2] * ex[1], ez[2] * ex[0] - ez[0] * ex[2], ez[0] * ex[1] - ez[1] * ex[0]];
  const nrm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const nA = nrm([dirIn[0] + ez[0], dirIn[1] + ez[1], dirIn[2] + ez[2]]);   // miter at A (pointing forward)
  const nB = nrm([ez[0] + dirOut[0], ez[1] + dirOut[1], ez[2] + dirOut[2]]); // miter at B
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const corner = (lat, up, P, n) => {
    const Q = [A[0] + ex[0] * lat + ey[0] * up, A[1] + ex[1] * lat + ey[1] * up, A[2] + ex[2] * lat + ey[2] * up];
    const t = dot([P[0] - Q[0], P[1] - Q[1], P[2] - Q[2]], n) / dot(ez, n);
    return [Q[0] + ez[0] * t, Q[1] + ez[1] * t, Q[2] + ez[2] * t];
  };
  const verts = [];
  for (const up of [-thick, 0]) for (const [P, n] of [[A, nA], [B, nB]]) for (const lat of [-hw, hw]) verts.push(corner(lat, up, P, n));
  const planes = [
    plane(ex[0], ex[1], ex[2], A[0] + ex[0] * hw, A[1] + ex[1] * hw, A[2] + ex[2] * hw),
    plane(-ex[0], -ex[1], -ex[2], A[0] - ex[0] * hw, A[1] - ex[1] * hw, A[2] - ex[2] * hw),
    plane(nB[0], nB[1], nB[2], B[0], B[1], B[2]),
    plane(-nA[0], -nA[1], -nA[2], A[0], A[1], A[2]),
    plane(ey[0], ey[1], ey[2], A[0], A[1], A[2]),
    plane(-ey[0], -ey[1], -ey[2], A[0] - ey[0] * thick, A[1] - ey[1] * thick, A[2] - ey[2] * thick),
  ];
  planes[2].seam = planes[3].seam = true;
  const cv = new Convex(planes, verts, BOX_EDGES, kind);
  cv.frame = { ex, ey, ez };
  return cv;
}

// Ramp rising along local +z from (ox,0,oz): width w, length L, height H.
export function wedgeConvex(ox, oz, w, L, H, yaw = 0) {
  const T = xf(ox, 0, oz, yaw);
  const hw = w / 2;
  const verts = [
    T.p(-hw, 0, 0), T.p(hw, 0, 0),
    T.p(-hw, 0, L), T.p(hw, 0, L),
    T.p(-hw, H, L), T.p(hw, H, L),
  ];
  const edges = [[0,1],[2,3],[4,5],[0,2],[1,3],[0,4],[1,5],[2,4],[3,5]];
  const planes = [];
  let n = T.d(0, 1, -H / L); let p = T.p(0, 0, 0);
  planes.push(plane(n[0], n[1], n[2], p[0], p[1], p[2]));           // slope
  n = T.d(0, 0, 1); p = T.p(0, 0, L);
  planes.push(plane(n[0], n[1], n[2], p[0], p[1], p[2]));           // back
  n = T.d(1, 0, 0); p = T.p(hw, 0, 0);
  planes.push(plane(n[0], n[1], n[2], p[0], p[1], p[2]));           // side
  n = T.d(-1, 0, 0); p = T.p(-hw, 0, 0);
  planes.push(plane(n[0], n[1], n[2], p[0], p[1], p[2]));           // side
  const c = new Convex(planes, verts, edges, 'ramp');
  // ramp lines (for rendering the surface)
  c.stripes = [];
  for (let i = 1; i < 6; i++) {
    const t = i / 6;
    c.stripes.push([T.p(-hw, H * t, L * t), T.p(hw, H * t, L * t)]);
  }
  return c;
}

// Regular-polygon prism (pillar)
export function prismConvex(cx, cz, radius, height, sides = 8, yaw = 0) {
  const verts = [], planes = [], edges = [];
  for (let i = 0; i < sides; i++) {
    const a = yaw + (i / sides) * Math.PI * 2;
    verts.push([cx + Math.cos(a) * radius, 0, cz + Math.sin(a) * radius]);
  }
  for (let i = 0; i < sides; i++) {
    const v = verts[i];
    verts.push([v[0], height, v[2]]);
  }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    edges.push([i, j], [i + sides, j + sides], [i, i + sides]);
    const a = yaw + ((i + 0.5) / sides) * Math.PI * 2;
    const nx = Math.cos(a), nz = Math.sin(a);
    const apo = radius * Math.cos(Math.PI / sides);
    planes.push(plane(nx, 0, nz, cx + nx * apo, 0, cz + nz * apo));
  }
  planes.push(plane(0, 1, 0, cx, height, cz));
  return new Convex(planes, verts, edges, 'pillar');
}

// ---------- World ----------

export class World {
  constructor() {
    this.bodies = [];
    this.convexes = [];
    this.controllers = []; // objects with applyForces(h)
    this.h = SUBSTEP;
    this.iterations = 2;
    this.beamRadius = 0.2;   // wires collide as capsules of this radius
    this.damping = 0.999992;
    this.events = [];      // impact events, drained by the game each frame
    this.time = 0;
  }

  addBody(b) { this.bodies.push(b); return b; }
  addConvex(c) { this.convexes.push(c); this._grid = null; return c; }

  // uniform grid over x/z so each node only tests the colliders near it
  buildGrid() {
    const CS = (this._cs = 10), g = (this._grid = new Map());
    const pad = 0.5;
    this.convexes.forEach((cv) => {
      const x0 = Math.floor((cv.cx - cv.rad - pad) / CS), x1 = Math.floor((cv.cx + cv.rad + pad) / CS);
      const z0 = Math.floor((cv.cz - cv.rad - pad) / CS), z1 = Math.floor((cv.cz + cv.rad + pad) / CS);
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const k = i * 100003 + j;
        let l = g.get(k); if (!l) g.set(k, (l = []));
        l.push(cv);
      }
    });
  }

  // height of the highest surface under (x, z) at or below `maxY` (the ground is 0): for putting a car back
  // on whatever it was on (a roof, a ramp, a deck) rather than dropping it to the street
  surfaceAt(x, z, maxY = Infinity) {
    if (!this._grid) this.buildGrid();
    const l = this._grid.get(Math.floor(x / this._cs) * 100003 + Math.floor(z / this._cs)) || [];
    let best = 0;
    for (const cv of l) {
      let top = Infinity, bottom = -Infinity, inside = true;
      for (const p of cv.planes) {
        const rest = p.d - p.x * x - p.z * z; // p.y * y < rest
        if (Math.abs(p.y) < 1e-6) { if (rest < 0) { inside = false; break; } continue; }
        const yb = rest / p.y;
        if (p.y > 0) top = Math.min(top, yb); else bottom = Math.max(bottom, yb);
      }
      if (!inside || top === Infinity || top <= Math.max(0, bottom) || top > maxY) continue;
      if (top > best) best = top;
    }
    return best;
  }

  step(dt) {
    const n = Math.max(1, Math.round(dt / this.h));
    const h = this.h;
    for (let s = 0; s < n; s++) {
      for (const c of this.controllers) c.applyForces(h);
      this.integrate(h);
      for (let it = 0; it < this.iterations; it++) this.solveBeams(it === 0, h);
      this.collideBodies(h);
      this.collideStatic(h);
      this.time += h;
    }
  }

  integrate(h) {
    const g = -GRAVITY * h * h;
    const damp = this.damping;
    for (const b of this.bodies) {
      for (const n of b.nodes) {
        if (n.pin) { n.x = n.px; n.y = n.py; n.z = n.pz; continue; }
        const vx = (n.x - n.px) * damp, vy = (n.y - n.py) * damp, vz = (n.z - n.pz) * damp;
        n.px = n.x; n.py = n.y; n.pz = n.z;
        n.x += vx; n.y += vy + g; n.z += vz;
        n.contact = false; n.jn = 0;
      }
    }
  }

  solveBeams(first, h) {
    const ih2 = 1 / (h * h);
    for (const body of this.bodies) {
      const beams = body.beams;
      for (let i = 0; i < beams.length; i++) {
        const b = beams[i];
        if (b.broken) continue;
        const A = b.a, B = b.b;
        const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z;
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 1e-9) continue;
        if (b.pushOnly || b.pullOnly) {
          // stops (e.g. where a hood rests) push only; straps (a door's check strap) pull only: no plasticity, no breaking
          if (b.pushOnly ? len >= b.rest : len <= b.rest) continue;
          const c = (len - b.rest) / (len * (A.im + B.im + b.compliance * ih2));
          A.x += dx * c * A.im; A.y += dy * c * A.im; A.z += dz * c * A.im;
          B.x -= dx * c * B.im; B.y -= dy * c * B.im; B.z -= dz * c * B.im;
          continue;
        }
        if (first) {
          const strain = (len - b.rest) / b.rest;
          b.strain = strain;
          if (strain > b.yieldS) b.rest += (strain - b.yieldS) * b.rest * b.plastic;
          else if (strain < -b.yieldS) b.rest += (strain + b.yieldS) * b.rest * b.plastic;
          const lo = b.rest0 * b.minRatio, hi = b.rest0 * b.maxRatio;
          if (b.rest < lo) b.rest = lo; else if (b.rest > hi) b.rest = hi;
          if (len > b.rest0 * (1 + b.breakS) || (b.breakC > 0 && len < b.rest0 * (1 - b.breakC)) ||
              (b.breakP > 0 && Math.abs(b.rest - b.rest0) > b.breakP)) {
            b.broken = true;
            A.links--; B.links--;
            body.brokenCount++;
            if (b.bolt && b.onBreak) b.onBreak(b);
            if (this.events.length < 256) this.events.push({ type: 'snap', x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, z: (A.z + B.z) / 2, speed: 10, body });
            continue;
          }
        }
        const w = A.im + B.im;
        if (first && b.damp > 0) {
          // damp relative velocity along the beam (shock absorber)
          const ux = dx / len, uy = dy / len, uz = dz / len;
          const rd = ((B.x - B.px) - (A.x - A.px)) * ux + ((B.y - B.py) - (A.y - A.py)) * uy + ((B.z - B.pz) - (A.z - A.pz)) * uz;
          const q = (rd * b.damp) / w;
          A.px -= ux * q * A.im; A.py -= uy * q * A.im; A.pz -= uz * q * A.im;
          B.px += ux * q * B.im; B.py += uy * q * B.im; B.pz += uz * q * B.im;
        }
        const c = (b.k * (len - b.rest)) / (len * (w + b.compliance * ih2));
        const ca = c * A.im, cb = c * B.im;
        A.x += dx * ca; A.y += dy * ca; A.z += dz * ca;
        B.x -= dx * cb; B.y -= dy * cb; B.z -= dz * cb;
      }
    }
  }

  collideStatic(h) {
    if (!this._grid) this.buildGrid();
    const grid = this._grid, CS = this._cs, NONE = [];
    for (const body of this.bodies) {
      for (const n of body.nodes) {
        if (n.pin) continue;
        // ground plane
        if (n.y < n.r) {
          const depth = n.r - n.y;
          const vin = -(n.y - n.py) / h;
          n.y = n.r;
          this.contactResponse(n, 0, 1, 0, depth);
          if (vin > 7 && this.events.length < 256) this.events.push({ type: 'hit', x: n.x, y: 0.02, z: n.z, speed: vin, body });
        }
        const convexes = grid.get(Math.floor(n.x / CS) * 100003 + Math.floor(n.z / CS)) || NONE;
        for (let ci = 0; ci < convexes.length; ci++) {
          const cv = convexes[ci];
          const ex = n.x - cv.cx, ey = n.y - cv.cy, ez = n.z - cv.cz;
          const rr = cv.rad + n.r;
          if (ex * ex + ey * ey + ez * ez > rr * rr) continue;
          let best = -Infinity, bp = null;
          const planes = cv.planes;
          for (let i = 0; i < planes.length; i++) {
            const p = planes[i];
            const s = p.x * n.x + p.y * n.y + p.z * n.z - p.d;
            if (s >= n.r) { bp = null; best = Infinity; break; }
            if (s > best && !p.seam) { best = s; bp = p; } // seam faces (joints between road pieces) never push
          }
          if (!bp) continue;
          const push = n.r - best;
          const vin = -((n.x - n.px) * bp.x + (n.y - n.py) * bp.y + (n.z - n.pz) * bp.z) / h;
          n.x += bp.x * push; n.y += bp.y * push; n.z += bp.z * push;
          this.contactResponse(n, bp.x, bp.y, bp.z, push);
          if (vin > 7 && this.events.length < 256) this.events.push({ type: 'hit', x: n.x - bp.x * n.r, y: n.y - bp.y * n.r, z: n.z - bp.z * n.r, speed: vin, body });
        }
      }
    }
  }

  // inelastic normal response + Coulomb-style positional friction
  contactResponse(n, nx, ny, nz, depth) {
    let vx = n.x - n.px, vy = n.y - n.py, vz = n.z - n.pz;
    const vn = vx * nx + vy * ny + vz * nz;
    n.jn += depth + (vn < 0 ? -vn : 0);
    if (vn < 0) { n.px += nx * vn; n.py += ny * vn; n.pz += nz * vn; vx -= nx * vn; vy -= ny * vn; vz -= nz * vn; }
    const vn2 = vx * nx + vy * ny + vz * nz;
    const tx = vx - nx * vn2, ty = vy - ny * vn2, tz = vz - nz * vn2;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl > 1e-12) {
      const maxF = n.mu * depth;
      const k = tl <= maxF ? 1 : maxF / tl;
      n.px += tx * k; n.py += ty * k; n.pz += tz * k;
    }
    n.contact = true;
    n.nx = nx; n.ny = ny; n.nz = nz;
  }

  collideBodies(h) {
    const bodies = this.bodies;
    for (const b of bodies) b.updateAABB();
    const pad = 0.6;
    for (let i = 0; i < bodies.length; i++) {
      const A = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const B = bodies[j];
        if (A.ignore === B || B.ignore === A) continue;
        if (A.fixed && B.fixed) continue; // two bolted-down props
        if (A.maxX + pad < B.minX || B.maxX + pad < A.minX ||
            A.maxY + pad < B.minY || B.maxY + pad < A.minY ||
            A.maxZ + pad < B.minZ || B.maxZ + pad < A.minZ) continue;
        this.collidePair(A, B, h);
      }
    }
  }

  collidePair(A, B, h) {
    // limit candidates to nodes inside the overlap region
    const pad = 0.6;
    const box = this._box || (this._box = [0, 0, 0, 0, 0, 0]);
    box[0] = Math.max(A.minX, B.minX) - pad; box[1] = Math.min(A.maxX, B.maxX) + pad;
    box[2] = Math.max(A.minY, B.minY) - pad; box[3] = Math.min(A.maxY, B.maxY) + pad;
    box[4] = Math.max(A.minZ, B.minZ) - pad; box[5] = Math.min(A.maxZ, B.maxZ) + pad;
    const inBox = (q) => q.x > box[0] && q.x < box[1] && q.y > box[2] && q.y < box[3] && q.z > box[4] && q.z < box[5];
    const ca = this._ca || (this._ca = []), cb = this._cb || (this._cb = []);
    ca.length = 0; cb.length = 0;
    for (const q of A.nodes) if (inBox(q)) ca.push(q);
    for (const q of B.nodes) if (inBox(q)) cb.push(q);
    if (!ca.length || !cb.length) return;
    const hit = this._hit || (this._hit = { v: 0, x: 0, y: 0, z: 0, n: 0 });
    hit.v = 0; hit.n = 0;
    // joint vs joint
    for (const p of ca) {
      for (let k = 0; k < cb.length; k++) {
        const q = cb[k];
        const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z;
        const R = p.hr + q.hr;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R || d2 < 1e-12) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d, ny = dy / d, nz = dz / d;
        const w = p.im + q.im;
        if (w <= 0) continue; // two pinned anchors
        const pen = R - d;
        // relative displacement this step (q relative to p)
        const rvx = (q.x - q.px) - (p.x - p.px), rvy = (q.y - q.py) - (p.y - p.py), rvz = (q.z - q.pz) - (p.z - p.pz);
        const vn = rvx * nx + rvy * ny + rvz * nz;
        // separate without injecting velocity (move previous positions too)
        const sp = pen / w;
        const pa = sp * p.im, qa = sp * q.im;
        p.x -= nx * pa; p.y -= ny * pa; p.z -= nz * pa; p.px -= nx * pa; p.py -= ny * pa; p.pz -= nz * pa;
        q.x += nx * qa; q.y += ny * qa; q.z += nz * qa; q.px += nx * qa; q.py += ny * qa; q.pz += nz * qa;
        // inelastic: cancel closing velocity
        if (vn < 0) {
          const j = -vn / w;
          p.px += nx * j * p.im; p.py += ny * j * p.im; p.pz += nz * j * p.im;
          q.px -= nx * j * q.im; q.py -= ny * j * q.im; q.pz -= nz * j * q.im;
        }
        // friction on tangential relative motion
        const tx = rvx - nx * vn, ty = rvy - ny * vn, tz = rvz - nz * vn;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl > 1e-12) {
          const f = Math.min(1, (0.4 * pen) / tl) / w;
          p.x += tx * f * p.im; p.y += ty * f * p.im; p.z += tz * f * p.im;
          q.x -= tx * f * q.im; q.y -= ty * f * q.im; q.z -= tz * f * q.im;
        }
        hit.n++;
        const imp = -vn / h;
        if (imp > hit.v) { hit.v = imp; hit.x = p.x + nx * p.hr; hit.y = p.y + ny * p.hr; hit.z = p.z + nz * p.hr; }
      }
    }
    // joints vs wires (beams are capsules), both ways
    this.nodesVsBeams(ca, B, box, h, hit);
    this.nodesVsBeams(cb, A, box, h, hit);
    if (hit.n) A.touchT = B.touchT = this.time;
    if (hit.v > 6 && this.events.length < 256) this.events.push({ type: 'car', x: hit.x, y: hit.y, z: hit.z, speed: hit.v, body: A, other: B });
  }

  nodesVsBeams(nodes, body, box, h, hit) {
    const R0 = this.beamRadius;
    const beams = body.beams;
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      if (b.broken || !b.solid) continue;
      const a = b.a, c = b.b;
      if ((a.x < box[0] && c.x < box[0]) || (a.x > box[1] && c.x > box[1]) ||
          (a.y < box[2] && c.y < box[2]) || (a.y > box[3] && c.y > box[3]) ||
          (a.z < box[4] && c.z < box[4]) || (a.z > box[5] && c.z > box[5])) continue;
      const ex = c.x - a.x, ey = c.y - a.y, ez = c.z - a.z;
      const el2 = ex * ex + ey * ey + ez * ez;
      if (el2 < 1e-6) continue;
      const mnx = Math.min(a.x, c.x), mxx = Math.max(a.x, c.x);
      const mny = Math.min(a.y, c.y), mxy = Math.max(a.y, c.y);
      const mnz = Math.min(a.z, c.z), mxz = Math.max(a.z, c.z);
      for (let k = 0; k < nodes.length; k++) {
        const p = nodes[k];
        const R = p.hr + R0;
        if (p.x < mnx - R || p.x > mxx + R || p.y < mny - R || p.y > mxy + R || p.z < mnz - R || p.z > mxz + R) continue;
        let t = ((p.x - a.x) * ex + (p.y - a.y) * ey + (p.z - a.z) * ez) / el2;
        if (t < 0.04 || t > 0.96) continue; // ends are covered by joint-vs-joint
        const cx = a.x + ex * t, cy = a.y + ey * t, cz = a.z + ez * t;
        const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R || d2 < 1e-12) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d, ny = dy / d, nz = dz / d;
        const wa = 1 - t, wc = t;
        const w = p.im + wa * wa * a.im + wc * wc * c.im;
        if (w <= 0) continue;
        // relative velocity (node vs point on wire) before correction
        const rvx = (p.x - p.px) - wa * (a.x - a.px) - wc * (c.x - c.px);
        const rvy = (p.y - p.py) - wa * (a.y - a.py) - wc * (c.y - c.py);
        const rvz = (p.z - p.pz) - wa * (a.z - a.pz) - wc * (c.z - c.pz);
        const vn = rvx * nx + rvy * ny + rvz * nz;
        hit.n++;
        const l = (R - d) / w;
        const lp = l * p.im, la = l * wa * a.im, lc = l * wc * c.im;
        p.x += nx * lp; p.y += ny * lp; p.z += nz * lp; p.px += nx * lp; p.py += ny * lp; p.pz += nz * lp;
        a.x -= nx * la; a.y -= ny * la; a.z -= nz * la; a.px -= nx * la; a.py -= ny * la; a.pz -= nz * la;
        c.x -= nx * lc; c.y -= ny * lc; c.z -= nz * lc; c.px -= nx * lc; c.py -= ny * lc; c.pz -= nz * lc;
        if (vn < 0) { // inelastic: cancel closing velocity
          const j = -vn / w, jp = j * p.im, ja = j * wa * a.im, jc = j * wc * c.im;
          p.px -= nx * jp; p.py -= ny * jp; p.pz -= nz * jp;
          a.px += nx * ja; a.py += ny * ja; a.pz += nz * ja;
          c.px += nx * jc; c.py += ny * jc; c.pz += nz * jc;
        }
        // friction
        const tx = rvx - nx * vn, ty = rvy - ny * vn, tz = rvz - nz * vn;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl > 1e-12) {
          const f = Math.min(1, (0.4 * (R - d)) / tl) / w;
          p.x -= tx * f * p.im; p.y -= ty * f * p.im; p.z -= tz * f * p.im;
          const fa = f * wa * a.im, fc = f * wc * c.im;
          a.x += tx * fa; a.y += ty * fa; a.z += tz * fa;
          c.x += tx * fc; c.y += ty * fc; c.z += tz * fc;
        }
        const imp = -vn / h;
        if (imp > hit.v) { hit.v = imp; hit.x = cx + nx * R0; hit.y = cy + ny * R0; hit.z = cz + nz * R0; }
      }
    }
  }
}
