/**
 * AI layer: Google Gemini API + server-side PDF text extraction.
 *
 * We extract the text of every page with pdf.js, pick the pages most relevant to the question,
 * and send them labelled with their page numbers. The model is asked to cite those page numbers.
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
// Written without TypeScript parameter properties so plain `node server.ts` (type stripping) can run it.
export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export const MODELS = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

/** Max characters of PDF text sent per request, to stay responsive and inside free-tier limits. */
const CONTEXT_CHAR_BUDGET = Number(process.env.CONTEXT_CHAR_BUDGET) || 24000;

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || '')
    .trim()
    .replace(/^GEMINI_API_KEY=/i, '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim();
}

export function hasApiKey(): boolean {
  const key = getGeminiApiKey();
  return Boolean(key && !key.includes('your_gemini_api_key'));
}

// ---------------------------------------------------------------------------
// PDF text extraction (bounded LRU cache per document id)
// ---------------------------------------------------------------------------
const MAX_TEXT_CACHE = Math.max(1, Number(process.env.TEXT_CACHE_MAX) || 30);
const textCache = new Map<string, string[]>();

export function forgetText(docId: string) {
  textCache.delete(docId);
}

function cacheSet(docId: string, pages: string[]) {
  if (textCache.has(docId)) textCache.delete(docId);
  else if (textCache.size >= MAX_TEXT_CACHE) {
    const oldest = textCache.keys().next().value;
    if (oldest !== undefined) textCache.delete(oldest);
  }
  textCache.set(docId, pages);
}

export async function getPageTexts(docId: string, base64: string): Promise<string[]> {
  const cached = textCache.get(docId);
  if (cached) {
    textCache.delete(docId);
    textCache.set(docId, cached);
    return cached;
  }

  const pdf = await getDocument({
    data: new Uint8Array(Buffer.from(base64, 'base64')),
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  }).promise;

  const pages: string[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items as any[]) {
        if (typeof item.str !== 'string') continue;
        text += item.str;
        text += item.hasEOL ? '\n' : item.str && !item.str.endsWith(' ') ? ' ' : '';
      }
      pages.push(text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim());
      page.cleanup();
    }
  } finally {
    await pdf.destroy();
  }

  cacheSet(docId, pages);
  return pages;
}

// ---------------------------------------------------------------------------
// Retrieval: choose which pages to send
// ---------------------------------------------------------------------------
const STOP = new Set(
  'a an the and or of to in on for with by at from is are was were be been what which who whom whose when where why how does do did this that these those it its as into about than then there their they them can could should would will may might must not no yes any all each per page pages pdf document please tell me give list'.split(
    ' '
  )
);

function terms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}.%$-]*/gu) || [])
    .map((t) => t.replace(/[.-]+$/, ''))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function scorePage(pageText: string, queryTerms: string[]): number {
  if (!pageText) return 0;
  const lower = pageText.toLowerCase();
  let score = 0;
  for (const t of new Set(queryTerms)) {
    let idx = lower.indexOf(t);
    let hits = 0;
    while (idx !== -1 && hits < 5) {
      hits++;
      idx = lower.indexOf(t, idx + t.length);
    }
    if (hits) score += (1 + Math.log(hits)) * (t.length > 5 ? 1.5 : 1) * (/\d/.test(t) ? 1.5 : 1);
  }
  return score;
}

/** Returns "[Page N]" labelled text blocks of the most relevant pages, in page order. */
export function buildContext(pages: string[], query: string, budget = CONTEXT_CHAR_BUDGET): string {
  const total = pages.reduce((n, p) => n + p.length + 12, 0);
  let chosen: number[];

  if (total <= budget) {
    chosen = pages.map((_, i) => i);
  } else {
    const qTerms = terms(query);
    const explicit = [...query.matchAll(/\bpages?\s*(\d+)/gi)].map((m) => parseInt(m[1], 10) - 1);
    const ranked = pages
      .map((text, i) => ({ i, score: scorePage(text, qTerms) + (explicit.includes(i) ? 100 : 0) }))
      .sort((a, b) => b.score - a.score || a.i - b.i);

    chosen = [];
    let used = 0;
    for (const { i, score } of ranked) {
      if (score <= 0 && chosen.length > 0) break;
      const len = pages[i].length + 12;
      if (used + len > budget) {
        if (chosen.length === 0) chosen.push(i);
        continue;
      }
      chosen.push(i);
      used += len;
    }
    if (chosen.length === 0) {
      let u = 0;
      for (let i = 0; i < pages.length && u + pages[i].length < budget; i++) (chosen.push(i), (u += pages[i].length));
      if (chosen.length === 0) chosen.push(0);
    }
    chosen.sort((a, b) => a - b);
  }

  return chosen
    .map((i) => `[Page ${i + 1}]\n${pages[i].slice(0, budget) || '(no extractable text on this page)'}`)
    .join('\n\n');
}

// ---------------------------------------------------------------------------
// Gemini API calls
// ---------------------------------------------------------------------------
type ChatMsg = { role: 'system' | 'user' | 'assistant'; content: string };

async function callGeminiOnce(model: string, messages: ChatMsg[], maxTokens: number) {
  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const body: Record<string, unknown> = {
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: 'Proceed.' }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: maxTokens,
      responseMimeType: 'application/json',
    },
  };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }

  let res: Response;
  try {
    res = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(getGeminiApiKey())}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new HttpError(502, 'The server could not reach the Gemini API. Check your network connection.', 'NETWORK');
  }

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = data?.error?.message || `Gemini request failed (${res.status}).`;
    const err: any = new Error(msg);
    err.status = res.status;
    err.code = data?.error?.status;
    err.retryAfter = Number(res.headers.get('retry-after')) || 0;
    throw err;
  }

  const content: string | undefined = data?.candidates?.[0]?.content?.parts
    ?.filter((p: any) => !p?.thought)
    .map((p: any) => p?.text || '')
    .join('');
  if (!content) {
    const err: any = new Error('Gemini returned an empty response.');
    err.status = 502;
    err.retryable = true;
    throw err;
  }
  return content;
}

/** Tries each model in MODELS, retrying transient failures, and returns parsed JSON. */
export async function askJson(messages: ChatMsg[], maxTokens = 1200): Promise<any> {
  if (!hasApiKey()) {
    throw new HttpError(503, 'GEMINI_API_KEY is not configured on the server. Add it to .env.local and restart the server.', 'NO_API_KEY');
  }

  let lastErr: any = null;
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const text = await callGeminiOnce(model, messages, maxTokens);
        return parseJson(text);
      } catch (err: any) {
        if (err instanceof HttpError) throw err;
        lastErr = err;
        const status = err.status ?? 0;
        if (status === 401 || status === 403 || /API_KEY_INVALID/i.test(String(err.message))) {
          const detail = String(err.message || '').trim().slice(0, 180);
          throw new HttpError(
            502,
            `Gemini rejected the API key${detail ? ` (${detail})` : ''}. Check GEMINI_API_KEY in your environment variables (no spaces/quotes, and no HTTP referrer restriction).`,
            'BAD_API_KEY'
          );
        }
        if (status === 404 || status === 400 && /model|not found/i.test(err.message)) {
          break;
        }
        const transient = status === 429 || status >= 500 || err.retryable;
        if (transient && attempt === 0) {
          const wait = Math.min(4000, (err.retryAfter || 1) * 1000);
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        if (transient || status === 400) break;
        throw err;
      }
    }
  }

  const status = lastErr?.status;
  if (status === 429) throw new HttpError(429, 'Gemini rate limit reached. Wait a few seconds and try again.', 'RATE_LIMIT');
  if (status >= 500) throw new HttpError(503, 'Gemini is temporarily unavailable. Please try again shortly.', 'UNAVAILABLE');
  throw new HttpError(502, lastErr?.message || 'All Gemini models failed.', 'AI_ERROR');
}

function repairJsonText(input: string): string {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inStr) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else if (ch.charCodeAt(0) < 0x20) {
        out += ' ';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function parseJson(text: string): any {
  const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  const candidates = [cleaned];
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match && match[0] !== cleaned) candidates.push(match[0]);
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      /* try repaired */
    }
    try {
      return JSON.parse(repairJsonText(c));
    } catch {
      /* fall through */
    }
  }
  const err: any = new Error('The model returned malformed JSON.');
  err.status = 502;
  err.retryable = true;
  throw err;
}
