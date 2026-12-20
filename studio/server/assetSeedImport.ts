import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { ImportedStarterAssetsSummary } from '../src/shared/types.ts';

const VISUAL_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif', '.bmp', '.tga']);
const AUDIO_EXTS = new Set(['.wav', '.ogg', '.mp3', '.flac', '.m4a', '.aif', '.aiff']);
const MODEL_EXTS = new Set(['.glb', '.gltf', '.bin', '.fbx', '.obj', '.mtl', '.dae']);
const EXTRA_ASSET_EXTS = new Set(['.ttf', '.otf', '.woff', '.woff2', '.atlas', '.fnt', '.tmj', '.tsx', '.ldtk']);
const DOC_BASENAME_RE = /^(license|licence|credits|readme|attribution|notice)(\.[a-z0-9]+)?$/i;
const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', '__macosx', '.svn', '.hg', '.idea', '.vscode']);
const SKIP_FILE_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

const MAX_COPY_FILES = 5000;
const MAX_COPY_TOTAL_BYTES = 500 * 1024 * 1024; // 500 MB
const MAX_SINGLE_ASSET_BYTES = 100 * 1024 * 1024; // 100 MB per single asset entry
const MAX_UPLOAD_ZIP_BYTES = 100 * 1024 * 1024; // 100 MB
const MAX_DOC_FILE_BYTES = 256 * 1024; // 256 KB

function classifyAssetModality(fileName: string, sizeBytes: number): 'visual' | 'audio' | 'model' | 'other' | null {
  const base = path.basename(fileName);
  if (!base || base.startsWith('.') || SKIP_FILE_NAMES.has(base.toLowerCase())) return null;
  const ext = path.extname(base).toLowerCase();
  if (VISUAL_EXTS.has(ext)) return 'visual';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (MODEL_EXTS.has(ext)) return 'model';
  if (EXTRA_ASSET_EXTS.has(ext)) return 'other';
  if (DOC_BASENAME_RE.test(base) && sizeBytes <= MAX_DOC_FILE_BYTES) return 'other';
  return null;
}

function sanitizeRelativeZipPath(rawName: string): string | null {
  const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.endsWith('/')) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  for (const seg of parts) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) return null;
    if (SKIP_DIR_NAMES.has(seg.toLowerCase())) return null;
  }
  const base = parts[parts.length - 1];
  if (base.startsWith('.') || SKIP_FILE_NAMES.has(base.toLowerCase())) return null;
  return parts.join('/');
}

interface ParsedZipEntry {
  relPath: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * Pure-Node ZIP central directory parser + inflater (methods 0 & 8).
 * Throws `'UNSUPPORTED_ZIP_FORMAT'` if the archive uses Zip64 or exotic compression
 * so the caller can safely fall back to isolated OS extraction (`unzip` / `tar`).
 */
function parseZipCentralDirectory(buf: Buffer): ParsedZipEntry[] {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 within last 66 KB
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid .zip archive (missing central directory).');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('UNSUPPORTED_ZIP_FORMAT');
  }

  const entries: ParsedZipEntry[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries && cursor + 46 <= buf.length && cursor < cdEnd; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Corrupt .zip central directory entry.');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buf.length) throw new Error('Truncated .zip filename.');
    const rawName = buf.subarray(cursor + 46, nameEnd).toString('utf-8');
    cursor = nameEnd + extraLen + commentLen;

    // Skip encrypted entries or UNIX symlinks (0120000 in upper 16 bits)
    if ((flags & 0x01) !== 0) continue;
    const unixMode = (externalAttrs >>> 16) & 0xf000;
    if (unixMode === 0xa000) continue;

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('UNSUPPORTED_ZIP_FORMAT');
    }

    const safeRel = sanitizeRelativeZipPath(rawName);
    if (!safeRel) continue;

    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new Error('UNSUPPORTED_ZIP_FORMAT');
    }

    entries.push({
      relPath: safeRel,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return entries;
}

function readZipEntryBytes(buf: Buffer, entry: ParsedZipEntry, maxOutputBytes: number): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`Corrupt .zip local header for ${entry.relPath}`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error(`Truncated .zip payload for ${entry.relPath}`);
  }
  const slice = buf.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) {
    if (slice.length > maxOutputBytes) {
      throw Object.assign(new Error(`Archive entry ${entry.relPath} exceeds maximum allowed size`), {
        statusCode: 413,
      });
    }
    return Buffer.from(slice);
  }
  try {
    return zlib.inflateRawSync(slice, { maxOutputLength: Math.max(1, maxOutputBytes) });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger/i.test(String(err))) {
      throw Object.assign(
        new Error(`Archive entry ${entry.relPath} exceeds maximum allowed uncompressed size (possible ZIP bomb).`),
        { statusCode: 413 }
      );
    }
    throw err;
  }
}

function unwrapSingleRootSegment(relPaths: string[]): string | null {
  if (relPaths.length === 0) return null;
  let shared: string | null = null;
  for (const rel of relPaths) {
    const slash = rel.indexOf('/');
    if (slash <= 0) return null;
    const first = rel.slice(0, slash);
    if (shared === null) shared = first;
    else if (shared !== first) return null;
  }
  return shared;
}

function resolveNonCollidingDestPath(destRoot: string, relPosix: string): { absPath: string; relPosix: string } {
  const parts = relPosix.split('/').filter(Boolean);
  const dirParts = parts.slice(0, -1);
  const fileName = parts[parts.length - 1];
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;

  let candidateName = fileName;
  let suffix = 2;
  let absPath = path.join(destRoot, ...dirParts, candidateName);
  while (fs.existsSync(absPath)) {
    candidateName = `${stem}_${suffix++}${ext}`;
    absPath = path.join(destRoot, ...dirParts, candidateName);
  }
  const finalRel = [...dirParts, candidateName].join('/');
  return { absPath, relPosix: finalRel };
}

function copyAssetsFromDirectory(
  srcDir: string,
  destAssetsRoot: string,
  assetsDirRel: string,
  sourceLabel: string
): ImportedStarterAssetsSummary {
  const resolvedSrc = path.resolve(srcDir);
  const resolvedDest = path.resolve(destAssetsRoot);
  if (resolvedSrc === resolvedDest || resolvedDest.startsWith(resolvedSrc + path.sep)) {
    throw Object.assign(new Error('Asset source folder cannot be a parent of the new game folder.'), {
      statusCode: 400,
    });
  }

  const candidates: Array<{ absSrc: string; relPosix: string; size: number; modality: 'visual' | 'audio' | 'model' | 'other' }> = [];
  const walk = (dir: string, relPrefix: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (candidates.length >= MAX_COPY_FILES) return;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      const nextRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (ent.name.startsWith('.') || SKIP_DIR_NAMES.has(ent.name.toLowerCase())) continue;
        walk(full, nextRel);
      } else if (ent.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          continue;
        }
        if (size <= 0) continue;
        const modality = classifyAssetModality(ent.name, size);
        if (!modality) continue;
        candidates.push({ absSrc: full, relPosix: nextRel, size, modality });
      }
    }
  };

  walk(resolvedSrc, '');

  const byModality = { visual: 0, audio: 0, model: 0, other: 0 };
  const files: string[] = [];
  let totalBytes = 0;
  let skippedCount = 0;

  for (const item of candidates) {
    if (totalBytes + item.size > MAX_COPY_TOTAL_BYTES) {
      skippedCount += 1;
      continue;
    }
    const dest = resolveNonCollidingDestPath(resolvedDest, item.relPosix);
    // Strict containment check
    if (!path.resolve(dest.absPath).startsWith(resolvedDest + path.sep)) {
      skippedCount += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(dest.absPath), { recursive: true });
    fs.copyFileSync(item.absSrc, dest.absPath);
    totalBytes += item.size;
    byModality[item.modality] += 1;
    files.push(`${assetsDirRel}/${dest.relPosix}`);
  }

  return {
    sourceKind: 'folder',
    sourceLabel,
    copiedCount: files.length,
    skippedCount,
    totalBytes,
    byModality,
    files,
  };
}

function extractZipBufferPureNode(
  zipBuf: Buffer,
  destAssetsRoot: string,
  assetsDirRel: string,
  sourceLabel: string
): ImportedStarterAssetsSummary {
  const resolvedDest = path.resolve(destAssetsRoot);
  const allEntries = parseZipCentralDirectory(zipBuf);

  const assetEntries = allEntries
    .map((entry) => ({
      entry,
      modality: classifyAssetModality(entry.relPath, entry.uncompressedSize),
    }))
    .filter((x): x is { entry: ParsedZipEntry; modality: 'visual' | 'audio' | 'model' | 'other' } => x.modality !== null);

  const singleRoot = unwrapSingleRootSegment(assetEntries.map((x) => x.entry.relPath));

  const byModality = { visual: 0, audio: 0, model: 0, other: 0 };
  const files: string[] = [];
  let totalBytes = 0;
  let skippedCount = allEntries.length - assetEntries.length;

  for (const { entry, modality } of assetEntries) {
    if (files.length >= MAX_COPY_FILES) {
      skippedCount += 1;
      continue;
    }
    if (totalBytes + entry.uncompressedSize > MAX_COPY_TOTAL_BYTES) {
      skippedCount += 1;
      continue;
    }
    const strippedRel = singleRoot ? entry.relPath.slice(singleRoot.length + 1) : entry.relPath;
    if (!strippedRel) {
      skippedCount += 1;
      continue;
    }
    const dest = resolveNonCollidingDestPath(resolvedDest, strippedRel);
    if (!path.resolve(dest.absPath).startsWith(resolvedDest + path.sep)) {
      skippedCount += 1;
      continue;
    }
    const remainingBudget = Math.min(MAX_COPY_TOTAL_BYTES - totalBytes, MAX_SINGLE_ASSET_BYTES);
    if (remainingBudget <= 0) {
      skippedCount += 1;
      continue;
    }
    const data = readZipEntryBytes(zipBuf, entry, remainingBudget);
    if (data.length === 0 || totalBytes + data.length > MAX_COPY_TOTAL_BYTES) {
      skippedCount += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(dest.absPath), { recursive: true });
    fs.writeFileSync(dest.absPath, data);
    totalBytes += data.length;
    byModality[modality] += 1;
    files.push(`${assetsDirRel}/${dest.relPosix}`);
  }

  return {
    sourceKind: 'zip',
    sourceLabel,
    copiedCount: files.length,
    skippedCount,
    totalBytes,
    byModality,
    files,
  };
}

function assertSafeArchiveMemberName(rawName: string): void {
  const clean = rawName.trim().replace(/\\/g, '/');
  if (!clean) return;
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) {
    throw Object.assign(new Error(`Unsafe absolute path in archive: ${clean}`), { statusCode: 400 });
  }
  const segs = clean.split('/').filter(Boolean);
  if (segs.some((s) => s === '..')) {
    throw Object.assign(new Error(`Path traversal denied in archive: ${clean}`), { statusCode: 400 });
  }
}

function assertSafeTarVerboseListing(lines: string[]): void {
  let totalBytes = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // POSIX/BSD/GNU `tar -tvf` lines start with permission bits (e.g., `lrwxr-xr-x`, `-rw-r--r--`, `drwxr-xr-x`).
    const mode = line.split(/\s+/)[0] || '';
    if (mode.startsWith('l') || mode.startsWith('h') || line.includes(' -> ') || line.includes(' link to ')) {
      throw Object.assign(new Error(`Symlink or hardlink entry denied in archive: ${line.slice(0, 160)}`), {
        statusCode: 400,
      });
    }
    const sizeMatch = line.match(/^\S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s+/);
    const sizeMatchAlt = sizeMatch || line.match(/^\S+\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}/);
    if (sizeMatchAlt?.[1]) {
      const sz = Number(sizeMatchAlt[1]);
      if (Number.isFinite(sz) && sz > 0) {
        totalBytes += sz;
        if (totalBytes > MAX_COPY_TOTAL_BYTES) {
          throw Object.assign(new Error(`Archive exceeds maximum allowed uncompressed size (${MAX_COPY_TOTAL_BYTES} bytes).`), {
            statusCode: 413,
          });
        }
      }
    }
    // Extract trailing member name (after date/time fields) when possible, falling back to checking the line tail.
    const parts = line.split(/\s+/);
    const memberGuess = parts.slice(8).join(' ') || parts[parts.length - 1] || '';
    assertSafeArchiveMemberName(memberGuess);
  }
}

function assertSafeUnzipVerboseListing(lines: string[]): void {
  let totalBytes = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Archive:') || line.startsWith('Zip file size:') || /^\d+ files?,/.test(line)) {
      continue;
    }
    // `unzip -Zl` format: `<mode> <ver> <os> <uncompressed> <flags> <compressed> <method> <date> <time> <name>`
    const m = line.match(/^([a-zA-Z?.-]+)\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+(.+)$/);
    if (!m) continue;
    const [, mode, sizeStr, name] = m;
    if (mode.startsWith('l')) {
      throw Object.assign(new Error(`Symlink entry denied in archive: ${name}`), { statusCode: 400 });
    }
    const sz = Number(sizeStr);
    if (Number.isFinite(sz) && sz > 0) {
      totalBytes += sz;
      if (totalBytes > MAX_COPY_TOTAL_BYTES) {
        throw Object.assign(new Error(`Archive exceeds maximum allowed uncompressed size (${MAX_COPY_TOTAL_BYTES} bytes).`), {
          statusCode: 413,
        });
      }
    }
    assertSafeArchiveMemberName(name);
  }
}

function extractZipViaTempOsFallback(
  zipFilePath: string,
  destAssetsRoot: string,
  assetsDirRel: string,
  sourceLabel: string
): ImportedStarterAssetsSummary {
  // Pre-validate archive member paths, symlinks, and uncompressed size before extracting.
  let listed = false;
  const maxBuffer = 16 * 1024 * 1024;
  try {
    const out = execFileSync('tar', ['-tvf', zipFilePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      timeout: 15_000,
      maxBuffer,
    });
    assertSafeTarVerboseListing(out.split(/\r?\n/));
    const names = execFileSync('tar', ['-tf', zipFilePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      timeout: 15_000,
      maxBuffer,
    });
    for (const line of names.split(/\r?\n/)) assertSafeArchiveMemberName(line);
    listed = true;
  } catch (err) {
    if ((err as { statusCode?: number })?.statusCode) throw err;
  }
  if (!listed) {
    try {
      const out = execFileSync('unzip', ['-Zl', zipFilePath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf-8',
        timeout: 15_000,
        maxBuffer,
      });
      assertSafeUnzipVerboseListing(out.split(/\r?\n/));
      const names = execFileSync('unzip', ['-Z1', zipFilePath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf-8',
        timeout: 15_000,
        maxBuffer,
      });
      for (const line of names.split(/\r?\n/)) assertSafeArchiveMemberName(line);
      listed = true;
    } catch (err) {
      if ((err as { statusCode?: number })?.statusCode) throw err;
    }
  }
  if (!listed) {
    throw Object.assign(
      new Error(`Unable to inspect .zip archive "${sourceLabel}" safely before extraction.`),
      { statusCode: 400 }
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-zip-seed-'));
  try {
    let extracted = false;
    try {
      execFileSync('tar', ['-xf', zipFilePath, '-C', tmpDir], {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 60_000,
      });
      extracted = true;
    } catch {
      // fallback to unzip on Linux/macOS if tar fails
    }
    if (!extracted) {
      execFileSync('unzip', ['-qq', '-o', zipFilePath, '-d', tmpDir], {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 60_000,
      });
    }

    // Unwrap a single top-level directory inside the extracted archive if present
    let walkRoot = tmpDir;
    const topItems = fs
      .readdirSync(tmpDir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && !SKIP_DIR_NAMES.has(e.name.toLowerCase()));
    if (topItems.length === 1 && topItems[0].isDirectory() && !topItems[0].isSymbolicLink()) {
      walkRoot = path.join(tmpDir, topItems[0].name);
    }

    const copied = copyAssetsFromDirectory(walkRoot, destAssetsRoot, assetsDirRel, sourceLabel);
    return { ...copied, sourceKind: 'zip' };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function extractZipFromBufferOrPath(
  opts: { zipPath?: string; zipBuffer?: Buffer; sourceLabel: string },
  destAssetsRoot: string,
  assetsDirRel: string
): ImportedStarterAssetsSummary {
  if (opts.zipPath && !opts.zipBuffer) {
    const st = fs.statSync(opts.zipPath);
    if (st.size > MAX_COPY_TOTAL_BYTES) {
      throw Object.assign(
        new Error(`Archive "${opts.sourceLabel}" exceeds maximum allowed size (${MAX_COPY_TOTAL_BYTES} bytes).`),
        { statusCode: 413 }
      );
    }
  }
  const buf = opts.zipBuffer ?? fs.readFileSync(opts.zipPath!);
  try {
    return extractZipBufferPureNode(buf, destAssetsRoot, assetsDirRel, opts.sourceLabel);
  } catch (err) {
    if (err instanceof Error && err.message === 'UNSUPPORTED_ZIP_FORMAT') {
      if (opts.zipPath) {
        return extractZipViaTempOsFallback(opts.zipPath, destAssetsRoot, assetsDirRel, opts.sourceLabel);
      }
      const tmpZipDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-upload-'));
      const tmpZip = path.join(tmpZipDir, 'upload.zip');
      try {
        fs.writeFileSync(tmpZip, buf);
        return extractZipViaTempOsFallback(tmpZip, destAssetsRoot, assetsDirRel, opts.sourceLabel);
      } finally {
        fs.rmSync(tmpZipDir, { recursive: true, force: true });
      }
    }
    throw err;
  }
}

function sanitizePackSubdir(label: string): string {
  const stem = label.replace(/\.zip$/i, '');
  const clean = stem
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || 'pack';
}

/**
 * Copies starter assets from one or more local folders, local `.zip` paths, or browser-uploaded `.zip`s
 * directly into `<targetDir>/<assetsDir>/` so the created game folder is completely self-contained
 * (never a live external link). Writes a self-contained manifest to `docs/imported_assets.json`.
 */
export function importStarterAssetsIntoProject(opts: {
  targetDir: string;
  assetsDir: string;
  sourcePath?: string;
  sourcePaths?: string[];
  zipUpload?: { name: string; dataBase64: string };
  zipUploads?: Array<{ name: string; dataBase64: string }>;
}): ImportedStarterAssetsSummary | null {
  const destAssetsRoot = path.resolve(opts.targetDir, opts.assetsDir);
  fs.mkdirSync(destAssetsRoot, { recursive: true });
  const assetsDirRel = opts.assetsDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

  const normalizedPaths: string[] = [];
  const seenPaths = new Set<string>();
  for (const raw of [...(opts.sourcePaths || []), ...(opts.sourcePath ? [opts.sourcePath] : [])]) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const expanded = path.resolve(trimmed.replace(/^~(?=\/|$)/, os.homedir()));
    if (seenPaths.has(expanded)) continue;
    seenPaths.add(expanded);
    normalizedPaths.push(trimmed);
  }

  const normalizedUploads: Array<{ name: string; dataBase64: string }> = [];
  for (const up of [...(opts.zipUploads || []), ...(opts.zipUpload ? [opts.zipUpload] : [])]) {
    if (up && typeof up.dataBase64 === 'string' && up.dataBase64.trim()) {
      normalizedUploads.push(up);
    }
  }

  const totalSources = normalizedPaths.length + normalizedUploads.length;
  if (totalSources === 0) return null;

  const namespaceByPack = totalSources > 1;
  const usedSubdirs = new Set<string>();
  const allocateTarget = (label: string): { absRoot: string; relPrefix: string } => {
    if (!namespaceByPack) {
      return { absRoot: destAssetsRoot, relPrefix: assetsDirRel };
    }
    const base = sanitizePackSubdir(label);
    let cand = base;
    let suffix = 2;
    while (usedSubdirs.has(cand)) {
      cand = `${base}-${suffix++}`;
    }
    usedSubdirs.add(cand);
    const absRoot = path.join(destAssetsRoot, cand);
    fs.mkdirSync(absRoot, { recursive: true });
    return { absRoot, relPrefix: `${assetsDirRel}/${cand}` };
  };

  const results: ImportedStarterAssetsSummary[] = [];

  for (const upload of normalizedUploads) {
    const stripped = upload.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const buf = Buffer.from(stripped, 'base64');
    if (buf.length === 0 || buf.length > MAX_UPLOAD_ZIP_BYTES) {
      throw Object.assign(
        new Error(
          `"${upload.name || 'assets.zip'}" is empty or exceeds the 100 MB browser upload limit. Use "Choose .zip…" to pick larger archives directly from disk.`
        ),
        { statusCode: 400 }
      );
    }
    const label = path.basename(upload.name || 'assets.zip');
    const target = allocateTarget(label);
    results.push(extractZipFromBufferOrPath({ zipBuffer: buf, sourceLabel: label }, target.absRoot, target.relPrefix));
  }

  for (const rawPath of normalizedPaths) {
    const expanded = path.resolve(rawPath.replace(/^~(?=\/|$)/, os.homedir()));
    if (!fs.existsSync(expanded)) {
      throw Object.assign(new Error(`Starter asset source does not exist: ${rawPath}`), {
        statusCode: 400,
      });
    }
    const st = fs.statSync(expanded);
    if (st.isFile()) {
      if (path.extname(expanded).toLowerCase() !== '.zip') {
        throw Object.assign(new Error(`Starter asset file must be a .zip archive or a folder: ${rawPath}`), {
          statusCode: 400,
        });
      }
      const label = path.basename(expanded);
      const target = allocateTarget(label);
      results.push(extractZipFromBufferOrPath({ zipPath: expanded, sourceLabel: label }, target.absRoot, target.relPrefix));
    } else if (st.isDirectory()) {
      const label = path.basename(expanded);
      const target = allocateTarget(label);
      results.push(copyAssetsFromDirectory(expanded, target.absRoot, target.relPrefix, label));
    }
  }

  if (results.length === 0) return null;

  const kinds = new Set(results.map((r) => r.sourceKind));
  const mergedKind: 'folder' | 'zip' | 'mixed' =
    kinds.size > 1 ? 'mixed' : results[0].sourceKind;
  const mergedLabel =
    results.length === 1
      ? results[0].sourceLabel
      : results.map((r) => r.sourceLabel).join(', ');

  const summary: ImportedStarterAssetsSummary = {
    sourceKind: mergedKind,
    sourceLabel: mergedLabel,
    sources: results.map((r) => ({
      kind: r.sourceKind === 'zip' ? 'zip' : 'folder',
      label: r.sourceLabel,
      copiedCount: r.copiedCount,
    })),
    copiedCount: results.reduce((acc, r) => acc + r.copiedCount, 0),
    skippedCount: results.reduce((acc, r) => acc + r.skippedCount, 0),
    totalBytes: results.reduce((acc, r) => acc + r.totalBytes, 0),
    byModality: {
      visual: results.reduce((acc, r) => acc + r.byModality.visual, 0),
      audio: results.reduce((acc, r) => acc + r.byModality.audio, 0),
      model: results.reduce((acc, r) => acc + r.byModality.model, 0),
      other: results.reduce((acc, r) => acc + r.byModality.other, 0),
    },
    files: results.flatMap((r) => r.files),
  };

  const docsDir = path.join(opts.targetDir, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const manifestPath = path.join(docsDir, 'imported_assets.json');
  const manifest = {
    imported_at: new Date().toISOString(),
    source_kind: summary.sourceKind,
    source_label: summary.sourceLabel,
    sources: summary.sources,
    note: 'Copied into this game folder during project creation (self-contained — not a live external link).',
    copied_count: summary.copiedCount,
    by_modality: summary.byModality,
    files: summary.files,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

  return summary;
}
