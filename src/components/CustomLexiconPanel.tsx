import React, { useState, useMemo, useRef } from 'react';
import {
  BookA,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  Volume2,
  Loader2,
  Search,
  Download,
  Upload,
  Sparkles,
  ArrowRight,
  ClipboardPaste,
} from 'lucide-react';
import {
  LexiconEntry,
  DEFAULT_CUSTOM_LEXICON_ENTRIES,
  applyLexicon,
  parseLexiconJson,
} from '../utils/lexicon';

export interface CustomLexiconPanelProps {
  entries: LexiconEntry[];
  currentInputText: string;
  selectedVoice: string;
  previewingId: string | null;
  onAddEntry: (term: string, phonetic: string, notes?: string) => void;
  onUpdateEntry: (id: string, updates: Partial<Omit<LexiconEntry, 'id'>>) => void;
  onDeleteEntry: (id: string) => void;
  onBulkMergeEntries: (
    incoming: Omit<LexiconEntry, 'id' | 'createdAt'>[]
  ) => number;
  onPreviewPronunciation: (phoneticText: string, keyId: string) => void;
  onClose: () => void;
}

type FilterTab = 'all' | 'matching' | 'disabled';

export const CustomLexiconPanel: React.FC<CustomLexiconPanelProps> = ({
  entries,
  currentInputText,
  selectedVoice,
  previewingId,
  onAddEntry,
  onUpdateEntry,
  onDeleteEntry,
  onBulkMergeEntries,
  onPreviewPronunciation,
  onClose,
}) => {
  const [newTerm, setNewTerm] = useState('');
  const [newPhonetic, setNewPhonetic] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<FilterTab>('all');

  // Inline editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTerm, setEditTerm] = useState('');
  const [editPhonetic, setEditPhonetic] = useState('');
  const [editNotes, setEditNotes] = useState('');

  // Inline Paste JSON import state
  const [showPasteJson, setShowPasteJson] = useState(false);
  const [pasteJsonText, setPasteJsonText] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Determine which lexicon terms currently appear in the editor input text
  const matchingTermsSet = useMemo(() => {
    if (!currentInputText.trim() || entries.length === 0) return new Set<string>();
    const result = applyLexicon(
      currentInputText,
      entries.map((e) => ({ ...e, enabled: true }))
    );
    return new Set(result.appliedMatches.map((m) => m.term));
  }, [currentInputText, entries]);

  const enabledCount = useMemo(
    () => entries.filter((e) => e.enabled).length,
    [entries]
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filterTab === 'matching' && !matchingTermsSet.has(entry.term.trim().normalize('NFC'))) {
        return false;
      }
      if (filterTab === 'disabled' && entry.enabled) {
        return false;
      }
      if (!q) return true;
      return (
        entry.term.toLowerCase().includes(q) ||
        entry.phonetic.toLowerCase().includes(q) ||
        (entry.notes && entry.notes.toLowerCase().includes(q))
      );
    });
  }, [entries, filterTab, matchingTermsSet, searchQuery]);

  const flashStatus = (msg: string) => {
    setStatusMessage(msg);
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev === msg ? null : prev));
    }, 3200);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = newTerm.trim();
    const phonetic = newPhonetic.trim();
    const notes = newNotes.trim();

    if (!term || !phonetic) {
      setFormError('Enter both the written Burmese word and its phonetic pronunciation.');
      return;
    }

    const exists = entries.some(
      (item) => item.term.trim().normalize('NFC') === term.normalize('NFC')
    );
    if (exists) {
      setFormError(`"${term}" already exists in your lexicon. Edit the existing row below.`);
      return;
    }

    onAddEntry(term, phonetic, notes || undefined);
    setNewTerm('');
    setNewPhonetic('');
    setNewNotes('');
    setFormError(null);
    flashStatus(`Added mapping "${term}" → "${phonetic}"`);
  };

  const startEditing = (entry: LexiconEntry) => {
    setEditingId(entry.id);
    setEditTerm(entry.term);
    setEditPhonetic(entry.phonetic);
    setEditNotes(entry.notes || '');
  };

  const saveEdit = (id: string) => {
    const term = editTerm.trim();
    const phonetic = editPhonetic.trim();
    if (!term || !phonetic) return;

    onUpdateEntry(id, {
      term,
      phonetic,
      notes: editNotes.trim() || undefined,
    });
    setEditingId(null);
    flashStatus(`Updated "${term}"`);
  };

  const handleLoadPresets = () => {
    const added = onBulkMergeEntries(DEFAULT_CUSTOM_LEXICON_ENTRIES);
    if (added > 0) {
      flashStatus(`Added ${added} pronunciation preset${added === 1 ? '' : 's'}`);
    } else {
      flashStatus('All preset entries are already in your lexicon');
    }
  };

  const handleExportJson = () => {
    const payload = JSON.stringify(
      entries.map(({ term, phonetic, notes, enabled }) => ({
        term,
        phonetic,
        notes,
        enabled,
      })),
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `burmese-voice-lexicon-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const importFromRawJson = (rawText: string): boolean => {
    try {
      const valid = parseLexiconJson(rawText);
      if (valid.length === 0) {
        setFormError(
          'No valid mappings found. Each object needs "term" and "phonetic" (or "pronunciation").'
        );
        return false;
      }
      const added = onBulkMergeEntries(valid);
      setFormError(null);
      flashStatus(
        added > 0
          ? `Imported ${added} new mapping${added === 1 ? '' : 's'}`
          : 'All mappings from JSON are already in your lexicon'
      );
      return true;
    } catch {
      setFormError('Could not parse JSON. Please verify it is a valid JSON array.');
      return false;
    }
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      importFromRawJson(String(reader.result));
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsText(file);
  };

  const handlePasteJsonSubmit = () => {
    if (!pasteJsonText.trim()) return;
    if (importFromRawJson(pasteJsonText)) {
      setPasteJsonText('');
      setShowPasteJson(false);
    }
  };

  return (
    <div className="bg-slate-900/95 rounded-2xl p-5 border border-slate-800 space-y-5 shadow-xl">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <BookA className="w-4 h-4 text-amber-400" />
            <h3 className="font-semibold text-sm text-white tracking-tight">
              Custom Lexicon
            </h3>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {enabledCount} active / {entries.length} total
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Map rare Burmese words, Pali compounds, or acronyms to phonetic Burmese spelling before speech synthesis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadPresets}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-amber-400 hover:border-amber-500/50 hover:text-amber-300 transition-colors flex items-center gap-1.5"
            title="Merge common Pali-derived Burmese pronunciation fixes"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Burmese Presets</span>
          </button>

          <button
            type="button"
            onClick={() => setShowPasteJson((prev) => !prev)}
            className={`text-xs px-2.5 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 ${
              showPasteJson
                ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                : 'bg-slate-950 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
            }`}
            title="Paste a JSON array of lexicon mappings"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>Paste JSON</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 transition-colors flex items-center gap-1.5"
            title="Import JSON lexicon file"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportJson}
            className="hidden"
          />

          <button
            type="button"
            onClick={handleExportJson}
            disabled={entries.length === 0}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-35 transition-colors flex items-center gap-1.5"
            title="Export lexicon to JSON"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            aria-label="Close Custom Lexicon panel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Inline Paste JSON Box */}
      {showPasteJson && (
        <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              Paste JSON array (<span className="font-mono text-slate-400">term</span> +{' '}
              <span className="font-mono text-slate-400">phonetic</span> or{' '}
              <span className="font-mono text-slate-400">pronunciation</span>)
            </span>
            <button
              type="button"
              onClick={() => setShowPasteJson(false)}
              className="text-slate-500 hover:text-slate-200 transition-colors"
              aria-label="Close JSON paste box"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <textarea
            value={pasteJsonText}
            onChange={(e) => {
              setPasteJsonText(e.target.value);
              if (formError) setFormError(null);
            }}
            rows={4}
            placeholder='[{"term": "Drill", "pronunciation": "ဒရီးလ်", "note": "Subgenre name", "enabled": true}]'
            className="w-full p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-500/70 resize-y"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setPasteJsonText('');
                setShowPasteJson(false);
              }}
              className="px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:text-white bg-slate-900 border border-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handlePasteJsonSubmit}
              disabled={!pasteJsonText.trim()}
              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 transition-colors"
            >
              Merge JSON Entries
            </button>
          </div>
        </div>
      )}

      {/* Add New Mapping Form */}
      <form onSubmit={handleSubmit} className="space-y-2.5">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
          <div className="md:col-span-4 space-y-1">
            <label
              htmlFor="lexicon-term-input"
              className="text-[11px] font-medium text-slate-400 block"
            >
              Written Word / Term
            </label>
            <input
              id="lexicon-term-input"
              type="text"
              value={newTerm}
              onChange={(e) => {
                setNewTerm(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="e.g. ဥက္ကဋ္ဌ or AI"
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-amber-500/70"
            />
          </div>

          <div className="md:col-span-4 space-y-1">
            <label
              htmlFor="lexicon-phonetic-input"
              className="text-[11px] font-medium text-slate-400 block"
            >
              Phonetic Pronunciation
            </label>
            <div className="relative flex items-center">
              <input
                id="lexicon-phonetic-input"
                type="text"
                value={newPhonetic}
                onChange={(e) => {
                  setNewPhonetic(e.target.value);
                  if (formError) setFormError(null);
                }}
                placeholder="e.g. အုတ်ကထ"
                className="w-full pl-3 pr-9 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-amber-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-500/70"
              />
              <button
                type="button"
                disabled={!newPhonetic.trim() || previewingId === '__draft__'}
                onClick={() => onPreviewPronunciation(newPhonetic.trim(), '__draft__')}
                className="absolute right-1.5 p-1.5 rounded-md text-slate-400 hover:text-amber-400 hover:bg-slate-800 disabled:opacity-30 transition-colors"
                title={`Audition phonetic spelling with ${selectedVoice}`}
                aria-label="Test phonetic pronunciation"
              >
                {previewingId === '__draft__' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label
              htmlFor="lexicon-notes-input"
              className="text-[11px] font-medium text-slate-400 block"
            >
              Note (optional)
            </label>
            <input
              id="lexicon-notes-input"
              type="text"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Meaning / context"
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-500/70"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={!newTerm.trim() || !newPhonetic.trim()}
              className="w-full px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Add Rule</span>
            </button>
          </div>
        </div>

        {formError && (
          <p className="text-xs text-rose-400" role="alert">
            {formError}
          </p>
        )}
        {statusMessage && !formError && (
          <p className="text-xs text-emerald-400" role="status">
            {statusMessage}
          </p>
        )}
      </form>

      {/* Search & Filter Controls */}
      {entries.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter lexicon mappings..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-slate-700"
            />
          </div>

          <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 p-1 rounded-lg self-start sm:self-auto">
            {(
              [
                { id: 'all', label: `All (${entries.length})` },
                { id: 'matching', label: `In Script (${matchingTermsSet.size})` },
                {
                  id: 'disabled',
                  label: `Muted (${entries.length - enabledCount})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  filterTab === tab.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Lexicon Entries List */}
      {entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center space-y-3">
          <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
            No custom pronunciation rules yet. Add your own Burmese word-to-phonetic mappings above, or load starter Pali pronunciation fixes to try it immediately.
          </p>
          <button
            type="button"
            onClick={handleLoadPresets}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 text-xs font-semibold transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Load Burmese Pali Presets</span>
          </button>
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 p-5 text-center">
          <p className="text-xs text-slate-400">
            No lexicon entries match your current filter.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-xl bg-slate-950/60 max-h-[280px] overflow-y-auto">
          {filteredEntries.map((entry) => {
            const isEditing = editingId === entry.id;
            const isInScript = matchingTermsSet.has(entry.term.trim().normalize('NFC'));

            if (isEditing) {
              return (
                <div
                  key={entry.id}
                  className="p-2.5 flex flex-wrap items-center gap-2 bg-slate-900/90"
                >
                  <input
                    type="text"
                    value={editTerm}
                    onChange={(e) => setEditTerm(e.target.value)}
                    aria-label="Edit written term"
                    className="flex-1 min-w-[120px] px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-amber-500"
                  />
                  <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <input
                    type="text"
                    value={editPhonetic}
                    onChange={(e) => setEditPhonetic(e.target.value)}
                    aria-label="Edit phonetic pronunciation"
                    className="flex-1 min-w-[120px] px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-amber-300 focus:outline-none focus:border-amber-500"
                  />
                  <input
                    type="text"
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="Note"
                    aria-label="Edit note"
                    className="flex-1 min-w-[110px] px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-300 focus:outline-none focus:border-amber-500"
                  />
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => saveEdit(entry.id)}
                      className="p-1.5 rounded bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 transition-colors"
                      title="Save changes"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="p-1.5 rounded bg-slate-800 text-slate-400 hover:text-white transition-colors"
                      title="Cancel editing"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={entry.id}
                className={`px-3 py-2.5 flex items-center justify-between gap-3 transition-colors hover:bg-slate-900/70 ${
                  !entry.enabled ? 'opacity-50' : ''
                }`}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    checked={entry.enabled}
                    onChange={() =>
                      onUpdateEntry(entry.id, { enabled: !entry.enabled })
                    }
                    aria-label={`Toggle lexicon rule for ${entry.term}`}
                    className="w-3.5 h-3.5 rounded accent-amber-500 cursor-pointer shrink-0"
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <span className="font-medium text-white">
                        {entry.term}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                      <span className="font-medium text-amber-300">
                        {entry.phonetic}
                      </span>
                      {isInScript && entry.enabled && (
                        <>
                          <span className="text-slate-700" aria-hidden="true">·</span>
                          <span className="text-[11px] font-medium text-emerald-400">
                            Matches input
                          </span>
                        </>
                      )}
                    </div>
                    {entry.notes && (
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {entry.notes}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={previewingId === entry.id}
                    onClick={() => onPreviewPronunciation(entry.phonetic, entry.id)}
                    className="p-1.5 rounded-md text-slate-400 hover:text-amber-400 hover:bg-slate-800 transition-colors"
                    title={`Audition "${entry.phonetic}" with ${selectedVoice}`}
                  >
                    {previewingId === entry.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => startEditing(entry)}
                    className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                    title="Edit mapping"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteEntry(entry.id)}
                    className="p-1.5 rounded-md text-slate-500 hover:text-rose-400 hover:bg-slate-800 transition-colors"
                    title="Delete mapping"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
