import type { BuiltinFontDefinition } from './builtinFonts.js';
import type { SupportedLocale } from './i18n.js';

export type DaemonRunMode = 'desktop-packaged' | 'desktop-dev' | 'standalone';

export interface DaemonInfo {
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  version: string;
  instanceId?: string;
  protocolVersion?: number;
  mode?: DaemonRunMode;
}

export type DaemonOwnership = 'owned' | 'shared' | 'legacy' | 'disconnected';

export interface DaemonMcpClientEntry {
  host: AiHostId;
  instanceId: string;
  pid: number | null;
  version: string | null;
  lastSeenAt: string;
}

export interface DaemonDiagnostics {
  ownership: DaemonOwnership;
  pid: number | null;
  port: number | null;
  version: string | null;
  protocolVersion: number | null;
  expectedProtocolVersion: number;
  mode: DaemonRunMode | null;
  instanceId: string | null;
  startedAt: string | null;
  protocolOutdated: boolean;
  activeMcpClients: DaemonMcpClientEntry[];
}

export type ArtifactKind = 'design' | 'design-system';

export interface ArtifactMeta {
  id: string;
  title: string;
  description?: string;
  kind?: ArtifactKind;
  designSystemVersion?: 1 | 2;
  pinned?: boolean;
  locked?: boolean;
  archived?: boolean;
  archivedAt?: string;
  archiveOriginalBytes?: number;
  archiveCompressedBytes?: number;
  designSystemId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveArtifactResult {
  meta: ArtifactMeta;
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
}

export interface ProjectManifest {
  id: string;
  name: string;
  workspacePath?: string;
  designSystemLocked?: boolean;
  createdAt: string;
  updatedAt: string;
  artifacts: ArtifactMeta[];
}

export interface LockedElementEntry {
  frameId: string;
  dcId?: string;
  selector: string;
  label?: string;
  lockedAt: string;
}

export interface ArtifactLocks {
  frames: string[];
  elements: LockedElementEntry[];
}

export interface PatchArtifactFrameInput {
  html: string;
  title?: string;
  note?: string;
  width?: number;
  height?: number;
  createIfMissing?: boolean;
  preserveStyleOverrides?: boolean;
}

export interface StyleOverrideRule {
  frameId: string | null;
  selector: string;
  cssSelector: string;
  properties: Record<string, string>;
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

export type AiHostId = 'antigravity' | 'codex';

export type AiHostConnectionState =
  | 'not-installed'
  | 'disabled'
  | 'needs-restart'
  | 'configured'
  | 'connected';

export interface DaemonMcpHostStatus {
  connected: boolean;
  lastSeenAt: string | null;
  activeCount: number;
}

export interface AiHostIntegrationStatus {
  host: AiHostId;
  state: AiHostConnectionState;
  pluginInstalled: boolean;
  pluginDisabled: boolean;
  pluginInstallPath: string;
  pluginSourcePath: string | null;
  pluginInstalledVersion: string | null;
  pluginBundledVersion: string | null;
  pluginOutdated: boolean;
  pluginIsSymlink: boolean;
  pluginAutoSyncedVersion?: string | null;
  mcpConnected: boolean;
  mcpLastSeenAt: string | null;
  mcpVerificationSource?: 'heartbeat' | 'process-probe' | 'none';
  mcpProcessPid?: number | null;
  /** Resolved host CLI binary path (e.g. bundled ChatGPT.app codex CLI or PATH codex). */
  cliPath?: string | null;
  /** Local plugin marketplace directory path when installed via marketplace (Codex). */
  marketplacePath?: string | null;
  /** Qualified plugin identifier when registered in a marketplace (e.g. antielement-design@antielement-design). */
  pluginId?: string | null;
  /** Whether a staged local marketplace exists even if not yet enabled inside Codex. */
  marketplaceRegistered?: boolean;
}

export type AiHostsIntegrationStatus = Record<AiHostId, AiHostIntegrationStatus>;

export type AppUpdateStatusKind =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready-to-install'
  | 'installing'
  | 'error';

export type AppUpdateInstallCapability = 'auto-replace' | 'manual-download' | 'unsupported';

export interface AppUpdateReleaseInfo {
  version: string;
  tagName: string;
  publishedAt: string | null;
  releaseUrl: string;
  notes: string;
  packageUrl?: string | null;
  packageName?: string | null;
  packageSize?: number | null;
  packageSha256?: string | null;
  zipUrl: string | null;
  zipName: string | null;
  zipSize: number | null;
  zipSha256: string | null;
  dmgUrl: string | null;
  dmgName: string | null;
}

export interface AppUpdateState {
  status: AppUpdateStatusKind;
  currentVersion: string;
  checkedAt: string | null;
  capability: AppUpdateInstallCapability;
  capabilityReason: string | null;
  release: AppUpdateReleaseInfo | null;
  downloadedBytes: number;
  totalBytes: number | null;
  progressPercent: number | null;
  downloadedFilePath: string | null;
  error: string | null;
  canRetry: boolean;
}

export interface AppUpdateActionResult {
  ok: boolean;
  state: AppUpdateState;
  fallbackOpened?: boolean;
  error?: string;
}

export interface PluginInstallResult {
  ok: boolean;
  host: AiHostId;
  mode?: 'copied' | 'symlink-preserved' | 'codex-cli' | 'codex-marketplace-staged';
  installPath?: string;
  marketplacePath?: string;
  status?: AiHostIntegrationStatus;
  hosts?: AiHostsIntegrationStatus;
  error?: string;
}

export interface PluginUninstallResult {
  ok: boolean;
  host: AiHostId;
  hosts?: AiHostsIntegrationStatus;
  error?: string;
}

export type DaemonWsEvent =
  | { type: 'projects.updated'; projects: ProjectManifest[] }
  | { type: 'project.updated'; projectId: string; manifest: ProjectManifest }
  | { type: 'designSystem.updated'; projectId: string; updatedAt: string; mutationId?: string }
  | {
      type: 'artifact.updated';
      projectId: string;
      artifactId: string;
      updatedAt: string;
      mutationId?: string;
    }
  | { type: 'artifact.deleted'; projectId: string; artifactId: string }
  | { type: 'comments.updated'; projectId: string; artifactId: string; comments: CommentItem[] }
  | { type: 'locks.updated'; projectId: string; artifactId: string; locks: ArtifactLocks }
  | {
      type: 'fonts.updated';
      projectId: string;
      artifactId?: string;
      scope: 'project' | 'artifact';
      updatedAt: string;
    }
  | { type: 'mcp.connected'; lastSeenAt: string; host?: AiHostId }
  | { type: 'mcp.disconnected'; host?: AiHostId; activeHosts?: AiHostId[] }
  | { type: 'daemon.replacing'; reason: string; replacedByVersion?: string }
  | {
      type: 'agent.activity';
      activity: AgentActivityState | null;
      projectId?: string;
      artifactId?: string | null;
    }
  | {
      type: 'studio.openArtifact';
      projectId: string;
      artifactId: string;
      frameId?: string | null;
      focusWindow?: boolean;
      alreadyActive?: boolean;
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
  designSystemLocked?: boolean;
}

export interface UpsertArtifactInput {
  title?: string;
  description?: string;
  kind?: ArtifactKind;
  designSystemVersion?: 1 | 2;
  pinned?: boolean;
  designSystemId?: string | null;
  html: string;
  preserveStyleOverrides?: boolean;
  /** Optional optimistic concurrency check: rejects with 409 VERSION_CONFLICT if disk updatedAt differs. */
  expectedUpdatedAt?: string;
}

export interface UpdateArtifactMetaInput {
  title?: string;
  description?: string;
  kind?: ArtifactKind;
  designSystemVersion?: 1 | 2;
  pinned?: boolean;
  locked?: boolean;
  designSystemId?: string | null;
}

export interface DesignSystemColorToken {
  name: string;
  value: string;
  usage?: string;
  theme?: string;
}

export interface DesignSystemTypeFont {
  family: string;
  file?: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
}

export interface DesignSystemFontInput {
  family: string;
  file?: string;
  sourcePath?: string;
  contentBase64?: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
}

export interface DesignSystemTypeStyle {
  name: string;
  fontSize: string | number;
  lineHeight?: string | number;
  fontWeight?: number | string;
  letterSpacing?: string | number;
  sample?: string;
  usage?: string;
}

export interface DesignSystemTypeGroup {
  name: string;
  family?: string;
  note?: string;
  styles: DesignSystemTypeStyle[];
}

export interface DesignSystemSimpleToken {
  name: string;
  value: string | number;
  usage?: string;
}

export interface DesignSystemTokenCategory {
  note?: string;
  tokens: DesignSystemSimpleToken[];
}

export interface DesignSystemTokens {
  name?: string;
  version?: number;
  meta?: Record<string, unknown>;
  color?: {
    themes?: Array<{ id: string; name: string }>;
    tokens: DesignSystemColorToken[];
  };
  type?: {
    fonts?: DesignSystemTypeFont[];
    families?: Record<string, string>;
    groups?: DesignSystemTypeGroup[];
  };
  spacing?: DesignSystemTokenCategory;
  radius?: DesignSystemTokenCategory;
  shadow?: DesignSystemTokenCategory;
  squircle?: DesignSystemTokenCategory;
  layout?: DesignSystemTokenCategory;
  motion?: DesignSystemTokenCategory;
}

export interface DesignSystemDocEntry {
  id: string;
  title: string;
  path: string;
  category: 'overview' | 'component' | 'asset' | 'code';
  format: 'markdown' | 'code' | 'html';
  group?: string;
  content: string;
  frameId?: string;
}

export interface DesignSystemNavChild {
  id: string;
  label: string;
  subtitle?: string;
  frameId: string;
  docId?: string;
}

export interface DesignSystemNavItem {
  id: string;
  label: string;
  icon: string;
  frameId: string;
  badge?: string | number;
  children?: DesignSystemNavChild[];
}

export interface DesignSystemFileEntry {
  path: string;
  size: number;
  kind: 'markdown' | 'json' | 'css' | 'ts' | 'html' | 'svg' | 'font' | 'image' | 'other';
}

export interface DesignSystemPackage {
  schemaVersion: 2;
  source: 'claude-design' | 'antielement';
  title: string;
  namespace?: string;
  tagline?: string;
  syncedAt?: string;
  lastChange?: {
    by?: string;
    at?: string;
    via?: string;
    note?: string;
  };
  tokens?: DesignSystemTokens;
  nav: DesignSystemNavItem[];
  docs: DesignSystemDocEntry[];
  files: DesignSystemFileEntry[];
  hasBundleCss?: boolean;
  hasTypeDefs?: boolean;
  componentCount?: number;
  assetCount?: number;
}

export interface ArtifactDesignSystemResponse {
  isLegacy: boolean;
  locked: boolean;
  package: DesignSystemPackage | null;
  projectDesignMd: string;
}

export interface DesignSystemComponentPreviewInput {
  name: string;
  group?: string;
  subtitle?: string;
  height?: number;
  html: string;
  readme?: string;
}

export interface DesignSystemAssetGroupInput {
  name: string;
  tile?: 'xs' | 's' | 'm' | 'l';
  readme?: string;
  files: Array<{
    name: string;
    content: string;
    encoding?: 'utf8' | 'base64';
    mimeType?: string;
  }>;
}

export interface UpsertDesignSystemPackageInput {
  artifactId?: string;
  title?: string;
  namespace?: string;
  tagline?: string;
  source?: 'claude-design' | 'antielement';
  tokens: DesignSystemTokens;
  fonts?: DesignSystemFontInput[];
  readme?: string;
  bundleCss?: string;
  typeDefs?: string;
  componentPreviews?: DesignSystemComponentPreviewInput[];
  assetGroups?: Record<string, DesignSystemAssetGroupInput>;
  syncToProject?: boolean;
  generateArtifact?: boolean;
}

export type DesignSystemTokenPatch =
  | { kind: 'color'; name: string; value: string }
  | {
      kind: 'type';
      groupName: string;
      styleName: string;
      family?: string;
      fontSize?: string | number;
      lineHeight?: string | number;
      fontWeight?: string | number;
      letterSpacing?: string | number;
    }
  | {
      kind: 'simple';
      category: 'spacing' | 'radius' | 'shadow' | 'squircle' | 'layout' | 'motion';
      name: string;
      value: string;
    };

export interface UpsertDesignSystemPackageResult {
  package: DesignSystemPackage;
  artifact?: {
    meta: ArtifactMeta;
    manifest: ProjectManifest;
  };
  syncedDesignMd: boolean;
}

export interface DesignSystemFilePayload {
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
  mimeType: string;
  size: number;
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
  locks: ArtifactLocks;
  styleOverrides?: StyleOverrideRule[];
}

export interface DesktopStatusSnapshot {
  state: 'connected' | 'disconnected' | 'error';
  daemonInfo?: DaemonInfo;
  diagnostics?: DaemonDiagnostics;
  restarted?: boolean;
  projects: ProjectManifest[];
  hosts?: AiHostsIntegrationStatus;
  error?: string;
}

export type StudioActiveView = 'home' | 'canvas' | 'full-window';

export interface StudioSettings {
  locale?: SupportedLocale;
  updatedAt?: string;
}

export interface ActiveStudioContext {
  view: StudioActiveView;
  projectId: string | null;
  artifactId: string | null;
  frameId: string | null;
  locale?: SupportedLocale;
  updatedAt: string;
}

export interface SetStudioContextInput {
  view?: StudioActiveView;
  projectId?: string | null;
  artifactId?: string | null;
  frameId?: string | null;
  locale?: SupportedLocale;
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
  skipped?: boolean;
  connectedClients: number;
  projectId: string;
  artifactId: string;
  artifactTitle: string;
  frameId?: string | null;
}

export type AgentActivityPhase = 'working' | 'applying' | 'done' | 'error';

export interface AgentActivityState {
  id: string;
  projectId: string;
  artifactId?: string | null;
  frameId?: string | null;
  host?: AiHostId;
  phase: AgentActivityPhase;
  message?: string;
  operation?: string;
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface SetAgentActivityRequest {
  projectId: string;
  artifactId?: string | null;
  frameId?: string | null;
  host?: AiHostId;
  phase: AgentActivityPhase | 'idle';
  message?: string;
  operation?: string;
  ttlMs?: number;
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
  locale?: SupportedLocale;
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

export interface CopyPngToClipboardRequest {
  frame: ExportFrameEntry;
  scale?: 1 | 2;
  clipRect?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface CopyPngToClipboardResult {
  ok: boolean;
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

export type WorkspaceFontScope = 'project' | 'artifact' | 'design-system';

export type WorkspaceFontFallback =
  | 'sans-serif'
  | 'serif'
  | 'monospace'
  | 'cursive'
  | 'fantasy'
  | 'system-ui';

export interface WorkspaceFontForgeSource {
  fontFamily: string;
  fullName: string;
  licenseStatus: 'open-source' | 'commercial-risk' | 'unknown';
  detectedLicense?: string | null;
  copyright?: string | null;
  licenseURL?: string | null;
}

export interface WorkspaceFontForgeMeta {
  jobId: string;
  revision?: string;
  mode: 'latin' | 'cjk';
  styleName?: string;
  coveredChars: string[];
  charsetSummary: string;
  skeletonFamily: string;
  licenseStatus: 'open-source' | 'commercial-risk' | 'unknown';
  skeletonSources?: WorkspaceFontForgeSource[];
  generatedByHost?: AiHostId;
  ttfFile?: string;
  licenseFile?: string;
  glyphsFile?: string;
  styleSummary?: string;
}

export interface WorkspaceFontEntry {
  id: string;
  family: string;
  label?: string;
  scope: WorkspaceFontScope;
  artifactId?: string;
  kind: 'file' | 'css-url';
  fallback?: WorkspaceFontFallback;
  note?: string;
  file?: string;
  mimeType?: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
  cssUrl?: string;
  fileUrl?: string;
  forge?: WorkspaceFontForgeMeta;
  createdAt: string;
  updatedAt: string;
}

export interface InjectFontInput {
  id?: string;
  family?: string;
  label?: string;
  fallback?: WorkspaceFontFallback;
  note?: string;
  sourcePath?: string;
  contentBase64?: string;
  file?: string;
  fontUrl?: string;
  cssUrl?: string;
  googleFont?: string;
  weights?: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
  forge?: WorkspaceFontForgeMeta;
}

export interface InjectFontsRequest {
  scope?: 'project' | 'artifact';
  artifactId?: string;
  fonts: InjectFontInput[];
}

export interface WorkspaceFontsResponse {
  projectId: string;
  artifactId?: string;
  fonts: WorkspaceFontEntry[];
  builtinFonts?: BuiltinFontDefinition[];
  updatedAt: string;
}

export interface InjectFontsResult {
  projectId: string;
  scope: 'project' | 'artifact';
  artifactId?: string;
  injected: WorkspaceFontEntry[];
  fonts: WorkspaceFontEntry[];
  updatedAt: string;
}

export type FontForgeSkeletonPreset =
  | 'inter-bold'
  | 'space-grotesk-bold'
  | 'plus-jakarta-sans-bold'
  | 'playfair-display-bold'
  | 'instrument-serif';

export type FontForgeCharsetPreset = 'latin-upper' | 'latin-lower' | 'digits-punct';

export interface FontForgeLicenseAuditSummary {
  status: 'open-source' | 'commercial-risk' | 'unknown';
  fontFamily: string;
  fullName: string;
  detectedLicense: string | null;
  copyright: string | null;
  licenseURL: string | null;
  manufacturer: string | null;
  warnings: string[];
  recommendedAction: string;
}

export interface PrepareFontGridRequest {
  jobId?: string;
  skeletonPreset?: FontForgeSkeletonPreset;
  fontPath?: string;
  ttcIndex?: number;
  weight?: number;
  charsetPreset?: FontForgeCharsetPreset;
  customText?: string;
  mode?: 'latin' | 'cjk';
  styleBrief?: string;
  allowCommercialRisk?: boolean;
}

export interface PrepareFontGridResult {
  projectId: string;
  jobId: string;
  mode: 'latin' | 'cjk';
  aspectRatio: '3:2' | '1:1';
  chars: string[];
  gridInputPath: string;
  gridSpecPath: string;
  promptPath: string;
  promptTemplate: string;
  missingSkeletonChars: string[];
  licenseAudit: FontForgeLicenseAuditSummary;
  createdAt: string;
}

export interface CompileFontFromGridRequest {
  jobId: string;
  familyName: string;
  styleName?: string;
  weightClass?: number;
  gridImagePath?: string;
  gridImageBase64?: string;
  scope?: 'project' | 'artifact';
  artifactId?: string;
  fontId?: string;
  mergeMode?: 'auto' | 'merge' | 'replace';
  label?: string;
  fallback?: WorkspaceFontFallback;
  note?: string;
  styleSummary?: string;
  autoInject?: boolean;
  mapLowercaseToUppercase?: boolean;
  synthesizePunctuation?: boolean;
}

export interface CompileFontFromGridResult {
  projectId: string;
  jobId: string;
  revision: string;
  familyName: string;
  styleName: string;
  postscriptName: string;
  weightClass: number;
  cssStyle: 'normal' | 'italic';
  ttfPath: string;
  woff2Path: string;
  licensePath: string;
  ttfBytes: number;
  woff2Bytes: number;
  coveredChars: string[];
  missingChars: string[];
  charsetSummary: string;
  mergedWithPrevious: boolean;
  alignmentMethod: 'guide-lines' | 'projection-fallback';
  maxLineDriftPx: number;
  warnings: string[];
  autoInjected: boolean;
  scope?: 'project' | 'artifact';
  artifactId?: string;
  injected?: WorkspaceFontEntry[];
  fonts?: WorkspaceFontEntry[];
  updatedAt: string;
}

export interface ExportWorkspaceFontRequest {
  projectId: string;
  fontId: string;
  family: string;
  scope: WorkspaceFontScope;
  artifactId?: string;
  includeFamilyStyles?: boolean;
}

export interface ExportWorkspaceFontResult {
  ok: boolean;
  canceled?: boolean;
  filePath?: string;
  error?: string;
}
