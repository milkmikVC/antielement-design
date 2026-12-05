import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  ExportArtifactResult,
  ExportProgressEvent,
} from '@antielement/shared';

export interface AntielementBridge {
  getStatus: () => Promise<DesktopStatusSnapshot>;
  ensureDaemon: () => Promise<DesktopStatusSnapshot>;
  exportArtifact: (req: ExportArtifactRequest) => Promise<ExportArtifactResult>;
  onExportProgress: (cb: (ev: ExportProgressEvent) => void) => () => void;
}

const bridge: AntielementBridge = {
  getStatus: () => ipcRenderer.invoke('antielement:get-status') as Promise<DesktopStatusSnapshot>,
  ensureDaemon: () =>
    ipcRenderer.invoke('antielement:ensure-daemon') as Promise<DesktopStatusSnapshot>,
  exportArtifact: (req) =>
    ipcRenderer.invoke('antielement:export-artifact', req) as Promise<ExportArtifactResult>,
  onExportProgress: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: ExportProgressEvent) => {
      cb(progress);
    };
    ipcRenderer.on('antielement:export-progress', listener);
    return () => ipcRenderer.removeListener('antielement:export-progress', listener);
  },
};

contextBridge.exposeInMainWorld('antielement', bridge);
