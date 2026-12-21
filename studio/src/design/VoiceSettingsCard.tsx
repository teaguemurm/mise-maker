import React, { useEffect, useState } from 'react';
import type { VoiceProviderId, VoiceSettingsPublic } from '../shared/types.ts';
import {
  appendTranscript,
  formatProviderLabel,
  publishVoiceSettings,
  useVoiceSettings,
} from './useVoiceDictation.ts';
import { VoiceInputButton } from './VoiceInputButton.tsx';

const LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'en', label: 'English (en)' },
  { value: 'es', label: 'Spanish (es)' },
  { value: 'fr', label: 'French (fr)' },
  { value: 'de', label: 'German (de)' },
  { value: 'ja', label: 'Japanese (ja)' },
  { value: 'zh', label: 'Chinese (zh)' },
  { value: 'pt', label: 'Portuguese (pt)' },
  { value: 'ko', label: 'Korean (ko)' },
];

const PROVIDER_OPTIONS: Array<{ value: VoiceProviderId; label: string }> = [
  { value: 'auto', label: 'Auto (Local Whisper → API Key → Browser)' },
  { value: 'local-whisper', label: 'Local Whisper CLI (offline)' },
  { value: 'gemini', label: 'Gemini (reuses GEMINI_API_KEY)' },
  { value: 'openai', label: 'OpenAI (gpt-4o-mini-transcribe)' },
  { value: 'groq', label: 'Groq (whisper-large-v3-turbo)' },
  { value: 'browser', label: 'Browser Web Speech API' },
];

function keyStatusLabel(
  envName: string,
  info: { source: string; masked?: string }
): string {
  if (info.source === 'env') return `Using ${envName} env var`;
  if (info.source === 'decision-settings') return `Reusing Decision Model key (${info.masked || '••••'})`;
  if (info.source === 'local') return `Saved locally (${info.masked || '••••'})`;
  return 'Not configured';
}

export const VoiceSettingsCard: React.FC = () => {
  const { settings, loading, refresh } = useVoiceSettings();
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [whisperCmdDraft, setWhisperCmdDraft] = useState('');
  const [whisperModelDraft, setWhisperModelDraft] = useState('');
  const [openaiKeyDraft, setOpenaiKeyDraft] = useState('');
  const [groqKeyDraft, setGroqKeyDraft] = useState('');
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('');
  const [testDraft, setTestDraft] = useState('');

  useEffect(() => {
    if (!settings) return;
    setWhisperCmdDraft(settings.localWhisperCommand || '');
    setWhisperModelDraft(settings.localWhisperModel || '');
  }, [settings]);

  const savePatch = async (
    patch: Record<string, unknown>,
    successLabel = 'Saved voice settings'
  ) => {
    setSaving(true);
    setStatusError(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/voice/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const next = (await resp.json()) as VoiceSettingsPublic;
      publishVoiceSettings(next);
      setStatusMsg(successLabel);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !settings) return null;
  if (!settings) return null;

  const activeLabel = formatProviderLabel(settings.activeProvider);
  const activeIsServerReady =
    settings.activeProvider !== 'browser' &&
    settings.availableProviders.includes(settings.activeProvider);
  const activeDotColor = activeIsServerReady
    ? 'var(--status-approved)'
    : settings.activeProvider === 'browser'
      ? 'var(--status-idle-dot)'
      : 'var(--status-edit)';

  const inputStyle: React.CSSProperties = {
    height: 30,
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-strong)',
    background: 'var(--bg-input)',
    color: 'var(--text-primary)',
    padding: '0 8px',
    fontFamily: 'var(--font-mono)',
    fontSize: 12,
    minWidth: 0,
  };

  return (
    <section
      data-testid="voice-settings-card"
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
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              Voice Dictation (Machine-Local)
            </h3>
            <span className="badge-neutral" data-testid="voice-active-provider">
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: activeDotColor,
                  flexShrink: 0,
                }}
              />
              Active: {activeLabel}
            </span>
          </div>
          <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
            Dictate notes in any feedback box (<span className="kbd">Alt+M</span>). Stored locally in{' '}
            <span className="mono">{settings.settingsPath}</span>.
          </p>
        </div>

        <button
          type="button"
          className="ghost"
          disabled={saving}
          onClick={() => void refresh(true)}
          style={{ height: 28, padding: '0 10px', fontSize: 11.5, flexShrink: 0, whiteSpace: 'nowrap' }}
        >
          Re-detect local tools
        </button>
      </div>

      {/* Host Probe Strip */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11.5 }}>
        <span className="badge-neutral">
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: settings.probe.localCli
                ? 'var(--status-approved)'
                : 'var(--status-idle-dot)',
            }}
          />
          Whisper CLI: {settings.probe.localCli || 'not found'}
        </span>
        <span className="badge-neutral">
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: settings.probe.hasFfmpeg
                ? 'var(--status-approved)'
                : 'var(--status-idle-dot)',
            }}
          />
          ffmpeg: {settings.probe.hasFfmpeg ? 'installed' : 'missing'}
        </span>
        {settings.probe.detectedModelPath && (
          <span className="badge-neutral mono" title={settings.probe.detectedModelPath}>
            Model: {settings.probe.detectedModelPath.split(/[\\/]/).pop()}
          </span>
        )}
      </div>

      {/* Provider + Language */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 12,
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>Transcription provider</span>
          <select
            data-testid="voice-provider-select"
            value={settings.provider}
            disabled={saving}
            onChange={(e) =>
              void savePatch(
                { provider: e.target.value as VoiceProviderId },
                'Updated transcription provider'
              )
            }
            style={inputStyle}
          >
            {PROVIDER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>Spoken language</span>
          <select
            data-testid="voice-language-select"
            value={settings.language}
            disabled={saving}
            onChange={(e) =>
              void savePatch({ language: e.target.value }, 'Updated voice language')
            }
            style={inputStyle}
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Local Whisper Paths */}
      {(settings.provider === 'auto' || settings.provider === 'local-whisper') && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>
              Local Whisper CLI (optional override)
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                value={whisperCmdDraft}
                onChange={(e) => setWhisperCmdDraft(e.target.value)}
                placeholder="Auto-detect (whisper-cli, faster-whisper, whisper)"
                style={{ ...inputStyle, flex: 1 }}
              />
              <button
                type="button"
                disabled={saving || whisperCmdDraft.trim() === (settings.localWhisperCommand || '')}
                onClick={() =>
                  void savePatch(
                    { localWhisperCommand: whisperCmdDraft.trim() || null },
                    'Saved local Whisper command'
                  )
                }
                style={{ height: 30, padding: '0 10px', fontSize: 12 }}
              >
                Save
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>
              GGML model path (for whisper-cli)
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                value={whisperModelDraft}
                onChange={(e) => setWhisperModelDraft(e.target.value)}
                placeholder={settings.probe.detectedModelPath || '~/.cache/whisper/ggml-base.en.bin'}
                style={{ ...inputStyle, flex: 1 }}
              />
              <button
                type="button"
                disabled={saving || whisperModelDraft.trim() === (settings.localWhisperModel || '')}
                onClick={() =>
                  void savePatch(
                    { localWhisperModel: whisperModelDraft.trim() || null },
                    'Saved Whisper model path'
                  )
                }
                style={{ height: 30, padding: '0 10px', fontSize: 12 }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Optional Cloud BYOK Keys */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {(
          [
            ['gemini', 'Gemini API key', 'GEMINI_API_KEY', geminiKeyDraft, setGeminiKeyDraft, 'geminiApiKey'],
            ['openai', 'OpenAI API key', 'OPENAI_API_KEY', openaiKeyDraft, setOpenaiKeyDraft, 'openaiApiKey'],
            ['groq', 'Groq API key', 'GROQ_API_KEY', groqKeyDraft, setGroqKeyDraft, 'groqApiKey'],
          ] as const
        ).map(([id, label, envName, draft, setDraft, patchKey]) => {
          const info = settings.keys[id];
          return (
            <div
              key={id}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(130px, 170px) minmax(0, 1fr)',
                alignItems: 'center',
                gap: 10,
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>{label}</span>
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {keyStatusLabel(envName, info)}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
                <input
                  type="password"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`Optional (${envName} used if empty)`}
                  style={{ ...inputStyle, flex: 1 }}
                />
                <button
                  type="button"
                  disabled={saving || !draft.trim()}
                  onClick={async () => {
                    await savePatch({ [patchKey]: draft.trim() }, `Saved ${label} (0600)`);
                    setDraft('');
                  }}
                  style={{ height: 30, padding: '0 10px', fontSize: 11.5, flexShrink: 0 }}
                >
                  Save
                </button>
                {info.source === 'local' && (
                  <button
                    type="button"
                    className="ghost"
                    disabled={saving}
                    onClick={() => void savePatch({ [patchKey]: null }, `Cleared local ${label}`)}
                    style={{ height: 30, padding: '0 7px', fontSize: 11.5 }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Inline Test Dictation Sandbox */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          paddingTop: 6,
          borderTop: '1px solid var(--border-subtle)',
        }}
      >
        <VoiceInputButton
          testId="voice-settings-test-btn"
          onTranscript={(spoken) => setTestDraft((prev) => appendTranscript(prev, spoken))}
        />
        <input
          type="text"
          data-testid="voice-settings-test-input"
          value={testDraft}
          onChange={(e) => setTestDraft(e.target.value)}
          placeholder="Click Dictate to test your microphone & transcription backend…"
          style={{ ...inputStyle, flex: 1, fontFamily: 'var(--font-sans)' }}
        />
        {testDraft && (
          <button
            type="button"
            className="ghost"
            onClick={() => setTestDraft('')}
            style={{ height: 28, padding: '0 8px', fontSize: 11 }}
          >
            Clear
          </button>
        )}
      </div>

      {(statusMsg || statusError) && (
        <div
          style={{
            fontSize: 12,
            color: statusError ? 'var(--status-redo)' : 'var(--status-approved)',
          }}
        >
          {statusError || statusMsg}
        </div>
      )}
    </section>
  );
};
