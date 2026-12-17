import { World } from './physics.js';
import { SCENARIOS, PLAYER, MODEL_NAMES } from './scenarios.js';
import { SOFTNESS, DETAIL } from './car.js';
import { Renderer } from './render3d.js';
import { loadModels, MODEL_INFO } from './models.js';
import { Sound } from './audio.js';
import { Net, newRoomCode, cleanCode, PLAYER_COLORS } from './net.js';

const $ = (id) => document.getElementById(id);

const canvas = $('view');
$('loading').textContent = 'LOADING CARS…';
await loadModels();
$('loading').textContent = '';
const renderer = new Renderer(canvas);
const sound = new Sound();

const S = {
  scen: 0,
  world: null, player: null, ais: [], cars: [],
  particles: [],
  fx: [],
  paused: false,
  slowmo: false, autoSlow: 0, autoSlowEnabled: localStorage.getItem('wirecrash.autoslow') === '1', // off unless turned on with G
  camMode: 'chase',
  camYaw: 0, orbit: 0, pitch: 0.32, dist: 10,
  dragging: false,
  hist: [], impact: null,
  started: false,
  net: null, spawn: null,
};

// ---------------- scenarios ----------------
// the online session, when it is up and knows who hosts
const online = () => (S.net && S.net.connected && S.net.settled && S.net.hostId ? S.net : null);

function load(i) {
  S.scen = (i + SCENARIOS.length) % SCENARIOS.length;
  const net = online();
  const world = new World();
  PLAYER.color = PLAYER_COLORS[net ? net.slot % PLAYER_COLORS.length : 0];
  const res = SCENARIOS[S.scen].build(world, net ? net.buildOpts() : null);
  for (const a of res.ais) a.car.isAI = true;
  S.world = world;
  S.player = res.player;
  S.ais = res.ais;
  S.goal = res.goal;
  S.race = res.race || null;
  S.cars = world.bodies.filter((b) => b.car).map((b) => b.car);
  S.player.hover = !!S.hover;
  S.spawn = { x: S.player.pos.x, z: S.player.pos.z, yaw: Math.atan2(S.player.f.x, S.player.f.z) };
  if (net) {
    S.player.name = net.name;
    if (net.isHost) { net.scen = S.scen; net.gridBase = res.gridBase ?? null; }
    else if (S.race) { const t = net.hostRaceTime(); if (t != null) S.race.t = t; }
    // the player's car is always index 0; the host also sends the AI and parked cars
    net.setOwned(net.isHost ? [S.player, ...S.cars.filter((c) => c !== S.player)] : [S.player]);
    if (net.isHost) net.sendRoster();
  }
  setupRaceHUD();
  S.particles.length = 0;
  S.fx.length = 0;
  S.hist.length = 0;
  S.impact = null;
  S.autoSlow = 0;
  S.orbit = 0;
  const p = S.player;
  S.camYaw = Math.atan2(p.f.x, p.f.z);
  S.camSnap = true;
  renderer.cam.x = p.pos.x - p.f.x * 10; renderer.cam.y = 4; renderer.cam.z = p.pos.z - p.f.z * 10;
  document.querySelectorAll('#tabs button').forEach((b, k) => b.classList.toggle('on', k === S.scen));
  $('scen-name').textContent = SCENARIOS[S.scen].name;
  $('scen-blurb').textContent = SCENARIOS[S.scen].blurb;
  $('toast').classList.remove('show');
}

// pick a scenario: online only the host can, and it restarts everyone
function choose(i) {
  const net = online();
  if (!net) return load(i);
  if (!net.isHost) { flashHint('The host picks the scenario'); return; }
  net.gen = (net.gen + 1) & 0xffff;
  load(i);
}

// R: offline restart; online the host restarts everyone, a guest goes back to their start spot
function resetKey() {
  const net = online();
  if (!net || net.isHost) return choose(S.scen);
  const s = S.spawn;
  S.player.respawn(s.x, s.z, s.yaw);
  S.camSnap = true;
}

// truss / car changes rebuild the scenario: a guest only rebuilds their own side
function rebuild() { const net = online(); if (net && !net.isHost) load(S.scen); else choose(S.scen); }

// ---------------- input ----------------
const keys = new Set();
const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'hand',
  ShiftLeft: 'boost', ShiftRight: 'boost', KeyQ: 'lift', KeyE: 'sink',
};
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (!S.started && (e.code === 'Escape' || e.code === 'Tab')) return;
  start('pc');
  const k = KEYMAP[e.code];
  if (k) { keys.add(k); e.preventDefault(); return; }
  switch (e.code) {
    case 'KeyR': resetKey(); break;
    case 'KeyX': toggleHover(); break;
    case 'Enter': recover(); break;
    case 'KeyT': if (online()) flashHint('No slow-mo online'); else S.slowmo = !S.slowmo; break;
    case 'KeyC': S.camMode = S.camMode === 'chase' ? 'orbit' : S.camMode === 'orbit' ? 'cinema' : 'chase'; S.orbit = 0; flashHint(`Camera: ${S.camMode}`); break;
    case 'KeyM': sound.setMuted(!sound.muted); flashHint(sound.muted ? 'Sound off' : 'Sound on'); showVol(); break;
    case 'KeyP': if (!online()) S.paused = !S.paused; break;
    case 'KeyO': toggleMp(); break;
    case 'KeyH': $('help').classList.toggle('hide'); break;
    case 'KeyV': flashHint(`View: ${renderer.cycleView()}`); break;
    case 'KeyF': setDetail(DETAIL.value === 'fine' ? 'std' : 'fine'); flashHint(`Truss: ${DETAIL.value === 'fine' ? 'fine' : 'standard'}`); break;
    case 'KeyB': pickCar(MODEL_NAMES[(MODEL_NAMES.indexOf(PLAYER.model) + 1) % MODEL_NAMES.length]); break;
    case 'KeyG': S.autoSlowEnabled = !S.autoSlowEnabled; localStorage.setItem('wirecrash.autoslow', S.autoSlowEnabled ? '1' : '0'); flashHint(`Auto slow-mo ${S.autoSlowEnabled ? 'on' : 'off'}`); break;
    default:
      if (/^Digit[0-9]$/.test(e.code)) { const n = (+e.code.slice(5) + 9) % 10; if (n < SCENARIOS.length) choose(n); }
  }
});
addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k) keys.delete(k); });
addEventListener('blur', () => keys.clear());

// mouse / touch camera drag
let lastPX = 0, lastPY = 0;
canvas.addEventListener('pointerdown', (e) => { if (!S.started) return; S.dragging = true; lastPX = e.clientX; lastPY = e.clientY; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => {
  if (!S.dragging) return;
  S.orbit -= (e.clientX - lastPX) * 0.006;
  S.pitch = Math.max(0.05, Math.min(1.35, S.pitch + (e.clientY - lastPY) * 0.004));
  lastPX = e.clientX; lastPY = e.clientY;
});
canvas.addEventListener('pointerup', () => { S.dragging = false; });
canvas.addEventListener('wheel', (e) => { S.dist = Math.max(4, Math.min(40, S.dist * (1 + Math.sign(e.deltaY) * 0.1))); e.preventDefault(); }, { passive: false });

// on-screen touch controls: pedals and buttons (several fingers at once), a steering pad
document.querySelectorAll('[data-k]').forEach((b) => {
  const k = b.dataset.k;
  const on = (e) => { e.preventDefault(); keys.add(k); b.classList.add('on'); try { b.setPointerCapture(e.pointerId); } catch {} };
  const off = (e) => { e.preventDefault(); keys.delete(k); b.classList.remove('on'); };
  b.addEventListener('pointerdown', on);
  b.addEventListener('pointerup', off);
  b.addEventListener('pointercancel', off);
  b.addEventListener('lostpointercapture', off);
  b.addEventListener('contextmenu', (e) => e.preventDefault());
});
// analog inputs (touch steering pad, controller) override the keys while in use
const analog = { steer: null, throttle: 0, brake: 0, boost: false, hand: false };
{
  const pad = $('steerpad'), knob = $('steerknob');
  let id = null, cx = 0;
  const set = (x) => {
    const r = pad.getBoundingClientRect(), range = r.width / 2 - 30;
    const v = Math.max(-1, Math.min(1, (x - cx) / range));
    analog.steer = -v; // drag right = steer right
    knob.style.transform = `translateX(${v * range}px)`;
  };
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault(); id = e.pointerId; pad.setPointerCapture(id); pad.classList.add('on');
    const r = pad.getBoundingClientRect(); cx = r.left + r.width / 2; set(e.clientX);
  });
  pad.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e.clientX); });
  const end = (e) => { if (e.pointerId !== id) return; id = null; analog.steer = null; knob.style.transform = ''; pad.classList.remove('on'); };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  pad.addEventListener('lostpointercapture', end);
}
document.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => doAct(b.dataset.act)));
// hover mode: the wheels fold flat into four jets (X, the HOVER button, or a stick click on a controller)
function toggleHover() {
  S.hover = !S.hover;
  S.player.hover = S.hover;
  document.body.classList.toggle('hover', S.hover);
  document.querySelector('[data-act=hover]')?.classList.toggle('on', S.hover);
  flashHint(S.hover ? (S.mode === 'mobile' ? 'Hover on: UP / DOWN to climb, GAS to fly' : 'Hover on: Q up · E down · W/S fly · A/D turn') : 'Hover off: wheels down');
}
function doAct(a) {
  if (a === 'hover') toggleHover();
  if (a === 'reset') resetKey();
  if (a === 'slow') { if (online()) flashHint('No slow-mo online'); else S.slowmo = !S.slowmo; }
  if (a === 'recover') recover();
  if (a === 'view') flashHint(`View: ${renderer.cycleView()}`);
  if (a === 'cam') { S.camMode = S.camMode === 'chase' ? 'orbit' : S.camMode === 'orbit' ? 'cinema' : 'chase'; S.orbit = 0; flashHint(`Camera: ${S.camMode}`); }
}
$('dashmore-btn').addEventListener('click', () => { const d = $('dash'); d.classList.toggle('open'); $('dashmore-btn').textContent = d.classList.contains('open') ? 'CLOSE SETTINGS' : 'SETTINGS'; });

// ---------------- game controller (standard mapping) ----------------
// RT gas, LT brake/reverse, left stick steer, A jet, B or X handbrake, Y camera, LB flip, RB slow-mo,
// Back reset, Start help, D-pad left/right scenario, up car, down view, right stick orbits the camera
const padPrev = [];
let padSeen = false;
function pollPad(dt) {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let gp = null;
  for (const g of pads) if (g && g.connected) { gp = g; break; }
  if (!gp) { if (padSeen) { padSeen = false; analog.throttle = analog.brake = analog.ly = 0; analog.boost = analog.hand = false; if (analog.src === 'pad') analog.steer = null; } return; }
  if (!padSeen) { padSeen = true; flashHint('Controller connected'); }
  const B = (i) => gp.buttons[i] || { pressed: false, value: 0 };
  const val = (i) => Math.max(B(i).value || 0, B(i).pressed ? 1 : 0);
  const dz = (v, d = 0.15) => (Math.abs(v) < d ? 0 : Math.sign(v) * (Math.abs(v) - d) / (1 - d));
  const press = (i) => { const p = B(i).pressed, was = padPrev[i]; padPrev[i] = p; return p && !was; };
  const lx = dz(gp.axes[0] || 0), ly = dz(gp.axes[1] || 0), rx = dz(gp.axes[2] || 0), ry = dz(gp.axes[3] || 0);
  const any = gp.buttons.some((b) => b.pressed) || Math.abs(lx) > 0;
  if (!S.started) { if (any) { gp.buttons.forEach((b, i) => (padPrev[i] = b.pressed)); start('pc'); } return; }
  if (lx !== 0 || analog.src === 'pad') { analog.steer = lx !== 0 ? -Math.sign(lx) * Math.pow(Math.abs(lx), 1.3) : null; analog.src = lx !== 0 ? 'pad' : null; }
  analog.ly = ly;
  analog.throttle = val(7);
  analog.brake = val(6);
  analog.boost = B(0).pressed;
  analog.hand = B(1).pressed || B(2).pressed;
  if (rx || ry) { S.orbit -= rx * dt * 2.5; S.pitch = Math.max(0.05, Math.min(1.35, S.pitch + ry * dt * 1.5)); }
  if (press(10) | press(11)) doAct('hover');
  if (press(3)) doAct('cam');
  if (press(4)) doAct('recover');
  if (press(5)) doAct('slow');
  if (press(8)) doAct('reset');
  if (press(9)) $('help').classList.toggle('hide');
  if (press(14)) choose(S.scen - 1);
  if (press(15)) choose(S.scen + 1);
  if (press(12)) pickCar(MODEL_NAMES[(MODEL_NAMES.indexOf(PLAYER.model) + 1) % MODEL_NAMES.length]);
  if (press(13)) doAct('view');
}
addEventListener('gamepadconnected', () => flashHint('Controller connected: press any button'));

function buildTabs() {
  const tabs = $('tabs');
  SCENARIOS.forEach((s, i) => {
    const b = document.createElement('button');
    b.innerHTML = `<span>${(i + 1) % 10}</span>${s.name}`;
    b.addEventListener('click', () => { start(); choose(i); b.blur(); });
    tabs.appendChild(b);
  });
}

// PC or mobile: asked on the start screen, remembered as the default for next time
function setMode(mode) {
  S.mode = mode;
  document.body.classList.toggle('mobile', mode === 'mobile');
  document.body.classList.toggle('pc', mode !== 'mobile');
  $('jetlbl').textContent = mode === 'mobile' ? 'JET' : 'JET (SHIFT)';
  localStorage.setItem('wirecrash.mode', mode);
}
function start(mode) {
  sound.init();
  if (!S.started) {
    setMode(mode || S.mode || 'pc');
    S.started = true; $('intro').classList.add('gone');
    if (S.mode === 'mobile') {
      // full screen, sideways, where the browser allows it
      const el = document.documentElement;
      try { const p = el.requestFullscreen?.({ navigationUI: 'hide' }); p?.then?.(() => screen.orientation?.lock?.('landscape').catch(() => {})).catch(() => {}); } catch {}
    }
  }
}
{
  const last = localStorage.getItem('wirecrash.mode') || (matchMedia('(pointer: coarse)').matches ? 'mobile' : 'pc');
  S.mode = last;
  document.querySelectorAll('#intro .choose button').forEach((b) => {
    b.classList.toggle('last', b.dataset.mode === last);
    b.addEventListener('click', (e) => { e.stopPropagation(); start(b.dataset.mode); });
  });
}

let hintTimer = 0;
function flashHint(t) { const h = $('hint'); h.textContent = t; h.classList.add('show'); clearTimeout(hintTimer); hintTimer = setTimeout(() => h.classList.remove('show'), 1200); }

// ---------------- simulation tick ----------------
function timeScale() { if (online()) return 1; return S.slowmo ? 0.2 : S.autoSlow > 0 ? 0.25 : 1; }

// advance the game by dt seconds of game time (a whole number of physics substeps)
function tick(dt, realDt = dt) {
  const ts = timeScale();
  const p = S.player;
  const c = p.ctrl;
  c.throttle = Math.max(keys.has('up') ? 1 : 0, analog.throttle);
  c.brake = Math.max(keys.has('down') ? 1 : 0, analog.brake);
  const ks = (keys.has('left') ? 1 : 0) - (keys.has('right') ? 1 : 0);
  c.steer = ks || analog.steer == null ? ks : analog.steer;
  c.handbrake = keys.has('hand') || analog.hand ? 1 : 0;
  c.boost = keys.has('boost') || analog.boost ? 1 : 0;
  c.lift = (keys.has('lift') ? 1 : 0) - (keys.has('sink') ? 1 : 0);
  if (p.hover && padSeen) {
    // controller in hover: triggers climb / sink, left stick flies
    if (!c.lift) c.lift = analog.throttle - analog.brake;
    c.throttle = Math.max(keys.has('up') ? 1 : 0, Math.max(0, -(analog.ly || 0)));
    c.brake = Math.max(keys.has('down') ? 1 : 0, Math.max(0, analog.ly || 0));
  }
  if (!S.started) { c.throttle = 0; c.boost = 0; c.lift = 0; }
  if (S.race && !S.race.running) { c.throttle = 0; c.brake = 0; c.handbrake = 1; c.boost = 0; c.lift = 0; }

  for (const ai of S.ais) ai.update(dt);
  for (const car of S.cars) car.updateSteering(dt);
  if (S.net) S.net.preStep(dt);
  S.world.step(dt);
  for (const car of S.cars) { car.flushDetached(); car.updateFrame(); }
  if (S.race && S.started) S.race.update(dt);

  handleEvents(ts);
  emitFx(dt);
  updateParticles(dt);
  updateFx(dt);
  trackImpact(dt, ts);
  if (S.autoSlow > 0) S.autoSlow -= realDt;
}

function handleEvents(ts) {
  const ev = S.world.events;
  let strongest = 0;
  for (const e of ev) {
    if (e.type === 'snap') { spawnSparks(e, 4, 6); continue; }
    if (e.type === 'detach') { spawnSparks(e, 10, 5); puff(e, 'dust', 6, 2); debris(e, 8, 4); sound.crash(0.5, ts); continue; }
    const k = Math.min(1, (e.speed - 6) / 25);
    strongest = Math.max(strongest, k);
    spawnSparks(e, 2 + Math.floor(k * 10), 4 + e.speed * 0.4);
    if (e.speed > 9) { puff(e, 'dust', 1 + Math.floor(k * 5), 1.5 + k * 3); debris(e, Math.floor(k * 7), 3 + e.speed * 0.2); }
    if (e.body === S.player.body || e.other === S.player.body) renderer.shake = Math.max(renderer.shake, k * 0.6);
  }
  if (strongest > 0) sound.crash(strongest, ts);
  ev.length = 0;
}

function spawnSparks(e, n, spd) {
  const P = S.particles;
  for (let i = 0; i < n && P.length < 600; i++) {
    const a = Math.random() * Math.PI * 2, b = Math.random() * 0.9 + 0.1;
    const s = spd * (0.4 + Math.random() * 0.8);
    P.push({ x: e.x, y: e.y, z: e.z, vx: Math.cos(a) * s * (1 - b * 0.5), vy: b * s * 0.9, vz: Math.sin(a) * s * (1 - b * 0.5), life: 0.25 + Math.random() * 0.45 });
  }
}

function updateParticles(dt) {
  const P = S.particles;
  for (let i = P.length - 1; i >= 0; i--) {
    const p = P[i];
    p.vy -= 9.81 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    if (p.y < 0) { p.y = 0; p.vy *= -0.35; p.vx *= 0.6; p.vz *= 0.6; }
    p.life -= dt;
    if (p.life <= 0) { P[i] = P[P.length - 1]; P.pop(); }
  }
}

// ---------------- smoke, dust, debris (soft sprites) ----------------
const FX_MAX = 1400;
const rnd = (a) => (Math.random() - 0.5) * a;
function addFx(o) { if (S.fx.length < FX_MAX) S.fx.push(o); }
function puff(e, kind, n, spread) {
  for (let i = 0; i < n; i++) {
    const smoke = kind === 'smoke' || kind === 'wreck';
    addFx({
      kind, x: e.x + rnd(0.4), y: Math.max(0.1, e.y) + rnd(0.2), z: e.z + rnd(0.4),
      vx: (e.vx || 0) + rnd(spread), vy: Math.random() * spread * 0.4 + (smoke ? 0.4 : 0.6), vz: (e.vz || 0) + rnd(spread),
      size: kind === 'wreck' ? 0.8 : smoke ? 1.1 : 0.8, grow: kind === 'wreck' ? 1.8 : smoke ? 2.6 : 1.6,
      life: 0, max: (kind === 'wreck' ? 2.6 : smoke ? 1.6 : 1.1) * (0.7 + Math.random() * 0.6),
      shade: kind === 'wreck' ? 0.16 : smoke ? 0.82 : 0.6,
    });
  }
}
function debris(e, n, spd) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = spd * (0.3 + Math.random() * 0.8);
    addFx({ kind: 'debris', x: e.x, y: Math.max(0.15, e.y), z: e.z, vx: Math.cos(a) * s, vy: 1 + Math.random() * spd * 0.45, vz: Math.sin(a) * s,
      size: 0.03 + Math.random() * 0.05, grow: 0, life: 0, max: 2.5 + Math.random() * 2, shade: 0.1 + Math.random() * 0.25 });
  }
}

let fxClock = 0;
function emitFx(dt) {
  fxClock += dt;
  const h = S.world.h;
  for (const car of S.cars) {
    // tire smoke
    for (const w of car.wheels) {
      if (w.slip < 3.5 || !w.node.contact) continue;
      if (Math.random() > Math.min(1, (w.slip - 3) * 0.18 * dt * 60)) continue;
      const n = w.node;
      puff({ x: n.x, y: n.y - n.r + 0.15, z: n.z, vx: car.vel.x * 0.25, vz: car.vel.z * 0.25 }, 'smoke', 1, 1.2);
    }
    // bodywork scraping the ground or a wall: sparks
    for (const n of car.shell) {
      if (!n.contact || n.links <= 0) continue;
      const vx = (n.x - n.px) / h, vy = (n.y - n.py) / h, vz = (n.z - n.pz) / h;
      const sp = Math.hypot(vx, vy, vz);
      if (sp < 4 || Math.random() > 0.65 * dt * 60) continue;
      const P = S.particles;
      for (let i = 0; i < 2 && P.length < 600; i++) P.push({ x: n.x - n.nx * n.r, y: n.y - n.ny * n.r + 0.03, z: n.z - n.nz * n.r,
        vx: vx * 0.7 + rnd(3), vy: Math.random() * 2.5, vz: vz * 0.7 + rnd(3), life: 0.15 + Math.random() * 0.3 });
    }
    // hover jets: a flame out of each folded wheel, along its own axis; dust where it hits the ground
    if (car.fold > 0.6) {
      const P = S.particles;
      for (const w of car.wheels) {
        const J = w.jet, n = w.node;
        if (!J || J.T <= 0 || n.links <= 0) continue;
        const pw = J.T / (car.mass * 9.81 * 0.25); // 1 = hovering
        const cnt = Math.min(4, pw * 1.6 * dt * 60);
        for (let i = 0; i < cnt && P.length < 600; i++) {
          const sp = 8 + Math.random() * 8 * pw;
          P.push({ x: n.x - J.d[0] * 0.25 + rnd(0.12), y: n.y - J.d[1] * 0.25, z: n.z - J.d[2] * 0.25 + rnd(0.12),
            vx: car.vel.x - J.d[0] * sp + rnd(1.2), vy: car.vel.y - J.d[1] * sp + rnd(1.2), vz: car.vel.z - J.d[2] * sp + rnd(1.2), life: 0.05 + Math.random() * 0.08 });
        }
        if (n.y < 4 && J.d[1] > 0.5 && Math.random() < 0.25 * pw * dt * 60 * (1 - n.y / 4)) puff({ x: n.x, y: 0.1, z: n.z, vx: rnd(4), vz: rnd(4) }, 'dust', 1, 1.2);
      }
    }
    // jet boost: a flame jet out of the back
    if (car.boosting) {
      const F = car.f, U = car.u, P = S.particles;
      let x = 0, y = 0, z = 0, back = Infinity;
      for (const n of car.shell) { const d = (n.x - car.pos.x) * F.x + (n.y - car.pos.y) * F.y + (n.z - car.pos.z) * F.z; if (d < back) back = d; }
      x = car.pos.x + F.x * back + U.x * 0.15; y = car.pos.y + F.y * back + U.y * 0.15; z = car.pos.z + F.z * back + U.z * 0.15;
      const nJet = Math.round(10 * dt * 60);
      for (let i = 0; i < nJet && P.length < 600; i++) {
        const sp = 14 + Math.random() * 10;
        P.push({ x: x + rnd(0.3), y: y + rnd(0.2), z: z + rnd(0.3), vx: car.vel.x - F.x * sp + rnd(2.5), vy: car.vel.y - F.y * sp + rnd(2.5) + 2, vz: car.vel.z - F.z * sp + rnd(2.5), life: 0.08 + Math.random() * 0.14 });
      }
      if (Math.random() < 0.5 * dt * 60) puff({ x, y, z, vx: car.vel.x * 0.4 - F.x * 4, vz: car.vel.z * 0.4 - F.z * 4 }, 'smoke', 1, 0.8);
    }
    // a badly wrecked car smokes from the engine bay
    const integ = car.integrity();
    if (integ < 0.4 && Math.random() < (0.4 - integ) * 1.2 * dt * 60) {
      let x = 0, y = 0, z = 0, k = 0;
      for (const n of car.frontRow) { x += n.x; y += n.y; z += n.z; k++; }
      if (k) puff({ x: x / k, y: y / k + 0.4, z: z / k, vx: car.vel.x * 0.5, vz: car.vel.z * 0.5 }, 'wreck', 1, 0.6);
    }
  }
}

function updateFx(dt) {
  const F = S.fx;
  for (let i = F.length - 1; i >= 0; i--) {
    const p = F[i];
    p.life += dt;
    if (p.kind === 'debris') {
      p.vy -= 9.81 * dt;
      if (p.y < 0.02 && p.vy < 0) { p.y = 0.02; p.vy *= -0.3; p.vx *= 0.55; p.vz *= 0.55; }
    } else {
      const drag = Math.exp(-dt * 2.2);
      p.vx *= drag; p.vz *= drag; p.vy = p.vy * drag + (p.kind === 'dust' ? -0.3 : 0.5) * dt;
      if (p.y < 0.1) { p.y = 0.1; p.vy = Math.abs(p.vy) * 0.2; }
    }
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    if (p.life >= p.max) { F[i] = F[F.length - 1]; F.pop(); }
  }
}

// G-force tracking on the player
function trackImpact(dt, ts) {
  const v = S.player.vel;
  S.hist.push({ x: v.x, y: v.y, z: v.z, s: Math.hypot(v.x, v.z), dt });
  let total = 0;
  for (let i = S.hist.length - 1; i >= 0; i--) { total += S.hist[i].dt; if (total > 0.35) { S.hist.splice(0, i); break; } }
  const n = S.hist.length;
  if (n < 4) return;
  // accel over the last ~50 ms of game time (independent of frame rate)
  const a = S.hist[n - 1];
  let span = 0, j = n - 1;
  while (j > 0 && span < 0.05) { span += S.hist[j].dt; j--; }
  const b = S.hist[j];
  const g = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / span / 9.81;
  if (!S.impact && g > 9) {
    let pre = 0; for (const h of S.hist) pre = Math.max(pre, h.s);
    S.impact = { pre, peak: g, t: 0 };
    if (S.autoSlowEnabled && pre > 14 && ts === 1) S.autoSlow = 1.4;
  } else if (S.impact) {
    S.impact.peak = Math.max(S.impact.peak, g);
    S.impact.t += dt;
    if (S.impact.t > 0.4 && g < 4) {
      const im = S.impact;
      S.impact = null;
      if (im.pre > 5) showToast(im);
    }
  }
}

function showToast(im) {
  const t = $('toast');
  const kmh = Math.round(im.pre * 3.6);
  const label = im.peak > 60 ? 'CATASTROPHIC' : im.peak > 35 ? 'BRUTAL' : im.peak > 18 ? 'HEAVY' : 'IMPACT';
  t.innerHTML = `<b>${label}</b><span>${kmh} km/h &middot; ${Math.round(im.peak)} G</span>`;
  t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
}

// ---------------- camera ----------------
function angLerp(a, b, t) { let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * t; }

function updateCamera(realDt) {
  const p = S.player, cam = renderer.cam;
  // follow a smoothed point, not the raw center of the wobbling soft body
  const T = S.camT || (S.camT = { x: p.pos.x, y: p.pos.y, z: p.pos.z });
  if (S.camSnap) { T.x = p.pos.x; T.y = p.pos.y; T.z = p.pos.z; S.camSnap = false; }
  const kt = 1 - Math.exp(-realDt * 14);
  T.x += (p.pos.x - T.x) * kt; T.y += (p.pos.y - T.y) * (1 - Math.exp(-realDt * 6)); T.z += (p.pos.z - T.z) * kt;
  const pos = T;
  if (S.camMode === 'cinema') {
    // fixed tripod that relocates when the car gets far away
    if (!S.tripod || Math.hypot(S.tripod.x - pos.x, S.tripod.z - pos.z) > 45) {
      const side = Math.random() < 0.5 ? 1 : -1;
      S.tripod = { x: pos.x + p.vel.x * 1.5 + p.r.x * 12 * side, y: 1.2 + Math.random() * 3, z: pos.z + p.vel.z * 1.5 + p.r.z * 12 * side };
    }
    cam.x = S.tripod.x; cam.y = S.tripod.y; cam.z = S.tripod.z;
  } else {
    const heading = Math.atan2(p.f.x, p.f.z);
    if (S.camMode === 'chase') {
      if (p.speedAbs > 1 || Math.abs(angLerp(S.camYaw, heading, 1) - S.camYaw) > 0.01) S.camYaw = angLerp(S.camYaw, heading, 1 - Math.exp(-realDt * 3));
      if (!S.dragging) S.orbit *= Math.pow(0.25, realDt);
    }
    const yaw = (S.camMode === 'chase' ? S.camYaw : 0) + S.orbit;
    const d = S.dist;
    const tx = pos.x - Math.sin(yaw) * d * Math.cos(S.pitch);
    const tz = pos.z - Math.cos(yaw) * d * Math.cos(S.pitch);
    const ty = Math.max(0.6, pos.y + d * Math.sin(S.pitch) + 0.6);
    const k = 1 - Math.exp(-realDt * 8);
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.z += (tz - cam.z) * k;
  }
  cam.tx = pos.x; cam.ty = pos.y + 0.6; cam.tz = pos.z;
  renderer.shake *= Math.pow(0.02, realDt);
}

// back on your wheels (on the track in a race)
function recover() {
  const p = S.player;
  if (S.race) { S.race.respawn(S.race.entry(p)); return; }
  p.respawn(p.pos.x, p.pos.z, Math.atan2(p.f.x, p.f.z));
}

// ---------------- race HUD ----------------
const fmt = (t) => (t == null ? '--:--.-' : `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`);
const mapCanvas = $('map'), mapCtx = mapCanvas.getContext('2d');
let mapXf = null;
function setupRaceHUD() {
  const on = !!S.race;
  mapCanvas.classList.toggle('show', on);
  $('board').classList.remove('show');
  $('count').textContent = '';
  if (!on) return;
  const pts = S.race.path.pts;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  const W = mapCanvas.width, H = mapCanvas.height, k = Math.min((W - 20) / (x1 - x0), (H - 20) / (z1 - z0));
  // north (+z) up, and +x (the left of a car facing north) to the left
  mapXf = (x, z) => [W / 2 - (x - (x0 + x1) / 2) * k, H / 2 - (z - (z0 + z1) / 2) * k];
}
function drawMap() {
  const g = mapCtx, pts = S.race.path.pts;
  g.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.beginPath();
  pts.forEach((p, i) => { const [x, y] = mapXf(p.x, p.z); i ? g.lineTo(x, y) : g.moveTo(x, y); });
  if (!S.race.open) g.closePath();
  g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 7; g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 1.5; g.stroke();
  const sp = pts[S.race.open ? S.race.path.finish : 0], [sx, sy] = mapXf(sp.x, sp.z);
  g.fillStyle = '#fff'; g.fillRect(sx - 4, sy - 1, 8, 2);
  for (const e of S.race.entries) {
    const me = e.car === S.player, [x, y] = mapXf(e.car.pos.x, e.car.pos.z);
    g.beginPath(); g.arc(x, y, me ? 5 : 3.5, 0, Math.PI * 2);
    g.fillStyle = e.car.color; g.fill();
    if (me) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
  }
}
function updateRaceHUD() {
  const race = S.race, me = race.entry(S.player), order = race.order();
  const n = order.length, pos = order.indexOf(me) + 1;
  // countdown
  const c = $('count');
  if (!S.started) c.textContent = '';
  else if (race.t < 0) c.textContent = race.t < -2.5 ? 'READY' : String(Math.ceil(-race.t));
  else c.textContent = race.t < 1 ? 'GO!' : '';
  drawMap();
  if (me.time != null) {
    const b = $('board');
    if (!b.classList.contains('show')) b.classList.add('show');
    b.innerHTML = `<b>${pos === 1 ? 'YOU WIN' : 'FINISHED P' + pos}</b>` + order.map((e, i) =>
      `<div class="${e === me ? 'me' : ''}"><span>P${i + 1}</span><i style="background:${e.car.color}"></i>${e === me ? 'YOU' : e.car.name.toUpperCase()}<em>${e.time != null ? fmt(e.time) : e.car.integrity() < 0.12 ? 'WRECKED' : 'RUNNING'}</em></div>`).join('') + (online() && !online().isHost ? '<small>Waiting for the host to restart</small>' : '<small>R to race again</small>');
    return `Finished P${pos} of ${n} · ${fmt(me.time)}`;
  }
  if (race.t < 0) return 'Get ready…';
  if (race.open) return `P${pos}/${n} · ${fmt(race.t)} · ${Math.round(race.toGo(me))} m to go`;
  const lap = Math.max(1, Math.min(race.laps, me.lap));
  return `LAP ${lap}/${race.laps} · P${pos}/${n} · ${fmt(race.t)} · best ${fmt(me.best)}`;
}

// ---------------- HUD ----------------
let hudT = 0;
function updateHUD(realDt) {
  hudT -= realDt;
  if (hudT > 0) return;
  hudT = 0.08;
  const p = S.player;
  $('speed').textContent = Math.round(Math.abs(p.speed) * 3.6);
  const integ = p.integrity();
  $('intbar').style.width = (integ * 100).toFixed(1) + '%';
  $('intbar').style.background = integ > 0.6 ? 'var(--cyan)' : integ > 0.3 ? '#ffb13d' : '#ff3b2f';
  $('intval').textContent = Math.round(integ * 100) + '%';
  $('fuelbar').style.width = (p.fuel * 100).toFixed(1) + '%';
  $('fuelbar').classList.toggle('on', p.boosting);
  $('fuelval').textContent = Math.round(p.fuel * 100) + '%';
  $('hovertag').classList.toggle('show', p.fold > 0);
  if (p.fold > 0) $('hovertag').textContent = p.fold < 1 ? (p.hover ? 'FOLDING WHEELS…' : 'WHEELS DOWN…') : `HOVER · ${p.vel.y >= 0 ? '▲' : '▼'} ${Math.abs(p.vel.y).toFixed(1)} M/S`;
  const ts = timeScale();
  $('slowmo').classList.toggle('show', ts < 1);
  $('slowmo').textContent = S.slowmo ? 'SLOW-MO' : 'IMPACT CAM';
  let goal = S.goal;
  if (goal === 'derby') {
    const hunters = S.cars.filter((c) => c.isAI);
    const wrecked = hunters.filter((c) => c.integrity() < 0.12).length;
    goal = integ < 0.12 ? 'You are wrecked. Press R to retry.' : hunters.length && wrecked === hunters.length ? 'Arena cleared! Press R to go again.' : `Hunters wrecked: ${wrecked} / ${hunters.length}`;
  }
  if (goal === 'race') goal = updateRaceHUD();
  $('goal').textContent = goal;
}

// ---------------- main loop ----------------
let last = performance.now(), acc = 0;
const MAX_FRAME = 0.1;
function frame(now) {
  const real = Math.min(MAX_FRAME, (now - last) / 1000);
  last = now;
  pollPad(real);
  if (!S.paused) {
    // step the physics by this frame's own duration (in whole 720 Hz substeps), so the car moves
    // the same amount every frame at any refresh rate: no stutter against the camera
    const h = S.world.h;
    acc += real * timeScale();
    let n = Math.floor(acc / h + 1e-6);
    acc -= n * h;
    if (n > 48) { n = 48; acc = 0; } // slow machine: let time slow down rather than spiral
    if (n > 0) tick(n * h, real);
  }
  if (S.net) S.net.postFrame(real);
  updateCamera(real);
  renderer.draw(S.world, S.cars, S.particles, { player: S.player, fx: S.fx });
  updateHUD(real);
  updateLabels();
  const p = S.player;
  sound.engine(p.fold > 0.6 ? Math.max(p.speedAbs, 14) : p.speed, p.boosting ? 1 : p.fold > 0.6 ? 0.5 + 0.5 * Math.abs(p.ctrl.lift || 0) : p.ctrl.throttle, timeScale());
  requestAnimationFrame(frame);
}

// softness slider (persists between visits)
const softEl = $('soft');
const saved = parseFloat(localStorage.getItem('wirecrash.softness'));
if (!isNaN(saved)) { SOFTNESS.value = saved; softEl.value = Math.round(saved * 100); }
$('softval').textContent = softEl.value;
softEl.addEventListener('input', () => {
  SOFTNESS.value = softEl.value / 100;
  $('softval').textContent = softEl.value;
  for (const car of S.cars) car.setSoftness(SOFTNESS.value);
  localStorage.setItem('wirecrash.softness', SOFTNESS.value);
});
softEl.addEventListener('change', () => softEl.blur());

// volume slider (persists): 50 = normal, 100 = as loud as it goes
const volEl = $('vol');
const showVol = () => { $('volval').textContent = sound.muted ? 'MUTED' : +volEl.value === 100 ? 'MAX' : volEl.value; };
const savedVol = parseFloat(localStorage.getItem('wirecrash.volume'));
if (!isNaN(savedVol)) volEl.value = Math.round(savedVol * 100);
sound.setVolume(volEl.value / 100);
showVol();
volEl.addEventListener('input', () => {
  if (sound.muted) sound.setMuted(false);
  sound.setVolume(volEl.value / 100);
  localStorage.setItem('wirecrash.volume', sound.volume);
  showVol();
});
volEl.addEventListener('change', () => volEl.blur());
volEl.addEventListener('pointerup', () => volEl.blur());
softEl.addEventListener('pointerup', () => softEl.blur());

// truss detail (persists; rebuilds the scenario)
function setDetail(d) {
  DETAIL.value = d;
  localStorage.setItem('wirecrash.detail', d);
  document.querySelectorAll('#detail button').forEach((b) => b.classList.toggle('on', b.dataset.d === d));
  rebuild();
}
document.querySelectorAll('#detail button').forEach((b) => b.addEventListener('click', () => { start(); setDetail(b.dataset.d); b.blur(); }));
DETAIL.value = localStorage.getItem('wirecrash.detail') === 'fine' ? 'fine' : 'std';
document.querySelectorAll('#detail button').forEach((b) => b.classList.toggle('on', b.dataset.d === DETAIL.value));

// player car picker (persists)
function pickCar(name) {
  PLAYER.model = name;
  localStorage.setItem('wirecrash.car', name);
  document.querySelectorAll('#cars button').forEach((b) => b.classList.toggle('on', b.dataset.car === name));
  rebuild();
}
for (const name of MODEL_NAMES) {
  const b = document.createElement('button');
  b.dataset.car = name;
  b.textContent = MODEL_INFO[name].label;
  b.addEventListener('click', () => { start(); pickCar(name); b.blur(); });
  $('cars').appendChild(b);
}
{
  const savedCar = localStorage.getItem('wirecrash.car');
  PLAYER.model = MODEL_NAMES.includes(savedCar) ? savedCar : 'phoenix';
  document.querySelectorAll('#cars button').forEach((b) => b.classList.toggle('on', b.dataset.car === PLAYER.model));
}

// ---------------- online ----------------
const params = new URLSearchParams(location.search);
const LOCAL_NET = params.get('net') === 'local'; // same-browser test transport
const mpEl = $('mp');
$('mpname').value = localStorage.getItem('wirecrash.name') || '';
function toggleMp(show = !mpEl.classList.contains('show')) { mpEl.classList.toggle('show', show); if (show) updateMpUI(); }
function setMpStatus(t) { $('mpstatus').textContent = t || ''; }
function playerName() {
  const n = $('mpname').value.trim().slice(0, 16) || 'player ' + ((Math.random() * 900 + 100) | 0);
  $('mpname').value = n; localStorage.setItem('wirecrash.name', n);
  return n;
}
function roomLink(code) {
  const u = new URL(location.href);
  u.search = ''; u.searchParams.set('room', code);
  if (LOCAL_NET) u.searchParams.set('net', 'local');
  return u.toString();
}
async function goOnline(code, create) {
  start();
  if (S.net) leaveOnline();
  const net = (S.net = new Net({
    world: () => S.world,
    humans: () => S.cars.filter((c) => c === S.player || c.human),
    addCar: (car) => { S.cars.push(car); if (S.race) S.race.addCar(car); },
    removeCar: (car) => { S.cars = S.cars.filter((c) => c !== car); if (S.race) S.race.removeCar(car); },
    onRoster: () => load(net.scen),
    restart: () => { net.gen = (net.gen + 1) & 0xffff; load(S.scen); },
    onPlayers: () => updateMpUI(),
    status: setMpStatus,
  }));
  net.raceT = () => (S.race ? S.race.t : null);
  history.replaceState(null, '', roomLink(code));
  updateMpUI();
  try {
    await net.join(code, { create, name: playerName(), local: LOCAL_NET });
  } catch (err) {
    console.error(err);
    setMpStatus('Could not connect: ' + (err?.message || err));
    S.net = null; updateMpUI();
    return;
  }
  if (create) choose(S.scen); // host: restart the current scenario with everyone's slots
  updateMpUI();
}
function leaveOnline() {
  if (!S.net) return;
  S.net.leave();
  S.net = null;
  const u = new URL(location.href); u.searchParams.delete('room'); history.replaceState(null, '', u.toString());
  setMpStatus('');
  load(S.scen);
  updateMpUI();
}
function updateMpUI() {
  const net = S.net, on = !!(net && net.connected);
  $('mp-out').style.display = on ? 'none' : '';
  $('mp-in').style.display = on ? '' : 'none';
  $('onlinebtn').textContent = on ? `ROOM ${net.code} · ${net.peers.size} PLAYER${net.peers.size === 1 ? '' : 'S'}` : 'PLAY ONLINE';
  $('onlinebtn').classList.toggle('on', on);
  if (!on) return;
  $('mproom').textContent = net.code;
  $('mplink').value = roomLink(net.code);
  $('mpplayers').innerHTML = net.playerList().map((p) =>
    `<div><i style="background:${PLAYER_COLORS[(p.slot ?? 0) % PLAYER_COLORS.length]}"></i>${escapeHtml(p.name)}${p.self ? ' (you)' : ''}${p.host ? '<em>HOST</em>' : ''}</div>`).join('');
}
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
$('onlinebtn').addEventListener('click', () => { start(); toggleMp(); $('onlinebtn').blur(); });
$('mpclose').addEventListener('click', () => toggleMp(false));
$('mpcreate').addEventListener('click', () => goOnline(newRoomCode(), true));
$('mpjoin').addEventListener('click', () => { const c = cleanCode($('mpcode').value); if (c.length < 4) { setMpStatus('Type the room code your friend sent you'); return; } goOnline(c, false); });
$('mpcode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('mpjoin').click(); });
$('mpleave').addEventListener('click', leaveOnline);
$('mpcopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('mplink').value); flashHint('Link copied'); } catch { $('mplink').select(); }
});
{
  const code = cleanCode(params.get('room'));
  if (code) { $('mpcode').value = code; toggleMp(true); setMpStatus('Press JOIN to play in room ' + code); }
}

// names over other players' cars
const labelBox = $('labels'), labelEls = new Map();
function updateLabels() {
  const seen = new Set();
  if (S.net) for (const car of S.cars) {
    if (!car.human || car === S.player) continue;
    seen.add(car);
    let el = labelEls.get(car);
    if (!el) { el = document.createElement('div'); el.className = 'tag'; labelBox.appendChild(el); labelEls.set(car, el); }
    const sp = renderer.project(car.pos.x, car.pos.y + 1.6, car.pos.z);
    const d = Math.hypot(car.pos.x - renderer.cam.x, car.pos.z - renderer.cam.z);
    if (!sp || d > 160) { el.style.display = 'none'; continue; }
    el.style.display = '';
    el.textContent = car.name;
    el.style.borderColor = car.color;
    el.style.transform = `translate(${sp[0].toFixed(0)}px, ${sp[1].toFixed(0)}px) translate(-50%, -100%)`;
    el.style.opacity = d > 90 ? 0.55 : 1;
  }
  for (const [car, el] of labelEls) if (!seen.has(car)) { el.remove(); labelEls.delete(car); }
}

buildTabs();
load(0);
requestAnimationFrame(frame);

// debug/test hook
window.__wirecrash = { S, load, keys, renderer, tick, goOnline, leaveOnline, choose };
