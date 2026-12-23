/**
 * Demo data for client demos: one admin, one main demo user with a filled-in workspace,
 * and a few extra users so the admin panel has realistic numbers.
 *
 * Runs when the server starts with SEED_DEMO=true, or on demand with `npm run seed`.
 * Safe to run repeatedly: existing demo accounts are kept (passwords are only reset when
 * DEMO_ADMIN_PASSWORD / DEMO_USER_PASSWORD are set).
 *
 * Login details are written to DATA_DIR/demo-credentials.txt (git-ignored, owner-readable only).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR, IS_POSTGRES, UPLOAD_DIR, newId, q, saveBlob, titleFromQuestion } from './db.ts';
import type { UserRow } from './db.ts';
import { hashPassword } from './auth.ts';
import { SAMPLE_DOCUMENTS } from './samplePdfs.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const DEMO_ADMIN_EMAIL = (process.env.DEMO_ADMIN_EMAIL || 'admin@neuroquery.demo').toLowerCase();
export const DEMO_USER_EMAIL = (process.env.DEMO_USER_EMAIL || 'demo@neuroquery.demo').toLowerCase();

interface QA {
  question: string;
  answer: string;
  page: number;
  excerpt: string;
  topic: string;
  followUps: string[];
}

/** Hand-written exchanges whose answers and quotes match the sample documents exactly. */
const CONVERSATIONS: Record<string, QA[]> = {
  'sample-energy-2026': [
    {
      question: 'What was the total solar capacity added in 2025?',
      answer: 'EcoGrid added **24.5 GW** of solar photovoltaic capacity in fiscal 2025, a **31% year-over-year increase**.',
      page: 1,
      excerpt: 'Total solar photovoltaic installations accounted for 24.5 GW of added capacity, representing a 31% year-over-year increase.',
      topic: 'Solar capacity added',
      followUps: ['How much wind capacity was reached?', 'What was the total renewable capacity in 2025?'],
    },
    {
      question: 'What is the planned investment in grid-scale battery storage?',
      answer: 'The Board approved a dedicated **$1.65 billion** capital expenditure for grid-scale Battery Energy Storage Systems (BESS).',
      page: 3,
      excerpt: 'The Board has approved a dedicated $1.65 billion capital expenditure commitment for Grid-Scale Battery Energy Storage Systems (BESS).',
      topic: 'Battery storage investment',
      followUps: ['How much storage capacity will be deployed?', 'What is the round-trip efficiency?'],
    },
    {
      question: 'By what year does the roadmap commit to reaching net-zero carbon?',
      answer: 'The roadmap commits to verified **Net-Zero Carbon across Scopes 1 and 2 by 2030**.',
      page: 4,
      excerpt: 'The definitive roadmap commits EcoGrid to achieving verified Net-Zero Carbon status across Scopes 1 and 2 by the year 2030.',
      topic: 'Net-zero target',
      followUps: ['How much will Scope 3 emissions be reduced?', 'When does hydrogen co-firing begin?'],
    },
  ],
  'sample-drone-manual': [
    {
      question: 'What is the maximum wind speed tolerance for takeoff?',
      answer: 'Safe takeoff and landing is rated up to **12.5 m/s** (about 28 mph or 24.3 knots).',
      page: 1,
      excerpt: 'Maximum wind speed tolerance for safe takeoff and landing is 12.5 meters per second (approx. 28 mph or 24.3 knots).',
      topic: 'Wind speed tolerance',
      followUps: ['What is the maximum takeoff weight?', 'What is the service ceiling?'],
    },
    {
      question: 'What triggers an automatic Return-To-Launch?',
      answer: 'RTL starts automatically when:\n- the control link is lost for **more than 3.0 seconds**, or\n- battery charge drops **below 22%** (or flight time left equals the return time plus 3 minutes).',
      page: 3,
      excerpt: 'An automatic Return-To-Launch (RTL) maneuver is triggered if the 2.4/5.8 GHz control link experiences continuous signal loss exceeding 3.0 seconds.',
      topic: 'RTL triggers',
      followUps: ['What altitude does the drone climb to during RTL?', 'What happens if GPS is lost during RTL?'],
    },
    {
      question: 'What is the maximum safe operating temperature for the battery?',
      answer: 'The battery packs are rated for a maximum safe operating temperature of **50 °C (122 °F)**.',
      page: 4,
      excerpt: 'The maximum safe operating temperature for the battery packs is 50 degrees Celsius (122 degrees Fahrenheit).',
      topic: 'Battery temperature limit',
      followUps: ['What happens above 55 °C in flight?', 'Can batteries be charged below 5 °C?'],
    },
  ],
  'sample-security-policy': [
    {
      question: 'What encryption standard is mandated for data at rest?',
      answer: 'Data at rest must be encrypted with **AES-256** using **customer-managed encryption keys (CMEK)**.',
      page: 1,
      excerpt: 'All corporate and customer data stored at rest must be encrypted using AES-256 with managed customer encryption keys (CMEK).',
      topic: 'Encryption at rest',
      followUps: ['How often are keys rotated?', 'Which TLS version is required in transit?'],
    },
    {
      question: 'Within how many hours must a confirmed data breach be reported to authorities?',
      answer: 'Regulators must be notified within **72 hours** of incident confirmation.',
      page: 3,
      excerpt: 'Regulatory supervisory authorities and data protection commissioners must be officially notified within 72 hours of incident confirmation.',
      topic: 'Breach notification',
      followUps: ['When must customers be notified?', 'When is the forensic report due?'],
    },
    {
      question: 'Is SMS-based two-factor authentication allowed?',
      answer: 'No. SMS-based 2FA and voice-call verification are **strictly prohibited** because of SIM-swapping risks.',
      page: 2,
      excerpt: 'SMS-based two-factor authentication and voice call verifications are strictly prohibited due to SIM-swapping vulnerabilities.',
      topic: 'MFA rules',
      followUps: ['Which MFA method is mandatory?', 'What is the admin session timeout?'],
    },
  ],
};

const UPLOAD_SUMMARY =
  'QuantumLeap mandates AES-256 encryption with customer-managed keys and TLS 1.3, and requires hardware security keys while prohibiting SMS-based 2FA. Breaches must be reported to regulators within 72 hours and to customers within 5 business days.';

function randomPassword(): string {
  const chunk = () => crypto.randomBytes(3).toString('base64url').slice(0, 4);
  return `Demo-${chunk()}-${chunk()}`;
}

async function upsertUser(opts: { email: string; name: string; role: 'user' | 'admin'; password?: string; createdAt: number; disabled?: boolean }): Promise<{
  user: UserRow;
  created: boolean;
  password?: string;
}> {
  const existing = await q.get<UserRow>('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', opts.email);
  if (existing) {
    if (existing.role !== opts.role) await q.run('UPDATE users SET role = ? WHERE id = ?', opts.role, existing.id);
    if (opts.password) await q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(opts.password), existing.id);
    return { user: { ...existing, role: opts.role }, created: false, password: opts.password };
  }
  const password = opts.password || randomPassword();
  const user: UserRow = {
    id: newId('usr'),
    name: opts.name,
    email: opts.email.toLowerCase(),
    password_hash: hashPassword(password),
    created_at: opts.createdAt,
    role: opts.role,
    disabled: opts.disabled ? 1 : 0,
    last_active_at: opts.createdAt,
  };
  await q.run(
    'INSERT INTO users (id, name, email, password_hash, created_at, role, disabled, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    user.id, user.name, user.email, user.password_hash, user.created_at, user.role, user.disabled, user.last_active_at
  );
  return { user, created: true, password };
}

async function addConversation(userId: string, documentId: string, items: QA[], startAt: number, gapMs: number): Promise<number> {
  let t = startAt;
  const chatId = newId('chat');
  const title = items[0] ? titleFromQuestion(items[0].question) : 'New chat';
  await q.run(
    'INSERT INTO chats (id, user_id, document_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    chatId, userId, documentId, title, startAt, startAt
  );
  for (const qa of items) {
    await q.run(
      'INSERT INTO messages (id, user_id, document_id, chat_id, role, text, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      newId('msg'), userId, documentId, chatId, 'user', qa.question, '{}', t
    );
    const meta = { pageNumbers: [qa.page], relevantExcerpt: qa.excerpt, isFoundInDocument: true, topic: qa.topic, suggestedFollowUps: qa.followUps };
    await q.run(
      'INSERT INTO messages (id, user_id, document_id, chat_id, role, text, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      newId('msg'), userId, documentId, chatId, 'assistant', qa.answer, JSON.stringify(meta), t + 4000
    );
    t += gapMs;
  }
  await q.run('UPDATE chats SET updated_at = ? WHERE id = ?', t, chatId);
  return t;
}

async function openSample(userId: string, sampleId: string, at: number): Promise<void> {
  const maxExpr = IS_POSTGRES
    ? 'GREATEST(sample_opens.last_opened_at, excluded.last_opened_at)'
    : 'MAX(last_opened_at, excluded.last_opened_at)';
  await q.run(
    `INSERT INTO sample_opens (user_id, sample_id, last_opened_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id, sample_id) DO UPDATE SET last_opened_at = ${maxExpr}`,
    userId, sampleId, at
  );
}

async function addUpload(userId: string, sampleId: string, name: string, summary: string, questions: string[], at: number): Promise<string> {
  const sample = SAMPLE_DOCUMENTS.find((s) => s.id === sampleId)!;
  const id = newId('doc');
  const dir = path.join(UPLOAD_DIR, userId);
  const filePath = path.join(dir, `${id}.pdf`);
  const bytes = Buffer.from(sample.base64, 'base64');
  await saveBlob(`uploads/${userId}/${id}.pdf`, filePath, bytes, 'application/pdf');
  await q.run(
    `INSERT INTO documents (id, user_id, name, size, page_count, summary, suggested_questions, file_path, created_at, last_opened_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, userId, name, bytes.length, sample.pageCount, summary, JSON.stringify(questions), filePath, at, at
  );
  return id;
}

export interface SeedResult {
  admin: { email: string; password?: string; created: boolean };
  user: { email: string; password?: string; created: boolean };
  credentialsFile?: string;
}

export async function seedDemo(): Promise<SeedResult> {
  const now = Date.now();
  const sec = SAMPLE_DOCUMENTS.find((s) => s.id === 'sample-security-policy')!;

  const admin = await upsertUser({
    email: DEMO_ADMIN_EMAIL,
    name: 'Ava Admin',
    role: 'admin',
    password: process.env.DEMO_ADMIN_PASSWORD,
    createdAt: now - 21 * DAY,
  });
  const demo = await upsertUser({
    email: DEMO_USER_EMAIL,
    name: 'Alex Morgan',
    role: 'user',
    password: process.env.DEMO_USER_PASSWORD,
    createdAt: now - 12 * DAY,
  });

  if (demo.created) {
    const uid = demo.user.id;
    let t = now - 9 * DAY;
    await openSample(uid, 'sample-energy-2026', t);
    t = await addConversation(uid, 'sample-energy-2026', CONVERSATIONS['sample-energy-2026'], t, 6 * 60_000);
    await openSample(uid, 'sample-energy-2026', t);

    t = now - 5 * DAY;
    await openSample(uid, 'sample-drone-manual', t);
    t = await addConversation(uid, 'sample-drone-manual', CONVERSATIONS['sample-drone-manual'], t, 9 * 60_000);
    await openSample(uid, 'sample-drone-manual', t);

    t = now - 26 * HOUR;
    const docId = await addUpload(uid, 'sample-security-policy', 'Client Security Policy.pdf', UPLOAD_SUMMARY, sec.suggestedQuestions, t);
    t = await addConversation(uid, docId, CONVERSATIONS['sample-security-policy'], t + 3 * 60_000, 7 * 60_000);
    await q.run('UPDATE documents SET last_opened_at = ? WHERE id = ?', t, docId);
    await q.run('UPDATE users SET last_active_at = ? WHERE id = ?', t, uid);
  }

  const extras: { email: string; name: string; daysAgo: number; disabled?: boolean; activity: [string, number, number][] }[] = [
    { email: 'priya.shah@example.com', name: 'Priya Shah', daysAgo: 13, activity: [['sample-energy-2026', 11, 2], ['sample-security-policy', 3, 1]] },
    { email: 'marco.rossi@example.com', name: 'Marco Rossi', daysAgo: 8, activity: [['sample-drone-manual', 7, 3], ['sample-drone-manual', 2, 1]] },
    { email: 'lena.ortiz@example.com', name: 'Lena Ortiz', daysAgo: 4, activity: [['sample-security-policy', 4, 2], ['sample-energy-2026', 1, 2]] },
    { email: 'old.account@example.com', name: 'Jordan Blake', daysAgo: 18, disabled: true, activity: [['sample-energy-2026', 16, 1]] },
  ];
  for (const e of extras) {
    const r = await upsertUser({ email: e.email, name: e.name, role: 'user', createdAt: now - e.daysAgo * DAY, disabled: e.disabled });
    if (!r.created) continue;
    let last = r.user.created_at;
    for (const [sampleId, daysAgo, count] of e.activity) {
      const start = now - daysAgo * DAY + 3 * HOUR;
      await openSample(r.user.id, sampleId, start);
      last = Math.max(last, await addConversation(r.user.id, sampleId, CONVERSATIONS[sampleId].slice(0, count), start, 5 * 60_000));
    }
    await q.run('UPDATE users SET last_active_at = ? WHERE id = ?', last, r.user.id);
  }
  await q.run('UPDATE users SET last_active_at = ? WHERE id = ? AND (last_active_at IS NULL OR last_active_at < ?)', now - 2 * HOUR, admin.user.id, now - 2 * HOUR);

  const result: SeedResult = {
    admin: { email: DEMO_ADMIN_EMAIL, password: admin.password, created: admin.created },
    user: { email: DEMO_USER_EMAIL, password: demo.password, created: demo.created },
  };

  if (admin.password || demo.password) {
    const file = path.join(DATA_DIR, 'demo-credentials.txt');
    const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const keep = (label: string) => previous.match(new RegExp(`^${label} password: (.*)$`, 'm'))?.[1];
    const lines = [
      'NeuroQuery demo accounts (generated by the seed; keep private)',
      '',
      `Admin email:    ${DEMO_ADMIN_EMAIL}`,
      `Admin password: ${admin.password ?? keep('Admin') ?? '(unchanged; set DEMO_ADMIN_PASSWORD to reset)'}`,
      '',
      `User email:     ${DEMO_USER_EMAIL}`,
      `User password:  ${demo.password ?? keep('User ') ?? '(unchanged; set DEMO_USER_PASSWORD to reset)'}`,
      '',
    ];
    fs.writeFileSync(file, lines.join('\n'), { mode: 0o600 });
    result.credentialsFile = file;
  }
  return result;
}
