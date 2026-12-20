import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentFixMetadata,
  AssetGitStatus,
  AssetItem,
  AssetModality,
  AssetProposal,
  AssetProposalOption,
  LocalLibraryAssetEntry,
  LocalLibraryInventory,
  PreviousNote,
  ProvenanceEntry,
  ReviewLedger,
  ReviewReply,
  ReviewStatus,
  StagingCandidate,
} from '../src/shared/types.ts';
import { writeJsonAtomic } from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveSafeFile } from './files.ts';
import { readLedgerSync, writeLedgerAtomic } from './ledger.ts';
import { readGltfStats } from './perf.ts';

const VISUAL_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const AUDIO_EXTS = new Set(['.wav', '.ogg', '.mp3', '.flac', '.m4a']);
const MODEL_EXTS = new Set(['.glb', '.gltf', '.fbx', '.obj']);
const LICENSE_FILE_RE = /^(license|licence|readme|credits|attribution)(\.(txt|md))?$/i;
const SKIP_DIRS_LOWER = new Set([
  '.git',
  'node_modules',
  'target',
  '_staging',
  '_meshes',
  '.godot',
  'dist',
  '__pycache__',
  'library',
  'temp',
  'logs',
  'usersettings',
  'builds',
  'obj',
]);

export function classifyModality(ext: string): AssetModality | null {
  const lower = ext.toLowerCase();
  if (VISUAL_EXTS.has(lower)) return 'visual';
  if (AUDIO_EXTS.has(lower)) return 'audio';
  if (MODEL_EXTS.has(lower)) return 'model';
  return null;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/**
 * Pure-Node lightweight header reader for PNG, JPEG, and WebP dimensions.
 */
export function readImageDimensions(filePath: string): { width: number; height: number } | null {
  let fd: number | null = null;
  try {
    const ext = path.extname(filePath).toLowerCase();
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead < 24) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20 (BE)
    if (
      ext === '.png' ||
      (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    ) {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }

    // WebP: RIFF....WEBP
    if (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      const chunk = buf.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8 ' && bytesRead >= 30) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      } else if (chunk === 'VP8L' && bytesRead >= 25) {
        const bits = buf.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        if (width > 0 && height > 0) return { width, height };
      } else if (chunk === 'VP8X' && bytesRead >= 30) {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        if (width > 0 && height > 0) return { width, height };
      }
      return null;
    }

    // JPEG: FF D8 ... SOF0..SOF2
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 8 < bytesRead) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        const marker = buf[offset + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const len = buf.readUInt16BE(offset + 2);
        if (len < 2) break;
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          const height = buf.readUInt16BE(offset + 5);
          const width = buf.readUInt16BE(offset + 7);
          if (width > 0 && height > 0) return { width, height };
          return null;
        }
        offset += 2 + len;
      }
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return null;
}

/**
 * Pure-Node RIFF/WAV header + PCM amplitude scanner.
 */
export function readWavMetadata(
  filePath: string
): { duration_sec: number; sample_rate: number; channels: number; bits_per_sample: number; peak_db: number } | null {
  try {
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.wav') return null;
    const buf = fs.readFileSync(filePath);
    if (buf.length < 44) return null;
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
      return null;
    }
    let offset = 12;
    let audioFormat = 1;
    let channels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataSize = 0;

    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const bodyStart = offset + 8;
      if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
        audioFormat = buf.readUInt16LE(bodyStart);
        channels = buf.readUInt16LE(bodyStart + 2);
        sampleRate = buf.readUInt32LE(bodyStart + 4);
        bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      } else if (chunkId === 'data') {
        dataOffset = bodyStart;
        dataSize = Math.min(chunkSize, buf.length - bodyStart);
        break;
      }
      offset = bodyStart + chunkSize + (chunkSize % 2);
    }

    if (channels <= 0 || sampleRate <= 0 || bitsPerSample <= 0 || dataOffset < 0 || dataSize <= 0) {
      return null;
    }

    const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
    const totalSamples = Math.floor(dataSize / bytesPerSample);
    const durationSec = totalSamples / (sampleRate * channels);

    // Measure peak amplitude (sample stride keeps huge WAVs fast)
    let peak = 0;
    const stepSamples = Math.max(1, Math.floor(totalSamples / 200000));
    if (audioFormat === 1 && bitsPerSample === 16) {
      for (let i = 0; i < totalSamples; i += stepSamples) {
        const s = Math.abs(buf.readInt16LE(dataOffset + i * 2)) / 32768;
        if (s > peak) peak = s;
      }
    } else if (audioFormat === 1 && bitsPerSample === 8) {
      for (let i = 0; i < totalSamples; i += stepSamples) {
        const s = Math.abs(buf[dataOffset + i] - 128) / 128;
        if (s > peak) peak = s;
      }
    } else if (audioFormat === 1 && bitsPerSample === 24) {
      for (let i = 0; i < totalSamples; i += stepSamples) {
        const o = dataOffset + i * 3;
        let v = buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16);
        if (v & 0x800000) v |= 0xff000000;
        const s = Math.abs(v) / 8388608;
        if (s > peak) peak = s;
      }
    } else if (audioFormat === 3 && bitsPerSample === 32) {
      for (let i = 0; i < totalSamples; i += stepSamples) {
        const s = Math.abs(buf.readFloatLE(dataOffset + i * 4));
        if (s > peak) peak = s;
      }
    }

    const peakDb = peak > 1e-6 ? Number((20 * Math.log10(peak)).toFixed(1)) : -96;
    return {
      duration_sec: Number(durationSec.toFixed(3)),
      sample_rate: sampleRate,
      channels,
      bits_per_sample: bitsPerSample,
      peak_db: peakDb,
    };
  } catch {
    return null;
  }
}

function globToRegExp(glob: string): RegExp {
  // Collapse redundant wildcards (`**/**/` -> `**/`, `**` runs -> `**`, `*` runs -> `*`) to eliminate ReDoS backtracking.
  const collapsed = glob
    .replace(/\*+/g, (m) => (m.length >= 2 ? '**' : '*'))
    .replace(/(?:\*\*\/)+/g, '**/');
  // Limit wildcard groups; beyond 12 wildcards fall back to an exact-safe literal match via RegExp.
  let out = '^';
  let wildcards = 0;
  for (let i = 0; i < collapsed.length; i++) {
    const ch = collapsed[i];
    if (ch === '*') {
      wildcards += 1;
      if (wildcards > 12) {
        out += '.*';
        break;
      }
      if (collapsed[i + 1] === '*') {
        if (collapsed[i + 2] === '/') {
          out += '(?:[^/]+/)*';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out, 'i');
}

interface CompiledIgnorePattern {
  hasSlash: boolean;
  dirPrefix: string | null;
  regex: RegExp;
}

function compileIgnorePatterns(patterns?: string[]): CompiledIgnorePattern[] {
  if (!Array.isArray(patterns) || patterns.length === 0) return [];
  const compiled: CompiledIgnorePattern[] = [];
  for (const raw of patterns) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw
      .trim()
      .replace(/\\/g, '/')
      .replace(/^(?:\.\/)+/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
    if (!cleaned) continue;
    const hasSlash = cleaned.includes('/');
    const hasWildcard = cleaned.includes('*') || cleaned.includes('?');
    compiled.push({
      hasSlash,
      dirPrefix: !hasWildcard ? cleaned.toLowerCase() : null,
      regex: globToRegExp(cleaned),
    });
  }
  return compiled;
}

export function matchesAssetIgnore(
  relPosixPath: string,
  patterns?: string[],
  isDir = false
): boolean {
  const compiled = compileIgnorePatterns(patterns);
  return matchesCompiledIgnore(relPosixPath, compiled, isDir);
}

function matchesCompiledIgnore(
  relPosixPath: string,
  compiled: CompiledIgnorePattern[],
  isDir = false
): boolean {
  if (compiled.length === 0) return false;
  const norm = relPosixPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!norm) return false;
  const lower = norm.toLowerCase();
  const segments = norm.split('/');

  for (const pat of compiled) {
    if (pat.dirPrefix) {
      if (!pat.hasSlash) {
        if (segments.some((seg) => seg.toLowerCase() === pat.dirPrefix)) return true;
      } else if (lower === pat.dirPrefix || lower.startsWith(`${pat.dirPrefix}/`)) {
        return true;
      }
    }
    if (pat.regex.test(norm)) return true;
    if (isDir && pat.regex.test(`${norm}/__probe__`)) return true;
    if (!pat.hasSlash && segments.some((seg) => pat.regex.test(seg))) return true;
  }
  return false;
}

function countIgnoredMediaFiles(dirPath: string, depth: number, cap = 5000): number {
  let count = 0;
  const walk = (cur: string, d: number) => {
    if (d > 8 || count >= cap) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (count >= cap) return;
      if (ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS_LOWER.has(ent.name.toLowerCase())) continue;
        walk(path.join(cur, ent.name), d + 1);
      } else if (ent.isFile()) {
        if (classifyModality(path.extname(ent.name))) {
          count += 1;
        }
      }
    }
  };
  walk(dirPath, depth);
  return count;
}

function collectFiles(
  rootDir: string,
  ignorePatterns?: string[],
  maxFiles = 5000,
  skipAbsDirs?: Set<string>
): { files: string[]; ignoredCount: number } {
  const results: string[] = [];
  let ignoredCount = 0;
  if (!fs.existsSync(rootDir)) return { files: results, ignoredCount };
  const compiled = compileIgnorePatterns(ignorePatterns);
  const walk = (cur: string, depth: number) => {
    if (depth > 8 || results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) return;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        if (SKIP_DIRS_LOWER.has(ent.name.toLowerCase())) continue;
        if (skipAbsDirs && skipAbsDirs.has(path.resolve(full))) continue;
        if (matchesCompiledIgnore(rel, compiled, true)) {
          ignoredCount += countIgnoredMediaFiles(full, depth + 1);
          continue;
        }
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (matchesCompiledIgnore(rel, compiled, false)) {
          if (classifyModality(path.extname(ent.name))) {
            ignoredCount += 1;
          }
          continue;
        }
        results.push(full);
      }
    }
  };
  walk(rootDir, 0);
  results.sort();
  return { files: results, ignoredCount };
}

export function readUnitySpriteMode(fullPath: string): 'single' | 'multiple' | null {
  try {
    const metaPath = `${fullPath}.meta`;
    if (!fs.existsSync(metaPath)) return null;
    const raw = fs.readFileSync(metaPath, 'utf-8');
    const m = raw.match(/^\s*spriteMode:\s*(\d+)\s*$/m);
    if (!m) return null;
    if (m[1] === '2') return 'multiple';
    if (m[1] === '1') return 'single';
    return null;
  } catch {
    return null;
  }
}

export function readAssetFileMeta(fullPath: string, modality: AssetModality): Record<string, unknown> {
  const ext = path.extname(fullPath).toLowerCase();
  const stat = fs.statSync(fullPath);
  const meta: Record<string, unknown> = {
    size_bytes: stat.size,
    ext: ext.slice(1),
    scanner: 'node-builtin',
  };
  if (modality === 'visual') {
    const dims = readImageDimensions(fullPath);
    if (dims) {
      meta.width = dims.width;
      meta.height = dims.height;
    }
    const unitySpriteMode = readUnitySpriteMode(fullPath);
    if (unitySpriteMode) {
      meta.unity_sprite_mode = unitySpriteMode;
    }
  } else if (modality === 'audio') {
    const wav = readWavMetadata(fullPath);
    if (wav) {
      meta.duration_sec = wav.duration_sec;
      meta.sample_rate = wav.sample_rate;
      meta.channels = wav.channels;
      meta.bits_per_sample = wav.bits_per_sample;
      meta.peak_db = wav.peak_db;
    }
  } else if (modality === 'model') {
    const stats = readGltfStats(fullPath);
    if (stats) {
      meta.triangles = stats.triangleCount;
      meta.nodes = stats.nodeCount;
      meta.meshes = stats.meshCount;
      if (stats.skinCount > 0) meta.skins = stats.skinCount;
      if (stats.animations.length > 0) meta.animations = stats.animations;
    }
    const bbCandidate = fullPath.replace(/\.(glb|gltf)$/i, '.bbmodel');
    meta.has_bbmodel = /\.(glb|gltf)$/i.test(fullPath) && fs.existsSync(bbCandidate);
  }
  return meta;
}

function parseAssetProposal(raw: unknown): AssetProposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.options) || obj.options.length === 0) return null;
  const options: AssetProposalOption[] = [];
  for (const entry of obj.options) {
    if (!entry || typeof entry !== 'object') continue;
    const o = entry as Record<string, unknown>;
    const candidateRel = typeof o.candidateRel === 'string' ? o.candidateRel.trim() : '';
    if (!candidateRel) continue;
    const label =
      typeof o.label === 'string' && o.label.trim()
        ? o.label.trim()
        : path.basename(candidateRel, path.extname(candidateRel));
    options.push({
      candidateRel,
      label,
      ...(typeof o.note === 'string' && o.note.trim() ? { note: o.note.trim() } : {}),
      ...(typeof o.source === 'string' && o.source.trim() ? { source: o.source.trim() } : {}),
      ...(o.provenance && typeof o.provenance === 'object'
        ? { provenance: o.provenance as ProvenanceEntry }
        : {}),
    });
  }
  if (options.length === 0) return null;
  return {
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    proposed_at: typeof obj.proposed_at === 'string' ? obj.proposed_at : '',
    options,
  };
}

function resolveProposalCandidates(
  ctx: ResolvedStudioContext,
  proposal: AssetProposal | null,
  stemCandidates?: StagingCandidate[]
): StagingCandidate[] {
  const merged: StagingCandidate[] = [];
  const seen = new Set<string>();

  if (proposal) {
    for (const opt of proposal.options) {
      const cleanRel = opt.candidateRel.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!cleanRel || seen.has(cleanRel)) continue;
      let fullPath: string;
      try {
        fullPath = resolveSafeFile(ctx, 'staging', cleanRel);
      } catch {
        continue;
      }
      const ext = path.extname(fullPath).toLowerCase();
      const mod = classifyModality(ext);
      if (!mod) continue;
      seen.add(cleanRel);
      merged.push({
        key: `staging:${cleanRel}`,
        slot: 'staging',
        rel: cleanRel,
        label: opt.label,
        ...(opt.note ? { note: opt.note } : {}),
        ...(opt.source ? { source: opt.source } : {}),
        ...(opt.provenance ? { provenance: opt.provenance } : {}),
        meta: readAssetFileMeta(fullPath, mod),
      });
    }
  }

  if (stemCandidates) {
    for (const cand of stemCandidates) {
      if (seen.has(cand.rel)) continue;
      seen.add(cand.rel);
      merged.push(cand);
    }
  }

  return merged;
}

function scanStagingCandidates(stagingDir: string | null): Map<string, StagingCandidate[]> {
  const byStem = new Map<string, StagingCandidate[]>();
  if (!stagingDir || !fs.existsSync(stagingDir)) return byStem;
  const { files } = collectFiles(stagingDir, undefined, 1000);
  for (const full of files) {
    const ext = path.extname(full).toLowerCase();
    const modality = classifyModality(ext);
    if (!modality) continue;
    const rel = path.relative(stagingDir, full).replace(/\\/g, '/');
    const base = path.basename(full, ext);
    // Group candidates like `sword_v1`, `sword_seed1`, `sword__c1` under base stem `sword`
    const stem = base.replace(/(_seed\d+|_c\d+|_v\d+|_\d+)$/i, '') || base;
    const list = byStem.get(stem) || [];
    list.push({
      key: `staging:${rel}`,
      slot: 'staging',
      rel,
      label: base,
      meta: readAssetFileMeta(full, modality),
    });
    byStem.set(stem, list);
  }
  return byStem;
}

export function normalizeAssetGroup(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
  return cleaned || null;
}

function collectGitAssetChanges(ctx: ResolvedStudioContext): Map<string, AssetGitStatus> {
  const result = new Map<string, AssetGitStatus>();
  if (!fs.existsSync(ctx.assetsDir)) return result;
  try {
    const realAssets = fs.realpathSync(ctx.assetsDir);
    const topRaw = execFileSync('git', ['-C', realAssets, 'rev-parse', '--show-toplevel'], {
      timeout: 1500,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!topRaw) return result;
    const realTop = fs.realpathSync(topRaw);
    const relAssets = path.relative(realTop, realAssets).split(path.sep).join('/');
    if (relAssets.startsWith('..')) return result;
    const pathspec = relAssets && relAssets !== '.' ? relAssets : '.';
    const rawStatus = execFileSync('git', ['-C', realTop, 'status', '--porcelain', '-z', '-uall', '--', pathspec], {
      timeout: 2000,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const tokens = rawStatus.split('\0');
    const prefix = relAssets && relAssets !== '.' ? `${relAssets}/` : '';
    let stagingRelPrefix = '';
    if (ctx.stagingDir) {
      const relStaging = path.relative(ctx.assetsDir, ctx.stagingDir).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (relStaging && !relStaging.startsWith('..')) {
        stagingRelPrefix = `${relStaging.toLowerCase()}/`;
      }
    }
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const rawPath = entry.slice(3).replace(/\\/g, '/');
      if (xy[0] === 'R' || xy[0] === 'C') {
        i++; // skip old path token in -z rename/copy output
      }
      if (xy[0] === 'D' || xy[1] === 'D') continue;
      const rel = prefix && rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : prefix ? '' : rawPath;
      if (!rel || /(?:^|\/)_staging\//i.test(rel) || (stagingRelPrefix && rel.toLowerCase().startsWith(stagingRelPrefix))) continue;
      let status: AssetGitStatus = 'modified';
      if (xy === '??') status = 'untracked';
      else if (xy[0] === 'A' || xy[1] === 'A') status = 'added';
      else if (xy[0] === 'R' || xy[1] === 'R') status = 'renamed';
      result.set(`assets/${rel}`, status);
    }
  } catch {
    // Not a git repository or git unavailable — leave git_changed false
  }
  return result;
}

/**
 * Pure-Node asset scanner for Mise Maker's Asset Review Gate:
 * - Walks ctx.assetsDir for visual/audio/model assets
 * - Computes SHA-256 and preserves verdicts / flips changed files to `re-review` with `previous_notes`
 * - Detects uncommitted/untracked git changes (`git_changed` / `git_status`) and preserves `group`
 * - Merges structured agent proposals (including brand-new proposal-only slots) with staging candidates
 * - Persists docs/review_ledger.json atomically
 */
export function scanAssetsNode(
  ctx: ResolvedStudioContext
): { ledger: ReviewLedger; items: AssetItem[]; ignoredCount: number } {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const skipAbsDirs = ctx.stagingDir ? new Set([path.resolve(ctx.stagingDir)]) : undefined;
  const { files, ignoredCount } = collectFiles(ctx.assetsDir, ctx.config.assetsIgnore, 5000, skipAbsDirs);
  const stagingByStem = scanStagingCandidates(ctx.stagingDir);
  const gitChanges = collectGitAssetChanges(ctx);
  const items: AssetItem[] = [];
  const seenKeys = new Set<string>();
  let ledgerDirty = false;

  for (const fullPath of files) {
    const ext = path.extname(fullPath).toLowerCase();
    const modality = classifyModality(ext);
    if (!modality) continue;

    const rel = path.relative(ctx.assetsDir, fullPath).replace(/\\/g, '/');
    const key = `assets/${rel}`;
    seenKeys.add(key);
    let stat: fs.Stats;
    let digest: string;
    try {
      stat = fs.statSync(fullPath);
      digest = sha256File(fullPath);
    } catch {
      continue;
    }
    const mtimeMs = stat.mtimeMs;

    const relParts = rel.split('/');
    const category = relParts.length > 1 ? relParts[0] : modality;
    const stem = path.basename(fullPath, ext);

    const prevRaw = ledger.assets[key] as Record<string, unknown> | undefined;
    let status: ReviewStatus = (prevRaw?.status as ReviewStatus) || 'unreviewed';
    const tags = Array.isArray(prevRaw?.tags) ? (prevRaw.tags as string[]) : [];
    let note = typeof prevRaw?.note === 'string' ? prevRaw.note : '';
    const targetTier = typeof prevRaw?.target_tier === 'string' ? prevRaw.target_tier : '';
    const group = normalizeAssetGroup(prevRaw?.group);
    const winnerCandidate =
      typeof prevRaw?.winner_candidate === 'string' ? prevRaw.winner_candidate : null;
    const previousNotes: PreviousNote[] = Array.isArray(prevRaw?.previous_notes)
      ? ([...(prevRaw.previous_notes as PreviousNote[])])
      : [];
    const proposal = parseAssetProposal(prevRaw?.proposal);
    const agentFix =
      prevRaw?.agent_fix && typeof prevRaw.agent_fix === 'object' ? prevRaw.agent_fix : undefined;
    const previousAgentFixes =
      Array.isArray(prevRaw?.previous_agent_fixes) && prevRaw.previous_agent_fixes.length > 0
        ? (prevRaw.previous_agent_fixes as AgentFixMetadata[])
        : undefined;
    const replies =
      Array.isArray(prevRaw?.replies) && prevRaw.replies.length > 0
        ? (prevRaw.replies as ReviewReply[])
        : undefined;
    let updatedAt = typeof prevRaw?.updated_at === 'string' ? prevRaw.updated_at : now;

    const prevSha = typeof prevRaw?.sha256 === 'string' ? prevRaw.sha256 : '';
    if (!prevRaw) {
      ledgerDirty = true;
    } else if (!prevSha) {
      // Freshly promoted or manually replaced asset: persist new digest without flipping status
      ledgerDirty = true;
    } else if (prevSha !== digest) {
      // File changed on disk: archive prior review note and flip to re-review
      if (status === 'approved' || status === 'edit' || status === 'redo') {
        if (note.trim() || tags.length > 0 || status === 'edit' || status === 'redo') {
          previousNotes.push({
            status,
            tags: [...tags],
            note,
            target_tier: targetTier,
            updated_at: updatedAt,
          });
        }
        status = 're-review';
        note = '';
        updatedAt = now;
      }
      ledgerDirty = true;
    }

    ledger.assets[key] = {
      sha256: digest,
      modality,
      status,
      tags,
      note,
      target_tier: targetTier,
      ...(group ? { group } : {}),
      winner_candidate: winnerCandidate,
      previous_notes: previousNotes,
      ...(agentFix ? { agent_fix: agentFix } : {}),
      ...(previousAgentFixes ? { previous_agent_fixes: previousAgentFixes } : {}),
      ...(replies ? { replies } : {}),
      ...(proposal ? { proposal } : {}),
      updated_at: updatedAt,
    };

    const meta = readAssetFileMeta(fullPath, modality);
    const candidates = resolveProposalCandidates(ctx, proposal, stagingByStem.get(stem));
    const gitStatus = gitChanges.get(key) ?? null;
    items.push({
      key,
      rel,
      slot: 'asset',
      modality,
      category,
      status,
      tags,
      note,
      target_tier: targetTier,
      group,
      winner_candidate: winnerCandidate,
      previous_notes: previousNotes,
      updated_at: updatedAt,
      mtimeMs,
      sha256: digest,
      git_changed: gitStatus !== null,
      git_status: gitStatus,
      ref_count: 0,
      refs: [],
      warnings: [],
      ...(previousAgentFixes ? { previous_agent_fixes: previousAgentFixes } : {}),
      ...(replies ? { replies } : {}),
      raw_rel: null,
      meta,
      ...(proposal ? { proposal } : {}),
      ...(candidates.length > 0 ? { candidates } : {}),
    });
  }

  // Emit brand-new proposal-only slots whose canonical target file does not yet exist under assets/
  for (const [key, rawEntry] of Object.entries(ledger.assets || {})) {
    if (seenKeys.has(key)) continue;
    const prevRaw = rawEntry as Record<string, unknown> | undefined;
    const proposal = parseAssetProposal(prevRaw?.proposal);
    if (!proposal) continue;

    const candidates = resolveProposalCandidates(ctx, proposal);
    if (candidates.length === 0) continue;

    const rel = key.replace(/^assets\//, '');
    const extFromRel = path.extname(rel).toLowerCase();
    const firstCandExt = path.extname(candidates[0].rel).toLowerCase();
    const modality: AssetModality =
      classifyModality(extFromRel) ||
      classifyModality(firstCandExt) ||
      ((prevRaw?.modality as AssetModality) || 'visual');
    const relParts = rel.split('/');
    const category = relParts.length > 1 ? relParts[0] : modality;
    const status: ReviewStatus = (prevRaw?.status as ReviewStatus) || 're-review';
    const tags = Array.isArray(prevRaw?.tags) ? (prevRaw.tags as string[]) : [];
    const note = typeof prevRaw?.note === 'string' ? prevRaw.note : '';
    const targetTier = typeof prevRaw?.target_tier === 'string' ? prevRaw.target_tier : '';
    const group = normalizeAssetGroup(prevRaw?.group);
    const winnerCandidate =
      typeof prevRaw?.winner_candidate === 'string' ? prevRaw.winner_candidate : null;
    const previousNotes: PreviousNote[] = Array.isArray(prevRaw?.previous_notes)
      ? ([...(prevRaw.previous_notes as PreviousNote[])])
      : [];
    const previousAgentFixes =
      Array.isArray(prevRaw?.previous_agent_fixes) && prevRaw.previous_agent_fixes.length > 0
        ? (prevRaw.previous_agent_fixes as AgentFixMetadata[])
        : undefined;
    const replies =
      Array.isArray(prevRaw?.replies) && prevRaw.replies.length > 0
        ? (prevRaw.replies as ReviewReply[])
        : undefined;
    const updatedAt = typeof prevRaw?.updated_at === 'string' ? prevRaw.updated_at : now;

    let mtimeMs = Date.parse(proposal.proposed_at || '') || Date.parse(updatedAt) || 0;
    for (const cand of candidates) {
      try {
        const st = fs.statSync(resolveSafeFile(ctx, 'staging', cand.rel));
        if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
      } catch {
        // ignore missing staging file stat
      }
    }

    items.push({
      key,
      rel,
      slot: 'staging',
      modality,
      category,
      status,
      tags,
      note,
      target_tier: targetTier,
      group,
      winner_candidate: winnerCandidate,
      previous_notes: previousNotes,
      updated_at: updatedAt,
      mtimeMs,
      sha256: '',
      git_changed: false,
      git_status: null,
      ref_count: 0,
      refs: [],
      warnings: [],
      ...(previousAgentFixes ? { previous_agent_fixes: previousAgentFixes } : {}),
      ...(replies ? { replies } : {}),
      raw_rel: null,
      meta: { ...(candidates[0].meta || {}) },
      proposal,
      candidates,
      is_new_proposal: true,
    });
  }

  items.sort((a, b) => a.key.localeCompare(b.key));

  const savedLedger =
    ledgerDirty || !fs.existsSync(ctx.ledgerPath)
      ? writeLedgerAtomic(ctx.ledgerPath, ledger)
      : ledger;

  return { ledger: savedLedger, items, ignoredCount };
}

/**
 * Scans an optional user-configured local asset library directory and writes a
 * searchable `inventory.json` (default: `<game-dir>/docs/local_asset_inventory.json`)
 * so onboarding agents can reuse existing local packs before downloading/generating.
 */
export function scanLocalAssetLibrary(
  libraryDirRaw: string,
  outInventoryPath: string,
  maxItems = 3000
): LocalLibraryInventory {
  const resolvedLib = path.resolve(libraryDirRaw.trim().replace(/^~(?=\/|$)/, os.homedir()));
  if (!fs.existsSync(resolvedLib) || !fs.statSync(resolvedLib).isDirectory()) {
    throw Object.assign(new Error(`Local asset library folder not found: ${resolvedLib}`), {
      statusCode: 404,
    });
  }

  const items: LocalLibraryAssetEntry[] = [];
  const licenseFiles: string[] = [];
  const counts = { visual: 0, audio: 0, model: 0 };

  const walk = (cur: string, depth: number) => {
    if (depth > 8 || items.length >= maxItems) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (items.length >= maxItems) return;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS_LOWER.has(ent.name.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const rel = path.relative(resolvedLib, full).replace(/\\/g, '/');
        if (LICENSE_FILE_RE.test(ent.name) && licenseFiles.length < 200) {
          licenseFiles.push(rel);
          continue;
        }
        const ext = path.extname(ent.name).toLowerCase();
        const modality = classifyModality(ext);
        if (!modality) continue;
        let stat: fs.Stats;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        const parts = rel.split('/');
        const category = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join('/') : 'root';
        const entry: LocalLibraryAssetEntry = {
          rel,
          modality,
          category,
          ext: ext.slice(1),
          sizeBytes: stat.size,
        };
        if (modality === 'visual') {
          const dims = readImageDimensions(full);
          if (dims) {
            entry.width = dims.width;
            entry.height = dims.height;
          }
        }
        counts[modality]++;
        items.push(entry);
      }
    }
  };

  walk(resolvedLib, 0);
  items.sort((a, b) => a.rel.localeCompare(b.rel));
  licenseFiles.sort();

  const inventory: LocalLibraryInventory = {
    version: 1,
    scannedAt: new Date().toISOString(),
    libraryPath: resolvedLib,
    totalFiles: items.length,
    counts,
    licenseFiles,
    items,
  };

  writeJsonAtomic(outInventoryPath, inventory);

  return inventory;
}
