import { useEffect, useRef } from 'react';

export type HotkeyHandler = (e: KeyboardEvent) => void;

export interface HotkeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function matchHotkeyBinding(bindingKey: string, e: HotkeyEventLike): boolean {
  const isChord = bindingKey.includes('+') && bindingKey !== '+';
  if (!isChord) {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const normalized = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    return e.key === bindingKey || normalized === bindingKey;
  }

  const parts = bindingKey.split('+').filter(Boolean);
  if (parts.length < 2) return false;
  const baseKey = parts[parts.length - 1];
  let wantsMod = false;
  let wantsMeta = false;
  let wantsCtrl = false;
  let wantsShift = false;
  let wantsAlt = false;

  for (let i = 0; i < parts.length - 1; i++) {
    const mod = parts[i].toLowerCase();
    if (mod === 'mod') wantsMod = true;
    else if (mod === 'meta' || mod === 'cmd') wantsMeta = true;
    else if (mod === 'ctrl' || mod === 'control') wantsCtrl = true;
    else if (mod === 'shift') wantsShift = true;
    else if (mod === 'alt' || mod === 'option') wantsAlt = true;
    else return false;
  }

  if (wantsMod) {
    if (!(e.metaKey || e.ctrlKey)) return false;
    if (wantsMeta && !e.metaKey) return false;
    if (wantsCtrl && !e.ctrlKey) return false;
  } else {
    if (e.metaKey !== wantsMeta || e.ctrlKey !== wantsCtrl) return false;
  }
  if (e.shiftKey !== wantsShift || e.altKey !== wantsAlt) return false;

  return e.key.toLowerCase() === baseKey.toLowerCase();
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

/**
 * Registers keyboard shortcuts (plain keys and modifier chords like `Mod+z`)
 * that automatically disable when typing in form inputs (except Escape).
 */
export function useHotkeys(
  bindings: Record<string, HotkeyHandler>,
  enabled = true
): void {
  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && isEditableTarget(e.target)) return;

      for (const [bindingKey, handler] of Object.entries(bindingsRef.current)) {
        if (matchHotkeyBinding(bindingKey, e)) {
          e.preventDefault();
          e.stopPropagation();
          handler(e);
          break;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
