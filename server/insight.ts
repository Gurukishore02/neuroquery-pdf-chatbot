/**
 * Rich answers: diagram understanding (vision), live web search, and a final answer that
 * explains the document with examples and compares it with what the web says.
 *
 * Models (all on Groq, each with its own rate-limit bucket):
 *   VISION_MODEL   qwen/qwen3.8-27b      reads images: figure descriptions at upload + explanations at answer time
 *   SEARCH_MODEL   openai/gpt-oss-20b    built-in browser_search tool for live web results
 *   ANSWER_MODEL   openai/gpt-oss-120b   writes the final structured answer
 */
import { HttpError, hasApiKey } from './ai.ts';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const chain = (env: string | undefined, fallback: string) => (env || fallback).split(',').map((m) => m.trim()).filter(Boolean);
// Each step tries its models in order; on a rate limit it moves to the next model immediately
// (every Groq model has its own per-minute token budget).
export const VISION_MODELS = chain(process.env.GROQ_VISION_MODEL, 'qwen/qwen3.8-27b');
export const SEARCH_MODELS = chain(process.env.GROQ_SEARCH_MODEL, 'openai/gpt-oss-120b,openai/gpt-oss-20b');
export const ANSWER_MODELS = chain(process.env.GROQ_ANSWER_MODEL, 'openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b');
export const WHISPER_MODELS = chain(process.env.GROQ_WHISPER_MODEL, 'whisper-large-v3-turbo,whisper-large-v3');
const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

/** Model-specific request options (reasoning settings differ per family). */
function modelOptions(model: string): Record<string, unknown> {
  if (model.startsWith('openai/gpt-oss')) return { reasoning_effort: 'low' };
  if (model.startsWith('qwen/')) return { reasoning_format: 'hidden' };
  return {};
}

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type Msg = { role: 'system' | 'user' | 'assistant'; content: string | Part[] };

// ---------------------------------------------------------------------------
// Low-level call with retries on rate limits / transient errors
// ---------------------------------------------------------------------------
/**
 * Calls the first model in `models` that is not rate-limited. If all are limited, waits once
 * (up to maxWaitMs) and retries the first model; then gives up with a RATE_LIMIT error.
 */
async function groqChain(models: string[], body: Record<string, unknown>, opts: { timeoutMs?: number; maxWaitMs?: number } = {}): Promise<any> {
  let lastErr: any;
  for (let round = 0; round < 2; round++) {
    let shortestWait = Infinity;
    for (const model of models) {
      try {
        return await groq({ ...body, ...modelOptions(model), model }, opts.timeoutMs, 1);
      } catch (err: any) {
        lastErr = err;
        if (!(err instanceof HttpError) || (err.code !== 'RATE_LIMIT' && err.code !== 'AI_ERROR')) throw err;
        if (err.code === 'RATE_LIMIT') shortestWait = Math.min(shortestWait, (err as any).retryAfterMs ?? 5000);
      }
    }
    const maxWait = opts.maxWaitMs ?? 4000;
    if (round === 0 && shortestWait <= maxWait) await new Promise((r) => setTimeout(r, shortestWait));
    else break;
  }
  throw lastErr;
}

async function groq(body: Record<string, unknown>, timeoutMs = 90_000, attempts = 3): Promise<any> {
  if (!hasApiKey()) {
    throw new HttpError(503, 'GROQ_API_KEY is not configured on the server. Add it to .env.local and restart the server.', 'NO_API_KEY');
  }
  let lastErr: any;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: any) {
      lastErr = new HttpError(502, 'Could not reach the Groq API.', 'NETWORK');
      continue;
    }
    const data: any = await res.json().catch(() => ({}));
    if (res.ok) return data;

    const msg = data?.error?.message || `Groq request failed (${res.status}).`;
    if (res.status === 401 || res.status === 403) throw new HttpError(502, 'Groq rejected the API key. Check GROQ_API_KEY.', 'BAD_API_KEY');
    lastErr = new HttpError(res.status === 429 ? 429 : 502, res.status === 429 ? 'Groq rate limit reached. Please wait a minute and try again.' : msg, res.status === 429 ? 'RATE_LIMIT' : 'AI_ERROR');
    if (res.status === 429) (lastErr as any).retryAfterMs = (Number(res.headers.get('retry-after')) || 5) * 1000;
    if (attempt + 1 >= attempts) break;
    if (res.status === 429 || res.status >= 500) {
      const wait = Math.min(10, Number(res.headers.get('retry-after')) || attempt + 2) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    // json_validate_failed and similar: one plain retry is worth it.
    if (res.status === 400 && /json/i.test(msg) && attempt === 0) continue;
    throw lastErr;
  }
  throw lastErr;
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
        /* fall through to HttpError */
      }
    }
    throw new HttpError(502, 'The model returned malformed JSON.', 'AI_ERROR');
  }
}

const pngUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

// ---------------------------------------------------------------------------
// 1. Figure description (at upload time) — makes diagrams searchable
// ---------------------------------------------------------------------------
export interface FigureDescription {
  title: string;
  kind: string; // chart, diagram, flowchart, table, photo, scanned-page, ...
  description: string; // what it shows, including any text, numbers and labels visible in it
}

export async function describeFigure(png: Buffer, pageText: string, fullPage: boolean): Promise<FigureDescription> {
  const instruction = fullPage
    ? 'This image is a full page of a PDF (possibly scanned). Transcribe all readable text faithfully, then describe any diagrams or charts.'
    : 'This image is a figure from a PDF page. Describe precisely what it shows: type of visual, every label, number, axis, legend, step or arrow you can read, and the key takeaway.';
  const data = await groqChain(VISION_MODELS, {
    temperature: 0.1,
    max_completion_tokens: fullPage ? 1800 : 700,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'You analyze figures extracted from PDF documents. Reply with JSON only: ' +
          '{"title": string (short), "kind": string (chart|diagram|flowchart|table|photo|map|scanned-page|other), "description": string}. ' +
          'Only describe what is visible; do not invent values.',
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: `${instruction}\n\nText on the same page (for context):\n${pageText.slice(0, 1500) || '(none)'}` },
          { type: 'image_url', image_url: { url: pngUrl(png) } },
        ],
      },
    ] satisfies Msg[],
  }, { maxWaitMs: 15000 });
  const parsed = parseJson(data?.choices?.[0]?.message?.content || '{}');
  return {
    title: String(parsed.title || 'Figure').slice(0, 120),
    kind: String(parsed.kind || 'other').slice(0, 40),
    description: String(parsed.description || '').slice(0, 4000),
  };
}

// ---------------------------------------------------------------------------
// 2. Figure explanation (at answer time) — explains diagrams relevant to the question
// ---------------------------------------------------------------------------
export interface FigureInput {
  id: string;
  page: number;
  png: Buffer;
  title: string;
  description: string;
}

export async function explainFigures(question: string, figures: FigureInput[]): Promise<Record<string, string>> {
  if (figures.length === 0) return {};
  const content: Part[] = [
    {
      type: 'text',
      text:
        `A user asked about a PDF: "${question}"\n\n` +
        'Explain each figure below in plain language for that user: what it shows, how to read it, the key numbers or steps, ' +
        'and how it relates to the question. Use ONLY what is visible in the figure: do not add outside facts, industry comparisons ' +
        'or examples (those are handled separately). 3-6 sentences per figure. ' +
        `Reply with JSON only: {"explanations": {${figures.map((f) => `"${f.id}": string`).join(', ')}}}`,
    },
  ];
  for (const f of figures) {
    content.push({ type: 'text', text: `Figure ${f.id} (page ${f.page}): ${f.title}` });
    content.push({ type: 'image_url', image_url: { url: pngUrl(f.png) } });
  }
  const data = await groqChain(VISION_MODELS, {
    temperature: 0.2,
    max_completion_tokens: 1200,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content }] satisfies Msg[],
  });
  const parsed = parseJson(data?.choices?.[0]?.message?.content || '{}');
  const out: Record<string, string> = {};
  for (const f of figures) if (typeof parsed?.explanations?.[f.id] === 'string') out[f.id] = parsed.explanations[f.id];
  return out;
}

// ---------------------------------------------------------------------------
// 3. Live web search
// ---------------------------------------------------------------------------
export interface WebSource {
  title: string;
  url: string;
}
export interface WebResult {
  summary: string;
  sources: WebSource[];
}

/**
 * documentTopic should be a short, general description of the subject (e.g. the document summary),
 * never the document's name: the document is private and must not be searched for.
 */
export async function searchWeb(question: string, documentTopic: string): Promise<WebResult> {
  const data = await groqChain(
    SEARCH_MODELS,
    {
      temperature: 0.2,
      max_completion_tokens: 900,
      tools: [{ type: 'browser_search' }],
      messages: [
        {
          role: 'user',
          content:
            'A user is reading a PRIVATE document (it is not on the internet, do not search for it or describe it). ' +
            `Its general subject: ${documentTopic.slice(0, 300)}\n\n` +
            `Their question: ${question}\n\n` +
            'Search the public web for general, current, reliable information on the same topic (industry data, standards, regulations, typical values, definitions). ' +
            "If the question is about the document's own internal facts (its own sales figures, people, regions, targets, budgets, plans), those cannot be on the public web: " +
            "do NOT report other organisations' figures or sample datasets as if they were comparable. Instead give general context only (e.g. what a metric means, typical industry benchmarks), " +
            'clearly labelled as general context, or reply exactly "No public information applies to this question." ' +
            'Answer in 3-5 factual sentences with specific figures where available, and mention which source says what. ' +
            'Do not mention the private document.',
        },
      ],
    },
    { timeoutMs: 45_000, maxWaitMs: 3000 }
  );
  const msg = data?.choices?.[0]?.message ?? {};
  const summary = String(msg.content || '')
    .replace(/【[^】]*】/g, '') // strip tool citation markers
    .replace(/\s+([.,;])/g, '$1')
    .trim();

  // Pages the model actually opened are the strongest sources; then top search hits.
  const opened: WebSource[] = [];
  const hits: WebSource[] = [];
  for (const t of msg.executed_tools ?? []) {
    for (const r of t?.search_results?.results ?? []) {
      if (!r?.url || !/^https?:\/\//.test(r.url) || /exa\.ai\/search/.test(r.url)) continue;
      const title = String(r.title || r.url).replace(/ - viewing lines.*$/, '').slice(0, 140);
      (t.type === 'browser.open' ? opened : hits).push({ title, url: r.url });
    }
  }
  const seen = new Set<string>();
  const sources = [...opened, ...hits].filter((s) => {
    const key = s.url.replace(/[#?].*$/, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Titles of opened pages are often just the domain; borrow the search-hit title when available.
  for (const s of sources) {
    const better = hits.find((h) => h.url === s.url && h.title && !h.title.includes('viewing lines'));
    if (better && /^[\w.-]+\.\w+$/.test(s.title.split(' ')[0])) s.title = better.title;
  }
  return { summary, sources: sources.slice(0, 5) };
}

// ---------------------------------------------------------------------------
// 4. Final answer: document explanation + examples + web comparison
// ---------------------------------------------------------------------------
export interface RichAnswer {
  answer: string;
  example: string;
  pageNumbers: number[];
  relevantExcerpt: string;
  isFoundInDocument: boolean;
  topic: string;
  suggestedFollowUps: string[];
  web?: { summary: string; sources: WebSource[]; comparison: string; agreement: 'agrees' | 'differs' | 'adds' | 'unrelated' };
  figures?: { id: string; page: number; title: string; explanation: string }[];
  /** Raw model judgement used by server/accuracy.ts to build the accuracy analytics. */
  analysis?: RawAnalysis;
}

export type ClaimStatus = 'match' | 'partial' | 'conflict' | 'document_only' | 'web_only';
export interface RawAnalysis {
  claims: { claim: string; document: string; web: string; status: ClaimStatus; sources: number[] }[];
  best: { source: 'document' | 'web' | 'combined'; answer: string; reason: string };
  documentConfidence: number;
  webConfidence: number;
}

const ANSWER_PROMPT = `You are NeuroQuery, an expert assistant that explains PDF documents clearly.
You receive: excerpts of the PDF labelled "[Page N]" (figure descriptions appear as "[Figure ...]"), optional explanations of figures, and optional live web findings.

Rules:
- The DOCUMENT is the primary source. Base "answer" ONLY on the document excerpts and figures. Never invent facts.
- Explain clearly for a non-expert: start with the direct answer, then explain what it means. Use **bold** for key facts and "- " bullets where helpful.
- "example": one short, concrete, practical example or analogy that makes the answer easy to understand (empty string if not applicable).
- "pageNumbers": page numbers from the [Page N] labels that support the answer. "relevantExcerpt": a verbatim 1-3 sentence quote copied exactly from the document's [Page N] text (never from figure descriptions, figure explanations or web findings).
- If the document does not contain the answer, set isFoundInDocument=false, pageNumbers=[], relevantExcerpt="" and say so plainly in "answer" (web findings may still be summarized in "comparison").
- "comparison" (only when web findings are provided): 2-4 sentences comparing the document with the web: where they agree, differ, or what the web adds. Be specific. "agreement": one of agrees|differs|adds|unrelated.
- "topic": 2-5 word label. "suggestedFollowUps": 2-3 short follow-up questions answerable from the document.
- "analysis" (accuracy check, always include):
  - "claims": the 2-5 key facts the question is about. For each: "claim" (short label, e.g. "Max wind speed"), "document" (what the document states, with its figure; "" if the document is silent), "web" (what the web findings state; "" if none or no web findings), "status": match (same fact/value), partial (close or compatible but different detail/precision/date), conflict (contradicts), document_only, web_only; "sources": 1-based numbers of the web sources that back the web side ([] if none).
  - "best": the most accurate final answer for the user: "source" = document | web | combined; "answer" = 1-2 sentences; "reason" = 1 sentence on why it is the most reliable (e.g. the document is the authoritative spec for this product; the web value is more recent; both agree).
  - "documentConfidence": 0-100, how directly and unambiguously the document excerpts support the answer (100 = stated verbatim). "webConfidence": 0-100, how well the web findings support their side (multiple reliable, consistent sources = high; 0 if no web findings).
  Only compare facts about the SAME subject. The document is often private (a company's own sales sheet, plan or policy): web figures about a different company, product, market or dataset are NOT comparable — use document_only for those, never conflict, and set "agreement" to "unrelated" if nothing is comparable. Example: the document says "East region revenue $231,750" and the web says "North region revenue €412,300" for some other company or sample dataset → NOT comparable (document_only, web ""). General standards, regulations, definitions and industry typical ranges ARE comparable (e.g. a policy's 72-hour breach deadline vs. GDPR's 72 hours).
  Compare whenever the web gives a comparable value for the same quantity, even if it is for similar products or an industry typical range: match = same value or inside the typical range, partial = close but not the same, conflict = clearly contradicts. Use document_only / web_only only when the other side has nothing comparable. Put each comparable pair in ONE claim (never split it into a document_only and a web_only claim). "document"/"web" must be "" when that side says nothing (no filler like "not stated").
  Be honest: never mark facts as matching when the values differ.
- Arithmetic: if you compute a ratio, share or percentage, work it out step by step before writing it and double-check the order of magnitude (e.g. 24.5 of 600 is about 4%, not 0.04%). Prefer stating both raw numbers over a derived figure you are unsure of.

Reply with one JSON object only:
{"answer": string, "example": string, "pageNumbers": number[], "relevantExcerpt": string, "isFoundInDocument": boolean, "topic": string, "suggestedFollowUps": string[], "comparison": string, "agreement": string, "analysis": {"claims": [{"claim": string, "document": string, "web": string, "status": string, "sources": number[]}], "best": {"source": string, "answer": string, "reason": string}, "documentConfidence": number, "webConfidence": number}}`;

export async function composeAnswer(input: {
  question: string;
  documentName: string;
  pageCount: number;
  context: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  figures: { id: string; page: number; title: string; explanation: string }[];
  web: WebResult | null;
  /** Optional language instruction, e.g. "Telugu (te-IN)" or "auto". */
  language?: string;
  /** When true, write non-English Indian-language answers in natural English/Latin letters (Tenglish/Hinglish). */
  romanized?: boolean;
}): Promise<RichAnswer> {
  const parts = [`Document: "${input.documentName}" (${input.pageCount} pages)\n\n${input.context}`];
  if (input.figures.length) {
    parts.push('Figure explanations:\n' + input.figures.map((f) => `- Figure ${f.id} (page ${f.page}, "${f.title}"): ${f.explanation}`).join('\n'));
  }
  if (input.web?.summary) {
    parts.push(`Web findings:\n${input.web.summary}\nSources (numbered): ${input.web.sources.map((s, i) => `[${i + 1}] ${s.url}`).join(', ')}`);
  }
  const romanRule = input.romanized
    ? ' Write any Telugu, Hindi, Tamil, Kannada, Malayalam, or other Indian-language response naturally in ENGLISH/LATIN LETTERS (Romanized Tenglish / Hinglish / Tanglish, e.g. "**Network core** ante edge networks madhya unde central high-speed backbone..."), NOT native scripts like తెలుగు or हिन्दी. Keep the full natural Telugu/Hindi meaning and tone, and keep English technical terms in English.'
    : '';
  const langInstruction =
    input.language && input.language !== 'auto'
      ? `Language rule: Write "answer", "example", "topic", "comparison", "suggestedFollowUps", and "analysis" descriptions in ${input.language}.${romanRule} Keep "relevantExcerpt" copied VERBATIM in the document's original language (do not translate the quote).`
      : `Language rule: Reply in the same language the user asked their question in (if they wrote or spoke in Telugu/Tenglish, respond in Telugu; if Hindi/Hinglish, respond in Hindi; if English, respond in English).${romanRule} Keep "relevantExcerpt" copied VERBATIM in the document's original language (do not translate the quote).`;

  const data = await groqChain(ANSWER_MODELS, {
    temperature: 0.2,
    max_completion_tokens: 2600,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: ANSWER_PROMPT },
      { role: 'system', content: `${langInstruction}\n\n${parts.join('\n\n')}` },
      ...input.history,
      { role: 'user', content: input.question },
    ] satisfies Msg[],
  }, { maxWaitMs: 8000 });
  const p = parseJson(data?.choices?.[0]?.message?.content || '{}');
  if (process.env.DEBUG_AI) console.log('[composeAnswer]', data?.model, data?.usage, data?.choices?.[0]?.finish_reason, JSON.stringify(p.analysis));
  const found = p.isFoundInDocument !== false;
  const pageNumbers: number[] = found && Array.isArray(p.pageNumbers)
    ? [...new Set<number>(p.pageNumbers.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= input.pageCount))].sort((a, b) => a - b)
    : [];

  const answer: RichAnswer = {
    answer: typeof p.answer === 'string' && p.answer ? p.answer : 'No answer generated.',
    example: typeof p.example === 'string' ? p.example : '',
    pageNumbers,
    relevantExcerpt: found && typeof p.relevantExcerpt === 'string' ? p.relevantExcerpt : '',
    isFoundInDocument: found,
    topic: typeof p.topic === 'string' ? p.topic : '',
    suggestedFollowUps: Array.isArray(p.suggestedFollowUps) ? p.suggestedFollowUps.filter((x: unknown) => typeof x === 'string').slice(0, 3) : [],
  };
  if (input.web && (input.web.summary || input.web.sources.length)) {
    const agreement = ['agrees', 'differs', 'adds', 'unrelated'].includes(p.agreement) ? p.agreement : 'adds';
    answer.web = { summary: input.web.summary, sources: input.web.sources, comparison: typeof p.comparison === 'string' ? p.comparison : '', agreement };
  }
  if (input.figures.length) answer.figures = input.figures;
  answer.analysis = parseAnalysis(p.analysis, input.web?.sources.length ?? 0);
  return answer;
}

/** Treats "not stated" / "not mentioned"-style filler as an empty side. */
function silentToEmpty(text: string): string {
  return /^(n\/a|none|not (explicitly )?(stated|mentioned|specified|available|found|provided)\b)/i.test(text) ? '' : text;
}

function parseAnalysis(a: any, sourceCount: number): RawAnalysis | undefined {
  if (!a || typeof a !== 'object') return undefined;
  const statuses: ClaimStatus[] = ['match', 'partial', 'conflict', 'document_only', 'web_only'];
  const str = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const pct = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
  };
  const claims = (Array.isArray(a.claims) ? a.claims : [])
    .map((c: any) => ({
      claim: str(c?.claim, 120),
      document: silentToEmpty(str(c?.document)),
      web: sourceCount ? silentToEmpty(str(c?.web)) : '',
      status: statuses.includes(c?.status) ? (c.status as ClaimStatus) : 'document_only',
      sources: Array.isArray(c?.sources) ? [...new Set<number>(c.sources.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= sourceCount))] : [],
    }))
    .filter((c: RawAnalysis['claims'][number]) => c.claim && (c.document || c.web))
    // Without web findings a claim can only be document-only; never trust a "match" with nothing to match.
    .map((c: RawAnalysis['claims'][number]) => (!sourceCount || !c.web ? { ...c, status: c.document ? 'document_only' : 'web_only' } as typeof c : c))
    .slice(0, 6);
  const sources = ['document', 'web', 'combined'];
  return {
    claims,
    best: {
      source: sources.includes(a?.best?.source) ? a.best.source : 'document',
      answer: str(a?.best?.answer, 600),
      reason: str(a?.best?.reason, 300),
    },
    documentConfidence: pct(a.documentConfidence),
    webConfidence: sourceCount ? pct(a.webConfidence) : 0,
  };
}

/** Heuristic: does the question ask about visuals? */
export function asksAboutVisuals(question: string): boolean {
  return /\b(diagram|figure|fig\.?|chart|graph|image|picture|photo|illustration|flow ?chart|visual|plot|map|table|drawing|schematic|show)\b/i.test(question);
}

// ---------------------------------------------------------------------------
// 5. Multilingual Speech-to-Text (Groq Whisper)
// ---------------------------------------------------------------------------
const AUDIO_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/flac': 'flac',
};

const COMMON_SPOKEN_LANGS = new Set([
  'english', 'telugu', 'hindi', 'tamil', 'kannada', 'malayalam', 'bengali', 'marathi',
  'gujarati', 'punjabi', 'urdu', 'spanish', 'french', 'german', 'portuguese', 'arabic',
  'japanese', 'chinese', 'mandarin', 'italian', 'russian', 'korean', 'dutch',
]);

function scoreWhisperResponse(data: any, rawText: string) {
  const segments: any[] = Array.isArray(data?.segments) ? data.segments : [];
  const avgNoSpeech = segments.length
    ? segments.reduce((s, x) => s + (Number(x?.no_speech_prob) || 0), 0) / segments.length
    : 0;
  const avgLogProb = segments.length
    ? segments.reduce((s, x) => s + (Number.isFinite(Number(x?.avg_logprob)) ? Number(x.avg_logprob) : -0.5), 0) / segments.length
    : -0.5;
  const maxCompression = segments.length
    ? Math.max(...segments.map((x) => Number(x?.compression_ratio) || 0))
    : 1;
  const hasLetters = /[\p{L}\p{N}]/u.test(rawText);
  const repetitive = maxCompression > 2.6;
  const noisy = !hasLetters || avgNoSpeech >= 0.65 || avgLogProb < -1.15 || repetitive || rawText.length < 2;
  return { avgNoSpeech, avgLogProb, maxCompression, hasLetters, noisy };
}

export async function transcribeAudio(input: {
  audio: Buffer;
  mimeType: string;
  /** Optional ISO 639-1 code (e.g. "en", "te", "hi"). Omit / "auto" for auto-detection. */
  language?: string;
}): Promise<{ text: string; language?: string; confidence: 'high' | 'low' }> {
  if (!hasApiKey()) {
    throw new HttpError(503, 'GROQ_API_KEY is not configured on the server. Add it to .env.local and restart the server.', 'NO_API_KEY');
  }
  const baseMime = input.mimeType.split(';')[0].trim().toLowerCase();
  const ext = AUDIO_EXT[baseMime] ?? 'webm';
  const lang = input.language && /^[a-z]{2}$/i.test(input.language) ? input.language.toLowerCase() : undefined;

  // Auto-detect performs best with whisper-large-v3 first; explicit language uses faster turbo first.
  const modelsToTry =
    !lang && WHISPER_MODELS.includes('whisper-large-v3')
      ? ['whisper-large-v3', ...WHISPER_MODELS.filter((m) => m !== 'whisper-large-v3')]
      : WHISPER_MODELS;

  const callWhisper = async (model: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(input.audio)], { type: baseMime || 'audio/webm' }), `speech.${ext}`);
    form.append('model', model);
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    if (lang) form.append('language', lang);

    const res = await fetch(GROQ_TRANSCRIBE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
    const data: any = await res.json().catch(() => ({}));
    return { res, data };
  };

  let best: { text: string; language?: string; logProb: number; noSpeech: number; noisy: boolean } | null = null;
  let lastErr: any;

  for (const model of modelsToTry) {
    let res: Response;
    let data: any;
    try {
      ({ res, data } = await callWhisper(model));
    } catch {
      lastErr = new HttpError(502, 'Could not reach the Groq transcription service.', 'NETWORK');
      continue;
    }

    if (!res.ok) {
      const msg = data?.error?.message || `Transcription failed (${res.status}).`;
      if (res.status === 401 || res.status === 403) {
        throw new HttpError(502, 'Groq rejected the API key. Check GROQ_API_KEY.', 'BAD_API_KEY');
      }
      lastErr = new HttpError(
        res.status === 429 ? 429 : 502,
        res.status === 429 ? 'Groq voice rate limit reached. Please wait a moment and try again.' : msg,
        res.status === 429 ? 'RATE_LIMIT' : 'AI_ERROR'
      );
      if (res.status !== 429 && res.status < 500) break;
      continue;
    }

    const rawText = String(data?.text || '').trim();
    const detectedLanguage = typeof data?.language === 'string' ? data.language : undefined;
    const score = scoreWhisperResponse(data, rawText);
    const obscureAutoLang =
      !lang &&
      detectedLanguage &&
      !COMMON_SPOKEN_LANGS.has(detectedLanguage.trim().toLowerCase()) &&
      score.avgLogProb < -0.5;

    console.log(
      `[transcribe] model=${model} req=${lang ?? 'auto'} detected=${detectedLanguage ?? 'none'} ` +
        `logprob=${score.avgLogProb.toFixed(2)} noSpeech=${score.avgNoSpeech.toFixed(2)} ` +
        `bytes=${input.audio.length} mime=${baseMime} chars=${rawText.length}` +
        `${score.noisy ? ' [noisy]' : ''}${obscureAutoLang ? ' [obscure]' : ''}`
    );

    const candidate = {
      text: score.noisy ? '' : rawText,
      language: detectedLanguage,
      logProb: score.avgLogProb,
      noSpeech: score.avgNoSpeech,
      noisy: score.noisy || obscureAutoLang,
    };

    if (!best || (!candidate.noisy && (best.noisy || candidate.logProb > best.logProb))) {
      best = candidate;
    }

    // If primary Whisper strongly says there is no speech, do not fall back to turbo (which hallucinates "Thank you.").
    if (score.avgNoSpeech >= 0.65) break;
    // Stop immediately on a clean, confident result; only try the fallback model if noisy or obscure.
    if (!candidate.noisy && score.avgLogProb > -0.75) break;
  }

  if (!best) throw lastErr ?? new HttpError(502, 'Transcription failed.', 'AI_ERROR');
  // Never return an obscure hallucinated language clip with garbage text.
  const finalLang = best.language && (!lang && !COMMON_SPOKEN_LANGS.has(best.language.trim().toLowerCase()) && best.logProb < -0.5)
    ? undefined
    : best.language;
  return {
    text: best.noisy && best.logProb < -1.0 ? '' : best.text,
    language: finalLang,
    confidence: !best.noisy && best.logProb >= -0.75 ? 'high' : 'low',
  };
}

/**
 * Best-effort post-STT cleanup: fixes obvious phonetic speech-to-text typos (especially mixed
 * English technical terms inside Telugu/Hindi/Tamil questions) using the document's topic,
 * and verifies the true spoken language without inventing new content.
 */
export async function refineTranscript(input: {
  text: string;
  whisperLanguage?: string;
  romanized?: boolean;
  documentContext?: string;
}): Promise<{ text: string; language?: string }> {
  const original = input.text.trim();
  if (!original || !hasApiKey()) return { text: original, language: input.whisperLanguage };
  const models = ['openai/gpt-oss-20b', ...ANSWER_MODELS.filter((m) => m !== 'openai/gpt-oss-20b')];
  const scriptRule = input.romanized
    ? 'Convert any non-English Indian-language script (like Telugu తెలుగు or Hindi हिन्दी) into natural ROMANIZED ENGLISH/LATIN LETTERS (Tenglish/Hinglish, e.g. "Network core ekkada use chestamu?"), keeping the exact Telugu/Hindi meaning and English technical terms!'
    : 'Keep the SAME language and script the user spoke (do NOT translate a whole Telugu sentence to English or vice versa).';
  try {
    const data = await groqChain(
      models,
      {
        temperature: 0,
        max_completion_tokens: 240,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You clean up raw speech-to-text (STT) transcripts for a document Q&A app. ' +
              'Fix ONLY obvious phonetic mishearings of words or technical terms matching the document context ' +
              '(for example, phonetic Telugu spellings of English terms like "నేట్వర్ గేర్" -> "Network Edge", ' +
              '"సేఫ్టీ అండ్ డీ గ్రేడ్ ఎసెన్స్ ప్రొటెక్షన్" -> "Safety and Degradation Protection", ' +
              '"వాటర్ కన్వర్జేషన్" -> "water conservation"). ' +
              `Rules: ${scriptRule} ` +
              'Do NOT add questions, explanations, or facts not spoken. Remove stray brackets like [ or ]. ' +
              'Reply with JSON only: {"text": string, "language": string (English name like "English", "Telugu", "Hindi", "Tamil", "Spanish", etc.)}.',
          },
          {
            role: 'user',
            content:
              `${input.documentContext ? `Document context (for spelling technical terms only):\n${input.documentContext.slice(0, 600)}\n\n` : ''}` +
              `Whisper language hint: ${input.whisperLanguage || 'unknown'}\n` +
              `Raw transcript: ${original}`,
          },
        ] satisfies Msg[],
      },
      { timeoutMs: 8000, maxWaitMs: 1000 }
    );
    const parsed = parseJson(data?.choices?.[0]?.message?.content || '{}');
    const cleaned = typeof parsed.text === 'string' && parsed.text.trim() ? parsed.text.trim() : original;
    // Sanity guard: reject if the model wildly inflated or emptied the transcript.
    if (cleaned.length > Math.max(original.length * 2.5, 40) || !/[\p{L}\p{N}]/u.test(cleaned)) {
      return { text: original, language: input.whisperLanguage };
    }
    const lang = typeof parsed.language === 'string' && parsed.language.trim() ? parsed.language.trim() : input.whisperLanguage;
    return { text: cleaned, language: lang };
  } catch {
    return { text: original, language: input.whisperLanguage };
  }
}
