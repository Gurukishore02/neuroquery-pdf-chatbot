import type {
  ChatMessage,
  ChatSummary,
  CrossDocResponse,
  DashboardData,
  DocumentInfo,
  DocumentSummary,
  HistoryItem,
  SampleDocumentItem,
  User,
} from '../types.ts';
import { getRomanized, getVoiceLang, getWebSearch } from './prefs.ts';
import { findVoiceLanguage } from './languages.ts';

/** Optional backend origin for split-origin deploys (e.g. Vercel frontend + Render API). Empty = same origin. */
export const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
export const apiUrl = (path: string) => (/^https?:\/\//i.test(path) ? path : `${API_BASE}${path}`);

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Fired when the server says the session is gone, so the app can return to the sign-in screen. */
export const UNAUTHORIZED_EVENT = 'nq:unauthorized';

export async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(url), { credentials: API_BASE ? 'include' : 'same-origin', ...init });
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Cannot reach the NeuroQuery server. Is it running?', 0, 'OFFLINE');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.code === 'UNAUTHENTICATED') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(data?.error || `Request failed (${res.status}).`, res.status, data?.code);
  }
  return data as T;
}

export const send = (method: string, body?: unknown, signal?: AbortSignal): RequestInit => ({
  method,
  headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
  signal,
});

export const api = {
  // Public
  health: () => request<{ status: string; hasApiKey: boolean }>('/api/health'),

  // Auth
  me: () => request<{ user: User | null }>('/api/auth/me'),
  signup: (name: string, email: string, password: string) =>
    request<{ user: User }>('/api/auth/signup', send('POST', { name, email, password })),
  login: (email: string, password: string) => request<{ user: User }>('/api/auth/login', send('POST', { email, password })),
  logout: () => request<{ ok: true }>('/api/auth/logout', send('POST')),

  // Profile
  updateProfile: (name: string) => request<{ user: User }>('/api/me', send('PATCH', { name })),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true }>('/api/me/password', send('POST', { currentPassword, newPassword })),
  deleteAccount: (password: string) => request<{ ok: true }>('/api/me', send('DELETE', { password })),

  // Dashboard + history
  dashboard: () => request<DashboardData>('/api/dashboard'),
  history: (q = '') => request<{ items: HistoryItem[] }>(`/api/history${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  clearHistory: () => request<{ ok: true }>('/api/history', send('DELETE')),

  // Documents
  samples: () => request<{ samples: SampleDocumentItem[] }>('/api/samples'),
  documents: () => request<{ documents: DocumentSummary[] }>('/api/documents'),
  openDocument: (id: string, chatId?: string) =>
    request<{ document: DocumentInfo; chats: ChatSummary[]; activeChatId: string | null; messages: ChatMessage[] }>(
      `/api/documents/${encodeURIComponent(id)}${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ''}`
    ),
  upload: (name: string, base64: string) =>
    request<{ document: DocumentInfo; warning?: string }>('/api/documents', send('POST', { name, base64 })),
  renameDocument: (id: string, name: string) =>
    request<{ ok: true }>(`/api/documents/${encodeURIComponent(id)}`, send('PATCH', { name })),
  deleteDocument: (id: string) => request<{ ok: true }>(`/api/documents/${encodeURIComponent(id)}`, send('DELETE')),
  clearChat: (id: string, chatId?: string | null) =>
    request<{ ok: true }>(
      `/api/documents/${encodeURIComponent(id)}/messages${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ''}`,
      send('DELETE')
    ),

  // Chat threads
  listChats: (documentId: string) =>
    request<{ chats: ChatSummary[] }>(`/api/documents/${encodeURIComponent(documentId)}/chats`),
  createChat: (documentId: string, title?: string) =>
    request<{ chat: ChatSummary }>(`/api/documents/${encodeURIComponent(documentId)}/chats`, send('POST', { title })),
  getChatMessages: (chatId: string) =>
    request<{ chat: ChatSummary; messages: ChatMessage[] }>(`/api/chats/${encodeURIComponent(chatId)}/messages`),
  renameChat: (chatId: string, title: string) =>
    request<{ chat: ChatSummary }>(`/api/chats/${encodeURIComponent(chatId)}`, send('PATCH', { title })),
  deleteChat: (chatId: string) => request<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}`, send('DELETE')),

  // Voice: Multilingual Speech-to-Text (Gemini native audio)
  transcribeAudio: (audioBase64: string, mimeType: string, language?: string, documentId?: string, romanized?: boolean) =>
    request<{ text: string; language?: string; confidence?: 'high' | 'low'; provider?: string }>(
      '/api/audio/transcribe',
      send('POST', { audioBase64, mimeType, language, documentId, romanized: romanized ?? getRomanized() })
    ),

  // Voice: Natural Text-to-Speech / Spoken Explanation (Gemini Native TTS WAV audio)
  synthesizeSpeech: async (
    text: string,
    voice: string,
    romanized?: boolean,
    signal?: AbortSignal,
    opts?: { language?: string; explain?: boolean }
  ): Promise<Blob> => {
    const res = await fetch(apiUrl('/api/audio/speak'), {
      method: 'POST',
      credentials: API_BASE ? 'include' : 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        voice,
        romanized: romanized ?? getRomanized(),
        language: opts?.language,
        explain: opts?.explain === true,
      }),
      signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      if (res.status === 401 && data?.code === 'UNAUTHENTICATED') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      const err = new ApiError(data?.error || `TTS request failed (${res.status}).`, res.status, data?.code) as ApiError & {
        spokenText?: string;
      };
      if (typeof data?.spokenText === 'string' && data.spokenText) err.spokenText = data.spokenText;
      throw err;
    }
    return res.blob();
  },

  // Chat
  ask: (documentId: string, question: string, chatId?: string | null, signal?: AbortSignal, languageOverride?: string) => {
    const lang = findVoiceLanguage(languageOverride || getVoiceLang());
    const isExplicitNonIndian = lang.code !== 'auto' && !/^(te|hi|ta|kn|ml|bn|mr|gu|pa)(-|$)/.test(lang.code);
    const sendRomanized =
      lang.code === 'te-roman' || lang.code === 'hi-roman'
        ? true
        : isExplicitNonIndian
          ? false
          : getRomanized();
    return request<{ chat: ChatSummary; userMessage: ChatMessage; assistantMessage: ChatMessage }>(
      '/api/chat',
      send(
        'POST',
        {
          documentId,
          question,
          chatId: chatId || undefined,
          webSearch: getWebSearch(),
          language: lang.promptName || 'auto',
          romanized: sendRomanized,
        },
        signal
      )
    );
  },

  // Cross-document Hybrid RAG Q&A & index inspection
  ragStatus: (documentId: string) =>
    request<{ indexed: boolean; chunks: number; embedded: number; mode: string; model: string; dimensions: number }>(
      `/api/documents/${encodeURIComponent(documentId)}/rag`
    ),
  askAll: (question: string, includeSamples = true) => {
    const lang = findVoiceLanguage(getVoiceLang());
    const isExplicitNonIndian = lang.code !== 'auto' && !/^(te|hi|ta|kn|ml|bn|mr|gu|pa)(-|$)/.test(lang.code);
    const sendRomanized =
      lang.code === 'te-roman' || lang.code === 'hi-roman' ? true : isExplicitNonIndian ? false : getRomanized();
    return request<CrossDocResponse>(
      '/api/chat/all',
      send('POST', {
        question,
        includeSamples,
        language: lang.promptName || 'auto',
        romanized: sendRomanized,
      })
    );
  },
};
