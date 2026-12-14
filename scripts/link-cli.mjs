import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(__dirname, '..');
const binFile = path.join(toolRoot, 'bin', 'mise-maker.mjs');

try {
  fs.chmodSync(binFile, 0o755);
} catch {
  // ignore on Windows or restricted filesystems
}

function writeInstallPointer() {
  const cacheRoot = process.env.MISE_MAKER_CACHE
    ? path.resolve(process.env.MISE_MAKER_CACHE.replace(/^~(?=\/|$)/, os.homedir()))
    : path.join(os.homedir(), '.cache', 'mise-maker');
  const pointerPath = path.join(cacheRoot, 'install.json');
  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmp = `${pointerPath}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify(
      {
        toolRoot,
        nodeBin: process.execPath,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n',
    'utf-8'
  );
  fs.renameSync(tmp, pointerPath);
}

try {
  writeInstallPointer();
} catch {
  // non-fatal
}

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const res = spawnSync(npmCmd, ['link'], {
  cwd: toolRoot,
  stdio: 'pipe',
  encoding: 'utf-8',
  shell: process.platform === 'win32',
});

if (res.status === 0) {
  console.log('[mise-maker] Linked global `mise-maker` CLI command.');
} else {
  console.log(
    '[mise-maker] Recorded local install pointer in ~/.cache/mise-maker/install.json (skipped global `npm link` — run `npm link` manually if you want `mise-maker` on PATH).'
  );
}
