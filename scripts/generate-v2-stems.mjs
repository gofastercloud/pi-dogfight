#!/usr/bin/env node
/**
 * Optional fal.ai v2 Audio Stem Generator for pi-dogfight
 *
 * Generates upgraded kinetic SFX stems into public/audio/:
 *   - public/audio/sfx_sonic_boom.mp3  (supersonic Mach boom transient)
 *   - public/audio/sfx_rwr_warning.mp3 (incoming missile RWR spike warble loop)
 *   - public/audio/sfx_hull_impact.mp3 (20mm metallic hull-impact ricochet ping)
 *
 * Zero runtime dependencies (uses Node.js built-in fetch, fs, path, url).
 * Note: AudioEngine.ts works 100% offline via procedural Web Audio synthesis
 * without these files. When generated, enable them with `?v2stems=1` or
 * `new AudioEngine({ enableOptionalStems: true })`.
 *
 * Usage:
 *   FAL_KEY=<your-fal-api-key> node scripts/generate-v2-stems.mjs [--force] [--dry-run]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT_DIR, 'public', 'audio');

const FAL_MODEL = process.env.FAL_AUDIO_MODEL || 'fal-ai/stable-audio';
const FAL_ENDPOINT = `https://fal.run/${FAL_MODEL}`;

const V2_STEMS = [
  {
    filename: 'sfx_sonic_boom.mp3',
    durationSeconds: 3,
    prompt:
      'Supersonic fighter jet Mach sonic boom N-wave double crack followed by deep sub-bass atmospheric shockwave rumble, cinematic sound design, clean dry SFX, no music',
  },
  {
    filename: 'sfx_rwr_warning.mp3',
    durationSeconds: 4,
    prompt:
      'Modern fighter jet cockpit RWR radar warning receiver incoming missile launch spike warble, urgent high-pitched pulsing electronic tone, clean avionics SFX, no music',
  },
  {
    filename: 'sfx_hull_impact.mp3',
    durationSeconds: 2,
    prompt:
      '20mm autocannon rounds striking aircraft titanium fuselage with sharp metallic ricochet pings and heavy kinetic armour thud, cinematic combat SFX, no music',
  },
];

function printUsage(stream = process.stdout) {
  stream.write(
    [
      'pi-dogfight v2 Optional fal.ai Audio Stem Generator',
      '',
      'Generates optional upgraded SFX stems into public/audio/:',
      ...V2_STEMS.map((s) => `  - public/audio/${s.filename}`),
      '',
      'Usage:',
      '  FAL_KEY=<your-fal-api-key> node scripts/generate-v2-stems.mjs [options]',
      '',
      'Options:',
      '  --force     Overwrite existing stem files in public/audio/',
      '  --dry-run   Print planned requests without calling fal.ai',
      '  --help, -h  Show this usage message',
      '',
      'Environment:',
      '  FAL_KEY          Required fal.ai API key (never hardcoded in repo)',
      `  FAL_AUDIO_MODEL  Optional model override (default: ${FAL_MODEL})`,
      '',
      'Note: All v2 kinetic audio layers work 100% offline via procedural Web Audio',
      'synthesis in src/audio/AudioEngine.ts even when these optional MP3s are absent.',
      '',
    ].join('\n'),
  );
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function generateStem(stem, falKey) {
  const response = await fetch(FAL_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      prompt: stem.prompt,
      seconds_total: stem.durationSeconds,
      steps: 100,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`fal.ai request failed (${response.status}): ${body.slice(0, 240)}`);
  }

  const payload = await response.json();
  const audioUrl = payload?.audio_file?.url || payload?.audio?.url || payload?.url;
  if (!audioUrl || typeof audioUrl !== 'string') {
    throw new Error(`Unexpected fal.ai response shape for ${stem.filename}`);
  }

  const audioResp = await fetch(audioUrl);
  if (!audioResp.ok) {
    throw new Error(`Failed to download generated audio (${audioResp.status}) from ${audioUrl}`);
  }

  return Buffer.from(await audioResp.arrayBuffer());
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    printUsage(process.stdout);
    process.exit(0);
  }

  const dryRun = args.has('--dry-run');
  const force = args.has('--force');
  const falKey = (process.env.FAL_KEY || '').trim();

  if (!falKey) {
    process.stderr.write('Error: FAL_KEY environment variable is not set.\n\n');
    printUsage(process.stderr);
    process.exit(1);
  }

  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  for (const stem of V2_STEMS) {
    const outPath = path.join(OUTPUT_DIR, stem.filename);
    if (!force && (await fileExists(outPath))) {
      process.stdout.write(`[skip] ${path.relative(ROOT_DIR, outPath)} already exists (use --force to overwrite)\n`);
      continue;
    }

    if (dryRun) {
      process.stdout.write(
        `[dry-run] Would generate ${path.relative(ROOT_DIR, outPath)} via ${FAL_ENDPOINT} (${stem.durationSeconds}s)\n`,
      );
      continue;
    }

    process.stdout.write(`[gen] Generating ${path.relative(ROOT_DIR, outPath)} via ${FAL_MODEL}...\n`);
    const bytes = await generateStem(stem, falKey);
    await fs.writeFile(outPath, bytes);
    process.stdout.write(`[ok]  Wrote ${path.relative(ROOT_DIR, outPath)} (${bytes.byteLength} bytes)\n`);
  }

  process.stdout.write(
    '\nDone. Load optional stems at runtime with ?v2stems=1 or new AudioEngine({ enableOptionalStems: true }).\n',
  );
}

main().catch((err) => {
  process.stderr.write(`[error] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
