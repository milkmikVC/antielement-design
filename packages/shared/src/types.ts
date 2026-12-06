export interface DaemonInfo {
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  version: string;
}

export type ArtifactKind = 'design' | 'design-system';

export interface ArtifactMeta {
  id: string;
  title: string;
  description?: string;
  kind?: ArtifactKind;
  pinned?: boolean;
  designSystemId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectManifest {
  id: string;
  name: string;
  workspacePath?: string;
  createdAt: string;
  updatedAt: string;
  artifacts: ArtifactMeta[];
}

export interface CommentAnchor {
  frameId?: string;
  dcId?: string;
  selector?: string;
  xRatio: number;
  yRatio: number;
}

export interface CommentItem {
  id: string;
  artifactId: string;
  anchor: CommentAnchor;
  body: string;
  status: 'open' | 'resolved';
  createdAt: string;
  updatedAt: string;
}

export type EditModeMessage =
  | { type: '__edit_mode_available' }
  | { type: '__activate_edit_mode' }
  | { type: '__deactivate_edit_mode' }
  | { type: '__edit_mode_set_keys'; edits: Record<string, unknown> };

export type AntigravityConnectionState =
  | 'not-installed'
  | 'disabled'
  | 'needs-restart'
  | 'connected';

export interface AntigravityIntegrationStatus {
  state: AntigravityConnectionState;
  pluginInstalled: boolean;
  pluginDisabled: boolean;
  pluginInstallPath: string;
  pluginSourcePath: string | null;
  mcpConnected: boolean;
  mcpLastSeenAt: string | null;
}

export interface PluginInstallResult {
  ok: boolean;
  mode?: 'copied' | 'symlink-preserved';
  installPath?: string;
  antigravity?: AntigravityIntegrationStatus;
  error?: string;
}

export type DaemonWsEvent =
  | { type: 'projects.updated'; projects: ProjectManifest[] }
  | { type: 'project.updated'; projectId: string; manifest: ProjectManifest }
  | { type: 'designSystem.updated'; projectId: string; updatedAt: string }
  | { type: 'artifact.updated'; projectId: string; artifactId: string; updatedAt: string }
  | { type: 'artifact.deleted'; projectId: string; artifactId: string }
  | { type: 'comments.updated'; projectId: string; artifactId: string; comments: CommentItem[] }
  | { type: 'mcp.connected'; lastSeenAt: string }
  | {
      type: 'studio.openArtifact';
      projectId: string;
      artifactId: string;
      frameId?: string | null;
      focusWindow?: boolean;
      manifest: ProjectManifest;
    };

export interface CreateProjectInput {
  id: string;
  name: string;
  workspacePath?: string;
  designSystem?: string;
}

export interface UpdateProjectInput {
  name?: string;
  workspacePath?: string | null;
}

export interface UpsertArtifactInput {
  title?: string;
  description?: string;
  kind?: ArtifactKind;
  pinned?: boolean;
  designSystemId?: string | null;
  html: string;
}

export interface UpdateArtifactMetaInput {
  title?: string;
  description?: string;
  kind?: ArtifactKind;
  pinned?: boolean;
  designSystemId?: string | null;
}

export type ImportArtifactInput =
  | {
      format: 'html';
      content: string;
      filename?: string;
      artifactId?: string;
      title?: string;
      kind?: ArtifactKind;
      syncDesignSystem?: boolean;
    }
  | {
      format: 'zip';
      zipBase64: string;
      filename?: string;
      artifactId?: string;
      title?: string;
      kind?: ArtifactKind;
      syncDesignSystem?: boolean;
    }
  | {
      format: 'directory';
      sourcePath: string;
      artifactId?: string;
      title?: string;
      kind?: ArtifactKind;
      syncDesignSystem?: boolean;
    };

export interface ImportArtifactResult {
  meta: ArtifactMeta;
  manifest: ProjectManifest;
  editModeDefaults: Record<string, unknown> | null;
  importedAssets: number;
  syncedDesignMd: boolean;
  frameCount: number;
}

export interface CreateCommentInput {
  anchor: CommentAnchor;
  body: string;
}

export interface UpdateCommentInput {
  status?: 'open' | 'resolved';
  body?: string;
}

export interface ProjectSnapshot {
  project: ProjectManifest;
  designSystem: string;
}

export interface ArtifactDetail {
  meta: ArtifactMeta;
  html: string;
  editModeDefaults: Record<string, unknown> | null;
  comments: CommentItem[];
}

export interface DesktopStatusSnapshot {
  state: 'connected' | 'disconnected' | 'error';
  daemonInfo?: DaemonInfo;
  projects: ProjectManifest[];
  antigravity?: AntigravityIntegrationStatus;
  error?: string;
}

export type StudioActiveView = 'home' | 'canvas' | 'full-window';

export interface ActiveStudioContext {
  view: StudioActiveView;
  projectId: string | null;
  artifactId: string | null;
  frameId: string | null;
  updatedAt: string;
}

export interface SetStudioContextInput {
  view?: StudioActiveView;
  projectId?: string | null;
  artifactId?: string | null;
  frameId?: string | null;
}

export interface OpenArtifactRequest {
  projectId: string;
  artifactId: string;
  frameId?: string | null;
  focusWindow?: boolean;
}

export interface OpenArtifactResult {
  opened: boolean;
  alreadyActive: boolean;
  connectedClients: number;
  projectId: string;
  artifactId: string;
  artifactTitle: string;
  frameId?: string | null;
}

export type ExportFormat =
  | 'frame-png-1x'
  | 'frame-png-2x'
  | 'frame-pdf'
  | 'frame-html'
  | 'all-pdf'
  | 'all-png-zip-1x'
  | 'all-png-zip-2x'
  | 'artifact-html'
  | 'artifact-zip';

export interface ExportFrameEntry {
  id: string;
  title: string;
  width: number;
  height: number;
  html: string;
}

export interface ExportArtifactRequest {
  projectId: string;
  artifactId: string;
  artifactTitle: string;
  format: ExportFormat;
  rawHtml: string;
  frames: ExportFrameEntry[];
  targetFrameId?: string | null;
}

export interface ExportProgressEvent {
  current: number;
  total: number;
  label: string;
}

export interface ExportArtifactResult {
  ok: boolean;
  canceled?: boolean;
  filePath?: string;
  error?: string;
}

export interface ThumbnailLookupRequest {
  projectId: string;
  artifactId: string;
  updatedAt: string;
}

export interface ThumbnailRenderRequest extends ThumbnailLookupRequest {
  html: string;
  width: number;
  height: number;
}

export interface ThumbnailResult {
  ok: boolean;
  hit?: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  error?: string;
}
