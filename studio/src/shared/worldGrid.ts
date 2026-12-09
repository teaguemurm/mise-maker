export type WorldGridMode = 'tilemap' | 'tactical-square' | 'tactical-hex';

export interface WorldGridCell {
  col: number;
  row: number;
  code: string;
  label: string;
  color: string;
  terrain?: string;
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
}

export interface WorldGridMap {
  fileRel: string;
  id: string;
  name: string;
  mode: WorldGridMode;
  cols: number;
  rows: number;
  tileSize: number;
  cells: WorldGridCell[];
  entities: WorldGridEntity[];
  legend: Array<{ code: string; label: string; color: string }>;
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
  customLegend?: Record<string, { label?: string; color?: string }>
): { label: string; color: string } {
  const custom = customLegend?.[code];
  if (custom?.color) {
    return { label: custom.label || code, color: custom.color };
  }
  const known = DEFAULT_TILE_COLORS[code.toLowerCase()] || DEFAULT_TILE_COLORS[code];
  if (known) {
    return { label: custom?.label || known.label, color: known.color };
  }
  let hash = 0;
  for (let i = 0; i < code.length; i++) hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  return {
    label: custom?.label || `Tile ${code}`,
    color: FALLBACK_PALETTE[hash % FALLBACK_PALETTE.length],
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

  const customLegend: Record<string, { label?: string; color?: string }> = {};
  if (isPlainObj(rawData.legend)) {
    for (const [k, v] of Object.entries(rawData.legend)) {
      if (isPlainObj(v)) {
        customLegend[k] = {
          label: typeof v.label === 'string' ? v.label : undefined,
          color: typeof v.color === 'string' ? v.color : undefined,
        };
      } else if (typeof v === 'string') {
        customLegend[k] = { label: v };
      }
    }
  }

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
    const legendMap = new Map<string, { code: string; label: string; color: string }>();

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
        cellMap.set(`${col},${row}`, { col, row, code: terrain, label, color, terrain });
        if (!legendMap.has(terrain)) legendMap.set(terrain, { code: terrain, label, color });
      }
    }

    const entities: WorldGridEntity[] = [];
    const pushEntities = (arr: unknown, defaultKind: string) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((rawE, idx) => {
        if (!isPlainObj(rawE)) return;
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
        });
      });
    };
    pushEntities(rawData.entities, 'entity');
    pushEntities(rawData.units, 'unit');
    pushEntities(rawData.pieces, 'piece');
    pushEntities(rawData.objectives, 'objective');

    return {
      fileRel,
      id: baseId,
      name: baseName,
      mode,
      cols,
      rows,
      tileSize,
      cells: Array.from(cellMap.values()),
      entities,
      legend: Array.from(legendMap.values()),
    };
  }

  // 2. LDtk (.ldtk)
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
        };
      }
    }
  }

  // 3. Tiled JSON (.tmj / .json) or Simple Tilemap JSON (layers[] or grid[])
  const hasLayers = Array.isArray(rawData.layers) && rawData.layers.length > 0;
  const hasRootGrid = Array.isArray(rawData.grid) && rawData.grid.length > 0;
  if (!hasLayers && !hasRootGrid) return null;

  const tileSize = Math.max(8, Math.round(Number(rawData.tilewidth ?? rawData.tileSize ?? rawData.tile_size ?? 32)));
  let cols = Math.round(Number(rawData.width ?? rawData.cols ?? 0));
  let rows = Math.round(Number(rawData.height ?? rawData.rows ?? 0));

  const cellMap = new Map<string, WorldGridCell>();
  const entities: WorldGridEntity[] = [];
  const legendMap = new Map<string, { code: string; label: string; color: string }>();

  const recordCell = (col: number, row: number, rawCode: string | number) => {
    const code = String(rawCode).trim();
    if (!code || code === '0' || code === '.' || code === ' ') return;
    const info = colorForCode(code, customLegend);
    cellMap.set(`${col},${row}`, { col, row, code, label: info.label, color: info.color });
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
    for (const rawLayer of rawData.layers as unknown[]) {
      if (!isPlainObj(rawLayer)) continue;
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
          });
        });
      }
    }
  }

  if (Array.isArray(rawData.entities)) {
    (rawData.entities as unknown[]).forEach((rawE, idx) => {
      if (!isPlainObj(rawE)) return;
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
    cells: Array.from(cellMap.values()),
    entities,
    legend: Array.from(legendMap.values()),
  };
}
