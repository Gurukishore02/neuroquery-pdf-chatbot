/**
 * Persistence: SQLite (Node's built-in node:sqlite, no native dependency) + PDF files on disk.
 *
 * DATA_DIR (default ./data) holds:
 *   neuroquery.db          users, sessions, documents, chat messages
 *   uploads/<userId>/*.pdf uploaded PDF files
 * On a host, mount a persistent disk/volume at DATA_DIR so accounts survive redeploys.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'neuroquery.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  -- Uploaded documents. Sample documents are not stored here; they are generated at startup.
  CREATE TABLE IF NOT EXISTS documents (
    id                  TEXT PRIMARY KEY,
    user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                TEXT NOT NULL,
    size                INTEGER NOT NULL,
    page_count          INTEGER NOT NULL,
    summary             TEXT NOT NULL DEFAULT '',
    suggested_questions TEXT NOT NULL DEFAULT '[]',
    file_path           TEXT NOT NULL,
    created_at          INTEGER NOT NULL,
    last_opened_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, last_opened_at DESC);

  -- Saved chat threads per (user, document). Each document can have multiple independent chats.
  CREATE TABLE IF NOT EXISTS chats (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL,
    title       TEXT NOT NULL DEFAULT 'New chat',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chats_doc ON chats(user_id, document_id, updated_at DESC);

  -- Chat messages; document_id is either an uploaded document id or a sample id.
  CREATE TABLE IF NOT EXISTS messages (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL,
    chat_id     TEXT REFERENCES chats(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text        TEXT NOT NULL,
    meta        TEXT NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_doc ON messages(user_id, document_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_recent ON messages(user_id, role, created_at DESC);

  -- Last time a user opened a sample document (so samples show up in "recent").
  CREATE TABLE IF NOT EXISTS sample_opens (
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sample_id      TEXT NOT NULL,
    last_opened_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, sample_id)
  );
`);

// Migrations for databases created before roles existed (ALTER TABLE ADD COLUMN is idempotent-guarded).
function addColumnIfMissing(table: string, column: string, definition: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumnIfMissing('users', 'role', "TEXT NOT NULL DEFAULT 'user'");
addColumnIfMissing('users', 'disabled', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('users', 'last_active_at', 'INTEGER');
addColumnIfMissing('documents', 'source_type', "TEXT NOT NULL DEFAULT 'pdf'");
addColumnIfMissing('messages', 'chat_id', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at)');

export function titleFromQuestion(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New chat';
  return cleaned.length > 60 ? `${cleaned.slice(0, 59).trimEnd()}…` : cleaned;
}

// Backfill legacy messages (created before multi-chat support) into one saved chat per (user, document).
const legacyGroups = db
  .prepare(
    `SELECT user_id, document_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at
     FROM messages WHERE chat_id IS NULL GROUP BY user_id, document_id`
  )
  .all() as { user_id: string; document_id: string; first_at: number; last_at: number }[];
for (const g of legacyGroups) {
  const firstUser = db
    .prepare("SELECT text FROM messages WHERE user_id = ? AND document_id = ? AND chat_id IS NULL AND role = 'user' ORDER BY created_at LIMIT 1")
    .get(g.user_id, g.document_id) as { text: string } | undefined;
  const chatId = newId('chat');
  const title = firstUser ? titleFromQuestion(firstUser.text) : 'New chat';
  db.prepare('INSERT INTO chats (id, user_id, document_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    chatId,
    g.user_id,
    g.document_id,
    title,
    g.first_at,
    g.last_at
  );
  db.prepare('UPDATE messages SET chat_id = ? WHERE user_id = ? AND document_id = ? AND chat_id IS NULL').run(
    chatId,
    g.user_id,
    g.document_id
  );
}

// Housekeeping: drop expired sessions and any orphaned messages from legacy migrations.
db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
db.prepare('DELETE FROM messages WHERE chat_id IS NOT NULL AND chat_id NOT IN (SELECT id FROM chats)').run();

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// Row types + mappers
// ---------------------------------------------------------------------------
export interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  created_at: number;
  role: 'user' | 'admin';
  disabled: number;
  last_active_at: number | null;
}

export interface DocumentRow {
  id: string;
  user_id: string;
  name: string;
  size: number;
  page_count: number;
  summary: string;
  suggested_questions: string;
  file_path: string;
  created_at: number;
  last_opened_at: number;
  /** Original upload format: the stored file is always a PDF (Word and images are converted on upload). */
  source_type: 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image';
}

export interface ChatRow {
  id: string;
  user_id: string;
  document_id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  user_id: string;
  document_id: string;
  chat_id: string | null;
  role: 'user' | 'assistant';
  text: string;
  meta: string;
  created_at: number;
}

export function publicUser(u: UserRow) {
  return { id: u.id, name: u.name, email: u.email, createdAt: u.created_at, role: u.role ?? 'user' };
}

export function publicDocument(d: DocumentRow) {
  return {
    id: d.id,
    name: d.name,
    size: d.size,
    pageCount: d.page_count,
    summary: d.summary,
    suggestedQuestions: safeJson<string[]>(d.suggested_questions, []),
    createdAt: d.created_at,
    lastOpenedAt: d.last_opened_at,
    sourceType: d.source_type ?? 'pdf',
    isSample: false,
  };
}

export function publicChat(c: ChatRow, messageCount = 0) {
  return {
    id: c.id,
    documentId: c.document_id,
    title: c.title,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    messageCount,
  };
}

export function publicMessage(m: MessageRow) {
  return { id: m.id, role: m.role, text: m.text, timestamp: m.created_at, ...safeJson<object>(m.meta, {}) };
}

function safeJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** Typed helpers over node:sqlite statements. */
export const q = {
  get<T>(sql: string, ...params: any[]): T | undefined {
    return db.prepare(sql).get(...params) as T | undefined;
  },
  all<T>(sql: string, ...params: any[]): T[] {
    return db.prepare(sql).all(...params) as T[];
  },
  run(sql: string, ...params: any[]) {
    return db.prepare(sql).run(...params);
  },
};
