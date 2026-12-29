import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AE_CANVAS_BRIDGE_FILENAME,
  AE_CANVAS_BRIDGE_SCRIPT_ID,
  StoreError,
  VENDOR_LIB_CATALOG,
  VENDOR_MOTION_LIB_IDS,
  buildAeCanvasBridgeScript,
  extractDeclaredMotionLibs,
  getArtifactHtmlPath,
  getArtifactVendorDir,
  getVendorLibCacheDir,
  isHtmlArtifactKind,
  isVendorMotionLibId,
  needsAeCanvasBridge,
  type BundledVendorLibId,
  type VendorLibCatalogEntry,
  type VendorLibStatus,
  type VendorMotionLibId,
} from '@antielement/shared';
import {
  readManifestOrThrow,
  withProjectLock,
  writeFileAtomic,
} from '../store/shared.js';
import { BUNDLED_VENDOR_ASSETS } from './bundledVendorScripts.generated.js';
import { normalizeArtifactMotionHtml } from './vendorHtmlNormalizer.js';
import { buildThirdPartyNoticesText } from './vendorNotices.js';

export { normalizeArtifactMotionHtml };

const THIRD_PARTY_NOTICES_FILENAME = 'THIRD_PARTY_NOTICES.txt';
const MAX_VENDOR_DOWNLOAD_BYTES = 12 * 1024 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 20_000;

const inFlightInstalls = new Map<string, Promise<void>>();

export class VendorLibInstallError extends Error {
  readonly statusCode: 400 | 404 | 502;
  readonly code: string;

  constructor(statusCode: 400 | 404 | 502, message: string, code: string) {
    super(message);
    this.name = 'VendorLibInstallError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface VendorScriptPayload {
  id: string;
  script: string;
  etag: string;
  byteLength: number;
}

export interface InstallVendorLibOptions {
  projectId?: string;
  artifactId?: string;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  expectedSha256Override?: string;
}

export interface InstallVendorLibResult {
  lib: VendorLibStatus;
  alreadyInstalled: boolean;
  backfilledArtifacts: string[];
  updatedAt: string;
}

function computeSha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function isBundledVendorLibId(id: VendorMotionLibId): id is BundledVendorLibId {
  return VENDOR_LIB_CATALOG[id].tier === 'bundled';
}

function getCachedTier2ScriptPath(entry: VendorLibCatalogEntry, homeDir?: string): string {
  return path.join(getVendorLibCacheDir(entry.id, entry.version, homeDir), entry.fileName);
}

async function readVerifiedCachedTier2Script(
  entry: VendorLibCatalogEntry,
  homeDir?: string,
  expectedSha256Override?: string,
): Promise<string | null> {
  const filePath = getCachedTier2ScriptPath(entry, homeDir);
  try {
    const buf = await fs.readFile(filePath);
    if (buf.byteLength === 0) {
      return null;
    }
    const expectedSha = expectedSha256Override ?? entry.sha256;
    if (expectedSha) {
      const actual = computeSha256Hex(buf);
      if (actual.toLowerCase() !== expectedSha.toLowerCase()) {
        await fs.rm(filePath, { force: true }).catch(() => {});
        return null;
      }
    }
    return buf.toString('utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

function toVendorLibStatus(entry: VendorLibCatalogEntry, installed: boolean, byteLength?: number): VendorLibStatus {
  return {
    id: entry.id,
    name: entry.name,
    tier: entry.tier,
    version: entry.version,
    globalName: entry.globalName,
    installed,
    approxBytes: byteLength ?? entry.approxBytes,
    license: entry.license,
    ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
  };
}

export async function getVendorLibStatus(
  libId: VendorMotionLibId,
  homeDir?: string,
  expectedSha256Override?: string,
): Promise<VendorLibStatus> {
  const entry = VENDOR_LIB_CATALOG[libId];
  if (isBundledVendorLibId(libId)) {
    const asset = BUNDLED_VENDOR_ASSETS[libId];
    return toVendorLibStatus(entry, true, entry.approxBytes || asset.byteLength);
  }
  const cached = await readVerifiedCachedTier2Script(entry, homeDir, expectedSha256Override);
  return toVendorLibStatus(entry, cached !== null);
}

export async function listVendorLibs(
  homeDir?: string,
  expectedSha256Overrides?: Partial<Record<VendorMotionLibId, string>>,
): Promise<VendorLibStatus[]> {
  return Promise.all(
    VENDOR_MOTION_LIB_IDS.map((id) =>
      getVendorLibStatus(id, homeDir, expectedSha256Overrides?.[id]),
    ),
  );
}

export async function resolveArtifactVendorLibStatuses(
  html: string,
  homeDir?: string,
  expectedSha256Overrides?: Partial<Record<VendorMotionLibId, string>>,
): Promise<VendorLibStatus[]> {
  const declared = extractDeclaredMotionLibs(html);
  if (declared.length === 0) {
    return [];
  }
  return Promise.all(
    declared.map((id) => getVendorLibStatus(id, homeDir, expectedSha256Overrides?.[id])),
  );
}

export async function getVendorLibScript(
  rawLibId: string,
  homeDir?: string,
  expectedSha256Overrides?: Partial<Record<VendorMotionLibId, string>>,
): Promise<VendorScriptPayload> {
  const libId = rawLibId.trim().toLowerCase();
  if (libId === AE_CANVAS_BRIDGE_SCRIPT_ID) {
    const script = buildAeCanvasBridgeScript();
    const sha = computeSha256Hex(script);
    return {
      id: AE_CANVAS_BRIDGE_SCRIPT_ID,
      script,
      etag: `"${sha}"`,
      byteLength: Buffer.byteLength(script, 'utf8'),
    };
  }

  if (!isVendorMotionLibId(libId)) {
    throw new StoreError(404, `Unknown vendor motion library "${rawLibId}".`, 'VENDOR_LIB_NOT_FOUND');
  }

  if (isBundledVendorLibId(libId)) {
    const asset = BUNDLED_VENDOR_ASSETS[libId];
    return {
      id: libId,
      script: asset.script,
      etag: `"${asset.sha256}"`,
      byteLength: asset.byteLength,
    };
  }

  const entry = VENDOR_LIB_CATALOG[libId];
  const shaOverride = expectedSha256Overrides?.[libId];
  const cached = await readVerifiedCachedTier2Script(entry, homeDir, shaOverride);
  if (cached === null) {
    throw new StoreError(
      404,
      `Vendor motion library "${libId}" is not installed yet. Install it first via POST /api/vendor-libs/${libId}/install.`,
      'VENDOR_LIB_NOT_INSTALLED',
    );
  }
  const sha = shaOverride ?? entry.sha256 ?? computeSha256Hex(cached);
  return {
    id: libId,
    script: cached,
    etag: `"${sha}"`,
    byteLength: Buffer.byteLength(cached, 'utf8'),
  };
}

/**
 * Synchronizes `artifacts/<id>/_vendor/` on disk for an HTML artifact (`design` or `design-system`).
 * - Creates ZERO `_vendor/` files (and removes stale `_vendor/`) when `needsAeCanvasBridge(html)` is false
 *   and no `data-ae-lib` is declared.
 * - Writes `_vendor/ae-canvas.js` whenever `needsAeCanvasBridge(html)` is true (even with zero 3rd-party libs).
 * - Writes `_vendor/<id>.js` and `_vendor/THIRD_PARTY_NOTICES.txt` for installed declared libraries.
 */
export async function syncArtifactVendorFiles(
  projectId: string,
  artifactId: string,
  html: string,
  homeDir?: string,
  expectedSha256Overrides?: Partial<Record<VendorMotionLibId, string>>,
): Promise<VendorLibStatus[]> {
  const vendorDir = getArtifactVendorDir(projectId, artifactId, homeDir);
  const wantsBridge = needsAeCanvasBridge(html);
  const declaredLibs = extractDeclaredMotionLibs(html);

  if (!wantsBridge && declaredLibs.length === 0) {
    await fs.rm(vendorDir, { recursive: true, force: true }).catch(() => {});
    return [];
  }

  const expectedFiles = new Set<string>();
  const filesToWrite: Array<{ fileName: string; content: string }> = [];
  const installedDeclaredIds: VendorMotionLibId[] = [];
  const statuses: VendorLibStatus[] = [];

  if (wantsBridge) {
    expectedFiles.add(AE_CANVAS_BRIDGE_FILENAME);
    filesToWrite.push({
      fileName: AE_CANVAS_BRIDGE_FILENAME,
      content: buildAeCanvasBridgeScript(),
    });
  }

  for (const libId of declaredLibs) {
    const entry = VENDOR_LIB_CATALOG[libId];
    if (isBundledVendorLibId(libId)) {
      const asset = BUNDLED_VENDOR_ASSETS[libId];
      expectedFiles.add(entry.fileName);
      filesToWrite.push({ fileName: entry.fileName, content: asset.script });
      installedDeclaredIds.push(libId);
      statuses.push(toVendorLibStatus(entry, true, entry.approxBytes || asset.byteLength));
    } else {
      const cached = await readVerifiedCachedTier2Script(
        entry,
        homeDir,
        expectedSha256Overrides?.[libId],
      );
      if (cached !== null) {
        expectedFiles.add(entry.fileName);
        filesToWrite.push({ fileName: entry.fileName, content: cached });
        installedDeclaredIds.push(libId);
        statuses.push(toVendorLibStatus(entry, true));
      } else {
        statuses.push(toVendorLibStatus(entry, false));
      }
    }
  }

  if (installedDeclaredIds.length > 0) {
    expectedFiles.add(THIRD_PARTY_NOTICES_FILENAME);
    filesToWrite.push({
      fileName: THIRD_PARTY_NOTICES_FILENAME,
      content: buildThirdPartyNoticesText(installedDeclaredIds),
    });
  }

  if (filesToWrite.length === 0) {
    await fs.rm(vendorDir, { recursive: true, force: true }).catch(() => {});
    return statuses;
  }

  await fs.mkdir(vendorDir, { recursive: true });
  await Promise.all(
    filesToWrite.map((item) => writeFileAtomic(path.join(vendorDir, item.fileName), item.content)),
  );

  const existingEntries = await fs.readdir(vendorDir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    existingEntries
      .filter((e) => !e.name.endsWith('.tmp') && !expectedFiles.has(e.name))
      .map((e) =>
        fs.rm(path.join(vendorDir, e.name), { recursive: true, force: true }).catch(() => {}),
      ),
  );

  return statuses;
}

async function downloadAndVerifyTier2Lib(
  entry: VendorLibCatalogEntry,
  options: {
    homeDir?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    expectedSha256Override?: string;
  },
): Promise<void> {
  const urls = entry.downloadUrls ?? [];
  const expectedSha256 = options.expectedSha256Override ?? entry.sha256;
  if (urls.length === 0 || !expectedSha256) {
    throw new VendorLibInstallError(
      502,
      `Vendor library "${entry.id}" has no configured download URLs or SHA-256 checksum.`,
      'VENDOR_LIB_CONFIG_INVALID',
    );
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS);
  const cacheDir = getVendorLibCacheDir(entry.id, entry.version, options.homeDir);
  const targetPath = path.join(cacheDir, entry.fileName);

  await fs.mkdir(cacheDir, { recursive: true });

  const errors: string[] = [];
  let sawChecksumMismatch = false;

  for (const url of urls) {
    const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    try {
      const response = await fetchFn(url, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        errors.push(`${url} -> HTTP ${response.status}`);
        continue;
      }

      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength === 0) {
        errors.push(`${url} -> empty response body`);
        continue;
      }
      if (arrayBuf.byteLength > MAX_VENDOR_DOWNLOAD_BYTES) {
        errors.push(`${url} -> response exceeds ${MAX_VENDOR_DOWNLOAD_BYTES} bytes limit`);
        continue;
      }

      const buf = Buffer.from(arrayBuf);
      await fs.writeFile(tempPath, buf);

      const actualSha256 = computeSha256Hex(buf);
      if (actualSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
        sawChecksumMismatch = true;
        await fs.rm(tempPath, { force: true }).catch(() => {});
        errors.push(
          `${url} -> SHA-256 mismatch (expected ${expectedSha256}, received ${actualSha256})`,
        );
        continue;
      }

      await fs.rename(tempPath, targetPath);
      await writeFileAtomic(
        path.join(cacheDir, THIRD_PARTY_NOTICES_FILENAME),
        buildThirdPartyNoticesText([entry.id]),
      );
      return;
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      errors.push(`${url} -> ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Clean up empty cache directory if no verified script is present.
  const remaining = await fs.readdir(cacheDir).catch(() => []);
  if (remaining.length === 0) {
    await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
  }

  if (sawChecksumMismatch) {
    throw new VendorLibInstallError(
      502,
      `SHA-256 integrity verification failed for "${entry.id}@${entry.version}": ${errors.join('; ')}`,
      'VENDOR_LIB_CHECKSUM_MISMATCH',
    );
  }

  throw new VendorLibInstallError(
    502,
    `Failed to download "${entry.id}@${entry.version}": ${errors.join('; ')}`,
    'VENDOR_LIB_DOWNLOAD_FAILED',
  );
}

async function backfillProjectArtifactsForLib(
  libId: VendorMotionLibId,
  projectId: string,
  artifactId: string | undefined,
  homeDir?: string,
  expectedSha256Override?: string,
): Promise<string[]> {
  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const candidates = artifactId
      ? manifest.artifacts.filter((a) => a.id === artifactId)
      : manifest.artifacts;

    if (artifactId && candidates.length === 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }

    const backfilled: string[] = [];
    for (const meta of candidates) {
      if (meta.archived || !isHtmlArtifactKind(meta.kind ?? 'design')) {
        continue;
      }
      const htmlPath = getArtifactHtmlPath(projectId, meta.id, homeDir);
      const html = await fs.readFile(htmlPath, 'utf8').catch(() => null);
      if (!html) {
        continue;
      }
      const declared = extractDeclaredMotionLibs(html);
      if (!declared.includes(libId)) {
        continue;
      }
      const normalized = normalizeArtifactMotionHtml(html);
      if (normalized !== html) {
        await writeFileAtomic(htmlPath, normalized);
      }
      await syncArtifactVendorFiles(
        projectId,
        meta.id,
        normalized,
        homeDir,
        expectedSha256Override ? { [libId]: expectedSha256Override } : undefined,
      );
      backfilled.push(meta.id);
    }
    return backfilled;
  });
}

export async function installVendorLib(
  rawLibId: string,
  options: InstallVendorLibOptions = {},
): Promise<InstallVendorLibResult> {
  const libId = rawLibId.trim().toLowerCase();
  if (!isVendorMotionLibId(libId)) {
    throw new StoreError(404, `Unknown vendor motion library "${rawLibId}".`, 'VENDOR_LIB_NOT_FOUND');
  }

  const entry = VENDOR_LIB_CATALOG[libId];
  let alreadyInstalled = true;

  if (!isBundledVendorLibId(libId)) {
    const existing = await readVerifiedCachedTier2Script(
      entry,
      options.homeDir,
      options.expectedSha256Override,
    );
    if (existing === null) {
      alreadyInstalled = false;
      const lockKey = `${options.homeDir ?? ''}::${entry.id}@${entry.version}`;
      let task = inFlightInstalls.get(lockKey);
      if (!task) {
        task = downloadAndVerifyTier2Lib(entry, options).finally(() => {
          inFlightInstalls.delete(lockKey);
        });
        inFlightInstalls.set(lockKey, task);
      }
      await task;
    }
  }

  let backfilledArtifacts: string[] = [];
  if (options.projectId?.trim()) {
    backfilledArtifacts = await backfillProjectArtifactsForLib(
      libId,
      options.projectId.trim(),
      options.artifactId?.trim() || undefined,
      options.homeDir,
      options.expectedSha256Override,
    );
  }

  const lib = await getVendorLibStatus(libId, options.homeDir, options.expectedSha256Override);
  return {
    lib,
    alreadyInstalled,
    backfilledArtifacts,
    updatedAt: new Date().toISOString(),
  };
}
