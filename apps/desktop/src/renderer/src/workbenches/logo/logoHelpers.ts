import {
  isRecord,
  sanitizeSvgMarkup,
  type ArtifactSummary,
} from '../sharedWorkbenchTypes';

export const LOGO_LOCKUPS = ['mark', 'wordmark', 'horizontal', 'stacked', 'favicon'] as const;
export type LogoLockupKind = (typeof LOGO_LOCKUPS)[number];

export const LOGO_COLORWAYS = ['full', 'mono-dark', 'mono-light'] as const;
export type LogoColorwayKind = (typeof LOGO_COLORWAYS)[number];

export interface NormalizedLogoCell {
  key: string;
  lockup: LogoLockupKind;
  colorway: LogoColorwayKind;
  svg: string;
  versionId: string | null;
}

export interface NormalizedLogoCandidate {
  versionId: string;
  lockup: LogoLockupKind;
  colorway: LogoColorwayKind;
  svg: string;
  label?: string;
}

export interface NormalizedLogoPayload {
  brandName: string;
  revision: number;
  clearspaceRatio: number;
  cells: Record<string, NormalizedLogoCell>;
  candidates: NormalizedLogoCandidate[];
  populatedCount: number;
  raw: Record<string, unknown>;
}

export function makeLogoCellKey(lockup: LogoLockupKind, colorway: LogoColorwayKind): string {
  return `${lockup}:${colorway}`;
}

export function parseLogoCellKey(
  itemKey: string,
): { lockup: LogoLockupKind; colorway: LogoColorwayKind } | null {
  const [rawLockup, rawColorway] = itemKey.split(':');
  if (
    rawLockup &&
    rawColorway &&
    (LOGO_LOCKUPS as readonly string[]).includes(rawLockup) &&
    (LOGO_COLORWAYS as readonly string[]).includes(rawColorway)
  ) {
    return {
      lockup: rawLockup as LogoLockupKind,
      colorway: rawColorway as LogoColorwayKind,
    };
  }
  return null;
}

function normalizeLockupName(raw: unknown): LogoLockupKind | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'logomark') return 'mark';
  if ((LOGO_LOCKUPS as readonly string[]).includes(lower)) {
    return lower as LogoLockupKind;
  }
  return null;
}

function normalizeColorwayName(raw: unknown): LogoColorwayKind | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'full-color' || lower === 'color') return 'full';
  if (lower === 'reversed' || lower === 'light') return 'mono-light';
  if (lower === 'dark') return 'mono-dark';
  if ((LOGO_COLORWAYS as readonly string[]).includes(lower)) {
    return lower as LogoColorwayKind;
  }
  return null;
}

export function normalizeLogoPayload(
  rawPayload: Record<string, unknown> | null | undefined,
  fallbackBrandName = 'Brand',
): NormalizedLogoPayload {
  const raw = isRecord(rawPayload) ? rawPayload : {};
  const brandName =
    (typeof raw.brandName === 'string' && raw.brandName.trim()) ||
    (typeof raw.title === 'string' && raw.title.trim()) ||
    fallbackBrandName;

  const revision =
    typeof raw.revision === 'number' && Number.isFinite(raw.revision)
      ? Math.max(0, Math.floor(raw.revision))
      : 0;

  const clearspaceRatio =
    typeof raw.clearspaceRatio === 'number' &&
    Number.isFinite(raw.clearspaceRatio) &&
    raw.clearspaceRatio >= 0.05 &&
    raw.clearspaceRatio <= 0.8
      ? Number(raw.clearspaceRatio.toFixed(2))
      : 0.25;

  const cells: Record<string, NormalizedLogoCell> = {};
  for (const lockup of LOGO_LOCKUPS) {
    for (const colorway of LOGO_COLORWAYS) {
      const key = makeLogoCellKey(lockup, colorway);
      cells[key] = {
        key,
        lockup,
        colorway,
        svg: '',
        versionId: null,
      };
    }
  }

  const versionsMap = new Map<string, string>();
  if (isRecord(raw.versions)) {
    for (const [verId, verVal] of Object.entries(raw.versions)) {
      if (typeof verVal === 'string') {
        const clean = sanitizeSvgMarkup(verVal);
        if (clean) versionsMap.set(verId, clean);
      } else if (isRecord(verVal)) {
        const clean = sanitizeSvgMarkup(
          typeof verVal.svg === 'string'
            ? verVal.svg
            : typeof verVal.content === 'string'
              ? verVal.content
              : '',
        );
        if (clean) versionsMap.set(verId, clean);
      }
    }
  }

  const setCellValue = (
    lockup: LogoLockupKind,
    colorway: LogoColorwayKind,
    entryRaw: unknown,
  ) => {
    const key = makeLogoCellKey(lockup, colorway);
    if (typeof entryRaw === 'string') {
      const fromVersion = versionsMap.get(entryRaw);
      const clean = fromVersion ?? sanitizeSvgMarkup(entryRaw);
      if (clean) {
        cells[key] = {
          key,
          lockup,
          colorway,
          svg: clean,
          versionId: fromVersion ? entryRaw : null,
        };
      }
      return;
    }
    if (!isRecord(entryRaw)) return;
    const versionId =
      (typeof entryRaw.current === 'string' && entryRaw.current.trim()) ||
      (typeof entryRaw.versionId === 'string' && entryRaw.versionId.trim()) ||
      null;
    const rawSvg =
      (typeof entryRaw.svg === 'string' && entryRaw.svg) ||
      (typeof entryRaw.content === 'string' && entryRaw.content) ||
      (versionId ? versionsMap.get(versionId) ?? '' : '');
    const clean = sanitizeSvgMarkup(rawSvg);
    if (clean) {
      cells[key] = {
        key,
        lockup,
        colorway,
        svg: clean,
        versionId,
      };
    }
  };

  // Support nested `variants[lockup][colorway]` (daemon LogoArtifactPayload) and `lockups[lockup][colorway]`
  for (const nestedMap of [raw.variants, raw.lockups]) {
    if (!isRecord(nestedMap)) continue;
    for (const [lKey, lVal] of Object.entries(nestedMap)) {
      const lockup = normalizeLockupName(lKey);
      if (!lockup) continue;
      if (typeof lVal === 'string') {
        setCellValue(lockup, 'full', lVal);
      } else if (isRecord(lVal)) {
        if (typeof lVal.svg === 'string' || typeof lVal.content === 'string') {
          setCellValue(lockup, 'full', lVal);
        }
        for (const [cKey, cVal] of Object.entries(lVal)) {
          const colorway = normalizeColorwayName(cKey);
          if (colorway) {
            setCellValue(lockup, colorway, cVal);
          }
        }
      }
    }
  }

  // Support flat `cells["mark:full"]`
  if (isRecord(raw.cells)) {
    for (const [cellKey, cellVal] of Object.entries(raw.cells)) {
      const parsed = parseLogoCellKey(cellKey);
      if (parsed) {
        setCellValue(parsed.lockup, parsed.colorway, cellVal);
      }
    }
  }

  // Support `variants` array
  if (Array.isArray(raw.variants)) {
    for (const v of raw.variants) {
      if (!isRecord(v)) continue;
      const lockup = normalizeLockupName(v.lockup);
      const colorway = normalizeColorwayName(v.colorway) ?? 'full';
      if (lockup) {
        setCellValue(lockup, colorway, v);
      }
    }
  }

  const candidates: NormalizedLogoCandidate[] = [];
  if (Array.isArray(raw.candidates)) {
    raw.candidates.forEach((cand, idx) => {
      if (!isRecord(cand)) return;
      const lockup = normalizeLockupName(cand.lockup) ?? 'mark';
      const colorway = normalizeColorwayName(cand.colorway) ?? 'full';
      const versionId =
        (typeof cand.versionId === 'string' && cand.versionId.trim()) ||
        (typeof cand.id === 'string' && cand.id.trim()) ||
        `logo-cand-${idx + 1}`;
      const rawSvg =
        (typeof cand.svg === 'string' && cand.svg) ||
        (typeof cand.content === 'string' && cand.content) ||
        versionsMap.get(versionId) ||
        '';
      const clean = sanitizeSvgMarkup(rawSvg);
      if (clean) {
        candidates.push({
          versionId,
          lockup,
          colorway,
          svg: clean,
          ...(typeof cand.label === 'string' ? { label: cand.label } : {}),
        });
      }
    });
  }

  const populatedCount = Object.values(cells).filter((c) => Boolean(c.svg)).length;

  return {
    brandName,
    revision,
    clearspaceRatio,
    cells,
    candidates,
    populatedCount,
    raw,
  };
}

export function pickBestMockupSvg(
  payload: NormalizedLogoPayload,
  preferredLockups: readonly LogoLockupKind[],
  preferredColorways: readonly LogoColorwayKind[],
): string {
  for (const lockup of preferredLockups) {
    for (const colorway of preferredColorways) {
      const cell = payload.cells[makeLogoCellKey(lockup, colorway)];
      if (cell?.svg) {
        return cell.svg;
      }
    }
  }
  const anyCell = Object.values(payload.cells).find((c) => Boolean(c.svg));
  return anyCell?.svg ?? '';
}

export function serializeLogoPayload(payload: NormalizedLogoPayload): Record<string, unknown> {
  const lockupsObj: Record<string, Record<string, unknown>> = {};
  const variantsObj: Record<string, Record<string, unknown>> = {};
  const prevVariants = isRecord(payload.raw.variants) ? payload.raw.variants : {};

  for (const lockup of LOGO_LOCKUPS) {
    const cwMap: Record<string, unknown> = {};
    const varCwMap: Record<string, unknown> = {};
    const prevRow = isRecord(prevVariants[lockup]) ? prevVariants[lockup] : {};

    for (const colorway of LOGO_COLORWAYS) {
      const cell = payload.cells[makeLogoCellKey(lockup, colorway)];
      if (cell?.svg) {
        cwMap[colorway] = {
          svg: cell.svg,
          ...(cell.versionId ? { versionId: cell.versionId } : {}),
        };
        const prevCell = isRecord(prevRow[colorway]) ? prevRow[colorway] : {};
        const prevHist = Array.isArray(prevCell.history)
          ? prevCell.history.filter((h): h is string => typeof h === 'string')
          : [];
        const currentId = cell.versionId ?? `${lockup}:${colorway}-v${payload.revision}`;
        varCwMap[colorway] = {
          ...prevCell,
          current: currentId,
          history: prevHist.includes(currentId) ? prevHist : [...prevHist, currentId],
          svg: cell.svg,
        };
      }
    }
    if (Object.keys(cwMap).length > 0) {
      lockupsObj[lockup] = cwMap;
      variantsObj[lockup] = varCwMap;
    }
  }

  return {
    ...payload.raw,
    brandName: payload.brandName,
    revision: payload.revision,
    clearspaceRatio: payload.clearspaceRatio,
    variants: variantsObj,
    lockups: lockupsObj,
  };
}

export function buildLogoSummary(payload: NormalizedLogoPayload): ArtifactSummary {
  const usedLockups = new Set<string>();
  const usedColorways = new Set<string>();
  for (const cell of Object.values(payload.cells)) {
    if (cell.svg) {
      usedLockups.add(cell.lockup);
      usedColorways.add(cell.colorway);
    }
  }
  const primarySvg = pickBestMockupSvg(
    payload,
    ['mark', 'horizontal', 'favicon', 'wordmark', 'stacked'],
    ['full', 'mono-dark', 'mono-light'],
  );

  return {
    kind: 'logo',
    lockups: [...usedLockups],
    colorways: [...usedColorways],
    ...(primarySvg ? { primarySvg } : {}),
    revision: payload.revision,
  };
}

export function buildLogoStarterPrompt(
  projectName: string,
  projectId: string,
  artifactId: string,
  brandName: string,
): string {
  return [
    `Use /custom-logo to design a geometric vector brand identity for "${brandName}" in project "${projectName}" (projectId="${projectId}", artifactId="${artifactId}").`,
    'Provide clean Bezier SVG lockups for mark, wordmark, horizontal, stacked, and 16x16 favicon across full-color, mono-dark, and mono-light (reversed) colorways.',
  ].join('\n');
}
