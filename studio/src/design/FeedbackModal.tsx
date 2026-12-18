import React, { useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import {
  buildGitHubIssueUrl,
  buildGoogleFormUrl,
  detectBrowserSummary,
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  type FeedbackCategory,
  type FeedbackCrashContext,
  formatDiagnosticsText,
  isGoogleFormConfigured,
  redactStackTrace,
  type StudioDiagnosticsSnapshot,
} from '../shared/feedback.ts';
import { ModalShell } from './ModalShell.tsx';
import { useHotkeys } from './useHotkeys.ts';

export interface FeedbackModalProps {
  open: boolean;
  contextLabel: string;
  crash?: FeedbackCrashContext | null;
  onClose: () => void;
}

export const FeedbackModal: React.FC<FeedbackModalProps> = ({ open, contextLabel, crash = null, onClose }) => {
  const [category, setCategory] = useState<FeedbackCategory>('Bug report');
  const [summary, setSummary] = useState('');
  const [details, setDetails] = useState('');
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [showPreview, setShowPreview] = useState(true);
  const [diagnostics, setDiagnostics] = useState<StudioDiagnosticsSnapshot | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useHotkeys({ Escape: onClose }, open);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    setCopiedDiag(false);
    if (crash) {
      setCategory('Bug report');
      setSummary(`${crash.tabLabel} render error: ${redactStackTrace(crash.message, 1)}`.slice(0, 140));
      setIncludeDiagnostics(true);
    } else {
      setSummary('');
    }
    setDetails('');

    const controller = new AbortController();
    setDiagLoading(true);
    fetch('/api/diagnostics', { signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<StudioDiagnosticsSnapshot>) : null))
      .then((data) => {
        if (!controller.signal.aborted && data) setDiagnostics(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDiagnostics(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setDiagLoading(false);
      });

    return () => controller.abort();
  }, [open, crash]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const browserSummary = useMemo(() => detectBrowserSummary(), []);
  const formConfigured = isGoogleFormConfigured();

  const diagnosticsText = useMemo(
    () =>
      formatDiagnosticsText(diagnostics, {
        browserSummary,
        contextLabel,
        crash,
      }),
    [diagnostics, browserSummary, contextLabel, crash]
  );

  const environmentLine = useMemo(() => {
    if (!diagnostics) return browserSummary;
    const stack = diagnostics.project.active && diagnostics.project.stack ? `, ${diagnostics.project.stack}` : '';
    return `${diagnostics.platform} ${diagnostics.release} (${diagnostics.arch}), Node ${diagnostics.nodeVersion}, ${browserSummary}${stack}`;
  }, [diagnostics, browserSummary]);

  if (!open) return null;

  const handleCopyDiagnostics = async () => {
    await copyToClipboard(diagnosticsText);
    setCopiedDiag(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedDiag(false);
    }, 1800);
  };

  const handleOpenGoogleForm = () => {
    const res = buildGoogleFormUrl({
      category,
      summary,
      details,
      contextLabel,
      diagnostics: includeDiagnostics ? diagnosticsText : '',
    });
    if (!res.configured || !res.url) {
      setNotice('Google Form URL is not configured yet. Use GitHub Issue or Copy diagnostics for now.');
      return;
    }
    window.open(res.url, '_blank', 'noopener,noreferrer');
    if (res.truncated) {
      setNotice('Diagnostics were shortened to fit URL limits. Click Copy diagnostics to paste the full trace.');
    } else {
      onClose();
    }
  };

  const handleOpenGitHubIssue = () => {
    const res = buildGitHubIssueUrl({
      category,
      summary,
      details,
      contextLabel,
      diagnostics: includeDiagnostics ? diagnosticsText : '',
      environmentLine,
    });
    window.open(res.url, '_blank', 'noopener,noreferrer');
    if (res.truncated) {
      setNotice('Logs were shortened to fit URL limits. Click Copy diagnostics to paste the full output.');
    }
  };

  return (
    <ModalShell
      onClose={onClose}
      ariaLabelledBy="feedback-modal-title"
      dataTestId="feedback-modal"
      width={560}
      maxWidth="94vw"
      maxHeight="92vh"
      zIndex={120}
    >
      {/* Header */}
      <div
        style={{
          padding: '16px 20px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong id="feedback-modal-title" style={{ fontSize: 15, color: 'var(--text-primary)' }}>
              Send Mise Maker Feedback
            </strong>
            {crash && (
              <span className="pill pill-redo" data-testid="feedback-crash-badge">
                From tab crash
              </span>
            )}
          </div>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
            Report a bug or idea for <strong style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Mise Maker Studio</strong>.
            For bugs inside your game, use the Review Queue.
          </p>
        </div>
        <button type="button" className="ghost" onClick={onClose} style={{ padding: '4px 8px', fontSize: 11.5, flexShrink: 0 }}>
          <span className="kbd">Esc</span>
        </button>
      </div>

      {/* Scrollable Body */}
      <div
        style={{
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          overflowY: 'auto',
          minHeight: 0,
        }}
      >
        {crash && (
          <div
            data-testid="feedback-crash-callout"
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--status-redo-soft)',
              border: '1px solid var(--status-redo-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <strong style={{ fontSize: 12, color: 'var(--status-redo)' }}>
              {crash.tabLabel} render error attached
            </strong>
            <span
              className="mono"
              style={{
                fontSize: 11,
                color: 'var(--text-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {redactStackTrace(crash.message, 1)}
            </span>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Category</span>
          <div
            role="radiogroup"
            aria-label="Feedback category"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 6,
            }}
          >
            {FEEDBACK_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                role="radio"
                aria-checked={category === cat}
                data-active={category === cat ? 'true' : 'false'}
                data-testid={`feedback-cat-${cat.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                className="feedback-cat-btn"
                onClick={() => setCategory(cat)}
              >
                {FEEDBACK_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Short summary{' '}
            <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional — pre-fills the form)</span>
          </span>
          <input
            type="text"
            data-testid="feedback-summary-input"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="e.g., 3D gizmo drag jumps when switching from Scale to Move"
            style={{ width: '100%', padding: '8px 10px', fontSize: 13 }}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Details or steps to reproduce <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional)</span>
          </span>
          <textarea
            rows={3}
            data-testid="feedback-details-input"
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="What happened, and what did you expect instead?"
            style={{ width: '100%', padding: '8px 10px', fontSize: 13, resize: 'vertical' }}
          />
        </label>

        <div className="feedback-diag-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                fontWeight: 500,
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="feedback-include-diagnostics"
                checked={includeDiagnostics}
                onChange={(e) => setIncludeDiagnostics(e.target.checked)}
              />
              <span>Include redacted environment diagnostics</span>
            </label>
            <button
              type="button"
              className="ghost"
              onClick={() => setShowPreview((v) => !v)}
              style={{ padding: '2px 6px', fontSize: 11, color: 'var(--text-tertiary)' }}
            >
              {showPreview ? 'Hide preview' : 'Show preview'}
            </button>
          </div>
          <p style={{ margin: 0, fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
            Includes Mise Maker version, OS, Node version, engine stack, active tab, and MCP state. Local paths and
            private project names are never included.
          </p>
          {includeDiagnostics && showPreview && (
            <pre
              className="mono"
              data-testid="feedback-diagnostics-preview"
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-terminal)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-terminal)',
                fontSize: 11,
                lineHeight: 1.5,
                maxHeight: 168,
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {diagLoading && !diagnostics ? 'Collecting local environment…' : diagnosticsText}
            </pre>
          )}
        </div>

        {notice && (
          <div
            data-testid="feedback-notice"
            style={{
              fontSize: 11.5,
              color: 'var(--accent-text)',
              background: 'var(--accent-soft)',
              border: '1px solid var(--accent-border)',
              borderRadius: 'var(--radius-sm)',
              padding: '8px 10px',
              lineHeight: 1.4,
            }}
          >
            {notice}
          </div>
        )}
      </div>

      {/* Footer */}
      <div
        style={{
          padding: '12px 20px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--surface-tint)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          className="ghost"
          data-testid="feedback-copy-diag-btn"
          onClick={() => void handleCopyDiagnostics()}
          style={{ fontSize: 12, padding: '6px 10px', color: copiedDiag ? 'var(--status-approved)' : 'var(--text-secondary)' }}
        >
          {copiedDiag ? 'Copied diagnostics' : 'Copy diagnostics'}
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="feedback-open-github-btn"
            onClick={handleOpenGitHubIssue}
            style={{ fontSize: 12, padding: '6px 12px' }}
          >
            GitHub Issue ↗
          </button>
          <button
            type="button"
            className="primary"
            data-testid="feedback-open-form-btn"
            disabled={!formConfigured}
            title={formConfigured ? 'Opens the pre-filled anonymous Google Form in a new tab' : 'Google Form link not yet configured'}
            onClick={handleOpenGoogleForm}
            style={{ fontSize: 12, padding: '6px 14px' }}
          >
            Continue to Google Form ↗
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
