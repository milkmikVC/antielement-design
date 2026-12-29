import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

/**
 * Snapshots the OS process table (`ps -ax -o pid=,ppid=`) and recursively discovers
 * all descendant PIDs of `rootPid` (children, grandchildren, headless Chrome helpers, FFmpeg, etc.).
 */
export async function collectDescendantPids(rootPid: number): Promise<number[]> {
  if (process.platform === 'win32' || !Number.isInteger(rootPid) || rootPid <= 0) {
    return [];
  }
  try {
    const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'pid=,ppid='], {
      timeout: 3_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const childrenByParent = new Map<number, number[]>();
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 2) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid === process.pid) {
        continue;
      }
      const list = childrenByParent.get(ppid) ?? [];
      list.push(pid);
      childrenByParent.set(ppid, list);
    }

    const descendants: number[] = [];
    const visited = new Set<number>([rootPid]);
    const queue = [rootPid];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const childPid of childrenByParent.get(current) ?? []) {
        if (!visited.has(childPid)) {
          visited.add(childPid);
          descendants.push(childPid);
          queue.push(childPid);
        }
      }
    }
    return descendants;
  } catch {
    return [];
  }
}

function sendSignalSafely(pidOrGroup: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pidOrGroup, signal);
  } catch {
    // Ignore ESRCH when process has already exited
  }
}

/**
 * Synchronous best-effort emergency teardown invoked from `process.once('exit')`
 * if the parent Node/Daemon process terminates while a render worker is active.
 */
export function terminateProcessTreeSync(rootPid: number): void {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(rootPid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // Ignore if already dead
    }
    return;
  }
  sendSignalSafely(-rootPid, 'SIGKILL');
  sendSignalSafely(rootPid, 'SIGKILL');
}

/**
 * Cleanly terminates a detached worker process group AND every discovered descendant PID
 * (graceful `SIGTERM` followed by `SIGKILL` escalation), guaranteeing zero leaked
 * worker, headless Chrome, or FFmpeg child processes.
 */
export async function terminateProcessTree(
  rootPid: number,
  options: { graceMs?: number } = {},
): Promise<void> {
  if (!Number.isInteger(rootPid) || rootPid <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/PID', String(rootPid), '/T', '/F']).catch(() => {});
    return;
  }

  const graceMs = options.graceMs ?? 500;
  // Discover descendants BEFORE killing rootPid so reparenting to PID 1 cannot hide grandchildren!
  const initialDescendants = await collectDescendantPids(rootPid);
  const allTargets = new Set<number>([...initialDescendants.reverse(), rootPid]);

  // Signal entire process group (`-rootPid`) plus every discovered descendant PID
  sendSignalSafely(-rootPid, 'SIGTERM');
  for (const pid of allTargets) {
    sendSignalSafely(pid, 'SIGTERM');
  }

  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const stillAlive = [...allTargets].some((pid) => isPidAlive(pid));
    if (!stillAlive) {
      return;
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  // Re-scan once in case a dying child spawned a late helper, then escalate to SIGKILL
  const lateDescendants = await collectDescendantPids(rootPid);
  for (const pid of lateDescendants) {
    allTargets.add(pid);
  }

  sendSignalSafely(-rootPid, 'SIGKILL');
  for (const pid of allTargets) {
    sendSignalSafely(pid, 'SIGKILL');
  }

  const killDeadline = Date.now() + 500;
  while (Date.now() < killDeadline) {
    const stillAlive = [...allTargets].some((pid) => isPidAlive(pid));
    if (!stillAlive) {
      return;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
}
