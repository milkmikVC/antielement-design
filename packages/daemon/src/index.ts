#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAEMON_PROTOCOL_VERSION, DEFAULT_DAEMON_PORT } from '@antielement/shared';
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
export * from './importer.js';
export * from './server.js';
export * from './store.js';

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

async function probeExistingDaemon(): Promise<{
  info: NonNullable<Awaited<ReturnType<typeof readDaemonInfo>>>;
  url: string;
  health: DaemonHealthPayload;
} | null> {
  const existing = await readDaemonInfo();
  if (!existing) {
    return null;
  }
  const url = `http://${existing.host}:${existing.port}`;
  try {
    const response = await fetch(`${url}/healthz`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as DaemonHealthPayload;
    if (isAntielementDaemonHealthPayload(payload)) {
      return { info: existing, url, health: payload };
    }
    return null;
  } catch {
    return null;
  }
}

if (isMainModule()) {
  const releaseLock = await acquireDaemonStartupLock();
  let daemon: Awaited<ReturnType<typeof startDaemon>> | null = null;
  try {
    const running = await probeExistingDaemon();
    if (running) {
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

  const shutdown = async () => {
    await daemon?.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
