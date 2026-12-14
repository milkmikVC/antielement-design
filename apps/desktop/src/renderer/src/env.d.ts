import type {
  AppUpdateActionResult,
  AppUpdateState,
  CopyPngToClipboardRequest,
  CopyPngToClipboardResult,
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
      platform?: NodeJS.Platform;
      getStatus: () => Promise<DesktopStatusSnapshot>;
      ensureDaemon: () => Promise<DesktopStatusSnapshot>;
      installPlugin?: () => Promise<PluginInstallResult>;
      getBrowserExtensionDir?: () => Promise<{ ok: boolean; dir?: string; error?: string }>;
      openBrowserExtensionDir?: () => Promise<{ ok: boolean; dir?: string; error?: string }>;
      pickWorkspaceDir?: (defaultPath?: string) => Promise<{ canceled: boolean; path?: string }>;
      getUpdateState?: () => Promise<AppUpdateState>;
      checkForUpdates?: (opts?: { silent?: boolean }) => Promise<AppUpdateActionResult>;
      downloadUpdate?: () => Promise<AppUpdateActionResult>;
      cancelUpdateDownload?: () => Promise<AppUpdateActionResult>;
      installUpdate?: () => Promise<AppUpdateActionResult>;
      openReleasePage?: () => Promise<{ ok: boolean; error?: string }>;
      onUpdateState?: (cb: (state: AppUpdateState) => void) => () => void;
      onOpenUpdatesDialog?: (cb: () => void) => () => void;
      exportArtifact: (req: ExportArtifactRequest) => Promise<ExportArtifactResult>;
      copyPngToClipboard?: (req: CopyPngToClipboardRequest) => Promise<CopyPngToClipboardResult>;
      onHistoryAction?: (cb: (action: 'undo' | 'redo') => void) => () => void;
      nativeEditAction?: (action: 'undo' | 'redo') => Promise<void>;
      onExportProgress: (cb: (ev: ExportProgressEvent) => void) => () => void;
      getCachedThumbnail?: (req: ThumbnailLookupRequest) => Promise<ThumbnailResult>;
      renderThumbnail?: (req: ThumbnailRenderRequest) => Promise<ThumbnailResult>;
      listSystemFonts?: () => Promise<string[]>;
      revealWindow?: (focus?: boolean) => Promise<void>;
      getWindowState?: () => Promise<{
        isFullScreen: boolean;
        cornerStyle: 'macos-tahoe' | 'macos-legacy' | 'default';
      }>;
      onWindowState?: (
        cb: (state: {
          isFullScreen: boolean;
          cornerStyle: 'macos-tahoe' | 'macos-legacy' | 'default';
        }) => void,
      ) => () => void;
    };
  }
}

export {};
