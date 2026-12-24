/**
 * True Hybrid RAG engine:
 *   1. Overlapping boundary-aware text chunking (preserves page numbers & figure annotations)
 *   2. Semantic vector embeddings via Google Gemini (`gemini-embedding-001`, 768 dims, x-goog-api-key)
 *   3. Persistent vector storage in Supabase `pgvector` (HNSW cosine index) or local SQLite fallback
 *   4. Hybrid Retrieval: Semantic Cosine Similarity + Telugu-safe Lexical Scoring fused with RRF
 *   5. Cross-document semantic search across all PDFs a user can access
 */
import { GEMINI_BASE_URL, getGeminiApiKey, hasApiKey } from './ai.ts';
import { IS_POSTGRES, newId, q } from './db.ts';

export const EMBED_MODEL = (process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-001').trim();
export const EMBED_DIM = 768;
const DEFAULT_CHUNK_SIZE = 750;
const DEFAULT_CHUNK_OVERLAP = 120;
const CONTEXT_BUDGET = Number(process.env.CONTEXT_CHAR_BUDGET) || 24000;
const MAX_CHUNKS_PER_DOC = Number(process.env.MAX_CHUNKS_PER_DOC) || 250;
const EMBED_BATCH_SIZE = 50;

export const RAG_BACKEND: 'hybrid-pgvector' | 'hybrid-sqlite' = IS_POSTGRES ? 'hybrid-pgvector' : 'hybrid-sqlite';

export interface TextChunk {
  page: number;
  chunkIndex: number;
  content: string;
}

export interface RetrievalInfo {
  mode: 'hybrid-pgvector' | 'hybrid-sqlite' | 'keyword';
  chunksUsed: number;
  totalChunks: number;
  semanticHits: number;
  keywordHits: number;
}

export interface CrossDocHit {
  documentId: string;
  page: number;
  chunkIndex: number;
  content: string;
  score: number;
}

// ---------------------------------------------------------------------------
// 1. Overlapping boundary-aware chunker (pure, tested in tests/rag.test.mjs)
// ---------------------------------------------------------------------------
function splitLongPiece(text: string, maxLen: number, overlap: number): string[] {
  const out: string[] = [];
  const step = Math.max(1, maxLen - overlap);
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxLen);
    if (end < text.length) {
      // Prefer ending cleanly at a sentence or whitespace boundary.
      const window = text.slice(start, end);
      const sentIdx = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '), window.lastIndexOf('। '));
      const nlIdx = window.lastIndexOf('\n');
      const spIdx = window.lastIndexOf(' ');
      if (sentIdx > maxLen * 0.45) end = start + sentIdx + 1;
      else if (nlIdx > maxLen * 0.45) end = start + nlIdx;
      else if (spIdx > maxLen * 0.45) end = start + spIdx;
    }
    const piece = text.slice(start, end).trim();
    if (piece) out.push(piece);
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
    if (start >= text.length - step * 0.1 && end >= text.length) break;
  }
  return out;
}

export function chunkPages(
  pages: string[],
  opts: { chunkSize?: number; overlap?: number; maxChunks?: number } = {}
): TextChunk[] {
  const chunkSize = Math.max(200, opts.chunkSize ?? DEFAULT_CHUNK_SIZE);
  const overlap = Math.min(Math.floor(chunkSize * 0.4), Math.max(0, opts.overlap ?? DEFAULT_CHUNK_OVERLAP));
  const maxChunks = Math.max(1, opts.maxChunks ?? MAX_CHUNKS_PER_DOC);

  const chunks: TextChunk[] = [];
  let globalIdx = 0;

  for (let p = 0; p < pages.length && chunks.length < maxChunks; p++) {
    const raw = (pages[p] || '').replace(/\r\n/g, '\n').trim();
    if (!raw) continue;
    const pageNum = p + 1;
    const pieces = raw.length <= chunkSize ? [raw] : splitLongPiece(raw, chunkSize, overlap);
    for (const content of pieces) {
      if (chunks.length >= maxChunks) break;
      chunks.push({ page: pageNum, chunkIndex: globalIdx++, content });
    }
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// 2. Lexical scoring (Telugu Unicode safe) + Cosine + Reciprocal Rank Fusion
// ---------------------------------------------------------------------------
const STOP = new Set(
  'a an the and or of to in on for with by at from is are was were be been what which who whom whose when where why how does do did this that these those it its as into about than then there their they them can could should would will may might must not no yes any all each per page pages pdf document please tell me give list explain'.split(
    ' '
  )
);

export function tokenizeTerms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}.%$-]*/gu) || [])
    .map((t) => t.replace(/[.-]+$/, ''))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export function lexicalScore(content: string, queryTerms: string[]): number {
  if (!content || queryTerms.length === 0) return 0;
  const lower = content.toLowerCase();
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

export function normalizeVector(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (!norm || !Number.isFinite(norm)) return vec;
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom ? dot / denom : 0;
}

export function vectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? Number(n.toFixed(6)) : 0)).join(',')}]`;
}

/** Reciprocal Rank Fusion combining semantic vector rankings & lexical keyword rankings. */
export function reciprocalRankFusion<T extends string>(
  lists: T[][],
  k = 60
): Map<T, number> {
  const scores = new Map<T, number>();
  for (const list of lists) {
    for (let rank = 0; rank < list.length; rank++) {
      const id = list[rank];
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
    }
  }
  return scores;
}

// ---------------------------------------------------------------------------
// 3. Gemini Embedding API (uses x-goog-api-key header — works on AQ.* keys!)
// ---------------------------------------------------------------------------
const queryEmbedCache = new Map<string, number[]>();
const QUERY_EMBED_CACHE_MAX = 64;

function cacheQueryVec(query: string, vec: number[]) {
  const key = query.trim().toLowerCase();
  if (queryEmbedCache.has(key)) queryEmbedCache.delete(key);
  else if (queryEmbedCache.size >= QUERY_EMBED_CACHE_MAX) {
    const oldest = queryEmbedCache.keys().next().value;
    if (oldest !== undefined) queryEmbedCache.delete(oldest);
  }
  queryEmbedCache.set(key, vec);
}

export async function embedTexts(texts: string[], timeoutMs = 15_000): Promise<(number[] | null)[]> {
  if (!hasApiKey() || texts.length === 0) return texts.map(() => null);
  const key = getGeminiApiKey();
  const results: (number[] | null)[] = new Array(texts.length).fill(null);

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    try {
      const res = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(EMBED_MODEL)}:batchEmbedContents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          requests: batch.map((t) => ({
            model: `models/${EMBED_MODEL}`,
            content: { parts: [{ text: t.slice(0, 2000) || ' ' }] },
            outputDimensionality: EMBED_DIM,
          })),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        console.warn(`[rag:embed] batchEmbedContents failed status=${res.status}`);
        continue;
      }
      const data: any = await res.json().catch(() => ({}));
      const embs: any[] = Array.isArray(data?.embeddings) ? data.embeddings : [];
      for (let j = 0; j < batch.length; j++) {
        const vals = embs[j]?.values;
        if (Array.isArray(vals) && vals.length === EMBED_DIM) {
          results[i + j] = normalizeVector(vals.map(Number));
        }
      }
    } catch (err: any) {
      console.warn('[rag:embed] batch error:', err?.message || err);
    }
  }
  return results;
}

export async function embedQuery(query: string, timeoutMs = 8_000): Promise<number[] | null> {
  if (!hasApiKey() || !query.trim()) return null;
  const cacheKey = query.trim().toLowerCase();
  const cached = queryEmbedCache.get(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(EMBED_MODEL)}:embedContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': getGeminiApiKey() },
      body: JSON.stringify({
        content: { parts: [{ text: query.slice(0, 2000) }] },
        outputDimensionality: EMBED_DIM,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data: any = await res.json().catch(() => ({}));
    const vals = data?.embedding?.values;
    if (Array.isArray(vals) && vals.length === EMBED_DIM) {
      const vec = normalizeVector(vals.map(Number));
      cacheQueryVec(query, vec);
      return vec;
    }
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 4. Indexing & Storage (Supabase pgvector OR local SQLite fallback)
// ---------------------------------------------------------------------------
const indexingInFlight = new Map<string, Promise<number>>();

export async function getDocumentRagStats(documentId: string): Promise<{
  indexed: boolean;
  chunks: number;
  embedded: number;
  mode: 'hybrid-pgvector' | 'hybrid-sqlite';
  model: string;
  dimensions: number;
}> {
  const total = (await q.get<{ n: number }>('SELECT COUNT(*) AS n FROM doc_chunks WHERE document_id = ?', documentId))?.n ?? 0;
  const embedded =
    (await q.get<{ n: number }>('SELECT COUNT(*) AS n FROM doc_chunks WHERE document_id = ? AND embedding IS NOT NULL', documentId))?.n ?? 0;
  return {
    indexed: total > 0 && embedded > 0,
    chunks: total,
    embedded,
    mode: RAG_BACKEND,
    model: EMBED_MODEL,
    dimensions: EMBED_DIM,
  };
}

export async function deleteDocumentChunks(documentId: string): Promise<void> {
  await q.run('DELETE FROM doc_chunks WHERE document_id = ?', documentId);
}

/** Chunks and embeds a document into `doc_chunks`. Safe to call concurrently (deduplicated per document). */
export function indexDocumentChunks(
  documentId: string,
  ownerId: string,
  pages: string[],
  opts: { force?: boolean } = {}
): Promise<number> {
  const existing = indexingInFlight.get(documentId);
  if (existing && !opts.force) return existing;

  const task = (async () => {
    const chunks = chunkPages(pages);
    if (chunks.length === 0) return 0;

    if (!opts.force) {
      const stats = await getDocumentRagStats(documentId);
      if (stats.chunks === chunks.length && stats.embedded === chunks.length) {
        return stats.chunks;
      }
    }

    const vectors = await embedTexts(chunks.map((c) => c.content));
    const hasAnyVec = vectors.some(Boolean);
    await q.run('DELETE FROM doc_chunks WHERE document_id = ?', documentId);

    const now = Date.now();
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const vec = vectors[i];
      const id = newId('chk');
      if (IS_POSTGRES) {
        await q.run(
          `INSERT INTO doc_chunks (id, document_id, owner_id, page, chunk_index, content, embedding, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?::vector, ?)`,
          id,
          documentId,
          ownerId,
          c.page,
          c.chunkIndex,
          c.content,
          vec ? vectorLiteral(vec) : null,
          now
        );
      } else {
        await q.run(
          `INSERT INTO doc_chunks (id, document_id, owner_id, page, chunk_index, content, embedding, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          documentId,
          ownerId,
          c.page,
          c.chunkIndex,
          c.content,
          vec ? JSON.stringify(vec) : null,
          now
        );
      }
    }
    const embeddedCount = vectors.filter(Boolean).length;
    console.log(`[rag:index] doc=${documentId} mode=${RAG_BACKEND} chunks=${chunks.length} embedded=${embeddedCount}`);
    return hasAnyVec ? embeddedCount : chunks.length;
  })().finally(() => {
    indexingInFlight.delete(documentId);
  });

  indexingInFlight.set(documentId, task);
  return task;
}

// ---------------------------------------------------------------------------
// 5. Hybrid Retrieval (Vector Semantic + Lexical Keyword + RRF)
// ---------------------------------------------------------------------------
interface StoredChunkRow {
  id: string;
  page: number;
  chunk_index: number;
  content: string;
  embedding?: string | null;
  similarity?: number;
}

export async function retrieveHybridContext(
  documentId: string,
  ownerId: string,
  pages: string[],
  query: string,
  budget = CONTEXT_BUDGET
): Promise<{ context: string; matchedPages: number[]; retrieval: RetrievalInfo }> {
  // Fast path: if the entire document fits comfortably inside the budget, still index asynchronously
  // for semantic search & cross-doc Q&A, and pass full page text so nothing is lost.
  const totalChars = pages.reduce((n, p) => n + p.length + 12, 0);
  const stats = await getDocumentRagStats(documentId);

  if (!stats.indexed) {
    // Trigger background indexing without blocking the first question for huge PDFs;
    // for small/medium PDFs wait briefly (<= 6s) so even the first question gets vector hits.
    const indexPromise = indexDocumentChunks(documentId, ownerId, pages).catch(() => 0);
    if (pages.length <= 20) {
      await Promise.race([indexPromise, new Promise((r) => setTimeout(r, 6_000))]);
    }
  }

  const freshStats = await getDocumentRagStats(documentId);
  const qTerms = tokenizeTerms(query);
  const explicitPages = [...query.matchAll(/\bpages?\s*(\d+)/gi)].map((m) => parseInt(m[1], 10));

  if (totalChars <= budget && freshStats.embedded === 0) {
    return {
      context: pages.map((p, i) => `[Page ${i + 1}]\n${p || '(no extractable text on this page)'}`).join('\n\n'),
      matchedPages: pages.map((_, i) => i + 1),
      retrieval: { mode: 'keyword', chunksUsed: pages.length, totalChunks: pages.length, semanticHits: 0, keywordHits: pages.length },
    };
  }

  // If the whole doc fits in budget and vectors exist, we still score chunks for telemetry/citations
  // and send clean ordered text without losing surrounding context.
  const queryVec = freshStats.embedded > 0 ? await embedQuery(query) : null;
  let vectorRows: StoredChunkRow[] = [];
  let allRows: StoredChunkRow[] = [];

  if (freshStats.chunks > 0) {
    if (IS_POSTGRES && queryVec) {
      const vecStr = vectorLiteral(queryVec);
      vectorRows = await q.all<StoredChunkRow>(
        `SELECT id, page, chunk_index, content, (1 - (embedding <=> ?::vector)) AS similarity
         FROM doc_chunks
         WHERE document_id = ? AND embedding IS NOT NULL
         ORDER BY embedding <=> ?::vector
         LIMIT 24`,
        vecStr,
        documentId,
        vecStr
      );
      allRows = await q.all<StoredChunkRow>(
        'SELECT id, page, chunk_index, content FROM doc_chunks WHERE document_id = ? ORDER BY page, chunk_index',
        documentId
      );
    } else {
      allRows = await q.all<StoredChunkRow>(
        'SELECT id, page, chunk_index, content, embedding FROM doc_chunks WHERE document_id = ? ORDER BY page, chunk_index',
        documentId
      );
      if (queryVec) {
        vectorRows = allRows
          .map((r) => {
            let sim = 0;
            if (r.embedding) {
              try {
                sim = cosineSimilarity(queryVec, JSON.parse(r.embedding) as number[]);
              } catch {
                sim = 0;
              }
            }
            return { ...r, similarity: sim };
          })
          .filter((r) => (r.similarity ?? 0) > 0)
          .sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0))
          .slice(0, 24);
      }
    }
  }

  // Keyword scoring across chunks
  const keywordRanked = allRows
    .map((r) => ({
      row: r,
      score: lexicalScore(r.content, qTerms) + (explicitPages.includes(r.page) ? 100 : 0),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  const byId = new Map(allRows.map((r) => [r.id, r]));
  const rrfScores = reciprocalRankFusion([
    vectorRows.map((r) => r.id),
    keywordRanked.map((x) => x.row.id),
  ]);

  // Boost explicitly requested "page N" chunks to the top.
  for (const r of allRows) {
    if (explicitPages.includes(r.page)) rrfScores.set(r.id, (rrfScores.get(r.id) ?? 0) + 1);
  }

  const hasSemantic = Boolean(queryVec && vectorRows.length > 0);
  const mode: RetrievalInfo['mode'] = hasSemantic ? RAG_BACKEND : 'keyword';

  if (totalChars <= budget) {
    const topPages = [...new Set([...rrfScores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id]) => byId.get(id)?.page).filter((p): p is number => Boolean(p)))].sort((a, b) => a - b);
    return {
      context: pages.map((p, i) => `[Page ${i + 1}]\n${p || '(no extractable text on this page)'}`).join('\n\n'),
      matchedPages: topPages.length ? topPages : pages.map((_, i) => i + 1),
      retrieval: {
        mode,
        chunksUsed: allRows.length || pages.length,
        totalChunks: allRows.length || pages.length,
        semanticHits: vectorRows.length,
        keywordHits: keywordRanked.length,
      },
    };
  }

  // Large PDF: pack the highest-ranked RRF chunks into the context budget in reading order.
  const rankedIds = [...rrfScores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const chosen: StoredChunkRow[] = [];
  let used = 0;
  for (const id of rankedIds) {
    const row = byId.get(id);
    if (!row) continue;
    const len = row.content.length + 16;
    if (used + len > budget) {
      if (chosen.length === 0) chosen.push(row);
      else continue;
    }
    chosen.push(row);
    used += len;
    if (chosen.length >= 20) break;
  }

  // Fallback if neither semantic nor keyword found any chunk (e.g. generic "summarize this PDF").
  if (chosen.length === 0) {
    if (allRows.length > 0) {
      for (const r of allRows) {
        if (used + r.content.length + 16 > budget && chosen.length > 0) break;
        chosen.push(r);
        used += r.content.length + 16;
      }
    } else {
      return {
        context: pages.slice(0, 8).map((p, i) => `[Page ${i + 1}]\n${p}`).join('\n\n').slice(0, budget),
        matchedPages: [1],
        retrieval: { mode: 'keyword', chunksUsed: 1, totalChunks: pages.length, semanticHits: 0, keywordHits: 0 },
      };
    }
  }

  chosen.sort((a, b) => a.page - b.page || a.chunk_index - b.chunk_index);
  const matchedPages = [...new Set(chosen.map((c) => c.page))];
  const context = chosen.map((c) => `[Page ${c.page}]\n${c.content}`).join('\n\n');

  return {
    context,
    matchedPages,
    retrieval: {
      mode,
      chunksUsed: chosen.length,
      totalChunks: allRows.length,
      semanticHits: vectorRows.length,
      keywordHits: keywordRanked.length,
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Cross-Document Hybrid Semantic Search (search across ALL user PDFs!)
// ---------------------------------------------------------------------------
export async function searchAcrossDocuments(
  docIds: string[],
  query: string,
  topK = 10
): Promise<{ hits: CrossDocHit[]; mode: RetrievalInfo['mode'] }> {
  if (docIds.length === 0 || !query.trim()) return { hits: [], mode: 'keyword' };
  const placeholders = docIds.map(() => '?').join(', ');
  const qTerms = tokenizeTerms(query);
  const queryVec = await embedQuery(query);

  let vectorHits: { id: string; document_id: string; page: number; chunk_index: number; content: string; similarity: number }[] = [];
  let allRows: { id: string; document_id: string; page: number; chunk_index: number; content: string; embedding?: string | null }[] = [];

  if (IS_POSTGRES && queryVec) {
    const vecStr = vectorLiteral(queryVec);
    vectorHits = await q.all(
      `SELECT id, document_id, page, chunk_index, content, (1 - (embedding <=> ?::vector)) AS similarity
       FROM doc_chunks
       WHERE document_id IN (${placeholders}) AND embedding IS NOT NULL
       ORDER BY embedding <=> ?::vector
       LIMIT ?`,
      vecStr,
      ...docIds,
      vecStr,
      topK * 3
    );
    allRows = await q.all(
      `SELECT id, document_id, page, chunk_index, content FROM doc_chunks WHERE document_id IN (${placeholders})`,
      ...docIds
    );
  } else {
    allRows = await q.all(
      `SELECT id, document_id, page, chunk_index, content, embedding FROM doc_chunks WHERE document_id IN (${placeholders})`,
      ...docIds
    );
    if (queryVec) {
      vectorHits = allRows
        .map((r) => {
          let sim = 0;
          if (r.embedding) {
            try {
              sim = cosineSimilarity(queryVec, JSON.parse(r.embedding) as number[]);
            } catch {
              sim = 0;
            }
          }
          return { ...r, similarity: sim };
        })
        .filter((r) => r.similarity > 0)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, topK * 3);
    }
  }

  const keywordRanked = allRows
    .map((r) => ({ row: r, score: lexicalScore(r.content, qTerms) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK * 3);

  const byId = new Map(allRows.map((r) => [r.id, r]));
  const fused = reciprocalRankFusion([
    vectorHits.map((v) => v.id),
    keywordRanked.map((k) => k.row.id),
  ]);

  const hits: CrossDocHit[] = [...fused.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK)
    .map(([id, score]) => {
      const r = byId.get(id)!;
      return {
        documentId: r.document_id,
        page: r.page,
        chunkIndex: r.chunk_index,
        content: r.content,
        score: Number(score.toFixed(4)),
      };
    });

  return { hits, mode: queryVec && vectorHits.length > 0 ? RAG_BACKEND : 'keyword' };
}
