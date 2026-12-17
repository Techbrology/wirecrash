// Race rules (countdown, laps, positions) and an AI that drives the racing line.
import { TUNE } from './car.js';
import { GRAVITY } from './physics.js';

const wrap = (i, n) => ((i % n) + n) % n;

// nearest waypoint to (x, z), searching around a previous guess
function nearest(pts, x, z, guess, back = 6, ahead = 30) {
  const n = pts.length;
  let best = guess, bd = Infinity;
  for (let k = -back; k <= ahead; k++) {
    const i = wrap(guess + k, n), p = pts[i];
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return { i: best, d: Math.sqrt(bd) };
}

export class Race {
  constructor(path, cars, { laps = 3, player } = {}) {
    this.path = path;
    this.open = !!path.open;    // point to point (downhill): no laps, finish at path.finish
    this.laps = this.open ? 1 : laps;
    this.player = player;
    this.t = -3.5;            // countdown, race starts at 0
    this.finished = [];       // cars in finishing order
    this.entries = cars.map((car) => this.makeEntry(car));
  }

  makeEntry(car) {
    const n = this.path.pts.length;
    const g = nearest(this.path.pts, car.pos.x, car.pos.z, 0, n, n);
    if (this.open) return { car, idx: g.i, lap: 1, half: false, time: null, best: null, lapStart: 0, off: g.d, low: 0 };
    // cars behind the line start on "lap 0" so crossing it begins lap 1
    return { car, idx: g.i, lap: g.i > n / 2 ? 0 : 1, half: false, time: null, best: null, lapStart: 0, off: g.d };
  }

  // multiplayer: other players' cars join and leave
  addCar(car) { if (!this.entry(car)) this.entries.push(this.makeEntry(car)); }
  removeCar(car) {
    this.entries = this.entries.filter((e) => e.car !== car);
    this.finished = this.finished.filter((e) => e.car !== car);
  }

  get running() { return this.t >= 0; }

  update(dt) {
    this.t += dt;
    const pts = this.path.pts, n = pts.length;
    for (const e of this.entries) {
      const prev = e.idx;
      const g = nearest(pts, e.car.pos.x, e.car.pos.z, prev);
      e.idx = g.i; e.off = g.d;
      if (this.open) {
        if (e.idx >= this.path.finish && e.time == null && this.running) { e.time = this.t; e.best = this.t; this.finished.push(e); }
        // fell off the road: back on it after a moment (cars this machine simulates only)
        e.low = !e.car.remote && e.car.pos.y < pts[e.idx].y - 4 ? e.low + dt : 0;
        if (e.low > 1.2) { e.low = 0; this.respawn(e); }
        continue;
      }
      if (e.idx > n * 0.4 && e.idx < n * 0.6) e.half = true;
      if (prev > n * 0.85 && e.idx < n * 0.15 && (e.half || e.lap === 0)) {
        if (e.lap > 0 && this.running) {
          const lt = this.t - e.lapStart;
          e.best = e.best == null ? lt : Math.min(e.best, lt);
        }
        e.lapStart = Math.max(0, this.t);
        e.lap++; e.half = false;
        if (e.lap > this.laps && e.time == null) { e.time = this.t; this.finished.push(e); }
      }
    }
  }

  // drop a car back on the center line a little behind where it was
  respawn(e) {
    const pts = this.path.pts, n = pts.length;
    // the first spot (a little behind, then further back, across the road) with no other car on it
    const clear = (x, z) => this.entries.every((o) => o === e || (o.car.pos.x - x) ** 2 + (o.car.pos.z - z) ** 2 > 36);
    const lats = [0, 4, -4, 2, -2, 5.5, -5.5];
    let spot = null;
    for (const back of [2, 5, 8, 11, 14, 18, 24]) {
      const i = this.open ? Math.max(0, e.idx - back) : wrap(e.idx - back, n), p = pts[i];
      for (const dl of lats) {
        const lat = (this.open ? p.ai || 0 : 0) + dl;
        if (Math.abs(lat) > this.path.width / 2 - 1.8) continue;
        const x = p.x + p.nx * lat, z = p.z + p.nz * lat;
        if (this.open && p.free && !p.free.some(([lo, hi]) => lat >= lo && lat <= hi)) continue;
        if (clear(x, z)) { spot = { p, x, z }; break; }
      }
      if (spot) break;
    }
    if (!spot) { const p = pts[this.open ? Math.max(0, e.idx - 2) : wrap(e.idx - 2, n)]; spot = { p, x: p.x, z: p.z }; }
    const { p, x, z } = spot;
    e.car.respawn(x, z, Math.atan2(p.tx, p.tz), this.open ? p.y + 0.6 : 0.15);
  }

  progress(e) { return e.time != null ? 1e9 - this.finished.indexOf(e) : e.lap * this.path.pts.length + e.idx; }
  // metres left to the finish (point to point)
  toGo(e) { return Math.max(0, (this.path.finish - e.idx) * this.path.step); }
  order() { return this.entries.slice().sort((a, b) => this.progress(b) - this.progress(a)); }
  entry(car) { return this.entries.find((e) => e.car === car); }
}

// Racing AI: look ahead along the path for steering, and plan speed from the curvature ahead.
export class RaceDriver {
  constructor(car, race, o = {}) {
    this.car = car;
    this.race = race;
    this.skill = o.skill ?? 1;       // fraction of the grip it dares to use
    this.lane = o.lane ?? 0;         // preferred offset from the center line (m)
    this.stuck = 0;
    this.reverseT = 0;
    this.phase = Math.random() * 6;
  }

  update(dt) {
    const c = this.car, ctrl = c.ctrl, race = this.race;
    ctrl.handbrake = 0;
    if (!race.running) { ctrl.throttle = 0; ctrl.brake = 0; ctrl.handbrake = 1; return; }
    const e = race.entry(c);
    if (c.integrity() < 0.12) { ctrl.throttle = 0; ctrl.brake = 0; ctrl.handbrake = 1; ctrl.steer = 0; return; }
    const done = e.time != null; // finished: a slow lap out of the way instead of stopping on the racing line
    // flipped, or stuck for a long time: back onto the track
    this.flipT = c.u.y < 0.3 ? (this.flipT || 0) + dt : 0;
    this.lostT = c.speedAbs < 2 ? (this.lostT || 0) + dt : 0;
    if (this.flipT > 2 || this.lostT > 6) { race.respawn(e); this.flipT = this.lostT = 0; this.reverseT = 0; return; }
    const pts = race.path.pts, n = pts.length, step = race.path.step;
    const open = race.open, wrap = open ? (i) => Math.max(0, Math.min(n - 1, i)) : (i) => ((i % n) + n) % n;
    const v = Math.max(0, c.speed);

    // steering: aim at a point ahead on our lane
    const look = Math.round((5 + v * 0.42) / step);
    const p = pts[wrap(e.idx + look, n)];
    this.phase += dt * 0.15;
    const half = race.path.width / 2 - 1.6;
    let lane = done ? Math.sign(this.lane || 1) * half : this.lane + Math.sin(this.phase) * 0.8;
    if (open && !done && p.free) {
      // keep our own lane, squeezing into the gap between obstacles (sticking to the gap we're already in)
      const prevLane = this.gapLane ?? lane;
      let best = lane, bc = Infinity;
      for (const [lo, hi] of p.free) {
        const m = hi - lo > 6 ? 1.5 : 0; // in a wide gap, aim well inside it, not at its edge
        const c = Math.max(lo + m, Math.min(hi - m, lane)), cost = Math.abs(c - lane) + 0.6 * Math.abs(c - prevLane);
        if (cost < bc) { bc = cost; best = c; }
      }
      lane = this.gapLane = best;
    }

    // traffic: don't run into a slower car ahead in our lane
    const p0 = pts[e.idx];
    const myOff = (c.pos.x - p0.x) * p0.nx + (c.pos.z - p0.z) * p0.nz;
    const aBrake = TUNE.mu * GRAVITY * 0.5;
    let follow = Infinity;
    for (const o of race.entries) {
      if (o === e || o.car.integrity() < 0.05) continue;
      const gap = (open ? o.idx - e.idx : wrap(o.idx - e.idx, n)) * step;
      if (gap <= 0 || gap > 10 + v * 1.4) continue;
      const oc = o.car, ov = oc.vel.x * c.f.x + oc.vel.z * c.f.z;
      if (ov > v - 0.5) continue;
      const oOff = (oc.pos.x - p0.x) * p0.nx + (oc.pos.z - p0.z) * p0.nz;
      if (Math.abs(oOff - myOff) < 2.3) follow = Math.min(follow, Math.sqrt(Math.max(0, ov) ** 2 + 2 * aBrake * Math.max(0, gap - 7)));
    }
    const tx = p.x + p.nx * lane, tz = p.z + p.nz * lane;
    const dx = tx - c.pos.x, dz = tz - c.pos.z;
    const ahead = dx * c.f.x + dz * c.f.z, right = dx * c.r.x + dz * c.r.z;
    const ang = Math.atan2(-right, ahead);

    if (this.reverseT > 0) {
      this.reverseT -= dt;
      ctrl.throttle = 0; ctrl.brake = 1; ctrl.steer = -Math.sign(ang) || 1;
      return;
    }
    // steer against any pull from bent wheels, like a driver would
    ctrl.steer = Math.max(-1, Math.min(1, ang * 2.6 - c.toeBias() / c.steerLock()));

    // speed: the slowest corner within braking range sets the pace
    // a bent car is driven more carefully
    const aLat = TUNE.mu * GRAVITY * 0.74 * this.skill * (0.7 + 0.3 * Math.min(1, c.integrity() / 0.9));
    let target = Math.min(done ? (open && e.idx > n - 12 ? 0 : 12) : TUNE.vmax, follow);
    const range = Math.min(n - 1, Math.ceil((v * v / (2 * aBrake) + 25) / step));
    for (let k = 1; k <= range; k++) {
      const q = pts[wrap(e.idx + k, n)];
      const vc = Math.sqrt(aLat / Math.max(1e-4, Math.abs(q.k)));
      const allowed = Math.sqrt(vc * vc + 2 * aBrake * k * step);
      if (allowed < target) target = allowed;
      // downhill: an obstacle ahead in our line means a swerve; slow enough to make it
      if (open && q.free && k * step > 3) {
        let need = Infinity;
        for (const [lo, hi] of q.free) need = Math.min(need, myOff < lo ? lo - myOff : myOff > hi ? myOff - hi : 0);
        if (need > 0) {
          const vs = k * step * Math.sqrt(aLat / (2 * (need + 0.5)));
          if (vs < target) target = vs;
        }
      }
    }
    // badly misaligned with the track: slow down and turn
    const hd = c.f.x * pts[e.idx].tx + c.f.z * pts[e.idx].tz;
    if (hd < 0.3) target = Math.min(target, 6);
    if (v < target - 0.5) { ctrl.throttle = Math.abs(ang) > 0.9 ? 0.5 : 1; ctrl.brake = 0; }
    else if (v > target + 1.5) { ctrl.throttle = 0; ctrl.brake = Math.min(1, (v - target) / 6); }
    else { ctrl.throttle = 0.3; ctrl.brake = 0; }

    // stuck against a wall or another car: back out
    if (c.speedAbs < 1.2) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (this.stuck > 1.4 || hd < -0.2) { if (this.stuck > 1.4 || c.speedAbs < 3) { this.reverseT = 1.2; this.stuck = 0; } }
  }
}
