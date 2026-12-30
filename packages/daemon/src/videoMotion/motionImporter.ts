import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stampHfIdsInPlace } from '@hyperframes/parsers';
import {
  getArtifactDir,
  type ArtifactKind,
  type ArtifactMeta,
  type ImportArtifactInput,
  type ImportArtifactResult,
  type MotionLocks,
} from '@antielement/shared';
import {
  normalizeSafeRelPath,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
  writeArtifactComments,
  writeFileAtomic,
  writeManifest,
} from '../store/shared.js';
import { materializeMotionBrandAssets } from './brandMaterializer.js';
import { buildMotionSummary } from './motionReadAndStarter.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import { DEFAULT_HYPERFRAMES_CONFIG_JSON, inferAspectPreset } from './starterTemplate.js';
import {
  copyFileIsolatedCow,
  createDefaultMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

const MAX_MOTION_IMPORT_FILES = 10_000;
const MAX_MOTION_IMPORT_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
const SKIPPED_IMPORT_NAMES = new Set([
  'node_modules',
  '.git',
  '.DS_Store',
  '.render-snapshots',
  '__MACOSX',
]);

function sanitizeArtifactSlug(raw: string): string {
  const cleaned = raw
    .replace(/\.(html?|zip)$/i, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `imported-motion-${Date.now()}`;
}

function allocateUniqueArtifactId(baseId: string, existingIds: Set<string>): string {
  if (!existingIds.has(baseId)) {
    return baseId;
  }
  let suffix = 2;
  while (existingIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-${suffix}`;
}

function extractHtmlTitle(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const text = match?.[1]?.trim();
  return text ? text : null;
}

function extractHyperframesJsonTitle(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as { name?: unknown; title?: unknown };
    if (typeof parsed.title === 'string' && parsed.title.trim()) return parsed.title.trim();
    if (typeof parsed.name === 'string' && parsed.name.trim()) return parsed.name.trim();
  } catch {
    // Ignore malformed optional metadata fields
  }
  return null;
}

function looksLikeHyperframesRootHtml(html: string): boolean {
  return /\bdata-composition-id\s*=\s*["'][^"']+["']/i.test(html);
}

/**
 * Detects whether an on-disk directory is a HyperFrames Motion project
 * (`hyperframes.json`, `index.html` + `compositions/*.html`, `data-composition-id`,
 * or explicit `kind === 'motion'`).
 */
export async function isHyperframesProjectDirectory(
  sourceDir: string,
  explicitKind?: ArtifactKind,
): Promise<boolean> {
  if (explicitKind && explicitKind !== 'motion') {
    return false;
  }
  const indexAbs = path.join(sourceDir, 'index.html');
  const hasIndex = fsSync.existsSync(indexAbs) && fsSync.statSync(indexAbs).isFile();
  if (explicitKind === 'motion') {
    return hasIndex;
  }
  if (fsSync.existsSync(path.join(sourceDir, 'hyperframes.json'))) {
    return true;
  }
  if (!hasIndex) {
    return false;
  }
  const compsDir = path.join(sourceDir, 'compositions');
  if (fsSync.existsSync(compsDir) && fsSync.statSync(compsDir).isDirectory()) {
    const compEntries = await fs.readdir(compsDir).catch(() => []);
    if (compEntries.some((name) => /\.html?$/i.test(name))) {
      return true;
    }
  }
  const indexHtml = await fs.readFile(indexAbs, 'utf8').catch(() => '');
  return looksLikeHyperframesRootHtml(indexHtml);
}

/**
 * Detects whether an unpacked ZIP entry map represents a HyperFrames Motion project.
 */
export function isHyperframesZipBundle(
  files: ReadonlyMap<string, Buffer>,
  explicitKind?: ArtifactKind,
): boolean {
  if (explicitKind && explicitKind !== 'motion') {
    return false;
  }
  const indexBuf = files.get('index.html');
  if (explicitKind === 'motion') {
    return Boolean(indexBuf);
  }
  if (files.has('hyperframes.json')) {
    return true;
  }
  if (!indexBuf) {
    return false;
  }
  for (const key of files.keys()) {
    if (key.startsWith('compositions/') && /\.html?$/i.test(key)) {
      return true;
    }
  }
  return looksLikeHyperframesRootHtml(indexBuf.toString('utf8'));
}

async function finalizeImportedMotionArtifact(params: {
  projectId: string;
  requestedArtifactId?: string;
  inferredTitle: string;
  description: string;
  copiedFileCount: number;
  populateDirFn: (artifactDir: string) => Promise<{ indexHtml: string; hyperframesJson?: string }>;
  homeDir?: string;
}): Promise<ImportArtifactResult> {
  return withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
    const existingIds = new Set(manifest.artifacts.map((a) => a.id));
    const baseSlug = sanitizeArtifactSlug(
      params.requestedArtifactId?.trim() || params.inferredTitle || 'imported-motion',
    );
    const artifactId = allocateUniqueArtifactId(baseSlug, existingIds);
    const artifactDir = getArtifactDir(params.projectId, artifactId, params.homeDir);

    await fs.mkdir(artifactDir, { recursive: true });
    let populated: { indexHtml: string; hyperframesJson?: string };
    try {
      populated = await params.populateDirFn(artifactDir);
    } catch (err) {
      await fs.rm(artifactDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }

    if (!fsSync.existsSync(path.join(artifactDir, 'hyperframes.json'))) {
      await writeFileAtomic(
        path.join(artifactDir, 'hyperframes.json'),
        DEFAULT_HYPERFRAMES_CONFIG_JSON,
      );
    }

    const resolvedTitle =
      params.inferredTitle.trim() ||
      extractHtmlTitle(populated.indexHtml) ||
      (populated.hyperframesJson ? extractHyperframesJsonTitle(populated.hyperframesJson) : null) ||
      artifactId;

    const motionLocks: MotionLocks = { compositions: [], elements: [], tracks: [] };
    let motionMeta =
      (await (async () => {
        try {
          const raw = await fs.readFile(path.join(artifactDir, 'motion.vibit.json'), 'utf8');
          const parsed = JSON.parse(raw) as { fps?: number };
          return createDefaultMotionVibitMeta({
            fps: typeof parsed.fps === 'number' && parsed.fps > 0 ? parsed.fps : 30,
          });
        } catch {
          return createDefaultMotionVibitMeta();
        }
      })());

    const parsedOutline = await parseMotionProjectOutline({
      artifactDir,
      motionMeta,
      motionLocks,
    });
    motionMeta = {
      ...motionMeta,
      revision: 1,
      rootCompositionId: parsedOutline.rootCompositionId,
      width: parsedOutline.width,
      height: parsedOutline.height,
      durationSec: parsedOutline.durationSec,
      aspectPreset: inferAspectPreset(parsedOutline.width, parsedOutline.height),
    };

    const now = new Date().toISOString();
    const initialSummary = buildMotionSummary({ motionMeta, parsedOutline });
    const meta: ArtifactMeta = {
      id: artifactId,
      title: resolvedTitle,
      description: params.description,
      kind: 'motion',
      summary: initialSummary,
      createdAt: now,
      updatedAt: now,
    };

    manifest.artifacts.push(meta);
    manifest.updatedAt = now;
    await writeManifest(manifest, params.homeDir);

    if (!fsSync.existsSync(path.join(artifactDir, 'assets', 'brand', 'brand-tokens.css'))) {
      const brandRes = await materializeMotionBrandAssets({
        projectId: params.projectId,
        artifactId,
        artifactDir,
        motionMeta,
        motionLocks,
        homeDir: params.homeDir,
      });
      if (brandRes.brandSnapshot) {
        motionMeta.brandSnapshot = brandRes.brandSnapshot;
      }
    }

    await writeMotionVibitMeta(artifactDir, motionMeta);
    if (!fsSync.existsSync(path.join(artifactDir, 'comments.json'))) {
      await writeArtifactComments(params.projectId, artifactId, [], params.homeDir);
    }

    meta.summary = buildMotionSummary({ motionMeta, parsedOutline });
    await writeManifest(manifest, params.homeDir);

    return {
      meta,
      manifest,
      editModeDefaults: null,
      importedAssets: Math.max(0, params.copiedFileCount - 1),
      syncedDesignMd: false,
      frameCount: Math.max(1, parsedOutline.sceneCount),
    };
  });
}

/**
 * Imports an external HyperFrames project directory directly as a first-class `kind: 'motion'`
 * artifact, preserving `compositions/`, `assets/`, `hyperframes.json`, and media files via CoW
 * while auto-stamping `data-hf-id` across all HTML composition files.
 */
export async function importHyperframesDirectoryArtifact(params: {
  projectId: string;
  input: Extract<ImportArtifactInput, { format: 'directory' }>;
  homeDir?: string;
}): Promise<ImportArtifactResult> {
  const realSourceRoot = await fs.realpath(params.input.sourcePath);
  const indexSrc = path.join(realSourceRoot, 'index.html');
  if (!fsSync.existsSync(indexSrc) || !fsSync.statSync(indexSrc).isFile()) {
    throw new StoreError(400, 'HyperFrames directory import requires a root "index.html" file.');
  }

  const filesToCopy: Array<{ absSrc: string; relPosix: string; size: number }> = [];
  let totalBytes = 0;

  async function walk(curAbs: string, relDir: string): Promise<void> {
    const entries = await fs.readdir(curAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIPPED_IMPORT_NAMES.has(entry.name) || entry.name.endsWith('.tmp')) {
        continue;
      }
      const nextAbs = path.join(curAbs, entry.name);
      const lstat = await fs.lstat(nextAbs);
      if (lstat.isSymbolicLink()) {
        const targetReal = await fs.realpath(nextAbs).catch(() => null);
        if (
          !targetReal ||
          (targetReal !== realSourceRoot && !targetReal.startsWith(realSourceRoot + path.sep))
        ) {
          throw new StoreError(
            400,
            `Refusing symlink "${entry.name}" escaping HyperFrames directory root.`,
          );
        }
      }
      const relPosix = normalizeSafeRelPath(
        relDir ? `${relDir}/${entry.name}` : entry.name,
        'HyperFrames import path',
      );
      const stat = await fs.stat(nextAbs);
      if (stat.isDirectory()) {
        await walk(nextAbs, relPosix);
      } else if (stat.isFile()) {
        if (filesToCopy.length >= MAX_MOTION_IMPORT_FILES) {
          throw new StoreError(
            400,
            `HyperFrames directory exceeds ${MAX_MOTION_IMPORT_FILES} file limit.`,
          );
        }
        totalBytes += stat.size;
        if (totalBytes > MAX_MOTION_IMPORT_BYTES) {
          throw new StoreError(400, 'HyperFrames directory exceeds 10 GiB import limit.');
        }
        filesToCopy.push({ absSrc: nextAbs, relPosix, size: stat.size });
      }
    }
  }

  await walk(realSourceRoot, '');

  const rawIndexHtml = await fs.readFile(indexSrc, 'utf8');
  const rawHfJson = await fs
    .readFile(path.join(realSourceRoot, 'hyperframes.json'), 'utf8')
    .catch(() => undefined);
  const folderTitle = path.basename(params.input.sourcePath);
  const inferredTitle =
    params.input.title?.trim() ||
    extractHtmlTitle(rawIndexHtml) ||
    (rawHfJson ? extractHyperframesJsonTitle(rawHfJson) : null) ||
    folderTitle;

  return finalizeImportedMotionArtifact({
    projectId: params.projectId,
    requestedArtifactId: params.input.artifactId,
    inferredTitle,
    description: 'Imported HyperFrames Motion Project',
    copiedFileCount: filesToCopy.length,
    homeDir: params.homeDir,
    populateDirFn: async (artifactDir) => {
      let stampedIndexHtml = rawIndexHtml;
      for (const item of filesToCopy) {
        const destAbs = path.join(artifactDir, ...item.relPosix.split('/'));
        if (/\.html?$/i.test(item.relPosix)) {
          const rawHtml = await fs.readFile(item.absSrc, 'utf8');
          const stamped = stampHfIdsInPlace(rawHtml);
          if (item.relPosix === 'index.html') {
            stampedIndexHtml = stamped;
          }
          await writeFileAtomic(destAbs, stamped);
        } else {
          await copyFileIsolatedCow(item.absSrc, destAbs);
        }
      }
      return { indexHtml: stampedIndexHtml, hyperframesJson: rawHfJson };
    },
  });
}

/**
 * Imports a zipped HyperFrames project archive as `kind: 'motion'`, preserving
 * `compositions/`, `assets/`, and `hyperframes.json` and auto-stamping `data-hf-id`.
 */
export async function importHyperframesZipArtifact(params: {
  projectId: string;
  files: ReadonlyMap<string, Buffer>;
  titleOverride?: string;
  filenameHint?: string;
  requestedArtifactId?: string;
  homeDir?: string;
}): Promise<ImportArtifactResult> {
  const indexBuf = params.files.get('index.html');
  if (!indexBuf) {
    throw new StoreError(400, 'HyperFrames ZIP archive requires a root "index.html" file.');
  }
  const rawIndexHtml = indexBuf.toString('utf8');
  const rawHfJson = params.files.get('hyperframes.json')?.toString('utf8');
  const inferredTitle =
    params.titleOverride?.trim() ||
    extractHtmlTitle(rawIndexHtml) ||
    (rawHfJson ? extractHyperframesJsonTitle(rawHfJson) : null) ||
    params.filenameHint?.replace(/\.zip$/i, '') ||
    'Imported Motion Video';

  return finalizeImportedMotionArtifact({
    projectId: params.projectId,
    requestedArtifactId: params.requestedArtifactId,
    inferredTitle,
    description: 'Imported HyperFrames Motion Archive',
    copiedFileCount: params.files.size,
    homeDir: params.homeDir,
    populateDirFn: async (artifactDir) => {
      let stampedIndexHtml = rawIndexHtml;
      for (const [rawRel, buf] of params.files.entries()) {
        const safeRel = normalizeSafeRelPath(rawRel, 'HyperFrames ZIP entry');
        if (safeRel.startsWith('.render-snapshots/') || safeRel.endsWith('.tmp')) {
          continue;
        }
        const destAbs = path.join(artifactDir, ...safeRel.split('/'));
        if (/\.html?$/i.test(safeRel)) {
          const stamped = stampHfIdsInPlace(buf.toString('utf8'));
          if (safeRel === 'index.html') {
            stampedIndexHtml = stamped;
          }
          await writeFileAtomic(destAbs, stamped);
        } else {
          await fs.mkdir(path.dirname(destAbs), { recursive: true });
          await fs.writeFile(destAbs, buf);
        }
      }
      return { indexHtml: stampedIndexHtml, hyperframesJson: rawHfJson };
    },
  });
}
