/**
 * Extracts embedded images (diagrams, charts, photos, scanned pages) from a PDF with pdf.js,
 * including where each one sits on its page, and encodes them as PNG. No native dependencies.
 */
import zlib from 'zlib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface ExtractedFigure {
  page: number; // 1-based
  index: number; // order on the page
  width: number; // pixels (after any downscaling)
  height: number;
  /** Position on the page as fractions (0-1) of page width/height, origin top-left. */
  box: { x: number; y: number; w: number; h: number };
  /** True when the image covers most of the page (typically a scanned page). */
  fullPage: boolean;
  png: Buffer;
}

const MIN_SIDE_PX = 80; // ignore icons, bullets, logos
const MIN_AREA_FRACTION = 0.02; // ignore images covering <2% of the page
const MAX_SIDE_PX = 1400; // downscale bigger images (keeps vision requests small)

type Matrix = [number, number, number, number, number, number];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export async function extractFigures(base64: string, maxFigures = 30): Promise<ExtractedFigure[]> {
  const pdf = await getDocument({
    data: new Uint8Array(Buffer.from(base64, 'base64')),
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  }).promise;

  const figures: ExtractedFigure[] = [];
  try {
    for (let p = 1; p <= pdf.numPages && figures.length < maxFigures; p++) {
      const page = await pdf.getPage(p);
      const [vx0, vy0, vx1, vy1] = page.view;
      const pageW = vx1 - vx0;
      const pageH = vy1 - vy0;
      const ops = await page.getOperatorList();

      let ctm: Matrix = [1, 0, 0, 1, 0, 0];
      const stack: Matrix[] = [];
      let index = 0;

      for (let i = 0; i < ops.fnArray.length && figures.length < maxFigures; i++) {
        const fn = ops.fnArray[i];
        const args = ops.argsArray[i];

        if (fn === OPS.save) stack.push(ctm);
        else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
        else if (fn === OPS.transform) ctm = multiply(ctm, args as Matrix);
        else if (fn === OPS.paintFormXObjectBegin) {
          stack.push(ctm);
          if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = multiply(ctm, args[0] as Matrix);
        } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
        else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
          const img = fn === OPS.paintInlineImageXObject ? args[0] : await getImageObject(page, args[0]);
          if (!img || !img.data || !img.width || !img.height) continue;
          if (img.width < MIN_SIDE_PX || img.height < MIN_SIDE_PX) continue;

          // Images are drawn into the unit square, mapped to the page by the current matrix.
          const corners = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 0, 1), apply(ctm, 1, 1)];
          const xs = corners.map((c) => c[0]);
          const ys = corners.map((c) => c[1]);
          const x0 = Math.max(vx0, Math.min(...xs));
          const x1 = Math.min(vx1, Math.max(...xs));
          const y0 = Math.max(vy0, Math.min(...ys));
          const y1 = Math.min(vy1, Math.max(...ys));
          const box = { x: (x0 - vx0) / pageW, y: (vy1 - y1) / pageH, w: (x1 - x0) / pageW, h: (y1 - y0) / pageH };
          if (box.w <= 0 || box.h <= 0 || box.w * box.h < MIN_AREA_FRACTION) continue;

          const rgba = toRgba(img);
          if (!rgba) continue;
          const scaled = downscale(rgba.data, img.width, img.height, MAX_SIDE_PX);
          figures.push({
            page: p,
            index: index++,
            width: scaled.width,
            height: scaled.height,
            box,
            fullPage: box.w * box.h > 0.7,
            png: encodePng(scaled.data, scaled.width, scaled.height),
          });
        }
      }
      page.cleanup();
    }
  } finally {
    await pdf.destroy();
  }
  return figures;
}

function getImageObject(page: any, id: string): Promise<any> {
  return new Promise((resolve) => {
    const store = id.startsWith('g_') ? page.commonObjs : page.objs;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (val: any) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };
    try {
      if (store.has(id)) return finish(store.get(id));
      timer = setTimeout(() => finish(null), 5000);
      store.get(id, finish);
    } catch {
      finish(null);
    }
  });
}

/** Normalizes pdf.js image data (1-bit gray, RGB or RGBA) to RGBA. */
function toRgba(img: { width: number; height: number; kind: number; data: Uint8Array | Uint8ClampedArray }) {
  const { width, height, kind, data } = img;
  const out = new Uint8Array(width * height * 4);
  if (kind === 3) {
    out.set(data.subarray(0, out.length));
  } else if (kind === 2) {
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      out[i * 4] = data[j];
      out[i * 4 + 1] = data[j + 1];
      out[i * 4 + 2] = data[j + 2];
      out[i * 4 + 3] = 255;
    }
  } else if (kind === 1) {
    const rowBytes = (width + 7) >> 3;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const v = bit ? 255 : 0;
        const o = (y * width + x) * 4;
        out[o] = out[o + 1] = out[o + 2] = v;
        out[o + 3] = 255;
      }
  } else return null;
  return { data: out };
}

function downscale(data: Uint8Array, width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  if (scale === 1) return { data, width, height };
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const si = (sy * width + sx) * 4;
      out.set(data.subarray(si, si + 4), (y * w + x) * 4);
    }
  }
  return { data: out, width: w, height: h };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Minimal RGBA PNG encoder. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
