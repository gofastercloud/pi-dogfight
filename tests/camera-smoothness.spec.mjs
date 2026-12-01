#!/usr/bin/env node
/**
 * Headless follow-camera smoothness check (no browser, no GPU).
 *
 * Bundles the real CameraDirector with esbuild (already installed via vite), flies a
 * stand-in hero at demo speed along a curved path, and drives the director with two
 * frame-time traces at the same average rate:
 *   - "even":   a perfect 120 Hz cadence (8.33 ms every frame)
 *   - "uneven": 120 Hz with ±0.6 ms rAF jitter and ~8% dropped frames (16.7 ms)
 *
 * For every frame we take the hero's time-normalised acceleration twice: on screen
 * (px/s² in a 1920×1080 viewport) and in camera space (m/s², which also catches
 * judder along the line of sight, as in the tail chase). On a smooth follow camera the hero's
 * on-screen motion should not care about frame pacing, so the uneven trace's p99
 * screen acceleration should stay close to the even trace's. Judder shows up as a
 * large ratio between them.
 *
 * Usage: node tests/camera-smoothness.spec.mjs          (exits 1 on failure)
 *        node tests/camera-smoothness.spec.mjs --report (print numbers, never fail)
 */
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_ONLY = process.argv.includes('--report');
// The uneven trace may add at most this much p99 screen acceleration over the even one.
const MAX_JITTER_RATIO = 1.5;

const entry = `
export * as THREE from 'three';
export { CameraDirector } from './src/choreography/CameraDirector.ts';
`;
const out = await build({
  stdin: { contents: entry, resolveDir: ROOT, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
});
const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'camsmooth-'));
const bundlePath = path.join(dir, 'bundle.mjs');
writeFileSync(bundlePath, out.outputFiles[0].text);
const { THREE, CameraDirector } = await import(pathToFileURL(bundlePath).href);
rmSync(dir, { recursive: true, force: true });

// Deterministic PRNG so the uneven trace is identical on every run.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTrace(kind, seconds) {
  const frame = 1 / 120;
  const rand = mulberry32(1234);
  const dts = [];
  let total = 0;
  while (total < seconds) {
    let dt = frame;
    if (kind === 'uneven') {
      dt += (rand() - 0.5) * 0.0012;
      if (rand() < 0.08) dt = frame * 2;
    }
    dts.push(dt);
    total += dt;
  }
  return dts;
}

// Stand-in hero: high above the clearance volumes, ~180 m/s on a gentle S-turn.
function makeJet() {
  const group = new THREE.Object3D();
  const cockpitAnchor = new THREE.Object3D();
  cockpitAnchor.position.set(0, 1.2, -3.5);
  group.add(cockpitAnchor);
  return { group, cockpitAnchor, alive: true, velocity: new THREE.Vector3() };
}
const _fwd = new THREE.Vector3();
const _look = new THREE.Vector3();
const _m = new THREE.Matrix4();
function poseJet(jet, t, lateral = 0) {
  const speed = 180;
  const x = 4000 + Math.sin(t * 0.35) * 260 + lateral;
  const y = 1400 + Math.sin(t * 0.21) * 60;
  const z = 3000 - speed * t;
  const dx = Math.cos(t * 0.35) * 0.35 * 260;
  const dy = Math.cos(t * 0.21) * 0.21 * 60;
  _fwd.set(dx, dy, -speed).normalize();
  jet.group.position.set(x, y, z);
  _look.copy(jet.group.position).add(_fwd);
  _m.lookAt(jet.group.position, _look, new THREE.Vector3(0, 1, 0));
  jet.group.quaternion.setFromRotationMatrix(_m);
  jet.group.updateMatrixWorld(true);
}

function run(mode, shotTime, kind) {
  const director = new CameraDirector();
  const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.8, 50000);
  const hero = makeJet();
  const bandits = [0, 1, 2, 3].map(() => makeJet());
  const ace = makeJet();
  const ctx = {
    time: shotTime,
    realTime: 0,
    dt: 1 / 120,
    mode,
    forceSnap: true,
    isPlaying: false, // keep the deliberate speed shake out of the measurement
    isPreLaunchIdle: false,
    hero,
    bandits,
    ace,
    featuredMissile: null,
    supernovaFocus: new THREE.Vector3(4000, 1500, 0),
    w2KillPos: new THREE.Vector3(4000, 1400, 2000),
    cameraShake: 0,
    speedIntensity: 0.5,
    shockImpact: 0,
  };

  const dts = makeTrace(kind, 3.0);
  const ndc = new THREE.Vector3();
  const cam = new THREE.Vector3();
  const samples = [];
  let t = 0;
  for (let i = 0; i < dts.length; i++) {
    const dt = dts[i];
    t += dt;
    poseJet(hero, t);
    bandits.forEach((b, k) => poseJet(b, t + 0.6, 80 + k * 40));
    poseJet(ace, t + 0.8, -120);
    ctx.dt = dt;
    ctx.time = shotTime + Math.min(t, 0.9); // stay inside one director shot
    ctx.realTime = t;
    director.update(ctx, camera);
    ctx.forceSnap = false;
    camera.updateMatrixWorld(true);
    ndc.copy(hero.group.position).project(camera);
    cam.copy(hero.group.position).applyMatrix4(camera.matrixWorldInverse);
    samples.push({ t, dt, x: ndc.x * 960, y: ndc.y * 540, cx: cam.x, cy: cam.y, cz: cam.z });
  }

  return { px: p99Accel(samples, ['x', 'y']), m: p99Accel(samples, ['cx', 'cy', 'cz']) };
}

function p99Accel(samples, keys) {
  // Skip the first second so the follow damping has settled after the snap.
  const acc = [];
  for (let i = 2; i < samples.length; i++) {
    if (samples[i].t < 1.0) continue;
    const a = samples[i - 2];
    const b = samples[i - 1];
    const c = samples[i];
    const h = (b.dt + c.dt) / 2;
    let sq = 0;
    for (const k of keys) {
      const d = ((c[k] - b[k]) / c.dt - (b[k] - a[k]) / b.dt) / h;
      sq += d * d;
    }
    acc.push(Math.sqrt(sq));
  }
  acc.sort((p, q) => p - q);
  return acc[Math.floor(acc.length * 0.99)];
}

const CASES = [
  { label: 'chase', mode: 'chase', time: 10 },
  { label: 'cinematic', mode: 'cinematic', time: 10 },
  { label: 'auto: low sea skim', mode: 'auto', time: 1 },
  { label: 'auto: canyon merge', mode: 'auto', time: 15 },
  { label: 'auto: monolith reveal', mode: 'auto', time: 39 },
  { label: 'auto: cobra orbit', mode: 'auto', time: 57 },
];

let failed = 0;
const f = (v, d) => v.toFixed(d).padStart(8);
console.log('hero acceleration p99, even 120 Hz -> uneven pacing (screen px/s² | camera-space m/s²)');
for (const c of CASES) {
  const even = run(c.mode, c.time, 'even');
  const uneven = run(c.mode, c.time, 'uneven');
  // Floors stop a near-zero even baseline from turning noise into a huge ratio.
  const ratio = Math.max(uneven.px / Math.max(even.px, 1), uneven.m / Math.max(even.m, 0.05));
  const ok = ratio <= MAX_JITTER_RATIO;
  if (!ok) failed++;
  console.log(
    `  ${ok ? 'ok  ' : 'FAIL'} ${c.label.padEnd(22)} px ${f(even.px, 0)} ->${f(uneven.px, 0)}   m ${f(even.m, 2)} ->${f(
      uneven.m,
      2,
    )}   worst ratio ${ratio.toFixed(2)}`,
  );
}

function measureTarget(ctx) {
  const probeDir = new CameraDirector();
  const probeCam = new THREE.PerspectiveCamera(64, 16 / 9, 0.8, 50000);
  probeDir.update({ ...ctx, forceSnap: true, isPlaying: false }, probeCam);
  return probeCam.position.clone();
}

function checkHandoffStep(label, director, camera, ctx) {
  const prevPos = camera.position.clone();
  const targetPos = measureTarget(ctx);
  director.update(ctx, camera);
  const nextPos = camera.position.clone();

  const step = nextPos.clone().sub(prevPos);
  const toTarget = targetPos.clone().sub(prevPos);
  const distBefore = toTarget.length();
  const distAfter = targetPos.distanceTo(nextPos);
  // Projection along unit direction toward the new target: must be positive (no backward kick),
  // strictly closer without overshooting, and collinear (no lateral pull toward stale prevDesiredPos).
  const forwardMove = distBefore > 1e-4 ? step.dot(toTarget) / distBefore : 0;
  const lateralSq = Math.max(0, step.lengthSq() - forwardMove * forwardMove);
  const lateral = Math.sqrt(lateralSq);
  const ok = distBefore > 1 && forwardMove > 0 && distAfter < distBefore && lateral < 1e-3;
  if (!ok) failed++;
  console.log(
    `  ${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(28)} dist ${f(distBefore, 2)} ->${f(distAfter, 2)}   toward ${f(
      forwardMove,
      3,
    )} m  lat ${lateral.toFixed(4)}`,
  );
}

console.log('anchor handoff smoothness (no backward velocity-lead kick)');
{
  const director = new CameraDirector();
  const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.8, 50000);
  const hero = makeJet();
  const bandits = [0, 1, 2, 3].map(() => makeJet());
  const ace = makeJet();
  poseJet(hero, 1.0);
  bandits.forEach((b, k) => poseJet(b, 1.6, 80 + k * 40));
  poseJet(ace, 1.8, -120);

  const missileA = {
    alive: true,
    pos: hero.group.position.clone().add(new THREE.Vector3(60, 20, -180)),
    vel: new THREE.Vector3(0, 0, -240),
  };
  // Place missileB so its desired camera offset sits just ahead of the mid-ease position,
  // exposing any velocity-lead kick from the prior target on handoff or pooled reuse.
  const missileB = {
    alive: true,
    pos: hero.group.position.clone().add(new THREE.Vector3(-40, 10, -80)),
    vel: new THREE.Vector3(0, 0, -240),
  };

  const ctx = {
    time: 45.0,
    realTime: 1.0,
    dt: 1 / 120,
    mode: 'auto',
    forceSnap: true,
    isPlaying: false,
    isPreLaunchIdle: false,
    hero,
    bandits,
    ace,
    featuredMissile: null,
    supernovaFocus: new THREE.Vector3(4000, 1500, 0),
    w2KillPos: new THREE.Vector3(4000, 1400, 2000),
    cameraShake: 0,
    speedIntensity: 0,
    shockImpact: 0,
  };

  // Start snapped in Shot 8, then transition into Shot 9 (hard cut) and step once toward Shot 9
  // hero framing, OR start in Shot 12 (63.4 -> 65.5) where desiredPos advances relative to hero.
  // First test Shot 9: hero -> missile A -> hero -> missile B -> pooled jump > 60 m.
  director.update(ctx, camera);
  ctx.forceSnap = false;

  // Hero -> Missile A handoff
  ctx.featuredMissile = missileA;
  checkHandoffStep('handoff: hero -> missile', director, camera, ctx);

  // Missile A -> Hero handoff while camera is still mid-ease toward missile A
  ctx.featuredMissile = null;
  checkHandoffStep('handoff: missile -> hero', director, camera, ctx);

  // Hero -> Missile B handoff while camera is mid-ease toward hero (note smoothPos is near hero,
  // prevDesiredPos is at hero, so shift hero slightly or place missileB near smoothPos? Even better:
  // after Missile A -> Hero, smoothPos is ~14m from hero toward missileA, while prevDesiredPos is hero;
  // placing missileB 25m toward missileA puts targetPos on the far side of smoothPos from prevDesiredPos!)
  missileB.pos.copy(hero.group.position).add(new THREE.Vector3(8, 8, -22));
  ctx.featuredMissile = missileB;
  checkHandoffStep('handoff: hero -> missile B', director, camera, ctx);

  // Pooled missile reuse: jump missileB >60 m away, step once so prevDesiredPos != smoothPos,
  // then jump >60 m across to the opposite side of smoothPos (reused slot) and verify no backward kick.
  missileB.pos.add(new THREE.Vector3(80, 0, -120));
  director.update(ctx, camera);
  missileB.pos.add(new THREE.Vector3(-95, 0, 145));
  checkHandoffStep('handoff: pooled jump >60m', director, camera, ctx);
}

console.log('ambient speed shake dial-back & explosion shake preservation');
{
  const hero = makeJet();
  const bandits = [0, 1, 2, 3].map(() => makeJet());
  const ace = makeJet();
  poseJet(hero, 1.0);
  bandits.forEach((b, k) => poseJet(b, 1.6, 80 + k * 40));
  poseJet(ace, 1.8, -120);

  const makeShakeCtx = (isPlaying, speedIntensity, cameraShake, realTime) => ({
    time: 10,
    realTime,
    dt: 1 / 120,
    mode: 'chase',
    forceSnap: true,
    isPlaying,
    isPreLaunchIdle: false,
    hero,
    bandits,
    ace,
    featuredMissile: null,
    supernovaFocus: new THREE.Vector3(4000, 1500, 0),
    w2KillPos: new THREE.Vector3(4000, 1400, 2000),
    cameraShake,
    speedIntensity,
    shockImpact: 0,
  });

  let maxAmbientAxis = 0;
  let maxBlastAxis = 0;
  const dir = new CameraDirector();
  const cam = new THREE.PerspectiveCamera(64, 16 / 9, 0.8, 50000);
  for (let i = 0; i < 60; i++) {
    const rt = i * 0.037;
    const baseSpeed = measureTarget(makeShakeCtx(false, 1, 0, rt));
    dir.update(makeShakeCtx(true, 1, 0, rt), cam);
    maxAmbientAxis = Math.max(
      maxAmbientAxis,
      Math.abs(cam.position.x - baseSpeed.x),
      Math.abs(cam.position.y - baseSpeed.y),
      Math.abs(cam.position.z - baseSpeed.z),
    );
    const baseZero = measureTarget(makeShakeCtx(false, 0, 0, rt));
    dir.update(makeShakeCtx(true, 0, 1, rt), cam);
    maxBlastAxis = Math.max(
      maxBlastAxis,
      Math.abs(cam.position.x - baseZero.x),
      Math.abs(cam.position.y - baseZero.y),
      Math.abs(cam.position.z - baseZero.z),
    );
  }
  const ambientOk = maxAmbientAxis > 0.01 && maxAmbientAxis <= 0.041;
  const blastOk = maxBlastAxis > 1.5 && maxBlastAxis <= 2.26;
  if (!ambientOk) failed++;
  if (!blastOk) failed++;
  console.log(`  ${ambientOk ? 'ok  ' : 'FAIL'} ambient speed shake maxAxis=${maxAmbientAxis.toFixed(4)} (expect <= 0.04)`);
  console.log(`  ${blastOk ? 'ok  ' : 'FAIL'} explosion shake maxAxis=${maxBlastAxis.toFixed(4)} (expect ~2.25)`);
}

if (failed && !REPORT_ONLY) {
  console.error(`${failed} camera smoothness check(s) failed.`);
  process.exit(1);
}
