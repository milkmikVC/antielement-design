export const RAMP_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
export type RampStep = (typeof RAMP_STEPS)[number];

export interface OklchColor {
  l: number; // 0..1
  c: number; // 0..0.4
  h: number; // 0..360
}

export interface WcagContrastResult {
  ratio: number;
  aaNormal: boolean;
  aaLarge: boolean;
  aaaNormal: boolean;
  level: 'AAA' | 'AA' | 'AA Large' | 'Low';
}

export interface ApcaContrastResult {
  lc: number;
  absLc: number;
  passBody: boolean;
  passHeading: boolean;
}

export function normalizeHex(input: string): string | null {
  const trimmed = (input || '').trim();
  const shortMatch = /^#?([0-9a-f]{3})$/i.exec(trimmed);
  if (shortMatch?.[1]) {
    const [r, g, b] = shortMatch[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const fullMatch = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(trimmed);
  if (fullMatch?.[1]) {
    return `#${fullMatch[1].toLowerCase()}`;
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(trimmed);
  if (rgbMatch) {
    const r = Math.min(255, Math.max(0, Number(rgbMatch[1])));
    const g = Math.min(255, Math.max(0, Number(rgbMatch[2])));
    const b = Math.min(255, Math.max(0, Number(rgbMatch[3])));
    return rgbToHex(r, g, b);
  }
  return null;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = normalizeHex(hex) ?? '#000000';
  const num = Number.parseInt(clean.slice(1), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
  const hexByte = (v: number) => clampByte(v).toString(16).padStart(2, '0');
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
}

function srgbChannelToLinear(channel0to255: number): number {
  const v = channel0to255 / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(linear: number): number {
  const clamped = Math.min(1, Math.max(0, linear));
  const v =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return v * 255;
}

export function hexToOklch(hex: string): OklchColor {
  const { r, g, b } = hexToRgb(hex);
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const lRoot = Math.cbrt(l);
  const mRoot = Math.cbrt(m);
  const sRoot = Math.cbrt(s);

  const okL = 0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot;
  const okA = 1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot;
  const okB = 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot;

  const c = Math.hypot(okA, okB);
  const h = c < 1e-5 ? 0 : ((Math.atan2(okB, okA) * 180) / Math.PI + 360) % 360;

  return {
    l: Math.min(1, Math.max(0, okL)),
    c: Math.max(0, c),
    h,
  };
}

function oklchToLinearRgbRaw(l: number, c: number, hDeg: number): { r: number; g: number; b: number } {
  const rad = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);

  const lRoot = l + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = l - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = l - 0.0894841775 * a - 1.291485548 * b;

  const lLin = lRoot * lRoot * lRoot;
  const mLin = mRoot * mRoot * mRoot;
  const sLin = sRoot * sRoot * sRoot;

  return {
    r: +4.0767416621 * lLin - 3.3077115913 * mLin + 0.2309699292 * sLin,
    g: -1.2684380046 * lLin + 2.6097574011 * mLin - 0.3413193965 * sLin,
    b: -0.0041960863 * lLin - 0.7034186147 * mLin + 1.707614701 * sLin,
  };
}

function isInSrgbGamut(rgb: { r: number; g: number; b: number }): boolean {
  const eps = 0.0005;
  return (
    rgb.r >= -eps &&
    rgb.r <= 1 + eps &&
    rgb.g >= -eps &&
    rgb.g <= 1 + eps &&
    rgb.b >= -eps &&
    rgb.b <= 1 + eps
  );
}

export function oklchToHex(lInput: number, cInput: number, hInput: number): string {
  const l = Math.min(1, Math.max(0, lInput));
  if (l <= 0.001) return '#000000';
  if (l >= 0.999) return '#ffffff';

  const targetC = Math.max(0, cInput);
  const h = ((hInput % 360) + 360) % 360;

  let chosen = oklchToLinearRgbRaw(l, targetC, h);
  if (!isInSrgbGamut(chosen)) {
    let low = 0;
    let high = targetC;
    for (let i = 0; i < 16; i += 1) {
      const mid = (low + high) / 2;
      const candidate = oklchToLinearRgbRaw(l, mid, h);
      if (isInSrgbGamut(candidate)) {
        low = mid;
        chosen = candidate;
      } else {
        high = mid;
      }
    }
  }

  return rgbToHex(
    linearChannelToSrgb(chosen.r),
    linearChannelToSrgb(chosen.g),
    linearChannelToSrgb(chosen.b),
  );
}

export function formatOklchCss(hex: string): string {
  const { l, c, h } = hexToOklch(hex);
  const lPct = (l * 100).toFixed(1);
  const cStr = c.toFixed(3);
  const hStr = c < 0.002 ? '0' : h.toFixed(1);
  return `oklch(${lPct}% ${cStr} ${hStr})`;
}

const STEP_LIGHTNESS_TARGETS: Record<RampStep, number> = {
  50: 0.975,
  100: 0.942,
  200: 0.885,
  300: 0.808,
  400: 0.715,
  500: 0.625,
  600: 0.54,
  700: 0.458,
  800: 0.382,
  900: 0.312,
  950: 0.235,
};

const STEP_CHROMA_FACTORS: Record<RampStep, number> = {
  50: 0.14,
  100: 0.28,
  200: 0.5,
  300: 0.74,
  400: 0.92,
  500: 1.0,
  600: 0.98,
  700: 0.88,
  800: 0.74,
  900: 0.58,
  950: 0.44,
};

/**
 * Generates an 11-step perceptual OKLCH color ramp (`50`..`950`) from a seed hex color.
 */
export function generateClientColorRamp(seedHex: string): Record<string, string> {
  const cleanSeed = normalizeHex(seedHex) ?? '#c86446';
  const seedOklch = hexToOklch(cleanSeed);
  const peakChroma = Math.max(0.004, seedOklch.c);

  const swatches: Record<string, string> = {};
  for (const step of RAMP_STEPS) {
    const lTarget = STEP_LIGHTNESS_TARGETS[step];
    const cTarget =
      seedOklch.c < 0.012
        ? seedOklch.c * STEP_CHROMA_FACTORS[step]
        : peakChroma * STEP_CHROMA_FACTORS[step];
    // Subtle hue warmth conservation across extremes
    swatches[String(step)] = oklchToHex(lTarget, cTarget, seedOklch.h);
  }
  return swatches;
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

export function computeWcagContrast(fgHex: string, bgHex: string): WcagContrastResult {
  const y1 = relativeLuminance(fgHex);
  const y2 = relativeLuminance(bgHex);
  const lighter = Math.max(y1, y2);
  const darker = Math.min(y1, y2);
  const ratio = Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
  const aaaNormal = ratio >= 7;
  const aaNormal = ratio >= 4.5;
  const aaLarge = ratio >= 3;
  const level: WcagContrastResult['level'] = aaaNormal
    ? 'AAA'
    : aaNormal
      ? 'AA'
      : aaLarge
        ? 'AA Large'
        : 'Low';

  return {
    ratio,
    aaNormal,
    aaLarge,
    aaaNormal,
    level,
  };
}

/**
 * Computes APCA-W3 (0.0.98G-4g) perceptual lightness contrast (`Lc`).
 * Positive values indicate dark text on light background; negative values indicate light text on dark background.
 */
export function computeApcaContrast(fgHex: string, bgHex: string): ApcaContrastResult {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);

  const srgbToY = (c: { r: number; g: number; b: number }) =>
    0.2126729 * Math.pow(c.r / 255, 2.4) +
    0.7151522 * Math.pow(c.g / 255, 2.4) +
    0.072175 * Math.pow(c.b / 255, 2.4);

  const softClamp = (y: number) => (y > 0.022 ? y : y + Math.pow(0.022 - y, 1.414));

  const txtY = softClamp(srgbToY(fg));
  const bgY = softClamp(srgbToY(bg));

  let lc = 0;
  if (Math.abs(bgY - txtY) >= 0.0005) {
    if (bgY > txtY) {
      const sapc = (Math.pow(bgY, 0.56) - Math.pow(txtY, 0.57)) * 1.14;
      lc = sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
    } else {
      const sapc = (Math.pow(bgY, 0.65) - Math.pow(txtY, 0.62)) * 1.14;
      lc = sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
    }
  }

  const roundedLc = Number(lc.toFixed(1));
  const absLc = Math.abs(roundedLc);
  return {
    lc: roundedLc,
    absLc,
    passBody: absLc >= 60,
    passHeading: absLc >= 45,
  };
}

export function pickReadableTextOn(bgHex: string): '#111318' | '#f8fafc' {
  const onDark = computeWcagContrast('#f8fafc', bgHex).ratio;
  const onLight = computeWcagContrast('#111318', bgHex).ratio;
  return onDark >= onLight ? '#f8fafc' : '#111318';
}
