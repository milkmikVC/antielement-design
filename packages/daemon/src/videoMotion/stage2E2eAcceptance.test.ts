import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { lintProject } from '@hyperframes/lint';
import {
  APP_VERSION,
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  type CommentItem,
  type ImportArtifactResult,
  type MotionToolchainStatus,
  type ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import {
  discoverSystemBrowserCandidates,
  discoverSystemCliCandidates,
} from '../../../motion-engine/src/toolchainProbe.js';
import { verifyWebmAlphaPixels } from '../../../motion-engine/src/webmAlphaVerifier.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioMcpServer } from '../../../../plugin/mcp-server/src/server.js';
import {
  REQUIRED_PRODUCER_COMPANIONS,
  sumDirectoryStats,
} from '../../../../scripts/materialize-motion-engine.mjs';
import { startDaemon, type DaemonInstance } from '../server.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');
const BUILT_UI_HTML_PATH = path.join(REPO_ROOT, 'plugin/mcp-server/dist/studio-pane.html');
const mcpPkgRequire = createRequire(path.join(REPO_ROOT, 'plugin/mcp-server/package.json'));

interface McpTestClientLike {
  connect(transport: unknown): Promise<void>;
  close(): Promise<void>;
  callTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<{ isError?: boolean; content?: unknown; structuredContent?: unknown }>;
}

async function createLinkedMcpClient(
  mcpServer: ReturnType<typeof createStudioMcpServer>,
  name: string,
): Promise<McpTestClientLike> {
  const clientModUrl = pathToFileURL(
    mcpPkgRequire.resolve('@modelcontextprotocol/sdk/client/index.js'),
  ).href;
  const inMemModUrl = pathToFileURL(
    mcpPkgRequire.resolve('@modelcontextprotocol/sdk/inMemory.js'),
  ).href;
  const { Client } = (await import(clientModUrl)) as {
    Client: new (
      info: { name: string; version: string },
      opts: Record<string, unknown>,
    ) => McpTestClientLike;
  };
  const { InMemoryTransport } = (await import(inMemModUrl)) as {
    InMemoryTransport: { createLinkedPair(): [unknown, unknown] };
  };
  const client = new Client({ name, version: APP_VERSION }, {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport as Parameters<typeof mcpServer.connect>[0]);
  await client.connect(clientTransport);
  return client;
}

const localFfmpeg = discoverSystemCliCandidates('ffmpeg')[0];
const localFfprobe = discoverSystemCliCandidates('ffprobe')[0];
const localChrome = discoverSystemBrowserCandidates()[0];

function resolveElectronBinary(): string | null {
  try {
    const req = createRequire(path.join(REPO_ROOT, 'apps/desktop/package.json'));
    const electronPath = req('electron') as unknown;
    if (typeof electronPath === 'string' && fsSync.existsSync(electronPath)) {
      return electronPath;
    }
  } catch {
    // Electron binary unavailable
  }
  return null;
}

const localElectron = resolveElectronBinary();

interface LiveIntegratedStack {
  homeDir: string;
  daemon: DaemonInstance;
  baseUrl: string;
  token: string;
  mcpClient: McpTestClientLike;
  apiJson: <T = Record<string, unknown>>(
    method: string,
    pathname: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) => Promise<{ status: number; data: T }>;
  callMcpTool: <T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ isError: boolean; text: string; structured: T }>;
  cleanup: () => Promise<void>;
}

async function startLiveIntegratedStack(): Promise<LiveIntegratedStack> {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-stage2-e2e-'));
  // Start REAL Daemon with NO mock driver — binds directly to @antielement/motion-engine!
  const daemon = await startDaemon({
    port: 0,
    host: '127.0.0.1',
    homeDir,
  });

  const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
  const token = daemon.info.sessionToken ?? '';

  const mcpServer = createStudioMcpServer({
    homeDir,
    uiHtmlPath: BUILT_UI_HTML_PATH,
    clientHost: 'antigravity',
  });
  const mcpClient = await createLinkedMcpClient(mcpServer, 'stage2-e2e-host');

  const apiJson = async <T = Record<string, unknown>>(
    method: string,
    pathname: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; data: T }> => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        'X-Antielement-Token': token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(extraHeaders ?? {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as T;
    return { status: res.status, data };
  };

  const callMcpTool = async <T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; text: string; structured: T }> => {
    const result = await mcpClient.callTool({ name, arguments: args });
    const contentArr = Array.isArray(result.content) ? result.content : [];
    const text = contentArr
      .map((item) =>
        item && typeof item === 'object' && 'text' in item
          ? String((item as { text: unknown }).text)
          : '',
      )
      .join('\n');
    return {
      isError: Boolean(result.isError),
      text,
      structured: (result.structuredContent ?? {}) as T,
    };
  };

  return {
    homeDir,
    daemon,
    baseUrl,
    token,
    mcpClient,
    apiJson,
    callMcpTool,
    cleanup: async () => {
      await mcpClient.close().catch(() => {});
      await mcpServer.close().catch(() => {});
      await daemon.close().catch(() => {});
      await fs.rm(homeDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

async function synthesizeShortAvFixtures(
  dir: string,
  ffmpegPath: string,
): Promise<{ mp4Path: string; wavPath: string }> {
  await fs.mkdir(dir, { recursive: true });
  const mp4Path = path.join(dir, 'product-demo.mp4');
  const wavPath = path.join(dir, 'voiceover.wav');

  await execFileAsync(ffmpegPath, [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x1e3a8a:s=640x360:r=15:d=1.2',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=1.2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    '-shortest',
    mp4Path,
  ]);

  await execFileAsync(ffmpegPath, [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=660:sample_rate=48000:duration=1.2',
    '-c:a',
    'pcm_s16le',
    wavPath,
  ]);

  return { mp4Path, wavPath };
}

function buildBrandPalettePayload(accentHex: string, revision: number): Record<string, unknown> {
  const lightTheme = {
    background: '#ffffff',
    surface: '#f4f7fb',
    foreground: '#12171f',
    muted: '#5f6e85',
    accent: accentHex,
    border: '#d0dae7',
    success: '#15803d',
    warning: '#b45309',
    danger: '#dc2626',
  };
  return {
    schemaVersion: 1,
    revision,
    ramps: [],
    semantic: {
      light: lightTheme,
      dark: { ...lightTheme, background: '#12171f', foreground: '#f4f7fb' },
    },
  };
}

async function runCleanPackagedElectronWorker(params: {
  electronBin: string;
  workerEntry: string;
  requestFile: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // Keep child.stdin pipe open while rendering so motionWorkerEntry's stdin-EOF lifeline sees parent alive!
    const child = spawn(
      params.electronBin,
      [params.workerEntry, '--request-file', params.requestFile],
      {
        cwd: params.cwd,
        env: params.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        child.stdin?.end();
      } catch {
        // Ignore broken pipe on exit
      }
      resolve({ code, stdout, stderr });
    });
  });
}

function buildThreeSceneProjectFiles(params?: {
  videoRelPath?: string;
  audioRelPath?: string;
}): Record<string, string> {
  const mediaTags =
    params?.videoRelPath && params?.audioRelPath
      ? `
      <video id="demo-vid" src="${params.videoRelPath}" muted playsinline data-start="1.0" data-duration="1.2" data-track-index="1"></video>
      <audio id="demo-vid-aud" src="${params.videoRelPath}" data-start="1.0" data-duration="1.2" data-track-index="2" data-volume="0.8"></audio>
      <audio id="vo-main" src="${params.audioRelPath}" data-start="0.0" data-duration="1.2" data-track-index="3" data-volume="1"></audio>`
      : '';

  return {
    'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Three-Scene Product Launch</title>
    <link rel="stylesheet" href="assets/brand/brand-tokens.css" />
    <style>
      html, body { margin: 0; padding: 0; background: #0b1020; color: #f8fafc; font-family: system-ui, sans-serif; }
      [data-composition-id="root"] { position: relative; width: 640px; height: 360px; overflow: hidden; background: var(--ae-palette-primary, #2563eb); }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="root" data-start="0" data-duration="3.0" data-width="640" data-height="360">
      <div id="mount-s1" data-composition-id="scene-01-intro" data-composition-src="compositions/scene-01-intro.html" data-start="0" data-duration="1.0" data-track-index="0" data-width="640" data-height="360"></div>
      <div id="mount-s2" data-composition-id="scene-02-demo" data-composition-src="compositions/scene-02-demo.html" data-start="1.0" data-duration="1.0" data-track-index="0" data-width="640" data-height="360"></div>
      <div id="mount-s3" data-composition-id="scene-03-outro" data-composition-src="compositions/scene-03-outro.html" data-start="2.0" data-duration="1.0" data-track-index="0" data-width="640" data-height="360"></div>${mediaTags}
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: function () { return 3.0; }, seek: function () {}, pause: function () {} };
      </script>
    </div>
  </body>
</html>`,
    'compositions/scene-01-intro.html': `<template id="tpl-s1">
  <div id="s1-root" data-composition-id="scene-01-intro" data-start="0" data-duration="1.0" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;background:var(--ae-palette-primary,#2563eb);display:flex;align-items:center;justify-content:center;">
    <div id="intro-logo" data-start="0" data-duration="1.0" data-track-index="0" style="font-weight:800;font-size:20px;color:#ffffff;">VIBIT LOGO</div>
    <h1 id="s1-headline" data-start="0.1" data-duration="0.9" data-track-index="1" style="margin-left:16px;font-size:32px;color:#ffffff;">Launch Faster</h1>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-01-intro"] = { duration: function () { return 1.0; }, seek: function () {}, pause: function () {} };
    </script>
  </div>
</template>`,
    'compositions/scene-02-demo.html': `<template id="tpl-s2">
  <div id="s2-root" data-composition-id="scene-02-demo" data-start="0" data-duration="1.0" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;display:flex;align-items:center;justify-content:center;">
    <h2 id="s2-feature" data-start="0" data-duration="1.0" data-track-index="0" style="font-size:28px;color:#ffffff;">Deterministic Timeline</h2>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-02-demo"] = { duration: function () { return 1.0; }, seek: function () {}, pause: function () {} };
    </script>
  </div>
</template>`,
    'compositions/scene-03-outro.html': `<template id="tpl-s3">
  <div id="s3-root" data-composition-id="scene-03-outro" data-start="0" data-duration="1.0" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;display:flex;align-items:center;justify-content:center;">
    <h2 id="s3-cta" data-start="0" data-duration="1.0" data-track-index="0" style="font-size:28px;color:#ffffff;">Ship with vibit</h2>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-03-outro"] = { duration: function () { return 1.0; }, seek: function () {}, pause: function () {} };
    </script>
  </div>
</template>`,
  };
}

describe('Stage 2 Mandatory 6-Gate End-to-End Acceptance Suite (Live Engine + Daemon + MCP)', () => {
  const tempDirs: string[] = [];
  let stack: LiveIntegratedStack | null = null;

  afterEach(async () => {
    if (stack) {
      await stack.cleanup();
      stack = null;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it(
    'Scenario 1 — Standard HyperFrames Bidirectional Round-Trip: 3-scene + brand + muted <video> + <audio> + captions passes @hyperframes/lint with 0 errors, and external HyperFrames directory import auto-stamps data-hf-id & serves preparedPreviewHtml + 206 Range',
    async () => {
      stack = await startLiveIntegratedStack();

      // Verify live motion_doctor resolves real @antielement/motion-engine driver & 6 companion files
      const doctorRes = await stack.callMcpTool<MotionToolchainStatus>('motion_doctor', {});
      expect(doctorRes.isError).toBe(false);
      expect(doctorRes.structured.tierAReady).toBe(true);
      expect(doctorRes.structured.companionFilesVerified).toBe(true);

      await stack.apiJson('POST', '/api/projects', {
        id: 'proj-roundtrip',
        name: 'Roundtrip Project',
      });

      // Seed upstream Tier 1 palette brand artifact (`--color-accent: #2563eb`)
      const palRes = await stack.apiJson(
        'PUT',
        '/api/projects/proj-roundtrip/artifacts/core-palette/payload',
        {
          kind: 'palette',
          title: 'Core Palette',
          payload: buildBrandPalettePayload('#2563eb', 1),
        },
      );
      expect(palRes.status).toBe(200);

      // 1. Create initial 3-scene Motion artifact bound to palette ref via MCP upsert_motion_artifact
      const createRes = await stack.callMcpTool<{ revision: number }>('upsert_motion_artifact', {
        projectId: 'proj-roundtrip',
        artifactId: 'launch-3scene',
        title: 'Three-Scene Product Launch',
        width: 640,
        height: 360,
        fps: 15,
        refs: [{ artifactId: 'core-palette', kind: 'palette', alias: 'palette' }],
        files: buildThreeSceneProjectFiles(),
      });
      expect(createRes.isError).toBe(false);

      // Import real media (muted <video> + <audio> + voiceover .wav) + SRT captions via MCP manage_motion_media
      const mediaScratch = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-s2-av-'));
      tempDirs.push(mediaScratch);
      let videoRelPath = 'assets/media/synth-video.mp4';
      let audioRelPath = 'assets/media/synth-vo.wav';
      let curRev = createRes.structured.revision;

      if (localFfmpeg) {
        const synth = await synthesizeShortAvFixtures(mediaScratch, localFfmpeg);
        const vidImp = await stack.callMcpTool<{ assetRelPath: string; revision: number }>('manage_motion_media', {
          projectId: 'proj-roundtrip',
          artifactId: 'launch-3scene',
          action: 'import',
          expectedRevision: curRev,
          sourcePath: synth.mp4Path,
          mediaKind: 'video',
        });
        expect(vidImp.isError).toBe(false);
        videoRelPath = vidImp.structured.assetRelPath;
        curRev = vidImp.structured.revision;

        const audImp = await stack.callMcpTool<{ assetRelPath: string; revision: number }>('manage_motion_media', {
          projectId: 'proj-roundtrip',
          artifactId: 'launch-3scene',
          action: 'import',
          expectedRevision: curRev,
          sourcePath: synth.wavPath,
          mediaKind: 'audio',
        });
        expect(audImp.isError).toBe(false);
        audioRelPath = audImp.structured.assetRelPath;
        curRev = audImp.structured.revision;
      } else {
        const vidImp = await stack.callMcpTool<{ assetRelPath: string; revision: number }>('manage_motion_media', {
          projectId: 'proj-roundtrip',
          artifactId: 'launch-3scene',
          action: 'import',
          expectedRevision: curRev,
          fileName: 'fallback.mp4',
          contentBase64: crypto.randomBytes(4096).toString('base64'),
          mediaKind: 'video',
        });
        videoRelPath = vidImp.structured.assetRelPath;
        curRev = vidImp.structured.revision;
        const audImp = await stack.callMcpTool<{ assetRelPath: string; revision: number }>('manage_motion_media', {
          projectId: 'proj-roundtrip',
          artifactId: 'launch-3scene',
          action: 'import',
          expectedRevision: curRev,
          fileName: 'fallback.wav',
          contentBase64: crypto.randomBytes(4096).toString('base64'),
          mediaKind: 'audio',
        });
        audioRelPath = audImp.structured.assetRelPath;
        curRev = audImp.structured.revision;
      }

      const capImp = await stack.callMcpTool<{ revision: number }>('manage_motion_media', {
        projectId: 'proj-roundtrip',
        artifactId: 'launch-3scene',
        action: 'import_captions',
        expectedRevision: curRev,
        format: 'srt',
        content: `1\n00:00:00,100 --> 00:00:01,400\nLaunch Faster with vibit\n\n2\n00:00:01,500 --> 00:00:02,900\nDeterministic Frame-Accurate Video\n`,
      });
      expect(capImp.isError).toBe(false);

      // Update root composition with muted <video> + separate <audio> + voiceover <audio>
      const updRes = await stack.callMcpTool('upsert_motion_artifact', {
        projectId: 'proj-roundtrip',
        artifactId: 'launch-3scene',
        expectedRevision: capImp.structured.revision,
        files: buildThreeSceneProjectFiles({ videoRelPath, audioRelPath }),
      });
      expect(updRes.isError).toBe(false);

      // Assert MCP inspect_motion_artifact AND direct @hyperframes/lint report 0 errors
      const inspectMcp = await stack.callMcpTool<{
        ok: boolean;
        issues: Array<{ severity: string; code: string; message: string }>;
      }>('inspect_motion_artifact', {
        projectId: 'proj-roundtrip',
        artifactId: 'launch-3scene',
      });
      expect(inspectMcp.isError).toBe(false);
      expect(inspectMcp.structured.ok).toBe(true);
      expect(
        inspectMcp.structured.issues.filter((i) => i.severity === 'error'),
      ).toEqual([]);

      const artifactDir = getArtifactDir('proj-roundtrip', 'launch-3scene', stack.homeDir);
      const realArtifactDir = await fs.realpath(artifactDir);
      const directLint = await lintProject(
        realArtifactDir,
        path.join(realArtifactDir, 'index.html'),
        { host: 'cli' },
      );
      const directErrors = directLint.results.flatMap((r) =>
        r.result.findings.filter((f) => f.severity === 'error'),
      );
      expect(directErrors).toEqual([]);

      // Verify brand snapshot CSS materialized on disk with #2563eb
      const brandCss = await fs.readFile(
        path.join(artifactDir, 'assets/brand/brand-tokens.css'),
        'utf8',
      );
      expect(brandCss.toLowerCase()).toContain('#2563eb');

      // 2. External HyperFrames Directory Import (WITHOUT data-hf-id, WITHOUT explicit kind)
      const extDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-external-hf-proj-'));
      tempDirs.push(extDir);
      await fs.mkdir(path.join(extDir, 'compositions'), { recursive: true });
      await fs.mkdir(path.join(extDir, 'assets/media'), { recursive: true });
      const extMediaBytes = crypto.randomBytes(16_384);
      await fs.writeFile(path.join(extDir, 'assets/media/raw-demo.mp4'), extMediaBytes);
      await fs.writeFile(
        path.join(extDir, 'hyperframes.json'),
        JSON.stringify({ blocks: 'compositions', assets: 'assets' }, null, 2),
        'utf8',
      );
      await fs.writeFile(
        path.join(extDir, 'index.html'),
        `<!doctype html><html><head><meta charset="utf-8"><title>External HF Film</title></head><body>
          <div id="ext-root" data-composition-id="root" data-start="0" data-duration="4" data-width="1280" data-height="720">
            <div id="ext-mount-1" data-composition-id="ext-s1" data-composition-src="compositions/ext-s1.html" data-start="0" data-duration="4" data-track-index="0" data-width="1280" data-height="720"></div>
          </div>
        </body></html>`,
        'utf8',
      );
      await fs.writeFile(
        path.join(extDir, 'compositions/ext-s1.html'),
        `<template><div id="ext-s1-root" data-composition-id="ext-s1" data-start="0" data-duration="4" data-width="1280" data-height="720">
          <h1 id="unstamped-heading" data-start="0.5" data-duration="3.5" data-track-index="0">External Unstamped Heading</h1>
        </div></template>`,
        'utf8',
      );

      const imported = await stack.apiJson<ImportArtifactResult>(
        'POST',
        '/api/projects/proj-roundtrip/import',
        {
          format: 'directory',
          sourcePath: extDir,
        },
      );
      expect(imported.status).toBe(200);
      expect(imported.data.meta.kind).toBe('motion');
      expect(imported.data.meta.title).toBe('External HF Film');

      const importedId = imported.data.meta.id;
      const importedDir = getArtifactDir('proj-roundtrip', importedId, stack.homeDir);
      const stampedSubComp = await fs.readFile(
        path.join(importedDir, 'compositions/ext-s1.html'),
        'utf8',
      );
      expect(stampedSubComp).toContain('data-hf-id=');
      expect(fsSync.existsSync(path.join(importedDir, 'assets/media/raw-demo.mp4'))).toBe(true);

      const extPrefix = getVideoMotionArtifactApiPrefix('proj-roundtrip', importedId);
      const extState = await stack.apiJson<{
        preparedPreviewHtml: string;
        previewBaseUrl: string;
        previewToken: string;
      }>('GET', extPrefix);
      expect(extState.status).toBe(200);
      expect(extState.data.previewBaseUrl).toContain(`/preview-s/${extState.data.previewToken}/`);
      expect(extState.data.preparedPreviewHtml).toContain(
        `<base href="${extState.data.previewBaseUrl}">`,
      );
      expect(extState.data.preparedPreviewHtml).toContain('External Unstamped Heading');

      // Verify 206 Partial Content Range streaming for imported external asset under opaque Origin: null via signed previewBaseUrl
      const rangeRes = await fetch(
        `${extState.data.previewBaseUrl}assets/media/raw-demo.mp4`,
        {
          headers: { Origin: 'null', Range: 'bytes=0-1023' },
        },
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(rangeRes.headers.get('content-range')).toBe(
        `bytes 0-1023/${extMediaBytes.byteLength}`,
      );
      const rangeChunk = Buffer.from(await rangeRes.arrayBuffer());
      expect(rangeChunk.equals(extMediaBytes.subarray(0, 1024))).toBe(true);
    },
    30_000,
  );

  it('Scenario 2 & 3 — 8.0s Edit + +2.0s Intro Drift (8.0s -> 10.0s) + Surgical Patch (423 Lock & Byte-for-Byte Preservation) + Dual Orphan Anchors (element-missing & scene-orphaned)', async () => {
    stack = await startLiveIntegratedStack();
    await stack.apiJson('POST', '/api/projects', { id: 'proj-drift', name: 'Drift & Locks' });

    const buildScenes = (opts: {
      introDurSec: number;
      includeS2?: boolean;
      includeS2Title?: boolean;
      s2TitleText?: string;
      s2TitleStartSec?: number;
    }): Record<string, string> => {
      const introDur = opts.introDurSec;
      const includeS2 = opts.includeS2 !== false;
      const includeTitle = opts.includeS2Title !== false;
      const titleText = opts.s2TitleText ?? 'Original AI Draft Title';
      const titleStart = opts.s2TitleStartSec ?? 3;
      const totalDur = includeS2 ? introDur + 7 : introDur;

      const files: Record<string, string> = {
        'index.html': `<!doctype html><html><head><meta charset="utf-8"><title>Drift Film</title></head><body>
          <div id="root" data-hf-id="root" data-composition-id="root" data-start="0" data-duration="${totalDur}" data-width="1920" data-height="1080">
            <div id="clip-s1" data-hf-id="clip-s1" data-composition-id="scene-01" data-composition-src="compositions/scene-01.html" data-start="0" data-duration="${introDur}" data-track-index="0" data-width="1920" data-height="1080"></div>
            ${includeS2 ? `<div id="clip-s2" data-hf-id="clip-s2" data-composition-id="scene-02" data-composition-src="compositions/scene-02.html" data-start="${introDur}" data-duration="7" data-track-index="0" data-width="1920" data-height="1080"></div>` : ''}
            <audio id="vo-track" data-hf-id="vo-track" src="assets/media/vo.wav" data-start="0" data-duration="${totalDur}" data-track-index="2" data-volume="1"></audio>
            <script>
              window.__timelines = window.__timelines || {};
              window.__timelines["root"] = { duration: function () { return ${totalDur}; }, seek: function () {}, pause: function () {} };
            </script>
          </div>
        </body></html>`,
        'compositions/scene-01.html': `<template id="s1-tpl"><div id="s1-root" data-hf-id="s1-root" data-composition-id="scene-01" data-start="0" data-duration="${introDur}" data-width="1920" data-height="1080">
          <div id="intro-logo" data-hf-id="intro-logo" data-start="0" data-duration="${introDur}" data-track-index="0">LOCKED_BRAND_LOGO_V1</div>
          <h1 id="s1-hook" data-hf-id="s1-hook" data-start="0.2" data-duration="3" data-track-index="1">Intro Hook</h1>
          <script>
            window.__timelines = window.__timelines || {};
            window.__timelines["scene-01"] = { duration: function () { return ${introDur}; }, seek: function () {}, pause: function () {} };
          </script>
        </div></template>`,
      };
      if (includeS2) {
        files['compositions/scene-02.html'] = `<template id="s2-tpl"><div id="s2-root" data-hf-id="s2-root" data-composition-id="scene-02" data-start="0" data-duration="7" data-width="1920" data-height="1080">
          ${includeTitle ? `<h1 id="s2-title" data-hf-id="hf-s2-title" data-start="${titleStart}" data-duration="3" data-track-index="0">${titleText}</h1>` : ''}
          <p id="s2-body" data-hf-id="hf-s2-body" data-start="3.5" data-duration="3" data-track-index="1">Supporting body copy</p>
          <script>
            window.__timelines = window.__timelines || {};
            const tl = gsap.timeline({ paused: true });
            ${includeTitle ? `tl.from("#s2-title", { opacity: 0, y: 36, duration: 0.5 }, ${titleStart});` : ''}
            tl.from("#s2-body", { opacity: 0, y: 20, duration: 0.4 }, 3.5);
            window.__timelines["scene-02"] = tl;
          </script>
        </div></template>`;
      }
      return files;
    };

    const prefix = getVideoMotionArtifactApiPrefix('proj-drift', 'film-edit');
    await stack.callMcpTool('upsert_motion_artifact', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
      title: 'Drift Film',
      files: buildScenes({ introDurSec: 5 }),
    });

    // Import immutable voiceover file so we can assert byte-for-byte preservation on disk
    const voBytes = Buffer.from('IMMUTABLE_VOICEOVER_PCM_PAYLOAD_BYTES_1234567890');
    const voImp = await stack.apiJson<{ assetRelPath: string }>('POST', `${prefix}/media`, {
      action: 'import',
      fileName: 'voiceover.wav',
      contentBase64: voBytes.toString('base64'),
      mediaKind: 'audio',
    });
    expect(voImp.status).toBe(200);
    const artifactDir = getArtifactDir('proj-drift', 'film-edit', stack.homeDir);
    const voDiskPath = path.join(artifactDir, ...voImp.data.assetRelPath.split('/'));

    // 1. User manually edits title copy at global 8.0s (scene-02 @ 5.0s + local start 3.0s = 8.0s)
    const userCopy = '三秒筛出核心资产（用户手改定稿）';
    const userEdit = await stack.apiJson('PATCH', prefix, {
      author: 'user',
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-02',
          hfId: 'hf-s2-title',
          text: userCopy,
        },
      ],
    });
    expect(userEdit.status).toBe(200);

    // 2. User locks intro Logo (`scene-01:intro-logo`) in vibit Desktop
    const lockRes = await stack.apiJson('PUT', `${prefix}/locks`, {
      elements: ['scene-01:intro-logo'],
    });
    expect(lockRes.status).toBe(200);

    const s1BeforeBuffer = await fs.readFile(path.join(artifactDir, 'compositions/scene-01.html'));

    // 3. User pins spatiotemporal comment at 8.0s on hf-s2-title (localOffsetSec = 0 relative to clip start 8.0s)
    const createComment = await stack.apiJson<{ comment: CommentItem }>(
      'POST',
      '/api/projects/proj-drift/artifacts/film-edit/comments',
      {
        body: '把这个标题入场往后推迟 0.4 秒，保持文案不变',
        anchor: {
          xRatio: 0.5,
          yRatio: 0.35,
          kind: 'motion',
          motion: {
            compositionId: 'scene-02',
            compositionSrc: 'compositions/scene-02.html',
            clipId: 's2-title',
            hfId: 'hf-s2-title',
            createdGlobalTimeSec: 8.0,
            localOffsetSec: 0,
            targetLabelSnapshot: userCopy,
          },
        },
      },
    );
    expect(createComment.status).toBe(201);
    const commentId = createComment.data.comment.id;

    // 4. Insert +2.0s intro shift (scene-01 duration 5s -> 7s, clip-s2 start 5s -> 7s)
    // Note: scene-01 has locked intro-logo, so we shift clip-s2 mount in index.html (+2.0s) via surgical patch!
    const shiftIntro = await stack.apiJson<{ revision: number }>('PATCH', prefix, {
      author: 'user',
      patches: [
        { op: 'set-timing', compositionId: 'root', hfId: 'clip-s1', startSec: 0, durationSec: 7 },
        { op: 'set-timing', compositionId: 'root', hfId: 'clip-s2', startSec: 7, durationSec: 7 },
      ],
    });
    expect(shiftIntro.status).toBe(200);

    // Verify comment anchor dynamically drifted from 8.0s -> 10.0s (`resolved-live`) in BOTH HTTP & MCP list_comments!
    const commentsHttp = await stack.apiJson<{
      comments: Array<CommentItem & { resolvedMotionAnchor?: ResolvedMotionCommentAnchor }>;
      resolvedComments: ResolvedMotionCommentAnchor[];
    }>('GET', '/api/projects/proj-drift/artifacts/film-edit/comments');
    expect(commentsHttp.status).toBe(200);
    expect(commentsHttp.data.resolvedComments[0]?.status).toBe('resolved-live');
    expect(commentsHttp.data.resolvedComments[0]?.effectiveGlobalTimeSec).toBe(10.0);

    const listMcp = await stack.callMcpTool('list_comments', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
    });
    expect(listMcp.isError).toBe(false);
    expect(listMcp.text).toContain('[00:10.0]');
    expect(listMcp.text).toContain('drifted +2.0s from 00:08.0');
    expect(listMcp.text).toContain('[resolved-live]');

    // 5. Verify MCP patch attempting to modify locked intro-logo is rejected with 423 LOCKED
    const lockedAttempt = await stack.callMcpTool('patch_motion_composition', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
      expectedRevision: shiftIntro.data.revision,
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-01',
          hfId: 'intro-logo',
          text: 'ILLEGAL_AGENT_OVERWRITE',
        },
      ],
    });
    expect(lockedAttempt.isError).toBe(true);
    expect(lockedAttempt.text).toContain('423');

    // 6. Agent reads latest revision via get_motion_artifact and applies surgical +0.4s timing patch (`3.0 -> 3.4`)
    const latestState = await stack.callMcpTool<{ revision: number }>('get_motion_artifact', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
    });
    expect(latestState.isError).toBe(false);

    const rootBeforePatch = await fs.readFile(path.join(artifactDir, 'index.html'));
    const surgicalPatch = await stack.callMcpTool<{ revision: number }>('patch_motion_composition', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
      expectedRevision: latestState.structured.revision,
      patches: [
        {
          op: 'set-timing',
          compositionId: 'scene-02',
          hfId: 'hf-s2-title',
          startSec: 3.4,
        },
      ],
    });
    expect(surgicalPatch.isError).toBe(false);

    // Assert BOTH HTML data-start="3.4" AND GSAP tween position 3.4 updated, while user copy, locked scene-01 Logo, root voiceover markup, and voiceover bytes are byte-for-byte intact!
    const s2AfterPatch = await fs.readFile(
      path.join(artifactDir, 'compositions/scene-02.html'),
      'utf8',
    );
    expect(s2AfterPatch).toContain(userCopy);
    expect(s2AfterPatch).toContain('data-start="3.4"');
    expect(s2AfterPatch).toMatch(/tl\.from\(["']#s2-title["'][\s\S]*?,\s*3\.4\)/);

    const s1AfterBuffer = await fs.readFile(path.join(artifactDir, 'compositions/scene-01.html'));
    expect(s1AfterBuffer.equals(s1BeforeBuffer)).toBe(true);

    const rootAfterPatch = await fs.readFile(path.join(artifactDir, 'index.html'));
    expect(rootAfterPatch.equals(rootBeforePatch)).toBe(true);

    const voAfterBytes = await fs.readFile(voDiskPath);
    expect(voAfterBytes.equals(voBytes)).toBe(true);

    // 7. Scenario 3a — Delete target element `#s2-title` -> `element-missing` with `targetLabelSnapshot`
    const delElement = await stack.callMcpTool<{ revision: number }>('patch_motion_composition', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
      expectedRevision: surgicalPatch.structured.revision,
      patches: [
        {
          op: 'replace-composition-file',
          filePath: 'compositions/scene-02.html',
          html: buildScenes({ introDurSec: 7, includeS2Title: false })[
            'compositions/scene-02.html'
          ]!,
        },
      ],
    });
    expect(delElement.isError).toBe(false);

    const missingElMcp = await stack.callMcpTool('list_comments', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
    });
    expect(missingElMcp.text).toContain('[element-missing]');
    expect(missingElMcp.text).toContain(userCopy);

    const missingElHttp = await stack.apiJson<{
      resolvedComments: ResolvedMotionCommentAnchor[];
    }>('GET', '/api/projects/proj-drift/artifacts/film-edit/comments');
    const resolvedMissing = missingElHttp.data.resolvedComments.find(
      (c) => c.commentId === commentId,
    );
    expect(resolvedMissing?.status).toBe('element-missing');
    expect(resolvedMissing?.target.targetLabelSnapshot).toBe(userCopy);

    // 8. Scenario 3b — Unmount/delete target scene `scene-02` -> `scene-orphaned` at `createdGlobalTimeSec` (8.0s)
    const delScene = await stack.callMcpTool('patch_motion_composition', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
      expectedRevision: delElement.structured.revision,
      patches: [
        {
          op: 'replace-composition-file',
          filePath: 'index.html',
          html: buildScenes({ introDurSec: 7, includeS2: false })['index.html']!,
        },
      ],
    });
    expect(delScene.isError).toBe(false);

    const orphanSceneHttp = await stack.apiJson<{
      resolvedComments: ResolvedMotionCommentAnchor[];
    }>('GET', '/api/projects/proj-drift/artifacts/film-edit/comments');
    const resolvedOrphan = orphanSceneHttp.data.resolvedComments.find(
      (c) => c.commentId === commentId,
    );
    expect(resolvedOrphan?.status).toBe('scene-orphaned');
    expect(resolvedOrphan?.effectiveGlobalTimeSec).toBe(8.0);

    const orphanSceneMcp = await stack.callMcpTool('list_comments', {
      projectId: 'proj-drift',
      artifactId: 'film-edit',
    });
    expect(orphanSceneMcp.text).toContain('[scene-orphaned]');
    expect(orphanSceneMcp.text).toContain('[00:08.0]');
  }, 30_000);

  it.skipIf(!localFfmpeg || !localFfprobe || !localChrome)(
    'Scenario 4 — Concurrent Edit During Active Render + releases/ Delivery Snapshot & Blue->Orange Brand Reproducibility',
    async () => {
      stack = await startLiveIntegratedStack();
      await stack.apiJson('POST', '/api/projects', {
        id: 'proj-render-rel',
        name: 'Render Snapshot & Releases',
      });

      // 1. Create upstream palette at rev 1 = BLUE (#2563eb)
      await stack.apiJson(
        'PUT',
        '/api/projects/proj-render-rel/artifacts/brand-pal/payload',
        {
          kind: 'palette',
          title: 'Brand Palette',
          payload: buildBrandPalettePayload('#2563eb', 1),
        },
      );

      // Create another design artifact in the same project to prove concurrent browsing while rendering
      await stack.apiJson('PUT', '/api/projects/proj-render-rel/artifacts/other-screen', {
        title: 'Other Design Screen',
        kind: 'design',
        html: '<!doctype html><html><body><h1>Concurrent Screen</h1></body></html>',
      });

      // 2. Create pure-blue solid 640x360 1.0s Motion artifact referencing `brand-pal`
      const makeSolidBrandFiles = (headline: string): Record<string, string> => ({
        'index.html': `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Brand Delivery Film</title>
    <link rel="stylesheet" href="assets/brand/brand-tokens.css" />
    <style>
      html, body { margin: 0; padding: 0; }
      [data-composition-id="root"] {
        width: 320px;
        height: 180px;
        background: var(--color-accent, #2563eb);
        display: flex;
        align-items: center;
        justify-content: center;
      }
    </style>
  </head>
  <body>
    <div id="root" data-hf-id="root" data-composition-id="root" data-start="0" data-duration="1.0" data-width="320" data-height="180">
      <h1 id="brand-headline" data-hf-id="brand-headline" data-start="0" data-duration="1.0" data-track-index="0" style="color:#ffffff;font-size:20px;font-family:sans-serif;">${headline}</h1>
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: function () { return 1.0; }, seek: function () {}, pause: function () {} };
      </script>
    </div>
  </body>
</html>`,
      });

      const createBlue = await stack.callMcpTool<{ revision: number }>('upsert_motion_artifact', {
        projectId: 'proj-render-rel',
        artifactId: 'delivery-film',
        title: 'Brand Delivery Film',
        width: 320,
        height: 180,
        fps: 10,
        refs: [{ artifactId: 'brand-pal', kind: 'palette', alias: 'palette' }],
        files: makeSolidBrandFiles('V1 Blue Frozen Snapshot'),
      });
      expect(createBlue.isError).toBe(false);
      const artifactDir = getArtifactDir('proj-render-rel', 'delivery-film', stack.homeDir);

      // Pin `v1-blue-brand` delivery release BEFORE mutating upstream palette or live source!
      const pinBlue = await stack.callMcpTool('manage_motion_media', {
        projectId: 'proj-render-rel',
        artifactId: 'delivery-film',
        action: 'pin_release',
        releaseId: 'v1-blue-brand',
        label: 'v1 Blue Brand Official',
      });
      expect(pinBlue.isError).toBe(false);

      const stateBeforeRender = await stack.callMcpTool<{ revision: number }>(
        'get_motion_artifact',
        {
          projectId: 'proj-render-rel',
          artifactId: 'delivery-film',
        },
      );
      const frozenRev = stateBeforeRender.structured.revision;

      // 3. Start REAL Producer MP4 render via MCP `render_motion_artifact`
      const startRender = await stack.callMcpTool<{ job: { jobId: string; revision: number } }>(
        'render_motion_artifact',
        {
          projectId: 'proj-render-rel',
          artifactId: 'delivery-film',
          action: 'start',
          format: 'mp4',
          quality: 'draft',
          fps: 10,
          width: 320,
          height: 180,
        },
      );
      expect(startRender.isError).toBe(false);
      const jobId = startRender.structured.job.jobId;
      expect(startRender.structured.job.revision).toBe(frozenRev);

      // Concurrently mutate working source, import new media, AND browse `other-screen` while render runs!
      const [{ concurrentPatch, concurrentMedia }, concurrentBrowse] = await Promise.all([
        (async () => {
          const patchOut = await stack!.callMcpTool<{ revision: number }>(
            'patch_motion_composition',
            {
              projectId: 'proj-render-rel',
              artifactId: 'delivery-film',
              expectedRevision: frozenRev,
              patches: [
                {
                  op: 'set-style',
                  compositionId: 'root',
                  hfId: 'root',
                  styles: { background: '#16a34a' }, // Bright green concurrent live edit!
                },
                {
                  op: 'set-text',
                  compositionId: 'root',
                  hfId: 'brand-headline',
                  text: 'LIVE_CONCURRENT_GREEN_EDIT',
                },
              ],
            },
          );
          const mediaOut = await stack!.callMcpTool('manage_motion_media', {
            projectId: 'proj-render-rel',
            artifactId: 'delivery-film',
            action: 'import',
            expectedRevision: patchOut.structured.revision,
            fileName: 'concurrent-new-take.mp4',
            contentBase64: crypto.randomBytes(2048).toString('base64'),
            mediaKind: 'video',
          });
          return { concurrentPatch: patchOut, concurrentMedia: mediaOut };
        })(),
        stack.apiJson('GET', '/api/projects/proj-render-rel/artifacts/other-screen'),
      ]);
      expect(concurrentPatch.isError).toBe(false);
      expect(concurrentMedia.isError).toBe(false);
      expect(concurrentBrowse.status).toBe(200);

      // Poll render job until completed
      let finalJob: {
        status: string;
        revision: number;
        outputRelPath?: string;
        error?: string;
      } | null = null;
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        const poll = await stack.callMcpTool<{
          job: { status: string; revision: number; outputRelPath?: string; error?: string };
        }>('render_motion_artifact', {
          projectId: 'proj-render-rel',
          artifactId: 'delivery-film',
          action: 'status',
          jobId,
        });
        finalJob = poll.structured.job;
        if (
          finalJob.status === 'completed' ||
          finalJob.status === 'failed' ||
          finalJob.status === 'cancelled'
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      expect(finalJob?.status, `Render failed: ${finalJob?.error ?? 'timeout'}`).toBe('completed');
      expect(finalJob?.revision).toBe(frozenRev);
      expect(finalJob?.outputRelPath).toBeTruthy();

      // Verify `.render-snapshots/<jobId>` was cleaned up automatically
      const remainingSnaps = await fs
        .readdir(path.join(artifactDir, '.render-snapshots'))
        .catch(() => []);
      expect(remainingSnaps).toEqual([]);

      // Decode corner pixel (10, 10) of exported MP4 via ffmpeg raw RGBA to prove it rendered BLUE (#2563eb -> B > 180, G < 140), NOT the concurrent green (#16a34a) edit!
      const renderedMp4Abs = path.join(artifactDir, ...finalJob!.outputRelPath!.split('/'));
      const { stdout: rgbaBuf } = await execFileAsync(
        localFfmpeg!,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          renderedMp4Abs,
          '-vframes',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgba',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
      );
      const pixelOffset = (10 * 320 + 10) * 4;
      const r = rgbaBuf[pixelOffset]!;
      const g = rgbaBuf[pixelOffset + 1]!;
      const b = rgbaBuf[pixelOffset + 2]!;
      expect(b).toBeGreaterThan(180);
      expect(r).toBeLessThan(100);
      expect(g).toBeLessThan(150);

      // 4. Mutate upstream palette from BLUE (#2563eb) to ORANGE (#f97316)!
      const updOrange = await stack.apiJson(
        'PUT',
        '/api/projects/proj-render-rel/artifacts/brand-pal/payload',
        {
          kind: 'palette',
          title: 'Brand Palette',
          payload: buildBrandPalettePayload('#f97316', 2),
        },
      );
      expect(updOrange.status).toBe(200);

      // Verify main project flags `brandOutdated === true` WITHOUT silently mutating `assets/brand/brand-tokens.css`!
      const stateAfterBrandMut = await stack.callMcpTool<{
        brandOutdated: boolean;
        revision: number;
      }>('get_motion_artifact', {
        projectId: 'proj-render-rel',
        artifactId: 'delivery-film',
      });
      expect(stateAfterBrandMut.structured.brandOutdated).toBe(true);
      const brandCssBeforeSync = await fs.readFile(
        path.join(artifactDir, 'assets/brand/brand-tokens.css'),
        'utf8',
      );
      expect(brandCssBeforeSync.toLowerCase()).toContain('#2563eb');
      expect(brandCssBeforeSync.toLowerCase()).not.toContain('#f97316');

      // Preview brand diff (`preview_brand_sync`) shows rev 1 -> 2 WITHOUT mutating disk
      const previewDiff = await stack.callMcpTool<{
        previewDiff: Array<{ previousRevision: number; currentRevision: number }>;
      }>('manage_motion_media', {
        projectId: 'proj-render-rel',
        artifactId: 'delivery-film',
        action: 'preview_brand_sync',
      });
      expect(previewDiff.isError).toBe(false);
      expect(previewDiff.structured.previewDiff[0]?.currentRevision).toBe(2);
      expect(
        (
          await fs.readFile(path.join(artifactDir, 'assets/brand/brand-tokens.css'), 'utf8')
        ).toLowerCase(),
      ).toContain('#2563eb');

      // Explicit `sync_brand_assets` updates working project to ORANGE (#f97316)
      const applySync = await stack.callMcpTool<{ revision: number }>('manage_motion_media', {
        projectId: 'proj-render-rel',
        artifactId: 'delivery-film',
        action: 'sync_brand_assets',
        expectedRevision: stateAfterBrandMut.structured.revision,
      });
      expect(applySync.isError).toBe(false);
      expect(
        (
          await fs.readFile(path.join(artifactDir, 'assets/brand/brand-tokens.css'), 'utf8')
        ).toLowerCase(),
      ).toContain('#f97316');

      // Meanwhile, `releases/v1-blue-brand/` STILL preserves the original BLUE (#2563eb) snapshot AND restores it cleanly!
      const sealedBlueCss = await fs.readFile(
        path.join(artifactDir, 'releases/v1-blue-brand/assets/brand/brand-tokens.css'),
        'utf8',
      );
      expect(sealedBlueCss.toLowerCase()).toContain('#2563eb');

      const restoreBlue = await stack.callMcpTool('manage_motion_media', {
        projectId: 'proj-render-rel',
        artifactId: 'delivery-film',
        action: 'restore_release',
        expectedRevision: applySync.structured.revision,
        releaseId: 'v1-blue-brand',
      });
      expect(restoreBlue.isError).toBe(false);

      const restoredBrandCss = await fs.readFile(
        path.join(artifactDir, 'assets/brand/brand-tokens.css'),
        'utf8',
      );
      const restoredIndexHtml = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
      expect(restoredBrandCss.toLowerCase()).toContain('#2563eb');
      expect(restoredIndexHtml).toContain('V1 Blue Frozen Snapshot');
      expect(restoredIndexHtml).not.toContain('LIVE_CONCURRENT_GREEN_EDIT');
    },
    90_000,
  );

  it(
    'Scenario 5 — >256 MiB Streaming ZIP Archive Round-Trip, 409 RENDER_IN_PROGRESS Guard, and delete_artifact Active Render Cancellation',
    async () => {
      stack = await startLiveIntegratedStack();
      await stack.apiJson('POST', '/api/projects', { id: 'proj-archive', name: 'Archive Project' });
      await stack.apiJson('POST', '/api/projects', { id: 'proj-target', name: 'Move Target' });

      await stack.callMcpTool('upsert_motion_artifact', {
        projectId: 'proj-archive',
        artifactId: 'large-film',
        title: 'Large 260MiB Motion Project',
        files: buildThreeSceneProjectFiles(),
      });

      const artifactDir = getArtifactDir('proj-archive', 'large-film', stack.homeDir);
      await fs.mkdir(path.join(artifactDir, 'assets/media'), { recursive: true });
      await fs.mkdir(path.join(artifactDir, 'assets/waveforms'), { recursive: true });
      await fs.mkdir(path.join(artifactDir, '.render-snapshots/old-job'), { recursive: true });

      // Stream-write a 260 MiB media file (exceeding legacy 256 MiB design archive limit!)
      const bigMediaPath = path.join(artifactDir, 'assets/media/capture-260mb.mp4');
      const chunk1M = Buffer.alloc(1024 * 1024, 0x5a);
      chunk1M.write('VIBIT_260MB_HEADER', 0, 'utf8');
      const hasher = crypto.createHash('sha256');
      const fh = await fs.open(bigMediaPath, 'w');
      try {
        for (let i = 0; i < 260; i += 1) {
          chunk1M.writeUInt32BE(i, 64);
          hasher.update(chunk1M);
          await fh.write(chunk1M);
        }
      } finally {
        await fh.close();
      }
      const expectedSha256 = hasher.digest('hex');

      await fs.writeFile(
        path.join(artifactDir, 'assets/waveforms/capture-260mb.peaks.json'),
        '{"peaks":[0.5]}',
      );
      await fs.writeFile(
        path.join(artifactDir, '.render-snapshots/old-job/leak.txt'),
        'must-not-archive',
      );

      // 1. Archive >256 MiB Motion artifact via streaming ZIP
      const archRes = await stack.apiJson<{
        originalBytes: number;
        compressedBytes: number;
        meta: { archived?: boolean };
      }>('POST', '/api/projects/proj-archive/artifacts/large-film/archive');
      expect(archRes.status).toBe(200);
      expect(archRes.data.meta.archived).toBe(true);
      expect(archRes.data.originalBytes).toBeGreaterThan(256 * 1024 * 1024);
      expect(fsSync.existsSync(artifactDir)).toBe(false);

      // Unarchive and verify SHA-256 byte-for-byte parity + excluded transient directories
      const unarchRes = await stack.apiJson(
        'POST',
        '/api/projects/proj-archive/artifacts/large-film/unarchive',
      );
      expect(unarchRes.status).toBe(200);
      expect(fsSync.existsSync(path.join(artifactDir, '.render-snapshots'))).toBe(false);
      expect(
        fsSync.existsSync(path.join(artifactDir, 'assets/waveforms/capture-260mb.peaks.json')),
      ).toBe(false);

      const verifyHasher = crypto.createHash('sha256');
      const readStream = fsSync.createReadStream(bigMediaPath);
      for await (const chunk of readStream) {
        verifyHasher.update(chunk as Buffer);
      }
      expect(verifyHasher.digest('hex')).toBe(expectedSha256);

      // Remove the 260 MiB file immediately before active render guard test so disk stays lean
      await fs.rm(bigMediaPath, { force: true });

      // 2. Active Render Lifecycle Guard (`409 RENDER_IN_PROGRESS` & `delete_artifact` clean subprocess teardown)
      // Use a controlled slow render daemon instance so the active render window is 100% deterministic!
      const slowHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-s2-lifecycle-'));
      tempDirs.push(slowHome);
      let renderAbortedByDelete = false;
      let releaseStartedGate!: () => void;
      const renderStartedPromise = new Promise<void>((resolve) => {
        releaseStartedGate = resolve;
      });

      const slowDaemon = await startDaemon({
        port: 0,
        host: '127.0.0.1',
        homeDir: slowHome,
        motionEngineDriver: {
          toolchain: {
            async getStatus() {
              return {
                tierAReady: true,
                tierBReady: true,
                state: 'ready',
                toolchainsDir: path.join(slowHome, 'toolchains/motion'),
                companionFilesVerified: true,
                ffmpeg: { installed: true, executablePath: '/mock/ffmpeg' },
                ffprobe: { installed: true, executablePath: '/mock/ffprobe' },
                headlessBrowser: { installed: true, executablePath: '/mock/chrome' },
                checkedAt: new Date().toISOString(),
              };
            },
            async ensureInstalled() {
              return this.getStatus();
            },
          },
          async inspectProject() {
            return {
              ok: true,
              revision: 1,
              issues: [],
              editabilitySummary: { directCount: 3, splittableCount: 0, scriptBoundCount: 0 },
            };
          },
          async renderProject(opts) {
            releaseStartedGate();
            return new Promise((_resolve, reject) => {
              opts.signal?.addEventListener(
                'abort',
                () => {
                  renderAbortedByDelete = true;
                  const err = new Error('Aborted by delete_artifact');
                  err.name = 'AbortError';
                  reject(err);
                },
                { once: true },
              );
            });
          },
        },
      });

      const slowMcpServer = createStudioMcpServer({
        homeDir: slowHome,
        uiHtmlPath: BUILT_UI_HTML_PATH,
        clientHost: 'antigravity',
      });
      const slowClient = await createLinkedMcpClient(slowMcpServer, 'slow-lifecycle-host');

      try {
        const slowBase = `http://${slowDaemon.info.host}:${slowDaemon.info.port}`;
        const slowHeaders = {
          'Content-Type': 'application/json',
          'X-Antielement-Token': slowDaemon.info.sessionToken ?? '',
        };
        await fetch(`${slowBase}/api/projects`, {
          method: 'POST',
          headers: slowHeaders,
          body: JSON.stringify({ id: 'p-guard', name: 'Guard Proj' }),
        });
        await fetch(`${slowBase}/api/projects`, {
          method: 'POST',
          headers: slowHeaders,
          body: JSON.stringify({ id: 'p-dest', name: 'Dest Proj' }),
        });

        await slowClient.callTool({
          name: 'upsert_motion_artifact',
          arguments: {
            projectId: 'p-guard',
            artifactId: 'active-render-film',
            title: 'Active Render Film',
            files: buildThreeSceneProjectFiles(),
          },
        });

        await slowClient.callTool({
          name: 'render_motion_artifact',
          arguments: {
            projectId: 'p-guard',
            artifactId: 'active-render-film',
            action: 'start',
            format: 'mp4',
            quality: 'draft',
          },
        });
        await renderStartedPromise;

        // Archive while rendering -> 409 RENDER_IN_PROGRESS
        const archBlocked = await fetch(
          `${slowBase}/api/projects/p-guard/artifacts/active-render-film/archive`,
          { method: 'POST', headers: slowHeaders },
        );
        expect(archBlocked.status).toBe(409);
        const archBlockedJson = (await archBlocked.json()) as { code?: string };
        expect(archBlockedJson.code).toBe('RENDER_IN_PROGRESS');

        // MCP move_artifact while rendering -> 409 RENDER_IN_PROGRESS
        const moveBlocked = await slowClient.callTool({
          name: 'move_artifact',
          arguments: {
            projectId: 'p-guard',
            artifactId: 'active-render-film',
            targetProjectId: 'p-dest',
          },
        });
        expect(moveBlocked.isError).toBe(true);

        // MCP delete_artifact while rendering -> cancels active render cleanly & removes directory
        const delRes = await slowClient.callTool({
          name: 'delete_artifact',
          arguments: {
            projectId: 'p-guard',
            artifactId: 'active-render-film',
          },
        });
        expect(Boolean(delRes.isError)).toBe(false);
        expect(renderAbortedByDelete).toBe(true);
        expect(
          fsSync.existsSync(getArtifactDir('p-guard', 'active-render-film', slowHome)),
        ).toBe(false);
      } finally {
        await slowClient.close().catch(() => {});
        await slowMcpServer.close().catch(() => {});
        await slowDaemon.close().catch(() => {});
      }
    },
    60_000,
  );

  it.skipIf(!localFfmpeg || !localFfprobe || !localChrome || !localElectron)(
    'Scenario 6 — Clean-PATH (PATH=/usr/bin:/bin) Materialized Resources/motion-engine Export: ELECTRON_RUN_AS_NODE=1 exports real MP4 with audio AND transparent webm-alpha sub-composition (backgroundAlpha === 0 && foregroundAlpha > 0 via libvpx-vp9 RGBA)',
    async () => {
      // Place isolatedRoot in os.tmpdir() OUTSIDE the repo tree so Node cannot climb into workspace node_modules!
      const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-s2-clean-packaged-'));
      tempDirs.push(isolatedRoot);

      const materializedDir = path.join(isolatedRoot, 'Resources', 'motion-engine');
      const mockToolchainDir = path.join(isolatedRoot, 'toolchains', 'motion');
      const cleanHome = path.join(isolatedRoot, 'clean-home');
      const projectDir = path.join(isolatedRoot, 'clean-project');
      const outDir = path.join(isolatedRoot, 'renders');
      await fs.mkdir(cleanHome, { recursive: true });
      await fs.mkdir(path.join(projectDir, 'compositions'), { recursive: true });
      await fs.mkdir(path.join(projectDir, 'assets/media'), { recursive: true });
      await fs.mkdir(outDir, { recursive: true });

      // 1. Materialize production externalized `Resources/motion-engine` via CLI `scripts/materialize-motion-engine.mjs`
      const { stdout: matStdout } = await execFileAsync(
        process.execPath,
        [
          path.join(REPO_ROOT, 'scripts/materialize-motion-engine.mjs'),
          '--out',
          materializedDir,
          '--skip-build',
        ],
        { cwd: REPO_ROOT, maxBuffer: 16 * 1024 * 1024 },
      );

      // Workspace test discovery must not pick up a second copy inside the packaged runtime.
      expect(await fs.readdir(materializedDir)).not.toContain('src');
      const deployedProducerDist = fsSync.realpathSync(
        path.join(materializedDir, 'node_modules', '@hyperframes', 'producer', 'dist'),
      );
      for (const compName of REQUIRED_PRODUCER_COMPANIONS) {
        expect(fsSync.existsSync(path.join(deployedProducerDist, compName))).toBe(true);
      }

      const finalStats = sumDirectoryStats(materializedDir);
      expect(finalStats.fileCount).toBeGreaterThan(1000);
      expect(finalStats.logicalBytes).toBeGreaterThan(20 * 1024 * 1024);

      const materializedMb = (finalStats.logicalBytes / (1024 * 1024)).toFixed(2);
      console.info(
        `[Stage 2 Gate 6 Measurement] ${matStdout.trim()} | logicalBytes=${finalStats.logicalBytes} (${materializedMb} MiB, files=${finalStats.fileCount}, symlinks=${finalStats.symlinkCount})`,
      );

      // 2. Build isolated mock `toolchains/motion/` outside PATH (logging exact PATH env + preserving macOS .app bundle)
      await fs.mkdir(mockToolchainDir, { recursive: true });
      const invocationsLog = path.join(mockToolchainDir, 'invocations.log');
      await fs.writeFile(invocationsLog, '', 'utf8');

      const wrapCli = async (name: string, realBin: string): Promise<string> => {
        const sym = path.join(mockToolchainDir, `.real-${name}`);
        await fs.symlink(realBin, sym);
        const wrapper = path.join(mockToolchainDir, name);
        await fs.writeFile(
          wrapper,
          `#!/bin/sh\n/bin/echo "${name}|PATH=$PATH" >> "${invocationsLog}"\nexec "${sym}" "$@"\n`,
          { mode: 0o755 },
        );
        return wrapper;
      };
      const wrappedFfmpeg = await wrapCli('ffmpeg', localFfmpeg!);
      const wrappedFfprobe = await wrapCli('ffprobe', localFfprobe!);

      let wrappedChrome: string;
      const appMarker = '.app/Contents/MacOS/';
      const markerIdx = localChrome!.indexOf(appMarker);
      if (process.platform === 'darwin' && markerIdx !== -1) {
        const realAppBundle = localChrome!.slice(0, markerIdx + 4);
        const innerRel = localChrome!.slice(markerIdx + 5);
        const bundleLink = path.join(mockToolchainDir, path.basename(realAppBundle));
        await fs.symlink(realAppBundle, bundleLink);
        wrappedChrome = path.join(bundleLink, innerRel);
      } else {
        wrappedChrome = path.join(mockToolchainDir, path.basename(localChrome!));
        await fs.symlink(localChrome!, wrappedChrome);
      }

      // 3. Author 2s project with real synthesized WAV audio + transparent `alpha-badge` sub-composition
      const synth = await synthesizeShortAvFixtures(
        path.join(projectDir, 'assets/media'),
        localFfmpeg!,
      );
      const relWav = `assets/media/${path.basename(synth.wavPath)}`;

      await fs.writeFile(
        path.join(projectDir, 'hyperframes.json'),
        JSON.stringify({ blocks: 'compositions', assets: 'assets' }, null, 2),
        'utf8',
      );
      await fs.writeFile(
        path.join(projectDir, 'index.html'),
        `<!doctype html><html><head><meta charset="utf-8"><title>Clean Packaged MP4</title></head><body style="margin:0;background:#111827;">
          <div id="root" data-hf-id="root" data-composition-id="root" data-start="0" data-duration="1.5" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;background:#1e3a8a;display:flex;align-items:center;justify-content:center;">
            <div id="mount-badge" data-hf-id="mount-badge" data-composition-id="alpha-badge" data-composition-src="compositions/alpha-badge.html" data-start="0" data-duration="1.5" data-track-index="0" data-width="640" data-height="360"></div>
            <audio id="clean-vo" data-hf-id="clean-vo" src="${relWav}" data-start="0" data-duration="1.2" data-track-index="1" data-volume="1"></audio>
            <script>
              window.__timelines = window.__timelines || {};
              window.__timelines["root"] = { duration: function () { return 1.5; }, seek: function () {}, pause: function () {} };
            </script>
          </div>
        </body></html>`,
        'utf8',
      );

      // Transparent sub-composition: completely transparent corners + solid opaque #ff3366 center box (200x120 centered at 320,180)
      await fs.writeFile(
        path.join(projectDir, 'compositions/alpha-badge.html'),
        `<template id="alpha-tpl">
          <div id="alpha-root" data-hf-id="alpha-root" data-composition-id="alpha-badge" data-start="0" data-duration="1.0" data-width="640" data-height="360" style="position:relative;width:640px;height:360px;background:transparent;">
            <div id="opaque-pill" data-hf-id="opaque-pill" data-start="0" data-duration="1.0" data-track-index="0" style="position:absolute;left:220px;top:120px;width:200px;height:120px;border-radius:16px;background:#ff3366;color:#ffffff;display:flex;align-items:center;justify-content:center;font:700 22px sans-serif;">ALPHA OK</div>
            <script>
              window.__timelines = window.__timelines || {};
              window.__timelines["alpha-badge"] = { duration: function () { return 1.0; }, seek: function () {}, pause: function () {} };
            </script>
          </div>
        </template>`,
        'utf8',
      );

      const workerEntry = path.join(materializedDir, 'dist', 'motionWorkerEntry.js');
      const cleanEnv: NodeJS.ProcessEnv = {
        ELECTRON_RUN_AS_NODE: '1',
        PATH: '/usr/bin:/bin',
        HOME: cleanHome,
        TMPDIR: os.tmpdir(),
        LANG: 'en_US.UTF-8',
        HYPERFRAMES_FFMPEG_PATH: wrappedFfmpeg,
        HYPERFRAMES_FFPROBE_PATH: wrappedFfprobe,
      };

      // 4a. Clean-PATH MP4 + Audio Export via Electron binary (`ELECTRON_RUN_AS_NODE=1`)
      const mp4Out = path.join(outDir, 'clean-packaged.mp4');
      const mp4ReqFile = path.join(isolatedRoot, 'req-mp4.json');
      await fs.writeFile(
        mp4ReqFile,
        JSON.stringify({
          projectDir,
          outputFilePath: mp4Out,
          format: 'mp4',
          quality: 'standard',
          fps: 15,
          width: 640,
          height: 360,
          ffmpegPath: wrappedFfmpeg,
          ffprobePath: wrappedFfprobe,
          chromePath: wrappedChrome,
        }),
        'utf8',
      );

      const mp4Run = await runCleanPackagedElectronWorker({
        electronBin: localElectron!,
        workerEntry,
        requestFile: mp4ReqFile,
        cwd: isolatedRoot,
        env: cleanEnv,
      });
      expect(
        mp4Run.code,
        `Clean-PATH MP4 export failed:\nSTDOUT:\n${mp4Run.stdout}\nSTDERR:\n${mp4Run.stderr}`,
      ).toBe(0);
      expect(fsSync.existsSync(mp4Out)).toBe(true);

      // Verify H.264 + AAC streams and audible PCM energy in exported MP4
      const { stdout: probeRaw } = await execFileAsync(localFfprobe!, [
        '-v',
        'error',
        '-show_streams',
        '-of',
        'json',
        mp4Out,
      ]);
      const probeJson = JSON.parse(probeRaw) as {
        streams: Array<{ codec_type: string; codec_name: string }>;
      };
      expect(probeJson.streams.some((s) => s.codec_type === 'video' && s.codec_name === 'h264')).toBe(
        true,
      );
      expect(probeJson.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac')).toBe(
        true,
      );

      const { stdout: pcmBuf } = await execFileAsync(
        localFfmpeg!,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          mp4Out,
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
      );
      let maxPcmAbs = 0;
      for (let i = 0; i + 1 < pcmBuf.length; i += 2) {
        const sample = Math.abs(pcmBuf.readInt16LE(i));
        if (sample > maxPcmAbs) maxPcmAbs = sample;
      }
      expect(maxPcmAbs).toBeGreaterThan(1000);

      // 4b. Clean-PATH Transparent `webm-alpha` Sub-Composition Export (`compositionId: "alpha-badge"`)
      const webmOut = path.join(outDir, 'alpha-badge.webm');
      const webmReqFile = path.join(isolatedRoot, 'req-webm-alpha.json');
      await fs.writeFile(
        webmReqFile,
        JSON.stringify({
          projectDir,
          outputFilePath: webmOut,
          compositionId: 'alpha-badge',
          format: 'webm-alpha',
          quality: 'standard',
          fps: 15,
          width: 640,
          height: 360,
          ffmpegPath: wrappedFfmpeg,
          ffprobePath: wrappedFfprobe,
          chromePath: wrappedChrome,
        }),
        'utf8',
      );

      const webmRun = await runCleanPackagedElectronWorker({
        electronBin: localElectron!,
        workerEntry,
        requestFile: webmReqFile,
        cwd: isolatedRoot,
        env: cleanEnv,
      });
      expect(
        webmRun.code,
        `Clean-PATH webm-alpha export failed:\nSTDOUT:\n${webmRun.stdout}\nSTDERR:\n${webmRun.stderr}`,
      ).toBe(0);
      expect(fsSync.existsSync(webmOut)).toBe(true);

      // Verify transparent pixels via `ffmpeg -c:v libvpx-vp9 -f rawvideo -pix_fmt rgba`!
      const alphaCheck = await verifyWebmAlphaPixels(webmOut, localFfmpeg!, {
        ffprobePath: localFfprobe!,
        sampleTimeSec: 0.2,
      });
      expect(alphaCheck.backgroundAlpha).toBe(0);
      expect(alphaCheck.foregroundAlpha).toBeGreaterThan(0);
      expect(alphaCheck.ok).toBe(true);

      // Assert every single ffmpeg & ffprobe invocation logged `PATH=/usr/bin:/bin`!
      const invLines = (await fs.readFile(invocationsLog, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean);
      expect(invLines.length).toBeGreaterThan(2);
      for (const line of invLines) {
        expect(line).toContain('PATH=/usr/bin:/bin');
      }
      expect(invLines.some((l) => l.startsWith('ffmpeg|'))).toBe(true);
      expect(invLines.some((l) => l.startsWith('ffprobe|'))).toBe(true);
    },
    180_000,
  );
});
