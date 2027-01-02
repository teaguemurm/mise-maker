import React, { useEffect, useRef } from 'react';
import { FeedbackIntentToggle } from '../design/FeedbackIntentToggle.tsx';
import { formatAnnotationShapeLabel, getShapeAnchor } from '../shared/captureGeometry.ts';
import type {
  CaptureAnnotation,
  CaptureAnnotationShape,
  CaptureCropRect,
  FeedbackIntent,
} from '../shared/types.ts';

export type StageTool =
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'pin'
  | 'freehand'
  | 'ruler'
  | 'eyedropper'
  | 'pan';

export interface ActiveShapeDraft {
  tool: 'rect' | 'ellipse' | 'arrow' | 'freehand';
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  points: Array<[number, number]>;
}

export interface RulerLineState {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface CaptureMarkupOverlayProps {
  annotations: CaptureAnnotation[];
  tool: StageTool;
  spaceDown: boolean;
  showBoxes: boolean;
  showOnImageText: boolean;
  selectedAnnId: string | null;
  hoveredAnnId: string | null;
  inlineEditAnnId: string | null;
  annNoteDrafts: Record<string, string>;
  liveCropOverride: { annId: string; crop: CaptureCropRect } | null;
  activeDraft: ActiveShapeDraft | null;
  activeDraftWorldLabel: string | null;
  rulerLine: RulerLineState | null;
  naturalSize: { w: number; h: number };
  onSelectAnn: (annId: string) => void;
  onHoverAnn: (annId: string | null) => void;
  onStartMoveRect: (ann: CaptureAnnotation, clientX: number, clientY: number) => void;
  onStartResizeRect: (
    ann: CaptureAnnotation,
    handle: 'nw' | 'ne' | 'sw' | 'se',
    clientX: number,
    clientY: number
  ) => void;
  onOpenInlineEdit: (annId: string) => void;
  onCloseInlineEdit: () => void;
  onChangeInlineNote: (ann: CaptureAnnotation, value: string) => void;
  onChangeInlineIntent: (ann: CaptureAnnotation, intent: FeedbackIntent) => void;
  onCommitInlineNote: (ann: CaptureAnnotation, value: string) => void;
  onDeleteAnn: (annId: string) => void;
}

function annColor(ann: CaptureAnnotation): string {
  if (ann.status === 'resolved') return 'var(--status-approved)';
  if (ann.agent_fix?.summary) return 'var(--accent-cyan)';
  return 'var(--accent)';
}

function annStrokeHex(ann: CaptureAnnotation): string {
  if (ann.status === 'resolved') return '#52c47d';
  if (ann.agent_fix?.summary) return '#4ecdc4';
  return '#f4c430';
}

function markerIdForAnn(ann: CaptureAnnotation): string {
  if (ann.status === 'resolved') return 'mise-arr-green';
  if (ann.agent_fix?.summary) return 'mise-arr-cyan';
  return 'mise-arr-gold';
}

export const CaptureMarkupOverlay: React.FC<CaptureMarkupOverlayProps> = ({
  annotations,
  tool,
  spaceDown,
  showBoxes,
  showOnImageText,
  selectedAnnId,
  hoveredAnnId,
  inlineEditAnnId,
  annNoteDrafts,
  liveCropOverride,
  activeDraft,
  activeDraftWorldLabel,
  rulerLine,
  naturalSize,
  onSelectAnn,
  onHoverAnn,
  onStartMoveRect,
  onStartResizeRect,
  onOpenInlineEdit,
  onCloseInlineEdit,
  onChangeInlineNote,
  onChangeInlineIntent,
  onCommitInlineNote,
  onDeleteAnn,
}) => {
  const inlineTaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (inlineEditAnnId) {
      window.requestAnimationFrame(() => {
        inlineTaRef.current?.focus();
      });
    }
  }, [inlineEditAnnId]);

  const activeRectPreview: CaptureCropRect | null =
    activeDraft && activeDraft.tool === 'rect'
      ? {
          x: Math.min(activeDraft.startX, activeDraft.curX),
          y: Math.min(activeDraft.startY, activeDraft.curY),
          w: Math.abs(activeDraft.curX - activeDraft.startX),
          h: Math.abs(activeDraft.curY - activeDraft.startY),
        }
      : null;

  const editingAnn = inlineEditAnnId
    ? annotations.find((a) => a.id === inlineEditAnnId) || null
    : null;

  return (
    <>
      {/* SVG Layer for Shapes (Ellipse, Arrow, Pin, Freehand, Ruler) */}
      <svg
        viewBox="0 0 1000 1000"
        preserveAspectRatio="none"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 10,
          overflow: 'visible',
        }}
      >
        <defs>
          <marker id="mise-arr-gold" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
            <polygon points="0 0, 8 3, 0 6" fill="#f4c430" />
          </marker>
          <marker id="mise-arr-cyan" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
            <polygon points="0 0, 8 3, 0 6" fill="#4ecdc4" />
          </marker>
          <marker id="mise-arr-green" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
            <polygon points="0 0, 8 3, 0 6" fill="#52c47d" />
          </marker>
        </defs>

        {showBoxes &&
          annotations.map((ann) => {
            const shape: CaptureAnnotationShape | undefined = ann.shape;
            if (!shape || shape.kind === 'rect') return null;
            const col = annStrokeHex(ann);
            const isSel = selectedAnnId === ann.id;
            const sw = isSel ? 4.2 : 3.2;

            if (shape.kind === 'ellipse') {
              return (
                <ellipse
                  key={ann.id}
                  cx={shape.cx * 1000}
                  cy={shape.cy * 1000}
                  rx={shape.rx * 1000}
                  ry={shape.ry * 1000}
                  fill={isSel ? `${col}24` : `${col}12`}
                  stroke={col}
                  strokeWidth={sw}
                  vectorEffect="non-scaling-stroke"
                />
              );
            }
            if (shape.kind === 'arrow') {
              return (
                <line
                  key={ann.id}
                  x1={shape.x1 * 1000}
                  y1={shape.y1 * 1000}
                  x2={shape.x2 * 1000}
                  y2={shape.y2 * 1000}
                  stroke={col}
                  strokeWidth={sw + 0.8}
                  strokeLinecap="round"
                  markerEnd={`url(#${markerIdForAnn(ann)})`}
                  vectorEffect="non-scaling-stroke"
                />
              );
            }
            if (shape.kind === 'pin') {
              return (
                <g key={ann.id}>
                  <circle
                    cx={shape.x * 1000}
                    cy={shape.y * 1000}
                    r={10}
                    fill={col}
                    stroke="#141312"
                    strokeWidth={3}
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              );
            }
            if (shape.kind === 'freehand' && shape.points.length > 0) {
              const d = shape.points
                .map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px * 1000},${py * 1000}`)
                .join(' ');
              return (
                <path
                  key={ann.id}
                  d={d}
                  fill="none"
                  stroke={col}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              );
            }
            return null;
          })}

        {/* Active Shape Drag Preview */}
        {activeDraft && activeDraft.tool === 'ellipse' && (
          <ellipse
            cx={((activeDraft.startX + activeDraft.curX) / 2) * 1000}
            cy={((activeDraft.startY + activeDraft.curY) / 2) * 1000}
            rx={(Math.abs(activeDraft.curX - activeDraft.startX) / 2) * 1000}
            ry={(Math.abs(activeDraft.curY - activeDraft.startY) / 2) * 1000}
            fill="rgba(244, 196, 48, 0.14)"
            stroke="#f4c430"
            strokeWidth={2.5}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {activeDraft && activeDraft.tool === 'arrow' && (
          <line
            x1={activeDraft.startX * 1000}
            y1={activeDraft.startY * 1000}
            x2={activeDraft.curX * 1000}
            y2={activeDraft.curY * 1000}
            stroke="#f4c430"
            strokeWidth={3}
            strokeDasharray="6 4"
            markerEnd="url(#mise-arr-gold)"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {activeDraft && activeDraft.tool === 'freehand' && activeDraft.points.length > 0 && (
          <path
            d={activeDraft.points
              .map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px * 1000},${py * 1000}`)
              .join(' ')}
            fill="none"
            stroke="#f4c430"
            strokeWidth={2.8}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}

        {/* Active Ruler Measurement Line */}
        {rulerLine && (
          <g>
            <line
              x1={rulerLine.x1 * 1000}
              y1={rulerLine.y1 * 1000}
              x2={rulerLine.x2 * 1000}
              y2={rulerLine.y2 * 1000}
              stroke="#f4c430"
              strokeWidth={2.2}
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
            <circle cx={rulerLine.x1 * 1000} cy={rulerLine.y1 * 1000} r={5} fill="#f4c430" />
            <circle cx={rulerLine.x2 * 1000} cy={rulerLine.y2 * 1000} r={5} fill="#f4c430" />
          </g>
        )}
      </svg>

      {/* Interactive Box Crop Overlays (rect annotations keep drag-move & 4-corner resize) */}
      {showBoxes &&
        annotations.map((ann) => {
          const isRect = !ann.shape || ann.shape.kind === 'rect';
          if (!isRect) return null;
          const crop =
            liveCropOverride?.annId === ann.id ? liveCropOverride.crop : ann.crop;
          const isSel = selectedAnnId === ann.id;
          const isHov = hoveredAnnId === ann.id;
          const borderCol = annColor(ann);

          return (
            <div
              key={ann.id}
              onMouseEnter={() => onHoverAnn(ann.id)}
              onMouseLeave={() => onHoverAnn(null)}
              onMouseDown={(e) => {
                if (tool === 'pan' || spaceDown || e.button !== 0 || tool !== 'rect') return;
                e.stopPropagation();
                onSelectAnn(ann.id);
                onStartMoveRect(ann, e.clientX, e.clientY);
              }}
              style={{
                position: 'absolute',
                left: `${crop.x * 100}%`,
                top: `${crop.y * 100}%`,
                width: `${crop.w * 100}%`,
                height: `${crop.h * 100}%`,
                border: `2px solid ${borderCol}`,
                background: isSel
                  ? 'rgba(244, 196, 48, 0.14)'
                  : isHov
                    ? 'rgba(244, 196, 48, 0.09)'
                    : 'rgba(244, 196, 48, 0.04)',
                boxShadow: isSel
                  ? '0 0 0 1px rgba(0,0,0,0.72), inset 0 0 0 1px rgba(0,0,0,0.35)'
                  : '0 0 0 1px rgba(0,0,0,0.58)',
                cursor: tool === 'rect' && !spaceDown ? 'move' : 'inherit',
                pointerEvents: tool === 'rect' && !spaceDown ? 'auto' : 'none',
                zIndex: isSel ? 12 : 8,
              }}
            >
              {isSel &&
                tool === 'rect' &&
                !spaceDown &&
                (['nw', 'ne', 'sw', 'se'] as const).map((handle) => (
                  <div
                    key={handle}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onStartResizeRect(ann, handle, e.clientX, e.clientY);
                    }}
                    style={{
                      position: 'absolute',
                      width: 10,
                      height: 10,
                      background: '#fff',
                      border: `2px solid ${borderCol}`,
                      borderRadius: 2,
                      left: handle.includes('w') ? -6 : undefined,
                      right: handle.includes('e') ? -6 : undefined,
                      top: handle.includes('n') ? -6 : undefined,
                      bottom: handle.includes('s') ? -6 : undefined,
                      cursor: `${handle}-resize`,
                      zIndex: 20,
                    }}
                  />
                ))}
            </div>
          );
        })}

      {/* Unified Clickable Numbered On-Image Tags (#1, #2, #3 + optional note preview) */}
      {showBoxes &&
        annotations.map((ann) => {
          const anchor = getShapeAnchor(ann);
          const col = annColor(ann);
          const isSel = selectedAnnId === ann.id;
          const notePreview = (annNoteDrafts[ann.id] ?? ann.note ?? '').trim();
          const leftPct = Math.max(1, Math.min(88, anchor.x * 100));
          const topPct = Math.max(5, Math.min(97, anchor.y * 100));

          return (
            <button
              key={`tag-${ann.id}`}
              type="button"
              data-testid={`capture-ann-tag-${ann.id}`}
              onMouseDown={(e) => e.stopPropagation()}
              onMouseEnter={() => onHoverAnn(ann.id)}
              onMouseLeave={() => onHoverAnn(null)}
              onClick={(e) => {
                e.stopPropagation();
                onSelectAnn(ann.id);
                onOpenInlineEdit(ann.id);
              }}
              title={`Edit ${ann.label} (${formatAnnotationShapeLabel(ann.shape)}) directly on the image`}
              style={{
                position: 'absolute',
                left: `${leftPct}%`,
                top: `${topPct}%`,
                transform: 'translate(-4px, -100%)',
                display: 'inline-flex',
                alignItems: 'stretch',
                padding: 0,
                gap: 0,
                maxWidth: 220,
                borderRadius: 5,
                overflow: 'hidden',
                border: `1px solid ${col}`,
                background: 'rgba(18, 17, 16, 0.92)',
                boxShadow: isSel
                  ? '0 4px 16px rgba(0,0,0,0.72), 0 0 0 1px rgba(244,239,230,0.22)'
                  : '0 2px 10px rgba(0,0,0,0.58)',
                zIndex: isSel ? 18 : 14,
                pointerEvents: 'auto',
              }}
            >
              <span
                style={{
                  background: col,
                  color: '#141312',
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: '2px 6px',
                  lineHeight: 1.35,
                  flexShrink: 0,
                }}
              >
                {ann.label}
              </span>
              {showOnImageText && (
                <span
                  style={{
                    color: notePreview ? '#f4efe6' : '#948e84',
                    fontStyle: notePreview ? 'normal' : 'italic',
                    fontSize: 11,
                    fontWeight: 500,
                    padding: '2px 7px',
                    lineHeight: 1.35,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: 168,
                  }}
                >
                  {ann.intent === 'discuss'
                    ? notePreview
                      ? `Discuss · ${notePreview}`
                      : 'Discuss'
                    : notePreview || 'Add comment…'}
                </span>
              )}
            </button>
          );
        })}

      {/* Anchored On-Image Inline Comment Popover (synced 1:1 with sidebar card!) */}
      {editingAnn &&
        (() => {
          const anchor = getShapeAnchor(editingAnn);
          const col = annColor(editingAnn);
          const leftPct = Math.max(20, Math.min(80, anchor.x * 100));
          const topPct = Math.max(8, Math.min(72, anchor.y * 100));
          const draft = annNoteDrafts[editingAnn.id] ?? editingAnn.note ?? '';
          return (
            <div
              data-testid="capture-inline-comment-popover"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                left: `${leftPct}%`,
                top: `${topPct}%`,
                transform: 'translate(-50%, 10px)',
                width: 276,
                maxWidth: '92%',
                padding: 10,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: `1px solid ${col}`,
                boxShadow: 'var(--shadow-popover)',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                zIndex: 35,
                pointerEvents: 'auto',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      background: col,
                      color: '#141312',
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 4,
                    }}
                  >
                    {editingAnn.label}
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                    {formatAnnotationShapeLabel(editingAnn.shape)} annotation
                  </span>
                </div>
                <button
                  type="button"
                  className="ghost"
                  onClick={onCloseInlineEdit}
                  style={{ fontSize: 11, padding: '1px 5px', color: 'var(--text-muted)' }}
                >
                  ✕
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Agent mode</span>
                <FeedbackIntentToggle
                  value={editingAnn.intent === 'discuss' ? 'discuss' : 'implement'}
                  onChange={(next) => onChangeInlineIntent(editingAnn, next)}
                  size="xs"
                  stopPropagation
                  testIdPrefix="capture-inline-intent"
                />
              </div>
              <textarea
                ref={inlineTaRef}
                data-testid="capture-inline-comment-input"
                rows={2}
                value={draft}
                onChange={(e) => onChangeInlineNote(editingAnn, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    onCommitInlineNote(editingAnn, e.currentTarget.value);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCloseInlineEdit();
                  }
                }}
                placeholder={
                  editingAnn.intent === 'discuss'
                    ? 'Issue or question to spar about first… (Enter saves)'
                    : 'Describe what should change here… (Enter saves)'
                }
                style={{ width: '100%', fontSize: 12, resize: 'none' }}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Synced with sidebar card</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      onCloseInlineEdit();
                      onDeleteAnn(editingAnn.id);
                    }}
                    style={{ fontSize: 11, padding: '2px 6px', color: 'var(--status-redo)' }}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="primary"
                    data-testid="capture-inline-comment-save"
                    onClick={() => onCommitInlineNote(editingAnn, draft)}
                    style={{ fontSize: 11, padding: '3px 9px' }}
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Active Box Crop Dim Mask Preview */}
      {activeRectPreview && (
        <>
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(5, 7, 10, 0.44)',
              pointerEvents: 'none',
              zIndex: 15,
              clipPath: `polygon(
                0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%,
                ${activeRectPreview.x * 100}% ${activeRectPreview.y * 100}%,
                ${activeRectPreview.x * 100}% ${(activeRectPreview.y + activeRectPreview.h) * 100}%,
                ${(activeRectPreview.x + activeRectPreview.w) * 100}% ${(activeRectPreview.y + activeRectPreview.h) * 100}%,
                ${(activeRectPreview.x + activeRectPreview.w) * 100}% ${activeRectPreview.y * 100}%,
                ${activeRectPreview.x * 100}% ${activeRectPreview.y * 100}%
              )`,
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: `${activeRectPreview.x * 100}%`,
              top: `${activeRectPreview.y * 100}%`,
              width: `${activeRectPreview.w * 100}%`,
              height: `${activeRectPreview.h * 100}%`,
              border: '2px dashed var(--accent)',
              boxShadow: '0 0 0 1px rgba(0,0,0,0.8)',
              pointerEvents: 'none',
              zIndex: 16,
            }}
          >
            <span
              className="mono"
              style={{
                position: 'absolute',
                bottom: -22,
                left: 0,
                padding: '2px 6px',
                borderRadius: 4,
                background: 'rgba(11, 13, 16, 0.92)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
                fontSize: 10,
                whiteSpace: 'nowrap',
              }}
            >
              {Math.round(activeRectPreview.w * naturalSize.w)}×
              {Math.round(activeRectPreview.h * naturalSize.h)} px
              {activeDraftWorldLabel ? ` · ${activeDraftWorldLabel}` : ''}
            </span>
          </div>
        </>
      )}
    </>
  );
};
