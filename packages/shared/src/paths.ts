import os from 'node:os';
import path from 'node:path';
import type { TypedArtifactKind } from './types.js';
import {
  LEGACY_ANTIELEMENT_HOME_DIRNAME,
  VIBIT_HOME_DIRNAME,
  VIBIT_MIGRATION_LOCK_FILENAME,
} from './vibitHomeMigration.js';

export {
  ensureVibitHomeMigrated,
  LEGACY_ANTIELEMENT_HOME_DIRNAME,
  VIBIT_HOME_DIRNAME,
  VIBIT_MIGRATING_MARKER,
  VIBIT_MIGRATION_LOCK_FILENAME,
  type EnsureVibitHomeMigratedOptions,
  type VibitHomeMigrationAction,
  type VibitHomeMigrationResult,
} from './vibitHomeMigration.js';

export const DEFAULT_DAEMON_PORT = 47821;
export const DEFAULT_DAEMON_PORT_FALLBACK_COUNT = 20;
/**
 * Monotonically increasing Daemon HTTP/WS capability protocol version.
 * Bump whenever new Daemon endpoints/payload fields (e.g. mcpHosts, graceful shutdown)
 * require a newer Daemon process to supersede an older running one.
 */
export const DAEMON_PROTOCOL_VERSION = 6;

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

/**
 * Validates identifiers used as filesystem segment names to prevent path traversal.
 */
export function assertSafeId(id: string, label = 'id'): void {
  if (!SAFE_ID_PATTERN.test(id)) {
    throw new Error(
      `Invalid ${label} "${id}": only alphanumeric characters, hyphens, and underscores are allowed.`,
    );
  }
}

/**
 * Returns the global vibit data directory (~/.vibit by default).
 * Priority: `overrideHome` -> `process.env.VIBIT_HOME` -> `process.env.ANTIELEMENT_HOME` -> `~/.vibit`.
 */
export function getGlobalHomeDir(overrideHome?: string): string {
  if (overrideHome && overrideHome.trim().length > 0) {
    return path.resolve(overrideHome);
  }
  const vibitEnv = process.env.VIBIT_HOME;
  if (vibitEnv && vibitEnv.trim().length > 0) {
    return path.resolve(vibitEnv.trim());
  }
  const legacyEnv = process.env.ANTIELEMENT_HOME;
  if (legacyEnv && legacyEnv.trim().length > 0) {
    return path.resolve(legacyEnv.trim());
  }
  return path.join(os.homedir(), VIBIT_HOME_DIRNAME);
}

/**
 * Returns the legacy pre-v0.4 global data directory (~/.antielement-design).
 */
export function getLegacyGlobalHomeDir(userHomeDir?: string): string {
  const base =
    userHomeDir && userHomeDir.trim().length > 0 ? path.resolve(userHomeDir) : os.homedir();
  return path.join(base, LEGACY_ANTIELEMENT_HOME_DIRNAME);
}

/**
 * Returns the sibling cross-process migration lock path (<homedir>/.vibit.migration.lock).
 */
export function getVibitMigrationLockPath(userHomeDir?: string): string {
  const base =
    userHomeDir && userHomeDir.trim().length > 0 ? path.resolve(userHomeDir) : os.homedir();
  return path.join(base, VIBIT_MIGRATION_LOCK_FILENAME);
}

/**
 * Returns the managed Motion video toolchains directory (~/.vibit/toolchains/motion).
 */
export function getMotionToolchainsDir(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'toolchains', 'motion');
}

/**
 * Returns the path to daemon.json used for local Daemon discovery.
 */
export function getDaemonInfoPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'daemon.json');
}

/**
 * Returns the path to the private control secret file (~/.vibit/daemon-control.json, mode 0600)
 * kept strictly separate from public `daemon.json` discovery metadata.
 */
export function getDaemonControlPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'daemon-control.json');
}

/**
 * Returns the path to the exclusive startup lock file (~/.vibit/daemon.lock)
 * used to prevent split-brain concurrent Daemon launches.
 */
export function getDaemonLockPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'daemon.lock');
}

/**
 * Returns the path to global Studio settings (settings.json) under ~/.vibit.
 */
export function getStudioSettingsPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'settings.json');
}

/**
 * Returns the host-agnostic shared MCP runtime directory (~/.vibit/runtime).
 */
export function getSharedRuntimeDir(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'runtime');
}

/**
 * Returns the local Codex plugin marketplace root (~/.vibit/codex-marketplace).
 */
export function getCodexMarketplaceDir(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'codex-marketplace');
}

/**
 * Returns the root directory where all design projects are stored.
 */
export function getProjectsDir(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'projects');
}

/**
 * Resolves a project's directory after validating its identifier against path traversal.
 */
export function getProjectDir(projectId: string, homeDir?: string): string {
  assertSafeId(projectId, 'projectId');
  return path.join(getProjectsDir(homeDir), projectId);
}

export function getProjectManifestPath(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'manifest.json');
}

export function getProjectDesignSystemPath(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'DESIGN.md');
}

export function getProjectDesignSystemDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'design-system');
}

export function getProjectFontsDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'fonts');
}

export function getProjectFontsManifestPath(projectId: string, homeDir?: string): string {
  return path.join(getProjectFontsDir(projectId, homeDir), 'fonts.json');
}

export function getProjectFontForgeDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectFontsDir(projectId, homeDir), '_forge');
}

export function getFontForgeJobDir(
  projectId: string,
  jobId: string,
  homeDir?: string,
): string {
  assertSafeId(jobId, 'jobId');
  return path.join(getProjectFontForgeDir(projectId, homeDir), jobId);
}

export function getProjectArtifactsDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'artifacts');
}

export function getProjectArchivesDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'archives');
}

export function getArtifactArchivePath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  assertSafeId(artifactId, 'artifactId');
  return path.join(getProjectArchivesDir(projectId, homeDir), `${artifactId}.zip`);
}

export function getArtifactDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  assertSafeId(artifactId, 'artifactId');
  return path.join(getProjectArtifactsDir(projectId, homeDir), artifactId);
}

export function getArtifactHtmlPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'index.html');
}

export function payloadFileName(kind: TypedArtifactKind): string {
  return kind + '-artifact.json';
}

export function getArtifactPayloadPath(
  projectId: string,
  artifactId: string,
  kind: TypedArtifactKind,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), payloadFileName(kind));
}

export function getArtifactCommentsPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'comments.json');
}

export function getArtifactLocksPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'locks.json');
}

export function getArtifactTweaksPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'tweaks.json');
}

export function getArtifactVendorDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), '_vendor');
}

export function getMotionVibitMetaPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'motion.vibit.json');
}

export function getMotionHyperframesConfigPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'hyperframes.json');
}

export function getMotionRendersDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'renders');
}

export function getMotionReleasesDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'releases');
}

export function getMotionRenderSnapshotsDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), '.render-snapshots');
}

export function getArtifactDesignSystemDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'design-system');
}

export function getArtifactFontsDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), 'fonts');
}

export function getArtifactFontsManifestPath(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return path.join(getArtifactFontsDir(projectId, artifactId, homeDir), 'fonts.json');
}

export function getProjectAssetsDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'assets');
}

export function getProjectVersionsDir(projectId: string, homeDir?: string): string {
  return path.join(getProjectDir(projectId, homeDir), 'versions');
}

export function getThumbnailCacheDir(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'cache', 'thumbnails');
}

const SAFE_VERSION_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Returns the global Tier 2 downloadable vendor motion library cache root
 * (`~/.vibit/cache/vendor-libs`), or a specific `<libId>@<version>` subdirectory
 * when `libId` and `version` are provided.
 */
export function getVendorLibCacheDir(homeDir?: string): string;
export function getVendorLibCacheDir(
  libId: string,
  version: string,
  homeDir?: string,
): string;
export function getVendorLibCacheDir(
  homeDirOrLibId?: string,
  version?: string,
  homeDir?: string,
): string {
  if (typeof version === 'string') {
    const libId = homeDirOrLibId ?? '';
    assertSafeId(libId, 'libId');
    if (!SAFE_VERSION_SEGMENT_PATTERN.test(version) || version.includes('..')) {
      throw new Error(`Invalid vendor library version "${version}".`);
    }
    return path.join(getGlobalHomeDir(homeDir), 'cache', 'vendor-libs', `${libId}@${version}`);
  }
  return path.join(getGlobalHomeDir(homeDirOrLibId), 'cache', 'vendor-libs');
}

function sanitizeThumbnailSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'item';
}

export function getThumbnailArtifactPrefix(projectId: string, artifactId: string): string {
  return `${sanitizeThumbnailSegment(projectId)}__${sanitizeThumbnailSegment(artifactId)}__`;
}
