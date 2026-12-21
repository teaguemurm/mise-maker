import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  VoiceHostProbe,
  VoiceKeySource,
  VoiceProviderId,
  VoiceResolvedProvider,
  VoiceSettingsPublic,
} from '../src/shared/types.ts';
import { expandTilde, writeJsonAtomic } from './atomicFs.ts';
import { getAssetCacheRoot } from './config.ts';
import { maskApiKey, resolveDecisionApiKey } from './decisionSettings.ts';
import { getSystemCapabilities } from './ledger.ts';

export interface StoredVoiceSettings {
  provider: VoiceProviderId;
  language: string;
  localWhisperCommand?: string;
  localWhisperModel?: string;
  openaiApiKey?: string;
  groqApiKey?: string;
  geminiApiKey?: string;
  updatedAt: string;
}

export interface VoiceSettingsPatch {
  provider?: unknown;
  language?: unknown;
  localWhisperCommand?: string | null;
  localWhisperModel?: string | null;
  openaiApiKey?: string | null;
  groqApiKey?: string | null;
  geminiApiKey?: string | null;
}

const VALID_PROVIDERS = new Set<VoiceProviderId>([
  'auto',
  'local-whisper',
  'gemini',
  'openai',
  'groq',
  'browser',
]);

export function getVoiceSettingsPath(): string {
  return path.join(getAssetCacheRoot(), 'voice-settings.json');
}

function normalizeProvider(v: unknown): VoiceProviderId {
  return typeof v === 'string' && VALID_PROVIDERS.has(v as VoiceProviderId)
    ? (v as VoiceProviderId)
    : 'auto';
}

function normalizeLanguage(v: unknown): string {
  if (typeof v !== 'string') return 'auto';
  const clean = v.trim().toLowerCase();
  if (!clean || clean === 'auto') return 'auto';
  return /^[a-z]{2,3}(-[a-z0-9]{2,4})?$/.test(clean) ? clean : 'auto';
}

function normalizeOptionalString(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readStoredVoiceSettings(): StoredVoiceSettings {
  const filePath = getVoiceSettingsPath();
  const defaults: StoredVoiceSettings = {
    provider: 'auto',
    language: 'auto',
    updatedAt: '',
  };
  try {
    if (!fs.existsSync(filePath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<StoredVoiceSettings>;
    return {
      provider: normalizeProvider(raw.provider),
      language: normalizeLanguage(raw.language),
      ...(normalizeOptionalString(raw.localWhisperCommand)
        ? { localWhisperCommand: normalizeOptionalString(raw.localWhisperCommand) }
        : {}),
      ...(normalizeOptionalString(raw.localWhisperModel)
        ? { localWhisperModel: normalizeOptionalString(raw.localWhisperModel) }
        : {}),
      ...(normalizeOptionalString(raw.openaiApiKey)
        ? { openaiApiKey: normalizeOptionalString(raw.openaiApiKey) }
        : {}),
      ...(normalizeOptionalString(raw.groqApiKey)
        ? { groqApiKey: normalizeOptionalString(raw.groqApiKey) }
        : {}),
      ...(normalizeOptionalString(raw.geminiApiKey)
        ? { geminiApiKey: normalizeOptionalString(raw.geminiApiKey) }
        : {}),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    };
  } catch {
    return defaults;
  }
}

function commandRunnable(cmd: string, args: string[] = ['--help']): boolean {
  try {
    const res = spawnSync(cmd, args, { stdio: 'ignore', timeout: 2000 });
    return !res.error && (res.status === 0 || res.status === 1 || res.status === 2);
  } catch {
    return false;
  }
}

function detectDefaultWhisperModelPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const envModel = env.WHISPER_CPP_MODEL?.trim() || env.MISE_WHISPER_MODEL?.trim();
  if (envModel) {
    const expanded = expandTilde(envModel);
    if (fs.existsSync(expanded) && fs.statSync(expanded).isFile()) return expanded;
  }
  const home = os.homedir();
  const candidateDirs = [
    path.join(home, '.cache', 'whisper'),
    path.join(home, '.local', 'share', 'whisper'),
    path.join(home, '.local', 'share', 'whisper.cpp'),
    path.join(home, 'models'),
    '/usr/share/whisper.cpp',
    '/opt/homebrew/share/whisper-cpp',
  ];
  const preferredNames = [
    'ggml-base.en.bin',
    'ggml-base.bin',
    'ggml-small.en.bin',
    'ggml-small.bin',
    'ggml-tiny.en.bin',
    'ggml-tiny.bin',
    'ggml-medium.en.bin',
    'ggml-medium.bin',
  ];
  for (const dir of candidateDirs) {
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      for (const name of preferredNames) {
        const full = path.join(dir, name);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      }
      const entries = fs.readdirSync(dir);
      const anyGgml = entries.find((f) => /^ggml-.*\.bin$/i.test(f));
      if (anyGgml) {
        const full = path.join(dir, anyGgml);
        if (fs.statSync(full).isFile()) return full;
      }
    } catch {
      // ignore unreadable directories
    }
  }
  return null;
}

let cachedCliProbe: {
  cli: VoiceHostProbe['localCli'];
  command: string | null;
  checkedAt: number;
} | null = null;

export function clearVoiceProbeCache(): void {
  cachedCliProbe = null;
}

export function probeVoiceHost(
  stored: StoredVoiceSettings,
  opts?: { forceRefresh?: boolean; env?: NodeJS.ProcessEnv; probeOverride?: Partial<VoiceHostProbe> }
): VoiceHostProbe {
  const env = opts?.env ?? process.env;
  const hasFfmpeg =
    opts?.probeOverride?.hasFfmpeg !== undefined
      ? opts.probeOverride.hasFfmpeg
      : getSystemCapabilities(Boolean(opts?.forceRefresh)).hasFfmpeg;

  let localCli: VoiceHostProbe['localCli'] = null;
  let localCliCommand: string | null = null;

  if (opts?.probeOverride && 'localCli' in opts.probeOverride) {
    localCli = opts.probeOverride.localCli ?? null;
    localCliCommand = opts.probeOverride.localCliCommand ?? localCli;
  } else if (stored.localWhisperCommand) {
    const customCmd = expandTilde(stored.localWhisperCommand);
    if (commandRunnable(customCmd)) {
      const base = path.basename(customCmd).toLowerCase();
      localCli = base.includes('faster-whisper')
        ? 'faster-whisper'
        : base === 'whisper'
          ? 'whisper'
          : base.includes('whisper-cpp')
            ? 'whisper-cpp'
            : 'whisper-cli';
      localCliCommand = customCmd;
    }
  } else {
    const now = Date.now();
    if (!cachedCliProbe || opts?.forceRefresh || now - cachedCliProbe.checkedAt > 30_000) {
      const candidates: Array<{ kind: NonNullable<VoiceHostProbe['localCli']>; bin: string }> = [
        { kind: 'whisper-cli', bin: 'whisper-cli' },
        { kind: 'whisper-cpp', bin: 'whisper-cpp' },
        { kind: 'faster-whisper', bin: 'faster-whisper' },
        { kind: 'whisper', bin: 'whisper' },
      ];
      let foundKind: VoiceHostProbe['localCli'] = null;
      let foundBin: string | null = null;
      for (const cand of candidates) {
        if (commandRunnable(cand.bin)) {
          foundKind = cand.kind;
          foundBin = cand.bin;
          break;
        }
      }
      cachedCliProbe = { cli: foundKind, command: foundBin, checkedAt: now };
    }
    localCli = cachedCliProbe.cli;
    localCliCommand = cachedCliProbe.command;
  }

  let detectedModelPath: string | null = null;
  if (opts?.probeOverride && 'detectedModelPath' in opts.probeOverride) {
    detectedModelPath = opts.probeOverride.detectedModelPath ?? null;
  } else if (stored.localWhisperModel) {
    const expanded = expandTilde(stored.localWhisperModel);
    if (fs.existsSync(expanded) && fs.statSync(expanded).isFile()) {
      detectedModelPath = expanded;
    }
  } else {
    detectedModelPath = detectDefaultWhisperModelPath(env);
  }

  const requiresModelFile = localCli === 'whisper-cli' || localCli === 'whisper-cpp';
  const localWhisperReady =
    opts?.probeOverride?.localWhisperReady !== undefined
      ? opts.probeOverride.localWhisperReady
      : Boolean(localCli && localCliCommand && (!requiresModelFile || Boolean(detectedModelPath)));

  return {
    hasFfmpeg,
    localCli,
    localCliCommand,
    detectedModelPath,
    localWhisperReady,
  };
}

export function resolveVoiceApiKeys(
  env: NodeJS.ProcessEnv = process.env,
  stored?: StoredVoiceSettings
): {
  openai: { apiKey: string | null; source: VoiceKeySource };
  groq: { apiKey: string | null; source: VoiceKeySource };
  gemini: { apiKey: string | null; source: VoiceKeySource };
} {
  const s = stored ?? readStoredVoiceSettings();

  const openaiEnv = env.OPENAI_API_KEY?.trim();
  const openai = openaiEnv
    ? { apiKey: openaiEnv, source: 'env' as const }
    : s.openaiApiKey
      ? { apiKey: s.openaiApiKey, source: 'local' as const }
      : { apiKey: null, source: 'none' as const };

  const groqEnv = env.GROQ_API_KEY?.trim();
  const groq = groqEnv
    ? { apiKey: groqEnv, source: 'env' as const }
    : s.groqApiKey
      ? { apiKey: s.groqApiKey, source: 'local' as const }
      : { apiKey: null, source: 'none' as const };

  const geminiEnv = env.GEMINI_API_KEY?.trim();
  let gemini: { apiKey: string | null; source: VoiceKeySource };
  if (geminiEnv) {
    gemini = { apiKey: geminiEnv, source: 'env' };
  } else if (s.geminiApiKey) {
    gemini = { apiKey: s.geminiApiKey, source: 'local' };
  } else {
    const decisionKey = resolveDecisionApiKey(env);
    if (decisionKey.apiKey) {
      gemini = {
        apiKey: decisionKey.apiKey,
        source: decisionKey.source === 'env' ? 'env' : 'decision-settings',
      };
    } else {
      gemini = { apiKey: null, source: 'none' };
    }
  }

  return { openai, groq, gemini };
}

export function resolveActiveVoiceProvider(
  stored: StoredVoiceSettings,
  probe: VoiceHostProbe,
  keys: ReturnType<typeof resolveVoiceApiKeys>
): { activeProvider: VoiceResolvedProvider; availableProviders: VoiceResolvedProvider[] } {
  const availableProviders: VoiceResolvedProvider[] = [];
  if (probe.localWhisperReady) availableProviders.push('local-whisper');
  if (keys.openai.apiKey) availableProviders.push('openai');
  if (keys.groq.apiKey) availableProviders.push('groq');
  if (keys.gemini.apiKey) availableProviders.push('gemini');
  availableProviders.push('browser');

  if (stored.provider !== 'auto') {
    return { activeProvider: stored.provider, availableProviders };
  }
  return {
    activeProvider: availableProviders[0] || 'browser',
    availableProviders,
  };
}

export function getPublicVoiceSettings(opts?: {
  forceRefresh?: boolean;
  env?: NodeJS.ProcessEnv;
  probeOverride?: Partial<VoiceHostProbe>;
}): VoiceSettingsPublic {
  const env = opts?.env ?? process.env;
  const stored = readStoredVoiceSettings();
  const probe = probeVoiceHost(stored, opts);
  const keys = resolveVoiceApiKeys(env, stored);
  const { activeProvider, availableProviders } = resolveActiveVoiceProvider(stored, probe, keys);

  return {
    provider: stored.provider,
    activeProvider,
    language: stored.language,
    localWhisperCommand: stored.localWhisperCommand || '',
    localWhisperModel: stored.localWhisperModel || '',
    probe,
    keys: {
      openai: {
        source: keys.openai.source,
        ...(keys.openai.apiKey ? { masked: maskApiKey(keys.openai.apiKey) } : {}),
      },
      groq: {
        source: keys.groq.source,
        ...(keys.groq.apiKey ? { masked: maskApiKey(keys.groq.apiKey) } : {}),
      },
      gemini: {
        source: keys.gemini.source,
        ...(keys.gemini.apiKey ? { masked: maskApiKey(keys.gemini.apiKey) } : {}),
      },
    },
    availableProviders,
    settingsPath: getVoiceSettingsPath(),
  };
}

export function updateVoiceSettings(
  patch: VoiceSettingsPatch,
  opts?: { env?: NodeJS.ProcessEnv; probeOverride?: Partial<VoiceHostProbe> }
): VoiceSettingsPublic {
  const current = readStoredVoiceSettings();
  const applyNullableStr = (
    incoming: string | null | undefined,
    existing: string | undefined
  ): string | undefined => {
    if (incoming === null || incoming === '') return undefined;
    if (typeof incoming === 'string' && incoming.trim().length > 0) return incoming.trim();
    return existing;
  };

  const next: StoredVoiceSettings = {
    provider: patch.provider !== undefined ? normalizeProvider(patch.provider) : current.provider,
    language: patch.language !== undefined ? normalizeLanguage(patch.language) : current.language,
    updatedAt: new Date().toISOString(),
  };

  const cmd = applyNullableStr(patch.localWhisperCommand, current.localWhisperCommand);
  const model = applyNullableStr(patch.localWhisperModel, current.localWhisperModel);
  const openaiKey = applyNullableStr(patch.openaiApiKey, current.openaiApiKey);
  const groqKey = applyNullableStr(patch.groqApiKey, current.groqApiKey);
  const geminiKey = applyNullableStr(patch.geminiApiKey, current.geminiApiKey);

  if (cmd) next.localWhisperCommand = cmd;
  if (model) next.localWhisperModel = model;
  if (openaiKey) next.openaiApiKey = openaiKey;
  if (groqKey) next.groqApiKey = groqKey;
  if (geminiKey) next.geminiApiKey = geminiKey;

  const filePath = getVoiceSettingsPath();
  writeJsonAtomic(filePath, next);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Non-fatal on exotic filesystems
    }
  }
  clearVoiceProbeCache();
  return getPublicVoiceSettings({
    forceRefresh: true,
    env: opts?.env,
    probeOverride: opts?.probeOverride,
  });
}
