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
