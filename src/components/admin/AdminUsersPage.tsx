import React, { useEffect, useState } from 'react';
import { Ban, CheckCircle2, Search, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import type { AdminUser } from '../../types.ts';
import { adminApi } from '../../utils/adminApi.ts';
import { formatBytes, timeAgo } from '../../utils/formatters.ts';
import { Avatar, Card, ErrorNote, Page, Spinner } from '../pages/ui.tsx';

type Notify = (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;

export function AdminBadge() {
  return <span className="badge">Admin</span>;
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative max-w-sm flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="input pl-9" />
    </div>
  );
}

/** Debounced server search shared by the admin list pages. */
export function useAdminList<T>(fetcher: (q: string) => Promise<T[]>) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setError(null);
      fetcher(query.trim()).then(setItems, (err) => setError(err.message));
    }, query ? 250 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, reloadKey]);

  return { query, setQuery, items, setItems, error, reload: () => setReloadKey((k) => k + 1) };
}

export function StatusDot({ tone, label }: { tone: 'green' | 'red' | 'gray'; label: string }) {
  const dot = tone === 'green' ? 'bg-emerald-500' : tone === 'red' ? 'bg-red-500' : 'bg-zinc-400';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {label}
    </span>
  );
}

const TH = 'px-4 py-2.5 text-xs font-medium text-zinc-500 dark:text-zinc-400';

export const AdminUsersPage: React.FC<{ currentUserId: string; notify: Notify }> = ({ currentUserId, notify }) => {
  const { query, setQuery, items: users, setItems, error, reload } = useAdminList((q) => adminApi.users(q).then((r) => r.users));
  const [busyId, setBusyId] = useState<string | null>(null);

  const update = async (u: AdminUser, patch: { role?: 'user' | 'admin'; disabled?: boolean }, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusyId(u.id);
    try {
      await adminApi.updateUser(u.id, patch);
      setItems((all) => all?.map((x) => (x.id === u.id ? { ...x, ...patch } : x)) ?? null);
      notify(
        patch.role ? `${u.name} is now ${patch.role === 'admin' ? 'an admin' : 'a regular user'}.` : patch.disabled ? `${u.name} has been disabled and signed out.` : `${u.name} has been re-enabled.`,
        'success'
      );
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (u: AdminUser) => {
    if (!window.confirm(`Permanently delete ${u.name} (${u.email})?\n\nTheir ${u.documents} document(s), chats and search history will be erased. This cannot be undone.`)) return;
    setBusyId(u.id);
    try {
      await adminApi.deleteUser(u.id);
      setItems((all) => all?.filter((x) => x.id !== u.id) ?? null);
      notify(`${u.name} was deleted.`, 'success');
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Page title="Users" subtitle={users ? `${users.length} account${users.length === 1 ? '' : 's'}${query ? ` matching “${query}”` : ''}` : 'Every account on the platform.'}>
      <div className="mb-4 flex">
        <SearchBox value={query} onChange={setQuery} placeholder="Search by name or email" />
      </div>

      {error && <ErrorNote message={error} onRetry={reload} />}
      {!users && !error && <Spinner />}

      {users && (
        <Card className="overflow-hidden">
          {users.length === 0 ? (
            <p className="py-12 text-center text-sm text-zinc-500">No users found.</p>
          ) : (
            <div className="scroll-thin overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                  <tr>
                    <th className={TH}>User</th>
                    <th className={TH}>Role</th>
                    <th className={TH}>Status</th>
                    <th className={`${TH} text-right`}>Docs</th>
                    <th className={`${TH} text-right`}>Questions</th>
                    <th className={`${TH} text-right`}>Storage</th>
                    <th className={TH}>Joined</th>
                    <th className={TH}>Last active</th>
                    <th className={`${TH} text-right`}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {users.map((u) => {
                    const self = u.id === currentUserId;
                    const busy = busyId === u.id;
                    return (
                      <tr key={u.id} className="transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                        <td className="px-4 py-2.5">
                          <div className={`flex items-center gap-3 ${u.disabled ? 'opacity-50' : ''}`}>
                            <Avatar name={u.name} />
                            <div className="min-w-0">
                              <p className="truncate text-zinc-900 dark:text-zinc-100">
                                {u.name} {self && <span className="text-xs text-zinc-400">(you)</span>}
                              </p>
                              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{u.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-zinc-600 dark:text-zinc-400">{u.role === 'admin' ? 'Admin' : 'User'}</td>
                        <td className="px-4 py-2.5">{u.disabled ? <StatusDot tone="red" label="Disabled" /> : <StatusDot tone="green" label="Active" />}</td>
                        <td className="px-4 py-2.5 text-right text-zinc-700 tabular-nums dark:text-zinc-300">{u.documents}</td>
                        <td className="px-4 py-2.5 text-right text-zinc-700 tabular-nums dark:text-zinc-300">{u.questions}</td>
                        <td className="px-4 py-2.5 text-right text-zinc-500 tabular-nums">{formatBytes(u.storage)}</td>
                        <td className="px-4 py-2.5 text-zinc-500 dark:text-zinc-400">{new Date(u.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                        <td className="px-4 py-2.5 text-zinc-500 dark:text-zinc-400">{u.lastActiveAt ? timeAgo(u.lastActiveAt) : 'Never'}</td>
                        <td className="px-4 py-2.5">
                          {self ? (
                            <p className="text-right text-xs text-zinc-400">—</p>
                          ) : (
                            <div className="flex items-center justify-end gap-0.5">
                              <button
                                disabled={busy}
                                onClick={() =>
                                  update(u, { role: u.role === 'admin' ? 'user' : 'admin' }, u.role === 'admin' ? `Remove admin access from ${u.name}?` : `Give ${u.name} full admin access?`)
                                }
                                className="icon-btn"
                                title={u.role === 'admin' ? 'Remove admin access' : 'Make admin'}
                                aria-label={u.role === 'admin' ? `Remove admin access from ${u.name}` : `Make ${u.name} an admin`}
                              >
                                {u.role === 'admin' ? <ShieldOff className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                              </button>
                              <button
                                disabled={busy}
                                onClick={() => update(u, { disabled: !u.disabled }, u.disabled ? undefined : `Disable ${u.name}? They will be signed out and unable to sign in.`)}
                                className="icon-btn"
                                title={u.disabled ? 'Enable account' : 'Disable account'}
                                aria-label={u.disabled ? `Enable ${u.name}` : `Disable ${u.name}`}
                              >
                                {u.disabled ? <CheckCircle2 className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                              </button>
                              <button disabled={busy} onClick={() => remove(u)} className="icon-btn hover:!text-red-600" title="Delete user" aria-label={`Delete ${u.name}`}>
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </Page>
  );
};
