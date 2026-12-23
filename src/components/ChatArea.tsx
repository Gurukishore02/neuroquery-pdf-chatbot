import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  Copy,
  FileQuestion,
  FileText,
  Globe,
  ImageIcon,
  Info,
  KeyRound,
  Lightbulb,
  Scale,
  RotateCcw,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import type { AnswerFigure, ChatMessage, DocumentInfo, FigureBox, HealthStatus, WebFindings } from '../types.ts';
import { getWebSearch, setWebSearch } from '../utils/prefs.ts';
import { MarkdownView } from './MarkdownView.tsx';
import { AccuracyPanel } from './AccuracyPanel.tsx';
import { displayName, safeHttpUrl } from '../utils/formatters.ts';
import { apiUrl } from '../utils/api.ts';

interface ChatAreaProps {
  doc: DocumentInfo | null;
  chatKey?: string | null;
  messages: ChatMessage[];
  isAsking: boolean;
  isBooting: boolean;
  health: HealthStatus | null;
  onAsk: (question: string) => void;
  onRetry: (message: ChatMessage) => void;
  onStop: () => void;
  onCite: (page: number, excerpt?: string, box?: FigureBox) => void;
  onOpenLibrary: () => void;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  doc,
  chatKey,
  messages,
  isAsking,
  isBooting,
  health,
  onAsk,
  onRetry,
  onStop,
  onCite,
  onOpenLibrary,
}) => {
  const [input, setInput] = useState('');
  const [webOn, setWebOn] = useState(getWebSearch);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages.length, isAsking]);

  // Auto-grow the composer.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  // Reset the draft and focus the composer when the document or active chat changes.
  useEffect(() => {
    setInput('');
    if (doc && window.matchMedia('(pointer: fine)').matches) textareaRef.current?.focus();
  }, [doc?.id, chatKey]);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = input.trim();
    if (!q || !doc || isAsking) return;
    setInput('');
    onAsk(q);
  };

  const missingKey = health?.reachable && !health.hasApiKey;
  const offline = health && !health.reachable;

  return (
    <div className=" flex h-full min-h-0 flex-col bg-white dark:bg-zinc-950">
      <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full max-w-3xl flex-col px-4 py-8 sm:px-8">
          {isBooting && messages.length === 0 ? (
            <BootSkeleton />
          ) : !doc ? (
            <NoDocument onOpenLibrary={onOpenLibrary} />
          ) : messages.length === 0 ? (
            <EmptyState doc={doc} onAsk={onAsk} disabled={isAsking} />
          ) : (
            <div className="space-y-8">
              {messages.map((m) =>
                m.role === 'user' ? (
                  <UserMessage key={m.id} message={m} />
                ) : (
                  <AssistantMessage
                    key={m.id}
                    message={m}
                    onCite={onCite}
                    onAsk={onAsk}
                    onRetry={onRetry}
                    disabled={isAsking}
                  />
                )
              )}
              {isAsking && <Thinking web={webOn} hasFigures={!!doc?.figures?.length} />}
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="flex-shrink-0 px-4 pb-4 sm:px-8">
        <div className="mx-auto max-w-3xl">
          {(missingKey || offline) && (
            <div className="mb-2 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              {offline ? <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" /> : <KeyRound className="mt-0.5 h-4 w-4 flex-shrink-0" />}
              <p>
                {offline ? (
                  'Cannot reach the NeuroQuery server. Make sure it is running.'
                ) : (
                  <>
                    Answers need a Groq API key. Add <code className="font-mono font-semibold">GROQ_API_KEY</code> to{' '}
                    <code className="font-mono font-semibold">.env.local</code> and restart the server. You can still browse the PDF.
                  </>
                )}
              </p>
            </div>
          )}

          <form
            onSubmit={submit}
            className="flex items-end gap-2 rounded-lg border border-zinc-300 bg-white p-1.5 transition-colors focus-within:border-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:focus-within:border-zinc-600"
          >
            <button
              type="button"
              onClick={() => setWebOn((v) => (setWebSearch(!v), !v))}
              aria-pressed={webOn}
              title={webOn ? 'Web search is on: answers compare the document with the internet' : 'Web search is off: answers use only the document'}
              className={`mb-0.5 inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
                webOn
                  ? 'border-zinc-300 bg-zinc-100 text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
              }`}
            >
              <Globe className="h-4 w-4" />
              <span className="hidden sm:inline">Web {webOn ? 'on' : 'off'}</span>
            </button>
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              disabled={!doc}
              rows={1}
              aria-label="Ask a question about the document"
              placeholder={doc ? "Ask a question about this document…" : 'Open a PDF to start asking questions'}
              className="max-h-[180px] min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-sm leading-6 text-zinc-900 placeholder:text-zinc-400 focus:outline-none disabled:cursor-not-allowed dark:text-zinc-100"
            />
            {isAsking ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                title="Stop"
                className="mb-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border border-zinc-300 text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() || !doc}
                aria-label="Send question"
                title="Send (Enter)"
                className="mb-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-zinc-900 text-white transition-colors hover:bg-zinc-700 disabled:bg-zinc-100 disabled:text-zinc-400 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-600"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </form>
          <p className="mt-2 hidden text-center text-xs text-zinc-400 sm:block">
            Answers are grounded in this PDF with page citations{webOn ? ', and compared with cited web sources' : ''}.{' '}
            <kbd className="font-sans">Shift</kbd> + <kbd className="font-sans">Enter</kbd> for a new line.
          </p>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------------- */

function EmptyState({ doc, onAsk, disabled }: { doc: DocumentInfo; onAsk: (q: string) => void; disabled: boolean }) {
  return (
    <div className="my-auto animate-rise py-6">
      <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        <FileText className="h-5 w-5" />
      </div>
      <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">{displayName(doc.name)}</h1>
      <p className="mt-2 max-w-xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">
        {doc.summary || 'Ask a question and get an answer grounded in this document, with the exact pages it came from.'}
      </p>

      {doc.suggestedQuestions.length > 0 && (
        <>
          <p className="mt-8 mb-2.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">Suggested questions</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {doc.suggestedQuestions.map((q) => (
              <button
                key={q}
                disabled={disabled}
                onClick={() => onAsk(q)}
                className="rounded-md border border-zinc-200 px-3.5 py-3 text-left text-sm leading-snug text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-900"
              >
                {q}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function NoDocument({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  return (
    <div className="my-auto animate-rise py-10 text-center">
      <div className="mx-auto mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 dark:border-zinc-800">
        <Upload className="h-5 w-5" />
      </div>
      <h1 className="text-xl font-semibold tracking-tight">Chat with any PDF</h1>
      <p className="mx-auto mt-2 max-w-md text-[15px] text-zinc-500 dark:text-zinc-400">
        Upload a document or open a sample. Every answer is grounded in the PDF and linked to the page it came from.
      </p>
      <button
        onClick={onOpenLibrary}
        className="btn-primary mt-6"
      >
        <Upload className="h-4 w-4" /> Open a PDF
      </button>
    </div>
  );
}

function BootSkeleton() {
  return (
    <div className="my-auto space-y-4 py-6" aria-busy="true" aria-label="Loading">
      <div className="h-11 w-11 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-7 w-2/3 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-4 w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-4 w-4/5 animate-pulse rounded bg-zinc-100 dark:bg-zinc-900" />
    </div>
  );
}

function UserMessage({ message }: { message: ChatMessage }) {
  return (
    <div className="flex animate-rise justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-zinc-100 px-3.5 py-2 text-sm leading-6 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100">
        {message.text}
      </p>
    </div>
  );
}

function Avatar() {
  return (
    <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
      <Sparkles className="h-3.5 w-3.5" />
    </div>
  );
}

function Thinking({ web, hasFigures }: { web: boolean; hasFigures: boolean }) {
  // The server runs these steps; we show their typical order and timing so the wait feels purposeful.
  const steps = [
    { label: 'Reading the relevant pages', at: 0 },
    ...(hasFigures ? [{ label: 'Looking at diagrams', at: 1.5 }] : []),
    ...(web ? [{ label: 'Searching the web', at: 2.5 }] : []),
    { label: web ? 'Comparing the document with the web' : 'Writing the answer', at: web ? 9 : 3 },
  ];
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const t = setInterval(() => setElapsed((Date.now() - start) / 1000), 300);
    return () => clearInterval(t);
  }, []);
  const current = steps.reduce((idx, s, i) => (elapsed >= s.at ? i : idx), 0);

  return (
    <div className="flex animate-fade-in gap-3.5" role="status" aria-live="polite">
      <Avatar />
      <div className="space-y-1.5 pt-1">
        {steps.map((s, i) => (
          <div
            key={s.label}
            className={`flex items-center gap-2 text-sm transition ${
              i < current ? 'text-zinc-400 dark:text-zinc-500' : i === current ? 'text-zinc-700 dark:text-zinc-200' : 'text-zinc-300 dark:text-zinc-600'
            }`}
          >
            {i < current ? (
              <Check className="h-3.5 w-3.5" />
            ) : i === current ? (
              <span className="flex gap-0.5">
                {[0, 1, 2].map((k) => (
                  <span key={k} className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-zinc-500" style={{ animationDelay: `${k * 160}ms` }} />
                ))}
              </span>
            ) : (
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
            )}
            {s.label}
            {i === current && '…'}
          </div>
        ))}
      </div>
    </div>
  );
}

function AssistantMessage({
  message: m,
  onCite,
  onAsk,
  onRetry,
  disabled,
}: {
  message: ChatMessage;
  onCite: (page: number, excerpt?: string, box?: FigureBox) => void;
  onAsk: (q: string) => void;
  onRetry: (m: ChatMessage) => void;
  disabled: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard can be unavailable (insecure context / permissions); ignore */
    }
  };

  if (m.isError) {
    return (
      <div className="flex animate-rise gap-3.5">
        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-red-100 text-red-600 dark:bg-red-950 dark:text-red-400">
          <AlertTriangle className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1 rounded-lg border border-red-200 bg-red-50 px-4 py-3 dark:border-red-900/50 dark:bg-red-950/30">
          <p className="text-sm font-medium text-red-800 dark:text-red-200">Couldn't answer that</p>
          <p className="mt-0.5 text-sm text-red-700/90 dark:text-red-300/90">{m.text}</p>
          {m.retryQuestion && (
            <button
              onClick={() => onRetry(m)}
              disabled={disabled}
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900 dark:bg-transparent dark:text-red-300 dark:hover:bg-red-950"
            >
              <RotateCcw className="h-3 w-3" /> Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const pages = m.pageNumbers ?? [];

  return (
    <div className="group flex animate-rise gap-3.5">
      <Avatar />
      <div className="min-w-0 flex-1 space-y-4">
        {m.topic && <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{m.topic}</p>}

        <MarkdownView content={m.text} className="text-zinc-800 dark:text-zinc-200" />

        {m.example && (
          <div className="rounded-md border border-zinc-200 bg-zinc-50 px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-900">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
              <Lightbulb className="h-3.5 w-3.5" /> Example
            </p>
            <MarkdownView content={m.example} className="!text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
          </div>
        )}

        {m.figures && m.figures.length > 0 && <FigureCards figures={m.figures} onCite={onCite} />}

        {m.isFoundInDocument === false && (
          <div className="flex items-center gap-2 rounded-md border border-zinc-200 px-3 py-2 text-[13px] text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
            <FileQuestion className="h-4 w-4 flex-shrink-0" />
            Not found in this document.
          </div>
        )}

        {m.relevantExcerpt && (
          <button
            onClick={() => pages[0] && onCite(pages[0], m.relevantExcerpt)}
            disabled={!pages[0]}
            className="block w-full border-l-2 border-zinc-300 py-1 pl-3.5 text-left transition-colors enabled:hover:border-zinc-500 dark:border-zinc-700 dark:enabled:hover:border-zinc-500"
            title={pages[0] ? `Show on page ${pages[0]}` : undefined}
          >
            <span className="text-[13px] leading-6 text-zinc-600 italic dark:text-zinc-400">“{m.relevantExcerpt}”</span>
          </button>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {pages.map((pg) => (
            <button
              key={pg}
              onClick={() => onCite(pg, m.relevantExcerpt)}
              title={`Open page ${pg}`}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-0.5 text-xs font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
            >
              <FileText className="h-3 w-3" /> Page {pg}
            </button>
          ))}
          <button
            onClick={copy}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-zinc-400 opacity-100 transition hover:text-zinc-700 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 dark:hover:text-zinc-200"
            aria-label="Copy answer"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        {m.accuracy && (m.accuracy.web || m.accuracy.claims.length > 0) && (
          <AccuracyPanel accuracy={m.accuracy} sources={m.web?.sources ?? []} onCite={(pg) => onCite(pg, m.relevantExcerpt)} />
        )}

        {m.web && <WebSection web={m.web} />}

        {m.notes && m.notes.length > 0 && (
          <div className="space-y-1">
            {m.notes.map((n) => (
              <p key={n} className="flex items-start gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                <Info className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" /> {n}
              </p>
            ))}
          </div>
        )}

        {m.suggestedFollowUps && m.suggestedFollowUps.length > 0 && (
          <div className="flex flex-col items-start gap-1 border-t border-zinc-100 pt-3 dark:border-zinc-800">
            {m.suggestedFollowUps.map((q) => (
              <button
                key={q}
                disabled={disabled}
                onClick={() => onAsk(q)}
                className="text-left text-sm text-zinc-500 transition-colors hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <span className="mr-1.5 text-zinc-300 dark:text-zinc-600">→</span>
                {q}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */

function FigureCards({ figures, onCite }: { figures: AnswerFigure[]; onCite: (page: number, excerpt?: string, box?: FigureBox) => void }) {
  return (
    <div className="space-y-3">
      {figures.map((f) => (
        <figure key={f.id} className="overflow-hidden rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-2 border-b border-zinc-200 px-3.5 py-2 dark:border-zinc-800">
            <ImageIcon className="h-4 w-4 text-zinc-400" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800 dark:text-zinc-100">{f.title}</span>
            <button
              onClick={() => onCite(f.page, undefined, f.box)}
              className="flex-shrink-0 text-xs font-medium text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              title="Show this diagram in the document"
            >
              Page {f.page} ↗
            </button>
          </div>
          <button onClick={() => onCite(f.page, undefined, f.box)} className="block w-full bg-zinc-50 p-3 dark:bg-zinc-950" title="Show in document">
            <img src={apiUrl(f.url)} alt={f.title} loading="lazy" className="mx-auto max-h-80 object-contain" />
          </button>
          <figcaption className="border-t border-zinc-200 px-3.5 py-3 dark:border-zinc-800">
            <p className="mb-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">What this diagram shows</p>
            <MarkdownView content={f.explanation} className="!text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

/** Agreement shown as a small status dot + label; colour only where it carries meaning. */
const AGREEMENT: Record<WebFindings['agreement'], { label: string; dot: string }> = {
  agrees: { label: 'Web agrees with the document', dot: 'bg-emerald-500' },
  differs: { label: 'Web differs from the document', dot: 'bg-red-500' },
  adds: { label: 'Web adds context', dot: 'bg-zinc-400' },
  unrelated: { label: 'Web covers a different angle', dot: 'bg-amber-500' },
};

function WebSection({ web }: { web: WebFindings }) {
  const badge = AGREEMENT[web.agreement] ?? AGREEMENT.adds;
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  };
  return (
    <div className="overflow-hidden rounded-md border border-zinc-200 dark:border-zinc-800">
      {web.comparison && (
        <div className="px-3.5 py-3">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <Scale className="h-3.5 w-3.5 text-zinc-400" />
            <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">Document vs. web</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
              {badge.label}
            </span>
          </div>
          <MarkdownView content={web.comparison} className="!text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
        </div>
      )}
      {web.summary && (
        <details className="group/web border-t border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">
            <Globe className="h-3.5 w-3.5 text-zinc-400" /> From the web
            <span className="ml-auto text-[11px] text-zinc-400 group-open/web:hidden">Show</span>
          </summary>
          <MarkdownView content={web.summary} className="mt-2 !text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
        </details>
      )}
      {web.sources.length > 0 && (
        <ol className="space-y-1 border-t border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800">
          {web.sources.map((src, i) => (
            <li key={src.url} className="flex items-baseline gap-2 text-xs">
              <span className="w-4 flex-shrink-0 text-right text-zinc-400 tabular-nums">{i + 1}.</span>
              <a
                href={safeHttpUrl(src.url) ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                title={src.url}
                className="min-w-0 truncate text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900 hover:decoration-zinc-500 dark:text-zinc-300 dark:decoration-zinc-600 dark:hover:text-zinc-100"
              >
                {src.title || host(src.url)}
              </a>
              <span className="flex-shrink-0 text-zinc-400">{host(src.url)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
