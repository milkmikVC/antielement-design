import type { WorkspaceFontEntry, WorkspaceFontFallback } from '@antielement/shared';

export interface WorkspaceFontAssets {
  fontFaceCss: string;
  stylesheetUrls: string[];
}

const GENERIC_FONT_FAMILIES = new Set([
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  '-apple-system',
  'blinkmacsystemfont',
  'inherit',
  'initial',
  'unset',
]);

function inferCssFontFormat(fileOrMime?: string): string {
  const lower = (fileOrMime ?? '').toLowerCase();
  if (lower.includes('woff2') || lower.endsWith('.woff2')) return 'woff2';
  if (lower.includes('woff') || lower.endsWith('.woff')) return 'woff';
  if (lower.includes('otf') || lower.includes('opentype') || lower.endsWith('.otf')) return 'opentype';
  if (lower.includes('ttf') || lower.includes('truetype') || lower.endsWith('.ttf')) return 'truetype';
  return 'woff2';
}

function buildFontFaceRule(font: WorkspaceFontEntry, srcUrl: string): string {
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

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000))));
  }
  return btoa(chunks.join(''));
}

/**
 * Builds runtime CSS `@font-face` rules and external stylesheet URLs for workspace fonts.
 */
export function buildWorkspaceFontAssets(fonts: WorkspaceFontEntry[]): WorkspaceFontAssets {
  const rules: string[] = [];
  const urls: string[] = [];
  const seenUrls = new Set<string>();

  for (const font of fonts) {
    if (font.kind === 'file' && font.fileUrl) {
      rules.push(buildFontFaceRule(font, font.fileUrl));
    } else if (font.kind === 'css-url' && font.cssUrl && /^https:\/\//i.test(font.cssUrl)) {
      if (!seenUrls.has(font.cssUrl)) {
        seenUrls.add(font.cssUrl);
        urls.push(font.cssUrl);
      }
    }
  }

  return {
    fontFaceCss: rules.join('\n'),
    stylesheetUrls: urls,
  };
}

/**
 * Fetches binary workspace font URLs and embeds them as data URIs for standalone HTML exports.
 */
export async function buildEmbeddedWorkspaceFontAssets(
  fonts: WorkspaceFontEntry[],
): Promise<WorkspaceFontAssets> {
  const rules: string[] = [];
  const urls: string[] = [];
  const seenUrls = new Set<string>();

  for (const font of fonts) {
    if (font.kind === 'file' && font.fileUrl) {
      let srcUrl = font.fileUrl;
      try {
        const res = await fetch(font.fileUrl);
        if (res.ok) {
          const buf = await res.arrayBuffer();
          const mime = font.mimeType || res.headers.get('content-type') || 'font/woff2';
          srcUrl = `data:${mime};base64,${arrayBufferToBase64(buf)}`;
        }
      } catch {
        // Keep original fileUrl as fallback if fetch fails.
      }
      rules.push(buildFontFaceRule(font, srcUrl));
    } else if (font.kind === 'css-url' && font.cssUrl && /^https:\/\//i.test(font.cssUrl)) {
      if (!seenUrls.has(font.cssUrl)) {
        seenUrls.add(font.cssUrl);
        urls.push(font.cssUrl);
      }
    }
  }

  return {
    fontFaceCss: rules.join('\n'),
    stylesheetUrls: urls,
  };
}

/**
 * Formats a font family name and optional generic fallback into a valid CSS `font-family` string.
 */
export function formatFontFamilyCss(
  family: string,
  fallback: WorkspaceFontFallback = 'sans-serif',
): string {
  const clean = family.trim();
  if (!clean) {
    return fallback;
  }
  if (clean.includes(',')) {
    return clean;
  }
  const stripped = clean.replace(/^["']|["']$/g, '').trim();
  if (!stripped) {
    return fallback;
  }
  if (GENERIC_FONT_FAMILIES.has(stripped.toLowerCase())) {
    return stripped;
  }
  const escaped = stripped.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}", ${fallback}`;
}

/**
 * Extracts the primary family display name from a CSS `font-family` declaration.
 */
export function extractPrimaryFontName(cssFontFamily: string): string {
  const first = (cssFontFamily || '').split(',')[0] ?? '';
  return first.replace(/['"]/g, '').trim();
}

/**
 * Idempotently syncs workspace `@font-face` rules and stylesheet `<link>` tags into a Document head.
 */
export function syncDocumentWorkspaceFonts(doc: Document, assets: WorkspaceFontAssets): void {
  const head = doc.head || doc.documentElement;
  if (!head) {
    return;
  }

  let styleEl = doc.querySelector<HTMLStyleElement>('style[data-ae-workspace-fonts="1"]');
  if (assets.fontFaceCss.trim()) {
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-ae-workspace-fonts', '1');
      head.appendChild(styleEl);
    }
    if (styleEl.textContent !== assets.fontFaceCss) {
      styleEl.textContent = assets.fontFaceCss;
    }
  } else if (styleEl) {
    styleEl.remove();
  }

  const desired = new Set(assets.stylesheetUrls);
  const existingLinks = Array.from(
    doc.querySelectorAll<HTMLLinkElement>('link[data-ae-workspace-font-link="1"]'),
  );
  const present = new Set<string>();
  for (const link of existingLinks) {
    const href = link.getAttribute('href') || '';
    if (!desired.has(href)) {
      link.remove();
    } else {
      present.add(href);
    }
  }

  for (const url of assets.stylesheetUrls) {
    if (present.has(url)) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.setAttribute('data-ae-workspace-font-link', '1');
    head.appendChild(link);
  }
}
