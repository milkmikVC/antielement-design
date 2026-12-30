#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUTPUT_DIR = path.join(
  DEFAULT_REPO_ROOT,
  'packages',
  'motion-engine',
  '.deploy-runtime',
);

export const REQUIRED_PRODUCER_COMPANIONS = [
  'hyperframe.manifest.json',
  'hyperframe.runtime.iife.js',
  'compileWorker.js',
  'hyperframeLintWorker.js',
  'healthWorkerThread.js',
  'shaderTransitionWorker.js',
];

/**
 * Walks a directory tree (without traversing symlinks) to compute logical byte size
 * and file/symlink counts.
 */
export function sumDirectoryStats(rootDir) {
  let logicalBytes = 0;
  let fileCount = 0;
  let symlinkCount = 0;

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) {
        symlinkCount += 1;
      } else if (lstat.isDirectory()) {
        walk(full);
      } else if (lstat.isFile()) {
        fileCount += 1;
        logicalBytes += lstat.size;
      }
    }
  };
  walk(rootDir);

  return { fileCount, symlinkCount, logicalBytes };
}

/**
 * Strips non-runtime TypeScript declarations, source maps, and test fixture folders
 * from a `pnpm deploy --prod --legacy` directory while preserving all runtime `.js` / `.json`
 * modules, native addons, and `@hyperframes/producer/dist/` companion worker files.
 */
export function pruneNonRuntimeArtifacts(deployedDir) {
  let removedFiles = 0;
  let removedBytes = 0;

  const deployedRootReal = fs.realpathSync(deployedDir);

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) {
        // Remove self-referential cycle symlinks (e.g. `.pnpm/node_modules/@antielement/motion-engine -> ../../../../..`)
        // that cause `@electron/osx-sign` / `fs.cp({ dereference: true })` infinite recursion (`ENAMETOOLONG`).
        let realTarget = null;
        try {
          realTarget = fs.realpathSync(full);
        } catch {
          // Broken symlink — remove cleanly.
          fs.unlinkSync(full);
          removedFiles += 1;
          continue;
        }
        const fullParentReal = fs.realpathSync(path.dirname(full));
        if (
          realTarget === deployedRootReal ||
          fullParentReal === realTarget ||
          fullParentReal.startsWith(realTarget + path.sep)
        ) {
          fs.unlinkSync(full);
          removedFiles += 1;
        }
        continue;
      }
      if (lstat.isDirectory()) {
        if (entry.name === '__test_utils__' || entry.name === '__tests__') {
          const stats = sumDirectoryStats(full);
          removedFiles += stats.fileCount;
          removedBytes += stats.logicalBytes;
          fs.rmSync(full, { recursive: true, force: true });
          continue;
        }
        walk(full);
      } else if (
        entry.name.endsWith('.d.ts') ||
        entry.name.endsWith('.d.mts') ||
        entry.name.endsWith('.d.cts') ||
        entry.name.endsWith('.js.map') ||
        entry.name.endsWith('.mjs.map') ||
        entry.name.endsWith('.cjs.map') ||
        entry.name.endsWith('.d.ts.map')
      ) {
        removedFiles += 1;
        removedBytes += lstat.size;
        fs.unlinkSync(full);
      }
    }
  };

  walk(deployedDir);
  return { removedFiles, removedBytes };
}

/**
 * Materializes an externalized `Resources/motion-engine` directory outside `app.asar`
 * via `pnpm --filter @antielement/motion-engine deploy --prod --legacy`, prunes non-runtime
 * `.d.ts` / `.map` / `__test_utils__` files, copies `THIRD_PARTY_NOTICES.md`, and asserts
 * `verifyProducerCompanionFiles` passes against the deployed `@hyperframes/producer/dist/`.
 */
export async function materializeMotionEngine(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const targetDir = path.resolve(options.targetDir ?? DEFAULT_OUTPUT_DIR);
  const skipBuild = options.skipBuild === true;
  const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

  if (!skipBuild) {
    execFileSync(pnpmBin, ['--filter', '@antielement/shared', 'build'], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
    execFileSync(pnpmBin, ['--filter', '@antielement/motion-engine', 'build'], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
  }

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  // pnpm@11 `deploy --prod --legacy` prunes devDependencies in workspace `node_modules`;
  // re-link frozen lockfile silently in `finally` so local dev/test state stays 100% intact.
  try {
    execFileSync(
      pnpmBin,
      ['--filter', '@antielement/motion-engine', 'deploy', '--prod', '--legacy', targetDir],
      {
        cwd: repoRoot,
        env: { ...process.env, CI: 'true' },
        stdio: 'pipe',
      },
    );
  } finally {
    execFileSync(pnpmBin, ['install', '--frozen-lockfile', '--offline'], {
      cwd: repoRoot,
      env: { ...process.env, CI: 'true' },
      stdio: 'pipe',
    });
  }

  const unprunedStats = sumDirectoryStats(targetDir);
  const prunedReport = pruneNonRuntimeArtifacts(targetDir);

  const noticesSrc = path.join(repoRoot, 'THIRD_PARTY_NOTICES.md');
  if (fs.existsSync(noticesSrc)) {
    fs.copyFileSync(noticesSrc, path.join(targetDir, 'THIRD_PARTY_NOTICES.md'));
  }

  const deployedIndexJs = path.join(targetDir, 'dist', 'index.js');
  const deployedWorkerJs = path.join(targetDir, 'dist', 'motionWorkerEntry.js');
  if (!fs.existsSync(deployedIndexJs)) {
    throw new Error(`Deployed motion-engine entrypoint missing: ${deployedIndexJs}`);
  }
  if (!fs.existsSync(deployedWorkerJs)) {
    throw new Error(`Deployed motionWorkerEntry.js missing: ${deployedWorkerJs}`);
  }

  const deployedProducerDist = fs.realpathSync(
    path.join(targetDir, 'node_modules', '@hyperframes', 'producer', 'dist'),
  );

  const deployedModule = await import(pathToFileURL(deployedIndexJs).href);
  if (typeof deployedModule.verifyProducerCompanionFiles !== 'function') {
    throw new Error(
      `Deployed ${deployedIndexJs} does not export verifyProducerCompanionFiles()`,
    );
  }

  const verification = await deployedModule.verifyProducerCompanionFiles(deployedProducerDist);
  if (!verification.ok) {
    throw new Error(
      `verifyProducerCompanionFiles failed on deployed motion-engine (${deployedProducerDist}): missing ${verification.missingFiles.join(', ')}`,
    );
  }

  const finalStats = sumDirectoryStats(targetDir);
  return {
    targetDir,
    producerDistDir: deployedProducerDist,
    companionFilesVerified: verification.presentFiles,
    unprunedStats,
    prunedReport,
    finalStats,
  };
}

function parseCliArgs(argv) {
  let targetDir = DEFAULT_OUTPUT_DIR;
  let skipBuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      targetDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--out=')) {
      targetDir = path.resolve(arg.slice('--out='.length));
    } else if (arg === '--skip-build') {
      skipBuild = true;
    } else if (!arg.startsWith('-')) {
      targetDir = path.resolve(arg);
    }
  }

  return { targetDir, skipBuild };
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const { targetDir, skipBuild } = parseCliArgs(process.argv.slice(2));
  materializeMotionEngine({ targetDir, skipBuild })
    .then((report) => {
      const mb = (report.finalStats.logicalBytes / (1024 * 1024)).toFixed(2);
      const savedMb = (report.prunedReport.removedBytes / (1024 * 1024)).toFixed(2);
      console.log(
        `[materialize-motion-engine] Materialized ${report.targetDir} (${report.finalStats.fileCount} files, ${mb} MiB; pruned ${report.prunedReport.removedFiles} non-runtime files / ${savedMb} MiB).`,
      );
      console.log(
        `[materialize-motion-engine] Verified all ${report.companionFilesVerified.length} @hyperframes/producer companion files.`,
      );
    })
    .catch((err) => {
      console.error(
        `[materialize-motion-engine] error: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    });
}
