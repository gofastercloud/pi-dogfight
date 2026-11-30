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
if (failed && !REPORT_ONLY) {
  console.error(`${failed} camera case(s) judder under uneven frame pacing (ratio > ${MAX_JITTER_RATIO}).`);
  process.exit(1);
}
