import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

function serveStudioDirsPlugin(): Plugin {
  return {
    name: 'mise-maker-static-dirs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawPath = (req.url || '/').split('?')[0];
        let pathname: string;
        try {
          pathname = decodeURIComponent(rawPath);
        } catch {
          return next();
        }
        const subRoot = pathname.startsWith('/assets/')
          ? path.join(ROOT, 'assets')
          : pathname.startsWith('/data/')
            ? path.join(ROOT, 'data')
            : null;
        if (!subRoot) {
          return next();
        }
        const candidate = path.resolve(ROOT, pathname.replace(/^\/+/, ''));
        if (!fs.existsSync(candidate) || !fs.existsSync(subRoot)) {
          return next();
        }
        let realRoot: string;
        let realFile: string;
        try {
          realRoot = fs.realpathSync(subRoot);
          realFile = fs.realpathSync(candidate);
        } catch {
          return next();
        }
        if (!realFile.startsWith(realRoot + path.sep) || !fs.statSync(realFile).isFile()) {
          return next();
        }
        const ext = path.extname(realFile).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(realFile).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveStudioDirsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5184,
    strictPort: false,
  },
});
