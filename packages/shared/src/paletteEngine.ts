import { StoreError } from './storeError.js';
import {
  DEFAULT_COLOR_RAMP_STEPS,
  SEMANTIC_TOKEN_KEYS,
  type ApcaContrastResult,
  type OklabColor,
  type OklchColor,
  type PaletteArtifactPayload,
  type PaletteColorRamp,
  type PaletteSwatch,
  type PaletteThemes,
  type WcagContrastResult,
} from './paletteTypes.js';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  const clamped = clamp01(c);
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

export function parseHexToSrgb(hex: string): { r: number; g: number; b: number } {
  const raw = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3,4}$/i.test(raw)) {
    return {
      r: parseInt(raw[0]! + raw[0]!, 16) / 255,
      g: parseInt(raw[1]! + raw[1]!, 16) / 255,
      b: parseInt(raw[2]! + raw[2]!, 16) / 255,
    };
  }
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(raw)) {
    return {
      r: parseInt(raw.slice(0, 2), 16) / 255,
      g: parseInt(raw.slice(2, 4), 16) / 255,
      b: parseInt(raw.slice(4, 6), 16) / 255,
    };
  }
  throw new StoreError(400, `Invalid hex color "${hex}".`);
}

export function srgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function linearRgbToOklab(lr: number, lg: number, lb: number): OklabColor {
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function oklabToLinearRgb(lab: OklabColor): { lr: number; lg: number; lb: number } {
  const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s_ = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return {
    lr: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    lg: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    lb: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

export function rgbBytesToOklab(rByte: number, gByte: number, bByte: number): OklabColor {
  return linearRgbToOklab(
    srgbToLinear(rByte / 255),
    srgbToLinear(gByte / 255),
    srgbToLinear(bByte / 255),
  );
}

export function oklabToHex(lab: OklabColor): string {
  const { lr, lg, lb } = oklabToLinearRgb(lab);
  return srgbToHex(linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb));
}

export function oklabToOklch(lab: OklabColor): OklchColor {
  const c = Math.hypot(lab.a, lab.b);
  const h = c < 1e-6 ? 0 : ((Math.atan2(lab.b, lab.a) * 180) / Math.PI + 360) % 360;
  return {
    l: Number(clamp01(lab.L).toFixed(4)),
    c: Number(Math.max(0, c).toFixed(4)),
    h: Number(h.toFixed(2)),
  };
}

export function oklchToOklab(lch: OklchColor): OklabColor {
  const rad = (lch.h * Math.PI) / 180;
  return { L: lch.l, a: lch.c * Math.cos(rad), b: lch.c * Math.sin(rad) };
}

export function hexToOklch(hex: string): OklchColor {
  const { r, g, b } = parseHexToSrgb(hex);
  return oklabToOklch(linearRgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)));
}

function isLinearInSrgbGamut(lr: number, lg: number, lb: number): boolean {
  const eps = 0.0002;
  return lr >= -eps && lr <= 1 + eps && lg >= -eps && lg <= 1 + eps && lb >= -eps && lb <= 1 + eps;
}

export function gamutMapOklchToSrgb(lch: OklchColor): { hex: string; mappedOklch: OklchColor } {
  const L = clamp01(lch.l);
  const normH = Number((((lch.h % 360) + 360) % 360).toFixed(2));
  if (L <= 0.001) return { hex: '#000000', mappedOklch: { l: 0, c: 0, h: normH } };
  if (L >= 0.999) return { hex: '#ffffff', mappedOklch: { l: 1, c: 0, h: normH } };

  const targetC = Math.max(0, lch.c);
  const direct = oklabToLinearRgb(oklchToOklab({ l: L, c: targetC, h: normH }));
  if (isLinearInSrgbGamut(direct.lr, direct.lg, direct.lb)) {
    return {
      hex: srgbToHex(linearToSrgb(direct.lr), linearToSrgb(direct.lg), linearToSrgb(direct.lb)),
      mappedOklch: { l: Number(L.toFixed(4)), c: Number(targetC.toFixed(4)), h: normH },
    };
  }

  let lo = 0;
  let hi = targetC;
  for (let i = 0; i < 16; i += 1) {
    const mid = (lo + hi) * 0.5;
    const lin = oklabToLinearRgb(oklchToOklab({ l: L, c: mid, h: normH }));
    if (isLinearInSrgbGamut(lin.lr, lin.lg, lin.lb)) lo = mid;
    else hi = mid;
  }
  const lin = oklabToLinearRgb(oklchToOklab({ l: L, c: lo, h: normH }));
  return {
    hex: srgbToHex(linearToSrgb(lin.lr), linearToSrgb(lin.lg), linearToSrgb(lin.lb)),
    mappedOklch: { l: Number(L.toFixed(4)), c: Number(lo.toFixed(4)), h: normH },
  };
}

export function oklchToHex(lch: OklchColor): string {
  return gamutMapOklchToSrgb(lch).hex;
}

export function formatCssOklch(lch: OklchColor): string {
  return `oklch(${Number(lch.l.toFixed(4))} ${Number(lch.c.toFixed(4))} ${Number(lch.h.toFixed(2))})`;
}

export function parseColorToOklch(input: string | OklchColor): OklchColor {
  if (input && typeof input === 'object' && typeof input.l === 'number') {
    return {
      l: clamp01(input.l),
      c: Math.max(0, Number(input.c) || 0),
      h: (((Number(input.h) || 0) % 360) + 360) % 360,
    };
  }
  if (typeof input !== 'string' || !input.trim()) {
    throw new StoreError(400, 'Color value must be hex, oklch(...), rgb(...), or OklchColor.');
  }
  const str = input.trim();
  if (str.startsWith('#')) return hexToOklch(str);
  const oklchMatch = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([-\d.]+)(?:deg)?/i.exec(str);
  if (oklchMatch) {
    const rawL = parseFloat(oklchMatch[1]!);
    const l = oklchMatch[2] === '%' ? rawL / 100 : rawL;
    return {
      l: clamp01(l),
      c: Math.max(0, parseFloat(oklchMatch[3]!)),
      h: ((parseFloat(oklchMatch[4]!) % 360) + 360) % 360,
    };
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(str);
  if (rgbMatch) {
    const r = clamp01(parseFloat(rgbMatch[1]!) / 255);
    const g = clamp01(parseFloat(rgbMatch[2]!) / 255);
    const b = clamp01(parseFloat(rgbMatch[3]!) / 255);
    return oklabToOklch(linearRgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)));
  }
  if (/^[0-9a-f]{6}$/i.test(str) || /^[0-9a-f]{3}$/i.test(str)) return hexToOklch(`#${str}`);
  throw new StoreError(400, `Unsupported color syntax "${input}".`);
}

export function normalizeColorToHex(input: string | OklchColor): string {
  if (typeof input === 'string' && /^#[0-9a-f]{6}$/i.test(input.trim())) {
    return input.trim().toLowerCase();
  }
  return oklchToHex(parseColorToOklch(input));
}

const STEP_LIGHTNESS_ANCHORS: ReadonlyArray<[number, number, number]> = [
  [50, 0.975, 0.14],
  [100, 0.942, 0.28],
  [200, 0.884, 0.52],
  [300, 0.808, 0.78],
  [400, 0.718, 0.95],
  [500, 0.625, 1.0],
  [600, 0.535, 0.96],
  [700, 0.448, 0.86],
  [800, 0.362, 0.72],
  [900, 0.278, 0.56],
  [950, 0.205, 0.42],
];

function interpolateRampCurve(step: number): { l: number; cMult: number } {
  const clamped = Math.max(0, Math.min(1000, step));
  if (clamped <= STEP_LIGHTNESS_ANCHORS[0]![0]) {
    return { l: STEP_LIGHTNESS_ANCHORS[0]![1], cMult: STEP_LIGHTNESS_ANCHORS[0]![2] };
  }
  const last = STEP_LIGHTNESS_ANCHORS[STEP_LIGHTNESS_ANCHORS.length - 1]!;
  if (clamped >= last[0]) return { l: last[1], cMult: last[2] };
  for (let i = 0; i < STEP_LIGHTNESS_ANCHORS.length - 1; i += 1) {
    const a = STEP_LIGHTNESS_ANCHORS[i]!;
    const b = STEP_LIGHTNESS_ANCHORS[i + 1]!;
    if (clamped >= a[0] && clamped <= b[0]) {
      const t = (clamped - a[0]) / (b[0] - a[0]);
      return { l: a[1] + (b[1] - a[1]) * t, cMult: a[2] + (b[2] - a[2]) * t };
    }
  }
  return { l: 0.625, cMult: 1 };
}

export function generateColorRamp(
  seedHexOrOklch: string | OklchColor,
  steps: readonly number[] = DEFAULT_COLOR_RAMP_STEPS,
): PaletteSwatch[] {
  const seed = parseColorToOklch(seedHexOrOklch);
  const isNeutral = seed.c < 0.012;
  const peakChroma = isNeutral
    ? seed.c
    : Math.min(
        0.31,
        Math.max(
          seed.c,
          Math.min(0.18, seed.c / Math.max(0.35, Math.sin(Math.PI * clamp01(seed.l)))),
        ),
      );

  return steps.map((step) => {
    const { l, cMult } = interpolateRampCurve(step);
    const { hex, mappedOklch } = gamutMapOklchToSrgb({ l, c: peakChroma * cMult, h: seed.h });
    return { step, hex, oklch: mappedOklch, cssOklch: formatCssOklch(mappedOklch) };
  });
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHexToSrgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function computeWcagContrast(fgColor: string, bgColor: string): WcagContrastResult {
  const y1 = relativeLuminance(normalizeColorToHex(fgColor));
  const y2 = relativeLuminance(normalizeColorToHex(bgColor));
  const raw = (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);
  return {
    ratio: Math.round(raw * 100) / 100,
    aaNormal: raw >= 4.5,
    aaLarge: raw >= 3.0,
    aaaNormal: raw >= 7.0,
    aaaLarge: raw >= 4.5,
  };
}

export function computeApcaContrast(fgColor: string, bgColor: string): ApcaContrastResult {
  const fg = parseHexToSrgb(normalizeColorToHex(fgColor));
  const bg = parseHexToSrgb(normalizeColorToHex(bgColor));
  const screenLum = (c: { r: number; g: number; b: number }) => {
    const y =
      0.2126729 * Math.pow(c.r, 2.4) +
      0.7151522 * Math.pow(c.g, 2.4) +
      0.072175 * Math.pow(c.b, 2.4);
    return y > 0.022 ? y : y + Math.pow(0.022 - y, 1.414);
  };
  const txtY = screenLum(fg);
  const bgY = screenLum(bg);
  if (Math.abs(bgY - txtY) < 0.0005) {
    return { lc: 0, absLc: 0, bodyPass: false, largePass: false, uiPass: false };
  }
  const lcRaw =
    bgY > txtY
      ? ((sapc) => (sapc < 0.1 ? 0 : (sapc - 0.027) * 100))(
          (Math.pow(bgY, 0.56) - Math.pow(txtY, 0.57)) * 1.14,
        )
      : ((sapc) => (sapc > -0.1 ? 0 : (sapc + 0.027) * 100))(
          (Math.pow(bgY, 0.65) - Math.pow(txtY, 0.62)) * 1.14,
        );
  const lc = Math.round(lcRaw * 10) / 10;
  const absLc = Math.abs(lc);
  return { lc, absLc, bodyPass: absLc >= 75, largePass: absLc >= 60, uiPass: absLc >= 45 };
}

function normalizeRampSwatchesArray(
  rawSwatches: unknown,
  fallbackSeed = '#2563eb',
): PaletteSwatch[] {
  if (Array.isArray(rawSwatches)) {
    const parsed: PaletteSwatch[] = [];
    for (const item of rawSwatches) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const stepNum = Number(rec.step);
      const rawHex = typeof rec.hex === 'string' ? rec.hex.trim() : '';
      if (!Number.isFinite(stepNum) || !rawHex) continue;
      try {
        const hex = normalizeColorToHex(rawHex);
        const oklch = hexToOklch(hex);
        const cssOklch =
          typeof rec.cssOklch === 'string' && rec.cssOklch.trim()
            ? rec.cssOklch.trim()
            : formatCssOklch(oklch);
        parsed.push({ step: Math.round(stepNum), hex, oklch, cssOklch });
      } catch {
        // Skip malformed swatch entry.
      }
    }
    if (parsed.length > 0) {
      return parsed.sort((a, b) => a.step - b.step);
    }
  } else if (rawSwatches && typeof rawSwatches === 'object') {
    const parsed: PaletteSwatch[] = [];
    for (const [stepKey, val] of Object.entries(rawSwatches as Record<string, unknown>)) {
      const stepNum = Number(stepKey);
      const rawHex =
        typeof val === 'string'
          ? val.trim()
          : val && typeof val === 'object' && typeof (val as { hex?: unknown }).hex === 'string'
            ? ((val as { hex: string }).hex).trim()
            : '';
      if (!Number.isFinite(stepNum) || !rawHex) continue;
      try {
        const hex = normalizeColorToHex(rawHex);
        const oklch = hexToOklch(hex);
        parsed.push({
          step: Math.round(stepNum),
          hex,
          oklch,
          cssOklch: formatCssOklch(oklch),
        });
      } catch {
        // Skip malformed swatch entry.
      }
    }
    if (parsed.length > 0) {
      return parsed.sort((a, b) => a.step - b.step);
    }
  }
  return generateColorRamp(fallbackSeed);
}

export function normalizePaletteArtifactPayload(
  rawInput: unknown,
): PaletteArtifactPayload {
  const raw =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : {};

  const ramps: PaletteColorRamp[] = [];
  const pushNormalizedRamp = (item: Record<string, unknown>, fallbackId: string) => {
    const id =
      (typeof item.id === 'string' && item.id.trim()) ||
      fallbackId;
    const name =
      (typeof item.name === 'string' && item.name.trim()) ||
      id.charAt(0).toUpperCase() + id.slice(1);
    const rawSwatches = item.swatches ?? item.steps ?? item.scale ?? item;
    let seedHex = '#2563eb';
    if (typeof item.seed === 'string' && item.seed.trim()) {
      try {
        seedHex = normalizeColorToHex(item.seed);
      } catch {
        seedHex = '#2563eb';
      }
    }
    const swatches = normalizeRampSwatchesArray(rawSwatches, seedHex);
    const midHex = swatches.find((s) => s.step === 500)?.hex ?? swatches[0]?.hex;
    if ((!item.seed || typeof item.seed !== 'string') && midHex) {
      seedHex = midHex;
    }
    const role =
      item.role === 'primary' ||
      item.role === 'secondary' ||
      item.role === 'neutral' ||
      item.role === 'semantic' ||
      item.role === 'custom'
        ? item.role
        : id === 'primary'
          ? 'primary'
          : id === 'neutral'
            ? 'neutral'
            : 'custom';
    ramps.push({ id, name, role, seed: seedHex, swatches });
  };

  if (Array.isArray(raw.ramps)) {
    raw.ramps.forEach((item, idx) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        pushNormalizedRamp(item as Record<string, unknown>, `ramp-${idx + 1}`);
      }
    });
  } else if (raw.ramps && typeof raw.ramps === 'object') {
    for (const [k, val] of Object.entries(raw.ramps as Record<string, unknown>)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        pushNormalizedRamp(val as Record<string, unknown>, k);
      }
    }
  } else if (raw.ramps === undefined && !raw.semantic && !raw.semanticTokens && !raw.tokens) {
    return createDefaultPalettePayload();
  }

  const derived = deriveSemanticThemesFromRamps(
    ramps.length > 0 ? ramps : createDefaultPalettePayload().ramps,
  );
  // Prefer `semanticTokens` when `semantic` was merely spread from default or absent, or merge explicit keys:
  const explicitSemantic =
    raw.semanticTokens && typeof raw.semanticTokens === 'object'
      ? (raw.semanticTokens as Record<string, unknown>)
      : raw.tokens && typeof raw.tokens === 'object'
        ? (raw.tokens as Record<string, unknown>)
      : raw.semantic && typeof raw.semantic === 'object'
        ? (raw.semantic as Record<string, unknown>)
        : null;
  const secondarySemantic =
    raw.semantic && typeof raw.semantic === 'object' && explicitSemantic !== raw.semantic
      ? (raw.semantic as Record<string, unknown>)
      : null;

  const resolveThemeMap = (theme: 'light' | 'dark') => {
    const base = { ...derived[theme] };
    for (const src of [secondarySemantic, explicitSemantic]) {
      const sub = src && typeof src[theme] === 'object'
        ? (src[theme] as Record<string, unknown>) : theme === 'light' ? src : null;
      if (!sub) continue;
      for (const key of SEMANTIC_TOKEN_KEYS) {
        if (typeof sub[key] === 'string' && (sub[key] as string).trim()) {
          try {
            base[key] = normalizeColorToHex(sub[key] as string);
          } catch {
            // Keep valid fallback hex.
          }
        }
      }
    }
    return base;
  };

  const customTokens: Record<string, { light: string; dark?: string }> = {};
  if (raw.customTokens && typeof raw.customTokens === 'object' && !Array.isArray(raw.customTokens)) {
    for (const [k, v] of Object.entries(raw.customTokens as Record<string, unknown>)) {
      if (v && typeof v === 'object' && typeof (v as { light?: unknown }).light === 'string') {
        const rec = v as { light: string; dark?: unknown };
        customTokens[k] = {
          light: rec.light,
          ...(typeof rec.dark === 'string' ? { dark: rec.dark } : {}),
        };
      }
    }
  }

  return {
    schemaVersion: 1,
    ramps,
    semantic: {
      light: resolveThemeMap('light'),
      dark: resolveThemeMap('dark'),
    },
    ...(Object.keys(customTokens).length > 0 ? { customTokens } : {}),
    revision:
      typeof raw.revision === 'number' && Number.isFinite(raw.revision)
        ? Math.max(0, Math.floor(raw.revision))
        : 0,
  };
}

function pickRampHex(ramp: PaletteColorRamp | undefined, step: number, fallback: string): string {
  if (!ramp) return fallback;
  const swatches = Array.isArray(ramp.swatches)
    ? ramp.swatches
    : normalizeRampSwatchesArray((ramp as unknown as { swatches?: unknown }).swatches, ramp.seed);
  return swatches.find((s) => s.step === step)?.hex ?? fallback;
}

export function deriveSemanticThemesFromRamps(ramps: PaletteColorRamp[]): PaletteThemes {
  const primary = ramps.find((r) => r.role === 'primary') ?? ramps[0];
  const neutral = ramps.find((r) => r.role === 'neutral') ?? {
    id: 'neutral',
    name: 'Neutral',
    seed: '#64748b',
    swatches: generateColorRamp('#64748b'),
  };
  return {
    light: {
      background: '#ffffff',
      surface: pickRampHex(neutral, 50, '#f8fafc'),
      foreground: pickRampHex(neutral, 950, '#0f172a'),
      muted: pickRampHex(neutral, 600, '#475569'),
      accent: pickRampHex(primary, 600, '#2563eb'),
      border: pickRampHex(neutral, 200, '#e2e8f0'),
      success: '#15803d',
      warning: '#b45309',
      danger: '#dc2626',
    },
    dark: {
      background: pickRampHex(neutral, 950, '#0b0f17'),
      surface: pickRampHex(neutral, 900, '#131b26'),
      foreground: pickRampHex(neutral, 50, '#f8fafc'),
      muted: pickRampHex(neutral, 400, '#94a3b8'),
      accent: pickRampHex(primary, 400, '#60a5fa'),
      border: pickRampHex(neutral, 800, '#1e293b'),
      success: '#4ade80',
      warning: '#fbbf24',
      danger: '#f87171',
    },
  };
}

export function createDefaultPalettePayload(seed = '#2563eb'): PaletteArtifactPayload {
  const ramps: PaletteColorRamp[] = [
    {
      id: 'primary',
      name: 'Primary',
      role: 'primary',
      seed: normalizeColorToHex(seed),
      swatches: generateColorRamp(seed),
    },
    {
      id: 'neutral',
      name: 'Neutral',
      role: 'neutral',
      seed: '#64748b',
      swatches: generateColorRamp('#64748b'),
    },
  ];
  return {
    schemaVersion: 1,
    ramps,
    semantic: deriveSemanticThemesFromRamps(ramps),
    revision: 0,
  };
}
