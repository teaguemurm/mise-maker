import React, { useState } from 'react';

export type GizmoAxis = 'x' | 'y' | 'xy';

export interface Gizmo2DProps {
  /** Center X in SVG coordinate space */
  x: number;
  /** Center Y in SVG coordinate space */
  y: number;
  /** True for Y-up worlds (e.g. Bevy Room Blueprint), false for screen-space Y-down */
  yUp?: boolean;
  /** Arrow length in SVG coordinate units (default 44) */
  size?: number;
  /** Currently dragged axis (renders alignment guide & highlights active arrow) */
  activeAxis?: GizmoAxis | null;
  /** Optional live coordinate badge text shown while dragging (e.g. "x: 160, y: 208") */
  coordLabel?: string;
  onAxisPointerDown: (e: React.PointerEvent, axis: GizmoAxis) => void;
}

/**
 * Interactive 2D translation gizmo (red +X arrow, green +Y arrow, center XY planar square)
 * matching Mise Maker's 3D TransformControls axis language.
 */
export const Gizmo2D: React.FC<Gizmo2DProps> = ({
  x,
  y,
  yUp = false,
  size = 44,
  activeAxis = null,
  coordLabel,
  onAxisPointerDown,
}) => {
  const [hoverAxis, setHoverAxis] = useState<GizmoAxis | null>(null);

  const yDir = yUp ? -1 : 1;
  const shaftLen = size;
  const headLen = Math.max(9, size * 0.24);
  const headHalfW = Math.max(4.5, size * 0.12);
  const centerBox = Math.max(10, size * 0.24);
  const strokeW = Math.max(2.4, size * 0.065);
  const hitW = Math.max(14, size * 0.34);

  const xHot = activeAxis === 'x' || hoverAxis === 'x';
  const yHot = activeAxis === 'y' || hoverAxis === 'y';
  const xyHot = activeAxis === 'xy' || hoverAxis === 'xy';

  const xColor = xHot ? '#ff7b86' : '#f05460';
  const yColor = yHot ? '#7ce5a1' : '#52c47d';
  const xyFill = xyHot ? 'rgba(244, 196, 48, 0.55)' : 'rgba(244, 196, 48, 0.28)';
  const xyStroke = xyHot ? '#ffffff' : '#f4c430';

  const yTip = yDir * shaftLen;
  const yBase = yDir * (shaftLen - headLen);

  return (
    <g
      data-testid="gizmo-2d"
      transform={`translate(${x}, ${y})`}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Subtle full-axis alignment guide while dragging on a constrained axis */}
      {activeAxis === 'x' && (
        <line
          x1={-2000}
          y1={0}
          x2={2000}
          y2={0}
          stroke="#f05460"
          strokeWidth={1.2}
          strokeDasharray="6 4"
          opacity={0.55}
          pointerEvents="none"
        />
      )}
      {activeAxis === 'y' && (
        <line
          x1={0}
          y1={-2000}
          x2={0}
          y2={2000}
          stroke="#52c47d"
          strokeWidth={1.2}
          strokeDasharray="6 4"
          opacity={0.55}
          pointerEvents="none"
        />
      )}

      {/* +X Axis Arrow (Red, horizontal) */}
      <g
        data-testid="gizmo-2d-x"
        style={{ cursor: 'ew-resize' }}
        onPointerEnter={() => setHoverAxis('x')}
        onPointerLeave={() => setHoverAxis((prev) => (prev === 'x' ? null : prev))}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onAxisPointerDown(e, 'x');
        }}
      >
        <title>Drag along X axis</title>
        {/* Invisible wide hit-area for effortless grabbing */}
        <line x1={centerBox * 0.5} y1={0} x2={shaftLen + 6} y2={0} stroke="transparent" strokeWidth={hitW} />
        {/* Dark outline for contrast on both light & dark textures */}
        <line
          x1={centerBox * 0.5}
          y1={0}
          x2={shaftLen - headLen * 0.7}
          y2={0}
          stroke="rgba(10, 12, 16, 0.85)"
          strokeWidth={strokeW + 2.2}
          strokeLinecap="round"
        />
        <line
          x1={centerBox * 0.5}
          y1={0}
          x2={shaftLen - headLen * 0.7}
          y2={0}
          stroke={xColor}
          strokeWidth={xHot ? strokeW + 0.8 : strokeW}
          strokeLinecap="round"
        />
        <polygon
          points={`${shaftLen},0 ${shaftLen - headLen},${-headHalfW} ${shaftLen - headLen},${headHalfW}`}
          fill={xColor}
          stroke="rgba(10, 12, 16, 0.85)"
          strokeWidth={1.2}
          strokeLinejoin="round"
        />
        <text
          x={shaftLen + 6}
          y={4}
          fill={xColor}
          stroke="rgba(10, 12, 16, 0.9)"
          strokeWidth={2.5}
          paintOrder="stroke"
          fontSize={Math.max(10, size * 0.24)}
          fontWeight={700}
          fontFamily="var(--font-mono)"
          pointerEvents="none"
        >
          X
        </text>
      </g>

      {/* +Y Axis Arrow (Green, vertical) */}
      <g
        data-testid="gizmo-2d-y"
        style={{ cursor: 'ns-resize' }}
        onPointerEnter={() => setHoverAxis('y')}
        onPointerLeave={() => setHoverAxis((prev) => (prev === 'y' ? null : prev))}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onAxisPointerDown(e, 'y');
        }}
      >
        <title>Drag along Y axis</title>
        <line x1={0} y1={yDir * centerBox * 0.5} x2={0} y2={yTip + yDir * 6} stroke="transparent" strokeWidth={hitW} />
        <line
          x1={0}
          y1={yDir * centerBox * 0.5}
          x2={0}
          y2={yDir * (shaftLen - headLen * 0.7)}
          stroke="rgba(10, 12, 16, 0.85)"
          strokeWidth={strokeW + 2.2}
          strokeLinecap="round"
        />
        <line
          x1={0}
          y1={yDir * centerBox * 0.5}
          x2={0}
          y2={yDir * (shaftLen - headLen * 0.7)}
          stroke={yColor}
          strokeWidth={yHot ? strokeW + 0.8 : strokeW}
          strokeLinecap="round"
        />
        <polygon
          points={`0,${yTip} ${-headHalfW},${yBase} ${headHalfW},${yBase}`}
          fill={yColor}
          stroke="rgba(10, 12, 16, 0.85)"
          strokeWidth={1.2}
          strokeLinejoin="round"
        />
        <text
          x={-4}
          y={yUp ? yTip - 6 : yTip + 13}
          fill={yColor}
          stroke="rgba(10, 12, 16, 0.9)"
          strokeWidth={2.5}
          paintOrder="stroke"
          fontSize={Math.max(10, size * 0.24)}
          fontWeight={700}
          fontFamily="var(--font-mono)"
          pointerEvents="none"
        >
          Y
        </text>
      </g>

      {/* Center XY Planar Move Handle */}
      <g
        data-testid="gizmo-2d-xy"
        style={{ cursor: 'move' }}
        onPointerEnter={() => setHoverAxis('xy')}
        onPointerLeave={() => setHoverAxis((prev) => (prev === 'xy' ? null : prev))}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onAxisPointerDown(e, 'xy');
        }}
      >
        <title>Drag freely (X + Y)</title>
        <rect
          x={-centerBox / 2}
          y={-centerBox / 2}
          width={centerBox}
          height={centerBox}
          rx={2.5}
          fill={xyFill}
          stroke={xyStroke}
          strokeWidth={xyHot ? 2.2 : 1.6}
        />
        <circle cx={0} cy={0} r={2} fill="#ffffff" pointerEvents="none" />
      </g>

      {/* Live coordinate readout pill while dragging */}
      {activeAxis && coordLabel && (
        <g transform={`translate(${centerBox * 0.9}, ${yUp ? centerBox + 14 : -(centerBox + 10)})`} pointerEvents="none">
          <rect
            x={-4}
            y={-12}
            width={Math.max(66, coordLabel.length * 6.8 + 10)}
            height={17}
            rx={4}
            fill="rgba(14, 14, 17, 0.9)"
            stroke="rgba(244, 196, 48, 0.55)"
            strokeWidth={1}
          />
          <text
            x={2}
            y={0}
            fill="#f4efe6"
            fontSize={10.5}
            fontWeight={600}
            fontFamily="var(--font-mono)"
          >
            {coordLabel}
          </text>
        </g>
      )}
    </g>
  );
};
