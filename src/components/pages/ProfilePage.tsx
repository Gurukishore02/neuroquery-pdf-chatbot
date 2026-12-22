import React, { useState } from 'react';
import { CalendarDays, KeyRound, Loader2, LogOut, Mail, Save, Trash2, UserRound } from 'lucide-react';
import type { User } from '../../types.ts';
import { api } from '../../utils/api.ts';
import { Avatar, Card, Page, PrimaryButton, SecondaryButton } from './ui.tsx';

interface Props {
  user: User;
  onUserChange: (user: User) => void;
  onSignOut: () => void;
  onAccountDeleted: () => void;
  notify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
}

const inputCls =
  'w-full rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:ring-2 focus:ring-zinc-900/10 focus:outline-none disabled:bg-zinc-50 disabled:text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:disabled:bg-zinc-900/50';

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-zinc-700 dark:text-zinc-300">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-zinc-400">{hint}</span>}
    </label>
  );
}

export const ProfilePage: React.FC<Props> = ({ user, onUserChange, onSignOut, onAccountDeleted, notify }) => {
  const [name, setName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwError, setPwError] = useState<string | null>(null);
  const [savingPw, setSavingPw] = useState(false);

  const [deletePw, setDeletePw] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const saveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingName(true);
    try {
      const { user: updated } = await api.updateProfile(name);
      onUserChange(updated);
      notify('Profile updated.', 'success');
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      setSavingName(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    if (newPw.length < 8) return setPwError('New password must be at least 8 characters.');
    if (newPw !== confirmPw) return setPwError('The new passwords do not match.');
    setSavingPw(true);
    try {
      await api.changePassword(currentPw, newPw);
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      notify('Password changed. Other devices have been signed out.', 'success');
    } catch (err: any) {
      setPwError(err.message);
    } finally {
      setSavingPw(false);
    }
  };

  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteError(null);
    if (!window.confirm('Permanently delete your account?\n\nAll your documents, chats and search history will be erased. This cannot be undone.')) return;
    setDeleting(true);
    try {
      await api.deleteAccount(deletePw);
      onAccountDeleted();
    } catch (err: any) {
      setDeleteError(err.message);
      setDeleting(false);
    }
  };

  return (
    <Page title="Profile" subtitle="Manage your account details and security.">
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Identity card */}
        <Card className="lg:row-span-2">
          <div className="p-6">
            <Avatar name={user.name} size="lg" />
            <p className="mt-3 text-lg font-semibold text-zinc-900 dark:text-white">{user.name}</p>
            <ul className="mt-3 space-y-2 text-sm text-zinc-600 dark:text-zinc-400">
              <li className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-zinc-400" /> {user.email}
              </li>
              <li className="flex items-center gap-2">
                <CalendarDays className="h-4 w-4 text-zinc-400" /> Member since{' '}
                {new Date(user.createdAt).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}
              </li>
            </ul>
            <SecondaryButton onClick={onSignOut} className="mt-6 w-full">
              <LogOut className="h-4 w-4" /> Sign out
            </SecondaryButton>
          </div>
        </Card>

        {/* Personal info */}
        <Card className="p-6 lg:col-span-2">
          <h2 className="mb-4 flex items-center gap-2 font-semibold text-zinc-900 dark:text-zinc-100">
            <UserRound className="h-4 w-4 text-zinc-400" /> Personal information
          </h2>
          <form onSubmit={saveName} className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </Field>
            <Field label="Email" hint="Email can't be changed.">
              <input className={inputCls} value={user.email} disabled />
            </Field>
            <div className="sm:col-span-2">
              <PrimaryButton type="submit" disabled={savingName || name.trim().length < 2 || name.trim() === user.name}>
                {savingName ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save changes
              </PrimaryButton>
            </div>
          </form>
        </Card>

        {/* Password */}
        <Card className="p-6 lg:col-span-2">
          <h2 className="mb-4 flex items-center gap-2 font-semibold text-zinc-900 dark:text-zinc-100">
            <KeyRound className="h-4 w-4 text-zinc-400" /> Change password
          </h2>
          <form onSubmit={changePassword} className="grid gap-4 sm:grid-cols-3">
            <Field label="Current password">
              <input className={inputCls} type="password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} autoComplete="current-password" />
            </Field>
            <Field label="New password">
              <input className={inputCls} type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label="Confirm new password">
              <input className={inputCls} type="password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="new-password" />
            </Field>
            {pwError && <p className="text-sm text-red-600 sm:col-span-3 dark:text-red-400">{pwError}</p>}
            <div className="sm:col-span-3">
              <PrimaryButton type="submit" disabled={savingPw || !currentPw || !newPw || !confirmPw}>
                {savingPw && <Loader2 className="h-4 w-4 animate-spin" />} Update password
              </PrimaryButton>
            </div>
          </form>
        </Card>

        {/* Danger zone */}
        <Card className="border-red-200 p-6 lg:col-span-3 dark:border-red-900/60">
          <h2 className="mb-1 flex items-center gap-2 font-semibold text-red-700 dark:text-red-400">
            <Trash2 className="h-4 w-4" /> Delete account
          </h2>
          <p className="mb-4 text-sm text-zinc-600 dark:text-zinc-400">
            Permanently removes your account, uploaded documents, chats and search history.
          </p>
          <form onSubmit={deleteAccount} className="flex flex-wrap items-end gap-3">
            <div className="w-full max-w-xs">
              <Field label="Confirm with your password">
                <input className={inputCls} type="password" value={deletePw} onChange={(e) => setDeletePw(e.target.value)} autoComplete="current-password" />
              </Field>
            </div>
            <button
              type="submit"
              disabled={!deletePw || deleting}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />} Delete my account
            </button>
            {deleteError && <p className="w-full text-sm text-red-600 dark:text-red-400">{deleteError}</p>}
          </form>
        </Card>
      </div>
    </Page>
  );
};
