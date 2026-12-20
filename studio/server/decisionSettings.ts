import fs from 'node:fs';
import path from 'node:path';
import type {
  DecisionModelId,
  DecisionProviderId,
  DecisionSettingsPublic,
  DecisionTriageMode,
  DecisionTriageThresholds,
} from '../src/shared/types.ts';
import { writeJsonAtomic } from './atomicFs.ts';
import { getAssetCacheRoot } from './config.ts';

export interface StoredDecisionSettings {
  provider: DecisionProviderId;
  model: DecisionModelId;
  mode: DecisionTriageMode;
  thresholds: DecisionTriageThresholds;
  localApiKey?: string;
  updatedAt: string;
}

export interface DecisionSettingsPatch {
  provider?: unknown;
  model?: unknown;
  mode?: unknown;
  thresholds?: Partial<Record<keyof DecisionTriageThresholds, unknown>>;
  /** Pass non-empty string to set local BYOK key, null or "" to clear, omit to keep existing. */
  apiKey?: string | null;
}

export const DEFAULT_DECISION_THRESHOLDS: DecisionTriageThresholds = {
  spotlight: 0.55,
  fold: 0.52,
  scopeWarn: 1.8,
  matchNote: 0.65,
};

export function getDecisionSettingsPath(): string {
  return path.join(getAssetCacheRoot(), 'decision-settings.json');
}

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const num = typeof n === 'number' ? n : typeof n === 'string' && n.trim() ? Number(n) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)) * 1000) / 1000;
}

function normalizeProvider(v: unknown): DecisionProviderId {
  return v === 'none' || v === 'gemini' ? v : 'gemini';
}

function normalizeModel(v: unknown): DecisionModelId {
  return v === 'gemini-decision-1' || v === 'gemini-decision-2' ? v : 'gemini-decision-2';
}

function normalizeMode(v: unknown): DecisionTriageMode {
  return v === 'off' || v === 'manual' || v === 'auto' ? v : 'off';
}

function normalizeThresholds(
  raw: unknown,
  base: DecisionTriageThresholds = DEFAULT_DECISION_THRESHOLDS
): DecisionTriageThresholds {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    spotlight: clamp(obj.spotlight, 0.1, 0.99, base.spotlight),
    fold: clamp(obj.fold, 0.1, 0.99, base.fold),
    scopeWarn: clamp(obj.scopeWarn, 0.5, 2.9, base.scopeWarn),
    matchNote: clamp(obj.matchNote, 0.1, 0.99, base.matchNote),
  };
}

export function readStoredDecisionSettings(): StoredDecisionSettings {
  const filePath = getDecisionSettingsPath();
  const defaults: StoredDecisionSettings = {
    provider: 'gemini',
    model: 'gemini-decision-2',
    mode: 'off',
    thresholds: { ...DEFAULT_DECISION_THRESHOLDS },
    updatedAt: '',
  };
  try {
    if (!fs.existsSync(filePath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<StoredDecisionSettings>;
    const localApiKey =
      typeof raw.localApiKey === 'string' && raw.localApiKey.trim().length > 0
        ? raw.localApiKey.trim()
        : undefined;
    return {
      provider: normalizeProvider(raw.provider),
      model: normalizeModel(raw.model),
      mode: normalizeMode(raw.mode),
      thresholds: normalizeThresholds(raw.thresholds, DEFAULT_DECISION_THRESHOLDS),
      ...(localApiKey ? { localApiKey } : {}),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    };
  } catch {
    return defaults;
  }
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return '••••';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function resolveDecisionApiKey(
  env: NodeJS.ProcessEnv = process.env,
  stored?: StoredDecisionSettings
): { apiKey: string | null; source: 'env' | 'local' | 'none' } {
  const envKey = env.GEMINI_API_KEY?.trim();
  if (envKey) return { apiKey: envKey, source: 'env' };
  const s = stored ?? readStoredDecisionSettings();
  const localKey = s.localApiKey?.trim();
  if (localKey) return { apiKey: localKey, source: 'local' };
  return { apiKey: null, source: 'none' };
}

export function getPublicDecisionSettings(
  env: NodeJS.ProcessEnv = process.env
): DecisionSettingsPublic {
  const stored = readStoredDecisionSettings();
  const resolved = resolveDecisionApiKey(env, stored);
  return {
    provider: stored.provider,
    model: stored.model,
    mode: stored.mode,
    thresholds: stored.thresholds,
    apiKeySource: resolved.source,
    ...(resolved.apiKey ? { apiKeyMasked: maskApiKey(resolved.apiKey) } : {}),
    settingsPath: getDecisionSettingsPath(),
  };
}

export function updateDecisionSettings(
  patch: DecisionSettingsPatch,
  env: NodeJS.ProcessEnv = process.env
): DecisionSettingsPublic {
  const current = readStoredDecisionSettings();
  let nextLocalKey = current.localApiKey;
  if (patch.apiKey === null || patch.apiKey === '') {
    nextLocalKey = undefined;
  } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) {
    nextLocalKey = patch.apiKey.trim();
  }

  const next: StoredDecisionSettings = {
    provider: patch.provider !== undefined ? normalizeProvider(patch.provider) : current.provider,
    model: patch.model !== undefined ? normalizeModel(patch.model) : current.model,
    mode: patch.mode !== undefined ? normalizeMode(patch.mode) : current.mode,
    thresholds:
      patch.thresholds !== undefined
        ? normalizeThresholds(patch.thresholds, current.thresholds)
        : current.thresholds,
    ...(nextLocalKey ? { localApiKey: nextLocalKey } : {}),
    updatedAt: new Date().toISOString(),
  };

  const filePath = getDecisionSettingsPath();
  writeJsonAtomic(filePath, next);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Non-fatal on exotic filesystems
    }
  }
  return getPublicDecisionSettings(env);
}
