import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getProjectManifestPath } from '@antielement/shared';
import { decodeImageBuffer, renderGridPng } from '@antielement/font-forge';
import { createProject, StoreError, upsertArtifact, writeFileAtomic } from '../store.js';
import {
  handleFontArtifactOp,
  handleIconArtifactOp,
  handleLogoArtifactOp,
  handlePaletteArtifactOp,
  injectLinkedAssetsIntoHtml,
  resolveLinkedAssetsBundle,
  type ExtendedProjectManifest,
} from './index.js';

describe('logoEngine, logoArtifactService & linkedAssetsResolver', () => {
  let homeDir: string;
  const projectId = 'brand-proj';

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-logo-linked-test-'));
    await createProject({ id: projectId, name: 'Brand Project' }, homeDir);
  });

  afterEach(async () => {
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it('vectorizes high-res multi-color 1024x1024 & 2x2 logo sheets without 24px clamping, enforces atomic 423 sync, and builds valid multi-size ICO + PNG Brand Kit ZIP', async () => {
    // Render a synthetic 1024x1024 3-color geometric logo PNG (charcoal ring with inner hole + cobalt triangle + coral dot)
    const sourceSvg1024 = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
      <rect width="1024" height="1024" fill="#FFFFFF"/>
      <path fill="#111827" fill-rule="evenodd" d="M220 220 H560 V560 H220 Z M310 310 V470 H470 V310 Z"/>
      <polygon fill="#2563EB" points="620,240 840,560 580,560"/>
      <circle fill="#D97757" cx="512" cy="740" r="110"/>
    </svg>`;
    const png1024 = await renderGridPng(sourceSvg1024);

    const prep = (await handleLogoArtifactOp(
      projectId,
      'acme-logo',
      'prepare',
      { lockup: 'mark', mode: 'single', brandName: 'Acme' },
      homeDir,
    )) as { jobId: string; templateBase64: string };
    expect(prep.templateBase64.length).toBeGreaterThan(100);

    const compiled = (await handleLogoArtifactOp(
      projectId,
      'acme-logo',
      'compile',
      { jobId: prep.jobId, imageBase64: png1024.toString('base64'), maxColors: 4 },
      homeDir,
    )) as {
      candidates: Array<{ versionId: string; svg: string; palette: string[]; viewBox: string }>;
    };

    expect(compiled.candidates).toHaveLength(1);
    const cand = compiled.candidates[0]!;
    // High-res 512x512 viewBox (NO 24px clamping!) and 3 quantized color layers!
    expect(cand.viewBox).toBe('0 0 512 512');
    expect(cand.palette.length).toBe(3);
    expect(cand.svg).toContain('viewBox="0 0 512 512"');

    // Also verify 2x2 4-candidate sheet splitting
    const sheet2x2 = await renderGridPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
      <rect width="1024" height="1024" fill="#FFFFFF"/>
      <circle cx="256" cy="256" r="120" fill="#111827"/>
      <rect x="640" y="140" width="220" height="220" fill="#2563EB"/>
      <polygon points="256,620 380,880 132,880" fill="#D97757"/>
      <circle cx="768" cy="768" r="110" fill="#15803D"/>
    </svg>`);
    const compiled2x2 = (await handleLogoArtifactOp(
      projectId,
      'acme-logo',
      'compile',
      { lockup: 'favicon', mode: '2x2', imageBase64: sheet2x2.toString('base64') },
      homeDir,
    )) as { candidates: Array<{ versionId: string }> };
    expect(compiled2x2.candidates).toHaveLength(4);

    // Approve mark (with autoDeriveMono) and favicon
    const selected = (await handleLogoArtifactOp(
      projectId,
      'acme-logo',
      'select',
      {
        expectedRevision: 0,
        autoDeriveMono: true,
        selections: [
          { lockup: 'mark', colorway: 'full', versionId: cand.versionId },
          { lockup: 'favicon', colorway: 'full', versionId: compiled2x2.candidates[0]!.versionId },
        ],
      },
      homeDir,
    )) as { revision: number; summary: { kind: 'logo'; lockups: string[]; colorways: string[] } };

    expect(selected.revision).toBe(1);
    expect(selected.summary.lockups).toEqual(expect.arrayContaining(['mark', 'favicon']));
    expect(selected.summary.colorways).toEqual(
      expect.arrayContaining(['full', 'mono-dark', 'mono-light']),
    );

    // Atomic 423 sync-canvas verification
    const navHtml = `<!doctype html><html><body>
      <section data-ae-frame="header" data-width="1440" data-height="120">
        <a data-dc-id="brand-link"><span data-ae-logo="@acme/mark"></span></a>
      </section>
      <section data-ae-frame="footer" data-width="1440" data-height="200">
        <span data-ae-logo="@acme/mark:mono-light"></span>
      </section>
    </body></html>`;

    await expect(
      handleLogoArtifactOp(
        projectId,
        'acme-logo',
        'sync-canvas',
        {
          targetHtml: navHtml,
          alias: 'acme',
          locks: { frames: ['footer'], elements: [] },
        },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    const synced = (await handleLogoArtifactOp(
      projectId,
      'acme-logo',
      'sync-canvas',
      { targetHtml: navHtml, alias: 'acme', locks: { frames: [], elements: [] } },
      homeDir,
    )) as { html: string; updatedCount: number; syncedRevision: number };
    expect(synced.updatedCount).toBe(2);
    expect(synced.html).toContain('data-ae-generated="logo"');
    expect(synced.html).toContain('fill="#ffffff"');

    // Brand Kit ZIP export: verify binary multi-size favicon.ico (16x16 & 32x32) + 180x180 & 512x512 PNGs
    const kit = (await handleLogoArtifactOp(
      projectId,
      'acme-logo',
      'export-brand-kit',
      {},
      homeDir,
    )) as { zipBuffer: Buffer };

    const unzipped = unzipSync(new Uint8Array(kit.zipBuffer));
    expect(unzipped['svg/mark-full.svg']).toBeDefined();
    expect(unzipped['svg/mark-mono-dark.svg']).toBeDefined();
    expect(unzipped['favicon.svg']).toBeDefined();

    const appleImg = decodeImageBuffer(unzipped['apple-touch-icon.png']!);
    expect(appleImg.width).toBe(180);
    expect(appleImg.height).toBe(180);

    const icon512 = decodeImageBuffer(unzipped['icon-512.png']!);
    expect(icon512.width).toBe(512);
    expect(icon512.height).toBe(512);

    const icoBuf = Buffer.from(unzipped['favicon.ico']!);
    expect(icoBuf.readUInt16LE(0)).toBe(0); // Reserved = 0
    expect(icoBuf.readUInt16LE(2)).toBe(1); // Type = 1 (ICO)
    expect(icoBuf.readUInt16LE(4)).toBe(2); // Count = 2 images (16x16, 32x32)

    const w0 = icoBuf.readUInt8(6);
    const h0 = icoBuf.readUInt8(7);
    const size0 = icoBuf.readUInt32LE(14);
    const off0 = icoBuf.readUInt32LE(18);
    expect([w0, h0]).toEqual([16, 16]);
    const embedded16 = decodeImageBuffer(icoBuf.subarray(off0, off0 + size0));
    expect([embedded16.width, embedded16.height]).toEqual([16, 16]);

    const w1 = icoBuf.readUInt8(22);
    const h1 = icoBuf.readUInt8(23);
    const size1 = icoBuf.readUInt32LE(30);
    const off1 = icoBuf.readUInt32LE(34);
    expect([w1, h1]).toEqual([32, 32]);
    const embedded32 = decodeImageBuffer(icoBuf.subarray(off1, off1 + size1));
    expect([embedded32.width, embedded32.height]).toEqual([32, 32]);

    const manifestJson = JSON.parse(strFromU8(unzipped['brand-kit.json']!)) as { files: string[] };
    expect(manifestJson.files).toContain('favicon.ico');

    // Verify 423 variant lock enforcement on import-svg
    const locksPath = path.join(path.dirname(getProjectManifestPath(projectId, homeDir)), 'artifacts', 'acme-logo', 'locks.json');
    await writeFileAtomic(
      locksPath,
      JSON.stringify({ frames: [], elements: [], items: ['mark:full'] }),
    );
    await expect(
      handleLogoArtifactOp(
        projectId,
        'acme-logo',
        'import-svg',
        { lockup: 'mark', colorway: 'full', svg: '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20"/></svg>' },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);
  }, 30000);

  it('resolves LinkedAssetsBundle with Direct > Transitive DS precedence, offline base64 @font-face CSS, and outdatedRefs detection', async () => {
    // 1. DS palette (blue accent) vs Direct palette (coral accent)
    await handlePaletteArtifactOp(
      projectId,
      'pal-ds',
      'import-tokens',
      { source: ':root { --color-accent: #2563eb; } [data-theme="dark"] { --color-accent: #60a5fa; }' },
      homeDir,
    );
    await handlePaletteArtifactOp(
      projectId,
      'pal-direct',
      'import-tokens',
      { source: ':root { --color-accent: #d97757; } [data-theme="dark"] { --color-accent: #f59e0b; }' },
      homeDir,
    );

    // 2. Font artifact linked via DS
    const fontPrep = (await handleFontArtifactOp(
      projectId,
      'font-ds',
      'prepare',
      { skeletonPreset: 'inter-bold', customText: 'AB' },
      homeDir,
    )) as { jobId: string; gridImageBase64: string };
    await handleFontArtifactOp(
      projectId,
      'font-ds',
      'compile',
      { jobId: fontPrep.jobId, familyName: 'Studio Display', gridImageBase64: fontPrep.gridImageBase64 },
      homeDir,
    );

    // 3. Icon artifact at revision 2 (canvas only synced rev 1 -> outdated!) & Logo artifact at revision 1 (synced rev 1 -> up-to-date!)
    await handleIconArtifactOp(
      projectId,
      'icons-ds',
      'import-svgs',
      { icons: [{ name: 'spark', svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>' }] },
      homeDir,
    );
    await handleIconArtifactOp(
      projectId,
      'icons-ds',
      'import-svgs',
      { icons: [{ name: 'bolt', svg: '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg>' }] },
      homeDir,
    );
    await handleLogoArtifactOp(
      projectId,
      'logo-direct',
      'import-svg',
      { lockup: 'mark', colorway: 'full', svg: '<svg viewBox="0 0 64 64"><rect width="64" height="64"/></svg>' },
      homeDir,
    );

    // 4. Create DS artifact & Design canvas artifact and wire their refs in manifest.json
    await upsertArtifact(projectId, 'core-ds', { kind: 'design-system', html: '<html><body>DS</body></html>' }, homeDir);
    await upsertArtifact(
      projectId,
      'landing-page',
      { kind: 'design', html: '<!doctype html><html><head><title>Landing</title></head><body><h1>Hello</h1></body></html>' },
      homeDir,
    );

    const manifestPath = getProjectManifestPath(projectId, homeDir);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ExtendedProjectManifest;
    const dsMeta = manifest.artifacts.find((a) => a.id === 'core-ds')!;
    dsMeta.refs = [
      { artifactId: 'pal-ds', kind: 'palette', alias: 'theme' },
      { artifactId: 'font-ds', kind: 'font', alias: 'display' },
      { artifactId: 'icons-ds', kind: 'icon', alias: 'icons', lastSyncedRevision: 1 },
    ];
    const pageMeta = manifest.artifacts.find((a) => a.id === 'landing-page')!;
    pageMeta.inheritedSync = [
      { artifactId: 'icons-ds', kind: 'icon', alias: 'icons', lastSyncedRevision: 1 },
    ];
    pageMeta.refs = [
      { artifactId: 'core-ds', kind: 'design-system', alias: 'ds' },
      { artifactId: 'pal-direct', kind: 'palette', alias: 'override' },
      { artifactId: 'logo-direct', kind: 'logo', alias: 'brand', lastSyncedRevision: 1 },
    ];
    await writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    const bundle = await resolveLinkedAssetsBundle(projectId, 'landing-page', {
      homeDir,
      daemonBaseUrl: 'http://127.0.0.1:47821',
      inlineBase64: true,
    });

    // Direct palette (#d97757) MUST win over Transitive DS palette (#2563eb)!
    expect(bundle.paletteCss).toContain('--color-accent: #d97757;');
    expect(bundle.paletteCss).toContain('--ae-color-accent: #f59e0b;');
    expect(bundle.paletteStyleTag).toContain('id="ae-linked-palettes"');

    // Transitive DS font is inherited with both live HTTP URL and offline base64 data URI!
    expect(bundle.fonts).toHaveLength(1);
    expect(bundle.fonts[0]!.family).toBe('Studio Display');
    expect(bundle.liveFontCss).toContain('http://127.0.0.1:47821/api/projects/brand-proj/artifacts/font-ds/files/');
    expect(bundle.offlineFontCss).toContain('data:font/woff2;base64,');

    // Outdated refs: icons-ds is rev 2 vs lastSyncedRevision 1 -> outdated; logo-direct is rev 1 vs 1 -> NOT outdated!
    expect(bundle.outdatedRefs).toEqual([
      {
        artifactId: 'icons-ds',
        kind: 'icon',
        alias: 'icons',
        title: 'icons-ds',
        currentRevision: 2,
        lastSyncedRevision: 1,
      },
    ]);

    const offlineHtml = injectLinkedAssetsIntoHtml(
      '<!doctype html><html><head><title>Export</title></head><body>Hi</body></html>',
      bundle,
      'offline',
    );
    expect(offlineHtml).toContain('id="ae-linked-palettes"');
    expect(offlineHtml).toContain('id="ae-linked-fonts"');
    expect(offlineHtml).toContain('data:font/woff2;base64,');
  });
});
