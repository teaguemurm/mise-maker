import { spawn } from 'node:child_process';
import { resolveGameDir, STUDIO_ROOT } from './config.ts';

const extraArgs = process.argv.slice(2);
const gameDir = resolveGameDir(extraArgs);
const env = { ...process.env, STUDIO_GAME_DIR: gameDir };

console.log(`[director-console] Launching Studio for game: ${gameDir}`);

const sidecar = spawn(
  process.execPath,
  ['--experimental-strip-types', 'server/index.ts', '--game-dir', gameDir],
  { cwd: STUDIO_ROOT, env, stdio: 'inherit' }
);

const viteBin = `${STUDIO_ROOT}/node_modules/.bin/vite`;
const ui = spawn(viteBin, ['--host', '127.0.0.1'], {
  cwd: STUDIO_ROOT,
  env,
  stdio: 'inherit',
});

function shutdown() {
  sidecar.kill('SIGTERM');
  ui.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

sidecar.on('exit', (code) => {
  if (code && code !== 0) {
    ui.kill('SIGTERM');
    process.exit(code);
  }
});
ui.on('exit', (code) => {
  sidecar.kill('SIGTERM');
  process.exit(code ?? 0);
});
