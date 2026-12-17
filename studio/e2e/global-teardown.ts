import fs from 'node:fs';

export default async function globalTeardown(): Promise<void> {
  const cacheDir = process.env.MISE_MAKER_PW_CACHE_DIR;
  if (cacheDir && fs.existsSync(cacheDir)) {
    try {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    } catch {
      // ignore Windows transient locks on teardown
    }
  }
}
