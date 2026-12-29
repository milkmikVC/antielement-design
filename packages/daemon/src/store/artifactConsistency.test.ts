import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getArtifactDir, getArtifactArchivePath, type ArtifactRef } from '@antielement/shared';
import {
  archiveArtifact, createProject, duplicateArtifact, getArtifact, getDesignSystem, getProjectManifest,
  moveArtifact, updateArtifactMeta, updateArtifactRefs, upsertArtifact,
  upsertArtifactPayload, upsertDesignSystemPackage, writeArtifactLocks,
} from '../store.js';
import { executeArtifactDomainOp, getArtifactLinkedAssetsBundle } from './domainOpsRouter.js';

let homeDir: string;
const svg = (r: number) => '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="' + r + '"/></svg>';
const iconRef: ArtifactRef = { kind: 'icon', artifactId: 'icons', alias: 'ui' };
const html = '<!doctype html><html><body><span data-ae-icon="@ui/one"></span>' +
  '<span data-ae-icon="@ui/two"></span></body></html>';
const read = (id: string) => getArtifact('a', id, homeDir);
const locks = (id: string, ...items: string[]) =>
  writeArtifactLocks('a', id, { frames: [], elements: [], items }, homeDir);
const link = (id: string, refs: ArtifactRef[]) => updateArtifactRefs('a', id, refs, homeDir);
const bundle = (id: string) =>
  getArtifactLinkedAssetsBundle({ projectId: 'a', artifactId: id, homeDir });
const op = (artifactId: string, domain: Parameters<typeof executeArtifactDomainOp>[0]['domain'],
  body: Record<string, unknown>) =>
  executeArtifactDomainOp({ projectId: 'a', artifactId, domain, body, homeDir });
const icons = (r: number) => op('icons', 'icon-ops', {
  op: 'import-svgs', icons: [{ name: 'one', svg: svg(r) }, { name: 'two', svg: svg(r + 1) }],
});
const sync = (targetArtifactId: string, names?: string[]) =>
  op('icons', 'icon-ops', { op: 'sync-canvas', targetArtifactId, names });

beforeEach(async () => {
  homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ae-consistency-'));
  for (const id of ['a', 'b']) await createProject({ id, name: id }, homeDir);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(homeDir, { recursive: true, force: true });
});

describe('artifact file lifecycle', () => {
  it.each([false, true])('preserves case-only destinations and refuses explicit collisions (archived=%s)', async archived => {
    await upsertArtifact('a', 'sheet', { html }, homeDir);
    await upsertArtifact('b', 'Sheet', { html: '<h1>Keep</h1>' }, homeDir);
    if (archived) {
      await archiveArtifact('a', 'sheet', homeDir);
      await archiveArtifact('b', 'Sheet', homeDir);
    }
    if (!archived) await updateArtifactMeta('b', 'Sheet', { locked: true }, homeDir);
    const protectedPath = archived ? getArtifactArchivePath('b', 'Sheet', homeDir)
      : path.join(getArtifactDir('b', 'Sheet', homeDir), 'index.html');
    const before = await fs.readFile(protectedPath);
    await expect(duplicateArtifact('a', 'sheet', { targetArtifactId: 'SHEET' }, homeDir))
      .rejects.toMatchObject({ statusCode: 409 });
    await expect(moveArtifact('a', 'sheet', { targetProjectId: 'b', targetArtifactId: 'sheet' }, homeDir))
      .rejects.toMatchObject({ statusCode: 409 });
    const moved = await moveArtifact('a', 'sheet', { targetProjectId: 'b' }, homeDir);
    expect(moved.meta.id).toBe('sheet-2');
    expect(await fs.readFile(protectedPath)).toEqual(before);
    expect(moved.targetManifest.artifacts[0]).toMatchObject(archived ? { archived: true } : { locked: true });
  });

  it('never removes the published copy after a cleanup error', async () => {
    await upsertArtifact('a', 'page', { html }, homeDir);
    const source = getArtifactDir('a', 'page', homeDir);
    const rm = fs.rm.bind(fs);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (file === source) throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
      await rm(file, options);
    });
    await moveArtifact('a', 'page', { targetProjectId: 'b' }, homeDir);
    expect(console.warn).toHaveBeenCalled();
    expect((await getProjectManifest('a', homeDir)).artifacts).toHaveLength(0);
    expect((await getArtifact('b', 'page', homeDir)).html).toBe(html);
  });
});

describe('all artifact writers', () => {
  it('refuses a design-system package that collides with an existing canvas before any writes', async () => {
    const tokens = { color: { tokens: [{ name: 'accent', value: '#abcdef', usage: 'Accent' }] } };
    await upsertDesignSystemPackage('a', { artifactId: 'ds', title: 'Original', tokens }, homeDir);
    const id = 'product-system';
    await upsertArtifact('a', id, {
      html: '<section data-ae-frame="keep">My draft</section>', designSystemId: 'ds',
    }, homeDir);
    await writeArtifactLocks('a', id, { frames: ['keep'], elements: [] }, homeDir);
    const before = await read(id);
    const root = await getDesignSystem('a', homeDir);
    for (const artifactId of [undefined, id]) {
      await expect(upsertDesignSystemPackage('a', {
        title: 'Product', artifactId, tokens, syncToProject: true,
      }, homeDir)).rejects.toMatchObject({ statusCode: 409 });
    }
    expect(await read(id)).toEqual(before);
    expect(await getDesignSystem('a', homeDir)).toBe(root);
    expect((await getProjectManifest('a', homeDir)).primaryDesignSystemId).toBe('ds');
  });

  it('protects the kind and validates old designSystemId writes as strictly as refs', async () => {
    await upsertArtifactPayload('a', 'brand', { kind: 'palette', payload: { seed: 'keep' } }, homeDir);
    const badKind = { code: 'UNSUPPORTED_ARTIFACT_KIND' };
    await expect(updateArtifactMeta('a', 'brand', { kind: 'logo' }, homeDir)).rejects.toMatchObject(badKind);
    await expect(upsertDesignSystemPackage('a', {
      title: 'Brand', artifactId: 'brand',
      tokens: { color: { tokens: [{ name: 'accent', value: '#abcdef', usage: 'Accent' }] } },
    }, homeDir)).rejects.toMatchObject(badKind);
    await expect(upsertArtifact('a', 'BRAND', { html }, homeDir)).rejects.toMatchObject({ statusCode: 409 });
    expect((await read('brand')).payload).toEqual({ seed: 'keep' });
    await upsertArtifact('a', 'page', { html }, homeDir);
    for (const designSystemId of ['missing', 'brand', 'page']) {
      await expect(updateArtifactMeta('a', 'page', { designSystemId }, homeDir))
        .rejects.toMatchObject({ code: 'INVALID_ARTIFACT_REFERENCE' });
      await expect(upsertArtifact('a', 'page', { html: 'bad', designSystemId }, homeDir))
        .rejects.toMatchObject({ code: 'INVALID_ARTIFACT_REFERENCE' });
    }
    expect((await read('page')).html).toBe(html);
  });

  it('blocks both raw icon removal and domain replacement, allows unrelated edits, rejects stale saves', async () => {
    await icons(3);
    const initial = await read('icons');
    await locks('icons', 'one');
    await expect(icons(4)).rejects.toMatchObject({ statusCode: 423 });
    await expect(upsertArtifactPayload('a', 'icons', { payload: { icons: {} } }, homeDir))
      .rejects.toMatchObject({ statusCode: 423 });
    expect((await read('icons')).payload).toEqual(initial.payload);
    await op('icons', 'icon-ops', { op: 'import-svgs', icons: [{ name: 'two', svg: svg(8) }] });
    await expect(upsertArtifactPayload('a', 'icons', {
      payload: initial.payload!, expectedUpdatedAt: initial.meta.updatedAt,
    }, homeDir)).rejects.toMatchObject({ statusCode: 409 });
  });

  it.each([
    ['icon', 'one', { icons: [{ name: 'custom:one', svg: svg(2) }] }],
    ['logo', 'mark:full', { lockups: { mark: svg(3) } }],
  ] as const)('protects legacy %s entries on full replacement', async (kind, key, payload) => {
    await upsertArtifactPayload('a', 'legacy', { kind, payload }, homeDir);
    await locks('legacy', key);
    await expect(upsertArtifactPayload('a', 'legacy', { payload: {} }, homeDir))
      .rejects.toMatchObject({ statusCode: 423 });
  });

  it('checks implicit semantic changes and removed swatches with the same rules as raw writes', async () => {
    const generate = (seed: string) => op('pal', 'palette-ops', { op: 'generate-ramp', id: 'neutral', seed });
    await generate('#555555');
    await op('pal', 'palette-ops', { op: 'import-tokens', source: ':root { --color-background: #ededed; }' });
    const before = await read('pal');
    await locks('pal', 'semantic.light.background');
    await expect(generate('#333333')).rejects.toMatchObject({ statusCode: 423 });
    await expect(upsertArtifactPayload('a', 'pal', {
      payload: { ...before.payload, semanticTokens: { light: { background: '#000000' } } },
    }, homeDir)).rejects.toMatchObject({ statusCode: 423 });
    await locks('pal', 'neutral.500');
    await expect(op('pal', 'palette-ops', {
      op: 'generate-ramp', id: 'neutral', steps: [100, 200], seed: '#555555',
    })).rejects.toMatchObject({ statusCode: 423 });
    expect((await read('pal')).payload).toEqual(before.payload);
  });

  it('allows specimen and clearspace changes without replacing protected assets', async () => {
    await op('brand', 'logo-ops', { op: 'import-svg', lockup: 'mark', colorway: 'full', svg: svg(6) });
    await locks('brand', 'mark/full');
    const brand = await read('brand');
    await upsertArtifactPayload('a', 'brand', { payload: { ...brand.payload, clearspaceRatio: 0.3 } }, homeDir);
    await expect(upsertArtifactPayload('a', 'brand', { payload: { variants: {} } }, homeDir))
      .rejects.toMatchObject({ statusCode: 423 });
    const styles = [{ styleName: 'Bold', coveredChars: ['A'], woff2File: 'demo.woff2' }];
    await upsertArtifactPayload('a', 'type', { kind: 'font', payload: { styles } }, homeDir);
    await locks('type', 'Bold:A');
    await op('type', 'font-ops', { op: 'update-specimen', fontSize: 72, sampleText: 'Alpha' });
    expect((await read('type')).payload?.specimen).toMatchObject({ fontSize: 72, sampleText: 'Alpha' });
    await expect(upsertArtifactPayload('a', 'type', { payload: { styles: [] } }, homeDir))
      .rejects.toMatchObject({ statusCode: 423 });
  });
});

describe('consumer snapshot progress and icon versions', () => {
  it('rejects a stale source or mismatched alias even on partial canvas sync', async () => {
    await icons(2);
    await op('replacement', 'icon-ops', {
      op: 'import-svgs', icons: [{ name: 'one', svg: svg(8) }, { name: 'two', svg: svg(9) }],
    });
    await upsertArtifact('a', 'page', { html }, homeDir);
    await link('page', [iconRef]);
    await sync('page');
    await link('page', [{ ...iconRef, artifactId: 'replacement' }]);
    const request = { op: 'sync-canvas', targetArtifactId: 'page', alias: 'ui' };
    await op('replacement', 'icon-ops', request);
    const before = await read('page');
    expect(before.html).toContain('r="8"');
    for (const names of [undefined, ['one']]) {
      await expect(op('icons', 'icon-ops', { ...request, names })).rejects.toMatchObject({ statusCode: 409 });
    }
    await expect(op('replacement', 'icon-ops', { ...request, alias: 'old' }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(await read('page')).toEqual(before);
    expect((await bundle('page')).outdatedRefs).toEqual([]);
  });

  it('restores the sync prompt on undo and clears it on redo for direct and inherited icons', async () => {
    await icons(2);
    await upsertArtifact('a', 'system', { html, kind: 'design-system' }, homeDir);
    await link('system', [iconRef]);
    await upsertArtifact('a', 'page', { html, designSystemId: 'system' }, homeDir);
    for (const id of ['system', 'page']) {
      await sync(id);
      const synced = await read(id);
      const save = (source: string, revision: number) => upsertArtifact('a', id, {
        html: source, syncedRefs: [{ ...iconRef, lastSyncedRevision: revision }],
      }, homeDir);
      await save(html, 0);
      expect((await bundle(id)).outdatedRefs).toMatchObject([{ ...iconRef, currentRevision: 1 }]);
      if (id === 'page') expect((await bundle('system')).outdatedRefs).toEqual([]);
      await save(synced.html, 1);
      expect((await bundle(id)).outdatedRefs).toEqual([]);
    }
  });

  it('keeps full, partial and inherited progress separate across consumers', async () => {
    await icons(2);
    await upsertArtifact('a', 'system', { html, kind: 'design-system' }, homeDir);
    await link('system', [iconRef]);
    for (const page of ['page', 'other']) {
      await upsertArtifact('a', page, { html, designSystemId: 'system' }, homeDir);
    }
    await sync('system');
    expect((await bundle('system')).outdatedRefs).toHaveLength(0);
    expect((await bundle('page')).outdatedRefs).toHaveLength(1);
    await sync('page');
    expect((await bundle('page')).outdatedRefs).toHaveLength(0);
    expect((await read('page')).meta.refs?.map(r => r.kind)).toEqual(['design-system']);
    expect((await bundle('other')).outdatedRefs).toHaveLength(1);
    await icons(6);
    await sync('system', ['one']);
    expect((await bundle('system')).outdatedRefs[0]?.lastSyncedRevision).toBe(1);
    expect((await read('system')).html).toContain('r="6"');
    expect((await read('system')).html).toContain('r="3"');
    await sync('system');
    expect((await bundle('system')).outdatedRefs).toHaveLength(0);
    expect((await bundle('page')).outdatedRefs[0]?.currentRevision).toBe(2);
    await updateArtifactMeta('a', 'page', { designSystemId: null }, homeDir);
    expect((await read('page')).meta.inheritedSync).toBeUndefined();
  });

  it('never acknowledges an entire logo library for one lockup or a failed write', async () => {
    await op('logo', 'logo-ops', { op: 'import-svg', lockup: 'mark', colorway: 'full', svg: svg(4) });
    const initial = '<html><body><span data-ae-logo="@brand/mark"></span></body></html>';
    await upsertArtifact('a', 'target', { html: initial }, homeDir);
    await link('target', [{ kind: 'logo', artifactId: 'logo', alias: 'brand' }]);
    const full = { op: 'sync-canvas', targetArtifactId: 'target' };
    await expect(op('logo', 'logo-ops', { ...full, expectedUpdatedAt: 'stale' }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect((await read('target')).html).toBe(initial);
    await op('logo', 'logo-ops', { ...full, lockups: ['mark'] });
    expect((await read('target')).html).toContain('data-ae-generated="logo"');
    expect((await bundle('target')).outdatedRefs).toHaveLength(1);
    await op('logo', 'logo-ops', full);
    expect((await bundle('target')).outdatedRefs).toHaveLength(0);
  });

  it('loads the real history and can restore the oldest of three imports', async () => {
    for (const r of [2, 3, 4]) await icons(r);
    const { versions } = (await op('icons', 'icon-ops', { op: 'history', name: 'one' })).response;
    expect(versions).toHaveLength(3);
    const first = (versions as { versionId: string; content: string }[])[0]!;
    expect(first.content).toContain('r="2"');
    await op('icons', 'icon-ops', {
      op: 'select', changes: [{ name: 'one', versionId: first.versionId }], expectedRevision: 3,
    });
    expect((await read('icons')).payload?.icons).toMatchObject({ 'custom:one': { current: first.versionId } });
  });
});
