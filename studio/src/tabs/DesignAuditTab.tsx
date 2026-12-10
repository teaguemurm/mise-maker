import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import {
  buildDesignAuditPrompt,
  buildDraftGddPrompt,
  buildStarterGddMarkdown,
  buildSyncGddPrompt,
  DESIGN_EVALUATION_CAVEAT,
  MDA_FUN_NOTE,
  MDA_KINDS_OF_FUN,
} from '../shared/designDefaults.ts';
import type {
  DesignAuditCategoryStatus,
  DesignAuditDecision,
  DesignAuditSuggestion,
  DesignRubric,
  DesignRubricCategory,
  DesignWorkspacePayload,
} from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

type SubView = 'audit' | 'gdd' | 'rubric';
type DecisionFilter = 'all' | DesignAuditDecision;

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }
}

function statusPillClass(status: DesignAuditCategoryStatus): string {
  if (status === 'strong') return 'pill pill-approved';
  if (status === 'attention') return 'pill pill-redo';
  if (status === 'opportunity') return 'pill pill-edit';
  return 'pill pill-deferred';
}

function decisionPillClass(decision: DesignAuditDecision): string {
  if (decision === 'accepted') return 'pill pill-approved';
  if (decision === 'parked') return 'pill pill-re-review';
  if (decision === 'dismissed') return 'pill pill-deferred';
  return 'pill pill-unreviewed';
}

function priorityPillClass(priority: DesignAuditSuggestion['priority']): string {
  if (priority === 'high') return 'pill pill-redo';
  if (priority === 'medium') return 'pill pill-edit';
  return 'pill pill-unreviewed';
}

function renderInlineMarkdown(line: string): React.ReactNode {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|_[^_]+_)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="mono"
          style={{
            background: 'rgba(255, 255, 255, 0.06)',
            padding: '1px 5px',
            borderRadius: 4,
            fontSize: '0.92em',
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (
      ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) &&
      part.length > 2
    ) {
      return (
        <em key={idx} style={{ color: 'var(--text-secondary)' }}>
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const SimpleMarkdownPreview: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.split(/\r?\n/);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, lineHeight: 1.55, maxWidth: 820 }}>
      {lines.map((raw, idx) => {
        const cleaned = raw.replace(/\s*<!--\s*parked:[^>]+-->\s*$/g, '');
        const trimmed = cleaned.trim();
        if (!trimmed) return <div key={idx} style={{ height: 4 }} />;
        if (trimmed.startsWith('### ')) {
          return (
            <h3 key={idx} style={{ margin: '10px 0 2px', fontSize: 13.5, color: 'var(--text-primary)' }}>
              {renderInlineMarkdown(trimmed.slice(4))}
            </h3>
          );
        }
        if (trimmed.startsWith('## ')) {
          return (
            <h2
              key={idx}
              style={{
                margin: '14px 0 4px',
                paddingBottom: 4,
                borderBottom: '1px solid var(--border-subtle)',
                fontSize: 15,
                color: 'var(--accent)',
              }}
            >
              {renderInlineMarkdown(trimmed.slice(3))}
            </h2>
          );
        }
        if (trimmed.startsWith('# ')) {
          return (
            <h1 key={idx} style={{ margin: '4px 0 6px', fontSize: 18, color: 'var(--text-primary)' }}>
              {renderInlineMarkdown(trimmed.slice(2))}
            </h1>
          );
        }
        if (trimmed.startsWith('> ')) {
          return (
            <blockquote
              key={idx}
              style={{
                margin: '4px 0',
                padding: '7px 11px',
                borderLeft: '3px solid var(--accent)',
                background: 'rgba(240, 136, 62, 0.07)',
                borderRadius: '0 var(--radius-sm) var(--radius-sm) 0',
                color: 'var(--text-secondary)',
                fontSize: 12.5,
              }}
            >
              {renderInlineMarkdown(trimmed.slice(2))}
            </blockquote>
          );
        }
        const listMatch = trimmed.match(/^([-*]|\d+\.)\s+(.*)$/);
        if (listMatch) {
          return (
            <div key={idx} style={{ display: 'flex', gap: 8, paddingLeft: 6, fontSize: 12.5 }}>
              <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>{listMatch[1] === '-' || listMatch[1] === '*' ? '•' : listMatch[1]}</span>
              <span>{renderInlineMarkdown(listMatch[2])}</span>
            </div>
          );
        }
        return (
          <p key={idx} style={{ margin: 0, fontSize: 12.5, color: 'var(--text-primary)' }}>
            {renderInlineMarkdown(trimmed)}
          </p>
        );
      })}
    </div>
  );
};

export const DesignAuditTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  toolRoot,
}) => {
  const [workspace, setWorkspace] = useState<DesignWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subView, setSubView] = useState<SubView>('audit');
  const [statusMsg, setStatusMsg] = useState('');

  // Audit view state
  const [promptScopeCategory, setPromptScopeCategory] = useState<string>('all');
  const [filterCategoryId, setFilterCategoryId] = useState<string>('all');
  const [decisionFilter, setDecisionFilter] = useState<DecisionFilter>('all');
  const ctxMenu = useContextMenu();
  const [selectedSuggestionId, setSelectedSuggestionId] = useState<string | null>(null);
  const [draftChange, setDraftChange] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [triageSaving, setTriageSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // GDD view state
  const [gddDraft, setGddDraft] = useState('');
  const [gddDirty, setGddDirty] = useState(false);
  const [gddPreview, setGddPreview] = useState(false);
  const [gddSaving, setGddSaving] = useState(false);
  const [mdaRefOpen, setMdaRefOpen] = useState(false);
  const gddDirtyRef = useRef(false);
  gddDirtyRef.current = gddDirty;

  // Rubric view state
  const [rubricDraft, setRubricDraft] = useState<DesignRubric | null>(null);
  const [rubricDirty, setRubricDirty] = useState(false);
  const [rubricSaving, setRubricSaving] = useState(false);
  const [selectedRubricCatId, setSelectedRubricCatId] = useState<string | null>(null);
  const rubricDirtyRef = useRef(false);
  rubricDirtyRef.current = rubricDirty;

  const flashCopied = (key: string, msg?: string) => {
    setCopiedKey(key);
    if (msg) setStatusMsg(msg);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const fetchWorkspace = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/design');
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as DesignWorkspacePayload;
      setWorkspace(data);
      if (!gddDirtyRef.current) {
        setGddDraft(data.gdd.content);
      }
      if (!rubricDirtyRef.current) {
        setRubricDraft(data.rubric);
        setSelectedRubricCatId((prev) =>
          prev && data.rubric.categories.some((c) => c.id === prev)
            ? prev
            : data.rubric.categories[0]?.id || null
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!opts.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchWorkspace();
  }, [fetchWorkspace]);

  // Live reload when coding agent writes docs/design_audit.json or updates docs/GAME_DESIGN.md
  useEffect(() => {
    const es = new EventSource('/api/design/events');
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as { type?: string };
        if (parsed.type === 'changed' || parsed.type === 'rebound') {
          void fetchWorkspace({ silent: true });
        }
      } catch {
        // ignore keepalive/malformed event
      }
    };
    return () => es.close();
  }, [fetchWorkspace]);

  const audit = workspace?.audit ?? null;
  const gdd = workspace?.gdd ?? null;
  const activeRubric = rubricDraft ?? workspace?.rubric ?? null;

  const filteredSuggestions = useMemo(() => {
    const list = audit?.suggestions || [];
    return list.filter((s) => {
      if (filterCategoryId !== 'all' && s.category_id !== filterCategoryId) return false;
      if (decisionFilter !== 'all' && s.decision !== decisionFilter) return false;
      return true;
    });
  }, [audit, filterCategoryId, decisionFilter]);

  useEffect(() => {
    if (filteredSuggestions.length === 0) {
      setSelectedSuggestionId(null);
      return;
    }
    setSelectedSuggestionId((prev) =>
      prev && filteredSuggestions.some((s) => s.id === prev) ? prev : filteredSuggestions[0].id
    );
  }, [filteredSuggestions]);

  const selectedSuggestion = useMemo(
    () => (audit?.suggestions || []).find((s) => s.id === selectedSuggestionId) || null,
    [audit, selectedSuggestionId]
  );

  useEffect(() => {
    if (!selectedSuggestion) {
      setDraftChange('');
      setDraftNote('');
      return;
    }
    setDraftChange(selectedSuggestion.edited_change ?? selectedSuggestion.proposed_change);
    setDraftNote(selectedSuggestion.developer_note ?? '');
  }, [selectedSuggestion]);

  const suggestionCounts = useMemo(() => {
    const list = audit?.suggestions || [];
    return {
      total: list.length,
      pending: list.filter((s) => s.decision === 'pending').length,
      accepted: list.filter((s) => s.decision === 'accepted').length,
      parked: list.filter((s) => s.decision === 'parked').length,
      dismissed: list.filter((s) => s.decision === 'dismissed').length,
    };
  }, [audit]);

  const handleCopyAuditPrompt = async (scopeOverride?: string) => {
    if (!workspace || !activeRubric) return;
    const scope = scopeOverride ?? promptScopeCategory;
    const prompt = buildDesignAuditPrompt({
      title: config.title,
      genre: config.genre,
      dataDir: config.dataDir,
      assetsDir: config.assetsDir,
      capturesDir: config.capturesDir,
      gddExists: workspace.gdd.exists,
      driftCommits: workspace.gdd.driftCommits,
      rubric: activeRubric,
      selectedCategoryId: scope === 'all' ? null : scope,
      previousAudit: workspace.audit,
      toolRoot,
    });
    const ok = await copyText(prompt);
    if (ok) {
      flashCopied(
        'audit-prompt',
        'Copied Design Audit Prompt — paste into your coding agent to write docs/design_audit.json.'
      );
    }
  };

  const handleCopyDraftGddPrompt = async () => {
    const prompt = buildDraftGddPrompt({
      title: config.title,
      genre: config.genre,
      dataDir: config.dataDir,
      assetsDir: config.assetsDir,
    });
    if (await copyText(prompt)) {
      flashCopied('draft-gdd', 'Copied Draft GDD Prompt for your coding agent.');
    }
  };

  const handleCopySyncGddPrompt = async () => {
    const prompt = buildSyncGddPrompt({
      title: config.title,
      driftCommits: gdd?.driftCommits ?? null,
    });
    if (await copyText(prompt)) {
      flashCopied('sync-gdd', 'Copied GDD Sync Prompt for your coding agent.');
    }
  };

  const handleCreateStarterGdd = async () => {
    const starter = buildStarterGddMarkdown(config.title, config.genre);
    setGddSaving(true);
    setStatusMsg('');
    try {
      const resp = await fetch('/api/design/gdd', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: starter }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { gdd: DesignWorkspacePayload['gdd'] };
      setWorkspace((prev) => (prev ? { ...prev, gdd: data.gdd } : prev));
      setGddDraft(data.gdd.content);
      setGddDirty(false);
      setGddPreview(false);
      setStatusMsg('Created starter docs/GAME_DESIGN.md');
    } catch (err) {
      setStatusMsg(`Failed to create GDD: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGddSaving(false);
    }
  };

  const handleSaveGdd = useCallback(async () => {
    setGddSaving(true);
    setStatusMsg('');
    try {
      const resp = await fetch('/api/design/gdd', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: gddDraft }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { gdd: DesignWorkspacePayload['gdd'] };
      setWorkspace((prev) => (prev ? { ...prev, gdd: data.gdd } : prev));
      setGddDraft(data.gdd.content);
      setGddDirty(false);
      setStatusMsg('Saved docs/GAME_DESIGN.md');
    } catch (err) {
      setStatusMsg(`Failed to save GDD: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGddSaving(false);
    }
  }, [gddDraft]);

  // Cmd/Ctrl+S save shortcut while editing GDD
  useEffect(() => {
    if (subView !== 'gdd') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (gddDirty && !gddSaving) {
          void handleSaveGdd();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [subView, gddDirty, gddSaving, handleSaveGdd]);

  const handleTriage = async (decision: DesignAuditDecision, overrideSug?: DesignAuditSuggestion) => {
    const target = overrideSug || selectedSuggestion;
    if (!target) return;
    setTriageSaving(true);
    setStatusMsg('');
    try {
      const isCurrent = target.id === selectedSuggestion?.id;
      const trimmedEdit = isCurrent ? draftChange.trim() : (target.edited_change || '').trim();
      const editedValue =
        trimmedEdit && trimmedEdit !== target.proposed_change.trim()
          ? trimmedEdit
          : undefined;
      const resp = await fetch('/api/design/audit/suggestion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: target.id,
          decision,
          edited_change: editedValue ?? '',
          developer_note: isCurrent ? draftNote : target.developer_note || '',
        }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as {
        audit: DesignWorkspacePayload['audit'];
        gdd: DesignWorkspacePayload['gdd'];
        parkedToGdd?: boolean;
      };
      setWorkspace((prev) =>
        prev
          ? { ...prev, audit: data.audit, gdd: data.gdd }
          : prev
      );
      if (!gddDirtyRef.current && data.gdd) {
        setGddDraft(data.gdd.content);
      }
      await ledgerApi.refresh();
      if (decision === 'accepted') {
        setStatusMsg('Queued into Review Queue (docs/review_ledger.json → Copy Review Prompt).');
      } else if (decision === 'parked') {
        setStatusMsg(
          data.parkedToGdd
            ? 'Parked in docs/GAME_DESIGN.md → Parking Lot.'
            : 'Marked as parked (already in Parking Lot).'
        );
      } else if (decision === 'dismissed') {
        setStatusMsg('Dismissed — future Audit Prompts will respect this choice.');
      } else {
        setStatusMsg('Reset suggestion to pending.');
      }
    } catch (err) {
      setStatusMsg(`Triage failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTriageSaving(false);
    }
  };

  // Rubric editing helpers
  const mutateRubric = (fn: (prev: DesignRubric) => DesignRubric) => {
    setRubricDraft((prev) => {
      const base = prev ?? workspace?.rubric;
      if (!base) return prev;
      return fn(base);
    });
    setRubricDirty(true);
  };

  const updateRubricCategory = (catId: string, patch: Partial<DesignRubricCategory>) => {
    mutateRubric((prev) => ({
      ...prev,
      categories: prev.categories.map((c) => (c.id === catId ? { ...c, ...patch } : c)),
    }));
  };

  const handleAddRubricCategory = () => {
    const newId = `custom-${Date.now().toString(36).slice(-4)}`;
    const newCat: DesignRubricCategory = {
      id: newId,
      name: 'Custom Design Lens',
      description: 'Tailored evaluation lens specific to this game’s unique mechanics or vision.',
      enabled: true,
      builtIn: false,
      criteria: ['Describe what makes this aspect of your game succeed or fail.'],
    };
    mutateRubric((prev) => ({
      ...prev,
      categories: [...prev.categories, newCat],
    }));
    setSelectedRubricCatId(newId);
  };

  const handleDeleteRubricCategory = (catId: string) => {
    if (!activeRubric || activeRubric.categories.length <= 1) return;
    const remaining = activeRubric.categories.filter((c) => c.id !== catId);
    mutateRubric((prev) => ({
      ...prev,
      categories: prev.categories.filter((c) => c.id !== catId),
    }));
    setSelectedRubricCatId(remaining[0]?.id || null);
  };

  const handleSaveRubric = async () => {
    if (!rubricDraft) return;
    setRubricSaving(true);
    setStatusMsg('');
    try {
      const resp = await fetch('/api/design/rubric', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rubricDraft),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { rubric: DesignRubric };
      setWorkspace((prev) => (prev ? { ...prev, rubric: data.rubric, rubricExistsOnDisk: true } : prev));
      setRubricDraft(data.rubric);
      setRubricDirty(false);
      setStatusMsg('Saved docs/design_rubric.json');
    } catch (err) {
      setStatusMsg(`Failed to save rubric: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRubricSaving(false);
    }
  };

  const handleResetRubric = async () => {
    setRubricSaving(true);
    setStatusMsg('');
    try {
      const resp = await fetch('/api/design/rubric/reset', { method: 'POST' });
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { rubric: DesignRubric };
      setWorkspace((prev) => (prev ? { ...prev, rubric: data.rubric, rubricExistsOnDisk: true } : prev));
      setRubricDraft(data.rubric);
      setRubricDirty(false);
      setSelectedRubricCatId(data.rubric.categories[0]?.id || null);
      setStatusMsg('Reset docs/design_rubric.json to universal defaults.');
    } catch (err) {
      setStatusMsg(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRubricSaving(false);
    }
  };

  const selectedRubricCategory = useMemo(
    () => activeRubric?.categories.find((c) => c.id === selectedRubricCatId) || null,
    [activeRubric, selectedRubricCatId]
  );

  const caveatBanner = (
    <div
      role="note"
      style={{
        padding: '9px 14px',
        borderBottom: '1px solid rgba(240, 136, 62, 0.25)',
        background: 'rgba(240, 136, 62, 0.06)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
        <span
          style={{
            color: 'var(--accent)',
            fontSize: 13,
            fontWeight: 700,
            flexShrink: 0,
          }}
          aria-hidden="true"
        >
          ✦
        </span>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
          <strong style={{ color: 'var(--text-primary)' }}>Advisory Assistant:</strong>{' '}
          {DESIGN_EVALUATION_CAVEAT}
        </span>
      </div>
      {statusMsg && (
        <span
          style={{
            fontSize: 11.5,
            color: 'var(--accent-cyan)',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {statusMsg}
        </span>
      )}
    </div>
  );

  if (loading && !workspace) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {caveatBanner}
        <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading Design Audit workspace…</div>
      </div>
    );
  }

  if (error && !workspace) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {caveatBanner}
        <div style={{ padding: 24, color: 'var(--status-redo)' }}>
          Failed to load Design Audit workspace: {error}
        </div>
      </div>
    );
  }

  const enabledRubricCategories = (activeRubric?.categories || []).filter((c) => c.enabled);

  const leftPane = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 12, gap: 12 }}>
      {/* Sub-view switcher */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
        {(
          [
            { id: 'audit', label: 'Audit', count: suggestionCounts.pending },
            { id: 'gdd', label: 'GDD', count: gdd?.driftCommits && gdd.driftCommits > 0 ? gdd.driftCommits : 0 },
            { id: 'rubric', label: 'Rubric', count: 0 },
          ] as Array<{ id: SubView; label: string; count: number }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            className={subView === item.id ? 'active' : ''}
            onClick={() => setSubView(item.id)}
            style={{ justifyContent: 'center', padding: '6px 4px', fontSize: 12 }}
          >
            <span>{item.label}</span>
            {item.count > 0 && (
              <span className="pill pill-edit" style={{ padding: '0 5px', fontSize: 9.5 }}>
                {item.count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* LEFT RAIL: AUDIT MODE */}
      {subView === 'audit' && (
        <>
          <div
            style={{
              padding: 10,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>
              Run Self-Analysis in Your Agent
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Audit Scope</span>
              <select
                value={promptScopeCategory}
                onChange={(e) => setPromptScopeCategory(e.target.value)}
                style={{ fontSize: 11.5 }}
              >
                <option value="all">
                  All Enabled Categories ({enabledRubricCategories.length})
                </option>
                {enabledRubricCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="primary"
              disabled={enabledRubricCategories.length === 0}
              onClick={() => void handleCopyAuditPrompt()}
              style={{ justifyContent: 'center' }}
            >
              {copiedKey === 'audit-prompt' ? 'Copied Audit Prompt!' : 'Copy Audit Prompt'}
            </button>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              Paste into Claude Code, Cursor, Codex, or Antigravity. When it writes{' '}
              <span className="mono">docs/design_audit.json</span>, results appear here automatically.
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', fontWeight: 600, padding: '2px 4px' }}>
              Categories
            </div>
            <button
              type="button"
              className={filterCategoryId === 'all' ? 'active' : 'ghost'}
              onClick={() => setFilterCategoryId('all')}
              style={{ justifyContent: 'space-between', padding: '7px 8px', textAlign: 'left' }}
            >
              <span style={{ fontSize: 12 }}>All Categories</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {suggestionCounts.total}
              </span>
            </button>

            {(audit?.categories || []).map((cat) => {
              const catSugCount = (audit?.suggestions || []).filter((s) => s.category_id === cat.category_id).length;
              return (
                <button
                  key={cat.category_id}
                  type="button"
                  className={filterCategoryId === cat.category_id ? 'active' : 'ghost'}
                  onClick={() => setFilterCategoryId(cat.category_id)}
                  style={{
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    gap: 4,
                    padding: '7px 8px',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cat.category_name}
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {catSugCount}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className={statusPillClass(cat.status)}>{cat.status.replace('_', ' ')}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 8,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11,
              color: 'var(--text-muted)',
            }}
          >
            <span>
              GDD: {gdd?.exists ? 'Present' : 'Missing'}
              {gdd?.driftCommits && gdd.driftCommits > 0 ? ` · ${gdd.driftCommits} drift` : ''}
            </span>
            <button
              type="button"
              className="ghost"
              onClick={() => void fetchWorkspace()}
              style={{ fontSize: 11, padding: '2px 6px' }}
            >
              Refresh
            </button>
          </div>
        </>
      )}

      {/* LEFT RAIL: GDD MODE */}
      {subView === 'gdd' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <div
            style={{
              padding: 10,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>docs/GAME_DESIGN.md</span>
              <span className={`pill ${gdd?.exists ? 'pill-approved' : 'pill-edit'}`}>
                {gdd?.exists ? 'Active' : 'Missing'}
              </span>
            </div>
            {gdd?.driftCommits !== null && gdd?.driftCommits !== undefined && gdd.driftCommits > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--status-edit)', lineHeight: 1.4 }}>
                {gdd.driftCommits} non-doc commit{gdd.driftCommits === 1 ? '' : 's'} since last GDD update.
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {!gdd?.exists && (
                <button
                  type="button"
                  className="primary"
                  disabled={gddSaving}
                  onClick={() => void handleCreateStarterGdd()}
                  style={{ justifyContent: 'center' }}
                >
                  Create Starter Template
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleCopyDraftGddPrompt()}
                style={{ justifyContent: 'center' }}
              >
                {copiedKey === 'draft-gdd' ? 'Copied Draft Prompt!' : 'Copy Draft GDD Prompt'}
              </button>
              {gdd?.exists && gdd.driftCommits && gdd.driftCommits > 0 && (
                <button
                  type="button"
                  onClick={() => void handleCopySyncGddPrompt()}
                  style={{ justifyContent: 'center' }}
                >
                  {copiedKey === 'sync-gdd' ? 'Copied Sync Prompt!' : 'Copy Sync GDD Prompt'}
                </button>
              )}
            </div>
          </div>

          {gdd && gdd.headings.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', fontWeight: 600 }}>
                Document Outline
              </div>
              {gdd.headings.map((h, i) => (
                <div
                  key={`${h}-${i}`}
                  style={{
                    fontSize: 11.5,
                    color: 'var(--text-secondary)',
                    padding: '2px 4px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {h}
                </div>
              ))}
            </div>
          )}

          {/* Optional MDA 8 Kinds of Fun Reference */}
          <div
            style={{
              marginTop: 'auto',
              padding: 10,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <button
              type="button"
              className="ghost"
              onClick={() => setMdaRefOpen((v) => !v)}
              style={{ padding: 0, justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-primary)' }}
            >
              <strong>Kinds of Fun (Optional Vocabulary)</strong>
              <span>{mdaRefOpen ? '▾' : '▸'}</span>
            </button>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              {MDA_FUN_NOTE}
            </div>
            {mdaRefOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
                {MDA_KINDS_OF_FUN.map((k) => (
                  <div key={k.name} style={{ fontSize: 11, lineHeight: 1.35, color: 'var(--text-secondary)' }}>
                    <strong style={{ color: 'var(--text-primary)' }}>{k.name}:</strong> {k.summary}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* LEFT RAIL: RUBRIC MODE */}
      {subView === 'rubric' && activeRubric && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', fontWeight: 600 }}>
              Audit Categories ({activeRubric.categories.filter((c) => c.enabled).length}/{activeRubric.categories.length})
            </span>
            <button
              type="button"
              onClick={handleAddRubricCategory}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              + Add
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, overflowY: 'auto' }}>
            {activeRubric.categories.map((cat) => {
              const selected = cat.id === selectedRubricCatId;
              return (
                <div
                  key={cat.id}
                  onClick={() => setSelectedRubricCatId(cat.id)}
                  style={{
                    padding: '7px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    border: `1px solid ${selected ? 'rgba(240, 136, 62, 0.5)' : 'var(--border-subtle)'}`,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    opacity: cat.enabled ? 1 : 0.55,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={cat.enabled}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateRubricCategory(cat.id, { enabled: e.target.checked })}
                    title="Enable/disable category in Audit Prompts"
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cat.name}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {cat.criteria.length} criteria{cat.builtIn ? ' · default' : ' · custom'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
            <button
              type="button"
              className="primary"
              disabled={rubricSaving || !rubricDirty}
              onClick={() => void handleSaveRubric()}
              style={{ justifyContent: 'center' }}
            >
              {rubricSaving ? 'Saving…' : rubricDirty ? 'Save Rubric *' : 'Rubric Saved'}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={rubricSaving}
              onClick={() => void handleResetRubric()}
              style={{ justifyContent: 'center', fontSize: 11.5 }}
            >
              Reset to Universal Defaults
            </button>
            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              {activeRubric.attribution}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  // CENTER PANE
  const centerPane = (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {subView === 'audit' && !audit && (
        <div
          style={{
            margin: 'auto',
            maxWidth: 560,
            padding: 24,
            borderRadius: 'var(--radius-lg)',
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div>
            <strong style={{ fontSize: 16 }}>Design Self-Analysis for {config.title}</strong>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.5 }}>
              Run structured, vision-aligned design evaluations using your own coding agent. No API key is needed inside Director’s Console.
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}>
            <div style={{ padding: '8px 10px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)' }}>
              <strong style={{ color: 'var(--text-primary)' }}>1. Anchor your vision:</strong> Keep a concise{' '}
              <span className="mono">docs/GAME_DESIGN.md</span> describing what players should feel and your current milestone focus.
            </div>
            <div style={{ padding: '8px 10px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)' }}>
              <strong style={{ color: 'var(--text-primary)' }}>2. Tailor your rubric:</strong> Edit, disable, or add game-specific criteria in the{' '}
              <strong>Rubric</strong> view whenever you like.
            </div>
            <div style={{ padding: '8px 10px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)' }}>
              <strong style={{ color: 'var(--text-primary)' }}>3. Audit &amp; insert into harness:</strong> Paste the Audit Prompt into your agent to generate{' '}
              <span className="mono">docs/design_audit.json</span>, then edit and accept only the changes you want queued into{' '}
              <strong>Copy Review Prompt</strong>.
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="primary"
              onClick={() => void handleCopyAuditPrompt('all')}
            >
              {copiedKey === 'audit-prompt' ? 'Copied Audit Prompt!' : 'Copy Audit Prompt'}
            </button>
            <button type="button" onClick={() => setSubView('gdd')}>
              {gdd?.exists ? 'Open GAME_DESIGN.md' : 'Create / Draft GAME_DESIGN.md'}
            </button>
            <button type="button" className="ghost" onClick={() => setSubView('rubric')}>
              Customize Rubric →
            </button>
          </div>
        </div>
      )}

      {subView === 'audit' && audit && (
        <>
          {/* Audit Summary Header */}
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontSize: 14.5 }}>Latest Design Audit</strong>
                <span className={`pill ${audit.gdd_checked ? 'pill-approved' : 'pill-edit'}`}>
                  {audit.gdd_checked ? 'GDD Checked' : 'No GDD Checked'}
                </span>
              </div>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {new Date(audit.generated_at).toLocaleString()}
              </span>
            </div>
            {audit.summary && (
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {audit.summary}
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
              <span>{suggestionCounts.pending} pending</span>
              <span>·</span>
              <span style={{ color: 'var(--status-approved)' }}>{suggestionCounts.accepted} queued for harness</span>
              <span>·</span>
              <span style={{ color: 'var(--status-rereview)' }}>{suggestionCounts.parked} parked</span>
              <span>·</span>
              <span>{suggestionCounts.dismissed} dismissed</span>
            </div>
          </div>

          {/* Category Assessments */}
          {audit.categories
            .filter((c) => filterCategoryId === 'all' || c.category_id === filterCategoryId)
            .map((cat) => (
              <div
                key={cat.category_id}
                style={{
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>{cat.category_name}</strong>
                  <span className={statusPillClass(cat.status)}>{cat.status.replace('_', ' ')}</span>
                </div>
                {cat.summary && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    {cat.summary}
                  </div>
                )}
                {cat.strengths.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--status-approved)', textTransform: 'uppercase' }}>
                      Working Well
                    </span>
                    {cat.strengths.map((s, i) => (
                      <div key={i} style={{ fontSize: 11.5, color: 'var(--text-secondary)', paddingLeft: 8 }}>
                        • {s}
                      </div>
                    ))}
                  </div>
                )}
                {cat.observations.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                      Observations
                    </span>
                    {cat.observations.map((o, i) => (
                      <div key={i} style={{ fontSize: 11.5, color: 'var(--text-secondary)', paddingLeft: 8 }}>
                        • {o}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}

          {/* Suggested Changes List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <strong style={{ fontSize: 13.5 }}>
                Suggested Changes ({filteredSuggestions.length})
              </strong>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {(['all', 'pending', 'accepted', 'parked', 'dismissed'] as DecisionFilter[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={decisionFilter === f ? 'active' : 'ghost'}
                    onClick={() => setDecisionFilter(f)}
                    style={{ fontSize: 11, padding: '3px 8px', textTransform: 'capitalize' }}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {filteredSuggestions.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '12px 2px' }}>
                No suggestions match the current filter.
              </div>
            ) : (
              filteredSuggestions.map((sug) => {
                const selected = sug.id === selectedSuggestionId;
                return (
                  <div
                    key={sug.id}
                    onClick={() => setSelectedSuggestionId(sug.id)}
                    onContextMenu={(e) => {
                      setSelectedSuggestionId(sug.id);
                      ctxMenu.openMenu(
                        e,
                        [
                          {
                            id: 'accept',
                            label: 'Accept (Queue for Agent)',
                            checked: sug.decision === 'accepted',
                            onSelect: () => handleTriage('accepted', sug),
                          },
                          {
                            id: 'park',
                            label: 'Park in GDD Parking Lot',
                            checked: sug.decision === 'parked',
                            onSelect: () => handleTriage('parked', sug),
                          },
                          {
                            id: 'dismiss',
                            label: 'Dismiss (Intentional Choice)',
                            checked: sug.decision === 'dismissed',
                            onSelect: () => handleTriage('dismissed', sug),
                          },
                          {
                            id: 'pending',
                            label: 'Reset to Pending',
                            disabled: sug.decision === 'pending',
                            separatorBefore: true,
                            onSelect: () => handleTriage('pending', sug),
                          },
                          ...(sug.affected_files.length > 0
                            ? [
                                {
                                  id: 'copy-files',
                                  label: 'Copy Affected Files',
                                  separatorBefore: true,
                                  onSelect: () => void copyClipboardText(sug.affected_files.join(', ')),
                                },
                              ]
                            : []),
                        ],
                        sug.title
                      );
                    }}
                    style={{
                      padding: '11px 13px',
                      borderRadius: 'var(--radius-md)',
                      background: selected ? 'var(--accent-soft)' : 'var(--bg-panel)',
                      border: `1px solid ${selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)'}`,
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{sug.title}</strong>
                      <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                        <span className={priorityPillClass(sug.priority)}>{sug.priority}</span>
                        <span className={decisionPillClass(sug.decision)}>{sug.decision}</span>
                      </div>
                    </div>
                    {sug.target_feeling && (
                      <div style={{ fontSize: 11.5, color: 'var(--accent-cyan)' }}>
                        Target feeling: {sug.target_feeling}
                      </div>
                    )}
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                      {sug.edited_change?.trim() || sug.proposed_change}
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 11, color: 'var(--text-muted)' }}>
                      <span className="mono">{sug.category_id}</span>
                      {sug.edited_change?.trim() && <span>· tailored by you</span>}
                      {sug.affected_files.length > 0 && (
                        <span>· {sug.affected_files.slice(0, 3).join(', ')}</span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* CENTER PANE: GDD VIEW */}
      {subView === 'gdd' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <strong style={{ fontSize: 14.5 }}>Living Game Design Document</strong>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Shared anchor for both Director’s Console and your coding agent (<span className="mono">docs/GAME_DESIGN.md</span>).
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button
                type="button"
                className={!gddPreview ? 'active' : 'ghost'}
                onClick={() => setGddPreview(false)}
                style={{ fontSize: 11.5 }}
              >
                Edit
              </button>
              <button
                type="button"
                className={gddPreview ? 'active' : 'ghost'}
                onClick={() => setGddPreview(true)}
                style={{ fontSize: 11.5 }}
              >
                Preview
              </button>
              <button
                type="button"
                className="primary"
                disabled={gddSaving || !gddDirty}
                onClick={() => void handleSaveGdd()}
              >
                {gddSaving ? 'Saving…' : gddDirty ? 'Save GDD *' : 'Saved'}
              </button>
            </div>
          </div>

          {!gdd?.exists && !gddDraft.trim() ? (
            <div
              style={{
                margin: 'auto',
                maxWidth: 520,
                padding: 22,
                borderRadius: 'var(--radius-lg)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <strong style={{ fontSize: 15 }}>No docs/GAME_DESIGN.md yet</strong>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Start from our lightweight Target-Feeling &amp; Pillars template, or copy a prompt so your coding agent inspects the repo and drafts an initial version for you to refine.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="primary" onClick={() => void handleCreateStarterGdd()}>
                  Create Starter Template
                </button>
                <button type="button" onClick={() => void handleCopyDraftGddPrompt()}>
                  {copiedKey === 'draft-gdd' ? 'Copied Draft Prompt!' : 'Copy Draft GDD Prompt'}
                </button>
              </div>
            </div>
          ) : gddPreview ? (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: 18,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <SimpleMarkdownPreview content={gddDraft} />
            </div>
          ) : (
            <textarea
              className="mono"
              value={gddDraft}
              onChange={(e) => {
                setGddDraft(e.target.value);
                setGddDirty(true);
              }}
              placeholder="Write your concise living Game Design Document here…"
              style={{
                flex: 1,
                minHeight: 340,
                width: '100%',
                resize: 'none',
                padding: 14,
                lineHeight: 1.55,
                fontSize: 12.5,
              }}
            />
          )}
        </div>
      )}

      {/* CENTER PANE: RUBRIC EDITOR */}
      {subView === 'rubric' && selectedRubricCategory && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 780 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <strong style={{ fontSize: 15 }}>Edit Category: {selectedRubricCategory.name}</strong>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Saved per-project in <span className="mono">docs/design_rubric.json</span>. Tailor criteria freely to match your game.
              </div>
            </div>
            {activeRubric && activeRubric.categories.length > 1 && (
              <button
                type="button"
                className="ghost"
                onClick={() => handleDeleteRubricCategory(selectedRubricCategory.id)}
                style={{ color: 'var(--status-redo)', fontSize: 11.5 }}
              >
                Delete Category
              </button>
            )}
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>Category Name</span>
            <input
              type="text"
              value={selectedRubricCategory.name}
              onChange={(e) => updateRubricCategory(selectedRubricCategory.id, { name: e.target.value })}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>Description</span>
            <textarea
              rows={2}
              value={selectedRubricCategory.description}
              onChange={(e) => updateRubricCategory(selectedRubricCategory.id, { description: e.target.value })}
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
                Evaluation Criteria ({selectedRubricCategory.criteria.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  updateRubricCategory(selectedRubricCategory.id, {
                    criteria: [...selectedRubricCategory.criteria, ''],
                  })
                }
                style={{ fontSize: 11.5, padding: '3px 9px' }}
              >
                + Add Criterion
              </button>
            </div>

            {selectedRubricCategory.criteria.map((criterion, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                <textarea
                  rows={2}
                  value={criterion}
                  onChange={(e) => {
                    const next = [...selectedRubricCategory.criteria];
                    next[idx] = e.target.value;
                    updateRubricCategory(selectedRubricCategory.id, { criteria: next });
                  }}
                  placeholder="Describe a concrete design question or heuristic…"
                  style={{ flex: 1, fontSize: 12, lineHeight: 1.45 }}
                />
                <button
                  type="button"
                  className="ghost"
                  title="Remove criterion"
                  onClick={() => {
                    const next = selectedRubricCategory.criteria.filter((_, i) => i !== idx);
                    updateRubricCategory(selectedRubricCategory.id, { criteria: next });
                  }}
                  style={{ color: 'var(--text-muted)', padding: '5px 7px' }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  // RIGHT INSPECTOR (Shown in Audit mode when an audit report exists)
  const rightPane =
    subView === 'audit' && audit ? (
      <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!selectedSuggestion ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)', paddingTop: 12 }}>
            Select a suggested change to inspect, tailor, queue into the harness, park, or dismiss.
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className={decisionPillClass(selectedSuggestion.decision)}>
                  {selectedSuggestion.decision}
                </span>
                <span className={priorityPillClass(selectedSuggestion.priority)}>
                  {selectedSuggestion.priority} priority
                </span>
                <span className="pill pill-unreviewed mono">{selectedSuggestion.category_id}</span>
              </div>
              <strong style={{ fontSize: 14, lineHeight: 1.35 }}>{selectedSuggestion.title}</strong>
            </div>

            {selectedSuggestion.target_feeling && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--accent-cyan)', textTransform: 'uppercase' }}>
                  Target Feeling
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-primary)', marginTop: 2, lineHeight: 1.4 }}>
                  {selectedSuggestion.target_feeling}
                </div>
              </div>
            )}

            {selectedSuggestion.root_problem && (
              <div>
                <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                  Root Problem
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3, lineHeight: 1.45 }}>
                  {selectedSuggestion.root_problem}
                </div>
              </div>
            )}

            {selectedSuggestion.affected_files.length > 0 && (
              <div>
                <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 4 }}>
                  Affected Files
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {selectedSuggestion.affected_files.map((f) => (
                    <span
                      key={f}
                      className="mono"
                      style={{
                        fontSize: 11,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {f}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {selectedSuggestion.gdd_update && (
              <div>
                <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                  Suggested GDD Update
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3, lineHeight: 1.45 }}>
                  {selectedSuggestion.gdd_update}
                </div>
              </div>
            )}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                Tailored Change for Harness (Editable)
              </span>
              <textarea
                rows={4}
                value={draftChange}
                onChange={(e) => setDraftChange(e.target.value)}
                style={{ fontSize: 12, lineHeight: 1.45 }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                Your Note / Rationale (Optional)
              </span>
              <textarea
                rows={2}
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                placeholder="Context for your agent — or why you dismissed this so future audits respect it…"
                style={{ fontSize: 12, lineHeight: 1.45 }}
              />
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
              <button
                type="button"
                className="primary"
                disabled={triageSaving}
                onClick={() => void handleTriage('accepted')}
                style={{ justifyContent: 'center' }}
              >
                {selectedSuggestion.decision === 'accepted'
                  ? 'Update Queued Change'
                  : 'Accept & Queue for Harness'}
              </button>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <button
                  type="button"
                  disabled={triageSaving}
                  onClick={() => void handleTriage('parked')}
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Park in GDD
                </button>
                <button
                  type="button"
                  disabled={triageSaving}
                  onClick={() => void handleTriage('dismissed')}
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Dismiss
                </button>
              </div>
              {selectedSuggestion.decision !== 'pending' && (
                <button
                  type="button"
                  className="ghost"
                  disabled={triageSaving}
                  onClick={() => void handleTriage('pending')}
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Reset to Pending
                </button>
              )}
            </div>
          </>
        )}
      </div>
    ) : undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}>
      {caveatBanner}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={280} rightWidth={340} />
      </div>
      <ContextMenu {...ctxMenu.menuProps} />
    </div>
  );
};
