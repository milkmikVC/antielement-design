#!/usr/bin/env node
import crypto from 'node:crypto';
import type { AiHostId } from '@antielement/shared';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { normalizeClientHost, startDaemonPresenceHeartbeat } from './daemonProxy.js';
import { createStudioMcpServer } from './server.js';

function resolveClientHost(argv: readonly string[], env: NodeJS.ProcessEnv): AiHostId {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--client' && argv[i + 1]) {
      return normalizeClientHost(argv[i + 1]);
    }
    if (arg.startsWith('--client=')) {
      return normalizeClientHost(arg.slice('--client='.length));
    }
  }
  return normalizeClientHost(env.ANTIELEMENT_CLIENT);
}

async function main(): Promise<void> {
  const clientHost = resolveClientHost(process.argv.slice(2), process.env);
  const instanceId = crypto.randomUUID();
  const server = createStudioMcpServer({ clientHost, instanceId });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const presence = startDaemonPresenceHeartbeat({ clientHost, instanceId });
  let shuttingDown = false;
  const cleanup = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void presence.stop();
  };

  const prevOnClose = transport.onclose;
  transport.onclose = () => {
    cleanup();
    prevOnClose?.();
  };

  process.stdin.once('end', cleanup);
  process.stdin.once('close', cleanup);
  process.once('SIGINT', () => {
    void presence.stop().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void presence.stop().finally(() => process.exit(0));
  });
}

main().catch((error) => {
  console.error('[antielement-mcp] fatal error:', error);
  process.exit(1);
});
