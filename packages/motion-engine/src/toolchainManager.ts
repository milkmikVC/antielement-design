import crypto from 'node:crypto';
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
  isMultiComponentToolchainBundle,
  type MotionToolchainComponentId,
  type MotionToolchainComponentSpec,
  type MotionToolchainManifest,
  type MotionToolchainMultiComponentPlatformBundle,
  normalizeExpectedSha256,
  ToolchainIntegrityError,
} from './toolchainArchive.js';
import {
  findExecutableInDir,
  inspectManagedToolchainVersionDir,
  type ManagedToolchainComponentArchiveReceipt,
  resolveSafeStagedRelPath,
  verifyAndCommitStagedToolchain,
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

const REQUIRED_COMPONENT_IDS: readonly MotionToolchainComponentId[] = [
  'ffmpeg',
  'ffprobe',
  'chrome',
];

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

  private resolvedManifestVersion?: string;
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

  private getEffectiveManifestVersion(): string {
    return this.resolvedManifestVersion ?? this.configuredManifest.version;
  }

  private async resolveManifest(signal?: AbortSignal): Promise<MotionToolchainManifest> {
    if (!this.manifestUrl) return this.configuredManifest;
    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    const res = await fetchFn(this.manifestUrl, { signal });
    if (!res.ok) {
      throw new Error(
        `Failed to fetch Motion toolchain manifest from ${this.manifestUrl} (HTTP ${res.status})`,
      );
    }
    const parsed = (await res.json()) as MotionToolchainManifest;
    if (!parsed || typeof parsed.version !== 'string' || !parsed.platforms) {
      throw new Error(`Invalid Motion toolchain manifest payload at ${this.manifestUrl}`);
    }
    this.resolvedManifestVersion = parsed.version;
    return parsed;
  }

  resolveToolchainBinaries(): Promise<ResolvedMotionToolchainBinaries> {
    return resolveMotionToolchainBinaries({
      toolchainsDir: this.getToolchainsDir(),
      manifestVersion: this.getEffectiveManifestVersion(),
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
        version: this.getEffectiveManifestVersion(),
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
      return {
        installed: true,
        executablePath: execPath,
        version: probed.version,
        sizeBytes: probed.sizeBytes,
      };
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

    const isReady = resolved.tierBReady && companionCheck.ok;
    const combinedError = isReady
      ? undefined
      : (this.lastInstallError ??
        (resolved.errors.length > 0 ? resolved.errors.join('; ') : undefined));
    const state: MotionToolchainInstallState = this.activeInstallState
      ? this.activeInstallState
      : isReady
        ? 'ready'
        : combinedError
          ? 'error'
          : 'not-installed';

    return {
      tierAReady: companionCheck.ok,
      tierBReady: isReady,
      state,
      toolchainsDir: this.getToolchainsDir(),
      motionEngineDir: resolveMotionEngineDir(),
      companionFilesVerified: companionCheck.ok,
      ffmpeg: ffmpegInfo,
      ffprobe: ffprobeInfo,
      headlessBrowser: browserInfo,
      hardwareAcceleration: resolved.hardwareAcceleration,
      ...(this.activeDownloadRatio !== undefined
        ? { downloadProgressRatio: this.activeDownloadRatio }
        : {}),
      ...(combinedError ? { error: combinedError } : {}),
      checkedAt: new Date().toISOString(),
    };
  }

  async installFromArchive(
    archivePath: string,
    options: InstallToolchainArchiveOptions = {},
  ): Promise<MotionToolchainStatus> {
    const resolvedArchive = path.resolve(archivePath);
    const targetVersion = options.version ?? this.getEffectiveManifestVersion();
    const platformBundle = this.configuredManifest.platforms[this.getPlatformKey()];
    const toolchainsDir = this.getToolchainsDir();
    await fs.mkdir(toolchainsDir, { recursive: true });

    this.activeInstallState = 'verifying';
    this.lastInstallError = undefined;
    const stagingDir = path.join(
      toolchainsDir,
      `.staging-${targetVersion}-${crypto.randomUUID()}`,
    );

    try {
      options.signal?.throwIfAborted();
      const actualArchiveSha256 = await computeFileSha256(resolvedArchive);
      if (options.expectedSha256 !== undefined) {
        const expected = normalizeExpectedSha256(options.expectedSha256);
        if (actualArchiveSha256.toLowerCase() !== expected) {
          if (options.deleteArchiveOnMismatch) {
            await fs.rm(resolvedArchive, { force: true }).catch(() => {});
          }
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
        (await findExecutableInDir(
          stagingDir,
          (p) => path.posix.basename(p) === `ffmpeg${exeSuffix}`,
        ));
      const ffprobeRel =
        options.ffprobeRelPath ??
        (await findExecutableInDir(
          stagingDir,
          (p) => path.posix.basename(p) === `ffprobe${exeSuffix}`,
        ));
      const chromeRel =
        options.chromeRelPath ??
        (await findExecutableInDir(stagingDir, (p) => {
          const base = path.posix.basename(p);
          return (
            p.includes('.app/Contents/MacOS/') ||
            base === `chrome-headless-shell${exeSuffix}` ||
            base === `chrome${exeSuffix}`
          );
        }));

      if (!ffmpegRel || !ffprobeRel || !chromeRel) {
        throw new Error(
          `Extracted toolchain archive is incomplete (ffmpeg=${String(ffmpegRel)}, ffprobe=${String(ffprobeRel)}, browser=${String(chromeRel)})`,
        );
      }

      await verifyAndCommitStagedToolchain({
        stagingDir,
        toolchainsDir,
        targetVersion,
        archiveSha256: actualArchiveSha256,
        ffmpegRel,
        ffprobeRel,
        chromeRel,
        platform: this.platform,
        verifyFfmpegCodecs: this.verifyFfmpegCodecs,
        platformBundle,
        signal: options.signal,
        onProgress: options.onProgress,
      });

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

  private async installMultiComponentBundle(options: {
    toolchainsDir: string;
    targetVersion: string;
    bundle: MotionToolchainMultiComponentPlatformBundle;
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
  }): Promise<MotionToolchainStatus> {
    const byId = new Map<MotionToolchainComponentId, MotionToolchainComponentSpec>();
    for (const comp of options.bundle.components) {
      normalizeExpectedSha256(comp.sha256);
      byId.set(comp.id, comp);
    }
    for (const reqId of REQUIRED_COMPONENT_IDS) {
      if (!byId.has(reqId)) {
        throw new Error(
          `Motion toolchain manifest ${options.targetVersion} is missing required component "${reqId}"`,
        );
      }
    }

    const orderedSpecs = REQUIRED_COMPONENT_IDS.map((id) => byId.get(id)!);
    const allSizesKnown = orderedSpecs.every(
      (c) => typeof c.sizeBytes === 'number' && c.sizeBytes > 0,
    );
    const totalDeclaredBytes = allSizesKnown
      ? orderedSpecs.reduce((acc, c) => acc + (c.sizeBytes ?? 0), 0)
      : 0;
    const weights = orderedSpecs.map((c) =>
      allSizesKnown ? (c.sizeBytes ?? 0) / totalDeclaredBytes : 1 / orderedSpecs.length,
    );

    const stagingDir = path.join(
      options.toolchainsDir,
      `.staging-${options.targetVersion}-${crypto.randomUUID()}`,
    );
    const componentReceipts: ManagedToolchainComponentArchiveReceipt[] = [];
    const stagedRelById = new Map<MotionToolchainComponentId, string>();
    let bundledBrowserLicensePath: string | undefined;

    try {
      await fs.mkdir(stagingDir, { recursive: true });
      let completedWeight = 0;

      for (let i = 0; i < orderedSpecs.length; i += 1) {
        const spec = orderedSpecs[i]!;
        const weight = weights[i]!;
        options.signal?.throwIfAborted();

        const ext = spec.archiveType === 'zip' ? '.zip' : '.tar.gz';
        const partPath = path.join(stagingDir, `.download-${spec.id}${ext}.part`);
        const dlRes = await downloadArchiveWithSha256({
          url: spec.url,
          destTempPath: partPath,
          expectedSha256: spec.sha256,
          expectedBytes: spec.sizeBytes,
          signal: options.signal,
          onProgress: (subRatio) => {
            const normalizedSub = Math.min(1, subRatio / 0.95);
            const combined = Math.min(0.92, 0.92 * (completedWeight + weight * normalizedSub));
            this.activeDownloadRatio = combined;
            options.onProgress?.(combined);
          },
          fetchImpl: this.fetchImpl,
        });

        componentReceipts.push({
          id: spec.id,
          url: spec.url,
          archiveSha256: dlRes.sha256,
          bytesWritten: dlRes.bytesWritten,
          version: spec.version,
          license: spec.license,
        });

        const componentExtractDir = path.join(stagingDir, 'components', spec.id);
        await extractToolchainArchive({
          archivePath: partPath,
          stagingDir: componentExtractDir,
          archiveType: spec.archiveType,
          signal: options.signal,
          platform: this.platform,
        });
        await fs.rm(partPath, { force: true }).catch(() => {});

        const safeInnerRel = resolveSafeStagedRelPath(componentExtractDir, spec.executableRelPath);
        stagedRelById.set(spec.id, path.join('components', spec.id, safeInnerRel));

        if (spec.id === 'chrome' && spec.licenseRelPath) {
          const safeLicRel = resolveSafeStagedRelPath(componentExtractDir, spec.licenseRelPath);
          bundledBrowserLicensePath = path.join(componentExtractDir, safeLicRel);
        }

        completedWeight += weight;
        const postExtractRatio = Math.min(0.95, 0.92 * completedWeight + 0.01 * (i + 1));
        this.activeDownloadRatio = postExtractRatio;
        options.onProgress?.(postExtractRatio);
      }

      this.activeInstallState = 'verifying';
      const combinedArchiveDigest = crypto
        .createHash('sha256')
        .update(componentReceipts.map((r) => `${r.id}:${r.archiveSha256}`).join('|'))
        .digest('hex');

      await verifyAndCommitStagedToolchain({
        stagingDir,
        toolchainsDir: options.toolchainsDir,
        targetVersion: options.targetVersion,
        archiveSha256: combinedArchiveDigest,
        ffmpegRel: stagedRelById.get('ffmpeg')!,
        ffprobeRel: stagedRelById.get('ffprobe')!,
        chromeRel: stagedRelById.get('chrome')!,
        platform: this.platform,
        verifyFfmpegCodecs: this.verifyFfmpegCodecs,
        platformBundle: options.bundle,
        bundledBrowserLicensePath,
        componentReceipts,
        componentSpecs: orderedSpecs,
        signal: options.signal,
        onProgress: options.onProgress,
      });

      this.activeInstallState = null;
      this.activeDownloadRatio = undefined;
      options.onProgress?.(1);
      return this.getStatus();
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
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
        throw new Error(
          `No managed Motion toolchain bundle declared for platform "${platformKey}" in manifest ${manifest.version}`,
        );
      }

      if (isMultiComponentToolchainBundle(bundle)) {
        return await this.installMultiComponentBundle({
          toolchainsDir,
          targetVersion: manifest.version,
          bundle,
          signal: options?.signal,
          onProgress: options?.onProgress,
        });
      }

      const ext = bundle.archiveType === 'zip' ? '.zip' : '.tar.gz';
      tempDownloadPath = path.join(
        toolchainsDir,
        `.download-${manifest.version}-${crypto.randomUUID()}${ext}`,
      );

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
    const [status, resolved] = await Promise.all([
      this.getStatus(),
      this.resolveToolchainBinaries(),
    ]);
    return buildMotionDoctorReport({
      status,
      resolved,
      producerDistDir: this.producerDistDir,
      projectDir: options.projectDir,
    });
  }
}

export { DEFAULT_MOTION_TOOLCHAIN_MANIFEST, ToolchainIntegrityError };
