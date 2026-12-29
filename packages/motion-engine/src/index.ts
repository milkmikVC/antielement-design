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
