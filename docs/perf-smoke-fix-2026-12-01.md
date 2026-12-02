# Smoke overdraw fix: before and after (2026-12-01)

Same machine and method as `docs/perf-baseline-2026-12-01.md`: Dave's Chrome, 2544×876 CSS px, DPR 2 native, 120 Hz display. DRS AUTO unless noted. Frame times are rAF intervals in ms. Target P99 ≤ 16.7 ms; 17.0 to 17.6 ms is 120 Hz vsync jitter and counts as on budget.

## Culprit (confirmed by layer toggles)

W2 aftermath, chase camera, DRS NATIVE, sim 21.5 to 29.5 s:

| Layers hidden | P99 | Max |
|---|---|---|
| none | 225 | 250 |
| smoke/fireball puffs | 25.1 | 25.3 |
| missile/flare ribbons | 208 | 234 |
| decoy flare sprites | 225 | 242 |

Supernova, auto camera, NATIVE: P99 drops from 75 to 25.4 with puffs hidden. Puffs alone explain both failures. About 450 explosion puffs (stage 2 fireball + stage 3 smoke canopy, up to ~120 world units across) are on screen when the hero and camera fly through the W2 cloud about 3 s after the kill, and each runs a 3× fbm shader.

## What changed

1. Puff overdraw guards (`PUFF_VERT` in `src/vfx/GpuParticleSystem.ts`): puffs fade out and are culled before rasterisation when the camera is inside them (0.6 to 1.6 puff radii) or when their on-screen radius passes 45 to 90 % of half the viewport height. Both checks are DPR-independent.
2. Cheaper puff shader (`PUFF_FRAG`): one fbm with an analytic gradient replaces three fbm calls used for finite differences, with near-identical noise and lighting.
3. Half-resolution smoke (`src/post/HalfResSmokePass.ts`): while explosion-sized puffs are alive, puffs render into a half-res premultiplied target with a soft depth test against the resolved scene depth, then composite at full res. Sparks, flares, core flashes, and missile/flare ribbons (previously drawn after puffs) are redrawn after the composite, so draw order is unchanged. The rest of the time puffs render forward as before, so ordinary frames pay nothing extra.

A/B switches on `window.__DOGFIGHT_DEBUG__`: `setVfxLayer(layer, visible)`, `setPuffGuards(nearFade, nearInner, nearOuter, capStart, capEnd)`, `setSmokeMode('auto'|'on'|'off')`, `setSmokeScale(0.5)`.

## After: DRS AUTO, 5 cameras × 4 windows, P99 / max (ms)

| Window | auto | cockpit | chase | orbit | cinematic |
|---|---|---|---|---|---|
| W2 kill 24.5 s | 17.4 / 99.9 | 17.4 / 50 | 17.5 / 50 | 17.6 / 42 | 17.7 / 42 |
| W1 kill 37.1 s | 17.2 / 17.6 | 17.4 / 17.6 | 17.3 / 17.6 | 17.1 / 50 | 17.2 / 58 |
| W3+W4 twin | 17.3 / 17.6 | 17.5 / 17.7 | 17.6 / 17.7 | 17.6 / 49 | 17.5 / 58 |
| ACE supernova | 17.5 / 58 | 17.0 / 50 | 16.8 / 50 | 16.9 / 58 | 16.8 / 50 |

P50 is 8.3 to 8.6 ms in every cell (full 120 Hz). Before this fix, W2 was 75 to 100 ms P99 in every camera and the supernova in the auto camera was 33.5 ms.

Same page load with the fix switched off (`setSmokeMode('off')`, guards off; the cheaper shader stays in):

| | auto | cockpit | chase | orbit | cinematic |
|---|---|---|---|---|---|
| W2, fix off: P99 | 59.2 | 50.0 | 58.3 | 58.6 | 58.3 |
| W2, fix on: P99 | 16.9 to 17.7 * | 17.1 | 17.1 | 17.3 | 17.6 |

\* The first fix-on auto run hit 25 ms because of a one-off shader compile at sim 27.4 s; three reruns gave 16.9, 17.7, and 17.7.

Supernova, auto camera: 25.3 off to 17.6 on.

## Follow-up: shader compiles and DRS hitches (same day)

Three more changes, all in `src/main.ts`:

1. No more shader compiles mid-demo: the first-kill stutter was 13 programmes relinking. Two causes drove it: the kill's explosion light was a 7th point light on top of six live fighters (padding only covered up to 6), and the half-res smoke and overlay passes render on camera layers 1 and 2 where the lights (layer 0) were not counted, so they needed zero-light programme variants that `compileAsync` never built. Fix: lights beyond 6 are switched off for the frame (explosion flashes first, then the nearest afterburners win), and every light is enabled on all layers. `shaderCompiles` is now 0 in all 20 cells.
2. DRS stops churning: AUTO now starts at its floor (DPR 1.15) instead of native 2.0, which removed five or six step-downs in the first seconds. After any step-down, AUTO will not climb above the level it fell to (reset on window resize or DRS mode change), so it no longer steps up in a quiet stretch only to step down at the next kill.
3. Half-res smoke stays on for the whole life of an explosion: supernova puffs are under the "large puff" threshold, so the pass was switching off mid-supernova and P99 went back to 25 ms.

### After, DRS AUTO, fresh page load, P99 / max (ms)

| Window | auto | cockpit | chase | orbit | cinematic |
|---|---|---|---|---|---|
| W2 kill 24.5 s | 17.5 / 50 | 16.8 / 17.3 | 16.9 / 17.4 | 16.9 / 17.6 | 17.6 / 17.7 |
| W1 kill 37.1 s | 17.6 / 17.6 | 17.6 / 17.6 | 17.1 / 17.6 | 16.8 / 17.6 | 16.8 / 17.5 |
| W3+W4 twin | 17.6 / 17.7 | 17.6 / 17.7 | 17.6 / 17.7 | 17.3 / 17.7 | 16.8 / 17.6 |
| ACE supernova | 17.5 / 17.6 | 17.5 / 17.8 | 17.5 / 17.7 | 17.4 / 17.7 | 16.8 / 17.6 |

P50 is 8.3 to 8.4 ms everywhere, with 0 shader compiles. 19 of 20 cells have no frame over 17.8 ms. The one exception is the first explosion after a page load: DRS has climbed to 1.25 in the lead-in, the kill costs two 42 ms frames at that level, and the step back down costs one 50 ms frame. After that DRS holds 1.15 for the session. These runs include the camera framing and shake changes from the camera-judder work, which were in the same working tree.

## What's left

- ~~Single-frame hitches of 40 to 60 ms when DRS changes resolution.~~ Fixed above; one learning step-down remains at the first explosion. Original note: single-frame hitches of 40 to 60 ms when DRS changes resolution. In each window DRS steps up to DPR 1.25 in the quiet lead-in, then back down at the kill. Each step reallocates the post-processing targets and drops one or two frames. That is under 1 % of frames, so P99 holds, but it is visible. With the smoke fixed, DRS no longer needs to react faster. The better fix is to stop it stepping up shortly before scripted kills, or to make resizes cheaper. Not done yet.
- ~~The first kill after a page load adds one longer frame (75 to 100 ms).~~ Fixed above. Original note: the first kill after a page load adds one longer frame (75 to 100 ms). It is a shader compile: 13 programmes link at the W2 kill (sim 24.5 s) and one more at 27.4 s, so `compileAsync` is not covering some explosion material variants. Not identified yet; pre-warming those materials should remove it.
- DRS NATIVE (DPR 2) still cannot hold 60 fps anywhere: the base scene costs about 25 ms per frame at 8.9 MP. AUTO is the demo setting.
- The puff near-fade removes the moment where the camera is buried in dark smoke at about 27.6 s (`docs/perf-shots/w2-27.6s-chase-before.jpg` vs `-after.jpg`). Smoke at middle distance looks much the same (only very large on-screen puffs are faded). If you want more smoke in that shot, raise `PUFF_SIZE_CAP_END` or lower `PUFF_NEAR_INNER_RADII`. The cost goes up quickly.
- ~~There are vertical hard edges in the sky at about 27.6 s, chase camera. They are still there with puffs hidden, so they come from something else. They were previously covered by the smoke.~~ Fixed in `src/post/AnamorphicPass.ts`: `ANAMORPHIC_BLUR_FRAG`'s `sampleSafe()` hard-clipped out-of-bounds wide-stride blur taps (`uv.x < 0.0 || uv.x > 1.0`) to `0.0`, producing full-height vertical luminance steps across sky and ocean when bright solar or flare highlights reached the viewport margins. Replaced with half-texel-clamped sampling and a smooth boundary falloff (`smoothstep`) with zero extra draws or render targets, and added a regression check at `t = 27.6 s` (`chase`) in `tests/visual.spec.mjs`.
- `make verify` (TypeScript, Vite build, `tests/camera-smoothness.spec.mjs`, and `tests/visual.spec.mjs`) and `make bench` ran on `73d7f9b` and passed with zero errors (`112` avg draws, `68,415` tris, `42` constant programmes).
