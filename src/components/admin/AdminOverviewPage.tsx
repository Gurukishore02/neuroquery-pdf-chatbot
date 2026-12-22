import React, { useEffect, useState } from 'react';
import { FileStack, HardDrive, MessageSquareText, Users } from 'lucide-react';
import type { AdminOverview } from '../../types.ts';
import { adminApi } from '../../utils/adminApi.ts';
import { displayName, formatBytes, timeAgo } from '../../utils/formatters.ts';
import type { View } from '../../utils/router.ts';
import { Avatar, Card, ErrorNote, Page, SectionTitle, Spinner, StatTile, TextLink } from '../pages/ui.tsx';

/** 14-day bar chart of questions, with new-user counts underneath. Plain CSS, no chart library. */
function ActivityChart({ daily }: { daily: AdminOverview['daily'] }) {
  const max = Math.max(1, ...daily.map((d) => d.questions));
  const totalQ = daily.reduce((n, d) => n + d.questions, 0);
  const totalS = daily.reduce((n, d) => n + d.signups, 0);

  return (
    <Card className="p-4">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">Questions per day, last 14 days</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {totalQ} questions · {totalS} new users
        </p>
      </div>

      <div className="flex h-36 items-end gap-1.5" role="img" aria-label={`Bar chart of questions per day over the last 14 days, ${totalQ} in total`}>
        {daily.map((d) => {
          const date = new Date(`${d.date}T12:00:00`);
          return (
            <div key={d.date} className="group relative flex h-full flex-1 flex-col items-center justify-end">
              <div className="pointer-events-none absolute -top-1 z-10 -translate-y-full rounded bg-zinc-900 px-2 py-1 text-[11px] whitespace-nowrap text-white opacity-0 transition-opacity group-hover:opacity-100 dark:bg-zinc-100 dark:text-zinc-900">
                {date.toLocaleDateString([], { month: 'short', day: 'numeric' })}: {d.questions} questions, {d.signups} new users
              </div>
              <div
                className={`w-full rounded-sm transition-colors ${d.questions ? 'bg-zinc-400 group-hover:bg-zinc-600 dark:bg-zinc-600 dark:group-hover:bg-zinc-400' : 'bg-zinc-100 dark:bg-zinc-800'}`}
                style={{ height: d.questions ? `${Math.max(4, (d.questions / max) * 100)}%` : '2px' }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex gap-1.5 border-t border-zinc-100 pt-1.5 dark:border-zinc-800">
        {daily.map((d) => (
          <div key={d.date} className="flex-1 text-center">
            <p className="text-[10px] text-zinc-400 tabular-nums">{new Date(`${d.date}T12:00:00`).getDate()}</p>
            <p className="text-[10px] text-zinc-500 tabular-nums" title="New users">
              {d.signups ? `+${d.signups}` : ''}
            </p>
          </div>
        ))}
      </div>
      <p className="mt-1 text-[10px] text-zinc-400">Bottom row: new users per day.</p>
    </Card>
  );
}

export const AdminOverviewPage: React.FC<{ onNavigate: (v: View) => void }> = ({ onNavigate }) => {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    adminApi.overview().then(setData, (err) => setError(err.message));
  };
  useEffect(load, []);

  const t = data?.totals;

  return (
    <Page title="Overview" subtitle="Usage across all accounts.">
      {error && <ErrorNote message={error} onRetry={load} />}
      {!data && !error && <Spinner />}

      {data && t && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Users" value={t.users.toLocaleString()} sub={`${t.activeUsers7d} active this week`} icon={Users} />
            <StatTile label="Documents uploaded" value={t.documents.toLocaleString()} sub={`${t.pages.toLocaleString()} pages`} icon={FileStack} />
            <StatTile label="Questions asked" value={t.questions.toLocaleString()} sub={`${t.questionsToday} today`} icon={MessageSquareText} />
            <StatTile label="Storage used" value={formatBytes(t.storageBytes)} sub={`${t.admins} admin${t.admins === 1 ? '' : 's'} · ${t.disabledUsers} disabled`} icon={HardDrive} />
          </div>

          <div className="grid gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3">
              <SectionTitle>Activity</SectionTitle>
              <ActivityChart daily={data.daily} />
            </div>

            <div className="lg:col-span-2">
              <SectionTitle>Most-asked documents</SectionTitle>
              <Card>
                {data.topDocuments.length === 0 ? (
                  <p className="p-6 text-center text-sm text-zinc-500">No questions yet.</p>
                ) : (
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {data.topDocuments.map((d) => (
                      <li key={d.id} className="px-4 py-3">
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate text-zinc-800 dark:text-zinc-200">{displayName(d.name)}</span>
                          <span className="flex-shrink-0 text-xs text-zinc-500 tabular-nums">{d.questions}</span>
                        </div>
                        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                          <div className="h-full rounded-full bg-zinc-400 dark:bg-zinc-500" style={{ width: `${(d.questions / data.topDocuments[0].questions) * 100}%` }} />
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-400">
                          {d.users} user{d.users === 1 ? '' : 's'}
                          {d.isSample ? ' · sample' : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3">
              <SectionTitle action={<TextLink onClick={() => onNavigate('admin-activity')}>View all</TextLink>}>Recent activity</SectionTitle>
              <Card>
                {data.recentActivity.length === 0 ? (
                  <p className="p-6 text-center text-sm text-zinc-500">No activity yet.</p>
                ) : (
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {data.recentActivity.map((a) => (
                      <li key={a.id} className="px-4 py-3">
                        <p className="line-clamp-1 text-sm text-zinc-800 dark:text-zinc-200">{a.question}</p>
                        <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                          {a.user.name} · {displayName(a.documentName)} · {timeAgo(a.timestamp)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>

            <div className="lg:col-span-2">
              <SectionTitle action={<TextLink onClick={() => onNavigate('admin-users')}>Manage users</TextLink>}>Newest users</SectionTitle>
              <Card>
                <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {data.newestUsers.map((u) => (
                    <li key={u.id} className="flex items-center gap-3 px-4 py-3">
                      <Avatar name={u.name} />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 truncate text-sm text-zinc-900 dark:text-zinc-100">
                          {u.name} {u.role === 'admin' && <span className="badge">Admin</span>}
                        </p>
                        <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{u.email}</p>
                      </div>
                      <span className="flex-shrink-0 text-xs text-zinc-400">{timeAgo(u.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
};
