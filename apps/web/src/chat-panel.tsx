import { useEffect, useRef, useState } from 'react';
import type {
  ActiveModelOption,
  ChatMessage,
  ImageAttachment,
  LLMProvidersStatusResponse,
  OrchestrateRequest,
  OrchestrateResponse
} from '@ultron/contracts';
import { MarkdownView } from './markdown-view.js';
import {
  CollapsibleDevJson,
  HumanToolArgumentsCard,
  HumanToolResultCard
} from './tool-renderers.js';

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  timestamp: string;
  text: string;
  images?: ImageAttachment[];
  response?: OrchestrateResponse;
}

interface Props {
  conversationId?: string | undefined;
  onSwitchToApprovals?: (() => void) | undefined;
  isEmergencyStopped?: boolean | undefined;
  initialPrompt?: string | undefined;
  onClearInitialPrompt?: (() => void) | undefined;
  onConversationUpdated?: (() => void) | undefined;
  onOpenStudio?:
    ((filePath?: string | undefined, content?: string | undefined) => void) | undefined;
}

const format12HourTime = (): string =>
  new Date().toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

const DEFAULT_WELCOME_MESSAGE: Message = {
  id: 'welcome',
  sender: 'assistant',
  timestamp: format12HourTime(),
  text: 'Hello. I am ULTRON, your local-first personal assistant. How can I assist you with planning, calculation, or workspace analysis today?'
};

export function ChatPanel({
  conversationId = 'default',
  onSwitchToApprovals,
  isEmergencyStopped,
  initialPrompt,
  onClearInitialPrompt,
  onConversationUpdated,
  onOpenStudio
}: Props) {
  const [messages, setMessages] = useState<Message[]>(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const saved = localStorage.getItem(`ultron_chat_messages_v1_${conversationId}`);
        if (saved) {
          const parsed = JSON.parse(saved) as Message[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed;
          }
        }
      } catch {
        // ignore
      }
    }
    return [DEFAULT_WELCOME_MESSAGE];
  });
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, 'up' | 'down'>>({});
  const [availableModels, setAvailableModels] = useState<ActiveModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [attachedImages, setAttachedImages] = useState<ImageAttachment[]>([]);

  // Voice Command & Speech Synthesis States (JARVIS Mode)
  const [isListening, setIsListening] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      return localStorage.getItem('ultron_voice_output') !== 'false';
    }
    return true;
  });
  const [wakeWordEnabled, setWakeWordEnabled] = useState(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      return localStorage.getItem('ultron_wake_word_enabled') !== 'false';
    }
    return true;
  });
  const [autoSendVoice, setAutoSendVoice] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [audioVolume, setAudioVolume] = useState<number>(0);
  const [standbyHeard, setStandbyHeard] = useState<string>('');
  const [plusMenuOpen, setPlusMenuOpen] = useState<boolean>(false);
  const plusMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlusMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [plusMenuOpen]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);
  const autoSendTimerRef = useRef<any>(null);
  const standbyRestartTimerRef = useRef<any>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const isSubmittingRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const wakeWordEnabledRef = useRef<boolean>(true);
  wakeWordEnabledRef.current = wakeWordEnabled;
  const isListeningRef = useRef(false);
  isListeningRef.current = isListening;

  // Persist messages in localStorage on every state change
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem(`ultron_chat_messages_v1_${conversationId}`, JSON.stringify(messages));
      }
    } catch {
      // ignore quota exceeded
    }
  }, [messages, conversationId]);

  // Hydrate from localStorage or backend SQLite whenever conversationId changes
  useEffect(() => {
    let loadedFromLocal = false;
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const saved = localStorage.getItem(`ultron_chat_messages_v1_${conversationId}`);
        if (saved) {
          const parsed = JSON.parse(saved) as Message[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setMessages(parsed);
            loadedFromLocal = true;
          }
        }
      } catch {
        // ignore
      }
    }
    if (!loadedFromLocal) {
      setMessages([DEFAULT_WELCOME_MESSAGE]);
    }

    fetch(`/api/v1/chat/messages?conversationId=${encodeURIComponent(conversationId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { messages?: Message[] } | null) => {
        if (data?.messages && Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages(data.messages);
        }
      })
      .catch(() => undefined);
  }, [conversationId]);

  useEffect(() => {
    fetch('/api/v1/llm/providers')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: LLMProvidersStatusResponse | null) => {
        if (data?.availableModels) {
          setAvailableModels(data.availableModels);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const pendingMsgs = messages.filter(
      (m) =>
        m.response &&
        m.response.outcome === 'approval_required' &&
        m.response.toolInvocation?.invocationId
    );
    if (pendingMsgs.length === 0) return;

    let mounted = true;
    const interval = setInterval(async () => {
      let changed = false;
      const updated = await Promise.all(
        messages.map(async (msg) => {
          if (
            msg.response &&
            msg.response.outcome === 'approval_required' &&
            msg.response.toolInvocation?.invocationId
          ) {
            try {
              const res = await fetch(
                `/api/v1/approvals/${msg.response.toolInvocation.invocationId}`
              );
              if (res.ok) {
                const record = (await res.json()) as { status: string };
                if (record.status === 'executed') {
                  changed = true;
                  return {
                    ...msg,
                    response: {
                      ...msg.response,
                      outcome: 'tool_executed' as const,
                      details: 'Owner approval was granted. Tool executed successfully.'
                    }
                  };
                } else if (record.status === 'rejected') {
                  changed = true;
                  return {
                    ...msg,
                    response: {
                      ...msg.response,
                      outcome: 'tool_blocked' as const,
                      details: 'Owner rejected this tool invocation.'
                    }
                  };
                }
              }
            } catch {
              // Ignore network blips
            }
          }
          return msg;
        })
      );

      if (mounted && changed) {
        setMessages(updated);
      }
    }, 2000);

    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, [messages]);

  const scrollToBottom = () => {
    if (typeof messagesEndRef.current?.scrollIntoView === 'function') {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  const dispatchedInitialPrompt = useRef<string | null>(null);
  useEffect(() => {
    if (!initialPrompt?.trim()) {
      dispatchedInitialPrompt.current = null;
      return;
    }
    if (isEmergencyStopped) {
      onClearInitialPrompt?.();
      return;
    }
    if (dispatchedInitialPrompt.current === initialPrompt) return;
    dispatchedInitialPrompt.current = initialPrompt;
    void handleSubmit(initialPrompt);
    onClearInitialPrompt?.();
  }, [initialPrompt, isEmergencyStopped]);

  const handleFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    const validMimes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

    for (const file of list) {
      if (!file.type.startsWith('image/')) continue;
      if (!validMimes.includes(file.type)) {
        setError(`Unsupported image type: ${file.type}. Allowed: PNG, JPEG, WebP, GIF.`);
        continue;
      }
      if (file.size > 5 * 1024 * 1024) {
        setError(`Image "${file.name}" exceeds maximum allowed size (5MB).`);
        continue;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        if (!result) return;
        const commaIdx = result.indexOf(',');
        const base64Data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;

        setAttachedImages((prev) => {
          if (prev.length >= 5) return prev;
          return [
            ...prev,
            {
              mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
              data: base64Data,
              name: file.name
            }
          ];
        });
      };
      reader.readAsDataURL(file);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.type.indexOf('image') !== -1) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }

    if (imageFiles.length > 0) {
      handleFiles(imageFiles);
    }
  };

  function cleanTextForSpeech(text: string): string {
    if (!text) return '';
    // Strip code blocks
    let clean = text.replace(/```[\s\S]*?```/g, 'Code snippet provided in workspace.');
    // Strip inline code backticks
    clean = clean.replace(/`([^`]+)`/g, '$1');
    // Strip markdown images and links
    clean = clean.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
    clean = clean.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    // Strip markdown formatting symbols
    clean = clean.replace(/[*_#~>]/g, '');
    // Strip HTML tags
    clean = clean.replace(/<[^>]+>/g, '');
    clean = clean.trim();
    // Keep first 2-3 sentences or ~350 characters for crisp JARVIS-style speech
    if (clean.length > 350) {
      const periodIdx = clean.indexOf('.', 200);
      if (periodIdx !== -1 && periodIdx < 400) {
        clean = clean.slice(0, periodIdx + 1);
      } else {
        clean = clean.slice(0, 320) + '...';
      }
    }
    return clean;
  }

  const speakResponse = (text: string) => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const clean = cleanTextForSpeech(text);
      if (!clean) return;

      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = 1.05;
      utterance.pitch = 0.95;

      const voices = window.speechSynthesis.getVoices?.() || [];
      const bestVoice =
        voices.find(
          (v) =>
            v.lang.startsWith('en') &&
            (v.name.toLowerCase().includes('uk') ||
              v.name.toLowerCase().includes('british') ||
              v.name.toLowerCase().includes('natural') ||
              v.name.toLowerCase().includes('david') ||
              v.name.toLowerCase().includes('george'))
        ) || voices.find((v) => v.lang.startsWith('en'));

      if (bestVoice) {
        utterance.voice = bestVoice;
      }

      utterance.onstart = () => {
        isSpeakingRef.current = true;
        setIsSpeaking(true);
      };
      utterance.onend = () => {
        isSpeakingRef.current = false;
        setIsSpeaking(false);
        if (wakeWordEnabledRef.current && !isListeningRef.current) {
          void startListening(true);
        }
      };
      utterance.onerror = () => {
        isSpeakingRef.current = false;
        setIsSpeaking(false);
        if (wakeWordEnabledRef.current && !isListeningRef.current) {
          void startListening(true);
        }
      };

      window.speechSynthesis.speak(utterance);
    } catch {
      isSpeakingRef.current = false;
      setIsSpeaking(false);
    }
  };

  const stopSpeaking = () => {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    isSpeakingRef.current = false;
    setIsSpeaking(false);
  };

  const stopMediaStream = () => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        void audioContextRef.current.close();
      } catch {
        // ignore
      }
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    if (mediaStreamRef.current) {
      try {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore
      }
      mediaStreamRef.current = null;
    }
    setAudioVolume(0);
  };

  const getSpeechRecognitionClass = () => {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as Record<string, unknown>;
    const glob = globalThis as unknown as Record<string, unknown>;
    return (
      win.SpeechRecognition ||
      win.webkitSpeechRecognition ||
      glob.SpeechRecognition ||
      glob.webkitSpeechRecognition ||
      null
    );
  };

  const playActivationChime = () => {
    try {
      if (typeof window === 'undefined') return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.28);
    } catch {
      // ignore
    }
  };

  const checkWakeWord = (text: string): { detected: boolean; command: string } => {
    const clean = text.toLowerCase().trim();
    if (!clean) return { detected: false, command: '' };

    const wakeRegex =
      /\b(?:hey\s+|hi\s+|ok\s+|okay\s+|hello\s+|yo\s+|listen\s+)?(?:ultron|ultra\s*on|ultra|all\s*tron|alltron|altron|altran|ultran|oltron|eltron|ul\s*tron|electron|old\s*tron|haltron|alt\s*ron)\b/i;

    const match = clean.match(wakeRegex);
    if (match) {
      const matchPos = match.index ?? 0;
      const afterMatch = clean
        .slice(matchPos + match[0].length)
        .replace(/^[,\s.!?:;-]+/, '')
        .trim();
      return { detected: true, command: afterMatch };
    }

    const words = ['ultron', 'alltron', 'altron', 'all tron', 'oltron', 'eltron'];
    for (const w of words) {
      const idx = clean.indexOf(w);
      if (idx !== -1) {
        const after = clean
          .slice(idx + w.length)
          .replace(/^[,\s.!?:;-]+/, '')
          .trim();
        return { detected: true, command: after };
      }
    }

    return { detected: false, command: '' };
  };

  const startListening = async (standbyOnly: boolean = false) => {
    const isStandby = standbyOnly === true;
    const SpeechRecClass = getSpeechRecognitionClass() as { new (): any } | null;

    if (!SpeechRecClass) {
      if (!isStandby) {
        setError(
          'Voice recognition is not supported in this browser. Please use Google Chrome, Microsoft Edge, or Safari.'
        );
      }
      return;
    }

    if (!isStandby) {
      stopSpeaking();
      setError(null);
      setLiveTranscript('');
      isListeningRef.current = true;
      setIsListening(true);
    } else {
      isListeningRef.current = false;
      setIsListening(false);
    }

    // 1. Initialize microphone access via getUserMedia & bind real audio visualizer
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      if (!mediaStreamRef.current) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          mediaStreamRef.current = stream;

          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AudioCtx && !audioContextRef.current) {
            const audioCtx = new AudioCtx();
            audioContextRef.current = audioCtx;
            const source = audioCtx.createMediaStreamSource(stream);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 64;
            source.connect(analyser);
            analyserRef.current = analyser;

            const dataArray = new Uint8Array(analyser.frequencyBinCount);
            const updateAudioLevel = () => {
              if (!analyserRef.current) return;
              analyserRef.current.getByteFrequencyData(dataArray);
              let sum = 0;
              for (const val of dataArray) {
                sum += val;
              }
              const average = sum / dataArray.length;
              const volumePct = Math.min(100, Math.round((average / 128) * 100));
              setAudioVolume(volumePct);
              animFrameRef.current = requestAnimationFrame(updateAudioLevel);
            };
            animFrameRef.current = requestAnimationFrame(updateAudioLevel);
          }
        } catch (err: unknown) {
          console.warn('Microphone permission / getUserMedia error:', err);
          const errName = (err as { name?: string })?.name;
          if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
            if (!isStandby) {
              setError(
                'Microphone access blocked. Please click the lock or camera/mic icon in the browser address bar and choose "Allow".'
              );
            }
            stopListening();
            return;
          }
        }
      }
    }

    // 2. Start Speech Recognition
    try {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onend = null;
          recognitionRef.current.onerror = null;
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
      }

      const recognition = new SpeechRecClass();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang =
        typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';

      recognition.onstart = () => {
        if (isListeningRef.current) {
          setIsListening(true);
        }
      };

      recognition.onresult = (event: any) => {
        // Prevent feedback loop: If Ultron is currently speaking through TTS, ignore microphone transcripts
        if (isSpeakingRef.current) {
          return;
        }

        let interim = '';
        let final = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const item = event.results[i];
          if (item.isFinal) {
            final += item[0].transcript;
          } else {
            interim += item[0].transcript;
          }
        }

        const activeText = (final || interim).trim();
        if (!activeText) return;

        // Mode 1: In Standby mode (quiet wake word listener)
        if (!isListeningRef.current) {
          setStandbyHeard(activeText);
          const wakeCheck = checkWakeWord(activeText);

          if (wakeCheck.detected) {
            playActivationChime();
            const commandRemainder = wakeCheck.command;

            if (commandRemainder.length >= 3) {
              // User spoke wake word and command together: "Ultron open antigravity"
              setIsListening(true);
              isListeningRef.current = true;
              setInput(commandRemainder);
              setLiveTranscript(commandRemainder);
              speakResponse('Yes sir, right away.');
              if (autoSendVoice) {
                if (autoSendTimerRef.current) clearTimeout(autoSendTimerRef.current);
                autoSendTimerRef.current = setTimeout(() => {
                  stopListening();
                  void handleSubmit(commandRemainder);
                }, 1200);
              }
            } else {
              // User called Ultron: "Ultron" or "Hey Ultron" -> Prompt "Yes sir, how can I help you?"
              speakResponse('Yes sir, how can I help you?');
              setIsListening(true);
              isListeningRef.current = true;
              setLiveTranscript('');
              setInput('');
            }
          }
          return;
        }

        // Mode 2: In Active Command HUD mode
        // Check if user spoke a wake word variant and extract actual command remainder
        const wakeCheckActive = checkWakeWord(activeText);
        let cleanCommand = '';
        if (wakeCheckActive.detected) {
          cleanCommand = wakeCheckActive.command;
        } else {
          cleanCommand = activeText.trim();
        }

        // If the user only said "Ultron" or wake word with no actual command, do NOT populate input or submit!
        if (!cleanCommand) {
          setLiveTranscript('');
          setInput('');
          return;
        }

        setLiveTranscript(cleanCommand);

        if (final.trim()) {
          const finalClean = cleanCommand;
          setInput(finalClean);
          if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`;
          }

          if (autoSendVoice && finalClean.length >= 2) {
            if (autoSendTimerRef.current) clearTimeout(autoSendTimerRef.current);
            autoSendTimerRef.current = setTimeout(() => {
              stopListening();
              void handleSubmit(finalClean);
            }, 1400);
          }
        } else if (interim.trim()) {
          setInput(cleanCommand);
        }
      };

      recognition.onerror = (event: any) => {
        console.warn('Speech recognition error:', event.error);
        if (event.error === 'no-speech') {
          // Normal pause in speaking, onend will restart with fresh instance
          return;
        }
        if (event.error === 'aborted') {
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          if (!isStandby) {
            setError(
              'Microphone permission blocked. Please enable microphone permissions in your browser address bar.'
            );
          }
          stopListening();
          return;
        }
        if (event.error === 'network') {
          if (!isStandby) {
            setError(
              'Browser speech recognition network error. In Brave, go to Settings > Privacy and enable "Google services for speech recognition", or use Google Chrome/Microsoft Edge.'
            );
          }
          if (wakeWordEnabledRef.current && !isListeningRef.current) {
            setTimeout(() => {
              if (wakeWordEnabledRef.current && !isListeningRef.current && !isSpeakingRef.current) {
                void startListening(true);
              }
            }, 2000);
          }
          return;
        }
        if (event.error === 'audio-capture') {
          if (!isStandby) {
            setError(
              'Microphone audio capture failed. Ensure a microphone is connected and not occupied by another app.'
            );
          }
          stopListening();
          return;
        }
        if (!isStandby) {
          setError(`Speech recognition encountered: ${event.error}. Click Voice to retry.`);
        }
        stopListening();
      };

      recognition.onend = () => {
        if (isSpeakingRef.current) {
          return;
        }
        if (isListeningRef.current && !isSubmittingRef.current) {
          if (standbyRestartTimerRef.current) clearTimeout(standbyRestartTimerRef.current);
          standbyRestartTimerRef.current = setTimeout(() => {
            if (isListeningRef.current && !isSubmittingRef.current) {
              void startListening(false);
            }
          }, 100);
        } else if (wakeWordEnabledRef.current && !isSubmittingRef.current) {
          if (standbyRestartTimerRef.current) clearTimeout(standbyRestartTimerRef.current);
          standbyRestartTimerRef.current = setTimeout(() => {
            if (wakeWordEnabledRef.current && !isListeningRef.current && !isSpeakingRef.current) {
              void startListening(true);
            }
          }, 150);
        } else {
          setIsListening(false);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err) {
      console.error('Failed to start speech recognition:', err);
      if (!isStandby) {
        setError(
          'Could not start speech recognition. Please check browser microphone permissions.'
        );
      }
      stopListening();
    }
  };

  const stopListening = () => {
    isListeningRef.current = false;
    setIsListening(false);
    if (autoSendTimerRef.current) {
      clearTimeout(autoSendTimerRef.current);
      autoSendTimerRef.current = null;
    }
    if (standbyRestartTimerRef.current) {
      clearTimeout(standbyRestartTimerRef.current);
      standbyRestartTimerRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
    stopMediaStream();
    if (wakeWordEnabledRef.current && !isSubmittingRef.current && !isSpeakingRef.current) {
      standbyRestartTimerRef.current = setTimeout(() => {
        if (wakeWordEnabledRef.current && !isListeningRef.current && !isSpeakingRef.current) {
          void startListening(true);
        }
      }, 300);
    }
  };

  const toggleWakeWord = () => {
    setWakeWordEnabled((prev) => {
      const next = !prev;
      wakeWordEnabledRef.current = next;
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem('ultron_wake_word_enabled', String(next));
      }
      if (!next) {
        if (!isListeningRef.current) {
          if (recognitionRef.current) {
            try {
              recognitionRef.current.stop();
            } catch {
              // ignore
            }
          }
        }
      } else {
        if (!isListeningRef.current) {
          void startListening(true);
        }
      }
      return next;
    });
  };

  const toggleVoiceOutput = () => {
    setVoiceOutputEnabled((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem('ultron_voice_output', String(next));
      }
      if (!next) {
        stopSpeaking();
      }
      return next;
    });
  };

  useEffect(() => {
    if (isEmergencyStopped) {
      stopListening();
      stopSpeaking();
    }
  }, [isEmergencyStopped]);

  useEffect(() => {
    const handleInitialInteraction = () => {
      if (wakeWordEnabledRef.current && !isListeningRef.current) {
        void startListening(true);
      }
      window.removeEventListener('click', handleInitialInteraction);
      window.removeEventListener('keydown', handleInitialInteraction);
    };

    window.addEventListener('click', handleInitialInteraction);
    window.addEventListener('keydown', handleInitialInteraction);

    if (wakeWordEnabled) {
      void startListening(true);
    }

    return () => {
      window.removeEventListener('click', handleInitialInteraction);
      window.removeEventListener('keydown', handleInitialInteraction);
      stopListening();
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        if (isListeningRef.current) {
          stopListening();
        } else {
          void startListening(false);
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      stopListening();
      stopSpeaking();
    };
  }, []);

  const handleSubmit = async (textToSend: string) => {
    if (isEmergencyStopped || isSubmittingRef.current) return;
    stopSpeaking();
    stopListening();
    isSubmittingRef.current = true;
    const trimmed = textToSend.trim();
    if ((!trimmed && attachedImages.length === 0) || loading) {
      isSubmittingRef.current = false;
      return;
    }

    // Safety guard: If the input is only the wake word ("Ultron", "Hey Ultron"), do not submit to chat!
    const wakeCheck = checkWakeWord(trimmed);
    if (
      wakeCheck.detected &&
      !wakeCheck.command &&
      (!attachedImages || attachedImages.length === 0)
    ) {
      isSubmittingRef.current = false;
      speakResponse('Yes sir, how can I help you?');
      setIsListening(true);
      isListeningRef.current = true;
      setInput('');
      setLiveTranscript('');
      return;
    }

    const currentImages = attachedImages.length > 0 ? [...attachedImages] : undefined;
    setAttachedImages([]);

    const userMsg: Message = {
      id: `user-${Date.now()}`,
      sender: 'user',
      timestamp: format12HourTime(),
      text: trimmed || (currentImages ? '[Image attached]' : ''),
      ...(currentImages ? { images: currentImages } : {})
    };

    setMessages((prev) => [...prev, userMsg]);
    void fetch('/api/v1/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...userMsg, conversationId })
    })
      .then(() => onConversationUpdated?.())
      .catch(() => undefined);

    setInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    setLoading(true);
    setError(null);

    const history: ChatMessage[] = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-10)
      .map((m) => ({
        role: m.sender === 'user' ? 'user' : 'assistant',
        content:
          m.images && m.images.length > 0 && !m.text.includes('[Image')
            ? `${m.text} [Image attached: ${m.images.map((i) => i.name || 'image').join(', ')}]`
            : m.text
      }));

    const body: OrchestrateRequest = {
      input: trimmed || 'Inspect the attached image.',
      history,
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(currentImages ? { images: currentImages } : {})
    };

    try {
      const res = await fetch('/api/v1/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      let data: OrchestrateResponse | { error?: { message?: string } };
      try {
        data = (await res.json()) as OrchestrateResponse | { error?: { message?: string } };
      } catch {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}: ${res.statusText}`);
      }

      if (!res.ok) {
        const errorMsg = 'error' in data ? data.error?.message : `HTTP ${res.status}`;
        throw new Error(errorMsg ?? 'Orchestration request failed');
      }

      const assistantResponse = data as OrchestrateResponse;
      const assistantMsg: Message = {
        id: `assistant-${Date.now()}`,
        sender: 'assistant',
        timestamp: format12HourTime(),
        text: assistantResponse.reply,
        response: assistantResponse
      };

      setMessages((prev) => [...prev, assistantMsg]);
      if (voiceOutputEnabled && assistantResponse.reply) {
        speakResponse(assistantResponse.reply);
      }
      void fetch('/api/v1/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...assistantMsg, conversationId })
      })
        .then(() => onConversationUpdated?.())
        .catch(() => undefined);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (
        rawMsg === 'Failed to fetch' ||
        rawMsg.includes('NetworkError') ||
        rawMsg.includes('failed to fetch')
      ) {
        setError('Connection interrupted or local model is loading. Click Retry to re-send.');
      } else {
        setError(rawMsg || 'Failed to communicate with assistant');
      }
    } finally {
      setLoading(false);
      isSubmittingRef.current = false;
      if (!voiceOutputEnabled && wakeWordEnabledRef.current && !isListeningRef.current) {
        void startListening(true);
      }
    }
  };

  const handleRetry = () => {
    setError(null);
    const lastUserMsg = [...messages].reverse().find((m) => m.sender === 'user');
    if (lastUserMsg) {
      if (lastUserMsg.images && lastUserMsg.images.length > 0) {
        setAttachedImages(lastUserMsg.images);
      }
      void handleSubmit(lastUserMsg.text);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit(input);
    }
  };

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleToggleFeedback = (id: string, type: 'up' | 'down') => {
    setFeedback((prev) => ({
      ...prev,
      [id]: prev[id] === type ? undefined! : type
    }));
  };

  return (
    <div className="ultron-chat-view">
      <div className="ultron-chat-canvas">
        <div className="ultron-messages-stream">
          {messages.map((msg) => (
            <div key={msg.id} className={`ultron-message-row ${msg.sender}-row`}>
              {msg.sender === 'user' ? (
                <div className="ultron-user-bubble">
                  {msg.images && msg.images.length > 0 && (
                    <div className="user-message-images">
                      {msg.images.map((img, idx) => (
                        <img
                          key={idx}
                          src={`data:${img.mimeType};base64,${img.data}`}
                          alt={img.name ?? 'Attached image'}
                          className="user-bubble-image"
                          onClick={() =>
                            window.open(`data:${img.mimeType};base64,${img.data}`, '_blank')
                          }
                          title="Click to view full size"
                        />
                      ))}
                    </div>
                  )}
                  <div className="message-content">{msg.text}</div>
                </div>
              ) : (
                <div className="ultron-assistant-turn">
                  <div className="ultron-message-header">
                    <span className="assistant-name">ULTRON</span>
                  </div>

                  <div className="ultron-message-body">
                    {msg.response?.thought && (
                      <details
                        className="ultron-thought-accordion"
                        style={{
                          marginBottom: '10px',
                          fontSize: '13px',
                          background: 'rgba(0, 240, 255, 0.05)',
                          borderRadius: '6px',
                          border: '1px solid rgba(0, 240, 255, 0.2)',
                          padding: '6px 10px'
                        }}
                      >
                        <summary
                          style={{
                            cursor: 'pointer',
                            color: '#00f0ff',
                            fontWeight: 500,
                            userSelect: 'none'
                          }}
                        >
                          🧠 Thinking Process
                        </summary>
                        <div
                          style={{
                            marginTop: '8px',
                            whiteSpace: 'pre-wrap',
                            color: '#94a3b8',
                            fontFamily: 'monospace',
                            fontSize: '12px',
                            lineHeight: 1.4
                          }}
                        >
                          {msg.response.thought}
                        </div>
                      </details>
                    )}
                    <MarkdownView content={msg.text} className="message-content" />

                    {/* Tool Execution or Approval Request Card */}
                    {msg.response && msg.response.outcome !== 'text' && (
                      <div className={`ultron-tool-card outcome-${msg.response.outcome}`}>
                        <div className="tool-card-summary">
                          <span className="tool-icon">⚡</span>
                          <strong className="tool-name">
                            {msg.response.toolInvocation?.toolId ?? msg.response.outcome}
                          </strong>
                          <span className="tool-status-pill">{msg.response.outcome}</span>
                          {msg.response.outcome === 'approval_required' && onSwitchToApprovals && (
                            <button
                              type="button"
                              className="tool-action-btn"
                              onClick={onSwitchToApprovals}
                              title="Go to Approvals Queue"
                            >
                              Review In Approvals Queue →
                            </button>
                          )}
                        </div>

                        {/* Executive Human-Readable UI Card for Pending Approvals */}
                        {msg.response.outcome === 'approval_required' &&
                          msg.response.toolInvocation && (
                            <HumanToolArgumentsCard
                              toolId={msg.response.toolInvocation.toolId}
                              args={msg.response.toolInvocation.arguments ?? {}}
                              onOpenStudio={onOpenStudio}
                            />
                          )}

                        {/* Executive Human-Readable UI Card for Executed Actions */}
                        {msg.response.outcome === 'tool_executed' &&
                          msg.response.toolInvocation && (
                            <HumanToolResultCard
                              toolId={msg.response.toolInvocation.toolId}
                              data={msg.response.toolResult?.data}
                              errorMessage={msg.response.toolResult?.errorMessage}
                              isSuccess={msg.response.toolResult?.success ?? true}
                              args={msg.response.toolInvocation.arguments}
                              onOpenStudio={onOpenStudio}
                            />
                          )}

                        {/* Collapsed Developer JSON Details */}
                        <CollapsibleDevJson
                          label="Developer Details (Raw JSON)"
                          data={{
                            arguments: msg.response.toolInvocation?.arguments,
                            ...(msg.response.toolResult
                              ? {
                                  result:
                                    msg.response.toolResult.data ??
                                    msg.response.toolResult.errorMessage
                                }
                              : {})
                          }}
                        />
                      </div>
                    )}
                  </div>

                  <div className="ultron-message-footer">
                    <span className="msg-time">{msg.timestamp}</span>
                    <button
                      type="button"
                      className="footer-icon-btn"
                      onClick={() => handleCopy(msg.id, msg.text)}
                      title="Copy response to clipboard"
                    >
                      {copiedId === msg.id ? '✓ Copied' : '⧉ Copy'}
                    </button>
                    <button
                      type="button"
                      className={`footer-icon-btn ${feedback[msg.id] === 'up' ? 'active-feedback' : ''}`}
                      onClick={() => handleToggleFeedback(msg.id, 'up')}
                      title="Mark helpful"
                    >
                      👍
                    </button>
                    <button
                      type="button"
                      className={`footer-icon-btn ${feedback[msg.id] === 'down' ? 'active-feedback' : ''}`}
                      onClick={() => handleToggleFeedback(msg.id, 'down')}
                      title="Mark unhelpful"
                    >
                      👎
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="ultron-message-row assistant-row">
              <div className="ultron-assistant-turn">
                <div className="ultron-message-header">
                  <span className="assistant-avatar">🛡️</span>
                  <span className="assistant-name">ULTRON</span>
                </div>
                <div className="ultron-thinking-indicator">
                  <span className="thinking-sparkle">✦</span> Thinking and evaluating policy…
                </div>
              </div>
            </div>
          )}

          {/* Spacer so last message and tool card are never obscured by floating input */}
          <div className="chat-bottom-spacer" style={{ height: '110px', flexShrink: 0 }} />
          <div ref={messagesEndRef} />
        </div>
      </div>

      {error && (
        <div className="ultron-alert-banner">
          <span>{error}</span>
          <button
            type="button"
            className="alert-retry-btn"
            onClick={handleRetry}
            title="Retry sending message"
          >
            🔄 Retry
          </button>
        </div>
      )}

      {/* Modern Floating Bottom Input Bar */}
      <div className="ultron-floating-input-wrapper">
        <div className={`ultron-floating-input-box ${isListening ? 'listening-glow' : ''}`}>
          {/* JARVIS Speaking Pill Indicator */}
          {isSpeaking && (
            <div className="jarvis-speaking-pill" data-testid="jarvis-speaking-pill">
              <span className="speaking-wave">🔊</span>
              <span className="speaking-text">ULTRON Speaking…</span>
              <button
                type="button"
                className="speaking-stop-btn"
                onClick={stopSpeaking}
                title="Stop speech output"
              >
                ⏹ Stop Audio
              </button>
            </div>
          )}

          {/* JARVIS Voice Command Active HUD */}
          {isListening && (
            <div className="jarvis-voice-hud" data-testid="jarvis-voice-hud">
              <div className="jarvis-hud-top">
                <div className="jarvis-hud-badge">
                  <span className="jarvis-arc-reactor-pulse" />
                  <span className="jarvis-tag">ULTRON VOICE MATRIX</span>
                  <span className="jarvis-status">LISTENING</span>
                  <span
                    className={`jarvis-mic-level-pill ${audioVolume > 5 ? 'active' : ''}`}
                    title="Real-time microphone input volume"
                  >
                    {audioVolume > 5 ? `🎙️ Voice ${audioVolume}%` : '🎙️ Mic Ready'}
                  </span>
                </div>
                <div className="jarvis-soundwaves" title={`Audio signal strength: ${audioVolume}%`}>
                  <span
                    className="wave-bar bar-1"
                    style={{
                      transform:
                        audioVolume > 0 ? `scaleY(${Math.max(0.4, audioVolume / 40)})` : undefined
                    }}
                  />
                  <span
                    className="wave-bar bar-2"
                    style={{
                      transform:
                        audioVolume > 0 ? `scaleY(${Math.max(0.5, audioVolume / 30)})` : undefined
                    }}
                  />
                  <span
                    className="wave-bar bar-3"
                    style={{
                      transform:
                        audioVolume > 0 ? `scaleY(${Math.max(0.6, audioVolume / 20)})` : undefined
                    }}
                  />
                  <span
                    className="wave-bar bar-4"
                    style={{
                      transform:
                        audioVolume > 0 ? `scaleY(${Math.max(0.5, audioVolume / 30)})` : undefined
                    }}
                  />
                  <span
                    className="wave-bar bar-5"
                    style={{
                      transform:
                        audioVolume > 0 ? `scaleY(${Math.max(0.4, audioVolume / 40)})` : undefined
                    }}
                  />
                </div>
                <div className="jarvis-hud-actions">
                  <label
                    className="jarvis-autosend-toggle"
                    title="Automatically dispatch command when you stop speaking"
                  >
                    <input
                      type="checkbox"
                      checked={autoSendVoice}
                      onChange={(e) => setAutoSendVoice(e.target.checked)}
                    />
                    <span>Auto-send on silence</span>
                  </label>
                  <button
                    type="button"
                    className="jarvis-hud-btn send"
                    onClick={() => {
                      stopListening();
                      if (input.trim()) void handleSubmit(input);
                    }}
                    disabled={!input.trim()}
                    title="Send transcribed command"
                  >
                    Send Command ↵
                  </button>
                  <button
                    type="button"
                    className="jarvis-hud-btn stop"
                    onClick={stopListening}
                    title="Cancel voice listening"
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div className="jarvis-hud-transcript">
                {liveTranscript ? (
                  <span className="live-transcript-active">"{liveTranscript}"</span>
                ) : (
                  <span className="live-transcript-prompt">
                    {audioVolume > 5
                      ? '🎙️ Hearing audio, transcribing command…'
                      : 'Yes sir, how can I help you? Speak your command naturally…'}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Image Preview Strip */}
          {attachedImages.length > 0 && (
            <div className="attached-images-preview-bar">
              {attachedImages.map((img, idx) => (
                <div key={idx} className="image-preview-thumbnail">
                  <img
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt={img.name ?? `attachment-${idx}`}
                  />
                  <button
                    type="button"
                    className="remove-img-btn"
                    onClick={() => setAttachedImages((prev) => prev.filter((_, i) => i !== idx))}
                    title="Remove attachment"
                  >
                    ×
                  </button>
                  {img.name && <span className="preview-filename">{img.name}</span>}
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            className="ultron-textarea"
            placeholder={
              isEmergencyStopped
                ? 'Emergency stop active - tool actions are blocked...'
                : 'Ask anything... (Paste screenshots with Ctrl+V, attach images, or ask ULTRON to calculate/plan...)'
            }
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            disabled={loading}
          />

          <div className="ultron-input-toolbar">
            <div className="toolbar-left" ref={plusMenuRef} style={{ position: 'relative' }}>
              <input
                type="file"
                ref={fileInputRef}
                accept="image/png,image/jpeg,image/webp,image/gif"
                style={{ display: 'none' }}
                multiple
                onChange={(e) => {
                  if (e.target.files) void handleFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="ultron-plus-btn"
                aria-label="More tools"
                title="Attach, @workspace, Voice & Model"
                onClick={() => setPlusMenuOpen((prev) => !prev)}
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 14 14"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M7 2v10M2 7h10"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>

              {plusMenuOpen && (
                <div className="ultron-plus-popover">
                  <button
                    type="button"
                    className="ultron-plus-item"
                    title="Attach image or screenshot (PNG, JPEG, WebP, GIF)"
                    onClick={() => {
                      fileInputRef.current?.click();
                      setPlusMenuOpen(false);
                    }}
                  >
                    <span>📎</span>
                    <span>Attach</span>
                  </button>
                  <button
                    type="button"
                    className="ultron-plus-item"
                    title="Add @workspace context to message"
                    onClick={() => {
                      setInput((prev) => (prev ? `${prev} ` : '') + '@workspace ');
                      setPlusMenuOpen(false);
                      textareaRef.current?.focus();
                    }}
                  >
                    <span>#</span>
                    <span>@workspace</span>
                  </button>
                  <button
                    type="button"
                    className={`ultron-plus-item ${isListening ? 'active' : ''}`}
                    aria-label={isListening ? 'Stop Voice Command' : 'Voice Command'}
                    onClick={() => {
                      if (isListening) {
                        stopListening();
                      } else {
                        void startListening(false);
                      }
                      setPlusMenuOpen(false);
                    }}
                  >
                    <span>{isListening ? '🔴' : '🎙️'}</span>
                    <span>{isListening ? 'Listening…' : 'Voice'}</span>
                  </button>
                  <button
                    type="button"
                    className={`ultron-plus-item ${voiceOutputEnabled ? 'active' : ''}`}
                    aria-label={voiceOutputEnabled ? 'Voice Output ON' : 'Voice Output OFF'}
                    onClick={toggleVoiceOutput}
                  >
                    <span>{voiceOutputEnabled ? '🔊' : '🔇'}</span>
                    <span>{voiceOutputEnabled ? 'Voice ON' : 'Voice OFF'}</span>
                  </button>
                  <button
                    type="button"
                    className={`ultron-plus-item ${wakeWordEnabled ? 'active' : ''}`}
                    aria-label={wakeWordEnabled ? 'Wake Word ON ("Ultron")' : 'Wake Word OFF'}
                    onClick={toggleWakeWord}
                  >
                    <span>⚡</span>
                    <span>{wakeWordEnabled ? 'Wake: "Ultron"' : 'Wake: OFF'}</span>
                  </button>
                  {availableModels.length > 0 && (
                    <div className="ultron-plus-model">
                      <select
                        className="model-select-dropdown"
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                      >
                        <option value="">Auto-Route</option>
                        {availableModels.map((m) => (
                          <option key={`${m.provider}-${m.model}`} value={m.model}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="toolbar-right" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {(isSpeaking || isListening) && (
                <button
                  type="button"
                  className="companion-secondary"
                  style={{ padding: '6px 10px', fontSize: '11.5px' }}
                  onClick={() => {
                    stopSpeaking();
                    stopListening();
                  }}
                  title="Stop Ultron from speaking or listening (Esc)"
                >
                  ⏹ Stop
                </button>
              )}
              <button
                type="button"
                className="ultron-send-btn"
                onClick={() => void handleSubmit(input)}
                disabled={loading || (!input.trim() && attachedImages.length === 0)}
                title="Send message"
              >
                <span>Send →</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
