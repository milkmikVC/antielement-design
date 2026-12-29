import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

export interface MotionToolchainPlatformBundle {
  url: string;
  sha256: string;
  archiveType: 'tar.gz' | 'zip';
  ffmpegRelPath: string;
  ffprobeRelPath: string;
  chromeRelPath: string;
  ffmpegSourceArchiveUrl: string;
  chromiumNoticeUrl: string;
  ffmpegLicenseName?: string;
}

export interface MotionToolchainManifest {
  schemaVersion: 1;
  version: string;
  releasedAt: string;
  platforms: Record<string, MotionToolchainPlatformBundle>;
}

/**
 * Default managed Tier B Motion Toolchain manifest.
 * Overrideable at runtime via `VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL` or constructor options.
 */
export const DEFAULT_MOTION_TOOLCHAIN_MANIFEST: MotionToolchainManifest = {
  schemaVersion: 1,
  version: '2026.12.1',
  releasedAt: '2026-12-29T00:00:00.000Z',
  platforms: {
    'darwin-arm64': {
      url: 'https://releases.vibit.design/toolchains/motion/2026.12.1/motion-toolchain-darwin-arm64.tar.gz',
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
      archiveType: 'tar.gz',
      ffmpegRelPath: 'ffmpeg',
      ffprobeRelPath: 'ffprobe',
      chromeRelPath: 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
      chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
      ffmpegLicenseName: 'GPL-3.0-or-later',
    },
    'darwin-x64': {
      url: 'https://releases.vibit.design/toolchains/motion/2026.12.1/motion-toolchain-darwin-x64.tar.gz',
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
      archiveType: 'tar.gz',
      ffmpegRelPath: 'ffmpeg',
      ffprobeRelPath: 'ffprobe',
      chromeRelPath: 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
      chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
      ffmpegLicenseName: 'GPL-3.0-or-later',
    },
    'win32-x64': {
      url: 'https://releases.vibit.design/toolchains/motion/2026.12.1/motion-toolchain-win32-x64.zip',
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
      archiveType: 'zip',
      ffmpegRelPath: 'ffmpeg.exe',
      ffprobeRelPath: 'ffprobe.exe',
      chromeRelPath: 'chrome-headless-shell-win64/chrome-headless-shell.exe',
      ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
      chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
      ffmpegLicenseName: 'GPL-3.0-or-later',
    },
    'linux-x64': {
      url: 'https://releases.vibit.design/toolchains/motion/2026.12.1/motion-toolchain-linux-x64.tar.gz',
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
      archiveType: 'tar.gz',
      ffmpegRelPath: 'ffmpeg',
      ffprobeRelPath: 'ffprobe',
      chromeRelPath: 'chrome-headless-shell-linux64/chrome-headless-shell',
      ffmpegSourceArchiveUrl: 'https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz',
      chromiumNoticeUrl: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
      ffmpegLicenseName: 'GPL-3.0-or-later',
    },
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
    const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;
    const hash = crypto.createHash('sha256');
    let bytesWritten = 0;

    const fileStream = fsSync.createWriteStream(options.destTempPath, { mode: 0o600 });
    const nodeReadable = Readable.fromWeb(
      response.body as unknown as import('node:stream/web').ReadableStream,
    );

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const abortErr =
          options.signal?.reason instanceof Error
            ? options.signal.reason
            : new DOMException('Toolchain download aborted', 'AbortError');
        nodeReadable.destroy(abortErr);
        fileStream.destroy(abortErr);
        reject(abortErr);
      };

      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const cleanupAbort = () => {
        options.signal?.removeEventListener('abort', onAbort);
      };

      nodeReadable.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        bytesWritten += chunk.length;
        if (totalBytes > 0) {
          options.onProgress?.(Math.min(0.95, bytesWritten / totalBytes));
        }
      });

      nodeReadable.on('error', (err) => {
        cleanupAbort();
        fileStream.destroy();
        reject(err);
      });

      fileStream.on('error', (err) => {
        cleanupAbort();
        nodeReadable.destroy();
        reject(err);
      });

      fileStream.on('finish', () => {
        cleanupAbort();
        resolve();
      });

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

  await fs.mkdir(options.stagingDir, { recursive: true });

  if (archiveType === 'tar.gz') {
    const listRes = await execFileAsync('tar', ['-tzf', resolvedArchive], {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    assertSafeArchiveEntryList(listRes.stdout, resolvedArchive);
    await execFileAsync('tar', ['-xzf', resolvedArchive, '-C', options.stagingDir], {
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

  const listRes = await execFileAsync('tar', ['-tf', resolvedArchive], {
    maxBuffer: 16 * 1024 * 1024,
    signal: options.signal,
  });
  assertSafeArchiveEntryList(listRes.stdout, resolvedArchive);
  await execFileAsync('tar', ['-xf', resolvedArchive, '-C', options.stagingDir], {
    maxBuffer: 16 * 1024 * 1024,
    signal: options.signal,
  });
}

export interface PersistedLicensePaths {
  licensesDir: string;
  ffmpegLicenseFile: string;
  ffmpegBuildconfFile: string;
  browserLicenseFile: string;
  sourcesManifestFile: string;
}

/**
 * Persists FFmpeg & Headless Browser legal notices, `ffmpeg -buildconf` output,
 * and source archive attribution into `<versionDir>/LICENSES/` and `<toolchainsRootDir>/LICENSES/`.
 */
export async function persistToolchainLicenses(options: {
  versionDir: string;
  toolchainsRootDir: string;
  manifestVersion: string;
  ffmpegBuildconfText?: string;
  ffmpegSourceArchiveUrl?: string;
  chromiumNoticeUrl?: string;
  ffmpegLicenseName?: string;
  ffmpegSha256: string;
  ffprobeSha256: string;
}): Promise<PersistedLicensePaths> {
  const versionLicensesDir = path.join(options.versionDir, 'LICENSES');
  const rootLicensesDir = path.join(options.toolchainsRootDir, 'LICENSES');
  await fs.mkdir(versionLicensesDir, { recursive: true });
  await fs.mkdir(rootLicensesDir, { recursive: true });

  const ffmpegLicenseName = options.ffmpegLicenseName ?? 'GPL-3.0-or-later / LGPL-2.1-or-later';
  const ffmpegSourceUrl =
    options.ffmpegSourceArchiveUrl ?? 'https://ffmpeg.org/download.html#releases';
  const chromiumNoticeUrl =
    options.chromiumNoticeUrl ??
    'https://chromium.googlesource.com/chromium/src/+/main/LICENSE';

  const existingFfmpegLicense = path.join(versionLicensesDir, 'FFMPEG-LICENSE.txt');
  if (!fsSync.existsSync(existingFfmpegLicense)) {
    const ffmpegLicenseBody = [
      `FFmpeg / FFprobe Managed Toolchain Binary Notice (${ffmpegLicenseName})`,
      '',
      'This software uses libraries from the FFmpeg project (https://www.ffmpeg.org/).',
      `Corresponding FFmpeg source code archive: ${ffmpegSourceUrl}`,
      'Exact build configuration and enabled codecs are recorded in ffmpeg-buildconf.txt.',
      'Full GNU GPL v3.0 / LGPL v2.1 texts: https://www.gnu.org/licenses/',
      '',
    ].join('\n');
    await fs.writeFile(existingFfmpegLicense, ffmpegLicenseBody, 'utf8');
  }

  const ffmpegBuildconfFile = path.join(versionLicensesDir, 'ffmpeg-buildconf.txt');
  await fs.writeFile(
    ffmpegBuildconfFile,
    `${options.ffmpegBuildconfText ?? 'ffmpeg -buildconf unavailable'}\n`,
    'utf8',
  );

  const browserLicenseFile = path.join(versionLicensesDir, 'CHROMIUM-LICENSE.txt');
  if (!fsSync.existsSync(browserLicenseFile)) {
    const chromiumBody = [
      'Chromium / Chrome for Testing Headless Browser Notice (BSD-3-Clause & Open Source Licenses)',
      '',
      'Copyright The Chromium Authors. All rights reserved.',
      `Upstream license & third-party credits: ${chromiumNoticeUrl}`,
      '',
    ].join('\n');
    await fs.writeFile(browserLicenseFile, chromiumBody, 'utf8');
  }

  const sourcesPayload = {
    schemaVersion: 1,
    manifestVersion: options.manifestVersion,
    recordedAt: new Date().toISOString(),
    ffmpeg: {
      license: ffmpegLicenseName,
      sourceArchiveUrl: ffmpegSourceUrl,
      ffmpegSha256: options.ffmpegSha256,
      ffprobeSha256: options.ffprobeSha256,
      buildconfFile: 'ffmpeg-buildconf.txt',
    },
    headlessBrowser: {
      license: 'BSD-3-Clause (Chromium)',
      noticeUrl: chromiumNoticeUrl,
    },
  };
  const sourcesManifestFile = path.join(versionLicensesDir, 'SOURCES.json');
  await fs.writeFile(sourcesManifestFile, `${JSON.stringify(sourcesPayload, null, 2)}\n`, 'utf8');

  // Mirror top-level LICENSES/ under ~/.vibit/toolchains/motion/LICENSES/ per Plan Section 5.1
  for (const fileName of [
    'FFMPEG-LICENSE.txt',
    'ffmpeg-buildconf.txt',
    'CHROMIUM-LICENSE.txt',
    'SOURCES.json',
  ]) {
    await fs.copyFile(
      path.join(versionLicensesDir, fileName),
      path.join(rootLicensesDir, fileName),
    );
  }

  return {
    licensesDir: versionLicensesDir,
    ffmpegLicenseFile: existingFfmpegLicense,
    ffmpegBuildconfFile,
    browserLicenseFile,
    sourcesManifestFile,
  };
}
