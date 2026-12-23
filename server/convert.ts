/**
 * Converts uploads to PDF so the rest of the pipeline (page text, citations, viewer,
 * figures, export) works the same for every format.
 *
 *  - PDF           → unchanged
 *  - Word (.docx)  → mammoth (docx → HTML) rendered with pdfkit: headings, paragraphs,
 *                    bold/italic, lists, tables and embedded PNG/JPEG pictures
 *  - JPG / PNG     → one PDF page showing the image, plus an invisible text layer from
 *                    OCR (tesseract.js, offline) placed over each recognised word, so answers
 *                    can quote and highlight text from the picture
 */
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { parse, HTMLElement, Node, TextNode } from 'node-html-parser';
import { HttpError } from './ai.ts';
import { DATA_DIR } from './db.ts';

const require = createRequire(import.meta.url);
const pkgDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`));
const DEJAVU = path.join(pkgDir('dejavu-fonts-ttf'), 'ttf');
const TELUGU = path.join(pkgDir('@fontsource/noto-sans-telugu'), 'files');

export type SourceKind = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image';

export interface ConvertResult {
  pdf: Buffer;
  kind: SourceKind;
  /** User-facing notes about the conversion (e.g. low OCR confidence). */
  notes: string[];
}

// ---------------------------------------------------------------------------
// Type detection (by content, not by file name)
// ---------------------------------------------------------------------------
const DOCX_MARKER = Buffer.from('word/document.xml', 'latin1');
const XLSX_MARKER = Buffer.from('xl/workbook.xml', 'latin1');
const PPTX_MARKER = Buffer.from('ppt/presentation.xml', 'latin1');

function detect(buf: Buffer, name: string): SourceKind | 'png' | 'jpeg' | 'legacy' | 'unknown' {
  if (buf.subarray(0, 1024).toString('latin1').includes('%PDF-')) return 'pdf';
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length > 4 && buf.toString('latin1', 0, 4) === 'PK\u0003\u0004') {
    // Office files are zips; check entry names directly in the Buffer to avoid allocating a 50 MB string.
    if (buf.includes(DOCX_MARKER)) return 'docx';
    if (buf.includes(XLSX_MARKER)) return 'xlsx';
    if (buf.includes(PPTX_MARKER)) return 'pptx';
    const ext = name.toLowerCase().match(/\.(docx|xlsx|pptx)$/)?.[1];
    if (ext) return ext as SourceKind;
  }
  if (buf.length > 4 && buf.readUInt32BE(0) === 0xd0cf11e0) return 'legacy'; // old binary .doc / .xls / .ppt
  return 'unknown';
}

export const ACCEPTED_DESCRIPTION = 'PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), JPG or PNG';

export async function convertToPdf(name: string, buf: Buffer): Promise<ConvertResult> {
  const type = detect(buf, name);
  switch (type) {
    case 'pdf':
      return { pdf: buf, kind: 'pdf', notes: [] };
    case 'png':
    case 'jpeg':
      return imageToPdf(buf);
    case 'docx':
      return docxToPdf(buf);
    case 'xlsx':
      return (await import('./convertOffice.ts')).xlsxToPdf(buf);
    case 'pptx':
      return (await import('./convertOffice.ts')).pptxToPdf(buf);
    case 'legacy': {
      const app = /\.xls$/i.test(name) ? ['Excel', '.xls', '.xlsx'] : /\.ppt$/i.test(name) ? ['PowerPoint', '.ppt', '.pptx'] : ['Word', '.doc', '.docx'];
      throw new HttpError(415, `Old ${app[0]} (${app[1]}) files are not supported. Open the file in ${app[0]}, save it as ${app[2]}, then upload again.`, 'UNSUPPORTED_TYPE');
    }
    default:
      throw new HttpError(415, `Unsupported file type. Upload a ${ACCEPTED_DESCRIPTION} file.`, 'UNSUPPORTED_TYPE');
  }
}

export function newDoc(opts: PDFKit.PDFDocumentOptions = {}) {
  const doc = new PDFDocument({ autoFirstPage: false, ...opts });
  doc.registerFont('regular', path.join(DEJAVU, 'DejaVuSans.ttf'));
  doc.registerFont('bold', path.join(DEJAVU, 'DejaVuSans-Bold.ttf'));
  doc.registerFont('italic', path.join(DEJAVU, 'DejaVuSans-Oblique.ttf'));
  doc.registerFont('boldItalic', path.join(DEJAVU, 'DejaVuSans-BoldOblique.ttf'));
  doc.registerFont('te', path.join(TELUGU, 'noto-sans-telugu-telugu-400-normal.woff'));
  doc.registerFont('teBold', path.join(TELUGU, 'noto-sans-telugu-telugu-700-normal.woff'));
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

export const TELUGU_RE = /[\u0C00-\u0C7F]/;

// ---------------------------------------------------------------------------
// Images → searchable PDF (OCR)
// ---------------------------------------------------------------------------
const OCR_LANG_DIR = path.join(DATA_DIR, 'ocr', 'lang');
const OCR_CACHE_DIR = path.join(DATA_DIR, 'ocr', 'cache');

function ensureOcrLanguages() {
  fs.mkdirSync(OCR_LANG_DIR, { recursive: true });
  fs.mkdirSync(OCR_CACHE_DIR, { recursive: true });
  for (const lang of ['eng', 'tel']) {
    const target = path.join(OCR_LANG_DIR, `${lang}.traineddata.gz`);
    if (!fs.existsSync(target)) {
      fs.copyFileSync(path.join(pkgDir(`@tesseract.js-data/${lang}`), '4.0.0_best_int', `${lang}.traineddata.gz`), target);
    }
  }
}

interface OcrWord {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence: number;
}

async function ocr(buf: Buffer, langs: string[]): Promise<{ words: OcrWord[][]; confidence: number }> {
  const { createWorker } = await import('tesseract.js');
  ensureOcrLanguages();
  const worker = await createWorker(langs, 1, { langPath: OCR_LANG_DIR, cachePath: OCR_CACHE_DIR, gzip: true });
  try {
    const { data } = await worker.recognize(buf, {}, { blocks: true, text: false });
    const lines: OcrWord[][] = [];
    for (const b of data.blocks ?? []) {
      for (const p of b.paragraphs ?? []) {
        for (const l of p.lines ?? []) {
          const words = (l.words ?? [])
            .filter((w: any) => w.text?.trim() && w.confidence >= 30)
            .map((w: any) => ({ text: w.text.trim(), bbox: w.bbox, confidence: w.confidence }));
          if (words.length) lines.push(words);
        }
      }
    }
    return { words: lines, confidence: data.confidence ?? 0 };
  } finally {
    await worker.terminate();
  }
}

async function imageToPdf(buf: Buffer): Promise<ConvertResult> {
  const notes: string[] = [];

  // Validate image bytes BEFORE spawning tesseract.js (corrupt PNGs can crash its worker thread).
  const { doc, done } = newDoc();
  let img: { width: number; height: number };
  try {
    img = (doc as any).openImage(buf) as { width: number; height: number };
  } catch {
    throw new HttpError(400, 'This image file could not be read. It may be corrupted or in an unsupported format.', 'BAD_IMAGE');
  }
  if (!img?.width || !img?.height) {
    throw new HttpError(400, 'This image file has invalid dimensions.', 'BAD_IMAGE');
  }

  // English first; if it reads poorly, retry with English + Telugu and keep the better result.
  let result = await ocr(buf, ['eng']).catch(() => ({ words: [] as OcrWord[][], confidence: 0 }));
  if (result.confidence < 60) {
    const both = await ocr(buf, ['eng', 'tel']).catch(() => null);
    if (both && both.confidence > result.confidence + 5) result = both;
  }
  const wordCount = result.words.reduce((n, l) => n + l.length, 0);
  if (!wordCount) notes.push('No readable text was found in the image. Answers will rely on the image description.');
  else if (result.confidence < 60) notes.push(`Text in the image was hard to read (OCR confidence ${Math.round(result.confidence)}%). Some answers may be incomplete.`);

  // Fit the image on an A4-sized page (portrait or landscape), keeping its aspect ratio.
  const landscape = img.width > img.height;
  const [maxW, maxH] = landscape ? [842, 595] : [595, 842];
  const s = Math.min(maxW / img.width, maxH / img.height);
  const pageW = img.width * s;
  const pageH = img.height * s;
  doc.addPage({ size: [pageW, pageH], margin: 0 });
  doc.image(buf, 0, 0, { width: pageW, height: pageH });

  // Invisible text layer: each OCR word placed over its position in the image.
  doc.fillOpacity(0);
  for (const line of result.words) {
    for (const w of line) {
      const x = w.bbox.x0 * s;
      const y = w.bbox.y0 * s;
      const width = Math.max(1, (w.bbox.x1 - w.bbox.x0) * s);
      const height = Math.max(4, (w.bbox.y1 - w.bbox.y0) * s);
      const font = TELUGU_RE.test(w.text) ? 'te' : 'regular';
      const size = height * 0.95;
      doc.font(font).fontSize(size);
      // Stretch glyphs horizontally (not letter-spacing, which text extractors read as spaces)
      // so the invisible word covers the same area as the word in the image.
      const natural = doc.widthOfString(w.text) || 1;
      const scaling = Math.max(40, Math.min(300, (width / natural) * 100));
      doc.text(w.text, x, y, { lineBreak: false, horizontalScaling: scaling } as PDFKit.Mixins.TextOptions);
    }
  }
  doc.fillOpacity(1);
  doc.end();
  return { pdf: await done, kind: 'image', notes };
}

// ---------------------------------------------------------------------------
// Word (.docx) → PDF
// ---------------------------------------------------------------------------
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  link?: string;
}

export const COLORS = { text: '#27272a', heading: '#18181b', muted: '#71717a', border: '#d4d4d8', headerBg: '#f4f4f5', link: '#2b52d9' };

export interface WriteOptions {
  x?: number;
  width?: number;
  size?: number;
  color?: string;
  gap?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  lineGap?: number;
}

function fontFor(r: Run, telugu: boolean) {
  if (telugu) return r.bold ? 'teBold' : 'te';
  return r.bold && r.italic ? 'boldItalic' : r.bold ? 'bold' : r.italic ? 'italic' : 'regular';
}

/** Returns a function that writes styled runs as one paragraph, switching fonts per script (Latin/Telugu). */
export function makeWriter(doc: PDFKit.PDFDocument, left: number, width: number) {
  return (runs: Run[], opts: WriteOptions = {}) => {
    const x = opts.x ?? left;
    const w = opts.width ?? width - (x - left);
    const pieces: { text: string; font: string; link?: string }[] = [];
    for (const r of runs) {
      const text = r.text.replace(/\s+/g, ' ');
      if (!text) continue;
      for (const part of text.split(/([\u0C00-\u0C7F\u200C\u200D]+)/)) {
        if (part) pieces.push({ text: part, font: fontFor(r, TELUGU_RE.test(part)), link: r.link });
      }
    }
    if (pieces.length) {
      pieces[0].text = pieces[0].text.replace(/^\s+/, '');
      pieces[pieces.length - 1].text = pieces[pieces.length - 1].text.replace(/\s+$/, '');
    }
    const visible = pieces.filter((p) => p.text);
    if (!visible.length) return;
    doc.fontSize(opts.size ?? 10.5);
    visible.forEach((p, i) => {
      doc.font(p.font).fillColor(p.link ? COLORS.link : opts.color ?? COLORS.text);
      const o = { width: w, continued: i < visible.length - 1, lineGap: opts.lineGap ?? 3, link: p.link, underline: !!p.link, align: opts.align };
      if (i === 0) doc.text(p.text, x, doc.y, o);
      else doc.text(p.text, o);
    });
    if (opts.gap) doc.moveDown(opts.gap);
  };
}

async function docxToPdf(buf: Buffer): Promise<ConvertResult> {
  const mammoth = (await import('mammoth')).default;
  const notes: string[] = [];
  let skippedImages = 0;

  const { value: html, messages } = await mammoth.convertToHtml(
    { buffer: buf },
    {
      convertImage: mammoth.images.imgElement(async (image: any) => {
        const type = String(image.contentType || '');
        if (!/^image\/(png|jpe?g)$/.test(type)) {
          skippedImages++;
          return { src: '' };
        }
        return { src: `data:${type};base64,${await image.read('base64')}` };
      }),
    }
  ).catch(() => {
    throw new HttpError(400, 'This Word file could not be read. It may be damaged or password-protected.', 'BAD_DOCX');
  });
  if (skippedImages) notes.push(`${skippedImages} picture${skippedImages === 1 ? '' : 's'} in an unsupported format (e.g. EMF/WMF) were left out.`);
  void messages;

  const { doc, done } = newDoc({ size: 'A4', margins: { top: 64, bottom: 64, left: 64, right: 64 } });
  doc.addPage();
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  const writeRuns = makeWriter(doc, left, width);

  /** Collects inline runs from an element (bold/italic/links/line breaks). Images are returned separately. */
  const inlineRuns = (node: Node, ctx: Run = { text: '' }, out: Run[] = [], images: string[] = []) => {
    if (node instanceof TextNode) {
      out.push({ ...ctx, text: node.text.replace(/&nbsp;/g, ' ') });
      return { runs: out, images };
    }
    if (!(node instanceof HTMLElement)) return { runs: out, images };
    const tag = node.tagName?.toLowerCase();
    if (tag === 'img') {
      const src = node.getAttribute('src');
      if (src) images.push(src);
      return { runs: out, images };
    }
    if (tag === 'br') {
      out.push({ text: '\n' });
      return { runs: out, images };
    }
    const next: Run = {
      ...ctx,
      bold: ctx.bold || tag === 'strong' || tag === 'b',
      italic: ctx.italic || tag === 'em' || tag === 'i',
      link: tag === 'a' && /^https?:/.test(node.getAttribute('href') || '') ? node.getAttribute('href') : ctx.link,
    };
    for (const c of node.childNodes) inlineRuns(c, next, out, images);
    return { runs: out, images };
  };

  const drawImage = (src: string) => {
    const m = src.match(/^data:image\/(?:png|jpe?g);base64,(.+)$/);
    if (!m) return;
    const data = Buffer.from(m[1], 'base64');
    try {
      const img = (doc as any).openImage(data) as { width: number; height: number };
      const s = Math.min(width / img.width, 360 / img.height, 0.75);
      const h = img.height * s;
      ensure(h + 8);
      doc.image(data, left, doc.y, { width: img.width * s, height: h });
      doc.y += h + 8;
    } catch {
      /* unreadable picture: skip */
    }
  };

  const paragraph = (el: HTMLElement, opts: { size?: number; color?: string; bold?: boolean; gap?: number; x?: number } = {}) => {
    const { runs, images } = inlineRuns(el, { text: '', bold: opts.bold });
    // Split on explicit line breaks so each becomes its own line.
    const lines: Run[][] = [[]];
    for (const r of runs) {
      if (r.text === '\n') lines.push([]);
      else lines[lines.length - 1].push(r);
    }
    for (const line of lines) {
      if (line.some((r) => r.text.trim())) {
        ensure(16);
        writeRuns(line, { size: opts.size, color: opts.color, x: opts.x });
      }
    }
    if (opts.gap !== undefined) doc.moveDown(opts.gap);
    for (const src of images) drawImage(src);
  };

  const list = (el: HTMLElement, depth: number) => {
    const ordered = el.tagName.toLowerCase() === 'ol';
    let n = 1;
    for (const li of el.childNodes) {
      if (!(li instanceof HTMLElement) || li.tagName.toLowerCase() !== 'li') continue;
      const nested = li.childNodes.filter((c) => c instanceof HTMLElement && /^(ul|ol)$/i.test((c as HTMLElement).tagName)) as HTMLElement[];
      for (const nest of nested) li.removeChild(nest);
      const x = left + 14 + depth * 16;
      ensure(16);
      const y = doc.y;
      doc.font('regular').fontSize(10.5).fillColor(COLORS.muted).text(ordered ? `${n}.` : '•', x - 14, y, { width: 14 });
      doc.y = y;
      const { runs } = inlineRuns(li, { text: '' });
      writeRuns(runs.filter((r) => r.text !== '\n'), { x, width: width - (x - left) });
      doc.moveDown(0.2);
      n++;
      for (const nest of nested) list(nest, depth + 1);
    }
    if (depth === 0) doc.moveDown(0.4);
  };

  const table = (el: HTMLElement) => {
    const rows = el.querySelectorAll('tr');
    if (!rows.length) return;
    const cols = Math.max(...rows.map((r) => r.querySelectorAll('td,th').length));
    const colW = width / Math.max(1, cols);
    const pad = 5;
    rows.forEach((row, ri) => {
      const cells = row.querySelectorAll('td,th');
      const texts = cells.map((c) => c.text.replace(/\s+/g, ' ').trim());
      // Header row: <th>/<thead>, or (as Word usually does) a first row whose cells are entirely bold.
      const allBold = cells.length > 0 && cells.every((c) => {
        const t = c.text.replace(/\s+/g, '');
        return t.length > 0 && c.querySelectorAll('strong,b').map((b) => b.text).join('').replace(/\s+/g, '') === t;
      });
      const header = ri === 0 && (!!row.querySelector('th') || !!el.querySelector('thead') || allBold);
      doc.fontSize(9.5);
      const heights = texts.map((t) => {
        doc.font(header ? 'bold' : 'regular');
        return doc.heightOfString(t || ' ', { width: colW - pad * 2, lineGap: 2 });
      });
      const h = Math.max(...heights, 12) + pad * 2;
      ensure(h);
      const y = doc.y;
      if (header) doc.save().rect(left, y, colW * cols, h).fill(COLORS.headerBg).restore();
      for (let ci = 0; ci < cols; ci++) {
        doc.save().rect(left + ci * colW, y, colW, h).lineWidth(0.6).strokeColor(COLORS.border).stroke().restore();
        const t = texts[ci] ?? '';
        if (t) {
          doc.y = y + pad;
          writeRuns([{ text: t, bold: !!header }], { x: left + ci * colW + pad, width: colW - pad * 2, size: 9.5 });
        }
      }
      doc.y = y + h;
      doc.x = left;
    });
    doc.moveDown(0.8);
  };

  const HEADINGS: Record<string, number> = { h1: 18, h2: 15, h3: 13, h4: 11.5, h5: 11, h6: 10.5 };

  const root = parse(html);
  for (const node of root.childNodes) {
    if (!(node instanceof HTMLElement)) {
      if (node.text.trim()) writeRuns([{ text: node.text }], { gap: 0.5 });
      continue;
    }
    const tag = node.tagName.toLowerCase();
    if (HEADINGS[tag]) {
      doc.moveDown(tag === 'h1' ? 0.6 : 0.4);
      ensure(HEADINGS[tag] * 3);
      paragraph(node, { size: HEADINGS[tag], color: COLORS.heading, bold: true, gap: 0.35 });
    } else if (tag === 'p') {
      // Many documents fake headings with a short, fully bold paragraph: style those as headings too.
      const onlyBold = node.childNodes.length > 0 && node.childNodes.every((c) => (c instanceof HTMLElement && /^(strong|b)$/i.test(c.tagName)) || (c instanceof TextNode && !c.text.trim()));
      if (onlyBold && node.text.trim().length <= 100) {
        doc.moveDown(0.3);
        ensure(40);
        paragraph(node, { size: 12.5, color: COLORS.heading, bold: true, gap: 0.3 });
      } else {
        paragraph(node, { gap: 0.55 });
      }
    } else if (tag === 'ul' || tag === 'ol') {
      list(node, 0);
    } else if (tag === 'table') {
      table(node);
    } else {
      paragraph(node, { gap: 0.55 });
    }
  }

  doc.end();
  const pdf = await done;
  if (!html.replace(/<[^>]+>/g, '').trim()) notes.push('The Word document appears to have no text.');
  return { pdf, kind: 'docx', notes };
}
