import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import {
  evaluateCondition,
  extractNarrativeGraph,
  type NarrativeGraph,
  type NarrativeNode,
} from '../shared/narrativeGraph.ts';
import type { ReviewStatus, TuningFileDocument, TuningFileSummary } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

interface NarrativeFileEntry {
  rel: string;
  doc: TuningFileDocument;
  graph: NarrativeGraph;
}

type ViewMode = 'graph' | 'play';

const NODE_W = 196;
const NODE_H = 74;

export const NarrativeGraphTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  toolRoot,
  onSelectTab,
}) => {
  const [files, setFiles] = useState<NarrativeFileEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedRel, setSelectedRel] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('graph');
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [nodeSearch, setNodeSearch] = useState('');
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [zoom, setZoom] = useState(1);
  const ctxMenu = useContextMenu();

  // Interactive playthrough state
  const [playNodeId, setPlayNodeId] = useState('');
  const [playTrail, setPlayTrail] = useState<string[]>([]);
  const [simFlags, setSimFlags] = useState<Record<string, boolean>>({});

  // Tasteful inline copy-polish on selected node
  const [editText, setEditText] = useState('');
  const [textDirty, setTextDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const setupBundle = useMemo(
    () => buildLabSetupBundle('narrative', config, toolRoot),
    [config, toolRoot]
  );

  const loadFiles = useCallback(async () => {
    try {
      const resp = await fetch('/api/data/all');
      if (!resp.ok) return;
      const json = (await resp.json()) as { files?: TuningFileSummary[] };
      const all = json.files || [];
      // Prioritize dialogue/narrative/quest folders first, then scan other structured files
      const prioritized = [...all].sort((a, b) => {
        const score = (rel: string) => (/(dialogue|narrative|quest|story|event)/i.test(rel) ? 0 : 1);
        return score(a.rel) - score(b.rel) || a.rel.localeCompare(b.rel);
      });

      const found: NarrativeFileEntry[] = [];
      for (const f of prioritized.slice(0, 40)) {
        try {
          const r = await fetch(`/api/data/file?path=${encodeURIComponent(f.rel)}`);
          if (!r.ok) continue;
          const doc = (await r.json()) as TuningFileDocument;
          if (doc.mode !== 'structured') continue;
          const graph = extractNarrativeGraph(f.rel, doc.data);
          if (graph) found.push({ rel: f.rel, doc, graph });
        } catch {
          // ignore unreadable
        }
      }

      setFiles(found);
      setSelectedRel((prev) => (prev && found.some((e) => e.rel === prev) ? prev : found[0]?.rel || ''));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const activeFile = useMemo(
    () => files.find((f) => f.rel === selectedRel) || files[0] || null,
    [files, selectedRel]
  );

  const graph = activeFile?.graph || null;

  useEffect(() => {
    if (!graph) return;
    setSelectedNodeId(graph.startId);
    setPlayNodeId(graph.startId);
    setPlayTrail([graph.startId]);
    setSimFlags({});
    setSaveMsg('');
  }, [activeFile?.rel]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, NarrativeNode>();
    for (const n of graph?.nodes || []) m.set(n.id, n);
    return m;
  }, [graph]);

  const selectedNode = nodeMap.get(selectedNodeId) || graph?.nodes[0] || null;
  const playNode = nodeMap.get(playNodeId) || graph?.nodes[0] || null;

  useEffect(() => {
    if (selectedNode) {
      setEditText(selectedNode.text);
      setTextDirty(false);
    }
  }, [selectedNode?.id, activeFile?.rel]);

  const issuesByNode = useMemo(() => {
    const map = new Map<string, NarrativeGraph['issues']>();
    for (const iss of graph?.issues || []) {
      if (!map.has(iss.nodeId)) map.set(iss.nodeId, []);
      map.get(iss.nodeId)!.push(iss);
    }
    return map;
  }, [graph]);

  const handleChoose = (nextId: string | null, effects?: Record<string, boolean | number | string>) => {
    if (effects) {
      setSimFlags((prev) => {
        const next = { ...prev };
        for (const [k, v] of Object.entries(effects)) {
          next[k] = Boolean(v);
        }
        return next;
      });
    }
    if (nextId && nodeMap.has(nextId)) {
      setPlayNodeId(nextId);
      setSelectedNodeId(nextId);
      setPlayTrail((prev) => [...prev, nextId]);
    }
  };

  const handleSaveNodeText = async () => {
    if (!activeFile || !selectedNode) return;
    setSaving(true);
    setSaveMsg('');
    try {
      const cloned = structuredClone(activeFile.doc.data);
      const arr = activeFile.graph.containerKey
        ? ((cloned as Record<string, unknown>)[activeFile.graph.containerKey] as Record<string, unknown>[])
        : (cloned as Record<string, unknown>[]);
      const target = arr?.[selectedNode.rawIndex];
      if (!target) throw new Error('Could not locate node index in source document');
      const textKey = ['text', 'line', 'body', 'prompt', 'description'].find((k) => k in target) || 'text';
      target[textKey] = editText;

      const resp = await fetch('/api/data/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: activeFile.rel, data: cloned }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      await bevyApi.reloadData();
      setTextDirty(false);
      setSaveMsg('Saved node text');
      await loadFiles();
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

  if (loaded && files.length === 0) {
    return (
      <LabEmptyState
        title="Narrative & Dialogue Graph — No Branching Graph Files Found"
        description="Inspect dialogue, story events, and quest flows as an auto-laid-out DAG, step through flag-gated branches like a player, catch dead ends & broken links automatically, and send node-specific feedback to your LLM."
        expectedPath={setupBundle.expectedPath}
        contractDoc={setupBundle.contractDocRel}
        wiringPrompt={setupBundle.primaryPrompt}
        promptActions={setupBundle.actions}
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return (graph?.nodes || []).filter((n) => {
      if (!q) return true;
      return (
        n.id.toLowerCase().includes(q) ||
        n.speaker.toLowerCase().includes(q) ||
        n.text.toLowerCase().includes(q)
      );
    });
  }, [graph, nodeSearch]);

  const errorCount = (graph?.issues || []).filter((i) => i.severity === 'error').length;
  const warnCount = (graph?.issues || []).filter((i) => i.severity === 'warn').length;

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Graph Files ({files.length})
          </span>
          <button type="button" className="ghost" style={{ fontSize: 11, padding: '2px 6px' }} onClick={() => void loadFiles()}>
            Refresh
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {files.map((f) => {
            const errs = f.graph.issues.filter((i) => i.severity === 'error').length;
            return (
              <button
                key={f.rel}
                type="button"
                className={f.rel === activeFile?.rel ? 'active' : 'ghost'}
                onClick={() => setSelectedRel(f.rel)}
                style={{ justifyContent: 'space-between', textAlign: 'left', fontSize: 12 }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.graph.title}
                </span>
                <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                  {errs > 0 && <span className="pill pill-redo">{errs}</span>}
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {f.graph.nodes.length}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {graph && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Nodes ({filteredNodes.length})
            </span>
            <span className="mono" style={{ fontSize: 10, color: errorCount ? 'var(--status-redo)' : 'var(--text-muted)' }}>
              {errorCount} err · {warnCount} warn
            </span>
          </div>
          <input
            type="search"
            value={nodeSearch}
            onChange={(e) => setNodeSearch(e.target.value)}
            placeholder="Filter nodes or speaker…"
            style={{ fontSize: 11.5 }}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {filteredNodes.map((n) => {
              const isSel = n.id === selectedNode?.id;
              const nodeIssues = issuesByNode.get(n.id) || [];
              const rev = activeFile ? ledgerApi.ledger.narrative_reviews?.[`${activeFile.rel}::${n.id}`] : undefined;
              return (
                <button
                  key={n.id}
                  type="button"
                  className={isSel ? 'active' : 'ghost'}
                  onClick={() => {
                    setSelectedNodeId(n.id);
                    setPlayNodeId(n.id);
                  }}
                  onContextMenu={(e) => {
                    setSelectedNodeId(n.id);
                    const nodeKey = activeFile ? `${activeFile.rel}::${n.id}` : n.id;
                    const curStatus = rev?.status || 'unreviewed';
                    ctxMenu.openMenu(
                      e,
                      [
                        {
                          id: 'play-from',
                          label: 'Start Playthrough from Here',
                          onSelect: () => {
                            setSelectedNodeId(n.id);
                            setPlayNodeId(n.id);
                            setPlayTrail([n.id]);
                            setViewMode('play');
                          },
                        },
                        {
                          id: 'approve',
                          label: 'Approve',
                          separatorBefore: true,
                          checked: curStatus === 'approved',
                          onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'approved' }),
                        },
                        {
                          id: 'edit',
                          label: 'Tweak',
                          checked: curStatus === 'edit',
                          onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'edit' }),
                        },
                        {
                          id: 'redo',
                          label: 'Replace',
                          checked: curStatus === 'redo',
                          onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'redo' }),
                        },
                        {
                          id: 'reset',
                          label: 'Reset to Unreviewed',
                          disabled: curStatus === 'unreviewed',
                          onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'unreviewed' }),
                        },
                        {
                          id: 'copy-id',
                          label: 'Copy Node ID',
                          separatorBefore: true,
                          onSelect: () => void copyClipboardText(n.id),
                        },
                      ],
                      n.id
                    );
                  }}
                  style={{
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    gap: 2,
                    padding: '6px 8px',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4, alignItems: 'center' }}>
                    <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                      {n.id}
                    </span>
                    <span style={{ display: 'inline-flex', gap: 3 }}>
                      {nodeIssues.some((i) => i.severity === 'error') && (
                        <span className="pill pill-redo" style={{ fontSize: 9, padding: '0 4px' }}>
                          broken
                        </span>
                      )}
                      {nodeIssues.some((i) => i.kind === 'orphan') && (
                        <span className="pill pill-edit" style={{ fontSize: 9, padding: '0 4px' }}>
                          orphan
                        </span>
                      )}
                      {rev && rev.status !== 'unreviewed' && (
                        <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                          {rev.status}
                        </span>
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {n.speaker ? `${n.speaker}: ` : ''}
                    {n.text || '(no text)'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  const centerPane = !activeFile || !graph ? (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Scanning narrative graphs…</div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Top Toolbar */}
      <div
        style={{
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 13.5 }}>{graph.title}</strong>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {activeFile.rel}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            className={viewMode === 'graph' ? 'active' : ''}
            onClick={() => setViewMode('graph')}
            style={{ fontSize: 11.5 }}
          >
            Flow Graph
          </button>
          <button
            type="button"
            className={viewMode === 'play' ? 'active' : ''}
            onClick={() => setViewMode('play')}
            style={{ fontSize: 11.5 }}
          >
            Playthrough & Polish
          </button>
          <button type="button" className="ghost" style={{ fontSize: 11.5 }} onClick={() => void handleCopySetup()}>
            {copiedPrompt ? 'Copied Setup Prompt!' : 'Setup Prompt'}
          </button>
        </div>
      </div>

      {/* Main Content */}
      {viewMode === 'graph' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <CanvasStage
              backdrop={backdrop}
              onBackdropChange={setBackdrop}
              zoom={zoom}
              onZoomChange={setZoom}
              toolbarExtra={
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {graph.nodes.length} nodes · start: {graph.startId}
                </span>
              }
            >
              <svg
                width={graph.bounds.width}
                height={graph.bounds.height}
                viewBox={`0 0 ${graph.bounds.width} ${graph.bounds.height}`}
                style={{ display: 'block' }}
              >
                <defs>
                  <marker id="narr-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#667085" />
                  </marker>
                  <marker id="narr-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#58d1eb" />
                  </marker>
                </defs>

                {/* Edges */}
                {graph.nodes.flatMap((n) => {
                  const src = graph.layout[n.id];
                  if (!src) return [];
                  const edges: Array<{ tgt: string; label?: string; cond?: string }> = [];
                  if (n.next) edges.push({ tgt: n.next });
                  for (const c of n.choices) {
                    if (c.next) edges.push({ tgt: c.next, label: c.text, cond: c.condition });
                  }
                  return edges.map((e, idx) => {
                    const dst = graph.layout[e.tgt];
                    if (!dst) return null;
                    const x1 = src.x + NODE_W;
                    const y1 = src.y + NODE_H / 2 + (idx - (edges.length - 1) / 2) * 10;
                    const x2 = dst.x;
                    const y2 = dst.y + NODE_H / 2;
                    const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
                    const onTrail = playTrail.includes(n.id) && playTrail.includes(e.tgt);
                    return (
                      <g key={`${n.id}-${e.tgt}-${idx}`}>
                        <path
                          d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke={onTrail ? '#58d1eb' : '#4a5568'}
                          strokeWidth={onTrail ? 2.2 : 1.4}
                          strokeDasharray={e.cond ? '4 3' : undefined}
                          markerEnd={onTrail ? 'url(#narr-arrow-active)' : 'url(#narr-arrow)'}
                        />
                        {e.cond && (
                          <text
                            x={(x1 + x2) / 2}
                            y={(y1 + y2) / 2 - 4}
                            textAnchor="middle"
                            fill="#e3b341"
                            fontSize={9}
                            fontFamily="var(--font-mono)"
                          >
                            [{e.cond}]
                          </text>
                        )}
                      </g>
                    );
                  });
                })}

                {/* Nodes */}
                {graph.nodes.map((n) => {
                  const pos = graph.layout[n.id];
                  if (!pos) return null;
                  const isSel = n.id === selectedNode?.id;
                  const isStart = n.id === graph.startId;
                  const nodeIssues = issuesByNode.get(n.id) || [];
                  const hasErr = nodeIssues.some((i) => i.severity === 'error');
                  const hasWarn = nodeIssues.some((i) => i.severity === 'warn');
                  const stroke = isSel
                    ? '#f0883e'
                    : hasErr
                    ? '#f85149'
                    : hasWarn
                    ? '#e3b341'
                    : isStart
                    ? '#3fb950'
                    : 'rgba(255,255,255,0.16)';
                  return (
                    <g
                      key={n.id}
                      transform={`translate(${pos.x}, ${pos.y})`}
                      onClick={() => {
                        setSelectedNodeId(n.id);
                        setPlayNodeId(n.id);
                      }}
                      onContextMenu={(e) => {
                        setSelectedNodeId(n.id);
                        const nodeKey = activeFile ? `${activeFile.rel}::${n.id}` : n.id;
                        const curStatus = ledgerApi.ledger.narrative_reviews?.[nodeKey]?.status || 'unreviewed';
                        ctxMenu.openMenu(
                          e,
                          [
                            {
                              id: 'play-from',
                              label: 'Start Playthrough from Here',
                              onSelect: () => {
                                setSelectedNodeId(n.id);
                                setPlayNodeId(n.id);
                                setPlayTrail([n.id]);
                                setViewMode('play');
                              },
                            },
                            {
                              id: 'approve',
                              label: 'Approve',
                              separatorBefore: true,
                              checked: curStatus === 'approved',
                              onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'approved' }),
                            },
                            {
                              id: 'edit',
                              label: 'Tweak',
                              checked: curStatus === 'edit',
                              onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'edit' }),
                            },
                            {
                              id: 'redo',
                              label: 'Replace',
                              checked: curStatus === 'redo',
                              onSelect: () => ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'redo' }),
                            },
                            {
                              id: 'copy-id',
                              label: 'Copy Node ID',
                              separatorBefore: true,
                              onSelect: () => void copyClipboardText(n.id),
                            },
                          ],
                          n.id
                        );
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        width={NODE_W}
                        height={NODE_H}
                        rx={7}
                        fill={isSel ? '#231b15' : '#141821'}
                        stroke={stroke}
                        strokeWidth={isSel ? 2.2 : 1.2}
                      />
                      <text x={9} y={16} fill="#eceff4" fontSize={10.5} fontWeight={700} fontFamily="var(--font-mono)">
                        {n.id.length > 22 ? `${n.id.slice(0, 21)}…` : n.id}
                      </text>
                      {n.end && (
                        <text x={NODE_W - 8} y={16} textAnchor="end" fill="#3fb950" fontSize={9} fontWeight={700}>
                          END
                        </text>
                      )}
                      {n.speaker && (
                        <text x={9} y={31} fill="#58d1eb" fontSize={9.5}>
                          {n.speaker.length > 26 ? `${n.speaker.slice(0, 25)}…` : n.speaker}
                        </text>
                      )}
                      <text x={9} y={48} fill="#98a2b3" fontSize={10}>
                        {(n.text || '(empty)').slice(0, 29)}
                        {n.text.length > 29 ? '…' : ''}
                      </text>
                      <text x={9} y={64} fill="#667085" fontSize={9} fontFamily="var(--font-mono)">
                        {n.choices.length > 0
                          ? `${n.choices.length} choice${n.choices.length === 1 ? '' : 's'}`
                          : n.next
                          ? `→ ${n.next}`
                          : n.end
                          ? 'terminal'
                          : 'dead end'}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </CanvasStage>
          </div>

          {/* Static Linter Footer Strip */}
          {graph.issues.length > 0 && (
            <div
              style={{
                maxHeight: 112,
                overflowY: 'auto',
                borderTop: '1px solid var(--border-subtle)',
                background: 'var(--bg-panel)',
                padding: '8px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <strong style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                Static Flow Linter ({graph.issues.length})
              </strong>
              {graph.issues.map((iss, idx) => (
                <div
                  key={idx}
                  onClick={() => setSelectedNodeId(iss.nodeId)}
                  style={{
                    fontSize: 11.5,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                  }}
                >
                  <span
                    className={`pill ${
                      iss.severity === 'error' ? 'pill-redo' : iss.severity === 'warn' ? 'pill-edit' : 'pill-re-review'
                    }`}
                  >
                    {iss.kind}
                  </span>
                  <span style={{ color: 'var(--text-secondary)' }}>{iss.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* INTERACTIVE PLAYTHROUGH & INLINE COPY POLISH */
        <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Simulated World Flags */}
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
              <strong style={{ fontSize: 12 }}>Simulated World Flags</strong>
              <button
                type="button"
                className="ghost"
                style={{ fontSize: 11 }}
                onClick={() => {
                  setPlayNodeId(graph.startId);
                  setSelectedNodeId(graph.startId);
                  setPlayTrail([graph.startId]);
                  setSimFlags({});
                }}
              >
                Reset Playthrough
              </button>
            </div>
            {graph.allFlags.length === 0 ? (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                No condition or effect flags defined in this graph.
              </div>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {graph.allFlags.map((flag) => {
                  const on = Boolean(simFlags[flag]);
                  return (
                    <button
                      key={flag}
                      type="button"
                      className={on ? 'active' : ''}
                      onClick={() => setSimFlags((prev) => ({ ...prev, [flag]: !prev[flag] }))}
                      style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                    >
                      {on ? '✓' : '○'} {flag}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Active Dialogue Stage */}
          {playNode && (
            <div
              style={{
                padding: 16,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-strong)',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  {playNode.speaker && (
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-cyan)' }}>
                      {playNode.speaker}
                    </span>
                  )}
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: playNode.speaker ? 8 : 0 }}>
                    #{playNode.id}
                  </span>
                </div>
                {playNode.end && <span className="pill pill-approved">End Node</span>}
              </div>

              <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                {playNode.text || '(empty node text)'}
              </div>

              {playNode.effects && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--status-approved)' }}>
                  Effects: {Object.entries(playNode.effects).map(([k, v]) => `${k}=${String(v)}`).join(', ')}
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                {playNode.choices.length > 0 ? (
                  playNode.choices.map((c, idx) => {
                    const unlocked = evaluateCondition(c.condition, simFlags);
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={!unlocked || !c.next}
                        onClick={() => handleChoose(c.next, c.effects)}
                        style={{
                          justifyContent: 'space-between',
                          textAlign: 'left',
                          padding: '9px 11px',
                          opacity: unlocked ? 1 : 0.48,
                        }}
                      >
                        <span>
                          <strong>{idx + 1}.</strong> {c.text}
                        </span>
                        <span className="mono" style={{ fontSize: 10.5, color: unlocked ? 'var(--text-muted)' : 'var(--status-edit)' }}>
                          {c.condition ? `[${c.condition}] ` : ''}
                          {c.next ? `→ ${c.next}` : '(no target)'}
                        </span>
                      </button>
                    );
                  })
                ) : playNode.next ? (
                  <button
                    type="button"
                    className="primary"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => handleChoose(playNode.next, playNode.effects)}
                  >
                    Continue → {playNode.next}
                  </button>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {playNode.end ? 'End of branch.' : 'Dead end (no choices or next target).'}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tasteful Inline Copy Polish for Selected Node */}
          {selectedNode && (
            <div
              style={{
                padding: 13,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 12 }}>Quick Copy Polish — #{selectedNode.id}</strong>
                <button
                  type="button"
                  className="primary"
                  disabled={!textDirty || saving}
                  onClick={() => void handleSaveNodeText()}
                  style={{ fontSize: 11.5 }}
                >
                  {saving ? 'Saving…' : textDirty ? 'Save Text *' : 'Saved'}
                </button>
              </div>
              <textarea
                rows={3}
                value={editText}
                onChange={(e) => {
                  setEditText(e.target.value);
                  setTextDirty(true);
                }}
                style={{ width: '100%', resize: 'vertical', lineHeight: 1.5 }}
              />
              {saveMsg && <div style={{ fontSize: 11.5, color: 'var(--accent-cyan)' }}>{saveMsg}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const reviewKey = activeFile && selectedNode ? `${activeFile.rel}::${selectedNode.id}` : '';
  const reviewEntry = (reviewKey && ledgerApi.ledger.narrative_reviews?.[reviewKey]) || {
    status: 'unreviewed' as ReviewStatus,
    tags: [],
    note: '',
    updated_at: '',
  };

  const rightPane = activeFile && selectedNode ? (
    <VerdictPanel
      title={`Node: ${selectedNode.id}`}
      subtitle={`${selectedNode.speaker || 'Narrator'} · ${selectedNode.choices.length} choice(s)`}
      modality="narrative"
      showTargetTier={false}
      status={reviewEntry.status}
      tags={reviewEntry.tags}
      note={reviewEntry.note}
      onChange={(patch) => void ledgerApi.setNarrativeVerdict({ key: reviewKey, ...patch })}
      extra={
        <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
          {selectedNode.text ? `"${selectedNode.text.slice(0, 140)}${selectedNode.text.length > 140 ? '…' : ''}"` : '(empty text)'}
        </div>
      }
    />
  ) : null;

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
