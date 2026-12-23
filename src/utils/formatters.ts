export function formatBytes(bytes: number, decimals = 1): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(Math.max(0, decimals)))} ${sizes[i]}`;
}

export function stripDataUrl(base64: string): string {
  return base64.replace(/^data:[^;]+;base64,/, '');
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(stripDataUrl(base64));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function base64ToBlobUrl(base64: string, mimeType = 'application/pdf'): string {
  return URL.createObjectURL(new Blob([base64ToBytes(base64) as BlobPart], { type: mimeType }));
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(stripDataUrl(String(reader.result)));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}

/** Lowercase, strip punctuation and collapse whitespace (Unicode-aware), for fuzzy excerpt matching. */
export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D"'`]/g, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[^\p{L}\p{M}\p{N}.%$/-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ensures external links only allow http/https URLs. */
export function safeHttpUrl(url: string): string | undefined {
  return /^https?:\/\//i.test(url) ? url : undefined;
}

/** Removes the file extension of supported upload formats for display. */
export function displayName(fileName: string): string {
  return fileName.replace(/\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i, '');
}

export type SourceType = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image';

/** Upload formats accepted by the server (Word and images are converted to PDF on upload). */
export const UPLOAD_ACCEPT = [
  '.pdf', '.docx', '.xlsx', '.pptx', '.png', '.jpg', '.jpeg',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/png', 'image/jpeg',
].join(',');

/** Human-readable list for help text and errors. */
export const UPLOAD_FORMATS = 'PDF, Word, Excel, PowerPoint, JPG or PNG';

/** Old binary Office formats: rejected with a "save as" hint. */
export type LegacyOffice = 'doc' | 'xls' | 'ppt';

export function uploadKind(file: File): SourceType | LegacyOffice | null {
  const n = file.name.toLowerCase();
  const t = file.type;
  if (t === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (n.endsWith('.docx') || t.endsWith('wordprocessingml.document')) return 'docx';
  if (n.endsWith('.xlsx') || t.endsWith('spreadsheetml.sheet')) return 'xlsx';
  if (n.endsWith('.pptx') || t.endsWith('presentationml.presentation')) return 'pptx';
  if (/\.(png|jpe?g)$/.test(n) || t === 'image/png' || t === 'image/jpeg') return 'image';
  if (n.endsWith('.doc') || t === 'application/msword') return 'doc';
  if (n.endsWith('.xls') || t === 'application/vnd.ms-excel') return 'xls';
  if (n.endsWith('.ppt') || t === 'application/vnd.ms-powerpoint') return 'ppt';
  return null;
}

export const LEGACY_HINT: Record<LegacyOffice, string> = {
  doc: 'Old Word (.doc) files are not supported. Open the file in Word, save it as .docx, then upload it.',
  xls: 'Old Excel (.xls) files are not supported. Open the file in Excel, save it as .xlsx, then upload it.',
  ppt: 'Old PowerPoint (.ppt) files are not supported. Open the file in PowerPoint, save it as .pptx, then upload it.',
};

export const SOURCE_LABEL: Record<SourceType, string> = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint', image: 'Image' };

export function timeAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 7) return d === 1 ? 'yesterday' : `${d} days ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: d > 300 ? 'numeric' : undefined });
}
