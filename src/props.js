// Breakable street furniture: lamp posts, traffic lights, hydrants, signs, bins, benches, cones, trees...
// Each prop is a small node & beam truss like the cars, so it bends, snaps and tumbles. Bolted-down
// props hang on pinned anchor nodes through "bolt" beams that tear out in a hard enough hit.
// A city has hundreds of them, so a prop sleeps (out of the physics) until something comes close.
import { Node, Beam, Body } from './physics.js';

const CELL = 10;
const WAKE_PAD = 2.5;     // m around a moving body that wakes props
const SLEEP_AFTER = 1.5;  // s of stillness before an awake prop goes back to sleep
// beam compliance per kg of its lighter node: light nodes on stiff beams ring (the solver goes unstable)
const STIFF = +(globalThis.PROP_STIFF || 2e-5);
const STILL = 0.2;        // m/s (tall poles keep swaying a little)

// ---------------- building a prop ----------------
// local frame: x = `ax` (a horizontal unit vector), y = up, z = x cross y
class Builder {
  constructor(x, y, z, ax) {
    const l = Math.hypot(ax[0], ax[1]) || 1;
    this.o = [x, y, z]; this.X = [ax[0] / l, ax[1] / l]; this.Z = [-this.X[1], this.X[0]];
    this.nodes = []; this.beams = []; this.bolts = []; this.anchors = [];
  }
  w(lx, ly, lz) {
    const X = this.X, Z = this.Z;
    return [this.o[0] + lx * X[0] + lz * Z[0], this.o[1] + ly, this.o[2] + lx * X[1] + lz * Z[1]];
  }
  node(lx, ly, lz, mass, o = {}) {
    const p = this.w(lx, ly, lz);
    const n = new Node(p[0], p[1], p[2], { mass, r: o.r ?? 0.06, hr: o.hr ?? 0.14, mu: o.mu ?? 0.6, pin: o.pin });
    this.nodes.push(n);
    return this.nodes.length - 1;
  }
  beam(i, j, o = {}) {
    const b = new Beam(this.nodes[i], this.nodes[j], { k: 1, compliance: o.compliance ?? STIFF / Math.min(this.nodes[i].mass, this.nodes[j].mass), yieldS: o.yieldS ?? 0.05, plastic: o.plastic ?? 0.5,
      breakS: o.breakS ?? 0.5, breakC: o.breakC ?? 0, damp: o.damp ?? 0, solid: o.solid ?? true, internal: !!o.internal, bolt: !!o.bolt, minRatio: 0.4, maxRatio: 1.5 });
    this.beams.push(b);
    return b;
  }
  // n nodes around a circle at height y; node 1 -> node 2 runs along +x (so a frame can read the twist)
  ring(y, r, n, mass, o = {}) {
    const out = [];
    for (let k = 0; k < n; k++) {
      const a = Math.PI / 2 + (k * 2 * Math.PI) / n;
      out.push(this.node(Math.cos(a) * r + (o.x || 0), y, Math.sin(a) * r + (o.z || 0), mass, o));
    }
    return out;
  }
  // a box of 8 nodes, size sx * sy * sz, bottom at y0; returns the index list (bottom 4, then top 4)
  box(sx, sy, sz, y0, mass, o = {}) {
    const out = [];
    for (const y of [y0, y0 + sy]) for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) out.push(this.node((x * sx) / 2, y, (z * sz) / 2, mass, o));
    for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) this.beam(out[i], out[j], o.beam);
    return out;
  }
  loop(ring, o) { for (let k = 0; k < ring.length; k++) this.beam(ring[k], ring[(k + 1) % ring.length], o); if (ring.length > 3) for (let k = 0; k < ring.length / 2; k++) this.beam(ring[k], ring[k + ring.length / 2], o); }
  // tie two rings together: straight up and both diagonals
  truss(A, B, o) {
    const n = A.length;
    for (let k = 0; k < n; k++) { this.beam(A[k], B[k], o); this.beam(A[k], B[(k + 1) % n], o); this.beam(A[(k + 1) % n], B[k], o); }
  }
  tie(i, list, o) { for (const j of list) this.beam(i, j, o); }
  // bolt these base nodes to the ground: they're pinned, and every beam from them into the prop is a
  // breakaway bolt. Strain one past its limit and the whole base lets go (see Props.add).
  pinBase(base, _depth, o = {}) {
    const pins = new Set(base.map((i) => this.nodes[i]));
    for (const n of pins) { n.pin = true; n.im = 0; n.px = n.x; n.py = n.y; n.pz = n.z; n.hr0 = n.hr; n.hr = 0.01; } // an immovable node is a wall: cars only meet the beams
    this.base = [...pins];
    for (const b of this.beams) {
      if (pins.has(b.a) === pins.has(b.b)) continue;
      b.bolt = true;
      b.breakS = o.breakS ?? 0.1; b.breakC = o.breakC ?? (o.breakS ?? 0.1) * 0.8;
      b.yieldS = 1; // bolts don't bend: they hold, then let go
      if (o.compliance) b.compliance = o.compliance;
      this.bolts.push(b);
    }
  }

}

// render parts (read by the renderer):
//  seg:   { seg: [aList, bList], r, geo: 'cyl' | 'cone', mat }  a cylinder between the two node groups' centers
//  frame: { at: list, x: [l1, l2], y: [l1, l2], off: [x, y, z], size: [x, y, z], geo: 'box' | 'sphere' | 'cyl', mat }
// a cantilever arm out along +x from the pole top: n triangular stations up to `len`
function armStations(b, H, len, n, d, camber = 0) {
  const st = [];
  for (let k = 1; k <= n; k++) {
    const x = (len * k) / n, m = 0.16 - 0.06 * (k / n), y = H + camber * (k / n) ** 1.5; // built curving up: it settles about level
    st.push([b.node(x, y + d, d * 0.8, m), b.node(x, y + d, -d * 0.8, m), b.node(x, y - d, 0, m)]);
  }
  const o = { compliance: 3e-4 }; // a long thin arm on light nodes: a little give keeps it from ringing
  st.forEach((s) => b.loop(s, o));
  for (let k = 0; k + 1 < st.length; k++) b.truss(st[k], st[k + 1], o);
  return st;
}

const PROPS = {
  streetlight(b) {
    const H = 7.2, ys = [0, 1.45, 2.9, 4.35, 5.8, H].map((y) => y + 0.06);
    const rings = ys.map((y) => b.ring(y, 0.12, 3, 0.22));
    rings.forEach((r) => b.loop(r));
    for (let k = 0; k + 1 < rings.length; k++) b.truss(rings[k], rings[k + 1]);
    const top = rings[rings.length - 1], below = rings[rings.length - 2];
    const st = armStations(b, H, 2.4, 2, 0.12);
    const a2 = st[st.length - 1];
    for (const i of st[0]) b.tie(i, top);
    b.tie(st[0][2], below);
    b.pinBase(rings[0], 0, { breakS: 0.035 });
    return {
      mass: 4.2,
      parts: [
        ...rings.slice(0, -1).map((r, k) => ({ seg: [r, rings[k + 1]], r: 0.1 - k * 0.008, mat: 'pole' })),
        { seg: [top, a2], r: 0.05, mat: 'pole' },
        { frame: { at: a2, x: [top, a2], y: [rings[0], top] }, off: [0.05, -0.1, 0], size: [0.95, 0.16, 0.4], geo: 'box', mat: 'lamphead' },
        { frame: { at: a2, x: [top, a2], y: [rings[0], top] }, off: [0.05, -0.19, 0], size: [0.75, 0.03, 0.3], geo: 'box', mat: 'lamp' },
        { frame: { at: rings[0], x: [rings[0][1], rings[0][2]], y: [rings[0], rings[1]] }, off: [0, 0.08, 0], size: [0.5, 0.16, 0.5], geo: 'box', mat: 'pole' },
      ],
    };
  },

  // mast-arm signal: pole on the corner, arm over the lane, the head faces -z (oncoming traffic)
  trafficlight(b, o) {
    const H = 5.5, L = o.arm || 4.6, ys = [0, 1.4, 2.8, 4.2, H, H + 2.4].map((y) => y + 0.06);
    const stiff = { yieldS: 0.15 };
    const rings = ys.map((y) => b.ring(y, 0.2, 3, 0.3));
    rings.forEach((r) => b.loop(r, stiff));
    for (let k = 0; k + 1 < rings.length; k++) b.truss(rings[k], rings[k + 1], stiff);
    const crown = rings.pop();
    const top = rings[rings.length - 1];
    const st = armStations(b, H, L, Math.round(L / 1.3), 0.18, L * 0.11);
    for (const i of st[0]) b.tie(i, top, stiff);
    b.tie(st[0][2], rings[rings.length - 2], stiff);
    // stays from the crown out along the arm (like a real mast arm's tie rods)
    for (let k = 1; k < st.length; k += 1) b.tie(st[k][0], [crown[0]], { compliance: 1e-4 }), b.tie(st[k][1], [crown[0]], { compliance: 1e-4 });
    const mid = st[Math.floor(st.length / 2)];
    b.pinBase(rings[0], 0, { breakS: 0.035 });
    const end = st[2], fr = { at: end, x: [top, end], y: [rings[0], top] };
    return {
      mass: 4.6, signal: true,
      parts: [
        ...rings.slice(0, -1).map((r, k) => ({ seg: [r, rings[k + 1]], r: 0.13 - k * 0.008, mat: 'pole' })),
        { seg: [top, crown], r: 0.06, mat: 'pole' },
        { seg: [top, mid], r: 0.08, mat: 'pole' }, { seg: [mid, end], r: 0.06, mat: 'pole' },
        { seg: [[crown[0]], mid], r: 0.015, mat: 'pole' }, { seg: [[crown[0]], end], r: 0.015, mat: 'pole' },
        { frame: fr, off: [0, -0.72, 0], size: [0.4, 1.12, 0.34], geo: 'box', mat: 'signalbox' },
        { frame: fr, off: [0, -0.72, 0.01], size: [0.56, 1.28, 0.06], geo: 'box', mat: 'pole' },
        { frame: fr, off: [0, -0.36, -0.18], size: [0.2, 0.2, 0.06], geo: 'sphere', mat: 'bulb', bulb: 'r' },
        { frame: fr, off: [0, -0.72, -0.18], size: [0.2, 0.2, 0.06], geo: 'sphere', mat: 'bulb', bulb: 'y' },
        { frame: fr, off: [0, -1.08, -0.18], size: [0.2, 0.2, 0.06], geo: 'sphere', mat: 'bulb', bulb: 'g' },
      ],
    };
  },

  hydrant(b) {
    const rings = [0.06, 0.4, 0.72].map((y) => b.ring(y, 0.14, 3, 0.5));
    rings.forEach((r) => b.loop(r));
    b.truss(rings[0], rings[1]); b.truss(rings[1], rings[2]);
    const cap = b.node(0, 0.9, 0, 0.3); b.tie(cap, rings[2]);
    b.pinBase(rings[0], 0, { breakS: 0.08 });
    const fr = { at: rings[1], x: [rings[1][1], rings[1][2]], y: [rings[0], rings[2]] };
    return {
      mass: 2.0, hydrant: true,
      parts: [
        { seg: [rings[0], rings[2]], r: 0.17, mat: 'hydrant' },
        { seg: [rings[2], [cap]], r: 0.13, geo: 'cone', mat: 'hydrant' },
        { frame: fr, off: [0, 0.1, 0], size: [0.56, 0.12, 0.12], geo: 'cyl90', mat: 'hydrantcap' },
        { frame: fr, off: [0, 0.1, -0.12], size: [0.14, 0.14, 0.14], geo: 'box', mat: 'hydrantcap' },
        { frame: { at: rings[0], x: [rings[0][1], rings[0][2]], y: [rings[0], rings[1]] }, off: [0, 0.02, 0], size: [0.42, 0.06, 0.42], geo: 'box', mat: 'hydrantcap' },
      ],
    };
  },

  // stop sign (o.kind 'stop') or a street name sign; the plate faces -z
  sign(b, o) {
    const rings = [0.06, 1.2, 2.35].map((y) => b.ring(y, 0.07, 3, 0.06));
    rings.forEach((r) => b.loop(r));
    b.truss(rings[0], rings[1]); b.truss(rings[1], rings[2]);
    b.pinBase(rings[0], 0, { breakS: 0.04 });
    const fr = { at: rings[2], x: [rings[2][1], rings[2][2]], y: [rings[0], rings[2]] };
    const stop = o.kind === 'stop';
    return {
      mass: 0.6,
      parts: [
        { seg: [rings[0], rings[2]], r: 0.03, mat: 'pole' },
        stop ? { frame: fr, off: [0, 0.3, -0.04], size: [0.72, 0.72, 0.03], geo: 'oct', mat: 'stop' }
          : { frame: fr, off: [0, 0.22, -0.04], size: [0.95, 0.24, 0.03], geo: 'box', mat: 'streetsign' },
      ],
    };
  },

  meter(b) {
    const rings = [0.06, 0.65, 1.2].map((y) => b.ring(y, 0.07, 3, 0.06));
    rings.forEach((r) => b.loop(r));
    b.truss(rings[0], rings[1]); b.truss(rings[1], rings[2]);
    b.pinBase(rings[0], 0, { breakS: 0.05 });
    const fr = { at: rings[2], x: [rings[2][1], rings[2][2]], y: [rings[0], rings[2]] };
    return { mass: 0.45, parts: [{ seg: [rings[0], rings[2]], r: 0.03, mat: 'pole' }, { frame: fr, off: [0, 0.16, 0], size: [0.18, 0.32, 0.14], geo: 'box', mat: 'meter' }] };
  },

  trashcan(b) {
    const lo = b.ring(0.09, 0.26, 4, 0.12, { r: 0.08 }), hi = b.ring(0.95, 0.26, 4, 0.12, { r: 0.08 });
    b.loop(lo); b.loop(hi); b.truss(lo, hi);
    for (let k = 0; k < 2; k++) { b.beam(lo[k], hi[k + 2]); b.beam(lo[k + 2], hi[k]); }
    const fr = { at: hi, x: [hi[1], hi[2]], y: [lo, hi] };
    return { mass: 1.0, parts: [{ seg: [lo, hi], r: 0.29, mat: 'bin' }, { frame: fr, off: [0, 0.03, 0], size: [0.64, 0.06, 0.64], geo: 'cyl', mat: 'binlid' }] };
  },

  newsbox(b) {
    const n = b.box(0.5, 1.0, 0.45, 0.06, 0.15, { r: 0.06 });
    const fr = { at: n, x: [n[0], n[1]], y: [n.slice(0, 4), n.slice(4)] };
    return { mass: 1.2, parts: [{ frame: fr, off: [0, 0, 0], size: [0.5, 1.0, 0.45], geo: 'box', mat: 'news' }, { frame: fr, off: [0, 0.18, -0.23], size: [0.36, 0.3, 0.02], geo: 'box', mat: 'glass' }] };
  },

  bench(b) {
    const n = b.box(1.8, 0.45, 0.5, 0.06, 0.2, { r: 0.06 });
    const fr = { at: n, x: [n[0], n[1]], y: [n.slice(0, 4), n.slice(4)] };
    return {
      mass: 1.6,
      parts: [
        { frame: fr, off: [0, 0.2, 0], size: [1.8, 0.08, 0.5], geo: 'box', mat: 'wood' },
        { frame: fr, off: [0, 0.48, 0.24], size: [1.8, 0.4, 0.06], geo: 'box', mat: 'wood' },
        { frame: fr, off: [-0.8, -0.03, 0], size: [0.07, 0.44, 0.5], geo: 'box', mat: 'pole' },
        { frame: fr, off: [0.8, -0.03, 0], size: [0.07, 0.44, 0.5], geo: 'box', mat: 'pole' },
      ],
    };
  },

  cone(b) {
    const base = b.ring(0.05, 0.17, 3, 0.04, { r: 0.05, hr: 0.12 }), tip = b.node(0, 0.72, 0, 0.02, { r: 0.04, hr: 0.1 });
    b.loop(base); b.tie(tip, base);
    const fr = { at: base, x: [base[1], base[2]], y: [base, [tip]] };
    return { mass: 0.14, parts: [{ seg: [base, [tip]], r: 0.17, geo: 'cone', mat: 'cone' }, { frame: fr, off: [0, -0.02, 0], size: [0.42, 0.04, 0.42], geo: 'box', mat: 'cone' }] };
  },

  barrier(b) {
    const n = b.box(1.6, 1.0, 0.55, 0.06, 0.1, { r: 0.06 });
    const fr = { at: n, x: [n[0], n[1]], y: [n.slice(0, 4), n.slice(4)] };
    return {
      mass: 0.8,
      parts: [
        { frame: fr, off: [0, 0.4, 0], size: [1.7, 0.24, 0.05], geo: 'box', mat: 'stripe' },
        { frame: fr, off: [0, 0.05, 0], size: [1.7, 0.18, 0.05], geo: 'box', mat: 'stripe' },
        { frame: fr, off: [-0.7, 0, 0], size: [0.06, 1.0, 0.5], geo: 'box', mat: 'pole' },
        { frame: fr, off: [0.7, 0, 0], size: [0.06, 1.0, 0.5], geo: 'box', mat: 'pole' },
      ],
    };
  },

  tree(b, o) {
    const s = o.scale || 1, ys = [0.06, 1.2, 2.4, 3.5].map((y) => y * s);
    const rings = ys.map((y) => b.ring(y, 0.16, 3, 0.4));
    rings.forEach((r) => b.loop(r));
    for (let k = 0; k + 1 < rings.length; k++) b.truss(rings[k], rings[k + 1], { yieldS: 0.02, plastic: 0.6, breakS: 0.35 });
    b.pinBase(rings[0], 0, { breakS: 0.14 });
    const top = rings[rings.length - 1], fr = { at: top, x: [top[1], top[2]], y: [rings[0], top] };
    return {
      mass: 4.8,
      parts: [
        ...rings.slice(0, -1).map((r, k) => ({ seg: [r, rings[k + 1]], r: 0.19 - k * 0.025, mat: 'bark' })),
        { frame: fr, off: [0, 1.0 * s, 0], size: [3.4 * s, 2.7 * s, 3.4 * s], geo: 'sphere', mat: 'leaf' },
        { frame: fr, off: [0.6 * s, 2.0 * s, 0.3 * s], size: [2.2 * s, 1.9 * s, 2.2 * s], geo: 'sphere', mat: 'leaf2' },
      ],
    };
  },

  pump(b) {
    const n = b.box(0.9, 1.7, 0.5, 0.06, 0.4, { r: 0.06 });
    b.pinBase(n.slice(0, 4), 0, { breakS: 0.02, compliance: 3e-4 });
    const fr = { at: n, x: [n[0], n[1]], y: [n.slice(0, 4), n.slice(4)] };
    return {
      mass: 3.2,
      parts: [
        { frame: fr, off: [0, 0, 0], size: [0.9, 1.7, 0.5], geo: 'box', mat: 'pump' },
        { frame: fr, off: [0, 0.48, -0.26], size: [0.5, 0.36, 0.02], geo: 'box', mat: 'screen' },
        { frame: fr, off: [0, 0.82, 0], size: [0.96, 0.14, 0.56], geo: 'box', mat: 'pumptop' },
      ],
    };
  },

  dumpster(b) {
    const n = b.box(2.0, 1.25, 1.2, 0.08, 0.75, { r: 0.08, hr: 0.2 });
    const fr = { at: n, x: [n[0], n[1]], y: [n.slice(0, 4), n.slice(4)] };
    return { mass: 6, parts: [{ frame: fr, off: [0, 0, 0], size: [2.0, 1.25, 1.2], geo: 'box', mat: 'dumpster' }, { frame: fr, off: [0, 0.65, 0.05], size: [2.04, 0.06, 1.24], geo: 'box', mat: 'dumplid' }] };
  },
};

export const PROP_TYPES = Object.keys(PROPS);

// ---------------- the set of props in a world ----------------
export class Props {
  constructor(world) {
    this.world = world;
    this.list = [];
    this.grid = new Map();
    this.smashed = 0;
    this.byType = {};
    this.events = [];   // { type: 'smash' | 'spray', prop } for the game
  }

  add(type, x, y, z, ax = [1, 0], opts = {}) {
    const b = new Builder(x, y, z, ax);
    const def = PROPS[type](b, opts);
    const body = new Body();
    for (const n of b.nodes) body.addNode(n);
    for (const bm of b.beams) body.addBeam(bm);
    body.prop = true;
    body.fixed = b.bolts.length > 0;
    // breakaway base: when a bolt goes, the base plate comes loose with the prop (the beams stay, keeping
    // whatever bend they have, and the pinned nodes are free from now on)
    const free = () => {
      if (p.freed) return;
      p.freed = true;
      for (const o of b.bolts) {
        if (o.broken) { o.broken = false; o.a.links++; o.b.links++; body.brokenCount--; }
        const len = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y, o.b.z - o.a.z);
        o.rest = o.rest0 = len; o.bolt = false; o.onBreak = null; o.breakS = 0.5; o.breakC = 0; o.yieldS = 0.05;
      }
      body.fixed = false;
      for (const n of b.base || []) { n.pin = false; n.im = 1 / n.mass; n.px = n.x; n.py = n.y; n.pz = n.z; n.hr = n.hr0; }
    };
    for (const bolt of b.bolts) bolt.onBreak = free;
    const top = Math.max(...b.nodes.map((n) => n.y)) - y;
    const p = { type, top, body, bolts: b.bolts, parts: def.parts, nodes: b.nodes, signal: def.signal ? opts.signal : null, hydrant: !!def.hydrant,
      home: [x, y, z], awake: false, still: 0, smashed: false, cells: [], dirty: 2, spray: 0, sprayAt: null, id: this.list.length };
    this.list.push(p);
    this.place(p);
    return p;
  }

  // (re)file a sleeping prop in the grid cells its bounds touch
  place(p) {
    for (const k of p.cells) { const l = this.grid.get(k); if (l) { const i = l.indexOf(p); if (i >= 0) l.splice(i, 1); } }
    p.cells.length = 0;
    p.body.updateAABB();
    const B = p.body;
    for (let i = Math.floor(B.minX / CELL); i <= Math.floor(B.maxX / CELL); i++) for (let j = Math.floor(B.minZ / CELL); j <= Math.floor(B.maxZ / CELL); j++) {
      const k = i * 100003 + j;
      let l = this.grid.get(k); if (!l) this.grid.set(k, (l = []));
      l.push(p); p.cells.push(k);
    }
  }

  wake(p) {
    if (p.awake) return;
    p.awake = true; p.still = 0;
    this.world.addBody(p.body);
  }

  sleep(p) {
    p.awake = false;
    const w = this.world; w.bodies.splice(w.bodies.indexOf(p.body), 1);
    for (const n of p.body.nodes) { n.px = n.x; n.py = n.y; n.pz = n.z; }
    this.place(p);
    p.dirty = 1;
  }

  // once a frame: wake props near anything moving, put still ones back to sleep, count the smashed
  update(dt) {
    const w = this.world, h = w.h;
    const movers = w.bodies;
    for (const B of movers) {
      if (!this.moving(B)) continue;
      // (something blown apart or far off the map can have huge bounds: nothing to wake there)
      if (!(B.maxX - B.minX < 40 && B.maxZ - B.minZ < 40)) continue;
      const x0 = B.minX - WAKE_PAD, x1 = B.maxX + WAKE_PAD, z0 = B.minZ - WAKE_PAD, z1 = B.maxZ + WAKE_PAD, y1 = B.maxY + WAKE_PAD, y0 = B.minY - WAKE_PAD;
      for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const l = this.grid.get(i * 100003 + j);
        if (!l) continue;
        for (let k = l.length - 1; k >= 0; k--) {
          const p = l[k], P = p.body;
          if (p.awake || P.maxX < x0 || P.minX > x1 || P.maxZ < z0 || P.minZ > z1 || P.maxY < y0 || P.minY > y1) continue;
          this.wake(p);
        }
      }
    }
    for (const p of this.list) {
      if (!p.awake) continue;
      // still bolted down: a stiff structure, so no lasting sway (once it's knocked loose it flies free)
      if (!p.freed && p.bolts.length) for (const n of p.nodes) { n.px = n.x - (n.x - n.px) * 0.75; n.py = n.y - (n.y - n.py) * 0.75; n.pz = n.z - (n.z - n.pz) * 0.75; }
      // an awake, moving prop can knock others over too
      let vmax = 0;
      for (const n of p.body.nodes) { const v = (n.x - n.px) ** 2 + (n.y - n.py) ** 2 + (n.z - n.pz) ** 2; if (v > vmax) vmax = v; }
      vmax = Math.sqrt(vmax) / h;
      p.body.awakeMover = vmax > 1.5;
      if (!p.smashed) this.checkSmashed(p);
      const near = this.nearMover(p);
      p.still = vmax < STILL && !near ? p.still + dt : 0;
      if (p.still > SLEEP_AFTER) this.sleep(p);
    }
    for (const p of this.list) if (p.spray > 0) p.spray -= dt;
  }

  // something that can knock a prop: a car on the move, or loose debris flying about
  moving(B) { return B.car ? B.car.speedAbs > 0.4 || !!B.car.remote : B.prop ? !!B.awakeMover : true; }

  nearMover(p) {
    const P = p.body;
    for (const B of this.world.bodies) {
      if (B === P || !this.moving(B)) continue;
      if (B.maxX + WAKE_PAD < P.minX || B.minX - WAKE_PAD > P.maxX || B.maxZ + WAKE_PAD < P.minZ || B.minZ - WAKE_PAD > P.maxZ) continue;
      return true;
    }
    return false;
  }

  checkSmashed(p) {
    let hit = !!p.freed;
    // knocked flat (or snapped part way up)
    if (!hit && p.top > 0.5) { let t = -Infinity; for (const n of p.nodes) if (n.y > t) t = n.y; hit = t - p.home[1] < p.top * 0.6; }
    if (!hit && !p.bolts.length) {
      // loose props count once they've been shoved a good way
      let x = 0, z = 0; for (const n of p.nodes) { x += n.x; z += n.z; }
      x /= p.nodes.length; z /= p.nodes.length;
      hit = (x - p.home[0]) ** 2 + (z - p.home[2]) ** 2 > 1.5 * 1.5;
    }
    if (!hit) return;
    p.smashed = true;
    this.smashed++;
    this.byType[p.type] = (this.byType[p.type] || 0) + 1;
    if (p.hydrant) { p.spray = 14; p.sprayAt = [p.home[0], p.home[1] + 0.1, p.home[2]]; }
    this.events.push({ type: 'smash', prop: p });
  }
}
