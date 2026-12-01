# SOLAR MACH V2: APEX OVERDRIVE

An 88-second, five-act 3D Three.js WebGL2 HDR aerial dogfight showcase — with playable 6-DOF **Pilot Override** combat — built for smooth 120 fps playback on Apple Silicon and modern desktop/tablet browsers.

## What's New in V2 (`APEX OVERDRIVE`)

- **Playable 6-DOF Pilot Override (`F` / `FLY [F]`):** Take direct stick-and-throttle control of VIPER-1 at any point during the showcase with spring-damped pitch/roll/yaw physics, coordinated bank-to-turn yaw assist, 20mm M61A1 Vulcan cannon fire, IR-locked AIM-9X Prism Sidewinders, defensive flare bursts, incoming missile RWR threats, and instant restoration to Director Showcase on toggling `F` off.
- **Hero Cockpit Interior, LEX Vortices & Distant Fighter LOD:** Close-up and cockpit views reveal a sculpted `HeroCockpitInterior` with Schlick Fresnel canopy glass and high-G condensation streaks, optical HUD combiner glass, twin animated MFD tactical displays, and caution/afterburner annunciator lamps, paired with leading-edge extension (LEX) condensation vortices and distance-switched fighter LOD.
- **Collimated Tactical HUD V2:** Adds a flight-path velocity vector (FPM), angle-of-attack/G telemetry, incoming missile threat vectors and evade warnings, hit-confirmation flashes, and Pilot Override weapon/kill-feed readouts.
- **Photorealistic Environment & Batched VFX:** Upgrades the ocean with 8-octave concentric radial LOD Gerstner micro-ripples and spray particles, variance-clamped temporal volumetric clouds with god-rays and lightning ribbons, GPU-instanced basalt sea-stacks with surf foam rings, single-draw GPU-instanced obsidian monoliths with energy conduits, volumetric missile/wingtip/flare ribbons, and GPU-kinematic smoke/spark/debris particles.
- **Kinetic Audio Engine & 3D Doppler Flybys:** Adds spatialised 3D Doppler jet flyby synthesis, dynamic cockpit wind-rush and G-strain airframe buffet, incoming RWR missile spike warble, sonic boom/hull-impact procedural layers, and optional upgraded `fal.ai` v2 stems via `?v2stems=1`.
- **Zero-Realloc DRS & Constant-Programme Pre-Warming:** Zero-reallocation Dynamic Resolution Scaler (`DRS: AUTO` across `1.15×–2.0×` DPR or `DRS: NATIVE` via `Q`) paired with upfront `renderer.compileAsync`, constant `PointLight` padding, and offscreen smoke-pass pre-warming for zero mid-flight shader compiles across all five acts.

## Highlights

- **Five-Act Choreographed Dogfight (0:00 – 1:28):** Golden-hour sea-skimming break, 20mm Vulcan gun pass, chromatic supercell storm with floating obsidian monolith rings, Pugachev's Cobra bullet-time Macross missile salvo, and a vertical sunrise climb-out.
- **Real-Time Web Audio FFT Sync:** 14 core audio stems (80s rock anthem, spatialised SFX, and UHF pilot radio comms with music ducking) plus procedural offline kinetic layers tapped through a zero-allocation `AnalyserNode` (`bassEnergy`, `midEnergy`, `beatPulse`).
- **Cinema HDR Post-Processing:** Half-float 2× MSAA `EffectComposer` with NaN/Inf HDR sanitisation, 4-level Dual-Kawase bloom, separable horizontal cyan/amber anamorphic lens streaks, half-resolution smoke/particle compositing, expanding shockwave refraction, analytic camera-velocity motion blur, luma-guided edge AA, hybrid AgX + ACES filmic tone mapping, and tunable LSD Chromatic Overdrive (`0%–150%`).

## Prerequisites

- **Node.js 20+** and **npm**
- **Google Chrome** or **Chromium** (required for headless WebGL2 verification via `make verify` and `make bench`)

## Building

Install dependencies and produce the optimised production bundle in `dist/`:

```nu
npm install
make build
```

`make build` runs `tsc --noEmit` followed by `vite build` (equivalent to `npm run build`).

For live hot-reload development bound to `0.0.0.0:8080`:

```nu
npm run dev
```

## Optional V2 `fal.ai` Audio Stems (`scripts/generate-v2-stems.mjs`)

`src/audio/AudioEngine.ts` synthesises all v2 kinetic audio layers (sonic booms, RWR missile warnings, and 20mm hull impacts) 100% offline via Web Audio without extra downloads. If you wish to generate bespoke `fal.ai` MP3 stems into `public/audio/` (`sfx_sonic_boom.mp3`, `sfx_rwr_warning.mp3`, `sfx_hull_impact.mp3`), run `scripts/generate-v2-stems.mjs`:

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

Pass `--force` to overwrite existing stems, or `FAL_AUDIO_MODEL` to override the default `fal-ai/stable-audio` endpoint. Once generated, enable loading the optional v2 MP3 stems at runtime by appending `?v2stems=1` to the app URL (for example `http://localhost:8080/?v2stems=1`) or passing `{ enableOptionalStems: true }` to `AudioEngine`.

## Verification (`make verify`)

Run the full type-check, production build, camera smoothness check, static GLSL safety audit, and headless Chrome WebGL2 multi-act verification suite:

```nu
make verify
```

`make verify` checks:
1. TypeScript strict type-checking (`tsc --noEmit`) and production bundle build (`vite build`).
2. Headless follow-camera smoothness and anchor-handoff checks (`tests/camera-smoothness.spec.mjs`).
3. Static GLSL audit confirming every `pow()` call across `WorldEnvironment.ts`, `OceanSurface.ts`, `SkyAndClouds.ts`, `Monoliths.ts`, `SeaStacks.ts`, `FighterJet.ts`, `BayhemVFX.ts`, `MissileTrails.ts`, `AnamorphicPass.ts`, and `PostPipeline.ts` clamps its base with `max(..., 1e-4)` and `PostPipeline.ts` sanitises non-finite (`isnan`/`isinf`) HDR values before bloom.
4. Headless Chrome WebGL2 rendering across all five acts (`t = 2s, 24.5s, 45s, 59s, 70s`), all five camera modes, cockpit roll alignment, Free Orbit mouse drag persistence, keyboard shortcuts `1`–`5`, HUD toggle, LSD Overdrive slider, Play/Pause timeline advancement, **Pilot Override** (`F` toggle and `setPilotMode(true)` rendering + clean Director Showcase restore), and zero console/page/shader errors.

To point `make verify` at a custom Chrome/Chromium binary:

```nu
# Nushell
with-env { CHROME_PATH: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" } { make verify }
```

```sh
# POSIX / zsh / bash
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" make verify
```

## Performance Architecture & Benchmarking (`make bench`)

Run the deterministic 5-act headless Chrome WebGL2 performance benchmark (builds `dist/`, samples 20 steady-state frames across each of the five acts at `1280×720 @ DPR 1`, and enforces v2 draw-call and zero-compile regression gates):

```nu
make bench
```

`tests/bench.spec.mjs` enforces:
- **Act III & peak draw-call gate:** `< 130` draw calls (down from `212` in v1).
- **All-acts average draw-call gate:** `< 95` draw calls (down from `116` in v1).
- **Constant WebGL2 programme count across Acts I–V** with **zero mid-run shader compiles or programme links**.

Customise viewport dimensions or device pixel ratio via environment variables:

```nu
# Nushell (Retina 2x DRS test)
with-env { BENCH_WIDTH: "1280", BENCH_HEIGHT: "720", BENCH_DPR: "2" } { make bench }
```

```sh
# POSIX / zsh / bash
BENCH_WIDTH=1280 BENCH_HEIGHT=720 BENCH_DPR=2 make bench
```

### Verified V1 vs V2 Benchmark Results (`1280×720 @ DPR 1`, Headless Chrome WebGL2)

Headless Chrome runs at 60 Hz VSync (`16.67 ms` floor); structural draw-call, geometry, and constant-programme metrics reflect the full integrated WebGL2 pipeline:

| Metric (`1280×720 @ DPR 1`) | V1 Optimised | V2 Apex Overdrive | Delta |
| --- | ---: | ---: | ---: |
| Avg Draw Calls (all 5 acts) | 116 | **66** *(gate `< 95`)* | **−43.1%** |
| Act 3 Draw Calls | 211 *(peak)* | **70** *(gate `< 130`)* | **−66.8%** |
| Peak Draw Calls (any act) | 211 *(Act 3)* | **93** *(Act 4, gate `< 130`)* | **−55.9%** |
| Avg Triangles | 69,002 | **80,557** *(cockpit, surf & ripples)* | +16.7% |
| WebGL Programmes | 41 *(constant I–V)* | **50** *(constant I–V, 0 mid-run compiles)* | +22.0% |
| Geometries | 147 | **84** | **−42.9%** |
| Textures | 32 | **33** | +3.1% |
| Ring-Buffer p99 Frame Time | 16.8 ms | **16.8 ms** *(zero stutter)* | 0.0% |

Live verified V2 5-act breakdown (`make bench`, `1280×720 @ DPR 1`, `DRS=auto`, 20 steady-state frames/act):

| Act | t (s) | Draws | Triangles | Progs | Geoms | Tex | p50 (ms) | p95 (ms) | p99 (ms) | FPS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Act 1 | 2.0 | 72 | 70,001 | 50 | 53 | 21 | 16.70 | 16.80 | 16.80 | 60.0 |
| Act 2 | 24.5 | 43 | 65,497 | 50 | 60 | 21 | 16.70 | 16.70 | 16.70 | 60.0 |
| Act 3 | 45.0 | 70 | 94,468 | 50 | 82 | 34 | 16.70 | 16.70 | 16.70 | 60.0 |
| Act 4 | 59.0 | 93 | 90,104 | 50 | 82 | 34 | 16.70 | 16.80 | 16.80 | 60.0 |
| Act 5 | 70.0 | 50 | 82,713 | 50 | 84 | 33 | 16.70 | 16.70 | 16.80 | 60.0 |
| **ALL ACTS** | — | **66** | **80,557** | **50** | **84** | **33** | **16.70** | **16.80** | **16.80** | **60.0** |

## Hosting on `0.0.0.0:8080` (Localhost, LAN, and Tailnet)

`server.mjs` is a zero-dependency Node.js static server for `dist/` with HTTP `Range` support (for streaming audio stems). By default it binds to `0.0.0.0:8080` and prints every reachable Localhost, LAN, and Tailscale Tailnet (`100.64.0.0/10`) URL on startup.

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

### Connecting Over Localhost, LAN, or Tailnet

- **Localhost (this machine):** `http://localhost:8080`
- **LAN (same Wi-Fi / Ethernet network):** use the `LAN (<interface>)` IPv4 address printed by `server.mjs` (for example `http://192.168.1.42:8080`). Ensure macOS Firewall allows incoming connections for `node` if enabled.
- **Tailnet (Tailscale devices anywhere):** use the `Tailnet` IPv4 address printed by `server.mjs` (for example `http://100.x.y.z:8080`) or your machine's MagicDNS hostname (`http://<machine-name>:8080`). To inspect your Tailscale IPv4 address in Nushell:

```nu
let ts_ip = (^tailscale ip -4 | str trim)
print $"http://($ts_ip):8080"
```

## Interactive Controls

### Director Showcase Controls

| Input | Action |
| --- | --- |
| `F` or `FLY [F]` | Enter / exit playable 6-DOF **Pilot Override** mode (restores Director Showcase on exit) |
| `Space` | Play / Pause (fires 20mm Vulcan cannon when in Pilot Override) |
| `1` – `5` | Switch camera (`1 Auto`, `2 Cockpit`, `3 Chase`, `4 Free Orbit`, `5 Bayhem`) |
| `H` | Toggle cockpit HUD overlay |
| `L` | Toggle LSD Chromatic Overdrive (`145%` / `AUTO`) |
| `Q` | Toggle Dynamic Resolution Scaler (`DRS: AUTO` / `DRS: NATIVE`) |
| `M` | Mute / Unmute audio |
| `R` | Restart 88-second sequence from `0:00` |
| Timeline Scrubber | Jump cleanly to any timestamp across all five acts |
| LSD Slider | Manually tune psychedelic overdrive (`0%` – `150%`; double-click to return to `AUTO`) |
| Mouse Drag / Scroll (`4 Orbit`) | Freely orbit and zoom around Viper-1 while flying |

### Pilot Override Controls (`F`)

| Input | Action |
| --- | --- |
| `Mouse` or `W` `A` `S` `D` / `Arrow Keys` | Pitch & roll flight steering (`Z` / `C` for manual rudder yaw) |
| `Shift` / `Ctrl` | Afterburner boost / airbrake |
| `LMB` or `Space` | Fire 20mm M61A1 Vulcan cannon |
| `RMB` or `E` | Launch AIM-9X Prism IR missile (when locked) |
| `X` | Deploy defensive flare burst |
| `1` – `5` | Switch camera viewpoint while flying (`2` Cockpit recommended) |
| `F` | Exit Pilot Override and return cleanly to Director Showcase |

## Project Layout

- `src/main.ts` — Renderer bootstrap, `compileAsync` shader pre-warm, zero-realloc 120 fps DRS, zero-allocation animation loop, Pilot Override wiring, FFT reactive wiring, UI controls, and `window.__DOGFIGHT_DEBUG__` telemetry.
- `src/flight/PilotController.ts` — Playable 6-DOF arcade-sim flight & combat controller (Vulcan cannon, AIM-9X Prism lock/launch, flares, bandit AI, incoming missile threats).
- `src/audio/AudioEngine.ts` — Web Audio mixer, 14-stem preloader, Sidewinder seeker lock & RWR warble synths, 3D Doppler flyby & wind-rush/G-strain layers, optional `?v2stems=1` loader, and real-time `AnalyserNode` FFT extractor.
- `src/ui/FighterHUD.ts` — 2D high-DPI canvas collimated cockpit HUD v2 (pitch ladder, FPM velocity vector, heading tape, target diamonds, LCOS gun pipper, off-boresight chevrons, RWR scope, missile threat warnings, 9G+ vignette).
- `src/aircraft/` — Merged lofted twin-tail hero & stealth bandit airframes, 2K PBR hull textures, `HeroCockpitInterior`, LEX condensation vortices, distant fighter LOD, GPU aeroelastic wings, and animated nozzles/afterburners.
- `src/environment/` — Early-Z twin-eclipse sky dome (`SkyAndClouds.ts`), `64³` 3D-noise half-res temporal clouds with god-rays/lightning, concentric radial Gerstner ocean with micro-ripples & wake (`OceanSurface.ts`), GPU-instanced basalt sea-stacks with surf foam (`SeaStacks.ts`), and single-draw GPU-instanced obsidian monolith rings (`Monoliths.ts`).
- `src/vfx/` — GPU-kinematic particle system (`GpuParticleSystem.ts`) with dirty-range uploads, instanced explosions/missiles/rings (`BayhemVFX.ts`), and batched volumetric smoke/wingtip/flare ribbons (`MissileTrails.ts`).
- `src/post/` — Half-float 2× MSAA `EffectComposer`, 4-level Dual-Kawase bloom, separable anamorphic streaks, half-resolution smoke pass, and fused cinema uber pass (luma edge AA, analytic motion blur, AgX/ACES, and LSD prism).
- `scripts/generate-v2-stems.mjs` — Optional `fal.ai` v2 SFX stem generator (`sfx_sonic_boom.mp3`, `sfx_rwr_warning.mp3`, `sfx_hull_impact.mp3`).
- `server.mjs` — Production static HTTP server (`0.0.0.0:8080`) with byte-range audio streaming and LAN/Tailnet address discovery.
- `tests/camera-smoothness.spec.mjs` — Headless follow-camera smoothness and anchor-handoff verification.
- `tests/visual.spec.mjs` — Static GLSL safety audit and headless Chrome WebGL2 visual/UI/Pilot Override verification suite (`make verify`).
- `tests/bench.spec.mjs` — Deterministic 5-act headless Chrome WebGL2 performance benchmark and v2 regression gates (`make bench`).
