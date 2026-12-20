import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type DataFieldContextPayload,
  type DataFieldPath,
  type ResolvedFieldDescriptor,
  expandHexColor,
  filterAssetsForField,
  hexToRgbTuple,
  isHexColorString,
  normalizeAssetRelPath,
  resolveFieldDescriptor,
  rgbTupleToHex,
  smartNumberStep,
} from '../shared/dataFields.ts';

// Shared singleton audio element so playing one SFX stops any previous inline preview
let activeAudioEl: HTMLAudioElement | null = null;
let activeAudioStopCb: (() => void) | null = null;

function stopSharedAudio(): void {
  if (activeAudioEl) {
    activeAudioEl.pause();
    activeAudioEl.currentTime = 0;
    activeAudioEl = null;
  }
  if (activeAudioStopCb) {
    const cb = activeAudioStopCb;
    activeAudioStopCb = null;
    cb();
  }
}

function buildAssetPreviewUrl(relPath: string): string {
  const clean = normalizeAssetRelPath(relPath);
  return `/api/files/asset/${clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

const AXIS_COLORS = ['var(--status-redo)', 'var(--status-approved)', 'var(--accent-cyan)', 'var(--accent-text)'];

export interface SmartFieldControlProps {
  keyName: string;
  path: DataFieldPath;
  value: unknown;
  disabled?: boolean;
  density?: 'comfortable' | 'compact';
  fieldContext?: DataFieldContextPayload | null;
  draftData?: unknown;
  siblingRecords?: Array<Record<string, unknown>>;
  /** Optional pre-resolved descriptor so parent can also display label/badges */
  descriptor?: ResolvedFieldDescriptor;
  /** Optional override for the primary input's data-testid */
  inputTestId?: string;
  onChange: (nextValue: unknown) => void;
}

export const SmartFieldControl: React.FC<SmartFieldControlProps> = ({
  keyName,
  path,
  value,
  disabled = false,
  density = 'comfortable',
  fieldContext,
  draftData,
  siblingRecords,
  descriptor: descriptorProp,
  inputTestId,
  onChange,
}) => {
  const primaryTestId = inputTestId || `smart-field-${keyName}`;
  const listId = useId();
  const [idUnlocked, setIdUnlocked] = useState(false);
  const [playingAudio, setPlayingAudio] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const mountedRef = useRef(true);
  const playingAudioRef = useRef(false);
  playingAudioRef.current = playingAudio;

  useEffect(() => {
    setIdUnlocked(false);
  }, [keyName, inputTestId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (playingAudioRef.current) stopSharedAudio();
    };
  }, []);

  const descriptor = useMemo(
    () =>
      descriptorProp ??
      resolveFieldDescriptor({
        keyName,
        path,
        value,
        fieldContext,
        draftData,
        siblingRecords,
      }),
    [descriptorProp, keyName, path, value, fieldContext, draftData, siblingRecords]
  );

  const isCompact = density === 'compact';
  const inputFontSize = isCompact ? 11.5 : 12;
  const inputPad = isCompact ? '4px 8px' : '6px 8px';
  const selectPad = isCompact ? '4px 26px 4px 8px' : '6px 28px 6px 8px';
  const isReadOnly = disabled || Boolean(descriptor.readOnly);

  // 1. Boolean
  if (descriptor.widget === 'boolean' && typeof value === 'boolean') {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <input
          type="checkbox"
          data-testid={primaryTestId}
          disabled={isReadOnly}
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span
          className="mono"
          style={{
            fontSize: isCompact ? 10.5 : 11,
            color: value ? 'var(--status-approved)' : 'var(--text-muted)',
            minWidth: 32,
          }}
        >
          {value ? 'true' : 'false'}
        </span>
      </span>
    );
  }

  // 2. Color (hex string or RGB 3-tuple)
  if (descriptor.widget === 'color') {
    if (Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number')) {
      const normalized = descriptor.colorFormat !== 'rgb-255';
      const hex = rgbTupleToHex(value);
      return (
        <div
          data-testid={`smart-field-color-${keyName}`}
          style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}
        >
          <input
            type="color"
            aria-label={`${keyName} color picker`}
            disabled={isReadOnly}
            value={hex}
            onChange={(e) => onChange(hexToRgbTuple(e.target.value, normalized))}
            style={{
              width: isCompact ? 26 : 30,
              height: isCompact ? 22 : 26,
              padding: 1,
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-input)',
              cursor: isReadOnly ? 'default' : 'pointer',
              flexShrink: 0,
            }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4, flex: 1, minWidth: 0 }}>
            {(['R', 'G', 'B'] as const).map((ch, idx) => (
              <label key={ch} style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                <span className="mono" style={{ fontSize: 9.5, fontWeight: 700, color: AXIS_COLORS[idx] }}>
                  {ch}
                </span>
                <input
                  type="number"
                  step={normalized ? 0.02 : 1}
                  min={0}
                  max={normalized ? 1 : 255}
                  disabled={isReadOnly}
                  value={Number.isFinite(value[idx]) ? value[idx] : 0}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (!Number.isFinite(parsed)) return;
                    const next = [...value];
                    next[idx] = parsed;
                    onChange(next);
                  }}
                  className="mono"
                  style={{ width: '100%', minWidth: 0, fontSize: isCompact ? 11 : 11.5, padding: '3px 4px' }}
                />
              </label>
            ))}
          </div>
        </div>
      );
    }

    const strVal = typeof value === 'string' ? value : '#ffffff';
    const pickerHex = isHexColorString(strVal) ? expandHexColor(strVal) : '#ffffff';
    return (
      <div
        data-testid={`smart-field-color-${keyName}`}
        style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}
      >
        <input
          type="color"
          aria-label={`${keyName} color picker`}
          disabled={isReadOnly}
          value={pickerHex}
          onChange={(e) => onChange(e.target.value)}
          style={{
            width: isCompact ? 26 : 30,
            height: isCompact ? 22 : 26,
            padding: 1,
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-input)',
            cursor: isReadOnly ? 'default' : 'pointer',
            flexShrink: 0,
          }}
        />
        <input
          type="text"
          data-testid={primaryTestId}
          disabled={isReadOnly}
          value={strVal}
          onChange={(e) => onChange(e.target.value)}
          className="mono"
          style={{ flex: 1, minWidth: 0, fontSize: inputFontSize, padding: inputPad }}
        />
      </div>
    );
  }

  // 3. Asset Picker (visual thumbnail / audio play / model badge / missing check)
  if (descriptor.widget === 'asset' && typeof value === 'string') {
    const allAssets = fieldContext?.assets || [];
    const filteredAssets = filterAssetsForField(allAssets, descriptor);
    const candidateAssets = filteredAssets.length > 0 ? filteredAssets : allAssets;
    const normCurrent = normalizeAssetRelPath(value);
    const hasAssetIndex = allAssets.length > 0;
    const matchedAsset = allAssets.find((a) => a.rel === normCurrent);
    const isProceduralMirrorMesh = /(?:^|\/)_meshes\//i.test(normCurrent);
    const isMissing = Boolean(normCurrent) && hasAssetIndex && !matchedAsset && !isProceduralMirrorMesh;
    const effectiveModality = matchedAsset?.modality ?? descriptor.assetModality;

    const handleToggleAudio = () => {
      if (!normCurrent) return;
      if (playingAudio) {
        stopSharedAudio();
        setPlayingAudio(false);
        return;
      }
      stopSharedAudio();
      const audio = new Audio(buildAssetPreviewUrl(normCurrent));
      activeAudioEl = audio;
      activeAudioStopCb = () => {
        if (mountedRef.current) setPlayingAudio(false);
      };
      setPlayingAudio(true);
      audio.onended = () => {
        if (activeAudioEl === audio) activeAudioEl = null;
        if (mountedRef.current) setPlayingAudio(false);
      };
      audio.onerror = () => {
        if (activeAudioEl === audio) activeAudioEl = null;
        if (mountedRef.current) setPlayingAudio(false);
      };
      void audio.play().catch(() => {
        if (mountedRef.current) setPlayingAudio(false);
      });
    };

    const usesSelect = candidateAssets.length > 0 && !descriptor.allowCustom;
    const currentInCandidates = candidateAssets.some((a) => a.rel === normCurrent);

    return (
      <div
        data-testid={`smart-field-asset-${keyName}`}
        style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {effectiveModality === 'visual' && normCurrent && !isMissing && (
            <img
              src={buildAssetPreviewUrl(normCurrent)}
              alt=""
              style={{
                width: isCompact ? 22 : 26,
                height: isCompact ? 22 : 26,
                objectFit: 'contain',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-subtle)',
                background:
                  'repeating-conic-gradient(var(--bg-elevated) 0% 25%, var(--bg-input) 0% 50%) 50% / 8px 8px',
                imageRendering: 'pixelated',
                flexShrink: 0,
              }}
            />
          )}
          {effectiveModality === 'audio' && normCurrent && !isMissing && (
            <button
              type="button"
              className="ghost"
              onClick={handleToggleAudio}
              title={playingAudio ? 'Stop audio preview' : `Play ${normCurrent}`}
              aria-label={playingAudio ? `Stop ${normCurrent}` : `Play ${normCurrent}`}
              data-testid={`asset-audio-play-${keyName}`}
              style={{
                padding: isCompact ? '2px 6px' : '3px 8px',
                fontSize: 11,
                border: '1px solid var(--border-subtle)',
                color: playingAudio ? 'var(--accent-text)' : 'var(--text-primary)',
                flexShrink: 0,
              }}
            >
              {playingAudio ? '■' : '▶'}
            </button>
          )}
          {usesSelect ? (
            <select
              data-testid={primaryTestId}
              disabled={isReadOnly}
              value={normCurrent}
              onChange={(e) => onChange(e.target.value)}
              className="mono"
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: isCompact ? 11 : 11.5,
                padding: selectPad,
                borderColor: isMissing ? 'var(--status-redo)' : undefined,
              }}
            >
              {descriptor.allowEmpty && <option value="">— None —</option>}
              {normCurrent && !currentInCandidates && (
                <option value={normCurrent}>
                  {isMissing ? `⚠ ${normCurrent} (missing)` : normCurrent}
                </option>
              )}
              {candidateAssets.map((a) => (
                <option key={a.rel} value={a.rel}>
                  {a.rel}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input
                type="text"
                list={candidateAssets.length > 0 ? listId : undefined}
                data-testid={primaryTestId}
                disabled={isReadOnly}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="mono"
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: isCompact ? 11 : 11.5,
                  padding: inputPad,
                  borderColor: isMissing ? 'var(--status-redo)' : undefined,
                }}
              />
              {candidateAssets.length > 0 && (
                <datalist id={listId}>
                  {candidateAssets.map((a) => (
                    <option key={a.rel} value={a.rel} />
                  ))}
                </datalist>
              )}
            </>
          )}
        </div>
        {isMissing && (
          <span
            data-testid={`missing-asset-${keyName}`}
            className="pill pill-redo"
            style={{ fontSize: 10, padding: '1px 6px', alignSelf: 'flex-start' }}
          >
            Missing asset: {normCurrent}
          </span>
        )}
      </div>
    );
  }

  // 4. Reference (`ref`) or Strict Enum dropdown
  if (
    (descriptor.widget === 'ref' || (descriptor.widget === 'enum' && !descriptor.allowCustom)) &&
    typeof value === 'string'
  ) {
    const options = descriptor.options;
    const trimmed = value.trim();
    const hasMatch = options.some((o) => o.value === value);
    const isBrokenRef = descriptor.widget === 'ref' && Boolean(trimmed) && !hasMatch;

    return (
      <div
        data-testid={`smart-field-select-${keyName}`}
        style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}
      >
        <select
          data-testid={primaryTestId}
          disabled={isReadOnly}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={{
            width: '100%',
            minWidth: 0,
            fontSize: inputFontSize,
            padding: selectPad,
            borderColor: isBrokenRef ? 'var(--status-redo)' : undefined,
          }}
        >
          {(descriptor.allowEmpty || (!trimmed && !hasMatch)) && <option value="">— None —</option>}
          {trimmed && !hasMatch && (
            <option value={value}>
              {descriptor.widget === 'ref' ? `⚠ ${value} (not found)` : value}
            </option>
          )}
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.detail ? `${opt.label} · ${opt.detail}` : opt.label}
            </option>
          ))}
        </select>
        {isBrokenRef && (
          <span
            data-testid={`missing-ref-${keyName}`}
            className="pill pill-redo"
            style={{ fontSize: 10, padding: '1px 6px', alignSelf: 'flex-start' }}
          >
            Missing ref: {value}
          </span>
        )}
        {descriptor.schemaDrift && (
          <span
            data-testid={`field-drift-${keyName}`}
            title={descriptor.schemaDrift}
            style={{ fontSize: 10.5, color: 'var(--accent-text)', lineHeight: 1.3 }}
          >
            {descriptor.schemaDrift}
          </span>
        )}
      </div>
    );
  }

  // 5. Editable Enum / Sibling Combobox (`allowCustom === true`)
  if (descriptor.widget === 'enum' && typeof value === 'string') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
        <input
          type="text"
          list={descriptor.options.length > 0 ? listId : undefined}
          data-testid={primaryTestId}
          disabled={isReadOnly}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={{ flex: 1, minWidth: 0, fontSize: inputFontSize, padding: inputPad }}
        />
        {descriptor.options.length > 0 && (
          <datalist id={listId}>
            {descriptor.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label !== opt.value ? opt.label : undefined}
              </option>
            ))}
          </datalist>
        )}
      </div>
    );
  }

  // 6. Multi-Select / Tag List (`string[]`)
  if (descriptor.widget === 'tags' && Array.isArray(value)) {
    const items = value.map((v) => String(v));
    const available = descriptor.options.filter((opt) => !items.includes(opt.value));

    const addTag = (raw: string) => {
      const clean = raw.trim();
      if (!clean || items.includes(clean)) return;
      onChange([...items, clean]);
      setTagDraft('');
    };

    const removeTag = (idx: number) => {
      onChange(items.filter((_, i) => i !== idx));
    };

    return (
      <div
        data-testid={`smart-field-tags-${keyName}`}
        style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {items.length === 0 && (
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>No tags</span>
          )}
          {items.map((tag, idx) => {
            const matchedOpt = descriptor.options.find((o) => o.value === tag);
            const brokenTagRef = Boolean(descriptor.rule?.source) && !matchedOpt;
            return (
              <span
                key={`${tag}-${idx}`}
                className={brokenTagRef ? 'pill pill-redo' : 'pill pill-unreviewed'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 11,
                  padding: '2px 7px',
                }}
              >
                <span>{matchedOpt ? matchedOpt.label : tag}</span>
                {!isReadOnly && (
                  <button
                    type="button"
                    onClick={() => removeTag(idx)}
                    aria-label={`Remove ${tag}`}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      color: 'inherit',
                      cursor: 'pointer',
                      fontSize: 11,
                      lineHeight: 1,
                      opacity: 0.8,
                    }}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
        </div>
        {!isReadOnly && (
          <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
            {!descriptor.allowCustom && available.length > 0 ? (
              <select
                aria-label={`Add ${keyName}`}
                value=""
                onChange={(e) => {
                  if (e.target.value) addTag(e.target.value);
                }}
                style={{ flex: 1, fontSize: 11.5, padding: selectPad }}
              >
                <option value="">+ Add…</option>
                {available.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.detail ? `${opt.label} · ${opt.detail}` : opt.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  type="text"
                  list={available.length > 0 ? listId : undefined}
                  placeholder="+ Add tag…"
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag(tagDraft);
                    }
                  }}
                  style={{ flex: 1, minWidth: 0, fontSize: 11.5, padding: '3px 6px' }}
                />
                {available.length > 0 && (
                  <datalist id={listId}>
                    {available.map((opt) => (
                      <option key={opt.value} value={opt.value} />
                    ))}
                  </datalist>
                )}
                <button
                  type="button"
                  className="ghost"
                  disabled={!tagDraft.trim()}
                  onClick={() => addTag(tagDraft)}
                  style={{ fontSize: 11, padding: '3px 8px', border: '1px solid var(--border-subtle)' }}
                >
                  Add
                </button>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // 7. Range / Unit-Aware Number (always preserves <input type="number"> alongside optional slider & unit pill)
  if ((descriptor.widget === 'range' || descriptor.widget === 'number') && typeof value === 'number') {
    const hasBounds = typeof descriptor.min === 'number' && typeof descriptor.max === 'number';
    const step = descriptor.step ?? smartNumberStep(value, keyName);
    const safeValue = Number.isFinite(value) ? value : 0;
    const effectiveMin = hasBounds ? Math.min(descriptor.min!, safeValue) : undefined;
    const effectiveMax = hasBounds ? Math.max(descriptor.max!, safeValue) : undefined;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        <div
          data-testid={`smart-field-num-${keyName}`}
          style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}
        >
          {hasBounds && !isCompact && (
            <input
              type="range"
              aria-label={`${keyName} slider`}
              disabled={isReadOnly}
              min={effectiveMin}
              max={effectiveMax}
              step={step}
              value={safeValue}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) onChange(parsed);
              }}
              style={{ flex: 1, minWidth: 64, accentColor: 'var(--accent)' }}
            />
          )}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              flex: hasBounds && !isCompact ? '0 0 auto' : 1,
              minWidth: hasBounds && !isCompact ? 116 : 0,
            }}
          >
            <input
              type="number"
              data-testid={primaryTestId}
              disabled={isReadOnly}
              step={step}
              min={effectiveMin}
              max={effectiveMax}
              value={safeValue}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (!Number.isNaN(parsed)) onChange(parsed);
              }}
              className="mono"
              style={{ width: hasBounds && !isCompact ? 76 : '100%', minWidth: 64, fontSize: inputFontSize, padding: inputPad }}
            />
            {descriptor.unit && (
              <span
                className="mono"
                title={descriptor.unitTooltip || descriptor.unit}
                style={{
                  fontSize: 10.5,
                  color: 'var(--text-muted)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '2px 5px',
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                }}
              >
                {descriptor.unit}
              </span>
            )}
          </div>
        </div>
        {descriptor.schemaDrift && (
          <span
            data-testid={`field-drift-${keyName}`}
            title={descriptor.schemaDrift}
            style={{ fontSize: 10.5, color: 'var(--accent-text)', lineHeight: 1.3 }}
          >
            {descriptor.schemaDrift}
          </span>
        )}
      </div>
    );
  }

  // 8. Short Numeric Vector (2..4) with colored axis labels
  if (descriptor.widget === 'vec' && Array.isArray(value) && value.every((n) => typeof n === 'number')) {
    const axisLabels =
      descriptor.vecLabels ||
      (value.length === 2 ? ['X', 'Y'] : value.length === 3 ? ['X', 'Y', 'Z'] : ['0', '1', '2', '3']);
    return (
      <div
        data-testid={`smart-field-vec-${keyName}`}
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${value.length}, minmax(0, 1fr))`,
          gap: 5,
          minWidth: 0,
        }}
      >
        {value.map((n, idx) => (
          <label key={idx} style={{ display: 'flex', alignItems: 'center', gap: 3, minWidth: 0 }}>
            <span
              className="mono"
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: AXIS_COLORS[idx] || 'var(--text-muted)',
                minWidth: 10,
              }}
            >
              {axisLabels[idx]}
            </span>
            <input
              type="number"
              disabled={isReadOnly}
              step={descriptor.step ?? smartNumberStep(n, keyName)}
              value={Number.isFinite(n) ? n : 0}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (!Number.isNaN(parsed)) {
                  const next = [...value];
                  next[idx] = parsed;
                  onChange(next);
                }
              }}
              className="mono"
              style={{ width: '100%', minWidth: 0, fontSize: 11.5, padding: '3px 5px' }}
            />
          </label>
        ))}
      </div>
    );
  }

  // 9. Multiline Text
  if (descriptor.widget === 'multiline' && typeof value === 'string') {
    return (
      <textarea
        rows={isCompact ? 2 : 3}
        data-testid={primaryTestId}
        disabled={isReadOnly}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: '100%', fontSize: inputFontSize }}
      />
    );
  }

  // 10. Plain Text (with optional Identity Lock guard on `id`)
  const strVal = typeof value === 'string' ? value : String(value ?? '');
  if (descriptor.protectedIdentity && !isCompact) {
    const locked = !idUnlocked;
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
        <input
          type="text"
          data-testid={primaryTestId}
          disabled={isReadOnly || locked}
          value={strVal}
          onChange={(e) => onChange(e.target.value)}
          className="mono"
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: inputFontSize,
            padding: inputPad,
            opacity: locked ? 0.72 : 1,
          }}
        />
        {!isReadOnly && (
          <button
            type="button"
            className="ghost"
            onClick={() => setIdUnlocked((u) => !u)}
            title={
              locked
                ? 'Unlock ID to rename (warning: references pointing to this ID may break)'
                : 'Lock ID'
            }
            aria-label={locked ? 'Unlock ID field' : 'Lock ID field'}
            style={{
              fontSize: 10.5,
              padding: '3px 7px',
              border: '1px solid var(--border-subtle)',
              color: locked ? 'var(--text-muted)' : 'var(--accent-text)',
              flexShrink: 0,
            }}
          >
            {locked ? 'Locked' : 'Lock'}
          </button>
        )}
      </div>
    );
  }

  return (
    <input
      type="text"
      data-testid={primaryTestId}
      disabled={isReadOnly || (descriptor.protectedIdentity && isCompact)}
      value={strVal}
      onChange={(e) => onChange(e.target.value)}
      style={{
        width: '100%',
        minWidth: 0,
        fontSize: inputFontSize,
        padding: inputPad,
        opacity: descriptor.protectedIdentity && isCompact ? 0.72 : 1,
      }}
    />
  );
};
