import React from 'react';
import { ChevronDown } from 'lucide-react';
import type { AccuracyReport, ClaimStatus } from '../types.ts';
import { safeHttpUrl } from '../utils/formatters.ts';

export function scoreLabel(score: number) {
  return score >= 80 ? 'High' : score >= 60 ? 'Moderate' : 'Low';
}

/** Status colour is the only colour in the panel, used as a small dot. */
const STATUS: Record<ClaimStatus, { label: string; dot: string }> = {
  match: { label: 'Match', dot: 'bg-emerald-500' },
  partial: { label: 'Partial match', dot: 'bg-amber-500' },
  conflict: { label: 'Conflict', dot: 'bg-red-500' },
  document_only: { label: 'Document only', dot: 'bg-zinc-400' },
  web_only: { label: 'Web only', dot: 'bg-zinc-400' },
};

const BEST_SOURCE: Record<AccuracyReport['best']['source'], string> = {
  document: 'Source: document',
  web: 'Source: web',
  combined: 'Source: document and web',
};

function Metric({ label, score, detail }: { label: string; score: number | null; detail: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-zinc-500 dark:text-zinc-400">{label}</span>
        <span className="text-sm font-medium text-zinc-900 tabular-nums dark:text-zinc-100">{score === null ? '—' : `${score}%`}</span>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
        {score !== null && <div className="h-full rounded-full bg-zinc-500 dark:bg-zinc-400" style={{ width: `${Math.max(2, score)}%` }} />}
      </div>
      <p className="mt-1 truncate text-[11px] text-zinc-400" title={detail}>
        {detail}
      </p>
    </div>
  );
}

export const AccuracyPanel: React.FC<{
  accuracy: AccuracyReport;
  sources: { title: string; url: string }[];
  onCite?: (page: number) => void;
}> = ({ accuracy: a, sources, onCite }) => {
  const hasWebSide = a.claims.some((c) => c.web);

  const docDetail =
    a.document.excerptVerified === 'exact'
      ? `Quote verified on page ${a.document.verifiedPage}`
      : a.document.excerptVerified === 'close'
      ? `Quote closely matches page ${a.document.verifiedPage}`
      : a.document.reasons[a.document.reasons.length - 1] ?? '';

  return (
    <section aria-label="Accuracy analysis" className="rounded-md border border-zinc-200 dark:border-zinc-800">
      <div className="px-3.5 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">Accuracy analysis</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            <span className="text-base font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">{a.overall}</span>/100 · {scoreLabel(a.overall)}
          </p>
        </div>

        {a.best.answer && (
          <div className="mt-2.5">
            <p className="text-sm leading-6 text-zinc-800 dark:text-zinc-200">{a.best.answer}</p>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {BEST_SOURCE[a.best.source] ?? BEST_SOURCE.document}
              {a.best.reason ? ` — ${a.best.reason}` : ''}
            </p>
          </div>
        )}

        <div className="mt-3.5 grid gap-4 sm:grid-cols-3">
          <Metric label="Document evidence" score={a.document.score} detail={docDetail} />
          <Metric
            label="Web consensus"
            score={a.web ? a.web.score : null}
            detail={a.web ? `${a.web.sourceCount} source${a.web.sourceCount === 1 ? '' : 's'}` : a.webNotApplicable ? 'Not applicable to this document' : 'Web search off'}
          />
          <Metric
            label="Agreement"
            score={a.agreement ? a.agreement.score : null}
            detail={
              a.agreement
                ? `${a.agreement.matches} match · ${a.agreement.partials} partial · ${a.agreement.conflicts} conflict`
                : a.web
                ? 'No comparable facts'
                : a.webNotApplicable
                ? 'Not applicable'
                : 'Needs web results'
            }
          />
        </div>
      </div>

      {a.claims.length > 0 && (
        <details className="group/claims border-t border-zinc-200 dark:border-zinc-800" open={hasWebSide}>
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">
            Fact check ({a.claims.length})
            <ChevronDown className="ml-auto h-3.5 w-3.5 transition-transform group-open/claims:rotate-180" />
          </summary>
          <ul className="divide-y divide-zinc-100 border-t border-zinc-100 dark:divide-zinc-800 dark:border-zinc-800">
            {a.claims.map((c, i) => (
              <li key={i} className="px-3.5 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">{c.claim}</p>
                  <span className="inline-flex flex-shrink-0 items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                    <span className={`h-1.5 w-1.5 rounded-full ${STATUS[c.status].dot}`} />
                    {STATUS[c.status].label}
                  </span>
                </div>
                <dl className={`mt-1 grid gap-x-4 gap-y-1 text-[13px] leading-5 ${hasWebSide ? 'sm:grid-cols-2' : ''}`}>
                  <div className="min-w-0">
                    <dt className="text-[11px] text-zinc-400">Document</dt>
                    <dd className="text-zinc-700 dark:text-zinc-300">{c.document || <span className="text-zinc-400">Not mentioned</span>}</dd>
                  </div>
                  {hasWebSide && (
                    <div className="min-w-0">
                      <dt className="text-[11px] text-zinc-400">Web</dt>
                      <dd className="text-zinc-700 dark:text-zinc-300">
                        {c.web || <span className="text-zinc-400">Not found</span>}
                        {c.sources.length > 0 && (
                          <span className="ml-1 text-zinc-400">
                            [
                            {c.sources.map((n, k) =>
                              sources[n - 1] && safeHttpUrl(sources[n - 1].url) ? (
                                <React.Fragment key={n}>
                                  {k > 0 && ', '}
                                  <a href={safeHttpUrl(sources[n - 1].url)} target="_blank" rel="noopener noreferrer" title={sources[n - 1].title} className="underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-200">
                                    {n}
                                  </a>
                                </React.Fragment>
                              ) : null
                            )}
                            ]
                          </span>
                        )}
                      </dd>
                    </div>
                  )}
                </dl>
              </li>
            ))}
          </ul>
        </details>
      )}

      <details className="group/why border-t border-zinc-200 dark:border-zinc-800">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2 text-xs text-zinc-500 dark:text-zinc-400">
          How this score is calculated
          <ChevronDown className="ml-auto h-3.5 w-3.5 transition-transform group-open/why:rotate-180" />
        </summary>
        <ul className="list-disc space-y-1 px-3.5 pb-3 pl-8 text-xs text-zinc-600 marker:text-zinc-300 dark:text-zinc-400">
          {a.document.reasons.map((r) => (
            <li key={r}>
              {r.startsWith('Quote verified') && onCite && a.document.verifiedPage ? (
                <button onClick={() => onCite(a.document.verifiedPage!)} className="text-left underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100">
                  {r}
                </button>
              ) : (
                r
              )}
            </li>
          ))}
          {a.web?.reasons.map((r) => <li key={r}>{r}</li>)}
          <li className="list-none pt-1 text-[11px] text-zinc-400 -ml-4">
            Overall combines document evidence (checked by the server against the PDF text), web consensus and agreement between them.
          </li>
        </ul>
      </details>
    </section>
  );
};
