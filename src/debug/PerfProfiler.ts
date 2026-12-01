import type * as THREE from 'three';

/**
 * Frame profiler for diagnosing P99 spikes (explosions, particle bursts, shader compiles, GC).
 *
 * - Per-frame CPU section timings via lap() boundaries placed in the frame loop (no allocation).
 * - GPU time via EXT_disjoint_timer_query_webgl2 when the driver exposes it (often absent on macOS);
 *   otherwise "gpu" is NaN and GPU-bound share shows up as frame interval minus CPU work.
 * - Optional gl.finish() attribution mode (syncGpu) folds GPU wait into the "render" section.
 *   It distorts pipelining, so never use it for headline numbers.
 * - Long capture buffer (struct-of-arrays Float32Array) for named segments, summarised over the
 *   whole segment (not a rolling window), plus a short rolling window for the live overlay.
 */

export const PERF_SECTIONS = ['other', 'audio', 'choreo', 'env', 'vfx', 'post', 'render', 'hud'] as const;
export type PerfSection = (typeof PERF_SECTIONS)[number];
export const SEC_OTHER = 0;
export const SEC_AUDIO = 1;
export const SEC_CHOREO = 2;
export const SEC_ENV = 3;
export const SEC_VFX = 4;
export const SEC_POST = 5;
export const SEC_RENDER = 6;
export const SEC_HUD = 7;
const NSEC = PERF_SECTIONS.length;

// Column layout of the capture buffer
const COLUMNS = [
  't', // ms since capture segment start
  'frame', // rAF interval ms (what the viewer sees)
  'cpu', // main-thread work inside the rAF callback, ms
  ...PERF_SECTIONS.map((s) => `s_${s}`),
  'gpu', // GPU ms for the composed frame (NaN when timer queries unavailable)
  'draws',
  'tris',
  'progs',
  'dpr',
  'sim', // choreography time, s
  'heapMB',
  'expl', // active pooled explosions
  'longtask', // ms of long tasks observed since the previous frame
  'cam', // index into CAMERA_MODES
  'tag', // index into interned camera tag table
] as const;
type Column = (typeof COLUMNS)[number];
const COL: Record<Column, number> = Object.fromEntries(COLUMNS.map((c, i) => [c, i])) as Record<Column, number>;
const NCOL = COLUMNS.length;

const CAPTURE_CAPACITY = 72000; // 10 min at 120 Hz, ~6.3 MB
const ROLL = 600; // rolling overlay window (~5 s at 120 Hz)
// 60 fps budget plus vsync jitter tolerance: a 16.7–16.9 ms frame on a 60/120 Hz display is on budget
const BUDGET_60 = 17.5;
const GPU_QUERY_POOL = 8;

export interface FrameContext {
  camMode: string;
  cameraTag: string;
  simTime: number;
  dpr: number;
  activeExplosions: number;
}

interface Segment {
  label: string;
  start: number;
  end: number;
  startedAt: string;
  summary?: SegmentSummary;
}

export interface SectionStat {
  mean: number;
  p99: number;
  /** mean over frames that missed the 60 fps budget */
  meanSlow: number;
}

export interface SpikeRow {
  idx: number;
  tMs: number;
  frame: number;
  cpu: number;
  gpu: number | null;
  sim: number;
  cam: string;
  tag: string;
  draws: number;
  tris: number;
  dpr: number;
  expl: number;
  progsDelta: number;
  heapDeltaMB: number;
  longtask: number;
  sections: Record<PerfSection, number>;
}

export interface SegmentSummary {
  label: string;
  frames: number;
  durationS: number;
  frameMs: { p50: number; p95: number; p99: number; max: number; mean: number };
  fpsMean: number;
  fpsP99: number;
  over16_7: number;
  over16_7Pct: number;
  over33: number;
  cpuMs: { p50: number; p99: number; max: number };
  gpuMs: { p50: number; p99: number; max: number; samples: number } | null;
  sections: Record<PerfSection, SectionStat>;
  draws: { mean: number; max: number };
  tris: { mean: number; max: number };
  dpr: { min: number; max: number };
  maxExplosions: number;
  shaderCompiles: number;
  gcDrops: number;
  longTaskMs: number;
  byTag: Record<string, { frames: number; p50: number; p99: number; max: number; over16_7Pct: number }>;
  spikes: SpikeRow[];
}

function pct(sorted: ArrayLike<number>, n: number, p: number): number {
  if (n === 0) return 0;
  return sorted[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export class PerfProfiler {
  readonly sectionNames = PERF_SECTIONS;
  readonly timerQueryAvailable: boolean;
  syncGpu = false;

  private readonly gl: WebGL2RenderingContext;
  private readonly timerExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;

  // Per-frame accumulators
  private inFrame = false;
  private frameStart = 0;
  private lastLap = 0;
  private readonly sec = new Float64Array(NSEC);
  private lastFrameMs = 0;
  private pendingLongTaskMs = 0;

  // Capture buffer (lazy-allocated on first startCapture to avoid 6.3 MB in normal playback)
  private cap: Float32Array | null = null;
  private capCount = 0;
  private capOverflow = false;
  private recording: Segment | null = null;
  private recordStartMs = 0;
  private readonly segments: Segment[] = [];
  private readonly tagTable: string[] = [];
  private readonly tagIndex = new Map<string, number>();
  static readonly CAMERA_MODES = ['auto', 'cockpit', 'chase', 'orbit', 'cinematic'];

  // Rolling window for overlay
  private readonly rollFrame = new Float32Array(ROLL);
  private readonly rollCpu = new Float32Array(ROLL);
  private readonly rollGpu = new Float32Array(ROLL);
  private readonly rollSec = new Float32Array(ROLL * NSEC);
  private readonly rollDraws = new Float32Array(ROLL);
  private readonly rollScratch = new Float32Array(ROLL);
  private rollHead = 0;
  private rollCount = 0;

  // GPU timer queries
  private readonly gpuQueries: { q: WebGLQuery; capIdx: number; rollIdx: number; busy: boolean }[] = [];
  private activeQuery = -1;

  // Overlay
  private overlay: HTMLDivElement | null = null;
  private overlayText: HTMLPreElement | null = null;
  private recBtn: HTMLButtonElement | null = null;
  private lastOverlayMs = 0;
  overlayVisible = false;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    const ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as
      | { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }
      | null;
    this.timerExt = ext;
    this.timerQueryAvailable = !!ext;
    if (ext) {
      for (let i = 0; i < GPU_QUERY_POOL; i++) {
        const q = this.gl.createQuery();
        if (q) this.gpuQueries.push({ q, capIdx: -1, rollIdx: -1, busy: false });
      }
    }
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) this.pendingLongTaskMs += e.duration;
        });
        obs.observe({ type: 'longtask', buffered: false });
      } catch {
        // longtask unsupported (Safari/Firefox): column stays 0
      }
    }
  }

  // ------------------------------------------------------------------
  // Frame loop hooks
  // ------------------------------------------------------------------
  beginFrame(frameMs: number): void {
    this.pollGpu();
    this.inFrame = true;
    this.frameStart = performance.now();
    this.lastLap = this.frameStart;
    this.sec.fill(0);
    this.lastFrameMs = frameMs;
  }

  lap(section: number): void {
    if (!this.inFrame) return;
    const t = performance.now();
    this.sec[section] += t - this.lastLap;
    this.lastLap = t;
  }

  /** Wrap the composed WebGL frame so GPU time can be attributed. */
  beginRender(): void {
    if (!this.inFrame) return;
    this.lap(SEC_POST);
    if (!this.timerExt) return;
    for (let i = 0; i < this.gpuQueries.length; i++) {
      if (!this.gpuQueries[i].busy) {
        this.activeQuery = i;
        this.gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, this.gpuQueries[i].q);
        return;
      }
    }
    this.activeQuery = -1; // pool exhausted: skip this frame
  }

  endRender(): void {
    if (!this.inFrame) return;
    if (this.timerExt && this.activeQuery >= 0) {
      this.gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
      const slot = this.gpuQueries[this.activeQuery];
      slot.busy = true;
      slot.capIdx = this.recording && !this.capOverflow ? this.capCount : -1;
      slot.rollIdx = this.rollHead;
      this.activeQuery = -1;
    }
    if (this.syncGpu) this.gl.finish();
    this.lap(SEC_RENDER);
  }

  endFrame(ctx: FrameContext): void {
    if (!this.inFrame) return;
    this.lap(SEC_OTHER);
    this.inFrame = false;
    const now = performance.now();
    const cpu = now - this.frameStart;
    const frame = this.lastFrameMs;
    const info = this.renderer.info;
    const progs = info.programs ? info.programs.length : 0;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const heapMB = mem ? mem.usedJSHeapSize / 1048576 : 0;
    const longtask = this.pendingLongTaskMs;
    this.pendingLongTaskMs = 0;

    // Rolling window (skip the very first frame which has no interval)
    if (frame > 0) {
      const h = this.rollHead;
      this.rollFrame[h] = frame;
      this.rollCpu[h] = cpu;
      this.rollGpu[h] = NaN;
      this.rollDraws[h] = info.render.calls;
      for (let s = 0; s < NSEC; s++) this.rollSec[h * NSEC + s] = this.sec[s];
      this.rollHead = (h + 1) % ROLL;
      if (this.rollCount < ROLL) this.rollCount++;
    }

    if (this.recording && frame > 0) {
      const c = this.cap;
      if (!c || this.capCount >= CAPTURE_CAPACITY) {
        this.capOverflow = true;
      } else {
        const o = this.capCount * NCOL;
        c[o + COL.t] = now - this.recordStartMs;
        c[o + COL.frame] = frame;
        c[o + COL.cpu] = cpu;
        for (let s = 0; s < NSEC; s++) c[o + 3 + s] = this.sec[s];
        c[o + COL.gpu] = NaN;
        c[o + COL.draws] = info.render.calls;
        c[o + COL.tris] = info.render.triangles;
        c[o + COL.progs] = progs;
        c[o + COL.dpr] = ctx.dpr;
        c[o + COL.sim] = ctx.simTime;
        c[o + COL.heapMB] = heapMB;
        c[o + COL.expl] = ctx.activeExplosions;
        c[o + COL.longtask] = longtask;
        c[o + COL.cam] = PerfProfiler.CAMERA_MODES.indexOf(ctx.camMode);
        c[o + COL.tag] = this.internTag(ctx.cameraTag);
        this.capCount++;
      }
    }

    if (this.overlayVisible && now - this.lastOverlayMs > 250) {
      this.lastOverlayMs = now;
      this.renderOverlay(ctx);
    }
  }

  private internTag(tag: string): number {
    let i = this.tagIndex.get(tag);
    if (i === undefined) {
      i = this.tagTable.length;
      this.tagTable.push(tag);
      this.tagIndex.set(tag, i);
    }
    return i;
  }

  private pollGpu(): void {
    const ext = this.timerExt;
    if (!ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    for (const slot of this.gpuQueries) {
      if (!slot.busy) continue;
      if (!gl.getQueryParameter(slot.q, gl.QUERY_RESULT_AVAILABLE)) continue;
      const ns = gl.getQueryParameter(slot.q, gl.QUERY_RESULT) as number;
      slot.busy = false;
      if (disjoint) continue;
      const ms = ns / 1e6;
      this.rollGpu[slot.rollIdx] = ms;
      if (slot.capIdx >= 0 && slot.capIdx < this.capCount && this.cap) {
        this.cap[slot.capIdx * NCOL + COL.gpu] = ms;
      }
    }
  }

  // ------------------------------------------------------------------
  // Capture segments
  // ------------------------------------------------------------------
  get isRecording(): boolean {
    return this.recording !== null;
  }

  startCapture(label: string): void {
    if (this.recording) this.stopCapture();
    if (!this.cap) this.cap = new Float32Array(CAPTURE_CAPACITY * NCOL);
    this.recording = { label, start: this.capCount, end: this.capCount, startedAt: new Date().toISOString() };
    this.recordStartMs = performance.now();
    this.syncRecBtn();
  }

  stopCapture(): SegmentSummary | null {
    const seg = this.recording;
    if (!seg) return null;
    this.recording = null;
    // Drain in-flight GPU queries is not possible synchronously; late results still land in cap.
    seg.end = this.capCount;
    seg.summary = this.summarise(seg);
    this.segments.push(seg);
    this.syncRecBtn();
    return seg.summary;
  }

  clearCaptures(): void {
    this.recording = null;
    this.segments.length = 0;
    this.capCount = 0;
    this.capOverflow = false;
    this.syncRecBtn();
  }

  getSummaries(): SegmentSummary[] {
    // Re-summarise so GPU query results that resolved after stopCapture are included
    return this.segments.map((s) => (s.summary = this.summarise(s)));
  }

  getCapture(includeFrames = false): unknown {
    const gl = this.gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      meta: {
        capturedAt: new Date().toISOString(),
        userAgent: navigator.userAgent,
        gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        screen: { w: screen.width, h: screen.height, devicePixelRatio: window.devicePixelRatio },
        viewport: { w: window.innerWidth, h: window.innerHeight },
        drawingBuffer: { w: gl.drawingBufferWidth, h: gl.drawingBufferHeight },
        timerQueryAvailable: this.timerQueryAvailable,
        syncGpu: this.syncGpu,
        overflow: this.capOverflow,
        columns: COLUMNS,
        cameraModes: PerfProfiler.CAMERA_MODES,
        tags: this.tagTable,
      },
      segments: this.segments.map((s) => {
        const summary = (s.summary = this.summarise(s));
        if (!includeFrames || !this.cap) return { label: s.label, startedAt: s.startedAt, summary };
        const rows: number[][] = [];
        for (let i = s.start; i < s.end; i++) {
          const row: number[] = new Array(NCOL);
          for (let c = 0; c < NCOL; c++) row[c] = r2(this.cap[i * NCOL + c]);
          rows.push(row);
        }
        return { label: s.label, startedAt: s.startedAt, summary, frames: rows };
      }),
    };
  }

  downloadCapture(): void {
    const json = JSON.stringify(this.getCapture(true));
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dogfight-perf-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  private summarise(seg: Segment): SegmentSummary {
    const c = this.cap;
    const n = c ? seg.end - seg.start : 0;
    const at = (i: number, col: number) => (c ? c[(seg.start + i) * NCOL + col] : 0);
    const sorted = (col: number, filter?: (i: number) => boolean): { a: Float32Array; n: number } => {
      const a = new Float32Array(n);
      let k = 0;
      for (let i = 0; i < n; i++) {
        if (filter && !filter(i)) continue;
        const v = at(i, col);
        if (Number.isFinite(v)) a[k++] = v;
      }
      const sub = a.subarray(0, k);
      sub.sort();
      return { a: sub, n: k };
    };

    const fr = sorted(COL.frame);
    let sumFrame = 0;
    let over16 = 0;
    let over33 = 0;
    let sumDraws = 0;
    let maxDraws = 0;
    let sumTris = 0;
    let maxTris = 0;
    let dprMin = Infinity;
    let dprMax = 0;
    let maxExpl = 0;
    let compiles = 0;
    let gcDrops = 0;
    let longTaskMs = 0;
    const secSum = new Float64Array(NSEC);
    const secSlow = new Float64Array(NSEC);
    for (let i = 0; i < n; i++) {
      const f = at(i, COL.frame);
      sumFrame += f;
      const slow = f > BUDGET_60;
      if (slow) over16++;
      if (f > 33.4) over33++;
      const d = at(i, COL.draws);
      sumDraws += d;
      if (d > maxDraws) maxDraws = d;
      const t = at(i, COL.tris);
      sumTris += t;
      if (t > maxTris) maxTris = t;
      const dpr = at(i, COL.dpr);
      if (dpr < dprMin) dprMin = dpr;
      if (dpr > dprMax) dprMax = dpr;
      const e = at(i, COL.expl);
      if (e > maxExpl) maxExpl = e;
      if (i > 0 && at(i, COL.progs) > at(i - 1, COL.progs)) compiles++;
      if (i > 0 && at(i - 1, COL.heapMB) - at(i, COL.heapMB) > 1) gcDrops++;
      longTaskMs += at(i, COL.longtask);
      for (let s = 0; s < NSEC; s++) {
        const v = at(i, 3 + s);
        secSum[s] += v;
        if (slow) secSlow[s] += v;
      }
    }

    const sections = {} as Record<PerfSection, SectionStat>;
    PERF_SECTIONS.forEach((name, s) => {
      const ss = sorted(3 + s);
      sections[name] = {
        mean: r2(n ? secSum[s] / n : 0),
        p99: r2(pct(ss.a, ss.n, 0.99)),
        meanSlow: r2(over16 ? secSlow[s] / over16 : 0),
      };
    });

    const cpu = sorted(COL.cpu);
    const gpu = sorted(COL.gpu);

    // Per camera tag breakdown (auto/cinematic cycle through several shots)
    const byTag: SegmentSummary['byTag'] = {};
    const tagIds = new Set<number>();
    for (let i = 0; i < n; i++) tagIds.add(at(i, COL.tag));
    for (const id of tagIds) {
      const ts = sorted(COL.frame, (i) => at(i, COL.tag) === id);
      let o16 = 0;
      for (let k = 0; k < ts.n; k++) if (ts.a[k] > BUDGET_60) o16++;
      byTag[this.tagTable[id] ?? String(id)] = {
        frames: ts.n,
        p50: r2(pct(ts.a, ts.n, 0.5)),
        p99: r2(pct(ts.a, ts.n, 0.99)),
        max: r2(ts.n ? ts.a[ts.n - 1] : 0),
        over16_7Pct: r2(ts.n ? (100 * o16) / ts.n : 0),
      };
    }

    // Top spikes with full breakdown
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => at(b, COL.frame) - at(a, COL.frame));
    const spikes: SpikeRow[] = order.slice(0, 12).map((i) => {
      const secs = {} as Record<PerfSection, number>;
      PERF_SECTIONS.forEach((name, s) => (secs[name] = r2(at(i, 3 + s))));
      const g = at(i, COL.gpu);
      return {
        idx: i,
        tMs: Math.round(at(i, COL.t)),
        frame: r2(at(i, COL.frame)),
        cpu: r2(at(i, COL.cpu)),
        gpu: Number.isFinite(g) ? r2(g) : null,
        sim: r2(at(i, COL.sim)),
        cam: PerfProfiler.CAMERA_MODES[at(i, COL.cam)] ?? '?',
        tag: this.tagTable[at(i, COL.tag)] ?? '?',
        draws: at(i, COL.draws),
        tris: at(i, COL.tris),
        dpr: r2(at(i, COL.dpr)),
        expl: at(i, COL.expl),
        progsDelta: i > 0 ? at(i, COL.progs) - at(i - 1, COL.progs) : 0,
        heapDeltaMB: i > 0 ? r2(at(i, COL.heapMB) - at(i - 1, COL.heapMB)) : 0,
        longtask: r2(at(i, COL.longtask)),
        sections: secs,
      };
    });

    const meanFrame = n ? sumFrame / n : 0;
    const p99 = pct(fr.a, fr.n, 0.99);
    return {
      label: seg.label,
      frames: n,
      durationS: r2(sumFrame / 1000),
      frameMs: {
        p50: r2(pct(fr.a, fr.n, 0.5)),
        p95: r2(pct(fr.a, fr.n, 0.95)),
        p99: r2(p99),
        max: r2(fr.n ? fr.a[fr.n - 1] : 0),
        mean: r2(meanFrame),
      },
      fpsMean: r2(meanFrame ? 1000 / meanFrame : 0),
      fpsP99: r2(p99 ? 1000 / p99 : 0),
      over16_7: over16,
      over16_7Pct: r2(n ? (100 * over16) / n : 0),
      over33,
      cpuMs: { p50: r2(pct(cpu.a, cpu.n, 0.5)), p99: r2(pct(cpu.a, cpu.n, 0.99)), max: r2(cpu.n ? cpu.a[cpu.n - 1] : 0) },
      gpuMs: gpu.n
        ? { p50: r2(pct(gpu.a, gpu.n, 0.5)), p99: r2(pct(gpu.a, gpu.n, 0.99)), max: r2(gpu.a[gpu.n - 1]), samples: gpu.n }
        : null,
      sections,
      draws: { mean: Math.round(n ? sumDraws / n : 0), max: maxDraws },
      tris: { mean: Math.round(n ? sumTris / n : 0), max: maxTris },
      dpr: { min: r2(n ? dprMin : 0), max: r2(dprMax) },
      maxExplosions: maxExpl,
      shaderCompiles: compiles,
      gcDrops,
      longTaskMs: r2(longTaskMs),
      byTag,
      spikes,
    };
  }

  // ------------------------------------------------------------------
  // Overlay
  // ------------------------------------------------------------------
  toggleOverlay(force?: boolean): void {
    this.overlayVisible = force ?? !this.overlayVisible;
    if (this.overlayVisible && !this.overlay) this.buildOverlay();
    if (this.overlay) this.overlay.style.display = this.overlayVisible ? 'block' : 'none';
  }

  toggleRecording(camMode: string): void {
    if (this.recording) this.stopCapture();
    else this.startCapture(`manual-${camMode}-${this.segments.length + 1}`);
  }

  private syncRecBtn(): void {
    if (!this.recBtn) return;
    this.recBtn.textContent = this.recording ? '■ STOP (K)' : '● REC (K)';
    this.recBtn.style.color = this.recording ? '#ff6b6b' : '';
  }

  private buildOverlay(): void {
    const el = document.createElement('div');
    el.id = 'perf-overlay';
    el.style.cssText =
      'position:fixed;top:8px;left:8px;z-index:9999;background:rgba(4,10,14,0.82);color:#9fffd0;' +
      "font:11px/1.35 'SF Mono',ui-monospace,monospace;padding:8px 10px;border:1px solid rgba(120,255,200,0.25);" +
      'border-radius:6px;pointer-events:auto;min-width:330px;';
    const pre = document.createElement('pre');
    pre.style.cssText = 'margin:0 0 6px;white-space:pre;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;';
    const mkBtn = (label: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText =
        'font:inherit;background:rgba(120,255,200,0.1);color:inherit;border:1px solid rgba(120,255,200,0.3);' +
        'border-radius:4px;padding:2px 6px;cursor:pointer;';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      row.appendChild(b);
      return b;
    };
    this.recBtn = mkBtn('● REC (K)', () => this.toggleRecording('ui'));
    mkBtn('⤓ EXPORT', () => this.downloadCapture());
    mkBtn(this.syncGpu ? 'SYNC GPU: ON' : 'SYNC GPU: OFF', () => {
      this.syncGpu = !this.syncGpu;
      syncBtn.textContent = this.syncGpu ? 'SYNC GPU: ON' : 'SYNC GPU: OFF';
    });
    const syncBtn = row.lastChild as HTMLButtonElement;
    el.append(pre, row);
    document.body.appendChild(el);
    this.overlay = el;
    this.overlayText = pre;
    this.syncRecBtn();
  }

  private renderOverlay(ctx: FrameContext): void {
    if (!this.overlayText) return;
    const n = this.rollCount;
    if (n === 0) return;
    const s = this.rollScratch.subarray(0, n);
    s.set(this.rollFrame.subarray(0, n));
    s.sort();
    const p50 = pct(s, n, 0.5);
    const p95 = pct(s, n, 0.95);
    const p99 = pct(s, n, 0.99);
    const max = s[n - 1];
    let over = 0;
    for (let i = 0; i < n; i++) if (s[i] > BUDGET_60) over++;

    s.set(this.rollCpu.subarray(0, n));
    s.sort();
    const cpu99 = pct(s, n, 0.99);
    let gk = 0;
    for (let i = 0; i < n; i++) {
      const g = this.rollGpu[i];
      if (Number.isFinite(g)) s[gk++] = g;
    }
    const gs = s.subarray(0, gk);
    gs.sort();
    const gpuLine = gk ? `gpu  p50 ${pct(gs, gk, 0.5).toFixed(1)}  p99 ${pct(gs, gk, 0.99).toFixed(1)} ms` : 'gpu  n/a (no timer query)';

    // Worst frame in window with its breakdown
    let worst = 0;
    for (let i = 1; i < n; i++) if (this.rollFrame[i] > this.rollFrame[worst]) worst = i;
    const secMeans: string[] = [];
    for (let k = 0; k < NSEC; k++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += this.rollSec[i * NSEC + k];
      secMeans.push(`${PERF_SECTIONS[k].padEnd(6)} ${(sum / n).toFixed(2).padStart(6)}  ${this.rollSec[worst * NSEC + k].toFixed(2).padStart(6)}`);
    }
    const info = this.renderer.info;
    const fps = (ms: number) => (ms > 0 ? (1000 / ms).toFixed(0) : '-');
    const lines = [
      `FRAME  (last ${n} frames)${this.recording ? '   ● REC ' + this.recording.label : ''}`,
      `p50 ${p50.toFixed(1)}  p95 ${p95.toFixed(1)}  p99 ${p99.toFixed(1)}  max ${max.toFixed(1)} ms`,
      `fps p50 ${fps(p50)}  p99 ${fps(p99)}   >16.7ms ${((100 * over) / n).toFixed(1)}%`,
      `cpu  p99 ${cpu99.toFixed(1)} ms`,
      gpuLine,
      '',
      `section  mean  worst(${this.rollFrame[worst].toFixed(1)}ms)`,
      ...secMeans,
      '',
      `draws ${info.render.calls}  tris ${(info.render.triangles / 1000).toFixed(0)}k`,
      `progs ${info.programs?.length ?? 0}  geo ${info.memory.geometries}  tex ${info.memory.textures}`,
      `dpr ${ctx.dpr.toFixed(2)}  expl ${ctx.activeExplosions}  t ${ctx.simTime.toFixed(1)}s`,
      `cam ${ctx.camMode} / ${ctx.cameraTag}`,
      `segments ${this.segments.length}  frames ${this.capCount}${this.capOverflow ? ' FULL' : ''}`,
    ];
    this.overlayText.textContent = lines.join('\n');
  }
}
