# Follow-camera judder: cause and fix (2026-12-01)

## Symptom
On the external views (chase, cinematic, and auto director shots) the camera jerked along the follow path even at a high frame rate.

## Cause
1. World-space damping of a fast target: `CameraDirector` damped the camera's world position towards a target attached to a jet doing 86 to 180 m/s. An exponential follower trails a moving target by about v/k − v·dt/2, so the trailing distance changed with every frame-time wobble. Each dropped or late frame nudged the jet's position in frame by up to several metres. The look point had the same problem.
2. Coarse arc-length table: `getPointAt()` used three.js's default 200-entry table over the 7.6 km hero path. That gives a speed step every ~0.44 s, with path acceleration spikes up to ~2,900 m/s². The jets surged along their path.
3. Smaller issues: up-vector and FOV smoothing were not frame-rate independent, damping had an 8 ms dt floor, and shot timing used the post-increment timeline time while the jets were posed at the pre-increment time.

Frame pacing on the Mac is uneven enough to trigger (1). In Chrome at `?perf`, 2 to 40% of frames ran more than 1.5× the median frame time, with frame-time P99 of 17 to 50 ms.

## Fix (camera and timing only)
- `src/choreography/CameraDirector.ts`:
  - The smoothed camera and look points ride rigidly with an anchor (the hero, or the featured missile on missile-cam shots), so only the framing offset is damped.
  - Damping uses the exact solution for a target moving linearly over the frame, so trailing distance no longer depends on dt.
  - Up and FOV smoothing are frame-rate independent, and the dt floor is gone.
- `src/choreography/Choreography.ts`:
  - All flight curves use a 4,000-entry arc-length table. Path acceleration P99 drops from 480 to 142 m/s² and the maximum from 2,865 to 589 m/s², which is the path's real curvature.
  - The camera frames the same timeline instant the jets were posed at.

## Evidence
`node tests/camera-smoothness.spec.mjs` (added to `make verify`) drives the real `CameraDirector` headlessly. It compares a perfect 120 Hz cadence with a jittery one (±0.6 ms, 8% dropped frames) and reports the hero's P99 acceleration on screen and in camera space. The ratio is uneven ÷ even, and 1.0 means pacing has no effect.

| Case | Before | After |
|---|---|---|
| chase | 1,646× | 0.14× |
| cinematic | 213× | 1.00× |
| auto: low sea skim | 181× | 1.01× |
| auto: canyon merge | 203× | 1.01× |
| auto: monolith reveal | 15× | 1.01× |
| auto: cobra orbit | 18× | 1.01× |

## Not changed (updated: ambient speed shake dialled back)
The camera shake previously had an always-on speed component of `speedIntensity × 0.13 m` at 7 to 13 Hz during playback (~±4 to 5 px of constant buzz on external views, separate from explosion shake). That ambient speed shake has now been dialled back from `0.13` to `0.04` (`speedIntensity × 0.04 m`, a subtle micro-buzz) while keeping explosion and shockwave shake (`cameraShake × 2.25 m`) unchanged.
