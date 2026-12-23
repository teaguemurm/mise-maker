import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { DebouncedLedgerTextarea } from '../design/DebouncedLedgerTextarea.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { useWindowPointerDrag } from '../design/useWindowPointerDrag.ts';
import { Gizmo2D, type GizmoAxis } from '../design/Gizmo2D.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { ObjectPropertyEditor } from '../design/ObjectPropertyEditor.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { subscribeSse } from '../design/sseHub.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import { broadcastLiveTransform, saveStructuredDataFile } from '../shared/liveSceneSync.ts';
import {
  createUndoState,
  extractBasicProperties,
  parseSceneDocument,
  pushUndoState,
  redoStep,
  type SceneDocument,
  type UndoState,
  undoStep,
} from '../shared/sceneModel.ts';
import type { AssetGitStatus, LevelDef, LevelPin, TuningFileDocument, TuningFileSummary } from '../shared/types.ts';
import { parseWorldGrid, type WorldGridMap } from '../shared/worldGrid.ts';
import type { StudioTabContext } from './registry.ts';
import { Scene2DView } from './Scene2DView.tsx';
import {
  compileSceneReviewAlerts,
  SceneLevelNoteInspector,
  SceneMapSwitcher,
  SceneReviewQueueStrip,
  type SceneMapMatchInfo,
  type SceneMapOption,
  type SceneReviewAlert,
} from './SceneReviewControls.tsx';
import { WorldGridView } from './WorldGridView.tsx';

// Strictly lazy-loaded so 2D games never download Three.js at boot
const Scene3DView = React.lazy(() =>
  import('./Scene3DView.tsx').then((m) => ({ default: m.Scene3DView }))
);

function assetPreviewUrl(relPath: string): string {
  const clean = relPath.trim().replace(/^\/+/, '').replace(/^assets\//, '');
  return `/api/files/asset/${clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

function sanitizePatternId(prefix: string, raw: string): string {
  return `${prefix}_${raw.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

function rgbTintCss(rgb: [number, number, number] | undefined, alpha = 1): string {
  if (!rgb || rgb.length < 3) return `rgba(255, 255, 255, ${alpha})`;
  const norm = rgb.every((n) => n >= 0 && n <= 1.01);
  const to255 = (n: number) =>
    norm ? Math.round(Math.max(0, Math.min(1, n)) * 255) : Math.round(Math.max(0, Math.min(255, n)));
  return `rgba(${to255(rgb[0])}, ${to255(rgb[1])}, ${to255(rgb[2])}, ${alpha})`;
}

function readInitial2DViewMode(): 'textured' | 'blueprint' {
  try {
    const saved = window.localStorage.getItem('mise-maker:2d-view-mode');
    if (saved === 'blueprint' || saved === 'textured') return saved;
  } catch {
    // ignore storage errors
  }
  return 'textured';
}

interface LevelRecord {
  path: string;
  data: LevelDef;
  codecKind?: string;
}

interface GridDocRecord {
  fileRel: string;
  map: WorldGridMap;
  rawDoc: unknown;
  codecKind?: string;
  gitStatus?: AssetGitStatus | null;
}

interface SceneDocRecord {
  fileRel: string;
  scene: SceneDocument;
  rawDoc: unknown;
  codecKind?: string;
  gitStatus?: AssetGitStatus | null;
}

interface CaptureItem {
  name: string;
  rel: string;
  mtimeMs: number;
}

type EntityKind = 'player_spawn' | 'room' | 'wall' | 'gate' | 'secret' | 'torch' | 'spawn' | 'npc' | 'pickup';
type LayerKey = Exclude<EntityKind, 'player_spawn'> | 'pin' | 'telemetry';

const LAYER_LABELS: Array<{ key: LayerKey; label: string; color: string }> = [
  { key: 'room', label: 'Rooms', color: '#9aa6bc' },
  { key: 'wall', label: 'Walls', color: '#68748b' },
  { key: 'gate', label: 'Gates', color: '#e3b341' },
  { key: 'secret', label: 'Secrets', color: '#58d1eb' },
  { key: 'torch', label: 'Lights', color: '#ff9438' },
  { key: 'spawn', label: 'Enemies', color: '#f85149' },
  { key: 'npc', label: 'NPCs', color: '#f2c14e' },
  { key: 'pickup', label: 'Pickups', color: '#a371f7' },
  { key: 'pin', label: 'Pins', color: '#f0883e' },
  { key: 'telemetry', label: 'Playtest Trail', color: '#3fb950' },
];

const EXCLUDED_BLUEPRINT_PROPS = new Set(['x', 'y', 'width', 'height']);

interface MapEntityItem {
  kind: EntityKind;
  id: string;
  label: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  elevation: number;
  data: Record<string, unknown>;
}

type SelectedMapEntity =
  | { kind: 'entity'; entityKind: EntityKind; id: string }
  | { kind: 'pin'; id: string; pin: LevelPin };

function mutateBlueprintEntity(
  lvl: LevelDef,
  kind: EntityKind,
  id: string,
  updater: (obj: Record<string, unknown>) => Record<string, unknown>
): LevelDef {
  const next = structuredClone(lvl);
  if (kind === 'player_spawn') {
    next.player_spawn = updater(next.player_spawn as unknown as Record<string, unknown>) as unknown as LevelDef['player_spawn'];
    return next;
  }
  const mapArray = (arr: Array<{ id: string }>) =>
    arr.map((item) => (item.id === id ? (updater(item as unknown as Record<string, unknown>) as { id: string }) : item));
  if (kind === 'room') next.rooms = mapArray(next.rooms) as LevelDef['rooms'];
  else if (kind === 'wall') next.walls = mapArray(next.walls) as LevelDef['walls'];
  else if (kind === 'gate') next.gates = mapArray(next.gates) as LevelDef['gates'];
  else if (kind === 'secret') next.secret_walls = mapArray(next.secret_walls) as LevelDef['secret_walls'];
  else if (kind === 'torch') next.torches = mapArray(next.torches) as LevelDef['torches'];
  else if (kind === 'spawn') next.spawns = mapArray(next.spawns) as LevelDef['spawns'];
  else if (kind === 'npc') next.npcs = mapArray(next.npcs || []) as LevelDef['npcs'];
  else if (kind === 'pickup') next.pickups = mapArray(next.pickups) as LevelDef['pickups'];
  return next;
}

function duplicateBlueprintEntity(lvl: LevelDef, kind: EntityKind, id: string, offset: number): { next: LevelDef; newId: string } {
  if (kind === 'player_spawn') return { next: lvl, newId: id };
  const next = structuredClone(lvl);
  const key =
    kind === 'room'
      ? 'rooms'
      : kind === 'wall'
        ? 'walls'
        : kind === 'gate'
          ? 'gates'
          : kind === 'secret'
            ? 'secret_walls'
            : kind === 'torch'
              ? 'torches'
              : kind === 'spawn'
                ? 'spawns'
                : kind === 'npc'
                  ? 'npcs'
                  : 'pickups';
  const arr = (next[key] || []) as unknown as Array<Record<string, unknown>>;
  const idx = arr.findIndex((item) => item.id === id);
  if (idx < 0) return { next: lvl, newId: id };

  const existing = new Set(arr.map((it) => String(it.id)));
  const base = id.replace(/_\d+$/, '');
  let c = 2;
  let newId = `${base}_${c}`;
  while (existing.has(newId)) {
    c += 1;
    newId = `${base}_${c}`;
  }
  const cloned = structuredClone(arr[idx]);
  cloned.id = newId;
  if (typeof cloned.x === 'number') cloned.x = Math.round(cloned.x + offset);
  if (typeof cloned.y === 'number') cloned.y = Math.round(cloned.y + offset);
  if (typeof cloned.lever_x === 'number') cloned.lever_x = Math.round(cloned.lever_x + offset);
  if (typeof cloned.label === 'string') cloned.label = `${cloned.label} (${c})`;
  if (typeof cloned.name === 'string') cloned.name = `${cloned.name} (${c})`;
  arr.splice(idx + 1, 0, cloned);
  return { next, newId };
}

function deleteBlueprintEntity(lvl: LevelDef, kind: EntityKind, id: string): LevelDef {
  if (kind === 'player_spawn') return lvl;
  const next = structuredClone(lvl);
  if (kind === 'room') next.rooms = next.rooms.filter((x) => x.id !== id);
  else if (kind === 'wall') next.walls = next.walls.filter((x) => x.id !== id);
  else if (kind === 'gate') next.gates = next.gates.filter((x) => x.id !== id);
  else if (kind === 'secret') next.secret_walls = next.secret_walls.filter((x) => x.id !== id);
  else if (kind === 'torch') next.torches = next.torches.filter((x) => x.id !== id);
  else if (kind === 'spawn') next.spawns = next.spawns.filter((x) => x.id !== id);
  else if (kind === 'npc') next.npcs = (next.npcs || []).filter((x) => x.id !== id);
  else if (kind === 'pickup') next.pickups = next.pickups.filter((x) => x.id !== id);
  return next;
}

export const LevelBlueprintTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  toolRoot,
  onSelectTab,
  navigationTarget,
}) => {
  const [levels, setLevels] = useState<LevelRecord[]>([]);
  const [gridDocs, setGridDocs] = useState<GridDocRecord[]>([]);
  const [sceneDocs, setSceneDocs] = useState<SceneDocRecord[]>([]);
  const [activeMapKey, setActiveMapKey] = useState('');
  const [childNavTarget, setChildNavTarget] = useState<{ target: string; nonce: number } | null>(null);
  const [selectedLevelNoteId, setSelectedLevelNoteId] = useState<string | null>(null);
  const [jumpDefaults, setJumpDefaults] = useState<{ peakPx: number; spanPx: number } | undefined>(undefined);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const { startWindowDrag } = useWindowPointerDrag();
  const [loaded, setLoaded] = useState(false);
  const [loadHint, setLoadHint] = useState<string | undefined>(undefined);
  const [captures, setCaptures] = useState<CaptureItem[]>([]);
  const [selectedPath, setSelectedPath] = useState('');

  // Room Blueprint editing state
  const [roomUndo, setRoomUndo] = useState<UndoState<LevelDef | null>>(() => createUndoState<LevelDef | null>(null));
  const [savedRoomSnapshot, setSavedRoomSnapshot] = useState<LevelDef | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  const [savingRoom, setSavingRoom] = useState(false);
  const [dragState, setDragState] = useState<{
    kind: EntityKind;
    id: string;
    sub?: 'lever';
    axis: GizmoAxis;
    x: number;
    y: number;
  } | null>(null);
  const [viewMode, setViewMode] = useState<'textured' | 'blueprint'>(readInitial2DViewMode);

  const handleSetViewMode = (mode: 'textured' | 'blueprint') => {
    setViewMode(mode);
    try {
      window.localStorage.setItem('mise-maker:2d-view-mode', mode);
    } catch {
      // ignore storage errors
    }
  };

  const [elevationFilter, setElevationFilter] = useState<'all' | 0 | 1>('all');
  const [entitySearch, setEntitySearch] = useState('');
  const [visibleLayers, setVisibleLayers] = useState<Record<LayerKey, boolean>>({
    room: true,
    wall: true,
    gate: true,
    secret: true,
    torch: true,
    spawn: true,
    npc: true,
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
  const [unityScaffoldMsg, setUnityScaffoldMsg] = useState<string | null>(null);
  const [unityScaffolding, setUnityScaffolding] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const ctxMenu = useContextMenu();

  const isUnityProject = config.engine === 'unity';
  const isGodotProject = config.engine === 'godot';

  const handleOpenGodotEditor = useCallback(() => {
    void fetch('/api/godot/open-editor', { method: 'POST' })
      .then((r) => r.json())
      .then((res: { message?: string }) => {
        if (res?.message) {
          setStatusNote(res.message);
          window.setTimeout(() => setStatusNote(''), 3000);
        }
      })
      .catch(() => {
        // ignore network errors
      });
  }, []);

  const handleOpenUnityEditor = useCallback(() => {
    void fetch('/api/unity/open-editor', { method: 'POST' })
      .then((r) => r.json())
      .then((res: { message?: string }) => {
        if (res?.message) {
          setStatusNote(res.message);
          window.setTimeout(() => setStatusNote(''), 3000);
        }
      })
      .catch(() => {
        // ignore network errors
      });
  }, []);

  const handleScaffoldUnitySceneSync = useCallback(async () => {
    setUnityScaffolding(true);
    setUnityScaffoldMsg(null);
    try {
      const resp = await fetch('/api/unity/scaffold-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bridge: false, tuningSync: false, sceneSync: true }),
      });
      const json = (await resp.json()) as { created?: string[]; skipped?: string[]; error?: string };
      if (!resp.ok) {
        setUnityScaffoldMsg(json.error || `Failed (${resp.status})`);
      } else if (json.created?.length) {
        setUnityScaffoldMsg(`Created ${json.created.join(', ')} — save any scene in Unity (or run Mise Maker → Export Scene Snapshot) to view it here.`);
      } else if (json.skipped?.length) {
        setUnityScaffoldMsg(`${json.skipped.join(', ')} already exists — save your scene in Unity to refresh the snapshot.`);
      }
    } catch (err) {
      setUnityScaffoldMsg(err instanceof Error ? err.message : 'Failed to scaffold MiseSceneSync.cs');
    } finally {
      setUnityScaffolding(false);
    }
  }, []);

  const setupBundle = useMemo(
    () => buildLabSetupBundle('levels', config, toolRoot),
    [config, toolRoot]
  );

  const handleCopySetup = async () => {
    await copyPromptText(setupBundle.primaryPrompt);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const loadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
    };
  }, []);

  const loadLevels = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;
    try {
      const [resp, filesResp, godotResp] = await Promise.all([
        fetch('/api/data/levels', { signal }),
        fetch('/api/data/all', { signal }),
        config.engine === 'godot'
          ? fetch('/api/godot/scenes', { signal }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (signal.aborted) return;

      let roomLevels: LevelRecord[] = [];
      if (resp.ok) {
        const json = (await resp.json()) as { levels?: LevelRecord[]; captures?: CaptureItem[]; hint?: string };
        if (signal.aborted) return;
        roomLevels = (json.levels || []).filter(
          (l) => l.data && Array.isArray(l.data.rooms) && Array.isArray(l.data.walls)
        );
        setLevels(roomLevels);
        setCaptures(json.captures || []);
        setLoadHint(json.hint);
        if (roomLevels.length) {
          setSelectedPath((prev) => prev || roomLevels[0].path);
        }
        if (json.captures?.length) {
          const fallbackCaptureUrl = `/api/files/capture/${encodeURIComponent(json.captures[0].rel)}`;
          setActiveCaptureUrl((prev) => prev || fallbackCaptureUrl);
        }
      }

      const discoveredGrids: GridDocRecord[] = [];
      const discoveredScenes: SceneDocRecord[] = [];
      if (godotResp && godotResp.ok) {
        try {
          const gJson = (await godotResp.json()) as {
            scenes?: Array<{ fileRel: string; scene: SceneDocument; rawDoc: unknown }>;
          };
          for (const gs of gJson.scenes || []) {
            if (!gs?.scene) continue;
            discoveredScenes.push({
              fileRel: gs.fileRel,
              scene: gs.scene,
              rawDoc: gs.rawDoc,
              gitStatus: null,
            });
          }
        } catch {
          // ignore invalid godot scene response
        }
      }
      if (filesResp.ok) {
        const listJson = (await filesResp.json()) as { files?: TuningFileSummary[] };
        if (signal.aborted) return;
        const allFiles = listJson.files || [];
        const mapCandidates = allFiles.filter(
          (f) => /(level|map|board|puzzle|stage|arena|grid|scene|world|courtyard|room)/i.test(f.rel) || f.ext === 'tmj' || f.ext === 'ldtk'
        );
        const batch = mapCandidates.slice(0, 30);
        const CONCURRENCY = 6;
        let nextIdx = 0;
        const parsedSlots: Array<
          | { kind: 'grid'; record: GridDocRecord }
          | { kind: 'scene'; record: SceneDocRecord }
          | null
        > = new Array(batch.length).fill(null);
        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, batch.length) }, async () => {
            while (nextIdx < batch.length && !signal.aborted) {
              const i = nextIdx++;
              const f = batch[i];
              try {
                const r = await fetch(`/api/data/file?path=${encodeURIComponent(f.rel)}`, { signal });
                if (!r.ok || signal.aborted) continue;
                const doc = (await r.json()) as TuningFileDocument;
                if (signal.aborted || doc.mode !== 'structured') continue;

                const parsedGrid = parseWorldGrid(f.rel, doc.data);
                if (parsedGrid) {
                  parsedSlots[i] = {
                    kind: 'grid',
                    record: {
                      fileRel: f.rel,
                      map: parsedGrid,
                      rawDoc: doc.data,
                      codecKind: doc.codecKind,
                      gitStatus: f.git_status ?? null,
                    },
                  };
                  continue;
                }
                const parsedScene = parseSceneDocument(f.rel, doc.data);
                if (parsedScene) {
                  parsedSlots[i] = {
                    kind: 'scene',
                    record: {
                      fileRel: f.rel,
                      scene: parsedScene,
                      rawDoc: doc.data,
                      codecKind: doc.codecKind,
                      gitStatus: f.git_status ?? null,
                    },
                  };
                }
              } catch {
                if (signal.aborted) return;
                // ignore
              }
            }
          })
        );
        for (const slot of parsedSlots) {
          if (slot?.kind === 'grid') discoveredGrids.push(slot.record);
          else if (slot?.kind === 'scene') discoveredScenes.push(slot.record);
        }

        if (signal.aborted) return;
        // Optional jump physics lookup from data/movement.*
        const moveFile = allFiles.find((f) => /(movement|physics|player)/i.test(f.name));
        if (moveFile) {
          try {
            const mr = await fetch(`/api/data/file?path=${encodeURIComponent(moveFile.rel)}`, { signal });
            if (mr.ok && !signal.aborted) {
              const mdoc = (await mr.json()) as TuningFileDocument;
              if (signal.aborted) return;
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
            if (signal.aborted) return;
            // ignore
          }
        }
      }
      if (signal.aborted) return;
      setGridDocs(discoveredGrids);
      setSceneDocs(discoveredScenes);

      setActiveMapKey((prev) => {
        if (prev) return prev;
        if (discoveredScenes.length > 0 && roomLevels.length === 0 && discoveredGrids.length === 0) {
          return `scene::${discoveredScenes[0].fileRel}`;
        }
        if (roomLevels.length > 0) return `room::${roomLevels[0].path}`;
        if (discoveredGrids.length > 0) return `grid::${discoveredGrids[0].fileRel}`;
        if (discoveredScenes.length > 0) return `scene::${discoveredScenes[0].fileRel}`;
        return '';
      });
    } catch {
      if (signal.aborted) return;
    } finally {
      if (!signal.aborted) setLoaded(true);
    }
  }, [config.engine]);

  useEffect(() => {
    void loadLevels();
  }, [loadLevels]);

  // Auto-refresh discovered scenes/maps when new or modified scene files land on disk
  useEffect(() => {
    let timer: number | null = null;
    const unsub = subscribeSse('/api/scene/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string; path?: string };
        if (msg.type === 'external_file_changed') {
          const p = String(msg.path || '');
          if (!p || /(level|map|board|puzzle|stage|arena|grid|scene|world|courtyard|room|\.(tmj|ldtk|tscn)$)/i.test(p)) {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => {
              timer = null;
              void loadLevels();
            }, 350);
          }
        }
      } catch {
        // ignore keepalive
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [loadLevels]);

  const lastHandledNavNonceRef = useRef<number | null>(null);

  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'levels') return;
    if (lastHandledNavNonceRef.current === navigationTarget.nonce) return;
    if (navigationTarget.filter === 'git_changed' && !navigationTarget.key) {
      const changedScene = sceneDocs.find((s) => Boolean(s.gitStatus));
      if (changedScene) {
        lastHandledNavNonceRef.current = navigationTarget.nonce;
        setActiveMapKey(`scene::${changedScene.fileRel}`);
        return;
      }
      const changedGrid = gridDocs.find((g) => Boolean(g.gitStatus));
      if (changedGrid) {
        lastHandledNavNonceRef.current = navigationTarget.nonce;
        setActiveMapKey(`grid::${changedGrid.fileRel}`);
      }
      return;
    }
    if (!navigationTarget.key) return;
    const raw = navigationTarget.key;
    const parts = raw.split('::');
    const levelPrefix = parts[0] || raw;
    const restTarget = parts.length >= 2 ? parts.slice(1).join('::') : '';
    const underData = levelPrefix.replace(/^data\//, '');
    const sceneMatch = sceneDocs.find(
      (s) =>
        s.fileRel === underData ||
        s.fileRel === levelPrefix ||
        `data/${s.fileRel}` === levelPrefix ||
        s.scene.id === levelPrefix
    );
    if (sceneMatch) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      setActiveMapKey(`scene::${sceneMatch.fileRel}`);
      if (restTarget) {
        setChildNavTarget({ target: restTarget, nonce: navigationTarget.nonce });
      }
      return;
    }
    const gridMatch = gridDocs.find(
      (g) =>
        g.fileRel === underData ||
        g.fileRel === levelPrefix ||
        `data/${g.fileRel}` === levelPrefix ||
        g.map.id === levelPrefix
    );
    if (gridMatch) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      setActiveMapKey(`grid::${gridMatch.fileRel}`);
      if (restTarget) {
        setChildNavTarget({ target: restTarget, nonce: navigationTarget.nonce });
      }
      return;
    }
    const roomMatch = levels.find(
      (l) =>
        l.path === levelPrefix ||
        l.path === underData ||
        l.data.id === levelPrefix ||
        levelPrefix.endsWith(`/${l.path}`)
    );
    if (roomMatch) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      setSelectedPath(roomMatch.path);
      setActiveMapKey(`room::${roomMatch.path}`);
      if (parts.length === 3 && parts[1] === 'pin') {
        const matchPin = (ledgerApi.ledger.level_pins || []).find(
          (p) => p.level === roomMatch.data.id && p.id === parts[2]
        );
        if (matchPin) setSelected({ kind: 'pin', id: matchPin.id, pin: matchPin });
      } else if (parts.length >= 3) {
        setSelected({ kind: 'entity', entityKind: parts[1] as EntityKind, id: parts.slice(2).join('::') });
      }
      return;
    }
    const gnoteMatch = (ledgerApi.ledger.general_notes || []).find(
      (n) => n.id === raw && n.scope === 'level' && n.status !== 'approved'
    );
    if (gnoteMatch) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      setSelectedLevelNoteId(gnoteMatch.id);
    }
  }, [navigationTarget, sceneDocs, gridDocs, levels, ledgerApi.ledger.level_pins, ledgerApi.ledger.general_notes]);

  const activeLevelRec = useMemo(
    () => levels.find((l) => l.path === selectedPath) || levels[0] || null,
    [levels, selectedPath]
  );

  // Sync undo buffer when selected Room Blueprint changes
  useEffect(() => {
    if (activeLevelRec) {
      setRoomUndo(createUndoState<LevelDef | null>(activeLevelRec.data));
      setSavedRoomSnapshot(activeLevelRec.data);
      setDragState(null);
    }
  }, [activeLevelRec]);

  const level = roomUndo.present;
  const isRoomDirty = useMemo(
    () => Boolean(level && savedRoomSnapshot && JSON.stringify(level) !== JSON.stringify(savedRoomSnapshot)),
    [level, savedRoomSnapshot]
  );

  const snapStep = Math.max(4, Math.round((level?.tile_size ?? 32) / 2));

  const allEntities = useMemo<MapEntityItem[]>(() => {
    if (!level) return [];
    const list: MapEntityItem[] = [
      {
        kind: 'player_spawn',
        id: 'player_spawn',
        label: 'Player Spawn',
        x: level.player_spawn.x,
        y: level.player_spawn.y,
        elevation: 0,
        data: level.player_spawn as unknown as Record<string, unknown>,
      },
    ];
    for (const r of level.rooms) {
      list.push({
        kind: 'room',
        id: r.id,
        label: r.name,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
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
    for (const npc of level.npcs || []) {
      list.push({
        kind: 'npc',
        id: npc.id,
        label: `${npc.name} (${npc.room_id.replace(/_/g, ' ')})`,
        x: npc.x,
        y: npc.y,
        elevation: npc.elevation,
        data: npc as unknown as Record<string, unknown>,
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
        x: g.x,
        y: g.y,
        width: g.width,
        height: g.height,
        elevation: 0,
        data: g as unknown as Record<string, unknown>,
      });
    }
    for (const sw of level.secret_walls) {
      list.push({
        kind: 'secret',
        id: sw.id,
        label: sw.id.replace(/_/g, ' '),
        x: sw.x,
        y: sw.y,
        width: sw.width,
        height: sw.height,
        elevation: 0,
        data: sw as unknown as Record<string, unknown>,
      });
    }
    for (const w of level.walls) {
      list.push({
        kind: 'wall',
        id: w.id,
        label: w.id.replace(/_/g, ' '),
        x: w.x,
        y: w.y,
        width: w.width,
        height: w.height,
        elevation: w.elevation,
        data: w as unknown as Record<string, unknown>,
      });
    }
    return list;
  }, [level]);

  const selectedEntityItem = useMemo<MapEntityItem | null>(() => {
    if (selected?.kind !== 'entity') return null;
    return allEntities.find((e) => e.kind === selected.entityKind && e.id === selected.id) || null;
  }, [selected, allEntities]);

  const filteredEntities = useMemo(() => {
    const q = entitySearch.trim().toLowerCase();
    return allEntities.filter((e) => {
      if (e.kind !== 'player_spawn' && !visibleLayers[e.kind]) return false;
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

  const clientToWorld = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * bounds.w;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * bounds.h;
    return toWorld(sx, sy);
  };

  const levelPins = useMemo(
    () => (level ? ledgerApi.ledger.level_pins.filter((p) => p.level === level.id) : []),
    [ledgerApi.ledger.level_pins, level]
  );

  const findRoomAt = useCallback(
    (wx: number, wy: number) => {
      if (!level) return { id: 'outside', elevation: 0 };
      const hits = level.rooms.filter(
        (r) => wx >= r.x && wx <= r.x + r.width && wy >= r.y && wy <= r.y + r.height
      );
      if (hits.length === 0) return { id: 'outside', elevation: 0 };
      hits.sort((a, b) => b.elevation - a.elevation);
      return { id: hits[0].id, elevation: hits[0].elevation };
    },
    [level]
  );

  const commitRoom = useCallback((next: LevelDef) => {
    setRoomUndo((prev) => pushUndoState(prev, next));
  }, []);

  const handleSaveRoom = useCallback(async () => {
    if (!level || !activeLevelRec) return;
    setSavingRoom(true);
    try {
      await saveStructuredDataFile(activeLevelRec.path, level, activeLevelRec.codecKind || 'level');
      setSavedRoomSnapshot(level);
      setLevels((prev) => prev.map((l) => (l.path === activeLevelRec.path ? { ...l, data: level } : l)));
      if (bevyApi.connected) void bevyApi.reloadData();
      setStatusNote('Saved level changes');
      window.setTimeout(() => setStatusNote(''), 2000);
    } catch (err) {
      setStatusNote(`Save error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingRoom(false);
    }
  }, [level, activeLevelRec, bevyApi]);

  const moveBlueprintEntity = useCallback(
    (kind: EntityKind, id: string, nextX: number, nextY: number, sub?: 'lever') => {
      if (!level || !activeLevelRec) return;
      const rx = Math.round(nextX);
      const ry = Math.round(nextY);
      const next = mutateBlueprintEntity(level, kind, id, (obj) => {
        if (sub === 'lever') {
          const hit = findRoomAt(rx, ry);
          return { ...obj, lever_x: rx, lever_y: ry, ...(hit.id !== 'outside' ? { lever_room_id: hit.id } : {}) };
        }
        const patch: Record<string, unknown> = { ...obj, x: rx, y: ry };
        if (kind === 'spawn' || kind === 'pickup') {
          const hit = findRoomAt(rx, ry);
          if (hit.id !== 'outside') {
            patch.room_id = hit.id;
            patch.elevation = hit.elevation;
          }
        }
        return patch;
      });
      commitRoom(next);
      broadcastLiveTransform({
        file: activeLevelRec.path,
        entityId: id,
        kind: sub === 'lever' ? 'gate_lever' : kind,
        position: [rx, ry],
        forwardToBevy: bevyApi.connected,
      });
    },
    [level, activeLevelRec, findRoomAt, commitRoom, bevyApi.connected]
  );

  const editBlueprintProperty = useCallback(
    (kind: EntityKind, id: string, propKey: string, val: unknown) => {
      if (!level || !activeLevelRec) return;
      const next = mutateBlueprintEntity(level, kind, id, (obj) => ({ ...obj, [propKey]: val }));
      commitRoom(next);
      broadcastLiveTransform({
        file: activeLevelRec.path,
        entityId: id,
        kind,
        props: { [propKey]: val },
        forwardToBevy: bevyApi.connected,
      });
    },
    [level, activeLevelRec, commitRoom, bevyApi.connected]
  );

  const selectedGridDoc = useMemo(() => {
    if (activeMapKey.startsWith('grid::')) {
      const rel = activeMapKey.slice('grid::'.length);
      return gridDocs.find((g) => g.fileRel === rel) || null;
    }
    if (!activeMapKey && levels.length === 0 && gridDocs.length > 0) return gridDocs[0];
    return null;
  }, [activeMapKey, gridDocs, levels.length]);

  const selectedSceneDoc = useMemo(() => {
    if (activeMapKey.startsWith('scene::')) {
      const rel = activeMapKey.slice('scene::'.length);
      return sceneDocs.find((s) => s.fileRel === rel) || null;
    }
    if (!activeMapKey && levels.length === 0 && gridDocs.length === 0 && sceneDocs.length > 0) return sceneDocs[0];
    return null;
  }, [activeMapKey, sceneDocs, levels.length, gridDocs.length]);

  const effectiveActiveMapKey = selectedSceneDoc
    ? `scene::${selectedSceneDoc.fileRel}`
    : selectedGridDoc
      ? `grid::${selectedGridDoc.fileRel}`
      : activeLevelRec
        ? `room::${activeLevelRec.path}`
        : activeMapKey;

  const mapMatchInfos = useMemo<SceneMapMatchInfo[]>(() => {
    const out: SceneMapMatchInfo[] = [];
    for (const l of levels) {
      const objectLabels: Record<string, string> = { player_spawn: 'Player Spawn' };
      for (const r of l.data.rooms || []) objectLabels[r.id] = r.name || r.id;
      for (const t of l.data.torches || []) objectLabels[t.id] = t.id;
      for (const s of l.data.spawns || []) objectLabels[s.id] = `${s.enemy_id} (${s.id})`;
      for (const p of l.data.pickups || []) objectLabels[p.id] = `${p.kind} (${p.id})`;
      for (const g of l.data.gates || []) objectLabels[g.id] = g.id;
      for (const w of l.data.walls || []) objectLabels[w.id] = w.id;
      out.push({
        key: `room::${l.path}`,
        label: l.data.name || l.path,
        aliases: [l.data.id, l.path, `data/${l.path}`, l.path.replace(/^data\//, '')],
        objectLabels,
      });
    }
    for (const g of gridDocs) {
      const objectLabels: Record<string, string> = {};
      for (const ent of g.map.entities || []) objectLabels[ent.id] = ent.label;
      out.push({
        key: `grid::${g.fileRel}`,
        label: g.map.name,
        aliases: [g.map.id, g.fileRel, `data/${g.fileRel}`, g.fileRel.replace(/^data\//, '')],
        objectLabels,
      });
    }
    for (const s of sceneDocs) {
      const objectLabels: Record<string, string> = {};
      for (const obj of s.scene.objects || []) objectLabels[obj.id] = obj.label;
      out.push({
        key: `scene::${s.fileRel}`,
        label: s.scene.name,
        aliases: [s.scene.id, s.fileRel, `data/${s.fileRel}`, s.fileRel.replace(/^data\//, '')],
        objectLabels,
      });
    }
    return out;
  }, [levels, gridDocs, sceneDocs]);

  const compiledSceneReviews = useMemo(
    () => compileSceneReviewAlerts(ledgerApi.ledger, mapMatchInfos, effectiveActiveMapKey),
    [ledgerApi.ledger, mapMatchInfos, effectiveActiveMapKey]
  );

  const selectedLevelNote = useMemo(() => {
    if (!selectedLevelNoteId) return null;
    const found = (ledgerApi.ledger.general_notes || []).find(
      (n) => n.id === selectedLevelNoteId && n.status !== 'approved'
    );
    return found || null;
  }, [selectedLevelNoteId, ledgerApi.ledger.general_notes]);

  const allMapOptions = useMemo<SceneMapOption[]>(() => {
    const gitSuffix = (st?: AssetGitStatus | null) =>
      st === 'untracked' || st === 'added' ? ' · new' : st ? ' · mod' : '';
    const withCounts = (key: string, label: string, kindBadge: string): SceneMapOption => {
      const c = compiledSceneReviews.countsByMapKey[key];
      return {
        key,
        label,
        kindBadge,
        ...(c?.reVerify ? { reVerifyCount: c.reVerify } : {}),
        ...(c?.forAgent ? { forAgentCount: c.forAgent } : {}),
      };
    };
    return [
      ...levels.map((l) => withCounts(`room::${l.path}`, l.data.name || l.path, '2D Rooms')),
      ...gridDocs.map((g) =>
        withCounts(
          `grid::${g.fileRel}`,
          g.map.name,
          `${
            g.map.mode === 'tactical-hex' ? '2D Hex' : g.map.mode === 'tactical-square' ? '2D Grid' : '2D Tilemap'
          }${gitSuffix(g.gitStatus)}`
        )
      ),
      ...sceneDocs.map((s) =>
        withCounts(
          `scene::${s.fileRel}`,
          s.scene.name,
          `${s.scene.dimension === '3d' ? '3D Scene' : '2D Scene'}${gitSuffix(s.gitStatus)}`
        )
      ),
    ];
  }, [levels, gridDocs, sceneDocs, compiledSceneReviews.countsByMapKey]);

  const isViewingRoom = !selectedGridDoc && !selectedSceneDoc;

  useEffect(() => {
    if (!isViewingRoom) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveRoom();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        e.preventDefault();
        setRoomUndo((prev) => (e.shiftKey ? redoStep(prev) : undoStep(prev)));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && !inInput && selectedEntityItem && level) {
        e.preventDefault();
        const { next, newId } = duplicateBlueprintEntity(level, selectedEntityItem.kind, selectedEntityItem.id, snapStep);
        commitRoom(next);
        setSelected({ kind: 'entity', entityKind: selectedEntityItem.kind, id: newId });
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === 'w') setPinMode(false);
      else if (k === 'p') setPinMode((v) => !v);
      else if (selectedEntityItem) {
        const step = e.shiftKey ? 1 : snapOn ? snapStep : 4;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          moveBlueprintEntity(selectedEntityItem.kind, selectedEntityItem.id, selectedEntityItem.x - step, selectedEntityItem.y);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          moveBlueprintEntity(selectedEntityItem.kind, selectedEntityItem.id, selectedEntityItem.x + step, selectedEntityItem.y);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveBlueprintEntity(selectedEntityItem.kind, selectedEntityItem.id, selectedEntityItem.x, selectedEntityItem.y + step);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveBlueprintEntity(selectedEntityItem.kind, selectedEntityItem.id, selectedEntityItem.x, selectedEntityItem.y - step);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isViewingRoom, handleSaveRoom, selectedEntityItem, level, snapOn, snapStep, commitRoom, moveBlueprintEntity]);

  const startRoomEntityDrag = (
    e: React.PointerEvent,
    kind: EntityKind,
    id: string,
    origX: number,
    origY: number,
    sub?: 'lever',
    axis: GizmoAxis = 'xy'
  ) => {
    if (e.button !== 0 || pinMode || e.shiftKey) return;
    e.stopPropagation();
    setSelected({ kind: 'entity', entityKind: kind, id });
    const startW = clientToWorld(e.clientX, e.clientY);
    let latestX = origX;
    let latestY = origY;
    let moved = false;
    setDragState({ kind, id, sub, axis, x: origX, y: origY });

    const onMove = (ev: PointerEvent) => {
      const curW = clientToWorld(ev.clientX, ev.clientY);
      const useSnap = ev.shiftKey ? !snapOn : snapOn;
      let nx = axis === 'y' ? origX : origX + (curW.x - startW.x);
      let ny = axis === 'x' ? origY : origY + (curW.y - startW.y);
      if (useSnap) {
        if (axis !== 'y') nx = Math.round(nx / snapStep) * snapStep;
        if (axis !== 'x') ny = Math.round(ny / snapStep) * snapStep;
      } else {
        nx = Math.round(nx);
        ny = Math.round(ny);
      }
      if (nx !== latestX || ny !== latestY) {
        moved = true;
        latestX = nx;
        latestY = ny;
        setDragState({ kind, id, sub, axis, x: nx, y: ny });
        if (activeLevelRec) {
          broadcastLiveTransform(
            {
              file: activeLevelRec.path,
              entityId: id,
              kind: sub === 'lever' ? 'gate_lever' : kind,
              position: [nx, ny],
              forwardToBevy: bevyApi.connected,
            },
            { throttleMs: 50 }
          );
        }
      }
    };

    const onUp = () => {
      setDragState(null);
      if (moved) {
        moveBlueprintEntity(kind, id, latestX, latestY, sub);
      }
    };

    startWindowDrag(onMove, onUp);
  };

  const toggleLayer = (k: LayerKey) => {
    setVisibleLayers((prev) => ({ ...prev, [k]: !prev[k] }));
  };

  const selectEntityById = (kind: EntityKind, id: string) => {
    setSelected({ kind: 'entity', entityKind: kind, id });
  };

  const handleSelectMapKey = (key: string) => {
    setActiveMapKey(key);
    if (key.startsWith('room::')) setSelectedPath(key.slice('room::'.length));
    setSelected(null);
    setSelectedLevelNoteId(null);
  };

  const handleSelectReviewAlert = (alert: SceneReviewAlert) => {
    if (alert.mapKey && alert.mapKey !== effectiveActiveMapKey) {
      setActiveMapKey(alert.mapKey);
      if (alert.mapKey.startsWith('room::')) {
        setSelectedPath(alert.mapKey.slice('room::'.length));
      }
    }
    if (alert.kind === 'level_note' && alert.generalNote) {
      setSelected(null);
      setSelectedLevelNoteId(alert.generalNote.id);
      return;
    }
    setSelectedLevelNoteId(null);
    const targetMapKey = alert.mapKey || effectiveActiveMapKey;
    if (targetMapKey.startsWith('room::')) {
      if (alert.kind === 'pin' && alert.pin) {
        setSelected({ kind: 'pin', id: alert.pin.id, pin: alert.pin });
      } else if (alert.kind === 'entity' && alert.entityKind && alert.entityId) {
        setSelected({ kind: 'entity', entityKind: alert.entityKind as EntityKind, id: alert.entityId });
      }
      return;
    }
    setChildNavTarget({ target: alert.target, nonce: Date.now() + Math.random() });
  };

  const handleSavedGridDoc = (fileRel: string, nextRawDoc: unknown) => {
    const reparsed = parseWorldGrid(fileRel, nextRawDoc);
    if (!reparsed) return;
    setGridDocs((prev) =>
      prev.map((g) => (g.fileRel === fileRel ? { ...g, map: reparsed, rawDoc: nextRawDoc } : g))
    );
  };

  const handleSavedSceneDoc = (fileRel: string, nextRawDoc: unknown) => {
    const reparsed = parseSceneDocument(fileRel, nextRawDoc);
    if (!reparsed) return;
    setSceneDocs((prev) =>
      prev.map((s) => (s.fileRel === fileRel ? { ...s, scene: reparsed, rawDoc: nextRawDoc } : s))
    );
  };

  const telemetry = bevyApi.telemetry;
  const hiddenLayerCount = Object.values(visibleLayers).filter((v) => !v).length;

  const telemetryPolylinePoints = useMemo(() => {
    if (!telemetry?.breadcrumbs?.length) return '';
    return telemetry.breadcrumbs.map((b) => `${b.x - bounds.minX},${bounds.maxY - b.y}`).join(' ');
  }, [telemetry, bounds]);

  // Delegate to 3D Scene / 2D Freeform Scene / 2D Grid views
  if (selectedSceneDoc) {
    if (selectedSceneDoc.scene.dimension === '3d') {
      return (
        <React.Suspense
          fallback={<div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading 3D Scene viewport…</div>}
        >
          <Scene3DView
            fileRel={selectedSceneDoc.fileRel}
            initialRawDoc={selectedSceneDoc.rawDoc}
            codecKind={selectedSceneDoc.codecKind}
            allMapOptions={allMapOptions}
            activeMapKey={`scene::${selectedSceneDoc.fileRel}`}
            onSelectMapKey={handleSelectMapKey}
            onSavedRawDoc={handleSavedSceneDoc}
            ledgerApi={ledgerApi}
            bevyApi={bevyApi}
            onCopySetupPrompt={() => void handleCopySetup()}
            copiedPrompt={copiedPrompt}
            forceReadOnly={isUnityProject || !selectedSceneDoc.scene.editable}
            engine={config.engine}
            onOpenUnityEditor={isUnityProject ? handleOpenUnityEditor : undefined}
            onOpenGodotEditor={isGodotProject ? handleOpenGodotEditor : undefined}
            navigationTarget={childNavTarget}
            reviewAlerts={compiledSceneReviews.alerts}
            onSelectReviewAlert={handleSelectReviewAlert}
            selectedLevelNote={selectedLevelNote}
            onClearLevelNote={() => setSelectedLevelNoteId(null)}
          />
        </React.Suspense>
      );
    }
    return (
      <Scene2DView
        fileRel={selectedSceneDoc.fileRel}
        initialRawDoc={selectedSceneDoc.rawDoc}
        codecKind={selectedSceneDoc.codecKind}
        allMapOptions={allMapOptions}
        activeMapKey={`scene::${selectedSceneDoc.fileRel}`}
        onSelectMapKey={handleSelectMapKey}
        onSavedRawDoc={handleSavedSceneDoc}
        ledgerApi={ledgerApi}
        bevyApi={bevyApi}
        onCopySetupPrompt={() => void handleCopySetup()}
        copiedPrompt={copiedPrompt}
        forceReadOnly={isUnityProject || !selectedSceneDoc.scene.editable}
        engine={config.engine}
        onOpenUnityEditor={isUnityProject ? handleOpenUnityEditor : undefined}
        onOpenGodotEditor={isGodotProject ? handleOpenGodotEditor : undefined}
        navigationTarget={childNavTarget}
        reviewAlerts={compiledSceneReviews.alerts}
        onSelectReviewAlert={handleSelectReviewAlert}
        selectedLevelNote={selectedLevelNote}
        onClearLevelNote={() => setSelectedLevelNoteId(null)}
      />
    );
  }

  if (selectedGridDoc) {
    return (
      <WorldGridView
        fileRel={selectedGridDoc.fileRel}
        initialRawDoc={selectedGridDoc.rawDoc}
        codecKind={selectedGridDoc.codecKind}
        allMapOptions={allMapOptions}
        activeMapKey={`grid::${selectedGridDoc.fileRel}`}
        onSelectMapKey={handleSelectMapKey}
        onSavedRawDoc={handleSavedGridDoc}
        ledgerApi={ledgerApi}
        bevyApi={bevyApi}
        jumpDefaults={jumpDefaults}
        onCopySetupPrompt={() => void handleCopySetup()}
        copiedPrompt={copiedPrompt}
        navigationTarget={childNavTarget}
        reviewAlerts={compiledSceneReviews.alerts}
        onSelectReviewAlert={handleSelectReviewAlert}
        selectedLevelNote={selectedLevelNote}
        onClearLevelNote={() => setSelectedLevelNoteId(null)}
      />
    );
  }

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

  const openMapContextMenu = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!level) return;
    const { x, y } = clientToWorld(e.clientX, e.clientY);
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
    setSelected({ kind: 'entity', entityKind: ent.kind, id: ent.id });
    const key = entityReviewKey(level.id, ent.kind, ent.id);
    const curStatus = ledgerApi.ledger.level_entity_reviews[key]?.status || 'unreviewed';
    ctxMenu.openMenu(
      e,
      [
        ...(ent.kind !== 'player_spawn'
          ? [
              {
                id: 'dup',
                label: 'Duplicate (Cmd+D)',
                onSelect: () => {
                  const { next, newId } = duplicateBlueprintEntity(level, ent.kind, ent.id, snapStep);
                  commitRoom(next);
                  setSelected({ kind: 'entity', entityKind: ent.kind, id: newId });
                },
              },
              {
                id: 'del',
                label: 'Delete Entity',
                danger: true,
                onSelect: () => {
                  commitRoom(deleteBlueprintEntity(level, ent.kind, ent.id));
                  setSelected(null);
                },
              },
            ]
          : []),
        {
          id: 'approve',
          label: 'Approve',
          checked: curStatus === 'approved',
          separatorBefore: ent.kind !== 'player_spawn',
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
    const { x, y } = clientToWorld(e.clientX, e.clientY);
    await dropPinAtWorld(x, y);
    setPinMode(false);
  };

  if (loaded && levels.length === 0 && gridDocs.length === 0 && sceneDocs.length === 0) {
    return (
      <LabEmptyState
        title={isUnityProject ? 'World & Scene — No Unity Scene Snapshots Yet' : 'World & Scene — No Scenes or Maps Found'}
        description={
          isUnityProject
            ? 'Export a lightweight 1-way JSON mirror from Unity so you can orbit your level in Mise Maker, inspect GameObject hierarchy paths and Unity coordinates, overlay live MiseBridge camera telemetry, and drop 3D Spatial Pins for your coding agent.'
            : 'Edit object positions, rotations, scales, and basic properties directly in 2D (tilemaps, hex/square grids, room blueprints, freeform 2D) or 3D scenes (.glb + transform gizmos) with optional live preview in your running game.'
        }
        expectedPath={isUnityProject ? `${config.dataDir || 'Assets/StreamingAssets'}/Scenes/*.scene.json` : setupBundle.expectedPath}
        contractDoc={isUnityProject ? 'docs/agent/STACK_UNITY.md' : setupBundle.contractDocRel}
        hint={loadHint}
        wiringPrompt={setupBundle.primaryPrompt}
        promptActions={isUnityProject ? setupBundle.actions.map((a) => ({ ...a, primary: false })) : setupBundle.actions}
        isCore
        extraContent={
          isUnityProject ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="primary"
                  data-testid="levels-scaffold-unity-scene-sync-btn"
                  disabled={unityScaffolding}
                  onClick={() => void handleScaffoldUnitySceneSync()}
                >
                  {unityScaffolding ? 'Scaffolding…' : 'Scaffold MiseSceneSync.cs'}
                </button>
                <button type="button" onClick={handleOpenUnityEditor}>
                  Open in Unity ↗
                </button>
              </div>
              {unityScaffoldMsg && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: 'var(--status-approved)',
                    padding: '6px 9px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--status-approved-soft)',
                    border: '1px solid var(--status-approved-border)',
                  }}
                >
                  {unityScaffoldMsg}
                </div>
              )}
            </div>
          ) : undefined
        }
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  const leftPane = (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
      <SceneMapSwitcher
        allMapOptions={allMapOptions}
        activeMapKey={activeMapKey || (activeLevelRec ? `room::${activeLevelRec.path}` : '')}
        onSelectMapKey={handleSelectMapKey}
      />
      <SceneReviewQueueStrip
        alerts={compiledSceneReviews.alerts}
        activeMapKey={effectiveActiveMapKey}
        selectedAlertUid={selectedLevelNote ? `level_note:${selectedLevelNote.id}` : selected?.kind === 'pin' ? `pin:${selected.id}` : null}
        onSelectAlert={handleSelectReviewAlert}
      />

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
              const isSel = selected?.kind === 'entity' && selected.entityKind === ent.kind && selected.id === ent.id;
              const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, ent.kind, ent.id)];
              return (
                <button
                  key={`${ent.kind}-${ent.id}`}
                  data-testid={`scene-outliner-${ent.id}`}
                  className={isSel ? 'active' : 'ghost'}
                  onClick={() => selectEntityById(ent.kind, ent.id)}
                  onContextMenu={(e) => openEntityContextMenu(e, ent)}
                  style={{ justifyContent: 'space-between', textAlign: 'left', padding: '5px 8px' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', marginRight: 6, textTransform: 'capitalize' }}>
                      {ent.kind === 'torch' ? 'light' : ent.kind === 'spawn' ? 'enemy' : ent.kind === 'player_spawn' ? 'start' : ent.kind}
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

  const getDragXY = (kind: EntityKind, id: string, fallbackX: number, fallbackY: number, sub?: 'lever') => {
    if (dragState && dragState.kind === kind && dragState.id === id && dragState.sub === sub) {
      return { x: dragState.x, y: dragState.y };
    }
    return { x: fallbackX, y: fallbackY };
  };

  const centerPane = level ? (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      <CanvasStage
        backdrop={backdrop}
        onBackdropChange={setBackdrop}
        zoom={zoom}
        onZoomChange={setZoom}
        leftToolbar={
          <>
            <button
              className={!pinMode ? 'active' : 'ghost'}
              onClick={() => setPinMode(false)}
              style={{ padding: '4px 8px', fontSize: 11.5, whiteSpace: 'nowrap' }}
              title="Drag objects directly or nudge with Arrow keys (W)"
            >
              Move (W)
            </button>

            <button
              className={pinMode ? 'primary' : 'ghost'}
              onClick={() => setPinMode((v) => !v)}
              style={{ padding: '4px 8px', fontSize: 11.5, whiteSpace: 'nowrap' }}
              title="Click on the map (or Shift+Click anytime) to place a spatial note (P)"
            >
              {pinMode ? 'Click Map to Pin…' : '+ Pin (P)'}
            </button>

            <button
              className={snapOn ? 'active' : 'ghost'}
              onClick={() => setSnapOn((v) => !v)}
              style={{ padding: '4px 7px', fontSize: 11, whiteSpace: 'nowrap' }}
              title="Toggle grid snap (hold Shift while dragging to temporarily invert)"
            >
              Snap {snapOn ? `${snapStep}px` : 'Off'}
            </button>

            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                flexShrink: 0,
                paddingLeft: 6,
                marginLeft: 2,
                borderLeft: '1px solid var(--border-subtle)',
              }}
            >
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  color: 'var(--text-tertiary)',
                  whiteSpace: 'nowrap',
                }}
              >
                View
              </span>
              <div
                style={{
                  display: 'inline-flex',
                  flexShrink: 0,
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-subtle)',
                  overflow: 'hidden',
                }}
                role="group"
                aria-label="2D scene view mode"
              >
                <button
                  type="button"
                  data-testid="view-mode-textured"
                  className={viewMode === 'textured' ? 'active' : 'ghost'}
                  onClick={() => handleSetViewMode('textured')}
                  style={{ border: 'none', borderRadius: 0, padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                  title="WYSIWYG view with floor/wall tiles, lighting, and sprites"
                >
                  WYSIWYG
                </button>
                <button
                  type="button"
                  data-testid="view-mode-blueprint"
                  className={viewMode === 'blueprint' ? 'active' : 'ghost'}
                  onClick={() => handleSetViewMode('blueprint')}
                  style={{ border: 'none', borderRadius: 0, padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                  title="Abstract schematic blueprint view for layout auditing"
                >
                  Blueprint
                </button>
              </div>
            </span>

            <PopoverMenu
              label={hiddenLayerCount > 0 ? `Layers (${LAYER_LABELS.length - hiddenLayerCount}/${LAYER_LABELS.length})` : 'Layers'}
              active={hiddenLayerCount > 0 || elevationFilter !== 'all'}
              width={220}
            >
              <div className="section-heading">
                Floor level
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
                className="section-heading"
                style={{
                  borderTop: '1px solid var(--border-subtle)',
                  paddingTop: 8,
                }}
              >
                Visible layers
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {LAYER_LABELS.map(({ key, label, color }) => (
                  <label
                    key={key}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}
                  >
                    <input type="checkbox" checked={visibleLayers[key]} onChange={() => toggleLayer(key)} />
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block' }} />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              {(bevyApi.connected || (telemetry?.breadcrumbs?.length ?? 0) > 0) && (
                <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void bevyApi.clearTelemetry()}
                    style={{ width: '100%', justifyContent: 'center', fontSize: 11 }}
                  >
                    Clear Playtest Trail
                  </button>
                </div>
              )}
            </PopoverMenu>

            {statusNote && (
              <span style={{ fontSize: 11, color: 'var(--status-approved)', marginLeft: 4 }}>
                {statusNote}
              </span>
            )}
          </>
        }
        toolbarExtra={
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="ghost"
              disabled={roomUndo.past.length === 0}
              onClick={() => setRoomUndo((p) => undoStep(p))}
              style={{ fontSize: 11, padding: '3px 6px' }}
              title="Undo (Cmd+Z)"
            >
              Undo
            </button>
            <button
              type="button"
              className="ghost"
              disabled={roomUndo.future.length === 0}
              onClick={() => setRoomUndo((p) => redoStep(p))}
              style={{ fontSize: 11, padding: '3px 6px' }}
              title="Redo (Cmd+Shift+Z)"
            >
              Redo
            </button>
            {isRoomDirty && (
              <button
                type="button"
                className="ghost"
                onClick={() => setRoomUndo(createUndoState<LevelDef | null>(savedRoomSnapshot))}
                style={{ fontSize: 11, padding: '3px 6px' }}
              >
                Revert
              </button>
            )}
            <button
              type="button"
              data-testid="scene-save-btn"
              className={isRoomDirty ? 'primary' : ''}
              disabled={!isRoomDirty || savingRoom}
              onClick={() => void handleSaveRoom()}
              style={{ fontSize: 11.5, padding: '3px 10px' }}
              title="Save directly to level file (Cmd+S)"
            >
              {savingRoom ? 'Saving…' : isRoomDirty ? 'Save*' : 'Saved'}
            </button>
            {level.camera_bookmarks.length > 0 && (
              <PopoverMenu label="Cameras" align="right" width={190}>
                <div className="section-heading">
                  Focus camera on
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
            )}
          </div>
        }
      >
        <svg
          ref={svgRef}
          data-view-mode={viewMode}
          width={Math.min(640, Math.round(bounds.w * 0.6))}
          height={Math.min(460, Math.round(bounds.h * 0.6))}
          viewBox={`0 0 ${bounds.w} ${bounds.h}`}
          onClick={(e) => void handleSvgClick(e)}
          onContextMenu={(e) => openMapContextMenu(e)}
          style={{
            background: '#0a0c10',
            border: '1px solid var(--border-subtle)',
            borderRadius: 8,
            cursor: pinMode ? 'crosshair' : 'default',
          }}
        >
          {/* SVG defs for WYSIWYG tiled textures & torch radial glows */}
          {viewMode === 'textured' && (() => {
            const tileSz = Math.max(16, level.tile_size || 32);
            const floorTextures = Array.from(
              new Set(level.rooms.map((r) => r.floor_texture).filter((t): t is string => Boolean(t)))
            );
            const wallTextures = Array.from(
              new Set(
                [
                  ...level.walls.map((w) => w.texture),
                  ...level.gates.map((g) => g.texture),
                  ...level.secret_walls.map((sw) => sw.texture),
                ].filter((t): t is string => Boolean(t))
              )
            );
            return (
              <defs data-testid="wysiwyg-defs">
                {floorTextures.map((tex) => (
                  <pattern
                    key={tex}
                    id={sanitizePatternId('floor', tex)}
                    patternUnits="userSpaceOnUse"
                    width={tileSz}
                    height={tileSz}
                  >
                    <image
                      href={assetPreviewUrl(tex)}
                      width={tileSz}
                      height={tileSz}
                      preserveAspectRatio="none"
                      style={{ imageRendering: 'pixelated' }}
                    />
                  </pattern>
                ))}
                {wallTextures.map((tex) => (
                  <pattern
                    key={tex}
                    id={sanitizePatternId('wall', tex)}
                    patternUnits="userSpaceOnUse"
                    width={Math.max(16, tileSz / 2)}
                    height={Math.max(16, tileSz / 2)}
                  >
                    <image
                      href={assetPreviewUrl(tex)}
                      width={Math.max(16, tileSz / 2)}
                      height={Math.max(16, tileSz / 2)}
                      preserveAspectRatio="none"
                      style={{ imageRendering: 'pixelated' }}
                    />
                  </pattern>
                ))}
                {level.torches.map((t) => (
                  <radialGradient key={`glow_${t.id}`} id={sanitizePatternId('torch_glow', t.id)}>
                    <stop offset="0%" stopColor={rgbTintCss(t.color, Math.min(0.55, 0.34 * (t.intensity || 1)))} />
                    <stop offset="55%" stopColor={rgbTintCss(t.color, 0.14)} />
                    <stop offset="100%" stopColor={rgbTintCss(t.color, 0)} />
                  </radialGradient>
                ))}
              </defs>
            );
          })()}

          {/* Rooms */}
          {visibleLayers.room &&
            level.rooms
              .filter((r) => elevationFilter === 'all' || r.elevation === elevationFilter)
              .sort((a, b) => a.elevation - b.elevation)
              .map((r) => {
                const pos = getDragXY('room', r.id, r.x, r.y);
                const isSel = selected?.kind === 'entity' && selected.entityKind === 'room' && selected.id === r.id;
                const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, 'room', r.id)];
                const rx = toSvgX(pos.x);
                const ry = toSvgY(pos.y + r.height);
                const useTextured = viewMode === 'textured' && Boolean(r.floor_texture);
                return (
                  <g
                    key={r.id}
                    style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                    onPointerDown={(e) => startRoomEntityDrag(e, 'room', r.id, r.x, r.y)}
                  >
                    {useTextured && r.elevation > 0 && (
                      <rect
                        x={rx + 5}
                        y={ry + 6}
                        width={r.width}
                        height={r.height}
                        fill="rgba(0, 0, 0, 0.45)"
                        pointerEvents="none"
                      />
                    )}
                    <rect
                      x={rx}
                      y={ry}
                      width={r.width}
                      height={r.height}
                      fill={
                        useTextured
                          ? `url(#${sanitizePatternId('floor', r.floor_texture)})`
                          : r.elevation > 0
                            ? 'rgba(244, 196, 48, 0.18)'
                            : 'rgba(104, 116, 139, 0.18)'
                      }
                      stroke={
                        isSel
                          ? '#f4c430'
                          : rev && rev.status !== 'unreviewed'
                            ? '#4ecdc4'
                            : r.elevation > 0
                              ? '#d29922'
                              : '#3e475c'
                      }
                      strokeWidth={isSel ? 4 : 2}
                    />
                    {useTextured && (
                      <rect
                        x={rx}
                        y={ry}
                        width={r.width}
                        height={r.height}
                        fill={rgbTintCss(r.ambient_tint, 0.34)}
                        style={{ mixBlendMode: 'multiply' }}
                        pointerEvents="none"
                      />
                    )}
                  </g>
                );
              })}

          {/* Walls */}
          {visibleLayers.wall &&
            level.walls.map((w) => {
              const pos = getDragXY('wall', w.id, w.x, w.y);
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'wall' && selected.id === w.id;
              const useTextured = viewMode === 'textured' && Boolean(w.texture);
              return (
                <rect
                  key={w.id}
                  x={toSvgX(pos.x)}
                  y={toSvgY(pos.y + w.height)}
                  width={w.width}
                  height={w.height}
                  fill={useTextured ? `url(#${sanitizePatternId('wall', w.texture)})` : '#262c3a'}
                  stroke={isSel ? '#58d1eb' : '#161922'}
                  strokeWidth={isSel ? 3 : 1}
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                  onPointerDown={(e) => startRoomEntityDrag(e, 'wall', w.id, w.x, w.y)}
                />
              );
            })}

          {/* Gates */}
          {visibleLayers.gate &&
            level.gates.map((g) => {
              const pos = getDragXY('gate', g.id, g.x, g.y);
              const lever = getDragXY('gate', g.id, g.lever_x, g.lever_y, 'lever');
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'gate' && selected.id === g.id;
              const useTextured = viewMode === 'textured' && Boolean(g.texture);
              return (
                <g key={g.id}>
                  <rect
                    x={toSvgX(pos.x)}
                    y={toSvgY(pos.y + g.height)}
                    width={g.width}
                    height={g.height}
                    fill={useTextured ? `url(#${sanitizePatternId('wall', g.texture)})` : 'rgba(227, 179, 65, 0.52)'}
                    stroke={isSel ? '#ffffff' : '#e3b341'}
                    strokeWidth={isSel ? 3 : 2}
                    style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                    onPointerDown={(e) => startRoomEntityDrag(e, 'gate', g.id, g.x, g.y)}
                  />
                  {useTextured && (
                    <rect
                      x={toSvgX(pos.x)}
                      y={toSvgY(pos.y + g.height)}
                      width={g.width}
                      height={g.height}
                      fill="rgba(227, 179, 65, 0.36)"
                      pointerEvents="none"
                    />
                  )}
                  <line
                    x1={toSvgX(pos.x + g.width / 2)}
                    y1={toSvgY(pos.y + g.height / 2)}
                    x2={toSvgX(lever.x)}
                    y2={toSvgY(lever.y)}
                    stroke="#e3b341"
                    strokeDasharray="6 4"
                    strokeWidth={2}
                    pointerEvents="none"
                  />
                  <circle
                    cx={toSvgX(lever.x)}
                    cy={toSvgY(lever.y)}
                    r={9}
                    fill="#e3b341"
                    stroke={isSel ? '#ffffff' : '#0a0c10'}
                    strokeWidth={2}
                    style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                    onPointerDown={(e) => startRoomEntityDrag(e, 'gate', g.id, g.lever_x, g.lever_y, 'lever')}
                  />
                </g>
              );
            })}

          {/* Secrets */}
          {visibleLayers.secret &&
            level.secret_walls.map((sw) => {
              const pos = getDragXY('secret', sw.id, sw.x, sw.y);
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'secret' && selected.id === sw.id;
              const useTextured = viewMode === 'textured' && Boolean(sw.texture);
              return (
                <g key={sw.id}>
                  <rect
                    x={toSvgX(pos.x)}
                    y={toSvgY(pos.y + sw.height)}
                    width={sw.width}
                    height={sw.height}
                    fill={useTextured ? `url(#${sanitizePatternId('wall', sw.texture)})` : 'rgba(88, 209, 235, 0.32)'}
                    stroke={isSel ? '#ffffff' : '#58d1eb'}
                    strokeDasharray="5 3"
                    strokeWidth={isSel ? 3 : 2.5}
                    style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                    onPointerDown={(e) => startRoomEntityDrag(e, 'secret', sw.id, sw.x, sw.y)}
                  />
                  {useTextured && (
                    <rect
                      x={toSvgX(pos.x)}
                      y={toSvgY(pos.y + sw.height)}
                      width={sw.width}
                      height={sw.height}
                      fill="rgba(88, 209, 235, 0.22)"
                      pointerEvents="none"
                    />
                  )}
                </g>
              );
            })}

          {/* Lights */}
          {visibleLayers.torch &&
            level.torches.map((t) => {
              const pos = getDragXY('torch', t.id, t.x, t.y);
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'torch' && selected.id === t.id;
              const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, 'torch', t.id)];
              const sx = toSvgX(pos.x);
              const sy = toSvgY(pos.y);
              const useTextured = viewMode === 'textured';
              return (
                <g
                  key={t.id}
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                  onPointerDown={(e) => startRoomEntityDrag(e, 'torch', t.id, t.x, t.y)}
                >
                  <circle
                    cx={sx}
                    cy={sy}
                    r={useTextured ? t.radius * 0.65 : t.radius * 0.4}
                    fill={
                      useTextured
                        ? `url(#${sanitizePatternId('torch_glow', t.id)})`
                        : 'rgba(255, 148, 56, 0.10)'
                    }
                    stroke={isSel ? '#ffffff' : useTextured ? 'none' : 'rgba(255, 148, 56, 0.30)'}
                    strokeWidth={isSel ? 2 : 1}
                    pointerEvents="none"
                  />
                  {useTextured && t.texture ? (
                    <>
                      <image
                        href={assetPreviewUrl(t.texture)}
                        x={sx - 12}
                        y={sy - 12}
                        width={24}
                        height={24}
                        style={{ imageRendering: 'pixelated' }}
                      />
                      {isSel && <circle cx={sx} cy={sy} r={14} fill="none" stroke="#ffffff" strokeWidth={2.2} />}
                    </>
                  ) : (
                    <circle
                      cx={sx}
                      cy={sy}
                      r={isSel ? 10 : 7.5}
                      fill="#ff9438"
                      stroke={isSel ? '#ffffff' : rev && rev.status !== 'unreviewed' ? '#58d1eb' : '#0a0c10'}
                      strokeWidth={2.2}
                    />
                  )}
                </g>
              );
            })}

          {/* Pickups */}
          {visibleLayers.pickup &&
            level.pickups.map((pk) => {
              const pos = getDragXY('pickup', pk.id, pk.x, pk.y);
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'pickup' && selected.id === pk.id;
              const sx = toSvgX(pos.x);
              const sy = toSvgY(pos.y);
              const useTextured = viewMode === 'textured' && Boolean(pk.icon_texture);
              return useTextured ? (
                <g
                  key={pk.id}
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                  onPointerDown={(e) => startRoomEntityDrag(e, 'pickup', pk.id, pk.x, pk.y)}
                >
                  <image
                    href={assetPreviewUrl(pk.icon_texture)}
                    x={sx - 12}
                    y={sy - 12}
                    width={24}
                    height={24}
                    style={{ imageRendering: 'pixelated' }}
                  />
                  {isSel && (
                    <rect
                      x={sx - 14}
                      y={sy - 14}
                      width={28}
                      height={28}
                      rx={4}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={2.2}
                    />
                  )}
                </g>
              ) : (
                <rect
                  key={pk.id}
                  x={sx - 8}
                  y={sy - 8}
                  width={16}
                  height={16}
                  rx={3}
                  fill="#a371f7"
                  stroke={isSel ? '#fff' : '#0a0c10'}
                  strokeWidth={isSel ? 3 : 2}
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                  onPointerDown={(e) => startRoomEntityDrag(e, 'pickup', pk.id, pk.x, pk.y)}
                />
              );
            })}

          {/* NPCs */}
          {visibleLayers.npc &&
            (level.npcs || []).map((npc) => {
              const pos = getDragXY('npc', npc.id, npc.x, npc.y);
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'npc' && selected.id === npc.id;
              const sx = toSvgX(pos.x);
              const sy = toSvgY(pos.y);
              const useTextured = viewMode === 'textured' && Boolean(npc.sprite_texture);
              return (
                <g
                  key={npc.id}
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                  onPointerDown={(e) => startRoomEntityDrag(e, 'npc', npc.id, npc.x, npc.y)}
                >
                  {useTextured && npc.sprite_texture ? (
                    <>
                      <ellipse cx={sx} cy={sy + 12} rx={10} ry={4} fill="rgba(0, 0, 0, 0.45)" pointerEvents="none" />
                      <image
                        href={assetPreviewUrl(npc.sprite_texture)}
                        x={sx - 16}
                        y={sy - 16}
                        width={32}
                        height={32}
                        style={{ imageRendering: 'pixelated' }}
                      />
                      {isSel && <circle cx={sx} cy={sy} r={17} fill="none" stroke="#ffffff" strokeWidth={2.2} />}
                    </>
                  ) : (
                    <circle
                      cx={sx}
                      cy={sy}
                      r={11}
                      fill="#f2c14e"
                      stroke={isSel ? '#fff' : '#0a0c10'}
                      strokeWidth={isSel ? 3 : 2}
                    />
                  )}
                  <text
                    x={sx + (useTextured ? 18 : 14)}
                    y={sy + 4}
                    fill="#ffe89e"
                    fontSize="12"
                    fontFamily="sans-serif"
                    style={useTextured ? { paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 3 } : undefined}
                    pointerEvents="none"
                  >
                    {npc.name}
                  </text>
                </g>
              );
            })}

          {/* Enemies */}
          {visibleLayers.spawn &&
            level.spawns.map((sp) => {
              const pos = getDragXY('spawn', sp.id, sp.x, sp.y);
              const isSel = selected?.kind === 'entity' && selected.entityKind === 'spawn' && selected.id === sp.id;
              const rev = ledgerApi.ledger.level_entity_reviews[entityReviewKey(level.id, 'spawn', sp.id)];
              const sx = toSvgX(pos.x);
              const sy = toSvgY(pos.y);
              const useTextured = viewMode === 'textured' && Boolean(sp.sprite_texture);
              return (
                <g
                  key={sp.id}
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                  onPointerDown={(e) => startRoomEntityDrag(e, 'spawn', sp.id, sp.x, sp.y)}
                >
                  {useTextured && sp.sprite_texture ? (
                    <>
                      <ellipse cx={sx} cy={sy + 12} rx={10} ry={4} fill="rgba(0, 0, 0, 0.45)" pointerEvents="none" />
                      <image
                        href={assetPreviewUrl(sp.sprite_texture)}
                        x={sx - 16}
                        y={sy - 16}
                        width={32}
                        height={32}
                        style={{ imageRendering: 'pixelated' }}
                      />
                      {isSel && <circle cx={sx} cy={sy} r={17} fill="none" stroke="#ffd43b" strokeWidth={2.4} />}
                    </>
                  ) : (
                    <circle
                      cx={sx}
                      cy={sy}
                      r={11}
                      fill="#f85149"
                      stroke={isSel ? '#ffd43b' : rev && rev.status !== 'unreviewed' ? '#58d1eb' : '#fff'}
                      strokeWidth={isSel ? 3 : 2}
                    />
                  )}
                  <text
                    x={sx + (useTextured ? 18 : 14)}
                    y={sy + 4}
                    fill="#ffb4af"
                    fontSize="12"
                    fontFamily="sans-serif"
                    style={useTextured ? { paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 3 } : undefined}
                    pointerEvents="none"
                  >
                    {sp.enemy_id.replace(/_/g, ' ')}
                  </text>
                </g>
              );
            })}

          {/* Player Spawn (draggable!) */}
          {(() => {
            const p = getDragXY('player_spawn', 'player_spawn', level.player_spawn.x, level.player_spawn.y);
            const isSel = selected?.kind === 'entity' && selected.entityKind === 'player_spawn';
            const sx = toSvgX(p.x);
            const sy = toSvgY(p.y);
            const useTextured = viewMode === 'textured' && Boolean(level.player_texture);
            return useTextured && level.player_texture ? (
              <g
                style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                onPointerDown={(e) =>
                  startRoomEntityDrag(e, 'player_spawn', 'player_spawn', level.player_spawn.x, level.player_spawn.y)
                }
              >
                <ellipse cx={sx} cy={sy + 12} rx={10} ry={4} fill="rgba(0, 0, 0, 0.45)" pointerEvents="none" />
                <image
                  href={assetPreviewUrl(level.player_texture)}
                  x={sx - 16}
                  y={sy - 16}
                  width={32}
                  height={32}
                  style={{ imageRendering: 'pixelated' }}
                />
                {isSel && <circle cx={sx} cy={sy} r={17} fill="none" stroke="#ffffff" strokeWidth={2.4} />}
              </g>
            ) : (
              <circle
                cx={sx}
                cy={sy}
                r={isSel ? 12 : 10}
                fill="#3fb950"
                stroke="#ffffff"
                strokeWidth={isSel ? 3 : 2}
                style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                onPointerDown={(e) =>
                  startRoomEntityDrag(e, 'player_spawn', 'player_spawn', level.player_spawn.x, level.player_spawn.y)
                }
              />
            );
          })()}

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
              {(telemetry.events || []).map((ev, i) => {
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
              <circle cx={toSvgX(bevyApi.snapshot.camera.x)} cy={toSvgY(bevyApi.snapshot.camera.y)} r={5} fill="#58d1eb" />
            </g>
          )}

          {/* Top-Layer Room Labels */}
          {visibleLayers.room && (
            <g pointerEvents="none">
              {level.rooms
                .filter((r) => elevationFilter === 'all' || r.elevation === elevationFilter)
                .map((r) => {
                  const pos = getDragXY('room', r.id, r.x, r.y);
                  return (
                    <text
                      key={`lbl_${r.id}`}
                      x={toSvgX(pos.x) + (r.elevation > 0 ? 10 : 40)}
                      y={toSvgY(pos.y + r.height) + (r.elevation > 0 ? 18 : 50)}
                      fill={r.elevation > 0 ? '#ffd09b' : '#dbe5f7'}
                      fontSize="13"
                      fontWeight="600"
                      fontFamily="sans-serif"
                      style={{ paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 3 }}
                    >
                      {r.name}
                    </text>
                  );
                })}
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

          {/* Interactive 2D Axis-Locked Movement Gizmo on Selected Entity */}
          {!pinMode && selectedEntityItem && (() => {
            const isDraggingSelected =
              dragState &&
              dragState.kind === selectedEntityItem.kind &&
              dragState.id === selectedEntityItem.id &&
              !dragState.sub;
            const livePos = getDragXY(
              selectedEntityItem.kind,
              selectedEntityItem.id,
              selectedEntityItem.x,
              selectedEntityItem.y
            );
            let gx = toSvgX(livePos.x);
            let gy = toSvgY(livePos.y);
            if (typeof selectedEntityItem.width === 'number' && typeof selectedEntityItem.height === 'number') {
              gx = toSvgX(livePos.x + selectedEntityItem.width / 2);
              gy = toSvgY(livePos.y + selectedEntityItem.height / 2);
            }
            return (
              <Gizmo2D
                x={gx}
                y={gy}
                yUp
                size={52}
                activeAxis={isDraggingSelected ? dragState.axis : null}
                coordLabel={isDraggingSelected ? `x:${Math.round(livePos.x)} y:${Math.round(livePos.y)}` : undefined}
                onAxisPointerDown={(e, axis) =>
                  startRoomEntityDrag(
                    e,
                    selectedEntityItem.kind,
                    selectedEntityItem.id,
                    selectedEntityItem.x,
                    selectedEntityItem.y,
                    undefined,
                    axis
                  )
                }
              />
            );
          })()}
        </svg>
      </CanvasStage>
    </div>
  ) : (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading world map…</div>
  );

  const selectedEntityRev =
    level && selectedEntityItem
      ? ledgerApi.ledger.level_entity_reviews[
          entityReviewKey(level.id, selectedEntityItem.kind, selectedEntityItem.id)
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
            <DebouncedLedgerTextarea
              targetKey={`blueprint-pin::${selected.pin.id}`}
              rows={4}
              value={selected.pin.note}
              onCommit={(val) => {
                const updated = { ...selected.pin, note: val };
                setSelected({ kind: 'pin', id: updated.id, pin: updated });
                void ledgerApi.saveLevelPin(updated);
              }}
              placeholder="Describe layout, lighting, or encounter changes needed here…"
            />
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button onClick={() => void handleFocusCamera(selected.pin.x, selected.pin.y, 0.55)}>Focus Camera</button>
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
      ) : selectedEntityItem && level && selectedEntityRev ? (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <ObjectPropertyEditor
            title={selectedEntityItem.label}
            subtitle={`${selectedEntityItem.kind === 'torch' ? 'Light' : selectedEntityItem.kind === 'spawn' ? 'Enemy' : selectedEntityItem.kind} · ${
              selectedEntityItem.elevation > 0 ? 'Raised floor' : 'Ground floor'
            }`}
            dimension="2d"
            editable={true}
            position={[selectedEntityItem.x, selectedEntityItem.y]}
            positionStep={snapOn ? snapStep : 1}
            rectSize={
              typeof selectedEntityItem.width === 'number' && typeof selectedEntityItem.height === 'number'
                ? { width: selectedEntityItem.width, height: selectedEntityItem.height }
                : undefined
            }
            basicProps={extractBasicProperties(selectedEntityItem.data, EXCLUDED_BLUEPRINT_PROPS)}
            rawObject={selectedEntityItem.data}
            onPositionChange={(next) =>
              moveBlueprintEntity(selectedEntityItem.kind, selectedEntityItem.id, next[0] ?? 0, next[1] ?? 0)
            }
            onRectSizeChange={(sz) => {
              const nextLvl = mutateBlueprintEntity(level, selectedEntityItem.kind, selectedEntityItem.id, (obj) => ({
                ...obj,
                width: sz.width,
                height: sz.height,
              }));
              commitRoom(nextLvl);
            }}
            onPropertyChange={(key, val) => editBlueprintProperty(selectedEntityItem.kind, selectedEntityItem.id, key, val)}
            onDuplicate={
              selectedEntityItem.kind !== 'player_spawn'
                ? () => {
                    const { next, newId } = duplicateBlueprintEntity(
                      level,
                      selectedEntityItem.kind,
                      selectedEntityItem.id,
                      snapStep
                    );
                    commitRoom(next);
                    setSelected({ kind: 'entity', entityKind: selectedEntityItem.kind, id: newId });
                  }
                : undefined
            }
            onDelete={
              selectedEntityItem.kind !== 'player_spawn'
                ? () => {
                    commitRoom(deleteBlueprintEntity(level, selectedEntityItem.kind, selectedEntityItem.id));
                    setSelected(null);
                  }
                : undefined
            }
          />
          <Disclosure title="Review Verdict & Notes for Agent">
            <VerdictPanel
              title={selectedEntityItem.label}
              subtitle="Optional agent handoff note"
              modality="level_entity"
              showTargetTier={false}
              status={selectedEntityRev.status}
              tags={selectedEntityRev.tags}
              note={selectedEntityRev.note}
              replies={selectedEntityRev.replies}
              onDeleteReply={(rep) => {
                const entityKey = entityReviewKey(level.id, selectedEntityItem.kind, selectedEntityItem.id);
                void ledgerApi.deleteInboxItemReply(
                  {
                    uid: `level_entity_reviews:${entityKey}`,
                    bucket: selectedEntityRev.status === 're-review' ? 're-verify' : 'agent',
                    section: 'level_entity_reviews',
                    tabId: 'levels',
                    sectionLabel: 'World & Scene',
                    key: entityKey,
                    title: entityKey,
                    status: selectedEntityRev.status,
                    note: selectedEntityRev.note || '',
                    tags: selectedEntityRev.tags || [],
                  },
                  rep.id
                );
              }}
              agentFix={selectedEntityRev.agent_fix}
              source={selectedEntityRev.source}
              onChange={(patch) =>
                void ledgerApi.setLevelEntityVerdict({
                  key: entityReviewKey(level.id, selectedEntityItem.kind, selectedEntityItem.id),
                  ...patch,
                })
              }
              extra={
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button onClick={() => void handleFocusCamera(selectedEntityItem.x, selectedEntityItem.y, 0.6)}>
                    Focus Camera
                  </button>
                  <button
                    disabled={!bevyApi.connected}
                    onClick={() => void handleMovePlayer(selectedEntityItem.x, selectedEntityItem.y)}
                  >
                    Move Player Here
                  </button>
                  <button
                    onClick={() =>
                      void handleTakeScreenshot(
                        `inspect_${selectedEntityItem.id}`,
                        selectedEntityItem.x,
                        selectedEntityItem.y,
                        0.6
                      )
                    }
                  >
                    Screenshot
                  </button>
                </div>
              }
            />
          </Disclosure>
        </div>
      ) : selectedLevelNote ? (
        <SceneLevelNoteInspector
          note={selectedLevelNote}
          sceneLabel={level?.name || null}
          ledgerApi={ledgerApi}
          onClose={() => setSelectedLevelNoteId(null)}
        />
      ) : (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <strong>Area Notes</strong>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              {level?.name || 'Select an area'}
            </div>
          </div>
          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            Drag any torch, pickup, spawn, gate, lever, wall, or room directly on the map and press{' '}
            <strong>Save (Cmd+S)</strong>. Live edits stream directly to the running game window.
          </p>
          <DebouncedLedgerTextarea
            targetKey={`blueprint-general::${level?.id || 'none'}`}
            rows={5}
            value={(level && ledgerApi.ledger.level_general_feedback?.[level.id]) || ''}
            onCommit={(val) => {
              if (level) void ledgerApi.setLevelGeneralFeedback(level.id, val);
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
                      <span style={{ color: 'var(--text-primary)' }}>{secs.toFixed(1)}s</span>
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

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={265} rightWidth={320} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
