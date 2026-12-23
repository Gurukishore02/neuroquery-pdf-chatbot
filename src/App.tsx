import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Menu } from 'lucide-react';
import { AuthScreen, Logo } from './components/AuthScreen.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { ChatView } from './components/ChatView.tsx';
import { UploadModal } from './components/UploadModal.tsx';
import { Toast, ToastState } from './components/Toast.tsx';
import { DashboardPage } from './components/pages/DashboardPage.tsx';
import { DocumentsPage } from './components/pages/DocumentsPage.tsx';
import { LibraryPage } from './components/pages/LibraryPage.tsx';
import { HistoryPage } from './components/pages/HistoryPage.tsx';
import { ProfilePage } from './components/pages/ProfilePage.tsx';
import { AdminOverviewPage } from './components/admin/AdminOverviewPage.tsx';
import { AdminUsersPage } from './components/admin/AdminUsersPage.tsx';
import { AdminDocumentsPage } from './components/admin/AdminDocumentsPage.tsx';
import { AdminActivityPage } from './components/admin/AdminActivityPage.tsx';
import type { ChatMessage, ChatSummary, Citation, DocumentInfo, HealthStatus, User, FigureBox } from './types.ts';
import { api, ApiError, UNAUTHORIZED_EVENT } from './utils/api.ts';
import { readFileAsBase64, uploadKind } from './utils/formatters.ts';
import { ADMIN_VIEWS, useHashRoute, View } from './utils/router.ts';
import { useTheme } from './utils/useTheme.ts';

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const LAST_DOC_KEY = 'nq-last-doc';
const tempId = (suffix: string) => `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${suffix}`;

export default function App() {
  const { theme, toggleTheme } = useTheme();

  // undefined = still checking the session; null = signed out.
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    api.me().then(
      (r) => setUser(r.user),
      () => setUser(null)
    );
    const onUnauthorized = () => setUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  if (user === undefined) {
    return (
      <div className="flex h-full items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <Loader2 className="h-5 w-5 animate-spin text-zinc-400" aria-label="Loading" />
      </div>
    );
  }

  if (!user) return <AuthScreen onAuthenticated={setUser} />;

  // Keyed by user id so every piece of state resets when a different user signs in.
  return <Workspace key={user.id} user={user} onUserChange={setUser} onSignedOut={() => setUser(null)} theme={theme} onToggleTheme={toggleTheme} />;
}

interface WorkspaceProps {
  user: User;
  onUserChange: (u: User) => void;
  onSignedOut: () => void;
  theme: ReturnType<typeof useTheme>['theme'];
  onToggleTheme: () => void;
}

function Workspace({ user, onUserChange, onSignedOut, theme, onToggleTheme }: WorkspaceProps) {
  const [route, navigate] = useHashRoute();
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const [doc, setDoc] = useState<DocumentInfo | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoadingDoc, setIsLoadingDoc] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [citation, setCitation] = useState<Citation | null>(null);
  const [isPdfOpen, setIsPdfOpen] = useState(true);
  const [mobileView, setMobileView] = useState<'chat' | 'pdf'>('chat');

  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [docsRefreshKey, setDocsRefreshKey] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);

  const chatAbort = useRef<AbortController | null>(null);
  const loadingDocId = useRef<string | null>(null);
  const loadingChatId = useRef<string | null>(null);

  const notify = useCallback((message: string, tone: ToastState['tone'] = 'info') => setToast({ message, tone, id: Date.now() }), []);

  const refreshHealth = useCallback(() => {
    api.health().then(
      (h) => setHealth({ reachable: true, hasApiKey: h.hasApiKey }),
      () => setHealth({ reachable: false, hasApiKey: false })
    );
  }, []);

  useEffect(() => {
    refreshHealth();
    window.addEventListener('focus', refreshHealth);
    return () => window.removeEventListener('focus', refreshHealth);
  }, [refreshHealth]);

  // Load a document (and its saved chats) from the server.
  const loadDocument = useCallback(
    async (id: string, chatId?: string) => {
      chatAbort.current?.abort();
      setIsAsking(false);
      loadingDocId.current = id;
      loadingChatId.current = null;
      setIsLoadingDoc(true);
      try {
        const r = await api.openDocument(id, chatId);
        if (loadingDocId.current !== id) return; // a newer request won
        setDoc(r.document);
        setChats(Array.isArray(r.chats) ? r.chats : []);
        setActiveChatId(r.activeChatId);
        setMessages(Array.isArray(r.messages) ? r.messages : []);
        setCitation({ page: 1, nonce: Date.now() });
        setMobileView('chat');
        localStorage.setItem(LAST_DOC_KEY, id);
      } catch (err: any) {
        if (loadingDocId.current !== id) return;
        if (err instanceof ApiError && err.status === 404) {
          localStorage.removeItem(LAST_DOC_KEY);
          notify('That document no longer exists.', 'warning');
          navigate({ view: 'documents' });
        } else notify(err.message || 'Could not open the document.', 'error');
      } finally {
        if (loadingDocId.current === id) setIsLoadingDoc(false);
      }
    },
    [navigate, notify]
  );

  // Switch between saved chats on the currently open document without re-downloading the PDF.
  const selectChat = useCallback(
    async (chatId: string) => {
      if (!doc || chatId === activeChatId) return;
      chatAbort.current?.abort();
      setIsAsking(false);
      loadingChatId.current = chatId;
      try {
        const r = await api.getChatMessages(chatId);
        if (loadingChatId.current !== chatId) return;
        setActiveChatId(chatId);
        setMessages(r.messages);
        setChats((prev) => prev.map((c) => (c.id === chatId ? r.chat : c)));
        setMobileView('chat');
        setCitation((c) => (c ? { ...c, excerpt: undefined } : c));
        window.history.replaceState(null, '', `#/chat/${encodeURIComponent(doc.id)}/${encodeURIComponent(chatId)}`);
      } catch (err: any) {
        if (loadingChatId.current !== chatId) return;
        notify(err.message || 'Could not load that chat.', 'error');
      } finally {
        if (loadingChatId.current === chatId) loadingChatId.current = null;
      }
    },
    [doc, activeChatId, notify]
  );

  // The chat route drives which document (and optional chat thread) is loaded.
  useEffect(() => {
    if (route.view !== 'chat') return;
    const id = route.docId ?? localStorage.getItem(LAST_DOC_KEY);
    if (!id) return;
    if (!route.docId) {
      navigate({ view: 'chat', docId: id });
      return;
    }
    if (doc?.id !== id && loadingDocId.current !== id) {
      void loadDocument(id, route.chatId);
      return;
    }
    if (doc?.id === id && route.chatId && route.chatId !== activeChatId && loadingChatId.current !== route.chatId) {
      void selectChat(route.chatId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.view, route.docId, route.chatId]);

  // Non-admins who open an admin link are sent to their dashboard.
  useEffect(() => {
    if (ADMIN_VIEWS.includes(route.view) && user.role !== 'admin') navigate({ view: 'dashboard' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.view, user.role]);

  const goTo = (view: View) => {
    setIsMenuOpen(false);
    navigate(view === 'chat' && doc ? { view, docId: doc.id, chatId: activeChatId ?? undefined } : { view });
  };

  const openDocument = (id: string, chatId?: string) => {
    setIsMenuOpen(false);
    navigate({ view: 'chat', docId: id, chatId });
  };

  const startNewChat = () => {
    setIsMenuOpen(false);
    stopAsking();
    loadingChatId.current = null;
    if (!doc) {
      navigate({ view: 'chat' });
      return;
    }
    setActiveChatId(null);
    setMessages([]);
    setMobileView('chat');
    setCitation((c) => (c ? { ...c, excerpt: undefined } : c));
    navigate({ view: 'chat', docId: doc.id });
  };

  const uploadFile = async (file: File) => {
    if (file.size > MAX_FILE_BYTES) throw new Error('This file is larger than the 50 MB limit.');
    setUploadMessage(`Reading ${file.name}…`);
    try {
      const base64 = await readFileAsBase64(file);
      const kind = uploadKind(file);
      setUploadMessage(
        kind === 'image'
          ? `Reading the text in ${file.name}…`
          : kind === 'docx' || kind === 'xlsx' || kind === 'pptx'
          ? `Converting ${file.name} and analyzing it…`
          : health?.hasApiKey
          ? `Analyzing ${file.name} with AI…`
          : `Uploading ${file.name}…`
      );
      const { document, warning } = await api.upload(file.name, base64);
      setIsUploadOpen(false);
      setDocsRefreshKey((k) => k + 1);
      notify(warning ? `“${document.name}” uploaded. ${warning}` : `“${document.name}” uploaded.`, warning ? 'warning' : 'success');
      openDocument(document.id);
    } finally {
      setUploadMessage(null);
    }
  };

  const ask = async (raw: string, retryOf?: ChatMessage, languageOverride?: string) => {
    const question = raw.trim();
    if (!question || !doc || isAsking) return;
    const docId = doc.id;

    // Optimistic question bubble; replaced by the saved copy from the server on success.
    const pending: ChatMessage = { id: tempId('u'), role: 'user', text: question, timestamp: Date.now() };
    setMessages((prev) => {
      let base = prev;
      if (retryOf) {
        const idx = prev.findIndex((m) => m.id === retryOf.id);
        if (idx >= 0) {
          const start = idx > 0 && prev[idx - 1].role === 'user' ? idx - 1 : idx;
          base = [...prev.slice(0, start), ...prev.slice(idx + 1)];
        }
      }
      return [...base, pending];
    });
    setIsAsking(true);

    const controller = new AbortController();
    chatAbort.current = controller;
    const targetChatId = activeChatId;
    try {
      const { chat, userMessage, assistantMessage } = await api.ask(docId, question, targetChatId, controller.signal, languageOverride);
      setActiveChatId(chat.id);
      setChats((prev) => [chat, ...prev.filter((c) => c.id !== chat.id)]);
      setMessages((prev) => [...prev.map((m) => (m.id === pending.id ? userMessage : m)), assistantMessage]);
      window.history.replaceState(null, '', `#/chat/${encodeURIComponent(docId)}/${encodeURIComponent(chat.id)}`);
      if (assistantMessage.pageNumbers?.length) {
        setCitation({ page: assistantMessage.pageNumbers[0], excerpt: assistantMessage.relevantExcerpt || undefined, nonce: Date.now() });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setMessages((prev) => prev.filter((m) => m.id !== pending.id));
        return;
      }
      if (err instanceof ApiError && (err.code === 'NO_API_KEY' || err.code === 'OFFLINE')) refreshHealth();
      // Errors are shown locally only (never saved), with a retry button.
      setMessages((prev) => [
        ...prev,
        { id: tempId('err'), role: 'assistant', text: err?.message || 'Something went wrong while answering.', isError: true, retryQuestion: question, timestamp: Date.now() },
      ]);
    } finally {
      if (chatAbort.current === controller) {
        chatAbort.current = null;
        setIsAsking(false);
      }
    }
  };

  const stopAsking = () => {
    chatAbort.current?.abort();
    chatAbort.current = null;
    setIsAsking(false);
  };

  const renameChat = async (chatId: string, title: string) => {
    try {
      const { chat } = await api.renameChat(chatId, title);
      setChats((prev) => prev.map((c) => (c.id === chatId ? chat : c)));
    } catch (err: any) {
      notify(err.message || 'Could not rename chat.', 'error');
    }
  };

  const deleteChat = async (chatId: string) => {
    if (!doc || !window.confirm('Delete this saved chat? Its questions will also be removed from Recent Searches.')) return;
    stopAsking();
    try {
      await api.deleteChat(chatId);
      const remaining = chats.filter((c) => c.id !== chatId);
      setChats(remaining);
      if (activeChatId === chatId) {
        if (remaining.length > 0) {
          const next = remaining[0];
          const r = await api.getChatMessages(next.id);
          setActiveChatId(next.id);
          setMessages(r.messages);
          window.history.replaceState(null, '', `#/chat/${encodeURIComponent(doc.id)}/${encodeURIComponent(next.id)}`);
        } else {
          setActiveChatId(null);
          setMessages([]);
          window.history.replaceState(null, '', `#/chat/${encodeURIComponent(doc.id)}`);
        }
        setCitation((c) => (c ? { ...c, excerpt: undefined } : c));
      }
      notify('Chat deleted.', 'success');
    } catch (err: any) {
      notify(err.message || 'Could not delete chat.', 'error');
    }
  };

  const clearChat = async () => {
    if (!doc || !window.confirm('Clear this conversation? Its questions will also be removed from Recent Searches.')) return;
    stopAsking();
    try {
      await api.clearChat(doc.id, activeChatId);
      setMessages([]);
      if (activeChatId) {
        setChats((prev) => prev.map((c) => (c.id === activeChatId ? { ...c, title: 'New chat', messageCount: 0 } : c)));
      }
      setCitation((c) => (c ? { ...c, excerpt: undefined } : c));
    } catch (err: any) {
      notify(err.message, 'error');
    }
  };

  const jumpToPage = (page: number, excerpt?: string, box?: FigureBox) => {
    setCitation({ page, excerpt, box, nonce: Date.now() });
    setIsPdfOpen(true);
    setMobileView('pdf');
  };

  const signOut = async () => {
    try {
      await api.logout();
    } catch {
      /* the session is dropped client-side regardless */
    }
    localStorage.removeItem(LAST_DOC_KEY);
    window.location.hash = '';
    onSignedOut();
  };

  const onDocumentDeleted = (id: string) => {
    if (localStorage.getItem(LAST_DOC_KEY) === id) localStorage.removeItem(LAST_DOC_KEY);
    if (doc?.id === id) {
      setDoc(null);
      setChats([]);
      setActiveChatId(null);
      setMessages([]);
    }
  };

  let content: React.ReactNode;
  switch (route.view) {
    case 'chat':
      content = (
        <ChatView
          doc={doc}
          chats={chats}
          activeChatId={activeChatId}
          messages={messages}
          isAsking={isAsking}
          isLoadingDoc={isLoadingDoc}
          health={health}
          citation={citation}
          isPdfOpen={isPdfOpen}
          mobileView={mobileView}
          onAsk={(q, lang) => ask(q, undefined, lang)}
          onRetry={(m) => m.retryQuestion && ask(m.retryQuestion, m)}
          onStop={stopAsking}
          onCite={jumpToPage}
          onNewChat={startNewChat}
          onSelectChat={(cid) => void selectChat(cid)}
          onRenameChat={renameChat}
          onDeleteChat={(cid) => void deleteChat(cid)}
          onClearChat={clearChat}
          onPickDocument={() => navigate({ view: 'documents' })}
          onTogglePdf={() => setIsPdfOpen((v) => !v)}
          onMobileViewChange={setMobileView}
        />
      );
      break;
    case 'documents':
      content = (
        <DocumentsPage
          refreshKey={docsRefreshKey}
          activeDocId={doc?.id}
          onOpenDocument={openDocument}
          onDeleted={onDocumentDeleted}
          onUpload={() => setIsUploadOpen(true)}
          notify={notify}
        />
      );
      break;
    case 'library':
      content = <LibraryPage onOpenDocument={openDocument} />;
      break;
    case 'history':
      content = <HistoryPage onOpenDocument={openDocument} notify={notify} />;
      break;
    case 'profile':
      content = (
        <ProfilePage
          user={user}
          onUserChange={onUserChange}
          onSignOut={signOut}
          onAccountDeleted={() => {
            localStorage.removeItem(LAST_DOC_KEY);
            window.location.hash = '';
            onSignedOut();
          }}
          notify={notify}
        />
      );
      break;
    // Admin panel: non-admins who open these links just see their dashboard (the API refuses them anyway).
    case 'admin':
      content = user.role === 'admin' ? <AdminOverviewPage onNavigate={goTo} /> : null;
      break;
    case 'admin-users':
      content = user.role === 'admin' ? <AdminUsersPage currentUserId={user.id} notify={notify} /> : null;
      break;
    case 'admin-documents':
      content = user.role === 'admin' ? <AdminDocumentsPage notify={notify} /> : null;
      break;
    case 'admin-activity':
      content = user.role === 'admin' ? <AdminActivityPage /> : null;
      break;
    default:
      break;
  }
  if (!content) {
    content = <DashboardPage user={user} onOpenDocument={openDocument} onNavigate={goTo} onUpload={() => setIsUploadOpen(true)} />;
  }

  return (
    <div className="flex h-full overflow-hidden bg-white dark:bg-zinc-950">
      <Sidebar
        view={route.view}
        user={user}
        health={health}
        theme={theme}
        currentDocName={doc?.name}
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        onNavigate={goTo}
        onNewChat={startNewChat}
        onUpload={() => {
          setIsMenuOpen(false);
          setIsUploadOpen(true);
        }}
        onToggleTheme={onToggleTheme}
        onSignOut={signOut}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header className="flex h-12 flex-shrink-0 items-center gap-2 border-b border-zinc-200 bg-white px-3 lg:hidden dark:border-zinc-800 dark:bg-zinc-950">
          <button onClick={() => setIsMenuOpen(true)} className="icon-btn" aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <Logo className="h-7 w-7 rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" />
          <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">NeuroQuery</span>
        </header>

        <main className="min-h-0 flex-1">{content}</main>
      </div>

      <UploadModal
        isOpen={isUploadOpen}
        onClose={() => setIsUploadOpen(false)}
        loadingMessage={uploadMessage}
        onUpload={uploadFile}
        onBrowseSamples={() => {
          setIsUploadOpen(false);
          navigate({ view: 'library' });
        }}
      />

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
