import type { TypedArtifactKind } from './types.js';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_DAEMON_PORT = 47821;
export const DEFAULT_DAEMON_PORT_FALLBACK_COUNT = 20;
/**
 * Monotonically increasing Daemon HTTP/WS capability protocol version.
 * Bump whenever new Daemon endpoints/payload fields (e.g. mcpHosts, graceful shutdown)
 * require a newer Daemon process to supersede an older running one.
 */
export const DAEMON_PROTOCOL_VERSION = 5;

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
 * Returns the global vibit data directory (~/.antielement-design by default).
 */
export function getGlobalHomeDir(overrideHome?: string): string {
  if (overrideHome) {
    return path.resolve(overrideHome);
  }
  const envHome = process.env.ANTIELEMENT_HOME;
  if (envHome && envHome.trim().length > 0) {
    return path.resolve(envHome);
  }
  return path.join(os.homedir(), '.antielement-design');
}

/**
 * Returns the path to daemon.json used for local Daemon discovery.
 */
export function getDaemonInfoPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'daemon.json');
}

/**
 * Returns the path to the private control secret file (~/.antielement-design/daemon-control.json, mode 0600)
 * kept strictly separate from public `daemon.json` discovery metadata.
 */
export function getDaemonControlPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'daemon-control.json');
}

/**
 * Returns the path to the exclusive startup lock file (~/.antielement-design/daemon.lock)
 * used to prevent split-brain concurrent Daemon launches.
 */
export function getDaemonLockPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'daemon.lock');
}

/**
 * Returns the path to global Studio settings (settings.json) under ~/.antielement-design.
 */
export function getStudioSettingsPath(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'settings.json');
}

/**
 * Returns the host-agnostic shared MCP runtime directory (~/.antielement-design/runtime).
 */
export function getSharedRuntimeDir(homeDir?: string): string {
  return path.join(getGlobalHomeDir(homeDir), 'runtime');
}

/**
 * Returns the local Codex plugin marketplace root (~/.antielement-design/codex-marketplace).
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
 * (`~/.antielement-design/cache/vendor-libs`), or a specific `<libId>@<version>` subdirectory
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
