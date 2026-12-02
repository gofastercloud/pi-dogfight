# SOLAR MACH V2: APEX OVERDRIVE

An 88-second, five-act Three.js WebGL2 HDR aerial dogfight demo with playable 6-DOF Pilot Override combat, targeting 120 fps playback on Apple Silicon and modern desktop and tablet browsers.

## What's new in V2 (`APEX OVERDRIVE`)

- Playable 6-DOF Pilot Override (`F` / `FLY [F]`): take stick-and-throttle control of VIPER-1 at any point during playback. Includes spring-damped pitch, roll, and yaw physics, bank-to-turn yaw assist, a 20mm M61A1 Vulcan cannon, IR-locked AIM-9X Prism Sidewinders, defensive flare bursts, and incoming missile RWR threats. Toggling `F` off returns to Director Showcase.
- Cockpit interior, LEX vortices, and distant fighter LOD: close-up and cockpit views show `HeroCockpitInterior` with Schlick Fresnel canopy glass, high-G condensation streaks, optical HUD combiner glass, twin animated MFD tactical displays, and caution and afterburner annunciator lamps, alongside leading-edge extension (LEX) condensation vortices and distance-switched fighter LOD.
- Collimated tactical HUD V2: adds a flight-path velocity vector (FPM), angle-of-attack and G telemetry, incoming missile threat vectors and evade warnings, hit-confirmation flashes, and Pilot Override weapon and kill-feed readouts.
- Environment and batched VFX: 8-octave concentric radial LOD Gerstner ocean ripples and spray particles, variance-clamped temporal volumetric clouds with god-rays and lightning ribbons, GPU-instanced basalt sea-stacks with surf foam rings, single-draw GPU-instanced obsidian monoliths with energy conduits, volumetric missile, wingtip, and flare ribbons, and GPU-kinematic smoke, spark, and debris particles.
- Kinetic audio engine and 3D Doppler flybys: spatialised 3D Doppler jet flyby synthesis, dynamic cockpit wind-rush and G-strain airframe buffet, incoming RWR missile spike warble, procedural sonic boom and hull-impact layers, and optional `fal.ai` v2 stems via `?v2stems=1`.
- Zero-realloc DRS and shader pre-warming: zero-reallocation Dynamic Resolution Scaler (`DRS: AUTO` across `1.15×` to `2.0×` DPR or `DRS: NATIVE` via `Q`), upfront `renderer.compileAsync`, constant `PointLight` padding, and offscreen smoke-pass pre-warming so no mid-flight shader compiles occur across any of the five acts.

## Highlights

- Five-act choreographed dogfight (0:00 to 1:28): golden-hour sea-skimming break, 20mm Vulcan gun pass, chromatic supercell storm with floating obsidian monolith rings, Pugachev's Cobra bullet-time Macross missile salvo, and a vertical sunrise climb-out.
- Real-time Web Audio FFT sync: 14 core audio stems (80s rock anthem, spatialised SFX, and UHF pilot radio comms with music ducking) plus procedural offline kinetic layers read through a zero-allocation `AnalyserNode` (`bassEnergy`, `midEnergy`, `beatPulse`).
- Cinema HDR post-processing: half-float 2× MSAA `EffectComposer` with NaN/Inf HDR sanitisation, 4-level Dual-Kawase bloom, separable horizontal cyan and amber anamorphic lens streaks, half-resolution smoke and particle compositing, expanding shockwave refraction, analytic camera-velocity motion blur, luma-guided edge AA, hybrid AgX and ACES filmic tone mapping, and tunable LSD Chromatic Overdrive (`0%` to `150%`).

## Prerequisites

- Node.js 20+ and npm
- Google Chrome or Chromium (required for headless WebGL2 verification via `make verify` and `make bench`)

## Building

Install dependencies and build the production bundle in `dist/`:

```nu
npm install
make build
```

`make build` runs `tsc --noEmit` followed by `vite build` (equivalent to `npm run build`).

For live hot-reload development bound to `0.0.0.0:8080`:

```nu
npm run dev
```

## Optional V2 `fal.ai` audio stems (`scripts/generate-v2-stems.mjs`)

`src/audio/AudioEngine.ts` synthesises all v2 kinetic audio layers (sonic booms, RWR missile warnings, and 20mm hull impacts) offline via Web Audio without extra downloads. To generate custom `fal.ai` MP3 stems into `public/audio/` (`sfx_sonic_boom.mp3`, `sfx_rwr_warning.mp3`, `sfx_hull_impact.mp3`), run `scripts/generate-v2-stems.mjs`:

```nu
# Nushell (dry-run preview, then generate)
with-env { FAL_KEY: "<your-fal-api-key>" } { node scripts/generate-v2-stems.mjs --dry-run }
with-env { FAL_KEY: "<your-fal-api-key>" } { node scripts/generate-v2-stems.mjs }
```

```sh
# POSIX / zsh / bash
FAL_KEY="<your-fal-api-key>" node scripts/generate-v2-stems.mjs --dry-run
FAL_KEY="<your-fal-api-key>" node scripts/generate-v2-stems.mjs
```

Pass `--force` to overwrite existing stems, or `FAL_AUDIO_MODEL` to override the default `fal-ai/stable-audio` endpoint. Once generated, load the optional v2 MP3 stems at runtime by appending `?v2stems=1` to the app URL (for example `http://localhost:8080/?v2stems=1`) or passing `{ enableOptionalStems: true }` to `AudioEngine`.

## Verification (`make verify`)

Run the type-check, production build, camera smoothness check, static GLSL safety audit, and headless Chrome WebGL2 multi-act verification suite:

```nu
make verify
```

`make verify` checks:
1. TypeScript strict type-checking (`tsc --noEmit`) and production bundle build (`vite build`).
2. Headless follow-camera smoothness and anchor-handoff checks (`tests/camera-smoothness.spec.mjs`).
3. Static GLSL audit confirming every `pow()` call across `WorldEnvironment.ts`, `OceanSurface.ts`, `SkyAndClouds.ts`, `Monoliths.ts`, `SeaStacks.ts`, `FighterJet.ts`, `BayhemVFX.ts`, `MissileTrails.ts`, `AnamorphicPass.ts`, and `PostPipeline.ts` clamps its base with `max(..., 1e-4)` and `PostPipeline.ts` sanitises non-finite (`isnan`/`isinf`) HDR values before bloom.
4. Headless Chrome WebGL2 rendering across all five acts (`t = 2s, 24.5s, 45s, 59s, 70s`), all five camera modes, cockpit roll alignment, Free Orbit mouse drag persistence, keyboard shortcuts `1` to `5`, HUD toggle, LSD Overdrive slider, Play/Pause timeline advancement, Pilot Override (`F` toggle, `setPilotMode(true)` rendering, and Director Showcase restore), and zero console, page, or shader errors.

To point `make verify` at a custom Chrome or Chromium binary:

```nu
# Nushell
with-env { CHROME_PATH: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" } { make verify }
```

```sh
# POSIX / zsh / bash
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" make verify
```

## Performance architecture and benchmarking (`make bench`)

Run the 5-act headless Chrome WebGL2 benchmark. It builds `dist/`, samples 20 steady-state frames across each act at `1280×720 @ DPR 1`, and checks v2 draw-call and zero-compile regression gates:

```nu
make bench
```

`tests/bench.spec.mjs` enforces:
- Act III and peak draw-call gate: `< 130` draw calls (down from `212` in v1).
- All-acts average draw-call gate: `< 95` draw calls (down from `116` in v1).
- Constant WebGL2 programme count across Acts I to V with zero mid-run shader compiles or programme links.

Customise viewport dimensions or device pixel ratio via environment variables:

```nu
# Nushell (Retina 2x DRS test)
with-env { BENCH_WIDTH: "1280", BENCH_HEIGHT: "720", BENCH_DPR: "2" } { make bench }
```

```sh
# POSIX / zsh / bash
BENCH_WIDTH=1280 BENCH_HEIGHT=720 BENCH_DPR=2 make bench
```

### Verified V1 vs V2 benchmark results (`1280×720 @ DPR 1`, headless Chrome WebGL2)

Headless Chrome runs at 60 Hz VSync (`16.67 ms` floor). Draw-call, geometry, and constant-programme metrics cover the full WebGL2 pipeline:

| Metric (`1280×720 @ DPR 1`) | V1 Optimised | V2 Apex Overdrive | Delta |
| --- | ---: | ---: | ---: |
| Avg Draw Calls (all 5 acts) | 116 | 66 (gate `< 95`) | -43.1% |
| Act 3 Draw Calls | 211 (peak) | 70 (gate `< 130`) | -66.8% |
| Peak Draw Calls (any act) | 211 (Act 3) | 93 (Act 4, gate `< 130`) | -55.9% |
| Avg Triangles | 69,002 | 80,557 (cockpit, surf & ripples) | +16.7% |
| WebGL Programmes | 41 (constant I to V) | 50 (constant I to V, 0 mid-run compiles) | +22.0% |
| Geometries | 147 | 84 | -42.9% |
| Textures | 32 | 33 | +3.1% |
| Ring-Buffer p99 Frame Time | 16.8 ms | 16.8 ms (zero stutter) | 0.0% |

V2 5-act breakdown (`make bench`, `1280×720 @ DPR 1`, `DRS=auto`, 20 steady-state frames/act):

| Act | t (s) | Draws | Triangles | Progs | Geoms | Tex | p50 (ms) | p95 (ms) | p99 (ms) | FPS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Act 1 | 2.0 | 72 | 70,001 | 50 | 53 | 21 | 16.70 | 16.80 | 16.80 | 60.0 |
| Act 2 | 24.5 | 43 | 65,497 | 50 | 60 | 21 | 16.70 | 16.70 | 16.70 | 60.0 |
| Act 3 | 45.0 | 70 | 94,468 | 50 | 82 | 34 | 16.70 | 16.70 | 16.70 | 60.0 |
| Act 4 | 59.0 | 93 | 90,104 | 50 | 82 | 34 | 16.70 | 16.80 | 16.80 | 60.0 |
| Act 5 | 70.0 | 50 | 82,713 | 50 | 84 | 33 | 16.70 | 16.70 | 16.80 | 60.0 |
| All acts | - | 66 | 80,557 | 50 | 84 | 33 | 16.70 | 16.80 | 16.80 | 60.0 |

## Hosting on `0.0.0.0:8080` (localhost, LAN, and Tailnet)

`server.mjs` is a zero-dependency Node.js static server for `dist/` with HTTP `Range` support for streaming audio stems. By default it binds to `0.0.0.0:8080` and prints every reachable Localhost, LAN, and Tailscale Tailnet (`100.64.0.0/10`) URL on startup.

Build once and serve:

```nu
make build
npm run serve
```

Or run `server.mjs` directly:

```nu
node server.mjs
```

### Customising `PORT` or `HOST`

```nu
# Nushell
with-env { PORT: "8080", HOST: "0.0.0.0" } { node server.mjs }
```

```sh
# POSIX / zsh / bash
PORT=8080 HOST=0.0.0.0 node server.mjs
```

### Connecting over localhost, LAN, or Tailnet

- Localhost (this machine): `http://localhost:8080`
- LAN (same Wi-Fi or Ethernet network): use the `LAN (<interface>)` IPv4 address printed by `server.mjs` (for example `http://192.168.1.42:8080`). Allow incoming connections for `node` in macOS Firewall if enabled.
- Tailnet (Tailscale devices anywhere): use the `Tailnet` IPv4 address printed by `server.mjs` (for example `http://100.x.y.z:8080`) or your machine's MagicDNS hostname (`http://<machine-name>:8080`). To inspect your Tailscale IPv4 address in Nushell:

```nu
let ts_ip = (^tailscale ip -4 | str trim)
print $"http://($ts_ip):8080"
```

## Interactive controls

### Director Showcase controls

| Input | Action |
| --- | --- |
| `F` or `FLY [F]` | Enter or exit playable 6-DOF Pilot Override mode (restores Director Showcase on exit) |
| `Space` | Play or pause (fires 20mm Vulcan cannon in Pilot Override) |
| `1` to `5` | Switch camera (`1 Auto`, `2 Cockpit`, `3 Chase`, `4 Free Orbit`, `5 Bayhem`) |
| `H` | Toggle cockpit HUD overlay |
| `L` | Toggle LSD Chromatic Overdrive (`145%` / `AUTO`) |
| `Q` | Toggle Dynamic Resolution Scaler (`DRS: AUTO` / `DRS: NATIVE`) |
| `M` | Mute or unmute audio |
| `R` | Restart the 88-second sequence from `0:00` |
| Timeline Scrubber | Jump to any timestamp across all five acts |
| LSD Slider | Manually tune psychedelic overdrive (`0%` to `150%`; double-click to return to `AUTO`) |
| Mouse Drag / Scroll (`4 Orbit`) | Orbit and zoom around Viper-1 while flying |

### Pilot Override controls (`F`)

| Input | Action |
| --- | --- |
| `Mouse` or `W` `A` `S` `D` / `Arrow Keys` | Pitch and roll flight steering (`Z` / `C` for manual rudder yaw) |
| `Shift` / `Ctrl` | Afterburner boost / airbrake |
| `LMB` or `Space` | Fire 20mm M61A1 Vulcan cannon |
| `RMB` or `E` | Launch AIM-9X Prism IR missile (when locked) |
| `X` | Deploy defensive flare burst |
| `1` to `5` | Switch camera viewpoint while flying (`2` Cockpit recommended) |
| `F` | Exit Pilot Override and return to Director Showcase |

## Project layout

- `src/main.ts`: renderer bootstrap, `compileAsync` shader pre-warm, zero-realloc 120 fps DRS, zero-allocation animation loop, Pilot Override wiring, FFT reactive wiring, UI controls, and `window.__DOGFIGHT_DEBUG__` telemetry.
- `src/flight/PilotController.ts`: playable 6-DOF arcade-sim flight and combat controller (Vulcan cannon, AIM-9X Prism lock and launch, flares, bandit AI, incoming missile threats).
- `src/audio/AudioEngine.ts`: Web Audio mixer, 14-stem preloader, Sidewinder seeker lock and RWR warble synths, 3D Doppler flyby and wind-rush/G-strain layers, optional `?v2stems=1` loader, and real-time `AnalyserNode` FFT extractor.
- `src/ui/FighterHUD.ts`: 2D high-DPI canvas collimated cockpit HUD v2 (pitch ladder, FPM velocity vector, heading tape, target diamonds, LCOS gun pipper, off-boresight chevrons, RWR scope, missile threat warnings, 9G+ vignette).
- `src/aircraft/`: merged lofted twin-tail hero and stealth bandit airframes, 2K PBR hull textures, `HeroCockpitInterior`, LEX condensation vortices, distant fighter LOD, GPU aeroelastic wings, and animated nozzles and afterburners.
- `src/environment/`: early-Z twin-eclipse sky dome (`SkyAndClouds.ts`), `64³` 3D-noise half-res temporal clouds with god-rays and lightning, concentric radial Gerstner ocean with micro-ripples and wake (`OceanSurface.ts`), GPU-instanced basalt sea-stacks with surf foam (`SeaStacks.ts`), and single-draw GPU-instanced obsidian monolith rings (`Monoliths.ts`).
- `src/vfx/`: GPU-kinematic particle system (`GpuParticleSystem.ts`) with dirty-range uploads, instanced explosions, missiles, and rings (`BayhemVFX.ts`), and batched volumetric smoke, wingtip, and flare ribbons (`MissileTrails.ts`).
- `src/post/`: half-float 2× MSAA `EffectComposer`, 4-level Dual-Kawase bloom, separable anamorphic streaks, half-resolution smoke pass, and fused cinema uber pass (luma edge AA, analytic motion blur, AgX/ACES, and LSD prism).
- `scripts/generate-v2-stems.mjs`: optional `fal.ai` v2 SFX stem generator (`sfx_sonic_boom.mp3`, `sfx_rwr_warning.mp3`, `sfx_hull_impact.mp3`).
- `server.mjs`: production static HTTP server (`0.0.0.0:8080`) with byte-range audio streaming and LAN and Tailnet address discovery.
- `tests/camera-smoothness.spec.mjs`: headless follow-camera smoothness and anchor-handoff verification.
- `tests/visual.spec.mjs`: static GLSL safety audit and headless Chrome WebGL2 visual, UI, and Pilot Override verification suite (`make verify`).
- `tests/bench.spec.mjs`: 5-act headless Chrome WebGL2 performance benchmark and v2 regression gates (`make bench`).
