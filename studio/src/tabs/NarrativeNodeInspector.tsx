import React, { useEffect, useMemo, useRef, useState } from 'react';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import type {
  NarrativeChoice,
  NarrativeGraph,
  NarrativeLintIssue,
  NarrativeNode,
} from '../shared/narrativeGraph.ts';
import type { ReviewReply, ReviewStatus, SimpleReviewEntry } from '../shared/types.ts';

export interface NarrativeNodeInspectorProps {
  graph: NarrativeGraph;
  node: NarrativeNode;
  issues: NarrativeLintIssue[];
  reviewEntry: SimpleReviewEntry;
  focusSignal: { seq: number; choiceIndex: number | null };
  onUpdateNode: (patch: {
    id?: string;
    speaker?: string;
    text?: string;
    next?: string | null;
    end?: boolean;
    condition?: string;
    effects?: Record<string, boolean | number | string> | undefined;
  }) => string | null; // returns error message or null on success
  onSetStart: () => void;
  onDuplicateNode: () => void;
  onDeleteNode: () => void;
  onAddChoice: () => void;
  onUpdateChoice: (choiceIndex: number, patch: Partial<NarrativeChoice>) => void;
  onDeleteChoice: (choiceIndex: number) => void;
  onReorderChoice: (fromIndex: number, toIndex: number) => void;
  onCreateMissingTarget: (missingId: string) => void;
  onVerdictChange: (patch: { status?: ReviewStatus; tags?: string[]; note?: string }) => void;
  onDeleteReply?: (reply: ReviewReply) => void;
}

type InspectorTab = 'edit' | 'review';

function parseEffectValue(raw: string): boolean | number | string {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return raw;
}

interface EffectsEditorProps {
  effects?: Record<string, boolean | number | string>;
  flagSuggestions: string[];
  onChange: (next: Record<string, boolean | number | string> | undefined) => void;
  compact?: boolean;
}

const EffectsEditor: React.FC<EffectsEditorProps> = ({
  effects,
  flagSuggestions,
  onChange,
  compact = false,
}) => {
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('true');
  const entries = Object.entries(effects || {});

  const handleAdd = () => {
    const k = newKey.trim();
    if (!k) return;
    onChange({
      ...(effects || {}),
      [k]: parseEffectValue(newVal),
    });
    setNewKey('');
    setNewVal('true');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {entries.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span
            className="mono"
            style={{
              fontSize: 10.5,
              color: 'var(--status-approved)',
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={k}
          >
            {k}
          </span>
          <input
            type="text"
            value={String(v)}
            onChange={(e) => {
              onChange({
                ...(effects || {}),
                [k]: parseEffectValue(e.target.value),
              });
            }}
            style={{ width: compact ? 64 : 78, fontSize: 11, padding: '2px 5px' }}
          />
          <button
            type="button"
            className="ghost"
            onClick={() => {
              const copy = { ...(effects || {}) };
              delete copy[k];
              onChange(Object.keys(copy).length > 0 ? copy : undefined);
            }}
            style={{ fontSize: 10.5, padding: '2px 5px', color: 'var(--text-muted)' }}
            title="Remove effect"
          >
            ✕
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 4 }}>
        <input
          type="text"
          list="narr-flag-suggestions"
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
          }}
          placeholder={compact ? 'flag_name' : 'Add effect flag…'}
          style={{ flex: 1, minWidth: 0, fontSize: 11, padding: '3px 6px' }}
        />
        <input
          type="text"
          value={newVal}
          onChange={(e) => setNewVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
          }}
          style={{ width: 54, fontSize: 11, padding: '3px 5px' }}
          title="Effect value (true, false, number, or string)"
        />
        <button
          type="button"
          className="ghost"
          disabled={!newKey.trim()}
          onClick={handleAdd}
          style={{ fontSize: 11, padding: '3px 6px' }}
        >
          +
        </button>
      </div>
      {flagSuggestions.length > 0 && (
        <datalist id="narr-flag-suggestions">
          {flagSuggestions.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
      )}
    </div>
  );
};

export const NarrativeNodeInspector: React.FC<NarrativeNodeInspectorProps> = ({
  graph,
  node,
  issues,
  reviewEntry,
  focusSignal,
  onUpdateNode,
  onSetStart,
  onDuplicateNode,
  onDeleteNode,
  onAddChoice,
  onUpdateChoice,
  onDeleteChoice,
  onReorderChoice,
  onCreateMissingTarget,
  onVerdictChange,
  onDeleteReply,
}) => {
  const [tab, setTab] = useState<InspectorTab>('edit');
  const [idDraft, setIdDraft] = useState(node.id);
  const [idError, setIdError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const choiceInputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  useEffect(() => {
    setIdDraft(node.id);
    setIdError(null);
    setConfirmDelete(false);
  }, [node.id]);

  useEffect(() => {
    if (focusSignal.seq === 0) return;
    setTab('edit');
    const raf = window.requestAnimationFrame(() => {
      if (focusSignal.choiceIndex !== null) {
        choiceInputRefs.current[focusSignal.choiceIndex]?.focus();
      } else {
        textAreaRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusSignal]);

  const speakers = useMemo(() => {
    const s = new Set<string>();
    for (const n of graph.nodes) {
      if (n.speaker.trim()) s.add(n.speaker.trim());
    }
    return Array.from(s).sort();
  }, [graph.nodes]);

  const nodeIds = useMemo(() => graph.nodes.map((n) => n.id), [graph.nodes]);
  const nodeIdSet = useMemo(() => new Set(nodeIds), [nodeIds]);

  const commitRename = () => {
    const trimmed = idDraft.trim();
    if (trimmed === node.id) {
      setIdError(null);
      return;
    }
    const err = onUpdateNode({ id: trimmed });
    setIdError(err);
    if (err) {
      setIdDraft(node.id);
    }
  };

  const hasReviewActivity =
    reviewEntry.status !== 'unreviewed' ||
    Boolean(reviewEntry.note?.trim()) ||
    (reviewEntry.tags?.length || 0) > 0;

  const isStart = graph.startId === node.id;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Inspector Mode Switcher */}
      <div
        style={{
          display: 'flex',
          gap: 4,
          padding: '8px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-testid="narr-inspector-tab-edit"
          className={tab === 'edit' ? 'active' : 'ghost'}
          onClick={() => setTab('edit')}
          style={{ flex: 1, justifyContent: 'center', fontSize: 11.5, padding: '5px 8px' }}
        >
          Edit Node
        </button>
        <button
          type="button"
          data-testid="narr-inspector-tab-review"
          className={tab === 'review' ? 'active' : 'ghost'}
          onClick={() => setTab('review')}
          style={{ flex: 1, justifyContent: 'center', fontSize: 11.5, padding: '5px 8px', gap: 5 }}
        >
          Review
          {hasReviewActivity && (
            <span
              className={`pill pill-${reviewEntry.status}`}
              style={{ fontSize: 9, padding: '0 4px' }}
            >
              {reviewEntry.status === 'unreviewed' ? 'note' : reviewEntry.status}
            </span>
          )}
        </button>
      </div>

      {tab === 'review' ? (
        <div style={{ flex: 1, overflowY: 'auto' }}>
          <VerdictPanel
            title={`Node: ${node.id}`}
            subtitle={`${node.speaker || 'Narrator'} · ${node.choices.length} choice(s)`}
            modality="narrative"
            showTargetTier={false}
            status={reviewEntry.status}
            tags={reviewEntry.tags}
            note={reviewEntry.note}
            replies={reviewEntry.replies}
            onDeleteReply={onDeleteReply}
            onChange={onVerdictChange}
            extra={
              <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                {node.text
                  ? `"${node.text.slice(0, 140)}${node.text.length > 140 ? '…' : ''}"`
                  : '(empty text)'}
              </div>
            }
          />
        </div>
      ) : (
        <div
          data-testid="narr-node-inspector"
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* Node ID & Role */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                NODE ID
              </label>
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                {isStart ? (
                  <span className="pill pill-approved" style={{ fontSize: 9.5 }}>
                    Start Node
                  </span>
                ) : (
                  <button
                    type="button"
                    className="ghost"
                    onClick={onSetStart}
                    style={{ fontSize: 10.5, padding: '1px 6px' }}
                  >
                    Set Start
                  </button>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5 }}>
              <input
                type="text"
                data-testid="narr-input-id"
                className="mono"
                value={idDraft}
                onChange={(e) => {
                  setIdDraft(e.target.value);
                  setIdError(null);
                }}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitRename();
                  }
                }}
                style={{ flex: 1, minWidth: 0, fontSize: 12 }}
              />
              {idDraft.trim() !== node.id && (
                <button
                  type="button"
                  data-testid="narr-btn-rename"
                  className="primary"
                  onClick={commitRename}
                  style={{ fontSize: 11, padding: '3px 8px' }}
                >
                  Rename
                </button>
              )}
            </div>
            {idError && (
              <div style={{ fontSize: 11, color: 'var(--status-redo)' }}>{idError}</div>
            )}
          </div>

          {/* Speaker */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
              SPEAKER
            </label>
            <input
              type="text"
              data-testid="narr-input-speaker"
              list="narr-speaker-suggestions"
              value={node.speaker}
              onChange={(e) => onUpdateNode({ speaker: e.target.value })}
              placeholder="Narrator / NPC name"
              style={{ fontSize: 12 }}
            />
            {speakers.length > 0 && (
              <datalist id="narr-speaker-suggestions">
                {speakers.map((sp) => (
                  <option key={sp} value={sp} />
                ))}
              </datalist>
            )}
          </div>

          {/* Dialogue Text */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
              DIALOGUE TEXT
            </label>
            <textarea
              ref={textAreaRef}
              data-testid="narr-input-text"
              rows={4}
              value={node.text}
              onChange={(e) => onUpdateNode({ text: e.target.value })}
              placeholder="Enter dialogue line or narration…"
              style={{ width: '100%', resize: 'vertical', lineHeight: 1.5, fontSize: 12 }}
            />
          </div>

          {/* End Node Toggle & Linear Target */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 9,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="narr-input-end"
                checked={node.end}
                onChange={(e) => onUpdateNode({ end: e.target.checked })}
              />
              <span>Terminal / End Node</span>
            </label>

            {node.choices.length === 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                  NEXT TARGET (LINEAR)
                </label>
                <select
                  data-testid="narr-select-next"
                  value={node.next || ''}
                  onChange={(e) => onUpdateNode({ next: e.target.value || null })}
                  style={{ fontSize: 12 }}
                >
                  <option value="">(none / terminal)</option>
                  {node.next && !nodeIdSet.has(node.next) && (
                    <option value={node.next}>⚠ {node.next} (missing)</option>
                  )}
                  {nodeIds.map((id) => (
                    <option key={id} value={id}>
                      → {id}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Choices Section */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                CHOICES ({node.choices.length})
              </span>
              <button
                type="button"
                data-testid="narr-inspector-add-choice"
                className="ghost"
                onClick={onAddChoice}
                style={{ fontSize: 11, padding: '2px 7px' }}
              >
                + Add Choice
              </button>
            </div>

            {node.choices.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Linear node. Add choices to create branching output pins.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {node.choices.map((choice, cIdx) => {
                  const isMissing = Boolean(choice.next && !nodeIdSet.has(choice.next));
                  return (
                    <div
                      key={cIdx}
                      data-testid={`narr-choice-card-${cIdx}`}
                      style={{
                        padding: 8,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        border: `1px solid ${isMissing ? 'var(--status-redo)' : 'var(--border-subtle)'}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                          Choice #{cIdx + 1}
                        </span>
                        <div style={{ display: 'flex', gap: 2 }}>
                          <button
                            type="button"
                            className="ghost"
                            disabled={cIdx === 0}
                            onClick={() => onReorderChoice(cIdx, cIdx - 1)}
                            style={{ fontSize: 10, padding: '1px 5px' }}
                            title="Move choice up"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="ghost"
                            disabled={cIdx === node.choices.length - 1}
                            onClick={() => onReorderChoice(cIdx, cIdx + 1)}
                            style={{ fontSize: 10, padding: '1px 5px' }}
                            title="Move choice down"
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            data-testid={`narr-choice-del-${cIdx}`}
                            className="ghost"
                            onClick={() => onDeleteChoice(cIdx)}
                            style={{ fontSize: 10, padding: '1px 5px', color: 'var(--status-redo)' }}
                            title="Delete choice"
                          >
                            ✕
                          </button>
                        </div>
                      </div>

                      <input
                        ref={(el) => {
                          choiceInputRefs.current[cIdx] = el;
                        }}
                        type="text"
                        data-testid={`narr-choice-text-${cIdx}`}
                        value={choice.text}
                        onChange={(e) => onUpdateChoice(cIdx, { text: e.target.value })}
                        placeholder="Choice button text"
                        style={{ fontSize: 11.5 }}
                      />

                      <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                        <select
                          data-testid={`narr-choice-next-${cIdx}`}
                          value={choice.next || ''}
                          onChange={(e) => onUpdateChoice(cIdx, { next: e.target.value || null })}
                          style={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
                        >
                          <option value="">(unwired)</option>
                          {isMissing && choice.next && (
                            <option value={choice.next}>⚠ {choice.next} (missing)</option>
                          )}
                          {nodeIds.map((id) => (
                            <option key={id} value={id}>
                              → {id}
                            </option>
                          ))}
                        </select>
                        {isMissing && choice.next && (
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => onCreateMissingTarget(choice.next!)}
                            style={{ fontSize: 10.5, padding: '3px 6px', color: 'var(--accent-text)' }}
                            title={`Create missing node "${choice.next}"`}
                          >
                            Create
                          </button>
                        )}
                      </div>

                      <input
                        type="text"
                        data-testid={`narr-choice-cond-${cIdx}`}
                        list="narr-flag-suggestions"
                        value={choice.condition || ''}
                        onChange={(e) => onUpdateChoice(cIdx, { condition: e.target.value })}
                        placeholder="Condition (e.g. has_key, !flag)"
                        className="mono"
                        style={{ fontSize: 11 }}
                      />

                      <EffectsEditor
                        effects={choice.effects}
                        flagSuggestions={graph.allFlags}
                        onChange={(nextEff) => onUpdateChoice(cIdx, { effects: nextEff })}
                        compact
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Node-level Condition & Effects */}
          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                NODE CONDITION
              </label>
              <input
                type="text"
                data-testid="narr-input-condition"
                list="narr-flag-suggestions"
                className="mono"
                value={node.condition || ''}
                onChange={(e) => onUpdateNode({ condition: e.target.value })}
                placeholder="Optional flag condition (e.g. has_key)"
                style={{ fontSize: 11.5 }}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                NODE EFFECTS
              </label>
              <EffectsEditor
                effects={node.effects}
                flagSuggestions={graph.allFlags}
                onChange={(nextEff) => onUpdateNode({ effects: nextEff })}
              />
            </div>
          </div>

          {/* Selected Node Lint Quick-Fixes */}
          {issues.length > 0 && (
            <div
              style={{
                borderTop: '1px solid var(--border-subtle)',
                paddingTop: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                LINT DIAGNOSTICS ({issues.length})
              </span>
              {issues.map((iss, idx) => {
                const brokenTargetMatch =
                  iss.kind === 'broken-link' ? iss.message.match(/target "([^"]+)"/) : null;
                const missingId = brokenTargetMatch?.[1];
                return (
                  <div
                    key={idx}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      fontSize: 11,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <span
                        className={`pill ${
                          iss.severity === 'error'
                            ? 'pill-redo'
                            : iss.severity === 'warn'
                            ? 'pill-edit'
                            : 'pill-re-review'
                        }`}
                      >
                        {iss.kind}
                      </span>
                      <span style={{ color: 'var(--text-secondary)' }}>{iss.message}</span>
                    </div>
                    {iss.kind === 'dead-end' && (
                      <button
                        type="button"
                        data-testid="narr-fix-dead-end"
                        className="ghost"
                        onClick={() => onUpdateNode({ end: true })}
                        style={{ alignSelf: 'flex-start', fontSize: 10.5, padding: '2px 7px' }}
                      >
                        Quick Fix: Mark as End Node
                      </button>
                    )}
                    {missingId && (
                      <button
                        type="button"
                        data-testid={`narr-fix-broken-${missingId}`}
                        className="ghost"
                        onClick={() => onCreateMissingTarget(missingId)}
                        style={{ alignSelf: 'flex-start', fontSize: 10.5, padding: '2px 7px' }}
                      >
                        Quick Fix: Create Node "{missingId}"
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Node Actions Footer */}
          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 10,
              display: 'flex',
              gap: 6,
            }}
          >
            <button
              type="button"
              data-testid="narr-btn-duplicate"
              className="ghost"
              onClick={onDuplicateNode}
              style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
            >
              Duplicate
            </button>
            <button
              type="button"
              data-testid="narr-btn-delete"
              className="ghost"
              disabled={graph.nodes.length <= 1}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                setConfirmDelete(false);
                onDeleteNode();
              }}
              style={{
                flex: 1,
                justifyContent: 'center',
                fontSize: 11.5,
                color: 'var(--status-redo)',
                background: confirmDelete ? 'rgba(248, 81, 73, 0.16)' : undefined,
              }}
            >
              {confirmDelete ? 'Confirm Delete' : 'Delete Node'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
