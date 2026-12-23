/**
 * Accuracy analytics for an answer: document evidence, web consensus, agreement and the best answer.
 *
 * Scores mix things the server can check itself (is the quoted excerpt really in the PDF, on the
 * cited page? how many web sources back each claim?) with the model's own confidence, so they are
 * not just the model grading itself. Each score comes with the reasons that produced it.
 */
import type { ClaimStatus, RichAnswer } from './insight.ts';

export interface AccuracyReport {
  /** 0-100. Weighted mix of the scores below that are available. */
  overall: number;
  document: { score: number; excerptVerified: 'exact' | 'close' | 'no' | 'none'; verifiedPage: number | null; reasons: string[] };
  web: { score: number; sourceCount: number; reasons: string[] } | null;
  /** True when web results exist but nothing on the web applies to this (private) document. */
  webNotApplicable?: boolean;
  agreement: { score: number; matches: number; partials: number; conflicts: number } | null;
  claims: { claim: string; document: string; web: string; status: ClaimStatus; sources: number[] }[];
  best: { source: 'document' | 'web' | 'combined'; answer: string; reason: string };
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D"'`]/g, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[^\p{L}\p{M}\p{N}.%$/-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Checks the quoted excerpt against the PDF text: exact (verbatim) or close (most words, same order-insensitive). */
function verifyExcerpt(excerpt: string, pages: string[], cited: number[]): { level: 'exact' | 'close' | 'no' | 'none'; page: number | null } {
  const target = normalize(excerpt);
  if (!target) return { level: 'none', page: null };
  const order = [...cited.map((p) => p - 1), ...pages.map((_, i) => i).filter((i) => !cited.includes(i + 1))];
  for (const i of order) {
    if (pages[i] && normalize(pages[i]).includes(target)) return { level: 'exact', page: i + 1 };
  }
  const words = target.split(' ').filter((w) => w.length > 2);
  let best = { ratio: 0, page: null as number | null };
  for (const i of order) {
    if (!pages[i]) continue;
    const pageWords = new Set(normalize(pages[i]).split(' '));
    const ratio = words.filter((w) => pageWords.has(w)).length / Math.max(1, words.length);
    if (ratio > best.ratio) best = { ratio, page: i + 1 };
  }
  return best.ratio >= 0.85 ? { level: 'close', page: best.page } : { level: 'no', page: null };
}

export function computeAccuracy(rich: RichAnswer, pages: string[]): AccuracyReport {
  const a = rich.analysis;
  const claims = a?.claims ?? [];

  // ---- Document evidence -------------------------------------------------
  const docReasons: string[] = [];
  const verify = verifyExcerpt(rich.relevantExcerpt, pages, rich.pageNumbers);
  let docScore = 0;
  if (rich.isFoundInDocument) {
    docScore += 30;
    docReasons.push('Answer found in the document');
    if (verify.level === 'exact') {
      docScore += 35;
      docReasons.push(`Quote verified word-for-word on page ${verify.page}`);
    } else if (verify.level === 'close') {
      docScore += 20;
      docReasons.push(`Quote closely matches page ${verify.page} (not word-for-word)`);
    } else if (verify.level === 'no') {
      docReasons.push('Quoted text could not be found in the PDF');
    } else {
      docReasons.push('No supporting quote given');
    }
    if (rich.pageNumbers.length) {
      docScore += 10;
      if (verify.page && !rich.pageNumbers.includes(verify.page)) docReasons.push(`Quote is on page ${verify.page}, not the cited page`);
    }
    docScore += Math.round((a?.documentConfidence ?? 60) * 0.25);
    docScore = Math.min(100, docScore);
  } else {
    docReasons.push('The document does not contain this information');
  }

  // ---- Web consensus -----------------------------------------------------
  let web: AccuracyReport['web'] = null;
  // Private data (own sales sheet, internal plan): the web has nothing comparable, so it must not lower the score.
  const webNotApplicable =
    !!rich.web &&
    !claims.some((c) => c.web) &&
    (rich.web.agreement === 'unrelated' || /no public information applies/i.test(rich.web.summary || ''));
  if (rich.web && !webNotApplicable && (rich.web.summary || rich.web.sources.length)) {
    const sourceCount = rich.web.sources.length;
    const backed = claims.filter((c) => c.web && c.sources.length > 0).length;
    const withWeb = claims.filter((c) => c.web).length;
    const reasons = [`${sourceCount} web source${sourceCount === 1 ? '' : 's'} consulted`];
    if (withWeb) reasons.push(`${backed} of ${withWeb} web claim${withWeb === 1 ? '' : 's'} linked to a source`);
    let score = Math.min(4, sourceCount) * 10 + Math.round((a?.webConfidence ?? 50) * 0.45);
    if (withWeb) score += Math.round((backed / withWeb) * 15);
    if (!rich.web.summary) {
      score = Math.min(score, 20);
      reasons.push('No usable web summary');
    }
    web = { score: Math.min(100, score), sourceCount, reasons };
  }

  // ---- Agreement ---------------------------------------------------------
  let agreement: AccuracyReport['agreement'] = null;
  const compared = claims.filter((c) => c.status === 'match' || c.status === 'partial' || c.status === 'conflict');
  if (web && compared.length) {
    const matches = compared.filter((c) => c.status === 'match').length;
    const partials = compared.filter((c) => c.status === 'partial').length;
    const conflicts = compared.filter((c) => c.status === 'conflict').length;
    agreement = { score: Math.round(((matches + partials * 0.5) / compared.length) * 100), matches, partials, conflicts };
  }

  // ---- Overall -----------------------------------------------------------
  const parts: [number, number][] = [];
  if (rich.isFoundInDocument || !web) parts.push([docScore, 0.55]);
  if (web) parts.push([web.score, rich.isFoundInDocument ? 0.2 : 0.7]);
  if (agreement) parts.push([agreement.score, 0.25]);
  const weight = parts.reduce((n, [, w]) => n + w, 0);
  const overall = weight ? Math.round(parts.reduce((n, [s, w]) => n + s * w, 0) / weight) : 0;

  // ---- Best answer -------------------------------------------------------
  let best = a?.best ?? { source: 'document' as const, answer: '', reason: '' };
  if (!rich.isFoundInDocument && web && best.source === 'document') best = { ...best, source: 'web' };
  if (!web && best.source !== 'document') best = { ...best, source: 'document' };
  if (!best.answer) {
    best = {
      source: web && !rich.isFoundInDocument ? 'web' : 'document',
      answer: rich.answer.replace(/\*\*/g, '').split('\n')[0].slice(0, 400),
      reason: rich.isFoundInDocument ? 'Taken directly from the document.' : 'The document does not cover this.',
    };
  }

  return {
    overall,
    document: { score: docScore, excerptVerified: verify.level, verifiedPage: verify.page, reasons: docReasons },
    web,
    webNotApplicable,
    agreement,
    claims,
    best,
  };
}
