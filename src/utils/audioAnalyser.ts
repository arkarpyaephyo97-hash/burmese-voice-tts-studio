/**
 * Web Audio API Analyser & Waveform Peak Extraction utilities.
 * Safely manages a single MediaElementAudioSourceNode per HTMLAudioElement
 * and extracts normalized amplitude peaks directly from audio blobs/PCM data.
 */

export type NormalizationPreset = 'broadcast' | 'gentle' | 'punchy';

export interface NormalizationPresetConfig {
  id: NormalizationPreset;
  label: string;
  targetDb: number;
  description: string;
  threshold: number;
  knee: number;
  ratio: number;
  attack: number;
  release: number;
  makeupGain: number;
  fallbackSpeechScale: number;
}

export const NORMALIZATION_PRESETS: Record<
  NormalizationPreset,
  NormalizationPresetConfig
> = {
  broadcast: {
    id: 'broadcast',
    label: 'Broadcast (-16 dBFS)',
    targetDb: -16,
    description: 'Balanced vocal loudness matching browser speech fallback.',
    threshold: -20,
    knee: 12,
    ratio: 4,
    attack: 0.008,
    release: 0.18,
    makeupGain: 1.22,
    fallbackSpeechScale: 0.85,
  },
  gentle: {
    id: 'gentle',
    label: 'Gentle (-19 dBFS)',
    targetDb: -19,
    description: 'Lighter compression preserving wider natural dynamics.',
    threshold: -24,
    knee: 18,
    ratio: 2.5,
    attack: 0.012,
    release: 0.24,
    makeupGain: 1.1,
    fallbackSpeechScale: 0.72,
  },
  punchy: {
    id: 'punchy',
    label: 'Punchy (-14 dBFS)',
    targetDb: -14,
    description: 'Maximized vocal presence for noisy rooms or phone speakers.',
    threshold: -18,
    knee: 8,
    ratio: 6,
    attack: 0.005,
    release: 0.14,
    makeupGain: 1.38,
    fallbackSpeechScale: 0.95,
  },
};

export interface SegmentLoudness {
  rmsDb: number;
  peakDb: number;
  gainFactor: number;
  gainDb: number;
}

export interface NormalizationSettings {
  enabled: boolean;
  preset: NormalizationPreset;
  segmentGain: number;
}

interface AudioGraphNodes {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  analyser: AnalyserNode;
  setPitchSemitones: (semitones: number) => void;
  setNormalization: (settings: NormalizationSettings) => void;
  getReductionDb: () => number;
}

const elementGraphMap = new WeakMap<HTMLAudioElement, AudioGraphNodes>();
const decodedPeaksCache = new Map<string, Float32Array>();
const segmentLoudnessCache = new Map<string, SegmentLoudness>();

const PITCH_WINDOW_SECONDS = 0.065; // 65ms window ideal for human vocal formants
const PITCH_SAFETY_OFFSET = 0.002; // 2ms floor prevents negative delay clipping
const PITCH_BUFFER_SAMPLES = 4096;

/**
 * Build a sample-accurate 4-channel modulation buffer for a dual-tap
 * Hann-windowed pitch-shifting delay line:
 *   ch0: delayA sweep offset  [(+W/2) .. (-W/2)]
 *   ch1: delayB sweep offset  (180° phase-shifted)
 *   ch2: fadeA Hann envelope  sin²(π·φA)  (0 at wrap discontinuity)
 *   ch3: fadeB Hann envelope  sin²(π·φB)  (exact unity sum ch2 + ch3 === 1)
 */
function createPitchModBuffer(ctx: AudioContext): AudioBuffer {
  const buf = ctx.createBuffer(4, PITCH_BUFFER_SAMPLES, ctx.sampleRate);
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.getChannelData(1);
  const ch2 = buf.getChannelData(2);
  const ch3 = buf.getChannelData(3);

  for (let i = 0; i < PITCH_BUFFER_SAMPLES; i++) {
    const phiA = i / PITCH_BUFFER_SAMPLES;
    const phiB = (phiA + 0.5) % 1;

    ch0[i] = (0.5 - phiA) * PITCH_WINDOW_SECONDS;
    ch1[i] = (0.5 - phiB) * PITCH_WINDOW_SECONDS;

    const sinA = Math.sin(Math.PI * phiA);
    const sinB = Math.sin(Math.PI * phiB);
    ch2[i] = sinA * sinA;
    ch3[i] = sinB * sinB;
  }

  return buf;
}

/**
 * Lazily attach a Web Audio API Pitch Shifter + AnalyserNode to an HTMLAudioElement.
 * Safe across React re-renders and StrictMode double-invocations.
 */
export function getOrCreateAudioAnalyser(
  audioEl: HTMLAudioElement
): AudioGraphNodes | null {
  if (typeof window === 'undefined') return null;

  const existing = elementGraphMap.get(audioEl);
  if (existing) {
    if (existing.ctx.state === 'suspended') {
      existing.ctx.resume().catch(() => {});
    }
    return existing;
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(audioEl);

    // Dry / wet mixer so 0 semitones is a bit-exact zero-latency passthrough
    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0;
    const mixer = ctx.createGain();
    mixer.gain.value = 1;

    // Dual phase-staggered delay taps for continuous real-time pitch shifting
    const baseDelay = PITCH_WINDOW_SECONDS * 0.5 + PITCH_SAFETY_OFFSET;
    const delayA = ctx.createDelay(0.2);
    const delayB = ctx.createDelay(0.2);
    delayA.delayTime.value = baseDelay;
    delayB.delayTime.value = baseDelay;

    const fadeGainA = ctx.createGain();
    const fadeGainB = ctx.createGain();
    // Base gain must be 0 so ch2/ch3 audio-rate envelopes control gain in [0, 1]
    fadeGainA.gain.value = 0;
    fadeGainB.gain.value = 0;

    // Direction multipliers (+1 for pitch up / downward delay ramp, -1 for pitch down)
    const dirGainA = ctx.createGain();
    const dirGainB = ctx.createGain();
    dirGainA.gain.value = 1;
    dirGainB.gain.value = 1;

    // Single looping 4-channel modulator keeps all taps sample-accurately locked
    const modSource = ctx.createBufferSource();
    modSource.buffer = createPitchModBuffer(ctx);
    modSource.loop = true;
    modSource.playbackRate.value = 0.0001;

    const splitter = ctx.createChannelSplitter(4);
    modSource.connect(splitter);
    splitter.connect(dirGainA, 0);
    splitter.connect(dirGainB, 1);
    dirGainA.connect(delayA.delayTime);
    dirGainB.connect(delayB.delayTime);
    splitter.connect(fadeGainA.gain, 2);
    splitter.connect(fadeGainB.gain, 3);
    modSource.start(0);

    // Wire audio paths: source -> dry + wet pitch taps -> mixer -> analyser -> output
    source.connect(dryGain);
    dryGain.connect(mixer);

    source.connect(delayA);
    source.connect(delayB);
    delayA.connect(fadeGainA);
    delayB.connect(fadeGainB);
    fadeGainA.connect(wetGain);
    fadeGainB.connect(wetGain);
    wetGain.connect(mixer);

    // Master Audio Normalization Stage (per-segment active-RMS trim + vocal compressor + brickwall limiter)
    const normBypassGain = ctx.createGain();
    normBypassGain.gain.value = 0; // Active by default; updated via setNormalization
    const normWetGain = ctx.createGain();
    normWetGain.gain.value = 1;

    const normTrimGain = ctx.createGain();
    normTrimGain.gain.value = 1;

    const defaultNorm = NORMALIZATION_PRESETS.broadcast;
    const normCompressor = ctx.createDynamicsCompressor();
    normCompressor.threshold.value = defaultNorm.threshold;
    normCompressor.knee.value = defaultNorm.knee;
    normCompressor.ratio.value = defaultNorm.ratio;
    normCompressor.attack.value = defaultNorm.attack;
    normCompressor.release.value = defaultNorm.release;

    const normMakeupGain = ctx.createGain();
    normMakeupGain.gain.value = defaultNorm.makeupGain;

    // Gentle brickwall safety limiter prevents inter-sample clipping on boosted segments
    const normLimiter = ctx.createDynamicsCompressor();
    normLimiter.threshold.value = -1.5;
    normLimiter.knee.value = 3;
    normLimiter.ratio.value = 16;
    normLimiter.attack.value = 0.002;
    normLimiter.release.value = 0.08;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -10;

    // Parallel bypass path (zero coloration when normalization is OFF)
    mixer.connect(normBypassGain);
    normBypassGain.connect(analyser);

    // Master normalized path
    mixer.connect(normTrimGain);
    normTrimGain.connect(normCompressor);
    normCompressor.connect(normMakeupGain);
    normMakeupGain.connect(normLimiter);
    normLimiter.connect(normWetGain);
    normWetGain.connect(analyser);

    analyser.connect(ctx.destination);

    const setPitchSemitones = (semitones: number) => {
      const clamped = Math.max(-4, Math.min(4, semitones));
      const now = ctx.currentTime;

      if (Math.abs(clamped) < 0.01) {
        dryGain.gain.setTargetAtTime(1, now, 0.02);
        wetGain.gain.setTargetAtTime(0, now, 0.02);
        modSource.playbackRate.setTargetAtTime(0.0001, now, 0.02);
        return;
      }

      const ratio = Math.pow(2, clamped / 12);
      const direction = clamped > 0 ? 1 : -1;
      const sweepFreq = Math.abs(ratio - 1) / PITCH_WINDOW_SECONDS;
      const playbackRate = sweepFreq * (PITCH_BUFFER_SAMPLES / ctx.sampleRate);

      dirGainA.gain.setTargetAtTime(direction, now, 0.012);
      dirGainB.gain.setTargetAtTime(direction, now, 0.012);
      modSource.playbackRate.setTargetAtTime(playbackRate, now, 0.015);
      dryGain.gain.setTargetAtTime(0, now, 0.02);
      wetGain.gain.setTargetAtTime(1, now, 0.02);
    };

    const setNormalization = (settings: NormalizationSettings) => {
      const now = ctx.currentTime;
      const presetCfg =
        NORMALIZATION_PRESETS[settings.preset] || NORMALIZATION_PRESETS.broadcast;

      if (!settings.enabled) {
        normBypassGain.gain.setTargetAtTime(1, now, 0.025);
        normWetGain.gain.setTargetAtTime(0, now, 0.025);
        return;
      }

      const safeTrim = Math.max(0.4, Math.min(3.0, settings.segmentGain || 1));
      normTrimGain.gain.setTargetAtTime(safeTrim, now, 0.03);
      normCompressor.threshold.setTargetAtTime(presetCfg.threshold, now, 0.02);
      normCompressor.knee.setTargetAtTime(presetCfg.knee, now, 0.02);
      normCompressor.ratio.setTargetAtTime(presetCfg.ratio, now, 0.02);
      normCompressor.attack.setTargetAtTime(presetCfg.attack, now, 0.02);
      normCompressor.release.setTargetAtTime(presetCfg.release, now, 0.02);
      normMakeupGain.gain.setTargetAtTime(presetCfg.makeupGain, now, 0.025);
      normBypassGain.gain.setTargetAtTime(0, now, 0.025);
      normWetGain.gain.setTargetAtTime(1, now, 0.025);
    };

    const getReductionDb = () => {
      return (normCompressor.reduction || 0) + (normLimiter.reduction || 0);
    };

    const nodes: AudioGraphNodes = {
      ctx,
      source,
      analyser,
      setPitchSemitones,
      setNormalization,
      getReductionDb,
    };
    elementGraphMap.set(audioEl, nodes);

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    return nodes;
  } catch (err) {
    console.warn('Web Audio API analyser initialization failed:', err);
    return null;
  }
}

/**
 * Update real-time vocal pitch shift (-4 to +4 semitones) on the active audio graph.
 */
export function setAudioPitchSemitones(
  audioEl: HTMLAudioElement | null,
  semitones: number
): void {
  if (!audioEl) return;
  const nodes = elementGraphMap.get(audioEl);
  if (nodes) {
    nodes.setPitchSemitones(semitones);
  }
}

/**
 * Update real-time Master Audio Normalization settings on the active audio graph.
 */
export function setAudioNormalization(
  audioEl: HTMLAudioElement | null,
  settings: NormalizationSettings
): void {
  if (!audioEl) return;
  const nodes = elementGraphMap.get(audioEl);
  if (nodes) {
    nodes.setNormalization(settings);
  }
}

/**
 * Read current real-time DynamicsCompressor gain reduction in dB.
 */
export function getAudioNormalizationReduction(
  audioEl: HTMLAudioElement | null
): number {
  if (!audioEl) return 0;
  const nodes = elementGraphMap.get(audioEl);
  return nodes ? nodes.getReductionDb() : 0;
}

/**
 * Checks whether a byte buffer already starts with a RIFF/WAVE header.
 */
export function hasWavHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 44 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Extracts raw 16-bit PCM payload bytes from a WAV buffer (finding the "data" subchunk).
 */
export function extractPcmFromWav(wavBytes: Uint8Array): Uint8Array {
  if (!hasWavHeader(wavBytes)) return wavBytes;

  // Walk RIFF chunks starting at byte 12 to locate "data" subchunk
  let offset = 12;
  while (offset + 8 <= wavBytes.length) {
    const isData =
      wavBytes[offset] === 0x64 && // d
      wavBytes[offset + 1] === 0x61 && // a
      wavBytes[offset + 2] === 0x74 && // t
      wavBytes[offset + 3] === 0x61; // a
    const view = new DataView(
      wavBytes.buffer,
      wavBytes.byteOffset + offset + 4,
      4
    );
    const chunkSize = view.getUint32(0, true);
    if (isData) {
      const start = offset + 8;
      const end = Math.min(wavBytes.length, start + chunkSize);
      return wavBytes.slice(start, end);
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  return wavBytes.slice(44);
}

/**
 * Compute normalized amplitude bars directly from raw 16-bit little-endian PCM bytes.
 */
function computePeaksFromPcm16(
  pcmBytes: Uint8Array,
  barCount: number
): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  const peaks = new Float32Array(barCount);
  if (sampleCount === 0) return peaks;

  const view = new DataView(
    pcmBytes.buffer,
    pcmBytes.byteOffset,
    sampleCount * 2
  );
  const samplesPerBar = Math.max(1, Math.floor(sampleCount / barCount));

  let maxVal = 0.001;
  for (let i = 0; i < barCount; i++) {
    const start = i * samplesPerBar;
    const end = Math.min(sampleCount, start + samplesPerBar);
    let sumSq = 0;
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let count = 0;

    for (let s = start; s < end; s += stride) {
      const val = Math.abs(view.getInt16(s * 2, true) / 32768);
      if (val > peak) peak = val;
      sumSq += val * val;
      count++;
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    // Blend RMS and peak for a natural vocal envelope
    const combined = rms * 0.65 + peak * 0.35;
    peaks[i] = combined;
    if (combined > maxVal) maxVal = combined;
  }

  for (let i = 0; i < barCount; i++) {
    // Gentle compression curve so quieter Burmese syllables remain clearly visible
    const norm = peaks[i] / maxVal;
    peaks[i] = Math.min(1, Math.pow(norm, 0.72));
  }

  return peaks;
}

/**
 * Compute normalized amplitude bars from an AudioBuffer's channel 0 data.
 */
function computePeaksFromAudioBuffer(
  audioBuffer: AudioBuffer,
  barCount: number
): Float32Array {
  const channel = audioBuffer.getChannelData(0);
  const peaks = new Float32Array(barCount);
  if (channel.length === 0) return peaks;

  const samplesPerBar = Math.max(1, Math.floor(channel.length / barCount));
  let maxVal = 0.001;

  for (let i = 0; i < barCount; i++) {
    const start = i * samplesPerBar;
    const end = Math.min(channel.length, start + samplesPerBar);
    let sumSq = 0;
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let count = 0;

    for (let s = start; s < end; s += stride) {
      const val = Math.abs(channel[s]);
      if (val > peak) peak = val;
      sumSq += val * val;
      count++;
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const combined = rms * 0.65 + peak * 0.35;
    peaks[i] = combined;
    if (combined > maxVal) maxVal = combined;
  }

  for (let i = 0; i < barCount; i++) {
    const norm = peaks[i] / maxVal;
    peaks[i] = Math.min(1, Math.pow(norm, 0.72));
  }

  return peaks;
}

/**
 * Decode an audio blob URL into normalized waveform bar peaks.
 * Caches results in memory by URL for instant re-renders when switching segments.
 */
export async function decodeWaveformPeaks(
  audioUrl: string,
  barCount = 96,
  pcmBytesFallback?: Uint8Array
): Promise<Float32Array> {
  const cacheKey = `${audioUrl}::${barCount}`;
  const cached = decodedPeaksCache.get(cacheKey);
  if (cached) return cached;

  // Fast path if we already have raw PCM bytes in memory
  if (pcmBytesFallback && pcmBytesFallback.byteLength > 64) {
    const rawPcm = hasWavHeader(pcmBytesFallback)
      ? extractPcmFromWav(pcmBytesFallback)
      : pcmBytesFallback;
    const peaks = computePeaksFromPcm16(rawPcm, barCount);
    decodedPeaksCache.set(cacheKey, peaks);
    return peaks;
  }

  try {
    const response = await fetch(audioUrl);
    const arrayBuffer = await response.arrayBuffer();
    const byteView = new Uint8Array(arrayBuffer);

    // Try direct WAV PCM parsing first (instant & zero AudioContext overhead)
    if (hasWavHeader(byteView)) {
      const pcm = extractPcmFromWav(byteView);
      if (pcm.byteLength > 64) {
        const peaks = computePeaksFromPcm16(pcm, barCount);
        decodedPeaksCache.set(cacheKey, peaks);
        return peaks;
      }
    }

    // Fallback to Web Audio API decodeAudioData for compressed/other formats
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const offlineCtx = new AudioCtx();
    try {
      const decoded = await offlineCtx.decodeAudioData(arrayBuffer.slice(0));
      const peaks = computePeaksFromAudioBuffer(decoded, barCount);
      decodedPeaksCache.set(cacheKey, peaks);
      return peaks;
    } finally {
      offlineCtx.close().catch(() => {});
    }
  } catch (err) {
    console.warn('Waveform peak decoding failed:', err);
    return new Float32Array(barCount).fill(0.18);
  }
}

const SILENCE_GATE_LINEAR = 0.0056; // ~ -45 dBFS active speech gate

function finalizeLoudnessMetrics(
  activeSumSq: number,
  activeCount: number,
  allSumSq: number,
  totalCount: number,
  peak: number,
  targetDb: number
): SegmentLoudness {
  const rms =
    activeCount > 32
      ? Math.sqrt(activeSumSq / activeCount)
      : totalCount > 0
      ? Math.sqrt(allSumSq / totalCount)
      : 0.1;

  const safeRms = Math.max(0.0005, rms);
  const safePeak = Math.max(0.0005, peak);
  const targetLinear = Math.pow(10, targetDb / 20);

  let rawGain = targetLinear / safeRms;
  // Cap gain so peaks stay under -0.5 dBFS (0.944) and stay within musical [-7 dB, +9 dB]
  const peakCeilingGain = 0.944 / safePeak;
  rawGain = Math.min(rawGain, peakCeilingGain * 1.15); // Compressor + limiter catch brief transients cleanly
  const gainFactor = Math.max(0.45, Math.min(2.8, rawGain));

  return {
    rmsDb: 20 * Math.log10(safeRms),
    peakDb: 20 * Math.log10(safePeak),
    gainFactor,
    gainDb: 20 * Math.log10(gainFactor),
  };
}

function computeLoudnessFromPcm16(
  pcmBytes: Uint8Array,
  targetDb: number
): SegmentLoudness {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2);
  if (sampleCount === 0) {
    return { rmsDb: -60, peakDb: -60, gainFactor: 1, gainDb: 0 };
  }

  const view = new DataView(
    pcmBytes.buffer,
    pcmBytes.byteOffset,
    sampleCount * 2
  );
  const stride = Math.max(1, Math.floor(sampleCount / 16000));
  let activeSumSq = 0;
  let activeCount = 0;
  let allSumSq = 0;
  let totalCount = 0;
  let peak = 0;

  for (let i = 0; i < sampleCount; i += stride) {
    const val = Math.abs(view.getInt16(i * 2, true) / 32768);
    if (val > peak) peak = val;
    const sq = val * val;
    allSumSq += sq;
    totalCount++;
    if (val >= SILENCE_GATE_LINEAR) {
      activeSumSq += sq;
      activeCount++;
    }
  }

  return finalizeLoudnessMetrics(
    activeSumSq,
    activeCount,
    allSumSq,
    totalCount,
    peak,
    targetDb
  );
}

function computeLoudnessFromFloat32(
  samples: Float32Array,
  targetDb: number
): SegmentLoudness {
  const sampleCount = samples.length;
  if (sampleCount === 0) {
    return { rmsDb: -60, peakDb: -60, gainFactor: 1, gainDb: 0 };
  }

  const stride = Math.max(1, Math.floor(sampleCount / 16000));
  let activeSumSq = 0;
  let activeCount = 0;
  let allSumSq = 0;
  let totalCount = 0;
  let peak = 0;

  for (let i = 0; i < sampleCount; i += stride) {
    const val = Math.abs(samples[i]);
    if (val > peak) peak = val;
    const sq = val * val;
    allSumSq += sq;
    totalCount++;
    if (val >= SILENCE_GATE_LINEAR) {
      activeSumSq += sq;
      activeCount++;
    }
  }

  return finalizeLoudnessMetrics(
    activeSumSq,
    activeCount,
    allSumSq,
    totalCount,
    peak,
    targetDb
  );
}

/**
 * Measure active speech loudness (RMS dBFS & Peak) and calculate the optimal
 * gain trim for an audio segment to match the target loudness level.
 */
export async function analyzeSegmentLoudness(
  audioUrl: string,
  targetDb = -16,
  pcmBytesFallback?: Uint8Array
): Promise<SegmentLoudness> {
  const cacheKey = `${audioUrl}::${targetDb}`;
  const cached = segmentLoudnessCache.get(cacheKey);
  if (cached) return cached;

  if (pcmBytesFallback && pcmBytesFallback.byteLength > 64) {
    const rawPcm = hasWavHeader(pcmBytesFallback)
      ? extractPcmFromWav(pcmBytesFallback)
      : pcmBytesFallback;
    const metrics = computeLoudnessFromPcm16(rawPcm, targetDb);
    segmentLoudnessCache.set(cacheKey, metrics);
    return metrics;
  }

  try {
    const response = await fetch(audioUrl);
    const arrayBuffer = await response.arrayBuffer();
    const byteView = new Uint8Array(arrayBuffer);

    if (hasWavHeader(byteView)) {
      const pcm = extractPcmFromWav(byteView);
      if (pcm.byteLength > 64) {
        const metrics = computeLoudnessFromPcm16(pcm, targetDb);
        segmentLoudnessCache.set(cacheKey, metrics);
        return metrics;
      }
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const offlineCtx = new AudioCtx();
    try {
      const decoded = await offlineCtx.decodeAudioData(arrayBuffer.slice(0));
      const metrics = computeLoudnessFromFloat32(
        decoded.getChannelData(0),
        targetDb
      );
      segmentLoudnessCache.set(cacheKey, metrics);
      return metrics;
    } finally {
      offlineCtx.close().catch(() => {});
    }
  } catch (err) {
    console.warn('Segment loudness analysis failed:', err);
    return { rmsDb: targetDb, peakDb: -3, gainFactor: 1, gainDb: 0 };
  }
}

/**
 * Apply active-RMS loudness normalization with gentle tanh soft-limiting to a 16-bit PCM chunk
 * so exported full-document WAV downloads maintain consistent loudness across segments.
 */
export function normalizePcm16Buffer(
  pcmBytes: Uint8Array,
  targetDb = -16
): Uint8Array {
  const rawPcm = hasWavHeader(pcmBytes) ? extractPcmFromWav(pcmBytes) : pcmBytes;
  const sampleCount = Math.floor(rawPcm.byteLength / 2);
  if (sampleCount === 0) return rawPcm;

  const { gainFactor } = computeLoudnessFromPcm16(rawPcm, targetDb);
  if (Math.abs(gainFactor - 1) < 0.03) {
    return rawPcm;
  }

  const out = new Uint8Array(sampleCount * 2);
  const inView = new DataView(rawPcm.buffer, rawPcm.byteOffset, sampleCount * 2);
  const outView = new DataView(out.buffer, out.byteOffset, sampleCount * 2);

  for (let i = 0; i < sampleCount; i++) {
    let sample = (inView.getInt16(i * 2, true) / 32768) * gainFactor;
    // Soft knee limiting above +/-0.88 prevents hard digital clipping
    if (Math.abs(sample) > 0.88) {
      const sign = sample < 0 ? -1 : 1;
      const excess = Math.abs(sample) - 0.88;
      sample = sign * (0.88 + 0.115 * Math.tanh(excess / 0.115));
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    outView.setInt16(i * 2, Math.round(clamped * 32767), true);
  }

  return out;
}
