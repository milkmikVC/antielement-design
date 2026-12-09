import fs from 'node:fs/promises';
import path from 'node:path';

const KEEP_MAC_LOCALES = new Set(['en.lproj', 'zh_CN.lproj']);
const KEEP_WIN_LOCALES = new Set(['en-US.pak', 'zh-CN.pak']);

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
    const localesDir = path.join(context.appOutDir, 'locales');
    const res = await pruneLocalePaks(localesDir);
    const removedMb = (res.removedBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `[after-pack] Pruned ${res.removedCount} unused .pak locale files (${removedMb} MB removed), kept: ${[...KEEP_WIN_LOCALES].join(', ')}`,
    );
    return;
  }

  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const productFilename = context.packager.appInfo.productFilename;
  const appDir = path.join(context.appOutDir, `${productFilename}.app`);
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
    path.join(appDir, 'Contents', 'Resources'),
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
