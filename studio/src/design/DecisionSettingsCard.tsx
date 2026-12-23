import React, { useEffect, useState } from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import type {
  DecisionModelId,
  DecisionSettingsPublic,
  DecisionTriageMode,
  DecisionTriageThresholds,
} from '../shared/types.ts';

export const DecisionSettingsCard: React.FC = () => {
  const [settings, setSettings] = useState<DecisionSettingsPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/decision-triage/settings');
      if (resp.ok) {
        const data = (await resp.json()) as DecisionSettingsPublic;
        setSettings(data);
      }
    } catch {
      // ignore offline error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, []);

  const savePatch = async (patch: {
    model?: DecisionModelId;
    mode?: DecisionTriageMode;
    thresholds?: Partial<DecisionTriageThresholds>;
    apiKey?: string | null;
  }, successLabel = 'Saved local settings') => {
    setSaving(true);
    setStatusError(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/decision-triage/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const next = (await resp.json()) as DecisionSettingsPublic;
      setSettings(next);
      setStatusMsg(successLabel);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setStatusError(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/decision-triage/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
          ...(settings?.model ? { model: settings.model } : {}),
        }),
      });
      const data = (await resp.json()) as {
        ok: boolean;
        latencyMs?: number;
        sampleProb?: number;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setStatusError(data.error || 'Connection test failed');
      } else {
        const probStr =
          typeof data.sampleProb === 'number' ? ` · sample P(yes)=${data.sampleProb.toFixed(2)}` : '';
        setStatusMsg(`Connected (${data.latencyMs ?? 0}ms)${probStr}`);
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleCopyCli = async () => {
    await copyToClipboard('mise-maker triage --replay 10');
    setCopiedCmd(true);
    window.setTimeout(() => setCopiedCmd(false), 1800);
  };

  if (loading && !settings) {
    return null;
  }
  if (!settings) return null;

  const keyLabel =
    settings.apiKeySource === 'env'
      ? 'Key from GEMINI_API_KEY'
      : settings.apiKeySource === 'local'
        ? `Local key saved (${settings.apiKeyMasked || '••••'})`
        : 'No API key configured';

  const keyDotColor =
    settings.apiKeySource === 'none' ? 'var(--status-idle-dot)' : 'var(--status-approved)';

  const th = settings.thresholds;

  return (
    <section
      data-testid="decision-settings-card"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 16,
        borderRadius: 'var(--radius-md)',
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              Decision Model (Machine-Local · BYOK)
            </h3>
            <span className="badge-neutral" data-testid="decision-key-status">
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: keyDotColor, flexShrink: 0 }} />
              {keyLabel}
            </span>
          </div>
          <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
            Stored locally in <span className="mono">{settings.settingsPath}</span> (never written to your game repo).
          </p>
        </div>
        <div className="seg-track" role="tablist" aria-label="Decision model trigger mode">
          {(
            [
              ['off', 'Off'],
              ['manual', 'Manual'],
              ['auto', 'Auto'],
            ] as Array<[DecisionTriageMode, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-testid={`decision-mode-${id}`}
              aria-selected={settings.mode === id}
              className="seg-btn"
              data-active={settings.mode === id ? 'true' : 'false'}
              disabled={saving}
              onClick={() => void savePatch({ mode: id }, `Decision mode set to ${label}`)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <p
        data-testid="decision-mode-hint"
        style={{ margin: '-4px 0 0', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}
      >
        {settings.mode === 'off'
          ? 'Off — Change Report is hidden and the decision model is never called.'
          : settings.mode === 'manual'
            ? 'Manual (Recommended) — Auto-check is off. Click Check changes on Home or Change Report whenever you want to run the decision model.'
            : 'Auto (On finish) — Runs automatically when an agent marks items addressed, runs verify, commits, or after edits stay quiet for 30s (never mid-edit).'}
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>Model</span>
          <select
            data-testid="decision-model-select"
            value={settings.model}
            disabled={saving}
            onChange={(e) => void savePatch({ model: e.target.value as DecisionModelId })}
            style={{
              height: 30,
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-input)',
              color: 'var(--text-primary)',
              padding: '0 8px',
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
            }}
          >
            <option value="gemini-decision-2">gemini-decision-2 (default)</option>
            <option value="gemini-decision-1">gemini-decision-1</option>
          </select>
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>API key (optional local override)</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="password"
              data-testid="decision-apikey-input"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder="GEMINI_API_KEY env var used if empty"
              style={{
                flex: 1,
                minWidth: 0,
                height: 30,
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-input)',
                color: 'var(--text-primary)',
                padding: '0 8px',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
              }}
            />
            <button
              type="button"
              disabled={saving || !apiKeyDraft.trim()}
              onClick={async () => {
                await savePatch({ apiKey: apiKeyDraft.trim() }, 'Saved local BYOK key (0600)');
                setApiKeyDraft('');
              }}
              style={{ height: 30, padding: '0 10px', fontSize: 12 }}
            >
              Save key
            </button>
            {settings.apiKeySource === 'local' && (
              <button
                type="button"
                className="ghost"
                disabled={saving}
                onClick={() => void savePatch({ apiKey: null }, 'Cleared local BYOK key')}
                style={{ height: 30, padding: '0 8px', fontSize: 12 }}
              >
                Clear
              </button>
            )}
            <button
              type="button"
              data-testid="decision-test-btn"
              disabled={testing || (!apiKeyDraft.trim() && settings.apiKeySource === 'none')}
              onClick={() => void handleTestConnection()}
              style={{ height: 30, padding: '0 10px', fontSize: 12 }}
            >
              {testing ? 'Testing…' : 'Test'}
            </button>
          </div>
        </div>
      </div>

      {/* Calibration Thresholds */}
      <div
        style={{
          paddingTop: 10,
          borderTop: '1px solid var(--border-subtle)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 12,
          fontSize: 12,
        }}
      >
        {(
          [
            ['spotlight', 'Spotlight', 0.4, 0.95, 0.05, (v: number) => `${Math.round(v * 100)}%`],
            ['fold', 'Fold plumbing', 0.4, 0.95, 0.05, (v: number) => `${Math.round(v * 100)}%`],
            ['scopeWarn', 'Scope warn (0–3)', 1.0, 2.8, 0.1, (v: number) => v.toFixed(1)],
            ['matchNote', 'Open-note match', 0.4, 0.95, 0.05, (v: number) => `${Math.round(v * 100)}%`],
          ] as Array<[keyof DecisionTriageThresholds, string, number, number, number, (v: number) => string]>
        ).map(([key, label, min, max, step, fmt]) => (
          <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
              <span>{label}</span>
              <span className="mono num">{fmt(th[key])}</span>
            </div>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={th[key]}
              onChange={(e) => {
                const val = Number(e.target.value);
                setSettings((prev) =>
                  prev ? { ...prev, thresholds: { ...prev.thresholds, [key]: val } } : prev
                );
              }}
              onMouseUp={(e) =>
                void savePatch({ thresholds: { [key]: Number((e.target as HTMLInputElement).value) } })
              }
              onTouchEnd={(e) =>
                void savePatch({ thresholds: { [key]: Number((e.target as HTMLInputElement).value) } })
              }
              onKeyUp={(e) =>
                void savePatch({ thresholds: { [key]: Number((e.target as HTMLInputElement).value) } })
              }
            />
          </label>
        ))}
      </div>

      {/* CLI Commit Replay Hint + Inline Feedback */}
      <div
        style={{
          paddingTop: 10,
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ color: 'var(--text-tertiary)' }}>CLI replay:</span>
          <code
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11.5,
              padding: '2px 6px',
              borderRadius: 'var(--radius-xs)',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            mise-maker triage --replay 10
          </code>
          <button
            type="button"
            className="ghost"
            onClick={() => void handleCopyCli()}
            style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
          >
            {copiedCmd ? 'Copied' : 'Copy'}
          </button>
        </div>
        {statusMsg && <span style={{ color: 'var(--status-approved)' }}>{statusMsg}</span>}
        {statusError && <span style={{ color: 'var(--status-redo)' }}>{statusError}</span>}
      </div>
    </section>
  );
};
