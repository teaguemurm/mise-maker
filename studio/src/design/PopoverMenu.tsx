import React, { useEffect, useRef, useState } from 'react';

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
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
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

      {open && (
        <div
          onClick={(e) => {
            if (closeOnSelect && (e.target as HTMLElement).closest('button')) {
              setOpen(false);
            }
          }}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            [align]: 0,
            width,
            zIndex: 60,
            background: 'var(--bg-panel)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow-popover)',
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
};
