import React, { useEffect, useState } from 'react';
import { BookMarked, ChevronRight, FileStack, FolderOpen, History, MessageSquareText, Search, UploadCloud, Zap } from 'lucide-react';
import type { DashboardData, User } from '../../types.ts';
import { api } from '../../utils/api.ts';
import { displayName, formatBytes, SOURCE_LABEL, timeAgo } from '../../utils/formatters.ts';
import type { View } from '../../utils/router.ts';
import { Card, DocIcon, EmptyState, ErrorNote, Page, PrimaryButton, SectionTitle, Spinner, StatTile, TextLink } from './ui.tsx';

interface Props {
  user: User;
  onOpenDocument: (id: string, chatId?: string) => void;
  onNavigate: (view: View) => void;
  onUpload: () => void;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const DashboardPage: React.FC<Props> = ({ user, onOpenDocument, onNavigate, onUpload }) => {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    api.dashboard().then(setData, (err) => setError(err.message));
  };
  useEffect(load, []);

  return (
    <Page
      title={`${greeting()}, ${user.name.split(' ')[0]}`}
      subtitle="An overview of your documents and recent questions."
      actions={
        <PrimaryButton onClick={onUpload}>
          <UploadCloud className="h-4 w-4" /> Upload document
        </PrimaryButton>
      }
    >
      {error && <ErrorNote message={error} onRetry={load} />}
      {!data && !error && <Spinner />}

      {data && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Documents" value={data.stats.documents.toLocaleString()} icon={FolderOpen} />
            <StatTile label="Pages uploaded" value={data.stats.pages.toLocaleString()} icon={FileStack} />
            <StatTile label="Questions asked" value={data.stats.questions.toLocaleString()} icon={MessageSquareText} />
            <StatTile label="This week" value={data.stats.questionsThisWeek.toLocaleString()} sub="questions" icon={Zap} />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {[
              { icon: UploadCloud, title: 'Upload a document', text: 'PDF, Word, Excel, PowerPoint or image', onClick: onUpload },
              { icon: BookMarked, title: 'Sample library', text: 'Open a predefined document', onClick: () => onNavigate('library') },
              { icon: Search, title: 'Search history', text: 'Find a previous question', onClick: () => onNavigate('history') },
            ].map(({ icon: Icon, title, text, onClick }) => (
              <button key={title} onClick={onClick} className="group text-left">
                <Card className="flex items-center gap-3 p-3.5 transition-colors group-hover:border-zinc-300 dark:group-hover:border-zinc-700">
                  <Icon className="h-[18px] w-[18px] flex-shrink-0 text-zinc-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</span>
                    <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">{text}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-zinc-300 transition-colors group-hover:text-zinc-500 dark:text-zinc-600" />
                </Card>
              </button>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3">
              <SectionTitle action={<TextLink onClick={() => onNavigate('documents')}>View all</TextLink>}>Recent documents</SectionTitle>
              <Card>
                {data.recentDocuments.length === 0 ? (
                  <EmptyState title="No documents yet" text="Upload a document or open a sample to get started." action={<PrimaryButton onClick={onUpload}>Upload document</PrimaryButton>} />
                ) : (
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {data.recentDocuments.map((d) => (
                      <li key={d.id}>
                        <button onClick={() => onOpenDocument(d.id)} className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                          <DocIcon />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">{displayName(d.name)}</p>
                            <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                              {d.pageCount} {d.pageCount === 1 ? 'page' : 'pages'} · {formatBytes(d.size)} · opened {timeAgo(d.lastOpenedAt)}
                            </p>
                          </div>
                          {d.isSample && <span className="badge">Sample</span>}
                          {d.sourceType && d.sourceType !== 'pdf' && <span className="badge">{SOURCE_LABEL[d.sourceType]}</span>}
                          <ChevronRight className="h-4 w-4 text-zinc-300 group-hover:text-zinc-500 dark:text-zinc-600" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>

            <div className="lg:col-span-2">
              <SectionTitle action={<TextLink onClick={() => onNavigate('history')}>View all</TextLink>}>Recent searches</SectionTitle>
              <Card>
                {data.recentSearches.length === 0 ? (
                  <EmptyState icon={History} title="No searches yet" text="Questions you ask will appear here." />
                ) : (
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {data.recentSearches.map((h) => (
                      <li key={h.id}>
                        <button onClick={() => onOpenDocument(h.documentId, h.chatId)} className="w-full px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                          <p className="line-clamp-2 text-sm text-zinc-800 dark:text-zinc-200">{h.question}</p>
                          <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                            {displayName(h.documentName)} · {timeAgo(h.timestamp)}
                          </p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
};
