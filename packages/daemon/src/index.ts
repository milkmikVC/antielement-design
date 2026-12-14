#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DAEMON_PORT } from '@antielement/shared';
import { isAntielementDaemonHealthPayload, startDaemon } from './server.js';
import { readDaemonInfo } from './store.js';

export * from './designSystemBuilder.js';
export * from './gitWorkspace.js';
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

async function probeExistingDaemon(): Promise<{ pid: number; url: string } | null> {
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
    const payload = (await response.json()) as unknown;
    if (isAntielementDaemonHealthPayload(payload)) {
      return { pid: existing.pid, url };
    }
    return null;
  } catch {
    return null;
  }
}

if (isMainModule()) {
  const running = await probeExistingDaemon();
  if (running) {
    console.log(
      `[antielement-daemon] already running at ${running.url} (pid=${running.pid}); exiting cleanly.`,
    );
    process.exit(0);
  }

  const portEnv = process.env.ANTIELEMENT_DAEMON_PORT;
  const parsedPort = portEnv ? Number.parseInt(portEnv, 10) : NaN;
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_DAEMON_PORT;
  const daemon = await startDaemon({ port });

  console.log(
    `[antielement-daemon] listening on http://${daemon.info.host}:${daemon.info.port} (pid=${daemon.info.pid})`,
  );

  const shutdown = async () => {
    await daemon.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
