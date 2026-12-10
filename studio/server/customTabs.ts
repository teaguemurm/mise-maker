import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import * as esbuild from 'esbuild';
import type { CustomTabManifest } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';

const TAB_EXT_RE = /\.(tsx|ts|jsx|js)$/i;
const IGNORE_FILE_RE = /(^_|^\.|\.test\.[a-z]+$|\.d\.ts$)/i;
const VALID_TAB_ID_RE = /^[a-z0-9][a-z0-9-_]{0,48}$/;

interface CompiledTabEntry {
  manifest: CustomTabManifest;
  fullPath: string;
  code: string;
}

const compileCache = new Map<string, CompiledTabEntry>();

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

function extractStaticTabMeta(
  source: string,
  fallbackId: string
): { id: string; label: string; description: string } {
  const metaBlockMatch = source.match(/export\s+const\s+tabMeta\s*(?::[^=]+)?=\s*\{([\s\S]*?)\}/);
  const block = metaBlockMatch ? metaBlockMatch[1] : '';
  const readField = (key: string): string | undefined => {
    const m = block.match(new RegExp(`\\b${key}\\s*:\\s*(['"\`])([\\s\\S]*?)\\1`));
    return m?.[2]?.trim();
  };
  const rawId = readField('id');
  const id = rawId && VALID_TAB_ID_RE.test(rawId) ? rawId : fallbackId;
  const label = readField('label') || humanizeSlug(id);
  const description = readField('description') || `Per-game custom tab (${fallbackId})`;
  return { id, label, description };
}

const directorSdkPlugin: esbuild.Plugin = {
  name: 'director-sdk-shim',
  setup(build) {
    build.onResolve({ filter: /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|@director\/sdk)$/ }, (args) => ({
      path: args.path,
      namespace: 'director-sdk-shim',
    }));

    build.onLoad({ filter: /.*/, namespace: 'director-sdk-shim' }, (args) => {
      if (args.path === 'react') {
        return {
          contents: [
            'const React = window.__DIRECTOR_SDK__.React;',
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
            'const rt = window.__DIRECTOR_SDK__.jsxRuntime;',
            'export const { jsx, jsxs, Fragment } = rt;',
            'export const jsxDEV = rt.jsx;',
          ].join('\n'),
          loader: 'js',
        };
      }
      if (args.path === '@director/sdk') {
        return {
          contents: [
            'const sdk = window.__DIRECTOR_SDK__;',
            'export default sdk;',
            'export const {',
            '  SplitInspector, CanvasStage, ContextMenu, VerdictPanel, Lightbox,',
            '  DeltaBadge, SortableTable, ScatterPlot, HeatmapGrid, HistogramChart, StackedDriverBar,',
            '  useContextMenu, useHotkeys, useGameData, useCustomReview, assetUrl,',
            '} = sdk;',
          ].join('\n'),
          loader: 'js',
        };
      }
      return null;
    });
  },
};

export function getCustomTabsDir(ctx: ResolvedStudioContext): string {
  return path.join(ctx.gameDir, '.director', 'tabs');
}

async function compileCustomTabFile(fullPath: string, relFile: string): Promise<CompiledTabEntry> {
  const stat = fs.statSync(fullPath);
  const cacheKey = `${fullPath}:${stat.mtimeMs}`;
  const cached = compileCache.get(cacheKey);
  if (cached) return cached;

  const source = fs.readFileSync(fullPath, 'utf-8');
  const fallbackId = slugFromFilename(path.basename(fullPath));
  const meta = extractStaticTabMeta(source, fallbackId);

  try {
    const result = await esbuild.build({
      entryPoints: [fullPath],
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      target: 'es2022',
      write: false,
      sourcemap: 'inline',
      plugins: [directorSdkPlugin],
    });
    const code = result.outputFiles?.[0]?.text || '';
    const entry: CompiledTabEntry = {
      manifest: {
        id: meta.id,
        label: meta.label,
        description: meta.description,
        file: relFile,
        mtimeMs: stat.mtimeMs,
      },
      fullPath,
      code,
    };
    compileCache.set(cacheKey, entry);
    return entry;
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
      },
      fullPath,
      code: `export const tabMeta = ${JSON.stringify(meta)};\nexport default function BrokenTab() { throw new Error(${JSON.stringify(message)}); }\n`,
    };
    compileCache.set(cacheKey, entry);
    return entry;
  }
}

export async function listCustomTabs(
  ctx: ResolvedStudioContext
): Promise<{ tabsDir: string; tabs: CustomTabManifest[] }> {
  const tabsDir = getCustomTabsDir(ctx);
  if (!fs.existsSync(tabsDir) || !fs.statSync(tabsDir).isDirectory()) {
    return { tabsDir: '.director/tabs', tabs: [] };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tabsDir, { withFileTypes: true });
  } catch {
    return { tabsDir: '.director/tabs', tabs: [] };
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
    const relFile = `.director/tabs/${fileName}`;
    const compiled = await compileCustomTabFile(fullPath, relFile);
    if (seenIds.has(compiled.manifest.id)) continue;
    seenIds.add(compiled.manifest.id);
    tabs.push(compiled.manifest);
  }

  return { tabsDir: '.director/tabs', tabs };
}

export async function getCompiledCustomTabBundle(
  ctx: ResolvedStudioContext,
  tabId: string
): Promise<{ code: string; manifest: CustomTabManifest } | null> {
  const cleanId = tabId.replace(/\.js$/i, '').trim();
  if (!VALID_TAB_ID_RE.test(cleanId)) return null;

  const tabsDir = getCustomTabsDir(ctx);
  if (!fs.existsSync(tabsDir)) return null;

  const entries = fs.readdirSync(tabsDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isFile() || !TAB_EXT_RE.test(ent.name) || IGNORE_FILE_RE.test(ent.name)) continue;
    const fullPath = path.join(tabsDir, ent.name);
    const relFile = `.director/tabs/${ent.name}`;
    const compiled = await compileCustomTabFile(fullPath, relFile);
    if (compiled.manifest.id === cleanId) {
      return { code: compiled.code, manifest: compiled.manifest };
    }
  }
  return null;
}

export class CustomTabsWatcher {
  private ctx: ResolvedStudioContext | null;
  private watcher: fs.FSWatcher | null = null;
  private parentWatcher: fs.FSWatcher | null = null;
  private clients = new Set<http.ServerResponse>();
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(ctx: ResolvedStudioContext | null) {
    this.ctx = ctx;
    if (ctx) this.startWatching();
  }

  rebind(nextCtx: ResolvedStudioContext | null): void {
    this.stopWatchers();
    this.ctx = nextCtx;
    if (nextCtx) this.startWatching();
    this.broadcast({ type: 'changed', ts: Date.now() });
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
  }

  private startWatching(): void {
    if (!this.ctx) return;
    const tabsDir = getCustomTabsDir(this.ctx);
    const directorDir = path.join(this.ctx.gameDir, '.director');

    const attachTabsWatcher = () => {
      if (this.watcher || !fs.existsSync(tabsDir)) return;
      try {
        this.watcher = fs.watch(tabsDir, () => {
          this.scheduleBroadcast();
        });
      } catch {
        this.watcher = null;
      }
    };

    if (fs.existsSync(tabsDir)) {
      attachTabsWatcher();
    } else if (fs.existsSync(directorDir)) {
      try {
        this.parentWatcher = fs.watch(directorDir, () => {
          if (fs.existsSync(tabsDir)) {
            attachTabsWatcher();
            this.scheduleBroadcast();
          }
        });
      } catch {
        this.parentWatcher = null;
      }
    }
  }

  addClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
    this.clients.add(res);
    req.on('close', () => {
      this.clients.delete(res);
    });
  }

  broadcast(event: { type: string; ts: number }): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  close(): void {
    this.stopWatchers();
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}
