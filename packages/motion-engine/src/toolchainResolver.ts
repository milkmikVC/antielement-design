import {
  type MotionLintIssue,
  type MotionToolchainComponentInfo,
} from '@antielement/shared';
import { scanUnlocalizedRemoteUrls } from './projectInspector.js';
import {
  type CompanionVerificationResult,
  resolveHyperframesRuntimeIifePath,
  verifyProducerCompanionFiles,
} from './runtimeAssets.js';
import { inspectManagedToolchainVersionDir } from './toolchainManagedStore.js';
import {
  discoverSystemBrowserCandidates,
  discoverSystemCliCandidates,
  probeBrowserBinary,
  probeFfmpegBinary,
  probeFfprobeBinary,
  REQUIRED_FFMPEG_ENCODERS,
} from './toolchainProbe.js';
import fs from 'node:fs/promises';

export type MotionToolchainResolutionSource = 'managed' | 'env' | 'system' | 'missing';

export interface ResolvedMotionToolchainBinaries {
  tierBReady: boolean;
  ffmpegPath?: string;
  ffprobePath?: string;
  chromePath?: string;
  sources: {
    ffmpeg: MotionToolchainResolutionSource;
    ffprobe: MotionToolchainResolutionSource;
    headlessBrowser: MotionToolchainResolutionSource;
  };
  hardwareAcceleration: string[];
  missingRequiredCodecs: string[];
  errors: string[];
}

export interface MotionDoctorReport {
  ok: boolean;
  status: import('@antielement/shared').MotionToolchainStatus;
  sources: ResolvedMotionToolchainBinaries['sources'];
  companionVerification: CompanionVerificationResult;
  runtimeIife: {
    available: boolean;
    path?: string;
    sizeBytes?: number;
  };
  codecSupport: {
    requiredEncoders: readonly string[];
    missingRequiredCodecs: string[];
    hardwareAcceleration: string[];
  };
  unlocalizedRemoteUrls?: MotionLintIssue[];
  issues: string[];
}

export async function resolveMotionToolchainBinaries(options: {
  toolchainsDir: string;
  manifestVersion: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  allowSystemFallback: boolean;
  verifyFfmpegCodecs: boolean;
}): Promise<ResolvedMotionToolchainBinaries> {
  const errors: string[] = [];
  let missingRequiredCodecs: string[] = [];
  let hardwareAcceleration: string[] = [];
  const sources: ResolvedMotionToolchainBinaries['sources'] = {
    ffmpeg: 'missing',
    ffprobe: 'missing',
    headlessBrowser: 'missing',
  };

  let ffmpegInfo: MotionToolchainComponentInfo = { installed: false };
  let ffprobeInfo: MotionToolchainComponentInfo = { installed: false };
  let browserInfo: MotionToolchainComponentInfo = { installed: false };

  // (1) Managed ~/.vibit/toolchains/motion/<manifest-version>/ (verified SHA-256 receipt)
  const managed = await inspectManagedToolchainVersionDir({
    toolchainsDir: options.toolchainsDir,
    version: options.manifestVersion,
    verifyFfmpegCodecs: options.verifyFfmpegCodecs,
    platform: options.platform,
  });
  if (managed.tamperError) errors.push(managed.tamperError);
  if (managed.ffmpeg) {
    ffmpegInfo = managed.ffmpeg;
    hardwareAcceleration = managed.ffmpeg.hardwareAcceleration;
    sources.ffmpeg = 'managed';
  }
  if (managed.ffprobe) {
    ffprobeInfo = managed.ffprobe;
    sources.ffprobe = 'managed';
  }
  if (managed.headlessBrowser) {
    browserInfo = managed.headlessBrowser;
    sources.headlessBrowser = 'managed';
  }

  // (2) Explicit env (VIBIT_FFMPEG_PATH, VIBIT_FFPROBE_PATH, VIBIT_CHROME_PATH)
  const envFfmpeg = options.env.VIBIT_FFMPEG_PATH?.trim();
  if (!ffmpegInfo.installed && envFfmpeg) {
    const probe = await probeFfmpegBinary(envFfmpeg, {
      verifyCodecs: options.verifyFfmpegCodecs,
      platform: options.platform,
    });
    if (probe.ok) {
      ffmpegInfo = {
        installed: true,
        executablePath: probe.executablePath,
        version: probe.version,
        sizeBytes: probe.sizeBytes,
      };
      hardwareAcceleration = probe.hardwareAcceleration;
      sources.ffmpeg = 'env';
    } else {
      missingRequiredCodecs = probe.missingRequiredCodecs;
      errors.push(`VIBIT_FFMPEG_PATH invalid: ${probe.error}`);
    }
  }

  const envFfprobe = options.env.VIBIT_FFPROBE_PATH?.trim();
  if (!ffprobeInfo.installed && envFfprobe) {
    const probe = await probeFfprobeBinary(envFfprobe, { platform: options.platform });
    if (probe.ok) {
      ffprobeInfo = {
        installed: true,
        executablePath: probe.executablePath,
        version: probe.version,
        sizeBytes: probe.sizeBytes,
      };
      sources.ffprobe = 'env';
    } else {
      errors.push(`VIBIT_FFPROBE_PATH invalid: ${probe.error}`);
    }
  }

  const envChrome = options.env.VIBIT_CHROME_PATH?.trim();
  if (!browserInfo.installed && envChrome) {
    const probe = await probeBrowserBinary(envChrome, { platform: options.platform });
    if (probe.ok) {
      browserInfo = {
        installed: true,
        executablePath: probe.executablePath,
        version: probe.version,
        sizeBytes: probe.sizeBytes,
      };
      sources.headlessBrowser = 'env';
    } else {
      errors.push(`VIBIT_CHROME_PATH invalid: ${probe.error}`);
    }
  }

  // (3) Verified local system binaries
  if (options.allowSystemFallback) {
    if (!ffmpegInfo.installed && !envFfmpeg) {
      for (const candidate of discoverSystemCliCandidates('ffmpeg', options.env, options.platform)) {
        const probe = await probeFfmpegBinary(candidate, {
          verifyCodecs: options.verifyFfmpegCodecs,
          platform: options.platform,
        });
        if (probe.ok) {
          ffmpegInfo = {
            installed: true,
            executablePath: probe.executablePath,
            version: probe.version,
            sizeBytes: probe.sizeBytes,
          };
          hardwareAcceleration = probe.hardwareAcceleration;
          sources.ffmpeg = 'system';
          break;
        }
        missingRequiredCodecs = probe.missingRequiredCodecs;
      }
    }
    if (!ffprobeInfo.installed && !envFfprobe) {
      for (const candidate of discoverSystemCliCandidates('ffprobe', options.env, options.platform)) {
        const probe = await probeFfprobeBinary(candidate, { platform: options.platform });
        if (probe.ok) {
          ffprobeInfo = {
            installed: true,
            executablePath: probe.executablePath,
            version: probe.version,
            sizeBytes: probe.sizeBytes,
          };
          sources.ffprobe = 'system';
          break;
        }
      }
    }
    if (!browserInfo.installed && !envChrome) {
      for (const candidate of discoverSystemBrowserCandidates(options.env, options.platform)) {
        const probe = await probeBrowserBinary(candidate, { platform: options.platform });
        if (probe.ok) {
          browserInfo = {
            installed: true,
            executablePath: probe.executablePath,
            version: probe.version,
            sizeBytes: probe.sizeBytes,
          };
          sources.headlessBrowser = 'system';
          break;
        }
      }
    }
  }

  return {
    tierBReady: ffmpegInfo.installed && ffprobeInfo.installed && browserInfo.installed,
    ffmpegPath: ffmpegInfo.executablePath,
    ffprobePath: ffprobeInfo.executablePath,
    chromePath: browserInfo.executablePath,
    sources,
    hardwareAcceleration,
    missingRequiredCodecs,
    errors,
  };
}

export async function buildMotionDoctorReport(options: {
  status: import('@antielement/shared').MotionToolchainStatus;
  resolved: ResolvedMotionToolchainBinaries;
  producerDistDir?: string;
  projectDir?: string;
}): Promise<MotionDoctorReport> {
  const companionVerification = await verifyProducerCompanionFiles(options.producerDistDir);
  let runtimeIife: MotionDoctorReport['runtimeIife'] = { available: false };
  try {
    const runtimePath = resolveHyperframesRuntimeIifePath(options.producerDistDir);
    const stat = await fs.stat(runtimePath);
    runtimeIife = { available: true, path: runtimePath, sizeBytes: stat.size };
  } catch {
    runtimeIife = { available: false };
  }

  const unlocalizedRemoteUrls = options.projectDir
    ? await scanUnlocalizedRemoteUrls(await fs.realpath(options.projectDir))
    : undefined;

  const issues: string[] = [...options.resolved.errors];
  if (!companionVerification.ok) {
    issues.push(
      `Missing @hyperframes/producer companion files: ${companionVerification.missingFiles.join(', ')}`,
    );
  }
  if (!options.status.ffmpeg.installed) {
    issues.push('FFmpeg binary is not installed or missing required codecs.');
  }
  if (!options.status.ffprobe.installed) {
    issues.push('FFprobe binary is not installed.');
  }
  if (!options.status.headlessBrowser.installed) {
    issues.push('Headless Chromium/Chrome browser is not installed.');
  }
  if (unlocalizedRemoteUrls && unlocalizedRemoteUrls.length > 0) {
    issues.push(
      `Found ${unlocalizedRemoteUrls.length} unlocalized remote http(s):// URL(s) in project.`,
    );
  }

  return {
    ok: options.status.tierAReady && options.status.tierBReady && issues.length === 0,
    status: options.status,
    sources: options.resolved.sources,
    companionVerification,
    runtimeIife,
    codecSupport: {
      requiredEncoders: REQUIRED_FFMPEG_ENCODERS,
      missingRequiredCodecs: options.resolved.missingRequiredCodecs,
      hardwareAcceleration: options.resolved.hardwareAcceleration,
    },
    ...(unlocalizedRemoteUrls ? { unlocalizedRemoteUrls } : {}),
    issues,
  };
}
