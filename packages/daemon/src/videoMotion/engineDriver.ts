import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getHyperframeRuntimeScript } from '@hyperframes/core/runtime-script';
import {
  getMotionToolchainsDir,
  type MotionInspectResult,
  type MotionRenderFormat,
  type MotionRenderQuality,
  type MotionToolchainComponentInfo,
  type MotionToolchainStatus,
} from '@antielement/shared';
import { createRuntimeNotInstalledError } from './errors.js';

export const PRODUCER_REQUIRED_COMPANION_FILES = [
  'hyperframe.manifest.json',
  'hyperframe.runtime.iife.js',
  'compileWorker.js',
  'hyperframeLintWorker.js',
  'healthWorkerThread.js',
  'shaderTransitionWorker.js',
] as const;

export interface MotionEngineRenderOptions {
  projectDir: string;
  outputFilePath: string;
  compositionId?: string;
  entryFile?: string;
  format: MotionRenderFormat;
  quality: MotionRenderQuality;
  fps: number;
  width: number;
  height: number;
  audioCodec?: 'aac' | 'pcm_s24le' | 'none';
  signal?: AbortSignal;
  onProgress?: (event: {
    progressRatio: number;
    renderedFrames?: number;
    totalFrames?: number;
  }) => void;
}

export interface MotionEngineRenderResult {
  outputFilePath: string;
  outputBytes: number;
  durationMs: number;
  renderedFrames: number;
}

export interface MotionEngineInspectOptions {
  projectDir: string;
  visualSweep?: boolean;
  sampleCount?: number;
  timestamps?: number[];
  signal?: AbortSignal;
}

export interface MotionMediaProbeInfo {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
  sizeBytes: number;
}

export interface MotionTrimOrTranscodeOptions {
  inputPath: string;
  outputPath: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  trimStartSec?: number;
  durationSec?: number;
  loudnorm?: boolean;
  signal?: AbortSignal;
}

export interface MotionTrimOrTranscodeResult {
  outputPath: string;
  outputBytes: number;
  durationSec: number;
}

export interface ManagedMotionToolchainProvider {
  getStatus(): Promise<MotionToolchainStatus>;
  ensureInstalled(options?: {
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
  }): Promise<MotionToolchainStatus>;
}

/**
 * Live driver contract bridging Daemon to `@antielement/motion-engine` across
 * both monorepo workspaces and externalized `Resources/motion-engine` Electron builds.
 */
export interface MotionEngineDriver {
  readonly toolchain: ManagedMotionToolchainProvider;
  inspectProject(options: MotionEngineInspectOptions): Promise<MotionInspectResult>;
  renderProject(options: MotionEngineRenderOptions): Promise<MotionEngineRenderResult>;
  readHyperframesRuntimeIife?(): Promise<string>;
  probeMediaWithFfprobe?(filePath: string, ffprobePath?: string): Promise<MotionMediaProbeInfo>;
  extractAudioWaveformPeaks?(
    filePath: string,
    ffmpegPath?: string,
    bucketCount?: number,
  ): Promise<number[]>;
  trimOrTranscodeMedia?(
    options: MotionTrimOrTranscodeOptions,
  ): Promise<MotionTrimOrTranscodeResult>;
}

interface LoadedMotionEngineModule {
  createMotionEngineDriver?: (opts?: { homeDir?: string }) => MotionEngineDriver;
  resolveHyperframesRuntimeIifePath?: () => string;
  readHyperframesRuntimeIife?: () => Promise<string>;
  probeMediaWithFfprobe?: (filePath: string, ffprobePath: string) => Promise<MotionMediaProbeInfo>;
  extractAudioWaveformPeaks?: (
    filePath: string,
    ffmpegPath: string,
    bucketCount?: number,
  ) => Promise<number[]>;
  trimOrTranscodeMedia?: (
    opts: MotionTrimOrTranscodeOptions & { ffmpegPath: string },
  ) => Promise<MotionTrimOrTranscodeResult>;
}

/**
 * Enumerates candidate externalized and workspace `motion-engine` directories in priority order:
 * 1. `VIBIT_MOTION_ENGINE_DIR` explicit override;
 * 2. Packaged Electron `path.join(process.resourcesPath, 'motion-engine')`;
 * 3. Monorepo workspace `packages/motion-engine` relative to Daemon or `process.cwd()`.
 */
export function resolveMotionEngineRootCandidates(): string[] {
  const candidates: string[] = [];
  const envDir = process.env.VIBIT_MOTION_ENGINE_DIR?.trim();
  if (envDir) {
    candidates.push(path.resolve(envDir));
  }

  const procWithRes = process as NodeJS.Process & { resourcesPath?: string };
  if (typeof procWithRes.resourcesPath === 'string' && procWithRes.resourcesPath.trim()) {
    candidates.push(path.join(procWithRes.resourcesPath, 'motion-engine'));
  }

  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    // From packages/daemon/{src,dist}/videoMotion -> packages/motion-engine
    candidates.push(path.resolve(currentDir, '../../../motion-engine'));
    // From apps/desktop/out/main -> packages/motion-engine (electron-vite dev/preview)
    candidates.push(path.resolve(currentDir, '../../../../packages/motion-engine'));
  } catch {
    // Ignore non-file import.meta.url environments
  }

  candidates.push(path.resolve(process.cwd(), 'packages/motion-engine'));
  candidates.push(path.resolve(process.cwd(), '../../packages/motion-engine'));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const dir of candidates) {
    if (!seen.has(dir)) {
      seen.add(dir);
      unique.push(dir);
    }
  }
  return unique;
}

function findRuntimeIifeFromEngineRoot(engineRootDir: string): string | null {
  const direct = path.join(
    engineRootDir,
    'node_modules',
    '@hyperframes',
    'producer',
    'dist',
    'hyperframe.runtime.iife.js',
  );
  if (fsSync.existsSync(direct) && fsSync.statSync(direct).isFile()) {
    return direct;
  }
  const pkgJson = path.join(engineRootDir, 'package.json');
  if (fsSync.existsSync(pkgJson)) {
    try {
      const req = createRequire(pkgJson);
      const producerEntry = req.resolve('@hyperframes/producer');
      const resolved = path.join(path.dirname(producerEntry), 'hyperframe.runtime.iife.js');
      if (fsSync.existsSync(resolved) && fsSync.statSync(resolved).isFile()) {
        return resolved;
      }
    } catch {
      // Producer not linked under this candidate directory
    }
  }
  return null;
}

/**
 * Resolves `hyperframe.runtime.iife.js` on disk (preferring externalized
 * `Resources/motion-engine` or workspace `@antielement/motion-engine`'s `@hyperframes/producer`),
 * falling back to `@hyperframes/core/runtime-script` only if disk files are absent.
 */
export function resolveHyperframesRuntimeSource():
  | { kind: 'file'; filePath: string }
  | { kind: 'inline'; content: string } {
  for (const engineRoot of resolveMotionEngineRootCandidates()) {
    const found = findRuntimeIifeFromEngineRoot(engineRoot);
    if (found) {
      return { kind: 'file', filePath: found };
    }
  }

  const localCandidates: string[] = [];
  try {
    const producerEntry = fileURLToPath(import.meta.resolve('@hyperframes/producer'));
    localCandidates.push(path.join(path.dirname(producerEntry), 'hyperframe.runtime.iife.js'));
  } catch {
    // @hyperframes/producer lives in motion-engine
  }
  try {
    const coreRuntime = fileURLToPath(import.meta.resolve('@hyperframes/core/runtime'));
    localCandidates.push(coreRuntime);
  } catch {
    // Fallback to inline runtime-script below
  }
  for (const candidate of localCandidates) {
    if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
      return { kind: 'file', filePath: candidate };
    }
  }
  return { kind: 'inline', content: getHyperframeRuntimeScript() };
}

let cachedEngineModulePromise: {
  cacheKey: string;
  promise: Promise<LoadedMotionEngineModule | null>;
} | null = null;

export async function loadMotionEngineModule(): Promise<LoadedMotionEngineModule | null> {
  const cacheKey = process.env.VIBIT_MOTION_ENGINE_DIR?.trim() ?? '__default__';
  if (cachedEngineModulePromise && cachedEngineModulePromise.cacheKey === cacheKey) {
    return cachedEngineModulePromise.promise;
  }

  const loadPromise = (async (): Promise<LoadedMotionEngineModule | null> => {
    for (const engineRoot of resolveMotionEngineRootCandidates()) {
      const distEntry = path.join(engineRoot, 'dist', 'index.js');
      const srcEntry = path.join(engineRoot, 'src', 'index.ts');
      const entryToImport = fsSync.existsSync(distEntry)
        ? distEntry
        : fsSync.existsSync(srcEntry)
          ? srcEntry
          : null;
      if (!entryToImport) {
        continue;
      }
      try {
        const mod = (await import(
          /* @vite-ignore */ pathToFileURL(entryToImport).href
        )) as LoadedMotionEngineModule;
        if (typeof mod.createMotionEngineDriver === 'function') {
          return mod;
        }
      } catch {
        // Try next candidate if e.g. uncompiled .ts cannot be loaded in plain Node
      }
    }

    try {
      const bareSpecifier = ['@antielement', 'motion-engine'].join('/');
      const mod = (await import(/* @vite-ignore */ bareSpecifier)) as LoadedMotionEngineModule;
      if (typeof mod.createMotionEngineDriver === 'function') {
        return mod;
      }
    } catch {
      // Externalized motion-engine unavailable
    }
    return null;
  })();

  cachedEngineModulePromise = { cacheKey, promise: loadPromise };
  return loadPromise;
}

async function probeBinaryComponent(
  explicitPath: string | undefined,
): Promise<MotionToolchainComponentInfo> {
  if (!explicitPath || !explicitPath.trim()) {
    return { installed: false };
  }
  const resolved = path.resolve(explicitPath.trim());
  try {
    const stat = await fs.stat(resolved);
    if (stat.isFile()) {
      return {
        installed: true,
        executablePath: resolved,
        sizeBytes: stat.size,
      };
    }
  } catch {
    // Missing binary
  }
  return { installed: false };
}

/**
 * Default production `MotionEngineDriver` used by `startDaemon`.
 * Dynamically binds to `@antielement/motion-engine` from either packaged Electron
 * `path.join(process.resourcesPath, 'motion-engine')` or the workspace package,
 * exposing `ManagedToolchainManager`, `renderProject`, `inspectProject`,
 * `readHyperframesRuntimeIife`, `probeMediaWithFfprobe`, `extractAudioWaveformPeaks`,
 * and `trimOrTranscodeMedia` with zero stub gaps.
 */
export function createDefaultMotionEngineDriver(options?: {
  homeDir?: string;
}): MotionEngineDriver {
  const homeDir = options?.homeDir;
  let liveDriverPromise: Promise<MotionEngineDriver | null> | null = null;

  const getLiveDriver = (): Promise<MotionEngineDriver | null> => {
    if (!liveDriverPromise) {
      liveDriverPromise = loadMotionEngineModule().then((mod) =>
        mod?.createMotionEngineDriver ? mod.createMotionEngineDriver({ homeDir }) : null,
      );
    }
    return liveDriverPromise;
  };

  const buildFallbackStatus = async (): Promise<MotionToolchainStatus> => {
    const toolchainsDir = getMotionToolchainsDir(homeDir);
    const [ffmpeg, ffprobe, headlessBrowser] = await Promise.all([
      probeBinaryComponent(process.env.VIBIT_FFMPEG_PATH),
      probeBinaryComponent(process.env.VIBIT_FFPROBE_PATH),
      probeBinaryComponent(process.env.VIBIT_CHROME_PATH),
    ]);
    const tierBReady = ffmpeg.installed && ffprobe.installed && headlessBrowser.installed;
    return {
      tierAReady: true,
      tierBReady,
      state: tierBReady ? 'ready' : 'not-installed',
      toolchainsDir,
      companionFilesVerified: resolveHyperframesRuntimeSource().kind === 'file',
      ffmpeg,
      ffprobe,
      headlessBrowser,
      checkedAt: new Date().toISOString(),
    };
  };

  return {
    toolchain: {
      async getStatus(): Promise<MotionToolchainStatus> {
        const live = await getLiveDriver();
        if (live) {
          return live.toolchain.getStatus();
        }
        return buildFallbackStatus();
      },
      async ensureInstalled(installOpts): Promise<MotionToolchainStatus> {
        const live = await getLiveDriver();
        if (live) {
          return live.toolchain.ensureInstalled(installOpts);
        }
        const current = await buildFallbackStatus();
        if (current.tierBReady) {
          installOpts?.onProgress?.(1);
          return current;
        }
        return {
          ...current,
          state: 'error',
          error:
            'Managed Tier B motion toolchain installer is unavailable because motion-engine could not be loaded.',
          checkedAt: new Date().toISOString(),
        };
      },
    },
    async inspectProject(inspectOpts): Promise<MotionInspectResult> {
      const live = await getLiveDriver();
      if (live) {
        return live.inspectProject(inspectOpts);
      }
      const status = await buildFallbackStatus();
      throw createRuntimeNotInstalledError(status);
    },
    async renderProject(renderOpts): Promise<MotionEngineRenderResult> {
      const live = await getLiveDriver();
      if (live) {
        return live.renderProject(renderOpts);
      }
      const status = await buildFallbackStatus();
      throw createRuntimeNotInstalledError(status);
    },
    async readHyperframesRuntimeIife(): Promise<string> {
      const live = await getLiveDriver();
      if (live?.readHyperframesRuntimeIife) {
        return live.readHyperframesRuntimeIife();
      }
      const src = resolveHyperframesRuntimeSource();
      return src.kind === 'file' ? fs.readFile(src.filePath, 'utf8') : src.content;
    },
    async probeMediaWithFfprobe(filePath, ffprobePath): Promise<MotionMediaProbeInfo> {
      const live = await getLiveDriver();
      if (live?.probeMediaWithFfprobe) {
        return live.probeMediaWithFfprobe(filePath, ffprobePath);
      }
      const status = await buildFallbackStatus();
      throw createRuntimeNotInstalledError(status);
    },
    async extractAudioWaveformPeaks(filePath, ffmpegPath, bucketCount): Promise<number[]> {
      const live = await getLiveDriver();
      if (live?.extractAudioWaveformPeaks) {
        return live.extractAudioWaveformPeaks(filePath, ffmpegPath, bucketCount);
      }
      const status = await buildFallbackStatus();
      throw createRuntimeNotInstalledError(status);
    },
    async trimOrTranscodeMedia(trimOpts): Promise<MotionTrimOrTranscodeResult> {
      const live = await getLiveDriver();
      if (live?.trimOrTranscodeMedia) {
        return live.trimOrTranscodeMedia(trimOpts);
      }
      const status = await buildFallbackStatus();
      throw createRuntimeNotInstalledError(status);
    },
  };
}
