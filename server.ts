import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SAMPLE_DOCUMENTS } from './server/samplePdfs.ts';

// Load .env.local first, then .env. This must run before the modules below read process.env.
dotenv.config({ path: ['.env.local', '.env'], quiet: true });
const { HttpError, MODELS, askJson, buildContext, forgetText, getPageTexts, hasApiKey } = await import('./server/ai.ts');
const { DATA_DIR, UPLOAD_DIR, newId, publicChat, publicDocument, publicMessage, publicUser, q, titleFromQuestion } = await import('./server/db.ts');
type ChatRow = import('./server/db.ts').ChatRow;
type DocumentRow = import('./server/db.ts').DocumentRow;
type MessageRow = import('./server/db.ts').MessageRow;
type UserRow = import('./server/db.ts').UserRow;
const auth = await import('./server/auth.ts');

// Demo accounts: `npm run seed` (seed and exit) or SEED_DEMO=true (seed on every start; idempotent).
if (process.argv.includes('--seed') || process.env.SEED_DEMO === 'true') {
  const { seedDemo } = await import('./server/seed.ts');
  const r = seedDemo();
  const status = (x: { created: boolean; password?: string }) => (x.created ? 'created' : x.password ? 'password reset' : 'already exists');
  console.log(`Demo admin ${r.admin.email}: ${status(r.admin)} · Demo user ${r.user.email}: ${status(r.user)}`);
  if (r.credentialsFile) console.log(`Demo login details written to ${r.credentialsFile}`);
  if (process.argv.includes('--seed')) process.exit(0);
}
const figs = await import('./server/figureStore.ts');
const insight = await import('./server/insight.ts');
const gemini = await import('./server/gemini.ts');
const { computeAccuracy } = await import('./server/accuracy.ts');
const { buildChatPdf } = await import('./server/exportPdf.ts');
const { convertToPdf } = await import('./server/convert.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const MAX_PDF_BYTES = 50 * 1024 * 1024;

// Only accept large JSON payloads on authenticated upload / voice routes; cap all other routes at 1 MB.
const jsonSmall = express.json({ limit: '1mb' });
const jsonUpload = express.json({ limit: '70mb' });
const jsonVoice = express.json({ limit: '25mb' });
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
app.use((req, res, next) =>
  req.method === 'POST' && (req.path === '/api/documents' || req.path === '/api/audio/transcribe') ? next() : jsonSmall(req, res, next)
);
// Hosting platforms sit behind a proxy: trust it so req.ip / req.secure reflect the visitor.
app.set('trust proxy', 1);

// Optional CORS for split-origin deployments (e.g. CORS_ORIGIN=https://your-app.vercel.app).
const allowedOrigins = new Set(
  (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);
if (allowedOrigins.size > 0) {
  app.use((req, res, next) => {
    const origin = req.headers.origin?.replace(/\/+$/, '');
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
}

// ---------------------------------------------------------------------------
// Rate limiting (per signed-in user, or per IP when signed out)
// ---------------------------------------------------------------------------
function rateLimit(name: string, perMinute: number): express.RequestHandler {
  const hits = new Map<string, number[]>();
  setInterval(() => {
    const cutoff = Date.now() - 60_000;
    for (const [key, times] of hits) {
      const recent = times.filter((t) => t > cutoff);
      if (recent.length) hits.set(key, recent);
      else hits.delete(key);
    }
  }, 60_000).unref();

  return (req, res, next) => {
    const key = req.user?.id || req.ip || 'unknown';
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => t > now - 60_000);
    if (recent.length >= perMinute) {
      const retryAfter = Math.ceil((recent[0] + 60_000 - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: `Too many ${name} requests. Please wait ${retryAfter}s and try again.`, code: 'RATE_LIMIT' });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

const chatLimiter = rateLimit('questions', Number(process.env.RATE_LIMIT_CHAT) || 20);
const uploadLimiter = rateLimit('upload', Number(process.env.RATE_LIMIT_UPLOAD) || 6);
const authLimiter = rateLimit('sign-in', Number(process.env.RATE_LIMIT_AUTH) || 10);
const voiceLimiter = rateLimit('voice', Number(process.env.RATE_LIMIT_VOICE) || 20);

// ---------------------------------------------------------------------------
// Documents: samples (shared, generated at startup) + per-user uploads (DB + disk)
// ---------------------------------------------------------------------------
const SAMPLES = new Map(SAMPLE_DOCUMENTS.map((s) => [s.id, s]));

interface ResolvedDoc {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  summary: string;
  suggestedQuestions: string[];
  isSample: boolean;
  category?: string;
  filePath?: string;
  base64: () => string;
}

function resolveDocument(user: UserRow, id: string): ResolvedDoc | undefined {
  const sample = SAMPLES.get(id);
  if (sample) {
    return {
      id: sample.id,
      name: sample.name,
      size: Buffer.byteLength(sample.base64, 'base64'),
      pageCount: sample.pageCount,
      summary: sample.description,
      suggestedQuestions: sample.suggestedQuestions,
      isSample: true,
      category: sample.category,
      base64: () => sample.base64,
    };
  }
  const row = q.get<DocumentRow>('SELECT * FROM documents WHERE id = ? AND user_id = ?', id, user.id);
  if (!row) return undefined;
  const d = publicDocument(row);
  return { ...d, filePath: row.file_path, base64: () => fs.readFileSync(row.file_path).toString('base64') };
}

function documentName(id: string, fallback = 'Deleted document'): string {
  return SAMPLES.get(id)?.name ?? q.get<{ name: string }>('SELECT name FROM documents WHERE id = ?', id)?.name ?? fallback;
}

function markOpened(user: UserRow, doc: ResolvedDoc) {
  const now = Date.now();
  if (doc.isSample) {
    q.run(
      `INSERT INTO sample_opens (user_id, sample_id, last_opened_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id, sample_id) DO UPDATE SET last_opened_at = excluded.last_opened_at`,
      user.id,
      doc.id,
      now
    );
  } else {
    q.run('UPDATE documents SET last_opened_at = ? WHERE id = ?', now, doc.id);
  }
}

/** Uploaded documents plus samples the user has opened, most recent first. */
function recentDocuments(user: UserRow, limit: number) {
  const uploads = q
    .all<DocumentRow>('SELECT * FROM documents WHERE user_id = ? ORDER BY last_opened_at DESC LIMIT ?', user.id, limit)
    .map(publicDocument);
  const samples = q
    .all<{ sample_id: string; last_opened_at: number }>(
      'SELECT sample_id, last_opened_at FROM sample_opens WHERE user_id = ? ORDER BY last_opened_at DESC LIMIT ?',
      user.id,
      limit
    )
    .flatMap((r) => {
      const s = SAMPLES.get(r.sample_id);
      return s
        ? [{ id: s.id, name: s.name, size: Buffer.byteLength(s.base64, 'base64'), pageCount: s.pageCount, summary: s.description, suggestedQuestions: s.suggestedQuestions, createdAt: r.last_opened_at, lastOpenedAt: r.last_opened_at, isSample: true }]
        : [];
    });
  return [...uploads, ...samples].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, limit);
}

function stripDataUrl(b64: string): string {
  return b64.replace(/^data:[^;]+;base64,/, '');
}

function isPdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 1024).toString('latin1').includes('%PDF-');
}

function sendError(res: express.Response, err: any, fallback = 'Unexpected server error.') {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error(err);
  res.status(500).json({ error: err?.message || fallback });
}

// ---------------------------------------------------------------------------
// Public routes
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    provider: 'groq',
    hasApiKey: hasApiKey(),
    hasGeminiKey: gemini.hasGeminiKey(),
    sttProvider: gemini.hasGeminiKey() ? 'gemini' : 'groq-whisper',
    ttsProvider: gemini.hasGeminiKey() ? 'gemini' : 'browser',
    models: MODELS,
  });
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
app.post('/api/auth/signup', authLimiter, (req, res) => {
  const { name, email, password } = req.body ?? {};
  const invalid = auth.validateSignup(name, email, password);
  if (invalid) {
    res.status(400).json({ error: invalid });
    return;
  }
  if (q.get('SELECT 1 FROM users WHERE email = ?', email.trim())) {
    res.status(409).json({ error: 'An account with this email already exists. Try signing in.' });
    return;
  }
  const user: UserRow = {
    id: newId('usr'),
    name: name.trim(),
    email: email.trim().toLowerCase(),
    password_hash: auth.hashPassword(password),
    created_at: Date.now(),
    role: 'user',
    disabled: 0,
    last_active_at: Date.now(),
  };
  q.run('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)', user.id, user.name, user.email, user.password_hash, user.created_at);
  auth.startSession(req, res, user.id);
  res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { email, password } = req.body ?? {};
  const user = typeof email === 'string' ? q.get<UserRow>('SELECT * FROM users WHERE email = ?', email.trim()) : undefined;
  if (!user || typeof password !== 'string' || !auth.verifyPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'Incorrect email or password.' });
    return;
  }
  if (user.disabled) {
    res.status(403).json({ error: 'This account has been disabled. Please contact the administrator.', code: 'DISABLED' });
    return;
  }
  auth.startSession(req, res, user.id);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  auth.endSession(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = auth.currentUser(req);
  res.json({ user: user ? publicUser(user) : null });
});

// Everything below requires a signed-in user.
app.use('/api', auth.requireAuth);

// Admin panel API (admins only).
const { adminRouter } = await import('./server/admin.ts');
app.use(
  '/api/admin',
  auth.requireAdmin,
  adminRouter({
    documentName: (id) => documentName(id),
    isSample: (id) => SAMPLES.has(id),
    forgetText,
    deleteFigures: figs.deleteFigures,
  })
);

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------
app.patch('/api/me', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (name.length < 2 || name.length > 60) {
    res.status(400).json({ error: 'Name must be between 2 and 60 characters.' });
    return;
  }
  q.run('UPDATE users SET name = ? WHERE id = ?', name, req.user!.id);
  res.json({ user: publicUser({ ...req.user!, name }) });
});

app.post('/api/me/password', authLimiter, (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (typeof currentPassword !== 'string' || !auth.verifyPassword(currentPassword, req.user!.password_hash)) {
    res.status(400).json({ error: 'Your current password is incorrect.' });
    return;
  }
  const invalid = auth.validatePassword(newPassword);
  if (invalid) {
    res.status(400).json({ error: invalid });
    return;
  }
  q.run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(newPassword), req.user!.id);
  auth.endOtherSessions(req, req.user!.id);
  res.json({ ok: true });
});

app.delete('/api/me', authLimiter, (req, res) => {
  const { password } = req.body ?? {};
  if (typeof password !== 'string' || !auth.verifyPassword(password, req.user!.password_hash)) {
    res.status(400).json({ error: 'Password is incorrect.' });
    return;
  }
  const docs = q.all<DocumentRow>('SELECT * FROM documents WHERE user_id = ?', req.user!.id);
  q.run('DELETE FROM users WHERE id = ?', req.user!.id); // cascades to sessions, documents, messages
  for (const d of docs) (forgetText(d.id), figs.deleteFigures(d.id));
  fs.rmSync(path.join(UPLOAD_DIR, req.user!.id), { recursive: true, force: true });
  auth.endSession(req, res);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Dashboard + history
// ---------------------------------------------------------------------------
app.get('/api/dashboard', (req, res) => {
  const uid = req.user!.id;
  const stats = {
    documents: q.get<{ n: number }>('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?', uid)!.n,
    pages: q.get<{ n: number }>('SELECT COALESCE(SUM(page_count), 0) AS n FROM documents WHERE user_id = ?', uid)!.n,
    questions: q.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'user'", uid)!.n,
    questionsThisWeek: q.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'user' AND created_at > ?",
      uid,
      Date.now() - 7 * 86_400_000
    )!.n,
  };
  res.json({ stats, recentDocuments: recentDocuments(req.user!, 6), recentSearches: history(req.user!, '', 6) });
});

function listChats(userId: string, documentId: string) {
  const rows = q.all<ChatRow & { message_count: number }>(
    `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id AND m.role = 'user') AS message_count
     FROM chats c WHERE c.user_id = ? AND c.document_id = ? ORDER BY c.updated_at DESC`,
    userId,
    documentId
  );
  return rows.map((r) => publicChat(r, r.message_count));
}

function history(user: UserRow, search: string, limit: number) {
  const rows = search
    ? q.all<MessageRow>(
        "SELECT * FROM messages WHERE user_id = ? AND role = 'user' AND text LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?",
        user.id,
        `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`,
        limit
      )
    : q.all<MessageRow>("SELECT * FROM messages WHERE user_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT ?", user.id, limit);
  return rows.map((m) => ({
    id: m.id,
    question: m.text,
    documentId: m.document_id,
    chatId: m.chat_id ?? undefined,
    documentName: documentName(m.document_id),
    isSample: SAMPLES.has(m.document_id),
    timestamp: m.created_at,
  }));
}

app.get('/api/history', (req, res) => {
  const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
  res.json({ items: history(req.user!, search, limit) });
});

app.delete('/api/history', (req, res) => {
  q.run('DELETE FROM messages WHERE user_id = ?', req.user!.id);
  q.run('DELETE FROM chats WHERE user_id = ?', req.user!.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------
/** Serves a figure image to the document's owner (or anyone signed in, for sample documents). */
app.get('/api/documents/:id/figures/:figureId', (req, res) => {
  const doc = resolveDocument(req.user!, req.params.id);
  const fig = doc ? figs.figuresFor(doc.id).find((f) => f.id === req.params.figureId) : undefined;
  if (!fig || !fs.existsSync(fig.file_path)) {
    res.status(404).json({ error: 'Figure not found.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.type('png').send(fs.readFileSync(fig.file_path));
});

/** Downloads the signed-in user's conversation about a document as a PDF report. */
app.get('/api/documents/:id/export.pdf', async (req, res) => {
  try {
    const doc = resolveDocument(req.user!, req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const chatId = typeof req.query.chatId === 'string' && req.query.chatId ? req.query.chatId : null;
    const validChat = chatId
      ? q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ? AND document_id = ?', chatId, req.user!.id, doc.id)
      : undefined;
    const messages = (
      validChat
        ? q.all<MessageRow>('SELECT * FROM messages WHERE user_id = ? AND chat_id = ? ORDER BY created_at', req.user!.id, validChat.id)
        : q.all<MessageRow>('SELECT * FROM messages WHERE user_id = ? AND document_id = ? ORDER BY created_at', req.user!.id, doc.id)
    ).map(publicMessage);
    const figures = figs.figuresFor(doc.id);
    const pdf = await buildChatPdf({
      user: { name: req.user!.name, email: req.user!.email },
      document: { name: doc.name, pageCount: doc.pageCount, isSample: doc.isSample },
      messages,
      figurePath: (id) => figures.find((f) => f.id === id)?.file_path,
    });
    const base = `${doc.name.replace(/\.pdf$/i, '')} - chat report.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="chat-report.pdf"; filename*=UTF-8''${encodeURIComponent(base)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  } catch (err) {
    sendError(res, err, 'Could not create the PDF.');
  }
});

app.get('/api/samples', (_req, res) => {
  res.json({
    samples: SAMPLE_DOCUMENTS.map((doc) => ({
      id: doc.id,
      name: doc.name,
      description: doc.description,
      category: doc.category,
      pageCount: doc.pageCount,
      suggestedQuestions: doc.suggestedQuestions,
    })),
  });
});

app.get('/api/documents', (req, res) => {
  const rows = q.all<DocumentRow>('SELECT * FROM documents WHERE user_id = ? ORDER BY last_opened_at DESC', req.user!.id);
  const counts = new Map(
    q
      .all<{ document_id: string; n: number }>(
        "SELECT document_id, COUNT(*) AS n FROM messages WHERE user_id = ? AND role = 'user' GROUP BY document_id",
        req.user!.id
      )
      .map((r) => [r.document_id, r.n])
  );
  res.json({ documents: rows.map((r) => ({ ...publicDocument(r), questionCount: counts.get(r.id) ?? 0 })) });
});

/** Streams the raw PDF file to the signed-in owner (or anyone signed in, for sample documents). */
app.get('/api/documents/:id/file', (req, res) => {
  try {
    const doc = resolveDocument(req.user!, req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.', code: 'DOC_NOT_FOUND' });
      return;
    }
    const base = doc.name.replace(/\.pdf$/i, '') + '.pdf';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="document.pdf"; filename*=UTF-8''${encodeURIComponent(base)}`);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (doc.filePath) {
      if (!fs.existsSync(doc.filePath)) {
        res.status(404).json({ error: 'Document file is missing from storage.' });
        return;
      }
      res.sendFile(path.resolve(doc.filePath));
      return;
    }
    res.send(Buffer.from(doc.base64(), 'base64'));
  } catch (err) {
    sendError(res, err, 'Could not load the document file.');
  }
});

/** Opens a document: returns its details, file URL, saved chats and the active chat's messages. */
app.get('/api/documents/:id', (req, res) => {
  try {
    const doc = resolveDocument(req.user!, req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.', code: 'DOC_NOT_FOUND' });
      return;
    }
    markOpened(req.user!, doc);
    const chats = listChats(req.user!.id, doc.id);
    const requestedChatId = typeof req.query.chatId === 'string' && req.query.chatId ? req.query.chatId : null;
    const activeChat = requestedChatId ? chats.find((c) => c.id === requestedChatId) ?? chats[0] : chats[0];
    const activeChatId = activeChat?.id ?? null;
    const messages = activeChatId
      ? q
          .all<MessageRow>('SELECT * FROM messages WHERE user_id = ? AND chat_id = ? ORDER BY created_at', req.user!.id, activeChatId)
          .map(publicMessage)
      : [];
    const { base64, filePath: _fp, ...info } = doc;
    const includeBase64 = req.query.includeBase64 === '1';
    res.json({
      document: {
        ...info,
        fileUrl: `/api/documents/${encodeURIComponent(doc.id)}/file`,
        ...(includeBase64 ? { base64: base64() } : {}),
        figures: figs.figuresFor(doc.id).map(figs.publicFigure),
      },
      chats,
      activeChatId,
      messages,
    });
  } catch (err) {
    sendError(res, err, 'Could not open the document.');
  }
});

app.post('/api/documents', uploadLimiter, jsonUpload, async (req, res) => {
  let createdId: string | null = null;
  let createdFilePath: string | null = null;
  let committed = false;
  try {
    const { name, base64 } = req.body ?? {};
    if (typeof base64 !== 'string' || !base64 || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Document name and base64 data are required.' });
      return;
    }
    const original = Buffer.from(stripDataUrl(base64), 'base64');
    if (original.length === 0) {
      res.status(400).json({ error: 'The uploaded file is empty.' });
      return;
    }
    if (original.length > MAX_PDF_BYTES) {
      res.status(413).json({ error: 'The file is larger than the 50 MB limit.' });
      return;
    }

    // Word documents and images are converted to (searchable) PDFs; PDFs pass through unchanged.
    const converted = await convertToPdf(name, original);
    const buffer = converted.pdf;
    if (!isPdf(buffer)) {
      res.status(400).json({ error: 'The file could not be converted to a readable document.' });
      return;
    }
    const cleanBase64 = buffer.toString('base64');

    const id = newId('doc');
    createdId = id;
    let pages: string[];
    try {
      pages = await getPageTexts(id, cleanBase64);
    } catch (err: any) {
      res.status(400).json({ error: `This file could not be read${err?.message ? `: ${err.message}` : '.'}` });
      return;
    }

    const pageCount = Math.max(1, pages.length);
    let summary = '';
    let suggestedQuestions = [
      'What are the key points in this document?',
      'What are the main conclusions or recommendations?',
      'What data or statistics are highlighted?',
    ];
    let warning: string | undefined = converted.notes.length ? converted.notes.join(' ') : undefined;

    // Capture embedded images (diagrams, charts, photos, scanned pages); AI descriptions follow in the background.
    let figureCount = 0;
    try {
      figureCount = await figs.captureFigures(id, req.user!.id, cleanBase64);
    } catch (err: any) {
      console.warn('Figure extraction failed:', err?.message);
    }

    if (!pages.some((p) => p.trim())) {
      const scanNote = figureCount
        ? 'This looks like a scanned PDF. Its pages are being read from the images in the background; questions will work in a minute.'
        : 'No selectable text or images were found, so questions cannot be answered from this PDF.';
      warning = [warning, scanNote].filter(Boolean).join(' ');
    } else {
      try {
        const parsed = await askJson(
          [
            {
              role: 'system',
              content:
                'You analyze PDF documents. Reply with JSON only: {"summary": string, "suggestedQuestions": string[]}. ' +
                'summary: 2 concise sentences. suggestedQuestions: 4 specific questions that are clearly answered by the text.',
            },
            { role: 'user', content: `Document "${name}" (${pageCount} pages):\n\n${buildContext(pages, '', 12000)}` },
          ],
          700
        );
        if (typeof parsed.summary === 'string') summary = parsed.summary;
        if (Array.isArray(parsed.suggestedQuestions)) {
          const qs = parsed.suggestedQuestions.filter((x: unknown) => typeof x === 'string' && x.trim()).slice(0, 4);
          if (qs.length) suggestedQuestions = qs;
        }
      } catch (aiErr: any) {
        warning = [warning, aiErr?.message || 'AI analysis failed.'].filter(Boolean).join(' ');
        console.warn('AI pre-analysis skipped:', warning);
      }
    }

    const userDir = path.join(UPLOAD_DIR, req.user!.id);
    fs.mkdirSync(userDir, { recursive: true });
    const filePath = path.join(userDir, `${id}.pdf`);
    createdFilePath = filePath;
    fs.writeFileSync(filePath, buffer);

    const now = Date.now();
    q.run(
      `INSERT INTO documents (id, user_id, name, size, page_count, summary, suggested_questions, file_path, created_at, last_opened_at, source_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      req.user!.id,
      name.trim().slice(0, 200),
      original.length,
      pageCount,
      summary,
      JSON.stringify(suggestedQuestions),
      filePath,
      now,
      now,
      converted.kind
    );
    committed = true;

    const row = q.get<DocumentRow>('SELECT * FROM documents WHERE id = ?', id)!;
    figs.describeInBackground(id, pages);
    res.status(201).json({
      document: {
        ...publicDocument(row),
        fileUrl: `/api/documents/${encodeURIComponent(id)}/file`,
        figures: figs.figuresFor(id).map(figs.publicFigure),
      },
      warning,
    });
  } catch (err) {
    if (!committed && createdId) {
      forgetText(createdId);
      figs.deleteFigures(createdId);
      if (createdFilePath) fs.rmSync(createdFilePath, { force: true });
    }
    sendError(res, err, 'Failed to upload the document.');
  }
});

app.patch('/api/documents/:id', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 200) : '';
  if (!name) {
    res.status(400).json({ error: 'Name is required.' });
    return;
  }
  const result = q.run('UPDATE documents SET name = ? WHERE id = ? AND user_id = ?', name, req.params.id, req.user!.id);
  if (!result.changes) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  res.json({ ok: true });
});

app.delete('/api/documents/:id', (req, res) => {
  const row = q.get<DocumentRow>('SELECT * FROM documents WHERE id = ? AND user_id = ?', req.params.id, req.user!.id);
  if (!row) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  q.run('DELETE FROM messages WHERE user_id = ? AND document_id = ?', req.user!.id, row.id);
  q.run('DELETE FROM chats WHERE user_id = ? AND document_id = ?', req.user!.id, row.id);
  q.run('DELETE FROM documents WHERE id = ?', row.id);
  fs.rmSync(row.file_path, { force: true });
  forgetText(row.id);
  figs.deleteFigures(row.id);
  res.json({ ok: true });
});

app.delete('/api/documents/:id/messages', (req, res) => {
  const doc = resolveDocument(req.user!, req.params.id);
  if (!doc) {
    res.status(404).json({ error: 'Document not found.', code: 'DOC_NOT_FOUND' });
    return;
  }
  const chatId = typeof req.query.chatId === 'string' && req.query.chatId ? req.query.chatId : null;
  if (chatId) {
    const chat = q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ? AND document_id = ?', chatId, req.user!.id, doc.id);
    if (!chat) {
      res.status(404).json({ error: 'Chat not found.' });
      return;
    }
    q.run('DELETE FROM messages WHERE user_id = ? AND chat_id = ?', req.user!.id, chat.id);
    q.run("UPDATE chats SET title = 'New chat', updated_at = ? WHERE id = ?", Date.now(), chat.id);
  } else {
    q.run('DELETE FROM messages WHERE user_id = ? AND document_id = ?', req.user!.id, doc.id);
    q.run('DELETE FROM chats WHERE user_id = ? AND document_id = ?', req.user!.id, doc.id);
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Chat threads (multiple saved conversations per document)
// ---------------------------------------------------------------------------
app.get('/api/documents/:id/chats', (req, res) => {
  const doc = resolveDocument(req.user!, req.params.id);
  if (!doc) {
    res.status(404).json({ error: 'Document not found.', code: 'DOC_NOT_FOUND' });
    return;
  }
  res.json({ chats: listChats(req.user!.id, doc.id) });
});

app.post('/api/documents/:id/chats', (req, res) => {
  const doc = resolveDocument(req.user!, req.params.id);
  if (!doc) {
    res.status(404).json({ error: 'Document not found.', code: 'DOC_NOT_FOUND' });
    return;
  }
  const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 100) : '';
  const now = Date.now();
  const chat: ChatRow = {
    id: newId('chat'),
    user_id: req.user!.id,
    document_id: doc.id,
    title: rawTitle || 'New chat',
    created_at: now,
    updated_at: now,
  };
  q.run(
    'INSERT INTO chats (id, user_id, document_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    chat.id, chat.user_id, chat.document_id, chat.title, chat.created_at, chat.updated_at
  );
  res.status(201).json({ chat: publicChat(chat, 0) });
});

app.get('/api/chats/:chatId/messages', (req, res) => {
  const chat = q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ?', req.params.chatId, req.user!.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.', code: 'CHAT_NOT_FOUND' });
    return;
  }
  const messages = q
    .all<MessageRow>('SELECT * FROM messages WHERE user_id = ? AND chat_id = ? ORDER BY created_at', req.user!.id, chat.id)
    .map(publicMessage);
  const count = q.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND role = 'user'", chat.id)!.n;
  res.json({ chat: publicChat(chat, count), messages });
});

app.patch('/api/chats/:chatId', (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 100) : '';
  if (!title) {
    res.status(400).json({ error: 'Title is required.' });
    return;
  }
  const chat = q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ?', req.params.chatId, req.user!.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.', code: 'CHAT_NOT_FOUND' });
    return;
  }
  const now = Date.now();
  q.run('UPDATE chats SET title = ?, updated_at = ? WHERE id = ?', title, now, chat.id);
  const count = q.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND role = 'user'", chat.id)!.n;
  res.json({ chat: publicChat({ ...chat, title, updated_at: now }, count) });
});

app.delete('/api/chats/:chatId', (req, res) => {
  const chat = q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ?', req.params.chatId, req.user!.id);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.', code: 'CHAT_NOT_FOUND' });
    return;
  }
  q.run('DELETE FROM messages WHERE user_id = ? AND chat_id = ?', req.user!.id, chat.id);
  q.run('DELETE FROM chats WHERE id = ?', chat.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Voice: Multilingual Speech-to-Text (Gemini primary, Groq Whisper fallback)
// ---------------------------------------------------------------------------
app.post('/api/audio/transcribe', voiceLimiter, jsonVoice, async (req, res) => {
  try {
    const { audioBase64, mimeType, language, documentId, romanized } = req.body ?? {};
    if (typeof audioBase64 !== 'string' || !audioBase64) {
      res.status(400).json({ error: 'Audio data is required.' });
      return;
    }
    const audio = Buffer.from(stripDataUrl(audioBase64), 'base64');
    if (audio.length === 0) {
      res.status(400).json({ error: 'Recorded audio is empty.' });
      return;
    }
    if (audio.length > MAX_AUDIO_BYTES) {
      res.status(413).json({ error: 'Audio recording is larger than the 15 MB limit.' });
      return;
    }
    const safeMime = typeof mimeType === 'string' && mimeType.startsWith('audio/') ? mimeType : 'audio/webm';
    const langCode = typeof language === 'string' ? language.trim().slice(0, 12) : undefined;
    const isRoman = romanized === true || langCode === 'te-roman' || langCode === 'hi-roman';
    const shortLang = langCode && langCode !== 'auto' ? langCode.split('-')[0].toLowerCase() : undefined;
    const doc = typeof documentId === 'string' ? resolveDocument(req.user!, documentId) : undefined;
    const docCtx = doc ? `${doc.name.replace(/\.pdf$/i, '')}\n${doc.summary || ''}`.trim() : undefined;

    // 1. Primary: Gemini native multimodal audio (best for auto-detect & Telugu/Hindi/English code-mixing).
    if (gemini.hasGeminiKey()) {
      try {
        const gRes = await gemini.transcribeWithGemini({
          audio,
          mimeType: safeMime,
          language: shortLang ?? 'auto',
          romanized: isRoman,
          documentContext: docCtx,
        });
        res.json({
          text: gRes.text,
          language: gRes.language,
          confidence: gRes.confidence,
          provider: gRes.provider,
        });
        return;
      } catch (err: any) {
        console.warn('[transcribe:gemini] failed, falling back to Groq Whisper:', err?.message);
        if (!hasApiKey()) throw err;
      }
    }

    // 2. Fallback: Groq Whisper + document-aware transcript cleanup.
    const result = await insight.transcribeAudio({ audio, mimeType: safeMime, language: shortLang });
    let finalText = result.text;
    let finalLang = result.language;
    if (finalText) {
      const refined = await insight.refineTranscript({
        text: finalText,
        whisperLanguage: finalLang,
        romanized: isRoman,
        documentContext: docCtx,
      });
      if (refined.text !== finalText) {
        console.log(`[transcribe] refined="${refined.text.slice(0, 80)}" lang=${refined.language ?? 'none'}`);
      }
      finalText = refined.text;
      finalLang = refined.language;
    }

    res.json({ text: finalText, language: finalLang, confidence: result.confidence, provider: 'groq-whisper' });
  } catch (err) {
    sendError(res, err, 'Could not transcribe the audio.');
  }
});

// Natural Text-to-Speech / Voice Explanation via Gemini Native TTS (falls back to browser speechSynthesis on client).
app.post('/api/audio/speak', voiceLimiter, async (req, res) => {
  try {
    const { text, voice, romanized, language, explain } = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Text is required.' });
      return;
    }
    const { wav } = await gemini.synthesizeWithGemini({
      text,
      voice: typeof voice === 'string' ? voice : undefined,
      romanized: romanized === true,
      language: typeof language === 'string' ? language.trim().slice(0, 160) : undefined,
      explain: explain === true,
    });
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'no-store');
    res.send(wav);
  } catch (err: any) {
    if (err?.spokenText) {
      res.status(err.status || 503).json({ error: err.message, code: err.code, spokenText: err.spokenText });
      return;
    }
    sendError(res, err, 'Could not synthesize speech.');
  }
});

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
/**
 * Answers a question with the full pipeline:
 *   1. retrieve the most relevant pages (text + AI descriptions of figures on them)
 *   2. in parallel: explain relevant diagrams with the vision model, and search the web (optional)
 *   3. compose a clear answer with an example, page citations, figures and a document-vs-web comparison
 * Vision and web steps are best-effort: if they fail (e.g. rate limits) the document answer still returns.
 */
app.post('/api/chat', chatLimiter, async (req, res) => {
  try {
    const { documentId, question, chatId: rawChatId } = req.body ?? {};
    const useWeb = req.body?.webSearch !== false;
    const language = typeof req.body?.language === 'string' ? req.body.language.trim().slice(0, 160) : undefined;
    const romanized = req.body?.romanized === true;
    if (typeof question !== 'string' || !question.trim()) {
      res.status(400).json({ error: 'Question is required.' });
      return;
    }
    const doc = typeof documentId === 'string' ? resolveDocument(req.user!, documentId) : undefined;
    if (!doc) {
      res.status(404).json({ error: 'Document not found.', code: 'DOC_NOT_FOUND' });
      return;
    }
    if (!hasApiKey()) {
      throw new HttpError(503, 'GROQ_API_KEY is not configured on the server. Add it to .env.local and restart the server.', 'NO_API_KEY');
    }
    const existingChat =
      typeof rawChatId === 'string' && rawChatId
        ? q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ? AND document_id = ?', rawChatId, req.user!.id, doc.id)
        : undefined;

    const rawPages = await getPageTexts(doc.id, doc.base64());
    const figureRows = figs.figuresFor(doc.id);
    const pages = figs.pagesWithFigures(rawPages, figureRows);
    if (!pages.some((p) => p.trim())) {
      const processing = figureRows.some((f) => f.status === 'pending');
      res.status(422).json({
        error: processing
          ? 'This scanned PDF is still being read from its page images. Please try again in a minute.'
          : 'This PDF has no selectable text or readable images, so it cannot be searched.',
        code: 'NO_TEXT',
      });
      return;
    }

    // Last 3 exchanges from this chat thread give follow-up questions their context.
    const turns = existingChat
      ? q
          .all<MessageRow>('SELECT * FROM messages WHERE user_id = ? AND chat_id = ? ORDER BY created_at DESC LIMIT 6', req.user!.id, existingChat.id)
          .reverse()
      : [];
    const lastQuestion = [...turns].reverse().find((t) => t.role === 'user')?.text ?? '';
    const retrievalQuery = `${question} ${lastQuestion}`;
    const context = buildContext(pages, retrievalQuery);
    const contextPages = [...context.matchAll(/^\[Page (\d+)\]/gm)].map((m) => Number(m[1]));

    // Choose diagrams worth showing/explaining for this question.
    const visual = insight.asksAboutVisuals(question);
    const chosen = figs.pickRelevantFigures(figureRows, question, contextPages, visual, 2);

    const notes: string[] = [];
    const [explanations, web] = await Promise.all([
      chosen.length
        ? insight
            .explainFigures(
              question,
              chosen.map((f) => ({ id: f.id, page: f.page, png: fs.readFileSync(f.file_path), title: f.title || `Figure on page ${f.page}`, description: f.description }))
            )
            .catch((err: any) => {
              notes.push(
                err?.code === 'RATE_LIMIT'
                  ? 'The diagram is shown with its saved description; a question-specific explanation was skipped because the Groq rate limit was reached.'
                  : `Diagram explanation skipped: ${err?.message || 'vision model unavailable'}`
              );
              return {} as Record<string, string>;
            })
        : Promise.resolve({} as Record<string, string>),
      useWeb
        ? insight.searchWeb(question, doc.summary || doc.name.replace(/\.pdf$/i, '')).catch((err: any) => {
            notes.push(
              err?.code === 'RATE_LIMIT'
                ? 'Web search skipped: the Groq rate limit was reached. Try again in a minute.'
                : `Web search skipped: ${err?.message || 'search unavailable'}`
            );
            return null;
          })
        : Promise.resolve(null),
    ]);

    const figureInfo = chosen.map((f) => ({
      id: f.id,
      page: f.page,
      title: f.title || `Figure on page ${f.page}`,
      explanation: explanations[f.id] || f.description || 'This figure appears on the cited page.',
    }));

    const history = turns.map((t) => ({ role: t.role, content: t.text }));
    const rich = await insight.composeAnswer({
      question: question.trim(),
      documentName: doc.name,
      pageCount: rawPages.length,
      context,
      history,
      figures: figureInfo,
      web,
      language,
      romanized,
    });

    const meta = {
      pageNumbers: rich.pageNumbers,
      relevantExcerpt: rich.relevantExcerpt,
      isFoundInDocument: rich.isFoundInDocument,
      topic: rich.topic,
      suggestedFollowUps: rich.suggestedFollowUps,
      example: rich.example,
      web: rich.web,
      accuracy: computeAccuracy(rich, rawPages),
      figures: figureInfo.map((fi) => {
        const row = chosen.find((c) => c.id === fi.id)!;
        return { ...fi, box: JSON.parse(row.box), url: figs.figureUrl(doc.id, fi.id) };
      }),
      notes,
    };

    // Guard against the document or chat thread being deleted while the AI call was in flight.
    if (!resolveDocument(req.user!, doc.id)) {
      res.status(409).json({ error: 'This document was deleted before the answer finished.', code: 'DOC_DELETED' });
      return;
    }

    // Only successful exchanges are saved, so failed attempts never pollute history.
    const now = Date.now();
    let chat: ChatRow;
    if (existingChat) {
      const stillExists = q.get<ChatRow>('SELECT * FROM chats WHERE id = ? AND user_id = ? AND document_id = ?', existingChat.id, req.user!.id, doc.id);
      if (!stillExists) {
        res.status(409).json({ error: 'This chat was deleted before the answer finished.', code: 'CHAT_DELETED' });
        return;
      }
      const nextTitle = stillExists.title === 'New chat' && turns.length === 0 ? titleFromQuestion(question) : stillExists.title;
      q.run('UPDATE chats SET title = ?, updated_at = ? WHERE id = ?', nextTitle, now + 1, stillExists.id);
      chat = { ...stillExists, title: nextTitle, updated_at: now + 1 };
    } else {
      chat = {
        id: newId('chat'),
        user_id: req.user!.id,
        document_id: doc.id,
        title: titleFromQuestion(question),
        created_at: now,
        updated_at: now + 1,
      };
      q.run(
        'INSERT INTO chats (id, user_id, document_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        chat.id, chat.user_id, chat.document_id, chat.title, chat.created_at, chat.updated_at
      );
    }

    const userMsg: MessageRow = { id: newId('msg'), user_id: req.user!.id, document_id: doc.id, chat_id: chat.id, role: 'user', text: question.trim(), meta: '{}', created_at: now };
    const botMsg: MessageRow = { id: newId('msg'), user_id: req.user!.id, document_id: doc.id, chat_id: chat.id, role: 'assistant', text: rich.answer, meta: JSON.stringify(meta), created_at: now + 1 };
    for (const m of [userMsg, botMsg]) {
      q.run(
        'INSERT INTO messages (id, user_id, document_id, chat_id, role, text, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        m.id, m.user_id, m.document_id, m.chat_id, m.role, m.text, m.meta, m.created_at
      );
    }
    markOpened(req.user!, doc);
    const messageCount = q.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND role = 'user'", chat.id)!.n;

    res.json({ chat: publicChat(chat, messageCount), userMessage: publicMessage(userMsg), assistantMessage: publicMessage(botMsg) });
  } catch (err) {
    sendError(res, err, 'Could not answer the question.');
  }
});

// ---------------------------------------------------------------------------
// Fallbacks + static
// ---------------------------------------------------------------------------
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'The file is larger than the 50 MB limit.' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  next(err);
});

if (process.env.NODE_ENV !== 'production') {
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: {
      middlewareMode: true,
      hmr: false,
      watch: null,
    },
    appType: 'spa',
  });
  app.use(vite.middlewares);
} else {
  app.use(express.static(path.resolve(__dirname, 'dist')));
  app.get('*', (_req, res) => {
    res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
  });
}

/** Prepares sample figures and resumes any figure descriptions interrupted by a restart. */
async function prepareFigures() {
  for (const sample of SAMPLE_DOCUMENTS) {
    try {
      if (figs.figuresFor(sample.id).length === 0) await figs.captureFigures(sample.id, figs.SAMPLE_OWNER, sample.base64);
      if (process.env.DESCRIBE_SAMPLE_FIGURES === 'true' && figs.figuresFor(sample.id).some((f) => f.status === 'pending')) {
        figs.describeInBackground(sample.id, await getPageTexts(sample.id, sample.base64));
      }
    } catch (err: any) {
      console.warn(`Sample figures for ${sample.id} failed:`, err?.message);
    }
  }
  const pendingDocs = q.all<{ document_id: string; file_path: string }>(
    `SELECT DISTINCT f.document_id, d.file_path FROM figures f JOIN documents d ON d.id = f.document_id WHERE f.status = 'pending'`
  );
  for (const d of pendingDocs) {
    try {
      figs.describeInBackground(d.document_id, await getPageTexts(d.document_id, fs.readFileSync(d.file_path).toString('base64')));
    } catch {
      /* file missing: skip */
    }
  }
}
void prepareFigures();

const listenPort = (preferredPort: number, attemptsRemaining = 10) => {
  const server = app.listen(preferredPort, '0.0.0.0');

  server.once('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && attemptsRemaining > 0) {
      const nextPort = preferredPort + 1;
      console.warn(`Port ${preferredPort} is already in use; trying port ${nextPort}.`);
      listenPort(nextPort, attemptsRemaining - 1);
      return;
    }

    console.error(`Failed to start the NeuroQuery server: ${err.message}`);
    process.exitCode = 1;
  });

  server.once('listening', () => {
    console.log(`NeuroQuery AI server listening on http://localhost:${preferredPort}`);
    console.log(`Data directory: ${DATA_DIR}  ·  Groq models: ${MODELS.join(', ')}`);
    if (!hasApiKey()) console.warn('GROQ_API_KEY is not set: documents will load, but questions cannot be answered.');
  });
};

listenPort(port);
