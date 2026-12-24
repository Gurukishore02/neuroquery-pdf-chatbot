import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, FileText, FolderOpen, Loader2, MessageSquareText, Pencil, Search, Sparkles, Trash2, UploadCloud, X } from 'lucide-react';
import type { CrossDocResponse, DocumentSummary } from '../../types.ts';
import { api } from '../../utils/api.ts';
import { displayName, formatBytes, SOURCE_LABEL, timeAgo } from '../../utils/formatters.ts';
import { MarkdownView } from '../MarkdownView.tsx';
import { Card, DocIcon, EmptyState, ErrorNote, Page, PrimaryButton, Spinner } from './ui.tsx';

interface Props {
  /** Bumped by the parent after an upload so the list refreshes. */
  refreshKey: number;
  activeDocId?: string;
  onOpenDocument: (id: string) => void;
  onDeleted: (id: string) => void;
  onUpload: () => void;
  notify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

export const DocumentsPage: React.FC<Props> = ({ refreshKey, activeDocId, onOpenDocument, onDeleted, onUpload, notify }) => {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const renameInput = useRef<HTMLInputElement>(null);
  const [crossQ, setCrossQ] = useState('');
  const [crossBusy, setCrossBusy] = useState(false);
  const [crossErr, setCrossErr] = useState<string | null>(null);
  const [crossRes, setCrossRes] = useState<CrossDocResponse | null>(null);

  const askAllDocs = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = crossQ.trim();
    if (!q || crossBusy) return;
    setCrossBusy(true);
    setCrossErr(null);
    try {
      setCrossRes(await api.askAll(q, true));
    } catch (err: any) {
      setCrossErr(err?.message || 'Cross-document search failed.');
    } finally {
      setCrossBusy(false);
    }
  };

  // Focus the rename field with the old name selected, so typing replaces it.
  useEffect(() => {
    if (!editingId) return;
    const timer = setTimeout(() => {
      const input = renameInput.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(0, input.value.length);
    }, 0);
    return () => clearTimeout(timer);
  }, [editingId]);

  const load = () => {
    setError(null);
    api.documents().then((r) => setDocs(r.documents), (err) => setError(err.message));
  };
  useEffect(load, [refreshKey]);

  const filtered = useMemo(
    () => (docs ?? []).filter((d) => d.name.toLowerCase().includes(query.trim().toLowerCase())),
    [docs, query]
  );

  const startRename = (d: DocumentSummary) => {
    setEditingId(d.id);
    setDraftName(displayName(d.name));
  };

  const saveRename = async (d: DocumentSummary) => {
    const base = draftName.trim();
    setEditingId(null);
    if (!base || base === displayName(d.name)) return;
    const extMatch = d.name.match(/\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i);
    const originalExt = extMatch ? extMatch[0] : '.pdf';
    const name = /\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i.test(base) ? base : `${base}${originalExt}`;
    try {
      await api.renameDocument(d.id, name);
      setDocs((all) => all?.map((x) => (x.id === d.id ? { ...x, name } : x)) ?? null);
      notify('Document renamed.', 'success');
    } catch (err: any) {
      notify(err.message, 'error');
    }
  };

  const remove = async (d: DocumentSummary) => {
    if (!window.confirm(`Delete "${displayName(d.name)}"?\n\nThe PDF and its chat history will be permanently removed.`)) return;
    try {
      await api.deleteDocument(d.id);
      setDocs((all) => all?.filter((x) => x.id !== d.id) ?? null);
      onDeleted(d.id);
      notify('Document deleted.', 'success');
    } catch (err: any) {
      notify(err.message, 'error');
    }
  };

  return (
    <Page
      title="My Documents"
      subtitle={docs ? `${docs.length} document${docs.length === 1 ? '' : 's'} in your library` : 'Your uploaded PDFs'}
      actions={
        <PrimaryButton onClick={onUpload}>
          <UploadCloud className="h-4 w-4" /> Upload new
        </PrimaryButton>
      }
    >
      {error && <ErrorNote message={error} onRetry={load} />}
      {!docs && !error && <Spinner />}

      <Card className="mb-5 border-blue-200/80 bg-gradient-to-br from-blue-50/80 via-white to-cyan-50/60 p-4 dark:border-blue-800/60 dark:from-[#0f1d40] dark:via-[#0f1a36] dark:to-[#0c203a]">
        <div className="mb-2.5 flex items-center gap-2">
          <span className="brand-mark inline-flex h-6 w-6 items-center justify-center rounded-md">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-blue-50">Ask across all documents</h2>
          <span className="badge ml-auto">Hybrid RAG</span>
        </div>
        <form onSubmit={askAllDocs} className="flex flex-col gap-2 sm:flex-row">
          <input
            value={crossQ}
            onChange={(e) => setCrossQ(e.target.value)}
            placeholder="Ask one question across all your PDFs & samples (e.g. Compare solar capacity and wind tolerance)…"
            aria-label="Ask across all documents"
            className="input flex-1"
          />
          <PrimaryButton type="submit" disabled={crossBusy || !crossQ.trim()}>
            {crossBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {crossBusy ? 'Searching…' : 'Search all'}
          </PrimaryButton>
        </form>
        {crossErr && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{crossErr}</p>}
        {crossRes && (
          <div className="mt-3 space-y-2.5 rounded-lg border border-blue-200/70 bg-white/85 p-3.5 dark:border-blue-800/60 dark:bg-[#091229]/85">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-blue-200/70">
              <span className="badge">
                {crossRes.retrieval.mode === 'hybrid-pgvector' ? 'Hybrid RAG · pgvector' : crossRes.retrieval.mode === 'hybrid-sqlite' ? 'Hybrid RAG' : 'Keyword'}
              </span>
              <span>
                {crossRes.retrieval.chunksUsed} matched chunks across {crossRes.retrieval.documentsSearched} PDFs
              </span>
              <button type="button" onClick={() => setCrossRes(null)} className="ml-auto text-zinc-400 hover:text-zinc-700 dark:hover:text-blue-200" aria-label="Clear cross-document result">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="text-sm leading-6 text-zinc-800 dark:text-blue-50">
              <MarkdownView content={crossRes.answer} />
            </div>
            {crossRes.sources.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {crossRes.sources.map((s) => (
                  <button
                    key={`${s.documentId}:${s.page}`}
                    type="button"
                    onClick={() => onOpenDocument(s.documentId)}
                    title={s.excerpt}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/80 px-2 py-1 text-xs font-medium text-blue-700 transition-colors hover:border-blue-400 hover:bg-blue-100 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-sky-300 dark:hover:bg-blue-900/60"
                  >
                    <FileText className="h-3 w-3" />
                    <span className="max-w-[160px] truncate">{displayName(s.documentName)}</span>
                    <span className="opacity-70">· p.{s.page}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {docs && docs.length === 0 && (
        <Card>
          <EmptyState
            icon={FolderOpen}
            title="Your library is empty"
            text="Upload a PDF, Word, Excel, PowerPoint or image file to ask questions about it. It will be saved to your account."
            action={
              <PrimaryButton onClick={onUpload}>
                <UploadCloud className="h-4 w-4" /> Upload your first document
              </PrimaryButton>
            }
          />
        </Card>
      )}

      {docs && docs.length > 0 && (
        <>
          <div className="relative mb-4 max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search documents…"
              aria-label="Search documents"
              className="w-full rounded-lg border border-zinc-200 bg-white py-2.5 pr-3 pl-10 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:ring-2 focus:ring-zinc-900/10 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>

          {filtered.length === 0 ? (
            <p className="py-10 text-center text-sm text-zinc-500">No documents match “{query}”.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((d) => (
                <Card key={d.id} className={`group flex flex-col p-4 transition ${d.id === activeDocId ? 'border-zinc-400 dark:border-zinc-600' : ''}`}>
                  <div className="flex items-start gap-3">
                    <DocIcon id={d.id} />
                    <div className="min-w-0 flex-1">
                      {editingId === d.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            saveRename(d);
                          }}
                          className="flex items-center gap-1"
                        >
                          <input
                            ref={renameInput}
                            value={draftName}
                            onChange={(e) => setDraftName(e.target.value)}
                            onKeyDown={(e) => e.key === 'Escape' && setEditingId(null)}
                            aria-label="Document name"
                            className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2 py-1 text-sm focus:outline-none dark:bg-zinc-900"
                          />
                          <button type="submit" className="icon-btn h-7 w-7" aria-label="Save name">
                            <Check className="h-4 w-4" />
                          </button>
                          <button type="button" onClick={() => setEditingId(null)} className="icon-btn h-7 w-7" aria-label="Cancel rename">
                            <X className="h-4 w-4" />
                          </button>
                        </form>
                      ) : (
                        <p className="line-clamp-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100" title={d.name}>
                          {displayName(d.name)}
                        </p>
                      )}
                      <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                        {d.sourceType && d.sourceType !== 'pdf' ? `${SOURCE_LABEL[d.sourceType]} · ` : ''}
                        {d.pageCount} {d.pageCount === 1 ? 'page' : 'pages'} · {formatBytes(d.size)} · added {timeAgo(d.createdAt)}
                      </p>
                    </div>
                  </div>

                  {d.summary && <p className="mt-3 line-clamp-2 text-[13px] leading-5 text-zinc-600 dark:text-zinc-400">{d.summary}</p>}

                  <div className="mt-auto flex items-center gap-1 pt-4">
                    <span className="badge mr-auto">
                      <MessageSquareText className="h-3 w-3" />
                      {d.questionCount ?? 0} question{d.questionCount === 1 ? '' : 's'}
                    </span>
                    <button onClick={() => startRename(d)} className="icon-btn" title="Rename" aria-label={`Rename ${d.name}`}>
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button onClick={() => remove(d)} className="icon-btn hover:!text-red-600" title="Delete" aria-label={`Delete ${d.name}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => onOpenDocument(d.id)}
                      className="btn-secondary ml-1 px-2.5 py-1 text-xs"
                    >
                      Open chat
                    </button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  );
};
