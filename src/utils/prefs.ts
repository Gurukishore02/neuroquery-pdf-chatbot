const WEB_KEY = 'nq-web-search';
const VOICE_LANG_KEY = 'nq-voice-lang';
const ROMANIZED_KEY = 'nq-romanized';
const TTS_VOICE_KEY = 'nq-tts-voice';
const TTS_RATE_KEY = 'nq-tts-rate';
const AUTO_EXPLAIN_KEY = 'nq-auto-explain';

/** Whether answers should automatically be explained aloud after generation. Off by default. */
export function getAutoExplain(): boolean {
  return localStorage.getItem(AUTO_EXPLAIN_KEY) === 'on';
}

export function setAutoExplain(on: boolean) {
  localStorage.setItem(AUTO_EXPLAIN_KEY, on ? 'on' : 'off');
}

/** Whether answers should include live web search (on by default). */
export function getWebSearch(): boolean {
  return localStorage.getItem(WEB_KEY) !== 'off';
}

export function setWebSearch(on: boolean) {
  localStorage.setItem(WEB_KEY, on ? 'on' : 'off');
}

/** Selected BCP-47 language code (or "auto") for voice STT/TTS and answer language. */
export function getVoiceLang(): string {
  return localStorage.getItem(VOICE_LANG_KEY) || 'auto';
}

export function setVoiceLang(code: string) {
  localStorage.setItem(VOICE_LANG_KEY, code || 'auto');
}

/** Whether Telugu/Hindi/Indian-language voice & answers use English letters (Tenglish/Hinglish). On by default. */
export function getRomanized(): boolean {
  return localStorage.getItem(ROMANIZED_KEY) !== 'off';
}

export function setRomanized(on: boolean) {
  localStorage.setItem(ROMANIZED_KEY, on ? 'on' : 'off');
}

/** Selected TTS voice: a Gemini voice name ("Kore", "Puck", etc.) or "browser" for local speechSynthesis. */
export function getTtsVoice(): string {
  return localStorage.getItem(TTS_VOICE_KEY) || 'Kore';
}

export function setTtsVoice(voice: string) {
  localStorage.setItem(TTS_VOICE_KEY, voice || 'Kore');
}

/** Speech playback speed multiplier (0.85, 1, 1.25, 1.5). */
export function getTtsRate(): number {
  const n = Number(localStorage.getItem(TTS_RATE_KEY));
  return Number.isFinite(n) && n >= 0.7 && n <= 2 ? n : 1;
}

export function setTtsRate(rate: number) {
  localStorage.setItem(TTS_RATE_KEY, String(rate));
}
