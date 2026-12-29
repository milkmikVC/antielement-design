import { DEFAULT_WATERFALL_SIZES } from './artifactRules.js';
import {
  buildFontArtifactSummary,
  buildIconArtifactSummary,
  buildLogoArtifactSummary,
  buildMotionArtifactSummary,
} from './artifactSummaries.js';
import type { TypedArtifactKind, ArtifactSummary } from './types.js';
import type { MotionArtifactSummary, MotionVibitMeta } from './videoMotionTypes.js';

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

export function createDefaultMotionVibitMeta(options?: {
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  aspectPreset?: string;
  now?: string;
}): { meta: MotionVibitMeta; summary: MotionArtifactSummary } {
  const now = options?.now ?? new Date().toISOString();
  const width = options?.width ?? 1920;
  const height = options?.height ?? 1080;
  const fps = options?.fps ?? 30;
  const durationSec = options?.durationSec ?? 6;
  const aspectPreset = options?.aspectPreset ?? '16:9';
  const meta: MotionVibitMeta = {
    schemaVersion: 1,
    revision: 0,
    rootCompositionId: 'root',
    width,
    height,
    fps,
    durationSec,
    aspectPreset,
    renders: [],
    releases: [],
    createdAt: now,
    updatedAt: now,
  };
  return {
    meta,
    summary: buildMotionArtifactSummary({
      width,
      height,
      fps,
      durationSec,
      sceneCount: 1,
      revision: 0,
      aspectPreset,
    }),
  };
}
