# STATUS

**Active Spec:** None — Backlog Drained (`ready-for-agent`: 0, `in-progress`: 0, `needs-human`: 0)
**Latest Spec:** #37 — 60fps Perf Polish, Shake Dial-Back, Vertical Seam Fix & Hygiene (COMPLETE, PRs #42–#45)
**Previous Specs:** #21 — 120 FPS WebGL2 Overhaul (7/7, PRs #29–#35) · #3 — 4× Photorealistic Overhaul (8/8, PRs #12–#19)
**Repo:** `gofastercloud/pi-dogfight` (`public`, `autonomous`)
**Harness:** `groundhog-agency` Spec #117 (`claude`, `antigravity`, `codex` — `ok: no drift`; `.ws/` CoW workspaces excluded; 0 extra worktrees/branches; 0 open issues/PRs)
**Verify:** `make verify` (tsc, vite build, camera-smoothness, visual — all green) · `make bench` (green on `main`)

## Merged (Spec #37: 4 / 4 — Backlog Drained)
- #38 -> PR #42 — Land `perf/demo-60fps` onto `main`, gitignore `.claude/launch.json`, close `#3` & `#21`, delete `perf/demo-60fps`
- #40 -> PR #43 — Dial back ambient speed shake (`0.13 -> 0.04`), guard anchor-handoff velocity lead & regression tests
- #39 -> PR #44 — `PostPipeline.smokePass.dispose()`, HDR/layer-31/`try-finally` hardening, zero-alloc light sort & lazy profiler
- #41 -> PR #45 — Fix `AnamorphicPass` hard horizontal margin zero-cutoff seam at 27.6 s chase & add regression guard

## Perf & Benchmark Summary
- **120 Hz Retina (`?perf`, DRS AUTO):** `P50 8.3–8.4 ms`, `P99 16.8–17.6 ms`, `0` shader compiles across all 20 cells.
- **Headless `make bench` (`1280×720 @ DPR 1`):** `112` avg draws, `212` Act 3 peak, `68,421` avg tris, `42` constant programmes, `p99 16.8 ms`.

## Live Server
- `http://localhost:8080` · LAN `http://192.168.4.20:8080` · Tailnet `http://100.66.202.127:8080`
