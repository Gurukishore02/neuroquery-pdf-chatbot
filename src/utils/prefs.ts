const WEB_KEY = 'nq-web-search';
const VOICE_LANG_KEY = 'nq-voice-lang';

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
