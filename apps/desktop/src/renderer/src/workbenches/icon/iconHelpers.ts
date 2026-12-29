import { buildIconArtifactSummary, ICON_STYLES } from '@antielement/shared';
import {
  isRecord,
  sanitizeSvgMarkup,
  type ArtifactSummary,
} from '../sharedWorkbenchTypes';

export { ICON_STYLES };
export type IconStyleKind = (typeof ICON_STYLES)[number];

export const ICON_PREVIEW_SIZES = [16, 20, 24, 32, 48, 96] as const;
export type IconPreviewSize = (typeof ICON_PREVIEW_SIZES)[number];

export const CANDIDATE_COMPARE_SIZES = [16, 20, 24, 48] as const;

export type IconSurfaceMode = 'light' | 'dark' | 'checkerboard';

export interface NormalizedIconVersion {
  versionId: string;
  name: string;
  style: IconStyleKind;
  svg: string;
  isRasterDataUri: boolean;
  weight?: number;
  addedWidth?: number;
  createdAt?: string;
  jobId?: string;
}

export interface NormalizedIconEntry {
  name: string;
  style: IconStyleKind;
  currentVersionId: string | null;
  previousVersionId: string | null;
  currentSvg: string;
  isRasterDataUri: boolean;
  weight?: number;
  history: NormalizedIconVersion[];
}

export interface NormalizedIconCandidate {
  name: string;
  style: IconStyleKind;
  currentVersion: NormalizedIconVersion | null;
  primaryOption: NormalizedIconVersion;
  heavierOption: NormalizedIconVersion | null;
}

export interface NormalizedIconPayload {
  style: IconStyleKind;
  revision: number;
  icons: NormalizedIconEntry[];
  candidates: NormalizedIconCandidate[];
  raw: Record<string, unknown>;
}

export function normalizeIconStyle(value: unknown, fallback: IconStyleKind = 'outline'): IconStyleKind {
  if (typeof value === 'string' && (ICON_STYLES as readonly string[]).includes(value)) {
    return value as IconStyleKind;
  }
  return fallback;
}

function readCleanedGraphic(raw: unknown): { svg: string; isRasterDataUri: boolean } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { svg: '', isRasterDataUri: false };
  }
  const trimmed = raw.trim();
  if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(trimmed)) {
    return { svg: trimmed, isRasterDataUri: true };
  }
  const clean = sanitizeSvgMarkup(trimmed);
  return { svg: clean, isRasterDataUri: false };
}

export function parseVersionObject(
  raw: unknown,
  fallbackName: string,
  fallbackStyle: IconStyleKind,
  fallbackId: string,
): NormalizedIconVersion | null {
  if (typeof raw === 'string') {
    const graphic = readCleanedGraphic(raw);
    if (!graphic.svg) return null;
    return {
      versionId: fallbackId,
      name: fallbackName,
      style: fallbackStyle,
      svg: graphic.svg,
      isRasterDataUri: graphic.isRasterDataUri,
    };
  }
  if (!isRecord(raw)) return null;
  const versionId =
    (typeof raw.versionId === 'string' && raw.versionId.trim()) ||
    (typeof raw.id === 'string' && raw.id.trim()) ||
    fallbackId;
  const name =
    (typeof raw.name === 'string' && raw.name.trim()) || fallbackName;
  const style = normalizeIconStyle(raw.style, fallbackStyle);
  const rawGraphic = raw.svg ?? raw.content ?? raw.markup ?? raw.dataUri ?? '';
  const graphic = readCleanedGraphic(rawGraphic);
  return {
    versionId,
    name,
    style,
    svg: graphic.svg,
    isRasterDataUri: graphic.isRasterDataUri,
    ...(typeof raw.weight === 'number' ? { weight: raw.weight } : {}),
    ...(typeof raw.addedWidth === 'number' ? { addedWidth: raw.addedWidth } : {}),
    ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
    ...(typeof raw.jobId === 'string' ? { jobId: raw.jobId } : {}),
  };
}

/**
 * Normalizes any icon artifact JSON payload (whether dictionary-based catalog from
 * `iconArtifactService` or array-based payload from MCP `upsert_typed_artifact`)
 * into a deterministic UI model with resolved histories and pending candidate pairs.
 */
export function normalizeIconPayload(
  rawPayload: Record<string, unknown> | null | undefined,
): NormalizedIconPayload {
  const raw = isRecord(rawPayload) ? rawPayload : {};
  const defaultStyle = normalizeIconStyle(raw.style, 'outline');
  const revision =
    typeof raw.revision === 'number' && Number.isFinite(raw.revision)
      ? Math.max(0, Math.floor(raw.revision))
      : 0;

  const versionsById = new Map<string, NormalizedIconVersion>();
  if (isRecord(raw.versions)) {
    for (const [verKey, verVal] of Object.entries(raw.versions)) {
      const parsed = parseVersionObject(verVal, '', defaultStyle, verKey);
      if (parsed) {
        versionsById.set(parsed.versionId, parsed);
      }
    }
  } else if (Array.isArray(raw.versions)) {
    raw.versions.forEach((verVal, idx) => {
      const parsed = parseVersionObject(verVal, '', defaultStyle, `ver-${idx + 1}`);
      if (parsed) {
        versionsById.set(parsed.versionId, parsed);
      }
    });
  }

  const entriesByName = new Map<string, NormalizedIconEntry>();
  const referencedHistoryIds = new Set<string>();

  const registerIconRecord = (iconName: string, entryRaw: unknown) => {
    if (!iconName) return;
    if (typeof entryRaw === 'string') {
      const graphic = readCleanedGraphic(entryRaw);
      if (!graphic.svg) return;
      const syntheticId = `${iconName}-current`;
      const ver: NormalizedIconVersion = {
        versionId: syntheticId,
        name: iconName,
        style: defaultStyle,
        svg: graphic.svg,
        isRasterDataUri: graphic.isRasterDataUri,
      };
      entriesByName.set(iconName, {
        name: iconName,
        style: defaultStyle,
        currentVersionId: syntheticId,
        previousVersionId: null,
        currentSvg: graphic.svg,
        isRasterDataUri: graphic.isRasterDataUri,
        history: [ver],
      });
      return;
    }

    if (!isRecord(entryRaw)) return;

    const currentVersionId =
      typeof entryRaw.current === 'string' && entryRaw.current.trim()
        ? entryRaw.current.trim()
        : typeof entryRaw.currentVersionId === 'string' && entryRaw.currentVersionId.trim()
          ? entryRaw.currentVersionId.trim()
          : null;
    const previousVersionId =
      typeof entryRaw.previous === 'string' && entryRaw.previous.trim()
        ? entryRaw.previous.trim()
        : typeof entryRaw.previousVersionId === 'string' && entryRaw.previousVersionId.trim()
          ? entryRaw.previousVersionId.trim()
          : null;

    if (currentVersionId) referencedHistoryIds.add(currentVersionId);
    if (previousVersionId) referencedHistoryIds.add(previousVersionId);

    const history: NormalizedIconVersion[] = [];
    if (Array.isArray(entryRaw.history)) {
      entryRaw.history.forEach((histItem, idx) => {
        if (typeof histItem === 'string') {
          referencedHistoryIds.add(histItem);
          const known = versionsById.get(histItem);
          if (known) {
            history.push({ ...known, name: known.name || iconName });
          } else if (histItem !== currentVersionId) {
            // Keep restorable IDs even before opening this icon's version previews.
            history.push({ name: iconName, versionId: histItem, style: defaultStyle,
              svg: '', isRasterDataUri: false });
          }
        } else {
          const parsed = parseVersionObject(
            histItem,
            iconName,
            normalizeIconStyle(entryRaw.style, defaultStyle),
            `${iconName}-h${idx + 1}`,
          );
          if (parsed) {
            referencedHistoryIds.add(parsed.versionId);
            versionsById.set(parsed.versionId, parsed);
            history.push(parsed);
          }
        }
      });
    }

    const currentFromMap = currentVersionId ? versionsById.get(currentVersionId) : undefined;
    const directGraphic = readCleanedGraphic(
      entryRaw.svg ?? entryRaw.content ?? entryRaw.currentSvg ?? '',
    );
    const resolvedSvg = currentFromMap?.svg || directGraphic.svg;
    const resolvedIsRaster = currentFromMap?.isRasterDataUri ?? directGraphic.isRasterDataUri;
    const resolvedStyle = normalizeIconStyle(
      entryRaw.style ?? currentFromMap?.style,
      defaultStyle,
    );
    const resolvedWeight =
      typeof entryRaw.weight === 'number' ? entryRaw.weight : currentFromMap?.weight;

    if (currentFromMap && !history.some((h) => h.versionId === currentFromMap.versionId)) {
      history.push({ ...currentFromMap, name: iconName });
    } else if (!currentFromMap && resolvedSvg) {
      const fallbackVerId = currentVersionId ?? `${iconName}-inline`;
      const inlineVer: NormalizedIconVersion = {
        versionId: fallbackVerId,
        name: iconName,
        style: resolvedStyle,
        svg: resolvedSvg,
        isRasterDataUri: resolvedIsRaster,
        ...(resolvedWeight !== undefined ? { weight: resolvedWeight } : {}),
      };
      if (!history.some((h) => h.versionId === fallbackVerId)) {
        history.push(inlineVer);
      }
    }

    entriesByName.set(iconName, {
      name: iconName,
      style: resolvedStyle,
      currentVersionId,
      previousVersionId,
      currentSvg: resolvedSvg,
      isRasterDataUri: resolvedIsRaster,
      ...(resolvedWeight !== undefined ? { weight: resolvedWeight } : {}),
      history,
    });
  };

  if (isRecord(raw.icons)) {
    for (const [iconKey, iconVal] of Object.entries(raw.icons)) {
      registerIconRecord(iconKey, iconVal);
    }
  } else if (Array.isArray(raw.icons)) {
    for (const iconVal of raw.icons) {
      if (isRecord(iconVal) && typeof iconVal.name === 'string') {
        registerIconRecord(iconVal.name.trim(), iconVal);
      }
    }
  }

  // Group pending candidates from explicit `candidates` / `pendingCandidates` OR unapproved versions
  const candidatesByName = new Map<string, NormalizedIconVersion[]>();
  const rawCandidates = Array.isArray(raw.candidates)
    ? raw.candidates
    : Array.isArray(raw.pendingCandidates)
      ? raw.pendingCandidates
      : null;

  if (rawCandidates) {
    rawCandidates.forEach((candItem, idx) => {
      if (isRecord(candItem) && Array.isArray(candItem.versions)) {
        candItem.versions.forEach((nested, nIdx) => {
          const parsed = parseVersionObject(nested, '', defaultStyle, `cand-${idx}-${nIdx}`);
          if (parsed && parsed.name && parsed.svg) {
            const list = candidatesByName.get(parsed.name) ?? [];
            list.push(parsed);
            candidatesByName.set(parsed.name, list);
          }
        });
        return;
      }
      if (
        isRecord(candItem) &&
        typeof candItem.name === 'string' &&
        (candItem.primaryOption || candItem.content || candItem.svg || candItem.versionId)
      ) {
        const name = candItem.name.trim();
        if (isRecord(candItem.primaryOption)) {
          const primary = parseVersionObject(
            candItem.primaryOption,
            name,
            defaultStyle,
            `${name}-cand-primary`,
          );
          if (primary && primary.svg) {
            const list = candidatesByName.get(name) ?? [];
            list.push(primary);
            if (isRecord(candItem.heavierOption)) {
              const heavier = parseVersionObject(
                candItem.heavierOption,
                name,
                defaultStyle,
                `${name}-cand-heavier`,
              );
              if (heavier && heavier.svg) {
                list.push({
                  ...heavier,
                  addedWidth: heavier.addedWidth ?? 0.35,
                });
              }
            }
            candidatesByName.set(name, list);
          }
          return;
        }
        const parsed = parseVersionObject(candItem, name, defaultStyle, `${name}-cand-${idx}`);
        if (parsed && parsed.svg) {
          const list = candidatesByName.get(name) ?? [];
          list.push(parsed);
          if (typeof candItem.adjusted === 'string' || isRecord(candItem.adjusted)) {
            const heavier = parseVersionObject(
              typeof candItem.adjusted === 'string'
                ? { svg: candItem.adjusted, addedWidth: 0.35 }
                : candItem.adjusted,
              name,
              parsed.style,
              `${name}-cand-${idx}-heavy`,
            );
            if (heavier && heavier.svg) {
              list.push({ ...heavier, addedWidth: heavier.addedWidth ?? 0.35 });
            }
          }
          candidatesByName.set(name, list);
        }
      }
    });
  } else {
    // Detect unapproved versions in `versions` map that are not yet in any icon's approved history
    for (const ver of versionsById.values()) {
      if (ver.name && ver.svg && !referencedHistoryIds.has(ver.versionId)) {
        const list = candidatesByName.get(ver.name) ?? [];
        list.push(ver);
        candidatesByName.set(ver.name, list);
      }
    }
  }

  const candidates: NormalizedIconCandidate[] = [];
  for (const [name, list] of candidatesByName.entries()) {
    if (list.length === 0) continue;
    const sorted = [...list].sort((a, b) => (a.addedWidth ?? 0) - (b.addedWidth ?? 0));
    const primary = sorted[0];
    if (!primary) continue;
    const heavier = sorted.find((v) => v.versionId !== primary.versionId && (v.addedWidth ?? 0) > 0) ?? sorted[1] ?? null;
    const existing = entriesByName.get(name);
    const currentVersion: NormalizedIconVersion | null =
      existing && existing.currentSvg
        ? {
            versionId: existing.currentVersionId ?? `${name}-current`,
            name,
            style: existing.style,
            svg: existing.currentSvg,
            isRasterDataUri: existing.isRasterDataUri,
            ...(existing.weight !== undefined ? { weight: existing.weight } : {}),
          }
        : null;

    candidates.push({
      name,
      style: primary.style,
      currentVersion,
      primaryOption: primary,
      heavierOption: heavier ?? null,
    });
  }

  const icons = [...entriesByName.values()]
    .filter((entry) => Boolean(entry.currentSvg) || entry.history.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    style: defaultStyle,
    revision,
    icons,
    candidates,
    raw,
  };
}

export function deriveIconNameFromFilename(filename: string): string {
  const base = filename
    .replace(/\.svg$/i, '')
    .trim()
    .toLowerCase();
  if (/^(?:custom):[a-z0-9-]+$/.test(base)) {
    return base;
  }
  const slug = base
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `custom:${slug || 'icon'}`;
}

export function buildIconSummary(payload: NormalizedIconPayload): ArtifactSummary {
  return buildIconArtifactSummary({
    ...payload, icons: Object.fromEntries(payload.icons.map(i => [
      i.name, { current: i.currentSvg ? i.currentVersionId ?? i.name : null, svg: i.currentSvg },
    ])),
  });
}

export function buildIconStarterPrompt(
  projectName: string,
  projectId: string,
  artifactId: string,
  style: IconStyleKind,
): string {
  return [
    `Use /custom-icons to forge a cohesive "${style}" icon set in project "${projectName}" (projectId="${projectId}", artifactId="${artifactId}").`,
    'Use icon_artifact_op in this same project and artifact for prepare, compile, and select. Keep the jobId from prepare.',
    'Start with 12 core product icons (e.g. custom:compass, custom:sparkles-badge, custom:layers-stack, custom:shield-check, custom:sliders-tune, custom:bell-alert) with consistent optical weight, corner radius, and 24x24 keyline balance, then open the artifact for candidate review.',
  ].join('\n');
}
