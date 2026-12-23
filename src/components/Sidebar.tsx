import React from 'react';
import {
  Activity,
  BookMarked,
  Files,
  FolderOpen,
  Gauge,
  Users,
  History,
  LayoutDashboard,
  LogOut,
  MessageSquareText,
  Moon,
  SquarePen,
  Sun,
  UploadCloud,
  UserRound,
  X,
} from 'lucide-react';
import type { HealthStatus, User } from '../types.ts';
import type { View } from '../utils/router.ts';
import type { Theme } from '../utils/useTheme.ts';
import { displayName } from '../utils/formatters.ts';
import { Logo } from './AuthScreen.tsx';
import { Avatar } from './pages/ui.tsx';

interface SidebarProps {
  view: View;
  user: User;
  health: HealthStatus | null;
  theme: Theme;
  currentDocName?: string;
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (view: View) => void;
  onNewChat: () => void;
  onUpload: () => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
}

const NAV: { view: View; label: string; icon: typeof LayoutDashboard }[] = [
  { view: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { view: 'chat', label: 'Chat', icon: MessageSquareText },
  { view: 'documents', label: 'My documents', icon: FolderOpen },
  { view: 'library', label: 'Sample library', icon: BookMarked },
  { view: 'history', label: 'Recent searches', icon: History },
  { view: 'profile', label: 'Profile', icon: UserRound },
];

const ADMIN_NAV: { view: View; label: string; icon: typeof LayoutDashboard }[] = [
  { view: 'admin', label: 'Overview', icon: Gauge },
  { view: 'admin-users', label: 'Users', icon: Users },
  { view: 'admin-documents', label: 'All documents', icon: Files },
  { view: 'admin-activity', label: 'Activity', icon: Activity },
];

function NavItem({ active, icon: Icon, label, badge, onClick }: { active: boolean; icon: typeof LayoutDashboard; label: string; badge?: string; onClick: () => void }) {
  return (
    <li>
      <button
        onClick={onClick}
        aria-current={active ? 'page' : undefined}
        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
          active
            ? 'bg-gradient-to-r from-blue-600/12 to-cyan-500/10 font-medium text-blue-700 ring-1 ring-blue-500/20 dark:from-blue-500/25 dark:to-cyan-500/15 dark:text-sky-200 dark:ring-blue-400/25'
            : 'text-zinc-600 hover:bg-blue-50 hover:text-blue-800 dark:text-blue-200/75 dark:hover:bg-blue-900/35 dark:hover:text-sky-100'
        }`}
      >
        <Icon className={`h-4 w-4 flex-shrink-0 ${active ? 'text-blue-600 dark:text-sky-300' : 'text-zinc-400 dark:text-blue-300/60'}`} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {badge && (
          <span className="max-w-[96px] truncate text-[11px] text-zinc-400" title={badge}>
            {badge}
          </span>
        )}
      </button>
    </li>
  );
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

function StatusLine({ health }: { health: HealthStatus | null }) {
  const s = !health
    ? ['bg-zinc-300', 'Connecting…']
    : !health.reachable
    ? ['bg-red-500', 'Server offline']
    : !health.hasApiKey
    ? ['bg-amber-500', 'AI key missing']
    : ['bg-emerald-500', 'AI connected'];
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
      <span className={`h-1.5 w-1.5 rounded-full ${s[0]}`} />
      {s[1]}
    </span>
  );
}

export const Sidebar: React.FC<SidebarProps> = ({
  view,
  user,
  health,
  theme,
  currentDocName,
  isOpen,
  onClose,
  onNavigate,
  onNewChat,
  onUpload,
  onToggleTheme,
  onSignOut,
}) => {
  return (
    <>
      {/* Mobile backdrop */}
      <div
        onClick={onClose}
        className={`fixed inset-0 z-40 bg-zinc-950/30 transition-opacity lg:hidden ${isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        aria-hidden
      />

      <aside
        aria-label="Main menu"
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-blue-200/75 bg-gradient-to-b from-[#f0f6ff] via-[#f4f8ff] to-[#ebf4ff] transition-transform duration-200 lg:static lg:z-auto lg:w-60 lg:translate-x-0 dark:border-blue-900/70 dark:from-[#0b1530] dark:via-[#091229] dark:to-[#081631] ${
          isOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full'
        }`}
      >
        {/* Brand */}
        <div className="flex h-14 flex-shrink-0 items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <Logo className="brand-mark h-7 w-7 rounded-lg" />
            <div>
              <p className="bg-gradient-to-r from-blue-700 to-cyan-600 bg-clip-text text-sm leading-tight font-semibold text-transparent dark:from-sky-300 dark:to-cyan-300">NeuroQuery</p>
              <StatusLine health={health} />
            </div>
          </div>
          <button onClick={onClose} className="icon-btn lg:hidden" aria-label="Close menu">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Upload + New chat */}
        <div className="space-y-1.5 px-3 pb-3">
          <button onClick={onUpload} className="btn-primary w-full">
            <UploadCloud className="h-4 w-4" />
            Upload document
          </button>
          <button onClick={onNewChat} className="btn-secondary w-full">
            <SquarePen className="h-4 w-4" />
            New chat
          </button>
        </div>

        {/* Navigation */}
        <nav className="scroll-thin flex-1 overflow-y-auto px-3 py-1">
          <ul className="space-y-0.5">
            {NAV.map(({ view: v, label, icon }) => (
              <NavItem
                key={v}
                active={view === v}
                icon={icon}
                label={label}
                badge={v === 'chat' && currentDocName ? displayName(currentDocName) : undefined}
                onClick={() => onNavigate(v)}
              />
            ))}
          </ul>

          {user.role === 'admin' && (
            <>
              <p className="mt-6 px-2.5 pb-1.5 text-[11px] font-medium text-zinc-400">Administration</p>
              <ul className="space-y-0.5">
                {ADMIN_NAV.map(({ view: v, label, icon }) => (
                  <NavItem key={v} active={view === v} icon={icon} label={label} onClick={() => onNavigate(v)} />
                ))}
              </ul>
            </>
          )}
        </nav>

        {/* User */}
        <div className="flex-shrink-0 border-t border-zinc-200 p-3 dark:border-zinc-800">
          <button onClick={() => onNavigate('profile')} className="flex w-full items-center gap-2.5 rounded-md p-1.5 text-left transition-colors hover:bg-zinc-100 dark:hover:bg-zinc-900" title="Profile">
            <Avatar name={user.name} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {user.name}
                {user.role === 'admin' && <span className="badge px-1 py-0 text-[10px]">Admin</span>}
              </p>
              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{user.email}</p>
            </div>
          </button>
          <div className="mt-1 flex items-center gap-1">
            <button
              onClick={onToggleTheme}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
            <button
              onClick={onSignOut}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </aside>
    </>
  );
};
