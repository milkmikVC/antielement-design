import { describe, expect, it } from 'vitest';
import type { WorkspaceFontEntry } from '@antielement/shared';
import {
  buildWorkspaceFontAssets,
  extractPrimaryFontName,
  formatFontFamilyCss,
} from './workspaceFonts';

describe('workspaceFonts helpers', () => {
  it('builds @font-face CSS and deduplicated stylesheet URLs', () => {
    const fonts: WorkspaceFontEntry[] = [
      {
        id: 'editorial',
        family: 'Editorial Display',
        scope: 'project',
        kind: 'file',
        file: 'editorial.woff2',
        mimeType: 'font/woff2',
        fileUrl: 'http://127.0.0.1:47821/api/projects/p1/fonts/files/editorial.woff2',
        weight: '400 700',
        createdAt: '2026-12-08T00:00:00Z',
        updatedAt: '2026-12-08T00:00:00Z',
      },
      {
        id: 'noto-1',
        family: 'Noto Serif SC',
        scope: 'project',
        kind: 'css-url',
        cssUrl: 'https://fonts.googleapis.com/css2?family=Noto+Serif+SC&display=swap',
        createdAt: '2026-12-08T00:00:00Z',
        updatedAt: '2026-12-08T00:00:00Z',
      },
      {
        id: 'noto-dup',
        family: 'Noto Serif SC',
        scope: 'artifact',
        artifactId: 'hero',
        kind: 'css-url',
        cssUrl: 'https://fonts.googleapis.com/css2?family=Noto+Serif+SC&display=swap',
        createdAt: '2026-12-08T00:00:00Z',
        updatedAt: '2026-12-08T00:00:00Z',
      },
    ];

    const assets = buildWorkspaceFontAssets(fonts);
    expect(assets.fontFaceCss).toContain('font-family: "Editorial Display"');
    expect(assets.fontFaceCss).toContain("format('woff2')");
    expect(assets.fontFaceCss).toContain('font-weight: 400 700;');
    expect(assets.stylesheetUrls).toEqual([
      'https://fonts.googleapis.com/css2?family=Noto+Serif+SC&display=swap',
    ]);
  });

  it('formats CSS font-family strings with quotes and fallback without double-quoting generics', () => {
    expect(formatFontFamilyCss('Noto Serif SC', 'serif')).toBe('"Noto Serif SC", serif');
    expect(formatFontFamilyCss('JetBrains Mono', 'monospace')).toBe('"JetBrains Mono", monospace');
    expect(formatFontFamilyCss('system-ui')).toBe('system-ui');
    expect(formatFontFamilyCss('sans-serif')).toBe('sans-serif');
    expect(formatFontFamilyCss('"Inter", sans-serif')).toBe('"Inter", sans-serif');
  });

  it('extracts primary font family name cleanly', () => {
    expect(extractPrimaryFontName('"Noto Serif SC", serif')).toBe('Noto Serif SC');
    expect(extractPrimaryFontName("'Google Sans', sans-serif")).toBe('Google Sans');
    expect(extractPrimaryFontName('system-ui')).toBe('system-ui');
  });
});
