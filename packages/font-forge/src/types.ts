export type FontGridMode = 'latin' | 'cjk';

export type FontGridAspectRatio = '3:2' | '1:1';

export type LicenseAuditStatus = 'open-source' | 'commercial-risk' | 'unknown';

export type BuiltinSkeletonId =
  | 'inter-bold'
  | 'space-grotesk-bold'
  | 'plus-jakarta-sans-bold'
  | 'playfair-display-bold'
  | 'instrument-serif';

export type CharsetPreset = 'latin-upper' | 'latin-lower' | 'digits-punct';

export interface LicenseAuditResult {
  status: LicenseAuditStatus;
  fontFamily: string;
  fullName: string;
  detectedLicense: string | null;
  copyright: string | null;
  licenseURL: string | null;
  manufacturer: string | null;
  warnings: string[];
  recommendedAction: string;
}

export interface GridGeometrySpec {
  width: number;
  height: number;
  aspectRatio: FontGridAspectRatio;
  cols: number;
  rows: number;
  marginX: number;
  marginY: number;
  cellWidth: number;
  cellHeight: number;
  /** Latin mode: local cap-height y inside each cell (0 = top of cell). */
  capY?: number;
  /** Latin mode: local baseline y inside each cell (0 = top of cell). */
  baselineY?: number;
  /** CJK mode: inner pale-pink em-box padding inside each cell. */
  emBoxPadding?: number;
}

export interface GridSpec {
  schemaVersion: 1;
  mode: FontGridMode;
  chars: string[];
  geometry: GridGeometrySpec;
  skeleton: {
    sourceType: 'builtin-ofl' | 'custom-file' | 'custom-buffer';
    presetId?: BuiltinSkeletonId;
    fontFamily: string;
    fullName: string;
    licenseAudit: LicenseAuditResult;
  };
}

export interface PrepareFontGridOptions {
  /** Built-in SIL OFL skeleton preset (used when fontPath/fontBuffer is omitted). */
  skeletonPreset?: BuiltinSkeletonId;
  /** Explicit local path to a .ttf/.otf/.woff/.woff2/.ttc skeleton font file. */
  fontPath?: string;
  /** Raw bytes of a skeleton font file (takes precedence over fontPath). */
  fontBuffer?: Uint8Array;
  /** Font index inside a .ttc collection (defaults to boldest or 0). */
  ttcIndex?: number;
  /** Variable font weight coordinate if the skeleton supports `wght` (default 700). */
  weight?: number;
  /** Preset character set when `customText` is omitted. */
  charsetPreset?: CharsetPreset;
  /** Custom characters (e.g. Chinese Hero title "极简设计静默结构"); auto-deduplicated. */
  customText?: string;
  /** Override grid mode (`'latin'` vs `'cjk'`); auto-inferred from characters when omitted. */
  mode?: FontGridMode;
  /** Optional style brief used to render a copy-ready, copyright-safe AI prompt. */
  styleBrief?: string;
  /** Optional directory where bundled OFL woff2 files live (defaults to repo desktop assets). */
  builtinFontsDir?: string;
  /**
   * When false (default), refuses `commercial-risk` custom fonts unless explicitly allowed
   * (callers should show the copyright warning to the user first).
   */
  allowCommercialRisk?: boolean;
}

export interface PreparedFontGrid {
  pngBuffer: Buffer;
  svgString: string;
  gridSpec: GridSpec;
  promptTemplate: string;
  missingSkeletonChars: string[];
}

export interface Point2D {
  x: number;
  y: number;
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface DetectedGridLayout {
  method: 'guide-lines' | 'projection-fallback';
  verticalLines: number[];
  horizontalLines: number[];
  capLines?: number[];
  baseLines?: number[];
  maxLineDriftPx: number;
  warnings: string[];
}

export interface VectorizeOptions {
  /** Ink intensity threshold on max(R,G,B) 0..255 (default 136). */
  inkThreshold?: number;
  /** Upscale factor before marching squares (default 3). */
  upscale?: number;
  /** Gaussian blur sigma at upscaled resolution (default 0.75, CJK fonts 0.65). */
  blurSigma?: number;
  /** Level nearly horizontal and vertical icon edges. Off by default to preserve lettering. */
  straightenEdges?: boolean;
  /** Corner turning angle threshold in degrees (default 46, CJK fonts 42). */
  cornerAngleDeg?: number;
  /** Cubic Bezier fit tolerance in upscaled pixels (default 0.6, Latin fonts 0.65, CJK fonts 0.55). */
  fitError?: number;
  /** Minimum contour area in upscaled px^2 (default 4 times the squared upscale factor). */
  minAreaPx?: number;
}

export interface GlyphCompileMetric {
  char: string;
  unicode: number;
  glyphName: string;
  contourCount: number;
  holeCount: number;
  advanceWidth: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  warnings: string[];
}

export interface GlyphSourceMeta {
  fontFamily: string;
  fullName: string;
  licenseStatus: LicenseAuditStatus;
  detectedLicense: string | null;
  copyright: string | null;
  licenseURL: string | null;
}

export interface CompiledGlyphRecord {
  char: string;
  glyphName: string;
  advanceWidth: number;
  d: string;
  mode: FontGridMode;
  /** True for auto-synthesized lowercase fallback or punctuation (dropped on merge when real glyphs arrive). */
  synthesized?: boolean;
  /** Skeleton provenance for this glyph so multi-batch cross-skeleton merges keep complete attribution. */
  source?: GlyphSourceMeta;
}

export interface CompileFontOptions {
  familyName: string;
  styleName?: string;
  /** Optional explicit OpenType weight class (100..900); inferred from styleName when omitted. */
  weightClass?: number;
  gridSpec: GridSpec;
  /** Generated grid image buffer (JPEG or PNG) from Nano Banana 3 or another image model. */
  gridImageBuffer: Uint8Array;
  /** Optional previously compiled real glyphs to merge with this batch (enables multi-batch A-Z + a-z or CJK 16+16). */
  baseGlyphs?: CompiledGlyphRecord[];
  /** For Latin uppercase display fonts, also map lowercase a-z -> A-Z (default true when A-Z present and no real lowercase). */
  mapLowercaseToUppercase?: boolean;
  /** Synthesize matching geometric punctuation (`. , : - – · '`) if not in grid (default true). */
  synthesizePunctuation?: boolean;
  /** Fine-tune vectorization thresholds. */
  vectorize?: VectorizeOptions;
  /** Optional version string embedded in TTF name table. */
  version?: string;
  /** Optional author/host metadata recorded in license attribution text. */
  generatedByHost?: string;
  /** Optional style summary recorded in license attribution text. */
  styleSummary?: string;
}

export interface CompiledFontResult {
  familyName: string;
  styleName: string;
  postscriptName: string;
  weightClass: number;
  cssStyle: 'normal' | 'italic';
  ttfBuffer: Buffer;
  woff2Buffer: Buffer;
  svgFontString: string;
  licenseText: string;
  alignment: DetectedGridLayout;
  glyphMetrics: GlyphCompileMetric[];
  /** All real (non-synthesized) compiled glyphs for subsequent multi-batch merging. */
  compiledGlyphs: CompiledGlyphRecord[];
  /** Deduplicated skeleton sources still actively represented in compiledGlyphs. */
  activeSources: GlyphSourceMeta[];
  warnings: string[];
  /** Characters that actually compiled valid non-empty vector outlines (never includes blank cells). */
  coveredChars: string[];
  /** Requested grid characters whose cells were empty and therefore omitted from cmap (so CSS fallback applies). */
  missingChars: string[];
}
