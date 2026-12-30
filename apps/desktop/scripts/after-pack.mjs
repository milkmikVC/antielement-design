import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY_RUNTIME_SRC = path.resolve(
  __dirname,
  '../../../packages/motion-engine/.deploy-runtime',
);

const KEEP_MAC_LOCALES = new Set(['en.lproj', 'zh_CN.lproj']);
const KEEP_WIN_LOCALES = new Set(['en-US.pak', 'zh-CN.pak']);

const REQUIRED_PRODUCER_COMPANIONS = [
  'hyperframe.manifest.json',
  'hyperframe.runtime.iife.js',
  'compileWorker.js',
  'hyperframeLintWorker.js',
  'healthWorkerThread.js',
  'shaderTransitionWorker.js',
];

async function stageAndVerifyMotionEngine(resourcesDir, targetPlatform) {
  if (!fsSync.existsSync(DEPLOY_RUNTIME_SRC)) {
    throw new Error(
      `[after-pack] Missing materialized motion-engine runtime at ${DEPLOY_RUNTIME_SRC}. Run "pnpm --filter @antielement/desktop motion:materialize" before packaging.`,
    );
  }

  const destMotionEngineDir = path.join(resourcesDir, 'motion-engine');
  await fs.rm(destMotionEngineDir, { recursive: true, force: true });
  await fs.mkdir(resourcesDir, { recursive: true });

  if (targetPlatform === 'win32') {
    // Dereference pnpm symlinks/junctions on Windows so NSIS packs plain directories.
    await fs.cp(DEPLOY_RUNTIME_SRC, destMotionEngineDir, {
      recursive: true,
      dereference: true,
    });
  } else {
    // Preserve relative pnpm symlinks verbatim on macOS/Linux prior to codesign.
    await fs.cp(DEPLOY_RUNTIME_SRC, destMotionEngineDir, {
      recursive: true,
      verbatimSymlinks: true,
    });
  }

  for (const relEntry of ['dist/index.js', 'dist/motionWorkerEntry.js']) {
    const absEntry = path.join(destMotionEngineDir, relEntry);
    if (!fsSync.existsSync(absEntry)) {
      throw new Error(`[after-pack] Packaged motion-engine missing required entry: ${absEntry}`);
    }
  }

  const producerDistDir = path.join(
    destMotionEngineDir,
    'node_modules',
    '@hyperframes',
    'producer',
    'dist',
  );
  const missingCompanions = REQUIRED_PRODUCER_COMPANIONS.filter(
    (name) => !fsSync.existsSync(path.join(producerDistDir, name)),
  );
  if (missingCompanions.length > 0) {
    throw new Error(
      `[after-pack] Packaged motion-engine at ${producerDistDir} missing companion files: ${missingCompanions.join(', ')}`,
    );
  }

  console.log(
    `[after-pack] Staged Resources/motion-engine -> ${destMotionEngineDir} and verified all ${REQUIRED_PRODUCER_COMPANIONS.length} @hyperframes/producer companion files.`,
  );
}

async function getDirSizeBytes(dirPath) {
  let total = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await getDirSizeBytes(full);
    } else if (entry.isFile()) {
      const stat = await fs.stat(full);
      total += stat.size;
    }
  }
  return total;
}

async function pruneLocaleDirs(resourcesDir) {
  let entries;
  try {
    entries = await fs.readdir(resourcesDir, { withFileTypes: true });
  } catch {
    return { removedCount: 0, removedBytes: 0 };
  }

  let removedCount = 0;
  let removedBytes = 0;

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.lproj')) {
      continue;
    }
    if (KEEP_MAC_LOCALES.has(entry.name)) {
      continue;
    }
    const target = path.join(resourcesDir, entry.name);
    removedBytes += await getDirSizeBytes(target);
    await fs.rm(target, { recursive: true, force: true });
    removedCount += 1;
  }

  return { removedCount, removedBytes };
}

async function pruneLocalePaks(localesDir) {
  let entries;
  try {
    entries = await fs.readdir(localesDir, { withFileTypes: true });
  } catch {
    return { removedCount: 0, removedBytes: 0 };
  }

  let removedCount = 0;
  let removedBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.pak')) {
      continue;
    }
    if (KEEP_WIN_LOCALES.has(entry.name)) {
      continue;
    }
    const target = path.join(localesDir, entry.name);
    const stat = await fs.stat(target);
    removedBytes += stat.size;
    await fs.rm(target, { force: true });
    removedCount += 1;
  }

  return { removedCount, removedBytes };
}

export default async function afterPack(context) {
  if (context.electronPlatformName === 'win32') {
    await stageAndVerifyMotionEngine(
      path.join(context.appOutDir, 'resources'),
      context.electronPlatformName,
    );
    const localesDir = path.join(context.appOutDir, 'locales');
    const res = await pruneLocalePaks(localesDir);
    const removedMb = (res.removedBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `[after-pack] Pruned ${res.removedCount} unused .pak locale files (${removedMb} MB removed), kept: ${[...KEEP_WIN_LOCALES].join(', ')}`,
    );
    return;
  }

  if (context.electronPlatformName !== 'darwin') {
    await stageAndVerifyMotionEngine(
      path.join(context.appOutDir, 'resources'),
      context.electronPlatformName,
    );
    return;
  }

  const productFilename = context.packager.appInfo.productFilename;
  const appDir = path.join(context.appOutDir, `${productFilename}.app`);
  const macResourcesDir = path.join(appDir, 'Contents', 'Resources');
  await stageAndVerifyMotionEngine(macResourcesDir, context.electronPlatformName);
  const candidates = [
    path.join(
      appDir,
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Versions',
      'A',
      'Resources',
    ),
    macResourcesDir,
  ];

  let totalRemoved = 0;
  let totalBytes = 0;

  for (const dir of candidates) {
    const res = await pruneLocaleDirs(dir);
    totalRemoved += res.removedCount;
    totalBytes += res.removedBytes;
  }

  const removedMb = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[after-pack] Pruned ${totalRemoved} unused .lproj locale directories (${removedMb} MB removed), kept: ${[...KEEP_MAC_LOCALES].join(', ')}`,
  );
}
