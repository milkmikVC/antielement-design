import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { getArtifactDir, getProjectDir } from '@antielement/shared';
import { builtinIcon, iconName, notices, type IconStyle } from '@antielement/icon-forge';
import { inlineIcon } from '../iconBindings.js';
import { StoreError, withProjectLock, writeFileAtomic } from '../store.js';
import {
  loadOrInitDomainArtifactMeta,
  readDomainPayloadOrDefault,
  readExtendedArtifactLocks,
  saveDomainPayloadAndMeta,
  sha256Hex,
} from './artifactStorage.js';
import type {
  ArtifactSummary,
  IconArtifactPayload,
  IconVersionMeta,
} from './contractTypes.js';

export const VALID_ICON_STYLES: ReadonlySet<IconStyle> = new Set([
  'outline',
  'solid',
  'chunky',
  'duotone',
  'clay',
]);
export const ICON_UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const ICON_BARE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface IconJobCell {
  name: string;
  source?: string;
  brief?: string;
  reference?: boolean;
  versionId?: string;
}

export interface IconJobSpec {
  style: IconStyle;
  cells: IconJobCell[];
  prompt: string;
  revision: number;
  referenceWeight: number;
}

export function iconCheck(
  ok: unknown,
  message: string,
  status: 400 | 404 | 409 | 423 = 400,
): asserts ok {
  if (!ok) throw new StoreError(status, message);
}

export function normalizeIconKey(raw: unknown): string {
  iconCheck(typeof raw === 'string' && raw.trim().length > 0, 'Icon name is required.');
  const trimmed = raw.trim().toLowerCase().replace(/\.svg$/i, '');
  if (iconName.test(trimmed)) return trimmed;
  if (ICON_BARE_SLUG_RE.test(trimmed)) return `custom:${trimmed}`;
  throw new StoreError(
    400,
    `Invalid icon name "${raw}". Use lucide:name, heroicons:name, custom:name, or a lowercase slug.`,
  );
}

export function validateIconUuid(id: unknown, label = 'ID'): asserts id is string {
  iconCheck(typeof id === 'string' && ICON_UUID_RE.test(id), `Invalid ${label}.`);
}

export function createDefaultIconPayload(): IconArtifactPayload {
  return {
    schemaVersion: 1,
    style: 'outline',
    revision: 0,
    icons: {},
    candidates: [],
  };
}

export function buildIconArtifactSummary(payload: IconArtifactPayload): ArtifactSummary {
  const approvedEntries = Object.entries(payload.icons).filter(([, entry]) =>
    Boolean(entry.current),
  );
  const previewSvgs: string[] = [];
  for (const [, entry] of approvedEntries) {
    if (entry.svg && previewSvgs.length < 8) {
      previewSvgs.push(entry.svg);
    }
  }
  return {
    kind: 'icon',
    style: payload.style || 'outline',
    count: approvedEntries.length,
    revision: payload.revision,
    ...(payload.candidates.length > 0 ? { pendingCandidates: payload.candidates.length } : {}),
    ...(previewSvgs.length > 0 ? { previewSvgs } : {}),
  };
}

export function assertExpectedIconRevision(payload: IconArtifactPayload, expected: unknown): void {
  if (expected !== undefined && expected !== payload.revision) {
    throw new StoreError(
      409,
      `Icon artifact revision mismatch (expected ${String(expected)}, current ${payload.revision}).`,
      'VERSION_CONFLICT',
    );
  }
}

export function isIconLocked(name: string, lockedItems?: string[]): boolean {
  if (!lockedItems || lockedItems.length === 0) return false;
  const set = new Set(lockedItems.map((s) => s.trim().toLowerCase()));
  const lower = name.toLowerCase();
  const bare = lower.includes(':') ? lower.split(':')[1]! : lower;
  return set.has(lower) || set.has(bare) || set.has(`custom:${bare}`);
}

export async function readIconJsonFile<T>(filePath: string, notFoundMessage: string): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, notFoundMessage);
    }
    throw err;
  }
}

export async function loadIconVersion(
  artifactDir: string,
  expectedName: string,
  versionId: string,
): Promise<{ meta: IconVersionMeta; filePath: string; content: string }> {
  validateIconUuid(versionId, 'icon versionId');
  const base = path.join(artifactDir, 'versions', versionId);
  const meta = await readIconJsonFile<IconVersionMeta>(
    `${base}.json`,
    `Icon version "${versionId}" not found.`,
  );
  iconCheck(
    meta.name === expectedName && meta.versionId === versionId,
    `Icon version "${versionId}" belongs to "${meta.name}", not "${expectedName}".`,
  );
  const isPng = meta.style === 'clay';
  const filePath = `${base}${isPng ? '.png' : '.svg'}`;
  const bytes = await fs.readFile(filePath);
  if (sha256Hex(bytes) !== meta.digest) {
    throw new StoreError(409, `Icon version "${versionId}" failed integrity check on disk.`);
  }
  const content = isPng
    ? `data:image/png;base64,${bytes.toString('base64')}`
    : bytes.toString('utf8');
  return { meta, filePath, content };
}

export async function resolveIconCellDrawing(
  artifactDir: string,
  cell: IconJobCell,
): Promise<string | undefined> {
  if (cell.versionId) {
    return (await loadIconVersion(artifactDir, cell.name, cell.versionId)).content;
  }
  return builtinIcon(cell.source ?? cell.name);
}

export function matchCanvasIconSlot(
  attrVal: string,
  alias: string,
  payload: IconArtifactPayload,
  filterSet: Set<string> | null,
  explicitSlotAlias?: string,
): string | null {
  let targetRaw: string;
  let isExplicitAliasMatch = false;

  if (attrVal.startsWith('@')) {
    const slashIdx = attrVal.indexOf('/');
    if (slashIdx <= 1) return null;
    const slotAlias = attrVal.slice(1, slashIdx).trim();
    if (slotAlias !== alias) return null;
    targetRaw = attrVal.slice(slashIdx + 1).trim();
    isExplicitAliasMatch = true;
  } else {
    if (explicitSlotAlias && explicitSlotAlias !== alias) return null;
    targetRaw = attrVal.trim();
  }

  if (!targetRaw) return null;

  let resolvedKey: string | undefined;
  const lower = targetRaw.toLowerCase();
  if (payload.icons[lower]?.current || (isExplicitAliasMatch && iconName.test(lower))) {
    resolvedKey = lower;
  } else if (ICON_BARE_SLUG_RE.test(lower)) {
    const customKey = `custom:${lower}`;
    if (payload.icons[customKey]?.current) {
      resolvedKey = customKey;
    } else {
      const suffixMatches = Object.keys(payload.icons).filter(
        (k) => Boolean(payload.icons[k]?.current) && k.split(':')[1] === lower,
      );
      if (suffixMatches.length === 1) {
        resolvedKey = suffixMatches[0];
      } else if (isExplicitAliasMatch) {
        resolvedKey = customKey;
      }
    }
  }

  if (!resolvedKey) return null;
  if (filterSet && !filterSet.has(resolvedKey)) return null;

  const approvedContent =
    payload.icons[resolvedKey]?.svg ??
    (isExplicitAliasMatch || (filterSet && filterSet.has(resolvedKey))
      ? builtinIcon(resolvedKey)
      : undefined);

  if (!approvedContent) {
    if (isExplicitAliasMatch || (filterSet && filterSet.has(resolvedKey))) {
      throw new StoreError(400, `No approved icon found for "${resolvedKey}" in @${alias}.`);
    }
    return null;
  }

  return inlineIcon(approvedContent);
}

/**
 * Non-destructively imports legacy project-level icons (`projects/<projectId>/icons/`)
 * into a dedicated `kind: "icon"` artifact without deleting or altering legacy files.
 */
export async function importLegacyProjectIconsToArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<{
  importedCount: number;
  revision: number;
  payload: IconArtifactPayload;
  summary: ArtifactSummary;
}> {
  return withProjectLock(projectId, homeDir, async () => {
    const manifestCtx = await loadOrInitDomainArtifactMeta(projectId, artifactId, 'icon', {
      homeDir,
      requireUnlocked: true,
      createIfMissing: true,
      defaultTitle: 'Project Icons',
    });
    const locks = await readExtendedArtifactLocks(projectId, artifactId, homeDir);
    const payload = await readDomainPayloadOrDefault(
      projectId,
      artifactId,
      'icon',
      createDefaultIconPayload,
      homeDir,
    );
    const legacyDir = path.join(getProjectDir(projectId, homeDir), 'icons');
    let legacyManifest: {
      revision: number;
      icons: Record<string, { current: string | null; previous?: string | null; history: string[] }>;
    };
    try {
      legacyManifest = JSON.parse(
        await fs.readFile(path.join(legacyDir, 'manifest.json'), 'utf8'),
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const summary = buildIconArtifactSummary(payload);
        return { importedCount: 0, revision: payload.revision, payload, summary };
      }
      throw err;
    }

    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    let importedCount = 0;
    let detectedStyle: IconStyle | undefined;

    for (const [rawName, legacyEntry] of Object.entries(legacyManifest.icons ?? {})) {
      const name = normalizeIconKey(rawName);
      if (isIconLocked(name, locks.items)) continue;
      const versionIds = Array.from(
        new Set(
          [
            ...(legacyEntry.history ?? []),
            legacyEntry.previous ?? undefined,
            legacyEntry.current ?? undefined,
          ].filter((v): v is string => typeof v === 'string' && ICON_UUID_RE.test(v)),
        ),
      );
      if (versionIds.length === 0 && !legacyEntry.current) continue;

      for (const vid of versionIds) {
        const srcMetaPath = path.join(legacyDir, 'versions', `${vid}.json`);
        const dstMetaPath = path.join(artifactDir, 'versions', `${vid}.json`);
        try {
          await fs.access(dstMetaPath);
        } catch {
          const rawMeta = await fs.readFile(srcMetaPath, 'utf8').catch(() => null);
          if (!rawMeta) continue;
          const parsedMeta = JSON.parse(rawMeta) as IconVersionMeta;
          const ext = parsedMeta.style === 'clay' ? '.png' : '.svg';
          const assetBytes = await fs.readFile(path.join(legacyDir, 'versions', `${vid}${ext}`));
          await writeFileAtomic(path.join(artifactDir, 'versions', `${vid}${ext}`), assetBytes);
          await writeFileAtomic(
            dstMetaPath,
            JSON.stringify({ ...parsedMeta, name, source: 'legacy' }, null, 2) + '\n',
          );
        }
      }

      const existing = payload.icons[name] ?? { current: null, history: [] };
      const mergedHistory = Array.from(new Set([...existing.history, ...versionIds]));
      const targetCurrent = legacyEntry.current ?? existing.current;
      let currentSvg = existing.svg;
      let currentStyle = existing.style;
      let currentWeight = existing.weight;

      if (targetCurrent) {
        const loaded = await loadIconVersion(artifactDir, name, targetCurrent);
        currentSvg = loaded.content;
        currentStyle = loaded.meta.style;
        currentWeight = loaded.meta.weight;
        detectedStyle ??= loaded.meta.style;
      }

      if (existing.current !== targetCurrent || mergedHistory.length !== existing.history.length) {
        payload.icons[name] = {
          current: targetCurrent,
          ...(legacyEntry.previous !== undefined
            ? { previous: legacyEntry.previous }
            : existing.previous !== undefined
              ? { previous: existing.previous }
              : {}),
          history: mergedHistory,
          ...(currentSvg ? { svg: currentSvg } : {}),
          ...(currentStyle ? { style: currentStyle } : {}),
          ...(currentWeight !== undefined ? { weight: currentWeight } : {}),
          updatedAt: new Date().toISOString(),
        };
        importedCount += 1;
      }
    }

    if (importedCount > 0) {
      if (payload.revision === 0 && detectedStyle) payload.style = detectedStyle;
      payload.revision += 1;
    }

    const summary = buildIconArtifactSummary(payload);
    await saveDomainPayloadAndMeta(
      projectId,
      artifactId,
      'icon',
      payload,
      summary,
      manifestCtx,
      homeDir,
    );
    return { importedCount, revision: payload.revision, payload, summary };
  });
}

export async function exportIconArtifactZip(
  artifactId: string,
  artifactDir: string,
  payload: IconArtifactPayload,
  body: Record<string, unknown>,
) {
  if (body.expectedRevision !== undefined) {
    assertExpectedIconRevision(payload, body.expectedRevision);
  }
  const requestedNames = Array.isArray(body.names)
    ? body.names.map((n) => normalizeIconKey(n))
    : Object.keys(payload.icons).filter((k) =>
        Boolean(payload.icons[k]?.current || payload.icons[k]?.svg),
      );
  iconCheck(
    requestedNames.length > 0 && requestedNames.length <= 500,
    'Select 1–500 approved icons to export.',
  );

  const files: Record<string, Uint8Array> = {};
  const index: Record<string, string> = {};
  for (const name of new Set(requestedNames)) {
    const entry = payload.icons[name];
    const currentId = entry?.current;
    let content = '';
    let isPng = false;
    if (currentId && ICON_UUID_RE.test(currentId)) {
      const loaded = await loadIconVersion(artifactDir, name, currentId).catch(() => null);
      if (loaded) {
        content = loaded.content;
        isPng = loaded.meta.style === 'clay' || content.startsWith('data:image/png;base64,');
      }
    }
    if (!content && typeof entry?.svg === 'string' && entry.svg.trim()) {
      content = entry.svg.trim();
      isPng = content.startsWith('data:image/png;base64,');
    }
    iconCheck(content, `No approved version for "${name}".`);
    const fileName = `${name.replace(':', '-')}${isPng ? '.png' : '.svg'}`;
    files[fileName] = isPng
      ? new Uint8Array(Buffer.from(content.split(',')[1]!, 'base64'))
      : strToU8(content);
    index[name] = fileName;
  }
  files['icons.json'] = strToU8(JSON.stringify(index, null, 2) + '\n');
  for (const [licName, text] of Object.entries(notices)) {
    files[`licenses/${licName}`] = strToU8(text);
  }

  const zipBytes = Buffer.from(zipSync(files));
  const fileName = `${artifactId}-icons-r${payload.revision}.zip`;
  const zipPath = path.join(artifactDir, 'exports', `${randomUUID()}.zip`);
  await writeFileAtomic(zipPath, zipBytes);

  return {
    zipPath,
    fileName,
    zipBuffer: zipBytes,
    zipBase64: zipBytes.toString('base64'),
    revision: payload.revision,
    files: index,
  };
}

