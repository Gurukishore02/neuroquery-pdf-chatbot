/**
 * Gemini API integration for high-accuracy multilingual speech-to-text & language detection.
 *
 * Uses native multimodal audio input via generateContent (inlineData). Unlike Whisper alone,
 * Gemini understands code-mixed Indian speech (e.g. Telugu + English / Hindi + English),
 * uses the open document context to spell technical terms right on the first pass, and
 * accurately reports silence with zero hallucinations.
 */
import { HttpError } from './ai.ts';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export const GEMINI_STT_MODELS = (process.env.GEMINI_STT_MODEL || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

export function hasGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim() && !key.includes('your_gemini_api_key'));
}

function parseJson(text: string): any {
  const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fall through */
      }
    }
    return null;
  }
}

export interface GeminiTranscribeResult {
  text: string;
  language?: string;
  confidence: 'high' | 'low';
  provider: 'gemini';
  model: string;
}

/** Strips stray bracket/markdown artifacts like "] Network core..." that STT models occasionally emit. */
function cleanTranscriptText(raw: string): string {
  return raw
    .replace(/^[\s\]\[{}<>|•*`]+/, '')
    .replace(/[\s\[\]{}<>|`]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export async function transcribeWithGemini(input: {
  audio: Buffer;
  mimeType: string;
  /** Optional explicit BCP-47/ISO language hint (e.g. "en", "te", "hi"). Omit / "auto" for auto-detect. */
  language?: string;
  /** When true, write Telugu/Hindi/Indian-language speech in English/Latin letters (Tenglish/Hinglish). */
  romanized?: boolean;
  /** Optional open document title/summary so technical terms are spelled accurately. */
  documentContext?: string;
}): Promise<GeminiTranscribeResult> {
  if (!hasGeminiKey()) {
    throw new HttpError(503, 'GEMINI_API_KEY is not configured.', 'NO_API_KEY');
  }
  const baseMime = input.mimeType.split(';')[0].trim().toLowerCase() || 'audio/wav';
  const base64Audio = input.audio.toString('base64');
  const langHint =
    input.language && input.language !== 'auto'
      ? `The user selected language hint "${input.language}". Still follow the actual spoken language if they clearly spoke another language.`
      : 'Auto-detect the exact spoken language (English, Telugu, Hindi, Tamil, Kannada, Malayalam, Bengali, Marathi, Gujarati, Punjabi, Urdu, Spanish, French, German, Portuguese, Arabic, Japanese, Chinese, or mixed code-switched speech like Telugu+English / Hindi+English).';

  const scriptRule = input.romanized
    ? '- SCRIPT RULE (VERY IMPORTANT): Write non-English Indian-language speech (Telugu, Hindi, Tamil, Kannada, Malayalam, etc.) in NATURAL ROMANIZED ENGLISH/LATIN LETTERS (Tenglish / Hinglish / Tanglish) — do NOT use native scripts like తెలుగు or हिन्दी! Keep the exact spoken Telugu/Hindi meaning and grammar, just written in English letters (for example: "Network core ekkada use chestamu?", "ee document lo solar capacity entha?", "Safety and degradation protection gurinchi explain chey"). If the speaker spoke pure English, write pure English.'
    : '- Keep code-mixed technical English terms spelled in English inside Indian-language questions when appropriate (e.g. "Network Edge గురించి చెప్పు").';

  const prompt = [
    'You are an accurate multilingual speech-to-text transcriber for a document Q&A assistant.',
    langHint,
    input.documentContext
      ? `The user is asking a question about this document (use ONLY to spell technical terms/names correctly; never invent words not spoken):\n${input.documentContext.slice(0, 600)}`
      : '',
    'Rules:',
    '- Transcribe ONLY what the speaker actually said, accurately and cleanly.',
    scriptRule,
    '- If the user spoke pure English, transcribe in English.',
    '- Do NOT include brackets like [ or ] or timestamps or speaker labels.',
    '- If the audio is silent, static, or unintelligible noise, return {"text":"","language":"","hasSpeech":false}.',
    '- Never hallucinate unrelated phrases like "Thank you", "you", or random languages (Norwegian, Korean, etc.) on silence or background noise.',
    '- Reply with ONE JSON object only: {"text": string, "language": string (English name like "English", "Telugu", "Hindi", "Tamil", "Spanish"), "hasSpeech": boolean}.',
  ]
    .filter(Boolean)
    .join('\n');

  let lastErr: any;
  for (const model of GEMINI_STT_MODELS) {
    let res: Response;
    try {
      res = await fetch(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY!)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: prompt }, { inlineData: { mimeType: baseMime, data: base64Audio } }],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      lastErr = new HttpError(502, 'Could not reach the Gemini transcription service.', 'NETWORK');
      continue;
    }

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `Gemini transcription failed (${res.status}).`;
      if (res.status === 401 || res.status === 403) {
        throw new HttpError(502, 'Gemini rejected the API key. Check GEMINI_API_KEY.', 'BAD_API_KEY');
      }
      lastErr = new HttpError(
        res.status === 429 ? 429 : 502,
        res.status === 429 ? 'Gemini voice rate limit reached.' : msg,
        res.status === 429 ? 'RATE_LIMIT' : 'AI_ERROR'
      );
      if (res.status === 404 || res.status === 429 || res.status >= 500) continue;
      break;
    }

    const rawOutput = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
    const parsed = parseJson(rawOutput);
    if (!parsed || typeof parsed !== 'object') {
      lastErr = new HttpError(502, 'Gemini returned invalid JSON.', 'AI_ERROR');
      continue;
    }

    const hasSpeech = parsed.hasSpeech !== false;
    const rawText = typeof parsed.text === 'string' ? cleanTranscriptText(parsed.text) : '';
    const text = hasSpeech && /[\p{L}\p{N}]/u.test(rawText) ? rawText : '';
    const language = typeof parsed.language === 'string' && parsed.language.trim() ? parsed.language.trim() : undefined;

    console.log(
      `[transcribe:gemini] model=${model} req=${input.language ?? 'auto'} detected=${language ?? 'none'} ` +
        `hasSpeech=${hasSpeech} bytes=${input.audio.length} mime=${baseMime} chars=${text.length}`
    );

    return {
      text,
      language,
      confidence: text ? 'high' : 'low',
      provider: 'gemini',
      model,
    };
  }

  throw lastErr ?? new HttpError(502, 'Gemini transcription failed.', 'AI_ERROR');
}
