import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.tmj': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

/**
 * Serves <game-dir>/assets/* and <game-dir>/data/* straight from disk with no-store
 * so Mise Maker edits in Assets, Tuning, and World & Scene apply live on reload.
 */
function serveStudioDirsPlugin(): Plugin {
  return {
    name: 'mise-maker-static-dirs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '/').split('?')[0];
        if (!pathname.startsWith('/assets/') && !pathname.startsWith('/data/')) {
          return next();
        }
        const full = path.resolve(ROOT, pathname.replace(/^\/+/, ''));
        if (!full.startsWith(ROOT + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
          return next();
        }
        const ext = path.extname(full).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(full).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveStudioDirsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5181,
    strictPort: false,
  },
});
