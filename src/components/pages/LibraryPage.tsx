import React, { useEffect, useState } from 'react';
import { BookMarked } from 'lucide-react';
import type { SampleDocumentItem } from '../../types.ts';
import { api } from '../../utils/api.ts';
import { displayName } from '../../utils/formatters.ts';
import { Card, DocIcon, EmptyState, ErrorNote, Page, Spinner } from './ui.tsx';

export const LibraryPage: React.FC<{ onOpenDocument: (id: string) => void }> = ({ onOpenDocument }) => {
  const [samples, setSamples] = useState<SampleDocumentItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    api.samples().then((r) => setSamples(r.samples), (err) => setError(err.message));
  };
  useEffect(load, []);

  return (
    <Page title="Sample library" subtitle="Predefined documents you can open and question right away.">
      {error && <ErrorNote message={error} onRetry={load} />}
      {!samples && !error && <Spinner />}
      {samples && samples.length === 0 && (
        <Card>
          <EmptyState icon={BookMarked} title="No sample documents" text="No predefined documents are available." />
        </Card>
      )}
      {samples && samples.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {samples.map((s) => (
            <Card key={s.id} className="flex flex-col p-5">
              <div className="flex items-start gap-3">
                <DocIcon />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{displayName(s.name)}</h3>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {s.category} · {s.pageCount} {s.pageCount === 1 ? 'page' : 'pages'}
                  </p>
                </div>
              </div>
              <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{s.description}</p>
              <p className="mt-4 mb-1.5 text-xs font-medium text-zinc-500">Example questions</p>
              <ul className="space-y-1 text-[13px] text-zinc-600 dark:text-zinc-400">
                {s.suggestedQuestions.slice(0, 2).map((q) => (
                  <li key={q} className="line-clamp-1">
                    {q}
                  </li>
                ))}
              </ul>
              <div className="mt-auto pt-5">
                <button onClick={() => onOpenDocument(s.id)} className="btn-secondary w-full">
                  Open document
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
};
