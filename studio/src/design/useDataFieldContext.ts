import { useCallback, useEffect, useState } from 'react';
import type { DataFieldContextPayload } from '../shared/dataFields.ts';

/**
 * Loads Layer 2 declarative field rules, pre-resolved cross-file ref options,
 * and project asset inventory for a given data file (`rel` under `data/`).
 * Automatically refreshes whenever another data file is saved over SSE.
 */
export function useDataFieldContext(fileRel: string | null | undefined): {
  fieldContext: DataFieldContextPayload | null;
  loading: boolean;
  refresh: () => void;
} {
  const [fieldContext, setFieldContext] = useState<DataFieldContextPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const refresh = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!fileRel) {
      setFieldContext(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(`/api/data/field-context?path=${encodeURIComponent(fileRel)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: DataFieldContextPayload | null) => {
        if (!cancelled && payload) setFieldContext(payload);
      })
      .catch(() => {
        if (!cancelled) setFieldContext(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fileRel, reloadTick]);

  // Keep cross-file ref dropdowns fresh when any data file is saved
  useEffect(() => {
    if (!fileRel || typeof EventSource === 'undefined') return;
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/scene/events');
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type?: string };
          if (msg.type === 'data_saved') {
            setReloadTick((t) => t + 1);
          }
        } catch {
          // ignore malformed SSE payloads
        }
      };
    } catch {
      // ignore if SSE unavailable
    }
    return () => {
      es?.close();
    };
  }, [fileRel]);

  return { fieldContext, loading, refresh };
}
