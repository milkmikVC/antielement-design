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

import type { CanvasViewHandler } from '../../preload/canvasView';

declare global {
  interface Window {
    antielement?: {
      onCanvasView?: (handler: CanvasViewHandler) => () => void;
      platform?: NodeJS.Platform;
      readCanvasView: (request: CanvasViewRequest) => Promise<CanvasViewResult>;
      getStatus: () => Promise<DesktopStatusSnapshot>;
      ensureDaemon: () => Promise<DesktopStatusSnapshot>;
      restartDaemon?: () => Promise<DesktopStatusSnapshot>;
      onDaemonChanged?: (cb: (info: DaemonInfo | null) => void) => () => void;
      installPlugin?: (host?: AiHostId) => Promise<PluginInstallResult>;
      uninstallPlugin?: (host: AiHostId) => Promise<PluginUninstallResult>;
      prepareCodexMarketplace?: () => Promise<{
        ok: boolean;
        marketplacePath?: string;
        pluginId?: string;
        error?: string;
      }>;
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
      exportWorkspaceFont?: (req: ExportWorkspaceFontRequest) => Promise<ExportWorkspaceFontResult>;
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
