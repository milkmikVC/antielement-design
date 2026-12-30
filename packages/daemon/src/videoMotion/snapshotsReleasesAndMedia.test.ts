import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  type MotionReleaseSnapshot,
  type MotionRenderJob,
  type MotionToolchainStatus,
} from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MotionArtifactStateResponse } from './videoMotionService.js';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

describe('Gate 3 — Immutable Media, Zero-FFmpeg Probe, Brand Sync, 428 Guard & Snapshot/Release Tamper Immunity', () => {
  let harness: MotionTestHarness;
  const prefix = getVideoMotionArtifactApiPrefix('proj-media', 'hero-film');

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-media',
      name: 'Media & Releases Project',
    });
    const init = await apiJson(harness, 'PUT', prefix, {
      title: 'Hero Film',
      files: buildTwoSceneGsapFixtureFiles(),
    });
    expect(init.status).toBe(200);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('writes immutable content-hashed media files, saves zero-FFmpeg client probes + waveforms, and parses SRT/VTT captions', async () => {
    // 1. Import video v1 -> immutable hashed name + <video muted playsinline> + <audio> pair
    const v1Bytes = Buffer.from('MP4_VIDEO_PAYLOAD_VERSION_1');
    const imp1 = await apiJson<{
      assetRelPath: string;
      sha256Short: string;
      insertedHfIds: string[];
    }>(harness, 'POST', `${prefix}/media`, {
      action: 'import',
      fileName: 'Demo Recording.mp4',
      contentBase64: v1Bytes.toString('base64'),
      mediaKind: 'video',
      insertTrack: true,
      compositionId: 'root',
      startSec: 0,
      durationSec: 5,
      trackIndex: 2,
    });
    expect(imp1.status).toBe(200);
    expect(imp1.data.assetRelPath).toMatch(/^assets\/media\/demo-recording-[0-9a-f]{8}\.mp4$/);
    expect(imp1.data.insertedHfIds).toHaveLength(2);

    // Import video v2 with same fileName -> creates NEW immutable file without mutating v1!
    const v2Bytes = Buffer.from('MP4_VIDEO_PAYLOAD_VERSION_2_DIFFERENT');
    const imp2 = await apiJson<{ assetRelPath: string }>(
      harness,
      'POST',
      `${prefix}/media`,
      {
        action: 'import',
        fileName: 'Demo Recording.mp4',
        contentBase64: v2Bytes.toString('base64'),
        mediaKind: 'video',
      },
    );
    expect(imp2.status).toBe(200);
    expect(imp2.data.assetRelPath).not.toBe(imp1.data.assetRelPath);

    const artifactDir = getArtifactDir('proj-media', 'hero-film', harness.tmpHome);
    const v1OnDisk = await fs.readFile(path.join(artifactDir, ...imp1.data.assetRelPath.split('/')));
    const v2OnDisk = await fs.readFile(path.join(artifactDir, ...imp2.data.assetRelPath.split('/')));
    expect(v1OnDisk.equals(v1Bytes)).toBe(true);
    expect(v2OnDisk.equals(v2Bytes)).toBe(true);

    // Verify inserted <video muted playsinline> + <audio> in index.html
    const rootHtml = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    expect(rootHtml).toContain('muted');
    expect(rootHtml).toContain('playsinline');
    expect(rootHtml).toContain('<audio');

    // 2. Zero-FFmpeg Chromium save_client_probe writes assets/waveforms/<stem>.peaks.json
    const probeRes = await apiJson<{
      waveformRelPath: string;
      probe: { durationSec: number; peakCount: number };
    }>(harness, 'POST', `${prefix}/media`, {
      action: 'save_client_probe',
      assetRelPath: imp1.data.assetRelPath,
      durationSec: 4.82,
      width: 1920,
      height: 1080,
      peaks: [0.1, 0.45, 0.92, 0.6, 0.25],
    });
    expect(probeRes.status).toBe(200);
    expect(probeRes.data.waveformRelPath).toMatch(/^assets\/waveforms\/demo-recording-[0-9a-f]{8}\.peaks\.json$/);
    expect(probeRes.data.probe.peakCount).toBe(5);

    const waveformJson = JSON.parse(
      await fs.readFile(path.join(artifactDir, ...probeRes.data.waveformRelPath.split('/')), 'utf8'),
    ) as { peaks: number[]; durationSec: number };
    expect(waveformJson.durationSec).toBe(4.82);
    expect(waveformJson.peaks).toEqual([0.1, 0.45, 0.92, 0.6, 0.25]);

    // 3. Import SRT captions -> assets/captions/transcript.json
    const srt = `1
00:00:00,250 --> 00:00:02,800
三秒筛出核心资产

2
00:00:03,000 --> 00:00:06,500
同一套设计系统直达成片交付
`;
    const capRes = await apiJson<{
      transcriptRelPath: string;
      cueCount: number;
    }>(harness, 'POST', `${prefix}/media`, {
      action: 'import_captions',
      format: 'srt',
      content: srt,
    });
    expect(capRes.status).toBe(200);
    expect(capRes.data.cueCount).toBe(2);
    expect(capRes.data.transcriptRelPath).toBe('assets/captions/transcript.json');
  });

  it('materializes brand assets into assets/brand/ and flags brandOutdated until explicit sync_brand_assets', async () => {
    // Create a linked logo artifact at rev 1
    const putLogo1 = await apiJson(
      harness,
      'PUT',
      '/api/projects/proj-media/artifacts/brand-logo/payload',
      {
        kind: 'logo',
        title: 'Brand Logo',
        payload: {
          schemaVersion: 1,
          revision: 1,
          clearspaceRatio: 0.25,
          variants: {
            horizontal: {
              'full-color': {
                current: 'v1',
                history: ['v1'],
                svg: '<svg viewBox="0 0 100 40"><rect width="100" height="40" fill="#2563eb"/></svg>',
              },
            },
          },
          candidates: [],
        },
      },
    );
    expect(putLogo1.status).toBe(200);

    // Link logo ref on motion artifact via PUT
    const linkRes = await apiJson(harness, 'PUT', prefix, {
      files: buildTwoSceneGsapFixtureFiles(),
      refs: [
        {
          artifactId: 'brand-logo',
          kind: 'logo',
          alias: 'primary',
          lastSyncedRevision: 1,
        },
      ],
    });
    expect(linkRes.status).toBe(200);

    const stateSynced = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(stateSynced.data.brandOutdated).toBe(false);

    // Update upstream DESIGN.md & logo to rev 2 (orange brand) -> motion artifact stays frozen & reports brandOutdated: true!
    await apiJson(harness, 'PUT', '/api/projects/proj-media/design-system', {
      content: '# Orange Brand\n`--brand-accent: #f97316;`\n',
    });
    await apiJson(
      harness,
      'PUT',
      '/api/projects/proj-media/artifacts/brand-logo/payload',
      {
        kind: 'logo',
        title: 'Brand Logo',
        payload: {
          schemaVersion: 1,
          revision: 2,
          clearspaceRatio: 0.25,
          variants: {
            horizontal: {
              'full-color': {
                current: 'v2',
                history: ['v1', 'v2'],
                svg: '<svg viewBox="0 0 100 40"><rect width="100" height="40" fill="#f97316"/></svg>',
              },
            },
          },
          candidates: [],
        },
      },
    );

    const stateOutdated = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(stateOutdated.data.brandOutdated).toBe(true);

    // Preview sync does NOT write files
    const previewSync = await apiJson<{ previewOnly: boolean; writtenFiles: string[] }>(
      harness,
      'POST',
      `${prefix}/media`,
      {
        action: 'sync_brand_assets',
        previewOnly: true,
      },
    );
    expect(previewSync.status).toBe(200);
    expect(previewSync.data.previewOnly).toBe(true);
    expect(previewSync.data.writtenFiles).toEqual([]);

    // Explicit opt-in sync materializes new immutable logo SVG + updated brand-tokens.css
    const applySync = await apiJson<{
      brandOutdated: boolean;
      writtenFiles: string[];
    }>(harness, 'POST', `${prefix}/media`, {
      action: 'sync_brand_assets',
    });
    expect(applySync.status).toBe(200);
    expect(applySync.data.brandOutdated).toBe(false);
    expect(applySync.data.writtenFiles.some((f) => f.startsWith('assets/brand/logos/'))).toBe(true);
  });

  it('enforces 428 RUNTIME_NOT_INSTALLED before Tier B install and proves .render-snapshots/ & releases/ stay 100% immune to in-place tampering', async () => {
    // 1. Before Tier B install: render returns 428 RUNTIME_NOT_INSTALLED
    const preRender = await apiJson<{
      code: string;
      toolchainStatus: MotionToolchainStatus;
    }>(harness, 'POST', `${prefix}/renders`, {
      action: 'start',
      format: 'mp4',
    });
    expect(preRender.status).toBe(428);
    expect(preRender.data.code).toBe('RUNTIME_NOT_INSTALLED');
    expect(preRender.data.toolchainStatus.tierBReady).toBe(false);

    // 2. Install Tier B via POST /api/video-motion/toolchain/install & verify WS broadcast
    const installRes = await apiJson<MotionToolchainStatus>(
      harness,
      'POST',
      `${VIDEO_MOTION_GLOBAL_API_PREFIX}/toolchain/install`,
      {},
    );
    expect(installRes.status).toBe(200);
    expect(installRes.data.tierBReady).toBe(true);

    // Wait briefly for WebSocket delivery
    await new Promise((r) => setTimeout(r, 30));
    expect(
      harness.wsEvents.some((ev) => ev.type === 'motion.toolchain.updated'),
    ).toBe(true);

    // 3. Import a binary media asset into live workspace
    const originalMediaBytes = Buffer.from('AUTHENTIC_UNCORRUPTED_MEDIA_STREAM_V1_0123456789');
    const imp = await apiJson<{ assetRelPath: string }>(
      harness,
      'POST',
      `${prefix}/media`,
      {
        action: 'import',
        fileName: 'voiceover.wav',
        contentBase64: originalMediaBytes.toString('base64'),
        mediaKind: 'audio',
      },
    );
    const artifactDir = getArtifactDir('proj-media', 'hero-film', harness.tmpHome);
    const liveMediaAbs = path.join(artifactDir, ...imp.data.assetRelPath.split('/'));
    const liveIndexAbs = path.join(artifactDir, 'index.html');
    const originalIndexHtml = await fs.readFile(liveIndexAbs, 'utf8');

    // Configure render driver to pause mid-render so we can tamper the live workspace IN-PLACE
    let notifyRenderEntered!: (snapshotDir: string) => void;
    const renderEntered = new Promise<string>((resolve) => {
      notifyRenderEntered = resolve;
    });
    let releaseRenderBarrier!: () => void;
    const renderBarrier = new Promise<void>((resolve) => {
      releaseRenderBarrier = resolve;
    });

    let snapshotMediaDuringTamper: Buffer | null = null;
    let snapshotHtmlDuringTamper: string | null = null;

    harness.setRenderImpl(async (opts) => {
      notifyRenderEntered(opts.projectDir);
      await renderBarrier;

      snapshotMediaDuringTamper = await fs.readFile(
        path.join(opts.projectDir, ...imp.data.assetRelPath.split('/')),
      );
      snapshotHtmlDuringTamper = await fs.readFile(
        path.join(opts.projectDir, 'index.html'),
        'utf8',
      );

      const outBytes = Buffer.from('SEALED_BLUE_BRAND_MP4_OUTPUT');
      await fs.writeFile(opts.outputFilePath, outBytes);
      return {
        outputFilePath: opts.outputFilePath,
        outputBytes: outBytes.byteLength,
        durationMs: 15,
        renderedFrames: 150,
      };
    });

    const startRes = await apiJson<{ job: MotionRenderJob }>(
      harness,
      'POST',
      `${prefix}/renders`,
      {
        action: 'start',
        format: 'mp4',
        quality: 'high',
        pinReleaseOnComplete: true,
        releaseLabel: 'v1-blue-brand',
      },
    );
    expect(startRes.status).toBe(200);
    const jobId = startRes.data.job.jobId;
    const snapshotDir = await renderEntered;

    // IN-PLACE TAMPER ATTACK on live working tree while render is running!
    // Use fs.open(..., 'r+') directly on the live media file (would corrupt a hardlink, MUST NOT corrupt FICLONE/copy!)
    const tamperHandle = await fs.open(liveMediaAbs, 'r+');
    try {
      await tamperHandle.write(Buffer.from('CORRUPTED_IN_PLACE!!'), 0, 20, 0);
    } finally {
      await tamperHandle.close();
    }
    await fs.writeFile(liveIndexAbs, '<!doctype html><html><body>TAMPERED LIVE TREE</body></html>', 'utf8');

    // Release render worker barrier so it reads from frozen snapshot & seals release
    releaseRenderBarrier();

    // Poll until render job completes
    let completedJob: MotionRenderJob | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const st = await apiJson<{ job: MotionRenderJob }>(
        harness,
        'POST',
        `${prefix}/renders`,
        { action: 'status', jobId },
      );
      if (st.data.job.status === 'completed') {
        completedJob = st.data.job;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(completedJob?.status).toBe('completed');
    expect(completedJob?.releaseId).toBeTruthy();

    // Verify frozen .render-snapshots/<jobId> was 100% immune to in-place tamper AND cleaned up in finally!
    expect(snapshotMediaDuringTamper?.equals(originalMediaBytes)).toBe(true);
    expect(snapshotHtmlDuringTamper).toBe(originalIndexHtml);
    // Status is persisted before the worker's finally block removes its temporary files.
    await vi.waitFor(async () => {
      await expect(fs.stat(snapshotDir)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    // Verify sealed release under releases/<releaseId>/ ALSO captured the untampered snapshot!
    const releaseId = completedJob!.releaseId!;
    const sealedMedia = await fs.readFile(
      path.join(artifactDir, 'releases', releaseId, ...imp.data.assetRelPath.split('/')),
    );
    const sealedHtml = await fs.readFile(
      path.join(artifactDir, 'releases', releaseId, 'index.html'),
      'utf8',
    );
    expect(sealedMedia.equals(originalMediaBytes)).toBe(true);
    expect(sealedHtml).toBe(originalIndexHtml);

    // Also test explicit pin_release & restore_release
    const restoreRes = await apiJson<{ releaseId: string; restoredFiles: string[] }>(
      harness,
      'POST',
      `${prefix}/media`,
      {
        action: 'restore_release',
        releaseId,
      },
    );
    expect(restoreRes.status).toBe(200);
    expect(await fs.readFile(liveIndexAbs, 'utf8')).toBe(originalIndexHtml);

    const manualPin = await apiJson<{ release: MotionReleaseSnapshot }>(
      harness,
      'POST',
      `${prefix}/media`,
      {
        action: 'pin_release',
        label: 'Manual Checkpoint',
        note: 'Verified restored source',
      },
    );
    expect(manualPin.status).toBe(200);
    expect(manualPin.data.release.label).toBe('Manual Checkpoint');
  });
});
