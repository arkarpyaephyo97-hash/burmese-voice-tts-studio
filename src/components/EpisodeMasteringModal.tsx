/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  SlidersHorizontal,
  X,
  Upload,
  Music,
  Play,
  Pause,
  RotateCcw,
  Download,
  ArrowUp,
  ArrowDown,
  Trash2,
  Loader2,
  Plus,
  Layers,
  Sparkles,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  MasterStemInput,
  InstrumentalTrackInput,
  EpisodeMasterSettings,
  EpisodeMasterResult,
  DEFAULT_MASTER_SETTINGS,
  MAX_MASTER_STEMS,
  decodeAudioBlob,
  computeEpisodeTimeline,
  renderEpisodeMaster,
} from '../utils/episodeMaster';

export interface StudioStemCandidate {
  id: string;
  label: string;
  meta: string;
  source: 'session' | 'history';
  loadBlob: () => Promise<Blob | null>;
}

interface EpisodeMasteringModalProps {
  isOpen: boolean;
  onClose: () => void;
  studioCandidates: StudioStemCandidate[];
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatPreciseDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
  const m = Math.floor(seconds / 60);
  const rem = seconds - m * 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const EpisodeMasteringModal: React.FC<EpisodeMasteringModalProps> = ({
  isOpen,
  onClose,
  studioCandidates,
}) => {
  const [stems, setStems] = useState<MasterStemInput[]>([]);
  const [instrumental, setInstrumental] = useState<InstrumentalTrackInput | null>(null);
  const [settings, setSettings] = useState<EpisodeMasterSettings>(DEFAULT_MASTER_SETTINGS);
  const [episodeName, setEpisodeName] = useState<string>('Burmese_Voice_Episode_Master');

  const [isDecoding, setIsDecoding] = useState<boolean>(false);
  const [decodingLabel, setDecodingLabel] = useState<string>('');
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [masterResult, setMasterResult] = useState<EpisodeMasterResult | null>(null);
  const [isMixDirty, setIsMixDirty] = useState<boolean>(false);

  // Preview playback state
  const [isPreviewPlaying, setIsPreviewPlaying] = useState<boolean>(false);
  const [previewTime, setPreviewTime] = useState<number>(0);

  const [showStudioPicker, setShowStudioPicker] = useState<boolean>(false);
  const [isDraggingStems, setIsDraggingStems] = useState<boolean>(false);

  const stemFileInputRef = useRef<HTMLInputElement | null>(null);
  const bedFileInputRef = useRef<HTMLInputElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevMasterUrlRef = useRef<string | null>(null);

  // Clean up object URL on unmount or replacement
  useEffect(() => {
    return () => {
      if (prevMasterUrlRef.current) {
        URL.revokeObjectURL(prevMasterUrlRef.current);
      }
    };
  }, []);

  // Pause preview & close on Escape
  useEffect(() => {
    if (!isOpen) {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      setIsPreviewPlaying(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const markDirty = () => {
    setIsMixDirty(true);
    setErrorMsg(null);
  };

  const estimatedTimeline = useMemo(
    () => computeEpisodeTimeline(stems, Boolean(instrumental), settings),
    [stems, instrumental, settings]
  );

  // Draw mastered stereo waveform + stem boundaries + sidechain ducking automation curve
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(200, Math.floor(rect.width));
    const height = Math.max(76, Math.floor(rect.height));

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Subtle studio grid centerline
    const midY = height / 2;
    ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    if (!masterResult) {
      ctx.restore();
      return;
    }

    const { waveformPeaks, duckingEnvelope, durationSec, stemRanges } = masterResult;
    const progressRatio = durationSec > 0 ? Math.max(0, Math.min(1, previewTime / durationSec)) : 0;

    // Draw subtle stem chapter regions & dividers
    stemRanges.forEach((range, i) => {
      const xStart = (range.startSec / durationSec) * width;
      const xEnd = (range.endSec / durationSec) * width;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(245, 158, 11, 0.045)' : 'rgba(148, 163, 184, 0.035)';
      ctx.fillRect(xStart, 0, Math.max(1, xEnd - xStart), height);

      if (i > 0) {
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.55)';
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(xStart, 0);
        ctx.lineTo(xStart, height);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`S${i + 1}`, xStart + 4, 11);
    });

    // Draw mirrored stereo waveform bars
    const barCount = waveformPeaks.length;
    const barStep = width / barCount;
    const barWidth = Math.max(1.2, barStep * 0.65);

    for (let i = 0; i < barCount; i++) {
      const ratio = i / barCount;
      const x = i * barStep;
      const amp = Math.max(0.04, waveformPeaks[i]);
      const barH = amp * (height * 0.72);
      ctx.fillStyle =
        ratio <= progressRatio ? 'rgba(245, 158, 11, 0.92)' : 'rgba(100, 116, 139, 0.65)';
      ctx.fillRect(x, midY - barH / 2, barWidth, barH);
    }

    // Draw sidechain ducking automation curve overlay when instrumental bed is present
    if (instrumental && settings.sidechainEnabled && duckingEnvelope.length > 1) {
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < duckingEnvelope.length; i++) {
        const x = (i / (duckingEnvelope.length - 1)) * width;
        // Map gain 1.0 -> top band (18px), ducked -> lower band (height - 14px)
        const g = Math.max(0.1, Math.min(1, duckingEnvelope[i]));
        const y = 16 + (1 - g) * (height - 32);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Playhead indicator
    const playX = progressRatio * width;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, height);
    ctx.stroke();

    ctx.restore();
  }, [masterResult, previewTime, instrumental, settings.sidechainEnabled]);

  const addStemFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const remainingSlots = MAX_MASTER_STEMS - stems.length;
    if (remainingSlots <= 0) {
      setErrorMsg(`Maximum of ${MAX_MASTER_STEMS} narration stems reached.`);
      return;
    }

    const accepted = files.slice(0, remainingSlots);
    setIsDecoding(true);
    setErrorMsg(null);

    try {
      const decodedStems: MasterStemInput[] = [];
      for (const file of accepted) {
        setDecodingLabel(`Decoding ${file.name}...`);
        const buffer = await decodeAudioBlob(file);
        decodedStems.push({
          id: crypto.randomUUID(),
          name: file.name.replace(/\.[^.]+$/, ''),
          source: 'upload',
          buffer,
          durationSec: buffer.duration,
          gainDb: 0,
        });
      }
      setStems((prev) => [...prev, ...decodedStems]);
      markDirty();
    } catch (err) {
      console.warn('Stem decode error:', err);
      setErrorMsg('Could not decode one of the selected audio files. Please upload valid WAV or audio files.');
    } finally {
      setIsDecoding(false);
      setDecodingLabel('');
      if (stemFileInputRef.current) stemFileInputRef.current.value = '';
    }
  };

  const addStudioCandidate = async (candidate: StudioStemCandidate) => {
    if (stems.length >= MAX_MASTER_STEMS) {
      setErrorMsg(`Maximum of ${MAX_MASTER_STEMS} narration stems reached.`);
      return;
    }
    setIsDecoding(true);
    setDecodingLabel(`Loading ${candidate.label}...`);
    setErrorMsg(null);

    try {
      const blob = await candidate.loadBlob();
      if (!blob) {
        setErrorMsg('Audio is not ready yet for this studio clip.');
        return;
      }
      const buffer = await decodeAudioBlob(blob);
      setStems((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          name: candidate.label,
          source: candidate.source,
          buffer,
          durationSec: buffer.duration,
          gainDb: 0,
        },
      ]);
      markDirty();
    } catch (err) {
      console.warn('Studio stem load error:', err);
      setErrorMsg('Failed to load studio WAV stem.');
    } finally {
      setIsDecoding(false);
      setDecodingLabel('');
    }
  };

  const handleInstrumentalUpload = async (file: File | undefined) => {
    if (!file) return;
    setIsDecoding(true);
    setDecodingLabel(`Decoding instrumental ${file.name}...`);
    setErrorMsg(null);
    try {
      const buffer = await decodeAudioBlob(file);
      setInstrumental({
        name: file.name,
        buffer,
        durationSec: buffer.duration,
      });
      markDirty();
    } catch (err) {
      console.warn('Instrumental decode error:', err);
      setErrorMsg('Could not decode the instrumental track. Try a standard WAV, MP3, or M4A file.');
    } finally {
      setIsDecoding(false);
      setDecodingLabel('');
      if (bedFileInputRef.current) bedFileInputRef.current.value = '';
    }
  };

  const moveStem = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= stems.length) return;
    setStems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
    markDirty();
  };

  const removeStem = (id: string) => {
    setStems((prev) => prev.filter((s) => s.id !== id));
    markDirty();
  };

  const updateStemGain = (id: string, gainDb: number) => {
    setStems((prev) => prev.map((s) => (s.id === id ? { ...s, gainDb } : s)));
    markDirty();
  };

  const updateSettings = (patch: Partial<EpisodeMasterSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    markDirty();
  };

  const runMasterRender = async (): Promise<EpisodeMasterResult | null> => {
    if (stems.length === 0) {
      setErrorMsg('Add at least one narration WAV stem first.');
      return null;
    }

    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }
    setIsPreviewPlaying(false);
    setIsRendering(true);
    setErrorMsg(null);

    try {
      const result = await renderEpisodeMaster(stems, instrumental, settings);
      if (prevMasterUrlRef.current) {
        URL.revokeObjectURL(prevMasterUrlRef.current);
      }
      prevMasterUrlRef.current = result.wavUrl;
      setMasterResult(result);
      setIsMixDirty(false);
      setPreviewTime(0);

      if (previewAudioRef.current) {
        previewAudioRef.current.src = result.wavUrl;
        previewAudioRef.current.currentTime = 0;
      }
      return result;
    } catch (err) {
      console.error('Episode mastering render failed:', err);
      setErrorMsg(
        err instanceof Error ? err.message : 'OfflineAudioContext mastering failed.'
      );
      return null;
    } finally {
      setIsRendering(false);
    }
  };

  const handleTogglePreviewPlay = async () => {
    if (stems.length === 0) return;

    if (isPreviewPlaying && previewAudioRef.current) {
      previewAudioRef.current.pause();
      setIsPreviewPlaying(false);
      return;
    }

    let activeMaster = masterResult;
    if (!activeMaster || isMixDirty) {
      activeMaster = await runMasterRender();
      if (!activeMaster) return;
    }

    if (previewAudioRef.current) {
      if (previewAudioRef.current.src !== activeMaster.wavUrl) {
        previewAudioRef.current.src = activeMaster.wavUrl;
      }
      try {
        await previewAudioRef.current.play();
        setIsPreviewPlaying(true);
      } catch (err) {
        console.warn('Preview play failed:', err);
      }
    }
  };

  const handleRestartPreview = () => {
    if (!previewAudioRef.current) return;
    previewAudioRef.current.currentTime = 0;
    setPreviewTime(0);
  };

  const handleCanvasSeek = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!masterResult || !previewAudioRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSec = ratio * masterResult.durationSec;
    previewAudioRef.current.currentTime = targetSec;
    setPreviewTime(targetSec);
  };

  const handleExportMasterWav = async () => {
    let activeMaster = masterResult;
    if (!activeMaster || isMixDirty) {
      activeMaster = await runMasterRender();
      if (!activeMaster) return;
    }

    const safeName = (episodeName.trim() || 'Burmese_Voice_Episode_Master').replace(
      /[^a-zA-Z0-9_\-\u1000-\u109F ]/g,
      '_'
    );
    const a = document.createElement('a');
    a.href = activeMaster.wavUrl;
    a.download = `${safeName}_-14dBFS_Stereo.wav`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-3 sm:p-5"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-labelledby="episode-mastering-title"
        >
          <motion.div
            initial={{ opacity: 0, y: 14, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.985 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl max-h-[92vh] flex flex-col bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-800 bg-slate-900">
              <div className="flex items-start gap-3">
                <div className="bg-amber-500/15 border border-amber-500/30 p-2 rounded-xl text-amber-400 shrink-0 mt-0.5">
                  <SlidersHorizontal className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      id="episode-mastering-title"
                      className="text-sm font-bold text-white tracking-tight"
                    >
                      Multi-Track Episode Mastering
                    </h2>
                    <span className="text-[11px] font-mono tabular-nums text-amber-400">
                      -14 dBFS · 48 kHz Stereo
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Sequence up to {MAX_MASTER_STEMS} WAV narration stems with an optional auto-ducked background instrumental bed via OfflineAudioContext.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                aria-label="Close Multi-Track Episode Mastering"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-[#090d16]">
              {errorMsg && (
                <div className="mb-4 p-3 rounded-xl bg-rose-950/50 border border-rose-800/70 text-xs text-rose-200 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* LEFT COLUMN: Ordered Narration Stems (1-6) */}
                <div className="lg:col-span-7 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-amber-400" />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Narration Stems
                      </h3>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-xs font-mono tabular-nums text-slate-400">
                        {stems.length} / {MAX_MASTER_STEMS}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {studioCandidates.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowStudioPicker((prev) => !prev)}
                          disabled={stems.length >= MAX_MASTER_STEMS || isDecoding}
                          className={`text-xs px-2.5 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 disabled:opacity-35 ${
                            showStudioPicker
                              ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                          }`}
                        >
                          <Plus className="w-3.5 h-3.5 text-amber-400" />
                          <span>Pick from Studio ({studioCandidates.length})</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => stemFileInputRef.current?.click()}
                        disabled={stems.length >= MAX_MASTER_STEMS || isDecoding}
                        className="text-xs px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white font-medium disabled:opacity-35 transition-colors flex items-center gap-1.5"
                      >
                        <Upload className="w-3.5 h-3.5 text-amber-400" />
                        <span>Upload WAVs</span>
                      </button>
                      <input
                        ref={stemFileInputRef}
                        type="file"
                        accept=".wav,audio/wav,audio/*"
                        multiple
                        onChange={(e) => e.target.files && addStemFiles(e.target.files)}
                        className="hidden"
                      />
                    </div>
                  </div>

                  {/* Studio Clip Picker Drawer */}
                  {showStudioPicker && studioCandidates.length > 0 && (
                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-slate-400">
                          Click a studio session or history WAV to append it to your sequence:
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowStudioPicker(false)}
                          className="text-slate-500 hover:text-white"
                          aria-label="Close studio stem picker"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {studioCandidates.map((cand) => (
                          <button
                            key={cand.id}
                            type="button"
                            disabled={stems.length >= MAX_MASTER_STEMS || isDecoding}
                            onClick={() => addStudioCandidate(cand)}
                            className="w-full text-left px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-amber-500/40 transition-colors flex items-center justify-between gap-2 disabled:opacity-40"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-200 truncate">
                                {cand.label}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500">
                                {cand.meta}
                              </div>
                            </div>
                            <Plus className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Dropzone + Ordered Stem List */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingStems(true);
                    }}
                    onDragLeave={() => setIsDraggingStems(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingStems(false);
                      if (e.dataTransfer.files?.length) {
                        addStemFiles(e.dataTransfer.files);
                      }
                    }}
                    className={`rounded-xl border transition-colors ${
                      isDraggingStems
                        ? 'border-amber-500 bg-amber-500/10'
                        : 'border-slate-800 bg-slate-900/70'
                    }`}
                  >
                    {isDecoding && (
                      <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/70 flex items-center gap-2 text-xs text-amber-300">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{decodingLabel || 'Decoding audio...'}</span>
                      </div>
                    )}

                    {stems.length === 0 ? (
                      <div className="p-8 text-center space-y-3">
                        <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                          Drop up to {MAX_MASTER_STEMS} exported WAV chapter stems here in order, upload from disk, or pick ready clips from your Studio sessions.
                        </p>
                        <button
                          type="button"
                          onClick={() => stemFileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 text-xs font-semibold transition-colors"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Select WAV Stems</span>
                        </button>
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-800/80">
                        {stems.map((stem, idx) => {
                          const scheduled = estimatedTimeline.stemRanges[idx];
                          return (
                            <div
                              key={stem.id}
                              className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/90 transition-colors"
                            >
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                <span className="mt-0.5 text-[11px] font-mono tabular-nums font-bold text-amber-400 w-6 shrink-0">
                                  #{idx + 1}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-medium text-white truncate">
                                    {stem.name}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono tabular-nums text-slate-400 mt-0.5">
                                    <span>{formatPreciseDuration(stem.durationSec)}</span>
                                    <span className="text-slate-700" aria-hidden="true">·</span>
                                    <span>
                                      {scheduled
                                        ? `${formatDuration(scheduled.startSec)} -> ${formatDuration(scheduled.endSec)}`
                                        : ''}
                                    </span>
                                    <span className="text-slate-700" aria-hidden="true">·</span>
                                    <span className="text-slate-500">
                                      {stem.buffer.numberOfChannels === 1 ? 'Mono' : 'Stereo'}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Per-Stem Gain Trim + Order Controls */}
                              <div className="flex items-center gap-2.5 shrink-0 pl-8 sm:pl-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[10px] font-mono tabular-nums text-slate-400 w-11 text-right">
                                    {stem.gainDb > 0 ? `+${stem.gainDb}` : stem.gainDb} dB
                                  </span>
                                  <input
                                    type="range"
                                    min={-6}
                                    max={6}
                                    step={0.5}
                                    value={stem.gainDb}
                                    onChange={(e) =>
                                      updateStemGain(stem.id, parseFloat(e.target.value))
                                    }
                                    aria-label={`Gain trim for stem ${idx + 1}`}
                                    className="w-16 h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-500"
                                  />
                                </div>

                                <div className="flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => moveStem(idx, -1)}
                                    className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-25 transition-colors"
                                    title="Move stem earlier"
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === stems.length - 1}
                                    onClick={() => moveStem(idx, 1)}
                                    className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-25 transition-colors"
                                    title="Move stem later"
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeStem(stem.id)}
                                    className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800 transition-colors"
                                    title="Remove stem"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Sequence Spacing Control */}
                  <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <label
                        htmlFor="stem-gap-slider"
                        className="text-xs font-medium text-slate-200 block"
                      >
                        Inter-Stem Breath Gap
                      </label>
                      <p className="text-[11px] text-slate-500">
                        Pause between consecutive narration stems (lets sidechain bed breathe cleanly)
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <input
                        id="stem-gap-slider"
                        type="range"
                        min={0}
                        max={2.5}
                        step={0.1}
                        value={settings.stemGapSec}
                        onChange={(e) =>
                          updateSettings({ stemGapSec: parseFloat(e.target.value) })
                        }
                        className="w-28 h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-500"
                      />
                      <span className="text-xs font-mono tabular-nums text-amber-400 w-10 text-right">
                        {settings.stemGapSec.toFixed(1)}s
                      </span>
                    </div>
                  </div>
                </div>

                {/* RIGHT COLUMN: Background Instrumental + Sidechain + Master Preview */}
                <div className="lg:col-span-5 space-y-4">
                  {/* Instrumental Track Card */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Music className="w-4 h-4 text-cyan-400" />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                          Instrumental Bed
                        </h3>
                        <span className="text-[10px] text-slate-500">Optional</span>
                      </div>
                      {instrumental && (
                        <button
                          type="button"
                          onClick={() => {
                            setInstrumental(null);
                            markDirty();
                          }}
                          className="text-[11px] text-slate-400 hover:text-rose-400 transition-colors flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>

                    {!instrumental ? (
                      <button
                        type="button"
                        onClick={() => bedFileInputRef.current?.click()}
                        disabled={isDecoding}
                        className="w-full py-4 px-3 rounded-xl border border-dashed border-slate-700 hover:border-cyan-500/60 bg-slate-950/60 hover:bg-slate-950 text-center transition-colors space-y-1"
                      >
                        <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-slate-200">
                          <Upload className="w-3.5 h-3.5 text-cyan-400" />
                          <span>Upload Background Beat / Instrumental</span>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          WAV, MP3, or M4A · Auto-loops to match episode length
                        </p>
                      </button>
                    ) : (
                      <div className="px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-cyan-300 truncate">
                            {instrumental.name}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums text-slate-500">
                            {formatPreciseDuration(instrumental.durationSec)} loop ·{' '}
                            {instrumental.buffer.numberOfChannels === 1 ? 'Mono' : 'Stereo'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => bedFileInputRef.current?.click()}
                          className="text-[11px] px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 transition-colors shrink-0"
                        >
                          Replace
                        </button>
                      </div>
                    )}
                    <input
                      ref={bedFileInputRef}
                      type="file"
                      accept=".wav,.mp3,.m4a,.ogg,audio/*"
                      onChange={(e) => handleInstrumentalUpload(e.target.files?.[0])}
                      className="hidden"
                    />

                    {/* Instrumental Gain (-26 dB default) & Sidechain Ducking Controls */}
                    <div className="space-y-3 pt-1 border-t border-slate-800/80">
                      <div className="flex items-center justify-between gap-3">
                        <label
                          htmlFor="bed-gain-slider"
                          className="text-xs text-slate-300"
                        >
                          Instrumental Base Level
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="bed-gain-slider"
                            type="range"
                            min={-40}
                            max={-6}
                            step={1}
                            value={settings.bedGainDb}
                            onChange={(e) =>
                              updateSettings({ bedGainDb: parseFloat(e.target.value) })
                            }
                            className="w-24 h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-400"
                          />
                          <span className="text-xs font-mono tabular-nums text-cyan-300 w-12 text-right">
                            {settings.bedGainDb} dB
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={settings.sidechainEnabled}
                            onChange={(e) =>
                              updateSettings({ sidechainEnabled: e.target.checked })
                            }
                            className="rounded border-slate-700 bg-slate-950 accent-cyan-400"
                          />
                          <span>Auto Sidechain Ducking</span>
                        </label>
                        <span className="text-[11px] font-mono tabular-nums text-slate-400">
                          {settings.sidechainEnabled ? `${settings.duckDepthDb} dB on voice` : 'Off'}
                        </span>
                      </div>

                      {settings.sidechainEnabled && (
                        <div className="flex items-center justify-between gap-3 pl-5">
                          <label
                            htmlFor="duck-depth-slider"
                            className="text-[11px] text-slate-400"
                          >
                            Duck Depth
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              id="duck-depth-slider"
                              type="range"
                              min={-18}
                              max={-2}
                              step={1}
                              value={settings.duckDepthDb}
                              onChange={(e) =>
                                updateSettings({ duckDepthDb: parseFloat(e.target.value) })
                              }
                              className="w-24 h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-400"
                            />
                            <span className="text-[11px] font-mono tabular-nums text-slate-300 w-12 text-right">
                              {settings.duckDepthDb} dB
                            </span>
                          </div>
                        </div>
                      )}

                      {instrumental && (
                        <div className="grid grid-cols-2 gap-2.5 pt-1">
                          <div className="space-y-1">
                            <div className="flex justify-between text-[11px]">
                              <span className="text-slate-400">Intro Lead</span>
                              <span className="font-mono tabular-nums text-slate-300">
                                {settings.introLeadSec.toFixed(1)}s
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={4}
                              step={0.5}
                              value={settings.introLeadSec}
                              onChange={(e) =>
                                updateSettings({ introLeadSec: parseFloat(e.target.value) })
                              }
                              className="w-full h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-400"
                            />
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between text-[11px]">
                              <span className="text-slate-400">Outro Fade</span>
                              <span className="font-mono tabular-nums text-slate-300">
                                {settings.outroTailSec.toFixed(1)}s
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.5}
                              max={6}
                              step={0.5}
                              value={settings.outroTailSec}
                              onChange={(e) =>
                                updateSettings({ outroTailSec: parseFloat(e.target.value) })
                              }
                              className="w-full h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-400"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Master Preview & Loudness Telemetry Deck */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                        Master Preview
                      </h3>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        Est. {formatDuration(estimatedTimeline.totalDurationSec)}
                      </span>
                    </div>

                    {/* Interactive Waveform + Sidechain Envelope Canvas */}
                    <div className="relative rounded-lg bg-slate-950 border border-slate-800 overflow-hidden h-24">
                      <canvas
                        ref={canvasRef}
                        onClick={handleCanvasSeek}
                        className={`w-full h-full block ${
                          masterResult ? 'cursor-pointer' : 'cursor-default'
                        }`}
                      />
                      {!masterResult && !isRendering && (
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-4 text-center">
                          <span className="text-[11px] text-slate-500">
                            {stems.length === 0
                              ? 'Add narration stems to preview your mastered stereo mix'
                              : 'Click Play or Render Preview to build the -14 dBFS stereo mix'}
                          </span>
                        </div>
                      )}
                      {isRendering && (
                        <div className="absolute inset-0 bg-slate-950/80 flex items-center justify-center gap-2 text-xs text-amber-300 font-medium">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Rendering OfflineAudioContext master...</span>
                        </div>
                      )}
                    </div>

                    {/* Preview Transport */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleTogglePreviewPlay}
                          disabled={stems.length === 0 || isRendering || isDecoding}
                          className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-35 text-slate-950 font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95"
                        >
                          {isPreviewPlaying ? (
                            <>
                              <Pause className="w-3.5 h-3.5 fill-current" />
                              <span>Pause</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>{masterResult && !isMixDirty ? 'Play Mix' : 'Render & Play'}</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={handleRestartPreview}
                          disabled={!masterResult}
                          className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-400 hover:text-white disabled:opacity-30 transition-colors"
                          title="Rewind to start"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="text-xs font-mono tabular-nums text-slate-300">
                        {formatDuration(previewTime)}{' '}
                        <span className="text-slate-600">/</span>{' '}
                        {formatDuration(
                          masterResult?.durationSec ?? estimatedTimeline.totalDurationSec
                        )}
                      </div>
                    </div>

                    {/* Broadcast Meter Summary */}
                    {masterResult && (
                      <div className="pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                        <div className="flex flex-wrap items-center gap-1.5 text-slate-300">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          <span className="text-emerald-400 font-semibold">
                            {masterResult.measuredRmsDb.toFixed(1)} dBFS
                          </span>
                          <span className="text-slate-700" aria-hidden="true">·</span>
                          <span>Peak {masterResult.measuredPeakDb.toFixed(1)} dB</span>
                          <span className="text-slate-700" aria-hidden="true">·</span>
                          <span className="text-slate-400">
                            {formatBytes(masterResult.fileSizeBytes)}
                          </span>
                        </div>
                        {isMixDirty && (
                          <span className="text-amber-400 font-sans">Settings changed</span>
                        )}
                      </div>
                    )}

                    {instrumental && settings.sidechainEnabled && masterResult && (
                      <div className="text-[10px] text-slate-500 flex items-center gap-1.5">
                        <span className="inline-block w-3 h-0.5 bg-cyan-400 rounded" />
                        <span>Cyan line shows live sidechain ducking curve on instrumental bed</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Footer Export Bar */}
            <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-1 min-w-[200px] max-w-sm">
                <label
                  htmlFor="master-filename-input"
                  className="text-[11px] text-slate-400 shrink-0"
                >
                  File
                </label>
                <input
                  id="master-filename-input"
                  type="text"
                  value={episodeName}
                  onChange={(e) => setEpisodeName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 font-mono focus:outline-none focus:border-amber-500/70"
                  placeholder="Episode_Master"
                />
              </div>

              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  onClick={runMasterRender}
                  disabled={stems.length === 0 || isRendering || isDecoding}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200 border border-slate-700 transition-colors flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>{isRendering ? 'Rendering...' : 'Render Preview'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportMasterWav}
                  disabled={stems.length === 0 || isRendering || isDecoding}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-amber-500 hover:bg-amber-400 disabled:opacity-35 text-slate-950 transition-all shadow-md shadow-amber-500/20 flex items-center gap-1.5 active:scale-95"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export -14 dBFS Stereo WAV</span>
                </button>
              </div>
            </div>

            <audio
              ref={previewAudioRef}
              className="hidden"
              onTimeUpdate={() => {
                if (previewAudioRef.current) {
                  setPreviewTime(previewAudioRef.current.currentTime || 0);
                }
              }}
              onEnded={() => {
                setIsPreviewPlaying(false);
                setPreviewTime(0);
              }}
            />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
