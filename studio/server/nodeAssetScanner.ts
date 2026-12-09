import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AssetItem,
  AssetModality,
  LocalLibraryAssetEntry,
  LocalLibraryInventory,
  PreviousNote,
  ReviewLedger,
  ReviewStatus,
  StagingCandidate,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { readLedgerSync, writeLedgerAtomic } from './ledger.ts';

const VISUAL_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const AUDIO_EXTS = new Set(['.wav', '.ogg', '.mp3', '.flac', '.m4a']);
const MODEL_EXTS = new Set(['.glb', '.gltf']);
const LICENSE_FILE_RE = /^(license|licence|readme|credits|attribution)(\.(txt|md))?$/i;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', '_staging', '.godot', 'dist', '__pycache__']);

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

function collectFiles(rootDir: string, maxFiles = 5000): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) return results;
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
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(path.join(cur, ent.name), depth + 1);
      } else if (ent.isFile()) {
        results.push(path.join(cur, ent.name));
      }
    }
  };
  walk(rootDir, 0);
  results.sort();
  return results;
}

function scanStagingCandidates(stagingDir: string | null): Map<string, StagingCandidate[]> {
  const byStem = new Map<string, StagingCandidate[]>();
  if (!stagingDir || !fs.existsSync(stagingDir)) return byStem;
  const files = collectFiles(stagingDir, 1000);
  for (const full of files) {
    const ext = path.extname(full).toLowerCase();
    if (!classifyModality(ext)) continue;
    const rel = path.relative(stagingDir, full).replace(/\\/g, '/');
    const base = path.basename(full, ext);
    // Group candidates like `sword_v1`, `sword_seed1`, `sword__c1` under base stem `sword`
    const stem = base.replace(/(_seed\d+|_c\d+|_v\d+|_\d+)$/i, '') || base;
    const stat = fs.statSync(full);
    const list = byStem.get(stem) || [];
    list.push({
      key: `staging:${rel}`,
      slot: 'staging',
      rel,
      label: base,
      meta: { size_bytes: stat.size },
    });
    byStem.set(stem, list);
  }
  return byStem;
}

/**
 * Pure-Node fallback asset scanner matching tools/asset_review.py scan-json semantics:
 * - Walks ctx.assetsDir for visual/audio/model assets
 * - Computes SHA-256 and preserves verdicts / flips changed files to `re-review` with `previous_notes`
 * - Persists docs/review_ledger.json atomically
 */
export function scanAssetsNode(ctx: ResolvedStudioContext): { ledger: ReviewLedger; items: AssetItem[] } {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const files = collectFiles(ctx.assetsDir);
  const stagingByStem = scanStagingCandidates(ctx.stagingDir);
  const items: AssetItem[] = [];
  let ledgerDirty = false;

  for (const fullPath of files) {
    const ext = path.extname(fullPath).toLowerCase();
    const modality = classifyModality(ext);
    if (!modality) continue;

    const rel = path.relative(ctx.assetsDir, fullPath).replace(/\\/g, '/');
    const key = `assets/${rel}`;
    const stat = fs.statSync(fullPath);
    const digest = sha256File(fullPath);

    const relParts = rel.split('/');
    const category = relParts.length > 1 ? relParts[0] : modality;
    const stem = path.basename(fullPath, ext);

    const prevRaw = ledger.assets[key] as Record<string, unknown> | undefined;
    let status: ReviewStatus = (prevRaw?.status as ReviewStatus) || 'unreviewed';
    const tags = Array.isArray(prevRaw?.tags) ? (prevRaw.tags as string[]) : [];
    let note = typeof prevRaw?.note === 'string' ? prevRaw.note : '';
    const targetTier = typeof prevRaw?.target_tier === 'string' ? prevRaw.target_tier : '';
    const winnerCandidate =
      typeof prevRaw?.winner_candidate === 'string' ? prevRaw.winner_candidate : null;
    const previousNotes: PreviousNote[] = Array.isArray(prevRaw?.previous_notes)
      ? ([...(prevRaw.previous_notes as PreviousNote[])])
      : [];
    let updatedAt = typeof prevRaw?.updated_at === 'string' ? prevRaw.updated_at : now;

    const prevSha = typeof prevRaw?.sha256 === 'string' ? prevRaw.sha256 : '';
    if (!prevRaw) {
      ledgerDirty = true;
    } else if (prevSha && prevSha !== digest) {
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
      winner_candidate: winnerCandidate,
      previous_notes: previousNotes,
      updated_at: updatedAt,
    };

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
    }

    const candidates = stagingByStem.get(stem);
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
      winner_candidate: winnerCandidate,
      previous_notes: previousNotes,
      updated_at: updatedAt,
      sha256: digest,
      git_changed: false,
      ref_count: 0,
      refs: [],
      warnings: [],
      raw_rel: null,
      meta,
      ...(candidates && candidates.length > 0 ? { candidates } : {}),
    });
  }

  const savedLedger =
    ledgerDirty || !fs.existsSync(ctx.ledgerPath)
      ? writeLedgerAtomic(ctx.ledgerPath, ledger)
      : ledger;

  return { ledger: savedLedger, items };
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
        if (SKIP_DIRS.has(ent.name)) continue;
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

  fs.mkdirSync(path.dirname(outInventoryPath), { recursive: true });
  const tmp = `${outInventoryPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(inventory, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, outInventoryPath);

  return inventory;
}
