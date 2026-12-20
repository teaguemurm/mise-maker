import React, { useState } from 'react';
import { AgentFixBanner } from '../design/AgentFixBanner.tsx';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import type { GeneralFeedbackNote, LevelPin, ReviewLedger, ReviewStatus, SimpleReviewEntry } from '../shared/types.ts';

export interface SceneMapOption {
  key: string;
  label: string;
  kindBadge: string;
  reVerifyCount?: number;
  forAgentCount?: number;
}

export interface SceneMapMatchInfo {
  key: string;
  label: string;
  aliases: string[];
  objectLabels?: Record<string, string>;
}

export interface SceneReviewAlert {
  uid: string;
  kind: 'pin' | 'entity' | 'level_note';
  bucket: 're-verify' | 'agent';
  status: ReviewStatus | 'open';
  mapKey: string | null;
  mapLabel: string | null;
  target: string;
  title: string;
  kindTag: string;
  preview: string;
  pin?: LevelPin;
  generalNote?: GeneralFeedbackNote;
  entityKey?: string;
  entityKind?: string;
  entityId?: string;
}

export interface CompiledSceneReviews {
  alerts: SceneReviewAlert[];
  countsByMapKey: Record<string, { reVerify: number; forAgent: number; total: number }>;
  reVerifyCount: number;
  forAgentCount: number;
}

function classifyEntityEntry(entry: SimpleReviewEntry | undefined): 're-verify' | 'agent' | null {
  if (!entry) return null;
  if (entry.status === 're-review') return 're-verify';
  if (entry.status === 'edit' || entry.status === 'redo') return 'agent';
  if (entry.status !== 'approved' && entry.status !== 'deferred' && entry.note?.trim()) return 'agent';
  return null;
}

function normalizeMapAlias(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^data\//, '')
    .toLowerCase();
}

function matchMapInfo(
  rawRef: string | undefined,
  maps: SceneMapMatchInfo[]
): SceneMapMatchInfo | null {
  const ref = String(rawRef || '').trim();
  if (!ref) return null;
  const norm = normalizeMapAlias(ref);
  for (const m of maps) {
    for (const a of m.aliases) {
      const na = normalizeMapAlias(a);
      if (na && (na === norm || ref === a)) return m;
    }
  }
  return null;
}

/**
 * Compiles every active World & Scene review notification (`level_pins`,
 * `level_entity_reviews`, and level-scoped `general_notes`) with exact 1:1 parity
 * to `compileReviewInbox` (`tabId === 'levels'`), mapped to its owning scene/map.
 */
export function compileSceneReviewAlerts(
  ledger: ReviewLedger,
  maps: SceneMapMatchInfo[],
  activeMapKey?: string
): CompiledSceneReviews {
  const alerts: SceneReviewAlert[] = [];
  const countsByMapKey: Record<string, { reVerify: number; forAgent: number; total: number }> = {};

  const bumpMap = (mapKey: string | null, bucket: 're-verify' | 'agent') => {
    if (!mapKey) return;
    const cur = countsByMapKey[mapKey] || { reVerify: 0, forAgent: 0, total: 0 };
    if (bucket === 're-verify') cur.reVerify += 1;
    else cur.forAgent += 1;
    cur.total += 1;
    countsByMapKey[mapKey] = cur;
  };

  // 1. Open Level Spatial Pins
  for (const pin of ledger.level_pins || []) {
    if (!pin || pin.status !== 'open') continue;
    const hasFix = Boolean(pin.agent_fix?.summary);
    const bucket: 're-verify' | 'agent' = hasFix ? 're-verify' : 'agent';
    const matched = matchMapInfo(pin.level, maps);
    bumpMap(matched?.key ?? null, bucket);
    const coordStr =
      typeof pin.z === 'number'
        ? `(${pin.x}, ${pin.y}, ${pin.z})`
        : pin.room_id && !pin.room_id.startsWith('pt_')
          ? pin.room_id
          : `(${pin.x}, ${pin.y})`;
    const title = pin.note?.trim()
      ? pin.note.trim().split(/\r?\n/)[0].slice(0, 56)
      : `${pin.category} pin · ${coordStr}`;
    const preview = hasFix
      ? pin.agent_fix?.summary || 'Agent addressed pin — ready to verify'
      : pin.note?.trim() || `${pin.category} @ ${coordStr}`;
    alerts.push({
      uid: `pin:${pin.id}`,
      kind: 'pin',
      bucket,
      status: hasFix ? 're-review' : 'open',
      mapKey: matched?.key ?? null,
      mapLabel: matched?.label ?? (pin.level || null),
      target: `pin::${pin.id}`,
      title,
      kindTag: `Pin · ${pin.category}`,
      preview,
      pin,
    });
  }

  // 2. Level Entity Reviews
  for (const [key, entry] of Object.entries(ledger.level_entity_reviews || {})) {
    const bucket = classifyEntityEntry(entry);
    if (!bucket) continue;
    const parts = key.split('::');
    const levelPrefix = parts[0] || key;
    const entityKind = parts.length >= 3 ? parts[1] : undefined;
    const entityId = parts.length >= 3 ? parts.slice(2).join('::') : parts.length === 2 ? parts[1] : key;
    const matched = matchMapInfo(levelPrefix, maps);
    bumpMap(matched?.key ?? null, bucket);
    const friendlyLabel = matched?.objectLabels?.[entityId] || entityId;
    const preview =
      bucket === 're-verify'
        ? entry.agent_fix?.summary || entry.note?.trim() || 'Ready to verify'
        : entry.note?.trim() || `Marked ${entry.status}`;
    alerts.push({
      uid: `entity:${key}`,
      kind: 'entity',
      bucket,
      status: entry.status,
      mapKey: matched?.key ?? null,
      mapLabel: matched?.label ?? (levelPrefix !== key ? levelPrefix : null),
      target: entityKind ? `${entityKind}::${entityId}` : entityId,
      title: friendlyLabel,
      kindTag: entityKind ? `Object · ${entityKind}` : 'Object',
      preview,
      entityKey: key,
      entityKind,
      entityId,
    });
  }

  // 3. Level-Scoped General Notes / Agent Deliveries
  for (const gnote of ledger.general_notes || []) {
    if (!gnote || gnote.status === 'approved' || gnote.scope !== 'level') continue;
    const isReVerify = gnote.status === 're-review' || Boolean(gnote.agent_fix?.summary);
    const bucket: 're-verify' | 'agent' = isReVerify ? 're-verify' : 'agent';
    const matched = matchMapInfo(gnote.level_id, maps);
    bumpMap(matched?.key ?? null, bucket);
    const firstLine = String(gnote.note || '').split(/\r?\n/)[0].trim();
    const title = firstLine ? (firstLine.length > 56 ? `${firstLine.slice(0, 55)}…` : firstLine) : 'Level note';
    const preview = isReVerify
      ? gnote.agent_fix?.summary || firstLine || 'Ready to verify'
      : firstLine || `${gnote.category || 'Level'} note`;
    alerts.push({
      uid: `level_note:${gnote.id}`,
      kind: 'level_note',
      bucket,
      status: isReVerify ? 're-review' : 'open',
      mapKey: matched?.key ?? null,
      mapLabel: matched?.label ?? (gnote.level_id || null),
      target: `note::${gnote.id}`,
      title,
      kindTag: gnote.source === 'agent' ? 'Delivery' : gnote.category || 'Level Note',
      preview,
      generalNote: gnote,
    });
  }

  // Sort: Ready to Verify first, then active scene items first, then stable
  alerts.sort((a, b) => {
    if (a.bucket !== b.bucket) return a.bucket === 're-verify' ? -1 : 1;
    const aActive = activeMapKey && a.mapKey === activeMapKey ? 0 : 1;
    const bActive = activeMapKey && b.mapKey === activeMapKey ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return 0;
  });

  const reVerifyCount = alerts.filter((a) => a.bucket === 're-verify').length;
  const forAgentCount = alerts.length - reVerifyCount;

  return { alerts, countsByMapKey, reVerifyCount, forAgentCount };
}

export interface SceneMapSwitcherProps {
  allMapOptions: SceneMapOption[];
  activeMapKey: string;
  onSelectMapKey: (key: string) => void;
}

export const SceneMapSwitcher: React.FC<SceneMapSwitcherProps> = ({
  allMapOptions,
  activeMapKey,
  onSelectMapKey,
}) => (
  <div>
    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
      Scenes &amp; Maps ({allMapOptions.length})
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {allMapOptions.map((opt) => {
        const reVerify = opt.reVerifyCount ?? 0;
        const forAgent = opt.forAgentCount ?? 0;
        return (
          <button
            key={opt.key}
            type="button"
            data-testid={`scene-map-opt-${opt.key}`}
            className={opt.key === activeMapKey ? 'active' : 'ghost'}
            onClick={() => onSelectMapKey(opt.key)}
            style={{ justifyContent: 'space-between', textAlign: 'left', fontSize: 12, gap: 6 }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>
              {opt.label}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              {reVerify > 0 && (
                <span
                  data-testid={`scene-map-reverify-${opt.key}`}
                  title={`${reVerify} item${reVerify === 1 ? '' : 's'} ready to verify in ${opt.label}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: 999,
                    background: 'var(--accent-cyan-soft)',
                    border: '1px solid var(--accent-cyan-border)',
                    color: 'var(--accent-cyan)',
                    lineHeight: 1.3,
                  }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--accent-cyan)' }} />
                  {reVerify}
                </span>
              )}
              {forAgent > 0 && (
                <span
                  data-testid={`scene-map-open-${opt.key}`}
                  title={`${forAgent} open feedback item${forAgent === 1 ? '' : 's'} in ${opt.label}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: 999,
                    background: 'var(--accent-soft)',
                    border: '1px solid var(--accent-border)',
                    color: 'var(--accent-text)',
                    lineHeight: 1.3,
                  }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--status-edit)' }} />
                  {forAgent}
                </span>
              )}
              <span className="pill pill-unreviewed" style={{ fontSize: 9.5, padding: '2px 6px' }}>
                {opt.kindBadge}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  </div>
);

export interface SceneReviewQueueStripProps {
  alerts: SceneReviewAlert[];
  activeMapKey: string;
  selectedAlertUid?: string | null;
  onSelectAlert: (alert: SceneReviewAlert) => void;
}

export const SceneReviewQueueStrip: React.FC<SceneReviewQueueStripProps> = ({
  alerts,
  activeMapKey,
  selectedAlertUid,
  onSelectAlert,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  if (alerts.length === 0) return null;

  const reVerifyCount = alerts.filter((a) => a.bucket === 're-verify').length;
  const forAgentCount = alerts.length - reVerifyCount;
  const hasReVerify = reVerifyCount > 0;

  return (
    <div
      data-testid="scene-review-queue-strip"
      style={{
        borderRadius: 'var(--radius-sm)',
        border: `1px solid ${hasReVerify ? 'var(--accent-cyan-border)' : 'var(--accent-border)'}`,
        background: hasReVerify ? 'var(--accent-cyan-soft)' : 'var(--accent-soft)',
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <button
        type="button"
        className="ghost"
        data-testid="scene-review-queue-toggle"
        onClick={() => setCollapsed((v) => !v)}
        style={{
          width: '100%',
          justifyContent: 'space-between',
          padding: '6px 8px',
          borderRadius: 0,
          fontSize: 11,
          fontWeight: 600,
          gap: 6,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: hasReVerify ? 'var(--accent-cyan)' : 'var(--status-edit)',
              flexShrink: 0,
            }}
          />
          <span style={{ color: hasReVerify ? 'var(--accent-cyan)' : 'var(--accent-text)', whiteSpace: 'nowrap' }}>
            {reVerifyCount > 0 && forAgentCount > 0
              ? `${reVerifyCount} to verify · ${forAgentCount} open`
              : reVerifyCount > 0
                ? `${reVerifyCount} to verify`
                : `${forAgentCount} open feedback`}
          </span>
        </span>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{collapsed ? '▸' : '▾'}</span>
      </button>

      {!collapsed && (
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            maxHeight: 154,
            overflowY: 'auto',
          }}
        >
          {alerts.map((alert) => {
            const isReVerify = alert.bucket === 're-verify';
            const isOtherScene = Boolean(alert.mapKey && alert.mapKey !== activeMapKey);
            const isSel = selectedAlertUid === alert.uid;
            return (
              <button
                key={alert.uid}
                type="button"
                data-testid={`scene-review-alert-${alert.uid}`}
                className={isSel ? 'active' : 'ghost'}
                onClick={() => onSelectAlert(alert)}
                title={`Jump to ${alert.title}${alert.mapLabel ? ` (${alert.mapLabel})` : ''}`}
                style={{
                  width: '100%',
                  borderRadius: 0,
                  padding: '6px 8px',
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  gap: 2,
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minWidth: 0 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: isReVerify
                          ? 'var(--accent-cyan)'
                          : alert.status === 'redo'
                            ? 'var(--status-redo)'
                            : 'var(--status-edit)',
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {alert.title}
                    </span>
                  </span>
                  <span
                    className={`pill ${isReVerify ? 'pill-re-review' : alert.status === 'redo' ? 'pill-redo' : 'pill-edit'}`}
                    style={{ fontSize: 9, padding: '1px 5px', flexShrink: 0 }}
                  >
                    {isReVerify ? 'verify' : alert.kind === 'pin' ? 'pin' : alert.status}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 10.5,
                    color: 'var(--text-secondary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {alert.preview}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10, color: 'var(--text-muted)' }}>
                  <span>{alert.kindTag}</span>
                  {alert.mapLabel && (
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        color: isOtherScene ? 'var(--accent-text)' : 'var(--text-muted)',
                      }}
                    >
                      {isOtherScene ? `${alert.mapLabel} ↗` : alert.mapLabel}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export interface SceneLevelNoteInspectorProps {
  note: GeneralFeedbackNote;
  sceneLabel?: string | null;
  ledgerApi: ReviewLedgerApi;
  onClose: () => void;
}

/**
 * Right-inspector card shown when the user clicks a level-scoped `general_notes`
 * notification from the World & Scene review strip so they can verify, approve, or
 * send it back without leaving World & Scene.
 */
export const SceneLevelNoteInspector: React.FC<SceneLevelNoteInspectorProps> = ({
  note,
  sceneLabel,
  ledgerApi,
  onClose,
}) => {
  const isReVerify = note.status === 're-review' || Boolean(note.agent_fix?.summary);
  const firstLine = String(note.note || '').split(/\r?\n/)[0].trim();

  return (
    <div
      data-testid={`scene-level-note-inspector-${note.id}`}
      style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
            <span className={`pill ${isReVerify ? 'pill-re-review' : 'pill-edit'}`} style={{ fontSize: 10 }}>
              {isReVerify ? 'Ready to Verify' : 'Open for Agent'}
            </span>
            <span className="pill pill-unreviewed" style={{ fontSize: 10 }}>
              {note.source === 'agent' ? 'Agent Delivery' : note.category || 'Level Note'}
            </span>
          </div>
          <strong style={{ fontSize: 13, display: 'block', lineHeight: 1.35 }}>
            {firstLine || 'Level Note'}
          </strong>
          {(sceneLabel || note.level_id) && (
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
              Scene: {sceneLabel || note.level_id}
            </div>
          )}
        </div>
        <button type="button" className="ghost" onClick={onClose} style={{ fontSize: 11, padding: '2px 7px', flexShrink: 0 }}>
          Back
        </button>
      </div>

      <AgentFixBanner
        status={isReVerify ? 're-review' : note.status}
        agentFix={note.agent_fix}
        isAgentDelivery={note.source === 'agent'}
        onApprove={() => {
          void ledgerApi.saveGeneralNote({ id: note.id, status: 'approved' }).then((saved) => {
            if (saved) onClose();
          });
        }}
        onReopen={() => {
          void ledgerApi.saveGeneralNote({ id: note.id, status: 'open' });
        }}
      />

      <div
        style={{
          padding: '10px 12px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
          fontSize: 12,
          color: 'var(--text-primary)',
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
        }}
      >
        {note.note || 'No additional note text.'}
      </div>

      {!isReVerify && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="primary"
            style={{ fontSize: 11.5 }}
            onClick={() => {
              void ledgerApi.saveGeneralNote({ id: note.id, status: 'approved' }).then((saved) => {
                if (saved) onClose();
              });
            }}
          >
            Mark Approved
          </button>
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 11.5, color: 'var(--status-redo)' }}
            onClick={() => {
              void ledgerApi.removeGeneralNote(note.id).then(() => onClose());
            }}
          >
            Dismiss Note
          </button>
        </div>
      )}
    </div>
  );
};
