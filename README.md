# WIRECRASH

A browser soft-body car crash sandbox.

Every car is a truss of ~40 nodes and ~260 springy beams, with a real car body **rigged** to it. Beams that are overloaded bend **permanently** (plastic deformation) and beams stretched too far **snap**, so the bodies crumple, fold and shed wheels the harder you hit things. Press **V** to see the truss inside (X-ray) or the bare wires.

No build step — plain ES modules, with three.js bundled in `vendor/`.

## Play

Open `index.html` through any static web server (ES modules don't load from `file://`):

```bash
python3 -m http.server 8000
```

then visit <http://localhost:8000>.

### Controls

| Key | Action |
| --- | --- |
| W A S D / arrows | drive (S/down brakes, then reverses) |
| Space | handbrake |
| R | reset scenario |
| 1 – 5 | pick scenario |
| T | slow motion |
| C | camera: chase / orbit / cinema |
| V | view: model / x-ray / wires |
| B | switch car (Sport, Hatchback, Coupe) |
| Mouse drag, wheel | orbit, zoom |
| G | toggle auto slow-mo on big impacts |
| M | mute |
| Softness slider | how squishy the cars are (saved between visits) |

Touch devices get on-screen buttons.

### Scenarios

1. **Proving Ground** – free roam with ramps, walls, pillars and parked cars
2. **Wall Test** – flat wall, pillar, and angled barrier lanes
3. **Head-On** – a rival car drives straight at you
4. **Mega Ramp** – launch into a stack of cars
5. **Derby Arena** – four AI hunters; wreck them before they wreck you

## How the physics works

`src/physics.js`

- **Verlet integration** at a fixed 720 Hz substep (the same in slow-mo, so crashes behave identically).
- **Beams** are damped springs (XPBD compliance). The **Softness** slider sets how springy they are: low = stiff truss, high = jelly. Each substep a beam's strain is checked:
  - past `yieldS`, its rest length flows toward the current length → permanent dents;
  - stretched past `breakS` of its original length → it breaks.
- **Static world** is the ground plane plus convex polyhedra (boxes, ramps, pillars) described by planes.
- **Car-vs-car** collision: joints collide with joints, and joints collide with the other car's surface wires (each wire is a capsule), so corners can't slip between wires. Contacts are inelastic, so cars crunch together instead of bouncing.

`src/models.js` — rigging

- A node lattice is fitted inside each body (width, hood/belt line, roofline are measured from the mesh).
- Each mesh vertex is bound to its 8 nearest nodes with moving-least-squares affine weights. The fit is linear in the node positions, so weights are computed once and each frame a vertex is just a weighted sum of nodes. The body follows every dent and twist of the truss.

`src/car.js`

- Four wheel nodes hang off the chassis on softer "suspension" beams.
- A simple tire model works on each wheel's cluster of nodes: it removes lateral slip and applies drive/brake force, limited by a friction circle (so you can slide and drift).
- If a wheel's beams all snap, that wheel stops driving.

## Files

```
index.html        UI + styles
src/physics.js    nodes, beams, world, colliders
src/car.js        car construction, tire model, AI driver
src/scenarios.js  the five levels
src/models.js     model loading, lattice fitting, skinning
src/render3d.js   three.js renderer (rigged bodies, wheels, wire overlay)
assets/cars.json  car meshes (converted from the CC0 pack below)
vendor/three/     three.js (MIT)
src/audio.js      procedural engine + crash sounds (WebAudio)
src/main.js       input, camera, HUD, game loop
```

## Credits

- Car models: [LOW POLY CAR 3D](https://opengameart.org/content/low-poly-car-3d) on OpenGameArt, **CC0** (public domain). Converted to `assets/cars.json`.
- Rendering: [three.js](https://threejs.org) r187, MIT license (`vendor/three/LICENSE`).
