import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import type { AttackStepDef, EnemiesFile, WeaponsFile } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

export const CombatTimingLabTab: React.FC<StudioTabContext> = ({ config, ledgerApi, bevyApi, onSelectTab }) => {
  const [weaponsFile, setWeaponsFile] = useState<WeaponsFile>({ weapons: [] });
  const [enemiesFile, setEnemiesFile] = useState<EnemiesFile>({ enemies: [] });
  const [loaded, setLoaded] = useState(false);
  const [loadHint, setLoadHint] = useState<string | undefined>(undefined);
  const [selectedWeaponId, setSelectedWeaponId] = useState('');
  const [selectedAttackId, setSelectedAttackId] = useState('');
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');

  const loadCombat = useCallback(async () => {
    try {
      const resp = await fetch('/api/data/combat');
      if (!resp.ok) return;
      const json = (await resp.json()) as { weapons?: WeaponsFile; enemies?: EnemiesFile; hint?: string };
      const weapons = json.weapons || { weapons: [] };
      const enemies = json.enemies || { enemies: [] };
      setWeaponsFile(weapons);
      setEnemiesFile(enemies);
      setLoadHint(json.hint);
      if (weapons.weapons.length && !selectedWeaponId) {
        setSelectedWeaponId(weapons.weapons[0].id);
        setSelectedAttackId(weapons.weapons[0].attacks[0]?.id || '');
      }
    } finally {
      setLoaded(true);
    }
  }, [selectedWeaponId]);

  useEffect(() => {
    void loadCombat();
  }, [loadCombat]);

  const weapon = useMemo(
    () => weaponsFile.weapons.find((w) => w.id === selectedWeaponId) || weaponsFile.weapons[0] || null,
    [weaponsFile, selectedWeaponId]
  );

  const attack = useMemo(
    () => weapon?.attacks.find((a) => a.id === selectedAttackId) || weapon?.attacks[0] || null,
    [weapon, selectedAttackId]
  );

  const totalFrames = attack
    ? attack.windup_frames + attack.active_frames + attack.recovery_frames
    : 1;

  useEffect(() => {
    setFrame(0);
    setPlaying(false);
  }, [weapon?.id, attack?.id]);

  // 60fps scrubber playback
  useEffect(() => {
    if (!playing || !attack) return;
    const id = window.setInterval(() => {
      setFrame((f) => (f + 1 >= totalFrames ? 0 : f + 1));
    }, 1000 / 30); // half-speed (30fps) so 60fps combat windows are crystal clear to inspect
    return () => window.clearInterval(id);
  }, [playing, attack, totalFrames]);

  useHotkeys({
    ' ': () => setPlaying((v) => !v),
    ArrowRight: () => {
      setPlaying(false);
      setFrame((f) => (f + 1) % totalFrames);
    },
    ArrowLeft: () => {
      setPlaying(false);
      setFrame((f) => (f - 1 + totalFrames) % totalFrames);
    },
  });

  const phaseLabel = useMemo(() => {
    if (!attack) return 'Idle';
    if (frame < attack.windup_frames) return 'WINDUP';
    if (frame < attack.windup_frames + attack.active_frames) return 'ACTIVE HITBOX';
    if (frame >= attack.cancel_from_frame) return 'RECOVERY (CANCELABLE)';
    return 'RECOVERY (LOCKED)';
  }, [attack, frame]);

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

  const handleSaveRon = async () => {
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

  const reviewKey = weapon && attack ? `weapon::${weapon.id}::${attack.id}` : '';
  const reviewEntry = (reviewKey && ledgerApi.ledger.combat_reviews[reviewKey]) || {
    status: 'unreviewed' as const,
    tags: [],
    note: '',
    updated_at: '',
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

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Weapons
        </div>
        {weaponsFile.weapons.map((w) => (
          <div key={w.id} style={{ marginBottom: 10 }}>
            <button
              className={w.id === weapon?.id ? 'active' : ''}
              onClick={() => {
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
                const isSel = w.id === weapon?.id && a.id === attack?.id;
                const rev = ledgerApi.ledger.combat_reviews[`weapon::${w.id}::${a.id}`];
                return (
                  <button
                    key={a.id}
                    className={isSel ? 'active' : ''}
                    onClick={() => {
                      setSelectedWeaponId(w.id);
                      setSelectedAttackId(a.id);
                    }}
                    style={{ justifyContent: 'space-between', fontSize: 12 }}
                  >
                    <span>{a.name}</span>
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

      {/* Enemy Telegraph Reference */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Enemy Attacks
        </div>
        {enemiesFile.enemies.map((e) => (
          <div
            key={e.id}
            style={{
              padding: 8,
              marginBottom: 6,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 5,
              fontSize: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <strong>{e.name}</strong>
              <span className="mono" style={{ color: 'var(--accent)' }}>
                {e.max_hp} HP
              </span>
            </div>
            <div className="mono" style={{ color: 'var(--text-muted)', marginTop: 3 }}>
              W/A/R: {e.windup_frames}/{e.active_frames}/{e.recovery_frames}f • Reach {e.attack_range}px
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const centerPane = weapon && attack ? (
    <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <strong style={{ fontSize: 16 }}>
            {weapon.name} — {attack.name}
          </strong>
          <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 2 }}>{weapon.description}</div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="primary" onClick={() => setPlaying((v) => !v)}>
            {playing ? 'Pause' : 'Play 0.5×'} <span className="kbd">Space</span>
          </button>
          <button disabled={saving} onClick={() => void handleSaveRon()}>
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </div>

      {saveMsg && <div style={{ fontSize: 12, color: 'var(--accent-cyan)' }}>{saveMsg}</div>}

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

        {/* Clickable Frame Cells */}
        <div style={{ display: 'flex', gap: 2, overflowX: 'auto', paddingBottom: 4 }}>
          {Array.from({ length: totalFrames }).map((_, idx) => {
            const isWindup = idx < attack.windup_frames;
            const isActive = idx >= attack.windup_frames && idx < attack.windup_frames + attack.active_frames;
            const isCancel = idx >= attack.cancel_from_frame;
            const bg = isActive
              ? '#f85149'
              : isWindup
              ? '#e3b341'
              : isCancel
              ? '#3fb950'
              : '#4a5568';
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
            {Array.from({ length: weapon.parry_window_frames + weapon.parry_recovery_frames }).map((_, i) => (
              <div
                key={i}
                style={{
                  flex: 1,
                  height: 12,
                  borderRadius: 2,
                  background: i < weapon.parry_window_frames ? '#58d1eb' : '#303849',
                }}
              />
            ))}
          </div>
          <span className="mono" style={{ color: 'var(--accent-cyan)' }}>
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

      {/* Synchronized Spatial Reach Arc + Live Numeric Tuners */}
      <div style={{ display: 'grid', gridTemplateColumns: '290px minmax(0, 1fr)', gap: 14 }}>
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
          <div style={{ fontSize: 11, color: 'var(--text-muted)', alignSelf: 'flex-start', marginBottom: 6 }}>
            Reach & Swing Arc ({attack.reach_px}px / {attack.arc_degrees}° / {attack.shape})
          </div>
          <svg width={260} height={220} viewBox="0 0 260 220" style={{ background: '#0b0d12', borderRadius: 5 }}>
            <circle cx={130} cy={110} r={80} fill="none" stroke="#1e2430" strokeDasharray="4 4" />
            <path
              d={arcPath}
              fill={phaseLabel === 'ACTIVE HITBOX' ? 'rgba(248, 81, 73, 0.42)' : 'rgba(88, 209, 235, 0.14)'}
              stroke={phaseLabel === 'ACTIVE HITBOX' ? '#f85149' : '#58d1eb'}
              strokeWidth={2}
            />
            <circle cx={130} cy={110} r={12} fill="#3fb950" stroke="#fff" strokeWidth={2} />
            <circle cx={130 + Math.min(100, attack.reach_px * 1.1)} cy={110} r={10} fill="#e3b341" opacity={0.85} />
          </svg>
        </div>

        <div
          style={{
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            padding: 12,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
            alignContent: 'start',
          }}
        >
          {(
            [
              ['windup_frames', 'Windup (frames)', 1, 45],
              ['active_frames', 'Active Hitbox (frames)', 1, 20],
              ['recovery_frames', 'Recovery (frames)', 1, 45],
              ['cancel_from_frame', 'Cancel From Frame', 1, totalFrames],
              ['damage', 'Damage', 1, 120],
              ['stamina_cost', 'Stamina Cost', 1, 80],
              ['reach_px', 'Reach (px)', 16, 120],
              ['arc_degrees', 'Arc (degrees)', 15, 220],
            ] as const
          ).map(([field, label, min, max]) => (
            <label key={field} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
              <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
              <input
                type="number"
                min={min}
                max={max}
                value={attack[field]}
                onChange={(e) => updateAttackField(field, Math.max(min, Number(e.target.value)))}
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
            }}
          >
            <span>Raw DPS: {((attack.damage / (totalFrames / 60))).toFixed(1)}/s</span>
            <span>Dmg / Stamina: {(attack.damage / Math.max(1, attack.stamina_cost)).toFixed(2)}</span>
            <span>Stamina Regen: {weapon.stamina_regen_per_sec}/s</span>
          </div>
        </div>
      </div>
    </div>
  ) : (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading combat data…</div>
  );

  const rightPane = weapon && attack ? (
    <VerdictPanel
      title={`${weapon.name} :: ${attack.name}`}
      subtitle={`${attack.windup_frames}f W / ${attack.active_frames}f A / ${attack.recovery_frames}f R • ${attack.damage} dmg`}
      modality="combat"
      showTargetTier={false}
      status={reviewEntry.status}
      tags={reviewEntry.tags}
      note={reviewEntry.note}
      onChange={(patch) => void ledgerApi.setCombatVerdict({ key: reviewKey, ...patch })}
    />
  ) : null;

  if (loaded && weaponsFile.weapons.length === 0) {
    const ext = config.dataFormat === 'json' ? 'json' : 'ron';
    return (
      <LabEmptyState
        title="Melee Timing Lab — No Melee Combat Schemas Found"
        description="This specialized lab scrubs 60fps melee windup, active hitbox, recovery, cancel, and parry windows. For ranged weapons, wave tables, or custom combat stats, use the universal Tuning tab instead."
        expectedPath={`${config.dataDir}/combat/weapons.${ext}`}
        hint={loadHint}
        wiringPrompt={`Wire up the Director's Console Melee Timing Lab for ${config.title} (${config.gameDir || config.project}): create ${config.dataDir}/combat/weapons.${ext} (and optionally enemies.${ext}) matching WeaponsFile (weapons[].attacks[] with windup_frames, active_frames, recovery_frames, cancel_from_frame, damage, reach_px, arc_degrees)${ext === 'ron' ? ' and expose the "weapons"/"enemies" kinds in data_codec' : ''}.`}
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  return <SplitInspector left={leftPane} center={centerPane} right={rightPane} />;
};
