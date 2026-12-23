/**
 * Multilingual voice engine:
 *   - TTS (Text-to-Speech): browser window.speechSynthesis (100% free & unlimited, sentence-chunked,
 *     with per-utterance double-fire guard).
 *   - STT (Speech-to-Text): browser SpeechRecognition for explicit English locales (zero quota),
 *     or 16 kHz mono WAV + silence auto-stop (VAD) -> /api/audio/transcribe (Gemini native audio, works in every
 *     browser and returns the detected spoken language!).
 */
import { detectScriptLang, detectSpeechLang, matchLanguageName } from './languages.ts';
import { api } from './api.ts';
import { stripDataUrl } from './formatters.ts';

// ---------------------------------------------------------------------------
// Text-to-Speech (TTS): Gemini Native TTS (natural human-like) + Browser fallback
// ---------------------------------------------------------------------------
export interface TtsVoiceOption {
  id: string;
  label: string;
  group: 'Natural (Gemini)' | 'Local (Unlimited)';
}

export const TTS_VOICES: TtsVoiceOption[] = [
  { id: 'Kore', label: 'Kore · Female (Warm)', group: 'Natural (Gemini)' },
  { id: 'Aoede', label: 'Aoede · Female (Soft)', group: 'Natural (Gemini)' },
  { id: 'Zephyr', label: 'Zephyr · Female (Bright)', group: 'Natural (Gemini)' },
  { id: 'Leda', label: 'Leda · Female (Clear)', group: 'Natural (Gemini)' },
  { id: 'Puck', label: 'Puck · Male (Friendly)', group: 'Natural (Gemini)' },
  { id: 'Charon', label: 'Charon · Male (Deep)', group: 'Natural (Gemini)' },
  { id: 'Fenrir', label: 'Fenrir · Male (Strong)', group: 'Natural (Gemini)' },
  { id: 'Orus', label: 'Orus · Male (Calm)', group: 'Natural (Gemini)' },
  { id: 'browser', label: 'Browser voice (Free)', group: 'Local (Unlimited)' },
];

export const TTS_RATES = [0.85, 1, 1.25, 1.5] as const;

let speechSession = 0;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activeBufferSource: AudioBufferSourceNode | null = null;
let activeTtsAbort: AbortController | null = null;
let sharedAudioCtx: AudioContext | null = null;

// Client-side LRU cache + in-flight deduplication so clicking "Explain" plays instantly
// once an answer's audio has been prefetched in the background.
const TTS_BLOB_CACHE_MAX = 16;
const ttsBlobCache = new Map<string, Blob>();
const ttsInFlight = new Map<string, Promise<Blob>>();

function ttsKey(text: string, voice: string, romanized: boolean, language: string, explain: boolean): string {
  return `${voice}|${romanized ? '1' : '0'}|${explain ? '1' : '0'}|${language || 'auto'}|${stripMarkdownForSpeech(text).slice(0, 1800)}`;
}

function cacheBlobGet(key: string): Blob | undefined {
  const hit = ttsBlobCache.get(key);
  if (!hit) return undefined;
  ttsBlobCache.delete(key);
  ttsBlobCache.set(key, hit);
  return hit;
}

function cacheBlobSet(key: string, blob: Blob) {
  if (ttsBlobCache.has(key)) ttsBlobCache.delete(key);
  else if (ttsBlobCache.size >= TTS_BLOB_CACHE_MAX) {
    const oldest = ttsBlobCache.keys().next().value;
    if (oldest !== undefined) ttsBlobCache.delete(oldest);
  }
  ttsBlobCache.set(key, blob);
}

/**
 * Fetches (or reuses cached / in-flight) Gemini TTS WAV audio for a message.
 * Deduplicates simultaneous prefetch + click requests so we never call the server twice.
 */
function fetchOrReuseTtsBlob(
  text: string,
  voice: string,
  romanized: boolean,
  language: string,
  explain: boolean,
  signal?: AbortSignal
): Promise<Blob> {
  const key = ttsKey(text, voice, romanized, language, explain);
  const cached = cacheBlobGet(key);
  if (cached) return Promise.resolve(cached);

  const existing = ttsInFlight.get(key);
  if (existing) return existing;

  const p = api
    .synthesizeSpeech(text, voice, romanized, signal, { language, explain })
    .then((blob) => {
      cacheBlobSet(key, blob);
      return blob;
    })
    .finally(() => {
      ttsInFlight.delete(key);
    });
  ttsInFlight.set(key, p);
  return p;
}

/**
 * Silently pre-generates Gemini TTS audio in the background right after an answer arrives,
 * so clicking "Explain" starts speaking almost instantaneously.
 */
export function prefetchSpeech(
  text: string,
  opts: { voice?: string; romanized?: boolean; language?: string; explain?: boolean } = {}
): void {
  const voice = opts.voice || 'Kore';
  if (voice === 'browser') return;
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return;
  const romanized = Boolean(opts.romanized);
  const language = opts.language || 'auto';
  const explain = opts.explain === true;
  // Intentionally no AbortSignal so switching focus doesn't cancel background prefetch.
  void fetchOrReuseTtsBlob(text, voice, romanized, language, explain).catch(() => {
    /* best-effort prefetch: click handler will retry or fall back gracefully */
  });
}

/** Call inside a user click gesture so async Gemini WAV audio is never blocked by autoplay policies. */
export function unlockAudio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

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
  // Prefer Microsoft/Google natural online voices over older robotic OS voices.
  const isNatural = (v: SpeechSynthesisVoice) => /natural|neural|google/i.test(v.name);
  const pool = [
    ...voices.filter((v) => v.lang.toLowerCase() === want),
    ...voices.filter((v) => v.lang.toLowerCase().startsWith(`${base}-`)),
    ...voices.filter((v) => v.lang.toLowerCase() === base),
  ];
  return pool.find(isNatural) || pool[0] || undefined;
}

export function stopSpeaking() {
  speechSession++;
  if (activeTtsAbort) {
    activeTtsAbort.abort();
    activeTtsAbort = null;
  }
  if (activeBufferSource) {
    try {
      activeBufferSource.onended = null;
      activeBufferSource.stop();
      activeBufferSource.disconnect();
    } catch {
      /* ignore */
    }
    activeBufferSource = null;
  }
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.src = '';
    } catch {
      /* ignore */
    }
    activeAudio = null;
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
  if (hasTts()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

export interface SpeakOptions {
  voice?: string; // Gemini voice name or "browser"
  rate?: number;
  romanized?: boolean;
  /** Target language prompt name (e.g. "English", "Telugu (తెలుగు)"). */
  language?: string;
  /** When true, ask Gemini to rewrite the answer as a spoken explanation in `language`. */
  explain?: boolean;
  onLoading?: () => void;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

function speakWithBrowser(text: string, preferredLang: string, rate: number, session: number, opts: SpeakOptions): { lang: string; matchedVoice: boolean } {
  if (!hasTts()) {
    opts.onError?.('Text-to-speech is not supported in this browser.');
    opts.onEnd?.();
    return { lang: preferredLang, matchedVoice: false };
  }
  const wasBusy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
  const lang = detectSpeechLang(text, preferredLang);
  const chunks = splitSpeechChunks(text);
  if (!chunks.length) {
    opts.onEnd?.();
    return { lang, matchedVoice: true };
  }
  const voice = pickVoice(lang);
  opts.onStart?.();

  let index = 0;
  let ended = false;
  const finish = () => {
    if (ended || session !== speechSession) return;
    ended = true;
    opts.onEnd?.();
  };

  const speakNext = () => {
    if (ended || session !== speechSession) return;
    if (index >= chunks.length) {
      finish();
      return;
    }
    const utt = new SpeechSynthesisUtterance(chunks[index++]);
    utt.lang = voice?.lang || lang;
    if (voice) utt.voice = voice;
    utt.rate = rate;
    let advanced = false;
    const advance = () => {
      if (advanced || session !== speechSession) return;
      advanced = true;
      speakNext();
    };
    utt.onend = advance;
    utt.onerror = (e) => {
      if (advanced || session !== speechSession) return;
      advanced = true;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      opts.onError?.(`Could not play speech (${e.error || 'audio error'}).`);
      finish();
    };
    window.speechSynthesis.speak(utt);
  };

  if (wasBusy) setTimeout(speakNext, 40);
  else speakNext();
  return { lang, matchedVoice: Boolean(voice) || lang.startsWith('en') };
}

/**
 * Plays natural speech via Gemini Native TTS (`voice` = "Kore", "Puck", etc.), automatically falling
 * back to browser `speechSynthesis` if Gemini is unavailable or if `voice` === "browser".
 */
export function speakText(text: string, preferredLang: string, opts: SpeakOptions = {}): { lang: string; matchedVoice: boolean } {
  stopSpeaking();
  const session = speechSession;
  const voice = opts.voice || 'Kore';
  const rate = opts.rate || 1;
  const lang = detectSpeechLang(text, preferredLang);

  if (voice === 'browser') {
    return speakWithBrowser(text, preferredLang, rate, session, opts);
  }

  const key = ttsKey(text, voice, Boolean(opts.romanized), opts.language || 'auto', opts.explain === true);
  const hasCached = Boolean(cacheBlobGet(key));
  const hasInFlight = ttsInFlight.has(key);
  // If audio is already prefetched, avoid aborting it; only pass AbortSignal when starting a fresh call.
  const controller = !hasCached && !hasInFlight ? new AbortController() : null;
  activeTtsAbort = controller;
  // Unlock shared AudioContext immediately within the current user gesture.
  const ctx = unlockAudio();
  if (!hasCached) opts.onLoading?.();

  const playWithHtmlAudio = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    activeAudioUrl = url;
    const audio = new Audio(url);
    audio.volume = 1;
    audio.playbackRate = rate;
    activeAudio = audio;
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      if (activeAudio === audio) activeAudio = null;
      if (activeAudioUrl === url) {
        URL.revokeObjectURL(url);
        activeAudioUrl = null;
      }
      if (session === speechSession) opts.onEnd?.();
    };
    audio.onplay = () => {
      if (session === speechSession) opts.onStart?.();
    };
    audio.onended = cleanup;
    audio.onerror = () => {
      if (done || session !== speechSession) return;
      done = true;
      opts.onError?.('Could not decode audio in browser — using browser voice.');
      speakWithBrowser(text, preferredLang, rate, session, opts);
    };
    audio.play().catch((err: any) => {
      if (done || session !== speechSession) return;
      done = true;
      opts.onError?.(`Audio playback blocked (${err?.name || 'autoplay'}). Click Listen to play.`);
      opts.onEnd?.();
    });
  };

  fetchOrReuseTtsBlob(text, voice, Boolean(opts.romanized), opts.language || 'auto', opts.explain === true, controller?.signal)
    .then(async (blob) => {
      if (session !== speechSession) return;
      activeTtsAbort = null;
      if (ctx) {
        try {
          if (ctx.state === 'suspended') await ctx.resume();
          const arrayBuf = await blob.arrayBuffer();
          if (session !== speechSession) return;
          const decoded = await ctx.decodeAudioData(arrayBuf);
          if (session !== speechSession) return;
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.playbackRate.value = rate;
          src.connect(ctx.destination);
          activeBufferSource = src;
          src.onended = () => {
            if (activeBufferSource === src) activeBufferSource = null;
            if (session === speechSession) opts.onEnd?.();
          };
          opts.onStart?.();
          src.start(0);
          return;
        } catch {
          // Fall back to HTMLAudioElement if WebAudio decode fails.
          if (session !== speechSession) return;
        }
      }
      playWithHtmlAudio(blob);
    })
    .catch((err: any) => {
      if (err?.name === 'AbortError' || session !== speechSession) return;
      activeTtsAbort = null;
      const fallbackText = typeof err?.spokenText === 'string' && err.spokenText ? err.spokenText : text;
      opts.onError?.(
        err?.code === 'RATE_LIMIT' || err?.code === 'NO_API_KEY'
          ? 'Using browser voice (Gemini TTS limit/key unavailable).'
          : err?.code === 'TTS_TIMEOUT'
          ? 'Gemini voice was slow — explaining with browser voice.'
          : `Gemini voice unavailable (${err?.message || 'error'}) — using browser voice.`
      );
      speakWithBrowser(fallbackText, preferredLang, rate, session, opts);
    });

  return { lang, matchedVoice: true };
}

// ---------------------------------------------------------------------------
// Speech-to-Text (STT): Browser SpeechRecognition + Gemini native audio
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
  engine: 'browser' | 'gemini';
}

export interface SttCallbacks {
  onInterim?: (text: string) => void;
  onTranscribing?: () => void;
  /** Normalized microphone volume (0-1) while recording for Gemini STT. */
  onLevel?: (level: number) => void;
  /** `detectedLang` is the matched BCP-47 code (e.g. "te-IN") when Gemini auto-detects the language. */
  onResult: (text: string, detectedLang?: string, confidence?: 'high' | 'low') => void;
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

/** Downsamples float32 PCM samples to 16 kHz mono 16-bit PCM WAV for crisp STT accuracy. */
function encodeWav16k(chunks: Float32Array[], inputSampleRate: number): Blob {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  const targetRate = 16000;
  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(merged.length / ratio));
  const buffer = new ArrayBuffer(44 + outLen * 2);
  const view = new DataView(buffer);
  const writeStr = (pos: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(pos + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + outLen * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, outLen * 2, true);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(merged.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += merged[j];
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Records clean 16 kHz mono WAV audio (echo cancellation, noise suppression, auto gain control,
 * silence-detection auto-stop) and transcribes via Gemini native audio (/api/audio/transcribe).
 * Works in all browsers and returns the detected spoken language.
 */
export async function startGeminiStt(langCode: string, cb: SttCallbacks, documentId?: string, romanized?: boolean): Promise<SttController> {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone recording is not available in this browser.');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (err: any) {
    throw new Error(
      err?.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow microphone permission in your browser and try again.'
        : 'Could not access your microphone.'
    );
  }

  let cancelled = false;
  let stopped = false;
  let heardSpeech = false;
  let silenceMs = 0;
  const startedAt = Date.now();
  const SPEECH_THRESHOLD = 0.015;
  const SILENCE_STOP_MS = 1000;
  const pcmChunks: Float32Array[] = [];

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  let audioCtx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let handledFinish = false;

  const finishRecording = async (captureRate: number) => {
    if (handledFinish) return;
    handledFinish = true;
    if (maxTimer) (clearTimeout(maxTimer), (maxTimer = null));
    try { processor?.disconnect(); } catch { /* ignore */ }
    try { source?.disconnect(); } catch { /* ignore */ }
    stream.getTracks().forEach((t) => t.stop());
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    cb.onLevel?.(0);
    if (cancelled) {
      cb.onEnd?.();
      return;
    }
    if (!heardSpeech || pcmChunks.length === 0) {
      cb.onError('No speech detected. Check that your microphone is not muted and speak clearly.');
      cb.onEnd?.();
      return;
    }
    const wavBlob = encodeWav16k(pcmChunks, captureRate);
    // Require at least ~0.35s of audio (~11 KB at 16 kHz mono 16-bit PCM).
    if (wavBlob.size < 11_000) {
      cb.onError('Recording was too short. Please speak a full phrase and try again.');
      cb.onEnd?.();
      return;
    }
    cb.onTranscribing?.();
    try {
      const base64 = await blobToBase64(wavBlob);
      const res = await api.transcribeAudio(base64, 'audio/wav', langCode, documentId, romanized);
      if (cancelled) return;
      const cleanText = String(res.text || '').trim();
      if (cleanText && /[\p{L}\p{N}]/u.test(cleanText)) {
        const scriptLang = detectScriptLang(cleanText);
        const apiLang = matchLanguageName(res.language)?.code;
        const detected = scriptLang || apiLang;
        cb.onResult(cleanText, detected, res.confidence);
      } else {
        cb.onError('Could not hear any clear speech. Speak closer to the microphone and try again.');
      }
    } catch (err: any) {
      if (!cancelled) cb.onError(err?.message || 'Speech transcription failed.');
    } finally {
      cb.onEnd?.();
    }
  };

  if (AudioCtx) {
    try {
      audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const captureRate = audioCtx.sampleRate;
      source = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(2048, 1, 1);
      // Connect through a zero-gain node so audio isn't echoed back to speakers.
      const mute = audioCtx.createGain();
      mute.gain.value = 0;

      const safeStop = () => {
        if (stopped) return;
        stopped = true;
        void finishRecording(captureRate);
      };

      processor.onaudioprocess = (e) => {
        if (cancelled || stopped) return;
        const data = e.inputBuffer.getChannelData(0);
        pcmChunks.push(new Float32Array(data));
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) sumSq += data[i] * data[i];
        const rms = Math.sqrt(sumSq / data.length);
        cb.onLevel?.(Math.min(1, rms * 10));
        const chunkMs = (data.length / captureRate) * 1000;
        if (rms > SPEECH_THRESHOLD) {
          heardSpeech = true;
          silenceMs = 0;
        } else if (heardSpeech) {
          silenceMs += chunkMs;
          if (silenceMs >= SILENCE_STOP_MS) safeStop();
        } else if (Date.now() - startedAt > 15_000) {
          safeStop();
        }
      };

      source.connect(processor);
      processor.connect(mute);
      mute.connect(audioCtx.destination);
      maxTimer = setTimeout(safeStop, 30_000);

      return {
        engine: 'gemini',
        stop: safeStop,
        cancel: () => {
          cancelled = true;
          safeStop();
        },
      };
    } catch {
      try { audioCtx?.close(); } catch { /* ignore */ }
      audioCtx = null;
    }
  }

  // Fallback for browsers without AudioContext: plain MediaRecorder.
  if (!hasMediaRecorder()) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('Microphone recording is not available in this browser.');
  }
  const mimeType = preferredRecorderMime();
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  const safeStop = () => {
    if (stopped) return;
    stopped = true;
    if (maxTimer) (clearTimeout(maxTimer), (maxTimer = null));
    if (recorder.state === 'recording') recorder.stop();
    else stream.getTracks().forEach((t) => t.stop());
  };
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    if (cancelled) {
      cb.onEnd?.();
      return;
    }
    const cleanMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
    const blob = new Blob(chunks, { type: cleanMime });
    cb.onTranscribing?.();
    try {
      const base64 = await blobToBase64(blob);
      const res = await api.transcribeAudio(base64, cleanMime, langCode, documentId, romanized);
      if (cancelled) return;
      const cleanText = String(res.text || '').trim();
      if (cleanText && /[\p{L}\p{N}]/u.test(cleanText)) {
        cb.onResult(cleanText, detectScriptLang(cleanText) || matchLanguageName(res.language)?.code, res.confidence);
      } else {
        cb.onError('Could not hear any clear speech. Please try again.');
      }
    } catch (err: any) {
      if (!cancelled) cb.onError(err?.message || 'Speech transcription failed.');
    } finally {
      cb.onEnd?.();
    }
  };
  maxTimer = setTimeout(safeStop, 30_000);
  recorder.start(250);
  return {
    engine: 'gemini',
    stop: safeStop,
    cancel: () => {
      cancelled = true;
      safeStop();
    },
  };
}

/**
 * Starts multilingual Speech-to-Text:
 *  - Uses zero-quota Browser SpeechRecognition when an explicit English locale is selected and supported.
 *  - Uses Gemini native audio (clean 16 kHz WAV, best auto-language detection + Tenglish/Hinglish + silence auto-stop)
 *    for Auto-detect, Romanized modes, non-English languages, or unsupported browsers.
 */
export async function startStt(langCode: string, cb: SttCallbacks, documentId?: string, romanized?: boolean): Promise<SttController> {
  const Ctor = getSpeechRecognitionCtor();
  // Browser SpeechRecognition only outputs native scripts (e.g. తెలుగు), so route Romanized (Tenglish/Hinglish)
  // and Auto-detect requests through Gemini native audio STT instead.
  const isRomanOption = langCode === 'te-roman' || langCode === 'hi-roman';
  const needsGemini = langCode === 'auto' || isRomanOption || (Boolean(romanized) && !langCode.startsWith('en-'));
  if (Ctor && !needsGemini) {
    const rec = new Ctor();
    rec.lang = langCode;
    rec.continuous = false;
    rec.interimResults = true;

    let finalText = '';
    let latestInterim = '';
    let cancelled = false;
    let emitted = false;
    let ended = false;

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
      latestInterim = (finalBuf + interim).trim();
      cb.onInterim?.(latestInterim);
    };

    let fallingBack = false;
    let fallbackCtrl: SttController | null = null;

    rec.onerror = (e: any) => {
      if (cancelled || fallingBack) return;
      if (e.error === 'aborted') return;
      if (e.error === 'language-not-supported' && hasMediaRecorder()) {
        // Automatically switch to Gemini native audio when the browser doesn't support the chosen language.
        fallingBack = true;
        try { rec.abort(); } catch { /* ignore */ }
        startGeminiStt(langCode, cb, documentId, romanized)
          .then((ctrl) => {
            if (cancelled) ctrl.cancel();
            else fallbackCtrl = ctrl;
          })
          .catch((err: any) => {
            cb.onError(err?.message || 'Voice recognition failed.');
            cb.onEnd?.();
          });
        return;
      }
      if (e.error === 'no-speech') {
        cb.onError('No speech detected. Try again.');
      } else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        cb.onError('Microphone access was blocked. Allow microphone permission in your browser.');
      } else {
        cb.onError(`Voice recognition error (${e.error}).`);
      }
    };

    rec.onend = () => {
      if (ended || fallingBack) return;
      ended = true;
      const text = (finalText || latestInterim).trim();
      if (!cancelled && text && !emitted) {
        emitted = true;
        cb.onResult(text, detectScriptLang(text) || langCode);
      }
      cb.onEnd?.();
    };

    rec.start();
    return {
      engine: 'browser',
      stop: () => {
        if (fallbackCtrl) {
          fallbackCtrl.stop();
          return;
        }
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      },
      cancel: () => {
        cancelled = true;
        if (fallbackCtrl) {
          fallbackCtrl.cancel();
          return;
        }
        try {
          rec.abort();
        } catch {
          /* ignore */
        }
      },
    };
  }

  return startGeminiStt(langCode, cb, documentId, romanized);
}
