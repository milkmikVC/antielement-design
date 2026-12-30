import crypto from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const VIBIT_HOME_DIRNAME = '.vibit';
export const LEGACY_ANTIELEMENT_HOME_DIRNAME = '.antielement-design';
export const VIBIT_MIGRATION_LOCK_FILENAME = '.vibit.migration.lock';
export const VIBIT_MIGRATING_MARKER = '.migrating-to-vibit';

const SAFE_PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export type VibitHomeMigrationAction =
  | 'skipped-override'
  | 'fresh-init'
  | 'already-initialized'
  | 'already-migrated'
  | 'migrated-legacy'
  | 'recovered-interrupted'
  | 'merged-dual-dirs';

export interface VibitHomeMigrationResult {
  action: VibitHomeMigrationAction;
  homeDir: string;
  legacyDir?: string;
  legacySymlinkCreated: boolean;
  migratedProjects: string[];
}

export interface EnsureVibitHomeMigratedOptions {
  /** Explicit home override passed by caller (skips homedir migration so isolated callers stay hermetic). */
  overrideHome?: string;
  /** User homedir root (defaults to os.homedir(); override in unit tests to a temp directory). */
  userHomeDir?: string;
  /** Environment object (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  /** Platform override (`'junction'` on win32 vs `'dir'` symlink on POSIX). */
  platform?: NodeJS.Platform;
  /** Migration lock acquisition timeout in ms (default 10_000). */
  lockTimeoutMs?: number;
  /** Migration lock staleness age threshold in ms (default 30_000). */
  lockStaleMs?: number;
  /** Poll interval in ms while waiting for another live process holding `.vibit.migration.lock` (default 50). */
  lockPollIntervalMs?: number;
  /** Custom PID liveness checker for deterministic stale-lock testing. */
  isPidAliveFn?: (pid: number) => boolean;
  /** Custom legacy daemon shutdown hook (defaults to authenticated HTTP POST /api/daemon/shutdown via daemon-control.json). */
  shutdownLegacyDaemonFn?: (legacyDir: string) => Promise<void>;
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

async function safeLstat(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.lstat(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

async function pathExistsNoFollow(targetPath: string): Promise<boolean> {
  return (await safeLstat(targetPath)) !== null;
}

function isConnClosedError(err: unknown): boolean {
  const queue: unknown[] = [err];
  const seen = new Set<unknown>();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    if (typeof cur === 'object') {
      const obj = cur as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
      if (obj.name === 'TimeoutError' || obj.name === 'AbortError') {
        return false;
      }
      if (obj.code === 'ECONNREFUSED' || obj.code === 'ENOTFOUND' || obj.code === 'EHOSTUNREACH') {
        return true;
      }
      if (typeof obj.message === 'string' && /\bECONNREFUSED\b/i.test(obj.message)) {
        return true;
      }
      if (obj.cause) queue.push(obj.cause);
    }
  }
  return false;
}

async function defaultShutdownLegacyDaemon(
  legacyDir: string,
  isPidAlive: (pid: number) => boolean,
): Promise<void> {
  let info: { host?: unknown; port?: unknown; pid?: unknown; instanceId?: unknown } | null = null;
  try {
    const rawInfo = await fs.readFile(path.join(legacyDir, 'daemon.json'), 'utf8');
    info = JSON.parse(rawInfo) as {
      host?: unknown;
      port?: unknown;
      pid?: unknown;
      instanceId?: unknown;
    };
  } catch {
    return;
  }

  const host = typeof info?.host === 'string' && info.host.trim() ? info.host.trim() : '127.0.0.1';
  const port = typeof info?.port === 'number' && Number.isInteger(info.port) ? info.port : 0;
  const pid = typeof info?.pid === 'number' && Number.isInteger(info.pid) ? info.pid : 0;
  if (port <= 0 || (pid > 0 && (pid === process.pid || !isPidAlive(pid)))) {
    return;
  }

  let controlToken: string | null = null;
  try {
    const rawSecret = await fs.readFile(path.join(legacyDir, 'daemon-control.json'), 'utf8');
    const secret = JSON.parse(rawSecret) as {
      pid?: unknown;
      instanceId?: unknown;
      controlToken?: unknown;
    };
    if (
      typeof secret?.controlToken === 'string' &&
      secret.controlToken.trim().length > 0 &&
      (!pid || secret.pid === pid) &&
      (!info?.instanceId || !secret.instanceId || secret.instanceId === info.instanceId)
    ) {
      controlToken = secret.controlToken.trim();
    }
  } catch {
    controlToken = null;
  }

  if (!controlToken) {
    return;
  }

  const baseUrl = `http://${host}:${port}`;
  try {
    const res = await fetch(`${baseUrl}/api/daemon/shutdown`, {
      method: 'POST',
      signal: AbortSignal.timeout(1_500),
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Control-Token': controlToken,
      },
      body: JSON.stringify({ reason: 'vibit-home-migration' }),
    });
    if (!res.ok) {
      return;
    }
  } catch (err) {
    if (isConnClosedError(err)) {
      return;
    }
  }

  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    if (pid > 0 && !isPidAlive(pid)) {
      return;
    }
    try {
      await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(400) });
    } catch (err) {
      if (isConnClosedError(err)) {
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function acquireMigrationLock(
  lockPath: string,
  options: {
    timeoutMs: number;
    staleMs: number;
    pollIntervalMs: number;
    isPidAlive: (pid: number) => boolean;
  },
): Promise<() => Promise<void>> {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + Math.max(200, options.timeoutMs);
  const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const payload = JSON.stringify({
    pid: process.pid,
    token,
    startedAt: new Date().toISOString(),
  });

  while (true) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(payload, 'utf8');
      } finally {
        await handle.close();
      }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        try {
          const raw = await fs.readFile(lockPath, 'utf8');
          const parsed = JSON.parse(raw) as { token?: unknown };
          if (typeof parsed.token === 'string' && parsed.token !== token) {
            return;
          }
        } catch {
          // Lock already removed or unreadable.
        }
        await fs.unlink(lockPath).catch(() => {});
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err;
      }

      let shouldClearStale = false;
      try {
        const [raw, stat] = await Promise.all([
          fs.readFile(lockPath, 'utf8').catch(() => ''),
          fs.stat(lockPath),
        ]);
        const ageMs = Date.now() - stat.mtimeMs;
        if (ageMs >= options.staleMs) {
          shouldClearStale = true;
        } else if (raw.trim()) {
          try {
            const parsed = JSON.parse(raw) as { pid?: unknown };
            if (typeof parsed.pid === 'number' && !options.isPidAlive(parsed.pid)) {
              shouldClearStale = true;
            }
          } catch {
            if (ageMs >= 1_500) {
              shouldClearStale = true;
            }
          }
        }
      } catch {
        continue;
      }

      if (shouldClearStale) {
        await fs.unlink(lockPath).catch(() => {});
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for vibit home migration lock at ${lockPath}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, options.pollIntervalMs));
    }
  }
}

async function createLegacyCompatSymlink(
  vibitDir: string,
  legacyDir: string,
  platform: NodeJS.Platform,
): Promise<void> {
  await fs.symlink(vibitDir, legacyDir, platform === 'win32' ? 'junction' : 'dir');
}

/**
 * Crash-safe, idempotent cross-process state machine migrating `~/.antielement-design` to `~/.vibit`.
 */
export async function ensureVibitHomeMigrated(
  options: EnsureVibitHomeMigratedOptions = {},
): Promise<VibitHomeMigrationResult> {
  const env = options.env ?? process.env;
  const rawOverride =
    (options.overrideHome && options.overrideHome.trim()) ||
    (env.VIBIT_HOME && env.VIBIT_HOME.trim()) ||
    (env.ANTIELEMENT_HOME && env.ANTIELEMENT_HOME.trim()) ||
    '';

  if (rawOverride.length > 0) {
    return {
      action: 'skipped-override',
      homeDir: path.resolve(rawOverride),
      legacySymlinkCreated: false,
      migratedProjects: [],
    };
  }

  const userHome =
    options.userHomeDir && options.userHomeDir.trim().length > 0
      ? path.resolve(options.userHomeDir)
      : os.homedir();
  const platform = options.platform ?? process.platform;
  const isPidAlive = options.isPidAliveFn ?? defaultIsPidAlive;
  const vibitDir = path.join(userHome, VIBIT_HOME_DIRNAME);
  const legacyDir = path.join(userHome, LEGACY_ANTIELEMENT_HOME_DIRNAME);
  const lockPath = path.join(userHome, VIBIT_MIGRATION_LOCK_FILENAME);

  const releaseLock = await acquireMigrationLock(lockPath, {
    timeoutMs: options.lockTimeoutMs ?? 10_000,
    staleMs: options.lockStaleMs ?? 30_000,
    pollIntervalMs: Math.max(15, options.lockPollIntervalMs ?? 50),
    isPidAlive,
  });

  try {
    const [vibitStat, legacyStat] = await Promise.all([safeLstat(vibitDir), safeLstat(legacyDir)]);

    if (!vibitStat && !legacyStat) {
      await fs.mkdir(path.join(vibitDir, 'projects'), { recursive: true });
      return {
        action: 'fresh-init',
        homeDir: vibitDir,
        legacyDir,
        legacySymlinkCreated: false,
        migratedProjects: [],
      };
    }

    if (!vibitStat && legacyStat?.isDirectory()) {
      const shutdownFn =
        options.shutdownLegacyDaemonFn ??
        ((dir: string) => defaultShutdownLegacyDaemon(dir, isPidAlive));
      await shutdownFn(legacyDir).catch(() => {});

      await fs.writeFile(
        path.join(legacyDir, VIBIT_MIGRATING_MARKER),
        `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
        'utf8',
      );

      await fs.rename(legacyDir, vibitDir);
      await createLegacyCompatSymlink(vibitDir, legacyDir, platform);
      await fs.mkdir(path.join(vibitDir, 'projects'), { recursive: true });
      await fs.unlink(path.join(vibitDir, VIBIT_MIGRATING_MARKER)).catch(() => {});

      return {
        action: 'migrated-legacy',
        homeDir: vibitDir,
        legacyDir,
        legacySymlinkCreated: true,
        migratedProjects: [],
      };
    }

    if (!vibitStat && legacyStat?.isSymbolicLink()) {
      await fs.mkdir(path.join(vibitDir, 'projects'), { recursive: true });
      return {
        action: 'fresh-init',
        homeDir: vibitDir,
        legacyDir,
        legacySymlinkCreated: false,
        migratedProjects: [],
      };
    }

    const markerInVibit = path.join(vibitDir, VIBIT_MIGRATING_MARKER);
    const hasMarker = await pathExistsNoFollow(markerInVibit);

    if (vibitStat?.isDirectory() && !legacyStat) {
      await fs.mkdir(path.join(vibitDir, 'projects'), { recursive: true });
      if (hasMarker) {
        await createLegacyCompatSymlink(vibitDir, legacyDir, platform);
        await fs.unlink(markerInVibit).catch(() => {});
        return {
          action: 'recovered-interrupted',
          homeDir: vibitDir,
          legacyDir,
          legacySymlinkCreated: true,
          migratedProjects: [],
        };
      }
      return {
        action: 'already-initialized',
        homeDir: vibitDir,
        legacyDir,
        legacySymlinkCreated: false,
        migratedProjects: [],
      };
    }

    if (vibitStat?.isDirectory() && legacyStat?.isSymbolicLink()) {
      await fs.mkdir(path.join(vibitDir, 'projects'), { recursive: true });
      if (hasMarker) {
        await fs.unlink(markerInVibit).catch(() => {});
        return {
          action: 'recovered-interrupted',
          homeDir: vibitDir,
          legacyDir,
          legacySymlinkCreated: false,
          migratedProjects: [],
        };
      }
      return {
        action: 'already-migrated',
        homeDir: vibitDir,
        legacyDir,
        legacySymlinkCreated: false,
        migratedProjects: [],
      };
    }

    if (vibitStat?.isDirectory() && legacyStat?.isDirectory()) {
      const vibitProjectsDir = path.join(vibitDir, 'projects');
      const legacyProjectsDir = path.join(legacyDir, 'projects');
      await fs.mkdir(vibitProjectsDir, { recursive: true });

      const migratedProjects: string[] = [];
      const legacyEntries = await fs
        .readdir(legacyProjectsDir, { withFileTypes: true })
        .catch(() => []);

      for (const entry of legacyEntries) {
        if (!entry.isDirectory() || !SAFE_PROJECT_ID_PATTERN.test(entry.name)) {
          continue;
        }
        const destProjectDir = path.join(vibitProjectsDir, entry.name);
        if (await pathExistsNoFollow(destProjectDir)) {
          continue;
        }
        const srcProjectDir = path.join(legacyProjectsDir, entry.name);
        const stagingDir = path.join(
          vibitProjectsDir,
          `.migrating-${entry.name}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
        );
        try {
          await fs.cp(srcProjectDir, stagingDir, {
            recursive: true,
            errorOnExist: true,
            force: false,
          });
          if (!(await pathExistsNoFollow(destProjectDir))) {
            await fs.rename(stagingDir, destProjectDir);
            migratedProjects.push(entry.name);
          } else {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
          }
        } catch {
          await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        }
      }

      if (migratedProjects.length > 0) {
        const logLine = `${JSON.stringify({
          at: new Date().toISOString(),
          action: 'merged-dual-dirs',
          from: legacyProjectsDir,
          migratedProjects,
        })}\n`;
        await fs.appendFile(path.join(vibitDir, 'migration.log'), logLine, 'utf8').catch(() => {});
      }

      if (hasMarker) {
        await fs.unlink(markerInVibit).catch(() => {});
      }

      return {
        action: 'merged-dual-dirs',
        homeDir: vibitDir,
        legacyDir,
        legacySymlinkCreated: false,
        migratedProjects,
      };
    }

    return {
      action: 'already-initialized',
      homeDir: vibitDir,
      legacyDir,
      legacySymlinkCreated: false,
      migratedProjects: [],
    };
  } finally {
    await releaseLock();
  }
}
