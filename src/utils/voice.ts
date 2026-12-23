/**
 * Multilingual voice engine:
 *   - TTS (Text-to-Speech): browser window.speechSynthesis (100% free & unlimited, sentence-chunked).
 *   - STT (Speech-to-Text): browser SpeechRecognition when supported for a selected language (zero quota),
 *     or MediaRecorder -> /api/audio/transcribe (Groq Whisper, works in every browser & auto-detects language).
 */
import { detectSpeechLang } from './languages.ts';
import { api } from './api.ts';
import { stripDataUrl } from './formatters.ts';

// ---------------------------------------------------------------------------
// Text-to-Speech (TTS)
// ---------------------------------------------------------------------------
let speechSession = 0;

export function hasTts(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function stripMarkdownForSpeech(text: string): string {
  return String(text || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1') // [label](url) -> label
    .replace(/https?:\/\/\S+/g, '') // drop bare URLs
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*•]\s+/gm, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function splitSpeechChunks(text: string, maxLen = 220): string[] {
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?।。！？])\s+/);
  const chunks: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (!s) continue;
    if (s.length > maxLen) {
      if (cur) (chunks.push(cur), (cur = ''));
      const words = s.split(/\s+/);
      let part = '';
      for (const w of words) {
        if (part && (part + ' ' + w).length > maxLen) {
          chunks.push(part);
          part = w;
        } else part = part ? `${part} ${w}` : w;
      }
      if (part) chunks.push(part);
    } else if (cur && (cur + ' ' + s).length > maxLen) {
      chunks.push(cur);
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function pickVoice(targetLang: string): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return undefined;
  const want = targetLang.toLowerCase();
  const base = want.split('-')[0];
  return (
    voices.find((v) => v.lang.toLowerCase() === want) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(`${base}-`)) ||
    voices.find((v) => v.lang.toLowerCase() === base) ||
    undefined
  );
}

export function stopSpeaking() {
  speechSession++;
  if (hasTts()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

export function speakText(
  text: string,
  preferredLang: string,
  opts: { onStart?: () => void; onEnd?: () => void; onError?: (message: string) => void } = {}
): { lang: string; matchedVoice: boolean } {
  if (!hasTts()) {
    opts.onError?.('Text-to-speech is not supported in this browser.');
    return { lang: preferredLang, matchedVoice: false };
  }
  stopSpeaking();
  const session = speechSession;
  const lang = detectSpeechLang(text, preferredLang);
  const chunks = splitSpeechChunks(text);
  if (!chunks.length) {
    opts.onEnd?.();
    return { lang, matchedVoice: true };
  }

  const voice = pickVoice(lang);
  opts.onStart?.();

  let index = 0;
  const speakNext = () => {
    if (session !== speechSession) return;
    if (index >= chunks.length) {
      opts.onEnd?.();
      return;
    }
    const utt = new SpeechSynthesisUtterance(chunks[index++]);
    utt.lang = voice?.lang || lang;
    if (voice) utt.voice = voice;
    utt.rate = 1;
    utt.onend = () => speakNext();
    utt.onerror = (e) => {
      if (session !== speechSession) return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      opts.onError?.(`Could not play speech (${e.error || 'audio error'}).`);
      opts.onEnd?.();
    };
    window.speechSynthesis.speak(utt);
  };

  speakNext();
  return { lang, matchedVoice: Boolean(voice) || lang.startsWith('en') };
}

// ---------------------------------------------------------------------------
// Speech-to-Text (STT): Browser SpeechRecognition + Groq Whisper fallback
// ---------------------------------------------------------------------------
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: any) => void) | null;
  onerror: ((e: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function hasBrowserStt(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function hasMediaRecorder(): boolean {
  return typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

export interface SttController {
  stop: () => void;
  cancel: () => void;
  engine: 'browser' | 'whisper';
}

export interface SttCallbacks {
  onInterim?: (text: string) => void;
  onTranscribing?: () => void;
  onResult: (text: string) => void;
  onError: (message: string) => void;
  onEnd?: () => void;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(stripDataUrl(String(reader.result)));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

function preferredRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported?.(m)) return m;
  }
  return '';
}

/** Records via microphone and transcribes using Groq Whisper (/api/audio/transcribe). Works in all browsers. */
export async function startWhisperStt(langCode: string, cb: SttCallbacks): Promise<SttController> {
  if (!hasMediaRecorder()) {
    throw new Error('Microphone recording is not available in this browser.');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err: any) {
    throw new Error(
      err?.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow microphone permission in your browser and try again.'
        : 'Could not access your microphone.'
    );
  }

  const mimeType = preferredRecorderMime();
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks: BlobPart[] = [];
  let cancelled = false;

  const cleanupStream = () => stream.getTracks().forEach((t) => t.stop());

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  recorder.onstop = async () => {
    cleanupStream();
    if (cancelled) {
      cb.onEnd?.();
      return;
    }
    const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
    if (blob.size < 200) {
      cb.onError('No audio was captured. Try speaking a bit longer.');
      cb.onEnd?.();
      return;
    }
    cb.onTranscribing?.();
    try {
      const base64 = await blobToBase64(blob);
      const res = await api.transcribeAudio(base64, blob.type || 'audio/webm', langCode);
      if (cancelled) return;
      if (res.text) cb.onResult(res.text);
      else cb.onError('Could not hear any clear speech. Please try again.');
    } catch (err: any) {
      if (!cancelled) cb.onError(err?.message || 'Speech transcription failed.');
    } finally {
      cb.onEnd?.();
    }
  };

  recorder.start();

  return {
    engine: 'whisper',
    stop: () => {
      if (recorder.state === 'recording') recorder.stop();
    },
    cancel: () => {
      cancelled = true;
      if (recorder.state === 'recording') recorder.stop();
      else cleanupStream();
    },
  };
}

/**
 * Starts multilingual Speech-to-Text:
 *  - Uses zero-quota Browser SpeechRecognition when a specific language is selected and supported.
 *  - Uses Groq Whisper (all browsers, best auto-language detection) when language is "auto"
 *    or if Browser SpeechRecognition is unavailable.
 */
export async function startStt(langCode: string, cb: SttCallbacks): Promise<SttController> {
  const Ctor = getSpeechRecognitionCtor();
  // Auto-detect works far better on Groq Whisper; explicit language can use free unlimited browser STT.
  if (Ctor && langCode !== 'auto') {
    const rec = new Ctor();
    rec.lang = langCode;
    rec.continuous = false;
    rec.interimResults = true;

    let finalText = '';
    let cancelled = false;
    let emitted = false;

    rec.onresult = (e: any) => {
      if (cancelled) return;
      let interim = '';
      let finalBuf = '';
      for (let i = 0; i < e.results.length; i++) {
        const piece = e.results[i][0]?.transcript || '';
        if (e.results[i].isFinal) finalBuf += piece;
        else interim += piece;
      }
      finalText = finalBuf.trim();
      cb.onInterim?.((finalBuf + interim).trim());
    };

    rec.onerror = (e: any) => {
      if (cancelled) return;
      if (e.error === 'aborted') return;
      if (e.error === 'no-speech') {
        cb.onError('No speech detected. Try again.');
      } else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        cb.onError('Microphone access was blocked. Allow microphone permission in your browser.');
      } else {
        cb.onError(`Voice recognition error (${e.error}).`);
      }
    };

    rec.onend = () => {
      if (!cancelled && finalText && !emitted) {
        emitted = true;
        cb.onResult(finalText);
      }
      cb.onEnd?.();
    };

    rec.start();
    return {
      engine: 'browser',
      stop: () => {
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      },
      cancel: () => {
        cancelled = true;
        try {
          rec.abort();
        } catch {
          /* ignore */
        }
      },
    };
  }

  return startWhisperStt(langCode, cb);
}
