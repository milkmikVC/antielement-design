import type { IconStyle } from '@antielement/icon-forge';
import type { LicenseAuditResult, LicenseAuditStatus } from '@antielement/font-forge';

export { ARTIFACT_KIND_TIER } from '@antielement/shared';
export type {
  ArtifactKind as ExtendedArtifactKind, TypedArtifactKind as NonWebArtifactKind,
  ArtifactRef, ArtifactSummary, ArtifactLocks as ExtendedArtifactLocks,
  ArtifactMeta as ExtendedArtifactMeta, ProjectManifest as ExtendedProjectManifest,
  LinkedAssetsBundle, ResolvedLinkedFontAsset, OutdatedLinkedRef,
} from '@antielement/shared';

// ============================================================================
// 1. Icon Artifact Payload
// ============================================================================

export interface IconVersionMeta {
  name: string;
  versionId: string;
  jobId?: string;
  style: IconStyle;
  createdAt: string;
  digest: string;
  weight?: number;
  addedWidth?: number;
  source?: 'forge' | 'import' | 'legacy';
}

export interface IconCatalogEntry {
  current: string | null;
  previous?: string | null;
  history: string[];
  /** Inline `<svg>` or `data:image/png;base64,...` of the currently approved version. */
  svg?: string;
  style?: IconStyle;
  weight?: number;
  updatedAt?: string;
}

export interface IconCandidateRecord extends IconVersionMeta {
  content: string;
  cell?: number;
  option?: number;
}

export interface IconArtifactPayload {
  schemaVersion: 1;
  style: IconStyle;
  revision: number;
  accentColor?: string;
  icons: Record<string, IconCatalogEntry>;
  candidates: IconCandidateRecord[];
}

// ============================================================================
// 2. Font Artifact Payload
// ============================================================================

export interface FontSpecimenConfig {
  fontSize?: number;
  sampleText: string;
  waterfallSizes: number[];
  letterSpacing: number;
  lineHeight: number;
}

export interface FontStyleEntry {
  id: string;
  styleName: string;
  weight: number;
  cssStyle: 'normal' | 'italic';
  woff2File?: string;
  ttfFile?: string;
  sourceFile?: string;
  mimeType?: string;
  glyphsFile?: string;
  licenseFile?: string;
  coveredChars: string[];
  totalGlyphCount?: number;
  charsetSummary?: string;
  forgeJobId?: string;
  revision: string;
  skeletonFamily?: string;
  licenseStatus?: LicenseAuditStatus;
  detectedLicense?: string | null;
  licenseAudit?: LicenseAuditResult;
  warnings?: string[];
  updatedAt: string;
}

export interface FontArtifactPayload {
  schemaVersion: 1;
  family: string;
  fallback?: 'sans-serif' | 'serif' | 'monospace';
  specimen: FontSpecimenConfig;
  styles: FontStyleEntry[];
}

// ============================================================================
// 3. Palette Artifact Payload
// ============================================================================

export {
  DEFAULT_COLOR_RAMP_STEPS,
  type ColorRampStep,
  type OklchColor,
  type OklabColor,
  type PaletteSwatch,
  type PaletteColorRamp,
  SEMANTIC_TOKEN_KEYS,
  type SemanticTokenKey,
  type SemanticTokenMap,
  type PaletteThemes,
  type WcagContrastResult,
  type ApcaContrastResult,
  type PaletteArtifactPayload,
} from '@antielement/shared';
export { LOGO_LOCKUPS, LOGO_COLORWAYS, type LogoLockup, type LogoColorway } from '@antielement/shared';
import type { LogoLockup, LogoColorway } from '@antielement/shared';

export interface LogoVersionMeta {
  versionId: string;
  jobId?: string;
  lockup: LogoLockup;
  colorway: LogoColorway;
  palette: string[];
  viewBox: string;
  optionIndex?: number;
  createdAt: string;
  digest: string;
  source?: 'forge' | 'import' | 'derived';
}

export interface LogoVariantCell {
  current: string | null;
  previous?: string | null;
  history: string[];
  svg?: string;
  palette?: string[];
  viewBox?: string;
  updatedAt?: string;
}

export interface LogoCandidateVersion extends LogoVersionMeta {
  svg: string;
}

export interface LogoArtifactPayload {
  schemaVersion: 1;
  brandName?: string;
  revision: number;
  clearspaceRatio: number;
  variants: Partial<Record<LogoLockup, Partial<Record<LogoColorway, LogoVariantCell>>>>;
  candidates: LogoCandidateVersion[];
}
