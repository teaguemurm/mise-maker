#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 6)) {
  console.error(
    `[mise-maker] Node.js >= 22.6.0 is required (found v${process.versions.node}). Please upgrade Node.js and retry.`
  );
  process.exit(1);
}

const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(path.dirname(selfPath), '..');
const cliTsPath = path.join(toolRoot, 'studio', 'server', 'cli.ts');

const child = spawn(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', cliTsPath, ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: process.env,
  }
);

child.on('error', (err) => {
  console.error(`[mise-maker] Failed to launch CLI: ${err.message}`);
  process.exit(1);
});

const forwardSignal = (sig) => {
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill(sig);
    } catch {
      // ignore
    }
  }
};
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('exit', (code, signal) => {
  if (signal === 'SIGINT' || signal === 'SIGTERM') {
    process.exit(0);
  }
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
