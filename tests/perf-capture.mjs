// Headed real-GPU profiling capture: every camera mode × every kill/explosion window.
//
// Unlike `make bench` (headless, 1280×720 @ DPR 1, 20-frame samples) this launches a visible
// Google Chrome window at the real display size and native DPR, plays through each explosion
// window in real time and records every frame with the in-app PerfProfiler.
//
// Usage:  node tests/perf-capture.mjs
// Env:    PERF_DRS=native|auto|both (default both)   PERF_WINDOW=WxH (default fullscreen)
//         PERF_CAMS=auto,cockpit,...                  PERF_SKIP_FULL=1 (skip full 88 s run)
//         PERF_URL=http://host:port/ (use an already-running server instead of serving dist/)
//         CHROME_PATH=/path/to/chrome
// Output: perf-captures/<timestamp>/capture.json (+ summary.md), git-ignored.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const CAMS = (process.env.PERF_CAMS || 'auto,cockpit,chase,orbit,cinematic').split(',').map((s) => s.trim());
const DRS_MODES = (process.env.PERF_DRS || 'both') === 'both' ? ['native', 'auto'] : [process.env.PERF_DRS];
const SKIP_FULL = process.env.PERF_SKIP_FULL === '1';

// Seek ~3 s before each kill (never into it: Choreography.reset() pre-fires explosions in some ranges)
// and play until the fireball/shockwave has decayed. End is choreography time, so slow-mo stretches wall time.
const WINDOWS = [
  { label: 'W2 kill 24.5s', start: 21.5, end: 29.0 },
  { label: 'W1 kill 37.1s', start: 34.0, end: 41.5 },
  { label: 'W3+W4 twin 47.6/49.4s', start: 44.5, end: 54.0 },
  { label: 'ACE supernova 69.45s', start: 66.4, end: 76.0 },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureDistBuilt() {
  const res = spawnSync(path.join(ROOT_DIR, 'node_modules', '.bin', 'vite'), ['build'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });
  if (res.status !== 0) throw new Error('vite build failed');
}

function startDistServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const clean = decodeURIComponent((req.url || '/').split('?')[0]);
      let file = path.resolve(DIST_DIR, clean === '/' ? 'index.html' : clean.replace(/^\/+/, ''));
      if (!file.startsWith(DIST_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(DIST_DIR, 'index.html');
      }
      res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
      res.setHeader('Content-Length', fs.statSync(file).size);
      res.writeHead(200);
      fs.createReadStream(file).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/?perf` }));
  });
}

function findChrome() {
  for (const p of [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) {
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error('Google Chrome not found; set CHROME_PATH');
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 1;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString('utf8'));
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result || {});
    });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Cdp(ws)));
      ws.addEventListener('error', (e) => reject(new Error(`ws error ${e.message || e}`)));
    });
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
}

async function launchChrome(userDataDir, url) {
  const win = process.env.PERF_WINDOW;
  const args = [
    '--remote-debugging-port=0',
    win ? `--window-size=${win.replace('x', ',')}` : '--start-fullscreen',
    '--window-position=0,0',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    `--user-data-dir=${userDataDir}`,
    url,
  ];
  const proc = spawn(findChrome(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error(`Chrome launch timeout:\n${buf}`)), 20000);
    proc.stderr.on('data', (c) => {
      buf += c.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => reject(new Error(`Chrome exited ${code}:\n${buf}`)));
  });
  const port = new URL(wsUrl).port;
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page' && t.url.startsWith(url.split('?')[0]));
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('page target not found');
  return { proc, cdp: await Cdp.connect(target.webSocketDebuggerUrl) };
}

const D = 'window.__DOGFIGHT_DEBUG__';

async function waitFor(cdp, expr, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.eval(expr)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function recordWindow(cdp, label, start, end, maxWallMs = 45000) {
  await cdp.eval(`${D}.seek(${start})`);
  await sleep(700); // let the seek re-render spike and DRS cooldown pass
  await cdp.eval(`${D}.startCapture(${JSON.stringify(label)})`);
  const deadline = Date.now() + maxWallMs;
  // Poll sparingly so CDP traffic does not perturb frame timing
  while (Date.now() < deadline) {
    const t = await cdp.eval(`${D}.currentTime`);
    if (t >= end) break;
    await sleep(400);
  }
  const s = await cdp.eval(`${D}.stopCapture()`);
  const gpu = s.gpuMs ? ` gpu p99 ${s.gpuMs.p99}` : '';
  console.log(
    `  ${label.padEnd(48)} p50 ${s.frameMs.p50.toFixed(1).padStart(5)}  p99 ${s.frameMs.p99.toFixed(1).padStart(5)}  max ${s.frameMs.max.toFixed(1).padStart(6)}  >16.7 ${String(s.over16_7Pct).padStart(5)}%  cpu p99 ${s.cpuMs.p99}${gpu}  draws≤${s.draws.max}  dpr ${s.dpr.min}-${s.dpr.max}`,
  );
  return s;
}

function toMarkdown(meta, summaries) {
  const lines = [];
  lines.push(`# Perf capture ${meta.capturedAt}`, '');
  lines.push(`- GPU: ${meta.gpu}`, `- UA: ${meta.userAgent}`);
  lines.push(
    `- Screen ${meta.screen.w}×${meta.screen.h} @ DPR ${meta.screen.devicePixelRatio}; viewport ${meta.viewport.w}×${meta.viewport.h}; drawing buffer ${meta.drawingBuffer.w}×${meta.drawingBuffer.h}`,
  );
  lines.push(`- GPU timer query: ${meta.timerQueryAvailable ? 'yes' : 'no (GPU time inferred as frame − cpu)'}`, '');
  lines.push(
    '| Segment | frames | p50 | p95 | p99 | max | >16.7ms % | >33ms | cpu p99 | gpu p99 | draws max | dpr | compiles | GC drops |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  );
  for (const s of summaries) {
    lines.push(
      `| ${s.label} | ${s.frames} | ${s.frameMs.p50} | ${s.frameMs.p95} | ${s.frameMs.p99} | ${s.frameMs.max} | ${s.over16_7Pct} | ${s.over33} | ${s.cpuMs.p99} | ${s.gpuMs ? s.gpuMs.p99 : '-'} | ${s.draws.max} | ${s.dpr.min}–${s.dpr.max} | ${s.shaderCompiles} | ${s.gcDrops} |`,
    );
  }
  lines.push('', '## Section means on slow frames (>16.7 ms), ms', '');
  const secNames = Object.keys(summaries[0]?.sections || {});
  lines.push(`| Segment | ${secNames.join(' | ')} |`, `|---|${secNames.map(() => '---').join('|')}|`);
  for (const s of summaries) {
    lines.push(`| ${s.label} | ${secNames.map((k) => s.sections[k].meanSlow).join(' | ')} |`);
  }
  return lines.join('\n') + '\n';
}

async function run() {
  let server = null;
  let url = process.env.PERF_URL;
  if (!url) {
    ensureDistBuilt();
    ({ server, url } = await startDistServer());
  } else if (!url.includes('perf')) {
    url += (url.includes('?') ? '&' : '?') + 'perf';
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dogfight-perf-'));
  const { proc, cdp } = await launchChrome(userDataDir, url);
  try {
    await cdp.send('Runtime.enable');
    await cdp.send('Page.bringToFront');
    await waitFor(cdp, `Boolean(${D} && document.getElementById('btn-launch'))`, 30000, 'debug API');
    await waitFor(cdp, `/compiled|ready/.test(document.getElementById('launch-status').textContent)`, 60000, 'shader warm-up');
    await cdp.eval(`document.getElementById('btn-launch').click()`);
    await waitFor(cdp, `${D}.isPlaying === true`, 10000, 'playback');
    await sleep(1500);

    for (const drs of DRS_MODES) {
      await cdp.eval(`${D}.setDrsMode(${JSON.stringify(drs)})`);
      console.log(`\n=== DRS ${drs.toUpperCase()} ===`);

      // First pass in auto camera captures first-occurrence costs (shader compiles, pool growth)
      console.log('warm-up pass (first occurrence):');
      await cdp.eval(`${D}.setCamera('auto')`);
      for (const w of WINDOWS) await recordWindow(cdp, `[${drs}] first · auto · ${w.label}`, w.start, w.end);

      for (const cam of CAMS) {
        console.log(`camera ${cam}:`);
        await cdp.eval(`${D}.setCamera(${JSON.stringify(cam)})`);
        for (const w of WINDOWS) await recordWindow(cdp, `[${drs}] ${cam} · ${w.label}`, w.start, w.end);
      }

      if (!SKIP_FULL) {
        console.log('full run, auto camera:');
        await cdp.eval(`${D}.setCamera('auto')`);
        await recordWindow(cdp, `[${drs}] auto · FULL 0-88s`, 0.2, 87.5, 180000);
      }
    }

    const capture = await cdp.eval(`${D}.getCapture(true)`);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(ROOT_DIR, 'perf-captures', stamp);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'capture.json'), JSON.stringify(capture));
    const md = toMarkdown(capture.meta, capture.segments.map((s) => s.summary));
    fs.writeFileSync(path.join(outDir, 'summary.md'), md);
    console.log(`\nWrote ${path.relative(ROOT_DIR, outDir)}/capture.json and summary.md`);
  } finally {
    try {
      cdp.ws.close();
    } catch {}
    proc.kill('SIGTERM');
    server?.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
