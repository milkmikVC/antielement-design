import type { WorkspaceFontEntry } from './types.js';

export type CssFontFormat = 'woff2' | 'woff' | 'opentype' | 'truetype';

/**
 * Infers the CSS `@font-face` `format(...)` token from a font filename or MIME type.
 */
export function inferCssFontFormat(fileOrMime?: string): CssFontFormat {
  const lower = (fileOrMime ?? '').toLowerCase();
  if (lower.includes('woff2') || lower.endsWith('.woff2')) return 'woff2';
  if (lower.includes('woff') || lower.endsWith('.woff')) return 'woff';
  if (lower.includes('otf') || lower.includes('opentype') || lower.endsWith('.otf')) {
    return 'opentype';
  }
  if (lower.includes('ttf') || lower.includes('truetype') || lower.endsWith('.ttf')) {
    return 'truetype';
  }
  return 'woff2';
}

/**
 * Builds a complete CSS `@font-face` rule preserving format, weight, style, and unicode-range.
 */
export function buildWorkspaceFontFaceRule(
  font: Pick<WorkspaceFontEntry, 'family' | 'file' | 'mimeType' | 'weight' | 'style' | 'unicodeRange'>,
  srcUrl: string,
): string {
  const format = inferCssFontFormat(font.file ?? font.mimeType);
  const lines = [
    `@font-face {`,
    `  font-family: ${JSON.stringify(font.family)};`,
    `  src: url(${JSON.stringify(srcUrl)}) format('${format}');`,
  ];
  if (font.weight) lines.push(`  font-weight: ${font.weight};`);
  if (font.style) lines.push(`  font-style: ${font.style};`);
  if (font.unicodeRange) lines.push(`  unicode-range: ${font.unicodeRange};`);
  lines.push(`  font-display: swap;`);
  lines.push(`}`);
  return lines.join('\n');
}
