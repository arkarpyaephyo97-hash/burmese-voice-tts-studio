import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Activity, AudioWaveform } from 'lucide-react';
import { decodeWaveformPeaks } from '../utils/audioAnalyser';

export interface AudioWaveformVisualizerProps {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  analyser: AnalyserNode | null;
  audioUrl: string | null;
  pcmBytes?: Uint8Array;
  isPlaying: boolean;
  isBuffering: boolean;
  isFallback: boolean;
  currentTime: number;
  duration: number;
  segmentIndex: number;
  totalSegments: number;
  onSeek: (timeSeconds: number) => void;
}

type VisualizerMode = 'waveform' | 'spectrum';

const BAR_COUNT = 96;
const SPECTRUM_BARS = 56;

function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const AudioWaveformVisualizer: React.FC<AudioWaveformVisualizerProps> = ({
  audioRef,
  analyser,
  audioUrl,
  pcmBytes,
  isPlaying,
  isBuffering,
  isFallback,
  currentTime,
  duration,
  segmentIndex,
  totalSegments,
  onSeek,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const vuBarsRef = useRef<(HTMLSpanElement | null)[]>([]);

  const [mode, setMode] = useState<VisualizerMode>('waveform');
  const [peaks, setPeaks] = useState<Float32Array | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 600, height: 84 });
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Reusable typed arrays for zero-GC 60fps audio analysis
  const freqDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const timeDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const peakHoldRef = useRef<Float32Array>(new Float32Array(SPECTRUM_BARS));
  const smoothEnergyRef = useRef<number>(0);
  const reducedMotionRef = useRef<boolean>(false);

  // Detect prefers-reduced-motion
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionRef.current = mq.matches;
    const handler = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  // Decode actual audio segment into normalized waveform peaks
  useEffect(() => {
    let cancelled = false;

    if (!audioUrl || audioUrl === 'fallback' || isFallback) {
      setPeaks(null);
      return;
    }

    decodeWaveformPeaks(audioUrl, BAR_COUNT, pcmBytes).then((decoded) => {
      if (!cancelled) {
        setPeaks(decoded);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [audioUrl, pcmBytes, isFallback]);

  // Observe container width for sharp high-DPI canvas resizing
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setCanvasSize({
          width: Math.floor(rect.width),
          height: 84,
        });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const canScrub = !isFallback && !isBuffering && duration > 0;

  const computeRatioFromClientX = useCallback((clientX: number): number => {
    const el = containerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canScrub) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = computeRatioFromClientX(e.clientX);
    setIsDragging(true);
    setHoverRatio(ratio);
    onSeek(ratio * duration);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canScrub) return;
    const ratio = computeRatioFromClientX(e.clientX);
    setHoverRatio(ratio);
    if (isDragging) {
      onSeek(ratio * duration);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDragging) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture already released
      }
      setIsDragging(false);
    }
  };

  const handlePointerLeave = () => {
    if (!isDragging) {
      setHoverRatio(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canScrub) return;
    const step = e.shiftKey ? 5 : 2;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(Math.max(0, currentTime - step));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(Math.min(duration, currentTime + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(duration);
    }
  };

  // Main high-DPI Canvas render & real-time Web Audio animation loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvasSize;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    // Ensure analyser typed arrays match bin count
    if (analyser) {
      if (
        !freqDataRef.current ||
        freqDataRef.current.length !== analyser.frequencyBinCount
      ) {
        freqDataRef.current = new Uint8Array(
          new ArrayBuffer(analyser.frequencyBinCount)
        );
      }
      if (!timeDataRef.current || timeDataRef.current.length !== analyser.fftSize) {
        timeDataRef.current = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      }
    }

    let rafId: number | null = null;

    const updateVuMeter = (level: number) => {
      const bars = vuBarsRef.current;
      for (let i = 0; i < 5; i++) {
        const el = bars[i];
        if (!el) continue;
        const threshold = (i + 1) * 0.16;
        const active = level >= threshold;
        if (active) {
          el.style.opacity = '1';
          el.style.backgroundColor =
            i === 4 ? '#fbbf24' : i >= 2 ? '#f59e0b' : '#10b981';
        } else {
          el.style.opacity = '0.22';
          el.style.backgroundColor = '#475569';
        }
      }
    };

    const drawFrame = (nowMs: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const tSec = nowMs * 0.001;
      const reduced = reducedMotionRef.current;

      // Read smooth 60fps progress directly from HTMLAudioElement when playing
      const liveTime =
        audioRef.current && !isFallback && Number.isFinite(audioRef.current.currentTime)
          ? audioRef.current.currentTime
          : currentTime;
      const liveDuration =
        audioRef.current && !isFallback && Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0
          ? audioRef.current.duration
          : duration;
      const progress =
        liveDuration > 0 ? Math.max(0, Math.min(1, liveTime / liveDuration)) : 0;

      // Sample real-time Web Audio API data
      let liveEnergy = 0;
      const freqData = freqDataRef.current;
      const timeData = timeDataRef.current;

      if (analyser && isPlaying && !isFallback && freqData && timeData) {
        analyser.getByteFrequencyData(freqData);
        analyser.getByteTimeDomainData(timeData);

        // Compute real-time RMS from time-domain waveform
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const sample = (timeData[i] - 128) / 128;
          sumSq += sample * sample;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        // Scale speech RMS (typical 0.05–0.35) cleanly into 0..1 visual energy
        const targetEnergy = Math.min(1, rms * 3.4);
        smoothEnergyRef.current += (targetEnergy - smoothEnergyRef.current) * 0.32;
        liveEnergy = smoothEnergyRef.current;
      } else {
        smoothEnergyRef.current *= 0.85;
        liveEnergy = smoothEnergyRef.current;
      }

      updateVuMeter(isPlaying && isFallback ? 0.45 : liveEnergy);

      // Subtle center baseline rail
      const centerY = mode === 'waveform' ? Math.round(height * 0.54) : height - 14;
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, centerY + 0.5);
      ctx.lineTo(width, centerY + 0.5);
      ctx.stroke();

      // State 1: Buffering / Synthesizing shimmer
      if (isBuffering) {
        const barCount = 72;
        const step = width / barCount;
        const barW = Math.max(2, step - 2.5);
        for (let i = 0; i < barCount; i++) {
          const norm = i / barCount;
          const wave = reduced
            ? 0.2
            : 0.14 +
              0.24 *
                Math.pow(
                  0.5 + 0.5 * Math.sin(norm * Math.PI * 4 - tSec * 4.2),
                  2
                );
          const barH = Math.max(4, wave * (height * 0.62));
          const x = i * step + (step - barW) * 0.5;
          ctx.fillStyle = 'rgba(34, 211, 238, 0.45)';
          ctx.beginPath();
          ctx.roundRect(x, centerY - barH * 0.5, barW, barH, 2);
          ctx.fill();
        }
        return;
      }

      // State 2: Browser offline / SpeechSynthesis fallback (no PCM stream available)
      if (isFallback) {
        const barCount = 72;
        const step = width / barCount;
        const barW = Math.max(2, step - 2.5);
        for (let i = 0; i < barCount; i++) {
          const norm = i / barCount;
          const envelope = Math.sin(norm * Math.PI);
          const motion =
            isPlaying && !reduced
              ? 0.12 +
                0.55 *
                  envelope *
                  Math.abs(
                    Math.sin(norm * 14 + tSec * 5.2) *
                      Math.cos(norm * 7 - tSec * 3.1)
                  )
              : 0.1 + 0.16 * envelope;
          const barH = Math.max(4, motion * (height * 0.68));
          const x = i * step + (step - barW) * 0.5;
          ctx.fillStyle = isPlaying
            ? 'rgba(96, 165, 250, 0.72)'
            : 'rgba(71, 85, 105, 0.55)';
          ctx.beginPath();
          ctx.roundRect(x, centerY - barH * 0.5, barW, barH, 2);
          ctx.fill();
        }
        return;
      }

      // State 3: Real-time FFT Spectrum Mode
      if (mode === 'spectrum') {
        const usableHeight = height - 22;
        const step = width / SPECTRUM_BARS;
        const barW = Math.max(2.5, step - 2.5);
        const peakHolds = peakHoldRef.current;

        // Voice fundamentals & harmonics concentrate in lower ~65% of 24kHz FFT bins
        const maxBin = freqData ? Math.max(16, Math.floor(freqData.length * 0.65)) : 64;

        for (let i = 0; i < SPECTRUM_BARS; i++) {
          let magnitude = 0;
          if (freqData && isPlaying) {
            const binStart = Math.floor((i / SPECTRUM_BARS) * maxBin);
            const binEnd = Math.max(
              binStart + 1,
              Math.floor(((i + 1) / SPECTRUM_BARS) * maxBin)
            );
            let sum = 0;
            for (let b = binStart; b < binEnd; b++) {
              sum += freqData[b];
            }
            magnitude = sum / ((binEnd - binStart) * 255);
          } else if (peaks && peaks.length > 0) {
            // When paused in spectrum mode, show a subtle resting imprint of segment peaks
            const pIdx = Math.min(
              peaks.length - 1,
              Math.floor((i / SPECTRUM_BARS) * peaks.length)
            );
            magnitude = peaks[pIdx] * 0.24;
          }

          // Smooth peak hold decay
          if (magnitude > peakHolds[i]) {
            peakHolds[i] = magnitude;
          } else {
            peakHolds[i] = Math.max(magnitude, peakHolds[i] - 0.015);
          }

          const barH = Math.max(3, magnitude * usableHeight);
          const x = i * step + (step - barW) * 0.5;
          const y = centerY - barH;

          const grad = ctx.createLinearGradient(0, centerY, 0, y);
          grad.addColorStop(0, '#b45309');
          grad.addColorStop(0.55, '#f59e0b');
          grad.addColorStop(1, '#fde68a');

          ctx.fillStyle = isPlaying ? grad : 'rgba(100, 116, 139, 0.45)';
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, [2, 2, 0, 0]);
          ctx.fill();

          // Peak hold cap
          if (isPlaying && peakHolds[i] > 0.05 && !reduced) {
            const capY = centerY - peakHolds[i] * usableHeight - 3;
            ctx.fillStyle = 'rgba(254, 243, 199, 0.85)';
            ctx.fillRect(x, Math.max(2, capY), barW, 2);
          }
        }

        // Bottom interactive scrub rail in Spectrum mode
        const railY = height - 7;
        ctx.fillStyle = 'rgba(30, 41, 59, 0.95)';
        ctx.beginPath();
        ctx.roundRect(0, railY - 2, width, 4, 2);
        ctx.fill();

        const playX = progress * width;
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.roundRect(0, railY - 2, playX, 4, 2);
        ctx.fill();

        if (hoverRatio !== null) {
          const hx = hoverRatio * width;
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(hx, 2);
          ctx.lineTo(hx, height - 2);
          ctx.stroke();
        }
        return;
      }

      // State 4: Primary Mode — Real-Time Reactive Audio Waveform Scrubber
      const barCount = peaks ? peaks.length : BAR_COUNT;
      const step = width / barCount;
      const barW = Math.max(2, Math.min(5, step - 2));
      const maxUpper = height * 0.46;
      const maxLower = height * 0.28;
      const playX = progress * width;

      for (let i = 0; i < barCount; i++) {
        const baseAmp = peaks ? Math.max(0.08, peaks[i]) : 0.14;
        const barCenterX = i * step + step * 0.5;
        const barRatio = (i + 0.5) / barCount;
        const isPlayed = barRatio <= progress;
        const isHovered =
          hoverRatio !== null &&
          ((hoverRatio > progress && barRatio > progress && barRatio <= hoverRatio) ||
            (hoverRatio < progress && barRatio >= hoverRatio && barRatio <= progress));

        // Real-time audio modulation concentrated smoothly around the playhead & frequency bins
        let reactiveBoost = 1;
        let isNearPlayhead = false;
        if (isPlaying && !reduced && freqData) {
          const distFromPlayhead = Math.abs(barRatio - progress);
          if (distFromPlayhead < 0.085) {
            isNearPlayhead = true;
            const proximity = 1 - distFromPlayhead / 0.085;
            const binIdx = Math.min(
              freqData.length - 1,
              Math.floor(((i * 7) % 48) + 2)
            );
            const binEnergy = freqData[binIdx] / 255;
            reactiveBoost = 1 + proximity * (0.28 * liveEnergy + 0.34 * binEnergy);
          } else if (isPlayed) {
            reactiveBoost = 1 + liveEnergy * 0.12;
          }
        }

        const upperH = Math.min(maxUpper, Math.max(3, baseAmp * maxUpper * reactiveBoost));
        const lowerH = Math.min(maxLower, Math.max(2, baseAmp * maxLower * reactiveBoost));
        const x = barCenterX - barW * 0.5;

        // Upper primary bar
        if (isNearPlayhead && isPlaying) {
          ctx.fillStyle = liveEnergy > 0.22 ? '#fde68a' : '#fbbf24';
        } else if (isPlayed) {
          ctx.fillStyle = '#f59e0b';
        } else if (isHovered) {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.45)';
        } else {
          ctx.fillStyle = '#334155';
        }

        ctx.beginPath();
        ctx.roundRect(x, centerY - upperH, barW, upperH, [2, 2, 0, 0]);
        ctx.fill();

        // Lower mirror reflection bar (subtle studio console depth)
        if (isNearPlayhead && isPlaying) {
          ctx.fillStyle = 'rgba(251, 191, 36, 0.5)';
        } else if (isPlayed) {
          ctx.fillStyle = 'rgba(217, 119, 6, 0.38)';
        } else if (isHovered) {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
        } else {
          ctx.fillStyle = 'rgba(51, 65, 85, 0.42)';
        }

        ctx.beginPath();
        ctx.roundRect(x, centerY + 1, barW, lowerH, [0, 0, 2, 2]);
        ctx.fill();
      }

      // Live real-time time-domain oscilloscope ribbon across the active played zone
      if (isPlaying && !reduced && timeData && liveEnergy > 0.025 && playX > 6) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, playX, height);
        ctx.clip();

        ctx.strokeStyle = 'rgba(254, 243, 199, 0.72)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();

        const samples = timeData.length;
        const sliceW = width / samples;
        for (let s = 0; s < samples; s++) {
          const v = (timeData[s] - 128) / 128;
          const x = s * sliceW;
          const y = centerY + v * (height * 0.34);
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Hover hairline indicator
      if (hoverRatio !== null) {
        const hx = Math.round(hoverRatio * width) + 0.5;
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, 4);
        ctx.lineTo(hx, height - 4);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Active playhead needle
      if (liveDuration > 0) {
        const px = Math.max(1, Math.min(width - 1, playX));
        ctx.save();
        if (isPlaying && !reduced) {
          ctx.shadowColor = 'rgba(251, 191, 36, 0.85)';
          ctx.shadowBlur = 8;
        }
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 4);
        ctx.lineTo(px, height - 4);
        ctx.stroke();

        // Top needle cap diamond/dot
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(px, 5, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };

    const shouldAnimate = isPlaying || isBuffering || isDragging;

    if (shouldAnimate) {
      const tick = (ts: number) => {
        drawFrame(ts);
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } else {
      drawFrame(performance.now());
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    analyser,
    audioRef,
    canvasSize,
    currentTime,
    duration,
    hoverRatio,
    isBuffering,
    isDragging,
    isFallback,
    isPlaying,
    mode,
    peaks,
  ]);

  const hoverTimeSeconds =
    hoverRatio !== null && duration > 0 ? hoverRatio * duration : null;
  const clampedTooltipPercent =
    hoverRatio !== null ? Math.max(6, Math.min(94, hoverRatio * 100)) : 0;

  return (
    <div className="space-y-2 select-none">
      {/* Studio Telemetry & Mode Strip */}
      <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400">
        <div className="flex items-center gap-2.5">
          <span className="text-amber-400 font-semibold min-w-[34px]">
            {formatTime(currentTime)}
          </span>

          {/* Micro 5-segment real-time signal level meter */}
          <div
            className="flex items-end gap-0.5 h-3"
            aria-hidden="true"
            title="Live audio level"
          >
            {[0, 1, 2, 3, 4].map((idx) => (
              <span
                key={idx}
                ref={(el) => {
                  vuBarsRef.current[idx] = el;
                }}
                className="w-1 rounded-xs transition-opacity duration-75"
                style={{
                  height: `${45 + idx * 13}%`,
                  opacity: 0.22,
                  backgroundColor: '#475569',
                }}
              />
            ))}
          </div>

          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-300">
            Segment {segmentIndex + 1} / {totalSegments}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {!isFallback && !isBuffering && (
            <div
              className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 p-0.5 rounded-md"
              role="group"
              aria-label="Visualizer mode"
            >
              <button
                type="button"
                onClick={() => setMode('waveform')}
                className={`px-2 py-0.5 rounded text-[10px] font-sans font-medium flex items-center gap-1 transition-colors ${
                  mode === 'waveform'
                    ? 'bg-slate-800 text-amber-400'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Interactive Waveform View"
              >
                <AudioWaveform className="w-3 h-3" />
                <span>Wave</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('spectrum')}
                className={`px-2 py-0.5 rounded text-[10px] font-sans font-medium flex items-center gap-1 transition-colors ${
                  mode === 'spectrum'
                    ? 'bg-slate-800 text-amber-400'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Live Frequency Spectrum View"
              >
                <Activity className="w-3 h-3" />
                <span>Spectrum</span>
              </button>
            </div>
          )}

          {isBuffering && (
            <span className="text-[10px] text-cyan-400">Synthesizing...</span>
          )}
          {isFallback && !isBuffering && (
            <span className="text-[10px] text-blue-400">Device voice</span>
          )}

          <span className="text-slate-400 min-w-[34px] text-right">
            {formatTime(duration)}
          </span>
        </div>
      </div>

      {/* Interactive High-DPI Waveform Canvas */}
      <div
        ref={containerRef}
        role="slider"
        tabIndex={canScrub ? 0 : -1}
        aria-label="Audio segment waveform scrubber"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onKeyDown={handleKeyDown}
        className={`relative w-full h-[84px] rounded-lg bg-[#070b13] border border-slate-800/90 overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/70 transition-colors ${
          canScrub ? 'cursor-pointer hover:border-slate-700' : 'cursor-default'
        }`}
      >
        <canvas
          ref={canvasRef}
          className="block w-full h-full"
        />

        {/* Hover scrub timestamp readout */}
        {canScrub && hoverTimeSeconds !== null && (
          <div
            className="pointer-events-none absolute top-1.5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-slate-900/95 border border-slate-700 text-[10px] font-mono tabular-nums text-amber-300 shadow-sm"
            style={{ left: `${clampedTooltipPercent}%` }}
          >
            {formatTime(hoverTimeSeconds)}
          </div>
        )}
      </div>
    </div>
  );
};
