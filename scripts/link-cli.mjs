import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rawToolRoot = path.resolve(__dirname, '..');
const toolRoot = (() => {
  try {
    return fs.realpathSync(rawToolRoot);
  } catch {
    return rawToolRoot;
  }
})();
const binFile = path.join(toolRoot, 'bin', 'mise-maker.mjs');

try {
  fs.chmodSync(binFile, 0o755);
} catch {
  // ignore on Windows or restricted filesystems
}

function writeInstallPointer() {
  const cacheRoot = process.env.MISE_MAKER_CACHE
    ? path.resolve(process.env.MISE_MAKER_CACHE.replace(/^~(?=[/\\]|$)/, os.homedir()))
    : path.join(os.homedir(), '.cache', 'mise-maker');
  const pointerPath = path.join(cacheRoot, 'install.json');
  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmp = `${pointerPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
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
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

try {
  writeInstallPointer();
} catch {
  // non-fatal
}

function runNpmLink() {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return spawnSync(comspec, ['/d', '/s', '/c', 'npm link'], {
      cwd: toolRoot,
      stdio: 'pipe',
      encoding: 'utf-8',
      windowsHide: true,
    });
  }
  return spawnSync('npm', ['link'], {
    cwd: toolRoot,
    stdio: 'pipe',
    encoding: 'utf-8',
  });
}

const res = runNpmLink();

if (res.status === 0) {
  console.log('[mise-maker] Linked global `mise-maker` CLI command.');
} else {
  const errLine = (res.stderr || res.error?.message || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  console.log(
    '[mise-maker] Recorded local install pointer in ~/.cache/mise-maker/install.json (skipped global `npm link` — run `npm link` manually if you want `mise-maker` on PATH).'
  );
  if (errLine) {
    console.log(`[mise-maker] npm link note: ${errLine}`);
  }
}

console.log(
  '[mise-maker] Setup complete! Start Studio with `npm start` (or `mise-maker` from any game folder).'
);
console.log(
  '[mise-maker] JS/TS demos (Cinder Hop, Ashenvale Chronicles, Sunstone Keep) are ready to Play; Hexbound (.NET 8+), Lantern Ward (Rust/Cargo), and Driftline (Unity 6) can be inspected right away and played when their native toolchains are installed.'
);
