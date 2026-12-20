import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { subscribeSse } from './sseHub.ts';
import type { CustomTabManifest } from '../shared/types.ts';
import type { StudioTabContext, StudioTabDefinition } from '../tabs/registry.ts';
import { CustomTabBoundary, CustomTabErrorCard } from './CustomTabBoundary.tsx';
import { CustomTabLedgerContext } from './CustomTabContext.ts';

export interface CustomTabsApi {
  manifests: CustomTabManifest[];
  tabs: StudioTabDefinition[];
  loading: boolean;
  refresh: () => Promise<void>;
}

interface ImportedCustomTabModule {
  default?: React.FC<StudioTabContext>;
  tabMeta?: {
    id?: string;
    label?: string;
    description?: string;
  };
}

const wrappedComponentCache = new Map<string, React.FC<StudioTabContext>>();

function wrapCustomComponent(
  manifest: CustomTabManifest,
  LoadedComponent: React.FC<StudioTabContext> | null,
  loadError?: string
): React.FC<StudioTabContext> {
  const cacheKey = `${manifest.id}:${manifest.mtimeMs}:${manifest.compileError || ''}:${loadError || ''}:${Boolean(LoadedComponent)}`;
  const cached = wrappedComponentCache.get(cacheKey);
  if (cached) return cached;
  const Wrapped: React.FC<StudioTabContext> = (ctx) => {
    const errMsg = manifest.compileError || loadError;
    if (errMsg || !LoadedComponent) {
      return React.createElement(CustomTabErrorCard, {
        tabId: manifest.id,
        file: manifest.file,
        kind: manifest.compileError ? 'compile' : 'runtime',
        message: errMsg || 'Custom tab must export a default React component.',
      });
    }
    return React.createElement(CustomTabBoundary, {
      tabId: manifest.id,
      file: manifest.file,
      versionKey: manifest.mtimeMs,
      children: React.createElement(
        CustomTabLedgerContext.Provider,
        { value: ctx.ledgerApi },
        React.createElement(LoadedComponent, ctx)
      ),
    });
  };
  Wrapped.displayName = `CustomTab(${manifest.id})`;
  // Cap cache size so hot reloads across many edits never grow unboundedly.
  if (wrappedComponentCache.size > 64) {
    const oldest = wrappedComponentCache.keys().next().value;
    if (oldest) wrappedComponentCache.delete(oldest);
  }
  wrappedComponentCache.set(cacheKey, Wrapped);
  return Wrapped;
}

export function useCustomTabs(): CustomTabsApi {
  const [manifests, setManifests] = useState<CustomTabManifest[]>([]);
  const [tabs, setTabs] = useState<StudioTabDefinition[]>([]);
  const [loading, setLoading] = useState(false);
  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadAll = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const resp = await fetch('/api/custom-tabs', { signal: controller.signal });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (!resp.ok) {
        setManifests([]);
        setTabs([]);
        return;
      }
      const data = (await resp.json()) as { tabs?: CustomTabManifest[] };
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      const list = Array.isArray(data.tabs) ? data.tabs : [];
      setManifests(list);

      if (list.some((m) => !m.compileError)) {
        const sdk = await import('../sdk/index.ts');
        sdk.registerMiseMakerSdkGlobal();
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      }

      const built: StudioTabDefinition[] = await Promise.all(
        list.map(async (m) => {
          if (m.compileError) {
            return {
              id: m.id,
              label: m.label,
              description: m.description,
              tier: 'custom' as const,
              schemaHint: m.file,
              shortcut: '',
              genres: '*' as const,
              hasError: true,
              errorMessage: m.compileError,
              badgeCount: (api) => api.getCustomTabBadgeCount(m.id),
              Component: wrapCustomComponent(m, null, m.compileError),
            };
          }
          try {
            const url = `/api/custom-tabs/${encodeURIComponent(m.id)}.js?v=${encodeURIComponent(String(m.mtimeMs))}`;
            const mod = (await import(/* @vite-ignore */ url)) as ImportedCustomTabModule;
            const Comp = typeof mod.default === 'function' ? mod.default : null;
            const label = mod.tabMeta?.label?.trim() || m.label;
            const description = mod.tabMeta?.description?.trim() || m.description;
            const hasRuntimeErr = Boolean(m.runtimeError?.message);
            return {
              id: m.id,
              label,
              description,
              tier: 'custom' as const,
              schemaHint: m.file,
              shortcut: '',
              genres: '*' as const,
              hasError: hasRuntimeErr || !Comp,
              errorMessage: m.runtimeError?.message || (!Comp ? 'Custom tab must export a default React component.' : undefined),
              badgeCount: (api) => api.getCustomTabBadgeCount(m.id),
              Component: wrapCustomComponent(m, Comp),
            };
          } catch (err) {
            const msg = err instanceof Error ? err.stack || err.message : String(err);
            return {
              id: m.id,
              label: m.label,
              description: m.description,
              tier: 'custom' as const,
              schemaHint: m.file,
              shortcut: '',
              genres: '*' as const,
              hasError: true,
              errorMessage: msg,
              badgeCount: (api) => api.getCustomTabBadgeCount(m.id),
              Component: wrapCustomComponent(m, null, msg),
            };
          }
        })
      );

      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setTabs(built);
    } catch {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setManifests([]);
      setTabs([]);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const unsub = subscribeSse('/api/custom-tabs/events', (evt) => {
      try {
        const parsed = JSON.parse(evt.data) as { type?: string };
        if (parsed.type === 'changed') {
          void loadAll();
        }
      } catch {
        // ignore heartbeat/malformed
      }
    });
    return () => {
      abortRef.current?.abort();
      loadSeqRef.current += 1;
      unsub();
    };
  }, [loadAll]);

  return useMemo(() => ({ manifests, tabs, loading, refresh: loadAll }), [manifests, tabs, loading, loadAll]);
}
