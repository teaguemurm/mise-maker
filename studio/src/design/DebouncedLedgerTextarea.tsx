import React, { useEffect, useRef, useState } from 'react';

export interface DebouncedLedgerTextareaProps
  extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> {
  /** Stable identifier for the target being edited (switching this flushes pending edits first). */
  targetKey: string;
  value: string;
  onCommit: (nextValue: string) => void;
  delayMs?: number;
}

/**
 * Controlled textarea that buffers keystrokes locally and debounces commits to the ledger API,
 * flushing automatically on blur, target switch, or unmount so no typed characters are lost
 * and no per-keystroke HTTP POST storm occurs.
 */
export const DebouncedLedgerTextarea: React.FC<DebouncedLedgerTextareaProps> = ({
  targetKey,
  value,
  onCommit,
  delayMs = 350,
  onBlur,
  ...rest
}) => {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(draft);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const lastTargetKeyRef = useRef(targetKey);

  const flush = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (dirtyRef.current) {
      dirtyRef.current = false;
      onCommitRef.current(draftRef.current);
    }
  };

  // Flush old target before resetting draft when targetKey changes
  useEffect(() => {
    if (lastTargetKeyRef.current !== targetKey) {
      flush();
      lastTargetKeyRef.current = targetKey;
      draftRef.current = value;
      setDraft(value);
    }
  }, [targetKey, value]);

  // Sync incoming external value only when the user doesn't have an unsaved local edit
  useEffect(() => {
    if (!dirtyRef.current && value !== draftRef.current) {
      draftRef.current = value;
      setDraft(value);
    }
  }, [value]);

  // Flush on unmount
  useEffect(() => () => flush(), []);

  return (
    <textarea
      {...rest}
      value={draft}
      onChange={(e) => {
        const next = e.target.value;
        draftRef.current = next;
        dirtyRef.current = true;
        setDraft(next);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          if (dirtyRef.current) {
            dirtyRef.current = false;
            onCommitRef.current(draftRef.current);
          }
        }, delayMs);
      }}
      onBlur={(e) => {
        flush();
        onBlur?.(e);
      }}
    />
  );
};
