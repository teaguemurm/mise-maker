import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import type { LevelDef, LevelPin, TuningFileDocument, TuningFileSummary } from '../shared/types.ts';
import { parseWorldGrid, type WorldGridMap } from '../shared/worldGrid.ts';
import type { StudioTabContext } from './registry.ts';
import { WorldGridView } from './WorldGridView.tsx';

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
  { key: 'torch', label: 'Lights', color: '#ff9438' },
  { key: 'spawn', label: 'Enemies', color: '#f85149' },
  { key: 'pickup', label: 'Pickups', color: '#a371f7' },
  { key: 'pin', label: 'Pins', color: '#f0883e' },
  { key: 'telemetry', label: 'Playtest Trail', color: '#3fb950' },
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

export const LevelBlueprintTab: React.FC<StudioTabContext> = ({ config, ledgerApi, bevyApi, toolRoot, onSelectTab }) => {
  const [levels, setLevels] = useState<LevelRecord[]>([]);
  const [gridMaps, setGridMaps] = useState<WorldGridMap[]>([]);
  const [activeMapKey, setActiveMapKey] = useState('');
  const [jumpDefaults, setJumpDefaults] = useState<{ peakPx: number; spanPx: number } | undefined>(undefined);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadHint, setLoadHint] = useState<string | undefined>(undefined);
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
  const [statusNote, setStatusNote] = useState('');
  const ctxMenu = useContextMenu();

  const setupBundle = useMemo(
    () => buildLabSetupBundle('levels', config, toolRoot),
    [config, toolRoot]
  );

  const handleCopySetup = async () => {
    await copyPromptText(setupBundle.primaryPrompt);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const loadLevels = useCallback(async () => {
    try {
      const [resp, filesResp] = await Promise.all([
        fetch('/api/data/levels'),
        fetch('/api/data/all'),
      ]);

      let roomLevels: LevelRecord[] = [];
      if (resp.ok) {
        const json = (await resp.json()) as { levels?: LevelRecord[]; captures?: CaptureItem[]; hint?: string };
        // Filter strictly to valid Room Blueprint LevelDef entries
        roomLevels = (json.levels || []).filter(
          (l) => l.data && Array.isArray(l.data.rooms) && Array.isArray(l.data.walls)
        );
        setLevels(roomLevels);
        setCaptures(json.captures || []);
        setLoadHint(json.hint);
        if (roomLevels.length && !selectedPath) {
          setSelectedPath(roomLevels[0].path);
        }
        if (json.captures?.length && !activeCaptureUrl) {
          setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(json.captures[0].rel)}`);
        }
      }

      const discoveredGrids: WorldGridMap[] = [];
      if (filesResp.ok) {
        const listJson = (await filesResp.json()) as { files?: TuningFileSummary[] };
        const allFiles = listJson.files || [];
        const mapCandidates = allFiles.filter(
          (f) => /(level|map|board|puzzle|stage|arena|grid)/i.test(f.rel) || f.ext === 'tmj' || f.ext === 'ldtk'
        );
        for (const f of mapCandidates.slice(0, 25)) {
          try {
            const r = await fetch(`/api/data/file?path=${encodeURIComponent(f.rel)}`);
            if (!r.ok) continue;
            const doc = (await r.json()) as TuningFileDocument;
            if (doc.mode !== 'structured') continue;
            const parsed = parseWorldGrid(f.rel, doc.data);
            if (parsed) discoveredGrids.push(parsed);
          } catch {
            // ignore
          }
        }
        // Optional jump physics lookup from data/movement.*
        const moveFile = allFiles.find((f) => /(movement|physics|player)/i.test(f.name));
        if (moveFile) {
          try {
            const mr = await fetch(`/api/data/file?path=${encodeURIComponent(moveFile.rel)}`);
            if (mr.ok) {
              const mdoc = (await mr.json()) as TuningFileDocument;
              if (mdoc.mode === 'structured' && mdoc.data && typeof mdoc.data === 'object') {
                const d = mdoc.data as Record<string, unknown>;
                const g = Number(d.gravity ?? 1400);
                const v0 =
                  typeof d.jump_height === 'number'
                    ? Math.sqrt(2 * g * d.jump_height)
                    : Number(d.jump_velocity ?? d.jump_speed ?? 520);
                const spd = Number(d.move_speed ?? d.max_speed ?? 240);
                const fallMult = Number(d.fall_gravity_multiplier ?? d.fall_multiplier ?? 1.35);
                if (g > 0 && v0 > 0 && spd > 0) {
                  const peak = (v0 * v0) / (2 * g);
                  const totalAir = v0 / g + Math.sqrt((2 * peak) / (g * Math.max(0.5, fallMult)));
                  setJumpDefaults({ peakPx: Math.round(peak), spanPx: Math.round(spd * totalAir) });
                }
              }
            }
          } catch {
            // ignore
          }
        }
      }
      setGridMaps(discoveredGrids);

      setActiveMapKey((prev) => {
        if (prev) return prev;
        if (roomLevels.length > 0) return `room::${roomLevels[0].path}`;
        if (discoveredGrids.length > 0) return `grid::${discoveredGrids[0].fileRel}`;
        return '';
      });
    } finally {
      setLoaded(true);
    }
  }, [selectedPath, activeCaptureUrl]);

  useEffect(() => {
    void loadLevels();
  }, [loadLevels]);

  const level = useMemo(
    () => (levels.find((l) => l.path === selectedPath) || levels[0])?.data || null,
    [levels, selectedPath]
  );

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
        label: `${sp.enemy_id.replace(/_/g, ' ')} (${sp.room_id.replace(/_/g, ' ')})`,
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
        label: t.id.replace(/^t_/, '').replace(/_/g, ' '),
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
        label: g.id.replace(/_/g, ' '),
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
        label: sw.id.replace(/_/g, ' '),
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
        label: w.id.replace(/_/g, ' '),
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

  const dropPinAtWorld = async (x: number, y: number) => {
    if (!level) return;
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
  };

  const openMapContextMenu = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!level) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * bounds.w;
    const sy = ((e.clientY - rect.top) / rect.height) * bounds.h;
    const { x, y } = toWorld(sx, sy);
    const hit = findRoomAt(x, y);
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'drop-pin',
          label: `Drop Review Pin Here`,
          onSelect: () => dropPinAtWorld(x, y),
        },
        {
          id: 'focus-cam',
          label: 'Focus Live Camera Here',
          disabled: !bevyApi.connected,
          separatorBefore: true,
          onSelect: () => handleFocusCamera(x, y, 0.65),
        },
        {
          id: 'tp-player',
          label: 'Teleport Player Here',
          disabled: !bevyApi.connected,
          onSelect: () => handleMovePlayer(x, y),
        },
        {
          id: 'copy-coords',
          label: `Copy World (${Math.round(x)}, ${Math.round(y)})`,
          separatorBefore: true,
          onSelect: () => void copyClipboardText(`(${Math.round(x)}, ${Math.round(y)})`),
        },
      ],
      `${hit.id.replace(/_/g, ' ')} · (${Math.round(x)}, ${Math.round(y)})`
    );
  };

  const openPinContextMenu = (e: React.MouseEvent, p: LevelPin) => {
    setSelected({ kind: 'pin', id: p.id, pin: p });
    const nextStatus: LevelPin['status'] = p.status === 'open' ? 'resolved' : 'open';
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'toggle-pin',
          label: p.status === 'open' ? 'Mark Resolved' : 'Re-Open Pin',
          onSelect: async () => {
            const updated: LevelPin = { ...p, status: nextStatus };
            setSelected({ kind: 'pin', id: updated.id, pin: updated });
            await ledgerApi.saveLevelPin(updated);
          },
        },
        {
          id: 'focus-cam',
          label: 'Focus Live Camera',
          disabled: !bevyApi.connected,
          onSelect: () => handleFocusCamera(p.x, p.y, 0.55),
        },
        {
          id: 'copy-pin',
          label: `Copy World (${Math.round(p.x)}, ${Math.round(p.y)})`,
          separatorBefore: true,
          onSelect: () => void copyClipboardText(`(${Math.round(p.x)}, ${Math.round(p.y)})`),
        },
        {
          id: 'delete-pin',
          label: 'Delete Pin',
          confirmLabel: 'Click again to delete',
          danger: true,
          separatorBefore: true,
          onSelect: async () => {
            await ledgerApi.removeLevelPin(p.id);
            if (selected?.kind === 'pin' && selected.id === p.id) setSelected(null);
          },
        },
      ],
      `${p.room_id.replace(/_/g, ' ')} (${p.category})`
    );
  };

  const openEntityContextMenu = (e: React.MouseEvent, ent: MapEntityItem) => {
    if (!level) return;
    setSelected({ kind: 'entity', entity: ent });
    const key = entityReviewKey(level.id, ent.kind, ent.id);
    const curStatus = ledgerApi.ledger.level_entity_reviews[key]?.status || 'unreviewed';
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'approve',
          label: 'Approve',
          checked: curStatus === 'approved',
          onSelect: () => ledgerApi.setLevelEntityVerdict({ key, status: 'approved' }),
        },
        {
          id: 'edit',
          label: 'Tweak',
          checked: curStatus === 'edit',
          onSelect: () => ledgerApi.setLevelEntityVerdict({ key, status: 'edit' }),
        },
        {
          id: 'redo',
          label: 'Replace',
          checked: curStatus === 'redo',
          onSelect: () => ledgerApi.setLevelEntityVerdict({ key, status: 'redo' }),
        },
        {
          id: 'focus-cam',
          label: 'Focus Live Camera',
          disabled: !bevyApi.connected,
          separatorBefore: true,
          onSelect: () => handleFocusCamera(ent.x, ent.y, 0.6),
        },
        {
          id: 'copy-id',
          label: 'Copy Entity ID',
          separatorBefore: true,
          onSelect: () => void copyClipboardText(ent.id),
        },
      ],
      ent.label
    );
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

  const handleFocusCamera = async (x: number, y: number, targetZoom = 0.65) => {
    const ok = await bevyApi.teleportCamera(x, y, targetZoom);
    setStatusNote(ok ? `Camera focused (${Math.round(x)}, ${Math.round(y)})` : 'Start the game (Play) to focus live camera');
  };

  const handleMovePlayer = async (x: number, y: number) => {
    const ok = await bevyApi.teleportPlayer(x, y);
    setStatusNote(ok ? `Player moved to (${Math.round(x)}, ${Math.round(y)})` : 'Start the game (Play) to move player');
  };

  const handleTakeScreenshot = async (name: string, x?: number, y?: number, targetZoom = 0.65) => {
    const rel = await bevyApi.captureView(name, x, y, targetZoom);
    if (rel) {
      window.setTimeout(async () => {
        await loadLevels();
        setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(rel)}?t=${Date.now()}`);
        setStatusNote(`Saved screenshot: ${name}`);
      }, 650);
    } else {
      setStatusNote('Start the game or click Take Screenshots in the bottom bar');
    }
  };

  const debugState = bevyApi.snapshot?.debug;
  const telemetry = bevyApi.telemetry;
  const anyDebugOn = Boolean(debugState?.paused || debugState?.show_gizmos || debugState?.god_mode);
  const hiddenLayerCount = Object.values(visibleLayers).filter((v) => !v).length;

  const telemetryPolylinePoints = useMemo(() => {
    if (!telemetry?.breadcrumbs?.length) return '';
    return telemetry.breadcrumbs.map((b) => `${toSvgX(b.x)},${toSvgY(b.y)}`).join(' ');
  }, [telemetry, bounds]);

  const leftPane = (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Areas
        </div>
        {levels.map((l) => (
          <button
            key={l.path}
            className={l.path === selectedPath ? 'active' : 'ghost'}
            onClick={() => {
              setSelectedPath(l.path);
              setSelected(null);
            }}
            style={{ width: '100%', justifyContent: 'space-between', padding: '6px 8px', marginBottom: 3 }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.data.name}</span>
          </button>
        ))}
      </div>

      {/* Filterable Objects Explorer */}
      {level && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Objects ({filteredEntities.length})
            </span>
            <button
              className="ghost"
              onClick={() => setSelected(null)}
              style={{ fontSize: 11, padding: '2px 6px' }}
            >
              Area Notes
            </button>
          </div>
          <input
            type="search"
            value={entitySearch}
            onChange={(e) => setEntitySearch(e.target.value)}
            placeholder="Filter objects…"
            style={{ width: '100%' }}
          />
          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
            {filteredEntities.map((ent) => {
              const isSel =
                selected?.kind === 'entity' &&
                selected.entity.kind === ent.kind &&
                selected.entity.id === ent.id;
              const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, ent.kind, ent.id)];
              return (
                <button
                  key={`${ent.kind}-${ent.id}`}
                  className={isSel ? 'active' : 'ghost'}
                  onClick={() => setSelected({ kind: 'entity', entity: ent })}
                  onContextMenu={(e) => openEntityContextMenu(e, ent)}
                  style={{ justifyContent: 'space-between', textAlign: 'left', padding: '5px 8px' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', marginRight: 6, textTransform: 'capitalize' }}>
                      {ent.kind === 'torch' ? 'light' : ent.kind === 'spawn' ? 'enemy' : ent.kind}
                    </span>
                    {ent.label}
                  </span>
                  {rev && (rev.status !== 'unreviewed' || rev.note.trim()) ? (
                    <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                      {rev.status}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Spatial Pins */}
      {levelPins.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>
            Pins ({levelPins.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 96, overflowY: 'auto' }}>
            {levelPins.map((p) => (
              <button
                key={p.id}
                className={selected?.kind === 'pin' && selected.id === p.id ? 'active' : 'ghost'}
                onClick={() => setSelected({ kind: 'pin', id: p.id, pin: p })}
                onContextMenu={(e) => openPinContextMenu(e, p)}
                style={{ justifyContent: 'space-between', textAlign: 'left', padding: '4px 7px', fontSize: 11 }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.room_id.replace(/_/g, ' ')} ({p.category})
                </span>
                <span className={`pill pill-${p.status === 'open' ? 'edit' : 'approved'}`} style={{ fontSize: 9 }}>
                  {p.status}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Screenshots */}
      {captures.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>
            Screenshots ({captures.length})
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {captures.map((c) => (
              <button
                key={c.rel}
                className="ghost"
                onClick={() => setActiveCaptureUrl(`/api/files/capture/${encodeURIComponent(c.rel)}?t=${c.mtimeMs}`)}
                style={{
                  fontSize: 11,
                  padding: '2px 7px',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {c.name.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const centerPane = level ? (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      <CanvasStage
        backdrop={backdrop}
        onBackdropChange={setBackdrop}
        zoom={zoom}
        onZoomChange={setZoom}
        leftToolbar={
          <>
            <PopoverMenu
              label={hiddenLayerCount > 0 ? `Layers (${LAYER_LABELS.length - hiddenLayerCount}/${LAYER_LABELS.length})` : 'Layers'}
              active={hiddenLayerCount > 0 || elevationFilter !== 'all'}
              width={220}
            >
              <div style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                Floor Level
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                {(
                  [
                    ['all', 'All'],
                    [0, 'Ground'],
                    [1, 'Raised'],
                  ] as const
                ).map(([el, lbl]) => (
                  <button
                    key={String(el)}
                    className={elevationFilter === el ? 'active' : ''}
                    onClick={() => setElevationFilter(el)}
                    style={{ flex: 1, justifyContent: 'center', fontSize: 11, padding: '3px 0' }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div
                style={{
                  fontSize: 10,
                  textTransform: 'uppercase',
                  color: 'var(--text-muted)',
                  borderTop: '1px solid var(--border-subtle)',
                  paddingTop: 8,
                }}
              >
                Visible Layers
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {LAYER_LABELS.map(({ key, label, color }) => (
                  <label
                    key={key}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}
                  >
                    <input
                      type="checkbox"
                      checked={visibleLayers[key]}
                      onChange={() => toggleLayer(key)}
                    />
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: color,
                        display: 'inline-block',
                      }}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </PopoverMenu>

            <PopoverMenu
              label="Live Controls"
              active={anyDebugOn}
              dotColor={bevyApi.connected ? (anyDebugOn ? 'var(--accent)' : 'var(--status-approved)') : undefined}
              width={230}
              title="Live playtest overrides (active when game is running)"
            >
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {bevyApi.connected ? 'Connected to running game' : 'Launch the game (Play) to use live controls'}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                <button
                  disabled={!bevyApi.connected}
                  className={debugState?.paused ? 'active' : ''}
                  onClick={() => void bevyApi.setDebug({ paused: !debugState?.paused })}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  {debugState?.paused ? '▶ Resume' : '⏸ Pause'}
                </button>
                <button
                  disabled={!bevyApi.connected}
                  onClick={() => void bevyApi.stepFrame(1)}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  Step +1f
                </button>
                <button
                  disabled={!bevyApi.connected}
                  className={debugState?.show_gizmos ? 'active' : ''}
                  onClick={() => void bevyApi.setDebug({ show_gizmos: !debugState?.show_gizmos })}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  Debug Overlays
                </button>
                <button
                  disabled={!bevyApi.connected}
                  className={debugState?.god_mode ? 'active' : ''}
                  onClick={() => void bevyApi.setDebug({ god_mode: !debugState?.god_mode })}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  Invincible
                </button>
                <button
                  disabled={!bevyApi.connected}
                  onClick={() => void bevyApi.refillVitals()}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  Refill Health
                </button>
                <button
                  disabled={!bevyApi.connected}
                  onClick={() => void bevyApi.respawnEnemies()}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  Respawn Foes
                </button>
              </div>
              <div style={{ display: 'flex', gap: 5, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                <button
                  disabled={!bevyApi.connected}
                  onClick={() => void bevyApi.callRpc('director/teleport_camera', { follow_player: true })}
                  style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
                >
                  Follow Player
                </button>
                <button
                  disabled={!bevyApi.connected && !telemetry?.breadcrumbs?.length}
                  onClick={() => void bevyApi.clearTelemetry()}
                  style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
                >
                  Clear Trail
                </button>
              </div>
            </PopoverMenu>

            <button
              className={pinMode ? 'primary' : 'ghost'}
              onClick={() => setPinMode((v) => !v)}
              style={{ padding: '4px 8px', fontSize: 12 }}
              title="Click on the map (or Shift+Click anytime) to place a spatial note"
            >
              {pinMode ? 'Click Map to Place Pin…' : '+ Drop Pin'}
            </button>

            {statusNote && (
              <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {statusNote}
              </span>
            )}
          </>
        }
        toolbarExtra={
          level.camera_bookmarks.length > 0 ? (
            <PopoverMenu label="Cameras" align="right" width={190}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                Focus Camera On
              </div>
              {level.camera_bookmarks.map((bm) => (
                <button
                  key={bm.name}
                  className="ghost"
                  onClick={() => void handleFocusCamera(bm.x, bm.y, bm.zoom)}
                  style={{ justifyContent: 'flex-start', fontSize: 12, textTransform: 'capitalize' }}
                >
                  {bm.name.replace(/_/g, ' ')}
                </button>
              ))}
            </PopoverMenu>
          ) : null
        }
      >
        <svg
          width={Math.min(640, Math.round(bounds.w * 0.6))}
          height={Math.min(460, Math.round(bounds.h * 0.6))}
          viewBox={`0 0 ${bounds.w} ${bounds.h}`}
          onClick={(e) => void handleSvgClick(e)}
          onContextMenu={(e) => openMapContextMenu(e)}
          style={{
            background: '#0a0c10',
            border: '1px solid var(--border-subtle)',
            borderRadius: 8,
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
                    fill={r.elevation > 0 ? 'rgba(240, 136, 62, 0.18)' : 'rgba(104, 116, 139, 0.18)'}
                    stroke={
                      isSel
                        ? '#f0883e'
                        : rev && rev.status !== 'unreviewed'
                        ? '#58d1eb'
                        : r.elevation > 0
                        ? '#d29922'
                        : '#3e475c'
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
                  fill="#262c3a"
                  stroke={isSel ? '#58d1eb' : '#161922'}
                  strokeWidth={isSel ? 3 : 1}
                  onClick={(e) => {
                    if (pinMode || e.shiftKey) return;
                    e.stopPropagation();
                    selectEntityById('wall', w.id);
                  }}
                />
              );
            })}

          {/* Gates */}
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
                  fill="rgba(227, 179, 65, 0.52)"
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

          {/* Secrets */}
          {visibleLayers.secret &&
            level.secret_walls.map((sw) => (
              <rect
                key={sw.id}
                x={toSvgX(sw.x)}
                y={toSvgY(sw.y + sw.height)}
                width={sw.width}
                height={sw.height}
                fill="rgba(88, 209, 235, 0.32)"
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

          {/* Lights */}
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
                    fill="rgba(255, 148, 56, 0.10)"
                    stroke={isSel ? '#ffffff' : 'rgba(255, 148, 56, 0.30)'}
                    strokeWidth={isSel ? 2 : 1}
                  />
                  <circle
                    cx={toSvgX(t.x)}
                    cy={toSvgY(t.y)}
                    r={7}
                    fill="#ff9438"
                    stroke={rev && rev.status !== 'unreviewed' ? '#58d1eb' : '#0a0c10'}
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
                <rect
                  key={pk.id}
                  x={toSvgX(pk.x) - 8}
                  y={toSvgY(pk.y) - 8}
                  width={16}
                  height={16}
                  rx={3}
                  fill="#a371f7"
                  stroke={isSel ? '#fff' : '#0a0c10'}
                  strokeWidth={2}
                  onClick={(e) => {
                    if (pinMode || e.shiftKey) return;
                    e.stopPropagation();
                    selectEntityById('pickup', pk.id);
                  }}
                />
              );
            })}

          {/* Enemies */}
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
                    fontFamily="sans-serif"
                  >
                    {sp.enemy_id.replace(/_/g, ' ')}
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

          {/* Playtest Trail */}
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
                      stroke="#0a0c10"
                      strokeWidth={2}
                    />
                    <text x={sx - 4} y={sy + 4} fill="#0a0c10" fontSize="11" fontWeight="bold">
                      {isDanger ? '×' : isParry ? '★' : '◆'}
                    </text>
                  </g>
                );
              })}
            </g>
          )}

          {/* Live Player & Camera */}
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
                    fontFamily="sans-serif"
                    style={{ paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 3 }}
                  >
                    {r.name}
                  </text>
                ))}
            </g>
          )}

          {/* Spatial Pins */}
          {visibleLayers.pin &&
            levelPins.map((p) => (
              <g
                key={p.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelected({ kind: 'pin', id: p.id, pin: p });
                }}
                onContextMenu={(e) => openPinContextMenu(e, p)}
                style={{ cursor: 'pointer' }}
              >
                <circle
                  cx={toSvgX(p.x)}
                  cy={toSvgY(p.y)}
                  r={11}
                  fill={p.status === 'open' ? '#f0883e' : '#3fb950'}
                  stroke="#0a0c10"
                  strokeWidth={2.5}
                />
                <text x={toSvgX(p.x) - 4} y={toSvgY(p.y) + 4} fill="#0a0c10" fontSize="13" fontWeight="bold">
                  !
                </text>
              </g>
            ))}
        </svg>
      </CanvasStage>
    </div>
  ) : (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading world map…</div>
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
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>Pin · {selected.pin.room_id.replace(/_/g, ' ')}</strong>
            <span className={`pill pill-${selected.pin.status === 'open' ? 'edit' : 'approved'}`}>
              {selected.pin.status}
            </span>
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
              <option value="layout">Layout &amp; Flow</option>
              <option value="sightline">Sightline &amp; Telegraph</option>
              <option value="lighting">Lighting &amp; Mood</option>
              <option value="combat">Encounter &amp; Pacing</option>
              <option value="clearance">Movement Clearance</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Notes for Agent</span>
            <textarea
              rows={4}
              value={selected.pin.note}
              onChange={(e) => {
                const updated = { ...selected.pin, note: e.target.value };
                setSelected({ kind: 'pin', id: updated.id, pin: updated });
                void ledgerApi.saveLevelPin(updated);
              }}
              placeholder="Describe layout, lighting, or encounter changes needed here…"
            />
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button onClick={() => void handleFocusCamera(selected.pin.x, selected.pin.y, 0.55)}>
              Focus Camera
            </button>
            <button disabled={!bevyApi.connected} onClick={() => void handleMovePlayer(selected.pin.x, selected.pin.y)}>
              Move Player Here
            </button>
            <button onClick={() => void handleTakeScreenshot(`pin_${selected.pin.id}`, selected.pin.x, selected.pin.y, 0.55)}>
              Screenshot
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
              className="ghost"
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
        <VerdictPanel
          title={selected.entity.label}
          subtitle={`${selected.entity.kind === 'torch' ? 'Light' : selected.entity.kind === 'spawn' ? 'Enemy' : selected.entity.kind} · ${
            selected.entity.elevation > 0 ? 'Raised floor' : 'Ground floor'
          }`}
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  onClick={() => void handleFocusCamera(selected.entity.x, selected.entity.y, 0.6)}
                >
                  Focus Camera
                </button>
                <button
                  disabled={!bevyApi.connected}
                  onClick={() => void handleMovePlayer(selected.entity.x, selected.entity.y)}
                >
                  Move Player Here
                </button>
                <button
                  onClick={() =>
                    void handleTakeScreenshot(
                      `inspect_${selected.entity.id}`,
                      selected.entity.x,
                      selected.entity.y,
                      0.6
                    )
                  }
                >
                  Screenshot
                </button>
              </div>
              <Disclosure title="Technical Details">
                <pre
                  className="mono"
                  style={{
                    margin: 0,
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
              </Disclosure>
            </div>
          }
        />
      ) : (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <strong>Area Notes</strong>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              {level?.name || 'Select an area'}
            </div>
          </div>
          <textarea
            rows={5}
            value={(level && ledgerApi.ledger.level_general_feedback?.[level.id]) || ''}
            onChange={(e) => {
              if (level) void ledgerApi.setLevelGeneralFeedback(level.id, e.target.value);
            }}
            placeholder="Overall notes on pacing, sightlines, difficulty, or atmosphere for this area…"
          />

          {telemetry && Object.keys(telemetry.room_dwell_secs || {}).length > 0 && (
            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                Playtest Time by Room
              </div>
              <div className="mono" style={{ fontSize: 11, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {Object.entries(telemetry.room_dwell_secs)
                  .sort((a, b) => b[1] - a[1])
                  .map(([roomId, secs]) => (
                    <div key={roomId} style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>{roomId.replace(/_/g, ' ')}</span>
                      <span style={{ color: 'var(--accent-cyan)' }}>{secs.toFixed(1)}s</span>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {activeCaptureUrl && (
        <div style={{ padding: '0 14px 14px', borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
            Game Preview
          </div>
          <img
            src={activeCaptureUrl}
            alt="Game preview"
            style={{
              width: '100%',
              borderRadius: 6,
              border: '1px solid var(--border-subtle)',
              display: 'block',
            }}
          />
        </div>
      )}
    </div>
  );

  const allMapOptions = useMemo(
    () => [
      ...levels.map((l) => ({ key: `room::${l.path}`, label: l.data.name || l.path, kindBadge: 'Rooms' })),
      ...gridMaps.map((g) => ({
        key: `grid::${g.fileRel}`,
        label: g.name,
        kindBadge: g.mode === 'tactical-hex' ? 'Hex' : g.mode === 'tactical-square' ? 'Grid' : 'Tilemap',
      })),
    ],
    [levels, gridMaps]
  );

  const selectedGridMap = useMemo(() => {
    if (activeMapKey.startsWith('grid::')) {
      const rel = activeMapKey.slice('grid::'.length);
      return gridMaps.find((g) => g.fileRel === rel) || null;
    }
    if (levels.length === 0 && gridMaps.length > 0) return gridMaps[0];
    return null;
  }, [activeMapKey, gridMaps, levels.length]);

  if (selectedGridMap) {
    return (
      <WorldGridView
        map={selectedGridMap}
        allMapOptions={allMapOptions}
        activeMapKey={`grid::${selectedGridMap.fileRel}`}
        onSelectMapKey={(key) => {
          setActiveMapKey(key);
          if (key.startsWith('room::')) setSelectedPath(key.slice('room::'.length));
        }}
        ledgerApi={ledgerApi}
        jumpDefaults={jumpDefaults}
        onCopySetupPrompt={() => void handleCopySetup()}
        copiedPrompt={copiedPrompt}
      />
    );
  }

  if (loaded && levels.length === 0 && gridMaps.length === 0) {
    return (
      <LabEmptyState
        title="2D World & Grid — No Maps or Boards Found"
        description="Inspect 2D tilemaps & side-scroller levels (Tiled .tmj, LDtk .ldtk, or simple JSON with a Jump-Arc clearance ruler), square/hex tactical & puzzle grids, or top-down room blueprints — all sharing spatial feedback pins."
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

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={265} rightWidth={315} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
