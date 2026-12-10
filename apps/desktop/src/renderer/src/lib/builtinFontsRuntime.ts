import { useSyncExternalStore } from 'react';
import {
  BUILTIN_CURATED_FONTS,
  collectBuiltinFontStylesheetUrls,
  findReferencedBuiltinFonts,
  type BuiltinFontDefinition,
} from '@antielement/shared';
import googleSansLatinExtUrl from '../assets/fonts/google-sans-latin-ext.woff2?url';
import googleSansLatinUrl from '../assets/fonts/google-sans-latin.woff2?url';
import instrumentSerifLatinExtUrl from '../assets/fonts/instrument-serif-latin-ext.woff2?url';
import instrumentSerifLatinUrl from '../assets/fonts/instrument-serif-latin.woff2?url';
import interLatinExtUrl from '../assets/fonts/inter-latin-ext.woff2?url';
import interLatinUrl from '../assets/fonts/inter-latin.woff2?url';
import jetbrainsMonoLatinExtUrl from '../assets/fonts/jetbrains-mono-latin-ext.woff2?url';
import jetbrainsMonoLatinUrl from '../assets/fonts/jetbrains-mono-latin.woff2?url';
import playfairDisplayLatinExtUrl from '../assets/fonts/playfair-display-latin-ext.woff2?url';
import playfairDisplayLatinUrl from '../assets/fonts/playfair-display-latin.woff2?url';
import plusJakartaSansLatinExtUrl from '../assets/fonts/plus-jakarta-sans-latin-ext.woff2?url';
import plusJakartaSansLatinUrl from '../assets/fonts/plus-jakarta-sans-latin.woff2?url';
import spaceGroteskLatinExtUrl from '../assets/fonts/space-grotesk-latin-ext.woff2?url';
import spaceGroteskLatinUrl from '../assets/fonts/space-grotesk-latin.woff2?url';
import type { WorkspaceFontAssets } from './workspaceFonts';

const LATIN_EXT_RANGE =
  'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF';

const LATIN_RANGE =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

interface BundledFontFaceSpec {
  family: string;
  weight: string;
  style: string;
  latinExtUrl: string;
  latinUrl: string;
}

const BUNDLED_FONT_FACE_SPECS: readonly BundledFontFaceSpec[] = [
  {
    family: 'Google Sans',
    weight: '400 700',
    style: 'normal',
    latinExtUrl: googleSansLatinExtUrl,
    latinUrl: googleSansLatinUrl,
  },
  {
    family: 'Inter',
    weight: '100 900',
    style: 'normal',
    latinExtUrl: interLatinExtUrl,
    latinUrl: interLatinUrl,
  },
  {
    family: 'Plus Jakarta Sans',
    weight: '200 800',
    style: 'normal',
    latinExtUrl: plusJakartaSansLatinExtUrl,
    latinUrl: plusJakartaSansLatinUrl,
  },
  {
    family: 'Space Grotesk',
    weight: '300 700',
    style: 'normal',
    latinExtUrl: spaceGroteskLatinExtUrl,
    latinUrl: spaceGroteskLatinUrl,
  },
  {
    family: 'Playfair Display',
    weight: '400 900',
    style: 'normal',
    latinExtUrl: playfairDisplayLatinExtUrl,
    latinUrl: playfairDisplayLatinUrl,
  },
  {
    family: 'Instrument Serif',
    weight: '400',
    style: 'normal',
    latinExtUrl: instrumentSerifLatinExtUrl,
    latinUrl: instrumentSerifLatinUrl,
  },
  {
    family: 'JetBrains Mono',
    weight: '100 800',
    style: 'normal',
    latinExtUrl: jetbrainsMonoLatinExtUrl,
    latinUrl: jetbrainsMonoLatinUrl,
  },
];

function resolveAssetHref(assetUrl: string, baseUrl?: string): string {
  const base =
    baseUrl ?? (typeof window !== 'undefined' ? window.location.href : 'http://localhost/');
  try {
    return new URL(assetUrl, base).href;
  } catch {
    return assetUrl;
  }
}

function buildFacePairRules(
  spec: BundledFontFaceSpec,
  extHref: string,
  latinHref: string,
): string[] {
  const familyJson = JSON.stringify(spec.family);
  return [
    `@font-face { font-family: ${familyJson}; font-style: ${spec.style}; font-weight: ${spec.weight}; font-display: swap; src: url(${JSON.stringify(extHref)}) format('woff2'); unicode-range: ${LATIN_EXT_RANGE}; }`,
    `@font-face { font-family: ${familyJson}; font-style: ${spec.style}; font-weight: ${spec.weight}; font-display: swap; src: url(${JSON.stringify(latinHref)}) format('woff2'); unicode-range: ${LATIN_RANGE}; }`,
  ];
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000))));
  }
  return btoa(chunks.join(''));
}

async function fetchAsWoff2DataUri(href: string): Promise<string> {
  try {
    const res = await fetch(href);
    if (!res.ok) return href;
    const buf = await res.arrayBuffer();
    return `data:font/woff2;base64,${arrayBufferToBase64(buf)}`;
  } catch {
    return href;
  }
}

/**
 * Generates `@font-face` rules for all offline bundled English built-in fonts.
 * Browsers only fetch a WOFF2 file when a DOM element actually uses that family.
 */
export function buildBundledBuiltinFontFaceCss(baseUrl?: string): string {
  const rules: string[] = [];
  for (const spec of BUNDLED_FONT_FACE_SPECS) {
    rules.push(
      ...buildFacePairRules(
        spec,
        resolveAssetHref(spec.latinExtUrl, baseUrl),
        resolveAssetHref(spec.latinUrl, baseUrl),
      ),
    );
  }
  return rules.join('\n');
}

/**
 * Returns CDN stylesheet URLs for all online built-in Chinese fonts.
 */
export function getAllBuiltinCdnStylesheetUrls(): string[] {
  return collectBuiltinFontStylesheetUrls(BUILTIN_CURATED_FONTS);
}

/**
 * Scans HTML / CSS / font-family strings and returns CDN stylesheet URLs
 * for any referenced built-in online fonts.
 */
export function getBuiltinCdnStylesheetUrlsForSources(
  sources: ReadonlyArray<string | null | undefined>,
): string[] {
  const matched: BuiltinFontDefinition[] = [];
  const seenIds = new Set<string>();
  for (const src of sources) {
    if (!src) continue;
    for (const font of findReferencedBuiltinFonts(src)) {
      if (font.delivery !== 'cdn' || seenIds.has(font.id)) continue;
      seenIds.add(font.id);
      matched.push(font);
    }
  }
  return collectBuiltinFontStylesheetUrls(matched);
}

/**
 * Deduplicates and merges multiple stylesheet URL arrays while preserving order.
 */
export function mergeStylesheetUrls(
  ...lists: ReadonlyArray<readonly string[] | undefined>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const url of list) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

/**
 * Builds self-contained font assets for standalone HTML export:
 * - Embeds only the offline bundled EN fonts actually referenced in `html` as base64 data URIs.
 * - Includes CDN `<link>` stylesheet URLs for any referenced online ZH built-in fonts.
 */
export async function buildEmbeddedBuiltinFontAssetsForHtml(
  html: string,
  baseUrl?: string,
): Promise<WorkspaceFontAssets> {
  const referenced = findReferencedBuiltinFonts(html);
  const referencedLower = new Set(referenced.map((f) => f.family.toLowerCase()));
  const targetSpecs = BUNDLED_FONT_FACE_SPECS.filter((spec) =>
    referencedLower.has(spec.family.toLowerCase()),
  );

  const rules: string[] = [];
  for (const spec of targetSpecs) {
    const [extUri, latinUri] = await Promise.all([
      fetchAsWoff2DataUri(resolveAssetHref(spec.latinExtUrl, baseUrl)),
      fetchAsWoff2DataUri(resolveAssetHref(spec.latinUrl, baseUrl)),
    ]);
    rules.push(...buildFacePairRules(spec, extUri, latinUri));
  }

  return {
    fontFaceCss: rules.join('\n'),
    stylesheetUrls: collectBuiltinFontStylesheetUrls(referenced),
  };
}

/**
 * Idempotently syncs built-in `@font-face` rules and CDN stylesheet `<link>` tags into a Document head
 * using dedicated attributes so they never collide with workspace font tags.
 */
export function syncDocumentBuiltinFonts(
  doc: Document,
  options: { fontFaceCss: string; stylesheetUrls?: readonly string[] },
): void {
  const head = doc.head || doc.documentElement;
  if (!head) return;

  let styleEl = doc.querySelector<HTMLStyleElement>('style[data-ae-builtin-fonts="1"]');
  if (options.fontFaceCss.trim()) {
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-ae-builtin-fonts', '1');
      head.appendChild(styleEl);
    }
    if (styleEl.textContent !== options.fontFaceCss) {
      styleEl.textContent = options.fontFaceCss;
    }
  } else if (styleEl) {
    styleEl.remove();
  }

  const urls = options.stylesheetUrls ?? [];
  if (urls.length === 0) return;

  const existing = new Set(
    Array.from(doc.querySelectorAll<HTMLLinkElement>('link[data-ae-builtin-font-link="1"]'))
      .map((el) => el.getAttribute('href') || '')
      .filter(Boolean),
  );
  for (const url of urls) {
    if (existing.has(url)) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.setAttribute('data-ae-builtin-font-link', '1');
    head.appendChild(link);
  }
}

// Lazy activation store so Chinese CDN stylesheets load once the user opens any FontPicker.
let allBuiltinCdnActivated = false;
const cdnActivationListeners = new Set<() => void>();

export function activateAllBuiltinCdnFonts(): void {
  if (typeof document !== 'undefined') {
    syncDocumentBuiltinFonts(document, {
      fontFaceCss: buildBundledBuiltinFontFaceCss(),
      stylesheetUrls: getAllBuiltinCdnStylesheetUrls(),
    });
  }
  if (allBuiltinCdnActivated) return;
  allBuiltinCdnActivated = true;
  for (const listener of cdnActivationListeners) {
    listener();
  }
}

function subscribeCdnActivation(listener: () => void): () => void {
  cdnActivationListeners.add(listener);
  return () => {
    cdnActivationListeners.delete(listener);
  };
}

function getCdnActivationSnapshot(): boolean {
  return allBuiltinCdnActivated;
}

export function useBuiltinCdnFontsActivated(): boolean {
  return useSyncExternalStore(
    subscribeCdnActivation,
    getCdnActivationSnapshot,
    () => false,
  );
}
