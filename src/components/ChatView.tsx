import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  FileDown,
  FileText,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatMessage, ChatSummary, Citation, DocumentInfo, FigureBox, HealthStatus } from '../types.ts';
import { displayName, SOURCE_LABEL } from '../utils/formatters.ts';
import { apiUrl } from '../utils/api.ts';
import { ChatArea } from './ChatArea.tsx';
import { PdfViewer } from './PdfViewer.tsx';

interface ChatViewProps {
  doc: DocumentInfo | null;
  chats: ChatSummary[];
  activeChatId: string | null;
  messages: ChatMessage[];
  isAsking: boolean;
  isLoadingDoc: boolean;
  health: HealthStatus | null;
  citation: Citation | null;
  isPdfOpen: boolean;
  mobileView: 'chat' | 'pdf';
  onAsk: (question: string, languageOverride?: string) => void;
  onRetry: (message: ChatMessage) => void;
  onStop: () => void;
  onCite: (page: number, excerpt?: string, box?: FigureBox) => void;
  onNewChat: () => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => Promise<void> | void;
  onDeleteChat: (chatId: string) => void;
  onClearChat: () => void;
  onPickDocument: () => void;
  onTogglePdf: () => void;
  onMobileViewChange: (v: 'chat' | 'pdf') => void;
}

function formatChatTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const ChatView: React.FC<ChatViewProps> = ({
  doc,
  chats = [],
  activeChatId,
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
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onClearChat,
  onPickDocument,
  onTogglePdf,
  onMobileViewChange,
}) => {
  const showPdf = !!doc && isPdfOpen;
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;

  useEffect(() => {
    setMenuOpen(false);
    setEditingId(null);
  }, [doc?.id]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setEditingId(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setEditingId(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const startEdit = (c: ChatSummary) => {
    setEditingId(c.id);
    setDraftTitle(c.title);
  };

  const commitEdit = async (chatId: string) => {
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    await onRenameChat(chatId, trimmed);
    setEditingId(null);
  };

  const exportUrl = doc
    ? apiUrl(`/api/documents/${encodeURIComponent(doc.id)}/export.pdf${activeChatId ? `?chatId=${encodeURIComponent(activeChatId)}` : ''}`)
    : '#';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Document toolbar */}
      {doc && (
        <div className="flex h-12 flex-shrink-0 items-center gap-1.5 border-b border-zinc-200 bg-white px-3 sm:gap-2 sm:px-4 dark:border-zinc-800 dark:bg-zinc-950">
          <button
            onClick={onPickDocument}
            title="Switch document"
            className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
          >
            <FileText className="h-4 w-4 flex-shrink-0 text-zinc-400" />
            <span className="truncate text-sm font-semibold text-zinc-800 dark:text-zinc-200">{displayName(doc.name)}</span>
            <span className="hidden flex-shrink-0 text-xs text-zinc-400 xl:inline">
              {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}
            </span>
            {doc.isSample && (
              <span className="badge hidden xl:inline-flex">Sample</span>
            )}
            {doc.sourceType && doc.sourceType !== 'pdf' && (
              <span className="badge hidden xl:inline-flex" title="Converted to PDF on upload">
                {SOURCE_LABEL[doc.sourceType]}
              </span>
            )}
          </button>

          {/* Thread switcher */}
          <div className="relative flex-shrink-0" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              title="Switch or manage saved chats"
              className="flex max-w-[170px] items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 sm:max-w-[220px] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <MessageSquare className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
              <span className="truncate">{activeChat ? activeChat.title : 'New chat'}</span>
              {chats.length > 0 && (
                <span className="hidden flex-shrink-0 rounded bg-zinc-200/80 px-1 text-[10px] text-zinc-600 tabular-nums sm:inline dark:bg-zinc-800 dark:text-zinc-400">
                  {chats.length}
                </span>
              )}
              <ChevronDown className="h-3 w-3 flex-shrink-0 text-zinc-400" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute top-full left-0 z-40 mt-1.5 w-72 overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-lg sm:w-80 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-2 dark:border-zinc-800">
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Saved chats</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onNewChat();
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2 py-1 text-xs font-medium text-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
                  >
                    <Plus className="h-3 w-3" /> New chat
                  </button>
                </div>

                <div className="scroll-thin max-h-72 overflow-y-auto p-1">
                  {!activeChatId && (
                    <div className="mb-0.5 flex items-center gap-2 rounded-md bg-zinc-100 px-2.5 py-2 text-xs font-medium text-zinc-900 dark:bg-zinc-800/80 dark:text-zinc-100">
                      <SquarePen className="h-3.5 w-3.5 flex-shrink-0 text-zinc-500" />
                      <span className="min-w-0 flex-1 truncate">New chat</span>
                      <span className="text-[11px] font-normal text-zinc-400">Draft</span>
                    </div>
                  )}

                  {chats.length === 0 ? (
                    <p className="px-2.5 py-4 text-center text-xs text-zinc-400">
                      Ask a question to save your first chat thread.
                    </p>
                  ) : (
                    chats.map((c) => {
                      const isActive = c.id === activeChatId;
                      const isEditing = editingId === c.id;
                      return (
                        <div
                          key={c.id}
                          className={`group flex items-center gap-1 rounded-md px-2 py-1.5 transition ${
                            isActive
                              ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                              : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-900'
                          }`}
                        >
                          {isEditing ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void commitEdit(c.id);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-1"
                            >
                              <input
                                autoFocus
                                value={draftTitle}
                                onChange={(e) => setDraftTitle(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setEditingId(null);
                                  }
                                }}
                                maxLength={100}
                                aria-label="Chat title"
                                className="min-w-0 flex-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                              />
                              <button type="submit" className="icon-btn h-6 w-6 !text-emerald-600" aria-label="Save title">
                                <Check className="h-3.5 w-3.5" />
                              </button>
                              <button type="button" onClick={() => setEditingId(null)} className="icon-btn h-6 w-6" aria-label="Cancel rename">
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuOpen(false);
                                  onSelectChat(c.id);
                                }}
                                className="min-w-0 flex-1 text-left"
                              >
                                <p className={`truncate text-xs ${isActive ? 'font-semibold' : 'font-medium'}`}>{c.title}</p>
                                <p className="mt-0.5 text-[11px] text-zinc-400">
                                  {c.messageCount} {c.messageCount === 1 ? 'question' : 'questions'} · {formatChatTime(c.updatedAt)}
                                </p>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startEdit(c);
                                }}
                                className="icon-btn h-6 w-6 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                                title="Rename chat"
                                aria-label="Rename chat"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteChat(c.id);
                                }}
                                className="icon-btn h-6 w-6 opacity-100 hover:!text-red-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                                title="Delete chat"
                                aria-label="Delete chat"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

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

          <button
            type="button"
            onClick={onNewChat}
            className="btn-secondary px-2.5 py-1 text-xs"
            title="Start a new chat for this document"
            aria-label="New chat"
          >
            <SquarePen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">New chat</span>
          </button>

          {messages.some((m) => !m.isError && !m.id.startsWith('tmp_')) && (
            <a
              href={exportUrl}
              download
              className="btn-secondary px-2.5 py-1 text-xs"
              title="Download this conversation as a PDF report"
            >
              <FileDown className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Export PDF</span>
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
            chatKey={activeChatId ?? 'new'}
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
