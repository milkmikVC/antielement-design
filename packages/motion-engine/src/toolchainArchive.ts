import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

export type MotionToolchainComponentId = 'ffmpeg' | 'ffprobe' | 'chrome';

export interface MotionToolchainComponentSpec {
  id: MotionToolchainComponentId;
  url: string;
  sha256: string;
  archiveType: 'tar.gz' | 'zip';
  executableRelPath: string;
  sizeBytes?: number;
  version: string;
  license: string;
  upstreamProjectUrl: string;
  sourceArchiveUrl: string;
  attributionNotice: string;
  licenseRelPath?: string;
}

export interface MotionToolchainCombinedPlatformBundle {
  url: string;
  sha256: string;
  archiveType: 'tar.gz' | 'zip';
  ffmpegRelPath: string;
  ffprobeRelPath: string;
  chromeRelPath: string;
  ffmpegSourceArchiveUrl: string;
  chromiumNoticeUrl: string;
  ffmpegLicenseName?: string;
  components?: undefined;
}

export interface MotionToolchainMultiComponentPlatformBundle {
  components: readonly MotionToolchainComponentSpec[];
  ffmpegSourceArchiveUrl: string;
  chromiumNoticeUrl: string;
  ffmpegLicenseName?: string;
}

export type MotionToolchainPlatformBundle =
  | MotionToolchainCombinedPlatformBundle
  | MotionToolchainMultiComponentPlatformBundle;

export function isMultiComponentToolchainBundle(
  bundle: MotionToolchainPlatformBundle,
): bundle is MotionToolchainMultiComponentPlatformBundle {
  return (
    'components' in bundle &&
    Array.isArray((bundle as MotionToolchainMultiComponentPlatformBundle).components)
  );
}

export interface MotionToolchainManifest {
  schemaVersion: 1;
  version: string;
  releasedAt: string;
  platforms: Record<string, MotionToolchainPlatformBundle>;
}

export const FFMPEG_SOURCE_ARCHIVE_URL = 'https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz';
export const CHROMIUM_NOTICE_URL =
  'https://chromium.googlesource.com/chromium/src/+/main/LICENSE';
export const CFT_PINNED_VERSION = '159.0.8154.112';
export const CFT_SOURCE_TAG_URL = `https://chromium.googlesource.com/chromium/src/+/refs/tags/${CFT_PINNED_VERSION}`;
export const FFMPEG_ATTRIBUTION_NOTICE =
  'This software uses binaries from the FFmpeg project (https://www.ffmpeg.org/) licensed under GNU GPL v3.0 or later.';
export const CHROMIUM_ATTRIBUTION_NOTICE =
  'Copyright The Chromium Authors. All rights reserved. Distributed via Google Chrome for Testing (chrome-headless-shell) under BSD-3-Clause and Chromium open-source licenses.';

function createUpstreamPlatformBundle(params: {
  ffmpeg: { url: string; sha256: string; executableRelPath: string; sizeBytes: number; version: string };
  ffprobe: { url: string; sha256: string; executableRelPath: string; sizeBytes: number; version: string };
  chrome: {
    cftPlatform: 'mac-arm64' | 'mac-x64' | 'win64' | 'linux64';
    sha256: string;
    executableName: string;
    sizeBytes: number;
  };
}): MotionToolchainMultiComponentPlatformBundle {
  const chromeFolder = `chrome-headless-shell-${params.chrome.cftPlatform}`;
  return {
    ffmpegSourceArchiveUrl: FFMPEG_SOURCE_ARCHIVE_URL,
    chromiumNoticeUrl: CHROMIUM_NOTICE_URL,
    ffmpegLicenseName: 'GPL-3.0-or-later',
    components: [
      {
        id: 'ffmpeg',
        url: params.ffmpeg.url,
        sha256: params.ffmpeg.sha256,
        archiveType: 'tar.gz',
        executableRelPath: params.ffmpeg.executableRelPath,
        sizeBytes: params.ffmpeg.sizeBytes,
        version: params.ffmpeg.version,
        license: 'GPL-3.0-or-later',
        upstreamProjectUrl: 'https://www.ffmpeg.org/',
        sourceArchiveUrl: FFMPEG_SOURCE_ARCHIVE_URL,
        attributionNotice: FFMPEG_ATTRIBUTION_NOTICE,
      },
      {
        id: 'ffprobe',
        url: params.ffprobe.url,
        sha256: params.ffprobe.sha256,
        archiveType: 'tar.gz',
        executableRelPath: params.ffprobe.executableRelPath,
        sizeBytes: params.ffprobe.sizeBytes,
        version: params.ffprobe.version,
        license: 'GPL-3.0-or-later',
        upstreamProjectUrl: 'https://www.ffmpeg.org/',
        sourceArchiveUrl: FFMPEG_SOURCE_ARCHIVE_URL,
        attributionNotice: FFMPEG_ATTRIBUTION_NOTICE,
      },
      {
        id: 'chrome',
        url: `https://storage.googleapis.com/chrome-for-testing-public/${CFT_PINNED_VERSION}/${params.chrome.cftPlatform}/${chromeFolder}.zip`,
        sha256: params.chrome.sha256,
        archiveType: 'zip',
        executableRelPath: `${chromeFolder}/${params.chrome.executableName}`,
        licenseRelPath: `${chromeFolder}/LICENSE.headless_shell`,
        sizeBytes: params.chrome.sizeBytes,
        version: CFT_PINNED_VERSION,
        license: 'BSD-3-Clause',
        upstreamProjectUrl: 'https://googlechromelabs.github.io/chrome-for-testing/',
        sourceArchiveUrl: CFT_SOURCE_TAG_URL,
        attributionNotice: CHROMIUM_ATTRIBUTION_NOTICE,
      },
    ],
  };
}

/**
 * Default managed Tier B Motion Toolchain manifest backed by pinned, immutable upstream
 * CDN distributions (npmjs registry static FFmpeg/FFprobe tarballs + Google Chrome for Testing
 * `chrome-headless-shell` archives) with verified 64-character SHA-256 digests.
 * Overrideable at runtime via `VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL` or constructor options.
 */
export const DEFAULT_MOTION_TOOLCHAIN_MANIFEST: MotionToolchainManifest = {
  schemaVersion: 1,
  version: '2026.12.1',
  releasedAt: '2026-12-29T00:00:00.000Z',
  platforms: {
    'darwin-arm64': createUpstreamPlatformBundle({
      ffmpeg: {
        url: 'https://registry.npmjs.org/@ffmpeg-installer/darwin-arm64/-/darwin-arm64-4.1.5.tgz',
        sha256: '8a4306e64ed3ba3cb5e51093266c8c72f65314bec146c899a50426f21aaa0f44',
        executableRelPath: 'package/ffmpeg',
        sizeBytes: 15_712_439,
        version: '4.4 (@ffmpeg-installer/darwin-arm64@4.1.5)',
      },
      ffprobe: {
        url: 'https://registry.npmjs.org/@ffprobe-installer/darwin-arm64/-/darwin-arm64-5.0.1.tgz',
        sha256: '27069fc32879761968823c3ce5353d3c6573f5df7d83d40b60bc2d878e886d39',
        executableRelPath: 'package/ffprobe',
        sizeBytes: 8_398_999,
        version: '4.4.1 (@ffprobe-installer/darwin-arm64@5.0.1)',
      },
      chrome: {
        cftPlatform: 'mac-arm64',
        sha256: '8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54',
        executableName: 'chrome-headless-shell',
        sizeBytes: 105_866_992,
      },
    }),
    'darwin-x64': createUpstreamPlatformBundle({
      ffmpeg: {
        url: 'https://registry.npmjs.org/@ffmpeg-installer/darwin-x64/-/darwin-x64-4.1.0.tgz',
        sha256: '4f22b9ce0c0507e3f4cd6e822fb23214abc5fb70d48eb046ff94a1484299cdbf',
        executableRelPath: 'package/ffmpeg',
        sizeBytes: 22_361_696,
        version: '4.x (@ffmpeg-installer/darwin-x64@4.1.0)',
      },
      ffprobe: {
        url: 'https://registry.npmjs.org/@ffprobe-installer/darwin-x64/-/darwin-x64-5.1.0.tgz',
        sha256: 'efe50b1fc86deb59a0263013a3f2c08ad5771ad1258a436e117e44b75ec8bd47',
        executableRelPath: 'package/ffprobe',
        sizeBytes: 24_997_148,
        version: '5.x (@ffprobe-installer/darwin-x64@5.1.0)',
      },
      chrome: {
        cftPlatform: 'mac-x64',
        sha256: '07deeee4d25bd2e561f7c5c215dd777e0d691f2088956f73d473323a8d3075a8',
        executableName: 'chrome-headless-shell',
        sizeBytes: 112_225_692,
      },
    }),
    'win32-x64': createUpstreamPlatformBundle({
      ffmpeg: {
        url: 'https://registry.npmjs.org/@ffmpeg-installer/win32-x64/-/win32-x64-4.1.0.tgz',
        sha256: '2aa313be3585994d710197bc4196f5fcbb6a1469be1013b24d200e45d773592f',
        executableRelPath: 'package/ffmpeg.exe',
        sizeBytes: 22_202_240,
        version: '4.x (@ffmpeg-installer/win32-x64@4.1.0)',
      },
      ffprobe: {
        url: 'https://registry.npmjs.org/@ffprobe-installer/win32-x64/-/win32-x64-5.1.0.tgz',
        sha256: '97992b5e3b651c7df625831fd369eecc5ec0e9532ac98921138b1c4fbc8de96e',
        executableRelPath: 'package/ffprobe.exe',
        sizeBytes: 28_822_426,
        version: '5.x (@ffprobe-installer/win32-x64@5.1.0)',
      },
      chrome: {
        cftPlatform: 'win64',
        sha256: '7ad3b156ffc0c19e6cb6ecb2767c00b4d97496425d1792688e1a98bed58e8ccd',
        executableName: 'chrome-headless-shell.exe',
        sizeBytes: 130_120_919,
      },
    }),
    'linux-x64': createUpstreamPlatformBundle({
      ffmpeg: {
        url: 'https://registry.npmjs.org/@ffmpeg-installer/linux-x64/-/linux-x64-4.1.0.tgz',
        sha256: 'b836abe532912ae6c3388dbe713952af293a3d005fc9e4d34d52f14da99dda71',
        executableRelPath: 'package/ffmpeg',
        sizeBytes: 23_070_854,
        version: '4.x (@ffmpeg-installer/linux-x64@4.1.0)',
      },
      ffprobe: {
        url: 'https://registry.npmjs.org/@ffprobe-installer/linux-x64/-/linux-x64-5.2.0.tgz',
        sha256: '8b6b2e34bad5ea7cfbe1914185145f514f620f24203a1a421e8d00a698bf8e61',
        executableRelPath: 'package/ffprobe',
        sizeBytes: 28_996_468,
        version: '5.x (@ffprobe-installer/linux-x64@5.2.0)',
      },
      chrome: {
        cftPlatform: 'linux64',
        sha256: '698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802',
        executableName: 'chrome-headless-shell',
        sizeBytes: 131_970_436,
      },
    }),
  },
};

export class ToolchainIntegrityError extends Error {
  readonly code = 'TOOLCHAIN_SHA256_MISMATCH';
  readonly expectedSha256: string;
  readonly actualSha256: string;

  constructor(message: string, expectedSha256: string, actualSha256: string) {
    super(message);
    this.name = 'ToolchainIntegrityError';
    this.expectedSha256 = expectedSha256;
    this.actualSha256 = actualSha256;
  }
}

export function normalizeExpectedSha256(expectedSha256: string): string {
  const trimmed = expectedSha256.trim().toLowerCase();
  if (!SHA256_HEX_PATTERN.test(trimmed) || /^0{64}$/.test(trimmed)) {
    throw new Error(
      `Invalid or unconfigured Motion toolchain SHA-256 digest "${expectedSha256}". Configure a verified 64-character hex SHA-256 manifest.`,
    );
  }
  return trimmed;
}

/**
 * Streams a remote toolchain archive to `destTempPath`, reporting byte progress and
 * computing SHA-256 on the fly. Deletes `destTempPath` immediately on abort, error,
 * or SHA-256 digest mismatch!
 */
export async function downloadArchiveWithSha256(options: {
  url: string;
  destTempPath: string;
  expectedSha256: string;
  expectedBytes?: number;
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
  fetchImpl?: typeof globalThis.fetch;
}): Promise<{ sha256: string; bytesWritten: number }> {
  const expected = normalizeExpectedSha256(options.expectedSha256);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  await fs.mkdir(path.dirname(options.destTempPath), { recursive: true });

  try {
    options.signal?.throwIfAborted();
    const response = await fetchFn(options.url, { signal: options.signal });
    if (!response.ok) {
      throw new Error(
        `Failed to download Motion toolchain from ${options.url} (HTTP ${response.status} ${response.statusText})`,
      );
    }
    if (!response.body) {
      throw new Error(`Empty response body while downloading ${options.url}`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    const headerBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;
    const totalBytes = headerBytes > 0 ? headerBytes : (options.expectedBytes ?? 0);
    const hash = crypto.createHash('sha256');
    let bytesWritten = 0;

    const fileStream = fsSync.createWriteStream(options.destTempPath, { mode: 0o600 });
    const nodeReadable = Readable.fromWeb(
      response.body as unknown as import('node:stream/web').ReadableStream,
    );

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanupAbort = () => {
        options.signal?.removeEventListener('abort', onAbort);
      };
      const settleReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        nodeReadable.unpipe(fileStream);
        nodeReadable.destroy();
        fileStream.destroy();
        reject(err);
      };
      const settleResolve = () => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        resolve();
      };
      const onAbort = () => {
        const abortErr =
          options.signal?.reason instanceof Error
            ? options.signal.reason
            : new DOMException('Toolchain download aborted', 'AbortError');
        settleReject(abortErr);
      };

      nodeReadable.on('error', settleReject);
      fileStream.on('error', settleReject);
      fileStream.on('finish', settleResolve);

      nodeReadable.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        bytesWritten += chunk.length;
        if (totalBytes > 0) {
          options.onProgress?.(Math.min(0.95, bytesWritten / totalBytes));
        }
      });

      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      nodeReadable.pipe(fileStream);
    });

    const actualSha256 = hash.digest('hex').toLowerCase();
    if (actualSha256 !== expected) {
      throw new ToolchainIntegrityError(
        `SHA-256 verification failed for downloaded Motion toolchain (${options.url}): expected ${expected}, got ${actualSha256}`,
        expected,
        actualSha256,
      );
    }

    return { sha256: actualSha256, bytesWritten };
  } catch (err) {
    await fs.rm(options.destTempPath, { force: true }).catch(() => {});
    throw err;
  }
}

function assertSafeArchiveEntryList(entriesOutput: string, archivePath: string): void {
  for (const rawLine of entriesOutput.split(/\r?\n/)) {
    const entry = rawLine.trim();
    if (!entry) continue;
    const normalized = entry.replace(/\\/g, '/');
    if (
      normalized.startsWith('/') ||
      /^[a-zA-Z]:\//.test(normalized) ||
      normalized.split('/').includes('..')
    ) {
      throw new Error(
        `Unsafe path traversal entry "${entry}" rejected in toolchain archive ${archivePath}`,
      );
    }
  }
}

/**
 * Extracts a `.tar.gz`/`.tgz` or `.zip` toolchain archive into `stagingDir` while
 * preserving macOS `.app` bundle directory hierarchies, framework symlinks, and file modes.
 */
export async function extractToolchainArchive(options: {
  archivePath: string;
  stagingDir: string;
  archiveType?: 'tar.gz' | 'zip';
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
}): Promise<void> {
  const resolvedArchive = path.resolve(options.archivePath);
  const platform = options.platform ?? process.platform;
  const lower = resolvedArchive.toLowerCase();
  const archiveType =
    options.archiveType ?? (lower.endsWith('.zip') ? 'zip' : 'tar.gz');
  const tarCmd =
    platform === 'darwin' && fsSync.existsSync('/usr/bin/tar') ? '/usr/bin/tar' : 'tar';

  await fs.mkdir(options.stagingDir, { recursive: true });

  if (archiveType === 'tar.gz') {
    const listRes = await execFileAsync(tarCmd, ['-tzf', resolvedArchive], {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    assertSafeArchiveEntryList(listRes.stdout, resolvedArchive);
    await execFileAsync(tarCmd, ['-xzf', resolvedArchive, '-C', options.stagingDir], {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    return;
  }

  // ZIP extraction: use `/usr/bin/ditto -x -k` on macOS so `.app` framework symlinks stay intact
  if (platform === 'darwin') {
    const listRes = await execFileAsync('/usr/bin/zipinfo', ['-1', resolvedArchive], {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    assertSafeArchiveEntryList(listRes.stdout, resolvedArchive);
    await execFileAsync('/usr/bin/ditto', ['-x', '-k', resolvedArchive, options.stagingDir], {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    return;
  }

  if (platform !== 'win32') {
    try {
      const listRes = await execFileAsync('unzip', ['-Z1', resolvedArchive], {
        maxBuffer: 16 * 1024 * 1024,
        signal: options.signal,
      });
      assertSafeArchiveEntryList(listRes.stdout, resolvedArchive);
      await execFileAsync('unzip', ['-q', '-o', resolvedArchive, '-d', options.stagingDir], {
        maxBuffer: 16 * 1024 * 1024,
        signal: options.signal,
      });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
  }

  const listRes = await execFileAsync(tarCmd, ['-tf', resolvedArchive], {
    maxBuffer: 16 * 1024 * 1024,
    signal: options.signal,
  });
  assertSafeArchiveEntryList(listRes.stdout, resolvedArchive);
  await execFileAsync(tarCmd, ['-xf', resolvedArchive, '-C', options.stagingDir], {
    maxBuffer: 16 * 1024 * 1024,
    signal: options.signal,
  });
}
