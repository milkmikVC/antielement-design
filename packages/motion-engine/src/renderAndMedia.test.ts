import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractAudioWaveformPeaks,
  probeMediaWithFfprobe,
  renderProject,
  trimOrTranscodeMedia,
  verifyWebmAlphaPixels,
} from './index.js';
import {
  mapRenderFormat,
  maybeRemuxAudioTrack,
  packDirectoryToStoreZip,
  resolveAuthoredCompositionSize,
  resolveCompositionEntryFile,
} from './motionWorkerHelpers.js';
import {
  readPngDimensionsFromBuffer,
  rescalePngSequenceDirectoryIfNeeded,
  rescaleRenderedMediaIfNeeded,
  validateRenderDimensions,
  verifyRenderedOutputTruthGate,
} from './outputScaler.js';
import { isPidAlive } from './processTree.js';
import {
  discoverSystemBrowserCandidates,
  discoverSystemCliCandidates,
} from './toolchainProbe.js';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const localFfmpeg = discoverSystemCliCandidates('ffmpeg')[0];
const localFfprobe = discoverSystemCliCandidates('ffprobe')[0];
const localChrome = discoverSystemBrowserCandidates()[0];

describe('renderProject subprocess runner & process-tree cancellation', () => {
  it('maps MotionRenderFormat variants and resolves sub-composition entry files safely', async () => {
    expect(mapRenderFormat('mp4')).toEqual({ producerFormat: 'mp4' });
    expect(mapRenderFormat('webm-alpha')).toEqual({ producerFormat: 'webm' });
    expect(mapRenderFormat('mov-prores4444')).toEqual({
      producerFormat: 'mov',
      proresProfile: '4444',
    });
    expect(mapRenderFormat('gif')).toEqual({ producerFormat: 'gif' });
    expect(mapRenderFormat('png-sequence')).toEqual({ producerFormat: 'png-sequence' });

    const projDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-entry-resolve-'));
    tempDirs.push(projDir);
    await fs.mkdir(path.join(projDir, 'compositions'), { recursive: true });
    await fs.writeFile(
      path.join(projDir, 'index.html'),
      `<div data-composition-id="root"><div data-composition-id="intro" data-composition-src="compositions/scene-01-intro.html"></div></div>`,
      'utf8',
    );
    await fs.writeFile(
      path.join(projDir, 'compositions', 'scene-01-intro.html'),
      `<template><div data-composition-id="intro"></div></template>`,
      'utf8',
    );

    expect(await resolveCompositionEntryFile(projDir)).toBe('index.html');
    expect(await resolveCompositionEntryFile(projDir, 'root')).toBe('index.html');
    expect(await resolveCompositionEntryFile(projDir, 'intro')).toBe(
      'compositions/scene-01-intro.html',
    );
    await expect(
      resolveCompositionEntryFile(projDir, undefined, '../outside.html'),
    ).rejects.toThrow(/escapes project directory/);

    // Verify png-sequence .zip file packaging helper creates a regular valid .zip file
    const framesSrcDir = path.join(projDir, 'frames-src');
    await fs.mkdir(framesSrcDir, { recursive: true });
    await fs.writeFile(path.join(framesSrcDir, 'frame_000001.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await fs.writeFile(path.join(framesSrcDir, 'frame_000002.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const outZip = path.join(projDir, '__output.zip');
    await packDirectoryToStoreZip(framesSrcDir, outZip);
    expect(fsSync.statSync(outZip).isFile()).toBe(true);
    const zipBytes = await fs.readFile(outZip);
    // PK\x03\x04 local file header magic
    expect(zipBytes.readUInt32LE(0)).toBe(0x04034b50);
  });

  it('terminates worker AND all nested grandchild subprocesses cleanly with zero leaked PIDs on AbortSignal', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-render-abort-'));
    tempDirs.push(tmpRoot);

    const pidRecordFile = path.join(tmpRoot, 'spawned-pids.json');
    const stubBin = path.join(tmpRoot, 'stub-bin');
    await fs.writeFile(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    // Synthetic worker script that spawns 2 nested grandchild Node processes (simulating Chrome + FFmpeg)
    const fakeWorkerScript = path.join(tmpRoot, 'fake-worker-tree.mjs');
    await fs.writeFile(
      fakeWorkerScript,
      `
import { spawn } from 'node:child_process';
import fs from 'node:fs';

// Ignore SIGTERM in one grandchild to prove SIGKILL escalation also reaps stubborn helpers!
const childA = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
const childB = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'], { stdio: 'ignore' });

fs.writeFileSync(${JSON.stringify(pidRecordFile)}, JSON.stringify({
  workerPid: process.pid,
  grandchildPids: [childA.pid, childB.pid],
}));

if (typeof process.send === 'function') {
  process.send({ type: 'progress', progressRatio: 0.25, renderedFrames: 30, totalFrames: 120, stage: 'capture' });
}

setInterval(() => {}, 1000);
`,
      'utf8',
    );

    const abortController = new AbortController();
    const progressEvents: Array<{ progressRatio: number; renderedFrames?: number }> = [];

    const renderPromise = renderProject({
      projectDir: tmpRoot,
      outputFilePath: path.join(tmpRoot, 'out.mp4'),
      format: 'mp4',
      quality: 'draft',
      fps: 30,
      width: 1280,
      height: 720,
      ffmpegPath: stubBin,
      ffprobePath: stubBin,
      chromePath: stubBin,
      workerEntryPath: fakeWorkerScript,
      signal: abortController.signal,
      onProgress: (evt) => {
        progressEvents.push(evt);
        if (evt.progressRatio >= 0.25) {
          setTimeout(() => abortController.abort(), 60);
        }
      },
    });

    await expect(renderPromise).rejects.toThrow(/cancelled|Abort/i);
    expect(progressEvents.length).toBeGreaterThanOrEqual(1);
    expect(fsSync.existsSync(pidRecordFile)).toBe(true);

    const recorded = JSON.parse(await fs.readFile(pidRecordFile, 'utf8')) as {
      workerPid: number;
      grandchildPids: number[];
    };

    expect(isPidAlive(recorded.workerPid)).toBe(false);
    for (const pid of recorded.grandchildPids) {
      expect(isPidAlive(pid)).toBe(false);
    }
  }, 15_000);
});

describe('FFmpeg media tools, deterministic waveform peaks & libvpx-vp9 RGBA alpha check', () => {
  it.skipIf(!localFfmpeg || !localFfprobe)(
    'probes media, extracts deterministic normalized waveform peaks, trims with loudnorm, remuxes ProRes PCM_S24LE, and decodes VP9 RGBA alpha pixels',
    async () => {
      const ffmpeg = localFfmpeg!;
      const ffprobe = localFfprobe!;
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-media-ops-'));
      tempDirs.push(tmpRoot);

      // 1. Synthesize 2s H.264 + 440Hz sine AAC MP4
      const sourceMp4 = path.join(tmpRoot, 'source-av.mp4');
      await execFileAsync(ffmpeg, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=#1e293b:s=320x180:r=30:d=2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        sourceMp4,
      ]);

      const probe = await probeMediaWithFfprobe(sourceMp4, ffprobe);
      expect(probe.width).toBe(320);
      expect(probe.height).toBe(180);
      expect(probe.fps).toBe(30);
      expect(probe.hasVideo).toBe(true);
      expect(probe.hasAudio).toBe(true);
      expect(probe.videoCodec).toBe('h264');
      expect(probe.audioCodec).toBe('aac');
      expect(probe.durationSec).toBeGreaterThan(1.8);

      // 2. Deterministic normalized [0..1] waveform peaks
      const peaksRun1 = await extractAudioWaveformPeaks(sourceMp4, ffmpeg, 48);
      const peaksRun2 = await extractAudioWaveformPeaks(sourceMp4, ffmpeg, 48);
      expect(peaksRun1).toHaveLength(48);
      expect(peaksRun1).toEqual(peaksRun2);
      expect(Math.max(...peaksRun1)).toBe(1);
      expect(peaksRun1.every((v) => v >= 0 && v <= 1)).toBe(true);

      // 3. Immutable trim + loudnorm transcode (and reject in-place overwrite)
      await expect(
        trimOrTranscodeMedia({
          inputPath: sourceMp4,
          outputPath: sourceMp4,
          ffmpegPath: ffmpeg,
          ffprobePath: ffprobe,
        }),
      ).rejects.toThrow(/Immutable media contract/);

      const trimmedMp4 = path.join(tmpRoot, 'trimmed-loudnorm.mp4');
      const trimRes = await trimOrTranscodeMedia({
        inputPath: sourceMp4,
        outputPath: trimmedMp4,
        ffmpegPath: ffmpeg,
        ffprobePath: ffprobe,
        trimStartSec: 0.2,
        durationSec: 1.0,
        loudnorm: true,
      });
      expect(trimRes.durationSec).toBeGreaterThan(0.8);
      expect(trimRes.durationSec).toBeLessThan(1.3);
      expect(trimRes.videoCodec).toBe('h264');
      expect(trimRes.audioCodec).toBe('aac');

      // 4. ProRes 4444 + AAC -> lossless `-c:v copy -c:a pcm_s24le` audio remux
      const proresMov = path.join(tmpRoot, 'prores4444.mov');
      await execFileAsync(ffmpeg, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue@0.5:s=160x90:r=24:d=0.5,format=yuva444p10le',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=520:sample_rate=48000:duration=0.5',
        '-c:v',
        'prores_ks',
        '-profile:v',
        '4444',
        '-pix_fmt',
        'yuva444p10le',
        '-c:a',
        'aac',
        proresMov,
      ]);
      await maybeRemuxAudioTrack({
        outputFilePath: proresMov,
        format: 'mov-prores4444',
        audioCodec: 'pcm_s24le',
        ffmpegPath: ffmpeg,
        ffprobePath: ffprobe,
        signal: new AbortController().signal,
      });
      const movProbe = await probeMediaWithFfprobe(proresMov, ffprobe);
      expect(movProbe.videoCodec).toBe('prores');
      expect(movProbe.audioCodec).toBe('pcm_s24le');

      // 5. True WebM VP9+Alpha pixel check via `ffmpeg -c:v libvpx-vp9 -f rawvideo -pix_fmt rgba`
      const alphaWebm = path.join(tmpRoot, 'transparent-overlay.webm');
      await execFileAsync(ffmpeg, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black@0.0:s=320x180:r=30:d=1,format=rgba,drawbox=x=100:y=45:w=120:h=90:color=red@1.0:t=fill:replace=1',
        '-c:v',
        'libvpx-vp9',
        '-pix_fmt',
        'yuva420p',
        '-auto-alt-ref',
        '0',
        alphaWebm,
      ]);

      const alphaCheck = await verifyWebmAlphaPixels(alphaWebm, ffmpeg, {
        ffprobePath: ffprobe,
        sampleTimeSec: 0.2,
        transparentPoints: [
          { x: 4, y: 4 },
          { x: 315, y: 4 },
          { x: 4, y: 175 },
          { x: 315, y: 175 },
        ],
        opaquePoints: [{ x: 160, y: 90 }],
      });

      expect(alphaCheck.ok).toBe(true);
      expect(alphaCheck.backgroundAlpha).toBe(0);
      expect(alphaCheck.foregroundAlpha).toBe(255);
      expect(alphaCheck.alphaExtractVerified).toBe(true);
      expect(alphaCheck.pixelHistogram.transparentPixels).toBeGreaterThan(30_000);
      expect(alphaCheck.pixelHistogram.fullyOpaquePixels).toBeGreaterThan(8_000);
    },
    30_000,
  );

  it.skipIf(!localFfmpeg || !localFfprobe || !localChrome)(
    'executes real isolated dist/motionWorkerEntry.js renderProject for webm-alpha and sub-composition mp4',
    async () => {
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-live-worker-'));
      tempDirs.push(tmpRoot);

      const projectDir = path.join(tmpRoot, 'alpha-project');
      await fs.mkdir(path.join(projectDir, 'compositions'), { recursive: true });
      await fs.writeFile(
        path.join(projectDir, 'index.html'),
        `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; width: 320px; height: 180px; background: transparent; overflow: hidden; }
  </style>
</head>
<body>
  <div id="root" data-composition-id="root" data-width="320" data-height="180" data-start="0" data-duration="1">
    <div id="scene-badge" data-composition-id="badge-scene" data-composition-src="compositions/badge-scene.html" data-start="0" data-duration="1"></div>
  </div>
</body>
</html>`,
        'utf8',
      );
      await fs.writeFile(
        path.join(projectDir, 'compositions', 'badge-scene.html'),
        `<template>
  <div id="badge-root" data-composition-id="badge-scene" data-width="320" data-height="180" data-start="0" data-duration="1" style="position:relative;width:320px;height:180px;background:transparent;">
    <div id="center-card" data-hf-id="center-card" data-start="0" data-duration="1" style="position:absolute;left:90px;top:40px;width:140px;height:100px;background:#ef4444;"></div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["badge-scene"] = {
        duration: () => 1,
        totalDuration: () => 1,
        time: () => 0,
        seek: () => {},
        pause: () => {},
      };
    </script>
  </div>
</template>`,
        'utf8',
      );

      const webmOut = path.join(tmpRoot, 'renders', 'live-alpha.webm');
      const progressRatios: number[] = [];
      const webmRes = await renderProject({
        projectDir,
        outputFilePath: webmOut,
        format: 'webm-alpha',
        quality: 'standard',
        fps: 24,
        width: 320,
        height: 180,
        ffmpegPath: localFfmpeg,
        ffprobePath: localFfprobe,
        chromePath: localChrome,
        onProgress: (p) => progressRatios.push(p.progressRatio),
      });

      expect(webmRes.outputBytes).toBeGreaterThan(500);
      expect(webmRes.renderedFrames).toBe(24);
      expect(progressRatios.at(-1)).toBe(1);

      const liveAlpha = await verifyWebmAlphaPixels(webmOut, localFfmpeg, {
        ffprobePath: localFfprobe,
        sampleTimeSec: 0.2,
        transparentPoints: [
          { x: 5, y: 5 },
          { x: 314, y: 174 },
        ],
        opaquePoints: [{ x: 160, y: 90 }],
      });
      expect(liveAlpha.ok).toBe(true);
      expect(liveAlpha.backgroundAlpha).toBe(0);
      expect(liveAlpha.foregroundAlpha).toBe(255);

      // Single sub-composition render via compositionId
      const subMp4Out = path.join(tmpRoot, 'renders', 'sub-scene.mp4');
      const subRes = await renderProject({
        projectDir,
        outputFilePath: subMp4Out,
        compositionId: 'badge-scene',
        format: 'mp4',
        quality: 'draft',
        fps: 24,
        width: 320,
        height: 180,
        ffmpegPath: localFfmpeg,
        ffprobePath: localFfprobe,
        chromePath: localChrome,
      });
      expect(subRes.outputBytes).toBeGreaterThan(500);
      expect(subRes.renderedFrames).toBe(24);

      // png-sequence -> .zip regular file output parity with worker-daemon (__output.zip -> fs.copyFile)
      const pngZipOut = path.join(tmpRoot, 'renders', '__output.zip');
      const pngZipRes = await renderProject({
        projectDir,
        outputFilePath: pngZipOut,
        format: 'png-sequence',
        quality: 'draft',
        fps: 24,
        width: 320,
        height: 180,
        ffmpegPath: localFfmpeg,
        ffprobePath: localFfprobe,
        chromePath: localChrome,
      });
      expect(fsSync.statSync(pngZipOut).isFile()).toBe(true);
      expect(pngZipRes.outputBytes).toBe(fsSync.statSync(pngZipOut).size);
      expect(pngZipRes.renderedFrames).toBe(24);
      expect(pngZipRes.width).toBe(320);
      expect(pngZipRes.height).toBe(180);
    },
    45_000,
  );
});

describe('P1-5 Export resolution validation, Lanczos FFmpeg rescaling & post-render ffprobe truth gate', () => {
  it('validates dimension bounds, 4:2:0 evenness, aspect ratio compatibility, and <template> authored sizes', () => {
    // <template>-wrapped sub-composition size resolution must unwrap <template> rather than falling back to 1080x1920
    const tplSize = resolveAuthoredCompositionSize(
      `<template><div data-composition-id="scene-01" data-width="1920" data-height="1080"></div></template>`,
    );
    expect(tplSize).toEqual({ width: 1920, height: 1080 });

    // Valid downscales across landscape (16:9), portrait (9:16), and square (1:1)
    expect(
      validateRenderDimensions({
        width: 640,
        height: 360,
        format: 'mp4',
        authoredWidth: 1920,
        authoredHeight: 1080,
      }),
    ).toEqual({ width: 640, height: 360 });
    expect(
      validateRenderDimensions({
        width: 854,
        height: 480,
        format: 'mp4',
        authoredWidth: 1920,
        authoredHeight: 1080,
      }),
    ).toEqual({ width: 854, height: 480 });
    expect(
      validateRenderDimensions({
        width: 540,
        height: 960,
        format: 'webm-alpha',
        authoredWidth: 1080,
        authoredHeight: 1920,
      }),
    ).toEqual({ width: 540, height: 960 });
    expect(
      validateRenderDimensions({
        width: 540,
        height: 540,
        format: 'mp4',
        authoredWidth: 1080,
        authoredHeight: 1080,
      }),
    ).toEqual({ width: 540, height: 540 });

    // Out-of-bounds / non-integer -> 400 INVALID_RENDER_DIMENSIONS
    expect(() =>
      validateRenderDimensions({ width: 32, height: 18, format: 'mp4' }),
    ).toThrowError(/INVALID_RENDER_DIMENSIONS/);
    expect(() =>
      validateRenderDimensions({ width: 8192, height: 4608, format: 'mp4' }),
    ).toThrowError(/INVALID_RENDER_DIMENSIONS/);
    expect(() =>
      validateRenderDimensions({ width: 640.5, height: 360, format: 'mp4' }),
    ).toThrowError(/INVALID_RENDER_DIMENSIONS/);

    // Odd dimensions for mp4 / webm-alpha -> 400 INVALID_RENDER_DIMENSIONS
    try {
      validateRenderDimensions({
        width: 641,
        height: 360,
        format: 'mp4',
        authoredWidth: 1920,
        authoredHeight: 1080,
      });
      expect.unreachable('Expected odd MP4 width to fail');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('INVALID_RENDER_DIMENSIONS');
      expect((err as { statusCode?: number }).statusCode).toBe(400);
      expect((err as Error).message).toMatch(/even width and height/i);
    }

    try {
      validateRenderDimensions({
        width: 640,
        height: 361,
        format: 'webm-alpha',
        authoredWidth: 1920,
        authoredHeight: 1080,
      });
      expect.unreachable('Expected odd webm-alpha height to fail');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('INVALID_RENDER_DIMENSIONS');
      expect((err as { statusCode?: number }).statusCode).toBe(400);
    }

    // Mismatched aspect ratio (9:16 1080x1920 from 16:9 1920x1080) -> 400 RENDER_ASPECT_RATIO_MISMATCH
    try {
      validateRenderDimensions({
        width: 1080,
        height: 1920,
        format: 'mp4',
        authoredWidth: 1920,
        authoredHeight: 1080,
      });
      expect.unreachable('Expected mismatched aspect ratio to fail');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('RENDER_ASPECT_RATIO_MISMATCH');
      expect((err as { statusCode?: number }).statusCode).toBe(400);
      expect((err as Error).message).toContain('1080×1920');
      expect((err as Error).message).toContain('1920×1080');
    }
  });

  it.skipIf(!localFfmpeg || !localFfprobe)(
    'rescales mov-prores4444, gif, and png-sequence frames with Lanczos and fails closed on ffprobe truth-gate mismatch',
    async () => {
      const ffmpeg = localFfmpeg!;
      const ffprobe = localFfprobe!;
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-scaler-formats-'));
      tempDirs.push(tmpRoot);

      // 1. Truth gate rejects mismatched video dimensions immediately
      const unscaledMp4 = path.join(tmpRoot, 'unscaled-1080p.mp4');
      await execFileAsync(ffmpeg, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=#0f172a:s=1920x1080:r=10:d=0.5',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        unscaledMp4,
      ]);
      await expect(
        verifyRenderedOutputTruthGate({
          outputFilePath: unscaledMp4,
          format: 'mp4',
          expectedWidth: 640,
          expectedHeight: 360,
          expectedFps: 10,
          ffprobePath: ffprobe,
        }),
      ).rejects.toThrow(/RENDER_DIMENSION_MISMATCH/);

      // 2. ProRes 4444 + audio rescale preserves prores codec + audio stream
      const proresPath = path.join(tmpRoot, 'overlay.mov');
      await execFileAsync(ffmpeg, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=green@0.5:s=320x180:r=24:d=0.5,format=yuva444p10le',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000:duration=0.5',
        '-c:v',
        'prores_ks',
        '-profile:v',
        '4444',
        '-pix_fmt',
        'yuva444p10le',
        '-c:a',
        'aac',
        proresPath,
      ]);
      const scaledMov = await rescaleRenderedMediaIfNeeded({
        outputFilePath: proresPath,
        format: 'mov-prores4444',
        quality: 'high',
        targetWidth: 160,
        targetHeight: 90,
        ffmpegPath: ffmpeg,
        ffprobePath: ffprobe,
      });
      expect(scaledMov.scaled).toBe(true);
      const movProbe = await probeMediaWithFfprobe(proresPath, ffprobe);
      expect(movProbe.width).toBe(160);
      expect(movProbe.height).toBe(90);
      expect(movProbe.videoCodec).toBe('prores');
      expect(movProbe.hasAudio).toBe(true);

      // 3. GIF rescale with transparent palettegen/paletteuse
      const gifPath = path.join(tmpRoot, 'anim.gif');
      await execFileAsync(ffmpeg, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=#2563eb:s=320x180:r=10:d=0.4',
        gifPath,
      ]);
      const scaledGif = await rescaleRenderedMediaIfNeeded({
        outputFilePath: gifPath,
        format: 'gif',
        quality: 'standard',
        targetWidth: 160,
        targetHeight: 90,
        ffmpegPath: ffmpeg,
        ffprobePath: ffprobe,
      });
      expect(scaledGif.scaled).toBe(true);
      const gifVerified = await verifyRenderedOutputTruthGate({
        outputFilePath: gifPath,
        format: 'gif',
        expectedWidth: 160,
        expectedHeight: 90,
        expectedFps: 10,
        ffprobePath: ffprobe,
      });
      expect(gifVerified.width).toBe(160);
      expect(gifVerified.height).toBe(90);

      // 4. PNG sequence directory frame scaling + truth gate
      const seqDir = path.join(tmpRoot, 'png-seq');
      await fs.mkdir(seqDir, { recursive: true });
      for (const idx of ['000001', '000002']) {
        await execFileAsync(ffmpeg, [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=c=black@0.0:s=320x180:d=0.1,format=rgba,drawbox=x=80:y=40:w=160:h=100:color=red@1.0:t=fill:replace=1',
          '-frames:v',
          '1',
          path.join(seqDir, `frame_${idx}.png`),
        ]);
      }
      const seqScaled = await rescalePngSequenceDirectoryIfNeeded({
        directoryPath: seqDir,
        targetWidth: 160,
        targetHeight: 90,
        ffmpegPath: ffmpeg,
      });
      expect(seqScaled).toEqual({ scaled: true, frameCount: 2 });
      const seqGate = await verifyRenderedOutputTruthGate({
        outputFilePath: seqDir,
        pngSequenceDir: seqDir,
        format: 'png-sequence',
        expectedWidth: 160,
        expectedHeight: 90,
        expectedFps: 10,
        ffprobePath: ffprobe,
      });
      expect(seqGate.width).toBe(160);
      expect(seqGate.height).toBe(90);
      const frame1Bytes = await fs.readFile(path.join(seqDir, 'frame_000001.png'));
      expect(readPngDimensionsFromBuffer(frame1Bytes)).toEqual({ width: 160, height: 90 });
    },
    30_000,
  );

  it.skipIf(!localFfmpeg || !localFfprobe || !localChrome)(
    'reproduces Codex 1920x1080 -> 640x360 @ 10fps 6.0s MP4 export, downscaled 320x180 webm-alpha with preserved alpha, and worker dimension rejections',
    async () => {
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-p1-5-codex-repro-'));
      tempDirs.push(tmpRoot);

      // 1. Codex exact reproduction: 1920x1080 6.0s starter-style project rendered at 640x360 @ 10fps MP4
      const starterProjectDir = path.join(tmpRoot, 'codex-1080p-project');
      await fs.mkdir(path.join(starterProjectDir, 'compositions'), { recursive: true });
      await fs.writeFile(
        path.join(starterProjectDir, 'index.html'),
        `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Vibit Test</title>
    <style>
      html, body { margin: 0; padding: 0; width: 1920px; height: 1080px; overflow: hidden; background: #0c0d10; }
      [data-composition-id="root"] { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: #0c0d10; color: #f5f6f8; }
    </style>
  </head>
  <body>
    <div id="root" data-hf-id="root" data-composition-id="root" data-start="0" data-duration="6" data-width="1920" data-height="1080">
      <div id="clip-scene-01" data-hf-id="clip-scene-01" data-composition-id="scene-01-intro" data-composition-src="compositions/scene-01-intro.html" data-start="0" data-duration="6" data-track-index="0" data-width="1920" data-height="1080"></div>
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: function () { return 6; }, seek: function () {}, pause: function () {} };
      </script>
    </div>
  </body>
</html>`,
        'utf8',
      );
      await fs.writeFile(
        path.join(starterProjectDir, 'compositions', 'scene-01-intro.html'),
        `<template id="scene-01-intro-template">
  <div id="scene-01-root" data-hf-id="scene-01-root" data-composition-id="scene-01-intro" data-start="0" data-duration="6" data-width="1920" data-height="1080" style="position:relative;width:1920px;height:1080px;background:#0c0d10;display:flex;align-items:center;justify-content:center;">
    <h1 id="s1-title" data-hf-id="s1-title" data-start="0" data-duration="6" style="font:800 88px sans-serif;color:#f5f6f8;">Vibit Test</h1>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-01-intro"] = { duration: function () { return 6; }, seek: function () {}, pause: function () {} };
    </script>
  </div>
</template>`,
        'utf8',
      );

      // Reject invalid odd MP4 dimensions upfront before launching worker
      await expect(
        renderProject({
          projectDir: starterProjectDir,
          outputFilePath: path.join(tmpRoot, 'renders', 'odd.mp4'),
          format: 'mp4',
          quality: 'draft',
          fps: 10,
          width: 641,
          height: 360,
          ffmpegPath: localFfmpeg,
          ffprobePath: localFfprobe,
          chromePath: localChrome,
        }),
      ).rejects.toThrow(/INVALID_RENDER_DIMENSIONS/);

      // Reject mismatched aspect ratio (9:16 1080x1920 from 16:9 1920x1080)
      await expect(
        renderProject({
          projectDir: starterProjectDir,
          outputFilePath: path.join(tmpRoot, 'renders', 'mismatch.mp4'),
          format: 'mp4',
          quality: 'draft',
          fps: 10,
          width: 1080,
          height: 1920,
          ffmpegPath: localFfmpeg,
          ffprobePath: localFfprobe,
          chromePath: localChrome,
        }),
      ).rejects.toThrow(/RENDER_ASPECT_RATIO_MISMATCH/);

      const codexMp4Out = path.join(tmpRoot, 'renders', 'demo_640x360_10fps.mp4');
      const codexRes = await renderProject({
        projectDir: starterProjectDir,
        outputFilePath: codexMp4Out,
        format: 'mp4',
        quality: 'draft',
        fps: 10,
        width: 640,
        height: 360,
        ffmpegPath: localFfmpeg,
        ffprobePath: localFfprobe,
        chromePath: localChrome,
      });

      expect(codexRes.width).toBe(640);
      expect(codexRes.height).toBe(360);
      expect(codexRes.fps).toBe(10);
      expect(codexRes.renderedFrames).toBe(60);
      expect(codexRes.durationSec).toBeCloseTo(6.0, 1);

      const mp4Probe = await probeMediaWithFfprobe(codexMp4Out, localFfprobe);
      expect(mp4Probe.width).toBe(640);
      expect(mp4Probe.height).toBe(360);
      expect(mp4Probe.fps).toBe(10);
      expect(mp4Probe.videoCodec).toBe('h264');
      expect(mp4Probe.pixFmt).toBe('yuv420p');
      expect(mp4Probe.durationSec).toBeCloseTo(6.0, 1);

      // 2. Downscaled webm-alpha (640x360 -> 320x180) preserving transparent background & opaque center
      const alphaProjDir = path.join(tmpRoot, 'alpha-downscale-project');
      await fs.mkdir(alphaProjDir, { recursive: true });
      await fs.writeFile(
        path.join(alphaProjDir, 'index.html'),
        `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; width: 640px; height: 360px; background: transparent; overflow: hidden; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="root" data-width="640" data-height="360" data-start="0" data-duration="1" style="position:relative;width:640px;height:360px;background:transparent;">
      <div id="fg-box" data-hf-id="fg-box" data-start="0" data-duration="1" style="position:absolute;left:200px;top:100px;width:240px;height:160px;background:#ef4444;"></div>
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: () => 1, totalDuration: () => 1, time: () => 0, seek: () => {}, pause: () => {} };
      </script>
    </div>
  </body>
</html>`,
        'utf8',
      );

      const downscaledWebmOut = path.join(tmpRoot, 'renders', 'downscaled-320x180.webm');
      const downscaledWebmRes = await renderProject({
        projectDir: alphaProjDir,
        outputFilePath: downscaledWebmOut,
        format: 'webm-alpha',
        quality: 'standard',
        fps: 12,
        width: 320,
        height: 180,
        ffmpegPath: localFfmpeg,
        ffprobePath: localFfprobe,
        chromePath: localChrome,
      });

      expect(downscaledWebmRes.width).toBe(320);
      expect(downscaledWebmRes.height).toBe(180);

      const webmProbe = await probeMediaWithFfprobe(downscaledWebmOut, localFfprobe);
      expect(webmProbe.width).toBe(320);
      expect(webmProbe.height).toBe(180);
      expect(webmProbe.fps).toBe(12);

      const alphaVerify = await verifyWebmAlphaPixels(downscaledWebmOut, localFfmpeg, {
        ffprobePath: localFfprobe,
        sampleTimeSec: 0.2,
        transparentPoints: [
          { x: 4, y: 4 },
          { x: 315, y: 4 },
          { x: 4, y: 175 },
          { x: 315, y: 175 },
        ],
        opaquePoints: [{ x: 160, y: 90 }],
      });
      expect(alphaVerify.ok).toBe(true);
      expect(alphaVerify.width).toBe(320);
      expect(alphaVerify.height).toBe(180);
      expect(alphaVerify.backgroundAlpha).toBe(0);
      expect(alphaVerify.foregroundAlpha).toBe(255);
      expect(alphaVerify.alphaExtractVerified).toBe(true);

      // 3. Downscaled png-sequence .zip (640x360 -> 160x90) scales PNG frames before zipping
      const downscaledZipOut = path.join(tmpRoot, 'renders', 'downscaled-160x90.zip');
      const downscaledZipRes = await renderProject({
        projectDir: alphaProjDir,
        outputFilePath: downscaledZipOut,
        format: 'png-sequence',
        quality: 'draft',
        fps: 10,
        width: 160,
        height: 90,
        ffmpegPath: localFfmpeg,
        ffprobePath: localFfprobe,
        chromePath: localChrome,
      });
      expect(downscaledZipRes.width).toBe(160);
      expect(downscaledZipRes.height).toBe(90);
      expect(downscaledZipRes.renderedFrames).toBe(10);
      const zipBuf = await fs.readFile(downscaledZipOut);
      expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50);
      const firstNameLen = zipBuf.readUInt16LE(26);
      const firstExtraLen = zipBuf.readUInt16LE(28);
      const firstDataOffset = 30 + firstNameLen + firstExtraLen;
      expect(readPngDimensionsFromBuffer(zipBuf.subarray(firstDataOffset, firstDataOffset + 24))).toEqual({
        width: 160,
        height: 90,
      });
    },
    90_000,
  );
});
