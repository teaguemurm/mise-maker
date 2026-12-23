import React, { useMemo, useState } from 'react';
import type {
  DecisionNoteMatch,
  DecisionTriageOverviewState,
  OverviewCommitSummary,
  TabNavigationFilter,
} from '../shared/types.ts';

export interface ChangeReportViewProps {
  triage: DecisionTriageOverviewState;
  recentCommits: OverviewCommitSummary[];
  onRefreshOverview: () => Promise<void>;
  onRefreshLedger: () => Promise<void>;
  onNavigate: (
    tabId: string,
    targetKey?: string,
    opts?: { filter?: TabNavigationFilter; paths?: string[] }
  ) => void;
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

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 14) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function baselineLabel(triage: DecisionTriageOverviewState): string {
  const { baseline } = triage;
  const age = baseline.capturedAt ? formatRelativeTime(baseline.capturedAt) : '';
  if (!baseline.hasBaseline) {
    return age ? `Recent disk changes · since ${age}` : 'Recent disk changes (no baseline yet)';
  }
  const reasonText =
    baseline.reason === 'queue_cleared'
      ? 'Since review queue was last clear'
      : baseline.reason === 'manual_checkin'
        ? 'Since last check-in'
        : 'Since initial baseline';
  return age ? `${reasonText} · ${age}` : reasonText;
}

function scopeVisuals(level: 0 | 1 | 2 | 3): { borderColor: string; pillClass: string } {
  if (level >= 3) {
    return { borderColor: 'var(--status-redo)', pillClass: 'pill pill-redo' };
  }
  if (level === 2) {
    return { borderColor: 'var(--accent)', pillClass: 'pill pill-edit' };
  }
  if (level === 1) {
    return { borderColor: 'var(--status-approved)', pillClass: 'pill pill-approved' };
  }
  return { borderColor: 'var(--border-strong)', pillClass: 'badge-neutral' };
}

export const ChangeReportView: React.FC<ChangeReportViewProps> = ({
  triage,
  recentCommits,
  onRefreshOverview,
  onRefreshLedger,
  onNavigate,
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
  const [showFolded, setShowFolded] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState<'groups' | 'commits'>('groups');
  const [promotingUid, setPromotingUid] = useState<string | null>(null);
  const [promotingAll, setPromotingAll] = useState(false);
  const [promotedUids, setPromotedUids] = useState<Record<string, boolean>>({});
  const [localError, setLocalError] = useState<string | null>(null);

  const result = triage.result;
  const isBusy = running || triage.running;

  const handleRunTriage = async (force = true) => {
    setRunning(true);
    setLocalError(null);
    try {
      const resp = await fetch('/api/decision-triage/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string };
      if (!resp.ok) {
        setLocalError(data.error || `Failed to run triage (HTTP ${resp.status})`);
      } else {
        onToast('Change Report updated');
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

  const handleSetBaseline = async () => {
    setSettingBaseline(true);
    setLocalError(null);
    try {
      const resp = await fetch('/api/decision-triage/baseline', { method: 'POST' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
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
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(text || `HTTP ${resp.status}`);
      }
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
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(text || `HTTP ${resp.status}`);
      }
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

  const { spotlightGroups, foldedGroups } = useMemo(() => {
    if (!result) {
      return {
        spotlightGroups: triage.baseline.groups.map((g) => ({
          groupId: g.id,
          key: g.key,
          label: g.label,
          tabId: g.tabId,
          display: 'standard' as const,
          confidence: 0,
          probabilities: {} as Record<string, number>,
          fileCount: g.files.length,
        })),
        foldedGroups: [],
      };
    }
    return {
      spotlightGroups: result.groupVerdicts.filter((g) => g.display !== 'fold_plumbing'),
      foldedGroups: result.groupVerdicts.filter((g) => g.display === 'fold_plumbing'),
    };
  }, [result, triage.baseline.groups]);

  const { visibleCommits, foldedCommits } = useMemo(() => {
    if (!result) {
      return { visibleCommits: [], foldedCommits: [] };
    }
    return {
      visibleCommits: result.commitVerdicts.filter((c) => c.display !== 'fold_plumbing'),
      foldedCommits: result.commitVerdicts.filter((c) => c.display === 'fold_plumbing'),
    };
  }, [result]);

  const groupFilesByKey = useMemo(() => {
    const map = new Map<string, (typeof triage.baseline.groups)[number]>();
    for (const g of triage.baseline.groups) {
      map.set(g.key, g);
    }
    return map;
  }, [triage.baseline.groups]);

  const displayError = localError || triage.error;
  const scopeVis = result ? scopeVisuals(result.scope.level) : null;
  const foldedFileCount = foldedGroups.reduce((acc, g) => acc + g.fileCount, 0);

  return (
    <div data-testid="change-report-view" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Baseline Header Bar (git-independent!) */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          paddingBottom: 14,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              Change Report
            </h2>
            <span className="badge-neutral">{baselineLabel(triage)}</span>
            <span className="badge-neutral mono">
              {triage.baseline.gitAvailable ? 'disk baseline + git hints' : 'disk baseline'}
            </span>
            {triage.mode === 'auto' && triage.autoTriggerPending && triage.stale && !isBusy && (
              <span className="badge-neutral">Waiting for edits to settle…</span>
            )}
          </div>
          <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
            Tracks all modified assets, data, and source files since your last clean checkpoint — even without git commits.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="change-report-auto-toggle"
            aria-pressed={triage.mode === 'auto'}
            disabled={togglingMode}
            onClick={() => void handleToggleAutoMode()}
            title={
              triage.mode === 'auto'
                ? 'Auto-check runs when an agent finishes editing (click to turn off)'
                : 'Auto-check is off — click Check changes manually (click to turn on)'
            }
            style={{
              height: 28,
              padding: '0 10px',
              fontSize: 12,
              background: triage.mode === 'auto' ? 'var(--accent-soft)' : 'var(--bg-elevated)',
              borderColor: triage.mode === 'auto' ? 'var(--accent-border)' : 'var(--border-subtle)',
              color: triage.mode === 'auto' ? 'var(--accent-text)' : 'var(--text-secondary)',
              fontWeight: triage.mode === 'auto' ? 600 : 400,
            }}
          >
            {triage.mode === 'auto' ? 'Auto: On' : 'Auto: Off'}
          </button>
          <button
            type="button"
            data-testid="change-report-run-btn"
            className="primary"
            disabled={isBusy || !triage.apiKeyConfigured || triage.baseline.totalChangedFiles === 0}
            onClick={() => void handleRunTriage(true)}
            style={{ height: 28, padding: '0 10px', fontSize: 12 }}
          >
            {runButtonLabel}
          </button>
          <button
            type="button"
            data-testid="change-report-set-baseline-btn"
            disabled={settingBaseline}
            onClick={() => void handleSetBaseline()}
            style={{ height: 28, padding: '0 10px', fontSize: 12 }}
          >
            {settingBaseline ? 'Saving…' : 'Set baseline now'}
          </button>
        </div>
      </div>

      {/* Missing API key / error callouts */}
      {!triage.apiKeyConfigured && (
        <div className="change-report-card" style={{ borderLeft: '3px solid var(--accent)', padding: '12px 14px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                No Gemini API key configured
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                Export <span className="mono">GEMINI_API_KEY</span> or save a machine-local BYOK key in Settings. Nothing is written to this game repo.
              </div>
            </div>
            <button type="button" onClick={onOpenSettings} style={{ height: 28, padding: '0 10px', fontSize: 12 }}>
              Open Decision Settings
            </button>
          </div>
        </div>
      )}

      {displayError && (
        <div className="change-report-card" style={{ borderLeft: '3px solid var(--status-redo)', padding: '10px 14px' }}>
          <div style={{ fontSize: 12, color: 'var(--status-redo)', fontWeight: 600 }}>Decision model error</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{displayError}</div>
        </div>
      )}

      {/* Scope & Signals Summary Card */}
      {result && scopeVis ? (
        <section
          data-testid="change-report-scope-card"
          className="change-report-card"
          style={{ borderLeft: `3px solid ${scopeVis.borderColor}` }}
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
            <div style={{ minWidth: 0, flex: '1 1 300px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                  {result.scope.label}
                </span>
                <span className={`${scopeVis.pillClass} num`}>
                  Scope {result.scope.score.toFixed(2)} / 3.0 · {Math.round(result.scope.confidence * 100)}% conf
                </span>
                <span className="badge-neutral mono">{result.model}</span>
                {triage.stale && (
                  <span className="pill pill-edit">Stale — files changed</span>
                )}
              </div>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
                {triage.baseline.totalChangedFiles} {triage.baseline.totalChangedFiles === 1 ? 'file' : 'files'} across{' '}
                {triage.baseline.groups.length} {triage.baseline.groups.length === 1 ? 'group' : 'groups'} since baseline.
                Recommended first stop:{' '}
                <strong style={{ color: 'var(--text-primary)' }}>{result.primaryFocus.label}</strong> (
                {Math.round(result.primaryFocus.confidence * 100)}% choice probability).
              </p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              {result.primaryFocus.tabId && (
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
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                >
                  Start in {result.primaryFocus.label} →
                </button>
              )}
              <button
                type="button"
                data-testid="change-report-probs-toggle"
                onClick={() => setShowProbs((v) => !v)}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                {showProbs ? 'Hide probabilities' : 'Inspect probabilities'}
              </button>
            </div>
          </div>

          <div
            style={{
              padding: '8px 14px',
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
                data-testid="change-report-play-snap-btn"
                onClick={() => (onPlayOrCapture ? onPlayOrCapture() : onNavigate('captures'))}
                style={{ height: 26, padding: '0 10px', fontSize: 12 }}
              >
                {gameRunning ? 'Snap frame' : '▶ Play & Snap'} ·{' '}
                {Math.round(result.signals.needsPlaytestCapture.prob * 100)}%
              </button>
            )}
            {result.signals.needsStudioSync.triggered && (
              <button
                type="button"
                data-testid="change-report-sync-btn"
                onClick={() => onOpenSyncPrompt?.()}
                style={{ height: 26, padding: '0 10px', fontSize: 12 }}
              >
                Open Sync Prompt · {Math.round(result.signals.needsStudioSync.prob * 100)}%
              </button>
            )}
            <span className="badge-neutral num">
              Player-visible · {Math.round(result.signals.playerVisible.prob * 100)}%
            </span>
            <span
              className="mono num"
              style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)' }}
            >
              {result.usage.inputTokens.toLocaleString()} in · {result.usage.outputTokens} out tok · $
              {result.usage.estimatedUsd.toFixed(5)}
              {result.fromCache ? ' · cached' : ` · ${result.latencyMs}ms`}
            </span>
          </div>

          {/* Open-note matches (Blueprint Teal strictly reserved for Agent/Review handoff) */}
          {result.noteMatches.length > 0 && (() => {
            const pendingCount = result.noteMatches.filter((m) => !promotedUids[m.itemUid]).length;
            return (
              <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
                {result.noteMatches.length >= 2 && (
                  <div
                    style={{
                      padding: '8px 14px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      borderBottom: '1px solid var(--border-subtle)',
                      background: 'var(--surface-tint)',
                    }}
                  >
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      <strong style={{ color: 'var(--text-primary)' }}>{result.noteMatches.length}</strong> open review items likely addressed by this batch
                    </span>
                    <button
                      type="button"
                      data-testid="change-report-reconcile-all-btn"
                      disabled={promotingAll || pendingCount === 0}
                      onClick={() => void handleMarkAllMatchesReady()}
                      style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                    >
                      {pendingCount === 0
                        ? '✓ All moved to Your Review'
                        : promotingAll
                          ? 'Moving…'
                          : `Move all ${pendingCount} to Your Review`}
                    </button>
                  </div>
                )}
                {result.noteMatches.map((m) => {
                  const isDone = Boolean(promotedUids[m.itemUid]);
                  return (
                    <div
                      key={`${m.sourceKind}:${m.sourceId}:${m.itemUid}`}
                      style={{
                        padding: '10px 14px',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 260px' }}>
                        <span className="pill pill-re-review num">
                          Possible fix · {Math.round(m.matchProb * 100)}%
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)' }}>
                          {m.sourceLabel}
                        </span>
                        <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                          likely addresses: <strong style={{ color: 'var(--text-secondary)' }}>{m.title}</strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={isDone || promotingUid === m.itemUid || promotingAll}
                        onClick={() => void handleMarkMatchReady(m)}
                        style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                      >
                        {isDone
                          ? '✓ Marked Ready to Verify'
                          : promotingUid === m.itemUid
                            ? 'Updating…'
                            : 'Mark Ready to Verify'}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {showProbs && (
            <div
              data-testid="change-report-raw-probs"
              style={{
                padding: '12px 14px',
                borderTop: '1px solid var(--border-subtle)',
                background: 'var(--bg-input)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="section-heading">Raw calibrated answers (v1beta/decisions)</span>
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  fp: {result.fingerprint} · rubric {result.rubricVersion}
                </span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: 10,
                  fontSize: 12,
                }}
              >
                <div className="decision-prob-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span className="mono">batch_scope</span>
                    <span className="num" style={{ fontWeight: 600 }}>
                      {result.scope.score.toFixed(2)} ({Math.round(result.scope.confidence * 100)}%)
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {['0', '1', '2', '3'].map((lvl) => (
                      <span key={lvl} className="num">
                        L{lvl}: {Math.round((result.scope.probabilities[lvl] || 0) * 100)}%
                      </span>
                    ))}
                  </div>
                </div>
                <div className="decision-prob-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span className="mono">primary_focus</span>
                    <span className="num" style={{ fontWeight: 600 }}>
                      {result.primaryFocus.key} ({Math.round(result.primaryFocus.confidence * 100)}%)
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {Object.entries(result.primaryFocus.probabilities)
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 4)
                      .map(([k, v]) => (
                        <span key={k} className="num">
                          {k}: {Math.round(v * 100)}%
                        </span>
                      ))}
                  </div>
                </div>
                <div className="decision-prob-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="mono">player_visible_change</span>
                    <span className="num" style={{ fontWeight: 600 }}>
                      {result.signals.playerVisible.prob.toFixed(2)}
                    </span>
                  </div>
                  <div className="decision-prob-bar">
                    <div
                      className="decision-prob-fill"
                      style={{
                        width: `${Math.round(result.signals.playerVisible.prob * 100)}%`,
                        background: 'var(--accent)',
                      }}
                    />
                  </div>
                </div>
                <div className="decision-prob-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="mono">needs_playtest_capture</span>
                    <span className="num" style={{ fontWeight: 600 }}>
                      {result.signals.needsPlaytestCapture.prob.toFixed(2)}
                    </span>
                  </div>
                  <div className="decision-prob-bar">
                    <div
                      className="decision-prob-fill"
                      style={{
                        width: `${Math.round(result.signals.needsPlaytestCapture.prob * 100)}%`,
                        background: 'var(--accent)',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section
          className="change-report-card"
          style={{ padding: '14px 16px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
        >
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            {triage.baseline.totalChangedFiles === 0
              ? 'No file changes detected since the current baseline.'
              : `${triage.baseline.totalChangedFiles} files changed since baseline — run triage to score scope and rank changes.`}
          </div>
          {triage.apiKeyConfigured && triage.baseline.totalChangedFiles > 0 && (
            <button
              type="button"
              className="primary"
              disabled={isBusy}
              onClick={() => void handleRunTriage(true)}
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
            >
              {isBusy ? 'Analyzing…' : 'Run triage now'}
            </button>
          )}
        </section>
      )}

      {/* Ranked Workspace Groups & Optional Git Commits */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingBottom: 8,
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <span className="section-heading">
            {activeSubTab === 'commits'
              ? `Commits in window · ${visibleCommits.length} visible${foldedCommits.length > 0 ? ` · ${foldedCommits.length} folded` : ''}`
              : result
                ? `Ranked workspace groups · ${spotlightGroups.length} visible · ${foldedGroups.length} folded`
                : `Changed workspace groups · ${triage.baseline.groups.length}`}
          </span>
          {result && result.commitVerdicts.length > 0 && recentCommits.length > 0 && (
            <div className="seg-track" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeSubTab === 'groups'}
                className="seg-btn"
                data-active={activeSubTab === 'groups' ? 'true' : 'false'}
                onClick={() => setActiveSubTab('groups')}
              >
                Groups ({result.groupVerdicts.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSubTab === 'commits'}
                className="seg-btn"
                data-active={activeSubTab === 'commits' ? 'true' : 'false'}
                onClick={() => setActiveSubTab('commits')}
              >
                Commits ({result.commitVerdicts.length})
              </button>
            </div>
          )}
        </div>

        {activeSubTab === 'commits' && result ? (
          <div>
            {visibleCommits.map((c) => (
              <div
                key={c.sha}
                className="home-row"
                style={{
                  padding: '10px 0',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {c.shortSha}
                  </span>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                    {c.subject}
                  </span>
                  <span className={c.display === 'spotlight' ? 'pill pill-edit num' : 'badge-neutral num'}>
                    {c.display === 'spotlight' ? 'Spotlight' : 'Standard'} · {Math.round(c.confidence * 100)}%
                  </span>
                </div>
              </div>
            ))}
            {foldedCommits.length > 0 && (
              <div className="decision-folded-drawer" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowFolded((v) => !v)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-tertiary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                >
                  <span>
                    {showFolded ? '▾' : '▸'} Folded plumbing commits ({foldedCommits.length})
                  </span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                    {showFolded ? 'Collapse' : 'Expand'}
                  </span>
                </button>
                {showFolded && (
                  <div style={{ padding: '4px 12px 10px', borderTop: '1px solid var(--border-subtle)' }}>
                    {foldedCommits.map((c) => (
                      <div
                        key={c.sha}
                        style={{
                          padding: '6px 0',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 12,
                          color: 'var(--text-tertiary)',
                        }}
                      >
                        <span className="mono">
                          {c.shortSha} · {c.subject}
                        </span>
                        <span className="badge-neutral num">Plumbing · {Math.round(c.confidence * 100)}%</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : spotlightGroups.length === 0 && foldedGroups.length === 0 ? (
          <div style={{ padding: '12px 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            Working files match the current baseline.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              {spotlightGroups.map((g) => {
                const rawGrp = groupFilesByKey.get(g.key);
                const sample = (rawGrp?.files || [])
                  .slice(0, 2)
                  .map((f) => f.path)
                  .join(', ');
                const extra = rawGrp && rawGrp.files.length > 2 ? `, +${rawGrp.files.length - 2}` : '';
                return (
                  <div
                    key={g.key}
                    data-testid={`change-report-group-${g.key}`}
                    className="home-row"
                    style={{
                      padding: '10px 0',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 260px' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                        {g.label}
                      </span>
                      {result && (
                        <span className={g.display === 'spotlight' ? 'pill pill-edit num' : 'badge-neutral num'}>
                          {g.display === 'spotlight' ? 'Spotlight' : 'Standard'} · {Math.round(g.confidence * 100)}%
                        </span>
                      )}
                      <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                        {g.fileCount} {g.fileCount === 1 ? 'file' : 'files'}
                      </span>
                      {sample && (
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {sample}
                          {extra}
                        </span>
                      )}
                    </div>
                    {g.tabId && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => {
                          const paths = rawGrp?.files?.map((f) => f.path) || changedPathsByTab[g.tabId!];
                          onNavigate(
                            g.tabId!,
                            undefined,
                            paths?.length ? { filter: 'since_checkin', paths } : undefined
                          );
                        }}
                        style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                      >
                        Open {g.label} →
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {foldedGroups.length > 0 && (
              <div data-testid="change-report-folded-drawer" className="decision-folded-drawer">
                <button
                  type="button"
                  onClick={() => setShowFolded((v) => !v)}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-tertiary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                >
                  <span>
                    {showFolded ? '▾' : '▸'} Folded plumbing &amp; housekeeping ({foldedGroups.length}{' '}
                    {foldedGroups.length === 1 ? 'group' : 'groups'} · {foldedFileCount}{' '}
                    {foldedFileCount === 1 ? 'file' : 'files'})
                  </span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                    {showFolded ? 'Collapse' : 'Expand'}
                  </span>
                </button>
                {showFolded && (
                  <div style={{ padding: '4px 12px 10px', borderTop: '1px solid var(--border-subtle)' }}>
                    {foldedGroups.map((g) => {
                      const rawGrp = groupFilesByKey.get(g.key);
                      const sample = (rawGrp?.files || [])
                        .slice(0, 3)
                        .map((f) => f.path)
                        .join(', ');
                      return (
                        <div
                          key={g.key}
                          style={{
                            padding: '6px 0',
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            fontSize: 12,
                            color: 'var(--text-tertiary)',
                          }}
                        >
                          <span className="mono">
                            {g.label} · {sample || `${g.fileCount} files`}
                          </span>
                          <span className="badge-neutral num">
                            Plumbing · {Math.round(g.confidence * 100)}%
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
