import { DEFAULT_WATERFALL_SIZES } from './artifactRules.js';
import {
  buildFontArtifactSummary, buildIconArtifactSummary, buildLogoArtifactSummary,
} from './artifactSummaries.js';
import type { TypedArtifactKind, ArtifactSummary } from './types.js';

export function createDefaultIconPayload() {
  return {
    schemaVersion: 1 as const, style: 'outline' as const, revision: 0, icons: {}, candidates: [],
  };
}

export function createDefaultFontPayload(family = 'Custom Display') {
  return {
    schemaVersion: 1 as const, family, fallback: 'sans-serif' as const,
    specimen: {
      sampleText: 'Aa Bb Cc 0123 永', waterfallSizes: [...DEFAULT_WATERFALL_SIZES],
      fontSize: 44, letterSpacing: 0, lineHeight: 1.3,
    },
    styles: [],
  };
}

export function createDefaultLogoPayload(brandName?: string) {
  return {
    schemaVersion: 1 as const, ...(brandName ? { brandName } : {}),
    revision: 0, clearspaceRatio: 0.25, variants: {}, candidates: [],
  };
}

export function createStarterTypedPayload(
  kind: TypedArtifactKind, title: string,
): { payload: Record<string, unknown>; summary: ArtifactSummary } {
  switch (kind) {
    case 'icon': {
      const payload = createDefaultIconPayload();
      return { payload, summary: buildIconArtifactSummary(payload) };
    }
    case 'font': {
      const payload = createDefaultFontPayload(title);
      return { payload, summary: buildFontArtifactSummary(payload) };
    }
    case 'logo': {
      const payload = createDefaultLogoPayload(title);
      return { payload, summary: buildLogoArtifactSummary(payload) };
    }
    case 'palette':
      // An empty workbench stays empty until the user generates a palette.
      return {
        payload: { schemaVersion: 1, ramps: [], revision: 0 },
        summary: { kind, primaryColors: [], rampCount: 0, tokenCount: 0, hasDarkTheme: true },
      };
  }
}
