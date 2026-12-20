import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { SmartFieldControl } from '../design/SmartFieldControl.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { subscribeSse } from '../design/sseHub.ts';
import { useDataFieldContext } from '../design/useDataFieldContext.ts';
import { ExternalEditBanner, useExternalFileGuard } from '../design/useExternalFileGuard.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import {
  type DataFieldContextPayload,
  resolveFieldDescriptor,
} from '../shared/dataFields.ts';
import { buildUnityTuningSyncPrompt } from '../shared/projectPresets.ts';
import type { TuningFileDocument, TuningFileSummary } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

type JsonPath = Array<string | number>;

interface PrimaryRecordGroup {
  arrayPath: JsonPath; // [] for root array, ['weapons'] for obj.weapons
  label: string;
  items: Array<{
    index: number;
    id: string;
    label: string;
  }>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function humanizeKey(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function getAtPath(root: unknown, path: JsonPath): unknown {
  let cur = root;
  for (const seg of path) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

function setAtPath(root: unknown, path: JsonPath, value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(root) && typeof head === 'number') {
    const next = [...root];
    next[head] = setAtPath(next[head], rest, value);
    return next;
  }
  if (isPlainObject(root)) {
    return {
      ...root,
      [String(head)]: setAtPath(root[String(head)], rest, value),
    };
  }
  return root;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a == null || b == null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, idx) => deepEqual(v, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ak = Object.keys(a);
    const bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    return ak.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

function extractRecordGroups(data: unknown): PrimaryRecordGroup[] {
  const groups: PrimaryRecordGroup[] = [];
  const buildGroup = (arr: unknown[], arrayPath: JsonPath, label: string) => {
    if (arr.length === 0) return;
    if (!arr.every((it) => isPlainObject(it))) return;
    const hasIdentity = arr.some(
      (it) =>
        (typeof (it as Record<string, unknown>).id === 'string' && String((it as Record<string, unknown>).id).trim()) ||
        (typeof (it as Record<string, unknown>).name === 'string' && String((it as Record<string, unknown>).name).trim())
    );
    if (!hasIdentity) return;
    groups.push({
      arrayPath,
      label,
      items: arr.map((it, idx) => {
        const obj = it as Record<string, unknown>;
        const idRaw =
          (typeof obj.id === 'string' && obj.id.trim()) ||
          (typeof obj.name === 'string' && obj.name.trim()) ||
          String(idx);
        const labelRaw =
          (typeof obj.name === 'string' && obj.name.trim()) ||
          (typeof obj.id === 'string' && obj.id.trim()) ||
          `#${idx + 1}`;
        return { index: idx, id: idRaw, label: labelRaw };
      }),
    });
  };

  if (Array.isArray(data)) {
    buildGroup(data, [], 'Items');
  } else if (isPlainObject(data)) {
    for (const [k, v] of Object.entries(data)) {
      if (Array.isArray(v)) {
        buildGroup(v, [k], humanizeKey(k));
      }
    }
  }
  return groups;
}

function isPrimitiveArray(v: unknown): v is Array<string | number | boolean> {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
  );
}

function smartStep(num: number): number {
  if (!Number.isFinite(num)) return 1;
  if (Number.isInteger(num)) return 1;
  const abs = Math.abs(num);
  if (abs < 0.2) return 0.01;
  if (abs < 5) return 0.05;
  return 0.1;
}

function matchesFilter(key: string, value: unknown, query: string): boolean {
  if (!query) return true;
  if (key.toLowerCase().includes(query)) return true;
  if (typeof value === 'string' && value.toLowerCase().includes(query)) return true;
  if (typeof value === 'number' && String(value).includes(query)) return true;
  if (isPlainObject(value)) {
    return Object.entries(value).some(([k, v]) => matchesFilter(k, v, query));
  }
  if (Array.isArray(value)) {
    return value.some((v, idx) => matchesFilter(String(idx), v, query));
  }
  return false;
}

interface FieldNodeProps {
  label: string;
  keyName: string;
  path: JsonPath;
  value: unknown;
  baselineValue: unknown;
  depth: number;
  filterQuery: string;
  fieldContext?: DataFieldContextPayload | null;
  draftData?: unknown;
  siblingRecords?: Array<Record<string, unknown>>;
  onUpdate: (path: JsonPath, nextVal: unknown) => void;
  onSelectRecord?: (arrayPath: JsonPath, index: number) => void;
}

const FieldNode: React.FC<FieldNodeProps> = ({
  label,
  keyName,
  path,
  value,
  baselineValue,
  depth,
  filterQuery,
  fieldContext,
  draftData,
  siblingRecords,
  onUpdate,
  onSelectRecord,
}) => {
  if (!matchesFilter(keyName, value, filterQuery)) return null;

  const dirty = !deepEqual(value, baselineValue);
  const descriptor = resolveFieldDescriptor({
    keyName,
    path,
    value,
    fieldContext,
    draftData,
    siblingRecords,
  });
  const displayLabel = descriptor.label || label;

  const isLeafSmartWidget =
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    descriptor.widget === 'color' ||
    descriptor.widget === 'vec' ||
    descriptor.widget === 'tags';

  if (isLeafSmartWidget) {
    const isMultiline = descriptor.widget === 'multiline';
    const isTags = descriptor.widget === 'tags';
    const isBoolean = descriptor.widget === 'boolean' && typeof value === 'boolean';
    const badgeLabel =
      descriptor.widget === 'asset'
        ? descriptor.assetModality || 'asset'
        : descriptor.widget === 'ref'
          ? 'ref'
          : descriptor.widget === 'color'
            ? 'color'
            : null;

    if (isBoolean) {
      return (
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '6px 8px',
            borderRadius: 'var(--radius-sm)',
            background: dirty ? 'var(--accent-soft)' : 'transparent',
            border: `1px solid ${dirty ? 'var(--accent-border)' : 'transparent'}`,
            cursor: 'pointer',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontSize: 12, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 5 }}>
              {dirty && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)', flexShrink: 0 }} />}
              <span>{displayLabel}</span>
            </span>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>{keyName}</span>
          </div>
          <SmartFieldControl
            keyName={keyName}
            path={path}
            value={value}
            fieldContext={fieldContext}
            draftData={draftData}
            siblingRecords={siblingRecords}
            descriptor={descriptor}
            onChange={(next) => onUpdate(path, next)}
          />
        </label>
      );
    }

    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns:
            isMultiline || isTags
              ? '1fr'
              : descriptor.widget === 'vec'
                ? 'minmax(150px, 1fr) 1.4fr'
                : 'minmax(150px, 1.05fr) minmax(150px, 1.25fr)',
          alignItems: isMultiline || isTags ? 'stretch' : 'center',
          gap: isMultiline || isTags ? 5 : 10,
          padding: '5px 8px',
          borderRadius: 'var(--radius-sm)',
          background: dirty ? 'var(--accent-soft)' : 'transparent',
          border: `1px solid ${dirty ? 'var(--accent-border)' : 'transparent'}`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }} title={descriptor.description || keyName}>
          <span style={{ fontSize: 12, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 5 }}>
            {dirty && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)', flexShrink: 0 }} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayLabel}</span>
            {badgeLabel && (
              <span className="pill pill-unreviewed" style={{ fontSize: 9.5, padding: '0 5px', flexShrink: 0 }}>
                {badgeLabel}
              </span>
            )}
          </span>
          <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
            {descriptor.description ? `${keyName} · ${descriptor.description}` : keyName}
          </span>
        </div>
        <SmartFieldControl
          keyName={keyName}
          path={path}
          value={value}
          fieldContext={fieldContext}
          draftData={draftData}
          siblingRecords={siblingRecords}
          descriptor={descriptor}
          onChange={(next) => onUpdate(path, next)}
        />
      </div>
    );
  }

  if (value === null) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 8px',
          fontSize: 12,
        }}
      >
        <span style={{ color: 'var(--text-secondary)' }}>{displayLabel}</span>
        <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>null</span>
      </div>
    );
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return (
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 8px', fontSize: 12 }}>
          <span style={{ color: 'var(--text-secondary)' }}>{displayLabel}</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>[ ] (empty)</span>
        </div>
      );
    }

    if (isPrimitiveArray(value)) {
      return (
        <Disclosure title={`${displayLabel} (${value.length})`} defaultOpen={depth < 1 || Boolean(filterQuery)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {value.map((item, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', minWidth: 22 }}>#{idx}</span>
                {typeof item === 'number' ? (
                  <input
                    type="number"
                    step={smartStep(item)}
                    value={item}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (!Number.isNaN(parsed)) onUpdate([...path, idx], parsed);
                    }}
                    className="mono"
                    style={{ flex: 1, fontSize: 11.5, padding: '3px 6px' }}
                  />
                ) : typeof item === 'boolean' ? (
                  <input
                    type="checkbox"
                    checked={item}
                    onChange={(e) => onUpdate([...path, idx], e.target.checked)}
                  />
                ) : (
                  <input
                    type="text"
                    value={item}
                    onChange={(e) => onUpdate([...path, idx], e.target.value)}
                    style={{ flex: 1, fontSize: 11.5, padding: '3px 6px' }}
                  />
                )}
              </div>
            ))}
          </div>
        </Disclosure>
      );
    }

    const canJumpToRecord =
      Boolean(onSelectRecord) &&
      depth === 0 &&
      value.every((it) => isPlainObject(it));
    const arraySiblings = value.every((it) => isPlainObject(it))
      ? (value as Array<Record<string, unknown>>)
      : undefined;

    return (
      <Disclosure title={`${displayLabel} (${value.length} items)`} defaultOpen={depth < 1 || Boolean(filterQuery)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {value.map((item, idx) => {
            const obj = isPlainObject(item) ? item : null;
            const itemTitle =
              (obj && typeof obj.name === 'string' && obj.name.trim()) ||
              (obj && typeof obj.id === 'string' && obj.id.trim()) ||
              `Item #${idx + 1}`;
            const baseItem = Array.isArray(baselineValue) ? baselineValue[idx] : undefined;

            if (canJumpToRecord && onSelectRecord) {
              const itemDirty = !deepEqual(item, baseItem);
              return (
                <button
                  key={idx}
                  type="button"
                  className="ghost"
                  onClick={() => onSelectRecord(path, idx)}
                  style={{
                    justifyContent: 'space-between',
                    padding: '7px 10px',
                    background: 'var(--bg-panel)',
                    border: `1px solid ${itemDirty ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                    borderRadius: 'var(--radius-sm)',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)' }}>
                    {itemDirty ? '● ' : ''}
                    {itemTitle}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--accent-text)' }}>Edit →</span>
                </button>
              );
            }

            return (
              <Disclosure key={idx} title={itemTitle} defaultOpen={Boolean(filterQuery)}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {obj ? (
                    Object.entries(obj).map(([k, v]) => (
                      <FieldNode
                        key={k}
                        label={humanizeKey(k)}
                        keyName={k}
                        path={[...path, idx, k]}
                        value={v}
                        baselineValue={isPlainObject(baseItem) ? baseItem[k] : undefined}
                        depth={depth + 2}
                        filterQuery={filterQuery}
                        fieldContext={fieldContext}
                        draftData={draftData}
                        siblingRecords={arraySiblings}
                        onUpdate={onUpdate}
                      />
                    ))
                  ) : (
                    <FieldNode
                      label={`#${idx}`}
                      keyName={String(idx)}
                      path={[...path, idx]}
                      value={item}
                      baselineValue={baseItem}
                      depth={depth + 2}
                      filterQuery={filterQuery}
                      fieldContext={fieldContext}
                      draftData={draftData}
                      onUpdate={onUpdate}
                    />
                  )}
                </div>
              </Disclosure>
            );
          })}
        </div>
      </Disclosure>
    );
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    const baseObj = isPlainObject(baselineValue) ? baselineValue : {};
    return (
      <Disclosure title={`${displayLabel} (${entries.length} fields)`} defaultOpen={depth < 1 || Boolean(filterQuery)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {entries.map(([k, v]) => (
            <FieldNode
              key={k}
              label={humanizeKey(k)}
              keyName={k}
              path={[...path, k]}
              value={v}
              baselineValue={baseObj[k]}
              depth={depth + 1}
              filterQuery={filterQuery}
              fieldContext={fieldContext}
              draftData={draftData}
              onUpdate={onUpdate}
            />
          ))}
        </div>
      </Disclosure>
    );
  }

  return null;
};

export const TuningTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  navigationTarget,
}) => {
  const [files, setFiles] = useState<TuningFileSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedRel, setSelectedRel] = useState('');
  const selectedRelRef = useRef('');
  selectedRelRef.current = selectedRel;
  const [fileSearch, setFileSearch] = useState('');
  const [gitOnly, setGitOnly] = useState(false);
  const [sinceCheckInPaths, setSinceCheckInPaths] = useState<string[] | null>(null);
  const [fieldFilter, setFieldFilter] = useState('');

  const [doc, setDoc] = useState<TuningFileDocument | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'form' | 'raw'>('form');
  const ctxMenu = useContextMenu();
  const [draftData, setDraftData] = useState<unknown>(null);
  const [draftRaw, setDraftRaw] = useState('');
  const [selectedRecord, setSelectedRecord] = useState<{ arrayPath: JsonPath; index: number; id: string; label: string } | null>(null);
  const [pendingRecordTarget, setPendingRecordTarget] = useState<{ rel: string; recordId: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedPromptKind, setCopiedPromptKind] = useState<'generic' | 'unity' | null>(null);
  const [scaffoldingUnitySync, setScaffoldingUnitySync] = useState(false);
  const [unitySyncScaffoldMsg, setUnitySyncScaffoldMsg] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const { fieldContext } = useDataFieldContext(selectedRel);

  const listAbortRef = useRef<AbortController | null>(null);
  const docAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      docAbortRef.current?.abort();
    };
  }, []);

  const loadFiles = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const { signal } = controller;
    setLoadingList(true);
    try {
      const resp = await fetch('/api/data/all', { signal });
      if (!resp.ok || signal.aborted) return;
      const json = (await resp.json()) as { files?: TuningFileSummary[] };
      if (signal.aborted) return;
      const list = json.files || [];
      setFiles(list);
      setSelectedRel((prev) => {
        if (prev && list.some((f) => f.rel === prev)) return prev;
        const preferred =
          list.find((f) => /(^|\/)tuning(\/|\.)/i.test(f.rel)) ||
          list.find((f) => !/(^|\/)scenes\/|\.scene\.json$/i.test(f.rel));
        return preferred?.rel || list[0]?.rel || '';
      });
    } catch {
      if (signal.aborted) return;
    } finally {
      if (!signal.aborted) setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  // Auto-refresh file list when new/deleted/modified data files land on disk
  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeSse('/api/scene/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === 'external_file_changed' || msg.type === 'data_saved') {
          if (timer !== null) window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            timer = null;
            void loadFiles();
          }, 300);
        }
      } catch {
        // ignore keepalive
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [loadFiles]);

  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'tuning' || files.length === 0) return;
    if (navigationTarget.filter === 'since_checkin' && !navigationTarget.key) {
      setFileSearch('');
      setGitOnly(false);
      const nextPaths =
        Array.isArray(navigationTarget.paths) && navigationTarget.paths.length > 0
          ? navigationTarget.paths
          : null;
      setSinceCheckInPaths(nextPaths);
      if (nextPaths) {
        const pathSet = new Set(nextPaths.map((p) => p.replace(/^data\//, '')));
        const firstMatch = files.find((f) => pathSet.has(f.rel));
        if (firstMatch) setSelectedRel(firstMatch.rel);
      }
      return;
    }
    if (navigationTarget.filter === 'git_changed' && !navigationTarget.key) {
      setFileSearch('');
      setSinceCheckInPaths(null);
      setGitOnly(true);
      const firstChanged = files.find((f) => f.git_changed);
      if (firstChanged) setSelectedRel(firstChanged.rel);
      return;
    }
    if (!navigationTarget.key) return;
    const [rawRel, rawRecordId] = navigationTarget.key.split('::');
    const norm = rawRel.replace(/^data\//, '');
    const match =
      files.find((f) => f.rel === norm || f.rel === rawRel) ||
      files.find((f) => f.name === norm);
    if (match) {
      setFileSearch('');
      setGitOnly(false);
      setSinceCheckInPaths(null);
      setSelectedRel(match.rel);
      const cleanRecordId = (rawRecordId || '').trim();
      setPendingRecordTarget(cleanRecordId ? { rel: match.rel, recordId: cleanRecordId } : null);
    }
  }, [navigationTarget, files]);

  const loadDocument = useCallback(async (rel: string) => {
    docAbortRef.current?.abort();
    if (!rel) {
      setDoc(null);
      return;
    }
    const controller = new AbortController();
    docAbortRef.current = controller;
    const { signal } = controller;
    setLoadingDoc(true);
    setLoadError(null);
    setSaveMsg('');
    setSaveError(null);
    setSelectedRecord(null);
    setFieldFilter('');
    try {
      const resp = await fetch(`/api/data/file?path=${encodeURIComponent(rel)}`, { signal });
      if (signal.aborted) return;
      const data = (await resp.json()) as TuningFileDocument & { error?: string };
      if (signal.aborted) return;
      if (!resp.ok) throw new Error(data.error || `Failed to read ${rel}`);
      setDoc(data);
      setDraftData(data.mode === 'structured' ? structuredClone(data.data) : null);
      setDraftRaw(data.rawText);
      setViewMode(data.mode === 'structured' ? 'form' : 'raw');
    } catch (err) {
      if (signal.aborted) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      setDoc(null);
    } finally {
      if (!signal.aborted) setLoadingDoc(false);
    }
  }, []);

  useEffect(() => {
    if (selectedRel) void loadDocument(selectedRel);
  }, [selectedRel, loadDocument]);

  const recordGroups = useMemo(
    () => (doc?.mode === 'structured' ? extractRecordGroups(draftData) : []),
    [doc?.mode, draftData]
  );

  // Auto-select deep-linked sub-record (e.g. `weapons.json::greatsword`) once the document loads
  useEffect(() => {
    if (!pendingRecordTarget || !doc || doc.rel !== pendingRecordTarget.rel) return;
    if (recordGroups.length === 0) return;
    for (const group of recordGroups) {
      const found = group.items.find((it) => it.id === pendingRecordTarget.recordId);
      if (found) {
        setSelectedRecord({
          arrayPath: group.arrayPath,
          index: found.index,
          id: found.id,
          label: found.label,
        });
        setPendingRecordTarget(null);
        return;
      }
    }
    setPendingRecordTarget(null);
  }, [pendingRecordTarget, doc, recordGroups]);

  const isDirty = useMemo(() => {
    if (!doc) return false;
    if (viewMode === 'form' && doc.mode === 'structured') {
      return !deepEqual(draftData, doc.data);
    }
    return draftRaw !== doc.rawText;
  }, [doc, viewMode, draftData, draftRaw]);

  const externalGuard = useExternalFileGuard({
    fileRel: selectedRel || null,
    isDirty,
    onReload: () => (selectedRel ? loadDocument(selectedRel) : undefined),
  });

  const rawJsonError = useMemo(() => {
    if (!doc || doc.format !== 'json' || viewMode !== 'raw') return null;
    try {
      JSON.parse(draftRaw);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Invalid JSON';
    }
  }, [doc, viewMode, draftRaw]);

  const handleFieldUpdate = useCallback((path: JsonPath, nextVal: unknown) => {
    setDraftData((prev: unknown) => setAtPath(prev, path, nextVal));
    setSaveMsg('');
    setSaveError(null);
  }, []);

  const handleRevert = useCallback(() => {
    if (!doc) return;
    setDraftData(doc.mode === 'structured' ? structuredClone(doc.data) : null);
    setDraftRaw(doc.rawText);
    setSaveMsg('');
    setSaveError(null);
  }, [doc]);

  const isReadOnlyDoc = useMemo(() => {
    const raw = (draftData ?? doc?.data) as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (raw.readOnly === true || raw.read_only === true || raw.editable === false) return true;
    if (raw.engine === 'unity' && doc && /(^|\/)scenes\/|\.scene\.json$/i.test(doc.rel)) return true;
    return false;
  }, [draftData, doc]);

  const handleSave = useCallback(
    async (reloadGame = false) => {
      if (!doc || isReadOnlyDoc) return;
      const targetRel = doc.rel;
      setSaving(true);
      setSaveMsg('');
      setSaveError(null);
      try {
        const mode: 'structured' | 'raw' =
          viewMode === 'form' && doc.mode === 'structured' ? 'structured' : 'raw';
        const resp = await fetch('/api/data/file', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: targetRel,
            mode,
            data: mode === 'structured' ? draftData : undefined,
            rawText: mode === 'raw' ? draftRaw : undefined,
            codecKind: doc.codecKind,
          }),
        });
        const saved = (await resp.json().catch(() => ({}))) as TuningFileDocument & { error?: string };
        if (!resp.ok) throw new Error(saved.error || `Failed to save ${targetRel} (HTTP ${resp.status})`);
        if (selectedRelRef.current && selectedRelRef.current !== targetRel) return;
        setDoc(saved);
        setDraftData(saved.mode === 'structured' ? structuredClone(saved.data) : null);
        setDraftRaw(saved.rawText);

        if (reloadGame && bevyApi.connected) {
          const reloaded = await bevyApi.reloadData();
          setSaveMsg(reloaded ? `Saved ${targetRel} & reloaded running game` : `Saved ${targetRel} (reload RPC unavailable)`);
        } else {
          setSaveMsg(`Saved ${targetRel}`);
        }
      } catch (err) {
        if (!selectedRelRef.current || selectedRelRef.current === targetRel) {
          setSaveError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSaving(false);
      }
    },
    [doc, isReadOnlyDoc, viewMode, draftData, draftRaw, bevyApi]
  );

  // Cmd/Ctrl+S save shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty && !saving && !rawJsonError) {
          void handleSave(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isDirty, saving, rawJsonError, handleSave]);

  const reviewKey = useMemo(() => {
    if (!selectedRel) return '';
    return selectedRecord ? `${selectedRel}::${selectedRecord.id}` : selectedRel;
  }, [selectedRel, selectedRecord]);

  const reviewEntry = ledgerApi.ledger.data_reviews?.[reviewKey] || {
    status: 'unreviewed' as const,
    tags: [],
    note: '',
    updated_at: '',
  };

  useHotkeys(
    {
      '/': () => searchRef.current?.focus(),
      a: () => reviewKey && void ledgerApi.setDataVerdict({ key: reviewKey, status: 'approved' }),
      e: () => reviewKey && void ledgerApi.setDataVerdict({ key: reviewKey, status: 'edit' }),
      r: () => reviewKey && void ledgerApi.setDataVerdict({ key: reviewKey, status: 'redo' }),
      d: () => reviewKey && void ledgerApi.setDataVerdict({ key: reviewKey, status: 'deferred' }),
    },
    true
  );

  const gitChangedCount = useMemo(() => files.filter((f) => f.git_changed).length, [files]);

  const filteredFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    const checkInSet =
      sinceCheckInPaths && sinceCheckInPaths.length > 0
        ? new Set(sinceCheckInPaths.map((p) => p.replace(/^data\//, '')))
        : null;
    return files.filter((f) => {
      if (gitOnly && !f.git_changed) return false;
      if (checkInSet && !checkInSet.has(f.rel)) return false;
      if (q && !f.rel.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [files, fileSearch, gitOnly, sinceCheckInPaths]);

  const groupedFiles = useMemo(() => {
    const map = new Map<string, TuningFileSummary[]>();
    for (const f of filteredFiles) {
      const folder = f.folder || '(root)';
      const list = map.get(folder) || [];
      list.push(f);
      map.set(folder, list);
    }
    return Array.from(map.entries());
  }, [filteredFiles]);

  const getFileBadgeCounts = useCallback(
    (rel: string) => {
      let openCount = 0;
      let reReviewCount = 0;
      for (const [k, v] of Object.entries(ledgerApi.ledger.data_reviews || {})) {
        if (k !== rel && !k.startsWith(`${rel}::`)) continue;
        if (v.status === 're-review') {
          reReviewCount++;
        } else if (v.status === 'redo' || v.status === 'edit') {
          openCount++;
        }
      }
      return { openCount, reReviewCount };
    },
    [ledgerApi.ledger.data_reviews]
  );

  const selectedRecordSiblings = useMemo(() => {
    if (!selectedRecord) return undefined;
    const arr = getAtPath(draftData, selectedRecord.arrayPath);
    if (!Array.isArray(arr) || !arr.every((it) => isPlainObject(it))) return undefined;
    return arr as Array<Record<string, unknown>>;
  }, [draftData, selectedRecord]);

  const isUnityProject =
    config.engine === 'unity' ||
    config.dataDir.startsWith('Assets') ||
    config.assetsDir.startsWith('Assets');

  const copyPromptToClipboard = async (prompt: string, kind: 'generic' | 'unity') => {
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = prompt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedPromptKind(kind);
    window.setTimeout(() => setCopiedPromptKind((cur) => (cur === kind ? null : cur)), 1800);
  };

  const handleCopyStarterPrompt = async () => {
    const ext = config.dataFormat === 'ron' ? 'ron' : 'json';
    const prompt = `Externalize key gameplay balance values for ${config.title} (${config.gameDir || config.project}) into clean declarative ${ext.toUpperCase()} files under ${config.dataDir}/ (for example weapons.${ext}, enemies.${ext}, or balance.${ext}) so I can tune numbers and leave balance feedback directly in Mise Maker → Tuning.`;
    await copyPromptToClipboard(prompt, 'generic');
  };

  const handleCopyUnitySyncPrompt = async () => {
    const prompt = buildUnityTuningSyncPrompt({
      title: config.title,
      gameDir: config.gameDir,
      dataDir: config.dataDir,
    });
    await copyPromptToClipboard(prompt, 'unity');
  };

  if (!loadingList && files.length === 0) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div
          data-testid="tuning-empty-state"
          style={{
            maxWidth: isUnityProject ? 640 : 520,
            width: '100%',
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
            padding: '22px 24px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ fontSize: 15 }}>
              {isUnityProject ? 'Tuning & Balance Data · Unity Setup' : 'Tuning & Balance Data'}
            </strong>
            <span className="pill pill-unreviewed mono">{config.dataDir}/</span>
          </div>

          {isUnityProject ? (
            <>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                No data files found under <span className="mono">{config.dataDir}/</span> yet. Most Unity projects store stats in{' '}
                <span className="mono">ScriptableObject</span> assets — have your coding agent set up a lightweight{' '}
                <strong>two-way ScriptableObject ↔ JSON mirror</strong> so edits here sync cleanly back to Unity without touching{' '}
                <span className="mono">.meta</span> GUIDs.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                {[
                  {
                    title: '1. Export to JSON',
                    desc: 'Editor script mirrors chosen ScriptableObjects to readable JSON without breaking .meta GUIDs.',
                  },
                  {
                    title: '2. Tune in Studio',
                    desc: 'Edit numbers, sliders, and leave balance notes for your agent in Tuning.',
                  },
                  {
                    title: '3. Sync Back',
                    desc: 'Saving JSON writes values back to your ScriptableObjects via FromJsonOverwrite().',
                  },
                ].map((step) => (
                  <div
                    key={step.title}
                    style={{
                      padding: '9px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>{step.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, lineHeight: 1.4 }}>
                      {step.desc}
                    </div>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                <button
                  type="button"
                  className="primary"
                  data-testid="tuning-unity-sync-prompt-btn"
                  onClick={() => void handleCopyUnitySyncPrompt()}
                >
                  {copiedPromptKind === 'unity'
                    ? '✓ Copied Unity Sync Prompt'
                    : 'Copy Unity ScriptableObject ↔ JSON Setup Prompt'}
                </button>
                <button
                  type="button"
                  data-testid="tuning-scaffold-unity-sync-btn"
                  disabled={scaffoldingUnitySync}
                  onClick={async () => {
                    setScaffoldingUnitySync(true);
                    setUnitySyncScaffoldMsg(null);
                    try {
                      const resp = await fetch('/api/unity/scaffold-bridge', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ bridge: false, tuningSync: true }),
                      });
                      const data = (await resp.json()) as { created?: string[]; skipped?: string[]; error?: string };
                      if (!resp.ok) {
                        setUnitySyncScaffoldMsg(data.error || 'Failed to scaffold MiseTuningSync.cs');
                      } else if ((data.created?.length || 0) > 0) {
                        setUnitySyncScaffoldMsg(
                          `Created ${data.created!.join(', ')} — run Mise Maker → Export ScriptableObjects to JSON in Unity.`
                        );
                      } else {
                        setUnitySyncScaffoldMsg('Assets/MiseMaker/Editor/MiseTuningSync.cs already exists.');
                      }
                    } catch (err) {
                      setUnitySyncScaffoldMsg(err instanceof Error ? err.message : String(err));
                    } finally {
                      setScaffoldingUnitySync(false);
                    }
                  }}
                >
                  {scaffoldingUnitySync ? 'Scaffolding…' : 'Scaffold MiseTuningSync.cs'}
                </button>
                <button type="button" onClick={() => void handleCopyStarterPrompt()}>
                  {copiedPromptKind === 'generic' ? '✓ Copied Prompt' : 'Copy Generic JSON Prompt'}
                </button>
                <button type="button" className="ghost" onClick={() => void loadFiles()}>
                  Rescan {config.dataDir}/
                </button>
              </div>
              {unitySyncScaffoldMsg && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--status-approved)' }}>
                  {unitySyncScaffoldMsg}
                </div>
              )}
            </>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                No data files found under <span className="mono">{config.dataDir}/</span> yet. Drop any{' '}
                <span className="mono">.json</span>, <span className="mono">.ron</span>,{' '}
                <span className="mono">.toml</span>, or <span className="mono">.yaml</span> config files there to inspect and tune weapon stats, wave curves, economy tables, or gameplay constants live.
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <button type="button" className="primary" onClick={() => void handleCopyStarterPrompt()}>
                  {copiedPromptKind === 'generic' ? 'Copied Prompt!' : 'Copy Agent Prompt to Create Tuning Data'}
                </button>
                <button type="button" onClick={() => void loadFiles()}>
                  Rescan {config.dataDir}/
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input
          ref={searchRef}
          type="text"
          placeholder={`Filter ${config.dataDir}/ (/)`}
          value={fileSearch}
          onChange={(e) => setFileSearch(e.target.value)}
          style={{ flex: 1, fontSize: 12, padding: '5px 8px' }}
        />
        <button
          type="button"
          className="ghost"
          title="Rescan data directory"
          onClick={() => void loadFiles()}
          style={{ padding: '4px 7px', fontSize: 12 }}
        >
          ↻
        </button>
      </div>

      {(gitChangedCount > 0 || (sinceCheckInPaths && sinceCheckInPaths.length > 0)) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          {sinceCheckInPaths && sinceCheckInPaths.length > 0 && (
            <button
              type="button"
              data-testid="tuning-since-checkin-chip"
              className="active"
              onClick={() => setSinceCheckInPaths(null)}
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
            >
              Since check-in ({filteredFiles.length}) ×
            </button>
          )}
          {gitChangedCount > 0 && (
            <button
              type="button"
              data-testid="tuning-git-changed-toggle"
              className={gitOnly ? 'active' : 'ghost'}
              onClick={() => setGitOnly((v) => !v)}
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
            >
              Changed ({gitChangedCount})
            </button>
          )}
          {gitOnly && (
            <button
              type="button"
              className="ghost"
              onClick={() => setGitOnly(false)}
              style={{ height: 24, padding: '0 6px', fontSize: 11, color: 'var(--text-muted)' }}
            >
              Show all
            </button>
          )}
        </div>
      )}

      {groupedFiles.map(([folder, folderFiles]) => (
        <div key={folder} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div
            className="mono"
            style={{
              fontSize: 11,
              fontWeight: 500,
              color: 'var(--text-tertiary)',
              padding: '0 2px',
            }}
          >
            {folder}
          </div>
          {folderFiles.map((f) => {
            const active = f.rel === selectedRel;
            const { openCount, reReviewCount } = getFileBadgeCounts(f.rel);
            return (
              <button
                key={f.rel}
                type="button"
                className={active ? 'active' : 'ghost'}
                onClick={() => {
                  setPendingRecordTarget(null);
                  setSelectedRel(f.rel);
                }}
                onContextMenu={(e) => {
                  setSelectedRel(f.rel);
                  const curStatus = ledgerApi.ledger.data_reviews?.[f.rel]?.status || 'unreviewed';
                  ctxMenu.openMenu(
                    e,
                    [
                      {
                        id: 'open-raw',
                        label: 'Open in Raw Text Mode',
                        onSelect: () => {
                          setSelectedRel(f.rel);
                          setViewMode('raw');
                        },
                      },
                      {
                        id: 'copy-rel',
                        label: `Copy Path (data/${f.rel})`,
                        onSelect: () => void copyClipboardText(`data/${f.rel}`),
                      },
                      {
                        id: 'approve-file',
                        label: 'Approve File',
                        separatorBefore: true,
                        checked: curStatus === 'approved',
                        onSelect: () => ledgerApi.setDataVerdict({ key: f.rel, status: 'approved' }),
                      },
                      {
                        id: 'edit-file',
                        label: 'Mark File Tweak',
                        checked: curStatus === 'edit',
                        onSelect: () => ledgerApi.setDataVerdict({ key: f.rel, status: 'edit' }),
                      },
                    ],
                    f.rel
                  );
                }}
                style={{
                  justifyContent: 'space-between',
                  padding: '6px 8px',
                  fontSize: 12,
                  textAlign: 'left',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  {f.git_changed && (
                    <span
                      className="mono"
                      title={`Git: ${f.git_status || 'changed'}`}
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color:
                          f.git_status === 'untracked' || f.git_status === 'added'
                            ? 'var(--status-approved)'
                            : 'var(--accent-text)',
                        width: 10,
                        textAlign: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {f.git_status === 'untracked' || f.git_status === 'added' ? '+' : '~'}
                    </span>
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {f.name}
                  </span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                  {reReviewCount > 0 && (
                    <span
                      className="pill pill-re-review"
                      data-testid={`tuning-file-rereview-${f.rel}`}
                      title={`${reReviewCount} ready to verify`}
                      style={{ fontSize: 9, padding: '0 4px' }}
                    >
                      {reReviewCount}
                    </span>
                  )}
                  {openCount > 0 && (
                    <span className="pill pill-edit" style={{ fontSize: 9, padding: '0 4px' }}>
                      {openCount}
                    </span>
                  )}
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {f.git_changed
                      ? f.git_status === 'untracked' || f.git_status === 'added'
                        ? 'new'
                        : 'mod'
                      : f.ext.toUpperCase()}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ))}

      {/* Smart sub-record picker for structured files with ID'd arrays (e.g. weapons[], enemies[]) */}
      {recordGroups.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            className={!selectedRecord ? 'active' : 'ghost'}
            onClick={() => setSelectedRecord(null)}
            style={{ justifyContent: 'space-between', padding: '5px 8px', fontSize: 11.5 }}
          >
            <span>All File Fields</span>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>root</span>
          </button>

          {recordGroups.map((group) => (
            <div key={group.arrayPath.join('.') || 'root'} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)', padding: '0 2px' }}>
                {group.label} ({group.items.length})
              </div>
              {group.items.map((item) => {
                const isSel =
                  selectedRecord &&
                  selectedRecord.index === item.index &&
                  selectedRecord.arrayPath.join('.') === group.arrayPath.join('.');
                const subRev = ledgerApi.ledger.data_reviews?.[`${selectedRel}::${item.id}`];
                return (
                  <button
                    key={`${group.arrayPath.join('.')}:${item.index}`}
                    type="button"
                    className={isSel ? 'active' : 'ghost'}
                    onClick={() =>
                      setSelectedRecord({
                        arrayPath: group.arrayPath,
                        index: item.index,
                        id: item.id,
                        label: item.label,
                      })
                    }
                    style={{ justifyContent: 'space-between', padding: '5px 8px', fontSize: 11.5, textAlign: 'left' }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.label}
                    </span>
                    {subRev && subRev.status !== 'unreviewed' && (
                      <span className={`pill pill-${subRev.status}`} style={{ fontSize: 9, padding: '0 4px', flexShrink: 0 }}>
                        {subRev.status}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const selectedRecordValue = selectedRecord
    ? getAtPath(draftData, [...selectedRecord.arrayPath, selectedRecord.index])
    : null;
  const selectedRecordBaseline = selectedRecord
    ? getAtPath(doc?.data, [...selectedRecord.arrayPath, selectedRecord.index])
    : null;
  const normalizedFilter = fieldFilter.trim().toLowerCase();

  const centerPane = loadingDoc ? (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading {selectedRel}…</div>
  ) : loadError ? (
    <div style={{ padding: 24, color: 'var(--status-redo)', fontSize: 12.5 }}>{loadError}</div>
  ) : !doc ? (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Select a data file on the left to inspect and tune.</div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Sticky File Action Header */}
      <div
        style={{
          padding: '10px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap', flex: '1 1 260px' }}>
          <strong className="mono" style={{ fontSize: 13, wordBreak: 'break-word' }}>
            {config.dataDir}/{doc.rel}
          </strong>
          {selectedRecord && (
            <>
              <span style={{ color: 'var(--text-muted)' }}>/</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--accent)' }}>
                {selectedRecord.label}
              </span>
            </>
          )}
          <span className="pill pill-unreviewed" style={{ fontSize: 10 }}>
            {doc.format.toUpperCase()}
            {doc.codecKind ? ` · ${doc.codecKind}` : doc.mode === 'raw' ? ' · raw' : ''}
          </span>
          {isReadOnlyDoc && (
            <span className="pill pill-unreviewed" data-testid="tuning-readonly-pill" style={{ fontSize: 10 }}>
              Read-Only
            </span>
          )}
          {fieldContext?.hasConfig && (
            <span
              className="pill pill-unreviewed"
              title={`Game-aware field rules active (${fieldContext.configSource || '.mise-maker/data-fields.json'})`}
              style={{ fontSize: 10 }}
            >
              Smart Fields
            </span>
          )}
          {isDirty && !isReadOnlyDoc && (
            <span className="pill pill-edit" style={{ fontSize: 10 }}>
              Unsaved
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="ghost"
            data-testid="tuning-reveal-btn"
            onClick={() => {
              void fetch('/api/system/reveal', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ slot: 'data', rel: doc.rel }),
              }).catch(() => {});
            }}
            title={`Reveal ${config.dataDir}/${doc.rel} in Finder / Explorer`}
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            Reveal ↗
          </button>
          {doc.mode === 'structured' && (
            <div
              style={{
                display: 'inline-flex',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-subtle)',
                overflow: 'hidden',
              }}
            >
              <button
                type="button"
                className={viewMode === 'form' ? 'active' : 'ghost'}
                onClick={() => setViewMode('form')}
                style={{ border: 'none', borderRadius: 0, padding: '4px 9px', fontSize: 11.5 }}
              >
                Form
              </button>
              <button
                type="button"
                className={viewMode === 'raw' ? 'active' : 'ghost'}
                onClick={() => {
                  if (doc.format === 'json' && draftData !== null) {
                    const formChanged = JSON.stringify(draftData) !== JSON.stringify(doc.data);
                    setDraftRaw(formChanged ? JSON.stringify(draftData, null, 2) + '\n' : doc.rawText);
                  }
                  setViewMode('raw');
                }}
                style={{ border: 'none', borderRadius: 0, padding: '4px 9px', fontSize: 11.5 }}
              >
                Raw
              </button>
            </div>
          )}

          {isDirty && !isReadOnlyDoc && (
            <button type="button" className="ghost" onClick={handleRevert} style={{ fontSize: 11.5, padding: '4px 9px' }}>
              Revert
            </button>
          )}
          {!isReadOnlyDoc && (
            <button
              type="button"
              className="primary"
              disabled={!isDirty || saving || Boolean(rawJsonError)}
              onClick={() => void handleSave(false)}
              style={{ fontSize: 11.5, padding: '4px 11px' }}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          )}
          {bevyApi.connected && !isReadOnlyDoc && (
            <button
              type="button"
              disabled={saving || Boolean(rawJsonError)}
              onClick={() => void handleSave(true)}
              title="Save file and call mise/reload_data in the running game"
              style={{ fontSize: 11.5, padding: '4px 9px' }}
            >
              Save &amp; Reload
            </button>
          )}
        </div>
      </div>

      {isReadOnlyDoc && (
        <div
          data-testid="tuning-readonly-banner"
          style={{
            padding: '7px 16px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            color: 'var(--text-secondary)',
            flexShrink: 0,
          }}
        >
          <strong style={{ color: 'var(--text-primary)' }}>Read-only engine snapshot</strong> — edits here would be overwritten on the next Unity scene save. Inspect &amp; drop pins in{' '}
          <strong>World &amp; Scene</strong>, or edit directly in Unity.
        </div>
      )}

      <ExternalEditBanner guard={externalGuard} fileLabel={doc.rel} />

      {/* Notices */}
      {(doc.warning || saveMsg || saveError || rawJsonError) && (
        <div style={{ padding: '8px 16px 0', display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
          {doc.warning && (
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-edit-soft)',
                border: '1px solid var(--status-edit-border)',
                color: 'var(--accent-text)',
                fontSize: 11.5,
              }}
            >
              {doc.warning}
            </div>
          )}
          {(saveError || rawJsonError) && (
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                color: 'var(--status-redo)',
                fontSize: 11.5,
              }}
            >
              {saveError || rawJsonError}
            </div>
          )}
          {saveMsg && !saveError && (
            <div style={{ fontSize: 11.5, color: 'var(--status-approved)' }}>{saveMsg}</div>
          )}
        </div>
      )}

      {/* Body: Form View or Raw Editor */}
      {viewMode === 'form' && doc.mode === 'structured' ? (
        <div style={{ flex: 1, overflowY: 'auto', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <input
              type="text"
              placeholder="Filter fields by name or value…"
              value={fieldFilter}
              onChange={(e) => setFieldFilter(e.target.value)}
              style={{ maxWidth: 320, flex: 1, fontSize: 12, padding: '5px 8px' }}
            />
            {selectedRecord && (
              <button
                type="button"
                className="ghost"
                onClick={() => setSelectedRecord(null)}
                style={{ fontSize: 11.5, padding: '4px 8px' }}
              >
                ← Back to All Fields
              </button>
            )}
          </div>

          {selectedRecord && isPlainObject(selectedRecordValue) ? (
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              {Object.entries(selectedRecordValue).map(([k, v]) => (
                <FieldNode
                  key={k}
                  label={humanizeKey(k)}
                  keyName={k}
                  path={[...selectedRecord.arrayPath, selectedRecord.index, k]}
                  value={v}
                  baselineValue={isPlainObject(selectedRecordBaseline) ? selectedRecordBaseline[k] : undefined}
                  depth={0}
                  filterQuery={normalizedFilter}
                  fieldContext={fieldContext}
                  draftData={draftData}
                  siblingRecords={selectedRecordSiblings}
                  onUpdate={handleFieldUpdate}
                />
              ))}
            </div>
          ) : isPlainObject(draftData) ? (
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {Object.entries(draftData).map(([k, v]) => (
                <FieldNode
                  key={k}
                  label={humanizeKey(k)}
                  keyName={k}
                  path={[k]}
                  value={v}
                  baselineValue={isPlainObject(doc.data) ? doc.data[k] : undefined}
                  depth={0}
                  filterQuery={normalizedFilter}
                  fieldContext={fieldContext}
                  draftData={draftData}
                  onUpdate={handleFieldUpdate}
                  onSelectRecord={(arrPath, idx) => {
                    const group = recordGroups.find((g) => g.arrayPath.join('.') === arrPath.join('.'));
                    const item = group?.items.find((it) => it.index === idx);
                    if (item) {
                      setSelectedRecord({ arrayPath: arrPath, index: idx, id: item.id, label: item.label });
                    }
                  }}
                />
              ))}
            </div>
          ) : (
            <FieldNode
              label={doc.rel}
              keyName={doc.rel}
              path={[]}
              value={draftData}
              baselineValue={doc.data}
              depth={0}
              filterQuery={normalizedFilter}
              fieldContext={fieldContext}
              draftData={draftData}
              onUpdate={handleFieldUpdate}
              onSelectRecord={(arrPath, idx) => {
                const group = recordGroups.find((g) => g.arrayPath.join('.') === arrPath.join('.'));
                const item = group?.items.find((it) => it.index === idx);
                if (item) {
                  setSelectedRecord({ arrayPath: arrPath, index: idx, id: item.id, label: item.label });
                }
              }}
            />
          )}
        </div>
      ) : (
        <div style={{ flex: 1, padding: '12px 16px', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <textarea
            value={draftRaw}
            onChange={(e) => {
              setDraftRaw(e.target.value);
              setSaveMsg('');
              setSaveError(null);
            }}
            spellCheck={false}
            className="mono"
            style={{
              flex: 1,
              width: '100%',
              resize: 'none',
              fontSize: 12,
              lineHeight: 1.5,
              padding: 12,
              background: 'var(--bg-input)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
      )}
    </div>
  );

  const rightPane = reviewKey ? (
    <VerdictPanel
      title={selectedRecord ? `${selectedRecord.label}` : doc?.rel || selectedRel}
      subtitle={
        selectedRecord
          ? `${config.dataDir}/${selectedRel} · entry "${selectedRecord.id}"`
          : `${config.dataDir}/${selectedRel}`
      }
      modality="tuning"
      showTargetTier={false}
      status={reviewEntry.status}
      tags={reviewEntry.tags}
      note={reviewEntry.note}
      replies={reviewEntry.replies}
      onDeleteReply={(rep) =>
        void ledgerApi.deleteInboxItemReply(
          {
            uid: `data_reviews:${reviewKey}`,
            bucket: reviewEntry.status === 're-review' ? 're-verify' : 'agent',
            section: 'data_reviews',
            tabId: 'tuning',
            sectionLabel: 'Tuning & Data',
            key: reviewKey,
            title: reviewKey,
            status: reviewEntry.status,
            note: reviewEntry.note || '',
            tags: reviewEntry.tags || [],
          },
          rep.id
        )
      }
      agentFix={reviewEntry.agent_fix}
      source={reviewEntry.source}
      onChange={(patch) => void ledgerApi.setDataVerdict({ key: reviewKey, ...patch })}
    />
  ) : null;

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={245} rightWidth={310} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
