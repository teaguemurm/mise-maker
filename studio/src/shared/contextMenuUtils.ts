export interface ClampedPoint {
  left: number;
  top: number;
}

/**
 * Clamp a floating context menu inside the viewport with an 8px margin.
 * Flips left/up when opening near the right or bottom viewport edge.
 */
export function clampMenuPosition(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  viewW: number,
  viewH: number,
  margin = 8
): ClampedPoint {
  const safeW = Math.max(0, menuW);
  const safeH = Math.max(0, menuH);
  let left = x;
  let top = y;

  if (left + safeW + margin > viewW) {
    left = x - safeW;
  }
  if (top + safeH + margin > viewH) {
    top = y - safeH;
  }

  const maxLeft = Math.max(margin, viewW - safeW - margin);
  const maxTop = Math.max(margin, viewH - safeH - margin);
  left = Math.max(margin, Math.min(left, maxLeft));
  top = Math.max(margin, Math.min(top, maxTop));
  return { left: Math.round(left), top: Math.round(top) };
}

export interface BypassTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/**
 * Return true when right-click should fall through to the native browser menu:
 * - Shift+Right-Click (universal DevTools / Inspect escape hatch)
 * - Inside editable form controls or contentEditable regions
 */
export function shouldBypassContextMenu(
  shiftKey: boolean,
  target: BypassTargetLike | null | undefined
): boolean {
  if (shiftKey) return true;
  if (!target) return false;
  const tag = (target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
    return true;
  }
  if (typeof target.closest === 'function') {
    if (target.closest('input, textarea, select, [contenteditable="true"], [data-native-context="true"]')) {
      return true;
    }
  }
  return false;
}
