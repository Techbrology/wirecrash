// Wireframe renderer: hand-rolled perspective projection onto a 2D canvas.

function hexToRgb(h) {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

const DAMAGE_LEVELS = 6;
const HOT = hexToRgb('#ff3b2f');
const FLASH = [255, 255, 255];

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.fov = (60 * Math.PI) / 180;
    this.cam = { x: 0, y: 5, z: -10, tx: 0, ty: 0, tz: 0 };
    this.shake = 0;
    this.palettes = new Map();
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.w = innerWidth; this.h = innerHeight;
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
  }

  palette(hex) {
    let p = this.palettes.get(hex);
    if (!p) {
      const base = hexToRgb(hex);
      p = [];
      for (let i = 0; i < DAMAGE_LEVELS; i++) p.push(mix(base, HOT, i / (DAMAGE_LEVELS - 1)));
      p.push(mix(base, FLASH, 0.75));
      p.base = base;
      this.palettes.set(hex, p);
    }
    return p;
  }

  setupCamera() {
    const c = this.cam;
    let px = c.x, py = c.y, pz = c.z;
    if (this.shake > 0.001) {
      px += (Math.random() - 0.5) * this.shake;
      py += (Math.random() - 0.5) * this.shake;
      pz += (Math.random() - 0.5) * this.shake;
    }
    let fx = c.tx - px, fy = c.ty - py, fz = c.tz - pz;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    // right = f x up(0,1,0)
    let rx = -fz, ry = 0, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    // up = r x f
    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    this.P = { px, py, pz, fx, fy, fz, rx, ry, rz, ux, uy, uz };
    this.F = (this.h * this.dpr) / 2 / Math.tan(this.fov / 2);
    this.cx = (this.w * this.dpr) / 2; this.cy = (this.h * this.dpr) / 2;
  }

  // world -> camera space
  toCam(x, y, z, out) {
    const P = this.P;
    const dx = x - P.px, dy = y - P.py, dz = z - P.pz;
    out[0] = dx * P.rx + dy * P.ry + dz * P.rz;
    out[1] = dx * P.ux + dy * P.uy + dz * P.uz;
    out[2] = dx * P.fx + dy * P.fy + dz * P.fz;
    return out;
  }

  project(x, y, z) {
    const a = this.toCam(x, y, z, [0, 0, 0]);
    if (a[2] < 0.15) return null;
    return [this.cx + (a[0] / a[2]) * this.F, this.cy - (a[1] / a[2]) * this.F, a[2]];
  }

  // add a clipped 3D segment to a Path2D
  seg(path, ax, ay, az, bx, by, bz) {
    const A = this._A || (this._A = [0, 0, 0]), B = this._B || (this._B = [0, 0, 0]);
    this.toCam(ax, ay, az, A); this.toCam(bx, by, bz, B);
    const near = 0.15;
    if (A[2] < near && B[2] < near) return;
    if (A[2] < near) {
      const t = (near - A[2]) / (B[2] - A[2]);
      A[0] += (B[0] - A[0]) * t; A[1] += (B[1] - A[1]) * t; A[2] = near;
    } else if (B[2] < near) {
      const t = (near - B[2]) / (A[2] - B[2]);
      B[0] += (A[0] - B[0]) * t; B[1] += (A[1] - B[1]) * t; B[2] = near;
    }
    const F = this.F;
    path.moveTo(this.cx + (A[0] / A[2]) * F, this.cy - (A[1] / A[2]) * F);
    path.lineTo(this.cx + (B[0] / B[2]) * F, this.cy - (B[1] / B[2]) * F);
  }

  draw(world, cars, particles, opts = {}) {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height, dpr = this.dpr;
    this.setupCamera();

    // sky / backdrop
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#03040a');
    g.addColorStop(0.5, '#070b1c');
    g.addColorStop(1, '#0b1026');
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // horizon glow
    const hz = this.project(this.P.px + this.P.fx * 1000, 0, this.P.pz + this.P.fz * 1000);
    if (hz) {
      const hg = ctx.createLinearGradient(0, hz[1] - 120 * dpr, 0, hz[1] + 40 * dpr);
      hg.addColorStop(0, 'rgba(60,90,255,0)');
      hg.addColorStop(0.75, 'rgba(70,110,255,0.10)');
      hg.addColorStop(1, 'rgba(70,110,255,0)');
      ctx.fillStyle = hg;
      ctx.fillRect(0, hz[1] - 120 * dpr, W, 160 * dpr);
    }

    this.drawGrid();
    this.drawShadows(cars);
    this.drawStatics(world);

    ctx.globalCompositeOperation = 'lighter';
    for (const car of cars) this.drawCar(car, opts.player === car);
    this.drawParticles(particles);
    ctx.globalCompositeOperation = 'source-over';
  }

  drawGrid() {
    const ctx = this.ctx, P = this.P, dpr = this.dpr;
    const step = 5, seg = 10, range = 130;
    const ox = Math.round(this.cam.tx / step) * step, oz = Math.round(this.cam.tz / step) * step;
    const buckets = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const alphas = [0.32, 0.18, 0.09, 0.04];
    const cx = P.px, cz = P.pz;
    const bucketOf = (x, z) => {
      const d = Math.hypot(x - cx, z - cz);
      return d < 30 ? 0 : d < 60 ? 1 : d < 100 ? 2 : d < 150 ? 3 : -1;
    };
    for (let i = -range; i <= range; i += step) {
      for (let j = -range; j < range; j += seg) {
        // line parallel to z at x = ox+i
        let x = ox + i, z = oz + j;
        let b = bucketOf(x, z + seg / 2);
        if (b >= 0) this.seg(buckets[b], x, 0, z, x, 0, z + seg);
        // line parallel to x at z = oz+i
        x = ox + j; z = oz + i;
        b = bucketOf(x + seg / 2, z);
        if (b >= 0) this.seg(buckets[b], x, 0, z, x + seg, 0, z);
      }
    }
    ctx.lineWidth = 1 * dpr;
    for (let k = 0; k < 4; k++) {
      ctx.strokeStyle = `rgba(80,120,255,${alphas[k]})`;
      ctx.stroke(buckets[k]);
    }
  }

  drawShadows(cars) {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    for (const car of cars) {
      const pts = [];
      for (const n of car.shadowNodes) {
        const p = this.project(n.x, 0.02, n.z);
        if (!p) { pts.length = 0; break; }
        pts.push(p);
      }
      if (pts.length !== 4) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fill();
    }
  }

  drawStatics(world) {
    const ctx = this.ctx, dpr = this.dpr;
    const edges = new Path2D(), stripes = new Path2D();
    for (const c of world.convexes) {
      const d = Math.hypot(c.cx - this.P.px, c.cz - this.P.pz);
      if (d - c.rad > 260) continue;
      for (const [i, j] of c.edges) {
        const a = c.verts[i], b = c.verts[j];
        this.seg(edges, a[0], a[1], a[2], b[0], b[1], b[2]);
      }
      if (c.stripes) for (const [a, b] of c.stripes) this.seg(stripes, a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    ctx.lineWidth = 4 * dpr; ctx.strokeStyle = 'rgba(150,170,255,0.07)'; ctx.stroke(edges);
    ctx.lineWidth = 1.4 * dpr; ctx.strokeStyle = 'rgba(170,190,255,0.75)'; ctx.stroke(edges);
    ctx.lineWidth = 1 * dpr; ctx.strokeStyle = 'rgba(255,200,80,0.45)'; ctx.stroke(stripes);
  }

  drawCar(car, isPlayer) {
    const ctx = this.ctx, dpr = this.dpr;
    const pal = this.palette(car.color);
    const paths = [];
    for (let i = 0; i <= DAMAGE_LEVELS; i++) paths.push(new Path2D());
    const inner = new Path2D();
    for (const b of car.body.beams) {
      if (b.broken) continue;
      const A = b.a, B = b.b;
      if (b.internal) { if (!A.wheel && !B.wheel) this.seg(inner, A.x, A.y, A.z, B.x, B.y, B.z); continue; }
      let lvl = Math.min(DAMAGE_LEVELS - 1, Math.round(Math.abs(b.rest / b.rest0 - 1) * 14));
      if (Math.abs(b.strain) > 0.03) lvl = DAMAGE_LEVELS;
      this.seg(paths[lvl], A.x, A.y, A.z, B.x, B.y, B.z);
    }
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = rgba(pal.base, 0.16);
    ctx.stroke(inner);
    for (let i = 0; i <= DAMAGE_LEVELS; i++) {
      ctx.strokeStyle = rgba(pal[i], 0.13);
      ctx.lineWidth = 5 * dpr;
      ctx.stroke(paths[i]);
      ctx.strokeStyle = rgba(pal[i], 0.95);
      ctx.lineWidth = (isPlayer ? 1.6 : 1.3) * dpr;
      ctx.stroke(paths[i]);
    }
    // wheels
    const wp = new Path2D();
    const f = car.f, r = car.r, u = car.u;
    for (const w of car.wheels) {
      const n = w.node;
      const ang = w.front && n.links > 0 ? car.steerAngle : 0;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const hx = f.x * ca - r.x * sa, hy = f.y * ca - r.y * sa, hz = f.z * ca - r.z * sa;
      const R = n.r, N = 12;
      let prev = null;
      for (let i = 0; i <= N; i++) {
        const t = (i / N) * Math.PI * 2;
        const c = Math.cos(t) * R, s = Math.sin(t) * R;
        const p = [n.x + hx * c + u.x * s, n.y + hy * c + u.y * s, n.z + hz * c + u.z * s];
        if (prev) this.seg(wp, prev[0], prev[1], prev[2], p[0], p[1], p[2]);
        prev = p;
      }
      for (const off of [0, Math.PI / 2]) {
        const t = w.spin + off;
        const c = Math.cos(t) * R, s = Math.sin(t) * R;
        this.seg(wp, n.x - hx * c - u.x * s, n.y - hy * c - u.y * s, n.z - hz * c - u.z * s,
                     n.x + hx * c + u.x * s, n.y + hy * c + u.y * s, n.z + hz * c + u.z * s);
      }
    }
    ctx.strokeStyle = rgba(mix(pal.base, [255, 255, 255], 0.5), 0.8);
    ctx.lineWidth = 1.2 * dpr;
    ctx.stroke(wp);
  }

  drawParticles(particles) {
    const ctx = this.ctx, dpr = this.dpr;
    const hot = new Path2D(), warm = new Path2D();
    for (const p of particles) {
      const k = 0.025;
      this.seg(p.life > 0.25 ? hot : warm, p.x, p.y, p.z, p.x - p.vx * k, p.y - p.vy * k, p.z - p.vz * k);
    }
    ctx.lineWidth = 1.6 * dpr;
    ctx.strokeStyle = 'rgba(255,240,180,0.95)'; ctx.stroke(hot);
    ctx.strokeStyle = 'rgba(255,140,40,0.8)'; ctx.stroke(warm);
  }
}
