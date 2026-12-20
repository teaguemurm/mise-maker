import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScatterPlot, SortableTable } from '../design/DataCharts.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import type { ReviewStatus, TuningFileDocument, TuningFileSummary } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

interface DiscoveredCollection {
  key: string; // `${rel}::${arrayPath.join('.') || 'root'}`
  fileRel: string;
  arrayPath: string[];
  label: string;
  doc: TuningFileDocument;
  records: Record<string, unknown>[];
  numericFields: string[];
  categoryFields: string[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function humanize(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function recordId(rec: Record<string, unknown>, idx: number): string {
  for (const k of ['id', 'slug', 'key', 'code', 'name', 'title']) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return `#${idx + 1}`;
}

function recordLabel(rec: Record<string, unknown>, idx: number): string {
  for (const k of ['name', 'title', 'label', 'id', 'slug']) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return `Item #${idx + 1}`;
}

function analyzeRecords(records: Record<string, unknown>[]): {
  numericFields: string[];
  categoryFields: string[];
} {
  const numCounts = new Map<string, number>();
  const strValues = new Map<string, Set<string>>();

  for (const rec of records) {
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        numCounts.set(k, (numCounts.get(k) || 0) + 1);
      } else if (typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 32) {
        if (k === 'id' || k === 'name' || k === 'title' || k === 'description' || k === 'note' || k === 'texture' || k === 'icon') {
          continue;
        }
        if (!strValues.has(k)) strValues.set(k, new Set());
        strValues.get(k)!.add(v.trim());
      }
    }
  }

  const minPresence = Math.max(1, Math.floor(records.length * 0.4));
  const numericFields = Array.from(numCounts.entries())
    .filter(([, count]) => count >= minPresence)
    .map(([k]) => k);

  const preferredCats = ['faction', 'rarity', 'tier', 'type', 'role', 'class', 'category', 'kind', 'school', 'element'];
  const categoryFields = Array.from(strValues.entries())
    .filter(([, set]) => set.size >= 2 && set.size <= Math.min(16, records.length - 1))
    .map(([k]) => k)
    .sort((a, b) => {
      const ia = preferredCats.indexOf(a.toLowerCase());
      const ib = preferredCats.indexOf(b.toLowerCase());
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.localeCompare(b);
    });

  return { numericFields, categoryFields };
}

function extractCollectionsFromDoc(fileRel: string, doc: TuningFileDocument): DiscoveredCollection[] {
  if (doc.mode !== 'structured' || doc.data == null) return [];
  const out: DiscoveredCollection[] = [];

  const inspectArray = (arr: unknown[], arrayPath: string[], label: string) => {
    if (arr.length < 2) return;
    if (!arr.every((it) => isPlainObject(it))) return;
    const records = arr as Record<string, unknown>[];
    const { numericFields, categoryFields } = analyzeRecords(records);
    if (numericFields.length === 0) return;
    out.push({
      key: `${fileRel}::${arrayPath.join('.') || 'root'}`,
      fileRel,
      arrayPath,
      label,
      doc,
      records,
      numericFields,
      categoryFields,
    });
  };

  if (Array.isArray(doc.data)) {
    inspectArray(doc.data, [], fileRel.replace(/\.[^.]+$/, ''));
  } else if (isPlainObject(doc.data)) {
    for (const [k, v] of Object.entries(doc.data)) {
      if (Array.isArray(v)) {
        inspectArray(v, [k], `${fileRel} · ${humanize(k)}`);
      }
    }
  }
  return out;
}

function replaceArrayAtPath(root: unknown, arrayPath: string[], nextArr: Record<string, unknown>[]): unknown {
  if (arrayPath.length === 0) return nextArr;
  if (isPlainObject(root)) {
    const [head, ...rest] = arrayPath;
    return {
      ...root,
      [head]: replaceArrayAtPath(root[head], rest, nextArr),
    };
  }
  return root;
}

function smartStep(val: number): number {
  const abs = Math.abs(val);
  if (!Number.isInteger(val) && abs < 5) return 0.1;
  if (abs >= 100) return 5;
  return 1;
}

const BALANCE_TAGS = ['overtuned', 'undertuned', 'cost-off', 'power-spike', 'curve-flat', 'redundant'];

export const BalanceWorkbenchTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  toolRoot,
  onSelectTab,
}) => {
  const [collections, setCollections] = useState<DiscoveredCollection[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedColKey, setSelectedColKey] = useState('');
  const [draftRecords, setDraftRecords] = useState<Record<string, unknown>[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [labelMode, setLabelMode] = useState<'smart' | 'all' | 'focus'>('smart');

  const [xField, setXField] = useState('_index');
  const [yField, setYField] = useState('');
  const [ratioDivisor, setRatioDivisor] = useState('');
  const [connectLine, setConnectLine] = useState(false);
  const [catField, setCatField] = useState('');
  const [catValue, setCatValue] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedRecIdx, setSelectedRecIdx] = useState<number>(0);
  const [feedbackScope, setFeedbackScope] = useState<'record' | 'collection'>('record');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const setupBundle = useMemo(
    () => buildLabSetupBundle('balance', config, toolRoot),
    [config, toolRoot]
  );

  const loadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
    };
  }, []);

  const loadAll = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;
    try {
      const listResp = await fetch('/api/data/all', { signal });
      if (!listResp.ok || signal.aborted) return;
      const listJson = (await listResp.json()) as { files?: TuningFileSummary[] };
      if (signal.aborted) return;
      const files = listJson.files || [];
      const batch = files.slice(0, 40);
      const slots: DiscoveredCollection[][] = new Array(batch.length).fill(null).map(() => []);
      let nextIdx = 0;
      const CONCURRENCY = 6;
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, batch.length) }, async () => {
          while (nextIdx < batch.length && !signal.aborted) {
            const i = nextIdx++;
            const f = batch[i];
            try {
              const r = await fetch(`/api/data/file?path=${encodeURIComponent(f.rel)}`, { signal });
              if (!r.ok || signal.aborted) continue;
              const doc = (await r.json()) as TuningFileDocument;
              if (signal.aborted) return;
              slots[i] = extractCollectionsFromDoc(f.rel, doc);
            } catch {
              if (signal.aborted) return;
              // skip unreadable file
            }
          }
        })
      );
      const found: DiscoveredCollection[] = slots.flat();
      if (signal.aborted) return;
      setCollections(found);
      setSelectedColKey((prev) => {
        if (prev && found.some((c) => c.key === prev)) return prev;
        return found[0]?.key || '';
      });
    } catch {
      if (signal.aborted) return;
    } finally {
      if (!signal.aborted) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeCol = useMemo(
    () => collections.find((c) => c.key === selectedColKey) || collections[0] || null,
    [collections, selectedColKey]
  );

  // Sync draft state and smart axis defaults when active collection changes
  useEffect(() => {
    if (!activeCol) return;
    setDraftRecords(activeCol.records.map((r) => ({ ...r })));
    setDirty(false);
    setSaveMsg('');
    setSelectedRecIdx(0);
    setCatValue('all');
    setSearch('');
    setRatioDivisor('');
    const nums = activeCol.numericFields;
    const costLike = nums.find((f) => /cost|price|mana|gold|tier|level|wave|floor/i.test(f));
    const powerLike = nums.find((f) => f !== costLike && /damage|power|hp|dps|value|attack|score|speed/i.test(f));
    const orderedLike = costLike ? /tier|level|wave|floor|stage|rank/i.test(costLike) : false;
    setXField(costLike || '_index');
    setYField(powerLike || nums[0] || '');
    setConnectLine(orderedLike);
    setCatField(activeCol.categoryFields[0] || '');
  }, [activeCol?.key]);

  const catOptions = useMemo(() => {
    if (!catField) return [];
    return [
      'all',
      ...Array.from(
        new Set(
          draftRecords
            .map((r) => (typeof r[catField] === 'string' ? (r[catField] as string).trim() : ''))
            .filter(Boolean)
        )
      ).sort(),
    ];
  }, [draftRecords, catField]);

  const indexedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return draftRecords
      .map((rec, idx) => ({
        idx,
        id: recordId(rec, idx),
        label: recordLabel(rec, idx),
        rec,
      }))
      .filter((row) => {
        if (catField && catValue !== 'all' && String(row.rec[catField] || '').trim() !== catValue) {
          return false;
        }
        if (q && !row.label.toLowerCase().includes(q) && !row.id.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      });
  }, [draftRecords, catField, catValue, search]);

  // Column mean & stddev for subtle outlier detection
  const colStats = useMemo(() => {
    const map: Record<string, { mean: number; sd: number; min: number; max: number }> = {};
    if (!activeCol) return map;
    for (const f of activeCol.numericFields) {
      const vals = draftRecords
        .map((r) => r[f])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (vals.length === 0) continue;
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const variance = vals.reduce((s, v) => s + (v - mean) * (v - mean), 0) / vals.length;
      map[f] = {
        mean,
        sd: Math.sqrt(variance),
        min: Math.min(...vals),
        max: Math.max(...vals),
      };
    }
    return map;
  }, [activeCol, draftRecords]);

  const scatterPoints = useMemo(() => {
    if (!yField) return [];
    return indexedRows
      .map((row) => {
        const xVal = xField === '_index' ? row.idx + 1 : Number(row.rec[xField]);
        const rawY = Number(row.rec[yField]);
        const div = ratioDivisor ? Number(row.rec[ratioDivisor]) : 1;
        const yVal = ratioDivisor ? (div !== 0 ? rawY / div : NaN) : rawY;
        if (!Number.isFinite(xVal) || !Number.isFinite(yVal)) return null;
        const yStat = colStats[yField];
        const xStat = xField !== '_index' ? colStats[xField] : undefined;
        const isOutlier =
          (yStat && yStat.sd > 0 && Math.abs(rawY - yStat.mean) >= 1.6 * yStat.sd) ||
          (xStat && xStat.sd > 0 && Math.abs(xVal - xStat.mean) >= 1.6 * xStat.sd);
        return {
          id: String(row.idx),
          x: xVal,
          y: yVal,
          label: row.label,
          group: catField && typeof row.rec[catField] === 'string' ? (row.rec[catField] as string) : 'All',
          detail: `${row.id}`,
          priority: Boolean(isOutlier),
        };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);
  }, [indexedRows, xField, yField, ratioDivisor, catField, colStats]);

  const selectedRecord = draftRecords[selectedRecIdx] || null;
  const selectedId = selectedRecord ? recordId(selectedRecord, selectedRecIdx) : '';
  const selectedLabel = selectedRecord ? recordLabel(selectedRecord, selectedRecIdx) : '';

  const updateSelectedNumeric = (field: string, value: number) => {
    if (!Number.isFinite(value)) return;
    setDraftRecords((prev) =>
      prev.map((rec, idx) => (idx === selectedRecIdx ? { ...rec, [field]: value } : rec))
    );
    setDirty(true);
    setSaveMsg('');
  };

  const handleSave = async () => {
    if (!activeCol) return;
    setSaving(true);
    setSaveMsg('');
    try {
      const nextData = replaceArrayAtPath(activeCol.doc.data, activeCol.arrayPath, draftRecords);
      const resp = await fetch('/api/data/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: activeCol.fileRel, data: nextData }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const reloaded = await bevyApi.reloadData();
      setDirty(false);
      setSaveMsg(reloaded ? 'Saved & reloaded live' : 'Saved changes');
      await loadAll();
    } catch (err) {
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCopySetup = async () => {
    await copyPromptText(setupBundle.primaryPrompt);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const reviewKey = activeCol
    ? feedbackScope === 'collection'
      ? `${activeCol.fileRel}::_collection`
      : `${activeCol.fileRel}::${selectedId}`
    : '';
  const reviewEntry = (reviewKey && ledgerApi.ledger.data_reviews?.[reviewKey]) || {
    status: 'unreviewed' as ReviewStatus,
    tags: [],
    note: '',
    updated_at: '',
  };

  if (loaded && collections.length === 0) {
    return (
      <LabEmptyState
        title="Balance & Curves Workbench — No Numeric Record Tables Found"
        description="Balance & Curves automatically compares any array of objects inside data/ (cards, items, weapons, units, towers, upgrades, enemies) with scatter/curve plots, outlier highlights, and tasteful numeric nudges."
        expectedPath={setupBundle.expectedPath}
        wiringPrompt={setupBundle.primaryPrompt}
        promptActions={setupBundle.actions}
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Data Collections ({collections.length})
        </span>
        <button type="button" className="ghost" style={{ fontSize: 11, padding: '2px 6px' }} onClick={() => void loadAll()}>
          Refresh
        </button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {collections.map((c) => {
          const isSel = c.key === activeCol?.key;
          return (
            <button
              key={c.key}
              type="button"
              className={isSel ? 'active' : 'ghost'}
              onClick={() => setSelectedColKey(c.key)}
              style={{
                justifyContent: 'space-between',
                textAlign: 'left',
                padding: '7px 8px',
                fontSize: 12,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.label}
              </span>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {c.records.length}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const visibleNumericCols = (activeCol?.numericFields || []).slice(0, 7);

  const centerPane = !activeCol ? (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Scanning data/ tables…</div>
  ) : (
    <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong style={{ fontSize: 15 }}>{activeCol.label}</strong>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            {indexedRows.length} / {draftRecords.length} records · {activeCol.numericFields.length} numeric stats
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="primary"
            disabled={!dirty || saving}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving…' : dirty ? 'Save Nudges *' : 'Saved'}
          </button>
          {dirty && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setDraftRecords(activeCol.records.map((r) => ({ ...r })));
                setDirty(false);
                setSaveMsg('');
              }}
            >
              Revert
            </button>
          )}
          <button type="button" className="ghost" style={{ fontSize: 11.5 }} onClick={() => void handleCopySetup()}>
            {copiedPrompt ? 'Copied Setup Prompt!' : 'Setup Prompt'}
          </button>
        </div>
      </div>

      {saveMsg && <div style={{ fontSize: 12, color: 'var(--status-approved)' }}>{saveMsg}</div>}

      {/* Filter & Axis Controls */}
      <div
        style={{
          padding: 10,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
        }}
      >
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter records…"
          style={{ width: 150, fontSize: 11.5 }}
        />

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
          <span style={{ color: 'var(--text-muted)' }}>X:</span>
          <select value={xField} onChange={(e) => setXField(e.target.value)} style={{ fontSize: 11.5 }}>
            <option value="_index">Order / Index</option>
            {activeCol.numericFields.map((f) => (
              <option key={f} value={f}>
                {humanize(f)}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
          <span style={{ color: 'var(--text-muted)' }}>Y:</span>
          <select value={yField} onChange={(e) => setYField(e.target.value)} style={{ fontSize: 11.5 }}>
            {activeCol.numericFields.map((f) => (
              <option key={f} value={f}>
                {humanize(f)}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
          <span style={{ color: 'var(--text-muted)' }}>÷ Ratio:</span>
          <select value={ratioDivisor} onChange={(e) => setRatioDivisor(e.target.value)} style={{ fontSize: 11.5 }}>
            <option value="">None (raw Y)</option>
            {activeCol.numericFields.map((f) => (
              <option key={f} value={f}>
                {humanize(f)}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={connectLine}
            onChange={(e) => setConnectLine(e.target.checked)}
          />
          <span>Curve line</span>
        </label>

        {catOptions.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginLeft: 'auto' }}>
            {catOptions.map((opt) => (
              <button
                key={opt}
                type="button"
                className={catValue === opt ? 'active' : ''}
                onClick={() => setCatValue(opt)}
                style={{ fontSize: 11, padding: '3px 7px' }}
              >
                {opt === 'all' ? `All ${humanize(catField)}` : opt}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Scatter / Curve Plot */}
      <div
        style={{
          padding: 12,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
          <button
            type="button"
            className="ghost"
            data-testid="balance-toggle-labels"
            onClick={() => setLabelMode((m) => (m === 'smart' ? 'all' : m === 'all' ? 'focus' : 'smart'))}
            style={{ fontSize: 10.5, padding: '2px 7px' }}
            title="Cycle scatter label density (Smart avoids overlapping dense clusters)"
          >
            Labels: {labelMode === 'smart' ? 'Smart' : labelMode === 'all' ? 'All' : 'Outliers & Hover'}
          </button>
        </div>
        <ScatterPlot
          points={scatterPoints}
          title={`${ratioDivisor ? `${humanize(yField)} / ${humanize(ratioDivisor)}` : humanize(yField)} vs. ${xField === '_index' ? 'Record Order' : humanize(xField)}`}
          subtitle={
            xField === '_index'
              ? 'Each dot is one record in order. Dashed line marks the collection mean — click any dot to inspect or nudge stats.'
              : 'Dots higher than peers at the same X value deliver stronger output per unit. Dashed line marks the mean.'
          }
          xLabel={xField === '_index' ? 'Record Order' : humanize(xField)}
          yLabel={ratioDivisor ? `${humanize(yField)} / ${humanize(ratioDivisor)}` : humanize(yField)}
          refY={
            scatterPoints.length > 0
              ? scatterPoints.reduce((acc, p) => acc + p.y, 0) / scatterPoints.length
              : undefined
          }
          refYLabel={
            scatterPoints.length > 0
              ? `Mean: ${(scatterPoints.reduce((acc, p) => acc + p.y, 0) / scatterPoints.length).toFixed(1)}`
              : undefined
          }
          quadrantLabels={
            xField !== '_index'
              ? { topLeft: '↑ Stronger for lower X', bottomRight: '↓ Lower output for higher X' }
              : undefined
          }
          connectLine={connectLine}
          selectedId={String(selectedRecIdx)}
          labelMode={labelMode}
          onSelect={(pt) => {
            setSelectedRecIdx(Number(pt.id));
            setFeedbackScope('record');
          }}
        />
      </div>

      {/* Tasteful Designer Quick-Nudge Bar */}
      {selectedRecord && (
        <div
          style={{
            padding: 12,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 12.5 }}>Quick Nudge: {selectedLabel}</strong>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {selectedId}
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 8 }}>
            {activeCol.numericFields.slice(0, 8).map((field) => {
              const cur = Number(selectedRecord[field]);
              if (!Number.isFinite(cur)) return null;
              const step = smartStep(cur);
              return (
                <div
                  key={field}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    padding: '6px 8px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>{humanize(field)}</span>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <button
                      type="button"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      onClick={() => updateSelectedNumeric(field, Number((cur - step).toFixed(3)))}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      step={step}
                      value={cur}
                      onChange={(e) => updateSelectedNumeric(field, Number(e.target.value))}
                      style={{ width: '100%', padding: '3px 6px', fontSize: 11.5 }}
                    />
                    <button
                      type="button"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      onClick={() => updateSelectedNumeric(field, Number((cur + step).toFixed(3)))}
                    >
                      +
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Cross-Record Comparison Table */}
      <div
        style={{
          padding: 12,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <strong style={{ fontSize: 13 }}>Comparison Table</strong>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Values &gt;1.8σ from mean highlighted in amber
          </span>
        </div>
        <SortableTable
          rows={indexedRows}
          rowKey={(r) => String(r.idx)}
          selectedKey={String(selectedRecIdx)}
          onRowClick={(r) => {
            setSelectedRecIdx(r.idx);
            setFeedbackScope('record');
          }}
          initialSort={{ key: yField || 'label', dir: 'desc' }}
          columns={[
            {
              key: 'label',
              label: 'Record',
              align: 'left',
              sortValue: (r) => r.label,
              render: (r) => <strong>{r.label}</strong>,
            },
            ...(catField
              ? [
                  {
                    key: catField,
                    label: humanize(catField),
                    align: 'left' as const,
                    sortValue: (r: (typeof indexedRows)[number]) => String(r.rec[catField] || ''),
                    render: (r: (typeof indexedRows)[number]) => (
                      <span style={{ color: 'var(--text-secondary)' }}>{String(r.rec[catField] || '—')}</span>
                    ),
                  },
                ]
              : []),
            ...visibleNumericCols.map((f) => ({
              key: f,
              label: humanize(f),
              sortValue: (r: (typeof indexedRows)[number]) => Number(r.rec[f] ?? -Infinity),
              render: (r: (typeof indexedRows)[number]) => {
                const v = Number(r.rec[f]);
                if (!Number.isFinite(v)) return '—';
                const st = colStats[f];
                const z = st && st.sd > 1e-6 ? Math.abs(v - st.mean) / st.sd : 0;
                const isOutlier = z >= 1.8;
                return (
                  <span style={{ color: isOutlier ? 'var(--status-edit)' : undefined, fontWeight: isOutlier ? 700 : 400 }}>
                    {Number.isInteger(v) ? v : v.toFixed(2)}
                  </span>
                );
              },
            })),
          ]}
        />
      </div>
    </div>
  );

  const rightPane = activeCol ? (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div
        style={{
          padding: '10px 14px 0',
          display: 'flex',
          gap: 6,
        }}
      >
        <button
          type="button"
          className={feedbackScope === 'record' ? 'active' : 'ghost'}
          onClick={() => setFeedbackScope('record')}
          style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
        >
          Record Note
        </button>
        <button
          type="button"
          className={feedbackScope === 'collection' ? 'active' : 'ghost'}
          onClick={() => setFeedbackScope('collection')}
          style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
        >
          Whole Table
        </button>
      </div>
      <VerdictPanel
        title={feedbackScope === 'collection' ? `Balance: ${activeCol.label}` : selectedLabel || activeCol.label}
        subtitle={
          feedbackScope === 'collection'
            ? `${activeCol.fileRel} (${draftRecords.length} records)`
            : `${activeCol.fileRel} :: ${selectedId}`
        }
        modality="tuning"
        tagsOverride={BALANCE_TAGS}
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
              tabId: 'balance',
              sectionLabel: 'Balance',
              key: reviewKey,
              title: reviewKey,
              status: reviewEntry.status,
              note: reviewEntry.note || '',
              tags: reviewEntry.tags || [],
            },
            rep.id
          )
        }
        onChange={(patch) => void ledgerApi.setDataVerdict({ key: reviewKey, ...patch })}
      />
    </div>
  ) : null;

  return <SplitInspector left={leftPane} center={centerPane} right={rightPane} />;
};
