import React from 'react';
import { BookOpen, FileDown, FileText, MessageSquare, PanelRightClose, PanelRightOpen, Trash2 } from 'lucide-react';
import type { ChatMessage, Citation, DocumentInfo, FigureBox, HealthStatus } from '../types.ts';
import { displayName, SOURCE_LABEL } from '../utils/formatters.ts';
import { ChatArea } from './ChatArea.tsx';
import { PdfViewer } from './PdfViewer.tsx';

interface ChatViewProps {
  doc: DocumentInfo | null;
  messages: ChatMessage[];
  isAsking: boolean;
  isLoadingDoc: boolean;
  health: HealthStatus | null;
  citation: Citation | null;
  isPdfOpen: boolean;
  mobileView: 'chat' | 'pdf';
  onAsk: (question: string) => void;
  onRetry: (message: ChatMessage) => void;
  onStop: () => void;
  onCite: (page: number, excerpt?: string, box?: FigureBox) => void;
  onClearChat: () => void;
  onPickDocument: () => void;
  onTogglePdf: () => void;
  onMobileViewChange: (v: 'chat' | 'pdf') => void;
}

export const ChatView: React.FC<ChatViewProps> = ({
  doc,
  messages,
  isAsking,
  isLoadingDoc,
  health,
  citation,
  isPdfOpen,
  mobileView,
  onAsk,
  onRetry,
  onStop,
  onCite,
  onClearChat,
  onPickDocument,
  onTogglePdf,
  onMobileViewChange,
}) => {
  const showPdf = !!doc && isPdfOpen;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Document toolbar */}
      {doc && (
        <div className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-zinc-200 bg-white px-3 sm:px-4 dark:border-zinc-800 dark:bg-zinc-950">
          <button
            onClick={onPickDocument}
            title="Switch document"
            className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
          >
            <FileText className="h-4 w-4 flex-shrink-0 text-zinc-400" />
            <span className="truncate text-sm font-semibold text-zinc-800 dark:text-zinc-200">{displayName(doc.name)}</span>
            <span className="hidden flex-shrink-0 text-xs text-zinc-400 sm:inline">
              {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}
            </span>
            {doc.isSample && (
              <span className="badge hidden sm:inline-flex">Sample</span>
            )}
            {doc.sourceType && doc.sourceType !== 'pdf' && (
              <span className="badge hidden sm:inline-flex" title="Converted to PDF on upload">
                {SOURCE_LABEL[doc.sourceType]}
              </span>
            )}
          </button>

          <div className="flex-1" />

          {/* Mobile chat / PDF switch */}
          <div className="flex items-center rounded-lg bg-zinc-100 p-0.5 lg:hidden dark:bg-zinc-900" role="tablist">
            {(
              [
                ['chat', MessageSquare, 'Chat'],
                ['pdf', BookOpen, 'PDF'],
              ] as const
            ).map(([view, Icon, label]) => (
              <button
                key={view}
                role="tab"
                aria-selected={mobileView === view}
                onClick={() => onMobileViewChange(view)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  mobileView === view ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          {messages.some((m) => !m.isError && !m.id.startsWith('tmp_')) && (
            <a
              href={`/api/documents/${encodeURIComponent(doc.id)}/export.pdf`}
              download
              className="btn-secondary px-2.5 py-1 text-xs"
              title="Download this conversation as a PDF report"
            >
              <FileDown className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Export PDF</span>
            </a>
          )}
          {messages.length > 0 && (
            <button onClick={onClearChat} className="icon-btn hover:!text-red-600" title="Clear this chat" aria-label="Clear this chat">
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          <button
            onClick={onTogglePdf}
            className="icon-btn hidden lg:inline-flex"
            title={isPdfOpen ? 'Hide document panel' : 'Show document panel'}
            aria-label={isPdfOpen ? 'Hide document panel' : 'Show document panel'}
          >
            {isPdfOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <section className={`min-w-0 flex-1 flex-col ${mobileView === 'chat' || !doc ? 'flex' : 'hidden lg:flex'}`} aria-label="Chat">
          <ChatArea
            doc={doc}
            messages={messages}
            isAsking={isAsking}
            isBooting={isLoadingDoc}
            health={health}
            onAsk={onAsk}
            onRetry={onRetry}
            onStop={onStop}
            onCite={onCite}
            onOpenLibrary={onPickDocument}
          />
        </section>

        {doc && (
          <section
            aria-label="Document"
            className={`min-w-0 flex-col border-zinc-200 bg-zinc-100 lg:border-l dark:border-zinc-800 dark:bg-zinc-900 ${
              mobileView === 'pdf' ? 'flex w-full' : 'hidden'
            } ${showPdf ? 'lg:flex lg:w-[min(46%,760px)]' : 'lg:hidden'}`}
          >
            <PdfViewer doc={doc} citation={citation} onClose={() => (onTogglePdf(), onMobileViewChange('chat'))} />
          </section>
        )}
      </div>
    </div>
  );
};
