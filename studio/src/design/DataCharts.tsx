import React, { useMemo, useState } from 'react';

export interface DeltaBadgeProps {
  delta: number;
  format?: (value: number) => string;
  higherIsBetter?: boolean;
  epsilon?: number;
}

export const DeltaBadge: React.FC<DeltaBadgeProps> = ({
  delta,
  format = (v) => `${(v * 100).toFixed(1)}pp`,
  higherIsBetter = true,
  epsilon = 0.0005,
}) => {
  if (!Number.isFinite(delta) || Math.abs(delta) < epsilon) {
    return (
      <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginLeft: 4 }}>
        ±0
      </span>
    );
  }
  const positive = delta > 0;
  const good = higherIsBetter ? positive : !positive;
  const sign = positive ? '+' : '';
  return (
    <span
      className="mono"
      style={{
        fontSize: 10.5,
        fontWeight: 600,
        marginLeft: 5,
        padding: '1px 5px',
        borderRadius: 4,
        color: good ? 'var(--status-approved)' : 'var(--status-redo)',
        background: good ? 'var(--status-approved-soft)' : 'var(--status-redo-soft)',
      }}
    >
      {sign}
      {format(delta)}
    </span>
  );
};

export interface SortableColumn<T> {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
  sortValue?: (row: T) => number | string;
  render?: (row: T) => React.ReactNode;
  width?: number | string;
}

export interface SortableTableProps<T> {
  columns: SortableColumn<T>[];
  rows: T[];
  rowKey: (row: T, index: number) => string;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  selectedKey?: string | null;
  onRowClick?: (row: T) => void;
  /** Backwards-compatible alias for onRowClick (used in CUSTOM_TABS.md Recipe C) */
  onSelect?: (row: T) => void;
  emptyText?: string;
  maxHeight?: number | string;
}

export function SortableTable<T>({
  columns,
  rows,
  rowKey,
  initialSort,
  selectedKey,
  onRowClick,
  onSelect,
  emptyText = 'No rows to display.',
  maxHeight,
}: SortableTableProps<T>) {
  const handleRowSelect = onRowClick || onSelect;
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>(
    initialSort || { key: columns[0]?.key || '', dir: 'desc' }
  );

  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const mult = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = col.sortValue ? col.sortValue(a) : (a as Record<string, unknown>)[col.key];
      const bv = col.sortValue ? col.sortValue(b) : (b as Record<string, unknown>)[col.key];
      const an = typeof av === 'number' ? av : Number(av);
      const bn = typeof bv === 'number' ? bv : Number(bv);
      if (Number.isFinite(an) && Number.isFinite(bn)) {
        return (an - bn) * mult;
      }
      return String(av ?? '').localeCompare(String(bv ?? '')) * mult;
    });
  }, [columns, rows, sort]);

  const toggleSort = (key: string) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'desc' }
    );
  };

  if (rows.length === 0) {
    return (
      <div style={{ padding: '16px 12px', color: 'var(--text-muted)', fontSize: 12 }}>
        {emptyText}
      </div>
    );
  }

  return (
    <div
      style={{
        overflowX: 'auto',
        overflowY: maxHeight ? 'auto' : 'visible',
        maxHeight,
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--bg-input)',
      }}
    >
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr>
            {columns.map((col) => {
              const isActive = sort.key === col.key;
              return (
                <th
                  key={col.key}
                  onClick={() => toggleSort(col.key)}
                  style={{
                    textAlign: col.align || 'right',
                    padding: '7px 9px',
                    fontSize: 11,
                    fontWeight: 600,
                    color: isActive ? 'var(--accent-text)' : 'var(--text-secondary)',
                    background: 'var(--bg-elevated)',
                    borderBottom: '1px solid var(--border-subtle)',
                    cursor: 'pointer',
                    userSelect: 'none',
                    whiteSpace: 'nowrap',
                    position: 'sticky',
                    top: 0,
                    zIndex: 1,
                    width: col.width,
                  }}
                >
                  {col.label}
                  {isActive ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, idx) => {
            const key = rowKey(row, idx);
            const isSelected = selectedKey != null && key === selectedKey;
            return (
              <tr
                key={key}
                onClick={handleRowSelect ? () => handleRowSelect(row) : undefined}
                style={{
                  cursor: handleRowSelect ? 'pointer' : 'default',
                  background: isSelected
                    ? 'var(--accent-soft)'
                    : idx % 2 === 1
                    ? 'var(--surface-tint)'
                    : 'transparent',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={col.align === 'left' ? undefined : 'mono'}
                    style={{
                      textAlign: col.align || 'right',
                      padding: '6px 9px',
                      whiteSpace: 'nowrap',
                      color: isSelected ? 'var(--text-primary)' : undefined,
                    }}
                  >
                    {col.render ? col.render(row) : String((row as Record<string, unknown>)[col.key] ?? '—')}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export interface ScatterPoint {
  id: string;
  x: number;
  y: number;
  label: string;
  group?: string;
  color?: string;
  detail?: string;
  radius?: number;
  priority?: boolean;
}

export interface ScatterPlotProps {
  points: ScatterPoint[];
  xLabel: string;
  yLabel: string;
  /** Optional plain-English chart heading */
  title?: string;
  /** Optional 1-line explanation of what this plot shows and how to read good vs. bad */
  subtitle?: string;
  xFormat?: (v: number) => string;
  yFormat?: (v: number) => string;
  refX?: number;
  refY?: number;
  /** Plain-English label rendered next to refX dashed line */
  refXLabel?: string;
  /** Plain-English label rendered next to refY dashed line */
  refYLabel?: string;
  /** Subtle corner orientation hints (e.g. { topLeft: '↑ High value', bottomRight: '↓ Weak for cost' }) */
  quadrantLabels?: {
    topLeft?: string;
    topRight?: string;
    bottomLeft?: string;
    bottomRight?: string;
  };
  connectLine?: boolean;
  selectedId?: string | null;
  onSelect?: (point: ScatterPoint) => void;
  height?: number;
  labelMode?: 'smart' | 'all' | 'focus';
}

const GROUP_PALETTE = [
  '#f4c430',
  '#4ecdc4',
  '#52c47d',
  '#a371f7',
  '#e63946',
  '#5aa9e6',
  '#f0883e',
  '#f778ba',
];

function niceBounds(values: number[], refVal?: number): [number, number] {
  const finite = values.filter((v) => Number.isFinite(v));
  if (refVal !== undefined && Number.isFinite(refVal)) finite.push(refVal);
  if (finite.length === 0) return [0, 1];
  let lo = Math.min(...finite);
  let hi = Math.max(...finite);
  if (Math.abs(hi - lo) < 1e-9) {
    const pad = Math.abs(lo) > 1 ? Math.abs(lo) * 0.15 : 1;
    return [lo - pad, hi + pad];
  }
  const pad = (hi - lo) * 0.1;
  return [lo - pad, hi + pad];
}

export const ScatterPlot: React.FC<ScatterPlotProps> = ({
  points,
  xLabel,
  yLabel,
  title,
  subtitle,
  xFormat = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)),
  yFormat = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)),
  refX,
  refY,
  refXLabel,
  refYLabel,
  quadrantLabels,
  connectLine = false,
  selectedId,
  onSelect,
  height = 250,
  labelMode = 'smart',
}) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const validPoints = useMemo(
    () => points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    [points]
  );

  const groupColors = useMemo(() => {
    const map = new Map<string, string>();
    let idx = 0;
    for (const p of validPoints) {
      const g = p.group || 'Default';
      if (!map.has(g)) {
        map.set(g, p.color || GROUP_PALETTE[idx % GROUP_PALETTE.length]);
        idx += 1;
      }
    }
    return map;
  }, [validPoints]);

  if (validPoints.length === 0) {
    return (
      <div
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-muted)',
          fontSize: 12,
          background: 'var(--bg-input)',
          borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        No numeric points available for this plot.
      </div>
    );
  }

  const width = 560;
  const padL = 52;
  const padR = 18;
  const padT = 16;
  const padB = 38;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const [minX, maxX] = niceBounds(
    validPoints.map((p) => p.x),
    refX
  );
  const [minY, maxY] = niceBounds(
    validPoints.map((p) => p.y),
    refY
  );

  const sx = (v: number) => padL + ((v - minX) / (maxX - minX)) * plotW;
  const sy = (v: number) => padT + (1 - (v - minY) / (maxY - minY)) * plotH;

  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minX + t * (maxX - minX));
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minY + t * (maxY - minY));

  const sortedForLine = connectLine ? [...validPoints].sort((a, b) => a.x - b.x) : [];
  const linePath = sortedForLine
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}`)
    .join(' ');

  const hovered = validPoints.find((p) => p.id === hoveredId) || null;

  // Greedy 2D bounding-box label placement to avoid dense cluster overlap & right-edge clipping
  const labelPlacements = (() => {
    const map = new Map<string, { x: number; y: number; anchor: 'start' | 'end' }>();
    if (labelMode === 'focus') {
      for (const p of validPoints) {
        if (p.id !== selectedId && p.id !== hoveredId && !p.priority) continue;
        const cx = sx(p.x);
        const cy = sy(p.y);
        const flipLeft = cx > width - padR - 95;
        map.set(p.id, { x: flipLeft ? cx - 8 : cx + 7, y: cy + 3.5, anchor: flipLeft ? 'end' : 'start' });
      }
      return map;
    }

    const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const ordered = [...validPoints].sort((a, b) => {
      const rank = (p: ScatterPoint) =>
        p.id === selectedId ? 0 : p.id === hoveredId ? 1 : p.priority ? 2 : 3;
      return rank(a) - rank(b);
    });

    const overlaps = (box: { x1: number; y1: number; x2: number; y2: number }) =>
      placedBoxes.some((b) => box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1);

    for (const p of ordered) {
      const cx = sx(p.x);
      const cy = sy(p.y);
      const textW = Math.min(112, Math.max(28, p.label.length * 5.6));
      const textH = 13;
      const isForced = p.id === selectedId || p.id === hoveredId || labelMode === 'all';
      const preferLeft = cx + 7 + textW > width - padR + 4;
      const candidates: Array<{ x: number; y: number; anchor: 'start' | 'end'; x1: number; y1: number }> = preferLeft
        ? [
            { x: cx - 8, y: cy + 3.5, anchor: 'end', x1: cx - 8 - textW, y1: cy - 7 },
            { x: cx - 8, y: cy - 9, anchor: 'end', x1: cx - 8 - textW, y1: cy - 19 },
            { x: cx - 8, y: cy + 15, anchor: 'end', x1: cx - 8 - textW, y1: cy + 5 },
          ]
        : [
            { x: cx + 7, y: cy + 3.5, anchor: 'start', x1: cx + 7, y1: cy - 7 },
            { x: cx - 8, y: cy + 3.5, anchor: 'end', x1: cx - 8 - textW, y1: cy - 7 },
            { x: cx + 7, y: cy - 9, anchor: 'start', x1: cx + 7, y1: cy - 19 },
            { x: cx + 7, y: cy + 15, anchor: 'start', x1: cx + 7, y1: cy + 5 },
          ];

      let chosen: { x: number; y: number; anchor: 'start' | 'end' } | null = null;
      for (const c of candidates) {
        const box = { x1: c.x1, y1: c.y1, x2: c.x1 + textW, y2: c.y1 + textH };
        if (box.x1 < padL - 4 || box.x2 > width - 2 || box.y1 < 2 || box.y2 > height - padB + 4) {
          if (!isForced) continue;
        }
        if (!overlaps(box)) {
          placedBoxes.push(box);
          chosen = { x: c.x, y: c.y, anchor: c.anchor };
          break;
        }
      }
      if (!chosen && isForced) {
        const fb = candidates[0];
        chosen = { x: fb.x, y: fb.y, anchor: fb.anchor };
      }
      if (chosen) map.set(p.id, chosen);
    }
    return map;
  })();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {(title || subtitle) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {title && <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{title}</strong>}
          {subtitle && (
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
              {subtitle}
            </span>
          )}
        </div>
      )}
      <div
        style={{
          position: 'relative',
          background: 'var(--bg-input)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-sm)',
          padding: 4,
        }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }}>
          {/* Grid lines */}
          {yTicks.map((t, i) => {
            const y = sy(t);
            return (
              <g key={`y-${i}`}>
                <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="var(--chart-grid)" />
                <text
                  x={padL - 7}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--text-muted)"
                  fontSize={10}
                  fontFamily="var(--font-mono)"
                >
                  {yFormat(t)}
                </text>
              </g>
            );
          })}
          {xTicks.map((t, i) => {
            const x = sx(t);
            return (
              <g key={`x-${i}`}>
                <line x1={x} y1={padT} x2={x} y2={height - padB} stroke="var(--chart-grid)" />
                <text
                  x={x}
                  y={height - padB + 14}
                  textAnchor="middle"
                  fill="var(--text-muted)"
                  fontSize={10}
                  fontFamily="var(--font-mono)"
                >
                  {xFormat(t)}
                </text>
              </g>
            );
          })}

          {/* Subtle quadrant orientation hints */}
          {quadrantLabels?.topLeft && (
            <text x={padL + 6} y={padT + 12} fill="var(--text-tertiary)" fontSize={10}>
              {quadrantLabels.topLeft}
            </text>
          )}
          {quadrantLabels?.topRight && (
            <text x={width - padR - 6} y={padT + 12} textAnchor="end" fill="var(--text-tertiary)" fontSize={10}>
              {quadrantLabels.topRight}
            </text>
          )}
          {quadrantLabels?.bottomLeft && (
            <text x={padL + 6} y={height - padB - 6} fill="var(--text-tertiary)" fontSize={10}>
              {quadrantLabels.bottomLeft}
            </text>
          )}
          {quadrantLabels?.bottomRight && (
            <text x={width - padR - 6} y={height - padB - 6} textAnchor="end" fill="var(--text-tertiary)" fontSize={10}>
              {quadrantLabels.bottomRight}
            </text>
          )}

          {/* Reference lines (warm neutral/gold — cyan stays reserved for MCP/3D Z) */}
          {refY !== undefined && Number.isFinite(refY) && (
            <g>
              <line
                x1={padL}
                y1={sy(refY)}
                x2={width - padR}
                y2={sy(refY)}
                stroke="var(--accent-border)"
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              {refYLabel && (
                <text
                  x={width - padR - 4}
                  y={Math.max(padT + 10, sy(refY) - 4)}
                  textAnchor="end"
                  fill="var(--text-secondary)"
                  fontSize={10}
                  fontWeight={600}
                  style={{
                    paintOrder: 'stroke',
                    stroke: 'var(--bg-input)',
                    strokeWidth: 3,
                    strokeLinejoin: 'round',
                  }}
                >
                  {refYLabel}
                </text>
              )}
            </g>
          )}
          {refX !== undefined && Number.isFinite(refX) && (
            <g>
              <line
                x1={sx(refX)}
                y1={padT}
                x2={sx(refX)}
                y2={height - padB}
                stroke="var(--border-strong)"
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              {refXLabel && (
                <text
                  x={Math.min(width - padR - 4, sx(refX) + 5)}
                  y={padT + 11}
                  textAnchor="start"
                  fill="var(--text-secondary)"
                  fontSize={10}
                  fontWeight={600}
                  style={{
                    paintOrder: 'stroke',
                    stroke: 'var(--bg-input)',
                    strokeWidth: 3,
                    strokeLinejoin: 'round',
                  }}
                >
                  {refXLabel}
                </text>
              )}
            </g>
          )}

          {/* Optional progression curve line */}
          {connectLine && sortedForLine.length > 1 && (
            <path d={linePath} fill="none" stroke="var(--accent-border)" strokeWidth={1.75} />
          )}

          {/* Points */}
          {validPoints.map((p) => {
            const cx = sx(p.x);
            const cy = sy(p.y);
            const isSel = selectedId === p.id;
            const isHov = hoveredId === p.id;
            const color = p.color || groupColors.get(p.group || 'Default') || 'var(--accent)';
            const r = p.radius ?? (isSel ? 6.5 : isHov ? 6 : 4.6);
            return (
              <g
                key={p.id}
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
                onMouseEnter={() => setHoveredId(p.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === p.id ? null : prev))}
                onClick={() => onSelect?.(p)}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={color}
                  fillOpacity={isSel || isHov ? 1 : 0.85}
                  stroke={isSel ? 'var(--text-primary)' : isHov ? 'var(--text-secondary)' : 'var(--bg-app)'}
                  strokeWidth={isSel ? 2 : 1.2}
                />
                {(() => {
                  const lp = labelPlacements.get(p.id);
                  if (!lp) return null;
                  return (
                    <text
                      x={lp.x}
                      y={lp.y}
                      textAnchor={lp.anchor}
                      fill={isSel || isHov ? 'var(--text-primary)' : 'var(--text-secondary)'}
                      fontSize={isSel || isHov ? 10.5 : 9.5}
                      fontWeight={isSel ? 600 : 400}
                      style={{
                        pointerEvents: 'none',
                        paintOrder: 'stroke',
                        stroke: 'var(--bg-input)',
                        strokeWidth: 3,
                        strokeLinejoin: 'round',
                      }}
                    >
                      {p.label.length > 18 ? `${p.label.slice(0, 17)}…` : p.label}
                    </text>
                  );
                })()}
              </g>
            );
          })}

          {/* Axis labels */}
          <text x={padL + plotW / 2} y={height - 6} textAnchor="middle" fill="var(--text-tertiary)" fontSize={10.5}>
            {xLabel}
          </text>
          <text
            x={13}
            y={padT + plotH / 2}
            textAnchor="middle"
            fill="var(--text-tertiary)"
            fontSize={10.5}
            transform={`rotate(-90 13 ${padT + plotH / 2})`}
          >
            {yLabel}
          </text>
        </svg>

        {hovered && (
          <div
            style={{
              position: 'absolute',
              top: 8,
              right: 10,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-sm)',
              boxShadow: 'var(--shadow-popover)',
              padding: '5px 8px',
              fontSize: 11,
              color: 'var(--text-primary)',
              pointerEvents: 'none',
              maxWidth: 240,
            }}
          >
            <div style={{ fontWeight: 600 }}>{hovered.label}</div>
            <div className="mono" style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>
              {xLabel}: {xFormat(hovered.x)} · {yLabel}: {yFormat(hovered.y)}
            </div>
            {hovered.detail && (
              <div style={{ color: 'var(--text-muted)', fontSize: 10.5, marginTop: 2 }}>
                {hovered.detail}
              </div>
            )}
          </div>
        )}
      </div>

      {groupColors.size > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11, color: 'var(--text-secondary)' }}>
          {Array.from(groupColors.entries()).map(([group, color]) => (
            <span key={group} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: color,
                  display: 'inline-block',
                }}
              />
              {group}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export interface HeatmapCellData {
  value: number; // typically 0..1 win rate
  samples?: number;
  label?: string;
  detail?: string;
}

export interface HeatmapGridProps {
  rows: string[];
  cols: string[];
  rowLabels?: Record<string, string>;
  colLabels?: Record<string, string>;
  cells: Record<string, Record<string, HeatmapCellData>>;
  formatValue?: (v: number) => string;
  selectedCell?: { row: string; col: string } | null;
  onSelectCell?: (row: string, col: string, cell: HeatmapCellData) => void;
  /** Plain-English label for the row axis (replaces generic "Row vs Col") */
  rowAxisLabel?: string;
  /** Plain-English label for the column axis */
  colAxisLabel?: string;
  /** Show an explicit color scale legend below the matrix (default: true) */
  showLegend?: boolean;
  legendLabels?: [string, string, string];
}

function heatmapBg(v: number): string {
  const clamped = Math.max(0, Math.min(1, v));
  if (clamped >= 0.5) {
    const t = (clamped - 0.5) * 2;
    return `rgba(63, 185, 80, ${(0.08 + t * 0.44).toFixed(2)})`;
  }
  const t = (0.5 - clamped) * 2;
  return `rgba(248, 81, 73, ${(0.08 + t * 0.44).toFixed(2)})`;
}

export const HeatmapGrid: React.FC<HeatmapGridProps> = ({
  rows,
  cols,
  rowLabels = {},
  colLabels = {},
  cells,
  formatValue = (v) => `${Math.round(v * 100)}%`,
  selectedCell,
  onSelectCell,
  rowAxisLabel,
  colAxisLabel,
  showLegend = true,
  legendLabels = ['0% Row loses', '50% Even', '100% Row wins'],
}) => {
  if (rows.length === 0 || cols.length === 0) {
    return (
      <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
        No matrix cells recorded.
      </div>
    );
  }

  const cornerHeader =
    rowAxisLabel && colAxisLabel
      ? `${rowAxisLabel} ↓ vs ${colAxisLabel} →`
      : rowAxisLabel
        ? `${rowAxisLabel} ↓`
        : 'Row ↓ vs Col →';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
    <div
      style={{
        overflowX: 'auto',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--bg-input)',
      }}
    >
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 11 }}>
        <thead>
          <tr>
            <th
              style={{
                padding: '6px 8px',
                textAlign: 'left',
                color: 'var(--text-tertiary)',
                background: 'var(--bg-elevated)',
                borderBottom: '1px solid var(--border-subtle)',
                whiteSpace: 'nowrap',
              }}
            >
              {cornerHeader}
            </th>
            {cols.map((c) => (
              <th
                key={c}
                title={colLabels[c] || c}
                style={{
                  padding: '6px 6px',
                  textAlign: 'center',
                  color: 'var(--text-secondary)',
                  background: 'var(--bg-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  maxWidth: 78,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {colLabels[c] || c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r}>
              <td
                title={rowLabels[r] || r}
                style={{
                  padding: '6px 8px',
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  background: 'var(--bg-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  whiteSpace: 'nowrap',
                }}
              >
                {rowLabels[r] || r}
              </td>
              {cols.map((c) => {
                const cell = cells[r]?.[c];
                const isSel = selectedCell?.row === r && selectedCell?.col === c;
                if (!cell || !Number.isFinite(cell.value)) {
                  return (
                    <td
                      key={c}
                      style={{
                        textAlign: 'center',
                        padding: '6px 4px',
                        color: 'var(--text-muted)',
                        borderBottom: '1px solid var(--border-subtle)',
                      }}
                    >
                      —
                    </td>
                  );
                }
                return (
                  <td
                    key={c}
                    onClick={() => onSelectCell?.(r, c, cell)}
                    title={`${rowLabels[r] || r} vs ${colLabels[c] || c}: ${cell.label || formatValue(cell.value)}${cell.samples ? ` (n=${cell.samples})` : ''}${cell.detail ? ` — ${cell.detail}` : ''}`}
                    className="mono"
                    style={{
                      textAlign: 'center',
                      padding: '6px 5px',
                      background: heatmapBg(cell.value),
                      border: isSel ? '2px solid var(--accent)' : '1px solid var(--border-subtle)',
                      cursor: onSelectCell ? 'pointer' : 'default',
                      fontWeight: isSel ? 700 : 500,
                    }}
                  >
                    {cell.label || formatValue(cell.value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {showLegend && (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          fontSize: 10.5,
          color: 'var(--text-tertiary)',
          padding: '0 2px',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: 'rgba(248, 81, 73, 0.36)', display: 'inline-block' }} />
          {legendLabels[0]}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: 'var(--surface-tint)', border: '1px solid var(--border-subtle)', display: 'inline-block' }} />
          {legendLabels[1]}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: 'rgba(63, 185, 80, 0.36)', display: 'inline-block' }} />
          {legendLabels[2]}
        </span>
      </div>
    )}
    </div>
  );
};

export interface HistogramChartProps {
  values: number[];
  bins?: number;
  unit?: string;
  height?: number;
  color?: string;
  title?: string;
  subtitle?: string;
  xLabel?: string;
  yLabel?: string;
  /** Optional vertical reference threshold (e.g. 16.6 for 60 FPS frame budget) */
  targetValue?: number;
  targetLabel?: string;
}

export const HistogramChart: React.FC<HistogramChartProps> = ({
  values,
  bins = 12,
  unit = '',
  height = 148,
  color = 'var(--accent)',
  title,
  subtitle,
  xLabel,
  yLabel = 'Count',
  targetValue,
  targetLabel,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const finite = useMemo(() => values.filter((v) => Number.isFinite(v)), [values]);

  const stats = useMemo(() => {
    if (finite.length === 0) return null;
    const sorted = [...finite].sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    const mean = finite.reduce((s, v) => s + v, 0) / finite.length;
    const median = sorted[Math.floor(sorted.length / 2)];
    const binCount = Math.max(3, Math.min(24, bins));
    const span = Math.max(1e-6, max - min);
    const counts = Array.from({ length: binCount }, () => 0);
    for (const v of finite) {
      const idx = Math.min(binCount - 1, Math.floor(((v - min) / span) * binCount));
      counts[idx] += 1;
    }
    const maxCount = Math.max(1, ...counts);
    return { min, max, mean, median, counts, maxCount, span };
  }, [finite, bins]);

  if (!stats) {
    return (
      <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
        No samples recorded.
      </div>
    );
  }

  const width = 440;
  const padL = 34;
  const padR = 10;
  const padB = xLabel ? 32 : 22;
  const padT = 14;
  const plotW = width - padL - padR;
  const plotH = height - padB - padT;
  const barW = plotW / stats.counts.length;

  const targetX =
    targetValue !== undefined && Number.isFinite(targetValue) && targetValue >= stats.min && targetValue <= stats.max
      ? padL + ((targetValue - stats.min) / stats.span) * plotW
      : null;

  const hoveredBin =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < stats.counts.length
      ? {
          count: stats.counts[hoveredIdx],
          lo: stats.min + (hoveredIdx / stats.counts.length) * stats.span,
          hi: stats.min + ((hoveredIdx + 1) / stats.counts.length) * stats.span,
        }
      : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      {(title || subtitle) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {title && <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{title}</strong>}
          {subtitle && <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{subtitle}</span>}
        </div>
      )}
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <span>n={finite.length}</span>
        <span>mean {stats.mean.toFixed(1)}{unit}</span>
        <span>median {stats.median.toFixed(1)}{unit}</span>
        <span>range {stats.min.toFixed(1)}–{stats.max.toFixed(1)}{unit}</span>
        {hoveredBin && (
          <span style={{ color: 'var(--text-primary)', marginLeft: 'auto' }}>
            {hoveredBin.lo.toFixed(1)}–{hoveredBin.hi.toFixed(1)}{unit}: {hoveredBin.count} {yLabel.toLowerCase()}
          </span>
        )}
      </div>
      <div
        style={{
          background: 'var(--bg-input)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-sm)',
          padding: 4,
        }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }}>
          {/* Y axis max / zero labels */}
          <text x={padL - 5} y={padT + 8} textAnchor="end" fill="var(--text-muted)" fontSize={9.5} fontFamily="var(--font-mono)">
            {stats.maxCount}
          </text>
          <text x={padL - 5} y={padT + plotH} textAnchor="end" fill="var(--text-muted)" fontSize={9.5} fontFamily="var(--font-mono)">
            0
          </text>
          <text
            x={10}
            y={padT + plotH / 2}
            textAnchor="middle"
            fill="var(--text-muted)"
            fontSize={9.5}
            transform={`rotate(-90 10 ${padT + plotH / 2})`}
          >
            {yLabel}
          </text>

          {stats.counts.map((c, idx) => {
            const h = (c / stats.maxCount) * plotH;
            const x = padL + idx * barW;
            const y = padT + (plotH - h);
            const lo = stats.min + (idx / stats.counts.length) * stats.span;
            const hi = stats.min + ((idx + 1) / stats.counts.length) * stats.span;
            const isHov = hoveredIdx === idx;
            return (
              <g
                key={idx}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
              >
                <rect
                  x={x + 1}
                  y={y}
                  width={Math.max(2, barW - 2)}
                  height={Math.max(1, h)}
                  rx={2}
                  fill={color}
                  fillOpacity={isHov ? 1 : 0.78}
                >
                  <title>{`${lo.toFixed(1)}–${hi.toFixed(1)}${unit}: ${c} ${yLabel.toLowerCase()}`}</title>
                </rect>
              </g>
            );
          })}

          {targetX !== null && (
            <g>
              <line
                x1={targetX}
                y1={padT}
                x2={targetX}
                y2={padT + plotH}
                stroke="var(--status-redo)"
                strokeWidth={1.25}
                strokeDasharray="4 3"
              />
              {targetLabel && (
                <text
                  x={targetX > width - 90 ? targetX - 4 : targetX + 4}
                  y={padT + 9}
                  textAnchor={targetX > width - 90 ? 'end' : 'start'}
                  fill="var(--status-redo)"
                  fontSize={9.5}
                  fontWeight={600}
                >
                  {targetLabel}
                </text>
              )}
            </g>
          )}

          <text x={padL} y={padT + plotH + 12} fill="var(--text-tertiary)" fontSize={10} fontFamily="var(--font-mono)">
            {stats.min.toFixed(1)}{unit}
          </text>
          <text
            x={padL + plotW / 2}
            y={padT + plotH + 12}
            textAnchor="middle"
            fill="var(--text-tertiary)"
            fontSize={10}
            fontFamily="var(--font-mono)"
          >
            {((stats.min + stats.max) / 2).toFixed(1)}{unit}
          </text>
          <text
            x={width - padR}
            y={padT + plotH + 12}
            textAnchor="end"
            fill="var(--text-tertiary)"
            fontSize={10}
            fontFamily="var(--font-mono)"
          >
            {stats.max.toFixed(1)}{unit}
          </text>
          {xLabel && (
            <text
              x={padL + plotW / 2}
              y={height - 4}
              textAnchor="middle"
              fill="var(--text-tertiary)"
              fontSize={10}
            >
              {xLabel}
            </text>
          )}
        </svg>
      </div>
    </div>
  );
};

export interface StackedDriverItem {
  label: string;
  value: number;
  color?: string;
}

export interface StackedDriverBarProps {
  items: StackedDriverItem[];
}

export const StackedDriverBar: React.FC<StackedDriverBarProps> = ({ items }) => {
  const positive = items.filter((it) => Number.isFinite(it.value) && it.value > 0);
  const total = positive.reduce((s, it) => s + it.value, 0);

  if (total <= 0) {
    return (
      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
        No driver breakdown recorded.
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'flex',
          height: 18,
          borderRadius: 5,
          overflow: 'hidden',
          border: '1px solid var(--border-subtle)',
          background: 'var(--bg-input)',
        }}
      >
        {positive.map((it, idx) => {
          const pct = (it.value / total) * 100;
          const color = it.color || GROUP_PALETTE[idx % GROUP_PALETTE.length];
          return (
            <div
              key={it.label}
              title={`${it.label}: ${pct.toFixed(1)}% (${it.value})`}
              style={{
                width: `${pct}%`,
                background: color,
                minWidth: pct > 0.5 ? 2 : 0,
              }}
            />
          );
        })}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11 }}>
        {positive.map((it, idx) => {
          const pct = (it.value / total) * 100;
          const color = it.color || GROUP_PALETTE[idx % GROUP_PALETTE.length];
          return (
            <span
              key={it.label}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text-secondary)' }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 2, background: color, display: 'inline-block' }} />
              <span>{it.label}</span>
              <span className="mono" style={{ color: 'var(--text-primary)' }}>
                {pct.toFixed(1)}%
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
};
