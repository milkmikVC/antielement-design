import fs from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_VERSION,
  getDaemonInfoPath,
  type AiHostId,
  type CommentItem,
  type MotionToolchainStatus,
  type ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { runStudioCli } from '../../bin/studio-cli.mjs';
import { createStudioMcpServer } from './server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILT_UI_HTML_PATH = path.resolve(__dirname, '../dist/studio-pane.html');

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

type MockRouteHandler = (
  req: RecordedRequest,
) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;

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

async function setupMockMotionMcp(options?: {
  clientHost?: AiHostId;
  onRequest?: MockRouteHandler;
}): Promise<{
  client: Client;
  homeDir: string;
  requests: RecordedRequest[];
  setHandler: (fn: MockRouteHandler) => void;
}> {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-motion-mcp-'));
  tempDirs.push(homeDir);

  const requests: RecordedRequest[] = [];
  let handler: MockRouteHandler =
    options?.onRequest ??
    (() => ({
      status: 200,
      body: { ok: true },
    }));

  const httpServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawText = Buffer.concat(chunks).toString('utf8');
    let parsedBody: unknown = undefined;
    if (rawText.length > 0) {
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        parsedBody = rawText;
      }
    }
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: req.headers,
      body: parsedBody,
    };
    requests.push(recorded);

    const outcome = await handler(recorded);
    res.statusCode = outcome.status ?? 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(outcome.body));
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
  await fs.writeFile(
    getDaemonInfoPath(homeDir),
    JSON.stringify({
      pid: process.pid,
      port,
      host: '127.0.0.1',
      startedAt: new Date().toISOString(),
      version: APP_VERSION,
      protocolVersion: 6,
      mode: 'standalone',
    }),
    'utf8',
  );

  const mcpServer = createStudioMcpServer({
    homeDir,
    uiHtmlPath: BUILT_UI_HTML_PATH,
    clientHost: options?.clientHost,
  });
  const client = new Client({ name: 'motion-test-host', version: APP_VERSION }, {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await mcpServer.close();
  });

  return {
    client,
    homeDir,
    requests,
    setHandler: (fn) => {
      handler = fn;
    },
  };
}

function getToolText(res: Awaited<ReturnType<Client['callTool']>>): string {
  const first = (res.content as Array<{ type: string; text?: string }>)[0];
  return first?.text ?? '';
}

describe('videoMotionTools — 7 Motion MCP tools & Daemon contract parity', () => {
  it('routes a generic get_artifact on a film to the revision-aware video tools', async () => {
    const { client, setHandler } = await setupMockMotionMcp();
    setHandler(() => ({
      status: 200,
      body: {
        meta: { id: 'film', kind: 'motion', title: 'Film' },
        html: '<!doctype html><html></html>',
        editModeDefaults: null,
        comments: [],
        locks: { frames: [], elements: [] },
      },
    }));
    const result = await client.callTool({
      name: 'get_artifact',
      arguments: { projectId: 'p1', artifactId: 'film' },
    });
    expect(getToolText(result)).toContain('get_motion_artifact');
    expect(getToolText(result)).toContain('expectedRevision');
    expect(getToolText(result)).not.toContain('manual style override');
    expect(result.structuredContent).toMatchObject({ meta: { kind: 'motion' } });
  });

  it('proxies get_motion_artifact, upsert_motion_artifact, and patch_motion_composition (structured + compositionSrc shorthand)', async () => {
    const { client, requests, setHandler } = await setupMockMotionMcp();

    // 1. get_motion_artifact
    setHandler(() => ({
      status: 200,
      body: {
        revision: 4,
        outline: [
          {
            compositionId: 'root',
            filePath: 'index.html',
            isRoot: true,
            width: 1920,
            height: 1080,
            fps: 30,
            durationSec: 18,
            trackCount: 2,
            clips: [
              {
                clipId: 'clip-1',
                hfId: 's1-title',
                compositionId: 'scene-01-hook',
                label: 'Hero Title',
                trackIndex: 0,
                startSec: 0.3,
                durationSec: 5.7,
                endSec: 6.0,
                editability: 'direct',
              },
              {
                clipId: 'clip-2',
                hfId: 's1-deco',
                compositionId: 'scene-01-hook',
                label: 'Shared Deco',
                trackIndex: 1,
                startSec: 0.2,
                durationSec: 5.8,
                endSec: 6.0,
                editability: 'splittable',
                animationsLeftBehind: ['#s1-title, #s1-deco'],
              },
            ],
          },
        ],
        brandOutdated: { outdated: true, outdatedRefs: ['brand-palette'] },
        motionLocks: {
          artifact: false,
          compositions: [],
          elements: ['scene-01-hook:brand-logo'],
          tracks: [0],
        },
        resolvedComments: [
          {
            commentId: 'cmt_live',
            status: 'resolved-live',
            effectiveGlobalTimeSec: 10.0,
            resolvedLabel: '标题《三秒筛出核心资产》',
            target: {
              compositionId: 'scene-01-hook',
              hfId: 's1-title',
              createdGlobalTimeSec: 8.0,
              localOffsetSec: 2.0,
              targetLabelSnapshot: '标题《三秒筛出核心资产》',
            },
          },
        ],
        activeRenderJob: null,
        lastSucceededRender: {
          jobId: 'job_1',
          projectId: 'p1',
          artifactId: 'launch-reel',
          revision: 3,
          format: 'mp4',
          quality: 'standard',
          fps: 30,
          width: 1920,
          height: 1080,
          status: 'completed',
          progressRatio: 1,
          outputRelPath: 'renders/launch-reel_rev3.mp4',
          createdAt: '2026-12-29T00:00:00.000Z',
          updatedAt: '2026-12-29T00:00:10.000Z',
        },
        releases: [
          {
            releaseId: 'v1-blue-brand',
            label: 'v1 Blue Brand',
            revision: 3,
            createdAt: '2026-12-29T00:01:00.000Z',
          },
        ],
        html: '<template>...</template>',
        files: { 'index.html': '<!doctype html>...' },
      },
    }));

    const getRes = await client.callTool({
      name: 'get_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        compositionId: 'scene-01-hook',
        includeHtml: true,
      },
    });
    expect(getRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'GET',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion?compositionId=scene-01-hook&includeHtml=true',
    });
    const getText = getToolText(getRes);
    expect(getText).toContain('rev=4');
    expect(getText).toContain('Level A direct=1, Level B splittable=1');
    expect(getText).toContain('animationsLeftBehind');
    expect(getText).toContain('elements=[scene-01-hook:brand-logo]');
    expect(getText).toContain('[00:10.0] (drifted +2.0s from 00:08.0) [resolved-live]');

    // 2. upsert_motion_artifact
    setHandler(() => ({
      status: 200,
      body: {
        revision: 5,
        meta: { id: 'launch-reel', kind: 'motion', title: 'Launch Reel' },
      },
    }));

    const upsertRes = await client.callTool({
      name: 'upsert_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        title: 'Launch Reel',
        width: 1920,
        height: 1080,
        fps: 30,
        aspectPreset: '16:9',
        files: {
          'index.html': '<!doctype html><html><body><div data-composition-id="root"></div></body></html>',
          'compositions/scene-01-hook.html': '<template><div data-composition-id="scene-01-hook"></div></template>',
        },
        refs: [{ artifactId: 'core-palette', kind: 'palette', alias: 'brand' }],
        expectedRevision: 4,
      },
    });
    expect(upsertRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion',
      body: {
        title: 'Launch Reel',
        width: 1920,
        height: 1080,
        fps: 30,
        aspectPreset: '16:9',
        expectedRevision: 4,
        refs: [{ artifactId: 'core-palette', kind: 'palette', alias: 'brand' }],
      },
    });

    // 3. patch_motion_composition (both structured ops AND compositionSrc shorthand)
    setHandler(() => ({
      status: 200,
      body: { revision: 6 },
    }));

    const patchRes = await client.callTool({
      name: 'patch_motion_composition',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        expectedRevision: 5,
        patches: [
          {
            op: 'set-text',
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            text: '三秒定位核心资产',
          },
          {
            op: 'set-timing',
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            startSec: 0.7,
            durationSec: 5.3,
            splitSharedTween: true,
          },
        ],
        compositionSrc: {
          path: 'compositions/scene-02-demo.html',
          html: '<template><div data-composition-id="scene-02-demo"></div></template>',
        },
      },
    });
    expect(patchRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'PATCH',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion',
      body: {
        expectedRevision: 5,
        author: 'agent',
        patches: [
          {
            op: 'set-text',
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            text: '三秒定位核心资产',
          },
          {
            op: 'set-timing',
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            startSec: 0.7,
            durationSec: 5.3,
            splitSharedTween: true,
          },
          {
            op: 'replace-composition-file',
            filePath: 'compositions/scene-02-demo.html',
            html: '<template><div data-composition-id="scene-02-demo"></div></template>',
          },
        ],
      },
    });

    // Missing expectedRevision on patch_motion_composition must be rejected at schema validation
    const missingRevPatch = await client.callTool({
      name: 'patch_motion_composition',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        patches: [
          { op: 'set-text', compositionId: 'scene-01-hook', hfId: 's1-title', text: 'No rev' },
        ],
      },
    });
    expect(missingRevPatch.isError).toBe(true);
    expect(getToolText(missingRevPatch)).toContain('expectedRevision');

    // Empty patch call must be rejected cleanly
    const emptyPatch = await client.callTool({
      name: 'patch_motion_composition',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        expectedRevision: 6,
      },
    });
    expect(emptyPatch.isError).toBe(true);
    expect(getToolText(emptyPatch)).toContain('requires at least one patch');
  });

  it('proxies inspect_motion_artifact, manage_motion_media, render_motion_artifact, and motion_doctor', async () => {
    const { client, homeDir, requests, setHandler } = await setupMockMotionMcp();

    // 4. inspect_motion_artifact (supports both at/samples from SKILL.md and timestamps/sampleCount)
    setHandler(() => ({
      status: 200,
      body: {
        ok: true,
        revision: 6,
        issues: [],
        editabilitySummary: { directCount: 8, splittableCount: 0, scriptBoundCount: 1 },
        visualSweep: { sampledTimesSec: [2.4, 8.2], overflowDetections: [] },
      },
    }));

    const inspectRes = await client.callTool({
      name: 'inspect_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        visualSweep: true,
        at: [2.4, 8.2],
        samples: 4,
      },
    });
    expect(inspectRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion/inspect',
      body: {
        visualSweep: true,
        sampleCount: 4,
        timestamps: [2.4, 8.2],
      },
    });
    expect(getToolText(inspectRes)).toContain('Level A=8, Level B=0, Level C=1');

    // 5. manage_motion_media: validate local sourcePath, preview_brand_sync normalization, captions file read, pin_release
    setHandler(() => ({
      status: 200,
      body: { assetRelPath: 'assets/media/demo-7f3a9c.mp4', revision: 7 },
    }));

    const relativeRejected = await client.callTool({
      name: 'manage_motion_media',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        action: 'import',
        sourcePath: '../relative/demo.mp4',
      },
    });
    expect(relativeRejected.isError).toBe(true);
    expect(getToolText(relativeRejected)).toContain('must be an absolute local file path');

    const remoteRejected = await client.callTool({
      name: 'manage_motion_media',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        action: 'import',
        sourcePath: 'https://example.com/demo.mp4',
      },
    });
    expect(remoteRejected.isError).toBe(true);
    expect(getToolText(remoteRejected)).toContain('Remote URLs are not permitted');

    const absMediaPath = path.join(homeDir, 'screen-demo.mp4');
    const importRes = await client.callTool({
      name: 'manage_motion_media',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        action: 'import',
        sourcePath: absMediaPath,
        mediaKind: 'video',
        insertTrack: true,
        expectedRevision: 6,
      },
    });
    expect(importRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion/media',
      body: {
        action: 'import',
        sourcePath: absMediaPath,
        mediaKind: 'video',
        insertTrack: true,
        expectedRevision: 6,
      },
    });

    // Captions from local .vtt file
    const vttPath = path.join(homeDir, 'narration.vtt');
    await fs.writeFile(vttPath, 'WEBVTT\n\n00:00.000 --> 00:02.500\n三秒筛出核心资产\n', 'utf8');
    const captionsRes = await client.callTool({
      name: 'manage_motion_media',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        action: 'import_captions',
        sourcePath: vttPath,
      },
    });
    expect(captionsRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion/media',
      body: {
        action: 'import_captions',
        format: 'vtt',
        content: expect.stringContaining('三秒筛出核心资产'),
      },
    });

    // preview_brand_sync alias from SKILL.md -> { action: 'sync_brand_assets', previewOnly: true }
    const previewSyncRes = await client.callTool({
      name: 'manage_motion_media',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        action: 'preview_brand_sync',
      },
    });
    expect(previewSyncRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion/media',
      body: {
        action: 'sync_brand_assets',
        previewOnly: true,
      },
    });

    // 6. render_motion_artifact
    setHandler(() => ({
      status: 200,
      body: {
        job: {
          jobId: 'render_42',
          status: 'queued',
          format: 'mov-prores4444',
          quality: 'high',
          fps: 60,
        },
      },
    }));

    const renderRes = await client.callTool({
      name: 'render_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        format: 'mov-prores4444',
        quality: 'high',
        fps: 60,
        audioCodec: 'pcm_s24le',
        pinReleaseOnComplete: true,
        releaseLabel: 'v2 Final Broadcast',
      },
    });
    expect(renderRes.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/launch-reel/video-motion/renders',
      body: {
        action: 'start',
        format: 'mov-prores4444',
        quality: 'high',
        fps: 60,
        audioCodec: 'pcm_s24le',
        pinReleaseOnComplete: true,
        releaseLabel: 'v2 Final Broadcast',
      },
    });

    // 7. motion_doctor (GET /api/video-motion/doctor and POST /api/video-motion/toolchain/install)
    const mockToolchain: MotionToolchainStatus = {
      tierAReady: true,
      tierBReady: false,
      state: 'not-installed',
      toolchainsDir: path.join(homeDir, 'toolchains/motion'),
      ffmpeg: { installed: false },
      ffprobe: { installed: false },
      headlessBrowser: { installed: false },
      checkedAt: '2026-12-29T00:00:00.000Z',
    };
    setHandler((req) => ({
      status: 200,
      body:
        req.url === '/api/video-motion/toolchain/install'
          ? { ...mockToolchain, tierBReady: true, state: 'ready' }
          : mockToolchain,
    }));

    const doctorCheck = await client.callTool({
      name: 'motion_doctor',
      arguments: {},
    });
    expect(doctorCheck.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'GET',
      url: '/api/video-motion/doctor',
    });
    expect(getToolText(doctorCheck)).toContain('Tier A=ready, Tier B=not-ready');

    const doctorInstall = await client.callTool({
      name: 'motion_doctor',
      arguments: { install: true },
    });
    expect(doctorInstall.isError).toBeFalsy();
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/video-motion/toolchain/install',
      body: { install: true },
    });
    expect(getToolText(doctorInstall)).toContain('Tier B=ready');
  });

  it('formats 423 Locked, 409 VERSION_CONFLICT / SHARED_TWEEN_SPLIT_REQUIRED, and 428 RUNTIME_NOT_INSTALLED into actionable guidance', async () => {
    const { client, setHandler } = await setupMockMotionMcp();

    // 423 Locked
    setHandler(() => ({
      status: 423,
      body: {
        error: 'Element "scene-01-hook:brand-logo" is locked.',
        code: 'LOCKED',
        lockedTarget: 'scene-01-hook:brand-logo',
      },
    }));
    const lockedRes = await client.callTool({
      name: 'patch_motion_composition',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        expectedRevision: 4,
        patches: [
          { op: 'set-text', compositionId: 'scene-01-hook', hfId: 'brand-logo', text: 'New' },
        ],
      },
    });
    expect(lockedRes.isError).toBe(true);
    expect(getToolText(lockedRes)).toContain('[423 LOCKED]');
    expect(getToolText(lockedRes)).toContain('unlock the item in vibit Desktop');
    expect(lockedRes.structuredContent).toMatchObject({
      statusCode: 423,
      code: 'LOCKED',
      lockedTarget: 'scene-01-hook:brand-logo',
    });

    // 409 REVISION_REQUIRED (Agent omitted expectedRevision on an existing Motion artifact)
    setHandler(() => ({
      status: 409,
      body: {
        error: 'Motion artifact "launch-reel" already exists at revision 2. Agent updates must include expectedRevision.',
        code: 'REVISION_REQUIRED',
        currentRevision: 2,
        recentUserPatches: [
          {
            revision: 2,
            at: '2026-12-29T18:00:00.000Z',
            author: 'user',
            op: 'set-text',
            summary: 'Updated s1-title to Human Title',
          },
        ],
      },
    }));
    const revRequiredRes = await client.callTool({
      name: 'upsert_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        files: { 'index.html': '<div></div>' },
      },
    });
    expect(revRequiredRes.isError).toBe(true);
    expect(getToolText(revRequiredRes)).toContain('[409 REVISION_REQUIRED]');
    expect(getToolText(revRequiredRes)).toContain('currentRevision=2');
    expect(getToolText(revRequiredRes)).toContain('get_motion_artifact');
    expect(getToolText(revRequiredRes)).toContain('recentUserPatches');
    expect(getToolText(revRequiredRes)).toContain('expectedRevision: 2');
    expect(revRequiredRes.structuredContent).toMatchObject({
      statusCode: 409,
      code: 'REVISION_REQUIRED',
      currentRevision: 2,
    });

    // 409 VERSION_CONFLICT
    setHandler(() => ({
      status: 409,
      body: {
        error: 'Expected revision 4, but artifact is at revision 6.',
        code: 'VERSION_CONFLICT',
        currentRevision: 6,
        recentUserPatches: ['set-text on scene-01-hook:s1-title'],
      },
    }));
    const conflictRes = await client.callTool({
      name: 'upsert_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        expectedRevision: 4,
        files: { 'index.html': '<div></div>' },
      },
    });
    expect(conflictRes.isError).toBe(true);
    expect(getToolText(conflictRes)).toContain('[409 VERSION_CONFLICT]');
    expect(getToolText(conflictRes)).toContain('currentRevision=6');
    expect(getToolText(conflictRes)).toContain('get_motion_artifact');

    // 409 SHARED_TWEEN_SPLIT_REQUIRED
    setHandler(() => ({
      status: 409,
      body: {
        error: 'Shared multi-selector tween must be split before retiming.',
        code: 'SHARED_TWEEN_SPLIT_REQUIRED',
        animationsLeftBehind: ['#s1-title, #s1-deco'],
      },
    }));
    const splitReqRes = await client.callTool({
      name: 'patch_motion_composition',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        expectedRevision: 4,
        patches: [{ op: 'set-timing', compositionId: 'scene-01-hook', hfId: 's1-title', startSec: 1.2 }],
      },
    });
    expect(splitReqRes.isError).toBe(true);
    expect(getToolText(splitReqRes)).toContain('[409 SHARED_TWEEN_SPLIT_REQUIRED]');
    expect(getToolText(splitReqRes)).toContain('splitSharedTween: true');

    // 428 RUNTIME_NOT_INSTALLED
    setHandler(() => ({
      status: 428,
      body: {
        error: 'Motion render runtime not installed',
        code: 'RUNTIME_NOT_INSTALLED',
        toolchainStatus: { tierAReady: true, tierBReady: false, state: 'not-installed' },
      },
    }));
    const runtimeRes = await client.callTool({
      name: 'render_motion_artifact',
      arguments: {
        projectId: 'p1',
        artifactId: 'launch-reel',
        format: 'mp4',
      },
    });
    expect(runtimeRes.isError).toBe(true);
    expect(getToolText(runtimeRes)).toContain('[428 RUNTIME_NOT_INSTALLED]');
    expect(getToolText(runtimeRes)).toContain('Install');
    expect(getToolText(runtimeRes)).toContain('motion_doctor({ install: true })');
    expect(runtimeRes.structuredContent).toMatchObject({
      statusCode: 428,
      code: 'RUNTIME_NOT_INSTALLED',
    });
  });

  it('enriches and formats 3-state spatiotemporal comments across list_comments, get_active_artifact, and open_artifact with AGY / vs Codex $ prefixes', async () => {
    const rawComments: CommentItem[] = [
      {
        id: 'cmt_live',
        artifactId: 'launch-reel',
        status: 'open',
        body: '延后标题入场 0.4 秒',
        createdAt: '2026-12-29T01:00:00.000Z',
        updatedAt: '2026-12-29T01:00:00.000Z',
        anchor: {
          kind: 'motion',
          xRatio: 0.4,
          yRatio: 0.3,
          motion: {
            compositionId: 'scene-01-hook',
            hfId: 's1-title',
            createdGlobalTimeSec: 8.0,
            localOffsetSec: 2.0,
            targetLabelSnapshot: '标题《三秒筛出核心资产》',
          },
        },
      },
      {
        id: 'cmt_missing',
        artifactId: 'launch-reel',
        status: 'open',
        body: '放大角标字号',
        createdAt: '2026-12-29T01:01:00.000Z',
        updatedAt: '2026-12-29T01:01:00.000Z',
        anchor: {
          kind: 'motion',
          xRatio: 0.8,
          yRatio: 0.15,
          motion: {
            compositionId: 'scene-01-hook',
            hfId: 's1-deleted-pill',
            createdGlobalTimeSec: 4.5,
            localOffsetSec: 0.5,
            targetLabelSnapshot: 'NEW 角标',
          },
        },
      },
      {
        id: 'cmt_orphaned',
        artifactId: 'launch-reel',
        status: 'open',
        body: '缩短该镜头停顿',
        createdAt: '2026-12-29T01:02:00.000Z',
        updatedAt: '2026-12-29T01:02:00.000Z',
        anchor: {
          kind: 'motion',
          xRatio: 0.5,
          yRatio: 0.5,
          motion: {
            compositionId: 'scene-03-removed',
            hfId: 's3-card',
            createdGlobalTimeSec: 16.2,
            localOffsetSec: 1.2,
            targetLabelSnapshot: '旧对比卡',
          },
        },
      },
    ];

    const resolvedComments: ResolvedMotionCommentAnchor[] = [
      {
        commentId: 'cmt_live',
        status: 'resolved-live',
        effectiveGlobalTimeSec: 10.0,
        currentClipStartSec: 8.0,
        resolvedLabel: '标题《三秒筛出核心资产》',
        target: rawComments[0]!.anchor.motion!,
      },
      {
        commentId: 'cmt_missing',
        status: 'element-missing',
        effectiveGlobalTimeSec: 6.5,
        currentClipStartSec: 6.0,
        resolvedLabel: 'NEW 角标',
        target: rawComments[1]!.anchor.motion!,
      },
      {
        commentId: 'cmt_orphaned',
        status: 'scene-orphaned',
        effectiveGlobalTimeSec: 16.2,
        resolvedLabel: '旧对比卡',
        target: rawComments[2]!.anchor.motion!,
      },
    ];

    const routeHandler: MockRouteHandler = (req) => {
      if (req.url === '/api/studio/context') {
        return {
          body: {
            context: {
              view: 'canvas',
              projectId: 'p1',
              artifactId: 'launch-reel',
              frameId: null,
              updatedAt: '2026-12-29T01:05:00.000Z',
            },
          },
        };
      }
      if (req.url === '/api/projects') {
        return {
          body: {
            projects: [
              {
                id: 'p1',
                name: 'Motion Project',
                createdAt: '2026-12-29T00:00:00.000Z',
                updatedAt: '2026-12-29T01:05:00.000Z',
                artifacts: [
                  {
                    id: 'launch-reel',
                    title: 'Launch Reel',
                    kind: 'motion',
                    createdAt: '2026-12-29T00:00:00.000Z',
                    updatedAt: '2026-12-29T01:05:00.000Z',
                  },
                ],
              },
            ],
          },
        };
      }
      if (req.url.startsWith('/api/projects/p1/artifacts/launch-reel/comments')) {
        return { body: { comments: rawComments } };
      }
      if (req.url.startsWith('/api/projects/p1/artifacts/launch-reel/video-motion')) {
        return { body: { revision: 3, outline: [], resolvedComments } };
      }
      if (req.url === '/api/studio/open') {
        return {
          body: {
            opened: true,
            alreadyActive: false,
            connectedClients: 1,
            projectId: 'p1',
            artifactId: 'launch-reel',
            artifactTitle: 'Launch Reel',
          },
        };
      }
      return { status: 404, body: { error: 'Not found' } };
    };

    // Antigravity host -> /design-comments
    const agy = await setupMockMotionMcp({ clientHost: 'antigravity', onRequest: routeHandler });
    const agyComments = await agy.client.callTool({
      name: 'list_comments',
      arguments: { projectId: 'p1', artifactId: 'launch-reel', status: 'open' },
    });
    const agyCommentsText = getToolText(agyComments);
    expect(agyCommentsText).toContain('resolve via /design-comments');
    expect(agyCommentsText).toContain(
      '[00:10.0] (drifted +2.0s from 00:08.0) [resolved-live] compositionId="scene-01-hook" hfId="s1-title" localOffset=2s target="标题《三秒筛出核心资产》"',
    );
    expect(agyCommentsText).toContain(
      '[00:06.5] (drifted +2.0s from 00:04.5) [element-missing] compositionId="scene-01-hook" hfId="s1-deleted-pill" localOffset=0.5s target="NEW 角标"',
    );
    expect(agyCommentsText).toContain(
      '[00:16.2] [scene-orphaned] compositionId="scene-03-removed" hfId="s3-card" localOffset=1.2s target="旧对比卡"',
    );

    const agyOpen = await agy.client.callTool({
      name: 'open_artifact',
      arguments: { projectId: 'p1', artifactId: 'launch-reel' },
    });
    expect(getToolText(agyOpen)).toContain('resolve via /design-comments');
    expect(getToolText(agyOpen)).toContain('[element-missing]');

    // Codex host -> $design-comments
    const codex = await setupMockMotionMcp({ clientHost: 'codex', onRequest: routeHandler });
    const codexActive = await codex.client.callTool({
      name: 'get_active_artifact',
      arguments: {},
    });
    const codexActiveText = getToolText(codexActive);
    expect(codexActiveText).toContain('kind=motion');
    expect(codexActiveText).toContain('resolve via $design-comments');
    expect(codexActiveText).toContain('[resolved-live]');
    expect(codexActiveText).toContain('[element-missing]');
    expect(codexActiveText).toContain('[scene-orphaned]');
  });
});

describe('studio-cli.mjs — 7 motion-* subcommands', () => {
  it('dispatches motion-get, motion-upsert, motion-patch, motion-inspect, motion-media, motion-render, and motion-doctor', async () => {
    const { homeDir, requests, setHandler } = await setupMockMotionMcp();
    const cliOpts = { env: { VIBIT_HOME: homeDir }, log: () => {} };

    await runStudioCli(
      ['motion-get', '--project', 'p1', '--artifact', 'a1', '--composition', 'root', '--include-html'],
      cliOpts,
    );
    expect(requests.at(-1)).toMatchObject({
      method: 'GET',
      url: '/api/projects/p1/artifacts/a1/video-motion?compositionId=root&includeHtml=true',
    });

    await runStudioCli(
      [
        'motion-upsert',
        '--project',
        'p1',
        '--artifact',
        'a1',
        '--title',
        'CLI Video',
        '--width',
        '1920',
        '--height',
        '1080',
        '--fps',
        '30',
        '--files',
        JSON.stringify({ 'index.html': '<div>root</div>' }),
        '--expected-revision',
        '1',
      ],
      cliOpts,
    );
    expect(requests.at(-1)).toMatchObject({
      method: 'PUT',
      url: '/api/projects/p1/artifacts/a1/video-motion',
      body: {
        title: 'CLI Video',
        width: 1920,
        height: 1080,
        fps: 30,
        expectedRevision: 1,
        files: { 'index.html': '<div>root</div>' },
      },
    });

    await runStudioCli(
      [
        'motion-patch',
        '--project',
        'p1',
        '--artifact',
        'a1',
        '--composition-path',
        'compositions/scene-01.html',
        '--html',
        '<template><div data-composition-id="scene-01"></div></template>',
        '--expected-revision',
        '2',
      ],
      cliOpts,
    );
    expect(requests.at(-1)).toMatchObject({
      method: 'PATCH',
      url: '/api/projects/p1/artifacts/a1/video-motion',
      body: {
        expectedRevision: 2,
        author: 'agent',
        patches: [
          {
            op: 'replace-composition-file',
            filePath: 'compositions/scene-01.html',
            html: '<template><div data-composition-id="scene-01"></div></template>',
          },
        ],
      },
    });

    await runStudioCli(
      [
        'motion-inspect',
        '--project',
        'p1',
        '--artifact',
        'a1',
        '--visual-sweep',
        '--timestamps',
        '1.5,4.2,9.0',
      ],
      cliOpts,
    );
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/a1/video-motion/inspect',
      body: { visualSweep: true, timestamps: [1.5, 4.2, 9] },
    });

    await runStudioCli(
      ['motion-media', '--project', 'p1', '--artifact', 'a1', '--action', 'preview_brand_sync'],
      cliOpts,
    );
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/a1/video-motion/media',
      body: { action: 'sync_brand_assets', previewOnly: true },
    });

    await runStudioCli(
      [
        'motion-render',
        '--project',
        'p1',
        '--artifact',
        'a1',
        '--format',
        'webm-alpha',
        '--quality',
        'high',
        '--pin-release',
        '--release-label',
        'v1-alpha',
      ],
      cliOpts,
    );
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/projects/p1/artifacts/a1/video-motion/renders',
      body: {
        action: 'start',
        format: 'webm-alpha',
        quality: 'high',
        pinReleaseOnComplete: true,
        releaseLabel: 'v1-alpha',
      },
    });

    await runStudioCli(['motion-doctor'], cliOpts);
    expect(requests.at(-1)).toMatchObject({ method: 'GET', url: '/api/video-motion/doctor' });

    await runStudioCli(['motion-doctor', '--install'], cliOpts);
    expect(requests.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/video-motion/toolchain/install',
    });

    setHandler(() => ({
      status: 428,
      body: { error: 'Runtime missing', code: 'RUNTIME_NOT_INSTALLED' },
    }));
    await expect(
      runStudioCli(['motion-render', '--project', 'p1', '--artifact', 'a1'], cliOpts),
    ).rejects.toThrow(/428 RUNTIME_NOT_INSTALLED/);
  });
});

describe('Motion skill & plugin rules incremental routing parity', () => {
  it('keeps 100% tool-name and routing parity across motion-video, design-orchestrator, design-comments, and plugin/rules/AGENTS.md', async () => {
    const pluginRoot = path.resolve(__dirname, '../..');
    const [motionSkill, orchestratorSkill, commentsSkill, pluginAgents] = await Promise.all([
      fs.readFile(path.join(pluginRoot, 'skills/motion-video/SKILL.md'), 'utf8'),
      fs.readFile(path.join(pluginRoot, 'skills/design-orchestrator/SKILL.md'), 'utf8'),
      fs.readFile(path.join(pluginRoot, 'skills/design-comments/SKILL.md'), 'utf8'),
      fs.readFile(path.join(pluginRoot, 'rules/AGENTS.md'), 'utf8'),
    ]);

    const expectedTools = [
      'get_motion_artifact',
      'upsert_motion_artifact',
      'patch_motion_composition',
      'inspect_motion_artifact',
      'manage_motion_media',
      'render_motion_artifact',
      'motion_doctor',
    ];

    for (const toolName of expectedTools) {
      expect(motionSkill).toContain(toolName);
      expect(orchestratorSkill).toContain(toolName);
      expect(pluginAgents).toContain(toolName);
    }

    expect(orchestratorSkill).toContain('让观众在 30 秒内看懂');
    expect(orchestratorSkill).toContain('motion-video');
    expect(pluginAgents).toContain('让观众在 30 秒内看懂');
    expect(pluginAgents).toContain('motion-video');

    for (const status of ['resolved-live', 'element-missing', 'scene-orphaned']) {
      expect(commentsSkill).toContain(status);
      expect(pluginAgents).toContain(status);
    }
    expect(commentsSkill).toContain('/design-comments');
    expect(commentsSkill).toContain('$design-comments');
  });
});
