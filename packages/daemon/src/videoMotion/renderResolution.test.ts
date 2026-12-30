import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  type MotionRenderJob,
} from '@antielement/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { startDaemon } from '../server.js';
import { createDefaultMotionEngineDriver } from './engineDriver.js';
import { readMotionVibitMeta } from './storageAndLocks.js';
import {
  apiJson,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

const execFileAsync = promisify(execFile);

function findLocalBinary(candidates: string[]): string | undefined {
  return candidates.find((p) => fsSync.existsSync(p));
}

const localFfmpeg =
  process.env.VIBIT_FFMPEG_PATH?.trim() ||
  findLocalBinary(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']);
const localFfprobe =
  process.env.VIBIT_FFPROBE_PATH?.trim() ||
  findLocalBinary(['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe']);
const localChrome =
  process.env.VIBIT_CHROME_PATH?.trim() ||
  findLocalBinary([
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ]);

const tempHomes: string[] = [];

afterEach(async () => {
  while (tempHomes.length > 0) {
    const dir = tempHomes.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('P1-5 Daemon Render Resolution Validation & Post-Render ffprobe Truth Gate', () => {
  let harness: MotionTestHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it('rejects odd 4:2:0 dimensions (641x360), out-of-range sizes, and mismatched aspect ratios (1080x1920 from 1920x1080) with 400 and zero persisted jobs', async () => {
    harness = await createMotionTestHarness();
    harness.setTierBReady(true);

    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-res-guard',
      name: 'Resolution Guard Project',
    });
    const prefix = getVideoMotionArtifactApiPrefix('proj-res-guard', 'demo');

    // Create default 1920x1080 6s starter project (matching Codex UI flow)
    const createRes = await apiJson(harness, 'PUT', prefix, {
      title: 'Vibit Test',
    });
    expect(createRes.status).toBe(200);

    // 1. Odd width 641x360 on MP4 -> 400 INVALID_RENDER_DIMENSIONS
    const oddMp4 = await apiJson<{ error: string; code: string }>(
      harness,
      'POST',
      `${prefix}/renders`,
      {
        action: 'start',
        format: 'mp4',
        quality: 'draft',
        fps: 10,
        width: 641,
        height: 360,
      },
    );
    expect(oddMp4.status).toBe(400);
    expect(oddMp4.data.code).toBe('INVALID_RENDER_DIMENSIONS');
    expect(oddMp4.data.error).toMatch(/even width and height/i);

    // 2. Odd height 640x361 on webm-alpha -> 400 INVALID_RENDER_DIMENSIONS
    const oddWebm = await apiJson<{ error: string; code: string }>(
      harness,
      'POST',
      `${prefix}/renders`,
      {
        action: 'start',
        format: 'webm-alpha',
        quality: 'standard',
        fps: 24,
        width: 640,
        height: 361,
      },
    );
    expect(oddWebm.status).toBe(400);
    expect(oddWebm.data.code).toBe('INVALID_RENDER_DIMENSIONS');

    // 3. Out-of-bounds (< 64 or > 7680) and non-numeric -> 400 INVALID_RENDER_DIMENSIONS
    const tooSmall = await apiJson<{ error: string; code: string }>(
      harness,
      'POST',
      `${prefix}/renders`,
      {
        action: 'start',
        format: 'mp4',
        width: 32,
        height: 18,
      },
    );
    expect(tooSmall.status).toBe(400);
    expect(tooSmall.data.code).toBe('INVALID_RENDER_DIMENSIONS');

    const nonNumeric = await apiJson<{ error: string; code: string }>(
      harness,
      'POST',
      `${prefix}/renders`,
      {
        action: 'start',
        format: 'mp4',
        width: '640',
        height: 360,
      },
    );
    expect(nonNumeric.status).toBe(400);
    expect(nonNumeric.data.code).toBe('INVALID_RENDER_DIMENSIONS');

    // 4. Mismatched aspect ratio (9:16 1080x1920 from 16:9 1920x1080) -> 400 RENDER_ASPECT_RATIO_MISMATCH
    const aspectMismatch = await apiJson<{
      error: string;
      code: string;
      authoredWidth: number;
      authoredHeight: number;
    }>(harness, 'POST', `${prefix}/renders`, {
      action: 'start',
      format: 'mp4',
      quality: 'draft',
      fps: 10,
      width: 1080,
      height: 1920,
    });
    expect(aspectMismatch.status).toBe(400);
    expect(aspectMismatch.data.code).toBe('RENDER_ASPECT_RATIO_MISMATCH');
    expect(aspectMismatch.data.authoredWidth).toBe(1920);
    expect(aspectMismatch.data.authoredHeight).toBe(1080);
    expect(aspectMismatch.data.error).toContain('1080×1920');
    expect(aspectMismatch.data.error).toContain('1920×1080');

    // Confirm zero bogus jobs or snapshots were persisted on disk
    const artifactDir = getArtifactDir('proj-res-guard', 'demo', harness.tmpHome);
    const meta = await readMotionVibitMeta(artifactDir);
    expect(meta?.renders ?? []).toEqual([]);
  });

  it.skipIf(!localFfmpeg || !localFfprobe)(
    'transitions job to failed and removes mismatched output file if a rogue worker produces 1920x1080 for a 640x360 job',
    async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-truth-gate-fail-'));
      tempHomes.push(tmpHome);

      const realDriver = createDefaultMotionEngineDriver({ homeDir: tmpHome });
      const daemon = await startDaemon({
        port: 0,
        host: '127.0.0.1',
        homeDir: tmpHome,
        motionEngineDriver: {
          toolchain: {
            async getStatus() {
              return {
                tierAReady: true,
                tierBReady: true,
                state: 'ready',
                toolchainsDir: path.join(tmpHome, 'toolchains', 'motion'),
                ffmpeg: { installed: true, executablePath: localFfmpeg },
                ffprobe: { installed: true, executablePath: localFfprobe },
                headlessBrowser: { installed: true, executablePath: '/mock/chrome' },
                checkedAt: new Date().toISOString(),
              };
            },
            async ensureInstalled() {
              return this.getStatus();
            },
          },
          inspectProject: (opts) => realDriver.inspectProject(opts),
          probeMediaWithFfprobe: (filePath) =>
            realDriver.probeMediaWithFfprobe!(filePath, localFfprobe),
          async renderProject(opts) {
            // Deliberately synthesize a 1920x1080 MP4 when 640x360 was requested (simulating old unscaled Producer bug!)
            await fs.mkdir(path.dirname(opts.outputFilePath), { recursive: true });
            await execFileAsync(localFfmpeg!, [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-f',
              'lavfi',
              '-i',
              'color=c=#111827:s=1920x1080:r=10:d=0.5',
              '-c:v',
              'libx264',
              '-pix_fmt',
              'yuv420p',
              opts.outputFilePath,
            ]);
            const stat = await fs.stat(opts.outputFilePath);
            return {
              outputFilePath: opts.outputFilePath,
              outputBytes: stat.size,
              durationMs: 25,
              renderedFrames: 5,
            };
          },
        },
      });

      try {
        const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
        const headers = {
          'Content-Type': 'application/json',
          'X-Antielement-Token': daemon.info.sessionToken ?? '',
        };
        await fetch(`${baseUrl}/api/projects`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: 'proj-rogue', name: 'Rogue Worker Check' }),
        });

        const prefix = getVideoMotionArtifactApiPrefix('proj-rogue', 'demo');
        const putRes = await fetch(`${baseUrl}${prefix}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ title: 'Vibit Test' }),
        });
        expect(putRes.status).toBe(200);

        const startRes = await fetch(`${baseUrl}${prefix}/renders`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'start',
            format: 'mp4',
            quality: 'draft',
            fps: 10,
            width: 640,
            height: 360,
          }),
        });
        expect(startRes.status).toBe(200);
        const { job: startedJob } = (await startRes.json()) as { job: MotionRenderJob };

        let finalJob: MotionRenderJob | null = null;
        for (let i = 0; i < 60; i += 1) {
          const poll = await fetch(`${baseUrl}${prefix}/renders`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action: 'status', jobId: startedJob.jobId }),
          });
          const body = (await poll.json()) as { job: MotionRenderJob };
          if (body.job.status === 'completed' || body.job.status === 'failed') {
            finalJob = body.job;
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
        }

        expect(finalJob?.status).toBe('failed');
        expect(finalJob?.error).toMatch(/RENDER_DIMENSION_MISMATCH/);
        expect(finalJob?.error).toContain('1920×1080');
        expect(finalJob?.error).toContain('640×360');

        // Confirm no mismatched MP4 file remains in renders/
        const artifactDir = getArtifactDir('proj-rogue', 'demo', tmpHome);
        const rendersFiles = await fs.readdir(path.join(artifactDir, 'renders')).catch(() => []);
        expect(rendersFiles).toEqual([]);
      } finally {
        await daemon.close();
      }
    },
    30_000,
  );

  it.skipIf(!localFfmpeg || !localFfprobe || !localChrome)(
    'executes full Daemon HTTP render for Codex 1920x1080 -> 640x360 @ 10fps MP4 AND downscaled 320x180 webm-alpha verified by real ffprobe & RGBA alpha pixels',
    async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-daemon-live-res-'));
      tempHomes.push(tmpHome);

      const liveDriver = createDefaultMotionEngineDriver({ homeDir: tmpHome });
      const daemon = await startDaemon({
        port: 0,
        host: '127.0.0.1',
        homeDir: tmpHome,
        motionEngineDriver: liveDriver,
      });

      try {
        const baseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
        const headers = {
          'Content-Type': 'application/json',
          'X-Antielement-Token': daemon.info.sessionToken ?? '',
        };
        await fetch(`${baseUrl}/api/projects`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: 'vibit-check', name: 'Vibit Check' }),
        });

        // 1. Create default 1920x1080 6.0s starter project `demo` ("Vibit Test")
        const demoPrefix = getVideoMotionArtifactApiPrefix('vibit-check', 'demo');
        const createDemo = await fetch(`${baseUrl}${demoPrefix}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ title: 'Vibit Test' }),
        });
        expect(createDemo.status).toBe(200);

        // Request exact Codex export: 640x360 @ 10fps draft MP4
        const startMp4 = await fetch(`${baseUrl}${demoPrefix}/renders`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'start',
            format: 'mp4',
            quality: 'draft',
            fps: 10,
            width: 640,
            height: 360,
          }),
        });
        expect(startMp4.status).toBe(200);
        const { job: mp4Started } = (await startMp4.json()) as { job: MotionRenderJob };

        let mp4Job: MotionRenderJob | null = null;
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          const poll = await fetch(`${baseUrl}${demoPrefix}/renders`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action: 'status', jobId: mp4Started.jobId }),
          });
          const body = (await poll.json()) as { job: MotionRenderJob };
          if (body.job.status === 'completed' || body.job.status === 'failed') {
            mp4Job = body.job;
            break;
          }
          await new Promise((r) => setTimeout(r, 200));
        }

        expect(mp4Job?.status, `MP4 render failed: ${mp4Job?.error ?? 'timeout'}`).toBe('completed');
        expect(mp4Job?.width).toBe(640);
        expect(mp4Job?.height).toBe(360);
        expect(mp4Job?.fps).toBe(10);
        expect(mp4Job?.renderedFrames).toBe(60);
        expect(mp4Job?.outputRelPath).toMatch(/^renders\/demo_rev1_draft_[0-9a-f]+\.mp4$/);

        const demoArtifactDir = getArtifactDir('vibit-check', 'demo', tmpHome);
        const mp4AbsPath = path.join(demoArtifactDir, ...mp4Job!.outputRelPath!.split('/'));
        const { stdout: ffprobeDefaultOut } = await execFileAsync(localFfprobe!, [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_type,codec_name,pix_fmt,width,height,r_frame_rate,duration,nb_frames',
          '-of',
          'default=noprint_wrappers=0',
          mp4AbsPath,
        ]);
        console.info(`[P1-5 ffprobe 640x360@10fps MP4]\n${ffprobeDefaultOut.trim()}`);
        const { stdout: ffprobeJsonRaw } = await execFileAsync(localFfprobe!, [
          '-v',
          'error',
          '-show_format',
          '-show_streams',
          '-of',
          'json',
          mp4AbsPath,
        ]);
        const ffprobeOut = JSON.parse(ffprobeJsonRaw) as {
          streams: Array<{
            codec_type: string;
            codec_name: string;
            width: number;
            height: number;
            r_frame_rate: string;
            nb_frames?: string;
            duration?: string;
          }>;
          format: { duration?: string };
        };
        const videoStream = ffprobeOut.streams.find((s) => s.codec_type === 'video')!;
        expect(videoStream.codec_name).toBe('h264');
        expect(videoStream.width).toBe(640);
        expect(videoStream.height).toBe(360);
        expect(videoStream.r_frame_rate).toBe('10/1');
        expect(Number(videoStream.nb_frames)).toBe(60);
        expect(Number(ffprobeOut.format.duration ?? videoStream.duration)).toBeCloseTo(6.0, 1);

        const persistedMeta = await readMotionVibitMeta(demoArtifactDir);
        expect(persistedMeta?.renders[0]?.status).toBe('completed');
        expect(persistedMeta?.renders[0]?.width).toBe(640);
        expect(persistedMeta?.renders[0]?.height).toBe(360);

        // 2. Transparent 640x360 composition exported downscaled at 320x180 webm-alpha via Daemon HTTP API
        const alphaPrefix = getVideoMotionArtifactApiPrefix('vibit-check', 'alpha-overlay');
        const putAlpha = await fetch(`${baseUrl}${alphaPrefix}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            title: 'Alpha Overlay',
            width: 640,
            height: 360,
            fps: 12,
            files: {
              'index.html': `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; width: 640px; height: 360px; background: transparent; overflow: hidden; }
    </style>
  </head>
  <body>
    <div id="root" data-hf-id="root" data-composition-id="root" data-width="640" data-height="360" data-start="0" data-duration="1" style="position:relative;width:640px;height:360px;background:transparent;">
      <div id="center-badge" data-hf-id="center-badge" data-start="0" data-duration="1" data-track-index="0" style="position:absolute;left:200px;top:100px;width:240px;height:160px;background:#ef4444;"></div>
      <script>
        window.__timelines = window.__timelines || {};
        window.__timelines["root"] = { duration: function () { return 1; }, seek: function () {}, pause: function () {} };
      </script>
    </div>
  </body>
</html>`,
            },
          }),
        });
        expect(putAlpha.status).toBe(200);

        const startAlpha = await fetch(`${baseUrl}${alphaPrefix}/renders`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'start',
            format: 'webm-alpha',
            quality: 'standard',
            fps: 12,
            width: 320,
            height: 180,
          }),
        });
        expect(startAlpha.status).toBe(200);
        const { job: alphaStarted } = (await startAlpha.json()) as { job: MotionRenderJob };

        let alphaJob: MotionRenderJob | null = null;
        const alphaDeadline = Date.now() + 60_000;
        while (Date.now() < alphaDeadline) {
          const poll = await fetch(`${baseUrl}${alphaPrefix}/renders`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action: 'status', jobId: alphaStarted.jobId }),
          });
          const body = (await poll.json()) as { job: MotionRenderJob };
          if (body.job.status === 'completed' || body.job.status === 'failed') {
            alphaJob = body.job;
            break;
          }
          await new Promise((r) => setTimeout(r, 200));
        }

        expect(alphaJob?.status, `webm-alpha render failed: ${alphaJob?.error ?? 'timeout'}`).toBe(
          'completed',
        );
        expect(alphaJob?.width).toBe(320);
        expect(alphaJob?.height).toBe(180);

        const alphaDir = getArtifactDir('vibit-check', 'alpha-overlay', tmpHome);
        const webmAbsPath = path.join(alphaDir, ...alphaJob!.outputRelPath!.split('/'));
        const webmProbe = await liveDriver.probeMediaWithFfprobe!(webmAbsPath, localFfprobe);
        expect(webmProbe.width).toBe(320);
        expect(webmProbe.height).toBe(180);

        // Decode raw RGBA frame with `-c:v libvpx-vp9` before `-i` to verify backgroundAlpha === 0 && foregroundAlpha === 255
        const { stdout: rgbaBuf } = await execFileAsync(
          localFfmpeg!,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-c:v',
            'libvpx-vp9',
            '-i',
            webmAbsPath,
            '-frames:v',
            '1',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgba',
            'pipe:1',
          ],
          { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
        );
        expect(rgbaBuf.length).toBe(320 * 180 * 4);
        const alphaAt = (x: number, y: number) => rgbaBuf[(y * 320 + x) * 4 + 3]!;
        const backgroundAlpha = Math.max(
          alphaAt(4, 4),
          alphaAt(315, 4),
          alphaAt(4, 175),
          alphaAt(315, 175),
        );
        const foregroundAlpha = alphaAt(160, 90);
        expect(backgroundAlpha).toBe(0);
        expect(foregroundAlpha).toBe(255);
      } finally {
        await daemon.close();
      }
    },
    90_000,
  );
});
