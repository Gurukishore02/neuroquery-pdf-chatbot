import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Quote,
  X,
} from 'lucide-react';
import type { Citation, DocumentInfo, FigureBox } from '../types.ts';
import { base64ToBlobUrl, base64ToBytes, displayName, formatBytes, normalizeForMatch } from '../utils/formatters.ts';
import { apiUrl } from '../utils/api.ts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PdfViewerProps {
  doc: DocumentInfo;
  citation: Citation | null;
  onClose: () => void;
}

const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export const PdfViewer: React.FC<PdfViewerProps> = ({ doc, citation, onClose }) => {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1); // relative to fit-width
  const [containerWidth, setContainerWidth] = useState(0);
  const [isRendering, setIsRendering] = useState(false);
  const [pageSize, setPageSize] = useState<{ w: number; h: number } | null>(null);
  const [highlights, setHighlights] = useState<Rect[]>([]);
  const [activeExcerpt, setActiveExcerpt] = useState<string | null>(null);
  const [activeBox, setActiveBox] = useState<FigureBox | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);

  const totalPages = pdf?.numPages ?? doc.pageCount;

  // Stream from server URL when available (avoids holding a duplicate 50+ MB base64 copy in RAM).
  const streamUrl = doc.fileUrl ? apiUrl(doc.fileUrl) : null;
  const blobUrl = useMemo(() => (!streamUrl && doc.base64 ? base64ToBlobUrl(doc.base64) : null), [streamUrl, doc.base64]);
  useEffect(() => () => { if (blobUrl) URL.revokeObjectURL(blobUrl); }, [blobUrl]);
  const fileHref = streamUrl ?? blobUrl ?? '#';

  // Load the PDF.
  useEffect(() => {
    let cancelled = false;
    setPdf(null);
    setLoadError(null);
    setPage(1);
    setZoom(1);
    const task = streamUrl
      ? pdfjs.getDocument({ url: streamUrl, withCredentials: true })
      : pdfjs.getDocument({ data: base64ToBytes(doc.base64 || '') });
    task.promise.then(
      (loaded) => !cancelled && setPdf(loaded),
      (err) => !cancelled && setLoadError(err?.message || 'This PDF could not be displayed.')
    );
    return () => {
      cancelled = true;
      task.destroy();
    };
  }, [doc.id, streamUrl, doc.base64]);

  // Follow citations from the chat (nonce makes repeated clicks re-trigger).
  useEffect(() => {
    if (!citation) return;
    setPage(Math.min(Math.max(1, citation.page), Math.max(1, totalPages)));
    setActiveExcerpt(citation.excerpt ?? null);
    setActiveBox(citation.box ?? null);
  }, [citation?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track available width so pages fit the panel.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setContainerWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Render the current page + compute excerpt highlights.
  useEffect(() => {
    if (!pdf || !containerWidth || !canvasRef.current) return;
    let cancelled = false;

    (async () => {
      setIsRendering(true);
      try {
        const pdfPage = await pdf.getPage(Math.min(page, pdf.numPages));
        if (cancelled) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const fitScale = Math.max(0.1, (containerWidth - 48) / base.width);
        const viewport = pdfPage.getViewport({ scale: fitScale * zoom });
        const dpr = window.devicePixelRatio || 1;

        const canvas = canvasRef.current!;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        setPageSize({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });

        renderTaskRef.current?.cancel();
        const task = pdfPage.render({
          canvasContext: canvas.getContext('2d')!,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;

        // Highlight text runs that belong to the cited excerpt.
        const rects: Rect[] = [];
        const target = activeExcerpt ? normalizeForMatch(activeExcerpt) : '';
        if (target) {
          const content = await pdfPage.getTextContent();
          const items = (content.items as any[]).filter((it) => normalizeForMatch(it.str || '').length > 0);
          const norm = items.map((it) => normalizeForMatch(it.str));

          // Find the longest run of consecutive text items whose joined text appears in the excerpt
          // (or a single item that contains the whole excerpt). Isolated short matches elsewhere are ignored.
          let best: [number, number, number] = [0, -1, 0]; // start, end, chars
          for (let i = 0; i < items.length; i++) {
            if (norm[i].length > target.length && norm[i].includes(target)) {
              best = [i, i, Infinity];
              break;
            }
            let joined = '';
            for (let j = i; j < items.length; j++) {
              const next = joined ? `${joined} ${norm[j]}` : norm[j];
              if (!target.includes(next)) break;
              joined = next;
              if (joined.length > best[2]) best = [i, j, joined.length];
            }
          }
          const minChars = Math.min(16, target.length);
          const matched = best[2] >= minChars ? items.slice(best[0], best[1] + 1) : [];

          for (const item of matched) {
            const [, , c, d, e, f] = item.transform as number[];
            const h = item.height || Math.hypot(c, d);
            const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([e, f - h * 0.25, e + item.width, f + h * 0.95]);
            rects.push({
              left: Math.min(x1, x2) - 2,
              top: Math.min(y1, y2) - 1,
              width: Math.abs(x2 - x1) + 4,
              height: Math.abs(y2 - y1) + 2,
            });
          }
        }
        if (!cancelled) setHighlights(rects);
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException' && !cancelled) console.error('PDF render error:', err);
      } finally {
        if (!cancelled) setIsRendering(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdf, page, zoom, containerWidth, activeExcerpt]);

  // Bring a highlighted diagram into view once its page is rendered.
  const boxOnPage = activeBox && citation && page === citation.page && pageSize ? activeBox : null;
  useEffect(() => {
    if (!boxOnPage || !pageSize || !viewportRef.current) return;
    viewportRef.current.scrollTo({ top: Math.max(0, boxOnPage.y * pageSize.h - 60), behavior: 'smooth' });
  }, [boxOnPage, pageSize]);

  // Scroll the first highlight into view after rendering.
  useEffect(() => {
    if (highlights.length === 0 || !viewportRef.current) return;
    const top = Math.min(...highlights.map((r) => r.top));
    viewportRef.current.scrollTo({ top: Math.max(0, top - 120), behavior: 'smooth' });
  }, [highlights]);

  const go = useCallback((delta: number) => setPage((p) => Math.min(totalPages, Math.max(1, p + delta))), [totalPages]);
  const stepZoom = (dir: 1 | -1) =>
    setZoom((z) => {
      const idx = ZOOM_STEPS.findIndex((s) => s >= z - 0.001);
      const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (idx < 0 ? ZOOM_STEPS.length - 1 : idx) + dir))];
      return next;
    });

  // Keyboard: arrows / PageUp / PageDown when the viewer has focus; Escape leaves fullscreen.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') (e.preventDefault(), go(1));
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') (e.preventDefault(), go(-1));
    if (e.key === 'Escape' && isFullscreen) setIsFullscreen(false);
  };

  const citedHere = activeExcerpt && citation && page === citation.page;

  return (
    <div
      onKeyDown={onKeyDown}
      className={`flex min-h-0 flex-col ${
        isFullscreen ? 'fixed inset-0 z-50 bg-zinc-100 dark:bg-zinc-950' : 'h-full flex-1'
      }`}
    >
      {/* Toolbar */}
      <div className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-zinc-200 bg-white px-3 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-zinc-800 dark:text-zinc-200" title={doc.name}>
            {displayName(doc.name)}
          </p>
          <p className="text-[11px] text-zinc-400">{formatBytes(doc.size)}</p>
        </div>

        <div className="flex items-center gap-0.5">
          <button className="icon-btn" onClick={() => go(-1)} disabled={page <= 1} aria-label="Previous page" title="Previous page (←)">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <PageInput page={page} total={totalPages} onChange={setPage} />
          <button className="icon-btn" onClick={() => go(1)} disabled={page >= totalPages} aria-label="Next page" title="Next page (→)">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="mx-1 hidden h-5 w-px bg-zinc-200 sm:block dark:bg-zinc-800" />

        <div className="hidden items-center gap-0.5 sm:flex">
          <button className="icon-btn" onClick={() => stepZoom(-1)} disabled={zoom <= ZOOM_STEPS[0]} aria-label="Zoom out" title="Zoom out">
            <Minus className="h-4 w-4" />
          </button>
          <button
            onClick={() => setZoom(1)}
            className="w-12 rounded-md py-1 text-center text-xs font-medium tabular-nums text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="Fit to width"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button className="icon-btn" onClick={() => stepZoom(1)} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} aria-label="Zoom in" title="Zoom in">
            <Plus className="h-4 w-4" />
          </button>
        </div>

        <div className="mx-1 hidden h-5 w-px bg-zinc-200 sm:block dark:bg-zinc-800" />

        <div className="flex items-center gap-0.5">
          <a className="icon-btn hidden sm:inline-flex" href={fileHref} download={`${displayName(doc.name)}.pdf`} title="Download PDF" aria-label="Download PDF">
            <Download className="h-4 w-4" />
          </a>
          <a className="icon-btn hidden sm:inline-flex" href={fileHref} target="_blank" rel="noopener noreferrer" title="Open in new tab" aria-label="Open in new tab">
            <ExternalLink className="h-4 w-4" />
          </a>
          <button
            className="icon-btn hidden lg:inline-flex"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? 'Exit full screen (Esc)' : 'Full screen'}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          {!isFullscreen && (
            <button className="icon-btn" onClick={onClose} title="Hide document" aria-label="Hide document">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Cited passage */}
      {activeExcerpt && (
        <div className="flex flex-shrink-0 animate-fade-in items-start gap-2.5 border-b border-zinc-200 bg-white px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-950">
          <Quote className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
          <div className="min-w-0 flex-1 text-xs leading-5">
            <span className="font-medium text-zinc-900 dark:text-zinc-100">
              {citedHere ? `Cited on page ${citation!.page}` : `Cited passage (page ${citation?.page})`}
              {citedHere && highlights.length === 0 && !isRendering ? ' · exact text not located' : ''}
            </span>
            <p className="line-clamp-2 text-zinc-600 italic dark:text-zinc-400">“{activeExcerpt}”</p>
          </div>
          {!citedHere && citation && (
            <button onClick={() => setPage(citation.page)} className="flex-shrink-0 text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-300">
              Go to page
            </button>
          )}
          <button
            onClick={() => setActiveExcerpt(null)}
            className="flex-shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            aria-label="Dismiss citation"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Page canvas */}
      <div ref={viewportRef} tabIndex={0} className="scroll-thin relative min-h-0 flex-1 overflow-auto focus:outline-none" aria-label={`Page ${page} of ${totalPages}`}>
        {loadError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-sm text-zinc-500">{loadError}</p>
            <a href={fileHref} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-zinc-700 underline underline-offset-2 dark:text-zinc-300">
              Open the PDF in a new tab
            </a>
          </div>
        ) : (
          <div className="flex min-h-full min-w-fit justify-center p-6">
            <div
              className="relative bg-white shadow-sm ring-1 ring-zinc-900/10"
              style={pageSize ? { width: pageSize.w, height: pageSize.h } : { width: '100%', aspectRatio: '8.5 / 11' }}
            >
              <canvas ref={canvasRef} className="block" />
              {boxOnPage && pageSize && (
                <div
                  className="pointer-events-none absolute animate-fade-in rounded-sm bg-brand-500/5 ring-2 ring-brand-500/70"
                  style={{
                    left: boxOnPage.x * pageSize.w - 6,
                    top: boxOnPage.y * pageSize.h - 6,
                    width: boxOnPage.w * pageSize.w + 12,
                    height: boxOnPage.h * pageSize.h + 12,
                  }}
                >
                  <span className="bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 absolute -top-6 left-0 rounded-md px-2 py-0.5 text-[11px] font-semibold text-white shadow">Diagram</span>
                </div>
              )}
              {highlights.map((r, i) => (
                <div
                  key={i}
                  className="pointer-events-none absolute animate-fade-in rounded-sm bg-amber-300/40 mix-blend-multiply ring-1 ring-amber-400/60"
                  style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
                />
              ))}
              {(!pdf || isRendering) && !pageSize && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

function PageInput({ page, total, onChange }: { page: number; total: number; onChange: (p: number) => void }) {
  const [draft, setDraft] = useState(String(page));
  useEffect(() => setDraft(String(page)), [page]);

  const commit = () => {
    const n = parseInt(draft, 10);
    if (Number.isFinite(n)) onChange(Math.min(total, Math.max(1, n)));
    else setDraft(String(page));
  };

  return (
    <div className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400">
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        inputMode="numeric"
        aria-label="Page number"
        className="h-7 w-9 rounded-md border border-zinc-200 bg-transparent text-center text-xs font-medium tabular-nums text-zinc-800 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:text-zinc-200"
      />
      <span className="tabular-nums">/ {total}</span>
    </div>
  );
}
