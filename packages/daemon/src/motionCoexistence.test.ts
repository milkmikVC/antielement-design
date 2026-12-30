import fs from 'node:fs/promises';
import { getArtifactDir } from '@antielement/shared';
import { expect, it } from 'vitest';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
} from './videoMotion/testUtils.js';

it('keeps canvas animation settings and video source separate in one project', async () => {
  const h = await createMotionTestHarness();
  try {
    const projectId = 'both';
    const prefix = `/api/projects/${projectId}/artifacts`;
    const canvas = `${prefix}/canvas`;
    const film = `${prefix}/film`;
    const markers = '<script data-ae-lib="motion"></script>' +
      '<script>const cfg=/*EDITMODE-BEGIN*/{"duration":160}/*EDITMODE-END*/;</script>';
    const files = buildTwoSceneGsapFixtureFiles();
    files['index.html'] = files['index.html']!.replace('</body>', markers + '</body>');
    const patch = { op: 'set', edits: { duration: 240 } };

    expect((await apiJson(h, 'POST', '/api/projects', { id: projectId, name: 'Both' })).status).toBe(201);
    expect((await apiJson(h, 'PUT', canvas, {
      title: 'Canvas',
      html: `<!doctype html><html><body><section data-ae-frame="hero">${markers}</section></body></html>`,
    })).status).toBe(200);
    expect((await apiJson(h, 'PUT', film + '/video-motion', { title: 'Film', files })).status).toBe(200);
    expect((await apiJson(h, 'PATCH', canvas + '/editmode', patch)).status).toBe(200);

    const wrongKind = { status: 400, data: { code: 'UNSUPPORTED_ARTIFACT_KIND' } };
    expect(await apiJson(h, 'PATCH', film + '/editmode', patch)).toMatchObject(wrongKind);
    expect(await apiJson(h, 'PUT', canvas + '/video-motion', { title: 'Film', files })).toMatchObject(wrongKind);

    const design = await apiJson(h, 'GET', canvas);
    expect(design.data).toMatchObject({
      html: expect.stringContaining('./_vendor/motion.js'),
      tweakState: { designDefaults: { duration: 160 }, effectiveValues: { duration: 240 } },
      vendorLibs: [{ id: 'motion', installed: true }],
    });

    // A HyperFrames entry is also HTML. Canvas markers must stay inert in a video.
    const video = await apiJson(h, 'GET', film);
    expect(video.data).toMatchObject({
      meta: { kind: 'motion' },
      html: files['index.html'],
      editModeDefaults: null,
    });
    expect(video.data.tweakState).toBeUndefined();
    expect(video.data.vendorLibs).toBeUndefined();
    const stored = await fs.readdir(getArtifactDir(projectId, 'film', h.tmpHome));
    expect(stored).not.toContain('tweaks.json');
    expect(stored).not.toContain('_vendor');
  } finally {
    await h.cleanup();
  }
});
