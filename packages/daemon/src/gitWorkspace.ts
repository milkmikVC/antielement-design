import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  LinkedWorkspaceEntry,
  ProjectManifest,
  WorkspaceMatchResult,
} from '@antielement/shared';

export interface GitWorkspaceIdentity {
  /** Canonical absolute path (realpath when existing, otherwise path.resolve). */
  resolvedPath: string;
  /** Whether the target directory currently exists on disk. */
  exists: boolean;
  /** Canonical shared `.git` directory across the main repo and all linked Git worktrees. */
  gitCommonDir?: string;
  /** Main repository working tree root (parent of `.git` common dir when standard layout). */
  gitRepoRoot?: string;
  /** True when `resolvedPath` is inside a linked Git worktree rather than the main worktree. */
  isWorktree: boolean;
}

const MAX_PARENT_TRAVERSAL = 16;

function normalizePathForCompare(targetPath: string): string {
  const cleaned = path.resolve(targetPath).replace(/[\\/]+$/, '');
  return process.platform === 'darwin' || process.platform === 'win32'
    ? cleaned.toLowerCase()
    : cleaned;
}

function isSameOrSubPath(childPath: string, parentPath: string): boolean {
  const child = normalizePathForCompare(childPath);
  const parent = normalizePathForCompare(parentPath);
  if (!child || !parent) {
    return false;
  }
  if (child === parent) {
    return true;
  }
  const sep = path.sep;
  return child.startsWith(`${parent}${sep}`);
}

async function tryRealpath(targetPath: string): Promise<{ resolved: string; exists: boolean }> {
  const abs = path.resolve(targetPath);
  try {
    const real = await fs.realpath(abs);
    return { resolved: real, exists: true };
  } catch {
    return { resolved: abs, exists: false };
  }
}

async function inspectGitEntryAt(dir: string): Promise<{
  gitCommonDir: string;
  gitRepoRoot?: string;
  isWorktree: boolean;
} | null> {
  const dotGitPath = path.join(dir, '.git');
  let stat;
  try {
    stat = await fs.lstat(dotGitPath);
  } catch {
    return null;
  }

  if (stat.isDirectory()) {
    const common = (await tryRealpath(dotGitPath)).resolved;
    const repoRoot = (await tryRealpath(dir)).resolved;
    return {
      gitCommonDir: common,
      gitRepoRoot: repoRoot,
      isWorktree: false,
    };
  }

  if (stat.isFile()) {
    let raw = '';
    try {
      raw = await fs.readFile(dotGitPath, 'utf8');
    } catch {
      return null;
    }
    const match = /^\s*gitdir:\s*(.+?)\s*$/im.exec(raw);
    if (!match?.[1]) {
      return null;
    }
    const gitDir = (await tryRealpath(path.resolve(dir, match[1]))).resolved;

    // Linked Git worktrees contain a `commondir` file pointing back to `<main-repo>/.git`
    const commonDirFile = path.join(gitDir, 'commondir');
    try {
      const commonRel = (await fs.readFile(commonDirFile, 'utf8')).trim();
      if (commonRel) {
        const gitCommonDir = (await tryRealpath(path.resolve(gitDir, commonRel))).resolved;
        const gitRepoRoot =
          path.basename(gitCommonDir).toLowerCase() === '.git'
            ? path.dirname(gitCommonDir)
            : undefined;
        return {
          gitCommonDir,
          gitRepoRoot,
          isWorktree: true,
        };
      }
    } catch {
      // No commondir file (e.g. git submodule or custom gitdir)
    }

    const gitRepoRoot =
      path.basename(gitDir).toLowerCase() === '.git' ? path.dirname(gitDir) : undefined;
    return {
      gitCommonDir: gitDir,
      gitRepoRoot,
      isWorktree: false,
    };
  }

  return null;
}

/**
 * Resolves a workspace directory's canonical path and shared Git repository identity
 * (`gitCommonDir` & `gitRepoRoot`), recognizing both main repositories, linked Git
 * worktrees, and nested subdirectories inside monorepos.
 */
export async function resolveGitWorkspaceIdentity(dirPath: string): Promise<GitWorkspaceIdentity> {
  const { resolved: resolvedPath, exists } = await tryRealpath(dirPath);
  if (!exists) {
    return {
      resolvedPath,
      exists: false,
      isWorktree: false,
    };
  }

  let current = resolvedPath;
  try {
    const stat = await fs.stat(current);
    if (!stat.isDirectory()) {
      current = path.dirname(current);
    }
  } catch {
    return {
      resolvedPath,
      exists: false,
      isWorktree: false,
    };
  }

  for (let depth = 0; depth < MAX_PARENT_TRAVERSAL; depth += 1) {
    const gitInfo = await inspectGitEntryAt(current);
    if (gitInfo) {
      return {
        resolvedPath,
        exists: true,
        gitCommonDir: gitInfo.gitCommonDir,
        gitRepoRoot: gitInfo.gitRepoRoot,
        isWorktree: gitInfo.isWorktree,
      };
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return {
    resolvedPath,
    exists: true,
    isWorktree: false,
  };
}

/**
 * Returns the normalized list of linked workspace entries for a project,
 * falling back cleanly to legacy single `workspacePath` fields when `workspaces`
 * is absent.
 */
export function getProjectWorkspaces(
  manifest: Pick<ProjectManifest, 'workspaces' | 'workspacePath' | 'gitCommonDir' | 'gitRepoRoot'>,
): LinkedWorkspaceEntry[] {
  if (Array.isArray(manifest.workspaces) && manifest.workspaces.length > 0) {
    return manifest.workspaces.filter((w) => typeof w?.path === 'string' && w.path.trim().length > 0);
  }
  const single = manifest.workspacePath?.trim();
  if (single) {
    return [
      {
        path: single,
        ...(manifest.gitCommonDir ? { gitCommonDir: manifest.gitCommonDir } : {}),
        ...(manifest.gitRepoRoot ? { gitRepoRoot: manifest.gitRepoRoot } : {}),
      },
    ];
  }
  return [];
}

/**
 * Resolves and deduplicates an array of workspace directory paths into
 * `LinkedWorkspaceEntry[]` records (deduplicating identical canonical paths as
 * well as sibling worktrees pointing to the same `gitCommonDir`).
 * For retained paths that temporarily do not exist on disk (e.g. a deleted Git
 * worktree), preserves any previously stored `gitCommonDir` / `gitRepoRoot`
 * from `existingEntries` so main-repo matching survives adding/removing other repos.
 */
export async function normalizeLinkedWorkspaces(
  rawPaths: string[],
  existingEntries: LinkedWorkspaceEntry[] = [],
): Promise<LinkedWorkspaceEntry[]> {
  const existingByNormPath = new Map<string, LinkedWorkspaceEntry>();
  for (const prev of existingEntries) {
    if (typeof prev?.path === 'string' && prev.path.trim()) {
      existingByNormPath.set(normalizePathForCompare(prev.path), prev);
    }
  }

  const entries: LinkedWorkspaceEntry[] = [];
  const seenPaths = new Set<string>();
  const seenCommonDirs = new Set<string>();

  for (const raw of rawPaths) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const identity = await resolveGitWorkspaceIdentity(trimmed).catch(() => null);
    const normPath = normalizePathForCompare(identity?.resolvedPath ?? trimmed);
    const fallbackPrev = !identity?.exists
      ? existingByNormPath.get(normalizePathForCompare(trimmed)) ?? existingByNormPath.get(normPath)
      : undefined;
    const gitCommonDir = identity?.gitCommonDir ?? fallbackPrev?.gitCommonDir;
    const gitRepoRoot = identity?.gitRepoRoot ?? fallbackPrev?.gitRepoRoot;
    const normCommon = gitCommonDir ? normalizePathForCompare(gitCommonDir) : null;

    if (seenPaths.has(normPath) || (normCommon && seenCommonDirs.has(normCommon))) {
      continue;
    }
    seenPaths.add(normPath);
    if (normCommon) {
      seenCommonDirs.add(normCommon);
    }
    entries.push({
      path: trimmed,
      ...(gitCommonDir ? { gitCommonDir } : {}),
      ...(gitRepoRoot ? { gitRepoRoot } : {}),
    });
  }

  return entries;
}

/**
 * Returns all existing workspace directories linked to a project (each entry's
 * `path`, falling back to `gitRepoRoot` if a bound temporary Git worktree was
 * later removed).
 */
export async function resolveEffectiveWorkspaceDirs(
  manifest: Pick<ProjectManifest, 'workspaces' | 'workspacePath' | 'gitCommonDir' | 'gitRepoRoot'>,
): Promise<string[]> {
  const workspaces = getProjectWorkspaces(manifest);
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const entry of workspaces) {
    const candidates = [entry.path, entry.gitRepoRoot].filter(
      (p): p is string => typeof p === 'string' && p.trim().length > 0,
    );
    let picked: string | null = null;
    for (const candidate of candidates) {
      try {
        const stat = await fs.stat(candidate);
        if (stat.isDirectory()) {
          picked = candidate;
          break;
        }
      } catch {
        // Try fallback candidate
      }
    }
    const finalDir = picked ?? entry.path.trim() ?? entry.gitRepoRoot?.trim();
    if (finalDir) {
      const key = normalizePathForCompare(finalDir);
      if (!seen.has(key)) {
        seen.add(key);
        resolved.push(finalDir);
      }
    }
  }

  return resolved;
}

/**
 * Picks the primary existing directory for workspace operations (such as Tailwind
 * CSS discovery): prefers `workspacePath`, and falls back to `gitRepoRoot` if a
 * bound temporary Git worktree was later removed.
 */
export async function resolveEffectiveWorkspaceDir(
  manifest: Pick<ProjectManifest, 'workspaces' | 'workspacePath' | 'gitCommonDir' | 'gitRepoRoot'>,
): Promise<string | undefined> {
  const dirs = await resolveEffectiveWorkspaceDirs(manifest);
  return dirs[0];
}

/**
 * Matches a caller's workspace/worktree path against existing Antielement Design
 * projects (supporting multiple linked repositories per project) in priority order:
 *  1. Exact canonical linked workspace path match
 *  2. Same Git repository (`gitCommonDir`) across main repo and all linked worktrees
 *  3. Parent/child directory containment (e.g. monorepo app subfolder)
 */
export async function matchProjectForWorkspace(
  projects: ProjectManifest[],
  cwdPath: string,
): Promise<WorkspaceMatchResult | null> {
  const trimmed = cwdPath.trim();
  if (!trimmed || projects.length === 0) {
    return null;
  }

  const cwdInfo = await resolveGitWorkspaceIdentity(trimmed);
  const cwdNorm = normalizePathForCompare(cwdInfo.resolvedPath);
  const cwdCommonNorm = cwdInfo.gitCommonDir
    ? normalizePathForCompare(cwdInfo.gitCommonDir)
    : null;

  let gitMatch: WorkspaceMatchResult | null = null;
  let subdirMatch: WorkspaceMatchResult | null = null;

  for (const project of projects) {
    const workspaces = getProjectWorkspaces(project);
    if (workspaces.length === 0) {
      continue;
    }

    for (const entry of workspaces) {
      const resolved = await resolveGitWorkspaceIdentity(entry.path);
      const entryResolvedPath = resolved.resolvedPath;
      const entryCommonDir = entry.gitCommonDir ?? resolved.gitCommonDir ?? null;
      const entryRepoRoot = entry.gitRepoRoot ?? resolved.gitRepoRoot ?? null;

      // 1. Exact workspace path match
      if (normalizePathForCompare(entryResolvedPath) === cwdNorm) {
        return {
          projectId: project.id,
          reason: 'exact',
          matchedPath: entryResolvedPath,
          ...(entryRepoRoot ? { gitRepoRoot: entryRepoRoot } : {}),
        };
      }

      // 2. Shared Git repository / worktree match
      if (!gitMatch && cwdCommonNorm && entryCommonDir) {
        const entryCommonNorm = normalizePathForCompare(entryCommonDir);
        if (entryCommonNorm === cwdCommonNorm) {
          gitMatch = {
            projectId: project.id,
            reason: 'git-worktree',
            matchedPath: entryResolvedPath ?? entryRepoRoot ?? entryCommonDir,
            ...(entryRepoRoot ? { gitRepoRoot: entryRepoRoot } : {}),
          };
        }
      }

      // 3. Monorepo / subdirectory containment fallback
      if (!subdirMatch) {
        const anchors = [entryResolvedPath, entryRepoRoot].filter((v): v is string => Boolean(v));
        for (const anchor of anchors) {
          if (
            isSameOrSubPath(cwdInfo.resolvedPath, anchor) ||
            isSameOrSubPath(anchor, cwdInfo.resolvedPath)
          ) {
            subdirMatch = {
              projectId: project.id,
              reason: 'subdir',
              matchedPath: anchor,
              ...(entryRepoRoot ? { gitRepoRoot: entryRepoRoot } : {}),
            };
            break;
          }
        }
      }
    }
  }

  return gitMatch ?? subdirMatch;
}
