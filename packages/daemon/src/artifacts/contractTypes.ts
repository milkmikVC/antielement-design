import type { ArtifactLocks, ArtifactMeta, ProjectManifest } from '@antielement/shared';
import type { IconStyle } from '@antielement/icon-forge';
import type { LicenseAuditResult, LicenseAuditStatus } from '@antielement/font-forge';

export type ExtendedArtifactKind =
  | 'design'
  | 'design-system'
  | 'icon'
  | 'font'
  | 'palette'
  | 'logo';

export type NonWebArtifactKind = 'icon' | 'font' | 'palette' | 'logo';

export const ARTIFACT_KIND_TIER: Record<ExtendedArtifactKind, number> = {
  palette: 0,
  font: 1,
  icon: 1,
  logo: 2,
  'design-system': 3,
  design: 4,
};

export interface ArtifactRef {
  artifactId: string;
  kind: ExtendedArtifactKind;
  alias: string;
  lastSyncedRevision?: number;
}

export type ArtifactSummary =
  | {
      kind: 'icon';
      style: string;
      count: number;
      revision: number;
      pendingCandidates?: number;
      previewSvgs?: string[];
    }
  | {
      kind: 'font';
      family: string;
      styles: string[];
      glyphCount: number;
      sampleText?: string;
    }
  | {
      kind: 'palette';
      primaryColors: string[];
      tokenCount: number;
      hasDarkTheme?: boolean;
    }
  | {
      kind: 'logo';
      lockups: string[];
      colorways: string[];
      primarySvg?: string;
      revision: number;
    };

export interface ExtendedArtifactLocks extends ArtifactLocks {
  items?: string[];
}

export interface ExtendedArtifactMeta extends Omit<ArtifactMeta, 'kind'> {
  kind?: ExtendedArtifactKind;
  refs?: ArtifactRef[];
  summary?: ArtifactSummary;
  primaryDesignSystem?: boolean;
}

export interface ExtendedProjectManifest extends Omit<ProjectManifest, 'artifacts'> {
  primaryDesignSystemId?: string;
  artifacts: ExtendedArtifactMeta[];
}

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

export const DEFAULT_COLOR_RAMP_STEPS = [
  50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950,
] as const;

export type ColorRampStep = (typeof DEFAULT_COLOR_RAMP_STEPS)[number];

export interface OklchColor {
  /** Perceptual lightness in [0, 1]. */
  l: number;
  /** Chroma >= 0 (typically 0..0.37). */
  c: number;
  /** Hue angle in [0, 360). */
  h: number;
  /** Optional alpha in [0, 1]. */
  alpha?: number;
}

export interface OklabColor {
  L: number;
  a: number;
  b: number;
}

export interface PaletteSwatch {
  step: number;
  hex: string;
  oklch: OklchColor;
  cssOklch: string;
}

export interface PaletteColorRamp {
  id: string;
  name: string;
  role?: 'primary' | 'secondary' | 'neutral' | 'semantic' | 'custom';
  seed: string;
  swatches: PaletteSwatch[];
}

export const SEMANTIC_TOKEN_KEYS = [
  'background',
  'surface',
  'foreground',
  'muted',
  'accent',
  'border',
  'success',
  'warning',
  'danger',
] as const;

export type SemanticTokenKey = (typeof SEMANTIC_TOKEN_KEYS)[number];

export type SemanticTokenMap = Record<SemanticTokenKey, string>;

export interface PaletteThemes {
  light: SemanticTokenMap;
  dark: SemanticTokenMap;
}

export interface WcagContrastResult {
  ratio: number;
  aaNormal: boolean;
  aaLarge: boolean;
  aaaNormal: boolean;
  aaaLarge: boolean;
}

export interface ApcaContrastResult {
  lc: number;
  absLc: number;
  bodyPass: boolean;
  largePass: boolean;
  uiPass: boolean;
}

export interface PaletteArtifactPayload {
  schemaVersion: 1;
  ramps: PaletteColorRamp[];
  semantic: PaletteThemes;
  customTokens?: Record<string, { light: string; dark?: string }>;
  revision: number;
}

// ============================================================================
// 4. Logo Artifact Payload
// ============================================================================

export const LOGO_LOCKUPS = ['mark', 'wordmark', 'horizontal', 'stacked', 'favicon'] as const;
export type LogoLockup = (typeof LOGO_LOCKUPS)[number];

export const LOGO_COLORWAYS = ['full', 'mono-dark', 'mono-light'] as const;
export type LogoColorway = (typeof LOGO_COLORWAYS)[number];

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

// ============================================================================
// 5. Linked Assets Bundle
// ============================================================================

export interface OutdatedLinkedRef {
  artifactId: string;
  kind: 'icon' | 'logo';
  alias: string;
  title?: string;
  currentRevision: number;
  lastSyncedRevision?: number;
}

export interface ResolvedLinkedFontAsset {
  artifactId: string;
  alias: string;
  family: string;
  styleName: string;
  weight: number;
  cssStyle: 'normal' | 'italic';
  fileName: string;
  format: 'woff2' | 'woff' | 'opentype' | 'truetype';
  mimeType: string;
  liveUrl: string;
  dataUri?: string;
}

export interface LinkedAssetsBundle {
  projectId: string;
  artifactId: string;
  resolvedRefs: ArtifactRef[];
  paletteCss: string;
  paletteStyleTag: string;
  liveFontCss: string;
  liveFontStyleTag: string;
  offlineFontCss: string;
  offlineCombinedStyleHtml: string;
  fonts: ResolvedLinkedFontAsset[];
  outdatedRefs: OutdatedLinkedRef[];
}
