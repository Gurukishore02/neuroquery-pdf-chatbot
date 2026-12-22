import React, { useEffect, useRef, useState } from 'react';
import { LEGACY_HINT, UPLOAD_ACCEPT, UPLOAD_FORMATS, uploadKind } from '../utils/formatters.ts';
import { AlertCircle, BookMarked, Loader2, ShieldCheck, UploadCloud, X } from 'lucide-react';

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  loadingMessage: string | null;
  onUpload: (file: File) => Promise<void>;
  onBrowseSamples: () => void;
}

export const UploadModal: React.FC<UploadModalProps> = ({ isOpen, onClose, loadingMessage, onUpload, onBrowseSamples }) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const busy = !!loadingMessage;

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, busy, onClose]);

  if (!isOpen) return null;

  const handleFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    const kind = uploadKind(file);
    if (kind === 'doc' || kind === 'xls' || kind === 'ppt') {
      setError(LEGACY_HINT[kind]);
      return;
    }
    if (!kind) {
      setError(`This file type is not supported. Upload a ${UPLOAD_FORMATS} file.`);
      return;
    }
    try {
      await onUpload(file);
    } catch (err: any) {
      setError(err?.message || 'Could not process this PDF.');
    } finally {
      // Allow re-selecting the same file after an error.
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div
      className="fixed inset-0 z-[55] flex animate-fade-in items-end justify-center bg-zinc-950/30 p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-title"
        tabIndex={-1}
        className="relative w-full max-w-lg animate-rise rounded-t-xl border border-zinc-200 bg-white shadow-xl focus:outline-none sm:rounded-xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-6">
          <div>
            <h2 id="upload-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Upload new document
            </h2>
            <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">Office files and images are converted to searchable PDFs; text in images is read automatically.</p>
          </div>
          {!busy && (
            <button onClick={onClose} className="icon-btn -mt-1 -mr-2" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="space-y-4 p-6">
          {error && (
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div
            role="button"
            tabIndex={busy ? -1 : 0}
            aria-disabled={busy}
            onClick={() => !busy && fileInputRef.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !busy && (e.preventDefault(), fileInputRef.current?.click())}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setIsDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              if (!busy) handleFile(e.dataTransfer.files[0]);
            }}
            className={`flex flex-col items-center rounded-lg border border-dashed px-6 py-10 text-center transition ${
              busy
                ? 'cursor-wait border-zinc-200 dark:border-zinc-800'
                : isDragOver
                ? 'cursor-copy border-zinc-500 bg-zinc-50 dark:bg-zinc-800'
                : 'cursor-pointer border-zinc-300 hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:border-zinc-600 dark:hover:bg-zinc-800/50'
            }`}
          >
            <input ref={fileInputRef} type="file" accept={UPLOAD_ACCEPT} className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
            {busy ? (
              <>
                <Loader2 className="mb-3 h-5 w-5 animate-spin text-zinc-500" />
                <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">{loadingMessage}</p>
                <p className="mt-1 text-xs text-zinc-400">This can take a few seconds for long documents.</p>
              </>
            ) : (
              <>
                <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                  <UploadCloud className="h-5 w-5" />
                </div>
                <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  Drop a file here or <span className="underline underline-offset-2">browse</span>
                </p>
                <p className="mt-1 text-xs text-zinc-400">{UPLOAD_FORMATS} · up to 50 MB</p>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" /> Private to your account
            </span>
            {!busy && (
              <button onClick={onBrowseSamples} className="flex items-center gap-1.5 font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
                <BookMarked className="h-3.5 w-3.5" /> Or open a sample document
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
