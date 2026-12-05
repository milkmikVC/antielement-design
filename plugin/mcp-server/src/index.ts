#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createStudioMcpServer } from './server.js';

async function main(): Promise<void> {
  const server = createStudioMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error('[antielement-mcp] fatal error:', error);
  process.exit(1);
});
