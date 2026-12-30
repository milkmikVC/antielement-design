import { contextBridge, ipcRenderer } from 'electron';
import type { CanvasViewHandler } from './canvasView';
import type {
  AiHostId,
  AppUpdateActionResult,
  AppUpdateState,
  CanvasViewRequest,
  CanvasViewResult,
  CopyPngToClipboardRequest,
  CopyPngToClipboardResult,
  DaemonInfo,
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  ExportArtifactResult,
  ExportProgressEvent,
  ExportWorkspaceFontRequest,
  ExportWorkspaceFontResult,
  PluginInstallResult,
  PluginUninstallResult,
  ThumbnailLookupRequest,
  ThumbnailRenderRequest,
  ThumbnailResult,
} from '@antielement/shared';

export interface AntielementBridge {
  onCanvasView: (handler: CanvasViewHandler) => () => void;
  platform: NodeJS.Platform;
  readCanvasView: (request: CanvasViewRequest) => Promise<CanvasViewResult>;
  getStatus: () => Promise<DesktopStatusSnapshot>;
  ensureDaemon: () => Promise<DesktopStatusSnapshot>;
  restartDaemon: () => Promise<DesktopStatusSnapshot>;
  onDaemonChanged: (cb: (info: DaemonInfo | null) => void) => () => void;
  installPlugin: (host?: AiHostId) => Promise<PluginInstallResult>;
  uninstallPlugin: (host: AiHostId) => Promise<PluginUninstallResult>;
  prepareCodexMarketplace: () => Promise<{
    ok: boolean;
    marketplacePath?: string;
    pluginId?: string;
    error?: string;
  }>;
  getBrowserExtensionDir: () => Promise<{ ok: boolean; dir?: string; error?: string }>;
  openBrowserExtensionDir: () => Promise<{ ok: boolean; dir?: string; error?: string }>;
  pickWorkspaceDir: (defaultPath?: string) => Promise<{ canceled: boolean; path?: string }>;
  getUpdateState: () => Promise<AppUpdateState>;
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<AppUpdateActionResult>;
  downloadUpdate: () => Promise<AppUpdateActionResult>;
  cancelUpdateDownload: () => Promise<AppUpdateActionResult>;
  installUpdate: () => Promise<AppUpdateActionResult>;
  openReleasePage: () => Promise<{ ok: boolean; error?: string }>;
  onUpdateState: (cb: (state: AppUpdateState) => void) => () => void;
  onOpenUpdatesDialog: (cb: () => void) => () => void;
  exportArtifact: (req: ExportArtifactRequest) => Promise<ExportArtifactResult>;
  exportWorkspaceFont: (req: ExportWorkspaceFontRequest) => Promise<ExportWorkspaceFontResult>;
  copyPngToClipboard: (req: CopyPngToClipboardRequest) => Promise<CopyPngToClipboardResult>;
  onHistoryAction: (cb: (action: 'undo' | 'redo') => void) => () => void;
  nativeEditAction: (action: 'undo' | 'redo') => Promise<void>;
  onExportProgress: (cb: (ev: ExportProgressEvent) => void) => () => void;
  getCachedThumbnail: (req: ThumbnailLookupRequest) => Promise<ThumbnailResult>;
  renderThumbnail: (req: ThumbnailRenderRequest) => Promise<ThumbnailResult>;
  listSystemFonts: () => Promise<string[]>;
  revealWindow: (focus?: boolean) => Promise<void>;
  getWindowState: () => Promise<{
    isFullScreen: boolean;
    cornerStyle: 'macos-tahoe' | 'macos-legacy' | 'default';
  }>;
  onWindowState: (
    cb: (state: {
      isFullScreen: boolean;
      cornerStyle: 'macos-tahoe' | 'macos-legacy' | 'default';
    }) => void,
  ) => () => void;
}

let activeCanvas: CanvasViewHandler | undefined;
ipcRenderer.on('antielement:measure-canvas-view', async (event, request) => {
  const port = event.ports[0];
  if (!port) return;
  try {
    if (!activeCanvas) throw new Error('No active HTML canvas. Open the requested canvas first.');
    const snapshot = await activeCanvas(request);
    port.postMessage({ snapshot });
  } catch (error) {
    port.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    port.close();
  }
});

const bridge: AntielementBridge = {
  onCanvasView: (handler) => {
    activeCanvas = handler;
    return () => { if (activeCanvas === handler) activeCanvas = undefined; };
  },
  platform: process.platform,
  readCanvasView: (request) => ipcRenderer.invoke('antielement:read-canvas-view', request),
  getStatus: () => ipcRenderer.invoke('antielement:get-status') as Promise<DesktopStatusSnapshot>,
  ensureDaemon: () =>
    ipcRenderer.invoke('antielement:ensure-daemon') as Promise<DesktopStatusSnapshot>,
  restartDaemon: () =>
    ipcRenderer.invoke('antielement:restart-daemon') as Promise<DesktopStatusSnapshot>,
  onDaemonChanged: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, info: DaemonInfo | null) => {
      cb(info);
    };
    ipcRenderer.on('antielement:daemon-changed', listener);
    return () => ipcRenderer.removeListener('antielement:daemon-changed', listener);
  },
  installPlugin: (host: AiHostId = 'antigravity') =>
    ipcRenderer.invoke('antielement:install-plugin', host) as Promise<PluginInstallResult>,
  uninstallPlugin: (host: AiHostId) =>
    ipcRenderer.invoke('antielement:uninstall-plugin', host) as Promise<PluginUninstallResult>,
  prepareCodexMarketplace: () =>
    ipcRenderer.invoke('antielement:prepare-codex-marketplace') as Promise<{
      ok: boolean;
      marketplacePath?: string;
      pluginId?: string;
      error?: string;
    }>,
  getBrowserExtensionDir: () =>
    ipcRenderer.invoke('antielement:get-browser-extension-dir') as Promise<{
      ok: boolean;
      dir?: string;
      error?: string;
    }>,
  openBrowserExtensionDir: () =>
    ipcRenderer.invoke('antielement:open-browser-extension-dir') as Promise<{
      ok: boolean;
      dir?: string;
      error?: string;
    }>,
  pickWorkspaceDir: (defaultPath) =>
    ipcRenderer.invoke('antielement:pick-workspace-dir', defaultPath) as Promise<{
      canceled: boolean;
      path?: string;
    }>,
  getUpdateState: () =>
    ipcRenderer.invoke('antielement:get-update-state') as Promise<AppUpdateState>,
  checkForUpdates: (opts) =>
    ipcRenderer.invoke('antielement:check-for-updates', opts) as Promise<AppUpdateActionResult>,
  downloadUpdate: () =>
    ipcRenderer.invoke('antielement:download-update') as Promise<AppUpdateActionResult>,
  cancelUpdateDownload: () =>
    ipcRenderer.invoke('antielement:cancel-update-download') as Promise<AppUpdateActionResult>,
  installUpdate: () =>
    ipcRenderer.invoke('antielement:install-update') as Promise<AppUpdateActionResult>,
  openReleasePage: () =>
    ipcRenderer.invoke('antielement:open-release-page') as Promise<{ ok: boolean; error?: string }>,
  onUpdateState: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => {
      cb(state);
    };
    ipcRenderer.on('antielement:update-state', listener);
    return () => ipcRenderer.removeListener('antielement:update-state', listener);
  },
  onOpenUpdatesDialog: (cb) => {
    const listener = () => {
      cb();
    };
    ipcRenderer.on('antielement:open-updates-dialog', listener);
    return () => ipcRenderer.removeListener('antielement:open-updates-dialog', listener);
  },
  exportArtifact: (req) =>
    ipcRenderer.invoke('antielement:export-artifact', req) as Promise<ExportArtifactResult>,
  exportWorkspaceFont: (req) =>
    ipcRenderer.invoke('antielement:export-workspace-font', req) as Promise<ExportWorkspaceFontResult>,
  copyPngToClipboard: (req) =>
    ipcRenderer.invoke(
      'antielement:copy-png-to-clipboard',
      req,
    ) as Promise<CopyPngToClipboardResult>,
  onHistoryAction: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, action: 'undo' | 'redo') => {
      cb(action);
    };
    ipcRenderer.on('antielement:history-action', listener);
    return () => ipcRenderer.removeListener('antielement:history-action', listener);
  },
  nativeEditAction: (action) =>
    ipcRenderer.invoke('antielement:native-edit-action', action) as Promise<void>,
  onExportProgress: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: ExportProgressEvent) => {
      cb(progress);
    };
    ipcRenderer.on('antielement:export-progress', listener);
    return () => ipcRenderer.removeListener('antielement:export-progress', listener);
  },
  getCachedThumbnail: (req) =>
    ipcRenderer.invoke('antielement:get-cached-thumbnail', req) as Promise<ThumbnailResult>,
  renderThumbnail: (req) =>
    ipcRenderer.invoke('antielement:render-thumbnail', req) as Promise<ThumbnailResult>,
  listSystemFonts: () => ipcRenderer.invoke('antielement:list-system-fonts') as Promise<string[]>,
  revealWindow: (focus = false) =>
    ipcRenderer.invoke('antielement:reveal-window', focus) as Promise<void>,
  getWindowState: () =>
    ipcRenderer.invoke('antielement:get-window-state') as Promise<{
      isFullScreen: boolean;
      cornerStyle: 'macos-tahoe' | 'macos-legacy' | 'default';
    }>,
  onWindowState: (cb) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: { isFullScreen: boolean; cornerStyle: 'macos-tahoe' | 'macos-legacy' | 'default' },
    ) => {
      cb(state);
    };
    ipcRenderer.on('antielement:window-state', listener);
    return () => ipcRenderer.removeListener('antielement:window-state', listener);
  },
};

contextBridge.exposeInMainWorld('antielement', bridge);
