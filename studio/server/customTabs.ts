import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import * as esbuild from 'esbuild';
import { MISE_MAKER_SDK_EXPORTS } from '../src/shared/capabilities.ts';
import type {
  CustomTabManifest,
  CustomTabMcpMeta,
  CustomTabMcpReadiness,
  CustomTabRuntimeError,
  ReviewLedger,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { listAllTuningFiles, readTuningFile } from './gameData.ts';
import { resolveContainedPath } from './security.ts';
import { SseClientHub } from './sseWatcher.ts';

const TAB_EXT_RE = /\.(tsx|ts|jsx|js)$/i;
const IGNORE_FILE_RE = /(^_|^\.|\.test\.[a-z]+$|\.d\.ts$)/i;
const VALID_TAB_ID_RE = /^[a-z0-9][a-z0-9-_]{0,48}$/;
const MAX_CACHE_ENTRIES = 128;
const IMPORT_EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'];

interface CompiledTabEntry {
  manifest: CustomTabManifest;
  fullPath: string;
  code: string;
  inputMtimes: Map<string, number>;
}

const compileCache = new Map<string, CompiledTabEntry>();
const runtimeErrors = new Map<string, CustomTabRuntimeError>();
const lastSeenMtime = new Map<string, number>();

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function clearCustomTabsCachesForGameDir(gameDir: string): void {
  const canon = canonicalGameDir(gameDir);
  const norm = process.platform === 'win32' ? canon.toLowerCase() : canon;
  const prefix = norm.endsWith(path.sep) ? norm : norm + path.sep;
  for (const key of Array.from(compileCache.keys())) {
    const normKey = process.platform === 'win32' ? key.toLowerCase() : key;
    if (normKey.startsWith(prefix)) compileCache.delete(key);
  }
  for (const key of Array.from(lastSeenMtime.keys())) {
    const normKey = process.platform === 'win32' ? key.toLowerCase() : key;
    if (normKey.startsWith(prefix)) lastSeenMtime.delete(key);
  }
  const errPrefix = `${canon}::`;
  for (const key of Array.from(runtimeErrors.keys())) {
    if (key.startsWith(errPrefix)) runtimeErrors.delete(key);
  }
}

function canonicalGameDir(gameDir: string): string {
  const resolved = path.resolve(gameDir);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function runtimeErrorKey(gameDir: string, tabId: string): string {
  return `${canonicalGameDir(gameDir)}::${tabId}`;
}

export function reportCustomTabRuntimeError(
  gameDir: string,
  tabId: string,
  message: string
): CustomTabRuntimeError {
  const cleanId = tabId.trim();
  const entry: CustomTabRuntimeError = {
    message: String(message || 'Unknown custom tab runtime error').slice(0, 4000),
    reportedAt: new Date().toISOString(),
  };
  setBoundedMap(runtimeErrors, runtimeErrorKey(gameDir, cleanId), entry);
  return entry;
}

export function clearCustomTabRuntimeError(gameDir: string, tabId: string): void {
  runtimeErrors.delete(runtimeErrorKey(gameDir, tabId.trim()));
}

export function clearAllCustomTabRuntimeErrors(gameDir?: string): void {
  if (!gameDir) {
    runtimeErrors.clear();
    return;
  }
  const prefix = `${canonicalGameDir(gameDir)}::`;
  for (const k of runtimeErrors.keys()) {
    if (k.startsWith(prefix)) runtimeErrors.delete(k);
  }
}

export function getCustomTabRuntimeError(
  gameDir: string,
  tabId: string
): CustomTabRuntimeError | null {
  return runtimeErrors.get(runtimeErrorKey(gameDir, tabId.trim())) || null;
}

function humanizeSlug(slug: string): string {
  return (
    slug
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim() || 'Custom Tab'
  );
}

function slugFromFilename(fileName: string): string {
  const stem = fileName.replace(TAB_EXT_RE, '');
  const slug = stem
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug;
}

function extractBalancedObjectBody(source: string, openBraceIdx: number): string {
  if (openBraceIdx < 0 || source[openBraceIdx] !== '{') return '';
  let depth = 0;
  let inQuote: string | null = null;
  let escaped = false;
  for (let i = openBraceIdx; i < source.length; i++) {
    const ch = source[i];
    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(openBraceIdx + 1, i);
      }
    }
  }
  return '';
}

function readStringField(block: string, key: string): string | undefined {
  const m = block.match(new RegExp(`\\b${key}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1`));
  if (!m?.[2]) return undefined;
  return m[2].replace(/\\(['"`\\])/g, '$1').trim() || undefined;
}

function readStringArrayField(block: string, key: string): string[] | undefined {
  const m = block.match(new RegExp(`\\b${key}\\s*:\\s*\\[([\\s\\S]*?)\\]`));
  if (!m?.[1]) return undefined;
  const items: string[] = [];
  const itemRe = /(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  let im: RegExpExecArray | null;
  while ((im = itemRe.exec(m[1])) !== null) {
    const v = im[2].replace(/\\(['"`\\])/g, '$1').trim();
    if (v) items.push(v);
  }
  return items.length > 0 ? Array.from(new Set(items)) : undefined;
}

function extractStaticTabMeta(
  source: string,
  fallbackId: string
): { id: string; label: string; description: string; mcp?: CustomTabMcpMeta } {
  const declMatch = source.match(/export\s+const\s+tabMeta\s*(?::[^=]+)?=\s*\{/);
  const block = declMatch && declMatch.index !== undefined
    ? extractBalancedObjectBody(source, declMatch.index + declMatch[0].length - 1)
    : '';
  const rawId = readStringField(block, 'id');
  const id = rawId && VALID_TAB_ID_RE.test(rawId) ? rawId : fallbackId;
  const label = readStringField(block, 'label') || humanizeSlug(id);
  const description = readStringField(block, 'description') || `Per-game custom tab (${fallbackId})`;

  let mcp: CustomTabMcpMeta | undefined;
  const mcpMatch = block.match(/\bmcp\s*:\s*\{/);
  if (mcpMatch && mcpMatch.index !== undefined) {
    const mcpBlock = extractBalancedObjectBody(block, mcpMatch.index + mcpMatch[0].length - 1);
    const parsed: CustomTabMcpMeta = {
      ...(readStringField(mcpBlock, 'whenToUse') ? { whenToUse: readStringField(mcpBlock, 'whenToUse') } : {}),
      ...(readStringArrayField(mcpBlock, 'dataFiles') ? { dataFiles: readStringArrayField(mcpBlock, 'dataFiles') } : {}),
      ...(readStringField(mcpBlock, 'reviewKeys') ? { reviewKeys: readStringField(mcpBlock, 'reviewKeys') } : {}),
      ...(readStringArrayField(mcpBlock, 'suggestedActions')
        ? { suggestedActions: readStringArrayField(mcpBlock, 'suggestedActions') }
        : {}),
      ...(readStringField(mcpBlock, 'llmGuidance') ? { llmGuidance: readStringField(mcpBlock, 'llmGuidance') } : {}),
    };
    if (Object.keys(parsed).length > 0) {
      mcp = parsed;
    }
  }

  return { id, label, description, ...(mcp ? { mcp } : {}) };
}

function inferDataFilesFromSource(source: string): string[] {
  const found = new Set<string>();
  const re = /\buseGameData(?:\s*<[^>]*>)?\s*\(\s*(['"`])([^'"`]+)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const val = m[2].trim();
    if (val) found.add(val);
  }
  return Array.from(found);
}

function detectCustomReviewUsage(source: string): boolean {
  return /\buseCustomReview\s*\(/.test(source);
}

function findMcpCompanionFile(gameDir: string, tabsDir: string, tabId: string): string | null {
  for (const ext of ['.ts', '.js', '.mjs']) {
    const candidate = `_${tabId}.mcp${ext}`;
    const full = path.join(tabsDir, candidate);
    if (!fs.existsSync(full)) continue;
    try {
      resolveContainedPath(gameDir, full, {
        label: 'custom tab MCP companion',
        allowRoot: false,
        rejectSymlinkLeaf: true,
      });
      return `.mise-maker/tabs/${candidate}`;
    } catch {
      return null;
    }
  }
  return null;
}

export function evaluateCustomTabMcpReadiness(manifest: CustomTabManifest): CustomTabMcpReadiness {
  const zeroCompileErrors = !manifest.compileError;
  const zeroRuntimeErrors = !manifest.runtimeError;
  const hasDescription =
    Boolean(manifest.description?.trim()) &&
    !/^Per-game custom tab \(/.test(manifest.description.trim());
  const hasWhenToUse = Boolean(manifest.mcp?.whenToUse?.trim());
  const effectiveDataFiles = Array.from(
    new Set([...(manifest.mcp?.dataFiles || []), ...(manifest.inferredDataFiles || [])])
  );
  const hasDataFiles = effectiveDataFiles.length > 0;
  const usesCustomReview = Boolean(manifest.usesCustomReview);

  const suggestions: string[] = [];
  if (!zeroCompileErrors) {
    suggestions.push('Fix the esbuild compileError so the tab hot-reloads cleanly.');
  }
  if (!zeroRuntimeErrors) {
    suggestions.push('Fix the browser runtime error captured by CustomTabBoundary.');
  }
  if (!hasDescription) {
    suggestions.push('Set a concise, game-specific tabMeta.description explaining what this tab inspects.');
  }
  if (!hasWhenToUse) {
    suggestions.push('Add tabMeta.mcp.whenToUse so LLMs know when to consult this tab via MCP.');
  }
  if (!hasDataFiles) {
    suggestions.push('Declare tabMeta.mcp.dataFiles (or pass an initial file to useGameData) so MCP links this tab to its data files.');
  }
  if (!usesCustomReview) {
    suggestions.push('Wire useCustomReview(tabMeta.id, ctx.ledgerApi) so human verdicts in this tab flow into docs/review_ledger.json and MCP.');
  }

  let score = 0;
  if (zeroCompileErrors) score += 30;
  if (zeroRuntimeErrors) score += 20;
  if (hasDescription) score += 10;
  if (hasWhenToUse) score += 20;
  if (hasDataFiles) score += 10;
  if (usesCustomReview) score += 10;

  const ready = zeroCompileErrors && zeroRuntimeErrors && hasDescription && hasWhenToUse;

  return {
    ready,
    score,
    checks: {
      zeroCompileErrors,
      zeroRuntimeErrors,
      hasDescription,
      hasWhenToUse,
      hasDataFiles,
      usesCustomReview,
    },
    suggestions,
  };
}

const miseMakerSdkPlugin: esbuild.Plugin = {
  name: 'mise-maker-sdk-shim',
  setup(build) {
    build.onResolve({ filter: /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|@mise-maker\/sdk)$/ }, (args) => ({
      path: args.path,
      namespace: 'mise-maker-sdk-shim',
    }));

    build.onLoad({ filter: /.*/, namespace: 'mise-maker-sdk-shim' }, (args) => {
      if (args.path === 'react') {
        return {
          contents: [
            'const React = window.__MISE_MAKER_SDK__.React;',
            'export default React;',
            'export const {',
            '  useState, useEffect, useMemo, useCallback, useRef, useReducer,',
            '  useContext, useId, useLayoutEffect, useTransition, useDeferredValue,',
            '  createContext, createElement, cloneElement, isValidElement,',
            '  Fragment, memo, forwardRef, Suspense, Component,',
            '} = React;',
          ].join('\n'),
          loader: 'js',
        };
      }
      if (args.path === 'react/jsx-runtime' || args.path === 'react/jsx-dev-runtime') {
        return {
          contents: [
            'const rt = window.__MISE_MAKER_SDK__.jsxRuntime;',
            'export const { jsx, jsxs, Fragment } = rt;',
            'export const jsxDEV = rt.jsx;',
          ].join('\n'),
          loader: 'js',
        };
      }
      if (args.path === '@mise-maker/sdk') {
        return {
          contents: [
            'const sdk = window.__MISE_MAKER_SDK__;',
            'export default sdk;',
            `export const { ${MISE_MAKER_SDK_EXPORTS.join(', ')} } = sdk;`,
          ].join('\n'),
          loader: 'js',
        };
      }
      return null;
    });
  },
};

function resolveContainedImportPath(rootDir: string, resolveDir: string, spec: string): string {
  const baseCandidate = path.isAbsolute(spec) ? path.resolve(spec) : path.resolve(resolveDir || rootDir, spec);
  const tryPaths: string[] = [];
  for (const ext of IMPORT_EXTS) {
    tryPaths.push(baseCandidate + ext);
  }
  for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs']) {
    tryPaths.push(path.join(baseCandidate, `index${ext}`));
  }
  // Verify the raw base candidate itself cannot escape rootDir before probing extensions.
  resolveContainedPath(rootDir, baseCandidate, {
    label: 'custom tab import',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  for (const candidate of tryPaths) {
    if (fs.existsSync(candidate)) {
      const stat = fs.lstatSync(candidate);
      if (stat.isDirectory()) continue;
      return resolveContainedPath(rootDir, candidate, {
        label: 'custom tab import',
        allowRoot: false,
        rejectSymlinkLeaf: true,
      });
    }
  }
  return resolveContainedPath(rootDir, baseCandidate, {
    label: 'custom tab import',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
}

function createContainmentPlugin(rootDir: string, mode: 'browser' | 'node'): esbuild.Plugin {
  return {
    name: `mise-maker-containment-${mode}`,
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point' || args.namespace === 'mise-maker-sdk-shim') {
          return null;
        }
        const spec = args.path;
        if (mode === 'browser' && /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|@mise-maker\/sdk)$/.test(spec)) {
          return null;
        }
        const isRelativeOrAbs =
          spec.startsWith('./') ||
          spec.startsWith('../') ||
          path.isAbsolute(spec) ||
          /^[a-zA-Z]:[\\/]/.test(spec);
        if (!isRelativeOrAbs) {
          if (mode === 'node' && spec.startsWith('node:')) {
            return { path: spec, external: true };
          }
          return {
            errors: [
              {
                text: `Disallowed bare import '${spec}' in custom tab (${
                  mode === 'browser' ? 'only react and @mise-maker/sdk are available' : 'use relative imports within the project'
                }).`,
              },
            ],
          };
        }
        try {
          const contained = resolveContainedImportPath(rootDir, args.resolveDir, spec);
          return { path: contained };
        } catch (err) {
          return {
            errors: [
              {
                text: err instanceof Error ? err.message : `Import denied: ${spec}`,
              },
            ],
          };
        }
      });
    },
  };
}

export function getCustomTabsDir(ctx: ResolvedStudioContext): string {
  return path.join(ctx.gameDir, '.mise-maker', 'tabs');
}

async function compileCustomTabFile(
  gameDir: string,
  tabsDir: string,
  fullPath: string,
  relFile: string
): Promise<CompiledTabEntry | null> {
  let stat: fs.Stats;
  let safeFullPath: string;
  try {
    safeFullPath = resolveContainedPath(gameDir, fullPath, {
      label: 'custom tab file',
      allowRoot: false,
      rejectSymlinkLeaf: true,
    });
    stat = fs.statSync(safeFullPath);
  } catch {
    return null;
  }
  const prevMtime = lastSeenMtime.get(safeFullPath);
  const cached = compileCache.get(safeFullPath);

  const enrich = (entry: CompiledTabEntry): CompiledTabEntry => {
    const rtErr = getCustomTabRuntimeError(gameDir, entry.manifest.id);
    const companionFile = findMcpCompanionFile(gameDir, tabsDir, entry.manifest.id);
    const manifest: CustomTabManifest = {
      ...entry.manifest,
      hasMcpCompanion: Boolean(companionFile),
      ...(companionFile ? { mcpCompanionFile: companionFile } : { mcpCompanionFile: undefined }),
      runtimeError: rtErr,
    };
    manifest.mcpReadiness = evaluateCustomTabMcpReadiness(manifest);
    return { ...entry, manifest };
  };

  if (cached && cached.manifest.mtimeMs === stat.mtimeMs) {
    let inputsFresh = true;
    for (const [depPath, depMtime] of cached.inputMtimes) {
      try {
        if (fs.statSync(depPath).mtimeMs !== depMtime) {
          inputsFresh = false;
          break;
        }
      } catch {
        inputsFresh = false;
        break;
      }
    }
    if (inputsFresh) {
      return enrich(cached);
    }
  }

  let source: string;
  try {
    source = fs.readFileSync(safeFullPath, 'utf-8');
  } catch {
    return null;
  }
  const fallbackId = slugFromFilename(path.basename(safeFullPath));
  const meta = extractStaticTabMeta(source, fallbackId);
  const inferredDataFiles = inferDataFilesFromSource(source);
  const usesCustomReview = detectCustomReviewUsage(source);

  if (prevMtime !== undefined && prevMtime !== stat.mtimeMs) {
    clearCustomTabRuntimeError(gameDir, meta.id);
  }
  setBoundedMap(lastSeenMtime, safeFullPath, stat.mtimeMs);

  try {
    const result = await esbuild.build({
      entryPoints: [safeFullPath],
      bundle: true,
      metafile: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      target: 'es2022',
      write: false,
      sourcemap: 'inline',
      plugins: [miseMakerSdkPlugin, createContainmentPlugin(gameDir, 'browser')],
    });
    const code = result.outputFiles?.[0]?.text || '';
    const inputMtimes = new Map<string, number>();
    for (const inp of Object.keys(result.metafile?.inputs || {})) {
      const absInp = path.resolve(inp);
      try {
        inputMtimes.set(absInp, fs.statSync(absInp).mtimeMs);
      } catch {
        // ignore virtual inputs (e.g. @mise-maker/sdk shim)
      }
    }
    const entry: CompiledTabEntry = {
      manifest: {
        id: meta.id,
        label: meta.label,
        description: meta.description,
        file: relFile,
        mtimeMs: stat.mtimeMs,
        ...(meta.mcp ? { mcp: meta.mcp } : {}),
        inferredDataFiles,
        usesCustomReview,
      },
      fullPath: safeFullPath,
      code,
      inputMtimes,
    };
    setBoundedMap(compileCache, safeFullPath, entry);
    return enrich(entry);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const entry: CompiledTabEntry = {
      manifest: {
        id: meta.id,
        label: meta.label,
        description: meta.description,
        file: relFile,
        mtimeMs: stat.mtimeMs,
        compileError: message,
        ...(meta.mcp ? { mcp: meta.mcp } : {}),
        inferredDataFiles,
        usesCustomReview,
      },
      fullPath: safeFullPath,
      code: `export const tabMeta = ${JSON.stringify(meta)};\nexport default function BrokenTab() { throw new Error(${JSON.stringify(message)}); }\n`,
      inputMtimes: new Map([[safeFullPath, stat.mtimeMs]]),
    };
    setBoundedMap(compileCache, safeFullPath, entry);
    return enrich(entry);
  }
}

const MCP_COMPANION_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');

const pending = new Map();
let nextId = 1;

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  const waiter = pending.get(msg.id);
  if (!waiter) return;
  pending.delete(msg.id);
  if (msg.ok) waiter.resolve(msg.value);
  else waiter.reject(new Error(msg.error || 'RPC error'));
});

function readData(rel) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'readData', id, rel: String(rel ?? '') });
  });
}

(async () => {
  try {
    const dataUrl = 'data:text/javascript;base64,' + Buffer.from(workerData.code, 'utf-8').toString('base64');
    const mod = await import(dataUrl);
    const fn = typeof mod.summarize === 'function' ? mod.summarize : (typeof mod.default === 'function' ? mod.default : null);
    if (!fn) {
      parentPort.postMessage({
        type: 'done',
        ok: false,
        error: 'Companion module must export a \`summarize(ctx)\` function (or default function).',
      });
      return;
    }
    const helperCtx = {
      gameDir: workerData.gameDir,
      dataDir: workerData.dataDir,
      tabId: workerData.tabId,
      listDataFiles: () => workerData.dataFiles,
      readData,
      customReviews: workerData.customReviews || {},
      ledger: workerData.ledger,
    };
    const summary = await fn(helperCtx);
    parentPort.postMessage({ type: 'done', ok: true, summary });
  } catch (err) {
    parentPort.postMessage({
      type: 'done',
      ok: false,
      error: err && err.message ? String(err.message) : String(err),
    });
  }
})();
`;

export async function runCustomTabMcpSummary(
  ctx: ResolvedStudioContext,
  tabId: string,
  ledger: ReviewLedger
): Promise<{
  available: boolean;
  companionFile?: string;
  summary?: unknown;
  error?: string;
}> {
  const cleanId = tabId.trim();
  if (!VALID_TAB_ID_RE.test(cleanId)) {
    return { available: false, error: `Invalid tab ID: ${tabId}` };
  }
  const tabsDir = getCustomTabsDir(ctx);
  if (!fs.existsSync(tabsDir)) return { available: false };
  try {
    resolveContainedPath(ctx.gameDir, tabsDir, {
      label: 'custom tabs dir',
      allowRoot: false,
      rejectSymlinkLeaf: true,
    });
  } catch {
    return { available: false, error: 'Custom tabs directory escapes project root.' };
  }
  const companionRel = findMcpCompanionFile(ctx.gameDir, tabsDir, cleanId);
  if (!companionRel) return { available: false };

  let fullPath: string;
  try {
    fullPath = resolveContainedPath(ctx.gameDir, companionRel, {
      label: 'custom tab MCP companion',
      allowRoot: false,
      rejectSymlinkLeaf: true,
    });
  } catch (err) {
    return {
      available: true,
      companionFile: companionRel,
      error: err instanceof Error ? err.message : 'Companion path escapes project root.',
    };
  }

  try {
    const built = await esbuild.build({
      entryPoints: [fullPath],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      write: false,
      plugins: [createContainmentPlugin(ctx.gameDir, 'node')],
    });
    const code = built.outputFiles?.[0]?.text || '';
    const dataFiles = listAllTuningFiles(ctx);

    const outcome = await new Promise<{ ok: true; summary: unknown } | { ok: false; error: string }>((resolve) => {
      let settled = false;
      const finish = (res: { ok: true; summary: unknown } | { ok: false; error: string }) => {
        if (settled) return;
        settled = true;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        resolve(res);
      };

      const worker = new Worker(MCP_COMPANION_WORKER_SOURCE, {
        eval: true,
        workerData: {
          code,
          gameDir: ctx.gameDir,
          dataDir: ctx.config.dataDir,
          tabId: cleanId,
          dataFiles,
          customReviews: ledger.custom_reviews?.[cleanId] || {},
          ledger,
        },
      });

      const timeoutHandle = setTimeout(() => {
        void worker.terminate();
        finish({ ok: false, error: 'Custom tab MCP summary timed out after 5000ms' });
      }, 5000);
      timeoutHandle.unref?.();

      worker.on('message', (msg: unknown) => {
        if (!msg || typeof msg !== 'object') return;
        const m = msg as Record<string, unknown>;
        if (m.type === 'readData' && typeof m.id === 'number') {
          const reqId = m.id;
          const rel = String(m.rel ?? '');
          void readTuningFile(ctx, rel).then(
            (doc) => {
              if (!settled) {
                worker.postMessage({
                  id: reqId,
                  ok: true,
                  value: doc.mode === 'structured' ? doc.data : doc.rawText,
                });
              }
            },
            (err) => {
              if (!settled) {
                worker.postMessage({
                  id: reqId,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            }
          );
          return;
        }
        if (m.type === 'done') {
          void worker.terminate();
          if (m.ok) finish({ ok: true, summary: m.summary });
          else finish({ ok: false, error: String(m.error || 'Companion execution failed') });
        }
      });

      worker.on('error', (err) => {
        void worker.terminate();
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });

      worker.on('exit', (exitCode) => {
        if (!settled) {
          finish({
            ok: false,
            error: `Custom tab MCP companion worker exited unexpectedly (code ${exitCode})`,
          });
        }
      });
    });

    if (outcome.ok) {
      return { available: true, companionFile: companionRel, summary: outcome.summary };
    }
    return { available: true, companionFile: companionRel, error: outcome.error };
  } catch (err) {
    return {
      available: true,
      companionFile: companionRel,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listCustomTabs(
  ctx: ResolvedStudioContext
): Promise<{ tabsDir: string; tabs: CustomTabManifest[] }> {
  const tabsDir = getCustomTabsDir(ctx);
  if (!fs.existsSync(tabsDir) || !fs.statSync(tabsDir).isDirectory()) {
    return { tabsDir: '.mise-maker/tabs', tabs: [] };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tabsDir, { withFileTypes: true });
  } catch {
    return { tabsDir: '.mise-maker/tabs', tabs: [] };
  }

  const candidateFiles = entries
    .filter((ent) => ent.isFile() && TAB_EXT_RE.test(ent.name) && !IGNORE_FILE_RE.test(ent.name))
    .map((ent) => ent.name)
    .sort((a, b) => a.localeCompare(b));

  const seenIds = new Set<string>();
  const tabs: CustomTabManifest[] = [];
  for (const fileName of candidateFiles) {
    const slug = slugFromFilename(fileName);
    if (!slug || !VALID_TAB_ID_RE.test(slug)) continue;
    const fullPath = path.join(tabsDir, fileName);
    const relFile = `.mise-maker/tabs/${fileName}`;
    const compiled = await compileCustomTabFile(ctx.gameDir, tabsDir, fullPath, relFile);
    if (!compiled) continue;
    if (seenIds.has(compiled.manifest.id)) continue;
    seenIds.add(compiled.manifest.id);
    tabs.push(compiled.manifest);
  }

  return { tabsDir: '.mise-maker/tabs', tabs };
}

export async function getCompiledCustomTabBundle(
  ctx: ResolvedStudioContext,
  tabId: string
): Promise<{ code: string; manifest: CustomTabManifest } | null> {
  const cleanId = tabId.replace(/\.js$/i, '').trim();
  if (!VALID_TAB_ID_RE.test(cleanId)) return null;

  const tabsDir = getCustomTabsDir(ctx);
  if (!fs.existsSync(tabsDir)) return null;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tabsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const ent of entries) {
    if (!ent.isFile() || !TAB_EXT_RE.test(ent.name) || IGNORE_FILE_RE.test(ent.name)) continue;
    const fullPath = path.join(tabsDir, ent.name);
    const relFile = `.mise-maker/tabs/${ent.name}`;
    const compiled = await compileCustomTabFile(ctx.gameDir, tabsDir, fullPath, relFile);
    if (compiled && compiled.manifest.id === cleanId) {
      return { code: compiled.code, manifest: compiled.manifest };
    }
  }
  return null;
}

export class CustomTabsWatcher {
  private ctx: ResolvedStudioContext | null;
  private readonly onChanged?: () => void;
  private watcher: fs.FSWatcher | null = null;
  private parentWatcher: fs.FSWatcher | null = null;
  private readonly sse = new SseClientHub();
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(ctx: ResolvedStudioContext | null, onChanged?: () => void) {
    this.ctx = ctx;
    this.onChanged = onChanged;
    if (ctx) this.startWatching();
  }

  rebind(nextCtx: ResolvedStudioContext | null): void {
    this.stopWatchers();
    this.ctx = nextCtx;
    if (nextCtx) {
      this.startWatching();
      this.broadcast({ type: 'changed', ts: Date.now() });
    }
  }

  private stopWatchers(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
    if (this.parentWatcher) {
      try {
        this.parentWatcher.close();
      } catch {
        // ignore
      }
      this.parentWatcher = null;
    }
  }

  private scheduleBroadcast(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.broadcast({ type: 'changed', ts: Date.now() });
    }, 120);
    this.debounceTimer.unref?.();
  }

  private startWatching(): void {
    if (!this.ctx) return;
    const tabsDir = getCustomTabsDir(this.ctx);
    const miseDir = path.join(this.ctx.gameDir, '.mise-maker');

    const attachTabsWatcher = () => {
      if (this.watcher || !fs.existsSync(tabsDir)) return;
      if (this.parentWatcher) {
        try {
          this.parentWatcher.close();
        } catch {
          // ignore
        }
        this.parentWatcher = null;
      }
      try {
        this.watcher = fs.watch(tabsDir, { persistent: false }, () => {
          this.scheduleBroadcast();
        });
        this.watcher.on('error', () => {
          try {
            this.watcher?.close();
          } catch {
            // ignore
          }
          this.watcher = null;
          watchMiseParent();
        });
      } catch {
        this.watcher = null;
      }
    };

    const watchMiseParent = () => {
      if (this.parentWatcher || !fs.existsSync(miseDir)) return;
      try {
        this.parentWatcher = fs.watch(miseDir, { persistent: false }, () => {
          if (fs.existsSync(tabsDir)) {
            attachTabsWatcher();
            this.scheduleBroadcast();
          }
        });
        this.parentWatcher.on('error', () => {
          try {
            this.parentWatcher?.close();
          } catch {
            // ignore
          }
          this.parentWatcher = null;
        });
      } catch {
        this.parentWatcher = null;
      }
    };

    if (fs.existsSync(tabsDir)) {
      attachTabsWatcher();
    } else if (fs.existsSync(miseDir)) {
      watchMiseParent();
    } else if (fs.existsSync(this.ctx.gameDir)) {
      // Newly attached repos may not have `.mise-maker/` yet — watch gameDir until it appears.
      try {
        this.parentWatcher = fs.watch(this.ctx.gameDir, { persistent: false }, (_evt, name) => {
          if (name && String(name) !== '.mise-maker') return;
          if (fs.existsSync(tabsDir)) {
            attachTabsWatcher();
            this.scheduleBroadcast();
          } else if (fs.existsSync(miseDir)) {
            try {
              this.parentWatcher?.close();
            } catch {
              // ignore
            }
            this.parentWatcher = null;
            watchMiseParent();
          }
        });
        this.parentWatcher.on('error', () => {
          try {
            this.parentWatcher?.close();
          } catch {
            // ignore
          }
          this.parentWatcher = null;
        });
      } catch {
        this.parentWatcher = null;
      }
    }
  }

  addClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.sse.add(req, res, { type: 'connected', ts: Date.now() });
  }

  broadcast(event: { type: string; ts: number }): void {
    this.sse.broadcast(event);
    if (event.type === 'changed') {
      try {
        this.onChanged?.();
      } catch {
        // ignore
      }
    }
  }

  close(): void {
    this.stopWatchers();
    this.sse.closeAll();
  }
}
