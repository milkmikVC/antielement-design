import type {
  AppUpdateActionResult,
  AppUpdateState,
  DesktopStatusSnapshot,
  ExportArtifactRequest,
  ExportArtifactResult,
  ExportProgressEvent,
  PluginInstallResult,
  ThumbnailLookupRequest,
  ThumbnailRenderRequest,
  ThumbnailResult,
} from '@antielement/shared';

declare global {
  interface Window {
    antielement?: {
      getStatus: () => Promise<DesktopStatusSnapshot>;
      ensureDaemon: () => Promise<DesktopStatusSnapshot>;
      installPlugin?: () => Promise<PluginInstallResult>;
      getUpdateState?: () => Promise<AppUpdateState>;
      checkForUpdates?: (opts?: { silent?: boolean }) => Promise<AppUpdateActionResult>;
      downloadUpdate?: () => Promise<AppUpdateActionResult>;
      cancelUpdateDownload?: () => Promise<AppUpdateActionResult>;
      installUpdate?: () => Promise<AppUpdateActionResult>;
      openReleasePage?: () => Promise<{ ok: boolean; error?: string }>;
      onUpdateState?: (cb: (state: AppUpdateState) => void) => () => void;
      onOpenUpdatesDialog?: (cb: () => void) => () => void;
      exportArtifact: (req: ExportArtifactRequest) => Promise<ExportArtifactResult>;
      onExportProgress: (cb: (ev: ExportProgressEvent) => void) => () => void;
      getCachedThumbnail?: (req: ThumbnailLookupRequest) => Promise<ThumbnailResult>;
      renderThumbnail?: (req: ThumbnailRenderRequest) => Promise<ThumbnailResult>;
      revealWindow?: (focus?: boolean) => Promise<void>;
    };
  }
}

export {};
