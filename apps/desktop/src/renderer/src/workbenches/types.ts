import type React from 'react';
import type {
  ArtifactDetail,
  ArtifactLocks,
  ArtifactMeta,
  CommentAnchor,
  ProjectManifest,
} from '@antielement/shared';

export type ExtendedArtifactKind =
  | 'design'
  | 'design-system'
  | 'icon'
  | 'font'
  | 'palette'
  | 'logo';

export type CustomWorkbenchKind = 'icon' | 'font' | 'palette' | 'logo';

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

export const ARTIFACT_KIND_TIER: Record<ExtendedArtifactKind, number> = {
  palette: 0,
  font: 1,
  icon: 1,
  logo: 2,
  'design-system': 3,
  design: 4,
};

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

export interface ArtifactRef {
  artifactId: string;
  kind: ExtendedArtifactKind;
  alias: string;
  lastSyncedRevision?: number;
}

export interface IconArtifactSummary {
  kind: 'icon';
  style: string;
  count: number;
  revision: number;
  pendingCandidates?: number;
  previewSvgs?: string[];
}

export interface FontArtifactSummary {
  kind: 'font';
  family: string;
  styles: string[];
  glyphCount: number;
  sampleText?: string;
}

export interface PaletteArtifactSummary {
  kind: 'palette';
  primaryColors: string[];
  tokenCount: number;
  hasDarkTheme?: boolean;
}

export interface LogoArtifactSummary {
  kind: 'logo';
  lockups: string[];
  colorways: string[];
  primarySvg?: string;
  revision: number;
}

export type ArtifactSummary =
  | IconArtifactSummary
  | FontArtifactSummary
  | PaletteArtifactSummary
  | LogoArtifactSummary;

export type PolymorphicArtifactMeta = Omit<ArtifactMeta, 'kind'> & {
  kind?: ExtendedArtifactKind;
  refs?: ArtifactRef[];
  summary?: ArtifactSummary;
  primaryDesignSystem?: boolean;
};

export type PolymorphicArtifactLocks = ArtifactLocks & {
  items?: string[];
};

export type PolymorphicCommentAnchor = CommentAnchor & {
  kind?: string;
  itemKey?: string;
  variantKey?: string;
  label?: string;
};

export type PolymorphicArtifactDetail = Omit<ArtifactDetail, 'meta' | 'locks'> & {
  meta: PolymorphicArtifactMeta;
  locks: PolymorphicArtifactLocks;
  payload?: Record<string, unknown> | null;
};

export interface OutdatedArtifactRef {
  artifactId: string;
  kind: 'icon' | 'logo';
  alias: string;
  currentRevision: number;
  lastSyncedRevision?: number;
}

export interface LinkedAssetsBundle {
  effectiveRefs?: ArtifactRef[];
  paletteCss?: string;
  fontFaceCss?: string;
  embeddedPaletteCss?: string;
  embeddedFontFaceCss?: string;
  outdatedRefs?: OutdatedArtifactRef[];
}

export interface DuplicateArtifactClientInput {
  title?: string;
  targetArtifactId?: string;
}

export interface MoveArtifactClientInput {
  targetProjectId: string;
  targetArtifactId?: string;
}

export interface UpsertArtifactPayloadClientInput {
  kind?: ExtendedArtifactKind;
  title?: string;
  description?: string;
  pinned?: boolean;
  refs?: ArtifactRef[];
  summary?: ArtifactSummary;
  payload: Record<string, unknown>;
  expectedUpdatedAt?: string;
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
          kind: 'icon',
          style: 'outline',
          revision: 0,
          icons: {},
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
          kind: 'font',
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
          kind: 'palette',
          ramps: {},
          semantic: { light: {}, dark: {} },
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
          kind: 'logo',
          revision: 0,
          clearspaceRatio: 0.25,
          variants: {},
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
