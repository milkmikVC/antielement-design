import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CURATED_FONTS,
  collectBuiltinFontStylesheetUrls,
  findReferencedBuiltinFonts,
  getBuiltinFontByFamily,
} from './builtinFonts.js';

describe('builtinFonts catalog', () => {
  it('exposes 7 offline bundled EN fonts and 5 online CDN ZH fonts', () => {
    const bundled = BUILTIN_CURATED_FONTS.filter((f) => f.delivery === 'bundled');
    const cdn = BUILTIN_CURATED_FONTS.filter((f) => f.delivery === 'cdn');
    expect(bundled.map((f) => f.family)).toEqual([
      'Google Sans',
      'Inter',
      'Plus Jakarta Sans',
      'Space Grotesk',
      'Playfair Display',
      'Instrument Serif',
      'JetBrains Mono',
    ]);
    expect(cdn.map((f) => f.family)).toEqual([
      'MiSans',
      'Noto Sans SC',
      'Noto Serif SC',
      'LXGW WenKai',
      'Smiley Sans Oblique',
    ]);
    for (const font of cdn) {
      expect(font.stylesheetUrls && font.stylesheetUrls.length > 0).toBe(true);
    }
  });

  it('matches referenced fonts accurately without colliding with common words like interface/pointer', () => {
    const css = `
      .interface-card { pointer-events: auto; font-family: "MiSans", sans-serif; }
      .code { font-family: 'JetBrains Mono', monospace; }
      .poster { font-family: "Smiley Sans Oblique", sans-serif; }
    `;
    const matched = findReferencedBuiltinFonts(css).map((f) => f.family);
    expect(matched).toEqual(['JetBrains Mono', 'MiSans', 'Smiley Sans Oblique']);
    expect(matched).not.toContain('Inter');
  });

  it('matches Inter when used as an actual font family token', () => {
    const html = `<style>body { font-family: "Inter", "Noto Serif SC", serif; }</style>`;
    const matched = findReferencedBuiltinFonts(html).map((f) => f.family);
    expect(matched).toEqual(['Inter', 'Noto Serif SC']);
  });

  it('looks up built-in fonts case-insensitively and strips surrounding quotes', () => {
    expect(getBuiltinFontByFamily('"inter"')?.id).toBe('builtin-inter');
    expect(getBuiltinFontByFamily("'Noto Sans SC'")?.id).toBe('builtin-noto-sans-sc');
    expect(getBuiltinFontByFamily('Unknown Font')).toBeUndefined();
  });

  it('collects unique CDN stylesheet URLs for matched fonts', () => {
    const matched = findReferencedBuiltinFonts(
      `body { font-family: "Inter", "MiSans", "LXGW WenKai", sans-serif; }`,
    );
    const urls = collectBuiltinFontStylesheetUrls(matched);
    expect(urls.some((u) => u.includes('misans@5.0.0'))).toBe(true);
    expect(urls.some((u) => u.includes('lxgw-wenkai-webfont@1.7.0'))).toBe(true);
    expect(new Set(urls).size).toBe(urls.length);
  });
});
