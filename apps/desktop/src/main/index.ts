import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, nativeTheme } from 'electron';
import { startDaemon, type DaemonInstance } from '@antielement/daemon';
import type {
  AntigravityConnectionState,
  AntigravityIntegrationStatus,
  DaemonInfo,
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  ProjectManifest,
} from '@antielement/shared';
import { getDaemonInfoPath } from '@antielement/shared';
import { exportArtifactNative } from './exporter.js';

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
    path.resolve(__dirname, '../../../../plugin'),
    path.resolve(__dirname, '../../../plugin'),
    path.resolve(process.cwd(), 'plugin'),
    path.resolve(appPath, '../../plugin'),
    path.resolve(appPath, 'plugin'),
  ];
  for (const dir of candidates) {
    if (await fileExists(path.join(dir, 'plugin.json'))) {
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

  const [hasManifest, hasMcpConfig, hasServerDist] = await Promise.all([
    fileExists(path.join(pluginInstallPath, 'plugin.json')),
    fileExists(path.join(pluginInstallPath, 'mcp_config.json')),
    fileExists(path.join(pluginInstallPath, 'mcp-server', 'dist', 'index.js')),
  ]);
  const pluginInstalled = hasManifest && hasMcpConfig && hasServerDist;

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
      signal: AbortSignal.timeout(2000),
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
    const antigravity = await probeAntigravityStatus(healthJson.mcpLastSeenAt ?? null);

    const projectsRes = await fetch(`${baseUrl}/api/projects`, {
      signal: AbortSignal.timeout(2000),
    });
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
    }

    return probeDaemonStatus();
  })();

  try {
    return await ensureInFlight;
  } finally {
    ensureInFlight = null;
  }
}

function createMainWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#f4f4f6',
    title: 'Antielement Design Studio',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 20 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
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
  ipcMain.handle('antielement:get-status', async () => probeDaemonStatus());
  ipcMain.handle('antielement:ensure-daemon', async () => ensureDaemonRunning());
  ipcMain.handle('antielement:export-artifact', async (event, req: ExportArtifactRequest) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    return exportArtifactNative(req, owner, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('antielement:export-progress', progress);
      }
    });
  });

  await ensureDaemonRunning();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

let quittingCleanupStarted = false;
app.on('before-quit', (event) => {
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
