import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getMotionToolchainsDir,
  type MotionInspectResult,
  type MotionRenderFormat,
  type MotionRenderQuality,
  type MotionToolchainStatus,
} from '@antielement/shared';

/**
 * Mandatory `@hyperframes/producer` runtime assets & `worker_threads` companion scripts
 * that MUST remain unflattened alongside Producer's `dist/` directory in packaged
 * `Resources/motion-engine/` deployments (Plan Section 4.5.1).
 */
export const PRODUCER_REQUIRED_COMPANION_FILES = [
  'hyperframe.manifest.json',
  'hyperframe.runtime.iife.js',
  'compileWorker.js',
  'hyperframeLintWorker.js',
  'healthWorkerThread.js',
  'shaderTransitionWorker.js',
] as const;

export type ProducerCompanionFileName = (typeof PRODUCER_REQUIRED_COMPANION_FILES)[number];

export interface CompanionVerificationResult {
  ok: boolean;
  producerDistDir: string;
  presentFiles: ProducerCompanionFileName[];
  missingFiles: ProducerCompanionFileName[];
}

/**
 * Verifies that an externalized `@hyperframes/producer` `dist/` directory retains all 6
 * companion runtime & worker scripts required for clean packaged execution.
 */
export async function verifyProducerCompanionFiles(
  producerDistDir: string,
): Promise<CompanionVerificationResult> {
  const resolvedDir = path.resolve(producerDistDir);
  const presentFiles: ProducerCompanionFileName[] = [];
  const missingFiles: ProducerCompanionFileName[] = [];

  await Promise.all(
    PRODUCER_REQUIRED_COMPANION_FILES.map(async (fileName) => {
      try {
        const stat = await fs.stat(path.join(resolvedDir, fileName));
        if (stat.isFile()) {
          presentFiles.push(fileName);
        } else {
          missingFiles.push(fileName);
        }
      } catch {
        missingFiles.push(fileName);
      }
    }),
  );

  presentFiles.sort();
  missingFiles.sort();
  return {
    ok: missingFiles.length === 0,
    producerDistDir: resolvedDir,
    presentFiles,
    missingFiles,
  };
}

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
  signal?: AbortSignal;
}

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
 * Returns a baseline uninitialized `MotionToolchainStatus` snapshot pointing to
 * `~/.vibit/toolchains/motion` before Stage 1 `ManagedToolchainManager` probes binaries.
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
