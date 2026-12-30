import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getArtifactArchivePath,
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  type MotionRenderJob,
} from '@antielement/shared';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MotionStreamArchiveService } from './streamArchiveService.js';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

function buildZipWithCustomEntry(params: {
  fileName: string;
  content: Buffer;
  unixMode?: number;
}): Buffer {
  const baseZip = Buffer.from(
    zipSync({
      [params.fileName]: new Uint8Array(params.content),
    }),
  );
  if (params.unixMode !== undefined) {
    // Patch Central Directory externalAttributes (offset 38 in 0x02014b50 record) and versionMadeBy os=3 (Unix)
    for (let i = 0; i <= baseZip.length - 46; i += 1) {
      if (baseZip.readUInt32LE(i) === 0x02014b50) {
        baseZip.writeUInt16LE((3 << 8) | 20, i + 4);
        baseZip.writeUInt32LE((params.unixMode << 16) >>> 0, i + 38);
        break;
      }
    }
  }
  return baseZip;
}

async function computeFileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fsSync.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

describe('Gate 4 — >260 MiB / >2,100-File Low-Memory Streaming Archive, Duplicate Exclusions & Active Render Lifecycle Coordination', () => {
  let harness: MotionTestHarness;

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-archive',
      name: 'Streaming Archive Project',
    });
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-target',
      name: 'Move Target Project',
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it(
    'streams >260 MiB AND >2,100 files through archive/unarchive with bounded heap memory while excluding .render-snapshots, *.tmp & waveforms',
    async () => {
      const prefix = getVideoMotionArtifactApiPrefix('proj-archive', 'large-film');
      await apiJson(harness, 'PUT', prefix, {
        title: 'Large Film (>260 MiB & >2,100 files)',
        files: buildTwoSceneGsapFixtureFiles(),
      });

      const artifactDir = getArtifactDir('proj-archive', 'large-film', harness.tmpHome);
      const mediaDir = path.join(artifactDir, 'assets', 'media');
      await fs.mkdir(mediaDir, { recursive: true });

      // 1. Write a 264 MiB media file in streaming 4 MiB chunks (exceeds legacy 256 MiB MAX_ARCHIVE_BYTES!)
      const largeMediaPath = path.join(mediaDir, 'raw-capture-9a8b7c6d.mp4');
      const fourMiBChunk = Buffer.alloc(4 * 1024 * 1024, 0x5a);
      // Sprinkle fake ZIP data-descriptor signature bytes inside the video payload to verify Central-Dir streaming extractor never truncates!
      fourMiBChunk.writeUInt32LE(0x08074b50, 128);
      const outStream = fsSync.createWriteStream(largeMediaPath);
      for (let i = 0; i < 66; i += 1) {
        fourMiBChunk.writeUInt32LE(i, 0);
        if (!outStream.write(fourMiBChunk)) {
          await new Promise<void>((r) => outStream.once('drain', r));
        }
      }
      await new Promise<void>((resolve, reject) => {
        outStream.once('error', reject);
        outStream.end(() => resolve());
      });
      const expectedMediaSha = await computeFileSha256(largeMediaPath);

      // 2. Write 2,110 small frame/asset files (exceeds legacy 2,000 MAX_ARCHIVE_FILES!)
      const framesDir = path.join(artifactDir, 'assets', 'frames');
      await fs.mkdir(framesDir, { recursive: true });
      for (let idx = 0; idx < 2110; idx += 1) {
        await fs.writeFile(
          path.join(framesDir, `frame-${String(idx).padStart(4, '0')}.svg`),
          `<svg data-idx="${idx}"/>`,
          'utf8',
        );
      }

      // 3. Seed files that MUST be excluded on archive (.render-snapshots/, *.tmp, assets/waveforms/)
      await fs.mkdir(path.join(artifactDir, '.render-snapshots', 'rnd_stale'), { recursive: true });
      await fs.writeFile(
        path.join(artifactDir, '.render-snapshots', 'rnd_stale', 'index.html'),
        'ephemeral',
      );
      await fs.writeFile(path.join(artifactDir, 'scratch.tmp'), 'temp');
      await fs.mkdir(path.join(artifactDir, 'assets', 'waveforms'), { recursive: true });
      await fs.writeFile(
        path.join(artifactDir, 'assets', 'waveforms', 'raw.peaks.json'),
        '{"peaks":[0.5]}',
      );

      if (global.gc) global.gc();
      const heapBefore = process.memoryUsage().heapUsed;

      // Archive via HTTP endpoint
      const archRes = await apiJson<{
        originalBytes: number;
        compressedBytes: number;
      }>(harness, 'POST', '/api/projects/proj-archive/artifacts/large-film/archive', {});
      expect(archRes.status).toBe(200);
      expect(archRes.data.originalBytes).toBeGreaterThan(264 * 1024 * 1024);

      const heapMid = process.memoryUsage().heapUsed;
      expect(heapMid - heapBefore).toBeLessThan(120 * 1024 * 1024);

      // Verify archive exists and active directory was removed
      const archivePath = getArtifactArchivePath('proj-archive', 'large-film', harness.tmpHome);
      expect(fsSync.existsSync(archivePath)).toBe(true);
      expect(fsSync.existsSync(artifactDir)).toBe(false);

      // Unarchive via HTTP endpoint
      const unarchRes = await apiJson(
        harness,
        'POST',
        '/api/projects/proj-archive/artifacts/large-film/unarchive',
        {},
      );
      expect(unarchRes.status).toBe(200);

      const heapAfter = process.memoryUsage().heapUsed;
      expect(heapAfter - heapBefore).toBeLessThan(120 * 1024 * 1024);

      // Verify 1:1 SHA-256 integrity on 264 MiB media file + 2,110th SVG file, and exclusions
      expect(await computeFileSha256(largeMediaPath)).toBe(expectedMediaSha);
      expect(
        await fs.readFile(path.join(framesDir, 'frame-2109.svg'), 'utf8'),
      ).toBe('<svg data-idx="2109"/>');
      expect(fsSync.existsSync(path.join(artifactDir, '.render-snapshots'))).toBe(false);
      expect(fsSync.existsSync(path.join(artifactDir, 'scratch.tmp'))).toBe(false);
      expect(
        fsSync.existsSync(path.join(artifactDir, 'assets', 'waveforms', 'raw.peaks.json')),
      ).toBe(false);
    },
    30_000,
  );

  it('rejects Zip-Slip traversal and Unix symbolic link entries during streaming restore', async () => {
    const tmpZipSlip = path.join(harness.tmpHome, 'zipslip.zip');
    await fs.writeFile(
      tmpZipSlip,
      buildZipWithCustomEntry({
        fileName: '../../escaped.txt',
        content: Buffer.from('evil'),
      }),
    );
    await expect(
      MotionStreamArchiveService.restoreZipToDirectory(
        tmpZipSlip,
        path.join(harness.tmpHome, 'restore-slip'),
        harness.tmpHome,
      ),
    ).rejects.toThrow(/Unsafe file path/i);

    const tmpSymlinkZip = path.join(harness.tmpHome, 'symlink.zip');
    await fs.writeFile(
      tmpSymlinkZip,
      buildZipWithCustomEntry({
        fileName: 'assets/passwd-link',
        content: Buffer.from('/etc/passwd'),
        unixMode: 0o120777, // S_IFLNK
      }),
    );
    await expect(
      MotionStreamArchiveService.restoreZipToDirectory(
        tmpSymlinkZip,
        path.join(harness.tmpHome, 'restore-symlink'),
        harness.tmpHome,
      ),
    ).rejects.toThrow(/symbolic link/i);
  });

  it('excludes renders/, releases/, comments.json, and .render-snapshots/ on duplicate_artifact', async () => {
    harness.setTierBReady(true);
    const prefix = getVideoMotionArtifactApiPrefix('proj-archive', 'source-film');
    await apiJson(harness, 'PUT', prefix, {
      title: 'Source Film',
      files: buildTwoSceneGsapFixtureFiles(),
    });
    await apiJson(
      harness,
      'POST',
      '/api/projects/proj-archive/artifacts/source-film/comments',
      {
        body: 'Keep only on source',
        anchor: { kind: 'motion', xRatio: 0.5, yRatio: 0.5 },
      },
    );
    const startRender = await apiJson<{ job: MotionRenderJob }>(
      harness,
      'POST',
      `${prefix}/renders`,
      {
        action: 'start',
        format: 'mp4',
        pinReleaseOnComplete: true,
        releaseLabel: 'v1',
      },
    );
    expect(startRender.status).toBe(200);
    // Wait for fast mock render to finish
    for (let i = 0; i < 30; i += 1) {
      const st = await apiJson<{ job: MotionRenderJob }>(
        harness,
        'POST',
        `${prefix}/renders`,
        { action: 'status', jobId: startRender.data.job.jobId },
      );
      if (st.data.job.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 20));
    }

    const dupRes = await apiJson<{ meta: { id: string } }>(
      harness,
      'POST',
      '/api/projects/proj-archive/artifacts/source-film/duplicate',
      { targetArtifactId: 'copied-film' },
    );
    expect(dupRes.status).toBe(200);

    const copiedDir = getArtifactDir('proj-archive', 'copied-film', harness.tmpHome);
    expect(fsSync.existsSync(path.join(copiedDir, 'index.html'))).toBe(true);
    expect(fsSync.existsSync(path.join(copiedDir, 'renders'))).toBe(false);
    expect(fsSync.existsSync(path.join(copiedDir, 'releases'))).toBe(false);
    expect(fsSync.existsSync(path.join(copiedDir, 'comments.json'))).toBe(false);
    expect(fsSync.existsSync(path.join(copiedDir, '.render-snapshots'))).toBe(false);
  });

  it('returns 409 RENDER_IN_PROGRESS on archive/move during active render and cancels + awaits cleanup on delete_artifact', async () => {
    harness.setTierBReady(true);
    const prefix = getVideoMotionArtifactApiPrefix('proj-archive', 'active-render-film');
    await apiJson(harness, 'PUT', prefix, {
      title: 'Active Render Film',
      files: buildTwoSceneGsapFixtureFiles(),
    });

    let renderAborted = false;
    let notifyStarted!: () => void;
    const renderStarted = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });

    harness.setRenderImpl(async (opts) => {
      notifyStarted();
      await new Promise<void>((_, reject) => {
        opts.signal?.addEventListener('abort', () => {
          renderAborted = true;
          reject(new Error('Aborted by deleteArtifact'));
        });
      });
      throw new Error('Unreachable');
    });

    const startRes = await apiJson<{ job: MotionRenderJob }>(
      harness,
      'POST',
      `${prefix}/renders`,
      { action: 'start', format: 'mp4' },
    );
    expect(startRes.status).toBe(200);
    await renderStarted;

    // 1. Archive during active render -> 409 RENDER_IN_PROGRESS
    const archDuringRender = await apiJson<{ code: string }>(
      harness,
      'POST',
      '/api/projects/proj-archive/artifacts/active-render-film/archive',
      {},
    );
    expect(archDuringRender.status).toBe(409);
    expect(archDuringRender.data.code).toBe('RENDER_IN_PROGRESS');

    // 2. Move during active render -> 409 RENDER_IN_PROGRESS
    const moveDuringRender = await apiJson<{ code: string }>(
      harness,
      'POST',
      '/api/projects/proj-archive/artifacts/active-render-film/move',
      { targetProjectId: 'proj-target' },
    );
    expect(moveDuringRender.status).toBe(409);
    expect(moveDuringRender.data.code).toBe('RENDER_IN_PROGRESS');

    // 3. Delete during active render -> cancels active render, awaits cleanup, removes directory cleanly!
    const delRes = await apiJson<{ deleted: boolean }>(
      harness,
      'DELETE',
      '/api/projects/proj-archive/artifacts/active-render-film',
    );
    expect(delRes.status).toBe(200);
    expect(delRes.data.deleted).toBe(true);
    expect(renderAborted).toBe(true);

    const artifactDir = getArtifactDir('proj-archive', 'active-render-film', harness.tmpHome);
    expect(fsSync.existsSync(artifactDir)).toBe(false);
  });
});
