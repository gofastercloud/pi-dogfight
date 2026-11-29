# STATUS

**Active Spec:** #21 — 120 FPS WebGL2 Performance Overhaul & Cutting-Edge 3D Animation (COMPLETE)
**Previous Spec:** #3 — 4× Photorealistic Overhaul (8/8 merged, PRs #12–#19)
**Repo:** `gofastercloud/pi-dogfight` (`public`, `autonomous`)
**Verify:** `make verify && make bench` (all green on integrated `main`)

## Merged (Spec #21: 7 / 7 — Backlog Drained)
- #22 -> PR #29 — Live `getPerfStats()` telemetry & 5-act WebGL benchmark (`make bench`)
- #25 -> PR #30 — Dual-Kawase bloom, fused uber post-pass & analytic camera motion blur
- #24 -> PR #31 — 64³ 3D Worley-Perlin `Data3DTexture`, early-Z sky & 0.5× temporal clouds
- #23 -> PR #32 — Kill canopy transmission double-pass, merged fighters & GPU aeroelasticity
- #26 -> PR #33 — GPU-kinematic ballistic particles, dirty-range uploads & instanced flares/cores
- #27 -> PR #34 — Concentric radial ocean LOD & batched sea-stack mist
- #28 -> PR #35 — Adaptive DRS (`AUTO`/`NATIVE` + `Q`), `compileAsync`, HUD opts & bench docs

## Cumulative Benchmark Delta (`make bench`, 1280×720 @ DPR 1)
- Avg draws: `445 -> 116` (`-73.9%`) · Peak Act 3 draws: `1,067 -> 213` (`-80.0%`)
- Avg triangles: `265,518 -> 69,075` (`-74.0%`) · Shader programmes: `82 -> 41` constant (`-50.0%`)
- Geometries: `348 -> 147` (`-57.8%`) · Ring-buffer `p99`: `66.7ms -> 16.8ms` (`-74.8%`)

## Live Server
- `http://localhost:8080` · LAN `http://192.168.4.20:8080` · Tailnet `http://100.66.202.127:8080`
