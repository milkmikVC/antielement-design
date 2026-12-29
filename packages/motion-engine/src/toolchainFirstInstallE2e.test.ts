import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MOTION_TOOLCHAIN_MANIFEST,
  ManagedToolchainManager,
  type MotionToolchainManifest,
  probeMediaWithFfprobe,
  renderProject,
  ToolchainIntegrityError,
  verifyWebmAlphaPixels,
} from './index.js';
import type { ManagedToolchainReceipt } from './toolchainManagedStore.js';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Clean-Room Tier B Toolchain First-Install Contract & Live Upstream E2E', () => {
  it('starts as not-installed in an isolated clean-room homeDir when allowSystemFallback is false and PATH=/usr/bin:/bin', async () => {
    const cleanHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-cleanroom-baseline-'));
    tempDirs.push(cleanHome);

    const manager = new ManagedToolchainManager({
      homeDir: cleanHome,
      allowSystemFallback: false,
      env: { PATH: '/usr/bin:/bin' },
    });

    const initial = await manager.getStatus();
    expect(initial.state).toBe('not-installed');
    expect(initial.tierBReady).toBe(false);
    expect(initial.ffmpeg.installed).toBe(false);
    expect(initial.ffprobe.installed).toBe(false);
    expect(initial.headlessBrowser.installed).toBe(false);
  });

  it.runIf(process.env.VIBIT_LIVE_TOOLCHAIN_E2E === '1')(
    'downloads DEFAULT_MOTION_TOOLCHAIN_MANIFEST over real network in clean-room mkdtemp, exports real MP4 + WebM-alpha, reuses cache with 0 network requests, and survives failed reinstalls',
    async () => {
      const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-cleanroom-live-e2e-'));
      tempDirs.push(tempHome);

      const cleanEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin',
        HOME: tempHome,
      };

      // Step A: Confirm getStatus() starts as state: 'not-installed', tierBReady: false
      const manager = new ManagedToolchainManager({
        homeDir: tempHome,
        allowSystemFallback: false,
        env: cleanEnv,
      });

      const stepAStatus = await manager.getStatus();
      expect(stepAStatus.state).toBe('not-installed');
      expect(stepAStatus.tierBReady).toBe(false);
      expect(stepAStatus.ffmpeg.installed).toBe(false);
      expect(stepAStatus.ffprobe.installed).toBe(false);
      expect(stepAStatus.headlessBrowser.installed).toBe(false);

      // Step B: Run ensureInstalled() using DEFAULT_MOTION_TOOLCHAIN_MANIFEST over real network
      const progressEvents: number[] = [];
      const downloadStartMs = Date.now();
      const stepBStatus = await manager.ensureInstalled({
        onProgress: (r) => progressEvents.push(r),
      });
      const installDurationMs = Date.now() - downloadStartMs;

      expect(stepBStatus.state).toBe('ready');
      expect(stepBStatus.tierBReady).toBe(true);
      expect(progressEvents.length).toBeGreaterThan(5);
      expect(progressEvents.at(-1)).toBe(1);

      const manifestVersion = DEFAULT_MOTION_TOOLCHAIN_MANIFEST.version;
      const versionDir = path.join(tempHome, 'toolchains', 'motion', manifestVersion);
      const receiptPath = path.join(versionDir, 'receipt.json');
      expect(fsSync.existsSync(receiptPath)).toBe(true);

      const receipt = JSON.parse(
        await fs.readFile(receiptPath, 'utf8'),
      ) as ManagedToolchainReceipt;
      expect(receipt.components).toHaveLength(3);

      for (const licFile of [
        'FFMPEG-LICENSE.txt',
        'ffmpeg-buildconf.txt',
        'CHROMIUM-LICENSE.txt',
        'SOURCES.json',
      ]) {
        expect(fsSync.existsSync(path.join(versionDir, 'LICENSES', licFile))).toBe(true);
        expect(
          fsSync.existsSync(path.join(tempHome, 'toolchains', 'motion', 'LICENSES', licFile)),
        ).toBe(true);
      }

      const resolved = await manager.resolveToolchainBinaries();
      expect(resolved.tierBReady).toBe(true);
      expect(resolved.sources).toEqual({
        ffmpeg: 'managed',
        ffprobe: 'managed',
        headlessBrowser: 'managed',
      });
      expect(resolved.ffmpegPath?.startsWith(versionDir)).toBe(true);
      expect(resolved.ffprobePath?.startsWith(versionDir)).toBe(true);
      expect(resolved.chromePath?.startsWith(versionDir)).toBe(true);

      const ffmpegBin = resolved.ffmpegPath!;
      const ffprobeBin = resolved.ffprobePath!;
      const chromeBin = resolved.chromePath!;

      // Step C: Use ONLY those newly downloaded binaries under PATH=/usr/bin:/bin to run a real
      // @hyperframes/producer MP4 + transparent WebM export and verify outputs!
      const projectDir = path.join(tempHome, 'cleanroom-motion-project');
      await fs.mkdir(path.join(projectDir, 'compositions'), { recursive: true });
      await fs.mkdir(path.join(projectDir, 'assets', 'media'), { recursive: true });

      const toneWavPath = path.join(projectDir, 'assets', 'media', 'sine-440.wav');
      await execFileAsync(
        ffmpegBin,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=48000:duration=1',
          '-c:a',
          'pcm_s16le',
          toneWavPath,
        ],
        { env: cleanEnv },
      );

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
    <div id="scene-01" data-composition-id="scene-01-cleanroom" data-composition-src="compositions/scene-01-cleanroom.html" data-start="0" data-duration="1"></div>
    <audio id="narration" src="assets/media/sine-440.wav" data-start="0" data-duration="1"></audio>
  </div>
</body>
</html>`,
        'utf8',
      );

      await fs.writeFile(
        path.join(projectDir, 'compositions', 'scene-01-cleanroom.html'),
        `<template>
  <div id="scene-root" data-composition-id="scene-01-cleanroom" data-width="320" data-height="180" data-start="0" data-duration="1" style="position:relative;width:320px;height:180px;background:transparent;">
    <div id="badge" data-hf-id="badge" data-start="0" data-duration="1" style="position:absolute;left:70px;top:35px;width:180px;height:110px;background:#10b981;color:#ffffff;font:700 18px sans-serif;display:flex;align-items:center;justify-content:center;">TIER B READY</div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["scene-01-cleanroom"] = {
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

      const mp4OutPath = path.join(tempHome, 'renders', 'cleanroom-out.mp4');
      const mp4Render = await renderProject({
        projectDir,
        outputFilePath: mp4OutPath,
        format: 'mp4',
        quality: 'standard',
        fps: 24,
        width: 320,
        height: 180,
        homeDir: tempHome,
        ffmpegPath: ffmpegBin,
        ffprobePath: ffprobeBin,
        chromePath: chromeBin,
        workerEnv: cleanEnv,
      });
      expect(mp4Render.renderedFrames).toBe(24);
      expect(mp4Render.outputBytes).toBeGreaterThan(2_000);

      const mp4Probe = await probeMediaWithFfprobe(mp4OutPath, ffprobeBin);
      expect(mp4Probe.hasVideo).toBe(true);
      expect(mp4Probe.hasAudio).toBe(true);
      expect(mp4Probe.videoCodec).toBe('h264');
      expect(mp4Probe.audioCodec).toBe('aac');
      expect(mp4Probe.width).toBe(320);
      expect(mp4Probe.height).toBe(180);
      expect(mp4Probe.fps).toBe(24);

      const webmOutPath = path.join(tempHome, 'renders', 'cleanroom-alpha.webm');
      const webmRender = await renderProject({
        projectDir,
        outputFilePath: webmOutPath,
        compositionId: 'scene-01-cleanroom',
        format: 'webm-alpha',
        quality: 'standard',
        fps: 24,
        width: 320,
        height: 180,
        homeDir: tempHome,
        ffmpegPath: ffmpegBin,
        ffprobePath: ffprobeBin,
        chromePath: chromeBin,
        workerEnv: cleanEnv,
      });
      expect(webmRender.renderedFrames).toBe(24);
      expect(webmRender.outputBytes).toBeGreaterThan(1_000);

      const webmAlphaCheck = await verifyWebmAlphaPixels(webmOutPath, ffmpegBin, {
        ffprobePath: ffprobeBin,
        sampleTimeSec: 0.2,
        transparentPoints: [
          { x: 5, y: 5 },
          { x: 314, y: 174 },
        ],
        opaquePoints: [{ x: 160, y: 90 }],
      });
      expect(webmAlphaCheck.ok).toBe(true);
      expect(webmAlphaCheck.backgroundAlpha).toBe(0);
      expect(webmAlphaCheck.foregroundAlpha).toBe(255);

      // Step D: Fresh ManagedToolchainManager on same <tempHome> with counting fetchImpl spy -> 0 network requests!
      let spyNetworkCalls = 0;
      const cachedManager = new ManagedToolchainManager({
        homeDir: tempHome,
        allowSystemFallback: false,
        env: cleanEnv,
        fetchImpl: async () => {
          spyNetworkCalls += 1;
          throw new Error('Network must not be called on warm local toolchain cache');
        },
      });
      const stepDGetStatus = await cachedManager.getStatus();
      expect(stepDGetStatus.state).toBe('ready');
      expect(stepDGetStatus.tierBReady).toBe(true);

      const stepDEnsureStatus = await cachedManager.ensureInstalled();
      expect(stepDEnsureStatus.state).toBe('ready');
      expect(stepDEnsureStatus.tierBReady).toBe(true);
      expect(spyNetworkCalls).toBe(0);

      // Step E: Simulated aborted reinstall & bad-manifest SHA-256 failure leave existing <tempHome>/toolchains/motion/<version>/ ready!
      const abortController = new AbortController();
      const abortingManager = new ManagedToolchainManager({
        homeDir: tempHome,
        allowSystemFallback: false,
        env: cleanEnv,
        fetchImpl: async () => {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3, 4]));
              abortController.abort(new Error('Simulated clean-room mid-download abort'));
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-length': '1048576' },
          });
        },
      });

      await expect(
        abortingManager.ensureInstalled({
          forceManaged: true,
          signal: abortController.signal,
        }),
      ).rejects.toThrow(/Simulated clean-room mid-download abort|Abort/i);

      const platformKey = `${process.platform}-${process.arch}`;
      const badUpdateManifest: MotionToolchainManifest = {
        schemaVersion: 1,
        version: manifestVersion,
        releasedAt: DEFAULT_MOTION_TOOLCHAIN_MANIFEST.releasedAt,
        platforms: {
          [platformKey]: {
            url: 'https://mirror.vibit.test/corrupted-update.tar.gz',
            sha256: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
            archiveType: 'tar.gz',
            ffmpegRelPath: 'ffmpeg',
            ffprobeRelPath: 'ffprobe',
            chromeRelPath: 'chrome-headless-shell',
            ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz',
            chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
          },
        },
      };
      const badUpdateManager = new ManagedToolchainManager({
        homeDir: tempHome,
        manifest: badUpdateManifest,
        allowSystemFallback: false,
        env: cleanEnv,
        fetchImpl: async () =>
          new Response(new Uint8Array([10, 20, 30, 40]), {
            status: 200,
            headers: { 'content-length': '4' },
          }),
      });

      await expect(
        badUpdateManager.ensureInstalled({ forceManaged: true }),
      ).rejects.toThrow(ToolchainIntegrityError);

      // Confirm zero leftover staging/temp artifacts and existing installation remains ready & uncorrupted
      const survivingDirEntries = (
        await fs.readdir(path.join(tempHome, 'toolchains', 'motion'))
      ).sort();
      expect(survivingDirEntries).toEqual([manifestVersion, 'LICENSES']);

      const postRollbackStatus = await cachedManager.getStatus();
      expect(postRollbackStatus.state).toBe('ready');
      expect(postRollbackStatus.tierBReady).toBe(true);
      expect(spyNetworkCalls).toBe(0);

      const doctorAfterRollback = await cachedManager.doctor({ projectDir });
      expect(doctorAfterRollback.ok).toBe(true);

      console.info(
        'CLEAN_ROOM_FIRST_INSTALL_PROOF',
        JSON.stringify(
          {
            platform: platformKey,
            manifestVersion,
            installDurationMs,
            components: receipt.components,
            binaries: {
              ffmpeg: {
                version: stepBStatus.ffmpeg.version,
                sizeBytes: stepBStatus.ffmpeg.sizeBytes,
                sha256: stepBStatus.ffmpeg.sha256,
              },
              ffprobe: {
                version: stepBStatus.ffprobe.version,
                sizeBytes: stepBStatus.ffprobe.sizeBytes,
                sha256: stepBStatus.ffprobe.sha256,
              },
              headlessBrowser: {
                version: stepBStatus.headlessBrowser.version,
                sizeBytes: stepBStatus.headlessBrowser.sizeBytes,
                sha256: stepBStatus.headlessBrowser.sha256,
              },
            },
            mp4Export: {
              outputBytes: mp4Render.outputBytes,
              durationMs: mp4Render.durationMs,
              renderedFrames: mp4Render.renderedFrames,
              videoCodec: mp4Probe.videoCodec,
              audioCodec: mp4Probe.audioCodec,
              width: mp4Probe.width,
              height: mp4Probe.height,
              fps: mp4Probe.fps,
            },
            webmAlphaExport: {
              outputBytes: webmRender.outputBytes,
              durationMs: webmRender.durationMs,
              renderedFrames: webmRender.renderedFrames,
              backgroundAlpha: webmAlphaCheck.backgroundAlpha,
              foregroundAlpha: webmAlphaCheck.foregroundAlpha,
            },
            warmCacheNetworkRequests: spyNetworkCalls,
            rollbackVerified: doctorAfterRollback.ok,
          },
          null,
          2,
        ),
      );
    },
    180_000,
  );
});
