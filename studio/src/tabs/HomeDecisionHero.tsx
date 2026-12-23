import React, { useState } from 'react';
import type {
  DecisionChecklistStep,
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
  onOpenSyncPrompt?: () => void;
  onPlayOrCapture?: () => void;
  gameRunning?: boolean;
  changedPathsByTab?: Record<string, string[]>;
  onToast: (msg: string) => void;
}

function buildAddressedPayload(match: DecisionNoteMatch) {
  return {
    section: match.section === 'capture_annotation' ? 'capture_reviews' : match.section,
    key: match.key,
    ...(match.annotationId ? { annotationId: match.annotationId } : {}),
    ...(match.customTabId ? { tabId: match.customTabId } : {}),
    summary: `Possible fix flagged by Change Report (${Math.round(match.matchProb * 100)}% match) from ${match.sourceLabel}.`,
  };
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
  onOpenSyncPrompt,
  onPlayOrCapture,
  gameRunning = false,
  changedPathsByTab = {},
  onToast,
}) => {
  const [running, setRunning] = useState(false);
  const [togglingMode, setTogglingMode] = useState(false);
  const [settingBaseline, setSettingBaseline] = useState(false);
  const [showProbs, setShowProbs] = useState(false);
  const [promotingUid, setPromotingUid] = useState<string | null>(null);
  const [promotingAll, setPromotingAll] = useState(false);
  const [promotedUids, setPromotedUids] = useState<Record<string, boolean>>({});
  const [localError, setLocalError] = useState<string | null>(null);

  const result = triage.result;
  const isBusy = running || triage.running;
  const displayError = localError || triage.error;

  const isQuietL0 = Boolean(
    result &&
      result.scope.level === 0 &&
      !result.signals.playerVisible.triggered &&
      result.noteMatches.length === 0
  );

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

  const handleToggleAutoMode = async () => {
    setTogglingMode(true);
    setLocalError(null);
    const nextMode = triage.mode === 'auto' ? 'manual' : 'auto';
    try {
      const resp = await fetch('/api/decision-triage/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: nextMode }),
      });
      if (!resp.ok) throw new Error((await resp.text().catch(() => '')) || `HTTP ${resp.status}`);
      await onRefreshOverview();
      onToast(
        nextMode === 'auto'
          ? 'Auto-check on (runs when agent finishes)'
          : 'Auto-check off (Manual mode)'
      );
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingMode(false);
    }
  };

  const runButtonLabel = isBusy
    ? 'Analyzing…'
    : !result
      ? 'Check changes'
      : triage.stale || triage.autoTriggerPending
        ? '↻ Check now'
        : '↻ Re-check';

  const autoToggleButton = (compact: boolean) => (
    <button
      type="button"
      data-testid="home-decision-auto-toggle"
      aria-pressed={triage.mode === 'auto'}
      disabled={togglingMode}
      onClick={() => void handleToggleAutoMode()}
      title={
        triage.mode === 'auto'
          ? 'Auto-check runs when an agent finishes editing (click to turn off)'
          : 'Auto-check is off — click Check changes manually (click to turn on)'
      }
      style={{
        height: compact ? 24 : 26,
        padding: compact ? '0 8px' : '0 9px',
        fontSize: 12,
        background: triage.mode === 'auto' ? 'var(--accent-soft)' : 'var(--bg-elevated)',
        borderColor: triage.mode === 'auto' ? 'var(--accent-border)' : 'var(--border-subtle)',
        color: triage.mode === 'auto' ? 'var(--accent-text)' : 'var(--text-secondary)',
        fontWeight: triage.mode === 'auto' ? 600 : 400,
      }}
    >
      {triage.mode === 'auto' ? 'Auto: On' : 'Auto: Off'}
    </button>
  );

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
        body: JSON.stringify(buildAddressedPayload(match)),
      });
      if (!resp.ok) throw new Error((await resp.text().catch(() => '')) || `HTTP ${resp.status}`);
      setPromotedUids((prev) => ({ ...prev, [match.itemUid]: true }));
      await onRefreshLedger();
      await onRefreshOverview();
      onToast(`Moved "${match.title}" to Your Review`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromotingUid(null);
    }
  };

  const handleMarkAllMatchesReady = async () => {
    if (!result || result.noteMatches.length === 0) return;
    const pending = result.noteMatches.filter((m) => !promotedUids[m.itemUid]);
    if (pending.length === 0) return;
    setPromotingAll(true);
    setLocalError(null);
    try {
      const resp = await fetch('/api/ledger/agent-addressed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: pending.map(buildAddressedPayload) }),
      });
      if (!resp.ok) throw new Error((await resp.text().catch(() => '')) || `HTTP ${resp.status}`);
      setPromotedUids((prev) => {
        const next = { ...prev };
        for (const m of pending) next[m.itemUid] = true;
        return next;
      });
      await onRefreshLedger();
      await onRefreshOverview();
      onToast(`Moved ${pending.length} ${pending.length === 1 ? 'item' : 'items'} to Your Review`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromotingAll(false);
    }
  };

  const handleChecklistAction = (step: DecisionChecklistStep) => {
    if (step.kind === 'reconcile') {
      void handleMarkAllMatchesReady();
      return;
    }
    if (step.kind === 'playtest') {
      if (onPlayOrCapture) onPlayOrCapture();
      else onNavigate('captures');
      return;
    }
    if (step.kind === 'sync') {
      if (onOpenSyncPrompt) onOpenSyncPrompt();
      else onOpenFullReport();
      return;
    }
    if (step.tabId) {
      const paths = step.paths && step.paths.length > 0 ? step.paths : changedPathsByTab[step.tabId];
      onNavigate(step.tabId, undefined, paths?.length ? { filter: 'since_checkin', paths } : undefined);
    }
  };

  // Quiet L0 housekeeping mode: compact calm 1-line neutral strip
  if (isQuietL0 && result) {
    const foldedFiles = result.groupVerdicts
      .filter((g) => g.display === 'fold_plumbing')
      .reduce((sum, g) => sum + g.fileCount, 0);
    const totalCount = foldedFiles > 0 ? foldedFiles : triage.baseline.totalChangedFiles;
    return (
      <section
        data-testid="home-decision-strip"
        data-mode="quiet-l0"
        className="home-decision-hero"
        style={{
          borderLeft: '3px solid var(--border-strong)',
          padding: '8px 14px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span className="badge-neutral">Housekeeping only</span>
          <span className="num" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {totalCount} {totalCount === 1 ? 'file' : 'files'} folded · no player-visible impact
          </span>
          {triage.mode === 'auto' && triage.autoTriggerPending && triage.stale && !isBusy && (
            <span className="badge-neutral">Waiting for edits to settle…</span>
          )}
          {triage.stale && <span className="pill pill-edit">Stale</span>}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {autoToggleButton(true)}
          {triage.apiKeyConfigured && (
            <button
              type="button"
              data-testid="home-decision-run-btn"
              disabled={isBusy || triage.baseline.totalChangedFiles === 0}
              onClick={() => void handleRun()}
              style={{ height: 24, padding: '0 9px', fontSize: 12 }}
            >
              {runButtonLabel}
            </button>
          )}
          <button
            type="button"
            data-testid="home-open-change-report-btn"
            className="ghost"
            onClick={onOpenFullReport}
            style={{ height: 24, padding: '0 7px', fontSize: 12 }}
          >
            Full report →
          </button>
          <button
            type="button"
            disabled={settingBaseline}
            onClick={() => void handleSetBaseline()}
            style={{ height: 24, padding: '0 9px', fontSize: 12 }}
          >
            {settingBaseline ? 'Saving…' : 'Set baseline'}
          </button>
        </div>
      </section>
    );
  }

  const pendingMatches = result ? result.noteMatches.filter((m) => !promotedUids[m.itemUid]) : [];
  const checklistSteps = result && result.scope.level >= 1 ? (result.checklist || []).slice(0, 4) : [];

  return (
    <section
      data-testid="home-decision-strip"
      data-mode={result ? `l${result.scope.level}` : 'idle'}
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
            {triage.mode === 'auto' && triage.autoTriggerPending && triage.stale && !isBusy && (
              <span className="badge-neutral">Waiting for edits to settle…</span>
            )}
            {triage.stale && result && <span className="pill pill-edit">Stale</span>}
          </div>
          {checklistSteps.length === 0 && (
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
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {result?.primaryFocus.tabId && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                const paths = changedPathsByTab[result.primaryFocus.tabId!];
                onNavigate(
                  result.primaryFocus.tabId!,
                  undefined,
                  paths?.length ? { filter: 'since_checkin', paths } : undefined
                );
              }}
              style={{ height: 26, padding: '0 10px', fontSize: 12 }}
            >
              Start in {result.primaryFocus.label} →
            </button>
          )}
          {autoToggleButton(false)}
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
              {runButtonLabel}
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

      {/* Actionable signal bar */}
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
            <button
              type="button"
              data-testid="home-decision-play-snap-btn"
              onClick={() => (onPlayOrCapture ? onPlayOrCapture() : onNavigate('captures'))}
              style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
            >
              {gameRunning ? 'Snap frame' : '▶ Play & Snap'} ·{' '}
              {Math.round(result.signals.needsPlaytestCapture.prob * 100)}%
            </button>
          )}
          {result.signals.needsStudioSync.triggered && (
            <button
              type="button"
              data-testid="home-decision-sync-btn"
              onClick={() => (onOpenSyncPrompt ? onOpenSyncPrompt() : onOpenFullReport())}
              style={{ height: 24, padding: '0 9px', fontSize: 11.5 }}
            >
              Open Sync Prompt · {Math.round(result.signals.needsStudioSync.prob * 100)}%
            </button>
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

      {/* Compact inline guided verification checklist (L1–L3) */}
      {checklistSteps.length > 0 && (
        <div
          data-testid="home-decision-checklist"
          style={{
            borderTop: '1px solid var(--border-subtle)',
            padding: '6px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {checklistSteps.map((step, idx) => {
            const isReconcileDone = step.kind === 'reconcile' && pendingMatches.length === 0;
            return (
              <div
                key={step.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '3px 0',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span
                    className="mono num"
                    style={{
                      width: 16,
                      color: isReconcileDone ? 'var(--status-approved)' : 'var(--text-muted)',
                      fontSize: 11.5,
                      flexShrink: 0,
                    }}
                  >
                    {isReconcileDone ? '✓' : `${idx + 1}.`}
                  </span>
                  <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{step.label}</span>
                  {step.detail && (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 11.5 }}>{step.detail}</span>
                  )}
                </div>
                <button
                  type="button"
                  className={step.kind === 'reconcile' ? '' : 'ghost'}
                  disabled={isReconcileDone || (step.kind === 'reconcile' && promotingAll)}
                  onClick={() => handleChecklistAction(step)}
                  style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
                >
                  {step.kind === 'reconcile'
                    ? isReconcileDone
                      ? '✓ Moved'
                      : promotingAll
                        ? 'Moving…'
                        : pendingMatches.length > 1
                          ? `Move all ${pendingMatches.length}`
                          : 'Move'
                    : step.kind === 'playtest'
                      ? gameRunning
                        ? 'Snap →'
                        : 'Play →'
                      : step.kind === 'sync'
                        ? 'Sync prompt →'
                        : 'Open →'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Unlogged open-item matches (Blueprint Teal strictly for Agent/Review handoff) */}
      {result && result.noteMatches.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
          {result.noteMatches.length >= 2 && (
            <div
              style={{
                padding: '7px 14px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--surface-tint)',
              }}
            >
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                <strong style={{ color: 'var(--text-primary)' }}>{result.noteMatches.length}</strong> open review items likely addressed by this batch
              </span>
              <button
                type="button"
                data-testid="home-decision-reconcile-all-btn"
                disabled={promotingAll || pendingMatches.length === 0}
                onClick={() => void handleMarkAllMatchesReady()}
                style={{ height: 24, padding: '0 10px', fontSize: 11.5 }}
              >
                {pendingMatches.length === 0
                  ? '✓ All moved to Your Review'
                  : promotingAll
                    ? 'Moving…'
                    : `Move all ${pendingMatches.length} to Your Review`}
              </button>
            </div>
          )}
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
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 260px' }}>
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
                  disabled={isDone || promotingUid === m.itemUid || promotingAll}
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
