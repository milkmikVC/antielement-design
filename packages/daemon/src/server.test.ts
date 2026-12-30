import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { loadFontkitFace } from '@antielement/font-forge';
import { WebSocket } from 'ws';
import {
  DAEMON_PROTOCOL_VERSION,
  getArtifactArchivePath,
  getArtifactDir,
  getArtifactTweaksPath,
  getArtifactVendorDir,
  getDaemonControlPath,
  getDaemonInfoPath,
  getDaemonLockPath,
  getThumbnailArtifactPrefix,
  getThumbnailCacheDir,
  type ArchiveArtifactResult,
  type ArtifactDetail,
  type CommentItem,
  type DaemonWsEvent,
  type PatchEditModeResult,
  type ProjectManifest,
  type ProjectSnapshot,
  type TweakConflictErrorPayload,
  type VendorLibStatus,
} from '@antielement/shared';
import {
  acquireDaemonStartupLock,
  buildPortCandidates,
  isAntielementDaemonHealthPayload,
  isPortConflictError,
  isStandaloneDaemonCommandLine,
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_FILES,
  readDaemonControlSecret,
  readDaemonInfo,
  removeDaemonInfo,
  requestDaemonShutdown,
  resolveEffectiveArtifactRefs,
  shouldTakeOverDaemon,
  startDaemon,
  type DaemonInstance,
} from './index.js';

const tempDirs: string[] = [];
const daemons: DaemonInstance[] = [];

const SAMPLE_ARTIFACT_HTML = `<!doctype html>
<html>
  <body>
    <section data-ae-frame="option-a" data-title="Option A" data-width="1440">
      <header data-dc-id="top-nav">Nav</header>
      <main data-dc-id="hero">Hero</main>
    </section>
    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
        "accentColor": "#D97757",
        "radius": 10,
        "density": "comfortable"
      }/*EDITMODE-END*/;
      window.__anchorMarker = 'keep-intact';
    </script>
  </body>
</html>
`;

afterEach(async () => {
  while (daemons.length > 0) {
    const instance = daemons.pop();
    if (instance) {
      await instance.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function setupTestDaemon(): Promise<{ daemon: DaemonInstance; baseUrl: string; homeDir: string }> {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-daemon-'));
  tempDirs.push(homeDir);
  const daemon = await startDaemon({ port: 0, homeDir });
  daemons.push(daemon);
  return {
    daemon,
    baseUrl: `http://${daemon.info.host}:${daemon.info.port}`,
    homeDir,
  };
}

function connectWs(baseUrl: string): Promise<{ ws: WebSocket; events: DaemonWsEvent[] }> {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const events: DaemonWsEvent[] = [];
    ws.on('message', (data) => {
      events.push(JSON.parse(data.toString('utf8')) as DaemonWsEvent);
    });
    ws.once('open', () => resolve({ ws, events }));
    ws.once('error', reject);
  });
}

async function waitForEvent(
  events: DaemonWsEvent[],
  predicate: (e: DaemonWsEvent) => boolean,
  timeoutMs = 1500,
): Promise<DaemonWsEvent> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const match = events.find(predicate);
    if (match) {
      return match;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for WebSocket event.');
}

describe('local daemon server', () => {
  it('manages project lifecycle, daemon.json, validation, and 409/400 errors', async () => {
    const { daemon, baseUrl, homeDir } = await setupTestDaemon();

    const stored = await readDaemonInfo(homeDir);
    expect(stored).toMatchObject({
      pid: process.pid,
      port: daemon.info.port,
      host: '127.0.0.1',
    });

    const healthRes = await fetch(`${baseUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ ok: true, port: daemon.info.port });

    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'demo-studio',
        name: 'Demo Studio',
        workspacePath: '/tmp/workspace',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { project: ProjectManifest };
    expect(created.project.id).toBe('demo-studio');
    expect(created.project.artifacts).toEqual([]);

    const dupRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'demo-studio', name: 'Duplicate' }),
    });
    expect(dupRes.status).toBe(409);

    const badIdRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '../bad', name: 'Bad' }),
    });
    expect(badIdRes.status).toBe(400);

    const patchRes = await fetch(`${baseUrl}/api/projects/demo-studio`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed Studio', workspacePath: null }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { project: ProjectManifest };
    expect(patched.project.name).toBe('Renamed Studio');
    expect(patched.project.workspacePath).toBeUndefined();

    const delRes = await fetch(`${baseUrl}/api/projects/demo-studio`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    const missingRes = await fetch(`${baseUrl}/api/projects/demo-studio`);
    expect(missingRes.status).toBe(404);

    await daemon.close();
    daemons.pop();
    await expect(fs.stat(getDaemonInfoPath(homeDir))).rejects.toThrow();
  });

  it('reads/updates DESIGN.md and broadcasts designSystem.updated', async () => {
    const { baseUrl } = await setupTestDaemon();
    const { ws, events } = await connectWs(baseUrl);

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ds-proj', name: 'DS Project' }),
    });

    const putRes = await fetch(`${baseUrl}/api/projects/ds-proj/design-system`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# Custom Tokens\naccent: oklch(0.65 0.2 30)\n' }),
    });
    expect(putRes.status).toBe(200);

    await waitForEvent(
      events,
      (e) => e.type === 'designSystem.updated' && e.projectId === 'ds-proj',
    );

    const getUpdated = (await (
      await fetch(`${baseUrl}/api/projects/ds-proj/design-system`)
    ).json()) as { content: string };
    expect(getUpdated.content).toContain('oklch(0.65 0.2 30)');

    ws.close();
  });

  it('handles artifacts, raw CSP headers, and concurrent EDITMODE patches', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'canvas-proj', name: 'Canvas Project' }),
    });

    const put1 = await fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/landing-v1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Landing Explorations',
        description: '2 layout options at 1440px',
        html: SAMPLE_ARTIFACT_HTML,
      }),
    });
    expect(put1.status).toBe(200);
    expect(await put1.json()).toMatchObject({
      meta: { id: 'landing-v1', title: 'Landing Explorations' },
      editModeDefaults: { accentColor: '#D97757', radius: 10, density: 'comfortable' },
    });

    const putPlain = await fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/plain-v1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Plain Page',
        html: '<!doctype html><html><body>Plain</body></html>',
      }),
    });
    expect(putPlain.status).toBe(200);

    const rawRes = await fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/landing-v1/raw`);
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await rawRes.text()).toContain("window.__anchorMarker = 'keep-intact'");

    const patches = await Promise.all([
      fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/landing-v1/editmode`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ edits: { accentColor: '#2563EB' } }),
      }),
      fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/landing-v1/editmode`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ edits: { radius: 16 } }),
      }),
      fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/landing-v1/editmode`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ edits: { density: 'compact' } }),
      }),
    ]);
    for (const res of patches) {
      expect(res.status).toBe(200);
    }

    const detail = (await (
      await fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/landing-v1`)
    ).json()) as ArtifactDetail;
    expect(detail.editModeDefaults).toEqual({
      accentColor: '#2563EB',
      radius: 16,
      density: 'compact',
    });
    expect(detail.html).toContain("window.__anchorMarker = 'keep-intact'");

    const badPatch = await fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/plain-v1/editmode`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edits: { radius: 4 } }),
    });
    expect(badPatch.status).toBe(400);

    const delArt = await fetch(`${baseUrl}/api/projects/canvas-proj/artifacts/plain-v1`, {
      method: 'DELETE',
    });
    expect(delArt.status).toBe(200);
  });

  it('manages per-artifact comments pending queue, filters, resolution, and WS broadcasts', async () => {
    const { baseUrl } = await setupTestDaemon();
    const { ws, events } = await connectWs(baseUrl);

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'cmt-proj', name: 'Comment Project' }),
    });

    await fetch(`${baseUrl}/api/projects/cmt-proj/artifacts/main-canvas`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html: SAMPLE_ARTIFACT_HTML }),
    });

    const missingArtifactRes = await fetch(
      `${baseUrl}/api/projects/cmt-proj/artifacts/unknown/comments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anchor: { xRatio: 0.5, yRatio: 0.5 },
          body: 'Should fail',
        }),
      },
    );
    expect(missingArtifactRes.status).toBe(404);

    const createRes = await fetch(
      `${baseUrl}/api/projects/cmt-proj/artifacts/main-canvas/comments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anchor: { frameId: 'option-a', dcId: 'hero', xRatio: 0.25, yRatio: 0.4 },
          body: 'Increase hero headline contrast',
        }),
      },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { comment: CommentItem };
    expect(created.comment.status).toBe('open');
    expect(created.comment.artifactId).toBe('main-canvas');
    expect(created.comment.anchor.frameId).toBe('option-a');

    await waitForEvent(
      events,
      (e) =>
        e.type === 'comments.updated' &&
        e.projectId === 'cmt-proj' &&
        e.artifactId === 'main-canvas',
    );

    const openList = (await (
      await fetch(
        `${baseUrl}/api/projects/cmt-proj/artifacts/main-canvas/comments?frameId=option-a&status=open`,
      )
    ).json()) as { comments: CommentItem[] };
    expect(openList.comments).toHaveLength(1);

    const resolveRes = await fetch(
      `${baseUrl}/api/projects/cmt-proj/artifacts/main-canvas/comments/${created.comment.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'resolved' }),
      },
    );
    expect(resolveRes.status).toBe(200);

    const openAfterResolve = (await (
      await fetch(`${baseUrl}/api/projects/cmt-proj/artifacts/main-canvas/comments?status=open`)
    ).json()) as { comments: CommentItem[] };
    expect(openAfterResolve.comments).toHaveLength(0);

    const delRes = await fetch(
      `${baseUrl}/api/projects/cmt-proj/artifacts/main-canvas/comments/${created.comment.id}`,
      { method: 'DELETE' },
    );
    expect(delRes.status).toBe(200);

    ws.close();
  });

  it('supports Design System artifact metadata updates and Claude Design HTML/ZIP imports', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'imp-proj', name: 'Import Project' }),
    });

    // Upsert with kind: design-system + pinned
    const upsertDs = await fetch(`${baseUrl}/api/projects/imp-proj/artifacts/core-tokens`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Core Design System',
        kind: 'design-system',
        pinned: true,
        html: '<div>Tokens</div>',
      }),
    });
    expect(upsertDs.status).toBe(200);
    const dsJson = (await upsertDs.json()) as { meta: { kind?: string; pinned?: boolean } };
    expect(dsJson.meta.kind).toBe('design-system');
    expect(dsJson.meta.pinned).toBe(true);

    // PATCH metadata (unpin)
    const patchMeta = await fetch(`${baseUrl}/api/projects/imp-proj/artifacts/core-tokens`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: false }),
    });
    expect(patchMeta.status).toBe(200);
    const patchedJson = (await patchMeta.json()) as { meta: { pinned?: boolean } };
    expect(patchedJson.meta.pinned).toBeUndefined();

    // Import standalone HTML
    const htmlImport = await fetch(`${baseUrl}/api/projects/imp-proj/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'html',
        filename: 'Pricing Modal.html',
        content: '<!doctype html><html><head><title>Pricing Modal</title></head><body><h1>Pro</h1></body></html>',
      }),
    });
    expect(htmlImport.status).toBe(200);
    const htmlImpJson = (await htmlImport.json()) as { meta: { id: string; kind: string } };
    expect(htmlImpJson.meta.id).toBe('pricing-modal');
    expect(htmlImpJson.meta.kind).toBe('design');

    // Import real ZIP handoff bundle with SVG asset + README.md
    const zipped = zipSync({
      'bundle-root/index.html': strToU8(
        '<!doctype html><html><head><title>Brand Kit</title></head><body><img src="assets/badge.svg" /></body></html>',
      ),
      'bundle-root/assets/badge.svg': strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>'),
      'bundle-root/README.md': strToU8('# Imported Brand Notes\nUse Google Sans.'),
    });
    const zipImport = await fetch(`${baseUrl}/api/projects/imp-proj/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'zip',
        filename: 'brand-design-system.zip',
        zipBase64: Buffer.from(zipped).toString('base64'),
        syncDesignSystem: true,
      }),
    });
    expect(zipImport.status).toBe(200);
    const zipJson = (await zipImport.json()) as {
      meta: { id: string; kind: string };
      importedAssets: number;
      syncedDesignMd: boolean;
    };
    expect(zipJson.meta.kind).toBe('design-system');
    expect(zipJson.importedAssets).toBe(1);
    expect(zipJson.syncedDesignMd).toBe(true);

    const detailRes = await fetch(`${baseUrl}/api/projects/imp-proj/artifacts/${zipJson.meta.id}`);
    const detail = (await detailRes.json()) as ArtifactDetail;
    expect(detail.html).toContain('data:image/svg+xml;base64,');

    const dsRes = await fetch(`${baseUrl}/api/projects/imp-proj/design-system`);
    const ds = (await dsRes.json()) as { content: string };
    expect(ds.content).toContain('Use Google Sans.');

    // Import multi-artboard Claude Design ZIP with canvas.json + _runtime + assets
    const multiZip = zipSync({
      'canvas.json': strToU8(
        JSON.stringify({
          artboards: [
            { file: 'Main.dc.html', x: 0, y: 0, w: 1440, h: 900, title: 'Main View' },
            { file: 'Wide.dc.html', x: 1520, y: 1300, w: 1680, h: 900, title: 'Wide Archive' },
          ],
          annotations: [
            { id: 'row1', x: 0, y: -300, maxW: 4480, text: 'Concept Group', kind: 'title1' },
          ],
        }),
      ),
      '_runtime/support.js': strToU8('window.__dcLoaded = true;'),
      'assets/logo.png': strToU8('pngbytes'),
      'Main.dc.html': strToU8(
        '<!doctype html><html><head><script src="./_runtime/support.js"></script></head><body><div class="root">Main</div></body></html>',
      ),
      'Wide.dc.html': strToU8(
        '<!doctype html><html><head><script src="./_runtime/support.js"></script></head><body><div class="root"><img src="assets/logo.png" /></div></body></html>',
      ),
    });
    const multiRes = await fetch(`${baseUrl}/api/projects/imp-proj/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'zip',
        filename: 'nora-explore.zip',
        zipBase64: Buffer.from(multiZip).toString('base64'),
      }),
    });
    expect(multiRes.status).toBe(200);
    const multiJson = (await multiRes.json()) as {
      meta: { id: string };
      importedAssets: number;
      frameCount: number;
    };
    expect(multiJson.frameCount).toBe(2);
    expect(multiJson.importedAssets).toBe(2);

    const multiDetail = (await (
      await fetch(`${baseUrl}/api/projects/imp-proj/artifacts/${multiJson.meta.id}`)
    ).json()) as ArtifactDetail;
    expect(multiDetail.html).toContain('id="ae-bundle-assets"');
    expect(multiDetail.html).toContain('class="ae-iframe-frame"');
    expect(multiDetail.html).toContain('data-ae-width="1680"');
    expect(multiDetail.html).toContain('data-ae-x="1520" data-ae-y="1300"');
    expect(multiDetail.html).toContain('data-ae-annotation="row1"');
  });

  it('tracks live active studio context and updates it when comments are pinned', async () => {
    const { baseUrl } = await setupTestDaemon();

    const initial = await (await fetch(`${baseUrl}/api/studio/context`)).json();
    expect(initial).toEqual({ context: null });

    const putRes = await fetch(`${baseUrl}/api/studio/context`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        view: 'canvas',
        projectId: 'ctx-proj',
        artifactId: 'hero-v1',
        frameId: 'desktop',
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      context: { view: string; projectId: string; artifactId: string; frameId: string };
    };
    expect(putJson.context).toMatchObject({
      view: 'canvas',
      projectId: 'ctx-proj',
      artifactId: 'hero-v1',
      frameId: 'desktop',
    });

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ctx-proj', name: 'Ctx Project' }),
    });
    await fetch(`${baseUrl}/api/projects/ctx-proj/artifacts/hero-v2`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html: SAMPLE_ARTIFACT_HTML }),
    });

    await fetch(`${baseUrl}/api/projects/ctx-proj/artifacts/hero-v2/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        anchor: { frameId: 'mobile', xRatio: 0.5, yRatio: 0.5 },
        body: 'Fix button alignment',
      }),
    });

    const afterComment = (await (await fetch(`${baseUrl}/api/studio/context`)).json()) as {
      context: { projectId: string; artifactId: string; frameId: string };
    };
    expect(afterComment.context).toMatchObject({
      projectId: 'ctx-proj',
      artifactId: 'hero-v2',
      frameId: 'mobile',
    });

    const healthBefore = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
      mcpLastSeenAt: string | null;
    };
    expect(healthBefore.mcpLastSeenAt).toBeNull();

    await fetch(`${baseUrl}/api/projects`, {
      headers: { 'X-Antielement-Client': 'antigravity-mcp' },
    });

    const healthAfter = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
      mcpLastSeenAt: string | null;
    };
    expect(typeof healthAfter.mcpLastSeenAt).toBe('string');

    const localePut = await fetch(`${baseUrl}/api/studio/context`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        view: 'home',
        projectId: null,
        artifactId: null,
        frameId: null,
        locale: 'zh-CN',
      }),
    });
    expect(localePut.status).toBe(200);
    const localePutJson = (await localePut.json()) as { context: { locale?: string } };
    expect(localePutJson.context.locale).toBe('zh-CN');

    const afterLocaleGet = (await (await fetch(`${baseUrl}/api/studio/context`)).json()) as {
      context: { locale?: string };
      locale?: string;
    };
    expect(afterLocaleGet.locale).toBe('zh-CN');
    expect(afterLocaleGet.context.locale).toBe('zh-CN');
  });

  it('opens an artifact via POST /api/studio/open and broadcasts studio.openArtifact', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'open-proj', name: 'Open Project' }),
    });
    await fetch(`${baseUrl}/api/projects/open-proj/artifacts/main-flow`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Main Flow', html: SAMPLE_ARTIFACT_HTML }),
    });

    const missingRes = await fetch(`${baseUrl}/api/studio/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'open-proj', artifactId: 'does-not-exist' }),
    });
    expect(missingRes.status).toBe(404);

    await fetch(`${baseUrl}/api/studio/context`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ view: 'home', projectId: null, artifactId: null, frameId: null }),
    });

    const { ws, events } = await connectWs(baseUrl);
    try {
      const openRes = await fetch(`${baseUrl}/api/studio/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'open-proj',
          artifactId: 'main-flow',
          frameId: 'option-a',
        }),
      });
      expect(openRes.status).toBe(200);
      expect(await openRes.json()).toMatchObject({
        opened: true,
        alreadyActive: false,
        connectedClients: 1,
        projectId: 'open-proj',
        artifactId: 'main-flow',
        artifactTitle: 'Main Flow',
        frameId: 'option-a',
      });

      const wsEvent = await waitForEvent(
        events,
        (e) => e.type === 'studio.openArtifact' && e.artifactId === 'main-flow',
      );
      expect(wsEvent).toMatchObject({
        type: 'studio.openArtifact',
        projectId: 'open-proj',
        artifactId: 'main-flow',
        frameId: 'option-a',
        manifest: { id: 'open-proj' },
      });

      const openEventsBeforeSecond = events.filter((e) => e.type === 'studio.openArtifact').length;
      const secondOpenRes = await fetch(`${baseUrl}/api/studio/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'open-proj',
          artifactId: 'main-flow',
          frameId: 'option-a',
        }),
      });
      expect(secondOpenRes.status).toBe(200);
      expect(await secondOpenRes.json()).toMatchObject({
        opened: true,
        alreadyActive: true,
        skipped: true,
        projectId: 'open-proj',
        artifactId: 'main-flow',
      });
      // Give WS a brief tick to verify no duplicate studio.openArtifact navigation event was emitted
      await new Promise((r) => setTimeout(r, 60));
      expect(events.filter((e) => e.type === 'studio.openArtifact').length).toBe(
        openEventsBeforeSecond,
      );

      // When focusWindow is explicitly true on an already-active artifact, emit focus-only event without frameId reset
      const focusOnlyRes = await fetch(`${baseUrl}/api/studio/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'open-proj',
          artifactId: 'main-flow',
          frameId: 'option-a',
          focusWindow: true,
        }),
      });
      expect(focusOnlyRes.status).toBe(200);
      const focusEvent = await waitForEvent(
        events,
        (e) => e.type === 'studio.openArtifact' && e.alreadyActive === true && e.focusWindow === true,
      );
      expect(focusEvent.frameId).toBeUndefined();
    } finally {
      ws.close();
    }
  });

  it('tracks agent activity via /api/studio/activity, pushes to new WS clients, and transitions to done on MCP writes', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'act-proj', name: 'Activity Project' }),
    });
    await fetch(`${baseUrl}/api/projects/act-proj/artifacts/landing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Landing', html: SAMPLE_ARTIFACT_HTML }),
    });

    const { ws, events } = await connectWs(baseUrl);
    try {
      const startRes = await fetch(`${baseUrl}/api/studio/activity`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Client': 'antigravity-mcp',
        },
        body: JSON.stringify({
          projectId: 'act-proj',
          artifactId: 'landing',
          frameId: 'option-a',
          phase: 'working',
          message: '正在优化导航栏布局…',
        }),
      });
      expect(startRes.status).toBe(200);
      const startedBody = (await startRes.json()) as {
        activity: { id: string; phase: string; message: string; frameId: string; startedAt: string };
      };
      expect(startedBody.activity).toMatchObject({
        phase: 'working',
        message: '正在优化导航栏布局…',
        frameId: 'option-a',
      });

      await waitForEvent(
        events,
        (e) =>
          e.type === 'agent.activity' &&
          (e.activity as { phase?: string } | null)?.phase === 'working',
      );

      // A late-joining WS client should immediately receive the active working state
      const late = await connectWs(baseUrl);
      try {
        const lateEvent = await waitForEvent(
          late.events,
          (e) =>
            e.type === 'agent.activity' &&
            (e.activity as { id?: string } | null)?.id === startedBody.activity.id,
        );
        expect((lateEvent.activity as { phase: string }).phase).toBe('working');
      } finally {
        late.ws.close();
      }

      // MCP write should automatically transition activity to "done" while keeping the same startedAt/id
      const patchRes = await fetch(
        `${baseUrl}/api/projects/act-proj/artifacts/landing/frames/option-a`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Antielement-Client': 'antigravity-mcp',
          },
          body: JSON.stringify({
            html: '<section data-ae-frame="option-a" data-title="Option A">Updated</section>',
          }),
        },
      );
      expect(patchRes.status).toBe(200);

      const doneEvent = await waitForEvent(
        events,
        (e) =>
          e.type === 'agent.activity' &&
          (e.activity as { phase?: string; operation?: string } | null)?.phase === 'done' &&
          (e.activity as { operation?: string } | null)?.operation === 'patch_artifact_frame',
      );
      expect(doneEvent.activity).toMatchObject({
        id: startedBody.activity.id,
        startedAt: startedBody.activity.startedAt,
        phase: 'done',
        frameId: 'option-a',
      });

      // Idle clears activity cleanly
      const clearRes = await fetch(`${baseUrl}/api/studio/activity`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: 'act-proj', artifactId: 'landing', phase: 'idle' }),
      });
      expect(clearRes.status).toBe(200);
      expect(await clearRes.json()).toEqual({ activity: null });

      const getAfterClear = (await (await fetch(`${baseUrl}/api/studio/activity`)).json()) as {
        activity: unknown;
      };
      expect(getAfterClear.activity).toBeNull();
    } finally {
      ws.close();
    }
  });

  it('imports Claude Design v3 design system bundles, resolves /_blob/ & @dsCard, and supports v2 package APIs & legacy detection', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ds-v3-proj', name: 'DS v3 Project' }),
    });

    // 1. Legacy v1 artifact should return isLegacy: true
    await fetch(`${baseUrl}/api/projects/ds-v3-proj/artifacts/legacy-sys`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Legacy System',
        kind: 'design-system',
        html: '<!doctype html><html><body><section data-ae-frame="foundations" data-title="Foundations" data-width="1440">Old</section></body></html>',
      }),
    });

    const legacyRes = await fetch(
      `${baseUrl}/api/projects/ds-v3-proj/artifacts/legacy-sys/design-system`,
    );
    expect(legacyRes.status).toBe(200);
    expect(await legacyRes.json()).toMatchObject({
      isLegacy: true,
      package: null,
    });

    // 2. Import Claude Design v3 bundle zip (even with a non-DS filename)
    const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 2v12M2 8h12"/></svg>';
    const dsZip = zipSync({
      'project/design-system.json': strToU8(
        JSON.stringify({
          v: 3,
          layout: 'files',
          title: 'Acme Soft UI',
          namespace: 'AcmeSoftUI',
          groups: ['Icons'],
          assetGroups: {
            Icons: {
              name: 'Icons',
              tile: 'xs',
              order: ['plus.svg'],
              files: {
                'plus.svg': {
                  name: 'plus.svg',
                  blob: 'abc123blob',
                  size: iconSvg.length,
                  type: 'image/svg+xml',
                },
              },
            },
          },
        }),
      ),
      'project/tokens.json': strToU8(
        JSON.stringify({
          name: 'Acme Soft UI',
          color: {
            tokens: [
              { name: 'sg-color-bg-page', value: '#f9fafb', usage: 'Page ground' },
              { name: 'sg-color-bg-surface', value: '#ffffff', usage: 'Card surface' },
              { name: 'sg-color-text', value: '#1c2024', usage: 'Primary ink (16.4:1)' },
              { name: 'sg-color-primary', value: '#339cff', usage: 'Brand blue ⚠ 2.9:1' },
            ],
          },
          type: {
            families: { sans: 'Inter, sans-serif', mono: 'JetBrains Mono, monospace' },
            groups: [
              {
                name: 'Interface',
                family: 'sans',
                styles: [
                  { name: 'sgTypeBody', fontSize: '14px', lineHeight: '20px', fontWeight: 500, sample: 'Body sample' },
                  { name: 'text-display', fontSize: '36px', lineHeight: 1.1, fontWeight: 700, sample: 'Display heading' },
                ],
              },
            ],
          },
          spacing: { tokens: [{ name: 'space-4', value: '16px', usage: 'Grid gap' }] },
          radius: { tokens: [{ name: 'soft-radius-control', value: '16px', usage: 'Controls' }] },
          shadow: { tokens: [{ name: 'sg-shadow-card', value: '0 2px 8px rgba(0,0,0,0.08)', usage: 'Card' }] },
          layout: { tokens: [{ name: 'sg-layout-modal-width', value: '840px', usage: 'Modal' }] },
        }),
      ),
      'project/README.md': strToU8('# Acme Soft UI\n\n## Content Rules\n\n- Use active verbs.\n'),
      'project/assets/Icons/README.md': strToU8('# Icons\n\n16px solid icons.\n'),
      'project/assets/Icons/plus.svg': strToU8(iconSvg),
      'project/components/bundle.css': strToU8('.soft-btn { background: var(--sg-color-primary); color: #fff; }'),
      'project/components/index.d.ts': strToU8('export declare function SoftBtn(): any;\n'),
      'project/components/Cover/preview.html': strToU8(
        '<!-- @dsCard height=240 -->\n<!doctype html><html><body><h1>Acme Cover</h1></body></html>',
      ),
      'project/components/SoftBtn/README.md': strToU8('# SoftBtn\n\nPrimary action button.\n'),
      'project/components/SoftBtn/preview.html': strToU8(
        '<!-- @dsCard group="Actions" height=180 subtitle="Primary CTA" -->\n<!doctype html><html><body><button class="soft-btn"><img src="/_blob/abc123blob" />Go</button></body></html>',
      ),
    });

    const importRes = await fetch(`${baseUrl}/api/projects/ds-v3-proj/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'zip',
        zipBase64: Buffer.from(dsZip).toString('base64'),
        filename: 'random-archive-name.zip',
        syncDesignSystem: true,
      }),
    });
    expect(importRes.status).toBe(200);
    const imported = (await importRes.json()) as {
      meta: { id: string; kind: string; designSystemVersion: number; title: string };
      syncedDesignMd: boolean;
      frameCount: number;
    };
    expect(imported.meta).toMatchObject({
      kind: 'design-system',
      designSystemVersion: 2,
      title: 'Acme Soft UI',
    });
    expect(imported.syncedDesignMd).toBe(true);
    expect(imported.frameCount).toBeGreaterThanOrEqual(8);

    const artRes = await fetch(
      `${baseUrl}/api/projects/ds-v3-proj/artifacts/${encodeURIComponent(imported.meta.id)}`,
    );
    const artDetail = (await artRes.json()) as ArtifactDetail;
    expect(artDetail.html).toContain('--sg-color-primary: #339cff;');
    expect(artDetail.html).toContain('.soft-btn { background: var(--sg-color-primary);');
    expect(artDetail.html).not.toContain('/_blob/abc123blob');
    expect(artDetail.html).toContain('data-ae-frame="ds-components-actions"');
    expect(artDetail.html).toContain('data-ae-frame="ds-assets"');

    const dsPkgRes = await fetch(
      `${baseUrl}/api/projects/ds-v3-proj/artifacts/${encodeURIComponent(imported.meta.id)}/design-system`,
    );
    expect(dsPkgRes.status).toBe(200);
    const dsPkgPayload = (await dsPkgRes.json()) as {
      isLegacy: boolean;
      package: { title: string; componentCount: number; assetCount: number; docs: Array<{ path: string }>; files: Array<{ path: string }> };
      projectDesignMd: string;
    };
    expect(dsPkgPayload.isLegacy).toBe(false);
    expect(dsPkgPayload.package.title).toBe('Acme Soft UI');
    expect(dsPkgPayload.package.componentCount).toBe(1);
    expect(dsPkgPayload.package.assetCount).toBe(1);
    expect(dsPkgPayload.package.docs.some((d) => d.path === 'README.md')).toBe(true);
    expect(dsPkgPayload.package.docs.some((d) => d.path === 'components/SoftBtn/README.md')).toBe(true);
    expect(dsPkgPayload.projectDesignMd).toContain('schemaVersion: 2');

    // 3. File read + path traversal rejection
    const fileRes = await fetch(
      `${baseUrl}/api/projects/ds-v3-proj/design-system/file?path=${encodeURIComponent('components/index.d.ts')}&artifactId=${encodeURIComponent(imported.meta.id)}`,
    );
    expect(fileRes.status).toBe(200);
    expect(await fileRes.json()).toMatchObject({
      path: 'components/index.d.ts',
      encoding: 'utf8',
    });

    const traversalRes = await fetch(
      `${baseUrl}/api/projects/ds-v3-proj/design-system/file?path=${encodeURIComponent('../manifest.json')}`,
    );
    expect(traversalRes.status).toBe(400);

    // 4. Upgrade legacy-sys in place via PUT /design-system/package
    const upgradeRes = await fetch(`${baseUrl}/api/projects/ds-v3-proj/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'legacy-sys',
        title: 'Upgraded System',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#c86446', usage: 'Accent' }] },
        },
        readme: '# Upgraded System\n\nNow v2.',
      }),
    });
    expect(upgradeRes.status).toBe(200);
    const upgradedDsRes = await fetch(
      `${baseUrl}/api/projects/ds-v3-proj/artifacts/legacy-sys/design-system`,
    );
    expect(await upgradedDsRes.json()).toMatchObject({
      isLegacy: false,
      package: { schemaVersion: 2, title: 'Upgraded System' },
    });
  });

  it('bundles binary fonts into design-system/fonts/ and patches color, type, and spacing tokens via PATCH', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'font-ds-proj', name: 'Font DS Project' }),
    });

    const fontFixturePath = path.join(homeDir, 'custom-sans.woff2');
    await fs.writeFile(fontFixturePath, Buffer.from('wOF2-mock-font-bytes'));

    const putRes = await fetch(`${baseUrl}/api/projects/font-ds-proj/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'font-ds',
        title: 'Font DS',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#c86446', usage: 'Accent' }] },
          type: {
            families: { sans: "'Custom Sans', sans-serif" },
            groups: [
              {
                name: 'Interface',
                family: 'sans',
                styles: [
                  { name: 'aeBody', fontSize: '14px', lineHeight: '20px', fontWeight: 500, letterSpacing: '0em', sample: 'Hello' },
                ],
              },
            ],
          },
          spacing: { tokens: [{ name: 'space-4', value: '16px', usage: 'Grid gap' }] },
        },
        fonts: [
          {
            family: 'Custom Sans',
            sourcePath: fontFixturePath,
            weight: '400 700',
            style: 'normal',
            unicodeRange: 'U+0000-00FF',
          },
        ],
        readme: '# Font DS\n',
      }),
    });
    expect(putRes.status).toBe(200);
    const putData = (await putRes.json()) as {
      package: { files: Array<{ path: string; kind: string }> };
    };
    expect(putData.package.files.some((f) => f.path === 'fonts/custom-sans.woff2' && f.kind === 'font')).toBe(true);

    const artRes = await fetch(`${baseUrl}/api/projects/font-ds-proj/artifacts/font-ds`);
    const artDetail = (await artRes.json()) as ArtifactDetail;
    expect(artDetail.html).toContain("font-family: \"Custom Sans\"");
    expect(artDetail.html).toContain('data:font/woff2;base64,');
    expect(artDetail.html).toContain('unicode-range: U+0000-00FF');
    expect(artDetail.html).toContain('data-ds-token-edit="color"');
    expect(artDetail.html).toContain('data-ds-token-edit="type"');
    expect(artDetail.html).toContain('data-ds-token-edit="simple"');

    // Patch color, typography, and spacing tokens
    const patchColorRes = await fetch(
      `${baseUrl}/api/projects/font-ds-proj/artifacts/font-ds/design-system/tokens`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'color', name: 'ae-accent', value: '#1a73e8' }),
      },
    );
    expect(patchColorRes.status).toBe(200);

    const patchTypeRes = await fetch(
      `${baseUrl}/api/projects/font-ds-proj/artifacts/font-ds/design-system/tokens`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'type',
          groupName: 'Interface',
          styleName: 'aeBody',
          fontSize: '18px',
          fontWeight: 600,
          lineHeight: '26px',
          letterSpacing: '-0.01em',
        }),
      },
    );
    expect(patchTypeRes.status).toBe(200);

    const patchSpacingRes = await fetch(
      `${baseUrl}/api/projects/font-ds-proj/artifacts/font-ds/design-system/tokens`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'simple', category: 'spacing', name: 'space-4', value: '24px' }),
      },
    );
    expect(patchSpacingRes.status).toBe(200);

    const updatedArtRes = await fetch(`${baseUrl}/api/projects/font-ds-proj/artifacts/font-ds`);
    const updatedArt = (await updatedArtRes.json()) as ArtifactDetail;
    expect(updatedArt.html).toContain('--ae-accent: #1a73e8;');
    expect(updatedArt.html).toContain('--space-4: 24px;');
    expect(updatedArt.html).toContain('font-size:18px;');

    const updatedTokensFile = await fetch(
      `${baseUrl}/api/projects/font-ds-proj/design-system/file?path=tokens.json&artifactId=font-ds`,
    );
    const updatedTokensPayload = (await updatedTokensFile.json()) as { content: string };
    expect(updatedTokensPayload.content).toContain('#1a73e8');
    expect(updatedTokensPayload.content).toContain('"24px"');
    expect(updatedTokensPayload.content).toContain('"18px"');
  });

  it('enforces 4-layer locks (Design System, Artifact, Frame, Element) and supports PATCH /frames/:frameId', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'lock-proj', name: 'Lock Project' }),
    });

    const twoFrameHtml = `<!doctype html>
<html>
  <body>
    <section data-ae-frame="home" data-title="Home" data-width="1440">
      <header data-dc-id="top-nav"><a href="/">Brand</a></header>
      <main data-dc-id="hero"><h1>Hero Title</h1></main>
    </section>
    <section data-ae-frame="detail" data-title="Detail" data-width="1440">
      <div data-dc-id="detail-card"><p>Initial detail</p></div>
    </section>
    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"accentColor":"#D97757"}/*EDITMODE-END*/;
    </script>
  </body>
</html>`;

    await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Site UI', html: twoFrameHtml }),
    });

    // 1. Artifact lock blocks PUT, PATCH editmode, PATCH frame, DELETE, POST comment, and metadata edits
    const lockArtRes = await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    });
    expect(lockArtRes.status).toBe(200);
    expect(await lockArtRes.json()).toMatchObject({ meta: { locked: true } });

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: twoFrameHtml }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/editmode`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ edits: { accentColor: '#000' } }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/frames/detail`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: '<div>Blocked</div>' }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/comments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            anchor: { frameId: 'home', xRatio: 0.5, yRatio: 0.5 },
            body: 'Blocked comment',
          }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Renamed While Locked' }),
        })
      ).status,
    ).toBe(423);

    // MCP client cannot mutate lock state
    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Antielement-Client': 'antigravity-mcp',
          },
          body: JSON.stringify({ locked: false }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/locks`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Antielement-Client': 'antigravity-mcp',
          },
          body: JSON.stringify({ frames: [], elements: [] }),
        })
      ).status,
    ).toBe(403);

    // Unlock artifact
    const unlockArtRes = await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: false }),
    });
    expect(unlockArtRes.status).toBe(200);

    // 2. Frame lock & locks.updated WS + PATCH /frames/:frameId
    const { ws, events } = await connectWs(baseUrl);
    try {
      const putLocksRes = await fetch(
        `${baseUrl}/api/projects/lock-proj/artifacts/site-ui/locks`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            frames: ['home'],
            elements: [
              {
                frameId: 'detail',
                dcId: 'detail-card',
                selector: '[data-dc-id="detail-card"]',
                label: 'Detail Card',
                lockedAt: '2026-12-07T00:00:00Z',
              },
            ],
          }),
        },
      );
      expect(putLocksRes.status).toBe(200);
      const locksEv = await waitForEvent(
        events,
        (e) => e.type === 'locks.updated' && e.artifactId === 'site-ui',
      );
      expect(locksEv).toMatchObject({
        type: 'locks.updated',
        locks: { frames: ['home'] },
      });
    } finally {
      ws.close();
    }

    // Modifying locked frame via PUT or PATCH /frames/home -> 423
    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: twoFrameHtml.replace('Hero Title', 'Hacked Hero') }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/frames/home`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: '<main>New Home</main>' }),
        })
      ).status,
    ).toBe(423);

    // Commenting on locked frame or locked element -> 423
    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/comments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            anchor: { frameId: 'home', xRatio: 0.2, yRatio: 0.2 },
            body: 'Cannot comment on locked page',
          }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/comments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            anchor: {
              frameId: 'detail',
              dcId: 'detail-card',
              selector: '[data-dc-id="detail-card"]',
              xRatio: 0.4,
              yRatio: 0.4,
            },
            body: 'Cannot comment on locked element',
          }),
        })
      ).status,
    ).toBe(423);

    // Modifying locked element inside unlocked frame "detail" -> 423
    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/site-ui/frames/detail`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            html: '<div data-dc-id="detail-card"><p>Mutated locked card</p></div>',
          }),
        })
      ).status,
    ).toBe(423);

    // Modifying sibling content inside unlocked frame "detail" while keeping locked element intact -> 200
    const validDetailPatch = await fetch(
      `${baseUrl}/api/projects/lock-proj/artifacts/site-ui/frames/detail`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: '<div data-dc-id="detail-card"><p>Initial detail</p></div><footer>Added footer</footer>',
          title: 'Detail Updated',
        }),
      },
    );
    expect(validDetailPatch.status).toBe(200);

    // Appending a new frame via PATCH /frames/pricing?createIfMissing=true preserves locked frame & EDITMODE
    const appendFrameRes = await fetch(
      `${baseUrl}/api/projects/lock-proj/artifacts/site-ui/frames/pricing`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: '<div data-dc-id="pricing-grid">Pricing Plans</div>',
          title: 'Pricing',
          width: 1440,
          createIfMissing: true,
        }),
      },
    );
    expect(appendFrameRes.status).toBe(200);
    expect(await appendFrameRes.json()).toMatchObject({
      frameId: 'pricing',
      created: true,
      editModeDefaults: { accentColor: '#D97757' },
    });

    // 3. Design System artifact lock syncs manifest.designSystemLocked and blocks all DS writes
    await fetch(`${baseUrl}/api/projects/lock-proj/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'core-ds',
        title: 'Lockable DS',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#c86446', usage: 'Accent' }] },
        },
        readme: '# Lockable DS',
      }),
    });

    const lockDsRes = await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/core-ds`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    });
    expect(lockDsRes.status).toBe(200);

    const dsMdRes = await fetch(`${baseUrl}/api/projects/lock-proj/design-system`);
    expect(await dsMdRes.json()).toMatchObject({ locked: true });

    const dsPkgStateRes = await fetch(
      `${baseUrl}/api/projects/lock-proj/artifacts/core-ds/design-system`,
    );
    expect(await dsPkgStateRes.json()).toMatchObject({ locked: true });

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/design-system`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: '# Overwrite attempt' }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/design-system/package`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: 'core-ds',
            tokens: { color: { tokens: [{ name: 'ae-accent', value: '#000', usage: 'x' }] } },
          }),
        })
      ).status,
    ).toBe(423);

    expect(
      (
        await fetch(`${baseUrl}/api/projects/lock-proj/artifacts/core-ds/design-system/tokens`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'color', name: 'ae-accent', value: '#000' }),
        })
      ).status,
    ).toBe(423);
  });

  it('echoes X-Antielement-Mutation-Id in artifact.updated WS broadcasts for PUT artifact and PATCH design-system tokens', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mut-proj', name: 'Mutation Proj' }),
    });

    await fetch(`${baseUrl}/api/projects/mut-proj/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'mut-ds',
        title: 'Mut DS',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#c86446', usage: 'Accent' }] },
        },
        readme: '# Mut DS\n',
      }),
    });

    const { ws, events } = await connectWs(baseUrl);
    try {
      const putArtRes = await fetch(`${baseUrl}/api/projects/mut-proj/artifacts/page-1`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Mutation-Id': 'mut-art-123',
        },
        body: JSON.stringify({
          title: 'Page 1',
          html: '<section data-ae-frame="main"><h1>Hi</h1></section>',
        }),
      });
      expect(putArtRes.status).toBe(200);

      const artEv = await waitForEvent(
        events,
        (e) => e.type === 'artifact.updated' && e.artifactId === 'page-1',
      );
      expect(artEv).toMatchObject({
        type: 'artifact.updated',
        projectId: 'mut-proj',
        artifactId: 'page-1',
        mutationId: 'mut-art-123',
      });

      const patchTokenRes = await fetch(
        `${baseUrl}/api/projects/mut-proj/artifacts/mut-ds/design-system/tokens`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Antielement-Mutation-Id': 'mut-ds-456',
          },
          body: JSON.stringify({ kind: 'color', name: 'ae-accent', value: '#1a73e8' }),
        },
      );
      expect(patchTokenRes.status).toBe(200);

      const dsArtEv = await waitForEvent(
        events,
        (e) => e.type === 'artifact.updated' && e.artifactId === 'mut-ds',
      );
      expect(dsArtEv).toMatchObject({
        type: 'artifact.updated',
        artifactId: 'mut-ds',
        mutationId: 'mut-ds-456',
      });
    } finally {
      ws.close();
    }
  });

  it('injects, lists, serves with CORS, auto-discovers DS fonts, and removes workspace fonts', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ws-font-proj', name: 'Workspace Font Project' }),
    });

    await fetch(`${baseUrl}/api/projects/ws-font-proj/artifacts/landing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Landing',
        html: '<section data-ae-frame="main"><h1>Font Test</h1></section>',
      }),
    });

    const dsFontPath = path.join(homeDir, 'ds-brand.woff2');
    await fs.writeFile(dsFontPath, Buffer.from('wOF2-ds-brand'));
    await fetch(`${baseUrl}/api/projects/ws-font-proj/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'ws-ds',
        title: 'WS DS',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#1a73e8', usage: 'Accent' }] },
          type: { families: { sans: "'DS Brand', sans-serif" }, groups: [] },
        },
        fonts: [{ family: 'DS Brand', sourcePath: dsFontPath, weight: '400' }],
        readme: '# DS\n',
      }),
    });

    // Bind ws-ds explicitly to `landing` (Explicit Opt-In DS policy: unbound canvases stay isolated from DS fonts)
    const bindDsRes = await fetch(`${baseUrl}/api/projects/ws-font-proj/artifacts/landing/refs`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refs: [{ artifactId: 'ws-ds', kind: 'design-system', alias: 'ds' }],
      }),
    });
    expect(bindDsRes.status).toBe(200);

    const localFontPath = path.join(homeDir, 'editorial-display.woff2');
    await fs.writeFile(localFontPath, Buffer.from('wOF2-editorial-display'));

    const { ws, events } = await connectWs(baseUrl);
    try {
      // Inject project-scoped fonts (sourcePath + googleFont)
      const projInjectRes = await fetch(`${baseUrl}/api/projects/ws-font-proj/fonts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'project',
          fonts: [
            {
              family: 'Editorial Display',
              label: 'Title Candidate',
              fallback: 'serif',
              sourcePath: localFontPath,
              weight: '400 700',
            },
            {
              googleFont: 'Noto Serif SC',
              weights: '400;600;700',
              fallback: 'serif',
              note: 'Chinese editorial serif',
            },
          ],
        }),
      });
      expect(projInjectRes.status).toBe(200);
      const projInjectJson = (await projInjectRes.json()) as {
        injected: Array<{ id: string; family: string; kind: string; fileUrl?: string; cssUrl?: string }>;
      };
      expect(projInjectJson.injected).toHaveLength(2);
      expect(projInjectJson.injected[0]?.fileUrl).toContain('/api/projects/ws-font-proj/fonts/files/');
      expect(projInjectJson.injected[1]?.cssUrl).toContain('fonts.googleapis.com/css2?family=Noto+Serif+SC');

      const wsEv1 = await waitForEvent(
        events,
        (e) => e.type === 'fonts.updated' && e.projectId === 'ws-font-proj' && e.scope === 'project',
      );
      expect(wsEv1).toMatchObject({ type: 'fonts.updated', scope: 'project' });

      // Inject artifact-scoped font via contentBase64
      const artInjectRes = await fetch(`${baseUrl}/api/projects/ws-font-proj/fonts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'artifact',
          artifactId: 'landing',
          fonts: [
            {
              id: 'art-mono',
              family: 'Art Mono',
              fallback: 'monospace',
              contentBase64: Buffer.from('wOF2-art-mono').toString('base64'),
              file: 'art-mono.woff2',
            },
          ],
        }),
      });
      expect(artInjectRes.status).toBe(200);
      const artInjectJson = (await artInjectRes.json()) as {
        injected: Array<{ id: string; scope: string; fileUrl?: string }>;
      };
      expect(artInjectJson.injected[0]?.fileUrl).toContain(
        '/api/projects/ws-font-proj/artifacts/landing/fonts/files/art-mono.woff2',
      );

      // List fonts with artifactId includes artifact + project + design-system fonts
      const listRes = await fetch(
        `${baseUrl}/api/projects/ws-font-proj/fonts?artifactId=landing`,
      );
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        fonts: Array<{ id: string; family: string; scope: string; fileUrl?: string }>;
        builtinFonts?: Array<{ id: string; family: string; language: string; delivery: string }>;
      };
      expect(listJson.fonts.some((f) => f.scope === 'artifact' && f.family === 'Art Mono')).toBe(true);
      expect(listJson.fonts.some((f) => f.scope === 'project' && f.family === 'Editorial Display')).toBe(true);
      expect(listJson.fonts.some((f) => f.scope === 'project' && f.family === 'Noto Serif SC')).toBe(true);
      expect(listJson.builtinFonts?.some((f) => f.family === 'Inter' && f.delivery === 'bundled')).toBe(true);
      expect(listJson.builtinFonts?.some((f) => f.family === 'MiSans' && f.delivery === 'cdn')).toBe(true);
      const dsEntry = listJson.fonts.find((f) => f.scope === 'design-system' && f.family === 'DS Brand');
      expect(dsEntry?.fileUrl).toContain('/api/projects/ws-font-proj/design-system/fonts/files/');

      // Binary serving includes CORS header
      const binRes = await fetch(artInjectJson.injected[0]!.fileUrl!);
      expect(binRes.status).toBe(200);
      expect(binRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(binRes.headers.get('content-type')).toBe('font/woff2');
      expect(Buffer.from(await binRes.arrayBuffer()).toString()).toBe('wOF2-art-mono');

      // Delete artifact font
      const delRes = await fetch(
        `${baseUrl}/api/projects/ws-font-proj/fonts/art-mono?scope=artifact&artifactId=landing`,
        { method: 'DELETE' },
      );
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toMatchObject({ deleted: true, scope: 'artifact' });

      // Binary should now be 404
      const binAfterDel = await fetch(artInjectJson.injected[0]!.fileUrl!);
      expect(binAfterDel.status).toBe(404);
    } finally {
      ws.close();
    }
  });

  it('persists CSS font stack and copies matched workspace binary font into design-system/fonts/ when patching DS type token', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();
    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ds-font-sync', name: 'DS Font Sync' }),
    });

    await fetch(`${baseUrl}/api/projects/ds-font-sync/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'core-ds',
        title: 'Core DS',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#c86446', usage: 'Accent' }] },
          type: {
            families: { sans: "'Inter', sans-serif" },
            groups: [
              {
                name: 'Editorial',
                family: 'sans',
                styles: [{ name: 'headline', fontSize: '32px', lineHeight: '40px', fontWeight: 600 }],
              },
            ],
          },
        },
        readme: '# Core DS\n',
      }),
    });

    const fontFile = path.join(homeDir, 'editorial-display.woff2');
    await fs.writeFile(fontFile, Buffer.from('wOF2-editorial-ds'));
    await fetch(`${baseUrl}/api/projects/ds-font-sync/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [{ family: 'Editorial Display', sourcePath: fontFile, fallback: 'serif' }],
      }),
    });

    const patchRes = await fetch(
      `${baseUrl}/api/projects/ds-font-sync/artifacts/core-ds/design-system/tokens`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'type',
          groupName: 'Editorial',
          styleName: 'headline',
          family: '"Editorial Display", serif',
        }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as {
      package: {
        files: Array<{ path: string; kind: string }>;
        tokens?: {
          type?: {
            families?: Record<string, string>;
            fonts?: Array<{ family: string; file?: string }>;
          };
        };
      };
    };
    expect(patchJson.package.tokens?.type?.families?.['editorial-display']).toBe(
      '"Editorial Display", serif',
    );
    expect(
      patchJson.package.tokens?.type?.fonts?.some(
        (f) => f.family === 'Editorial Display' && f.file === 'fonts/editorial-display.woff2',
      ),
    ).toBe(true);
    expect(
      patchJson.package.files.some((f) => f.path === 'fonts/editorial-display.woff2' && f.kind === 'font'),
    ).toBe(true);

    const dsArtRes = await fetch(`${baseUrl}/api/projects/ds-font-sync/artifacts/core-ds`);
    const dsArt = (await dsArtRes.json()) as ArtifactDetail;
    expect(dsArt.html).toContain('font-family: "Editorial Display"');
    expect(dsArt.html).toContain('--font-editorial-display: "Editorial Display", serif;');
  });

  it('exposes user styleOverrides in GET artifact, auto-preserves them on MCP writes, and allows explicit reset', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'override-proj', name: 'Override Project' }),
    });

    const htmlWithUserEdit = `<!doctype html><html><head>
<style id="ae-style-overrides" data-ae-overrides="1">
[data-ae-frame="hero"] [data-dc-id="headline"] {
  font-size: 48px !important;
  color: #c86446 !important;
}
</style>
</head><body><section data-ae-frame="hero" data-title="Hero"><h1 data-dc-id="headline">Original</h1></section></body></html>`;

    // Desktop saves user manual style edit
    await fetch(`${baseUrl}/api/projects/override-proj/artifacts/landing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Landing', html: htmlWithUserEdit }),
    });

    // 1. GET returns parsed styleOverrides
    const detail = (await (
      await fetch(`${baseUrl}/api/projects/override-proj/artifacts/landing`)
    ).json()) as ArtifactDetail;
    expect(detail.styleOverrides).toEqual([
      {
        frameId: 'hero',
        selector: '[data-dc-id="headline"]',
        cssSelector: '[data-ae-frame="hero"] [data-dc-id="headline"]',
        properties: { 'font-size': '48px', color: '#c86446' },
      },
    ]);

    // 2. MCP upsert omitting <style data-ae-overrides="1"> auto-preserves user manual edits
    const mcpRewriteHtml = `<!doctype html><html><head></head><body><section data-ae-frame="hero" data-title="Hero"><h1 data-dc-id="headline">Updated Copy</h1><p>New subtitle</p></section></body></html>`;
    const mcpPutRes = await fetch(`${baseUrl}/api/projects/override-proj/artifacts/landing`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'antigravity-mcp',
      },
      body: JSON.stringify({ html: mcpRewriteHtml }),
    });
    expect(mcpPutRes.status).toBe(200);
    expect(await mcpPutRes.json()).toMatchObject({ preservedStyleOverridesCount: 1 });

    const afterMcp = (await (
      await fetch(`${baseUrl}/api/projects/override-proj/artifacts/landing`)
    ).json()) as ArtifactDetail;
    expect(afterMcp.html).toContain('Updated Copy');
    expect(afterMcp.html).toContain('data-ae-overrides="1"');
    expect(afterMcp.styleOverrides).toHaveLength(1);
    expect(afterMcp.styleOverrides?.[0]?.properties).toEqual({
      'font-size': '48px',
      color: '#c86446',
    });

    // 3. Explicit preserveStyleOverrides: false from MCP allows discarding overrides when requested
    const mcpClearRes = await fetch(`${baseUrl}/api/projects/override-proj/artifacts/landing`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'antigravity-mcp',
      },
      body: JSON.stringify({ html: mcpRewriteHtml, preserveStyleOverrides: false }),
    });
    expect(mcpClearRes.status).toBe(200);
    expect(await mcpClearRes.json()).toMatchObject({ preservedStyleOverridesCount: 0 });

    const afterClear = (await (
      await fetch(`${baseUrl}/api/projects/override-proj/artifacts/landing`)
    ).json()) as ArtifactDetail;
    expect(afterClear.styleOverrides).toEqual([]);
    expect(afterClear.html).not.toContain('data-ae-overrides="1"');
  });

  it('compresses artifacts into zip archives, prunes thumbnail caches, enforces 409/423 guards, and restores losslessly', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'arch-proj', name: 'Archive Project' }),
    });

    const largeHtml = `<!doctype html>
<html>
  <body>
    <section data-ae-frame="main" data-title="Main" data-width="1440">
      ${'<div class="card"><h2>Design exploration card</h2><p>Repeated structured content for high compression ratio.</p></div>\n'.repeat(160)}
    </section>
    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"accentColor":"#D97757"}/*EDITMODE-END*/;
    </script>
  </body>
</html>`;

    await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Hero V1', html: largeHtml, pinned: true }),
    });

    // Add a comment, a frame lock, and an artifact-scoped font to verify full directory round-trip
    await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        anchor: { frameId: 'main', xRatio: 0.25, yRatio: 0.4 },
        body: 'Keep this spacing',
      }),
    });
    await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/locks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frames: ['main'], elements: [] }),
    });
    await fetch(`${baseUrl}/api/projects/arch-proj/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'artifact',
        artifactId: 'hero-v1',
        fonts: [{ family: 'Test Mono', contentBase64: Buffer.from('wOF2-test-font').toString('base64') }],
      }),
    });

    // Seed a cached thumbnail file for this artifact and another artifact
    const thumbDir = getThumbnailCacheDir(homeDir);
    await fs.mkdir(thumbDir, { recursive: true });
    const targetThumb = path.join(
      thumbDir,
      `${getThumbnailArtifactPrefix('arch-proj', 'hero-v1')}abc123_1440x900.jpg`,
    );
    const otherThumb = path.join(
      thumbDir,
      `${getThumbnailArtifactPrefix('arch-proj', 'other-art')}def456_1440x900.jpg`,
    );
    await fs.writeFile(targetThumb, Buffer.from('fake-jpeg-data'));
    await fs.writeFile(otherThumb, Buffer.from('other-jpeg-data'));

    // Locked artifact cannot be archived (423)
    await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    });
    const lockedArchiveRes = await fetch(
      `${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/archive`,
      { method: 'POST' },
    );
    expect(lockedArchiveRes.status).toBe(423);

    // Unlock and archive
    await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: false }),
    });

    const archiveRes = await fetch(
      `${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/archive`,
      { method: 'POST' },
    );
    expect(archiveRes.status).toBe(200);
    const archiveJson = (await archiveRes.json()) as ArchiveArtifactResult;
    expect(archiveJson.meta.archived).toBe(true);
    expect(archiveJson.meta.archivedAt).toBeTruthy();
    expect(archiveJson.originalBytes).toBeGreaterThan(10_000);
    expect(archiveJson.compressedBytes).toBeLessThan(archiveJson.originalBytes / 3);
    expect(archiveJson.savedBytes).toBe(archiveJson.originalBytes - archiveJson.compressedBytes);

    // Expanded dir removed, zip created, only target artifact thumbnail removed
    const expandedExists = await fs
      .stat(getArtifactDir('arch-proj', 'hero-v1', homeDir))
      .then(() => true)
      .catch(() => false);
    const archiveExists = await fs
      .stat(getArtifactArchivePath('arch-proj', 'hero-v1', homeDir))
      .then(() => true)
      .catch(() => false);
    const targetThumbExists = await fs
      .stat(targetThumb)
      .then(() => true)
      .catch(() => false);
    const otherThumbExists = await fs
      .stat(otherThumb)
      .then(() => true)
      .catch(() => false);
    expect(expandedExists).toBe(false);
    expect(archiveExists).toBe(true);
    expect(targetThumbExists).toBe(false);
    expect(otherThumbExists).toBe(true);

    // Archived artifact rejects GET, PUT, PATCH, comments, locks, and /api/studio/open with 409
    expect((await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`)).status).toBe(409);
    expect(
      (
        await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: '<html></html>' }),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Should Fail' }),
        })
      ).status,
    ).toBe(409);
    expect(
      (await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/comments`)).status,
    ).toBe(409);
    expect(
      (await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/locks`)).status,
    ).toBe(409);
    expect(
      (
        await fetch(`${baseUrl}/api/studio/open`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: 'arch-proj', artifactId: 'hero-v1' }),
        })
      ).status,
    ).toBe(409);

    // Unarchive restores HTML, comments, locks, fonts, and cleans up zip archive
    const unarchiveRes = await fetch(
      `${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/unarchive`,
      { method: 'POST' },
    );
    expect(unarchiveRes.status).toBe(200);
    const unarchiveJson = (await unarchiveRes.json()) as { meta: ProjectManifest['artifacts'][number] };
    expect(unarchiveJson.meta.archived).toBeUndefined();
    expect(unarchiveJson.meta.archivedAt).toBeUndefined();
    expect(unarchiveJson.meta.archiveCompressedBytes).toBeUndefined();
    expect(unarchiveJson.meta.pinned).toBe(true);

    const archiveStillExists = await fs
      .stat(getArtifactArchivePath('arch-proj', 'hero-v1', homeDir))
      .then(() => true)
      .catch(() => false);
    expect(archiveStillExists).toBe(false);

    const restoredRes = await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`);
    expect(restoredRes.status).toBe(200);
    const restoredDetail = (await restoredRes.json()) as ArtifactDetail;
    expect(restoredDetail.html).toBe(largeHtml);
    expect(restoredDetail.comments).toHaveLength(1);
    expect(restoredDetail.comments[0]?.body).toBe('Keep this spacing');
    expect(restoredDetail.locks.frames).toEqual(['main']);

    const restoredFontsRes = await fetch(
      `${baseUrl}/api/projects/arch-proj/fonts?artifactId=hero-v1`,
    );
    expect(restoredFontsRes.status).toBe(200);
    const restoredFonts = (await restoredFontsRes.json()) as {
      fonts: Array<{ family: string; scope: string }>;
    };
    expect(
      restoredFonts.fonts.some((f) => f.family === 'Test Mono' && f.scope === 'artifact'),
    ).toBe(true);

    // Re-archive and directly delete archived artifact (removes zip + manifest entry)
    const reArchiveRes = await fetch(
      `${baseUrl}/api/projects/arch-proj/artifacts/hero-v1/archive`,
      { method: 'POST' },
    );
    expect(reArchiveRes.status).toBe(200);
    const deleteRes = await fetch(`${baseUrl}/api/projects/arch-proj/artifacts/hero-v1`, {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(200);
    const zipAfterDelete = await fs
      .stat(getArtifactArchivePath('arch-proj', 'hero-v1', homeDir))
      .then(() => true)
      .catch(() => false);
    expect(zipAfterDelete).toBe(false);
  });

  it('automatically increments to the next free port when preferred ports are occupied', async () => {
    expect(buildPortCandidates(47821, 3)).toEqual([47821, 47822, 47823, 47824, 0]);
    expect(buildPortCandidates(0, 5)).toEqual([0]);
    expect(isPortConflictError(Object.assign(new Error('in use'), { code: 'EADDRINUSE' }))).toBe(true);
    expect(isPortConflictError(Object.assign(new Error('excluded'), { code: 'EACCES' }))).toBe(true);
    expect(isPortConflictError(Object.assign(new Error('other'), { code: 'EINVAL' }))).toBe(false);
    expect(isAntielementDaemonHealthPayload({ ok: true, service: 'antielement-daemon' })).toBe(true);
    expect(isAntielementDaemonHealthPayload({ ok: true, status: 'other-service' })).toBe(false);

    // Reserve two consecutive ports on 127.0.0.1 to simulate port conflicts.
    const blocker1 = net.createServer();
    await new Promise<void>((resolve, reject) => {
      blocker1.once('error', reject);
      blocker1.listen(0, '127.0.0.1', () => resolve());
    });
    const basePort = (blocker1.address() as net.AddressInfo).port;
    const blocker2 = net.createServer();
    let blocker2Listening = false;
    try {
      await new Promise<void>((resolve, reject) => {
        blocker2.once('error', reject);
        blocker2.listen(basePort + 1, '127.0.0.1', () => {
          blocker2Listening = true;
          resolve();
        });
      });
    } catch {
      // basePort + 1 was already occupied by something else, which still exercises skipping it!
    }

    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-port-fallback-'));
    tempDirs.push(homeDir);
    try {
      const daemon = await startDaemon({ port: basePort, homeDir, portFallbackCount: 10 });
      daemons.push(daemon);

      expect(daemon.info.port).toBeGreaterThanOrEqual(basePort + 2);
      const savedInfo = await readDaemonInfo(homeDir);
      expect(savedInfo?.port).toBe(daemon.info.port);

      const healthRes = await fetch(`http://${daemon.info.host}:${daemon.info.port}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toMatchObject({
        ok: true,
        service: 'antielement-daemon',
        port: daemon.info.port,
      });

      const { ws } = await connectWs(`http://${daemon.info.host}:${daemon.info.port}`);
      ws.close();
    } finally {
      await new Promise<void>((resolve) => blocker1.close(() => resolve()));
      if (blocker2Listening) {
        await new Promise<void>((resolve) => blocker2.close(() => resolve()));
      }
    }
  });

  it('tracks live MCP clients by PID and broadcasts mcp.connected / mcp.disconnected', async () => {
    const { baseUrl } = await setupTestDaemon();
    const { ws, events } = await connectWs(baseUrl);
    try {
      const hbRes = await fetch(`${baseUrl}/healthz`, {
        headers: {
          'X-Antielement-Client': 'antigravity-mcp',
          'X-Antielement-Mcp-Pid': String(process.pid),
          'X-Antielement-Mcp-Version': '0.1.5',
        },
      });
      expect(hbRes.status).toBe(200);
      const hbJson = (await hbRes.json()) as {
        mcpLastSeenAt: string | null;
        mcpActiveCount: number;
      };
      expect(typeof hbJson.mcpLastSeenAt).toBe('string');
      expect(hbJson.mcpActiveCount).toBe(1);

      const connectedEv = await waitForEvent(events, (e) => e.type === 'mcp.connected');
      expect(connectedEv.type).toBe('mcp.connected');

      const discRes = await fetch(`${baseUrl}/api/mcp/disconnect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Client': 'antigravity-mcp',
          'X-Antielement-Mcp-Pid': String(process.pid),
        },
        body: JSON.stringify({ pid: process.pid }),
      });
      expect(discRes.status).toBe(200);
      expect(await discRes.json()).toMatchObject({ ok: true, activeClients: 0 });

      const disconnectedEv = await waitForEvent(events, (e) => e.type === 'mcp.disconnected');
      expect(disconnectedEv.type).toBe('mcp.disconnected');

      const afterHealth = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
        mcpLastSeenAt: string | null;
        mcpActiveCount: number;
      };
      expect(afterHealth.mcpLastSeenAt).toBeNull();
      expect(afterHealth.mcpActiveCount).toBe(0);
    } finally {
      ws.close();
    }
  });

  it('serves /capture-client.js and /capture-picker.js and broadcasts studio.openArtifact on capture-snapshot openInStudio', async () => {
    const { daemon, baseUrl, homeDir } = await setupTestDaemon();
    const { ws, events } = await connectWs(baseUrl);
    try {
      const clientRes = await fetch(`${baseUrl}/capture-client.js`);
      expect(clientRes.status).toBe(200);
      expect(clientRes.headers.get('content-type')).toContain('javascript');
      const clientJs = await clientRes.text();
      expect(clientJs).toContain('window.__aeCaptureToStudio');
      expect(clientJs).toContain('window.__antielementCapture');
      expect(clientJs).toContain('openInStudio');
      expect(clientJs).toContain(baseUrl);

      const pickerRes = await fetch(`${baseUrl}/capture-picker.js`);
      expect(pickerRes.status).toBe(200);
      expect(pickerRes.headers.get('content-type')).toContain('javascript');
      const pickerJs = await pickerRes.text();
      expect(pickerJs).toContain('ae-capture-picker-host');
      expect(pickerJs).toContain('data-ae-ignore');
      expect(pickerJs).toContain(baseUrl);

      const createProj = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'picker-proj', name: 'Picker Project' }),
      });
      expect(createProj.status).toBe(201);

      const snapRes = await fetch(
        `${baseUrl}/api/projects/picker-proj/artifacts/from-picker/capture-snapshot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'From Picker',
            openInStudio: true,
            snapshot: {
              pageTitle: 'Live Page',
              finalUrl: 'http://localhost:3000/orders',
              viewportWidth: 1440,
              viewportHeight: 900,
              scrollHeight: 1200,
              capturedCss: '.pill { color: #222; }',
              rootHtml: '<main data-dc-id="orders-root"><div class="pill">Orders</div></main>',
            },
          }),
        },
      );
      expect(snapRes.status).toBe(200);
      const snapJson = (await snapRes.json()) as {
        artifactId: string;
        baselineLocked: boolean;
        proposalFrameId: string;
      };
      expect(snapJson.artifactId).toBe('from-picker');
      expect(snapJson.baselineLocked).toBe(true);
      expect(snapJson.proposalFrameId).toBe('proposal');

      const openEv = await waitForEvent(
        events,
        (e) =>
          e.type === 'studio.openArtifact' &&
          e.projectId === 'picker-proj' &&
          e.artifactId === 'from-picker',
      );
      expect(openEv.type).toBe('studio.openArtifact');

      // #5 / R2 #3: Cross-origin untrusted website AND Origin: null without sessionToken cannot mutate project or trust settings (403)
      const csrfRes = await fetch(`${baseUrl}/api/projects/picker-proj`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ workspacePath: '/tmp/untrusted' }),
      });
      expect(csrfRes.status).toBe(403);

      const nullOriginNoToken = await fetch(`${baseUrl}/api/projects/picker-proj`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'null',
        },
        body: JSON.stringify({ name: 'Hijacked' }),
      });
      expect(nullOriginNoToken.status).toBe(403);

      // R4 #3: Public daemon.json must NOT leak sessionToken/controlToken; Electron main reads sessionToken from 0o600 daemon-control.json
      const publicDiskInfo = await readDaemonInfo(homeDir);
      expect(publicDiskInfo?.sessionToken).toBeUndefined();
      const controlSecret = await readDaemonControlSecret(homeDir);
      expect(controlSecret?.sessionToken).toBe(daemon.info.sessionToken);

      // Electron dev-mode Origin (http://localhost:5173) WITH sessionToken from daemon-control.json succeeds on GET & PUT
      const devModeGetTrust = await fetch(`${baseUrl}/api/studio/trusted-workspaces`, {
        headers: {
          Origin: 'http://localhost:5173',
          'X-Antielement-Token': controlSecret!.sessionToken!,
        },
      });
      expect(devModeGetTrust.status).toBe(200);

      // Origin: null WITH valid Desktop sessionToken succeeds
      const nullOriginWithToken = await fetch(`${baseUrl}/api/studio/trusted-workspaces`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'null',
          'X-Antielement-Token': daemon.info.sessionToken!,
        },
        body: JSON.stringify({ workspacePath: homeDir, trusted: true }),
      });
      expect(nullOriginWithToken.status).toBe(200);

      // R3 #3: Ordinary local dev webpage Origin (http://localhost:3000) WITHOUT Desktop sessionToken is rejected (403)
      const localhostNoTokenPut = await fetch(`${baseUrl}/api/studio/trusted-workspaces`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
        },
        body: JSON.stringify({ workspacePath: '/tmp/untrusted-local', trusted: true }),
      });
      expect(localhostNoTokenPut.status).toBe(403);
      const localhostNoTokenGet = await fetch(`${baseUrl}/api/studio/trusted-workspaces`, {
        headers: { Origin: 'http://localhost:3000' },
      });
      expect(localhostNoTokenGet.status).toBe(403);

      // R3 #3: Revoking a child directory under a trusted parent records it in deniedWorkspaces
      const childDir = path.join(homeDir, 'untrusted-child');
      const revokeChildRes = await fetch(`${baseUrl}/api/studio/trusted-workspaces`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:5173',
          'X-Antielement-Token': daemon.info.sessionToken!,
        },
        body: JSON.stringify({ workspacePath: childDir, trusted: false }),
      });
      expect(revokeChildRes.status).toBe(200);
      const revokeChildJson = (await revokeChildRes.json()) as {
        trustedWorkspaces: string[];
        deniedWorkspaces: string[];
      };
      expect(revokeChildJson.deniedWorkspaces.length).toBe(1);

      // MCP client cannot modify workspace trust (403)
      const mcpTrustRes = await fetch(`${baseUrl}/api/studio/trusted-workspaces`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Client': 'antigravity-mcp',
        },
        body: JSON.stringify({ workspacePath: '/tmp/evil-repo', trusted: true }),
      });
      expect(mcpTrustRes.status).toBe(403);

      // Cross-origin GET /api/projects returns only minimal { id, name } picker fields
      const crossOriginProjectsRes = await fetch(`${baseUrl}/api/projects`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(crossOriginProjectsRes.status).toBe(200);
      const crossOriginProjects = (await crossOriginProjectsRes.json()) as {
        projects: Array<Record<string, unknown>>;
      };
      expect(crossOriginProjects.projects.length).toBeGreaterThan(0);
      expect(Object.keys(crossOriginProjects.projects[0]!).sort()).toEqual(['id', 'name']);

      // Cross-origin capture-snapshot cannot force onConflict: 'overwrite' (forced to 'unique')
      const crossOriginOverwriteRes = await fetch(
        `${baseUrl}/api/projects/picker-proj/artifacts/from-picker/capture-snapshot`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({
            onConflict: 'overwrite',
            snapshot: {
              pageTitle: 'Evil Overwrite Attempt',
              finalUrl: 'https://evil.example/p',
              viewportWidth: 1440,
              viewportHeight: 900,
              scrollHeight: 900,
              capturedCss: '',
              rootHtml: '<main data-dc-id="evil">Attempt</main>',
            },
          }),
        },
      );
      expect(crossOriginOverwriteRes.status).toBe(200);
      const crossOriginSnapJson = (await crossOriginOverwriteRes.json()) as { artifactId: string };
      expect(crossOriginSnapJson.artifactId).toBe('from-picker-2');

      // #6 Large 5.5 MiB snapshot imported as dual-frame (~11 MiB) can still be saved back without 413
      const bigInlinePayload = 'A'.repeat(5_500_000);
      const bigSnapRes = await fetch(
        `${baseUrl}/api/projects/picker-proj/artifacts/large-snap/capture-snapshot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Large Snap',
            createProposalFrame: true,
            lockBaseline: false,
            snapshot: {
              pageTitle: 'Big Page',
              finalUrl: 'http://localhost:3000/big',
              viewportWidth: 1440,
              viewportHeight: 900,
              scrollHeight: 900,
              capturedCss: '',
              rootHtml: `<main data-dc-id="big-root"><div data-blob="${bigInlinePayload}">Big</div></main>`,
            },
          }),
        },
      );
      expect(bigSnapRes.status).toBe(200);
      const fetchedBig = (await (
        await fetch(`${baseUrl}/api/projects/picker-proj/artifacts/large-snap`)
      ).json()) as ArtifactDetail;
      expect(Buffer.byteLength(fetchedBig.html, 'utf8')).toBeGreaterThan(10_500_000);
      const saveBackRes = await fetch(
        `${baseUrl}/api/projects/picker-proj/artifacts/large-snap`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: fetchedBig.html }),
        },
      );
      expect(saveBackRes.status).toBe(200);
    } finally {
      ws.close();
    }
  }, 15_000);

  it('allocates a unique artifactId on POST /capture with onConflict: unique when existing artifact is locked and broadcasts the new artifactId', async () => {
    const { findChromeExecutable } = await import('./capture.js');
    if (!(await findChromeExecutable())) {
      return;
    }
    const { baseUrl } = await setupTestDaemon();
    const { ws, events } = await connectWs(baseUrl);
    try {
      const createProj = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'cap-uniq-proj', name: 'Capture Unique Project' }),
      });
      expect(createProj.status).toBe(201);

      const plainUpsert = await fetch(`${baseUrl}/api/projects/cap-uniq-proj/artifacts/plain`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Locked Plain',
          html: '<!doctype html><html><body><section data-ae-frame="main"><p>Locked original</p></section></body></html>',
        }),
      });
      expect(plainUpsert.status).toBe(200);
      const lockPlain = await fetch(`${baseUrl}/api/projects/cap-uniq-proj/artifacts/plain`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locked: true }),
      });
      expect(lockPlain.status).toBe(200);

      const httpMod = await import('node:http');
      const fixtureSrv = httpMod.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><title>Plain 2</title></head><body><main id="p2">Unique capture</main></body></html>');
      });
      await new Promise<void>((resolve) => fixtureSrv.listen(0, '127.0.0.1', resolve));
      const fixturePort = (fixtureSrv.address() as { port: number }).port;
      try {
        const capUniqueRes = await fetch(
          `${baseUrl}/api/projects/cap-uniq-proj/artifacts/plain/capture`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: `http://127.0.0.1:${fixturePort}/`,
              onConflict: 'unique',
              waitMs: 50,
            }),
          },
        );
        const capUniqueRaw = await capUniqueRes.text();
        expect(capUniqueRes.status, `capture response: ${capUniqueRaw}`).toBe(200);
        const capUniqueJson = JSON.parse(capUniqueRaw) as { artifactId: string };
        expect(capUniqueJson.artifactId).toBe('plain-2');

        const updatedEv = await waitForEvent(
          events,
          (e) =>
            e.type === 'artifact.updated' &&
            e.projectId === 'cap-uniq-proj' &&
            e.artifactId === 'plain-2',
        );
        expect(updatedEv.artifactId).toBe('plain-2');
        const locksEv = await waitForEvent(
          events,
          (e) =>
            e.type === 'locks.updated' &&
            e.projectId === 'cap-uniq-proj' &&
            e.artifactId === 'plain-2',
        );
        expect(locksEv.artifactId).toBe('plain-2');
      } finally {
        await new Promise<void>((resolve) => fixtureSrv.close(() => resolve()));
      }
    } finally {
      ws.close();
    }
  }, 30_000);

  it('tracks Antigravity and Codex MCP hosts independently, tags activity host, and enforces lock guards for Codex', async () => {
    const { baseUrl } = await setupTestDaemon();
    const { ws, events } = await connectWs(baseUrl);
    try {
      // Create a project + artifact so we can verify activity host + lock guard enforcement.
      const projRes = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'codex-proj', name: 'Codex Project' }),
      });
      expect(projRes.status).toBe(201);

      // Connect both Antigravity and Codex MCP clients concurrently.
      const agyHb = await fetch(`${baseUrl}/healthz`, {
        headers: {
          'X-Antielement-Client': 'antigravity-mcp',
          'X-Antielement-Host': 'antigravity',
          'X-Antielement-Mcp-Pid': String(process.pid),
        },
      });
      expect(agyHb.status).toBe(200);

      const codexHb = await fetch(`${baseUrl}/healthz`, {
        headers: {
          'X-Antielement-Client': 'codex-mcp',
          'X-Antielement-Host': 'codex',
          'X-Antielement-Mcp-Pid': String(process.pid),
        },
      });
      expect(codexHb.status).toBe(200);
      const codexHealth = (await codexHb.json()) as {
        mcpActiveCount: number;
        mcpHosts: Record<'antigravity' | 'codex', { connected: boolean; activeCount: number }>;
      };
      expect(codexHealth.mcpActiveCount).toBe(2);
      expect(codexHealth.mcpHosts.antigravity.connected).toBe(true);
      expect(codexHealth.mcpHosts.codex.connected).toBe(true);

      const codexConnectedEv = await waitForEvent(
        events,
        (e) => e.type === 'mcp.connected' && e.host === 'codex',
      );
      expect(codexConnectedEv.type).toBe('mcp.connected');

      // Codex activity tags host = 'codex'.
      const actRes = await fetch(`${baseUrl}/api/studio/activity`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Client': 'codex-mcp',
          'X-Antielement-Host': 'codex',
        },
        body: JSON.stringify({
          projectId: 'codex-proj',
          phase: 'working',
          message: 'Designing with Codex',
        }),
      });
      expect(actRes.status).toBe(200);
      const actJson = (await actRes.json()) as { activity: { host?: string } | null };
      expect(actJson.activity?.host).toBe('codex');

      // Codex MCP client must also be blocked (403) from mutating project designSystemLocked.
      const lockAttempt = await fetch(`${baseUrl}/api/projects/codex-proj`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Client': 'codex-mcp',
          'X-Antielement-Host': 'codex',
        },
        body: JSON.stringify({ designSystemLocked: false }),
      });
      expect(lockAttempt.status).toBe(403);

      // Disconnecting Codex leaves Antigravity connected.
      const discCodex = await fetch(`${baseUrl}/api/mcp/disconnect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Client': 'codex-mcp',
          'X-Antielement-Host': 'codex',
        },
        body: JSON.stringify({}),
      });
      expect(discCodex.status).toBe(200);
    } finally {
      ws.close();
    }
  });

  it('serializes startup via daemon.lock and recovers stale dead-PID lock files', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-lock-test-'));
    tempDirs.push(homeDir);

    // Pre-plant a stale lock from a guaranteed non-existent PID.
    const lockPath = getDaemonLockPath(homeDir);
    await fs.writeFile(
      lockPath,
      JSON.stringify({ pid: 99999999, token: 'dead', startedAt: new Date().toISOString() }),
      'utf8',
    );

    const releaseFirst = await acquireDaemonStartupLock(homeDir, {
      timeoutMs: 1500,
      pollIntervalMs: 25,
    });

    // Second concurrent acquirer must wait until the first releases.
    let secondAcquired = false;
    const secondPromise = acquireDaemonStartupLock(homeDir, {
      timeoutMs: 1500,
      pollIntervalMs: 25,
    }).then((rel) => {
      secondAcquired = true;
      return rel;
    });

    await new Promise((r) => setTimeout(r, 90));
    expect(secondAcquired).toBe(false);

    await releaseFirst();
    const releaseSecond = await secondPromise;
    expect(secondAcquired).toBe(true);
    await releaseSecond();
  });

  it('evaluates takeover decisions, enforces controlToken on graceful shutdown, and guards instanceId on cleanup', async () => {
    expect(
      shouldTakeOverDaemon({ protocolVersion: 1, version: '0.1.6' }, { protocolVersion: 2, version: '0.1.6' }),
    ).toEqual({ takeover: true, reason: 'protocol-outdated' });
    expect(
      shouldTakeOverDaemon({ protocolVersion: 2, version: '0.1.5' }, { protocolVersion: 2, version: '0.1.6' }),
    ).toEqual({ takeover: true, reason: 'version-outdated' });
    expect(
      shouldTakeOverDaemon({ protocolVersion: 2, version: '0.1.6' }, { protocolVersion: 2, version: '0.1.6' }),
    ).toEqual({ takeover: false });

    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-shutdown-test-'));
    tempDirs.push(homeDir);
    const daemonA = await startDaemon({ port: 0, homeDir, mode: 'desktop-dev' });
    daemons.push(daemonA);
    const baseUrl = `http://${daemonA.info.host}:${daemonA.info.port}`;
    expect(typeof daemonA.info.instanceId).toBe('string');
    expect('controlToken' in daemonA.info).toBe(false);
    expect(daemonA.info.protocolVersion).toBe(DAEMON_PROTOCOL_VERSION);

    // Public daemon.json must never contain controlToken; private daemon-control.json holds it.
    const rawDaemonJson = await fs.readFile(getDaemonInfoPath(homeDir), 'utf8');
    expect(rawDaemonJson).not.toContain('controlToken');
    const controlSecret = await readDaemonControlSecret(homeDir);
    expect(controlSecret).toMatchObject({
      pid: daemonA.info.pid,
      instanceId: daemonA.info.instanceId,
    });
    expect(typeof controlSecret?.controlToken).toBe('string');
    if (process.platform !== 'win32') {
      const secretStat = await fs.stat(getDaemonControlPath(homeDir));
      expect(secretStat.mode & 0o777).toBe(0o600);
    }

    const { ws, events } = await connectWs(baseUrl);
    try {
      // Unauthorized shutdown attempt is rejected with 403 and NEVER falls through to SIGTERM.
      const unauth = await fetch(`${baseUrl}/api/daemon/shutdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Control-Token': 'wrong-token',
        },
        body: JSON.stringify({ reason: 'test' }),
      });
      expect(unauth.status).toBe(403);

      const rejectedTakeover = await requestDaemonShutdown(daemonA.info, {
        homeDir,
        controlToken: 'wrong-token',
        allowLegacySigterm: true,
        timeoutMs: 1000,
      });
      expect(rejectedTakeover.stopped).toBe(false);
      expect(rejectedTakeover.method).toBe('failed');
      expect((await fetch(`${baseUrl}/healthz`)).status).toBe(200);

      // Authorized graceful takeover reads daemon-control.json, broadcasts daemon.replacing, and stops cleanly.
      const shutdownRes = await requestDaemonShutdown(daemonA.info, {
        homeDir,
        reason: 'upgrade-takeover',
        replacedByVersion: '0.2.0',
        timeoutMs: 2500,
      });
      expect(shutdownRes.stopped).toBe(true);
      expect(shutdownRes.method).toBe('http-shutdown');

      const replacingEv = await waitForEvent(events, (e) => e.type === 'daemon.replacing');
      expect(replacingEv.type).toBe('daemon.replacing');
      expect(await readDaemonControlSecret(homeDir)).toBeNull();

      // Instance-guarded removeDaemonInfo never deletes a newer daemon's daemon.json.
      const daemonB = await startDaemon({ port: 0, homeDir, mode: 'desktop-dev' });
      daemons.push(daemonB);
      await removeDaemonInfo(daemonA.info.pid, homeDir, daemonA.info.instanceId);
      const stillPresent = await readDaemonInfo(homeDir);
      expect(stillPresent?.instanceId).toBe(daemonB.info.instanceId);
    } finally {
      ws.close();
    }
  });

  it('tracks multi-instance MCP clients with heartbeat TTL expiry and isolates concurrent host activities', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-ttl-test-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir, mcpClientTtlMs: 550 });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    // Register 2 concurrent Codex MCP instances sharing the same PID.
    await fetch(`${baseUrl}/healthz`, {
      headers: {
        'X-Antielement-Client': 'codex-mcp',
        'X-Antielement-Host': 'codex',
        'X-Antielement-Mcp-Pid': String(process.pid),
        'X-Antielement-Mcp-Instance': 'codex-thread-1',
      },
    });
    const secondHb = await fetch(`${baseUrl}/healthz`, {
      headers: {
        'X-Antielement-Client': 'codex-mcp',
        'X-Antielement-Host': 'codex',
        'X-Antielement-Mcp-Pid': String(process.pid),
        'X-Antielement-Mcp-Instance': 'codex-thread-2',
      },
    });
    const hbJson = (await secondHb.json()) as {
      mcpActiveCount: number;
      mcpHosts: Record<'antigravity' | 'codex', { activeCount: number }>;
      mcpClients: Array<{ host: string; instanceId: string }>;
    };
    expect(hbJson.mcpActiveCount).toBe(2);
    expect(hbJson.mcpHosts.codex.activeCount).toBe(2);
    expect(hbJson.mcpClients.map((c) => c.instanceId).sort()).toEqual([
      'codex-thread-1',
      'codex-thread-2',
    ]);

    // Disconnecting thread-1 keeps thread-2 connected.
    await fetch(`${baseUrl}/api/mcp/disconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'codex-mcp',
        'X-Antielement-Host': 'codex',
        'X-Antielement-Mcp-Instance': 'codex-thread-1',
      },
      body: JSON.stringify({ instanceId: 'codex-thread-1' }),
    });
    const afterOne = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
      mcpHosts: Record<'antigravity' | 'codex', { activeCount: number }>;
    };
    expect(afterOne.mcpHosts.codex.activeCount).toBe(1);

    // Concurrent host activities remain isolated: Codex finishing does not wipe Antigravity working.
    await fetch(`${baseUrl}/api/studio/activity`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'antigravity-mcp',
        'X-Antielement-Host': 'antigravity',
      },
      body: JSON.stringify({ projectId: 'p1', artifactId: 'a1', phase: 'working', message: 'AGY' }),
    });
    await fetch(`${baseUrl}/api/studio/activity`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'codex-mcp',
        'X-Antielement-Host': 'codex',
      },
      body: JSON.stringify({ projectId: 'p2', artifactId: 'a2', phase: 'working', message: 'Codex' }),
    });
    await fetch(`${baseUrl}/api/studio/activity`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'codex-mcp',
        'X-Antielement-Host': 'codex',
      },
      body: JSON.stringify({ projectId: 'p2', artifactId: 'a2', phase: 'idle' }),
    });
    const liveAct = (await (await fetch(`${baseUrl}/api/studio/activity`)).json()) as {
      activity: { host?: string; projectId: string; phase: string } | null;
    };
    expect(liveAct.activity).toMatchObject({ host: 'antigravity', projectId: 'p1', phase: 'working' });

    // Wait past mcpClientTtlMs so thread-2 expires automatically even though process.pid is alive.
    await new Promise((r) => setTimeout(r, 650));
    const afterTtl = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
      mcpActiveCount: number;
      mcpHosts: Record<'antigravity' | 'codex', { connected: boolean }>;
    };
    expect(afterTtl.mcpActiveCount).toBe(0);
    expect(afterTtl.mcpHosts.codex.connected).toBe(false);
  });

  it('refuses legacy SIGTERM for embedded Electron desktop windows and isolates host error activity', async () => {
    expect(
      isStandaloneDaemonCommandLine('/Applications/vibit.app/Contents/MacOS/vibit --antielement-daemon'),
    ).toBe(false);
    expect(
      isStandaloneDaemonCommandLine('C:\\Program Files\\vibit\\vibit.exe --antielement-daemon'),
    ).toBe(false);
    expect(
      isStandaloneDaemonCommandLine(
        '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
      ),
    ).toBe(false);
    expect(
      isStandaloneDaemonCommandLine(
        'C:\\Program Files\\Antielement Design\\Antielement Design.exe',
      ),
    ).toBe(false);
    expect(
      isStandaloneDaemonCommandLine('/Users/dev/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .'),
    ).toBe(false);
    expect(isStandaloneDaemonCommandLine('node /Users/dev/packages/daemon/dist/index.js')).toBe(true);
    expect(isStandaloneDaemonCommandLine('node /usr/local/bin/antielement-daemon')).toBe(true);

    // Mock a legacy pre-v2 Daemon hosted inside an older Electron desktop window.
    const fakeLegacyPid = 424242;
    const legacyServer = http.createServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            service: 'antielement-daemon',
            pid: fakeLegacyPid,
            port: 0,
            version: '0.1.4',
            startedAt: new Date().toISOString(),
            uptimeMs: 1000,
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => legacyServer.listen(0, '127.0.0.1', () => resolve()));
    const legacyPort = (legacyServer.address() as net.AddressInfo).port;
    try {
      const legacyRes = await requestDaemonShutdown(
        {
          host: '127.0.0.1',
          port: legacyPort,
          pid: fakeLegacyPid,
          startedAt: new Date().toISOString(),
          version: '0.1.4',
        },
        {
          allowLegacySigterm: true,
          inspectProcessCommandFn: async () =>
            '/Applications/Antielement Design.app/Contents/MacOS/Antielement Design',
        },
      );
      expect(legacyRes.stopped).toBe(false);
      expect(legacyRes.method).toBe('legacy-desktop-owner');
      expect(legacyRes.reason).toContain('desktop window');
    } finally {
      await new Promise<void>((resolve) => legacyServer.close(() => resolve()));
    }

    // P2 #3: A failing Codex request must NOT overwrite Antigravity's active working project.
    const { baseUrl } = await setupTestDaemon();
    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'agy-proj', name: 'AGY Project' }),
    });
    await fetch(`${baseUrl}/api/studio/activity`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'antigravity-mcp',
        'X-Antielement-Host': 'antigravity',
      },
      body: JSON.stringify({
        projectId: 'agy-proj',
        artifactId: 'screen-1',
        phase: 'working',
        message: 'Antigravity designing',
      }),
    });

    // Send malformed JSON from Codex to trigger the top-level HTTP error handler.
    const failedCodexReq = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Antielement-Client': 'codex-mcp',
        'X-Antielement-Host': 'codex',
      },
      body: '{invalid-json',
    });
    expect(failedCodexReq.status).toBeGreaterThanOrEqual(400);

    const activityAfterCodexError = (await (await fetch(`${baseUrl}/api/studio/activity`)).json()) as {
      activity: { host?: string; projectId: string; phase: string } | null;
    };
    expect(activityAfterCodexError.activity).toMatchObject({
      host: 'antigravity',
      projectId: 'agy-proj',
      phase: 'working',
    });
  });

  it('drains in-flight artifact/manifest writes before shutdown completes, rejects slow healthz false-stop, and enforces expectedUpdatedAt 409 conflicts', async () => {
    // 1. P1 #1: Graceful takeover waits for an in-flight slow manifest write so no .tmp or missing manifest entry occurs.
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-drain-test-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir, mode: 'standalone' });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    const createProj = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'drain-proj', name: 'Drain Project' }),
    });
    expect(createProj.status).toBe(201);

    // Verify P1 #2 backend support: expectedUpdatedAt rejects stale writes with 409 VERSION_CONFLICT.
    const putV1 = await fetch(`${baseUrl}/api/projects/drain-proj/artifacts/ver-test`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'V1', html: '<html><body>V1</body></html>' }),
    });
    expect(putV1.status).toBe(200);
    const v1Json = (await putV1.json()) as { meta: { updatedAt: string } };

    // Ensure timestamp advances before V2 write.
    await new Promise((r) => setTimeout(r, 15));
    const putV2 = await fetch(`${baseUrl}/api/projects/drain-proj/artifacts/ver-test`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'V2',
        html: '<html><body>V2</body></html>',
        expectedUpdatedAt: v1Json.meta.updatedAt,
      }),
    });
    expect(putV2.status).toBe(200);

    const stalePut = await fetch(`${baseUrl}/api/projects/drain-proj/artifacts/ver-test`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Stale',
        html: '<html><body>Stale</body></html>',
        expectedUpdatedAt: v1Json.meta.updatedAt,
      }),
    });
    expect(stalePut.status).toBe(409);
    expect(await stalePut.json()).toMatchObject({ code: 'VERSION_CONFLICT' });

    // Simulate a 350ms delay on writing manifest.json during an artifact creation, then request takeover mid-write.
    const realRename = fs.rename.bind(fs);
    const manifestPath = path.join(homeDir, 'projects', 'drain-proj', 'manifest.json');
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === manifestPath) {
        await new Promise((r) => setTimeout(r, 350));
      }
      return realRename(oldPath, newPath);
    });

    try {
      const writePromise = fetch(`${baseUrl}/api/projects/drain-proj/artifacts/slow-art`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Slow Write Artifact',
          html: '<!doctype html><html><body>Slow Write</body></html>',
        }),
      });

      await new Promise((r) => setTimeout(r, 50));
      const shutdownStart = Date.now();
      const shutdownPromise = requestDaemonShutdown(daemon.info, {
        homeDir,
        reason: 'upgrade-takeover',
        timeoutMs: 4000,
      });

      // While draining, new non-healthz requests are rejected with 503.
      await new Promise((r) => setTimeout(r, 40));
      const rejectedWhileDraining = await fetch(`${baseUrl}/api/projects`).catch(() => null);
      if (rejectedWhileDraining) {
        expect(rejectedWhileDraining.status).toBe(503);
      }

      const [writeRes, stopRes] = await Promise.all([writePromise, shutdownPromise]);
      const shutdownElapsed = Date.now() - shutdownStart;

      expect(writeRes.status).toBe(200);
      expect(stopRes.stopped).toBe(true);
      expect(stopRes.method).toBe('http-shutdown');
      expect(shutdownElapsed).toBeGreaterThanOrEqual(250);

      // Verify manifest.json recorded slow-art, index.html exists, and NO orphaned .tmp files remain.
      const diskManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ProjectManifest;
      expect(diskManifest.artifacts.some((a) => a.id === 'slow-art')).toBe(true);
      const htmlOnDisk = await fs.readFile(
        path.join(homeDir, 'projects', 'drain-proj', 'artifacts', 'slow-art', 'index.html'),
        'utf8',
      );
      expect(htmlOnDisk).toContain('Slow Write');
      const projectEntries = await fs.readdir(path.join(homeDir, 'projects', 'drain-proj'));
      expect(projectEntries.some((f) => f.endsWith('.tmp'))).toBe(false);
    } finally {
      renameSpy.mockRestore();
    }

    // 2. P1 #3: Slow /healthz (480ms) on a live Daemon must NEVER be mistaken as stopped.
    const slowServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/daemon/shutdown') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'GET' && req.url === '/healthz') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                ok: true,
                service: 'antielement-daemon',
                pid: process.pid,
                protocolVersion: 2,
                instanceId: 'slow-live-inst',
                uptimeMs: 500,
              }),
            );
          }
        }, 480);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => slowServer.listen(0, '127.0.0.1', () => resolve()));
    const slowPort = (slowServer.address() as net.AddressInfo).port;
    try {
      const slowStop = await requestDaemonShutdown(
        {
          host: '127.0.0.1',
          port: slowPort,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          version: '0.1.6',
          protocolVersion: 2,
          instanceId: 'slow-live-inst',
        },
        {
          controlToken: 'test-token',
          timeoutMs: 900,
        },
      );
      expect(slowStop.stopped).toBe(false);
      expect(slowStop.method).toBe('failed');
    } finally {
      slowServer.closeAllConnections?.();
      await new Promise<void>((resolve) => slowServer.close(() => resolve()));
    }
  });

  it('refuses takeover shutdown and keeps Daemon alive when an active write exceeds drainTimeoutMs', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-drain-refuse-'));
    tempDirs.push(homeDir);
    let externalShutdownCount = 0;
    const daemon = await startDaemon({
      port: 0,
      homeDir,
      mode: 'standalone',
      drainTimeoutMs: 500,
      onExternalShutdown: () => {
        externalShutdownCount += 1;
      },
    });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'long-write-proj', name: 'Long Write Project' }),
    });
    expect(projRes.status).toBe(201);

    // Delay manifest.json rename by 900ms (> 500ms drainTimeoutMs) to simulate an 11s write exceeding 10s drain.
    const realRename = fs.rename.bind(fs);
    const manifestPath = path.join(homeDir, 'projects', 'long-write-proj', 'manifest.json');
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === manifestPath) {
        await new Promise((r) => setTimeout(r, 900));
      }
      return realRename(oldPath, newPath);
    });

    try {
      const writePromise = fetch(`${baseUrl}/api/projects/long-write-proj/artifacts/over-budget`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Over Drain Budget',
          html: '<!doctype html><html><body>Over Budget Write</body></html>',
        }),
      });

      await new Promise((r) => setTimeout(r, 50));
      const refusedStop = await requestDaemonShutdown(daemon.info, {
        homeDir,
        reason: 'upgrade-takeover',
        timeoutMs: 2000,
      });

      // Shutdown MUST be refused rather than aborting the in-flight write!
      expect(refusedStop.stopped).toBe(false);
      expect(refusedStop.method).toBe('failed');
      expect(externalShutdownCount).toBe(0);

      // In-flight write finishes cleanly with intact manifest and zero .tmp leftovers.
      const writeRes = await writePromise;
      expect(writeRes.status).toBe(200);

      const diskManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ProjectManifest;
      expect(diskManifest.artifacts.some((a) => a.id === 'over-budget')).toBe(true);
      const htmlOnDisk = await fs.readFile(
        path.join(homeDir, 'projects', 'long-write-proj', 'artifacts', 'over-budget', 'index.html'),
        'utf8',
      );
      expect(htmlOnDisk).toContain('Over Budget Write');
      const entries = await fs.readdir(path.join(homeDir, 'projects', 'long-write-proj'));
      expect(entries.some((f) => f.endsWith('.tmp'))).toBe(false);

      // Daemon stayed healthy with discovery & control secret intact, and now shuts down cleanly once idle.
      const healthAfterRefusal = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
        ok: boolean;
        draining?: boolean;
      };
      expect(healthAfterRefusal.ok).toBe(true);
      expect(healthAfterRefusal.draining).toBeFalsy();
      expect(await readDaemonInfo(homeDir)).not.toBeNull();
      expect(await readDaemonControlSecret(homeDir)).not.toBeNull();

      const cleanStop = await requestDaemonShutdown(daemon.info, {
        homeDir,
        reason: 'upgrade-takeover',
        timeoutMs: 2000,
      });
      expect(cleanStop.stopped).toBe(true);
      expect(cleanStop.method).toBe('http-shutdown');
      await new Promise((r) => setTimeout(r, 30));
      expect(externalShutdownCount).toBe(1);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('waits for writes exceeding drainTimeoutMs to finish cleanly during voluntary daemon.close() (CLI SIGTERM / desktop quit)', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-voluntary-close-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({
      port: 0,
      homeDir,
      mode: 'desktop-dev',
      drainTimeoutMs: 300,
    });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'quit-proj', name: 'Quit Project' }),
    });
    expect(projRes.status).toBe(201);

    // Delay manifest.json rename by 750ms (> 300ms drainTimeoutMs) to simulate an 11s write on SIGTERM/quit.
    const realRename = fs.rename.bind(fs);
    const manifestPath = path.join(homeDir, 'projects', 'quit-proj', 'manifest.json');
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      if (String(newPath) === manifestPath) {
        await new Promise((r) => setTimeout(r, 750));
      }
      return realRename(oldPath, newPath);
    });

    try {
      const writePromise = fetch(`${baseUrl}/api/projects/quit-proj/artifacts/slow-quit-art`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Slow Quit Write',
          html: '<!doctype html><html><body>Persisted Before Exit</body></html>',
        }),
      });

      await new Promise((r) => setTimeout(r, 50));
      const closeStart = Date.now();
      const closePromise = daemon.close();

      const [writeRes] = await Promise.all([writePromise, closePromise]);
      const closeElapsed = Date.now() - closeStart;

      expect(writeRes.status).toBe(200);
      expect(closeElapsed).toBeGreaterThanOrEqual(650);

      const diskManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ProjectManifest;
      expect(diskManifest.artifacts.some((a) => a.id === 'slow-quit-art')).toBe(true);
      const htmlOnDisk = await fs.readFile(
        path.join(homeDir, 'projects', 'quit-proj', 'artifacts', 'slow-quit-art', 'index.html'),
        'utf8',
      );
      expect(htmlOnDisk).toContain('Persisted Before Exit');
      const entries = await fs.readdir(path.join(homeDir, 'projects', 'quit-proj'));
      expect(entries.some((f) => f.endsWith('.tmp'))).toBe(false);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('font-forge isolates Chinese family names, punctuation variants, and custom styles with distinct IDs and names', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-forge-names-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'forge-names', name: 'Forge Naming Isolation' }),
    });

    const prepRes = await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skeletonPreset: 'inter-bold', customText: 'AV' }),
    });
    expect(prepRes.status).toBe(200);
    const job = (await prepRes.json()) as { jobId: string; gridInputPath: string };

    // 1. Two pure-Chinese family names ("晨雾" and "山海") stay isolated in workspace & export ZIPs
    const cn1 = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.jobId, familyName: '晨雾', gridImagePath: job.gridInputPath }),
      })
    ).json()) as { postscriptName: string; injected: Array<{ id: string; file: string }> };
    const cn2 = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.jobId, familyName: '山海', gridImagePath: job.gridInputPath }),
      })
    ).json()) as { postscriptName: string; injected: Array<{ id: string; file: string }> };
    expect(cn1.injected[0]!.id).not.toBe(cn2.injected[0]!.id);
    expect(cn1.injected[0]!.file).not.toBe(cn2.injected[0]!.file);
    expect(cn1.postscriptName).not.toBe(cn2.postscriptName);

    for (const [entry, expectedFamily] of [
      [cn1.injected[0]!, '晨雾'],
      [cn2.injected[0]!, '山海'],
    ] as const) {
      const zipRes = await fetch(
        `${baseUrl}/api/projects/forge-names/fonts/${encodeURIComponent(entry.id)}/export?scope=project`,
      );
      expect(zipRes.status).toBe(200);
      const unzipped = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
      const ttfKey = Object.keys(unzipped).find((k) => k.endsWith('.ttf'))!;
      const woff2Key = Object.keys(unzipped).find((k) => k.endsWith('.woff2'))!;
      expect(loadFontkitFace(unzipped[ttfKey]!).familyName).toBe(expectedFamily);
      expect(loadFontkitFace(unzipped[woff2Key]!).familyName).toBe(expectedFamily);
    }

    // 2. Punctuation variants ("Demo_Sans" vs "Demo Sans") get distinct workspace IDs and do not overwrite
    const ds1 = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.jobId, familyName: 'Demo_Sans', gridImagePath: job.gridInputPath }),
      })
    ).json()) as { injected: Array<{ id: string; family: string }> };
    const ds2 = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: job.jobId, familyName: 'Demo Sans', gridImagePath: job.gridInputPath }),
      })
    ).json()) as { injected: Array<{ id: string; family: string }> };
    expect(ds1.injected[0]!.id).not.toBe(ds2.injected[0]!.id);

    // 3. Same family & weight with distinct styleName ("Regular" vs "Display") stay separate
    const prepHq = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skeletonPreset: 'inter-bold', customText: 'HQ' }),
      })
    ).json()) as { jobId: string; gridInputPath: string };
    const stReg = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: job.jobId,
          familyName: 'StyleSplit',
          styleName: 'Regular',
          gridImagePath: job.gridInputPath,
        }),
      })
    ).json()) as { injected: Array<{ id: string }> };
    const stDisp = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: prepHq.jobId,
          familyName: 'StyleSplit',
          styleName: 'Display',
          gridImagePath: prepHq.gridInputPath,
        }),
      })
    ).json()) as { mergedWithPrevious: boolean; coveredChars: string[]; injected: Array<{ id: string }> };
    expect(stDisp.mergedWithPrevious).toBe(false);
    expect(stDisp.coveredChars).toEqual(['H', 'Q']);
    expect(stDisp.injected[0]!.id).not.toBe(stReg.injected[0]!.id);

    // 4. Weight-only styles (400 vs 700, styleName omitted) get distinct subfamily/PostScript names AND multi-style family ZIP exports both
    const w400 = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: job.jobId,
          familyName: 'Weights',
          weightClass: 400,
          gridImagePath: job.gridInputPath,
        }),
      })
    ).json()) as { styleName: string; postscriptName: string; injected: Array<{ id: string }> };
    const w700 = (await (
      await fetch(`${baseUrl}/api/projects/forge-names/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: job.jobId,
          familyName: 'Weights',
          weightClass: 700,
          gridImagePath: job.gridInputPath,
        }),
      })
    ).json()) as { styleName: string; postscriptName: string; injected: Array<{ id: string }> };
    expect(w400.styleName).toBe('Regular');
    expect(w700.styleName).toBe('Bold');
    expect(w400.postscriptName).toBe('Weights-Regular');
    expect(w700.postscriptName).toBe('Weights-Bold');

    const famZipRes = await fetch(
      `${baseUrl}/api/projects/forge-names/fonts/${encodeURIComponent(w400.injected[0]!.id)}/export?scope=project&includeFamilyStyles=1`,
    );
    expect(famZipRes.status).toBe(200);
    const famZip = unzipSync(new Uint8Array(await famZipRes.arrayBuffer()));
    const ttfNames = Object.keys(famZip).filter((k) => k.endsWith('.ttf'));
    const woff2Names = Object.keys(famZip).filter((k) => k.endsWith('.woff2'));
    expect(ttfNames).toHaveLength(2);
    expect(woff2Names).toHaveLength(2);
    const psNames = ttfNames.map((k) => loadFontkitFace(famZip[k]!).postscriptName).sort();
    expect(psNames).toEqual(['Weights-Bold', 'Weights-Regular']);
    const readmeText = Buffer.from(famZip['README.txt']!).toString('utf8');
    expect(readmeText).toContain('font-weight: 400');
    expect(readmeText).toContain('font-weight: 700');
  }, 20_000);

  it('font-forge preserves all batches on retry/refine, serializes concurrent merges, refuses silent overwrite when glyph archive is missing, and tracks multi-skeleton licenses', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-forge-merge-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'forge-merge', name: 'Forge Merge Safety' }),
    });

    const prep = async (body: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { jobId: string; gridInputPath: string };
    };

    const jobAV = await prep({ skeletonPreset: 'inter-bold', customText: 'AV' });
    const jobav = await prep({ skeletonPreset: 'inter-bold', customText: 'av' });
    const jobHQ = await prep({ skeletonPreset: 'inter-bold', customText: 'HQ' });
    const jobWX = await prep({ skeletonPreset: 'instrument-serif', customText: 'WX' });

    // 1. Multi-batch merge (AV -> av) + retrying either batch in default auto mode preserves BOTH batches & busts fileUrl cache
    const b1 = (await (
      await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: jobAV.jobId,
          familyName: 'RetrySafe Display',
          styleName: 'Bold',
          gridImagePath: jobAV.gridInputPath,
          mapLowercaseToUppercase: false,
        }),
      })
    ).json()) as { weightClass: number; coveredChars: string[]; injected: Array<{ id: string; fileUrl: string }> };
    expect(b1.weightClass).toBe(700);
    expect(b1.coveredChars).toEqual(['A', 'V']);

    const b2 = (await (
      await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: jobav.jobId,
          familyName: 'RetrySafe Display',
          styleName: 'Bold',
          gridImagePath: jobav.gridInputPath,
        }),
      })
    ).json()) as { mergedWithPrevious: boolean; coveredChars: string[]; injected: Array<{ id: string; fileUrl: string }> };
    expect(b2.mergedWithPrevious).toBe(true);
    expect(b2.coveredChars).toEqual(['A', 'V', 'a', 'v']);
    expect(b2.injected[0]!.id).toBe(b1.injected[0]!.id);
    expect(b2.injected[0]!.fileUrl).not.toBe(b1.injected[0]!.fileUrl);

    // Retry second batch (av) and first batch (AV) with default auto mergeMode -> must keep all 4 chars!
    for (const retryJob of [jobav, jobAV]) {
      const retry = (await (
        await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: retryJob.jobId,
            familyName: 'RetrySafe Display',
            styleName: 'Bold',
            gridImagePath: retryJob.gridInputPath,
          }),
        })
      ).json()) as { mergedWithPrevious: boolean; coveredChars: string[]; injected: Array<{ id: string; fileUrl: string }> };
      expect(retry.mergedWithPrevious).toBe(true);
      expect(retry.coveredChars).toEqual(['A', 'V', 'a', 'v']);
      const woff2Buf = new Uint8Array(await (await fetch(retry.injected[0]!.fileUrl)).arrayBuffer());
      const face = loadFontkitFace(woff2Buf);
      expect(face.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
      expect(face.hasGlyphForCodePoint('a'.codePointAt(0)!)).toBe(true);
      expect(face.glyphForCodePoint('a'.codePointAt(0)!).id).not.toBe(
        face.glyphForCodePoint('A'.codePointAt(0)!).id,
      );
    }

    // 2. Concurrent multi-batch merges (Promise.all([HQ, WX]) onto AV, 3 runs) serialize cleanly without dropping either batch
    //    AND cross-skeleton merge (Inter + Instrument Serif) attributes BOTH skeletons in exported LICENSE-OFL-DERIVED.txt
    for (let run = 0; run < 3; run += 1) {
      const fam = `ParallelMerge ${run}`;
      const baseRes = await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: jobAV.jobId,
          familyName: fam,
          gridImagePath: jobAV.gridInputPath,
          mapLowercaseToUppercase: false,
        }),
      });
      expect(baseRes.status).toBe(200);
      const baseData = (await baseRes.json()) as { injected: Array<{ id: string }> };

      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: jobHQ.jobId,
            familyName: fam,
            gridImagePath: jobHQ.gridInputPath,
            mergeMode: 'merge',
            mapLowercaseToUppercase: false,
          }),
        }),
        fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jobId: jobWX.jobId,
            familyName: fam,
            gridImagePath: jobWX.gridInputPath,
            mergeMode: 'merge',
            mapLowercaseToUppercase: false,
          }),
        }),
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);

      const zipRes = await fetch(
        `${baseUrl}/api/projects/forge-merge/fonts/${encodeURIComponent(baseData.injected[0]!.id)}/export?scope=project`,
      );
      expect(zipRes.status).toBe(200);
      const unzipped = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
      const ttfFace = loadFontkitFace(unzipped[Object.keys(unzipped).find((k) => k.endsWith('.ttf'))!]!);
      const woff2Face = loadFontkitFace(unzipped[Object.keys(unzipped).find((k) => k.endsWith('.woff2'))!]!);
      for (const ch of ['A', 'V', 'H', 'Q', 'W', 'X']) {
        expect(ttfFace.hasGlyphForCodePoint(ch.codePointAt(0)!)).toBe(true);
        expect(woff2Face.hasGlyphForCodePoint(ch.codePointAt(0)!)).toBe(true);
      }
      if (run === 0) {
        const licenseText = Buffer.from(unzipped['LICENSE-OFL-DERIVED.txt']!).toString('utf8');
        expect(licenseText).toContain('Inter');
        expect(licenseText).toContain('Instrument Serif');
      }
    }

    // 3. Missing historical glyphs-*.json aborts explicit merge with 409 instead of silently overwriting
    const missingBase = (await (
      await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: jobAV.jobId,
          familyName: 'MissingArchive Guard',
          gridImagePath: jobAV.gridInputPath,
          mapLowercaseToUppercase: false,
        }),
      })
    ).json()) as {
      injected: Array<{ id: string; forge?: { jobId: string; glyphsFile?: string } }>;
    };
    const archivePath = path.join(
      homeDir,
      'projects',
      'forge-merge',
      'fonts',
      '_forge',
      missingBase.injected[0]!.forge!.jobId,
      missingBase.injected[0]!.forge!.glyphsFile!,
    );
    await fs.unlink(archivePath);

    const blockedMergeRes = await fetch(`${baseUrl}/api/projects/forge-merge/fonts/forge/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: jobHQ.jobId,
        familyName: 'MissingArchive Guard',
        gridImagePath: jobHQ.gridInputPath,
        mergeMode: 'merge',
        mapLowercaseToUppercase: false,
      }),
    });
    expect(blockedMergeRes.status).toBe(409);
    const blockedErr = (await blockedMergeRes.json()) as { error: string };
    expect(blockedErr.error).toContain('mergeMode: "replace"');

    // Original AV export remains completely untouched
    const intactZipRes = await fetch(
      `${baseUrl}/api/projects/forge-merge/fonts/${encodeURIComponent(missingBase.injected[0]!.id)}/export?scope=project`,
    );
    const intactZip = unzipSync(new Uint8Array(await intactZipRes.arrayBuffer()));
    const intactFace = loadFontkitFace(intactZip[Object.keys(intactZip).find((k) => k.endsWith('.ttf'))!]!);
    expect(intactFace.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
    expect(intactFace.hasGlyphForCodePoint('H'.codePointAt(0)!)).toBe(false);
  }, 25_000);

  it('font-forge isolates drafts, cleans up plain inject_fonts replacements, and preserves case-only filename renames', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-forge-cleanup-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'forge-cleanup', name: 'Forge Cleanup Guard' }),
    });

    const prepDraft = (await (
      await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts/forge/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skeletonPreset: 'inter-bold', customText: 'AV' }),
      })
    ).json()) as { jobId: string; gridInputPath: string };

    // 1. Draft autoInject: false MUST NOT alter an already-published font's export ZIP
    const pubData = (await (
      await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: prepDraft.jobId,
          familyName: 'Draft Guard',
          gridImagePath: prepDraft.gridInputPath,
          mapLowercaseToUppercase: false,
        }),
      })
    ).json()) as { woff2Path: string; injected: Array<{ id: string }> };
    const pubId = pubData.injected[0]!.id;

    const draftRes = await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts/forge/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: prepDraft.jobId,
        familyName: 'Draft Guard',
        gridImagePath: prepDraft.gridInputPath,
        mapLowercaseToUppercase: true,
        autoInject: false,
      }),
    });
    expect(draftRes.status).toBe(200);

    const pubZipRes = await fetch(
      `${baseUrl}/api/projects/forge-cleanup/fonts/${encodeURIComponent(pubId)}/export?scope=project`,
    );
    const pubZip = unzipSync(new Uint8Array(await pubZipRes.arrayBuffer()));
    const pubTtf = loadFontkitFace(pubZip[Object.keys(pubZip).find((k) => k.endsWith('.ttf'))!]!);
    const pubWoff2 = loadFontkitFace(pubZip[Object.keys(pubZip).find((k) => k.endsWith('.woff2'))!]!);
    expect(pubTtf.hasGlyphForCodePoint('a'.codePointAt(0)!)).toBe(false);
    expect(pubWoff2.hasGlyphForCodePoint('a'.codePointAt(0)!)).toBe(false);

    // 2. Plain inject_fonts replacing the same fontId clears stale forge metadata & old TTF/license
    const sampleWoff2 = await fs.readFile(pubData.woff2Path);
    const plainRes = await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            id: pubId,
            family: 'Plain Replacement',
            contentBase64: sampleWoff2.toString('base64'),
            file: 'plain-replacement.woff2',
          },
        ],
      }),
    });
    expect(plainRes.status).toBe(200);
    const listAfter = (await (await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`)).json()) as {
      fonts: Array<{ id: string; forge?: unknown }>;
    };
    expect(listAfter.fonts.find((f) => f.id === pubId)?.forge).toBeUndefined();

    const plainZipRes = await fetch(
      `${baseUrl}/api/projects/forge-cleanup/fonts/${encodeURIComponent(pubId)}/export?scope=project`,
    );
    const plainZip = unzipSync(new Uint8Array(await plainZipRes.arrayBuffer()));
    expect(Object.keys(plainZip).sort()).toEqual(['README.txt', 'plain-replacement.woff2']);

    // 3. Case-only filename change (Name.woff2 -> name.woff2) on same ID must NOT unlink the new file on case-insensitive FS
    const caseFirst = await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            id: 'case-only-font',
            family: 'Case Test',
            contentBase64: Buffer.from('wOF2-case-v1').toString('base64'),
            file: 'Name.woff2',
          },
        ],
      }),
    });
    expect(caseFirst.status).toBe(200);

    const caseSecond = await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            id: 'case-only-font',
            family: 'Case Test',
            contentBase64: Buffer.from('wOF2-case-v2').toString('base64'),
            file: 'name.woff2',
          },
        ],
      }),
    });
    expect(caseSecond.status).toBe(200);
    const caseSecondJson = (await caseSecond.json()) as {
      fonts: Array<{ id: string; file?: string; fileUrl?: string }>;
    };
    const surviving = caseSecondJson.fonts.find((f) => f.id === 'case-only-font');
    expect(surviving).toBeTruthy();
    expect(surviving?.file).toBe('name.woff2');
    const fetchedBytes = Buffer.from(await (await fetch(surviving!.fileUrl!)).arrayBuffer()).toString();
    expect(fetchedBytes).toBe('wOF2-case-v2');

    // 4. Plain inject_fonts keeps Demo_Sans and Demo Sans separate AND preserves historical IDs on update
    const plainUnder = (await (
      await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'project',
          fonts: [
            {
              family: 'Demo_Sans',
              weight: '400',
              style: 'normal',
              contentBase64: Buffer.from('wOF2-under-v1').toString('base64'),
              file: 'demo-under.woff2',
            },
          ],
        }),
      })
    ).json()) as { injected: Array<{ id: string }> };
    const plainSpace = (await (
      await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'project',
          fonts: [
            {
              family: 'Demo Sans',
              weight: '400',
              style: 'normal',
              contentBase64: Buffer.from('wOF2-space-v1').toString('base64'),
              file: 'demo-space.woff2',
            },
          ],
        }),
      })
    ).json()) as { injected: Array<{ id: string }> };
    expect(plainUnder.injected[0]!.id).not.toBe(plainSpace.injected[0]!.id);

    // 5. Historical plain-injected entry with legacy slug ID keeps its original ID on update & won't be overwritten
    const legacyManifestPath = path.join(homeDir, 'projects', 'forge-cleanup', 'fonts', 'fonts.json');
    const legacyManifest = JSON.parse(await fs.readFile(legacyManifestPath, 'utf8')) as {
      version: number;
      updatedAt: string;
      fonts: Array<Record<string, unknown>>;
    };
    const legacyFile = path.join(homeDir, 'projects', 'forge-cleanup', 'fonts', 'legacy-under.woff2');
    await fs.writeFile(legacyFile, Buffer.from('wOF2-legacy-v1'));
    legacyManifest.fonts.push({
      id: 'legacy-sans-400-normal',
      family: 'Legacy_Sans',
      scope: 'project',
      kind: 'file',
      file: 'legacy-under.woff2',
      mimeType: 'font/woff2',
      weight: '400',
      style: 'normal',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await fs.writeFile(legacyManifestPath, JSON.stringify(legacyManifest, null, 2) + '\n');

    const legacyUpdate = (await (
      await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'project',
          fonts: [
            {
              family: 'Legacy_Sans',
              weight: '400',
              style: 'normal',
              contentBase64: Buffer.from('wOF2-legacy-v2').toString('base64'),
              file: 'legacy-under-v2.woff2',
            },
          ],
        }),
      })
    ).json()) as { injected: Array<{ id: string }> };
    expect(legacyUpdate.injected[0]!.id).toBe('legacy-sans-400-normal');

    const legacySpace = (await (
      await fetch(`${baseUrl}/api/projects/forge-cleanup/fonts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'project',
          fonts: [
            {
              family: 'Legacy Sans',
              weight: '400',
              style: 'normal',
              contentBase64: Buffer.from('wOF2-legacy-space').toString('base64'),
              file: 'legacy-space.woff2',
            },
          ],
        }),
      })
    ).json()) as { injected: Array<{ id: string }>; fonts: Array<{ id: string; family: string }> };
    expect(legacySpace.injected[0]!.id).not.toBe('legacy-sans-400-normal');
    expect(legacySpace.fonts.some((f) => f.id === 'legacy-sans-400-normal' && f.family === 'Legacy_Sans')).toBe(true);
    expect(legacySpace.fonts.some((f) => f.family === 'Legacy Sans')).toBe(true);
  }, 20_000);

  it('plain inject_fonts preserves distinct unicodeRange subsets and user-specified IDs, and exports unicode-range and .woff CSS format', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-unicode-range-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'range-proj', name: 'Unicode Range Project' }),
    });

    // 1. Inject basic-latin with explicit ID + unicodeRange
    const res1 = await fetch(`${baseUrl}/api/projects/range-proj/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            id: 'basic-latin',
            family: 'Review Sans',
            weight: '400',
            style: 'normal',
            unicodeRange: 'U+0000-00FF',
            contentBase64: Buffer.from('wOF2-basic-latin').toString('base64'),
            file: 'latin.woff2',
          },
        ],
      }),
    });
    expect(res1.status).toBe(200);

    // 2. Inject extended range omitting ID -> must NOT hijack basic-latin or delete latin.woff2
    const res2 = await fetch(`${baseUrl}/api/projects/range-proj/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            family: 'Review Sans',
            weight: '400',
            style: 'normal',
            unicodeRange: 'U+0100-024F',
            contentBase64: Buffer.from('wOF2-extended-v1').toString('base64'),
            file: 'extended.woff2',
          },
        ],
      }),
    });
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as {
      injected: Array<{ id: string }>;
      fonts: Array<{ id: string; file?: string; unicodeRange?: string }>;
    };
    const extId = data2.injected[0]!.id;
    expect(extId).not.toBe('basic-latin');
    expect(data2.fonts.find((f) => f.id === 'basic-latin')?.file).toBe('latin.woff2');
    expect(data2.fonts.find((f) => f.id === extId)?.file).toBe('extended.woff2');

    const fontsDir = path.join(homeDir, 'projects', 'range-proj', 'fonts');
    expect(await fs.readFile(path.join(fontsDir, 'latin.woff2'), 'utf8')).toBe('wOF2-basic-latin');
    expect(await fs.readFile(path.join(fontsDir, 'extended.woff2'), 'utf8')).toBe('wOF2-extended-v1');

    // 3. Re-importing the SAME unicodeRange (omitting ID) updates that entry in place while keeping basic-latin intact
    const res3 = await fetch(`${baseUrl}/api/projects/range-proj/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            family: 'Review Sans',
            weight: '400',
            style: 'normal',
            unicodeRange: 'U+0100-024F',
            contentBase64: Buffer.from('wOF2-extended-v2').toString('base64'),
            file: 'extended-v2.woff2',
          },
        ],
      }),
    });
    expect(res3.status).toBe(200);
    const data3 = (await res3.json()) as { injected: Array<{ id: string }>; fonts: Array<{ id: string }> };
    expect(data3.injected[0]!.id).toBe(extId);
    expect(data3.fonts.filter((f) => f.id === 'basic-latin' || f.id === extId)).toHaveLength(2);
    expect(await fs.readFile(path.join(fontsDir, 'latin.woff2'), 'utf8')).toBe('wOF2-basic-latin');
    expect(await fs.readFile(path.join(fontsDir, 'extended-v2.woff2'), 'utf8')).toBe('wOF2-extended-v2');

    // 4. Family ZIP export preserves unicode-range on both @font-face rules
    const famZipRes = await fetch(
      `${baseUrl}/api/projects/range-proj/fonts/basic-latin/export?scope=project&includeFamilyStyles=1`,
    );
    expect(famZipRes.status).toBe(200);
    const famZip = unzipSync(new Uint8Array(await famZipRes.arrayBuffer()));
    const readme = Buffer.from(famZip['README.txt']!).toString('utf8');
    expect(readme).toContain('unicode-range: U+0000-00FF;');
    expect(readme).toContain('unicode-range: U+0100-024F;');

    // 5. .woff font export emits format('woff'), not format('woff2')
    await fetch(`${baseUrl}/api/projects/range-proj/fonts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'project',
        fonts: [
          {
            id: 'legacy-woff',
            family: 'Legacy Woff',
            contentBase64: Buffer.from('wOFF-legacy').toString('base64'),
            file: 'legacy.woff',
          },
        ],
      }),
    });
    const woffZipRes = await fetch(
      `${baseUrl}/api/projects/range-proj/fonts/legacy-woff/export?scope=project`,
    );
    expect(woffZipRes.status).toBe(200);
    const woffZip = unzipSync(new Uint8Array(await woffZipRes.arrayBuffer()));
    const woffReadme = Buffer.from(woffZip['README.txt']!).toString('utf8');
    expect(woffReadme).toContain("format('woff')");
    expect(woffReadme).not.toContain("format('woff2')");
  }, 15_000);

  it('font-forge inherits Bold style on fontId merge, recovers missing display WOFF2 on merge, rejects nonexistent merge targets, and rejects truncated glyph archives', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-forge-guard-'));
    tempDirs.push(homeDir);
    const daemon = await startDaemon({ port: 0, homeDir });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'forge-guard', name: 'Forge Guard' }),
    });

    const prep = async (customText: string) => {
      const res = await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skeletonPreset: 'inter-bold', customText }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { jobId: string; gridInputPath: string };
    };

    const jobAV = await prep('AV');
    const jobHQ = await prep('HQ');
    const jobWX = await prep('WX');

    // 1. Compile Regular 400 and Bold 700, then merge HQ into Bold by fontId omitting styleName/weightClass
    await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: jobAV.jobId,
        familyName: 'Example',
        weightClass: 400,
        gridImagePath: jobAV.gridInputPath,
        mapLowercaseToUppercase: false,
      }),
    });
    const boldInit = (await (
      await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: jobAV.jobId,
          familyName: 'Example',
          weightClass: 700,
          gridImagePath: jobAV.gridInputPath,
          mapLowercaseToUppercase: false,
        }),
      })
    ).json()) as { injected: Array<{ id: string; file: string; forge?: { jobId: string; glyphsFile?: string } }> };
    const boldId = boldInit.injected[0]!.id;

    // Merge HQ via Bold's fontId omitting BOTH styleName and weightClass -> must stay Bold 700
    const boldMerged = (await (
      await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/compile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: jobHQ.jobId,
          familyName: 'Example',
          fontId: boldId,
          gridImagePath: jobHQ.gridInputPath,
          mapLowercaseToUppercase: false,
        }),
      })
    ).json()) as {
      styleName: string;
      weightClass: number;
      postscriptName: string;
      mergedWithPrevious: boolean;
      coveredChars: string[];
      injected: Array<{ id: string; weight?: string; file: string; forge?: { jobId: string; glyphsFile?: string } }>;
    };
    expect(boldMerged.mergedWithPrevious).toBe(true);
    expect(boldMerged.styleName).toBe('Bold');
    expect(boldMerged.weightClass).toBe(700);
    expect(boldMerged.postscriptName).toBe('Example-Bold');
    expect(boldMerged.coveredChars).toEqual(['A', 'V', 'H', 'Q']);
    expect(boldMerged.injected[0]!.weight).toBe('700');

    const boldZipRes = await fetch(
      `${baseUrl}/api/projects/forge-guard/fonts/${encodeURIComponent(boldId)}/export?scope=project`,
    );
    const boldZip = unzipSync(new Uint8Array(await boldZipRes.arrayBuffer()));
    const boldTtfBuf = Buffer.from(boldZip[Object.keys(boldZip).find((k) => k.endsWith('.ttf'))!]!);
    let boldOs2Weight = -1;
    const boldNumTables = boldTtfBuf.readUInt16BE(4);
    for (let i = 0; i < boldNumTables; i += 1) {
      const recOff = 12 + i * 16;
      if (boldTtfBuf.subarray(recOff, recOff + 4).toString('ascii') === 'OS/2') {
        boldOs2Weight = boldTtfBuf.readUInt16BE(boldTtfBuf.readUInt32BE(recOff + 8) + 4);
      }
    }
    expect(boldOs2Weight).toBe(700);
    for (const ext of ['.ttf', '.woff2']) {
      const face = loadFontkitFace(boldZip[Object.keys(boldZip).find((k) => k.endsWith(ext))!]!);
      expect(face.subfamilyName).toBe('Bold');
      expect(face.postscriptName).toBe('Example-Bold');
      expect(face.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
      expect(face.hasGlyphForCodePoint('H'.codePointAt(0)!)).toBe(true);
    }

    // 2. Move display .woff2 away while keeping fonts.json + intact glyphs-*.json -> explicit merge recovers AVHQ + WX
    const displayWoff2Path = path.join(
      homeDir,
      'projects',
      'forge-guard',
      'fonts',
      boldMerged.injected[0]!.file,
    );
    await fs.unlink(displayWoff2Path);

    const recoveredRes = await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: jobWX.jobId,
        familyName: 'Example',
        fontId: boldId,
        mergeMode: 'merge',
        gridImagePath: jobWX.gridInputPath,
        mapLowercaseToUppercase: false,
      }),
    });
    expect(recoveredRes.status).toBe(200);
    const recovered = (await recoveredRes.json()) as {
      mergedWithPrevious: boolean;
      coveredChars: string[];
      weightClass: number;
      injected: Array<{ forge?: { jobId: string; glyphsFile?: string } }>;
    };
    expect(recovered.mergedWithPrevious).toBe(true);
    expect(recovered.weightClass).toBe(700);
    expect(recovered.coveredChars).toEqual(['A', 'V', 'H', 'Q', 'W', 'X']);

    // 3. Explicit mergeMode: "merge" with nonexistent fontId returns 404 and does NOT create bogus entry
    const bogusRes = await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: jobHQ.jobId,
        familyName: 'Example',
        fontId: 'bogus-fontid',
        mergeMode: 'merge',
        gridImagePath: jobHQ.gridInputPath,
      }),
    });
    expect(bogusRes.status).toBe(404);
    const listAfterBogus = (await (await fetch(`${baseUrl}/api/projects/forge-guard/fonts`)).json()) as {
      fonts: Array<{ id: string }>;
    };
    expect(listAfterBogus.fonts.some((f) => f.id === 'bogus-fontid')).toBe(false);

    // 4. Truncated historical glyphs-*.json (missing declared coveredChars) returns 409 & keeps font untouched
    const archivePath = path.join(
      homeDir,
      'projects',
      'forge-guard',
      'fonts',
      '_forge',
      recovered.injected[0]!.forge!.jobId,
      recovered.injected[0]!.forge!.glyphsFile!,
    );
    const fullGlyphs = JSON.parse(await fs.readFile(archivePath, 'utf8')) as Array<{ char: string }>;
    await fs.writeFile(archivePath, JSON.stringify(fullGlyphs.slice(0, 1)) + '\n');

    const truncatedRes = await fetch(`${baseUrl}/api/projects/forge-guard/fonts/forge/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: jobHQ.jobId,
        familyName: 'Example',
        fontId: boldId,
        mergeMode: 'merge',
        gridImagePath: jobHQ.gridInputPath,
      }),
    });
    expect(truncatedRes.status).toBe(409);
    const truncatedErr = (await truncatedRes.json()) as { error: string };
    expect(truncatedErr.error).toContain('incomplete');

    // Existing published font still exports all 6 chars AVHQWX untouched
    const intactRes = await fetch(
      `${baseUrl}/api/projects/forge-guard/fonts/${encodeURIComponent(boldId)}/export?scope=project`,
    );
    const intactZip = unzipSync(new Uint8Array(await intactRes.arrayBuffer()));
    const intactTtf = loadFontkitFace(intactZip[Object.keys(intactZip).find((k) => k.endsWith('.ttf'))!]!);
    for (const ch of ['A', 'V', 'H', 'Q', 'W', 'X']) {
      expect(intactTtf.hasGlyphForCodePoint(ch.codePointAt(0)!)).toBe(true);
    }
  }, 25_000);

  it('supports Protocol v5+ typed payloads, non-HTML write guards, polymorphic comment anchors, and locks.items', async () => {
    const { daemon, baseUrl } = await setupTestDaemon();
    expect(DAEMON_PROTOCOL_VERSION).toBe(6);
    expect(daemon.info.protocolVersion).toBe(6);

    const health = (await (await fetch(`${baseUrl}/healthz`)).json()) as {
      protocolVersion: number;
    };
    expect(health.protocolVersion).toBe(6);

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'poly-proj', name: 'Polymorphic Project' }),
    });

    // Create a typed palette artifact via PUT /payload
    const putPalRes = await fetch(
      `${baseUrl}/api/projects/poly-proj/artifacts/brand-palette/payload`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'palette',
          title: 'Brand Palette',
          payload: {
            seedHex: '#D97757',
            ramps: { primary: { '500': '#D97757' } },
          },
          summary: {
            kind: 'palette',
            primaryColors: ['#D97757', '#111827'],
            tokenCount: 12,
            hasDarkTheme: true,
          },
        }),
      },
    );
    expect(putPalRes.status).toBe(200);
    const palSaved = (await putPalRes.json()) as {
      meta: { id: string; kind: string; updatedAt: string; summary: { kind: string } };
      payload: Record<string, unknown>;
    };
    expect(palSaved.meta.kind).toBe('palette');
    expect(palSaved.meta.summary).toMatchObject({ kind: 'palette', tokenCount: 12 });

    // GET /artifacts/:id returns html: '' and parsed payload from palette-artifact.json
    const getPal = (await (
      await fetch(`${baseUrl}/api/projects/poly-proj/artifacts/brand-palette`)
    ).json()) as ArtifactDetail;
    expect(getPal.html).toBe('');
    expect(getPal.payload).toEqual({
      seedHex: '#D97757',
      ramps: { primary: { '500': '#D97757' } },
    });

    // Optimistic concurrency expectedUpdatedAt mismatch returns 409 VERSION_CONFLICT
    const staleRes = await fetch(
      `${baseUrl}/api/projects/poly-proj/artifacts/brand-palette/payload`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: { seedHex: '#000000' },
          expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
        }),
      },
    );
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toMatchObject({ code: 'VERSION_CONFLICT' });

    // HTML-only write endpoints reject non-HTML artifacts with 400 UNSUPPORTED_ARTIFACT_KIND
    for (const reqSpec of [
      {
        url: `${baseUrl}/api/projects/poly-proj/artifacts/brand-palette`,
        method: 'PUT',
        body: { html: '<section data-ae-frame="a">bad</section>' },
      },
      {
        url: `${baseUrl}/api/projects/poly-proj/artifacts/brand-palette/frames/a`,
        method: 'PATCH',
        body: { html: '<div>bad</div>', createIfMissing: true },
      },
      {
        url: `${baseUrl}/api/projects/poly-proj/artifacts/brand-palette/frames/a/elements/el`,
        method: 'PATCH',
        body: { mode: 'replace_inner', html: 'bad' },
      },
      {
        url: `${baseUrl}/api/projects/poly-proj/artifacts/brand-palette/editmode`,
        method: 'PATCH',
        body: { edits: { radius: 8 } },
      },
    ]) {
      const resp = await fetch(reqSpec.url, {
        method: reqSpec.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqSpec.body),
      });
      expect(resp.status).toBe(400);
      expect(await resp.json()).toMatchObject({ code: 'UNSUPPORTED_ARTIFACT_KIND' });
    }

    // Conversely, PUT /payload rejects an existing HTML design artifact with 400 UNSUPPORTED_ARTIFACT_KIND
    await fetch(`${baseUrl}/api/projects/poly-proj/artifacts/web-screen`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Web Screen', html: SAMPLE_ARTIFACT_HTML }),
    });
    const wrongPayloadRes = await fetch(
      `${baseUrl}/api/projects/poly-proj/artifacts/web-screen/payload`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { nope: true } }),
      },
    );
    expect(wrongPayloadRes.status).toBe(400);
    expect(await wrongPayloadRes.json()).toMatchObject({ code: 'UNSUPPORTED_ARTIFACT_KIND' });

    // Create font artifact, lock glyph 'A' in locks.items, test polymorphic glyph comments
    await fetch(`${baseUrl}/api/projects/poly-proj/artifacts/hero-font/payload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'font',
        title: 'Hero Font',
        payload: { family: 'Hero Sans', styles: [] },
      }),
    });
    const putLocksRes = await fetch(
      `${baseUrl}/api/projects/poly-proj/artifacts/hero-font/locks`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frames: [], elements: [], items: ['A', 'Q'] }),
      },
    );
    expect(putLocksRes.status).toBe(200);
    expect(await putLocksRes.json()).toMatchObject({
      locks: { frames: [], elements: [], items: ['A', 'Q'] },
    });

    // Commenting on locked glyph 'A' returns 423
    const lockedGlyphComment = await fetch(
      `${baseUrl}/api/projects/poly-proj/artifacts/hero-font/comments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anchor: { kind: 'glyph', itemKey: 'A', variantKey: 'Bold', label: 'A' },
          body: 'Make crossbar higher',
        }),
      },
    );
    expect(lockedGlyphComment.status).toBe(423);

    // Commenting on unlocked glyph 'B' succeeds and defaults xRatio/yRatio to 0.5
    const openGlyphComment = await fetch(
      `${baseUrl}/api/projects/poly-proj/artifacts/hero-font/comments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anchor: { kind: 'glyph', itemKey: 'B', variantKey: 'Bold', label: 'Glyph B' },
          body: 'Open lower counter slightly',
        }),
      },
    );
    expect(openGlyphComment.status).toBe(201);
    const createdCmt = (await openGlyphComment.json()) as { comment: CommentItem };
    expect(createdCmt.comment.anchor).toEqual({
      kind: 'glyph',
      itemKey: 'B',
      variantKey: 'Bold',
      label: 'Glyph B',
      xRatio: 0.5,
      yRatio: 0.5,
    });
  });

  it('preserves refs & metadata across all HTML save/patch endpoints and normalizes legacy designSystemId on read', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'meta-preserve', name: 'Meta Preserve' }),
    });

    await fetch(`${baseUrl}/api/projects/meta-preserve/artifacts/pal-1/payload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'palette', title: 'Palette 1', payload: { tokens: {} } }),
    });
    await fetch(`${baseUrl}/api/projects/meta-preserve/artifacts/icons-1/payload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'icon', title: 'Icons 1', payload: { icons: {} } }),
    });
    await fetch(`${baseUrl}/api/projects/meta-preserve/artifacts/landing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Landing', html: SAMPLE_ARTIFACT_HTML }),
    });

    const expectedRefs = [
      { artifactId: 'pal-1', kind: 'palette', alias: 'brand-colors' },
      { artifactId: 'icons-1', kind: 'icon', alias: 'ui-icons', lastSyncedRevision: 3 },
    ];
    const patchRefsRes = await fetch(
      `${baseUrl}/api/projects/meta-preserve/artifacts/landing/refs`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refs: expectedRefs }),
      },
    );
    expect(patchRefsRes.status).toBe(200);

    // 1. upsertArtifact (PUT /artifacts/:id) MUST NOT drop existing meta.refs!
    const upsertRes = await fetch(`${baseUrl}/api/projects/meta-preserve/artifacts/landing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Landing v2',
        html: SAMPLE_ARTIFACT_HTML.replace('Hero', 'Hero Updated'),
      }),
    });
    expect(upsertRes.status).toBe(200);
    expect(((await upsertRes.json()) as { meta: { refs?: unknown } }).meta.refs).toEqual(
      expectedRefs,
    );

    // 2. patchArtifactFrame MUST NOT drop meta.refs
    const frameRes = await fetch(
      `${baseUrl}/api/projects/meta-preserve/artifacts/landing/frames/option-b`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Option B',
          html: '<div data-dc-id="sec">Second</div>',
          createIfMissing: true,
        }),
      },
    );
    expect(frameRes.status).toBe(200);
    expect(((await frameRes.json()) as { meta: { refs?: unknown } }).meta.refs).toEqual(
      expectedRefs,
    );

    // 3. patchArtifactElement MUST NOT drop meta.refs
    const elemRes = await fetch(
      `${baseUrl}/api/projects/meta-preserve/artifacts/landing/frames/option-b/elements/sec`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'replace_inner', html: 'Second Patched' }),
      },
    );
    expect(elemRes.status).toBe(200);
    expect(((await elemRes.json()) as { meta: { refs?: unknown } }).meta.refs).toEqual(
      expectedRefs,
    );

    // 4. updateArtifactMeta MUST NOT drop meta.refs
    const metaPatchRes = await fetch(`${baseUrl}/api/projects/meta-preserve/artifacts/landing`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    });
    expect(metaPatchRes.status).toBe(200);
    expect(((await metaPatchRes.json()) as { meta: { refs?: unknown } }).meta.refs).toEqual(
      expectedRefs,
    );

    // 5. Legacy designSystemId on disk without refs[] is normalized into meta.refs on project load
    const manifestPath = path.join(homeDir, 'projects', 'meta-preserve', 'manifest.json');
    const diskManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ProjectManifest;
    diskManifest.artifacts.push({
      id: 'legacy-ds',
      title: 'Legacy DS',
      kind: 'design-system',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    diskManifest.artifacts.push({
      id: 'legacy-screen',
      title: 'Legacy Screen',
      kind: 'design',
      designSystemId: 'legacy-ds',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await fs.writeFile(manifestPath, JSON.stringify(diskManifest, null, 2) + '\n', 'utf8');

    const snap = (await (
      await fetch(`${baseUrl}/api/projects/meta-preserve`)
    ).json()) as { project: ProjectManifest };
    const loadedLegacy = snap.project.artifacts.find((a) => a.id === 'legacy-screen');
    expect(loadedLegacy?.designSystemId).toBe('legacy-ds');
    expect(loadedLegacy?.refs).toEqual([
      { artifactId: 'legacy-ds', kind: 'design-system', alias: 'design-system' },
    ]);
  });

  it('enforces O(1) Tier reference validation rules and Direct > Transitive DS > Built-in precedence', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'tier-proj', name: 'Tier Rules' }),
    });

    const mkTyped = async (id: string, kind: 'palette' | 'font' | 'icon' | 'logo') => {
      const r = await fetch(`${baseUrl}/api/projects/tier-proj/artifacts/${id}/payload`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, title: id, payload: { ok: true } }),
      });
      expect(r.status).toBe(200);
    };
    const mkHtml = async (id: string, kind: 'design' | 'design-system') => {
      const r = await fetch(`${baseUrl}/api/projects/tier-proj/artifacts/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, title: id, html: SAMPLE_ARTIFACT_HTML }),
      });
      expect(r.status).toBe(200);
    };

    await mkTyped('pal-a', 'palette');
    await mkTyped('pal-b', 'palette');
    await mkTyped('font-a', 'font');
    await mkTyped('font-b', 'font');
    await mkTyped('icon-a', 'icon');
    await mkTyped('icon-b', 'icon');
    await mkTyped('logo-a', 'logo');
    await mkTyped('logo-b', 'logo');
    await mkHtml('ds-a', 'design-system');
    await mkHtml('ds-b', 'design-system');
    await mkHtml('screen-a', 'design');
    await mkHtml('screen-b', 'design');

    const patchRefs = (id: string, refs: unknown) =>
      fetch(`${baseUrl}/api/projects/tier-proj/artifacts/${id}/refs`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refs }),
      });

    // palette (Tier 0) & font (Tier 1): no outbound refs allowed (even font -> palette is forbidden!)
    const palOut = await patchRefs('pal-a', [
      { artifactId: 'pal-b', kind: 'palette', alias: 'other' },
    ]);
    expect(palOut.status).toBe(400);
    expect(await palOut.json()).toMatchObject({ code: 'INVALID_ARTIFACT_REFERENCE' });

    const fontToPal = await patchRefs('font-a', [
      { artifactId: 'pal-a', kind: 'palette', alias: 'colors' },
    ]);
    expect(fontToPal.status).toBe(400);
    expect(await fontToPal.json()).toMatchObject({ code: 'INVALID_ARTIFACT_REFERENCE' });

    // icon (Tier 1): at most 1 palette
    expect(
      (await patchRefs('icon-a', [{ artifactId: 'pal-a', kind: 'palette', alias: 'pal' }])).status,
    ).toBe(200);
    expect(
      (
        await patchRefs('icon-a', [
          { artifactId: 'pal-a', kind: 'palette', alias: 'pal1' },
          { artifactId: 'pal-b', kind: 'palette', alias: 'pal2' },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await patchRefs('icon-a', [{ artifactId: 'font-a', kind: 'font', alias: 'f' }])).status,
    ).toBe(400);

    // logo (Tier 2): at most 1 palette + 1 font (cannot reference icon!)
    expect(
      (
        await patchRefs('logo-a', [
          { artifactId: 'pal-a', kind: 'palette', alias: 'pal' },
          { artifactId: 'font-a', kind: 'font', alias: 'type' },
        ])
      ).status,
    ).toBe(200);
    const logoToIcon = await patchRefs('logo-a', [
      { artifactId: 'icon-a', kind: 'icon', alias: 'ic' },
    ]);
    expect(logoToIcon.status).toBe(400);
    expect(await logoToIcon.json()).toMatchObject({ code: 'INVALID_ARTIFACT_REFERENCE' });

    // design-system (Tier 3): up to 1 palette, N font, N icon, 1 logo
    expect(
      (
        await patchRefs('ds-a', [
          { artifactId: 'pal-a', kind: 'palette', alias: 'ds-pal' },
          { artifactId: 'font-a', kind: 'font', alias: 'body-font' },
          { artifactId: 'font-b', kind: 'font', alias: 'mono-font' },
          { artifactId: 'icon-a', kind: 'icon', alias: 'core-icons' },
          { artifactId: 'logo-a', kind: 'logo', alias: 'brand-logo' },
        ])
      ).status,
    ).toBe(200);
    // Reject 2 logos or peer design-system ref on design-system
    expect(
      (
        await patchRefs('ds-b', [
          { artifactId: 'logo-a', kind: 'logo', alias: 'l1' },
          { artifactId: 'logo-b', kind: 'logo', alias: 'l2' },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await patchRefs('ds-b', [{ artifactId: 'ds-a', kind: 'design-system', alias: 'parent' }]))
        .status,
    ).toBe(400);

    // design (Tier 4): reject duplicate alias, missing target, 2 design-systems, or design -> design
    expect(
      (
        await patchRefs('screen-a', [
          { artifactId: 'icon-a', kind: 'icon', alias: 'dup' },
          { artifactId: 'icon-b', kind: 'icon', alias: 'dup' },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await patchRefs('screen-a', [
          { artifactId: 'nonexistent', kind: 'palette', alias: 'ghost' },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await patchRefs('screen-a', [
          { artifactId: 'ds-a', kind: 'design-system', alias: 'ds1' },
          { artifactId: 'ds-b', kind: 'design-system', alias: 'ds2' },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await patchRefs('screen-a', [{ artifactId: 'screen-b', kind: 'design', alias: 'peer' }]))
        .status,
    ).toBe(400);

    // Direct Ref > Transitive Design-System Ref > Built-in precedence
    const validScreenRefs = await patchRefs('screen-a', [
      { artifactId: 'ds-a', kind: 'design-system', alias: 'ds' },
      { artifactId: 'pal-b', kind: 'palette', alias: 'override-pal' },
      { artifactId: 'icon-b', kind: 'icon', alias: 'core-icons' }, // shadows ds-a's 'core-icons' alias!
    ]);
    expect(validScreenRefs.status).toBe(200);

    const snap = (await (
      await fetch(`${baseUrl}/api/projects/tier-proj`)
    ).json()) as { project: ProjectManifest };
    const screenMeta = snap.project.artifacts.find((a) => a.id === 'screen-a')!;
    const resolved = resolveEffectiveArtifactRefs(snap.project, screenMeta);

    expect(resolved.palette?.artifactId).toBe('pal-b');
    expect(resolved.palette?.source).toBe('direct');
    expect(resolved.palettes.map((p) => p.artifactId)).toEqual(['pal-b']);
    expect(resolved.icons.map((i) => ({ id: i.artifactId, source: i.source }))).toEqual([
      { id: 'icon-b', source: 'direct' },
    ]);
    expect(resolved.fonts.map((f) => ({ id: f.artifactId, source: f.source }))).toEqual([
      { id: 'font-a', source: 'design-system' },
      { id: 'font-b', source: 'design-system' },
    ]);
    expect(resolved.logo).toMatchObject({ artifactId: 'logo-a', source: 'design-system' });
    expect(resolved.fallback).toBe('builtin');
  });

  it('isolates two same-title Design System artifacts (independent tokens, root sync only on primaryDesignSystemId, isolated locking)', async () => {
    const { baseUrl } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ds-iso', name: 'DS Isolation' }),
    });

    // 1. Create Primary DS Artifact A ("Shared Brand Title") -> becomes primaryDesignSystemId = 'ds-alpha'
    const resA = await fetch(`${baseUrl}/api/projects/ds-iso/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'ds-alpha',
        title: 'Shared Brand Title',
        tokens: {
          color: { tokens: [{ name: 'brand-accent', value: '#1144ff', usage: 'Primary A' }] },
        },
        readme: '# Alpha Root Guidelines',
      }),
    });
    expect(resA.status).toBe(200);
    expect(await resA.json()).toMatchObject({ syncedDesignMd: true });

    // 2. Create Secondary DS Artifact B with the EXACT SAME TITLE ("Shared Brand Title")
    const resB = await fetch(`${baseUrl}/api/projects/ds-iso/design-system/package`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        artifactId: 'ds-beta',
        title: 'Shared Brand Title',
        tokens: {
          color: { tokens: [{ name: 'brand-accent', value: '#ff5500', usage: 'Secondary B' }] },
        },
        readme: '# Beta Isolated Guidelines',
      }),
    });
    expect(resB.status).toBe(200);
    expect(await resB.json()).toMatchObject({ syncedDesignMd: false });

    // Project root DESIGN.md still reflects ds-alpha, NOT ds-beta!
    const rootDsBefore = (await (
      await fetch(`${baseUrl}/api/projects/ds-iso/design-system`)
    ).json()) as { content: string };
    expect(rootDsBefore.content).toContain('#1144ff');
    expect(rootDsBefore.content).not.toContain('#ff5500');

    // 3. Patching a token on ds-beta MUST NOT overwrite project-root DESIGN.md / design-system/ despite identical title!
    const patchBetaToken = await fetch(
      `${baseUrl}/api/projects/ds-iso/artifacts/ds-beta/design-system/tokens`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'color', name: 'brand-accent', value: '#00aa55' }),
      },
    );
    expect(patchBetaToken.status).toBe(200);
    expect(await patchBetaToken.json()).toMatchObject({ syncedDesignMd: false });

    const rootPkgAfterBetaPatch = (await (
      await fetch(`${baseUrl}/api/projects/ds-iso/design-system/package`)
    ).json()) as { package: { tokens: { color: { tokens: Array<{ value: string }> } } } };
    expect(rootPkgAfterBetaPatch.package.tokens.color.tokens[0]?.value).toBe('#1144ff');

    // 4. Locking ds-alpha locks ONLY ds-alpha (and project root because primaryDesignSystemId === 'ds-alpha'),
    //    NEVER blocking edits to ds-beta or unbound design canvases!
    const lockAlpha = await fetch(`${baseUrl}/api/projects/ds-iso/artifacts/ds-alpha`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked: true }),
    });
    expect(lockAlpha.status).toBe(200);

    // ds-alpha and project root are locked (423)
    expect(
      (
        await fetch(`${baseUrl}/api/projects/ds-iso/artifacts/ds-alpha/design-system/tokens`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'color', name: 'brand-accent', value: '#000000' }),
        })
      ).status,
    ).toBe(423);
    expect(
      (
        await fetch(`${baseUrl}/api/projects/ds-iso/design-system`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: '# Blocked overwrite' }),
        })
      ).status,
    ).toBe(423);

    // ds-beta reports locked: false and remains 100% editable!
    const betaState = (await (
      await fetch(`${baseUrl}/api/projects/ds-iso/artifacts/ds-beta/design-system`)
    ).json()) as { locked: boolean };
    expect(betaState.locked).toBe(false);

    const patchBetaWhileAlphaLocked = await fetch(
      `${baseUrl}/api/projects/ds-iso/artifacts/ds-beta/design-system/tokens`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'color', name: 'brand-accent', value: '#7722ff' }),
      },
    );
    expect(patchBetaWhileAlphaLocked.status).toBe(200);

    // Unbound design canvas can also be created and edited freely
    const unboundRes = await fetch(`${baseUrl}/api/projects/ds-iso/artifacts/free-canvas`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Free Canvas', html: SAMPLE_ARTIFACT_HTML }),
    });
    expect(unboundRes.status).toBe(200);
  });

  it('enforces symmetric 256 MiB / 2000-file archive quota BEFORE deleting directory and blocks delete/archive on archived reverse-refs', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();
    expect(MAX_ARCHIVE_BYTES).toBe(256 * 1024 * 1024);
    expect(MAX_ARCHIVE_FILES).toBe(2000);

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'quota-proj', name: 'Quota & Reverse Refs' }),
    });

    await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/over-limit`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Over Limit', html: SAMPLE_ARTIFACT_HTML }),
    });

    // Populate 2001 files (> MAX_ARCHIVE_FILES = 2000) inside artifacts/over-limit/extra/
    const overLimitDir = getArtifactDir('quota-proj', 'over-limit', homeDir);
    const extraDir = path.join(overLimitDir, 'extra');
    await fs.mkdir(extraDir, { recursive: true });
    await Promise.all(
      Array.from({ length: 2000 }, (_, i) =>
        fs.writeFile(path.join(extraDir, `f-${i}.txt`), `item-${i}`, 'utf8'),
      ),
    );

    // Archive MUST fail with 400 BEFORE deleting artifacts/over-limit/!
    const overArchiveRes = await fetch(
      `${baseUrl}/api/projects/quota-proj/artifacts/over-limit/archive`,
      { method: 'POST' },
    );
    expect(overArchiveRes.status).toBe(400);
    expect(await overArchiveRes.json()).toMatchObject({ code: 'ARCHIVE_QUOTA_EXCEEDED' });

    // Verify directory and index.html are still 100% intact on disk!
    const intactHtml = await fs.readFile(path.join(overLimitDir, 'index.html'), 'utf8');
    expect(intactHtml).toContain('Option A');

    // Remove 3 files so total files = 2000 (index.html + comments.json + tweaks.json + 1997 txt = 2000 <= MAX_ARCHIVE_FILES):
    // BOTH archive AND unarchive MUST succeed symmetrically at the exact 2000-file boundary!
    await fs.unlink(path.join(extraDir, 'f-0.txt'));
    await fs.unlink(path.join(extraDir, 'f-1.txt'));
    await fs.unlink(path.join(extraDir, 'f-2.txt'));
    const boundaryArchive = await fetch(
      `${baseUrl}/api/projects/quota-proj/artifacts/over-limit/archive`,
      { method: 'POST' },
    );
    expect(boundaryArchive.status).toBe(200);
    const boundaryUnarchive = await fetch(
      `${baseUrl}/api/projects/quota-proj/artifacts/over-limit/unarchive`,
      { method: 'POST' },
    );
    expect(boundaryUnarchive.status).toBe(200);
    expect(
      JSON.parse(await fs.readFile(getArtifactTweaksPath('quota-proj', 'over-limit', homeDir), 'utf8')),
    ).toMatchObject({
      schemaVersion: 1,
      designDefaults: { accentColor: '#D97757', radius: 10, density: 'comfortable' },
    });

    // Reverse-ref protection across BOTH active AND archived referencing artifacts:
    await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/shared-pal/payload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'palette', title: 'Shared Palette', payload: {} }),
    });
    await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/consumer-screen`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Consumer Screen', html: SAMPLE_ARTIFACT_HTML }),
    });
    await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/consumer-screen/refs`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refs: [{ artifactId: 'shared-pal', kind: 'palette', alias: 'brand' }],
      }),
    });

    // Archive consumer-screen -> consumer-screen is now archived: true, still referencing shared-pal
    const archConsumer = await fetch(
      `${baseUrl}/api/projects/quota-proj/artifacts/consumer-screen/archive`,
      { method: 'POST' },
    );
    expect(archConsumer.status).toBe(200);

    // Attempting to delete OR archive shared-pal MUST be blocked with 409 ARTIFACT_REFERENCED_BY_OTHERS!
    const blockedDel = await fetch(
      `${baseUrl}/api/projects/quota-proj/artifacts/shared-pal`,
      { method: 'DELETE' },
    );
    expect(blockedDel.status).toBe(409);
    const delBody = (await blockedDel.json()) as { error: string; code: string };
    expect(delBody.code).toBe('ARTIFACT_REFERENCED_BY_OTHERS');
    expect(delBody.error).toContain('Consumer Screen');

    const blockedArch = await fetch(
      `${baseUrl}/api/projects/quota-proj/artifacts/shared-pal/archive`,
      { method: 'POST' },
    );
    expect(blockedArch.status).toBe(409);
    expect(await blockedArch.json()).toMatchObject({ code: 'ARTIFACT_REFERENCED_BY_OTHERS' });

    // Unarchive consumer-screen, unlink ref, then delete shared-pal succeeds
    await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/consumer-screen/unarchive`, {
      method: 'POST',
    });
    await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/consumer-screen/refs`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refs: [] }),
    });
    const cleanDel = await fetch(`${baseUrl}/api/projects/quota-proj/artifacts/shared-pal`, {
      method: 'DELETE',
    });
    expect(cleanDel.status).toBe(200);
  }, 30_000); // Creating and archiving 2,000 real files exceeds 5s on Windows CI.

  it('atomically duplicates and cross-project moves full artifact directories (preserving nested subdirs, payloads, locks, comments) while blocking move on refs', async () => {
    const { baseUrl, homeDir } = await setupTestDaemon();

    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'proj-src', name: 'Source Project' }),
    });
    await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'proj-dst', name: 'Destination Project' }),
    });

    await fetch(`${baseUrl}/api/projects/proj-src/artifacts/pal-base/payload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'palette', title: 'Base Palette', payload: { ok: true } }),
    });

    await fetch(`${baseUrl}/api/projects/proj-src/artifacts/rich-icons/payload`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'icon',
        title: 'Rich Icons',
        payload: { style: 'outline', revision: 2, current: { search: 'v1' } },
        summary: { kind: 'icon', style: 'outline', count: 1, revision: 2 },
        refs: [{ artifactId: 'pal-base', kind: 'palette', alias: 'pal' }],
      }),
    });

    // Write nested files inside artifacts/rich-icons/ (versions/, fonts/, locks.json, comments.json)
    const srcIconDir = getArtifactDir('proj-src', 'rich-icons', homeDir);
    await fs.mkdir(path.join(srcIconDir, 'versions'), { recursive: true });
    await fs.writeFile(
      path.join(srcIconDir, 'versions', 'v1.svg'),
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
      'utf8',
    );
    await fs.mkdir(path.join(srcIconDir, 'fonts'), { recursive: true });
    await fs.writeFile(
      path.join(srcIconDir, 'fonts', 'fonts.json'),
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        fonts: [{ id: 'f1', family: 'IconFont', artifactId: 'rich-icons', kind: 'css-url', cssUrl: 'https://example.com/f.css' }],
      }),
      'utf8',
    );

    await fetch(`${baseUrl}/api/projects/proj-src/artifacts/rich-icons/locks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frames: [], elements: [], items: ['home-icon'] }),
    });
    await fetch(`${baseUrl}/api/projects/proj-src/artifacts/rich-icons/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        anchor: { kind: 'icon', itemKey: 'search', label: 'search' },
        body: 'Thicken handle stroke',
      }),
    });

    // 1. Duplicate within proj-src: copies all nested files, preserves outbound refs, rewrites comments.json artifactId
    const dupRes = await fetch(
      `${baseUrl}/api/projects/proj-src/artifacts/rich-icons/duplicate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Rich Icons Clone' }),
      },
    );
    expect(dupRes.status).toBe(200);
    const dupData = (await dupRes.json()) as { meta: { id: string; title: string; refs: unknown[] } };
    expect(dupData.meta.id).toBe('rich-icons-copy');
    expect(dupData.meta.title).toBe('Rich Icons Clone');
    expect(dupData.meta.refs).toEqual([{ artifactId: 'pal-base', kind: 'palette', alias: 'pal' }]);

    const dupDir = getArtifactDir('proj-src', 'rich-icons-copy', homeDir);
    expect(await fs.readFile(path.join(dupDir, 'versions', 'v1.svg'), 'utf8')).toContain('<circle');
    const dupDetail = (await (
      await fetch(`${baseUrl}/api/projects/proj-src/artifacts/rich-icons-copy`)
    ).json()) as ArtifactDetail;
    expect(dupDetail.payload).toMatchObject({ style: 'outline', revision: 2 });
    expect(dupDetail.locks.items).toEqual(['home-icon']);
    expect(dupDetail.comments[0]?.artifactId).toBe('rich-icons-copy');

    // 2. Move blocked with 409 ARTIFACT_HAS_REFERENCES when artifact has outbound refs (rich-icons-copy -> pal-base)
    const blockedOutboundMove = await fetch(
      `${baseUrl}/api/projects/proj-src/artifacts/rich-icons-copy/move`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetProjectId: 'proj-dst' }),
      },
    );
    expect(blockedOutboundMove.status).toBe(409);
    expect(await blockedOutboundMove.json()).toMatchObject({ code: 'ARTIFACT_HAS_REFERENCES' });

    // 3. Move blocked with 409 ARTIFACT_HAS_REFERENCES when artifact has inbound reverse refs (pal-base <- rich-icons)
    const blockedInboundMove = await fetch(
      `${baseUrl}/api/projects/proj-src/artifacts/pal-base/move`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetProjectId: 'proj-dst' }),
      },
    );
    expect(blockedInboundMove.status).toBe(409);
    expect(await blockedInboundMove.json()).toMatchObject({ code: 'ARTIFACT_HAS_REFERENCES' });

    // 4. Clear outbound refs on rich-icons-copy, seed a colliding ID in proj-dst to verify auto-suffix + comment rewrite, then move!
    await fetch(`${baseUrl}/api/projects/proj-src/artifacts/rich-icons-copy/refs`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refs: [] }),
    });
    await fetch(`${baseUrl}/api/projects/proj-dst/artifacts/rich-icons-copy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Existing In Dst', html: SAMPLE_ARTIFACT_HTML }),
    });

    const moveRes = await fetch(
      `${baseUrl}/api/projects/proj-src/artifacts/rich-icons-copy/move`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetProjectId: 'proj-dst' }),
      },
    );
    expect(moveRes.status).toBe(200);
    const moved = (await moveRes.json()) as { meta: { id: string } };
    expect(moved.meta.id).toBe('rich-icons-copy-2');

    // Source directory removed; destination directory has all nested subdirectories + rewritten comments & fonts.json
    await expect(fs.stat(dupDir)).rejects.toThrow();
    const movedDir = getArtifactDir('proj-dst', 'rich-icons-copy-2', homeDir);
    expect(await fs.readFile(path.join(movedDir, 'versions', 'v1.svg'), 'utf8')).toContain(
      '<circle',
    );
    const movedFontsJson = JSON.parse(
      await fs.readFile(path.join(movedDir, 'fonts', 'fonts.json'), 'utf8'),
    ) as { fonts: Array<{ artifactId: string }> };
    expect(movedFontsJson.fonts[0]?.artifactId).toBe('rich-icons-copy-2');

    const movedDetail = (await (
      await fetch(`${baseUrl}/api/projects/proj-dst/artifacts/rich-icons-copy-2`)
    ).json()) as ArtifactDetail;
    expect(movedDetail.payload).toMatchObject({ style: 'outline', revision: 2 });
    expect(movedDetail.locks.items).toEqual(['home-icon']);
    expect(movedDetail.comments[0]?.artifactId).toBe('rich-icons-copy-2');
  });

  it('serves /api/vendor-libs, ETag script endpoints, SHA-256 verified Tier 2 install + WS broadcast, 3-layer editmode 409 TWEAK_CONFLICT, workspaceMotionProfile, and ds-motion trajectory cards', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-daemon-motion-'));
    tempDirs.push(homeDir);
    const wsRepoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-ws-repo-'));
    tempDirs.push(wsRepoDir);
    await fs.writeFile(
      path.join(wsRepoDir, 'package.json'),
      JSON.stringify({
        name: 'client-web',
        dependencies: {
          motion: '^15.0.3',
          'tailwindcss-animate': '^1.0.7',
        },
        devDependencies: {
          tailwindcss: '^4.1.7',
        },
      }),
      'utf8',
    );

    const mockThreeSource = '/* Three.js offline verified fixture */\nwindow.THREE = { REVISION: "160" };\n';
    const mockThreeSha = crypto.createHash('sha256').update(mockThreeSource, 'utf8').digest('hex');
    let returnTamperedThree = true;

    const daemon = await startDaemon({
      port: 0,
      homeDir,
      vendorFetchImpl: async () =>
        new Response(
          returnTamperedThree ? 'window.THREE = { tampered: 1 };' : mockThreeSource,
          { status: 200 },
        ),
      vendorSha256Overrides: { three: mockThreeSha },
    });
    daemons.push(daemon);
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
    const { ws, events } = await connectWs(baseUrl);

    try {
      // 1. GET /api/vendor-libs lists bundled Tier 1 (installed: true) and Tier 2 three (installed: false)
      const listRes = await fetch(`${baseUrl}/api/vendor-libs`);
      expect(listRes.status).toBe(200);
      const listPayload = (await listRes.json()) as { vendorLibs: VendorLibStatus[] };
      expect(listPayload.vendorLibs.map((l) => ({ id: l.id, installed: l.installed, license: l.license }))).toEqual([
        { id: 'motion', installed: true, license: 'MIT' },
        { id: 'gsap', installed: true, license: 'GSAP Standard No-Charge License' },
        { id: 'paper-shaders', installed: true, license: 'Apache-2.0' },
        { id: 'three', installed: false, license: 'MIT' },
      ]);

      // 2. GET /api/vendor-libs/:id/script serves ae-canvas + Tier 1 with ETag & 304, and 404s uninstalled three
      const bridgeRes = await fetch(`${baseUrl}/api/vendor-libs/ae-canvas/script`);
      expect(bridgeRes.status).toBe(200);
      expect(bridgeRes.headers.get('content-type')).toContain('application/javascript');
      const bridgeEtag = bridgeRes.headers.get('etag');
      expect(bridgeEtag).toBeTruthy();
      expect(await bridgeRes.text()).toContain('window.aeCanvas');

      const cached304 = await fetch(`${baseUrl}/api/vendor-libs/ae-canvas/script`, {
        headers: { 'If-None-Match': bridgeEtag! },
      });
      expect(cached304.status).toBe(304);

      const motionScriptRes = await fetch(`${baseUrl}/api/vendor-libs/motion/script`);
      expect(motionScriptRes.status).toBe(200);
      expect((await motionScriptRes.text()).length).toBeGreaterThan(20_000);

      const missingThreeRes = await fetch(`${baseUrl}/api/vendor-libs/three/script`);
      expect(missingThreeRes.status).toBe(404);
      expect(await missingThreeRes.json()).toMatchObject({ code: 'VENDOR_LIB_NOT_INSTALLED' });

      // 3. Create project with linked workspace -> GET /api/projects/:id exposes workspaceMotionProfile
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'motion-http-proj',
          name: 'Motion HTTP Project',
          workspacePath: wsRepoDir,
        }),
      });
      const snapRes = await fetch(`${baseUrl}/api/projects/motion-http-proj`);
      expect(snapRes.status).toBe(200);
      const snap = (await snapRes.json()) as ProjectSnapshot;
      expect(snap.workspaceMotionProfile).toMatchObject({
        packageJsonFound: true,
        hasMotion: true,
        hasCssAnimationPlugin: true,
        recommendedHandoffMode: 'native-motion',
      });
      expect(snap.workspaceMotionProfile?.installedPackages.tailwindcss).toBe('^4.1.7');

      // 4. Create HTML artifact declaring three + motion + EDITMODE tweaks
      const protoHtml = `<!doctype html>
<html>
<head>
  <script data-ae-lib="motion"></script>
  <script data-ae-lib="three"></script>
</head>
<body>
  <section data-ae-frame="hero" data-title="Hero" data-width="1440" data-height="900">
    <div data-ae-enter="1">Animated Hero</div>
  </section>
  <script>
    const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{"duration":160,"radius":8}/*EDITMODE-END*/;
  </script>
</body>
</html>`;
      const putRes = await fetch(
        `${baseUrl}/api/projects/motion-http-proj/artifacts/hero-motion`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Hero Motion', html: protoHtml }),
        },
      );
      expect(putRes.status).toBe(200);

      const initialDetail = (await (
        await fetch(`${baseUrl}/api/projects/motion-http-proj/artifacts/hero-motion`)
      ).json()) as ArtifactDetail;
      // ArtifactDetail contains lightweight vendorLibs status + tweakState, NEVER raw script source!
      expect(initialDetail.tweakState).toMatchObject({
        designDefaults: { duration: 160, radius: 8 },
        userOverrides: {},
        effectiveValues: { duration: 160, radius: 8 },
      });
      expect(initialDetail.vendorLibs?.map((v) => ({ id: v.id, installed: v.installed }))).toEqual([
        { id: 'motion', installed: true },
        { id: 'three', installed: false },
      ]);
      expect(JSON.stringify(initialDetail)).not.toContain('GreenSockGlobals');

      // 5. POST /api/vendor-libs/three/install rejects tampered SHA-256 (502), then succeeds & broadcasts WS vendorLibs.updated
      const badInstallRes = await fetch(`${baseUrl}/api/vendor-libs/three/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: 'motion-http-proj', artifactId: 'hero-motion' }),
      });
      expect(badInstallRes.status).toBe(502);
      expect(await badInstallRes.json()).toMatchObject({ code: 'VENDOR_LIB_CHECKSUM_MISMATCH' });

      returnTamperedThree = false;
      const goodInstallRes = await fetch(`${baseUrl}/api/vendor-libs/three/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: 'motion-http-proj', artifactId: 'hero-motion' }),
      });
      expect(goodInstallRes.status).toBe(200);
      const goodInstallJson = (await goodInstallRes.json()) as {
        installed: boolean;
        backfilledArtifacts: string[];
      };
      expect(goodInstallJson.installed).toBe(true);
      expect(goodInstallJson.backfilledArtifacts).toEqual(['hero-motion']);

      const wsVendorEvt = await waitForEvent(
        events,
        (e) => e.type === 'vendorLibs.updated' && e.libId === 'three' && e.installed === true,
      );
      expect(wsVendorEvt).toBeTruthy();

      const threeScriptRes = await fetch(`${baseUrl}/api/vendor-libs/three/script`);
      expect(threeScriptRes.status).toBe(200);
      expect(await threeScriptRes.text()).toBe(mockThreeSource);
      expect(
        await fs.readFile(
          path.join(getArtifactVendorDir('motion-http-proj', 'hero-motion', homeDir), 'three.js'),
          'utf8',
        ),
      ).toBe(mockThreeSource);

      // 6. PATCH .../editmode 3-layer set -> Agent update -> 409 TWEAK_CONFLICT -> reset => 200
      const setRes = await fetch(
        `${baseUrl}/api/projects/motion-http-proj/artifacts/hero-motion/editmode`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ op: 'set', edits: { duration: 240 } }),
        },
      );
      expect(setRes.status).toBe(200);
      const setJson = (await setRes.json()) as PatchEditModeResult;
      expect(setJson.tweakState).toMatchObject({
        designDefaults: { duration: 160, radius: 8 },
        userOverrides: { duration: 240 },
        effectiveValues: { duration: 240, radius: 8 },
      });

      await new Promise((r) => setTimeout(r, 5));
      await fetch(`${baseUrl}/api/projects/motion-http-proj/artifacts/hero-motion`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: protoHtml.replace('{"duration":160,"radius":8}', '{"duration":200,"radius":12}'),
        }),
      });

      const conflictRes = await fetch(
        `${baseUrl}/api/projects/motion-http-proj/artifacts/hero-motion/editmode`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            op: 'set',
            edits: { duration: 280 },
            baseUpdatedAt: setJson.updatedAt,
            baseDesignDefaults: setJson.tweakState.designDefaults,
            baseUserOverrides: setJson.tweakState.userOverrides,
          }),
        },
      );
      expect(conflictRes.status).toBe(409);
      const conflictPayload = (await conflictRes.json()) as TweakConflictErrorPayload;
      expect(conflictPayload.code).toBe('TWEAK_CONFLICT');
      expect(conflictPayload.conflicts).toEqual([
        {
          key: 'duration',
          localValue: 280,
          remoteEffectiveValue: 240,
          remoteDesignDefault: 200,
          deleted: false,
        },
      ]);

      const resetRes = await fetch(
        `${baseUrl}/api/projects/motion-http-proj/artifacts/hero-motion/editmode`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ op: 'reset', keys: ['duration'] }),
        },
      );
      expect(resetRes.status).toBe(200);
      const resetJson = (await resetRes.json()) as PatchEditModeResult;
      expect(resetJson.merged).toEqual({ duration: 200, radius: 12 });

      // 7. Design System v2 ds-motion cards render interactive trajectory preview tracks
      const dsRes = await fetch(
        `${baseUrl}/api/projects/motion-http-proj/design-system/package`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: 'ds-v2',
            title: 'Motion DS',
            generateArtifact: true,
            tokens: {
              motion: {
                tokens: [
                  { name: 'duration-fast', value: '160ms', usage: 'Menu open' },
                  { name: 'ease-standard', value: 'cubic-bezier(0.2, 0, 0, 1)', usage: 'Standard curve' },
                ],
              },
            },
          }),
        },
      );
      expect(dsRes.status).toBe(200);
      const dsArt = (await (
        await fetch(`${baseUrl}/api/projects/motion-http-proj/artifacts/ds-v2`)
      ).json()) as ArtifactDetail;
      expect(dsArt.html).toContain('data-ds-motion-card="duration-fast"');
      expect(dsArt.html).toContain('data-ds-motion-trigger="ease-standard"');
      expect(dsArt.html).toContain('class="ds-motion-puck"');
    } finally {
      ws.close();
    }
  });
});
