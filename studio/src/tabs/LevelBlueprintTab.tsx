import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import type { LevelDef, LevelPin } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

interface LevelRecord {
  path: string;
  data: LevelDef;
}

interface CaptureItem {
  name: string;
  rel: string;
  mtimeMs: number;
}

type SelectedMapEntity =
  | { kind: 'room'; id: string; data: Record<string, unknown>; x: number; y: number; elevation: number }
  | { kind: 'wall'; id: string; data: Record<string, unknown>; x: number; y: number; elevation: number }
  | { kind: 'gate'; id: string; data: Record<string, unknown>; x: number; y: number; elevation: number }
  | { kind: 'secret'; id: string; data: Record<string, unknown>; x: number; y: number; elevation: number }
  | { kind: 'torch'; id: string; data: Record<string, unknown>; x: number; y: number; elevation: number }
  | { kind: 'spawn'; id: string; data: Record<string, unknown>; x: number; y: number; elevation: number }
  | { kind: 'pin'; id: string; pin: LevelPin };

export const LevelBlueprintTab: React.FC<StudioTabContext> = ({ ledgerApi, bevyApi, runAction }) => {
  const [levels, setLevels] = useState<LevelRecord[]>([]);
  const [captures, setCaptures] = useState<CaptureItem[]>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [elevationFilter, setElevationFilter] = useState<'all' | 0 | 1>('all');
  const [pinMode, setPinMode] = useState(false);
  const [selected, setSelected] = useState<SelectedMapEntity | null>(null);
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [zoom, setZoom] = useState(1);
  const [activeCaptureUrl, setActiveCaptureUrl] = useState<string | null>(null);
  const [busyMsg, setBusyMsg] = useState('');

  const loadLevels = useCallback(async () => {
    const resp = await fetch('/api/data/levels');
    if (!resp.ok) return;
    const json = (await resp.json()) as { levels: LevelRecord[]; captures: CaptureItem[] };
    setLevels(json.levels || []);
    setCaptures(json.captures || []);
    if (json.levels?.length && !selectedPath) {
      setSelectedPath(json.levels[0].path);
    }
    if (json.captures?.length && !activeCaptureUrl) {
      setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(json.captures[0].rel)}`);
    }
  }, [selectedPath, activeCaptureUrl]);

  useEffect(() => {
    void loadLevels();
  }, [loadLevels]);

  const level = useMemo(
    () => (levels.find((l) => l.path === selectedPath) || levels[0])?.data || null,
    [levels, selectedPath]
  );

  // Compute world bounds for clean Y-up -> SVG Y-down projection
  const bounds = useMemo(() => {
    if (!level || level.rooms.length === 0) {
      return { minX: -100, minY: -400, maxX: 1000, maxY: 400, w: 1100, h: 800 };
    }
    const pad = 64;
    const minX = Math.min(...level.rooms.map((r) => r.x)) - pad;
    const minY = Math.min(...level.rooms.map((r) => r.y)) - pad;
    const maxX = Math.max(...level.rooms.map((r) => r.x + r.width)) + pad;
    const maxY = Math.max(...level.rooms.map((r) => r.y + r.height)) + pad;
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }, [level]);

  const toSvgX = (wx: number) => wx - bounds.minX;
  const toSvgY = (wy: number) => bounds.maxY - wy;
  const toWorld = (sx: number, sy: number) => ({
    x: Math.round(sx + bounds.minX),
    y: Math.round(bounds.maxY - sy),
  });

  const levelPins = useMemo(
    () => (level ? ledgerApi.ledger.level_pins.filter((p) => p.level === level.id) : []),
    [ledgerApi.ledger.level_pins, level]
  );

  const findRoomAt = (wx: number, wy: number) => {
    if (!level) return { id: 'outside', elevation: 0 };
    const hits = level.rooms.filter(
      (r) => wx >= r.x && wx <= r.x + r.width && wy >= r.y && wy <= r.y + r.height
    );
    if (hits.length === 0) return { id: 'outside', elevation: 0 };
    hits.sort((a, b) => b.elevation - a.elevation);
    return { id: hits[0].id, elevation: hits[0].elevation };
  };

  const handleSvgClick = async (e: React.MouseEvent<SVGSVGElement>) => {
    if (!level || (!pinMode && !e.shiftKey)) return;
    const svg = e.currentTarget;
    const rect = svg.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * bounds.w;
    const sy = ((e.clientY - rect.top) / rect.height) * bounds.h;
    const { x, y } = toWorld(sx, sy);
    const hit = findRoomAt(x, y);
    const id = `pin_${Date.now().toString(36)}`;
    const newPin: LevelPin = {
      id,
      level: level.id,
      room_id: hit.id,
      x,
      y,
      elevation: hit.elevation,
      status: 'open',
      category: 'layout',
      note: '',
      updated_at: new Date().toISOString(),
    };
    await ledgerApi.saveLevelPin(newPin);
    setSelected({ kind: 'pin', id, pin: newPin });
    setPinMode(false);
  };

  const handleTeleport = async (x: number, y: number, targetZoom = 0.65) => {
    setBusyMsg(`Teleporting Bevy camera to (${Math.round(x)}, ${Math.round(y)})…`);
    const ok = await bevyApi.teleportCamera(x, y, targetZoom);
    setBusyMsg(ok ? `Camera teleported to (${Math.round(x)}, ${Math.round(y)})` : 'Bevy offline — start game_app to teleport live');
  };

  const handleLiveCapture = async (name: string, x?: number, y?: number, targetZoom = 0.65) => {
    setBusyMsg(`Requesting Metal capture '${name}'…`);
    const rel = await bevyApi.captureView(name, x, y, targetZoom);
    if (rel) {
      window.setTimeout(async () => {
        await loadLevels();
        setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(rel)}?t=${Date.now()}`);
        setBusyMsg(`Captured ${rel}`);
      }, 650);
    } else {
      setBusyMsg('Bevy offline — use Capture Bevy Views button in header for batch capture');
    }
  };

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>
          Levels (data/levels/*.ron)
        </div>
        {levels.map((l) => (
          <button
            key={l.path}
            className={l.path === selectedPath ? 'active' : ''}
            onClick={() => setSelectedPath(l.path)}
            style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4 }}
          >
            <span>{l.data.name}</span>
          </button>
        ))}
      </div>

      {level && (
        <div>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>
            Rooms & Elevation Bands ({level.rooms.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {level.rooms.map((r) => (
              <button
                key={r.id}
                className={selected?.kind === 'room' && selected.id === r.id ? 'active' : ''}
                onClick={() =>
                  setSelected({
                    kind: 'room',
                    id: r.id,
                    data: r as unknown as Record<string, unknown>,
                    x: r.x + r.width / 2,
                    y: r.y + r.height / 2,
                    elevation: r.elevation,
                  })
                }
                style={{ justifyContent: 'space-between' }}
              >
                <span>{r.name}</span>
                <span className="mono" style={{ fontSize: 10, color: r.elevation > 0 ? 'var(--accent)' : 'var(--text-muted)' }}>
                  z={r.elevation}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Spatial Feedback Pins */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
            Spatial Feedback Pins ({levelPins.length})
          </span>
          <button
            className={pinMode ? 'primary' : ''}
            onClick={() => setPinMode((v) => !v)}
            style={{ padding: '2px 7px', fontSize: 11 }}
          >
            {pinMode ? 'Click Map…' : '+ Drop Pin'}
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {levelPins.map((p) => (
            <button
              key={p.id}
              className={selected?.kind === 'pin' && selected.id === p.id ? 'active' : ''}
              onClick={() => setSelected({ kind: 'pin', id: p.id, pin: p })}
              style={{ justifyContent: 'space-between', textAlign: 'left' }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                📍 {p.room_id} ({p.x},{p.y})
              </span>
              <span className={`pill pill-${p.status === 'open' ? 'edit' : 'approved'}`} style={{ fontSize: 9 }}>
                {p.status}
              </span>
            </button>
          ))}
          {levelPins.length === 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Click &ldquo;+ Drop Pin&rdquo; (or Shift+Click map) to attach spatial review notes.
            </div>
          )}
        </div>
      </div>

      {/* Captured Metal Views */}
      <div>
        <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>
          Metal Captures ({captures.length})
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {captures.map((c) => (
            <button
              key={c.rel}
              onClick={() => setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(c.rel)}?t=${c.mtimeMs}`)}
              style={{ fontSize: 11, padding: '3px 7px' }}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  const centerPane = level ? (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          zoom={zoom}
          onZoomChange={setZoom}
          toolbarExtra={
            <>
              {(['all', 0, 1] as const).map((el) => (
                <button
                  key={String(el)}
                  className={elevationFilter === el ? 'active' : ''}
                  onClick={() => setElevationFilter(el)}
                  style={{ fontSize: 11 }}
                >
                  {el === 'all' ? 'All z' : `z=${el}`}
                </button>
              ))}
              <button className={pinMode ? 'primary' : ''} onClick={() => setPinMode((v) => !v)}>
                {pinMode ? 'Cancel Pin' : 'Drop Pin (Shift+Click)'}
              </button>
              <button
                onClick={() =>
                  void runAction('linter').then(() => {
                    setBusyMsg('Spatial linter finished (see toast)');
                  })
                }
              >
                Run Spatial Linter
              </button>
              {bevyApi.connected && (
                <button onClick={() => void bevyApi.callRpc('director/teleport_camera', { follow_player: true })}>
                  Follow Player
                </button>
              )}
            </>
          }
        >
          <svg
            width={Math.min(820, bounds.w * 0.78)}
            height={Math.min(540, bounds.h * 0.78)}
            viewBox={`0 0 ${bounds.w} ${bounds.h}`}
            onClick={(e) => void handleSvgClick(e)}
            style={{
              background: '#0b0d12',
              border: '1px solid var(--border-strong)',
              borderRadius: 6,
              cursor: pinMode ? 'crosshair' : 'pointer',
            }}
          >
            {/* Rooms */}
            {level.rooms
              .filter((r) => elevationFilter === 'all' || r.elevation === elevationFilter)
              .sort((a, b) => a.elevation - b.elevation)
              .map((r) => {
                const isSel = selected?.kind === 'room' && selected.id === r.id;
                return (
                  <g
                    key={r.id}
                    onClick={(e) => {
                      if (pinMode || e.shiftKey) return;
                      e.stopPropagation();
                      setSelected({
                        kind: 'room',
                        id: r.id,
                        data: r as unknown as Record<string, unknown>,
                        x: r.x + r.width / 2,
                        y: r.y + r.height / 2,
                        elevation: r.elevation,
                      });
                    }}
                  >
                    <rect
                      x={toSvgX(r.x)}
                      y={toSvgY(r.y + r.height)}
                      width={r.width}
                      height={r.height}
                      fill={r.elevation > 0 ? 'rgba(240, 136, 62, 0.20)' : 'rgba(104, 116, 139, 0.22)'}
                      stroke={isSel ? '#f0883e' : r.elevation > 0 ? '#d29922' : '#434d63'}
                      strokeWidth={isSel ? 4 : 2}
                    />
                  </g>
                );
              })}

            {/* Walls */}
            {level.walls.map((w) => {
              const isSel = selected?.kind === 'wall' && selected.id === w.id;
              return (
                <rect
                  key={w.id}
                  x={toSvgX(w.x)}
                  y={toSvgY(w.y + w.height)}
                  width={w.width}
                  height={w.height}
                  fill="#2d3444"
                  stroke={isSel ? '#58d1eb' : '#191d26'}
                  strokeWidth={isSel ? 3 : 1}
                  onClick={(e) => {
                    if (pinMode || e.shiftKey) return;
                    e.stopPropagation();
                    setSelected({
                      kind: 'wall',
                      id: w.id,
                      data: w as unknown as Record<string, unknown>,
                      x: w.x + w.width / 2,
                      y: w.y + w.height / 2,
                      elevation: w.elevation,
                    });
                  }}
                />
              );
            })}

            {/* Shortcut Gates + Lever Link */}
            {level.gates.map((g) => (
              <g
                key={g.id}
                onClick={(e) => {
                  if (pinMode || e.shiftKey) return;
                  e.stopPropagation();
                  setSelected({
                    kind: 'gate',
                    id: g.id,
                    data: g as unknown as Record<string, unknown>,
                    x: g.x + g.width / 2,
                    y: g.y + g.height / 2,
                    elevation: 0,
                  });
                }}
              >
                <rect
                  x={toSvgX(g.x)}
                  y={toSvgY(g.y + g.height)}
                  width={g.width}
                  height={g.height}
                  fill="rgba(227, 179, 65, 0.55)"
                  stroke="#e3b341"
                  strokeWidth={2}
                />
                <line
                  x1={toSvgX(g.x + g.width / 2)}
                  y1={toSvgY(g.y + g.height / 2)}
                  x2={toSvgX(g.lever_x)}
                  y2={toSvgY(g.lever_y)}
                  stroke="#e3b341"
                  strokeDasharray="6 4"
                  strokeWidth={2}
                />
                <circle cx={toSvgX(g.lever_x)} cy={toSvgY(g.lever_y)} r={8} fill="#e3b341" />
              </g>
            ))}

            {/* Destructible Secret Walls */}
            {level.secret_walls.map((sw) => (
              <rect
                key={sw.id}
                x={toSvgX(sw.x)}
                y={toSvgY(sw.y + sw.height)}
                width={sw.width}
                height={sw.height}
                fill="rgba(88, 209, 235, 0.35)"
                stroke="#58d1eb"
                strokeDasharray="5 3"
                strokeWidth={2.5}
                onClick={(e) => {
                  if (pinMode || e.shiftKey) return;
                  e.stopPropagation();
                  setSelected({
                    kind: 'secret',
                    id: sw.id,
                    data: sw as unknown as Record<string, unknown>,
                    x: sw.x + sw.width / 2,
                    y: sw.y + sw.height / 2,
                    elevation: 0,
                  });
                }}
              />
            ))}

            {/* Torches */}
            {level.torches.map((t) => (
              <g
                key={t.id}
                onClick={(e) => {
                  if (pinMode || e.shiftKey) return;
                  e.stopPropagation();
                  setSelected({
                    kind: 'torch',
                    id: t.id,
                    data: t as unknown as Record<string, unknown>,
                    x: t.x,
                    y: t.y,
                    elevation: 0,
                  });
                }}
              >
                <circle
                  cx={toSvgX(t.x)}
                  cy={toSvgY(t.y)}
                  r={t.radius * 0.4}
                  fill="rgba(255, 148, 56, 0.12)"
                  stroke="rgba(255, 148, 56, 0.35)"
                  strokeWidth={1}
                />
                <circle cx={toSvgX(t.x)} cy={toSvgY(t.y)} r={6} fill="#ff9438" />
              </g>
            ))}

            {/* Enemy Spawns */}
            {level.spawns.map((sp) => (
              <g
                key={sp.id}
                onClick={(e) => {
                  if (pinMode || e.shiftKey) return;
                  e.stopPropagation();
                  setSelected({
                    kind: 'spawn',
                    id: sp.id,
                    data: sp as unknown as Record<string, unknown>,
                    x: sp.x,
                    y: sp.y,
                    elevation: sp.elevation,
                  });
                }}
              >
                <circle cx={toSvgX(sp.x)} cy={toSvgY(sp.y)} r={11} fill="#f85149" stroke="#fff" strokeWidth={2} />
                <text x={toSvgX(sp.x) + 14} y={toSvgY(sp.y) + 4} fill="#ffb4af" fontSize="12" fontFamily="monospace">
                  {sp.enemy_id}
                </text>
              </g>
            ))}

            {/* Player Spawn */}
            <circle
              cx={toSvgX(level.player_spawn.x)}
              cy={toSvgY(level.player_spawn.y)}
              r={12}
              fill="#3fb950"
              stroke="#ffffff"
              strokeWidth={2.5}
            />

            {/* Live Bevy Entities Overlay when Connected */}
            {bevyApi.snapshot?.player && (
              <g>
                <circle
                  cx={toSvgX(bevyApi.snapshot.player.x)}
                  cy={toSvgY(bevyApi.snapshot.player.y)}
                  r={15}
                  fill="none"
                  stroke="#58d1eb"
                  strokeWidth={3}
                />
                <circle
                  cx={toSvgX(bevyApi.snapshot.camera.x)}
                  cy={toSvgY(bevyApi.snapshot.camera.y)}
                  r={6}
                  fill="#58d1eb"
                />
              </g>
            )}

            {/* Room Labels on top layer (clear of outer perimeter walls) */}
            <g pointerEvents="none">
              {level.rooms
                .filter((r) => elevationFilter === 'all' || r.elevation === elevationFilter)
                .map((r) => (
                  <text
                    key={`lbl_${r.id}`}
                    x={toSvgX(r.x) + (r.elevation > 0 ? 10 : 40)}
                    y={toSvgY(r.y + r.height) + (r.elevation > 0 ? 18 : 50)}
                    fill={r.elevation > 0 ? '#ffd09b' : '#dbe5f7'}
                    fontSize="13"
                    fontWeight="600"
                    fontFamily="monospace"
                    style={{ paintOrder: 'stroke', stroke: '#0b0d12', strokeWidth: 3 }}
                  >
                    {r.name} (z={r.elevation})
                  </text>
                ))}
            </g>

            {/* Spatial Review Pins */}
            {levelPins.map((p) => (
              <g
                key={p.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelected({ kind: 'pin', id: p.id, pin: p });
                }}
              >
                <circle
                  cx={toSvgX(p.x)}
                  cy={toSvgY(p.y)}
                  r={11}
                  fill={p.status === 'open' ? '#f0883e' : '#3fb950'}
                  stroke="#0b0d11"
                  strokeWidth={2.5}
                />
                <text x={toSvgX(p.x) - 4} y={toSvgY(p.y) + 4} fill="#0b0d11" fontSize="13" fontWeight="bold">
                  !
                </text>
              </g>
            ))}
          </svg>
        </CanvasStage>
      </div>

      {/* Bottom Status + Metal Capture Preview Strip */}
      <div
        style={{
          padding: '8px 12px',
          background: 'var(--bg-panel)',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {busyMsg ||
            (bevyApi.snapshot?.player
              ? `Live Bevy: Player (${Math.round(bevyApi.snapshot.player.x)}, ${Math.round(
                  bevyApi.snapshot.player.y
                )}, z=${bevyApi.snapshot.player.elevation}) • HP ${bevyApi.snapshot.player.hp} • ${
                  bevyApi.snapshot.player.weapon
                }`
              : 'Click any room/wall/torch/spawn to inspect, or Shift+Click to drop a spatial review pin.')}
        </div>
        {level.camera_bookmarks.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexShrink: 0, flexWrap: 'wrap' }}>
            {level.camera_bookmarks.map((bm) => (
              <button
                key={bm.name}
                onClick={() => void handleTeleport(bm.x, bm.y, bm.zoom)}
                style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
                title="Teleport Bevy camera to bookmark"
              >
                Cam: {bm.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  ) : (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading level schemas…</div>
  );

  const rightPane = (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {selected?.kind === 'pin' ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>Spatial Pin: {selected.pin.room_id}</strong>
            <span className={`pill pill-${selected.pin.status === 'open' ? 'edit' : 'approved'}`}>
              {selected.pin.status}
            </span>
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            ({selected.pin.x}, {selected.pin.y}, z={selected.pin.elevation})
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Category</span>
            <select
              value={selected.pin.category}
              onChange={(e) => {
                const updated = { ...selected.pin, category: e.target.value };
                setSelected({ kind: 'pin', id: updated.id, pin: updated });
                void ledgerApi.saveLevelPin(updated);
              }}
            >
              <option value="layout">Layout / Flow</option>
              <option value="sightline">Sightline / Telegraph</option>
              <option value="lighting">Lighting / Mood</option>
              <option value="combat">Encounter / Spawn</option>
              <option value="clearance">Clearance / Stuck Spot</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Feedback for Agent</span>
            <textarea
              rows={4}
              value={selected.pin.note}
              onChange={(e) => {
                const updated = { ...selected.pin, note: e.target.value };
                setSelected({ kind: 'pin', id: updated.id, pin: updated });
                void ledgerApi.saveLevelPin(updated);
              }}
              placeholder="Describe layout, sightline, encounter, or lighting changes needed here…"
            />
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button onClick={() => void handleTeleport(selected.pin.x, selected.pin.y, 0.55)}>
              Teleport Bevy Here
            </button>
            <button onClick={() => void handleLiveCapture(`pin_${selected.pin.id}`, selected.pin.x, selected.pin.y, 0.55)}>
              Capture Metal View
            </button>
            <button
              onClick={() => {
                const nextStatus = selected.pin.status === 'open' ? 'resolved' : 'open';
                const updated: LevelPin = { ...selected.pin, status: nextStatus };
                setSelected({ kind: 'pin', id: updated.id, pin: updated });
                void ledgerApi.saveLevelPin(updated);
              }}
            >
              {selected.pin.status === 'open' ? 'Mark Resolved' : 'Re-Open'}
            </button>
            <button
              onClick={async () => {
                await ledgerApi.removeLevelPin(selected.pin.id);
                setSelected(null);
              }}
            >
              Delete Pin
            </button>
          </div>
        </>
      ) : selected ? (
        <>
          <div>
            <strong style={{ textTransform: 'capitalize' }}>
              {selected.kind}: {selected.id}
            </strong>
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              ({Math.round(selected.x)}, {Math.round(selected.y)}, z={selected.elevation})
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="primary" onClick={() => void handleTeleport(selected.x, selected.y, 0.6)}>
              Teleport Bevy Camera
            </button>
            <button onClick={() => void handleLiveCapture(`inspect_${selected.id}`, selected.x, selected.y, 0.6)}>
              Capture Metal View
            </button>
          </div>
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 8,
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 5,
              fontSize: 11,
              overflow: 'auto',
              maxHeight: 220,
              color: 'var(--text-secondary)',
            }}
          >
            {JSON.stringify(selected.data, null, 2)}
          </pre>
        </>
      ) : (
        <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
          Click any room, wall, torch, shortcut gate, secret wall, or enemy spawn to inspect its real RON properties or drive the live Bevy camera.
        </div>
      )}

      {/* Latest Metal Screenshot Preview */}
      {activeCaptureUrl && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>
            Native Metal View Preview
          </div>
          <img
            src={activeCaptureUrl}
            alt="Metal capture"
            style={{
              width: '100%',
              borderRadius: 5,
              border: '1px solid var(--border-strong)',
              display: 'block',
            }}
          />
        </div>
      )}
    </div>
  );

  return <SplitInspector left={leftPane} center={centerPane} right={rightPane} />;
};
