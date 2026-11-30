# Perf baseline: explosions × camera × DRS (2026-12-01)

Captured in Dave's Chrome on this Mac with the new in-app profiler (`?perf`). Viewport 2544×876 CSS px at DPR 2 (5088×1752 drawing buffer, about 8.9 MP). The display runs at 120 Hz, so an 8.3 ms frame is the vsync floor. The target is P99 ≤ 16.7 ms; 17.0–17.6 ms is vsync jitter and counts as on budget.

Each window starts about 3 s before a kill and plays until the fireball has faded. Frame times are rAF intervals in ms.

## DRS NATIVE (DPR locked at 2.0)

| Window | auto | cockpit | chase | orbit | cinematic |
|---|---|---|---|---|---|
| W2 kill 24.5 s: p99 / max | 226 / 242 | 208 / 217 | 250 / 275 | 258 / 275 | 267 / 267 |
| W1 kill 37.1 s: p99 | 25.9 | 25.2 | 25.6 | 25.1 | 25.3 |
| W3+W4 twin 47.6/49.4 s: p99 | 34.1 | 25.5 | 41.6 | 25.4 | 58.3 |
| ACE supernova 69.45 s: p99 | 75.4 | 25.1 | 25.1 | 25.1 | 25.0 |

- The P50 is 16.7 ms in every cell. At native DPR 2 the GPU can't keep up with 120 Hz, so it settles at 60 and keeps dropping to 25–33 ms.
- In the full 88 s run in the auto camera, P99 is 83 ms and the worst frame is 233 ms.
- CPU work in the rAF callback has a P99 of 1.5–3.5 ms in every segment. **This is entirely GPU-bound.**

## DRS AUTO (default; DPR settles at 1.15–1.25)

| Window | auto | cockpit | chase | orbit | cinematic |
|---|---|---|---|---|---|
| W2 kill 24.5 s: p99 / max | **91.8 / 150** | **74.9 / 83** | **75.1 / 92** | **91.2 / 92** | **99.9 / 108** |
| W1 kill 37.1 s: p99 | 17.6 | 17.3 | 16.8 | 17.5 | 17.4 |
| W3+W4 twin: p99 | 17.6 | 17.1 | 17.2 | 17.4 | 17.5 |
| ACE supernova: p99 / max | **33.5 / 92** | 17.1 | 17.2 | 17.2 | 17.0 |

- The P50 is 8.3–8.4 ms, so it runs at the full 120 Hz most of the time.
- With DRS AUTO, P99 already meets 60 fps in 18 of the 20 cells. The two failures are the W2 aftermath in every camera and the supernova in the auto camera.

## Bottlenecks, ranked by evidence

1. **W2 kill aftermath, sim time 27.2–28.6 s (about 3 s after the kill).** This is the single biggest problem.
   - For about 1.5 s every frame takes 75–100 ms with DRS AUTO, and 225–275 ms with DRS NATIVE. It happens in all five cameras and repeats on every pass. It isn't a first-time shader compile: the shader-compile count stays at zero after the first pass.
   - CPU is about 1 ms. Draw calls (about 88–150) and triangles (about 69k) are normal. GPU timer queries read 120–500 ms.
   - Cost scales with pixel count: about 230 ms at DPR 2 against about 80 ms at DPR 1.15, roughly proportional to DPR².
   - **This points to fill-rate or overdraw, not geometry or the CPU.** The likely cause is the expanding fireball and debris-trail smoke puffs: 75 core puffs per explosion, each growing to about 1.2× the explosion scale and blended in a half-float target. They fill the screen as the hero or camera flies through. The W2 ocean shockwave (`triggerOceanShockwave`) is the other suspect.
2. **ACE supernova, auto camera only ("THERMOBARIC SUPERNOVA" shot, sim 70.8–73.9 s).**
   - With DRS AUTO, P99 is 33.5 ms with a 92 ms spike; with NATIVE, P99 is 75 ms. There are 3 live explosions and 170 core puffs, framed close up.
   - The other cameras stay on budget through the same blast, which again points to screen coverage and overdraw.
3. **Native DPR 2 baseline cost.**
   - Even away from explosions, the GPU needs about 27–30 ms per frame (timer-query P50) at 8.9 MP, so NATIVE can't hold 60 fps P99 anywhere.
   - DRS AUTO hides this by settling at DPR 1.15–1.25 and holding 120 Hz. That's fine for the demo, as long as the explosion spikes are fixed.

Secondary observations:
- In the W2 and W3 windows the profiler logged 3–17 small heap drops of more than 1 MB per segment. They line up with no spikes, so GC isn't a factor.
- There were no long tasks.

## Proposed next steps (not done yet)

1. **Confirm the W2 culprit.** Add a debug toggle per VFX layer (puffs, fireball core, debris trails, ocean shockwave, bloom), replay sim 27–29 s and read the profiler's GPU time for each.
2. **Likely fix:** render the explosion smoke and fireball into a half- or quarter-resolution offscreen target and composite it, as the clouds already are. Also cap the puff screen-space size, and fade puffs out when the camera is inside them. Both reduce overdraw without changing the look at normal distances.
3. **Make DRS react to spikes:** respond to a single over-budget frame, or pre-emptively lower DPR when a big explosion spawns. Its current 24-frame averaging window means it reacts too late to a 1.5 s GPU spike.
4. **Re-capture** after each change with `?perf`, or the same in-page script, to confirm P99 ≤ 16.7 ms in all 20 window × camera cells.

GPU timer-query values on ANGLE/Metal read higher than the frame interval. Use them to compare segments, not as exact milliseconds.
