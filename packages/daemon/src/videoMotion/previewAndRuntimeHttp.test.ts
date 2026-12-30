import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getVideoMotionArtifactApiPrefix,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  type MotionInspectResult,
} from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MotionArtifactStateResponse } from './videoMotionService.js';
import {
  apiJson,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

describe('Gate 6 — 206 Partial Content Range Streaming, Runtime IIFE & Sealed Preview Bundling', () => {
  let harness: MotionTestHarness;

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-preview',
      name: 'Preview Streaming Project',
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('serves hyperframe.runtime.iife.js to opaque Origin: null iframes with wildcard CORS', async () => {
    const res = await fetch(
      `${harness.baseUrl}${VIDEO_MOTION_GLOBAL_API_PREFIX}/runtime/hyperframe.runtime.iife.js`,
      {
        headers: { Origin: 'null' },
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('content-type')).toContain('application/javascript');
    const scriptText = await res.text();
    expect(scriptText.length).toBeGreaterThan(10_000);
  });

  it('auto-initializes starter motion project with 0 lint errors (even via symlinked home) and compiles preparedPreviewHtml with <base href>', async () => {
    // Seed an empty kind === 'motion' artifact entry in manifest via PUT then remove index.html to simulate brand-new empty motion dir
    const prefix = getVideoMotionArtifactApiPrefix('proj-preview', 'starter-test');
    await apiJson(harness, 'PUT', prefix, {
      title: 'Starter Video',
      files: { 'BRIEF.md': '# Creative Brief\n' },
    });
    const indexAbs = path.join(
      harness.tmpHome,
      'projects',
      'proj-preview',
      'artifacts',
      'starter-test',
      'index.html',
    );
    await fs.rm(indexAbs, { force: true });

    const getRes = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(getRes.status).toBe(200);
    expect(getRes.data.files).toContain('index.html');
    expect(getRes.data.files).toContain('hyperframes.json');
    expect(getRes.data.files).toContain('compositions/scene-01-intro.html');

    const expectedPreviewPrefix = `${harness.baseUrl}${prefix}/preview-s/`;
    expect(getRes.data.previewToken).toBeTruthy();
    expect(getRes.data.previewBaseUrl.startsWith(expectedPreviewPrefix)).toBe(true);
    expect(getRes.data.preparedPreviewHtml).toContain(
      `<base href="${getRes.data.previewBaseUrl}">`,
    );
    expect(getRes.data.preparedPreviewHtml).toContain('scene-01-intro');

    // Verify @hyperframes/lint passes cleanly even through a symlink (Stage 0.5 realpathSync requirement)
    const symlinkParent = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-symlink-check-'));
    const symlinkHome = path.join(symlinkParent, 'legacy-link');
    await fs.symlink(harness.tmpHome, symlinkHome, 'dir');
    try {
      const inspectRes = await apiJson<MotionInspectResult>(
        harness,
        'POST',
        `${prefix}/inspect`,
        {},
      );
      expect(inspectRes.status).toBe(200);
      expect(inspectRes.data.ok).toBe(true);
    } finally {
      await fs.rm(symlinkParent, { recursive: true, force: true });
    }
  });

  it('streams RFC 9110 206 Partial Content byte ranges, rejects invalid 416 ranges, and blocks path traversal with 403', async () => {
    const prefix = getVideoMotionArtifactApiPrefix('proj-preview', 'range-video');
    await apiJson(harness, 'PUT', prefix, {
      title: 'Range Video',
      files: { 'BRIEF.md': '# Range test\n' },
    });

    // Import a deterministic 32,768-byte media payload
    const rawMedia = crypto.randomBytes(32_768);
    const importRes = await apiJson<{ assetRelPath: string }>(
      harness,
      'POST',
      `${prefix}/media`,
      {
        action: 'import',
        fileName: 'demo-screen.mp4',
        contentBase64: rawMedia.toString('base64'),
        mediaKind: 'video',
      },
    );
    expect(importRes.status).toBe(200);
    const stateRes = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(stateRes.status).toBe(200);
    const signedMediaUrl = `${stateRes.data.previewBaseUrl}${importRes.data.assetRelPath}`;
    const mediaUrl = `${harness.baseUrl}${prefix}/preview/${importRes.data.assetRelPath}`;

    // 1. Standard bytes=0-1023 from opaque Origin: null iframe via signed capability previewBaseUrl (no session token!)
    const r1 = await fetch(signedMediaUrl, {
      headers: {
        Origin: 'null',
        Range: 'bytes=0-1023',
      },
    });
    expect(r1.status).toBe(206);
    expect(r1.headers.get('access-control-allow-origin')).toBe('*');
    expect(r1.headers.get('accept-ranges')).toBe('bytes');
    expect(r1.headers.get('content-range')).toBe(`bytes 0-1023/${rawMedia.byteLength}`);
    const b1 = Buffer.from(await r1.arrayBuffer());
    expect(b1.byteLength).toBe(1024);
    expect(b1.equals(rawMedia.subarray(0, 1024))).toBe(true);

    // 2. Suffix range bytes=-512
    const r2 = await fetch(mediaUrl, {
      headers: { Range: 'bytes=-512' },
    });
    expect(r2.status).toBe(206);
    expect(r2.headers.get('content-range')).toBe(
      `bytes ${rawMedia.byteLength - 512}-${rawMedia.byteLength - 1}/${rawMedia.byteLength}`,
    );
    const b2 = Buffer.from(await r2.arrayBuffer());
    expect(b2.equals(rawMedia.subarray(rawMedia.byteLength - 512))).toBe(true);

    // 3. Out-of-bounds range -> 416 Range Not Satisfiable
    const r416 = await fetch(mediaUrl, {
      headers: { Range: 'bytes=999999-1000500' },
    });
    expect(r416.status).toBe(416);
    expect(r416.headers.get('content-range')).toBe(`bytes */${rawMedia.byteLength}`);

    // 4. Path traversal & .render-snapshots access -> 403 Forbidden
    const traversalRes = await fetch(
      `${harness.baseUrl}${prefix}/preview/..%2F..%2Fmanifest.json`,
    );
    expect(traversalRes.status).toBe(403);

    const hiddenSnapRes = await fetch(
      `${harness.baseUrl}${prefix}/preview/.render-snapshots/job1/index.html`,
    );
    expect(hiddenSnapRes.status).toBe(403);
  });
});
