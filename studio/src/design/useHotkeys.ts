import { useEffect } from 'react';

export type HotkeyHandler = (e: KeyboardEvent) => void;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

/**
 * Registers keyboard shortcuts that automatically disable when typing in form inputs
 * (except Escape, which always fires).
 */
export function useHotkeys(
  bindings: Record<string, HotkeyHandler>,
  enabled = true
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key !== 'Escape' && isEditableTarget(e.target)) return;

      const normalized = key.length === 1 ? key.toLowerCase() : key;
      const handler = bindings[key] || bindings[normalized];
      if (handler) {
        e.preventDefault();
        e.stopPropagation();
        handler(e);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bindings, enabled]);
}
