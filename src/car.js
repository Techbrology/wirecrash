// Soft-body car: a truss of nodes & beams with four wheel nodes and a simple tire model.
import { Node, Beam, Body, GRAVITY } from './physics.js';
import { refineLattice } from './models.js';

// Default lattice (used when no model is given, e.g. headless tests).
// +x is the car's left, +z is forward.
export const DEFAULT_LATTICE = {
  xs: [-0.85, 0, 0.85], ys: [0.62, 1.12], zs: [-2.1, -1.05, 0, 1.05, 2.1],
  roof: [[-0.72, 1.62, -0.95], [0.72, 1.62, -0.95], [-0.72, 1.62, 0.2], [0.72, 1.62, 0.2]],
  wheels: [[0.85, 0.36, 1.35, true], [-0.85, 0.36, 1.35, true], [0.85, 0.36, -1.35, false], [-0.85, 0.36, -1.35, false]],
  wheelR: 0.36,
};

const FINE_DEFAULT = refineLattice(DEFAULT_LATTICE);

export const SOFTNESS = { value: 0.40 };
export const FINE_COMPLIANCE = { value: 1.0 };
export const TURN_RADIUS = { value: 100 };
// truss detail: 'std' (3x2x5 box) or 'fine' (5x3x9 box, ~3x the beams)
export const DETAIL = { value: 'std' };

// hover mode: the wheels fold flat and each one becomes a jet; a flight computer trims the four thrusts
export const HOVER = {
  climb: 9,        // m/s up / down on Q / E
  vmax: 38,        // m/s cruise on W
  tilt: 0.5,       // rad: most the flight computer leans the car to speed up / stop
  yawRate: 2.0,    // rad/s on A / D
  maxJet: 0.85,    // most thrust one jet gives, as a share of the car's weight
  bendGain: 1.5,   // how strongly a crumpled corner tips its jet
  knockGain: 4,    // rad of jet tip per m the wheel is knocked off its mounts
  kp: 28, kd: 9,   // flight computer: how hard it rights the car / damps its rocking
};

export const TUNE = {
  engine: 13,      // m/s^2 at standstill
  vmax: 48,        // m/s top speed
  boost: 20,       // m/s^2 jet thrust (Shift)
  boostVmax: 95,   // thrust fades out toward this speed
  boostTime: 4,    // s of boost in a full tank
  boostRefill: 6,  // s to refill
  brake: 20,
  reverse: 7,
  vrev: 10,
  mu: 1.0,         // tire friction coefficient
  latKill: 0.35,   // most of the sideways slip one substep may remove (keeps the tire stable)
  peakSlip: 0.12,  // slip angle (rad, ~7 deg) where a tire grips hardest
  slideGrip: 0.78, // grip left when the tire is sliding well past the peak
  loadSens: 0.1,   // tires grip a little less per kg as load rises (load transfer costs grip)
  toeGain: 0.75,   // how much a bent corner steers its wheel
  maxSteer: 0.55,
  // suspension: how high above the road the tyre forces act on the body (dive, squat and body roll),
  // and how soft the springs between the wheels and the body are
  rollHeight: 0.8,
  springSoft: 3.5,
  gripFront: 0.94,
  gripRear: 1.08,
};

// how far (m) a panel can be pulled or pushed off its mounts before a bolt lets go
// permanent strain of the metal around a mount that tears the bolt out
export const ANCHOR_CRUSH = 0.26;
const PRELOAD = 2.2; // how much of the softer springs' extra sag the preload takes back
export const DOOR_LATCH = 0.045; // how far (m) a door's latch can be pulled or pushed before it lets go
export const HINGE_BREAK = 0.4; // hinges are strong: they tear only in big hits
export const PART_BREAK = { bumperF: 0.13, bumperR: 0.13, hood: 0.17, trunk: 0.17, doorL: 0.17, doorR: 0.17 };

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
// rotate point p about the axis through o with unit direction k (Rodrigues)
function rotAbout(p, o, k, ang) {
  const v = sub3(p, o), c = Math.cos(ang), s = Math.sin(ang), d = v[0] * k[0] + v[1] * k[1] + v[2] * k[2];
  const x = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return [0, 1, 2].map((i) => o[i] + v[i] * c + x[i] * s + k[i] * d * (1 - c));
}
// quaternions [x, y, z, w]
function quatMul(a, b) {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
// column-major 3x3: columns are where local x, y, z go
function quatToMat([x, y, z, w]) {
  return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
}
function quatFromBasis(X, Y, Z) {
  const m00 = X[0], m11 = Y[1], m22 = Z[2], tr = m00 + m11 + m22;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(Y[2] - Z[1]) / s, (Z[0] - X[2]) / s, (X[1] - Y[0]) / s, 0.25 * s]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * s, (Y[0] + X[1]) / s, (Z[0] + X[2]) / s, (Y[2] - Z[1]) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(Y[0] + X[1]) / s, 0.25 * s, (Z[1] + Y[2]) / s, (Z[0] - X[2]) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(Z[0] + X[2]) / s, (Z[1] + Y[2]) / s, 0.25 * s, (X[1] - Y[0]) / s]; }
  const l = Math.hypot(...q); return q.map((v) => v / l);
}
const ldist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export class Car {
  constructor(world, { x = 0, y = 0, z = 0, yaw = 0, color = '#38f6ff', name = 'car', speed = 0, parked = false, model = null, detail = DETAIL.value } = {}) {
    this.world = world;
    this.color = color;
    this.name = name;
    this.parked = parked;
    this.model = model;
    this.detail = detail === 'fine' ? 'fine' : 'std';
    const LAT = model ? model.lattices[this.detail] : this.detail === 'fine' ? FINE_DEFAULT : DEFAULT_LATTICE;
    const nChassis = LAT.xs.length * LAT.ys.length * LAT.zs.length;
    // same total mass whatever the detail
    const chassisMass = 30 / nChassis, roofMass = 2.4 / LAT.roof.length;
    this.ctrl = { throttle: 0, brake: 0, steer: 0, handbrake: 0, boost: 0, lift: 0 };
    this.hover = false;     // hover mode on
    this.fold = 0;          // 0 = wheels down, 1 = folded flat as jets
    this.fuel = 1;          // jet boost tank, 0..1
    this.boosting = false;
    this.steerAngle = 0;
    const body = new Body();
    body.car = this;
    this.body = body;

    const c = Math.cos(yaw), s = Math.sin(yaw);
    const place = (lx, ly, lz) => [x + lx * c + lz * s, y + ly, z - lx * s + lz * c];
    const mk = (l, o) => {
      const p = place(l[0], l[1], l[2]);
      const n = new Node(p[0], p[1], p[2], o);
      n.local = l;
      // initial velocity along heading
      const h = world.h;
      n.px = n.x - s * speed * h; n.pz = n.z - c * speed * h;
      return body.addNode(n);
    };

    const chassis = [];
    LAT.zs.forEach((lz, iz) => LAT.ys.forEach((ly, iy) => LAT.xs.forEach((lx, ix) => {
      // floor nodes are slim vs. the ground so a hard landing bottoms out the springs, not the cabin
      const n = mk([lx, ly, lz], { mass: chassisMass, r: iy === 0 && model ? 0.15 : 0.22, hr: 0.22, mu: 0.55 });
      n.g = [ix, iy, iz];
      chassis.push(n);
    })));
    const roof = LAT.roof.map((l) => { const n = mk(l, { mass: roofMass, r: 0.22, hr: 0.22, mu: 0.55 }); n.roof = true; return n; });
    const shell = chassis.concat(roof);
    this.shell = shell;
    {
      // mass-weighted rest centroid of the shell (matches updateFrame's car.pos)
      let m = 0, cx = 0, cy = 0, cz = 0;
      for (const n of shell) { m += n.mass; cx += n.local[0] * n.mass; cy += n.local[1] * n.mass; cz += n.local[2] * n.mass; }
      this.fc = { x: cx / m, y: cy / m, z: cz / m };
    }

    const dzs = LAT.zs[1] - LAT.zs[0];
    const diag = Math.hypot(LAT.xs[1] - LAT.xs[0], LAT.ys[1] - LAT.ys[0], dzs);
    const reach = LAT.reach || diag;
    const sameFace = (a, b) => {
      if (a.roof || b.roof) return true;
      return a.g[0] === b.g[0] || a.g[1] === b.g[1] || a.g[2] === b.g[2];
    };
    for (let i = 0; i < shell.length; i++) {
      for (let j = i + 1; j < shell.length; j++) {
        const a = shell[i], b = shell[j];
        let ok;
        if (a.roof || b.roof) ok = ldist(a.local, b.local) <= diag * 1.3;
        else ok = Math.abs(a.g[0] - b.g[0]) <= 1 && Math.abs(a.g[1] - b.g[1]) <= 1 && Math.abs(a.g[2] - b.g[2]) <= 1;
        if (!ok) continue;
        const internal = !sameFace(a, b);
        body.addBeam(new Beam(a, b, { k: 1, yieldS: 0.04, plastic: 0.8, breakS: 0.6, damp: 0.06, internal, solid: !internal }));
      }
    }

    this.wheels = LAT.wheels.map(([lx, ly, lz, front, corner]) => {
      const n = mk([lx, ly, lz], { mass: 1.4, r: LAT.wheelR, hr: 0.3, mu: 0.05 });
      n.wheel = true;
      const cluster = [n];
      for (const m of chassis) {
        const d = ldist(n.local, m.local);
        if (d <= reach * 0.9) body.addBeam(new Beam(n, m, { k: 1, yieldS: 0.25, plastic: 0.3, breakS: 0.8, damp: 0.06, internal: true }));
        if (d <= reach * 0.7) cluster.push(m);
      }
      return { node: n, front, corner, cluster, spin: 0, side: Math.sign(lx), slip: 0, scale: 1, grip: 1, load0: 1, load: 1, rest: null, toe: 0, ang: 0,
        jet: { d: [0, 1, 0], T: 0, lat: 0, q: [0, 0, 0, 1], rest3: null } };
    });

    // detachable panels: a small node set per part, bolted to the shell
    this.parts = {};
    this.boltBeams = [];
    if (model) for (const [name, pd] of Object.entries(model.parts)) this.addPart(name, pd, mk, shell, body);

    const pick = (f) => chassis.filter((n) => f(n.g));
    const nz = LAT.zs.length - 1, nx = LAT.xs.length - 1, inset = this.detail === 'fine' ? 2 : 1;
    // rows a little inside the crumple zones give a steady frame for steering and the camera
    this.frontRow = pick((g) => g[2] === nz - inset);
    this.rearRow = pick((g) => g[2] === inset);
    this.leftSide = pick((g) => g[0] === nx && g[2] >= inset && g[2] <= nz - inset);
    this.rightSide = pick((g) => g[0] === 0 && g[2] >= inset && g[2] <= nz - inset);
    const corner = (ix, iz) => pick((g) => g[0] === ix && g[1] === 0 && g[2] === iz)[0];
    this.shadowNodes = [corner(nx, nz), corner(0, nz), corner(0, 0), corner(nx, 0)];

    let M = 0; for (const n of body.nodes) M += n.mass;
    let CM = 0; for (const w of this.wheels) for (const n of w.cluster) CM += n.mass;
    this.mass = M;
    this.forceScale = M / CM;
    // each tire's grip follows the weight it carries (front/rear split from the center of mass)
    let zc = 0; for (const n of body.nodes) zc += n.local[2] * n.mass; zc /= M;
    const axle = (front) => { const ws = this.wheels.filter((w) => w.front === front); return ws.reduce((a, w) => a + w.node.local[2], 0) / ws.length; };
    const zf = axle(true), zr = axle(false);
    this.wheelbase = zf - zr;
    const fracF = Math.max(0.35, Math.min(0.65, (zc - zr) / (zf - zr)));
    for (const w of this.wheels) {
      let cm = 0; for (const n of w.cluster) cm += n.mass;
      const load = (M * (w.front ? fracF : 1 - fracF)) / 2;
      w.scale = load / cm;
      w.grip = w.front ? TUNE.gripFront : TUNE.gripRear; // slight understeer bias: the tail stays planted
      w.load0 = w.load = load * GRAVITY;
      // where the wheel and its mounts sit in the car's (right, forward) plane: bent mounts steer the wheel
      w.rest = w.cluster.map((m) => [-m.local[0], m.local[2]]);
      // 3D rest layout of the corner about the center of its mounts (the wheel node is measured against them)
      let cx = 0, cy = 0, cz = 0, k = 0;
      w.cluster.forEach((m, i) => { if (!i) return; cx += m.local[0]; cy += m.local[1]; cz += m.local[2]; k++; });
      k = k || 1;
      w.jet.rest3 = w.cluster.map((m) => [m.local[0] - cx / k, m.local[1] - cy / k, m.local[2] - cz / k]);
      w.jet.cmass = w.cluster.reduce((a, m) => a + m.mass, 0);
    }
    // moments of inertia about the center of mass (car axes: x left, y up, z forward), for the flight computer
    {
      let cx = 0, cy = 0, cz = 0;
      for (const n of body.nodes) { cx += n.local[0] * n.mass; cy += n.local[1] * n.mass; cz += n.local[2] * n.mass; }
      cx /= M; cy /= M; cz /= M;
      let Ip = 0, Ir = 0, Iy = 0;
      for (const n of body.nodes) {
        const x = n.local[0] - cx, y = n.local[1] - cy, z = n.local[2] - cz;
        Ip += n.mass * (y * y + z * z); Ir += n.mass * (x * x + y * y); Iy += n.mass * (x * x + z * z);
      }
      // each jet pushes its whole corner, so its lever is the corner's center of mass, not the wheel
      let sz = 0, sx = 0;
      for (const w of this.wheels) {
        let lx = 0, lz = 0, m = 0;
        for (const n of w.cluster) { lx += n.local[0] * n.mass; lz += n.local[2] * n.mass; m += n.mass; }
        w.jet.lx = lx / m - cx; w.jet.lz = lz / m - cz;
        sz += w.jet.lz ** 2; sx += w.jet.lx ** 2;
      }
      this.inertia = { pitch: Ip, roll: Ir, yaw: Iy, sz: Math.max(0.2, sz), sx: Math.max(0.2, sx) };
    }

    // suspension: the body's front/rear and left/right halves, which the tyres' weight transfer tips
    {
      let cz = 0, mz = 0;
      for (const n of shell) { cz += n.local[2] * n.mass; mz += n.mass; }
      cz /= mz;
      const half = (f) => { const ns = shell.filter(f); return { ns, m: ns.reduce((a, n) => a + n.mass, 0) }; };
      this.susp = { front: half((n) => n.local[1] > LAT.ys[0] - 0.01 && n.local[2] > cz), rear: half((n) => n.local[1] > LAT.ys[0] - 0.01 && n.local[2] < cz),
        left: half((n) => n.local[1] > LAT.ys[0] - 0.01 && n.local[0] > 0.05), right: half((n) => n.local[1] > LAT.ys[0] - 0.01 && n.local[0] < -0.05),
        track: 2 * this.wheels.reduce((a, w) => a + Math.abs(w.node.local[0]), 0) / this.wheels.length, M: mz,
        wheelM: this.wheels.reduce((a, w) => a + w.node.mass, 0) };
    }
    this.pos = { x, y, z }; this.vel = { x: 0, y: 0, z: 0 };
    this.f = { x: s, y: 0, z: c }; this.r = { x: -c, y: 0, z: s }; this.u = { x: 0, y: 1, z: 0 };
    this.speed = speed; this.speedAbs = Math.abs(speed);
    world.addBody(body);
    world.controllers.push(this);
    this.updateFrame();
    this.initialBeams = body.beams.length;
    this.structBeams = body.beams.filter((b) => !b.bolt && !(b.a.part || b.b.part));
    for (const n of shell) n.structBeams = [];
    for (const b of this.structBeams) { if (b.a.wheel || b.b.wheel) continue; if (b.a.structBeams) b.a.structBeams.push(b); if (b.b.structBeams) b.b.structBeams.push(b); }
    // multiplayer: every node and beam in build order (stable across machines), owner info
    this.allNodes = body.nodes.slice();
    this.allBeams = body.beams.slice();
    this.remote = null;   // set on a car another player drives: it follows their snapshots
    this.isAI = false;
    this.uid = (Math.random() * 0x7fffffff) | 0;
    this.setSoftness(SOFTNESS.value);
  }

  // take the car out of its world (multiplayer: a player left)
  destroy() {
    const w = this.world, mine = new Set([this.body]);
    for (const p of Object.values(this.parts)) if (p.detachedBody) mine.add(p.detachedBody);
    w.bodies = w.bodies.filter((b) => !mine.has(b));
    w.controllers = w.controllers.filter((c) => c !== this);
  }

  addPart(name, pd, mk, shell, body) {
    const mass = pd.grid ? 1.5 / pd.nodes.length : 0.3; // (same total as a 5-node panel)
    const nodes = pd.nodes.map((l) => { const n = mk(l, { mass, r: 0.01, hr: 0.16, mu: 0.5 }); n.part = name; return n; });
    const beams = [];
    const panelBeam = (i, j, o) => beams.push(body.addBeam(new Beam(nodes[i], nodes[j], { k: 1, yieldS: 0.04, plastic: 0.7, breakS: 2, maxRatio: 1.6, damp: 0.06, ...o })));
    if (pd.grid) {
      // a sheet that folds: each node to its neighbours and across each cell (these are its surface), to
      // the node two along (they resist a fold, and keep it once it's bent), and all down to the set-back node
      const at = new Map(pd.grid.map((g, i) => [g && g.join(), i]));
      const idx = (a, b) => at.get(a + ',' + b);
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
        const i = idx(a, b);
        if (b < 2) panelBeam(i, idx(a, b + 1), { solid: true });
        if (a < 2) panelBeam(i, idx(a + 1, b), { solid: true });
        if (a < 2 && b < 2) { panelBeam(i, idx(a + 1, b + 1), { solid: true }); panelBeam(idx(a + 1, b), idx(a, b + 1), { solid: true }); }
        if (b === 0) panelBeam(i, idx(a, 2), { internal: true });
        if (a === 0) panelBeam(i, idx(2, b), { internal: true });
        panelBeam(i, 4, { internal: true });
      }
    } else {
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) panelBeam(i, j, { solid: i < 4 && j < 4, internal: j === 4 });
    }
    const part = { name, nodes, beams, bolts: [], stops: [], latch: [], hinge: [], attached: true, detachedBody: null, lift: name === 'hood' };
    const nearest = (n, k, filter = () => true) => shell.filter(filter).sort((a, b) => ldist(a.local, n.local) - ldist(b.local, n.local)).slice(0, k);
    const bolt = (n, m, D, crush, list) => {
      const L = ldist(n.local, m.local);
      const b = body.addBeam(new Beam(n, m, { k: 1, yieldS: 0.12, plastic: 0.5, breakS: Math.max(0.15, D / L), breakC: Math.min(0.85, D / L), minRatio: 0.1, breakP: D * 0.5, damp: 0.08, internal: true, bolt: true, crush }));
      b.part = part;
      b.onBreak = () => this.boltBroke(part);
      part.bolts.push(b); list.push(b);
      this.boltBeams.push(b);
      return b;
    };
    const stop = (n, m, rest) => {
      const b = body.addBeam(new Beam(n, m, { pushOnly: true, internal: true }));
      b.rest = b.rest0 = rest;
      b.part = part;
      part.stops.push(b);
      return b;
    };

    if (name === 'hood' || name === 'trunk') {
      // a real hood: hinged at the two corners nearest the cabin, latched at the far edge
      const corners = nodes.slice(0, 4);
      const towardCabin = (n) => Math.abs(n.local[2]);
      const sorted = corners.slice().sort((a, b) => towardCabin(a) - towardCabin(b));
      const hinges = sorted.slice(0, 2), free = sorted.slice(2);
      // hinge = a pinned point: three stiff links to the body
      for (const n of hinges) for (const m of nearest(n, 3)) bolt(n, m, HINGE_BREAK, ANCHOR_CRUSH * 2.3, part.hinge);
      // latch: the free edge, weak
      for (const n of free) for (const m of nearest(n, 2)) bolt(n, m, PART_BREAK[name] * 0.5, ANCHOR_CRUSH * 0.55, part.latch);
      // rest stops under the free edge so an unlatched panel lies on the body, not in the engine bay
      for (const n of free) { const m = nearest(n, 1, (q) => q.local[1] < n.local[1] - 0.1)[0]; if (m) stop(n, m, ldist(n.local, m.local)); }
      // opening limit (~80 degrees): the free edge comes to rest against the windshield / rear window
      const [h0, h1] = hinges.map((q) => q.local);
      const ax = norm3(sub3(h1, h0));
      for (const n of free) {
        let best = null;
        for (const sgn of [1, -1]) {
          const open = rotAbout(n.local, h0, ax, sgn * 1.4);
          if (open[1] <= n.local[1]) continue; // must swing up
          const m = nearest({ local: open }, 1, (q) => q.roof || q.local[1] > n.local[1])[0];
          if (m) best = { m, rest: ldist(open, m.local) };
        }
        if (best && best.rest < ldist(n.local, best.m.local) - 0.05) stop(n, best.m, best.rest);
      }
      part.free = free;
    } else if (name === 'doorL' || name === 'doorR') {
      // a door: hinged at its two front corners, latched at the back edge
      const corners = nodes.slice(0, 4);
      const sorted = corners.slice().sort((a, b) => b.local[2] - a.local[2]);
      const hinges = sorted.slice(0, 2), free = sorted.slice(2);
      for (const n of hinges) for (const m of nearest(n, 3)) bolt(n, m, HINGE_BREAK * 0.8, ANCHOR_CRUSH * 1.6, part.hinge);
      // door latches are weak: a solid side hit or a bent frame pops the door open
      for (const n of free) for (const m of nearest(n, 2)) bolt(n, m, DOOR_LATCH, ANCHOR_CRUSH * 0.3, part.latch);
      // it can't be pushed into the cabin: every one of its nodes rests against two points of the frame further in
      for (const n of nodes) for (const m of nearest(n, 2, (q) => Math.abs(q.local[0]) < Math.abs(n.local[0]) - 0.1)) stop(n, m, ldist(n.local, m.local));
      part.hingeCorners = hinges;
      // ...and a check strap stops it ~65 degrees open
      const [h0, h1] = hinges.map((q) => q.local);
      const ax = norm3(sub3(h1, h0));
      for (const n of free) {
        const m = nearest(n, 1, (q) => Math.abs(q.local[0]) < Math.abs(n.local[0]) - 0.05)[0];
        if (!m) continue;
        for (const sgn of [1, -1]) {
          const open = rotAbout(n.local, h0, ax, sgn * 1.15);
          if (Math.abs(open[0]) <= Math.abs(n.local[0])) continue; // must swing out
          const b = body.addBeam(new Beam(n, m, { pullOnly: true, internal: true }));
          b.rest = b.rest0 = ldist(open, m.local);
          b.part = part;
          part.stops.push(b);
          (part.straps = part.straps || []).push(b);
        }
      }
      part.free = free;
    } else {
      for (const n of nodes) for (const m of nearest(n, 2)) bolt(n, m, PART_BREAK[name], ANCHOR_CRUSH, part.latch);
    }
    this.parts[name] = part;
  }

  snapBolt(b) {
    b.broken = true;
    b.a.links--; b.b.links--;
    this.body.brokenCount++;
    this.boltBroke(b.part);
  }

  // once every bolt has let go, the panel becomes its own body (so it collides with the car)
  boltBroke(part) {
    if (!part.attached) return;
    // a door latch is one catch: once part of it lets go, the door is open
    if (part.free && part.name.startsWith('door') && !part.unlatched && part.latch.some((b) => b.broken)) {
      part.unlatched = true;
      for (const b of part.latch) if (!b.broken) this.snapBolt(b);
    }
    // a door or lid whose hinge has torn (one corner loose, or only a bolt or two left) comes right off:
    // it doesn't dangle from a last bolt or the check strap
    if (part.hinge.length && part.latch.every((b) => b.broken)) {
      const hl = part.hinge.filter((b) => !b.broken);
      const cornerGone = (part.hingeCorners || []).some((n) => part.hinge.every((b) => b.a !== n || b.broken));
      if (hl.length <= 2 || cornerGone) for (const b of hl) if (!b.broken) this.snapBolt(b);
      if (!part.attached) return;
    }
    const left = part.bolts.filter((b) => !b.broken);
    // a panel hanging by a few bolts tears off easily
    if (left.length <= part.bolts.length * 0.4) for (const b of left) { b.breakS *= 0.6; b.breakP *= 0.5; }
    if (left.length) return;
    part.attached = false;
    for (const b of part.stops) b.broken = true;
    this.detachPending = this.detachPending || [];
    this.detachPending.push(part);
  }

  // called after each physics step (outside the substep loop)
  flushDetached() {
    // a bolt also fails when the metal it is anchored to gets crushed
    for (const part of Object.values(this.parts)) {
      if (!part.attached) {
        const nb = part.detachedBody;
        if (nb && nb.ignore && !this.shell.some((s) => part.nodes.some((n) => (n.x - s.x) ** 2 + (n.y - s.y) ** 2 + (n.z - s.z) ** 2 < 0.25))) nb.ignore = null;
        continue;
      }
      if (this.remote) continue; // a remote car's bolts break when its owner says so
      // a check strap wrenched 25% past its length snaps, and the door swings free on its hinges
      if (part.straps) for (const b of part.straps) if (!b.broken && (b.a.x - b.b.x) ** 2 + (b.a.y - b.b.y) ** 2 + (b.a.z - b.b.z) ** 2 > (b.rest * 1.25) ** 2) b.broken = true;
      let crumple = 0;
      for (const b of part.beams) crumple = Math.max(crumple, Math.abs(b.rest / b.rest0 - 1));
      for (const b of part.bolts) {
        if (b.broken) continue;
        let dmg = crumple * 0.6;
        for (const sb of b.b.structBeams) { const d = Math.abs(sb.rest / sb.rest0 - 1); if (d > dmg) dmg = d; }
        if (dmg > (b.crush || ANCHOR_CRUSH)) this.snapBolt(b);
      }
    }
    if (!this.detachPending || !this.detachPending.length) return;
    const body = this.body;
    for (const part of this.detachPending) {
      const nb = new Body();
      nb.part = part;
      for (const n of part.nodes) nb.addNode(n);
      for (const b of part.beams) nb.addBeam(b);
      const ns = new Set(part.nodes), bs = new Set(part.beams.concat(part.bolts, part.stops));
      body.nodes = body.nodes.filter((n) => !ns.has(n));
      body.beams = body.beams.filter((b) => !bs.has(b));
      part.detachedBody = nb;
      nb.ignore = body; // no collision with its own car until it has fallen clear
      this.world.addBody(nb);
      this.world.events.push({ type: 'detach', part: part.name, car: this, x: part.nodes[0].x, y: part.nodes[0].y, z: part.nodes[0].z });
    }
    this.detachPending.length = 0;
  }

  // put the car back on its wheels at (x, z) facing yaw; dents stay (they live in the beams' rest lengths)
  respawn(x, z, yaw, y = 0.15) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const n of this.body.nodes) {
      const l = n.local;
      n.x = n.px = x + l[0] * c + l[2] * s;
      n.y = n.py = y + l[1];
      n.z = n.pz = z - l[0] * s + l[2] * c;
    }
    this.steerAngle = 0;
    for (const w of this.wheels) w.load = w.load0;
    this.updateFrame();
  }

  // 0 = stiff truss, 1 = jelly
  setSoftness(s) {
    // finer truss = more, shorter beams in parallel: soften each so the car feels the same
    const shell = 2e-5 * Math.pow(400, s) * (this.detail === 'fine' ? FINE_COMPLIANCE.value : 1);
    for (const b of this.body.beams) {
      const wheel = b.a.wheel || b.b.wheel;
      b.compliance = wheel ? shell * 2.5 * TUNE.springSoft + 2e-4 : shell;
      if (!wheel && !b.bolt) b.yieldS = 0.015 + 0.04 * s; // stiffer metal dents at smaller stretch
    }
  }

  // car-local frame from the (relatively stiff) cabin nodes
  updateFrame() {
    const avg = (arr) => {
      let x = 0, y = 0, z = 0, k = 0;
      for (const n of arr) { if (n.links <= 0) continue; x += n.x; y += n.y; z += n.z; k++; }
      return k ? { x: x / k, y: y / k, z: z / k } : null;
    };
    const F = avg(this.frontRow), B = avg(this.rearRow), L = avg(this.leftSide), R = avg(this.rightSide);
    if (F && B) {
      let fx = F.x - B.x, fy = F.y - B.y, fz = F.z - B.z;
      const fl = Math.hypot(fx, fy, fz) || 1;
      this.f = { x: fx / fl, y: fy / fl, z: fz / fl };
    }
    if (L && R) {
      let rx = R.x - L.x, ry = R.y - L.y, rz = R.z - L.z;
      // up = r x f
      const f = this.f;
      let ux = ry * f.z - rz * f.y, uy = rz * f.x - rx * f.z, uz = rx * f.y - ry * f.x;
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul; uy /= ul; uz /= ul;
      this.u = { x: ux, y: uy, z: uz };
      // r = f x u
      this.r = { x: f.y * uz - f.z * uy, y: f.z * ux - f.x * uz, z: f.x * uy - f.y * ux };
    }
    let x = 0, y = 0, z = 0, vx = 0, vy = 0, vz = 0, m = 0;
    const h = this.world.h;
    for (const n of this.shell) {
      if (n.links <= 0) continue;
      x += n.x * n.mass; y += n.y * n.mass; z += n.z * n.mass;
      vx += (n.x - n.px) * n.mass; vy += (n.y - n.py) * n.mass; vz += (n.z - n.pz) * n.mass;
      m += n.mass;
    }
    if (m > 0) {
      this.pos = { x: x / m, y: y / m, z: z / m };
      this.vel = { x: vx / m / h, y: vy / m / h, z: vz / m / h };
    }
    this.speed = this.vel.x * this.f.x + this.vel.y * this.f.y + this.vel.z * this.f.z;
    this.speedAbs = Math.hypot(this.vel.x, this.vel.y, this.vel.z);
  }

  updateSteering(dt) {
    // jet boost: ~4 s of thrust, refills in ~6 s once you let go
    if (!this.remote) {
      const want = this.ctrl.boost > 0 && (this.boosting ? this.fuel > 0 : this.fuel > 0.12);
      this.boosting = want;
      this.fuel = want ? Math.max(0, this.fuel - dt / TUNE.boostTime) : Math.min(1, this.fuel + dt / TUNE.boostRefill);
    }
    if (this.remote) {
      this.steerAngle = this.remote.steer;
      this.fold = this.remote.fold || 0;
      this.hover = this.fold > 0.5;
      for (const w of this.wheels) { w.spin += (this.speed * dt) / w.node.r; this.measureToe(w, dt); }
      if (this.fold > 0) for (const w of this.wheels) this.measureJet(w, dt);
      return;
    }
    this.fold = Math.max(0, Math.min(1, this.fold + (this.hover ? dt : -dt) / 0.6));
    if (this.fold > 0 || this.hover) { this.hoverControl(dt); return; }
    for (const w of this.wheels) { w.jet.T = 0; w.jet.lat = 0; }
    // full lock at speed = the angle that just reaches peak tire grip, so holding a key turns as hard as the tires allow
    let lock = this.steerLock();
    // countersteer: when the tail is out, let the wheels point along the slide
    const V = this.vel, vf = V.x * this.f.x + V.y * this.f.y + V.z * this.f.z, vr = V.x * this.r.x + V.y * this.r.y + V.z * this.r.z;
    const beta = Math.abs(vf) > 3 ? Math.atan2(vr, Math.abs(vf)) : 0;
    if (this.ctrl.steer * beta < 0) lock = Math.min(TUNE.maxSteer * (TURN_RADIUS.value / 100), lock + Math.abs(beta));
    const target = this.ctrl.steer * lock;
    this.steerAngle += (target - this.steerAngle) * Math.min(1, dt * 10);
    for (const w of this.wheels) { w.spin += (this.speed * dt) / w.node.r; this.measureToe(w, dt); }
  }

  // which way a corner's jet points: the best-fit rotation of the corner's mounts against their rest
  // layout, tipped further by how far the wheel itself has been knocked off its mounts. Crash damage
  // lives in the beams' rest lengths, so a bent corner keeps its jet bent.
  measureJet(w, dt) {
    const J = w.jet, cl = w.cluster, rest = J.rest3;
    let cx = 0, cy = 0, cz = 0, k = 0, alive = 0;
    for (let i = 1; i < cl.length; i++) { const n = cl[i]; cx += n.x; cy += n.y; cz += n.z; k++; if (n.links > 0) alive++; }
    const U = this.u;
    if (alive < 2 || cl[0].links <= 0) { J.d = [U.x, U.y, U.z]; return; }
    cx /= k; cy /= k; cz /= k;
    // A = sum (q - qc)(p - pc)^T over the mounts, columns a0 a1 a2
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 1; i < cl.length; i++) {
      const n = cl[i], wt = 1, p = rest[i];
      const qx = (n.x - cx) * wt, qy = (n.y - cy) * wt, qz = (n.z - cz) * wt;
      for (let c = 0; c < 3; c++) { A[c * 3] += qx * p[c]; A[c * 3 + 1] += qy * p[c]; A[c * 3 + 2] += qz * p[c]; }
    }
    // rotation from A (Mueller et al. 2016), warm started from last frame's
    let q = J.q;
    if (!J.init) {
      // start from the car's frame: local x = left = -r, y = up = u, z = forward = f
      const R = this.r, F = this.f;
      q = quatFromBasis([-R.x, -R.y, -R.z], [U.x, U.y, U.z], [F.x, F.y, F.z]);
      J.init = true;
    }
    for (let it = 0; it < 8; it++) {
      const M = quatToMat(q);
      let ox = 0, oy = 0, oz = 0, dot = 0;
      for (let c = 0; c < 3; c++) {
        const r0 = M[c * 3], r1 = M[c * 3 + 1], r2 = M[c * 3 + 2], a0 = A[c * 3], a1 = A[c * 3 + 1], a2 = A[c * 3 + 2];
        ox += r1 * a2 - r2 * a1; oy += r2 * a0 - r0 * a2; oz += r0 * a1 - r1 * a0;
        dot += r0 * a0 + r1 * a1 + r2 * a2;
      }
      const s = 1 / (Math.abs(dot) + 1e-9);
      ox *= s; oy *= s; oz *= s;
      const ang = Math.hypot(ox, oy, oz);
      if (ang < 1e-7) break;
      const h = ang / 2, sh = Math.sin(h) / ang;
      q = quatMul([ox * sh, oy * sh, oz * sh, Math.cos(h)], q);
      const l = Math.hypot(q[0], q[1], q[2], q[3]); q = q.map((v) => v / l);
    }
    if (!(q[3] === q[3])) { J.q = [0, 0, 0, 1]; J.init = false; J.d = [U.x, U.y, U.z]; return; }
    J.q = q;
    const M = quatToMat(q);
    let dx = M[3], dy = M[4], dz = M[5]; // where the corner's "up" points now
    // the wheel knocked off its mounts: where they say it should be vs where it is
    {
      const p = rest[0], n = cl[0];
      const ex = n.x - (cx + M[0] * p[0] + M[3] * p[1] + M[6] * p[2]);
      const ey = n.y - (cy + M[1] * p[0] + M[4] * p[1] + M[7] * p[2]);
      const ez = n.z - (cz + M[2] * p[0] + M[5] * p[1] + M[8] * p[2]);
      const along = ex * dx + ey * dy + ez * dz; // up/down is just the suspension
      const px = ex - dx * along, py = ey - dy * along, pz = ez - dz * along, pm = Math.hypot(px, py, pz);
      const tip = Math.max(0, pm - 0.03) * HOVER.knockGain;
      if (tip > 0) {
        const t = Math.tan(Math.min(1.1, tip)) / pm;
        dx += px * t; dy += py * t; dz += pz * t;
        const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      }
    }
    // tip relative to the car's up, past a little flex, amplified: a bent corner throws its jet off line
    let ax = U.y * dz - U.z * dy, ay = U.z * dx - U.x * dz, az = U.x * dy - U.y * dx;
    const sn = Math.hypot(ax, ay, az), cs = U.x * dx + U.y * dy + U.z * dz;
    let ang = Math.atan2(sn, cs);
    ang = Math.max(0, ang - 0.03) * HOVER.bendGain;
    ang = Math.min(1.2, ang);
    if (sn > 1e-6) {
      ax /= sn; ay /= sn; az /= sn;
      const c = Math.cos(ang), s2 = Math.sin(ang);
      // rotate U about the axis by ang (axis is perpendicular to U)
      dx = U.x * c + (ay * U.z - az * U.y) * s2;
      dy = U.y * c + (az * U.x - ax * U.z) * s2;
      dz = U.z * c + (ax * U.y - ay * U.x) * s2;
    } else { dx = U.x; dy = U.y; dz = U.z; }
    // smooth out the truss jiggle
    const d = J.d, kk = Math.min(1, dt / 0.06);
    d[0] += (dx - d[0]) * kk; d[1] += (dy - d[1]) * kk; d[2] += (dz - d[2]) * kk;
    const l = Math.hypot(d[0], d[1], d[2]) || 1; d[0] /= l; d[1] /= l; d[2] /= l;
  }

  // the flight computer: holds a climb rate (Q / E), leans the car to reach the speed asked for (W / S),
  // keeps it from sliding sideways and turns it by vectoring the jets (A / D). It only sets how hard each
  // of the four jets pushes; the jets push the corners and the truss carries the rest of the car along.
  hoverControl(dt) {
    for (const w of this.wheels) { this.measureJet(w, dt); w.spin += dt * (6 + 40 * this.fold); }
    const g = GRAVITY, M = this.mass, I = this.inertia, c = this.ctrl;
    const F = this.f, R = this.r, U = this.u, V = this.vel;
    if (this.fold < 0.999 || !this.hover) {
      // folding / unfolding: jets idle, no thrust
      for (const w of this.wheels) { w.jet.T = this.hover ? 0.25 * M * g / 4 * this.fold : 0; w.jet.lat = 0; }
      this._pf = null;
      this.steerAngle *= 0.9;
      return;
    }
    // angular velocity of the cabin frame, like a gyro bolted to it (the truss flexes, so the frame is what we steer)
    let wx = 0, wy = 0, wz = 0;
    const pf = this._pf;
    if (pf) {
      const cr = (a, b) => { wx += a.y * b.z - a.z * b.y; wy += a.z * b.x - a.x * b.z; wz += a.x * b.y - a.y * b.x; };
      cr(pf.f, F); cr(pf.u, U); cr(pf.r, R);
      wx /= 2 * dt; wy /= 2 * dt; wz /= 2 * dt;
    }
    this._pf = { f: { ...F }, u: { ...U }, r: { ...R } };
    const W = this._w || (this._w = { x: 0, y: 0, z: 0 }), kw = Math.min(1, dt / 0.03);
    W.x += (wx - W.x) * kw; W.y += (wy - W.y) * kw; W.z += (wz - W.z) * kw;
    const wr = W.x * R.x + W.y * R.y + W.z * R.z, wf = W.x * F.x + W.y * F.y + W.z * F.z, wu = W.x * U.x + W.y * U.y + W.z * U.z;

    // where to lean: desired horizontal acceleration along the heading and across it
    let fhx = F.x, fhz = F.z; const fl = Math.hypot(fhx, fhz) || 1; fhx /= fl; fhz /= fl;
    const rhx = -fhz, rhz = fhx; // car right, flat (f x up)
    const vF = V.x * fhx + V.z * fhz, vR = V.x * rhx + V.z * rhz;
    const want = (c.throttle - c.brake) * HOVER.vmax;
    const aF = Math.max(-8, Math.min(8, (want - vF) * 0.9));
    const aR = Math.max(-6, Math.min(6, -vR * 1.2));
    let ax = aF * fhx + aR * rhx, az = aF * fhz + aR * rhz;
    const amax = g * Math.tan(HOVER.tilt), al = Math.hypot(ax, az);
    if (al > amax) { ax *= amax / al; az *= amax / al; }
    let udx = ax, udy = g, udz = az; const ul = Math.hypot(udx, udy, udz); udx /= ul; udy /= ul; udz /= ul;
    // attitude error (axis * angle)
    let ex = U.y * udz - U.z * udy, ey = U.z * udx - U.x * udz, ez = U.x * udy - U.y * udx;
    const sn = Math.hypot(ex, ey, ez), cs = U.x * udx + U.y * udy + U.z * udz, ang = Math.atan2(sn, cs);
    if (sn > 1e-6) { ex *= ang / sn; ey *= ang / sn; ez *= ang / sn; } else if (cs < 0) { ex = F.x * Math.PI; ey = F.y * Math.PI; ez = F.z * Math.PI; }
    const kp = HOVER.kp, kd = HOVER.kd;
    const aP = kp * (ex * R.x + ey * R.y + ez * R.z) - kd * wr; // about r: nose
    const aRo = kp * (ex * F.x + ey * F.y + ez * F.z) - kd * wf; // about f: roll
    const aY = (c.steer * HOVER.yawRate - wu) * 5;              // about u: turn
    // climb
    const vUp = V.y, wantUp = c.lift * HOVER.climb;
    const aV = Math.max(-0.8 * g, Math.min(1.4 * g, (wantUp - vUp) * 3));
    let dUp = 0; for (const w of this.wheels) dUp += w.jet.d[1]; dUp /= this.wheels.length;
    const T = dUp > 0.3 ? (M * (g + aV)) / Math.max(0.45, dUp) : 0.35 * M * g;
    const base = T / this.wheels.length;
    // share the torques out by each jet's lever (least effort): pitch by how far forward it sits,
    // roll by how far left, turning by pushing front and back corners opposite ways
    const kp_ = (I.pitch * aP) / I.sz, kr_ = (I.roll * aRo) / I.sx, ky_ = (I.yaw * aY) / I.sz;
    const maxT = HOVER.maxJet * M * g;
    for (const w of this.wheels) {
      const J = w.jet;
      const t = base + kp_ * J.lz + kr_ * J.lx;
      J.T = Math.max(0, Math.min(maxT, t));
      J.lat = Math.max(-0.4 * maxT, Math.min(0.4 * maxT, ky_ * J.lz)); // + = push the corner left
    }
    this.steerAngle *= 0.9;
  }

  // full lock at the current speed (radians)
  steerLock() {
    const v = Math.max(4, Math.abs(this.speed));
    const lock = (this.wheelbase * TUNE.mu * GRAVITY) / (v * v) + TUNE.peakSlip * 1.15;
    return Math.min(TUNE.maxSteer, lock) * (TURN_RADIUS.value / 100);
  }

  // how far bent wheels steer the car on their own (front toe steers, rear toe counter-steers)
  toeBias() {
    let f = 0, nf = 0, r = 0, nr = 0;
    for (const w of this.wheels) { if (w.node.links <= 0) continue; if (w.front) { f += w.toe; nf++; } else { r += w.toe; nr++; } }
    return (nf ? f / nf : 0) - (nr ? r / nr : 0);
  }

  // a corner that got bent in a crash turns its wheel: fit the rotation of the wheel and its mounts
  // against their rest layout (in the car's right/forward plane), smoothed so suspension flex averages out
  measureToe(w, dt) {
    const F = this.f, R = this.r, cl = w.cluster, rest = w.rest;
    let cx = 0, cz = 0, rx = 0, rz = 0, k = 0;
    const cur = this._toeBuf || (this._toeBuf = []);
    for (let i = 0; i < cl.length; i++) {
      const n = cl[i];
      const a = n.x * R.x + n.y * R.y + n.z * R.z, b = n.x * F.x + n.y * F.y + n.z * F.z;
      cur[2 * i] = a; cur[2 * i + 1] = b;
      const wt = i === 0 ? 3 : 1; // the wheel node itself counts most
      cx += a * wt; cz += b * wt; rx += rest[i][0] * wt; rz += rest[i][1] * wt; k += wt;
    }
    cx /= k; cz /= k; rx /= k; rz /= k;
    let sc = 0, sd = 0;
    for (let i = 0; i < cl.length; i++) {
      const wt = i === 0 ? 3 : 1;
      const pa = rest[i][0] - rx, pb = rest[i][1] - rz, qa = cur[2 * i] - cx, qb = cur[2 * i + 1] - cz;
      sd += (pa * qa + pb * qb) * wt; sc += (pa * qb - pb * qa) * wt;
    }
    let toe = Math.atan2(sc, sd) * TUNE.toeGain;
    toe = Math.abs(toe) < 0.012 ? 0 : toe - Math.sign(toe) * 0.012; // ignore tiny flex
    toe = Math.max(-0.35, Math.min(0.35, toe));
    w.toe += (toe - w.toe) * Math.min(1, dt / 0.4);
    if (!(w.toe === w.toe)) w.toe = 0;
  }

  applyForces(h) {
    if (this.remote) { this.remote.pull(h); return; }
    // an unlatched hood catches the wind and flaps up at speed
    const hood = this.parts.hood;
    if (hood && hood.attached && hood.latch.length && hood.latch.every((b) => b.broken) && this.speed > 8) {
      this.flutter = (this.flutter || 0) + h;
      const a = 0.05 * this.speed * this.speed * (0.75 + 0.35 * Math.sin(this.flutter * 23) * Math.sin(this.flutter * 7.1));
      const d = a * h * h, u = this.u;
      for (const n of hood.free) { n.x += u.x * d; n.y += u.y * d; n.z += u.z * d; }
    }
    const ctrl = this.ctrl;
    const F = this.f, R = this.r;
    // jet boost pushes the whole body along its nose (wheels, roof, in the air, whatever way up it is)
    if (this.boosting) {
      const vf = this.vel.x * F.x + this.vel.y * F.y + this.vel.z * F.z;
      const d = TUNE.boost * Math.max(0, 1 - Math.max(0, vf) / TUNE.boostVmax) * h * h;
      for (const n of this.body.nodes) { n.x += F.x * d; n.y += F.y * d; n.z += F.z * d; }
    }
    if (this.fold > 0) {
      // each jet pushes its corner (the wheel and the nodes it is bolted to) along the jet's own axis
      const RR = this.r;
      for (const w of this.wheels) {
        const J = w.jet;
        if ((J.T <= 0 && J.lat === 0) || w.node.links <= 0) continue;
        const k = (h * h) / J.cmass;
        const fx = J.d[0] * J.T - RR.x * J.lat, fy = J.d[1] * J.T - RR.y * J.lat, fz = J.d[2] * J.T - RR.z * J.lat;
        for (const n of w.cluster) { if (n.links <= 0) continue; n.x += fx * k; n.y += fy * k; n.z += fz * k; }
      }
      if (this.fold > 0.5) return; // folded wheels give no traction
    }
    if (this.u.y < 0.25) return; // on its side / roof: no traction
    let tfx = 0, tfy = 0, tfz = 0; // total tyre push this substep (momentum), for the weight transfer below
    for (const w of this.wheels) {
      const n = w.node;
      const scale = w.scale;
      // load from the ground push on the wheel last substep (weight transfer, bumps, airborne wheels)
      const Ln = (n.mass * n.jn) / (h * h);
      w.load += (Ln - w.load) * Math.min(1, h / 0.03);
      const kL = Math.max(0, Math.min(2.5, w.load / w.load0));
      const loadGrip = kL * (1 - TUNE.loadSens * (kL - 1));
      const maxBase = TUNE.mu * w.grip * GRAVITY * h * scale * loadGrip;
      w.slip = 0;
      w.ang = (w.front ? this.steerAngle : 0) + w.toe;
      if (!n.contact || n.links <= 0) continue;
      const ang = w.ang;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      let hx = F.x * ca - R.x * sa, hy = F.y * ca - R.y * sa, hz = F.z * ca - R.z * sa;
      const nx = n.nx, ny = n.ny, nz = n.nz;
      const dn = hx * nx + hy * ny + hz * nz;
      hx -= nx * dn; hy -= ny * dn; hz -= nz * dn;
      const hl = Math.hypot(hx, hy, hz);
      if (hl < 1e-6) continue;
      hx /= hl; hy /= hl; hz /= hl;
      const sx = ny * hz - nz * hy, sy = nz * hx - nx * hz, sz = nx * hy - ny * hx;

      let vx = 0, vy = 0, vz = 0, m = 0;
      for (const c of w.cluster) {
        if (c.links <= 0) continue;
        vx += (c.x - c.px) * c.mass; vy += (c.y - c.py) * c.mass; vz += (c.z - c.pz) * c.mass; m += c.mass;
      }
      if (m <= 0) continue;
      vx /= m * h; vy /= m * h; vz /= m * h;
      const vl = vx * sx + vy * sy + vz * sz;
      const vf = vx * hx + vy * hy + vz * hz;

      let af = 0;
      if (ctrl.throttle > 0) af += TUNE.engine * ctrl.throttle * Math.max(0, 1 - Math.max(0, vf) / TUNE.vmax);
      if (ctrl.brake > 0) {
        if (vf > 0.8) af -= TUNE.brake * ctrl.brake;
        else af -= TUNE.reverse * ctrl.brake * Math.max(0, 1 + Math.min(0, vf) / TUNE.vrev);
      }
      let dvf = af * h * scale;
      if (ctrl.brake > 0 && vf > 0 && dvf < -vf) dvf = -vf;
      dvf -= vf * 0.00004; // rolling resistance

      const hand = (ctrl.handbrake > 0 && !w.front) || this.parked;
      if (hand) dvf = -vf * 0.5;
      const maxDv = maxBase * (hand && !this.parked ? 0.3 : hand ? 0.55 : 1);
      // slip-angle tire curve: grip builds with slip, peaks near 7 degrees, then falls off to a slide
      const alpha = Math.atan2(Math.abs(vl), Math.max(Math.abs(vf), 4));
      const curve = alpha < TUNE.peakSlip ? Math.sin((Math.PI / 2) * (alpha / TUNE.peakSlip))
        : TUNE.slideGrip + (1 - TUNE.slideGrip) * Math.exp(-(alpha - TUNE.peakSlip) / 0.2);
      let dvl = -Math.sign(vl) * Math.min(curve * maxDv, Math.abs(vl) * TUNE.latKill * (hand ? 0.3 : 1));
      // friction circle, lateral grip first
      const rem = Math.sqrt(Math.max(0, maxDv * maxDv - dvl * dvl));
      if (Math.abs(dvf) > rem) dvf = Math.sign(dvf) * rem;

      // how hard this tire is sliding (m/s), for smoke and sound
      w.slip = Math.max(Math.abs(vl + dvl), hand ? Math.abs(vf) : 0);
      const ax = (hx * dvf + sx * dvl) * h, ay = (hy * dvf + sy * dvl) * h, az = (hz * dvf + sz * dvl) * h;
      for (const c of w.cluster) { c.px -= ax; c.py -= ay; c.pz -= az; tfx += ax * c.mass; tfy += ay * c.mass; tfz += az * c.mass; }
    }
    this.weightTransfer(tfx, tfy, tfz, h);
  }

  // The tyres push at the road, below the body's centre of mass, so braking pitches the nose down,
  // accelerating squats the tail and cornering rolls the body to the outside, onto its springs.
  // An equal up/down push on the body's halves: it tips the car, it doesn't move it.
  weightTransfer(px, py, pz, h) {
    const S = this.susp;
    if (!S) return;
    const F = this.f, R = this.r, U = this.u;
    // spring preload: softer springs would let the body sag, so they push the body up off the wheels
    // (and the wheels down) by the extra, keeping the ride height
    const pre = GRAVITY * PRELOAD * (1 - 1 / Math.max(1, TUNE.springSoft / 2.5)) * Math.max(0, U.y);
    if (pre > 0) {
      const db = pre * h * h, dw = -pre * S.M / S.wheelM * h * h;
      for (const n of this.shell) { if (n.links <= 0) continue; n.x += U.x * db; n.y += U.y * db; n.z += U.z * db; }
      for (const w of this.wheels) { const n = w.node; if (n.links <= 0) continue; n.x += U.x * dw; n.y += U.y * dw; n.z += U.z * dw; }
    }
    if (TUNE.rollHeight <= 0) return;
    // the tyres' acceleration of the car along its nose and to its right (m/s^2)
    const aF = (px * F.x + py * F.y + pz * F.z) / (S.M * h * h), aR = (px * R.x + py * R.y + pz * R.z) / (S.M * h * h);
    const H = TUNE.rollHeight;
    const push = (half, f) => { // f: force along up (N per kg of the whole car)
      if (!half.m) return;
      const d = (f * S.M / half.m) * h * h;
      for (const n of half.ns) { if (n.links <= 0) continue; n.x += U.x * d; n.y += U.y * d; n.z += U.z * d; }
    };
    const pitch = aF * H / Math.max(1, this.wheelbase); // braking (aF < 0): nose down, tail up
    push(S.front, pitch * 0.5); push(S.rear, -pitch * 0.5);
    const roll = aR * H / Math.max(0.8, S.track);       // pulled left (aR < 0): the right side sinks
    push(S.right, roll * 0.5); push(S.left, -roll * 0.5);
  }

  // 0..1 structural integrity
  integrity() {
    if (this.remote) return this.remote.integ; // the owner's number
    let dmg = 0;
    const beams = this.structBeams;
    for (const b of beams) dmg += b.broken ? 1 : Math.min(1, Math.abs(b.rest / b.rest0 - 1) * 4);
    return Math.max(0, 1 - (dmg / beams.length) * 2.2);
  }
}

// Simple pursuit AI
export class AIDriver {
  constructor(car, target, o = {}) {
    this.car = car;
    this.target = target;          // () => car | {pos, vel} | null
    this.delay = o.delay ?? 0;
    this.maxThrottle = o.throttle ?? 1;
    this.lead = o.lead ?? 0.6;
    this.stuck = 0;
    this.reverseT = 0;
    this.cruise = o.cruise ?? false; // drive straight ahead
  }
  update(dt) {
    const c = this.car, ctrl = c.ctrl;
    ctrl.handbrake = 0;
    if (this.delay > 0) { this.delay -= dt; ctrl.throttle = 0; ctrl.brake = 0; ctrl.handbrake = 1; return; }
    if (c.integrity() < 0.12) { ctrl.throttle = 0; ctrl.brake = 0; ctrl.steer = 0; return; } // wrecked
    if (this.cruise) { ctrl.throttle = this.maxThrottle; ctrl.brake = 0; ctrl.steer = 0; return; }
    const t = this.target();
    if (!t) { ctrl.throttle = 0; return; }
    const dx0 = t.pos.x - c.pos.x, dz0 = t.pos.z - c.pos.z;
    const dist = Math.hypot(dx0, dz0);
    const lead = Math.min(1.5, (dist / 30) * this.lead);
    const tx = t.pos.x + t.vel.x * lead, tz = t.pos.z + t.vel.z * lead;
    const dx = tx - c.pos.x, dz = tz - c.pos.z;
    const ahead = dx * c.f.x + dz * c.f.z, right = dx * c.r.x + dz * c.r.z;
    const ang = Math.atan2(-right, ahead); // + = target is to the left
    if (this.reverseT > 0) {
      this.reverseT -= dt;
      ctrl.throttle = 0; ctrl.brake = 1; ctrl.steer = -Math.sign(ang);
      return;
    }
    ctrl.steer = Math.max(-1, Math.min(1, ang * 2.2 - c.toeBias() / c.steerLock()));
    ctrl.throttle = this.maxThrottle * (Math.abs(ang) > 1.4 ? 0.55 : 1);
    ctrl.brake = 0;
    if (c.speedAbs < 1.5) this.stuck += dt; else this.stuck = 0;
    if (this.stuck > 1.6) { this.reverseT = 1.1; this.stuck = 0; }
  }
}
