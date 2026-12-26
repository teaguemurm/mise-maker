import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { resolveContainedPath } from './security.ts';

export const STUDIO_STATIC_HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*",
  "worker-src 'self' blob:",
].join('; ');

const STATIC_MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

export interface StudioDistCheck {
  available: boolean;
  fresh: boolean;
  distDir: string;
  reason: 'fresh' | 'missing' | 'stale';
}

function findNewestMtimeMs(
  rootDir: string,
  maxFiles = 2000,
  maxDepth = 12
): number {
  let newest = 0;
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || visited >= maxFiles || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (visited >= maxFiles) break;
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        visited += 1;
        try {
          const mt = fs.statSync(full).mtimeMs;
          if (mt > newest) newest = mt;
        } catch {
          // ignore race
        }
      }
    }
  };
  walk(rootDir, 0);
  return newest;
}

/**
 * Checks whether `studio/dist/index.html` exists and is at least as recent as
 * `studio/index.html` and `studio/src/**` (500ms tolerance for coarse mtimes).
 */
export function isStudioDistFresh(studioRoot: string): StudioDistCheck {
  const distDir = path.join(studioRoot, 'dist');
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    return { available: false, fresh: false, distDir, reason: 'missing' };
  }
  let distMtime = 0;
  try {
    distMtime = fs.statSync(indexHtml).mtimeMs;
  } catch {
    return { available: false, fresh: false, distDir, reason: 'missing' };
  }
  let srcNewest = 0;
  const entryHtml = path.join(studioRoot, 'index.html');
  try {
    if (fs.existsSync(entryHtml)) {
      srcNewest = Math.max(srcNewest, fs.statSync(entryHtml).mtimeMs);
    }
  } catch {
    // ignore
  }
  const srcDir = path.join(studioRoot, 'src');
  if (fs.existsSync(srcDir)) {
    srcNewest = Math.max(srcNewest, findNewestMtimeMs(srcDir));
  }
  if (srcNewest > distMtime + 500) {
    return { available: true, fresh: false, distDir, reason: 'stale' };
  }
  return { available: true, fresh: true, distDir, reason: 'fresh' };
}

function sendStaticFile(
  res: http.ServerResponse,
  filePath: string,
  method: string,
  relPath: string
): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
  } catch {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  const contentType = STATIC_MIME_MAP[ext] || 'application/octet-stream';
  const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const isHtml = ext === '.html';
  const isHashedAsset = normalizedRel.startsWith('assets/');
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Length': String(stat.size),
    'Cache-Control': isHtml
      ? 'no-cache'
      : isHashedAsset
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600',
  };
  if (isHtml) {
    headers['Content-Security-Policy'] = STUDIO_STATIC_HTML_CSP;
  }
  res.writeHead(200, headers);
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  });
  stream.pipe(res);
  return true;
}

/**
 * Serves prebuilt Vite static assets from `studio/dist/` directly from the sidecar.
 * Returns `true` if the response was handled (200/400/403), or `false` to fall through to 404.
 */
export function serveStaticUiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  distDir: string
): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (pathname === '/api' || pathname.startsWith('/api/') || pathname === '/mcp') {
    return false;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    const body = JSON.stringify({ error: 'Malformed URL encoding' });
    res.writeHead(400, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body)),
    });
    res.end(body);
    return true;
  }

  const trimmed = decoded.replace(/^\/+/, '');
  const rel = trimmed || 'index.html';

  let resolved: string;
  try {
    resolved = resolveContainedPath(distDir, rel, {
      label: 'static UI asset',
      allowRoot: false,
      rejectSymlinkLeaf: true,
      statusCode: 403,
    });
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode || 403;
    const body = JSON.stringify({ error: err instanceof Error ? err.message : 'Forbidden' });
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body)),
    });
    res.end(body);
    return true;
  }

  if (sendStaticFile(res, resolved, method, rel)) {
    return true;
  }

  // Missing explicit file (e.g. /assets/missing.js) -> let caller emit 404
  if (path.extname(rel)) {
    return false;
  }

  // SPA fallback for client routes (e.g. /, /review)
  const indexHtml = path.join(distDir, 'index.html');
  return sendStaticFile(res, indexHtml, method, 'index.html');
}
