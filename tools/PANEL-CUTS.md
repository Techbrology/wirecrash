# WireCrash fleet panel prototype

Based on Techbrology/wirecrash 86aab72. Apply the ZIP from the repository root on a review branch. Keep the existing car files. The only runtime source file changed is src/models.js. If it has changed upstream, merge the loader changes before testing.

Start a local web server with `python3 -m http.server 8088` and open http://localhost:8088/. Each vehicle loads one replacement JSON and binary pair. The original files remain the offline inputs. Restore the original loader to revert to the original assets.

## Rebuilding

Run `node tools/fleet.mjs` with Node 24 from the repository root. For one vehicle use `ONLY=sedan node tools/fleet.mjs` in a POSIX shell. Edit the measurements in tools/profiles.mjs for individual meshes. The tool splits intersecting triangles, interpolates texture coordinates and normals, adds panel edge returns, and stores the original physics rig in the new JSON. The supplied sedan-only ZIP is an earlier alternative and should not be applied over this update.

The generator checks rig values and mesh indices, then compares node positions, beam breakage and rest lengths, and integrity at 120 consecutive frames of an angled wall impact at 22 m/s, standard and fine detail. The tests do not measure GPU time or cover every possible crash.

## Scope

All 35 original vehicles retain their existing detachable part list. The 14 models without generated cavities retain their existing separate lids and bumpers. The pickup bed and school bus hood also retain their original geometry. The rear-engined Cheetah and the backwards-facing police mesh keep the original attachment names. Colours in the review viewer indicate those names. New panel profiles are hand-fitted approximations. Inspect trim, glass, panel alignment and deformation in the game before deploying. Extra vertices may increase rendering cost.
