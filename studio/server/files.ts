import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { ResolvedStudioContext } from './config.ts';
import { isPathWithinRoot } from './security.ts';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.fbx': 'application/octet-stream',
  '.obj': 'text/plain; charset=utf-8',
  '.mtl': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ron': 'text/plain; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
};

export type AllowlistedSlot = 'asset' | 'raw' | 'staging' | 'capture' | 'preview';

export function resolveSafeFile(
  ctx: ResolvedStudioContext,
  slot: string,
  relPath: string
): string {
  if (!relPath || relPath.includes('\0')) {
    throw Object.assign(new Error('Invalid file path'), { statusCode: 400 });
  }
  const roots: Record<AllowlistedSlot, string | null> = {
    asset: ctx.assetsDir,
    raw: ctx.rawDir,
    staging: ctx.stagingDir,
    capture: ctx.capturesDir,
    preview: ctx.previewDir,
  };
  if (!(slot in roots)) {
    throw Object.assign(new Error(`Unknown file slot '${slot}'`), { statusCode: 403 });
  }
  const root = roots[slot as AllowlistedSlot];
  if (!root || !fs.existsSync(root)) {
    throw Object.assign(new Error(`Root for slot '${slot}' is not available`), { statusCode: 404 });
  }
  const resolvedRoot = fs.realpathSync(root);
  const candidate = path.resolve(resolvedRoot, relPath);
  if (!isPathWithinRoot(candidate, resolvedRoot, true)) {
    throw Object.assign(new Error('Path traversal denied'), { statusCode: 403 });
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    throw Object.assign(new Error('File not found'), { statusCode: 404 });
  }
  const realCandidate = fs.realpathSync(candidate);
  if (!isPathWithinRoot(realCandidate, resolvedRoot, true)) {
    throw Object.assign(new Error('Symlink escape denied'), { statusCode: 403 });
  }
  return realCandidate;
}

export function streamFileWithRange(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string
): void {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
  const range = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    ext === '.svg'
      ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
      : "default-src 'none'; sandbox"
  );

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2]) || total === 0) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    let start: number;
    let end: number;
    if (!match[1] && match[2]) {
      // RFC 9110 suffix-byte-range-spec: bytes=-N requests the final N bytes
      const suffixLen = Number(match[2]);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      start = Math.max(0, total - suffixLen);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(end - start + 1),
    });
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, { 'Content-Length': String(total) });
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy();
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}
