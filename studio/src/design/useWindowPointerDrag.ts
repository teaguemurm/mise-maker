import { useCallback, useEffect, useRef } from 'react';

export interface WindowPointerDragHandlers {
  onMove: (ev: PointerEvent) => void;
  onEnd?: (ev: PointerEvent) => void;
}

/**
 * Safely manages `window` pointermove / pointerup / pointercancel drag listeners,
 * automatically tearing down any active drag on unmount or when a new drag begins.
 */
export function useWindowPointerDrag() {
  const cleanupRef = useRef<(() => void) | null>(null);

  const stopDrag = useCallback(() => {
    if (cleanupRef.current) {
      const fn = cleanupRef.current;
      cleanupRef.current = null;
      fn();
    }
  }, []);

  const startWindowDrag = useCallback(
    (
      handlersOrMove: WindowPointerDragHandlers | ((ev: PointerEvent) => void),
      onEndArg?: (ev: PointerEvent) => void
    ) => {
      stopDrag();
      const handlers: WindowPointerDragHandlers =
        typeof handlersOrMove === 'function'
          ? { onMove: handlersOrMove, onEnd: onEndArg }
          : handlersOrMove;
      const onMove = (ev: PointerEvent) => {
        handlers.onMove(ev);
      };
      const onEnd = (ev: PointerEvent) => {
        stopDrag();
        handlers.onEnd?.(ev);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      cleanupRef.current = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
      };
    },
    [stopDrag]
  );

  useEffect(() => () => stopDrag(), [stopDrag]);

  return { startWindowDrag, stopDrag };
}
