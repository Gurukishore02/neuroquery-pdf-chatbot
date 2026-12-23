/**
 * Email + password accounts with server-side sessions.
 * - Passwords: scrypt with a random salt (Node crypto, no dependency).
 * - Sessions: random token in an HttpOnly cookie; only its SHA-256 hash is stored in the database.
 */
import crypto from 'crypto';
import type express from 'express';
import { q } from './db.ts';
import type { UserRow } from './db.ts';

const COOKIE = 'nq_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function readCookie(req: express.Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

function cookieAttrs(req: express.Request, maxAgeSec: number): string {
  // Secure whenever the visitor is on HTTPS (behind a host's proxy, req.secure reads X-Forwarded-Proto).
  // Split-origin deployments (e.g. Vercel frontend + Render API) need SameSite=None; Secure.
  const crossSite = process.env.CROSS_SITE_COOKIES === 'true' || Boolean(process.env.CORS_ORIGIN?.trim());
  const sameSite = crossSite && req.secure ? 'None' : 'Lax';
  const secure = req.secure || sameSite === 'None' ? '; Secure' : '';
  return `Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAgeSec}${secure}`;
}

export async function startSession(req: express.Request, res: express.Response, userId: string): Promise<void> {
  const token = crypto.randomBytes(32).toString('base64url');
  await q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), userId, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; ${cookieAttrs(req, SESSION_MS / 1000)}`);
}

export async function endSession(req: express.Request, res: express.Response): Promise<void> {
  const token = readCookie(req, COOKIE);
  if (token) await q.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieAttrs(req, 0)}`);
}

/** Ends every session of a user except the current one (used after a password change). */
export async function endOtherSessions(req: express.Request, userId: string): Promise<void> {
  const token = readCookie(req, COOKIE);
  await q.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, token ? sha256(token) : '');
}

export async function currentUser(req: express.Request): Promise<UserRow | undefined> {
  const token = readCookie(req, COOKIE);
  if (!token) return undefined;
  return q.get<UserRow>(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
    sha256(token),
    Date.now()
  );
}

/** Records activity at most once every 5 minutes per user (for the admin "last active" column). */
async function touchActivity(user: UserRow): Promise<void> {
  const now = Date.now();
  if (!user.last_active_at || now - user.last_active_at > 5 * 60_000) {
    await q.run('UPDATE users SET last_active_at = ? WHERE id = ?', now, user.id);
    user.last_active_at = now;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserRow;
    }
  }
}

/** Rejects the request with 401 unless a valid session cookie is present. */
export const requireAuth: express.RequestHandler = async (req, res, next) => {
  try {
    const user = await currentUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in to continue.', code: 'UNAUTHENTICATED' });
      return;
    }
    await touchActivity(user);
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

/** Use after requireAuth: rejects non-admins with 403. */
export const requireAdmin: express.RequestHandler = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required.', code: 'FORBIDDEN' });
    return;
  }
  next();
};

export function validateSignup(name: unknown, email: unknown, password: unknown): string | null {
  if (typeof name !== 'string' || name.trim().length < 2) return 'Please enter your name (at least 2 characters).';
  if (name.trim().length > 60) return 'Name is too long.';
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Please enter a valid email address.';
  return validatePassword(password);
}

export function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 200) return 'Password is too long.';
  return null;
}
