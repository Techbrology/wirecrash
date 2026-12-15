// Soft-body car: a truss of nodes & beams with four wheel nodes and a simple tire model.
import { Node, Beam, Body, GRAVITY } from './physics.js';

const XS = [-0.85, 0, 0.85];
const YS = [0.62, 1.12];
const ZS = [-2.1, -1.05, 0, 1.05, 2.1];
const ROOF = [[-0.72, 1.62, -0.95], [0.72, 1.62, -0.95], [-0.72, 1.62, 0.2], [0.72, 1.62, 0.2]];
// [x, y, z, isFront]   (+x is the car's left, +z is forward)
const WHEELS = [[0.85, 0.36, 1.35, true], [-0.85, 0.36, 1.35, true], [0.85, 0.36, -1.35, false], [-0.85, 0.36, -1.35, false]];

export const SOFTNESS = { value: 0.55 };

export const TUNE = {
  engine: 13,      // m/s^2 at standstill
  vmax: 48,        // m/s top speed
  brake: 20,
  reverse: 7,
  vrev: 10,
  mu: 1.0,         // tire friction coefficient
  latKill: 0.35,   // fraction of lateral slip removed per substep (before friction limit)
  maxSteer: 0.55,
};

const ldist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export class Car {
  constructor(world, { x = 0, y = 0, z = 0, yaw = 0, color = '#38f6ff', name = 'car', speed = 0, parked = false } = {}) {
    this.world = world;
    this.color = color;
    this.name = name;
    this.parked = parked;
    this.ctrl = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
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
    for (const lz of ZS) for (const ly of YS) for (const lx of XS) chassis.push(mk([lx, ly, lz], { mass: 1, r: 0.22, hr: 0.42, mu: 0.55 }));
    const roof = ROOF.map(l => { const n = mk(l, { mass: 0.6, r: 0.22, hr: 0.42, mu: 0.55 }); n.roof = true; return n; });
    const shell = chassis.concat(roof);
    this.shell = shell;

    const sameFace = (a, b) => {
      const la = a.local, lb = b.local;
      if (a.roof || b.roof) return true;
      return la[0] === lb[0] || la[1] === lb[1] || la[2] === lb[2];
    };
    for (let i = 0; i < shell.length; i++) {
      for (let j = i + 1; j < shell.length; j++) {
        const a = shell[i], b = shell[j];
        const d = ldist(a.local, b.local);
        const lim = (a.roof || b.roof) ? 1.85 : 1.6;
        if (d <= lim) body.addBeam(new Beam(a, b, { k: 1, yieldS: 0.1, plastic: 0.6, breakS: 0.6, damp: 0.03, internal: !sameFace(a, b) }));
      }
    }

    this.wheels = WHEELS.map(([lx, ly, lz, front]) => {
      const n = mk([lx, ly, lz], { mass: 1.4, r: 0.36, hr: 0.4, mu: 0.05 });
      n.wheel = true;
      const cluster = [n];
      for (const m of chassis) {
        const d = ldist(n.local, m.local);
        if (d <= 1.3) body.addBeam(new Beam(n, m, { k: 1, yieldS: 0.25, plastic: 0.3, breakS: 0.8, damp: 0.06, internal: true }));
        if (d <= 1.0) cluster.push(m);
      }
      return { node: n, front, cluster, spin: 0, side: Math.sign(lx) };
    });

    const pick = f => chassis.filter(n => f(n.local));
    this.frontRow = pick(l => l[2] === 1.05);
    this.rearRow = pick(l => l[2] === -1.05);
    this.leftSide = pick(l => l[0] === 0.85 && Math.abs(l[2]) <= 1.05);
    this.rightSide = pick(l => l[0] === -0.85 && Math.abs(l[2]) <= 1.05);
    this.shadowNodes = [pick(l => l[0] === 0.85 && l[1] === 0.62 && l[2] === 2.1)[0], pick(l => l[0] === -0.85 && l[1] === 0.62 && l[2] === 2.1)[0],
                        pick(l => l[0] === -0.85 && l[1] === 0.62 && l[2] === -2.1)[0], pick(l => l[0] === 0.85 && l[1] === 0.62 && l[2] === -2.1)[0]];

    let M = 0; for (const n of body.nodes) M += n.mass;
    let CM = 0; for (const w of this.wheels) for (const n of w.cluster) CM += n.mass;
    this.mass = M;
    this.forceScale = M / CM;

    this.pos = { x, y, z }; this.vel = { x: 0, y: 0, z: 0 };
    this.f = { x: s, y: 0, z: c }; this.r = { x: -c, y: 0, z: s }; this.u = { x: 0, y: 1, z: 0 };
    this.speed = speed; this.speedAbs = Math.abs(speed);
    world.addBody(body);
    world.controllers.push(this);
    this.updateFrame();
    this.initialBeams = body.beams.length;
    this.setSoftness(SOFTNESS.value);
  }

  // 0 = stiff truss, 1 = jelly
  setSoftness(s) {
    const shell = 2e-5 * Math.pow(400, s);
    for (const b of this.body.beams) {
      const wheel = b.a.wheel || b.b.wheel;
      b.compliance = wheel ? shell * 2.5 + 2e-4 : shell;
      if (!wheel) b.yieldS = 0.03 + 0.1 * s; // stiffer metal dents at smaller stretch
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
    const target = this.ctrl.steer * TUNE.maxSteer / (1 + Math.abs(this.speed) / 16);
    this.steerAngle += (target - this.steerAngle) * Math.min(1, dt * 10);
    for (const w of this.wheels) w.spin += (this.speed * dt) / 0.36;
  }

  applyForces(h) {
    const ctrl = this.ctrl;
    const F = this.f, R = this.r;
    if (this.u.y < 0.25) return; // on its side / roof: no traction
    const scale = this.forceScale;
    const maxBase = TUNE.mu * GRAVITY * h * scale;
    for (const w of this.wheels) {
      const n = w.node;
      if (!n.contact || n.links <= 0) continue;
      const ang = w.front ? this.steerAngle : 0;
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
      const maxDv = maxBase * (hand ? 0.55 : 1);
      let dvl = -vl * TUNE.latKill * (hand ? 0.3 : 1);
      // friction circle, lateral grip first
      if (Math.abs(dvl) > maxDv) dvl = Math.sign(dvl) * maxDv;
      const rem = Math.sqrt(Math.max(0, maxDv * maxDv - dvl * dvl));
      if (Math.abs(dvf) > rem) dvf = Math.sign(dvf) * rem;

      const ax = (hx * dvf + sx * dvl) * h, ay = (hy * dvf + sy * dvl) * h, az = (hz * dvf + sz * dvl) * h;
      for (const c of w.cluster) { c.px -= ax; c.py -= ay; c.pz -= az; }
    }
  }

  // 0..1 structural integrity
  integrity() {
    let dmg = 0;
    const beams = this.body.beams;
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
    ctrl.steer = Math.max(-1, Math.min(1, ang * 2.2));
    ctrl.throttle = this.maxThrottle * (Math.abs(ang) > 1.4 ? 0.55 : 1);
    ctrl.brake = 0;
    if (c.speedAbs < 1.5) this.stuck += dt; else this.stuck = 0;
    if (this.stuck > 1.6) { this.reverseT = 1.1; this.stuck = 0; }
  }
}
