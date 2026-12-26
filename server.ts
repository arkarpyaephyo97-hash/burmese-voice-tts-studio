import express from "express";
import http from "http";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Initialize GoogleGenAI pinned to v1beta for Gemini 3.8 Flash TTS Interactions API
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || "",
  apiVersion: "v1beta",
  httpOptions: {
    apiVersion: "v1beta",
  },
});

const PRIMARY_TTS_MODEL = "gemini-3.8-flash-lite-tts";
const FALLBACK_TTS_MODEL = "gemini-3.8-flash-tts";
const DEFAULT_NARRATION_STYLE = "calm and clear narration";
const MAX_TTS_CHARS = 3200;

// Track per-model rate-limit cooldowns (epoch ms) so exhausted models aren't repeatedly hammered
const modelCooldownUntil = new Map<string, { until: number; message: string }>();

/**
 * Formats Burmese/mixed transcript for Gemini 3.8 TTS:
 * - Strips invisible zero-width characters & normalizes NFC.
 * - Normalizes any `[short pause]` tags to Gemini `<short pause>` angle-bracket syntax.
 * - Injects `<short pause>` after internal Burmese sentence delimiters (။)
 *   while avoiding duplicate tags or trailing end-of-chunk dead air.
 */
function formatBurmeseTranscriptForTts(rawText: string): string {
  const cleaned = rawText
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .normalize("NFC")
    .trim()
    // Normalize any square-bracket pause tags to angle-bracket vocal cues
    .replace(/\[(short|medium|long)\s+pause\]/gi, "<$1 pause>");

  // Inject <short pause> after ။ when followed by more spoken content (not at end of chunk)
  const withPauses = cleaned.replace(
    /။(?!\s*<(?:short|medium|long)\s+pause>)(?=\s*\S)/g,
    "။ <short pause> "
  );

  return withPauses.replace(/[ \t]{2,}/g, " ").trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientServerError(status: number): boolean {
  return status === 500 || status === 502 || status === 503 || status === 504;
}

function parseRetryDelayMs(message: string): number | null {
  const match = message.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = match[3] ? Number(match[3]) : 0;
  const totalMs = Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
  return totalMs > 0 ? totalMs : null;
}

function isDailyOrLongQuotaExhausted(status: number, message: string): {
  isQuotaExhausted: boolean;
  cooldownMs: number;
} {
  if (status !== 429) {
    return { isQuotaExhausted: false, cooldownMs: 0 };
  }
  const parsedMs = parseRetryDelayMs(message);
  const mentionsDaily = /per day|daily|quota exceeded/i.test(message);
  if (mentionsDaily || (parsedMs !== null && parsedMs > 15_000)) {
    // Respect upstream retry delay; default to 6h for daily quota exhaustion without a delay
    const cooldownMs = parsedMs ?? (mentionsDaily ? 6 * 60 * 60 * 1000 : 15 * 60 * 1000);
    return { isQuotaExhausted: true, cooldownMs };
  }
  return { isQuotaExhausted: false, cooldownMs: 0 };
}

async function synthesizeWithModel(
  model: string,
  formattedText: string,
  resolvedVoice: string,
  resolvedStyle: string
): Promise<{ data: string; mimeType: string }> {
  const textBlock = resolvedStyle
    ? {
        type: "text" as const,
        text: formattedText,
        annotations: [
          {
            type: "speech_metadata" as const,
            style: resolvedStyle,
          },
        ],
      }
    : {
        type: "text" as const,
        text: formattedText,
      };

  const interaction = await audioAi.interactions.create({
    model,
    input: [textBlock],
    response_format: {
      type: "audio",
    },
    generation_config: {
      speech_config: [{ voice: resolvedVoice }],
    },
    store: false,
  });

  // Read base64 RIFF WAV audio directly from interaction.output_audio
  let outputAudio = interaction.output_audio;

  // Fallback check across model_output steps if convenience property is omitted
  if (!outputAudio?.data && Array.isArray(interaction.steps)) {
    for (let i = interaction.steps.length - 1; i >= 0; i--) {
      const step = interaction.steps[i];
      if (step.type === "model_output" && Array.isArray(step.content)) {
        const audioBlock = step.content.find(
          (c) => c.type === "audio" && "data" in c && typeof c.data === "string"
        );
        if (audioBlock && audioBlock.type === "audio" && audioBlock.data) {
          outputAudio = audioBlock;
          break;
        }
      }
    }
  }

  if (!outputAudio?.data) {
    throw new Error(`Model ${model} returned an empty audio payload`);
  }

  return {
    data: outputAudio.data,
    mimeType: outputAudio.mime_type || "audio/wav",
  };
}

app.use(express.json({ limit: "2mb" }));

// Health check endpoint
app.get("/api/health", (_req, res) => {
  const now = Date.now();
  const activeCooldowns: Record<string, number> = {};
  for (const [model, entry] of modelCooldownUntil.entries()) {
    if (entry.until > now) {
      activeCooldowns[model] = Math.ceil((entry.until - now) / 1000);
    }
  }

  res.json({
    ok: true,
    hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    primaryModel: PRIMARY_TTS_MODEL,
    fallbackModel: FALLBACK_TTS_MODEL,
    cooldownSeconds: activeCooldowns,
  });
});

// API endpoint for Text-to-Speech generation via Gemini 3.8 Flash Lite TTS Interactions API (v1beta)
app.post("/api/tts", async (req, res) => {
  const { text, voice, voiceId, style } = req.body ?? {};

  if (!process.env.GEMINI_API_KEY?.trim()) {
    return res.status(503).json({
      error: "GEMINI_API_KEY is not configured on the server.",
      code: "MISSING_API_KEY",
      model: PRIMARY_TTS_MODEL,
    });
  }

  if (typeof text !== "string" || !text.trim()) {
    return res.status(400).json({ error: "Text field is required" });
  }

  if (text.length > MAX_TTS_CHARS) {
    return res.status(400).json({
      error: `Segment exceeds maximum length of ${MAX_TTS_CHARS} characters.`,
      code: "SEGMENT_TOO_LONG",
    });
  }

  // Accept either prebuilt studio voice name (e.g. Kore, Puck, Sulafat) or custom voice_... ID
  const resolvedVoice =
    typeof voiceId === "string" && voiceId.trim()
      ? voiceId.trim()
      : typeof voice === "string" && voice.trim()
      ? voice.trim()
      : "Kore";

  // Allow explicit empty string to omit style, otherwise default to calm and clear narration
  const resolvedStyle =
    typeof style === "string"
      ? style.trim()
      : DEFAULT_NARRATION_STYLE;

  const formattedBurmeseText = formatBurmeseTranscriptForTts(text);
  const candidateModels = [PRIMARY_TTS_MODEL, FALLBACK_TTS_MODEL];

  let lastError: any = null;
  let lastModelTried = PRIMARY_TTS_MODEL;

  for (const modelName of candidateModels) {
    const now = Date.now();
    const cooldown = modelCooldownUntil.get(modelName);
    if (cooldown && cooldown.until > now) {
      if (!lastError) {
        lastError = {
          status: 429,
          code: "RATE_LIMIT_EXCEEDED",
          message: cooldown.message,
        };
        lastModelTried = modelName;
      }
      continue;
    } else if (cooldown) {
      modelCooldownUntil.delete(modelName);
    }

    const maxAttempts = modelName === PRIMARY_TTS_MODEL ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      lastModelTried = modelName;
      try {
        console.log(
          `Synthesizing Burmese TTS via ${modelName} (attempt ${attempt}/${maxAttempts}) · voice=${resolvedVoice}`
        );

        const audioResult = await synthesizeWithModel(
          modelName,
          formattedBurmeseText,
          resolvedVoice,
          resolvedStyle
        );

        return res.json({
          data: audioResult.data,
          mimeType: audioResult.mimeType,
          model: modelName,
          voice: resolvedVoice,
        });
      } catch (err: any) {
        lastError = err;
        const status = Number(err?.status || err?.statusCode || 500);
        const errMessage = String(err?.message || err || "Unknown TTS error");

        const quotaCheck = isDailyOrLongQuotaExhausted(status, errMessage);
        if (quotaCheck.isQuotaExhausted) {
          modelCooldownUntil.set(modelName, {
            until: Date.now() + quotaCheck.cooldownMs,
            message: errMessage,
          });
          console.log(
            `Model ${modelName} reached daily/rate quota (429); cooling down for ${Math.round(
              quotaCheck.cooldownMs / 1000
            )}s and failing over.`
          );
          break;
        }

        console.warn(
          `TTS attempt ${attempt} failed on ${modelName} (status=${status}):`,
          errMessage
        );

        if (attempt < maxAttempts && (status === 429 || isTransientServerError(status))) {
          const backoffMs = 600 * attempt + Math.floor(Math.random() * 250);
          await sleep(backoffMs);
          continue;
        }
        break;
      }
    }
  }

  const finalStatus = Number(lastError?.status || lastError?.statusCode || 500);
  const finalMessage =
    lastError?.message ||
    lastError?.toString() ||
    `Failed to generate audio with ${lastModelTried}`;

  return res.status(finalStatus).json({
    error: finalMessage,
    status: finalStatus,
    code: finalStatus === 429 ? "RATE_LIMIT_EXCEEDED" : lastError?.code,
    model: lastModelTried,
  });
});

// Configure Vite or serve static production build
async function setupVite() {
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === "true" ? false : { server: httpServer },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

setupVite().catch((err) => {
  console.error("Failed to start Vite server:", err);
});