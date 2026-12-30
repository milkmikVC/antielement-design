import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  getArtifactDir,
  getProjectManifestPath,
  getVideoMotionArtifactApiPrefix,
  type ProjectManifest,
} from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StoreError, writeManifest } from '../store/shared.js';
import { startDaemon } from '../server.js';
import type { MotionEngineDriver } from './engineDriver.js';
import { MotionServiceError } from './errors.js';
import { handleMotionMediaStreamUpload } from './mediaStreamUpload.js';
import { resolveMotionCommentAnchor } from './index.js';
import { buildTwoSceneGsapFixtureFiles } from './testUtils.js';
import {
  executeMotionMediaOperation,
  getMotionArtifactState,
  updateMotionArtifactLocks,
  upsertMotionArtifact,
  type UpsertMotionArtifactInput,
} from './videoMotionService.js';

const WAV_SIZE_BYTES = 52 * 1024 * 1024; // 54,525,952 B (> Codex's 51,840,078 B WAV repro)
const MP4_SIZE_BYTES = 56 * 1024 * 1024; // 58,720,256 B (> 55 MiB MP4 requirement)
const CHUNK_SIZE = 1024 * 1024; // 1 MiB generator chunk

function buildValidWavHeader(totalFileBytes: number): Buffer {
  const pcmBytes = totalFileBytes - 44;
  const header = Buffer.alloc(44);
  const sampleRate = 48_000;
  const channels = 2;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(totalFileBytes - 8, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmBytes, 40);
  return header;
}

function buildValidMp4Prefix(totalFileBytes: number): Buffer {
  // ftyp (24 bytes) + minimal moov (16 bytes) + largesize 64-bit mdat header (16 bytes) = 56 bytes
  const prefix = Buffer.alloc(56);
  // 1. ftyp box (24 bytes)
  prefix.writeUInt32BE(24, 0);
  prefix.write('ftyp', 4, 'ascii');
  prefix.write('isom', 8, 'ascii');
  prefix.writeUInt32BE(0x200, 12);
  prefix.write('isom', 16, 'ascii');
  prefix.write('mp42', 20, 'ascii');
  // 2. minimal moov container box (16 bytes: 8-byte header + 8-byte free atom)
  prefix.writeUInt32BE(16, 24);
  prefix.write('moov', 28, 'ascii');
  prefix.writeUInt32BE(8, 32);
  prefix.write('free', 36, 'ascii');
  // 3. mdat box with 64-bit largesize covering remaining bytes
  const mdatTotalBytes = BigInt(totalFileBytes - 40);
  prefix.writeUInt32BE(1, 40); // size == 1 indicates 64-bit largesize at offset +8
  prefix.write('mdat', 44, 'ascii');
  prefix.writeBigUInt64BE(mdatTotalBytes, 48);
  return prefix;
}

async function generateLargeMediaFixtureOnDisk(params: {
  filePath: string;
  totalBytes: number;
  header: Buffer;
  seedByte: number;
}): Promise<{ sha256Hex: string; sizeBytes: number }> {
  const out = fsSync.createWriteStream(params.filePath, { flags: 'w' });
  const hash = crypto.createHash('sha256');

  const pattern = Buffer.alloc(CHUNK_SIZE);
  for (let i = 0; i < CHUNK_SIZE; i += 2) {
    const sample = Math.round(Math.sin((i + params.seedByte) * 0.017) * 24000);
    pattern.writeInt16LE(sample, i);
  }

  let remaining = params.totalBytes;
  hash.update(params.header);
  out.write(params.header);
  remaining -= params.header.byteLength;

  let blockIndex = 0;
  while (remaining > 0) {
    const take = Math.min(CHUNK_SIZE, remaining);
    pattern[0] = (params.seedByte + blockIndex) & 0xff;
    const slice = take === CHUNK_SIZE ? pattern : pattern.subarray(0, take);
    hash.update(slice);
    if (!out.write(slice)) {
      await new Promise<void>((resolve) => out.once('drain', resolve));
    }
    remaining -= take;
    blockIndex += 1;
  }

  await new Promise<void>((resolve, reject) => {
    out.once('error', reject);
    out.end(() => resolve());
  });

  return { sha256Hex: hash.digest('hex'), sizeBytes: params.totalBytes };
}

async function computeFileSha256AndSize(filePath: string): Promise<{ sha256Hex: string; sizeBytes: number }> {
  const stat = await fs.stat(filePath);
  const hash = crypto.createHash('sha256');
  for await (const chunk of fsSync.createReadStream(filePath, { highWaterMark: 256 * 1024 })) {
    hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return { sha256Hex: hash.digest('hex'), sizeBytes: stat.size };
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.byteLength,
  });
  res.end(payload);
}

describe('P1-4 Daemon Streaming Binary Media Upload (>50 MiB WAV & >55 MiB MP4 without 413)', () => {
  let tmpRoot = '';
  let tmpHome = '';
  let tmpFixtures = '';
  let server: http.Server;
  let baseUrl = '';
  let maxUploadBytesOverride: number | undefined;
  let tierBProbeMock:
    | {
        durationSec: number;
        width?: number;
        height?: number;
        peaks: number[];
      }
    | null = null;
  let activeUploadPromises: Promise<unknown>[] = [];

  const projectId = 'proj-stream';
  const artifactId = 'motion-film';
  const prefix = getVideoMotionArtifactApiPrefix(projectId, artifactId);

  const driver: MotionEngineDriver = {
    toolchain: {
      async getStatus() {
        const ready = tierBProbeMock !== null;
        return {
          tierAReady: true,
          tierBReady: ready,
          state: ready ? 'ready' : 'not-installed',
          toolchainsDir: path.join(tmpHome, 'toolchains'),
          companionFilesVerified: true,
          ffmpeg: ready ? { installed: true, executablePath: '/mock/ffmpeg' } : { installed: false },
          ffprobe: ready
            ? { installed: true, executablePath: '/mock/ffprobe' }
            : { installed: false },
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
    async probeMediaWithFfprobe() {
      if (!tierBProbeMock) throw new Error('ffprobe unavailable');
      return {
        durationSec: tierBProbeMock.durationSec,
        ...(tierBProbeMock.width ? { width: tierBProbeMock.width } : {}),
        ...(tierBProbeMock.height ? { height: tierBProbeMock.height } : {}),
        hasAudio: true,
        hasVideo: Boolean(tierBProbeMock.width),
      };
    },
    async extractAudioWaveformPeaks() {
      if (!tierBProbeMock) throw new Error('ffmpeg unavailable');
      return tierBProbeMock.peaks;
    },
  };

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-stream-upload-test-'));
    tmpHome = path.join(tmpRoot, 'home');
    tmpFixtures = path.join(tmpRoot, 'fixtures');
    await fs.mkdir(tmpHome, { recursive: true });
    await fs.mkdir(tmpFixtures, { recursive: true });
    maxUploadBytesOverride = undefined;
    tierBProbeMock = null;
    activeUploadPromises = [];

    const now = new Date().toISOString();
    const manifest: ProjectManifest = {
      id: projectId,
      name: 'Streaming Media Project',
      createdAt: now,
      updatedAt: now,
      artifacts: [
        {
          id: 'plain-design',
          title: 'Static Design',
          kind: 'design',
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
    await writeManifest(manifest, tmpHome);
    await upsertMotionArtifact({
      projectId,
      artifactId,
      input: {
        title: 'Launch Motion Video',
        files: buildTwoSceneGsapFixtureFiles(),
        author: 'user',
      },
      driver,
      homeDir: tmpHome,
    });

    server = http.createServer((req, res) => {
      const task = (async () => {
        const reqUrl = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1');
        const parts = reqUrl.pathname.split('/').filter(Boolean);
        const isMcpRequest = req.headers['x-antielement-client'] === 'antigravity-mcp';

        try {
          if (
            parts.length === 8 &&
            parts[0] === 'api' &&
            parts[1] === 'projects' &&
            parts[3] === 'artifacts' &&
            parts[5] === 'video-motion' &&
            parts[6] === 'media' &&
            parts[7] === 'upload' &&
            req.method === 'POST'
          ) {
            const outcome = await handleMotionMediaStreamUpload({
              req,
              projectId: decodeURIComponent(parts[2]!),
              artifactId: decodeURIComponent(parts[4]!),
              url: reqUrl,
              isMcpRequest,
              driver,
              homeDir: tmpHome,
              ...(maxUploadBytesOverride !== undefined
                ? { maxUploadBytes: maxUploadBytesOverride }
                : {}),
            });
            sendJson(res, 200, outcome.response);
            return;
          }

          if (
            parts.length === 7 &&
            parts[5] === 'video-motion' &&
            parts[6] === 'media' &&
            req.method === 'POST'
          ) {
            const body = await readJsonBody(req);
            const outcome = await executeMotionMediaOperation({
              projectId: decodeURIComponent(parts[2]!),
              artifactId: decodeURIComponent(parts[4]!),
              body,
              driver,
              homeDir: tmpHome,
            });
            sendJson(res, 200, outcome.response);
            return;
          }

          if (
            parts.length === 7 &&
            parts[5] === 'video-motion' &&
            parts[6] === 'locks' &&
            req.method === 'PUT'
          ) {
            const body = await readJsonBody(req);
            const locks = await updateMotionArtifactLocks({
              projectId: decodeURIComponent(parts[2]!),
              artifactId: decodeURIComponent(parts[4]!),
              input: body,
              homeDir: tmpHome,
            });
            sendJson(res, 200, locks);
            return;
          }

          if (parts.length === 6 && parts[5] === 'video-motion' && req.method === 'GET') {
            const state = await getMotionArtifactState({
              projectId: decodeURIComponent(parts[2]!),
              artifactId: decodeURIComponent(parts[4]!),
              baseUrl,
              includeHtml: true,
              homeDir: tmpHome,
              resolveAnchorFn: resolveMotionCommentAnchor,
            });
            sendJson(res, 200, state);
            return;
          }

          if (parts.length === 6 && parts[5] === 'video-motion' && req.method === 'PUT') {
            const body = (await readJsonBody(req)) as unknown as UpsertMotionArtifactInput;
            const out = await upsertMotionArtifact({
              projectId: decodeURIComponent(parts[2]!),
              artifactId: decodeURIComponent(parts[4]!),
              input: body,
              driver,
              homeDir: tmpHome,
            });
            sendJson(res, 200, out);
            return;
          }

          sendJson(res, 404, { error: 'Not Found' });
        } catch (err) {
          if (err instanceof MotionServiceError) {
            sendJson(res, err.httpStatusCode, {
              error: err.message,
              ...(err.code ? { code: err.code } : {}),
              ...(err.details ?? {}),
            });
            return;
          }
          if (err instanceof StoreError) {
            sendJson(res, err.statusCode, {
              error: err.message,
              ...(err.code ? { code: err.code } : {}),
            });
            return;
          }
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
      })();
      activeUploadPromises.push(task);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await Promise.allSettled(activeUploadPromises);
    await new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  async function streamFileToUploadEndpoint(params: {
    filePath: string;
    fileSize: number;
    contentType: string;
    queryString: string;
    extraHeaders?: Record<string, string>;
  }): Promise<{ status: number; data: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        `${baseUrl}${prefix}/media/upload?${params.queryString}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': params.contentType,
            'Content-Length': String(params.fileSize),
            ...(params.extraHeaders ?? {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              data: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
            });
          });
        },
      );
      req.on('error', reject);
      pipeline(fsSync.createReadStream(params.filePath, { highWaterMark: 64 * 1024 }), req).catch(
        reject,
      );
    });
  }

  it(
    'streams BOTH a real 52 MiB WAV (>51.84 MiB Codex failure) AND a real 56 MiB MP4 to immutable SHA-256 assets with <video muted playsinline> + <audio> tracks',
    async () => {
    const wavFixturePath = path.join(tmpFixtures, 'Studio Voiceover 270s.wav');
    const mp4FixturePath = path.join(tmpFixtures, 'Product Launch 4K.mp4');

    const [wavExpected, mp4Expected] = await Promise.all([
      generateLargeMediaFixtureOnDisk({
        filePath: wavFixturePath,
        totalBytes: WAV_SIZE_BYTES,
        header: buildValidWavHeader(WAV_SIZE_BYTES),
        seedByte: 0x2a,
      }),
      generateLargeMediaFixtureOnDisk({
        filePath: mp4FixturePath,
        totalBytes: MP4_SIZE_BYTES,
        header: buildValidMp4Prefix(MP4_SIZE_BYTES),
        seedByte: 0x73,
      }),
    ]);

    expect(wavExpected.sizeBytes).toBeGreaterThan(51_840_078);
    expect(mp4Expected.sizeBytes).toBeGreaterThan(55 * 1024 * 1024);

    // 1. Stream-upload 52 MiB WAV
    const wavQuery = new URLSearchParams({
      fileName: 'Studio Voiceover 270s.wav',
      mediaKind: 'audio',
      insertTrack: 'true',
      expectedRevision: '1',
    }).toString();
    const wavRes = await streamFileToUploadEndpoint({
      filePath: wavFixturePath,
      fileSize: WAV_SIZE_BYTES,
      contentType: 'audio/wav',
      queryString: wavQuery,
    });

    expect(wavRes.status).toBe(200);
    const wavSha8 = wavExpected.sha256Hex.slice(0, 8);
    const expectedWavRel = `assets/media/studio-voiceover-270s-${wavSha8}.wav`;
    expect(wavRes.data).toMatchObject({
      ok: true,
      assetRelPath: expectedWavRel,
      mediaKind: 'audio',
      sizeBytes: WAV_SIZE_BYTES,
      sha256Short: wavSha8,
      revision: 2,
    });

    const artifactDir = getArtifactDir(projectId, artifactId, tmpHome);
    const persistedWav = await computeFileSha256AndSize(
      path.join(artifactDir, ...expectedWavRel.split('/')),
    );
    expect(persistedWav.sizeBytes).toBe(WAV_SIZE_BYTES);
    expect(persistedWav.sha256Hex).toBe(wavExpected.sha256Hex);

    // 2. Stream-upload 56 MiB MP4 with track insertion + follow-up save_client_probe
    const mp4Query = new URLSearchParams({
      fileName: 'Product Launch 4K.mp4',
      mediaKind: 'video',
      insertTrack: 'true',
      compositionId: 'root',
      expectedRevision: '2',
    }).toString();
    const mp4Res = await streamFileToUploadEndpoint({
      filePath: mp4FixturePath,
      fileSize: MP4_SIZE_BYTES,
      contentType: 'video/mp4',
      queryString: mp4Query,
    });

    expect(mp4Res.status).toBe(200);
    const mp4Sha8 = mp4Expected.sha256Hex.slice(0, 8);
    const expectedMp4Rel = `assets/media/product-launch-4k-${mp4Sha8}.mp4`;
    expect(mp4Res.data).toMatchObject({
      ok: true,
      assetRelPath: expectedMp4Rel,
      mediaKind: 'video',
      sizeBytes: MP4_SIZE_BYTES,
      sha256Short: mp4Sha8,
      revision: 3,
    });
    expect((mp4Res.data.insertedHfIds as string[]).length).toBe(2);

    const persistedMp4 = await computeFileSha256AndSize(
      path.join(artifactDir, ...expectedMp4Rel.split('/')),
    );
    expect(persistedMp4.sizeBytes).toBe(MP4_SIZE_BYTES);
    expect(persistedMp4.sha256Hex).toBe(mp4Expected.sha256Hex);

    // Verify save_client_probe works seamlessly on the stream-uploaded 56 MiB MP4
    const probeSave = await fetch(`${baseUrl}${prefix}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save_client_probe',
        assetRelPath: expectedMp4Rel,
        durationSec: 42.5,
        width: 3840,
        height: 2160,
        peaks: [0.25, 0.7, 0.95, 0.4],
      }),
    });
    expect(probeSave.status).toBe(200);

    // 3. Re-upload identical 52 MiB WAV -> idempotently reuses content-addressed file & discards .tmp
    const dedupRes = await streamFileToUploadEndpoint({
      filePath: wavFixturePath,
      fileSize: WAV_SIZE_BYTES,
      contentType: 'audio/wav',
      queryString: new URLSearchParams({
        fileName: 'Studio Voiceover 270s.wav',
        mediaKind: 'audio',
        insertTrack: 'false',
      }).toString(),
    });
    expect(dedupRes.status).toBe(200);
    expect(dedupRes.data.assetRelPath).toBe(expectedWavRel);

    // Verify index.html contains muted <video playsinline> + <audio> tracks and zero .tmp leftovers
    const indexHtml = await fs.readFile(path.join(artifactDir, 'index.html'), 'utf8');
    expect(indexHtml).toContain(`src="${expectedWavRel}"`);
    expect(indexHtml).toContain(`src="${expectedMp4Rel}"`);
    expect(indexHtml).toMatch(/<video[^>]+muted[^>]+playsinline/);
    expect(indexHtml).toContain('<audio');

    const mediaEntries = await fs.readdir(path.join(artifactDir, 'assets', 'media'));
    expect(mediaEntries.filter((n) => n.endsWith('.tmp') || n.startsWith('.upload-'))).toEqual([]);
  },
  30_000,
  );

  it(
    'cleans up .upload-*.tmp and leaves index.html & motion.vibit.json byte-for-byte untouched on mid-stream connection abort',
    async () => {
    const artifactDir = getArtifactDir(projectId, artifactId, tmpHome);
    const indexAbs = path.join(artifactDir, 'index.html');
    const metaAbs = path.join(artifactDir, 'motion.vibit.json');
    const manifestAbs = getProjectManifestPath(projectId, tmpHome);

    const indexBefore = await fs.readFile(indexAbs, 'utf8');
    const metaBefore = await fs.readFile(metaAbs, 'utf8');
    const manifestBefore = await fs.readFile(manifestAbs, 'utf8');

    const chunk1MiB = Buffer.alloc(CHUNK_SIZE, 0x5a);

    // Case A: Content-Length declared as 56 MiB, client aborts socket after streaming 16 MiB
    await new Promise<void>((resolve) => {
      const query = new URLSearchParams({
        fileName: 'Aborted Capture.mp4',
        mediaKind: 'video',
        insertTrack: 'true',
      }).toString();
      const req = http.request(`${baseUrl}${prefix}/media/upload?${query}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(MP4_SIZE_BYTES),
        },
      });
      req.on('error', () => resolve());
      req.on('close', () => resolve());

      let sentChunks = 0;
      const pushMore = () => {
        while (sentChunks < 16) {
          sentChunks += 1;
          const ok = req.write(chunk1MiB);
          if (sentChunks === 16) {
            setTimeout(() => {
              req.destroy();
            }, 35);
            return;
          }
          if (!ok) {
            req.once('drain', pushMore);
            return;
          }
        }
      };
      pushMore();
    });

    // Case B: Chunked Transfer-Encoding (no Content-Length) aborted mid-flight after 8 MiB
    await new Promise<void>((resolve) => {
      const query = new URLSearchParams({
        fileName: 'Aborted Chunked.wav',
        mediaKind: 'audio',
        insertTrack: 'true',
      }).toString();
      const req = http.request(`${baseUrl}${prefix}/media/upload?${query}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
          'Transfer-Encoding': 'chunked',
        },
      });
      req.on('error', () => resolve());
      req.on('close', () => resolve());

      for (let i = 0; i < 8; i += 1) {
        req.write(chunk1MiB);
      }
      setTimeout(() => {
        req.destroy();
      }, 35);
    });

    await Promise.allSettled(activeUploadPromises);

    const mediaDir = path.join(artifactDir, 'assets', 'media');
    const entriesAfterAbort = await fs.readdir(mediaDir).catch(() => []);
    expect(entriesAfterAbort).toEqual([]);

    expect(await fs.readFile(indexAbs, 'utf8')).toBe(indexBefore);
    expect(await fs.readFile(metaAbs, 'utf8')).toBe(metaBefore);
    expect(await fs.readFile(manifestAbs, 'utf8')).toBe(manifestBefore);
  },
  20_000,
  );

  it(
    'enforces extension/mediaKind validation (400), kind/missing checks (400/404), locks (423), expectedRevision (409), streaming size ceiling (413), and opportunistic Tier B disk probe',
    async () => {
    const smallWav = Buffer.concat([buildValidWavHeader(44 + 2048), Buffer.alloc(2048, 0x11)]);

    // 1. Disallowed extension (.html) -> 400 before streaming
    const badExt = await fetch(
      `${baseUrl}${prefix}/media/upload?fileName=exploit.html&mediaKind=video`,
      { method: 'POST', body: smallWav },
    );
    expect(badExt.status).toBe(400);
    expect(((await badExt.json()) as { code?: string }).code).toBe('UNSUPPORTED_MEDIA_EXTENSION');

    // 2. Mismatched extension & mediaKind (.wav as image) -> 400
    const mismatchKind = await fetch(
      `${baseUrl}${prefix}/media/upload?fileName=clip.wav&mediaKind=image`,
      { method: 'POST', body: smallWav },
    );
    expect(mismatchKind.status).toBe(400);

    // 3. Non-motion artifact ('design') -> 400 UNSUPPORTED_ARTIFACT_KIND; missing artifact -> 404
    const wrongKind = await fetch(
      `${baseUrl}/api/projects/${projectId}/artifacts/plain-design/video-motion/media/upload?fileName=vo.wav&mediaKind=audio`,
      { method: 'POST', body: smallWav },
    );
    expect(wrongKind.status).toBe(400);
    expect(((await wrongKind.json()) as { code?: string }).code).toBe('UNSUPPORTED_ARTIFACT_KIND');

    const missingArt = await fetch(
      `${baseUrl}/api/projects/${projectId}/artifacts/no-such-film/video-motion/media/upload?fileName=vo.wav&mediaKind=audio`,
      { method: 'POST', body: smallWav },
    );
    expect(missingArt.status).toBe(404);

    // 4. expectedRevision mismatch -> 409 VERSION_CONFLICT; MCP missing expectedRevision -> 409 REVISION_REQUIRED
    const revConflict = await fetch(
      `${baseUrl}${prefix}/media/upload?fileName=vo.wav&mediaKind=audio&expectedRevision=99`,
      { method: 'POST', body: smallWav },
    );
    expect(revConflict.status).toBe(409);
    expect(((await revConflict.json()) as { code?: string }).code).toBe('VERSION_CONFLICT');

    const mcpNoRev = await fetch(
      `${baseUrl}${prefix}/media/upload?fileName=vo.wav&mediaKind=audio`,
      {
        method: 'POST',
        headers: { 'X-Antielement-Client': 'antigravity-mcp' },
        body: smallWav,
      },
    );
    expect(mcpNoRev.status).toBe(409);
    expect(((await mcpNoRev.json()) as { code?: string }).code).toBe('REVISION_REQUIRED');

    // 5. Locked artifact -> 423 ARTIFACT_LOCKED
    await fetch(`${baseUrl}${prefix}/locks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artifact: true, compositions: [], elements: [], tracks: [] }),
    });
    const lockedRes = await fetch(
      `${baseUrl}${prefix}/media/upload?fileName=vo.wav&mediaKind=audio`,
      { method: 'POST', body: smallWav },
    );
    expect(lockedRes.status).toBe(423);
    await fetch(`${baseUrl}${prefix}/locks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artifact: false, compositions: [], elements: [], tracks: [] }),
    });

    // 6. Streaming upload exceeding maxUploadBytes -> 413 MEDIA_UPLOAD_TOO_LARGE & zero .tmp leftover
    maxUploadBytesOverride = 512 * 1024; // 512 KiB test ceiling
    const oversizedBuf = Buffer.alloc(1024 * 1024, 0x33); // 1 MiB > 512 KiB
    const res413Header = await new Promise<{ status: number; body: { code?: string } }>(
      (resolve, reject) => {
        let settled = false;
        let gotResponse = false;
        const req = http.request(
          `${baseUrl}${prefix}/media/upload?fileName=huge.mp4&mediaKind=video`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'video/mp4',
              'Content-Length': String(oversizedBuf.byteLength),
            },
          },
          (res) => {
            gotResponse = true;
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              if (settled) return;
              settled = true;
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                code?: string;
              };
              resolve({ status: res.statusCode ?? 0, body: parsed });
            });
          },
        );
        req.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
            setTimeout(() => {
              if (!gotResponse && !settled) {
                settled = true;
                reject(err);
              }
            }, 40);
            return;
          }
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        req.end(oversizedBuf);
      },
    );
    expect(res413Header.status).toBe(413);
    expect(res413Header.body.code).toBe('MEDIA_UPLOAD_TOO_LARGE');

    // Also test chunked stream (no Content-Length) exceeding maxUploadBytes mid-stream
    const chunked413Status = await new Promise<number>((resolve, reject) => {
      let settled = false;
      let gotResponse = false;
      const req = http.request(
        `${baseUrl}${prefix}/media/upload?fileName=huge-chunked.mp4&mediaKind=video`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'video/mp4', 'Transfer-Encoding': 'chunked' },
        },
        (res) => {
          gotResponse = true;
          res.resume();
          res.on('end', () => {
            if (settled) return;
            settled = true;
            resolve(res.statusCode ?? 0);
          });
        },
      );
      req.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
          setTimeout(() => {
            if (!gotResponse && !settled) {
              settled = true;
              reject(err);
            }
          }, 40);
          return;
        }
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      req.write(Buffer.alloc(384 * 1024, 0x44), () => {
        if (!gotResponse && !req.destroyed) {
          req.write(Buffer.alloc(384 * 1024, 0x55));
          req.end();
        }
      });
    });
    expect(chunked413Status).toBe(413);

    const artifactDir = getArtifactDir(projectId, artifactId, tmpHome);
    const mediaFilesAfter413 = await fs
      .readdir(path.join(artifactDir, 'assets', 'media'))
      .catch(() => []);
    expect(mediaFilesAfter413.filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // 7. Opportunistic Tier B disk probe + waveform extraction
    maxUploadBytesOverride = undefined;
    tierBProbeMock = {
      durationSec: 18.75,
      width: 1920,
      height: 1080,
      peaks: [0.2, 0.65, 1.0, 0.45],
    };
    const tierBOk = await fetch(
      `${baseUrl}${prefix}/media/upload?fileName=probed.mp4&mediaKind=video&insertTrack=true`,
      { method: 'POST', body: smallWav },
    );
    expect(tierBOk.status).toBe(200);
    const tierBJson = (await tierBOk.json()) as {
      durationSec?: number;
      width?: number;
      height?: number;
      peaks?: number[];
      waveformRelPath?: string;
    };
    expect(tierBJson).toMatchObject({
      durationSec: 18.75,
      width: 1920,
      height: 1080,
      peaks: [0.2, 0.65, 1.0, 0.45],
    });
    expect(tierBJson.waveformRelPath).toMatch(/^assets\/waveforms\/probed-[0-9a-f]{8}\.peaks\.json$/);
  },
  20_000,
  );

  it('wires POST /api/projects/:projectId/artifacts/:artifactId/video-motion/media/upload through full startDaemon router', async () => {
    const daemon = await startDaemon({
      port: 0,
      homeDir: tmpHome,
      motionEngineDriver: driver,
    });
    try {
      const daemonBaseUrl = `http://${daemon.info.host}:${daemon.info.port}`;
      const wavPayload = Buffer.concat([buildValidWavHeader(4096), Buffer.alloc(4096 - 44, 0x2a)]);
      const res = await fetch(
        `${daemonBaseUrl}${prefix}/media/upload?fileName=live-route.wav&mediaKind=audio&insertTrack=true`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'audio/wav',
            ...(daemon.info.sessionToken ? { 'X-Antielement-Token': daemon.info.sessionToken } : {}),
            'X-Antielement-Mutation-Id': 'mut-live-upload-1',
          },
          body: wavPayload,
        },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        assetRelPath: string;
        sizeBytes: number;
        insertedHfIds: string[];
        revision: number;
      };
      expect(body.ok).toBe(true);
      expect(body.sizeBytes).toBe(4096);
      expect(body.assetRelPath).toMatch(/^assets\/media\/live-route-[0-9a-f]{8}\.wav$/);
      expect(body.insertedHfIds.length).toBeGreaterThan(0);
      expect(body.revision).toBe(2);
    } finally {
      await daemon.close();
    }
  });
});
