import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MotionToolchainComponentInfo } from '@antielement/shared';
import {
  computeFileSha256,
  probeBrowserBinary,
  probeFfmpegBinary,
  probeFfprobeBinary,
} from './toolchainProbe.js';

export interface ManagedToolchainReceipt {
  schemaVersion: 1;
  version: string;
  installedAt: string;
  archiveSha256: string;
  ffmpeg: { relPath: string; sha256: string; version?: string };
  ffprobe: { relPath: string; sha256: string; version?: string };
  headlessBrowser: { relPath: string; sha256: string; version?: string };
}

export interface InspectedManagedToolchain {
  ffmpeg?: MotionToolchainComponentInfo & { hardwareAcceleration: string[] };
  ffprobe?: MotionToolchainComponentInfo;
  headlessBrowser?: MotionToolchainComponentInfo;
  tamperError?: string;
}

export async function findExecutableInDir(
  rootDir: string,
  predicate: (relPosix: string) => boolean,
): Promise<string | null> {
  const queue = [''];
  while (queue.length > 0) {
    const rel = queue.shift()!;
    const abs = rel ? path.join(rootDir, rel) : rootDir;
    const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      const childPosix = childRel.split(path.sep).join('/');
      const childAbs = path.join(rootDir, childRel);
      const lstat = await fs.lstat(childAbs).catch(() => null);
      if (!lstat) continue;
      if (lstat.isDirectory()) {
        queue.push(childRel);
      } else if (lstat.isFile() || lstat.isSymbolicLink()) {
        if (predicate(childPosix)) {
          return childRel;
        }
      }
    }
  }
  return null;
}

/**
 * Verifies a managed `~/.vibit/toolchains/motion/<version>/` installation against its
 * recorded `receipt.json` SHA-256 digests, executable permissions, codecs, and macOS `.app`
 * bundle integrity. Fails closed on any missing or tampered file.
 */
export async function inspectManagedToolchainVersionDir(options: {
  toolchainsDir: string;
  version: string;
  verifyFfmpegCodecs: boolean;
  platform: NodeJS.Platform;
}): Promise<InspectedManagedToolchain> {
  const versionDir = path.join(options.toolchainsDir, options.version);
  const receiptPath = path.join(versionDir, 'receipt.json');
  if (!fsSync.existsSync(receiptPath)) {
    return {};
  }

  try {
    const receipt = JSON.parse(
      await fs.readFile(receiptPath, 'utf8'),
    ) as ManagedToolchainReceipt;
    const ffmpegPath = path.join(versionDir, receipt.ffmpeg.relPath);
    const ffprobePath = path.join(versionDir, receipt.ffprobe.relPath);
    const chromePath = path.join(versionDir, receipt.headlessBrowser.relPath);

    for (const [label, binPath, expectedHash] of [
      ['ffmpeg', ffmpegPath, receipt.ffmpeg.sha256],
      ['ffprobe', ffprobePath, receipt.ffprobe.sha256],
      ['headlessBrowser', chromePath, receipt.headlessBrowser.sha256],
    ] as const) {
      if (!fsSync.existsSync(binPath)) {
        return { tamperError: `Managed ${label} binary missing from ${binPath}` };
      }
      const actualHash = await computeFileSha256(binPath);
      if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
        return {
          tamperError: `Managed ${label} SHA-256 receipt mismatch at ${binPath}: expected ${expectedHash}, got ${actualHash}`,
        };
      }
    }

    const [ffmpegProbe, ffprobeProbe, browserProbe] = await Promise.all([
      probeFfmpegBinary(ffmpegPath, {
        verifyCodecs: options.verifyFfmpegCodecs,
        platform: options.platform,
      }),
      probeFfprobeBinary(ffprobePath, { platform: options.platform }),
      probeBrowserBinary(chromePath, { platform: options.platform }),
    ]);

    if (!ffmpegProbe.ok || !ffprobeProbe.ok || !browserProbe.ok) {
      const reason =
        ffmpegProbe.error ?? ffprobeProbe.error ?? browserProbe.error ?? 'Probe failed';
      return { tamperError: `Managed toolchain validation failed: ${reason}` };
    }

    const licensesDir = path.join(versionDir, 'LICENSES');
    const ffmpegLicense = path.join(licensesDir, 'FFMPEG-LICENSE.txt');
    const browserLicense = path.join(licensesDir, 'CHROMIUM-LICENSE.txt');

    return {
      ffmpeg: {
        installed: true,
        executablePath: ffmpegProbe.executablePath,
        version: ffmpegProbe.version ?? receipt.ffmpeg.version,
        sha256: receipt.ffmpeg.sha256,
        sizeBytes: ffmpegProbe.sizeBytes,
        licenseFile: fsSync.existsSync(ffmpegLicense) ? ffmpegLicense : undefined,
        hardwareAcceleration: ffmpegProbe.hardwareAcceleration,
      },
      ffprobe: {
        installed: true,
        executablePath: ffprobeProbe.executablePath,
        version: ffprobeProbe.version ?? receipt.ffprobe.version,
        sha256: receipt.ffprobe.sha256,
        sizeBytes: ffprobeProbe.sizeBytes,
        licenseFile: fsSync.existsSync(ffmpegLicense) ? ffmpegLicense : undefined,
      },
      headlessBrowser: {
        installed: true,
        executablePath: browserProbe.executablePath,
        version: browserProbe.version ?? receipt.headlessBrowser.version,
        sha256: receipt.headlessBrowser.sha256,
        sizeBytes: browserProbe.sizeBytes,
        licenseFile: fsSync.existsSync(browserLicense) ? browserLicense : undefined,
      },
    };
  } catch (err) {
    return {
      tamperError: `Failed to verify managed toolchain receipt: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}
