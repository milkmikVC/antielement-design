import { LOGO_LOCKUPS, LOGO_COLORWAYS, type LogoLockup, type LogoColorway } from './artifactRules.js';
import type { ArtifactSummary } from './types.js';
import { SEMANTIC_TOKEN_KEYS, type PaletteArtifactPayload } from './paletteTypes.js';
import { normalizePaletteArtifactPayload } from './paletteEngine.js';

type IconSummarySource = {
  icons: Record<string, { current: string | null; svg?: string }>;
  style: string;
  revision: number;
  candidates: unknown[];
};

type FontSummarySource = {
  styles: { styleName: string; coveredChars: string[]; totalGlyphCount?: number }[];
  family: string;
  specimen: { sampleText: string };
};

type LogoSummarySource = {
  variants: Partial<Record<LogoLockup, Partial<Record<LogoColorway, { current: string | null; svg?: string }>>>>;
  revision: number;
};

export function buildIconArtifactSummary(payload: IconSummarySource): ArtifactSummary {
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

export function buildFontArtifactSummary(payload: FontSummarySource): ArtifactSummary {
  const uniqueChars = new Set<string>();
  let maxGlyphCount = 0;
  for (const st of payload.styles) {
    for (const ch of st.coveredChars) uniqueChars.add(ch);
    if (st.totalGlyphCount && st.totalGlyphCount > maxGlyphCount) {
      maxGlyphCount = st.totalGlyphCount;
    }
  }
  return {
    kind: 'font',
    family: payload.family,
    styles: payload.styles.map((s) => s.styleName),
    glyphCount: Math.max(uniqueChars.size, maxGlyphCount),
    ...(payload.specimen.sampleText ? { sampleText: payload.specimen.sampleText } : {}),
  };
}

export function buildLogoArtifactSummary(payload: LogoSummarySource): ArtifactSummary {
  const lockupsSet = new Set<string>();
  const colorwaysSet = new Set<string>();
  let primarySvg: string | undefined;

  for (const lockup of LOGO_LOCKUPS) {
    const row = payload.variants[lockup];
    if (!row) continue;
    for (const cw of LOGO_COLORWAYS) {
      const cell = row[cw];
      if (cell?.current && cell.svg) {
        lockupsSet.add(lockup);
        colorwaysSet.add(cw);
        if (!primarySvg) primarySvg = cell.svg;
      }
    }
  }

  primarySvg =
    payload.variants.mark?.full?.svg ??
    payload.variants.horizontal?.full?.svg ??
    primarySvg;

  return {
    kind: 'logo',
    lockups: [...lockupsSet],
    colorways: [...colorwaysSet],
    ...(primarySvg ? { primarySvg } : {}),
    revision: payload.revision,
  };
}

export function buildPaletteArtifactSummary(rawPayload: PaletteArtifactPayload): ArtifactSummary {
  const payload = normalizePaletteArtifactPayload(rawPayload);
  const primaryColors: string[] = [];
  for (const ramp of payload.ramps) {
    const mid =
      ramp.swatches.find((s) => s.step === 500) ??
      ramp.swatches.find((s) => s.step === 600) ??
      ramp.swatches[Math.floor(ramp.swatches.length / 2)];
    if (mid && !primaryColors.includes(mid.hex) && primaryColors.length < 6) {
      primaryColors.push(mid.hex);
    }
  }
  if (primaryColors.length < 4 && payload.semantic?.light?.accent) {
    if (!primaryColors.includes(payload.semantic.light.accent)) {
      primaryColors.unshift(payload.semantic.light.accent);
    }
  }

  const rampSwatchCount = payload.ramps.reduce((sum, r) => sum + r.swatches.length, 0);
  const customCount = Object.keys(payload.customTokens ?? {}).length;
  const hasDarkTheme = Boolean(
    payload.semantic?.dark &&
      payload.semantic.dark.background !== payload.semantic.light.background,
  );

  return {
    kind: 'palette',
    primaryColors: primaryColors.slice(0, 6),
    rampCount: payload.ramps.length,
    tokenCount: rampSwatchCount + SEMANTIC_TOKEN_KEYS.length * 2 + customCount,
    hasDarkTheme,
  };
}
