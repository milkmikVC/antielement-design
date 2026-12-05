import type {
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  ExportArtifactResult,
  ExportProgressEvent,
} from '@antielement/shared';

declare global {
  interface Window {
    antielement?: {
      getStatus: () => Promise<DesktopStatusSnapshot>;
      ensureDaemon: () => Promise<DesktopStatusSnapshot>;
      exportArtifact: (req: ExportArtifactRequest) => Promise<ExportArtifactResult>;
      onExportProgress: (cb: (ev: ExportProgressEvent) => void) => () => void;
    };
  }
}

export {};
