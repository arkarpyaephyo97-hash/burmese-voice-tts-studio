# Burmese Voice TTS Studio

A high-performance Burmese text-to-speech (TTS) web studio built with **React**, **TypeScript**, **Vite**, and **Express**, powered by **Google Gemini 3.8 Flash TTS**. It features parallel segment prefetching, persistent client-side audio caching, custom pronunciation rules, real-time audio controls, subtitle export, and multi-track WAV mastering.

---

## Key Features

- **Parallel Segment Prefetching** — Generates upcoming text segments concurrently to minimize playback wait times.
- **Persistent Audio Caching** — Stores generated audio locally via **IndexedDB** for instant replay without re-calling the API.
- **Custom Pronunciation Lexicon** — Define custom word/phrase replacements to refine Burmese pronunciation and pacing.
- **Real-Time Audio Controls** — Adjust playback speed, pitch, and loudness normalization directly in the browser.
- **Subtitle Export** — Generate and download synchronized **SRT** and **VTT** subtitle files alongside your audio.
- **Multi-Track WAV Mastering** — Stitch and export multi-segment voice tracks as a unified WAV master file.
- **Offline Browser Fallback** — Gracefully falls back to browser speech synthesis when offline or without API access.

---

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Web Audio API, IndexedDB
- **Backend:** Express (`server.ts`), TypeScript
- **AI / TTS:** Google Gemini 3.8 Flash TTS API (`gemini-3.8-flash-lite-tts` primary, `gemini-3.8-flash-tts` fallback)

---

## Getting Started

### Prerequisites

- **Node.js** (v18 or higher recommended)
- **npm** (or **Bun**, if you prefer)
- A **Google Gemini API key**

### Installation

1. **Clone the repository**
   ```bash
   git clone [https://github.com/arkarpyaephyo97-hash/burmese-voice-tts-studio.git](https://github.com/arkarpyaephyo97-hash/burmese-voice-tts-studio.git)
   cd burmese-voice-tts-studio
