import type {
  AgentFixMetadata,
  CaptureAnnotation,
  CaptureCameraMeta,
  CaptureMeta,
  LevelPin,
  LiveCheckpointDescriptor,
  VerifyTarget,
} from './types.ts';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SCENE_LEN = 240;
const MAX_ID_LEN = 120;
const MAX_LABEL_LEN = 120;
const MAX_DESC_LEN = 240;
const MAX_STATE_BYTES = 16_384;
const MAX_URL_PARAMS = 16;
const MAX_URL_PARAM_KEY_LEN = 64;
const MAX_URL_PARAM_VAL_LEN = 240;
const MAX_CHECKPOINTS = 64;

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function stripForbiddenKeysDeep(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, 128)
      .map((item) => stripForbiddenKeysDeep(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const cleaned = stripForbiddenKeysDeep(v, depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}

function sanitizeFiniteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function sanitizeVec3(raw: unknown): [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length < 3) return undefined;
  const x = sanitizeFiniteNumber(raw[0]);
  const y = sanitizeFiniteNumber(raw[1]);
  const z = sanitizeFiniteNumber(raw[2]);
  if (x === undefined || y === undefined || z === undefined) return undefined;
  return [x, y, z];
}

function sanitizePosition(raw: unknown): [number, number] | [number, number, number] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length >= 3) {
    const x = sanitizeFiniteNumber(raw[0]);
    const y = sanitizeFiniteNumber(raw[1]);
    const z = sanitizeFiniteNumber(raw[2]);
    if (x !== undefined && y !== undefined && z !== undefined) {
      return [x, y, z];
    }
  }
  if (raw.length >= 2) {
    const x = sanitizeFiniteNumber(raw[0]);
    const y = sanitizeFiniteNumber(raw[1]);
    if (x !== undefined && y !== undefined) {
      return [x, y];
    }
  }
  return undefined;
}

function sanitizeCamera(raw: unknown): CaptureCameraMeta | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: CaptureCameraMeta = {};
  for (const key of ['x', 'y', 'z', 'zoom', 'fov', 'width', 'height', 'aspect', 'near', 'far'] as const) {
    const num = sanitizeFiniteNumber(raw[key]);
    if (num !== undefined) out[key] = num;
  }
  const position = sanitizeVec3(raw.position);
  if (position) out.position = position;
  const target = sanitizeVec3(raw.target);
  if (target) out.target = target;
  const rotation = sanitizeVec3(raw.rotation);
  if (rotation) out.rotation = rotation;
  return Object.keys(out).length > 0 ? out : undefined;
}

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 2;
}

function hasAnyTargetField(t: VerifyTarget): boolean {
  return Boolean(
    t.scene ||
      t.checkpoint ||
      t.position ||
      t.camera ||
      (t.state && Object.keys(t.state).length > 0) ||
      (t.url_params && Object.keys(t.url_params).length > 0) ||
      t.rpc
  );
}

function sanitizeVerifyTargetInternal(raw: unknown, strict: boolean): VerifyTarget | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    if (strict) {
      throw Object.assign(new Error('verifyTarget must be an object'), { statusCode: 400 });
    }
    return undefined;
  }

  const out: VerifyTarget = {};

  if (typeof raw.scene === 'string' && raw.scene.trim()) {
    out.scene = raw.scene.trim().slice(0, MAX_SCENE_LEN);
  }
  if (typeof raw.checkpoint === 'string' && raw.checkpoint.trim()) {
    out.checkpoint = raw.checkpoint.trim().slice(0, MAX_ID_LEN);
  }
  if (typeof raw.label === 'string' && raw.label.trim()) {
    out.label = raw.label.trim().slice(0, MAX_LABEL_LEN);
  }

  if (raw.position !== undefined) {
    const pos = sanitizePosition(raw.position);
    if (pos) {
      out.position = pos;
    } else if (strict) {
      throw Object.assign(new Error('verifyTarget.position must be a finite [x, y] or [x, y, z] tuple'), {
        statusCode: 400,
      });
    }
  }

  if (raw.camera !== undefined) {
    const cam = sanitizeCamera(raw.camera);
    if (cam) out.camera = cam;
  }

  if (raw.state !== undefined) {
    if (!isPlainObject(raw.state)) {
      if (strict) {
        throw Object.assign(new Error('verifyTarget.state must be a plain object'), { statusCode: 400 });
      }
    } else {
      const cleaned = stripForbiddenKeysDeep(raw.state) as Record<string, unknown> | undefined;
      if (cleaned && Object.keys(cleaned).length > 0) {
        const serialized = JSON.stringify(cleaned);
        if (utf8ByteLength(serialized) > MAX_STATE_BYTES) {
          if (strict) {
            throw Object.assign(new Error(`verifyTarget.state exceeds ${MAX_STATE_BYTES} bytes`), {
              statusCode: 400,
            });
          }
        } else {
          out.state = cleaned;
        }
      }
    }
  }

  if (raw.url_params !== undefined) {
    if (isPlainObject(raw.url_params)) {
      const params: Record<string, string> = {};
      let count = 0;
      for (const [k, v] of Object.entries(raw.url_params)) {
        if (count >= MAX_URL_PARAMS) break;
        if (FORBIDDEN_KEYS.has(k)) continue;
        const cleanKey = k.trim().slice(0, MAX_URL_PARAM_KEY_LEN);
        if (!cleanKey || typeof v !== 'string') continue;
        params[cleanKey] = v.slice(0, MAX_URL_PARAM_VAL_LEN);
        count++;
      }
      if (count > 0) out.url_params = params;
    } else if (strict) {
      throw Object.assign(new Error('verifyTarget.url_params must be a string map'), { statusCode: 400 });
    }
  }

  if (raw.rpc !== undefined) {
    if (!isPlainObject(raw.rpc) || typeof raw.rpc.method !== 'string') {
      if (strict) {
        throw Object.assign(new Error('verifyTarget.rpc must include a string method'), { statusCode: 400 });
      }
    } else {
      const method = raw.rpc.method.trim();
      if (!method.startsWith('mise/') || method.length > MAX_ID_LEN) {
        if (strict) {
          throw Object.assign(new Error(`verifyTarget.rpc.method must start with "mise/" (got "${method}")`), {
            statusCode: 400,
          });
        }
      } else {
        const paramsObj =
          isPlainObject(raw.rpc.params)
            ? ((stripForbiddenKeysDeep(raw.rpc.params) as Record<string, unknown> | undefined) ?? undefined)
            : undefined;
        out.rpc = {
          method,
          ...(paramsObj && Object.keys(paramsObj).length > 0 ? { params: paramsObj } : {}),
        };
      }
    }
  }

  return hasAnyTargetField(out) ? out : undefined;
}

/**
 * Lenient sanitizer for reading `verify_target` from persisted ledgers / URLs.
 * Drops invalid fields instead of throwing.
 */
export function sanitizeVerifyTarget(raw: unknown): VerifyTarget | undefined {
  return sanitizeVerifyTargetInternal(raw, false);
}

/**
 * Strict validator for write paths (MCP `review_mark_addressed`, `POST /api/game/verify-jump`).
 * Throws an Error with `statusCode: 400` on invalid shapes, forbidden `rpc.method`, or oversized `state`.
 */
export function validateVerifyTargetInput(raw: unknown): VerifyTarget | undefined {
  return sanitizeVerifyTargetInternal(raw, true);
}

export function sanitizeLiveCheckpoints(raw: unknown): LiveCheckpointDescriptor[] {
  if (!Array.isArray(raw)) return [];
  const out: LiveCheckpointDescriptor[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CHECKPOINTS) break;
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, MAX_ID_LEN) : '';
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, MAX_LABEL_LEN) : '';
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const cp: LiveCheckpointDescriptor = { id, label };
    if (typeof item.scene === 'string' && item.scene.trim()) {
      cp.scene = item.scene.trim().slice(0, MAX_SCENE_LEN);
    }
    if (typeof item.description === 'string' && item.description.trim()) {
      cp.description = item.description.trim().slice(0, MAX_DESC_LEN);
    }
    out.push(cp);
  }
  return out;
}

export interface EffectiveVerifyTargetResult {
  target: VerifyTarget;
  origin: 'agent' | 'capture' | 'pin';
}

export function resolveEffectiveVerifyTarget(
  item: {
    agentFix?: AgentFixMetadata;
    pin?: LevelPin;
    annotation?: CaptureAnnotation;
  },
  captureMeta?: CaptureMeta | null
): EffectiveVerifyTargetResult | null {
  // 1. Explicit agent-provided verify_target takes highest precedence.
  const explicit = sanitizeVerifyTarget(item.agentFix?.verify_target);
  if (explicit) {
    return { target: explicit, origin: 'agent' };
  }

  // 2. Derived from capture metadata (captures & crop annotations).
  if (captureMeta && typeof captureMeta === 'object') {
    const derived: VerifyTarget = {};
    const scene = captureMeta.scene || captureMeta.level_id;
    if (typeof scene === 'string' && scene.trim()) {
      derived.scene = scene.trim().slice(0, MAX_SCENE_LEN);
    }
    const ann = item.annotation;
    if (ann?.world_pos_3d && ann.world_pos_3d.length >= 3) {
      derived.position = sanitizePosition(ann.world_pos_3d);
    } else if (ann?.world_pos && typeof ann.world_pos.x === 'number' && typeof ann.world_pos.y === 'number') {
      derived.position = sanitizePosition([ann.world_pos.x, ann.world_pos.y]);
    } else if (captureMeta.player?.world_pos && captureMeta.player.world_pos.length >= 3) {
      derived.position = sanitizePosition(captureMeta.player.world_pos);
    } else if (
      typeof captureMeta.player?.x === 'number' &&
      typeof captureMeta.player?.y === 'number'
    ) {
      derived.position =
        typeof captureMeta.player.z === 'number'
          ? sanitizePosition([captureMeta.player.x, captureMeta.player.z, captureMeta.player.y])
          : sanitizePosition([captureMeta.player.x, captureMeta.player.y]);
    }
    if (captureMeta.camera) {
      const cam = sanitizeCamera(captureMeta.camera);
      if (cam) derived.camera = cam;
    }
    if (captureMeta.repro?.state) {
      const cleaned = stripForbiddenKeysDeep(captureMeta.repro.state) as Record<string, unknown> | undefined;
      if (cleaned && Object.keys(cleaned).length > 0 && utf8ByteLength(JSON.stringify(cleaned)) <= MAX_STATE_BYTES) {
        derived.state = cleaned;
      }
    }
    if (captureMeta.repro?.url_params) {
      const cleaned = sanitizeVerifyTargetInternal({ url_params: captureMeta.repro.url_params }, false);
      if (cleaned?.url_params) derived.url_params = cleaned.url_params;
    }
    if (hasAnyTargetField(derived)) {
      if (ann?.label) {
        derived.label = `Crop ${ann.label}${derived.scene ? ` · ${derived.scene}` : ''}`.slice(0, MAX_LABEL_LEN);
      }
      return { target: derived, origin: 'capture' };
    }
  }

  // 3. Derived from World & Scene spatial pin.
  if (item.pin) {
    const pin = item.pin;
    const derived: VerifyTarget = {};
    if (typeof pin.level === 'string' && pin.level.trim()) {
      derived.scene = pin.level.trim().slice(0, MAX_SCENE_LEN);
    }
    derived.position =
      typeof pin.z === 'number' && Number.isFinite(pin.z)
        ? [pin.x, pin.y, pin.z]
        : [pin.x, pin.y];
    const lbl = pin.room_id && !pin.room_id.startsWith('pt_') ? pin.room_id : pin.category;
    if (lbl) derived.label = lbl.slice(0, MAX_LABEL_LEN);
    if (hasAnyTargetField(derived)) {
      return { target: derived, origin: 'pin' };
    }
  }

  return null;
}

export type JumpDispatchMethod = 'mise/jump_to' | 'mise/teleport_player' | 'mise/teleport_camera';

/**
 * Strictly enforces Honest Live Controls: only selects an RPC method explicitly
 * advertised in the running game's `capabilities` list.
 */
export function resolveJumpDispatchMethod(
  target: VerifyTarget,
  capabilities: readonly string[] | undefined | null
): JumpDispatchMethod | null {
  const caps = new Set(Array.isArray(capabilities) ? capabilities : []);
  if (caps.has('jump_to')) return 'mise/jump_to';
  if (target.position && caps.has('teleport_player')) return 'mise/teleport_player';
  if (target.camera && caps.has('teleport_camera')) return 'mise/teleport_camera';
  return null;
}

export function buildJumpRpcParams(
  method: JumpDispatchMethod,
  target: VerifyTarget,
  extraMeta?: Record<string, unknown>
): Record<string, unknown> {
  if (method === 'mise/jump_to') {
    return {
      ...target,
      ...(extraMeta || {}),
    };
  }
  if (method === 'mise/teleport_player') {
    const pos = target.position || [0, 0];
    return pos.length >= 3
      ? { x: pos[0], y: pos[1], z: pos[2], position: pos }
      : { x: pos[0], y: pos[1], position: pos };
  }
  return {
    ...(target.camera || {}),
    follow_player: false,
  };
}

function roundCoord(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

export function formatVerifyTargetSummary(target: VerifyTarget): string {
  if (target.label) return target.label;
  if (target.checkpoint) return target.checkpoint;
  const parts: string[] = [];
  if (target.scene) {
    const base = target.scene.split('/').pop()?.replace(/\.tscn$/i, '') || target.scene;
    parts.push(base);
  }
  if (target.position) {
    parts.push(`(${target.position.map(roundCoord).join(', ')})`);
  } else if (target.rpc?.method) {
    parts.push(target.rpc.method);
  }
  return parts.join(' · ') || 'Verify target';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  // Fallback for older Node environments without global btoa
  const B = (globalThis as { Buffer?: { from: (s: string, enc: string) => { toString: (enc: string) => string } } }).Buffer;
  return B ? B.from(binary, 'binary').toString('base64') : '';
}

function base64ToBytes(b64: string): Uint8Array {
  let binary = '';
  if (typeof atob === 'function') {
    binary = atob(b64);
  } else {
    const B = (globalThis as { Buffer?: { from: (s: string, enc: string) => { toString: (enc: string) => string } } }).Buffer;
    binary = B ? B.from(b64, 'base64').toString('binary') : '';
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeVerifyTargetParam(target: VerifyTarget): string {
  const json = JSON.stringify(target);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeVerifyTargetParam(raw: string): VerifyTarget | undefined {
  if (!raw || typeof raw !== 'string' || raw.length > MAX_STATE_BYTES * 2) return undefined;
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const b64 = padded + '='.repeat(padLen);
    const bytes = base64ToBytes(b64);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as unknown;
    return sanitizeVerifyTarget(parsed);
  } catch {
    return undefined;
  }
}
