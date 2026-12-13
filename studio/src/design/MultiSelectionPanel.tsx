import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SceneDimension, SceneObject } from '../shared/sceneModel.ts';
import { ModalShell } from './ModalShell.tsx';

export interface MultiSelectionPanelProps {
  dimension: SceneDimension;
  editable: boolean;
  objects: SceneObject[];
  existingGroups: string[];
  hiddenIds: Set<string>;
  onClearSelection: () => void;
  onSoloSelect: (id: string) => void;
  onRemoveFromSelection: (id: string) => void;
  onBatchOffset: (delta: [number, number, number]) => void;
  onAlign: (axis: 0 | 1 | 2, mode: 'min' | 'center' | 'max') => void;
  onDistribute: (axis: 0 | 1 | 2) => void;
  onBatchDuplicate: () => void;
  onBatchDelete: () => void;
  onBatchToggleHide: (hide: boolean) => void;
  onBatchToggleLock: (lock: boolean) => void;
  onBatchSetGroup: (groupName: string | undefined) => void;
  onBatchSetProperty: (key: string, value: unknown) => void;
  onFrameSelection?: () => void;
}

const AXIS_COLORS = ['var(--status-redo)', 'var(--status-approved)', 'var(--accent-cyan)'];

export const MultiSelectionPanel: React.FC<MultiSelectionPanelProps> = ({
  dimension,
  editable,
  objects,
  existingGroups,
  hiddenIds,
  onClearSelection,
  onSoloSelect,
  onRemoveFromSelection,
  onBatchOffset,
  onAlign,
  onDistribute,
  onBatchDuplicate,
  onBatchDelete,
  onBatchToggleHide,
  onBatchToggleLock,
  onBatchSetGroup,
  onBatchSetProperty,
  onFrameSelection,
}) => {
  const [dx, setDx] = useState('0');
  const [dy, setDy] = useState('0');
  const [dz, setDz] = useState('0');
  const [groupDraft, setGroupDraft] = useState('');

  const unlockedCount = useMemo(() => objects.filter((o) => !o.locked).length, [objects]);
  const allLocked = unlockedCount === 0;
  const allHidden = useMemo(() => objects.every((o) => hiddenIds.has(o.id)), [objects, hiddenIds]);

  const kindBreakdown = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of objects) {
      counts.set(o.kind, (counts.get(o.kind) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [objects]);

  const sharedGroup = useMemo(() => {
    const groups = new Set(objects.map((o) => o.group || ''));
    if (groups.size === 1) {
      const only = Array.from(groups)[0];
      return only || null;
    }
    return '__mixed__';
  }, [objects]);

  const sharedColor = useMemo(() => {
    const colors = new Set(objects.map((o) => o.color));
    return colors.size === 1 ? Array.from(colors)[0] : null;
  }, [objects]);

  const hasAnyGroup = objects.some((o) => Boolean(o.group));

  const applyOffset = () => {
    const nx = Number(dx) || 0;
    const ny = Number(dy) || 0;
    const nz = dimension === '3d' ? Number(dz) || 0 : 0;
    if (nx === 0 && ny === 0 && nz === 0) return;
    onBatchOffset([nx, ny, nz]);
    setDx('0');
    setDy('0');
    setDz('0');
  };

  const applyGroupDraft = () => {
    const trimmed = groupDraft.trim();
    if (!trimmed) return;
    onBatchSetGroup(trimmed);
    setGroupDraft('');
  };

  return (
    <div
      data-testid="multi-select-panel"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong className="num" style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
            {objects.length} objects selected
          </strong>
          <button
            type="button"
            className="ghost"
            onClick={onClearSelection}
            style={{ fontSize: 11.5, padding: '4px 8px' }}
          >
            Clear
          </button>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {kindBreakdown.map(([kind, count]) => (
            <span key={kind} className="badge-neutral num">
              {count} {kind}
            </span>
          ))}
          {unlockedCount < objects.length && (
            <span className="pill pill-edit num">
              {objects.length - unlockedCount} locked
            </span>
          )}
        </div>
      </div>

      {/* Quick Batch Actions */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 8,
          borderTop: '1px solid var(--border-subtle)',
          paddingTop: 12,
        }}
      >
        <button
          type="button"
          data-testid="multi-dup-btn"
          disabled={!editable}
          onClick={onBatchDuplicate}
          style={{ justifyContent: 'space-between', fontSize: 12, padding: '6px 10px' }}
        >
          <span>Duplicate</span>
          <span className="kbd">⌘D</span>
        </button>
        <button
          type="button"
          data-testid="multi-hide-btn"
          onClick={() => onBatchToggleHide(!allHidden)}
          style={{ justifyContent: 'center', fontSize: 12, padding: '6px 10px' }}
        >
          {allHidden ? 'Show All' : 'Hide All'}
        </button>
        <button
          type="button"
          data-testid="multi-lock-btn"
          disabled={!editable}
          onClick={() => onBatchToggleLock(!allLocked)}
          style={{ justifyContent: 'center', fontSize: 12, padding: '6px 10px' }}
        >
          {allLocked ? 'Unlock All' : 'Lock All'}
        </button>
        <button
          type="button"
          data-testid="multi-delete-btn"
          className="btn-danger"
          disabled={!editable}
          onClick={onBatchDelete}
          style={{ justifyContent: 'center', fontSize: 12, padding: '6px 10px' }}
        >
          Delete ({objects.length})
        </button>
        {onFrameSelection && (
          <button
            type="button"
            className="ghost"
            onClick={onFrameSelection}
            style={{
              gridColumn: '1 / -1',
              justifyContent: 'space-between',
              fontSize: 12,
              padding: '6px 10px',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <span>Frame Selection</span>
            <span className="kbd">F</span>
          </button>
        )}
      </div>

      {/* Group Assignment */}
      {editable && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="section-heading">Group</span>
            {sharedGroup && sharedGroup !== '__mixed__' && (
              <span className="badge-neutral">{sharedGroup}</span>
            )}
            {sharedGroup === '__mixed__' && (
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Mixed</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              data-testid="multi-group-input"
              value={groupDraft}
              onChange={(e) => setGroupDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyGroupDraft();
                }
              }}
              placeholder="New or existing group name…"
              style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '4px 8px' }}
            />
            <button
              type="button"
              data-testid="multi-group-apply-btn"
              disabled={!groupDraft.trim()}
              onClick={applyGroupDraft}
              style={{ fontSize: 12, padding: '4px 10px', flexShrink: 0 }}
            >
              Add
            </button>
          </div>
          {existingGroups.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {existingGroups.map((g) => (
                <button
                  key={g}
                  type="button"
                  className={sharedGroup === g ? 'active' : 'ghost'}
                  onClick={() => onBatchSetGroup(g)}
                  style={{
                    fontSize: 11,
                    padding: '2px 8px',
                    border: sharedGroup === g ? '1px solid var(--accent-border)' : '1px solid var(--border-subtle)',
                  }}
                >
                  {g}
                </button>
              ))}
            </div>
          )}
          {hasAnyGroup && (
            <button
              type="button"
              data-testid="multi-group-remove-btn"
              className="ghost"
              onClick={() => onBatchSetGroup(undefined)}
              style={{ fontSize: 11.5, padding: '4px 8px', alignSelf: 'flex-start', color: 'var(--text-tertiary)' }}
            >
              Remove from group
            </button>
          )}
        </div>
      )}

      {/* Relative Offset */}
      {editable && unlockedCount > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
          }}
        >
          <span className="section-heading">Move offset</span>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: dimension === '3d' ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))',
              gap: 6,
            }}
          >
            {(
              [
                ['ΔX', dx, setDx, 0, 'multi-offset-x'],
                ['ΔY', dy, setDy, 1, 'multi-offset-y'],
                ...(dimension === '3d' ? ([['ΔZ', dz, setDz, 2, 'multi-offset-z']] as const) : []),
              ] as Array<readonly [string, string, (v: string) => void, number, string]>
            ).map(([lbl, val, setter, axisIdx, testId]) => (
              <label key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: AXIS_COLORS[axisIdx] }}>
                  {lbl}
                </span>
                <input
                  type="number"
                  step={dimension === '3d' ? 0.5 : 16}
                  data-testid={testId}
                  value={val}
                  onChange={(e) => setter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyOffset();
                  }}
                  style={{ width: '100%', minWidth: 0, padding: '4px 6px', fontSize: 11.5 }}
                />
              </label>
            ))}
          </div>
          <button
            type="button"
            data-testid="multi-offset-apply-btn"
            onClick={applyOffset}
            style={{ justifyContent: 'center', fontSize: 12, padding: '6px 10px' }}
          >
            Apply Offset
          </button>
        </div>
      )}

      {/* Align & Distribute */}
      {editable && unlockedCount >= 2 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
          }}
        >
          <span className="section-heading">Align &amp; distribute</span>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '28px repeat(3, 1fr)', alignItems: 'center', gap: 4 }}>
              <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: AXIS_COLORS[0] }}>X</span>
              <button type="button" data-testid="multi-align-x-min" onClick={() => onAlign(0, 'min')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                Left
              </button>
              <button type="button" data-testid="multi-align-x-center" onClick={() => onAlign(0, 'center')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                Center
              </button>
              <button type="button" data-testid="multi-align-x-max" onClick={() => onAlign(0, 'max')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                Right
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '28px repeat(3, 1fr)', alignItems: 'center', gap: 4 }}>
              <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: AXIS_COLORS[1] }}>Y</span>
              <button type="button" data-testid="multi-align-y-min" onClick={() => onAlign(1, 'min')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                {dimension === '3d' ? 'Min' : 'Top'}
              </button>
              <button type="button" data-testid="multi-align-y-center" onClick={() => onAlign(1, 'center')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                Middle
              </button>
              <button type="button" data-testid="multi-align-y-max" onClick={() => onAlign(1, 'max')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                {dimension === '3d' ? 'Max' : 'Bottom'}
              </button>
            </div>

            {dimension === '3d' && (
              <div style={{ display: 'grid', gridTemplateColumns: '28px repeat(3, 1fr)', alignItems: 'center', gap: 4 }}>
                <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: AXIS_COLORS[2] }}>Z</span>
                <button type="button" data-testid="multi-align-z-min" onClick={() => onAlign(2, 'min')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                  Back
                </button>
                <button type="button" data-testid="multi-align-z-center" onClick={() => onAlign(2, 'center')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                  Center
                </button>
                <button type="button" data-testid="multi-align-z-max" onClick={() => onAlign(2, 'max')} style={{ justifyContent: 'center', fontSize: 11, padding: '4px 0' }}>
                  Front
                </button>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
              <button
                type="button"
                data-testid="multi-dist-x"
                disabled={unlockedCount < 3}
                onClick={() => onDistribute(0)}
                style={{ flex: 1, justifyContent: 'center', fontSize: 11, padding: '4px 6px' }}
                title="Space 3+ objects evenly along X"
              >
                Distribute X
              </button>
              <button
                type="button"
                data-testid="multi-dist-y"
                disabled={unlockedCount < 3}
                onClick={() => onDistribute(1)}
                style={{ flex: 1, justifyContent: 'center', fontSize: 11, padding: '4px 6px' }}
                title="Space 3+ objects evenly along Y"
              >
                Distribute Y
              </button>
              {dimension === '3d' && (
                <button
                  type="button"
                  data-testid="multi-dist-z"
                  disabled={unlockedCount < 3}
                  onClick={() => onDistribute(2)}
                  style={{ flex: 1, justifyContent: 'center', fontSize: 11, padding: '4px 6px' }}
                  title="Space 3+ objects evenly along Z"
                >
                  Distribute Z
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Shared Color Property */}
      {editable && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
          }}
        >
          <span className="section-heading">Shared color</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="color"
              value={sharedColor && /^#[0-9a-fA-F]{6}$/.test(sharedColor) ? sharedColor : '#f4c430'}
              onChange={(e) => onBatchSetProperty('color', e.target.value)}
              style={{
                width: 28,
                height: 26,
                padding: 2,
                borderRadius: 'var(--radius-xs)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-input)',
                cursor: 'pointer',
              }}
            />
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {sharedColor || 'Mixed colors'}
            </span>
          </div>
        </div>
      )}

      {/* Selected Objects List */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          borderTop: '1px solid var(--border-subtle)',
          paddingTop: 12,
        }}
      >
        <span className="section-heading">Selected items</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 200, overflowY: 'auto' }}>
          {objects.map((obj) => (
            <div
              key={obj.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '4px 6px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-elevated)',
              }}
            >
              <button
                type="button"
                className="ghost"
                onClick={() => onSoloSelect(obj.id)}
                title="Select only this object"
                style={{
                  flex: 1,
                  minWidth: 0,
                  justifyContent: 'flex-start',
                  padding: '2px 4px',
                  fontSize: 12,
                  color: 'var(--text-primary)',
                }}
              >
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: obj.color, flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {obj.label}
                </span>
              </button>
              <button
                type="button"
                className="ghost"
                aria-label={`Remove ${obj.label} from selection`}
                onClick={() => onRemoveFromSelection(obj.id)}
                style={{ padding: '2px 6px', fontSize: 11, color: 'var(--text-tertiary)' }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export interface GroupAssignModalProps {
  open: boolean;
  count: number;
  existingGroups: string[];
  onAssign: (groupName: string) => void;
  onClose: () => void;
}

/**
 * Lightweight dialog triggered by "Add to Group…" in 2D/3D context menus.
 */
export const GroupAssignModal: React.FC<GroupAssignModalProps> = ({
  open,
  count,
  existingGroups,
  onAssign,
  onClose,
}) => {
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  if (!open) return null;

  const submit = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) return;
    onAssign(trimmed);
    onClose();
  };

  return (
    <ModalShell onClose={onClose} ariaLabel="Add to Group" width={380} zIndex={130} dataTestId="group-assign-modal">
      <div
        style={{
          padding: '14px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <strong style={{ fontSize: 14 }}>
          Add {count} {count === 1 ? 'object' : 'objects'} to group
        </strong>
        <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="group-assign-name-input" className="section-heading">
            Group name
          </label>
          <input
            ref={inputRef}
            id="group-assign-name-input"
            data-testid="group-assign-input"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit(name);
              } else if (e.key === 'Escape') {
                onClose();
              }
            }}
            placeholder="e.g. Market Stalls, North Gate, Boss Arena…"
          />
        </div>

        {existingGroups.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="section-heading">Existing groups</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {existingGroups.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => submit(g)}
                  style={{ fontSize: 12, padding: '4px 10px' }}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            data-testid="group-assign-confirm-btn"
            className="primary"
            disabled={!name.trim()}
            onClick={() => submit(name)}
          >
            Add to Group
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
