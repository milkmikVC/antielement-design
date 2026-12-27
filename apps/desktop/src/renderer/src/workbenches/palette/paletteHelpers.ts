import { isRecord, type ArtifactSummary } from '../sharedWorkbenchTypes';
import {
  computeApcaContrast,
  computeWcagContrast,
  generateClientColorRamp,
  normalizeHex,
  RAMP_STEPS,
  type ApcaContrastResult,
  type WcagContrastResult,
} from './paletteColorMath';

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

function normalizeSwatchesRecord(rawSwatches: unknown, seed: string): Record<string, string> {
  const generated = generateClientColorRamp(seed);
  if (Array.isArray(rawSwatches)) {
    const result: Record<string, string> = { ...generated };
    for (const item of rawSwatches) {
      if (!isRecord(item)) continue;
      const stepKey =
        typeof item.step === 'number' || typeof item.step === 'string'
          ? String(item.step).trim()
          : '';
      const clean = typeof item.hex === 'string' ? normalizeHex(item.hex) : null;
      if (stepKey && clean) {
        result[stepKey] = clean;
      }
    }
    return result;
  }
  if (!isRecord(rawSwatches)) {
    return generated;
  }
  const result: Record<string, string> = { ...generated };
  for (const [k, v] of Object.entries(rawSwatches)) {
    if (typeof v === 'string') {
      const clean = normalizeHex(v);
      if (clean) {
        result[k] = clean;
      }
    } else if (isRecord(v) && typeof v.hex === 'string') {
      const clean = normalizeHex(v.hex);
      if (clean) {
        result[k] = clean;
      }
    }
  }
  return result;
}

export function normalizePalettePayload(
  rawPayload: Record<string, unknown> | null | undefined,
): NormalizedPalettePayload {
  const raw = isRecord(rawPayload) ? rawPayload : {};
  const ramps: NormalizedPaletteRamp[] = [];

  if (Array.isArray(raw.ramps)) {
    raw.ramps.forEach((item, idx) => {
      if (!isRecord(item)) return;
      const id =
        (typeof item.id === 'string' && item.id.trim()) ||
        (typeof item.name === 'string' &&
          item.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')) ||
        `ramp-${idx + 1}`;
      const name =
        (typeof item.name === 'string' && item.name.trim()) ||
        id.charAt(0).toUpperCase() + id.slice(1);
      const rawSwatches = item.swatches ?? item.steps ?? item.scale;
      const fallbackSeedFromSwatch =
        isRecord(rawSwatches) && typeof rawSwatches['500'] === 'string'
          ? normalizeHex(rawSwatches['500'])
          : Array.isArray(rawSwatches)
            ? (() => {
                const mid = rawSwatches.find(
                  (sw) => isRecord(sw) && (sw.step === 500 || sw.step === '500'),
                ) as Record<string, unknown> | undefined;
                return typeof mid?.hex === 'string' ? normalizeHex(mid.hex) : null;
              })()
            : null;
      const seed =
        (typeof item.seed === 'string' && normalizeHex(item.seed)) ||
        fallbackSeedFromSwatch ||
        '#c86446';
      ramps.push({
        id,
        name,
        role: parseRole(item.role, id),
        seed,
        swatches: normalizeSwatchesRecord(rawSwatches, seed),
      });
    });
  } else if (isRecord(raw.ramps)) {
    for (const [key, val] of Object.entries(raw.ramps)) {
      if (!isRecord(val)) continue;
      const rawSwatches = val.swatches ?? val.steps ?? val;
      const seed =
        (typeof val.seed === 'string' && normalizeHex(val.seed)) ||
        (isRecord(rawSwatches) && typeof rawSwatches['500'] === 'string'
          ? normalizeHex(rawSwatches['500'])
          : null) ||
        '#c86446';
      ramps.push({
        id: key,
        name:
          (typeof val.name === 'string' && val.name.trim()) ||
          key.charAt(0).toUpperCase() + key.slice(1),
        role: parseRole(val.role, key),
        seed,
        swatches: normalizeSwatchesRecord(rawSwatches, seed),
      });
    }
  }

  const light: Record<SemanticTokenKey, string> = { ...DEFAULT_LIGHT_SEMANTIC };
  const dark: Record<SemanticTokenKey, string> = { ...DEFAULT_DARK_SEMANTIC };
  let hasExplicitTokens = false;

  const semanticSource = isRecord(raw.semanticTokens)
    ? raw.semanticTokens
    : isRecord(raw.tokens)
      ? raw.tokens
      : isRecord(raw.semantic)
        ? raw.semantic
        : null;

  if (semanticSource) {
    if (isRecord(semanticSource.light)) {
      for (const key of SEMANTIC_TOKEN_KEYS) {
        const rawVal = semanticSource.light[key];
        const clean = typeof rawVal === 'string' ? normalizeHex(rawVal) : null;
        if (clean) {
          light[key] = clean;
          hasExplicitTokens = true;
        }
      }
    }
    if (isRecord(semanticSource.dark)) {
      for (const key of SEMANTIC_TOKEN_KEYS) {
        const rawVal = semanticSource.dark[key];
        const clean = typeof rawVal === 'string' ? normalizeHex(rawVal) : null;
        if (clean) {
          dark[key] = clean;
          hasExplicitTokens = true;
        }
      }
    }
    for (const key of SEMANTIC_TOKEN_KEYS) {
      const directVal = semanticSource[key];
      const clean = typeof directVal === 'string' ? normalizeHex(directVal) : null;
      if (clean) {
        light[key] = clean;
        hasExplicitTokens = true;
      }
    }
  }

  return {
    ramps,
    semanticTokens: { light, dark },
    hasExplicitContent: ramps.length > 0 || hasExplicitTokens,
    raw,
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

export function exportPaletteAsCssVariables(payload: NormalizedPalettePayload): string {
  const rootLines: string[] = [':root {'];
  for (const ramp of payload.ramps) {
    const slug = ramp.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    for (const step of RAMP_STEPS) {
      const hex = ramp.swatches[String(step)];
      if (hex) {
        rootLines.push(`  --color-${slug}-${step}: ${hex};`);
      }
    }
  }
  for (const key of SEMANTIC_TOKEN_KEYS) {
    rootLines.push(`  --color-${key}: ${payload.semanticTokens.light[key]};`);
  }
  rootLines.push('}', '', '[data-theme="dark"] {');
  for (const key of SEMANTIC_TOKEN_KEYS) {
    rootLines.push(`  --color-${key}: ${payload.semanticTokens.dark[key]};`);
  }
  rootLines.push('}');
  return rootLines.join('\n');
}

export function exportPaletteAsTailwindV4Theme(payload: NormalizedPalettePayload): string {
  const lines: string[] = ['@theme {'];
  for (const ramp of payload.ramps) {
    const slug = ramp.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    for (const step of RAMP_STEPS) {
      const hex = ramp.swatches[String(step)];
      if (hex) {
        lines.push(`  --color-${slug}-${step}: ${hex};`);
      }
    }
  }
  for (const key of SEMANTIC_TOKEN_KEYS) {
    lines.push(`  --color-${key}: ${payload.semanticTokens.light[key]};`);
  }
  lines.push('}', '', '@layer base {', '  [data-theme="dark"] {');
  for (const key of SEMANTIC_TOKEN_KEYS) {
    lines.push(`    --color-${key}: ${payload.semanticTokens.dark[key]};`);
  }
  lines.push('  }', '}');
  return lines.join('\n');
}

/**
 * Parses imported CSS (`:root` / `@theme` custom properties) or JSON palette token files.
 */
export function parseImportedPaletteText(
  rawText: string,
  basePayload?: NormalizedPalettePayload,
): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Token file is empty.');
  }
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isRecord(parsed)) {
      throw new Error('Expected JSON object at root of token file.');
    }
    const normalized = normalizePalettePayload(parsed);
    if (normalized.hasExplicitContent) {
      return serializePalettePayload(normalized);
    }
  }

  // Parse CSS custom properties (--color-primary-500: #...; --color-background: #...;)
  const rampsBySlug = new Map<string, Record<string, string>>();
  const lightTokens: Record<SemanticTokenKey, string> = {
    ...(basePayload?.semanticTokens.light ?? DEFAULT_LIGHT_SEMANTIC),
  };
  const darkTokens: Record<SemanticTokenKey, string> = {
    ...(basePayload?.semanticTokens.dark ?? DEFAULT_DARK_SEMANTIC),
  };

  const darkBlockMatch = /\[data-theme=["']?dark["']?\][\s\S]*?\{([\s\S]*?)\}/i.exec(trimmed);
  const darkSection = darkBlockMatch?.[1] ?? '';
  const mainSection = darkBlockMatch ? trimmed.replace(darkBlockMatch[0], '') : trimmed;

  const extractVars = (cssChunk: string, isDark: boolean) => {
    const propRe = /--(?:color-|ae-)?([a-z0-9-_]+)\s*:\s*([^;}\n]+)/gi;
    for (const match of cssChunk.matchAll(propRe)) {
      const varName = (match[1] ?? '').trim().toLowerCase();
      const hex = normalizeHex((match[2] ?? '').trim());
      if (!varName || !hex) continue;

      if ((SEMANTIC_TOKEN_KEYS as readonly string[]).includes(varName)) {
        if (isDark) {
          darkTokens[varName as SemanticTokenKey] = hex;
        } else {
          lightTokens[varName as SemanticTokenKey] = hex;
        }
        continue;
      }

      const rampMatch = /^([a-z0-9-]+)-(50|100|200|300|400|500|600|700|800|900|950)$/.exec(
        varName,
      );
      if (rampMatch?.[1] && rampMatch[2] && !isDark) {
        const slug = rampMatch[1];
        const step = rampMatch[2];
        const rec = rampsBySlug.get(slug) ?? {};
        rec[step] = hex;
        rampsBySlug.set(slug, rec);
      }
    }
  };

  extractVars(mainSection, false);
  if (darkSection) {
    extractVars(darkSection, true);
  }

  const ramps: NormalizedPaletteRamp[] = [];
  for (const [slug, steps] of rampsBySlug.entries()) {
    const seed = steps['500'] ?? steps['600'] ?? Object.values(steps)[0] ?? '#c86446';
    ramps.push({
      id: slug,
      name: slug.charAt(0).toUpperCase() + slug.slice(1),
      role: parseRole(undefined, slug),
      seed,
      swatches: normalizeSwatchesRecord(steps, seed),
    });
  }

  if (ramps.length === 0 && basePayload && basePayload.ramps.length > 0) {
    ramps.push(...basePayload.ramps);
  } else if (ramps.length === 0) {
    ramps.push({
      id: 'primary',
      name: 'Primary',
      role: 'primary',
      seed: lightTokens.accent,
      swatches: generateClientColorRamp(lightTokens.accent),
    });
  }

  return {
    ...(basePayload?.raw ?? {}),
    ramps,
    semanticTokens: {
      light: lightTokens,
      dark: darkTokens,
    },
  };
}

export function serializePalettePayload(payload: NormalizedPalettePayload): Record<string, unknown> {
  return {
    ...payload.raw,
    ramps: payload.ramps.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      seed: r.seed,
      swatches: r.swatches,
    })),
    semanticTokens: payload.semanticTokens,
    semantic: payload.semanticTokens,
  };
}

export function buildPaletteSummary(payload: NormalizedPalettePayload): ArtifactSummary {
  const primaryColors: string[] = [];
  for (const ramp of payload.ramps) {
    const mid = ramp.swatches['500'] ?? ramp.seed;
    if (mid && !primaryColors.includes(mid)) {
      primaryColors.push(mid);
    }
  }
  if (primaryColors.length < 4 && !primaryColors.includes(payload.semanticTokens.light.accent)) {
    primaryColors.push(payload.semanticTokens.light.accent);
  }

  const tokenCount =
    payload.ramps.length * RAMP_STEPS.length + SEMANTIC_TOKEN_KEYS.length * 2;

  return {
    kind: 'palette',
    primaryColors: primaryColors.slice(0, 6),
    tokenCount,
    hasDarkTheme: true,
  };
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
