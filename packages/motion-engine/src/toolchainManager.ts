import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getMotionToolchainsDir,
  type MotionToolchainComponentInfo,
  type MotionToolchainInstallState,
  type MotionToolchainStatus,
} from '@antielement/shared';
import { resolveMotionEngineDir, verifyProducerCompanionFiles } from './runtimeAssets.js';
import {
  DEFAULT_MOTION_TOOLCHAIN_MANIFEST,
  downloadArchiveWithSha256,
  extractToolchainArchive,
  type MotionToolchainManifest,
  normalizeExpectedSha256,
  persistToolchainLicenses,
  ToolchainIntegrityError,
} from './toolchainArchive.js';
import {
  findExecutableInDir,
  inspectManagedToolchainVersionDir,
  type ManagedToolchainReceipt,
} from './toolchainManagedStore.js';
import {
  computeFileSha256,
  probeBrowserBinary,
  probeFfmpegBinary,
  probeFfprobeBinary,
} from './toolchainProbe.js';
import {
  buildMotionDoctorReport,
  type MotionDoctorReport,
  type MotionToolchainResolutionSource,
  type ResolvedMotionToolchainBinaries,
  resolveMotionToolchainBinaries,
} from './toolchainResolver.js';

export type {
  MotionDoctorReport,
  MotionToolchainResolutionSource,
  ResolvedMotionToolchainBinaries,
};

export interface InstallToolchainArchiveOptions {
  expectedSha256?: string;
  version?: string;
  archiveType?: 'tar.gz' | 'zip';
  ffmpegRelPath?: string;
  ffprobeRelPath?: string;
  chromeRelPath?: string;
  deleteArchiveOnMismatch?: boolean;
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
}

export interface ManagedToolchainManagerOptions {
  homeDir?: string;
  manifest?: MotionToolchainManifest;
  manifestUrl?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof globalThis.fetch;
  platform?: NodeJS.Platform;
  arch?: string;
  allowSystemFallback?: boolean;
  verifyFfmpegCodecs?: boolean;
  producerDistDir?: string;
}

export class ManagedToolchainManager {
  private readonly homeDir?: string;
  private readonly configuredManifest: MotionToolchainManifest;
  private readonly manifestUrl?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly allowSystemFallback: boolean;
  private readonly verifyFfmpegCodecs: boolean;
  private readonly producerDistDir?: string;

  private activeInstallState: MotionToolchainInstallState | null = null;
  private activeDownloadRatio: number | undefined;
  private lastInstallError: string | undefined;

  constructor(options: ManagedToolchainManagerOptions = {}) {
    this.homeDir = options.homeDir;
    this.configuredManifest = options.manifest ?? DEFAULT_MOTION_TOOLCHAIN_MANIFEST;
    this.env = options.env ?? process.env;
    this.manifestUrl = options.manifestUrl ?? this.env.VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL?.trim();
    this.fetchImpl = options.fetchImpl;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.allowSystemFallback = options.allowSystemFallback !== false;
    this.verifyFfmpegCodecs = options.verifyFfmpegCodecs !== false;
    this.producerDistDir = options.producerDistDir;
  }

  getToolchainsDir(): string {
    return getMotionToolchainsDir(this.homeDir);
  }

  private getPlatformKey(): string {
    return `${this.platform}-${this.arch}`;
  }

  private async resolveManifest(signal?: AbortSignal): Promise<MotionToolchainManifest> {
    if (!this.manifestUrl) return this.configuredManifest;
    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    const res = await fetchFn(this.manifestUrl, { signal });
    if (!res.ok) {
      throw new Error(`Failed to fetch Motion toolchain manifest from ${this.manifestUrl} (HTTP ${res.status})`);
    }
    const parsed = (await res.json()) as MotionToolchainManifest;
    if (!parsed || typeof parsed.version !== 'string' || !parsed.platforms) {
      throw new Error(`Invalid Motion toolchain manifest payload at ${this.manifestUrl}`);
    }
    return parsed;
  }

  resolveToolchainBinaries(): Promise<ResolvedMotionToolchainBinaries> {
    return resolveMotionToolchainBinaries({
      toolchainsDir: this.getToolchainsDir(),
      manifestVersion: this.configuredManifest.version,
      env: this.env,
      platform: this.platform,
      allowSystemFallback: this.allowSystemFallback,
      verifyFfmpegCodecs: this.verifyFfmpegCodecs,
    });
  }

  async getStatus(): Promise<MotionToolchainStatus> {
    const [companionCheck, resolved, managed] = await Promise.all([
      verifyProducerCompanionFiles(this.producerDistDir),
      this.resolveToolchainBinaries(),
      inspectManagedToolchainVersionDir({
        toolchainsDir: this.getToolchainsDir(),
        version: this.configuredManifest.version,
        verifyFfmpegCodecs: this.verifyFfmpegCodecs,
        platform: this.platform,
      }),
    ]);

    const toProbedComponent = async (
      managedComp: MotionToolchainComponentInfo | undefined,
      execPath: string | undefined,
      probeFn: (p: string) => Promise<{ version?: string; sizeBytes?: number }>,
    ): Promise<MotionToolchainComponentInfo> => {
      if (managedComp) {
        const { installed: _i, ...rest } = managedComp;
        return { installed: true, ...rest };
      }
      if (!execPath) return { installed: false };
      const probed = await probeFn(execPath);
      return { installed: true, executablePath: execPath, version: probed.version, sizeBytes: probed.sizeBytes };
    };

    const [ffmpegInfo, ffprobeInfo, browserInfo] = await Promise.all([
      toProbedComponent(managed.ffmpeg, resolved.ffmpegPath, (p) =>
        probeFfmpegBinary(p, { verifyCodecs: false, platform: this.platform }),
      ),
      toProbedComponent(managed.ffprobe, resolved.ffprobePath, (p) =>
        probeFfprobeBinary(p, { platform: this.platform }),
      ),
      toProbedComponent(managed.headlessBrowser, resolved.chromePath, (p) =>
        probeBrowserBinary(p, { platform: this.platform }),
      ),
    ]);

    const combinedError =
      this.lastInstallError ?? (resolved.errors.length > 0 ? resolved.errors.join('; ') : undefined);
    const state: MotionToolchainInstallState = this.activeInstallState
      ? this.activeInstallState
      : resolved.tierBReady && companionCheck.ok
        ? 'ready'
        : combinedError
          ? 'error'
          : 'not-installed';

    return {
      tierAReady: companionCheck.ok,
      tierBReady: resolved.tierBReady && companionCheck.ok,
      state,
      toolchainsDir: this.getToolchainsDir(),
      motionEngineDir: resolveMotionEngineDir(),
      companionFilesVerified: companionCheck.ok,
      ffmpeg: ffmpegInfo,
      ffprobe: ffprobeInfo,
      headlessBrowser: browserInfo,
      hardwareAcceleration: resolved.hardwareAcceleration,
      ...(this.activeDownloadRatio !== undefined ? { downloadProgressRatio: this.activeDownloadRatio } : {}),
      ...(combinedError ? { error: combinedError } : {}),
      checkedAt: new Date().toISOString(),
    };
  }

  async installFromArchive(
    archivePath: string,
    options: InstallToolchainArchiveOptions = {},
  ): Promise<MotionToolchainStatus> {
    const resolvedArchive = path.resolve(archivePath);
    const targetVersion = options.version ?? this.configuredManifest.version;
    const platformBundle = this.configuredManifest.platforms[this.getPlatformKey()];
    const toolchainsDir = this.getToolchainsDir();
    await fs.mkdir(toolchainsDir, { recursive: true });

    this.activeInstallState = 'verifying';
    this.lastInstallError = undefined;
    const stagingDir = path.join(toolchainsDir, `.staging-${targetVersion}-${crypto.randomUUID()}`);

    try {
      options.signal?.throwIfAborted();
      const actualArchiveSha256 = await computeFileSha256(resolvedArchive);
      if (options.expectedSha256 !== undefined) {
        const expected = normalizeExpectedSha256(options.expectedSha256);
        if (actualArchiveSha256.toLowerCase() !== expected) {
          if (options.deleteArchiveOnMismatch) await fs.rm(resolvedArchive, { force: true }).catch(() => {});
          throw new ToolchainIntegrityError(
            `SHA-256 digest mismatch for toolchain archive ${resolvedArchive}: expected ${expected}, got ${actualArchiveSha256}`,
            expected,
            actualArchiveSha256,
          );
        }
      }

      options.onProgress?.(0.96);
      await extractToolchainArchive({
        archivePath: resolvedArchive,
        stagingDir,
        archiveType: options.archiveType,
        signal: options.signal,
        platform: this.platform,
      });

      const exeSuffix = this.platform === 'win32' ? '.exe' : '';
      const ffmpegRel =
        options.ffmpegRelPath ??
        (await findExecutableInDir(stagingDir, (p) => path.posix.basename(p) === `ffmpeg${exeSuffix}`));
      const ffprobeRel =
        options.ffprobeRelPath ??
        (await findExecutableInDir(stagingDir, (p) => path.posix.basename(p) === `ffprobe${exeSuffix}`));
      const chromeRel =
        options.chromeRelPath ??
        (await findExecutableInDir(stagingDir, (p) => {
          const base = path.posix.basename(p);
          return p.includes('.app/Contents/MacOS/') || base === `chrome-headless-shell${exeSuffix}` || base === `chrome${exeSuffix}`;
        }));

      if (!ffmpegRel || !ffprobeRel || !chromeRel) {
        throw new Error(`Extracted toolchain archive is incomplete (ffmpeg=${String(ffmpegRel)}, ffprobe=${String(ffprobeRel)}, browser=${String(chromeRel)})`);
      }

      const stagedFfmpeg = path.join(stagingDir, ffmpegRel);
      const stagedFfprobe = path.join(stagingDir, ffprobeRel);
      const stagedChrome = path.join(stagingDir, chromeRel);

      if (this.platform !== 'win32') {
        await Promise.all([
          fs.chmod(stagedFfmpeg, 0o755).catch(() => {}),
          fs.chmod(stagedFfprobe, 0o755).catch(() => {}),
          fs.chmod(stagedChrome, 0o755).catch(() => {}),
        ]);
      }

      const [ffmpegProbe, ffprobeProbe, browserProbe] = await Promise.all([
        probeFfmpegBinary(stagedFfmpeg, { verifyCodecs: this.verifyFfmpegCodecs, platform: this.platform }),
        probeFfprobeBinary(stagedFfprobe, { platform: this.platform }),
        probeBrowserBinary(stagedChrome, { platform: this.platform }),
      ]);
      if (!ffmpegProbe.ok) throw new Error(`Installed FFmpeg failed validation: ${ffmpegProbe.error}`);
      if (!ffprobeProbe.ok) throw new Error(`Installed FFprobe failed validation: ${ffprobeProbe.error}`);
      if (!browserProbe.ok) throw new Error(`Installed headless browser failed validation: ${browserProbe.error}`);

      const [ffmpegSha256, ffprobeSha256, browserSha256] = await Promise.all([
        computeFileSha256(stagedFfmpeg),
        computeFileSha256(stagedFfprobe),
        computeFileSha256(stagedChrome),
      ]);

      await persistToolchainLicenses({
        versionDir: stagingDir,
        toolchainsRootDir: toolchainsDir,
        manifestVersion: targetVersion,
        ffmpegBuildconfText: ffmpegProbe.buildconfText,
        ffmpegSourceArchiveUrl: platformBundle?.ffmpegSourceArchiveUrl,
        chromiumNoticeUrl: platformBundle?.chromiumNoticeUrl,
        ffmpegLicenseName: platformBundle?.ffmpegLicenseName,
        ffmpegSha256,
        ffprobeSha256,
      });

      const receipt: ManagedToolchainReceipt = {
        schemaVersion: 1,
        version: targetVersion,
        installedAt: new Date().toISOString(),
        archiveSha256: actualArchiveSha256,
        ffmpeg: { relPath: ffmpegRel, sha256: ffmpegSha256, version: ffmpegProbe.version },
        ffprobe: { relPath: ffprobeRel, sha256: ffprobeSha256, version: ffprobeProbe.version },
        headlessBrowser: { relPath: chromeRel, sha256: browserSha256, version: browserProbe.version },
      };
      await fs.writeFile(path.join(stagingDir, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');

      const finalVersionDir = path.join(toolchainsDir, targetVersion);
      const backupDir = path.join(toolchainsDir, `.backup-${targetVersion}-${crypto.randomUUID()}`);
      if (fsSync.existsSync(finalVersionDir)) await fs.rename(finalVersionDir, backupDir);
      await fs.rename(stagingDir, finalVersionDir);
      await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});

      this.activeInstallState = null;
      this.activeDownloadRatio = undefined;
      options.onProgress?.(1);
      return this.getStatus();
    } catch (err) {
      this.activeInstallState = null;
      this.activeDownloadRatio = undefined;
      this.lastInstallError = err instanceof Error ? err.message : String(err);
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  async ensureInstalled(options?: {
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
    forceManaged?: boolean;
  }): Promise<MotionToolchainStatus> {
    if (!options?.forceManaged) {
      const current = await this.getStatus();
      if (current.tierBReady) {
        options?.onProgress?.(1);
        return current;
      }
    }

    const toolchainsDir = this.getToolchainsDir();
    await fs.mkdir(toolchainsDir, { recursive: true });
    this.activeInstallState = 'downloading';
    this.activeDownloadRatio = 0;
    this.lastInstallError = undefined;

    let tempDownloadPath: string | null = null;
    try {
      const manifest = await this.resolveManifest(options?.signal);
      const platformKey = this.getPlatformKey();
      const bundle = manifest.platforms[platformKey];
      if (!bundle) {
        throw new Error(`No managed Motion toolchain bundle declared for platform "${platformKey}" in manifest ${manifest.version}`);
      }

      const ext = bundle.archiveType === 'zip' ? '.zip' : '.tar.gz';
      tempDownloadPath = path.join(toolchainsDir, `.download-${manifest.version}-${crypto.randomUUID()}${ext}`);

      await downloadArchiveWithSha256({
        url: bundle.url,
        destTempPath: tempDownloadPath,
        expectedSha256: bundle.sha256,
        signal: options?.signal,
        onProgress: (ratio) => {
          this.activeDownloadRatio = ratio;
          options?.onProgress?.(ratio);
        },
        fetchImpl: this.fetchImpl,
      });

      return await this.installFromArchive(tempDownloadPath, {
        expectedSha256: bundle.sha256,
        version: manifest.version,
        archiveType: bundle.archiveType,
        ffmpegRelPath: bundle.ffmpegRelPath,
        ffprobeRelPath: bundle.ffprobeRelPath,
        chromeRelPath: bundle.chromeRelPath,
        deleteArchiveOnMismatch: true,
        signal: options?.signal,
        onProgress: options?.onProgress,
      });
    } catch (err) {
      this.activeInstallState = null;
      this.activeDownloadRatio = undefined;
      this.lastInstallError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      if (tempDownloadPath) await fs.rm(tempDownloadPath, { force: true }).catch(() => {});
    }
  }

  async doctor(options: { projectDir?: string } = {}): Promise<MotionDoctorReport> {
    const [status, resolved] = await Promise.all([this.getStatus(), this.resolveToolchainBinaries()]);
    return buildMotionDoctorReport({
      status,
      resolved,
      producerDistDir: this.producerDistDir,
      projectDir: options.projectDir,
    });
  }
}

export { DEFAULT_MOTION_TOOLCHAIN_MANIFEST, ToolchainIntegrityError };
