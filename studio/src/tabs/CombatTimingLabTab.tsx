import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import type {
  AttackStepDef,
  EnemiesFile,
  EnemyDef,
  ReviewStatus,
  TuningFileDocument,
  TuningFileSummary,
  WeaponsFile,
} from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

type LabMode = 'combat' | 'feel';
type CombatSelection = { kind: 'weapon' } | { kind: 'enemy'; enemyId: string };

interface FeelFileEntry {
  rel: string;
  data: Record<string, unknown>;
}

const FEEL_FILE_RE = /(movement|physics|player|locomotion|controls|character|feel)/i;
const FEEL_KEY_SET = new Set([
  'move_speed',
  'max_speed',
  'run_speed',
  'speed',
  'accel',
  'acceleration',
  'decel',
  'deceleration',
  'friction',
  'gravity',
  'jump_velocity',
  'jump_speed',
  'jump_height',
  'fall_gravity_multiplier',
  'fall_multiplier',
  'coyote_ms',
  'coyote_frames',
  'jump_buffer_ms',
  'jump_buffer_frames',
  'dash_speed',
  'dash_distance',
  'dash_duration_ms',
  'dash_cooldown_ms',
  'air_control',
]);

const FEEL_TAGS = ['floaty', 'stiff', 'coyote-short', 'buffer-tight', 'dash-laggy', 'accel-slow', 'too-fast'];

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function readNum(obj: Record<string, unknown>, keys: string[], fallback: number): number {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return fallback;
}

function humanize(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isRangedOrAbility(attack: AttackStepDef): boolean {
  return (
    attack.kind === 'ranged' ||
    attack.kind === 'ability' ||
    typeof attack.projectile_speed === 'number' ||
    typeof attack.spread_deg === 'number' ||
    typeof attack.pellet_count === 'number' ||
    typeof attack.aoe_radius === 'number'
  );
}

export const CombatTimingLabTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  toolRoot,
  onSelectTab,
}) => {
  const ctxMenu = useContextMenu();
  const [mode, setMode] = useState<LabMode>('combat');
  const [weaponsFile, setWeaponsFile] = useState<WeaponsFile>({ weapons: [] });
  const [enemiesFile, setEnemiesFile] = useState<EnemiesFile>({ enemies: [] });
  const [feelFiles, setFeelFiles] = useState<FeelFileEntry[]>([]);
  const [selectedFeelRel, setSelectedFeelRel] = useState('');
  const [feelDraft, setFeelDraft] = useState<Record<string, unknown> | null>(null);
  const [feelDirty, setFeelDirty] = useState(false);

  const [loaded, setLoaded] = useState(false);
  const [loadHint, setLoadHint] = useState<string | undefined>(undefined);
  const [combatSel, setCombatSel] = useState<CombatSelection>({ kind: 'weapon' });
  const [selectedWeaponId, setSelectedWeaponId] = useState('');
  const [selectedAttackId, setSelectedAttackId] = useState('');
  const [overlayParry, setOverlayParry] = useState(true);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const setupBundle = useMemo(
    () => buildLabSetupBundle('combat', config, toolRoot),
    [config, toolRoot]
  );

  const loadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
    };
  }, []);

  const loadAll = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;
    try {
      const [combatResp, filesResp] = await Promise.all([
        fetch('/api/data/combat', { signal }),
        fetch('/api/data/all', { signal }),
      ]);
      if (signal.aborted) return;

      let hasCombat = false;
      if (combatResp.ok) {
        const json = (await combatResp.json()) as { weapons?: WeaponsFile; enemies?: EnemiesFile; hint?: string };
        if (signal.aborted) return;
        const weapons = json.weapons || { weapons: [] };
        const enemies = json.enemies || { enemies: [] };
        setWeaponsFile(weapons);
        setEnemiesFile(enemies);
        setLoadHint(json.hint);
        hasCombat = weapons.weapons.length > 0 || enemies.enemies.length > 0;
        if (weapons.weapons.length) {
          setSelectedWeaponId((prev) => {
            if (prev && weapons.weapons.some((w) => w.id === prev)) return prev;
            setSelectedAttackId(weapons.weapons[0].attacks[0]?.id || '');
            return weapons.weapons[0].id;
          });
        } else if (enemies.enemies.length) {
          setCombatSel({ kind: 'enemy', enemyId: enemies.enemies[0].id });
        }
      }

      const discoveredFeel: FeelFileEntry[] = [];
      if (filesResp.ok) {
        const listJson = (await filesResp.json()) as { files?: TuningFileSummary[] };
        if (signal.aborted) return;
        const candidates = (listJson.files || []).filter(
          (f) => FEEL_FILE_RE.test(f.rel) && !f.rel.includes('combat/')
        );
        for (const f of candidates.slice(0, 12)) {
          if (signal.aborted) return;
          try {
            const r = await fetch(`/api/data/file?path=${encodeURIComponent(f.rel)}`, { signal });
            if (!r.ok || signal.aborted) continue;
            const doc = (await r.json()) as TuningFileDocument;
            if (signal.aborted) return;
            if (doc.mode === 'structured' && isPlainObj(doc.data)) {
              const keys = Object.keys(doc.data);
              const numericCount = keys.filter(
                (k) => typeof (doc.data as Record<string, unknown>)[k] === 'number'
              ).length;
              if (numericCount >= 2 && (keys.some((k) => FEEL_KEY_SET.has(k)) || FEEL_FILE_RE.test(f.name))) {
                discoveredFeel.push({ rel: f.rel, data: doc.data });
              }
            }
          } catch {
            if (signal.aborted) return;
            // ignore unreadable
          }
        }
      }
      if (signal.aborted) return;
      setFeelFiles(discoveredFeel);
      if (discoveredFeel.length > 0) {
        setSelectedFeelRel((prev) =>
          prev && discoveredFeel.some((f) => f.rel === prev) ? prev : discoveredFeel[0].rel
        );
      }
      if (!hasCombat && discoveredFeel.length > 0) {
        setMode('feel');
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      if (!signal.aborted) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeFeelEntry = useMemo(
    () => feelFiles.find((f) => f.rel === selectedFeelRel) || feelFiles[0] || null,
    [feelFiles, selectedFeelRel]
  );

  useEffect(() => {
    if (activeFeelEntry) {
      setFeelDraft({ ...activeFeelEntry.data });
      setFeelDirty(false);
    } else {
      setFeelDraft(null);
    }
  }, [activeFeelEntry?.rel]);

  const weapon = useMemo(
    () => weaponsFile.weapons.find((w) => w.id === selectedWeaponId) || weaponsFile.weapons[0] || null,
    [weaponsFile, selectedWeaponId]
  );

  const attack = useMemo(
    () => weapon?.attacks.find((a) => a.id === selectedAttackId) || weapon?.attacks[0] || null,
    [weapon, selectedAttackId]
  );

  const selectedEnemy: EnemyDef | null = useMemo(() => {
    if (combatSel.kind !== 'enemy') return null;
    return enemiesFile.enemies.find((e) => e.id === combatSel.enemyId) || enemiesFile.enemies[0] || null;
  }, [combatSel, enemiesFile]);

  const activeTimeline = useMemo(() => {
    if (combatSel.kind === 'enemy' && selectedEnemy) {
      return {
        windup: selectedEnemy.windup_frames,
        active: selectedEnemy.active_frames,
        recovery: selectedEnemy.recovery_frames,
        cancel: selectedEnemy.windup_frames + selectedEnemy.active_frames + selectedEnemy.recovery_frames,
      };
    }
    if (attack) {
      return {
        windup: attack.windup_frames,
        active: attack.active_frames,
        recovery: attack.recovery_frames,
        cancel: attack.cancel_from_frame,
      };
    }
    return { windup: 0, active: 0, recovery: 1, cancel: 1 };
  }, [combatSel, selectedEnemy, attack]);

  const totalFrames = Math.max(1, activeTimeline.windup + activeTimeline.active + activeTimeline.recovery);

  useEffect(() => {
    setFrame(0);
    setPlaying(false);
  }, [combatSel.kind, selectedEnemy?.id, weapon?.id, attack?.id]);

  // 60fps scrubber playback at 0.5x (30fps)
  useEffect(() => {
    if (!playing || mode !== 'combat') return;
    const id = window.setInterval(() => {
      setFrame((f) => (f + 1 >= totalFrames ? 0 : f + 1));
    }, 1000 / 30);
    return () => window.clearInterval(id);
  }, [playing, mode, totalFrames]);

  useHotkeys(
    {
      ' ': () => setPlaying((v) => !v),
      ArrowRight: () => {
        setPlaying(false);
        setFrame((f) => (f + 1) % totalFrames);
      },
      ArrowLeft: () => {
        setPlaying(false);
        setFrame((f) => (f - 1 + totalFrames) % totalFrames);
      },
    },
    mode === 'combat'
  );

  const phaseLabel = useMemo(() => {
    if (frame < activeTimeline.windup) return 'WINDUP';
    if (frame < activeTimeline.windup + activeTimeline.active) return 'ACTIVE HITBOX';
    if (combatSel.kind === 'weapon' && frame >= activeTimeline.cancel) return 'RECOVERY (CANCELABLE)';
    return 'RECOVERY (LOCKED)';
  }, [activeTimeline, combatSel.kind, frame]);

  const updateAttackField = <K extends keyof AttackStepDef>(field: K, val: AttackStepDef[K]) => {
    if (!weapon || !attack) return;
    setWeaponsFile((prev) => ({
      weapons: prev.weapons.map((w) =>
        w.id !== weapon.id
          ? w
          : {
              ...w,
              attacks: w.attacks.map((a) => (a.id !== attack.id ? a : { ...a, [field]: val })),
            }
      ),
    }));
  };

  const handleSaveWeapons = async () => {
    setSaving(true);
    setSaveMsg('');
    try {
      const resp = await fetch('/api/data/combat/weapons', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(weaponsFile),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const reloaded = await bevyApi.reloadData();
      setSaveMsg(reloaded ? 'Saved changes & reloaded live' : 'Saved changes');
    } catch (err) {
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFeel = async () => {
    if (!activeFeelEntry || !feelDraft) return;
    setSaving(true);
    setSaveMsg('');
    try {
      const resp = await fetch('/api/data/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: activeFeelEntry.rel, data: feelDraft }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      const reloaded = await bevyApi.reloadData();
      setFeelDirty(false);
      setSaveMsg(reloaded ? 'Saved feel params & reloaded live' : 'Saved movement feel params');
      await loadAll();
    } catch (err) {
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCopyPrompt = async (promptText: string) => {
    await copyPromptText(promptText);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  // Compute reach arc SVG path
  const arcPath = useMemo(() => {
    if (!attack) return '';
    const r = Math.min(115, attack.reach_px * 1.4);
    const half = ((attack.arc_degrees / 2) * Math.PI) / 180;
    const cx = 130;
    const cy = 110;
    const x1 = cx + Math.cos(-half) * r;
    const y1 = cy + Math.sin(-half) * r;
    const x2 = cx + Math.cos(half) * r;
    const y2 = cy + Math.sin(half) * r;
    const largeArc = attack.arc_degrees > 180 ? 1 : 0;
    return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
  }, [attack]);

  // Movement & Feel kinematics
  const feelKinematics = useMemo(() => {
    if (!feelDraft) return null;
    const moveSpeed = Math.max(10, readNum(feelDraft, ['move_speed', 'max_speed', 'run_speed', 'speed'], 240));
    const accel = Math.max(20, readNum(feelDraft, ['accel', 'acceleration'], moveSpeed * 7));
    const decel = Math.max(20, readNum(feelDraft, ['decel', 'deceleration', 'friction'], moveSpeed * 9));
    const gravity = Math.max(50, readNum(feelDraft, ['gravity'], 1400));
    const fallMult = Math.max(0.5, readNum(feelDraft, ['fall_gravity_multiplier', 'fall_multiplier'], 1.35));
    const explicitHeight = readNum(feelDraft, ['jump_height'], -1);
    const jumpVel =
      explicitHeight > 0
        ? Math.sqrt(2 * gravity * explicitHeight)
        : Math.max(50, readNum(feelDraft, ['jump_velocity', 'jump_speed'], 520));

    const tUp = jumpVel / gravity;
    const peakH = (jumpVel * jumpVel) / (2 * gravity);
    const tDown = Math.sqrt((2 * peakH) / (gravity * fallMult));
    const totalAir = tUp + tDown;
    const horizDist = moveSpeed * totalAir;

    const samples: Array<{ t: number; x: number; y: number }> = [];
    const steps = 40;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * totalAir;
      let y = 0;
      if (t <= tUp) {
        y = jumpVel * t - 0.5 * gravity * t * t;
      } else {
        const dt = t - tUp;
        y = Math.max(0, peakH - 0.5 * gravity * fallMult * dt * dt);
      }
      samples.push({ t, x: moveSpeed * t, y });
    }

    const coyoteMs = readNum(
      feelDraft,
      ['coyote_ms'],
      readNum(feelDraft, ['coyote_frames'], 6) * (1000 / 60)
    );
    const bufferMs = readNum(
      feelDraft,
      ['jump_buffer_ms'],
      readNum(feelDraft, ['jump_buffer_frames'], 6) * (1000 / 60)
    );
    const dashDurMs = readNum(feelDraft, ['dash_duration_ms'], 150);
    const dashCdMs = readNum(feelDraft, ['dash_cooldown_ms'], 500);
    const tAccel = moveSpeed / accel;
    const tDecel = moveSpeed / decel;

    return {
      moveSpeed,
      accel,
      decel,
      gravity,
      fallMult,
      jumpVel,
      tUp,
      tDown,
      totalAir,
      peakH,
      horizDist,
      samples,
      coyoteMs,
      bufferMs,
      dashDurMs,
      dashCdMs,
      tAccel,
      tDecel,
    };
  }, [feelDraft]);

  const hasAnyCombat = weaponsFile.weapons.length > 0 || enemiesFile.enemies.length > 0;
  const hasAnyFeel = feelFiles.length > 0;

  if (loaded && !hasAnyCombat && !hasAnyFeel) {
    return (
      <LabEmptyState
        title="Action & Feel Lab — No Combat or Movement Data Found"
        description="Scrub 60fps melee/ranged/ability attack windows, compare enemy telegraphs against player parry frames, or inspect jump arcs, coyote time, acceleration, and dash feel curves."
        expectedPath={setupBundle.expectedPath}
        contractDoc={setupBundle.contractDocRel}
        hint={loadHint}
        wiringPrompt={setupBundle.primaryPrompt}
        promptActions={setupBundle.actions}
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  // Review binding
  const reviewKey =
    mode === 'feel' && activeFeelEntry
      ? `feel::${activeFeelEntry.rel}`
      : combatSel.kind === 'enemy' && selectedEnemy
      ? `enemy::${selectedEnemy.id}`
      : weapon && attack
      ? `weapon::${weapon.id}::${attack.id}`
      : '';
  const reviewEntry = (reviewKey && ledgerApi.ledger.combat_reviews[reviewKey]) || {
    status: 'unreviewed' as ReviewStatus,
    tags: [],
    note: '',
    updated_at: '',
  };

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Mode Switcher */}
      <div style={{ display: 'flex', gap: 4 }}>
        <button
          type="button"
          className={mode === 'combat' ? 'active' : 'ghost'}
          onClick={() => setMode('combat')}
          style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
        >
          Combat ({weaponsFile.weapons.length + enemiesFile.enemies.length})
        </button>
        <button
          type="button"
          className={mode === 'feel' ? 'active' : 'ghost'}
          onClick={() => setMode('feel')}
          style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
        >
          Movement ({feelFiles.length})
        </button>
      </div>

      {mode === 'combat' ? (
        <>
          <div>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
              Weapons & Abilities
            </div>
            {weaponsFile.weapons.map((w) => (
              <div key={w.id} style={{ marginBottom: 10 }}>
                <button
                  type="button"
                  className={combatSel.kind === 'weapon' && w.id === weapon?.id ? 'active' : ''}
                  onClick={() => {
                    setCombatSel({ kind: 'weapon' });
                    setSelectedWeaponId(w.id);
                    setSelectedAttackId(w.attacks[0]?.id || '');
                  }}
                  style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4 }}
                >
                  <strong>{w.name}</strong>
                  <span className="mono" style={{ fontSize: 10 }}>
                    Parry {w.parry_window_frames}f
                  </span>
                </button>
                <div style={{ paddingLeft: 10, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {w.attacks.map((a) => {
                    const isSel = combatSel.kind === 'weapon' && w.id === weapon?.id && a.id === attack?.id;
                    const rev = ledgerApi.ledger.combat_reviews[`weapon::${w.id}::${a.id}`];
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={isSel ? 'active' : ''}
                        onClick={() => {
                          setCombatSel({ kind: 'weapon' });
                          setSelectedWeaponId(w.id);
                          setSelectedAttackId(a.id);
                        }}
                        onContextMenu={(e) => {
                          setCombatSel({ kind: 'weapon' });
                          setSelectedWeaponId(w.id);
                          setSelectedAttackId(a.id);
                          const cKey = `weapon::${w.id}::${a.id}`;
                          const curStatus = rev?.status || 'unreviewed';
                          ctxMenu.openMenu(
                            e,
                            [
                              {
                                id: 'approve',
                                label: 'Approve Attack',
                                checked: curStatus === 'approved',
                                onSelect: () => ledgerApi.setCombatVerdict({ key: cKey, status: 'approved' }),
                              },
                              {
                                id: 'edit',
                                label: 'Tweak Attack',
                                checked: curStatus === 'edit',
                                onSelect: () => ledgerApi.setCombatVerdict({ key: cKey, status: 'edit' }),
                              },
                              {
                                id: 'redo',
                                label: 'Replace Attack',
                                checked: curStatus === 'redo',
                                onSelect: () => ledgerApi.setCombatVerdict({ key: cKey, status: 'redo' }),
                              },
                              {
                                id: 'copy-id',
                                label: 'Copy Attack ID',
                                separatorBefore: true,
                                onSelect: () => void copyClipboardText(`${w.id}::${a.id}`),
                              },
                            ],
                            `${w.name} · ${a.name}`
                          );
                        }}
                        style={{ justifyContent: 'space-between', fontSize: 12 }}
                      >
                        <span>
                          {a.name}
                          {isRangedOrAbility(a) ? ' · Ranged' : ''}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                            {a.windup_frames}/{a.active_frames}/{a.recovery_frames}f
                          </span>
                          {rev && rev.status !== 'unreviewed' && (
                            <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                              {rev.status}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Selectable Enemy Attacks */}
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
              Enemy Telegraphs (Click to Scrub)
            </div>
            {enemiesFile.enemies.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>No enemies file loaded.</div>
            ) : (
              enemiesFile.enemies.map((e) => {
                const isSel = combatSel.kind === 'enemy' && selectedEnemy?.id === e.id;
                const rev = ledgerApi.ledger.combat_reviews[`enemy::${e.id}`];
                return (
                  <button
                    key={e.id}
                    type="button"
                    className={isSel ? 'active' : ''}
                    onClick={() => setCombatSel({ kind: 'enemy', enemyId: e.id })}
                    onContextMenu={(ev) => {
                      setCombatSel({ kind: 'enemy', enemyId: e.id });
                      const cKey = `enemy::${e.id}`;
                      const curStatus = rev?.status || 'unreviewed';
                      ctxMenu.openMenu(
                        ev,
                        [
                          {
                            id: 'approve',
                            label: 'Approve Enemy',
                            checked: curStatus === 'approved',
                            onSelect: () => ledgerApi.setCombatVerdict({ key: cKey, status: 'approved' }),
                          },
                          {
                            id: 'edit',
                            label: 'Tweak Enemy',
                            checked: curStatus === 'edit',
                            onSelect: () => ledgerApi.setCombatVerdict({ key: cKey, status: 'edit' }),
                          },
                          {
                            id: 'redo',
                            label: 'Replace Enemy',
                            checked: curStatus === 'redo',
                            onSelect: () => ledgerApi.setCombatVerdict({ key: cKey, status: 'redo' }),
                          },
                          {
                            id: 'copy-id',
                            label: 'Copy Enemy ID',
                            separatorBefore: true,
                            onSelect: () => void copyClipboardText(e.id),
                          },
                        ],
                        e.name
                      );
                    }}
                    style={{
                      width: '100%',
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      gap: 3,
                      padding: 8,
                      marginBottom: 6,
                      fontSize: 11,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>{e.name}</strong>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span className="mono" style={{ color: 'var(--accent)' }}>
                          {e.max_hp} HP
                        </span>
                        {rev && rev.status !== 'unreviewed' && (
                          <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                            {rev.status}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="mono" style={{ color: 'var(--text-muted)', textAlign: 'left' }}>
                      W/A/R: {e.windup_frames}/{e.active_frames}/{e.recovery_frames}f ·{' '}
                      {e.is_ranged ? 'Ranged' : `Reach ${e.attack_range}px`}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </>
      ) : (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
            Movement & Physics Files ({feelFiles.length})
          </div>
          {feelFiles.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              No <code className="mono">movement.json</code> or <code className="mono">physics.json</code> found yet.
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="primary"
                  style={{ width: '100%', justifyContent: 'center', fontSize: 11.5 }}
                  onClick={() => void handleCopyPrompt(setupBundle.actions[1]?.prompt || setupBundle.primaryPrompt)}
                >
                  {copiedPrompt ? 'Copied Prompt!' : 'Copy Movement Feel Prompt'}
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {feelFiles.map((f) => (
                <button
                  key={f.rel}
                  type="button"
                  className={f.rel === activeFeelEntry?.rel ? 'active' : 'ghost'}
                  onClick={() => setSelectedFeelRel(f.rel)}
                  style={{ justifyContent: 'space-between', textAlign: 'left', fontSize: 12 }}
                >
                  <span className="mono">{f.rel}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  // Parry overlay window range for enemy telegraph comparison
  const parryWindow = weapon?.parry_window_frames ?? 8;
  const parryStartFrame = Math.max(0, activeTimeline.windup - Math.ceil(parryWindow * 0.6));
  const parryEndFrame = Math.min(totalFrames, parryStartFrame + parryWindow);

  const centerPane =
    mode === 'feel' ? (
      !activeFeelEntry || !feelDraft || !feelKinematics ? (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 520 }}>
          <strong>No Movement & Feel Schema Detected</strong>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Expose jump/gravity/speed/dash tuning in <code className="mono">{config.dataDir}/movement.{config.dataFormat}</code> to inspect jump arcs, coyote time, acceleration ramps, and dash windows.
          </p>
          <button
            type="button"
            className="primary"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => void handleCopyPrompt(setupBundle.actions[1]?.prompt || setupBundle.primaryPrompt)}
          >
            {copiedPrompt ? 'Copied Prompt!' : 'Copy Movement & Feel Setup Prompt'}
          </button>
        </div>
      ) : (
        <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <strong style={{ fontSize: 15 }}>Movement & Feel — {activeFeelEntry.rel}</strong>
              <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                Peak {feelKinematics.peakH.toFixed(0)}px · Span {feelKinematics.horizDist.toFixed(0)}px · Air{' '}
                {(feelKinematics.totalAir * 1000).toFixed(0)}ms ({Math.round(feelKinematics.totalAir * 60)}f)
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="primary"
                disabled={!feelDirty || saving}
                onClick={() => void handleSaveFeel()}
              >
                {saving ? 'Saving…' : feelDirty ? 'Save Nudges *' : 'Saved'}
              </button>
              <button
                type="button"
                className="ghost"
                style={{ fontSize: 11.5 }}
                onClick={() => void handleCopyPrompt(setupBundle.actions[1]?.prompt || setupBundle.primaryPrompt)}
              >
                {copiedPrompt ? 'Copied!' : 'Setup Prompt'}
              </button>
            </div>
          </div>

          {saveMsg && (
            <div
              style={{
                fontSize: 12,
                color: /fail|error/i.test(saveMsg) ? 'var(--status-redo)' : 'var(--status-approved)',
              }}
            >
              {saveMsg}
            </div>
          )}

          {/* Jump Arc & Velocity Curves */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
            {/* Jump Parabola */}
            <div
              style={{
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                Jump Arc Parabola (Rise {(feelKinematics.tUp * 1000).toFixed(0)}ms / Fall{' '}
                {(feelKinematics.tDown * 1000).toFixed(0)}ms)
              </div>
              <svg viewBox="0 0 360 170" style={{ width: '100%', height: 170, background: '#0b0d12', borderRadius: 5 }}>
                {/* Ground line */}
                <line x1={24} y1={146} x2={342} y2={146} stroke="#2a3242" strokeWidth={1.5} />
                {(() => {
                  const maxX = Math.max(10, feelKinematics.horizDist);
                  const maxY = Math.max(10, feelKinematics.peakH);
                  const sx = (x: number) => 28 + (x / maxX) * 304;
                  const sy = (y: number) => 146 - (y / maxY) * 116;
                  const pts = feelKinematics.samples
                    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}`)
                    .join(' ');
                  const apexX = sx(feelKinematics.moveSpeed * feelKinematics.tUp);
                  const apexY = sy(feelKinematics.peakH);
                  return (
                    <>
                      <line x1={apexX} y1={apexY} x2={apexX} y2={146} stroke="rgba(227,179,65,0.45)" strokeDasharray="3 3" />
                      <path d={pts} fill="none" stroke="var(--accent)" strokeWidth={2.5} />
                      <circle cx={apexX} cy={apexY} r={4.5} fill="var(--accent)" />
                      <text x={apexX + 6} y={apexY + 3} fill="var(--accent-text)" fontSize={10} fontFamily="var(--font-mono)">
                        {feelKinematics.peakH.toFixed(0)}px
                      </text>
                      <text x={332} y={160} textAnchor="end" fill="var(--text-tertiary)" fontSize={10} fontFamily="var(--font-mono)">
                        {feelKinematics.horizDist.toFixed(0)}px span
                      </text>
                    </>
                  );
                })()}
              </svg>
            </div>

            {/* Acceleration / Stop Curve + Forgiveness Strip */}
            <div
              style={{
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600 }}>
                Acceleration & Stop Ramp ({(feelKinematics.tAccel * 1000).toFixed(0)}ms up /{' '}
                {(feelKinematics.tDecel * 1000).toFixed(0)}ms stop)
              </div>
              <svg viewBox="0 0 360 110" style={{ width: '100%', height: 110, background: '#0b0d12', borderRadius: 5 }}>
                <line x1={24} y1={90} x2={342} y2={90} stroke="#2a3242" />
                {(() => {
                  const hold = 0.25;
                  const totalT = Math.max(0.1, feelKinematics.tAccel + hold + feelKinematics.tDecel);
                  const sx = (t: number) => 28 + (t / totalT) * 304;
                  const p1 = `${sx(0).toFixed(1)},90`;
                  const p2 = `${sx(feelKinematics.tAccel).toFixed(1)},22`;
                  const p3 = `${sx(feelKinematics.tAccel + hold).toFixed(1)},22`;
                  const p4 = `${sx(totalT).toFixed(1)},90`;
                  return (
                    <>
                      <polyline points={`${p1} ${p2} ${p3} ${p4}`} fill="none" stroke="var(--status-approved)" strokeWidth={2.5} />
                      <text x={30} y={18} fill="var(--text-tertiary)" fontSize={10} fontFamily="var(--font-mono)">
                        top {feelKinematics.moveSpeed.toFixed(0)}px/s
                      </text>
                    </>
                  );
                })()}
              </svg>
              <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, fontSize: 11 }}>
                <div style={{ padding: '5px 8px', background: 'var(--bg-elevated)', borderRadius: 4 }}>
                  Coyote: <strong>{feelKinematics.coyoteMs.toFixed(0)}ms</strong> ({(feelKinematics.coyoteMs / 16.67).toFixed(1)}f)
                </div>
                <div style={{ padding: '5px 8px', background: 'var(--bg-elevated)', borderRadius: 4 }}>
                  Jump Buffer: <strong>{feelKinematics.bufferMs.toFixed(0)}ms</strong> ({(feelKinematics.bufferMs / 16.67).toFixed(1)}f)
                </div>
                <div style={{ padding: '5px 8px', background: 'var(--bg-elevated)', borderRadius: 4 }}>
                  Dash Dur: <strong>{feelKinematics.dashDurMs.toFixed(0)}ms</strong>
                </div>
                <div style={{ padding: '5px 8px', background: 'var(--bg-elevated)', borderRadius: 4 }}>
                  Dash CD: <strong>{feelKinematics.dashCdMs.toFixed(0)}ms</strong>
                </div>
              </div>
            </div>
          </div>

          {/* Tasteful Numeric Feel Tuners */}
          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
              gap: 10,
            }}
          >
            {Object.entries(feelDraft)
              .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
              .map(([key, val]) => (
                <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
                  <span style={{ color: 'var(--text-secondary)' }}>{humanize(key)}</span>
                  <input
                    type="number"
                    step={Math.abs(val as number) < 5 ? 0.05 : 10}
                    value={val as number}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      if (!Number.isFinite(next)) return;
                      setFeelDraft((prev) => (prev ? { ...prev, [key]: next } : prev));
                      setFeelDirty(true);
                    }}
                  />
                </label>
              ))}
          </div>
        </div>
      )
    ) : combatSel.kind === 'enemy' && selectedEnemy ? (
      <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <strong style={{ fontSize: 16 }}>Enemy Telegraph — {selectedEnemy.name}</strong>
            <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 2 }}>
              {selectedEnemy.max_hp} HP · {selectedEnemy.damage} dmg ·{' '}
              {selectedEnemy.is_ranged ? 'Ranged' : `${selectedEnemy.attack_range}px reach`} · Move {selectedEnemy.move_speed}px/s
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={overlayParry}
                onChange={(e) => setOverlayParry(e.target.checked)}
              />
              <span>Overlay Player Parry ({parryWindow}f)</span>
            </label>
            <button type="button" className="primary" onClick={() => setPlaying((v) => !v)}>
              {playing ? 'Pause' : 'Play 0.5×'} <span className="kbd">Space</span>
            </button>
          </div>
        </div>

        {/* Enemy 60fps Telegraph Timeline + Parry Window Overlay */}
        <div
          style={{
            padding: 14,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="mono" style={{ fontSize: 12 }}>
              Frame <strong>{frame + 1}</strong> / {totalFrames} ({((totalFrames / 60) * 1000).toFixed(0)} ms @ 60fps · Windup{' '}
              {((selectedEnemy.windup_frames / 60) * 1000).toFixed(0)}ms)
            </span>
            <span
              className={`pill ${
                phaseLabel === 'ACTIVE HITBOX' ? 'pill-redo' : phaseLabel === 'WINDUP' ? 'pill-edit' : 'pill-re-review'
              }`}
            >
              {phaseLabel}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 2, overflowX: 'auto', paddingBottom: 4 }}>
            {Array.from({ length: totalFrames }).map((_, idx) => {
              const isWindup = idx < activeTimeline.windup;
              const isActive = idx >= activeTimeline.windup && idx < activeTimeline.windup + activeTimeline.active;
              const inParry = overlayParry && idx >= parryStartFrame && idx < parryEndFrame;
              const bg = isActive ? 'var(--status-redo)' : isWindup ? 'var(--accent)' : 'var(--status-deferred)';
              return (
                <div
                  key={idx}
                  onClick={() => {
                    setPlaying(false);
                    setFrame(idx);
                  }}
                  title={`Frame ${idx + 1}: ${isActive ? 'Active' : isWindup ? 'Windup' : 'Recovery'}${inParry ? ' (Inside Player Parry Window)' : ''}`}
                  style={{
                    flex: 1,
                    minWidth: 15,
                    height: 38,
                    background: bg,
                    opacity: idx === frame ? 1 : 0.5,
                    border: idx === frame ? '2px solid #ffffff' : '1px solid #0d0f13',
                    boxShadow: inParry ? 'inset 0 4px 0 var(--status-approved)' : undefined,
                    borderRadius: 3,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'flex-end',
                    justifyContent: 'center',
                    fontSize: 9,
                    fontFamily: 'var(--font-mono)',
                    color: '#0b0d11',
                    fontWeight: 700,
                    paddingBottom: 2,
                  }}
                >
                  {idx + 1}
                </div>
              );
            })}
          </div>

          {overlayParry && (
            <div style={{ fontSize: 11, color: 'var(--status-approved)' }}>
              Cyan top bar marks a {parryWindow}f player parry window ({weapon?.name || 'default'}) centered on telegraph → impact (f{parryStartFrame + 1}–f{parryEndFrame}). Human reaction floor is ~12–15 frames (200–250ms).
            </div>
          )}

          <input
            type="range"
            min={0}
            max={Math.max(0, totalFrames - 1)}
            value={frame}
            onChange={(e) => {
              setPlaying(false);
              setFrame(Number(e.target.value));
            }}
          />
        </div>
      </div>
    ) : weapon && attack ? (
      <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <strong style={{ fontSize: 16 }}>
              {weapon.name} — {attack.name}
            </strong>
            <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 2 }}>{weapon.description}</div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="primary" onClick={() => setPlaying((v) => !v)}>
              {playing ? 'Pause' : 'Play 0.5×'} <span className="kbd">Space</span>
            </button>
            <button type="button" disabled={saving} onClick={() => void handleSaveWeapons()}>
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
            <button
              type="button"
              className="ghost"
              style={{ fontSize: 11.5 }}
              onClick={() => void handleCopyPrompt(setupBundle.primaryPrompt)}
            >
              {copiedPrompt ? 'Copied!' : 'Setup Prompt'}
            </button>
          </div>
        </div>

        {saveMsg && (
          <div
            style={{
              fontSize: 12,
              color: /fail|error/i.test(saveMsg) ? 'var(--status-redo)' : 'var(--status-approved)',
            }}
          >
            {saveMsg}
          </div>
        )}

        {/* Interactive 60fps Frame Timeline */}
        <div
          style={{
            padding: 14,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="mono" style={{ fontSize: 12 }}>
              Frame <strong>{frame + 1}</strong> / {totalFrames} ({((totalFrames / 60) * 1000).toFixed(0)} ms @ 60fps)
            </span>
            <span
              className={`pill ${
                phaseLabel === 'ACTIVE HITBOX'
                  ? 'pill-redo'
                  : phaseLabel === 'WINDUP'
                  ? 'pill-edit'
                  : 'pill-re-review'
              }`}
            >
              {phaseLabel}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 2, overflowX: 'auto', paddingBottom: 4 }}>
            {Array.from({ length: totalFrames }).map((_, idx) => {
              const isWindup = idx < attack.windup_frames;
              const isActive = idx >= attack.windup_frames && idx < attack.windup_frames + attack.active_frames;
              const isCancel = idx >= attack.cancel_from_frame;
              const bg = isActive ? 'var(--status-redo)' : isWindup ? 'var(--accent)' : isCancel ? 'var(--status-approved)' : 'var(--status-deferred)';
              return (
                <div
                  key={idx}
                  onClick={() => {
                    setPlaying(false);
                    setFrame(idx);
                  }}
                  title={`Frame ${idx + 1}: ${isActive ? 'Active' : isWindup ? 'Windup' : isCancel ? 'Cancelable Recovery' : 'Recovery'}`}
                  style={{
                    flex: 1,
                    minWidth: 16,
                    height: 36,
                    background: bg,
                    opacity: idx === frame ? 1 : 0.45,
                    border: idx === frame ? '2px solid #ffffff' : '1px solid #0d0f13',
                    borderRadius: 3,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'flex-end',
                    justifyContent: 'center',
                    fontSize: 9,
                    fontFamily: 'var(--font-mono)',
                    color: '#0b0d11',
                    fontWeight: 700,
                    paddingBottom: 2,
                  }}
                >
                  {idx + 1}
                </div>
              );
            })}
          </div>

          {/* Parry Window Reference Strip */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
            <span style={{ color: 'var(--text-muted)', width: 110 }}>Parry Window:</span>
            <div style={{ flex: 1, display: 'flex', gap: 2 }}>
              {Array.from({ length: Math.max(1, weapon.parry_window_frames + weapon.parry_recovery_frames) }).map(
                (_, i) => (
                  <div
                    key={i}
                    style={{
                      flex: 1,
                      height: 12,
                      borderRadius: 2,
                      background: i < weapon.parry_window_frames ? 'var(--status-approved)' : 'var(--bg-hover)',
                    }}
                  />
                )
              )}
            </div>
            <span className="mono" style={{ color: 'var(--status-approved)' }}>
              {weapon.parry_window_frames}f active / {weapon.parry_recovery_frames}f rec
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={Math.max(0, totalFrames - 1)}
            value={frame}
            onChange={(e) => {
              setPlaying(false);
              setFrame(Number(e.target.value));
            }}
          />
        </div>

        {/* All-Attacks Combo Comparison Strip */}
        {weapon.attacks.length > 1 && (
          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Move / Combo Comparison ({weapon.name})
            </div>
            {(() => {
              const maxF = Math.max(
                1,
                ...weapon.attacks.map((a) => a.windup_frames + a.active_frames + a.recovery_frames)
              );
              return weapon.attacks.map((a) => {
                const tot = Math.max(1, a.windup_frames + a.active_frames + a.recovery_frames);
                const dps = a.damage / (tot / 60);
                const isCur = a.id === attack.id;
                return (
                  <div
                    key={a.id}
                    onClick={() => setSelectedAttackId(a.id)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '110px 1fr 78px',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer',
                      padding: '3px 5px',
                      borderRadius: 4,
                      background: isCur ? 'var(--accent-soft)' : 'transparent',
                    }}
                  >
                    <span style={{ fontSize: 11.5, fontWeight: isCur ? 600 : 400 }}>{a.name}</span>
                    <div style={{ display: 'flex', height: 12, background: '#0b0d12', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ width: `${(a.windup_frames / maxF) * 100}%`, background: 'var(--accent)' }} />
                      <div style={{ width: `${(a.active_frames / maxF) * 100}%`, background: '#f85149' }} />
                      <div style={{ width: `${(a.recovery_frames / maxF) * 100}%`, background: '#4a5568' }} />
                    </div>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', textAlign: 'right' }}>
                      {dps.toFixed(0)} DPS
                    </span>
                  </div>
                );
              });
            })()}
          </div>
        )}

        {/* Synchronized Spatial Preview (Melee Arc OR Ranged/AoE) + Live Numeric Tuners */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
          <div
            style={{
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            {isRangedOrAbility(attack) ? (
              <>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', alignSelf: 'flex-start', marginBottom: 6 }}>
                  Ranged / Ability Preview (
                  {attack.pellet_count ? `${attack.pellet_count} pellets · ` : ''}
                  {attack.spread_deg ?? 0}° spread
                  {attack.aoe_radius ? ` · ${attack.aoe_radius}px AoE` : ''})
                </div>
                <svg width={260} height={220} viewBox="0 0 260 220" style={{ width: '100%', maxWidth: 260, height: 'auto', background: '#0b0d12', borderRadius: 5 }}>
                  {(() => {
                    const pellets = Math.max(1, Math.min(15, attack.pellet_count ?? 1));
                    const spreadRad = ((attack.spread_deg ?? 12) * Math.PI) / 180;
                    const ox = 36;
                    const oy = 110;
                    const len = 190;
                    const rays = Array.from({ length: pellets }).map((_, i) => {
                      const t = pellets === 1 ? 0 : i / (pellets - 1) - 0.5;
                      const ang = t * spreadRad;
                      return { x2: ox + Math.cos(ang) * len, y2: oy + Math.sin(ang) * len };
                    });
                    const prog = Math.min(1, frame / Math.max(1, totalFrames - 1));
                    return (
                      <>
                        {rays.map((ray, i) => (
                          <g key={i}>
                            <line
                              x1={ox}
                              y1={oy}
                              x2={ray.x2}
                              y2={ray.y2}
                              stroke="rgba(88, 209, 235, 0.35)"
                              strokeDasharray="3 3"
                            />
                            <circle
                              cx={ox + (ray.x2 - ox) * prog}
                              cy={oy + (ray.y2 - oy) * prog}
                              r={4}
                              fill={phaseLabel === 'ACTIVE HITBOX' ? 'var(--status-redo)' : 'var(--accent)'}
                            />
                          </g>
                        ))}
                        {typeof attack.aoe_radius === 'number' && attack.aoe_radius > 0 && (
                          <circle
                            cx={195}
                            cy={110}
                            r={Math.min(58, attack.aoe_radius * 0.55)}
                            fill="rgba(248, 81, 73, 0.22)"
                            stroke="#f85149"
                            strokeDasharray="4 3"
                          />
                        )}
                        <circle cx={ox} cy={oy} r={10} fill="var(--status-approved)" stroke="#fff" strokeWidth={2} />
                      </>
                    );
                  })()}
                </svg>
              </>
            ) : (
              <>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', alignSelf: 'flex-start', marginBottom: 6 }}>
                  Reach & Swing Arc ({attack.reach_px}px / {attack.arc_degrees}° / {attack.shape})
                </div>
                <svg width={260} height={220} viewBox="0 0 260 220" style={{ width: '100%', maxWidth: 260, height: 'auto', background: '#0b0d12', borderRadius: 5 }}>
                  <circle cx={130} cy={110} r={80} fill="none" stroke="#1e2430" strokeDasharray="4 4" />
                  <path
                    d={arcPath}
                    fill={phaseLabel === 'ACTIVE HITBOX' ? 'rgba(248, 81, 73, 0.42)' : 'rgba(88, 209, 235, 0.14)'}
                    stroke={phaseLabel === 'ACTIVE HITBOX' ? 'var(--status-redo)' : 'var(--accent)'}
                    strokeWidth={2}
                  />
                  <circle cx={130} cy={110} r={12} fill="var(--status-approved)" stroke="#fff" strokeWidth={2} />
                  <circle cx={130 + Math.min(100, attack.reach_px * 1.1)} cy={110} r={10} fill="var(--accent)" opacity={0.85} />
                </svg>
              </>
            )}
          </div>

          <div
            style={{
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: 12,
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 10,
              alignContent: 'start',
            }}
          >
            {(
              [
                ['windup_frames', 'Windup (frames)', 1, 60],
                ['active_frames', 'Active Hitbox (frames)', 1, 30],
                ['recovery_frames', 'Recovery (frames)', 1, 60],
                ['cancel_from_frame', 'Cancel From Frame', 1, totalFrames],
                ['damage', 'Damage', 1, 200],
                ['stamina_cost', 'Stamina Cost', 0, 100],
                ['reach_px', 'Reach (px)', 16, 400],
                ['arc_degrees', 'Arc (degrees)', 5, 360],
              ] as const
            ).map(([field, label, min, max]) => (
              <label key={field} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, minWidth: 0 }}>
                <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={attack[field]}
                  onChange={(e) => updateAttackField(field, Math.max(min, Number(e.target.value)))}
                  style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                />
              </label>
            ))}

            <div
              className="mono"
              style={{
                gridColumn: '1 / -1',
                borderTop: '1px solid var(--border-subtle)',
                paddingTop: 8,
                fontSize: 11,
                color: 'var(--text-secondary)',
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 6,
              }}
            >
              <span>Raw DPS: {(attack.damage / (totalFrames / 60)).toFixed(1)}/s</span>
              <span>Dmg / Stamina: {(attack.damage / Math.max(1, attack.stamina_cost)).toFixed(2)}</span>
              {typeof attack.cooldown_frames === 'number' && (
                <span>CD: {(attack.cooldown_frames / 60).toFixed(2)}s</span>
              )}
              <span>Stamina Regen: {weapon.stamina_regen_per_sec}/s</span>
            </div>
          </div>
        </div>
      </div>
    ) : (
      <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading combat & feel data…</div>
    );

  const rightPane = reviewKey ? (
    <VerdictPanel
      title={
        mode === 'feel' && activeFeelEntry
          ? `Movement Feel: ${activeFeelEntry.rel}`
          : combatSel.kind === 'enemy' && selectedEnemy
          ? `Enemy: ${selectedEnemy.name}`
          : weapon && attack
          ? `${weapon.name} :: ${attack.name}`
          : 'Action & Feel'
      }
      subtitle={
        mode === 'feel' && feelKinematics
          ? `Peak ${feelKinematics.peakH.toFixed(0)}px · Span ${feelKinematics.horizDist.toFixed(0)}px · Coyote ${feelKinematics.coyoteMs.toFixed(0)}ms`
          : combatSel.kind === 'enemy' && selectedEnemy
          ? `${selectedEnemy.windup_frames}f W / ${selectedEnemy.active_frames}f A / ${selectedEnemy.recovery_frames}f R · ${selectedEnemy.damage} dmg`
          : attack
          ? `${attack.windup_frames}f W / ${attack.active_frames}f A / ${attack.recovery_frames}f R · ${attack.damage} dmg`
          : ''
      }
      modality="combat"
      tagsOverride={mode === 'feel' ? FEEL_TAGS : undefined}
      showTargetTier={false}
      status={reviewEntry.status}
      tags={reviewEntry.tags}
      note={reviewEntry.note}
      replies={reviewEntry.replies}
      onDeleteReply={(rep) =>
        void ledgerApi.deleteInboxItemReply(
          {
            uid: `combat_reviews:${reviewKey}`,
            bucket: reviewEntry.status === 're-review' ? 're-verify' : 'agent',
            section: 'combat_reviews',
            tabId: 'combat',
            sectionLabel: 'Action & Feel Lab',
            key: reviewKey,
            title: reviewKey,
            status: reviewEntry.status,
            note: reviewEntry.note || '',
            tags: reviewEntry.tags || [],
          },
          rep.id
        )
      }
      onChange={(patch) => void ledgerApi.setCombatVerdict({ key: reviewKey, ...patch })}
    />
  ) : null;

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
