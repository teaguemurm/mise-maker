import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface PopoverMenuProps {
  label: React.ReactNode;
  active?: boolean;
  dotColor?: string;
  align?: 'left' | 'right';
  width?: number;
  disabled?: boolean;
  title?: string;
  closeOnSelect?: boolean;
  children: React.ReactNode;
}

export const PopoverMenu: React.FC<PopoverMenuProps> = ({
  label,
  active = false,
  dotColor,
  align = 'left',
  width = 240,
  disabled = false,
  title,
  closeOnSelect = false,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number }>({
    top: 0,
    left: 0,
    maxHeight: 520,
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const trigger = rootRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const effectiveWidth = Math.min(width, Math.max(200, vw - margin * 2));
    const rawLeft = align === 'right' ? rect.right - effectiveWidth : rect.left;
    const left = Math.max(margin, Math.min(rawLeft, vw - effectiveWidth - margin));

    const panelH = panelRef.current?.offsetHeight ?? 0;
    const spaceBelow = vh - rect.bottom - margin - 6;
    const spaceAbove = rect.top - margin - 6;
    const openUp = panelH > 0 && spaceBelow < panelH && spaceAbove > spaceBelow;

    const top = openUp
      ? Math.max(margin, rect.top - panelH - 6)
      : Math.min(rect.bottom + 6, Math.max(margin, vh - Math.min(panelH || 240, vh - margin * 2) - margin));
    const maxHeight = Math.max(160, (openUp ? spaceAbove : spaceBelow));
    setPos({ top, left, maxHeight });
  }, [align, width]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!panelRef.current || !panelRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onRelayout = () => updatePosition();
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    };
  }, [open, updatePosition]);

  const panel = open ? (
    <div
      ref={panelRef}
      className="popover-surface"
      data-align={align}
      onClick={(e) => {
        if (closeOnSelect && (e.target as HTMLElement).closest('button')) {
          setOpen(false);
        }
      }}
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        width: Math.min(width, typeof window !== 'undefined' ? window.innerWidth - 16 : width),
        maxHeight: pos.maxHeight,
        overflowY: 'auto',
        zIndex: 140,
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {children}
    </div>
  ) : null;

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        disabled={disabled}
        className={open || active ? 'active' : 'ghost'}
        onClick={() => setOpen((v) => !v)}
        title={title}
        style={{ padding: '4px 8px', fontSize: 12 }}
      >
        {dotColor && (
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: dotColor,
              display: 'inline-block',
            }}
          />
        )}
        <span>{label}</span>
        <span style={{ fontSize: 9, opacity: 0.65 }}>▾</span>
      </button>

      {panel && typeof document !== 'undefined' ? createPortal(panel, document.body) : panel}
    </div>
  );
};
