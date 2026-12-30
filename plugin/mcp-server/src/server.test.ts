import fs from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  buildAeCanvasBridgeScript,
  getDaemonInfoPath,
  type ArtifactOutlineResponse,
  type CanvasViewRequest,
  type WorkspaceMotionProfile,
} from '@antielement/shared';
import { readDaemonControlSecret, startDaemon, type DaemonInstance } from '@antielement/daemon';
import {
  createDaemonProxy,
  DaemonUnavailableError,
  startDaemonPresenceHeartbeat,
} from './daemonProxy.js';
import { createStudioMcpServer, STUDIO_PANE_MIME, STUDIO_PANE_URI } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILT_UI_HTML_PATH = path.resolve(__dirname, '../dist/studio-pane.html');

const SAMPLE_HTML = `<!doctype html>
<html>
  <body>
    <section data-ae-frame="hero" data-title="Hero 1440px" data-width="1440">
      <main data-dc-id="hero-main">Prototype</main>
    </section>
    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
        "accentColor": "#D97757",
        "radius": 10
      }/*EDITMODE-END*/;
    </script>
  </body>
</html>
`;

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function setupMcpAndDaemon(): Promise<{
  client: Client;
  daemon: DaemonInstance;
  baseUrl: string;
}> {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-mcp-'));
  tempDirs.push(homeDir);

  const daemon = await startDaemon({ port: 0, homeDir });
  cleanups.push(() => daemon.close());

  const server = createStudioMcpServer({
    homeDir,
    uiHtmlPath: BUILT_UI_HTML_PATH,
  });
  const client = new Client({ name: 'test-host', version: APP_VERSION }, {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });

  return {
    client,
    daemon,
    baseUrl: `http://${daemon.info.host}:${daemon.info.port}`,
  };
}

type ToolResponse = Awaited<ReturnType<Client['callTool']>>;

function firstToolText({ content }: ToolResponse): string {
  if (!Array.isArray(content) || content[0]?.type !== 'text') throw new Error('Expected MCP text content');
  return content[0].text;
}

async function openDesktopSocket(baseUrl: string) {
  const socket = new WebSocket(baseUrl.replace('http:', 'ws:') + '/ws');
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('Desktop socket failed to connect'));
  });
  return socket;
}

async function setupCanvasWrite() {
  const { client, baseUrl, daemon } = await setupMcpAndDaemon();
  const ids = { projectId: 'verify', artifactId: 'preview' };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: { ...ids, ...args } });
  await client.callTool({ name: 'create_project', arguments: { id: ids.projectId, name: 'Verify' } });
  const saved = await call('upsert_artifact', { html: SAMPLE_HTML });
  const revision = (result: ToolResponse) =>
    (result.structuredContent as { meta: { updatedAt: string } }).meta.updatedAt;
  return { ids, call, baseUrl, daemon, revision, expectedUpdatedAt: revision(saved) };
}

describe('studio MCP server end-to-end', () => {
  it('exposes artifact tool metadata, app-only visibility, and ui:// studio pane resource', async () => {
    const { client } = await setupMcpAndDaemon();

    const toolsRes = await client.listTools();
    const byName = new Map(toolsRes.tools.map((t) => [t.name, t]));

    expect(byName.has('get_daemon_status')).toBe(true);
    expect(byName.has('create_project')).toBe(true);
    expect(byName.has('get_project_state')).toBe(true);
    expect(byName.has('upsert_artifact')).toBe(true);
    expect(byName.get('upsert_artifact')?.description).toContain('reuse the existing artifactId');
    expect(byName.has('open_artifact')).toBe(true);
    expect(byName.has('set_canvas_activity')).toBe(true);
    expect(byName.has('import_claude_bundle')).toBe(true);
    expect(byName.has('patch_artifact_editmode')).toBe(true);
    expect(byName.has('patch_artifact_frame')).toBe(true);
    expect(byName.get('inspect_artifact_outline')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('patch_artifact_source')?.inputSchema.required).toContain('expectedUpdatedAt');
    expect(byName.has('list_comments')).toBe(true);
    expect(byName.has('resolve_comment')).toBe(true);
    expect(byName.has('prepare_font_grid')).toBe(true);
    expect(byName.has('compile_font_from_grid')).toBe(true);
    expect(byName.has('get_motion_artifact')).toBe(true);
    expect(byName.has('upsert_motion_artifact')).toBe(true);
    expect(byName.has('patch_motion_composition')).toBe(true);
    expect(byName.has('inspect_motion_artifact')).toBe(true);
    expect(byName.has('manage_motion_media')).toBe(true);
    expect(byName.has('render_motion_artifact')).toBe(true);
    expect(byName.has('motion_doctor')).toBe(true);

    const openPane = byName.get('open_studio_pane');
    expect(openPane?._meta).toMatchObject({
      ui: { resourceUri: STUDIO_PANE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'vibit' },
          { type: 'global', title: 'vibit' },
        ],
      },
      'openai/ui': {
        entrypoints: [{ type: 'thread' }, { type: 'global' }],
      },
    });
    expect(openPane?.annotations).toMatchObject({
      title: 'vibit',
      readOnlyHint: true,
    });

    for (const appTool of ['app_get_studio_state', 'app_update_comment_status']) {
      expect(byName.get(appTool)?._meta).toMatchObject({
        ui: { visibility: ['app'] },
      });
    }

    const res = await client.readResource({ uri: STUDIO_PANE_URI });
    expect(res.contents[0]).toMatchObject({
      uri: STUDIO_PANE_URI,
      mimeType: STUDIO_PANE_MIME,
      _meta: {
        ui: { prefersBorder: false },
        'openai/ui': {
          preferredDisplayMode: 'fullscreen',
          availableDisplayModes: ['inline', 'fullscreen'],
        },
      },
    });
    const text = (res.contents[0] as { text?: string }).text ?? '';
    expect(text).toContain('vibit');
    expect(text).toContain('<script>');
    expect(Buffer.byteLength(text)).toBeLessThan(10 * 1024 * 1024);
  });

  it('completes full project -> DESIGN.md -> artifact -> editmode -> comment resolution loop', async () => {
    const { client, baseUrl } = await setupMcpAndDaemon();

    const status = await client.callTool({ name: 'get_daemon_status', arguments: {} });
    expect(status.structuredContent).toMatchObject({ ok: true });

    const created = await client.callTool({
      name: 'create_project',
      arguments: {
        id: 'mcp-e2e',
        name: 'MCP E2E Project',
        workspacePath: '/tmp/repo',
      },
    });
    expect(created.structuredContent).toMatchObject({
      project: { id: 'mcp-e2e', name: 'MCP E2E Project' },
    });

    await client.callTool({
      name: 'upsert_design_system',
      arguments: {
        projectId: 'mcp-e2e',
        content: '# Custom DS\naccent: #112233\n',
      },
    });

    await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        title: 'Landing Directions',
        html: SAMPLE_HTML,
      },
    });

    await client.callTool({
      name: 'patch_artifact_editmode',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        edits: { radius: 18 },
      },
    });

    const art = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'mcp-e2e', artifactId: 'landing' },
    });
    expect(art.structuredContent).toMatchObject({
      editModeDefaults: { accentColor: '#D97757', radius: 18 },
    });

    // Simulate Electron pinning a comment in comments.json via Daemon HTTP
    const commentRes = await fetch(
      `${baseUrl}/api/projects/mcp-e2e/artifacts/landing/comments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anchor: { frameId: 'hero', dcId: 'hero-main', xRatio: 0.3, yRatio: 0.2 },
          body: 'Make hero headline 10% larger',
        }),
      },
    );
    const { comment } = (await commentRes.json()) as { comment: { id: string } };

    const openComments = await client.callTool({
      name: 'list_comments',
      arguments: { projectId: 'mcp-e2e', artifactId: 'landing', status: 'open' },
    });
    expect((openComments.structuredContent as { comments: unknown[] }).comments).toHaveLength(1);

    const paneLaunch = await client.callTool({
      name: 'open_studio_pane',
      arguments: {},
    });
    expect(paneLaunch.structuredContent).toMatchObject({
      daemonOnline: true,
      activeProjectId: 'mcp-e2e',
      activeArtifactId: 'landing',
    });

    await client.callTool({
      name: 'resolve_comment',
      arguments: { projectId: 'mcp-e2e', artifactId: 'landing', commentId: comment.id },
    });

    const afterResolve = await client.callTool({
      name: 'list_comments',
      arguments: { projectId: 'mcp-e2e', artifactId: 'landing', status: 'open' },
    });
    expect((afterResolve.structuredContent as { comments: unknown[] }).comments).toHaveLength(0);

    // Design System artifact upsert + import_claude_bundle directory/html tests
    const dsUpsert = await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'core-ds',
        title: 'Core Design System',
        kind: 'design-system',
        html: '<div>Tokens</div>',
      },
    });
    expect(dsUpsert.structuredContent).toMatchObject({
      meta: { id: 'core-ds', kind: 'design-system' },
    });

    const bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-bundle-'));
    tempDirs.push(bundleDir);
    await fs.writeFile(
      path.join(bundleDir, 'index.html'),
      '<!doctype html><html><head><title>Imported Screen</title></head><body><div>Hello</div></body></html>',
      'utf8',
    );
    await fs.writeFile(
      path.join(bundleDir, 'README.md'),
      '# Bundle Guidelines\nUse 12px spacing.',
      'utf8',
    );

    const importedDir = await client.callTool({
      name: 'import_claude_bundle',
      arguments: {
        projectId: 'mcp-e2e',
        sourcePath: bundleDir,
        syncDesignSystem: true,
      },
    });
    expect(importedDir.structuredContent).toMatchObject({
      meta: { id: 'imported-screen', kind: 'design' },
      syncedDesignMd: true,
    });

    // Active artifact resolution: Electron context + fallback to open comments
    await fetch(`${baseUrl}/api/projects/mcp-e2e/artifacts/landing/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        anchor: { frameId: 'hero', dcId: 'hero-main', xRatio: 0.4, yRatio: 0.4 },
        body: 'Refine padding on hero CTA',
      }),
    });

    await fetch(`${baseUrl}/api/studio/context`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        view: 'canvas',
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        frameId: 'hero',
        locale: 'zh-CN',
      }),
    });

    const activeFromElectron = await client.callTool({
      name: 'get_active_artifact',
      arguments: {},
    });
    expect(activeFromElectron.structuredContent).toMatchObject({
      source: 'electron-active',
      projectId: 'mcp-e2e',
      artifact: { id: 'landing' },
    });
    expect(
      (activeFromElectron.structuredContent as { openComments: unknown[] }).openComments,
    ).toHaveLength(1);

    const syncedPaneState = await client.callTool({
      name: 'app_get_studio_state',
      arguments: {},
    });
    expect(syncedPaneState.structuredContent).toMatchObject({
      daemonOnline: true,
      appLocale: 'zh-CN',
    });

    // Returning to Home clears Electron active artifact -> falls back to latest open comments
    await fetch(`${baseUrl}/api/studio/context`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        view: 'home',
        projectId: null,
        artifactId: null,
        frameId: null,
      }),
    });

    const activeFallback = await client.callTool({
      name: 'get_active_artifact',
      arguments: {},
    });
    expect(activeFallback.structuredContent).toMatchObject({
      source: 'latest-open-comments',
      projectId: 'mcp-e2e',
      artifact: { id: 'landing' },
    });

    // open_artifact opens target canvas in connected desktop client if not already active
    const ws = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/ws`);
    const wsEvents: Array<Record<string, unknown>> = [];
    ws.addEventListener('message', (ev) => {
      wsEvents.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
    });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
    });
    cleanups.push(async () => {
      ws.close();
    });

    const openFirst = await client.callTool({
      name: 'open_artifact',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        frameId: 'hero',
      },
    });
    expect(openFirst.structuredContent).toMatchObject({
      opened: true,
      alreadyActive: false,
      projectId: 'mcp-e2e',
      artifactId: 'landing',
      frameId: 'hero',
    });

    const deadline = Date.now() + 1500;
    while (
      Date.now() < deadline &&
      !wsEvents.some((e) => e.type === 'studio.openArtifact' && e.artifactId === 'landing')
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(wsEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'studio.openArtifact',
          projectId: 'mcp-e2e',
          artifactId: 'landing',
          frameId: 'hero',
        }),
      ]),
    );

    const openEventsBeforeSecond = wsEvents.filter((e) => e.type === 'studio.openArtifact').length;
    const openSecond = await client.callTool({
      name: 'open_artifact',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        frameId: 'hero',
      },
    });
    expect(openSecond.structuredContent).toMatchObject({
      opened: true,
      alreadyActive: true,
      skipped: true,
      projectId: 'mcp-e2e',
      artifactId: 'landing',
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(wsEvents.filter((e) => e.type === 'studio.openArtifact').length).toBe(
      openEventsBeforeSecond,
    );

    // set_canvas_activity reports live working status and broadcasts agent.activity
    const actRes = await client.callTool({
      name: 'set_canvas_activity',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        frameId: 'hero',
        phase: 'working',
        message: 'Refining hero layout…',
      },
    });
    expect(actRes.isError).not.toBe(true);
    expect(actRes.structuredContent).toMatchObject({
      activity: {
        projectId: 'mcp-e2e',
        artifactId: 'landing',
        frameId: 'hero',
        phase: 'working',
        message: 'Refining hero layout…',
      },
    });
    const actDeadline = Date.now() + 1500;
    while (
      Date.now() < actDeadline &&
      !wsEvents.some(
        (e) =>
          e.type === 'agent.activity' &&
          (e.activity as { phase?: string; message?: string } | null)?.phase === 'working',
      )
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(wsEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'agent.activity',
          activity: expect.objectContaining({
            projectId: 'mcp-e2e',
            artifactId: 'landing',
            phase: 'working',
          }),
        }),
      ]),
    );

    // Structured Design System v2 MCP tools
    const upsertDsPkg = await client.callTool({
      name: 'upsert_design_system_package',
      arguments: {
        projectId: 'mcp-e2e',
        artifactId: 'core-ds',
        title: 'MCP Core DS',
        tokens: {
          color: {
            tokens: [{ name: 'ae-accent', value: '#c86446', usage: 'Primary terracotta accent' }],
          },
          spacing: {
            tokens: [{ name: 'space-4', value: '16px', usage: 'Base grid spacing' }],
          },
        },
        readme: '# MCP Core DS\n\n## Rules\n\n- Keep chrome monochrome.\n',
        componentPreviews: [
          {
            name: 'PrimaryButton',
            group: 'Actions',
            subtitle: 'Main CTA',
            height: 140,
            html: '<!doctype html><html><body><button style="background:var(--ae-accent)">Run</button></body></html>',
            readme: '# PrimaryButton\n\nSingle CTA per screen.\n',
          },
        ],
      },
    });
    expect(upsertDsPkg.isError).toBeFalsy();
    expect(upsertDsPkg.structuredContent).toMatchObject({
      projectId: 'mcp-e2e',
      syncedDesignMd: true,
      artifact: { meta: { id: 'core-ds', kind: 'design-system', designSystemVersion: 2 } },
      package: { schemaVersion: 2, title: 'MCP Core DS', componentCount: 1 },
    });

    const getDsPkg = await client.callTool({
      name: 'get_design_system_package',
      arguments: { projectId: 'mcp-e2e', artifactId: 'core-ds' },
    });
    expect(getDsPkg.isError).toBeFalsy();
    expect(getDsPkg.structuredContent).toMatchObject({
      isLegacy: false,
      package: { title: 'MCP Core DS', componentCount: 1 },
    });

    const getDsFile = await client.callTool({
      name: 'get_design_system_file',
      arguments: { projectId: 'mcp-e2e', artifactId: 'core-ds', path: 'tokens.json' },
    });
    expect(getDsFile.isError).toBeFalsy();
    expect(getDsFile.structuredContent).toMatchObject({
      path: 'tokens.json',
      encoding: 'utf8',
    });

    const getDsMd = await client.callTool({
      name: 'get_design_system',
      arguments: { projectId: 'mcp-e2e' },
    });
    expect(getDsMd.structuredContent).toMatchObject({
      locked: false,
      hasStructuredPackage: true,
      packageTitle: 'MCP Core DS',
      componentCount: 1,
    });
  });

  it('locates component code and commits a batch with a copy or rejects the entire batch', async () => {
    const { client } = await setupMcpAndDaemon();
    const ids = { projectId: 'mcp-batch', artifactId: 'progress' };
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: { ...ids, ...args } });
    await client.callTool({ name: 'create_project', arguments: { id: ids.projectId, name: 'Batch' } });
    const html = [
      '<section data-ae-frame="board">',
      '<h2 data-dc-id="heading">Today</h2>',
      '<button data-dc-id="design">Design</button>',
      '</section>',
      '<template data-dc-id="card">Card</template>',
      '<style data-ae-owner="card">button { color: navy }</style>',
      '<script data-ae-owner="card">const title = "Summary";</script>',
    ].join('\n');
    await call('upsert_artifact', { html });
    const outline = await call('inspect_artifact_outline', {
      owner: 'card', include: ['style', 'script'], contextLines: 0,
      caseSensitive: false, sourceQuery: 'SUM.ARY', regex: true, maxResults: 1,
    });
    expect(outline.structuredContent).toMatchObject({
      totalLines: 7, sourceMatches: [{ line: 7, column: html.split('\n')[6]!.indexOf('Summary') + 1, kind: 'script', owner: 'card' }],
    });
    const outlineData = (result: ToolResponse) => result.structuredContent as ArtifactOutlineResponse;
    const section = await call('inspect_artifact_outline', { startLine: 2, endLine: 3, sourceLimit: 12 });
    expect(section.structuredContent).toMatchObject({ nextOffset: expect.any(Number), sourceTruncated: true });
    const remaining = await call('inspect_artifact_outline', {
      startLine: 2, endLine: 3, sourceOffset: outlineData(section).nextOffset,
    });
    expect([section, remaining].map(r => outlineData(r).sourceSlice?.text).join(''))
      .toBe(html.split('\n').slice(1, 3).join('\n'));
    const blocks = await call('inspect_artifact_outline', { owner: 'card', include: ['style', 'script'] });
    expect(outlineData(blocks).sourceBlocks).toMatchObject([{ kind: 'style' }, { kind: 'script' }]);
    expect(JSON.stringify(blocks.content)).toContain('Summary');

    const batch = { frameId: 'board', expectedUpdatedAt: outlineData(outline).updatedAt, editGroupId: 'job' };
    const title = { dcId: 'heading', style: { 'font-size': '26px' }, text: 'Progress' };
    const bad = await call('update_canvas_elements', { ...batch, changes: [title, { dcId: 'missing', text: 'No' }] });
    expect(bad.isError).toBe(true);
    expect((await call('get_artifact', {})).structuredContent).toMatchObject({ html });
    const ok = await call('update_canvas_elements', { ...batch, changes: [
      title, { dcId: 'design', duplicateAs: 'review', text: 'Review' },
    ] });
    expect(ok.structuredContent).toMatchObject({ changedCount: 2, duplicates: [{ dcId: 'design', duplicateAs: 'review' }] });
    expect((await call('update_canvas_elements', { ...batch, changes: [title] })).isError).toBe(true);
    const { html: saved } = (await call('get_artifact', {})).structuredContent as { html: string };
    expect(saved).toContain('font-size: 26px');
    expect(saved).toContain('>Progress</h2>');
    expect(saved).toContain('>Design</button><button data-dc-id="review">Review</button>');
  });

  it('routes a live screenshot to the requester only and authenticates the desktop response', async () => {
    const { client, baseUrl, daemon } = await setupMcpAndDaemon();
    const target = { projectId: 'demo', artifactId: 'report', frameId: 'board', screenshot: true };
    const inspect = () => client.callTool({ name: 'inspect_canvas_view', arguments: target });
    expect((await inspect()).isError).toBe(true);
    const url = baseUrl + '/api/studio/canvas-view';
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(target) })).status).toBe(403);
    expect((await fetch(url, {
      method: 'POST', headers: { Origin: 'http://localhost', 'X-Antielement-Client': 'mcp' },
      body: JSON.stringify(target),
    })).status).toBe(403);
    const socket = await openDesktopSocket(baseUrl);
    try {
      const request = new Promise<{ requestId: string; request: unknown }>(resolve => {
        socket.onmessage = event => {
          const message = JSON.parse(String(event.data));
          if (message.type === 'studio.readCanvasView') resolve(message);
        };
      });
      const call = inspect();
      const { requestId, request: payload } = await request;
      expect(payload).toMatchObject(target);
      const rect = { x: 1, y: 2, width: 20, height: 10 };
      const pngBase64 = 'cG5nLXRlc3Q=';
      const reply = (headers: Record<string, string>) => fetch(url + '/' + requestId, {
        method: 'POST', headers, body: JSON.stringify({ result: {
          updatedAt: '2', frameId: 'board', node: { tag: 'section', rect },
          capture: { rect, width: 40, height: 20, clipped: false, pngBase64 },
        } }),
      });
      expect((await reply({})).status).toBe(403);
      const auth = { 'X-Antielement-Token': daemon.info.sessionToken! };
      expect((await reply(auth)).status).toBe(200);
      const result = await call;
      expect(result.content).toMatchObject([{ type: 'text' }, { type: 'image', mimeType: 'image/png', data: pngBase64 }]);
      expect(result.structuredContent).toMatchObject({ updatedAt: '2', capture: { rect, clipped: false } });
      expect(JSON.stringify(result).split(pngBase64)).toHaveLength(2);
      expect((await reply(auth)).status).toBe(404);
    } finally {
      socket.close();
    }
  });

  it('verifies only successful requested writes at their new revision and omits stale screenshots', async () => {
    const { ids, call, baseUrl, daemon, revision, expectedUpdatedAt } = await setupCanvasWrite();
    const target = { frameId: 'hero', dcId: 'hero-main' };
    const requests: CanvasViewRequest[] = [];
    const rect = { x: 0, y: 0, width: 40, height: 20 };
    const node = { tag: 'main', dcId: target.dcId, text: 'Updated', rect };
    const capture = { rect, clipped: false, width: 80, height: 40, pngBase64: 'cG5nLXRlc3Q=' };
    const socket = await openDesktopSocket(baseUrl);
    try {
      let response: 'current' | 'stale' | 'error' = 'current';
      socket.onmessage = async event => {
        const { type, requestId, request } = JSON.parse(String(event.data));
        if (type !== 'studio.readCanvasView') return;
        requests.push(request);
        const result = {
          frameId: target.frameId, node, capture: request.screenshot ? capture : undefined,
          updatedAt: response === 'stale' ? expectedUpdatedAt : request.expectedUpdatedAt,
        };
        await fetch(baseUrl + '/api/studio/canvas-view/' + requestId, {
          method: 'POST', headers: { 'X-Antielement-Token': daemon.info.sessionToken! },
          body: JSON.stringify(response === 'error' ? { error: 'Target hidden' } : { result }),
        });
      };

      const plain = await call('patch_artifact_element', { ...target, expectedUpdatedAt, html: 'Plain' });
      expect(plain.structuredContent).not.toHaveProperty('verification');
      const verify = { dcId: target.dcId, screenshot: true, maxDepth: 0 };
      const batch = { frameId: target.frameId, changes: [{ dcId: target.dcId, text: 'Updated' }], verify };
      const failed = await call('update_canvas_elements', { ...batch, expectedUpdatedAt: 'stale' });
      expect(failed.isError).toBe(true);
      const saved = await call('update_canvas_elements', { ...batch, expectedUpdatedAt: revision(plain) });
      const updatedAt = revision(saved);
      expect(updatedAt).not.toBe(revision(plain));
      expect(requests).toEqual([{ ...ids, ...target, ...verify, expectedUpdatedAt: updatedAt }]);
      expect(saved.structuredContent).toMatchObject({
        changedCount: 1, duplicates: [], frameId: target.frameId,
        verification: { status: 'observed', updatedAt, frameId: target.frameId, node, capture: { rect, clipped: false } },
      });
      expect(saved.content).toMatchObject([{ type: 'text' }, { type: 'image', mimeType: 'image/png', data: capture.pngBase64 }]);
      expect(JSON.stringify(saved).split(capture.pngBase64)).toHaveLength(2);

      response = 'stale';
      const source = await call('patch_artifact_source', {
        expectedUpdatedAt: updatedAt, changes: [{ before: 'Updated', after: 'Final' }],
        verify: { frameId: target.frameId, textQuery: 'Final', screenshot: true },
      });
      expect(requests[1]).toMatchObject({ ...ids, frameId: 'hero', textQuery: 'Final', expectedUpdatedAt: revision(source) });
      expect(source.structuredContent).toMatchObject({ changedCount: 1 });
      response = 'error';
      const element = await call('patch_artifact_element', {
        ...target, expectedUpdatedAt: revision(source), html: 'Saved', verify: { textQuery: 'Saved' },
      });
      expect(requests[2]).toMatchObject({ ...ids, frameId: 'hero', textQuery: 'Saved', expectedUpdatedAt: revision(element) });
      expect(requests).toHaveLength(3);
      expect(element.structuredContent).toMatchObject({ ...target, mode: 'replace_inner' });
      for (const result of [source, element]) {
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({
          verification: { status: 'unavailable', reason: expect.any(String) },
        });
        expect(result.content).toMatchObject([{ type: 'text' }]);
        expect(JSON.stringify(result)).not.toContain(capture.pngBase64);
      }
      expect((await call('get_artifact')).structuredContent).toMatchObject({
        html: SAMPLE_HTML.replace('Prototype', 'Saved'), meta: { updatedAt: revision(element) },
      });
    } finally {
      socket.close();
    }
  });

  it('rejects invalid verification before saving, and keeps a valid edit when the desktop is offline', async () => {
    const { call, revision, expectedUpdatedAt } = await setupCanvasWrite();
    const target = { frameId: 'hero', dcId: 'hero-main' };
    const edit = { ...target, expectedUpdatedAt, html: 'Offline' };
    const changes = [{ before: 'Prototype', after: 'Wrong' }];
    for (const verify of [
      {}, { dcId: target.dcId, textQuery: 'Offline' }, { dcId: '   ' }, { dcId: target.dcId, maxDepth: 4 },
    ]) {
      expect((await call('patch_artifact_element', { ...edit, verify })).isError).toBe(true);
    }
    expect((await call('update_canvas_elements', {
      frameId: target.frameId, expectedUpdatedAt, changes: [{ dcId: target.dcId, text: 'Wrong' }], verify: {},
    })).isError).toBe(true);
    expect((await call('patch_artifact_source', { expectedUpdatedAt, changes, verify: { textQuery: 'Wrong' } })).isError).toBe(true);
    expect((await call('get_artifact')).structuredContent).toMatchObject({ html: SAMPLE_HTML, meta: { updatedAt: expectedUpdatedAt } });
    const saved = await call('patch_artifact_element', { ...edit, verify: { dcId: target.dcId } });
    expect(saved.isError).not.toBe(true);
    expect(saved.structuredContent).toMatchObject({ ...target, verification: { status: 'unavailable', reason: expect.any(String) } });
    expect((await call('get_artifact')).structuredContent).toMatchObject({
      html: SAMPLE_HTML.replace('Prototype', 'Offline'), meta: { updatedAt: revision(saved) },
    });
  });

  it('defaults to a compact canvas read and edits a template without replacing its style or behavior', async () => {
    const { client } = await setupMcpAndDaemon();
    const ids = { projectId: 'mcp-template', artifactId: 'comments' };
    await client.callTool({ name: 'create_project', arguments: { id: ids.projectId, name: 'Comments' } });
    const field = '<textarea placeholder="Reply"></textarea>';
    const inner = `<img src="data:image/png;base64,${'AAAA'.repeat(8000)}">${field}`;
    const outer = `<template data-dc-id="composer">${inner}</template>`;
    const html = `<section data-ae-frame="notes">${outer}</section>
      <style data-ae-owner="composer">textarea { color: navy }</style>
      <script data-ae-owner="composer">document.body.append(document.querySelector("template").content.cloneNode(true))</script>`;
    await client.callTool({ name: 'upsert_artifact', arguments: { ...ids, html } });
    const target = { ...ids, frameId: 'notes', dcId: 'composer' };
    const compact = await client.callTool({
      name: 'inspect_artifact_outline', arguments: { ...target, owner: 'composer', include: ['script'] },
    });
    expect(compact.structuredContent).toMatchObject({
      updatedAt: expect.any(String),
      element: { tag: 'template', truncated: true, outerHtml: expect.stringContaining('[inline asset]') },
      sourceBlocks: [{ kind: 'script', text: expect.stringContaining('cloneNode(true)') }],
    });
    const text = firstToolText(compact);
    expect(text).toContain('<template data-dc-id');
    expect(text).toContain('cloneNode(true)');
    expect(compact.structuredContent).not.toHaveProperty('element.innerHtml');
    expect(JSON.stringify(compact)).not.toContain('AAAA'.repeat(32));
    const full = await client.callTool({
      name: 'inspect_artifact_outline', arguments: { ...target, compact: false },
    });
    expect(full.structuredContent).toMatchObject({ element: { innerHtml: inner, outerHtml: outer } });

    const next = '<textarea placeholder="Add a reply"></textarea>';
    const patch = await client.callTool({
      name: 'patch_artifact_element',
      arguments: {
        ...target, expectedUpdatedAt: (compact.structuredContent as { updatedAt: string }).updatedAt,
        editGroupId: 'edit-composer', mode: 'replace_inner', html: next,
      },
    });
    expect(patch.isError).toBeFalsy();
    const saved = await client.callTool({ name: 'get_artifact', arguments: ids });
    expect(saved.structuredContent).toMatchObject({ html: html.replace(inner, next) });
  });

  it('finds script-generated controls through MCP and rejects stale or ambiguous edits atomically', async () => {
    const { client } = await setupMcpAndDaemon();
    const ids = { projectId: 'mcp-source', artifactId: 'comments' };
    await client.callTool({ name: 'create_project', arguments: { id: ids.projectId, name: 'Comments' } });
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: { ...ids, ...args } });
    const html = `<section data-ae-frame="notes"><div data-dc-id="slot"></div></section>
      <script>document.querySelector('[data-dc-id="slot"]').innerHTML='<textarea placeholder="回复评论…"></textarea>'</script>`;
    await call('upsert_artifact', { html });
    const before = '回复评论…';
    const after = '写下你的回复…';
    const found = await call('inspect_artifact_outline', { sourceQuery: before, frameId: 'notes' });
    expect(found.structuredContent).toMatchObject({
      sourceMatches: [{ offset: html.indexOf(before), text: expect.stringContaining(before) }],
    });
    // Text-only clients also need both the exact fragment and the version it belongs to.
    const { updatedAt: expectedUpdatedAt } = found.structuredContent as { updatedAt: string };
    expect(expectedUpdatedAt).toEqual(expect.any(String));
    const message = firstToolText(found);
    expect(message).toContain(before);
    expect(message).toContain(expectedUpdatedAt);
    const patch = await call('patch_artifact_source', { expectedUpdatedAt, changes: [{ before, after }] });
    expect(patch.structuredContent).toMatchObject({ changedCount: 1, meta: { updatedAt: expect.any(String) } });
    const { meta: { updatedAt: revision } } = patch.structuredContent as { meta: { updatedAt: string } };
    expect(revision).not.toBe(expectedUpdatedAt);

    const revert = { before: after, after: before };
    const stale = await call('patch_artifact_source', { expectedUpdatedAt, changes: [revert] });
    expect(stale.isError).toBe(true);
    expect(stale.content).toMatchObject([{ text: expect.stringMatching(/version conflict/i) }]);
    const ambiguous = await call('patch_artifact_source', {
      expectedUpdatedAt: revision, changes: [revert, { before: 'slot', after: 'other' }],
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content).toMatchObject([{ text: expect.stringContaining('ambiguous') }]);
    expect((await call('get_artifact')).structuredContent).toMatchObject({
      html: html.replace(before, after), meta: { updatedAt: revision },
    });
  });

  it('enforces lock protections via MCP and supports patch_artifact_frame alongside locked frames', async () => {
    const { client, baseUrl } = await setupMcpAndDaemon();

    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-lock', name: 'MCP Lock Project' },
    });

    await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'mcp-lock',
        artifactId: 'flow',
        title: 'Flow',
        html: `<!doctype html><html><body>
          <section data-ae-frame="home" data-title="Home" data-width="1440"><h1 data-dc-id="h1">Locked Home</h1></section>
          <section data-ae-frame="sub" data-title="Sub" data-width="1440"><div data-dc-id="keep">Keep me</div><p>Editable</p></section>
          <script>const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"radius":12}/*EDITMODE-END*/;</script>
        </body></html>`,
      },
    });

    // User locks frame "home" and element "keep" in frame "sub" via Desktop/Daemon HTTP
    await fetch(`${baseUrl}/api/projects/mcp-lock/artifacts/flow/locks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        frames: ['home'],
        elements: [
          {
            frameId: 'sub',
            dcId: 'keep',
            selector: '[data-dc-id="keep"]',
            label: 'Keep Block',
            lockedAt: '2026-12-07T00:00:00Z',
          },
        ],
      }),
    });

    const artState = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'mcp-lock', artifactId: 'flow' },
    });
    expect(artState.structuredContent).toMatchObject({
      locks: {
        frames: ['home'],
        elements: [{ frameId: 'sub', dcId: 'keep' }],
      },
    });
    expect(firstToolText(artState)).toContain('Locked frames: [home]');

    // Attempting to patch the locked frame returns isError: true
    const lockedFramePatch = await client.callTool({
      name: 'patch_artifact_frame',
      arguments: {
        projectId: 'mcp-lock',
        artifactId: 'flow',
        frameId: 'home',
        html: '<h1>Overwritten</h1>',
      },
    });
    expect(lockedFramePatch.isError).toBe(true);
    expect(firstToolText(lockedFramePatch)).toContain('locked');

    // Attempting to overwrite the locked element in "sub" returns isError: true
    const lockedElPatch = await client.callTool({
      name: 'patch_artifact_frame',
      arguments: {
        projectId: 'mcp-lock',
        artifactId: 'flow',
        frameId: 'sub',
        html: '<div data-dc-id="keep">Mutated!</div><p>Edited</p>',
      },
    });
    expect(lockedElPatch.isError).toBe(true);

    // Patching unlocked portion of "sub" succeeds while keeping "home" and "keep" untouched
    const validPatch = await client.callTool({
      name: 'patch_artifact_frame',
      arguments: {
        projectId: 'mcp-lock',
        artifactId: 'flow',
        frameId: 'sub',
        html: '<div data-dc-id="keep">Keep me</div><p>Updated sibling!</p>',
      },
    });
    expect(validPatch.isError).toBeFalsy();

    // Appending a new frame via patch_artifact_frame works too
    const appendPatch = await client.callTool({
      name: 'patch_artifact_frame',
      arguments: {
        projectId: 'mcp-lock',
        artifactId: 'flow',
        frameId: 'pricing',
        title: 'Pricing',
        html: '<div>Pricing</div>',
        createIfMissing: true,
      },
    });
    expect(appendPatch.isError).toBeFalsy();
    expect(appendPatch.structuredContent).toMatchObject({ created: true, frameId: 'pricing' });

    // Lock Design System via Daemon HTTP -> MCP get_design_system reports locked & upsert_design_system fails
    await fetch(`${baseUrl}/api/projects/mcp-lock`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ designSystemLocked: true }),
    });
    const dsRes = await client.callTool({
      name: 'get_design_system',
      arguments: { projectId: 'mcp-lock' },
    });
    expect(dsRes.structuredContent).toMatchObject({ locked: true });
    expect(firstToolText(dsRes)).toContain('LOCKED');

    const dsWriteRes = await client.callTool({
      name: 'upsert_design_system',
      arguments: { projectId: 'mcp-lock', content: '# Mutated DS' },
    });
    expect(dsWriteRes.isError).toBe(true);
    expect(firstToolText(dsWriteRes)).toContain('locked');
  });

  it('injects, lists, and removes project/artifact fonts via MCP tools', async () => {
    const { client } = await setupMcpAndDaemon();

    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-fonts', name: 'MCP Fonts Project' },
    });

    await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'mcp-fonts',
        artifactId: 'hero',
        title: 'Hero',
        html: '<section data-ae-frame="main"><h1>Compare Fonts</h1></section>',
      },
    });

    const injectProj = await client.callTool({
      name: 'inject_fonts',
      arguments: {
        projectId: 'mcp-fonts',
        scope: 'project',
        fonts: [
          {
            id: 'noto-serif-sc',
            googleFont: 'Noto Serif SC',
            weights: '400;700',
            fallback: 'serif',
            label: 'Serif Option',
          },
        ],
      },
    });
    expect(injectProj.isError).toBeFalsy();
    expect(injectProj.structuredContent).toMatchObject({
      projectId: 'mcp-fonts',
      scope: 'project',
      injected: [{ id: 'noto-serif-sc', family: 'Noto Serif SC', kind: 'css-url' }],
    });

    const injectArt = await client.callTool({
      name: 'inject_fonts',
      arguments: {
        projectId: 'mcp-fonts',
        scope: 'artifact',
        artifactId: 'hero',
        fonts: [
          {
            id: 'hero-sans',
            family: 'Hero Sans',
            contentBase64: Buffer.from('wOF2-hero-sans').toString('base64'),
            file: 'hero-sans.woff2',
            fallback: 'sans-serif',
          },
        ],
      },
    });
    expect(injectArt.isError).toBeFalsy();
    expect(injectArt.structuredContent).toMatchObject({
      scope: 'artifact',
      artifactId: 'hero',
      injected: [{ id: 'hero-sans', family: 'Hero Sans', kind: 'file' }],
    });

    const listed = await client.callTool({
      name: 'list_fonts',
      arguments: { projectId: 'mcp-fonts', artifactId: 'hero' },
    });
    expect(listed.isError).toBeFalsy();
    const listStruct = listed.structuredContent as {
      fonts: Array<{ id: string; fileUrl?: string }>;
      builtinFonts?: Array<{ family: string; delivery: string }>;
    };
    expect(listStruct.fonts.some((f) => f.id === 'noto-serif-sc')).toBe(true);
    expect(listStruct.fonts.some((f) => f.id === 'hero-sans' && Boolean(f.fileUrl))).toBe(true);
    expect(listStruct.builtinFonts?.some((f) => f.family === 'Google Sans')).toBe(true);
    expect(listStruct.builtinFonts?.some((f) => f.family === 'MiSans')).toBe(true);

    const removed = await client.callTool({
      name: 'remove_font',
      arguments: { projectId: 'mcp-fonts', fontId: 'hero-sans', scope: 'artifact', artifactId: 'hero' },
    });
    expect(removed.isError).toBeFalsy();

    const afterRemove = await client.callTool({
      name: 'list_fonts',
      arguments: { projectId: 'mcp-fonts', artifactId: 'hero' },
    });
    const afterStruct = afterRemove.structuredContent as { fonts: Array<{ id: string }> };
    expect(afterStruct.fonts.some((f) => f.id === 'hero-sans')).toBe(false);
    expect(afterStruct.fonts.some((f) => f.id === 'noto-serif-sc')).toBe(true);
  });

  it('previews, selects, applies and restores named icons without overwriting unrelated or locked slots', async () => {
    const { client, baseUrl } = await setupMcpAndDaemon();
    const projectId = 'icon-flow',
      artifactId = 'screen';
    await client.callTool({ name: 'create_project', arguments: { id: projectId, name: 'Icons' } });
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: { projectId, ...args } });
    const ok = async (name: string, args: Record<string, unknown>) => {
      const response = await call(name, args);
      expect(response.isError, JSON.stringify(response.content)).toBeFalsy();
      return response.structuredContent as Record<string, unknown>;
    };
    const calendar = 'lucide:calendar',
      mail = 'lucide:mail';
    const slot = `<span data-ae-icon="${calendar}"></span>`;
    const html = `<section data-ae-frame="a">${slot}${slot}<i data-ae-icon="${mail}"></i></section>
      <script>const literal='${slot}'</script>`;
    await ok('upsert_artifact', { artifactId, title: 'Icons', html });
    const getHtml = async () => (await ok('get_artifact', { artifactId })).html as string;
    const original = await getHtml();
    expect(original.match(/data-ae-generated/g)).toHaveLength(3);
    expect(original).toContain(`const literal='${slot}'`);
    const list = () => ok('list_project_icons', { artifactId });
    const first = await list();
    expect(first.slots).toHaveLength(3);
    // Some hosts show only the tool's text. A first edit must still surface
    // the mismatch between the 1.5-unit reference and the 2-unit calendar.
    const mixed = await ok('prepare_icon_grid', {
      style: 'outline',
      cells: [{ name: 'heroicons:bell', reference: true }, { name: calendar }],
    });
    const mismatch = await call('compile_icon_grid', {
      jobId: mixed.jobId,
      imagePath: mixed.gridPath,
    });
    expect(mismatch.content).toMatchObject([
      { type: 'text', text: expect.stringContaining('Estimated line weight change') },
    ]);
    const grid = await ok('prepare_icon_grid', {
      style: 'outline',
      cells: [
        { name: mail, reference: true },
        { name: calendar },
        { name: calendar, source: 'lucide:calendar-check' },
      ],
    });
    expect(grid.referenceWeight).toBe(2);
    expect(grid.prompt).toContain('2 units on a 24-unit canvas');
    // Deterministic fixture: feed back the actual grid, without calling any image provider.
    const draft = await ok('compile_icon_grid', { jobId: grid.jobId, imagePath: grid.gridPath });
    const versions = draft.versions as {
      name: string;
      versionId: string;
      filePath: string;
      cell: number;
      option: number;
    }[];
    expect(versions.map((v) => v.cell)).toEqual([2, 3]);
    expect(versions.map((v) => v.option)).toEqual([1, 2]);
    expect(await fs.readFile(draft.previewPath as string, 'utf8')).toContain('lucide:calendar');
    expect((await fs.stat(draft.previewPng as string)).size).toBeGreaterThan(200);
    expect((await list()).revision).toBe(0);
    expect(await getHtml()).toBe(original);
    const changes = [{ name: calendar, versionId: versions[1]!.versionId }];
    const invalid = await call('select_project_icons', {
      expectedRevision: 0,
      changes: [...changes, { name: mail, versionId: versions[0]!.versionId }],
    });
    expect(invalid.isError).toBe(true);
    expect((await list()).revision).toBe(0);
    const writes = await Promise.all(
      [0, 1].map(() => call('select_project_icons', { expectedRevision: 0, changes })),
    );
    expect(writes.filter((r) => r.isError)).toHaveLength(1);
    const apply = {
      artifactId,
      expectedRevision: 1,
      expectedUpdatedAt: first.updatedAt,
      names: [calendar],
    };
    expect((await call('apply_artifact_icons', { ...apply, expectedRevision: 0 })).isError).toBe(
      true,
    );
    await ok('apply_artifact_icons', apply);
    const changed = await getHtml();
    expect(changed).not.toEqual(original);
    expect(changed.slice(changed.indexOf('<i '))).toEqual(original.slice(original.indexOf('<i ')));
    const pathD = (await fs.readFile(versions[1]!.filePath, 'utf8')).match(/ d="([^"]+)"/)![1]!;
    expect(changed.split(pathD)).toHaveLength(3);
    expect((await call('apply_artifact_icons', apply)).isError).toBe(true);
    const unmanaged = '<span data-ae-icon="lucide:calendar">Customer notes</span>';
    await ok('upsert_artifact', { artifactId: 'notes', title: 'Notes', html: unmanaged });
    const notes = await ok('list_project_icons', { artifactId: 'notes' });
    const blocked = await call('apply_artifact_icons', {
      ...apply,
      artifactId: 'notes',
      expectedUpdatedAt: notes.updatedAt,
    });
    expect(blocked.isError).toBe(true);
    expect((await ok('get_artifact', { artifactId: 'notes' })).html).toEqual(unmanaged);
    const exported = await ok('export_project_icons', { expectedRevision: 1 });
    expect(exported.files).toEqual({ [calendar]: 'lucide-calendar.svg' });
    expect((await fs.readFile(exported.zipPath as string)).subarray(0, 2).toString()).toBe('PK');
    const state = await list();
    await ok('select_project_icons', {
      expectedRevision: 1,
      changes: [{ name: calendar, versionId: null }],
    });
    const restore = { ...apply, expectedRevision: 2, expectedUpdatedAt: state.updatedAt };
    const lock = async (frames: string[]) => {
      const response = await fetch(
        `${baseUrl}/api/projects/${projectId}/artifacts/${artifactId}/locks`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frames, elements: [] }),
        },
      );
      expect(response.ok).toBe(true);
    };
    await lock(['a']);
    expect((await call('apply_artifact_icons', restore)).isError).toBe(true);
    expect(await getHtml()).toEqual(changed);
    await lock([]);
    await ok('apply_artifact_icons', restore);
    expect(await getHtml()).toEqual(original);
    expect((await list()).icons).toMatchObject([
      { current: null, previous: versions[1]!.versionId, history: [versions[1]!.versionId] },
    ]);
    expect(
      (await call('prepare_icon_grid', { style: 'outline', cells: [{ name: 'custom:unknown' }] }))
        .isError,
    ).toBe(true);
  }, 30000);

  it('keeps prepare and compile in the same typed font workbench through MCP', async () => {
    const { client } = await setupMcpAndDaemon();
    const ids = { projectId: 'type-workbench', artifactId: 'display' };
    await client.callTool({ name: 'create_project', arguments: { id: ids.projectId, name: 'Type' } });
    const run = (op: string, args: Record<string, unknown>) =>
      client.callTool({ name: 'font_artifact_op', arguments: { ...ids, op, ...args } });
    const prep = await run('prepare', { skeletonPreset: 'inter-bold', customText: 'ABC' });
    expect(prep.isError).toBeFalsy();
    const { jobId, gridInputPath } = prep.structuredContent as { jobId: string; gridInputPath: string };
    const compiled = await run('compile', {
      jobId, familyName: 'Workbench', styleName: 'Regular', gridImagePath: gridInputPath,
    });
    expect(compiled.isError).toBeFalsy();
    const reopened = await client.callTool({ name: 'get_artifact', arguments: ids });
    expect(reopened.structuredContent).toMatchObject({
      payload: { family: 'Workbench', styles: [{ coveredChars: ['A', 'B', 'C'], woff2File: expect.any(String) }] },
    });
  }, 30000);

  it('forges a custom display font end-to-end (prepare -> compile -> auto-inject -> export zip)', async () => {
    const { client, baseUrl } = await setupMcpAndDaemon();

    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-forge', name: 'MCP Font Forge Project' },
    });

    const prepRes = await client.callTool({
      name: 'prepare_font_grid',
      arguments: {
        projectId: 'mcp-forge',
        skeletonPreset: 'inter-bold',
        charsetPreset: 'latin-upper',
        styleBrief: 'Sculptural high-contrast editorial serif',
      },
    });
    expect(prepRes.isError).toBeFalsy();
    const prep = prepRes.structuredContent as {
      jobId: string;
      mode: string;
      aspectRatio: string;
      chars: string[];
      gridInputPath: string;
      licenseAudit: { status: string };
    };
    expect(prep.mode).toBe('latin');
    expect(prep.aspectRatio).toBe('3:2');
    expect(prep.chars).toHaveLength(28);
    expect(prep.licenseAudit.status).toBe('open-source');
    const gridStat = await fs.stat(prep.gridInputPath);
    expect(gridStat.size).toBeGreaterThan(10_000);

    const compileRes = await client.callTool({
      name: 'compile_font_from_grid',
      arguments: {
        projectId: 'mcp-forge',
        jobId: prep.jobId,
        familyName: 'MCP Forged Display',
        gridImagePath: prep.gridInputPath,
        scope: 'project',
        styleSummary: 'Sculptural high-contrast editorial serif',
      },
    });
    expect(compileRes.isError).toBeFalsy();
    const compiled = compileRes.structuredContent as {
      familyName: string;
      ttfPath: string;
      woff2Path: string;
      licensePath: string;
      ttfBytes: number;
      woff2Bytes: number;
      autoInjected: boolean;
      alignmentMethod: string;
      injected: Array<{
        id: string;
        family: string;
        fileUrl?: string;
        forge?: { jobId: string; charsetSummary: string; mode: string };
      }>;
    };
    expect(compiled.familyName).toBe('MCP Forged Display');
    expect(compiled.autoInjected).toBe(true);
    expect(compiled.alignmentMethod).toBe('guide-lines');
    expect(compiled.ttfBytes).toBeGreaterThan(2_000);
    expect(compiled.woff2Bytes).toBeGreaterThan(1_000);
    expect(compiled.injected).toHaveLength(1);
    const fontEntry = compiled.injected[0]!;
    expect(fontEntry.forge?.jobId).toBe(prep.jobId);
    expect(fontEntry.forge?.mode).toBe('latin');
    expect(fontEntry.fileUrl).toContain('/fonts/files/');

    // Verify cross-host list_fonts returns the forged font with forge metadata
    const listRes = await client.callTool({
      name: 'list_fonts',
      arguments: { projectId: 'mcp-forge' },
    });
    const listStruct = listRes.structuredContent as {
      fonts: Array<{ id: string; forge?: { jobId: string } }>;
    };
    expect(listStruct.fonts.some((f) => f.id === fontEntry.id && f.forge?.jobId === prep.jobId)).toBe(
      true,
    );

    // Verify Daemon export ZIP endpoint packages .ttf + .woff2 + LICENSE-OFL-DERIVED.txt + README.txt
    const exportHttp = await fetch(
      `${baseUrl}/api/projects/mcp-forge/fonts/${encodeURIComponent(fontEntry.id)}/export?scope=project`,
    );
    expect(exportHttp.status).toBe(200);
    expect(exportHttp.headers.get('content-type')).toBe('application/zip');
    const zipBytes = Buffer.from(await exportHttp.arrayBuffer());
    expect([...zipBytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const zipAscii = zipBytes.toString('latin1');
    expect(zipAscii).toContain('mcp-forged-display.ttf');
    expect(zipAscii).toContain('mcp-forged-display.woff2');
    expect(zipAscii).toContain('LICENSE-OFL-DERIVED.txt');
    expect(zipAscii).toContain('README.txt');
  }, 20_000);

  it('surfaces user manual styleOverrides in get_artifact and auto-preserves them on upsert_artifact', async () => {
    const { client, baseUrl } = await setupMcpAndDaemon();

    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-ov', name: 'MCP Override Test' },
    });

    // Simulate Electron Desktop writing an artifact with manual user element style overrides
    const desktopHtml = `<!doctype html><html><head>
<style id="ae-style-overrides" data-ae-overrides="1">
[data-ae-frame="hero"] [data-dc-id="cta-btn"] {
  background-color: #c86446 !important;
  border-radius: 999px !important;
}
</style>
</head><body><section data-ae-frame="hero" data-title="Hero"><button data-dc-id="cta-btn">Start</button></section></body></html>`;

    await fetch(`${baseUrl}/api/projects/mcp-ov/artifacts/home`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Home', html: desktopHtml }),
    });

    const fetched = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'mcp-ov', artifactId: 'home' },
    });
    expect(fetched.isError).not.toBe(true);
    const textContent = (fetched.content as Array<{ type: string; text?: string }>)
      .map((c) => c.text ?? '')
      .join('\n');
    expect(textContent).toContain('USER MANUAL STYLE OVERRIDES');
    expect(textContent).toContain('[data-dc-id="cta-btn"]');
    expect(textContent).toContain('background-color: #c86446');
    expect(fetched.structuredContent).toMatchObject({
      styleOverrides: [
        {
          frameId: 'hero',
          selector: '[data-dc-id="cta-btn"]',
          properties: { 'background-color': '#c86446', 'border-radius': '999px' },
        },
      ],
    });

    // Agent calls upsert_artifact without copying <style data-ae-overrides="1">
    const saved = await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'mcp-ov',
        artifactId: 'home',
        html: '<!doctype html><html><head></head><body><section data-ae-frame="hero" data-title="Hero"><button data-dc-id="cta-btn">Get Started</button></section></body></html>',
      },
    });
    expect(saved.isError).not.toBe(true);
    expect(saved.structuredContent).toMatchObject({ preservedStyleOverridesCount: 1 });

    // Re-read confirms manual overrides survived intact
    const after = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'mcp-ov', artifactId: 'home' },
    });
    expect(after.structuredContent).toMatchObject({
      styleOverrides: [
        {
          frameId: 'hero',
          selector: '[data-dc-id="cta-btn"]',
          properties: { 'background-color': '#c86446', 'border-radius': '999px' },
        },
      ],
    });
  });

  it('proactively heartbeats the Daemon when Daemon starts after MCP and notifies on stop', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-mcp-presence-'));
    tempDirs.push(homeDir);

    // Start presence heartbeat BEFORE Daemon exists (simulating Antigravity opened before Desktop).
    const presence = startDaemonPresenceHeartbeat({
      homeDir,
      disconnectedIntervalMs: 200,
      connectedIntervalMs: 1000,
    });
    cleanups.push(() => presence.stop());

    expect(await presence.pingNow()).toBe(false);

    const daemon = await startDaemon({ port: 0, homeDir });
    cleanups.push(() => daemon.close());
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    // Wait for watcher / heartbeat to automatically register MCP presence without any tool call.
    let mcpSeenAt: string | null = null;
    let activeCount = 0;
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const res = await fetch(`${baseUrl}/healthz`);
      const json = (await res.json()) as {
        mcpLastSeenAt: string | null;
        mcpActiveCount?: number;
      };
      if (json.mcpLastSeenAt) {
        mcpSeenAt = json.mcpLastSeenAt;
        activeCount = json.mcpActiveCount ?? 0;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    expect(typeof mcpSeenAt).toBe('string');
    expect(activeCount).toBe(1);

    await presence.stop();
    const afterStop = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
      mcpLastSeenAt: string | null;
      mcpActiveCount?: number;
    };
    expect(afterStop.mcpLastSeenAt).toBeNull();
    expect(afterStop.mcpActiveCount).toBe(0);
  });

  it('retries transparently across Daemon takeover when daemon.json switches ports', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-mcp-retry-'));
    tempDirs.push(homeDir);

    const daemonA = await startDaemon({ port: 0, homeDir });
    const proxy = createDaemonProxy({ homeDir, clientHost: 'codex', instanceId: 'codex-retry-1' });
    expect((await proxy.getHealth()).info.port).toBe(daemonA.info.port);

    // Simulate Daemon takeover: shut down Daemon A while launching Daemon B right after.
    await daemonA.close();
    setTimeout(() => {
      void startDaemon({ port: 0, homeDir }).then((daemonB) => {
        cleanups.push(() => daemonB.close());
      });
    }, 100);

    const recovered = await proxy.listProjects();
    expect(Array.isArray(recovered)).toBe(true);
  });

  it('never leaks controlToken via MCP tool outputs or DaemonUnavailableError payloads', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-mcp-secret-'));
    tempDirs.push(homeDir);

    const daemon = await startDaemon({ port: 0, homeDir });
    const controlSecret = await readDaemonControlSecret(homeDir);
    expect(typeof controlSecret?.controlToken).toBe('string');

    // Also plant a poisoned controlToken field into daemon.json to verify defensive stripping.
    const daemonJsonPath = getDaemonInfoPath(homeDir);
    const rawInfo = JSON.parse(await fs.readFile(daemonJsonPath, 'utf8')) as Record<string, unknown>;
    await fs.writeFile(
      daemonJsonPath,
      JSON.stringify({ ...rawInfo, controlToken: 'poisoned-secret-token' }),
      'utf8',
    );

    const server = createStudioMcpServer({
      homeDir,
      clientHost: 'antigravity',
      uiHtmlPath: BUILT_UI_HTML_PATH,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'secret-audit-client', version: '0.1.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    const daemonStatus = await client.callTool({ name: 'get_daemon_status', arguments: {} });
    const paneOpen = await client.callTool({ name: 'open_studio_pane', arguments: {} });
    const paneState = await client.callTool({ name: 'app_get_studio_state', arguments: {} });

    // Confirm all three tools actually connected ONLINE to our live test Daemon (never offline false-positive).
    expect(daemonStatus.structuredContent).toMatchObject({
      ok: true,
      info: { port: daemon.info.port, instanceId: daemon.info.instanceId },
      health: { ok: true, port: daemon.info.port, instanceId: daemon.info.instanceId },
    });
    expect(paneOpen.structuredContent).toMatchObject({
      daemonOnline: true,
      daemonInfo: { port: daemon.info.port, instanceId: daemon.info.instanceId },
    });
    expect(paneState.structuredContent).toMatchObject({
      daemonOnline: true,
      daemonInfo: { port: daemon.info.port, instanceId: daemon.info.instanceId },
    });

    for (const payload of [daemonStatus, paneOpen, paneState]) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('controlToken');
      expect(serialized).not.toContain('poisoned-secret-token');
      expect(serialized).not.toContain(controlSecret!.controlToken);
    }

    // Stop Daemon while leaving poisoned daemon.json to verify error path stripping too.
    await daemon.close();
    await fs.writeFile(
      daemonJsonPath,
      JSON.stringify({ ...rawInfo, controlToken: 'poisoned-secret-token' }),
      'utf8',
    );

    const proxy = createDaemonProxy({ homeDir, clientHost: 'codex' });
    let caught: unknown;
    try {
      await proxy.listProjects();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DaemonUnavailableError);
    expect(JSON.stringify((caught as DaemonUnavailableError).daemonInfo ?? {})).not.toContain(
      'controlToken',
    );
    expect(JSON.stringify((caught as DaemonUnavailableError).daemonInfo ?? {})).not.toContain(
      'poisoned-secret-token',
    );

    const offlineStatus = await client.callTool({ name: 'get_daemon_status', arguments: {} });
    expect(JSON.stringify(offlineStatus)).not.toContain('controlToken');
    expect(JSON.stringify(offlineStatus)).not.toContain('poisoned-secret-token');
  });

  it('does not retry non-idempotent POST writes on post-connect socket drop, while retrying 503 and read GETs', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-mcp-write-retry-'));
    tempDirs.push(homeDir);

    let postDropHits = 0;
    let post503Hits = 0;
    let getDropHits = 0;

    const fakeServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/projects') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { id?: string; name?: string };
          if (parsed.id === 'drop-after-exec') {
            postDropHits += 1;
            // Simulate write committed on server, then response lost mid-connection.
            req.socket.destroy();
            return;
          }
          if (parsed.id === 'draining-503') {
            post503Hits += 1;
            if (post503Hits === 1) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Daemon is shutting down for takeover' }));
              return;
            }
            res.writeHead(201, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                project: {
                  id: 'draining-503',
                  name: 'Draining Retry',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  artifacts: [],
                },
              }),
            );
            return;
          }
        });
        return;
      }
      if (req.method === 'GET' && req.url === '/api/projects') {
        getDropHits += 1;
        if (getDropHits === 1) {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ projects: [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => fakeServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(
      () => new Promise<void>((resolve) => fakeServer.close(() => resolve())),
    );
    const port = (fakeServer.address() as net.AddressInfo).port;
    await fs.writeFile(
      getDaemonInfoPath(homeDir),
      JSON.stringify({
        host: '127.0.0.1',
        port,
        pid: process.pid,
        version: APP_VERSION,
        protocolVersion: 2,
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );

    const proxy = createDaemonProxy({ homeDir, clientHost: 'codex' });

    // 1. Mutating POST whose response drops after execution MUST NOT retry (no duplicate creation).
    await expect(
      proxy.createProject({ id: 'drop-after-exec', name: 'Drop After Exec' }),
    ).rejects.toThrow();
    expect(postDropHits).toBe(1);

    // 2. Mutating POST receiving explicit 503 draining MAY retry cleanly.
    const created = await proxy.createProject({ id: 'draining-503', name: 'Draining Retry' });
    expect(created.id).toBe('draining-503');
    expect(post503Hits).toBe(2);

    // 3. Read-only GET dropping mid-connection retries and succeeds.
    const projects = await proxy.listProjects();
    expect(projects).toEqual([]);
    expect(getDropHits).toBe(2);
  });

  it('supports polymorphic get_artifact, upsert_typed_artifact, update_artifact_refs, duplicate_artifact, and move_artifact MCP tools', async () => {
    const { client } = await setupMcpAndDaemon();

    const toolsRes = await client.listTools();
    const toolNames = new Set(toolsRes.tools.map((t) => t.name));
    expect(toolNames.has('upsert_typed_artifact')).toBe(true);
    expect(toolNames.has('update_artifact_refs')).toBe(true);
    expect(toolNames.has('duplicate_artifact')).toBe(true);
    expect(toolNames.has('move_artifact')).toBe(true);

    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-poly-a', name: 'MCP Poly A' },
    });
    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-poly-b', name: 'MCP Poly B' },
    });

    const palUpsert = await client.callTool({
      name: 'upsert_typed_artifact',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'core-palette',
        kind: 'palette',
        title: 'Core Palette',
        payload: { seed: '#D97757', tokens: { accent: '#D97757' } },
        summary: {
          kind: 'palette',
          primaryColors: ['#D97757'],
          tokenCount: 1,
          hasDarkTheme: false,
        },
      },
    });
    expect(palUpsert.isError).toBeFalsy();

    const iconUpsert = await client.callTool({
      name: 'upsert_typed_artifact',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'core-icons',
        kind: 'icon',
        title: 'Core Icons',
        payload: { style: 'outline', revision: 1, icons: { home: '<svg/>' } },
        summary: { kind: 'icon', style: 'outline', count: 1, revision: 1 },
        refs: [{ artifactId: 'core-palette', kind: 'palette', alias: 'pal' }],
      },
    });
    expect(iconUpsert.isError).toBeFalsy();

    // Polymorphic get_artifact returns payload & refs
    const iconGet = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'mcp-poly-a', artifactId: 'core-icons' },
    });
    expect(iconGet.isError).toBeFalsy();
    expect(iconGet.structuredContent).toMatchObject({
      html: '',
      payload: { style: 'outline', revision: 1 },
      refs: [{ artifactId: 'core-palette', kind: 'palette', alias: 'pal' }],
    });

    // Tier violation rejected by update_artifact_refs
    const badRefs = await client.callTool({
      name: 'update_artifact_refs',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'core-palette',
        refs: [{ artifactId: 'core-icons', kind: 'icon', alias: 'invalid-upward' }],
      },
    });
    expect(badRefs.isError).toBe(true);

    // Duplicate typed artifact, unlink refs on clone, then move clone to mcp-poly-b
    const dup = await client.callTool({
      name: 'duplicate_artifact',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'core-icons',
        targetArtifactId: 'portable-icons',
        title: 'Portable Icons',
      },
    });
    expect(dup.isError).toBeFalsy();
    expect(dup.structuredContent).toMatchObject({
      meta: { id: 'portable-icons', title: 'Portable Icons' },
    });

    // Blocked move while portable-icons still references core-palette
    const blockedMove = await client.callTool({
      name: 'move_artifact',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'portable-icons',
        targetProjectId: 'mcp-poly-b',
      },
    });
    expect(blockedMove.isError).toBe(true);

    // Unlink refs, then move succeeds
    const clearRefs = await client.callTool({
      name: 'update_artifact_refs',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'portable-icons',
        refs: [],
      },
    });
    expect(clearRefs.isError).toBeFalsy();

    const moved = await client.callTool({
      name: 'move_artifact',
      arguments: {
        projectId: 'mcp-poly-a',
        artifactId: 'portable-icons',
        targetProjectId: 'mcp-poly-b',
      },
    });
    expect(moved.isError).toBeFalsy();
    expect(moved.structuredContent).toMatchObject({
      targetProjectId: 'mcp-poly-b',
      meta: { id: 'portable-icons' },
    });

    const movedGet = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'mcp-poly-b', artifactId: 'portable-icons' },
    });
    expect(movedGet.isError).toBeFalsy();
    expect(movedGet.structuredContent).toMatchObject({
      payload: { style: 'outline', revision: 1 },
      refs: [],
    });
  });

  it('executes icon_artifact_op, font_artifact_op, palette_artifact_op, logo_artifact_op, and get_artifact_linked_assets end-to-end', async () => {
    const { client } = await setupMcpAndDaemon();

    const toolsRes = await client.listTools();
    const toolNames = new Set(toolsRes.tools.map((t) => t.name));
    expect(toolNames.has('icon_artifact_op')).toBe(true);
    expect(toolNames.has('font_artifact_op')).toBe(true);
    expect(toolNames.has('palette_artifact_op')).toBe(true);
    expect(toolNames.has('logo_artifact_op')).toBe(true);
    expect(toolNames.has('get_artifact_linked_assets')).toBe(true);

    await client.callTool({
      name: 'create_project',
      arguments: { id: 'mcp-domain-ops', name: 'MCP Domain Ops' },
    });

    // 1. Palette ramp + WCAG/APCA contrast check
    const palRamp = await client.callTool({
      name: 'palette_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'brand-palette',
        op: 'generate-ramp',
        id: 'primary',
        name: 'Primary',
        seed: '#c86446',
      },
    });
    expect(palRamp.isError).toBeFalsy();
    expect(palRamp.structuredContent).toMatchObject({
      revision: 1,
      summary: { kind: 'palette' },
    });

    const palContrast = await client.callTool({
      name: 'palette_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'brand-palette',
        op: 'contrast',
        fg: '#111111',
        bg: '#ffffff',
      },
    });
    expect(palContrast.isError).toBeFalsy();
    expect((palContrast.structuredContent as { wcag: { aaNormal: boolean } }).wcag.aaNormal).toBe(
      true,
    );

    // 2. Icon SVG import & Logo SVG import
    const iconImp = await client.callTool({
      name: 'icon_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'nav-icons',
        op: 'import-svgs',
        icons: [
          {
            name: 'custom:bolt',
            svg: '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg>',
          },
        ],
      },
    });
    expect(iconImp.isError).toBeFalsy();
    const history = await client.callTool({
      name: 'icon_artifact_op',
      arguments: { projectId: 'mcp-domain-ops', artifactId: 'nav-icons', op: 'history', name: 'custom:bolt' },
    });
    expect(history.structuredContent).toMatchObject({
      versions: [{ versionId: expect.any(String), content: expect.stringContaining('<svg') }],
    });

    const logoImp = await client.callTool({
      name: 'logo_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'acme-logo',
        op: 'import-svg',
        lockup: 'mark',
        colorway: 'full',
        svg: '<svg viewBox="0 0 128 128"><rect x="16" y="16" width="96" height="96" rx="24" fill="#c86446"/></svg>',
      },
    });
    expect(logoImp.isError).toBeFalsy();

    // 3. Font specimen update (initializes font artifact cleanly)
    const fontSpec = await client.callTool({
      name: 'font_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'acme-sans',
        op: 'update-specimen',
        sampleText: 'ACME STUDIO 2026',
      },
    });
    expect(fontSpec.isError).toBeFalsy();

    // 4. Create canvas, bind refs, inspect linked-assets, and sync icon + logo slots
    await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'dashboard',
        title: 'Dashboard',
        html: '<!doctype html><html><body><div data-frame-id="main"><span data-ae-logo="@brand/mark"></span><span data-ae-icon="@nav/custom:bolt"></span></div></body></html>',
      },
    });
    await client.callTool({
      name: 'update_artifact_refs',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'dashboard',
        refs: [
          { artifactId: 'brand-palette', kind: 'palette', alias: 'theme' },
          { artifactId: 'nav-icons', kind: 'icon', alias: 'nav' },
          { artifactId: 'acme-logo', kind: 'logo', alias: 'brand' },
        ],
      },
    });

    const linkedBefore = await client.callTool({
      name: 'get_artifact_linked_assets',
      arguments: { projectId: 'mcp-domain-ops', artifactId: 'dashboard' },
    });
    expect(linkedBefore.isError).toBeFalsy();
    expect(
      (linkedBefore.structuredContent as { outdatedRefs: unknown[] }).outdatedRefs,
    ).toHaveLength(2);

    const syncIcons = await client.callTool({
      name: 'icon_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'nav-icons',
        op: 'sync-canvas',
        targetArtifactId: 'dashboard',
      },
    });
    expect(syncIcons.isError).toBeFalsy();

    const syncLogo = await client.callTool({
      name: 'logo_artifact_op',
      arguments: {
        projectId: 'mcp-domain-ops',
        artifactId: 'acme-logo',
        op: 'sync-canvas',
        targetArtifactId: 'dashboard',
      },
    });
    expect(syncLogo.isError).toBeFalsy();

    const linkedAfter = await client.callTool({
      name: 'get_artifact_linked_assets',
      arguments: { projectId: 'mcp-domain-ops', artifactId: 'dashboard' },
    });
    expect(
      (linkedAfter.structuredContent as { outdatedRefs: unknown[] }).outdatedRefs,
    ).toHaveLength(0);
  });
});

describe('typed workbench skill routing', () => {
  it.each([
    ['custom-font', 'font_artifact_op', /prepare_font_grid|compile_font_from_grid/],
    ['custom-icons', 'icon_artifact_op', /prepare_icon_grid|compile_icon_grid|apply_artifact_icons/],
  ] as const)('keeps %s jobs in the selected artifact', async (skill, tool, legacy) => {
    const instructions = await fs.readFile(path.resolve(__dirname, '../../skills', skill, 'SKILL.md'), 'utf8');
    expect(instructions).toContain(tool);
    expect(instructions).toContain('artifactId');
    expect(instructions).not.toMatch(legacy);
  });
});

describe('Design Artifact motion metadata, 3-layer tweaks, and zero-script-leak MCP contract', () => {
  async function setupMcpWithStubDaemon(
    handler: (
      method: string,
      url: string,
      body: Record<string, unknown> | null,
    ) => { status?: number; json: unknown },
  ): Promise<{ client: Client }> {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-mcp-motion-stub-'));
    tempDirs.push(homeDir);

    const httpServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
      const out = handler(req.method ?? 'GET', req.url ?? '/', parsedBody);
      res.statusCode = out.status ?? 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(out.json));
    });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        }),
    );

    const port = (httpServer.address() as net.AddressInfo).port;
    const infoPath = getDaemonInfoPath(homeDir);
    await fs.mkdir(path.dirname(infoPath), { recursive: true });
    await fs.writeFile(
      infoPath,
      JSON.stringify({
        pid: process.pid,
        port,
        host: '127.0.0.1',
        startedAt: new Date().toISOString(),
        version: APP_VERSION,
        protocolVersion: 5,
      }),
      'utf8',
    );

    const mcpServer = createStudioMcpServer({
      homeDir,
      uiHtmlPath: BUILT_UI_HTML_PATH,
    });
    const client = new Client({ name: 'motion-contract-test', version: APP_VERSION }, {});
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
    cleanups.push(async () => {
      await client.close();
      await mcpServer.close();
    });

    return { client };
  }

  it('surfaces workspaceMotionProfile in get_project_state for css-only and native-motion workspaces', async () => {
    let activeProfile: WorkspaceMotionProfile = {
      workspacePath: '/Users/dev/acme-web',
      packageJsonFound: true,
      installedPackages: { 'tailwindcss-animate': '^1.0.7' },
      hasMotion: false,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: true,
      recommendedHandoffMode: 'css-only',
    };

    const { client } = await setupMcpWithStubDaemon((method, url) => {
      if (method === 'GET' && url === '/api/projects/acme') {
        return {
          json: {
            project: {
              id: 'acme',
              name: 'Acme Web',
              workspacePath: activeProfile.workspacePath,
              createdAt: '2026-12-29T00:00:00.000Z',
              updatedAt: '2026-12-29T00:00:00.000Z',
              artifacts: [],
            },
            designSystem: '',
            workspaceMotionProfile: activeProfile,
          },
        };
      }
      return { status: 404, json: { error: 'Not found' } };
    });

    const cssOnlyRes = await client.callTool({
      name: 'get_project_state',
      arguments: { projectId: 'acme' },
    });
    expect(cssOnlyRes.isError).toBeFalsy();
    const cssOnlyText = firstToolText(cssOnlyRes);
    expect(cssOnlyText).toContain('[WORKSPACE MOTION PROFILE — /Users/dev/acme-web]');
    expect(cssOnlyText).toContain('tailwindcss-animate@^1.0.7');
    expect(cssOnlyText).toContain('recommendedHandoffMode: css-only');
    expect(cssOnlyText).toContain('0 new dependencies');
    expect(cssOnlyRes.structuredContent).toMatchObject({
      workspaceMotionProfile: {
        workspacePath: '/Users/dev/acme-web',
        hasMotion: false,
        hasCssAnimationPlugin: true,
        recommendedHandoffMode: 'css-only',
      },
    });

    activeProfile = {
      workspacePath: '/Users/dev/acme-motion-app',
      packageJsonFound: true,
      installedPackages: { motion: '^12.4.0' },
      hasMotion: true,
      hasFramerMotion: false,
      hasGsap: false,
      hasPaperShaders: false,
      hasThree: false,
      hasCssAnimationPlugin: false,
      recommendedHandoffMode: 'native-motion',
    };

    const motionRes = await client.callTool({
      name: 'get_project_state',
      arguments: { projectId: 'acme' },
    });
    const motionText = firstToolText(motionRes);
    expect(motionText).toContain('motion@^12.4.0');
    expect(motionText).toContain('recommendedHandoffMode: native-motion');
    expect(motionRes.structuredContent).toMatchObject({
      workspaceMotionProfile: {
        hasMotion: true,
        recommendedHandoffMode: 'native-motion',
      },
    });
  });

  it('surfaces 3-layer tweakState & vendorLibs metadata in get_artifact while guaranteeing ZERO vendor script code leakage', async () => {
    const rawBridgeScript = buildAeCanvasBridgeScript();
    const fakeMotionUmd =
      '/*! MOTION_15_0_3_RAW_UMD_SECRET */ (function(g){g.Motion={animate:function(){},spring:function(){}};})(window);';
    const fakePaperShadersUmd =
      '/*! PAPER_SHADERS_0_0_84_RAW_GLSL_SECRET */ window.PaperShaders={mountMeshGradient:function(){}};';
    const fakeThreeUmd = '/*! THREE_0_160_0_RAW_WEBGL_SECRET */ window.THREE={Scene:function(){}};';

    const { client } = await setupMcpWithStubDaemon((method, url) => {
      if (method === 'GET' && url === '/api/projects/acme/artifacts/asset-library') {
        return {
          json: {
            meta: {
              id: 'asset-library',
              title: 'Asset Library Filter Prototype',
              kind: 'design',
              createdAt: '2026-12-29T00:00:00.000Z',
              updatedAt: '2026-12-29T02:00:00.000Z',
            },
            html: [
              '<!doctype html><html><head>',
              `<script data-ae-canvas-bridge="1">${rawBridgeScript}</script>`,
              `<script data-ae-lib="motion">${fakeMotionUmd}</script>`,
              '<script data-ae-lib="paper-shaders" src="./_vendor/paper-shaders.js"></script>',
              '<script data-ae-lib="three"></script>',
              '</head><body>',
              '<section data-ae-frame="library" data-title="Asset Library" data-width="1440">',
              '  <div data-dc-id="filter-bar" data-ae-enter>9 to 3 Filter</div>',
              '</section>',
              '<script>',
              '  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"duration":240,"radius":12}/*EDITMODE-END*/;',
              '  window.aeCanvas?.onReplay("library", () => window.aeCanvas.replayCss("#library"));',
              '</script>',
              '</body></html>',
            ].join('\n'),
            editModeDefaults: { duration: 240, radius: 12 },
            tweakState: {
              schemaVersion: 1,
              designDefaults: { duration: 200, radius: 12 },
              userOverrides: { duration: 240 },
              effectiveValues: { duration: 240, radius: 12 },
              updatedAt: '2026-12-29T02:00:00.000Z',
            },
            vendorLibs: [
              {
                id: 'motion',
                tier: 'bundled',
                version: '15.0.3',
                installed: true,
                approxBytes: 118_000,
                license: 'MIT',
                script: fakeMotionUmd,
              },
              {
                id: 'paper-shaders',
                tier: 'bundled',
                version: '0.0.84',
                installed: true,
                approxBytes: 145_000,
                license: 'Apache-2.0',
                source: fakePaperShadersUmd,
              },
              {
                id: 'three',
                tier: 'downloadable',
                version: '0.160.0',
                installed: false,
                approxBytes: 669_884,
                license: 'MIT',
                sha256: '170c6789f43217c96b3170f4b42fafe135de7f7cd48497a4218f9757ee1d49fa',
                code: fakeThreeUmd,
              },
            ],
            // Rogue top-level script fields that must never survive MCP sanitization:
            resolvedVendorScripts: {
              motion: fakeMotionUmd,
              'paper-shaders': fakePaperShadersUmd,
              three: fakeThreeUmd,
            },
            aeCanvasScript: rawBridgeScript,
            comments: [],
            locks: { frames: [], elements: [] },
          },
        };
      }
      return { status: 404, json: { error: 'Not found' } };
    });

    const res = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'acme', artifactId: 'asset-library' },
    });
    expect(res.isError).toBeFalsy();

    const text = firstToolText(res);
    const structuredJson = JSON.stringify(res.structuredContent);

    // 1. Surfaces 3-layer tweakState & preservation instructions
    expect(text).toContain('[3-LAYER EDITMODE TWEAKS — 2 param(s), 1 user override(s)]');
    expect(text).toContain('duration: userOverride=240 (designDefault=200)');
    expect(text).toContain('preserveEditModeTweaks defaults to true');

    // 2. Surfaces accurate vendorLibs status metadata (including Apache-2.0 & Tier 2 pending download)
    expect(text).toContain('motion@15.0.3 [tier=bundled, license=MIT');
    expect(text).toContain('paper-shaders@0.0.84 [tier=bundled, license=Apache-2.0');
    expect(text).toContain(
      'three@0.160.0 [tier=downloadable, license=MIT, ~654 KB]: NOT INSTALLED — awaiting user one-click download',
    );
    expect(res.structuredContent).toMatchObject({
      tweakState: {
        designDefaults: { duration: 200, radius: 12 },
        userOverrides: { duration: 240 },
        effectiveValues: { duration: 240, radius: 12 },
      },
      vendorLibs: [
        { id: 'motion', tier: 'bundled', installed: true, license: 'MIT' },
        { id: 'paper-shaders', tier: 'bundled', installed: true, license: 'Apache-2.0' },
        { id: 'three', tier: 'downloadable', installed: false, license: 'MIT' },
      ],
    });

    // 3. Preserves authored prototype script & empty declaration tags
    expect((res.structuredContent as { html: string }).html).toContain(
      'window.aeCanvas?.onReplay("library"',
    );

    // 4. Hard guarantee: ZERO vendor or bridge script strings leak into text or structuredContent
    for (const forbidden of [
      'MOTION_15_0_3_RAW_UMD_SECRET',
      'PAPER_SHADERS_0_0_84_RAW_GLSL_SECRET',
      'THREE_0_160_0_RAW_WEBGL_SECRET',
      '__aeBridgeVersion',
      '__aeWaitStaticReady',
      'mountMeshGradient:function',
      'resolvedVendorScripts',
      'aeCanvasScript',
    ]) {
      expect(text).not.toContain(forbidden);
      expect(structuredJson).not.toContain(forbidden);
    }
  });

  it('forwards preserveEditModeTweaks & explicitDesignDefaults on upsert_artifact and set/reset/reset-all on patch_artifact_editmode', async () => {
    const capturedRequests: Array<{
      method: string;
      url: string;
      body: Record<string, unknown> | null;
    }> = [];

    const { client } = await setupMcpWithStubDaemon((method, url, body) => {
      capturedRequests.push({ method, url, body });
      if (method === 'PUT' && url === '/api/projects/acme/artifacts/gallery') {
        return {
          json: {
            meta: {
              id: 'gallery',
              title: 'Gallery',
              kind: 'design',
              createdAt: '2026-12-29T00:00:00.000Z',
              updatedAt: '2026-12-29T03:00:00.000Z',
            },
            editModeDefaults: { duration: 240, radius: 12 },
            tweakState: {
              schemaVersion: 1,
              designDefaults: { duration: 200, radius: 12 },
              userOverrides: { duration: 240 },
              effectiveValues: { duration: 240, radius: 12 },
              updatedAt: '2026-12-29T03:00:00.000Z',
            },
          },
        };
      }
      if (method === 'PATCH' && url === '/api/projects/acme/artifacts/gallery/editmode') {
        const isReset = body?.op === 'reset';
        return {
          json: {
            merged: isReset ? { duration: 200, radius: 12 } : { duration: 240, radius: 12 },
            tweakState: {
              schemaVersion: 1,
              designDefaults: { duration: 200, radius: 12 },
              userOverrides: isReset ? {} : { duration: 240 },
              effectiveValues: isReset
                ? { duration: 200, radius: 12 }
                : { duration: 240, radius: 12 },
              updatedAt: '2026-12-29T03:05:00.000Z',
            },
            updatedAt: '2026-12-29T03:05:00.000Z',
          },
        };
      }
      return { status: 404, json: { error: 'Not found' } };
    });

    const upsertRes = await client.callTool({
      name: 'upsert_artifact',
      arguments: {
        projectId: 'acme',
        artifactId: 'gallery',
        title: 'Gallery',
        html: '<section data-ae-frame="main">Gallery</section>',
        preserveEditModeTweaks: true,
        explicitDesignDefaults: { duration: 200, radius: 12 },
      },
    });
    expect(upsertRes.isError).toBeFalsy();
    expect(firstToolText(upsertRes)).toContain(
      'preserved 1 user tweak override(s)',
    );
    expect(capturedRequests[0]?.body).toMatchObject({
      preserveEditModeTweaks: true,
      explicitDesignDefaults: { duration: 200, radius: 12 },
    });

    // 1. Legacy backward-compatible edits-only call
    const legacySet = await client.callTool({
      name: 'patch_artifact_editmode',
      arguments: {
        projectId: 'acme',
        artifactId: 'gallery',
        edits: { duration: 240 },
      },
    });
    expect(legacySet.isError).toBeFalsy();
    expect(capturedRequests[1]?.body).toEqual({ edits: { duration: 240 } });

    // 2. Explicit op: "set"
    const explicitSet = await client.callTool({
      name: 'patch_artifact_editmode',
      arguments: {
        projectId: 'acme',
        artifactId: 'gallery',
        op: 'set',
        edits: { duration: 240 },
      },
    });
    expect(explicitSet.isError).toBeFalsy();
    expect(capturedRequests[2]?.body).toEqual({ op: 'set', edits: { duration: 240 } });

    // 3. Per-key reset -> op: "reset", keys: ["duration"]
    const keyReset = await client.callTool({
      name: 'patch_artifact_editmode',
      arguments: {
        projectId: 'acme',
        artifactId: 'gallery',
        op: 'reset',
        keys: ['duration'],
      },
    });
    expect(keyReset.isError).toBeFalsy();
    expect(firstToolText(keyReset)).toContain(
      'Reset EDITMODE user override(s) [duration] to designDefaults',
    );
    expect(capturedRequests[3]?.body).toEqual({ op: 'reset', keys: ['duration'] });

    // 4. Global reset -> op: "reset-all" normalizes to { op: "reset" }
    const resetAll = await client.callTool({
      name: 'patch_artifact_editmode',
      arguments: {
        projectId: 'acme',
        artifactId: 'gallery',
        op: 'reset-all',
      },
    });
    expect(resetAll.isError).toBeFalsy();
    expect(firstToolText(resetAll)).toContain(
      'Reset all EDITMODE user overrides to designDefaults',
    );
    expect(capturedRequests[4]?.body).toEqual({ op: 'reset' });

    // 5. Validation error when op is "set" without edits
    const missingEdits = await client.callTool({
      name: 'patch_artifact_editmode',
      arguments: {
        projectId: 'acme',
        artifactId: 'gallery',
        op: 'set',
      },
    });
    expect(missingEdits.isError).toBe(true);
    expect(firstToolText(missingEdits)).toContain('requires an "edits" object');
  });

  it('teaches cause-and-effect craft, aeCanvas, 3-layer tweaks, and honest non-Motion handoff while keeping video creation on the dedicated workflow', async () => {
    const skillExpectations: ReadonlyArray<readonly [string, readonly RegExp[]]> = [
      [
        'frontend-prototype',
        [
          /aeCanvas/,
          /isStaticOutput/,
          /onReplay/,
          /data-ae-enter/,
          /data-ae-lib/,
          /Apache-2\.0/,
          /workspaceMotionProfile/,
          /0` new dependencies/,
        ],
      ],
      [
        'design-options',
        [/aeCanvas/, /onReplay/, /tweakState/, /workspaceMotionProfile/, /0` new dependencies/],
      ],
      [
        'design-orchestrator',
        [/workspaceMotionProfile/, /aeCanvas/, /tweakState/, /0` new packages|0` new dependencies/],
      ],
      [
        'design-system-extract',
        [/tokens\.motion|DesignSystemTokens\.motion/, /workspaceMotionProfile/, /aeCanvas/],
      ],
      [
        'design-comments',
        [/tweakState/, /aeCanvas/, /workspaceMotionProfile/, /0` new dependencies/],
      ],
    ];

    for (const [skill, patterns] of skillExpectations) {
      const content = await fs.readFile(
        path.resolve(__dirname, '../../skills', skill, 'SKILL.md'),
        'utf8',
      );
      for (const pattern of patterns) {
        expect(content, `${skill}/SKILL.md should match ${pattern}`).toMatch(pattern);
      }
      if (skill === 'design-orchestrator' || skill === 'design-comments') {
        expect(content).toContain('get_motion_artifact');
        expect(content).toContain('expectedRevision');
        expect(content).not.toMatch(/ffprobe|ffmpeg/i);
      } else {
        expect(content, `${skill}/SKILL.md must stay scoped to Design Artifact`).not.toMatch(
          /hyperframes|ffprobe|ffmpeg/i,
        );
      }
    }

    const rulesContent = await fs.readFile(
      path.resolve(__dirname, '../../rules/AGENTS.md'),
      'utf8',
    );
    expect(rulesContent).toContain('window.aeCanvas');
    expect(rulesContent).toContain('workspaceMotionProfile');
    expect(rulesContent).toContain('tweakState.userOverrides');
    expect(rulesContent).toContain('motion-video');
    expect(rulesContent).toContain('upsert_motion_artifact');
    expect(rulesContent).not.toMatch(/ffprobe|ffmpeg/i);
  });
});
