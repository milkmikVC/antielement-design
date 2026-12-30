import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MotionToolchainComponentInfo } from '@antielement/shared';
import {
  CFT_SOURCE_TAG_URL,
  CHROMIUM_ATTRIBUTION_NOTICE,
  CHROMIUM_NOTICE_URL,
  FFMPEG_ATTRIBUTION_NOTICE,
  type MotionToolchainComponentId,
  type MotionToolchainComponentSpec,
  type MotionToolchainPlatformBundle,
} from './toolchainArchive.js';
import {
  computeFileSha256,
  probeBrowserBinary,
  probeFfmpegBinary,
  probeFfprobeBinary,
} from './toolchainProbe.js';

export interface ManagedToolchainComponentArchiveReceipt {
  id: MotionToolchainComponentId;
  url: string;
  archiveSha256: string;
  bytesWritten: number;
  version: string;
  license: string;
}

export interface ManagedToolchainReceipt {
  schemaVersion: 1;
  version: string;
  installedAt: string;
  archiveSha256: string;
  components?: ManagedToolchainComponentArchiveReceipt[];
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

export interface PersistedLicensePaths {
  licensesDir: string;
  ffmpegLicenseFile: string;
  ffmpegBuildconfFile: string;
  browserLicenseFile: string;
  sourcesManifestFile: string;
}

export interface RecordedToolchainComponentSource {
  id: MotionToolchainComponentId;
  version: string;
  license: string;
  url: string;
  archiveSha256: string;
  binarySha256: string;
  upstreamProjectUrl: string;
  sourceArchiveUrl: string;
  attributionNotice: string;
}

const LICENSE_ARTIFACT_FILENAMES = [
  'FFMPEG-LICENSE.txt',
  'ffmpeg-buildconf.txt',
  'CHROMIUM-LICENSE.txt',
  'SOURCES.json',
] as const;

export async function mirrorToolchainLicensesToRoot(
  versionDir: string,
  toolchainsRootDir: string,
): Promise<void> {
  const versionLicensesDir = path.join(versionDir, 'LICENSES');
  const rootLicensesDir = path.join(toolchainsRootDir, 'LICENSES');
  await fs.mkdir(rootLicensesDir, { recursive: true });
  for (const fileName of LICENSE_ARTIFACT_FILENAMES) {
    const src = path.join(versionLicensesDir, fileName);
    if (fsSync.existsSync(src)) {
      await fs.copyFile(src, path.join(rootLicensesDir, fileName));
    }
  }
}

/**
 * Persists FFmpeg & Headless Browser legal notices, `ffmpeg -buildconf` output,
 * and source archive attribution into `<versionDir>/LICENSES/`.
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
  browserSha256?: string;
  bundledBrowserLicensePath?: string;
  componentSources?: readonly RecordedToolchainComponentSource[];
  mirrorToRoot?: boolean;
}): Promise<PersistedLicensePaths> {
  const versionLicensesDir = path.join(options.versionDir, 'LICENSES');
  await fs.mkdir(versionLicensesDir, { recursive: true });

  const ffmpegComp = options.componentSources?.find((c) => c.id === 'ffmpeg');
  const ffprobeComp = options.componentSources?.find((c) => c.id === 'ffprobe');
  const chromeComp = options.componentSources?.find((c) => c.id === 'chrome');

  const ffmpegLicenseName =
    ffmpegComp?.license ?? options.ffmpegLicenseName ?? 'GPL-3.0-or-later';
  const ffmpegSourceUrl =
    ffmpegComp?.sourceArchiveUrl ??
    options.ffmpegSourceArchiveUrl ??
    'https://ffmpeg.org/download.html#releases';
  const chromiumNoticeUrl = options.chromiumNoticeUrl ?? CHROMIUM_NOTICE_URL;

  const existingFfmpegLicense = path.join(versionLicensesDir, 'FFMPEG-LICENSE.txt');
  if (!fsSync.existsSync(existingFfmpegLicense)) {
    const ffmpegLicenseBody = [
      `FFmpeg / FFprobe Managed Toolchain Binary Notice (${ffmpegLicenseName})`,
      '',
      ffmpegComp?.attributionNotice ?? FFMPEG_ATTRIBUTION_NOTICE,
      ...(ffmpegComp ? [`FFmpeg version: ${ffmpegComp.version} (${ffmpegComp.url})`] : []),
      ...(ffprobeComp ? [`FFprobe version: ${ffprobeComp.version} (${ffprobeComp.url})`] : []),
      `Upstream project: ${ffmpegComp?.upstreamProjectUrl ?? 'https://www.ffmpeg.org/'}`,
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
    const bundledText =
      options.bundledBrowserLicensePath && fsSync.existsSync(options.bundledBrowserLicensePath)
        ? await fs.readFile(options.bundledBrowserLicensePath, 'utf8').catch(() => '')
        : '';
    const chromiumBody = [
      `Chromium / Chrome for Testing Headless Browser Notice (${chromeComp?.license ?? 'BSD-3-Clause'})`,
      '',
      chromeComp?.attributionNotice ?? CHROMIUM_ATTRIBUTION_NOTICE,
      ...(chromeComp ? [`Pinned version: ${chromeComp.version} (${chromeComp.url})`] : []),
      `Upstream project: ${chromeComp?.upstreamProjectUrl ?? 'https://googlechromelabs.github.io/chrome-for-testing/'}`,
      `Upstream source tag: ${chromeComp?.sourceArchiveUrl ?? CFT_SOURCE_TAG_URL}`,
      `Upstream license & third-party credits: ${chromiumNoticeUrl}`,
      ...(bundledText.trim() ? ['', '--- Bundled LICENSE ---', bundledText.trim()] : []),
      '',
    ].join('\n');
    await fs.writeFile(browserLicenseFile, chromiumBody, 'utf8');
  }

  const sourcesPayload = {
    schemaVersion: 1,
    manifestVersion: options.manifestVersion,
    recordedAt: new Date().toISOString(),
    ffmpeg: {
      version: ffmpegComp?.version,
      license: ffmpegLicenseName,
      upstreamProjectUrl: ffmpegComp?.upstreamProjectUrl ?? 'https://www.ffmpeg.org/',
      sourceArchiveUrl: ffmpegSourceUrl,
      archiveUrl: ffmpegComp?.url,
      archiveSha256: ffmpegComp?.archiveSha256,
      ffmpegSha256: options.ffmpegSha256,
      ffprobeSha256: options.ffprobeSha256,
      attributionNotice: ffmpegComp?.attributionNotice ?? FFMPEG_ATTRIBUTION_NOTICE,
      buildconfFile: 'ffmpeg-buildconf.txt',
    },
    ...(ffprobeComp
      ? {
          ffprobe: {
            version: ffprobeComp.version,
            license: ffprobeComp.license,
            upstreamProjectUrl: ffprobeComp.upstreamProjectUrl,
            sourceArchiveUrl: ffprobeComp.sourceArchiveUrl,
            archiveUrl: ffprobeComp.url,
            archiveSha256: ffprobeComp.archiveSha256,
            ffprobeSha256: options.ffprobeSha256,
            attributionNotice: ffprobeComp.attributionNotice,
          },
        }
      : {}),
    headlessBrowser: {
      version: chromeComp?.version,
      license: chromeComp?.license ?? 'BSD-3-Clause',
      upstreamProjectUrl:
        chromeComp?.upstreamProjectUrl ??
        'https://googlechromelabs.github.io/chrome-for-testing/',
      sourceArchiveUrl: chromeComp?.sourceArchiveUrl,
      archiveUrl: chromeComp?.url,
      archiveSha256: chromeComp?.archiveSha256,
      binarySha256: options.browserSha256,
      noticeUrl: chromiumNoticeUrl,
      attributionNotice: chromeComp?.attributionNotice ?? CHROMIUM_ATTRIBUTION_NOTICE,
    },
    ...(options.componentSources ? { components: options.componentSources } : {}),
  };
  const sourcesManifestFile = path.join(versionLicensesDir, 'SOURCES.json');
  await fs.writeFile(sourcesManifestFile, `${JSON.stringify(sourcesPayload, null, 2)}\n`, 'utf8');

  if (options.mirrorToRoot !== false) {
    await mirrorToolchainLicensesToRoot(options.versionDir, options.toolchainsRootDir);
  }

  return {
    licensesDir: versionLicensesDir,
    ffmpegLicenseFile: existingFfmpegLicense,
    ffmpegBuildconfFile,
    browserLicenseFile,
    sourcesManifestFile,
  };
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
      } else if ((lstat.isFile() || lstat.isSymbolicLink()) && predicate(childPosix)) {
        return childRel;
      }
    }
  }
  return null;
}

export function resolveSafeStagedRelPath(stagingDir: string, relPath: string): string {
  const resolvedStaging = path.resolve(stagingDir);
  const candidate = path.resolve(resolvedStaging, relPath);
  if (candidate !== resolvedStaging && !candidate.startsWith(`${resolvedStaging}${path.sep}`)) {
    throw new Error(`Toolchain executable path "${relPath}" escapes staging directory`);
  }
  return path.relative(resolvedStaging, candidate);
}

export async function commitStagedToolchainVersionDir(options: {
  toolchainsDir: string;
  targetVersion: string;
  stagingDir: string;
}): Promise<string> {
  const finalVersionDir = path.join(options.toolchainsDir, options.targetVersion);
  const backupDir = path.join(
    options.toolchainsDir,
    `.backup-${options.targetVersion}-${crypto.randomUUID()}`,
  );

  let movedExistingToBackup = false;
  if (fsSync.existsSync(finalVersionDir)) {
    await fs.rename(finalVersionDir, backupDir);
    movedExistingToBackup = true;
  }

  try {
    await fs.rename(options.stagingDir, finalVersionDir);
  } catch (err) {
    if (
      movedExistingToBackup &&
      !fsSync.existsSync(finalVersionDir) &&
      fsSync.existsSync(backupDir)
    ) {
      await fs.rename(backupDir, finalVersionDir).catch(() => {});
    }
    throw err;
  }

  await mirrorToolchainLicensesToRoot(finalVersionDir, options.toolchainsDir);

  if (movedExistingToBackup) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
  }

  return finalVersionDir;
}

/**
 * Probes all 3 staged binaries inside `stagingDir`, writes `LICENSES/` and `receipt.json`,
 * and atomically promotes `stagingDir` into `<toolchainsDir>/<targetVersion>/`.
 */
export async function verifyAndCommitStagedToolchain(options: {
  stagingDir: string;
  toolchainsDir: string;
  targetVersion: string;
  archiveSha256: string;
  ffmpegRel: string;
  ffprobeRel: string;
  chromeRel: string;
  platform: NodeJS.Platform;
  verifyFfmpegCodecs: boolean;
  platformBundle?: MotionToolchainPlatformBundle;
  bundledBrowserLicensePath?: string;
  componentReceipts?: ManagedToolchainComponentArchiveReceipt[];
  componentSpecs?: readonly MotionToolchainComponentSpec[];
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
}): Promise<void> {
  options.signal?.throwIfAborted();

  const safeFfmpegRel = resolveSafeStagedRelPath(options.stagingDir, options.ffmpegRel);
  const safeFfprobeRel = resolveSafeStagedRelPath(options.stagingDir, options.ffprobeRel);
  const safeChromeRel = resolveSafeStagedRelPath(options.stagingDir, options.chromeRel);

  const stagedFfmpeg = path.join(options.stagingDir, safeFfmpegRel);
  const stagedFfprobe = path.join(options.stagingDir, safeFfprobeRel);
  const stagedChrome = path.join(options.stagingDir, safeChromeRel);

  if (options.platform !== 'win32') {
    await Promise.all([
      fs.chmod(stagedFfmpeg, 0o755).catch(() => {}),
      fs.chmod(stagedFfprobe, 0o755).catch(() => {}),
      fs.chmod(stagedChrome, 0o755).catch(() => {}),
    ]);
  }

  const [ffmpegProbe, ffprobeProbe, browserProbe] = await Promise.all([
    probeFfmpegBinary(stagedFfmpeg, {
      verifyCodecs: options.verifyFfmpegCodecs,
      platform: options.platform,
    }),
    probeFfprobeBinary(stagedFfprobe, { platform: options.platform }),
    probeBrowserBinary(stagedChrome, { platform: options.platform }),
  ]);
  if (!ffmpegProbe.ok) throw new Error(`Installed FFmpeg failed validation: ${ffmpegProbe.error}`);
  if (!ffprobeProbe.ok) {
    throw new Error(`Installed FFprobe failed validation: ${ffprobeProbe.error}`);
  }
  if (!browserProbe.ok) {
    throw new Error(`Installed headless browser failed validation: ${browserProbe.error}`);
  }

  options.signal?.throwIfAborted();
  options.onProgress?.(0.98);

  const [ffmpegSha256, ffprobeSha256, browserSha256] = await Promise.all([
    computeFileSha256(stagedFfmpeg),
    computeFileSha256(stagedFfprobe),
    computeFileSha256(stagedChrome),
  ]);

  const binaryHashes: Record<MotionToolchainComponentId, string> = {
    ffmpeg: ffmpegSha256,
    ffprobe: ffprobeSha256,
    chrome: browserSha256,
  };
  const componentSources: RecordedToolchainComponentSource[] | undefined =
    options.componentSpecs?.map((spec) => {
      const archiveRec = options.componentReceipts?.find((r) => r.id === spec.id);
      return {
        id: spec.id,
        version: spec.version,
        license: spec.license,
        url: spec.url,
        archiveSha256: archiveRec?.archiveSha256 ?? spec.sha256.toLowerCase(),
        binarySha256: binaryHashes[spec.id],
        upstreamProjectUrl: spec.upstreamProjectUrl,
        sourceArchiveUrl: spec.sourceArchiveUrl,
        attributionNotice: spec.attributionNotice,
      };
    });

  await persistToolchainLicenses({
    versionDir: options.stagingDir,
    toolchainsRootDir: options.toolchainsDir,
    manifestVersion: options.targetVersion,
    ffmpegBuildconfText: ffmpegProbe.buildconfText,
    ffmpegSourceArchiveUrl: options.platformBundle?.ffmpegSourceArchiveUrl,
    chromiumNoticeUrl: options.platformBundle?.chromiumNoticeUrl,
    ffmpegLicenseName: options.platformBundle?.ffmpegLicenseName,
    ffmpegSha256,
    ffprobeSha256,
    browserSha256,
    bundledBrowserLicensePath: options.bundledBrowserLicensePath,
    componentSources,
    mirrorToRoot: false,
  });

  const receipt: ManagedToolchainReceipt = {
    schemaVersion: 1,
    version: options.targetVersion,
    installedAt: new Date().toISOString(),
    archiveSha256: options.archiveSha256,
    ...(options.componentReceipts ? { components: options.componentReceipts } : {}),
    ffmpeg: { relPath: safeFfmpegRel, sha256: ffmpegSha256, version: ffmpegProbe.version },
    ffprobe: { relPath: safeFfprobeRel, sha256: ffprobeSha256, version: ffprobeProbe.version },
    headlessBrowser: {
      relPath: safeChromeRel,
      sha256: browserSha256,
      version: browserProbe.version,
    },
  };
  await fs.writeFile(
    path.join(options.stagingDir, 'receipt.json'),
    `${JSON.stringify(receipt, null, 2)}\n`,
    'utf8',
  );

  options.signal?.throwIfAborted();
  await commitStagedToolchainVersionDir({
    toolchainsDir: options.toolchainsDir,
    targetVersion: options.targetVersion,
    stagingDir: options.stagingDir,
  });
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
    const ffmpegPath = path.join(
      versionDir,
      resolveSafeStagedRelPath(versionDir, receipt.ffmpeg.relPath),
    );
    const ffprobePath = path.join(
      versionDir,
      resolveSafeStagedRelPath(versionDir, receipt.ffprobe.relPath),
    );
    const chromePath = path.join(
      versionDir,
      resolveSafeStagedRelPath(versionDir, receipt.headlessBrowser.relPath),
    );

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
