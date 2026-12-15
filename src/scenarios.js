import { boxConvex, wedgeConvex, prismConvex } from './physics.js';
import { Car, AIDriver } from './car.js';

export const COLORS = {
  player: '#38f6ff',
  ai: ['#ff4fd8', '#ffb13d', '#8cff5a', '#b18cff', '#ff6b6b'],
  parked: '#7f95c4',
};

function boundary(world, half, h = 1.6) {
  world.addConvex(boxConvex(0, h, half + 1, half + 2, h, 1));
  world.addConvex(boxConvex(0, h, -half - 1, half + 2, h, 1));
  world.addConvex(boxConvex(half + 1, h, 0, 1, h, half));
  world.addConvex(boxConvex(-half - 1, h, 0, 1, h, half));
}

const parked = (world, x, z, yaw, y = 0) => new Car(world, { x, z, y, yaw, color: COLORS.parked, parked: true, name: 'parked' });

export const SCENARIOS = [
  {
    key: 'proving',
    name: 'Proving Ground',
    blurb: 'Free roam. Ramps, walls, pillars and a row of parked cars.',
    build(world) {
      boundary(world, 200);
      // main ramp straight ahead, then a line of parked cars
      world.addConvex(wedgeConvex(0, 45, 7, 16, 3.2));
      for (let i = 0; i < 4; i++) parked(world, -7.5 + i * 5, 100, Math.PI / 2);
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
      for (let i = 0; i < 3; i++) parked(world, 105, -30 + i * 5, Math.PI / 2 + 1.57);
      const player = new Car(world, { color: COLORS.player, name: 'you' });
      return { player, ais: [], goal: 'Explore. Hit things.' };
    },
  },
  {
    key: 'wall',
    name: 'Wall Test',
    blurb: 'Three lanes, three barriers: flat wall, offset pillar, angled barrier.',
    build(world) {
      boundary(world, 200);
      world.addConvex(boxConvex(0, 1.6, 130, 5, 1.6, 1.2));
      world.addConvex(prismConvex(14, 130, 0.55, 3.5, 10));
      world.addConvex(boxConvex(-15, 1.2, 128, 5, 1.2, 0.8, -0.55));
      // lane dividers (low curbs)
      for (const x of [7, -7.5]) for (let z = 10; z < 110; z += 12) world.addConvex(boxConvex(x, 0.12, z, 0.15, 0.12, 2));
      const player = new Car(world, { color: COLORS.player, name: 'you', z: -40 });
      return { player, ais: [], goal: 'Pick a lane. Floor it.' };
    },
  },
  {
    key: 'headon',
    name: 'Head-On',
    blurb: 'A rival is coming straight at you. Meet it.',
    build(world) {
      boundary(world, 200);
      const player = new Car(world, { color: COLORS.player, name: 'you', z: -60 });
      const rival = new Car(world, { color: COLORS.ai[0], name: 'rival', z: 110, yaw: Math.PI });
      const ai = new AIDriver(rival, () => player, { delay: 1.2, lead: 0.4 });
      return { player, ais: [ai], goal: 'Head-on collision course.' };
    },
  },
  {
    key: 'ramp',
    name: 'Mega Ramp',
    blurb: 'Launch off the mega ramp into a stack of cars.',
    build(world) {
      boundary(world, 200);
      world.addConvex(wedgeConvex(0, 20, 9, 34, 7));
      // stacked cars
      for (let i = 0; i < 4; i++) parked(world, -7.8 + i * 5.2, 118, Math.PI / 2);
      for (let i = 0; i < 3; i++) parked(world, -5.2 + i * 5.2, 118, Math.PI / 2, 2.3);
      for (let i = 0; i < 4; i++) parked(world, -7.8 + i * 5.2, 126, Math.PI / 2);
      const player = new Car(world, { color: COLORS.player, name: 'you', z: -110 });
      return { player, ais: [], goal: 'Full throttle up the ramp.' };
    },
  },
  {
    key: 'derby',
    name: 'Derby Arena',
    blurb: 'Four hunters, one arena. Wreck them before they wreck you.',
    build(world) {
      boundary(world, 42, 1.4);
      world.addConvex(prismConvex(0, 0, 3, 1.2, 6));
      const player = new Car(world, { color: COLORS.player, name: 'you', z: -30 });
      const spots = [[-32, 32, 2.4], [32, 32, -2.4], [-32, -10, 1.6], [32, -10, -1.6]];
      const ais = spots.map(([x, z, yaw], i) => {
        const car = new Car(world, { color: COLORS.ai[i], name: `hunter ${i + 1}`, x, z, yaw });
        return new AIDriver(car, () => player, { delay: 1.5 + i * 0.6, throttle: 0.85, lead: 0.7 });
      });
      return { player, ais, goal: 'derby' };
    },
  },
];
