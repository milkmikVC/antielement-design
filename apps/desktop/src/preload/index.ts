import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  ExportArtifactResult,
  ExportProgressEvent,
  PluginInstallResult,
  ThumbnailLookupRequest,
  ThumbnailRenderRequest,
  ThumbnailResult,
} from '@antielement/shared';

export interface AntielementBridge {
  getStatus: () => Promise<DesktopStatusSnapshot>;
  ensureDaemon: () => Promise<DesktopStatusSnapshot>;
  installPlugin: () => Promise<PluginInstallResult>;
  exportArtifact: (req: ExportArtifactRequest) => Promise<ExportArtifactResult>;
  onExportProgress: (cb: (ev: ExportProgressEvent) => void) => () => void;
  getCachedThumbnail: (req: ThumbnailLookupRequest) => Promise<ThumbnailResult>;
  renderThumbnail: (req: ThumbnailRenderRequest) => Promise<ThumbnailResult>;
  revealWindow: (focus?: boolean) => Promise<void>;
}

const bridge: AntielementBridge = {
  getStatus: () => ipcRenderer.invoke('antielement:get-status') as Promise<DesktopStatusSnapshot>,
  ensureDaemon: () =>
    ipcRenderer.invoke('antielement:ensure-daemon') as Promise<DesktopStatusSnapshot>,
  installPlugin: () =>
    ipcRenderer.invoke('antielement:install-plugin') as Promise<PluginInstallResult>,
  exportArtifact: (req) =>
    ipcRenderer.invoke('antielement:export-artifact', req) as Promise<ExportArtifactResult>,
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
  revealWindow: (focus = false) =>
    ipcRenderer.invoke('antielement:reveal-window', focus) as Promise<void>,
};

contextBridge.exposeInMainWorld('antielement', bridge);
