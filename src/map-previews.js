// Top-down map cards for the scenario picker. The preview is built from the
// same static geometry as the game, but with a client-style build so no AI or
// parked-car physics is created just to draw a thumbnail.
import { World } from './physics.js';
import { SCENARIOS } from './scenarios.js';

const previewMp = { role: 'client', slot: 0, nPlayers: 1, gridBase: 0, humans: () => [] };
const scenes = new Map();

// These arenas have a boundary rather than a road path. Keeping the useful
// play area in the crop avoids shrinking the interesting bits to a dot.
const ARENA_BOUNDS = {
  proving: [-65, 120, -45, 185],
  wall: [-35, 35, -65, 150],
  headon: [-35, 35, -85, 135],
  ramp: [-45, 45, -130, 150],
  derby: [-48, 48, -48, 48],
  city: [-172, 172, -172, 172],
  citylite: [-172, 172, -172, 172],
  cityclassic: [-178, 178, -178, 178],
};

function sceneFor(index) {
  if (scenes.has(index)) return scenes.get(index);
  const world = new World();
  const result = SCENARIOS[index].build(world, previewMp);
  const player = result.player;
  const scene = {
    key: SCENARIOS[index].key,
    convexes: world.convexes,
    path: result.race?.path || world.road || null,
    player: player ? {
      x: player.pos.x, z: player.pos.z,
      yaw: Math.atan2(player.f.x, player.f.z),
    } : null,
  };
  // Keep only geometry and plain coordinates, not the temporary World/car
  // graphs. Opening and closing MAP repeatedly will not retain ten worlds.
  scenes.set(index, scene);
  return scene;
}

function boundsFor(scene) {
  if (scene.path) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of scene.path.pts) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    }
    const pad = Math.max(10, (scene.path.width || 16) * 0.65);
    return { x0: x0 - pad, x1: x1 + pad, z0: z0 - pad, z1: z1 + pad };
  }
  const b = ARENA_BOUNDS[scene.key] || [-50, 50, -50, 50];
  return { x0: b[0], x1: b[1], z0: b[2], z1: b[3] };
}

function transformFor(canvas, bounds, road) {
  const W = canvas.width || 480, H = canvas.height || 270, pad = 22;
  const xSpan = bounds.x1 - bounds.x0, zSpan = bounds.z1 - bounds.z0;
  // Long point-to-point roads read better horizontally on a landscape card.
  const rotate = road ? !!road.open : zSpan > xSpan * 1.25;
  const sx = rotate ? zSpan : xSpan, sy = rotate ? xSpan : zSpan;
  const k = Math.min((W - pad * 2) / Math.max(1, sx), (H - pad * 2) / Math.max(1, sy));
  const cx = (bounds.x0 + bounds.x1) / 2, cz = (bounds.z0 + bounds.z1) / 2;
  const xf = rotate
    ? (x, z) => [W / 2 - (z - cz) * k, H / 2 - (x - cx) * k]
    : (x, z) => [W / 2 - (x - cx) * k, H / 2 - (z - cz) * k];
  return { W, H, k, xf, rotate };
}

function path(g, pts, xf, close = false) {
  g.beginPath();
  pts.forEach((p, i) => {
    const px = Array.isArray(p) ? p[0] : p.x, pz = Array.isArray(p) ? p[1] : p.z;
    const [x, y] = xf(px, pz);
    if (i) g.lineTo(x, y); else g.moveTo(x, y);
  });
  if (close) g.closePath();
}

function strokePath(g, pts, xf, width, color, close = false, dash = null) {
  path(g, pts, xf, close);
  g.strokeStyle = color;
  g.lineWidth = Math.max(0.5, width);
  g.lineJoin = 'round'; g.lineCap = 'round';
  if (dash && g.setLineDash) g.setLineDash(dash); else if (g.setLineDash) g.setLineDash([]);
  g.stroke();
  if (g.setLineDash) g.setLineDash([]);
}

function background(g, W, H) {
  g.fillStyle = '#080e19'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(92, 137, 190, 0.10)'; g.lineWidth = 1;
  g.beginPath();
  for (let x = 0; x <= W; x += 32) { g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, H); }
  for (let y = 0; y <= H; y += 32) { g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); }
  g.stroke();
  g.strokeStyle = 'rgba(56, 246, 255, 0.22)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, 2); g.lineTo(W, 2); g.stroke();
}

// Andrew's monotone chain, used only for the small x/z footprint of a convex.
function hull(verts) {
  const pts = verts.map((v) => ({ x: v[0], z: v[2] }))
    .sort((a, b) => a.x - b.x || a.z - b.z);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

function isBoundary(cv, key) {
  if (key === 'derby') return Math.abs(cv.cx) > 40 || Math.abs(cv.cz) > 40;
  // The square arenas use four very long, thin boundary boxes.
  return cv.kind === 'block' && cv.rad > 150;
}

function drawBoundaries(g, scene, xf, k) {
  if (scene.path) return;
  g.strokeStyle = 'rgba(137, 164, 193, 0.42)';
  g.lineWidth = Math.max(1, Math.min(2, k * 0.18));
  for (const cv of scene.convexes) {
    if (!isBoundary(cv, scene.key)) continue;
    const h = hull(cv.verts);
    if (h.length < 3) continue;
    path(g, h, xf, true); g.stroke();
  }
}

function drawStatic(g, scene, xf, k) {
  const road = !!scene.path;
  const colors = {
    ramp: '#b96b36', hazard: '#d64b38', pillar: '#778598', block: '#536274',
    barrierA: '#9aa8b5', barrierB: '#c87562', hill: '#263440', road: '#1b2834',
    sidewalk: '#26323f', building: '#5f7288', fountain: '#4d7fa6', concrete: '#6c7888', canopy: '#8d9aa8', dirt: '#6b5641',
  };
  const shapes = scene.convexes
    .filter((cv) => !isBoundary(cv, scene.key))
    .filter((cv) => !road || ['ramp', 'hazard', 'pillar', 'block'].includes(cv.kind))
    .sort((a, b) => b.rad - a.rad);
  for (const cv of shapes) {
    const h = hull(cv.verts);
    if (h.length < 3) continue;
    path(g, h, xf, true);
    g.fillStyle = colors[cv.kind] || '#536274';
    g.globalAlpha = cv.kind === 'block' || cv.kind === 'building' ? 0.72 : 0.9;
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = cv.kind === 'ramp' ? '#f1a45e' : cv.kind === 'hazard' ? '#ff8a68' : '#a5b4c4';
    g.lineWidth = Math.max(0.6, Math.min(1.5, k * 0.12));
    g.stroke();
  }
}

function drawRoad(g, scene, xf, k) {
  const p = scene.path, pts = p.pts, width = p.width || 16, open = !!p.open;
  strokePath(g, pts, xf, (width + 3) * k, '#46525e', !open);
  strokePath(g, pts, xf, width * k, '#1a2632', !open);
  strokePath(g, pts, xf, Math.max(1, k * 0.16), 'rgba(191, 211, 222, 0.42)', !open, [7, 9]);
  if (p.walls) {
    for (const wall of p.walls) strokePath(g, wall.pts, xf, Math.max(1.4, k * 0.55), '#a1adb7', true);
  } else {
    for (const side of [-1, 1]) {
      const edge = pts.map((q) => ({ x: q.x + q.nx * side * (width / 2 + 0.35), z: q.z + q.nz * side * (width / 2 + 0.35) }));
      strokePath(g, edge, xf, Math.max(1.2, k * 0.35), '#9aa8b4', false);
    }
  }
}

function drawStartFinish(g, scene, xf, k) {
  const p = scene.path, pts = p.pts, width = p.width || 16;
  const marks = p.open ? [[p.start, '#38f6ff'], [p.finish, '#ffffff']] : [[0, '#ffffff']];
  for (const [index, color] of marks) {
    const q = pts[index]; if (!q) continue;
    const a = { x: q.x + q.nx * width / 2, z: q.z + q.nz * width / 2 };
    const b = { x: q.x - q.nx * width / 2, z: q.z - q.nz * width / 2 };
    strokePath(g, [a, b], xf, Math.max(2, k * 0.55), color, false);
  }
}

// Small top-down car markers make the collision courses and parked-car layouts
// legible even though the preview build intentionally omits dynamic cars.
function actorsFor(key) {
  if (key === 'headon') return [{ x: 0, z: 110, yaw: Math.PI, color: '#ff5b4d' }];
  if (key === 'derby') return [
    { x: -32, z: 32, yaw: 2.4, color: '#ff5b4d' }, { x: 32, z: 32, yaw: -2.4, color: '#ffb13d' },
    { x: -32, z: -10, yaw: 1.6, color: '#9d72ff' }, { x: 32, z: -10, yaw: -1.6, color: '#55d98a' },
  ];
  if (key === 'proving') return [
    ...[0, 1, 2, 3].map((i) => ({ x: -7.5 + i * 5, z: 100, yaw: Math.PI / 2, color: '#9aa8b5' })),
    ...[0, 1, 2].map((i) => ({ x: 105, z: -30 + i * 5, yaw: Math.PI / 2 + 1.57, color: '#9aa8b5' })),
  ];
  if (key === 'ramp') return [
    ...[0, 1, 2, 3].map((i) => ({ x: -7.8 + i * 5.2, z: 118, yaw: Math.PI / 2, color: '#9aa8b5' })),
    ...[0, 1, 2].map((i) => ({ x: -5.2 + i * 5.2, z: 118, yaw: Math.PI / 2, color: '#c2ccd5' })),
    ...[0, 1, 2, 3].map((i) => ({ x: -7.8 + i * 5.2, z: 126, yaw: Math.PI / 2, color: '#9aa8b5' })),
  ];
  return [];
}

function carMarker(g, xf, car, player = false) {
  const [x, y] = xf(car.x, car.z);
  const [fx, fy] = xf(car.x + Math.sin(car.yaw) * 3, car.z + Math.cos(car.yaw) * 3);
  const r = player ? 5 : 3.5;
  g.strokeStyle = player ? '#38f6ff' : car.color || '#9aa8b5';
  g.lineWidth = player ? 2 : 1.2;
  g.beginPath(); g.moveTo(x, y); g.lineTo(fx, fy); g.stroke();
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = player ? '#38f6ff' : car.color || '#9aa8b5'; g.fill();
  if (player) { g.strokeStyle = '#ffffff'; g.lineWidth = 1.5; g.stroke(); }
}

export function drawMapPreview(canvas, index) {
  const g = canvas.getContext && canvas.getContext('2d');
  if (!g) return;
  const scene = sceneFor(index);
  const transform = transformFor(canvas, boundsFor(scene), scene.path);
  const { W, H, k, xf } = transform;
  background(g, W, H);
  if (scene.path) {
    drawRoad(g, scene, xf, k);
    drawStatic(g, scene, xf, k);
    drawStartFinish(g, scene, xf, k);
  } else {
    drawBoundaries(g, scene, xf, k);
    drawStatic(g, scene, xf, k);
  }
  for (const actor of actorsFor(scene.key)) carMarker(g, xf, actor);
  if (scene.player) carMarker(g, xf, scene.player, true);
}
