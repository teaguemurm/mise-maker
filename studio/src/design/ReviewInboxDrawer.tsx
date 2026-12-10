import React, { useState } from 'react';
import { useHotkeys } from './useHotkeys.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

export interface ReviewInboxDrawerProps {
  open: boolean;
  onClose: () => void;
  ledgerApi: ReviewLedgerApi;
  onJumpToTab: (tabId: string) => void;
}

export const ReviewInboxDrawer: React.FC<ReviewInboxDrawerProps> = ({
  open,
  onClose,
  ledgerApi,
  onJumpToTab,
}) => {
  const [copied, setCopied] = useState(false);

  useHotkeys({ Escape: onClose }, open);
  if (!open) return null;

  const { ledger, items } = ledgerApi;
  const queuedAssets = items.filter((i) => i.status === 'redo' || i.status === 'edit' || i.status === 're-review');
  const queuedAnims = Object.entries(ledger.animation_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const openPins = (ledger.level_pins || []).filter((p) => p.status === 'open');
  const queuedEntities = Object.entries(ledger.level_entity_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedCombat = Object.entries(ledger.combat_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedData = Object.entries(ledger.data_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedDesign = Object.entries(ledger.design_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedSims = Object.entries(ledger.simulation_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedNarrative = Object.entries(ledger.narrative_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedPerf = Object.entries(ledger.perf_reviews || {}).filter(
    ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim()
  );
  const queuedCaptures = Object.entries(ledger.capture_reviews || {}).filter(([, rev]) => {
    const openAnns = (rev.annotations || []).filter((a) => a.status === 'open');
    return openAnns.length > 0 || rev.status === 'redo' || rev.status === 'edit' || rev.note.trim();
  });

  const handleCopy = async () => {
    const md = ledgerApi.buildReviewPromptMarkdown();
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = md;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const totalCount =
    queuedAssets.length +
    queuedData.length +
    queuedDesign.length +
    queuedSims.length +
    queuedNarrative.length +
    queuedPerf.length +
    queuedAnims.length +
    openPins.length +
    queuedEntities.length +
    queuedCombat.length +
    queuedCaptures.length;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 85,
        background: 'rgba(5, 7, 10, 0.52)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 420,
          maxWidth: '94vw',
          height: '100%',
          background: 'var(--bg-panel)',
          borderLeft: '1px solid var(--border-strong)',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '-18px 0 48px rgba(0, 0, 0, 0.55)',
        }}
      >
        <div
          style={{
            padding: '14px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <strong style={{ fontSize: 14 }}>Review Queue</strong>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              {totalCount === 0
                ? 'All caught up — no open items queued'
                : `${totalCount} item${totalCount === 1 ? '' : 's'} queued for the next pass`}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="primary" onClick={() => void handleCopy()}>
              {copied ? 'Copied!' : 'Copy for Agent'}
            </button>
            <button className="ghost" onClick={onClose} title="Close (Esc)">
              ✕
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* General Game Notes */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
              General Game Notes
            </span>
            <textarea
              rows={3}
              value={ledger.general_feedback || ''}
              onChange={(e) => void ledgerApi.setGeneralFeedback(e.target.value)}
              placeholder="High-level playtest thoughts, feel, pacing, or ideas across the whole game…"
            />
          </label>

          {/* Queued Sections */}
          {queuedAssets.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Assets ({queuedAssets.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('assets');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedAssets.map((it) => (
                <div
                  key={it.key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 500 }}>{it.key}</span>
                    <span className={`pill pill-${it.status}`}>{it.status}</span>
                  </div>
                  {it.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{it.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedData.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Tuning &amp; Data ({queuedData.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('tuning');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedData.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11.5 }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedDesign.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Design Audit ({queuedDesign.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('design');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedDesign.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11.5 }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedSims.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Simulations ({queuedSims.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('simulations');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedSims.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedNarrative.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Narrative ({queuedNarrative.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('narrative');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedNarrative.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedPerf.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Performance ({queuedPerf.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('performance');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedPerf.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedAnims.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Animation ({queuedAnims.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('sprites');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedAnims.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 12 }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {(openPins.length > 0 || queuedEntities.length > 0) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  World ({openPins.length} pins · {queuedEntities.length} objects)
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('levels');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {openPins.map((p) => (
                <div
                  key={p.id}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ fontSize: 12 }}>
                    Pin in <strong>{p.room_id}</strong> ({p.category})
                  </div>
                  {p.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{p.note}</div>}
                </div>
              ))}
              {queuedEntities.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 12 }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedCombat.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Combat ({queuedCombat.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('combat');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedCombat.map(([key, v]) => (
                <div
                  key={key}
                  style={{
                    padding: '7px 9px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 12 }}>{key}</span>
                    <span className={`pill pill-${v.status}`}>{v.status}</span>
                  </div>
                  {v.note && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>{v.note}</div>}
                </div>
              ))}
            </div>
          )}

          {queuedCaptures.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Playtest Captures ({queuedCaptures.length})
                </span>
                <button
                  className="ghost"
                  style={{ fontSize: 11, padding: '2px 6px' }}
                  onClick={() => {
                    onJumpToTab('captures');
                    onClose();
                  }}
                >
                  Open →
                </button>
              </div>
              {queuedCaptures.map(([rel, rev]) => {
                const openAnns = (rev.annotations || []).filter((a) => a.status === 'open');
                return (
                  <div
                    key={rel}
                    style={{
                      padding: '7px 9px',
                      background: 'var(--bg-elevated)',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 500 }}>{rel}</span>
                      <span className={`pill pill-${rev.status}`}>
                        {openAnns.length > 0 ? `${openAnns.length} crop${openAnns.length === 1 ? '' : 's'}` : rev.status}
                      </span>
                    </div>
                    {rev.note && (
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                        {rev.note}
                      </div>
                    )}
                    {openAnns.map((ann) => (
                      <div
                        key={ann.id}
                        style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}
                      >
                        <strong style={{ color: 'var(--accent)' }}>{ann.label}</strong> [{ann.category}]:{' '}
                        {ann.note || '(no comment)'}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {/* Console Tool Feedback */}
          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 14,
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>
              Console UI Feedback (optional)
            </span>
            <textarea
              rows={2}
              value={ledger.tool_feedback || ''}
              onChange={(e) => void ledgerApi.setToolFeedback(e.target.value)}
              placeholder="Suggestions to improve the studio interface itself…"
            />
          </label>
        </div>
      </div>
    </div>
  );
};
