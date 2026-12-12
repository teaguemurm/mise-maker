import React from 'react';
import { Disclosure } from './Disclosure.tsx';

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
  /** Position step for numeric inputs */
  positionStep?: number;
  onPositionChange?: (next: number[]) => void;
  onRotationChange?: (next: number[]) => void;
  onScaleChange?: (next: number[]) => void;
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

function smartStep(num: number): number {
  if (!Number.isFinite(num)) return 1;
  if (Number.isInteger(num)) return 1;
  const abs = Math.abs(num);
  if (abs < 0.2) return 0.01;
  if (abs < 5) return 0.05;
  return 0.1;
}

function rgbTupleToHex(arr: number[]): string {
  const toByte = (v: number) => {
    const scaled = v <= 1 ? Math.round(Math.max(0, Math.min(1, v)) * 255) : Math.round(Math.max(0, Math.min(255, v)));
    return scaled.toString(16).padStart(2, '0');
  };
  return `#${toByte(arr[0])}${toByte(arr[1])}${toByte(arr[2])}`;
}

function hexToRgbTuple(hex: string, normalized: boolean): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  if (normalized) {
    return [
      Math.round((r / 255) * 100) / 100,
      Math.round((g / 255) * 100) / 100,
      Math.round((b / 255) * 100) / 100,
    ];
  }
  return [r, g, b];
}

function isColorKey(key: string): boolean {
  return /color|tint|emissive/i.test(key);
}

const AXIS_COLORS = ['#f85149', '#3fb950', '#58a6ff'];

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
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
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
                <input
                  type="number"
                  step={positionStep}
                  disabled={!editable || !onPositionChange}
                  data-testid={`transform-pos-${lbl.toLowerCase()}`}
                  value={Number.isFinite(position[idx]) ? position[idx] : 0}
                  onChange={(e) => {
                    if (!onPositionChange) return;
                    const val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    const next = [...position];
                    next[idx] = val;
                    onPositionChange(next);
                  }}
                  style={{ width: '100%', minWidth: 0, padding: '3px 5px', fontSize: 11.5 }}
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
                  <input
                    type="number"
                    step={5}
                    disabled={!editable || !onRotationChange}
                    data-testid={`transform-rot-${lbl.toLowerCase()}`}
                    value={Number.isFinite(rotationDeg[idx]) ? rotationDeg[idx] : 0}
                    onChange={(e) => {
                      if (!onRotationChange) return;
                      const val = Number(e.target.value);
                      if (!Number.isFinite(val)) return;
                      const next = [...rotationDeg];
                      next[idx] = val;
                      onRotationChange(next);
                    }}
                    style={{ width: '100%', minWidth: 0, padding: '3px 5px', fontSize: 11.5 }}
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
                  <input
                    type="number"
                    step={0.1}
                    disabled={!editable || !onScaleChange}
                    data-testid={`transform-scale-${lbl.toLowerCase()}`}
                    value={Number.isFinite(scale[idx]) ? scale[idx] : 1}
                    onChange={(e) => {
                      if (!onScaleChange) return;
                      const val = Number(e.target.value);
                      if (!Number.isFinite(val)) return;
                      const next = [...scale];
                      next[idx] = val;
                      onScaleChange(next);
                    }}
                    style={{ width: '100%', minWidth: 0, padding: '3px 5px', fontSize: 11.5 }}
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
            gap: 6,
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 8,
          }}
        >
          <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
            Basic Properties
          </div>
          {basicProps.map(({ key, value }) => {
            const isId = key === 'id';
            if (typeof value === 'boolean') {
              return (
                <label
                  key={key}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5 }}
                >
                  <span style={{ color: 'var(--text-secondary)' }}>{humanizeKey(key)}</span>
                  <input
                    type="checkbox"
                    disabled={!editable || !onPropertyChange}
                    data-testid={`prop-${key}`}
                    checked={value}
                    onChange={(e) => onPropertyChange?.(key, e.target.checked)}
                  />
                </label>
              );
            }

            if (typeof value === 'number') {
              return (
                <label
                  key={key}
                  style={{ display: 'grid', gridTemplateColumns: '105px minmax(0, 1fr)', alignItems: 'center', gap: 6, fontSize: 11.5 }}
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
                  <input
                    type="number"
                    step={smartStep(value)}
                    disabled={!editable || !onPropertyChange}
                    data-testid={`prop-${key}`}
                    value={value}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n)) onPropertyChange?.(key, n);
                    }}
                    style={{ width: '100%', padding: '3px 6px', fontSize: 11.5 }}
                  />
                </label>
              );
            }

            if (typeof value === 'string') {
              const isHexColor = isColorKey(key) && /^#[0-9a-fA-F]{6}$/.test(value.trim());
              return (
                <label
                  key={key}
                  style={{ display: 'grid', gridTemplateColumns: '105px minmax(0, 1fr)', alignItems: 'center', gap: 6, fontSize: 11.5 }}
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
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', minWidth: 0 }}>
                    {isHexColor && (
                      <input
                        type="color"
                        disabled={!editable || !onPropertyChange}
                        value={value}
                        onChange={(e) => onPropertyChange?.(key, e.target.value)}
                        style={{ width: 24, height: 22, padding: 0, border: 'none', background: 'transparent', flexShrink: 0 }}
                      />
                    )}
                    <input
                      type="text"
                      disabled={!editable || isId || !onPropertyChange}
                      data-testid={`prop-${key}`}
                      value={value}
                      onChange={(e) => onPropertyChange?.(key, e.target.value)}
                      style={{
                        width: '100%',
                        minWidth: 0,
                        padding: '3px 6px',
                        fontSize: 11.5,
                        opacity: isId ? 0.7 : 1,
                      }}
                    />
                  </div>
                </label>
              );
            }

            if (Array.isArray(value) && value.length === 3 && isColorKey(key) && value.every((n) => typeof n === 'number')) {
              const normalized = value.every((n) => n <= 1.01);
              return (
                <label
                  key={key}
                  style={{ display: 'grid', gridTemplateColumns: '105px minmax(0, 1fr)', alignItems: 'center', gap: 6, fontSize: 11.5 }}
                >
                  <span style={{ color: 'var(--text-secondary)' }}>{humanizeKey(key)}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="color"
                      disabled={!editable || !onPropertyChange}
                      value={rgbTupleToHex(value as number[])}
                      onChange={(e) => onPropertyChange?.(key, hexToRgbTuple(e.target.value, normalized))}
                      style={{ width: 28, height: 22, padding: 0, border: 'none', background: 'transparent' }}
                    />
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      [{(value as number[]).map((n) => Number(n.toFixed(2))).join(', ')}]
                    </span>
                  </div>
                </label>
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
