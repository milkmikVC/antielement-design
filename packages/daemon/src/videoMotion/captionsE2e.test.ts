import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { lintProject } from '@hyperframes/lint';
import {
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
} from '@antielement/shared';
import { createMotionEngineDriver } from '../../../motion-engine/src/index.js';
import {
  discoverSystemBrowserCandidates,
  discoverSystemCliCandidates,
} from '../../../motion-engine/src/toolchainProbe.js';
import { afterEach, describe, expect, it } from 'vitest';
import { startDaemon, type DaemonInstance } from '../server.js';
import type { MotionArtifactStateResponse } from './videoMotionService.js';

const execFileAsync = promisify(execFile);

const localFfmpeg = discoverSystemCliCandidates('ffmpeg')[0];
const localFfprobe = discoverSystemCliCandidates('ffprobe')[0];
const localChrome = discoverSystemBrowserCandidates()[0];

interface BottomRegionFrameComparison {
  meanAbsLumaDiff: number;
  maxAbsLumaDiff: number;
  changedPixelCount: number;
  afterBrightWhitePixels: number;
  beforeBrightWhitePixels: number;
  afterMaxLuma: number;
  beforeMaxLuma: number;
  totalRegionPixels: number;
}

async function decodeRgbaFrameAt(params: {
  ffmpegPath: string;
  videoPath: string;
  timeSec: number;
  width: number;
  height: number;
}): Promise<Buffer> {
  const expectedBytes = params.width * params.height * 4;
  const { stdout } = await execFileAsync(
    params.ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      params.timeSec.toFixed(3),
      '-i',
      params.videoPath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: expectedBytes + 4 * 1024 * 1024 },
  );
  expect(stdout.byteLength).toBe(expectedBytes);
  return stdout;
}

function compareBottomCaptionBand(params: {
  beforeRgba: Buffer;
  afterRgba: Buffer;
  width: number;
  height: number;
}): BottomRegionFrameComparison {
  const xStart = Math.floor(params.width * 0.18);
  const xEnd = Math.ceil(params.width * 0.82);
  const yStart = Math.floor(params.height * 0.76);
  const yEnd = Math.ceil(params.height * 0.97);

  let sumAbsDiff = 0;
  let maxAbsLumaDiff = 0;
  let changedPixelCount = 0;
  let afterBrightWhitePixels = 0;
  let beforeBrightWhitePixels = 0;
  let afterMaxLuma = 0;
  let beforeMaxLuma = 0;
  let totalRegionPixels = 0;

  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const offset = (y * params.width + x) * 4;
      const bR = params.beforeRgba[offset]!;
      const bG = params.beforeRgba[offset + 1]!;
      const bB = params.beforeRgba[offset + 2]!;

      const aR = params.afterRgba[offset]!;
      const aG = params.afterRgba[offset + 1]!;
      const aB = params.afterRgba[offset + 2]!;

      const beforeLuma = 0.299 * bR + 0.587 * bG + 0.114 * bB;
      const afterLuma = 0.299 * aR + 0.587 * aG + 0.114 * aB;
      const diff = Math.abs(afterLuma - beforeLuma);

      sumAbsDiff += diff;
      if (diff > maxAbsLumaDiff) maxAbsLumaDiff = diff;
      if (diff > 30) changedPixelCount += 1;

      if (beforeLuma > beforeMaxLuma) beforeMaxLuma = beforeLuma;
      if (afterLuma > afterMaxLuma) afterMaxLuma = afterLuma;

      if (bR > 200 && bG > 200 && bB > 200) beforeBrightWhitePixels += 1;
      if (aR > 200 && aG > 200 && aB > 200) afterBrightWhitePixels += 1;

      totalRegionPixels += 1;
    }
  }

  return {
    meanAbsLumaDiff: Number((sumAbsDiff / Math.max(1, totalRegionPixels)).toFixed(4)),
    maxAbsLumaDiff: Number(maxAbsLumaDiff.toFixed(2)),
    changedPixelCount,
    afterBrightWhitePixels,
    beforeBrightWhitePixels,
    afterMaxLuma: Number(afterMaxLuma.toFixed(2)),
    beforeMaxLuma: Number(beforeMaxLuma.toFixed(2)),
    totalRegionPixels,
  };
}

describe('P1-Captions End-to-End (SRT/VTT/JSON -> Live Preview & Frame-Decoded MP4 + Custom Preservation + P0-2 Media Guard)', () => {
  const tempDirs: string[] = [];
  let daemon: DaemonInstance | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.close().catch(() => {});
      daemon = null;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  async function startIsolatedDaemon() {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-captions-e2e-'));
    tempDirs.push(homeDir);
    const driver = createMotionEngineDriver({ homeDir });
    daemon = await startDaemon({
      port: 0,
      host: '127.0.0.1',
      homeDir,
      motionEngineDriver: driver,
    });
    const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
    const token = daemon.info.sessionToken ?? '';

    const apiJson = async <T = Record<string, unknown>>(
      method: string,
      pathname: string,
      body?: unknown,
    ): Promise<{ status: number; data: T }> => {
      const res = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: {
          'X-Antielement-Token': token,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return {
        status: res.status,
        data: (text ? JSON.parse(text) : {}) as T,
      };
    };

    return { homeDir, driver, baseUrl, token, apiJson };
  }

  it.skipIf(!localFfmpeg || !localFfprobe || !localChrome)(
    'renders imported SRT and VTT captions visibly into both preparedPreviewHtml and exported MP4 frames (decoded at t=0.1s, t=1.5s, t=4.5s) with 0 @hyperframes/lint errors',
    async () => {
      const { homeDir, driver, apiJson } = await startIsolatedDaemon();
      const renderOutDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-captions-mp4-'));
      tempDirs.push(renderOutDir);

      await apiJson('POST', '/api/projects', {
        id: 'proj-captions',
        name: 'Captions E2E Project',
      });

      const prefix = getVideoMotionArtifactApiPrefix('proj-captions', 'starter-6s');
      // 1. Create default 6s 1920x1080 Motion project via buildMotionStarterFiles
      // (Note: starterTemplate.ts contains <p id="s1-subtitle" class="subtitle">, proving no false positive!)
      const created = await apiJson<MotionArtifactStateResponse>('PUT', prefix, {
        title: 'Vibit Test',
      });
      expect(created.status).toBe(200);
      expect(created.data.motionMeta.width).toBe(1920);
      expect(created.data.motionMeta.height).toBe(1080);
      expect(created.data.motionMeta.durationSec).toBe(6);
      expect(created.data.meta.summary?.kind === 'motion' && created.data.meta.summary.sceneCount).toBe(1);

      const artifactDir = getArtifactDir('proj-captions', 'starter-6s', homeDir);
      const beforeMp4 = path.join(renderOutDir, 'before.mp4');
      await driver.renderProject({
        projectDir: artifactDir,
        outputFilePath: beforeMp4,
        format: 'mp4',
        quality: 'draft',
        fps: 5,
        width: 1920,
        height: 1080,
      });
      expect(fsSync.existsSync(beforeMp4)).toBe(true);

      // 2. Import real .srt (`00:00:00,400 --> 00:00:03,000` `REAL CAPTION TEST`)
      const srtContent = [
        '1',
        '00:00:00,400 --> 00:00:03,000',
        'REAL CAPTION TEST',
        '',
      ].join('\n');

      const srtImport = await apiJson<{
        ok: boolean;
        cueCount: number;
        captionRenderMode: string;
        captionCompositionPath: string;
        mountedClipId: string;
      }>('POST', `${prefix}/media`, {
        action: 'import_captions',
        format: 'srt',
        content: srtContent,
      });
      expect(srtImport.status).toBe(200);
      expect(srtImport.data.cueCount).toBe(1);
      expect(srtImport.data.captionRenderMode).toBe('managed-overlay');
      expect(srtImport.data.captionCompositionPath).toBe('compositions/vibit-captions.html');
      expect(srtImport.data.mountedClipId).toBe('clip-vibit-captions');

      // Verify preparedPreviewHtml & sceneCount preservation (1 scene, not 2!)
      const stateAfterSrt = await apiJson<MotionArtifactStateResponse>('GET', prefix);
      expect(stateAfterSrt.status).toBe(200);
      expect(stateAfterSrt.data.preparedPreviewHtml).toContain('REAL CAPTION TEST');
      expect(stateAfterSrt.data.preparedPreviewHtml).toContain('vibit-cue-0');
      expect(
        stateAfterSrt.data.meta.summary?.kind === 'motion' &&
          stateAfterSrt.data.meta.summary.sceneCount,
      ).toBe(1);
      expect(
        stateAfterSrt.data.meta.summary?.kind === 'motion' &&
          stateAfterSrt.data.meta.summary.hasCaptions,
      ).toBe(true);

      // Assert @hyperframes/lint passes with 0 errors!
      const realArtifactDir = await fs.realpath(artifactDir);
      const srtLint = await lintProject(
        realArtifactDir,
        path.join(realArtifactDir, 'index.html'),
        { host: 'cli' },
      );
      const srtLintErrors = srtLint.results.flatMap((r) =>
        r.result.findings.filter((f) => f.severity === 'error'),
      );
      expect(srtLintErrors).toEqual([]);

      const inspectRes = await apiJson<{
        ok: boolean;
        issues: Array<{ severity: string; code: string; message: string }>;
      }>('POST', `${prefix}/inspect`, {});
      expect(inspectRes.status).toBe(200);
      expect(inspectRes.data.ok).toBe(true);
      expect(inspectRes.data.issues.filter((i) => i.severity === 'error')).toEqual([]);

      // Render after.mp4 via real Producer and decode actual frames at t=0.1s, t=1.5s, t=4.5s
      const afterSrtMp4 = path.join(renderOutDir, 'after-srt.mp4');
      await driver.renderProject({
        projectDir: artifactDir,
        outputFilePath: afterSrtMp4,
        format: 'mp4',
        quality: 'draft',
        fps: 5,
        width: 1920,
        height: 1080,
      });

      const [beforeAt01, beforeAt15, beforeAt45, srtAt01, srtAt15, srtAt45] = await Promise.all([
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: beforeMp4, timeSec: 0.1, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: beforeMp4, timeSec: 1.5, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: beforeMp4, timeSec: 4.5, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: afterSrtMp4, timeSec: 0.1, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: afterSrtMp4, timeSec: 1.5, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: afterSrtMp4, timeSec: 4.5, width: 1920, height: 1080 }),
      ]);

      const srtCmpBefore = compareBottomCaptionBand({
        beforeRgba: beforeAt01,
        afterRgba: srtAt01,
        width: 1920,
        height: 1080,
      });
      const srtCmpDuring = compareBottomCaptionBand({
        beforeRgba: beforeAt15,
        afterRgba: srtAt15,
        width: 1920,
        height: 1080,
      });
      const srtCmpAfter = compareBottomCaptionBand({
        beforeRgba: beforeAt45,
        afterRgba: srtAt45,
        width: 1920,
        height: 1080,
      });

      console.info('[Captions E2E Frame Proof — SRT]', {
        t0_1s_beforeCue: srtCmpBefore,
        t1_5s_duringCue: srtCmpDuring,
        t4_5s_afterCue: srtCmpAfter,
      });

      // t = 0.1s (before cue 0.4s..3.0s): no caption visible, matches before.mp4
      expect(srtCmpBefore.afterBrightWhitePixels).toBe(0);
      expect(srtCmpBefore.changedPixelCount).toBe(0);
      expect(srtCmpBefore.meanAbsLumaDiff).toBeLessThan(2);

      // t = 1.5s (during cue 0.4s..3.0s): bright white text pixels & pill visibly present!
      expect(srtCmpDuring.beforeBrightWhitePixels).toBe(0);
      expect(srtCmpDuring.afterBrightWhitePixels).toBeGreaterThan(800);
      expect(srtCmpDuring.afterMaxLuma).toBeGreaterThan(230);
      expect(srtCmpDuring.changedPixelCount).toBeGreaterThan(1500);
      expect(srtCmpDuring.maxAbsLumaDiff).toBeGreaterThan(210);

      // t = 4.5s (after cue ends at 3.0s): returns cleanly to pre-caption background!
      expect(srtCmpAfter.afterBrightWhitePixels).toBe(0);
      expect(srtCmpAfter.changedPixelCount).toBe(0);
      expect(srtCmpAfter.meanAbsLumaDiff).toBeLessThan(2);

      // 3. Import real .vtt (in-place update on the same project) and verify MP4 frames + 0 lint errors!
      const vttContent = [
        'WEBVTT',
        '',
        'cue-vtt-1',
        '00:00:00.400 --> 00:00:03.000',
        '<b>WEBVTT ON SCREEN PROOF</b>',
        '',
      ].join('\n');

      const vttImport = await apiJson<{
        ok: boolean;
        cueCount: number;
        captionRenderMode: string;
      }>('POST', `${prefix}/media`, {
        action: 'import_captions',
        format: 'vtt',
        content: vttContent,
      });
      expect(vttImport.status).toBe(200);
      expect(vttImport.data.captionRenderMode).toBe('managed-overlay');

      const vttLint = await lintProject(
        realArtifactDir,
        path.join(realArtifactDir, 'index.html'),
        { host: 'cli' },
      );
      expect(
        vttLint.results.flatMap((r) => r.result.findings.filter((f) => f.severity === 'error')),
      ).toEqual([]);

      const stateAfterVtt = await apiJson<MotionArtifactStateResponse>('GET', prefix);
      expect(stateAfterVtt.data.preparedPreviewHtml).toContain('WEBVTT ON SCREEN PROOF');
      expect(stateAfterVtt.data.preparedPreviewHtml).not.toContain('&lt;b&gt;');

      const afterVttMp4 = path.join(renderOutDir, 'after-vtt.mp4');
      await driver.renderProject({
        projectDir: artifactDir,
        outputFilePath: afterVttMp4,
        format: 'mp4',
        quality: 'draft',
        fps: 5,
        width: 1920,
        height: 1080,
      });

      const [vttAt01, vttAt15, vttAt45] = await Promise.all([
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: afterVttMp4, timeSec: 0.1, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: afterVttMp4, timeSec: 1.5, width: 1920, height: 1080 }),
        decodeRgbaFrameAt({ ffmpegPath: localFfmpeg!, videoPath: afterVttMp4, timeSec: 4.5, width: 1920, height: 1080 }),
      ]);

      const vttCmpBefore = compareBottomCaptionBand({
        beforeRgba: beforeAt01,
        afterRgba: vttAt01,
        width: 1920,
        height: 1080,
      });
      const vttCmpDuring = compareBottomCaptionBand({
        beforeRgba: beforeAt15,
        afterRgba: vttAt15,
        width: 1920,
        height: 1080,
      });
      const vttCmpAfter = compareBottomCaptionBand({
        beforeRgba: beforeAt45,
        afterRgba: vttAt45,
        width: 1920,
        height: 1080,
      });

      console.info('[Captions E2E Frame Proof — VTT]', {
        t0_1s_beforeCue: vttCmpBefore,
        t1_5s_duringCue: vttCmpDuring,
        t4_5s_afterCue: vttCmpAfter,
      });

      expect(vttCmpBefore.afterBrightWhitePixels).toBe(0);
      expect(vttCmpBefore.changedPixelCount).toBe(0);
      expect(vttCmpDuring.afterBrightWhitePixels).toBeGreaterThan(800);
      expect(vttCmpDuring.changedPixelCount).toBeGreaterThan(1500);
      expect(vttCmpAfter.afterBrightWhitePixels).toBe(0);
      expect(vttCmpAfter.changedPixelCount).toBe(0);

      // 4. Verify MotionTimeline JSON edit (`onUpdateCaptionSegment`) and empty-cue cleanup
      const jsonEdit = await apiJson<{ captionRenderMode: string }>('POST', `${prefix}/media`, {
        action: 'import_captions',
        format: 'json',
        content: JSON.stringify([
          { id: 'seg-0', text: 'INLINE TIMELINE CAPTION EDIT', start: 0.4, end: 3.0 },
        ]),
      });
      expect(jsonEdit.status).toBe(200);
      expect(jsonEdit.data.captionRenderMode).toBe('managed-overlay');
      const stateAfterJsonEdit = await apiJson<MotionArtifactStateResponse>('GET', prefix);
      expect(stateAfterJsonEdit.data.preparedPreviewHtml).toContain('INLINE TIMELINE CAPTION EDIT');

      const clearAll = await apiJson<{ captionRenderMode: string; cueCount: number }>(
        'POST',
        `${prefix}/media`,
        {
          action: 'import_captions',
          format: 'json',
          content: '[]',
        },
      );
      expect(clearAll.status).toBe(200);
      expect(clearAll.data.cueCount).toBe(0);
      expect(clearAll.data.captionRenderMode).toBe('managed-cleared');
      expect(fsSync.existsSync(path.join(artifactDir, 'compositions/vibit-captions.html'))).toBe(
        false,
      );
      const indexAfterClear = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
      expect(indexAfterClear).not.toContain('clip-vibit-captions');
    },
    120_000,
  );

  it('preserves custom user/Agent caption renderers without injecting duplicate clip-vibit-captions', async () => {
    const { homeDir, apiJson } = await startIsolatedDaemon();
    await apiJson('POST', '/api/projects', { id: 'proj-custom-cap', name: 'Custom Captions' });
    const prefix = getVideoMotionArtifactApiPrefix('proj-custom-cap', 'custom-film');

    const customIndexHtml = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Custom Captions Film</title></head>
  <body>
    <div id="root" data-hf-id="root" data-composition-id="root" data-start="0" data-duration="6" data-width="1920" data-height="1080">
      <h1 id="hero-title" data-hf-id="hero-title" data-start="0" data-duration="6" data-track-index="0">Custom Captions</h1>
      <div id="custom-captions" data-hf-id="custom-captions" class="captions-overlay" data-start="0" data-duration="6" data-track-index="1">Agent Styled Captions</div>
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: function () { return 6; }, seek: function () {}, pause: function () {} };
      </script>
    </div>
  </body>
</html>`;

    const putRes = await apiJson('PUT', prefix, {
      title: 'Custom Captions Film',
      files: { 'index.html': customIndexHtml },
    });
    expect(putRes.status).toBe(200);

    const artifactDir = getArtifactDir('proj-custom-cap', 'custom-film', homeDir);
    const indexBefore = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');

    const impRes = await apiJson<{
      ok: boolean;
      cueCount: number;
      captionRenderMode: string;
      transcriptRelPath: string;
    }>('POST', `${prefix}/media`, {
      action: 'import_captions',
      format: 'srt',
      content: '1\n00:00:00,400 --> 00:00:03,000\nCUSTOM PRESERVED CUE\n',
    });
    expect(impRes.status).toBe(200);
    expect(impRes.data.cueCount).toBe(1);
    expect(impRes.data.captionRenderMode).toBe('custom-preserved');

    // transcript.json IS updated, while index.html is untouched and compositions/vibit-captions.html is NOT created!
    const transcriptOnDisk = JSON.parse(
      await fs.readFile(path.join(artifactDir, 'assets/captions/transcript.json'), 'utf8'),
    ) as { cues: Array<{ text: string }> };
    expect(transcriptOnDisk.cues[0]?.text).toBe('CUSTOM PRESERVED CUE');
    expect(fsSync.existsSync(path.join(artifactDir, 'compositions/vibit-captions.html'))).toBe(
      false,
    );
    const indexAfter = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    expect(indexAfter).toBe(indexBefore);
    expect(indexAfter).not.toContain('clip-vibit-captions');
  });

  it('assigns non-overlapping data-track-index values to overlapping cues and syncs clip-vibit-captions when root duration or dimensions change', async () => {
    const { homeDir, apiJson } = await startIsolatedDaemon();
    await apiJson('POST', '/api/projects', { id: 'proj-overlap', name: 'Overlap & Sync' });
    const prefix = getVideoMotionArtifactApiPrefix('proj-overlap', 'sync-film');

    await apiJson('PUT', prefix, { title: 'Overlap & Sync Film' });
    const artifactDir = getArtifactDir('proj-overlap', 'sync-film', homeDir);

    // Two overlapping cues (0.4..3.2 and 1.2..2.8) + a third sequential cue (3.5..5.5)
    const overlappingSrt = [
      '1',
      '00:00:00,400 --> 00:00:03,200',
      'Primary Speaker Line',
      '',
      '2',
      '00:00:01,200 --> 00:00:02,800',
      'Overlapping Bilingual Line',
      '',
      '3',
      '00:00:03,500 --> 00:00:05,500',
      'Sequential Follow-up Line',
      '',
    ].join('\n');

    const capRes = await apiJson<{ captionRenderMode: string }>('POST', `${prefix}/media`, {
      action: 'import_captions',
      format: 'srt',
      content: overlappingSrt,
    });
    expect(capRes.status).toBe(200);
    expect(capRes.data.captionRenderMode).toBe('managed-overlay');

    const captionsHtml1 = await fs.readFile(
      path.join(artifactDir, 'compositions/vibit-captions.html'),
      'utf8',
    );
    expect(captionsHtml1).toMatch(/id="vibit-cue-0"[^>]*data-track-index="0"/);
    expect(captionsHtml1).toMatch(/id="vibit-cue-1"[^>]*data-track-index="1"/);
    expect(captionsHtml1).toMatch(/id="vibit-cue-2"[^>]*data-track-index="0"/);

    const realArtifactDir = await fs.realpath(artifactDir);
    const lint1 = await lintProject(
      realArtifactDir,
      path.join(realArtifactDir, 'index.html'),
      { host: 'cli' },
    );
    expect(lint1.results.flatMap((r) => r.result.findings)).toEqual([]);

    // Update root index.html duration 6s -> 10s and dimensions 1920x1080 -> 1080x1920 while clip-vibit-captions still has old 6s 1920x1080
    const prevIndex = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    const resizedRootIndex = prevIndex
      .replace(
        /(<div[^>]*id="root"[^>]*?)data-duration="6"([^>]*?)data-width="1920"([^>]*?)data-height="1080"/,
        '$1data-duration="10"$2data-width="1080"$3data-height="1920"',
      )
      .replace(/return 6;/g, 'return 10;');

    const putResize = await apiJson<MotionArtifactStateResponse>('PUT', prefix, {
      width: 1080,
      height: 1920,
      files: { 'index.html': resizedRootIndex },
    });
    expect(putResize.status).toBe(200);
    expect(putResize.data.motionMeta.durationSec).toBe(10);
    expect(putResize.data.motionMeta.width).toBe(1080);
    expect(putResize.data.motionMeta.height).toBe(1920);

    // Verify clip-vibit-captions AND compositions/vibit-captions.html synced to 10s 1080x1920!
    const syncedIndex = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    expect(syncedIndex).toMatch(
      /id="clip-vibit-captions"[^>]*data-duration="10"[^>]*data-width="1080"[^>]*data-height="1920"/,
    );
    const syncedCaptionsComp = await fs.readFile(
      path.join(artifactDir, 'compositions/vibit-captions.html'),
      'utf8',
    );
    expect(syncedCaptionsComp).toMatch(
      /id="vibit-captions-root"[^>]*data-duration="10"[^>]*data-width="1080"[^>]*data-height="1920"/,
    );
    expect(syncedCaptionsComp).toContain('return 10;');
  });

  it('enforces P0-2 409 REVISION_REQUIRED on Agent motionMediaController mutations without expectedRevision while keeping user UI actions frictionless', async () => {
    const { homeDir, apiJson } = await startIsolatedDaemon();
    await apiJson('POST', '/api/projects', { id: 'proj-p02-media', name: 'P0-2 Media Guard' });
    const prefix = getVideoMotionArtifactApiPrefix('proj-p02-media', 'guarded-film');

    // Create rev 1 (Agent), then user edits title to rev 2
    const initRes = await apiJson<{ revision: number }>('PUT', prefix, {
      author: 'agent',
      title: 'Guarded Film',
    });
    expect(initRes.status).toBe(200);
    expect(initRes.data.revision).toBe(1);

    const userPatch = await apiJson<{ revision: number }>('PATCH', prefix, {
      author: 'user',
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-01-intro',
          hfId: 's1-title',
          text: 'User Hand-Crafted Headline Rev 2',
        },
      ],
    });
    expect(userPatch.status).toBe(200);
    expect(userPatch.data.revision).toBe(2);

    const artifactDir = getArtifactDir('proj-p02-media', 'guarded-film', homeDir);
    const metaBefore = await fs.readFile(path.join(artifactDir, 'motion.vibit.json'), 'utf8');
    const indexBefore = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');

    // 1. Agent mutating media actions WITHOUT expectedRevision -> 409 REVISION_REQUIRED, disk untouched!
    for (const mutPayload of [
      {
        author: 'agent',
        action: 'import_captions',
        format: 'srt',
        content: '1\n00:00:00,400 --> 00:00:02,000\nUnauthorized Agent Write\n',
      },
      {
        author: 'agent',
        action: 'import',
        fileName: 'clip.wav',
        contentBase64: Buffer.from('FAKE_WAV').toString('base64'),
        mediaKind: 'audio',
      },
      {
        author: 'agent',
        action: 'sync_brand_assets',
        previewOnly: false,
      },
      {
        author: 'agent',
        action: 'restore_release',
        releaseId: 'rel-1',
      },
      {
        author: 'agent',
        action: 'trim_or_transcode',
        assetRelPath: 'assets/media/missing.mp4',
      },
    ]) {
      const blocked = await apiJson<{
        code?: string;
        currentRevision?: number;
        recentUserPatches?: Array<{ revision: number }>;
      }>('POST', `${prefix}/media`, mutPayload);
      expect(blocked.status).toBe(409);
      expect(blocked.data.code).toBe('REVISION_REQUIRED');
      expect(blocked.data.currentRevision).toBe(2);
      expect(blocked.data.recentUserPatches?.some((p) => p.revision === 2)).toBe(true);
    }

    // Confirm zero disk mutations occurred!
    expect(await fs.readFile(path.join(artifactDir, 'motion.vibit.json'), 'utf8')).toBe(metaBefore);
    expect(await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8')).toBe(indexBefore);
    expect(
      fsSync.existsSync(path.join(artifactDir, 'assets/captions/transcript.json')),
    ).toBe(false);

    // 2. Non-mutating Agent preview_brand_sync / sync_brand_assets with previewOnly: true works without expectedRevision
    const previewAllowed = await apiJson<{ ok: boolean }>('POST', `${prefix}/media`, {
      author: 'agent',
      action: 'sync_brand_assets',
      previewOnly: true,
    });
    expect(previewAllowed.status).toBe(200);
    expect(previewAllowed.data.ok).toBe(true);

    // 3. Stale expectedRevision -> 409 VERSION_CONFLICT
    const staleAttempt = await apiJson<{ code?: string; currentRevision?: number }>(
      'POST',
      `${prefix}/media`,
      {
        author: 'agent',
        expectedRevision: 1,
        action: 'import_captions',
        format: 'srt',
        content: '1\n00:00:00,400 --> 00:00:02,000\nStale Write\n',
      },
    );
    expect(staleAttempt.status).toBe(409);
    expect(staleAttempt.data.code).toBe('VERSION_CONFLICT');
    expect(staleAttempt.data.currentRevision).toBe(2);

    // 4. Agent passes matching expectedRevision: 2 -> succeeds as rev 3!
    const validAgentWrite = await apiJson<{
      ok: boolean;
      revision: number;
      captionRenderMode: string;
    }>('POST', `${prefix}/media`, {
      author: 'agent',
      expectedRevision: 2,
      action: 'import_captions',
      format: 'srt',
      content: '1\n00:00:00,400 --> 00:00:02,000\nVerified Rev 2 Agent Captions\n',
    });
    expect(validAgentWrite.status).toBe(200);
    expect(validAgentWrite.data.revision).toBe(3);
    expect(validAgentWrite.data.captionRenderMode).toBe('managed-overlay');

    // 5. User UI action (no author: 'agent') continues working without expectedRevision -> rev 4!
    const userCaptionEdit = await apiJson<{ ok: boolean; revision: number }>(
      'POST',
      `${prefix}/media`,
      {
        action: 'import_captions',
        format: 'json',
        content: JSON.stringify([
          { id: 'c1', text: 'User UI Frictionless Update', start: 0.4, end: 2.0 },
        ]),
      },
    );
    expect(userCaptionEdit.status).toBe(200);
    expect(userCaptionEdit.data.revision).toBe(4);
  });
});
