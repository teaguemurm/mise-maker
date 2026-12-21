import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceResolvedProvider, VoiceSettingsPublic } from '../shared/types.ts';

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: { transcript?: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getBrowserSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function appendTranscript(current: string, spoken: string): string {
  const clean = spoken.trim();
  if (!clean) return current;
  if (!current || !current.trim()) return clean;
  if (/[\s\n]$/.test(current)) return `${current}${clean}`;
  return `${current} ${clean}`;
}

export function formatProviderLabel(provider: VoiceResolvedProvider): string {
  switch (provider) {
    case 'local-whisper':
      return 'Local Whisper';
    case 'gemini':
      return 'Gemini';
    case 'openai':
      return 'OpenAI';
    case 'groq':
      return 'Groq';
    case 'browser':
      return 'Browser Speech';
  }
}

// Module-level cache so multiple mic buttons share one /api/voice/settings fetch
let cachedVoiceSettings: VoiceSettingsPublic | null = null;
let inflightSettingsFetch: Promise<VoiceSettingsPublic | null> | null = null;
const settingsListeners = new Set<(s: VoiceSettingsPublic | null) => void>();

export function publishVoiceSettings(next: VoiceSettingsPublic | null): void {
  cachedVoiceSettings = next;
  for (const fn of settingsListeners) {
    try {
      fn(next);
    } catch {
      // ignore subscriber error
    }
  }
}

export async function loadVoiceSettings(forceRefresh = false): Promise<VoiceSettingsPublic | null> {
  if (!forceRefresh && cachedVoiceSettings) return cachedVoiceSettings;
  if (!forceRefresh && inflightSettingsFetch) return inflightSettingsFetch;
  const req = fetch(`/api/voice/settings${forceRefresh ? '?refresh=1' : ''}`)
    .then((r) => (r.ok ? (r.json() as Promise<VoiceSettingsPublic>) : null))
    .then((data) => {
      if (data) publishVoiceSettings(data);
      return data;
    })
    .catch(() => null)
    .finally(() => {
      if (inflightSettingsFetch === req) inflightSettingsFetch = null;
    });
  inflightSettingsFetch = req;
  return req;
}

export function useVoiceSettings(): {
  settings: VoiceSettingsPublic | null;
  loading: boolean;
  refresh: (force?: boolean) => Promise<VoiceSettingsPublic | null>;
} {
  const [settings, setSettings] = useState<VoiceSettingsPublic | null>(cachedVoiceSettings);
  const [loading, setLoading] = useState<boolean>(!cachedVoiceSettings);

  useEffect(() => {
    const onUpdate = (next: VoiceSettingsPublic | null) => setSettings(next);
    settingsListeners.add(onUpdate);
    if (!cachedVoiceSettings) {
      setLoading(true);
      void loadVoiceSettings(false).finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
    return () => {
      settingsListeners.delete(onUpdate);
    };
  }, []);

  const refresh = useCallback(async (force = true) => {
    setLoading(true);
    try {
      return await loadVoiceSettings(force);
    } finally {
      setLoading(false);
    }
  }, []);

  return { settings, loading, refresh };
}

export type VoiceDictationState = 'idle' | 'recording' | 'transcribing';

export interface UseVoiceDictationOptions {
  onTranscript: (text: string) => void;
  onInterim?: (text: string) => void;
  maxDurationSec?: number;
}

export interface UseVoiceDictationResult {
  state: VoiceDictationState;
  elapsedSec: number;
  error: string | null;
  activeProvider: VoiceResolvedProvider;
  browserSpeechSupported: boolean;
  mediaRecorderSupported: boolean;
  canRecord: boolean;
  start: () => Promise<void>;
  stop: () => void;
  toggle: () => void;
  clearError: () => void;
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // continue
    }
  }
  return '';
}

export function useVoiceDictation({
  onTranscript,
  onInterim,
  maxDurationSec = 120,
}: UseVoiceDictationOptions): UseVoiceDictationResult {
  const { settings } = useVoiceSettings();
  const [state, setState] = useState<VoiceDictationState>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  const onInterimRef = useRef(onInterim);
  onInterimRef.current = onInterim;

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRef = useRef<SpeechRecognitionInstance | null>(null);
  const speechFinalChunksRef = useRef<string[]>([]);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const stateRef = useRef<VoiceDictationState>('idle');
  stateRef.current = state;

  const browserSpeechSupported = Boolean(getBrowserSpeechRecognitionCtor());
  const mediaRecorderSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const activeProvider: VoiceResolvedProvider = settings?.activeProvider || 'browser';
  const canRecord =
    activeProvider === 'browser' ? browserSpeechSupported : mediaRecorderSupported;

  const clearTimersAndTracks = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        // ignore
      }
      try {
        speechRef.current?.abort();
      } catch {
        // ignore
      }
      clearTimersAndTracks();
    };
  }, [clearTimersAndTracks]);

  const stop = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        clearTimersAndTracks();
        if (mountedRef.current) setState('idle');
      }
      return;
    }
    if (speechRef.current) {
      try {
        speechRef.current.stop();
      } catch {
        speechRef.current = null;
        if (mountedRef.current) setState('idle');
      }
      return;
    }
    clearTimersAndTracks();
    if (mountedRef.current) setState('idle');
  }, [clearTimersAndTracks]);

  const startElapsedClock = useCallback(() => {
    setElapsedSec(0);
    const startedAt = Date.now();
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      if (mountedRef.current) setElapsedSec(secs);
      if (secs >= maxDurationSec) {
        stop();
      }
    }, 250);
  }, [maxDurationSec, stop]);

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle') return;
    setError(null);
    onInterimRef.current?.('');

    // Ensure latest settings are loaded before choosing backend
    const latest = settings ?? (await loadVoiceSettings(false));
    const provider: VoiceResolvedProvider = latest?.activeProvider || 'browser';
    const lang = latest?.language || 'auto';

    if (provider === 'browser') {
      const Ctor = getBrowserSpeechRecognitionCtor();
      if (!Ctor) {
        setError(
          'Browser Web Speech API is unavailable here. Configure Local Whisper or an API key in Settings → Studio → Voice Dictation.'
        );
        return;
      }
      try {
        const rec = new Ctor();
        rec.continuous = true;
        rec.interimResults = true;
        if (lang && lang !== 'auto') rec.lang = lang;
        speechFinalChunksRef.current = [];
        rec.onresult = (ev) => {
          let interim = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const r = ev.results[i];
            const txt = String(r?.[0]?.transcript || '').trim();
            if (!txt) continue;
            if (r.isFinal) {
              speechFinalChunksRef.current.push(txt);
            } else {
              interim = interim ? `${interim} ${txt}` : txt;
            }
          }
          onInterimRef.current?.(interim);
        };
        rec.onerror = (ev) => {
          const code = ev.error || 'unknown';
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            setError('Microphone permission denied.');
          } else if (code === 'network') {
            setError(
              'Browser speech service unavailable offline. Configure Local Whisper or an API key in Settings → Studio → Voice Dictation.'
            );
          } else if (code !== 'no-speech' && code !== 'aborted') {
            setError(`Speech recognition error: ${code}`);
          }
        };
        rec.onend = () => {
          if (timerRef.current !== null) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
          }
          speechRef.current = null;
          onInterimRef.current?.('');
          const combined = speechFinalChunksRef.current.join(' ').trim();
          speechFinalChunksRef.current = [];
          if (mountedRef.current) {
            setState('idle');
            if (combined) {
              onTranscriptRef.current(combined);
            }
          }
        };
        speechRef.current = rec;
        setState('recording');
        startElapsedClock();
        rec.start();
      } catch (err) {
        speechRef.current = null;
        setState('idle');
        setError(err instanceof Error ? err.message : 'Could not start speech recognition.');
      }
      return;
    }

    // Server-side provider: record via MediaRecorder and POST to /api/voice/transcribe
    if (!mediaRecorderSupported) {
      setError('Audio recording is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const preferredMime = pickRecorderMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        clearTimersAndTracks();
        mediaRecorderRef.current = null;
        if (mountedRef.current) {
          setState('idle');
          setError('Audio recording error.');
        }
      };

      recorder.onstop = async () => {
        clearTimersAndTracks();
        mediaRecorderRef.current = null;
        const mimeType = recorder.mimeType || preferredMime || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mimeType });
        chunksRef.current = [];
        if (!mountedRef.current) return;
        if (blob.size === 0) {
          setState('idle');
          return;
        }
        setState('transcribing');
        try {
          const headers: Record<string, string> = {
            'Content-Type': mimeType.split(';')[0] || 'audio/webm',
          };
          if (lang && lang !== 'auto') {
            headers['X-Voice-Language'] = lang;
          }
          const resp = await fetch('/api/voice/transcribe', {
            method: 'POST',
            headers,
            body: blob,
          });
          const data = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            text?: string;
            error?: string;
          };
          if (!mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setError(data.error || `Transcription failed (HTTP ${resp.status})`);
          } else if (data.text && data.text.trim()) {
            onTranscriptRef.current(data.text.trim());
          }
        } catch (err) {
          if (mountedRef.current) {
            setError(err instanceof Error ? err.message : 'Transcription request failed.');
          }
        } finally {
          if (mountedRef.current) setState('idle');
        }
      };

      mediaRecorderRef.current = recorder;
      setState('recording');
      startElapsedClock();
      recorder.start(250);
    } catch (err) {
      clearTimersAndTracks();
      setState('idle');
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setError('Microphone permission denied.');
      } else if (name === 'NotFoundError') {
        setError('No microphone detected.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not access microphone.');
      }
    }
  }, [settings, mediaRecorderSupported, clearTimersAndTracks, startElapsedClock]);

  const toggle = useCallback(() => {
    if (stateRef.current === 'recording') {
      stop();
    } else if (stateRef.current === 'idle') {
      void start();
    }
  }, [start, stop]);

  const clearError = useCallback(() => setError(null), []);

  return {
    state,
    elapsedSec,
    error,
    activeProvider,
    browserSpeechSupported,
    mediaRecorderSupported,
    canRecord,
    start,
    stop,
    toggle,
    clearError,
  };
}
