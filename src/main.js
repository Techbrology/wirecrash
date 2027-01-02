import { World } from './physics.js';
import { SCENARIOS, PLAYER, MODEL_NAMES } from './scenarios.js';
import { SOFTNESS, DETAIL, TURN_RADIUS } from './car.js';
import { Renderer } from './render3d.js';
import { loadModels, MODEL_INFO } from './models.js';
import { Sound } from './audio.js';
import { Net, newRoomCode, cleanCode, PLAYER_COLORS } from './net.js';
import { drawMapPreview } from './map-previews.js';

const $ = (id) => document.getElementById(id);

// Build stamp: if a change ever seems to have had no effect, check the console
// or window.__wirecrash.build to see which copy the browser actually loaded.
const BUILD = '2026-12-21s';

// Paint palette for the player's car (persists). Single player uses the chosen
// colour; online rooms keep the per-slot colours so players stay distinct.
const CAR_COLORS = [...PLAYER_COLORS, '#f2f3f5', '#22262e', '#ffd23a', '#9fb3c8'];
const ZERO3C = { x: 0, y: 0, z: 0 };
const savedColor = localStorage.getItem('wirecrash.color');
let pickedColor = CAR_COLORS.includes(savedColor) ? savedColor : CAR_COLORS[0];

const canvas = $('view');
$('loading').textContent = `LOADING CARS… (build ${BUILD})`;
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
  camYaw: 0, orbit: 0, pitch: 0.32, dist: 10, menuOrbit: 0.65,
  dragging: false,
  hist: [], impact: null,
  shakeTimes: [], shakeLocked: false, lastCrash: -Infinity, shakeClock: 0,
  started: false,
  net: null, spawn: null,
};

// Menu highlighting is a controller aid, not a default selection. Keep it off
// until a real gamepad is detected, and refresh it when one is connected/lost.
let padSeen = false;
function syncPadMenuHighlights() {
  document.querySelectorAll('#map-list button').forEach((b, k) => {
    b.classList.toggle('on', padSeen && k === S.scen);
    b.setAttribute('aria-current', k === S.scen ? 'true' : 'false');
  });
  document.querySelectorAll('#intro .choose button').forEach((b) => b.classList.toggle('last', padSeen && b.dataset.mode === S.mode));
}

// ---------------- scenarios ----------------
// the online session, when it is up and knows who hosts
const online = () => (S.net && S.net.connected && S.net.settled && S.net.hostId ? S.net : null);

function load(i) {
  S.scen = (i + SCENARIOS.length) % SCENARIOS.length;
  const net = online();
  const world = new World();
  PLAYER.color = net ? PLAYER_COLORS[net.slot % PLAYER_COLORS.length] : pickedColor;
  const res = SCENARIOS[S.scen].build(world, net ? net.buildOpts() : null);
  for (const a of res.ais) if (a.car) a.car.isAI = true;
  S.world = world;
  S.player = res.player;
  S.ais = res.ais;
  S.goal = res.goal;
  S.race = res.race || null;
  S.city = res.city || null;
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
  S.shakeTimes.length = 0;
  S.shakeLocked = false;
  S.lastCrash = -Infinity;
  S.shakeClock = 0;
  S.autoSlow = 0;
  S.orbit = 0;
  const p = S.player;
  S.camYaw = Math.atan2(p.f.x, p.f.z);
  S.camSnap = true;
  renderer.cam.x = p.pos.x - p.f.x * 10; renderer.cam.y = 4; renderer.cam.z = p.pos.z - p.f.z * 10;
  syncPadMenuHighlights();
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

// ---------------- map selection ----------------
const mapBtn = $('map-btn');
const mapPanel = $('map-panel');
const mapList = $('map-list');

function buildMapList() {
  mapList.replaceChildren();
  SCENARIOS.forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'map-choice';
    b.dataset.scenario = s.key;
    b.setAttribute('aria-label', `Play ${s.name}: ${s.blurb}`);

    const preview = document.createElement('canvas');
    preview.className = 'map-preview';
    preview.width = 480; preview.height = 270;
    preview.setAttribute('aria-hidden', 'true');

    const number = document.createElement('span');
    number.className = 'map-number';
    number.textContent = i < 10 ? String((i + 1) % 10).padStart(2, '0') : i === 10 ? '−' : String(i + 1);
    b.appendChild(preview);
    b.appendChild(number);

    const copy = document.createElement('span');
    copy.className = 'map-copy';
    const title = document.createElement('span');
    title.className = 'map-title';
    title.textContent = s.name;
    const description = document.createElement('span');
    description.className = 'map-description';
    description.textContent = s.blurb;
    const meta = document.createElement('span');
    meta.className = 'map-meta';
    const kind = document.createElement('span');
    kind.textContent = ['race', 'oval', 'country'].includes(s.key) ? 'CIRCUIT' : ['downhill', 'slope'].includes(s.key) ? 'POINT TO POINT' : 'ARENA';
    const deploy = document.createElement('span');
    deploy.textContent = 'DEPLOY →';
    meta.appendChild(kind); meta.appendChild(deploy);
    copy.appendChild(title); copy.appendChild(description); copy.appendChild(meta);
    b.appendChild(copy);

    b.addEventListener('click', () => {
      start();
      choose(i);
      toggleMap(false);
      b.blur();
    });
    mapList.appendChild(b);
    drawMapPreview(preview, i);
  });
  syncPadMenuHighlights();
}

function toggleMap(show = !mapPanel.classList.contains('show')) {
  mapPanel.classList.toggle('show', show);
  mapPanel.setAttribute('aria-hidden', String(!show));
  mapBtn.classList.toggle('on', show);
  mapBtn.setAttribute('aria-expanded', String(show));
  document.body.classList.toggle('map-open', show);
  if (show) {
    toggleSettings(false);
    toggleMp(false);
    buildMapList();
    const current = mapList.children[S.scen] || mapList.children[0];
    current?.focus?.();
  }
}

mapBtn.addEventListener('click', () => { toggleMap(); mapBtn.blur(); });
$('map-close').addEventListener('click', () => { toggleMap(false); mapBtn.focus?.(); });
mapPanel.addEventListener('pointerdown', (e) => { if (e.target === mapPanel) toggleMap(false); });
mapPanel.addEventListener('keydown', (e) => {
  if (!mapPanel.classList.contains('show')) return;
  const choices = [...mapList.children], n = choices.length;
  if (e.code === 'Escape') {
    e.preventDefault(); e.stopPropagation(); toggleMap(false); mapBtn.focus?.(); return;
  }
  let active = choices.indexOf(document.activeElement);
  if (active < 0) active = 0;
  let next = active;
  if (e.code === 'ArrowRight' || e.code === 'ArrowDown') next = (active + 1) % n;
  else if (e.code === 'ArrowLeft' || e.code === 'ArrowUp') next = (active - 1 + n) % n;
  else if (e.code === 'Home') next = 0;
  else if (e.code === 'End') next = n - 1;
  else if (e.code === 'Enter' && choices[active]) {
    e.preventDefault(); e.stopPropagation(); choices[active].click(); return;
  } else return;
  e.preventDefault(); e.stopPropagation(); choices[next]?.focus?.();
});
document.addEventListener('pointerdown', (e) => {
  if (mapPanel.classList.contains('show') && !mapPanel.contains(e.target) && !mapBtn.contains(e.target)) toggleMap(false);
});

// ---------------- input ----------------
const keys = new Set();
let alternateControls = localStorage.getItem('wirecrash.altControls') === '1';
const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  ShiftLeft: 'boost', ShiftRight: 'boost', KeyQ: 'lift', KeyE: 'sink',
};
function mappedKey(code) {
  if (code === 'Space') return alternateControls ? undefined : 'hand';
  if (code === 'ControlLeft' || code === 'ControlRight' || code === 'Control') return alternateControls ? 'hand' : undefined;
  return KEYMAP[code];
}
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Escape') { toggleMap(false); toggleSettings(false); toggleMp(false); return; }
  if (!S.started && (e.code === 'Escape' || e.code === 'Tab')) return;
  start('pc');
  const k = mappedKey(e.code);
  if (k) { keys.add(k); e.preventDefault(); return; }
  switch (e.code) {
    case 'KeyR': resetKey(); break;
    case 'KeyX': toggleHover(); break;
    case 'Enter': recover(); break;
    case 'KeyT': if (online()) flashHint('No slow-mo online'); else S.slowmo = !S.slowmo; break;
    case 'KeyC': nextCam(); break;
    case 'KeyM': sound.setMuted(!sound.muted); flashHint(sound.muted ? 'Sound off' : 'Sound on'); showVol(); break;
    case 'KeyP': if (!online()) S.paused = !S.paused; break;
    case 'KeyO': toggleMp(); break;
    case 'KeyH': toggleSettings(); break;
    case 'KeyV': flashHint(`View: ${renderer.cycleView()}`); break;
    case 'KeyF': setDetail(DETAIL.value === 'fine' ? 'std' : 'fine'); flashHint(`Truss: ${DETAIL.value === 'fine' ? 'fine' : 'standard'}`); break;
    case 'KeyB': pickCar(MODEL_NAMES[(MODEL_NAMES.indexOf(PLAYER.model) + 1) % MODEL_NAMES.length]); break;
    case 'KeyG': S.autoSlowEnabled = !S.autoSlowEnabled; localStorage.setItem('wirecrash.autoslow', S.autoSlowEnabled ? '1' : '0'); flashHint(`Auto slow-mo ${S.autoSlowEnabled ? 'on' : 'off'}`); break;
    default:
      if (/^Digit[0-9]$/.test(e.code)) { const n = (+e.code.slice(5) + 9) % 10; if (n < SCENARIOS.length) choose(n); }
      if (e.code === 'Minus' && SCENARIOS.length > 10) choose(10);
  }
});
addEventListener('keyup', (e) => { const k = mappedKey(e.code); if (k) keys.delete(k); });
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
  if (a === 'cam') nextCam();
}
// settings panel: one button on the dash instead of listing everything there
function toggleSettings(show = !$('settings').classList.contains('show')) {
  $('settings').classList.toggle('show', show);
  if (show) { toggleMp(false); toggleMap(false); }
}
$('settings-btn').addEventListener('click', () => { start(); toggleSettings(); $('settings-btn').blur(); });
$('settings-close').addEventListener('click', () => toggleSettings(false));

// ---------------- game controller (standard mapping) ----------------
// RT gas, LT brake/reverse, left stick steer, A jet, B or X handbrake, Y camera, LB flip, RB slow-mo,
// Back reset, Start settings, D-pad left/right scenario, up car, down view, right stick orbits the camera
const padPrev = [];
function pollPad(dt) {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let gp = null;
  for (const g of pads) if (g && g.connected) { gp = g; break; }
  if (!gp) { if (padSeen) { padSeen = false; syncPadMenuHighlights(); analog.throttle = analog.brake = analog.ly = 0; analog.boost = analog.hand = false; if (analog.src === 'pad') analog.steer = null; } return; }
  if (!padSeen) { padSeen = true; syncPadMenuHighlights(); flashHint('Controller connected'); }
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
  if (press(9)) toggleSettings();
  if (press(14)) choose(S.scen - 1);
  if (press(15)) choose(S.scen + 1);
  if (press(12)) pickCar(MODEL_NAMES[(MODEL_NAMES.indexOf(PLAYER.model) + 1) % MODEL_NAMES.length]);
  if (press(13)) doAct('view');
}
addEventListener('gamepadconnected', () => flashHint('Controller connected: press any button'));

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
    S.started = true;
    $('intro').classList.add('gone');
    document.body.classList.remove('main-menu-open');
    S.camSnap = true;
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
    b.addEventListener('click', (e) => { e.stopPropagation(); start(b.dataset.mode); });
  });
  syncPadMenuHighlights();
}

let hintTimer = 0;
function flashHint(t) { const h = $('hint'); h.textContent = t; h.classList.add('show'); clearTimeout(hintTimer); hintTimer = setTimeout(() => h.classList.remove('show'), 1200); }

// ---------------- simulation tick ----------------
function timeScale() { if (online()) return 1; return S.slowmo ? 0.2 : S.autoSlow > 0 ? 0.25 : 1; }

// advance the game by dt seconds of game time (a whole number of physics substeps)
function tick(dt, realDt = dt) {
  const ts = timeScale();
  S.shakeClock += realDt;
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
  if (S.city) updateCity(dt);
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

// the city: street furniture wakes, signals cycle, wrecked traffic gets towed (a fresh car takes its place)
function updateCity(dt) {
  const city = S.city;
  city.update(dt, S.cars.filter((c) => c === S.player || c.human));
  // traffic cars turning real (near you) or going back to ghosts
  const T = city.traffic;
  if (T && (T.added.length || T.removed.length)) {
    const gone = new Set(T.removed);
    S.cars = S.cars.filter((c) => !gone.has(c));
    for (const car of T.added) if (!S.cars.includes(car)) { car.isAI = true; car.setSoftness(SOFTNESS.value); S.cars.push(car); }
    T.added.length = 0; T.removed.length = 0;
  }
  for (const e of city.events) {
    if (e.type === 'redlight' && e.car === S.player) flashHint('Ran a red light!');
    if (e.type === 'honk') {
      const d = Math.hypot(e.x - S.player.pos.x, e.z - S.player.pos.z);
      if (d < 70) sound.horn(Math.min(1, 12 / Math.max(6, d)), e.long);
    }
  }
  city.events.length = 0;
  const pe = city.props.events;
  for (const e of pe) {
    const p = e.prop, n = p.nodes[p.nodes.length - 1];
    if (p.type === 'trafficlight' || p.type === 'streetlight') { spawnSparks({ x: p.home[0], y: p.home[1] + 0.2, z: p.home[2] }, 14, 5); sound.crash(0.35, timeScale()); }
    else if (p.type === 'tree' || p.type === 'hydrant' || p.type === 'pump') { puff({ x: n.x, y: n.y, z: n.z }, 'dust', 4, 2); sound.crash(0.3, timeScale()); }
  }
  pe.length = 0;
  // knocked-off hydrants gush for a while
  for (const p of city.props.list) {
    if (!(p.spray > 0)) continue;
    const a = p.sprayAt, k = Math.min(1, p.spray / 4);
    for (let i = 0; i < 3; i++) addFx({ kind: 'water', x: a[0] + rnd(0.2), y: a[1] + 0.2, z: a[2] + rnd(0.2), vx: rnd(2.5), vy: (9 + Math.random() * 4) * k, vz: rnd(2.5),
      size: 0.35, grow: 2.2, life: 0, max: 1.4 + Math.random() * 0.4, shade: 0.9, water: true });
  }
}

// Camera shake from crashes: at most SHAKE_MAX_PER_SEC shakes in any rolling
// second, then shake is off until the player has gone SHAKE_QUIET seconds without
// a crash. Without this, clipping into another car shakes the camera every tick.
const SHAKE_MAX_PER_SEC = 4;
const SHAKE_WINDOW = 1;
const SHAKE_QUIET = 5.5;
function crashShake(k) {
  const now = S.shakeClock;
  if (S.shakeLocked && now - S.lastCrash >= SHAKE_QUIET) {
    S.shakeLocked = false;
    S.shakeTimes.length = 0;
  }
  if (k <= 0) return;
  S.lastCrash = now;
  if (S.shakeLocked) return;
  while (S.shakeTimes.length && now - S.shakeTimes[0] >= SHAKE_WINDOW) S.shakeTimes.shift();
  if (S.shakeTimes.length >= SHAKE_MAX_PER_SEC) {
    S.shakeLocked = true;
    S.shakeTimes.length = 0;
    return;
  }
  S.shakeTimes.push(now);
  renderer.shake = Math.max(renderer.shake, k * 0.6);
}

function handleEvents(ts) {
  const ev = S.world.events;
  let strongest = 0, playerK = 0;
  for (const e of ev) {
    if (e.type === 'snap') { spawnSparks(e, 4, 6); continue; }
    if (e.type === 'detach') { spawnSparks(e, 10, 5); puff(e, 'dust', 6, 2); debris(e, 8, 4); sound.crash(0.5, ts); continue; }
    const k = Math.min(1, (e.speed - 6) / 25);
    strongest = Math.max(strongest, k);
    spawnSparks(e, 2 + Math.floor(k * 10), 4 + e.speed * 0.4);
    if (e.speed > 9) { puff(e, 'dust', 1 + Math.floor(k * 5), 1.5 + k * 3); debris(e, Math.floor(k * 7), 3 + e.speed * 0.2); }
    if (e.body === S.player.body || e.other === S.player.body) playerK = Math.max(playerK, k);
  }
  if (strongest > 0) sound.crash(strongest, ts);
  ev.length = 0;
  crashShake(playerK);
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
          const len = sp * 0.03;
          P.push({ x: n.x - J.d[0] * 0.25 + rnd(0.12), y: n.y - J.d[1] * 0.25, z: n.z - J.d[2] * 0.25 + rnd(0.12),
            vx: car.vel.x - J.d[0] * sp + rnd(1.2), vy: car.vel.y - J.d[1] * sp + rnd(1.2), vz: car.vel.z - J.d[2] * sp + rnd(1.2), life: 0.05 + Math.random() * 0.08,
            dx: J.d[0] * len, dy: J.d[1] * len, dz: J.d[2] * len }); // streak stays on the jet axis
        }
        if (n.y < 4 && J.d[1] > 0.5 && Math.random() < 0.25 * pw * dt * 60 * (1 - n.y / 4)) puff({ x: n.x, y: 0.1, z: n.z, vx: rnd(4), vz: rnd(4) }, 'dust', 1, 1.2);
      }
    }
    // jet boost: flames out of the baked exhaust openings (falls back to the tail if a model has none)
    if (car.boosting) {
      const F = car.f, U = car.u, R = car.r, P = S.particles;
      const fc = car.fc || ZERO3C;
      const tips = (car.model && car.model.exhaust) || null;
      // model-local (x left, y up, z forward) -> world, around the shell centroid that car.pos tracks.
      // A baked outlet can have its own axis for angled side pipes; the default is straight back.
      const tipAt = (i) => {
        const e = tips[i % tips.length];
        const lx = e.x - fc.x, ly = e.y - fc.y, lz = e.z - fc.z;
        const dir = e.dx === undefined ? { x: -F.x, y: -F.y, z: -F.z } : {
          x: -R.x * e.dx + U.x * e.dy + F.x * e.dz,
          y: -R.y * e.dx + U.y * e.dy + F.y * e.dz,
          z: -R.z * e.dx + U.z * e.dy + F.z * e.dz,
        };
        return { x: car.pos.x - R.x * lx + U.x * ly + F.x * lz,
          y: car.pos.y - R.y * lx + U.y * ly + F.y * lz,
          z: car.pos.z - R.z * lx + U.z * ly + F.z * lz, dir };
      };
      let tail = null;
      if (!tips) {
        let back = Infinity;
        for (const n of car.shell) { const d = (n.x - car.pos.x) * F.x + (n.y - car.pos.y) * F.y + (n.z - car.pos.z) * F.z; if (d < back) back = d; }
        tail = { x: car.pos.x + F.x * back + U.x * 0.15, y: car.pos.y + F.y * back + U.y * 0.15, z: car.pos.z + F.z * back + U.z * 0.15,
          dir: { x: -F.x, y: -F.y, z: -F.z } };
      }
      const nJet = Math.round(10 * dt * 60);
      for (let i = 0; i < nJet && P.length < 600; i++) {
        const sp = 14 + Math.random() * 10;
        const o = tips ? tipAt(i) : tail, D = o.dir;
        // Keep the streak on the pipe axis, opposite its travel, even while the car drifts.
        const len = sp * (0.02 + Math.random() * 0.018);
        P.push({ x: o.x + rnd(0.05), y: o.y + rnd(0.05), z: o.z + rnd(0.05), vx: car.vel.x + D.x * sp + rnd(1.6), vy: car.vel.y + D.y * sp + rnd(1.6) + 2, vz: car.vel.z + D.z * sp + rnd(1.6), life: 0.08 + Math.random() * 0.14,
          dx: -D.x * len, dy: -D.y * len, dz: -D.z * len });
      }
      if (Math.random() < 0.5 * dt * 60) {
        const o = tips ? tipAt(Math.floor(Math.random() * tips.length)) : tail;
        puff({ x: o.x, y: o.y, z: o.z, vx: car.vel.x * 0.4 + o.dir.x * 4, vz: car.vel.z * 0.4 + o.dir.z * 4 }, 'smoke', 1, 0.8);
      }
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
    } else if (p.kind === 'water') {
      p.vy -= 9.81 * dt;
      if (p.y < 0.05 && p.vy < 0) { p.y = 0.05; p.vy = 0; p.vx *= 0.8; p.vz *= 0.8; }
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
  if (!crashDetection) {
    S.impact = null;
    return;
  }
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

// C (or the camera button) steps through these
const CAMS = [['chase', 'chase'], ['side', 'side (shows the car\'s side, looks into the turn)'], ['low', 'low chase'], ['bumper', 'bumper'],
  ['orbit', 'orbit (drag to look round)'], ['top', 'overhead'], ['cinema', 'cinema']];
function nextCam() {
  const i = CAMS.findIndex((c) => c[0] === S.camMode);
  const [mode, label] = CAMS[(i + 1) % CAMS.length];
  S.camMode = mode; S.orbit = 0;
  flashHint(`Camera: ${label}`);
}

function updateCamera(realDt) {
  const p = S.player, cam = renderer.cam;
  if (!S.started) {
    // Main-menu showcase: hold the car still and orbit the camera around it.
    S.menuOrbit += realDt * 0.22;
    const d = 7.2, yaw = S.menuOrbit;
    cam.x = p.pos.x + Math.sin(yaw) * d;
    cam.y = p.pos.y + 3.1;
    cam.z = p.pos.z + Math.cos(yaw) * d;
    cam.tx = p.pos.x; cam.ty = p.pos.y + 0.65; cam.tz = p.pos.z;
    renderer.shake = 0;
    return;
  }
  // follow a smoothed point, not the raw center of the wobbling soft body
  const T = S.camT || (S.camT = { x: p.pos.x, y: p.pos.y, z: p.pos.z });
  if (S.camSnap) { T.x = p.pos.x; T.y = p.pos.y; T.z = p.pos.z; S.camSnap = false; }
  const kt = 1 - Math.exp(-realDt * 14);
  T.x += (p.pos.x - T.x) * kt; T.y += (p.pos.y - T.y) * (1 - Math.exp(-realDt * 6)); T.z += (p.pos.z - T.z) * kt;
  const pos = T;
  // the car's heading, flattened, and how fast it's turning (+ = to its right), smoothed
  const fl = Math.hypot(p.f.x, p.f.z) || 1, fx = p.f.x / fl, fz = p.f.z / fl, rx = -fz, rz = fx; // (right = forward turned clockwise)
  const C = S.camX || (S.camX = { fx, fz, turn: 0, side: 1, s: 0 });
  const turnNow = realDt > 0 ? ((fx - C.fx) * rx + (fz - C.fz) * rz) / realDt : 0;
  C.fx = fx; C.fz = fz;
  C.turn += (Math.max(-3, Math.min(3, turnNow)) - C.turn) * (1 - Math.exp(-realDt * 4));
  const snap = (x, y, z, k) => { cam.x += (x - cam.x) * k; cam.y += (y - cam.y) * k; cam.z += (z - cam.z) * k; };
  if (S.camMode === 'side') {
    // off to the outside of the turn, so you see the car's flank, looking ahead into the turn. It holds
    // its side down a straight, and swings round behind the car to the other side when the turns change
    if (Math.abs(C.turn) > 0.12 && p.speedAbs > 3) C.side = C.turn > 0 ? -1 : 1;
    C.s += (C.side - C.s) * (1 - Math.exp(-realDt * 1.6));
    const a = C.s * (1.05 + Math.min(0.35, Math.abs(C.turn) * 0.3)); // 60-80 degrees round from behind
    const d = 6.2 + p.speedAbs * 0.04;
    const ox = -fx * Math.cos(a) + rx * Math.sin(a), oz = -fz * Math.cos(a) + rz * Math.sin(a);
    snap(pos.x + ox * d, Math.max(0.6, pos.y + 1.5), pos.z + oz * d, 1 - Math.exp(-realDt * 6));
    // aim ahead of the car, and further round into the turn the harder it turns
    const lead = 2 + Math.min(4, p.speedAbs * 0.15), into = Math.max(-3.5, Math.min(3.5, C.turn * 3));
    const tx = pos.x + fx * lead + rx * into, tz = pos.z + fz * lead + rz * into;
    const A = S.camAim || (S.camAim = { x: tx, z: tz });
    const ka = 1 - Math.exp(-realDt * 5);
    A.x += (tx - A.x) * ka; A.z += (tz - A.z) * ka;
    cam.tx = A.x; cam.ty = pos.y + 0.5; cam.tz = A.z;
    renderer.shake *= Math.pow(0.02, realDt);
    return;
  }
  if (S.camMode === 'bumper' || S.camMode === 'low' || S.camMode === 'top') {
    const half = (p.model && p.model.halfLen) || 2.2;
    // (bumper and low chase ride on the car itself: the smoothed follow point trails a fast car by metres)
    const P = S.camMode === 'top' ? pos : p.pos;
    if (S.camMode === 'bumper') {
      // just ahead of the front bumper, at headlight height, looking down the road
      snap(P.x + fx * (half + 0.25), P.y + 0.25, P.z + fz * (half + 0.25), 1);
      cam.tx = P.x + fx * 30; cam.ty = P.y + 0.1; cam.tz = P.z + fz * 30;
    } else if (S.camMode === 'low') {
      // close behind and down by the road
      const d = half + 2.6;
      // (aimed a tenth of a second ahead, which cancels the easing's lag so it holds its distance at speed)
      snap(P.x - fx * d + p.vel.x * 0.1, Math.max(0.35, P.y - 0.05), P.z - fz * d + p.vel.z * 0.1, 1 - Math.exp(-realDt * 10));
      cam.tx = P.x + fx * 6; cam.ty = P.y + 0.45; cam.tz = P.z + fz * 6;
    } else {
      // high above, a little behind, the car's forward up the screen
      snap(P.x - fx * 7, P.y + 24, P.z - fz * 7, 1 - Math.exp(-realDt * 5));
      cam.tx = P.x + fx * 3; cam.ty = P.y; cam.tz = P.z + fz * 3;
    }
    renderer.shake *= Math.pow(0.02, realDt);
    return;
  }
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
  // right where it is, on whatever it's on (a roof, a ramp, a deck): the highest surface under the car's
  // footprint that isn't above it
  const yaw = Math.atan2(p.f.x, p.f.z), c = Math.cos(yaw), sn = Math.sin(yaw);
  const top = p.pos.y + 1.2;
  let y = 0;
  for (const [lx, lz] of [[0, 0], [0.9, 1.9], [-0.9, 1.9], [0.9, -1.9], [-0.9, -1.9]]) {
    y = Math.max(y, S.world.surfaceAt(p.pos.x + lx * c + lz * sn, p.pos.z - lx * sn + lz * c, top));
  }
  p.respawn(p.pos.x, p.pos.z, yaw, y + 0.15);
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
const GAUGE_MAX = 360; // km/h shown at the end of the speedometer sweep
let hudT = 0;
function updateHUD(realDt) {
  hudT -= realDt;
  if (hudT > 0) return;
  hudT = 0.08;
  const p = S.player;
  const kmh = Math.round(Math.abs(p.speed) * 3.6);
  $('speed').textContent = kmh;
  const frac = Math.min(1, kmh / GAUGE_MAX);
  const arc = $('speedarc');
  arc.style.strokeDashoffset = (100 - frac * 100).toFixed(1);
  const col = frac > 0.92 ? '#ff3b2f' : frac > 0.72 ? '#ffb13d' : '';
  if (arc.style.stroke !== col) arc.style.stroke = col;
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
  if (goal === 'city') {
    const st = S.city.stats;
    goal = `Smashed ${st.smashed}  ·  Traffic wrecked ${st.wrecked}  ·  Red lights run ${st.redLights}`;
  }
  $('goal').textContent = goal;
}

// ---------------- main loop ----------------
let last = performance.now(), acc = 0;
const MAX_FRAME = 0.1;
// dynamic resolution: when frames come slowly but our own (CPU) work per frame is short, the GPU is
// the bottleneck, so draw fewer pixels; creep back up when there's headroom
const res = { gap: 1 / 60, cpu: 0, t: 0 };
// lower the resolution a little (never below 80%) when the GPU can't keep up; can be turned off
let autoRes = localStorage.getItem('wirecrash.autoRes') !== '0';
const renderList = [];
function adaptRes(gap, cpu) {
  if (!autoRes) { if (renderer.resScale < 1) renderer.setResScale(1); return; }
  if (gap > 0.1) return; // tab was hidden, or a hitch
  res.gap += (gap - res.gap) * 0.05;
  res.cpu += (cpu - res.cpu) * 0.05;
  res.t += gap;
  if (res.t < 1.5) return;
  const k = renderer.resScale;
  if (res.gap > 1 / 40 && res.cpu < res.gap * 0.6 && k > 0.8) { renderer.setResScale(Math.max(0.8, k * 0.92)); res.t = 0; }
  else if (res.gap < 1 / 52 && k < 1 && res.t > 3) { renderer.setResScale(k * 1.1); res.t = 0; }
}

// frame pacing: when frames come unevenly (a busy map, the GPU behind), step the game by a smoothed frame
// time so motion stays even on screen. What that takes or gives is paid back over the next few frames,
// so the game never drifts from the clock; a real hitch (much longer than usual) is stepped at once.
const pace = { dt: 1 / 60, debt: 0 };
function paced(raw) {
  if (raw > pace.dt * 2.5 || raw < pace.dt * 0.3) { pace.debt = 0; return raw; }
  pace.dt += (raw - pace.dt) * 0.12;
  pace.debt += raw - pace.dt;
  const pay = Math.max(-pace.dt * 0.5, Math.min(pace.dt * 0.5, pace.debt * 0.25));
  pace.debt -= pay;
  return pace.dt + pay;
}

function frame(now) {
  const t0 = performance.now();
  adaptRes((now - last) / 1000, res.lastCpu || 0);
  const real = paced(Math.min(MAX_FRAME, (now - last) / 1000));
  last = now;
  pollPad(real);
  if (!S.paused && S.started) {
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
  // (one list kept between frames rather than a new one each time)
  let drawList = S.cars;
  if (!S.started) { renderList.length = 0; renderList.push(S.player); drawList = renderList; }
  else if (S.city && S.city.traffic) { renderList.length = 0; for (const c of S.cars) renderList.push(c); S.city.traffic.addDormant(renderList); drawList = renderList; }
  renderer.draw(S.world, drawList, S.particles, { player: S.player, fx: S.fx });
  updateHUD(real);
  updateLabels();
  const p = S.player;
  sound.engine(p.fold > 0.6 ? Math.max(p.speedAbs, 14) : p.speed, p.boosting ? 1 : p.fold > 0.6 ? 0.5 + 0.5 * Math.abs(p.ctrl.lift || 0) : p.ctrl.throttle, timeScale());
  res.lastCpu = (performance.now() - t0) / 1000;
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

// turning radius (persists): higher values allow sharper steering
const turnRadiusEl = $('turn-radius');
const savedTurnRadius = parseInt(localStorage.getItem('wirecrash.turnRadius'), 10);
if (!isNaN(savedTurnRadius)) TURN_RADIUS.value = Math.max(+turnRadiusEl.min, Math.min(+turnRadiusEl.max, savedTurnRadius));
turnRadiusEl.value = String(TURN_RADIUS.value);
$('turnradiusval').textContent = `${TURN_RADIUS.value}%`;
turnRadiusEl.addEventListener('input', () => {
  TURN_RADIUS.value = parseInt(turnRadiusEl.value, 10);
  $('turnradiusval').textContent = `${turnRadiusEl.value}%`;
  localStorage.setItem('wirecrash.turnRadius', turnRadiusEl.value);
});
turnRadiusEl.addEventListener('change', () => turnRadiusEl.blur());
turnRadiusEl.addEventListener('pointerup', () => turnRadiusEl.blur());

// alternate keyboard layout: Control replaces Space as the drift/brake key
const altControlsEl = $('alt-controls');
function updateAlternateControlsUI() {
  altControlsEl.setAttribute('aria-checked', String(alternateControls));
  altControlsEl.classList.toggle('on', alternateControls);
  $('drift-key').textContent = alternateControls ? 'CTRL' : 'SPACE';
  $('drift-help').textContent = alternateControls ? 'drift / brake (Space disabled)' : 'handbrake / drift';
}
altControlsEl.addEventListener('click', () => {
  alternateControls = !alternateControls;
  localStorage.setItem('wirecrash.altControls', alternateControls ? '1' : '0');
  keys.delete('hand'); // don't leave a drift stuck on while changing layouts
  updateAlternateControlsUI();
  altControlsEl.blur();
});
updateAlternateControlsUI();
let crashDetection = localStorage.getItem('wirecrash.crashDetection') !== '0';
const crashDetectionEl = $('crash-detection');
const updateCrashDetectionUI = () => { crashDetectionEl.setAttribute('aria-checked', String(crashDetection)); crashDetectionEl.classList.toggle('on', crashDetection); };
crashDetectionEl.addEventListener('click', () => {
  crashDetection = !crashDetection;
  localStorage.setItem('wirecrash.crashDetection', crashDetection ? '1' : '0');
  if (!crashDetection) { S.impact = null; $('toast').classList.remove('show'); }
  updateCrashDetectionUI();
  crashDetectionEl.blur();
});
updateCrashDetectionUI();
const autoResEl = $('auto-res');
const updateAutoResUI = () => { autoResEl.setAttribute('aria-checked', String(autoRes)); autoResEl.classList.toggle('on', autoRes); };
autoResEl.addEventListener('click', () => {
  autoRes = !autoRes;
  localStorage.setItem('wirecrash.autoRes', autoRes ? '1' : '0');
  updateAutoResUI();
  autoResEl.blur();
});
updateAutoResUI();
// city optimisation (persists): the city drawn in tiles, with a shorter draw distance (for slower devices)
const cityOptEl = $('city-opt');
let cityOpt = localStorage.getItem('wirecrash.cityOpt') === '1';
const applyCityOpt = () => { renderer.setCityOpt(cityOpt); cityOptEl.setAttribute('aria-checked', String(cityOpt)); cityOptEl.classList.toggle('on', cityOpt); };
cityOptEl.addEventListener('click', () => {
  cityOpt = !cityOpt;
  localStorage.setItem('wirecrash.cityOpt', cityOpt ? '1' : '0');
  applyCityOpt();
  cityOptEl.blur();
});
applyCityOpt();
// shadow quality (persists): high, low or off
const shadowsEl = $('shadows');
let shadowQ = localStorage.getItem('wirecrash.shadows') || 'high';
const applyShadows = () => {
  renderer.setShadows(shadowQ);
  for (const b of shadowsEl.querySelectorAll('button')) b.classList.toggle('on', b.dataset.q === shadowQ);
};
shadowsEl.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  shadowQ = b.dataset.q; localStorage.setItem('wirecrash.shadows', shadowQ); applyShadows(); b.blur();
});
applyShadows();
// every past version, playable (opens in a new tab so this game keeps running)
$('versionsbtn').addEventListener('click', (e) => { window.open('versions.html', '_blank', 'noopener'); e.currentTarget.blur(); });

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

// player car colour picker (persists; single player; online uses the room slot colour)
function pickColor(c) {
  pickedColor = c;
  PLAYER.color = c;
  localStorage.setItem('wirecrash.color', c);
  document.querySelectorAll('#colors button').forEach((b) => b.classList.toggle('on', b.dataset.color === c));
  rebuild();
}
for (const c of CAR_COLORS) {
  const b = document.createElement('button');
  b.dataset.color = c;
  b.style.background = c;
  b.title = c;
  b.setAttribute('aria-label', `Paint ${c}`);
  b.addEventListener('click', () => { start(); pickColor(c); b.blur(); });
  $('colors').appendChild(b);
}
document.querySelectorAll('#colors button').forEach((b) => b.classList.toggle('on', b.dataset.color === pickedColor));

// ---------------- online ----------------
const params = new URLSearchParams(location.search);
const LOCAL_NET = params.get('net') === 'local'; // same-browser test transport
const mpEl = $('mp');
$('mpname').value = localStorage.getItem('wirecrash.name') || '';
function toggleMp(show = !mpEl.classList.contains('show')) {
  mpEl.classList.toggle('show', show);
  if (show) { $('settings').classList.remove('show'); toggleMap(false); updateMpUI(); }
}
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

load(0);
requestAnimationFrame(frame);

// debug/test hook
window.__wirecrash = { S, load, keys, renderer, tick, goOnline, leaveOnline, choose, build: BUILD };
console.info('WireCrash build', BUILD);
