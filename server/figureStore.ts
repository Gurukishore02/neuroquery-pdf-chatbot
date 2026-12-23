/**
 * Stores figures (diagrams, charts, photos, scanned pages) extracted from documents, and fills in
 * their AI descriptions in the background so they become searchable and explainable.
 *
 * Files: DATA_DIR/figures/<documentId>/<figureId>.png (backed by Postgres file_blobs when DATABASE_URL is set).
 * Samples use the same table with owner '__sample__' (sample images are regenerated locally on startup).
 */
import fs from 'fs';
import path from 'path';
import { DATA_DIR, deleteBlobPrefix, newId, q, readBlob, saveBlob } from './db.ts';
import { extractFigures } from './figures.ts';
import { describeFigure } from './insight.ts';
import { hasApiKey } from './ai.ts';

const FIGURE_DIR = path.join(DATA_DIR, 'figures');
fs.mkdirSync(FIGURE_DIR, { recursive: true });
export const SAMPLE_OWNER = '__sample__';
const MAX_FIGURES_PER_DOC = Number(process.env.MAX_FIGURES_PER_DOC) || 20;

export interface FigureRow {
  id: string;
  document_id: string;
  owner_id: string;
  page: number;
  idx: number;
  box: string;
  width: number;
  height: number;
  full_page: number;
  file_path: string;
  status: 'pending' | 'ready' | 'failed';
  title: string;
  kind: string;
  description: string;
  created_at: number;
}

export interface FigureBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function figureBlobKey(documentId: string, figureId: string): string {
  return `figures/${documentId}/${figureId}.png`;
}

export function figureDiskPath(documentId: string, figureId: string): string {
  return path.join(FIGURE_DIR, documentId, `${figureId}.png`);
}

export async function figuresFor(documentId: string): Promise<FigureRow[]> {
  return q.all<FigureRow>('SELECT * FROM figures WHERE document_id = ? ORDER BY page, idx', documentId);
}

export function figureUrl(documentId: string, figureId: string) {
  return `/api/documents/${encodeURIComponent(documentId)}/figures/${encodeURIComponent(figureId)}`;
}

export function publicFigure(f: FigureRow) {
  return {
    id: f.id,
    page: f.page,
    box: JSON.parse(f.box) as FigureBox,
    title: f.title,
    kind: f.kind,
    status: f.status,
    url: figureUrl(f.document_id, f.id),
  };
}

export async function readFigureBytes(f: FigureRow): Promise<Buffer | null> {
  const localPath = figureDiskPath(f.document_id, f.id);
  if (f.owner_id === SAMPLE_OWNER) {
    return fs.existsSync(localPath) ? fs.readFileSync(localPath) : fs.existsSync(f.file_path) ? fs.readFileSync(f.file_path) : null;
  }
  const buf = await readBlob(figureBlobKey(f.document_id, f.id), localPath);
  if (buf) return buf;
  return fs.existsSync(f.file_path) ? fs.readFileSync(f.file_path) : null;
}

/** Extracts and saves a document's figures (no AI yet). Returns how many were found. */
export async function captureFigures(documentId: string, ownerId: string, base64: string): Promise<number> {
  const figures = await extractFigures(base64, MAX_FIGURES_PER_DOC);
  if (figures.length === 0) return 0;
  const dir = path.join(FIGURE_DIR, documentId);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of figures) {
    const id = newId('fig');
    const filePath = path.join(dir, `${id}.png`);
    if (ownerId === SAMPLE_OWNER) {
      fs.writeFileSync(filePath, f.png);
    } else {
      await saveBlob(figureBlobKey(documentId, id), filePath, f.png, 'image/png');
    }
    await q.run(
      `INSERT INTO figures (id, document_id, owner_id, page, idx, box, width, height, full_page, file_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, documentId, ownerId, f.page, f.index, JSON.stringify(f.box), f.width, f.height, f.fullPage ? 1 : 0, filePath, Date.now()
    );
  }
  return figures.length;
}

export async function deleteFigures(documentId: string): Promise<void> {
  await q.run('DELETE FROM figures WHERE document_id = ?', documentId);
  await deleteBlobPrefix(`figures/${documentId}/`, path.join(FIGURE_DIR, documentId));
}

// ---------------------------------------------------------------------------
// Background description queue (sequential, to respect Gemini rate limits)
// ---------------------------------------------------------------------------
const MAX_RATE_LIMIT_RETRIES = 3;
const queue: { documentId: string; pageTexts: string[]; retries: number }[] = [];
let running = false;

/** Queues AI descriptions for every pending figure of a document. */
export function describeInBackground(documentId: string, pageTexts: string[]) {
  if (!hasApiKey()) return;
  if (queue.some((j) => j.documentId === documentId)) return;
  queue.push({ documentId, pageTexts, retries: 0 });
  if (!running) void drain();
}

async function drain() {
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift()!;
      const pending = await q.all<FigureRow>("SELECT * FROM figures WHERE document_id = ? AND status = 'pending' ORDER BY page, idx", job.documentId);
      for (const f of pending) {
        const png = await readFigureBytes(f);
        if (!png) continue; // document was deleted meanwhile
        try {
          const d = await describeFigure(png, job.pageTexts[f.page - 1] ?? '', !!f.full_page);
          await q.run("UPDATE figures SET status = 'ready', title = ?, kind = ?, description = ? WHERE id = ?", d.title, d.kind, d.description, f.id);
          job.retries = 0; // progress made: reset retry counter
        } catch (err: any) {
          console.warn(`Figure ${f.id} description failed:`, err?.message);
          // Rate limited: retry a bounded number of times so quota exhaustion doesn't loop forever.
          if (err?.code === 'RATE_LIMIT') {
            if (job.retries < MAX_RATE_LIMIT_RETRIES) {
              job.retries++;
              queue.push(job);
              if (queue.length === 1) await new Promise((r) => setTimeout(r, 30_000 * job.retries));
            } else {
              console.warn(`Figure descriptions for ${job.documentId} paused after ${MAX_RATE_LIMIT_RETRIES} rate-limit retries; will resume on restart.`);
            }
            break;
          }
          await q.run("UPDATE figures SET status = 'failed' WHERE id = ?", f.id);
        }
      }
    }
  } finally {
    running = false;
  }
}

/** Page texts with figure descriptions appended, so diagrams are searchable and quotable as context. */
export function pagesWithFigures(pages: string[], figures: FigureRow[]): string[] {
  const out = [...pages];
  for (const f of figures) {
    if (f.status !== 'ready' || !f.description) continue;
    const i = f.page - 1;
    if (i < 0 || i >= out.length) continue;
    out[i] = `${out[i]}\n[Figure ${f.id} on page ${f.page}: ${f.title} (${f.kind})] ${f.description}`.trim();
  }
  return out;
}

/** Picks up to `max` figures relevant to the question (by description overlap, or by visual wording + cited pages). */
export function pickRelevantFigures(figures: FigureRow[], question: string, likelyPages: number[], visualQuestion: boolean, max = 2): FigureRow[] {
  const terms = new Set((question.toLowerCase().match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}.%-]{2,}/gu) || []).filter((t) => !STOP.has(t)));
  const scored = figures
    .filter((f) => f.status === 'ready' || f.status === 'pending')
    .map((f) => {
      const hay = `${f.title} ${f.kind} ${f.description}`.toLowerCase();
      let score = 0;
      for (const t of terms) if (hay.includes(t)) score += t.length > 5 ? 2 : 1;
      if (likelyPages.includes(f.page)) score += visualQuestion ? 4 : 1;
      if (visualQuestion) score += 1;
      return { f, score };
    })
    .filter((s) => s.score >= (visualQuestion ? 2 : 4))
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, max).map((s) => s.f);
}

const STOP = new Set('the and for with what which who how does did this that from are was were about into than then there their they them can could should would will may might must not any all each page pages pdf document please tell explain show give'.split(' '));
