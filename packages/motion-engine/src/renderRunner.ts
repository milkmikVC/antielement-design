import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MotionRenderFormat, MotionRenderQuality } from '@antielement/shared';
import type { MotionWorkerIpcEvent, MotionWorkerRenderRequest } from './motionWorkerEntry.js';
import { validateRenderDimensions } from './outputScaler.js';
import { terminateProcessTree, terminateProcessTreeSync } from './processTree.js';
import { resolveMotionWorkerEntryPath } from './runtimeAssets.js';
import { ManagedToolchainManager } from './toolchainManager.js';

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
  ffmpegPath?: string;
  ffprobePath?: string;
  chromePath?: string;
  homeDir?: string;
  workerEntryPath?: string;
  nodeExecutablePath?: string;
  workerEnv?: NodeJS.ProcessEnv;
}

export interface MotionEngineRenderResult {
  outputFilePath: string;
  outputBytes: number;
  durationMs: number;
  renderedFrames: number;
  width: number;
  height: number;
  fps?: number;
  durationSec?: number;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error('Motion render cancelled via AbortSignal');
  err.name = 'AbortError';
  return err;
}

/**
 * Spawns an isolated Node / `ELECTRON_RUN_AS_NODE=1` worker subprocess running
 * `dist/motionWorkerEntry.js` to execute a `@hyperframes/producer` render job.
 *
 * Guarantees:
 * - Streams JSON IPC progress (`{ progressRatio, renderedFrames, totalFrames }`) to `onProgress`.
 * - On `AbortSignal` cancellation or parent process exit, terminates the entire worker +
 *   headless Chrome + FFmpeg process tree cleanly with zero leaked processes.
 */
export async function renderProject(
  options: MotionEngineRenderOptions,
): Promise<MotionEngineRenderResult> {
  options.signal?.throwIfAborted();
  validateRenderDimensions({
    width: options.width,
    height: options.height,
    format: options.format,
  });

  let ffmpegPath = options.ffmpegPath;
  let ffprobePath = options.ffprobePath;
  let chromePath = options.chromePath;

  if (!ffmpegPath || !ffprobePath || !chromePath) {
    const toolchain = new ManagedToolchainManager({ homeDir: options.homeDir });
    const resolved = await toolchain.resolveToolchainBinaries();
    ffmpegPath = ffmpegPath ?? resolved.ffmpegPath;
    ffprobePath = ffprobePath ?? resolved.ffprobePath;
    chromePath = chromePath ?? resolved.chromePath;
  }

  if (!ffmpegPath || !ffprobePath || !chromePath) {
    const missing = [
      !ffmpegPath ? 'ffmpeg' : null,
      !ffprobePath ? 'ffprobe' : null,
      !chromePath ? 'headlessBrowser' : null,
    ]
      .filter(Boolean)
      .join(', ');
    const err = new Error(
      `RUNTIME_NOT_INSTALLED: Tier B Motion toolchain is missing required components (${missing}).`,
    );
    (err as Error & { code?: string }).code = 'RUNTIME_NOT_INSTALLED';
    throw err;
  }

  const workerEntryPath = path.resolve(
    options.workerEntryPath ?? resolveMotionWorkerEntryPath(),
  );
  const tempReqDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-motion-render-req-'));
  const requestFilePath = path.join(tempReqDir, `request-${crypto.randomUUID()}.json`);

  const workerReq: MotionWorkerRenderRequest = {
    projectDir: path.resolve(options.projectDir),
    outputFilePath: path.resolve(options.outputFilePath),
    ...(options.compositionId ? { compositionId: options.compositionId } : {}),
    ...(options.entryFile ? { entryFile: options.entryFile } : {}),
    format: options.format,
    quality: options.quality,
    fps: options.fps,
    width: options.width,
    height: options.height,
    ...(options.audioCodec ? { audioCodec: options.audioCodec } : {}),
    ffmpegPath: path.resolve(ffmpegPath),
    ffprobePath: path.resolve(ffprobePath),
    chromePath: path.resolve(chromePath),
  };

  await fs.writeFile(requestFilePath, JSON.stringify(workerReq), {
    encoding: 'utf8',
    mode: 0o600,
  });

  const execPath = options.nodeExecutablePath ?? process.execPath;
  const isElectronRuntime =
    Boolean(process.versions.electron) ||
    path.basename(execPath).toLowerCase().includes('electron');

  const childEnv: NodeJS.ProcessEnv = {
    ...(options.workerEnv ?? process.env),
    ...(isElectronRuntime ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    HYPERFRAMES_FFMPEG_PATH: workerReq.ffmpegPath,
    HYPERFRAMES_FFPROBE_PATH: workerReq.ffprobePath,
  };

  try {
    options.signal?.throwIfAborted();

    return await new Promise<MotionEngineRenderResult>((resolve, reject) => {
      const child = spawn(execPath, [workerEntryPath, '--request-file', requestFilePath], {
        cwd: tempReqDir,
        env: childEnv,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      });

      const childPid = child.pid ?? 0;
      let settled = false;
      let resultEvent: Extract<MotionWorkerIpcEvent, { type: 'result' }> | null = null;
      let workerErrorMsg: string | null = null;
      let stderrTail = '';
      let stdoutBuffer = '';

      const onParentExit = () => {
        if (childPid > 0) {
          terminateProcessTreeSync(childPid);
        }
      };
      process.once('exit', onParentExit);

      const handleWorkerEvent = (evt: MotionWorkerIpcEvent) => {
        if (evt.type === 'progress') {
          options.onProgress?.({
            progressRatio: evt.progressRatio,
            ...(evt.renderedFrames !== undefined ? { renderedFrames: evt.renderedFrames } : {}),
            ...(evt.totalFrames !== undefined ? { totalFrames: evt.totalFrames } : {}),
          });
        } else if (evt.type === 'result') {
          resultEvent = evt;
        } else if (evt.type === 'error') {
          workerErrorMsg = evt.message;
        }
      };

      child.on('message', (msg: unknown) => {
        if (msg && typeof msg === 'object' && 'type' in msg) {
          handleWorkerEvent(msg as MotionWorkerIpcEvent);
        }
      });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdoutBuffer += chunk;
        let newlineIdx: number;
        while ((newlineIdx = stdoutBuffer.indexOf('\n')) !== -1) {
          const line = stdoutBuffer.slice(0, newlineIdx).trim();
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          if (!line.startsWith('{')) continue;
          try {
            const parsed = JSON.parse(line) as MotionWorkerIpcEvent;
            if (parsed && typeof parsed.type === 'string') {
              handleWorkerEvent(parsed);
            }
          } catch {
            // Non-JSON log line
          }
        }
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-8192);
      });

      let abortCleaningPromise: Promise<void> | null = null;
      const onAbort = () => {
        if (abortCleaningPromise) return;
        try {
          child.stdin?.end();
        } catch {
          // Ignore broken pipe
        }
        abortCleaningPromise = (
          childPid > 0 ? terminateProcessTree(childPid) : Promise.resolve()
        ).finally(() => {
          if (!settled) {
            settled = true;
            cleanupListeners();
            reject(createAbortError(options.signal));
          }
        });
      };

      const cleanupListeners = () => {
        process.removeListener('exit', onParentExit);
        options.signal?.removeEventListener('abort', onAbort);
      };

      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      child.on('error', (spawnErr) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(spawnErr);
      });

      child.on('close', (code, signalName) => {
        if (abortCleaningPromise) {
          return;
        }
        if (settled) return;
        settled = true;
        cleanupListeners();

        // Ensure zero lingering grandchild processes in the worker's process group
        const finalize = async () => {
          if (childPid > 0) {
            await terminateProcessTree(childPid, { graceMs: 100 }).catch(() => {});
          }
          if (code === 0 && resultEvent) {
            options.onProgress?.({
              progressRatio: 1,
              renderedFrames: resultEvent.renderedFrames,
              totalFrames: resultEvent.renderedFrames,
            });
            resolve({
              outputFilePath: resultEvent.outputFilePath,
              outputBytes: resultEvent.outputBytes,
              durationMs: resultEvent.durationMs,
              renderedFrames: resultEvent.renderedFrames,
              width: resultEvent.width,
              height: resultEvent.height,
              ...(resultEvent.fps !== undefined ? { fps: resultEvent.fps } : {}),
              ...(resultEvent.durationSec !== undefined
                ? { durationSec: resultEvent.durationSec }
                : {}),
            });
            return;
          }
          const detail =
            workerErrorMsg ??
            (stderrTail.trim() || `Worker exited with code=${String(code)}, signal=${String(signalName)}`);
          const failureErr = new Error(`Motion render worker failed: ${detail}`);
          const codeMatch = /^\[([A-Z0-9_]+)\]/.exec(detail);
          if (codeMatch?.[1]) {
            (failureErr as Error & { code?: string }).code = codeMatch[1];
          }
          reject(failureErr);
        };
        void finalize();
      });
    });
  } finally {
    await fs.rm(tempReqDir, { recursive: true, force: true }).catch(() => {});
  }
}
