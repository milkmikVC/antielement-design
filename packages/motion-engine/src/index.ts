import {
  getMotionToolchainsDir,
  type MotionInspectResult,
  type MotionToolchainStatus,
} from '@antielement/shared';
import {
  extractAudioWaveformPeaks,
  type MotionMediaProbeResult,
  probeMediaWithFfprobe,
  trimOrTranscodeMedia,
  type TrimOrTranscodeMediaOptions,
  type TrimOrTranscodeMediaResult,
  verifyWebmAlphaPixels,
  type VerifyWebmAlphaOptions,
  type WebmAlphaVerificationResult,
} from './mediaTools.js';
import {
  inspectProject,
  type MotionProjectInspectInput,
  scanUnlocalizedRemoteUrls,
} from './projectInspector.js';
import {
  type MotionEngineRenderOptions,
  type MotionEngineRenderResult,
  renderProject,
} from './renderRunner.js';
import {
  type CompanionVerificationResult,
  PRODUCER_REQUIRED_COMPANION_FILES,
  type ProducerCompanionFileName,
  readHyperframesRuntimeIife,
  readHyperframesRuntimeIifeBuffer,
  resolveHyperframesRuntimeIifePath,
  resolveMotionEngineDir,
  resolveMotionWorkerEntryPath,
  resolveProducerDistDir,
  verifyProducerCompanionFiles,
  verifyProducerCompanionFilesSync,
} from './runtimeAssets.js';
import {
  DEFAULT_MOTION_TOOLCHAIN_MANIFEST,
  type MotionToolchainManifest,
  type MotionToolchainPlatformBundle,
  ToolchainIntegrityError,
} from './toolchainArchive.js';
import {
  type InstallToolchainArchiveOptions,
  ManagedToolchainManager,
  type ManagedToolchainManagerOptions,
  type MotionDoctorReport,
  type MotionToolchainResolutionSource,
  type ResolvedMotionToolchainBinaries,
} from './toolchainManager.js';
import {
  computeFileSha256,
  probeBrowserBinary,
  probeFfmpegBinary,
  probeFfprobeBinary,
  REQUIRED_FFMPEG_DECODERS,
  REQUIRED_FFMPEG_ENCODERS,
  validateMacOsBrowserBundle,
} from './toolchainProbe.js';

export type MotionEngineInspectOptions = MotionProjectInspectInput;

export interface ManagedMotionToolchainProvider {
  getStatus(): Promise<MotionToolchainStatus>;
  ensureInstalled(options?: {
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
  }): Promise<MotionToolchainStatus>;
}

export interface MotionEngineDriver {
  readonly toolchain: ManagedMotionToolchainProvider;
  inspectProject(options: MotionEngineInspectOptions): Promise<MotionInspectResult>;
  renderProject(options: MotionEngineRenderOptions): Promise<MotionEngineRenderResult>;
  readHyperframesRuntimeIife(): Promise<string>;
  probeMediaWithFfprobe(filePath: string, ffprobePath?: string): Promise<MotionMediaProbeResult>;
  extractAudioWaveformPeaks(
    filePath: string,
    ffmpegPath?: string,
    bucketCount?: number,
  ): Promise<number[]>;
  trimOrTranscodeMedia(options: TrimOrTranscodeMediaOptions): Promise<TrimOrTranscodeMediaResult>;
}

/**
 * Creates a production `MotionEngineDriver` wired to a `ManagedToolchainManager`
 * rooted at `~/.vibit/toolchains/motion` (or custom `homeDir`).
 */
export function createMotionEngineDriver(
  options: ManagedToolchainManagerOptions = {},
): MotionEngineDriver & { readonly toolchain: ManagedToolchainManager } {
  const toolchain = new ManagedToolchainManager(options);
  return {
    toolchain,
    inspectProject: (inspectOpts) =>
      inspectProject({
        homeDir: options.homeDir,
        ...inspectOpts,
      }),
    renderProject: (renderOpts) =>
      renderProject({
        homeDir: options.homeDir,
        ...renderOpts,
      }),
    readHyperframesRuntimeIife: () => readHyperframesRuntimeIife(),
    probeMediaWithFfprobe: async (filePath, ffprobePathOverride) => {
      const ffprobePath =
        ffprobePathOverride ?? (await toolchain.resolveToolchainBinaries()).ffprobePath;
      if (!ffprobePath) {
        const err = new Error(
          'RUNTIME_NOT_INSTALLED: Tier B Motion toolchain is missing ffprobe.',
        );
        (err as Error & { code?: string }).code = 'RUNTIME_NOT_INSTALLED';
        throw err;
      }
      return probeMediaWithFfprobe(filePath, ffprobePath);
    },
    extractAudioWaveformPeaks: async (filePath, ffmpegPathOverride, bucketCount) => {
      const ffmpegPath =
        ffmpegPathOverride ?? (await toolchain.resolveToolchainBinaries()).ffmpegPath;
      if (!ffmpegPath) {
        const err = new Error(
          'RUNTIME_NOT_INSTALLED: Tier B Motion toolchain is missing ffmpeg.',
        );
        (err as Error & { code?: string }).code = 'RUNTIME_NOT_INSTALLED';
        throw err;
      }
      return extractAudioWaveformPeaks(filePath, ffmpegPath, bucketCount);
    },
    trimOrTranscodeMedia: async (trimOpts) => {
      let ffmpegPath = trimOpts.ffmpegPath;
      let ffprobePath = trimOpts.ffprobePath;
      if (!ffmpegPath || !ffprobePath) {
        const resolved = await toolchain.resolveToolchainBinaries();
        ffmpegPath = ffmpegPath || resolved.ffmpegPath || '';
        ffprobePath = ffprobePath ?? resolved.ffprobePath;
      }
      if (!ffmpegPath) {
        const err = new Error(
          'RUNTIME_NOT_INSTALLED: Tier B Motion toolchain is missing ffmpeg.',
        );
        (err as Error & { code?: string }).code = 'RUNTIME_NOT_INSTALLED';
        throw err;
      }
      return trimOrTranscodeMedia({
        ...trimOpts,
        ffmpegPath,
        ...(ffprobePath ? { ffprobePath } : {}),
      });
    },
  };
}

/**
 * Returns a baseline uninitialized `MotionToolchainStatus` snapshot pointing to
 * `~/.vibit/toolchains/motion` before `ManagedToolchainManager` probes binaries.
 */
export function createInitialMotionToolchainStatus(homeDir?: string): MotionToolchainStatus {
  return {
    tierAReady: true,
    tierBReady: false,
    state: 'not-installed',
    toolchainsDir: getMotionToolchainsDir(homeDir),
    ffmpeg: { installed: false },
    ffprobe: { installed: false },
    headlessBrowser: { installed: false },
    checkedAt: new Date().toISOString(),
  };
}

export {
  type CompanionVerificationResult,
  computeFileSha256,
  DEFAULT_MOTION_TOOLCHAIN_MANIFEST,
  extractAudioWaveformPeaks,
  inspectProject,
  type InstallToolchainArchiveOptions,
  ManagedToolchainManager,
  type ManagedToolchainManagerOptions,
  type MotionDoctorReport,
  type MotionEngineRenderOptions,
  type MotionEngineRenderResult,
  type MotionMediaProbeResult,
  type MotionToolchainManifest,
  type MotionToolchainPlatformBundle,
  type MotionToolchainResolutionSource,
  probeBrowserBinary,
  probeFfmpegBinary,
  probeFfprobeBinary,
  probeMediaWithFfprobe,
  PRODUCER_REQUIRED_COMPANION_FILES,
  type ProducerCompanionFileName,
  readHyperframesRuntimeIife,
  readHyperframesRuntimeIifeBuffer,
  renderProject,
  REQUIRED_FFMPEG_DECODERS,
  REQUIRED_FFMPEG_ENCODERS,
  type ResolvedMotionToolchainBinaries,
  resolveHyperframesRuntimeIifePath,
  resolveMotionEngineDir,
  resolveMotionWorkerEntryPath,
  resolveProducerDistDir,
  scanUnlocalizedRemoteUrls,
  ToolchainIntegrityError,
  trimOrTranscodeMedia,
  type TrimOrTranscodeMediaOptions,
  type TrimOrTranscodeMediaResult,
  validateMacOsBrowserBundle,
  verifyProducerCompanionFiles,
  verifyProducerCompanionFilesSync,
  verifyWebmAlphaPixels,
  type VerifyWebmAlphaOptions,
  type WebmAlphaVerificationResult,
};
