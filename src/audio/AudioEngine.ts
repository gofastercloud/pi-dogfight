const AUDIO_MANIFEST: Record<string, string> = {
  music: './audio/music.mp3',
  sfx_afterburner: './audio/sfx_afterburner.mp3',
  sfx_flyby: './audio/sfx_flyby.mp3',
  sfx_vulcan: './audio/sfx_vulcan.mp3',
  sfx_missile: './audio/sfx_missile.mp3',
  sfx_explosion: './audio/sfx_explosion.mp3',
  sfx_supernova: './audio/sfx_supernova.mp3',
  sfx_flares: './audio/sfx_flares.mp3',
  radio_01: './audio/radio_01.mp3',
  radio_02: './audio/radio_02.mp3',
  radio_03: './audio/radio_03.mp3',
  radio_04: './audio/radio_04.mp3',
  radio_05: './audio/radio_05.mp3',
  radio_06: './audio/radio_06.mp3',
};

export type OptionalStemKey = 'sfx_sonic_boom' | 'sfx_rwr_warning' | 'sfx_hull_impact';

const OPTIONAL_AUDIO_MANIFEST: Record<OptionalStemKey, string> = {
  sfx_sonic_boom: './audio/sfx_sonic_boom.mp3',
  sfx_rwr_warning: './audio/sfx_rwr_warning.mp3',
  sfx_hull_impact: './audio/sfx_hull_impact.mp3',
};

export interface AudioEngineOptions {
  /**
   * When true, preloadAll() also probes optional v2 fal.ai stems in public/audio/.
   * Defaults to false so missing optional files never emit 404 network errors;
   * procedural Web Audio synthesis handles all v2 kinetic layers offline.
   */
  enableOptionalStems?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private radioGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;

  private readonly rawBuffers = new Map<string, ArrayBuffer>();
  private readonly decodedBuffers = new Map<string, AudioBuffer>();
  private readonly enableOptionalStems: boolean;

  private musicSource: AudioBufferSourceNode | null = null;
  private engineSource: AudioBufferSourceNode | null = null;

  // Persistent AIM-9 Sidewinder seeker lock-on tone synth
  private lockOsc: OscillatorNode | null = null;
  private lockLfo: OscillatorNode | null = null;
  private lockGain: GainNode | null = null;

  // Shared pre-allocated procedural noise buffer (allocated once on unlock)
  private noiseBuffer: AudioBuffer | null = null;

  // Persistent RWR incoming missile spike warble synth (zero per-frame allocations)
  private rwrOsc: OscillatorNode | null = null;
  private rwrLfo: OscillatorNode | null = null;
  private rwrGain: GainNode | null = null;
  private rwrStemSource: AudioBufferSourceNode | null = null;
  private rwrStemGain: GainNode | null = null;
  private rwrIntensity = 0;

  // Persistent cockpit wind-rush & G-strain airframe buffet bed (zero per-frame allocations)
  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private gStrainFilter: BiquadFilterNode | null = null;
  private gStrainGain: GainNode | null = null;

  // Deterministic variation counters for organic one-shot synthesis without Math.random
  private impactVariant = 0;
  private boomVariant = 0;
  private flybyDirection = 1;

  // Real-time FFT reactive telemetry (0..1), updated with zero per-frame allocations
  public bassEnergy = 0;
  public midEnergy = 0;
  public beatPulse = 0;

  private bassRunningAvg = 0;
  private prevBass = 0;
  private beatCooldown = 0;

  public isMuted = false;
  public isLoaded = false;
  public loadedCount = 0;
  public readonly totalCount = Object.keys(AUDIO_MANIFEST).length;

  constructor(options?: AudioEngineOptions) {
    const queryOptIn =
      typeof window !== 'undefined' &&
      typeof window.location?.search === 'string' &&
      window.location.search.includes('v2stems=1');
    const globalOptIn =
      typeof globalThis !== 'undefined' &&
      Boolean((globalThis as { __PI_DOGFIGHT_V2_STEMS__?: boolean }).__PI_DOGFIGHT_V2_STEMS__);
    this.enableOptionalStems = Boolean(options?.enableOptionalStems || queryOptIn || globalOptIn);
  }

  public async preloadAll(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    const entries = Object.entries(AUDIO_MANIFEST);
    await Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const buf = await resp.arrayBuffer();
          this.rawBuffers.set(key, buf);
        } catch (err) {
          console.warn(`[AudioEngine] Failed to fetch ${url}:`, err);
        } finally {
          this.loadedCount++;
          onProgress?.(this.loadedCount, this.totalCount);
        }
      }),
    );

    if (this.enableOptionalStems) {
      await this.preloadOptionalStems();
    }

    this.isLoaded = true;
  }

  /**
   * Optional opt-in loader for upgraded fal.ai v2 stems (sfx_sonic_boom.mp3,
   * sfx_rwr_warning.mp3, sfx_hull_impact.mp3). Cleanly ignores missing or
   * non-audio responses and decodes any found stems if AudioContext is ready.
   */
  public async preloadOptionalStems(
    keys: readonly OptionalStemKey[] = Object.keys(OPTIONAL_AUDIO_MANIFEST) as OptionalStemKey[],
  ): Promise<void> {
    await Promise.all(
      keys.map(async (key) => {
        const url = OPTIONAL_AUDIO_MANIFEST[key];
        if (!url || this.rawBuffers.has(key) || this.decodedBuffers.has(key)) return;
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const contentType = (resp.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/html') || contentType.includes('application/json')) {
            return;
          }
          const buf = await resp.arrayBuffer();
          if (buf.byteLength < 256) return;
          this.rawBuffers.set(key, buf);
          if (this.ctx) {
            try {
              const decoded = await this.ctx.decodeAudioData(buf.slice(0));
              this.decodedBuffers.set(key, decoded);
            } catch {
              // Fall back silently to procedural Web Audio synthesis
            }
          }
        } catch {
          // Optional stem absent or unreachable — procedural synth remains active
        }
      }),
    );
  }

  public async unlockAndInit(): Promise<void> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -10;
      compressor.knee.value = 14;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.16;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : 0.92;
      this.masterGain.connect(compressor);

      // Passive FFT analyser inline on the mastered bus so every browser pulls live bins
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.72;
      this.analyser.minDecibels = -88;
      this.analyser.maxDecibels = -18;
      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

      compressor.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0.72;
      this.musicGain.connect(this.masterGain);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.95;
      this.sfxGain.connect(this.masterGain);

      this.radioGain = this.ctx.createGain();
      this.radioGain.gain.value = 1.15;
      this.radioGain.connect(this.masterGain);

      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0.24;
      this.engineGain.connect(this.masterGain);

      // Pre-allocate shared 2-second procedural noise buffer once (zero per-trigger/per-frame allocations)
      const noiseLen = Math.max(1, Math.floor(this.ctx.sampleRate * 2.0));
      const noiseBuf = this.ctx.createBuffer(1, noiseLen, this.ctx.sampleRate);
      const noiseData = noiseBuf.getChannelData(0);
      let seed = 0x9e3779b9;
      for (let i = 0; i < noiseLen; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        noiseData[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
      }
      this.noiseBuffer = noiseBuf;

      // Procedural AIM-9 Sidewinder seeker lock-on tone synth
      this.lockGain = this.ctx.createGain();
      this.lockGain.gain.value = 0;
      this.lockGain.connect(this.masterGain);

      this.lockOsc = this.ctx.createOscillator();
      this.lockOsc.type = 'sawtooth';
      this.lockOsc.frequency.value = 1040;

      const lockFilter = this.ctx.createBiquadFilter();
      lockFilter.type = 'bandpass';
      lockFilter.frequency.value = 1250;
      lockFilter.Q.value = 4.0;

      this.lockLfo = this.ctx.createOscillator();
      this.lockLfo.frequency.value = 18;
      const lfoDepth = this.ctx.createGain();
      lfoDepth.gain.value = 160;
      this.lockLfo.connect(lfoDepth);
      lfoDepth.connect(this.lockOsc.frequency);

      this.lockOsc.connect(lockFilter);
      lockFilter.connect(this.lockGain);
      this.lockOsc.start();
      this.lockLfo.start();

      // Procedural RWR incoming missile spike warble synth (persistent, zero per-frame allocations)
      this.rwrGain = this.ctx.createGain();
      this.rwrGain.gain.value = 0;
      this.rwrGain.connect(this.masterGain);

      this.rwrStemGain = this.ctx.createGain();
      this.rwrStemGain.gain.value = 0;
      this.rwrStemGain.connect(this.masterGain);

      const rwrPulseGain = this.ctx.createGain();
      rwrPulseGain.gain.value = 0.5;
      rwrPulseGain.connect(this.rwrGain);

      const rwrFilter = this.ctx.createBiquadFilter();
      rwrFilter.type = 'bandpass';
      rwrFilter.frequency.value = 2100;
      rwrFilter.Q.value = 5.0;
      rwrFilter.connect(rwrPulseGain);

      this.rwrOsc = this.ctx.createOscillator();
      this.rwrOsc.type = 'square';
      this.rwrOsc.frequency.value = 1860;
      this.rwrOsc.connect(rwrFilter);

      this.rwrLfo = this.ctx.createOscillator();
      this.rwrLfo.type = 'square';
      this.rwrLfo.frequency.value = 6.0;

      const rwrFmDepth = this.ctx.createGain();
      rwrFmDepth.gain.value = 280;
      this.rwrLfo.connect(rwrFmDepth);
      rwrFmDepth.connect(this.rwrOsc.frequency);

      const rwrAmDepth = this.ctx.createGain();
      rwrAmDepth.gain.value = 0.5;
      this.rwrLfo.connect(rwrAmDepth);
      rwrAmDepth.connect(rwrPulseGain.gain);

      this.rwrOsc.start();
      this.rwrLfo.start();

      // Persistent cockpit wind-rush & G-strain airframe buffet bed (zero per-frame allocations)
      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0;
      this.windGain.connect(this.masterGain);

      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 360;
      this.windFilter.Q.value = 0.85;
      this.windFilter.connect(this.windGain);

      this.gStrainGain = this.ctx.createGain();
      this.gStrainGain.gain.value = 0;
      this.gStrainGain.connect(this.masterGain);

      this.gStrainFilter = this.ctx.createBiquadFilter();
      this.gStrainFilter.type = 'lowpass';
      this.gStrainFilter.frequency.value = 120;
      this.gStrainFilter.Q.value = 2.4;
      this.gStrainFilter.connect(this.gStrainGain);

      this.windSource = this.ctx.createBufferSource();
      this.windSource.buffer = this.noiseBuffer;
      this.windSource.loop = true;
      this.windSource.connect(this.windFilter);
      this.windSource.connect(this.gStrainFilter);
      this.windSource.start();
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    // Decode any fetched audio buffers not yet decoded
    const decodePromises: Promise<void>[] = [];
    for (const [key, raw] of this.rawBuffers.entries()) {
      if (this.decodedBuffers.has(key)) continue;
      const copy = raw.slice(0);
      const isOptional = key in OPTIONAL_AUDIO_MANIFEST;
      decodePromises.push(
        this.ctx
          .decodeAudioData(copy)
          .then((decoded) => {
            this.decodedBuffers.set(key, decoded);
          })
          .catch((err) => {
            if (!isOptional) {
              console.warn(`[AudioEngine] Decode failed for ${key}:`, err);
            }
          }),
      );
    }
    await Promise.all(decodePromises);
  }

  public startPlayback(offsetSeconds = 0): void {
    if (!this.ctx || !this.musicGain || !this.engineGain) return;
    this.stopMusicAndEngine();
    this.beatCooldown = 0;

    const musicBuf = this.decodedBuffers.get('music');
    if (musicBuf && offsetSeconds < musicBuf.duration - 0.1) {
      const src = this.ctx.createBufferSource();
      src.buffer = musicBuf;
      src.connect(this.musicGain);
      src.start(0, Math.max(0, offsetSeconds));
      this.musicSource = src;
    }

    const engBuf = this.decodedBuffers.get('sfx_afterburner');
    if (engBuf) {
      const src = this.ctx.createBufferSource();
      src.buffer = engBuf;
      src.loop = true;
      src.connect(this.engineGain);
      src.start(0);
      this.engineSource = src;
    }
  }

  public stopMusicAndEngine(): void {
    if (this.musicSource) {
      try {
        this.musicSource.stop();
      } catch {
        // ignore
      }
      this.musicSource.disconnect();
      this.musicSource = null;
    }
    if (this.engineSource) {
      try {
        this.engineSource.stop();
      } catch {
        // ignore
      }
      this.engineSource.disconnect();
      this.engineSource = null;
    }
    if (this.rwrStemSource) {
      try {
        this.rwrStemSource.stop();
      } catch {
        // ignore
      }
      this.rwrStemSource.disconnect();
      this.rwrStemSource = null;
    }
    this.setMissileLock(false);
    this.setRwrWarning(0);
    this.setCockpitWind(0, 1);
  }

  private connectToSfxBus(node: AudioNode, pan: number): StereoPannerNode | null {
    if (!this.ctx || !this.sfxGain) return null;
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = clamp(finiteOr(pan, 0), -1, 1);
      node.connect(panner);
      panner.connect(this.sfxGain);
      return panner;
    }
    node.connect(this.sfxGain);
    return null;
  }

  private playBufferOneShot(buf: AudioBuffer, volume: number, pan: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const gain = this.ctx.createGain();
    gain.gain.value = clamp(finiteOr(volume, 0.9), 0, 2);

    src.connect(gain);
    this.connectToSfxBus(gain, pan);
    src.start(0);
  }

  /**
   * Supersonic Mach boom transient — prefers optional sfx_sonic_boom.mp3 stem if
   * decoded, otherwise synthesises an N-wave shockwave thump + atmospheric crack.
   */
  public triggerMachBoom(pan = 0, volume = 0.95): void {
    if (!this.ctx || !this.sfxGain || this.isMuted) return;
    const safePan = clamp(finiteOr(pan, 0), -1, 1);
    const safeVol = clamp(finiteOr(volume, 0.95), 0, 1.5);
    if (safeVol <= 0.001) return;

    const stemBuf = this.decodedBuffers.get('sfx_sonic_boom');
    if (stemBuf) {
      this.playBufferOneShot(stemBuf, safeVol, safePan);
      return;
    }

    const now = this.ctx.currentTime;
    const bus = this.ctx.createGain();
    bus.gain.value = safeVol;
    this.connectToSfxBus(bus, safePan);

    // Sub-bass shockwave thump (rapid pitch drop 148 Hz -> 26 Hz)
    const subOsc = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(148, now);
    subOsc.frequency.exponentialRampToValueAtTime(26, now + 0.42);
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.58, now + 0.005);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);
    subOsc.connect(subGain);
    subGain.connect(bus);
    subOsc.start(now);
    subOsc.stop(now + 0.54);

    // Supersonic N-wave double-crack + rolling pressure tail via shared noise buffer
    if (this.noiseBuffer) {
      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuffer;
      const offset = ((this.boomVariant++ * 0.27) % 1.2);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 1.6;
      filter.frequency.setValueAtTime(2800, now);
      filter.frequency.exponentialRampToValueAtTime(150, now + 0.42);

      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, now);
      noiseGain.gain.linearRampToValueAtTime(0.52, now + 0.004);
      noiseGain.gain.exponentialRampToValueAtTime(0.18, now + 0.026);
      noiseGain.gain.linearRampToValueAtTime(0.42, now + 0.036);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.58);

      noiseSrc.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(bus);
      noiseSrc.start(now, offset, 0.6);
    }
  }

  /**
   * 20mm metallic hull-impact ricochet ping + armour thud — prefers optional
   * sfx_hull_impact.mp3 stem if decoded, otherwise synthesises procedurally.
   */
  public triggerHullImpact(pan = 0, volume = 0.85): void {
    if (!this.ctx || !this.sfxGain || this.isMuted) return;
    const safePan = clamp(finiteOr(pan, 0), -1, 1);
    const safeVol = clamp(finiteOr(volume, 0.85), 0, 1.5);
    if (safeVol <= 0.001) return;

    const stemBuf = this.decodedBuffers.get('sfx_hull_impact');
    if (stemBuf) {
      this.playBufferOneShot(stemBuf, safeVol, safePan);
      return;
    }

    const now = this.ctx.currentTime;
    const variant = this.impactVariant++ % 5;
    const pitchMult = 0.92 + variant * 0.04;

    const bus = this.ctx.createGain();
    bus.gain.value = safeVol;
    this.connectToSfxBus(bus, safePan);

    // Primary metallic ricochet ping
    const ping1 = this.ctx.createOscillator();
    const ping1Gain = this.ctx.createGain();
    ping1.type = 'triangle';
    ping1.frequency.setValueAtTime(2480 * pitchMult, now);
    ping1.frequency.exponentialRampToValueAtTime(1640 * pitchMult, now + 0.14);
    ping1Gain.gain.setValueAtTime(0.22, now);
    ping1Gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    ping1.connect(ping1Gain);
    ping1Gain.connect(bus);
    ping1.start(now);
    ping1.stop(now + 0.17);

    // Inharmonic titanium overtone ping
    const ping2 = this.ctx.createOscillator();
    const ping2Gain = this.ctx.createGain();
    ping2.type = 'sine';
    ping2.frequency.setValueAtTime(3840 * pitchMult, now);
    ping2.frequency.exponentialRampToValueAtTime(2720 * pitchMult, now + 0.11);
    ping2Gain.gain.setValueAtTime(0.13, now);
    ping2Gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    ping2.connect(ping2Gain);
    ping2Gain.connect(bus);
    ping2.start(now);
    ping2.stop(now + 0.13);

    // Kinetic airframe punch
    const thud = this.ctx.createOscillator();
    const thudGain = this.ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(220, now);
    thud.frequency.exponentialRampToValueAtTime(58, now + 0.085);
    thudGain.gain.setValueAtTime(0.28, now);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
    thud.connect(thudGain);
    thudGain.connect(bus);
    thud.start(now);
    thud.stop(now + 0.1);

    // High-energy spall/shrapnel transient from shared noise buffer
    if (this.noiseBuffer) {
      const spall = this.ctx.createBufferSource();
      spall.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1850 * pitchMult;
      filter.Q.value = 2.0;

      const spallGain = this.ctx.createGain();
      spallGain.gain.setValueAtTime(0.24, now);
      spallGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

      spall.connect(filter);
      filter.connect(spallGain);
      spallGain.connect(bus);
      spall.start(now, (variant * 0.19) % 1.4, 0.075);
    }
  }

  /**
   * Modulates the incoming missile RWR (Radar Warning Receiver) spike warble.
   * Zero per-frame heap allocations; prefers optional sfx_rwr_warning.mp3 stem
   * if decoded, otherwise drives the persistent procedural warble synth.
   */
  public setRwrWarning(intensity: number): void {
    const clamped = clamp(finiteOr(intensity, 0), 0, 1);
    this.rwrIntensity = clamped;
    if (!this.ctx || !this.rwrGain || !this.rwrOsc || !this.rwrLfo || !this.rwrStemGain) {
      return;
    }

    const now = this.ctx.currentTime;
    if (this.isMuted || clamped <= 0.01) {
      this.rwrGain.gain.setTargetAtTime(0, now, 0.035);
      this.rwrStemGain.gain.setTargetAtTime(0, now, 0.035);
      return;
    }

    const stemBuf = this.decodedBuffers.get('sfx_rwr_warning');
    if (stemBuf) {
      if (!this.rwrStemSource) {
        const src = this.ctx.createBufferSource();
        src.buffer = stemBuf;
        src.loop = true;
        src.connect(this.rwrStemGain);
        src.start(now);
        this.rwrStemSource = src;
      }
      this.rwrGain.gain.setTargetAtTime(0, now, 0.03);
      this.rwrStemGain.gain.setTargetAtTime(0.04 + clamped * 0.2, now, 0.04);
      this.rwrStemSource.playbackRate.setTargetAtTime(0.9 + clamped * 0.35, now, 0.06);
      return;
    }

    // Procedural RWR spike warble: pulse rate and pitch escalate with missile proximity
    this.rwrStemGain.gain.setTargetAtTime(0, now, 0.03);
    this.rwrLfo.frequency.setTargetAtTime(5.5 + clamped * 11.5, now, 0.05);
    this.rwrOsc.frequency.setTargetAtTime(1760 + clamped * 440, now, 0.05);
    this.rwrGain.gain.setTargetAtTime(0.018 + clamped * 0.068, now, 0.035);
  }

  /**
   * Modulates the dynamic cockpit wind-rush and high-G airframe buffet bed.
   * Accepts airspeed in normalised (0..1), Mach (0..2.5), or knots (120..900),
   * and gLoad in Gs (1G = level flight, >1.5G = structural strain). Zero allocations.
   */
  public setCockpitWind(airspeed: number, gLoad: number): void {
    if (
      !this.ctx ||
      !this.windGain ||
      !this.windFilter ||
      !this.gStrainGain ||
      !this.gStrainFilter
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    if (this.isMuted) {
      this.windGain.gain.setTargetAtTime(0, now, 0.05);
      this.gStrainGain.gain.setTargetAtTime(0, now, 0.05);
      return;
    }

    const safeSpeed = Math.max(0, finiteOr(airspeed, 0));
    let normSpeed = 0;
    if (safeSpeed > 3.0) {
      normSpeed = clamp((safeSpeed - 120) / 780, 0, 1);
    } else if (safeSpeed > 1.0) {
      normSpeed = clamp(safeSpeed / 2.2, 0, 1);
    } else {
      normSpeed = clamp(safeSpeed, 0, 1);
    }

    const safeG = Math.abs(finiteOr(gLoad, 1));
    const gExcess = clamp((safeG - 1.5) / 7.5, 0, 1);

    this.windFilter.frequency.setTargetAtTime(
      240 + normSpeed * 1560 + gExcess * 240,
      now,
      0.08,
    );
    this.windGain.gain.setTargetAtTime(
      normSpeed > 0.01 ? 0.012 + normSpeed * normSpeed * 0.11 : 0,
      now,
      0.08,
    );

    this.gStrainFilter.frequency.setTargetAtTime(105 + gExcess * 155, now, 0.07);
    this.gStrainGain.gain.setTargetAtTime(gExcess > 0.01 ? gExcess * 0.16 : 0, now, 0.07);
  }

  private playDopplerFlyby(volume: number, pan: number, dopplerStrength: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const safeVol = clamp(finiteOr(volume, 0.9), 0, 1.5);
    const safePan = clamp(finiteOr(pan, 0), -1, 1);
    const shift = clamp(finiteOr(dopplerStrength, 1.0), 0, 1.5) * 0.28;

    const dir = safePan !== 0 ? (safePan > 0 ? 1 : -1) : this.flybyDirection;
    this.flybyDirection = -this.flybyDirection;
    const startPan = clamp(safePan - dir * 0.65, -1, 1);
    const endPan = clamp(safePan + dir * 0.65, -1, 1);

    const buf = this.decodedBuffers.get('sfx_flyby');
    if (buf) {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;

      const dur = Math.max(0.25, buf.duration);
      const startRate = 1.0 + shift;
      const endRate = Math.max(0.55, 1.0 - shift * 0.95);
      src.playbackRate.setValueAtTime(startRate, now);
      src.playbackRate.exponentialRampToValueAtTime(1.0, now + dur * 0.34);
      src.playbackRate.exponentialRampToValueAtTime(endRate, now + dur * 0.92);

      const gain = this.ctx.createGain();
      gain.gain.value = safeVol;
      src.connect(gain);

      const panner = this.connectToSfxBus(gain, startPan);
      if (panner) {
        panner.pan.setValueAtTime(startPan, now);
        panner.pan.linearRampToValueAtTime(endPan, now + dur * 0.85);
      }

      src.start(now);
      return;
    }

    // Procedural offline Doppler jet flyby whoosh + turbine pitch drop
    const dur = 1.15;
    const bus = this.ctx.createGain();
    bus.gain.setValueAtTime(0.0001, now);
    bus.gain.linearRampToValueAtTime(safeVol * 0.52, now + dur * 0.34);
    bus.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const panner = this.connectToSfxBus(bus, startPan);
    if (panner) {
      panner.pan.setValueAtTime(startPan, now);
      panner.pan.linearRampToValueAtTime(endPan, now + dur * 0.88);
    }

    const turbine = this.ctx.createOscillator();
    const turbineGain = this.ctx.createGain();
    turbine.type = 'sawtooth';
    turbine.frequency.setValueAtTime(420 * (1.0 + shift), now);
    turbine.frequency.exponentialRampToValueAtTime(420, now + dur * 0.34);
    turbine.frequency.exponentialRampToValueAtTime(420 * Math.max(0.55, 1.0 - shift), now + dur);
    turbineGain.gain.value = 0.16;
    turbine.connect(turbineGain);
    turbineGain.connect(bus);
    turbine.start(now);
    turbine.stop(now + dur + 0.04);

    if (this.noiseBuffer) {
      const jetNoise = this.ctx.createBufferSource();
      jetNoise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 1.1;
      filter.frequency.setValueAtTime(1600 * (1.0 + shift), now);
      filter.frequency.exponentialRampToValueAtTime(980, now + dur * 0.34);
      filter.frequency.exponentialRampToValueAtTime(240, now + dur);

      jetNoise.connect(filter);
      filter.connect(bus);
      jetNoise.start(now, 0, dur + 0.04);
    }
  }

  private playVulcanSpinUpLayer(volume: number, pan: number, fullProcedural: boolean): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const safeVol = clamp(finiteOr(volume, 0.9), 0, 1.5);

    const bus = this.ctx.createGain();
    bus.gain.value = fullProcedural ? safeVol * 0.45 : safeVol * 0.09;
    this.connectToSfxBus(bus, pan);

    // 20mm M61 Vulcan rotary barrel spin-up whine
    const spinOsc = this.ctx.createOscillator();
    const spinFilter = this.ctx.createBiquadFilter();
    const spinGain = this.ctx.createGain();
    spinOsc.type = 'sawtooth';
    spinOsc.frequency.setValueAtTime(170, now);
    spinOsc.frequency.exponentialRampToValueAtTime(540, now + 0.14);
    spinOsc.frequency.setValueAtTime(540, now + 0.24);
    spinOsc.frequency.exponentialRampToValueAtTime(210, now + 0.38);

    spinFilter.type = 'bandpass';
    spinFilter.frequency.value = 720;
    spinFilter.Q.value = 2.6;

    spinGain.gain.setValueAtTime(0.0001, now);
    spinGain.gain.linearRampToValueAtTime(0.6, now + 0.04);
    spinGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);

    spinOsc.connect(spinFilter);
    spinFilter.connect(spinGain);
    spinGain.connect(bus);
    spinOsc.start(now);
    spinOsc.stop(now + 0.42);

    if (fullProcedural) {
      // 100 Hz rotary cannon "brrrt" pulse train when MP3 stem is absent
      const brrtOsc = this.ctx.createOscillator();
      const brrtGain = this.ctx.createGain();
      brrtOsc.type = 'square';
      brrtOsc.frequency.setValueAtTime(98, now + 0.05);
      brrtGain.gain.setValueAtTime(0.0001, now + 0.05);
      brrtGain.gain.linearRampToValueAtTime(0.75, now + 0.07);
      brrtGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      brrtOsc.connect(brrtGain);
      brrtGain.connect(bus);
      brrtOsc.start(now + 0.05);
      brrtOsc.stop(now + 0.44);
    }
  }

  public playSfx(key: string, volume = 0.9, pan = 0, dopplerStrength = 1.0): void {
    if (!this.ctx || !this.sfxGain || this.isMuted) return;

    if (key === 'sfx_sonic_boom') {
      this.triggerMachBoom(pan, volume);
      return;
    }
    if (key === 'sfx_hull_impact') {
      this.triggerHullImpact(pan, volume);
      return;
    }
    if (key === 'sfx_flyby') {
      this.playDopplerFlyby(volume, pan, dopplerStrength);
      return;
    }
    if (key === 'sfx_vulcan') {
      const buf = this.decodedBuffers.get(key);
      if (buf) {
        this.playBufferOneShot(buf, volume, pan);
        this.playVulcanSpinUpLayer(volume, pan, false);
      } else {
        this.playVulcanSpinUpLayer(volume, pan, true);
      }
      return;
    }

    const buf = this.decodedBuffers.get(key);
    if (!buf) return;
    this.playBufferOneShot(buf, volume, pan);
  }

  public playRadio(key: string): void {
    if (!this.ctx || !this.radioGain || !this.musicGain) return;
    const buf = this.decodedBuffers.get(key);
    if (!buf) return;

    const now = this.ctx.currentTime;
    // Play crisp PTT squelch click before voice
    this.playSquelchClick(now);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.radioGain);
    src.start(now + 0.05);

    // Subtle music ducking during pilot radio comms
    this.musicGain.gain.cancelScheduledValues(now);
    this.musicGain.gain.setTargetAtTime(0.46, now, 0.08);
    this.musicGain.gain.setTargetAtTime(0.72, now + buf.duration + 0.15, 0.25);

    // Closing squelch click
    this.playSquelchClick(now + buf.duration + 0.08);
  }

  private playSquelchClick(atTime: number): void {
    if (!this.ctx || !this.radioGain) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1650, atTime);
    osc.frequency.exponentialRampToValueAtTime(420, atTime + 0.045);
    g.gain.setValueAtTime(0.08, atTime);
    g.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.05);
    osc.connect(g);
    g.connect(this.radioGain);
    osc.start(atTime);
    osc.stop(atTime + 0.055);
  }

  public setMissileLock(locked: boolean): void {
    if (!this.ctx || !this.lockGain) return;
    const now = this.ctx.currentTime;
    this.lockGain.gain.cancelScheduledValues(now);
    this.lockGain.gain.setTargetAtTime(locked ? 0.075 : 0.0, now, 0.04);
  }

  /**
   * Samples the Web Audio AnalyserNode into pre-allocated bins and updates
   * smoothed bassEnergy, midEnergy, and beatPulse (0..1) with zero heap allocations.
   */
  public updateAnalysis(dt: number, isPlaying: boolean): void {
    const safeDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0.016, 0.001), 0.08);

    if (
      !isPlaying ||
      this.isMuted ||
      !this.ctx ||
      this.ctx.state !== 'running' ||
      !this.analyser ||
      !this.freqBins
    ) {
      const decay = Math.exp(-safeDt * 8.0);
      this.bassEnergy = this.bassEnergy * decay < 1e-4 ? 0 : this.bassEnergy * decay;
      this.midEnergy = this.midEnergy * decay < 1e-4 ? 0 : this.midEnergy * decay;
      this.beatPulse = this.beatPulse * decay < 1e-4 ? 0 : this.beatPulse * decay;
      this.bassRunningAvg *= decay;
      this.prevBass *= decay;
      this.beatCooldown = Math.max(0, this.beatCooldown - safeDt);
      return;
    }

    const bins = this.freqBins;
    this.analyser.getByteFrequencyData(bins);

    const len = bins.length;
    const hzPerBin = this.ctx.sampleRate / this.analyser.fftSize;
    const bassStart = Math.max(1, Math.floor(35 / hzPerBin));
    const bassEnd = Math.min(len - 1, Math.max(bassStart + 1, Math.ceil(220 / hzPerBin)));
    const midStart = Math.min(len - 1, Math.max(bassEnd + 1, Math.floor(250 / hzPerBin)));
    const midEnd = Math.min(len - 1, Math.max(midStart + 1, Math.ceil(2400 / hzPerBin)));

    let bassSum = 0;
    for (let i = bassStart; i <= bassEnd; i++) {
      bassSum += bins[i];
    }
    const rawBass = bassSum / ((bassEnd - bassStart + 1) * 255);

    let midSum = 0;
    for (let i = midStart; i <= midEnd; i++) {
      midSum += bins[i];
    }
    const rawMid = midSum / ((midEnd - midStart + 1) * 255);

    const targetBass = Math.min(1, Math.pow(Math.max(rawBass, 0), 1.15) * 1.28);
    const targetMid = Math.min(1, Math.pow(Math.max(rawMid, 0), 1.1) * 1.22);

    const attackAlpha = 1 - Math.exp(-safeDt * 22);
    const releaseAlpha = 1 - Math.exp(-safeDt * 6.5);

    this.bassEnergy +=
      (targetBass - this.bassEnergy) * (targetBass > this.bassEnergy ? attackAlpha : releaseAlpha);
    this.midEnergy +=
      (targetMid - this.midEnergy) * (targetMid > this.midEnergy ? attackAlpha : releaseAlpha);

    // Beat onset detection comparing instantaneous bass flux against a slow running baseline
    const avgAlpha = 1 - Math.exp(-safeDt * 2.2);
    this.bassRunningAvg += (targetBass - this.bassRunningAvg) * avgAlpha;
    this.beatCooldown = Math.max(0, this.beatCooldown - safeDt);

    const bassFlux = targetBass - this.prevBass;
    if (
      this.beatCooldown <= 0 &&
      targetBass > 0.22 &&
      (targetBass > this.bassRunningAvg * 1.22 + 0.05 || bassFlux > 0.14)
    ) {
      const onsetStrength = Math.min(1, 0.55 + Math.max(0, targetBass - this.bassRunningAvg) * 1.8);
      if (onsetStrength > this.beatPulse) {
        this.beatPulse = onsetStrength;
      }
      this.beatCooldown = 0.24;
    }

    this.beatPulse *= Math.exp(-safeDt * 6.2);
    if (this.beatPulse < 1e-4) this.beatPulse = 0;

    this.bassEnergy = Math.max(0, Math.min(1, this.bassEnergy));
    this.midEnergy = Math.max(0, Math.min(1, this.midEnergy));
    this.beatPulse = Math.max(0, Math.min(1, this.beatPulse));
    this.prevBass = targetBass;
  }

  public updateContinuous(throttle: number, timeScale: number, isPlaying: boolean): void {
    if (!this.ctx || !this.engineGain) return;
    const now = this.ctx.currentTime;
    const targetGain = isPlaying ? Math.min(0.46, 0.16 + throttle * 0.18) : 0.0;
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.08);
    if (this.engineSource) {
      this.engineSource.playbackRate.setTargetAtTime(
        0.75 + throttle * 0.24 * Math.max(0.55, timeScale),
        now,
        0.1,
      );
    }
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.92, now, 0.04);
      if (muted) {
        this.rwrGain?.gain.setTargetAtTime(0, now, 0.03);
        this.rwrStemGain?.gain.setTargetAtTime(0, now, 0.03);
        this.windGain?.gain.setTargetAtTime(0, now, 0.04);
        this.gStrainGain?.gain.setTargetAtTime(0, now, 0.04);
      } else if (this.rwrIntensity > 0.01) {
        this.setRwrWarning(this.rwrIntensity);
      }
    }
  }
}
