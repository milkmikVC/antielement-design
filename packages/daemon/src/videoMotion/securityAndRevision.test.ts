import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
} from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDaemon } from '../server.js';
import type { MotionUserPatchSummary } from './errors.js';
import { createMotionPreviewTokenSigner } from './previewAuth.js';
import type { MotionArtifactStateResponse } from './videoMotionService.js';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

describe('P0-1 & P0-2 Remediation — Motion Preview Access Hardening & Mandatory Agent expectedRevision', () => {
  let harness: MotionTestHarness;
  const projectId = 'proj-sec';
  const motionId = 'check';
  const prefix = getVideoMotionArtifactApiPrefix(projectId, motionId);

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    const createProj = await apiJson(harness, 'POST', '/api/projects', {
      id: projectId,
      name: 'Motion Security & Revision Project',
    });
    expect(createProj.status).toBe(201);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  it('P0-1 (1): keeps hyperframe.runtime.iife.js public while rejecting unauthenticated, wrong-artifact, wrong-project, expired, and cross-daemon preview tokens without wildcard CORS', async () => {
    // Seed two motion artifacts in proj-sec and one in proj-other
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-other',
      name: 'Other Project',
    });
    const putA = await apiJson<MotionArtifactStateResponse>(harness, 'PUT', prefix, {
      title: 'Film A',
      files: buildTwoSceneGsapFixtureFiles(),
    });
    expect(putA.status).toBe(200);
    expect(putA.data.previewToken).toMatch(/^v1\.\d+\.[A-Za-z0-9_-]{43}$/);
    expect(putA.data.previewBaseUrl).toBe(
      `${harness.baseUrl}${prefix}/preview-s/${putA.data.previewToken}/`,
    );

    const prefixB = getVideoMotionArtifactApiPrefix(projectId, 'film-b');
    const putB = await apiJson<MotionArtifactStateResponse>(harness, 'PUT', prefixB, {
      title: 'Film B',
      files: buildTwoSceneGsapFixtureFiles(),
    });
    expect(putB.status).toBe(200);

    const prefixOtherProj = getVideoMotionArtifactApiPrefix('proj-other', motionId);
    await apiJson(harness, 'PUT', prefixOtherProj, {
      title: 'Other Proj Film',
      files: buildTwoSceneGsapFixtureFiles(),
    });

    // 1. Public static engine script stays accessible to opaque Origin: null iframes with wildcard CORS
    const runtimeGet = await fetch(
      `${harness.baseUrl}${VIDEO_MOTION_GLOBAL_API_PREFIX}/runtime/hyperframe.runtime.iife.js`,
      { headers: { Origin: 'null' } },
    );
    expect(runtimeGet.status).toBe(200);
    expect(runtimeGet.headers.get('access-control-allow-origin')).toBe('*');

    const runtimeOptions = await fetch(
      `${harness.baseUrl}${VIDEO_MOTION_GLOBAL_API_PREFIX}/runtime/hyperframe.runtime.iife.js`,
      { method: 'OPTIONS', headers: { Origin: 'null' } },
    );
    expect(runtimeOptions.status).toBe(204);
    expect(runtimeOptions.headers.get('access-control-allow-origin')).toBe('*');

    // 2. Unauthenticated browser/opaque-iframe requests to /preview/* MUST fail (401/403) with NO wildcard CORS
    for (const origin of ['null', 'https://attacker.example', 'http://localhost:8080']) {
      const unauthGet = await fetch(`${harness.baseUrl}${prefix}/preview/index.html`, {
        headers: { Origin: origin },
      });
      expect([401, 403]).toContain(unauthGet.status);
      expect(unauthGet.headers.get('access-control-allow-origin')).toBeNull();

      const unauthHead = await fetch(`${harness.baseUrl}${prefix}/preview/index.html`, {
        method: 'HEAD',
        headers: { Origin: origin },
      });
      expect([401, 403]).toContain(unauthHead.status);
      expect(unauthHead.headers.get('access-control-allow-origin')).toBeNull();

      const unauthOptions = await fetch(`${harness.baseUrl}${prefix}/preview/index.html`, {
        method: 'OPTIONS',
        headers: { Origin: origin },
      });
      expect([401, 403]).toContain(unauthOptions.status);
      expect(unauthOptions.headers.get('access-control-allow-origin')).toBeNull();
    }

    // 3. Cross-artifact & cross-project token replay MUST fail with 403 and NO wildcard CORS
    const tokenForA = putA.data.previewToken;

    const wrongArtifactSigned = await fetch(
      `${harness.baseUrl}${prefixB}/preview-s/${tokenForA}/index.html`,
      { headers: { Origin: 'null' } },
    );
    expect(wrongArtifactSigned.status).toBe(403);
    expect(wrongArtifactSigned.headers.get('access-control-allow-origin')).toBeNull();

    const wrongArtifactQuery = await fetch(
      `${harness.baseUrl}${prefixB}/preview/index.html?token=${encodeURIComponent(tokenForA)}`,
      { headers: { Origin: 'null' } },
    );
    expect(wrongArtifactQuery.status).toBe(403);
    expect(wrongArtifactQuery.headers.get('access-control-allow-origin')).toBeNull();

    const wrongProjectSigned = await fetch(
      `${harness.baseUrl}${prefixOtherProj}/preview-s/${tokenForA}/index.html`,
      { headers: { Origin: 'null' } },
    );
    expect(wrongProjectSigned.status).toBe(403);
    expect(wrongProjectSigned.headers.get('access-control-allow-origin')).toBeNull();

    // 4. Tampered signature token -> 403 with NO wildcard CORS
    const tamperedToken = `${tokenForA.slice(0, -2)}ZZ`;
    const tamperedRes = await fetch(
      `${harness.baseUrl}${prefix}/preview-s/${tamperedToken}/index.html`,
      { headers: { Origin: 'null' } },
    );
    expect(tamperedRes.status).toBe(403);
    expect(tamperedRes.headers.get('access-control-allow-origin')).toBeNull();

    // 5. Expired token (past 30-minute TTL) -> 403 with NO wildcard CORS
    const realNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 31 * 60 * 1000);
    try {
      const expiredSignedRes = await fetch(
        `${harness.baseUrl}${prefix}/preview-s/${tokenForA}/index.html`,
        { headers: { Origin: 'null' } },
      );
      expect(expiredSignedRes.status).toBe(403);
      expect(expiredSignedRes.headers.get('access-control-allow-origin')).toBeNull();

      const expiredQueryNoOrigin = await fetch(
        `${harness.baseUrl}${prefix}/preview/index.html?token=${encodeURIComponent(tokenForA)}`,
      );
      expect(expiredQueryNoOrigin.status).toBe(403);
      expect(expiredQueryNoOrigin.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }

    // 6. Token minted by a different Daemon instance (distinct per-instance 32-byte CSPRNG secret) -> 403
    const otherHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-sec-other-daemon-'));
    const daemon2 = await startDaemon({ port: 0, host: '127.0.0.1', homeDir: otherHome });
    try {
      const base2 = `http://${daemon2.info.host}:${daemon2.info.port}`;
      await fetch(`${base2}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Token': daemon2.info.sessionToken ?? '',
        },
        body: JSON.stringify({ id: projectId, name: 'Same IDs Different Daemon' }),
      });
      await fetch(`${base2}${prefix}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Token': daemon2.info.sessionToken ?? '',
        },
        body: JSON.stringify({ title: 'Same ID Film', files: buildTwoSceneGsapFixtureFiles() }),
      });

      const crossDaemonReplay = await fetch(
        `${base2}${prefix}/preview-s/${tokenForA}/index.html`,
        { headers: { Origin: 'null' } },
      );
      expect(crossDaemonReplay.status).toBe(403);
      expect(crossDaemonReplay.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await daemon2.close();
      await fs.rm(otherHome, { recursive: true, force: true });
    }
  }, 20_000);

  it('P0-1 (2): enforces kind === "motion" and deny-by-default file allowlist (403 on design artifacts, comments.json, locks.json, motion.vibit.json, releases/, BRIEF.md, dotfiles, and symlinks even with valid token)', async () => {
    // 1. Seed non-motion artifacts (kind: "design" and kind: "palette") in the same project
    const putDesign = await apiJson(
      harness,
      'PUT',
      `/api/projects/${projectId}/artifacts/landing-design`,
      {
        title: 'Ordinary Design Page',
        kind: 'design',
        html: '<!doctype html><html><body><h1>TOP SECRET DESIGN PROTOTYPE</h1></body></html>',
      },
    );
    expect(putDesign.status).toBe(200);

    const putPalette = await apiJson(
      harness,
      'PUT',
      `/api/projects/${projectId}/artifacts/brand-palette/payload`,
      {
        kind: 'palette',
        title: 'Brand Palette',
        payload: {
          schemaVersion: 1,
          revision: 1,
          ramps: [],
          semantic: { light: { accent: '#2563eb' }, dark: { accent: '#2563eb' } },
        },
      },
    );
    expect(putPalette.status).toBe(200);

    // Even with valid Desktop X-Antielement-Token or local no-Origin request, non-motion artifacts return 403!
    const designPrefix = getVideoMotionArtifactApiPrefix(projectId, 'landing-design');
    const designWithSession = await fetch(
      `${harness.baseUrl}${designPrefix}/preview/index.html`,
      { headers: { 'X-Antielement-Token': harness.token } },
    );
    expect(designWithSession.status).toBe(403);
    expect(designWithSession.headers.get('access-control-allow-origin')).toBeNull();

    const designLocalNoOrigin = await fetch(
      `${harness.baseUrl}${designPrefix}/preview/index.html`,
    );
    expect(designLocalNoOrigin.status).toBe(403);

    const palettePrefix = getVideoMotionArtifactApiPrefix(projectId, 'brand-palette');
    const paletteAttempt = await fetch(
      `${harness.baseUrl}${palettePrefix}/preview/palette-artifact.json`,
      { headers: { 'X-Antielement-Token': harness.token } },
    );
    expect(paletteAttempt.status).toBe(403);

    // Even if an artifact originally had a valid motion preview token and its manifest kind were non-motion (or archived), 403 is enforced!
    const putMotion = await apiJson<MotionArtifactStateResponse>(harness, 'PUT', prefix, {
      title: 'Protected Motion',
      files: {
        ...buildTwoSceneGsapFixtureFiles(),
        'BRIEF.md': '# Confidential Creative Brief\n',
        'SCRIPT.md': '# Secret Voiceover Script\n',
        'STORYBOARD.md': '# Internal Storyboard\n',
      },
    });
    expect(putMotion.status).toBe(200);
    const validToken = putMotion.data.previewToken;
    const signedBase = putMotion.data.previewBaseUrl;

    // Populate sidecars, releases/, .render-snapshots/, *-artifact.json, design-system/, dotfiles, and an intra-artifact symlink on disk
    await apiJson(harness, 'POST', `/api/projects/${projectId}/artifacts/${motionId}/comments`, {
      body: 'Private review comment that must never leak via preview',
      anchor: { kind: 'motion', xRatio: 0.5, yRatio: 0.5 },
    });
    await apiJson(harness, 'PUT', `${prefix}/locks`, {
      compositions: [],
      elements: ['scene-01:s1-title'],
      tracks: [],
    });
    await apiJson(harness, 'POST', `${prefix}/media`, {
      action: 'pin_release',
      releaseId: 'rel-v1',
      label: 'v1 Frozen Delivery',
    });

    const artifactDir = getArtifactDir(projectId, motionId, harness.tmpHome);
    await fs.mkdir(path.join(artifactDir, '.render-snapshots', 'job-secret'), { recursive: true });
    await fs.writeFile(
      path.join(artifactDir, '.render-snapshots', 'job-secret', 'index.html'),
      'snapshot-html',
    );
    await fs.writeFile(path.join(artifactDir, 'palette-artifact.json'), '{"secret":true}');
    await fs.mkdir(path.join(artifactDir, 'design-system'), { recursive: true });
    await fs.writeFile(path.join(artifactDir, 'design-system', 'tokens.json'), '{"secret":true}');
    await fs.writeFile(path.join(artifactDir, '.env'), 'SECRET_KEY=123');
    await fs.mkdir(path.join(artifactDir, 'assets', 'media'), { recursive: true });
    await fs.writeFile(path.join(artifactDir, 'assets', '.DS_Store'), 'dotfile');
    await fs.writeFile(path.join(artifactDir, 'assets', 'notes.md'), '# Markdown in assets');
    await fs.symlink(
      path.join(artifactDir, 'comments.json'),
      path.join(artifactDir, 'assets', 'sneaky-comments.json'),
    );

    const forbiddenRelPaths = [
      'comments.json',
      'locks.json',
      'motion.vibit.json',
      '.render-snapshots/job-secret/index.html',
      'releases/rel-v1/index.html',
      'releases/rel-v1/release.json',
      'BRIEF.md',
      'SCRIPT.md',
      'STORYBOARD.md',
      'palette-artifact.json',
      'design-system/tokens.json',
      '.env',
      'assets/.DS_Store',
      'assets/notes.md',
      'assets/sneaky-comments.json',
    ];

    for (const rel of forbiddenRelPaths) {
      // Test with valid signed capability path under Origin: null
      const resSigned = await fetch(`${signedBase}${rel}`, {
        headers: { Origin: 'null' },
      });
      expect(resSigned.status, `Expected 403 on signed preview for "${rel}"`).toBe(403);
      expect(resSigned.headers.get('access-control-allow-origin')).toBeNull();

      // Test with valid Desktop session token
      const resSession = await fetch(`${harness.baseUrl}${prefix}/preview/${rel}`, {
        headers: { 'X-Antielement-Token': harness.token },
      });
      expect(resSession.status, `Expected 403 on session preview for "${rel}"`).toBe(403);
    }

    // Remove test symlink & element lock so archive succeeds, then verify archiving immediately invalidates preview access even with the previously minted valid token!
    await fs.rm(path.join(artifactDir, 'assets', 'sneaky-comments.json'), { force: true });
    await apiJson(harness, 'PUT', `${prefix}/locks`, {
      compositions: [],
      elements: [],
      tracks: [],
    });
    const archRes = await apiJson(
      harness,
      'POST',
      `/api/projects/${projectId}/artifacts/${motionId}/archive`,
      {},
    );
    expect(archRes.status).toBe(200);
    const archivedPreview = await fetch(
      `${harness.baseUrl}${prefix}/preview-s/${validToken}/index.html`,
      { headers: { Origin: 'null' } },
    );
    expect(archivedPreview.status).toBe(403);
    expect(archivedPreview.headers.get('access-control-allow-origin')).toBeNull();
  }, 20_000);

  it('P0-1 (3): serves HTML, compositions/*.html, fonts, waveforms, renders/*.mp4, and 206 Range media bytes cleanly via signed /preview-s/:token/ under opaque Origin: null', async () => {
    const putRes = await apiJson<MotionArtifactStateResponse>(harness, 'PUT', prefix, {
      title: 'Sealed Iframe Preview Film',
      files: buildTwoSceneGsapFixtureFiles(),
    });
    expect(putRes.status).toBe(200);

    // Import deterministic media & waveform + seed a brand font and rendered MP4
    const mediaBytes = crypto.randomBytes(24_576);
    const imp = await apiJson<{ assetRelPath: string }>(harness, 'POST', `${prefix}/media`, {
      action: 'import',
      fileName: 'hero-clip.mp4',
      contentBase64: mediaBytes.toString('base64'),
      mediaKind: 'video',
    });
    expect(imp.status).toBe(200);

    const probe = await apiJson<{ waveformRelPath: string }>(harness, 'POST', `${prefix}/media`, {
      action: 'save_client_probe',
      assetRelPath: imp.data.assetRelPath,
      durationSec: 4.0,
      peaks: [0.2, 0.7, 0.95, 0.4],
    });
    expect(probe.status).toBe(200);

    const artifactDir = getArtifactDir(projectId, motionId, harness.tmpHome);
    const fakeWoff2 = Buffer.from('wOF2_SYNTHETIC_FONT_BINARY_PAYLOAD');
    await fs.mkdir(path.join(artifactDir, 'assets', 'brand', 'fonts'), { recursive: true });
    await fs.writeFile(
      path.join(artifactDir, 'assets', 'brand', 'fonts', 'brand-sans.woff2'),
      fakeWoff2,
    );
    const fakeRenderMp4 = Buffer.from('EXPORTED_MP4_DELIVERY_PREVIEW_BYTES_0123456789');
    await fs.mkdir(path.join(artifactDir, 'renders'), { recursive: true });
    await fs.writeFile(path.join(artifactDir, 'renders', 'check_rev2.mp4'), fakeRenderMp4);

    // Verify GET and PATCH also return fresh previewToken + previewBaseUrl + preparedPreviewHtml <base href>
    const patchRes = await apiJson<{
      previewToken: string;
      previewBaseUrl: string;
      preparedPreviewHtml: string;
    }>(harness, 'PATCH', prefix, {
      author: 'user',
      patches: [
        { op: 'set-text', compositionId: 'scene-01', hfId: 's1-title', text: 'Live Preview Ready' },
      ],
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.previewToken).toBeTruthy();
    expect(patchRes.data.previewBaseUrl).toContain(`/preview-s/${patchRes.data.previewToken}/`);
    expect(patchRes.data.preparedPreviewHtml).toContain(
      `<base href="${patchRes.data.previewBaseUrl}">`,
    );

    const stateRes = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(stateRes.status).toBe(200);
    const { previewBaseUrl, previewToken } = stateRes.data;
    expect(stateRes.data.preparedPreviewHtml).toContain(`<base href="${previewBaseUrl}">`);

    // 1. Root index.html & hyperframes.json from opaque Origin: null iframe
    const htmlRes = await fetch(`${previewBaseUrl}index.html`, { headers: { Origin: 'null' } });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await htmlRes.text()).toContain('data-composition-id="root"');

    const cfgRes = await fetch(`${previewBaseUrl}hyperframes.json`, {
      headers: { Origin: 'null' },
    });
    expect(cfgRes.status).toBe(200);

    // 2. Sub-composition HTML
    const compRes = await fetch(`${previewBaseUrl}compositions/scene-01.html`, {
      headers: { Origin: 'null' },
    });
    expect(compRes.status).toBe(200);
    expect(compRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await compRes.text()).toContain('Live Preview Ready');

    // 3. Brand @font-face .woff2 asset
    const fontRes = await fetch(`${previewBaseUrl}assets/brand/fonts/brand-sans.woff2`, {
      headers: { Origin: 'null' },
    });
    expect(fontRes.status).toBe(200);
    expect(fontRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(fontRes.headers.get('content-type')).toBe('font/woff2');
    expect(Buffer.from(await fontRes.arrayBuffer()).equals(fakeWoff2)).toBe(true);

    // 4. 206 Partial Content byte-range media scrubbing via BOTH /preview-s/:token/* AND /preview/*?token=:token
    const rangeSigned = await fetch(`${previewBaseUrl}${imp.data.assetRelPath}`, {
      headers: { Origin: 'null', Range: 'bytes=256-1279' },
    });
    expect(rangeSigned.status).toBe(206);
    expect(rangeSigned.headers.get('access-control-allow-origin')).toBe('*');
    expect(rangeSigned.headers.get('accept-ranges')).toBe('bytes');
    expect(rangeSigned.headers.get('content-range')).toBe(
      `bytes 256-1279/${mediaBytes.byteLength}`,
    );
    const sliceSigned = Buffer.from(await rangeSigned.arrayBuffer());
    expect(sliceSigned.equals(mediaBytes.subarray(256, 1280))).toBe(true);

    const rangeQuery = await fetch(
      `${harness.baseUrl}${prefix}/preview/${imp.data.assetRelPath}?token=${encodeURIComponent(previewToken)}`,
      { headers: { Origin: 'null', Range: 'bytes=0-511' } },
    );
    expect(rangeQuery.status).toBe(206);
    expect(rangeQuery.headers.get('access-control-allow-origin')).toBe('*');
    expect(Buffer.from(await rangeQuery.arrayBuffer()).equals(mediaBytes.subarray(0, 512))).toBe(
      true,
    );

    // 5. Rendered output under renders/*.mp4 AND Desktop session-token waveform fetch (including packaged Electron Origin: null preflight)
    const renderPreview = await fetch(`${previewBaseUrl}renders/check_rev2.mp4`, {
      headers: { Origin: 'null' },
    });
    expect(renderPreview.status).toBe(200);
    expect(Buffer.from(await renderPreview.arrayBuffer()).equals(fakeRenderMp4)).toBe(true);

    const desktopPreflight = await fetch(
      `${harness.baseUrl}${prefix}/preview/${probe.data.waveformRelPath}`,
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'null',
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'x-antielement-token',
        },
      },
    );
    expect(desktopPreflight.status).toBe(204);
    expect(desktopPreflight.headers.get('access-control-allow-origin')).toBe('null');

    const desktopWaveform = await fetch(
      `${harness.baseUrl}${prefix}/preview/${probe.data.waveformRelPath}`,
      {
        headers: {
          Origin: 'null',
          'X-Antielement-Token': harness.token,
        },
      },
    );
    expect(desktopWaveform.status).toBe(200);
    expect(desktopWaveform.headers.get('access-control-allow-origin')).toBe('null');
    const wfJson = (await desktopWaveform.json()) as { peaks: number[] };
    expect(wfJson.peaks).toEqual([0.2, 0.7, 0.95, 0.4]);

    // Direct unit check on createMotionPreviewTokenSigner TTL boundary
    let clockMs = 1_000_000;
    const unitSigner = createMotionPreviewTokenSigner({
      ttlMs: 5_000,
      now: () => clockMs,
    });
    const minted = unitSigner.mintToken({ projectId, artifactId: motionId });
    expect(unitSigner.verifyToken(minted.token, { projectId, artifactId: motionId })).toEqual({
      valid: true,
      expiresAtMs: 1_005_000,
    });
    clockMs = 1_005_000;
    expect(unitSigner.verifyToken(minted.token, { projectId, artifactId: motionId })).toEqual({
      valid: false,
      reason: 'expired_token',
    });
  }, 20_000);

  it('P0-2 (4): exact Codex repro — create rev 1 -> user edits title to rev 2 -> Agent PUT & PATCH without expectedRevision (even spoofing author="user") fail with 409 REVISION_REQUIRED leaving disk intact -> Agent re-reads rev 2 and writes rev 3!', async () => {
    const initialFiles = buildTwoSceneGsapFixtureFiles();

    // 1. Agent creates brand-new artifact "check" WITHOUT expectedRevision -> succeeds as rev 1
    const createRev1 = await apiJson<MotionArtifactStateResponse>(
      harness,
      'PUT',
      prefix,
      {
        title: 'Codex Repro Check',
        files: initialFiles,
      },
      { 'X-Antielement-Client': 'codex-mcp' },
    );
    expect(createRev1.status).toBe(200);
    expect(createRev1.data.revision).toBe(1);

    // 2. User manually edits title on Desktop workbench -> saves as rev 2
    const humanTitle = 'Human Hand-Edited Title Rev 2';
    const userPatchRev2 = await apiJson<{ revision: number }>(harness, 'PATCH', prefix, {
      author: 'user',
      expectedRevision: 1,
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-01',
          hfId: 's1-title',
          text: humanTitle,
        },
      ],
    });
    expect(userPatchRev2.status).toBe(200);
    expect(userPatchRev2.data.revision).toBe(2);

    const artifactDir = getArtifactDir(projectId, motionId, harness.tmpHome);
    const scene1Path = path.join(artifactDir, 'compositions', 'scene-01.html');
    const scene1DiskRev2 = await fs.readFile(scene1Path, 'utf8');
    expect(scene1DiskRev2).toContain(humanTitle);

    // 3. Agent attempts PUT with rev 1 stale scene source AND omits expectedRevision
    //    (also attempts to spoof `author: "user"` in body while sending MCP header!)
    const agentUnversionedPut = await apiJson<{
      code: string;
      currentRevision: number;
      recentUserPatches: MotionUserPatchSummary[];
    }>(
      harness,
      'PUT',
      prefix,
      {
        author: 'user', // Attempted spoof — routes.ts MUST force author = 'agent' because isMcpRequest === true!
        files: initialFiles,
      },
      { 'X-Antielement-Client': 'codex-mcp' },
    );
    expect(agentUnversionedPut.status).toBe(409);
    expect(agentUnversionedPut.data.code).toBe('REVISION_REQUIRED');
    expect(agentUnversionedPut.data.currentRevision).toBe(2);
    expect(agentUnversionedPut.data.recentUserPatches).toHaveLength(1);
    expect(agentUnversionedPut.data.recentUserPatches[0]?.revision).toBe(2);

    // Disk MUST be byte-for-byte untouched!
    expect(await fs.readFile(scene1Path, 'utf8')).toBe(scene1DiskRev2);

    // 4. Agent attempts PATCH without expectedRevision (also trying to spoof `author: "user"` under X-Antielement-Host: antigravity)
    const agentUnversionedPatch = await apiJson<{
      code: string;
      currentRevision: number;
      recentUserPatches: MotionUserPatchSummary[];
    }>(
      harness,
      'PATCH',
      prefix,
      {
        author: 'user', // Attempted spoof — MUST still be treated as 'agent'!
        patches: [
          {
            op: 'set-text',
            compositionId: 'scene-01',
            hfId: 's1-title',
            text: 'Agent Unversioned Overwrite',
          },
        ],
      },
      { 'X-Antielement-Host': 'antigravity' },
    );
    expect(agentUnversionedPatch.status).toBe(409);
    expect(agentUnversionedPatch.data.code).toBe('REVISION_REQUIRED');
    expect(agentUnversionedPatch.data.currentRevision).toBe(2);
    expect(agentUnversionedPatch.data.recentUserPatches).toHaveLength(1);

    // Disk MUST still be byte-for-byte untouched!
    expect(await fs.readFile(scene1Path, 'utf8')).toBe(scene1DiskRev2);

    // 5. Agent attempts PUT with stale expectedRevision: 1 -> 409 VERSION_CONFLICT, disk still untouched
    const agentStalePut = await apiJson<{
      code: string;
      expectedRevision: number;
      currentRevision: number;
    }>(
      harness,
      'PUT',
      prefix,
      {
        expectedRevision: 1,
        files: initialFiles,
      },
      { 'X-Antielement-Client': 'codex-mcp' },
    );
    expect(agentStalePut.status).toBe(409);
    expect(agentStalePut.data.code).toBe('VERSION_CONFLICT');
    expect(agentStalePut.data.currentRevision).toBe(2);
    expect(await fs.readFile(scene1Path, 'utf8')).toBe(scene1DiskRev2);

    // 6. Agent re-reads rev 2 via GET, merges its subtitle update while preserving user's rev 2 title, and writes with expectedRevision: 2 -> succeeds as rev 3!
    const rereadRev2 = await apiJson<MotionArtifactStateResponse>(
      harness,
      'GET',
      `${prefix}?includeHtml=true`,
      undefined,
      { 'X-Antielement-Client': 'codex-mcp' },
    );
    expect(rereadRev2.status).toBe(200);
    expect(rereadRev2.data.revision).toBe(2);
    const latestScene1Html = rereadRev2.data.compositionHtmlMap?.['scene-01'] ?? '';
    expect(latestScene1Html).toContain(humanTitle);

    const mergedScene1Html = latestScene1Html.replace('Subtitle', 'Agent Merged Subtitle Rev 3');
    const agentValidPutRev3 = await apiJson<MotionArtifactStateResponse>(
      harness,
      'PUT',
      prefix,
      {
        expectedRevision: rereadRev2.data.revision,
        files: {
          ...initialFiles,
          'compositions/scene-01.html': mergedScene1Html,
        },
      },
      { 'X-Antielement-Client': 'codex-mcp' },
    );
    expect(agentValidPutRev3.status).toBe(200);
    expect(agentValidPutRev3.data.revision).toBe(3);

    const scene1DiskRev3 = await fs.readFile(scene1Path, 'utf8');
    expect(scene1DiskRev3).toContain(humanTitle);
    expect(scene1DiskRev3).toContain('Agent Merged Subtitle Rev 3');

    // Also verify Agent surgical PATCH with expectedRevision: 3 succeeds as rev 4 and does NOT pollute recentUserPatches even if body.author === 'user'
    const agentValidPatchRev4 = await apiJson<{ revision: number }>(
      harness,
      'PATCH',
      prefix,
      {
        author: 'user', // Spoofed in body, overridden by MCP header to 'agent'
        expectedRevision: 3,
        patches: [
          {
            op: 'set-text',
            compositionId: 'scene-02',
            hfId: 'hf-s2-title',
            text: 'Agent Scene 2 Update Rev 4',
          },
        ],
      },
      { 'X-Antielement-Host': 'codex' },
    );
    expect(agentValidPatchRev4.status).toBe(200);
    expect(agentValidPatchRev4.data.revision).toBe(4);

    const metaOnDisk = JSON.parse(
      await fs.readFile(path.join(artifactDir, 'motion.vibit.json'), 'utf8'),
    ) as { revision: number; recentUserPatches: MotionUserPatchSummary[] };
    expect(metaOnDisk.revision).toBe(4);
    // Only the genuine rev 2 user edit is in recentUserPatches (rev 4 MCP edit was forced to author='agent')!
    expect(metaOnDisk.recentUserPatches).toHaveLength(1);
    expect(metaOnDisk.recentUserPatches[0]?.revision).toBe(2);
  }, 20_000);
});
