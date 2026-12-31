import { readCanvasView } from './canvasView';
import { execFile } from 'node:child_process';
import { watch as fsWatch, type FSWatcher } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, type MenuItemConstructorOptions } from 'electron';
import {
  acquireDaemonStartupLock,
  buildWorkspaceFontExportZip,
  isAntielementDaemonHealthPayload,
  listProjects,
  readDaemonControlSecret,
  requestDaemonShutdown,
  shouldTakeOverDaemon,
  startDaemon,
  type DaemonHealthPayload,
  type DaemonInstance,
} from '@antielement/daemon';
import {
  APP_VERSION,
  DAEMON_PROTOCOL_VERSION,
  DEFAULT_DAEMON_PORT,
  ensureVibitHomeMigrated,
  getDaemonInfoPath,
  getGlobalHomeDir,
  getLegacyGlobalHomeDir,
  getSharedRuntimeDir,
  isNewerVersion,
  type AiHostConnectionState,
  type AiHostId,
  type AiHostIntegrationStatus,
  type AiHostsIntegrationStatus,
  type AppUpdateState,
  type CanvasViewRequest,
  type CopyPngToClipboardRequest,
  type DaemonDiagnostics,
  type DaemonInfo,
  type DaemonMcpHostStatus,
  type DesktopStatusSnapshot,
  type ExportArtifactRequest,
  type ExportWorkspaceFontRequest,
  type ExportWorkspaceFontResult,
  type PluginInstallResult,
  type PluginUninstallResult,
  type ProjectManifest,
  type ThumbnailLookupRequest,
  type ThumbnailRenderRequest,
} from '@antielement/shared';
import { probeRunningMcpProcessesByHost } from './antigravityProbe.js';
import {
  CODEX_PLUGIN_ID,
  installCodexPlugin,
  prepareCodexMarketplaceFiles,
  probeCodexStatus,
  uninstallCodexPlugin,
} from './codexPlugin.js';
import { copyFramePngToClipboard, exportArtifactNative } from './exporter.js';
import { replaceDirectorySafely } from './fsSafe.js';
import { configurePreviewIsolation } from './previewIsolation.js';
import { resolveDesktopUserDataOverride } from './profilePaths.js';
import {
  disposeThumbnailWorker,
  getCachedThumbnail,
  renderArtifactThumbnail,
} from './thumbnails.js';
import { createAppUpdater } from './updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);

type WindowCornerStyle = 'macos-tahoe' | 'macos-legacy' | 'default';

function getWindowCornerStyle(): WindowCornerStyle {
  if (process.platform !== 'darwin') {
    return 'default';
  }
  const darwinMajor = Number.parseInt(os.release().split('.')[0] ?? '0', 10);
  return darwinMajor >= 25 ? 'macos-tahoe' : 'macos-legacy';
}

let ownedDaemon: DaemonInstance | null = null;
let ensureInFlight: Promise<DesktopStatusSnapshot> | null = null;
let daemonDiscoveryWatcher: FSWatcher | null = null;
let daemonWatcherDebounce: NodeJS.Timeout | null = null;
let lastBroadcastDaemonKey: string | null = null;
const autoSyncedPluginVersionByHost: Record<AiHostId, string | null> = {
  antigravity: null,
  codex: null,
};
let appUpdater: ReturnType<typeof createAppUpdater> | null = null;
let cachedSystemFonts: string[] | null = null;
let systemFontsInFlight: Promise<string[]> | null = null;

async function queryOsInstalledFonts(): Promise<string[]> {
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync(
      'osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        'ObjC.import("AppKit"); var f = $.NSFontManager.sharedFontManager.availableFontFamilies; var a = []; for (var i = 0; i < f.count; i++) a.push(ObjC.unwrap(f.objectAtIndex(i))); JSON.stringify(a);',
      ],
      { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout.trim()) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  }

  if (process.platform === 'linux') {
    const { stdout } = await execFileAsync('fc-list', [':', 'family'], {
      timeout: 6000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const out: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      for (const part of line.split(',')) {
        const trimmed = part.trim();
        if (trimmed) out.push(trimmed);
      }
    }
    return out;
  }

  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families.Name',
      ],
      { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
    );
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return [];
}

async function listSystemFonts(): Promise<string[]> {
  if (cachedSystemFonts) {
    return cachedSystemFonts;
  }
  if (systemFontsInFlight) {
    return systemFontsInFlight;
  }
  systemFontsInFlight = (async () => {
    try {
      const raw = await queryOsInstalledFonts();
      const deduped = new Set<string>();
      for (const name of raw) {
        const clean = name.trim();
        if (!clean || clean.startsWith('.')) {
          continue;
        }
        deduped.add(clean);
      }
      const sorted = Array.from(deduped).sort((a, b) => a.localeCompare(b));
      if (sorted.length > 0) {
        cachedSystemFonts = sorted;
      }
      return sorted;
    } catch {
      return [];
    } finally {
      systemFontsInFlight = null;
    }
  })();
  return systemFontsInFlight;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function resolvePluginSourcePath(): Promise<string | null> {
  const appPath = app.getAppPath();
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'plugin') : null,
    path.resolve(__dirname, '../../../../plugin'),
    path.resolve(__dirname, '../../../plugin'),
    path.resolve(process.cwd(), 'plugin'),
    path.resolve(appPath, '../../plugin'),
    path.resolve(appPath, 'plugin'),
  ].filter((v): v is string => Boolean(v));

  for (const dir of candidates) {
    const hasManifest = await fileExists(path.join(dir, 'plugin.json'));
    const hasEntry =
      (await fileExists(path.join(dir, 'mcp-server', 'dist', 'index.mjs'))) ||
      (await fileExists(path.join(dir, 'mcp-server', 'dist', 'index.js')));
    if (hasManifest && hasEntry) {
      return dir;
    }
  }
  return null;
}

const BROWSER_EXTENSION_FILES = [
  'manifest.json',
  'icon.png',
  'background.js',
  'capture-page.js',
  'popup.html',
  'popup.js',
  'README.md',
] as const;

async function resolveBrowserExtensionSourcePath(): Promise<string | null> {
  const appPath = app.getAppPath();
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'browser-extension') : null,
    path.resolve(__dirname, '../../../../packages/browser-extension'),
    path.resolve(__dirname, '../../../packages/browser-extension'),
    path.resolve(process.cwd(), 'packages/browser-extension'),
    path.resolve(appPath, '../../packages/browser-extension'),
    path.resolve(appPath, 'packages/browser-extension'),
  ].filter((v): v is string => Boolean(v));

  for (const dir of candidates) {
    const hasManifest = await fileExists(path.join(dir, 'manifest.json'));
    const hasWorker = await fileExists(path.join(dir, 'background.js'));
    if (hasManifest && hasWorker) {
      return dir;
    }
  }
  return null;
}

async function prepareBrowserExtensionDir(): Promise<{
  ok: boolean;
  dir?: string;
  error?: string;
}> {
  const sourcePath = await resolveBrowserExtensionSourcePath();
  if (!sourcePath) {
    return { ok: false, error: 'Bundled browser extension files were not found.' };
  }

  const rootDir = getGlobalHomeDir();
  const targetDir = path.join(rootDir, 'browser-extension');
  await fs.mkdir(rootDir, { recursive: true });

  const stagingDir = path.join(rootDir, `.browser-extension.staging-${Date.now()}`);
  try {
    await fs.mkdir(stagingDir, { recursive: true });
    for (const fileName of BROWSER_EXTENSION_FILES) {
      const src = path.join(sourcePath, fileName);
      if (await fileExists(src)) {
        await fs.copyFile(src, path.join(stagingDir, fileName));
      }
    }
    await replaceDirectorySafely(stagingDir, targetDir);
    return { ok: true, dir: targetDir };
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to prepare browser extension folder.',
    };
  }
}

async function openBrowserExtensionDir(): Promise<{
  ok: boolean;
  dir?: string;
  error?: string;
}> {
  const prepared = await prepareBrowserExtensionDir();
  if (!prepared.ok || !prepared.dir) {
    return prepared;
  }
  const openErr = await shell.openPath(prepared.dir);
  if (openErr) {
    return { ok: false, dir: prepared.dir, error: openErr };
  }
  return { ok: true, dir: prepared.dir };
}

async function readPluginManifestVersion(dir: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(path.join(dir, 'plugin.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  } catch {
    return null;
  }
}

interface DaemonMcpHealthSnapshot {
  mcpLastSeenAt: string | null;
  mcpHosts: Record<AiHostId, DaemonMcpHostStatus> | null;
}

function emptyDaemonMcpHealth(): DaemonMcpHealthSnapshot {
  return { mcpLastSeenAt: null, mcpHosts: null };
}

async function probeAllHostsStatus(
  mcpHealth: DaemonMcpHealthSnapshot,
  opts?: { forceProcessProbe?: boolean },
): Promise<AiHostsIntegrationStatus> {
  const home = os.homedir();
  const pluginInstallPath = path.join(home, '.gemini', 'config', 'plugins', 'antielement-design');
  const pluginSourcePath = await resolvePluginSourcePath();

  const [hasManifest, hasMcpConfig, hasMjsEntry, hasJsEntry, installLstat] = await Promise.all([
    fileExists(path.join(pluginInstallPath, 'plugin.json')),
    fileExists(path.join(pluginInstallPath, 'mcp_config.json')),
    fileExists(path.join(pluginInstallPath, 'mcp-server', 'dist', 'index.mjs')),
    fileExists(path.join(pluginInstallPath, 'mcp-server', 'dist', 'index.js')),
    fs.lstat(pluginInstallPath).catch(() => null),
  ]);
  const pluginInstalled = hasManifest && hasMcpConfig && (hasMjsEntry || hasJsEntry);
  const pluginIsSymlink = Boolean(installLstat?.isSymbolicLink());

  const [pluginInstalledVersion, pluginBundledVersionRaw, resolvedInstallPath] = await Promise.all([
    pluginInstalled ? readPluginManifestVersion(pluginInstallPath) : Promise.resolve(null),
    pluginSourcePath ? readPluginManifestVersion(pluginSourcePath) : Promise.resolve(null),
    pluginIsSymlink ? fs.realpath(pluginInstallPath).catch(() => null) : Promise.resolve(null),
  ]);
  const pluginBundledVersion = pluginBundledVersionRaw ?? APP_VERSION;
  const pluginOutdated = Boolean(
    pluginInstalled &&
      !pluginIsSymlink &&
      pluginInstalledVersion &&
      pluginBundledVersion &&
      isNewerVersion(pluginBundledVersion, pluginInstalledVersion),
  );

  let pluginDisabled = false;
  try {
    const rawConfig = await fs.readFile(path.join(home, '.gemini', 'config', 'config.json'), 'utf8');
    const parsed = JSON.parse(rawConfig) as {
      plugins?: Record<string, { enabled?: boolean }>;
    };
    if (parsed?.plugins?.['antielement-design']?.enabled === false) {
      pluginDisabled = true;
    }
  } catch {
    // Missing or unreadable config.json means default enabled state when installed.
  }

  const agyLastSeenAt =
    mcpHealth.mcpHosts?.antigravity?.lastSeenAt ??
    (mcpHealth.mcpHosts ? null : mcpHealth.mcpLastSeenAt);
  const codexLastSeenAt = mcpHealth.mcpHosts?.codex?.lastSeenAt ?? null;

  let agyMcpConnected = Boolean(agyLastSeenAt);
  let agyVerificationSource: 'heartbeat' | 'process-probe' | 'none' = agyMcpConnected
    ? 'heartbeat'
    : 'none';
  let agyProcessPid: number | null = null;

  // Probe Codex offline first so we know whether process probing is useful for either host.
  const initialCodex = await probeCodexStatus({
    pluginSourcePath,
    pluginBundledVersion,
    mcpLastSeenAt: codexLastSeenAt,
    autoSyncedVersion: autoSyncedPluginVersionByHost.codex,
  });

  const needAgyProbe = pluginInstalled && !pluginDisabled && !agyMcpConnected;
  const needCodexProbe =
    initialCodex.pluginInstalled && !initialCodex.pluginDisabled && !initialCodex.mcpConnected;

  let codexStatus: AiHostIntegrationStatus = initialCodex;
  if (needAgyProbe || needCodexProbe) {
    const candidateDirs = [
      pluginInstallPath,
      resolvedInstallPath,
      pluginSourcePath,
      getSharedRuntimeDir(),
      path.join(getLegacyGlobalHomeDir(), 'runtime'),
    ].filter((dir): dir is string => Boolean(dir));
    const byHost = await probeRunningMcpProcessesByHost({
      candidateDirs,
      force: opts?.forceProcessProbe,
    });
    if (needAgyProbe && byHost.antigravity.running) {
      agyMcpConnected = true;
      agyVerificationSource = 'process-probe';
      agyProcessPid = byHost.antigravity.pid;
    }
    if (needCodexProbe && byHost.codex.running) {
      codexStatus = {
        ...initialCodex,
        state: 'connected',
        mcpConnected: true,
        mcpVerificationSource: 'process-probe',
        mcpProcessPid: byHost.codex.pid,
      };
    }
  }

  let agyState: AiHostConnectionState = 'needs-restart';
  if (!pluginInstalled) {
    agyState = 'not-installed';
  } else if (pluginDisabled) {
    agyState = 'disabled';
  } else if (agyMcpConnected) {
    agyState = 'connected';
  }

  const antigravityStatus: AiHostIntegrationStatus = {
    host: 'antigravity',
    state: agyState,
    pluginInstalled,
    pluginDisabled,
    pluginInstallPath,
    pluginSourcePath,
    pluginInstalledVersion,
    pluginBundledVersion,
    pluginOutdated,
    pluginIsSymlink,
    pluginAutoSyncedVersion: autoSyncedPluginVersionByHost.antigravity,
    mcpConnected: agyMcpConnected,
    mcpLastSeenAt: agyLastSeenAt,
    mcpVerificationSource: agyVerificationSource,
    mcpProcessPid: agyProcessPid,
  };

  return {
    antigravity: antigravityStatus,
    codex: codexStatus,
  };
}

async function readCurrentDaemonMcpHealth(): Promise<DaemonMcpHealthSnapshot> {
  try {
    const raw = await fs.readFile(getDaemonInfoPath(), 'utf8');
    const info = JSON.parse(raw) as DaemonInfo;
    const res = await fetch(`http://${info.host}:${info.port}/healthz`, {
      signal: AbortSignal.timeout(600),
    });
    if (!res.ok) {
      return emptyDaemonMcpHealth();
    }
    const json = (await res.json()) as {
      mcpLastSeenAt?: string | null;
      mcpHosts?: Record<AiHostId, DaemonMcpHostStatus>;
    };
    if (!isAntielementDaemonHealthPayload(json)) {
      return emptyDaemonMcpHealth();
    }
    return {
      mcpLastSeenAt: json.mcpLastSeenAt ?? null,
      mcpHosts: json.mcpHosts ?? null,
    };
  } catch {
    return emptyDaemonMcpHealth();
  }
}

async function installAntigravityPlugin(): Promise<PluginInstallResult> {
  const sourcePath = await resolvePluginSourcePath();
  if (!sourcePath) {
    return {
      ok: false,
      host: 'antigravity',
      error: 'Bundled vibit plugin files were not found.',
    };
  }

  const pluginsRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins');
  const installPath = path.join(pluginsRoot, 'antielement-design');
  await fs.mkdir(pluginsRoot, { recursive: true });

  // Preserve valid dev symlink when running directly from the local repository.
  try {
    const stat = await fs.lstat(installPath);
    if (stat.isSymbolicLink()) {
      const [resolvedTarget, resolvedSource] = await Promise.all([
        fs.realpath(installPath),
        fs.realpath(sourcePath),
      ]);
      if (resolvedTarget === resolvedSource) {
        await fs.chmod(path.join(installPath, 'bin', 'start-mcp.sh'), 0o755).catch(() => {});
        const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth());
        return {
          ok: true,
          host: 'antigravity',
          mode: 'symlink-preserved',
          installPath,
          status: hosts.antigravity,
          hosts,
        };
      }
    }
  } catch {
    // Target does not exist yet or dangling symlink — proceed to clean copy.
  }

  // Best-effort cleanup of stale staging directories from interrupted installs.
  try {
    const rootEntries = await fs.readdir(pluginsRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (entry.isDirectory() && entry.name.startsWith('.antielement-design-staging-')) {
        await fs
          .rm(path.join(pluginsRoot, entry.name), {
            recursive: true,
            force: true,
            maxRetries: 3,
            retryDelay: 80,
          })
          .catch(() => {});
      }
    }
  } catch {
    // Ignore stale staging cleanup failures.
  }

  const stagingPath = path.join(pluginsRoot, `.antielement-design-staging-${Date.now()}`);
  try {
    await fs.mkdir(path.join(stagingPath, 'bin'), { recursive: true });
    await fs.mkdir(path.join(stagingPath, 'mcp-server', 'dist'), { recursive: true });

    await Promise.all([
      fs.copyFile(path.join(sourcePath, 'plugin.json'), path.join(stagingPath, 'plugin.json')),
      fs.copyFile(
        path.join(sourcePath, 'bin', 'start-mcp.sh'),
        path.join(stagingPath, 'bin', 'start-mcp.sh'),
      ),
      fs.cp(path.join(sourcePath, 'rules'), path.join(stagingPath, 'rules'), { recursive: true }),
      fs.cp(path.join(sourcePath, 'skills'), path.join(stagingPath, 'skills'), { recursive: true }),
    ]);

    const cmdLauncherSrc = path.join(sourcePath, 'bin', 'start-mcp.cmd');
    if (await fileExists(cmdLauncherSrc)) {
      await fs.copyFile(cmdLauncherSrc, path.join(stagingPath, 'bin', 'start-mcp.cmd'));
    }

    const studioCliSrc = path.join(sourcePath, 'bin', 'studio-cli.mjs');
    if (await fileExists(studioCliSrc)) {
      const studioCliDest = path.join(stagingPath, 'bin', 'studio-cli.mjs');
      await fs.copyFile(studioCliSrc, studioCliDest);
      if (process.platform !== 'win32') {
        await fs.chmod(studioCliDest, 0o755).catch(() => {});
      }
    }

    if (process.platform === 'win32') {
      const winMcpConfig = {
        mcpServers: {
          studio: {
            command: 'cmd.exe',
            args: ['/d', '/c', '${PLUGIN_ROOT}\\bin\\start-mcp.cmd'],
          },
        },
      };
      await fs.writeFile(
        path.join(stagingPath, 'mcp_config.json'),
        `${JSON.stringify(winMcpConfig, null, 2)}\n`,
        'utf8',
      );
    } else {
      await fs.copyFile(
        path.join(sourcePath, 'mcp_config.json'),
        path.join(stagingPath, 'mcp_config.json'),
      );
    }

    if (app.isPackaged) {
      await fs.writeFile(
        path.join(stagingPath, 'bin', 'desktop-exec-path.txt'),
        `${process.execPath}\n`,
        'utf8',
      );
    }

    const mjsSrc = path.join(sourcePath, 'mcp-server', 'dist', 'index.mjs');
    const jsSrc = path.join(sourcePath, 'mcp-server', 'dist', 'index.js');
    if (await fileExists(mjsSrc)) {
      const destMjs = path.join(stagingPath, 'mcp-server', 'dist', 'index.mjs');
      await fs.copyFile(mjsSrc, destMjs);
      if (process.platform !== 'win32') {
        await fs.chmod(destMjs, 0o755);
      }
    } else if (await fileExists(jsSrc)) {
      const destJs = path.join(stagingPath, 'mcp-server', 'dist', 'index.js');
      await fs.copyFile(jsSrc, destJs);
      if (process.platform !== 'win32') {
        await fs.chmod(destJs, 0o755);
      }
    } else {
      throw new Error('Bundled MCP server entrypoint is missing.');
    }

    const paneSrc = path.join(sourcePath, 'mcp-server', 'dist', 'studio-pane.html');
    if (await fileExists(paneSrc)) {
      await fs.copyFile(paneSrc, path.join(stagingPath, 'mcp-server', 'dist', 'studio-pane.html'));
    }

    const assetsSrc = path.join(sourcePath, 'assets');
    if (await fileExists(assetsSrc)) {
      await fs.cp(assetsSrc, path.join(stagingPath, 'assets'), { recursive: true });
    }

    if (process.platform !== 'win32') {
      await fs.chmod(path.join(stagingPath, 'bin', 'start-mcp.sh'), 0o755);
    }
    await replaceDirectorySafely(stagingPath, installPath);

    const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth());
    if (hosts.antigravity.pluginInstalled && !hosts.antigravity.pluginOutdated) {
      autoSyncedPluginVersionByHost.antigravity = null;
    }
    return {
      ok: true,
      host: 'antigravity',
      mode: 'copied',
      installPath,
      status: hosts.antigravity,
      hosts,
    };
  } catch (err) {
    console.error('[install-plugin:antigravity] failed:', err);
    await fs
      .rm(stagingPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      .catch(() => {});
    return {
      ok: false,
      host: 'antigravity',
      error: err instanceof Error ? err.message : 'Failed to install Antigravity plugin.',
    };
  }
}

async function installCodexHostPlugin(): Promise<PluginInstallResult> {
  const sourcePath = await resolvePluginSourcePath();
  if (!sourcePath) {
    return {
      ok: false,
      host: 'codex',
      error: 'Bundled vibit plugin files were not found.',
    };
  }
  const bundledVersion = (await readPluginManifestVersion(sourcePath)) ?? APP_VERSION;
  try {
    const res = await installCodexPlugin({
      sourcePath,
      version: bundledVersion,
      packagedExecPath: app.isPackaged ? process.execPath : null,
    });
    const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth());
    if (res.ok && hosts.codex.pluginInstalled && !hosts.codex.pluginOutdated) {
      autoSyncedPluginVersionByHost.codex = null;
    }
    return {
      ...res,
      status: hosts.codex,
      hosts,
    };
  } catch (err) {
    console.error('[install-plugin:codex] failed:', err);
    const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth()).catch(() => undefined);
    return {
      ok: false,
      host: 'codex',
      status: hosts?.codex,
      hosts,
      error: err instanceof Error ? err.message : 'Failed to install Codex plugin.',
    };
  }
}

async function installHostPlugin(host: AiHostId = 'antigravity'): Promise<PluginInstallResult> {
  if (host === 'codex') {
    return installCodexHostPlugin();
  }
  return installAntigravityPlugin();
}

async function uninstallHostPlugin(host: AiHostId): Promise<PluginUninstallResult> {
  if (host === 'codex') {
    try {
      const res = await uninstallCodexPlugin();
      const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth());
      autoSyncedPluginVersionByHost.codex = null;
      return {
        ok: res.ok,
        host: 'codex',
        hosts,
        ...(res.error ? { error: res.error } : {}),
      };
    } catch (err) {
      console.error('[uninstall-plugin:codex] failed:', err);
      const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth()).catch(
        () => undefined,
      );
      return {
        ok: false,
        host: 'codex',
        hosts,
        error: err instanceof Error ? err.message : 'Failed to uninstall Codex plugin.',
      };
    }
  }

  return {
    ok: false,
    host,
    error: `Uninstall is not supported for host "${host}".`,
  };
}

function sanitizeDaemonInfoForRenderer(info: DaemonInfo): DaemonInfo {
  return {
    pid: info.pid,
    port: info.port,
    host: info.host,
    startedAt: info.startedAt,
    version: info.version,
    ...(info.sessionToken ? { sessionToken: info.sessionToken } : {}),
    ...(info.instanceId ? { instanceId: info.instanceId } : {}),
    ...(info.protocolVersion !== undefined ? { protocolVersion: info.protocolVersion } : {}),
    ...(info.mode ? { mode: info.mode } : {}),
  };
}

async function attachSessionTokenForRenderer(info: DaemonInfo): Promise<DaemonInfo> {
  if (info.sessionToken) {
    return sanitizeDaemonInfoForRenderer(info);
  }
  if (
    ownedDaemon &&
    ownedDaemon.info.pid === info.pid &&
    (!info.instanceId ||
      !ownedDaemon.info.instanceId ||
      ownedDaemon.info.instanceId === info.instanceId) &&
    ownedDaemon.info.sessionToken
  ) {
    return sanitizeDaemonInfoForRenderer({
      ...info,
      sessionToken: ownedDaemon.info.sessionToken,
    });
  }
  const secret = await readDaemonControlSecret();
  if (
    secret &&
    secret.pid === info.pid &&
    (!info.instanceId || secret.instanceId === info.instanceId) &&
    secret.sessionToken
  ) {
    return sanitizeDaemonInfoForRenderer({
      ...info,
      sessionToken: secret.sessionToken,
    });
  }
  return sanitizeDaemonInfoForRenderer(info);
}

function buildDisconnectedDiagnostics(): DaemonDiagnostics {
  return {
    ownership: 'disconnected',
    pid: null,
    port: null,
    version: null,
    protocolVersion: null,
    expectedProtocolVersion: DAEMON_PROTOCOL_VERSION,
    mode: null,
    instanceId: null,
    startedAt: null,
    protocolOutdated: false,
    activeMcpClients: [],
  };
}

function buildConnectedDiagnostics(
  info: DaemonInfo,
  health: Partial<DaemonHealthPayload>,
): DaemonDiagnostics {
  const remoteProto =
    typeof health.protocolVersion === 'number' && Number.isInteger(health.protocolVersion)
      ? health.protocolVersion
      : typeof info.protocolVersion === 'number'
        ? info.protocolVersion
        : 1;
  const isOwned = Boolean(
    ownedDaemon &&
      ((ownedDaemon.info.instanceId &&
        (health.instanceId ?? info.instanceId) === ownedDaemon.info.instanceId) ||
        (ownedDaemon.info.pid === (health.pid ?? info.pid) &&
          ownedDaemon.info.port === (health.port ?? info.port))),
  );
  const decision = shouldTakeOverDaemon(
    {
      protocolVersion: remoteProto,
      version: health.version ?? info.version,
    },
    {
      protocolVersion: DAEMON_PROTOCOL_VERSION,
      version: APP_VERSION,
    },
  );
  return {
    ownership: isOwned ? 'owned' : decision.takeover ? 'legacy' : 'shared',
    pid: health.pid ?? info.pid ?? null,
    port: health.port ?? info.port ?? null,
    version: health.version ?? info.version ?? null,
    protocolVersion: remoteProto,
    expectedProtocolVersion: DAEMON_PROTOCOL_VERSION,
    mode: health.mode ?? info.mode ?? null,
    instanceId: health.instanceId ?? info.instanceId ?? null,
    startedAt: health.startedAt ?? info.startedAt ?? null,
    protocolOutdated: decision.takeover,
    activeMcpClients: Array.isArray(health.mcpClients) ? health.mcpClients : [],
  };
}

function broadcastDaemonChanged(info: DaemonInfo | null): void {
  const safeInfo = info ? sanitizeDaemonInfoForRenderer(info) : null;
  const key = safeInfo
    ? `${safeInfo.host}:${safeInfo.port}:${safeInfo.pid}:${safeInfo.instanceId ?? ''}:${safeInfo.sessionToken ?? ''}`
    : 'none';
  if (key === lastBroadcastDaemonKey) {
    return;
  }
  lastBroadcastDaemonKey = key;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('antielement:daemon-changed', safeInfo);
    }
  }
}

async function readRawDaemonInfoFromDisk(): Promise<DaemonInfo | null> {
  try {
    const raw = await fs.readFile(getDaemonInfoPath(), 'utf8');
    const parsed = JSON.parse(raw) as DaemonInfo;
    return await attachSessionTokenForRenderer(parsed);
  } catch {
    return null;
  }
}

function startDaemonDiscoveryWatcher(): void {
  if (daemonDiscoveryWatcher) {
    return;
  }
  const watchDir = getGlobalHomeDir();
  void fs
    .mkdir(watchDir, { recursive: true })
    .then(() => {
      if (daemonDiscoveryWatcher) {
        return;
      }
      const watcher = fsWatch(watchDir, { persistent: false }, (_eventType, filename) => {
        const name = typeof filename === 'string' ? filename : '';
        if (
          name &&
          name !== 'daemon.json' &&
          !name.startsWith('daemon.json') &&
          name !== 'daemon-control.json' &&
          !name.startsWith('daemon-control.json')
        ) {
          return;
        }
        if (daemonWatcherDebounce) {
          clearTimeout(daemonWatcherDebounce);
        }
        daemonWatcherDebounce = setTimeout(() => {
          daemonWatcherDebounce = null;
          void readRawDaemonInfoFromDisk().then((nextInfo) => {
            broadcastDaemonChanged(nextInfo);
          });
        }, 150);
        daemonWatcherDebounce.unref?.();
      });
      watcher.on('error', () => {
        try {
          watcher.close();
        } catch {
          // Ignore watcher close errors.
        }
        if (daemonDiscoveryWatcher === watcher) {
          daemonDiscoveryWatcher = null;
        }
      });
      watcher.unref?.();
      daemonDiscoveryWatcher = watcher;
    })
    .catch(() => {});
}

function stopDaemonDiscoveryWatcher(): void {
  if (daemonWatcherDebounce) {
    clearTimeout(daemonWatcherDebounce);
    daemonWatcherDebounce = null;
  }
  if (daemonDiscoveryWatcher) {
    try {
      daemonDiscoveryWatcher.close();
    } catch {
      // Ignore watcher close errors.
    }
    daemonDiscoveryWatcher = null;
  }
}

interface InternalProbeResult {
  snapshot: DesktopStatusSnapshot;
  daemonAlive: boolean;
  rawInfo?: DaemonInfo;
  health?: DaemonHealthPayload;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function isConnRefusedError(err: unknown): boolean {
  const queue: unknown[] = [err];
  const seen = new Set<unknown>();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    if (typeof cur === 'object') {
      const obj = cur as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
      if (obj.name === 'TimeoutError' || obj.name === 'AbortError') {
        return false;
      }
      if (obj.code === 'ECONNREFUSED' || obj.code === 'ENOTFOUND' || obj.code === 'EHOSTUNREACH') {
        return true;
      }
      if (typeof obj.message === 'string' && /\bECONNREFUSED\b/i.test(obj.message)) {
        return true;
      }
      if (obj.cause) queue.push(obj.cause);
    }
  }
  return false;
}

async function probeDaemonStatusInternal(opts?: {
  forceProcessProbe?: boolean;
}): Promise<InternalProbeResult> {
  const daemonInfoPath = getDaemonInfoPath();
  let info: DaemonInfo;

  try {
    const raw = await fs.readFile(daemonInfoPath, 'utf8');
    info = JSON.parse(raw) as DaemonInfo;
  } catch (error) {
    const hosts = await probeAllHostsStatus(emptyDaemonMcpHealth(), opts);
    const diagnostics = buildDisconnectedDiagnostics();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        daemonAlive: false,
        snapshot: {
          state: 'disconnected',
          diagnostics,
          projects: [],
          hosts,
          error: `Daemon discovery file not found at ${daemonInfoPath}`,
        },
      };
    }
    return {
      daemonAlive: false,
      snapshot: {
        state: 'error',
        diagnostics,
        projects: [],
        hosts,
        error: error instanceof Error ? error.message : 'Failed to read daemon.json',
      },
    };
  }

  const safeInfo = await attachSessionTokenForRenderer(info);
  const baseUrl = `http://${info.host}:${info.port}`;

  // Step 1: Strictly isolate liveness check (/healthz) from business API fetches (/api/projects).
  let healthJson: DaemonHealthPayload;
  try {
    const healthRes = await fetch(`${baseUrl}/healthz`, {
      signal: AbortSignal.timeout(1_200),
    });
    if (!healthRes.ok) {
      const aliveByPid = isPidAlive(info.pid);
      return {
        daemonAlive: aliveByPid,
        rawInfo: info,
        snapshot: {
          state: aliveByPid ? 'error' : 'disconnected',
          daemonInfo: safeInfo,
          diagnostics: buildDisconnectedDiagnostics(),
          projects: [],
          hosts: await probeAllHostsStatus(emptyDaemonMcpHealth(), opts),
          error: `Daemon healthz returned HTTP ${healthRes.status}`,
        },
      };
    }

    healthJson = (await healthRes.json()) as DaemonHealthPayload;
    if (!isAntielementDaemonHealthPayload(healthJson)) {
      return {
        daemonAlive: false,
        rawInfo: info,
        snapshot: {
          state: 'disconnected',
          daemonInfo: safeInfo,
          diagnostics: buildDisconnectedDiagnostics(),
          projects: [],
          hosts: await probeAllHostsStatus(emptyDaemonMcpHealth(), opts),
          error: `Port ${info.port} is occupied by another service`,
        },
      };
    }
  } catch (error) {
    // If /healthz timed out (not ECONNREFUSED) while the PID is still alive, fail-closed:
    // keep daemonAlive = true so ensureDaemonRunning NEVER launches a second Daemon.
    const aliveUnknown = !isConnRefusedError(error) && isPidAlive(info.pid);
    return {
      daemonAlive: aliveUnknown,
      rawInfo: info,
      snapshot: {
        state: aliveUnknown ? 'error' : 'disconnected',
        daemonInfo: safeInfo,
        diagnostics: buildDisconnectedDiagnostics(),
        projects: [],
        hosts: await probeAllHostsStatus(emptyDaemonMcpHealth(), opts),
        error: error instanceof Error ? error.message : 'Daemon unreachable',
      },
    };
  }

  // Step 2: /healthz confirmed an alive vibit Daemon. Any subsequent /api/projects timeout
  // or error MUST keep daemonAlive = true so we never start a duplicate Daemon.
  const diagnostics = buildConnectedDiagnostics(info, healthJson);
  const hostsPromise = probeAllHostsStatus(
    {
      mcpLastSeenAt: healthJson.mcpLastSeenAt ?? null,
      mcpHosts: healthJson.mcpHosts ?? null,
    },
    opts,
  );
  try {
    const [hosts, projectsRes] = await Promise.all([
      hostsPromise,
      fetch(`${baseUrl}/api/projects`, {
        signal: AbortSignal.timeout(2_500),
      }),
    ]);
    if (!projectsRes.ok) {
      return {
        daemonAlive: true,
        rawInfo: info,
        health: healthJson,
        snapshot: {
          state: 'error',
          daemonInfo: safeInfo,
          diagnostics,
          projects: [],
          hosts,
          error: `Daemon /api/projects returned HTTP ${projectsRes.status}`,
        },
      };
    }

    const data = (await projectsRes.json()) as { projects?: ProjectManifest[] };
    return {
      daemonAlive: true,
      rawInfo: info,
      health: healthJson,
      snapshot: {
        state: 'connected',
        daemonInfo: safeInfo,
        diagnostics,
        projects: Array.isArray(data.projects) ? data.projects : [],
        hosts,
      },
    };
  } catch (error) {
    const hosts = await hostsPromise.catch(() => probeAllHostsStatus(emptyDaemonMcpHealth(), opts));
    return {
      daemonAlive: true,
      rawInfo: info,
      health: healthJson,
      snapshot: {
        state: 'error',
        daemonInfo: safeInfo,
        diagnostics,
        projects: [],
        hosts,
        error: error instanceof Error ? error.message : 'Daemon /api/projects timed out',
      },
    };
  }
}

async function probeDaemonStatus(opts?: {
  forceProcessProbe?: boolean;
}): Promise<DesktopStatusSnapshot> {
  const result = await probeDaemonStatusInternal(opts);
  return result.snapshot;
}

async function startEmbeddedDaemon(): Promise<DaemonInstance> {
  const envPort = process.env.ANTIELEMENT_DAEMON_PORT;
  const parsedPort = envPort ? Number.parseInt(envPort, 10) : NaN;
  const preferredPort =
    Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_DAEMON_PORT;

  // startDaemon handles sequential port fallback (preferredPort, +1, ..., +20, then ephemeral 0)
  // for both EADDRINUSE and Windows excluded-port EACCES errors.
  return await startDaemon({
    port: preferredPort,
    mode: app.isPackaged ? 'desktop-packaged' : 'desktop-dev',
    onExternalShutdown: () => {
      ownedDaemon = null;
      setTimeout(() => {
        void readRawDaemonInfoFromDisk().then((nextInfo) => {
          broadcastDaemonChanged(nextInfo);
        });
      }, 250).unref?.();
    },
  });
}

async function ensureDaemonRunning(opts?: {
  forceRestart?: boolean;
}): Promise<DesktopStatusSnapshot> {
  if (ensureInFlight && !opts?.forceRestart) {
    return ensureInFlight;
  }

  const run = (async (): Promise<DesktopStatusSnapshot> => {
    let releaseLock: (() => Promise<void>) | null = null;
    try {
      releaseLock = await acquireDaemonStartupLock();
    } catch (lockErr) {
      // Never start a second Daemon without holding daemon.lock; reuse if another process
      // already brought a healthy Daemon up, otherwise surface the contention error.
      const fallback = await probeDaemonStatusInternal({ forceProcessProbe: true });
      if (fallback.daemonAlive) {
        return {
          ...fallback.snapshot,
          ...(opts?.forceRestart
            ? {
                restarted: false,
                error:
                  lockErr instanceof Error
                    ? lockErr.message
                    : 'Timed out acquiring Daemon startup lock.',
              }
            : {}),
        };
      }
      return {
        state: 'error',
        diagnostics: buildDisconnectedDiagnostics(),
        restarted: false,
        projects: [],
        hosts: fallback.snapshot.hosts,
        error:
          lockErr instanceof Error
            ? lockErr.message
            : 'Timed out acquiring Daemon startup lock.',
      };
    }

    try {
      const existing = await probeDaemonStatusInternal({ forceProcessProbe: true });
      if (existing.daemonAlive && existing.rawInfo && !existing.health) {
        // PID is alive but /healthz timed out or errored -> status unknown; NEVER start a duplicate Daemon.
        return {
          ...existing.snapshot,
          ...(opts?.forceRestart ? { restarted: false } : {}),
        };
      }
      if (existing.daemonAlive && existing.health && existing.rawInfo) {
        const decision = shouldTakeOverDaemon(existing.health, {
          protocolVersion: DAEMON_PROTOCOL_VERSION,
          version: APP_VERSION,
        });

        if (!opts?.forceRestart && !decision.takeover) {
          broadcastDaemonChanged(existing.rawInfo);
          return existing.snapshot;
        }

        // Smoothly take over outdated/legacy Daemon or honor explicit user restart.
        if (
          ownedDaemon &&
          ((ownedDaemon.info.instanceId &&
            existing.rawInfo.instanceId === ownedDaemon.info.instanceId) ||
            ownedDaemon.info.pid === existing.rawInfo.pid)
        ) {
          const toClose = ownedDaemon;
          ownedDaemon = null;
          await toClose.close().catch(() => {});
        } else {
          const stopResult = await requestDaemonShutdown(existing.rawInfo, {
            reason: opts?.forceRestart ? 'user-restart' : decision.reason ?? 'upgrade-takeover',
            replacedByVersion: APP_VERSION,
            allowLegacySigterm: true,
            timeoutMs: 6_000,
          });
          if (!stopResult.stopped) {
            // Existing Daemon did not exit cleanly — NEVER start a second Daemon alongside it.
            return {
              ...existing.snapshot,
              restarted: false,
              ...(opts?.forceRestart
                ? {
                    error:
                      stopResult.reason ??
                      'Could not stop the existing local service to restart it.',
                  }
                : {}),
            };
          }
        }
      }

      if (ownedDaemon) {
        const stale = ownedDaemon;
        ownedDaemon = null;
        await stale.close().catch(() => {});
      }

      try {
        ownedDaemon = await startEmbeddedDaemon();
      } catch (error) {
        return {
          state: 'error',
          diagnostics: buildDisconnectedDiagnostics(),
          restarted: false,
          projects: [],
          hosts: await probeAllHostsStatus(emptyDaemonMcpHealth(), { forceProcessProbe: true }),
          error: error instanceof Error ? error.message : 'Failed to start embedded Daemon',
        };
      }

      broadcastDaemonChanged(ownedDaemon.info);
      const [projects, hosts] = await Promise.all([
        listProjects(),
        probeAllHostsStatus(emptyDaemonMcpHealth(), { forceProcessProbe: true }),
      ]);
      const diagnostics = buildConnectedDiagnostics(ownedDaemon.info, {
        ok: true,
        pid: ownedDaemon.info.pid,
        port: ownedDaemon.info.port,
        version: ownedDaemon.info.version,
        protocolVersion: ownedDaemon.info.protocolVersion,
        instanceId: ownedDaemon.info.instanceId,
        mode: ownedDaemon.info.mode,
        startedAt: ownedDaemon.info.startedAt,
        uptimeMs: 0,
        mcpClients: [],
      });
      return {
        state: 'connected',
        daemonInfo: sanitizeDaemonInfoForRenderer(ownedDaemon.info),
        diagnostics,
        ...(opts?.forceRestart ? { restarted: true } : {}),
        projects,
        hosts,
      };
    } finally {
      if (releaseLock) {
        await releaseLock();
      }
    }
  })();

  ensureInFlight = run;
  try {
    return await run;
  } finally {
    if (ensureInFlight === run) {
      ensureInFlight = null;
    }
  }
}

async function resolveDevIconPath(): Promise<string | null> {
  const candidates = [
    path.resolve(__dirname, '../../build/icon.png'),
    path.resolve(process.cwd(), 'apps/desktop/build/icon.png'),
  ];
  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

function createMainWindow(iconPath?: string | null): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#f1f2f4',
    title: 'vibit',
    icon: iconPath ?? undefined,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 18, y: 20 },
        }
      : isWin
        ? {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: '#00000000',
              symbolColor: '#17191f',
              height: 54,
            },
            autoHideMenuBar: true,
          }
        : {
            autoHideMenuBar: true,
          }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  let fallbackTimer: NodeJS.Timeout | null = setTimeout(() => {
    fallbackTimer = null;
    if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  }, 1500);
  fallbackTimer.unref?.();

  mainWindow.once('ready-to-show', () => {
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  });

  const emitWindowState = () => {
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('antielement:window-state', {
        isFullScreen: mainWindow.isFullScreen(),
        cornerStyle: getWindowCornerStyle(),
      });
    }
  };
  mainWindow.on('enter-full-screen', emitWindowState);
  mainWindow.on('leave-full-screen', emitWindowState);

  mainWindow.once('closed', () => {
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return mainWindow;
}

function broadcastUpdateState(nextState: AppUpdateState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('antielement:update-state', nextState);
    }
  }
}

async function maybeAutoSyncOutdatedPlugins(): Promise<void> {
  try {
    const hosts = await probeAllHostsStatus(await readCurrentDaemonMcpHealth());
    if (
      hosts.antigravity.pluginInstalled &&
      !hosts.antigravity.pluginDisabled &&
      hosts.antigravity.pluginOutdated &&
      !hosts.antigravity.pluginIsSymlink &&
      hosts.antigravity.pluginSourcePath
    ) {
      const res = await installAntigravityPlugin();
      if (res.ok) {
        autoSyncedPluginVersionByHost.antigravity =
          res.status?.pluginInstalledVersion ?? hosts.antigravity.pluginBundledVersion ?? APP_VERSION;
      }
    }

    if (
      hosts.codex.pluginInstalled &&
      !hosts.codex.pluginDisabled &&
      hosts.codex.pluginOutdated &&
      hosts.codex.pluginSourcePath &&
      hosts.codex.cliPath
    ) {
      const res = await installCodexHostPlugin();
      if (res.ok) {
        autoSyncedPluginVersionByHost.codex =
          res.status?.pluginInstalledVersion ?? hosts.codex.pluginBundledVersion ?? APP_VERSION;
      }
    }
  } catch {
    // Non-fatal: manual Install/Update buttons remain available.
  }
}

function setupApplicationMenu(devIconPath: string | null): void {
  const triggerOpenUpdatesDialog = () => {
    const existing = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!existing || existing.isDestroyed()) {
      const created = createMainWindow(devIconPath);
      created.webContents.once('did-finish-load', () => {
        if (!created.isDestroyed() && !created.webContents.isDestroyed()) {
          created.webContents.send('antielement:open-updates-dialog');
        }
      });
      return;
    }
    if (existing.isMinimized()) {
      existing.restore();
    }
    existing.show();
    existing.focus();
    if (!existing.webContents.isDestroyed()) {
      existing.webContents.send('antielement:open-updates-dialog');
    }
  };

  const template: MenuItemConstructorOptions[] = [];
  if (process.platform === 'darwin') {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about' },
        {
          label: 'Check for Updates…',
          click: triggerOpenUpdatesDialog,
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }

  const sendHistoryAction = (action: 'undo' | 'redo') => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('antielement:history-action', action);
    }
  };

  template.push(
    {
      label: 'Edit',
      submenu: [
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => sendHistoryAction('undo'),
        },
        {
          label: 'Redo',
          accelerator: process.platform === 'darwin' ? 'Shift+Cmd+Z' : 'Ctrl+Y',
          click: () => sendHistoryAction('redo'),
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  );

  if (process.platform !== 'darwin') {
    template.push({
      label: 'Help',
      submenu: [
        {
          label: 'Check for Updates…',
          click: triggerOpenUpdatesDialog,
        },
      ],
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Isolate dev profiles from packaged builds so a running production app never blocks
// `pnpm dev:desktop` via SingletonLock, while preserving the pre-rename production profile.
const userDataOverride = resolveDesktopUserDataOverride({
  appDataDir: app.getPath('appData'),
  isPackaged: app.isPackaged,
  hasUserDataDirSwitch: app.commandLine.hasSwitch('user-data-dir'),
  envDevUserDataDir: process.env.ANTIELEMENT_DEV_USER_DATA_DIR,
});
if (userDataOverride) {
  app.setPath('userData', userDataOverride);
  app.setPath('sessionData', userDataOverride);
}

configurePreviewIsolation(app.commandLine);

let cachedDevIconPath: string | null = null;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  console.warn(
    `[vibit] Another ${app.isPackaged ? 'packaged' : 'development'} desktop instance is already running (userData: ${app.getPath('userData')}); focusing existing window and exiting.`,
  );
  app.quit();
} else {
  app.on('second-instance', () => {
    const existing = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed());
    if (existing) {
      if (existing.isMinimized()) {
        existing.restore();
      }
      existing.show();
      existing.focus();
    } else if (app.isReady()) {
      createMainWindow(cachedDevIconPath);
    }
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
  });
}

void app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) {
    return;
  }
  const migrationResult = await ensureVibitHomeMigrated().catch((err) => {
    console.error('[vibit] failed to migrate global home to ~/.vibit:', err);
    return null;
  });
  nativeTheme.themeSource = 'light';
  const devIconPath = !app.isPackaged ? await resolveDevIconPath() : null;
  cachedDevIconPath = devIconPath;
  if (process.platform === 'darwin' && devIconPath && app.dock) {
    app.dock.setIcon(nativeImage.createFromPath(devIconPath));
  }

  appUpdater = createAppUpdater({
    onStateChange: broadcastUpdateState,
    requestQuit: () => app.quit(),
  });

  setupApplicationMenu(devIconPath);

  ipcMain.handle('antielement:get-status', async () =>
    probeDaemonStatus({ forceProcessProbe: true }),
  );
  ipcMain.handle('antielement:read-canvas-view', (event, request: CanvasViewRequest) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || event.senderFrame !== event.sender.mainFrame) throw new Error('No active canvas window.');
    return readCanvasView(win, request);
  });
  ipcMain.handle('antielement:ensure-daemon', async () => ensureDaemonRunning());
  ipcMain.handle('antielement:restart-daemon', async () =>
    ensureDaemonRunning({ forceRestart: true }),
  );
  ipcMain.handle('antielement:install-plugin', async (_event, host: AiHostId = 'antigravity') =>
    installHostPlugin(host === 'codex' ? 'codex' : 'antigravity'),
  );
  ipcMain.handle('antielement:uninstall-plugin', async (_event, host: AiHostId) =>
    uninstallHostPlugin(host === 'codex' ? 'codex' : 'antigravity'),
  );
  ipcMain.handle('antielement:prepare-codex-marketplace', async () => {
    const sourcePath = await resolvePluginSourcePath();
    if (!sourcePath) {
      return { ok: false, error: 'Bundled vibit plugin files were not found.' };
    }
    const bundledVersion = (await readPluginManifestVersion(sourcePath)) ?? APP_VERSION;
    try {
      const { marketplaceDir } = await prepareCodexMarketplaceFiles({
        sourcePath,
        version: bundledVersion,
        packagedExecPath: app.isPackaged ? process.execPath : null,
      });
      return { ok: true, marketplacePath: marketplaceDir, pluginId: CODEX_PLUGIN_ID };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to prepare Codex marketplace files.',
      };
    }
  });
  ipcMain.handle('antielement:get-browser-extension-dir', async () => prepareBrowserExtensionDir());
  ipcMain.handle('antielement:open-browser-extension-dir', async () => openBrowserExtensionDir());
  ipcMain.handle('antielement:pick-workspace-dir', async (event, defaultPath?: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getAllWindows()[0];
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory'],
      ...(defaultPath?.trim() ? { defaultPath: defaultPath.trim() } : {}),
    };
    const res = owner
      ? await dialog.showOpenDialog(owner, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    return { canceled: false, path: res.filePaths[0] };
  });
  ipcMain.handle('antielement:get-update-state', async () => appUpdater!.getState());
  ipcMain.handle(
    'antielement:check-for-updates',
    async (_event, opts?: { silent?: boolean }) => appUpdater!.checkForUpdates(opts),
  );
  ipcMain.handle('antielement:download-update', async () => appUpdater!.downloadUpdate());
  ipcMain.handle('antielement:cancel-update-download', async () => appUpdater!.cancelDownload());
  ipcMain.handle('antielement:install-update', async () => appUpdater!.installUpdate());
  ipcMain.handle('antielement:open-release-page', async () => appUpdater!.openReleasePage());
  ipcMain.handle('antielement:export-artifact', async (event, req: ExportArtifactRequest) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    return exportArtifactNative(req, owner, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('antielement:export-progress', progress);
      }
    });
  });
  ipcMain.handle(
    'antielement:export-workspace-font',
    async (event, req: ExportWorkspaceFontRequest): Promise<ExportWorkspaceFontResult> => {
      try {
        const owner = BrowserWindow.fromWebContents(event.sender);
        const { zipBuffer, fileName } = await buildWorkspaceFontExportZip(
          req.projectId,
          req.fontId,
          {
            scope: req.scope,
            artifactId: req.artifactId,
            includeFamilyStyles: req.includeFamilyStyles,
          },
        );
        const dialogOpts: Electron.SaveDialogOptions = {
          defaultPath: path.join(app.getPath('downloads'), fileName),
          filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
        };
        const chosen = owner
          ? await dialog.showSaveDialog(owner, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts);
        if (chosen.canceled || !chosen.filePath) {
          return { ok: false, canceled: true };
        }
        await fs.writeFile(chosen.filePath, zipBuffer);
        return { ok: true, filePath: chosen.filePath };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to export font package.',
        };
      }
    },
  );
  ipcMain.handle(
    'antielement:copy-png-to-clipboard',
    async (_event, req: CopyPngToClipboardRequest) => copyFramePngToClipboard(req),
  );
  ipcMain.handle('antielement:native-edit-action', (event, action: 'undo' | 'redo') => {
    if (event.sender.isDestroyed()) return;
    if (action === 'undo') {
      event.sender.undo();
    } else {
      event.sender.redo();
    }
  });
  ipcMain.handle('antielement:get-cached-thumbnail', async (_event, req: ThumbnailLookupRequest) =>
    getCachedThumbnail(req),
  );
  ipcMain.handle('antielement:render-thumbnail', async (_event, req: ThumbnailRenderRequest) =>
    renderArtifactThumbnail(req),
  );
  ipcMain.handle('antielement:list-system-fonts', async () => listSystemFonts());
  ipcMain.handle('antielement:reveal-window', async (event, focus = false) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getAllWindows()[0];
    if (!win || win.isDestroyed()) {
      return;
    }
    if (win.isMinimized()) {
      win.restore();
    }
    if (focus) {
      win.show();
      win.focus();
    } else if (!win.isVisible()) {
      win.showInactive();
    }
  });
  ipcMain.handle('antielement:get-window-state', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getAllWindows()[0];
    return {
      isFullScreen: Boolean(win && !win.isDestroyed() && win.isFullScreen()),
      cornerStyle: getWindowCornerStyle(),
    };
  });

  startDaemonDiscoveryWatcher();
  if (
    migrationResult &&
    (migrationResult.action === 'migrated-legacy' ||
      migrationResult.action === 'recovered-interrupted')
  ) {
    void (async () => {
      const sourcePath = await resolvePluginSourcePath();
      if (!sourcePath) {
        return;
      }
      const bundledVersion = (await readPluginManifestVersion(sourcePath)) ?? APP_VERSION;
      await prepareCodexMarketplaceFiles({
        sourcePath,
        version: bundledVersion,
        packagedExecPath: app.isPackaged ? process.execPath : null,
      }).catch(() => {});
    })();
  }
  void maybeAutoSyncOutdatedPlugins();
  void ensureDaemonRunning();
  createMainWindow(devIconPath);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow(devIconPath);
    }
  });
});

let quittingCleanupStarted = false;
app.on('before-quit', (event) => {
  stopDaemonDiscoveryWatcher();
  disposeThumbnailWorker();
  if (!ownedDaemon || quittingCleanupStarted) {
    return;
  }
  quittingCleanupStarted = true;
  event.preventDefault();
  const daemonToClose = ownedDaemon;
  ownedDaemon = null;
  void daemonToClose.close().finally(() => {
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
