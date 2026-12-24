/**
 * Admin API: platform overview, user management, all documents and activity.
 * Every route here is mounted behind requireAuth + requireAdmin.
 */
import express from 'express';
import fs from 'fs';
import path from 'path';
import { deleteBlob, deleteBlobPrefix, q, UPLOAD_DIR } from './db.ts';
import type { DocumentRow, UserRow } from './db.ts';

interface AdminDeps {
  /** Resolves a document id (upload or sample) to a display name. */
  documentName: (id: string) => Promise<string>;
  isSample: (id: string) => boolean;
  /** Drops cached extracted text for a deleted document. */
  forgetText: (id: string) => void;
  /** Removes extracted figure rows and PNG files for a deleted document. */
  deleteFigures: (id: string) => Promise<void>;
  /** Removes vector RAG chunks for a deleted document. */
  deleteChunks: (id: string) => Promise<void>;
}

const DAY = 86_400_000;

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function likeParam(search: string): string {
  return `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
}

function fileBytes(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

async function docDiskBytes(doc: Pick<DocumentRow, 'id' | 'file_path' | 'size'>): Promise<number> {
  const pdfBytes = fileBytes(doc.file_path) || doc.size;
  const figs = await q.all<{ file_path: string }>('SELECT file_path FROM figures WHERE document_id = ?', doc.id);
  return pdfBytes + figs.reduce((sum, f) => sum + fileBytes(f.file_path), 0);
}

async function removeUploadedDocument(doc: DocumentRow, deps: Pick<AdminDeps, 'forgetText' | 'deleteFigures' | 'deleteChunks'>): Promise<void> {
  await q.run('DELETE FROM messages WHERE document_id = ?', doc.id);
  await q.run('DELETE FROM chats WHERE document_id = ?', doc.id);
  await q.run('DELETE FROM documents WHERE id = ?', doc.id);
  await deleteBlob(`uploads/${doc.user_id}/${doc.id}.pdf`, doc.file_path);
  deps.forgetText(doc.id);
  await deps.deleteFigures(doc.id);
  await deps.deleteChunks(doc.id);
}

export function adminRouter(deps: AdminDeps): express.Router {
  const router = express.Router();

  // -------------------------------------------------------------------------
  // Overview
  // -------------------------------------------------------------------------
  router.get('/overview', async (_req, res, next) => {
    try {
      const now = Date.now();
      const count = async (sql: string, ...p: any[]) => (await q.get<{ n: number }>(sql, ...p))?.n ?? 0;

      const allDocs = await q.all<Pick<DocumentRow, 'id' | 'file_path' | 'size'>>('SELECT id, file_path, size FROM documents');
      let storageBytes = 0;
      for (const d of allDocs) storageBytes += await docDiskBytes(d);

      const totals = {
        users: await count('SELECT COUNT(*) AS n FROM users'),
        admins: await count("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
        disabledUsers: await count('SELECT COUNT(*) AS n FROM users WHERE disabled = 1'),
        activeUsers7d: await count('SELECT COUNT(*) AS n FROM users WHERE last_active_at > ?', now - 7 * DAY),
        documents: await count('SELECT COUNT(*) AS n FROM documents'),
        pages: await count('SELECT COALESCE(SUM(page_count), 0) AS n FROM documents'),
        storageBytes,
        questions: await count("SELECT COUNT(*) AS n FROM messages WHERE role = 'user'"),
        questionsToday: await count("SELECT COUNT(*) AS n FROM messages WHERE role = 'user' AND created_at > ?", new Date().setHours(0, 0, 0, 0)),
      };

      // Daily signups and questions for the last 14 days.
      const since = new Date(now - 13 * DAY).setHours(0, 0, 0, 0);
      const series = new Map<string, { date: string; signups: number; questions: number }>();
      for (let t = since; t <= now; t += DAY) series.set(dayKey(t), { date: dayKey(t), signups: 0, questions: 0 });
      for (const r of await q.all<{ created_at: number }>('SELECT created_at FROM users WHERE created_at >= ?', since)) {
        const s = series.get(dayKey(r.created_at));
        if (s) s.signups++;
      }
      for (const r of await q.all<{ created_at: number }>("SELECT created_at FROM messages WHERE role = 'user' AND created_at >= ?", since)) {
        const s = series.get(dayKey(r.created_at));
        if (s) s.questions++;
      }

      const topRows = await q.all<{ document_id: string; n: number; users: number }>(
        `SELECT document_id, COUNT(*) AS n, COUNT(DISTINCT user_id) AS users
         FROM messages WHERE role = 'user' GROUP BY document_id ORDER BY n DESC LIMIT 5`
      );
      const topDocuments = await Promise.all(
        topRows.map(async (r) => ({
          id: r.document_id,
          name: await deps.documentName(r.document_id),
          isSample: deps.isSample(r.document_id),
          questions: r.n,
          users: r.users,
        }))
      );

      const newestUsers = (await q.all<UserRow>('SELECT * FROM users ORDER BY created_at DESC LIMIT 5')).map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        createdAt: u.created_at,
      }));

      res.json({ totals, daily: [...series.values()], topDocuments, newestUsers, recentActivity: await activity('', 8) });
    } catch (err) {
      next(err);
    }
  });

  // -------------------------------------------------------------------------
  // Users
  // -------------------------------------------------------------------------
  router.get('/users', async (req, res, next) => {
    try {
      const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const where = search ? "WHERE LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.email) LIKE LOWER(?) ESCAPE '\\'" : '';
      const params = search ? [likeParam(search), likeParam(search)] : [];
      const users = await q.all<UserRow & { documents: number; questions: number }>(
        `SELECT u.*,
           (SELECT COUNT(*) FROM documents d WHERE d.user_id = u.id) AS documents,
           (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.role = 'user') AS questions
         FROM users u ${where}
         ORDER BY u.created_at DESC`,
        ...params
      );
      const storageByUser = new Map<string, number>();
      for (const d of await q.all<Pick<DocumentRow, 'id' | 'user_id' | 'file_path' | 'size'>>('SELECT id, user_id, file_path, size FROM documents')) {
        storageByUser.set(d.user_id, (storageByUser.get(d.user_id) ?? 0) + (await docDiskBytes(d)));
      }
      res.json({
        users: users.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
          disabled: Boolean(u.disabled),
          createdAt: u.created_at,
          lastActiveAt: u.last_active_at,
          documents: u.documents,
          questions: u.questions,
          storage: storageByUser.get(u.id) ?? 0,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/users/:id', async (req, res, next) => {
    try {
      const target = await q.get<UserRow>('SELECT * FROM users WHERE id = ?', req.params.id);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.id === req.user!.id) {
        res.status(400).json({ error: "You can't change your own role or status here." });
        return;
      }
      const { role, disabled } = req.body ?? {};
      if (role !== undefined) {
        if (role !== 'user' && role !== 'admin') {
          res.status(400).json({ error: 'Role must be "user" or "admin".' });
          return;
        }
        await q.run('UPDATE users SET role = ? WHERE id = ?', role, target.id);
      }
      if (disabled !== undefined) {
        await q.run('UPDATE users SET disabled = ? WHERE id = ?', disabled ? 1 : 0, target.id);
        if (disabled) await q.run('DELETE FROM sessions WHERE user_id = ?', target.id); // sign them out everywhere
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/users/:id', async (req, res, next) => {
    try {
      const target = await q.get<UserRow>('SELECT * FROM users WHERE id = ?', req.params.id);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.id === req.user!.id) {
        res.status(400).json({ error: "You can't delete your own account from the admin panel." });
        return;
      }
      const docs = await q.all<DocumentRow>('SELECT * FROM documents WHERE user_id = ?', target.id);
      await q.run('DELETE FROM users WHERE id = ?', target.id); // cascades to sessions, documents, messages
      for (const d of docs) {
        deps.forgetText(d.id);
        await deps.deleteFigures(d.id);
        await deps.deleteChunks(d.id);
      }
      await deleteBlobPrefix(`uploads/${target.id}/`, path.join(UPLOAD_DIR, target.id));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // -------------------------------------------------------------------------
  // Documents (uploads from every user)
  // -------------------------------------------------------------------------
  router.get('/documents', async (req, res, next) => {
    try {
      const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const where = search ? "WHERE LOWER(d.name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.email) LIKE LOWER(?) ESCAPE '\\'" : '';
      const params = search ? [likeParam(search), likeParam(search), likeParam(search)] : [];
      const rows = await q.all<DocumentRow & { owner_name: string; owner_email: string; questions: number }>(
        `SELECT d.*, u.name AS owner_name, u.email AS owner_email,
           (SELECT COUNT(*) FROM messages m WHERE m.document_id = d.id AND m.role = 'user') AS questions
         FROM documents d JOIN users u ON u.id = d.user_id ${where}
         ORDER BY d.created_at DESC`,
        ...params
      );
      const documents = await Promise.all(
        rows.map(async (d) => ({
          id: d.id,
          name: d.name,
          size: await docDiskBytes(d),
          pageCount: d.page_count,
          createdAt: d.created_at,
          lastOpenedAt: d.last_opened_at,
          owner: { id: d.user_id, name: d.owner_name, email: d.owner_email },
          questions: d.questions,
        }))
      );
      res.json({ documents });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/documents/:id', async (req, res, next) => {
    try {
      const doc = await q.get<DocumentRow>('SELECT * FROM documents WHERE id = ?', req.params.id);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      await removeUploadedDocument(doc, deps);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // -------------------------------------------------------------------------
  // Activity (questions across all users)
  // -------------------------------------------------------------------------
  async function activity(search: string, limit: number) {
    const where = search ? "AND (LOWER(m.text) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.name) LIKE LOWER(?) ESCAPE '\\' OR LOWER(u.email) LIKE LOWER(?) ESCAPE '\\')" : '';
    const params = search ? [likeParam(search), likeParam(search), likeParam(search)] : [];
    const rows = await q.all<{ id: string; text: string; document_id: string; created_at: number; user_id: string; user_name: string; user_email: string; answer_meta: string | null }>(
      `SELECT m.id, m.text, m.document_id, m.created_at, u.id AS user_id, u.name AS user_name, u.email AS user_email,
         (SELECT a.meta FROM messages a WHERE a.user_id = m.user_id AND a.document_id = m.document_id
            AND COALESCE(a.chat_id, '') = COALESCE(m.chat_id, '')
            AND a.role = 'assistant' AND a.created_at > m.created_at ORDER BY a.created_at LIMIT 1) AS answer_meta
       FROM messages m JOIN users u ON u.id = m.user_id
       WHERE m.role = 'user' ${where}
       ORDER BY m.created_at DESC LIMIT ?`,
      ...params,
      limit
    );
    return Promise.all(
      rows.map(async (r) => {
        let found: boolean | null = null;
        try {
          found = r.answer_meta ? JSON.parse(r.answer_meta).isFoundInDocument !== false : null;
        } catch {
          /* ignore */
        }
        return {
          id: r.id,
          question: r.text,
          timestamp: r.created_at,
          documentId: r.document_id,
          documentName: await deps.documentName(r.document_id),
          isSample: deps.isSample(r.document_id),
          user: { id: r.user_id, name: r.user_name, email: r.user_email },
          answeredFromDocument: found,
        };
      })
    );
  }

  router.get('/activity', async (req, res, next) => {
    try {
      const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
      const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100));
      res.json({ items: await activity(search, limit) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
