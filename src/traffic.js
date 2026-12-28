// City traffic: lots of cars, but only the ones near a player are real soft bodies.
//
// Every traffic car has a TrafficDriver (city.js). Near a player (and up to a cap) it drives a real Car
// in the physics world. Further away it's a "ghost": it keeps driving its lane path by the same rules,
// with no physics, and is drawn as a cheap instanced copy (ghostview.js).
//
// A car that has been hit keeps its damage: its Car (every node, every bent or broken beam) is kept out
// of the physics world rather than thrown away. A dented car that can still drive carries on as a ghost
// with its real (dented) body moved along with it; a wreck stays where it died. Come back and they're
// real again, exactly as they were. Wrecks nobody's near get towed after a while, and the driver comes
// back as a fresh car somewhere out of sight.
import { Car } from './car.js';
import { World } from './physics.js';
import { TrafficDriver } from './city.js';

const ON = 62;       // becomes real within this distance of a player
const OFF = 85;      // goes back to being a ghost beyond this
const TOW_AFTER = 150; // s a wreck sits with nobody within TOW_FAR before it's towed
const TOW_FAR = 110;

export class TrafficManager {
  // ghosts: false (online) = every car always real
  constructor(world, city, { ghosts = true, maxLive = 13, makeCar, spawnSpot } = {}) {
    this.world = world;
    this.city = city;
    this.ghosts = ghosts;
    this.maxLive = maxLive;
    this.makeCarAt = makeCar;   // (x, z, yaw, speed, model, color) -> Car
    this.spawnSpot = spawnSpot; // (awayFrom[], minDist) -> lane spot
    this.drivers = [];
    this.agents = [];           // what drivers see: every traffic car (real or ghost) and every player
    this.added = [];            // real cars that joined the world this frame (main.js adds them to S.cars)
    this.removed = [];          // ... and that left it
    this.centroid = new Map();  // model -> where a car's centre sits relative to its build origin
  }

  add(drv) { drv.others = () => this.agents; this.drivers.push(drv); return drv; }

  // cars to draw that aren't in the world: damaged cars driving on as ghosts, and wrecks out of range
  get dormant() { return this.drivers.filter((d) => d.car && !d.live).map((d) => d.car); }

  update(dt, humans) {
    const D = this.drivers;
    this.agents.length = 0;
    for (const d of D) this.agents.push(d.me);
    for (const h of humans) this.agents.push(h);
    if (!this.ghosts) return; // online: every traffic car real, nothing swapped (the network keeps a fixed list)

    // distance to the nearest player
    for (const d of D) {
      const p = d.me.pos;
      let best = Infinity;
      for (const h of humans) best = Math.min(best, (h.pos.x - p.x) ** 2 + (h.pos.z - p.z) ** 2);
      d.near = Math.sqrt(best);
    }
    // who should be real: everything close, nearest first, up to the cap
    const want = D.filter((d) => d.near < (d.live ? OFF : ON)).sort((a, b) => a.near - b.near).slice(0, this.maxLive);
    const set = new Set(want);
    for (const d of D) if (d.live && !set.has(d)) this.toGhost(d);
    let n = 0; // a few a frame at most (nearest first), so a burst doesn't stall a frame
    for (const d of want) if (!d.live && n++ < 3) this.toLive(d);

    for (const d of D) {
      if (d.live) continue;
      // a dented car driving on as a ghost: its real body goes along with it
      if (d.car && !d.wrecked) this.carry(d, dt);
      // wrecks out of everyone's sight get towed; the driver comes back as a fresh car elsewhere
      if (d.wrecked) {
        d.towT = d.near > TOW_FAR ? (d.towT || 0) + dt : 0;
        if (d.towT > TOW_AFTER) this.respawn(d, humans);
      } else if (d.lostT > 45 && d.near > OFF) this.respawn(d, humans); // gridlocked ghost: quietly move it
    }
  }

  // ghost -> real
  toLive(d) {
    if (d.car) {
      // the saved car, exactly as it was (moved along if it kept driving)
      this.wake(d.car);
    } else {
      const g = d.g;
      const c = this.centre(d.model), s = Math.sin(g.yaw), co = Math.cos(g.yaw);
      // build origin such that the car's centre lands on the ghost's
      const ox = g.pos.x - (c.x * co + c.z * s), oz = g.pos.z - (-c.x * s + c.z * co);
      d.car = this.makeCarAt(ox, oz, g.yaw, g.speed, d.model, d.color);
      d.integ = null;
    }
    d.live = true;
    d.car.isAI = true;
    this.added.push(d.car);
  }

  // real -> ghost
  toGhost(d) {
    const car = d.car;
    d.live = false;
    this.removed.push(car);
    if (!d.wrecked && this.pristine(car)) {
      // not a scratch on it: let it go, the ghost is drawn from the shared model
      car.destroy();
      d.car = null;
    } else {
      this.sleep(car, !d.wrecked);
      if (!d.wrecked) this.snapshot(d);
    }
    // the ghost picks up where the car is
    const g = d.g;
    g.pos.x = car.pos.x; g.pos.z = car.pos.z;
    g.speed = d.wrecked ? 0 : Math.max(0, car.speed);
    d.ga = 0; d.launchT = 0; d.lostT = 0;
    if (!d.wrecked) {
      // snap to its path, sliding across from where the car actually was
      d.ghostPose(0);
      d.off.x = car.pos.x - (d.g.pos.x - d.off.x); d.off.z = car.pos.z - (d.g.pos.z - d.off.z);
      d.ghostPose(0);
    } else {
      g.yaw = Math.atan2(car.f.x, car.f.z);
      g.f.x = car.f.x; g.f.z = car.f.z; g.r.x = car.r.x; g.r.z = car.r.z;
      g.vel.x = g.vel.z = 0; g.speedAbs = 0;
    }
  }

  // nothing bent, broken or missing
  pristine(car) {
    if (car.body.brokenCount > 0) return false;
    for (const p of Object.values(car.parts)) if (!p.attached) return false;
    for (const b of car.structBeams) if (b.broken || Math.abs(b.rest / b.rest0 - 1) > 0.008) return false;
    return true;
  }

  // out of the physics world, kept as it is. A car that drives on loses the panels it already shed
  // (they'd be left lying in the road); a wreck keeps them where they fell
  sleep(car, moving) {
    const w = this.world, mine = new Set([car.body]);
    for (const p of Object.values(car.parts)) if (p.detachedBody) { mine.add(p.detachedBody); if (moving) p.gone = true; }
    w.bodies = w.bodies.filter((b) => !mine.has(b));
    w.controllers = w.controllers.filter((c) => c !== car);
    if (!moving) for (const n of car.allNodes) { n.px = n.x; n.py = n.y; n.pz = n.z; }
  }

  wake(car) {
    const w = this.world;
    w.addBody(car.body);
    for (const p of Object.values(car.parts)) if (p.detachedBody && !p.gone) w.addBody(p.detachedBody);
    w.controllers.push(car);
    car.updateFrame();
  }

  // the car's shape in its own frame, to carry it along the ghost's path
  snapshot(d) {
    const car = d.car, P = car.pos, f = car.f, u = car.u, r = car.r;
    d.shape = car.body.nodes.map((n) => {
      const x = n.x - P.x, y = n.y - P.y, z = n.z - P.z;
      return [x * r.x + y * r.y + z * r.z, x * u.x + y * u.y + z * u.z, x * f.x + y * f.y + z * f.z];
    });
    d.shapeY = P.y;
  }

  carry(d, dt) {
    const car = d.car, g = d.g, N = car.body.nodes, h = this.world.h;
    if (!d.shape || d.shape.length !== N.length) return;
    const s = Math.sin(g.yaw), c = Math.cos(g.yaw);
    const vx = g.vel.x * h, vz = g.vel.z * h;
    for (let i = 0; i < N.length; i++) {
      const n = N[i], L = d.shape[i];
      // r = (-cos, 0, sin), f = (sin, 0, cos)
      n.x = g.pos.x - L[0] * c + L[2] * s;
      n.y = d.shapeY + L[1];
      n.z = g.pos.z + L[0] * s + L[2] * c;
      n.px = n.x - vx; n.py = n.y; n.pz = n.z - vz;
    }
    car.updateFrame();
  }

  // a fresh ghost somewhere nobody's looking
  respawn(d, humans) {
    const sp = this.spawnSpot(humans.map((h) => h.pos), TOW_FAR);
    if (!sp) return;
    if (d.car) { if (d.live) { d.car.destroy(); this.removed.push(d.car); } d.car = null; }
    d.shape = null; d.towT = 0; d.live = false;
    d.reset(null, sp);
  }

  // where a model's centre sits relative to the origin it's built at (yaw 0)
  centre(model) {
    const k = model || 'box';
    let c = this.centroid.get(k);
    if (!c) {
      const car = new Car(new World(), { model, detail: 'std' });
      c = { x: car.pos.x, z: car.pos.z };
      this.centroid.set(k, c);
    }
    return c;
  }
}
