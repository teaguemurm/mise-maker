import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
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

type EntityKind = 'room' | 'wall' | 'gate' | 'secret' | 'torch' | 'spawn' | 'pickup';
type LayerKey = EntityKind | 'pin' | 'telemetry';

const LAYER_LABELS: Array<{ key: LayerKey; label: string; color: string }> = [
  { key: 'room', label: 'Rooms', color: '#9aa6bc' },
  { key: 'wall', label: 'Walls', color: '#68748b' },
  { key: 'gate', label: 'Gates', color: '#e3b341' },
  { key: 'secret', label: 'Secrets', color: '#58d1eb' },
  { key: 'torch', label: 'Torches', color: '#ff9438' },
  { key: 'spawn', label: 'Spawns', color: '#f85149' },
  { key: 'pickup', label: 'Pickups', color: '#a371f7' },
  { key: 'pin', label: 'Pins', color: '#f0883e' },
  { key: 'telemetry', label: 'Telemetry', color: '#3fb950' },
];

interface MapEntityItem {
  kind: EntityKind;
  id: string;
  label: string;
  x: number;
  y: number;
  elevation: number;
  data: Record<string, unknown>;
}

type SelectedMapEntity =
  | { kind: 'entity'; entity: MapEntityItem }
  | { kind: 'pin'; id: string; pin: LevelPin };

export const LevelBlueprintTab: React.FC<StudioTabContext> = ({ ledgerApi, bevyApi, runAction }) => {
  const [levels, setLevels] = useState<LevelRecord[]>([]);
  const [captures, setCaptures] = useState<CaptureItem[]>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [elevationFilter, setElevationFilter] = useState<'all' | 0 | 1>('all');
  const [entitySearch, setEntitySearch] = useState('');
  const [visibleLayers, setVisibleLayers] = useState<Record<LayerKey, boolean>>({
    room: true,
    wall: true,
    gate: true,
    secret: true,
    torch: true,
    spawn: true,
    pickup: true,
    pin: true,
    telemetry: true,
  });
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

  // Unified flat list of all selectable level entities for filtered exploration
  const allEntities = useMemo<MapEntityItem[]>(() => {
    if (!level) return [];
    const list: MapEntityItem[] = [];
    for (const r of level.rooms) {
      list.push({
        kind: 'room',
        id: r.id,
        label: r.name,
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
        elevation: r.elevation,
        data: r as unknown as Record<string, unknown>,
      });
    }
    for (const sp of level.spawns) {
      list.push({
        kind: 'spawn',
        id: sp.id,
        label: `${sp.enemy_id} (${sp.room_id})`,
        x: sp.x,
        y: sp.y,
        elevation: sp.elevation,
        data: sp as unknown as Record<string, unknown>,
      });
    }
    for (const pk of level.pickups) {
      list.push({
        kind: 'pickup',
        id: pk.id,
        label: pk.label,
        x: pk.x,
        y: pk.y,
        elevation: pk.elevation,
        data: pk as unknown as Record<string, unknown>,
      });
    }
    for (const t of level.torches) {
      list.push({
        kind: 'torch',
        id: t.id,
        label: `Torch ${t.id}`,
        x: t.x,
        y: t.y,
        elevation: 0,
        data: t as unknown as Record<string, unknown>,
      });
    }
    for (const g of level.gates) {
      list.push({
        kind: 'gate',
        id: g.id,
        label: `Gate ${g.id}`,
        x: g.x + g.width / 2,
        y: g.y + g.height / 2,
        elevation: 0,
        data: g as unknown as Record<string, unknown>,
      });
    }
    for (const sw of level.secret_walls) {
      list.push({
        kind: 'secret',
        id: sw.id,
        label: `Secret ${sw.id}`,
        x: sw.x + sw.width / 2,
        y: sw.y + sw.height / 2,
        elevation: 0,
        data: sw as unknown as Record<string, unknown>,
      });
    }
    for (const w of level.walls) {
      list.push({
        kind: 'wall',
        id: w.id,
        label: `Wall ${w.id}`,
        x: w.x + w.width / 2,
        y: w.y + w.height / 2,
        elevation: w.elevation,
        data: w as unknown as Record<string, unknown>,
      });
    }
    return list;
  }, [level]);

  const filteredEntities = useMemo(() => {
    const q = entitySearch.trim().toLowerCase();
    return allEntities.filter((e) => {
      if (!visibleLayers[e.kind]) return false;
      if (elevationFilter !== 'all' && e.kind === 'room' && e.elevation !== elevationFilter) return false;
      if (q && !e.id.toLowerCase().includes(q) && !e.label.toLowerCase().includes(q) && !e.kind.includes(q)) {
        return false;
      }
      return true;
    });
  }, [allEntities, visibleLayers, elevationFilter, entitySearch]);

  const entityReviewKey = (lvlId: string, kind: EntityKind, id: string) => `${lvlId}::${kind}::${id}`;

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

  const toggleLayer = (k: LayerKey) => {
    setVisibleLayers((prev) => ({ ...prev, [k]: !prev[k] }));
  };

  const selectEntityById = (kind: EntityKind, id: string) => {
    const found = allEntities.find((e) => e.kind === kind && e.id === id);
    if (found) setSelected({ kind: 'entity', entity: found });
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

  const handleTeleportCam = async (x: number, y: number, targetZoom = 0.65) => {
    setBusyMsg(`Teleporting Bevy camera to (${Math.round(x)}, ${Math.round(y)})…`);
    const ok = await bevyApi.teleportCamera(x, y, targetZoom);
    setBusyMsg(ok ? `Camera teleported to (${Math.round(x)}, ${Math.round(y)})` : 'Bevy offline — click ▶ Play Game in header');
  };

  const handleTeleportPlayer = async (x: number, y: number) => {
    setBusyMsg(`Teleporting player to (${Math.round(x)}, ${Math.round(y)})…`);
    const ok = await bevyApi.teleportPlayer(x, y);
    setBusyMsg(ok ? `Player teleported to (${Math.round(x)}, ${Math.round(y)})` : 'Bevy offline — click ▶ Play Game in header');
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
      setBusyMsg('Bevy offline — use Capture Views button in header for batch capture');
    }
  };

  const debugState = bevyApi.snapshot?.debug;
  const telemetry = bevyApi.telemetry;

  const telemetryPolylinePoints = useMemo(() => {
    if (!telemetry?.breadcrumbs?.length) return '';
    return telemetry.breadcrumbs.map((b) => `${toSvgX(b.x)},${toSvgY(b.y)}`).join(' ');
  }, [telemetry, bounds]);

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <div>
        <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>
          Levels (data/levels/*.ron)
        </div>
        {levels.map((l) => (
          <button
            key={l.path}
            className={l.path === selectedPath ? 'active' : ''}
            onClick={() => {
              setSelectedPath(l.path);
              setSelected(null);
            }}
            style={{ width: '100%', justifyContent: 'space-between', marginBottom: 4 }}
          >
            <span>{l.data.name}</span>
          </button>
        ))}
      </div>

      {/* Filterable Entity Explorer */}
      {level && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
              Entities ({filteredEntities.length})
            </span>
            <button
              onClick={() => setSelected(null)}
              style={{ fontSize: 10, padding: '1px 6px' }}
              title="Show General Level Feedback"
            >
              General Notes
            </button>
          </div>
          <input
            type="search"
            value={entitySearch}
            onChange={(e) => setEntitySearch(e.target.value)}
            placeholder="Filter entities (torch, stalker, wall…)"
            style={{ width: '100%' }}
          />
          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
            {filteredEntities.map((ent) => {
              const isSel =
                selected?.kind === 'entity' &&
                selected.entity.kind === ent.kind &&
                selected.entity.id === ent.id;
              const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, ent.kind, ent.id)];
              return (
                <button
                  key={`${ent.kind}-${ent.id}`}
                  className={isSel ? 'active' : ''}
                  onClick={() => setSelected({ kind: 'entity', entity: ent })}
                  style={{ justifyContent: 'space-between', textAlign: 'left', padding: '5px 8px' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginRight: 5 }}>
                      [{ent.kind}]
                    </span>
                    {ent.label}
                  </span>
                  {rev && (rev.status !== 'unreviewed' || rev.note.trim()) ? (
                    <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                      {rev.status}
                    </span>
                  ) : (
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      z={ent.elevation}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Spatial Feedback Pins */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
          <span style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
            Spatial Pins ({levelPins.length})
          </span>
          <button
            className={pinMode ? 'primary' : ''}
            onClick={() => setPinMode((v) => !v)}
            style={{ padding: '2px 7px', fontSize: 11 }}
          >
            {pinMode ? 'Click Map…' : '+ Drop Pin'}
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 105, overflowY: 'auto' }}>
          {levelPins.map((p) => (
            <button
              key={p.id}
              className={selected?.kind === 'pin' && selected.id === p.id ? 'active' : ''}
              onClick={() => setSelected({ kind: 'pin', id: p.id, pin: p })}
              style={{ justifyContent: 'space-between', textAlign: 'left', padding: '4px 7px', fontSize: 11 }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                📍 {p.room_id} ({p.x},{p.y})
              </span>
              <span className={`pill pill-${p.status === 'open' ? 'edit' : 'approved'}`} style={{ fontSize: 9 }}>
                {p.status}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Metal Captures */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
        <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 5 }}>
          Metal Captures ({captures.length})
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {captures.map((c) => (
            <button
              key={c.rel}
              onClick={() => setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(c.rel)}?t=${c.mtimeMs}`)}
              style={{ fontSize: 11, padding: '2px 6px' }}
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
      {/* Layer Filter Bar + Live Director Debug Bar */}
      <div
        style={{
          padding: '6px 10px',
          background: '#10141c',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)', marginRight: 4 }}>
            Layers:
          </span>
          {LAYER_LABELS.map(({ key, label, color }) => {
            const on = visibleLayers[key];
            return (
              <button
                key={key}
                onClick={() => toggleLayer(key)}
                style={{
                  padding: '2px 7px',
                  fontSize: 11,
                  opacity: on ? 1 : 0.45,
                  borderColor: on ? color : 'var(--border-subtle)',
                  color: on ? color : 'var(--text-muted)',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Live Bevy Debug Bar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)', marginRight: 4 }}>
            Director Debug:
          </span>
          <button
            disabled={!bevyApi.connected}
            className={debugState?.paused ? 'active' : ''}
            onClick={() => void bevyApi.setDebug({ paused: !debugState?.paused })}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            {debugState?.paused ? '▶ Resume' : '⏸ Pause'}
          </button>
          <button
            disabled={!bevyApi.connected}
            onClick={() => void bevyApi.stepFrame(1)}
            style={{ padding: '2px 8px', fontSize: 11 }}
            title="Advance simulation by 1 frame while paused"
          >
            Step +1f
          </button>
          <button
            disabled={!bevyApi.connected}
            className={debugState?.show_gizmos ? 'active' : ''}
            onClick={() => void bevyApi.setDebug({ show_gizmos: !debugState?.show_gizmos })}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            Gizmos
          </button>
          <button
            disabled={!bevyApi.connected}
            className={debugState?.god_mode ? 'active' : ''}
            onClick={() => void bevyApi.setDebug({ god_mode: !debugState?.god_mode })}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            God Mode
          </button>
          <button
            disabled={!bevyApi.connected}
            onClick={() => void bevyApi.refillVitals()}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            Refill HP/STA
          </button>
          <button
            disabled={!bevyApi.connected}
            onClick={() => void bevyApi.respawnEnemies()}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            Respawn Enemies
          </button>
          <button
            disabled={!bevyApi.connected}
            onClick={() => void bevyApi.callRpc('director/teleport_camera', { follow_player: true })}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            Follow Player
          </button>
          <button
            disabled={!bevyApi.connected && !telemetry?.breadcrumbs?.length}
            onClick={() => void bevyApi.clearTelemetry()}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            Clear Trail
          </button>
        </div>
      </div>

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
            </>
          }
        >
          <svg
            width={Math.min(620, Math.round(bounds.w * 0.58))}
            height={Math.min(430, Math.round(bounds.h * 0.58))}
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
            {visibleLayers.room &&
              level.rooms
                .filter((r) => elevationFilter === 'all' || r.elevation === elevationFilter)
                .sort((a, b) => a.elevation - b.elevation)
                .map((r) => {
                  const isSel =
                    selected?.kind === 'entity' &&
                    selected.entity.kind === 'room' &&
                    selected.entity.id === r.id;
                  const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, 'room', r.id)];
                  return (
                    <rect
                      key={r.id}
                      x={toSvgX(r.x)}
                      y={toSvgY(r.y + r.height)}
                      width={r.width}
                      height={r.height}
                      fill={r.elevation > 0 ? 'rgba(240, 136, 62, 0.20)' : 'rgba(104, 116, 139, 0.22)'}
                      stroke={
                        isSel
                          ? '#f0883e'
                          : rev && rev.status !== 'unreviewed'
                          ? '#58d1eb'
                          : r.elevation > 0
                          ? '#d29922'
                          : '#434d63'
                      }
                      strokeWidth={isSel ? 4 : 2}
                      onClick={(e) => {
                        if (pinMode || e.shiftKey) return;
                        e.stopPropagation();
                        selectEntityById('room', r.id);
                      }}
                    />
                  );
                })}

            {/* Walls */}
            {visibleLayers.wall &&
              level.walls.map((w) => {
                const isSel =
                  selected?.kind === 'entity' &&
                  selected.entity.kind === 'wall' &&
                  selected.entity.id === w.id;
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
                      selectEntityById('wall', w.id);
                    }}
                  />
                );
              })}

            {/* Shortcut Gates */}
            {visibleLayers.gate &&
              level.gates.map((g) => (
                <g
                  key={g.id}
                  onClick={(e) => {
                    if (pinMode || e.shiftKey) return;
                    e.stopPropagation();
                    selectEntityById('gate', g.id);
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

            {/* Secret Walls */}
            {visibleLayers.secret &&
              level.secret_walls.map((sw) => (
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
                    selectEntityById('secret', sw.id);
                  }}
                />
              ))}

            {/* Torches */}
            {visibleLayers.torch &&
              level.torches.map((t) => {
                const isSel =
                  selected?.kind === 'entity' &&
                  selected.entity.kind === 'torch' &&
                  selected.entity.id === t.id;
                const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, 'torch', t.id)];
                return (
                  <g
                    key={t.id}
                    onClick={(e) => {
                      if (pinMode || e.shiftKey) return;
                      e.stopPropagation();
                      selectEntityById('torch', t.id);
                    }}
                  >
                    <circle
                      cx={toSvgX(t.x)}
                      cy={toSvgY(t.y)}
                      r={t.radius * 0.4}
                      fill="rgba(255, 148, 56, 0.12)"
                      stroke={isSel ? '#ffffff' : 'rgba(255, 148, 56, 0.35)'}
                      strokeWidth={isSel ? 2 : 1}
                    />
                    <circle
                      cx={toSvgX(t.x)}
                      cy={toSvgY(t.y)}
                      r={7}
                      fill="#ff9438"
                      stroke={rev && rev.status !== 'unreviewed' ? '#58d1eb' : '#0b0d12'}
                      strokeWidth={2}
                    />
                  </g>
                );
              })}

            {/* Pickups */}
            {visibleLayers.pickup &&
              level.pickups.map((pk) => {
                const isSel =
                  selected?.kind === 'entity' &&
                  selected.entity.kind === 'pickup' &&
                  selected.entity.id === pk.id;
                return (
                  <g
                    key={pk.id}
                    onClick={(e) => {
                      if (pinMode || e.shiftKey) return;
                      e.stopPropagation();
                      selectEntityById('pickup', pk.id);
                    }}
                  >
                    <rect
                      x={toSvgX(pk.x) - 8}
                      y={toSvgY(pk.y) - 8}
                      width={16}
                      height={16}
                      rx={3}
                      fill="#a371f7"
                      stroke={isSel ? '#fff' : '#0b0d12'}
                      strokeWidth={2}
                    />
                  </g>
                );
              })}

            {/* Enemy Spawns */}
            {visibleLayers.spawn &&
              level.spawns.map((sp) => {
                const isSel =
                  selected?.kind === 'entity' &&
                  selected.entity.kind === 'spawn' &&
                  selected.entity.id === sp.id;
                const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, 'spawn', sp.id)];
                return (
                  <g
                    key={sp.id}
                    onClick={(e) => {
                      if (pinMode || e.shiftKey) return;
                      e.stopPropagation();
                      selectEntityById('spawn', sp.id);
                    }}
                  >
                    <circle
                      cx={toSvgX(sp.x)}
                      cy={toSvgY(sp.y)}
                      r={11}
                      fill="#f85149"
                      stroke={isSel ? '#ffd43b' : rev && rev.status !== 'unreviewed' ? '#58d1eb' : '#fff'}
                      strokeWidth={isSel ? 3 : 2}
                    />
                    <text
                      x={toSvgX(sp.x) + 14}
                      y={toSvgY(sp.y) + 4}
                      fill="#ffb4af"
                      fontSize="12"
                      fontFamily="monospace"
                    >
                      {sp.enemy_id}
                    </text>
                  </g>
                );
              })}

            {/* Player Spawn */}
            <circle
              cx={toSvgX(level.player_spawn.x)}
              cy={toSvgY(level.player_spawn.y)}
              r={10}
              fill="#3fb950"
              stroke="#ffffff"
              strokeWidth={2}
            />

            {/* Playtest Telemetry Breadcrumb Path + Event Markers */}
            {visibleLayers.telemetry && telemetry && (
              <g pointerEvents="none">
                {telemetryPolylinePoints && (
                  <polyline
                    points={telemetryPolylinePoints}
                    fill="none"
                    stroke="#3fb950"
                    strokeWidth={3}
                    strokeOpacity={0.85}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {telemetry.events.map((ev, i) => {
                  const sx = toSvgX(ev.x);
                  const sy = toSvgY(ev.y);
                  const isDanger = ev.kind === 'damage_taken' || ev.kind === 'death';
                  const isParry = ev.kind === 'parry_success';
                  return (
                    <g key={i}>
                      <circle
                        cx={sx}
                        cy={sy}
                        r={isDanger ? 9 : 7}
                        fill={isDanger ? '#f85149' : isParry ? '#58d1eb' : '#ffd43b'}
                        stroke="#0b0d12"
                        strokeWidth={2}
                      />
                      <text x={sx - 4} y={sy + 4} fill="#0b0d12" fontSize="11" fontWeight="bold">
                        {isDanger ? '×' : isParry ? '★' : '◆'}
                      </text>
                    </g>
                  );
                })}
              </g>
            )}

            {/* Live Bevy Player & Camera */}
            {bevyApi.snapshot?.player && (
              <g pointerEvents="none">
                <circle
                  cx={toSvgX(bevyApi.snapshot.player.x)}
                  cy={toSvgY(bevyApi.snapshot.player.y)}
                  r={14}
                  fill="none"
                  stroke="#58d1eb"
                  strokeWidth={3}
                />
                <circle
                  cx={toSvgX(bevyApi.snapshot.camera.x)}
                  cy={toSvgY(bevyApi.snapshot.camera.y)}
                  r={5}
                  fill="#58d1eb"
                />
              </g>
            )}

            {/* Top-Layer Room Labels */}
            {visibleLayers.room && (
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
            )}

            {/* Spatial Review Pins */}
            {visibleLayers.pin &&
              levelPins.map((p) => (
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

      {/* Bottom Status + Camera Bookmarks */}
      <div
        style={{
          padding: '6px 10px',
          background: 'var(--bg-panel)',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        <div
          className="mono"
          style={{
            fontSize: 11,
            color: 'var(--text-secondary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {busyMsg ||
            (bevyApi.snapshot?.player
              ? `Live Bevy: Player (${Math.round(bevyApi.snapshot.player.x)}, ${Math.round(
                  bevyApi.snapshot.player.y
                )}, z=${bevyApi.snapshot.player.elevation}) • HP ${bevyApi.snapshot.player.hp} • ${
                  bevyApi.snapshot.player.weapon
                }${telemetry ? ` • Trail: ${telemetry.breadcrumbs.length} pts / ${telemetry.events.length} ev` : ''}`
              : 'Click any entity to inspect/comment, toggle layer pills above, or Shift+Click to drop a spatial pin.')}
        </div>
        {level.camera_bookmarks.length > 0 && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {level.camera_bookmarks.map((bm) => (
              <button
                key={bm.name}
                onClick={() => void handleTeleportCam(bm.x, bm.y, bm.zoom)}
                style={{ fontSize: 11, padding: '2px 7px', whiteSpace: 'nowrap' }}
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

  const selectedEntityRev =
    level && selected?.kind === 'entity'
      ? ledgerApi.ledger.level_entity_reviews[
          entityReviewKey(level.id, selected.entity.kind, selected.entity.id)
        ] || { status: 'unreviewed' as const, tags: [], note: '', updated_at: '' }
      : null;

  const rightPane = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {selected?.kind === 'pin' ? (
        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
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
            <button onClick={() => void handleTeleportCam(selected.pin.x, selected.pin.y, 0.55)}>
              Teleport Cam
            </button>
            <button onClick={() => void handleTeleportPlayer(selected.pin.x, selected.pin.y)}>
              Teleport Player
            </button>
            <button onClick={() => void handleLiveCapture(`pin_${selected.pin.id}`, selected.pin.x, selected.pin.y, 0.55)}>
              Capture View
            </button>
            <button
              onClick={() => {
                const nextStatus = selected.pin.status === 'open' ? 'resolved' : 'open';
                const updated: LevelPin = { ...selected.pin, status: nextStatus };
                setSelected({ kind: 'pin', id: updated.id, pin: updated });
                void ledgerApi.saveLevelPin(updated);
              }}
            >
              {selected.pin.status === 'open' ? 'Resolve' : 'Re-Open'}
            </button>
            <button
              onClick={async () => {
                await ledgerApi.removeLevelPin(selected.pin.id);
                setSelected(null);
              }}
            >
              Delete
            </button>
          </div>
        </div>
      ) : selected?.kind === 'entity' && level && selectedEntityRev ? (
        <>
          <VerdictPanel
            title={`${selected.entity.kind.toUpperCase()}: ${selected.entity.label}`}
            subtitle={`${selected.entity.id} • (${Math.round(selected.entity.x)}, ${Math.round(
              selected.entity.y
            )}, z=${selected.entity.elevation})`}
            modality="level_entity"
            showTargetTier={false}
            status={selectedEntityRev.status}
            tags={selectedEntityRev.tags}
            note={selectedEntityRev.note}
            onChange={(patch) =>
              void ledgerApi.setLevelEntityVerdict({
                key: entityReviewKey(level.id, selected.entity.kind, selected.entity.id),
                ...patch,
              })
            }
            extra={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className="primary"
                    onClick={() => void handleTeleportCam(selected.entity.x, selected.entity.y, 0.6)}
                  >
                    Teleport Cam
                  </button>
                  <button
                    disabled={!bevyApi.connected}
                    onClick={() => void handleTeleportPlayer(selected.entity.x, selected.entity.y)}
                  >
                    Teleport Player
                  </button>
                  <button
                    onClick={() =>
                      void handleLiveCapture(
                        `inspect_${selected.entity.id}`,
                        selected.entity.x,
                        selected.entity.y,
                        0.6
                      )
                    }
                  >
                    Capture View
                  </button>
                </div>
                <details>
                  <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--text-secondary)' }}>
                    Inspect RON Schema Properties
                  </summary>
                  <pre
                    className="mono"
                    style={{
                      margin: '6px 0 0',
                      padding: 8,
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 5,
                      fontSize: 10,
                      overflow: 'auto',
                      maxHeight: 170,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {JSON.stringify(selected.entity.data, null, 2)}
                  </pre>
                </details>
              </div>
            }
          />
        </>
      ) : (
        <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>General Level Feedback ({level?.id || '—'})</strong>
          <textarea
            rows={5}
            value={(level && ledgerApi.ledger.level_general_feedback?.[level.id]) || ''}
            onChange={(e) => {
              if (level) void ledgerApi.setLevelGeneralFeedback(level.id, e.target.value);
            }}
            placeholder="High-level notes on pacing, difficulty, flow, mood, or room connections for this level (auto-saved)…"
          />

          {telemetry && Object.keys(telemetry.room_dwell_secs || {}).length > 0 && (
            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
              <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>
                Playtest Room Dwell &amp; Events
              </div>
              <div className="mono" style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 3 }}>
                {Object.entries(telemetry.room_dwell_secs)
                  .sort((a, b) => b[1] - a[1])
                  .map(([roomId, secs]) => (
                    <div key={roomId} style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>{roomId}</span>
                      <span style={{ color: 'var(--accent-cyan)' }}>{secs.toFixed(1)}s</span>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {activeCaptureUrl && (
        <div style={{ padding: '0 12px 12px', borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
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
