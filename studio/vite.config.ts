import type http from 'node:http';
import { defineConfig, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = Number(process.env.STUDIO_API_PORT || 4174);

function createSidecarProxy(target: string): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    configure(proxy) {
      proxy.on('error', (err, _req, res) => {
        if (!res || !('writeHead' in res)) return;
        const httpRes = res as http.ServerResponse;
        if (httpRes.headersSent || httpRes.writableEnded) return;
        const code = (err as NodeJS.ErrnoException)?.code || 'ECONNREFUSED';
        const body = JSON.stringify({
          error: `Mise Maker sidecar API is unreachable on ${target} (${code}). It may still be starting or restarting.`,
        });
        httpRes.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(body)),
          'Cache-Control': 'no-cache',
        });
        httpRes.end(body);
      });
    },
  };
}

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: [
      'three',
      'three/examples/jsm/controls/OrbitControls.js',
      'three/examples/jsm/loaders/GLTFLoader.js',
      'three/examples/jsm/loaders/FBXLoader.js',
      'three/examples/jsm/loaders/OBJLoader.js',
    ],
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.VITE_PORT || process.env.STUDIO_UI_PORT || 5173),
    proxy: {
      '/api': createSidecarProxy(`http://127.0.0.1:${API_PORT}`),
      '/mcp': createSidecarProxy(`http://127.0.0.1:${API_PORT}`),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three/')) return 'vendor-three';
          if (id.includes('node_modules/react-dom/') || id.includes('node_modules/react/')) return 'vendor-react';
          return undefined;
        },
      },
    },
  },
});
