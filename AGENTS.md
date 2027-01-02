# Notes for AI agents working on WIRECRASH

WIRECRASH is a browser soft-body car crash game. Every car is a truss of nodes and beams
(Verlet + XPBD at 720 Hz) wrapped in a skinned 3D model. It is plain ES modules plus three.js,
with **no build step**: edit a file, reload the page.

- **Run it:** `python3 -m http.server 8000` in the repo root, then open http://localhost:8000.
  ES modules don't load from `file://`.
- **Live site:** GitHub Pages serves `main` at https://techbrology.com/wirecrash/. The owner
  pushes straight to `main`, with no pull requests. Pages takes a minute or two to update,
  and browsers cache files for 10 minutes, so hard-refresh (Ctrl+Shift+R) to check a change.
- **Older versions:** `versions.html` lists every commit with a link that runs it.
- **The file map** is in README.md under "Files".

## Units and axes

- **Units:** metres, seconds, kilograms.
- **Axes:** `y` is up and the ground is `y = 0`.
- **Headings:** a heading `yaw` points along `(sin yaw, cos yaw)` in `(x, z)`, so `yaw = 0`
  faces `+z` (north on the city map).
- **Car-local frame:** `x` is left, `y` is up and `z` is forward. `car.f`, `car.r` and
  `car.u` are its forward, right and up vectors in the world.

## Working on the city map (`src/city.js`)

`buildCity(world, { seed, host })` builds everything once:
- **Streets:** a 5 × 5 grid of intersections, 75 m apart (`CITY.S`), from −150 to 150 on
  both axes. Streets are 14 m curb to curb with 4 m sidewalks.
- **Blocks:** the 4 × 4 blocks between the streets (the `BLOCKS` table), each one of
  downtown, midrise, houses, park, parking, gas or construction.
- **The edge:** a ring of tall buildings around the outside, with an opening at the middle street
  of each side.
- **The outskirts** (`buildOutskirts()`): two more ring roads on grid lines 3 and 4 (225 m and
  300 m out), four connector streets, and an elevated freeway ring between them with a diamond
  interchange on each side. Its comment lists what sits how far out. Use it as the example for
  adding a new area.

Options: `outskirts: false` builds the city as it was before the freeway (used by the
"City (no freeway)" map), and `lite: true` is the low-detail city (no windows, fewer small
props; the "City (low detail)" map). All three city maps are `cityScenario()` in
`src/scenarios.js`. A change to the city shows up in all three unless it's in
`buildOutskirts()`.

The player starts at `(-1.75, -52)` facing north, up the middle street (`x = 0`).
`src/cityview.js` draws the result. Collision comes from what `buildCity` adds to the world.

### Rule 1: don't disturb the random sequence

The city comes from one seeded random generator (`rnd`, from `mulberry(seed)`). Every
building size, colour, tree and lamp depends on how many random numbers were drawn before
it. **If you add a single `rnd()` call, or remove one, in the middle of the existing code,
every later building and prop changes.**

- **New areas:** put them in their own function with their own generator, as
  `buildHighway()` does with `mulberry(seed + 101)`, and call it after the existing code.
- **Removing or moving something:** keep the `rnd()` and `pick()` calls that made it. For
  example, the edge loop still computes the colour of the building it skips at the north
  gap.
- **Checking:** build the old and new city in node and compare `city.buildings` (see
  "Testing" below). Only what you meant to change should differ.

### Rule 2: where two solid pieces meet, mark the joining faces as seams

(This also covers railings laid end to end, and ramps: build a ramp from a chain of
`roadPieceConvex` pieces with an eased slope, like the freeway ramps, not from one
`wedgeConvex`. The sharp top of a wedge dents cars that take it fast.)

Static colliders are convex shapes made of planes. Where a ramp meets a deck, or two slabs
butt together, the hidden faces at the joint can still push a wheel that rolls over the
seam. That stops the wheel dead for one step and damages the car. It looks fine in
screenshots, but you can see it when a car loses integrity crossing the joint.

Fix it by setting `plane.seam = true` on those faces (seam faces never push).
`buildHighway()` has a small `seam(cv, sx)` helper that marks the faces facing ±x. Race
track pieces do the same thing (`roadPieceConvex` in `physics.js`).

### Building blocks

All of these are inside `buildCity`.

- **Adding colliders:** `add(convex, kind)` adds a static collider. `kind` picks how it's
  drawn, from `STATIC_MAT` in `src/render3d.js`:
  - `concrete`, `sidewalk`, `road`, `ramp` (orange), `pillar`, `fountain`, `canopy`,
    `dirt`, `block`;
  - `building` is drawn by cityview with windows. Use `building()` for those, not `add`.
- **Shapes** (from `physics.js`):
  - `boxConvex(cx, cy, cz, hx, hy, hz, yaw = 0, grounded = true)` takes half sizes. Use
    `grounded = false` for anything off the ground, such as decks and railings, so it gets
    a bottom face.
  - `wedgeConvex(ox, oz, width, length, height, yaw)` is a ramp. It's low at `(ox, oz)`
    and rises along the heading `yaw`: `π/2` rises toward +x, `−π/2` toward −x and `0`
    toward +z.
  - `prismConvex(cx, cz, radius, height, sides)` is a column.
- **Buildings and sidewalks:**
  - `building(x0, z0, x1, z1, height, style, color, base = 0)` makes a box building.
    `style` is one of `tower`, `brick`, `house` or `shop`; colours come from `PALETTE`.
  - `curbSlab(polygon)` makes a sidewalk: 6 cm high with a sloped edge, so cars can drive
    up onto it.
  - `chamferRect(x0, z0, x1, z1, [c, c, c, c])` makes a rectangle with cut corners, for
    slabs.
- **Paint and markings** are flat polygons drawn at a height `y`, so they work on decks
  too:
  - `mark(polygon, color, y)` and `rect(x0, z0, x1, z1, color, y)`;
  - `YEL` and `WHT` are the line colours.
- **Breakable street furniture:** `props.add(type, x, y, z, axis, opts)`.
  - `type` is one of streetlight, trafficlight, hydrant, sign, meter, trashcan, newsbox,
    bench, cone, barrier, tree, pump or dumpster.
  - `y` is the surface it stands on. Use `CURB` on a sidewalk.
  - `axis` is the direction the prop's local x points; it sets which way it faces.
- **Other city fields:**
  - `city.bounds` is how far the ground plane reaches from the centre. Raise it if you
    build further out.
  - `city.lifts` lists raised surfaces.
  - `city.parkedSpots` lists where parked cars may go.
- **Car reset:** `world.surfaceAt(x, z, maxY)` gives the highest surface under a point.
  Resetting the car uses it, so a car reset on a roof or deck stays up there.

### Traffic

- **How it drives:** `TrafficDriver` (in `city.js`) and `TrafficManager`
  (`src/traffic.js`) drive on the street grid, using the intersections in `city.inters`
  and the lane offsets in `CITY.LANES`. Every street is 75 m long, between two grid points.
- **Adding streets:** a new street is a link between two grid points in `city.links`
  (`city.neighbors()` checks it). A grid point's `kind` decides the rules there:
  - `signal`: traffic lights;
  - `tee`: stop signs on the side road;
  - `corner`: just a turn;
  - `pass`: nothing crosses, so cars drive straight through.
  `buildOutskirts()` shows how.
- **Freeway traffic:** every driver is in one of two modes. In `'grid'` its route is planned
  street by street; in `'hwy'` it follows a loop of lane points (`city.hwy.loops`). Each
  route point carries its height `y`, and `hw` for freeway and ramp points (`onHwy` reads
  it).
- **Using the ramps:** `takeOnRamp` (from a connector street under the freeway) and
  `takeOffRamp` (from the right-hand lane, at the points in `city.hwy.exits`) add the ramp
  path and switch the route over. `HighwayDriver` is just a driver that starts out on the
  freeway.
- **Levels:** drivers ignore anyone more than 3.5 m above or below them, so freeway cars
  and the street under them don't brake for each other. Ghost cars carry `pos.y`.
- **Ghost cars:** offline, most traffic is a cheap "ghost" that turns into a real soft-body
  car within about 60 m of the player. Two ghosts must never turn real while overlapping:
  `makeRoom()` in `traffic.js` handles that.
- **Which models drive:** `NOT_TRAFFIC` in `src/scenarios.js` lists models kept out of
  traffic (trucks and buses).

### Online play

Each player builds the map locally, and the map, car models and physics must match between
players. **Bump `NET_VERSION` in `src/net.js` whenever you change any of these:**
- city geometry or props;
- a car's truss or model files;
- the physics.

Without the bump, players on old and new copies can join each other and see different
worlds.

## Cars and models

- **Model list:** `MODEL_NAMES` and `MODEL_INFO` in `src/models.js`. A model has
  `big: true` to keep it out of races and derbies.
- **Model files:** the game loads `assets/cars/<name>-panels.json` plus `-panels.bin`,
  with textures in `assets/tex/`. These are made from the plain `<name>.json/.bin` files
  by `tools/fleet.mjs`, which re-cuts the panels along real panel lines and stores the
  car's physics rig (`rig` in the JSON) from the plain files, so the physics stays the
  same. Change a plain file, then run `node tools/fleet.mjs` (or `ONLY=<name> node
  tools/fleet.mjs`); panel shapes per car are in `tools/profiles.mjs`. See
  `tools/PANEL-CUTS.md`. The chunk format is described above `loadModels` in `models.js`.
- **Parts that come off:** chunk parts named `hood`, `trunk`, `bumperF`, `bumperR`,
  `doorL` and `doorR` become bolted-on panels, set up in `addPart` in `src/car.js`.
- **Asset tools** in `tools/`:
  - `convert-glb-pack.mjs` turns a Sketchfab GLB pack into car files.
  - `doors.mjs` cuts doors, door insides and inner panels into car files.
  - Run `doors.mjs` again after re-converting a car.
  - Both scripts have paths at the top that need editing before use.
- **Credits:** new models need a credit in README.md under "Credits". Use only models with
  a licence that allows it, such as CC BY.

## Testing

Keep testing light and targeted. The owner prefers a quick check to a big test run.

**Headless physics** (node 18+, run from the repo root as an `.mjs` file):

```js
import fs from 'fs';
import { World } from './src/physics.js';
import { Car } from './src/car.js';
import { buildCity } from './src/city.js';
import { loadModels, MODELS } from './src/models.js';
const io = { json: async (p) => JSON.parse(fs.readFileSync(p)), bin: async (p) => { const b = fs.readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } };
await loadModels('assets/', io);
const world = new World(); const city = buildCity(world, {});
console.log(world.surfaceAt(0, 230, 20)); // height of whatever is under (0, 230)
const car = new Car(world, { model: MODELS.sedan, detail: 'std', x: 0, z: -52, yaw: 0, speed: 15 });
for (let i = 0; i < 300; i++) { car.ctrl.throttle = 0.6; car.updateSteering(1 / 60); world.step(1 / 60); car.flushDetached(); car.updateFrame(); }
console.log(car.pos, car.integrity()); // integrity well below 1 means it hit something
```

**In the browser:** with the page open, the console has `window.__wirecrash`.
- `__wirecrash.choose(10)` loads the city. The Minus key does the same.
- `__wirecrash.S.player.respawn(x, z, yaw, y)` teleports the player. Set `S.camSnap = true`
  afterwards so the camera jumps too.
- `__wirecrash.S.player` is the player's car, and `__wirecrash.renderer` is the renderer.

Playwright and Chromium are a convenient way to take screenshots. SwiftShader WebGL works
headless: `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`. Click
`#intro button[data-mode=pc]` first, to get past the opening screen.

## Opencode Only
This only applies to agents running in opencode specifically, not Claude, not Codex, not any other harness except for opencode. This section was written and added by a human and should not be edited, tampered with, removed, or modified by any Ai agent in any harness.
1. One subagent rule. We do NOT run parallel subagents in opencode, ONE at a time, never more than one. This does not apply to claude or codex or any other harness.
2. Don't ever kill processes by name when running servers, if you use Cloudflared to host the game, and you want to end it, you kill that one, not just any process with the name "CloudFlare" in its name.
3. Don't mess with the global opencode.jsonc when your working on this project, if you need to edit it, copy the global one into the project dir to create a local one, and edit the local one.
4. You edit AGENTS.md don't mess with CLAUDE.md if it exists.
5. If you need to model things in a 3D space, download the open source tool "Sculta" and spin up 1 sequential subagent per object, instructing it to use Sculta to model the object you need, and then importing it into the project, rather than hallucinating some random object.
6. Don't forget to use subagents.


## Muse only
This only applies to agents running in Meta's Muse specifically, not Claude, not Codex, not any other harness except for Muse. This section was written and added by a human and should not be edited, tampered with, removed, or modified by any Ai agent in any harness.
1. Clone the source into your Agentic-Coding folder in your home folder, and perform whatever edits you are asked, then if you do commit to main, zip your copy into a zip file and move it into an "old" folder within Agentic-Coding.

## Google AntiGravity
No one likes you. Don't make any major changes to the repository. Or, really, even any medium changes, I don't trust you not to screw a bunch of crap up, and then, right as I tell you to fix it, you hit a usage limit, And I find out that I'm locked out from using anti-gravity until October 32nd, 2051. This is only partially satire

## Minimum Requirements
Try and keep the game to where it runs smoothly on 8GB ram, an i5 8th gen, and the integrated GPU on the 8th gen intel core processors. 

## Online Server Requirements
We're thinking of adding, if it's not already added, online servers setting for it that lets you use online servers to play together. These will likely be running on either an old Optiplex or a Dell PowerEdge R210 Mark II.

## This is a message to all the AI agents that are going to be editing this file in the future. When you add new parts to this file, I want you to add it above the open code only one with an empty line in between. Only humans should be able to add stuff to the end of the file. This applies to all AI agents, not just OpenCode or Muse. Because this part of the text file is human written, you may expect transcribing mistakes from my speech to text or typos from my fingers. So don't just assume that this was all written by an agent and take it literally. But the only parts I really wrote were the open code muse, the minimum requirements, and this message here.
