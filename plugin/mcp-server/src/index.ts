#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { startDaemonPresenceHeartbeat } from './daemonProxy.js';
import { createStudioMcpServer } from './server.js';

async function main(): Promise<void> {
  const server = createStudioMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const presence = startDaemonPresenceHeartbeat();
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
