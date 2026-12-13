import React, { useEffect, useState } from 'react';
import type { DataFieldContextPayload, DataFieldPath } from '../shared/dataFields.ts';
import { Disclosure } from './Disclosure.tsx';
import { SmartFieldControl } from './SmartFieldControl.tsx';

/**
 * Numeric input that tracks a local draft string while editing so multi-digit
 * typing previews smoothly without polluting Undo on every keystroke, and commits
 * a single Undo step on blur/Enter.
 */
const NumericDraftInput: React.FC<{
  value: number;
  step: number;
  min?: number;
  disabled?: boolean;
  testId?: string;
  onChangeValue: (val: number, commit: boolean) => void;
}> = ({ value, step, min, disabled, testId, onChangeValue }) => {
  const safeVal = Number.isFinite(value) ? value : 0;
  const [draft, setDraft] = useState<string>(String(safeVal));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(safeVal));
    }
  }, [safeVal, focused]);

  const commitDraft = (raw: string) => {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      const clamped = min !== undefined ? Math.max(min, parsed) : parsed;
      onChangeValue(clamped, true);
      setDraft(String(clamped));
    } else {
      setDraft(String(safeVal));
    }
  };

  return (
    <input
      type="number"
      step={step}
      min={min}
      disabled={disabled}
      data-testid={testId}
      value={focused ? draft : safeVal}
      onFocus={() => {
        setFocused(true);
        setDraft(String(safeVal));
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = Number(raw);
        if (raw.trim() !== '' && Number.isFinite(parsed)) {
          const clamped = min !== undefined ? Math.max(min, parsed) : parsed;
          onChangeValue(clamped, false);
        }
      }}
      onBlur={(e) => {
        setFocused(false);
        commitDraft(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setDraft(String(safeVal));
          setFocused(false);
          e.currentTarget.blur();
        }
      }}
      style={{ width: '100%', minWidth: 0, padding: '4px 6px', fontSize: 11.5 }}
    />
  );
};

export interface ObjectPropertyEditorProps {
  title: string;
  subtitle?: string;
  dimension: '2d-grid' | '2d' | '3d';
  editable: boolean;
  readOnlyReason?: string;
  /** Position coordinates: [col, row] for 2d-grid, [x, y] for 2d, [x, y, z] for 3d */
  position: number[];
  /** Optional 2D [rz] or 3D [rx, ry, rz] Euler rotation in degrees */
  rotationDeg?: number[];
  /** Optional 2D [sx, sy] or 3D [sx, sy, sz] scale */
  scale?: number[];
  /** Optional width/height (for rectangular 2D entities like rooms/walls/gates) */
  rectSize?: { width: number; height: number };
  /** Basic top-level properties (primitive / short numeric tuple) */
  basicProps: Array<{ key: string; value: unknown }>;
  /** Full raw JSON object for the collapsed Raw JSON disclosure */
  rawObject?: Record<string, unknown>;
  /** Optional game-aware field context (Layer 2 schema rules + assets) */
  fieldContext?: DataFieldContextPayload | null;
  /** Full raw document for live $self reference lookups */
  draftData?: unknown;
  /** JSON path to this object inside the file (e.g. ['objects', 2]) */
  recordPathPrefix?: DataFieldPath;
  /** Sibling objects in the same array for Layer 1 enum/tag suggestions */
  siblingObjects?: Array<Record<string, unknown>>;
  /** Position step for numeric inputs */
  positionStep?: number;
  onPositionChange?: (next: number[], commit?: boolean) => void;
  onRotationChange?: (next: number[], commit?: boolean) => void;
  onScaleChange?: (next: number[], commit?: boolean) => void;
  onRectSizeChange?: (next: { width: number; height: number }) => void;
  onPropertyChange?: (key: string, value: unknown) => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
}

function humanizeKey(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const AXIS_COLORS = ['var(--status-redo)', 'var(--status-approved)', 'var(--accent-cyan)'];

export const ObjectPropertyEditor: React.FC<ObjectPropertyEditorProps> = ({
  title,
  subtitle,
  dimension,
  editable,
  readOnlyReason,
  position,
  rotationDeg,
  scale,
  rectSize,
  basicProps,
  rawObject,
  fieldContext,
  draftData,
  recordPathPrefix,
  siblingObjects,
  positionStep = dimension === '3d' ? 0.25 : 1,
  onPositionChange,
  onRotationChange,
  onScaleChange,
  onRectSizeChange,
  onPropertyChange,
  onDuplicate,
  onDelete,
}) => {
  const posLabels = dimension === '2d-grid' ? ['Col', 'Row'] : dimension === '3d' ? ['X', 'Y', 'Z'] : ['X', 'Y'];

  return (
    <div
      data-testid="object-property-editor"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        borderBottom: '1px solid var(--border-subtle)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <strong style={{ fontSize: 13, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {title}
          </strong>
          {subtitle && (
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
              {subtitle}
            </div>
          )}
        </div>
        {editable ? (
          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
            {onDuplicate && (
              <button
                type="button"
                className="ghost"
                onClick={onDuplicate}
                title="Duplicate object (Cmd+D)"
                data-testid="scene-duplicate-btn"
                style={{ fontSize: 11, padding: '2px 6px' }}
              >
                Dup
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                className="ghost"
                onClick={onDelete}
                title="Delete object (undoable with Cmd+Z)"
                data-testid="scene-delete-btn"
                style={{ fontSize: 11, padding: '2px 6px', color: 'var(--status-redo)' }}
              >
                Del
              </button>
            )}
          </div>
        ) : (
          <span className="pill pill-unreviewed" style={{ fontSize: 9.5, flexShrink: 0 }}>
            Read-Only
          </span>
        )}
      </div>

      {!editable && readOnlyReason && (
        <div
          style={{
            fontSize: 11,
            color: 'var(--text-muted)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 5,
            padding: '6px 8px',
          }}
        >
          {readOnlyReason}
        </div>
      )}

      {/* Transform Section */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="section-heading">
          Transform
        </div>

        {/* Position */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Position</span>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${posLabels.length}, minmax(0, 1fr))`, gap: 5 }}>
            {posLabels.map((lbl, idx) => (
              <label key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                <span
                  className="mono"
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: AXIS_COLORS[idx] || 'var(--text-muted)',
                    minWidth: dimension === '2d-grid' ? 22 : 11,
                  }}
                >
                  {lbl}
                </span>
                <NumericDraftInput
                  value={position[idx]}
                  step={positionStep}
                  disabled={!editable || !onPositionChange}
                  testId={`transform-pos-${lbl.toLowerCase()}`}
                  onChangeValue={(val, commit) => {
                    if (!onPositionChange) return;
                    const next = [...position];
                    next[idx] = val;
                    onPositionChange(next, commit);
                  }}
                />
              </label>
            ))}
          </div>
        </div>

        {/* Optional 2D Rect Size (width / height) */}
        {rectSize && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Size</span>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', minWidth: 14 }}>W</span>
                <input
                  type="number"
                  step={positionStep}
                  min={1}
                  disabled={!editable || !onRectSizeChange}
                  value={rectSize.width}
                  onChange={(e) => {
                    const val = Math.max(1, Number(e.target.value) || 1);
                    onRectSizeChange?.({ ...rectSize, width: val });
                  }}
                  style={{ width: '100%', padding: '3px 5px', fontSize: 11.5 }}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', minWidth: 14 }}>H</span>
                <input
                  type="number"
                  step={positionStep}
                  min={1}
                  disabled={!editable || !onRectSizeChange}
                  value={rectSize.height}
                  onChange={(e) => {
                    const val = Math.max(1, Number(e.target.value) || 1);
                    onRectSizeChange?.({ ...rectSize, height: val });
                  }}
                  style={{ width: '100%', padding: '3px 5px', fontSize: 11.5 }}
                />
              </label>
            </div>
          </div>
        )}

        {/* Rotation (deg) */}
        {rotationDeg && rotationDeg.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Rotation (deg)</span>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${rotationDeg.length}, minmax(0, 1fr))`, gap: 5 }}>
              {(rotationDeg.length === 1 ? ['Z'] : ['X', 'Y', 'Z']).map((lbl, idx) => (
                <label key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: AXIS_COLORS[rotationDeg.length === 1 ? 2 : idx] || 'var(--text-muted)',
                      minWidth: 11,
                    }}
                  >
                    {lbl}
                  </span>
                  <NumericDraftInput
                    value={rotationDeg[idx]}
                    step={5}
                    disabled={!editable || !onRotationChange}
                    testId={`transform-rot-${lbl.toLowerCase()}`}
                    onChangeValue={(val, commit) => {
                      if (!onRotationChange) return;
                      const next = [...rotationDeg];
                      next[idx] = val;
                      onRotationChange(next, commit);
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Scale */}
        {scale && scale.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Scale</span>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${scale.length}, minmax(0, 1fr))`, gap: 5 }}>
              {(scale.length === 2 ? ['X', 'Y'] : ['X', 'Y', 'Z']).map((lbl, idx) => (
                <label key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: AXIS_COLORS[idx] || 'var(--text-muted)',
                      minWidth: 11,
                    }}
                  >
                    {lbl}
                  </span>
                  <NumericDraftInput
                    value={Number.isFinite(scale[idx]) ? scale[idx] : 1}
                    step={0.1}
                    disabled={!editable || !onScaleChange}
                    testId={`transform-scale-${lbl.toLowerCase()}`}
                    onChangeValue={(val, commit) => {
                      if (!onScaleChange) return;
                      const next = [...scale];
                      next[idx] = val;
                      onScaleChange(next, commit);
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Basic Properties Section */}
      {basicProps.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
          }}
        >
          <div className="section-heading">
            Basic properties
          </div>
          {basicProps.map(({ key, value }) => {
            const propPath: DataFieldPath = recordPathPrefix ? [...recordPathPrefix, key] : [key];
            const isBool = typeof value === 'boolean';
            const isTagArray = Array.isArray(value) && value.every((v) => typeof v === 'string');
            const isLongText = typeof value === 'string' && (value.includes('\n') || value.length > 90);

            if (isBool) {
              return (
                <label
                  key={key}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '96px minmax(0, 1fr)',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12,
                    minHeight: 26,
                  }}
                >
                  <span style={{ color: 'var(--text-secondary)' }}>{humanizeKey(key)}</span>
                  <SmartFieldControl
                    keyName={key}
                    path={propPath}
                    value={value}
                    disabled={!editable || !onPropertyChange}
                    density="compact"
                    fieldContext={fieldContext}
                    draftData={draftData}
                    siblingRecords={siblingObjects}
                    inputTestId={`prop-${key}`}
                    onChange={(next) => onPropertyChange?.(key, next)}
                  />
                </label>
              );
            }

            if (
              typeof value === 'number' ||
              typeof value === 'string' ||
              (Array.isArray(value) && value.length >= 2 && value.length <= 4 && value.every((n) => typeof n === 'number')) ||
              isTagArray
            ) {
              return (
                <div
                  key={key}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isTagArray || isLongText ? '1fr' : '96px minmax(0, 1fr)',
                    alignItems: isTagArray || isLongText ? 'stretch' : 'center',
                    gap: isTagArray || isLongText ? 4 : 8,
                    fontSize: 12,
                  }}
                >
                  <span
                    style={{
                      color: 'var(--text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={key}
                  >
                    {humanizeKey(key)}
                  </span>
                  <SmartFieldControl
                    keyName={key}
                    path={propPath}
                    value={value}
                    disabled={!editable || !onPropertyChange}
                    density="compact"
                    fieldContext={fieldContext}
                    draftData={draftData}
                    siblingRecords={siblingObjects}
                    inputTestId={`prop-${key}`}
                    onChange={(next) => onPropertyChange?.(key, next)}
                  />
                </div>
              );
            }

            return null;
          })}
        </div>
      )}

      {rawObject && (
        <Disclosure title="Raw Object JSON">
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 7,
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 5,
              fontSize: 10,
              overflow: 'auto',
              maxHeight: 140,
              color: 'var(--text-secondary)',
            }}
          >
            {JSON.stringify(rawObject, null, 2)}
          </pre>
        </Disclosure>
      )}
    </div>
  );
};
