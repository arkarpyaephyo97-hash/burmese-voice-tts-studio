/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type SubtitleFormat = 'srt' | 'vtt';
export type SubtitleGranularity = 'segment' | 'sentence';

export interface SubtitleSegmentInput {
  index: number;
  text: string;
  durationSec?: number;
  isFallback?: boolean;
}

export interface SubtitleCue {
  index: number;
  segmentIndex: number;
  startSec: number;
  endSec: number;
  text: string;
  isEstimated: boolean;
}

export interface SubtitleBuildOptions {
  granularity: SubtitleGranularity;
  speedScale?: number;
  maxCharsPerCue?: number;
}

export interface SubtitleBuildResult {
  cues: SubtitleCue[];
  totalDurationSec: number;
  exactSegmentCount: number;
  estimatedSegmentCount: number;
}

const DEFAULT_SAMPLE_RATE = 24000;
const DEFAULT_BYTES_PER_SAMPLE = 2;
const DEFAULT_CHANNELS = 1;
const MIN_CUE_DURATION_SEC = 0.6;
const MIN_SEGMENT_ESTIMATE_SEC = 1.5;

/**
 * Computes exact duration in seconds from raw 16-bit mono PCM bytes.
 */
export function getPcmDurationSeconds(
  pcmBytes: Uint8Array,
  sampleRate = DEFAULT_SAMPLE_RATE,
  channels = DEFAULT_CHANNELS,
  bytesPerSample = DEFAULT_BYTES_PER_SAMPLE
): number {
  const bytesPerSecond = sampleRate * channels * bytesPerSample;
  if (!pcmBytes || pcmBytes.byteLength === 0 || bytesPerSecond <= 0) {
    return 0;
  }
  return pcmBytes.byteLength / bytesPerSecond;
}

/**
 * Parses a RIFF/WAVE Blob header to determine exact playback duration without decoding via AudioContext.
 */
export async function getWavBlobDurationSeconds(blob: Blob): Promise<number | null> {
  try {
    const headerBytes = new Uint8Array(await blob.slice(0, Math.min(blob.size, 4096)).arrayBuffer());
    if (headerBytes.byteLength < 44) return null;

    // Verify RIFF....WAVE magic
    if (
      headerBytes[0] !== 0x52 ||
      headerBytes[1] !== 0x49 ||
      headerBytes[2] !== 0x46 ||
      headerBytes[3] !== 0x46 ||
      headerBytes[8] !== 0x57 ||
      headerBytes[9] !== 0x41 ||
      headerBytes[10] !== 0x56 ||
      headerBytes[11] !== 0x45
    ) {
      return null;
    }

    const view = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
    let byteRate = 0;
    let dataSize = 0;
    let offset = 12;

    while (offset + 8 <= headerBytes.byteLength) {
      const id = String.fromCharCode(
        headerBytes[offset],
        headerBytes[offset + 1],
        headerBytes[offset + 2],
        headerBytes[offset + 3]
      );
      const chunkSize = view.getUint32(offset + 4, true);

      if (id === 'fmt ' && offset + 8 + 12 <= headerBytes.byteLength) {
        byteRate = view.getUint32(offset + 8 + 8, true);
      } else if (id === 'data') {
        dataSize = chunkSize;
        break;
      }

      offset += 8 + chunkSize + (chunkSize % 2);
    }

    if (byteRate > 0 && dataSize > 0) {
      return dataSize / byteRate;
    }

    if (byteRate > 0 && blob.size > 44) {
      return (blob.size - 44) / byteRate;
    }
  } catch {
    // Fall through to null so caller can fall back cleanly
  }
  return null;
}

/**
 * Estimates spoken Burmese reading duration (at 1.0x speed) when WAV audio is not yet available
 * or when using browser SpeechSynthesis fallback.
 */
export function estimateSpeechDurationSeconds(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return MIN_SEGMENT_ESTIMATE_SEC;

  // Count non-whitespace characters + subtle pause weight for Burmese/Latin punctuation
  const charCount = cleaned.replace(/\s+/g, '').length;
  const majorPauses = (cleaned.match(/[။.!?\n]/g) || []).length;
  const minorPauses = (cleaned.match(/[၊,;]/g) || []).length;

  // Typical clear Burmese narration runs ~12.5 Unicode codepoints/sec
  const estimated = charCount / 12.5 + majorPauses * 0.35 + minorPauses * 0.15;
  return Math.max(MIN_SEGMENT_ESTIMATE_SEC, Number(estimated.toFixed(3)));
}

/**
 * Splits a Burmese/multilingual segment into readable video caption phrases while preserving punctuation.
 */
export function splitSegmentIntoSubtitleSentences(
  text: string,
  maxCharsPerCue = 95
): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // Split by newlines first, then Burmese full stop (။) and Latin sentence terminators
  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const rawSentences: string[] = [];

  for (const paragraph of paragraphs) {
    const parts = paragraph.split(/(?<=[။.!?])\s*/u).filter((s) => s.trim().length > 0);
    if (parts.length === 0) {
      rawSentences.push(paragraph);
    } else {
      for (const part of parts) {
        rawSentences.push(part.trim());
      }
    }
  }

  // Merge very short trailing fragments (e.g. stray punctuation or <= 8 char interjections)
  const merged: string[] = [];
  for (const sentence of rawSentences) {
    if (merged.length > 0 && sentence.length <= 8 && merged[merged.length - 1].length + sentence.length <= maxCharsPerCue) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${sentence}`;
    } else {
      merged.push(sentence);
    }
  }

  // Subdivide overly long single sentences along Burmese commas (၊), Latin commas, or spaces
  const finalPhrases: string[] = [];
  for (const sentence of merged) {
    if (sentence.length <= maxCharsPerCue) {
      finalPhrases.push(sentence);
      continue;
    }

    const clauses = sentence.split(/(?<=[၊,;])\s*/u).filter((c) => c.trim().length > 0);
    let buffer = '';

    const pushBuffer = (str: string) => {
      const trimmed = str.trim();
      if (!trimmed) return;
      if (trimmed.length <= maxCharsPerCue) {
        finalPhrases.push(trimmed);
        return;
      }

      // Word/space fallback wrap for very long unpunctuated Burmese clauses
      const words = trimmed.split(/\s+/);
      let line = '';
      for (const word of words) {
        if (!line) {
          line = word;
        } else if (line.length + 1 + word.length <= maxCharsPerCue) {
          line += ` ${word}`;
        } else {
          finalPhrases.push(line);
          line = word;
        }
      }
      if (line) {
        finalPhrases.push(line);
      }
    };

    for (const clause of clauses) {
      const trimmedClause = clause.trim();
      if (!buffer) {
        buffer = trimmedClause;
      } else if (buffer.length + 1 + trimmedClause.length <= maxCharsPerCue) {
        buffer = `${buffer} ${trimmedClause}`;
      } else {
        pushBuffer(buffer);
        buffer = trimmedClause;
      }
    }
    if (buffer) {
      pushBuffer(buffer);
    }
  }

  return finalPhrases.length > 0 ? finalPhrases : [normalized];
}

function getSpeechWeight(text: string): number {
  const nonSpace = text.replace(/\s+/g, '').length;
  const pauses = (text.match(/[။.!?]/g) || []).length * 4 + (text.match(/[၊,;]/g) || []).length * 2;
  return Math.max(1, nonSpace + pauses);
}

/**
 * Builds cumulative timeline cues across all reading segments.
 * Segment boundaries are strictly preserved to match the stitched WAV timeline.
 */
export function buildSubtitleCues(
  segments: SubtitleSegmentInput[],
  options: SubtitleBuildOptions
): SubtitleBuildResult {
  const speedScale = options.speedScale && options.speedScale > 0 ? options.speedScale : 1.0;
  const maxCharsPerCue = options.maxCharsPerCue ?? 95;

  const cues: SubtitleCue[] = [];
  let cursorSec = 0;
  let exactSegmentCount = 0;
  let estimatedSegmentCount = 0;
  let cueCounter = 1;

  for (const seg of segments) {
    const cleanText = seg.text.trim();
    if (!cleanText) continue;

    const hasExactDuration =
      typeof seg.durationSec === 'number' &&
      Number.isFinite(seg.durationSec) &&
      seg.durationSec > 0 &&
      !seg.isFallback;

    const rawDuration = hasExactDuration
      ? seg.durationSec!
      : estimateSpeechDurationSeconds(cleanText);

    const scaledDuration = Math.max(MIN_CUE_DURATION_SEC, rawDuration / speedScale);

    if (hasExactDuration) {
      exactSegmentCount++;
    } else {
      estimatedSegmentCount++;
    }

    const segStart = cursorSec;
    const segEnd = cursorSec + scaledDuration;

    if (options.granularity === 'segment') {
      cues.push({
        index: cueCounter++,
        segmentIndex: seg.index,
        startSec: segStart,
        endSec: segEnd,
        text: cleanText,
        isEstimated: !hasExactDuration,
      });
    } else {
      const phrases = splitSegmentIntoSubtitleSentences(cleanText, maxCharsPerCue);
      const weights = phrases.map(getSpeechWeight);
      const totalWeight = weights.reduce((acc, w) => acc + w, 0) || 1;

      let subCursor = segStart;
      for (let i = 0; i < phrases.length; i++) {
        const isLast = i === phrases.length - 1;
        const proportion = weights[i] / totalWeight;
        const nextEnd = isLast
          ? segEnd
          : Math.min(segEnd, subCursor + scaledDuration * proportion);

        cues.push({
          index: cueCounter++,
          segmentIndex: seg.index,
          startSec: subCursor,
          endSec: Math.max(subCursor + 0.05, nextEnd),
          text: phrases[i],
          isEstimated: !hasExactDuration,
        });
        subCursor = nextEnd;
      }
    }

    cursorSec = segEnd;
  }

  return {
    cues,
    totalDurationSec: cursorSec,
    exactSegmentCount,
    estimatedSegmentCount,
  };
}

function splitTimestampParts(seconds: number): {
  hours: string;
  minutes: string;
  secs: string;
  millis: string;
} {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalMillis = Math.round(safeSeconds * 1000);

  const ms = totalMillis % 1000;
  const totalSeconds = Math.floor(totalMillis / 1000);
  const s = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const m = totalMinutes % 60;
  const h = Math.floor(totalMinutes / 60);

  return {
    hours: String(h).padStart(2, '0'),
    minutes: String(m).padStart(2, '0'),
    secs: String(s).padStart(2, '0'),
    millis: String(ms).padStart(3, '0'),
  };
}

/**
 * Formats seconds as SubRip timestamp: HH:MM:SS,mmm
 */
export function formatSrtTimestamp(seconds: number): string {
  const { hours, minutes, secs, millis } = splitTimestampParts(seconds);
  return `${hours}:${minutes}:${secs},${millis}`;
}

/**
 * Formats seconds as WebVTT timestamp: HH:MM:SS.mmm
 */
export function formatVttTimestamp(seconds: number): string {
  const { hours, minutes, secs, millis } = splitTimestampParts(seconds);
  return `${hours}:${minutes}:${secs}.${millis}`;
}

/**
 * Formats seconds as compact MM:SS or H:MM:SS for UI timeline counters.
 */
export function formatCompactDuration(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
  const h = Math.floor(safeSeconds / 3600);
  const m = Math.floor((safeSeconds % 3600) / 60);
  const s = safeSeconds % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function sanitizeCueText(text: string): string {
  // Prevent accidental WebVTT/SRT cue timing arrow injection
  return text.replace(/-->/g, '->').trim();
}

/**
 * Serializes cues to SubRip (.srt) format.
 */
export function serializeToSrt(cues: SubtitleCue[]): string {
  return cues
    .map((cue, i) => {
      const start = formatSrtTimestamp(cue.startSec);
      const end = formatSrtTimestamp(cue.endSec);
      return `${i + 1}\n${start} --> ${end}\n${sanitizeCueText(cue.text)}`;
    })
    .join('\n\n')
    .concat(cues.length > 0 ? '\n' : '');
}

/**
 * Serializes cues to WebVTT (.vtt) format.
 */
export function serializeToVtt(cues: SubtitleCue[]): string {
  const body = cues
    .map((cue, i) => {
      const start = formatVttTimestamp(cue.startSec);
      const end = formatVttTimestamp(cue.endSec);
      return `${i + 1}\n${start} --> ${end}\n${sanitizeCueText(cue.text)}`;
    })
    .join('\n\n');

  return body ? `WEBVTT\n\n${body}\n` : 'WEBVTT\n';
}

/**
 * Serializes cues to the requested subtitle format.
 */
export function serializeSubtitles(cues: SubtitleCue[], format: SubtitleFormat): string {
  return format === 'srt' ? serializeToSrt(cues) : serializeToVtt(cues);
}

/**
 * Downloads serialized subtitles as a .srt or .vtt file.
 * Includes UTF-8 BOM for .srt so NLEs (Premiere Pro, Resolve, VLC on Windows) decode Burmese script cleanly.
 */
export function downloadSubtitleFile(
  content: string,
  format: SubtitleFormat,
  baseFileName: string
): void {
  const payload = format === 'srt' ? `\uFEFF${content}` : content;
  const mimeType =
    format === 'vtt' ? 'text/vtt;charset=utf-8' : 'application/x-subrip;charset=utf-8';
  const blob = new Blob([payload], { type: mimeType });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseFileName}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
