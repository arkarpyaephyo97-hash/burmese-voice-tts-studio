/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface VoicePreset {
  id: string;
  name: string;
  descriptor: string;
  useCase: string;
  defaultStyle: string;
  category: string;
}

export interface VoiceCategoryGroup {
  category: string;
  voices: VoicePreset[];
}

export const VOICE_CATALOG: VoiceCategoryGroup[] = [
  {
    category: 'Firm & Authoritative',
    voices: [
      {
        id: 'Kore',
        name: 'Kore',
        descriptor: 'Firm',
        useCase: 'News & Formal Essays',
        defaultStyle: 'firm, poised, and authoritative narration',
        category: 'Firm & Authoritative',
      },
      {
        id: 'Orus',
        name: 'Orus',
        descriptor: 'Firm',
        useCase: 'Announcements & Policy',
        defaultStyle: 'clear, decisive, and formal announcement tone',
        category: 'Firm & Authoritative',
      },
      {
        id: 'Alnilam',
        name: 'Alnilam',
        descriptor: 'Firm',
        useCase: 'Technical Briefings',
        defaultStyle: 'confident, structured, and precise briefing',
        category: 'Firm & Authoritative',
      },
    ],
  },
  {
    category: 'Informative & Knowledgeable',
    voices: [
      {
        id: 'Charon',
        name: 'Charon',
        descriptor: 'Informative',
        useCase: 'Documentaries & History',
        defaultStyle: 'informative and measured',
        category: 'Informative & Knowledgeable',
      },
      {
        id: 'Rasalgethi',
        name: 'Rasalgethi',
        descriptor: 'Informative',
        useCase: 'Analytical Reports',
        defaultStyle: 'objective, articulate, and analytical delivery',
        category: 'Informative & Knowledgeable',
      },
      {
        id: 'Sadaltager',
        name: 'Sadaltager',
        descriptor: 'Knowledgeable',
        useCase: 'Educational Lectures',
        defaultStyle: 'knowledgeable, patient, and instructive',
        category: 'Informative & Knowledgeable',
      },
    ],
  },
  {
    category: 'Clear & Even',
    voices: [
      {
        id: 'Iapetus',
        name: 'Iapetus',
        descriptor: 'Clear',
        useCase: 'Language Learning & Drills',
        defaultStyle: 'crisp, clear, and well-paced',
        category: 'Clear & Even',
      },
      {
        id: 'Erinome',
        name: 'Erinome',
        descriptor: 'Clear',
        useCase: 'Article Read-Aloud',
        defaultStyle: 'clean, steady, and natural article reading',
        category: 'Clear & Even',
      },
      {
        id: 'Schedar',
        name: 'Schedar',
        descriptor: 'Even',
        useCase: 'Long-Form Listening',
        defaultStyle: 'even-keeled, balanced, and effortless narration',
        category: 'Clear & Even',
      },
    ],
  },
  {
    category: 'Warm, Gentle & Mature',
    voices: [
      {
        id: 'Sulafat',
        name: 'Sulafat',
        descriptor: 'Warm',
        useCase: 'Storytelling & Essays',
        defaultStyle: 'warm and engaging',
        category: 'Warm, Gentle & Mature',
      },
      {
        id: 'Gacrux',
        name: 'Gacrux',
        descriptor: 'Mature',
        useCase: 'Historical Novels & Lore',
        defaultStyle: 'mature, grounded, and resonant storytelling',
        category: 'Warm, Gentle & Mature',
      },
      {
        id: 'Vindemiatrix',
        name: 'Vindemiatrix',
        descriptor: 'Gentle',
        useCase: 'Poetry & Mindful Readings',
        defaultStyle: 'gentle, unhurried, and contemplative',
        category: 'Warm, Gentle & Mature',
      },
      {
        id: 'Achernar',
        name: 'Achernar',
        descriptor: 'Soft',
        useCase: 'Quiet Narration',
        defaultStyle: 'soft, calm, and soothing narration',
        category: 'Warm, Gentle & Mature',
      },
    ],
  },
  {
    category: 'Friendly, Casual & Easy-Going',
    voices: [
      {
        id: 'Achird',
        name: 'Achird',
        descriptor: 'Friendly',
        useCase: 'Guides & Tutorials',
        defaultStyle: 'friendly, helpful, and approachable guide',
        category: 'Friendly, Casual & Easy-Going',
      },
      {
        id: 'Zubenelgenubi',
        name: 'Zubenelgenubi',
        descriptor: 'Casual',
        useCase: 'Casual Commentary',
        defaultStyle: 'relaxed, conversational, and natural commentary',
        category: 'Friendly, Casual & Easy-Going',
      },
      {
        id: 'Callirrhoe',
        name: 'Callirrhoe',
        descriptor: 'Easy-going',
        useCase: 'Lifestyle & Blogs',
        defaultStyle: 'easy-going, warm, and personable',
        category: 'Friendly, Casual & Easy-Going',
      },
      {
        id: 'Umbriel',
        name: 'Umbriel',
        descriptor: 'Easy-going',
        useCase: 'Everyday Read-Aloud',
        defaultStyle: 'comfortable, smooth, and everyday read-aloud',
        category: 'Friendly, Casual & Easy-Going',
      },
    ],
  },
  {
    category: 'Bright, Upbeat & Lively',
    voices: [
      {
        id: 'Zephyr',
        name: 'Zephyr',
        descriptor: 'Bright',
        useCase: 'Intros & Highlights',
        defaultStyle: 'bright, crisp, and welcoming intro',
        category: 'Bright, Upbeat & Lively',
      },
      {
        id: 'Puck',
        name: 'Puck',
        descriptor: 'Upbeat',
        useCase: 'Dynamic Scripts',
        defaultStyle: 'upbeat, expressive, and dynamic pacing',
        category: 'Bright, Upbeat & Lively',
      },
      {
        id: 'Autonoe',
        name: 'Autonoe',
        descriptor: 'Bright',
        useCase: 'Explainers',
        defaultStyle: 'bright, curious, and engaging explainer',
        category: 'Bright, Upbeat & Lively',
      },
      {
        id: 'Laomedeia',
        name: 'Laomedeia',
        descriptor: 'Upbeat',
        useCase: 'Promotional Copy',
        defaultStyle: 'upbeat, persuasive, and polished promo read',
        category: 'Bright, Upbeat & Lively',
      },
      {
        id: 'Sadachbia',
        name: 'Sadachbia',
        descriptor: 'Lively',
        useCase: 'Entertainment & Culture',
        defaultStyle: 'lively, animated, and culturally vivid',
        category: 'Bright, Upbeat & Lively',
      },
      {
        id: 'Leda',
        name: 'Leda',
        descriptor: 'Youthful',
        useCase: 'Youth & Modern Topics',
        defaultStyle: 'youthful, fresh, and conversational',
        category: 'Bright, Upbeat & Lively',
      },
      {
        id: 'Aoede',
        name: 'Aoede',
        descriptor: 'Breezy',
        useCase: 'Light Commentary',
        defaultStyle: 'breezy, articulate, and effortless commentary',
        category: 'Bright, Upbeat & Lively',
      },
    ],
  },
  {
    category: 'Textured & Expressive',
    voices: [
      {
        id: 'Fenrir',
        name: 'Fenrir',
        descriptor: 'Excitable',
        useCase: 'High-Energy Moments',
        defaultStyle: 'high-energy, intense, and dramatic delivery',
        category: 'Textured & Expressive',
      },
      {
        id: 'Enceladus',
        name: 'Enceladus',
        descriptor: 'Breathy',
        useCase: 'Intimate / Dramatic Lines',
        defaultStyle: 'intimate, breathy, and cinematically dramatic',
        category: 'Textured & Expressive',
      },
      {
        id: 'Algieba',
        name: 'Algieba',
        descriptor: 'Smooth',
        useCase: 'Late-Night Radio / Velvet',
        defaultStyle: 'smooth, velvety, late-night radio host',
        category: 'Textured & Expressive',
      },
      {
        id: 'Despina',
        name: 'Despina',
        descriptor: 'Smooth',
        useCase: 'Fluid Storytelling',
        defaultStyle: 'smooth, fluid, and expressive narration',
        category: 'Textured & Expressive',
      },
      {
        id: 'Algenib',
        name: 'Algenib',
        descriptor: 'Gravelly',
        useCase: 'Gritty Characters & Noir',
        defaultStyle: 'gravelly, gritty, and atmospheric noir narration',
        category: 'Textured & Expressive',
      },
      {
        id: 'Pulcherrima',
        name: 'Pulcherrima',
        descriptor: 'Forward',
        useCase: 'Bold Presentations',
        defaultStyle: 'bold, forward, and commanding presentation',
        category: 'Textured & Expressive',
      },
    ],
  },
];

export const ALL_VOICE_PRESETS: VoicePreset[] = VOICE_CATALOG.flatMap((g) => g.voices);

export const FEATURED_VOICE_IDS: readonly string[] = [
  'Kore',
  'Charon',
  'Iapetus',
  'Sulafat',
  'Puck',
  'Fenrir',
];

export function findVoicePreset(voiceId: string): VoicePreset | undefined {
  const target = voiceId.trim().toLowerCase();
  return ALL_VOICE_PRESETS.find((v) => v.id.toLowerCase() === target);
}
