export interface DocumentInfo {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  summary: string;
  suggestedQuestions: string[];
  /** URL to stream the raw PDF binary from the server. */
  fileUrl?: string;
  /** Optional raw base64 (no data: prefix). Only populated if requested explicitly. */
  base64?: string;
  isSample?: boolean;
  /** Original upload format (stored as PDF). */
  sourceType?: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image';
  /** Diagrams, charts, photos and scanned pages found in the PDF. */
  figures?: DocumentFigure[];
}

export interface ChatSummary {
  id: string;
  documentId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  pageNumbers?: number[];
  relevantExcerpt?: string;
  isFoundInDocument?: boolean;
  topic?: string;
  suggestedFollowUps?: string[];
  timestamp: number;
  isError?: boolean;
  /** For error replies: the question that failed, so it can be retried. */
  retryQuestion?: string;
  /** A concrete example or analogy that makes the answer easier to understand. */
  example?: string;
  /** Live web findings and how they compare with the document. */
  web?: WebFindings;
  /** Diagrams from the document shown and explained in this answer. */
  figures?: AnswerFigure[];
  /** Parts of the pipeline that were skipped (e.g. rate-limited web search). */
  notes?: string[];
  /** Document-vs-web accuracy analytics (server/accuracy.ts). */
  accuracy?: AccuracyReport;
  /** Hybrid RAG retrieval metadata (pgvector semantic + keyword RRF). */
  retrieval?: RetrievalInfo;
}

export interface RetrievalInfo {
  mode: 'hybrid-pgvector' | 'hybrid-sqlite' | 'keyword';
  chunksUsed: number;
  totalChunks: number;
  semanticHits: number;
  keywordHits: number;
}

export interface CrossDocResponse {
  answer: string;
  example?: string;
  sources: { documentId: string; documentName: string; isSample: boolean; page: number; excerpt: string; score: number }[];
  retrieval: { mode: 'hybrid-pgvector' | 'hybrid-sqlite' | 'keyword'; chunksUsed: number; documentsSearched: number };
}

export type ClaimStatus = 'match' | 'partial' | 'conflict' | 'document_only' | 'web_only';

export interface AccuracyReport {
  overall: number;
  document: { score: number; excerptVerified: 'exact' | 'close' | 'no' | 'none'; verifiedPage: number | null; reasons: string[] };
  web: { score: number; sourceCount: number; reasons: string[] } | null;
  webNotApplicable?: boolean;
  agreement: { score: number; matches: number; partials: number; conflicts: number } | null;
  claims: { claim: string; document: string; web: string; status: ClaimStatus; sources: number[] }[];
  best: { source: 'document' | 'web' | 'combined'; answer: string; reason: string };
}

export interface FigureBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WebFindings {
  summary: string;
  sources: { title: string; url: string }[];
  comparison: string;
  agreement: 'agrees' | 'differs' | 'adds' | 'unrelated';
}

export interface AnswerFigure {
  id: string;
  page: number;
  title: string;
  explanation: string;
  box: FigureBox;
  url: string;
}

export interface DocumentFigure {
  id: string;
  page: number;
  box: FigureBox;
  title: string;
  kind: string;
  status: 'pending' | 'ready' | 'failed';
  url: string;
}

export interface SampleDocumentItem {
  id: string;
  name: string;
  description: string;
  category: string;
  pageCount: number;
  suggestedQuestions: string[];
}

export interface HealthStatus {
  reachable: boolean;
  hasApiKey: boolean;
  database?: 'postgres' | 'sqlite';
  rag?: { mode: string; embedModel: string; dimensions: number };
}

export interface Citation {
  page: number;
  excerpt?: string;
  /** Region to highlight on the page (fractions of page size), e.g. a diagram. */
  box?: FigureBox;
  /** Changes on every click so re-clicking the same citation still re-triggers navigation. */
  nonce: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  createdAt: number;
  role?: 'user' | 'admin';
}

/** A document as listed (no file bytes). */
export interface DocumentSummary {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  summary: string;
  suggestedQuestions: string[];
  createdAt: number;
  lastOpenedAt: number;
  isSample: boolean;
  questionCount?: number;
  sourceType?: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image';
}

export interface HistoryItem {
  id: string;
  question: string;
  documentId: string;
  chatId?: string;
  documentName: string;
  isSample: boolean;
  timestamp: number;
}

export interface DashboardData {
  stats: { documents: number; pages: number; questions: number; questionsThisWeek: number };
  recentDocuments: DocumentSummary[];
  recentSearches: HistoryItem[];
}

// ---------------------------------------------------------------------------
// Admin panel
// ---------------------------------------------------------------------------
export interface AdminOverview {
  totals: {
    users: number;
    admins: number;
    disabledUsers: number;
    activeUsers7d: number;
    documents: number;
    pages: number;
    storageBytes: number;
    questions: number;
    questionsToday: number;
  };
  daily: { date: string; signups: number; questions: number }[];
  topDocuments: { id: string; name: string; isSample: boolean; questions: number; users: number }[];
  newestUsers: { id: string; name: string; email: string; role: 'user' | 'admin'; createdAt: number }[];
  recentActivity: AdminActivityItem[];
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  disabled: boolean;
  createdAt: number;
  lastActiveAt: number | null;
  documents: number;
  questions: number;
  storage: number;
}

export interface AdminDocument {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  createdAt: number;
  lastOpenedAt: number;
  owner: { id: string; name: string; email: string };
  questions: number;
}

export interface AdminActivityItem {
  id: string;
  question: string;
  timestamp: number;
  documentId: string;
  documentName: string;
  isSample: boolean;
  user: { id: string; name: string; email: string };
  answeredFromDocument: boolean | null;
}
