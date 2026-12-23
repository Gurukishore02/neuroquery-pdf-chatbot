/**
 * Multilingual voice engine:
 *   - TTS (Text-to-Speech): browser window.speechSynthesis (100% free & unlimited, sentence-chunked,
 *     with per-utterance double-fire guard).
 *   - STT (Speech-to-Text): browser SpeechRecognition when supported for a selected language (zero quota),
 *     or MediaRecorder + silence auto-stop (VAD) -> /api/audio/transcribe (Groq Whisper, works in every browser
 *     and returns the detected spoken language!).
 */
import { detectScriptLang, detectSpeechLang, matchWhisperLanguage } from './languages.ts';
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
  const wasBusy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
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
    utt.rate = 1;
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

  // Chromium can glitch or double-fire if speak() runs synchronously right after cancel().
  if (wasBusy) setTimeout(speakNext, 40);
  else speakNext();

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
  /** `detectedLang` is the matched BCP-47 code (e.g. "te-IN") when Whisper auto-detects the language. */
  onResult: (text: string, detectedLang?: string) => void;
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

/**
 * Records via microphone (with automatic silence-detection stop) and transcribes via Groq Whisper
 * (/api/audio/transcribe). Works in all browsers and returns the detected spoken language.
 */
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
  let stopped = false;

  // Optional silence-detection (VAD) so auto-detect / Voice Mode stops automatically when you finish speaking.
  let audioCtx: AudioContext | null = null;
  let vadTimer: ReturnType<typeof setInterval> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const stopVad = () => {
    if (vadTimer) (clearInterval(vadTimer), (vadTimer = null));
    if (maxTimer) (clearTimeout(maxTimer), (maxTimer = null));
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
  };

  const cleanupStream = () => {
    stopVad();
    stream.getTracks().forEach((t) => t.stop());
  };

  const safeStop = () => {
    if (stopped) return;
    stopped = true;
    stopVad();
    if (recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        cleanupStream();
      }
    } else {
      cleanupStream();
    }
  };

  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioCtx) {
      audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      let heardSpeech = false;
      let silenceMs = 0;
      let ambientSum = 0;
      let ambientSamples = 0;
      const startedAt = Date.now();
      const MIN_SPEECH_THRESHOLD = 0.012;
      const SILENCE_STOP_MS = 1800;

      vadTimer = setInterval(() => {
        if (cancelled || stopped || recorder.state !== 'recording') return;
        analyser.getByteTimeDomainData(buf);
        let sumSq = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / buf.length);
        // Calibrate ambient noise floor over the first ~450 ms so quiet laptop mics work reliably.
        if (ambientSamples < 3) {
          ambientSum += rms;
          ambientSamples++;
          return;
        }
        const noiseFloor = ambientSum / ambientSamples;
        const threshold = Math.max(MIN_SPEECH_THRESHOLD, Math.min(0.05, noiseFloor * 2.5));
        if (rms > threshold) {
          heardSpeech = true;
          silenceMs = 0;
        } else if (heardSpeech) {
          silenceMs += 150;
          if (silenceMs >= SILENCE_STOP_MS) safeStop();
        } else if (Date.now() - startedAt > 12_000) {
          safeStop();
        }
      }, 150);
    }
  } catch {
    /* VAD unavailable: manual Stop button still works */
  }

  maxTimer = setTimeout(safeStop, 30_000);

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let handledStop = false;
  recorder.onstop = async () => {
    if (handledStop) return;
    handledStop = true;
    cleanupStream();
    if (cancelled) {
      cb.onEnd?.();
      return;
    }
    const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
    if (blob.size < 400) {
      cb.onError('No audio was captured. Try speaking a bit closer to the microphone.');
      cb.onEnd?.();
      return;
    }
    cb.onTranscribing?.();
    try {
      const base64 = await blobToBase64(blob);
      const res = await api.transcribeAudio(base64, blob.type || 'audio/webm', langCode);
      if (cancelled) return;
      if (res.text) {
        // Trust actual Unicode script in the transcript first (e.g. Telugu/Hindi/Tamil), then Whisper's metadata.
        const scriptLang = detectScriptLang(res.text);
        const whisperLang = matchWhisperLanguage(res.language)?.code;
        const detected = scriptLang || whisperLang;
        cb.onResult(res.text, detected);
      } else {
        cb.onError('Could not hear any clear speech. Please try again.');
      }
    } catch (err: any) {
      if (!cancelled) cb.onError(err?.message || 'Speech transcription failed.');
    } finally {
      cb.onEnd?.();
    }
  };

  // Use a 250 ms timeslice so short utterances always flush audio chunks before stop.
  recorder.start(250);

  return {
    engine: 'whisper',
    stop: safeStop,
    cancel: () => {
      cancelled = true;
      safeStop();
    },
  };
}

/**
 * Starts multilingual Speech-to-Text:
 *  - Uses zero-quota Browser SpeechRecognition when a specific language is selected and supported.
 *  - Uses Groq Whisper (all browsers, best auto-language detection + silence auto-stop) when language is "auto"
 *    or if Browser SpeechRecognition is unavailable.
 */
export async function startStt(langCode: string, cb: SttCallbacks): Promise<SttController> {
  const Ctor = getSpeechRecognitionCtor();
  if (Ctor && langCode !== 'auto') {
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
        // Automatically switch to Groq Whisper when the browser doesn't support the chosen language.
        fallingBack = true;
        try { rec.abort(); } catch { /* ignore */ }
        startWhisperStt(langCode, cb)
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

  return startWhisperStt(langCode, cb);
}
