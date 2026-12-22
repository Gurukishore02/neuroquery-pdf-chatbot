import React, { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

const tones = {
  info: { icon: Info, cls: 'text-zinc-500 dark:text-zinc-400' },
  success: { icon: CheckCircle2, cls: 'text-emerald-600 dark:text-emerald-400' },
  warning: { icon: AlertTriangle, cls: 'text-amber-600 dark:text-amber-400' },
  error: { icon: XCircle, cls: 'text-red-600 dark:text-red-400' },
};

export const Toast: React.FC<{ toast: ToastState | null; onDismiss: () => void }> = ({ toast, onDismiss }) => {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onDismiss, toast.tone === 'error' || toast.tone === 'warning' ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast, onDismiss]);

  if (!toast) return null;
  const { icon: Icon, cls } = tones[toast.tone];

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex justify-center px-4" role="status" aria-live="polite">
      <div
        key={toast.id}
        className="pointer-events-auto flex max-w-md animate-rise items-start gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
      >
        <Icon className={`mt-0.5 h-4 w-4 flex-shrink-0 ${cls}`} />
        <p className="text-zinc-700 dark:text-zinc-200">{toast.message}</p>
        <button onClick={onDismiss} className="-mr-1 ml-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200" aria-label="Dismiss">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
