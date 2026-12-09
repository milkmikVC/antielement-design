import fs from 'node:fs/promises';

const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export function isTransientWindowsLockError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === 'string' && TRANSIENT_LOCK_CODES.has(code);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ReplaceDirectoryDeps {
  rm?: typeof fs.rm;
  rename?: typeof fs.rename;
  mkdir?: typeof fs.mkdir;
  cp?: typeof fs.cp;
  sleep?: (ms: number) => Promise<void>;
  maxRenameAttempts?: number;
  baseDelayMs?: number;
}

/**
 * Replaces `targetPath` with `stagingPath`, retrying transient Windows file-lock
 * errors (`EPERM`/`EBUSY`/`EACCES` from Defender or file watchers) and falling back
 * to recursive copy when directory rename remains blocked.
 */
export async function replaceDirectorySafely(
  stagingPath: string,
  targetPath: string,
  deps: ReplaceDirectoryDeps = {},
): Promise<void> {
  const rmFn = deps.rm ?? fs.rm;
  const renameFn = deps.rename ?? fs.rename;
  const mkdirFn = deps.mkdir ?? fs.mkdir;
  const cpFn = deps.cp ?? fs.cp;
  const sleepFn = deps.sleep ?? sleep;
  const maxAttempts = deps.maxRenameAttempts ?? 6;
  const baseDelayMs = deps.baseDelayMs ?? 80;

  await rmFn(targetPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await renameFn(stagingPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isTransientWindowsLockError(err)) {
        throw err;
      }
      if (attempt < maxAttempts) {
        await sleepFn(baseDelayMs * attempt);
      }
    }
  }

  if (!isTransientWindowsLockError(lastErr)) {
    throw lastErr;
  }

  await mkdirFn(targetPath, { recursive: true });
  await cpFn(stagingPath, targetPath, { recursive: true, force: true });
  await rmFn(stagingPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
    () => {},
  );
}
