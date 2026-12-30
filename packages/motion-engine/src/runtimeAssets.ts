import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
 * Resolves the `@hyperframes/producer` `dist/` directory via ESM `import.meta.resolve`.
 * Note: `@hyperframes/producer` does not export `./package.json`, so resolving its main
 * entrypoint (`dist/index.js`) is the canonical way to locate `dist/`.
 */
export function resolveProducerDistDir(): string {
  if (typeof import.meta.resolve === 'function') {
    const producerEntryPath = fileURLToPath(import.meta.resolve('@hyperframes/producer'));
    return path.dirname(producerEntryPath);
  }
  const req = createRequire(import.meta.url);
  return path.dirname(req.resolve('@hyperframes/producer'));
}

/**
 * Resolves the root directory of `@antielement/motion-engine` whether executing from
 * `src/*.ts` (Vitest) or compiled `dist/*.js` (Node / externalized `Resources/motion-engine`).
 */
export function resolveMotionEngineDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '..');
}

/**
 * Resolves the compiled `dist/motionWorkerEntry.js` script used to run isolated
 * `@hyperframes/producer` render jobs in a child Node / `ELECTRON_RUN_AS_NODE=1` process.
 */
export function resolveMotionWorkerEntryPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const sameDirCandidate = path.join(currentDir, 'motionWorkerEntry.js');
  if (fsSync.existsSync(sameDirCandidate)) {
    return sameDirCandidate;
  }
  const distCandidate = path.resolve(currentDir, '..', 'dist', 'motionWorkerEntry.js');
  if (fsSync.existsSync(distCandidate)) {
    return distCandidate;
  }
  return distCandidate;
}

/**
 * Synchronously verifies that an externalized `@hyperframes/producer` `dist/` directory
 * retains all 6 companion runtime & worker scripts required for clean packaged execution.
 */
export function verifyProducerCompanionFilesSync(
  producerDistDir?: string,
): CompanionVerificationResult {
  const resolvedDir = path.resolve(producerDistDir ?? resolveProducerDistDir());
  const presentFiles: ProducerCompanionFileName[] = [];
  const missingFiles: ProducerCompanionFileName[] = [];

  for (const fileName of PRODUCER_REQUIRED_COMPANION_FILES) {
    try {
      const stat = fsSync.statSync(path.join(resolvedDir, fileName));
      if (stat.isFile() && stat.size > 0) {
        presentFiles.push(fileName);
      } else {
        missingFiles.push(fileName);
      }
    } catch {
      missingFiles.push(fileName);
    }
  }

  presentFiles.sort();
  missingFiles.sort();
  return {
    ok: missingFiles.length === 0,
    producerDistDir: resolvedDir,
    presentFiles,
    missingFiles,
  };
}

/**
 * Verifies that an externalized `@hyperframes/producer` `dist/` directory retains all 6
 * companion runtime & worker scripts required for clean packaged execution.
 */
export async function verifyProducerCompanionFiles(
  producerDistDir?: string,
): Promise<CompanionVerificationResult> {
  const resolvedDir = path.resolve(producerDistDir ?? resolveProducerDistDir());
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

/**
 * Resolves the absolute filesystem path to `hyperframe.runtime.iife.js` inside
 * `@hyperframes/producer/dist/` (served by Daemon's `/api/video-motion/runtime/hyperframe.runtime.iife.js`).
 */
export function resolveHyperframesRuntimeIifePath(producerDistDir?: string): string {
  const distDir = path.resolve(producerDistDir ?? resolveProducerDistDir());
  const runtimePath = path.join(distDir, 'hyperframe.runtime.iife.js');
  if (!fsSync.existsSync(runtimePath)) {
    throw new Error(
      `Missing hyperframe.runtime.iife.js in @hyperframes/producer dist directory: ${distDir}`,
    );
  }
  return runtimePath;
}

/**
 * Reads `hyperframe.runtime.iife.js` as a UTF-8 string for Daemon HTTP runtime hosting.
 */
export async function readHyperframesRuntimeIife(producerDistDir?: string): Promise<string> {
  const runtimePath = resolveHyperframesRuntimeIifePath(producerDistDir);
  return fs.readFile(runtimePath, 'utf8');
}

/**
 * Reads `hyperframe.runtime.iife.js` as a raw Buffer for Daemon HTTP runtime hosting.
 */
export async function readHyperframesRuntimeIifeBuffer(producerDistDir?: string): Promise<Buffer> {
  const runtimePath = resolveHyperframesRuntimeIifePath(producerDistDir);
  return fs.readFile(runtimePath);
}
