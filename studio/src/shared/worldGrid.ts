import { getAtPath, type JsonPath, setAtPath } from './sceneModel.ts';

export type WorldGridMode = 'tilemap' | 'tactical-square' | 'tactical-hex';

export interface WorldGridCell {
  col: number;
  row: number;
  code: string;
  label: string;
  color: string;
  terrain?: string;
  texture?: string;
}

export interface WorldGridEntity {
  id: string;
  kind: string;
  label: string;
  col: number;
  row: number;
  x: number;
  y: number;
  color: string;
  sprite?: string;
  spriteFrameWidth?: number;
  spriteFrameHeight?: number;
  sourcePath?: JsonPath;
  coordStyle?: 'col-row' | 'xy-cell' | 'xy-px';
  rawObject?: Record<string, unknown>;
}

export interface WorldGridMap {
  fileRel: string;
  id: string;
  name: string;
  mode: WorldGridMode;
  cols: number;
  rows: number;
  tileSize: number;
  defaultTexture?: string;
  cells: WorldGridCell[];
  entities: WorldGridEntity[];
  legend: Array<{ code: string; label: string; color: string; texture?: string }>;
  editable: boolean;
  readOnlyReason?: string;
  externalFormat?: 'tiled' | 'ldtk';
}

const DEFAULT_TILE_COLORS: Record<string, { label: string; color: string }> = {
  '1': { label: 'Solid', color: '#4c566a' },
  '#': { label: 'Wall', color: '#4c566a' },
  '2': { label: 'Platform', color: '#58d1eb' },
  '=': { label: 'Platform', color: '#58d1eb' },
  '3': { label: 'Hazard', color: '#f85149' },
  '^': { label: 'Hazard', color: '#f85149' },
  '4': { label: 'Water', color: '#2b5b84' },
  '~': { label: 'Water', color: '#2b5b84' },
  '5': { label: 'Goal', color: '#3fb950' },
  forest: { label: 'Forest', color: '#2f6b47' },
  hill: { label: 'Hill', color: '#7a6345' },
  water: { label: 'Water', color: '#2b5b84' },
  road: { label: 'Road', color: '#6b6457' },
  bridge: { label: 'Bridge', color: '#8b7355' },
  wall: { label: 'Wall', color: '#4c566a' },
  rough: { label: 'Rough', color: '#52493f' },
  hazard: { label: 'Hazard', color: '#a83c3c' },
  open: { label: 'Open', color: '#1b202b' },
};

const FALLBACK_PALETTE = [
  '#4c566a',
  '#58d1eb',
  '#f0883e',
  '#3fb950',
  '#a371f7',
  '#e3b341',
  '#f85149',
  '#79c0ff',
];

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function colorForCode(
  code: string,
  customLegend?: Record<string, { label?: string; color?: string; texture?: string }>
): { label: string; color: string; texture?: string } {
  const custom = customLegend?.[code];
  const texture = typeof custom?.texture === 'string' && custom.texture.trim() ? custom.texture.trim() : undefined;
  if (custom?.color) {
    return { label: custom.label || code, color: custom.color, ...(texture ? { texture } : {}) };
  }
  const known = DEFAULT_TILE_COLORS[code.toLowerCase()] || DEFAULT_TILE_COLORS[code];
  if (known) {
    return { label: custom?.label || known.label, color: known.color, ...(texture ? { texture } : {}) };
  }
  let hash = 0;
  for (let i = 0; i < code.length; i++) hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  return {
    label: custom?.label || `Tile ${code}`,
    color: FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length],
    ...(texture ? { texture } : {}),
  };
}

function extractEntitySpriteMeta(rawE: Record<string, unknown>): {
  sprite?: string;
  spriteFrameWidth?: number;
  spriteFrameHeight?: number;
} {
  const rawSprite =
    (typeof rawE.sprite === 'string' && rawE.sprite.trim()) ||
    (typeof rawE.sprite_texture === 'string' && rawE.sprite_texture.trim()) ||
    (typeof rawE.icon === 'string' && rawE.icon.trim()) ||
    (typeof rawE.icon_texture === 'string' && rawE.icon_texture.trim()) ||
    (typeof rawE.texture === 'string' && rawE.texture.trim()) ||
    '';
  if (!rawSprite) return {};
  const fw = Number(rawE.frameWidth ?? rawE.frame_width ?? 0);
  const fh = Number(rawE.frameHeight ?? rawE.frame_height ?? 0);
  return {
    sprite: rawSprite,
    ...(fw > 0 ? { spriteFrameWidth: fw } : {}),
    ...(fh > 0 ? { spriteFrameHeight: fh } : {}),
  };
}

function entityColor(kind: string): string {
  const k = kind.toLowerCase();
  if (/enemy|foe|boss|hazard|trap/.test(k)) return '#f85149';
  if (/player|ally|spawn|start|hero/.test(k)) return '#3fb950';
  if (/objective|goal|exit|flag/.test(k)) return '#e3b341';
  if (/pickup|item|chest|loot/.test(k)) return '#a371f7';
  return '#58d1eb';
}

function isRoomBlueprint(obj: Record<string, unknown>): boolean {
  return Array.isArray(obj.rooms) && Array.isArray(obj.walls) && typeof obj.tile_size === 'number';
}

export function parseWorldGrid(fileRel: string, rawData: unknown): WorldGridMap | null {
  if (!isPlainObj(rawData)) return null;
  if (isRoomBlueprint(rawData)) return null; // handled by Room Blueprint mode

  const customLegend: Record<string, { label?: string; color?: string; texture?: string }> = {};
  if (isPlainObj(rawData.legend)) {
    for (const [k, v] of Object.entries(rawData.legend)) {
      if (isPlainObj(v)) {
        customLegend[k] = {
          label: typeof v.label === 'string' ? v.label : undefined,
          color: typeof v.color === 'string' ? v.color : undefined,
          texture: typeof v.texture === 'string' && v.texture.trim() ? v.texture.trim() : undefined,
        };
      } else if (typeof v === 'string') {
        customLegend[k] = { label: v };
      }
    }
  }
  const defaultTexture =
    typeof rawData.defaultTexture === 'string' && rawData.defaultTexture.trim()
      ? rawData.defaultTexture.trim()
      : undefined;

  const baseId =
    (typeof rawData.id === 'string' && rawData.id.trim()) ||
    fileRel.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_');
  const baseName =
    (typeof rawData.name === 'string' && rawData.name.trim()) ||
    (typeof rawData.title === 'string' && rawData.title.trim()) ||
    fileRel;

  // 1. Tactical / Puzzle Grid (square or hex)
  if (
    rawData.gridType === 'square' ||
    rawData.gridType === 'hex' ||
    (typeof rawData.cols === 'number' && typeof rawData.rows === 'number' && Array.isArray(rawData.tiles))
  ) {
    const mode: WorldGridMode = rawData.gridType === 'hex' ? 'tactical-hex' : 'tactical-square';
    const cols = Math.max(1, Math.min(200, Math.round(Number(rawData.cols ?? rawData.width ?? 8))));
    const rows = Math.max(1, Math.min(200, Math.round(Number(rawData.rows ?? rawData.height ?? 8))));
    const tileSize = Math.max(16, Math.round(Number(rawData.tileSize ?? rawData.tile_size ?? 44)));

    const cellMap = new Map<string, WorldGridCell>();
    const legendMap = new Map<string, { code: string; label: string; color: string; texture?: string }>();

    if (Array.isArray(rawData.tiles)) {
      for (const rawT of rawData.tiles) {
        if (!isPlainObj(rawT)) continue;
        const col = Math.round(Number(rawT.col ?? rawT.x ?? -1));
        const row = Math.round(Number(rawT.row ?? rawT.y ?? -1));
        if (col < 0 || row < 0 || col >= cols || row >= rows) continue;
        const terrain = String(rawT.terrain ?? rawT.kind ?? rawT.type ?? rawT.code ?? 'tile');
        const resolved = colorForCode(terrain, customLegend);
        const color = typeof rawT.color === 'string' ? rawT.color : resolved.color;
        const label = typeof rawT.label === 'string' ? rawT.label : resolved.label;
        const texture =
          typeof rawT.texture === 'string' && rawT.texture.trim() ? rawT.texture.trim() : resolved.texture;
        cellMap.set(`${col},${row}`, {
          col,
          row,
          code: terrain,
          label,
          color,
          terrain,
          ...(texture ? { texture } : {}),
        });
        if (!legendMap.has(terrain)) {
          legendMap.set(terrain, { code: terrain, label, color, ...(texture ? { texture } : {}) });
        }
      }
    }

    const entities: WorldGridEntity[] = [];
    const pushEntities = (arrKey: string, defaultKind: string) => {
      const arr = rawData[arrKey];
      if (!Array.isArray(arr)) return;
      arr.forEach((rawE, idx) => {
        if (!isPlainObj(rawE)) return;
        const hasColRow = typeof rawE.col === 'number' || typeof rawE.row === 'number';
        const col = Number(rawE.col ?? rawE.x ?? 0);
        const row = Number(rawE.row ?? rawE.y ?? 0);
        const kind = String(rawE.kind ?? rawE.type ?? defaultKind);
        const id = String(rawE.id ?? `${kind}_${idx + 1}`);
        const label = String(rawE.label ?? rawE.name ?? id);
        const color = typeof rawE.color === 'string' ? rawE.color : entityColor(kind);
        entities.push({
          id,
          kind,
          label,
          col,
          row,
          x: (col + 0.5) * tileSize,
          y: (row + 0.5) * tileSize,
          color,
          ...extractEntitySpriteMeta(rawE),
          sourcePath: [arrKey, idx],
          coordStyle: hasColRow ? 'col-row' : 'xy-cell',
          rawObject: rawE,
        });
      });
    };
    pushEntities('entities', 'entity');
    pushEntities('units', 'unit');
    pushEntities('pieces', 'piece');
    pushEntities('objectives', 'objective');

    return {
      fileRel,
      id: baseId,
      name: baseName,
      mode,
      cols,
      rows,
      tileSize,
      ...(defaultTexture ? { defaultTexture } : {}),
      cells: Array.from(cellMap.values()),
      entities,
      legend: Array.from(legendMap.values()),
      editable: true,
    };
  }

  // 2. LDtk (.ldtk) — External format kept strictly read-only
  if (Array.isArray(rawData.levels) && rawData.levels.length > 0 && isPlainObj(rawData.levels[0])) {
    const lvl = rawData.levels[0] as Record<string, unknown>;
    if (Array.isArray(lvl.layerInstances)) {
      const tileSize = Math.max(8, Number(rawData.defaultGridSize ?? 16));
      const cols = Math.max(1, Math.round(Number(lvl.pxWid ?? 320) / tileSize));
      const rows = Math.max(1, Math.round(Number(lvl.pxHei ?? 180) / tileSize));
      const cells: WorldGridCell[] = [];
      const entities: WorldGridEntity[] = [];
      const legendMap = new Map<string, { code: string; label: string; color: string }>();

      for (const rawLayer of [...(lvl.layerInstances as unknown[])].reverse()) {
        if (!isPlainObj(rawLayer)) continue;
        const cWid = Math.max(1, Number(rawLayer.__cWid ?? cols));
        if (Array.isArray(rawLayer.intGridCsv)) {
          (rawLayer.intGridCsv as number[]).forEach((val, i) => {
            if (!val) return;
            const col = i % cWid;
            const row = Math.floor(i / cWid);
            const code = String(val);
            const info = colorForCode(code, customLegend);
            cells.push({ col, row, code, label: info.label, color: info.color });
            if (!legendMap.has(code)) legendMap.set(code, { code, ...info });
          });
        }
        if (Array.isArray(rawLayer.entityInstances)) {
          (rawLayer.entityInstances as unknown[]).forEach((e, idx) => {
            if (!isPlainObj(e)) return;
            const gridPos = Array.isArray(e.__grid) ? (e.__grid as number[]) : [0, 0];
            const kind = String(e.__identifier ?? 'entity');
            const id = String(e.iid ?? `${kind}_${idx + 1}`);
            entities.push({
              id,
              kind,
              label: kind,
              col: gridPos[0] ?? 0,
              row: gridPos[1] ?? 0,
              x: ((gridPos[0] ?? 0) + 0.5) * tileSize,
              y: ((gridPos[1] ?? 0) + 0.5) * tileSize,
              color: entityColor(kind),
              rawObject: e,
            });
          });
        }
      }

      if (cells.length > 0 || entities.length > 0) {
        return {
          fileRel,
          id: String(lvl.identifier ?? baseId),
          name: String(lvl.identifier ?? baseName),
          mode: 'tilemap',
          cols,
          rows,
          tileSize,
          cells,
          entities,
          legend: Array.from(legendMap.values()),
          editable: false,
          readOnlyReason: 'External LDtk project (read-only — use Spatial Pins or edit in LDtk)',
          externalFormat: 'ldtk',
        };
      }
    }
  }

  // 3. Tiled JSON (.tmj / .json) or Simple Tilemap JSON (layers[] or grid[])
  const hasLayers = Array.isArray(rawData.layers) && rawData.layers.length > 0;
  const hasRootGrid = Array.isArray(rawData.grid) && rawData.grid.length > 0;
  if (!hasLayers && !hasRootGrid) return null;

  const isTiled = fileRel.toLowerCase().endsWith('.tmj') || typeof rawData.tiledversion === 'string' || typeof rawData.tilewidth === 'number';
  const tileSize = Math.max(8, Math.round(Number(rawData.tilewidth ?? rawData.tileSize ?? rawData.tile_size ?? 32)));
  let cols = Math.round(Number(rawData.width ?? rawData.cols ?? 0));
  let rows = Math.round(Number(rawData.height ?? rawData.rows ?? 0));

  const cellMap = new Map<string, WorldGridCell>();
  const entities: WorldGridEntity[] = [];
  const legendMap = new Map<string, { code: string; label: string; color: string; texture?: string }>();

  const recordCell = (col: number, row: number, rawCode: string | number) => {
    const code = String(rawCode).trim();
    if (!code || code === '0' || code === '.' || code === ' ') return;
    const info = colorForCode(code, customLegend);
    cellMap.set(`${col},${row}`, {
      col,
      row,
      code,
      label: info.label,
      color: info.color,
      ...(info.texture ? { texture: info.texture } : {}),
    });
    if (!legendMap.has(code)) legendMap.set(code, { code, ...info });
    cols = Math.max(cols, col + 1);
    rows = Math.max(rows, row + 1);
  };

  const ingestGrid2D = (grid: unknown[]) => {
    grid.forEach((rowVal, r) => {
      if (typeof rowVal === 'string') {
        for (let c = 0; c < rowVal.length; c++) recordCell(c, r, rowVal[c]);
      } else if (Array.isArray(rowVal)) {
        rowVal.forEach((cellVal, c) => {
          if (typeof cellVal === 'number' || typeof cellVal === 'string') {
            recordCell(c, r, cellVal);
          }
        });
      }
    });
  };

  if (hasRootGrid) {
    ingestGrid2D(rawData.grid as unknown[]);
  }

  if (hasLayers) {
    (rawData.layers as unknown[]).forEach((rawLayer, layerIdx) => {
      if (!isPlainObj(rawLayer)) return;
      if (Array.isArray(rawLayer.grid)) {
        ingestGrid2D(rawLayer.grid);
      } else if (Array.isArray(rawLayer.data)) {
        const lw = Math.max(1, Math.round(Number(rawLayer.width ?? cols ?? 1)));
        (rawLayer.data as unknown[]).forEach((val, idx) => {
          if (typeof val === 'number' || typeof val === 'string') {
            const c = idx % lw;
            const r = Math.floor(idx / lw);
            recordCell(c, r, val);
          }
        });
      }
      if (Array.isArray(rawLayer.objects)) {
        (rawLayer.objects as unknown[]).forEach((o, idx) => {
          if (!isPlainObj(o)) return;
          const x = Number(o.x ?? 0);
          const y = Number(o.y ?? 0);
          const kind = String(o.type ?? o.class ?? o.name ?? 'object');
          const id = String(o.id ?? `${kind}_${idx + 1}`);
          const label = String(o.name || kind);
          entities.push({
            id,
            kind,
            label,
            col: Math.floor(x / tileSize),
            row: Math.floor(y / tileSize),
            x,
            y,
            color: entityColor(kind),
            sourcePath: ['layers', layerIdx, 'objects', idx],
            coordStyle: 'xy-px',
            rawObject: o,
          });
        });
      }
    });
  }

  if (Array.isArray(rawData.entities)) {
    (rawData.entities as unknown[]).forEach((rawE, idx) => {
      if (!isPlainObj(rawE)) return;
      const hasColRow = typeof rawE.col === 'number' || typeof rawE.row === 'number';
      const col = Number(rawE.col ?? (typeof rawE.x === 'number' ? rawE.x / tileSize : 0));
      const row = Number(rawE.row ?? (typeof rawE.y === 'number' ? rawE.y / tileSize : 0));
      const kind = String(rawE.kind ?? rawE.type ?? 'entity');
      const id = String(rawE.id ?? `${kind}_${idx + 1}`);
      const label = String(rawE.label ?? rawE.name ?? id);
      const color = typeof rawE.color === 'string' ? rawE.color : entityColor(kind);
      entities.push({
        id,
        kind,
        label,
        col,
        row,
        x: typeof rawE.x === 'number' ? rawE.x : (col + 0.5) * tileSize,
        y: typeof rawE.y === 'number' ? rawE.y : (row + 0.5) * tileSize,
        color,
        ...extractEntitySpriteMeta(rawE),
        sourcePath: ['entities', idx],
        coordStyle: hasColRow ? 'col-row' : 'xy-px',
        rawObject: rawE,
      });
    });
  }

  if (cols <= 0 || rows <= 0 || (cellMap.size === 0 && entities.length === 0)) return null;

  return {
    fileRel,
    id: baseId,
    name: baseName,
    mode: 'tilemap',
    cols,
    rows,
    tileSize,
    ...(defaultTexture ? { defaultTexture } : {}),
    cells: Array.from(cellMap.values()),
    entities,
    legend: Array.from(legendMap.values()),
    editable: true,
    ...(isTiled ? { externalFormat: 'tiled' as const } : {}),
  };
}

/**
 * Non-destructively move a WorldGridEntity in the raw document, preserving
 * its original coordinate representation (col/row vs pixel x/y).
 */
export function patchWorldGridEntityPosition<T>(
  rawDoc: T,
  entity: WorldGridEntity,
  nextCol: number,
  nextRow: number,
  tileSize: number
): T {
  if (!entity.sourcePath) return rawDoc;
  const existing = getAtPath(rawDoc, entity.sourcePath);
  if (!isPlainObj(existing)) return rawDoc;

  const nextObj: Record<string, unknown> = { ...existing };
  if (entity.coordStyle === 'xy-px') {
    nextObj.x = Math.round(nextCol * tileSize);
    nextObj.y = Math.round(nextRow * tileSize);
  } else if (entity.coordStyle === 'xy-cell') {
    nextObj.x = Math.round(nextCol);
    nextObj.y = Math.round(nextRow);
  } else {
    nextObj.col = Math.round(nextCol);
    nextObj.row = Math.round(nextRow);
  }
  return setAtPath(rawDoc, entity.sourcePath, nextObj);
}

/**
 * Non-destructively patch a single basic property on a WorldGridEntity.
 */
export function patchWorldGridEntityProperty<T>(
  rawDoc: T,
  entity: WorldGridEntity,
  propKey: string,
  value: unknown
): T {
  if (!entity.sourcePath) return rawDoc;
  return setAtPath(rawDoc, [...entity.sourcePath, propKey], value);
}

/**
 * Duplicate a WorldGridEntity inside its parent array with a unique id and 1-cell offset.
 */
export function duplicateWorldGridEntity<T>(
  rawDoc: T,
  entity: WorldGridEntity,
  maxCols: number,
  maxRows: number,
  tileSize: number
): { nextDoc: T; newId: string } {
  if (!entity.sourcePath) return { nextDoc: rawDoc, newId: entity.id };
  const parentPath = entity.sourcePath.slice(0, -1);
  const idx = entity.sourcePath[entity.sourcePath.length - 1];
  const parent = getAtPath(rawDoc, parentPath);
  if (!Array.isArray(parent) || typeof idx !== 'number') return { nextDoc: rawDoc, newId: entity.id };

  const existingIds = new Set(
    parent.map((it) => (isPlainObj(it) && it.id !== undefined ? String(it.id) : '')).filter(Boolean)
  );
  const baseId = entity.id.replace(/_\d+$/, '');
  const numericId = typeof (parent[idx] as Record<string, unknown>)?.id === 'number';
  let counter = 2;
  let newId = numericId ? String(parent.length + 100) : `${baseId}_${counter}`;
  while (existingIds.has(newId)) {
    counter += 1;
    newId = numericId ? String(parent.length + 100 + counter) : `${baseId}_${counter}`;
  }

  const cloned = structuredClone(parent[idx]) as Record<string, unknown>;
  if ('id' in cloned) cloned.id = numericId ? Number(newId) : newId;
  if (typeof cloned.label === 'string') cloned.label = `${cloned.label} (${counter})`;
  else if (typeof cloned.name === 'string') cloned.name = `${cloned.name} (${counter})`;

  const nextArr = [...parent.slice(0, idx + 1), cloned, ...parent.slice(idx + 1)];
  let nextDoc = setAtPath(rawDoc, parentPath, nextArr);

  const nextCol = Math.min(Math.max(0, maxCols - 1), Math.round(entity.col) + 1);
  const nextRow = Math.min(Math.max(0, maxRows - 1), Math.round(entity.row));
  const insertedEntity: WorldGridEntity = {
    ...entity,
    id: newId,
    sourcePath: [...parentPath, idx + 1],
  };
  nextDoc = patchWorldGridEntityPosition(nextDoc, insertedEntity, nextCol, nextRow, tileSize);
  return { nextDoc, newId };
}

/**
 * Delete a WorldGridEntity from its parent array.
 */
export function deleteWorldGridEntity<T>(rawDoc: T, entity: WorldGridEntity): T {
  if (!entity.sourcePath) return rawDoc;
  const parentPath = entity.sourcePath.slice(0, -1);
  const idx = entity.sourcePath[entity.sourcePath.length - 1];
  const parent = getAtPath(rawDoc, parentPath);
  if (!Array.isArray(parent) || typeof idx !== 'number') return rawDoc;
  const nextArr = [...parent.slice(0, idx), ...parent.slice(idx + 1)];
  return setAtPath(rawDoc, parentPath, nextArr);
}
