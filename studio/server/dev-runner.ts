import { spawn } from 'node:child_process';
import { STUDIO_ROOT, tryResolveGameDir } from './config.ts';

const extraArgs = process.argv.slice(2);
const gameDir = tryResolveGameDir(extraArgs);
const env: NodeJS.ProcessEnv = { ...process.env };
const sidecarArgs = [
  '--watch-path=server',
  '--watch-path=src/shared',
  '--watch-preserve-output',
  '--experimental-strip-types',
  'server/index.ts',
];

if (gameDir) {
  env.STUDIO_GAME_DIR = gameDir;
  sidecarArgs.push('--game-dir', gameDir);
  console.log(`[director-console] Launching Studio for game: ${gameDir}`);
} else {
  delete env.STUDIO_GAME_DIR;
  console.log('[director-console] Starting in launcher mode (no active project yet) -> http://127.0.0.1:5173');
}

const sidecar = spawn(
  process.execPath,
  sidecarArgs,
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
