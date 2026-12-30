#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAEMON_PROTOCOL_VERSION,
  DEFAULT_DAEMON_PORT,
  ensureVibitHomeMigrated,
} from '@antielement/shared';
import {
  DAEMON_VERSION,
  isAntielementDaemonHealthPayload,
  requestDaemonShutdown,
  shouldTakeOverDaemon,
  startDaemon,
  type DaemonHealthPayload,
} from './server.js';
import { acquireDaemonStartupLock, readDaemonInfo } from './store.js';

export * from './designSystemBuilder.js';
export * from './gitWorkspace.js';
export * from './fontForgeService.js';
export * from './importer.js';
export * from './motion/tweaksStore.js';
export * from './motion/vendorLibs.js';
export * from './motion/vendorNotices.js';
export * from './motion/workspaceMotionProbe.js';
export * from './server.js';
export * from './store.js';
export * from './videoMotion/index.js';

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(entryArg));
  } catch {
    return false;
  }
}

function isPidAlive(pid: number): boolean {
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

function isConnRefusedError(err: unknown): boolean {
  const queue: unknown[] = [err];
  const seen = new Set<unknown>();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    if (typeof cur === 'object') {
      const obj = cur as { code?: unknown; message?: unknown; cause?: unknown };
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

type ExistingDaemonProbe =
  | {
      status: 'alive';
      info: NonNullable<Awaited<ReturnType<typeof readDaemonInfo>>>;
      url: string;
      health: DaemonHealthPayload;
    }
  | {
      status: 'busy-unknown';
      info: NonNullable<Awaited<ReturnType<typeof readDaemonInfo>>>;
      reason: string;
    }
  | { status: 'absent' };

async function probeExistingDaemon(): Promise<ExistingDaemonProbe> {
  const existing = await readDaemonInfo();
  if (!existing) {
    return { status: 'absent' };
  }
  const url = `http://${existing.host}:${existing.port}`;
  try {
    const response = await fetch(`${url}/healthz`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) {
      if (isPidAlive(existing.pid)) {
        return {
          status: 'busy-unknown',
          info: existing,
          reason: `healthz returned HTTP ${response.status}`,
        };
      }
      return { status: 'absent' };
    }
    const payload = (await response.json()) as DaemonHealthPayload;
    if (isAntielementDaemonHealthPayload(payload)) {
      return { status: 'alive', info: existing, url, health: payload };
    }
    return { status: 'absent' };
  } catch (err) {
    if (!isConnRefusedError(err) && isPidAlive(existing.pid)) {
      return {
        status: 'busy-unknown',
        info: existing,
        reason: err instanceof Error ? err.message : 'healthz probe timed out',
      };
    }
    return { status: 'absent' };
  }
}

if (isMainModule()) {
  await ensureVibitHomeMigrated();
  const releaseLock = await acquireDaemonStartupLock();
  let daemon: Awaited<ReturnType<typeof startDaemon>> | null = null;
  try {
    const running = await probeExistingDaemon();
    if (running.status === 'busy-unknown') {
      console.error(
        `[antielement-daemon] refused to start duplicate daemon because existing pid=${running.info.pid} is still alive (${running.reason}).`,
      );
      await releaseLock();
      process.exit(1);
    }
    if (running.status === 'alive') {
      const decision = shouldTakeOverDaemon(running.health, {
        protocolVersion: DAEMON_PROTOCOL_VERSION,
        version: DAEMON_VERSION,
      });
      if (!decision.takeover) {
        console.log(
          `[antielement-daemon] already running at ${running.url} (pid=${running.info.pid}, v${running.health.version ?? '?'}); exiting cleanly.`,
        );
        await releaseLock();
        process.exit(0);
      }
      console.log(
        `[antielement-daemon] replacing older daemon at ${running.url} (pid=${running.info.pid}, reason=${decision.reason})...`,
      );
      const stopResult = await requestDaemonShutdown(running.info, {
        reason: decision.reason,
        replacedByVersion: DAEMON_VERSION,
        allowLegacySigterm: true,
        timeoutMs: 6_000,
      });
      if (!stopResult.stopped) {
        console.error(
          `[antielement-daemon] refused to start duplicate daemon because existing daemon (pid=${running.info.pid}) did not stop: ${stopResult.reason ?? stopResult.method}`,
        );
        await releaseLock();
        process.exit(1);
      }
    }

    const portEnv = process.env.ANTIELEMENT_DAEMON_PORT;
    const parsedPort = portEnv ? Number.parseInt(portEnv, 10) : NaN;
    const port =
      Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
        ? parsedPort
        : DEFAULT_DAEMON_PORT;
    daemon = await startDaemon({
      port,
      mode: 'standalone',
      onExternalShutdown: () => process.exit(0),
    });
  } finally {
    await releaseLock();
  }

  console.log(
    `[antielement-daemon] listening on http://${daemon.info.host}:${daemon.info.port} (pid=${daemon.info.pid}, proto=v${daemon.info.protocolVersion})`,
  );

  let shutdownStarted = false;
  const shutdown = async () => {
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;
    await daemon?.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
