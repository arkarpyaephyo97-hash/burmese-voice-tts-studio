/**
 * Custom Lexicon dictionary storage and single-pass longest-match phonetic transformer
 * for improving Burmese TTS pronunciation of rare words, Pali loanwords, sandhi compounds, and English terms.
 */

export interface LexiconEntry {
  id: string;
  term: string;
  phonetic: string;
  notes?: string;
  enabled: boolean;
  createdAt: number;
}

export interface LexiconMatchSummary {
  term: string;
  phonetic: string;
  count: number;
}

export interface LexiconTransformResult {
  transformedText: string;
  appliedMatches: LexiconMatchSummary[];
  totalReplacements: number;
}

const STORAGE_KEY = 'burmese_voice_custom_lexicon_v1';
const SEED_VERSION_KEY = 'burmese_voice_custom_lexicon_seed_version';
const CURRENT_SEED_VERSION = 'v4';

/**
 * Curated starter entries for Pali-derived stacked consonants, Burmese intervocalic voicing sandhi,
 * minor-syllable reduction, and English tech acronyms in Burmese prose.
 */
export const BURMESE_PRESET_ENTRIES: Omit<LexiconEntry, 'id' | 'createdAt'>[] = [
  // Pali stacked consonants & classical loanwords
  {
    term: 'ဥက္ကဋ္ဌ',
    phonetic: 'အုတ်ကထ',
    notes: 'Chairperson (Pali stacked consonants)',
    enabled: true,
  },
  {
    term: 'သက္ကရာဇ်',
    phonetic: 'သက်ကရစ်',
    notes: 'Calendar era / year',
    enabled: true,
  },
  {
    term: 'ဣန္ဒြေ',
    phonetic: 'အိန်ဒြေ',
    notes: 'Composure / dignity',
    enabled: true,
  },
  {
    term: 'ပဋိပက္ခ',
    phonetic: 'ပတိပက်ခ',
    notes: 'Conflict / dispute',
    enabled: true,
  },
  {
    term: 'တက္ကသိုလ်',
    phonetic: 'တက်ကသိုလ်',
    notes: 'University',
    enabled: true,
  },
  {
    term: 'သန္နိဋ္ဌာန်',
    phonetic: 'သန်နိတ်ဌာန်',
    notes: 'Resolution / determination (Pali stacked)',
    enabled: true,
  },
  {
    term: 'မိစ္ဆာ',
    phonetic: 'မိတ်ဆာ',
    notes: 'False / evil (Pali stacked)',
    enabled: true,
  },
  {
    term: 'ပစ္စည်း',
    phonetic: 'ပျစ်စည်း',
    notes: 'Object / item',
    enabled: true,
  },

  // Workbench-verified Burmese Sandhi & Minor-Syllable Reduction Presets
  {
    term: 'နားရွက်',
    phonetic: 'နရွက်',
    notes: 'Minor-syllable schwa reduction (/ná.jwɛʔ/ -> /nə.jwɛʔ/, UCSY-SC1)',
    enabled: true,
  },
  {
    term: 'သတင်းစာ',
    phonetic: 'သဒင်းဇာ',
    notes: 'Intervocalic sibilant & alveolar voicing sandhi (/θə.dɪ́̃.zà/)',
    enabled: true,
  },
  {
    term: 'စာကြည့်တိုက်',
    phonetic: 'စာဂျည့်ဒိုက်',
    notes: 'Compound palatal & alveolar voicing sandhi (/sà.dʑḭ.daɪʔ/)',
    enabled: true,
  },
  {
    term: 'စာကြည့်',
    phonetic: 'စာဂျည့်',
    notes: 'Palatalized velar voicing sandhi (/sà.dʑḭ/)',
    enabled: true,
  },
  {
    term: 'မီးဖို',
    phonetic: 'မီးဗို',
    notes: 'Aspirated bilabial de-aspiration & voicing sandhi (/mí.bò/)',
    enabled: true,
  },
  {
    term: 'ရေကန်',
    phonetic: 'ရေဂန်',
    notes: 'Intervocalic velar voicing sandhi (/jè.gɐ̃̀/)',
    enabled: true,
  },
  {
    term: 'စားသောက်',
    phonetic: 'စားသောက်',
    notes: 'Dental fricative sandhi marker (/sá.ðaʊʔ/)',
    enabled: false,
  },
  {
    term: 'အမေ့စကား',
    phonetic: 'အမေ့ဇဂါး',
    notes: 'Possessor creaky tone + weak-syllable voicing (/ʔə.mḛ.zə.gá/)',
    enabled: true,
  },
  {
    term: 'ကလိုရင်း',
    phonetic: 'ကလိုရင်း',
    notes: 'Foreign onset cluster minor-syllable reduction (/kə.lò.jɪ́̃/)',
    enabled: true,
  },

  // Common English tech acronyms
  {
    term: 'AI',
    phonetic: 'အေအိုင်',
    notes: 'English tech acronym in Burmese prose',
    enabled: true,
  },
];

/**
 * User-supplied pronunciation lexicon pack (THE ROOTED ARCHIVE / Drill & Burmese presets).
 */
export const DEFAULT_CUSTOM_LEXICON_ENTRIES: Omit<LexiconEntry, 'id' | 'createdAt'>[] = [
  { term: 'THE ROOTED ARCHIVE', phonetic: 'သည် ရူးတက်ဒ် အာခိုက်ဗ်', notes: 'Channel brand title', enabled: true },
  { term: 'Drill', phonetic: 'ဒရီးလ်', notes: 'Subgenre name', enabled: true },
  { term: 'BPM', phonetic: 'ဘီပီအမ်', notes: 'Beats per minute', enabled: true },
  { term: '808 Bass', phonetic: 'အိတ် အို အိတ် ဘေ့စ်', notes: 'Sub-bass drum/synth', enabled: true },
  { term: '808 Beat', phonetic: 'အိတ် အို အိတ် ဘိ', notes: '808 rhythm pattern', enabled: true },
  { term: 'Gliding 808 Bass', phonetic: 'ဂလိုက်ဒင်း အိတ် အို အိတ် ဘေ့စ်', notes: 'UK drill pitch-bent 808', enabled: true },
  { term: 'Sub-bass', phonetic: 'ဆပ်ဘ် ဘေ့စ်', notes: 'Low-frequency bass', enabled: true },
  { term: 'Mainstream', phonetic: 'မိန်းစထရင်းမ်', notes: 'Commercial music market', enabled: true },
  { term: 'South Side', phonetic: 'ဆောက်သ် ဆိုက်ဒ်', notes: 'Chicago neighborhood', enabled: true },
  { term: 'West Side', phonetic: 'ဝက်စ် ဆိုက်ဒ်', notes: 'Chicago neighborhood', enabled: true },
  { term: 'Sets', phonetic: 'ဆက်စ်', notes: 'Chicago neighborhood cliques', enabled: true },
  { term: 'Pac Man', phonetic: 'ပက်ခ် မန်း', notes: 'Early Chicago drill pioneer', enabled: true },
  { term: 'King Louie', phonetic: 'ကင်း လူဝီ', notes: 'Chicago drill pioneer', enabled: true },
  { term: 'Lep Bogus Boys', phonetic: 'လက်ပ် ဘိုးဂတ်စ် ဘွိုင်းစ်', notes: 'Chicago rap duo', enabled: true },
  { term: 'Young Chop', phonetic: 'ယန်း ချော့ပ်', notes: 'Chicago drill producer', enabled: true },
  { term: 'Sonic Blueprint', phonetic: 'ဆောနစ် ဘလူးပရင့်', notes: 'Audio architecture', enabled: true },
  { term: 'FL Studio', phonetic: 'အက်ဖ်အယ်လ် စတူဒီယို', notes: 'DAW software', enabled: true },
  { term: 'Trap', phonetic: 'ထရက်ပ်', notes: 'Atlanta hip-hop subgenre', enabled: true },
  { term: 'Orchestral Brass', phonetic: 'အော်ခက်စထရယ် ဘရပ်စ်', notes: 'Synthesized horn hits', enabled: true },
  { term: 'Chief Keef', phonetic: 'ချိဖ် ကိဖ်', notes: 'Chicago drill icon', enabled: true },
  { term: "I Don't Like", phonetic: 'အိုင် ဒုန့် လိုက်ခ်', notes: '2012 Chief Keef single', enabled: true },
  { term: 'Love Sosa', phonetic: 'လပ်ဗ် ဆိုဆာ', notes: '2012 Chief Keef single', enabled: true },
  { term: 'Kanye West', phonetic: 'ကန်ယေး ဝက်စ်', notes: 'Producer/artist', enabled: true },
  { term: 'Remix', phonetic: 'ရီမစ်ခ်', notes: 'Track rework', enabled: true },
  { term: 'Lil Durk', phonetic: 'လေးလ် ဒါ့ခ်', notes: 'Chicago artist', enabled: true },
  { term: 'Fredo Santana', phonetic: 'ဖရက်ဒို ဆန်တာနာ', notes: 'Chicago artist', enabled: true },
  { term: 'Lil Reese', phonetic: 'လေးလ် ရိစ်', notes: 'Chicago artist', enabled: true },
  { term: 'Deadpan Delivery', phonetic: 'ဒက်ဒ်ပန် ဒီလစ်ဗာရီ', notes: 'Flat vocal cadence', enabled: true },
  { term: 'Hook', phonetic: 'ဟွတ်ခ်', notes: 'Chorus/refrain', enabled: true },
  { term: 'Mutation', phonetic: 'မြူတေးရှင်း', notes: 'Subgenre evolution', enabled: true },
  { term: 'Brixton', phonetic: 'ဘရစ်ခ်စတန်', notes: 'South London district', enabled: true },
  { term: 'Kennington', phonetic: 'ကန်နင်တန်', notes: 'South London district', enabled: true },
  { term: 'Harlem Spartans', phonetic: 'ဟာလမ် စပါတန်စ်', notes: 'Kennington drill collective', enabled: true },
  { term: 'Grime', phonetic: 'ဂရိုင်းမ်', notes: 'UK electronic rap genre', enabled: true },
  { term: 'UK Garage', phonetic: 'ယူကေ ဂါးရေ့ချ်', notes: 'UK rhythm heritage', enabled: true },
  { term: 'M1OnTheBeat', phonetic: 'အမ်ဝမ်း အွန် သည် ဘိ', notes: 'UK drill producer', enabled: true },
  { term: 'MKThePlug', phonetic: 'အမ်ကေ သည် ပလပ်ဂ်', notes: 'UK drill producer', enabled: true },
  { term: 'Snare', phonetic: 'စနဲယား', notes: 'Snare drum', enabled: true },
  { term: 'Syncopated Snares', phonetic: 'ဆင်ကိုပေးတက် စနဲယားစ်', notes: 'Off-beat snare pattern', enabled: true },
  { term: 'Headie One', phonetic: 'ဟက်ဒီ ဝမ်း', notes: 'UK drill pioneer', enabled: true },
  { term: 'Digga D', phonetic: 'ဒစ်ဂါ ဒီ', notes: 'West London drill artist', enabled: true },
  { term: 'Pop', phonetic: 'ပေါ့ပ်', notes: 'Pop music charts', enabled: true },
  { term: 'Central Cee', phonetic: 'ဆန်ထရယ် စီး', notes: 'UK chart-topping drill artist', enabled: true },
  { term: 'Brooklyn', phonetic: 'ဘရွတ်ကလင်း', notes: 'NYC borough', enabled: true },
  { term: 'Pop Smoke', phonetic: 'ပေါ့ပ် စမုတ်ခ်', notes: 'Brooklyn drill pioneer', enabled: true },
  { term: '808Melo', phonetic: 'အိတ် အို အိတ် မယ်လို', notes: 'London-Brooklyn producer', enabled: true },
  { term: 'UK Drill Beat', phonetic: 'ယူကေ ဒရီးလ် ဘိ', notes: 'Instrumental style', enabled: true },
  { term: 'Welcome to the Party', phonetic: 'ဝဲလ်ကမ်း တူး သည် ပါတီ', notes: '2019 Pop Smoke breakout hit', enabled: true },
  { term: 'Fivio Foreign', phonetic: 'ဖိုင်းဗီးယိုး ဖော်ရိန်း', notes: 'Brooklyn drill artist', enabled: true },
  { term: 'Brooklyn Drill', phonetic: 'ဘရွတ်ကလင်း ဒရီးလ်', notes: 'NY drill sub-movement', enabled: true },
  { term: 'Bronx', phonetic: 'ဘရွန့်ခ်', notes: 'NYC borough', enabled: true },
  { term: 'Sample Drill', phonetic: 'ဆမ်ပယ်လ် ဒရီးလ်', notes: 'Sample-heavy NY drill style', enabled: true },
  { term: 'R&B', phonetic: 'အာရ် အန် ဘီ', notes: 'Rhythm and Blues', enabled: true },
  { term: 'ONEFOUR', phonetic: 'ဝမ်းဖိုး', notes: 'Australian drill group', enabled: true },
  { term: 'Kumasi', phonetic: 'ကူမာစီ', notes: 'City in Ghana', enabled: true },
  { term: 'Asakaa Boys', phonetic: 'အာဆာကာ ဘွိုင်းစ်', notes: 'Ghanaian drill collective', enabled: true },
  { term: 'Paradox', phonetic: 'ပါရာဒေါ့ခ်', notes: 'Contradiction', enabled: true },
  { term: 'YouTube', phonetic: 'ယူကျုဘ်', notes: 'Video platform', enabled: true },
  { term: 'TikTok', phonetic: 'တစ်ခ်တော့ခ်', notes: 'Short-form video platform', enabled: true },
  { term: 'Social Media', phonetic: 'ဆိုရှယ် မီဒီယာ', notes: 'Online platforms', enabled: true },
  { term: 'Authenticity', phonetic: 'အော်သန်တစ်စတီ', notes: 'Perceived realness', enabled: true },
  { term: 'Comment', phonetic: 'ကွန်မန့်', notes: 'Viewer feedback section', enabled: true },
  { term: 'Episode 2', phonetic: 'အက်ပီဆုတ် တူး', notes: 'Next episode', enabled: true },
  { term: 'O-Block', phonetic: 'အို ဘလော့ခ်', notes: 'Parkway Gardens, Chicago', enabled: true },
  { term: '63rd Street', phonetic: 'ဆစ်ခ်စတီး သာ့ဒ် စထရိ', notes: 'Woodlawn / STL corridor', enabled: true },
  { term: 'Subscribe', phonetic: 'ဆပ်ဘ်စခရိုက်ဘ်', notes: 'Channel CTA', enabled: true },
  ...BURMESE_PRESET_ENTRIES,
];

/**
 * Strips invisible zero-width characters and applies Unicode NFC normalization.
 */
export function normalizeBurmeseText(text: string): string {
  return text.replace(/[\u200B-\u200D\uFEFF]/g, '').normalize('NFC');
}

/**
 * Parses a JSON string containing lexicon entries.
 * Supports both `{ term, phonetic, notes, enabled }` and `{ term, pronunciation, note, enabled }`.
 */
export function parseLexiconJson(
  rawJson: string
): Omit<LexiconEntry, 'id' | 'createdAt'>[] {
  const parsed = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) {
    throw new Error('Expected a JSON array of lexicon entries.');
  }

  const results: Omit<LexiconEntry, 'id' | 'createdAt'>[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rawTerm = typeof item.term === 'string' ? normalizeBurmeseText(item.term).trim() : '';
    const rawPhonetic =
      typeof item.phonetic === 'string'
        ? normalizeBurmeseText(item.phonetic).trim()
        : typeof item.pronunciation === 'string'
        ? normalizeBurmeseText(item.pronunciation).trim()
        : '';

    if (!rawTerm || !rawPhonetic) continue;

    const rawNotes =
      typeof item.notes === 'string'
        ? item.notes.trim()
        : typeof item.note === 'string'
        ? item.note.trim()
        : '';

    results.push({
      term: rawTerm,
      phonetic: rawPhonetic,
      notes: rawNotes || undefined,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
    });
  }

  return results;
}

function makeLexiconId(index: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `lex_${Date.now()}_${index}`;
}

export function loadLexiconEntries(): LexiconEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    let existing: LexiconEntry[] = [];

    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        existing = parsed
          .map((item, idx): LexiconEntry | null => {
            if (!item || typeof item !== 'object') return null;
            const term = typeof item.term === 'string' ? normalizeBurmeseText(item.term).trim() : '';
            const phonetic =
              typeof item.phonetic === 'string'
                ? normalizeBurmeseText(item.phonetic).trim()
                : typeof item.pronunciation === 'string'
                ? normalizeBurmeseText(item.pronunciation).trim()
                : '';
            if (!term || !phonetic) return null;
            return {
              id: typeof item.id === 'string' ? item.id : makeLexiconId(idx),
              term,
              phonetic,
              notes:
                typeof item.notes === 'string'
                  ? item.notes
                  : typeof item.note === 'string'
                  ? item.note
                  : undefined,
              enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
              createdAt:
                typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
            };
          })
          .filter((entry): entry is LexiconEntry => entry !== null);
      }
    }

    // Incremental versioned merge of bundled default lexicon pack without overwriting user edits
    const seededVersion = window.localStorage.getItem(SEED_VERSION_KEY);
    if (seededVersion !== CURRENT_SEED_VERSION) {
      const existingKeys = new Set(
        existing.map((e) => normalizeBurmeseText(e.term).trim().toLowerCase())
      );
      const now = Date.now();
      const additions: LexiconEntry[] = [];

      DEFAULT_CUSTOM_LEXICON_ENTRIES.forEach((item, idx) => {
        const key = normalizeBurmeseText(item.term).trim().toLowerCase();
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          additions.push({
            id: makeLexiconId(idx),
            term: normalizeBurmeseText(item.term),
            phonetic: normalizeBurmeseText(item.phonetic),
            notes: item.notes,
            enabled: item.enabled,
            createdAt: now - (DEFAULT_CUSTOM_LEXICON_ENTRIES.length - idx),
          });
        }
      });

      const merged = [...additions, ...existing];
      saveLexiconEntries(merged);
      window.localStorage.setItem(SEED_VERSION_KEY, CURRENT_SEED_VERSION);
      return merged;
    }

    return existing;
  } catch (err) {
    console.warn('Failed to load custom lexicon from localStorage:', err);
    return [];
  }
}

export function saveLexiconEntries(entries: LexiconEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch (err) {
    console.warn('Failed to save custom lexicon to localStorage:', err);
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiWordChar(ch: string): boolean {
  return /^[A-Za-z0-9_]$/.test(ch);
}

function isMyanmarChar(ch: string): boolean {
  return /^[\u1000-\u109F\uAA60-\uAA7F]$/.test(ch);
}

interface CompiledLexiconMatcher {
  regex: RegExp;
  lookup: Map<string, { term: string; phonetic: string }>;
}

const matcherCache = new WeakMap<LexiconEntry[], CompiledLexiconMatcher | null>();

function getCompiledMatcher(entries: LexiconEntry[]): CompiledLexiconMatcher | null {
  if (matcherCache.has(entries)) {
    return matcherCache.get(entries) ?? null;
  }

  const activeEntries = entries
    .filter((e) => e.enabled && e.term.trim().length > 0 && e.phonetic.trim().length > 0)
    .map((e) => ({
      termNorm: normalizeBurmeseText(e.term).trim(),
      phoneticNorm: normalizeBurmeseText(e.phonetic).trim(),
    }));

  if (activeEntries.length === 0) {
    matcherCache.set(entries, null);
    return null;
  }

  // Sort longest term first so phrases match before shorter substrings
  const sorted = [...activeEntries].sort(
    (a, b) => b.termNorm.length - a.termNorm.length
  );

  const lookup = new Map<string, { term: string; phonetic: string }>();
  const patterns: string[] = [];

  for (const entry of sorted) {
    const key = entry.termNorm.toLowerCase();
    if (lookup.has(key)) continue;

    lookup.set(key, {
      term: entry.termNorm,
      phonetic: entry.phoneticNorm,
    });

    const escaped = escapeRegExp(entry.termNorm);
    const firstChar = entry.termNorm[0] || '';
    const lastChar = entry.termNorm[entry.termNorm.length - 1] || '';

    // Prefix boundary: prevent partial ASCII word matches or splitting right after Myanmar virama (\u1039)
    let prefix = '';
    if (isAsciiWordChar(firstChar)) {
      prefix = '\\b';
    } else if (isMyanmarChar(firstChar)) {
      prefix = '(?<!\\u1039)';
    }

    // Suffix boundary: prevent partial ASCII word matches or breaking before Myanmar asat (\u103A) / virama (\u1039)
    let suffix = '';
    if (isAsciiWordChar(lastChar)) {
      suffix = '\\b';
    } else if (isMyanmarChar(lastChar)) {
      suffix = '(?![\\u103A\\u1039])';
    }

    patterns.push(`${prefix}${escaped}${suffix}`);
  }

  const compiled: CompiledLexiconMatcher | null =
    patterns.length > 0
      ? { regex: new RegExp(patterns.join('|'), 'giu'), lookup }
      : null;

  matcherCache.set(entries, compiled);
  return compiled;
}

/**
 * Applies enabled lexicon mappings to Burmese/mixed text in a single pass
 * using memoized longest-match-first ordering and Myanmar syllable-boundary guards.
 */
export function applyLexicon(
  inputText: string,
  entries: LexiconEntry[]
): LexiconTransformResult {
  const normalizedInput = normalizeBurmeseText(inputText);
  if (!normalizedInput || entries.length === 0) {
    return {
      transformedText: normalizedInput,
      appliedMatches: [],
      totalReplacements: 0,
    };
  }

  const compiled = getCompiledMatcher(entries);
  if (!compiled) {
    return {
      transformedText: normalizedInput,
      appliedMatches: [],
      totalReplacements: 0,
    };
  }

  // Reset stateful global regex index before execution
  compiled.regex.lastIndex = 0;

  const matchCounts = new Map<string, LexiconMatchSummary>();
  let totalReplacements = 0;

  const transformedText = normalizedInput.replace(compiled.regex, (matched) => {
    const direct = compiled.lookup.get(matched.toLowerCase());
    if (!direct) return matched;

    totalReplacements++;
    const existing = matchCounts.get(direct.term);
    if (existing) {
      existing.count += 1;
    } else {
      matchCounts.set(direct.term, {
        term: direct.term,
        phonetic: direct.phonetic,
        count: 1,
      });
    }
    return direct.phonetic;
  });

  return {
    transformedText,
    appliedMatches: Array.from(matchCounts.values()),
    totalReplacements,
  };
}