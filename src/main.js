import { World } from './physics.js';
import { SCENARIOS, PLAYER, MODEL_NAMES } from './scenarios.js';
import { SOFTNESS } from './car.js';
import { Renderer } from './render3d.js';
import { loadModels, MODEL_INFO } from './models.js';
import { Sound } from './audio.js';

const STEP = 1 / 60;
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
  paused: false,
  slowmo: false, autoSlow: 0, autoSlowEnabled: true,
  camMode: 'chase',
  camYaw: 0, orbit: 0, pitch: 0.32, dist: 10,
  dragging: false,
  hist: [], impact: null,
  started: false,
};

// ---------------- scenarios ----------------
function load(i) {
  S.scen = (i + SCENARIOS.length) % SCENARIOS.length;
  const world = new World();
  const res = SCENARIOS[S.scen].build(world);
  S.world = world;
  S.player = res.player;
  S.ais = res.ais;
  S.goal = res.goal;
  S.cars = world.bodies.filter((b) => b.car).map((b) => b.car);
  S.particles.length = 0;
  S.hist.length = 0;
  S.impact = null;
  S.autoSlow = 0;
  S.orbit = 0;
  const p = S.player;
  S.camYaw = Math.atan2(p.f.x, p.f.z);
  renderer.cam.x = p.pos.x - p.f.x * 10; renderer.cam.y = 4; renderer.cam.z = p.pos.z - p.f.z * 10;
  document.querySelectorAll('#tabs button').forEach((b, k) => b.classList.toggle('on', k === S.scen));
  $('scen-name').textContent = SCENARIOS[S.scen].name;
  $('scen-blurb').textContent = SCENARIOS[S.scen].blurb;
  $('toast').classList.remove('show');
}

// ---------------- input ----------------
const keys = new Set();
const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'hand',
};
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  start();
  const k = KEYMAP[e.code];
  if (k) { keys.add(k); e.preventDefault(); return; }
  switch (e.code) {
    case 'KeyR': load(S.scen); break;
    case 'KeyT': S.slowmo = !S.slowmo; break;
    case 'KeyC': S.camMode = S.camMode === 'chase' ? 'orbit' : S.camMode === 'orbit' ? 'cinema' : 'chase'; S.orbit = 0; flashHint(`Camera: ${S.camMode}`); break;
    case 'KeyM': sound.setMuted(!sound.muted); flashHint(sound.muted ? 'Sound off' : 'Sound on'); break;
    case 'KeyP': S.paused = !S.paused; break;
    case 'KeyH': $('help').classList.toggle('hide'); break;
    case 'KeyV': flashHint(`View: ${renderer.cycleView()}`); break;
    case 'KeyB': pickCar(MODEL_NAMES[(MODEL_NAMES.indexOf(PLAYER.model) + 1) % MODEL_NAMES.length]); break;
    case 'KeyG': S.autoSlowEnabled = !S.autoSlowEnabled; flashHint(`Auto slow-mo ${S.autoSlowEnabled ? 'on' : 'off'}`); break;
    default:
      if (/^Digit[1-9]$/.test(e.code)) { const n = +e.code.slice(5) - 1; if (n < SCENARIOS.length) load(n); }
  }
});
addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k) keys.delete(k); });
addEventListener('blur', () => keys.clear());

// mouse / touch camera drag
let lastPX = 0, lastPY = 0;
canvas.addEventListener('pointerdown', (e) => { start(); S.dragging = true; lastPX = e.clientX; lastPY = e.clientY; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => {
  if (!S.dragging) return;
  S.orbit -= (e.clientX - lastPX) * 0.006;
  S.pitch = Math.max(0.05, Math.min(1.35, S.pitch + (e.clientY - lastPY) * 0.004));
  lastPX = e.clientX; lastPY = e.clientY;
});
canvas.addEventListener('pointerup', () => { S.dragging = false; });
canvas.addEventListener('wheel', (e) => { S.dist = Math.max(4, Math.min(40, S.dist * (1 + Math.sign(e.deltaY) * 0.1))); e.preventDefault(); }, { passive: false });

// on-screen touch controls
document.querySelectorAll('[data-k]').forEach((b) => {
  const k = b.dataset.k;
  const on = (e) => { e.preventDefault(); start(); keys.add(k); b.classList.add('on'); };
  const off = (e) => { e.preventDefault(); keys.delete(k); b.classList.remove('on'); };
  b.addEventListener('pointerdown', on);
  b.addEventListener('pointerup', off);
  b.addEventListener('pointercancel', off);
  b.addEventListener('pointerleave', off);
});
document.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
  const a = b.dataset.act;
  if (a === 'reset') load(S.scen);
  if (a === 'slow') S.slowmo = !S.slowmo;
  if (a === 'view') flashHint(`View: ${renderer.cycleView()}`);
  if (a === 'cam') S.camMode = S.camMode === 'chase' ? 'orbit' : S.camMode === 'orbit' ? 'cinema' : 'chase';
}));

function buildTabs() {
  const tabs = $('tabs');
  SCENARIOS.forEach((s, i) => {
    const b = document.createElement('button');
    b.innerHTML = `<span>${i + 1}</span>${s.name}`;
    b.addEventListener('click', () => { start(); load(i); b.blur(); });
    tabs.appendChild(b);
  });
}

function start() {
  sound.init();
  if (!S.started) { S.started = true; $('intro').classList.add('gone'); }
}
$('intro').addEventListener('click', start);

let hintTimer = 0;
function flashHint(t) { const h = $('hint'); h.textContent = t; h.classList.add('show'); clearTimeout(hintTimer); hintTimer = setTimeout(() => h.classList.remove('show'), 1200); }

// ---------------- simulation tick ----------------
function timeScale() { return S.slowmo ? 0.2 : S.autoSlow > 0 ? 0.25 : 1; }

function tick(realDt) {
  const ts = timeScale();
  const dt = STEP * ts;
  const p = S.player;
  const c = p.ctrl;
  c.throttle = keys.has('up') ? 1 : 0;
  c.brake = keys.has('down') ? 1 : 0;
  c.steer = (keys.has('left') ? 1 : 0) - (keys.has('right') ? 1 : 0);
  c.handbrake = keys.has('hand') ? 1 : 0;
  if (!S.started) { c.throttle = 0; }

  for (const ai of S.ais) ai.update(dt);
  for (const car of S.cars) car.updateSteering(dt);
  S.world.step(dt);
  for (const car of S.cars) { car.flushDetached(); car.updateFrame(); }

  handleEvents(ts);
  updateParticles(dt);
  trackImpact(dt, ts);
  if (S.autoSlow > 0) S.autoSlow -= realDt;
}

function handleEvents(ts) {
  const ev = S.world.events;
  let strongest = 0;
  for (const e of ev) {
    if (e.type === 'snap') { spawnSparks(e, 4, 6); continue; }
    if (e.type === 'detach') { spawnSparks(e, 10, 5); sound.crash(0.5, ts); continue; }
    const k = Math.min(1, (e.speed - 6) / 25);
    strongest = Math.max(strongest, k);
    spawnSparks(e, 2 + Math.floor(k * 10), 4 + e.speed * 0.4);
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

// G-force tracking on the player
function trackImpact(dt, ts) {
  const v = S.player.vel;
  S.hist.push({ x: v.x, y: v.y, z: v.z, s: Math.hypot(v.x, v.z), dt });
  let total = 0;
  for (let i = S.hist.length - 1; i >= 0; i--) { total += S.hist[i].dt; if (total > 0.35) { S.hist.splice(0, i); break; } }
  const n = S.hist.length;
  if (n < 4) return;
  // accel over ~3 ticks to smooth jitter
  const a = S.hist[n - 1], b = S.hist[n - 4];
  let span = 0; for (let i = n - 3; i < n; i++) span += S.hist[i].dt;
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
  const pos = p.pos;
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
      if (p.speedAbs > 1 || Math.abs(angLerp(S.camYaw, heading, 1) - S.camYaw) > 0.01) S.camYaw = angLerp(S.camYaw, heading, Math.min(1, realDt * 3));
      if (!S.dragging) S.orbit *= Math.pow(0.25, realDt);
    }
    const yaw = (S.camMode === 'chase' ? S.camYaw : 0) + S.orbit;
    const d = S.dist;
    const tx = pos.x - Math.sin(yaw) * d * Math.cos(S.pitch);
    const tz = pos.z - Math.cos(yaw) * d * Math.cos(S.pitch);
    const ty = Math.max(0.6, pos.y + d * Math.sin(S.pitch) + 0.6);
    const k = Math.min(1, realDt * 8);
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.z += (tz - cam.z) * k;
  }
  cam.tx = pos.x; cam.ty = pos.y + 0.6; cam.tz = pos.z;
  renderer.shake *= Math.pow(0.02, realDt);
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
  const ts = timeScale();
  $('slowmo').classList.toggle('show', ts < 1);
  $('slowmo').textContent = S.slowmo ? 'SLOW-MO' : 'IMPACT CAM';
  let goal = S.goal;
  if (goal === 'derby') {
    const wrecked = S.ais.filter((a) => a.car.integrity() < 0.12).length;
    goal = integ < 0.12 ? 'You are wrecked. Press R to retry.' : wrecked === S.ais.length ? 'Arena cleared! Press R to go again.' : `Hunters wrecked: ${wrecked} / ${S.ais.length}`;
  }
  $('goal').textContent = goal;
}

// ---------------- main loop ----------------
let last = performance.now(), acc = 0;
function frame(now) {
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!S.paused) {
    acc += real;
    let n = 0;
    while (acc >= STEP && n < 3) { tick(STEP); acc -= STEP; n++; }
    if (n === 3) acc = 0;
  }
  updateCamera(real);
  renderer.draw(S.world, S.cars, S.particles, { player: S.player });
  updateHUD(real);
  const p = S.player;
  sound.engine(p.speed, p.ctrl.throttle, timeScale());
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
softEl.addEventListener('pointerup', () => softEl.blur());

// player car picker (persists)
function pickCar(name) {
  PLAYER.model = name;
  localStorage.setItem('wirecrash.car', name);
  document.querySelectorAll('#cars button').forEach((b) => b.classList.toggle('on', b.dataset.car === name));
  load(S.scen);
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

buildTabs();
load(0);
requestAnimationFrame(frame);

// debug/test hook
window.__wirecrash = { S, load, keys, renderer };
