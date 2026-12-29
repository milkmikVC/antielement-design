import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

export interface ManagedMotionToolchainProvider {
  getStatus(): Promise<MotionToolchainStatus>;
  ensureInstalled(options?: {
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
  }): Promise<MotionToolchainStatus>;
}

/**
 * Dependency-injected driver contract matching `@antielement/motion-engine` 1:1.
 * Allows Daemon to build & test hermetically in Stage 1 and seamlessly adopt
 * `worker-engine`'s full `ManagedToolchainManager` + Producer worker in Stage 2.
 */
export interface MotionEngineDriver {
  readonly toolchain: ManagedMotionToolchainProvider;
  inspectProject(options: MotionEngineInspectOptions): Promise<MotionInspectResult>;
  renderProject(options: MotionEngineRenderOptions): Promise<MotionEngineRenderResult>;
}

let cachedRuntimeIifeFilePath: string | null | undefined;

/**
 * Resolves `hyperframe.runtime.iife.js` on disk (preferring `@hyperframes/producer` or
 * `@hyperframes/core/runtime`), falling back to `@hyperframes/core/runtime-script`'s
 * in-memory prebuilt bundle string so packaged & workspace modes both work 100%.
 */
export function resolveHyperframesRuntimeSource():
  | { kind: 'file'; filePath: string }
  | { kind: 'inline'; content: string } {
  if (cachedRuntimeIifeFilePath === undefined) {
    cachedRuntimeIifeFilePath = null;
    const candidates: string[] = [];
    try {
      const producerEntry = fileURLToPath(import.meta.resolve('@hyperframes/producer'));
      candidates.push(path.join(path.dirname(producerEntry), 'hyperframe.runtime.iife.js'));
    } catch {
      // @hyperframes/producer is externalized into motion-engine when not directly linked
    }
    try {
      const coreRuntime = fileURLToPath(import.meta.resolve('@hyperframes/core/runtime'));
      candidates.push(coreRuntime);
    } catch {
      // Fallback to inline runtime-script below
    }
    for (const candidate of candidates) {
      if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
        cachedRuntimeIifeFilePath = candidate;
        break;
      }
    }
  }
  if (cachedRuntimeIifeFilePath && fsSync.existsSync(cachedRuntimeIifeFilePath)) {
    return { kind: 'file', filePath: cachedRuntimeIifeFilePath };
  }
  return { kind: 'inline', content: getHyperframeRuntimeScript() };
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

async function tryLoadWorkspaceMotionEngineDriver(
  homeDir?: string,
): Promise<MotionEngineDriver | null> {
  try {
    const specifier = '@antielement/motion-engine';
    const mod = (await import(specifier)) as Record<string, unknown>;
    if (typeof mod.createMotionEngineDriver === 'function') {
      return (mod.createMotionEngineDriver as (opts?: { homeDir?: string }) => MotionEngineDriver)({
        homeDir,
      });
    }
  } catch {
    // Not linked into daemon package during Stage 1 isolated workspace execution
  }
  return null;
}

/**
 * Default fallback `MotionEngineDriver` used when no custom driver is injected into `startDaemon`.
 * Probes managed `~/.vibit/toolchains/motion` / explicit `VIBIT_*` env overrides and delegates to
 * `@antielement/motion-engine` automatically if `createMotionEngineDriver` is present.
 */
export function createDefaultMotionEngineDriver(options?: {
  homeDir?: string;
}): MotionEngineDriver {
  const homeDir = options?.homeDir;
  let dynamicDriverPromise: Promise<MotionEngineDriver | null> | null = null;

  const getDynamicDriver = (): Promise<MotionEngineDriver | null> => {
    if (!dynamicDriverPromise) {
      dynamicDriverPromise = tryLoadWorkspaceMotionEngineDriver(homeDir);
    }
    return dynamicDriverPromise;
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
        const dynamic = await getDynamicDriver();
        if (dynamic) {
          return dynamic.toolchain.getStatus();
        }
        return buildFallbackStatus();
      },
      async ensureInstalled(installOpts): Promise<MotionToolchainStatus> {
        const dynamic = await getDynamicDriver();
        if (dynamic) {
          return dynamic.toolchain.ensureInstalled(installOpts);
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
            'Managed Tier B motion toolchain installer is not configured in fallback mode. Set VIBIT_FFMPEG_PATH, VIBIT_FFPROBE_PATH, and VIBIT_CHROME_PATH or connect @antielement/motion-engine.',
          checkedAt: new Date().toISOString(),
        };
      },
    },
    async inspectProject(inspectOpts): Promise<MotionInspectResult> {
      const dynamic = await getDynamicDriver();
      if (dynamic) {
        return dynamic.inspectProject(inspectOpts);
      }
      return {
        ok: true,
        revision: 1,
        issues: [],
        editabilitySummary: {
          directCount: 0,
          splittableCount: 0,
          scriptBoundCount: 0,
        },
      };
    },
    async renderProject(renderOpts): Promise<MotionEngineRenderResult> {
      const dynamic = await getDynamicDriver();
      if (dynamic) {
        return dynamic.renderProject(renderOpts);
      }
      const status = await buildFallbackStatus();
      throw createRuntimeNotInstalledError(status);
    },
  };
}
