# Handoff: 60 fps P99 demo goal (2026-12-01)

State: `perf/demo-60fps` (`73d7f9b`) landed onto `main` via Spec `#37` (`#38`).

## Done
- `src/debug/PerfProfiler.ts`: overlay (`?perf` or P key), K to record a segment, EXPORT button.
- Profiler wiring in `src/main.ts`.
- `BayhemVFX.activeExplosionCount`.
- `tests/perf-capture.mjs` and the `make perf-capture` target.
- Baseline report: `docs/perf-baseline-2026-12-01.md`.

## Done 2026-12-01 (second thread)
Steps 1 to 3 below are done; results and remaining issues are in `docs/perf-smoke-fix-2026-12-01.md`. All 20 DRS AUTO cells now have P99 of 16.8 to 17.7 ms. Next: DRS resize hitches (step 4 reframed; see that doc).

## Approved by Dave ("Go")
1. Confirm the culprit:
   - Add per-layer debug toggles on `__DOGFIGHT_DEBUG__` for puffs, fireball core, debris trails, ocean shockwave, and bloom.
   - Replay sim 27 to 29 s (the W2 aftermath) and read the profiler's GPU ms for each layer.
2. Fix the overdraw:
   - Composite smoke and fireball from a half- or quarter-resolution offscreen target.
   - Cap puff screen-space size.
   - Fade puffs when the camera is inside them.
3. Re-capture before and after: DRS native and auto, 5 cameras × 4 windows.
4. Then propose making DRS react to single-frame spikes.

## How to measure
1. Dave starts the server himself (Nushell): `with-env { HOST: "127.0.0.1" } { node server.mjs }`.
2. The agent runs `./node_modules/.bin/vite build`, which works in the sandbox. The server serves `dist/` from disk.
3. The agent drives Dave's Chrome through the Claude in Chrome extension at `http://127.0.0.1:8080/?perf` and clicks launch.
4. The agent runs an in-page async loop over `__DOGFIGHT_DEBUG__`: `seek`, `setCamera`, `setDrsMode`, `startCapture`, and `stopCapture`. It polls the results in calls of 30 s or less.
   - Seek about 3 s before each kill: 21.5, 34, 44.5, and 66.4 s.
   - If `!isPlaying`, dispatch keydown `r` first, because the finale stops playback.

The sandbox cannot do any of these:
- curl localhost
- launch Chrome
- bind ports
- run the visual step of `make verify`

Do not push, merge, or open a PR without asking Dave.
