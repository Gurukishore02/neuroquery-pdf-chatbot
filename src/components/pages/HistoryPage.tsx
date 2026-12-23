import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, History, Search, Trash2 } from 'lucide-react';
import type { HistoryItem } from '../../types.ts';
import { api } from '../../utils/api.ts';
import { displayName } from '../../utils/formatters.ts';
import { Card, EmptyState, ErrorNote, Page, SecondaryButton, Spinner } from './ui.tsx';

interface Props {
  onOpenDocument: (id: string, chatId?: string) => void;
  notify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}

export const HistoryPage: React.FC<Props> = ({ onOpenDocument, notify }) => {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  // Server-side search, debounced.
  useEffect(() => {
    const t = setTimeout(() => {
      setError(null);
      api.history(query.trim()).then((r) => setItems(r.items), (err) => setError(err.message));
    }, query ? 250 : 0);
    return () => clearTimeout(t);
  }, [query]);

  const groups = useMemo(() => {
    const map = new Map<string, HistoryItem[]>();
    for (const item of items ?? []) {
      const key = dayLabel(item.timestamp);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.entries()];
  }, [items]);

  const clearAll = async () => {
    if (!window.confirm('Clear all search history?\n\nThis also removes the saved chats for every document.')) return;
    try {
      await api.clearHistory();
      setItems([]);
      notify('Search history cleared.', 'success');
    } catch (err: any) {
      notify(err.message, 'error');
    }
  };

  return (
    <Page
      title="Recent Searches"
      subtitle="Every question you've asked, across all your documents."
      actions={
        items && items.length > 0 && !query ? (
          <SecondaryButton onClick={clearAll} className="hover:!border-red-300 hover:!text-red-600">
            <Trash2 className="h-4 w-4" /> Clear history
          </SecondaryButton>
        ) : undefined
      }
    >
      <div className="relative mb-5 max-w-lg">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your questions…"
          aria-label="Search your questions"
          className="w-full rounded-lg border border-zinc-200 bg-white py-2.5 pr-3 pl-10 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:ring-2 focus:ring-zinc-900/10 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
        />
      </div>

      {error && <ErrorNote message={error} />}
      {!items && !error && <Spinner />}

      {items && items.length === 0 && (
        <Card>
          {query ? (
            <p className="py-12 text-center text-sm text-zinc-500">No questions match “{query}”.</p>
          ) : (
            <EmptyState icon={History} title="No searches yet" text="Open a document and ask a question. Your questions will be listed here." />
          )}
        </Card>
      )}

      {groups.length > 0 && (
        <div className="space-y-6">
          {groups.map(([day, list]) => (
            <section key={day}>
              <h2 className="mb-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">{day}</h2>
              <Card>
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {list.map((h) => (
                    <li key={h.id}>
                      <button
                        onClick={() => onOpenDocument(h.documentId, h.chatId)}
                        className="group flex w-full items-center gap-3.5 px-4 py-3 text-left transition hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                      >
                        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-400 dark:border-zinc-800">
                          <Search className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-zinc-900 dark:text-zinc-100">{h.question}</p>
                          <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                            {displayName(h.documentName)}
                            {h.isSample && ' · Sample'} ·{' '}
                            {new Date(h.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                          </p>
                        </div>
                        <ArrowRight className="h-4 w-4 flex-shrink-0 text-zinc-300 transition group-hover:text-zinc-400" />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
};
