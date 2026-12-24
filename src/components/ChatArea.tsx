import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  AudioLines,
  Check,
  Copy,
  FileQuestion,
  FileText,
  Globe,
  ImageIcon,
  Info,
  KeyRound,
  Languages,
  Lightbulb,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Scale,
  Sparkles,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AnswerFigure, ChatMessage, DocumentInfo, FigureBox, HealthStatus, WebFindings } from '../types.ts';
import { getAutoExplain, getRomanized, getTtsRate, getTtsVoice, getVoiceLang, getWebSearch, setAutoExplain, setRomanized, setTtsRate, setTtsVoice, setVoiceLang, setWebSearch } from '../utils/prefs.ts';
import { findVoiceLanguage, VOICE_LANGUAGES } from '../utils/languages.ts';
import { prefetchSpeech, speakText, startStt, stopSpeaking, TTS_RATES, TTS_VOICES, unlockAudio, type SttController } from '../utils/voice.ts';
import { MarkdownView } from './MarkdownView.tsx';
import { AccuracyPanel } from './AccuracyPanel.tsx';
import { displayName, safeHttpUrl } from '../utils/formatters.ts';
import { apiUrl } from '../utils/api.ts';

interface ChatAreaProps {
  doc: DocumentInfo | null;
  chatKey?: string | null;
  messages: ChatMessage[];
  isAsking: boolean;
  isBooting: boolean;
  health: HealthStatus | null;
  onAsk: (question: string, languageOverride?: string) => void;
  onRetry: (message: ChatMessage) => void;
  onStop: () => void;
  onCite: (page: number, excerpt?: string, box?: FigureBox) => void;
  onOpenLibrary: () => void;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  doc,
  chatKey,
  messages,
  isAsking,
  isBooting,
  health,
  onAsk,
  onRetry,
  onStop,
  onCite,
  onOpenLibrary,
}) => {
  const [input, setInput] = useState('');
  const [webOn, setWebOn] = useState(getWebSearch);
  const [voiceLang, setVoiceLangState] = useState(getVoiceLang);
  const [romanized, setRomanizedState] = useState(getRomanized);
  const [ttsVoice, setTtsVoiceState] = useState(getTtsVoice);
  const [ttsRate, setTtsRateState] = useState(getTtsRate);
  const [autoExplain, setAutoExplainState] = useState(getAutoExplain);
  const [voiceState, setVoiceState] = useState<'idle' | 'listening' | 'transcribing' | 'loading-tts' | 'speaking'>('idle');
  const [voiceEngine, setVoiceEngine] = useState<'browser' | 'gemini' | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [voiceMode, setVoiceMode] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [detectedLangLabel, setDetectedLangLabel] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sttRef = useRef<SttController | null>(null);
  const startingRef = useRef(false);
  const baseInputRef = useRef('');
  const detectedLangRef = useRef<string | undefined>(undefined);
  const voiceModeRef = useRef(false);
  const voiceLangRef = useRef(voiceLang);
  const romanizedRef = useRef(romanized);
  const ttsVoiceRef = useRef(ttsVoice);
  const ttsRateRef = useRef(ttsRate);
  const autoExplainRef = useRef(autoExplain);
  const wasAskingRef = useRef(false);
  const lastSpokenIdRef = useRef<string | null>(null);
  const onAskRef = useRef(onAsk);
  const docRef = useRef(doc);

  useEffect(() => {
    voiceModeRef.current = voiceMode;
  }, [voiceMode]);
  useEffect(() => {
    voiceLangRef.current = voiceLang;
  }, [voiceLang]);
  useEffect(() => {
    romanizedRef.current = romanized;
  }, [romanized]);
  useEffect(() => {
    ttsVoiceRef.current = ttsVoice;
  }, [ttsVoice]);
  useEffect(() => {
    ttsRateRef.current = ttsRate;
  }, [ttsRate]);
  useEffect(() => {
    autoExplainRef.current = autoExplain;
  }, [autoExplain]);
  useEffect(() => {
    onAskRef.current = onAsk;
  }, [onAsk]);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);

  const stopAllVoice = () => {
    startingRef.current = false;
    sttRef.current?.cancel();
    sttRef.current = null;
    stopSpeaking();
    setSpeakingMsgId(null);
    setVoiceState('idle');
    setVoiceEngine(null);
    setMicLevel(0);
  };

  // Stop voice cleanly on unmount.
  useEffect(() => () => stopAllVoice(), []);

  const changeVoiceLang = (code: string) => {
    if (voiceState === 'listening' || voiceState === 'transcribing') {
      stopAllVoice();
    }
    setVoiceLangState(code);
    setVoiceLang(code);
    detectedLangRef.current = undefined;
    setDetectedLangLabel(null);
    setVoiceNotice(null);
  };

  const toggleRomanized = () => {
    setRomanizedState((prev) => {
      const next = !prev;
      setRomanized(next);
      return next;
    });
  };

  const changeTtsVoice = (v: string) => {
    stopSpeaking();
    setSpeakingMsgId(null);
    setVoiceState((s) => (s === 'speaking' || s === 'loading-tts' ? 'idle' : s));
    setTtsVoiceState(v);
    setTtsVoice(v);
  };

  const changeTtsRate = (r: number) => {
    setTtsRateState(r);
    setTtsRate(r);
  };

  const previewTtsVoice = () => {
    unlockAudio();
    if (voiceState === 'speaking' || voiceState === 'loading-tts') {
      stopSpeaking();
      setSpeakingMsgId(null);
      setVoiceState('idle');
      return;
    }
    setVoiceNotice(null);
    const chosenCode = voiceLangRef.current;
    const isTeluguOrTenglish = chosenCode === 'te-roman' || chosenCode === 'te-IN';
    const sample = isTeluguOrTenglish && romanizedRef.current
      ? `Namaskaram! Nenu ${ttsVoiceRef.current === 'browser' ? 'browser' : ttsVoiceRef.current} voice. Ee voice bagundha?`
      : `Hello! This is the ${ttsVoiceRef.current === 'browser' ? 'browser' : ttsVoiceRef.current} voice for NeuroQuery.`;
    const previewRoman = isTeluguOrTenglish && romanizedRef.current;
    speakText(sample, previewRoman ? 'en-IN' : chosenCode, {
      voice: ttsVoiceRef.current,
      rate: ttsRateRef.current,
      romanized: previewRoman,
      onLoading: () => setVoiceState('loading-tts'),
      onStart: () => setVoiceState('speaking'),
      onEnd: () => setVoiceState('idle'),
      onError: (msg) => setVoiceNotice(msg),
    });
  };

  const toggleAutoExplain = () => {
    unlockAudio();
    setAutoExplainState((prev) => {
      const next = !prev;
      setAutoExplain(next);
      if (!next && (voiceState === 'speaking' || voiceState === 'loading-tts')) {
        stopSpeaking();
        setSpeakingMsgId(null);
        setVoiceState('idle');
      }
      return next;
    });
  };

  const resolveSpeechParams = (m: ChatMessage, langOverride?: string, explainMode = true) => {
    const fullText = [m.text, m.example ? `Example: ${m.example}` : ''].filter(Boolean).join('. ');
    const chosenCode = langOverride || voiceLangRef.current;
    const chosenLang = findVoiceLanguage(chosenCode);
    const isExplicitNonIndian = chosenCode !== 'auto' && !/^(te|hi|ta|kn|ml|bn|mr|gu|pa)(-|$)/.test(chosenCode);
    const ttsRomanized =
      chosenCode === 'te-roman' || chosenCode === 'hi-roman'
        ? true
        : isExplicitNonIndian
          ? false
          : romanizedRef.current;
    const preferred = romanizedRef.current && !/[\u0900-\u0DFF]/.test(fullText) && chosenCode === 'auto' ? 'en-IN' : chosenCode;
    return {
      fullText,
      preferred,
      ttsRomanized,
      language: chosenLang.promptName || 'auto',
      explain: explainMode && Boolean(chosenLang.promptName),
    };
  };

  const speakMessage = (m: ChatMessage, loopAfter = false, langOverride?: string, explainMode = true) => {
    if (speakingMsgId === m.id && !loopAfter) {
      stopSpeaking();
      setSpeakingMsgId(null);
      setVoiceState('idle');
      return;
    }
    unlockAudio();
    sttRef.current?.cancel();
    sttRef.current = null;
    setVoiceNotice(null);
    const { fullText, preferred, ttsRomanized, language, explain } = resolveSpeechParams(m, langOverride, explainMode);
    const { lang, matchedVoice } = speakText(fullText, preferred, {
      voice: ttsVoiceRef.current,
      rate: ttsRateRef.current,
      romanized: ttsRomanized,
      language,
      explain,
      onLoading: () => {
        setSpeakingMsgId(m.id);
        setVoiceState('loading-tts');
      },
      onStart: () => {
        setSpeakingMsgId(m.id);
        setVoiceState('speaking');
      },
      onEnd: () => {
        setSpeakingMsgId(null);
        setVoiceState('idle');
        if (loopAfter && voiceModeRef.current && docRef.current) {
          setTimeout(() => {
            if (voiceModeRef.current && docRef.current) void beginListening(true);
          }, 350);
        }
      },
      onError: (msg) => setVoiceNotice(msg),
    });
    if (ttsVoiceRef.current === 'browser' && !matchedVoice) {
      setVoiceNotice(`No ${findVoiceLanguage(lang).label} voice is installed on this device; using the default voice.`);
    }
  };

  const beginListening = async (autoSend = false) => {
    // Lock prevents double-clicks / async getUserMedia races from starting two recorders at once.
    if (!docRef.current || startingRef.current || sttRef.current) return;
    startingRef.current = true;
    stopSpeaking();
    setSpeakingMsgId(null);
    setVoiceNotice(null);
    baseInputRef.current = autoSend ? '' : input.trim();
    let gotResult = false;
    try {
      const ctrl = await startStt(
        voiceLangRef.current,
        {
          onInterim: (text) => {
            if (autoSend || voiceModeRef.current) return; // keep chat box clean during hands-free Voice Mode
            const base = baseInputRef.current;
            setInput(base ? `${base} ${text}` : text);
          },
          onTranscribing: () => {
            setMicLevel(0);
            setVoiceState('transcribing');
          },
          onLevel: (lvl) => setMicLevel(lvl),
          onResult: (text, detectedLang, confidence) => {
            if (gotResult) return;
            gotResult = true;
            const cleaned = text.trim();
            if (!cleaned) return;
            if (confidence === 'low') {
              setVoiceNotice('Audio clarity was low — please check the text or try speaking a bit closer to the mic.');
            }
            if (detectedLang && voiceLangRef.current === 'auto') {
              // Do NOT force an English override in auto-detect mode: if the user spoke romanized Telugu/Hindi
              // (Tenglish/Hinglish), keeping 'auto' lets the LLM reply in the exact language they used.
              const isEnglish = detectedLang.startsWith('en-');
              const effectiveOverride = isEnglish ? undefined : detectedLang;
              detectedLangRef.current = effectiveOverride;
              setDetectedLangLabel(findVoiceLanguage(detectedLang).nativeLabel);
              if (autoSend || voiceModeRef.current) {
                setInput('');
                onAskRef.current(cleaned, effectiveOverride);
              } else {
                const base = baseInputRef.current;
                setInput(base ? `${base} ${cleaned}` : cleaned);
                textareaRef.current?.focus();
              }
              return;
            }
            detectedLangRef.current = undefined;
            setDetectedLangLabel(null);
            if (autoSend || voiceModeRef.current) {
              setInput('');
              onAskRef.current(cleaned, detectedLang);
            } else {
              // Replace using snapshot taken before mic started (never append onto interim text!).
              const base = baseInputRef.current;
              setInput(base ? `${base} ${cleaned}` : cleaned);
              textareaRef.current?.focus();
            }
          },
          onError: (msg) => {
            setVoiceNotice(msg);
            if (voiceModeRef.current && !gotResult) {
              setVoiceMode(false);
            }
          },
          onEnd: () => {
            sttRef.current = null;
            startingRef.current = false;
            setVoiceEngine(null);
            setVoiceState((s) => (s === 'speaking' ? s : 'idle'));
          },
        },
        docRef.current?.id,
        romanizedRef.current
      );
      if (!startingRef.current) {
        // User stopped/cancelled while waiting for mic permission.
        ctrl.cancel();
        return;
      }
      sttRef.current = ctrl;
      setVoiceEngine(ctrl.engine);
      setVoiceState('listening');
    } catch (err: any) {
      startingRef.current = false;
      setVoiceNotice(err?.message || 'Could not start voice input.');
      setVoiceState('idle');
      setVoiceEngine(null);
      if (voiceModeRef.current) setVoiceMode(false);
    } finally {
      if (!sttRef.current) startingRef.current = false;
    }
  };

  const toggleMic = () => {
    unlockAudio();
    if (voiceState === 'listening') {
      sttRef.current?.stop();
      return;
    }
    if (voiceState === 'speaking' || voiceState === 'loading-tts') {
      stopSpeaking();
      setSpeakingMsgId(null);
      setVoiceState('idle');
      return;
    }
    if (voiceState === 'idle' && !isAsking && !startingRef.current) {
      void beginListening(voiceMode);
    }
  };

  const toggleVoiceMode = () => {
    unlockAudio();
    if (voiceMode) {
      setVoiceMode(false);
      stopAllVoice();
      return;
    }
    setVoiceMode(true);
    voiceModeRef.current = true;
    if (!isAsking && !startingRef.current) void beginListening(true);
  };

  // In Voice Mode (STS) or when Auto-explain is ON, automatically explain each new assistant answer aloud.
  // Otherwise, silently prefetch the voice explanation right away so clicking "Explain" plays instantly!
  useEffect(() => {
    const justFinished = wasAskingRef.current && !isAsking;
    wasAskingRef.current = isAsking;
    if (!justFinished) return;
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && !last.isError) {
      if (voiceMode || autoExplainRef.current) {
        if (last.id !== lastSpokenIdRef.current) {
          lastSpokenIdRef.current = last.id;
          speakMessage(last, voiceMode, detectedLangRef.current, true);
        }
      } else if (ttsVoiceRef.current !== 'browser') {
        const { fullText, ttsRomanized, language, explain } = resolveSpeechParams(last, detectedLangRef.current, true);
        prefetchSpeech(fullText, {
          voice: ttsVoiceRef.current,
          romanized: ttsRomanized,
          language,
          explain,
        });
      }
    } else if (last?.isError && voiceMode) {
      setVoiceMode(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAsking, messages, voiceMode]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages.length, isAsking]);

  // Auto-grow the composer.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  // Reset the draft, stop voice, and focus the composer when the document or active chat changes.
  useEffect(() => {
    setInput('');
    setVoiceMode(false);
    setVoiceNotice(null);
    stopAllVoice();
    if (doc && window.matchMedia('(pointer: fine)').matches) textareaRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, chatKey]);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = input.trim();
    if (!q || !doc || isAsking) return;
    const langOverride = detectedLangRef.current;
    detectedLangRef.current = undefined;
    setDetectedLangLabel(null);
    setInput('');
    onAsk(q, langOverride);
  };

  const missingKey = health?.reachable && !health.hasApiKey;
  const offline = health && !health.reachable;

  return (
    <div className=" flex h-full min-h-0 flex-col bg-white dark:bg-zinc-950">
      <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full max-w-3xl flex-col px-4 py-8 sm:px-8">
          {isBooting && messages.length === 0 ? (
            <BootSkeleton />
          ) : !doc ? (
            <NoDocument onOpenLibrary={onOpenLibrary} />
          ) : messages.length === 0 ? (
            <EmptyState doc={doc} onAsk={onAsk} disabled={isAsking} />
          ) : (
            <div className="space-y-8">
              {messages.map((m) =>
                m.role === 'user' ? (
                  <UserMessage key={m.id} message={m} />
                ) : (
                  <AssistantMessage
                    key={m.id}
                    message={m}
                    onCite={onCite}
                    onAsk={onAsk}
                    onRetry={onRetry}
                    onSpeak={(msg) => speakMessage(msg, false, undefined, true)}
                    isSpeaking={speakingMsgId === m.id}
                    isLoadingSpeech={speakingMsgId === m.id && voiceState === 'loading-tts'}
                    disabled={isAsking}
                  />
                )
              )}
              {isAsking && <Thinking web={webOn} hasFigures={!!doc?.figures?.length} />}
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="flex-shrink-0 px-4 pb-4 sm:px-8">
        <div className="mx-auto max-w-3xl">
          {(missingKey || offline) && (
            <div className="mb-2 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              {offline ? <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" /> : <KeyRound className="mt-0.5 h-4 w-4 flex-shrink-0" />}
              <p>
                {offline ? (
                  'Cannot reach the NeuroQuery server. Make sure it is running.'
                ) : (
                  <>
                    Answers need a Gemini API key. Add <code className="font-mono font-semibold">GEMINI_API_KEY</code> to{' '}
                    <code className="font-mono font-semibold">.env.local</code> and restart the server. You can still browse the PDF.
                  </>
                )}
              </p>
            </div>
          )}

          {(voiceState !== 'idle' || voiceMode) && (
            <div className="mb-2 flex items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
              <span
                className={`h-2 w-2 rounded-full ${
                  voiceState === 'listening'
                    ? 'animate-pulse bg-red-500'
                    : voiceState === 'speaking'
                    ? 'animate-pulse bg-emerald-500'
                    : voiceState === 'transcribing' || voiceState === 'loading-tts'
                    ? 'animate-pulse bg-amber-500'
                    : 'bg-zinc-400'
                }`}
              />
              <span className="flex-1 truncate">
                {voiceState === 'listening'
                  ? voiceEngine === 'gemini'
                    ? 'Auto-detect listening — speak in any language (stops on silence or click Stop)'
                    : `Listening (${findVoiceLanguage(voiceLang).nativeLabel})…`
                  : voiceState === 'transcribing'
                  ? 'Auto-detecting language & transcribing…'
                  : voiceState === 'loading-tts'
                  ? `Generating natural voice (${ttsVoice})…`
                  : voiceState === 'speaking'
                  ? `Speaking (${ttsVoice === 'browser' ? 'Browser' : ttsVoice}${detectedLangLabel ? ` · ${detectedLangLabel}` : ''})…`
                  : `Voice mode active${detectedLangLabel ? ` · ${detectedLangLabel}` : ''} — waiting for answer…`}
              </span>
              {voiceState === 'listening' && voiceEngine === 'gemini' && (
                <div className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700" aria-hidden title="Microphone level">
                  <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-100" style={{ width: `${Math.round(micLevel * 100)}%` }} />
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setVoiceMode(false);
                  stopAllVoice();
                }}
                className="font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Stop
              </button>
            </div>
          )}

          {voiceNotice && (
            <div className="mb-2 flex items-start gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
              <Info className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1">{voiceNotice}</span>
              <button type="button" onClick={() => setVoiceNotice(null)} className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200">
                Dismiss
              </button>
            </div>
          )}

          {/* Compact controls row: Web search, Language, Voice Mode (STS) */}
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setWebOn((v) => (setWebSearch(!v), !v))}
              aria-pressed={webOn}
              title={webOn ? 'Web search is on: answers compare the document with the internet' : 'Web search is off: answers use only the document'}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors ${
                webOn
                  ? 'border-zinc-300 bg-zinc-100 text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100'
                  : 'border-transparent text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800'
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              Web {webOn ? 'on' : 'off'}
            </button>

            <label
              className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-600 transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700"
              title="Language for voice input, read-aloud, and answers"
            >
              <Languages className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
              <select
                value={voiceLang}
                onChange={(e) => changeVoiceLang(e.target.value)}
                aria-label="Language"
                className="max-w-[130px] cursor-pointer bg-transparent text-xs font-medium text-zinc-700 focus:outline-none dark:bg-zinc-900 dark:text-zinc-200"
              >
                {VOICE_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.code === 'auto' ? 'Auto-detect' : `${l.label} (${l.nativeLabel})`}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={toggleRomanized}
              aria-pressed={romanized}
              title={
                romanized
                  ? 'English letters ON (Tenglish / Hinglish): Telugu/Hindi speech & answers appear in English letters with original meaning'
                  : 'English letters OFF: speech & answers use native script (e.g. తెలుగు / हिन्दी)'
              }
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-all ${
                romanized
                  ? 'border-blue-600 bg-gradient-to-r from-blue-600 to-cyan-500 text-white shadow-sm shadow-blue-600/25 dark:border-blue-400/60 dark:from-blue-500 dark:to-cyan-500'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-blue-900/35'
              }`}
            >
              <span>{romanized ? 'Tenglish (abc)' : 'Native script'}</span>
            </button>

            <label
              className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-600 transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700"
              title="Choose natural Gemini voice or local browser voice"
            >
              <Volume2 className="h-3.5 w-3.5 flex-shrink-0 text-zinc-400" />
              <select
                value={ttsVoice}
                onChange={(e) => changeTtsVoice(e.target.value)}
                aria-label="Voice"
                className="max-w-[132px] cursor-pointer bg-transparent text-xs font-medium text-zinc-700 focus:outline-none dark:bg-zinc-900 dark:text-zinc-200"
              >
                <optgroup label="Natural (Gemini)">
                  {TTS_VOICES.filter((v) => v.group === 'Natural (Gemini)').map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Local (Unlimited)">
                  {TTS_VOICES.filter((v) => v.group === 'Local (Unlimited)').map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>

            <button
              type="button"
              onClick={previewTtsVoice}
              title={voiceState === 'speaking' || voiceState === 'loading-tts' ? 'Stop preview' : `Preview ${ttsVoice === 'browser' ? 'browser' : ttsVoice} voice`}
              aria-label="Preview voice"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {voiceState === 'loading-tts' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : voiceState === 'speaking' ? (
                <Square className="h-2.5 w-2.5 fill-current" />
              ) : (
                <Play className="h-3 w-3 fill-current" />
              )}
              <span>Test</span>
            </button>

            <select
              value={String(ttsRate)}
              onChange={(e) => changeTtsRate(Number(e.target.value))}
              aria-label="Voice speed"
              title="Playback speed"
              className="h-7 cursor-pointer rounded-md border border-zinc-200 bg-white px-1.5 text-xs font-medium text-zinc-600 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
            >
              {TTS_RATES.map((r) => (
                <option key={r} value={String(r)}>
                  {r}x
                </option>
              ))}
            </select>

            {detectedLangLabel && voiceLang === 'auto' && (
              <span className="badge border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300" title="Language detected from your last voice input">
                Detected: {detectedLangLabel}
              </span>
            )}

            <button
              type="button"
              onClick={toggleAutoExplain}
              aria-pressed={autoExplain}
              title={
                autoExplain
                  ? 'Auto-explain ON: every answer is automatically explained aloud in your selected language (click to turn off)'
                  : 'Auto-explain OFF: click Explain on any answer to hear it aloud, or turn this ON for automatic explanations'
              }
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-all ${
                autoExplain
                  ? 'border-blue-600 bg-gradient-to-r from-blue-600 to-indigo-500 text-white shadow-sm shadow-blue-600/25 dark:border-blue-400/60 dark:from-blue-500 dark:to-indigo-500'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-blue-900/35'
              }`}
            >
              {autoExplain ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5 text-zinc-400" />}
              <span>Auto-explain {autoExplain ? 'on' : 'off'}</span>
            </button>

            <button
              type="button"
              disabled={!doc}
              onClick={toggleVoiceMode}
              aria-pressed={voiceMode}
              title={voiceMode ? 'Stop hands-free speech-to-speech mode' : 'Start hands-free speech-to-speech voice mode'}
              className={`ml-auto inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-all disabled:opacity-40 ${
                voiceMode
                  ? 'border-cyan-500 bg-gradient-to-r from-blue-600 to-cyan-500 text-white shadow-sm shadow-cyan-500/25 dark:border-cyan-400/70'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-blue-900/35'
              }`}
            >
              <AudioLines className="h-3.5 w-3.5" />
              <span>Voice mode</span>
            </button>
          </div>

          <form
            onSubmit={submit}
            className="flex items-end gap-1.5 rounded-xl border border-blue-200/90 bg-white/95 p-1.5 shadow-sm shadow-blue-900/5 transition-all focus-within:border-blue-500 focus-within:ring-3 focus-within:ring-blue-500/15 dark:border-blue-800/70 dark:bg-[#0f1a36]/95 dark:focus-within:border-sky-400 dark:focus-within:ring-sky-400/15"
          >
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              disabled={!doc}
              rows={1}
              aria-label="Ask a question about the document"
              placeholder={doc ? 'Ask or speak a question about this document…' : 'Open a PDF to start asking questions'}
              className="max-h-[180px] min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-sm leading-6 text-zinc-900 placeholder:text-zinc-400 focus:outline-none disabled:cursor-not-allowed dark:text-zinc-100"
            />
            <button
              type="button"
              onClick={toggleMic}
              disabled={!doc || isAsking || voiceState === 'transcribing'}
              aria-label={voiceState === 'listening' ? 'Stop recording' : 'Speak question'}
              title={
                voiceState === 'listening'
                  ? 'Stop recording'
                  : `Speak (${findVoiceLanguage(voiceLang).label})`
              }
              className={`mb-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border transition-colors disabled:opacity-40 ${
                voiceState === 'listening'
                  ? 'animate-pulse border-red-500 bg-red-500 text-white hover:bg-red-600'
                  : 'border-transparent text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
              }`}
            >
              {voiceState === 'transcribing' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : voiceState === 'listening' ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Mic className="h-4 w-4" />
              )}
            </button>
            {isAsking ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                title="Stop"
                className="mb-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border border-zinc-300 text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() || !doc}
                aria-label="Send question"
                title="Send (Enter)"
                className="mb-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 text-white shadow-sm shadow-blue-600/25 transition-all hover:from-blue-500 hover:to-cyan-400 disabled:bg-zinc-100 disabled:bg-none disabled:text-zinc-400 disabled:shadow-none dark:disabled:bg-zinc-800 dark:disabled:text-zinc-600"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </form>
          <p className="mt-2 hidden text-center text-xs text-zinc-400 sm:block">
            Answers are grounded in this PDF with page citations{webOn ? ', and compared with cited web sources' : ''}.{' '}
            <kbd className="font-sans">Shift</kbd> + <kbd className="font-sans">Enter</kbd> for a new line.
          </p>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------------- */

function EmptyState({ doc, onAsk, disabled }: { doc: DocumentInfo; onAsk: (q: string) => void; disabled: boolean }) {
  return (
    <div className="my-auto animate-rise py-6">
      <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        <FileText className="h-5 w-5" />
      </div>
      <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">{displayName(doc.name)}</h1>
      <p className="mt-2 max-w-xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">
        {doc.summary || 'Ask a question and get an answer grounded in this document, with the exact pages it came from.'}
      </p>

      {doc.suggestedQuestions.length > 0 && (
        <>
          <p className="mt-8 mb-2.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">Suggested questions</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {doc.suggestedQuestions.map((q) => (
              <button
                key={q}
                disabled={disabled}
                onClick={() => onAsk(q)}
                className="rounded-md border border-zinc-200 px-3.5 py-3 text-left text-sm leading-snug text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-900"
              >
                {q}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function NoDocument({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  return (
    <div className="my-auto animate-rise py-10 text-center">
      <div className="brand-mark mx-auto mb-4 inline-flex h-12 w-12 items-center justify-center rounded-xl">
        <Upload className="h-5 w-5" />
      </div>
      <h1 className="text-xl font-semibold tracking-tight">Chat with any PDF</h1>
      <p className="mx-auto mt-2 max-w-md text-[15px] text-zinc-500 dark:text-zinc-400">
        Upload a document or open a sample. Every answer is grounded in the PDF and linked to the page it came from.
      </p>
      <button
        onClick={onOpenLibrary}
        className="btn-primary mt-6"
      >
        <Upload className="h-4 w-4" /> Open a PDF
      </button>
    </div>
  );
}

function BootSkeleton() {
  return (
    <div className="my-auto space-y-4 py-6" aria-busy="true" aria-label="Loading">
      <div className="h-11 w-11 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-7 w-2/3 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-4 w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-900" />
      <div className="h-4 w-4/5 animate-pulse rounded bg-zinc-100 dark:bg-zinc-900" />
    </div>
  );
}

function UserMessage({ message }: { message: ChatMessage }) {
  return (
    <div className="flex animate-rise justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-gradient-to-br from-blue-600 via-brand-600 to-cyan-600 px-4 py-2.5 text-sm leading-6 text-white shadow-sm shadow-blue-600/20">
        {message.text}
      </p>
    </div>
  );
}

function Avatar() {
  return (
    <div className="brand-mark flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg">
      <Sparkles className="h-3.5 w-3.5" />
    </div>
  );
}

function Thinking({ web, hasFigures }: { web: boolean; hasFigures: boolean }) {
  // The server runs these steps; we show their typical order and timing so the wait feels purposeful.
  const steps = [
    { label: 'Reading the relevant pages', at: 0 },
    ...(hasFigures ? [{ label: 'Looking at diagrams', at: 1.5 }] : []),
    ...(web ? [{ label: 'Searching the web', at: 2.5 }] : []),
    { label: web ? 'Comparing the document with the web' : 'Writing the answer', at: web ? 9 : 3 },
  ];
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const t = setInterval(() => setElapsed((Date.now() - start) / 1000), 300);
    return () => clearInterval(t);
  }, []);
  const current = steps.reduce((idx, s, i) => (elapsed >= s.at ? i : idx), 0);

  return (
    <div className="flex animate-fade-in gap-3.5" role="status" aria-live="polite">
      <Avatar />
      <div className="space-y-1.5 pt-1">
        {steps.map((s, i) => (
          <div
            key={s.label}
            className={`flex items-center gap-2 text-sm transition ${
              i < current ? 'text-zinc-400 dark:text-zinc-500' : i === current ? 'text-zinc-700 dark:text-zinc-200' : 'text-zinc-300 dark:text-zinc-600'
            }`}
          >
            {i < current ? (
              <Check className="h-3.5 w-3.5" />
            ) : i === current ? (
              <span className="flex gap-0.5">
                {[0, 1, 2].map((k) => (
                  <span key={k} className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-zinc-500" style={{ animationDelay: `${k * 160}ms` }} />
                ))}
              </span>
            ) : (
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
            )}
            {s.label}
            {i === current && '…'}
          </div>
        ))}
      </div>
    </div>
  );
}

function AssistantMessage({
  message: m,
  onCite,
  onAsk,
  onRetry,
  onSpeak,
  isSpeaking,
  isLoadingSpeech,
  disabled,
}: {
  message: ChatMessage;
  onCite: (page: number, excerpt?: string, box?: FigureBox) => void;
  onAsk: (q: string) => void;
  onRetry: (m: ChatMessage) => void;
  onSpeak: (m: ChatMessage) => void;
  isSpeaking: boolean;
  isLoadingSpeech: boolean;
  disabled: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard can be unavailable (insecure context / permissions); ignore */
    }
  };

  if (m.isError) {
    return (
      <div className="flex animate-rise gap-3.5">
        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-red-100 text-red-600 dark:bg-red-950 dark:text-red-400">
          <AlertTriangle className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1 rounded-lg border border-red-200 bg-red-50 px-4 py-3 dark:border-red-900/50 dark:bg-red-950/30">
          <p className="text-sm font-medium text-red-800 dark:text-red-200">Couldn't answer that</p>
          <p className="mt-0.5 text-sm text-red-700/90 dark:text-red-300/90">{m.text}</p>
          {m.retryQuestion && (
            <button
              onClick={() => onRetry(m)}
              disabled={disabled}
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900 dark:bg-transparent dark:text-red-300 dark:hover:bg-red-950"
            >
              <RotateCcw className="h-3 w-3" /> Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const pages = m.pageNumbers ?? [];

  return (
    <div className="group flex animate-rise gap-3.5">
      <Avatar />
      <div className="min-w-0 flex-1 space-y-4">
        {m.topic && <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{m.topic}</p>}

        <MarkdownView content={m.text} className="text-zinc-800 dark:text-zinc-200" />

        {m.example && (
          <div className="rounded-md border border-zinc-200 bg-zinc-50 px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-900">
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
              <Lightbulb className="h-3.5 w-3.5" /> Example
            </p>
            <MarkdownView content={m.example} className="!text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
          </div>
        )}

        {m.figures && m.figures.length > 0 && <FigureCards figures={m.figures} onCite={onCite} />}

        {m.isFoundInDocument === false && (
          <div className="flex items-center gap-2 rounded-md border border-zinc-200 px-3 py-2 text-[13px] text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
            <FileQuestion className="h-4 w-4 flex-shrink-0" />
            Not found in this document.
          </div>
        )}

        {m.relevantExcerpt && (
          <button
            onClick={() => pages[0] && onCite(pages[0], m.relevantExcerpt)}
            disabled={!pages[0]}
            className="block w-full border-l-2 border-zinc-300 py-1 pl-3.5 text-left transition-colors enabled:hover:border-zinc-500 dark:border-zinc-700 dark:enabled:hover:border-zinc-500"
            title={pages[0] ? `Show on page ${pages[0]}` : undefined}
          >
            <span className="text-[13px] leading-6 text-zinc-600 italic dark:text-zinc-400">“{m.relevantExcerpt}”</span>
          </button>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {pages.map((pg) => (
            <button
              key={pg}
              onClick={() => onCite(pg, m.relevantExcerpt)}
              title={`Open page ${pg}`}
              className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/80 px-2 py-0.5 text-xs font-medium text-blue-700 transition-colors hover:border-blue-400 hover:bg-blue-100 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-sky-300 dark:hover:bg-blue-900/60"
            >
              <FileText className="h-3 w-3" /> Page {pg}
            </button>
          ))}
          {m.retrieval && (
            <span
              className="badge"
              title={`Retrieved ${m.retrieval.chunksUsed}/${m.retrieval.totalChunks} chunks (${m.retrieval.semanticHits} semantic, ${m.retrieval.keywordHits} keyword)`}
            >
              {m.retrieval.mode === 'hybrid-pgvector'
                ? 'Hybrid RAG · pgvector'
                : m.retrieval.mode === 'hybrid-sqlite'
                  ? 'Hybrid RAG'
                  : 'Keyword'}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <button
              onClick={() => onSpeak(m)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-all ${
                isSpeaking
                  ? 'border-blue-600 bg-gradient-to-r from-blue-600 to-cyan-500 text-white shadow-sm shadow-blue-600/25 dark:border-blue-400/60'
                  : 'border-blue-200/80 bg-white text-blue-700 hover:border-blue-300 hover:bg-blue-50 dark:border-blue-800/70 dark:bg-blue-950/40 dark:text-sky-300 dark:hover:bg-blue-900/50'
              }`}
              aria-label={isSpeaking ? 'Stop voice explanation' : 'Explain this answer aloud'}
              title={isSpeaking ? 'Stop voice explanation' : 'Explain this answer aloud in your selected language'}
            >
              {isLoadingSpeech ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : isSpeaking ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              {isLoadingSpeech ? 'Loading…' : isSpeaking ? 'Stop' : 'Explain'}
            </button>
            <button
              onClick={copy}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-zinc-400 opacity-100 transition hover:text-zinc-700 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 dark:hover:text-zinc-200"
              aria-label="Copy answer"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        {m.accuracy && (m.accuracy.web || m.accuracy.claims.length > 0) && (
          <AccuracyPanel accuracy={m.accuracy} sources={m.web?.sources ?? []} onCite={(pg) => onCite(pg, m.relevantExcerpt)} />
        )}

        {m.web && <WebSection web={m.web} />}

        {m.notes && m.notes.length > 0 && (
          <div className="space-y-1">
            {m.notes.map((n) => (
              <p key={n} className="flex items-start gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                <Info className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" /> {n}
              </p>
            ))}
          </div>
        )}

        {m.suggestedFollowUps && m.suggestedFollowUps.length > 0 && (
          <div className="flex flex-col items-start gap-1 border-t border-zinc-100 pt-3 dark:border-zinc-800">
            {m.suggestedFollowUps.map((q) => (
              <button
                key={q}
                disabled={disabled}
                onClick={() => onAsk(q)}
                className="text-left text-sm text-zinc-500 transition-colors hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <span className="mr-1.5 text-zinc-300 dark:text-zinc-600">→</span>
                {q}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */

function FigureCards({ figures, onCite }: { figures: AnswerFigure[]; onCite: (page: number, excerpt?: string, box?: FigureBox) => void }) {
  return (
    <div className="space-y-3">
      {figures.map((f) => (
        <figure key={f.id} className="overflow-hidden rounded-md border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-2 border-b border-zinc-200 px-3.5 py-2 dark:border-zinc-800">
            <ImageIcon className="h-4 w-4 text-zinc-400" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800 dark:text-zinc-100">{f.title}</span>
            <button
              onClick={() => onCite(f.page, undefined, f.box)}
              className="flex-shrink-0 text-xs font-medium text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              title="Show this diagram in the document"
            >
              Page {f.page} ↗
            </button>
          </div>
          <button onClick={() => onCite(f.page, undefined, f.box)} className="block w-full bg-zinc-50 p-3 dark:bg-zinc-950" title="Show in document">
            <img src={apiUrl(f.url)} alt={f.title} loading="lazy" className="mx-auto max-h-80 object-contain" />
          </button>
          <figcaption className="border-t border-zinc-200 px-3.5 py-3 dark:border-zinc-800">
            <p className="mb-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">What this diagram shows</p>
            <MarkdownView content={f.explanation} className="!text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

/** Agreement shown as a small status dot + label; colour only where it carries meaning. */
const AGREEMENT: Record<WebFindings['agreement'], { label: string; dot: string }> = {
  agrees: { label: 'Web agrees with the document', dot: 'bg-emerald-500' },
  differs: { label: 'Web differs from the document', dot: 'bg-red-500' },
  adds: { label: 'Web adds context', dot: 'bg-zinc-400' },
  unrelated: { label: 'Web covers a different angle', dot: 'bg-amber-500' },
};

function WebSection({ web }: { web: WebFindings }) {
  const badge = AGREEMENT[web.agreement] ?? AGREEMENT.adds;
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  };
  return (
    <div className="overflow-hidden rounded-md border border-zinc-200 dark:border-zinc-800">
      {web.comparison && (
        <div className="px-3.5 py-3">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <Scale className="h-3.5 w-3.5 text-zinc-400" />
            <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">Document vs. web</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
              {badge.label}
            </span>
          </div>
          <MarkdownView content={web.comparison} className="!text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
        </div>
      )}
      {web.summary && (
        <details className="group/web border-t border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-400">
            <Globe className="h-3.5 w-3.5 text-zinc-400" /> From the web
            <span className="ml-auto text-[11px] text-zinc-400 group-open/web:hidden">Show</span>
          </summary>
          <MarkdownView content={web.summary} className="mt-2 !text-sm !leading-6 text-zinc-700 dark:text-zinc-300" />
        </details>
      )}
      {web.sources.length > 0 && (
        <ol className="space-y-1 border-t border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800">
          {web.sources.map((src, i) => (
            <li key={src.url} className="flex items-baseline gap-2 text-xs">
              <span className="w-4 flex-shrink-0 text-right text-zinc-400 tabular-nums">{i + 1}.</span>
              <a
                href={safeHttpUrl(src.url) ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                title={src.url}
                className="min-w-0 truncate text-zinc-700 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900 hover:decoration-zinc-500 dark:text-zinc-300 dark:decoration-zinc-600 dark:hover:text-zinc-100"
              >
                {src.title || host(src.url)}
              </a>
              <span className="flex-shrink-0 text-zinc-400">{host(src.url)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
