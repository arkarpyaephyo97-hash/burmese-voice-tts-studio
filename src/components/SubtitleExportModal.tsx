/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Captions,
  X,
  Download,
  Copy,
  Check,
  FileCode2,
  ListOrdered,
  Clock,
} from 'lucide-react';
import {
  SubtitleFormat,
  SubtitleGranularity,
  SubtitleSegmentInput,
  buildSubtitleCues,
  serializeSubtitles,
  formatSrtTimestamp,
  formatVttTimestamp,
  formatCompactDuration,
  downloadSubtitleFile,
} from '../utils/subtitles';

interface SubtitleExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  segments: SubtitleSegmentInput[];
  voiceName: string;
  playbackSpeed: number;
  isPrefetching?: boolean;
  sessionTitle?: string;
}

export const SubtitleExportModal: React.FC<SubtitleExportModalProps> = ({
  isOpen,
  onClose,
  segments,
  voiceName,
  playbackSpeed,
  isPrefetching = false,
  sessionTitle,
}) => {
  const [format, setFormat] = useState<SubtitleFormat>('srt');
  const [granularity, setGranularity] = useState<SubtitleGranularity>('segment');
  const [matchPlaybackSpeed, setMatchPlaybackSpeed] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'timeline' | 'raw'>('timeline');
  const [copied, setCopied] = useState<boolean>(false);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const effectiveSpeedScale = matchPlaybackSpeed && playbackSpeed > 0 ? playbackSpeed : 1.0;

  const buildResult = useMemo(
    () =>
      buildSubtitleCues(segments, {
        granularity,
        speedScale: effectiveSpeedScale,
      }),
    [segments, granularity, effectiveSpeedScale]
  );

  const serializedOutput = useMemo(
    () => serializeSubtitles(buildResult.cues, format),
    [buildResult.cues, format]
  );

  const handleCopy = async () => {
    if (!serializedOutput) return;
    try {
      await navigator.clipboard.writeText(serializedOutput);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback copy via temporary textarea for restricted clipboard contexts
      const textarea = document.createElement('textarea');
      textarea.value = serializedOutput;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownload = () => {
    if (buildResult.cues.length === 0) return;
    const safeVoice = voiceName.replace(/[^a-zA-Z0-9_-]/g, '');
    const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadSubtitleFile(
      serializedOutput,
      format,
      `Burmese_Voice_${safeVoice || 'Subtitles'}_${timestamp}`
    );
  };

  const formatCueStamp = format === 'srt' ? formatSrtTimestamp : formatVttTimestamp;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-labelledby="subtitle-export-title"
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl max-h-[88vh] flex flex-col bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-800">
              <div className="flex items-start gap-3">
                <div className="bg-amber-500/15 border border-amber-500/30 p-2 rounded-xl text-amber-400 shrink-0 mt-0.5">
                  <Captions className="w-4 h-4" />
                </div>
                <div>
                  <h2
                    id="subtitle-export-title"
                    className="text-sm font-bold text-white tracking-tight"
                  >
                    Export Subtitles
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {sessionTitle
                      ? `Timed captions for "${sessionTitle}"`
                      : 'Time-synced SRT & WebVTT captions for Premiere Pro, DaVinci Resolve, CapCut, and web players.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                aria-label="Close subtitle export modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Configuration Toolbar */}
            <div className="px-5 py-3.5 bg-slate-950/60 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                {/* Format Toggle */}
                <div
                  className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 p-0.5 rounded-lg"
                  role="group"
                  aria-label="Subtitle file format"
                >
                  <button
                    type="button"
                    onClick={() => setFormat('srt')}
                    className={`px-3 py-1.5 rounded-md text-xs font-mono font-semibold transition-colors ${
                      format === 'srt'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    SRT (.srt)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormat('vtt')}
                    className={`px-3 py-1.5 rounded-md text-xs font-mono font-semibold transition-colors ${
                      format === 'vtt'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    WebVTT (.vtt)
                  </button>
                </div>

                {/* Cue Granularity Toggle */}
                <div
                  className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 p-0.5 rounded-lg"
                  role="group"
                  aria-label="Subtitle cue granularity"
                >
                  <button
                    type="button"
                    onClick={() => setGranularity('segment')}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      granularity === 'segment'
                        ? 'bg-slate-800 text-amber-400 font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title="One subtitle cue per reading segment matching exact WAV segment boundaries"
                  >
                    By Segment
                  </button>
                  <button
                    type="button"
                    onClick={() => setGranularity('sentence')}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      granularity === 'sentence'
                        ? 'bg-slate-800 text-amber-400 font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title="Subdivide long Burmese segments by sentence breaks (။) for cleaner video captions"
                  >
                    Sentence Split
                  </button>
                </div>

                {/* Speed Sync option (shown when playback speed != 1.0x) */}
                {playbackSpeed !== 1.0 && (
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none pl-1">
                    <input
                      type="checkbox"
                      checked={matchPlaybackSpeed}
                      onChange={(e) => setMatchPlaybackSpeed(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 text-amber-500 focus:ring-amber-500/40 accent-amber-500"
                    />
                    <span>
                      Scale to <span className="font-mono text-amber-400">{playbackSpeed}x</span>
                    </span>
                  </label>
                )}
              </div>

              {/* View Mode Switcher */}
              <div
                className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 p-0.5 rounded-lg"
                role="group"
                aria-label="Preview view mode"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('timeline')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                    viewMode === 'timeline'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                  <span>Cues</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('raw')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors ${
                    viewMode === 'raw'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>Raw {format.toUpperCase()}</span>
                </button>
              </div>
            </div>

            {/* Metadata Readout */}
            <div className="px-5 py-2.5 border-b border-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-400 bg-slate-900">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-200 font-semibold">
                  {buildResult.cues.length} {buildResult.cues.length === 1 ? 'cue' : 'cues'}
                </span>
                <span className="text-slate-700" aria-hidden="true">·</span>
                <span className="flex items-center gap-1 text-slate-300">
                  <Clock className="w-3 h-3 text-slate-500" />
                  {formatCompactDuration(buildResult.totalDurationSec)} total
                </span>
                <span className="text-slate-700" aria-hidden="true">·</span>
                <span>
                  {effectiveSpeedScale === 1.0
                    ? '1.0x WAV timeline'
                    : `${effectiveSpeedScale}x scaled`}
                </span>
              </div>

              <div className="font-sans text-[11px]">
                {buildResult.estimatedSegmentCount === 0 ? (
                  <span className="text-emerald-400">
                    Exact audio durations ({buildResult.exactSegmentCount}/{segments.length} segments)
                  </span>
                ) : (
                  <span className="text-amber-400">
                    {buildResult.estimatedSegmentCount} segment
                    {buildResult.estimatedSegmentCount === 1 ? '' : 's'} estimated
                    {isPrefetching ? ' (updating as audio finishes)' : ' (device voice)'}
                  </span>
                )}
              </div>
            </div>

            {/* Preview Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-[#090d16]">
              {buildResult.cues.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No reading segments available to export.
                </div>
              ) : viewMode === 'timeline' ? (
                <div className="space-y-2">
                  {buildResult.cues.map((cue) => {
                    const cueDur = Math.max(0, cue.endSec - cue.startSec);
                    return (
                      <div
                        key={cue.index}
                        className="p-3 rounded-xl bg-slate-900/90 border border-slate-800/90 flex flex-col sm:flex-row sm:items-start gap-2.5 sm:gap-4"
                      >
                        <div className="shrink-0 sm:w-52 space-y-1">
                          <div className="flex items-center gap-2 font-mono tabular-nums text-[11px]">
                            <span className="text-amber-400 font-bold">
                              #{String(cue.index).padStart(2, '0')}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">·</span>
                            <span className="text-slate-400">
                              SEG {cue.segmentIndex + 1}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">·</span>
                            <span className="text-slate-400">
                              {cueDur.toFixed(1)}s{cue.isEstimated ? ' ~' : ''}
                            </span>
                          </div>
                          <div className="font-mono tabular-nums text-[11px] text-slate-300 tracking-tight">
                            {formatCueStamp(cue.startSec)}{' '}
                            <span className="text-slate-600">-&gt;</span>{' '}
                            {formatCueStamp(cue.endSec)}
                          </div>
                        </div>
                        <p className="text-sm text-slate-100 leading-relaxed flex-1 break-words">
                          {cue.text}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <pre className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 leading-relaxed whitespace-pre-wrap break-words select-all">
                  {serializedOutput}
                </pre>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                {format === 'srt'
                  ? 'UTF-8 with BOM · Best for Premiere Pro, DaVinci Resolve, CapCut & VLC'
                  : 'Standard WebVTT · Best for HTML5 video, YouTube & web courses'}
              </span>

              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={buildResult.cues.length === 0}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 transition-colors flex items-center gap-1.5"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-300">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy {format.toUpperCase()}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={buildResult.cues.length === 0}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 transition-all shadow-md shadow-amber-500/20 flex items-center gap-1.5 active:scale-95"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download .{format}</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
