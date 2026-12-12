import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clampMenuPosition, shouldBypassContextMenu } from '../shared/contextMenuUtils.ts';

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
  /** When set, first click arms the item in-place with this label; second click executes onSelect. */
  confirmLabel?: string;
  onSelect: () => unknown;
}

export interface ContextMenuState {
  x: number;
  y: number;
  header?: string;
  items: ContextMenuItem[];
}

export async function copyClipboardText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  } catch {
    return false;
  }
}

export interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ menu, onClose }) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [focusIdx, setFocusIdx] = useState<number>(-1);
  const [armedId, setArmedId] = useState<string | null>(null);

  useEffect(() => {
    setFocusIdx(-1);
    setArmedId(null);
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const rect = el?.getBoundingClientRect();
    const w = rect?.width || 220;
    const h = rect?.height || Math.min(360, menu.items.length * 32 + 24);
    setPos(clampMenuPosition(menu.x, menu.y, w, h, window.innerWidth, window.innerHeight));
  }, [menu]);

  const invokeItem = useCallback(
    (item: ContextMenuItem) => {
      if (item.disabled) return;
      if (item.confirmLabel && armedId !== item.id) {
        setArmedId(item.id);
        return;
      }
      onClose();
      void item.onSelect();
    },
    [armedId, onClose]
  );

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const enabledIndices = menu.items
        .map((it, idx) => (!it.disabled ? idx : -1))
        .filter((idx) => idx >= 0);
      if (enabledIndices.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setFocusIdx((cur) => {
          const posInList = enabledIndices.indexOf(cur);
          return enabledIndices[(posInList + 1) % enabledIndices.length];
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setFocusIdx((cur) => {
          const posInList = enabledIndices.indexOf(cur);
          return enabledIndices[(posInList - 1 + enabledIndices.length) % enabledIndices.length];
        });
      } else if (e.key === 'Enter' && focusIdx >= 0) {
        e.preventDefault();
        e.stopPropagation();
        const item = menu.items[focusIdx];
        if (item) invokeItem(item);
      }
    };
    const onDismiss = () => onClose();

    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [menu, focusIdx, invokeItem, onClose]);

  if (!menu || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      onContextMenu={(e) => {
        if (!e.shiftKey) e.preventDefault();
      }}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        zIndex: 220,
        minWidth: 196,
        maxWidth: 280,
        padding: 5,
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-strong)',
        borderRadius: 'var(--radius-md)',
        boxShadow: 'var(--shadow-popover)',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      }}
    >
      {menu.header && (
        <div
          className="mono"
          style={{
            padding: '4px 8px 6px',
            fontSize: 10.5,
            color: 'var(--text-muted)',
            borderBottom: '1px solid var(--border-subtle)',
            marginBottom: 3,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={menu.header}
        >
          {menu.header}
        </div>
      )}
      {menu.items.map((item, idx) => {
        const isArmed = Boolean(item.confirmLabel && armedId === item.id);
        const isFocused = idx === focusIdx;
        const displayLabel = isArmed ? item.confirmLabel : item.label;
        return (
          <React.Fragment key={item.id}>
            {item.separatorBefore && idx > 0 && (
              <div
                style={{
                  height: 1,
                  background: 'var(--border-subtle)',
                  margin: '3px 4px',
                }}
              />
            )}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onMouseEnter={() => setFocusIdx(idx)}
              onClick={() => invokeItem(item)}
              className="ghost"
              style={{
                width: '100%',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                padding: '6px 8px',
                borderRadius: 'var(--radius-sm)',
                fontSize: 12,
                textAlign: 'left',
                borderColor: 'transparent',
                background: isArmed
                  ? 'rgba(248, 81, 73, 0.18)'
                  : isFocused
                  ? 'var(--bg-elevated)'
                  : 'transparent',
                color: item.disabled
                  ? 'var(--text-muted)'
                  : isArmed || item.danger
                  ? 'var(--status-redo)'
                  : 'var(--text-primary)',
                opacity: item.disabled ? 0.5 : 1,
                fontWeight: isArmed ? 600 : 400,
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  minWidth: 0,
                  overflow: 'hidden',
                }}
              >
                {item.checked !== undefined ? (
                  <span style={{ width: 12, fontSize: 11, color: 'var(--accent-text)', flexShrink: 0 }}>
                    {item.checked ? '✓' : ''}
                  </span>
                ) : item.icon ? (
                  <span style={{ display: 'inline-flex', flexShrink: 0 }}>{item.icon}</span>
                ) : null}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {displayLabel}
                </span>
              </span>
              {item.shortcut && !isArmed && (
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>
                  {item.shortcut}
                </span>
              )}
            </button>
          </React.Fragment>
        );
      })}
    </div>,
    document.body
  );
};

export interface UseContextMenuResult {
  menu: ContextMenuState | null;
  openMenu: (e: React.MouseEvent, items: ContextMenuItem[], header?: string) => void;
  closeMenu: () => void;
  menuProps: ContextMenuProps;
}

export function useContextMenu(): UseContextMenuResult {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  const closeMenu = useCallback(() => setMenu(null), []);

  const openMenu = useCallback((e: React.MouseEvent, items: ContextMenuItem[], header?: string) => {
    if (shouldBypassContextMenu(e.shiftKey, e.target as HTMLElement | null)) {
      return;
    }
    if (!items || items.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, header, items });
  }, []);

  return {
    menu,
    openMenu,
    closeMenu,
    menuProps: { menu, onClose: closeMenu },
  };
}
