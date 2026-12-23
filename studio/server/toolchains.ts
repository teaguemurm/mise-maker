import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectPreflightResult, ToolchainCheck, ToolchainReport } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { findInstalledGodotBinary } from './godotEditor.ts';

const execFileAsync = promisify(execFile);

let cachedReport: ToolchainReport | null = null;
let inflightProbe: Promise<ToolchainReport> | null = null;

function parseMajor(raw: string | null): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d+)\./);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function runVersionProbe(cmd: string, args: string[]): string | null {
  try {
    const res = spawnSync(cmd, args, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 2500,
    });
    if (res.error || res.status !== 0) return null;
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    return out || 'installed';
  } catch {
    return null;
  }
}

function probeDotnet(): ToolchainCheck {
  const sdks = runVersionProbe('dotnet', ['--list-sdks']);
  if (sdks) {
    let bestVersion: string | null = null;
    let bestMajor: number | null = null;
    for (const line of sdks.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+\.\d+\.\d+[^\s]*)/);
      if (!m) continue;
      const maj = parseMajor(m[1]);
      if (maj !== null && (bestMajor === null || maj > bestMajor)) {
        bestMajor = maj;
        bestVersion = m[1];
      }
    }
    if (bestVersion) {
      return { installed: true, version: bestVersion, majorVersion: bestMajor };
    }
  }
  const v = runVersionProbe('dotnet', ['--version']);
  if (!v) return { installed: false, version: null, majorVersion: null };
  const first = v.split(/\r?\n/)[0].trim();
  return { installed: true, version: first, majorVersion: parseMajor(first) };
}

function probeSimple(cmd: string, args = ['--version']): ToolchainCheck {
  const out = runVersionProbe(cmd, args);
  if (!out) return { installed: false, version: null, majorVersion: null };
  const first = out.split(/\r?\n/)[0].trim();
  const verMatch = first.match(/v?(\d+\.\d+(?:\.\d+)?)/);
  const version = verMatch ? verMatch[1] : first;
  return { installed: true, version, majorVersion: parseMajor(version) };
}

async function runVersionProbeAsync(cmd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      encoding: 'utf-8',
      timeout: 2500,
      windowsHide: true,
    });
    const out = `${stdout || ''}\n${stderr || ''}`.trim();
    return out || 'installed';
  } catch {
    return null;
  }
}

async function probeDotnetAsync(): Promise<ToolchainCheck> {
  const sdks = await runVersionProbeAsync('dotnet', ['--list-sdks']);
  if (sdks) {
    let bestVersion: string | null = null;
    let bestMajor: number | null = null;
    for (const line of sdks.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+\.\d+\.\d+[^\s]*)/);
      if (!m) continue;
      const maj = parseMajor(m[1]);
      if (maj !== null && (bestMajor === null || maj > bestMajor)) {
        bestMajor = maj;
        bestVersion = m[1];
      }
    }
    if (bestVersion) {
      return { installed: true, version: bestVersion, majorVersion: bestMajor };
    }
  }
  const v = await runVersionProbeAsync('dotnet', ['--version']);
  if (!v) return { installed: false, version: null, majorVersion: null };
  const first = v.split(/\r?\n/)[0].trim();
  return { installed: true, version: first, majorVersion: parseMajor(first) };
}

async function probeSimpleAsync(cmd: string, args = ['--version']): Promise<ToolchainCheck> {
  const out = await runVersionProbeAsync(cmd, args);
  if (!out) return { installed: false, version: null, majorVersion: null };
  const first = out.split(/\r?\n/)[0].trim();
  const verMatch = first.match(/v?(\d+\.\d+(?:\.\d+)?)/);
  const version = verMatch ? verMatch[1] : first;
  return { installed: true, version, majorVersion: parseMajor(version) };
}

/**
 * Non-blocking parallel toolchain probe with in-flight deduplication.
 * Warms `cachedReport` so sync callers (`checkProjectPreflight`) never block the HTTP event loop.
 */
export async function probeToolchainsAsync(forceRefresh = false): Promise<ToolchainReport> {
  if (cachedReport && !forceRefresh) return cachedReport;
  if (inflightProbe && !forceRefresh) return inflightProbe;
  const platform = process.platform;
  const nodeVer = process.version.replace(/^v/, '');
  const run = async (): Promise<ToolchainReport> => {
    const [dotnet, cargo, godotPath, wingetOut, brewOut] = await Promise.all([
      probeDotnetAsync(),
      probeSimpleAsync('cargo'),
      probeSimpleAsync('godot'),
      platform === 'win32' ? runVersionProbeAsync('winget', ['--version']) : Promise.resolve(null),
      platform === 'darwin' ? runVersionProbeAsync('brew', ['--version']) : Promise.resolve(null),
    ]);
    let godot = godotPath;
    if (!godot.installed) {
      const discovered = findInstalledGodotBinary({ platform, skipPath: true });
      if (discovered) {
        godot = { installed: true, version: discovered.version, majorVersion: discovered.majorVersion };
      }
    }
    cachedReport = {
      platform,
      node: { installed: true, version: nodeVer, majorVersion: parseMajor(nodeVer) },
      dotnet,
      cargo,
      godot,
      hasWinget: platform === 'win32' && Boolean(wingetOut),
      hasBrew: platform === 'darwin' && Boolean(brewOut),
    };
    return cachedReport;
  };
  inflightProbe = run().finally(() => {
    inflightProbe = null;
  });
  return inflightProbe;
}

export function probeToolchains(forceRefresh = false): ToolchainReport {
  if (cachedReport && !forceRefresh) return cachedReport;
  const platform = process.platform;
  const nodeVer = process.version.replace(/^v/, '');
  let godot = probeSimple('godot');
  if (!godot.installed) {
    const discovered = findInstalledGodotBinary({ platform, skipPath: true });
    if (discovered) {
      godot = { installed: true, version: discovered.version, majorVersion: discovered.majorVersion };
    }
  }
  cachedReport = {
    platform,
    node: { installed: true, version: nodeVer, majorVersion: parseMajor(nodeVer) },
    dotnet: probeDotnet(),
    cargo: probeSimple('cargo'),
    godot,
    hasWinget: platform === 'win32' && Boolean(runVersionProbe('winget', ['--version'])),
    hasBrew: platform === 'darwin' && Boolean(runVersionProbe('brew', ['--version'])),
  };
  return cachedReport;
}

function detectRequiredDotnetMajor(gameDir: string): number {
  try {
    const entries = fs.readdirSync(gameDir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isFile() && ent.name.toLowerCase().endsWith('.csproj')) {
        const text = fs.readFileSync(path.join(gameDir, ent.name), 'utf-8');
        const m = text.match(/<TargetFramework>net(\d+)\./i);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n)) return n;
        }
      }
    }
  } catch {
    // fallback
  }
  return 8;
}

function isUnityRepo(gameDir: string): boolean {
  return (
    fs.existsSync(path.join(gameDir, 'ProjectSettings', 'ProjectVersion.txt')) ||
    (fs.existsSync(path.join(gameDir, 'Assets')) && fs.existsSync(path.join(gameDir, 'Packages', 'manifest.json')))
  );
}

export function checkProjectPreflight(
  ctx: ResolvedStudioContext,
  opts: { report?: ToolchainReport; forceRefresh?: boolean } = {}
): ProjectPreflightResult {
  const report = opts.report || probeToolchains(Boolean(opts.forceRefresh));
  const playCmd = ctx.config.commands?.play;
  const setupCmd = ctx.config.commands?.setup;

  if (!playCmd || playCmd.length === 0) {
    if (ctx.config.engine === 'unity' || isUnityRepo(ctx.gameDir)) {
      return {
        status: 'editor-managed',
        runtimeLabel: 'Unity Editor',
        title: 'Play Mode runs inside Unity Editor',
        detail:
          'Press Play in the Unity Editor — MiseBridge.cs connects live captures, console errors, and perf telemetry automatically.',
      };
    }
    if (ctx.config.engine === 'godot') {
      return {
        status: 'editor-managed',
        runtimeLabel: 'Godot Editor',
        title: 'Run the game inside Godot Editor',
        detail:
          'Press Play in Godot Editor (or configure commands.play in studio.config.json to launch from Studio).',
      };
    }
    return {
      status: 'editor-managed',
      runtimeLabel: 'Manual launch',
      title: 'No play command configured',
      detail:
        'Set commands.play in studio.config.json (or launch the game from its engine editor) to use the Play button.',
    };
  }

  const binName = path.basename(playCmd[0]).toLowerCase().replace(/\.(cmd|exe|bat)$/i, '');
  const isJsPkgMgr = binName === 'npm' || binName === 'pnpm' || binName === 'yarn' || binName === 'bun';

  if (isJsPkgMgr) {
    const pkgPath = path.join(ctx.gameDir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      return {
        status: 'missing-deps',
        runtimeLabel: 'Node.js',
        title: 'Project not scaffolded yet (package.json missing)',
        detail: `No package.json found in ${ctx.gameDir}. Paste the Kickoff Prompt into your coding agent to scaffold the game first.`,
      };
    }
    if (!fs.existsSync(path.join(ctx.gameDir, 'node_modules'))) {
      let hasDeps = false;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        hasDeps =
          Object.keys(pkg.dependencies || {}).length > 0 || Object.keys(pkg.devDependencies || {}).length > 0;
      } catch {
        hasDeps = false;
      }
      if (hasDeps) {
        const cmd = setupCmd && setupCmd.length > 0 ? setupCmd : [binName, 'install'];
        return {
          status: 'missing-deps',
          runtimeLabel: 'Node.js',
          installedVersion: report.node.version,
          title: 'Dependencies not installed (node_modules missing)',
          detail: `Run "${cmd.join(' ')}" to install packages before launching ${ctx.config.title}.`,
          installHintCmd: cmd.join(' '),
          setupCmd: cmd,
          setupMode: setupCmd && setupCmd.length > 0 ? 'custom-setup' : 'deps',
          setupLabel: `Run ${cmd.join(' ')}`,
        };
      }
    }
    return {
      status: 'ready',
      runtimeLabel: 'Node.js',
      installedVersion: report.node.version,
      title: 'Ready to play',
      detail: `Node.js ${report.node.version || ''} detected.`,
    };
  }

  if (binName === 'dotnet') {
    const reqMajor = detectRequiredDotnetMajor(ctx.gameDir);
    const hasCompatibleSdk =
      report.dotnet.installed && (report.dotnet.majorVersion === null || report.dotnet.majorVersion >= reqMajor);

    if (!hasCompatibleSdk) {
      const hintCmd =
        report.platform === 'win32'
          ? `winget install Microsoft.DotNet.SDK.${reqMajor}`
          : report.platform === 'darwin'
            ? 'brew install --cask dotnet-sdk'
            : `curl -sSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel ${reqMajor}.0`;
      const autoCmd = report.hasWinget
        ? [
            'winget',
            'install',
            '--id',
            `Microsoft.DotNet.SDK.${reqMajor}`,
            '-e',
            '--accept-package-agreements',
            '--accept-source-agreements',
          ]
        : undefined;
      return {
        status: 'missing-runtime',
        runtimeLabel: `.NET ${reqMajor} SDK`,
        requiredVersion: `${reqMajor}.0+`,
        installedVersion: report.dotnet.version,
        title: report.dotnet.installed
          ? `.NET ${reqMajor}+ SDK required (found ${report.dotnet.version})`
          : `.NET ${reqMajor} SDK is required to play ${ctx.config.title}`,
        detail:
          'Install the .NET SDK to launch the live C# + MonoGame window. All Mise Maker tabs (Assets, Tuning, Balance, Simulations, World & Scene) still work without it.',
        docsUrl: 'https://dotnet.microsoft.com/download',
        installHintCmd: hintCmd,
        ...(autoCmd
          ? {
              setupCmd: autoCmd,
              setupMode: 'runtime-install' as const,
              setupLabel: `Install via ${autoCmd[0]}`,
            }
          : {}),
      };
    }

    const assetsJson = path.join(ctx.gameDir, 'obj', 'project.assets.json');
    if (!fs.existsSync(assetsJson)) {
      const cmd = setupCmd && setupCmd.length > 0 ? setupCmd : ['dotnet', 'restore'];
      return {
        status: 'missing-deps',
        runtimeLabel: `.NET ${reqMajor} SDK`,
        installedVersion: report.dotnet.version,
        title: 'NuGet packages not restored yet',
        detail: `Run "${cmd.join(' ')}" once to fetch MonoGame packages before launching (or press Play to let dotnet restore automatically).`,
        installHintCmd: cmd.join(' '),
        setupCmd: cmd,
        setupMode: setupCmd && setupCmd.length > 0 ? 'custom-setup' : 'deps',
        setupLabel: `Run ${cmd.join(' ')}`,
      };
    }

    return {
      status: 'ready',
      runtimeLabel: `.NET ${reqMajor} SDK`,
      installedVersion: report.dotnet.version,
      title: 'Ready to play',
      detail: `.NET SDK ${report.dotnet.version || ''} detected.`,
    };
  }

  if (binName === 'cargo') {
    if (!report.cargo.installed) {
      const hintCmd =
        report.platform === 'win32'
          ? 'winget install Rustlang.Rustup'
          : report.platform === 'darwin'
            ? 'brew install rustup-init && rustup-init -y'
            : "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh";
      const autoCmd = report.hasWinget
        ? [
            'winget',
            'install',
            '--id',
            'Rustlang.Rustup',
            '-e',
            '--accept-package-agreements',
            '--accept-source-agreements',
          ]
        : undefined;
      return {
        status: 'missing-runtime',
        runtimeLabel: 'Rust / Cargo',
        installedVersion: null,
        title: `Rust / Cargo is required to play ${ctx.config.title}`,
        detail:
          'Install Rust via rustup (https://rustup.rs) to launch the native Bevy window. All Mise Maker tabs still work without it.',
        docsUrl: 'https://rustup.rs',
        installHintCmd: hintCmd,
        ...(autoCmd
          ? {
              setupCmd: autoCmd,
              setupMode: 'runtime-install' as const,
              setupLabel: 'Install via winget',
            }
          : {}),
      };
    }
    return {
      status: 'ready',
      runtimeLabel: 'Rust / Cargo',
      installedVersion: report.cargo.version,
      title: 'Ready to play',
      detail: `Cargo ${report.cargo.version || ''} detected.`,
    };
  }

  if (binName === 'godot' || binName === 'godot4') {
    if (!report.godot.installed) {
      return {
        status: 'missing-runtime',
        runtimeLabel: 'Godot 4',
        installedVersion: null,
        title: `Godot 4 CLI is required to launch ${ctx.config.title}`,
        detail: 'Install Godot 4 and ensure `godot` is in PATH or /Applications/Godot.app (or launch directly from the Godot Editor).',
        docsUrl: 'https://godotengine.org/download',
        installHintCmd:
          report.platform === 'darwin'
            ? 'brew install --cask godot'
            : report.platform === 'win32'
              ? 'winget install GodotEngine.GodotEngine'
              : 'Install Godot 4 from https://godotengine.org/download or your distro package manager',
      };
    }
    return {
      status: 'ready',
      runtimeLabel: 'Godot 4',
      installedVersion: report.godot.version,
      title: 'Ready to play',
      detail: `Godot ${report.godot.version || '4'} detected.`,
    };
  }

  return {
    status: 'ready',
    runtimeLabel: binName,
    title: 'Ready to play',
    detail: `Configured play command: ${playCmd.join(' ')}`,
    ...(setupCmd && setupCmd.length > 0
      ? {
          setupCmd,
          setupMode: 'custom-setup' as const,
          setupLabel: `Run ${setupCmd.join(' ')}`,
        }
      : {}),
  };
}
