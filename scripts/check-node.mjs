#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number);

if (major < 22 || (major === 22 && minor < 6)) {
  console.error(
    `[mise-maker] Node.js >= 22.6.0 is required (found v${process.versions.node}).`
  );
  console.error(
    '[mise-maker] Please upgrade Node.js (e.g. https://nodejs.org/ or `nvm install 22`) and retry.'
  );
  process.exit(1);
}
