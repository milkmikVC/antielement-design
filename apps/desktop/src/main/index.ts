import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, nativeImage, nativeTheme } from 'electron';
import { listProjects, startDaemon, type DaemonInstance } from '@antielement/daemon';
import type {
  AntigravityConnectionState,
  AntigravityIntegrationStatus,
  DaemonInfo,
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  PluginInstallResult,
  ProjectManifest,
  ThumbnailLookupRequest,
  ThumbnailRenderRequest,
} from '@antielement/shared';
import { getDaemonInfoPath } from '@antielement/shared';
import { exportArtifactNative } from './exporter.js';
import {
  disposeThumbnailWorker,
  getCachedThumbnail,
  renderArtifactThumbnail,
} from './thumbnails.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DAEMON_PORT = 47821;

let ownedDaemon: DaemonInstance | null = null;
let ensureInFlight: Promise<DesktopStatusSnapshot> | null = null;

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

async function probeAntigravityStatus(
  mcpLastSeenAt: string | null,
): Promise<AntigravityIntegrationStatus> {
  const home = os.homedir();
  const pluginInstallPath = path.join(home, '.gemini', 'config', 'plugins', 'antielement-design');
  const pluginSourcePath = await resolvePluginSourcePath();

  const [hasManifest, hasMcpConfig, hasMjsEntry, hasJsEntry] = await Promise.all([
    fileExists(path.join(pluginInstallPath, 'plugin.json')),
    fileExists(path.join(pluginInstallPath, 'mcp_config.json')),
    fileExists(path.join(pluginInstallPath, 'mcp-server', 'dist', 'index.mjs')),
    fileExists(path.join(pluginInstallPath, 'mcp-server', 'dist', 'index.js')),
  ]);
  const pluginInstalled = hasManifest && hasMcpConfig && (hasMjsEntry || hasJsEntry);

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

  const mcpConnected = Boolean(mcpLastSeenAt);
  let state: AntigravityConnectionState = 'needs-restart';
  if (!pluginInstalled) {
    state = 'not-installed';
  } else if (pluginDisabled) {
    state = 'disabled';
  } else if (mcpConnected) {
    state = 'connected';
  }

  return {
    state,
    pluginInstalled,
    pluginDisabled,
    pluginInstallPath,
    pluginSourcePath,
    mcpConnected,
    mcpLastSeenAt,
  };
}

async function readCurrentMcpLastSeenAt(): Promise<string | null> {
  try {
    const raw = await fs.readFile(getDaemonInfoPath(), 'utf8');
    const info = JSON.parse(raw) as DaemonInfo;
    const res = await fetch(`http://${info.host}:${info.port}/healthz`, {
      signal: AbortSignal.timeout(600),
    });
    if (!res.ok) {
      return null;
    }
    const json = (await res.json()) as { mcpLastSeenAt?: string | null };
    return json.mcpLastSeenAt ?? null;
  } catch {
    return null;
  }
}

async function installAntigravityPlugin(): Promise<PluginInstallResult> {
  const sourcePath = await resolvePluginSourcePath();
  if (!sourcePath) {
    return { ok: false, error: 'Bundled Antielement Design plugin files were not found.' };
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
        const antigravity = await probeAntigravityStatus(await readCurrentMcpLastSeenAt());
        return { ok: true, mode: 'symlink-preserved', installPath, antigravity };
      }
    }
  } catch {
    // Target does not exist yet or dangling symlink — proceed to clean copy.
  }

  const stagingPath = path.join(pluginsRoot, `.antielement-design-staging-${Date.now()}`);
  try {
    await fs.mkdir(path.join(stagingPath, 'bin'), { recursive: true });
    await fs.mkdir(path.join(stagingPath, 'mcp-server', 'dist'), { recursive: true });

    await Promise.all([
      fs.copyFile(path.join(sourcePath, 'plugin.json'), path.join(stagingPath, 'plugin.json')),
      fs.copyFile(path.join(sourcePath, 'mcp_config.json'), path.join(stagingPath, 'mcp_config.json')),
      fs.copyFile(
        path.join(sourcePath, 'bin', 'start-mcp.sh'),
        path.join(stagingPath, 'bin', 'start-mcp.sh'),
      ),
      fs.cp(path.join(sourcePath, 'rules'), path.join(stagingPath, 'rules'), { recursive: true }),
      fs.cp(path.join(sourcePath, 'skills'), path.join(stagingPath, 'skills'), { recursive: true }),
    ]);

    const mjsSrc = path.join(sourcePath, 'mcp-server', 'dist', 'index.mjs');
    const jsSrc = path.join(sourcePath, 'mcp-server', 'dist', 'index.js');
    if (await fileExists(mjsSrc)) {
      const destMjs = path.join(stagingPath, 'mcp-server', 'dist', 'index.mjs');
      await fs.copyFile(mjsSrc, destMjs);
      await fs.chmod(destMjs, 0o755);
    } else if (await fileExists(jsSrc)) {
      const destJs = path.join(stagingPath, 'mcp-server', 'dist', 'index.js');
      await fs.copyFile(jsSrc, destJs);
      await fs.chmod(destJs, 0o755);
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

    await fs.chmod(path.join(stagingPath, 'bin', 'start-mcp.sh'), 0o755);
    await fs.rm(installPath, { recursive: true, force: true });
    await fs.rename(stagingPath, installPath);

    const antigravity = await probeAntigravityStatus(await readCurrentMcpLastSeenAt());
    return { ok: true, mode: 'copied', installPath, antigravity };
  } catch (err) {
    await fs.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to install Antigravity plugin.',
    };
  }
}

async function probeDaemonStatus(): Promise<DesktopStatusSnapshot> {
  const daemonInfoPath = getDaemonInfoPath();
  let info: DaemonInfo;

  try {
    const raw = await fs.readFile(daemonInfoPath, 'utf8');
    info = JSON.parse(raw) as DaemonInfo;
  } catch (error) {
    const antigravity = await probeAntigravityStatus(null);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        state: 'disconnected',
        projects: [],
        antigravity,
        error: `Daemon discovery file not found at ${daemonInfoPath}`,
      };
    }
    return {
      state: 'error',
      projects: [],
      antigravity,
      error: error instanceof Error ? error.message : 'Failed to read daemon.json',
    };
  }

  const baseUrl = `http://${info.host}:${info.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/healthz`, {
      signal: AbortSignal.timeout(600),
    });
    if (!healthRes.ok) {
      return {
        state: 'error',
        daemonInfo: info,
        projects: [],
        antigravity: await probeAntigravityStatus(null),
        error: `Daemon healthz returned HTTP ${healthRes.status}`,
      };
    }

    const healthJson = (await healthRes.json()) as { mcpLastSeenAt?: string | null };
    const [antigravity, projectsRes] = await Promise.all([
      probeAntigravityStatus(healthJson.mcpLastSeenAt ?? null),
      fetch(`${baseUrl}/api/projects`, {
        signal: AbortSignal.timeout(600),
      }),
    ]);
    if (!projectsRes.ok) {
      return {
        state: 'error',
        daemonInfo: info,
        projects: [],
        antigravity,
        error: `Daemon /api/projects returned HTTP ${projectsRes.status}`,
      };
    }

    const data = (await projectsRes.json()) as { projects?: ProjectManifest[] };
    return {
      state: 'connected',
      daemonInfo: info,
      projects: Array.isArray(data.projects) ? data.projects : [],
      antigravity,
    };
  } catch (error) {
    return {
      state: 'disconnected',
      daemonInfo: info,
      projects: [],
      antigravity: await probeAntigravityStatus(null),
      error: error instanceof Error ? error.message : 'Daemon unreachable',
    };
  }
}

async function startEmbeddedDaemon(): Promise<DaemonInstance> {
  const envPort = process.env.ANTIELEMENT_DAEMON_PORT;
  const preferredPort = envPort ? Number(envPort) : DEFAULT_DAEMON_PORT;

  try {
    return await startDaemon({ port: preferredPort });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      return await startDaemon({ port: 0 });
    }
    throw error;
  }
}

async function ensureDaemonRunning(): Promise<DesktopStatusSnapshot> {
  if (ensureInFlight) {
    return ensureInFlight;
  }

  ensureInFlight = (async () => {
    const existing = await probeDaemonStatus();
    if (existing.state === 'connected') {
      return existing;
    }

    if (!ownedDaemon) {
      try {
        ownedDaemon = await startEmbeddedDaemon();
      } catch (error) {
        return {
          state: 'error',
          projects: [],
          error: error instanceof Error ? error.message : 'Failed to start embedded Daemon',
        };
      }
      const [projects, antigravity] = await Promise.all([
        listProjects(),
        probeAntigravityStatus(null),
      ]);
      return {
        state: 'connected',
        daemonInfo: ownedDaemon.info,
        projects,
        antigravity,
      };
    }

    return probeDaemonStatus();
  })();

  try {
    return await ensureInFlight;
  } finally {
    ensureInFlight = null;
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
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#f4f4f6',
    title: 'Antielement Design Studio',
    icon: iconPath ?? undefined,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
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

app.commandLine.appendSwitch('disable-features', 'IsolateSandboxedIframes');

void app.whenReady().then(async () => {
  nativeTheme.themeSource = 'light';
  const devIconPath = !app.isPackaged ? await resolveDevIconPath() : null;
  if (process.platform === 'darwin' && devIconPath && app.dock) {
    app.dock.setIcon(nativeImage.createFromPath(devIconPath));
  }
  ipcMain.handle('antielement:get-status', async () => probeDaemonStatus());
  ipcMain.handle('antielement:ensure-daemon', async () => ensureDaemonRunning());
  ipcMain.handle('antielement:install-plugin', async () => installAntigravityPlugin());
  ipcMain.handle('antielement:export-artifact', async (event, req: ExportArtifactRequest) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    return exportArtifactNative(req, owner, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('antielement:export-progress', progress);
      }
    });
  });
  ipcMain.handle('antielement:get-cached-thumbnail', async (_event, req: ThumbnailLookupRequest) =>
    getCachedThumbnail(req),
  );
  ipcMain.handle('antielement:render-thumbnail', async (_event, req: ThumbnailRenderRequest) =>
    renderArtifactThumbnail(req),
  );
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
