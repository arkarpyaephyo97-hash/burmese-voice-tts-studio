/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface MasterStemInput {
  id: string;
  name: string;
  source: 'upload' | 'session' | 'history';
  buffer: AudioBuffer;
  durationSec: number;
  gainDb: number;
}

export interface InstrumentalTrackInput {
  name: string;
  buffer: AudioBuffer;
  durationSec: number;
}

export interface EpisodeMasterSettings {
  stemGapSec: number; // Silence pause between consecutive stems (default 0.4s)
  bedGainDb: number; // Base instrumental level in dB (default -26 dB)
  sidechainEnabled: boolean; // Auto-duck instrumental when narration is active
  duckDepthDb: number; // Additional reduction during speech (e.g. -8 dB)
  introLeadSec: number; // Instrumental lead-in before Stem 1 (when bed is loaded)
  outroTailSec: number; // Instrumental fade-out tail after final stem
  targetRmsDb: number; // Master normalization target (-14 dBFS)
  outputSampleRate: number; // 48000 Hz stereo standard for video production
}

export interface ScheduledStemRange {
  id: string;
  name: string;
  index: number;
  startSec: number;
  endSec: number;
}

export interface EpisodeMasterResult {
  wavBlob: Blob;
  wavUrl: string;
  durationSec: number;
  sampleRate: number;
  measuredRmsDb: number;
  measuredPeakDb: number;
  fileSizeBytes: number;
  waveformPeaks: Float32Array;
  duckingEnvelope: Float32Array; // Values in (0..1] across the episode timeline for visualization
  stemRanges: ScheduledStemRange[];
}

export const DEFAULT_MASTER_SETTINGS: EpisodeMasterSettings = {
  stemGapSec: 0.4,
  bedGainDb: -26,
  sidechainEnabled: true,
  duckDepthDb: -8,
  introLeadSec: 1.5,
  outroTailSec: 2.5,
  targetRmsDb: -14,
  outputSampleRate: 48000,
};

export const MAX_MASTER_STEMS = 6;

const PEAK_CEILING_LINEAR = Math.pow(10, -1.0 / 20); // -1.0 dBFS true-peak ceiling (~0.8913)
const SOFT_KNEE_START_LINEAR = Math.pow(10, -2.5 / 20); // Smooth soft-knee onset (~0.7499)

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(gain, 1e-6));
}

/**
 * Decodes any browser-supported audio Blob/File (WAV, MP3, M4A, OGG, FLAC) into an AudioBuffer.
 */
export async function decodeAudioBlob(blob: Blob): Promise<AudioBuffer> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    return await ctx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/**
 * Computes the timeline placement for all ordered stems and total episode duration.
 */
export function computeEpisodeTimeline(
  stems: MasterStemInput[],
  hasInstrumental: boolean,
  settings: EpisodeMasterSettings
): { stemRanges: ScheduledStemRange[]; totalDurationSec: number } {
  if (stems.length === 0) {
    return { stemRanges: [], totalDurationSec: 0 };
  }

  const introOffset = hasInstrumental ? Math.max(0, settings.introLeadSec) : 0;
  const outroTail = hasInstrumental ? Math.max(0.5, settings.outroTailSec) : 0.25;
  const gap = Math.max(0, settings.stemGapSec);

  const stemRanges: ScheduledStemRange[] = [];
  let cursor = introOffset;

  stems.forEach((stem, idx) => {
    const startSec = cursor;
    const endSec = startSec + stem.durationSec;
    stemRanges.push({
      id: stem.id,
      name: stem.name,
      index: idx,
      startSec,
      endSec,
    });
    cursor = endSec + (idx < stems.length - 1 ? gap : 0);
  });

  const totalDurationSec = cursor + outroTail;
  return { stemRanges, totalDurationSec };
}

/**
 * Generates a broadcast-grade sidechain ducking gain curve (at 25 Hz / 40ms frames)
 * by analyzing real frame-by-frame speech RMS energy across all scheduled narration stems.
 * Includes attack, hold (prevents awkward pumping between syllables), and smooth release.
 */
function buildSidechainDuckCurve(
  stems: MasterStemInput[],
  stemRanges: ScheduledStemRange[],
  totalDurationSec: number,
  duckDepthDb: number
): Float32Array {
  const frameRate = 25; // 40ms per frame
  const numFrames = Math.max(2, Math.ceil(totalDurationSec * frameRate) + 1);
  const speechActivity = new Uint8Array(numFrames);

  const speechGateLinear = dbToGain(-36); // Voice activity threshold (-36 dBFS)

  // Step 1: Detect active speech frames directly from each stem's audio samples
  for (let i = 0; i < stems.length; i++) {
    const stem = stems[i];
    const range = stemRanges[i];
    if (!range) continue;

    const ch0 = stem.buffer.getChannelData(0);
    const ch1 = stem.buffer.numberOfChannels > 1 ? stem.buffer.getChannelData(1) : null;
    const sr = stem.buffer.sampleRate;
    const stemGain = dbToGain(stem.gainDb);

    const startFrame = Math.max(0, Math.floor(range.startSec * frameRate));
    const endFrame = Math.min(numFrames - 1, Math.ceil(range.endSec * frameRate));

    for (let f = startFrame; f <= endFrame; f++) {
      const tLocalStart = f / frameRate - range.startSec;
      const tLocalEnd = (f + 1) / frameRate - range.startSec;
      const sStart = Math.max(0, Math.floor(tLocalStart * sr));
      const sEnd = Math.min(ch0.length, Math.ceil(tLocalEnd * sr));
      if (sEnd <= sStart) continue;

      let sumSq = 0;
      const step = Math.max(1, Math.floor((sEnd - sStart) / 128));
      let count = 0;
      for (let s = sStart; s < sEnd; s += step) {
        const sample = ch1 ? 0.5 * (ch0[s] + ch1[s]) : ch0[s];
        const scaled = sample * stemGain;
        sumSq += scaled * scaled;
        count++;
      }
      const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
      if (rms >= speechGateLinear) {
        speechActivity[f] = 1;
      }
    }
  }

  // Step 2: Apply look-ahead (80ms = 2 frames) + hold (320ms = 8 frames) so the bed ducks cleanly
  // just before narration starts and stays steady across natural word pauses
  const lookAheadFrames = 2;
  const holdFrames = 8;
  const gatedTarget = new Float32Array(numFrames);
  const duckedGain = dbToGain(Math.min(0, duckDepthDb));

  let holdRemaining = 0;
  for (let f = 0; f < numFrames; f++) {
    let activeNow = speechActivity[f] === 1;
    if (!activeNow) {
      for (let la = 1; la <= lookAheadFrames && f + la < numFrames; la++) {
        if (speechActivity[f + la] === 1) {
          activeNow = true;
          break;
        }
      }
    }

    if (activeNow) {
      holdRemaining = holdFrames;
      gatedTarget[f] = duckedGain;
    } else if (holdRemaining > 0) {
      holdRemaining--;
      gatedTarget[f] = duckedGain;
    } else {
      gatedTarget[f] = 1.0;
    }
  }

  // Step 3: Asymmetric exponential smoothing (fast 100ms attack, smooth 500ms release)
  const dt = 1 / frameRate;
  const attackCoeff = 1 - Math.exp(-dt / 0.1);
  const releaseCoeff = 1 - Math.exp(-dt / 0.45);
  const curve = new Float32Array(numFrames);

  let current = gatedTarget[0];
  curve[0] = current;
  for (let f = 1; f < numFrames; f++) {
    const target = gatedTarget[f];
    const coeff = target < current ? attackCoeff : releaseCoeff;
    current += (target - current) * coeff;
    curve[f] = Math.max(0.01, Math.min(1.0, current));
  }

  return curve;
}

/**
 * Transparent soft-knee limiter with hard ceiling at -1.0 dBFS.
 */
function softLimitSample(sample: number): number {
  const abs = Math.abs(sample);
  if (abs <= SOFT_KNEE_START_LINEAR) return sample;

  const sign = sample < 0 ? -1 : 1;
  const headroom = PEAK_CEILING_LINEAR - SOFT_KNEE_START_LINEAR;
  const excess = (abs - SOFT_KNEE_START_LINEAR) / headroom;
  const compressed = SOFT_KNEE_START_LINEAR + headroom * Math.tanh(excess);
  return sign * Math.min(PEAK_CEILING_LINEAR, compressed);
}

/**
 * Measures active integrated RMS (ignoring deep silence < -50 dBFS) on stereo buffers,
 * normalizes to targetRmsDb (-14 dBFS), and applies soft-knee true-peak limiting.
 */
function normalizeStereoBufferInPlace(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  targetRmsDb: number
): { measuredRmsDb: number; measuredPeakDb: number } {
  const length = left.length;
  const windowSamples = Math.max(1, Math.floor(sampleRate * 0.1)); // 100ms integration windows
  const silenceGateSq = Math.pow(dbToGain(-50), 2);

  let activeEnergySum = 0;
  let activeWindowCount = 0;

  for (let i = 0; i < length; i += windowSamples) {
    const end = Math.min(length, i + windowSamples);
    let winSq = 0;
    for (let s = i; s < end; s++) {
      winSq += 0.5 * (left[s] * left[s] + right[s] * right[s]);
    }
    const meanSq = winSq / (end - i);
    if (meanSq >= silenceGateSq) {
      activeEnergySum += meanSq;
      activeWindowCount++;
    }
  }

  const rawActiveRms =
    activeWindowCount > 0 ? Math.sqrt(activeEnergySum / activeWindowCount) : 0;
  const targetRmsLinear = dbToGain(targetRmsDb);

  // Clamp gain adjustment to sensible broadcast bounds (-18 dB to +24 dB)
  let makeupGain = rawActiveRms > 1e-5 ? targetRmsLinear / rawActiveRms : 1.0;
  makeupGain = Math.max(dbToGain(-18), Math.min(dbToGain(24), makeupGain));

  let postPeak = 0;
  let postActiveEnergySum = 0;
  let postActiveWindows = 0;

  for (let i = 0; i < length; i += windowSamples) {
    const end = Math.min(length, i + windowSamples);
    let winSq = 0;
    for (let s = i; s < end; s++) {
      const l = softLimitSample(left[s] * makeupGain);
      const r = softLimitSample(right[s] * makeupGain);
      left[s] = l;
      right[s] = r;

      const absL = Math.abs(l);
      const absR = Math.abs(r);
      if (absL > postPeak) postPeak = absL;
      if (absR > postPeak) postPeak = absR;
      winSq += 0.5 * (l * l + r * r);
    }
    const meanSq = winSq / (end - i);
    if (meanSq >= silenceGateSq) {
      postActiveEnergySum += meanSq;
      postActiveWindows++;
    }
  }

  const finalRms =
    postActiveWindows > 0 ? Math.sqrt(postActiveEnergySum / postActiveWindows) : 0;

  return {
    measuredRmsDb: gainToDb(finalRms),
    measuredPeakDb: gainToDb(postPeak),
  };
}

/**
 * Downsamples stereo float PCM into peak amplitudes for crisp waveform rendering.
 */
function extractPreviewPeaks(
  left: Float32Array,
  right: Float32Array,
  barCount = 240
): Float32Array {
  const peaks = new Float32Array(barCount);
  const blockSize = Math.max(1, Math.floor(left.length / barCount));

  for (let b = 0; b < barCount; b++) {
    const start = b * blockSize;
    const end = Math.min(left.length, start + blockSize);
    const step = Math.max(1, Math.floor((end - start) / 64));
    let maxVal = 0;
    for (let s = start; s < end; s += step) {
      const v = Math.max(Math.abs(left[s]), Math.abs(right[s]));
      if (v > maxVal) maxVal = v;
    }
    peaks[b] = Math.min(1, maxVal);
  }
  return peaks;
}

/**
 * Encodes stereo Float32 channels into a standard 16-bit interleaved Stereo RIFF/WAVE Blob.
 */
function encodeStereoWav16(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Blob {
  const numFrames = left.length;
  const numChannels = 2;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataByteLength = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  view.setUint32(0, 0x52494646, false); // "RIFF"
  view.setUint32(4, 36 + dataByteLength, true);
  view.setUint32(8, 0x57415645, false); // "WAVE"

  // fmt sub-chunk
  view.setUint32(12, 0x666d7420, false); // "fmt "
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true); // byte rate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample

  // data sub-chunk
  view.setUint32(36, 0x64617461, false); // "data"
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const lClamped = Math.max(-1, Math.min(1, left[i]));
    const rClamped = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, lClamped < 0 ? lClamped * 0x8000 : lClamped * 0x7fff, true);
    view.setInt16(offset + 2, rClamped < 0 ? rClamped * 0x8000 : rClamped * 0x7fff, true);
    offset += 4;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Full Web Audio OfflineAudioContext Multi-Track Episode Master pipeline:
 * 1. Sequences up to 6 WAV stems with inter-stem gaps and click-free micro-fades
 * 2. Mixes optional looping stereo instrumental track at bedGainDb (-26 dB default)
 * 3. Applies sample-analyzed sidechain ducking automation when narration is active
 * 4. Runs vocal bus glue compression + high-pass cleanup
 * 5. Normalizes rendered stereo master to -14 dBFS active RMS with -1.0 dBFS peak limiter
 * 6. Exports 48 kHz 16-bit Stereo WAV Blob
 */
export async function renderEpisodeMaster(
  stems: MasterStemInput[],
  instrumental: InstrumentalTrackInput | null,
  settings: EpisodeMasterSettings
): Promise<EpisodeMasterResult> {
  if (stems.length === 0) {
    throw new Error('Add at least one narration WAV stem to master an episode.');
  }

  const sampleRate = settings.outputSampleRate || 48000;
  const hasBed = Boolean(instrumental);
  const { stemRanges, totalDurationSec } = computeEpisodeTimeline(stems, hasBed, settings);
  const totalSamples = Math.max(1, Math.ceil(totalDurationSec * sampleRate));

  const duckCurve =
    hasBed && settings.sidechainEnabled
      ? buildSidechainDuckCurve(stems, stemRanges, totalDurationSec, settings.duckDepthDb)
      : new Float32Array(2).fill(1.0);

  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;

  const offlineCtx = new OfflineCtx(2, totalSamples, sampleRate);

  // Master summing bus
  const masterSum = offlineCtx.createGain();
  masterSum.gain.value = 1.0;

  // Gentle master safety bus compressor before final -14 dBFS normalization pass
  const masterBusComp = offlineCtx.createDynamicsCompressor();
  masterBusComp.threshold.value = -10;
  masterBusComp.knee.value = 12;
  masterBusComp.ratio.value = 2.2;
  masterBusComp.attack.value = 0.01;
  masterBusComp.release.value = 0.16;

  masterSum.connect(masterBusComp);
  masterBusComp.connect(offlineCtx.destination);

  // Narration vocal bus: 75 Hz sub-rumble filter + broadcast vocal compressor
  const vocalHighPass = offlineCtx.createBiquadFilter();
  vocalHighPass.type = 'highpass';
  vocalHighPass.frequency.value = 75;
  vocalHighPass.Q.value = 0.707;

  const vocalCompressor = offlineCtx.createDynamicsCompressor();
  vocalCompressor.threshold.value = -20;
  vocalCompressor.knee.value = 10;
  vocalCompressor.ratio.value = 3.0;
  vocalCompressor.attack.value = 0.006;
  vocalCompressor.release.value = 0.16;

  vocalHighPass.connect(vocalCompressor);
  vocalCompressor.connect(masterSum);

  // Schedule all narration stems in sequence
  for (let i = 0; i < stems.length; i++) {
    const stem = stems[i];
    const range = stemRanges[i];
    if (!range) continue;

    const src = offlineCtx.createBufferSource();
    src.buffer = stem.buffer;

    const stemGain = offlineCtx.createGain();
    const targetGain = dbToGain(stem.gainDb);
    const fadeSec = Math.min(0.015, stem.durationSec * 0.25);

    stemGain.gain.setValueAtTime(0.0001, range.startSec);
    stemGain.gain.linearRampToValueAtTime(targetGain, range.startSec + fadeSec);
    stemGain.gain.setValueAtTime(targetGain, Math.max(range.startSec + fadeSec, range.endSec - fadeSec));
    stemGain.gain.linearRampToValueAtTime(0.0001, range.endSec);

    src.connect(stemGain);
    stemGain.connect(vocalHighPass);
    src.start(range.startSec);
    src.stop(range.endSec + 0.02);
  }

  // Schedule background instrumental track with looping, -26 dB base level, fade-in/out & sidechain ducking
  if (instrumental) {
    const bedSource = offlineCtx.createBufferSource();
    bedSource.buffer = instrumental.buffer;
    bedSource.loop = true;
    bedSource.loopStart = 0;
    bedSource.loopEnd = instrumental.durationSec;

    const bedBaseGain = offlineCtx.createGain();
    bedBaseGain.gain.value = dbToGain(settings.bedGainDb);

    const sidechainGain = offlineCtx.createGain();
    if (settings.sidechainEnabled && duckCurve.length >= 2) {
      sidechainGain.gain.setValueCurveAtTime(duckCurve, 0, totalDurationSec);
    } else {
      sidechainGain.gain.value = 1.0;
    }

    const bedFadeGain = offlineCtx.createGain();
    const fadeInDur = Math.min(1.2, totalDurationSec * 0.15);
    const fadeOutDur = Math.min(Math.max(1.2, settings.outroTailSec), totalDurationSec * 0.35);
    const fadeOutStart = Math.max(fadeInDur, totalDurationSec - fadeOutDur);

    bedFadeGain.gain.setValueAtTime(0.0001, 0);
    bedFadeGain.gain.linearRampToValueAtTime(1.0, fadeInDur);
    bedFadeGain.gain.setValueAtTime(1.0, fadeOutStart);
    bedFadeGain.gain.exponentialRampToValueAtTime(0.0001, totalDurationSec);

    bedSource.connect(bedBaseGain);
    bedBaseGain.connect(sidechainGain);
    sidechainGain.connect(bedFadeGain);
    bedFadeGain.connect(masterSum);

    bedSource.start(0);
    bedSource.stop(totalDurationSec);
  }

  // Render full stereo episode offline
  const rendered = await offlineCtx.startRendering();
  const left = rendered.getChannelData(0);
  const right =
    rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : new Float32Array(left);

  // Precision -14 dBFS active RMS normalization + -1.0 dBFS true-peak limiter
  const { measuredRmsDb, measuredPeakDb } = normalizeStereoBufferInPlace(
    left,
    right,
    sampleRate,
    settings.targetRmsDb
  );

  const waveformPeaks = extractPreviewPeaks(left, right, 240);
  const wavBlob = encodeStereoWav16(left, right, sampleRate);
  const wavUrl = URL.createObjectURL(wavBlob);

  // Downsample duckCurve to 240 points matching waveformPeaks for crisp overlay drawing
  const previewDuck = new Float32Array(240);
  for (let i = 0; i < 240; i++) {
    const idx = Math.min(
      duckCurve.length - 1,
      Math.floor((i / 240) * duckCurve.length)
    );
    previewDuck[i] = duckCurve[idx];
  }

  return {
    wavBlob,
    wavUrl,
    durationSec: totalDurationSec,
    sampleRate,
    measuredRmsDb,
    measuredPeakDb,
    fileSizeBytes: wavBlob.size,
    waveformPeaks,
    duckingEnvelope: previewDuck,
    stemRanges,
  };
}
