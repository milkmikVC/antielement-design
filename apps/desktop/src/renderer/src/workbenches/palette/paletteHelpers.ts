import { buildPaletteArtifactSummary } from '@antielement/shared';
import { isRecord, type ArtifactSummary } from '../sharedWorkbenchTypes';
import {
  computeApcaContrast,
  computeWcagContrast,
  generateClientColorRamp,
  type ApcaContrastResult,
  type WcagContrastResult,
} from './paletteColorMath';

import {
  SEMANTIC_TOKEN_KEYS, type SemanticTokenKey, normalizePaletteArtifactPayload,
  exportPaletteTokensCss, exportPaletteTailwindV4Css, parsePaletteTokensInput,
} from '@antielement/shared';
export { SEMANTIC_TOKEN_KEYS, type SemanticTokenKey };

export type PaletteRampRole = 'primary' | 'secondary' | 'neutral' | 'semantic';

export interface NormalizedPaletteRamp {
  id: string;
  name: string;
  role: PaletteRampRole;
  seed: string;
  swatches: Record<string, string>;
}

export interface SemanticTokenSet {
  light: Record<SemanticTokenKey, string>;
  dark: Record<SemanticTokenKey, string>;
}

export interface NormalizedPalettePayload {
  ramps: NormalizedPaletteRamp[];
  semanticTokens: SemanticTokenSet;
  hasExplicitContent: boolean;
  raw: Record<string, unknown>;
}

export const DEFAULT_LIGHT_SEMANTIC: Record<SemanticTokenKey, string> = {
  background: '#f7f7f8',
  surface: '#ffffff',
  foreground: '#111318',
  muted: '#5e6470',
  accent: '#c86446',
  border: '#dfe2e8',
  success: '#16804d',
  warning: '#b86e00',
  danger: '#c63d3d',
};

export const DEFAULT_DARK_SEMANTIC: Record<SemanticTokenKey, string> = {
  background: '#0b0d11',
  surface: '#14171f',
  foreground: '#f3f5f8',
  muted: '#a3acb9',
  accent: '#f29a7e',
  border: '#262b36',
  success: '#5dd399',
  warning: '#f7b738',
  danger: '#f78e8e',
};

function parseRole(raw: unknown, fallbackId: string): PaletteRampRole {
  if (raw === 'primary' || raw === 'secondary' || raw === 'neutral' || raw === 'semantic') {
    return raw;
  }
  const lower = fallbackId.toLowerCase();
  if (lower.includes('neutral') || lower.includes('gray') || lower.includes('slate')) {
    return 'neutral';
  }
  if (lower.includes('second') || lower.includes('support')) {
    return 'secondary';
  }
  if (lower.includes('success') || lower.includes('warn') || lower.includes('danger')) {
    return 'semantic';
  }
  return 'primary';
}

export function normalizePalettePayload(
  rawPayload: Record<string, unknown> | null | undefined,
): NormalizedPalettePayload {
  const raw = isRecord(rawPayload) ? rawPayload : {};
  const hasContent = !!(raw.ramps || raw.semanticTokens || raw.tokens || raw.semantic);
  const parsed = normalizePaletteArtifactPayload(hasContent ? raw : { ramps: [] });
  const ramps = parsed.ramps.map(ramp => ({
    id: ramp.id, name: ramp.name, role: parseRole(ramp.role, ramp.id), seed: ramp.seed,
    swatches: Object.fromEntries(ramp.swatches.map(sw => [String(sw.step), sw.hex])),
  }));
  return {
    ramps, semanticTokens: parsed.semantic, raw,
    hasExplicitContent: !!(ramps.length || raw.semanticTokens || raw.tokens || raw.semantic),
  };
}

export function createStarterPalettePayload(brandSeed = '#c86446'): Record<string, unknown> {
  const primarySwatches = generateClientColorRamp(brandSeed);
  const secondarySwatches = generateClientColorRamp('#2f6fed');
  const neutralSwatches = generateClientColorRamp('#646b78');

  return {
    ramps: [
      {
        id: 'primary',
        name: 'Brand Primary',
        role: 'primary',
        seed: brandSeed,
        swatches: primarySwatches,
      },
      {
        id: 'secondary',
        name: 'Accent Secondary',
        role: 'secondary',
        seed: '#2f6fed',
        swatches: secondarySwatches,
      },
      {
        id: 'neutral',
        name: 'Neutral Slate',
        role: 'neutral',
        seed: '#646b78',
        swatches: neutralSwatches,
      },
    ],
    semanticTokens: {
      light: {
        ...DEFAULT_LIGHT_SEMANTIC,
        accent: primarySwatches['600'] ?? brandSeed,
      },
      dark: {
        ...DEFAULT_DARK_SEMANTIC,
        accent: primarySwatches['400'] ?? brandSeed,
      },
    },
    semantic: {
      light: {
        ...DEFAULT_LIGHT_SEMANTIC,
        accent: primarySwatches['600'] ?? brandSeed,
      },
      dark: {
        ...DEFAULT_DARK_SEMANTIC,
        accent: primarySwatches['400'] ?? brandSeed,
      },
    },
  };
}

export interface ContrastAuditPair {
  id: string;
  fgKey: SemanticTokenKey;
  bgKey: SemanticTokenKey;
  fgHex: string;
  bgHex: string;
  minRatio: number;
  minAbsLc: number;
  wcag: WcagContrastResult;
  apca: ApcaContrastResult;
  lowContrast: boolean;
}

const AUDIT_PAIR_SPECS: ReadonlyArray<{
  fgKey: SemanticTokenKey;
  bgKey: SemanticTokenKey;
  minRatio: number;
  minAbsLc: number;
}> = [
  { fgKey: 'foreground', bgKey: 'background', minRatio: 4.5, minAbsLc: 60 },
  { fgKey: 'foreground', bgKey: 'surface', minRatio: 4.5, minAbsLc: 60 },
  { fgKey: 'muted', bgKey: 'background', minRatio: 4.5, minAbsLc: 45 },
  { fgKey: 'muted', bgKey: 'surface', minRatio: 4.5, minAbsLc: 45 },
  { fgKey: 'accent', bgKey: 'surface', minRatio: 3.0, minAbsLc: 45 },
  { fgKey: 'success', bgKey: 'surface', minRatio: 3.0, minAbsLc: 45 },
  { fgKey: 'warning', bgKey: 'surface', minRatio: 3.0, minAbsLc: 45 },
  { fgKey: 'danger', bgKey: 'surface', minRatio: 3.0, minAbsLc: 45 },
];

export function evaluateSemanticContrastPairs(
  tokens: Record<SemanticTokenKey, string>,
): ContrastAuditPair[] {
  return AUDIT_PAIR_SPECS.map((spec) => {
    const fgHex = tokens[spec.fgKey];
    const bgHex = tokens[spec.bgKey];
    const wcag = computeWcagContrast(fgHex, bgHex);
    const apca = computeApcaContrast(fgHex, bgHex);
    const lowContrast = wcag.ratio < spec.minRatio || apca.absLc < spec.minAbsLc;

    return {
      id: `${spec.fgKey}-on-${spec.bgKey}`,
      fgKey: spec.fgKey,
      bgKey: spec.bgKey,
      fgHex,
      bgHex,
      minRatio: spec.minRatio,
      minAbsLc: spec.minAbsLc,
      wcag,
      apca,
      lowContrast,
    };
  });
}

function canonicalPalette(payload: NormalizedPalettePayload) {
  return normalizePaletteArtifactPayload({
    ...payload.raw, ramps: payload.ramps, semanticTokens: payload.semanticTokens,
  });
}

export function exportPaletteAsCssVariables(payload: NormalizedPalettePayload): string {
  return exportPaletteTokensCss(canonicalPalette(payload));
}

export function exportPaletteAsTailwindV4Theme(payload: NormalizedPalettePayload): string {
  return exportPaletteTailwindV4Css(canonicalPalette(payload));
}

export function parseImportedPaletteText(
  rawText: string, basePayload?: NormalizedPalettePayload,
): Record<string, unknown> {
  return parsePaletteTokensInput(rawText, basePayload ? canonicalPalette(basePayload) : undefined);
}

export function serializePalettePayload(payload: NormalizedPalettePayload): Record<string, unknown> {
  const { semanticTokens: _, ...rest } = payload.raw;
  return { ...rest, ...canonicalPalette(payload) };
}

export function buildPaletteSummary(payload: NormalizedPalettePayload): ArtifactSummary {
  return buildPaletteArtifactSummary(canonicalPalette(payload));
}

export function buildPaletteStarterPrompt(
  projectName: string,
  projectId: string,
  artifactId: string,
): string {
  return [
    `Use /custom-palette to craft a perceptual OKLCH brand & semantic color system in project "${projectName}" (projectId="${projectId}", artifactId="${artifactId}").`,
    'Include primary, secondary, and neutral 50-950 ramps plus accessible Light & Dark semantic tokens that pass WCAG AA and APCA Lc body readability.',
  ].join('\n');
}
