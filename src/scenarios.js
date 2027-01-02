import { boxConvex, wedgeConvex, prismConvex } from './physics.js';
import { Car, AIDriver } from './car.js';
import { MODELS, MODEL_NAMES, RACE_MODELS } from './models.js';
import { buildCircuit, buildDownhill, buildSlope, CIRCUIT, OVAL, COUNTRY } from './track.js';
import { Race, RaceDriver } from './race.js';
import { buildCity, TrafficDriver, HighwayDriver, CITY } from './city.js';
import { TrafficManager } from './traffic.js';
export { MODEL_NAMES };

export const COLORS = {
  ai: ['#d4232b', '#f0a01e', '#1f9e4a', '#7d45d0', '#e6e6e6', '#18a8b8', '#e0559a', '#2b2b30', '#9bc53d', '#c46a1b', '#f2d22e'],
  parked: ['#8b939c', '#c9c2b2', '#4f5a68', '#8c2f2f', '#2d3b55', '#d9d9d6', '#3f5f4a'],
};
export const PLAYER = { model: 'phoenix', color: '#1f6fff' };

let parkedN = 0;
const pickModel = (i) => MODELS[RACE_MODELS[((i % RACE_MODELS.length) + RACE_MODELS.length) % RACE_MODELS.length]];
// city traffic: anything, mostly the everyday cars, now and then a bus or a truck
// (no trucks, buses, mail van or compact in traffic: they're still in the car picker)
const NOT_TRAFFIC = new Set(['towtruck', 'servicetruck', 'firetruck', 'garbagetruck', 'pickup', 'postvan', 'compact', 'citybus', 'schoolbus']);
const TRAFFIC = MODEL_NAMES.filter((n) => !NOT_TRAFFIC.has(n));
const TRAFFIC_REAL = TRAFFIC.slice(TRAFFIC.indexOf('sedan'));
const pickTraffic = (i) => MODELS[Math.random() < 0.55 ? TRAFFIC_REAL[i % TRAFFIC_REAL.length] : TRAFFIC[i % TRAFFIC.length]];
const playerCar = (world, o = {}) => new Car(world, { color: PLAYER.color, model: MODELS[PLAYER.model], name: 'you', ...o });

function boundary(world, half, h = 1.6) {
  world.addConvex(boxConvex(0, h, half + 1, half + 2, h, 1));
  world.addConvex(boxConvex(0, h, -half - 1, half + 2, h, 1));
  world.addConvex(boxConvex(half + 1, h, 0, 1, h, half));
  world.addConvex(boxConvex(-half - 1, h, 0, 1, h, half));
}

const parked = (world, x, z, yaw, y = 0) => { const i = parkedN++; return new Car(world, { x, z, y, yaw, color: COLORS.parked[i % COLORS.parked.length], model: pickModel(i), parked: true, name: 'parked', detail: 'std' }); };

// multiplayer: `mp` is null offline, else { role: 'host' | 'client', slot, nPlayers, gridBase, humans() }.
// Only the host builds AI and parked cars (it sends them to everyone); each player builds their own car.
const hostsCars = (mp) => !mp || mp.role === 'host';
// start spot for player slot k: side by side in threes, rows 10 m apart, around a base spot
function slotSpot(base, k = 0) {
  const yaw = base.yaw || 0, c = Math.cos(yaw), s = Math.sin(yaw);
  const side = [0, 4.5, -4.5][k % 3], back = Math.floor(k / 3) * 10;
  return { x: (base.x || 0) + side * c - back * s, z: (base.z || 0) - side * s - back * c, yaw };
}
// the human car nearest to `car` (hunters chase whoever is closest)
function nearestHuman(mp, player, car) {
  const list = mp ? mp.humans() : [player];
  let best = null, bd = Infinity;
  for (const h of list) { const d = (h.pos.x - car.pos.x) ** 2 + (h.pos.z - car.pos.z) ** 2; if (d < bd) { bd = d; best = h; } }
  return best;
}

// grid slot k (0 = pole) behind the start line; `across` cars per row
function gridSpot(path, k, across = 2) {
  const pts = path.pts, n = pts.length;
  const row = Math.floor(k / across), col = k % across;
  const p = pts[(n - 3 - row * 3 + n) % n];
  const lat = across === 2 ? (col ? -3.6 : 3.6) : (1 - col) * (path.width / across + 0.4);
  return { x: p.x + p.nx * lat, z: p.z + p.nz * lat, yaw: Math.atan2(p.tx, p.tz) };
}

// a race on a closed track: the player starts at the back of the grid
function raceScenario({ key, name, blurb, track, width, rivals, laps, skill, across = 2 }) {
  return {
    key, name, blurb,
    build(world, mp = null) {
      const path = buildCircuit(world, track, width);
      // online: humans fill the back of the grid and the host's AI fills the rest
      const nAI = !mp ? rivals : mp.role === 'host' ? Math.max(0, rivals - (mp.nPlayers - 1)) : 0;
      const gridBase = !mp || mp.role === 'host' ? nAI : mp.gridBase ?? rivals;
      // big grids: AI cars keep the standard truss so Fine mode stays smooth
      const aiDetail = rivals > 5 ? { detail: 'std' } : {};
      const cars = [];
      for (let k = 0; k < nAI; k++) {
        const g = gridSpot(path, k, across);
        cars.push(new Car(world, { ...g, color: COLORS.ai[k % COLORS.ai.length], model: pickModel(k + 1), name: `rival ${k + 1}`, ...aiDetail }));
      }
      const player = playerCar(world, gridSpot(path, gridBase + (mp ? mp.slot : 0), across));
      const race = new Race(path, [...cars, player], { laps, player });
      const lanes = across === 2 ? [1.5, -1.5] : [width / 4, 0, -width / 4];
      const ais = cars.map((car, k) => new RaceDriver(car, race, {
        skill: skill[0] + (skill[1] - skill[0]) * (rivals > 1 ? k / (rivals - 1) : 0),
        lane: lanes[k % lanes.length],
      }));
      return { player, ais, race, goal: 'race', gridBase };
    },
  };
}

// point to point down the hill: grid on the start deck, rows 9 m apart
function downhillSpot(path, k, across = 3, gap = 5.2) {
  const row = Math.floor(k / across), col = k % across;
  const p = path.pts[Math.max(0, path.start - 2 - row * 3)];
  const lat = ((across - 1) / 2 - col) * gap;
  return { x: p.x + p.nx * lat, z: p.z + p.nz * lat, y: p.y + 0.15, yaw: Math.atan2(p.tx, p.tz) };
}

function downhillScenario({ key, name, blurb, rivals, build, across = 3, gap = 5.2, lanes = [3.5, 0, -3.5] }) {
  return {
    key, name, blurb,
    build(world, mp = null) {
      const path = build(world);
      const nAI = !mp ? rivals : mp.role === 'host' ? Math.max(0, rivals - (mp.nPlayers - 1)) : 0;
      const gridBase = !mp || mp.role === 'host' ? nAI : mp.gridBase ?? rivals;
      const cars = [];
      for (let k = 0; k < nAI; k++) {
        cars.push(new Car(world, { ...downhillSpot(path, k, across, gap), color: COLORS.ai[k % COLORS.ai.length], model: pickModel(k + 1), name: `rival ${k + 1}`, detail: 'std' }));
      }
      const player = playerCar(world, downhillSpot(path, gridBase + (mp ? mp.slot : 0), across, gap));
      const race = new Race(path, [...cars, player], { player });
      const ais = cars.map((car, k) => new RaceDriver(car, race, { skill: 0.85 + 0.12 * (k / Math.max(1, rivals - 1)), lane: lanes[k % lanes.length] }));
      return { player, ais, race, goal: 'race', gridBase };
    },
  };
}

export const SCENARIOS = [
  {
    key: 'proving',
    name: 'Proving Ground',
    blurb: 'Free roam. Ramps, walls, pillars and a row of parked cars.',
    build(world, mp = null) {
      boundary(world, 200);
      const host = hostsCars(mp);
      // main ramp straight ahead, then a line of parked cars
      world.addConvex(wedgeConvex(0, 45, 7, 16, 3.2));
      if (host) for (let i = 0; i < 4; i++) parked(world, -7.5 + i * 5, 100, Math.PI / 2);
      // concrete block on the left
      world.addConvex(boxConvex(34, 1.5, 60, 9, 1.5, 1.2));
      world.addConvex(boxConvex(34, 1.5, 90, 1.2, 1.5, 9, 0.5));
      // pillar field on the right
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) world.addConvex(prismConvex(-26 - i * 7, 40 + j * 7 + (i % 2) * 3.5, 0.6, 3.5, 8));
      // kicker ramp pointing back toward start
      world.addConvex(wedgeConvex(-40, 120, 6, 9, 2.2, Math.PI));
      // far wall
      world.addConvex(boxConvex(0, 2, 170, 25, 2, 1.5));
      // second ramp + landing pad of cars
      world.addConvex(wedgeConvex(60, -20, 6, 12, 2.6, Math.PI / 2));
      if (host) for (let i = 0; i < 3; i++) parked(world, 105, -30 + i * 5, Math.PI / 2 + 1.57);
      const player = playerCar(world, slotSpot({}, mp?.slot));
      return { player, ais: [], goal: 'Explore. Hit things.' };
    },
  },
  {
    key: 'wall',
    name: 'Wall Test',
    blurb: 'Three lanes, three barriers: flat wall, offset pillar, angled barrier.',
    build(world, mp = null) {
      boundary(world, 200);
      world.addConvex(boxConvex(0, 1.6, 130, 5, 1.6, 1.2));
      world.addConvex(prismConvex(14, 130, 0.55, 3.5, 10));
      world.addConvex(boxConvex(-15, 1.2, 128, 5, 1.2, 0.8, -0.55));
      // lane dividers (low curbs)
      for (const x of [7, -7.5]) for (let z = 10; z < 110; z += 12) world.addConvex(boxConvex(x, 0.12, z, 0.15, 0.12, 2));
      const player = playerCar(world, slotSpot({ z: -40 }, mp?.slot));
      return { player, ais: [], goal: 'Pick a lane. Floor it.' };
    },
  },
  {
    key: 'headon',
    name: 'Head-On',
    blurb: 'A rival is coming straight at you. Meet it.',
    build(world, mp = null) {
      boundary(world, 200);
      const player = playerCar(world, slotSpot({ z: -60 }, mp?.slot));
      if (!hostsCars(mp)) return { player, ais: [], goal: 'Head-on collision course.' };
      const rival = new Car(world, { color: COLORS.ai[0], model: pickModel(1), name: 'rival', z: 110, yaw: Math.PI });
      const ai = new AIDriver(rival, () => nearestHuman(mp, player, rival), { delay: 1.2, lead: 0.4 });
      return { player, ais: [ai], goal: 'Head-on collision course.' };
    },
  },
  {
    key: 'ramp',
    name: 'Mega Ramp',
    blurb: 'Launch off the mega ramp into a stack of cars.',
    build(world, mp = null) {
      boundary(world, 200);
      world.addConvex(wedgeConvex(0, 20, 9, 34, 7));
      // stacked cars
      if (hostsCars(mp)) {
        for (let i = 0; i < 4; i++) parked(world, -7.8 + i * 5.2, 118, Math.PI / 2);
        for (let i = 0; i < 3; i++) parked(world, -5.2 + i * 5.2, 118, Math.PI / 2, 1.8);
        for (let i = 0; i < 4; i++) parked(world, -7.8 + i * 5.2, 126, Math.PI / 2);
      }
      const player = playerCar(world, slotSpot({ z: -110 }, mp?.slot));
      return { player, ais: [], goal: 'Full throttle up the ramp.' };
    },
  },
  {
    key: 'derby',
    name: 'Derby Arena',
    blurb: 'Four hunters, one arena. Wreck them before they wreck you.',
    build(world, mp = null) {
      boundary(world, 42, 1.4);
      world.addConvex(prismConvex(0, 0, 3, 1.2, 6));
      const player = playerCar(world, slotSpot({ z: -30 }, mp?.slot));
      const spots = hostsCars(mp) ? [[-32, 32, 2.4], [32, 32, -2.4], [-32, -10, 1.6], [32, -10, -1.6]] : [];
      const ais = spots.map(([x, z, yaw], i) => {
        const car = new Car(world, { color: COLORS.ai[i], model: pickModel(i + 1), name: `hunter ${i + 1}`, x, z, yaw });
        return new AIDriver(car, () => nearestHuman(mp, player, car), { delay: 1.5 + i * 0.6, throttle: 0.85, lead: 0.7 });
      });
      return { player, ais, goal: 'derby' };
    },
  },
  raceScenario({
    key: 'race', name: 'Circuit Race', blurb: 'Three laps of a tight technical circuit against five rivals.',
    track: CIRCUIT, width: 16, rivals: 5, laps: 3, skill: [0.9, 1.0],
  }),
  raceScenario({
    key: 'oval', name: 'Oval Sprint', blurb: 'Easy: a wide, fast oval. Eight rivals, three abreast.',
    track: OVAL, width: 22, rivals: 8, laps: 3, skill: [0.8, 0.92], across: 3,
  }),
  raceScenario({
    key: 'country', name: 'Country Loop', blurb: 'Easy-medium: sweeping bends, eleven rivals, three laps.',
    track: COUNTRY, width: 20, rivals: 11, laps: 3, skill: [0.82, 0.95], across: 3,
  }),
  downhillScenario({
    key: 'downhill', name: 'Downhill Dash', rivals: 7, build: buildDownhill,
    blurb: 'Point to point down a mountain road. Dodge the blocks and pillars. Shift = jet boost.',
  }),
  downhillScenario({
    key: 'slope', name: 'Big Slope', rivals: 9, build: buildSlope, across: 5, gap: 7, lanes: [14, 7, 0, -7, -14],
    blurb: 'One wide, steady 850 m hillside. Pick your line around the blocks and pillars, hit the orange kickers. Shift = jet boost.',
  }),
  cityScenario({
    key: 'city',
    name: 'City',
    blurb: 'Free roam downtown: traffic and signals, a park, a parking lot, a construction site with a ramp deck, an elevated freeway all the way round with on- and off-ramps, and street furniture to flatten.',
  }),
  cityScenario({
    key: 'citylite', name: 'City (low detail)', lite: true,
    blurb: 'The same city and freeway, drawn simply for slower devices: plain buildings with no windows, simpler street furniture, less traffic.',
  }),
  cityScenario({
    key: 'cityclassic', name: 'City (no freeway)', outskirts: false,
    blurb: 'The city as it first was: downtown inside a ring of tall buildings, no freeway or outer roads. Traffic, signals and street furniture to flatten.',
  }),
];

// the city maps: the full city, a low-detail one and the one from before the freeway
function cityScenario({ key, name, blurb, lite = false, outskirts = true }) {
  return {
    key, name, blurb,
    build(world, mp = null) {
      const host = hostsCars(mp);
      const city = buildCity(world, { host, lite, outskirts });
      // you start on the street running north through the middle, the signals of downtown ahead
      const slot = mp ? mp.slot : 0;
      const start = { x: -CITY.LANES[slot % 2], z: -52 - Math.floor(slot / 2) * 9, yaw: 0 };
      const player = playerCar(world, start);
      if (host) {
        const spots = city.parkedSpots.slice().sort(() => Math.random() - 0.5).slice(0, 5);
        for (const sp of spots) parked(world, sp.x, sp.z, sp.yaw + (Math.random() < 0.5 ? Math.PI : 0), CITY.CURB + 0.05);
      }
      // traffic spread over the streets, none right on top of you. Offline the city is busy: lots of cars,
      // only the ones near you real (traffic.js). Online every traffic car is real, so fewer of them
      const ghosts = !mp;
      const few = lite ? 0.55 : 1;
      const nTraffic = !host ? 0 : ghosts ? Math.round(130 * few) : 12, nFreeway = !host || !outskirts ? 0 : ghosts ? Math.round(40 * few) : 4;
      const palette = COLORS.parked.concat(COLORS.ai);
      const traffic = (city.traffic = new TrafficManager(world, city, {
        ghosts,
        makeCar: (x, z, yaw, speed, model, color, y = 0) => new Car(world, { x, y, z, yaw, speed, color, model, name: 'traffic', detail: 'std' }),
        spawnSpot: (awayFrom, minDist) => {
          const inters = [...city.inters.values()];
          for (let tries = 0; tries < 300; tries++) {
            const A = inters[Math.floor(Math.random() * inters.length)];
            const ds = city.neighbors(A), d = ds[Math.floor(Math.random() * ds.length)];
            const s = 18 + Math.random() * (CITY.S - 40), lane = Math.random() < 0.5 ? 0 : 1;
            const sp = city.laneSpot(A, d, s, lane);
            if (awayFrom.some((p) => (p.x - sp.x) ** 2 + (p.z - sp.z) ** 2 < minDist * minDist)) continue;
            if (traffic.drivers.some((dr) => (dr.me.pos.x - sp.x) ** 2 + (dr.me.pos.z - sp.z) ** 2 < 12 * 12)) continue;
            if (world.bodies.some((b) => b.car && (b.car.pos.x - sp.x) ** 2 + (b.car.pos.z - sp.z) ** 2 < 12 * 12)) continue;
            return { ...sp, A, d, s, lane };
          }
          return null;
        },
      }));
      for (let k = 0; k < nTraffic; k++) {
        const sp = traffic.spawnSpot([player.pos], ghosts ? 45 : 30);
        if (!sp) break;
        const model = pickTraffic(k), color = palette[k % palette.length];
        const opts = { from: sp.A, dir: sp.d, s: sp.s + 6, lane: sp.lane, model, color, speed: 5 };
        const car = ghosts ? null : traffic.makeCarAt(sp.x, sp.z, sp.yaw, 6, model, color);
        traffic.add(new TrafficDriver(car, city, opts));
      }
      // and round the freeway
      for (let k = 0; k < nFreeway; k++) {
        const sp = city.hwySpot([player.pos], ghosts ? 60 : 40);
        if (!sp) break;
        const model = pickTraffic(nTraffic + k), color = palette[(nTraffic + k) % palette.length];
        const car = ghosts ? null : traffic.makeCarAt(sp.x, sp.z, sp.yaw, 14, model, color, sp.y);
        traffic.add(new HighwayDriver(car, city, { spot: sp, model, color, speed: 14 }));
      }
      const ais = traffic.drivers;
      return { player, ais, goal: 'city', city };
    },
  };
}
