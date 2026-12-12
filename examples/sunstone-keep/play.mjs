import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5184);

// Locate Three.js installed in studio/node_modules/three so the 3D demo runs 100% offline
const THREE_CANDIDATES = [
  path.resolve(ROOT, '../../studio/node_modules/three'),
  path.resolve(process.cwd(), 'studio/node_modules/three'),
];
const THREE_ROOT = THREE_CANDIDATES.find((d) => fs.existsSync(d)) || null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
};

function serveFile(res, fullPath) {
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer((req, res) => {
  const urlPath = new URL(req.url || '/', `http://127.0.0.1:${PORT}`).pathname;

  if (urlPath.startsWith('/vendor/three/') && THREE_ROOT) {
    const sub = urlPath.slice('/vendor/three/'.length);
    const full = path.resolve(THREE_ROOT, sub);
    if (full !== THREE_ROOT && !full.startsWith(THREE_ROOT + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    serveFile(res, full);
    return;
  }

  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const full = path.resolve(ROOT, rel);
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  serveFile(res, full);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[Sunstone Keep 3D] Playable at http://127.0.0.1:${PORT}`);
  console.log('[Sunstone Keep 3D] Live scene sync connected to Director Console (127.0.0.1:4174/api/scene/events).');
});
