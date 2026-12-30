import type { CanvasViewRequest } from './canvasView.js';
import type { BuiltinFontDefinition } from './builtinFonts.js';
import type { CanvasEdit, CanvasEditOptions, CanvasOutlineContext } from './canvasEditing.js';
import type { SupportedLocale } from './i18n.js';
import type {
  MotionArtifactSummary,
  MotionCommentTarget,
  MotionLocks,
  MotionRenderJob,
  MotionToolchainStatus,
} from './videoMotionTypes.js';
import type {
  AeMotionContext,
  BundledVendorLibId,
  DownloadableVendorLibId,
  VendorLibCatalogEntry,
  VendorLibStatus,
  VendorLibTier,
  VendorMotionLibId,
  VendorScriptEndpointId,
} from './motionBridge.js';
import type {
  ArtifactTweakState,
  EffectiveTweaks,
  TweakConflictItem,
  TweakFieldControlKind,
  TweakFieldOption,
  TweakFieldSchema,
  TweakLayerState,
  TweakPatchOp,
  TweakSchemaMap,
  TweakValueBasicKind,
} from './tweaksState.js';

export type {
  AeMotionContext,
  ArtifactTweakState,
  BundledVendorLibId,
  DownloadableVendorLibId,
  EffectiveTweaks,
  TweakConflictItem,
  TweakFieldControlKind,
  TweakFieldOption,
  TweakFieldSchema,
  TweakLayerState,
  TweakPatchOp,
  TweakSchemaMap,
  TweakValueBasicKind,
  VendorLibCatalogEntry,
  VendorLibStatus,
  VendorLibTier,
  VendorMotionLibId,
  VendorScriptEndpointId,
};

export type DaemonRunMode = 'desktop-packaged' | 'desktop-dev' | 'standalone';

export interface DaemonInfo {
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  version: string;
  /** Per-session loopback token used by the local Electron Desktop renderer to authenticate even under `file://` (`Origin: null`). */
  sessionToken?: string;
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

export const HTML_ARTIFACT_KINDS = ['design', 'design-system'] as const;
export const TYPED_ARTIFACT_KINDS = ['icon', 'font', 'palette', 'logo'] as const;
export const MOTION_ARTIFACT_KINDS = ['motion'] as const;
export const CUSTOM_WORKBENCH_ARTIFACT_KINDS = [
  ...TYPED_ARTIFACT_KINDS,
  ...MOTION_ARTIFACT_KINDS,
] as const;
export const ALL_ARTIFACT_KINDS = [
  ...HTML_ARTIFACT_KINDS,
  ...TYPED_ARTIFACT_KINDS,
  ...MOTION_ARTIFACT_KINDS,
] as const;
export type HtmlArtifactKind = (typeof HTML_ARTIFACT_KINDS)[number];
export type TypedArtifactKind = (typeof TYPED_ARTIFACT_KINDS)[number];
export type MotionArtifactKind = (typeof MOTION_ARTIFACT_KINDS)[number];
export type CustomWorkbenchArtifactKind = (typeof CUSTOM_WORKBENCH_ARTIFACT_KINDS)[number];
export type ArtifactKind = (typeof ALL_ARTIFACT_KINDS)[number];

export const ARTIFACT_KIND_TIER: Record<ArtifactKind, number> = {
  palette: 0,
  font: 1,
  icon: 1,
  logo: 2,
  'design-system': 3,
  design: 4,
  motion: 4,
};

export interface ArtifactRef {
  artifactId: string;
  kind: ArtifactKind;
  alias: string;
  lastSyncedRevision?: number;
}

export type ArtifactSummary =
  | {
      kind: 'icon';
      style: string;
      count: number;
      revision: number;
      pendingCandidates?: number;
      previewSvgs?: string[];
    }
  | {
      kind: 'font';
      family: string;
      styles: string[];
      glyphCount: number;
      sampleText?: string;
    }
  | {
      kind: 'palette';
      primaryColors: string[];
      /** Preview colors may include accents, overlap, or be truncated. */
      rampCount?: number;
      tokenCount: number;
      hasDarkTheme?: boolean;
    }
  | {
      kind: 'logo';
      lockups: string[];
      colorways: string[];
      primarySvg?: string;
      revision: number;
    }
  | MotionArtifactSummary;

export interface ArtifactMeta {
  /** Revisions actually applied to this canvas via its design system. */
  inheritedSync?: ArtifactRef[];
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
  refs?: ArtifactRef[];
  summary?: ArtifactSummary;
  primaryDesignSystem?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveArtifactResult {
  meta: ArtifactMeta;
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
}

export interface LinkedWorkspaceEntry {
  path: string;
  /** Canonical shared `.git` directory resolved from `path` (matches main repo + all Git worktrees). */
  gitCommonDir?: string;
  /** Main Git repository root resolved from `gitCommonDir` (fallback if a bound worktree is deleted). */
  gitRepoRoot?: string;
}

export interface ProjectManifest {
  id: string;
  name: string;
  /** Primary linked workspace path (mirrored from `workspaces[0].path` for backwards compatibility). */
  workspacePath?: string;
  /** Canonical shared `.git` directory resolved from `workspacePath` (matches main repo + all Git worktrees). */
  gitCommonDir?: string;
  /** Main Git repository root resolved from `gitCommonDir` (fallback if a bound worktree is deleted). */
  gitRepoRoot?: string;
  /** All code repositories linked to this design project (supports multi-repo + Git worktrees). */
  workspaces?: LinkedWorkspaceEntry[];
  tailwindCssPath?: string;
  designSystemLocked?: boolean;
  primaryDesignSystemId?: string;
  createdAt: string;
  updatedAt: string;
  artifacts: ArtifactMeta[];
}

export type WorkspaceMatchReason = 'exact' | 'git-worktree' | 'subdir';

export interface WorkspaceMatchResult {
  projectId: string;
  reason: WorkspaceMatchReason;
  matchedPath: string;
  gitRepoRoot?: string;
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
  items?: string[];
  motion?: MotionLocks;
}

export interface PatchArtifactFrameInput extends CanvasEditOptions {
  html: string;
  title?: string;
  note?: string;
  width?: number;
  height?: number;
  createIfMissing?: boolean;
  preserveStyleOverrides?: boolean;
  compileTailwind?: boolean;
}

export interface StyleOverrideRule {
  frameId: string | null;
  selector: string;
  cssSelector: string;
  properties: Record<string, string>;
}

export type CommentAnchorKind =
  | 'element'
  | 'glyph'
  | 'icon'
  | 'swatch'
  | 'logo-variant'
  | 'motion';

export interface CommentAnchor {
  kind?: CommentAnchorKind;
  frameId?: string;
  dcId?: string;
  selector?: string;
  itemKey?: string;
  variantKey?: string;
  label?: string;
  motion?: MotionCommentTarget;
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
  | { type: 'studio.readCanvasView'; requestId: string; request: CanvasViewRequest }
  | { type: 'projects.updated'; projects: ProjectManifest[] }
  | { type: 'project.updated'; projectId: string; manifest: ProjectManifest }
  | { type: 'designSystem.updated'; projectId: string; updatedAt: string; mutationId?: string }
  | {
      type: 'artifact.updated';
      projectId: string;
      artifactId: string;
      updatedAt: string;
      mutationId?: string;
      canvasEdit?: CanvasEdit;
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
  | {
      type: 'vendorLibs.updated';
      libId: VendorMotionLibId;
      installed: boolean;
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
    }
  | {
      type: 'motion.updated';
      projectId: string;
      artifactId: string;
      revision: number;
      updatedAt: string;
      mutationId?: string;
    }
  | {
      type: 'motion.render.updated';
      projectId: string;
      artifactId: string;
      job: MotionRenderJob;
    }
  | {
      type: 'motion.toolchain.updated';
      status: MotionToolchainStatus;
    };

export interface CreateProjectInput {
  id: string;
  name: string;
  workspacePath?: string;
  workspacePaths?: string[];
  tailwindCssPath?: string;
  designSystem?: string;
}

export interface UpdateProjectInput {
  name?: string;
  workspacePath?: string | null;
  workspacePaths?: string[] | null;
  tailwindCssPath?: string | null;
  designSystemLocked?: boolean;
  primaryDesignSystemId?: string | null;
}

export interface UpsertArtifactInput extends CanvasEditOptions {
  /** Complete snapshot updates committed alongside this HTML. */
  syncedRefs?: ArtifactRef[];
  title?: string;
  description?: string;
  kind?: ArtifactKind;
  designSystemVersion?: 1 | 2;
  pinned?: boolean;
  designSystemId?: string | null;
  html: string;
  preserveStyleOverrides?: boolean;
  preserveEditModeTweaks?: boolean;
  explicitDesignDefaults?: Record<string, unknown>;
  compileTailwind?: boolean;
}

export interface UpdateArtifactMetaInput {
  title?: string;
  description?: string;
  kind?: ArtifactKind;
  designSystemVersion?: 1 | 2;
  pinned?: boolean;
  locked?: boolean;
  designSystemId?: string | null;
  summary?: ArtifactSummary | null;
  primaryDesignSystem?: boolean;
}

export interface UpsertArtifactPayloadInput {
  kind?: ArtifactKind;
  title?: string;
  description?: string;
  pinned?: boolean;
  payload: Record<string, unknown>;
  summary?: ArtifactSummary | null;
  refs?: ArtifactRef[];
  /** Optional optimistic concurrency check: rejects with 409 VERSION_CONFLICT if disk updatedAt differs. */
  expectedUpdatedAt?: string;
}

export interface DuplicateArtifactInput {
  title?: string;
  targetArtifactId?: string;
}

export interface MoveArtifactInput {
  targetProjectId: string;
  targetArtifactId?: string;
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

export interface WorkspaceMotionProfile {
  workspacePath: string | null;
  packageJsonFound: boolean;
  installedPackages: Record<string, string>;
  hasMotion: boolean;
  hasFramerMotion: boolean;
  hasGsap: boolean;
  hasPaperShaders: boolean;
  hasThree: boolean;
  hasCssAnimationPlugin: boolean;
  recommendedHandoffMode: 'css-only' | 'native-motion' | 'native-gsap' | 'mixed';
}

export interface PatchEditModeInput {
  op?: TweakPatchOp;
  edits?: Record<string, unknown>;
  keys?: string[];
  baseUpdatedAt?: string;
  baseDesignDefaults?: Record<string, unknown>;
  baseUserOverrides?: Record<string, unknown>;
}

export interface PatchEditModeResult {
  merged: EffectiveTweaks;
  tweakState: ArtifactTweakState;
  updatedAt: string;
}

export interface TweakConflictErrorPayload {
  code: 'TWEAK_CONFLICT';
  error: string;
  conflicts: TweakConflictItem[];
  tweakState: ArtifactTweakState;
  updatedAt: string;
  appliedKeys?: string[];
}

export interface ProjectSnapshot {
  project: ProjectManifest;
  designSystem: string;
  workspaceMotionProfile?: WorkspaceMotionProfile | null;
}

export interface ArtifactDetail {
  meta: ArtifactMeta;
  html: string;
  payload?: Record<string, unknown> | null;
  editModeDefaults: Record<string, unknown> | null;
  tweakState?: ArtifactTweakState | null;
  vendorLibs?: VendorLibStatus[];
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
  /** Canonical workspace directories explicitly authorized by the user in Desktop to run workspace Tailwind CSS compilation. */
  trustedWorkspaces?: string[];
  /** Canonical workspace subdirectories explicitly revoked/denied by the user (overrides inherited parent trust). */
  deniedWorkspaces?: string[];
  updatedAt?: string;
}

export interface WorkspaceTrustState {
  trustedWorkspaces: string[];
  deniedWorkspaces: string[];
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

export interface CaptureCookieInput {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  url?: string;
}

export interface CaptureMockRouteInput {
  /** Glob or substring matched against request URL (e.g. "* /api/auth/me*", "http://127.0.0.1:29316/api/venues*") */
  urlPattern: string;
  /** Optional HTTP method filter (e.g. "GET", "POST"); defaults to matching any non-OPTIONS method */
  method?: string;
  /** HTTP status code to return (default: 200) */
  status?: number;
  /** Content-Type header (default: "application/json; charset=utf-8" for objects/arrays, "text/plain; charset=utf-8" for strings) */
  contentType?: string;
  /** Optional extra response headers */
  headers?: Record<string, string>;
  /** JSON-serializable payload or raw string body */
  body?: unknown;
}

export interface CaptureLivePageInput {
  url: string;
  title?: string;
  description?: string;
  frameId?: string;
  frameTitle?: string;
  frameNote?: string;
  createProposalFrame?: boolean;
  proposalFrameId?: string;
  proposalFrameTitle?: string;
  proposalFrameNote?: string;
  lockBaseline?: boolean;
  width?: number;
  height?: number;
  selector?: string;
  waitForSelector?: string;
  waitMs?: number;
  cdpUrl?: string;
  cookies?: CaptureCookieInput[];
  headers?: Record<string, string>;
  localStorage?: Record<string, string>;
  /** Optional network-level API mocks fulfilled via CDP Fetch (works with dev DB real data or synthetic data without logging in) */
  mockRoutes?: CaptureMockRouteInput[];
  /** When false (default), abort before writing if a non-login URL redirected to a login/auth gate and return authRequired: true */
  allowAuthPage?: boolean;
  excludeSelectors?: string[];
  compileTailwind?: boolean;
  onConflict?: 'overwrite' | 'unique' | 'error';
}

export interface CaptureSnapshotPayload {
  pageTitle: string;
  finalUrl: string;
  viewportWidth: number;
  viewportHeight: number;
  scrollHeight: number;
  htmlClass?: string;
  htmlStyle?: string;
  bodyClass?: string;
  bodyStyle?: string;
  bodyComputed?: {
    backgroundColor: string;
    color: string;
    fontFamily: string;
    fontSize: string;
    lineHeight: string;
  };
  capturedCss: string;
  externalStylesheetUrls?: string[];
  rootHtml: string;
  dcIdCount?: number;
  sourceMappedCount?: number;
  warnings?: string[];
  hasPasswordForm?: boolean;
}

export interface CaptureSnapshotInput {
  snapshot: CaptureSnapshotPayload;
  title?: string;
  description?: string;
  frameId?: string;
  frameTitle?: string;
  frameNote?: string;
  createProposalFrame?: boolean;
  proposalFrameId?: string;
  proposalFrameTitle?: string;
  proposalFrameNote?: string;
  lockBaseline?: boolean;
  width?: number;
  height?: number;
  compileTailwind?: boolean;
  openInStudio?: boolean;
  /** How to handle an existing artifact with the same ID: 'overwrite' (default, enforces locks), 'unique' (auto-suffix -2, -3), or 'error' (409). */
  onConflict?: 'overwrite' | 'unique' | 'error';
}

export interface ArtifactOutlineNode {
  dcId: string;
  tag: string;
  source?: string;
  classes?: string;
  textPreview?: string;
  childCount: number;
  htmlBytes: number;
  locked?: boolean;
  children?: ArtifactOutlineNode[];
}

export interface ArtifactFrameOutline {
  frameId: string;
  title: string;
  note?: string;
  width: number;
  height: number;
  locked: boolean;
  capturedFrom?: string;
  htmlBytes: number;
  nodes: ArtifactOutlineNode[];
}

export interface ArtifactOutlineResponse extends CanvasOutlineContext {
  projectId: string;
  artifactId: string;
  title: string;
  locked: boolean;
  tailwindCompiled: boolean;
  tailwindCssPath?: string | null;
  totalHtmlBytes: number;
  frames: ArtifactFrameOutline[];
  element?: {
    frameId: string;
    dcId: string;
    tag: string;
    source?: string;
    locked: boolean;
    outerHtml: string;
    innerHtml?: string;
    truncated?: boolean;
  };
}

export type ElementPatchMode =
  | 'replace_inner'
  | 'replace_outer'
  | 'insert_before'
  | 'insert_after'
  | 'append'
  | 'prepend'
  | 'remove';

export interface PatchArtifactElementInput extends CanvasEditOptions {
  mode?: ElementPatchMode;
  html?: string;
  className?: string;
  preserveStyleOverrides?: boolean;
  compileTailwind?: boolean;
}

export interface CaptureLivePageResult {
  projectId: string;
  artifactId: string;
  /** True when target URL hit a login/auth gate and allowAuthPage was not set; artifact was NOT overwritten */
  authRequired?: boolean;
  authReason?: string;
  requestedUrl?: string;
  mockedRequestCount?: number;
  networkDiagnostics?: {
    failedRequests: Array<{ method: string; url: string; reason: string }>;
    unmockedApiRequests?: Array<{
      method: string;
      url: string;
      status?: number;
      reason?: string;
    }>;
    pageErrors: string[];
  };
  meta?: ArtifactMeta;
  capturedUrl: string;
  pageTitle: string;
  baselineFrameId?: string;
  proposalFrameId?: string;
  baselineLocked?: boolean;
  tailwindCompiled?: boolean;
  tailwindCssPath?: string | null;
  warnings: string[];
  outline?: ArtifactOutlineResponse;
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
