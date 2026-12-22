import React from 'react';
import { MessagesSquare } from 'lucide-react';
import { adminApi } from '../../utils/adminApi.ts';
import { displayName, timeAgo } from '../../utils/formatters.ts';
import { Avatar, Card, EmptyState, ErrorNote, Page, Spinner } from '../pages/ui.tsx';
import { SearchBox, StatusDot, useAdminList } from './AdminUsersPage.tsx';

export const AdminActivityPage: React.FC = () => {
  const { query, setQuery, items, error, reload } = useAdminList((q) => adminApi.activity(q).then((r) => r.items));
  const notFound = (items ?? []).filter((i) => i.answeredFromDocument === false).length;

  return (
    <Page
      title="Activity"
      subtitle={
        items
          ? `${items.length} recent question${items.length === 1 ? '' : 's'}${notFound ? ` · ${notFound} not answerable from the document` : ''}`
          : 'Questions asked across all users.'
      }
    >
      <div className="mb-4 flex">
        <SearchBox value={query} onChange={setQuery} placeholder="Search questions, user name or email" />
      </div>

      {error && <ErrorNote message={error} onRetry={reload} />}
      {!items && !error && <Spinner />}

      {items && items.length === 0 && (
        <Card>
          {query ? (
            <p className="py-12 text-center text-sm text-zinc-500">Nothing matches “{query}”.</p>
          ) : (
            <EmptyState icon={MessagesSquare} title="No activity yet" text="Questions users ask will be listed here." />
          )}
        </Card>
      )}

      {items && items.length > 0 && (
        <Card>
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {items.map((a) => (
              <li key={a.id} className="flex items-start gap-3 px-4 py-3">
                <Avatar name={a.user.name} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-zinc-900 dark:text-zinc-100">{a.question}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">{a.user.name}</span>
                    <span>·</span>
                    <span className="truncate">{displayName(a.documentName)}</span>
                    {a.isSample && <span className="badge">Sample</span>}
                    <span>·</span>
                    <span>{timeAgo(a.timestamp)}</span>
                  </p>
                </div>
                {a.answeredFromDocument === true && <StatusDot tone="green" label="Answered" />}
                {a.answeredFromDocument === false && <StatusDot tone="gray" label="Not in document" />}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
};
