/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { 
  Volume2, 
  VolumeX,
  Play, 
  Pause, 
  Loader2, 
  Languages, 
  History,
  Trash2,
  Download,
  Settings2,
  SkipForward,
  SkipBack,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  RefreshCw,
  Database,
  Zap,
  Sliders,
  RotateCcw,
  BookOpen,
  BookA,
  FastForward,
  Volume1,
  Gauge,
  Captions,
  SlidersHorizontal,
  Lock,
  Unlock
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import {
  getCachedAudio,
  setCachedAudio,
  getCacheStats,
  clearCache,
} from './utils/audioCache';
import {
  getOrCreateAudioAnalyser,
  setAudioPitchSemitones,
  setAudioNormalization,
  getAudioNormalizationReduction,
  analyzeSegmentLoudness,
  normalizePcm16Buffer,
  NORMALIZATION_PRESETS,
  NormalizationPreset,
  SegmentLoudness,
  hasWavHeader,
  extractPcmFromWav,
} from './utils/audioAnalyser';
import {
  LexiconEntry,
  loadLexiconEntries,
  saveLexiconEntries,
  applyLexicon,
} from './utils/lexicon';
import { AudioWaveformVisualizer } from './components/AudioWaveformVisualizer';
import { CustomLexiconPanel } from './components/CustomLexiconPanel';
import { SubtitleExportModal } from './components/SubtitleExportModal';
import {
  EpisodeMasteringModal,
  StudioStemCandidate,
} from './components/EpisodeMasteringModal';
import {
  SubtitleSegmentInput,
  getPcmDurationSeconds,
  getWavBlobDurationSeconds,
} from './utils/subtitles';
import {
  VOICE_CATALOG,
  FEATURED_VOICE_IDS,
  findVoicePreset,
} from './utils/voiceCatalog';

function addWavHeader(pcmData: Uint8Array, sampleRate = 24000): Blob {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);

  // RIFF identifier
  view.setUint32(0, 0x52494646, false); // "RIFF"
  // file length
  view.setUint32(4, 36 + pcmData.length, true);
  // RIFF type
  view.setUint32(8, 0x57415645, false); // "WAVE"
  // format chunk identifier
  view.setUint32(12, 0x666d7420, false); // "fmt "
  // format chunk length
  view.setUint16(16, 16, true);
  // sample format (raw PCM)
  view.setUint16(20, 1, true);
  // channel count (mono)
  view.setUint16(22, 1, true);
  // sample rate
  view.setUint32(24, sampleRate, true);
  // byte rate (sample rate * block align)
  view.setUint32(28, sampleRate * 2, true);
  // block align (channel count * bytes per sample)
  view.setUint16(32, 2, true);
  // bits per sample (16 bit)
  view.setUint16(34, 16, true);
  // data chunk identifier
  view.setUint32(36, 0x64617461, false); // "data"
  // data chunk length
  view.setUint32(40, pcmData.length, true);

  return new Blob([header, pcmData], { type: 'audio/wav' });
}

const MYANMAR_SYLLABLE_SPLIT_RE =
  /(?=(?<!\u1039)[\u1000-\u1021\u1023-\u1027\u1029\u102A\u103F\u104E](?![\u103A\u1039]))/g;

function splitOversizedSegment(segment: string, maxLength: number): string[] {
  if (segment.length <= maxLength) return [segment.trim()];

  // 1. Try splitting on Burmese comma (၊) or ASCII comma/semicolon first
  const clauses = segment.match(/[^၊,;]+[၊,;]*/g) || [segment];
  const result: string[] = [];
  let buf = '';

  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;

    if (trimmed.length > maxLength) {
      if (buf.trim()) {
        result.push(buf.trim());
        buf = '';
      }
      // 2. Hard fallback: split safely at Myanmar syllable boundaries (never mid-virama/asat)
      const syllables = trimmed.split(MYANMAR_SYLLABLE_SPLIT_RE);
      let sylBuf = '';
      for (const syl of syllables) {
        if ((sylBuf + syl).length > maxLength && sylBuf.trim()) {
          result.push(sylBuf.trim());
          sylBuf = syl;
        } else {
          sylBuf += syl;
        }
      }
      if (sylBuf.trim()) result.push(sylBuf.trim());
    } else if ((buf ? `${buf} ${trimmed}` : trimmed).length > maxLength) {
      if (buf.trim()) result.push(buf.trim());
      buf = trimmed;
    } else {
      buf = buf ? `${buf} ${trimmed}` : trimmed;
    }
  }

  if (buf.trim()) result.push(buf.trim());
  return result;
}

function smartChunkText(text: string, maxLength = 1400): string[] {
  const normalized = text.replace(/[\u200B-\u200D\uFEFF]/g, '').normalize('NFC').trim();
  if (!normalized) return [];

  // Split primarily on Burmese section mark (။), Latin sentence enders (.!?), and newlines
  const rawSentences = normalized.match(/[^.!?\n။]+[.!?\n။]*/g) || [normalized];
  const chunks: string[] = [];
  let currentChunk = '';

  for (const rawSentence of rawSentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;

    if (sentence.length > maxLength) {
      if (currentChunk.trim()) {
        chunks.push(currentChunk.trim());
        currentChunk = '';
      }
      chunks.push(...splitOversizedSegment(sentence, maxLength));
      continue;
    }

    const candidate = currentChunk ? `${currentChunk} ${sentence}` : sentence;
    if (candidate.length > maxLength) {
      if (currentChunk.trim()) chunks.push(currentChunk.trim());
      currentChunk = sentence;
    } else {
      currentChunk = candidate;
    }
  }

  if (currentChunk.trim()) chunks.push(currentChunk.trim());
  return chunks.length > 0 ? chunks : [normalized];
}

interface AudioChunk {
  id: string;
  index: number;
  text: string;
  spokenText: string;
  lexiconReplacements?: number;
  status: 'pending' | 'generating' | 'ready' | 'error';
  audioUrl: string | null;
  durationSec?: number;
  errorMsg?: string;
  isFallback?: boolean;
  isCached?: boolean;
  modelUsed?: string;
}

interface HistoryItem {
  id: string;
  text: string;
  timestamp: number;
  audioUrl: string;
  voice: string;
  chunkCount: number;
  subtitleSegments?: SubtitleSegmentInput[];
}

const FEATURED_VOICES = FEATURED_VOICE_IDS
  .map((id) => findVoicePreset(id))
  .filter((v): v is NonNullable<typeof v> => Boolean(v));

const DELIVERY_STYLE_PRESETS = [
  { label: 'Calm & Clear Narration', value: 'calm and clear narration' },
  { label: 'Informative & Measured', value: 'informative and measured' },
  { label: 'Warm & Engaging', value: 'warm and engaging' },
  { label: 'Crisp, Clear & Well-Paced', value: 'crisp, clear, and well-paced' },
  { label: 'Firm Broadcast Anchor', value: 'firm, poised, and authoritative narration' },
  { label: 'Default (No Style Tag)', value: '' },
] as const;

const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

const SAMPLE_TEXTS = [
  {
    title: 'မင်္ဂလာပါ (Formal Greeting)',
    preview: 'မင်္ဂလာပါခင်ဗျာ။ မြန်မာ့အသံ အထူးပြု စနစ်မှ နွေးထွေးစွာ ကြိုဆိုပါသည်။',
    content: 'မင်္ဂလာပါခင်ဗျာ။ မြန်မာ့အသံ အထူးပြု စနစ်မှ နွေးထွေးစွာ ကြိုဆိုပါသည်။ ဤစနစ်သည် မြန်မာစာသားများကို အချိန်နှင့်တပြေးညီ ကြည်လင်သန့်ရှင်းသော အသံအဖြစ်သို့ အလိုအလျောက် ပြောင်းလဲပေးနိုင်သော အဆင့်မြင့် ဉာဏ်ရည်တု အသံဖန်တီးမှုနည်းပညာ ဖြစ်ပါသည်။'
  },
  {
    title: 'သုတရသ (Knowledge & Wisdom)',
    preview: 'ပညာသည် လူ၏ တန်ဖိုးဖြစ်ပြီး၊ အသိပညာဖြင့် လူမှုဘဝကို မြှင့်တင်နိုင်ပါသည်။',
    content: 'ပညာသည် လူ၏ တန်ဖိုးဖြစ်ပြီး၊ အသိပညာဖြင့် လူမှုဘဝကို မြှင့်တင်နိုင်ပါသည်။ စာပေဖတ်ရှုခြင်းသည် အတွေးအခေါ်ကို ရင့်ကျက်စေပြီး ကောင်းမွန်သောအနာဂတ်ကို ပုံဖော်ပေးနိုင်ပါသည်။ နေ့စဉ် အသစ်သောအရာများကို လေ့လာသင်ယူခြင်းဖြင့် မိမိကိုယ်ကို အမြဲတိုးတက်အောင် ကြိုးစားသင့်ပါသည်။'
  },
  {
    title: 'သတင်းတို (News & Society)',
    preview: 'ယနေ့ခေတ် နည်းပညာ တိုးတက်လာမှုနှင့်အတူ ဒစ်ဂျစ်တယ် သင်ယူမှုများ ပိုမိုကျယ်ပြန့်လာပါသည်။',
    content: 'ယနေ့ခေတ် နည်းပညာ တိုးတက်လာမှုနှင့်အတူ ဒစ်ဂျစ်တယ် သင်ယူမှုများ ပိုမိုကျယ်ပြန့်လာပါသည်။ အထူးသဖြင့် ဘာသာစကားဆိုင်ရာ အသံနည်းပညာများသည် အမြင်အာရုံ အားနည်းသူများနှင့် စာဖတ်ရန် အချိန်မရှိသူများအတွက် ကြီးမားသော အထောက်အကူတစ်ခု ဖြစ်လာခဲ့ပါသည်။'
  }
];

export default function App() {
  const [text, setText] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState('Kore');
  const [useCustomVoice, setUseCustomVoice] = useState(false);
  const [customVoiceId, setCustomVoiceId] = useState('');
  const [deliveryStyle, setDeliveryStyle] = useState(
    () => findVoicePreset('Kore')?.defaultStyle || 'calm and clear narration'
  );
  const [isStyleLocked, setIsStyleLocked] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [quotaError, setQuotaError] = useState<{ message: string; isPersistent: boolean } | null>(null);

  const activeVoicePreset = useMemo(() => findVoicePreset(selectedVoice), [selectedVoice]);
  const effectiveVoiceId =
    useCustomVoice && customVoiceId.trim() ? customVoiceId.trim() : selectedVoice;
  const activeStyle = deliveryStyle.trim();

  const handleSelectVoice = useCallback(
    (voiceId: string) => {
      setSelectedVoice(voiceId);
      setUseCustomVoice(false);
      if (!isStyleLocked) {
        const preset = findVoicePreset(voiceId);
        if (preset) {
          setDeliveryStyle(preset.defaultStyle);
        }
      }
    },
    [isStyleLocked]
  );

  const handleToggleStyleLock = useCallback(() => {
    setIsStyleLocked((prev) => {
      const nextLocked = !prev;
      if (!nextLocked) {
        const preset = findVoicePreset(selectedVoice);
        if (preset) {
          setDeliveryStyle(preset.defaultStyle);
        }
      }
      return nextLocked;
    });
  }, [selectedVoice]);
  
  // Custom plan config and offline support
  const [engineMode, setEngineMode] = useState<'gemini-cloud' | 'browser-offline'>('gemini-cloud');
  const [chunkSizeLimit, setChunkSizeLimit] = useState<number>(1400);
  const [showSettings, setShowSettings] = useState(false);

  // User-managed Custom Lexicon dictionary
  const [lexiconEntries, setLexiconEntries] = useState<LexiconEntry[]>(() =>
    loadLexiconEntries()
  );
  const [showLexicon, setShowLexicon] = useState(false);
  const [previewingLexiconId, setPreviewingLexiconId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Playback & Audio Shaping Suite
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [pitchShift, setPitchShift] = useState<number>(0); // -4 to +4 semitones
  const [volume, setVolume] = useState<number>(1.0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [chunkDuration, setChunkDuration] = useState<number>(0);

  // Master Audio Normalization (Web Audio DynamicsCompressor + active-RMS per-segment trim + SpeechSynthesis fallback matching)
  const [normalizationEnabled, setNormalizationEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('burmese_voice_norm_enabled');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [normalizationPreset, setNormalizationPreset] = useState<NormalizationPreset>(() => {
    try {
      const saved = window.localStorage.getItem('burmese_voice_norm_preset') as NormalizationPreset | null;
      return saved && saved in NORMALIZATION_PRESETS ? saved : 'broadcast';
    } catch {
      return 'broadcast';
    }
  });
  const [activeSegmentLoudness, setActiveSegmentLoudness] = useState<SegmentLoudness | null>(null);
  const [liveReductionDb, setLiveReductionDb] = useState<number>(0);

  // Cache Statistics
  const [cacheStats, setCacheStats] = useState<{ count: number; totalSizeBytes: number }>({ count: 0, totalSizeBytes: 0 });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [cacheClearedNotice, setCacheClearedNotice] = useState(false);
  const clearConfirmTimerRef = useRef<number | null>(null);

  // Subtitle Export Modal target (active reading session or saved history session)
  const [subtitleModalTarget, setSubtitleModalTarget] = useState<
    | { type: 'active' }
    | { type: 'history'; item: HistoryItem }
    | null
  >(null);

  // Multi-Track Episode Mastering modal state
  const [showMastering, setShowMastering] = useState<boolean>(false);

  // Real-time Queue and Playback States
  const [chunks, setChunks] = useState<AudioChunk[]>([]);
  const [currentPlayingIndex, setCurrentPlayingIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isPrefetching, setIsPrefetching] = useState<boolean>(false);
  const [playingHistoryId, setPlayingHistoryId] = useState<string | null>(null);

  // Audio elements and references
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pcmDataMapRef = useRef<{ [key: number]: Uint8Array }>({});
  const abortControllerRef = useRef<AbortController | null>(null);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);

  // Persist Custom Lexicon whenever entries change
  useEffect(() => {
    saveLexiconEntries(lexiconEntries);
  }, [lexiconEntries]);

  const activeLexiconCount = useMemo(
    () => lexiconEntries.filter((e) => e.enabled).length,
    [lexiconEntries]
  );

  const liveLexiconPreview = useMemo(
    () => applyLexicon(text, lexiconEntries),
    [text, lexiconEntries]
  );

  const handleAddLexiconEntry = useCallback(
    (term: string, phonetic: string, notes?: string) => {
      const entry: LexiconEntry = {
        id: crypto.randomUUID(),
        term: term.trim(),
        phonetic: phonetic.trim(),
        notes: notes?.trim() || undefined,
        enabled: true,
        createdAt: Date.now(),
      };
      setLexiconEntries((prev) => [entry, ...prev]);
    },
    []
  );

  const handleUpdateLexiconEntry = useCallback(
    (id: string, updates: Partial<Omit<LexiconEntry, 'id'>>) => {
      setLexiconEntries((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...updates } : item))
      );
    },
    []
  );

  const handleDeleteLexiconEntry = useCallback((id: string) => {
    setLexiconEntries((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleBulkMergeLexiconEntries = useCallback(
    (incoming: Omit<LexiconEntry, 'id' | 'createdAt'>[]): number => {
      const existingTerms = new Set(
        lexiconEntries.map((e) => e.term.trim().normalize('NFC').toLowerCase())
      );
      const toAdd: LexiconEntry[] = [];
      for (const item of incoming) {
        const norm = item.term.trim().normalize('NFC').toLowerCase();
        if (!norm || !item.phonetic.trim() || existingTerms.has(norm)) continue;
        existingTerms.add(norm);
        toAdd.push({
          ...item,
          id: crypto.randomUUID(),
          term: item.term.trim(),
          phonetic: item.phonetic.trim(),
          createdAt: Date.now(),
        });
      }
      if (toAdd.length > 0) {
        setLexiconEntries((prev) => [...toAdd, ...prev]);
      }
      return toAdd.length;
    },
    [lexiconEntries]
  );

  // Persist Master Audio Normalization preferences
  useEffect(() => {
    try {
      window.localStorage.setItem('burmese_voice_norm_enabled', String(normalizationEnabled));
      window.localStorage.setItem('burmese_voice_norm_preset', normalizationPreset);
    } catch {
      // Ignore storage errors
    }
  }, [normalizationEnabled, normalizationPreset]);

  const ensureAnalyser = useCallback(() => {
    if (!audioRef.current) return null;
    const nodes = getOrCreateAudioAnalyser(audioRef.current);
    if (nodes) {
      nodes.setPitchSemitones(stateRef.current.pitchShift);
      nodes.setNormalization({
        enabled: stateRef.current.normalizationEnabled,
        preset: stateRef.current.normalizationPreset,
        segmentGain: stateRef.current.segmentGain,
      });
      setAnalyserNode((prev) => (prev === nodes.analyser ? prev : nodes.analyser));
      return nodes.analyser;
    }
    return null;
  }, []);

  // State pointer refs to guard async loops against stale closures
  const stateRef = useRef({
    currentPlayingIndex,
    isPlaying,
    playbackSpeed,
    pitchShift,
    normalizationEnabled,
    normalizationPreset,
    segmentGain: activeSegmentLoudness?.gainFactor ?? 1,
    engineMode,
    selectedVoice
  });

  useEffect(() => {
    stateRef.current = {
      currentPlayingIndex,
      isPlaying,
      playbackSpeed,
      pitchShift,
      normalizationEnabled,
      normalizationPreset,
      segmentGain: activeSegmentLoudness?.gainFactor ?? 1,
      engineMode,
      selectedVoice
    };
  }, [
    currentPlayingIndex,
    isPlaying,
    playbackSpeed,
    pitchShift,
    normalizationEnabled,
    normalizationPreset,
    activeSegmentLoudness,
    engineMode,
    selectedVoice,
  ]);

  // Load cache stats on mount
  const refreshCacheStats = useCallback(async () => {
    try {
      const stats = await getCacheStats();
      setCacheStats(stats);
    } catch (e) {
      console.warn("Failed to retrieve cache stats:", e);
    }
  }, []);

  useEffect(() => {
    refreshCacheStats();
  }, [refreshCacheStats]);

  // Measure active segment loudness (active speech RMS) whenever segment or target preset changes
  const activeChunkForNorm = chunks[currentPlayingIndex];
  const activeAudioUrlForNorm = activeChunkForNorm?.audioUrl ?? null;
  const activeIsFallbackForNorm =
    engineMode === 'browser-offline' || Boolean(activeChunkForNorm?.isFallback);

  useEffect(() => {
    let cancelled = false;
    if (!activeAudioUrlForNorm || activeAudioUrlForNorm === 'fallback' || activeIsFallbackForNorm) {
      setActiveSegmentLoudness(null);
      return;
    }

    const targetDb = NORMALIZATION_PRESETS[normalizationPreset].targetDb;
    const pcmBytes = pcmDataMapRef.current[currentPlayingIndex];

    analyzeSegmentLoudness(activeAudioUrlForNorm, targetDb, pcmBytes).then((metrics) => {
      if (!cancelled) {
        setActiveSegmentLoudness(metrics);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeAudioUrlForNorm, activeIsFallbackForNorm, currentPlayingIndex, normalizationPreset]);

  // Keep HTML5 Audio playbackRate, volume, real-time pitch shifter, and Master Audio Normalization synchronized
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackSpeed;
      audioRef.current.volume = isMuted ? 0 : volume;
      // Always preserve pitch on HTMLAudioElement so speed and semitone pitch shift stay independent
      (audioRef.current as any).preservesPitch = true;
      setAudioPitchSemitones(audioRef.current, pitchShift);
      setAudioNormalization(audioRef.current, {
        enabled: normalizationEnabled,
        preset: normalizationPreset,
        segmentGain: activeSegmentLoudness?.gainFactor ?? 1,
      });
    }
  }, [
    playbackSpeed,
    volume,
    isMuted,
    pitchShift,
    normalizationEnabled,
    normalizationPreset,
    activeSegmentLoudness,
  ]);

  // Poll live DynamicsCompressor gain reduction (~10Hz) while playing normalized WAV audio
  useEffect(() => {
    if (!isPlaying || !normalizationEnabled || activeIsFallbackForNorm) {
      setLiveReductionDb(0);
      return;
    }
    const timer = window.setInterval(() => {
      const red = getAudioNormalizationReduction(audioRef.current);
      setLiveReductionDb(Number.isFinite(red) ? red : 0);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isPlaying, normalizationEnabled, activeIsFallbackForNorm]);

  // Calibrated volume for browser SpeechSynthesis so fallback segments match normalized WAV loudness
  const fallbackSpeechVolume = isMuted
    ? 0
    : Math.max(
        0,
        Math.min(
          1,
          volume *
            (normalizationEnabled
              ? NORMALIZATION_PRESETS[normalizationPreset].fallbackSpeechScale
              : 1)
        )
      );

  // Keyboard shortcut handler (Space = Play/Pause, Left/Right = Prev/Next)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (subtitleModalTarget || showMastering) return;
      const activeEl = document.activeElement;
      const activeTag = activeEl?.tagName.toLowerCase();
      if (
        activeTag === 'textarea' ||
        activeTag === 'input' ||
        activeEl?.getAttribute('role') === 'slider'
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        handlePlayPause();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        handlePrev();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        handleNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [chunks.length, currentPlayingIndex, isPlaying, subtitleModalTarget, showMastering]);

  // Track playback time & backfill segment duration if missing
  const handleTimeUpdate = () => {
    if (audioRef.current) {
      const nextTime = audioRef.current.currentTime || 0;
      const nextDuration = Number.isFinite(audioRef.current.duration)
        ? audioRef.current.duration
        : 0;
      setCurrentTime(nextTime);
      setChunkDuration(nextDuration);

      if (!playingHistoryId && nextDuration > 0) {
        const activeIdx = stateRef.current.currentPlayingIndex;
        setChunks((prev) => {
          const target = prev[activeIdx];
          if (!target || target.isFallback || (target.durationSec && target.durationSec > 0)) {
            return prev;
          }
          return prev.map((c, idx) =>
            idx === activeIdx ? { ...c, durationSec: nextDuration } : c
          );
        });
      }
    }
  };

  const handleSeekToTime = useCallback((targetSeconds: number) => {
    if (audioRef.current && Number.isFinite(targetSeconds)) {
      const maxDur = Number.isFinite(audioRef.current.duration)
        ? audioRef.current.duration
        : targetSeconds;
      const clamped = Math.max(0, Math.min(maxDur, targetSeconds));
      audioRef.current.currentTime = clamped;
      setCurrentTime(clamped);
    }
  }, []);

  // Unified audio playback sync effect (Cloud WAV + Browser Speech Fallback)
  useEffect(() => {
    if (engineMode === 'browser-offline') return;
    if (!audioRef.current) return;

    const synth = window.speechSynthesis;

    if (isPlaying) {
      if (playingHistoryId) {
        setPlayingHistoryId(null);
      }
      if (currentPlayingIndex < chunks.length) {
        const activeChunk = chunks[currentPlayingIndex];

        if (activeChunk && activeChunk.status === 'ready' && activeChunk.isFallback) {
          // Fallback speech synthesis
          if (!audioRef.current.paused) {
            audioRef.current.pause();
          }

          if (synth) {
            if (synth.paused) {
              synth.resume();
            } else if (!synth.speaking) {
              synth.cancel();
              const utterance = new SpeechSynthesisUtterance(activeChunk.spokenText || activeChunk.text);
              utterance.rate = playbackSpeed;
              utterance.pitch = Math.max(0.5, Math.min(2.0, Math.pow(2, pitchShift / 12)));
              utterance.volume = fallbackSpeechVolume;

              const voices = synth.getVoices();
              const mmVoice = voices.find(v => v.lang.toLowerCase().startsWith('my') || v.lang.toLowerCase().includes('mm'));
              if (mmVoice) {
                utterance.voice = mmVoice;
              }

              utterance.onend = () => {
                if (stateRef.current.isPlaying && stateRef.current.currentPlayingIndex === activeChunk.index) {
                  handleAudioEnded();
                }
              };
              utterance.onerror = (e) => {
                console.warn("Speech Synthesis fallback error:", e);
                if (stateRef.current.isPlaying && stateRef.current.currentPlayingIndex === activeChunk.index) {
                  handleAudioEnded();
                }
              };

              synth.speak(utterance);
            }
          }
        } else if (activeChunk && activeChunk.status === 'ready' && activeChunk.audioUrl) {
          // Cloud/Cached WAV audio
          if (synth && synth.speaking) {
            synth.cancel();
          }

          if (audioRef.current.src !== activeChunk.audioUrl) {
            audioRef.current.src = activeChunk.audioUrl;
            audioRef.current.playbackRate = playbackSpeed;
            setCurrentTime(0);
          }

          ensureAnalyser();

          if (audioRef.current.paused) {
            audioRef.current.play().catch(err => {
              if (err.name !== 'AbortError') {
                console.warn("Playback error:", err);
              }
            });
          }
        } else {
          // Waiting for chunk to be ready: pause temporarily
          if (!audioRef.current.paused) {
            audioRef.current.pause();
          }
          if (synth && synth.speaking && !synth.paused) {
            synth.pause();
          }
        }
      }
    } else {
      // Paused state
      if (currentPlayingIndex < chunks.length) {
        const activeChunk = chunks[currentPlayingIndex];
        if (activeChunk && activeChunk.isFallback) {
          if (synth && synth.speaking && !synth.paused) {
            synth.pause();
          }
        } else {
          if (audioRef.current && !audioRef.current.paused) {
            audioRef.current.pause();
          }
        }
      }
    }
  }, [chunks, currentPlayingIndex, isPlaying, playingHistoryId, engineMode, playbackSpeed]);

  // Browser offline mode player
  useEffect(() => {
    if (engineMode !== 'browser-offline') return;

    const synth = window.speechSynthesis;
    if (!synth) return;

    if (isPlaying) {
      if (currentPlayingIndex < chunks.length) {
        const activeChunk = chunks[currentPlayingIndex];
        if (synth.paused) {
          synth.resume();
        } else if (!synth.speaking) {
          synth.cancel();
          const utterance = new SpeechSynthesisUtterance(activeChunk.spokenText || activeChunk.text);
          utterance.rate = playbackSpeed;
          utterance.pitch = Math.max(0.5, Math.min(2.0, Math.pow(2, pitchShift / 12)));
          utterance.volume = fallbackSpeechVolume;

          const voices = synth.getVoices();
          const mmVoice = voices.find(v => v.lang.toLowerCase().startsWith('my') || v.lang.toLowerCase().includes('mm'));
          if (mmVoice) utterance.voice = mmVoice;

          utterance.onend = () => {
            if (stateRef.current.isPlaying && stateRef.current.currentPlayingIndex === activeChunk.index) {
              handleAudioEnded();
            }
          };
          utterance.onerror = (e) => {
            console.warn("Browser offline voice error:", e);
            if (stateRef.current.isPlaying && stateRef.current.currentPlayingIndex === activeChunk.index) {
              handleAudioEnded();
            }
          };

          synth.speak(utterance);
        }
      }
    } else {
      if (synth.speaking && !synth.paused) {
        synth.pause();
      }
    }
  }, [chunks, currentPlayingIndex, isPlaying, engineMode, playbackSpeed]);

  /**
   * Fetch a single chunk from the Gemini 3.8 Flash TTS Interactions API endpoint (/api/tts).
   * Unary audio/wav responses already contain a valid 24kHz 16-bit mono RIFF WAV header.
   */
  const fetchChunkAudio = async (
    chunk: AudioChunk,
    signal?: AbortSignal
  ): Promise<{ blob: Blob; bytes: Uint8Array; modelName?: string } | null> => {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: chunk.spokenText || chunk.text,
        voiceId: effectiveVoiceId,
        style: deliveryStyle,
      }),
      signal,
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      const err = new Error(errorData.error || `Server error: ${res.status}`) as any;
      err.status = res.status;
      err.code = errorData.code;
      throw err;
    }

    const json = await res.json();
    const base64Audio = json.data;
    if (!base64Audio) throw new Error("Empty audio payload received");

    const binaryString = atob(base64Audio);
    const bytes = new Uint8Array(binaryString.length);
    for (let k = 0; k < binaryString.length; k++) {
      bytes[k] = binaryString.charCodeAt(k);
    }

    // Use built-in RIFF WAV directly (no redundant PCM-to-WAV header wrapping)
    const audioBlob = new Blob([bytes], { type: json.mimeType || 'audio/wav' });
    // Extract raw PCM slice solely for waveform visualization, RMS loudness analysis & multi-segment stitching
    const pcmBytes = hasWavHeader(bytes) ? extractPcmFromWav(bytes) : bytes;
    return { blob: audioBlob, bytes: pcmBytes, modelName: json.model };
  };

  /**
   * Audition a phonetic pronunciation entry directly from the Custom Lexicon panel.
   */
  const handlePreviewPronunciation = async (phoneticText: string, keyId: string) => {
    const trimmed = phoneticText.trim();
    if (!trimmed) return;

    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
    }

    if (engineMode === 'browser-offline') {
      const synth = window.speechSynthesis;
      if (!synth) return;
      setPreviewingLexiconId(keyId);
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(trimmed);
      utterance.rate = playbackSpeed;
      utterance.pitch = Math.max(0.5, Math.min(2.0, Math.pow(2, pitchShift / 12)));
      utterance.volume = fallbackSpeechVolume;
      const voices = synth.getVoices();
      const mmVoice = voices.find(
        (v) => v.lang.toLowerCase().startsWith('my') || v.lang.toLowerCase().includes('mm')
      );
      if (mmVoice) utterance.voice = mmVoice;
      utterance.onend = () => setPreviewingLexiconId(null);
      utterance.onerror = () => setPreviewingLexiconId(null);
      synth.speak(utterance);
      return;
    }

    setPreviewingLexiconId(keyId);
    try {
      let audioBlob: Blob | null = null;
      const cached = await getCachedAudio(trimmed, effectiveVoiceId, activeStyle);
      if (cached) {
        audioBlob = cached.blob;
      } else {
        const result = await fetchChunkAudio({
          id: keyId,
          index: -1,
          text: trimmed,
          spokenText: trimmed,
          status: 'generating',
          audioUrl: null,
        });
        if (result) {
          audioBlob = result.blob;
          await setCachedAudio(trimmed, effectiveVoiceId, result.blob, result.bytes, activeStyle);
          refreshCacheStats();
        }
      }

      if (audioBlob) {
        const url = URL.createObjectURL(audioBlob);
        const audio = new Audio(url);
        audio.playbackRate = playbackSpeed;
        audio.volume = isMuted ? 0 : volume;
        previewAudioRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          setPreviewingLexiconId((curr) => (curr === keyId ? null : curr));
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          setPreviewingLexiconId((curr) => (curr === keyId ? null : curr));
        };
        await audio.play();
      } else {
        setPreviewingLexiconId(null);
      }
    } catch (err: any) {
      console.warn('Lexicon pronunciation preview failed:', err);
      const isRateLimit =
        err?.status === 429 || String(err?.message || '').toLowerCase().includes('quota');
      if (isRateLimit) {
        setQuotaError({
          message:
            'Gemini TTS API rate limit reached — playing pronunciation preview with Device Offline Voice. You can select a billing-enabled API key in Settings > Secrets for higher quota.',
          isPersistent: true,
        });
      }
      const synth = window.speechSynthesis;
      if (synth) {
        synth.cancel();
        const utterance = new SpeechSynthesisUtterance(trimmed);
        utterance.rate = playbackSpeed;
        utterance.pitch = Math.max(0.5, Math.min(2.0, Math.pow(2, pitchShift / 12)));
        utterance.volume = fallbackSpeechVolume;
        const voices = synth.getVoices();
        const mmVoice = voices.find(
          (v) => v.lang.toLowerCase().startsWith('my') || v.lang.toLowerCase().includes('mm')
        );
        if (mmVoice) utterance.voice = mmVoice;
        utterance.onend = () => setPreviewingLexiconId((curr) => (curr === keyId ? null : curr));
        utterance.onerror = () => setPreviewingLexiconId((curr) => (curr === keyId ? null : curr));
        synth.speak(utterance);
      } else {
        setPreviewingLexiconId(null);
      }
    }
  };

  /**
   * Main generation pipeline:
   * 1. Check local IndexedDB cache for all chunks (0ms instant hits).
   * 2. If Chunk 0 is cached, start playback immediately!
   * 3. If Chunk 0 is not cached, fetch Chunk 0 first and auto-play as soon as it lands.
   * 4. Concurrently prefetch remaining chunks in parallel (bounded worker pool of 2).
   */
  const generateSpeech = async () => {
    if (!text.trim()) return;

    setQuotaError(null);
    ensureAnalyser();

    // Stop current playback and reset controllers
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();
    const currentSignal = abortControllerRef.current.signal;

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setPlayingHistoryId(null);

    setIsGenerating(true);
    pcmDataMapRef.current = {};
    setCurrentPlayingIndex(0);
    setIsPlaying(false);

    // Split text into semantic chunks and apply enabled Custom Lexicon rules per chunk
    const parsedChunks = smartChunkText(text, chunkSizeLimit);
    const initialChunks: AudioChunk[] = parsedChunks.map((t, idx) => {
      const lexResult = applyLexicon(t, lexiconEntries);
      return {
        id: crypto.randomUUID(),
        index: idx,
        text: t,
        spokenText: lexResult.transformedText,
        lexiconReplacements: lexResult.totalReplacements,
        status: engineMode === 'browser-offline' ? 'ready' : 'pending',
        audioUrl: null,
        isFallback: engineMode === 'browser-offline',
      };
    });

    setChunks(initialChunks);

    if (engineMode === 'browser-offline') {
      setIsGenerating(false);
      setIsPlaying(true);
      return;
    }

    // Phase 1: Parallel Instant Cache Check across all chunks (keyed by phonetic spokenText + voice + style)
    const cacheChecks = await Promise.all(
      initialChunks.map(async (c) => {
        try {
          const cached = await getCachedAudio(c.spokenText, effectiveVoiceId, activeStyle);
          if (cached) {
            const url = URL.createObjectURL(cached.blob);
            if (cached.pcmBytes) {
              pcmDataMapRef.current[c.index] = cached.pcmBytes;
            }
            const durationSec = cached.pcmBytes
              ? getPcmDurationSeconds(cached.pcmBytes)
              : (await getWavBlobDurationSeconds(cached.blob)) ?? undefined;
            return {
              ...c,
              status: 'ready' as const,
              audioUrl: url,
              durationSec,
              isCached: true,
              isFallback: false,
            };
          }
        } catch (e) {
          console.warn(`Cache read error for chunk ${c.index}:`, e);
        }
        return c;
      })
    );

    if (currentSignal.aborted) return;
    setChunks(cacheChecks);

    // If Chunk 0 is already cached, start playing right now in 0ms!
    const chunk0 = cacheChecks[0];
    if (chunk0 && chunk0.status === 'ready') {
      setIsPlaying(true);
    }

    // Phase 2: Prioritize synthesizing Chunk 0 if it wasn't cached
    let quotaExhaustedInRun = false;
    if (chunk0 && chunk0.status !== 'ready') {
      setChunks(prev => prev.map(c => c.index === 0 ? { ...c, status: 'generating' } : c));
      try {
        const result = await fetchChunkAudio(chunk0, currentSignal);
        if (result && !currentSignal.aborted) {
          const audioUrl = URL.createObjectURL(result.blob);
          pcmDataMapRef.current[0] = result.bytes;
          const durationSec = getPcmDurationSeconds(result.bytes);

          // Save to IndexedDB cache keyed by (spokenText :: voiceId :: activeStyle)
          await setCachedAudio(chunk0.spokenText, effectiveVoiceId, result.blob, result.bytes, activeStyle);
          refreshCacheStats();

          setChunks(prev => prev.map(c => c.index === 0 ? {
            ...c,
            status: 'ready',
            audioUrl,
            durationSec,
            isCached: false,
            modelUsed: result.modelName
          } : c));

          // Start playing chunk 0 immediately!
          setIsPlaying(true);
        }
      } catch (err: any) {
        if (!currentSignal.aborted) {
          console.warn("Chunk 0 generation error, falling back:", err);
          const isRateLimit =
            err?.status === 429 ||
            err?.code === 'RATE_LIMIT_EXCEEDED' ||
            String(err?.message || '').toLowerCase().includes('quota') ||
            String(err?.message || '').toLowerCase().includes('rate limit');
          if (isRateLimit) {
            quotaExhaustedInRun = true;
          }
          setQuotaError({
            message: isRateLimit
              ? 'Gemini TTS API quota/rate limit reached — switched seamlessly to Device Offline Voice. Upgrade or select a billing-enabled API key in Settings > Secrets for higher daily limits.'
              : `Gemini TTS fallback triggered (${err?.message || 'Network/API error'}) — playing with Device Voice.`,
            isPersistent: isRateLimit,
          });
          setChunks(prev => prev.map(c => c.index === 0 ? {
            ...c,
            status: 'ready',
            audioUrl: 'fallback',
            isFallback: true,
            errorMsg: err.message || "Switching to device voice"
          } : c));
          setIsPlaying(true);
        }
      }
    }

    setIsGenerating(false);

    // Phase 3: Sliding-Window Parallel Prefetcher for remaining chunks (1..n)
    const pendingIndices = cacheChecks
      .filter((c, idx) => idx > 0 && c.status === 'pending')
      .map(c => c.index);

    if (pendingIndices.length > 0) {
      if (quotaExhaustedInRun) {
        // Skip redundant cloud requests while quota is exhausted; mark remaining pending chunks for Device Voice
        const pendingSet = new Set(pendingIndices);
        setChunks(prev =>
          prev.map(c =>
            pendingSet.has(c.index)
              ? {
                  ...c,
                  status: 'ready',
                  audioUrl: 'fallback',
                  isFallback: true,
                  errorMsg: 'Device voice fallback (rate limit)',
                }
              : c
          )
        );
      } else {
        prefetchRemainingChunks(pendingIndices, cacheChecks, currentSignal);
      }
    }
  };

  /**
   * Bounded concurrency prefetch worker (2 parallel workers)
   */
  const prefetchRemainingChunks = async (
    indices: number[],
    sourceChunks: AudioChunk[],
    signal: AbortSignal
  ) => {
    setIsPrefetching(true);
    const concurrency = 2;
    let queuePointer = 0;
    let rateLimited = false;

    const worker = async () => {
      while (queuePointer < indices.length && !signal.aborted) {
        const currentIndex = indices[queuePointer++];
        const targetChunk = sourceChunks[currentIndex];
        if (!targetChunk) continue;

        if (rateLimited) {
          setChunks(prev => prev.map(c => c.index === currentIndex ? {
            ...c,
            status: 'ready',
            audioUrl: 'fallback',
            isFallback: true,
            errorMsg: 'Device voice fallback (rate limit)'
          } : c));
          continue;
        }

        // Mark generating
        setChunks(prev => prev.map(c => c.index === currentIndex ? { ...c, status: 'generating' } : c));

        try {
          const res = await fetchChunkAudio(targetChunk as AudioChunk, signal);
          if (res && !signal.aborted) {
            const audioUrl = URL.createObjectURL(res.blob);
            pcmDataMapRef.current[currentIndex] = res.bytes;
            const durationSec = getPcmDurationSeconds(res.bytes);

            // Cache in IndexedDB keyed by (spokenText :: voiceId :: activeStyle)
            await setCachedAudio(targetChunk.spokenText, effectiveVoiceId, res.blob, res.bytes, activeStyle);
            refreshCacheStats();

            setChunks(prev => prev.map(c => c.index === currentIndex ? {
              ...c,
              status: 'ready',
              audioUrl,
              durationSec,
              isCached: false,
              modelUsed: res.modelName
            } : c));
          }
        } catch (err: any) {
          if (!signal.aborted) {
            console.warn(`Prefetch failed on chunk ${currentIndex}:`, err);
            const isRateLimit =
              err?.status === 429 ||
              err?.code === 'RATE_LIMIT_EXCEEDED' ||
              String(err?.message || '').toLowerCase().includes('quota') ||
              String(err?.message || '').toLowerCase().includes('rate limit');
            if (isRateLimit) {
              rateLimited = true;
              setQuotaError({
                message:
                  'Gemini TTS API quota/rate limit reached during prefetch — remaining segments switched seamlessly to Device Offline Voice. You can select a billing-enabled API key in Settings > Secrets for higher limits.',
                isPersistent: true,
              });
            }
            // Seamless fallback to browser speech synthesis for uninterrupted flow
            setChunks(prev => prev.map(c => c.index === currentIndex ? {
              ...c,
              status: 'ready',
              audioUrl: 'fallback',
              isFallback: true,
              errorMsg: isRateLimit ? 'Device voice fallback (rate limit)' : 'Device voice fallback'
            } : c));
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, indices.length) }, () => worker());
    await Promise.all(workers);
    setIsPrefetching(false);
  };

  const handleAudioEnded = () => {
    if (playingHistoryId) {
      setPlayingHistoryId(null);
      return;
    }
    if (!stateRef.current.isPlaying) return;

    const nextIndex = stateRef.current.currentPlayingIndex + 1;
    if (nextIndex < chunks.length) {
      setCurrentPlayingIndex(nextIndex);
    } else {
      // Completed playlist
      setIsPlaying(false);
      setCurrentPlayingIndex(0);

      // Save complete stitched result & subtitle timeline snapshot to history
      const compiledUrl = buildCombinedWav();
      if (compiledUrl) {
        const titleText = text.trim().slice(0, 50) + (text.length > 50 ? "..." : "");
        const subtitleSegments: SubtitleSegmentInput[] = chunks.map((c) => ({
          index: c.index,
          text: c.text,
          durationSec:
            c.durationSec ??
            (pcmDataMapRef.current[c.index]
              ? getPcmDurationSeconds(pcmDataMapRef.current[c.index])
              : undefined),
          isFallback: c.isFallback,
        }));
        const newItem: HistoryItem = {
          id: crypto.randomUUID(),
          text: titleText,
          timestamp: Date.now(),
          audioUrl: compiledUrl,
          voice: effectiveVoiceId,
          chunkCount: chunks.length,
          subtitleSegments,
        };
        setHistory(prev => [newItem, ...prev]);
      }
    }
  };

  const handlePlayPause = () => {
    if (chunks.length === 0) {
      generateSpeech();
      return;
    }
    ensureAnalyser();
    setIsPlaying(prev => !prev);
    setPlayingHistoryId(null);
  };

  const handlePrev = () => {
    if (currentPlayingIndex > 0) {
      setCurrentPlayingIndex(prev => prev - 1);
    }
  };

  const handleNext = () => {
    if (currentPlayingIndex + 1 < chunks.length) {
      setCurrentPlayingIndex(prev => prev + 1);
    }
  };

  const handleJumpToChunk = (index: number) => {
    setCurrentPlayingIndex(index);
    setIsPlaying(true);
    setPlayingHistoryId(null);
  };

  const buildCombinedWavBlob = (): Blob | null => {
    const pcmArrays: Uint8Array[] = [];
    let totalLength = 0;
    const targetDb = NORMALIZATION_PRESETS[normalizationPreset].targetDb;

    for (let i = 0; i < chunks.length; i++) {
      const chunkBytes = pcmDataMapRef.current[i];
      if (chunkBytes) {
        const processed = normalizationEnabled
          ? normalizePcm16Buffer(chunkBytes, targetDb)
          : chunkBytes;
        pcmArrays.push(processed);
        totalLength += processed.length;
      } else {
        return null;
      }
    }

    const compiledPcm = new Uint8Array(totalLength);
    let offset = 0;
    for (const arr of pcmArrays) {
      compiledPcm.set(arr, offset);
      offset += arr.length;
    }

    return addWavHeader(compiledPcm, 24000);
  };

  const buildCombinedWav = (): string | null => {
    const finalBlob = buildCombinedWavBlob();
    return finalBlob ? URL.createObjectURL(finalBlob) : null;
  };

  const handleDownloadCombined = () => {
    const combinedUrl = buildCombinedWav();
    if (combinedUrl) {
      downloadAudio(combinedUrl, `Burmese_Voice_Full_${effectiveVoiceId}_${Date.now()}`);
      window.setTimeout(() => URL.revokeObjectURL(combinedUrl), 10_000);
    }
  };

  const downloadAudio = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName}.wav`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handlePlayPauseHistory = (item: HistoryItem) => {
    if (!audioRef.current) return;

    if (playingHistoryId === item.id) {
      audioRef.current.pause();
      setPlayingHistoryId(null);
    } else {
      setIsPlaying(false);
      setPlayingHistoryId(item.id);
      ensureAnalyser();
      audioRef.current.src = item.audioUrl;
      audioRef.current.play().catch(err => {
        if (err.name !== 'AbortError') console.warn("History play error:", err);
      });
    }
  };

  const handleResetSession = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setPlayingHistoryId(null);
    chunks.forEach(c => c.audioUrl && c.audioUrl !== 'fallback' && URL.revokeObjectURL(c.audioUrl));
    setChunks([]);
    setCurrentPlayingIndex(0);
    setIsPlaying(false);
    pcmDataMapRef.current = {};
    setCurrentTime(0);
    setChunkDuration(0);
  };

  const handleRequestClearCache = () => {
    if (cacheStats.count === 0 || isClearingCache) return;
    setConfirmClearCache(true);
    if (clearConfirmTimerRef.current) {
      window.clearTimeout(clearConfirmTimerRef.current);
    }
    clearConfirmTimerRef.current = window.setTimeout(() => {
      setConfirmClearCache(false);
    }, 4500);
  };

  const handleCancelClearCache = () => {
    if (clearConfirmTimerRef.current) {
      window.clearTimeout(clearConfirmTimerRef.current);
    }
    setConfirmClearCache(false);
  };

  const handleConfirmClearCache = async () => {
    if (clearConfirmTimerRef.current) {
      window.clearTimeout(clearConfirmTimerRef.current);
    }
    setConfirmClearCache(false);
    setIsClearingCache(true);
    try {
      const ok = await clearCache();
      await refreshCacheStats();
      if (ok) {
        setCacheClearedNotice(true);
        window.setTimeout(() => setCacheClearedNotice(false), 2400);
      }
    } finally {
      setIsClearingCache(false);
    }
  };

  const totalChunksDone = chunks.filter(c => c.status === 'ready').length;
  const isAllChunksDone = chunks.length > 0 && totalChunksDone === chunks.length;
  const activeChunk = chunks[currentPlayingIndex];

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatTime = (secs: number): string => {
    if (isNaN(secs) || secs < 0) return "0:00";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const studioStemCandidates = useMemo<StudioStemCandidate[]>(() => {
    const list: StudioStemCandidate[] = [];

    // 1. Active Reading Session stitched WAV (if all segments are synthesized WAVs)
    if (isAllChunksDone && !chunks.some((c) => c.isFallback)) {
      const snippet = text.trim().slice(0, 36) + (text.trim().length > 36 ? '...' : '');
      list.push({
        id: 'active-session-full',
        label: snippet ? `Active Session: ${snippet}` : 'Active Reading Session (Full)',
        meta: `${effectiveVoiceId} · ${chunks.length} segment${chunks.length === 1 ? '' : 's'}`,
        source: 'session',
        loadBlob: async () => buildCombinedWavBlob(),
      });
    }

    // 2. Individual ready WAV segments from the active reading session
    chunks.forEach((chunk, idx) => {
      if (chunk.status === 'ready' && chunk.audioUrl && chunk.audioUrl !== 'fallback' && !chunk.isFallback) {
        const snippet = chunk.text.trim().slice(0, 34) + (chunk.text.trim().length > 34 ? '...' : '');
        list.push({
          id: `active-seg-${chunk.id}`,
          label: `Segment ${idx + 1}: ${snippet}`,
          meta: `${effectiveVoiceId}${chunk.durationSec ? ` · ${formatTime(chunk.durationSec)}` : ''}`,
          source: 'session',
          loadBlob: async () => {
            const res = await fetch(chunk.audioUrl!);
            return res.blob();
          },
        });
      }
    });

    // 3. Saved Session History stitched WAVs
    history.forEach((item) => {
      list.push({
        id: `history-${item.id}`,
        label: item.text,
        meta: `History · ${item.voice} · ${new Date(item.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })}`,
        source: 'history',
        loadBlob: async () => {
          const res = await fetch(item.audioUrl);
          return res.blob();
        },
      });
    });

    return list;
  }, [chunks, history, isAllChunksDone, effectiveVoiceId, text, normalizationEnabled, normalizationPreset]);

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 p-4 md:p-8 font-sans selection:bg-amber-500/30 selection:text-amber-200">
      <div className="max-w-5xl mx-auto space-y-6">
        
        {/* Top Header Bar */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <div className="bg-gradient-to-br from-amber-500 to-amber-600 p-2.5 rounded-xl shadow-lg shadow-amber-500/20">
              <Languages className="text-slate-950 w-5 h-5 font-bold" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold text-white tracking-tight">Burmese Voice</h1>
                <span className="text-[11px] text-amber-400 font-mono font-semibold bg-amber-950/60 border border-amber-800/60 px-2 py-0.5 rounded">
                  Turbo TTS Studio
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Parallel prefetching · 0ms IndexedDB caching · Studio audio controls
              </p>
            </div>
          </div>

          {/* Quick Metrics, Lexicon & Settings Toggles */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 text-xs text-slate-400 bg-slate-900/80 border border-slate-800 px-3 py-1.5 rounded-lg">
              <Database className="w-3.5 h-3.5 text-emerald-400" />
              <span>Cache:</span>
              <span className="text-white font-mono tabular-nums font-medium">{cacheStats.count} clips</span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-300 font-mono tabular-nums">{formatFileSize(cacheStats.totalSizeBytes)}</span>

              {cacheClearedNotice ? (
                <>
                  <span className="text-slate-700" aria-hidden="true">·</span>
                  <span className="text-emerald-400 font-medium">Cleared</span>
                </>
              ) : cacheStats.count > 0 && (
                <>
                  <span className="text-slate-700" aria-hidden="true">·</span>
                  {confirmClearCache ? (
                    <span className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleConfirmClearCache}
                        disabled={isClearingCache}
                        className="text-rose-400 hover:text-rose-300 font-semibold transition-colors"
                      >
                        {isClearingCache ? 'Clearing...' : 'Confirm?'}
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelClearCache}
                        className="text-slate-500 hover:text-slate-300 transition-colors"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleRequestClearCache}
                      disabled={isClearingCache}
                      className="text-slate-400 hover:text-rose-400 transition-colors flex items-center"
                      title="Clear cached audio clips"
                      aria-label="Clear cached audio clips"
                    >
                      {isClearingCache ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-400" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowMastering(true)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium transition-all border bg-slate-900 border-slate-800 text-slate-300 hover:text-white hover:border-amber-500/50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Open Multi-Track Episode Mastering (up to 6 WAV stems + auto-ducked instrumental bed)"
              id="episode-mastering-btn"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
              <span>Master</span>
            </button>

            <button
              onClick={() => {
                setShowLexicon((prev) => !prev);
                if (!showLexicon) setShowSettings(false);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all border flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                showLexicon
                  ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                  : 'bg-slate-900 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
              }`}
              title="Manage Custom Burmese Pronunciation Lexicon"
              id="lexicon-toggle-btn"
            >
              <BookA className="w-3.5 h-3.5 text-amber-400" />
              <span>Lexicon</span>
              {activeLexiconCount > 0 && (
                <>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-amber-400">{activeLexiconCount}</span>
                </>
              )}
            </button>

            <button
              onClick={() => {
                setShowSettings((prev) => !prev);
                if (!showSettings) setShowLexicon(false);
              }}
              className={`p-2 rounded-lg transition-all border ${
                showSettings
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
              }`}
              title="Settings & Cost Optimizer"
              id="settings-toggle-btn"
            >
              <Settings2 className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Collapsible Custom Lexicon Dictionary Panel */}
        <AnimatePresence>
          {showLexicon && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
              key="lexicon-drawer"
            >
              <CustomLexiconPanel
                entries={lexiconEntries}
                currentInputText={text}
                selectedVoice={effectiveVoiceId}
                previewingId={previewingLexiconId}
                onAddEntry={handleAddLexiconEntry}
                onUpdateEntry={handleUpdateLexiconEntry}
                onDeleteEntry={handleDeleteLexiconEntry}
                onBulkMergeEntries={handleBulkMergeLexiconEntries}
                onPreviewPronunciation={handlePreviewPronunciation}
                onClose={() => setShowLexicon(false)}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Collapsible Settings Drawer */}
        <AnimatePresence>
          {showSettings && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
              key="settings-drawer"
            >
              <div className="bg-slate-900/90 rounded-2xl p-5 border border-slate-800 space-y-5">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Sliders className="w-4 h-4 text-amber-400" />
                    <h3 className="font-semibold text-xs text-white uppercase tracking-wider">Engine & Cache Optimizer</h3>
                  </div>
                  <div className="flex items-center gap-2">
                    {cacheClearedNotice ? (
                      <span className="text-xs text-emerald-400 font-medium flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Cache cleared
                      </span>
                    ) : confirmClearCache ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-400">
                          Purge {cacheStats.count} clip{cacheStats.count === 1 ? '' : 's'}?
                        </span>
                        <button
                          type="button"
                          onClick={handleConfirmClearCache}
                          disabled={isClearingCache}
                          className="text-xs px-2.5 py-1 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/50 text-rose-300 font-semibold transition-colors"
                        >
                          {isClearingCache ? 'Clearing...' : 'Confirm Clear'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelClearCache}
                          className="text-xs text-slate-400 hover:text-white transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleRequestClearCache}
                        disabled={isClearingCache || cacheStats.count === 0}
                        className="text-xs text-rose-400 hover:text-rose-300 disabled:opacity-40 flex items-center gap-1.5 transition-colors"
                      >
                        {isClearingCache ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        Clear Cache ({cacheStats.count})
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {/* Generation Engine */}
                  <div className="space-y-2">
                    <label className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
                      TTS Generation Engine
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setEngineMode('gemini-cloud')}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          engineMode === 'gemini-cloud'
                            ? 'bg-amber-500/10 border-amber-500 text-white'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-bold text-white flex items-center gap-1.5">
                            <Zap className="w-3.5 h-3.5 text-amber-400" />
                            Gemini 3.8 Flash Lite TTS
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 leading-snug">
                          High-throughput Burmese Interactions API (gemini-3.8-flash-lite-tts · auto failover).
                        </p>
                      </button>

                      <button
                        onClick={() => setEngineMode('browser-offline')}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          engineMode === 'browser-offline'
                            ? 'bg-amber-500/10 border-amber-500 text-white'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-bold text-white flex items-center gap-1.5">
                            <RotateCcw className="w-3.5 h-3.5 text-blue-400" />
                            Device Offline
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 leading-snug">
                          Built-in browser speech engine. 100% offline and unlimited.
                        </p>
                      </button>
                    </div>
                  </div>

                  {/* Chunk Segmentation Optimizer */}
                  <div className="space-y-2">
                    <label className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">
                      Prefetch Chunk Size ({chunkSizeLimit} chars)
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setChunkSizeLimit(1400)}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          chunkSizeLimit === 1400
                            ? 'bg-amber-500/10 border-amber-500 text-white'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <span className="text-xs font-bold text-white block mb-0.5">Optimized (1400 Chars)</span>
                        <p className="text-[11px] text-slate-400 leading-snug">
                          Fastest initial startup with smooth 2-worker sliding prefetch.
                        </p>
                      </button>

                      <button
                        onClick={() => setChunkSizeLimit(2600)}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          chunkSizeLimit === 2600
                            ? 'bg-amber-500/10 border-amber-500 text-white'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <span className="text-xs font-bold text-white block mb-0.5">Long Paragraphs (2600 Chars)</span>
                        <p className="text-[11px] text-slate-400 leading-snug">
                          Reduces total API requests by half for book-length documents.
                        </p>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Master Audio Normalization Configuration */}
                <div className="pt-4 border-t border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <label className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                        <Gauge className="w-3.5 h-3.5 text-amber-400" />
                        <span>Master Audio Normalization (Web Audio Loudness Leveler)</span>
                      </label>
                      <p className="text-[11px] text-slate-400">
                        Automatically measures active speech RMS per segment, applies broadcast dynamics leveling + brickwall limiting, and matches browser speech fallback volume.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        ensureAnalyser();
                        setNormalizationEnabled((prev) => !prev);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                        normalizationEnabled
                          ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {normalizationEnabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  <div className={`grid grid-cols-1 sm:grid-cols-3 gap-2 transition-opacity ${normalizationEnabled ? 'opacity-100' : 'opacity-45 pointer-events-none'}`}>
                    {(['gentle', 'broadcast', 'punchy'] as NormalizationPreset[]).map((presetKey) => {
                      const cfg = NORMALIZATION_PRESETS[presetKey];
                      const active = normalizationPreset === presetKey;
                      return (
                        <button
                          key={presetKey}
                          type="button"
                          onClick={() => {
                            ensureAnalyser();
                            setNormalizationPreset(presetKey);
                          }}
                          className={`p-3 rounded-xl border text-left transition-all ${
                            active
                              ? 'bg-amber-500/10 border-amber-500 text-white'
                              : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-0.5">
                            <span className="text-xs font-bold text-white">{cfg.label}</span>
                          </div>
                          <p className="text-[11px] text-slate-400 leading-snug">
                            {cfg.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Quota Error Notification Banner */}
        <AnimatePresence>
          {quotaError && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="bg-rose-950/60 border border-rose-800 text-rose-200 rounded-2xl p-4 space-y-2"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-bold text-xs uppercase tracking-wider text-rose-300">Notice</h3>
                    <p className="text-xs text-rose-200 mt-0.5">{quotaError.message}</p>
                  </div>
                </div>
                <button
                  onClick={() => setQuotaError(null)}
                  className="text-xs text-rose-400 hover:text-white px-2 py-0.5 rounded bg-rose-900/50"
                >
                  Dismiss
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Grid: Workstation & Reader */}
        <main className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          
          {/* Left 2 Columns: Input / Active Session */}
          <div className="lg:col-span-2 space-y-5">
            <AnimatePresence mode="wait">
              {chunks.length === 0 ? (
                <motion.div
                  key="editor-panel"
                  initial={{ opacity: 0, scale: 0.99 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.99 }}
                  className="bg-slate-900 rounded-2xl border border-slate-800 overflow-hidden shadow-xl"
                >
                  {/* Editor Header */}
                  <div className="p-5 space-y-4">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-semibold uppercase tracking-wider text-slate-300">
                        Burmese Text Input
                      </span>
                      <div className="flex items-center gap-3 font-mono text-[11px]">
                        <span>{text.length.toLocaleString()} characters</span>
                        <span className="text-slate-700">·</span>
                        <span>~{Math.ceil(text.length / (chunkSizeLimit || 1400))} segment(s)</span>
                      </div>
                    </div>

                    <textarea
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      placeholder="မြန်မာစာကို ဤနေရာတွင် ရိုက်ထည့်ပါ... Limitless article length supported with automated prefetching."
                      className="w-full h-64 resize-none text-base text-slate-100 placeholder:text-slate-600 bg-transparent focus:outline-none leading-relaxed font-sans"
                    />

                    {/* Active Custom Lexicon Match Summary */}
                    {liveLexiconPreview.totalReplacements > 0 && (
                      <div className="pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400">
                          <BookA className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="text-emerald-400 font-medium">
                            {liveLexiconPreview.totalReplacements} lexicon substitution{liveLexiconPreview.totalReplacements === 1 ? '' : 's'} active
                          </span>
                          <span className="text-slate-700" aria-hidden="true">·</span>
                          <span className="text-slate-300 truncate max-w-md">
                            {liveLexiconPreview.appliedMatches
                              .slice(0, 3)
                              .map((m) => `${m.term} → ${m.phonetic}`)
                              .join(' · ')}
                            {liveLexiconPreview.appliedMatches.length > 3
                              ? ` · +${liveLexiconPreview.appliedMatches.length - 3} more`
                              : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowLexicon(true);
                            setShowSettings(false);
                          }}
                          className="text-amber-400 hover:text-amber-300 font-medium transition-colors shrink-0"
                        >
                          Edit Lexicon
                        </button>
                      </div>
                    )}

                    {/* Quick Preset Samples */}
                    <div className="pt-2 border-t border-slate-800/80 space-y-2">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-amber-400" />
                        Quick Test Samples:
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {SAMPLE_TEXTS.map((sample, idx) => (
                          <button
                            key={idx}
                            onClick={() => setText(sample.content)}
                            className="text-xs bg-slate-950/80 hover:bg-slate-800 text-slate-300 hover:text-white px-3 py-1.5 rounded-lg border border-slate-800 transition-colors"
                          >
                            {sample.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Voice Selector & Delivery Style Bar */}
                  <div className="bg-[#111827]/90 p-5 border-t border-[#232F4D]/80 space-y-4">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                            Voice Persona
                          </span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="text-xs text-[#F59E0B] font-medium">
                            {useCustomVoice && customVoiceId.trim()
                              ? `Custom Voice ID (${customVoiceId.trim()})`
                              : activeVoicePreset
                              ? `${activeVoicePreset.category} · ${activeVoicePreset.useCase}`
                              : selectedVoice}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => setUseCustomVoice((prev) => !prev)}
                          className={`text-[11px] px-2.5 py-1 rounded-lg border transition-colors ${
                            useCustomVoice
                              ? 'bg-[#F59E0B]/15 border-[#F59E0B]/60 text-[#F59E0B] font-semibold'
                              : 'bg-[#090d16] border-[#232F4D] text-slate-400 hover:text-slate-200 hover:border-slate-600'
                          }`}
                        >
                          {useCustomVoice ? 'Using Custom Voice ID' : 'Custom Voice ID (voice_...)'}
                        </button>
                      </div>

                      {/* Primary Grouped 30-Voice Dropdown (<optgroup> by 7 Semantic Categories) */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                        <div className="lg:col-span-6 space-y-1">
                          <label
                            htmlFor="grouped-studio-voice-select"
                            className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider block"
                          >
                            {useCustomVoice ? 'Custom Voice Design / Remixing ID' : 'All 30 Studio Voices (7 Tone Categories)'}
                          </label>

                          {useCustomVoice ? (
                            <div className="flex gap-2">
                              <input
                                id="custom-voice-id-input"
                                type="text"
                                value={customVoiceId}
                                onChange={(e) => setCustomVoiceId(e.target.value)}
                                placeholder="Paste custom voice_... ID"
                                className="w-full px-3 py-2.5 rounded-xl bg-[#090d16] border border-[#F59E0B]/60 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-[#F59E0B]"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  setCustomVoiceId('');
                                  setUseCustomVoice(false);
                                }}
                                className="px-3 py-2 rounded-xl bg-[#090d16] border border-[#232F4D] text-xs text-slate-400 hover:text-white transition-colors shrink-0"
                              >
                                Catalog
                              </button>
                            </div>
                          ) : (
                            <select
                              id="grouped-studio-voice-select"
                              value={selectedVoice}
                              onChange={(e) => handleSelectVoice(e.target.value)}
                              className="w-full px-3 py-2.5 rounded-xl bg-[#090d16] border border-[#232F4D] text-xs text-slate-100 focus:outline-none focus:border-[#F59E0B] transition-colors cursor-pointer"
                            >
                              {VOICE_CATALOG.map((group) => (
                                <optgroup
                                  key={group.category}
                                  label={group.category}
                                  className="bg-[#111827] text-[#F59E0B] font-semibold"
                                >
                                  {group.voices.map((voice) => (
                                    <option
                                      key={voice.id}
                                      value={voice.id}
                                      className="bg-[#111827] text-slate-100 font-normal"
                                    >
                                      {voice.name} ({voice.descriptor}) — {voice.useCase}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                          )}
                        </div>

                        {/* Auto-Paired Delivery Style (speech_metadata.style) with Lock Toggle */}
                        <div className="lg:col-span-6 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor="delivery-style-input"
                              className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider"
                            >
                              Delivery Style (speech_metadata)
                            </label>
                            <span className="text-[10px] font-mono text-slate-500">
                              {isStyleLocked ? 'Custom override locked' : 'Auto-paired to voice'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              id="delivery-style-input"
                              type="text"
                              list="delivery-style-presets"
                              value={deliveryStyle}
                              onChange={(e) => {
                                setDeliveryStyle(e.target.value);
                                setIsStyleLocked(true);
                              }}
                              placeholder="e.g. informative and measured"
                              className={`flex-1 px-3 py-2.5 rounded-xl bg-[#090d16] border text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-[#F59E0B] transition-colors ${
                                isStyleLocked ? 'border-[#F59E0B]/50' : 'border-[#232F4D]'
                              }`}
                            />
                            <datalist id="delivery-style-presets">
                              {DELIVERY_STYLE_PRESETS.map((preset) => (
                                <option key={preset.label} value={preset.value}>
                                  {preset.label}
                                </option>
                              ))}
                            </datalist>

                            <button
                              type="button"
                              onClick={handleToggleStyleLock}
                              aria-pressed={isStyleLocked}
                              className={`px-2.5 py-2.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition-colors shrink-0 ${
                                isStyleLocked
                                  ? 'bg-[#F59E0B]/15 border-[#F59E0B]/60 text-[#F59E0B]'
                                  : 'bg-[#090d16] border-[#232F4D] text-slate-400 hover:text-slate-200 hover:border-slate-600'
                              }`}
                              title={
                                isStyleLocked
                                  ? 'Unlock to resume auto-pairing style with each voice preset'
                                  : 'Lock current custom style override across voice switches'
                              }
                            >
                              {isStyleLocked ? (
                                <>
                                  <Lock className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">Locked</span>
                                </>
                              ) : (
                                <>
                                  <Unlock className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">Auto</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Quick-Pick Featured Studio Cards */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 pt-0.5">
                        {FEATURED_VOICES.map((voice) => {
                          const isSelected = !useCustomVoice && selectedVoice === voice.id;
                          return (
                            <button
                              key={voice.id}
                              type="button"
                              onClick={() => handleSelectVoice(voice.id)}
                              className={`p-2.5 rounded-xl text-left border transition-all ${
                                isSelected
                                  ? 'bg-[#F59E0B]/15 border-[#F59E0B] text-white shadow-sm shadow-[#F59E0B]/10'
                                  : 'bg-[#090d16]/75 border-[#232F4D] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                              }`}
                              title={`${voice.name} (${voice.descriptor}) — ${voice.useCase}`}
                            >
                              <span className="text-xs font-bold block text-white">{voice.name}</span>
                              <span className="text-[10px] text-slate-400 block truncate">
                                {voice.descriptor}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-end pt-2">
                      <button
                        onClick={generateSpeech}
                        disabled={isGenerating || !text.trim()}
                        className="bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-600 text-slate-950 font-bold px-7 py-3 rounded-xl flex items-center gap-2 transition-all shadow-lg shadow-amber-500/20 active:scale-95"
                      >
                        {isGenerating ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                            <span>Prefetching...</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-4 h-4 fill-current text-slate-950" />
                            <span>Read Aloud</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="reader-panel"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="bg-slate-900 rounded-2xl border border-slate-800 p-5 space-y-5 shadow-xl"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-sm text-white">Active Reading Session</h3>
                        {isPrefetching && (
                          <span className="text-[10px] bg-cyan-950/80 border border-cyan-800/80 text-cyan-300 px-2 py-0.5 rounded font-mono flex items-center gap-1">
                            <Loader2 className="w-2.5 h-2.5 animate-spin" />
                            Prefetching chunks in background
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Voice: <strong className="text-slate-200">{effectiveVoiceId}</strong> · {chunks.length} segment(s)
                      </p>
                    </div>
                    <button
                      onClick={handleResetSession}
                      className="text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white px-3 py-1.5 rounded-lg border border-slate-700 transition-colors"
                    >
                      New Text
                    </button>
                  </div>

                  {/* Progressive Track Playlist */}
                  <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                    {chunks.map((chunk, index) => {
                      const isActive = index === currentPlayingIndex;
                      return (
                        <div
                          key={chunk.id}
                          onClick={() => handleJumpToChunk(index)}
                          className={`p-3 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                            isActive
                              ? 'bg-amber-500/10 border-amber-500/80 shadow-md shadow-amber-500/5'
                              : 'bg-slate-950/60 border-slate-850 hover:bg-slate-850/80'
                          }`}
                        >
                          <div className="mt-1 shrink-0">
                            {chunk.status === 'pending' && (
                              <div className="w-3.5 h-3.5 rounded-full border-2 border-slate-700" title="Standby" />
                            )}
                            {chunk.status === 'generating' && (
                              <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin" title="Prefetching..." />
                            )}
                            {chunk.status === 'ready' && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" title="Ready" />
                            )}
                            {chunk.status === 'error' && (
                              <AlertCircle className="w-3.5 h-3.5 text-rose-400" title="Error" />
                            )}
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2 mb-1">
                              <span className="text-[10px] font-mono font-bold text-slate-500">
                                SEGMENT {index + 1}
                              </span>
                              {typeof chunk.durationSec === 'number' && chunk.durationSec > 0 && !chunk.isFallback && (
                                <>
                                  <span className="text-slate-700 text-[10px]" aria-hidden="true">·</span>
                                  <span className="text-[10px] font-mono tabular-nums text-slate-400">
                                    {formatTime(chunk.durationSec)}
                                  </span>
                                </>
                              )}
                              {chunk.lexiconReplacements && chunk.lexiconReplacements > 0 ? (
                                <>
                                  <span className="text-slate-700 text-[10px]" aria-hidden="true">·</span>
                                  <span className="text-[10px] font-mono text-amber-400">
                                    {chunk.lexiconReplacements} lexicon rule{chunk.lexiconReplacements === 1 ? '' : 's'}
                                  </span>
                                </>
                              ) : null}
                              {chunk.isCached && (
                                <span className="text-[9px] font-bold text-emerald-400 bg-emerald-950/80 border border-emerald-800/60 px-1.5 py-0.2 rounded font-mono">
                                  0ms (Cached)
                                </span>
                              )}
                              {chunk.isFallback && (
                                <span className="text-[9px] font-bold text-blue-400 bg-blue-950/80 border border-blue-800/60 px-1.5 py-0.2 rounded font-mono">
                                  Device Voice
                                </span>
                              )}
                            </div>
                            <p className={`text-sm leading-relaxed line-clamp-2 ${isActive ? 'text-white font-medium' : 'text-slate-400'}`}>
                              {chunk.text}
                            </p>
                          </div>

                          {chunk.status === 'ready' && chunk.audioUrl && chunk.audioUrl !== 'fallback' && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                downloadAudio(chunk.audioUrl!, `Burmese_Voice_Segment_${index + 1}`);
                              }}
                              className="text-slate-500 hover:text-white p-1 rounded hover:bg-slate-800 self-center transition-colors"
                              title="Download Segment WAV"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Studio Audio Player Dock */}
                  <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-4">
                    
                    {/* Real-Time Interactive Audio Waveform Visualizer */}
                    <AudioWaveformVisualizer
                      audioRef={audioRef}
                      analyser={analyserNode}
                      audioUrl={activeChunk?.audioUrl ?? null}
                      pcmBytes={pcmDataMapRef.current[currentPlayingIndex]}
                      isPlaying={isPlaying}
                      isBuffering={
                        !activeChunk ||
                        activeChunk.status === 'pending' ||
                        activeChunk.status === 'generating'
                      }
                      isFallback={
                        engineMode === 'browser-offline' ||
                        Boolean(activeChunk?.isFallback)
                      }
                      currentTime={currentTime}
                      duration={chunkDuration}
                      segmentIndex={currentPlayingIndex}
                      totalSegments={chunks.length}
                      onSeek={handleSeekToTime}
                    />

                    {/* Master Controls & Tuning */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      
                      {/* Transport buttons */}
                      <div className="flex items-center gap-2">
                        <button
                          onClick={handlePrev}
                          disabled={currentPlayingIndex === 0}
                          className="p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 transition-colors"
                          title="Previous Segment (Left Arrow)"
                        >
                          <SkipBack className="w-4 h-4" />
                        </button>

                        <button
                          onClick={handlePlayPause}
                          className="bg-amber-500 hover:bg-amber-400 text-slate-950 p-3 rounded-xl transition-all font-bold flex items-center justify-center active:scale-95 shadow-md shadow-amber-500/20"
                          title="Play / Pause (Spacebar)"
                        >
                          {isPlaying ? (
                            <Pause className="w-4 h-4 fill-current text-slate-950" />
                          ) : (
                            <Play className="w-4 h-4 fill-current text-slate-950 ml-0.5" />
                          )}
                        </button>

                        <button
                          onClick={handleNext}
                          disabled={currentPlayingIndex === chunks.length - 1}
                          className="p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 transition-colors"
                          title="Next Segment (Right Arrow)"
                        >
                          <SkipForward className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Playback Speed Segmented Buttons */}
                      <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-lg">
                        <FastForward className="w-3.5 h-3.5 text-slate-500 ml-1.5 mr-0.5" />
                        {SPEED_PRESETS.map((rate) => (
                          <button
                            key={rate}
                            onClick={() => setPlaybackSpeed(rate)}
                            className={`px-2 py-1 rounded text-[11px] font-mono font-medium transition-all ${
                              playbackSpeed === rate
                                ? 'bg-amber-500 text-slate-950 font-bold'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {rate}x
                          </button>
                        ))}
                      </div>

                      {/* Volume & Stitch WAV Download */}
                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setIsMuted(!isMuted)}
                            className="text-slate-400 hover:text-white transition-colors"
                          >
                            {isMuted || volume === 0 ? (
                              <VolumeX className="w-4 h-4" />
                            ) : volume < 0.5 ? (
                              <Volume1 className="w-4 h-4" />
                            ) : (
                              <Volume2 className="w-4 h-4" />
                            )}
                          </button>
                          <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.05"
                            value={isMuted ? 0 : volume}
                            onChange={(e) => {
                              setVolume(parseFloat(e.target.value));
                              if (isMuted) setIsMuted(false);
                            }}
                            className="w-16 h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-amber-500"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => setSubtitleModalTarget({ type: 'active' })}
                          disabled={chunks.length === 0}
                          className="text-xs bg-slate-900 hover:bg-slate-800 disabled:opacity-30 text-slate-200 hover:text-white font-semibold px-3 py-2 rounded-lg border border-slate-800 hover:border-slate-700 transition-all flex items-center gap-1.5"
                          title="Export timed SRT or WebVTT subtitles for video production"
                        >
                          <Captions className="w-3.5 h-3.5 text-amber-400" />
                          <span>SRT / VTT</span>
                        </button>

                        {engineMode !== 'browser-offline' && (
                          <button
                            onClick={handleDownloadCombined}
                            disabled={!isAllChunksDone || chunks.some(c => c.isFallback)}
                            className="text-xs bg-slate-900 hover:bg-slate-800 disabled:opacity-30 text-amber-400 font-semibold px-3 py-2 rounded-lg border border-slate-800 transition-all flex items-center gap-1.5"
                            title="Combine all segments into a complete WAV download"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            Full WAV
                          </button>
                        )}
                      </div>

                    </div>

                    {/* Real-Time Vocal Pitch Tuning (-4 to +4 Semitones) */}
                    <div className="pt-3 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center gap-3">
                      <div className="flex items-center justify-between sm:justify-start gap-2.5 sm:min-w-[175px]">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                          <Sliders className="w-3.5 h-3.5 text-amber-400" />
                          <label htmlFor="pitch-tuning-slider">Pitch</label>
                        </div>
                        <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px]">
                          <span
                            className={`font-semibold ${
                              pitchShift === 0
                                ? 'text-slate-300'
                                : 'text-amber-400'
                            }`}
                          >
                            {pitchShift > 0 ? `+${pitchShift.toFixed(1)}` : pitchShift.toFixed(1)} st
                          </span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="text-slate-500 font-sans">
                            {pitchShift < -0.25
                              ? 'Deeper'
                              : pitchShift > 0.25
                              ? 'Brighter'
                              : 'Natural'}
                          </span>
                        </div>
                      </div>

                      <div className="flex-1 flex flex-col gap-1.5">
                        <div className="relative flex items-center h-5">
                          {/* Track background with center zero detent */}
                          <div className="absolute inset-x-0 h-1.5 rounded-full bg-slate-800 overflow-hidden pointer-events-none">
                            {/* Center zero notch */}
                            <div className="absolute left-1/2 top-0 bottom-0 w-0.5 -translate-x-1/2 bg-slate-600" />
                            {/* Bidirectional fill from center 0 */}
                            {pitchShift !== 0 && (
                              <div
                                className="absolute top-0 bottom-0 bg-amber-500/90 transition-all duration-75"
                                style={{
                                  left:
                                    pitchShift > 0
                                      ? '50%'
                                      : `${50 + (pitchShift / 4) * 50}%`,
                                  width: `${(Math.abs(pitchShift) / 4) * 50}%`,
                                }}
                              />
                            )}
                          </div>

                          <input
                            id="pitch-tuning-slider"
                            type="range"
                            min={-4}
                            max={4}
                            step={0.5}
                            value={pitchShift}
                            onChange={(e) => {
                              const nextPitch = parseFloat(e.target.value);
                              ensureAnalyser();
                              setPitchShift(nextPitch);
                            }}
                            aria-label="Vocal pitch tuning in semitones"
                            aria-valuemin={-4}
                            aria-valuemax={4}
                            aria-valuenow={pitchShift}
                            aria-valuetext={`${pitchShift > 0 ? '+' : ''}${pitchShift.toFixed(1)} semitones`}
                            className="relative z-10 w-full h-5 bg-transparent appearance-none cursor-pointer accent-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60 rounded"
                          />
                        </div>

                        {/* Quick-snap semitone scale markers */}
                        <div className="flex items-center justify-between px-0.5 text-[10px] font-mono tabular-nums text-slate-500">
                          {[-4, -2, 0, 2, 4].map((mark) => (
                            <button
                              key={mark}
                              type="button"
                              onClick={() => {
                                ensureAnalyser();
                                setPitchShift(mark);
                              }}
                              className={`px-1 rounded transition-colors ${
                                pitchShift === mark
                                  ? 'text-amber-400 font-semibold'
                                  : 'hover:text-slate-300'
                              }`}
                              title={`Set pitch to ${mark > 0 ? `+${mark}` : mark} semitones`}
                            >
                              {mark > 0 ? `+${mark}` : mark}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setPitchShift(0)}
                        disabled={pitchShift === 0}
                        className="self-end sm:self-center shrink-0 text-[11px] font-medium px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-35 disabled:hover:text-slate-300 disabled:hover:border-slate-800 transition-colors flex items-center gap-1"
                        title="Reset pitch to natural (0.0 st)"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset</span>
                      </button>
                    </div>

                    {/* Master Audio Normalization Strip */}
                    <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            ensureAnalyser();
                            setNormalizationEnabled((prev) => !prev);
                          }}
                          aria-pressed={normalizationEnabled}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors flex items-center gap-1.5 ${
                            normalizationEnabled
                              ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                          }`}
                          title="Toggle Web Audio Master Normalization for consistent loudness across WAV clips and browser speech fallback"
                        >
                          <Gauge className="w-3.5 h-3.5" />
                          <span>Normalize</span>
                          <span className="font-mono text-[10px] opacity-80">
                            {normalizationEnabled ? 'ON' : 'OFF'}
                          </span>
                        </button>

                        {normalizationEnabled && (
                          <div
                            className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 p-0.5 rounded-lg"
                            role="group"
                            aria-label="Loudness target preset"
                          >
                            {(['gentle', 'broadcast', 'punchy'] as NormalizationPreset[]).map(
                              (presetKey) => {
                                const cfg = NORMALIZATION_PRESETS[presetKey];
                                return (
                                  <button
                                    key={presetKey}
                                    type="button"
                                    onClick={() => {
                                      ensureAnalyser();
                                      setNormalizationPreset(presetKey);
                                    }}
                                    className={`px-2 py-1 rounded text-[10px] font-mono transition-colors ${
                                      normalizationPreset === presetKey
                                        ? 'bg-slate-800 text-amber-400 font-semibold'
                                        : 'text-slate-400 hover:text-slate-200'
                                    }`}
                                    title={cfg.description}
                                  >
                                    {cfg.targetDb} dB
                                  </button>
                                );
                              }
                            )}
                          </div>
                        )}
                      </div>

                      {/* Clean unboxed loudness telemetry */}
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                        {!normalizationEnabled ? (
                          <span className="text-slate-500 font-sans">Bypassed · Raw clip volume</span>
                        ) : activeIsFallbackForNorm ? (
                          <>
                            <span className="text-blue-400">Fallback Matched</span>
                            <span className="text-slate-700" aria-hidden="true">·</span>
                            <span className="text-slate-300">
                              {Math.round(
                                NORMALIZATION_PRESETS[normalizationPreset].fallbackSpeechScale * 100
                              )}% level
                            </span>
                          </>
                        ) : activeSegmentLoudness ? (
                          <>
                            <span className="text-slate-400">
                              Trim{' '}
                              <span className="text-emerald-400 font-semibold">
                                {activeSegmentLoudness.gainDb >= 0
                                  ? `+${activeSegmentLoudness.gainDb.toFixed(1)}`
                                  : activeSegmentLoudness.gainDb.toFixed(1)}{' '}
                                dB
                              </span>
                            </span>
                            <span className="text-slate-700" aria-hidden="true">·</span>
                            <span className="text-slate-400">
                              Target{' '}
                              <span className="text-slate-200">
                                {NORMALIZATION_PRESETS[normalizationPreset].targetDb} dBFS
                              </span>
                            </span>
                            {isPlaying && liveReductionDb < -0.2 && (
                              <>
                                <span className="text-slate-700" aria-hidden="true">·</span>
                                <span className="text-amber-400">
                                  GR {liveReductionDb.toFixed(1)} dB
                                </span>
                              </>
                            )}
                          </>
                        ) : (
                          <span className="text-slate-500">
                            Target {NORMALIZATION_PRESETS[normalizationPreset].targetDb} dBFS
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <audio
              ref={audioRef}
              className="hidden"
              onEnded={handleAudioEnded}
              onTimeUpdate={handleTimeUpdate}
              onLoadedMetadata={handleTimeUpdate}
            />
          </div>

          {/* Right Column: Historical Sessions */}
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-400" />
                <h2 className="font-semibold text-xs text-white uppercase tracking-wider">
                  Session History
                </h2>
              </div>
              {history.length > 0 && (
                <button
                  onClick={() => {
                    history.forEach(item => URL.revokeObjectURL(item.audioUrl));
                    setHistory([]);
                  }}
                  className="text-slate-500 hover:text-rose-400 transition-colors"
                  title="Clear Session History"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="space-y-2.5 max-h-[560px] overflow-y-auto pr-1">
              <AnimatePresence initial={false}>
                {history.length === 0 ? (
                  <div className="text-center py-12 border border-dashed border-slate-800 rounded-2xl p-4">
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Completed audio sessions will be saved here for instant replay and download.
                    </p>
                  </div>
                ) : (
                  history.map((item) => (
                    <motion.div
                      key={item.id}
                      initial={{ opacity: 0, y: 5 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="bg-slate-900/80 p-3.5 rounded-xl border border-slate-800 hover:border-slate-700 transition-all space-y-2.5"
                    >
                      <p className="text-xs text-slate-300 line-clamp-2 leading-relaxed">
                        {item.text}
                      </p>
                      
                      <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => handlePlayPauseHistory(item)}
                            className={`p-1.5 rounded-lg transition-colors ${
                              playingHistoryId === item.id
                                ? 'bg-amber-500 text-slate-950 font-bold'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                            }`}
                            title="Play / Pause Stitched Session"
                          >
                            {playingHistoryId === item.id ? (
                              <Pause className="w-3.5 h-3.5 fill-current" />
                            ) : (
                              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                            )}
                          </button>
                          <button
                            onClick={() => downloadAudio(item.audioUrl, `Burmese_Full_${item.timestamp}`)}
                            className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg transition-colors"
                            title="Download WAV"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          {item.subtitleSegments && item.subtitleSegments.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setSubtitleModalTarget({ type: 'history', item })}
                              className="p-1.5 bg-slate-800 hover:bg-slate-700 text-amber-400 rounded-lg transition-colors"
                              title="Export SRT / VTT Subtitles"
                            >
                              <Captions className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>

                        <div className="text-right text-[10px] text-slate-500 font-mono">
                          <span>{item.voice}</span>
                          <span className="mx-1">·</span>
                          <span>{new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                      </div>
                    </motion.div>
                  ))
                )}
              </AnimatePresence>
            </div>
          </div>

        </main>
      </div>

      {/* Subtitle Export Modal (SRT & WebVTT) */}
      <SubtitleExportModal
        isOpen={subtitleModalTarget !== null}
        onClose={() => setSubtitleModalTarget(null)}
        segments={
          subtitleModalTarget?.type === 'history'
            ? subtitleModalTarget.item.subtitleSegments ?? []
            : chunks.map((c) => ({
                index: c.index,
                text: c.text,
                durationSec:
                  c.durationSec ??
                  (pcmDataMapRef.current[c.index]
                    ? getPcmDurationSeconds(pcmDataMapRef.current[c.index])
                    : undefined),
                isFallback: c.isFallback || engineMode === 'browser-offline',
              }))
        }
        voiceName={
          subtitleModalTarget?.type === 'history'
            ? subtitleModalTarget.item.voice
            : effectiveVoiceId
        }
        playbackSpeed={
          subtitleModalTarget?.type === 'history' ? 1.0 : playbackSpeed
        }
        isPrefetching={
          subtitleModalTarget?.type === 'active' ? isPrefetching : false
        }
        sessionTitle={
          subtitleModalTarget?.type === 'history'
            ? subtitleModalTarget.item.text
            : undefined
        }
      />

      {/* Multi-Track Episode Mastering Modal */}
      <EpisodeMasteringModal
        isOpen={showMastering}
        onClose={() => setShowMastering(false)}
        studioCandidates={studioStemCandidates}
      />
    </div>
  );
}