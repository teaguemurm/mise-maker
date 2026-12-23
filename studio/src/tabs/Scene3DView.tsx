import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AgentFixBanner } from '../design/AgentFixBanner.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { DebouncedLedgerTextarea } from '../design/DebouncedLedgerTextarea.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { GroupAssignModal, MultiSelectionPanel } from '../design/MultiSelectionPanel.tsx';
import { ObjectPropertyEditor } from '../design/ObjectPropertyEditor.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { useDataFieldContext } from '../design/useDataFieldContext.ts';
import { ExternalEditBanner, useExternalFileGuard } from '../design/useExternalFileGuard.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { disposeObject3D } from '../shared/threeDispose.ts';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { broadcastLiveTransform, saveStructuredDataFile } from '../shared/liveSceneSync.ts';
import {
  addSceneObject,
  alignSceneObjects,
  createUndoState,
  deleteSceneObject,
  deleteSceneObjects,
  distributeSceneObjects,
  duplicateSceneObject,
  duplicateSceneObjects,
  extractBasicProperties,
  groupSceneObjects,
  listCustomGroups,
  parseSceneDocument,
  patchSceneObjectProperty,
  patchSceneObjectsProperty,
  patchSceneObjectsTransform,
  patchSceneObjectTransform,
  pushUndoState,
  redoStep,
  type SceneDocument,
  type SceneObject,
  type SceneObjectGroup,
  scenePosToThree,
  sceneRotDegToThreeEuler,
  type SceneProxyShape,
  threePosToScene,
  type UndoState,
  undoStep,
} from '../shared/sceneModel.ts';
import type { GeneralFeedbackNote, LevelPin, ReviewStatus } from '../shared/types.ts';
import {
  SceneLevelNoteInspector,
  SceneMapSwitcher,
  SceneReviewQueueStrip,
  type SceneMapOption,
  type SceneReviewAlert,
} from './SceneReviewControls.tsx';

export interface Scene3DViewProps {
  fileRel: string;
  initialRawDoc: unknown;
  codecKind?: string;
  allMapOptions: SceneMapOption[];
  activeMapKey: string;
  onSelectMapKey: (key: string) => void;
  onSavedRawDoc: (fileRel: string, nextRawDoc: unknown) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  onCopySetupPrompt: () => void;
  copiedPrompt: boolean;
  forceReadOnly?: boolean;
  engine?: string;
  onOpenUnityEditor?: () => void;
  onOpenGodotEditor?: () => void;
  navigationTarget?: { target: string; nonce: number } | null;
  reviewAlerts?: SceneReviewAlert[];
  onSelectReviewAlert?: (alert: SceneReviewAlert) => void;
  selectedLevelNote?: GeneralFeedbackNote | null;
  onClearLevelNote?: () => void;
}

type ToolMode = 'translate' | 'rotate' | 'scale' | 'pin';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const PIN_CATEGORIES = ['layout', 'sightline', 'lighting', 'clearance', 'encounter', 'polish'];
const UNITY_META_EXCLUDE = new Set([
  'hierarchyPath',
  'hierarchy_path',
  'prefabPath',
  'prefab_path',
  'tag',
  'layer',
  'components',
]);

function assetUrl(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '').replace(/^assets\//, '');
  return `/api/files/asset/${clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

function createCameraFrustumGroup(
  fovDeg = 50,
  aspect = 16 / 9,
  depth = 4.2,
  colorHex = '#58d1eb',
  opacity = 0.9
): THREE.Group {
  const grp = new THREE.Group();
  const color = new THREE.Color(colorHex);

  // Camera body + lens barrel facing -Z (standard Three.js camera forward)
  const bodyMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.25,
    roughness: 0.4,
    metalness: 0.2,
    flatShading: true,
    transparent: opacity < 1,
    opacity,
  });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.32, 0.56), bodyMat);
  grp.add(body);

  const lens = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14, 0.18, 0.24, 12),
    new THREE.MeshStandardMaterial({ color: '#1b2230', roughness: 0.3, metalness: 0.5 })
  );
  lens.rotation.x = Math.PI / 2;
  lens.position.z = -0.36;
  grp.add(lens);

  // Wireframe perspective frustum cone along -Z
  const halfH = Math.tan(((Math.max(15, Math.min(120, fovDeg)) * Math.PI) / 180) / 2) * depth;
  const halfW = halfH * Math.max(0.5, Math.min(3, aspect));
  const tl = [-halfW, halfH, -depth];
  const tr = [halfW, halfH, -depth];
  const br = [halfW, -halfH, -depth];
  const bl = [-halfW, -halfH, -depth];
  const apex = [0, 0, -0.25];
  // Small "up" triangle above the far plane top edge
  const upL = [-halfW * 0.22, halfH + 0.08, -depth];
  const upR = [halfW * 0.22, halfH + 0.08, -depth];
  const upT = [0, halfH + 0.42, -depth];

  const verts = new Float32Array([
    ...apex, ...tl,
    ...apex, ...tr,
    ...apex, ...br,
    ...apex, ...bl,
    ...tl, ...tr,
    ...tr, ...br,
    ...br, ...bl,
    ...bl, ...tl,
    ...upL, ...upR,
    ...upR, ...upT,
    ...upT, ...upL,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const lines = new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: Math.min(1, opacity) })
  );
  grp.add(lines);
  return grp;
}

function createProxyMesh(obj: SceneObject): THREE.Object3D {
  if (obj.shape === 'camera') {
    const fov = typeof obj.rawObject.fov === 'number' && Number.isFinite(obj.rawObject.fov) ? obj.rawObject.fov : 50;
    const aspect =
      typeof obj.rawObject.aspect === 'number' && Number.isFinite(obj.rawObject.aspect)
        ? obj.rawObject.aspect
        : 16 / 9;
    return createCameraFrustumGroup(fov, aspect, 4.2, obj.color || '#58d1eb', 0.92);
  }
  const grp = new THREE.Group();
  const color = new THREE.Color(obj.color || '#4ecdc4');
  let sharedMat: THREE.MeshStandardMaterial | null = null;
  const getMat = () => {
    if (!sharedMat) {
      sharedMat = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.55,
        metalness: 0.1,
        flatShading: true,
      });
    }
    return sharedMat;
  };

  const [sw, sh, sd] = obj.size || [1, 1, 1];
  let mesh: THREE.Mesh;

  if (obj.shape === 'light') {
    mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 12, 10),
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.85, roughness: 0.3 })
    );
    mesh.position.y = 0.28;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.5, 24),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.45 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    grp.add(ring);
  } else if (obj.shape === 'spawn') {
    mesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.75, 6, 12), getMat());
    mesh.position.y = 0.7;
    const arrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.18, 0.45, 8),
      new THREE.MeshStandardMaterial({ color: '#ffffff', flatShading: true })
    );
    arrow.rotation.x = Math.PI / 2;
    arrow.position.set(0, 0.7, 0.55);
    grp.add(arrow);
  } else if (obj.shape === 'capsule') {
    mesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.7, 6, 12), getMat());
    mesh.position.y = 0.68;
  } else if (obj.shape === 'cylinder') {
    mesh = new THREE.Mesh(new THREE.CylinderGeometry(sw * 0.45, sw * 0.5, sh, 10), getMat());
    mesh.position.y = sh * 0.5;
  } else if (obj.shape === 'sphere') {
    mesh = new THREE.Mesh(new THREE.SphereGeometry(Math.max(sw, sh) * 0.45, 14, 10), getMat());
    mesh.position.y = Math.max(sw, sh) * 0.45;
  } else if (obj.shape === 'marker') {
    mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.38, 0), getMat());
    mesh.position.y = 0.5;
  } else {
    mesh = new THREE.Mesh(new THREE.BoxGeometry(sw, sh, sd), getMat());
    mesh.position.y = sh * 0.5;
  }

  mesh.castShadow = true;
  mesh.receiveShadow = true;
  grp.add(mesh);
  return grp;
}

export const Scene3DView: React.FC<Scene3DViewProps> = ({
  fileRel,
  initialRawDoc,
  codecKind,
  allMapOptions,
  activeMapKey,
  onSelectMapKey,
  onSavedRawDoc,
  ledgerApi,
  bevyApi,
  onCopySetupPrompt,
  copiedPrompt,
  forceReadOnly = false,
  engine,
  onOpenUnityEditor,
  onOpenGodotEditor,
  navigationTarget,
  reviewAlerts = [],
  onSelectReviewAlert,
  selectedLevelNote = null,
  onClearLevelNote,
}) => {
  const [undo, setUndo] = useState<UndoState<unknown>>(() => createUndoState(initialRawDoc));
  const [savedSnapshot, setSavedSnapshot] = useState<unknown>(initialRawDoc);
  const [toolMode, setToolMode] = useState<ToolMode>('translate');
  const [snapOn, setSnapOn] = useState(true);
  const [localSpace, setLocalSpace] = useState(false);
  const [backdrop, setBackdrop] = useState<'dark' | 'slate' | 'light'>('dark');
  const [showGameCam, setShowGameCam] = useState(true);
  const [gameCamPreview, setGameCamPreview] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [groupByKind, setGroupByKind] = useState<boolean>(true);
  const [collapsedKinds, setCollapsedKinds] = useState<Set<string>>(new Set());
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupModalTargets, setGroupModalTargets] = useState<SceneObject[]>([]);
  const savedEditorCamRef = useRef<{ pos: [number, number, number]; target: [number, number, number]; fov: number } | null>(null);
  const [search, setSearch] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [hiddenKinds, setHiddenKinds] = useState<Set<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [webglError, setWebglError] = useState<string | null>(null);
  const [rendererEpoch, setRendererEpoch] = useState(0);
  const pendingUndoBaseRef = useRef<unknown | null>(null);
  const ctxMenu = useContextMenu();

  // Reset undo state when switching files
  const lastFileRelRef = useRef<string>('');
  const lastInitialJsonRef = useRef<string>('');
  const lastHandledNavRef = useRef<number>(0);
  const lastFocusedNavNonceRef = useRef<number>(0);
  const framedSceneKeyRef = useRef<string>('');
  useEffect(() => {
    const nextJson = JSON.stringify(initialRawDoc);
    if (fileRel !== lastFileRelRef.current || nextJson !== lastInitialJsonRef.current) {
      const fileChanged = fileRel !== lastFileRelRef.current;
      lastFileRelRef.current = fileRel;
      lastInitialJsonRef.current = nextJson;
      setUndo(createUndoState(initialRawDoc));
      setSavedSnapshot(initialRawDoc);
      if (fileChanged) {
        setSelectedIds([]);
        setSelectionAnchorId(null);
        setSelectedPinId(null);
        setHiddenIds(new Set());
        setHiddenKinds(new Set());
        setCollapsedKinds(new Set());
        setFlaggedOnly(false);
        lastHandledNavRef.current = 0;
      }
      setStatusMsg('');
    }
  }, [fileRel, initialRawDoc]);

  const rawDoc = undo.present;
  const { fieldContext } = useDataFieldContext(fileRel);
  const isDirty = useMemo(() => JSON.stringify(rawDoc) !== JSON.stringify(savedSnapshot), [rawDoc, savedSnapshot]);

  const reloadAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      reloadAbortRef.current?.abort();
    };
  }, []);

  const reloadSceneFromDisk = useCallback(async () => {
    reloadAbortRef.current?.abort();
    const controller = new AbortController();
    reloadAbortRef.current = controller;
    try {
      const resp = await fetch(`/api/data/file?path=${encodeURIComponent(fileRel)}`, {
        signal: controller.signal,
      });
      if (!resp.ok || controller.signal.aborted) return;
      const doc = (await resp.json()) as { data?: unknown };
      if (controller.signal.aborted) return;
      if (doc.data !== undefined) {
        setUndo(createUndoState(doc.data));
        setSavedSnapshot(doc.data);
        onSavedRawDoc(fileRel, doc.data);
      }
    } catch {
      // ignore
    }
  }, [fileRel, onSavedRawDoc]);

  const externalGuard = useExternalFileGuard({
    fileRel,
    isDirty,
    onReload: reloadSceneFromDisk,
  });

  const sceneDoc = useMemo<SceneDocument | null>(() => {
    const parsed = parseSceneDocument(fileRel, rawDoc);
    if (!parsed) return null;
    if (forceReadOnly || engine === 'unity') {
      const isUnity = engine === 'unity' || parsed.sourceEngine === 'unity';
      return {
        ...parsed,
        editable: false,
        sourceEngine: parsed.sourceEngine || (isUnity ? 'unity' : undefined),
        coordinateSystem: parsed.coordinateSystem || (isUnity ? 'left-handed' : 'right-handed'),
        readOnlyReason:
          parsed.readOnlyReason ||
          (isUnity
            ? 'Read-only Unity scene mirror — inspect, drop pins, and leave notes for your agent, or edit directly in Unity.'
            : 'This scene snapshot is read-only. Drop pins or verdicts for your agent to request edits.'),
      };
    }
    return parsed;
  }, [fileRel, rawDoc, forceReadOnly, engine]);
  const coordSys = sceneDoc?.coordinateSystem || 'right-handed';
  const isUnityMirror = sceneDoc?.sourceEngine === 'unity' || engine === 'unity';
  const isGodotTscn = sceneDoc?.sourceEngine === 'godot' && !sceneDoc.editable;
  const objects = sceneDoc?.objects ?? [];

  const scenePins = useMemo(
    () => (sceneDoc ? (ledgerApi.ledger.level_pins || []).filter((p) => p.level === sceneDoc.id) : []),
    [ledgerApi.ledger.level_pins, sceneDoc]
  );

  const uniqueKinds = useMemo(() => Array.from(new Set(objects.map((o) => o.kind))).sort(), [objects]);

  const flaggedObjectStatusById = useMemo(() => {
    const map = new Map<string, 're-review' | 'edit' | 'redo'>();
    const prefix = sceneDoc?.id || fileRel;
    for (const o of objects) {
      const rev =
        ledgerApi.ledger.level_entity_reviews?.[`${prefix}::${o.kind}::${o.id}`] ||
        ledgerApi.ledger.level_entity_reviews?.[`${prefix}::${o.id}`];
      if (!rev) continue;
      if (rev.status === 're-review') map.set(o.id, 're-review');
      else if (rev.status === 'redo') map.set(o.id, 'redo');
      else if (rev.status === 'edit' || (rev.status !== 'approved' && rev.status !== 'deferred' && rev.note?.trim())) {
        map.set(o.id, 'edit');
      }
    }
    return map;
  }, [objects, sceneDoc?.id, fileRel, ledgerApi.ledger.level_entity_reviews]);

  const filteredObjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return objects.filter((o) => {
      if (flaggedOnly && !flaggedObjectStatusById.has(o.id)) return false;
      if (hiddenKinds.has(o.kind)) return false;
      if (
        q &&
        !o.id.toLowerCase().includes(q) &&
        !o.label.toLowerCase().includes(q) &&
        !o.kind.toLowerCase().includes(q) &&
        !(o.group && o.group.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [objects, hiddenKinds, search, flaggedOnly, flaggedObjectStatusById]);

  const groupedOutliner = useMemo(() => groupSceneObjects(filteredObjects), [filteredObjects]);
  const existingGroups = useMemo(() => listCustomGroups(objects), [objects]);

  const visibleOutlinerIds = useMemo(() => {
    if (!groupByKind || search.trim()) return filteredObjects.map((o) => o.id);
    const ids: string[] = [];
    for (const grp of groupedOutliner) {
      if (!collapsedKinds.has(grp.key)) {
        for (const item of grp.items) ids.push(item.id);
      }
    }
    return ids;
  }, [groupByKind, search, filteredObjects, groupedOutliner, collapsedKinds]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedObjects = useMemo(
    () => objects.filter((o) => selectedIdSet.has(o.id)),
    [objects, selectedIdSet]
  );
  const selectedObject = selectedObjects.length === 1 ? selectedObjects[0] : null;

  const selectedPin = useMemo(
    () => (selectedPinId ? scenePins.find((p) => p.id === selectedPinId) || null : null),
    [selectedPinId, scenePins]
  );

  useEffect(() => {
    if (selectedLevelNote) {
      setSelectedIds([]);
      setSelectionAnchorId(null);
      setSelectedPinId(null);
    }
  }, [selectedLevelNote]);

  const selectSingle = useCallback((id: string) => {
    setSelectedPinId(null);
    setSelectedIds([id]);
    setSelectionAnchorId(id);
    onClearLevelNote?.();
  }, [onClearLevelNote]);

  const clearSelection = useCallback(() => {
    setSelectedIds([]);
    setSelectionAnchorId(null);
    setSelectedPinId(null);
  }, []);

  const toggleSelectionId = useCallback((id: string) => {
    setSelectedPinId(null);
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setSelectionAnchorId(id);
  }, []);

  // Refs for Three.js lifecycle
  const mountRef = useRef<HTMLDivElement | null>(null);
  const threeRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    orbit: OrbitControls;
    transform: TransformControls;
    objectsRoot: THREE.Group;
    pinsRoot: THREE.Group;
    liveCamRoot: THREE.Group;
    selectionPivot: THREE.Group;
    selectionHelpersRoot: THREE.Group;
    pivotDragStart: {
      pivotPos: THREE.Vector3;
      pivotQuatInv: THREE.Quaternion;
      pivotScale: THREE.Vector3;
      items: Array<{
        id: string;
        grp: THREE.Group;
        pos: THREE.Vector3;
        quat: THREE.Quaternion;
        scale: THREE.Vector3;
      }>;
    } | null;
    grid: THREE.GridHelper;
    groupById: Map<string, THREE.Group>;
    glbCache: Map<string, Promise<THREE.Group | null>>;
    textureCache: Map<string, Promise<THREE.Texture | null>>;
    billboardMeshes: Map<string, { mesh: THREE.Object3D; mode: 'y' | 'enabled' }>;
    loader: GLTFLoader;
    textureLoader: THREE.TextureLoader;
    isDraggingGizmo: boolean;
    rafId: number;
  } | null>(null);

  const viewportMenuHandlersRef = useRef<{
    openObject: (e: MouseEvent, obj: SceneObject) => void;
    openPin: (e: MouseEvent, pin: LevelPin) => void;
    openEmpty: (e: MouseEvent, worldPos: [number, number, number]) => void;
  }>({
    openObject: () => {},
    openPin: () => {},
    openEmpty: () => {},
  });

  // Latest callbacks kept in refs so Three.js event listeners stay fresh without recreating renderer
  const latestRef = useRef({
    rawDoc,
    sceneDoc,
    objects,
    scenePins,
    selectedIds,
    selectedObjects,
    toolMode,
    snapOn,
    bevyConnected: bevyApi.connected,
    fileRel,
    ledgerApi,
  });
  latestRef.current = {
    rawDoc,
    sceneDoc,
    objects,
    scenePins,
    selectedIds,
    selectedObjects,
    toolMode,
    snapOn,
    bevyConnected: bevyApi.connected,
    fileRel,
    ledgerApi,
  };

  const commitDoc = useCallback((nextDoc: unknown) => {
    setUndo((prev) => pushUndoState(prev, nextDoc));
  }, []);

  const handleSave = useCallback(async () => {
    if (!sceneDoc?.editable) return;
    setSaving(true);
    setStatusMsg('');
    try {
      await saveStructuredDataFile(fileRel, rawDoc, codecKind);
      setSavedSnapshot(rawDoc);
      onSavedRawDoc(fileRel, rawDoc);
      if (bevyApi.connected) void bevyApi.reloadData();
      setStatusMsg('Saved scene');
      window.setTimeout(() => setStatusMsg(''), 2000);
    } catch (err) {
      setStatusMsg(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }, [sceneDoc, fileRel, rawDoc, codecKind, onSavedRawDoc, bevyApi]);

  const handleTransformEdit = useCallback(
    (
      obj: SceneObject,
      patch: { position?: [number, number, number]; rotationDeg?: [number, number, number]; scale?: [number, number, number] },
      pushToUndo = true
    ) => {
      if (!sceneDoc?.editable || obj.locked) return;
      const next = patchSceneObjectTransform(rawDoc, obj, patch, '3d', sceneDoc.rotationUnit);
      if (pushToUndo) {
        const base = pendingUndoBaseRef.current ?? rawDoc;
        pendingUndoBaseRef.current = null;
        if (JSON.stringify(base) !== JSON.stringify(next)) {
          setUndo((prev) => pushUndoState({ ...prev, present: base }, next));
        } else {
          setUndo((prev) => ({ ...prev, present: next }));
        }
      } else {
        if (pendingUndoBaseRef.current === null) {
          pendingUndoBaseRef.current = rawDoc;
        }
        setUndo((prev) => ({ ...prev, present: next }));
      }
      broadcastLiveTransform(
        {
          file: fileRel,
          entityId: obj.id,
          kind: obj.kind,
          position: patch.position ?? obj.position,
          rotation: patch.rotationDeg ?? obj.rotationDeg,
          scale: patch.scale ?? obj.scale,
          forwardToBevy: bevyApi.connected,
        },
        { throttleMs: pushToUndo ? 0 : 50 }
      );
    },
    [sceneDoc, rawDoc, fileRel, bevyApi.connected]
  );

  const handleAddObject = useCallback(
    (spec: {
      idPrefix: string;
      label: string;
      kind: string;
      asset?: string;
      shape?: SceneProxyShape;
      color?: string;
      extra?: Record<string, unknown>;
      position?: [number, number, number];
    }) => {
      if (!sceneDoc?.editable) return;
      const target = threeRef.current?.orbit.target;
      const tx = target ? Math.round(target.x * 2) / 2 : 0;
      const tz = target ? Math.round(target.z * 2) / 2 : 0;
      const spawnPos: [number, number, number] = spec.position
        ? spec.position
        : spec.kind === 'camera'
          ? [tx, 6, tz + 10]
          : [tx, spec.kind === 'light' ? 2.5 : 0, tz];
      const { position: _ignoredPos, ...restSpec } = spec;
      const { nextDoc, newId } = addSceneObject(rawDoc, sceneDoc, {
        ...restSpec,
        position: spawnPos,
        ...(spec.kind === 'camera' ? { extra: { ...(spec.extra || {}), target: [tx, 1, tz] } } : {}),
      });
      commitDoc(nextDoc);
      selectSingle(newId);
      setStatusMsg(`Added ${spec.label}`);
      window.setTimeout(() => setStatusMsg(''), 1800);
    },
    [sceneDoc, rawDoc, commitDoc, selectSingle]
  );

  const handlePropertyEdit = useCallback(
    (obj: SceneObject, propKey: string, value: unknown) => {
      if (!sceneDoc?.editable) return;
      const next = patchSceneObjectProperty(rawDoc, obj, propKey, value);
      commitDoc(next);
      broadcastLiveTransform({
        file: fileRel,
        entityId: obj.id,
        kind: obj.kind,
        props: { [propKey]: value },
        forwardToBevy: bevyApi.connected,
      });
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleBatchPropertyEdit = useCallback(
    (targets: SceneObject[], propKey: string, value: unknown) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      commitDoc(patchSceneObjectsProperty(rawDoc, targets, propKey, value));
      for (const obj of targets) {
        broadcastLiveTransform({
          file: fileRel,
          entityId: obj.id,
          kind: obj.kind,
          props: { [propKey]: value },
          forwardToBevy: bevyApi.connected,
        });
      }
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleBatchOffset = useCallback(
    (targets: SceneObject[], delta: [number, number, number]) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      const unlocked = targets.filter((o) => !o.locked);
      if (unlocked.length === 0) return;
      const next = patchSceneObjectsTransform(
        rawDoc,
        unlocked,
        (o) => ({ position: [o.position[0] + delta[0], o.position[1] + delta[1], o.position[2] + delta[2]] }),
        '3d',
        sceneDoc.rotationUnit
      );
      commitDoc(next);
      for (const obj of unlocked) {
        broadcastLiveTransform({
          file: fileRel,
          entityId: obj.id,
          kind: obj.kind,
          position: [obj.position[0] + delta[0], obj.position[1] + delta[1], obj.position[2] + delta[2]],
          forwardToBevy: bevyApi.connected,
        });
      }
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleBatchAlign = useCallback(
    (targets: SceneObject[], axis: 0 | 1 | 2, mode: 'min' | 'center' | 'max') => {
      if (!sceneDoc?.editable || targets.length < 2) return;
      commitDoc(alignSceneObjects(rawDoc, targets, axis, mode, '3d', sceneDoc.rotationUnit));
    },
    [sceneDoc, rawDoc, commitDoc]
  );

  const handleBatchDistribute = useCallback(
    (targets: SceneObject[], axis: 0 | 1 | 2) => {
      if (!sceneDoc?.editable || targets.length < 3) return;
      commitDoc(distributeSceneObjects(rawDoc, targets, axis, '3d', sceneDoc.rotationUnit));
    },
    [sceneDoc, rawDoc, commitDoc]
  );

  const handleDuplicate = useCallback(
    (obj: SceneObject) => {
      if (!sceneDoc?.editable) return;
      const step = Math.max(0.5, sceneDoc.unitSize);
      const { nextDoc, newId } = duplicateSceneObject(rawDoc, obj, [step, 0, step], '3d', sceneDoc.rotationUnit);
      commitDoc(nextDoc);
      selectSingle(newId);
    },
    [sceneDoc, rawDoc, commitDoc, selectSingle]
  );

  const handleBatchDuplicate = useCallback(
    (targets: SceneObject[]) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      if (targets.length === 1) {
        handleDuplicate(targets[0]);
        return;
      }
      const step = Math.max(0.5, sceneDoc.unitSize);
      const { nextDoc, newIds } = duplicateSceneObjects(rawDoc, targets, [step, 0, step], '3d', sceneDoc.rotationUnit);
      commitDoc(nextDoc);
      setSelectedPinId(null);
      setSelectedIds(newIds);
      setSelectionAnchorId(newIds[newIds.length - 1] || null);
    },
    [sceneDoc, rawDoc, commitDoc, handleDuplicate]
  );

  const handleDelete = useCallback(
    (obj: SceneObject) => {
      if (!sceneDoc?.editable) return;
      const nextDoc = deleteSceneObject(rawDoc, obj);
      commitDoc(nextDoc);
      clearSelection();
    },
    [sceneDoc, rawDoc, commitDoc, clearSelection]
  );

  const handleBatchDelete = useCallback(
    (targets: SceneObject[]) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      if (targets.length === 1) {
        handleDelete(targets[0]);
        return;
      }
      commitDoc(deleteSceneObjects(rawDoc, targets));
      clearSelection();
    },
    [sceneDoc, rawDoc, commitDoc, handleDelete, clearSelection]
  );

  const handleBatchToggleHide = useCallback((targets: SceneObject[], hide: boolean) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      for (const o of targets) {
        if (hide) next.add(o.id);
        else next.delete(o.id);
      }
      return next;
    });
  }, []);

  const openGroupAssignFor = useCallback((targets: SceneObject[]) => {
    if (targets.length === 0) return;
    setGroupModalTargets(targets);
    setGroupModalOpen(true);
  }, []);

  const focusObjects = useCallback((targets: SceneObject[]) => {
    const t = threeRef.current;
    if (!t || targets.length === 0) return;
    setGameCamPreview(false);
    const box = new THREE.Box3();
    for (const obj of targets) {
      const grp = t.groupById.get(obj.id);
      if (grp) {
        box.expandByObject(grp);
      } else {
        const [rx, ry, rz] = scenePosToThree(obj.position, coordSys);
        box.expandByPoint(new THREE.Vector3(rx, ry, rz));
      }
    }
    const [tx, ty, tz] = scenePosToThree(targets[0].position, coordSys);
    const center = new THREE.Vector3(tx, ty + 0.5, tz);
    let radius = 2.2;
    if (!box.isEmpty()) {
      box.getCenter(center);
      const sphere = new THREE.Sphere();
      box.getBoundingSphere(sphere);
      radius = Math.max(1.4, Math.min(36, sphere.radius));
    }
    const dist = Math.max(4, radius * 2.6);
    t.orbit.target.copy(center);
    t.camera.position.set(center.x + dist * 0.72, center.y + dist * 0.58, center.z + dist * 0.72);
    t.orbit.update();
  }, [coordSys]);

  const focusObject = useCallback((obj: SceneObject) => focusObjects([obj]), [focusObjects]);

  useEffect(() => {
    if (!navigationTarget || !navigationTarget.target) return;
    const raw = navigationTarget.target.trim();
    if (!raw) return;
    const needsSelect = navigationTarget.nonce !== lastHandledNavRef.current;
    const needsCameraFocus = Boolean(threeRef.current) && navigationTarget.nonce !== lastFocusedNavNonceRef.current;
    if (!needsSelect && !needsCameraFocus) return;

    if (raw.startsWith('pin::')) {
      const pinId = raw.slice('pin::'.length);
      const pinMatch = scenePins.find((p) => p.id === pinId);
      if (pinMatch) {
        lastHandledNavRef.current = navigationTarget.nonce;
        setSelectedIds([]);
        setSelectionAnchorId(null);
        setSelectedPinId(pinMatch.id);
        const t = threeRef.current;
        if (t && needsCameraFocus) {
          lastFocusedNavNonceRef.current = navigationTarget.nonce;
          framedSceneKeyRef.current = `${fileRel}::${coordSys}`;
          const [px, py, pz] = scenePosToThree([pinMatch.x, pinMatch.y, pinMatch.z ?? 0], coordSys);
          t.orbit.target.set(px, py + 0.5, pz);
          t.camera.position.set(px + 9, py + 7, pz + 9);
          t.orbit.update();
        }
      }
      return;
    }
    const parts = raw.split('::');
    const entityId = parts.length >= 2 ? parts[parts.length - 1] : raw;
    const objMatch = objects.find((o) => o.id === entityId || o.id === raw);
    if (objMatch) {
      lastHandledNavRef.current = navigationTarget.nonce;
      setSelectedPinId(null);
      setSelectedIds([objMatch.id]);
      setSelectionAnchorId(objMatch.id);
      setHiddenKinds((prev) => {
        if (!prev.has(objMatch.kind)) return prev;
        const next = new Set(prev);
        next.delete(objMatch.kind);
        return next;
      });
      setCollapsedKinds((prev) => {
        const grpKey = objMatch.group ? `group:${objMatch.group}` : `kind:${objMatch.kind}`;
        if (!prev.has(grpKey) && !prev.has(objMatch.kind)) return prev;
        const next = new Set(prev);
        next.delete(grpKey);
        next.delete(objMatch.kind);
        return next;
      });
      if (threeRef.current && needsCameraFocus) {
        lastFocusedNavNonceRef.current = navigationTarget.nonce;
        framedSceneKeyRef.current = `${fileRel}::${coordSys}`;
        focusObjects([objMatch]);
      }
    }
  }, [navigationTarget, objects, scenePins, fileRel, coordSys, rendererEpoch, focusObjects]);

  // Resolve primary authored or live 3D game camera for previewing
  const activeGameCameraSpec = useMemo(() => {
    const selectedCam = selectedObjects.find((o) => o.shape === 'camera') || null;
    const authoredCam = selectedCam || objects.find((o) => o.shape === 'camera') || null;
    if (authoredCam) {
      const targetRaw = authoredCam.rawObject.target;
      const target =
        Array.isArray(targetRaw) && targetRaw.length >= 3
          ? ([Number(targetRaw[0]) || 0, Number(targetRaw[1]) || 0, Number(targetRaw[2]) || 0] as [
              number,
              number,
              number,
            ])
          : undefined;
      return {
        source: 'scene' as const,
        id: authoredCam.id,
        label: authoredCam.label,
        position: authoredCam.position,
        rotationDeg: authoredCam.rotationDeg,
        target,
        fov:
          typeof authoredCam.rawObject.fov === 'number' && Number.isFinite(authoredCam.rawObject.fov)
            ? authoredCam.rawObject.fov
            : 50,
      };
    }
    const liveCam = bevyApi.connected ? bevyApi.snapshot?.camera : null;
    if (liveCam?.position && liveCam.position.length >= 3) {
      return {
        source: 'live' as const,
        id: '__live_camera__',
        label: 'Live Game Camera',
        position: liveCam.position,
        rotationDeg: liveCam.rotation || ([0, 0, 0] as [number, number, number]),
        target: liveCam.target,
        fov: typeof liveCam.fov === 'number' && Number.isFinite(liveCam.fov) ? liveCam.fov : 50,
      };
    }
    return null;
  }, [selectedObjects, objects, bevyApi.connected, bevyApi.snapshot?.camera]);

  const toggleGameCamPreview = useCallback(() => {
    const t = threeRef.current;
    if (!t) return;
    if (gameCamPreview) {
      setGameCamPreview(false);
      if (savedEditorCamRef.current) {
        const s = savedEditorCamRef.current;
        t.camera.position.set(s.pos[0], s.pos[1], s.pos[2]);
        t.camera.fov = s.fov;
        t.camera.updateProjectionMatrix();
        t.orbit.target.set(s.target[0], s.target[1], s.target[2]);
        t.orbit.update();
        savedEditorCamRef.current = null;
      }
      return;
    }
    if (!activeGameCameraSpec) return;
    savedEditorCamRef.current = {
      pos: [t.camera.position.x, t.camera.position.y, t.camera.position.z],
      target: [t.orbit.target.x, t.orbit.target.y, t.orbit.target.z],
      fov: t.camera.fov,
    };
    setGameCamPreview(true);
  }, [gameCamPreview, activeGameCameraSpec]);

  const setCameraPreset = useCallback((preset: 'persp' | 'top' | 'front' | 'side' | 'frame') => {
    const t = threeRef.current;
    if (!t) return;
    if (gameCamPreview) {
      setGameCamPreview(false);
      t.camera.fov = savedEditorCamRef.current?.fov || 50;
      t.camera.updateProjectionMatrix();
      savedEditorCamRef.current = null;
    }
    if (preset === 'frame' && selectedObjects.length > 0) {
      focusObjects(selectedObjects);
      return;
    }
    const target = new THREE.Vector3(0, 0, 0);
    t.orbit.target.copy(target);
    if (preset === 'top') {
      t.camera.position.set(0, 18, 0.01);
    } else if (preset === 'front') {
      t.camera.position.set(0, 4, 16);
    } else if (preset === 'side') {
      t.camera.position.set(16, 4, 0);
    } else {
      t.camera.position.set(10, 9, 12);
    }
    t.orbit.update();
  }, [selectedObjects, focusObjects, gameCamPreview]);

  // Keyboard shortcuts (W/E/R/G/L/P/F, Cmd+S, Cmd+Z, Cmd+Shift+Z, Cmd+D, Cmd+A, Del)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (!sceneDoc?.editable) return;
        e.preventDefault();
        void handleSave();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        if (!sceneDoc?.editable) return;
        e.preventDefault();
        setUndo((prev) => (e.shiftKey ? redoStep(prev) : undoStep(prev)));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && !inInput) {
        e.preventDefault();
        const allIds = filteredObjects.filter((o) => !hiddenIds.has(o.id)).map((o) => o.id);
        setSelectedPinId(null);
        setSelectedIds(allIds);
        setSelectionAnchorId(allIds[allIds.length - 1] || null);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && !inInput && selectedObjects.length > 0 && sceneDoc?.editable) {
        e.preventDefault();
        handleBatchDuplicate(selectedObjects);
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === 'w' && sceneDoc?.editable) setToolMode('translate');
      else if (k === 'e' && sceneDoc?.editable) setToolMode('rotate');
      else if (k === 'r' && sceneDoc?.editable) setToolMode('scale');
      else if (k === 'p') setToolMode((m) => (m === 'pin' ? 'translate' : 'pin'));
      else if (k === 'g' && sceneDoc?.editable) setSnapOn((v) => !v);
      else if (k === 'l' && sceneDoc?.editable) setLocalSpace((v) => !v);
      else if (k === 'c' && activeGameCameraSpec) toggleGameCamPreview();
      else if (k === 'f') setCameraPreset('frame');
      else if (k === 'escape') {
        if (gameCamPreview) toggleGameCamPreview();
        else if (toolMode === 'pin') setToolMode('translate');
        else clearSelection();
      } else if ((k === 'backspace' || k === 'delete') && selectedObjects.length > 0 && sceneDoc?.editable) {
        e.preventDefault();
        handleBatchDelete(selectedObjects);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleSave,
    handleBatchDuplicate,
    handleBatchDelete,
    selectedObjects,
    filteredObjects,
    hiddenIds,
    sceneDoc,
    setCameraPreset,
    activeGameCameraSpec,
    toggleGameCamPreview,
    gameCamPreview,
    toolMode,
    clearSelection,
  ]);

  // Initialize Three.js renderer once on mount
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'WebGL context unavailable');
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(Math.max(container.clientWidth, 300), Math.max(container.clientHeight, 240));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0f131a');

    const camera = new THREE.PerspectiveCamera(
      50,
      Math.max(container.clientWidth, 300) / Math.max(container.clientHeight, 240),
      0.1,
      800
    );
    camera.position.set(10, 9, 12);

    const hemi = new THREE.HemisphereLight('#dce8ff', '#2a303c', 1.1);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight('#fff4df', 1.35);
    dir.position.set(12, 18, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    scene.add(dir);

    const grid = new THREE.GridHelper(32, 32, '#3b4559', '#1e2430');
    scene.add(grid);

    const axes = new THREE.AxesHelper(2.5);
    axes.position.set(0, 0.015, 0);
    scene.add(axes);

    const objectsRoot = new THREE.Group();
    const pinsRoot = new THREE.Group();
    const liveCamRoot = new THREE.Group();
    const selectionPivot = new THREE.Group();
    selectionPivot.userData.isSelectionPivot = true;
    const selectionHelpersRoot = new THREE.Group();
    scene.add(objectsRoot);
    scene.add(pinsRoot);
    scene.add(liveCamRoot);
    scene.add(selectionPivot);
    scene.add(selectionHelpersRoot);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;
    orbit.maxPolarAngle = Math.PI * 0.495;

    const transform = new TransformControls(camera, renderer.domElement);
    const gizmoHelper = transform.getHelper();
    scene.add(gizmoHelper);

    const ctx = {
      renderer,
      scene,
      camera,
      orbit,
      transform,
      objectsRoot,
      pinsRoot,
      liveCamRoot,
      selectionPivot,
      selectionHelpersRoot,
      pivotDragStart: null as {
        pivotPos: THREE.Vector3;
        pivotQuatInv: THREE.Quaternion;
        pivotScale: THREE.Vector3;
        items: Array<{
          id: string;
          grp: THREE.Group;
          pos: THREE.Vector3;
          quat: THREE.Quaternion;
          scale: THREE.Vector3;
        }>;
      } | null,
      grid,
      groupById: new Map<string, THREE.Group>(),
      glbCache: new Map<string, Promise<THREE.Group | null>>(),
      textureCache: new Map<string, Promise<THREE.Texture | null>>(),
      billboardMeshes: new Map<string, { mesh: THREE.Object3D; mode: 'y' | 'enabled' }>(),
      loader: new GLTFLoader(),
      textureLoader: new THREE.TextureLoader(),
      isDraggingGizmo: false,
      rafId: 0,
    };
    threeRef.current = ctx;
    framedSceneKeyRef.current = '';
    setRendererEpoch((n) => n + 1);

    // Gizmo dragging lifecycle (supports single object AND multi-select selectionPivot)
    const onDraggingChanged = (event: { value: unknown }) => {
      const dragging = Boolean(event.value);
      orbit.enabled = !dragging;
      ctx.isDraggingGizmo = dragging;

      if (dragging && transform.object === selectionPivot) {
        const { selectedObjects: curSel } = latestRef.current;
        const items: Array<{ id: string; grp: THREE.Group; pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 }> = [];
        for (const o of curSel) {
          if (o.locked) continue;
          const g = ctx.groupById.get(o.id);
          if (!g) continue;
          items.push({
            id: o.id,
            grp: g,
            pos: g.position.clone(),
            quat: g.quaternion.clone(),
            scale: g.scale.clone(),
          });
        }
        ctx.pivotDragStart = {
          pivotPos: selectionPivot.position.clone(),
          pivotQuatInv: selectionPivot.quaternion.clone().invert(),
          pivotScale: selectionPivot.scale.clone(),
          items,
        };
        return;
      }

      if (!dragging && transform.object === selectionPivot && ctx.pivotDragStart) {
        const snap = ctx.pivotDragStart;
        ctx.pivotDragStart = null;
        const { objects: curObjs, sceneDoc: curDoc, rawDoc: curRaw, fileRel: curRel, bevyConnected } = latestRef.current;
        if (curDoc?.editable && snap.items.length > 0) {
          const objById = new Map(curObjs.map((o) => [o.id, o]));
          const targets = snap.items.map((it) => objById.get(it.id)).filter((o): o is SceneObject => Boolean(o));
          const finalById = new Map<
            string,
            { position: [number, number, number]; rotationDeg: [number, number, number]; scale: [number, number, number] }
          >();
          for (const it of snap.items) {
            finalById.set(it.id, {
              position: threePosToScene(
                [it.grp.position.x, it.grp.position.y, it.grp.position.z],
                curDoc.coordinateSystem
              ),
              rotationDeg: [
                it.grp.rotation.x * RAD_TO_DEG,
                it.grp.rotation.y * RAD_TO_DEG,
                it.grp.rotation.z * RAD_TO_DEG,
              ],
              scale: [it.grp.scale.x, it.grp.scale.y, it.grp.scale.z],
            });
          }
          const next = patchSceneObjectsTransform(
            curRaw,
            targets,
            (o) => finalById.get(o.id) || null,
            '3d',
            curDoc.rotationUnit
          );
          setUndo((prev) => pushUndoState(prev, next));
          for (const obj of targets) {
            const p = finalById.get(obj.id);
            if (!p) continue;
            broadcastLiveTransform({
              file: curRel,
              entityId: obj.id,
              kind: obj.kind,
              position: p.position,
              rotation: p.rotationDeg,
              scale: p.scale,
              forwardToBevy: bevyConnected,
            });
          }
        }
        return;
      }

      if (!dragging && transform.object) {
        const entityId = transform.object.userData.entityId as string | undefined;
        const { objects: curObjs, sceneDoc: curDoc, rawDoc: curRaw, fileRel: curRel, bevyConnected } = latestRef.current;
        const obj = curObjs.find((o) => o.id === entityId);
        if (obj && curDoc?.editable) {
          const tObj = transform.object;
          const pos: [number, number, number] = threePosToScene(
            [tObj.position.x, tObj.position.y, tObj.position.z],
            curDoc.coordinateSystem
          );
          const rotDeg: [number, number, number] = [
            tObj.rotation.x * RAD_TO_DEG,
            tObj.rotation.y * RAD_TO_DEG,
            tObj.rotation.z * RAD_TO_DEG,
          ];
          const scl: [number, number, number] = [tObj.scale.x, tObj.scale.y, tObj.scale.z];
          const next = patchSceneObjectTransform(
            curRaw,
            obj,
            { position: pos, rotationDeg: rotDeg, scale: scl },
            '3d',
            curDoc.rotationUnit
          );
          setUndo((prev) => pushUndoState(prev, next));
          broadcastLiveTransform({
            file: curRel,
            entityId: obj.id,
            kind: obj.kind,
            position: pos,
            rotation: rotDeg,
            scale: scl,
            forwardToBevy: bevyConnected,
          });
        }
      }
    };

    const onObjectChange = () => {
      if (!ctx.isDraggingGizmo || !transform.object) return;
      if (transform.object === selectionPivot && ctx.pivotDragStart) {
        const snap = ctx.pivotDragStart;
        const deltaPos = selectionPivot.position.clone().sub(snap.pivotPos);
        const deltaQuat = selectionPivot.quaternion.clone().multiply(snap.pivotQuatInv);
        const sxRatio = snap.pivotScale.x !== 0 ? selectionPivot.scale.x / snap.pivotScale.x : 1;
        const syRatio = snap.pivotScale.y !== 0 ? selectionPivot.scale.y / snap.pivotScale.y : 1;
        const szRatio = snap.pivotScale.z !== 0 ? selectionPivot.scale.z / snap.pivotScale.z : 1;

        for (const it of snap.items) {
          const offset = it.pos.clone().sub(snap.pivotPos);
          offset.multiply(new THREE.Vector3(sxRatio, syRatio, szRatio));
          offset.applyQuaternion(deltaQuat);
          it.grp.position.copy(snap.pivotPos).add(offset).add(deltaPos);
          it.grp.quaternion.copy(deltaQuat).multiply(it.quat);
          it.grp.scale.set(it.scale.x * sxRatio, it.scale.y * syRatio, it.scale.z * szRatio);
        }
        for (const child of selectionHelpersRoot.children) {
          if (child instanceof THREE.BoxHelper) child.update();
        }
        return;
      }

      const entityId = transform.object.userData.entityId as string | undefined;
      if (!entityId) return;
      const tObj = transform.object;
      const { objects: curObjs, fileRel: curRel, bevyConnected } = latestRef.current;
      const obj = curObjs.find((o) => o.id === entityId);
      if (!obj) return;
      broadcastLiveTransform(
        {
          file: curRel,
          entityId: obj.id,
          kind: obj.kind,
          position: [tObj.position.x, tObj.position.y, tObj.position.z],
          rotation: [
            tObj.rotation.x * RAD_TO_DEG,
            tObj.rotation.y * RAD_TO_DEG,
            tObj.rotation.z * RAD_TO_DEG,
          ],
          scale: [tObj.scale.x, tObj.scale.y, tObj.scale.z],
          forwardToBevy: bevyConnected,
        },
        { throttleMs: 55 }
      );
    };

    transform.addEventListener('dragging-changed', onDraggingChanged);
    transform.addEventListener('objectChange', onObjectChange);

    // Raycast click-to-select (Shift/Cmd multi-select, Pin placement, and non-dragged RMB context menu)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };
    let rmbDownPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 2) {
        rmbDownPos = { x: e.clientX, y: e.clientY };
      } else {
        downPos = { x: e.clientX, y: e.clientY };
      }
    };

    const raycastAtClient = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (ctx.isDraggingGizmo) return;
      const dist = Math.hypot(e.clientX - rmbDownPos.x, e.clientY - rmbDownPos.y);
      if (dist > 5) return; // OrbitControls RMB pan drag, not right-click

      raycastAtClient(e.clientX, e.clientY);
      const pinHits = raycaster.intersectObjects(pinsRoot.children, true);
      if (pinHits.length > 0) {
        let cur: THREE.Object3D | null = pinHits[0].object;
        while (cur && !cur.userData.pinId) cur = cur.parent;
        const pin = cur?.userData.pinId
          ? latestRef.current.scenePins.find((p) => p.id === String(cur!.userData.pinId))
          : null;
        if (pin) {
          viewportMenuHandlersRef.current.openPin(e, pin);
          return;
        }
      }

      const objHits = raycaster.intersectObjects(objectsRoot.children, true);
      if (objHits.length > 0) {
        let cur: THREE.Object3D | null = objHits[0].object;
        while (cur && !cur.userData.entityId) cur = cur.parent;
        const obj = cur?.userData.entityId
          ? latestRef.current.objects.find((o) => o.id === String(cur!.userData.entityId))
          : null;
        if (obj) {
          viewportMenuHandlersRef.current.openObject(e, obj);
          return;
        }
      }

      const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const pt = new THREE.Vector3();
      const hitGround = raycaster.ray.intersectPlane(groundPlane, pt);
      const curCoordSys = latestRef.current.sceneDoc?.coordinateSystem || 'right-handed';
      const rawPt: [number, number, number] = hitGround
        ? [Math.round(pt.x * 2) / 2, 0, Math.round(pt.z * 2) / 2]
        : [Math.round(orbit.target.x * 2) / 2, 0, Math.round(orbit.target.z * 2) / 2];
      const worldPos = threePosToScene(rawPt, curCoordSys);
      viewportMenuHandlersRef.current.openEmpty(e, worldPos);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (ctx.isDraggingGizmo) return;
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      if (dist > 5) return; // orbit drag, not click

      raycastAtClient(e.clientX, e.clientY);

      const { toolMode: curTool, sceneDoc: curDoc, ledgerApi: curLedger } = latestRef.current;

      if (curTool === 'pin' && curDoc) {
        const hits = raycaster.intersectObjects(objectsRoot.children, true);
        let hitPt: THREE.Vector3 | null = hits[0]?.point ?? null;
        if (!hitPt) {
          const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
          const pt = new THREE.Vector3();
          if (raycaster.ray.intersectPlane(groundPlane, pt)) hitPt = pt;
        }
        if (hitPt) {
          const curCoordSys = curDoc.coordinateSystem || 'right-handed';
          const [sx, sy, sz] = threePosToScene([hitPt.x, hitPt.y, hitPt.z], curCoordSys);
          const pinId = `pin_${Date.now().toString(36)}`;
          let nearestLabel = '';
          let nearestDist = 4.5;
          for (const o of latestRef.current.objects) {
            const d = Math.hypot(o.position[0] - sx, o.position[2] - sz);
            if (d < nearestDist) {
              nearestDist = d;
              nearestLabel = o.label;
            }
          }
          const px = Math.round(sx * 100) / 100;
          const py = Math.round(sy * 100) / 100;
          const pz = Math.round(sz * 100) / 100;
          const newPin: LevelPin = {
            id: pinId,
            level: curDoc.id,
            room_id: nearestLabel ? `near ${nearestLabel}` : '',
            x: px,
            y: py,
            z: pz,
            elevation: py,
            status: 'open',
            category: 'layout',
            note: '',
            updated_at: new Date().toISOString(),
          };
          void curLedger.saveLevelPin(newPin);
          setSelectedIds([]);
          setSelectionAnchorId(null);
          setSelectedPinId(pinId);
          setToolMode('translate');
        }
        return;
      }

      // Check pin clicks first
      const pinHits = raycaster.intersectObjects(pinsRoot.children, true);
      if (pinHits.length > 0) {
        let cur: THREE.Object3D | null = pinHits[0].object;
        while (cur && !cur.userData.pinId) cur = cur.parent;
        if (cur?.userData.pinId) {
          setSelectedIds([]);
          setSelectionAnchorId(null);
          setSelectedPinId(String(cur.userData.pinId));
          return;
        }
      }

      // Check scene objects
      const hits = raycaster.intersectObjects(objectsRoot.children, true);
      if (hits.length > 0) {
        let cur: THREE.Object3D | null = hits[0].object;
        while (cur && !cur.userData.entityId) cur = cur.parent;
        if (cur?.userData.entityId) {
          const hitId = String(cur.userData.entityId);
          if (e.shiftKey || e.metaKey || e.ctrlKey) {
            setSelectedPinId(null);
            setSelectedIds((prev) => (prev.includes(hitId) ? prev.filter((x) => x !== hitId) : [...prev, hitId]));
            setSelectionAnchorId(hitId);
          } else {
            setSelectedPinId(null);
            setSelectedIds([hitId]);
            setSelectionAnchorId(hitId);
          }
          return;
        }
      }
      if (!e.shiftKey && !e.metaKey && !e.ctrlKey) {
        setSelectedIds([]);
        setSelectionAnchorId(null);
        setSelectedPinId(null);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);

    const ro = new ResizeObserver(() => {
      const w = Math.max(container.clientWidth, 240);
      const h = Math.max(container.clientHeight, 200);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    const bbWorldPos = new THREE.Vector3();
    const animate = () => {
      ctx.rafId = requestAnimationFrame(animate);
      orbit.update();
      if (ctx.billboardMeshes.size > 0) {
        for (const entry of ctx.billboardMeshes.values()) {
          if (!entry.mesh.parent) continue;
          if (entry.mode === 'y') {
            entry.mesh.getWorldPosition(bbWorldPos);
            entry.mesh.lookAt(camera.position.x, bbWorldPos.y, camera.position.z);
          } else {
            entry.mesh.quaternion.copy(camera.quaternion);
          }
        }
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(ctx.rafId);
      ro.disconnect();
      transform.removeEventListener('dragging-changed', onDraggingChanged);
      transform.removeEventListener('objectChange', onObjectChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      transform.detach();
      transform.dispose();
      orbit.dispose();
      disposeObject3D(objectsRoot);
      disposeObject3D(pinsRoot, { disposeSharedResources: true });
      disposeObject3D(selectionHelpersRoot, { disposeSharedResources: true });
      disposeObject3D(ctx.liveCamRoot, { disposeSharedResources: true });
      disposeObject3D(ctx.grid, { disposeSharedResources: true });
      disposeObject3D(axes, { disposeSharedResources: true });
      dir.shadow?.map?.dispose();
      for (const promise of ctx.glbCache.values()) {
        void promise.then((loaded) => {
          if (loaded) disposeObject3D(loaded, { disposeSharedResources: true });
        });
      }
      for (const promise of ctx.textureCache.values()) {
        void promise.then((tex) => {
          tex?.dispose();
        });
      }
      ctx.billboardMeshes.clear();
      ctx.glbCache.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      threeRef.current = null;
      framedSceneKeyRef.current = '';
    };
  }, []);

  // Sync backdrop color
  useEffect(() => {
    const t = threeRef.current;
    if (!t) return;
    t.scene.background = new THREE.Color(
      backdrop === 'light' ? '#d8dfe8' : backdrop === 'slate' ? '#1c222d' : '#0f131a'
    );
  }, [backdrop]);

  // Sync scene objects into Three.js scene graph
  useEffect(() => {
    const t = threeRef.current;
    if (!t) return;

    const currentIds = new Set(objects.map((o) => o.id));
    // Remove deleted objects
    for (const [id, grp] of t.groupById.entries()) {
      if (!currentIds.has(id)) {
        if (t.transform.object === grp) t.transform.detach();
        t.objectsRoot.remove(grp);
        disposeObject3D(grp);
        t.groupById.delete(id);
        t.billboardMeshes.delete(id);
      }
    }

    for (const obj of objects) {
      let grp = t.groupById.get(obj.id);
      const assetKey = obj.assetRel && /\.(glb|gltf|fbx|obj)$/i.test(obj.assetRel) ? obj.assetRel : '';
      const spriteAssetKey =
        !assetKey && obj.assetRel && /\.(png|jpg|jpeg|webp|gif|svg)$/i.test(obj.assetRel) ? obj.assetRel : '';
      const meshVersion =
        sceneDoc?.exportedAt && assetKey && assetKey.includes('_meshes/')
          ? `?v=${encodeURIComponent(sceneDoc.exportedAt)}`
          : '';
      const cacheKey = assetKey ? `${assetKey}${meshVersion}` : '';
      const spriteSig = spriteAssetKey
        ? `${spriteAssetKey}|${obj.hframes || 1}x${obj.vframes || 1}|${obj.spriteFrame || 0}|${(obj.spriteRect || []).join(',')}|${obj.flipX ? 1 : 0}|${obj.pixelSize || 0}|${obj.spriteBillboard || ''}`
        : '';
      const fovSig = obj.shape === 'camera' ? String(obj.rawObject.fov ?? 50) : '';
      const visualSig = `${cacheKey}|${spriteSig}|${obj.shape}|${obj.color}|${(obj.size || []).join(',')}|${fovSig}|${coordSys}`;

      if (!grp) {
        grp = new THREE.Group();
        grp.userData.entityId = obj.id;
        t.objectsRoot.add(grp);
        t.groupById.set(obj.id, grp);
      }

      if (grp.userData.visualSig !== visualSig) {
        grp.userData.visualSig = visualSig;
        while (grp.children.length > 0) {
          const c = grp.children[0];
          grp.remove(c);
          disposeObject3D(c);
        }

        // Immediate proxy so scene paints instantly
        const proxy = createProxyMesh(obj);
        grp.add(proxy);

        // Live 3D light illumination for light objects or explicit lightIntensity
        const isLightObj = obj.kind === 'light' || obj.shape === 'light';
        const lightInt =
          typeof obj.rawObject.lightIntensity === 'number' && obj.rawObject.lightIntensity > 0
            ? obj.rawObject.lightIntensity
            : isLightObj
              ? 2.2
              : 0;
        if (lightInt > 0) {
          const pl = new THREE.PointLight(obj.color || '#ff9438', lightInt * 3, 18, 1.5);
          pl.position.y = 0.5;
          grp.add(pl);
        }

        if (assetKey) {
          let cached = t.glbCache.get(cacheKey);
          if (!cached) {
            const url = `${assetUrl(assetKey)}${meshVersion}`;
            const ext = assetKey.toLowerCase();
            if (ext.endsWith('.fbx')) {
              cached = import('three/examples/jsm/loaders/FBXLoader.js')
                .then(({ FBXLoader }) => new FBXLoader().loadAsync(url))
                .then((fbx) => {
                  // Normalize FBX centimeter units to Unity/Three.js meters when oversized
                  const rawBox = new THREE.Box3().setFromObject(fbx);
                  const rawSize = new THREE.Vector3();
                  rawBox.getSize(rawSize);
                  if (Math.max(rawSize.x, rawSize.y, rawSize.z) > 40) {
                    fbx.scale.multiplyScalar(0.01);
                  }
                  fbx.traverse((child) => {
                    const m = child as THREE.Mesh;
                    if (m.isMesh) {
                      m.castShadow = true;
                      m.receiveShadow = true;
                    }
                  });
                  return fbx;
                })
                .catch(() => null);
            } else if (ext.endsWith('.obj')) {
              cached = Promise.all([
                import('three/examples/jsm/loaders/OBJLoader.js'),
                import('three/examples/jsm/loaders/MTLLoader.js'),
              ])
                .then(async ([{ OBJLoader }, { MTLLoader }]) => {
                  const loader = new OBJLoader();
                  const mtlUrl = url.replace(/\.obj(\?.*)?$/i, '.mtl$1');
                  if (mtlUrl !== url) {
                    try {
                      const mtlResp = await fetch(mtlUrl);
                      if (mtlResp.ok) {
                        const mtlText = await mtlResp.text();
                        const basePath = mtlUrl.slice(0, mtlUrl.lastIndexOf('/') + 1);
                        const mtlLoader = new MTLLoader();
                        mtlLoader.setResourcePath(basePath);
                        const materials = mtlLoader.parse(mtlText, basePath);
                        materials.preload();
                        loader.setMaterials(materials);
                      }
                    } catch {
                      // Optional sibling .mtl unavailable
                    }
                  }
                  return loader.loadAsync(url);
                })
                .then((objScene) => {
                  objScene.traverse((child) => {
                    const m = child as THREE.Mesh;
                    if (m.isMesh) {
                      if (!m.material) {
                        m.material = new THREE.MeshStandardMaterial({ color: '#9aa6bc', roughness: 0.72, metalness: 0.12 });
                      }
                      m.castShadow = true;
                      m.receiveShadow = true;
                    }
                  });
                  return objScene;
                })
                .catch(() => null);
            } else {
              cached = t.loader
                .loadAsync(url)
                .then((gltf) => {
                  gltf.scene.traverse((child) => {
                    const m = child as THREE.Mesh;
                    if (m.isMesh) {
                      m.castShadow = true;
                      m.receiveShadow = true;
                    }
                  });
                  return gltf.scene;
                })
                .catch(() => null);
            }
            t.glbCache.set(cacheKey, cached);
          }

          const targetGrp = grp;
          const expectedSig = visualSig;
          const shouldFlipForward = coordSys === 'left-handed' && obj.shape !== 'camera';
          void cached.then((loadedScene) => {
            if (threeRef.current !== t || !loadedScene || targetGrp.userData.visualSig !== expectedSig) return;
            targetGrp.remove(proxy);
            disposeObject3D(proxy);
            const clone = loadedScene.clone(true);
            // Tag cloned template so deleting one instance never disposes shared geometry/materials/textures
            clone.userData.usesSharedAsset = true;
            if (shouldFlipForward) {
              clone.rotation.y += Math.PI;
            }
            targetGrp.add(clone);
          });
        } else if (spriteAssetKey) {
          t.billboardMeshes.delete(obj.id);
          let texPromise = t.textureCache.get(spriteSig);
          if (!texPromise) {
            const url = assetUrl(spriteAssetKey);
            texPromise = t.textureLoader
              .loadAsync(url)
              .then((tex) => {
                tex.colorSpace = THREE.SRGBColorSpace;
                tex.magFilter = THREE.NearestFilter;
                tex.minFilter = THREE.NearestFilter;
                tex.generateMipmaps = false;
                const img = tex.image as { width?: number; height?: number } | undefined;
                const iw = Math.max(1, img?.width || 1);
                const ih = Math.max(1, img?.height || 1);
                const hf = Math.max(1, obj.hframes || 1);
                const vf = Math.max(1, obj.vframes || 1);
                let rx = 1;
                let ry = 1;
                let ox = 0;
                let oy = 0;
                if (obj.spriteRect && obj.spriteRect[2] > 0 && obj.spriteRect[3] > 0) {
                  const [sx, sy, sw, sh] = obj.spriteRect;
                  rx = sw / iw;
                  ry = sh / ih;
                  ox = sx / iw;
                  oy = 1 - (sy + sh) / ih;
                } else if (hf > 1 || vf > 1) {
                  const frame = Math.max(0, obj.spriteFrame || 0) % (hf * vf);
                  const col = frame % hf;
                  const row = Math.floor(frame / hf);
                  rx = 1 / hf;
                  ry = 1 / vf;
                  ox = col / hf;
                  oy = 1 - (row + 1) / vf;
                }
                if (obj.flipX) {
                  ox += rx;
                  rx = -rx;
                }
                if (obj.flipY) {
                  oy += ry;
                  ry = -ry;
                }
                tex.repeat.set(rx, ry);
                tex.offset.set(ox, oy);
                tex.needsUpdate = true;
                return tex;
              })
              .catch(() => null);
            t.textureCache.set(spriteSig, texPromise);
          }

          const targetGrp = grp;
          const expectedSig = visualSig;
          void texPromise.then((tex) => {
            if (threeRef.current !== t || !tex || targetGrp.userData.visualSig !== expectedSig) return;
            targetGrp.remove(proxy);
            disposeObject3D(proxy);
            const img = tex.image as { width?: number; height?: number } | undefined;
            const iw = Math.max(1, img?.width || 32);
            const ih = Math.max(1, img?.height || 32);
            const frameW =
              obj.spriteRect && obj.spriteRect[2] > 0
                ? obj.spriteRect[2]
                : iw / Math.max(1, obj.hframes || 1);
            const frameH =
              obj.spriteRect && obj.spriteRect[3] > 0
                ? obj.spriteRect[3]
                : ih / Math.max(1, obj.vframes || 1);
            const pxSize = obj.pixelSize ?? 0.04;
            const quadW = obj.size && obj.size[0] > 0 ? obj.size[0] : Math.max(0.2, frameW * pxSize);
            const quadH = obj.size && obj.size[1] > 0 ? obj.size[1] : Math.max(0.2, frameH * pxSize);
            const mat = new THREE.MeshBasicMaterial({
              map: tex,
              transparent: true,
              alphaTest: 0.2,
              side: THREE.DoubleSide,
            });
            const quad = new THREE.Mesh(new THREE.PlaneGeometry(quadW, quadH), mat);
            quad.userData.usesSharedAsset = true;
            const centered = obj.rawObject.spriteCentered === true;
            if (!centered) {
              quad.position.y = quadH * 0.5;
            }
            const holder = new THREE.Group();
            holder.userData.usesSharedAsset = true;
            holder.add(quad);
            targetGrp.add(holder);
            const bbMode = obj.spriteBillboard === 'y' || obj.spriteBillboard === 'enabled' ? obj.spriteBillboard : 'none';
            if (bbMode !== 'none') {
              t.billboardMeshes.set(obj.id, { mesh: holder, mode: bbMode });
            }
          });
        }
      }

      grp.visible =
        !hiddenKinds.has(obj.kind) &&
        !hiddenIds.has(obj.id) &&
        !(obj.shape === 'camera' && !showGameCam) &&
        !(gameCamPreview && activeGameCameraSpec?.id === obj.id);

      // Update transform unless currently dragging this exact object with gizmo
      if (!t.isDraggingGizmo || t.transform.object !== grp) {
        const [rx, ry, rz] = scenePosToThree(obj.position, coordSys);
        grp.position.set(rx, ry, rz);
        const targetRaw = obj.shape === 'camera' ? obj.rawObject.target : null;
        if (
          obj.shape === 'camera' &&
          Array.isArray(targetRaw) &&
          targetRaw.length >= 3 &&
          obj.rotationDeg[0] === 0 &&
          obj.rotationDeg[1] === 0 &&
          obj.rotationDeg[2] === 0
        ) {
          const [tx, ty, tz] = scenePosToThree(
            [Number(targetRaw[0]) || 0, Number(targetRaw[1]) || 0, Number(targetRaw[2]) || 0],
            coordSys
          );
          grp.lookAt(tx, ty, tz);
          // Three.js Object3D.lookAt points +Z toward target, while camera frustum points -Z
          grp.rotateY(Math.PI);
        } else {
          const eul = sceneRotDegToThreeEuler(obj.rotationDeg, coordSys);
          grp.rotation.set(eul.x, eul.y, eul.z, eul.order);
        }
        grp.scale.set(obj.scale[0], obj.scale[1], obj.scale[2]);
      }
    }
  }, [objects, hiddenKinds, hiddenIds, showGameCam, gameCamPreview, activeGameCameraSpec?.id, coordSys]);

  // Auto-frame initial camera & size the ground grid to fit the active scene cleanly
  useEffect(() => {
    const t = threeRef.current;
    if (!t || objects.length === 0) return;
    const key = `${fileRel}::${coordSys}`;
    if (framedSceneKeyRef.current === key) return;
    framedSceneKeyRef.current = key;

    const nonLightObjs = objects.filter((o) => o.kind !== 'light');
    const frameSet = nonLightObjs.length > 0 ? nonLightObjs : objects;
    const box = new THREE.Box3();
    for (const o of frameSet) {
      const [rx, ry, rz] = scenePosToThree(o.position, coordSys);
      box.expandByPoint(new THREE.Vector3(rx, ry, rz));
    }
    if (box.isEmpty()) return;

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxSpan = Math.max(size.x, size.z, 12);
    const gridSize = Math.min(260, Math.max(32, Math.ceil((maxSpan * 1.45) / 8) * 8));
    const gridDivs = Math.min(64, Math.max(16, Math.round(gridSize / 2)));

    t.scene.remove(t.grid);
    disposeObject3D(t.grid);
    const nextGrid = new THREE.GridHelper(gridSize, gridDivs, '#3b4559', '#1e2430');
    nextGrid.position.set(Math.round(center.x), 0, Math.round(center.z));
    t.scene.add(nextGrid);
    t.grid = nextGrid;

    const dist = Math.max(12, Math.min(180, maxSpan * 0.95));
    t.orbit.target.set(center.x, Math.max(0.5, center.y * 0.5), center.z);
    t.camera.position.set(center.x + dist * 0.65, Math.max(8, center.y + dist * 0.55), center.z + dist * 0.72);
    t.orbit.update();
  }, [fileRel, coordSys, objects, rendererEpoch]);

  // Sync live running-game 3D camera ghost frustum & Game Camera Preview mode
  useEffect(() => {
    const t = threeRef.current;
    if (!t) return;
    while (t.liveCamRoot.children.length > 0) {
      const c = t.liveCamRoot.children[0];
      t.liveCamRoot.remove(c);
      disposeObject3D(c);
    }
    const liveCam = bevyApi.connected ? bevyApi.snapshot?.camera : null;
    if (showGameCam && !gameCamPreview && liveCam?.position && liveCam.position.length >= 3) {
      const ghost = createCameraFrustumGroup(
        typeof liveCam.fov === 'number' ? liveCam.fov : 50,
        typeof liveCam.aspect === 'number' ? liveCam.aspect : 16 / 9,
        4.5,
        '#3fb950',
        0.72
      );
      const [lcx, lcy, lcz] = scenePosToThree(
        [liveCam.position[0], liveCam.position[1], liveCam.position[2]],
        coordSys
      );
      ghost.position.set(lcx, lcy, lcz);
      if (liveCam.target && liveCam.target.length >= 3) {
        const [ltx, lty, ltz] = scenePosToThree(
          [liveCam.target[0], liveCam.target[1], liveCam.target[2]],
          coordSys
        );
        ghost.lookAt(ltx, lty, ltz);
        ghost.rotateY(Math.PI);
      } else if (liveCam.rotation && liveCam.rotation.length >= 3) {
        const eul = sceneRotDegToThreeEuler(
          [liveCam.rotation[0], liveCam.rotation[1], liveCam.rotation[2]],
          coordSys
        );
        ghost.rotation.set(eul.x, eul.y, eul.z, eul.order);
      }
      t.liveCamRoot.add(ghost);
    }

    if (gameCamPreview && activeGameCameraSpec) {
      const [cpx, cpy, cpz] = scenePosToThree(activeGameCameraSpec.position, coordSys);
      t.camera.position.set(cpx, cpy, cpz);
      t.camera.fov = activeGameCameraSpec.fov;
      t.camera.updateProjectionMatrix();
      if (activeGameCameraSpec.target) {
        const [ctx, cty, ctz] = scenePosToThree(activeGameCameraSpec.target, coordSys);
        t.orbit.target.set(ctx, cty, ctz);
      } else {
        const eul = sceneRotDegToThreeEuler(activeGameCameraSpec.rotationDeg, coordSys);
        const fwd = new THREE.Vector3(0, 0, -6).applyEuler(new THREE.Euler(eul.x, eul.y, eul.z, eul.order));
        t.orbit.target.set(cpx + fwd.x, cpy + fwd.y, cpz + fwd.z);
      }
      t.orbit.update();
    }
  }, [bevyApi.connected, bevyApi.snapshot?.camera, showGameCam, gameCamPreview, activeGameCameraSpec, coordSys]);

  // Sync 3D spatial pins
  useEffect(() => {
    const t = threeRef.current;
    if (!t) return;
    while (t.pinsRoot.children.length > 0) {
      const c = t.pinsRoot.children[0];
      t.pinsRoot.remove(c);
      disposeObject3D(c);
    }
    for (const pin of scenePins) {
      const pGrp = new THREE.Group();
      pGrp.userData.pinId = pin.id;
      const pinColor = pin.status === 'open' ? '#f4c430' : '#52c47d';
      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 12, 10),
        new THREE.MeshStandardMaterial({ color: pinColor, emissive: pinColor, emissiveIntensity: 0.45 })
      );
      head.position.y = 0.9;
      const stem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, 0.85, 8),
        new THREE.MeshBasicMaterial({ color: '#ffffff' })
      );
      stem.position.y = 0.425;
      pGrp.add(head, stem);
      const [px, py, pz] = scenePosToThree([pin.x, pin.y, pin.z ?? 0], coordSys);
      pGrp.position.set(px, py, pz);
      t.pinsRoot.add(pGrp);
    }
  }, [scenePins, coordSys]);

  // Sync TransformControls attachment (single object OR multi-select selectionPivot) + Canary BoxHelper outlines
  useEffect(() => {
    const t = threeRef.current;
    if (!t) return;

    while (t.selectionHelpersRoot.children.length > 0) {
      const c = t.selectionHelpersRoot.children[0];
      t.selectionHelpersRoot.remove(c);
      disposeObject3D(c);
    }

    const visibleSelected = selectedObjects.filter((o) => !hiddenIds.has(o.id) && !hiddenKinds.has(o.kind));
    if (visibleSelected.length > 1) {
      for (const obj of visibleSelected) {
        const grp = t.groupById.get(obj.id);
        if (grp) {
          const helper = new THREE.BoxHelper(grp, 0xf4c430);
          t.selectionHelpersRoot.add(helper);
        }
      }
    }

    const movable = visibleSelected.filter((o) => !o.locked);
    if (toolMode === 'pin' || !sceneDoc?.editable || movable.length === 0) {
      t.transform.detach();
      return;
    }

    if (movable.length === 1) {
      const grp = t.groupById.get(movable[0].id);
      if (grp) {
        t.transform.attach(grp);
      } else {
        t.transform.detach();
        return;
      }
    } else {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const o of movable) {
        const [tx, ty, tz] = scenePosToThree(o.position, coordSys);
        cx += tx;
        cy += ty;
        cz += tz;
      }
      t.selectionPivot.position.set(cx / movable.length, cy / movable.length, cz / movable.length);
      t.selectionPivot.rotation.set(0, 0, 0);
      t.selectionPivot.scale.set(1, 1, 1);
      t.transform.attach(t.selectionPivot);
    }

    t.transform.setMode(toolMode);
    t.transform.setSpace(localSpace ? 'local' : 'world');
    t.transform.setTranslationSnap(snapOn ? Math.max(0.25, (sceneDoc?.unitSize ?? 1) * 0.5) : null);
    t.transform.setRotationSnap(snapOn ? 15 * DEG_TO_RAD : null);
    t.transform.setScaleSnap(snapOn ? 0.25 : null);
  }, [selectedObjects, toolMode, snapOn, localSpace, sceneDoc, objects, hiddenIds, hiddenKinds]);

  const openObjectContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent, obj: SceneObject) => {
      e.stopPropagation();
      const inCurrentMulti = selectedIdSet.has(obj.id) && selectedObjects.length > 1;
      const targets = inCurrentMulti ? selectedObjects : [obj];
      if (!inCurrentMulti) {
        selectSingle(obj.id);
      }
      const isMulti = targets.length > 1;
      const allHidden = targets.every((t) => hiddenIds.has(t.id));
      const allLocked = targets.every((t) => t.locked);
      const anyGrouped = targets.some((t) => Boolean(t.group));
      const countLabel = isMulti ? `${targets.length} Objects` : 'Object';

      ctxMenu.openMenu(
        e as React.MouseEvent,
        [
          {
            id: 'frame',
            label: isMulti ? `Frame ${targets.length} Objects` : 'Frame in Viewport',
            shortcut: 'F',
            onSelect: () => focusObjects(targets),
          },
          {
            id: 'dup',
            label: isMulti ? `Duplicate ${targets.length} Objects` : 'Duplicate',
            shortcut: '⌘D',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleBatchDuplicate(targets),
          },
          {
            id: 'add-group',
            label: 'Add to Group…',
            disabled: !sceneDoc?.editable,
            separatorBefore: true,
            onSelect: () => openGroupAssignFor(targets),
          },
          ...existingGroups
            .filter((g) => !targets.every((t) => t.group === g))
            .slice(0, 4)
            .map((g) => ({
              id: `move-group-${g}`,
              label: `Move to "${g}"`,
              disabled: !sceneDoc?.editable,
              onSelect: () => handleBatchPropertyEdit(targets, 'group', g),
            })),
          ...(anyGrouped
            ? [
                {
                  id: 'remove-group',
                  label: 'Remove from Group',
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchPropertyEdit(targets, 'group', undefined),
                },
              ]
            : []),
          {
            id: 'vis',
            label: allHidden ? `Show ${countLabel}` : `Hide ${countLabel}`,
            separatorBefore: true,
            onSelect: () => handleBatchToggleHide(targets, !allHidden),
          },
          {
            id: 'lock',
            label: allLocked ? `Unlock ${countLabel}` : `Lock ${countLabel}`,
            disabled: !sceneDoc?.editable,
            onSelect: () => handleBatchPropertyEdit(targets, 'locked', !allLocked),
          },
          ...(!isMulti
            ? [
                {
                  id: 'select-same-kind',
                  label: `Select All "${obj.kind}"`,
                  separatorBefore: true,
                  onSelect: () => {
                    const sameIds = filteredObjects.filter((o) => o.kind === obj.kind && !hiddenIds.has(o.id)).map((o) => o.id);
                    setSelectedPinId(null);
                    setSelectedIds(sameIds);
                    setSelectionAnchorId(sameIds[sameIds.length - 1] || null);
                  },
                },
              ]
            : [
                {
                  id: 'align-x',
                  label: 'Align Center X',
                  separatorBefore: true,
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchAlign(targets, 0, 'center'),
                },
                {
                  id: 'align-y',
                  label: 'Align Floor Y (Min)',
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchAlign(targets, 1, 'min'),
                },
                {
                  id: 'align-z',
                  label: 'Align Center Z',
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchAlign(targets, 2, 'center'),
                },
              ]),
          {
            id: 'copy-id',
            label: isMulti ? `Copy ${targets.length} Object IDs` : 'Copy Object ID',
            separatorBefore: true,
            onSelect: () => void copyClipboardText(targets.map((t) => t.id).join('\n')),
          },
          {
            id: 'del',
            label: isMulti ? `Delete ${targets.length} Objects` : 'Delete Object',
            danger: true,
            disabled: !sceneDoc?.editable,
            separatorBefore: true,
            onSelect: () => handleBatchDelete(targets),
          },
        ],
        isMulti ? `${targets.length} Objects Selected` : obj.label
      );
    },
    [
      selectedIdSet,
      selectedObjects,
      selectSingle,
      hiddenIds,
      ctxMenu,
      focusObjects,
      sceneDoc?.editable,
      existingGroups,
      filteredObjects,
      handleBatchDuplicate,
      openGroupAssignFor,
      handleBatchPropertyEdit,
      handleBatchToggleHide,
      handleBatchAlign,
      handleBatchDelete,
    ]
  );

  const openGroupContextMenu = useCallback(
    (e: React.MouseEvent, grp: SceneObjectGroup) => {
      e.stopPropagation();
      const allHidden = grp.items.every((o) => hiddenIds.has(o.id));
      ctxMenu.openMenu(
        e,
        [
          {
            id: 'select-group',
            label: `Select All in "${grp.label}" (${grp.items.length})`,
            onSelect: () => {
              const ids = grp.items.map((o) => o.id);
              setSelectedPinId(null);
              setSelectedIds(ids);
              setSelectionAnchorId(ids[ids.length - 1] || null);
            },
          },
          {
            id: 'frame-group',
            label: `Frame "${grp.label}"`,
            onSelect: () => focusObjects(grp.items),
          },
          {
            id: 'toggle-hide-group',
            label: allHidden ? `Show "${grp.label}"` : `Hide "${grp.label}"`,
            onSelect: () => handleBatchToggleHide(grp.items, !allHidden),
          },
          ...(grp.isCustomGroup
            ? [
                {
                  id: 'ungroup',
                  label: `Ungroup "${grp.label}"`,
                  disabled: !sceneDoc?.editable,
                  separatorBefore: true,
                  onSelect: () => handleBatchPropertyEdit(grp.items, 'group', undefined),
                },
              ]
            : []),
          {
            id: 'expand-all',
            label: 'Expand All Groups',
            separatorBefore: true,
            onSelect: () => setCollapsedKinds(new Set()),
          },
          {
            id: 'collapse-all',
            label: 'Collapse All Groups',
            onSelect: () => setCollapsedKinds(new Set(groupedOutliner.map((g) => g.key))),
          },
        ],
        `${grp.label} (${grp.items.length})`
      );
    },
    [hiddenIds, ctxMenu, focusObjects, sceneDoc?.editable, handleBatchToggleHide, handleBatchPropertyEdit, groupedOutliner]
  );

  const openPinContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent, pin: LevelPin) => {
      e.stopPropagation();
      setSelectedIds([]);
      setSelectedPinId(pin.id);
      ctxMenu.openMenu(
        e as React.MouseEvent,
        [
          {
            id: 'toggle-pin',
            label: pin.status === 'open' ? 'Mark Pin Resolved' : 'Reopen Pin',
            onSelect: () =>
              void ledgerApi.saveLevelPin({
                ...pin,
                status: pin.status === 'open' ? 'resolved' : 'open',
              }),
          },
          {
            id: 'del-pin',
            label: 'Delete Pin',
            danger: true,
            separatorBefore: true,
            onSelect: () => {
              void ledgerApi.removeLevelPin(pin.id);
              setSelectedPinId(null);
            },
          },
        ],
        `3D Pin (${pin.x}, ${pin.y}, ${pin.z ?? 0})`
      );
    },
    [ctxMenu, ledgerApi]
  );

  const openViewportContextMenu = useCallback(
    (e: MouseEvent, worldPos: [number, number, number]) => {
      const [wx, wy, wz] = worldPos;
      ctxMenu.openMenu(
        e as unknown as React.MouseEvent,
        [
          {
            id: 'add-box',
            label: 'Add Box Prop Here',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleAddObject({ idPrefix: 'prop', label: 'New Prop', kind: 'prop', shape: 'box', position: [wx, wy, wz] }),
          },
          {
            id: 'add-pillar',
            label: 'Add Pillar Here',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleAddObject({ idPrefix: 'pillar', label: 'Pillar', kind: 'architecture', shape: 'cylinder', position: [wx, wy, wz] }),
          },
          {
            id: 'add-light',
            label: 'Add Point Light Here',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleAddObject({ idPrefix: 'light', label: 'Point Light', kind: 'light', shape: 'light', color: '#ff9438', position: [wx, 2.5, wz] }),
          },
          {
            id: 'drop-pin',
            label: 'Drop 3D Pin Here',
            separatorBefore: true,
            onSelect: () => {
              if (!sceneDoc) return;
              const pinId = `pin_${Date.now().toString(36)}`;
              void ledgerApi.saveLevelPin({
                id: pinId,
                level: sceneDoc.id,
                room_id: `world (${wx}, ${wy}, ${wz})`,
                x: wx,
                y: wy,
                z: wz,
                elevation: wy,
                status: 'open',
                category: 'layout',
                note: '',
                updated_at: new Date().toISOString(),
              });
              setSelectedIds([]);
              setSelectedPinId(pinId);
            },
          },
          {
            id: 'select-all',
            label: 'Select All Objects',
            shortcut: '⌘A',
            separatorBefore: true,
            onSelect: () => {
              const allIds = filteredObjects.filter((o) => !hiddenIds.has(o.id)).map((o) => o.id);
              setSelectedPinId(null);
              setSelectedIds(allIds);
              setSelectionAnchorId(allIds[allIds.length - 1] || null);
            },
          },
          ...(hiddenIds.size > 0
            ? [
                {
                  id: 'show-all',
                  label: `Show All Hidden (${hiddenIds.size})`,
                  onSelect: () => setHiddenIds(new Set()),
                },
              ]
            : []),
          {
            id: 'frame-scene',
            label: 'Reset Camera (Persp)',
            separatorBefore: true,
            onSelect: () => setCameraPreset('persp'),
          },
        ],
        `3D Viewport (${wx}, ${wy}, ${wz})`
      );
    },
    [ctxMenu, sceneDoc, handleAddObject, ledgerApi, filteredObjects, hiddenIds, setCameraPreset]
  );

  viewportMenuHandlersRef.current = {
    openObject: openObjectContextMenu,
    openPin: openPinContextMenu,
    openEmpty: openViewportContextMenu,
  };

  const handleOutlinerClick = useCallback(
    (e: React.MouseEvent, objId: string) => {
      if (e.shiftKey && selectionAnchorId) {
        const a = visibleOutlinerIds.indexOf(selectionAnchorId);
        const b = visibleOutlinerIds.indexOf(objId);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          const range = visibleOutlinerIds.slice(lo, hi + 1);
          setSelectedPinId(null);
          if (e.metaKey || e.ctrlKey) {
            setSelectedIds((prev) => Array.from(new Set([...prev, ...range])));
          } else {
            setSelectedIds(range);
          }
          return;
        }
      }
      if (e.metaKey || e.ctrlKey) {
        toggleSelectionId(objId);
        return;
      }
      selectSingle(objId);
    },
    [selectionAnchorId, visibleOutlinerIds, toggleSelectionId, selectSingle]
  );

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <SceneMapSwitcher
        allMapOptions={allMapOptions}
        activeMapKey={activeMapKey}
        onSelectMapKey={onSelectMapKey}
      />

      {onSelectReviewAlert && (
        <SceneReviewQueueStrip
          alerts={reviewAlerts}
          activeMapKey={activeMapKey}
          selectedAlertUid={
            selectedLevelNote
              ? `level_note:${selectedLevelNote.id}`
              : selectedPin
                ? `pin:${selectedPin.id}`
                : selectedObject
                  ? `entity:${sceneDoc?.id || fileRel}::${selectedObject.kind}::${selectedObject.id}`
                  : null
          }
          onSelectAlert={onSelectReviewAlert}
        />
      )}

      {/* Objects Outliner */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0, borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
            Objects ({filteredObjects.length})
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={groupByKind ? 'active' : 'ghost'}
              data-testid="scene3d-toggle-group"
              onClick={() => setGroupByKind((v) => !v)}
              title="Group outliner items by group or object kind"
              style={{ fontSize: 10, padding: '1px 6px', whiteSpace: 'nowrap' }}
            >
              {groupByKind ? 'Grouped' : 'Flat'}
            </button>
            <button
              type="button"
              className="ghost"
              style={{ fontSize: 10.5, padding: '2px 5px', whiteSpace: 'nowrap' }}
              onClick={() => {
                clearSelection();
                onClearLevelNote?.();
              }}
            >
              Scene Notes
            </button>
          </div>
        </div>
        {flaggedObjectStatusById.size > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className={flaggedOnly ? 'active' : 'ghost'}
              data-testid="scene3d-filter-flagged"
              onClick={() => setFlaggedOnly((v) => !v)}
              title="Show only objects with review verdicts or notes"
              style={{ fontSize: 10.5, padding: '2px 7px', whiteSpace: 'nowrap' }}
            >
              Review ({flaggedObjectStatusById.size})
            </button>
          </div>
        )}
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter objects…"
          style={{ width: '100%' }}
        />

        {uniqueKinds.length > 1 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {uniqueKinds.map((kind) => {
              const hidden = hiddenKinds.has(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  className={hidden ? 'ghost' : 'active'}
                  onClick={() =>
                    setHiddenKinds((prev) => {
                      const next = new Set(prev);
                      if (next.has(kind)) next.delete(kind);
                      else next.add(kind);
                      return next;
                    })
                  }
                  style={{ fontSize: 10, padding: '1px 6px', opacity: hidden ? 0.5 : 1 }}
                >
                  {kind}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {(() => {
            const renderRow = (obj: SceneObject) => {
              const isSel = selectedIdSet.has(obj.id);
              const revKey = `${sceneDoc?.id || fileRel}::${obj.kind}::${obj.id}`;
              const rev =
                ledgerApi.ledger.level_entity_reviews?.[revKey] ||
                ledgerApi.ledger.level_entity_reviews?.[`${sceneDoc?.id || fileRel}::${obj.id}`];
              return (
                <button
                  key={obj.id}
                  type="button"
                  data-testid={`scene-outliner-${obj.id}`}
                  className={isSel ? 'active' : 'ghost'}
                  onClick={(e) => handleOutlinerClick(e, obj.id)}
                  onDoubleClick={() => {
                    selectSingle(obj.id);
                    focusObject(obj);
                  }}
                  onContextMenu={(e) => openObjectContextMenu(e, obj)}
                  title={`${obj.label} (${obj.kind}) — Click to select, Shift/Cmd+Click to multi-select, Right-click for actions`}
                  style={{ justifyContent: 'space-between', textAlign: 'left', padding: '4px 6px', fontSize: 11.5, gap: 4 }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden', flex: 1, minWidth: 0 }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: obj.color, flexShrink: 0, opacity: hiddenIds.has(obj.id) ? 0.3 : 1 }} />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        opacity: hiddenIds.has(obj.id) ? 0.45 : 1,
                      }}
                    >
                      {obj.label}
                    </span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                    {rev && (rev.status !== 'unreviewed' || rev.note.trim()) ? (
                      <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                        {rev.status}
                      </span>
                    ) : !groupByKind || Boolean(search.trim()) || Boolean(obj.group) ? (
                      <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
                        {obj.kind}
                      </span>
                    ) : null}
                    <span
                      role="button"
                      tabIndex={-1}
                      title={hiddenIds.has(obj.id) ? 'Show in 3D viewport' : 'Hide in 3D viewport'}
                      data-testid={`scene3d-vis-${obj.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setHiddenIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(obj.id)) next.delete(obj.id);
                          else next.add(obj.id);
                          return next;
                        });
                      }}
                      style={{
                        fontSize: 11,
                        padding: '0 3px',
                        opacity: hiddenIds.has(obj.id) ? 1 : 0.45,
                        color: hiddenIds.has(obj.id) ? 'var(--accent-text)' : 'var(--text-muted)',
                        cursor: 'pointer',
                      }}
                    >
                      {hiddenIds.has(obj.id) ? '◌' : '◉'}
                    </span>
                    {sceneDoc?.editable && (
                      <span
                        role="button"
                        tabIndex={-1}
                        title={obj.locked ? 'Unlock transform' : 'Lock transform'}
                        data-testid={`scene3d-lock-${obj.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePropertyEdit(obj, 'locked', !obj.locked);
                        }}
                        style={{
                          fontSize: 10,
                          padding: '0 2px',
                          opacity: obj.locked ? 1 : 0.4,
                          color: obj.locked ? 'var(--status-edit)' : 'var(--text-muted)',
                          cursor: 'pointer',
                        }}
                      >
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="3" y="7" width="10" height="7" rx="1.5" />
                          {obj.locked ? <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /> : <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />}
                        </svg>
                      </span>
                    )}
                  </span>
                </button>
              );
            };

            if (!groupByKind || search.trim()) {
              return filteredObjects.map(renderRow);
            }
            return groupedOutliner.map((grp) => {
              const collapsed = collapsedKinds.has(grp.key);
              const grpHasReReview = grp.items.some((it) => flaggedObjectStatusById.get(it.id) === 're-review');
              const grpHasOpen = !grpHasReReview && grp.items.some((it) => flaggedObjectStatusById.has(it.id));
              return (
                <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, marginBottom: 4 }}>
                  <button
                    type="button"
                    className="ghost"
                    data-testid={`scene3d-group-${grp.key}`}
                    onClick={() =>
                      setCollapsedKinds((prev) => {
                        const next = new Set(prev);
                        if (next.has(grp.key)) next.delete(grp.key);
                        else next.add(grp.key);
                        return next;
                      })
                    }
                    onContextMenu={(e) => openGroupContextMenu(e, grp)}
                    title={`Click to ${collapsed ? 'expand' : 'collapse'} · Right-click for group actions`}
                    style={{
                      justifyContent: 'space-between',
                      padding: '4px 6px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: grp.isCustomGroup ? 'var(--accent-text)' : 'var(--text-tertiary)',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
                      <span>{collapsed ? '▸' : '▾'}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{grp.label}</span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                      {(grpHasReReview || grpHasOpen) && (
                        <span
                          title={grpHasReReview ? 'Contains item ready to verify' : 'Contains flagged item'}
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            background: grpHasReReview ? 'var(--accent-cyan)' : 'var(--status-edit)',
                          }}
                        />
                      )}
                      <span className="mono">{grp.items.length}</span>
                    </span>
                  </button>
                  {!collapsed && grp.items.map(renderRow)}
                </div>
              );
            });
          })()}
        </div>
      </div>

      {/* 3D Spatial Pins */}
      {scenePins.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
            3D Pins ({scenePins.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 90, overflowY: 'auto' }}>
            {scenePins.map((pin) => (
              <button
                key={pin.id}
                type="button"
                className={selectedPinId === pin.id ? 'active' : 'ghost'}
                onClick={() => {
                  setSelectedIds([]);
                  setSelectedPinId(pin.id);
                }}
                onContextMenu={(e) => openPinContextMenu(e, pin)}
                style={{ justifyContent: 'space-between', fontSize: 11, padding: '4px 6px' }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {pin.note || `${pin.category} (${pin.x}, ${pin.y}, ${pin.z ?? 0})`}
                </span>
                <span
                  className={`pill ${
                    pin.status === 'open'
                      ? pin.agent_fix?.summary
                        ? 'pill-re-review'
                        : 'pill-edit'
                      : 'pill-approved'
                  }`}
                  style={{ fontSize: 9 }}
                >
                  {pin.status === 'open' && pin.agent_fix?.summary ? 'verify' : pin.status}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const centerPane = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Top 3D Editor Toolbar */}
      <div
        style={{
          padding: '7px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {sceneDoc?.editable && (
            <>
              <button
                type="button"
                data-testid="scene3d-tool-translate"
                className={toolMode === 'translate' ? 'active' : 'ghost'}
                onClick={() => setToolMode('translate')}
                style={{ fontSize: 11.5, padding: '3px 8px' }}
                title="Move Gizmo (W)"
              >
                Move (W)
              </button>
              <button
                type="button"
                data-testid="scene3d-tool-rotate"
                className={toolMode === 'rotate' ? 'active' : 'ghost'}
                onClick={() => setToolMode('rotate')}
                style={{ fontSize: 11.5, padding: '3px 8px' }}
                title="Rotate Gizmo (E)"
              >
                Rotate (E)
              </button>
              <button
                type="button"
                data-testid="scene3d-tool-scale"
                className={toolMode === 'scale' ? 'active' : 'ghost'}
                onClick={() => setToolMode('scale')}
                style={{ fontSize: 11.5, padding: '3px 8px' }}
                title="Scale Gizmo (R)"
              >
                Scale (R)
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="scene3d-tool-pin"
            className={toolMode === 'pin' || !sceneDoc?.editable ? 'primary' : 'ghost'}
            onClick={() => setToolMode((m) => (m === 'pin' ? 'translate' : 'pin'))}
            style={{ fontSize: 11.5, padding: '3px 8px' }}
            title="Click ground or object to place a 3D Spatial Pin (P)"
          >
            {toolMode === 'pin' ? 'Click 3D Point…' : '+ Pin (P)'}
          </button>

          {sceneDoc?.editable && (
            <PopoverMenu label="+ Add Object" align="left" width={240} closeOnSelect title="Add a 3D model, light, or marker to the scene">
              <div className="section-heading">
                Primitives &amp; Helpers
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene3d-add-camera"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'camera',
                      label: 'Game Camera',
                      kind: 'camera',
                      shape: 'camera',
                      color: '#58d1eb',
                      extra: { fov: 50, target: [0, 1, 0] },
                    })
                  }
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="1.5" y="4" width="9" height="8" rx="1.5" />
                    <path d="M10.5 6.5L14.5 4.5v7l-4-2" />
                  </svg>
                  <span>Camera</span>
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene3d-add-light"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'light',
                      label: 'Point Light',
                      kind: 'light',
                      shape: 'light',
                      color: '#ffaa44',
                      extra: { lightIntensity: 2.2 },
                    })
                  }
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="8" cy="8" r="3" />
                    <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" />
                  </svg>
                  <span>Light</span>
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene3d-add-box"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'prop',
                      label: 'Block Prop',
                      kind: 'architecture',
                      shape: 'box',
                      color: '#c7b89e',
                    })
                  }
                >
                  ▭ Block
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene3d-add-spawn"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'spawn',
                      label: 'Spawn Point',
                      kind: 'spawn',
                      shape: 'spawn',
                      color: '#3fb950',
                    })
                  }
                >
                  ◎ Spawn
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene3d-add-marker"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'marker',
                      label: 'Waypoint',
                      kind: 'marker',
                      shape: 'marker',
                      color: '#f4c456',
                    })
                  }
                >
                  ◇ Marker
                </button>
              </div>
              {(() => {
                const models = (fieldContext?.assets || []).filter((a) => a.modality === 'model');
                if (models.length === 0) return null;
                return (
                  <>
                    <div
                      className="section-heading"
                      style={{
                        borderTop: '1px solid var(--border-subtle)',
                        paddingTop: 6,
                      }}
                    >
                      3D Models ({models.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 170, overflowY: 'auto' }}>
                      {models.map((m) => {
                        const baseName = m.rel.split('/').pop()?.replace(/\.(glb|gltf)$/i, '') || m.rel;
                        const label = baseName
                          .replace(/[_-]+/g, ' ')
                          .replace(/\b\w/g, (c) => c.toUpperCase());
                        return (
                          <button
                            key={m.rel}
                            type="button"
                            className="ghost"
                            data-testid={`scene3d-add-model-${baseName}`}
                            style={{ justifyContent: 'space-between', fontSize: 11.5, padding: '4px 7px', textAlign: 'left' }}
                            onClick={() =>
                              handleAddObject({
                                idPrefix: baseName,
                                label,
                                kind: 'prop',
                                asset: m.rel,
                              })
                            }
                          >
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                            <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>.glb</span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                );
              })()}
            </PopoverMenu>
          )}

          {sceneDoc?.editable && (
            <>
              <span style={{ width: 1, height: 16, background: 'var(--border-subtle)', margin: '0 2px' }} />

              <button
                type="button"
                className={snapOn ? 'active' : 'ghost'}
                onClick={() => setSnapOn((v) => !v)}
                style={{ fontSize: 11, padding: '3px 7px' }}
                title="Toggle Grid/Angle Snap (G)"
              >
                Snap {snapOn ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                className={localSpace ? 'active' : 'ghost'}
                onClick={() => setLocalSpace((v) => !v)}
                style={{ fontSize: 11, padding: '3px 7px' }}
                title="Toggle Local / World Transform Space (L)"
              >
                {localSpace ? 'Local' : 'World'}
              </button>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          {/* Camera presets */}
          <div style={{ display: 'inline-flex', gap: 2 }}>
            {(['persp', 'top', 'front', 'side'] as const).map((p) => (
              <button
                key={p}
                type="button"
                className="ghost"
                onClick={() => setCameraPreset(p)}
                style={{ fontSize: 10.5, padding: '2px 6px', textTransform: 'capitalize' }}
              >
                {p}
              </button>
            ))}
            <button
              type="button"
              data-testid="scene3d-toggle-gamecam"
              className={showGameCam ? 'active' : 'ghost'}
              onClick={() => setShowGameCam((v) => !v)}
              style={{ fontSize: 10.5, padding: '2px 6px' }}
              title="Toggle Game Camera frustum visibility"
            >
              Cam
            </button>
            {activeGameCameraSpec && (
              <button
                type="button"
                data-testid="scene3d-gamecam-preview"
                className={gameCamPreview ? 'primary' : 'ghost'}
                onClick={toggleGameCamPreview}
                style={{ fontSize: 10.5, padding: '2px 7px' }}
                title="Preview viewport through the Game Camera (C)"
              >
                {gameCamPreview ? 'Exit Cam (C)' : 'Game Cam (C)'}
              </button>
            )}
            <button
              type="button"
              className="ghost"
              onClick={() => setBackdrop((b) => (b === 'dark' ? 'slate' : b === 'slate' ? 'light' : 'dark'))}
              style={{ fontSize: 10.5, padding: '2px 6px' }}
              title="Cycle viewport backdrop"
            >
              BG
            </button>
          </div>

          {sceneDoc?.editable && (
            <>
              <span style={{ width: 1, height: 16, background: 'var(--border-subtle)', margin: '0 2px' }} />

              <button
                type="button"
                className="ghost"
                disabled={undo.past.length === 0}
                onClick={() => setUndo((prev) => undoStep(prev))}
                style={{ fontSize: 11, padding: '3px 6px' }}
                title="Undo (Cmd+Z)"
              >
                Undo
              </button>
              <button
                type="button"
                className="ghost"
                disabled={undo.future.length === 0}
                onClick={() => setUndo((prev) => redoStep(prev))}
                style={{ fontSize: 11, padding: '3px 6px' }}
                title="Redo (Cmd+Shift+Z)"
              >
                Redo
              </button>
              {isDirty && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setUndo(createUndoState(savedSnapshot))}
                  style={{ fontSize: 11, padding: '3px 6px' }}
                >
                  Revert
                </button>
              )}
              <button
                type="button"
                data-testid="scene-save-btn"
                className={isDirty ? 'primary' : ''}
                disabled={!isDirty || saving}
                onClick={() => void handleSave()}
                style={{ fontSize: 11.5, padding: '3px 10px' }}
                title="Save changes directly to data file (Cmd+S)"
              >
                {saving ? 'Saving…' : isDirty ? 'Save*' : 'Saved'}
              </button>
            </>
          )}
        </div>
      </div>

      {sceneDoc && !sceneDoc.editable && (
        <div
          data-testid="scene-readonly-banner"
          style={{
            padding: '6px 12px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: '1 1 260px', flexWrap: 'wrap' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                color: 'var(--text-primary)',
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="7" width="10" height="7" rx="1.5" />
                <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
              </svg>
              <span>
                {isGodotTscn
                  ? 'Read-only Godot .tscn scene'
                  : isUnityMirror
                    ? 'Read-only Unity mirror'
                    : 'Read-only scene mirror'}
              </span>
            </span>
            <span style={{ color: 'var(--text-tertiary)' }}>
              {sceneDoc.sourceScene ? (
                <span className="mono" style={{ color: 'var(--text-secondary)' }}>{sceneDoc.sourceScene}</span>
              ) : (
                'Drop pins or verdicts for your agent.'
              )}
            </span>
          </div>
          {isGodotTscn && onOpenGodotEditor && (
            <button
              type="button"
              data-testid="scene-open-godot-btn"
              onClick={onOpenGodotEditor}
              style={{ fontSize: 11.5, padding: '3px 9px', flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              Open in Godot ↗
            </button>
          )}
          {isUnityMirror && onOpenUnityEditor && (
            <button
              type="button"
              data-testid="scene-open-unity-btn"
              onClick={onOpenUnityEditor}
              style={{ fontSize: 11.5, padding: '3px 9px', flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              Open in Unity ↗
            </button>
          )}
        </div>
      )}

      <ExternalEditBanner guard={externalGuard} fileLabel={fileRel} />

      {/* Viewport */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {webglError ? (
          <div
            data-testid="scene3d-webgl-fallback"
            style={{
              padding: 24,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 8,
              color: 'var(--text-secondary)',
              background: '#0f131a',
            }}
          >
            <strong>3D WebGL Viewport Unavailable ({webglError})</strong>
            <span style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 420, textAlign: 'center' }}>
              You can still select objects in the Outliner on the left and edit their XYZ Position, Rotation, Scale, and
              Basic Properties directly in the Inspector on the right.
            </span>
          </div>
        ) : (
          <div
            ref={mountRef}
            data-testid="scene3d-canvas-mount"
            style={{ width: '100%', height: '100%', cursor: toolMode === 'pin' ? 'crosshair' : 'grab' }}
          />
        )}

        {/* Game Camera Preview Viewfinder Overlay */}
        {gameCamPreview && activeGameCameraSpec && (
          <div
            data-testid="scene3d-gamecam-overlay"
            style={{
              position: 'absolute',
              inset: 14,
              border: '2px solid rgba(88, 209, 235, 0.7)',
              borderRadius: 6,
              pointerEvents: 'none',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              padding: 8,
            }}
          >
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                padding: '3px 8px',
                borderRadius: 4,
                background: 'rgba(11, 14, 20, 0.85)',
                color: '#58d1eb',
                border: '1px solid rgba(88, 209, 235, 0.45)',
              }}
            >
              GAME CAMERA · {activeGameCameraSpec.label} · FOV {Math.round(activeGameCameraSpec.fov)}°
            </span>
            <button
              type="button"
              onClick={toggleGameCamPreview}
              style={{
                pointerEvents: 'auto',
                fontSize: 11,
                padding: '3px 8px',
                background: 'rgba(11, 14, 20, 0.9)',
                borderColor: 'rgba(88, 209, 235, 0.5)',
                color: '#58d1eb',
              }}
            >
              Exit Preview (C)
            </button>
          </div>
        )}

        {/* HUD status overlay */}
        <div
          data-testid="scene3d-hud"
          style={{
            position: 'absolute',
            left: 10,
            bottom: 10,
            right: 10,
            padding: '4px 9px',
            borderRadius: 6,
            background: 'var(--bg-panel)',
            opacity: 0.94,
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-card)',
            fontSize: 11,
            color: 'var(--text-secondary)',
            pointerEvents: 'none',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '4px 10px',
            alignItems: 'center',
            width: 'fit-content',
            maxWidth: 'calc(100% - 20px)',
          }}
        >
          <span className="mono" style={{ color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{sceneDoc?.name || fileRel}</span>
          {coordSys === 'left-handed' && (
            <span className="mono" style={{ color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
              Unity (X, Y, Z)
            </span>
          )}
          <span style={{ color: 'var(--text-tertiary)' }}>
            {sceneDoc?.editable
              ? 'LMB Orbit · RMB Pan · Wheel Zoom · W/E/R Gizmo · F Frame'
              : 'LMB Orbit · RMB Pan · Wheel Zoom · P Pin · F Frame'}
          </span>
          {statusMsg && <span style={{ color: 'var(--status-approved)' }}>{statusMsg}</span>}
        </div>
      </div>
    </div>
  );

  const rightPane = (() => {
    if (selectedPin) {
      const pinHasFix = selectedPin.status === 'open' && Boolean(selectedPin.agent_fix?.summary);
      return (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>3D Spatial Pin</strong>
            <span
              className={`pill ${
                selectedPin.status === 'open'
                  ? pinHasFix
                    ? 'pill-re-review'
                    : 'pill-edit'
                  : 'pill-approved'
              }`}
            >
              {pinHasFix ? 're-review' : selectedPin.status}
            </span>
          </div>
          {pinHasFix && (
            <AgentFixBanner
              status="re-review"
              agentFix={selectedPin.agent_fix}
              onApprove={() => void ledgerApi.saveLevelPin({ ...selectedPin, status: 'resolved' })}
              onReopen={() => void ledgerApi.saveLevelPin({ ...selectedPin, status: 'open', agent_fix: undefined })}
            />
          )}
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            World ({selectedPin.x}, {selectedPin.y}, {selectedPin.z ?? 0})
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
            Category
            <select
              value={selectedPin.category}
              onChange={(e) => void ledgerApi.saveLevelPin({ ...selectedPin, category: e.target.value })}
            >
              {PIN_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
            Feedback for Agent
            <DebouncedLedgerTextarea
              targetKey={`pin3d::${selectedPin.id}`}
              rows={4}
              value={selectedPin.note}
              onCommit={(val) => void ledgerApi.saveLevelPin({ ...selectedPin, note: val })}
              placeholder="Describe structural layout, lighting, or gameplay changes needed here…"
            />
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="primary"
              onClick={() =>
                void ledgerApi.saveLevelPin({
                  ...selectedPin,
                  status: selectedPin.status === 'open' ? 'resolved' : 'open',
                })
              }
            >
              {selectedPin.status === 'open' ? 'Resolve' : 'Reopen'}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                void ledgerApi.removeLevelPin(selectedPin.id);
                setSelectedPinId(null);
              }}
            >
              Delete Pin
            </button>
          </div>
        </div>
      );
    }

    if (selectedObjects.length > 1 && sceneDoc) {
      return (
        <MultiSelectionPanel
          dimension="3d"
          editable={sceneDoc.editable}
          objects={selectedObjects}
          existingGroups={existingGroups}
          hiddenIds={hiddenIds}
          onClearSelection={clearSelection}
          onSoloSelect={selectSingle}
          onRemoveFromSelection={(id) => setSelectedIds((prev) => prev.filter((x) => x !== id))}
          onBatchOffset={(delta) => handleBatchOffset(selectedObjects, delta)}
          onAlign={(axis, mode) => handleBatchAlign(selectedObjects, axis, mode)}
          onDistribute={(axis) => handleBatchDistribute(selectedObjects, axis)}
          onBatchDuplicate={() => handleBatchDuplicate(selectedObjects)}
          onBatchDelete={() => handleBatchDelete(selectedObjects)}
          onBatchToggleHide={(hide) => handleBatchToggleHide(selectedObjects, hide)}
          onBatchToggleLock={(lock) => handleBatchPropertyEdit(selectedObjects, 'locked', lock)}
          onBatchSetGroup={(groupName) => handleBatchPropertyEdit(selectedObjects, 'group', groupName)}
          onBatchSetProperty={(key, value) => handleBatchPropertyEdit(selectedObjects, key, value)}
          onFrameSelection={() => focusObjects(selectedObjects)}
        />
      );
    }

    if (selectedObject && sceneDoc) {
      const revKey = `${sceneDoc.id}::${selectedObject.kind}::${selectedObject.id}`;
      const rev = ledgerApi.ledger.level_entity_reviews?.[revKey] || {
        status: 'unreviewed' as ReviewStatus,
        tags: [],
        note: '',
        updated_at: '',
      };
      const hasUnityMeta = Boolean(
        selectedObject.hierarchyPath ||
          selectedObject.prefabPath ||
          selectedObject.tag ||
          selectedObject.layer ||
          selectedObject.components?.length
      );
      const hasActiveVerdict =
        rev.status === 're-review' ||
        rev.status === 'edit' ||
        rev.status === 'redo' ||
        Boolean(rev.agent_fix?.summary) ||
        Boolean(rev.note?.trim());
      const verdictSection = (
        <Disclosure
          key={`verdict-${selectedObject.id}-${hasActiveVerdict ? 'open' : 'closed'}`}
          title="Review Verdict & Notes for Agent"
          defaultOpen={!sceneDoc.editable || hasActiveVerdict}
        >
          <VerdictPanel
            title={selectedObject.label}
            subtitle={isUnityMirror ? 'Agent handoff note (includes Unity hierarchy & XYZ)' : 'Optional agent handoff note'}
            modality="level_entity"
            showTargetTier={false}
            status={rev.status}
            tags={rev.tags}
            note={rev.note}
            replies={rev.replies}
            onDeleteReply={(rep) =>
              void ledgerApi.deleteInboxItemReply(
                {
                  uid: `level_entity_reviews:${revKey}`,
                  bucket: rev.status === 're-review' ? 're-verify' : 'agent',
                  section: 'level_entity_reviews',
                  tabId: 'levels',
                  sectionLabel: 'World & Scene',
                  key: revKey,
                  title: revKey,
                  status: rev.status,
                  note: rev.note || '',
                  tags: rev.tags || [],
                },
                rep.id
              )
            }
            agentFix={rev.agent_fix}
            source={rev.source}
            onChange={(patch) => void ledgerApi.setLevelEntityVerdict({ key: revKey, ...patch })}
          />
        </Disclosure>
      );
      return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {hasUnityMeta && (
            <div
              data-testid="scene-unity-object-meta"
              style={{
                padding: '10px 14px',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-elevated)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 11.5,
              }}
            >
              {selectedObject.hierarchyPath && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                    {selectedObject.hierarchyPath}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    style={{ fontSize: 10.5, padding: '2px 6px', flexShrink: 0 }}
                    onClick={() => {
                      void copyClipboardText(selectedObject.hierarchyPath || '');
                      setStatusMsg('Copied Unity hierarchy path');
                      window.setTimeout(() => setStatusMsg(''), 1800);
                    }}
                  >
                    Copy
                  </button>
                </div>
              )}
              {selectedObject.prefabPath && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Prefab</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedObject.prefabPath}
                  </span>
                </div>
              )}
              {(selectedObject.tag || selectedObject.layer) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Tag / Layer</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                    {[selectedObject.tag, selectedObject.layer].filter(Boolean).join(' · ')}
                  </span>
                </div>
              )}
              {selectedObject.components && selectedObject.components.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                  {selectedObject.components.map((comp) => (
                    <span key={comp} className="pill pill-unreviewed mono" style={{ fontSize: 10, padding: '1px 6px' }}>
                      {comp}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {!sceneDoc.editable && (
            <div style={{ padding: '0 14px 10px', borderBottom: '1px solid var(--border-subtle)' }}>
              {verdictSection}
            </div>
          )}
          <ObjectPropertyEditor
            title={selectedObject.label}
            subtitle={`${selectedObject.kind} · ${fileRel}`}
            dimension="3d"
            editable={sceneDoc.editable && !selectedObject.locked}
            readOnlyReason={selectedObject.locked ? 'Object is locked — click the lock icon in the Outliner to unlock transform.' : sceneDoc.readOnlyReason}
            position={selectedObject.position}
            rotationDeg={selectedObject.rotationDeg}
            scale={selectedObject.scale}
            basicProps={extractBasicProperties(selectedObject.rawObject, hasUnityMeta ? UNITY_META_EXCLUDE : undefined)}
            rawObject={selectedObject.rawObject}
            fieldContext={fieldContext}
            draftData={rawDoc}
            recordPathPrefix={selectedObject.sourcePath}
            siblingObjects={objects.map((o) => o.rawObject)}
            onPositionChange={(next, commit = true) =>
              handleTransformEdit(selectedObject, { position: [next[0] ?? 0, next[1] ?? 0, next[2] ?? 0] }, commit)
            }
            onRotationChange={(next, commit = true) =>
              handleTransformEdit(selectedObject, { rotationDeg: [next[0] ?? 0, next[1] ?? 0, next[2] ?? 0] }, commit)
            }
            onScaleChange={(next, commit = true) =>
              handleTransformEdit(selectedObject, { scale: [next[0] ?? 1, next[1] ?? 1, next[2] ?? 1] }, commit)
            }
            onPropertyChange={(key, val) => handlePropertyEdit(selectedObject, key, val)}
            onDuplicate={() => handleDuplicate(selectedObject)}
            onDelete={() => handleDelete(selectedObject)}
          />
          {sceneDoc.editable && verdictSection}
        </div>
      );
    }

    if (selectedLevelNote) {
      return (
        <SceneLevelNoteInspector
          note={selectedLevelNote}
          sceneLabel={sceneDoc?.name || fileRel}
          ledgerApi={ledgerApi}
          onClose={() => onClearLevelNote?.()}
        />
      );
    }

    return (
      <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>3D Scene — {sceneDoc?.name || fileRel}</strong>
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0 }}
            onClick={onCopySetupPrompt}
          >
            {copiedPrompt ? 'Copied!' : 'Setup Prompt'}
          </button>
        </div>
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          {sceneDoc?.editable ? (
            <>
              Click any object in the 3D viewport or Outliner to move (<strong>W</strong>), rotate (<strong>E</strong>),
              scale (<strong>R</strong>), or edit its basic properties directly without calling an LLM. Changes stream live
              to connected game windows and write cleanly back to <span className="mono">{fileRel}</span> on{' '}
              <strong>Save</strong>.
            </>
          ) : (
            <>
              {isGodotTscn ? (
                <>
                  This 3D scene is read directly from <strong>Godot</strong> (<span className="mono">{sceneDoc?.sourceScene || fileRel}</span>). Click any node to inspect its node path and coordinates, or press <strong>+ Pin (P)</strong> to leave spatial feedback for your coding agent.
                </>
              ) : (
                <>
                  This 3D scene is a <strong>read-only mirror</strong>
                  {isUnityMirror ? ' exported from Unity' : ''}. Click any object to inspect its hierarchy path and{' '}
                  {isUnityMirror ? 'Unity-native coordinates' : 'properties'}, or press <strong>+ Pin (P)</strong> to leave spatial feedback for your coding agent.
                </>
              )}
            </>
          )}
        </p>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
          General Scene Notes for Agent
          <DebouncedLedgerTextarea
            targetKey={`scene3d-general::${sceneDoc?.id || fileRel}`}
            rows={5}
            value={(sceneDoc && ledgerApi.ledger.level_general_feedback?.[sceneDoc.id]) || ''}
            onCommit={(val) => {
              if (sceneDoc) void ledgerApi.setLevelGeneralFeedback(sceneDoc.id, val);
            }}
            placeholder="Overall notes on layout, lighting, scale, or encounter flow…"
          />
        </label>
      </div>
    );
  })();

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={265} rightWidth={320} />
      <ContextMenu {...ctxMenu.menuProps} />
      <GroupAssignModal
        open={groupModalOpen}
        count={groupModalTargets.length}
        existingGroups={existingGroups}
        onAssign={(groupName) => handleBatchPropertyEdit(groupModalTargets, 'group', groupName)}
        onClose={() => setGroupModalOpen(false)}
      />
    </>
  );
};
