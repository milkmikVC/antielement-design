import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import {
  extractEditModeDefaults,
  getArtifactDesignSystemDir,
  getProjectDesignSystemDir,
  type ArtifactKind,
  type ImportArtifactInput,
  type ImportArtifactResult,
} from '@antielement/shared';
import {
  buildFromClaudeDesignSystemBundle,
  isClaudeDesignSystemBundle,
} from './designSystemBuilder.js';
import {
  getDesignSystem,
  getProjectManifest,
  isProjectDesignSystemLocked,
  StoreError,
  upsertArtifact,
  upsertDesignSystem,
  writeDesignSystemPackageFiles,
} from './store.js';
import {
  importHyperframesDirectoryArtifact,
  importHyperframesZipArtifact,
  isHyperframesProjectDirectory,
  isHyperframesZipBundle,
} from './videoMotion/motionImporter.js';

const MAX_UNCOMPRESSED_BYTES = 30 * 1024 * 1024;
const MAX_DIR_DEPTH = 6;
const MAX_DIR_FILES = 600;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
};

function sanitizeArtifactSlug(raw: string): string {
  const cleaned = raw
    .replace(/\.(html?|zip)$/i, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `imported-${Date.now()}`;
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

function normalizePosix(p: string): string {
  return path.posix.normalize(p.replace(/\\/g, '/')).replace(/^(\.\/)+/, '');
}

function isSafeArchiveEntry(entryPath: string): boolean {
  const norm = normalizePosix(entryPath);
  if (!norm || norm === '.' || norm.startsWith('/') || norm.startsWith('..') || norm.includes('../')) {
    return false;
  }
  return true;
}

function stripCommonRoot(files: Map<string, Buffer>): Map<string, Buffer> {
  const keys = Array.from(files.keys());
  if (keys.length === 0) {
    return files;
  }
  const firstSegments = new Set(keys.map((k) => k.split('/')[0]).filter(Boolean));
  if (firstSegments.size === 1 && keys.every((k) => k.includes('/'))) {
    const prefix = `${Array.from(firstSegments)[0]}/`;
    const stripped = new Map<string, Buffer>();
    for (const [k, v] of files.entries()) {
      const nextKey = k.slice(prefix.length);
      if (nextKey) {
        stripped.set(nextKey, v);
      }
    }
    return stripped;
  }
  return files;
}

async function readDirectoryFiles(rootDir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  let totalBytes = 0;

  async function walk(currentDir: string, relDir: string, depth: number): Promise<void> {
    if (depth > MAX_DIR_DEPTH) {
      return;
    }
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.size >= MAX_DIR_FILES) {
        throw new StoreError(400, `Import directory exceeds ${MAX_DIR_FILES} file limit.`);
      }
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.DS_Store') {
        continue;
      }
      const absPath = path.join(currentDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absPath, relPath, depth + 1);
      } else if (entry.isFile()) {
        const buf = await fs.readFile(absPath);
        totalBytes += buf.length;
        if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new StoreError(400, `Import directory exceeds ${MAX_UNCOMPRESSED_BYTES} bytes limit.`);
        }
        files.set(normalizePosix(relPath), buf);
      }
    }
  }

  await walk(rootDir, '', 0);
  return files;
}

function unzipBundle(zipBase64: string): Map<string, Buffer> {
  const rawBase64 = zipBase64.replace(/^data:[^;]+;base64,/i, '').trim();
  if (!rawBase64) {
    throw new StoreError(400, 'Empty ZIP payload.');
  }
  const zipBytes = Buffer.from(rawBase64, 'base64');
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(zipBytes);
  } catch (error) {
    throw new StoreError(
      400,
      `Invalid ZIP archive: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const files = new Map<string, Buffer>();
  let totalBytes = 0;

  for (const [entryName, data] of Object.entries(unpacked)) {
    if (entryName.endsWith('/')) {
      continue;
    }
    const norm = normalizePosix(entryName);
    if (!isSafeArchiveEntry(norm)) {
      throw new StoreError(400, `Unsafe archive entry path "${entryName}".`);
    }
    if (norm.startsWith('__MACOSX/') || norm.endsWith('/.DS_Store') || norm === '.DS_Store') {
      continue;
    }
    totalBytes += data.byteLength;
    if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new StoreError(400, `Archive exceeds ${MAX_UNCOMPRESSED_BYTES} bytes uncompressed limit.`);
    }
    files.set(norm, Buffer.from(data));
  }

  return stripCommonRoot(files);
}

function toDataUri(relPath: string, files: Map<string, Buffer>): { uri: string; resolved: boolean } {
  const buf = files.get(relPath);
  if (!buf) {
    return { uri: relPath, resolved: false };
  }
  const ext = path.posix.extname(relPath).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  return { uri: `data:${mime};base64,${buf.toString('base64')}`, resolved: true };
}

function resolveBundleRef(baseHtmlPath: string, rawRef: string, files: Map<string, Buffer>): string | null {
  const withoutHash = rawRef.split('#')[0] ?? '';
  const cleaned = (withoutHash.split('?')[0] ?? '').trim();
  if (!cleaned || /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(cleaned)) {
    return null;
  }
  const baseDir = path.posix.dirname(baseHtmlPath);
  const candidate = normalizePosix(
    cleaned.startsWith('/') ? cleaned.slice(1) : baseDir === '.' ? cleaned : `${baseDir}/${cleaned}`,
  );
  if (files.has(candidate)) {
    return candidate;
  }
  const direct = normalizePosix(cleaned.replace(/^\//, ''));
  return files.has(direct) ? direct : null;
}

function rewriteCssAssetUrls(
  cssText: string,
  basePath: string,
  files: Map<string, Buffer>,
  countAsset: () => void,
): string {
  return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, ref) => {
    const resolved = resolveBundleRef(basePath, String(ref), files);
    if (!resolved) {
      return full;
    }
    countAsset();
    const { uri } = toDataUri(resolved, files);
    return `url(${quote || '"'}${uri}${quote || '"'})`;
  });
}

function escapeJsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parsePreviewSize(html: string): { width?: number; height?: number } {
  const m = html.match(/data-props=(['"])([\s\S]*?)\1/i);
  if (!m?.[2]) {
    return {};
  }
  const raw = m[2].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");
  try {
    const parsed = JSON.parse(raw) as { $preview?: { width?: unknown; height?: unknown } };
    const preview = parsed?.$preview;
    return {
      width: typeof preview?.width === 'number' && preview.width > 0 ? preview.width : undefined,
      height: typeof preview?.height === 'number' && preview.height > 0 ? preview.height : undefined,
    };
  } catch {
    return {};
  }
}

interface CanvasJsonArtboard {
  file: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  title?: string;
}

interface CanvasJsonAnnotation {
  id?: string;
  x?: number;
  y?: number;
  w?: number;
  maxW?: number;
  text?: string;
  kind?: string;
}

interface CanvasJsonDoc {
  artboards?: CanvasJsonArtboard[];
  annotations?: CanvasJsonAnnotation[];
}

export type BundleAssetEntry =
  | { kind: 'text'; text: string }
  | { kind: 'dataUri'; uri: string };

function parseCanvasJson(files: Map<string, Buffer>): CanvasJsonDoc | null {
  const key =
    files.get('canvas.json') !== undefined
      ? 'canvas.json'
      : Array.from(files.keys()).find((k) => path.posix.basename(k).toLowerCase() === 'canvas.json');
  if (!key) {
    return null;
  }
  try {
    const parsed = JSON.parse(files.get(key)!.toString('utf8')) as CanvasJsonDoc;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function buildBundleAssetsMap(files: Map<string, Buffer>): {
  assets: Record<string, BundleAssetEntry>;
  assetCount: number;
} {
  const assets: Record<string, BundleAssetEntry> = {};
  let assetCount = 0;

  for (const [relPath, buf] of files.entries()) {
    const baseLower = path.posix.basename(relPath).toLowerCase();
    const ext = path.posix.extname(relPath).toLowerCase();
    if (ext === '.html' || ext === '.htm' || ext === '.md' || baseLower === 'canvas.json') {
      continue;
    }
    if (ext === '.js' || ext === '.mjs' || ext === '.css') {
      let text = buf.toString('utf8');
      if (ext === '.css') {
        text = rewriteCssAssetUrls(text, relPath, files, () => {
          // Outer asset counted once below; url(...) URIs come from files map.
        });
      }
      assets[relPath] = { kind: 'text', text };
      assetCount += 1;
      continue;
    }
    const { uri } = toDataUri(relPath, files);
    assets[relPath] = { kind: 'dataUri', uri };
    assetCount += 1;
  }

  return { assets, assetCount };
}

function inlineHtmlAssets(
  html: string,
  baseHtmlPath: string,
  files: Map<string, Buffer>,
): { html: string; assetCount: number } {
  let assetCount = 0;
  const countAsset = () => {
    assetCount += 1;
  };

  let result = html;

  // Inline <link rel="stylesheet" href="...">
  result = result.replace(
    /<link\b([^>]*\brel=["']stylesheet["'][^>]*)>/gi,
    (full, attrs) => {
      const hrefMatch = String(attrs).match(/\bhref=["']([^"']+)["']/i);
      const hrefVal = hrefMatch?.[1];
      if (!hrefVal) {
        return full;
      }
      const resolved = resolveBundleRef(baseHtmlPath, hrefVal, files);
      if (!resolved) {
        return full;
      }
      const cssBuf = files.get(resolved);
      if (!cssBuf) {
        return full;
      }
      countAsset();
      const rewrittenCss = rewriteCssAssetUrls(cssBuf.toString('utf8'), resolved, files, countAsset);
      return `<style data-ae-inlined="${resolved}">\n${rewrittenCss}\n</style>`;
    },
  );

  // Rewrite <style> url(...) references
  result = result.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (full, attrs, cssContent) => {
    const rewritten = rewriteCssAssetUrls(String(cssContent), baseHtmlPath, files, countAsset);
    return `<style${attrs}>${rewritten}</style>`;
  });

  // Rewrite src="..." and href="..." (non-stylesheet) for local assets
  result = result.replace(/\b(src|poster)=["']([^"']+)["']/gi, (full, attr, ref) => {
    const resolved = resolveBundleRef(baseHtmlPath, String(ref), files);
    if (!resolved) {
      return full;
    }
    countAsset();
    const { uri } = toDataUri(resolved, files);
    return `${attr}="${uri}"`;
  });

  return { html: result, assetCount };
}

function extractHtmlTitle(html: string): string | null {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const text = m?.[1]?.trim();
  return text ? text : null;
}

function countFrames(html: string): number {
  const matches = html.match(/data-ae-frame=/gi);
  return matches ? Math.max(1, matches.length) : 1;
}

function detectArtifactKind(
  explicitKind: ArtifactKind | undefined,
  title: string,
  filename: string | undefined,
  html: string,
): ArtifactKind {
  if (explicitKind === 'design' || explicitKind === 'design-system') {
    return explicitKind;
  }
  const hint = `${title} ${filename ?? ''}`;
  if (/design[\s_-]*system|tokens/i.test(hint) || /data-ae-kind=["']design-system["']/i.test(html)) {
    return 'design-system';
  }
  return 'design';
}

export async function importClaudeArtifact(
  projectId: string,
  input: ImportArtifactInput,
  homeDir?: string,
): Promise<ImportArtifactResult> {
  const manifest = await getProjectManifest(projectId, homeDir);
  const existingIds = new Set(manifest.artifacts.map((a) => a.id));

  let htmlContent = '';
  let readmeContent = '';
  let importedAssets = 0;
  let inferredTitle = input.title?.trim() || '';
  let filenameHint = 'filename' in input ? input.filename : undefined;

  if (input.format === 'html') {
    if (typeof input.content !== 'string' || !input.content.trim()) {
      throw new StoreError(400, 'Imported HTML content cannot be empty.');
    }
    htmlContent = input.content;
    if (!inferredTitle) {
      inferredTitle =
        extractHtmlTitle(htmlContent) ||
        filenameHint?.replace(/\.html?$/i, '') ||
        'Imported Artifact';
    }
  } else {
    if (input.format === 'directory') {
      if (!input.sourcePath?.trim()) {
        throw new StoreError(400, 'sourcePath is required for directory import.');
      }
      const stat = await fs.stat(input.sourcePath);
      if (!stat.isDirectory()) {
        throw new StoreError(400, `"${input.sourcePath}" is not a directory.`);
      }
      if (await isHyperframesProjectDirectory(input.sourcePath, input.kind)) {
        return importHyperframesDirectoryArtifact({ projectId, input, homeDir });
      }
    }

    const files =
      input.format === 'zip'
        ? unzipBundle(input.zipBase64)
        : await (async () => {
            filenameHint = filenameHint ?? path.basename(input.sourcePath);
            return readDirectoryFiles(input.sourcePath);
          })();

    if (input.format === 'zip' && isHyperframesZipBundle(files, input.kind)) {
      return importHyperframesZipArtifact({
        projectId,
        files,
        titleOverride: input.title,
        filenameHint,
        requestedArtifactId: input.artifactId,
        homeDir,
      });
    }

    if (isClaudeDesignSystemBundle(files)) {
      const built = buildFromClaudeDesignSystemBundle(files, {
        titleOverride: input.title,
      });
      const requestedId = input.artifactId?.trim()
        ? sanitizeArtifactSlug(input.artifactId)
        : allocateUniqueArtifactId(
            sanitizeArtifactSlug(built.pkg.title || filenameHint || 'imported-design-system'),
            existingIds,
          );
      const kind = input.kind ?? 'design-system';
      const saved = await upsertArtifact(
        projectId,
        requestedId,
        {
          title: built.pkg.title || requestedId,
          description: built.pkg.tagline || 'Imported Claude Design System',
          kind,
          designSystemVersion: 2,
          html: built.html,
        },
        homeDir,
      );

      await writeDesignSystemPackageFiles(
        getArtifactDesignSystemDir(projectId, requestedId, homeDir),
        built.pkg,
        built.filesToWrite,
      );

      let syncedDesignMd = false;
      if (input.syncDesignSystem !== false && !isProjectDesignSystemLocked(saved.manifest)) {
        await writeDesignSystemPackageFiles(
          getProjectDesignSystemDir(projectId, homeDir),
          built.pkg,
          built.filesToWrite,
        );
        await upsertDesignSystem(projectId, built.designMd, homeDir);
        syncedDesignMd = true;
      }

      let editModeDefaults: Record<string, unknown> | null = saved.editModeDefaults;
      if (!editModeDefaults) {
        try {
          editModeDefaults = extractEditModeDefaults(built.html);
        } catch {
          editModeDefaults = null;
        }
      }

      return {
        meta: saved.meta,
        manifest: saved.manifest,
        editModeDefaults,
        importedAssets: built.importedAssets,
        syncedDesignMd,
        frameCount: countFrames(built.html),
      };
    }

    const htmlPaths = Array.from(files.keys())
      .filter((k) => /\.html?$/i.test(k))
      .sort((a, b) => a.localeCompare(b));

    if (htmlPaths.length === 0) {
      throw new StoreError(400, 'No .html files found inside imported Claude Design bundle.');
    }

    const canvasJson = parseCanvasJson(files);
    const isMultiOrDcBundle =
      Boolean(canvasJson?.artboards?.length) ||
      htmlPaths.length > 1 ||
      htmlPaths.some((p) => p.toLowerCase().endsWith('.dc.html'));

    const indexPath = !isMultiOrDcBundle
      ? (htmlPaths.find((p) => p.toLowerCase() === 'index.html') ??
        (htmlPaths.length === 1 ? htmlPaths[0] : null))
      : null;

    if (indexPath) {
      const rawHtml = files.get(indexPath)!.toString('utf8');
      const inlined = inlineHtmlAssets(rawHtml, indexPath, files);
      htmlContent = inlined.html;
      importedAssets = inlined.assetCount;
      if (!inferredTitle) {
        inferredTitle =
          extractHtmlTitle(htmlContent) ||
          filenameHint?.replace(/\.(zip|html?)$/i, '') ||
          'Imported Claude Design';
      }
    } else {
      const { assets, assetCount } = buildBundleAssetsMap(files);
      importedAssets = assetCount;

      const fileByLower = new Map<string, string>();
      for (const p of htmlPaths) {
        fileByLower.set(normalizePosix(p).toLowerCase(), p);
      }

      interface ResolvedBoard {
        filePath: string;
        artboard?: CanvasJsonArtboard;
      }

      const resolvedBoards: ResolvedBoard[] = [];
      const seenPaths = new Set<string>();

      if (canvasJson?.artboards?.length) {
        const sortedBoards = [...canvasJson.artboards].sort((a, b) => {
          const ay = typeof a.y === 'number' ? a.y : 0;
          const by = typeof b.y === 'number' ? b.y : 0;
          if (ay !== by) return ay - by;
          const ax = typeof a.x === 'number' ? a.x : 0;
          const bx = typeof b.x === 'number' ? b.x : 0;
          return ax - bx;
        });

        for (const ab of sortedBoards) {
          if (!ab?.file) continue;
          const norm = normalizePosix(ab.file);
          const matched = files.has(norm) ? norm : fileByLower.get(norm.toLowerCase());
          if (matched && !seenPaths.has(matched)) {
            seenPaths.add(matched);
            resolvedBoards.push({ filePath: matched, artboard: ab });
          }
        }
      }

      for (const p of htmlPaths) {
        if (!seenPaths.has(p)) {
          seenPaths.add(p);
          resolvedBoards.push({ filePath: p });
        }
      }

      const frameBlocks = resolvedBoards.map(({ filePath, artboard }, idx) => {
        const rawHtml = files.get(filePath)!.toString('utf8');
        const preview = parsePreviewSize(rawHtml);
        const rawTitle =
          artboard?.title?.trim() ||
          extractHtmlTitle(rawHtml) ||
          path.posix.basename(filePath, path.posix.extname(filePath));
        const width =
          typeof artboard?.w === 'number' && artboard.w > 0
            ? artboard.w
            : preview.width ?? 1440;
        const height =
          typeof artboard?.h === 'number' && artboard.h > 0
            ? artboard.h
            : preview.height ?? (width <= 480 ? 844 : 900);
        const safeFrameId = sanitizeArtifactSlug(
          `${idx + 1}-${path.posix.basename(filePath, path.posix.extname(filePath))}`,
        );

        const coordsAttrs =
          typeof artboard?.x === 'number' && typeof artboard?.y === 'number'
            ? ` data-ae-x="${artboard.x}" data-ae-y="${artboard.y}"`
            : '';

        return `<script type="application/json" class="ae-iframe-frame" data-ae-frame="${escapeHtmlAttr(safeFrameId)}" data-ae-title="${escapeHtmlAttr(rawTitle)}" data-ae-width="${width}" data-ae-height="${height}"${coordsAttrs} data-ae-base-path="${escapeHtmlAttr(filePath)}">${escapeJsonForHtml({ html: rawHtml })}</script>`;
      });

      const annotationBlocks = (canvasJson?.annotations ?? [])
        .filter((ann) => typeof ann?.text === 'string' && ann.text.trim().length > 0)
        .map((ann, idx) => {
          const idAttr = escapeHtmlAttr(ann.id || `ann-${idx + 1}`);
          const xVal = typeof ann.x === 'number' ? ann.x : 0;
          const yVal = typeof ann.y === 'number' ? ann.y : 0;
          const maxWAttr = typeof ann.maxW === 'number' ? ` data-ae-max-w="${ann.maxW}"` : '';
          const kindAttr = escapeHtmlAttr(ann.kind || 'title1');
          return `<div data-ae-annotation="${idAttr}" data-ae-x="${xVal}" data-ae-y="${yVal}"${maxWAttr} data-ae-kind="${kindAttr}">${escapeHtmlText(ann.text!.trim())}</div>`;
        });

      if (!inferredTitle) {
        inferredTitle = filenameHint?.replace(/\.(zip|html?)$/i, '') || 'Imported Claude Bundle';
      }

      htmlContent = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtmlText(inferredTitle)}</title>
  </head>
  <body>
    <script type="application/json" id="ae-bundle-assets">${escapeJsonForHtml(assets)}</script>
    ${annotationBlocks.join('\n    ')}
    ${frameBlocks.join('\n    ')}
  </body>
</html>`;
    }

    const readmeKey = Array.from(files.keys()).find((k) =>
      /^(README|DESIGN)\.md$/i.test(path.posix.basename(k)),
    );
    if (readmeKey) {
      readmeContent = files.get(readmeKey)!.toString('utf8').trim();
    }
  }

  const requestedId = input.artifactId?.trim()
    ? sanitizeArtifactSlug(input.artifactId)
    : allocateUniqueArtifactId(
        sanitizeArtifactSlug(inferredTitle || filenameHint || 'imported-design'),
        existingIds,
      );

  const kind = detectArtifactKind(input.kind, inferredTitle, filenameHint, htmlContent);

  const saved = await upsertArtifact(
    projectId,
    requestedId,
    {
      title: inferredTitle || requestedId,
      description: 'Imported from Claude Design',
      kind,
      html: htmlContent,
    },
    homeDir,
  );

  let syncedDesignMd = false;
  if (input.syncDesignSystem && readmeContent && !isProjectDesignSystemLocked(saved.manifest)) {
    const existingDs = await getDesignSystem(projectId, homeDir);
    const nextDs = existingDs.trim()
      ? `${existingDs.trim()}\n\n---\n\n<!-- Imported from ${inferredTitle} -->\n\n${readmeContent}\n`
      : `${readmeContent}\n`;
    await upsertDesignSystem(projectId, nextDs, homeDir);
    syncedDesignMd = true;
  }

  let editModeDefaults: Record<string, unknown> | null = saved.editModeDefaults;
  if (!editModeDefaults) {
    try {
      editModeDefaults = extractEditModeDefaults(htmlContent);
    } catch {
      editModeDefaults = null;
    }
  }

  return {
    meta: saved.meta,
    manifest: saved.manifest,
    editModeDefaults,
    importedAssets,
    syncedDesignMd,
    frameCount: countFrames(htmlContent),
  };
}
