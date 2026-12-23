/** Supported languages for multilingual STT, TTS, Voice Mode, and answer language. */
export interface VoiceLanguage {
  /** BCP-47 locale tag used by browser SpeechRecognition & speechSynthesis (or "auto"). */
  code: string;
  label: string;
  nativeLabel: string;
  /** Instruction passed to the LLM when explicitly selected (empty for auto). */
  promptName: string;
  /** Script matcher for automatic TTS voice selection when mode is "auto". */
  script?: RegExp;
}

export const VOICE_LANGUAGES: VoiceLanguage[] = [
  { code: 'auto', label: 'Auto-detect', nativeLabel: 'Auto', promptName: '' },
  { code: 'en-IN', label: 'English (India)', nativeLabel: 'English (IN)', promptName: 'English' },
  { code: 'en-US', label: 'English (US)', nativeLabel: 'English (US)', promptName: 'English' },
  {
    code: 'te-roman',
    label: 'Tenglish',
    nativeLabel: 'Telugu in English',
    promptName: 'Tenglish (Telugu language written in natural English/Latin letters, e.g. "Network core ante...")',
  },
  {
    code: 'hi-roman',
    label: 'Hinglish',
    nativeLabel: 'Hindi in English',
    promptName: 'Hinglish (Hindi language written in natural English/Latin letters)',
  },
  { code: 'te-IN', label: 'Telugu', nativeLabel: 'తెలుగు', promptName: 'Telugu (తెలుగు)', script: /[\u0C00-\u0C7F]/ },
  { code: 'hi-IN', label: 'Hindi', nativeLabel: 'हिन्दी', promptName: 'Hindi (हिन्दी)', script: /[\u0900-\u097F]/ },
  { code: 'ta-IN', label: 'Tamil', nativeLabel: 'தமிழ்', promptName: 'Tamil (தமிழ்)', script: /[\u0B80-\u0BFF]/ },
  { code: 'kn-IN', label: 'Kannada', nativeLabel: 'ಕನ್ನಡ', promptName: 'Kannada (ಕನ್ನಡ)', script: /[\u0C80-\u0CFF]/ },
  { code: 'ml-IN', label: 'Malayalam', nativeLabel: 'മലയാളം', promptName: 'Malayalam (മലയാളം)', script: /[\u0D00-\u0D7F]/ },
  { code: 'bn-IN', label: 'Bengali', nativeLabel: 'বাংলা', promptName: 'Bengali (বাংলা)', script: /[\u0980-\u09FF]/ },
  { code: 'mr-IN', label: 'Marathi', nativeLabel: 'मराठी', promptName: 'Marathi (मराठी)' },
  { code: 'gu-IN', label: 'Gujarati', nativeLabel: 'ગુજરાતી', promptName: 'Gujarati (ગુજરાતી)', script: /[\u0A80-\u0AFF]/ },
  { code: 'pa-IN', label: 'Punjabi', nativeLabel: 'ਪੰਜਾਬੀ', promptName: 'Punjabi (ਪੰਜਾਬੀ)', script: /[\u0A00-\u0A7F]/ },
  { code: 'ur-PK', label: 'Urdu', nativeLabel: 'اردو', promptName: 'Urdu (اردو)' },
  { code: 'es-ES', label: 'Spanish', nativeLabel: 'Español', promptName: 'Spanish (Español)' },
  { code: 'fr-FR', label: 'French', nativeLabel: 'Français', promptName: 'French (Français)' },
  { code: 'de-DE', label: 'German', nativeLabel: 'Deutsch', promptName: 'German (Deutsch)' },
  { code: 'pt-BR', label: 'Portuguese', nativeLabel: 'Português', promptName: 'Portuguese (Português)' },
  { code: 'ar-SA', label: 'Arabic', nativeLabel: 'العربية', promptName: 'Arabic (العربية)', script: /[\u0600-\u06FF]/ },
  { code: 'ja-JP', label: 'Japanese', nativeLabel: '日本語', promptName: 'Japanese (日本語)', script: /[\u3040-\u30FF]/ },
  { code: 'zh-CN', label: 'Chinese', nativeLabel: '中文', promptName: 'Chinese (中文)', script: /[\u4E00-\u9FFF]/ },
];

export function findVoiceLanguage(code: string): VoiceLanguage {
  return VOICE_LANGUAGES.find((l) => l.code === code) ?? VOICE_LANGUAGES[0];
}

/**
 * Matches a language name/code returned by Gemini STT (e.g. "telugu", "english", "te", "hi")
 * to our VoiceLanguage entry so answers and TTS match the detected spoken language.
 */
export function matchLanguageName(raw?: string): VoiceLanguage | undefined {
  if (!raw) return undefined;
  const norm = raw.trim().toLowerCase();
  if (!norm) return undefined;
  if (norm === 'en' || norm === 'english') return VOICE_LANGUAGES.find((l) => l.code === 'en-IN') ?? VOICE_LANGUAGES.find((l) => l.code === 'en-US');
  return VOICE_LANGUAGES.find((l) => {
    if (l.code === 'auto') return false;
    const base = l.code.split('-')[0].toLowerCase();
    return norm === base || norm === l.code.toLowerCase() || norm === l.label.toLowerCase() || l.label.toLowerCase().startsWith(`${norm} `);
  });
}

/** Returns a BCP-47 code ONLY when a distinctive non-Latin script appears in the text. */
export function detectScriptLang(text: string): string | undefined {
  for (const lang of VOICE_LANGUAGES) {
    if (lang.script && lang.script.test(text)) return lang.code;
  }
  return undefined;
}

/** Detects a BCP-47 locale from Unicode script runs inside text (used when voice language is "auto"). */
export function detectSpeechLang(text: string, preferred: string): string {
  if (preferred && preferred !== 'auto') {
    if (preferred === 'te-roman' || preferred === 'hi-roman') return 'en-IN';
    return preferred;
  }
  return detectScriptLang(text) ?? 'en-IN';
}
