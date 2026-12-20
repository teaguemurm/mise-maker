import React, { useState } from 'react';
import type {
  DecisionNoteMatch,
  DecisionTriageOverviewState,
  TabNavigationFilter,
} from '../shared/types.ts';

export interface HomeDecisionHeroProps {
  triage: DecisionTriageOverviewState;
  spotlightCount: number;
  foldedCount: number;
  onRefreshOverview: () => Promise<void>;
  onRefreshLedger: () => Promise<void>;
  onNavigate: (
    tabId: string,
    targetKey?: string,
    opts?: { filter?: TabNavigationFilter; paths?: string[] }
  ) => void;
  onOpenFullReport: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
}

export const HomeDecisionHero: React.FC<HomeDecisionHeroProps> = ({
  triage,
  spotlightCount,
  foldedCount,
  onRefreshOverview,
  onRefreshLedger,
  onNavigate,
  onOpenFullReport,
  onOpenSettings,
  onToast,
}) => {
  const [running, setRunning] = useState(false);
  const [settingBaseline, setSettingBaseline] = useState(false);
  const [showProbs, setShowProbs] = useState(false);
  const [promotingUid, setPromotingUid] = useState<string | null>(null);
  const [promotedUids, setPromotedUids] = useState<Record<string, boolean>>({});
  const [localError, setLocalError] = useState<string | null>(null);

  const result = triage.result;
  const isBusy = running || triage.running;
  const displayError = localError || triage.error;

  const borderColor = result
    ? result.scope.level >= 3
      ? 'var(--status-redo)'
      : result.scope.level === 2
        ? 'var(--accent)'
        : result.scope.level === 1
          ? 'var(--status-approved)'
          : 'var(--border-strong)'
    : 'var(--border-strong)';

  const pillClass = result
    ? result.scope.level >= 3
      ? 'pill pill-redo num'
      : result.scope.level === 2
        ? 'pill pill-edit num'
        : result.scope.level === 1
          ? 'pill pill-approved num'
          : 'badge-neutral num'
    : 'badge-neutral';

  const handleRun = async () => {
    setRunning(true);
    setLocalError(null);
    try {
      const resp = await fetch('/api/decision-triage/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string };
      if (!resp.ok) {
        setLocalError(data.error || `Failed to run triage (HTTP ${resp.status})`);
      } else {
        onToast('Change triage updated');
      }
      await onRefreshOverview();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleSetBaseline = async () => {
    setSettingBaseline(true);
    setLocalError(null);
    try {
      const resp = await fetch('/api/decision-triage/baseline', { method: 'POST' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      await onRefreshOverview();
      onToast('Baseline updated to current files');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSettingBaseline(false);
    }
  };

  const handleMarkMatchReady = async (match: DecisionNoteMatch) => {
    setPromotingUid(match.itemUid);
    setLocalError(null);
    try {
      const resp = await fetch('/api/ledger/agent-addressed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section: match.section,
          key: match.key,
          summary: `Possible fix flagged by Change Report (${Math.round(match.matchProb * 100)}% match) from ${match.sourceLabel}.`,
        }),
      });
      if (!resp.ok) throw new Error((await resp.text().catch(() => '')) || `HTTP ${resp.status}`);
      setPromotedUids((prev) => ({ ...prev, [match.itemUid]: true }));
      await onRefreshLedger();
      await onRefreshOverview();
      onToast(`Marked "${match.title}" Ready to Verify`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromotingUid(null);
    }
  };

  return (
    <section
      data-testid="home-decision-strip"
      className="home-decision-hero"
      style={{ borderLeft: `3px solid ${borderColor}` }}
    >
      <div
        style={{
          padding: '12px 14px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              {result ? `Needs your eyes: ${result.scope.label}` : 'Unverified changes'}
            </span>
            {result ? (
              <span className={pillClass}>Scope {result.scope.score.toFixed(2)} / 3.0</span>
            ) : (
              <span className="badge-neutral num">
                {triage.baseline.totalChangedFiles} {triage.baseline.totalChangedFiles === 1 ? 'file' : 'files'}
              </span>
            )}
            {result && (
              <span className="badge-neutral num">
                {triage.baseline.totalChangedFiles} files · {spotlightCount} spotlighted
                {foldedCount > 0 ? ` · ${foldedCount} folded` : ''}
              </span>
            )}
            {triage.stale && result && <span className="pill pill-edit">Stale</span>}
          </div>
          <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
            {result
              ? `Since ${
                  triage.baseline.reason === 'queue_cleared'
                    ? 'review queue was last clear'
                    : triage.baseline.reason === 'manual_checkin'
                      ? 'last check-in'
                      : 'recent window'
                } — verify a focused slice or snap a playtest frame before expanding scope.`
              : !triage.apiKeyConfigured
                ? 'Configure a machine-local Gemini key in Settings to score scope and spotlight key changes.'
                : 'Run triage to score batch scope, spotlight important changes, and fold plumbing.'}
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {result?.primaryFocus.tabId && (
            <button
              type="button"
              className="primary"
              onClick={() => onNavigate(result.primaryFocus.tabId!)}
              style={{ height: 26, padding: '0 10px', fontSize: 12 }}
            >
              Start in {result.primaryFocus.label} →
            </button>
          )}
          {!triage.apiKeyConfigured ? (
            <button
              type="button"
              onClick={onOpenSettings}
              style={{ height: 26, padding: '0 10px', fontSize: 12 }}
            >
              Configure key
            </button>
          ) : (
            <button
              type="button"
              data-testid="home-decision-run-btn"
              className={result?.primaryFocus.tabId ? '' : 'primary'}
              disabled={isBusy || triage.baseline.totalChangedFiles === 0}
              onClick={() => void handleRun()}
              style={{ height: 26, padding: '0 10px', fontSize: 12 }}
            >
              {isBusy ? 'Analyzing…' : result ? '↻ Re-run' : 'Run triage'}
            </button>
          )}
          <button
            type="button"
            disabled={settingBaseline}
            onClick={() => void handleSetBaseline()}
            style={{ height: 26, padding: '0 9px', fontSize: 12 }}
          >
            {settingBaseline ? 'Saving…' : 'Set baseline'}
          </button>
          {result && (
            <button
              type="button"
              className="ghost"
              onClick={() => setShowProbs((v) => !v)}
              style={{ height: 26, padding: '0 7px', fontSize: 12 }}
            >
              {showProbs ? 'Hide probs' : 'Probs'}
            </button>
          )}
          <button
            type="button"
            data-testid="home-open-change-report-btn"
            className="ghost"
            onClick={onOpenFullReport}
            style={{ height: 26, padding: '0 7px', fontSize: 12 }}
          >
            Full report →
          </button>
        </div>
      </div>

      {displayError && (
        <div
          style={{
            padding: '7px 14px',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: 12,
            color: 'var(--status-redo)',
          }}
        >
          {displayError}
        </div>
      )}

      {result && (
        <div
          style={{
            padding: '7px 14px',
            background: 'var(--surface-tint)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
          }}
        >
          {result.signals.needsPlaytestCapture.triggered && (
            <span className="pill pill-edit num">
              Playtest capture warranted · {Math.round(result.signals.needsPlaytestCapture.prob * 100)}%
            </span>
          )}
          {result.signals.needsStudioSync.triggered && (
            <span className="pill pill-edit num">
              Studio sync needed · {Math.round(result.signals.needsStudioSync.prob * 100)}%
            </span>
          )}
          <span className="badge-neutral num">
            Player-visible · {Math.round(result.signals.playerVisible.prob * 100)}%
          </span>
          <span
            className="mono num"
            style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}
          >
            {result.model} · {(result.usage.inputTokens / 1000).toFixed(1)}k in / {result.usage.outputTokens} out · $
            {result.usage.estimatedUsd.toFixed(5)}
            {result.fromCache ? ' · cached' : ` · ${result.latencyMs}ms`}
          </span>
        </div>
      )}

      {result && result.noteMatches.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
          {result.noteMatches.map((m) => {
            const isDone = Boolean(promotedUids[m.itemUid]);
            return (
              <div
                key={`${m.sourceKind}:${m.sourceId}:${m.itemUid}`}
                style={{
                  padding: '8px 14px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className="pill pill-re-review num">
                    Possible fix · {Math.round(m.matchProb * 100)}%
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 500 }}>
                    {m.sourceLabel}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    → <strong style={{ color: 'var(--text-secondary)' }}>{m.title}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isDone || promotingUid === m.itemUid}
                  onClick={() => void handleMarkMatchReady(m)}
                  style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
                >
                  {isDone ? '✓ Ready to Verify' : promotingUid === m.itemUid ? 'Updating…' : 'Mark Ready to Verify'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {result && showProbs && (
        <div
          style={{
            padding: '8px 14px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-input)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 14,
            fontSize: 11.5,
            color: 'var(--text-tertiary)',
          }}
          className="mono num"
        >
          <span>
            scope: L0={Math.round((result.scope.probabilities['0'] || 0) * 100)}% L1=
            {Math.round((result.scope.probabilities['1'] || 0) * 100)}% L2=
            {Math.round((result.scope.probabilities['2'] || 0) * 100)}%{' '}
            <strong style={{ color: 'var(--text-primary)' }}>
              L3={Math.round((result.scope.probabilities['3'] || 0) * 100)}%
            </strong>
          </span>
          <span>
            focus:{' '}
            {Object.entries(result.primaryFocus.probabilities)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 4)
              .map(([k, v]) => `${k}=${Math.round(v * 100)}%`)
              .join(' ')}
          </span>
          <span>
            vis={result.signals.playerVisible.prob.toFixed(2)} cap=
            {result.signals.needsPlaytestCapture.prob.toFixed(2)} sync=
            {result.signals.needsStudioSync.prob.toFixed(2)}
          </span>
        </div>
      )}
    </section>
  );
};
