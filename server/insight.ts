/**
 * Rich answers powered 100% by Google Gemini API:
 *   - diagram understanding (vision via inlineData)
 *   - live web search (Google Search grounding)
 *   - final structured answer (document explanation + example + citations + accuracy analysis)
 */
import { GEMINI_BASE_URL, HttpError, getGeminiApiKey, hasApiKey } from './ai.ts';

const chain = (env: string | undefined, fallback: string) =>
  (env || fallback)
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

export const VISION_MODELS = chain(process.env.GEMINI_VISION_MODEL, 'gemini-3.5-flash-lite,gemini-3.1-flash-lite');
export const SEARCH_MODELS = chain(process.env.GEMINI_SEARCH_MODEL, 'gemini-3.5-flash-lite,gemini-3.1-flash-lite');
export const ANSWER_MODELS = chain(process.env.GEMINI_ANSWER_MODEL, 'gemini-3.5-flash-lite,gemini-3.1-flash-lite');

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };
type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] };

// ---------------------------------------------------------------------------
// Low-level Gemini generateContent helper with model fallback
// ---------------------------------------------------------------------------
async function geminiChain(
  models: string[],
  payload: Record<string, unknown>,
  opts: { timeoutMs?: number; maxWaitMs?: number } = {}
): Promise<any> {
  if (!hasApiKey()) {
    throw new HttpError(503, 'GEMINI_API_KEY is not configured on the server. Add it to .env.local and restart the server.', 'NO_API_KEY');
  }
  let lastErr: any;
  for (let round = 0; round < 2; round++) {
    let shortestWait = Infinity;
    for (const model of models) {
      try {
        return await callGemini(model, payload, opts.timeoutMs ?? 60_000);
      } catch (err: any) {
        lastErr = err;
        if (!(err instanceof HttpError) || (err.code !== 'RATE_LIMIT' && err.code !== 'AI_ERROR')) throw err;
        if (err.code === 'RATE_LIMIT') shortestWait = Math.min(shortestWait, (err as any).retryAfterMs ?? 3000);
      }
    }
    const maxWait = opts.maxWaitMs ?? 3000;
    if (round === 0 && shortestWait <= maxWait) await new Promise((r) => setTimeout(r, shortestWait));
    else break;
  }
  throw lastErr;
}

async function callGemini(model: string, payload: Record<string, unknown>, timeoutMs = 40_000): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(getGeminiApiKey())}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(502, 'Could not reach the Gemini API.', 'NETWORK');
  }
  const data: any = await res.json().catch(() => ({}));
  if (res.ok) return data;

  const msg = data?.error?.message || `Gemini request failed (${res.status}).`;
  if (res.status === 401 || res.status === 403 || /API_KEY_INVALID/i.test(msg)) {
    throw new HttpError(
      502,
      `Gemini rejected the API key (${String(msg).slice(0, 180)}). Check GEMINI_API_KEY in your environment variables (no spaces/quotes, and no HTTP referrer restriction).`,
      'BAD_API_KEY'
    );
  }
  const err = new HttpError(
    res.status === 429 ? 429 : 502,
    res.status === 429 ? 'Gemini rate limit reached. Please wait a moment and try again.' : msg,
    res.status === 429 ? 'RATE_LIMIT' : 'AI_ERROR'
  );
  if (res.status === 429) (err as any).retryAfterMs = (Number(res.headers.get('retry-after')) || 3) * 1000;
  throw err;
}

function textFromGemini(data: any): string {
  return (data?.candidates?.[0]?.content?.parts ?? [])
    .filter((p: any) => !p?.thought)
    .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

/** Escapes literal control characters (\n, \r, \t) inside quoted JSON strings and strips trailing commas. */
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
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m && m[0] !== cleaned) candidates.push(m[0]);
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      /* try repaired */
    }
    try {
      return JSON.parse(repairJsonText(c));
    } catch {
      /* try next candidate */
    }
  }
  throw new HttpError(502, 'The model returned malformed JSON.', 'MALFORMED_JSON');
}

/** Calls Gemini models in sequence and retries/falls back if a model returns malformed or truncated JSON. */
async function geminiJsonChain(
  models: string[],
  payload: Record<string, unknown>,
  opts: { timeoutMs?: number; maxWaitMs?: number } = {}
): Promise<any> {
  if (!hasApiKey()) {
    throw new HttpError(503, 'GEMINI_API_KEY is not configured on the server. Add it to .env.local and restart the server.', 'NO_API_KEY');
  }
  let lastErr: any;
  for (let round = 0; round < 2; round++) {
    let shortestWait = Infinity;
    for (const model of models) {
      try {
        const data = await callGemini(model, payload, opts.timeoutMs ?? 60_000);
        const finishReason = data?.candidates?.[0]?.finishReason;
        const rawText = textFromGemini(data) || '{}';
        try {
          return parseJson(rawText);
        } catch (parseErr: any) {
          console.warn(
            `[gemini:json] model=${model} finish=${finishReason ?? 'unknown'} chars=${rawText.length} — retrying on next model`
          );
          // Retry with a slightly cleaner failure code so the loop falls back to the next model.
          lastErr = parseErr;
          continue;
        }
      } catch (err: any) {
        lastErr = err;
        if (!(err instanceof HttpError) || (err.code !== 'RATE_LIMIT' && err.code !== 'AI_ERROR' && err.code !== 'MALFORMED_JSON')) {
          throw err;
        }
        if (err.code === 'RATE_LIMIT') shortestWait = Math.min(shortestWait, (err as any).retryAfterMs ?? 3000);
      }
    }
    const maxWait = opts.maxWaitMs ?? 3000;
    if (round === 0 && lastErr?.code === 'RATE_LIMIT' && shortestWait <= maxWait) {
      await new Promise((r) => setTimeout(r, shortestWait));
    } else if (round === 0 && lastErr?.code === 'MALFORMED_JSON') {
      continue;
    } else {
      break;
    }
  }
  throw lastErr ?? new HttpError(502, 'Could not parse a valid response from Gemini. Please try again.', 'AI_ERROR');
}

// ---------------------------------------------------------------------------
// 1. Figure description (at upload time) — makes diagrams searchable
// ---------------------------------------------------------------------------
export interface FigureDescription {
  title: string;
  kind: string;
  description: string;
}

export async function describeFigure(png: Buffer, pageText: string, fullPage: boolean): Promise<FigureDescription> {
  const instruction = fullPage
    ? 'This image is a full page of a PDF (possibly scanned). Transcribe all readable text faithfully, then describe any diagrams or charts.'
    : 'This image is a figure from a PDF page. Describe precisely what it shows: type of visual, every label, number, axis, legend, step or arrow you can read, and the key takeaway.';

  const parsed = await geminiJsonChain(
    VISION_MODELS,
    {
      systemInstruction: {
        parts: [
          {
            text:
              'You analyze figures extracted from PDF documents. Reply with JSON only: ' +
              '{"title": string (short), "kind": string (chart|diagram|flowchart|table|photo|map|scanned-page|other), "description": string}. ' +
              'Only describe what is visible; do not invent values.',
          },
        ],
      },
      contents: [
        {
          role: 'user',
          parts: [
            { text: `${instruction}\n\nText on the same page (for context):\n${pageText.slice(0, 1500) || '(none)'}` },
            { inlineData: { mimeType: 'image/png', data: png.toString('base64') } },
          ],
        },
      ] satisfies GeminiContent[],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: fullPage ? 2500 : 1000,
        responseMimeType: 'application/json',
      },
    },
    { maxWaitMs: 10000 }
  );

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
  const parts: GeminiPart[] = [
    {
      text:
        `A user asked about a PDF: "${question}"\n\n` +
        'Explain each figure below in plain language for that user: what it shows, how to read it, the key numbers or steps, ' +
        'and how it relates to the question. Use ONLY what is visible in the figure: do not add outside facts, industry comparisons ' +
        'or examples (those are handled separately). 3-6 sentences per figure. ' +
        `Reply with JSON only: {"explanations": {${figures.map((f) => `"${f.id}": string`).join(', ')}}}`,
    },
  ];
  for (const f of figures) {
    parts.push({ text: `Figure ${f.id} (page ${f.page}): ${f.title}` });
    parts.push({ inlineData: { mimeType: 'image/png', data: f.png.toString('base64') } });
  }
  const parsed = await geminiJsonChain(VISION_MODELS, {
    contents: [{ role: 'user', parts }] satisfies GeminiContent[],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
    },
  });
  const out: Record<string, string> = {};
  for (const f of figures) if (typeof parsed?.explanations?.[f.id] === 'string') out[f.id] = parsed.explanations[f.id];
  return out;
}

// ---------------------------------------------------------------------------
// 3. Live web search (Gemini Google Search grounding)
// ---------------------------------------------------------------------------
export interface WebSource {
  title: string;
  url: string;
}
export interface WebResult {
  summary: string;
  sources: WebSource[];
}

// Circuit breaker: when Google Search grounding quota is exhausted on free-tier keys,
// skip retrying Gemini Search for 30 minutes and automatically fall back to free public web APIs
// (Wikipedia Search/Extracts + DuckDuckGo Instant Answer — zero API keys, zero quota limits).
let searchCooldownUntil = 0;

const WEB_STOP = new Set(
  'a an the and or of to in on for with by at from is are was were be been what which who whom whose when where why how does do did this that these those it its as into about than then there their they them can could should would will may might must not no yes any all each per page pages pdf document file report please tell me give list explain compare summary overview gurinchi cheppu chey ante entha ela em ikkada idi avi ee aa lo ki ni tho kosam gaa undi undha unnayi'.split(
    ' '
  )
);

function buildFreeWebQuery(question: string, documentTopic: string): string {
  const qTerms = (question.match(/[\p{L}\p{N}][\p{L}\p{N}.%+-]{1,}/gu) || [])
    .filter((w) => !WEB_STOP.has(w.toLowerCase()))
    .slice(0, 7);
  if (qTerms.length >= 2) return qTerms.join(' ');
  const tTerms = (documentTopic.match(/[\p{L}\p{N}][\p{L}\p{N}.%+-]{2,}/gu) || [])
    .filter((w) => !WEB_STOP.has(w.toLowerCase()))
    .slice(0, 4);
  return [...new Set([...qTerms, ...tTerms])].slice(0, 7).join(' ');
}

async function searchFreeWeb(question: string, documentTopic: string): Promise<WebResult | null> {
  const query = buildFreeWebQuery(question, documentTopic);
  if (!query || query.length < 3) return null;

  const headers = { 'User-Agent': 'NeuroQueryAI/1.0 (https://github.com/Gurukishore02/neuroquery-pdf-chatbot)' };
  const wikiUrl =
    `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}` +
    '&gsrlimit=3&prop=extracts&exintro=1&explaintext=1&exsentences=2&exlimit=3&format=json';
  const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;

  const [wikiData, ddgData] = await Promise.all([
    fetch(wikiUrl, { headers, signal: AbortSignal.timeout(4500) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch(ddgUrl, { headers, signal: AbortSignal.timeout(4500) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  const sources: WebSource[] = [];
  const snippets: string[] = [];
  const seen = new Set<string>();

  const ddgText = String(ddgData?.AbstractText || '').trim();
  const ddgLink = String(ddgData?.AbstractURL || '').trim();
  if (ddgText && /^https?:\/\//i.test(ddgLink)) {
    snippets.push(ddgText.slice(0, 420));
    seen.add(ddgLink);
    sources.push({ title: String(ddgData?.Heading || 'DuckDuckGo').slice(0, 120), url: ddgLink });
  }

  const pagesObj = wikiData?.query?.pages ?? {};
  const wikiPages = Object.values(pagesObj)
    .map((p: any) => ({
      index: Number(p?.index) || 99,
      title: String(p?.title || '').trim(),
      extract: String(p?.extract || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((p) => p.title && p.extract)
    .sort((a, b) => a.index - b.index);

  for (const p of wikiPages) {
    const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`;
    if (seen.has(url)) continue;
    seen.add(url);
    snippets.push(`${p.title}: ${p.extract.slice(0, 360)}`);
    sources.push({ title: `${p.title} — Wikipedia`.slice(0, 120), url });
    if (sources.length >= 3) break;
  }

  if (sources.length === 0 || snippets.length === 0) return null;
  return {
    summary: `General public context (Wikipedia/DuckDuckGo): ${snippets.join(' ')}`,
    sources,
  };
}

export async function searchWeb(question: string, documentTopic: string): Promise<WebResult | null> {
  if (Date.now() >= searchCooldownUntil) {
    try {
      const data = await geminiChain(
        SEARCH_MODELS,
        {
          tools: [{ google_search: {} }],
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    'A user is reading a PRIVATE document (it is not on the internet, do not search for it or describe it). ' +
                    `Its general subject: ${documentTopic.slice(0, 300)}\n\n` +
                    `Their question: ${question}\n\n` +
                    'Search the public web for general, current, reliable information on the same topic (industry data, standards, regulations, typical values, definitions). ' +
                    "If the question is about the document's own internal facts (its own sales figures, people, regions, targets, budgets, plans), those cannot be on the public web: " +
                    "do NOT report other organisations' figures or sample datasets as if they were comparable. Instead give general context only (e.g. what a metric means, typical industry benchmarks), " +
                    'clearly labelled as general context, or reply exactly "No public information applies to this question." ' +
                    'Answer in 3-5 factual sentences with specific figures where available. Do not mention the private document.',
                },
              ],
            },
          ] satisfies GeminiContent[],
          generationConfig: { temperature: 0.2, maxOutputTokens: 800 },
        },
        { timeoutMs: 10_000, maxWaitMs: 0 }
      );

      const summary = textFromGemini(data)
        .replace(/\s+([.,;])/g, '$1')
        .trim();

      const chunks: any[] = data?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const seen = new Set<string>();
      const sources: WebSource[] = [];
      for (const c of chunks) {
        const uri = c?.web?.uri;
        if (!uri || !/^https?:\/\//i.test(uri)) continue;
        const key = uri.replace(/[#?].*$/, '');
        if (seen.has(key)) continue;
        seen.add(key);
        sources.push({ title: String(c?.web?.title || uri).slice(0, 140), url: uri });
        if (sources.length >= 5) break;
      }
      if (summary || sources.length) return { summary, sources };
    } catch (err: any) {
      if (err?.code === 'RATE_LIMIT') {
        searchCooldownUntil = Date.now() + 30 * 60_000;
      }
    }
  }

  // Seamless zero-key fallback so users still get cited web context without quota warnings.
  return searchFreeWeb(question, documentTopic);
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
  - "claims": the 2-5 key facts the question is about. For each: "claim" (short label), "document" (what the document states; "" if silent), "web" (what the web findings state; "" if none), "status": match | partial | conflict | document_only | web_only; "sources": 1-based numbers of the web sources ([] if none).
  - "best": {"source": "document" | "web" | "combined", "answer": 1-2 sentences, "reason": 1 sentence}.
  - "documentConfidence": 0-100. "webConfidence": 0-100 (0 if no web findings).
  Only compare facts about the SAME subject. Use document_only / web_only when the other side has nothing comparable. "document"/"web" must be "" when that side says nothing.
- Arithmetic: double-check percentages and ratios before writing them.

Reply with ONE valid JSON object only (escape any double quotes inside string values as \\" and newlines as \\n; no trailing commas):
{"answer": string, "example": string, "pageNumbers": number[], "relevantExcerpt": string, "isFoundInDocument": boolean, "topic": string, "suggestedFollowUps": string[], "comparison": string, "agreement": string, "analysis": {"claims": [{"claim": string, "document": string, "web": string, "status": string, "sources": number[]}], "best": {"source": string, "answer": string, "reason": string}, "documentConfidence": number, "webConfidence": number}}`;

export async function composeAnswer(input: {
  question: string;
  documentName: string;
  pageCount: number;
  context: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  figures: { id: string; page: number; title: string; explanation: string }[];
  web: WebResult | null;
  language?: string;
  romanized?: boolean;
}): Promise<RichAnswer> {
  const parts = [`Document: "${input.documentName}" (${input.pageCount} pages)\n\n${input.context}`];
  if (input.figures.length) {
    parts.push('Figure explanations:\n' + input.figures.map((f) => `- Figure ${f.id} (page ${f.page}, "${f.title}"): ${f.explanation}`).join('\n'));
  }
  if (input.web?.summary) {
    parts.push(`Web findings:\n${input.web.summary}\nSources (numbered): ${input.web.sources.map((s, i) => `[${i + 1}] ${s.url}`).join(', ')}`);
  }
  const targetLang = (input.language || 'auto').trim();
  const isAuto = !targetLang || targetLang.toLowerCase() === 'auto';
  const isExplicitEnglish = !isAuto && /^english\b/i.test(targetLang);
  const isExplicitRoman = !isAuto && /(tenglish|hinglish|tanglish)/i.test(targetLang);
  const isExplicitIndian =
    !isAuto && /(telugu|tenglish|hindi|hinglish|tamil|tanglish|kannada|malayalam|bengali|marathi|gujarati|punjabi)/i.test(targetLang);

  let langInstruction: string;
  if (isExplicitEnglish) {
    langInstruction =
      'Language rule (STRICT): Reply ONLY in clear, natural standard English. Do NOT use any Telugu, Tenglish, Hindi, or other non-English words anywhere in "answer", "example", "topic", "comparison", "suggestedFollowUps", or "analysis". Keep "relevantExcerpt" copied VERBATIM from the document.';
  } else if (isExplicitRoman) {
    langInstruction =
      `Language rule (STRICT): Write "answer", "example", "topic", "comparison", "suggestedFollowUps", and "analysis" descriptions in ${targetLang}, using natural English/Latin letters (NOT native scripts like తెలుగు or हिन्दी). Keep English technical terms in English. Keep "relevantExcerpt" copied VERBATIM in the document's original language.`;
  } else if (!isAuto) {
    const romanRule =
      input.romanized && isExplicitIndian
        ? ' Write the Indian-language response in natural English/Latin letters (romanized script, NOT native script), keeping English technical terms in English.'
        : '';
    langInstruction =
      `Language rule (STRICT): Write "answer", "example", "topic", "comparison", "suggestedFollowUps", and "analysis" descriptions in ${targetLang}.${romanRule} Keep "relevantExcerpt" copied VERBATIM in the document's original language (do not translate the quote).`;
  } else {
    const indianScriptNote = input.romanized
      ? 'written in natural English/Latin letters (romanized script, NOT native script like తెలుగు or हिन्दी)'
      : 'in its native script';
    langInstruction =
      'Language rule (STRICT — match ONLY the language and style of the user\'s LATEST question): ' +
      'Ignore the language of earlier messages in the conversation history if the user switched languages. ' +
      '- If the latest question is in standard English -> reply strictly in clear, standard English ONLY (ZERO Telugu/Tenglish/Hindi words!). ' +
      `- If the latest question is in Tenglish (Telugu words typed in English letters, e.g. "ante", "cheppu", "entha", "gurinchi", "ela", "em", "ikkada", "idi") -> reply in natural Tenglish (Telugu written in English letters). ` +
      `- If the latest question is in Telugu script (తెలుగు) -> reply in Telugu ${indianScriptNote}. ` +
      `- If the latest question is in Hindi / Hinglish -> reply in Hindi matching the user's style (${input.romanized ? 'English/Latin letters for Hinglish' : 'Devanagari or Hinglish matching the question'}). ` +
      '- For any other language (Tamil, Kannada, Malayalam, Spanish, French, etc.) -> reply in that exact same language. ' +
      'Never translate or mix languages unasked. Keep "relevantExcerpt" copied VERBATIM in the document\'s original language (do not translate the quote).';
  }

  const contents: GeminiContent[] = [
    ...input.history.map((h) => ({
      role: (h.role === 'assistant' ? 'model' : 'user') as 'user' | 'model',
      parts: [{ text: h.content }],
    })),
    { role: 'user', parts: [{ text: input.question }] },
  ];

  const p = await geminiJsonChain(
    ANSWER_MODELS,
    {
      systemInstruction: {
        parts: [{ text: `${ANSWER_PROMPT}\n\n${langInstruction}\n\n${parts.join('\n\n')}` }],
      },
      contents,
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 4096,
        responseMimeType: 'application/json',
      },
    },
    { maxWaitMs: 6000 }
  );

  if (process.env.DEBUG_AI) console.log('[composeAnswer:gemini]', JSON.stringify(p.analysis));
  const found = p.isFoundInDocument !== false;
  const pageNumbers: number[] =
    found && Array.isArray(p.pageNumbers)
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
    .map((c: RawAnalysis['claims'][number]) => (!sourceCount || !c.web ? ({ ...c, status: c.document ? 'document_only' : 'web_only' } as typeof c) : c))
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
