# WIRECRASH

A browser soft-body car crash sandbox, drawn entirely in glowing wireframe.

Every car is a truss of 38 nodes and ~250 beams. Beams that are overloaded bend **permanently** (plastic deformation) and beams stretched too far **snap**, so cars crumple, fold and shed wheels the harder you hit things.

No build step, no dependencies — plain ES modules and a 2D canvas.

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
- **Car-vs-car** collision is sphere-vs-sphere between nodes of different bodies, broad-phased by bounding boxes.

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
src/render.js     perspective wireframe renderer
src/audio.js      procedural engine + crash sounds (WebAudio)
src/main.js       input, camera, HUD, game loop
```
