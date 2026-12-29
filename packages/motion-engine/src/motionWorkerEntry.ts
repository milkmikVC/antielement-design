import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MotionRenderFormat, MotionRenderQuality } from '@antielement/shared';
import { closeBrowserPool, killTrackedProcesses } from '@hyperframes/engine';
import { outputResolutionForSize } from '@hyperframes/parsers';
import {
  createConsoleLogger,
  createRenderJob,
  executeRenderJob,
  resolveConfig,
} from '@hyperframes/producer';
import {
  computeOutputBytes,
  mapRenderFormat,
  maybeRemuxAudioTrack,
  packDirectoryToStoreZip,
  resolveAuthoredCompositionSize,
  resolveCompositionEntryFile,
  toEngineConfigFps,
  unwrapTemplateSubCompositionHtml,
} from './motionWorkerHelpers.js';
import {
  rescalePngSequenceDirectoryIfNeeded,
  rescaleRenderedMediaIfNeeded,
  type VerifiedRenderedOutputDimensions,
  validateRenderDimensions,
  verifyRenderedOutputTruthGate,
} from './outputScaler.js';
import { verifyProducerCompanionFilesSync } from './runtimeAssets.js';
import { validateMacOsBrowserBundle } from './toolchainProbe.js';

export interface MotionWorkerRenderRequest {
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
  ffmpegPath: string;
  ffprobePath: string;
  chromePath: string;
}

export type MotionWorkerIpcEvent =
  | {
      type: 'companion-check';
      producerDistDir: string;
      nodeVersion: string;
      electronVersion: string | null;
    }
  | {
      type: 'progress';
      progressRatio: number;
      renderedFrames?: number;
      totalFrames?: number;
      stage: string;
      message?: string;
    }
  | {
      type: 'result';
      ok: true;
      outputFilePath: string;
      outputBytes: number;
      durationMs: number;
      renderedFrames: number;
      width: number;
      height: number;
      fps?: number;
      durationSec?: number;
    }
  | {
      type: 'error';
      ok: false;
      message: string;
      cancelled?: boolean;
    };

function sendWorkerEvent(event: MotionWorkerIpcEvent): void {
  if (typeof process.send === 'function' && process.connected) {
    try {
      process.send(event);
      return;
    } catch {
      // Fallback to stdout JSON line if IPC channel closed
    }
  }
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function parseWorkerCliArgs(argv: string[]): MotionWorkerRenderRequest {
  let requestJson: string | null = null;
  let requestFile: string | null = null;
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--request' && argv[i + 1]) {
      requestJson = argv[i + 1]!;
      i += 1;
    } else if (argv[i] === '--request-file' && argv[i + 1]) {
      requestFile = argv[i + 1]!;
      i += 1;
    }
  }
  const raw = requestFile ? fsSync.readFileSync(requestFile, 'utf8') : requestJson;
  if (!raw) {
    throw new Error('Usage: motionWorkerEntry.js --request-file <path> | --request <json>');
  }
  const parsed = JSON.parse(raw) as MotionWorkerRenderRequest & { outputPath?: string };
  if (!parsed.outputFilePath && parsed.outputPath) {
    parsed.outputFilePath = parsed.outputPath;
  }
  return parsed;
}

async function runMotionWorker(): Promise<void> {
  const startedAtMs = Date.now();
  const req = parseWorkerCliArgs(process.argv);

  // 1. Preflight all 6 @hyperframes/producer companion & worker_threads files
  const companionCheck = verifyProducerCompanionFilesSync();
  if (!companionCheck.ok) {
    throw new Error(
      `Missing @hyperframes/producer companion files in ${companionCheck.producerDistDir}: ${companionCheck.missingFiles.join(', ')}`,
    );
  }

  sendWorkerEvent({
    type: 'companion-check',
    producerDistDir: companionCheck.producerDistDir,
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron ?? null,
  });

  // 2. Fail-closed managed toolchain verification + canonical HyperFrames env wiring
  if (!req.ffmpegPath || !fsSync.existsSync(req.ffmpegPath)) {
    throw new Error(`[ManagedToolchain] Configured ffmpegPath does not exist: ${String(req.ffmpegPath)}`);
  }
  if (!req.ffprobePath || !fsSync.existsSync(req.ffprobePath)) {
    throw new Error(`[ManagedToolchain] Configured ffprobePath does not exist: ${String(req.ffprobePath)}`);
  }
  if (!req.chromePath || !fsSync.existsSync(req.chromePath)) {
    throw new Error(`[ManagedToolchain] Configured chromePath does not exist: ${String(req.chromePath)}`);
  }
  const macBundleCheck = await validateMacOsBrowserBundle(req.chromePath);
  if (!macBundleCheck.ok) {
    throw new Error(`[ManagedToolchain] ${macBundleCheck.error}`);
  }

  process.env.HYPERFRAMES_FFMPEG_PATH = req.ffmpegPath;
  process.env.HYPERFRAMES_FFPROBE_PATH = req.ffprobePath;

  const abortController = new AbortController();
  let shuttingDown = false;
  const triggerAbortShutdown = (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    abortController.abort(new Error(reason));
    killTrackedProcesses();
    void closeBrowserPool().catch(() => {});
  };

  process.on('SIGTERM', () => triggerAbortShutdown('Worker received SIGTERM'));
  process.on('SIGINT', () => triggerAbortShutdown('Worker received SIGINT'));
  process.on('disconnect', () => triggerAbortShutdown('Worker IPC disconnected'));
  process.stdin.on('end', () => triggerAbortShutdown('Parent stdin lifeline closed'));
  process.stdin.on('close', () => triggerAbortShutdown('Parent stdin closed'));
  process.stdin.resume();

  // 3. Always normalize realpath before linting/compiling (Stage 0.5 Finding #8)
  const realProjectDir = await fs.realpath(req.projectDir);
  const resolvedEntryFile = await resolveCompositionEntryFile(
    realProjectDir,
    req.compositionId,
    req.entryFile,
  );
  const entryHtml = await fs.readFile(path.join(realProjectDir, resolvedEntryFile), 'utf8');

  // If rendering a standalone `<template>`-wrapped sub-composition directly (e.g. `compositions/scene.html`
  // exported as `webm-alpha`, `mov-prores4444`, or `mp4`), unwrap `<template>` into a transparent-body
  // sibling HTML wrapper so Chromium renders live DOM with transparent backdrop instead of an inert `<template>`.
  const unwrappedHtml = unwrapTemplateSubCompositionHtml(entryHtml);
  const authoredSize = resolveAuthoredCompositionSize(entryHtml, unwrappedHtml);

  // Upfront dimension, 4:2:0 evenness, and aspect ratio compatibility guard before launching Chromium
  validateRenderDimensions({
    width: req.width,
    height: req.height,
    format: req.format,
    authoredWidth: authoredSize.width,
    authoredHeight: authoredSize.height,
  });

  let entryFile = resolvedEntryFile;
  let tempUnwrappedEntryAbs: string | null = null;
  if (unwrappedHtml) {
    const entryDirRel = path.posix.dirname(resolvedEntryFile);
    const tempFileName = `__vibit_subcomp_entry_${process.pid}_${Date.now()}.html`;
    const tempEntryRel =
      entryDirRel === '.' ? tempFileName : `${entryDirRel}/${tempFileName}`;
    tempUnwrappedEntryAbs = path.join(realProjectDir, ...tempEntryRel.split('/'));
    await fs.writeFile(tempUnwrappedEntryAbs, unwrappedHtml, 'utf8');
    entryFile = tempEntryRel;
  }

  const outputResolutionDecision =
    req.width > 0 &&
    req.height > 0 &&
    (req.width !== authoredSize.width || req.height !== authoredSize.height)
      ? outputResolutionForSize({
          compositionWidth: authoredSize.width,
          compositionHeight: authoredSize.height,
          width: req.width,
          height: req.height,
        })
      : { ok: true as const, outputResolution: undefined };

  const { producerFormat, proresProfile } = mapRenderFormat(req.format);
  const outputFilePath = path.resolve(req.outputFilePath);
  const isZipPngSequence =
    req.format === 'png-sequence' && outputFilePath.toLowerCase().endsWith('.zip');
  let tempPngSeqStagingDir: string | null = null;
  let renderTargetPath = outputFilePath;

  if (isZipPngSequence) {
    await fs.mkdir(path.dirname(outputFilePath), { recursive: true });
    tempPngSeqStagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-pngseq-stage-'));
    renderTargetPath = tempPngSeqStagingDir;
  } else if (req.format === 'png-sequence') {
    await fs.mkdir(outputFilePath, { recursive: true });
  } else {
    await fs.mkdir(path.dirname(outputFilePath), { recursive: true });
  }

  // CRITICAL (Stage 0.5 Finding #7): Disable idle browser pooling in one-shot worker subprocesses!
  const producerConfig = resolveConfig({
    fps: toEngineConfigFps(req.fps),
    quality: req.quality,
    chromePath: req.chromePath,
    enableBrowserPool: false,
  });

  const job = createRenderJob({
    fps: req.fps,
    quality: req.quality,
    format: producerFormat,
    ...(proresProfile ? { proresProfile } : {}),
    ...(outputResolutionDecision.ok && outputResolutionDecision.outputResolution
      ? { outputResolution: outputResolutionDecision.outputResolution }
      : {}),
    strictness: 'best-effort',
    entryFile,
    producerConfig,
    logger: createConsoleLogger('warn'),
  });

  let lastProgressPct = -1;
  let lastStage = '';
  let verifiedOutput: VerifiedRenderedOutputDimensions;
  try {
    await executeRenderJob(
      job,
      realProjectDir,
      renderTargetPath,
      (updatedJob, message) => {
        const pct = updatedJob.progress;
        const renderedFrames =
          updatedJob.framesRendered ??
          (updatedJob.stageProgress?.code === 'capture' ? updatedJob.stageProgress.done : undefined);
        const totalFrames =
          updatedJob.totalFrames ??
          (updatedJob.stageProgress?.code === 'capture' ? updatedJob.stageProgress.total : undefined);

        if (pct !== lastProgressPct || updatedJob.currentStage !== lastStage) {
          lastProgressPct = pct;
          lastStage = updatedJob.currentStage;
          sendWorkerEvent({
            type: 'progress',
            progressRatio: Math.max(0, Math.min(1, pct / 100)),
            ...(renderedFrames !== undefined ? { renderedFrames } : {}),
            ...(totalFrames !== undefined ? { totalFrames } : {}),
            stage: updatedJob.currentStage,
            message,
          });
        }
      },
      abortController.signal,
    );

    if (req.format === 'png-sequence') {
      const pngDir = tempPngSeqStagingDir ?? outputFilePath;
      await rescalePngSequenceDirectoryIfNeeded({
        directoryPath: pngDir,
        targetWidth: req.width,
        targetHeight: req.height,
        ffmpegPath: req.ffmpegPath,
        signal: abortController.signal,
      });
      verifiedOutput = await verifyRenderedOutputTruthGate({
        outputFilePath,
        pngSequenceDir: pngDir,
        format: req.format,
        expectedWidth: req.width,
        expectedHeight: req.height,
        expectedFps: req.fps,
        ffprobePath: req.ffprobePath,
      });
      if (isZipPngSequence && tempPngSeqStagingDir) {
        await packDirectoryToStoreZip(tempPngSeqStagingDir, outputFilePath);
      }
    } else {
      await rescaleRenderedMediaIfNeeded({
        outputFilePath,
        format: req.format,
        quality: req.quality,
        targetWidth: req.width,
        targetHeight: req.height,
        audioCodec: req.audioCodec,
        ffmpegPath: req.ffmpegPath,
        ffprobePath: req.ffprobePath,
        signal: abortController.signal,
      });
      await maybeRemuxAudioTrack({
        outputFilePath,
        format: req.format,
        audioCodec: req.audioCodec,
        ffmpegPath: req.ffmpegPath,
        ffprobePath: req.ffprobePath,
        signal: abortController.signal,
      });
      verifiedOutput = await verifyRenderedOutputTruthGate({
        outputFilePath,
        format: req.format,
        expectedWidth: req.width,
        expectedHeight: req.height,
        expectedFps: req.fps,
        ffprobePath: req.ffprobePath,
      });
    }
  } finally {
    if (tempUnwrappedEntryAbs) {
      await fs.rm(tempUnwrappedEntryAbs, { force: true }).catch(() => {});
    }
    if (tempPngSeqStagingDir) {
      await fs.rm(tempPngSeqStagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const outputBytes = await computeOutputBytes(outputFilePath);
  const renderedFrames =
    job.framesRendered ?? job.totalFrames ?? job.perfSummary?.totalFrames ?? 0;

  await closeBrowserPool().catch(() => {});

  sendWorkerEvent({
    type: 'result',
    ok: true,
    outputFilePath,
    outputBytes,
    durationMs: Math.max(1, Date.now() - startedAtMs),
    renderedFrames,
    width: verifiedOutput.width,
    height: verifiedOutput.height,
    ...(verifiedOutput.fps !== undefined ? { fps: verifiedOutput.fps } : {}),
    ...(verifiedOutput.durationSec !== undefined ? { durationSec: verifiedOutput.durationSec } : {}),
  });
}

const isDirectWorkerExecution =
  Boolean(process.argv[1]) &&
  fsSync.existsSync(process.argv[1]!) &&
  fsSync.realpathSync(process.argv[1]!) ===
    fsSync.realpathSync(fileURLToPath(import.meta.url));

if (isDirectWorkerExecution) {
  runMotionWorker()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      killTrackedProcesses();
      sendWorkerEvent({
        type: 'error',
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
      process.exit(1);
    });
}
