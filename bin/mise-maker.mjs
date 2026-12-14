#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(path.dirname(selfPath), '..');
const cliTsPath = path.join(toolRoot, 'studio', 'server', 'cli.ts');

const child = spawn(
  process.execPath,
  ['--experimental-strip-types', cliTsPath, ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: process.env,
  }
);

child.on('error', (err) => {
  console.error(`[mise-maker] Failed to launch CLI: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
