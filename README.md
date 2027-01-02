# WIRECRASH

A browser soft-body car crash sandbox.

Every car is a truss of ~40 nodes and ~260 springy beams, with a real car body **rigged** to it. Beams that are overloaded bend **permanently** (plastic deformation) and beams stretched too far **snap**, so the bodies crumple, fold and shed wheels the harder you hit things. Hoods, trunks and bumpers are **bolted on** and tear off in big hits; windows **shatter** when the frame around them bends. Press **V** to see the truss inside (X-ray) or the bare wires (bolts show in yellow).

No build step — plain ES modules, with three.js bundled in `vendor/`.

## Play

Open `index.html` through any static web server (ES modules don't load from `file://`):

```bash
python3 -m http.server 8000
```

then visit <http://localhost:8000>.

Alternatively, if you have [r-host](https://github.com/Zakii360/r-host) installed, run `r-host . 8000` from the repository root instead.

### Controls

| Key | Action |
| --- | --- |
| W A S D / arrows | drive (S/down brakes, then reverses) |
| Space | handbrake |
| Shift | jet boost: thrust straight out of the back, wheels or not (about 4 s of fuel, refills when you let go) |
| X | hover mode: the wheels fold flat and become four jets |
| Q / E | hover: climb / sink (W/S fly forward / back, A/D turn) |
| R | reset scenario |
| Enter | back on your wheels (in a race: back on the track) |
| 1 – 9, 0, − | pick scenario (or the MAP button) |
| T | slow motion |
| C | camera: chase / side (shows the flank, looks into the turn) / low chase / bumper / orbit / overhead / cinema |
| V | view: model / x-ray / wires |
| B | switch car (14 cars: Phoenix, Kiri, Fairheaven, Illinois, Negotiator, Riverside, Roadster, Colby, Duke, Maureen, Cheetah, Rancher, Interceptor, Canyon) |
| F | truss detail: standard / fine (saved between visits) |
| Mouse drag, wheel | orbit, zoom |
| G | auto slow-mo on big impacts (off by default, remembered) |
| M | mute |
| O | play online (create or join a room) |
| Volume slider | 50 is normal, 100 is as loud as it goes (a limiter keeps it from crackling); saved between visits |
| Softness slider | how squishy the cars are (saved between visits) |

**Hover mode (X):** the wheels fold flat and each one turns into a jet. Nothing lifts the car as a whole: the four jets push their own corners along their own axes, and a flight computer trims how hard each one pushes to hold the climb rate, lean the car to fly forward, and vector the jets to turn. A corner bent in a crash stays bent and tips its jet off line, so a damaged car pulls, wobbles and can tumble out of the sky.

The start screen asks whether you're on **PC** or **mobile** (it remembers your last answer).

**Mobile:** drag the steering pad left and right (how far you drag is how hard you steer), with GAS, BRAKE, JET and HAND pedals on the right (in hover mode HAND turns into UP / DOWN) and HOVER / FLIP / RESET / CAM / VIEW / SLOW along the bottom. Settings fold away behind a button. Play with the phone sideways; it goes full screen where the browser allows.

**Controller** (any standard gamepad, plug it in and press a button):

| Button | Action |
| --- | --- |
| RT / LT | gas / brake and reverse (analog) |
| Left stick | steer (analog) |
| A | jet boost |
| B or X | handbrake |
| Y | camera mode |
| LB | back on your wheels |
| RB | slow motion |
| Back / View | reset |
| Start / Menu | show or hide help |
| Stick click (L3 / R3) | hover mode on / off (then RT climb, LT sink, left stick flies) |
| D-pad left / right | previous / next scenario |
| D-pad up / down | switch car / view mode |
| Right stick | orbit the camera |

### Scenarios

1. **Proving Ground** – free roam with ramps, walls, pillars and parked cars
2. **Wall Test** – flat wall, pillar, and angled barrier lanes
3. **Head-On** – a rival car drives straight at you
4. **Mega Ramp** – launch into a stack of cars
5. **Derby Arena** – four AI hunters; wreck them before they wreck you
6. **Circuit Race** – three laps of a 1 km walled circuit against five AI rivals, with a countdown, lap times, positions and a minimap
7. **Oval Sprint** (easy) – a wide 900 m oval, nine cars starting three abreast, gentler AI
8. **Country Loop** (easy-medium) – a 950 m track of sweeping bends with twelve cars
9. **Downhill Dash** – point to point down a 720 m mountain road on stilts, 46 m of drop, eight cars. Blocks, gates and pillar slaloms on the road; fall off and you're put back on
10. **Big Slope** (key 0) – one wide, steady 850 m hillside at 17%, 80 m across, ten cars. Hazard blocks, pillars and orange kickers scattered over the slope; pick your own line.
11. **City** (key −) – free roam in a 4 × 4 block grid, 350 m across: downtown towers, brick mid-rises with alleys you can cut through, a street of houses, a park with a fountain, a raised parking lot, a gas station under a canopy, and a fenced construction site with a ramp up onto a half-built deck to jump off. Beyond the edge buildings the middle street of every side runs out through an opening, across a ring road with a tree-lined greenbelt, under an elevated four-lane freeway that goes all the way round the city (a diamond interchange at each side: an off-ramp and an on-ramp each way, with merge lanes), out to a second ring road and a row of buildings. Traffic uses it: city cars take the on-ramps, merge and drive the ring at up to 90 km/h, then take an exit back into town or out to the outer ring.
    - **Traffic**: twelve cars drive the lanes on the right, pick turns at random, keep their distance, stop at red lights, wait for a gap before turning left and stop at the stop signs where side streets meet the ring road. Wreck one and it's cleared away once you're out of sight; a fresh car joins somewhere else.
    - **Signals** cycle at the nine downtown intersections. Knock a signal pole down and that intersection goes to flashing yellow; traffic treats it as an all-way stop. Running a red counts on the HUD.
    - **Breakable street furniture**, about 800 pieces, all soft bodies like the cars: lamp posts and mast-arm signals (bolted down: a hard enough hit shears the base and the pole goes over), hydrants (gush water when knocked off), stop and street signs, parking meters, trees (tough), gas pumps, bins, newspaper boxes, benches, cones, construction barriers and dumpsters. The HUD counts what you've smashed.

## Playing online

Press **O** (or **PLAY ONLINE** in the left panel), pick a name and **create a room**. Send the link (or the 6-letter code) to friends; up to 8 players.

- The host (whoever made the room) picks the scenario with the number keys or the MAP panel, and **R** restarts it for everyone. Guests' **R** puts them back at their start spot.
- Every scenario works online. The host's machine runs the AI racers, derby hunters, city traffic and parked cars; in races humans fill the back of the grid and the AI fills the rest. In the city each player's street furniture is their own (it isn't sent over the network).
- If the host leaves, the next player takes over and the scenario restarts.
- No slow-mo or pause online.

**How it works, with no game server.** Browsers find each other through public Nostr relays ([Trystero](https://github.com/dmotz/trystero), bundled in `vendor/`), then talk directly over WebRTC. If a network blocks direct connections, traffic falls back to a TURN relay server (the free public Open Relay by default; put your own credentials in `TURN_SERVERS` in `src/net.js` for something more dependable). The online panel says why a connection failed (relays unreachable, connection blocked, or one player on an older copy of the game). Each player simulates their own car and sends all its node positions about 20 times a second (≈12 KB/s per car). Everyone else's car shows up as a real soft body pulled toward those snapshots (shown ~0.1 s behind), so you can ram it and both cars dent. The pull is a gentle steer (at most ~3 g), so in a crash the contact forces win and the car reacts with its real mass; afterwards it drifts back to its owner's version. Broken beams and torn-off panels are copied from the owner.

Limits: some strict networks (certain mobile carriers, school or office Wi-Fi) block direct peer-to-peer connections, and a hidden or minimized tab stops sending (the browser pauses it). Two players never see exactly the same crash: each sees it from their own side, about a tenth of a second apart.

For testing on one machine, add `?net=local` to the URL: tabs in the same browser then connect over a BroadcastChannel instead of the internet.



`src/physics.js`

- **Verlet integration** at a fixed 720 Hz substep (the same in slow-mo, so crashes behave identically).
- **Beams** are damped springs (XPBD compliance). The **Softness** slider sets how springy they are: low = stiff truss, high = jelly. Each substep a beam's strain is checked:
  - past `yieldS`, its rest length flows toward the current length → permanent dents;
  - stretched past `breakS` of its original length → it breaks.
- **Static world** is the ground plane plus convex polyhedra (boxes, ramps, pillars) described by planes.
- **Car-vs-car** collision: joints collide with joints, and joints collide with the other car's surface wires (each wire is a capsule), so corners can't slip between wires. Contacts are inelastic, so cars crunch together instead of bouncing.

`src/models.js` — rigging

- A node lattice is fitted inside each body (width, hood/belt line, roofline are measured from the mesh).
- Each mesh vertex is bound to its 10 nearest nodes with moving-least-squares affine weights. The fit is linear in the node positions, so weights are computed once and each frame a vertex is just a weighted sum of nodes. The body follows every dent and twist of the truss.
- The models come split into parts. The body and glass ride on the main truss; the hood, trunk and each bumper get their own small set of 5 nodes, skinned only to those, and bolted to the nearest truss nodes.

`src/car.js` — detachable parts

- Bolts are beams that break after a set distance of stretch, squash or permanent bend, or when the metal they are anchored to gets crushed. A panel that has lost most of its bolts tears off easily.
- When the last bolt goes, the panel becomes its own body: it tumbles, slides and collides with everything, including the car it came from (once it has fallen clear).
- A window shatters when a beam framing it snaps or bends past ~6%.
- Hoods and trunks hang on hinge bolts at the cabin end and a latch at the far end. A hit can pop the latch so the hood flaps on its hinges (wind lifts it at speed), and only a hard hit tears the hinges off. Push-only stops keep a closed hood resting on the body and limit how far it can open.

`src/car.js`

- Four wheel nodes hang off the chassis on softer "suspension" beams.
- A tire model works on each wheel's cluster of nodes. Sideways grip follows a **slip-angle curve**: it builds as the tire slips, peaks at about 7°, then falls to ~78% once the tire is sliding. So the car takes a set in corners, and a slide is progressive and can be caught. Drive and brake force share a friction circle with cornering.
- **Weight transfer is measured, not assumed.** Each tire's load comes from how hard the ground pushes on its wheel node, so braking loads the nose, accelerating loads the tail, cornering loads the outside wheels, and a wheel in the air has no grip. Grip rises a little less than load (load sensitivity). A slight rear bias keeps the car stable at the limit; the handbrake still kicks the tail out.
- **Crash damage changes the alignment.** Each wheel's direction is fitted from where it and its mounts sit compared with the undamaged car, so a bent corner toes its wheel and the car pulls to one side. AI drivers steer against the pull.
- Full steering lock shrinks with speed to the angle that just reaches peak grip, and opens up for countersteer when the tail is out.
- If a wheel's beams all snap, that wheel stops driving.
- **Truss detail.** *Standard* is a 3×2×5 box plus roof (~60 nodes, ~350 beams). *Fine* halves the spacing: 5×3×9 plus a roof grid (~170 nodes, ~1,400 beams), with the same total mass and the beams softened so it crashes like the standard car but dents in finer detail. It costs about twice the physics time; parked cars always use the standard truss.

`src/race.js`, `src/track.js` — racing

- Each track is a closed Catmull-Rom spline resampled every 3 m, walled with short red/white barrier blocks. A uniform grid in the physics world keeps wall collisions cheap.
- AI racers steer at a look-ahead point on their lane and plan speed from the tightest corner within braking distance (v = √(a·R)). They brake for slower cars ahead in their lane, drive more carefully once damaged, take a slow lap after the flag instead of parking on the line, back out when stuck and are put back on the track if flipped.

Particles: sparks (impacts, snapping beams, bodywork scraping the ground), tire smoke when sliding, dust and metal debris on impacts and torn-off panels, glass shards, and dark smoke from badly wrecked cars.

## Files

```
index.html        UI + styles
src/physics.js    nodes, beams, world, colliders
src/car.js        car construction, tire model, AI driver
src/scenarios.js  the levels
src/track.js      race tracks (circuit, oval, country loop): spline, waypoints, barriers
src/race.js       race rules (laps, positions) and the racing AI
src/city.js       the city: street grid, blocks, signals, and the traffic driver
src/props.js      breakable street furniture (small soft bodies that sleep until something comes near)
src/cityview.js   draws the city: markings, buildings with windows, instanced props, signal lights
src/net.js        online play: rooms, host, car snapshots, remote cars
src/models.js     model loading, lattice fitting, skinning
src/render3d.js   three.js renderer (rigged bodies, wheels, wire overlay)
assets/cars/      car meshes, one header (.json) + binary geometry (.bin) per car
assets/tex/       shared car textures (webp)
vendor/three/     three.js (MIT)
vendor/trystero/  Trystero 0.27 peer-to-peer rooms, bundled (MIT)
src/audio.js      procedural engine + crash sounds (WebAudio)
src/main.js       input, camera, HUD, game loop
```

## For AI agents

See `AGENTS.md` for how the code fits together and the rules for changing the city map.

## Older versions

[versions.html](https://techbrology.com/wirecrash/versions.html) lists every update, newest first, with a PLAY button for each (served straight from GitHub by raw.githack.com). It's also under SETTINGS → OLDER VERSIONS in the game.

## Credits

- Realistic cars and service vehicles by **Comrade1280**, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted for the game (split into vehicles, wheels separated, rigged to the soft-body truss):
  - [Generic passenger car pack](https://sketchfab.com/3d-models/20f9af9b8a404d5cb022ac6fe87f21f5): Sedan, Hatchback, Compact, Coupe, Wagon, Minivan, SUV, Off-roader, Pickup, Sports car
  - [Jaguar XJ220 1991](https://sketchfab.com/3d-models/d99bb7b0fc0e4e3c9553246679dd067f): Panthera '91
  - [Generic civil service vehicles pack](https://sketchfab.com/3d-models/8ff2a13f30914932a70c7950cfa58465): Police, Taxi, Mail van, Ambulance, Tow truck, Service truck, City bus, School bus, Fire truck, Garbage truck
- Car models by **Daniel Zhabotinsky**, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):
  - [Phoenix 455 '71 - Low poly model](https://sketchfab.com/3d-models/phoenix-455-71-low-poly-model-955edc733c6d44fabc0ad7c246a15896)
  - [Kiri '86 - Low poly model](https://sketchfab.com/3d-models/kiri-86-low-poly-model-5c17c582ef9549798f694b660feea42a)
  - [Fairheaven LT '80 - Low poly model](https://sketchfab.com/3d-models/fairheaven-lt-80-low-poly-model-e2678da920cc4be68dbc193727919ffb)
  - [Illinois '90 - Low poly model](https://sketchfab.com/3d-models/illinois-90-low-poly-model-d604871eee5b4181bb298163b0b675b7)
  - [Negotiator '80 - Low poly model](https://sketchfab.com/3d-models/negotiator-80-low-poly-model-892b2684fb37442299bfad9222cf331c)
  - [Riverside '88 - Low poly model](https://sketchfab.com/3d-models/riverside-88-low-poly-model-8509a7f82665442592627940b7a1cfab)
  - [Roadster '00 - Low poly model](https://sketchfab.com/3d-models/roadster-00-low-poly-model-82fd2008ce304df688ec4dfcd42d41ce)
  - [Colby '80 - Low poly model](https://sketchfab.com/3d-models/colby-80-low-poly-model-bc2f89ad9ace4f45b074b13172c7168f)
  - [Duke '69 - Low Poly Model](https://sketchfab.com/3d-models/duke-69-low-poly-model-46fed79f600c4fc69e060991f9e3e4f9)
  - [Maureen '67 - Low Poly model](https://sketchfab.com/3d-models/maureen-67-low-poly-model-e9abc7cb4713498ab04edd9678c44998)
  - [Cheetah '84 - Low poly Model](https://sketchfab.com/3d-models/cheetah-84-low-poly-model-c967ab4abbc54ae4b7933fd81a86c99c)
  - [Rancher '50 Custom - Low Poly model](https://sketchfab.com/3d-models/rancher-50-custom-low-poly-model-7f75854aba96417f8279bd9f1b24e6b2)
  - [Exterminator '00 Interceptor - Low poly model](https://sketchfab.com/3d-models/exterminator-00-interceptor-low-poly-model-c7f7365a7ef64c839ba55e802ff37319)
  - [Canyon '75 Custom - Low poly model](https://sketchfab.com/3d-models/canyon-75-custom-low-poly-model-bd4c9883b9194ba1ac1c7f22300976b9)

  Changes: converted to a compact binary format, re-oriented and grouped into parts, textures downsized to webp, badge meshes removed, paint recolored per car, and the meshes deformed at runtime by the physics.
- Rendering: [three.js](https://threejs.org) r187, MIT license (`vendor/three/LICENSE`).
- Online rooms: [Trystero](https://github.com/dmotz/trystero) 0.27 by Dan Motzenbecker, MIT license (`vendor/trystero/LICENSE`).
