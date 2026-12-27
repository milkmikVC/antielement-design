import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { DaemonWsEvent } from '@antielement/shared';
import { startDaemon, type DaemonInstance } from './server.js';

describe('domainOpsRouter HTTP routes (icon-ops, font-ops, palette-ops, logo-ops, linked-assets, files)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function bootTestDaemon(): Promise<{
    daemon: DaemonInstance;
    baseUrl: string;
    homeDir: string;
  }> {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-domain-routes-'));
    const daemon = await startDaemon({ port: 0, homeDir });
    cleanups.push(async () => {
      await daemon.close();
      await fs.rm(homeDir, { recursive: true, force: true });
    });
    return {
      daemon,
      baseUrl: `http://${daemon.info.host}:${daemon.info.port}`,
      homeDir,
    };
  }

  async function jsonReq<T = Record<string, unknown>>(
    baseUrl: string,
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${pathname}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  it('routes palette-ops, icon-ops, logo-ops, atomic 423 sync-canvas, and linked-assets Direct > Transitive precedence', async () => {
    const { baseUrl, daemon } = await bootTestDaemon();

    const wsEvents: DaemonWsEvent[] = [];
    const ws = new WebSocket(`ws://${daemon.info.host}:${daemon.info.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (raw) => {
      wsEvents.push(JSON.parse(raw.toString()) as DaemonWsEvent);
    });
    cleanups.push(async () => {
      ws.close();
    });

    await jsonReq(baseUrl, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'brand-proj', name: 'Brand System' }),
    });

    // 1. Create DS palette + direct override palette via palette-ops (testing rampId/content aliases + zip export)
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/pal-ds/payload', {
      method: 'PUT',
      body: JSON.stringify({ kind: 'palette', title: 'DS Base Palette', payload: { schemaVersion: 1 } }),
    });
    const dsRamp = await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/pal-ds/palette-ops', {
      method: 'POST',
      body: JSON.stringify({ op: 'generate-ramp', rampId: 'primary', name: 'Primary', seed: '#2563eb' }),
    });
    expect(dsRamp.status).toBe(200);
    expect(dsRamp.data).toMatchObject({ revision: 1, summary: { kind: 'palette' } });

    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/pal-direct/payload', {
      method: 'PUT',
      body: JSON.stringify({ kind: 'palette', title: 'Direct Override Palette', payload: { schemaVersion: 1 } }),
    });
    const importedPal = await jsonReq(
      baseUrl,
      '/api/projects/brand-proj/artifacts/pal-direct/palette-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'import-tokens',
          content: ':root { --color-background: #fcfaf7; --color-foreground: #181512; --color-accent: #c86446; }',
        }),
      },
    );
    expect(importedPal.status).toBe(200);

    const exportedPal = await jsonReq<{ zipBase64?: string; zipBuffer?: unknown; tokensCss?: string }>(
      baseUrl,
      '/api/projects/brand-proj/artifacts/pal-direct/palette-ops',
      {
        method: 'POST',
        body: JSON.stringify({ op: 'export' }),
      },
    );
    expect(exportedPal.status).toBe(200);
    expect(typeof exportedPal.data.zipBase64).toBe('string');
    expect(exportedPal.data.zipBuffer).toBeUndefined();
    const unzippedPal = unzipSync(new Uint8Array(Buffer.from(exportedPal.data.zipBase64!, 'base64')));
    expect(Object.keys(unzippedPal)).toContain('tokens.css');

    // 2. Create Icon & Logo artifacts and import SVGs
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/brand-icons/payload', {
      method: 'PUT',
      body: JSON.stringify({ kind: 'icon', title: 'Brand Icons', payload: { schemaVersion: 1 } }),
    });
    const iconImport = await jsonReq(
      baseUrl,
      '/api/projects/brand-proj/artifacts/brand-icons/icon-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'import-svgs',
          icons: [
            {
              name: 'custom:spark',
              svg: '<svg viewBox="0 0 24 24"><path d="M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9Z"/></svg>',
            },
          ],
        }),
      },
    );
    expect(iconImport.status).toBe(200);
    expect(iconImport.data).toMatchObject({ revision: 1, imported: ['custom:spark'] });

    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/brand-logo/payload', {
      method: 'PUT',
      body: JSON.stringify({ kind: 'logo', title: 'Brand Logo', payload: { schemaVersion: 1 } }),
    });
    const logoImport = await jsonReq(
      baseUrl,
      '/api/projects/brand-proj/artifacts/brand-logo/logo-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'import-svg',
          lockup: 'mark',
          colorway: 'full',
          svg: '<svg viewBox="0 0 128 128"><circle cx="64" cy="64" r="52" fill="#c86446"/></svg>',
        }),
      },
    );
    expect(logoImport.status).toBe(200);
    expect(logoImport.data).toMatchObject({ revision: 1, lockup: 'mark', colorway: 'full' });

    const logoExport = await jsonReq<{ zipBase64?: string; zipBuffer?: unknown }>(
      baseUrl,
      '/api/projects/brand-proj/artifacts/brand-logo/logo-ops',
      {
        method: 'POST',
        body: JSON.stringify({ op: 'export-brand-kit' }),
      },
    );
    expect(logoExport.status).toBe(200);
    expect(typeof logoExport.data.zipBase64).toBe('string');
    expect(logoExport.data.zipBuffer).toBeUndefined();
    const logoZipFiles = Object.keys(
      unzipSync(new Uint8Array(Buffer.from(logoExport.data.zipBase64!, 'base64'))),
    );
    expect(logoZipFiles).toEqual(
      expect.arrayContaining(['svg/mark-full.svg', 'favicon.ico', 'apple-touch-icon.png', 'icon-512.png']),
    );

    // 3. Create Design System referencing pal-ds + brand-icons, and Design canvas referencing DS + pal-direct + brand-logo
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/ds-core', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'design-system',
        title: 'Core DS',
        html: '<!doctype html><html><body>DS</body></html>',
      }),
    });
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/ds-core/refs', {
      method: 'PATCH',
      body: JSON.stringify({
        refs: [
          { artifactId: 'pal-ds', kind: 'palette', alias: 'theme' },
          { artifactId: 'brand-icons', kind: 'icon', alias: 'nav' },
        ],
      }),
    });

    const initialCanvasHtml = [
      '<!doctype html><html><head></head><body>',
      '<section data-ae-frame="hero" data-title="Hero">',
      '  <header data-dc-id="top-nav"><span data-ae-logo="@brand/mark"></span><span data-ae-icon="@nav/custom:spark"></span></header>',
      '</section>',
      '<section data-ae-frame="locked-footer" data-title="Locked Footer">',
      '  <footer><span data-ae-icon="@nav/custom:spark"></span></footer>',
      '</section>',
      '</body></html>',
    ].join('\n');

    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/home-page', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'design',
        title: 'Home Page',
        html: initialCanvasHtml,
      }),
    });
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/home-page/refs', {
      method: 'PATCH',
      body: JSON.stringify({
        refs: [
          { artifactId: 'ds-core', kind: 'design-system', alias: 'ds' },
          { artifactId: 'pal-direct', kind: 'palette', alias: 'override' },
          { artifactId: 'brand-logo', kind: 'logo', alias: 'brand' },
        ],
      }),
    });

    // 4. Verify linked-assets resolves Direct > Transitive palette CSS and reports outdated icon/logo refs
    const linkedBefore = await jsonReq<{
      paletteCss: string;
      outdatedRefs: Array<{ artifactId: string; kind: string; currentRevision: number }>;
    }>(baseUrl, '/api/projects/brand-proj/artifacts/home-page/linked-assets');
    expect(linkedBefore.status).toBe(200);
    expect(linkedBefore.data.paletteCss).toContain('--color-background: #fcfaf7;');
    expect(linkedBefore.data.outdatedRefs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ artifactId: 'brand-icons', kind: 'icon', currentRevision: 1 }),
        expect.objectContaining({ artifactId: 'brand-logo', kind: 'logo', currentRevision: 1 }),
      ]),
    );

    // 5. Lock `locked-footer` frame and verify icon sync-canvas aborts atomically with 423 (zero partial write!)
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/home-page/locks', {
      method: 'PUT',
      body: JSON.stringify({ frames: ['locked-footer'], elements: [] }),
    });

    const blockedIconSync = await jsonReq(
      baseUrl,
      '/api/projects/brand-proj/artifacts/brand-icons/icon-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'sync-canvas',
          targetArtifactId: 'home-page',
        }),
      },
    );
    expect(blockedIconSync.status).toBe(423);

    const unchangedCanvas = await jsonReq<{ html: string }>(
      baseUrl,
      '/api/projects/brand-proj/artifacts/home-page',
    );
    expect(unchangedCanvas.data.html).toContain('<span data-ae-icon="@nav/custom:spark"></span>');

    // Logo slot is ONLY in unlocked `hero` frame -> logo sync-canvas succeeds and clears brand-logo from outdatedRefs!
    const okLogoSync = await jsonReq<{ updatedCount: number; syncedRevision: number }>(
      baseUrl,
      '/api/projects/brand-proj/artifacts/brand-logo/logo-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'sync-canvas',
          targetArtifactId: 'home-page',
        }),
      },
    );
    expect(okLogoSync.status).toBe(200);
    expect(okLogoSync.data).toMatchObject({ updatedCount: 1, syncedRevision: 1 });

    const linkedAfterLogoSync = await jsonReq<{
      outdatedRefs: Array<{ artifactId: string }>;
    }>(baseUrl, '/api/projects/brand-proj/artifacts/home-page/linked-assets');
    expect(linkedAfterLogoSync.data.outdatedRefs.map((r) => r.artifactId)).not.toContain(
      'brand-logo',
    );

    // Unlock `locked-footer` and verify icon sync-canvas updates both frames atomically
    await jsonReq(baseUrl, '/api/projects/brand-proj/artifacts/home-page/locks', {
      method: 'PUT',
      body: JSON.stringify({ frames: [], elements: [] }),
    });
    const okIconSync = await jsonReq<{ updatedCount: number; syncedRevision: number }>(
      baseUrl,
      '/api/projects/brand-proj/artifacts/home-page/icon-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'sync-canvas',
          alias: 'nav',
        }),
      },
    );
    expect(okIconSync.status).toBe(200);
    expect(okIconSync.data).toMatchObject({ updatedCount: 2, syncedRevision: 1 });

    const syncedCanvas = await jsonReq<{ html: string }>(
      baseUrl,
      '/api/projects/brand-proj/artifacts/home-page',
    );
    expect(syncedCanvas.data.html).toContain('data-ae-generated="logo"');
    expect(syncedCanvas.data.html).toContain('data-ae-generated="icon"');

    // Confirm WS broadcasts fired for domain mutations
    await new Promise((r) => setTimeout(r, 40));
    expect(wsEvents.some((e) => e.type === 'artifact.updated' && e.artifactId === 'brand-icons')).toBe(
      true,
    );
    expect(wsEvents.some((e) => e.type === 'artifact.updated' && e.artifactId === 'home-page')).toBe(
      true,
    );
  });

  it('compiles font-ops into artifacts/<id>/files/ and serves CORS-enabled font binaries to sandboxed Origin: null iframes', async () => {
    const { baseUrl } = await bootTestDaemon();

    await jsonReq(baseUrl, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'type-proj', name: 'Typography' }),
    });

    const prep = await jsonReq<{
      jobId: string;
      gridInputPath: string;
    }>(baseUrl, '/api/projects/type-proj/artifacts/hero-serif/font-ops', {
      method: 'POST',
      body: JSON.stringify({
        op: 'prepare',
        title: 'Hero Display',
        skeletonPreset: 'inter-bold',
        customText: 'AB',
      }),
    });
    expect(prep.status).toBe(200);
    expect(prep.data.jobId).toBeTruthy();

    const compiled = await jsonReq<{
      style: { woff2File: string; ttfFile: string };
      summary: { kind: string; family: string };
    }>(baseUrl, '/api/projects/type-proj/artifacts/hero-serif/font-ops', {
      method: 'POST',
      body: JSON.stringify({
        op: 'compile',
        jobId: prep.data.jobId,
        familyName: 'Vibit Sans Display',
        gridImagePath: prep.data.gridInputPath,
      }),
    });
    expect(compiled.status).toBe(200);
    expect(compiled.data.summary).toMatchObject({
      kind: 'font',
      family: 'Vibit Sans Display',
    });

    const woff2Name = compiled.data.style.woff2File;
    expect(woff2Name).toMatch(/\.woff2$/);

    // Fetch binary font with sandboxed iframe `Origin: null` (no session token) -> must return 200 with CORS `*`!
    const fontRes = await fetch(
      `${baseUrl}/api/projects/type-proj/artifacts/hero-serif/files/${encodeURIComponent(woff2Name)}`,
      {
        headers: {
          Origin: 'null',
        },
      },
    );
    expect(fontRes.status).toBe(200);
    expect(fontRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(fontRes.headers.get('content-type')).toBe('font/woff2');
    const fontBytes = Buffer.from(await fontRes.arrayBuffer());
    expect(fontBytes.subarray(0, 4).toString('ascii')).toBe('wOF2');

    // Path traversal / dotfile must be rejected with 400
    const badRes = await fetch(
      `${baseUrl}/api/projects/type-proj/artifacts/hero-serif/files/${encodeURIComponent('.hidden.woff2')}`,
    );
    expect(badRes.status).toBe(400);

    // Verify linked-assets emits liveUrl pointing at the daemon /files/ route + base64 offline @font-face
    await jsonReq(baseUrl, '/api/projects/type-proj/artifacts/poster', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'design',
        title: 'Poster',
        html: '<!doctype html><html><body><h1>AB</h1></body></html>',
      }),
    });
    await jsonReq(baseUrl, '/api/projects/type-proj/artifacts/poster/refs', {
      method: 'PATCH',
      body: JSON.stringify({
        refs: [{ artifactId: 'hero-serif', kind: 'font', alias: 'display' }],
      }),
    });

    const bundle = await jsonReq<{
      liveFontCss: string;
      offlineFontCss: string;
    }>(baseUrl, '/api/projects/type-proj/artifacts/poster/linked-assets');
    expect(bundle.status).toBe(200);
    expect(bundle.data.liveFontCss).toContain(
      `/api/projects/type-proj/artifacts/hero-serif/files/${encodeURIComponent(woff2Name)}`,
    );
    expect(bundle.data.offlineFontCss).toContain('data:font/woff2;base64,');
  });

  it('handles PaletteWorkbench Record swatches, custom-palette steps, dot-separated locks.items, inline icon/logo upsert round-trips, and secondary DS root isolation', async () => {
    const { baseUrl } = await bootTestDaemon();

    await jsonReq(baseUrl, '/api/projects', {
      method: 'POST',
      body: JSON.stringify({ id: 'audit-proj', name: 'Audit Regression' }),
    });

    // 1. PaletteWorkbench Record<string,string> swatches + semanticTokens -> export & generate-ramp succeed!
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/wb-pal/payload', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'palette',
        title: 'Workbench Palette',
        payload: {
          ramps: [
            {
              id: 'primary',
              name: 'Brand Primary',
              role: 'primary',
              seed: '#c86446',
              swatches: { '50': '#fdf4f1', '500': '#c86446', '950': '#2a120b' },
            },
            {
              id: 'neutral',
              name: 'Neutral Slate',
              role: 'neutral',
              seed: '#646b78',
              swatches: { '50': '#f8f9fb', '500': '#646b78', '950': '#0f1218' },
            },
          ],
          semanticTokens: {
            light: {
              background: '#f7f7f8',
              surface: '#ffffff',
              foreground: '#111318',
              muted: '#5e6470',
              accent: '#c86446',
              border: '#dfe2e8',
              success: '#16804d',
              warning: '#b86e00',
              danger: '#c63d3d',
            },
            dark: {
              background: '#0b0d11',
              surface: '#14171f',
              foreground: '#f3f5f8',
              muted: '#a3acb9',
              accent: '#f29a7e',
              border: '#262b36',
              success: '#5dd399',
              warning: '#f7b738',
              danger: '#f78e8e',
            },
          },
        },
      }),
    });

    const palExport = await jsonReq<{ tokensCss: string; zipBase64: string }>(
      baseUrl,
      '/api/projects/audit-proj/artifacts/wb-pal/palette-ops',
      { method: 'POST', body: JSON.stringify({ op: 'export' }) },
    );
    expect(palExport.status).toBe(200);
    expect(palExport.data.tokensCss).toContain('--color-primary-500: #c86446;');
    expect(palExport.data.tokensCss).toContain('--color-background: #f7f7f8;');

    // Lock dot-separated swatch "primary.500" -> generate-ramp MUST reject with 423 ITEM_LOCKED!
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/wb-pal/locks', {
      method: 'PUT',
      body: JSON.stringify({ frames: [], elements: [], items: ['primary.500'] }),
    });
    const lockedRamp = await jsonReq(
      baseUrl,
      '/api/projects/audit-proj/artifacts/wb-pal/palette-ops',
      {
        method: 'POST',
        body: JSON.stringify({ op: 'generate-ramp', rampId: 'primary', seed: '#2563eb' }),
      },
    );
    expect(lockedRamp.status).toBe(423);

    // Lock dot-separated semantic token "semantic.light.accent" -> import-tokens changing accent MUST reject with 423!
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/wb-pal/locks', {
      method: 'PUT',
      body: JSON.stringify({ frames: [], elements: [], items: ['semantic.light.accent'] }),
    });
    const lockedSemanticImport = await jsonReq(
      baseUrl,
      '/api/projects/audit-proj/artifacts/wb-pal/palette-ops',
      {
        method: 'POST',
        body: JSON.stringify({
          op: 'import-tokens',
          content: ':root { --color-accent: #112233; }',
        }),
      },
    );
    expect(lockedSemanticImport.status).toBe(423);

    // Unlock and verify generate-ramp succeeds on Record-swatches neutral sibling without TypeError!
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/wb-pal/locks', {
      method: 'PUT',
      body: JSON.stringify({ frames: [], elements: [], items: [] }),
    });
    const okRamp = await jsonReq(
      baseUrl,
      '/api/projects/audit-proj/artifacts/wb-pal/palette-ops',
      {
        method: 'POST',
        body: JSON.stringify({ op: 'generate-ramp', rampId: 'primary', seed: '#2563eb' }),
      },
    );
    expect(okRamp.status).toBe(200);

    // 2. Inline upsert_typed_artifact icon & logo export round-trips
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/inline-icons/payload', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'icon',
        title: 'Inline Icons',
        payload: {
          style: 'outline',
          revision: 1,
          icons: {
            'custom:star': {
              current: 'custom:star-v1',
              history: ['custom:star-v1'],
              svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2l3 7h7l-5.5 4.5L18 21l-6-4-6 4 1.5-7.5L2 9h7z"/></svg>',
            },
          },
        },
      }),
    });
    const inlineIconExport = await jsonReq<{ zipBase64: string }>(
      baseUrl,
      '/api/projects/audit-proj/artifacts/inline-icons/icon-ops',
      { method: 'POST', body: JSON.stringify({ op: 'export' }) },
    );
    expect(inlineIconExport.status).toBe(200);
    expect(
      Object.keys(unzipSync(new Uint8Array(Buffer.from(inlineIconExport.data.zipBase64, 'base64')))),
    ).toContain('custom-star.svg');

    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/inline-logo/payload', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'logo',
        title: 'Inline Logo',
        payload: {
          brandName: 'AuditCo',
          revision: 1,
          clearspaceRatio: 0.25,
          lockups: {
            mark: {
              full: {
                svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="8" y="8" width="48" height="48" rx="12" fill="#2563eb"/></svg>',
              },
            },
          },
        },
      }),
    });
    const inlineLogoExport = await jsonReq<{ zipBase64: string }>(
      baseUrl,
      '/api/projects/audit-proj/artifacts/inline-logo/logo-ops',
      { method: 'POST', body: JSON.stringify({ op: 'export-brand-kit' }) },
    );
    expect(inlineLogoExport.status).toBe(200);
    expect(
      Object.keys(unzipSync(new Uint8Array(Buffer.from(inlineLogoExport.data.zipBase64, 'base64')))),
    ).toContain('svg/mark-full.svg');

    // 3. Secondary DS & unbound canvas do NOT fall back to primary/root design-system files
    const dsPackRes = await jsonReq(baseUrl, '/api/projects/audit-proj/design-system/package', {
      method: 'PUT',
      body: JSON.stringify({
        artifactId: 'ds-primary',
        title: 'Primary DS',
        tokens: {
          color: { tokens: [{ name: 'ae-accent', value: '#111111', usage: 'Accent' }] },
          type: { families: { sans: 'Inter, sans-serif' }, groups: [] },
        },
        readme: '# Primary Root DS\n',
      }),
    });
    expect(dsPackRes.status).toBe(200);
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/ds-secondary', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'design-system',
        title: 'Secondary DS',
        html: '<!doctype html><html><body>Secondary</body></html>',
      }),
    });
    await jsonReq(baseUrl, '/api/projects/audit-proj/artifacts/unbound-page', {
      method: 'PUT',
      body: JSON.stringify({
        kind: 'design',
        title: 'Unbound Page',
        html: '<!doctype html><html><body>Unbound</body></html>',
      }),
    });

    const primaryFile = await jsonReq(
      baseUrl,
      '/api/projects/audit-proj/design-system/file?path=README.md&artifactId=ds-primary',
    );
    expect(primaryFile.status).toBe(200);

    const secondaryFile = await jsonReq(
      baseUrl,
      '/api/projects/audit-proj/design-system/file?path=README.md&artifactId=ds-secondary',
    );
    expect(secondaryFile.status).toBe(404);

    const unboundFile = await jsonReq(
      baseUrl,
      '/api/projects/audit-proj/design-system/file?path=README.md&artifactId=unbound-page',
    );
    expect(unboundFile.status).toBe(404);
  });
});
