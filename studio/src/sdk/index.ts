import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { CanvasStage } from '../design/CanvasStage.tsx';
import { ContextMenu, useContextMenu } from '../design/ContextMenu.tsx';
import { CustomTabLedgerContext } from '../design/CustomTabContext.ts';
import {
  DeltaBadge,
  HeatmapGrid,
  HistogramChart,
  ScatterPlot,
  SortableTable,
  StackedDriverBar,
} from '../design/DataCharts.tsx';
import { Lightbox } from '../design/Lightbox.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import type {
  ReviewStatus,
  SimpleReviewEntry,
  TuningFileDocument,
  TuningFileSummary,
} from '../shared/types.ts';

export type { StudioTabContext } from '../tabs/registry.ts';
export {
  CanvasStage,
  ContextMenu,
  DeltaBadge,
  HeatmapGrid,
  HistogramChart,
  Lightbox,
  ScatterPlot,
  SortableTable,
  SplitInspector,
  StackedDriverBar,
  useContextMenu,
  useHotkeys,
  VerdictPanel,
};

/**
 * Helper to build a safe studio asset URL for images/audio inside <game-dir>/assets/.
 */
export function assetUrl(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '').replace(/^assets\//, '');
  return `/api/files/asset/${clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

export interface UseGameDataResult<T = unknown> {
  files: TuningFileSummary[];
  path: string;
  setPath: (relPath: string) => void;
  doc: TuningFileDocument | null;
  data: T | null;
  rawText: string;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error: string | null;
  setData: (next: T) => void;
  setRawText: (next: string) => void;
  save: (overrideData?: T) => Promise<boolean>;
  reload: () => Promise<void>;
}

/**
 * Ergonomic data hook for custom tabs to list, read, edit, and save files under <game-dir>/data/.
 */
export function useGameData<T = unknown>(initialPath = ''): UseGameDataResult<T> {
  const [files, setFiles] = useState<TuningFileSummary[]>([]);
  const [selectedPath, setSelectedPath] = useState(initialPath);
  const [doc, setDoc] = useState<TuningFileDocument | null>(null);
  const [data, setDataState] = useState<T | null>(null);
  const [rawText, setRawTextState] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedDataJsonRef = useRef<string | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const selectedPathRef = useRef(selectedPath);
  selectedPathRef.current = selectedPath;

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/data/all', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((payload: { files?: TuningFileSummary[] }) => {
        if (controller.signal.aborted) return;
        const list = payload.files || [];
        setFiles(list);
        if (!initialPath && list.length > 0) {
          setSelectedPath((prev) => prev || list[0].rel);
        }
      })
      .catch(() => {
        // non-fatal
      });
    return () => controller.abort();
  }, [initialPath]);

  const loadPath = useCallback(async (relPath: string) => {
    loadAbortRef.current?.abort();
    if (!relPath) return;
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`/api/data/file?path=${encodeURIComponent(relPath)}`, { signal });
      if (signal.aborted) return;
      if (!resp.ok) {
        const body = await resp.text();
        if (signal.aborted) return;
        throw new Error(body || `Failed to load ${relPath} (${resp.status})`);
      }
      const loaded = (await resp.json()) as TuningFileDocument;
      if (signal.aborted) return;
      setDoc(loaded);
      setDataState((loaded.data as T) ?? null);
      savedDataJsonRef.current = loaded.mode === 'structured' ? JSON.stringify(loaded.data ?? null) : null;
      setRawTextState(loaded.rawText || '');
      setDirty(false);
    } catch (err) {
      if (signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
      setDoc(null);
      setDataState(null);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedPath) {
      void loadPath(selectedPath);
    }
  }, [selectedPath, loadPath]);

  const setData = useCallback((next: T) => {
    setDataState(next);
    const nextJson = JSON.stringify(next ?? null);
    setDirty(savedDataJsonRef.current === null ? true : nextJson !== savedDataJsonRef.current);
  }, []);

  const setRawText = useCallback((next: string) => {
    setRawTextState(next);
    setDirty(true);
  }, []);

  const save = useCallback(
    async (overrideData?: T): Promise<boolean> => {
      const targetPath = selectedPath;
      if (!targetPath) return false;
      setSaving(true);
      setError(null);
      try {
        const mode = doc?.mode === 'raw' ? 'raw' : 'structured';
        const payload =
          mode === 'structured'
            ? {
                path: targetPath,
                mode: 'structured',
                data: overrideData !== undefined ? overrideData : data,
                codecKind: doc?.codecKind,
              }
            : {
                path: targetPath,
                mode: 'raw',
                rawText,
              };
        const resp = await fetch('/api/data/file', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) {
          throw new Error(await resp.text());
        }
        const saved = (await resp.json()) as TuningFileDocument;
        if (selectedPathRef.current === targetPath) {
          setDoc(saved);
          if (saved.mode === 'structured') {
            setDataState((saved.data as T) ?? null);
            savedDataJsonRef.current = JSON.stringify(saved.data ?? null);
          }
          setRawTextState(saved.rawText || '');
          setDirty(false);
        }
        return true;
      } catch (err) {
        if (selectedPathRef.current === targetPath) {
          setError(err instanceof Error ? err.message : String(err));
        }
        return false;
      } finally {
        setSaving(false);
      }
    },
    [selectedPath, doc, data, rawText]
  );

  const reload = useCallback(async () => {
    if (selectedPath) {
      await loadPath(selectedPath);
    }
  }, [selectedPath, loadPath]);

  return {
    files,
    path: selectedPath,
    setPath: setSelectedPath,
    doc,
    data,
    rawText,
    loading,
    saving,
    dirty,
    error,
    setData,
    setRawText,
    save,
    reload,
  };
}

const EMPTY_REVIEW: SimpleReviewEntry = {
  status: 'unreviewed',
  tags: [],
  note: '',
  updated_at: '',
};

export interface UseCustomReviewResult {
  reviews: Record<string, SimpleReviewEntry>;
  getReview: (key: string) => SimpleReviewEntry;
  setVerdict: (
    key: string,
    patch: { status?: ReviewStatus; tags?: string[]; note?: string }
  ) => Promise<void>;
}

/**
 * Persists custom-tab item reviews under docs/review_ledger.json -> custom_reviews[tabId]
 * and automatically wires them into tab badges and Copy Review Prompt.
 * Accepts either `useCustomReview(tabId)` (reads `ledgerApi` from custom-tab context)
 * or `useCustomReview(tabId, ctx.ledgerApi)`.
 */
export function useCustomReview(tabId: string, ledgerApi?: ReviewLedgerApi): UseCustomReviewResult {
  const ctxLedgerApi = useContext(CustomTabLedgerContext);
  const resolved = ledgerApi ?? ctxLedgerApi;
  if (!resolved) {
    throw new Error(
      `useCustomReview("${tabId}") requires ctx.ledgerApi or must be called inside a Mise Maker custom tab.`
    );
  }
  const reviews = useMemo(
    () => resolved.ledger?.custom_reviews?.[tabId] || {},
    [resolved.ledger?.custom_reviews, tabId]
  );

  const getReview = useCallback(
    (key: string): SimpleReviewEntry => reviews[key] || EMPTY_REVIEW,
    [reviews]
  );

  const setVerdict = useCallback(
    async (key: string, patch: { status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await resolved.setCustomVerdict(tabId, { key, ...patch });
    },
    [resolved, tabId]
  );

  return { reviews, getReview, setVerdict };
}

export interface MiseMakerSdkRuntime {
  React: typeof React;
  jsxRuntime: typeof jsxRuntime;
  SplitInspector: typeof SplitInspector;
  CanvasStage: typeof CanvasStage;
  ContextMenu: typeof ContextMenu;
  VerdictPanel: typeof VerdictPanel;
  Lightbox: typeof Lightbox;
  DeltaBadge: typeof DeltaBadge;
  SortableTable: typeof SortableTable;
  ScatterPlot: typeof ScatterPlot;
  HeatmapGrid: typeof HeatmapGrid;
  HistogramChart: typeof HistogramChart;
  StackedDriverBar: typeof StackedDriverBar;
  useContextMenu: typeof useContextMenu;
  useHotkeys: typeof useHotkeys;
  useGameData: typeof useGameData;
  useCustomReview: typeof useCustomReview;
  assetUrl: typeof assetUrl;
}

declare global {
  interface Window {
    __MISE_MAKER_SDK__?: MiseMakerSdkRuntime;
  }
}

export function registerMiseMakerSdkGlobal(): void {
  if (typeof window === 'undefined') return;
  window.__MISE_MAKER_SDK__ = {
    React,
    jsxRuntime,
    SplitInspector,
    CanvasStage,
    ContextMenu,
    VerdictPanel,
    Lightbox,
    DeltaBadge,
    SortableTable,
    ScatterPlot,
    HeatmapGrid,
    HistogramChart,
    StackedDriverBar,
    useContextMenu,
    useHotkeys,
    useGameData,
    useCustomReview,
    assetUrl,
  };
}
