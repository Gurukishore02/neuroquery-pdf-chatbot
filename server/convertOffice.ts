/**
 * Excel (.xlsx) and PowerPoint (.pptx) → PDF.
 *
 * Both formats are zip files of XML. They are read directly with jszip + fast-xml-parser
 * (no spreadsheet/presentation engine), and rendered with pdfkit:
 *  - Excel: one section per visible sheet, as a table with the header row repeated on each page;
 *           wide sheets are split into column groups.
 *  - PowerPoint: one landscape page per slide (title, text with bullet levels, tables, pictures,
 *           speaker notes), labelled "Slide N" so citations map to slides.
 */
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { HttpError } from './ai.ts';
import { COLORS, makeWriter, newDoc } from './convert.ts';
import type { ConvertResult, Run } from './convert.ts';

const MAX_ROWS_PER_SHEET = 3000;
const MAX_COLS = 60;
const MAX_CELL_CHARS = 160;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) =>
    ['sheet', 'Relationship', 'si', 'r', 'row', 'c', 'numFmt', 'xf', 'sldId', 'sp', 'pic', 'graphicFrame', 'grpSp', 'p', 'tr', 'tc', 'fld', 'br'].includes(name),
});

/** Rewrites r:id attributes before parsing so removeNSPrefix cannot collide them with plain id attributes. */
function preserveRelId(xml: string): string {
  return xml.replace(/<[^<>]+>/g, (tag) =>
    tag.replace(/("[^"]*"|'[^']*')|(\s)r:id(\s*=)/g, (m, quoted, ws, eq) => (quoted ? m : `${ws}relId${eq}`))
  );
}

async function readXml(zip: JSZip, path: string): Promise<any | null> {
  const file = zip.file(path);
  if (!file) return null;
  return parser.parse(preserveRelId(await file.async('string')));
}

/** Text of an XML node that may be a plain string, a number, or an object with #text. */
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return node['#text'] != null ? String(node['#text']) : '';
}

async function relsOf(zip: JSZip, path: string): Promise<Map<string, { target: string; type: string }>> {
  const dir = path.slice(0, path.lastIndexOf('/'));
  const relPath = `${dir}/_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`;
  const xml = await readXml(zip, relPath);
  const map = new Map<string, { target: string; type: string }>();
  for (const r of xml?.Relationships?.Relationship ?? []) {
    map.set(r['@_Id'], { target: resolvePath(dir, r['@_Target']), type: String(r['@_Type'] || '') });
  }
  return map;
}

function resolvePath(dir: string, target: string): string {
  if (!target) return '';
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

async function openZip(buf: Buffer, label: string): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(buf);
  } catch {
    throw new HttpError(400, `This ${label} file could not be read. It may be damaged or password-protected.`, 'BAD_FILE');
  }
}

// ===========================================================================
// Excel
// ===========================================================================
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_PERCENT_FORMATS = new Set([9, 10]);

function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toPrecision(12)));
}

function excelDate(serial: number, withTime: boolean, is1904 = false): string {
  // 1900 date system: serial 25569 = 1970-01-01; 1904 (Mac) date system: serial 24107 = 1970-01-01.
  const epochOffset = is1904 ? 24107 : 25569;
  const ms = Math.round((serial - epochOffset) * 86400 * 1000);
  const d = new Date(ms);
  const date = d.toISOString().slice(0, 10);
  return withTime && serial % 1 !== 0 ? `${date} ${d.toISOString().slice(11, 16)}` : date;
}

export async function xlsxToPdf(buf: Buffer): Promise<ConvertResult> {
  const zip = await openZip(buf, 'Excel');
  const notes: string[] = [];

  const shared = ((await readXml(zip, 'xl/sharedStrings.xml'))?.sst?.si ?? []).map((si: any) =>
    si.t != null ? textOf(si.t) : (si.r ?? []).map((r: any) => textOf(r.t)).join('')
  ) as string[];

  // Number formats → which style indexes are dates / percentages.
  const styles = await readXml(zip, 'xl/styles.xml');
  const customFormats = new Map<number, string>();
  for (const f of styles?.styleSheet?.numFmts?.numFmt ?? []) customFormats.set(Number(f['@_numFmtId']), String(f['@_formatCode'] || ''));
  const xfs: any[] = styles?.styleSheet?.cellXfs?.xf ?? [];
  const styleKind = xfs.map((xf) => {
    const id = Number(xf['@_numFmtId'] ?? 0);
    const code = (customFormats.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '').toLowerCase();
    if (BUILTIN_DATE_FORMATS.has(id) || (/[dmy]/.test(code) && !/^general$/.test(code))) return { date: true, time: /h|s/.test(code) || id === 22 };
    if (BUILTIN_PERCENT_FORMATS.has(id) || code.includes('%')) return { percent: true };
    return {};
  }) as { date?: boolean; time?: boolean; percent?: boolean }[];

  const workbook = await readXml(zip, 'xl/workbook.xml');
  const date1904 = workbook?.workbook?.workbookPr?.['@_date1904'];
  const is1904 = date1904 === '1' || date1904 === 'true';
  const rels = await relsOf(zip, 'xl/workbook.xml');
  const sheets = (workbook?.workbook?.sheets?.sheet ?? []).filter((s: any) => (s['@_state'] ?? 'visible') === 'visible');
  if (!sheets.length) throw new HttpError(400, 'This Excel file has no visible sheets.', 'BAD_FILE');

  const { doc, done } = newDoc({ size: 'A4', layout: 'landscape', margins: { top: 40, bottom: 40, left: 36, right: 36 } });
  const left = 36;
  const width = 842 - 72;
  const write = makeWriter(doc, left, width);
  let renderedSheets = 0;

  for (const sheet of sheets) {
    const target = rels.get(sheet['@_relId'] ?? sheet['@_id'])?.target;
    const ws = target ? await readXml(zip, target) : null;
    const rows: any[] = ws?.worksheet?.sheetData?.row ?? [];

    // Build a dense grid of display strings.
    const grid: string[][] = [];
    let maxCol = -1;
    let truncatedRows = false;
    for (const row of rows) {
      const r = Number(row['@_r'] ?? grid.length + 1) - 1;
      if (r >= MAX_ROWS_PER_SHEET) {
        truncatedRows = true;
        break;
      }
      for (const c of row.c ?? []) {
        const ci = c['@_r'] ? colIndex(c['@_r']) : 0;
        if (ci >= MAX_COLS) continue;
        const t = c['@_t'];
        const raw = textOf(c.v);
        let value = '';
        if (t === 's') value = shared[Number(raw)] ?? '';
        else if (t === 'inlineStr') value = c.is?.t != null ? textOf(c.is.t) : (c.is?.r ?? []).map((x: any) => textOf(x.t)).join('');
        else if (t === 'b') value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : '';
        else if (t === 'e' || t === 'str') value = raw;
        else if (raw !== '') {
          const num = Number(raw);
          const kind = styleKind[Number(c['@_s'] ?? 0)] ?? {};
          value = Number.isNaN(num) ? raw : kind.date ? excelDate(num, !!kind.time, is1904) : kind.percent ? `${formatNumber(num * 100)}%` : formatNumber(num);
        }
        value = value.replace(/\s+/g, ' ').trim();
        if (!value) continue;
        (grid[r] ??= [])[ci] = value.length > MAX_CELL_CHARS ? `${value.slice(0, MAX_CELL_CHARS - 1)}…` : value;
        maxCol = Math.max(maxCol, ci);
      }
    }
    // Drop empty rows; keep row order.
    const data = grid.filter((r) => r && r.some((v) => v)).map((r) => Array.from({ length: maxCol + 1 }, (_, i) => r[i] ?? ''));
    if (!data.length) continue;

    // Drop columns that are empty in every row.
    const keepCols = Array.from({ length: maxCol + 1 }, (_, i) => i).filter((i) => data.some((r) => r[i]));
    const table = data.map((r) => keepCols.map((i) => r[i]));
    const header = table[0];
    const body = table.slice(1);
    renderedSheets++;
    if (truncatedRows) notes.push(`Sheet "${sheet['@_name']}" was cut to the first ${MAX_ROWS_PER_SHEET} rows.`);

    // Column widths from content length (sampled), in points.
    doc.fontSize(8);
    const colWidths = keepCols.map((_, ci) => {
      const longest = table.slice(0, 200).reduce((m, r) => Math.max(m, (r[ci] ?? '').length), 0);
      return Math.min(200, Math.max(42, longest * 4.6 + 10));
    });
    // Split into column groups that fit the page width. Every group after the first repeats
    // column 1 (usually the row label) so each page can be read on its own.
    const groups: number[][] = [];
    let cur: number[] = [];
    let used = 0;
    colWidths.forEach((w, i) => {
      if (cur.length && used + w > width) {
        groups.push(cur);
        cur = [0];
        used = colWidths[0];
      }
      if (!cur.includes(i)) {
        cur.push(i);
        used += w;
      }
    });
    if (cur.length) groups.push(cur);

    groups.forEach((group, gi) => {
      doc.addPage();
      // Stretch the group's columns to the full width for a tidy table.
      const total = group.reduce((n, i) => n + colWidths[i], 0);
      const widths = group.map((i) => (colWidths[i] / total) * width);
      const own = gi === 0 ? group : group.slice(1);
      const first = colName(keepCols[own[0]]);
      const last = colName(keepCols[own[own.length - 1]]);
      const colLabel = groups.length > 1 ? (first === last ? ` · column ${first}` : ` · columns ${first}–${last}`) + (gi > 0 ? ` (with column ${colName(keepCols[0])})` : '') : '';
      write([{ text: String(sheet['@_name'] ?? 'Sheet'), bold: true }], { size: 13, color: COLORS.heading });
      write([{ text: `${body.length} row${body.length === 1 ? '' : 's'} · ${keepCols.length} column${keepCols.length === 1 ? '' : 's'}${colLabel}` }], { size: 8.5, color: COLORS.muted, gap: 0.6 });

      const drawRow = (cells: string[], isHeader: boolean) => {
        const pad = 4;
        doc.fontSize(8);
        const heights = group.map((ci, k) => {
          doc.font(isHeader ? 'bold' : 'regular');
          return doc.heightOfString(cells[ci] || ' ', { width: widths[k] - pad * 2, lineGap: 1 });
        });
        const h = Math.max(...heights) + pad * 2;
        if (doc.y > doc.page.margins.top + 1 && doc.y + h > doc.page.height - doc.page.margins.bottom) {
          doc.addPage();
          if (!isHeader) drawRow(header, true); // repeat header on each new page
        }
        const y = doc.y;
        let x = left;
        if (isHeader) doc.save().rect(left, y, width, h).fill(COLORS.headerBg).restore();
        group.forEach((ci, k) => {
          doc.save().rect(x, y, widths[k], h).lineWidth(0.5).strokeColor(COLORS.border).stroke().restore();
          const text = cells[ci] ?? '';
          if (text) {
            doc.y = y + pad;
            write([{ text, bold: isHeader }], { x: x + pad, width: widths[k] - pad * 2, size: 8, lineGap: 1 });
          }
          x += widths[k];
        });
        doc.y = y + h;
        doc.x = left;
      };

      drawRow(header, true);
      for (const row of body) drawRow(row, false);
    });
  }

  if (!renderedSheets) throw new HttpError(400, 'This Excel file has no data in its visible sheets.', 'BAD_FILE');
  doc.end();
  return { pdf: await done, kind: 'xlsx', notes };
}

// ===========================================================================
// PowerPoint
// ===========================================================================
interface SlideItem {
  y: number;
  x: number;
  kind: 'title' | 'subtitle' | 'text' | 'table' | 'image';
  paragraphs?: { runs: Run[]; level: number; bullet: boolean }[];
  rows?: string[][];
  image?: Buffer;
}

function paragraphsOf(txBody: any, defaultBullet: boolean): { runs: Run[]; level: number; bullet: boolean }[] {
  return (txBody?.p ?? [])
    .map((p: any) => {
      const runs: Run[] = [...(p.r ?? []), ...(p.fld ?? [])].map((r: any) => ({
        text: textOf(r.t),
        bold: r.rPr?.['@_b'] === '1',
        italic: r.rPr?.['@_i'] === '1',
      }));
      const level = Number(p.pPr?.['@_lvl'] ?? 0);
      const noBullet = p.pPr?.buNone !== undefined;
      const hasBullet = p.pPr?.buChar !== undefined || p.pPr?.buAutoNum !== undefined;
      return { runs, level, bullet: hasBullet || (defaultBullet && !noBullet) };
    })
    .filter((p: any) => p.runs.some((r: Run) => r.text.trim()));
}

export async function pptxToPdf(buf: Buffer): Promise<ConvertResult> {
  const zip = await openZip(buf, 'PowerPoint');
  const notes: string[] = [];
  let skippedImages = 0;

  const pres = await readXml(zip, 'ppt/presentation.xml');
  const presRels = await relsOf(zip, 'ppt/presentation.xml');
  const slideIds: any[] = pres?.presentation?.sldIdLst?.sldId ?? [];
  if (!slideIds.length) throw new HttpError(400, 'This PowerPoint file has no slides.', 'BAD_FILE');
  const cx = Number(pres?.presentation?.sldSz?.['@_cx'] ?? 12192000);
  const cy = Number(pres?.presentation?.sldSz?.['@_cy'] ?? 6858000);

  // Landscape page with the slide's aspect ratio.
  const pageW = 842;
  const pageH = Math.round((pageW * cy) / cx);
  const margin = 40;
  const { doc, done } = newDoc({ size: [pageW, pageH], margins: { top: margin, bottom: margin, left: margin, right: margin } });
  const width = pageW - margin * 2;
  const write = makeWriter(doc, margin, width);

  let slideNo = 0;
  let currentSlide = 0;
  doc.on('pageAdded', () => {
    // Every page is labelled with its slide; overflow pages say "continued".
    const label = slideNo === currentSlide ? `Slide ${currentSlide} (continued)` : `Slide ${currentSlide}`;
    slideNo = currentSlide;
    const y = doc.y;
    doc.font('regular').fontSize(8).fillColor(COLORS.muted).text(label, margin, 18, { width, align: 'right', lineBreak: false });
    doc.y = Math.max(y, margin);
    doc.x = margin;
  });

  for (let i = 0; i < slideIds.length; i++) {
    const path = presRels.get(slideIds[i]['@_relId'] ?? slideIds[i]['@_id'])?.target;
    if (!path) continue;
    const slideXml = await readXml(zip, path);
    const rels = await relsOf(zip, path);
    const items: SlideItem[] = [];

    const collect = (tree: any, offX = 0, offY = 0) => {
      if (!tree) return;
      for (const sp of tree.sp ?? []) {
        const ph = sp.nvSpPr?.nvPr?.ph;
        const type = ph?.['@_type'];
        const off = sp.spPr?.xfrm?.off;
        const isTitle = type === 'title' || type === 'ctrTitle';
        const isSubtitle = type === 'subTitle';
        const paragraphs = paragraphsOf(sp.txBody, !!ph && !isTitle && !isSubtitle && type !== 'dt' && type !== 'ftr' && type !== 'sldNum');
        if (type === 'dt' || type === 'ftr' || type === 'sldNum' || !paragraphs.length) continue;
        items.push({
          kind: isTitle ? 'title' : isSubtitle ? 'subtitle' : 'text',
          y: off ? Number(off['@_y']) + offY : isTitle ? -2 : isSubtitle ? -1 : 1e12,
          x: off ? Number(off['@_x']) + offX : 0,
          paragraphs,
        });
      }
      for (const pic of tree.pic ?? []) {
        const rid = pic.blipFill?.blip?.['@_embed'];
        const target = rid ? rels.get(rid)?.target : undefined;
        const off = pic.spPr?.xfrm?.off;
        if (!target) continue;
        if (!/\.(png|jpe?g)$/i.test(target)) {
          skippedImages++;
          continue;
        }
        items.push({ kind: 'image', y: Number(off?.['@_y'] ?? 1e12) + offY, x: Number(off?.['@_x'] ?? 0) + offX, image: undefined, rows: [[target]] });
      }
      for (const gf of tree.graphicFrame ?? []) {
        const tbl = gf.graphic?.graphicData?.tbl;
        if (!tbl) continue;
        const rows = (tbl.tr ?? []).map((tr: any) =>
          (tr.tc ?? []).map((tc: any) =>
            paragraphsOf(tc.txBody, false)
              .map((p) => p.runs.map((r) => r.text).join(''))
              .join(' ')
          )
        );
        const off = gf.xfrm?.off;
        if (rows.length) items.push({ kind: 'table', y: Number(off?.['@_y'] ?? 1e12) + offY, x: Number(off?.['@_x'] ?? 0) + offX, rows });
      }
      for (const g of tree.grpSp ?? []) {
        const o = g.grpSpPr?.xfrm?.off;
        const ch = g.grpSpPr?.xfrm?.chOff;
        collect(g, offX + Number(o?.['@_x'] ?? 0) - Number(ch?.['@_x'] ?? 0), offY + Number(o?.['@_y'] ?? 0) - Number(ch?.['@_y'] ?? 0));
      }
    };
    collect(slideXml?.sld?.cSld?.spTree);
    items.sort((a, b) => a.y - b.y || a.x - b.x);

    // Resolve image bytes.
    for (const it of items) {
      if (it.kind === 'image' && it.rows) {
        const file = zip.file(it.rows[0][0]);
        it.image = file ? Buffer.from(await file.async('uint8array')) : undefined;
        it.rows = undefined;
      }
    }

    // Speaker notes.
    let notesText = '';
    for (const rel of rels.values()) {
      if (rel.type.endsWith('/notesSlide')) {
        const n = await readXml(zip, rel.target);
        const bodies = (n?.notes?.cSld?.spTree?.sp ?? []).filter((sp: any) => sp.nvSpPr?.nvPr?.ph?.['@_type'] === 'body');
        notesText = bodies
          .flatMap((sp: any) => paragraphsOf(sp.txBody, false).map((p) => p.runs.map((r) => r.text).join('')))
          .join(' ')
          .trim();
      }
    }

    // ---- Render the slide ----
    currentSlide = i + 1;
    doc.addPage();
    doc.y = margin;
    const bottom = () => pageH - margin;

    for (const it of items) {
      if (it.kind === 'title') {
        write(it.paragraphs!.flatMap((p) => p.runs).map((r) => ({ ...r, bold: true })), { size: 26, color: COLORS.heading, gap: 0.4 });
      } else if (it.kind === 'subtitle') {
        for (const p of it.paragraphs!) write(p.runs, { size: 16, color: COLORS.muted });
        doc.moveDown(0.5);
      } else if (it.kind === 'text') {
        for (const p of it.paragraphs!) {
          const size = p.level ? 14 : 16;
          const indent = p.level * 24 + (p.bullet ? 20 : 0);
          if (doc.y + size * 1.6 > bottom()) doc.addPage();
          if (p.bullet) {
            const y = doc.y;
            doc.font('regular').fontSize(size).fillColor(COLORS.muted).text(p.level ? '–' : '•', margin + p.level * 24, y, { width: 18, lineBreak: false });
            doc.y = y; // the text starts on the same line as the bullet
          }
          write(p.runs, { x: margin + indent, width: width - indent, size, lineGap: 3 });
          doc.moveDown(0.4);
        }
        doc.moveDown(0.3);
      } else if (it.kind === 'table' && it.rows) {
        const cols = Math.max(0, ...it.rows.map((r) => r.length));
        if (!cols) continue;
        const colW = width / cols;
        it.rows.forEach((row, ri) => {
          doc.fontSize(12);
          const h = Math.max(...row.map((t) => doc.font(ri === 0 ? 'bold' : 'regular').heightOfString(t || ' ', { width: colW - 12 }))) + 12;
          if (doc.y + h > bottom()) doc.addPage();
          const y = doc.y;
          if (ri === 0) doc.save().rect(margin, y, colW * cols, h).fill(COLORS.headerBg).restore();
          row.forEach((t, ci) => {
            doc.save().rect(margin + ci * colW, y, colW, h).lineWidth(0.5).strokeColor(COLORS.border).stroke().restore();
            doc.y = y + 6;
            write([{ text: t, bold: ri === 0 }], { x: margin + ci * colW + 6, width: colW - 12, size: 12, lineGap: 1 });
          });
          doc.y = y + h;
          doc.x = margin;
        });
        doc.moveDown(0.6);
      } else if (it.kind === 'image' && it.image) {
        try {
          const img = (doc as any).openImage(it.image) as { width: number; height: number };
          let avail = bottom() - doc.y;
          if (avail < 120) {
            doc.addPage();
            avail = bottom() - doc.y;
          }
          const s = Math.min(width / img.width, avail / img.height, 1);
          doc.image(it.image, margin + (width - img.width * s) / 2, doc.y, { width: img.width * s, height: img.height * s });
          doc.y += img.height * s + 10;
        } catch {
          skippedImages++;
        }
      }
    }

    if (notesText) {
      if (doc.y + 40 > bottom()) doc.addPage();
      doc.moveDown(0.5);
      doc.save().moveTo(margin, doc.y).lineTo(margin + width, doc.y).lineWidth(0.5).strokeColor(COLORS.border).stroke().restore();
      doc.moveDown(0.4);
      write([{ text: 'Speaker notes: ', bold: true }, { text: notesText }], { size: 11, color: COLORS.muted });
    }
    if (!items.length && !notesText) write([{ text: '(This slide has no text or pictures.)', italic: true }], { size: 11, color: COLORS.muted });
  }

  if (skippedImages) notes.push(`${skippedImages} picture${skippedImages === 1 ? '' : 's'} in an unsupported format (e.g. EMF/SVG) were left out.`);
  doc.end();
  return { pdf: await done, kind: 'pptx', notes };
}
