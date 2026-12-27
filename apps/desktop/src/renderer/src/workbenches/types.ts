import type React from 'react';
import {
  ARTIFACT_KIND_TIER,
  type ArtifactDetail,
  type ArtifactKind,
  type ArtifactLocks,
  type ArtifactMeta,
  type ArtifactRef,
  type ArtifactSummary,
  type CommentAnchor,
  type DuplicateArtifactInput,
  type MoveArtifactInput,
  type ProjectManifest,
  type TypedArtifactKind,
  type UpsertArtifactPayloadInput,
} from '@antielement/shared';

export { ARTIFACT_KIND_TIER, type ArtifactRef, type ArtifactSummary };

export type IconArtifactSummary = Extract<ArtifactSummary, { kind: 'icon' }>;
export type FontArtifactSummary = Extract<ArtifactSummary, { kind: 'font' }>;
export type PaletteArtifactSummary = Extract<ArtifactSummary, { kind: 'palette' }>;
export type LogoArtifactSummary = Extract<ArtifactSummary, { kind: 'logo' }>;

export type ExtendedArtifactKind = ArtifactKind;
export type CustomWorkbenchKind = TypedArtifactKind;
export type WorkbenchDomainOp = 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops';

export const EXTENDED_ARTIFACT_KINDS: readonly ExtendedArtifactKind[] = [
  'design',
  'design-system',
  'icon',
  'font',
  'palette',
  'logo',
] as const;

export const CUSTOM_WORKBENCH_KINDS: readonly CustomWorkbenchKind[] = [
  'icon',
  'font',
  'palette',
  'logo',
] as const;

export function normalizeArtifactKind(kind?: string | null): ExtendedArtifactKind {
  switch (kind) {
    case 'design':
    case 'design-system':
    case 'icon':
    case 'font':
    case 'palette':
    case 'logo':
      return kind;
    default:
      return 'design';
  }
}

export function isCustomWorkbenchKind(kind?: string | null): kind is CustomWorkbenchKind {
  return kind === 'icon' || kind === 'font' || kind === 'palette' || kind === 'logo';
}

export function isHtmlCanvasKind(kind?: string | null): kind is 'design' | 'design-system' {
  const normalized = normalizeArtifactKind(kind);
  return normalized === 'design' || normalized === 'design-system';
}

export type PolymorphicArtifactMeta = ArtifactMeta;
export type PolymorphicArtifactLocks = ArtifactLocks;
export type PolymorphicCommentAnchor = CommentAnchor;
export type PolymorphicArtifactDetail = ArtifactDetail;

export interface OutdatedArtifactRef {
  artifactId: string;
  kind: 'icon' | 'logo';
  alias: string;
  title?: string;
  currentRevision: number;
  lastSyncedRevision?: number;
}

export interface LinkedAssetsBundle {
  projectId?: string;
  artifactId?: string;
  resolvedRefs?: ArtifactRef[];
  effectiveRefs?: ArtifactRef[];
  paletteCss?: string;
  paletteStyleTag?: string;
  liveFontCss?: string;
  liveFontStyleTag?: string;
  offlineFontCss?: string;
  offlineCombinedStyleHtml?: string;
  fontFaceCss?: string;
  embeddedPaletteCss?: string;
  embeddedFontFaceCss?: string;
  fonts?: Array<Record<string, unknown>>;
  outdatedRefs?: OutdatedArtifactRef[];
}

export type DuplicateArtifactClientInput = DuplicateArtifactInput;
export type MoveArtifactClientInput = MoveArtifactInput;

export interface UpsertArtifactPayloadClientInput
  extends Omit<UpsertArtifactPayloadInput, 'summary'> {
  summary?: ArtifactSummary;
}

export interface CustomWorkbenchProps {
  project: ProjectManifest;
  detail: ArtifactDetail & { payload?: Record<string, unknown> | null };
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  locked: boolean;
  busy?: boolean;
  highlightedCommentId?: string | null;
  onSavePayload: (payload: Record<string, unknown>, summary?: ArtifactSummary) => Promise<void>;
  onInvokeDomainOp: <T = unknown>(
    domain: 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops',
    body: Record<string, unknown>,
  ) => Promise<T>;
  onToggleItemLock: (itemKey: string) => Promise<void>;
  onCreateItemComment: (
    anchor: CommentAnchor & {
      kind?: string;
      itemKey?: string;
      variantKey?: string;
      label?: string;
    },
    body: string,
  ) => Promise<void>;
  onOpenCommentsDrawer?: () => void;
  onNotify?: (message: string) => void;
}

export type CustomWorkbenchComponent = React.ComponentType<CustomWorkbenchProps>;

/**
 * Allowed outbound reference cardinalities per source artifact kind (ADR-0007 Tier DAG):
 * - palette (Tier 0) & font (Tier 1): no outbound refs
 * - icon (Tier 1): at most 1 palette
 * - logo (Tier 2): at most 1 palette + 1 font
 * - design-system (Tier 3): up to 1 palette, N font, N icon, 1 logo
 * - design (Tier 4): up to 1 design-system + N palette/font/icon/logo
 */
export const ALLOWED_REF_LIMITS: Record<
  ExtendedArtifactKind,
  Partial<Record<ExtendedArtifactKind, number>>
> = {
  palette: {},
  font: {},
  icon: { palette: 1 },
  logo: { palette: 1, font: 1 },
  'design-system': {
    palette: 1,
    font: Number.POSITIVE_INFINITY,
    icon: Number.POSITIVE_INFINITY,
    logo: 1,
  },
  design: {
    'design-system': 1,
    palette: Number.POSITIVE_INFINITY,
    font: Number.POSITIVE_INFINITY,
    icon: Number.POSITIVE_INFINITY,
    logo: Number.POSITIVE_INFINITY,
  },
};

export function createStarterTypedPayload(
  kind: CustomWorkbenchKind,
  title: string,
): { payload: Record<string, unknown>; summary: ArtifactSummary } {
  switch (kind) {
    case 'icon':
      return {
        payload: {
          schemaVersion: 1,
          style: 'outline',
          revision: 0,
          icons: {},
          candidates: [],
        },
        summary: {
          kind: 'icon',
          style: 'outline',
          count: 0,
          revision: 0,
        },
      };
    case 'font':
      return {
        payload: {
          schemaVersion: 1,
          family: title,
          specimen: {
            sampleText: 'Aa Bb Cc 0123 永',
            waterfallSizes: [72, 48, 32, 24, 18, 14],
            letterSpacing: 0,
            lineHeight: 1.3,
          },
          styles: [],
        },
        summary: {
          kind: 'font',
          family: title,
          styles: [],
          glyphCount: 0,
          sampleText: 'Aa Bb Cc 0123 永',
        },
      };
    case 'palette':
      return {
        payload: {
          schemaVersion: 1,
          ramps: [],
          revision: 0,
        },
        summary: {
          kind: 'palette',
          primaryColors: [],
          tokenCount: 0,
          hasDarkTheme: true,
        },
      };
    case 'logo':
      return {
        payload: {
          schemaVersion: 1,
          brandName: title,
          revision: 0,
          clearspaceRatio: 0.25,
          variants: {},
          candidates: [],
        },
        summary: {
          kind: 'logo',
          lockups: [],
          colorways: [],
          revision: 0,
        },
      };
  }
}
