import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface InstalledGodotBinary {
  binaryPath: string;
  /** On macOS, the enclosing `.app` bundle path (used with `open -na`). */
  appPath?: string;
  version: string | null;
  majorVersion: number | null;
  source: 'path' | 'bundle' | 'standard';
}

export interface OpenGodotEditorResult {
  ok: boolean;
  action: 'focused' | 'launched' | 'not_installed' | 'error';
  message: string;
  editorPath?: string;
  version?: string | null;
}

export interface GodotProjectMeta {
  name?: string;
  features?: string[];
  mainScene?: string;
}

function parseGodotVersion(raw: string | null): { version: string | null; majorVersion: number | null } {
  if (!raw) return { version: null, majorVersion: null };
  const first = raw.split(/\r?\n/)[0].trim();
  const m = first.match(/(\d+\.\d+(?:\.\d+)?)/);
  if (!m) return { version: null, majorVersion: null };
  const version = m[1];
  const majMatch = version.match(/^(\d+)\./);
  const majorVersion = majMatch ? Number(majMatch[1]) : null;
  return { version, majorVersion: Number.isFinite(majorVersion) ? majorVersion : null };
}

function probeGodotVersionSync(binaryPath: string): { version: string | null; majorVersion: number | null } {
  try {
    const res = spawnSync(binaryPath, ['--version'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 2500,
      windowsHide: true,
    });
    if (res.error || res.status !== 0) return { version: null, majorVersion: null };
    return parseGodotVersion(`${res.stdout || ''}\n${res.stderr || ''}`.trim());
  } catch {
    return { version: null, majorVersion: null };
  }
}

function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return db - da;
  }
  return b.localeCompare(a);
}

function candidateFromMacApp(appPath: string): InstalledGodotBinary | null {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  if (!fs.existsSync(macOsDir)) return null;
  const preferredBins = ['Godot', 'godot', 'Godot_mono'];
  for (const binName of preferredBins) {
    const binPath = path.join(macOsDir, binName);
    if (fs.existsSync(binPath)) {
      const { version, majorVersion } = probeGodotVersionSync(binPath);
      return { binaryPath: binPath, appPath, version, majorVersion, source: 'bundle' };
    }
  }
  try {
    for (const ent of fs.readdirSync(macOsDir, { withFileTypes: true })) {
      if (ent.isFile() && /godot/i.test(ent.name)) {
        const binPath = path.join(macOsDir, ent.name);
        const { version, majorVersion } = probeGodotVersionSync(binPath);
        return { binaryPath: binPath, appPath, version, majorVersion, source: 'bundle' };
      }
    }
  } catch {
    // ignore unreadable bundle
  }
  return null;
}

function collectCandidateBinaries(
  platform: NodeJS.Platform,
  extraCandidates: string[] = []
): Array<{ binaryPath: string; appPath?: string; source: 'path' | 'bundle' | 'standard' }> {
  const out: Array<{ binaryPath: string; appPath?: string; source: 'path' | 'bundle' | 'standard' }> = [];

  if (process.env.GODOT_BIN && fs.existsSync(process.env.GODOT_BIN)) {
    const envBin = path.resolve(process.env.GODOT_BIN);
    const appMatch = envBin.match(/^(.+?\.app)\/Contents\/MacOS\//i);
    out.push({ binaryPath: envBin, ...(appMatch ? { appPath: appMatch[1] } : {}), source: 'standard' });
  }

  for (const extra of extraCandidates) {
    if (!extra || !fs.existsSync(extra)) continue;
    const appMatch = extra.match(/^(.+?\.app)(?:\/|$)/i);
    if (extra.endsWith('.app') && platform === 'darwin') {
      const macBin = path.join(extra, 'Contents', 'MacOS', 'Godot');
      if (fs.existsSync(macBin)) {
        out.push({ binaryPath: macBin, appPath: extra, source: 'bundle' });
      }
    } else {
      out.push({ binaryPath: extra, ...(appMatch ? { appPath: appMatch[1] } : {}), source: 'standard' });
    }
  }

  if (platform === 'darwin') {
    for (const appsDir of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      if (!fs.existsSync(appsDir)) continue;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(appsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const godotApps = entries
        .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && /^Godot.*\.app$/i.test(e.name))
        .map((e) => e.name)
        .sort((a, b) => {
          // Prefer non-mono exact/newer Godot 4 app bundles
          const aMono = /mono/i.test(a) ? 1 : 0;
          const bMono = /mono/i.test(b) ? 1 : 0;
          if (aMono !== bMono) return aMono - bMono;
          return compareVersionsDesc(a, b);
        });
      for (const appName of godotApps) {
        const appPath = path.join(appsDir, appName);
        const macBin = path.join(appPath, 'Contents', 'MacOS', 'Godot');
        if (fs.existsSync(macBin)) {
          out.push({ binaryPath: macBin, appPath, source: 'bundle' });
        }
      }
    }
  } else if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const winDirs = [
      path.join(pf, 'Godot'),
      path.join(localAppData, 'Programs', 'Godot'),
      path.join(os.homedir(), 'scoop', 'apps', 'godot', 'current'),
    ];
    for (const dir of winDirs) {
      if (!fs.existsSync(dir)) continue;
      try {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (ent.isFile() && /^godot.*\.exe$/i.test(ent.name) && !/console/i.test(ent.name)) {
            out.push({ binaryPath: path.join(dir, ent.name), source: 'standard' });
          }
        }
      } catch {
        // ignore
      }
    }
    try {
      for (const ent of fs.readdirSync(pf, { withFileTypes: true })) {
        if (ent.isDirectory() && /^Godot/i.test(ent.name)) {
          const sub = path.join(pf, ent.name);
          for (const f of fs.readdirSync(sub, { withFileTypes: true })) {
            if (f.isFile() && /^godot.*\.exe$/i.test(f.name) && !/console/i.test(f.name)) {
              out.push({ binaryPath: path.join(sub, f.name), source: 'standard' });
            }
          }
        }
      }
    } catch {
      // ignore
    }
  } else {
    for (const p of [
      '/usr/bin/godot4',
      '/usr/bin/godot',
      '/usr/local/bin/godot4',
      '/usr/local/bin/godot',
      '/snap/bin/godot-4',
      '/snap/bin/godot',
    ]) {
      if (fs.existsSync(p)) {
        out.push({ binaryPath: p, source: 'standard' });
      }
    }
  }

  return out;
}

/**
 * Discovers an installed Godot 4 binary across PATH, GODOT_BIN, macOS app bundles,
 * Windows install locations, and Linux standard binary paths.
 */
export function findInstalledGodotBinary(opts?: {
  platform?: NodeJS.Platform;
  extraCandidates?: string[];
  skipPath?: boolean;
}): InstalledGodotBinary | null {
  const platform = opts?.platform ?? process.platform;

  if (!opts?.skipPath) {
    for (const cmd of ['godot', 'godot4']) {
      const { version, majorVersion } = probeGodotVersionSync(cmd);
      if (version !== null) {
        return { binaryPath: cmd, version, majorVersion, source: 'path' };
      }
    }
  }

  const candidates = collectCandidateBinaries(platform, opts?.extraCandidates);
  const resolved: InstalledGodotBinary[] = [];
  const seen = new Set<string>();

  for (const cand of candidates) {
    const key = path.resolve(cand.binaryPath);
    if (seen.has(key)) continue;
    seen.add(key);

    if (platform === 'darwin' && cand.appPath && cand.binaryPath.endsWith(path.join('MacOS', 'Godot'))) {
      const fromApp = candidateFromMacApp(cand.appPath);
      if (fromApp) {
        resolved.push(fromApp);
        continue;
      }
    }

    const { version, majorVersion } = probeGodotVersionSync(cand.binaryPath);
    resolved.push({
      binaryPath: cand.binaryPath,
      ...(cand.appPath ? { appPath: cand.appPath } : {}),
      version,
      majorVersion,
      source: cand.source,
    });
  }

  if (resolved.length === 0) return null;

  resolved.sort((a, b) => {
    const a4 = a.majorVersion === 4 ? 1 : 0;
    const b4 = b.majorVersion === 4 ? 1 : 0;
    if (a4 !== b4) return b4 - a4;
    return compareVersionsDesc(a.version || '', b.version || '');
  });

  return resolved[0];
}

/**
 * Parses basic metadata (`config/name`, `config/features`, `run/main_scene`) from `project.godot`.
 */
export function readGodotProjectMeta(gameDir: string): GodotProjectMeta | null {
  const projectFile = path.join(gameDir, 'project.godot');
  if (!fs.existsSync(projectFile)) return null;
  let text: string;
  try {
    text = fs.readFileSync(projectFile, 'utf-8');
  } catch {
    return null;
  }

  const meta: GodotProjectMeta = {};
  const nameMatch = text.match(/^config\/name="([^"]+)"/m);
  if (nameMatch?.[1]?.trim()) meta.name = nameMatch[1].trim();

  const mainSceneMatch = text.match(/^run\/main_scene="([^"]+)"/m);
  if (mainSceneMatch?.[1]?.trim()) meta.mainScene = mainSceneMatch[1].trim();

  const featuresMatch = text.match(/^config\/features=PackedStringArray\(([^)]*)\)/m);
  if (featuresMatch?.[1]) {
    meta.features = Array.from(featuresMatch[1].matchAll(/"([^"]+)"/g)).map((m) => m[1]);
  }

  return meta;
}

function matchesProjectPathInCmdLine(line: string, resolvedLower: string): boolean {
  const escaped = resolvedLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:--path\\s+["']?|^|["'\\s])${escaped}(?:["'\\s/\\\\]|$)`, 'i');
  return re.test(line);
}

interface RunningGodotState {
  openForProject: boolean;
  matchingAppPath?: string;
}

async function detectRunningGodotEditor(gameDir: string): Promise<RunningGodotState> {
  const resolvedLower = path.resolve(gameDir).toLowerCase();

  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'args='], {
        timeout: 2500,
        maxBuffer: 8 * 1024 * 1024,
      });
      for (const rawLine of stdout.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const isGodot = /godot/i.test(line) && /(?:^|\s)(?:--editor|-e)(?:\s|$)/.test(line);
        if (!isGodot) continue;
        if (matchesProjectPathInCmdLine(line, resolvedLower)) {
          const appMatch = line.match(/^(.+?\/Godot[^/]*\.app)\/Contents\/MacOS\//i);
          return { openForProject: true, ...(appMatch ? { matchingAppPath: appMatch[1] } : {}) };
        }
      }
      return { openForProject: false };
    } catch {
      return { openForProject: false };
    }
  }

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*Godot*' } | Select-Object -ExpandProperty CommandLine",
        ],
        { timeout: 3000, windowsHide: true }
      );
      const openForProject = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .some((l) => /(?:^|\s)(?:--editor|-e)(?:\s|$)/.test(l) && matchesProjectPathInCmdLine(l, resolvedLower));
      return { openForProject };
    } catch {
      return { openForProject: false };
    }
  }

  return { openForProject: false };
}

async function focusGodotWindow(gameDir: string, matchingAppPath?: string): Promise<boolean> {
  const folderName = path.basename(path.resolve(gameDir));

  if (process.platform === 'darwin') {
    try {
      if (matchingAppPath && fs.existsSync(matchingAppPath)) {
        await execFileAsync('open', ['-a', matchingAppPath], { timeout: 3000 });
      } else {
        await execFileAsync('open', ['-a', 'Godot'], { timeout: 3000 });
      }
      const script = `on run argv
        set targetName to item 1 of argv
        tell application "System Events"
          set gProcs to (every process whose name contains "Godot")
          repeat with p in gProcs
            repeat with w in windows of p
              if name of w contains targetName then
                set frontmost of p to true
                perform action "AXRaise" of w
                return "ok"
              end if
            end repeat
          end repeat
        end tell
      end run`;
      await execFileAsync('osascript', ['-e', script, '--', folderName], { timeout: 1500 }).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  if (process.platform === 'win32') {
    try {
      const psScript = `
        Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        public class WinFocus {
          [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
          [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        }
"@
        $folder = $env:MISE_GODOT_FOLDER
        $procs = Get-Process | Where-Object { $_.ProcessName -like '*Godot*' -and $_.MainWindowHandle -ne 0 }
        $target = $procs | Where-Object { $_.MainWindowTitle.IndexOf($folder, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1
        if (-not $target) { $target = $procs | Select-Object -First 1 }
        if ($target) {
          [WinFocus]::ShowWindow($target.MainWindowHandle, 9) | Out-Null
          [WinFocus]::SetForegroundWindow($target.MainWindowHandle) | Out-Null
        }
      `;
      await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], {
        timeout: 3000,
        env: { ...process.env, MISE_GODOT_FOLDER: folderName },
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  try {
    await execFileAsync('wmctrl', ['-a', folderName], { timeout: 2000 });
    return true;
  } catch {
    try {
      await execFileAsync('xdotool', ['search', '--name', '--', folderName, 'windowactivate'], { timeout: 2000 });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * If Godot Editor already has `gameDir` open, focuses its window.
 * Otherwise launches the discovered Godot 4 binary with `--editor --path <gameDir>`.
 */
export async function focusOrOpenGodotEditor(
  gameDir: string,
  _opts?: { liveConnected?: boolean }
): Promise<OpenGodotEditorResult> {
  const resolvedDir = path.resolve(gameDir);
  const running = await detectRunningGodotEditor(resolvedDir);

  if (running.openForProject) {
    const focused = await focusGodotWindow(resolvedDir, running.matchingAppPath);
    if (focused) {
      return {
        ok: true,
        action: 'focused',
        message: 'Switched to Godot Editor.',
      };
    }
  }

  const godot = findInstalledGodotBinary();
  if (!godot) {
    return {
      ok: false,
      action: 'not_installed',
      message:
        'Godot 4 was not found in PATH or standard application locations. Install Godot 4 from https://godotengine.org/download.',
    };
  }

  try {
    if (process.platform === 'darwin' && godot.appPath) {
      const child = spawn('open', ['-na', godot.appPath, '--args', '--editor', '--path', resolvedDir], {
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', () => {});
      child.unref();
    } else {
      const child = spawn(godot.binaryPath, ['--editor', '--path', resolvedDir], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
    }
    const verLabel = godot.version ? `Godot ${godot.version}` : 'Godot Editor';
    return {
      ok: true,
      action: 'launched',
      message: `Launching ${verLabel} for ${path.basename(resolvedDir)}…`,
      editorPath: godot.binaryPath,
      version: godot.version,
    };
  } catch (err) {
    return {
      ok: false,
      action: 'error',
      message: `Failed to launch Godot Editor: ${err instanceof Error ? err.message : String(err)}`,
      editorPath: godot.binaryPath,
      version: godot.version,
    };
  }
}
