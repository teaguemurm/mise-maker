import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface InstalledUnityEditor {
  binaryPath: string;
  /** On macOS, the enclosing `.app` bundle path (used with `open -na`). */
  appPath?: string;
  version: string | null;
}

export interface OpenUnityEditorResult {
  ok: boolean;
  action: 'focused' | 'launched' | 'launched_hub' | 'not_installed' | 'error';
  message: string;
  editorPath?: string;
  version?: string | null;
}

/**
 * Reads `ProjectSettings/ProjectVersion.txt` and extracts `m_EditorVersion`.
 */
export function readUnityProjectVersion(gameDir: string): string | null {
  try {
    const versionFile = path.join(gameDir, 'ProjectSettings', 'ProjectVersion.txt');
    if (!fs.existsSync(versionFile)) return null;
    const raw = fs.readFileSync(versionFile, 'utf-8');
    const m = raw.match(/^\s*m_EditorVersion:\s*([^\r\n]+)$/m);
    const ver = m?.[1]?.trim();
    return ver || null;
  } catch {
    return null;
  }
}

function compareUnityVersionsDesc(a: string, b: string): number {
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

function editorCandidateForVersion(
  hubRoot: string,
  version: string,
  platform: NodeJS.Platform
): InstalledUnityEditor | null {
  if (platform === 'darwin') {
    const appPath = path.join(hubRoot, version, 'Unity.app');
    const binaryPath = path.join(appPath, 'Contents', 'MacOS', 'Unity');
    if (fs.existsSync(binaryPath)) return { binaryPath, appPath, version };
    return null;
  }
  if (platform === 'win32') {
    const binaryPath = path.join(hubRoot, version, 'Editor', 'Unity.exe');
    if (fs.existsSync(binaryPath)) return { binaryPath, version };
    return null;
  }
  const binaryPath = path.join(hubRoot, version, 'Editor', 'Unity');
  if (fs.existsSync(binaryPath)) return { binaryPath, version };
  return null;
}

/**
 * Finds an installed Unity Editor binary, preferring `preferredVersion` from
 * `ProjectSettings/ProjectVersion.txt` and otherwise selecting the newest installed version.
 */
export function findInstalledUnityEditor(
  preferredVersion?: string | null,
  opts?: { platform?: NodeJS.Platform; hubRoot?: string }
): InstalledUnityEditor | null {
  const platform = opts?.platform ?? process.platform;
  const hubRoots: string[] = [];
  if (opts?.hubRoot) {
    hubRoots.push(opts.hubRoot);
  } else if (platform === 'darwin') {
    hubRoots.push('/Applications/Unity/Hub/Editor', path.join(os.homedir(), 'Applications', 'Unity', 'Hub', 'Editor'));
  } else if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    hubRoots.push(path.join(pf, 'Unity', 'Hub', 'Editor'));
  } else {
    hubRoots.push(path.join(os.homedir(), 'Unity', 'Hub', 'Editor'), '/opt/Unity/Hub/Editor');
  }

  const found: InstalledUnityEditor[] = [];
  for (const root of hubRoots) {
    if (!fs.existsSync(root)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const cand = editorCandidateForVersion(root, ent.name, platform);
      if (cand) found.push(cand);
    }
  }

  if (preferredVersion) {
    const exact = found.find((c) => c.version === preferredVersion);
    if (exact) return exact;
  }

  if (found.length > 0) {
    found.sort((a, b) => compareUnityVersionsDesc(a.version || '', b.version || ''));
    return found[0];
  }

  // Standalone (non-Hub) fallback locations
  if (!opts?.hubRoot) {
    if (platform === 'darwin') {
      const appPath = '/Applications/Unity/Unity.app';
      const binaryPath = path.join(appPath, 'Contents', 'MacOS', 'Unity');
      if (fs.existsSync(binaryPath)) return { binaryPath, appPath, version: null };
    } else if (platform === 'win32') {
      const pf = process.env.ProgramFiles || 'C:\\Program Files';
      const binaryPath = path.join(pf, 'Unity', 'Editor', 'Unity.exe');
      if (fs.existsSync(binaryPath)) return { binaryPath, version: null };
    } else {
      const binaryPath = '/opt/unity/Editor/Unity';
      if (fs.existsSync(binaryPath)) return { binaryPath, version: null };
    }
  }

  return null;
}

export function findUnityHubPath(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'darwin') {
    const p = '/Applications/Unity Hub.app';
    return fs.existsSync(p) ? p : null;
  }
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const p = path.join(pf, 'Unity Hub', 'Unity Hub.exe');
    return fs.existsSync(p) ? p : null;
  }
  for (const p of ['/usr/bin/unityhub', '/usr/local/bin/unityhub', path.join(os.homedir(), 'Applications', 'UnityHub.AppImage')]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function hasUnityProjectLockfile(gameDir: string): boolean {
  try {
    return fs.existsSync(path.join(gameDir, 'Temp', 'UnityLockfile'));
  } catch {
    return false;
  }
}

interface RunningUnityState {
  openForProject: boolean;
  anyUnityRunning: boolean;
  matchingAppPath?: string;
}

function matchesProjectPathInCmdLine(line: string, resolvedLower: string): boolean {
  const escaped = resolvedLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:-projectPath\\s+["']?|^|["'\\s])${escaped}(?:["'\\s/\\\\]|$)`, 'i');
  return re.test(line);
}

async function detectRunningUnity(gameDir: string, liveConnected = false): Promise<RunningUnityState> {
  const resolved = path.resolve(gameDir);
  const resolvedLower = resolved.toLowerCase();
  const hasLock = hasUnityProjectLockfile(resolved);

  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'args='], {
        timeout: 2500,
        maxBuffer: 8 * 1024 * 1024,
      });
      const lines = stdout.split('\n');
      let anyUnityRunning = false;
      let openForProject = false;
      let matchingAppPath: string | undefined;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const isUnityEditorProc =
          process.platform === 'darwin'
            ? /\/Unity\.app\/Contents\/MacOS\/Unity(\s|$)/.test(line)
            : /\/Editor\/Unity(\s|$)/.test(line);
        if (!isUnityEditorProc || /\s-batchmode(\s|$)/.test(line)) continue;
        anyUnityRunning = true;

        const appMatch = line.match(/^(.+?\/Unity\.app)\/Contents\/MacOS\/Unity/);
        if (matchesProjectPathInCmdLine(line, resolvedLower)) {
          openForProject = true;
          if (appMatch) matchingAppPath = appMatch[1];
          break;
        }
        if (!matchingAppPath && appMatch) {
          matchingAppPath = appMatch[1];
        }
      }

      if (!openForProject && anyUnityRunning && liveConnected) {
        openForProject = true;
      }

      return { openForProject, anyUnityRunning, matchingAppPath };
    } catch {
      return { openForProject: liveConnected || hasLock, anyUnityRunning: liveConnected || hasLock };
    }
  }

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Get-CimInstance Win32_Process -Filter "Name=\'Unity.exe\'" | Select-Object -ExpandProperty CommandLine',
        ],
        { timeout: 3000 }
      );
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const anyUnityRunning = lines.length > 0;
      const openForProject =
        lines.some((l) => matchesProjectPathInCmdLine(l, resolvedLower)) ||
        (anyUnityRunning && liveConnected);
      return { openForProject, anyUnityRunning };
    } catch {
      return { openForProject: liveConnected || hasLock, anyUnityRunning: liveConnected || hasLock };
    }
  }

  return { openForProject: liveConnected || hasLock, anyUnityRunning: liveConnected || hasLock };
}

async function focusUnityWindow(gameDir: string, matchingAppPath?: string): Promise<boolean> {
  const folderName = path.basename(path.resolve(gameDir));

  if (process.platform === 'darwin') {
    try {
      // `open -a` brings Unity to foreground cleanly without requiring macOS Accessibility permissions.
      if (matchingAppPath && fs.existsSync(matchingAppPath)) {
        await execFileAsync('open', ['-a', matchingAppPath], { timeout: 3000 });
      } else {
        await execFileAsync('open', ['-a', 'Unity'], { timeout: 3000 });
      }
      // Best-effort: raise the specific project window if multiple Unity instances are open.
      // Pass folderName via osascript argv instead of string interpolation to prevent AppleScript injection.
      const script = `on run argv
        set targetName to item 1 of argv
        tell application "System Events"
          set uProcs to (every process whose name is "Unity")
          repeat with p in uProcs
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
        $folder = $env:MISE_UNITY_FOLDER
        $procs = Get-Process Unity -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
        $target = $procs | Where-Object { $_.MainWindowTitle.IndexOf($folder, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1
        if (-not $target) { $target = $procs | Select-Object -First 1 }
        if ($target) {
          [WinFocus]::ShowWindow($target.MainWindowHandle, 9) | Out-Null
          [WinFocus]::SetForegroundWindow($target.MainWindowHandle) | Out-Null
        }
      `;
      await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], {
        timeout: 3000,
        env: { ...process.env, MISE_UNITY_FOLDER: folderName },
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  // Linux best-effort window focus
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
 * If Unity Editor already has `gameDir` open, switches focus to the Unity Editor window.
 * Otherwise, launches the matching (or newest installed) Unity Editor directly to `-projectPath <gameDir>`.
 */
export async function focusOrOpenUnityEditor(
  gameDir: string,
  opts?: { liveConnected?: boolean }
): Promise<OpenUnityEditorResult> {
  const resolvedDir = path.resolve(gameDir);
  const running = await detectRunningUnity(resolvedDir, Boolean(opts?.liveConnected));

  if (running.openForProject) {
    const focused = await focusUnityWindow(resolvedDir, running.matchingAppPath);
    if (focused) {
      return {
        ok: true,
        action: 'focused',
        message: 'Switched to Unity Editor.',
      };
    }
  }

  const preferredVersion = readUnityProjectVersion(resolvedDir);
  const editor = findInstalledUnityEditor(preferredVersion);
  if (editor) {
    try {
      if (process.platform === 'darwin' && editor.appPath) {
        const child = spawn('open', ['-na', editor.appPath, '--args', '-projectPath', resolvedDir], {
          detached: true,
          stdio: 'ignore',
        });
        child.on('error', () => {});
        child.unref();
      } else {
        const child = spawn(editor.binaryPath, ['-projectPath', resolvedDir], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.on('error', () => {});
        child.unref();
      }
      const verLabel = editor.version ? `Unity ${editor.version}` : 'Unity Editor';
      return {
        ok: true,
        action: 'launched',
        message: `Launching ${verLabel} for ${path.basename(resolvedDir)}…`,
        editorPath: editor.binaryPath,
        version: editor.version,
      };
    } catch (err) {
      return {
        ok: false,
        action: 'error',
        message: `Failed to launch Unity Editor: ${err instanceof Error ? err.message : String(err)}`,
        editorPath: editor.binaryPath,
        version: editor.version,
      };
    }
  }

  const hubPath = findUnityHubPath();
  if (hubPath) {
    try {
      if (process.platform === 'darwin') {
        const child = spawn('open', ['-a', hubPath], { detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
      } else {
        const child = spawn(hubPath, [], { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => {});
        child.unref();
      }
      return {
        ok: true,
        action: 'launched_hub',
        message: 'Opened Unity Hub (no Unity Editor version installed under Hub/Editor yet).',
      };
    } catch {
      // fall through to not_installed
    }
  }

  return {
    ok: false,
    action: 'not_installed',
    message:
      'Unity Editor was not found in standard Unity Hub locations. Install an Editor in Unity Hub or open this project folder directly in Unity.',
    version: preferredVersion,
  };
}
