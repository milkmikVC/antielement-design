import {
  computeApcaContrast as contrastApca, computeWcagContrast as contrastWcag,
  formatCssOklch, generateColorRamp, hexToOklch, oklchToHex as convertOklch,
} from '@antielement/shared';

export {
  DEFAULT_COLOR_RAMP_STEPS as RAMP_STEPS, type ColorRampStep as RampStep, type OklchColor, hexToOklch,
} from '@antielement/shared';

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

export function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
  const hexByte = (v: number) => clampByte(v).toString(16).padStart(2, '0');
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
}

export function oklchToHex(l: number, c: number, h: number): string {
  return convertOklch({ l, c, h });
}

export function formatOklchCss(hex: string): string {
  return formatCssOklch(hexToOklch(hex));
}

export function generateClientColorRamp(seedHex: string): Record<string, string> {
  return Object.fromEntries(generateColorRamp(seedHex).map(sw => [sw.step, sw.hex]));
}

export function computeWcagContrast(fg: string, bg: string) {
  const result = contrastWcag(fg, bg);
  const level = result.aaaNormal ? 'AAA' : result.aaNormal ? 'AA' : result.aaLarge ? 'AA Large' : 'Low';
  return { ...result, level };
}

export function computeApcaContrast(fg: string, bg: string) {
  const result = contrastApca(fg, bg);
  return { ...result, passBody: result.bodyPass, passHeading: result.largePass };
}

export type WcagContrastResult = ReturnType<typeof computeWcagContrast>;
export type ApcaContrastResult = ReturnType<typeof computeApcaContrast>;

export function pickReadableTextOn(bgHex: string): '#111318' | '#f8fafc' {
  const onDark = computeWcagContrast('#f8fafc', bgHex).ratio;
  const onLight = computeWcagContrast('#111318', bgHex).ratio;
  return onDark >= onLight ? '#f8fafc' : '#111318';
}
