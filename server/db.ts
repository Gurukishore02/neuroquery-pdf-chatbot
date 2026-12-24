/**
 * Persistence layer supporting two backends seamlessly:
 *
 *   1. PostgreSQL (recommended for Render / Supabase / production):
 *      Enabled automatically when DATABASE_URL is set.
 *      Stores all tables AND uploaded PDF/figure binaries (file_blobs) persistently
 *      so accounts, chats, and documents survive Render free-tier sleeps and redeploys.
 *
 *   2. Local SQLite fallback (zero-config local development):
 *      Used when DATABASE_URL is not set.
 *      DATA_DIR (default ./data) holds neuroquery.db + uploads/ + figures/.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import pg from 'pg';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const RAW_DATABASE_URL = (process.env.DATABASE_URL || '').trim().replace(/^["']|["']$/g, '').replace(/^DATABASE_URL=/i, '').trim();
export const IS_POSTGRES = Boolean(RAW_DATABASE_URL);
export const DB_KIND: 'postgres' | 'sqlite' = IS_POSTGRES ? 'postgres' : 'sqlite';

// Return PostgreSQL BIGINT (OID 20: timestamps, COUNT(*), SUM(...), file sizes) as JS numbers.
// Safe for all NeuroQuery values (Date.now() ~ 1.7e12 << Number.MAX_SAFE_INTEGER ~ 9e15).
pg.types.setTypeParser(20, (v: string) => Number(v));

let sqliteDb: DatabaseSync | null = null;
let pgPool: pg.Pool | null = null;
let pgHostForLog = '';

if (IS_POSTGRES) {
  let cleanUrl = RAW_DATABASE_URL;
  let isLocal = /localhost|127\.0\.0\.1/i.test(cleanUrl);
  try {
    const parsed = new URL(cleanUrl);
    pgHostForLog = parsed.hostname;
    isLocal = /^(localhost|127\.0\.0\.1|::1)$/i.test(parsed.hostname);
    // In pg v8.18+, ?sslmode=require overrides ssl:{rejectUnauthorized:false} and can fail on pooler certs.
    parsed.searchParams.delete('sslmode');
    cleanUrl = parsed.toString();
  } catch {
    // Keep cleanUrl as-is; initDb() will print a helpful redacted error if invalid.
  }

  pgPool = new pg.Pool({
    connectionString: cleanUrl,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: Number(process.env.PG_POOL_MAX) || 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
  });
  pgPool.on('error', (err) => {
    console.error('[db:postgres] Idle client error:', err.message);
  });
} else {
  sqliteDb = new DatabaseSync(path.join(DATA_DIR, 'neuroquery.db'));
}

function describePgError(err: any): string {
  const code = String(err?.code || '');
  const msg = String(err?.message || err);
  if (/\[?YOUR-PASSWORD\]?/i.test(RAW_DATABASE_URL)) {
    return 'DATABASE_URL still contains the placeholder [YOUR-PASSWORD]. Replace it with your actual Supabase database password (URL-encoded if it has special characters).';
  }
  if (code === 'ENETUNREACH' || /^db\.[a-z0-9]+\.supabase\.co$/i.test(pgHostForLog)) {
    return `Cannot reach ${pgHostForLog || 'database host'} (${code || 'network error'}). Supabase Direct connection is IPv6-only, while Render Free requires IPv4. Use the Supabase "Session pooler" URI (aws-*.pooler.supabase.com:5432) instead.`;
  }
  if (code === '28P01' || /password authentication failed/i.test(msg)) {
    return 'PostgreSQL password authentication failed. Double-check your Supabase DB password in DATABASE_URL (URL-encode special characters like @ # % ? /).';
  }
  if (code === 'ENOTFOUND' || /Invalid URL/i.test(msg)) {
    return `Invalid or unreachable DATABASE_URL host (${pgHostForLog || 'parse error'}). Paste only the raw Session pooler URI without extra spaces or quotes.`;
  }
  return `PostgreSQL connection failed (${code || 'error'}): ${msg}`;
}

/** Converts SQLite `?` placeholders (outside single-quoted literals) to PostgreSQL `$1, $2, ...`. */
function sqliteToPg(sql: string): string {
  let out = '';
  let idx = 0;
  let inSingle = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingle && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '?' && !inSingle) {
      idx++;
      out += `$${idx}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Typed async query helpers shared by SQLite and PostgreSQL backends. */
export const q = {
  async get<T>(sql: string, ...params: any[]): Promise<T | undefined> {
    if (pgPool) {
      const res = await pgPool.query(sqliteToPg(sql), params);
      return res.rows[0] as T | undefined;
    }
    return sqliteDb!.prepare(sql).get(...params) as T | undefined;
  },
  async all<T>(sql: string, ...params: any[]): Promise<T[]> {
    if (pgPool) {
      const res = await pgPool.query(sqliteToPg(sql), params);
      return res.rows as T[];
    }
    return sqliteDb!.prepare(sql).all(...params) as T[];
  },
  async run(sql: string, ...params: any[]): Promise<{ changes: number }> {
    if (pgPool) {
      const res = await pgPool.query(sqliteToPg(sql), params);
      return { changes: Number(res.rowCount ?? 0) };
    }
    const r = sqliteDb!.prepare(sql).run(...params);
    return { changes: Number(r.changes ?? 0) };
  },
};

function addSqliteColumnIfMissing(db: DatabaseSync, table: string, column: string, definition: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

let initialized = false;

/** Initializes tables, indexes, lightweight migrations, and housekeeping. Safe to call once at startup. */
export async function initDb(): Promise<void> {
  if (initialized) return;

  if (pgPool) {
    try {
      await pgPool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id             TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        email          TEXT NOT NULL,
        password_hash  TEXT NOT NULL,
        created_at     BIGINT NOT NULL,
        role           TEXT NOT NULL DEFAULT 'user',
        disabled       INTEGER NOT NULL DEFAULT 0,
        last_active_at BIGINT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS documents (
        id                  TEXT PRIMARY KEY,
        user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name                TEXT NOT NULL,
        size                BIGINT NOT NULL,
        page_count          INTEGER NOT NULL,
        summary             TEXT NOT NULL DEFAULT '',
        suggested_questions TEXT NOT NULL DEFAULT '[]',
        file_path           TEXT NOT NULL,
        created_at          BIGINT NOT NULL,
        last_opened_at      BIGINT NOT NULL,
        source_type         TEXT NOT NULL DEFAULT 'pdf'
      );
      CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, last_opened_at DESC);

      CREATE TABLE IF NOT EXISTS chats (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL,
        title       TEXT NOT NULL DEFAULT 'New chat',
        created_at  BIGINT NOT NULL,
        updated_at  BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chats_doc ON chats(user_id, document_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS messages (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL,
        chat_id     TEXT REFERENCES chats(id) ON DELETE CASCADE,
        role        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        text        TEXT NOT NULL,
        meta        TEXT NOT NULL DEFAULT '{}',
        created_at  BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_doc ON messages(user_id, document_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_recent ON messages(user_id, role, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);

      CREATE TABLE IF NOT EXISTS sample_opens (
        user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sample_id      TEXT NOT NULL,
        last_opened_at BIGINT NOT NULL,
        PRIMARY KEY (user_id, sample_id)
      );

      CREATE TABLE IF NOT EXISTS figures (
        id          TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        owner_id    TEXT NOT NULL,
        page        INTEGER NOT NULL,
        idx         INTEGER NOT NULL,
        box         TEXT NOT NULL,
        width       INTEGER NOT NULL,
        height      INTEGER NOT NULL,
        full_page   INTEGER NOT NULL DEFAULT 0,
        file_path   TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'pending',
        title       TEXT NOT NULL DEFAULT '',
        kind        TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        created_at  BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_figures_doc ON figures(document_id, page, idx);

      CREATE EXTENSION IF NOT EXISTS vector;

      CREATE TABLE IF NOT EXISTS file_blobs (
        key          TEXT PRIMARY KEY,
        content_type TEXT NOT NULL,
        data         BYTEA NOT NULL,
        size         BIGINT NOT NULL,
        created_at   BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS doc_chunks (
        id          TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        owner_id    TEXT NOT NULL,
        page        INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        content     TEXT NOT NULL,
        embedding   vector(768),
        created_at  BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc ON doc_chunks(document_id, page, chunk_index);
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_owner ON doc_chunks(owner_id);
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_embedding_hnsw ON doc_chunks USING hnsw (embedding vector_cosine_ops);

      -- Lock down all tables from Supabase public Data API (anon/authenticated).
      -- Our Express backend connects via the server-side Postgres role (DATABASE_URL).
      ALTER TABLE users ENABLE ROW LEVEL SECURITY;
      ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
      ALTER TABLE chats ENABLE ROW LEVEL SECURITY;
      ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
      ALTER TABLE sample_opens ENABLE ROW LEVEL SECURITY;
      ALTER TABLE figures ENABLE ROW LEVEL SECURITY;
      ALTER TABLE file_blobs ENABLE ROW LEVEL SECURITY;
      ALTER TABLE doc_chunks ENABLE ROW LEVEL SECURITY;
    `);
    } catch (err) {
      throw new Error(describePgError(err));
    }
  } else {
    const db = sqliteDb!;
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

      CREATE TABLE IF NOT EXISTS chats (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL,
        title       TEXT NOT NULL DEFAULT 'New chat',
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chats_doc ON chats(user_id, document_id, updated_at DESC);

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

      CREATE TABLE IF NOT EXISTS sample_opens (
        user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sample_id      TEXT NOT NULL,
        last_opened_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, sample_id)
      );

      CREATE TABLE IF NOT EXISTS figures (
        id          TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        owner_id    TEXT NOT NULL,
        page        INTEGER NOT NULL,
        idx         INTEGER NOT NULL,
        box         TEXT NOT NULL,
        width       INTEGER NOT NULL,
        height      INTEGER NOT NULL,
        full_page   INTEGER NOT NULL DEFAULT 0,
        file_path   TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'pending',
        title       TEXT NOT NULL DEFAULT '',
        kind        TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_figures_doc ON figures(document_id, page, idx);

      CREATE TABLE IF NOT EXISTS doc_chunks (
        id          TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        owner_id    TEXT NOT NULL,
        page        INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        content     TEXT NOT NULL,
        embedding   TEXT,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_doc ON doc_chunks(document_id, page, chunk_index);
      CREATE INDEX IF NOT EXISTS idx_doc_chunks_owner ON doc_chunks(owner_id);
    `);

    addSqliteColumnIfMissing(db, 'users', 'role', "TEXT NOT NULL DEFAULT 'user'");
    addSqliteColumnIfMissing(db, 'users', 'disabled', 'INTEGER NOT NULL DEFAULT 0');
    addSqliteColumnIfMissing(db, 'users', 'last_active_at', 'INTEGER');
    addSqliteColumnIfMissing(db, 'documents', 'source_type', "TEXT NOT NULL DEFAULT 'pdf'");
    addSqliteColumnIfMissing(db, 'messages', 'chat_id', 'TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at)');
  }

  // Backfill legacy messages (created before multi-chat support) into one saved chat per (user, document).
  const legacyGroups = await q.all<{ user_id: string; document_id: string; first_at: number; last_at: number }>(
    `SELECT user_id, document_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at
     FROM messages WHERE chat_id IS NULL GROUP BY user_id, document_id`
  );
  for (const g of legacyGroups) {
    const firstUser = await q.get<{ text: string }>(
      "SELECT text FROM messages WHERE user_id = ? AND document_id = ? AND chat_id IS NULL AND role = 'user' ORDER BY created_at LIMIT 1",
      g.user_id,
      g.document_id
    );
    const chatId = newId('chat');
    const title = firstUser ? titleFromQuestion(firstUser.text) : 'New chat';
    await q.run(
      'INSERT INTO chats (id, user_id, document_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      chatId,
      g.user_id,
      g.document_id,
      title,
      g.first_at,
      g.last_at
    );
    await q.run(
      'UPDATE messages SET chat_id = ? WHERE user_id = ? AND document_id = ? AND chat_id IS NULL',
      chatId,
      g.user_id,
      g.document_id
    );
  }

  // Housekeeping: drop expired sessions and any orphaned messages from legacy migrations.
  await q.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  await q.run('DELETE FROM messages WHERE chat_id IS NOT NULL AND chat_id NOT IN (SELECT id FROM chats)');

  initialized = true;
}

// ---------------------------------------------------------------------------
// Persistent binary storage (local disk cache + Postgres file_blobs backing)
// ---------------------------------------------------------------------------
export function relDataKey(fullPath: string): string {
  return path.relative(DATA_DIR, fullPath).split(path.sep).join('/');
}

function escapeLike(prefix: string): string {
  return prefix.replace(/[%_\\]/g, (c) => `\\${c}`);
}

/** Saves binary data to local disk AND (on Postgres) persists it in file_blobs so it survives restarts. */
export async function saveBlob(relKey: string, fullPath: string, data: Buffer, contentType: string): Promise<void> {
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, data);
  if (pgPool) {
    await q.run(
      `INSERT INTO file_blobs (key, content_type, data, size, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, size = excluded.size`,
      relKey,
      contentType,
      data,
      data.length,
      Date.now()
    );
  }
}

/** Reads a file from local disk, or restores it from Postgres file_blobs into local cache if missing. */
export async function readBlob(relKey: string, fullPath: string): Promise<Buffer | null> {
  if (fs.existsSync(fullPath)) {
    return fs.readFileSync(fullPath);
  }
  if (pgPool) {
    const row = await q.get<{ data: Buffer }>('SELECT data FROM file_blobs WHERE key = ?', relKey);
    if (row?.data) {
      const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, buf);
      return buf;
    }
  }
  return null;
}

/** Ensures a file exists on local disk (restoring from Postgres if needed) and returns its path or null. */
export async function ensureBlobPath(relKey: string, fullPath: string): Promise<string | null> {
  if (fs.existsSync(fullPath)) return fullPath;
  const buf = await readBlob(relKey, fullPath);
  return buf ? fullPath : null;
}

export async function deleteBlob(relKey: string, fullPath: string): Promise<void> {
  fs.rmSync(fullPath, { force: true });
  if (pgPool) {
    await q.run('DELETE FROM file_blobs WHERE key = ?', relKey);
  }
}

export async function deleteBlobPrefix(prefix: string, dirPath: string): Promise<void> {
  fs.rmSync(dirPath, { recursive: true, force: true });
  if (pgPool) {
    const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`;
    await q.run("DELETE FROM file_blobs WHERE key LIKE ? ESCAPE '\\'", `${escapeLike(normalized)}%`);
  }
}

export function titleFromQuestion(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New chat';
  return cleaned.length > 60 ? `${cleaned.slice(0, 59).trimEnd()}…` : cleaned;
}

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
