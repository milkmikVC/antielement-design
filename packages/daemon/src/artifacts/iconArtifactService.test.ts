import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getArtifactLocksPath, getProjectDir } from '@antielement/shared';
import { iconOperation } from '../iconForgeService.js';
import { createProject, StoreError, writeFileAtomic } from '../store.js';
import {
  handleIconArtifactOp,
  importLegacyProjectIconsToArtifact,
  type IconArtifactPayload,
} from './index.js';

describe('iconArtifactService', () => {
  let homeDir: string;
  const projectId = 'icon-proj';
  const artifactId = 'ui-icons';

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-icon-art-test-'));
    await createProject({ id: projectId, name: 'Icon Project' }, homeDir);
  });

  afterEach(async () => {
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  it('prepares, compiles candidates without auto-approving, enforces 409/423 on select, and exports ZIP', async () => {
    const prep = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'prepare',
      {
        style: 'outline',
        cells: [
          { name: 'lucide:home', reference: true },
          { name: 'lucide:bell', brief: 'minimal bell' },
          { name: 'lucide:check', brief: 'crisp check' },
          { name: 'lucide:plus', brief: 'geometric plus' },
        ],
      },
      homeDir,
    )) as { jobId: string; gridBase64: string; revision: number };

    expect(prep.revision).toBe(0);
    expect(prep.gridBase64.length).toBeGreaterThan(100);

    // Compile the rendered template grid (contains crisp black outline shapes in cells 2..4)
    const compiled = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'compile',
      { jobId: prep.jobId, imageBase64: prep.gridBase64 },
      homeDir,
    )) as {
      versions: Array<{ name: string; versionId: string; addedWidth?: number }>;
      pendingCandidates: number;
      revision: number;
    };

    expect(compiled.versions.length).toBeGreaterThanOrEqual(3);
    expect(compiled.pendingCandidates).toBe(compiled.versions.length);
    // Candidates must NOT auto-approve!
    const listedBefore = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'list',
      {},
      homeDir,
    )) as { revision: number; icons: IconArtifactPayload['icons'] };
    expect(listedBefore.revision).toBe(0);
    expect(Object.keys(listedBefore.icons)).toHaveLength(0);

    const bellCandidate = compiled.versions.find(
      (v) => v.name === 'lucide:bell' && !v.addedWidth,
    )!;
    const checkCandidate = compiled.versions.find(
      (v) => v.name === 'lucide:check' && !v.addedWidth,
    )!;

    // Stale expectedRevision -> 409
    await expect(
      handleIconArtifactOp(
        projectId,
        artifactId,
        'select',
        { expectedRevision: 99, changes: [{ name: 'lucide:bell', versionId: bellCandidate.versionId }] },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 409 } satisfies Partial<StoreError>);

    // Locked icon in locks.items -> 423
    await writeFileAtomic(
      getArtifactLocksPath(projectId, artifactId, homeDir),
      JSON.stringify({ frames: [], elements: [], items: ['lucide:bell'] }),
    );
    await expect(
      handleIconArtifactOp(
        projectId,
        artifactId,
        'select',
        { expectedRevision: 0, changes: [{ name: 'lucide:bell', versionId: bellCandidate.versionId }] },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    // Unlock and approve both icons
    await writeFileAtomic(
      getArtifactLocksPath(projectId, artifactId, homeDir),
      JSON.stringify({ frames: [], elements: [], items: [] }),
    );
    const selected = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'select',
      {
        expectedRevision: 0,
        changes: [
          { name: 'lucide:bell', versionId: bellCandidate.versionId },
          { name: 'lucide:check', versionId: checkCandidate.versionId },
        ],
      },
      homeDir,
    )) as {
      revision: number;
      summary: { kind: 'icon'; count: number; previewSvgs?: string[] };
    };

    expect(selected.revision).toBe(1);
    expect(selected.summary.count).toBe(2);
    expect(selected.summary.previewSvgs).toHaveLength(2);

    const exported = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'export',
      { expectedRevision: 1 },
      homeDir,
    )) as { zipBuffer: Buffer; files: Record<string, string> };

    const unzipped = unzipSync(new Uint8Array(exported.zipBuffer));
    expect(unzipped['lucide-bell.svg']).toBeDefined();
    expect(unzipped['lucide-check.svg']).toBeDefined();
    expect(JSON.parse(strFromU8(unzipped['icons.json']!))).toMatchObject({
      'lucide:bell': 'lucide-bell.svg',
      'lucide:check': 'lucide-check.svg',
    });
  }, 30000);

  it('sanitizes SVGs on import-svgs and atomically rejects sync-canvas with 423 when any targeted slot is locked', async () => {
    const imported = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'import-svgs',
      {
        icons: [
          {
            name: 'spark',
            svg: `<svg viewBox="0 0 24 24" onload="alert(1)"><script>evil()</script><foreignObject><div>bad</div></foreignObject><path d="M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9Z" onclick="hack()"/></svg>`,
          },
        ],
      },
      homeDir,
    )) as { revision: number; payload: IconArtifactPayload };

    expect(imported.revision).toBe(1);
    const savedSvg = imported.payload.icons['custom:spark']!.svg!;
    expect(savedSvg).not.toContain('<script');
    expect(savedSvg).not.toContain('<foreignObject');
    expect(savedSvg).not.toContain('onload');
    expect(savedSvg).not.toContain('onclick');
    expect(savedSvg).toContain('xmlns="http://www.w3.org/2000/svg"');

    const canvasHtml = `<!doctype html><html><body>
      <section data-ae-frame="unlocked-hero" data-title="Hero" data-width="1440" data-height="900">
        <button data-dc-id="cta"><span data-ae-icon="@ui/spark"></span> Launch</button>
        <span data-ae-icon="@other-lib/spark"></span>
      </section>
      <section data-ae-frame="locked-footer" data-title="Footer" data-width="1440" data-height="400">
        <div data-dc-id="footer-brand"><span data-ae-icon="@ui/spark"></span></div>
      </section>
    </body></html>`;

    // Frame "locked-footer" is locked -> MUST throw 423 atomically (NO partial sync of unlocked-hero!)
    await expect(
      handleIconArtifactOp(
        projectId,
        artifactId,
        'sync-canvas',
        {
          targetHtml: canvasHtml,
          alias: 'ui',
          expectedRevision: 1,
          locks: { frames: ['locked-footer'], elements: [] },
        },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    // Element-level CSS selector lock (even without frame lock) -> MUST ALSO throw 423 atomically!
    await expect(
      handleIconArtifactOp(
        projectId,
        artifactId,
        'sync-canvas',
        {
          targetHtml: canvasHtml,
          alias: 'ui',
          expectedRevision: 1,
          locks: {
            frames: [],
            elements: [
              {
                frameId: 'locked-footer',
                dcId: 'footer-brand',
                selector: '[data-dc-id="footer-brand"]',
                lockedAt: '2026-12-28T00:00:00Z',
              },
            ],
          },
        },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    // Unlocked -> syncs @ui/spark in both frames while leaving @other-lib/spark untouched!
    const synced = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'sync-canvas',
      {
        targetHtml: canvasHtml,
        alias: 'ui',
        expectedRevision: 1,
        locks: { frames: [], elements: [] },
      },
      homeDir,
    )) as { html: string; updatedCount: number; syncedRevision: number };

    expect(synced.updatedCount).toBe(2);
    expect(synced.syncedRevision).toBe(1);
    expect(synced.html).toContain('data-ae-generated="icon"');
    expect(synced.html).toContain('<span data-ae-icon="@other-lib/spark"></span>');

    // Even when the SVG is ALREADY identical inside a CSS-selector-locked element (no dcId), sync-canvas MUST throw 423!
    await expect(
      handleIconArtifactOp(
        projectId,
        artifactId,
        'sync-canvas',
        {
          targetHtml: synced.html,
          alias: 'ui',
          locks: {
            frames: [],
            elements: [
              {
                frameId: 'locked-footer',
                selector: 'div',
                lockedAt: '2026-12-28T00:00:00Z',
              },
            ],
          },
        },
        homeDir,
      ),
    ).rejects.toMatchObject({ statusCode: 423 } satisfies Partial<StoreError>);

    // Verify unprefixed icon slot + .ae-iframe-frame JSON bundle syncing + previewSvgs cap at 8
    const nineIcons = Array.from({ length: 9 }, (_, i) => ({
      name: `badge-${i + 1}`,
      svg: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="${i + 2}"/></svg>`,
    }));
    const capRes = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'import-svgs',
      { icons: nineIcons },
      homeDir,
    )) as { summary: { count: number; previewSvgs?: string[] } };
    expect(capRes.summary.count).toBe(10);
    expect(capRes.summary.previewSvgs).toHaveLength(8);

    const iframeBundle = `<!doctype html><html><body>
      <script type="application/json" class="ae-iframe-frame" data-ae-frame="f1" data-ae-title="F1" data-ae-width="1440" data-ae-height="900">{"html":"<div><span data-ae-icon=\\"custom:spark\\"></span></div>"}</script>
    </body></html>`;
    const iframeSynced = (await handleIconArtifactOp(
      projectId,
      artifactId,
      'sync-canvas',
      { targetHtml: iframeBundle, alias: 'ui' },
      homeDir,
    )) as { html: string; updatedCount: number };
    expect(iframeSynced.updatedCount).toBe(1);
    expect(iframeSynced.html).toContain('data-ae-generated=\\"icon\\"');
  });

  it('imports legacy project-root icons non-destructively without deleting legacy files', async () => {
    const legacyPrep = (await iconOperation(
      projectId,
      'prepare',
      {
        style: 'outline',
        cells: [
          { name: 'lucide:home', reference: true },
          { name: 'lucide:star', brief: 'star' },
        ],
      },
      homeDir,
    )) as { jobId: string; gridPath: string };
    const gridB64 = (await fs.readFile(legacyPrep.gridPath)).toString('base64');
    const legacyComp = (await iconOperation(
      projectId,
      'compile',
      { jobId: legacyPrep.jobId, imageBase64: gridB64 },
      homeDir,
    )) as { versions: Array<{ name: string; versionId: string }> };
    const starVer = legacyComp.versions.find((v) => v.name === 'lucide:star')!;
    await iconOperation(
      projectId,
      'select',
      { expectedRevision: 0, changes: [{ name: 'lucide:star', versionId: starVer.versionId }] },
      homeDir,
    );

    const migrated = await importLegacyProjectIconsToArtifact(projectId, 'migrated-icons', homeDir);
    expect(migrated.importedCount).toBe(1);
    expect(migrated.revision).toBe(1);
    expect(migrated.payload.icons['lucide:star']?.current).toBe(starVer.versionId);

    // Verify legacy manifest and version file still exist untouched
    const legacyDir = path.join(getProjectDir(projectId, homeDir), 'icons');
    await expect(fs.access(path.join(legacyDir, 'manifest.json'))).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(legacyDir, 'versions', `${starVer.versionId}.svg`)),
    ).resolves.toBeUndefined();
  });
});
