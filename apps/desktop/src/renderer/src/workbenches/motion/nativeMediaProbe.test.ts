import crypto from 'node:crypto';
import fsSync, { openAsBlob } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  type ProjectManifest,
} from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoreError, writeManifest } from '../../../../../../../packages/daemon/src/store/shared';
import type { MotionEngineDriver } from '../../../../../../../packages/daemon/src/videoMotion/engineDriver';
import { MotionServiceError } from '../../../../../../../packages/daemon/src/videoMotion/errors';
import { handleMotionMediaStreamUpload } from '../../../../../../../packages/daemon/src/videoMotion/mediaStreamUpload';
import { buildTwoSceneGsapFixtureFiles } from '../../../../../../../packages/daemon/src/videoMotion/testUtils';
import {
  executeMotionMediaOperation,
  upsertMotionArtifact,
} from '../../../../../../../packages/daemon/src/videoMotion/videoMotionService';
import { createMotionApiClient } from './motionApiClient';
import {
  DEFAULT_WAVEFORM_BUCKET_COUNT,
  MAX_INLINE_WEBAUDIO_DECODE_BYTES,
  importMediaWithNativeProbe,
  probeLocalMediaFileInChromium,
} from './nativeMediaProbe';

const LARGE_WAV_BYTES = 52 * 1024 * 1024; // 54,525,952 B (> Codex's 51,840,078 B WAV repro)
const LARGE_MP4_BYTES = 56 * 1024 * 1024; // 58,720,256 B (> 55 MiB MP4 requirement)
const CHUNK_BYTES = 1024 * 1024;

function createWavHeader(totalBytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(totalBytes - 8, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48_000, 24);
  header.writeUInt32LE(48_000 * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(totalBytes - 44, 40);
  return header;
}

function createMp4Prefix(totalBytes: number): Buffer {
  const prefix = Buffer.alloc(56);
  prefix.writeUInt32BE(24, 0);
  prefix.write('ftyp', 4, 'ascii');
  prefix.write('isom', 8, 'ascii');
  prefix.writeUInt32BE(0x200, 12);
  prefix.write('isom', 16, 'ascii');
  prefix.write('mp42', 20, 'ascii');
  prefix.writeUInt32BE(16, 24);
  prefix.write('moov', 28, 'ascii');
  prefix.writeUInt32BE(8, 32);
  prefix.write('free', 36, 'ascii');
  prefix.writeUInt32BE(1, 40);
  prefix.write('mdat', 44, 'ascii');
  prefix.writeBigUInt64BE(BigInt(totalBytes - 40), 48);
  return prefix;
}

async function writeLargeFixtureToDisk(params: {
  filePath: string;
  totalBytes: number;
  header: Buffer;
  seed: number;
}): Promise<{ sha256Hex: string; sizeBytes: number }> {
  const out = fsSync.createWriteStream(params.filePath, { flags: 'w' });
  const hash = crypto.createHash('sha256');
  const chunk = Buffer.alloc(CHUNK_BYTES);
  for (let i = 0; i < CHUNK_BYTES; i += 2) {
    chunk.writeInt16LE(Math.round(Math.sin((i + params.seed) * 0.021) * 20_000), i);
  }

  let remaining = params.totalBytes - params.header.byteLength;
  hash.update(params.header);
  out.write(params.header);

  let idx = 0;
  while (remaining > 0) {
    const take = Math.min(CHUNK_BYTES, remaining);
    chunk[0] = (params.seed + idx) & 0xff;
    const view = take === CHUNK_BYTES ? chunk : chunk.subarray(0, take);
    hash.update(view);
    if (!out.write(view)) {
      await new Promise<void>((resolve) => out.once('drain', resolve));
    }
    remaining -= take;
    idx += 1;
  }

  await new Promise<void>((resolve, reject) => {
    out.once('error', reject);
    out.end(() => resolve());
  });
  return { sha256Hex: hash.digest('hex'), sizeBytes: params.totalBytes };
}

async function sha256OfDiskFile(filePath: string): Promise<{ sha256Hex: string; sizeBytes: number }> {
  const stat = await fs.stat(filePath);
  const hash = crypto.createHash('sha256');
  for await (const chunk of fsSync.createReadStream(filePath, { highWaterMark: 256 * 1024 })) {
    hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return { sha256Hex: hash.digest('hex'), sizeBytes: stat.size };
}

/**
 * Installs a lightweight Chromium offscreen `<video>`/`<audio>` + `URL.createObjectURL` +
 * `OfflineAudioContext` harness in Node so `probeLocalMediaFileInChromium` runs end-to-end
 * without `probeOverride`.
 */
function installMockChromiumMediaDom(metaByObjectUrl: Map<string, { duration: number; width?: number; height?: number }>) {
  const originalDocument = globalThis.document;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const g = globalThis as Record<string, unknown>;
  const originalOfflineCtx = g.OfflineAudioContext;

  const revokedUrls: string[] = [];
  let urlSeq = 0;

  URL.createObjectURL = ((blob: Blob) => {
    urlSeq += 1;
    const isWav = blob.type.includes('audio') || (blob as File).name?.endsWith('.wav');
    const u = `blob:vibit-test/${urlSeq}`;
    metaByObjectUrl.set(
      u,
      isWav
        ? { duration: 286.601 }
        : { duration: 64.25, width: 1920, height: 1080 },
    );
    return u;
  }) as typeof URL.createObjectURL;

  URL.revokeObjectURL = ((u: string) => {
    revokedUrls.push(u);
  }) as typeof URL.revokeObjectURL;

  g.document = {
    createElement(tag: string) {
      const listeners = new Map<string, (() => void)[]>();
      const el = {
        tagName: tag.toUpperCase(),
        preload: '',
        muted: false,
        playsInline: false,
        duration: 0,
        videoWidth: 0,
        videoHeight: 0,
        error: null as { message: string } | null,
        addEventListener(evt: string, fn: () => void) {
          const list = listeners.get(evt) ?? [];
          list.push(fn);
          listeners.set(evt, list);
        },
        removeAttribute() {},
        load() {},
        set src(val: string) {
          queueMicrotask(() => {
            const meta = metaByObjectUrl.get(val);
            if (!meta) {
              el.error = { message: 'Unsupported test media' };
              for (const fn of listeners.get('error') ?? []) fn();
              return;
            }
            el.duration = meta.duration;
            el.videoWidth = meta.width ?? 0;
            el.videoHeight = meta.height ?? 0;
            for (const fn of listeners.get('loadedmetadata') ?? []) fn();
          });
        },
      };
      return el;
    },
  };

  g.OfflineAudioContext = class MockOfflineAudioContext {
    async decodeAudioData(buf: ArrayBuffer) {
      const samples = new Float32Array(2400);
      const byteView = new Uint8Array(buf);
      for (let i = 0; i < samples.length; i += 1) {
        const b = byteView[44 + (i % Math.max(1, byteView.length - 44))] ?? 64;
        samples[i] = ((b - 128) / 128) * (i < 1200 ? 0.5 : 1.0);
      }
      return {
        numberOfChannels: 1,
        getChannelData: () => samples,
      };
    }
  };

  return {
    revokedUrls,
    restore() {
      if (originalDocument === undefined) {
        delete g.document;
      } else {
        g.document = originalDocument;
      }
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      if (originalOfflineCtx === undefined) {
        delete g.OfflineAudioContext;
      } else {
        g.OfflineAudioContext = originalOfflineCtx;
      }
    },
  };
}

describe('P1-4 Desktop Streaming Media Import (>50 MiB WAV & >55 MiB MP4), 32 MiB WebAudio Gate & Preview Token Support', () => {
  let tmpRoot = '';
  let tmpHome = '';
  let tmpFixtures = '';
  let server: http.Server;
  let baseUrl = '';
  let daemonFfmpegPeaks: number[] | null = null;
  let abortMidStreamOnServer = false;
  let domHarness: ReturnType<typeof installMockChromiumMediaDom>;

  const sessionToken = 'desktop-session-tok-991';
  const projectId = 'proj-desktop-media';
  const artifactId = 'demo-film';
  const prefix = getVideoMotionArtifactApiPrefix(projectId, artifactId);

  const driver: MotionEngineDriver = {
    toolchain: {
      async getStatus() {
        const ready = daemonFfmpegPeaks !== null;
        return {
          tierAReady: true,
          tierBReady: ready,
          state: ready ? 'ready' : 'not-installed',
          toolchainsDir: path.join(tmpHome, 'toolchains'),
          companionFilesVerified: true,
          ffmpeg: ready ? { installed: true, executablePath: '/mock/ffmpeg' } : { installed: false },
          ffprobe: { installed: false },
          headlessBrowser: { installed: false },
          checkedAt: new Date().toISOString(),
        };
      },
      async ensureInstalled() {
        return this.getStatus();
      },
    },
    async inspectProject() {
      return {
        ok: true,
        revision: 1,
        issues: [],
        editabilitySummary: { directCount: 0, splittableCount: 0, scriptBoundCount: 0 },
      };
    },
    async renderProject(opts) {
      return {
        outputFilePath: opts.outputFilePath,
        outputBytes: 0,
        durationMs: 1,
        renderedFrames: 1,
      };
    },
    async extractAudioWaveformPeaks() {
      if (!daemonFfmpegPeaks) throw new Error('ffmpeg not installed');
      return daemonFfmpegPeaks;
    },
  };

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-desktop-probe-test-'));
    tmpHome = path.join(tmpRoot, 'home');
    tmpFixtures = path.join(tmpRoot, 'fixtures');
    await fs.mkdir(tmpHome, { recursive: true });
    await fs.mkdir(tmpFixtures, { recursive: true });
    daemonFfmpegPeaks = null;
    abortMidStreamOnServer = false;
    domHarness = installMockChromiumMediaDom(new Map());

    const now = new Date().toISOString();
    const manifest: ProjectManifest = {
      id: projectId,
      name: 'Desktop Streaming Test',
      createdAt: now,
      updatedAt: now,
      artifacts: [],
    };
    await writeManifest(manifest, tmpHome);
    await upsertMotionArtifact({
      projectId,
      artifactId,
      input: {
        title: 'Desktop Motion Film',
        files: buildTwoSceneGsapFixtureFiles(),
        author: 'user',
      },
      driver,
      homeDir: tmpHome,
    });

    server = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1');
      if (req.headers['x-antielement-token'] !== sessionToken) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing or invalid session token' }));
        return;
      }

      try {
        if (reqUrl.pathname === `${prefix}/media/upload` && req.method === 'POST') {
          if (abortMidStreamOnServer) {
            let seen = 0;
            for await (const chunk of req) {
              seen += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.from(chunk).byteLength;
              if (seen > 2 * 1024 * 1024) {
                req.socket.destroy();
                return;
              }
            }
          }
          const outcome = await handleMotionMediaStreamUpload({
            req,
            projectId,
            artifactId,
            url: reqUrl,
            isMcpRequest: false,
            driver,
            homeDir: tmpHome,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(outcome.response));
          return;
        }

        if (reqUrl.pathname === `${prefix}/media` && req.method === 'POST') {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          const outcome = await executeMotionMediaOperation({
            projectId,
            artifactId,
            body,
            driver,
            homeDir: tmpHome,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(outcome.response));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not Found' }));
      } catch (err) {
        const status =
          err instanceof MotionServiceError
            ? err.httpStatusCode
            : err instanceof StoreError
              ? err.statusCode
              : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
            ...(err instanceof StoreError && err.code ? { code: err.code } : {}),
          }),
        );
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    domHarness.restore();
    await new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it(
    'stream-uploads BOTH a real 52 MiB WAV and a real 56 MiB MP4 via createMotionApiClient + importMediaWithNativeProbe with 0 MiB arrayBuffer copy',
    async () => {
    const wavPath = path.join(tmpFixtures, 'narration-52mb.wav');
    const mp4Path = path.join(tmpFixtures, 'footage-56mb.mp4');

    const [wavExpected, mp4Expected] = await Promise.all([
      writeLargeFixtureToDisk({
        filePath: wavPath,
        totalBytes: LARGE_WAV_BYTES,
        header: createWavHeader(LARGE_WAV_BYTES),
        seed: 0x19,
      }),
      writeLargeFixtureToDisk({
        filePath: mp4Path,
        totalBytes: LARGE_MP4_BYTES,
        header: createMp4Prefix(LARGE_MP4_BYTES),
        seed: 0x62,
      }),
    ]);

    const recordedMutations: string[] = [];
    const apiClient = createMotionApiClient({
      baseUrl,
      sessionToken,
      projectId,
      artifactId,
      onMutationId: (id) => recordedMutations.push(id),
    });

    // 1. 52 MiB WAV (Zero-FFmpeg Tier A mode): disk-backed File, arrayBuffer() MUST NOT be called!
    const wavDiskBlob = await openAsBlob(wavPath, { type: 'audio/wav' });
    const wavFile = new File([wavDiskBlob], 'Narration Master.wav', { type: 'audio/wav' });
    expect(wavFile.size).toBe(LARGE_WAV_BYTES);
    expect(wavFile.size).toBeGreaterThan(MAX_INLINE_WEBAUDIO_DECODE_BYTES);
    const wavArrayBufferSpy = vi.spyOn(wavFile, 'arrayBuffer');

    const wavOutcome = await importMediaWithNativeProbe({
      file: wavFile,
      apiClient,
      insertToComposition: true,
    });

    expect(wavArrayBufferSpy).not.toHaveBeenCalled();
    expect(wavOutcome.savedClientProbe).toBe(true);
    expect(wavOutcome.mediaKind).toBe('audio');
    expect(wavOutcome.probe.supportedByChromium).toBe(true);
    expect(wavOutcome.probe.skippedInlineWaveformDecode).toBe(true);
    expect(wavOutcome.probe.durationSec).toBe(286.601);
    expect(wavOutcome.probe.peaks).toHaveLength(DEFAULT_WAVEFORM_BUCKET_COUNT);

    const wavSha8 = wavExpected.sha256Hex.slice(0, 8);
    expect(wavOutcome.assetRelPath).toBe(`assets/media/narration-master-${wavSha8}.wav`);

    const artifactDir = getArtifactDir(projectId, artifactId, tmpHome);
    const wavOnDisk = await sha256OfDiskFile(
      path.join(artifactDir, ...wavOutcome.assetRelPath.split('/')),
    );
    expect(wavOnDisk.sizeBytes).toBe(LARGE_WAV_BYTES);
    expect(wavOnDisk.sha256Hex).toBe(wavExpected.sha256Hex);

    // 2. 56 MiB MP4 (with Daemon opportunistic disk ffmpeg peaks returned):
    // arrayBuffer() still MUST NOT be called, and Daemon's disk peaks are adopted!
    daemonFfmpegPeaks = [0.15, 0.55, 0.92, 0.78, 0.31];
    const mp4DiskBlob = await openAsBlob(mp4Path, { type: 'video/mp4' });
    const mp4File = new File([mp4DiskBlob], 'Hero Footage 4K.mp4', { type: 'video/mp4' });
    expect(mp4File.size).toBe(LARGE_MP4_BYTES);
    const mp4ArrayBufferSpy = vi.spyOn(mp4File, 'arrayBuffer');

    const mp4Outcome = await importMediaWithNativeProbe({
      file: mp4File,
      apiClient,
      insertToComposition: true,
    });

    expect(mp4ArrayBufferSpy).not.toHaveBeenCalled();
    expect(mp4Outcome.savedClientProbe).toBe(true);
    expect(mp4Outcome.mediaKind).toBe('video');
    expect(mp4Outcome.probe).toMatchObject({
      supportedByChromium: true,
      durationSec: 64.25,
      width: 1920,
      height: 1080,
      peaks: [0.15, 0.55, 0.92, 0.78, 0.31],
      skippedInlineWaveformDecode: true,
    });

    const mp4Sha8 = mp4Expected.sha256Hex.slice(0, 8);
    expect(mp4Outcome.assetRelPath).toBe(`assets/media/hero-footage-4k-${mp4Sha8}.mp4`);

    const mp4OnDisk = await sha256OfDiskFile(
      path.join(artifactDir, ...mp4Outcome.assetRelPath.split('/')),
    );
    expect(mp4OnDisk.sizeBytes).toBe(LARGE_MP4_BYTES);
    expect(mp4OnDisk.sha256Hex).toBe(mp4Expected.sha256Hex);

    // Verify waveforms JSON + muted <video playsinline> + <audio> tracks persisted cleanly
    const mp4WaveformJson = JSON.parse(
      await fs.readFile(
        path.join(artifactDir, 'assets', 'waveforms', `hero-footage-4k-${mp4Sha8}.peaks.json`),
        'utf8',
      ),
    ) as { durationSec: number; width: number; height: number; peaks: number[] };
    expect(mp4WaveformJson).toMatchObject({
      durationSec: 64.25,
      width: 1920,
      height: 1080,
      peaks: [0.15, 0.55, 0.92, 0.78, 0.31],
    });

    const rootHtml = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    expect(rootHtml).toContain(`src="${wavOutcome.assetRelPath}"`);
    expect(rootHtml).toContain(`src="${mp4Outcome.assetRelPath}"`);
    expect(rootHtml).toMatch(/<video[^>]+muted[^>]+playsinline/);
    expect(rootHtml).toContain('<audio');
    expect(domHarness.revokedUrls).toHaveLength(2);
    expect(recordedMutations.length).toBeGreaterThanOrEqual(4);
  },
  30_000,
  );

  it(
    'decodes inline WebAudio waveform peaks for <= 32 MiB files and leaves zero partial state on upload failure',
    async () => {
    // 1. Small <= 32 MiB file calls file.arrayBuffer() + WebAudio decode
    const smallBytes = Buffer.concat([createWavHeader(44 + 8192), Buffer.alloc(8192, 0xc4)]);
    const smallFile = new File([smallBytes], 'sting.wav', { type: 'audio/wav' });
    const smallSpy = vi.spyOn(smallFile, 'arrayBuffer');

    const smallProbe = await probeLocalMediaFileInChromium(smallFile);
    expect(smallSpy).toHaveBeenCalledTimes(1);
    expect(smallProbe.supportedByChromium).toBe(true);
    expect(smallProbe.skippedInlineWaveformDecode).toBe(false);
    expect(smallProbe.peaks).toHaveLength(DEFAULT_WAVEFORM_BUCKET_COUNT);
    expect(Math.max(...smallProbe.peaks)).toBe(1);

    // 2. Mid-stream network disconnect during upload leaves index.html & motion.vibit.json untouched
    const artifactDir = getArtifactDir(projectId, artifactId, tmpHome);
    const htmlBefore = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    const metaBefore = await fs.readFile(path.join(artifactDir, 'motion.vibit.json'), 'utf8');

    const midFilePath = path.join(tmpFixtures, 'disconnect-8mb.mp4');
    await writeLargeFixtureToDisk({
      filePath: midFilePath,
      totalBytes: 8 * 1024 * 1024,
      header: createMp4Prefix(8 * 1024 * 1024),
      seed: 0x3f,
    });
    const midBlob = await openAsBlob(midFilePath, { type: 'video/mp4' });
    const midFile = new File([midBlob], 'disconnect.mp4', { type: 'video/mp4' });

    abortMidStreamOnServer = true;
    const apiClient = createMotionApiClient({
      baseUrl,
      sessionToken,
      projectId,
      artifactId,
    });

    await expect(
      importMediaWithNativeProbe({ file: midFile, apiClient, insertToComposition: true }),
    ).rejects.toThrow();

    await new Promise((r) => setTimeout(r, 40));
    const mediaEntries = await fs
      .readdir(path.join(artifactDir, 'assets', 'media'))
      .catch(() => []);
    expect(mediaEntries).toEqual([]);
    expect(await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8')).toBe(htmlBefore);
    expect(await fs.readFile(path.join(artifactDir, 'motion.vibit.json'), 'utf8')).toBe(
      metaBefore,
    );
  },
  20_000,
  );

  it('caches and rotates previewToken & previewBaseUrl across getMotionState / putMotionArtifact / patchMotionComposition and always sends X-Antielement-Token on fetchPreviewJson', async () => {
    const seenRequests: { url: string; tokenHeader: string | null }[] = [];
    let mode: 'signed-base' | 'token-only' | 'rotated' = 'signed-base';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenRequests.push({ url, tokenHeader: headers.get('X-Antielement-Token') });

      if (url.includes('?includeHtml=true') && (!init?.method || init.method === 'GET')) {
        if (mode === 'signed-base') {
          return new Response(
            JSON.stringify({
              revision: 1,
              previewToken: 'ptok_v1',
              previewBaseUrl: `http://127.0.0.1:29315${prefix}/preview-s/ptok_v1/`,
              files: ['index.html'],
              outline: [],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            revision: 2,
            previewToken: 'ptok_query_only',
            files: ['index.html'],
            outline: [],
          }),
          { status: 200 },
        );
      }

      if (init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            revision: 3,
            previewToken: 'ptok_put_v3',
            previewBaseUrl: `${prefix}/preview-s/ptok_put_v3`,
            files: ['index.html'],
            outline: [],
          }),
          { status: 200 },
        );
      }

      if (init?.method === 'PATCH') {
        mode = 'rotated';
        return new Response(
          JSON.stringify({
            revision: 4,
            previewToken: 'ptok_patch_v4',
            previewBaseUrl: `http://127.0.0.1:29315${prefix}/preview-s/ptok_patch_v4/`,
          }),
          { status: 200 },
        );
      }

      if (url.includes('/waveforms/vo.peaks.json')) {
        return new Response(JSON.stringify({ peaks: [0.3, 0.9] }), { status: 200 });
      }

      return new Response(JSON.stringify({}), { status: 200 });
    });

    const client = createMotionApiClient({
      baseUrl: 'http://127.0.0.1:29315',
      sessionToken: 'sess-secret-42',
      projectId,
      artifactId,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // Before first state fetch: default /preview/ base
    expect(client.getPreviewBaseUrl()).toBe(`http://127.0.0.1:29315${prefix}/preview/`);
    expect(client.getPreviewAssetUrl('renders/demo out.mp4')).toBe(
      `http://127.0.0.1:29315${prefix}/preview/renders/demo%20out.mp4`,
    );

    // 1. getMotionState caches signed /preview-s/ptok_v1/
    const state1 = await client.getMotionState();
    expect(state1.previewToken).toBe('ptok_v1');
    expect(state1.previewBaseUrl).toBe(`http://127.0.0.1:29315${prefix}/preview-s/ptok_v1/`);
    expect(client.getPreviewBaseUrl()).toBe(`http://127.0.0.1:29315${prefix}/preview-s/ptok_v1/`);
    expect(client.getPreviewAssetUrl('renders/demo out.mp4')).toBe(
      `http://127.0.0.1:29315${prefix}/preview-s/ptok_v1/renders/demo%20out.mp4`,
    );

    // fetchPreviewJson uses signed previewBaseUrl AND always sends X-Antielement-Token
    const wf = await client.fetchPreviewJson<{ peaks: number[] }>(
      'assets/waveforms/vo.peaks.json',
    );
    expect(wf).toEqual({ peaks: [0.3, 0.9] });
    expect(seenRequests.at(-1)).toEqual({
      url: `http://127.0.0.1:29315${prefix}/preview-s/ptok_v1/assets/waveforms/vo.peaks.json`,
      tokenHeader: 'sess-secret-42',
    });

    // 2. putMotionArtifact normalizes relative previewBaseUrl & trailing slash
    await client.putMotionArtifact({ files: { 'index.html': '<!doctype html>' } });
    expect(client.getPreviewBaseUrl()).toBe(
      `http://127.0.0.1:29315${prefix}/preview-s/ptok_put_v3/`,
    );

    // 3. patchMotionComposition rotates cached previewBaseUrl & previewToken
    await client.patchMotionComposition({
      patches: [{ op: 'set-text', compositionId: 'root', hfId: 'title', text: 'Updated' }],
      expectedRevision: 3,
    });
    expect(client.getPreviewAssetUrl('renders/final.mp4')).toBe(
      `http://127.0.0.1:29315${prefix}/preview-s/ptok_patch_v4/renders/final.mp4`,
    );

    // 4. Separate client receiving previewToken without previewBaseUrl appends ?token=...
    const tokenOnlyClient = createMotionApiClient({
      baseUrl: 'http://127.0.0.1:29315',
      sessionToken: 'sess-secret-42',
      projectId,
      artifactId,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            revision: 1,
            previewToken: 'ptok_q_77',
            files: ['index.html'],
            outline: [],
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    await tokenOnlyClient.getMotionState();
    expect(tokenOnlyClient.getPreviewAssetUrl('renders/clip.mp4')).toBe(
      `http://127.0.0.1:29315${prefix}/preview/renders/clip.mp4?token=ptok_q_77`,
    );
  });
});
