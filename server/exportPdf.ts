/**
 * Chat export: renders a document's conversation as a styled, downloadable PDF report.
 *
 * Fonts: DejaVu Sans (Latin, symbols such as ≈ → °) and Noto Sans Telugu, switched per character
 * run so mixed-language answers render correctly. Colours follow the app theme (no black).
 */
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const pkgDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`));
const DEJAVU = path.join(pkgDir('dejavu-fonts-ttf'), 'ttf');
const TELUGU = path.join(pkgDir('@fontsource/noto-sans-telugu'), 'files');
const FONTS = {
  regular: path.join(DEJAVU, 'DejaVuSans.ttf'),
  bold: path.join(DEJAVU, 'DejaVuSans-Bold.ttf'),
  italic: path.join(DEJAVU, 'DejaVuSans-Oblique.ttf'),
  te: path.join(TELUGU, 'noto-sans-telugu-telugu-400-normal.woff'),
  teBold: path.join(TELUGU, 'noto-sans-telugu-telugu-700-normal.woff'),
};

const C = {
  heading: '#18181b', // zinc-900
  ink: '#3f3f46', // zinc-700 body text
  muted: '#71717a', // zinc-500
  faint: '#a1a1aa', // zinc-400
  rule: '#d4d4d8', // zinc-300 accent bars
  line: '#e4e4e7', // zinc-200 separators
  boxBg: '#f4f4f5', // zinc-100
  link: '#2b52d9',
  // Status colours (only used to label fact-check results)
  green: '#059669',
  amber: '#d97706',
  red: '#dc2626',
};

const STATUS_LABEL: Record<string, [string, string]> = {
  match: ['Match', C.green],
  partial: ['Partly matches', C.amber],
  conflict: ['Conflict', C.red],
  document_only: ['Document only', C.muted],
  web_only: ['Web only', C.muted],
};

export interface ExportInput {
  user: { name: string; email: string };
  document: { name: string; pageCount: number; isSample: boolean };
  messages: any[]; // publicMessage() objects, oldest first
  figurePath: (figureId: string) => string | undefined;
}

type Style = 'regular' | 'bold' | 'italic';

function clean(text: string): string {
  return String(text ?? '')
    .replace(/[\u202f\u00a0\u2007]/g, ' ')
    .replace(/[\u200b\ufeff]/g, '')
    // Scripts neither bundled font covers (CJK, Hangul, fullwidth forms, emoji) would render as boxes and break layout.
    .replace(/[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]|\p{Extended_Pictographic}/gu, '')
    .replace(/ {2,}/g, ' ')
    .replace(/\r\n/g, '\n');
}

/** Splits text into runs that need the Telugu font vs. the Latin/symbol font. */
function scriptRuns(text: string): { text: string; telugu: boolean }[] {
  const runs: { text: string; telugu: boolean }[] = [];
  const re = /[\u0C00-\u0C7F\u200C\u200D]+/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index), telugu: false });
    runs.push({ text: m[0], telugu: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), telugu: false });
  return runs;
}

function displayName(name: string) {
  return name.replace(/\.pdf$/i, '');
}

function fmtDate(ts: number) {
  return new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function buildChatPdf(input: ExportInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 50, bottom: 60, left: 50, right: 50 },
    bufferPages: true,
    info: { Title: `${displayName(input.document.name)} – chat report`, Author: input.user.name, Creator: 'NeuroQuery' },
  });
  doc.registerFont('regular', FONTS.regular);
  doc.registerFont('bold', FONTS.bold);
  doc.registerFont('italic', FONTS.italic);
  doc.registerFont('te', FONTS.te);
  doc.registerFont('teBold', FONTS.teBold);

  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  // In measuring mode, write/markdown only add up heights (used to size the tinted boxes before drawing).
  let measuring = false;
  let measured = 0;
  const down = (lines: number) => {
    if (measuring) measured += lines * doc.currentLineHeight(true);
    else doc.moveDown(lines);
  };

  /** Writes one paragraph made of styled segments, switching fonts per script run. */
  const write = (segments: { text: string; style: Style; color?: string }[], opts: { x?: number; width?: number; size?: number; color?: string; gap?: number; link?: string } = {}) => {
    const x = opts.x ?? left;
    const w = opts.width ?? width - (x - left);
    const size = opts.size ?? 10.5;
    const pieces = segments.flatMap((s) =>
      scriptRuns(clean(s.text)).map((r) => ({
        text: r.text,
        font: r.telugu ? (s.style === 'bold' ? 'teBold' : 'te') : s.style,
        color: s.color ?? opts.color ?? C.ink,
      }))
    ).filter((p) => p.text.length > 0);
    if (!pieces.length) return;
    doc.fontSize(size);
    if (measuring) {
      const hasTelugu = pieces.some((p) => p.font === 'te' || p.font === 'teBold');
      const isBold = segments.some((s) => s.style === 'bold');
      doc.font(hasTelugu ? (isBold ? 'teBold' : 'te') : isBold ? 'bold' : 'regular');
      measured += doc.heightOfString(pieces.map((p) => p.text).join(''), { width: w, lineGap: 2.5 });
      if (opts.gap) measured += opts.gap * doc.currentLineHeight(true);
      return;
    }
    pieces.forEach((p, i) => {
      doc.font(p.font).fillColor(p.color);
      const o = { width: w, continued: i < pieces.length - 1, lineGap: 2.5, link: opts.link, underline: false };
      if (i === 0) doc.text(p.text, x, doc.y, o);
      else doc.text(p.text, o);
    });
    if (opts.gap) doc.moveDown(opts.gap);
  };

  /** Markdown-lite: **bold**, "- " bullets, "# " headings, paragraphs. */
  const markdown = (text: string, opts: { x?: number; width?: number; size?: number; color?: string } = {}) => {
    const x = opts.x ?? left;
    const w = opts.width ?? width - (x - left);
    for (const raw of clean(text).split('\n')) {
      const line = raw.trim();
      if (!line) {
        down(0.3);
        continue;
      }
      const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
      const heading = line.match(/^#{1,4}\s+(.*)$/);
      const body = bullet ? bullet[1] : heading ? heading[1] : line;
      const segs = body.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((t) =>
        t.startsWith('**') && t.endsWith('**') ? { text: t.slice(2, -2), style: 'bold' as Style } : { text: t.replace(/`/g, ''), style: (heading ? 'bold' : 'regular') as Style }
      );
      if (!measuring) ensure(16);
      if (bullet && !measuring) {
        const y = doc.y;
        doc.font('bold').fontSize(opts.size ?? 10.5).fillColor(C.faint).text('•', x + 2, y, { width: 10 });
        doc.y = y;
        write(segs, { ...opts, x: x + 14, width: w - 14 });
      } else if (bullet) {
        write(segs, { ...opts, x: x + 14, width: w - 14 });
      } else {
        write(segs, { ...opts, x, width: w });
      }
      down(0.25);
    }
  };

  /** A tinted box with an accent bar: measure the content, paint the box, then draw the content on top. */
  const boxed = (fill: string, accent: string, draw: (innerX: number, innerW: number) => void) => {
    const pad = 9;
    const innerX = left + pad + 4;
    const innerW = width - pad * 2 - 4;
    measuring = true;
    measured = 0;
    draw(innerX, innerW);
    measuring = false;
    const h = measured + pad * 2;
    const fitsOnPage = h < bottom() - doc.page.margins.top;
    if (fitsOnPage) ensure(h + 4);
    const y0 = doc.y;
    if (fitsOnPage) {
      doc.save().roundedRect(left, y0, width, h, 6).fill(fill).restore();
      doc.save().rect(left, y0, 3, h).fill(accent).restore();
    }
    doc.y = y0 + pad;
    draw(innerX, innerW);
    doc.y = Math.max(doc.y, fitsOnPage ? y0 + h : doc.y) + 6;
    doc.x = left;
  };

  // -------------------------------------------------------------------------
  // Cover header
  // -------------------------------------------------------------------------
  const exchanges: { q: any; a: any }[] = [];
  for (let i = 0; i < input.messages.length; i++) {
    const m = input.messages[i];
    if (m.role === 'user') exchanges.push({ q: m, a: input.messages[i + 1]?.role === 'assistant' ? input.messages[i + 1] : null });
  }

  doc.font('regular').fontSize(9).fillColor(C.muted).text('NeuroQuery · Chat report', left, 48, { width });
  doc.moveDown(0.4);
  write([{ text: displayName(input.document.name), style: 'bold', color: C.heading }], { size: 18 });
  doc.moveDown(0.2);
  write(
    [{ text: `${input.document.pageCount} pages${input.document.isSample ? ' · sample document' : ''} · ${exchanges.length} question${exchanges.length === 1 ? '' : 's'} · exported ${fmtDate(Date.now())}`, style: 'regular', color: C.muted }],
    { size: 9 }
  );
  doc.moveDown(0.8);
  doc.save().moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(0.8).strokeColor(C.line).stroke().restore();
  doc.moveDown(0.8);

  // Summary strip
  const scores = exchanges.map((e) => e.a?.accuracy?.overall).filter((n): n is number => typeof n === 'number');
  const analysed = exchanges.filter((e) => e.a?.accuracy);
  const verified = analysed.filter((e) => e.a.accuracy.document?.excerptVerified === 'exact').length;
  const summary = [
    `Prepared for ${input.user.name} (${input.user.email})`,
    scores.length ? `Average accuracy ${Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)}/100` : '',
    analysed.length ? `${verified} of ${analysed.length} checked answer${analysed.length === 1 ? ' quotes' : 's quote'} the document word-for-word` : '',
  ].filter(Boolean);
  write([{ text: summary.join('   ·   '), style: 'regular', color: C.muted }], { size: 9 });
  doc.moveDown(1);

  if (!exchanges.length) {
    write([{ text: 'No questions have been asked about this document yet.', style: 'italic', color: C.muted }]);
  }

  // -------------------------------------------------------------------------
  // Exchanges
  // -------------------------------------------------------------------------
  exchanges.forEach(({ q, a }, idx) => {
    ensure(80);

    // Question
    const qy = doc.y;
    doc.font('bold').fontSize(11.5).fillColor(C.faint).text(`Q${idx + 1}`, left, qy + 0.5, { width: 28 });
    doc.y = qy;
    write([{ text: q.text, style: 'bold', color: C.heading }], { x: left + 30, size: 11.5 });
    write([{ text: fmtDate(q.timestamp), style: 'regular', color: C.faint }], { x: left + 30, size: 8 });
    doc.moveDown(0.6);

    if (!a) {
      write([{ text: 'No answer was saved for this question.', style: 'italic', color: C.muted }]);
      doc.moveDown(1);
      return;
    }

    if (a.topic) write([{ text: String(a.topic), style: 'regular', color: C.muted }], { size: 8.5, gap: 0.2 });
    markdown(a.text);

    if (a.isFoundInDocument === false) {
      write([{ text: 'Not found in this document.', style: 'italic', color: C.amber }], { size: 9.5, gap: 0.3 });
    }

    // Example
    if (a.example) {
      doc.moveDown(0.3);
      boxed(C.boxBg, C.rule, (x, w) => {
        write([{ text: 'Example', style: 'bold', color: C.muted }], { x, width: w, size: 8 });
        markdown(a.example, { x, width: w, size: 9.5, color: C.ink });
      });
    }

    // Verified quote
    if (a.relevantExcerpt) {
      doc.moveDown(0.2);
      const pages = (a.pageNumbers ?? []).join(', ');
      boxed('#ffffff', C.rule, (x, w) => {
        write([{ text: `“${a.relevantExcerpt}”`, style: 'italic', color: C.ink }], { x, width: w, size: 9.5 });
        const v = a.accuracy?.document?.excerptVerified;
        write(
          [{ text: `— ${pages ? `Page ${pages}` : 'Document'}${v === 'exact' ? '  ✓ verified word-for-word' : v === 'close' ? '  ≈ close match' : ''}`, style: 'regular', color: C.muted }],
          { x, width: w, size: 8.5 }
        );
      });
    }

    // Figures
    for (const f of a.figures ?? []) {
      const file = input.figurePath(f.id);
      ensure(200);
      write([{ text: `Figure · ${f.title} (page ${f.page})`, style: 'bold', color: C.heading }], { size: 9.5, gap: 0.2 });
      if (file && fs.existsSync(file)) {
        try {
          const y = doc.y;
          doc.image(file, left, y, { fit: [width * 0.7, 190] });
          // pdfkit does not advance y for fitted images: move below the box.
          const img = (doc as any).openImage(file);
          const scale = Math.min((width * 0.7) / img.width, 190 / img.height, 1);
          doc.y = y + img.height * scale + 6;
        } catch {
          /* unreadable image: keep the text */
        }
      }
      markdown(f.explanation, { size: 9.5 });
    }

    // Accuracy analytics
    const acc = a.accuracy;
    if (acc && (acc.web || acc.claims?.length)) {
      doc.moveDown(0.3);
      boxed(C.boxBg, C.rule, (x, w) => {
        const level = acc.overall >= 80 ? 'High' : acc.overall >= 60 ? 'Moderate' : 'Low';
        write(
          [
            { text: 'Accuracy analysis   ', style: 'bold', color: C.heading },
            { text: `${acc.overall}/100 · ${level}`, style: 'regular', color: C.muted },
          ],
          { x, width: w, size: 9 }
        );
        write(
          [
            {
              text: `Document evidence ${acc.document.score}%   ·   Web consensus ${acc.web ? `${acc.web.score}% (${acc.web.sourceCount} sources)` : '—'}   ·   Agreement ${acc.agreement ? `${acc.agreement.score}%` : '—'}`,
              style: 'regular',
              color: C.muted,
            },
          ],
          { x, width: w, size: 8.5, gap: 0.3 }
        );
        const src = { document: 'From the document', web: 'From the web', combined: 'Document + web' }[acc.best?.source as string] ?? 'Best answer';
        write(
          [
            { text: `Best answer (${src}): `, style: 'bold', color: C.heading },
            { text: acc.best?.answer ?? '', style: 'regular' },
          ],
          { x, width: w, size: 9.5 }
        );
        if (acc.best?.reason) write([{ text: acc.best.reason, style: 'italic', color: C.muted }], { x, width: w, size: 8.5, gap: 0.2 });
        for (const c of acc.claims ?? []) {
          const [label, color] = STATUS_LABEL[c.status] ?? ['', C.muted];
          write(
            [
              { text: `${c.claim}: `, style: 'bold' },
              ...(c.document ? [{ text: `Document — ${c.document}`, style: 'regular' as Style }] : []),
              ...(c.document && c.web ? [{ text: '  |  ', style: 'regular' as Style, color: C.muted }] : []),
              ...(c.web ? [{ text: `Web — ${c.web}${c.sources?.length ? ` [${c.sources.join(', ')}]` : ''}`, style: 'regular' as Style }] : []),
              { text: `   ${label}`, style: 'bold', color },
            ],
            { x: x + 8, width: w - 8, size: 8.5 }
          );
        }
      });
    }

    // Web comparison + sources
    if (a.web && (a.web.comparison || a.web.sources?.length)) {
      doc.moveDown(0.2);
      boxed(C.boxBg, C.rule, (x, w) => {
        write([{ text: 'Document vs. web', style: 'bold', color: C.heading }], { x, width: w, size: 8.5 });
        if (a.web.comparison) markdown(a.web.comparison, { x, width: w, size: 9.5 });
        (a.web.sources ?? []).forEach((s: { title: string; url: string }, i: number) => {
          const safeUrl = /^https?:\/\//i.test(s.url) ? s.url : undefined;
          write(
            [
              { text: `${i + 1}. `, style: 'regular', color: C.muted },
              { text: `${s.title}  `, style: 'regular' },
              { text: s.url, style: 'regular', color: safeUrl ? C.link : C.muted },
            ],
            { x, width: w, size: 8, link: safeUrl }
          );
        });
      });
    }

    for (const n of a.notes ?? []) write([{ text: `Note: ${n}`, style: 'italic', color: C.muted }], { size: 8 });

    // Separator
    doc.moveDown(0.6);
    ensure(10);
    doc.save().moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(0.8).strokeColor(C.line).stroke().restore();
    doc.moveDown(1);
  });

  // -------------------------------------------------------------------------
  // Footer on every page
  // -------------------------------------------------------------------------
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the bottom margin must not add pages
    const y = doc.page.height - 36;
    doc.save().moveTo(left, y - 6).lineTo(left + width, y - 6).lineWidth(0.5).strokeColor(C.line).stroke().restore();
    doc.fontSize(7.5).fillColor(C.muted);
    const footerRuns = scriptRuns(`NeuroQuery · ${clean(displayName(input.document.name))}`);
    footerRuns.forEach((r, idx) => {
      doc.font(r.telugu ? 'te' : 'regular');
      const opts = { width: width * 0.7, continued: idx < footerRuns.length - 1, lineBreak: false };
      if (idx === 0) doc.text(r.text, left, y, opts);
      else doc.text(r.text, opts);
    });
    doc.font('regular').text(`Page ${i - range.start + 1} of ${range.count}`, left, y, { width, align: 'right', lineBreak: false });
    doc.page.margins.bottom = savedBottom;
  }

  doc.end();
  return done;
}
