import { describe, expect, it } from 'vitest';
import {
  buildBundledBuiltinFontFaceCss,
  getAllBuiltinCdnStylesheetUrls,
  getBuiltinCdnStylesheetUrlsForSources,
  mergeStylesheetUrls,
} from './builtinFontsRuntime';

describe('builtinFontsRuntime', () => {
  it('generates @font-face declarations for all 7 offline bundled English fonts', () => {
    const css = buildBundledBuiltinFontFaceCss('http://localhost:5173/');
    for (const family of [
      'Google Sans',
      'Inter',
      'Plus Jakarta Sans',
      'Space Grotesk',
      'Playfair Display',
      'Instrument Serif',
      'JetBrains Mono',
    ]) {
      expect(css).toContain(`font-family: "${family}"`);
    }
    expect(css).toContain("format('woff2')");
  });

  it('collects all 5 Chinese CDN font stylesheets when activated', () => {
    const urls = getAllBuiltinCdnStylesheetUrls();
    expect(urls.some((u) => u.includes('misans@5.0.0'))).toBe(true);
    expect(urls.some((u) => u.includes('Noto+Sans+SC'))).toBe(true);
    expect(urls.some((u) => u.includes('Noto+Serif+SC'))).toBe(true);
    expect(urls.some((u) => u.includes('lxgw-wenkai-webfont@1.7.0'))).toBe(true);
    expect(urls.some((u) => u.includes('@chinese-fonts/dyh@3.0.0'))).toBe(true);
  });

  it('detects only referenced Chinese CDN fonts from artifact HTML', () => {
    const html = `
      <style>
        .title { font-family: "Noto Serif SC", serif; }
        .body { font-family: "Inter", "MiSans", sans-serif; }
      </style>
    `;
    const urls = getBuiltinCdnStylesheetUrlsForSources([html]);
    expect(urls.some((u) => u.includes('Noto+Serif+SC'))).toBe(true);
    expect(urls.some((u) => u.includes('misans@5.0.0'))).toBe(true);
    expect(urls.some((u) => u.includes('lxgw-wenkai-webfont'))).toBe(false);
    expect(urls.some((u) => u.includes('@chinese-fonts/dyh'))).toBe(false);
  });

  it('deduplicates merged stylesheet URLs while keeping order', () => {
    const merged = mergeStylesheetUrls(
      ['https://a.example/1.css', 'https://b.example/2.css'],
      ['https://b.example/2.css', 'https://c.example/3.css'],
    );
    expect(merged).toEqual([
      'https://a.example/1.css',
      'https://b.example/2.css',
      'https://c.example/3.css',
    ]);
  });
});
