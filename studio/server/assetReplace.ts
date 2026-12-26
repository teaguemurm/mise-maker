import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AssetItem,
  AssetModality,
  AssetReplaceDelta,
  AssetReplaceRiskWarning,
  GeneralFeedbackNote,
  ProvenanceEntry,
  ReplaceAssetPayload,
  ReplaceAssetResponse,
  UndoReplaceAssetResponse,
} from '../src/shared/types.ts';
import { canonicalPath, ensurePrivateDir, withKeyedLock, writeJsonAtomic } from './atomicFs.ts';
import { resolveContainedPath } from './security.ts';

const execFileAsync = promisify(execFile);
import { getAssetCacheRoot, type ResolvedStudioContext } from './config.ts';
import {
  getSystemCapabilities,
  type LedgerStateCache,
  readLedgerSync,
  rescanAssets,
  upsertGeneralNote,
  writeLedgerAtomic,
} from './ledger.ts';
import {
  classifyModality,
  readImageDimensions,
  readUnitySpriteMode,
} from './nodeAssetScanner.ts';
import { readGltfStats } from './perf.ts';
import { readProvenancePayload, restoreAssetProvenance, upsertAssetProvenance } from './pipeline.ts';
import { hasUnityProjectLockfile } from './unityEditor.ts';

const MAX_REPLACE_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_BACKUPS_PER_PROJECT = 20;
const VALID_BACKUP_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

export class AssetReplaceHttpError extends Error {
  statusCode: number;
  payload: Record<string, unknown>;

  constructor(statusCode: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AssetReplaceHttpError';
    this.statusCode = statusCode;
    this.payload = { error: message, ...extra };
  }
}

export interface ObjGeometryStats {
  vertices: number;
  triangles: number;
  objects: number;
  materials: string[];
  mtllibs: string[];
}

export function readObjStats(filePath: string): ObjGeometryStats | null {
  try {
    if (path.extname(filePath).toLowerCase() !== '.obj') return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    let vertices = 0;
    let triangles = 0;
    let objects = 0;
    const materials = new Set<string>();
    const mtllibs = new Set<string>();

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('v ')) {
        vertices += 1;
      } else if (trimmed.startsWith('f ')) {
        const verts = trimmed.split(/\s+/).length - 1;
        if (verts >= 3) triangles += verts - 2;
      } else if (trimmed.startsWith('o ') || trimmed.startsWith('g ')) {
        objects += 1;
      } else if (trimmed.startsWith('usemtl ')) {
        const mat = trimmed.slice(7).trim();
        if (mat) materials.add(mat);
      } else if (trimmed.startsWith('mtllib ')) {
        const lib = trimmed.slice(7).trim();
        if (lib) mtllibs.add(lib);
      }
    }

    return {
      vertices,
      triangles,
      objects,
      materials: Array.from(materials).sort((a, b) => a.localeCompare(b)),
      mtllibs: Array.from(mtllibs).sort((a, b) => a.localeCompare(b)),
    };
  } catch {
    return null;
  }
}

interface BackupManifest {
  version: 1;
  backupId: string;
  gameDir: string;
  key: string;
  targetRel: string;
  repoRel: string;
  existedBefore: boolean;
  previousLedgerEntry: Record<string, unknown> | null;
  previousProvenanceEntry: ProvenanceEntry | null;
  integrationNoteId: string | null;
  integrationNoteText: string | null;
  createdAt: string;
}

function getProjectBackupDir(gameDir: string): string {
  const hash = crypto.createHash('sha1').update(path.resolve(gameDir)).digest('hex').slice(0, 16);
  return path.join(getAssetCacheRoot(), 'asset-backups', hash);
}

function pruneOldBackups(projectBackupDir: string): void {
  try {
    if (!fs.existsSync(projectBackupDir)) return;
    const dirs = fs
      .readdirSync(projectBackupDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const full = path.join(projectBackupDir, d.name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          mtime = 0;
        }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const stale of dirs.slice(MAX_BACKUPS_PER_PROJECT)) {
      try {
        fs.rmSync(stale.full, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  } catch {
    // non-fatal
  }
}

function resolveGitUserName(gameDir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', gameDir, 'config', 'user.name'], {
      timeout: 1500,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function normalizeReplaceTargetRel(ctx: ResolvedStudioContext, raw: string): string {
  let cleaned = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');

  const configuredAssetsRel = path
    .relative(ctx.gameDir, ctx.assetsDir)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

  if (configuredAssetsRel && configuredAssetsRel !== '.') {
    const prefixLower = `${configuredAssetsRel.toLowerCase()}/`;
    if (cleaned.toLowerCase().startsWith(prefixLower)) {
      cleaned = cleaned.slice(prefixLower.length);
    }
  }
  if (cleaned.toLowerCase().startsWith('assets/')) {
    cleaned = cleaned.slice('assets/'.length);
  }

  if (
    !cleaned ||
    cleaned.includes('\0') ||
    cleaned.includes('..') ||
    cleaned.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    throw new AssetReplaceHttpError(400, `Invalid target asset path: ${raw || '(empty)'}`);
  }

  const segments = cleaned.split('/');
  if (segments.some((s) => s.toLowerCase() === '_staging' || s.toLowerCase() === '_meshes')) {
    throw new AssetReplaceHttpError(403, `Cannot overwrite internal cache or staging path: ${cleaned}`);
  }
  if (cleaned.toLowerCase().endsWith('.meta')) {
    throw new AssetReplaceHttpError(403, 'Cannot overwrite Unity .meta sidecar files directly.');
  }
  return cleaned;
}

function resolveSafeTargetPath(ctx: ResolvedStudioContext, targetRel: string): string {
  fs.mkdirSync(ctx.assetsDir, { recursive: true });
  try {
    return resolveContainedPath(ctx.assetsDir, targetRel, {
      label: 'asset replace target',
      allowRoot: false,
      rejectSymlinkLeaf: true,
      statusCode: 403,
    });
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode || 403;
    throw new AssetReplaceHttpError(status, err instanceof Error ? err.message : 'Target path escapes assets directory.');
  }
}

function assertUnityReplaceAllowed(
  ctx: ResolvedStudioContext,
  targetPath: string,
  modality: AssetModality
): void {
  if (ctx.config.engine !== 'unity') return;
  if (modality === 'model') {
    throw new AssetReplaceHttpError(
      403,
      'In Unity projects, 3D models carry internal sub-asset references (Mesh, Material, Avatar, AnimationClip) in .meta files. Replace this model directly inside Unity Editor (or via Reveal in OS) to keep prefab and Animator links intact.',
      { code: 'unity_editor_managed', reason: 'unity-model' }
    );
  }
  if (modality === 'visual' && fs.existsSync(targetPath) && readUnitySpriteMode(targetPath) === 'multiple') {
    throw new AssetReplaceHttpError(
      403,
      'This texture uses Unity Multiple sprite mode (spriteMode: 2 in .meta). Replace or re-slice it directly inside Unity Editor to preserve sub-sprite references.',
      { code: 'unity_editor_managed', reason: 'unity-multiple-sprite' }
    );
  }
}

async function transcodeAudioBuffer(
  srcBuf: Buffer,
  srcExt: string,
  dstExt: string
): Promise<Buffer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-audio-convert-'));
  const srcPath = path.join(tmpDir, `input${srcExt}`);
  const dstPath = path.join(tmpDir, `output${dstExt}`);
  try {
    await fs.promises.writeFile(srcPath, srcBuf);
    const codecCandidates: string[][] =
      dstExt === '.ogg'
        ? [
            ['-c:a', 'libvorbis', '-q:a', '5'],
            ['-c:a', 'vorbis', '-strict', '-2', '-q:a', '4'],
            ['-c:a', 'libopus', '-b:a', '128k'],
            [],
          ]
        : dstExt === '.mp3'
          ? [['-c:a', 'libmp3lame', '-q:a', '2'], []]
          : dstExt === '.flac'
            ? [['-c:a', 'flac'], []]
            : dstExt === '.m4a'
              ? [['-c:a', 'aac', '-b:a', '192k'], []]
              : dstExt === '.wav'
                ? [['-c:a', 'pcm_s16le'], []]
                : [[]];

    let lastErr: unknown = null;
    for (const codecArgs of codecCandidates) {
      try {
        if (fs.existsSync(dstPath)) {
          fs.unlinkSync(dstPath);
        }
        const args: string[] = ['-y', '-v', 'error', '-i', srcPath, ...codecArgs, dstPath];
        await execFileAsync('ffmpeg', args, { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
        const out = await fs.promises.readFile(dstPath);
        if (out.length === 0) {
          throw new Error('ffmpeg produced an empty audio file');
        }
        return out;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'ffmpeg conversion failed'));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new AssetReplaceHttpError(
      422,
      `Failed to convert ${srcExt} to ${dstExt} via ffmpeg: ${detail}`,
      { code: 'audio_transcode_failed', sourceExt: srcExt, targetExt: dstExt }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeAtomicBinary(targetPath: string, buf: Buffer): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.mise_tmp_${process.pid}_${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new AssetReplaceHttpError(
        423,
        'Target file is currently locked by another process (for example, Unity Editor or Play Mode). Exit Play Mode or close the lock and try again.',
        { code: 'file_locked', osCode: code }
      );
    }
    throw err;
  }
}

interface AnalyzedReplacement {
  delta: AssetReplaceDelta;
  warnings: AssetReplaceRiskWarning[];
  recommendedIntegrationCheck: boolean;
}

function analyzeReplaceRisk(opts: {
  modality: AssetModality;
  targetExt: string;
  targetPath: string;
  incomingPath: string;
  existedBefore: boolean;
  existingItem?: AssetItem;
  prevEntry?: Record<string, unknown>;
  refs: string[];
}): AnalyzedReplacement {
  const { modality, targetExt, targetPath, incomingPath, existedBefore, existingItem, prevEntry, refs } = opts;
  const delta: AssetReplaceDelta = { modality };
  const warnings: AssetReplaceRiskWarning[] = [];
  let recommendedIntegrationCheck = false;
  const refsSummary =
    refs.length > 0
      ? ` Referenced in ${refs.slice(0, 4).join(', ')}${refs.length > 4 ? ` (+${refs.length - 4} more)` : ''}.`
      : '';

  if (modality === 'visual') {
    const prevDims = existedBefore ? readImageDimensions(targetPath) : null;
    const nextDims = readImageDimensions(incomingPath);
    if (prevDims) {
      delta.prevWidth = prevDims.width;
      delta.prevHeight = prevDims.height;
    }
    if (nextDims) {
      delta.nextWidth = nextDims.width;
      delta.nextHeight = nextDims.height;
    }
    const changed = Boolean(
      prevDims && nextDims && (prevDims.width !== nextDims.width || prevDims.height !== nextDims.height)
    );
    delta.dimensionsChanged = changed;
    if (changed && prevDims && nextDims) {
      recommendedIntegrationCheck = true;
      warnings.push({
        code: 'dimension-change',
        severity: 'high',
        title: `Dimensions change (${prevDims.width}×${prevDims.height} → ${nextDims.width}×${nextDims.height})`,
        detail: `Replacing with a differently sized image can break sprite sheet frame slicing, UV mapping, foot/pivot anchors, or colliders.${refsSummary}`,
      });
    }
  } else if (modality === 'model') {
    recommendedIntegrationCheck = true;
    if (targetExt === '.glb' || targetExt === '.gltf') {
      const prevGltf = existedBefore ? readGltfStats(targetPath) : null;
      const nextGltf = readGltfStats(incomingPath);
      if (prevGltf) {
        delta.prevTriangles = prevGltf.triangleCount;
        delta.prevNodes = prevGltf.nodeCount;
        delta.prevSkins = prevGltf.skinCount;
      }
      if (nextGltf) {
        delta.nextTriangles = nextGltf.triangleCount;
        delta.nextNodes = nextGltf.nodeCount;
        delta.nextSkins = nextGltf.skinCount;
      }
      if (prevGltf && nextGltf) {
        const nextSet = new Set(nextGltf.animations);
        const prevSet = new Set(prevGltf.animations);
        const removed = prevGltf.animations.filter((a) => !nextSet.has(a));
        const added = nextGltf.animations.filter((a) => !prevSet.has(a));
        if (removed.length > 0) delta.removedAnimations = removed;
        if (added.length > 0) delta.addedAnimations = added;

        if (removed.length > 0) {
          warnings.push({
            code: 'missing-animations',
            severity: 'high',
            title: `${removed.length} animation clip${removed.length === 1 ? '' : 's'} missing in new model`,
            detail: `Removed/renamed clips: ${removed.join(', ')}. Code or animation controllers referencing these names may break.${refsSummary}`,
          });
        }
        if (prevGltf.skinCount > 0 && nextGltf.skinCount === 0) {
          warnings.push({
            code: 'lost-rig',
            severity: 'high',
            title: 'Skeleton / rig removed',
            detail: `Previous model had ${prevGltf.skinCount} skin${prevGltf.skinCount === 1 ? '' : 's'}, but the replacement has none.`,
          });
        }
      }
      warnings.push({
        code: 'model-swap',
        severity: 'warn',
        title: '3D model swap may require integration checks',
        detail: `Replacing a 3D mesh${
          delta.prevTriangles !== undefined && delta.nextTriangles !== undefined
            ? ` (${delta.prevTriangles} → ${delta.nextTriangles} tris, ${delta.prevNodes ?? '?'} → ${delta.nextNodes ?? '?'} nodes)`
            : ''
        } can shift pivot, scale, materials, or collider bounds.${refsSummary}`,
      });
    } else if (targetExt === '.obj') {
      const prevObj = existedBefore ? readObjStats(targetPath) : null;
      const nextObj = readObjStats(incomingPath);
      if (prevObj) {
        delta.prevTriangles = prevObj.triangles;
        delta.prevNodes = prevObj.objects;
      }
      if (nextObj) {
        delta.nextTriangles = nextObj.triangles;
        delta.nextNodes = nextObj.objects;
      }
      if (prevObj && nextObj) {
        const nextMatSet = new Set(nextObj.materials);
        const prevMatSet = new Set(prevObj.materials);
        const removedMats = prevObj.materials.filter((m) => !nextMatSet.has(m));
        const addedMats = nextObj.materials.filter((m) => !prevMatSet.has(m));
        if (removedMats.length > 0) delta.removedMaterials = removedMats;
        if (addedMats.length > 0) delta.addedMaterials = addedMats;
        if (removedMats.length > 0) {
          warnings.push({
            code: 'missing-materials',
            severity: 'high',
            title: `${removedMats.length} .obj material slot${removedMats.length === 1 ? '' : 's'} missing`,
            detail: `Previously referenced usemtl material${removedMats.length === 1 ? '' : 's'} not found in replacement: ${removedMats.join(', ')}.${refsSummary}`,
          });
        }
      }
      warnings.push({
        code: 'model-swap',
        severity: 'warn',
        title: '3D model swap may require integration checks',
        detail: `Replacing a 3D .obj mesh${
          delta.prevTriangles !== undefined && delta.nextTriangles !== undefined
            ? ` (${delta.prevTriangles} → ${delta.nextTriangles} tris)`
            : ''
        } can shift pivot, scale, .mtl bindings, or collider bounds.${refsSummary}`,
      });
    } else {
      warnings.push({
        code: 'model-swap',
        severity: 'warn',
        title: '3D model swap may require integration checks',
        detail: `Replacing a ${targetExt} model can affect rig/skeleton bindings, animations, scale/pivot, materials, and colliders.${refsSummary}`,
      });
    }
  }

  if (existedBefore && existingItem?.git_changed && existingItem.git_status !== 'untracked') {
    warnings.push({
      code: 'uncommitted-git-changes',
      severity: 'warn',
      title: 'Target file has uncommitted git changes',
      detail: 'Overwriting will replace your uncommitted edits on disk (a local Undo backup will still be saved).',
    });
  }

  const hasActiveProposal = Boolean(prevEntry?.proposal) || Boolean(existingItem?.candidates && existingItem.candidates.length > 0);
  if (hasActiveProposal) {
    warnings.push({
      code: 'active-proposal',
      severity: 'warn',
      title: 'Active agent options will be dismissed',
      detail: 'Manually replacing this asset clears the active proposal/options queue for this target.',
    });
  }

  return { delta, warnings, recommendedIntegrationCheck };
}

function buildIntegrationCheckNote(opts: {
  repoRel: string;
  modality: AssetModality;
  delta: AssetReplaceDelta;
  refs: string[];
  engine?: string;
}): string {
  const { repoRel, modality, delta, refs, engine } = opts;
  const parts: string[] = [
    `Manual asset override: ${repoRel} was replaced directly by the developer and is human-approved (manual-provide). Do NOT regenerate, re-finish, or overwrite this file.`,
  ];

  if (modality === 'visual') {
    if (delta.dimensionsChanged && delta.prevWidth && delta.prevHeight && delta.nextWidth && delta.nextHeight) {
      parts.push(
        `Dimensions changed from ${delta.prevWidth}x${delta.prevHeight} to ${delta.nextWidth}x${delta.nextHeight}. Verify sprite sheet frame slicing, pivots/foot anchors, UI layout, and colliders.`
      );
    } else {
      parts.push('Verify in-game visual integration, UV/sprite alignment, pivots, and scaling.');
    }
  } else if (modality === 'model') {
    const statBits: string[] = [];
    if (delta.prevTriangles !== undefined && delta.nextTriangles !== undefined) {
      statBits.push(`${delta.prevTriangles} -> ${delta.nextTriangles} tris`);
    }
    if (delta.prevNodes !== undefined && delta.nextNodes !== undefined) {
      statBits.push(`${delta.prevNodes} -> ${delta.nextNodes} nodes`);
    }
    if (delta.prevSkins !== undefined && delta.nextSkins !== undefined && delta.prevSkins !== delta.nextSkins) {
      statBits.push(`skins ${delta.prevSkins} -> ${delta.nextSkins}`);
    }
    if (statBits.length > 0) {
      parts.push(`3D model changed (${statBits.join(', ')}).`);
    }
    if (delta.removedAnimations?.length) {
      parts.push(`Missing/renamed animation clips: ${delta.removedAnimations.join(', ')}.`);
    }
    if (delta.addedAnimations?.length) {
      parts.push(`New animation clips: ${delta.addedAnimations.join(', ')}.`);
    }
    if (delta.removedMaterials?.length) {
      parts.push(`Missing .obj material slots: ${delta.removedMaterials.join(', ')}.`);
    }
    parts.push('Verify animation clip bindings, rig/bones, scale/pivot, materials, and colliders.');
  } else {
    parts.push('Verify audio playback gain, looping/triggers, and mix levels in-game.');
  }

  if (engine === 'unity') {
    parts.push('Sibling .meta GUID was preserved in place; verify Unity import settings and references.');
  } else if (engine === 'godot') {
    parts.push('Sibling .import/.uid sidecars were preserved in place; verify Godot re-import settings and references.');
  }
  if (refs.length > 0) {
    parts.push(`Referencing files: ${refs.join(', ')}.`);
  }
  return parts.join(' ');
}

const REF_SCAN_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'target',
  'bin',
  'obj',
  '.vite',
  '__pycache__',
  'Library',
  'Temp',
  'Logs',
  'Builds',
  '.godot',
  '_staging',
  '_meshes',
]);
const REF_SCAN_EXTS = new Set([
  '.json', '.ron', '.toml', '.yaml', '.yml',
  '.ts', '.tsx', '.js', '.mjs', '.cs', '.rs', '.gd', '.tscn', '.tres', '.unity', '.prefab', '.asset',
]);

function findAssetReferences(ctx: ResolvedStudioContext, targetRel: string, repoRel: string, existingRefs: string[]): string[] {
  const found = new Set<string>(existingRefs);
  const needles = new Set<string>([
    targetRel,
    repoRel,
    `assets/${targetRel}`,
  ].filter(Boolean));
  const baseName = path.basename(targetRel);
  const realGameDir = fs.existsSync(ctx.gameDir) ? fs.realpathSync(ctx.gameDir) : path.resolve(ctx.gameDir);

  const scanDirs = [ctx.dataDir, path.join(realGameDir, 'src'), path.join(realGameDir, 'crates'), path.join(realGameDir, 'Assets', 'Scripts')];
  let filesScanned = 0;

  const walk = (dir: string, depth: number) => {
    if (depth > 5 || filesScanned >= 400 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (filesScanned >= 400) break;
      if (ent.name.startsWith('.') && ent.name !== '.mise-maker') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (REF_SCAN_SKIP_DIRS.has(ent.name)) continue;
        walk(full, depth + 1);
      } else if (ent.isFile() && REF_SCAN_EXTS.has(path.extname(ent.name).toLowerCase())) {
        filesScanned += 1;
        try {
          const stat = fs.statSync(full);
          if (stat.size > 512 * 1024) continue;
          const text = fs.readFileSync(full, 'utf-8');
          let matched = false;
          for (const needle of needles) {
            if (text.includes(needle)) {
              matched = true;
              break;
            }
          }
          if (!matched && baseName.length >= 6 && text.includes(baseName)) {
            matched = true;
          }
          if (matched) {
            const rel = path.relative(realGameDir, fs.realpathSync(full)).replace(/\\/g, '/');
            if (!rel.startsWith('..')) found.add(rel);
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
  };

  for (const dir of scanDirs) {
    walk(dir, 0);
  }
  return Array.from(found).sort((a, b) => a.localeCompare(b)).slice(0, 12);
}

export async function replaceAssetFile(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: ReplaceAssetPayload
): Promise<ReplaceAssetResponse> {
  const targetRel = normalizeReplaceTargetRel(ctx, payload.targetRel);
  const targetExt = path.extname(targetRel).toLowerCase();
  const targetModality = classifyModality(targetExt);
  if (!targetModality) {
    throw new AssetReplaceHttpError(400, `Unsupported target asset extension: ${targetExt || '(none)'}`);
  }

  const rawFileName = path.basename(String(payload.fileName || '').trim());
  const sourceExt = path.extname(rawFileName).toLowerCase();
  const sourceModality = classifyModality(sourceExt);
  if (!rawFileName || !sourceModality) {
    throw new AssetReplaceHttpError(400, `Unsupported replacement file type: ${rawFileName || '(empty)'}`);
  }
  if (sourceModality !== targetModality) {
    throw new AssetReplaceHttpError(
      400,
      `Cannot replace ${targetModality} asset (${targetExt}) with a ${sourceModality} file (${sourceExt}).`,
      { code: 'modality_mismatch', sourceModality, targetModality, sourceExt, targetExt }
    );
  }

  const targetPath = resolveSafeTargetPath(ctx, targetRel);
  assertUnityReplaceAllowed(ctx, targetPath, targetModality);

  const rawB64 = String(payload.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!rawB64) {
    throw new AssetReplaceHttpError(400, 'Empty file payload.');
  }
  const uploadedBuf = Buffer.from(rawB64, 'base64');
  if (uploadedBuf.length === 0 || uploadedBuf.length > MAX_REPLACE_BYTES) {
    throw new AssetReplaceHttpError(400, 'Replacement file size out of bounds (max 50 MB).');
  }

  // Handle same-modality extension differences
  let finalBuf: Buffer = uploadedBuf;
  let convertedFrom: string | undefined;
  if (sourceExt !== targetExt) {
    const canConvertAudio = targetModality === 'audio' && getSystemCapabilities().hasFfmpeg;
    if (canConvertAudio && payload.convertIfNeeded !== false) {
      finalBuf = await transcodeAudioBuffer(uploadedBuf, sourceExt, targetExt);
      convertedFrom = sourceExt;
    } else {
      throw new AssetReplaceHttpError(
        409,
        `Extension mismatch: target expects ${targetExt} but received ${sourceExt}.${
          targetModality === 'audio' && !getSystemCapabilities().hasFfmpeg
            ? ' Install ffmpeg to auto-convert audio formats, or import as a new file.'
            : ' Export matching format or import as a new file instead.'
        }`,
        {
          code: 'extension_mismatch',
          sourceExt,
          targetExt,
          modality: targetModality,
          canConvertWithFfmpeg: targetModality === 'audio' && getSystemCapabilities().hasFfmpeg,
        }
      );
    }
  }

  const key = payload.key?.trim() || `assets/${targetRel}`;
  const realGameDir = fs.existsSync(ctx.gameDir) ? fs.realpathSync(ctx.gameDir) : path.resolve(ctx.gameDir);
  const repoRel = path.relative(realGameDir, targetPath).replace(/\\/g, '/');
  const existedBefore = fs.existsSync(targetPath);

  if (cache.items.length === 0) {
    await rescanAssets(ctx, cache);
  }
  const existingItem = cache.items.find((i) => i.key === key || i.rel === targetRel);
  const preLedger = readLedgerSync(ctx.ledgerPath);
  const prevEntry = preLedger.assets[key] as Record<string, unknown> | undefined;
  const refs = findAssetReferences(ctx, targetRel, repoRel, existingItem?.refs || []);

  // Inspect incoming bytes via temp file before committing anything to disk
  const inspectTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-replace-inspect-'));
  const incomingTmpPath = path.join(inspectTmpDir, `incoming${targetExt}`);
  let analysis: AnalyzedReplacement;
  try {
    fs.writeFileSync(incomingTmpPath, finalBuf);
    analysis = analyzeReplaceRisk({
      modality: targetModality,
      targetExt,
      targetPath,
      incomingPath: incomingTmpPath,
      existedBefore,
      existingItem,
      prevEntry,
      refs,
    });
  } finally {
    fs.rmSync(inspectTmpDir, { recursive: true, force: true });
  }

  // Pause before writing if potentially destructive risks exist and user hasn't confirmed yet
  if (analysis.warnings.length > 0 && payload.confirmDestructive !== true) {
    return {
      ok: false,
      requiresConfirmation: true,
      key,
      targetRel,
      repoRel,
      modality: targetModality,
      warnings: analysis.warnings,
      delta: analysis.delta,
      refs,
      recommendedIntegrationCheck: analysis.recommendedIntegrationCheck,
      ...(convertedFrom ? { convertedFrom } : {}),
    };
  }

  // Snapshot backup in ~/.cache/mise-maker/asset-backups/<projectHash>/<backupId>
  const backupId = `bk_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const projectBackupDir = getProjectBackupDir(ctx.gameDir);
  const backupDir = path.join(projectBackupDir, backupId);
  ensurePrivateDir(backupDir);

  const prevProvDoc = readProvenancePayload(ctx);
  const prevProvEntry = prevProvDoc.assets[targetRel] || null;

  if (existedBefore) {
    fs.copyFileSync(targetPath, path.join(backupDir, 'previous.bin'));
  }

  // Atomic in-place write (preserves path & sibling Unity .meta GUID)
  writeAtomicBinary(targetPath, finalBuf);

  // Update provenance.json & CREDITS.md
  const defaultAuthor = resolveGitUserName(ctx.gameDir) || 'Studio User';
  const provInput: Partial<ProvenanceEntry> = {
    source_type: payload.provenance?.source_type || 'hand-authored',
    license: payload.provenance?.license || 'Studio-Authored',
    author: payload.provenance?.author || defaultAuthor,
    pack_name: payload.provenance?.pack_name ?? 'Manual Override',
    source_url: payload.provenance?.source_url ?? '',
    attribution_required: payload.provenance?.attribution_required ?? false,
    ...(convertedFrom ? { finish_mode: `manual-override (converted ${convertedFrom} -> ${targetExt})` } : {}),
    ingested_at: new Date().toISOString(),
  };
  upsertAssetProvenance(ctx, targetRel, provInput);

  // Update asset ledger entry (default approved + manual-provide so agent never overwrites it)
  const approve = payload.approve !== false;
  const now = new Date().toISOString();
  // Persist ledger update and optional Integration Check note atomically under lock
  const integrationPrompt = buildIntegrationCheckNote({
    repoRel,
    modality: targetModality,
    delta: analysis.delta,
    refs,
    engine: ctx.config.engine,
  });
  const queueMode = payload.queueIntegrationCheck || 'auto';
  const shouldQueueIntegration =
    queueMode === 'always' || (queueMode === 'auto' && analysis.recommendedIntegrationCheck);

  const integrationNoteRef: { value: GeneralFeedbackNote | null } = { value: null };
  await withKeyedLock(canonicalPath(ctx.ledgerPath), () => {
    const lockedLedger = readLedgerSync(ctx.ledgerPath);
    const nextEntry = (lockedLedger.assets[key]
      ? structuredClone(lockedLedger.assets[key])
      : {
          sha256: '',
          modality: targetModality,
          status: 'unreviewed',
          tags: [],
          note: '',
          target_tier: '',
          winner_candidate: null,
          previous_notes: [],
        }) as Record<string, unknown>;

    delete nextEntry.proposal;
    nextEntry.winner_candidate = null;
    nextEntry.target_tier = 'manual-provide';
    if (approve) {
      nextEntry.status = 'approved';
      delete nextEntry.agent_fix;
    } else {
      nextEntry.status = 're-review';
    }
    // Clear old sha256 so rescanAssets records fresh digest without flipping approved -> re-review
    nextEntry.sha256 = '';
    nextEntry.updated_at = now;
    lockedLedger.assets[key] = nextEntry;
    writeLedgerAtomic(ctx.ledgerPath, lockedLedger);

    if (shouldQueueIntegration) {
      const added = upsertGeneralNote(ctx, cache, {
        scope: 'game',
        category: 'Integration',
        note: integrationPrompt,
        status: 'open',
      });
      integrationNoteRef.value = added.note;
    }
  });
  const integrationNote = integrationNoteRef.value;

  // Persist backup manifest
  const manifest: BackupManifest = {
    version: 1,
    backupId,
    gameDir: path.resolve(ctx.gameDir),
    key,
    targetRel,
    repoRel,
    existedBefore,
    previousLedgerEntry: prevEntry ? (structuredClone(prevEntry) as Record<string, unknown>) : null,
    previousProvenanceEntry: prevProvEntry ? structuredClone(prevProvEntry) : null,
    integrationNoteId: integrationNote?.id || null,
    integrationNoteText: integrationNote?.note || null,
    createdAt: now,
  };
  writeJsonAtomic(path.join(backupDir, 'manifest.json'), manifest, { dirMode: 0o700 });
  pruneOldBackups(projectBackupDir);

  const scanned = await rescanAssets(ctx, cache);
  const item = scanned.items.find((i) => i.key === key || i.rel === targetRel) || null;
  const unityReimportHint = ctx.config.engine === 'unity' && hasUnityProjectLockfile(ctx.gameDir);

  return {
    ok: true,
    requiresConfirmation: false,
    key,
    targetRel,
    repoRel,
    backupId,
    approved: approve,
    ...(convertedFrom ? { convertedFrom } : {}),
    provenanceUpdated: true,
    ...(unityReimportHint ? { unityReimportHint: true } : {}),
    delta: analysis.delta,
    integrationNote,
    suggestedIntegrationPrompt: shouldQueueIntegration ? null : integrationPrompt,
    item,
    ledger: scanned.ledger,
    items: scanned.items,
  };
}

export async function undoReplaceAssetFile(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: { backupId: string }
): Promise<UndoReplaceAssetResponse> {
  const backupId = String(payload.backupId || '').trim();
  if (!VALID_BACKUP_ID_RE.test(backupId)) {
    throw new AssetReplaceHttpError(400, 'Invalid backupId.');
  }

  const projectBackupDir = getProjectBackupDir(ctx.gameDir);
  const backupDir = path.join(projectBackupDir, backupId);
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new AssetReplaceHttpError(404, 'Backup snapshot not found or already restored.');
  }

  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as BackupManifest;
  } catch (err) {
    throw new AssetReplaceHttpError(
      500,
      `Backup manifest is corrupt and cannot be restored: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!manifest || typeof manifest !== 'object' || typeof manifest.gameDir !== 'string') {
    throw new AssetReplaceHttpError(500, 'Backup manifest is malformed.');
  }
  if (path.resolve(manifest.gameDir) !== path.resolve(ctx.gameDir)) {
    throw new AssetReplaceHttpError(403, 'Backup does not belong to the active project.');
  }

  const targetRel = normalizeReplaceTargetRel(ctx, manifest.targetRel);
  const targetPath = resolveSafeTargetPath(ctx, targetRel);

  // Restore binary (or remove newly created file)
  if (manifest.existedBefore) {
    const prevBinPath = path.join(backupDir, 'previous.bin');
    if (!fs.existsSync(prevBinPath)) {
      throw new AssetReplaceHttpError(404, 'Backup binary is missing.');
    }
    writeAtomicBinary(targetPath, fs.readFileSync(prevBinPath));
  } else if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }

  // Restore provenance.json (+ rebuild CREDITS.md)
  restoreAssetProvenance(ctx, targetRel, manifest.previousProvenanceEntry);

  // Restore ledger entry & remove unmodified auto-queued integration note
  let removedIntegrationNoteId: string | null = null;
  await withKeyedLock(canonicalPath(ctx.ledgerPath), () => {
    const ledger = readLedgerSync(ctx.ledgerPath);
    if (manifest.previousLedgerEntry) {
      ledger.assets[manifest.key] = structuredClone(manifest.previousLedgerEntry);
    } else {
      delete ledger.assets[manifest.key];
    }

    if (manifest.integrationNoteId && Array.isArray(ledger.general_notes)) {
      const idx = ledger.general_notes.findIndex(
        (n) =>
          n.id === manifest.integrationNoteId &&
          n.status === 'open' &&
          (!manifest.integrationNoteText || n.note === manifest.integrationNoteText)
      );
      if (idx >= 0) {
        ledger.general_notes.splice(idx, 1);
        removedIntegrationNoteId = manifest.integrationNoteId;
      }
    }
    writeLedgerAtomic(ctx.ledgerPath, ledger);
  });

  // Clean up consumed backup
  try {
    fs.rmSync(backupDir, { recursive: true, force: true });
  } catch {
    // non-fatal
  }

  const scanned = await rescanAssets(ctx, cache);
  return {
    ok: true,
    key: manifest.key,
    targetRel,
    repoRel: manifest.repoRel,
    removedIntegrationNoteId,
    ledger: scanned.ledger,
    items: scanned.items,
  };
}
