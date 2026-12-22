import React from 'react';
import { FolderOpen, Trash2 } from 'lucide-react';
import type { AdminDocument } from '../../types.ts';
import { adminApi } from '../../utils/adminApi.ts';
import { displayName, formatBytes, timeAgo } from '../../utils/formatters.ts';
import { Card, DocIcon, EmptyState, ErrorNote, Page, Spinner } from '../pages/ui.tsx';
import { SearchBox, useAdminList } from './AdminUsersPage.tsx';

type Notify = (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;

export const AdminDocumentsPage: React.FC<{ notify: Notify }> = ({ notify }) => {
  const { query, setQuery, items: docs, setItems, error, reload } = useAdminList((q) => adminApi.documents(q).then((r) => r.documents));

  const remove = async (d: AdminDocument) => {
    if (!window.confirm(`Delete "${displayName(d.name)}" uploaded by ${d.owner.name}?\n\nThe PDF and its chat history will be permanently removed.`)) return;
    try {
      await adminApi.deleteDocument(d.id);
      setItems((all) => all?.filter((x) => x.id !== d.id) ?? null);
      notify('Document deleted.', 'success');
    } catch (err: any) {
      notify(err.message, 'error');
    }
  };

  const totalSize = (docs ?? []).reduce((n, d) => n + d.size, 0);

  return (
    <Page
      title="All documents"
      subtitle={docs ? `${docs.length} uploaded document${docs.length === 1 ? '' : 's'} · ${formatBytes(totalSize)}` : 'Documents uploaded by every user.'}
    >
      <div className="mb-4 flex">
        <SearchBox value={query} onChange={setQuery} placeholder="Search by document, owner name or email" />
      </div>

      {error && <ErrorNote message={error} onRetry={reload} />}
      {!docs && !error && <Spinner />}

      {docs && docs.length === 0 && (
        <Card>
          {query ? (
            <p className="py-12 text-center text-sm text-zinc-500">No documents match “{query}”.</p>
          ) : (
            <EmptyState icon={FolderOpen} title="No uploads yet" text="Documents users upload will appear here. Sample documents are not listed." />
          )}
        </Card>
      )}

      {docs && docs.length > 0 && (
        <Card className="overflow-hidden">
          <div className="scroll-thin overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                <tr>
                  <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">Document</th>
                  <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">Owner</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-zinc-500 dark:text-zinc-400">Pages</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-zinc-500 dark:text-zinc-400">Size</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-zinc-500 dark:text-zinc-400">Questions</th>
                  <th className="px-4 py-2.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">Uploaded</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {docs.map((d) => (
                  <tr key={d.id} className="transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <DocIcon size="sm" />
                        <span className="max-w-[260px] truncate text-zinc-900 dark:text-zinc-100" title={d.name}>
                          {displayName(d.name)}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="truncate text-zinc-800 dark:text-zinc-200">{d.owner.name}</p>
                      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{d.owner.email}</p>
                    </td>
                    <td className="px-4 py-2.5 text-right text-zinc-700 tabular-nums dark:text-zinc-300">{d.pageCount}</td>
                    <td className="px-4 py-2.5 text-right text-zinc-500 tabular-nums">{formatBytes(d.size)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      <span className="text-zinc-700 dark:text-zinc-300">{d.questions}</span>
                    </td>
                    <td className="px-4 py-2.5 text-zinc-500 dark:text-zinc-400">{timeAgo(d.createdAt)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button onClick={() => remove(d)} className="icon-btn hover:!text-red-600" title="Delete document" aria-label={`Delete ${d.name}`}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </Page>
  );
};
