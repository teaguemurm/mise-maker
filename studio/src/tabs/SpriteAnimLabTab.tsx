import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BACKDROP_ORDER, CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle } from '../shared/labSetupPrompts.ts';
import type { SpriteSheetDef } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

interface SpriteFileRecord {
  path: string;
  data: SpriteSheetDef;
}

function normalizeSpriteSheetDef(raw: unknown, fallbackPath: string): SpriteSheetDef {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = String(obj.id || fallbackPath.replace(/^.*\/|\.[^.]+$/g, '') || 'sprite');
  const name = String(obj.name || id);
  const texture = String(obj.texture || obj.sheet || obj.image || '');
  const cell_width = Math.max(1, Number(obj.cell_width ?? obj.frame_w ?? obj.frameWidth ?? 32) || 32);
  const cell_height = Math.max(1, Number(obj.cell_height ?? obj.frame_h ?? obj.frameHeight ?? 32) || 32);
  const columns = Math.max(1, Number(obj.columns ?? obj.cols ?? 1) || 1);
  const rows = Math.max(1, Number(obj.rows ?? 1) || 1);
  const rawAnchor = Array.isArray(obj.foot_anchor) ? obj.foot_anchor : [Math.round(cell_width / 2), cell_height - 2];
  const foot_anchor: [number, number] = [Number(rawAnchor[0]) || 0, Number(rawAnchor[1]) || 0];
  const rawClips = Array.isArray(obj.clips) ? obj.clips : Array.isArray(obj.animations) ? obj.animations : [];
  const clips = rawClips.map((c, idx) => {
    const rec = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const frames = Array.isArray(rec.frames) ? rec.frames.map((n) => Number(n) || 0) : [0];
    const loopRaw = rec.loop_mode;
    const loop_mode: 'Loop' | 'Once' | 'PingPong' =
      loopRaw === 'Once' || loopRaw === 'PingPong' || loopRaw === 'Loop'
        ? loopRaw
        : rec.loop === false
          ? 'Once'
          : 'Loop';
    return {
      name: String(rec.name || rec.id || `clip_${idx + 1}`),
      fps: Math.max(1, Number(rec.fps) || 8),
      loop_mode,
      frames,
      frame_boxes: Array.isArray(rec.frame_boxes) ? (rec.frame_boxes as SpriteSheetDef['clips'][number]['frame_boxes']) : [],
    };
  });
  return { id, name, texture, cell_width, cell_height, columns, rows, foot_anchor, clips };
}

export const SpriteAnimLabTab: React.FC<StudioTabContext> = ({ config, ledgerApi, bevyApi, toolRoot, onSelectTab }) => {
  const [records, setRecords] = useState<SpriteFileRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadHint, setLoadHint] = useState<string | undefined>(undefined);
  const [selectedPath, setSelectedPath] = useState('');
  const [selectedClipName, setSelectedClipName] = useState('');
  const [playing, setPlaying] = useState(true);
  const [fpsOverride, setFpsOverride] = useState<number>(6);
  const [loopMode, setLoopMode] = useState<'Loop' | 'PingPong' | 'Once'>('Loop');
  const [onionSkin, setOnionSkin] = useState(true);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showFootCrosshair, setShowFootCrosshair] = useState(true);
  const [backdrop, setBackdrop] = useState<StageBackdrop>('checker');
  const [zoom, setZoom] = useState(6);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const ctxMenu = useContextMenu();

  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [playState, setPlayState] = useState<{ cursor: number; dir: 1 | -1 }>({ cursor: 0, dir: 1 });
  const frameCursor = playState.cursor;
  const setFrameCursor = useCallback((next: number | ((prev: number) => number)) => {
    setPlayState((prev) => ({
      cursor: typeof next === 'function' ? next(prev.cursor) : next,
      dir: prev.dir,
    }));
  }, []);

  const loadSprites = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await fetch('/api/data/sprites', signal ? { signal } : undefined);
      if (!resp.ok || signal?.aborted) return;
      const json = (await resp.json()) as { sprites?: SpriteFileRecord[]; hint?: string };
      if (signal?.aborted) return;
      const normalized = (json.sprites || []).map((r) => ({
        path: r.path,
        data: normalizeSpriteSheetDef(r.data, r.path),
      }));
      setRecords(normalized);
      setLoadHint(json.hint);
      if (normalized.length) {
        setSelectedPath((prev) => {
          if (prev && normalized.some((r) => r.path === prev)) return prev;
          setSelectedClipName(normalized[0].data.clips[0]?.name || '');
          return normalized[0].path;
        });
      }
    } catch {
      if (signal?.aborted) return;
    } finally {
      if (!signal?.aborted) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadSprites(controller.signal);
    return () => controller.abort();
  }, [loadSprites]);

  const currentRec = useMemo(
    () => records.find((r) => r.path === selectedPath) || records[0] || null,
    [records, selectedPath]
  );
  const sheet = useMemo(
    () => (currentRec ? normalizeSpriteSheetDef(currentRec.data, currentRec.path) : null),
    [currentRec]
  );

  const clip = useMemo(() => {
    if (!sheet || !Array.isArray(sheet.clips)) return null;
    return sheet.clips.find((c) => c.name === selectedClipName) || sheet.clips[0] || null;
  }, [sheet, selectedClipName]);

  useEffect(() => {
    if (clip) {
      setFpsOverride(clip.fps);
      setLoopMode(clip.loop_mode);
      setPlayState({ cursor: 0, dir: 1 });
    }
  }, [sheet?.id, clip?.name]);

  // Load sprite PNG image with stale-load cancellation
  const [imgVersion, setImgVersion] = useState(0);
  useEffect(() => {
    imgRef.current = null;
    setImgVersion((v) => v + 1);
    if (!sheet || !sheet.texture) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      imgRef.current = img;
      setImgVersion((v) => v + 1);
    };
    img.onerror = () => {
      if (cancelled) return;
      imgRef.current = null;
      setImgVersion((v) => v + 1);
    };
    img.src = `/api/files/asset/${sheet.texture.split('/').map(encodeURIComponent).join('/')}`;
    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [sheet?.texture]);

  // Playback timer
  useEffect(() => {
    if (!playing || !clip || clip.frames.length <= 1) return;
    const len = clip.frames.length;
    const ms = Math.max(25, Math.round(1000 / Math.max(1, fpsOverride)));
    const id = window.setInterval(() => {
      setPlayState((prev) => {
        if (loopMode === 'Loop') {
          return { cursor: (prev.cursor + 1) % len, dir: 1 };
        }
        if (loopMode === 'Once') {
          if (prev.cursor + 1 >= len) {
            return { cursor: len - 1, dir: 1 };
          }
          return { cursor: prev.cursor + 1, dir: 1 };
        }
        const next = prev.cursor + prev.dir;
        if (next >= len) {
          return { cursor: Math.max(0, len - 2), dir: -1 };
        }
        if (next < 0) {
          return { cursor: Math.min(len - 1, 1), dir: 1 };
        }
        return { cursor: next, dir: prev.dir };
      });
    }, ms);
    return () => window.clearInterval(id);
  }, [playing, clip, fpsOverride, loopMode]);

  useEffect(() => {
    if (playing && loopMode === 'Once' && clip && frameCursor >= clip.frames.length - 1) {
      setPlaying(false);
    }
  }, [playing, loopMode, clip, frameCursor]);

  const stepFrame = useCallback(
    (delta: number) => {
      if (!clip || clip.frames.length === 0) return;
      setPlaying(false);
      setFrameCursor((prev) => (prev + delta + clip.frames.length) % clip.frames.length);
    },
    [clip]
  );

  useHotkeys({
    ' ': () => setPlaying((v) => !v),
    ArrowRight: () => stepFrame(1),
    ArrowLeft: () => stepFrame(-1),
    l: () => setLoopMode((m) => (m === 'Loop' ? 'PingPong' : m === 'PingPong' ? 'Once' : 'Loop')),
    c: () => {
      const idx = BACKDROP_ORDER.indexOf(backdrop);
      setBackdrop(BACKDROP_ORDER[(idx + 1) % BACKDROP_ORDER.length]);
    },
  });

  // Render active frame + onion skin + foot anchor crosshair + hitbox/hurtbox on canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !sheet || !clip || !img) return;
    canvas.width = sheet.cell_width;
    canvas.height = sheet.cell_height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const drawAtlasCell = (atlasIdx: number, alpha: number, tint?: string) => {
      const col = atlasIdx % sheet.columns;
      const row = Math.floor(atlasIdx / sheet.columns);
      if (tint) {
        if (!scratchCanvasRef.current) {
          scratchCanvasRef.current = document.createElement('canvas');
        }
        const off = scratchCanvasRef.current;
        if (off.width !== sheet.cell_width) off.width = sheet.cell_width;
        if (off.height !== sheet.cell_height) off.height = sheet.cell_height;
        const octx = off.getContext('2d');
        if (octx) {
          octx.imageSmoothingEnabled = false;
          octx.clearRect(0, 0, off.width, off.height);
          octx.globalCompositeOperation = 'source-over';
          octx.drawImage(
            img,
            col * sheet.cell_width,
            row * sheet.cell_height,
            sheet.cell_width,
            sheet.cell_height,
            0,
            0,
            sheet.cell_width,
            sheet.cell_height
          );
          octx.globalCompositeOperation = 'source-atop';
          octx.fillStyle = tint;
          octx.fillRect(0, 0, sheet.cell_width, sheet.cell_height);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.drawImage(off, 0, 0);
          ctx.restore();
          return;
        }
      }
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(
        img,
        col * sheet.cell_width,
        row * sheet.cell_height,
        sheet.cell_width,
        sheet.cell_height,
        0,
        0,
        sheet.cell_width,
        sheet.cell_height
      );
      ctx.restore();
    };

    const len = clip.frames.length;
    const activeAtlasIdx = clip.frames[frameCursor % len] ?? 0;

    if (onionSkin && len > 1) {
      const prevIdx = clip.frames[(frameCursor - 1 + len) % len];
      const nextIdx = clip.frames[(frameCursor + 1) % len];
      drawAtlasCell(prevIdx, 0.28, 'rgba(88, 209, 235, 0.5)');
      drawAtlasCell(nextIdx, 0.22, 'rgba(244, 196, 48, 0.55)');
    }

    drawAtlasCell(activeAtlasIdx, 1.0);

    const boxMeta = (clip.frame_boxes || []).find((b) => b.frame_index === activeAtlasIdx);

    if (showBoxes && boxMeta) {
      if (boxMeta.hurtbox) {
        const b = boxMeta.hurtbox;
        ctx.strokeStyle = 'rgba(63, 185, 80, 0.95)';
        ctx.fillStyle = 'rgba(63, 185, 80, 0.18)';
        ctx.lineWidth = 1;
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
      }
      if (boxMeta.hitbox) {
        const b = boxMeta.hitbox;
        ctx.strokeStyle = 'rgba(248, 81, 73, 0.95)';
        ctx.fillStyle = 'rgba(248, 81, 73, 0.22)';
        ctx.lineWidth = 1;
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
      }
    }

    if (showFootCrosshair) {
      const ax = sheet.foot_anchor[0] + (boxMeta?.anchor_offset?.[0] || 0);
      const ay = sheet.foot_anchor[1] + (boxMeta?.anchor_offset?.[1] || 0);
      ctx.strokeStyle = '#ffd43b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ax - 5, ay + 0.5);
      ctx.lineTo(ax + 6, ay + 0.5);
      ctx.moveTo(ax + 0.5, ay - 5);
      ctx.lineTo(ax + 0.5, ay + 6);
      ctx.stroke();
    }
  }, [sheet, clip, frameCursor, onionSkin, showBoxes, showFootCrosshair, imgVersion]);

  const mutateSheet = (updater: (draft: SpriteSheetDef) => SpriteSheetDef) => {
    if (!currentRec) return;
    setRecords((prev) =>
      prev.map((r) => (r.path === currentRec.path ? { ...r, data: updater(structuredClone(r.data)) } : r))
    );
  };

  const handleSaveRon = async () => {
    if (!currentRec) return;
    setSaving(true);
    setSaveMsg('');
    try {
      const resp = await fetch('/api/data/sprites', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentRec.path, data: currentRec.data }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      await bevyApi.reloadData();
      setSaveMsg('Saved changes');
    } catch (err) {
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const reviewKey = sheet && clip ? `${sheet.id}::${clip.name}` : '';
  const reviewEntry = (reviewKey && ledgerApi.ledger.animation_reviews[reviewKey]) || {
    status: 'unreviewed' as const,
    tags: [],
    note: '',
    updated_at: '',
  };

  const activeAtlasIdx = clip ? clip.frames[frameCursor % Math.max(1, clip.frames.length)] ?? 0 : 0;
  const activeBox = (clip?.frame_boxes || []).find((b) => b.frame_index === activeAtlasIdx) || null;

  const leftPane = (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Characters &amp; Sheets
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {records.map((r) => (
            <button
              key={r.path}
              className={r.path === currentRec?.path ? 'active' : 'ghost'}
              onClick={() => {
                setSelectedPath(r.path);
                setSelectedClipName(r.data.clips[0]?.name || '');
              }}
              style={{ justifyContent: 'space-between', padding: '6px 8px' }}
            >
              <span>{r.data.name}</span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                {r.data.columns}×{r.data.rows}
              </span>
            </button>
          ))}
        </div>
      </div>

      {sheet && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
            Clips
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {sheet.clips.map((c) => {
              const rev = ledgerApi.ledger.animation_reviews[`${sheet.id}::${c.name}`];
              return (
                <button
                  key={c.name}
                  className={c.name === clip?.name ? 'active' : 'ghost'}
                  onClick={() => setSelectedClipName(c.name)}
                  onContextMenu={(e) => {
                    setSelectedClipName(c.name);
                    const clipKey = `${sheet.id}::${c.name}`;
                    const curStatus = rev?.status || 'unreviewed';
                    ctxMenu.openMenu(
                      e,
                      [
                        {
                          id: 'approve',
                          label: 'Approve Clip',
                          checked: curStatus === 'approved',
                          onSelect: () => ledgerApi.setAnimationVerdict({ key: clipKey, status: 'approved' }),
                        },
                        {
                          id: 'edit',
                          label: 'Tweak Clip',
                          checked: curStatus === 'edit',
                          onSelect: () => ledgerApi.setAnimationVerdict({ key: clipKey, status: 'edit' }),
                        },
                        {
                          id: 'redo',
                          label: 'Replace Clip',
                          checked: curStatus === 'redo',
                          onSelect: () => ledgerApi.setAnimationVerdict({ key: clipKey, status: 'redo' }),
                        },
                        {
                          id: 'copy-key',
                          label: 'Copy Clip Key',
                          separatorBefore: true,
                          onSelect: () => void copyClipboardText(clipKey),
                        },
                      ],
                      clipKey
                    );
                  }}
                  style={{ justifyContent: 'space-between', padding: '6px 8px' }}
                >
                  <span>{c.name}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {c.frames.length}f · {c.fps}fps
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
      )}

      {/* Grid Slicing & Foot Anchor Settings tucked cleanly in Disclosure */}
      {sheet && (
        <Disclosure title="Grid & Anchor Settings">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <label style={{ fontSize: 11 }}>
                Cell W
                <input
                  type="number"
                  value={sheet.cell_width}
                  onChange={(e) => mutateSheet((d) => ({ ...d, cell_width: Math.max(8, Number(e.target.value)) }))}
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Cell H
                <input
                  type="number"
                  value={sheet.cell_height}
                  onChange={(e) => mutateSheet((d) => ({ ...d, cell_height: Math.max(8, Number(e.target.value)) }))}
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Anchor X
                <input
                  type="number"
                  value={sheet.foot_anchor[0]}
                  onChange={(e) =>
                    mutateSheet((d) => ({ ...d, foot_anchor: [Number(e.target.value), d.foot_anchor[1]] }))
                  }
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Anchor Y
                <input
                  type="number"
                  value={sheet.foot_anchor[1]}
                  onChange={(e) =>
                    mutateSheet((d) => ({ ...d, foot_anchor: [d.foot_anchor[0], Number(e.target.value)] }))
                  }
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
            </div>
            <button className="primary" disabled={saving} onClick={() => void handleSaveRon()}>
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
            {saveMsg && (
              <div
                style={{
                  fontSize: 11,
                  color: /fail|error/i.test(saveMsg) ? 'var(--status-redo)' : 'var(--status-approved)',
                }}
              >
                {saveMsg}
              </div>
            )}
          </div>
        </Disclosure>
      )}
    </div>
  );

  const centerPane = sheet && clip ? (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          zoom={zoom}
          onZoomChange={setZoom}
          leftToolbar={
            <>
              <button className={onionSkin ? 'active' : 'ghost'} onClick={() => setOnionSkin((v) => !v)} style={{ padding: '4px 8px', fontSize: 12 }}>
                Onion Skin
              </button>
              <button className={showBoxes ? 'active' : 'ghost'} onClick={() => setShowBoxes((v) => !v)} style={{ padding: '4px 8px', fontSize: 12 }}>
                Hitboxes
              </button>
              <button className={showFootCrosshair ? 'active' : 'ghost'} onClick={() => setShowFootCrosshair((v) => !v)} style={{ padding: '4px 8px', fontSize: 12 }}>
                Foot Anchor
              </button>
            </>
          }
        >
          <canvas
            ref={canvasRef}
            className="pixelated"
            style={{
              width: sheet.cell_width,
              height: sheet.cell_height,
              border: '1px dashed var(--border-strong)',
            }}
          />
        </CanvasStage>
      </div>

      {/* Playback Controls & Frame Filmstrip */}
      <div
        style={{
          padding: '10px 12px',
          background: 'var(--bg-panel)',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button onClick={() => stepFrame(-1)}>←</button>
            <button className="primary" onClick={() => setPlaying((v) => !v)}>
              {playing ? 'Pause' : 'Play'} <span className="kbd">Space</span>
            </button>
            <button onClick={() => stepFrame(1)}>→</button>
            <button
              onClick={() =>
                setLoopMode((m) => (m === 'Loop' ? 'PingPong' : m === 'PingPong' ? 'Once' : 'Loop'))
              }
            >
              Mode: {loopMode} <span className="kbd">L</span>
            </button>
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12 }}>FPS:</span>
            <input
              type="range"
              min={1}
              max={24}
              value={fpsOverride}
              onChange={(e) => {
                const fps = Number(e.target.value);
                setFpsOverride(fps);
                mutateSheet((d) => ({
                  ...d,
                  clips: d.clips.map((c) => (c.name === clip.name ? { ...c, fps } : c)),
                }));
              }}
            />
            <span className="mono" style={{ width: 28 }}>{fpsOverride}</span>
          </label>
        </div>

        {/* Clip Frames Strip */}
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
          {clip.frames.map((atlasIdx, idx) => {
            const active = idx === frameCursor % clip.frames.length;
            const col = atlasIdx % sheet.columns;
            const row = Math.floor(atlasIdx / sheet.columns);
            return (
              <button
                key={`${idx}-${atlasIdx}`}
                onClick={() => {
                  setPlaying(false);
                  setFrameCursor(idx);
                }}
                style={{
                  flexDirection: 'column',
                  padding: 4,
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  background: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                }}
              >
                <div className="backdrop-checker" style={{ width: sheet.cell_width, height: sheet.cell_height, overflow: 'hidden', borderRadius: 3 }}>
                  <div
                    className="pixelated"
                    style={{
                      width: sheet.cell_width,
                      height: sheet.cell_height,
                      backgroundImage: `url(/api/files/asset/${sheet.texture
                        .split('/')
                        .map(encodeURIComponent)
                        .join('/')})`,
                      backgroundSize: `${sheet.cell_width * sheet.columns}px ${sheet.cell_height * sheet.rows}px`,
                      backgroundPosition: `${-col * sheet.cell_width}px ${-row * sheet.cell_height}px`,
                      backgroundRepeat: 'no-repeat',
                    }}
                  />
                </div>
                <span className="mono" style={{ fontSize: 10 }}>
                  #{idx} (cell {atlasIdx})
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  ) : (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>No sprite sheet schemas found in data/sprites/.</div>
  );

  const rightPane = sheet && clip ? (
    <VerdictPanel
      title={`${sheet.name} :: ${clip.name}`}
      subtitle={`Cell #${activeAtlasIdx} • Foot Anchor (${sheet.foot_anchor[0]}, ${sheet.foot_anchor[1]})`}
      modality="animation"
      showTargetTier={false}
      status={reviewEntry.status}
      tags={reviewEntry.tags}
      note={reviewEntry.note}
      replies={reviewEntry.replies}
      onDeleteReply={(rep) =>
        void ledgerApi.deleteInboxItemReply(
          {
            uid: `animation_reviews:${reviewKey}`,
            bucket: reviewEntry.status === 're-review' ? 're-verify' : 'agent',
            section: 'animation_reviews',
            tabId: 'sprites',
            sectionLabel: '2D Sprite Lab',
            key: reviewKey,
            title: reviewKey,
            status: reviewEntry.status,
            note: reviewEntry.note || '',
            tags: reviewEntry.tags || [],
          },
          rep.id
        )
      }
      onChange={(patch) => void ledgerApi.setAnimationVerdict({ key: reviewKey, ...patch })}
      extra={
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 10,
            fontSize: 11,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <strong className="section-heading">
            Active frame box overlay (Cell #{activeAtlasIdx})
          </strong>
          <div className="mono" style={{ color: 'var(--status-approved)' }}>
            Hurtbox:{' '}
            {activeBox?.hurtbox
              ? `x=${activeBox.hurtbox.x}, y=${activeBox.hurtbox.y}, ${activeBox.hurtbox.w}×${activeBox.hurtbox.h}`
              : 'None (i-frames)'}
          </div>
          <div className="mono" style={{ color: '#f85149' }}>
            Hitbox:{' '}
            {activeBox?.hitbox
              ? `x=${activeBox.hitbox.x}, y=${activeBox.hitbox.y}, ${activeBox.hitbox.w}×${activeBox.hitbox.h}`
              : 'Inactive'}
          </div>
          <div className="mono" style={{ color: '#ffd43b' }}>
            Anchor Offset: ({activeBox?.anchor_offset?.[0] ?? 0}, {activeBox?.anchor_offset?.[1] ?? 0})
          </div>
        </div>
      }
    />
  ) : null;

  if (loaded && records.length === 0) {
    const setupBundle = buildLabSetupBundle('sprites', config, toolRoot);
    return (
      <LabEmptyState
        title="2D Sprite Lab — No Sprite Sheets Found"
        description="This specialized lab slices 2D sprite sheets, previews loop/ping-pong animations with onion skinning, and edits foot-anchor crosshairs and frame-by-frame hitboxes."
        expectedPath={setupBundle.expectedPath}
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
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
