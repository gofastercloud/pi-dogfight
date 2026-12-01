# STATUS

**Active Spec:** #37 — 60fps Perf Polish, Camera Shake Dial-Back, Vertical Seam Fix & Repo Cleanup
**In Flight:** #38 (land `perf/demo-60fps` & hygiene) · Queued: #39, #40, #41
**Previous Specs:** #21 — 120 FPS WebGL2 Overhaul (7/7 closed, PRs #29–#35) · #3 — 4× Photorealistic Overhaul (8/8 closed, PRs #12–#19)
**Repo:** `gofastercloud/pi-dogfight` (`public`, `autonomous`)
**Verify:** `make verify && make bench` (passing on `perf/demo-60fps`)

## Perf Baseline (`perf/demo-60fps` -> #38)
- **120 Hz Retina (`?perf`, DRS AUTO):** `P50 8.3–8.4 ms`, `P99 16.8–17.6 ms`, `0` shader compiles across all 20 cells.
- **Headless `make bench` (`1280×720 @ DPR 1`):** `112` avg draws, `212` Act 3 peak draws, `68,415` avg tris, `42` constant shader programmes, `p99 16.8 ms`.

## Spec #37 Tickets
- [ ] #38 — Land `perf/demo-60fps` onto `main`, close Specs #3 & #21, and clean up repo & `perf/demo-60fps` branch
- [ ] #39 — Harden `HalfResSmokePass`, `PostPipeline.dispose()`, zero-alloc light cap, and lazy `PerfProfiler` buffer (`Blocked by #38`)
- [ ] #40 — Dial back ambient speed camera shake (`0.13 -> 0.04`) and guard anchor-handoff velocity lead (`Blocked by #38`)
- [ ] #41 — Diagnose and fix vertical sky/ocean edge seam artefact at 27.6 s chase (`Blocked by #38`)

## Live Server
- `http://localhost:8080` · LAN `http://192.168.4.20:8080` · Tailnet `http://100.66.202.127:8080`
