/**
 * Tiny dependency-free raster chart renderer used to embed real images (diagrams) in the
 * generated sample PDFs, so the diagram-understanding feature can be demonstrated.
 * Produces raw 8-bit RGB pixels.
 */

// 5x7 bitmap font (each glyph = 7 rows of 5 bits).
const FONT: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [30, 1, 1, 14, 1, 1, 30], '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8], '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12], ' ': [0, 0, 0, 0, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12],
  '%': [24, 25, 2, 4, 8, 19, 3], '-': [0, 0, 0, 31, 0, 0, 0], ':': [0, 12, 12, 0, 12, 12, 0],
  '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8], '/': [1, 1, 2, 4, 8, 16, 16],
  '>': [8, 4, 2, 1, 2, 4, 8], '<': [2, 4, 8, 16, 8, 4, 2],
};

type RGB = [number, number, number];

export class Canvas {
  readonly data: Buffer;
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number, bg: RGB = [255, 255, 255]) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 3);
    this.rect(0, 0, width, height, bg);
  }
  px(x: number, y: number, c: RGB) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 3;
    this.data[i] = c[0];
    this.data[i + 1] = c[1];
    this.data[i + 2] = c[2];
  }
  rect(x: number, y: number, w: number, h: number, c: RGB) {
    for (let yy = Math.max(0, Math.round(y)); yy < Math.min(this.height, Math.round(y + h)); yy++)
      for (let xx = Math.max(0, Math.round(x)); xx < Math.min(this.width, Math.round(x + w)); xx++) this.px(xx, yy, c);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB, thick = 2) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      this.rect(x - thick / 2, y - thick / 2, thick, thick, c);
    }
  }
  /** Draws text with the 5x7 font at the given pixel scale. Returns the text width. */
  text(x: number, y: number, str: string, c: RGB, scale = 2): number {
    let cx = x;
    for (const ch of str.toUpperCase()) {
      const g = FONT[ch] ?? FONT[' '];
      g.forEach((row, ry) => {
        for (let rx = 0; rx < 5; rx++) if (row & (1 << (4 - rx))) this.rect(cx + rx * scale, y + ry * scale, scale, scale, c);
      });
      cx += 6 * scale;
    }
    return cx - x;
  }
  textWidth(str: string, scale = 2) {
    return str.length * 6 * scale;
  }
}

const AXIS: RGB = [70, 60, 110];
const GRID: RGB = [225, 220, 240];
const TITLE: RGB = [90, 40, 160];

export interface BarSeries {
  label: string;
  value: number;
  color: RGB;
}

/** Vertical bar chart with title, value labels and category labels baked into the pixels. */
export function barChart(title: string, unit: string, bars: BarSeries[], width = 560, height = 340): Canvas {
  const cv = new Canvas(width, height, [252, 250, 255]);
  cv.text(20, 16, title, TITLE, 2);
  const left = 60, right = width - 20, top = 56, bottom = height - 50;
  const max = Math.max(...bars.map((b) => b.value)) * 1.15;
  for (let i = 0; i <= 4; i++) {
    const y = bottom - ((bottom - top) * i) / 4;
    cv.rect(left, y, right - left, 1, GRID);
    const v = ((max * i) / 4).toFixed(0);
    cv.text(left - 8 - cv.textWidth(v, 1), y - 3, v, AXIS, 1);
  }
  cv.rect(left, bottom, right - left, 2, AXIS);
  cv.rect(left, top, 2, bottom - top, AXIS);
  cv.text(left - 50, top - 18, unit, AXIS, 1);

  const slot = (right - left) / bars.length;
  bars.forEach((b, i) => {
    const bw = slot * 0.55;
    const x = left + slot * i + (slot - bw) / 2;
    const h = ((bottom - top) * b.value) / max;
    cv.rect(x, bottom - h, bw, h, b.color);
    const val = String(b.value);
    cv.text(x + bw / 2 - cv.textWidth(val, 2) / 2, bottom - h - 20, val, AXIS, 2);
    cv.text(x + bw / 2 - cv.textWidth(b.label, 1.5) / 2, bottom + 12, b.label, AXIS, 1.5);
  });
  return cv;
}

/** Horizontal flow diagram: boxes connected by arrows, with labels inside the boxes. */
export function flowDiagram(title: string, steps: { label: string; color: RGB }[], width = 600, height = 220): Canvas {
  const cv = new Canvas(width, height, [252, 250, 255]);
  cv.text(20, 16, title, TITLE, 2);
  const gap = 28;
  const bw = (width - 40 - gap * (steps.length - 1)) / steps.length;
  const by = 80, bh = 90;
  steps.forEach((s, i) => {
    const x = 20 + i * (bw + gap);
    cv.rect(x, by, bw, bh, s.color);
    // Wrap the label to the box width, then centre the lines.
    const maxChars = Math.max(4, Math.floor((bw - 10) / (6 * 1.5)));
    const lines: string[] = [];
    for (const w of s.label.split(' ')) {
      const last = lines[lines.length - 1];
      if (last && (last + ' ' + w).length <= maxChars) lines[lines.length - 1] = `${last} ${w}`;
      else lines.push(w);
    }
    lines.forEach((ln, li) => {
      cv.text(x + bw / 2 - cv.textWidth(ln, 1.5) / 2, by + bh / 2 - (lines.length * 16) / 2 + li * 16 + 2, ln, [255, 255, 255], 1.5);
    });
    if (i < steps.length - 1) {
      const ax = x + bw + 4, ay = by + bh / 2;
      cv.line(ax, ay, ax + gap - 8, ay, AXIS, 3);
      cv.line(ax + gap - 14, ay - 6, ax + gap - 8, ay, AXIS, 3);
      cv.line(ax + gap - 14, ay + 6, ax + gap - 8, ay, AXIS, 3);
    }
  });
  return cv;
}
