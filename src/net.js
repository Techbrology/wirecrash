// Online play without a game server.
// Browsers find each other through public Nostr relays (Trystero) and then talk directly over WebRTC.
// Every player simulates their own car and sends its nodes ~20 times a second; everyone else's
// cars appear as "remote" cars: real soft bodies (you can hit them) pulled toward those snapshots.
// The host (whoever made the room) also owns the AI and parked cars and picks the scenario.
import { Car } from './car.js';
import { MODELS } from './models.js';

const APP_ID = 'techbrology.github.io/wirecrash';
// bump when cars or scenarios change in a way that breaks play between old and new copies of the game
export const NET_VERSION = 6;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newRoomCode = () => Array.from({ length: 6 }, () => CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0]).join('');
export const cleanCode = (s) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

export const PLAYER_COLORS = ['#1f6fff', '#ff3b5c', '#19c37d', '#ffb020', '#a35cff', '#00c2d1', '#ff7a1a', '#e64bd2'];

const SEND_HZ_PLAYER = 20, SEND_HZ_OTHER = 12;
const Q = 0.002; // position resolution (m)

// ---------------- transports ----------------
// Each returns { selfId, action(name) -> { send(data, target?), on(fn(data, peerId)) }, onJoin(fn), onLeave(fn), leave() }

// Relay (TURN) servers: when a direct connection between two players is blocked by one of their
// networks, the game traffic goes through one of these instead. Players who can connect directly still do.
// Open Relay is a free public service; own credentials (e.g. a free metered.ca account) can be added here.
export const TURN_SERVERS = [
  { urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp', 'turns:openrelay.metered.ca:443?transport=tcp'], username: 'openrelayproject', credential: 'openrelayproject' },
];

async function trysteroTransport(code, onError) {
  const { joinRoom } = await import('../vendor/trystero/trystero.min.js');
  const room = joinRoom({
    appId: APP_ID, password: 'wirecrash-' + code, identity: 'none', maxUsers: 8,
    relayConfig: { redundancy: 10 },   // ask more matchmaking relays, in case some are down
    turnConfig: TURN_SERVERS,
  }, code);
  room.onError?.((e) => onError?.(e));
  const self = await room.getSelf();
  return {
    selfId: self.peerId,
    action(name) {
      const a = room.makeAction(name);
      return {
        send: (data, target) => a.send(data, target ? { target } : undefined).catch(() => {}),
        on: (fn) => a.onMessage((data, ctx) => fn(data, ctx.peerId)),
      };
    },
    onJoin: (fn) => room.onPeerJoin(({ peerId }) => fn(peerId)),
    onLeave: (fn) => room.onPeerLeave(({ peerId }) => fn(peerId)),
    leave: () => room.leave(),
  };
}

// The relay server (server/relay.mjs, run on a PC): every player connects to it and it passes messages
// around the room, so it works on any network. Set RELAY_URL to its wss:// address; ?relay=wss://... in
// the page address overrides it (and ?relay=off turns it off). If it can't be reached, the game falls back
// to direct connections.
export const RELAY_URL = 'wss://copyright-car-barbara-respond.trycloudflare.com';
// read once at load: joining a room rewrites the page address
const RELAY_PARAM = new URLSearchParams(globalThis.location?.search || '').get('relay');
export function relayUrl() {
  if (RELAY_PARAM === 'off') return '';
  return RELAY_PARAM || RELAY_URL;
}

function relayTransport(url, code, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const handlers = new Map(), joinFns = [], leaveFns = [], pending = [];
    let selfId = null, done = false;
    const fail = (e) => { if (done) return; done = true; try { ws.close(); } catch {} reject(e); };
    const timer = setTimeout(() => fail(new Error('relay timeout')), timeout);
    const emit = (name, data, from) => { for (const f of handlers.get(name) || []) f(data, from); };
    const enc = new TextEncoder(), dec = new TextDecoder();
    ws.onerror = () => fail(new Error('relay unreachable'));
    ws.onclose = () => { if (!done) fail(new Error('relay closed')); else for (const f of leaveFns) for (const id of [...peers]) { peers.delete(id); f(id); } };
    const peers = new Set();
    ws.onopen = () => ws.send(JSON.stringify({ type: 'join', room: code, v: NET_VERSION }));
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') {
        const b = new Uint8Array(ev.data), n = b[0];
        let h; try { h = JSON.parse(dec.decode(b.subarray(1, 1 + n))); } catch { return; }
        emit(h.name, ev.data.slice(1 + n), h.from);
        return;
      }
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'welcome') {
        selfId = m.id; done = true; clearTimeout(timer);
        resolve(api);
        // players already in the room: announce them once the game has hooked onJoin
        setTimeout(() => { for (const id of m.peers) { peers.add(id); for (const f of joinFns) f(id); } }, 0);
      } else if (m.type === 'full') fail(new Error('room full'));
      else if (m.type === 'join') { peers.add(m.id); for (const f of joinFns) f(m.id); }
      else if (m.type === 'leave') { peers.delete(m.id); for (const f of leaveFns) f(m.id); }
      else if (m.type === 'act') emit(m.name, m.data, m.from);
    };
    const api = {
      get selfId() { return selfId; },
      relay: true,
      action(name) {
        return {
          send: (data, target) => {
            if (ws.readyState !== 1) return;
            if (data instanceof ArrayBuffer) {
              const h = enc.encode(JSON.stringify({ name, to: target || null }));
              const out = new Uint8Array(1 + h.length + data.byteLength);
              out[0] = h.length; out.set(h, 1); out.set(new Uint8Array(data), 1 + h.length);
              ws.send(out);
            } else ws.send(JSON.stringify({ type: 'act', name, to: target || null, data }));
          },
          on: (fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); },
        };
      },
      onJoin: (fn) => joinFns.push(fn),
      onLeave: (fn) => leaveFns.push(fn),
      leave: () => { done = true; try { ws.close(); } catch {} },
    };
  });
}

// same-browser test transport (?net=local): tabs talk over a BroadcastChannel
function localTransport(code) {
  const selfId = 'L' + Math.random().toString(36).slice(2, 10);
  const ch = new BroadcastChannel('wirecrash-' + code);
  const handlers = new Map(), joinFns = [], leaveFns = [], seen = new Map();
  const post = (m) => ch.postMessage({ ...m, from: selfId });
  ch.onmessage = (ev) => {
    const m = ev.data;
    if (!m || m.from === selfId || (m.to && m.to !== selfId)) return;
    if (!seen.has(m.from)) { seen.set(m.from, performance.now()); for (const f of joinFns) f(m.from); }
    seen.set(m.from, performance.now());
    if (m.type === 'bye') { seen.delete(m.from); for (const f of leaveFns) f(m.from); return; }
    if (m.type === 'act') for (const f of handlers.get(m.name) || []) f(m.data, m.from);
  };
  const beat = setInterval(() => {
    post({ type: 'hi' });
    const now = performance.now();
    for (const [id, t] of seen) if (now - t > 4000) { seen.delete(id); for (const f of leaveFns) f(id); }
  }, 500);
  post({ type: 'hi' });
  return {
    selfId,
    action(name) {
      return {
        send: (data, target) => post({ type: 'act', name, data, to: target || null }),
        on: (fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); },
      };
    },
    onJoin: (fn) => joinFns.push(fn),
    onLeave: (fn) => leaveFns.push(fn),
    leave: () => { post({ type: 'bye' }); clearInterval(beat); ch.close(); },
  };
}

// ---------------- car snapshots ----------------
// [u8 ver][u8 idx][u16 gen][u32 uid][f64 time][f32 x y z][f32 steer][u16 nodes][u16 beams][f32 integrity][f32 hover fold] int16 xyz... bitset(broken)
const HEADER = 44;
function encodeCar(car, idx, gen, t) {
  const nodes = car.allNodes, beams = car.allBeams, nn = nodes.length, nb = beams.length;
  const buf = new ArrayBuffer(HEADER + nn * 6 + Math.ceil(nb / 8));
  const dv = new DataView(buf);
  const ax = car.pos.x, ay = car.pos.y, az = car.pos.z;
  dv.setUint8(0, 1); dv.setUint8(1, idx); dv.setUint16(2, gen, true); dv.setUint32(4, car.uid >>> 0, true);
  dv.setFloat64(8, t, true);
  dv.setFloat32(16, ax, true); dv.setFloat32(20, ay, true); dv.setFloat32(24, az, true);
  dv.setFloat32(28, car.steerAngle, true);
  dv.setUint16(32, nn, true); dv.setUint16(34, nb, true);
  dv.setFloat32(36, car.integrity(), true);
  dv.setFloat32(40, car.fold || 0, true);
  const q = new Int16Array(buf, HEADER, nn * 3);
  const cl = (v) => (v > 32767 ? 32767 : v < -32767 ? -32767 : v);
  for (let i = 0; i < nn; i++) {
    const n = nodes[i];
    q[i * 3] = cl(Math.round((n.x - ax) / Q)); q[i * 3 + 1] = cl(Math.round((n.y - ay) / Q)); q[i * 3 + 2] = cl(Math.round((n.z - az) / Q));
  }
  const bits = new Uint8Array(buf, HEADER + nn * 6);
  for (let i = 0; i < nb; i++) if (beams[i].broken) bits[i >> 3] |= 1 << (i & 7);
  return buf;
}

function decodeCar(buf) {
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== 1) return null;
  const nn = dv.getUint16(32, true), nb = dv.getUint16(34, true);
  const ax = dv.getFloat32(16, true), ay = dv.getFloat32(20, true), az = dv.getFloat32(24, true);
  const q = new Int16Array(buf.slice(HEADER, HEADER + nn * 6));
  const pos = new Float32Array(nn * 3);
  for (let i = 0; i < nn; i++) { pos[i * 3] = ax + q[i * 3] * Q; pos[i * 3 + 1] = ay + q[i * 3 + 1] * Q; pos[i * 3 + 2] = az + q[i * 3 + 2] * Q; }
  return {
    idx: dv.getUint8(1), gen: dv.getUint16(2, true), uid: dv.getUint32(4, true), t: dv.getFloat64(8, true),
    steer: dv.getFloat32(28, true), integ: dv.getFloat32(36, true), fold: dv.getFloat32(40, true), nn, nb, pos, bits: new Uint8Array(buf.slice(HEADER + nn * 6)),
  };
}

// ---------------- a car someone else drives ----------------
class Remote {
  constructor(car, peerId, meta) {
    this.car = car; this.peerId = peerId; this.meta = meta;
    this.snaps = [];      // received snapshots, oldest first
    this.steer = 0; this.integ = 1; this.fold = 0;
    this.interval = 1 / SEND_HZ_PLAYER;
    this.P0 = new Float32Array(car.allNodes.length * 3);
    this.V = new Float32Array(car.allNodes.length * 3);
    this.ready = false;
    this.lastHeard = performance.now();
    // its shape comes from its owner: it dents locally during a crash (so it absorbs the hit like a
    // real car) but never breaks on its own; breaks arrive from the owner
    for (const b of car.allBeams) { b.breakS = Infinity; b.breakC = 0; b.breakP = 0; }
    car.remote = this;
  }

  push(s) {
    const last = this.snaps[this.snaps.length - 1];
    if (last) {
      if (s.t <= last.t) return;
      this.interval += (Math.min(0.5, s.t - last.t) - this.interval) * 0.1;
      // a teleport (respawn, back on the wheels): never slide through the gap, jump
      const d = Math.hypot(s.pos[0] - last.pos[0], s.pos[1] - last.pos[1], s.pos[2] - last.pos[2]);
      if (d > 4 + 90 * (s.t - last.t)) this.snaps.length = 0; // older snapshots would blend across the gap
    }
    this.snaps.push(s);
    if (this.snaps.length > 16) this.snaps.shift();
    this.lastHeard = performance.now();
    this.integ = s.integ;
    this.fold = s.fold;
    this.applyBroken(s.bits);
  }

  // mirror the owner's broken beams (and so bolts and torn-off panels)
  applyBroken(bits) {
    const car = this.car, beams = car.allBeams, world = car.world;
    for (let i = 0; i < beams.length; i++) {
      if (!(bits[i >> 3] & (1 << (i & 7)))) continue;
      const b = beams[i];
      if (b.broken) continue;
      if (b.bolt && b.part) { car.snapBolt(b); continue; }
      b.broken = true;
      if (!b.pushOnly) { b.a.links--; b.b.links--; car.body.brokenCount++; }
      if (world.events.length < 256 && !b.pushOnly) world.events.push({ type: 'snap', x: (b.a.x + b.b.x) / 2, y: (b.a.y + b.b.y) / 2, z: (b.a.z + b.b.z) / 2, speed: 10, body: car.body });
    }
  }

  // interpolated node positions at sender time t (extrapolated a little past the newest snapshot)
  sample(t, out) {
    const S = this.snaps, n = S.length;
    if (!n) return false;
    let a = S[0], b = S[0];
    if (t <= S[0].t) { a = b = S[0]; }
    else if (t >= S[n - 1].t) {
      a = n > 1 ? S[n - 2] : S[n - 1]; b = S[n - 1];
      t = Math.min(t, b.t + 0.25);
    } else {
      for (let i = 1; i < n; i++) if (S[i].t >= t) { a = S[i - 1]; b = S[i]; break; }
    }
    const span = b.t - a.t;
    const k = span > 1e-6 ? (t - a.t) / span : 1;
    const A = a.pos, B = b.pos;
    for (let i = 0; i < out.length; i++) out[i] = A[i] + (B[i] - A[i]) * k;
    this.steer = a.steer + (b.steer - a.steer) * Math.min(1, k);
    return true;
  }

  // before a physics step of dt: where every node should be now, and how fast it is moving
  prepare(t, dt) {
    const P1 = this._p1 || (this._p1 = new Float32Array(this.P0.length));
    if (!this.sample(t, this.P0) || !this.sample(t + dt, P1)) { this.ready = false; return; }
    const P0 = this.P0, V = this.V, inv = 1 / dt;
    for (let i = 0; i < P0.length; i++) V[i] = (P1[i] - P0[i]) * inv;
    this.k = 0; this.ready = true;
    const car = this.car, nodes = car.allNodes;
    // far off (respawned, or just created): jump there
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < nodes.length; i++) { cx += P0[i * 3]; cy += P0[i * 3 + 1]; cz += P0[i * 3 + 2]; }
    cx /= nodes.length; cy /= nodes.length; cz /= nodes.length;
    let mx = 0, my = 0, mz = 0;
    for (const n of nodes) { mx += n.x; my += n.y; mz += n.z; }
    mx /= nodes.length; my /= nodes.length; mz /= nodes.length;
    if (this.snapNext || (cx - mx) ** 2 + (cy - my) ** 2 + (cz - mz) ** 2 > 16) {
      const h = car.world.h;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        n.x = P0[i * 3]; n.y = P0[i * 3 + 1]; n.z = P0[i * 3 + 2];
        n.px = n.x - V[i * 3] * h; n.py = n.y - V[i * 3 + 1] * h; n.pz = n.z - V[i * 3 + 2] * h;
      }
      this.snapNext = false;
    }
    // the beams take the owner's current (dented) shape, except while it is in a crash here
    if (car.world.time - car.body.touchT < 0.8) return;
    for (const b of car.allBeams) {
      if (b.broken || b.pushOnly) continue;
      const ia = b.a.ri * 3, ib = b.b.ri * 3;
      b.rest = Math.hypot(P1[ib] - P1[ia], P1[ib + 1] - P1[ia + 1], P1[ib + 2] - P1[ia + 2]);
    }
  }

  // every substep: steer each node's velocity toward the owner's (plus a correction for position
  // error, ~125 ms), with at most ~3 g of push. In a crash the contact forces dwarf that, so the car
  // reacts like a free car; afterwards it drifts back to the owner's version without ever shoving hard.
  pull(h) {
    if (!this.ready) return;
    const P0 = this.P0, V = this.V, nodes = this.car.allNodes, tt = this.k * h;
    this.k++;
    const KP = 8, cap = 30 * h * h, cap2 = cap * cap;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i], j = i * 3;
      const vx = V[j], vy = V[j + 1], vz = V[j + 2];
      const dx = (vx + (P0[j] + vx * tt - n.x) * KP) * h, dy = (vy + (P0[j + 1] + vy * tt - n.y) * KP) * h, dz = (vz + (P0[j + 2] + vz * tt - n.z) * KP) * h;
      const ux = n.x - n.px, uy = n.y - n.py, uz = n.z - n.pz;
      let ax = dx - ux, ay = dy - uy, az = dz - uz;
      const a2 = ax * ax + ay * ay + az * az;
      if (a2 > cap2) { const k = cap / Math.sqrt(a2); ax *= k; ay *= k; az *= k; }
      n.px -= ax; n.py -= ay; n.pz -= az;
    }
  }
}

// ---------------- the session ----------------
export class Net {
  // hooks: { onRoster(), addCar(car), removeCar(car), status(text), world() }
  constructor(hooks) {
    this.hooks = hooks;
    this.peers = new Map();   // peerId -> { name, rank, joined, off (clock offset), slot }
    this.remotes = new Map(); // `${peerId}:${idx}` -> Remote
    this.metas = new Map();   // `${peerId}:${idx}` -> meta
    this.owned = [];          // [{ car, idx, meta, last }] cars this machine sends
    this.gen = 0; this.scen = 0; this.gridBase = null; this.raceT = null; this.raceAt = 0;
    this.slot = 0; this.slots = {};
    this.code = null; this.t = null;
    this.sendClock = 0;
  }

  get isHost() { return this.hostId === this.selfId; }
  get connected() { return !!this.t; }

  async join(code, { create = false, name = 'player', local = false } = {}) {
    this.code = code; this.name = name;
    this.rank = create ? 0 : 1;
    this.joined = Date.now();
    if (!local && !(globalThis.isSecureContext && globalThis.crypto?.subtle)) {
      throw new Error('online play needs the secure https:// address of this page. Open it with https:// and try again.');
    }
    this.hooks.status(local ? 'Connecting (local test)…' : 'Looking for players…');
    if (local) this.t = localTransport(code);
    else {
      const url = relayUrl();
      if (url) {
        try { this.t = await relayTransport(url, code); this.hooks.status('Connected through the relay server. Waiting for players…'); }
        catch (e) { console.warn('relay server not reachable, using direct connections:', e.message); }
      }
      if (!this.t) this.t = await trysteroTransport(code, (e) => this.onNetError(e));
    }
    this.selfId = this.t.selfId;
    this.peers.set(this.selfId, { name, rank: this.rank, joined: this.joined, self: true });
    const a = (n) => this.t.action(n);
    this.aHello = a('hello'); this.aRoster = a('roster'); this.aMeta = a('meta'); this.aSnap = a('snap');
    this.aHello.on((m, id) => this.onHello(m, id));
    this.aRoster.on((m, id) => this.onRoster(m, id));
    this.aMeta.on((m, id) => this.onMeta(m, id));
    this.aSnap.on((buf, id) => this.onSnap(buf, id));
    this.t.onJoin((id) => { this.aHello.send(this.helloMsg(), id); for (const o of this.owned) this.aMeta.send(o.meta, id); });
    this.t.onLeave((id) => this.onLeave(id));
    this.aHello.send(this.helloMsg());
    // the creator hosts at once; a joiner waits to hear from the room before deciding
    this.settled = create;
    this.electHost();
    if (!create) setTimeout(() => { if (!this.settled) { this.settled = true; this.electHost(); this.hooks.status(this.peers.size > 1 ? null : 'Nobody found yet. Still looking (it can take ~20 s over the internet)…'); } }, 5000);
    if (create) this.hooks.status(null);
  }

  leave() {
    if (!this.t) return;
    try { this.t.leave(); } catch { /* already gone */ }
    for (const r of this.remotes.values()) this.dropRemote(r);
    this.t = null; this.peers.clear(); this.metas.clear(); this.owned = [];
  }

  // why a connection didn't happen, in words
  onNetError(e) {
    const code = e?.code || '';
    console.warn('[wirecrash net]', code, e?.message || e);
    if (this.peers.size > 1) return; // already playing with someone
    if (code === 'peer-connect-failed') this.hooks.status('Found another player but could not connect: one of your networks blocks direct connections, and the relay server didn\'t get through either. Try another network (e.g. phone hotspot) on one side.');
    else if (code === 'relay-failed') this.hooks.status('Could not reach the matchmaking relays. Check the internet connection, or an ad / tracker blocker may be blocking them.');
    else if (code === 'room-full') this.hooks.status('That room is full (8 players).');
    else if (code === 'handshake-failed' || code === 'decrypt-failed') this.hooks.status('Found a player but the handshake failed: make sure you both reloaded the page and use the same room code.');
  }

  helloMsg() { return { name: this.name, rank: this.rank, joined: this.joined, v: NET_VERSION }; }

  onHello(m, id) {
    const known = this.peers.has(id);
    this.peers.set(id, { ...(this.peers.get(id) || {}), name: String(m.name || 'player').slice(0, 16), rank: m.rank | 0, joined: +m.joined || 0 });
    if (!known) {
      this.aHello.send(this.helloMsg(), id); for (const o of this.owned) this.aMeta.send(o.meta, id);
      if ((m.v | 0) !== NET_VERSION) this.hooks.status(`${this.peers.get(id).name} has a ${(m.v | 0) < NET_VERSION ? 'older' : 'newer'} copy of the game: both of you reload the page.`);
      else this.hooks.status(null);
    }
    this.electHost();
    for (const r of this.remotes.values()) if (r.peerId === id && !r.car.isAI && r.car.name !== this.peers.get(id).name) r.car.name = this.peers.get(id).name;
  }

  onLeave(id) {
    this.peers.delete(id);
    for (const [k, r] of this.remotes) if (r.peerId === id) { this.dropRemote(r); this.remotes.delete(k); }
    for (const k of [...this.metas.keys()]) if (k.startsWith(id + ':')) this.metas.delete(k);
    const wasHost = this.hostId === id;
    this.electHost();
    if (this.isHost) {
      delete this.slots[id];
      if (wasHost) this.hooks.restart(); // took over: restart the scenario with our AI
      else this.sendRoster();
    }
    this.hooks.onPlayers();
  }

  // host = the room's creator, else the earliest joiner (everyone compares the same numbers)
  electHost() {
    const prev = this.hostId;
    if (!this.settled) { this.hostId = null; return; }
    let best = null, bk = null;
    for (const [id, p] of this.peers) {
      const k = [p.rank ?? 1, p.joined ?? 0, id];
      if (!bk || k[0] < bk[0] || (k[0] === bk[0] && (k[1] < bk[1] || (k[1] === bk[1] && k[2] < bk[2])))) { best = id; bk = k; }
    }
    this.hostId = best;
    if (this.isHost) {
      // assign start slots in join order
      this.slots[this.selfId] = 0;
      const used = new Set(Object.values(this.slots));
      for (const id of this.peers.keys()) if (this.slots[id] == null) { let s = 1; while (used.has(s)) s++; this.slots[id] = s; used.add(s); }
      // (a host that just took over restarts the scenario from onLeave, which sends the roster)
      if (!(prev && prev !== this.hostId)) this.sendRoster();
    }
    this.hooks.onPlayers();
  }

  sendRoster(target) {
    if (!this.isHost || !this.t) return;
    this.aRoster.send({ gen: this.gen, scen: this.scen, slots: this.slots, gridBase: this.gridBase, raceT: this.raceT?.() ?? null, host: this.selfId }, target);
  }

  onRoster(m, id) {
    // only the host's roster counts (a joiner still settling takes the first one it hears)
    if (this.settled && id !== this.hostId) return;
    this.settled = true;
    this.hostId = id;
    this.slots = m.slots || {};
    const slot = this.slots[this.selfId];
    const fresh = m.gen !== this.gen || m.scen !== this.scen || slot !== this.slot;
    this.gen = m.gen; this.scen = m.scen; this.gridBase = m.gridBase;
    if (m.raceT != null) { this.raceT0 = m.raceT; this.raceAt = performance.now(); } else this.raceT0 = null;
    this.hooks.status(null);
    if (slot == null) return; // host hasn't placed us yet
    this.slot = slot;
    if (fresh) this.hooks.onRoster();
    this.hooks.onPlayers();
  }

  // the race clock the host sent, run forward to now
  hostRaceTime() { return this.raceT0 == null ? null : this.raceT0 + (performance.now() - this.raceAt) / 1000; }

  // ---- cars ----
  buildOpts() {
    return {
      role: this.isHost ? 'host' : 'client', slot: this.slot, gridBase: this.gridBase,
      nPlayers: Math.max(1, this.peers.size), humans: () => this.humans(),
    };
  }

  humans() { return this.hooks.humans(); }

  // the cars this machine is responsible for (after each scenario load)
  setOwned(list) {
    for (const r of this.remotes.values()) this.dropRemote(r);
    this.remotes.clear();
    this.owned = list.map((car, idx) => ({
      car, idx, last: null, clock: 0,
      meta: { idx, gen: this.gen, uid: car.uid >>> 0, model: car.model?.key, detail: car.detail, color: car.color, name: car.name, ai: car.isAI, parked: car.parked },
    }));
    for (const o of this.owned) this.aMeta.send(o.meta);
  }

  onMeta(m, id) {
    if (!this.peers.has(id)) return;
    this.metas.set(`${id}:${m.idx}`, m);
  }

  onSnap(buf, id) {
    const p = this.peers.get(id);
    if (!p) return;
    if (ArrayBuffer.isView(buf)) buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    if (!(buf instanceof ArrayBuffer)) return;
    const s = decodeCar(buf);
    if (!s || s.gen !== this.gen) return;
    // clock offset to this peer: the smallest (arrival - send) seen, allowed to creep up slowly
    const now = performance.now() / 1000, sample = now - s.t;
    p.off = p.off == null ? sample : Math.min(sample, p.off + 0.0005);
    const key = `${id}:${s.idx}`;
    let r = this.remotes.get(key);
    if (r && (r.meta.uid >>> 0) !== s.uid) { this.dropRemote(r); this.remotes.delete(key); r = null; }
    if (!r) {
      const meta = this.metas.get(key);
      if (!meta || (meta.uid >>> 0) !== s.uid || !MODELS[meta.model]) return;
      r = this.makeRemote(id, key, meta, s);
      if (!r) return;
    }
    if (s.nn !== r.car.allNodes.length || s.nb !== r.car.allBeams.length) return;
    r.push(s);
  }

  makeRemote(peerId, key, meta, s) {
    const world = this.hooks.world();
    const human = !meta.ai && !meta.parked;
    const name = human ? (this.peers.get(peerId)?.name || 'player') : meta.name;
    const car = new Car(world, { model: MODELS[meta.model], detail: meta.detail, color: meta.color, name, parked: false });
    if (car.allNodes.length !== s.nn || car.allBeams.length !== s.nb) { car.destroy(); return null; }
    car.allNodes.forEach((n, i) => { n.ri = i; });
    car.isAI = !!meta.ai; car.isParked = !!meta.parked; car.human = human; car.peerId = peerId;
    const r = new Remote(car, peerId, meta);
    r.snapNext = true;
    // start where the owner says
    for (let i = 0; i < s.nn; i++) { const n = car.allNodes[i]; n.x = n.px = s.pos[i * 3]; n.y = n.py = s.pos[i * 3 + 1]; n.z = n.pz = s.pos[i * 3 + 2]; }
    car.updateFrame();
    this.remotes.set(key, r);
    this.hooks.addCar(car);
    return r;
  }

  dropRemote(r) { r.car.destroy(); this.hooks.removeCar(r.car); }

  // before world.step(dt)
  preStep(dt) {
    const now = performance.now() / 1000;
    for (const r of this.remotes.values()) {
      const p = this.peers.get(r.peerId);
      if (!p || p.off == null) { r.ready = false; continue; }
      const delay = Math.max(0.09, r.interval * 2.2);
      r.prepare(now - p.off - delay, dt);
    }
  }

  // after a frame: send our cars (players 20 Hz, AI and parked cars 12 Hz, idle cars rarely)
  postFrame(realDt) {
    if (!this.t || !this.owned.length) return;
    const t = performance.now() / 1000;
    for (const o of this.owned) {
      const hz = o.idx === 0 && !o.car.isAI && !o.car.parked ? SEND_HZ_PLAYER : SEND_HZ_OTHER;
      o.clock += realDt;
      if (o.clock < 1 / hz) continue;
      o.clock = 0;
      const car = o.car;
      // a parked car that hasn't moved: just a keep-alive every 2 s
      let moved = true;
      if (o.last && car.parked) {
        moved = Math.abs(car.pos.x - o.last.x) + Math.abs(car.pos.y - o.last.y) + Math.abs(car.pos.z - o.last.z) > 0.005 || car.body.brokenCount !== o.last.b;
        if (!moved && t - o.last.t < 2) continue;
      }
      o.last = { x: car.pos.x, y: car.pos.y, z: car.pos.z, b: car.body.brokenCount, t };
      this.aSnap.send(encodeCar(car, o.idx, this.gen, t));
    }
    // metas again now and then, for anyone who missed them
    this.metaClock = (this.metaClock || 0) + realDt;
    if (this.metaClock > 2) { this.metaClock = 0; for (const o of this.owned) this.aMeta.send(o.meta); if (this.isHost) this.sendRoster(); }
    // forget cars whose owner went quiet
    const now = performance.now();
    for (const [k, r] of this.remotes) if (now - r.lastHeard > 8000) { this.dropRemote(r); this.remotes.delete(k); }
  }

  playerList() {
    return [...this.peers.entries()].map(([id, p]) => ({ id, name: p.name, host: id === this.hostId, self: id === this.selfId, slot: this.slots[id] }))
      .sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99));
  }
}

export const _test = { encodeCar, decodeCar };
