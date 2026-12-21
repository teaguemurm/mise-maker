import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  VoiceHostProbe,
  VoiceProviderId,
  VoiceTranscribeResult,
} from '../src/shared/types.ts';
import {
  probeVoiceHost,
  readStoredVoiceSettings,
  resolveActiveVoiceProvider,
  resolveVoiceApiKeys,
} from './voiceSettings.ts';

export const MAX_VOICE_AUDIO_BYTES = 25 * 1024 * 1024;

const ALLOWED_AUDIO_MIMES: Record<string, string> = {
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/flac': '.flac',
};

export interface ExecFileRunner {
  (
    file: string,
    args: string[],
    opts: { timeout: number; maxBuffer: number }
  ): Promise<{ stdout: string; stderr: string }>;
}

const defaultExecFile: ExecFileRunner = (file, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { ...opts, encoding: 'utf-8' }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || 'Command failed').trim();
        reject(Object.assign(new Error(msg), { code: (err as NodeJS.ErrnoException).code }));
      } else {
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });
  });

export function normalizeAudioMime(rawHeader: string | undefined): { mime: string; ext: string } | null {
  const base = String(rawHeader || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!base) return { mime: 'audio/webm', ext: '.webm' };
  const ext = ALLOWED_AUDIO_MIMES[base];
  if (!ext) return null;
  return { mime: base, ext };
}

function cleanTranscriptText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^\s*\[[0-9:.]+\s*-->\s*[0-9:.]+\]\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface TranscribeAudioOptions {
  buffer: Buffer;
  mimeType?: string;
  language?: string;
  providerOverride?: VoiceProviderId;
  env?: NodeJS.ProcessEnv;
  probeOverride?: Partial<VoiceHostProbe>;
  fetchImpl?: typeof fetch;
  execFileImpl?: ExecFileRunner;
}

async function transcribeWithOpenAiCompatible(args: {
  endpoint: string;
  apiKey: string;
  model: string;
  buffer: Buffer;
  mime: string;
  ext: string;
  language: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(args.buffer)], { type: args.mime });
  form.append('file', blob, `voice${args.ext}`);
  form.append('model', args.model);
  if (args.language && args.language !== 'auto') {
    form.append('language', args.language.split('-')[0]);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const resp = await args.fetchImpl(args.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${args.apiKey}`,
      },
      body: form,
      signal: controller.signal,
    });
    const rawText = await resp.text();
    if (!resp.ok) {
      let errMsg = rawText.slice(0, 260);
      try {
        const parsed = JSON.parse(rawText) as { error?: { message?: string } };
        if (parsed.error?.message) errMsg = parsed.error.message;
      } catch {
        // use raw text
      }
      throw Object.assign(new Error(`Transcription API error (${resp.status}): ${errMsg}`), {
        statusCode: resp.status >= 400 && resp.status < 500 ? 400 : 502,
      });
    }
    const parsed = JSON.parse(rawText) as { text?: string };
    return cleanTranscriptText(String(parsed.text || ''));
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeWithGemini(args: {
  apiKey: string;
  buffer: Buffer;
  mime: string;
  language: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const model = 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(args.apiKey)}`;
  const langInstruction =
    args.language && args.language !== 'auto'
      ? ` The speaker is speaking language code "${args.language}".`
      : '';
  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Transcribe the spoken audio verbatim as plain text. Output only the spoken words with standard punctuation—no timestamps, no markdown, no labels, and no commentary.${langInstruction} If the audio is silent or unintelligible, return an empty string.`,
          },
          {
            inlineData: {
              mimeType: args.mime,
              data: args.buffer.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 1024,
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const resp = await args.fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const rawText = await resp.text();
    if (!resp.ok) {
      let errMsg = rawText.slice(0, 260);
      try {
        const parsed = JSON.parse(rawText) as { error?: { message?: string } };
        if (parsed.error?.message) errMsg = parsed.error.message;
      } catch {
        // use raw text
      }
      throw Object.assign(new Error(`Gemini transcription error (${resp.status}): ${errMsg}`), {
        statusCode: resp.status >= 400 && resp.status < 500 ? 400 : 502,
      });
    }
    const parsed = JSON.parse(rawText) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const combined = (parsed.candidates?.[0]?.content?.parts || [])
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join(' ');
    return cleanTranscriptText(combined);
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeWithLocalWhisper(args: {
  probe: VoiceHostProbe;
  buffer: Buffer;
  ext: string;
  language: string;
  execFileImpl: ExecFileRunner;
}): Promise<string> {
  if (!args.probe.localCli || !args.probe.localCliCommand) {
    throw Object.assign(
      new Error('No local Whisper CLI found (install whisper-cli, faster-whisper, or whisper).'),
      { statusCode: 400 }
    );
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-voice-'));
  try {
    const rawPath = path.join(tmpDir, `input${args.ext}`);
    fs.writeFileSync(rawPath, args.buffer);

    let audioPath = rawPath;
    const needsWav = args.probe.localCli === 'whisper-cli' || args.probe.localCli === 'whisper-cpp';
    if (needsWav && args.ext !== '.wav') {
      if (!args.probe.hasFfmpeg) {
        throw Object.assign(
          new Error('ffmpeg is required to convert browser audio to 16kHz WAV for whisper-cli.'),
          { statusCode: 400 }
        );
      }
      const wavPath = path.join(tmpDir, 'input.wav');
      await args.execFileImpl(
        'ffmpeg',
        ['-y', '-i', rawPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
        { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
      );
      audioPath = wavPath;
    }

    if (args.probe.localCli === 'whisper-cli' || args.probe.localCli === 'whisper-cpp') {
      if (!args.probe.detectedModelPath) {
        throw Object.assign(
          new Error('Configure a local GGML Whisper model path (.bin) in Settings → Voice Dictation.'),
          { statusCode: 400 }
        );
      }
      const cliArgs = [
        '-m',
        args.probe.detectedModelPath,
        '-f',
        audioPath,
        '--no-timestamps',
      ];
      if (args.language && args.language !== 'auto') {
        cliArgs.push('-l', args.language.split('-')[0]);
      }
      const { stdout } = await args.execFileImpl(args.probe.localCliCommand, cliArgs, {
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return cleanTranscriptText(stdout);
    }

    // Python whisper / faster-whisper CLI writes a .txt file into output_dir
    const cliArgs = [audioPath, '--output_format', 'txt', '--output_dir', tmpDir];
    if (args.language && args.language !== 'auto') {
      cliArgs.push('--language', args.language.split('-')[0]);
    }
    const { stdout } = await args.execFileImpl(args.probe.localCliCommand, cliArgs, {
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const txtPath = path.join(tmpDir, `${path.basename(audioPath, path.extname(audioPath))}.txt`);
    if (fs.existsSync(txtPath)) {
      return cleanTranscriptText(fs.readFileSync(txtPath, 'utf-8'));
    }
    return cleanTranscriptText(stdout);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

export async function transcribeAudioBuffer(
  opts: TranscribeAudioOptions
): Promise<VoiceTranscribeResult> {
  const started = Date.now();
  if (!opts.buffer || opts.buffer.length === 0) {
    throw Object.assign(new Error('Audio recording is empty.'), { statusCode: 400 });
  }
  if (opts.buffer.length > MAX_VOICE_AUDIO_BYTES) {
    throw Object.assign(new Error('Audio recording exceeds 25 MB limit.'), { statusCode: 413 });
  }
  const normalized = normalizeAudioMime(opts.mimeType);
  if (!normalized) {
    throw Object.assign(new Error(`Unsupported audio content type: ${opts.mimeType}`), {
      statusCode: 415,
    });
  }

  const env = opts.env ?? process.env;
  const stored = readStoredVoiceSettings();
  const effectiveStored = opts.providerOverride
    ? { ...stored, provider: opts.providerOverride }
    : stored;
  const probe = probeVoiceHost(effectiveStored, { env, probeOverride: opts.probeOverride });
  const keys = resolveVoiceApiKeys(env, effectiveStored);
  const { activeProvider } = resolveActiveVoiceProvider(effectiveStored, probe, keys);
  const language = opts.language?.trim() || effectiveStored.language || 'auto';
  const fetchImpl = opts.fetchImpl ?? fetch;
  const execFileImpl = opts.execFileImpl ?? defaultExecFile;

  if (activeProvider === 'browser') {
    throw Object.assign(
      new Error(
        'No server transcription backend is configured. Use Browser Web Speech API or configure Local Whisper / API key in Settings → Voice Dictation.'
      ),
      { statusCode: 400 }
    );
  }

  let text = '';
  if (activeProvider === 'local-whisper') {
    text = await transcribeWithLocalWhisper({
      probe,
      buffer: opts.buffer,
      ext: normalized.ext,
      language,
      execFileImpl,
    });
  } else if (activeProvider === 'openai') {
    if (!keys.openai.apiKey) {
      throw Object.assign(new Error('OpenAI API key is not configured.'), { statusCode: 400 });
    }
    text = await transcribeWithOpenAiCompatible({
      endpoint: 'https://api.openai.com/v1/audio/transcriptions',
      apiKey: keys.openai.apiKey,
      model: 'gpt-4o-mini-transcribe',
      buffer: opts.buffer,
      mime: normalized.mime,
      ext: normalized.ext,
      language,
      fetchImpl,
    });
  } else if (activeProvider === 'groq') {
    if (!keys.groq.apiKey) {
      throw Object.assign(new Error('Groq API key is not configured.'), { statusCode: 400 });
    }
    text = await transcribeWithOpenAiCompatible({
      endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
      apiKey: keys.groq.apiKey,
      model: 'whisper-large-v3-turbo',
      buffer: opts.buffer,
      mime: normalized.mime,
      ext: normalized.ext,
      language,
      fetchImpl,
    });
  } else if (activeProvider === 'gemini') {
    if (!keys.gemini.apiKey) {
      throw Object.assign(new Error('Gemini API key is not configured.'), { statusCode: 400 });
    }
    text = await transcribeWithGemini({
      apiKey: keys.gemini.apiKey,
      buffer: opts.buffer,
      mime: normalized.mime,
      language,
      fetchImpl,
    });
  }

  return {
    ok: true,
    text,
    provider: activeProvider,
    durationMs: Date.now() - started,
  };
}
