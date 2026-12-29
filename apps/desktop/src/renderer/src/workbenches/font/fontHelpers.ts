import { buildFontArtifactSummary, DEFAULT_WATERFALL_SIZES } from '@antielement/shared';
import { isRecord, type ArtifactSummary } from '../sharedWorkbenchTypes';

export const WATERFALL_DEFAULT_SIZES = DEFAULT_WATERFALL_SIZES;

export type GlyphCategoryTab = 'upper' | 'lower' | 'digits-punct' | 'cjk';

export const LATIN_UPPER_CHARS: readonly string[] = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
export const LATIN_LOWER_CHARS: readonly string[] = Array.from('abcdefghijklmnopqrstuvwxyz');
export const DIGITS_PUNCT_CHARS: readonly string[] = Array.from(
  '0123456789!?.,:;-–—()[]{}/&@#%+=*"\'',
);
export const DEFAULT_CJK_PREVIEW_CHARS: readonly string[] = Array.from(
  '设计字形智造山水云风未来光影器物',
);

export type FontLicenseStatus = 'open-source' | 'commercial-risk' | 'unknown';

export interface FontLicenseAuditInfo {
  status: FontLicenseStatus;
  detectedLicense: string | null;
  copyright: string | null;
  skeletonLineage: string[];
}

export interface NormalizedFontStyle {
  id: string;
  styleName: string;
  weight: number;
  cssStyle: 'normal' | 'italic';
  woff2File?: string;
  ttfFile?: string;
  fileUrl?: string;
  dataUri?: string;
  glyphsFile?: string;
  licenseFile?: string;
  coveredChars: string[];
  totalGlyphCount?: number;
  forgeJobId?: string;
  revision?: string;
  skeletonFamily?: string;
  licenseStatus?: FontLicenseStatus;
  detectedLicense?: string | null;
  copyright?: string | null;
}

export interface NormalizedFontPayload {
  family: string;
  sampleText: string;
  waterfallSizes: number[];
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  styles: NormalizedFontStyle[];
  licenseAudit: FontLicenseAuditInfo;
  raw: Record<string, unknown>;
}

const DEFAULT_SPECIMEN_TEXT =
  'Sphinx of black quartz, judge my vow.\n0123456789 · 设计与字形的秩序感';

function parseLicenseStatus(raw: unknown): FontLicenseStatus {
  if (raw === 'open-source' || raw === 'commercial-risk' || raw === 'unknown') {
    return raw;
  }
  return 'open-source';
}

function parseWeight(raw: unknown, styleName: string): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 100 && raw <= 950) {
    return Math.round(raw);
  }
  if (typeof raw === 'string') {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 100 && parsed <= 950) {
      return parsed;
    }
  }
  const lower = styleName.toLowerCase();
  if (lower.includes('black') || lower.includes('heavy')) return 900;
  if (lower.includes('extrabold')) return 800;
  if (lower.includes('bold') && !lower.includes('semi')) return 700;
  if (lower.includes('semibold') || lower.includes('demi')) return 600;
  if (lower.includes('medium')) return 500;
  if (lower.includes('light')) return 300;
  if (lower.includes('thin')) return 100;
  return 400;
}

function normalizeCharList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const set = new Set<string>();
    for (const item of raw) {
      if (typeof item === 'string' && item.length > 0) {
        for (const ch of Array.from(item)) {
          if (ch.trim()) set.add(ch);
        }
      }
    }
    return [...set];
  }
  if (typeof raw === 'string' && raw.trim()) {
    return [...new Set(Array.from(raw).filter((ch) => Boolean(ch.trim())))];
  }
  return [];
}

export function normalizeFontPayload(
  rawPayload: Record<string, unknown> | null | undefined,
  fallbackTitle = 'Custom Sans',
): NormalizedFontPayload {
  const raw = isRecord(rawPayload) ? rawPayload : {};
  const family =
    (typeof raw.family === 'string' && raw.family.trim()) ||
    (typeof raw.familyName === 'string' && raw.familyName.trim()) ||
    fallbackTitle;

  const specimen = isRecord(raw.specimen) ? raw.specimen : {};
  const sampleText =
    (typeof specimen.sampleText === 'string' && specimen.sampleText.length > 0
      ? specimen.sampleText
      : typeof raw.sampleText === 'string' && raw.sampleText.length > 0
        ? raw.sampleText
        : DEFAULT_SPECIMEN_TEXT);

  const rawWaterfall = Array.isArray(specimen.waterfallSizes)
    ? specimen.waterfallSizes
    : Array.isArray(raw.waterfallSizes)
      ? raw.waterfallSizes
      : [...WATERFALL_DEFAULT_SIZES];
  const waterfallSizes = rawWaterfall
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 10 && n <= 160)
    .slice(0, 8);

  const fontSize =
    typeof specimen.fontSize === 'number' && Number.isFinite(specimen.fontSize)
      ? specimen.fontSize
      : 44;
  const lineHeight =
    typeof specimen.lineHeight === 'number' && Number.isFinite(specimen.lineHeight)
      ? specimen.lineHeight
      : typeof raw.lineHeight === 'number' && Number.isFinite(raw.lineHeight)
        ? raw.lineHeight
        : 1.25;
  const letterSpacing =
    typeof specimen.letterSpacing === 'number' && Number.isFinite(specimen.letterSpacing)
      ? specimen.letterSpacing
      : typeof raw.letterSpacing === 'number' && Number.isFinite(raw.letterSpacing)
        ? raw.letterSpacing
        : 0;

  const rawStyles = Array.isArray(raw.styles) ? raw.styles : [];
  const styles: NormalizedFontStyle[] = [];
  const lineageSet = new Set<string>();

  rawStyles.forEach((item, idx) => {
    if (!isRecord(item)) return;
    const styleName =
      (typeof item.styleName === 'string' && item.styleName.trim()) ||
      (typeof item.name === 'string' && item.name.trim()) ||
      'Regular';
    const weight = parseWeight(item.weight ?? item.weightClass, styleName);
    const cssStyle: 'normal' | 'italic' =
      item.cssStyle === 'italic' || item.style === 'italic' || /italic/i.test(styleName)
        ? 'italic'
        : 'normal';
    const id =
      (typeof item.id === 'string' && item.id.trim()) ||
      `${styleName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'style'}-${idx + 1}`;
    const coveredChars = normalizeCharList(item.coveredChars ?? item.chars);

    const forgeObj = isRecord(item.forge) ? item.forge : {};
    const skeletonFamily =
      (typeof item.skeletonFamily === 'string' && item.skeletonFamily.trim()) ||
      (typeof forgeObj.skeletonFamily === 'string' && forgeObj.skeletonFamily.trim()) ||
      undefined;
    if (skeletonFamily) {
      lineageSet.add(skeletonFamily);
    }
    if (Array.isArray(forgeObj.skeletonSources)) {
      for (const src of forgeObj.skeletonSources) {
        if (isRecord(src) && typeof src.fontFamily === 'string' && src.fontFamily.trim()) {
          lineageSet.add(src.fontFamily.trim());
        }
      }
    }

    const base64 =
      (typeof item.woff2Base64 === 'string' && item.woff2Base64.trim()) ||
      (typeof item.contentBase64 === 'string' && item.contentBase64.trim()) ||
      '';
    const dataUri =
      (typeof item.dataUri === 'string' && item.dataUri.trim()) ||
      (base64 ? `data:font/woff2;base64,${base64.replace(/^data:[^;]+;base64,/, '')}` : undefined);

    styles.push({
      id,
      styleName,
      weight,
      cssStyle,
      ...(typeof item.woff2File === 'string' && item.woff2File.trim()
        ? { woff2File: item.woff2File.trim() }
        : typeof item.file === 'string' && item.file.trim()
          ? { woff2File: item.file.trim() }
          : typeof item.sourceFile === 'string' && item.sourceFile.trim()
            ? { woff2File: item.sourceFile.trim() }
            : {}),
      ...(typeof item.ttfFile === 'string' && item.ttfFile.trim()
        ? { ttfFile: item.ttfFile.trim() }
        : {}),
      ...(typeof item.fileUrl === 'string' && item.fileUrl.trim()
        ? { fileUrl: item.fileUrl.trim() }
        : {}),
      ...(dataUri ? { dataUri } : {}),
      ...(typeof item.glyphsFile === 'string' ? { glyphsFile: item.glyphsFile } : {}),
      ...(typeof item.licenseFile === 'string' ? { licenseFile: item.licenseFile } : {}),
      coveredChars,
      ...(typeof item.totalGlyphCount === 'number' ? { totalGlyphCount: item.totalGlyphCount } : {}),
      ...(typeof item.forgeJobId === 'string'
        ? { forgeJobId: item.forgeJobId }
        : typeof forgeObj.jobId === 'string'
          ? { forgeJobId: forgeObj.jobId }
          : {}),
      ...(typeof item.revision === 'string' ? { revision: item.revision } : {}),
      ...(skeletonFamily ? { skeletonFamily } : {}),
      ...(item.licenseStatus || forgeObj.licenseStatus
        ? { licenseStatus: parseLicenseStatus(item.licenseStatus ?? forgeObj.licenseStatus) }
        : {}),
      ...(typeof item.detectedLicense === 'string' ? { detectedLicense: item.detectedLicense } : {}),
      ...(typeof item.copyright === 'string' ? { copyright: item.copyright } : {}),
    });
  });

  const rawAudit = isRecord(raw.licenseAudit) ? raw.licenseAudit : {};
  if (Array.isArray(raw.skeletonLineage)) {
    for (const s of raw.skeletonLineage) {
      if (typeof s === 'string' && s.trim()) lineageSet.add(s.trim());
    }
  }
  if (typeof rawAudit.fontFamily === 'string' && rawAudit.fontFamily.trim()) {
    lineageSet.add(rawAudit.fontFamily.trim());
  }

  const derivedStatus: FontLicenseStatus = styles.some((s) => s.licenseStatus === 'commercial-risk')
    ? 'commercial-risk'
    : rawAudit.status
      ? parseLicenseStatus(rawAudit.status)
      : styles.some((s) => s.licenseStatus === 'unknown')
        ? 'unknown'
        : 'open-source';

  const detectedLicense =
    (typeof rawAudit.detectedLicense === 'string' && rawAudit.detectedLicense.trim()) ||
    styles.find((s) => s.detectedLicense)?.detectedLicense ||
    (derivedStatus === 'open-source' ? 'SIL Open Font License 1.1 (OFL-Derived)' : null);

  const copyright =
    (typeof rawAudit.copyright === 'string' && rawAudit.copyright.trim()) ||
    styles.find((s) => s.copyright)?.copyright ||
    null;

  return {
    family,
    sampleText,
    waterfallSizes: waterfallSizes.length > 0 ? waterfallSizes : [...WATERFALL_DEFAULT_SIZES],
    fontSize,
    lineHeight,
    letterSpacing,
    styles,
    licenseAudit: {
      status: derivedStatus,
      detectedLicense,
      copyright,
      skeletonLineage: [...lineageSet],
    },
    raw,
  };
}

export function inferFontFormat(fileNameOrUrl: string): 'woff2' | 'woff' | 'truetype' | 'opentype' {
  const lower = fileNameOrUrl.toLowerCase();
  if (lower.includes('.woff2') || lower.startsWith('data:font/woff2')) return 'woff2';
  if (lower.includes('.woff') || lower.startsWith('data:font/woff')) return 'woff';
  if (lower.includes('.otf') || lower.startsWith('data:font/otf')) return 'opentype';
  return 'truetype';
}

export function resolveCandidateFontUrls(
  style: NormalizedFontStyle,
  projectId: string,
  artifactId: string,
  daemonBaseUrl?: string,
): string[] {
  if (style.dataUri) {
    return [style.dataUri];
  }
  const urls: string[] = [];
  if (style.fileUrl) {
    urls.push(style.fileUrl);
  }
  const rawFile = style.woff2File ?? style.ttfFile;
  if (rawFile && daemonBaseUrl) {
    const base = daemonBaseUrl.replace(/\/+$/, '');
    const encProj = encodeURIComponent(projectId);
    const encArt = encodeURIComponent(artifactId);
    const fileBase = rawFile.replace(/^files\//, '');
    const encFile = encodeURIComponent(fileBase);
    const revQs = style.revision ? `?v=${encodeURIComponent(style.revision)}` : '';
    urls.push(
      `${base}/api/projects/${encProj}/artifacts/${encArt}/files/${encFile}${revQs}`,
      `${base}/api/projects/${encProj}/artifacts/${encArt}/fonts/files/${encFile}${revQs}`,
    );
  }
  return [...new Set(urls)];
}

export function buildDynamicFontFaceCss(
  payload: NormalizedFontPayload,
  projectId: string,
  artifactId: string,
  daemonBaseUrl?: string,
  blobUrlsByStyleId?: Record<string, string>,
): { css: string; previewFamily: string } {
  const safeSlug = artifactId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const previewFamily = `__ae_wb_font_${safeSlug}`;
  const rules: string[] = [];

  for (const style of payload.styles) {
    const blobUrl = blobUrlsByStyleId?.[style.id];
    const urls = blobUrl
      ? [blobUrl]
      : resolveCandidateFontUrls(style, projectId, artifactId, daemonBaseUrl);
    if (urls.length === 0) continue;

    const formatHint = inferFontFormat(style.woff2File ?? style.ttfFile ?? style.fileUrl ?? urls[0]!);
    const srcParts = urls.map((u) => `url("${u.replace(/"/g, '\\"')}") format("${formatHint}")`);

    rules.push(
      [
        '@font-face {',
        `  font-family: "${previewFamily}";`,
        `  font-style: ${style.cssStyle};`,
        `  font-weight: ${style.weight};`,
        '  font-display: swap;',
        `  src: ${srcParts.join(', ')};`,
        '}',
      ].join('\n'),
    );
  }

  return {
    css: rules.join('\n\n'),
    previewFamily,
  };
}

export function isCjkOrCustomChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return cp > 0x00ff;
}

export function detectTabForGlyph(ch: string): GlyphCategoryTab {
  if (LATIN_UPPER_CHARS.includes(ch)) return 'upper';
  if (LATIN_LOWER_CHARS.includes(ch)) return 'lower';
  if (DIGITS_PUNCT_CHARS.includes(ch)) return 'digits-punct';
  return 'cjk';
}

export interface GlyphCoverageResult {
  chars: string[];
  coveredSet: Set<string>;
  coveredCount: number;
  totalCount: number;
}

export function computeGlyphCoverageStats(
  coveredChars: string[],
  tab: GlyphCategoryTab,
  customCjkQuery = '',
): GlyphCoverageResult {
  const coveredSet = new Set(coveredChars);

  if (tab === 'upper') {
    const coveredCount = LATIN_UPPER_CHARS.filter((c) => coveredSet.has(c)).length;
    return {
      chars: [...LATIN_UPPER_CHARS],
      coveredSet,
      coveredCount,
      totalCount: LATIN_UPPER_CHARS.length,
    };
  }
  if (tab === 'lower') {
    const coveredCount = LATIN_LOWER_CHARS.filter((c) => coveredSet.has(c)).length;
    return {
      chars: [...LATIN_LOWER_CHARS],
      coveredSet,
      coveredCount,
      totalCount: LATIN_LOWER_CHARS.length,
    };
  }
  if (tab === 'digits-punct') {
    const coveredCount = DIGITS_PUNCT_CHARS.filter((c) => coveredSet.has(c)).length;
    return {
      chars: [...DIGITS_PUNCT_CHARS],
      coveredSet,
      coveredCount,
      totalCount: DIGITS_PUNCT_CHARS.length,
    };
  }

  const coveredCjk = coveredChars.filter(isCjkOrCustomChar);
  const queryChars = Array.from(customCjkQuery.trim()).filter((c) => Boolean(c.trim()));
  const baseChars =
    coveredCjk.length > 0
      ? coveredCjk
      : [...DEFAULT_CJK_PREVIEW_CHARS];
  const combined = queryChars.length > 0
    ? [...new Set([...queryChars, ...coveredCjk.filter((c) => queryChars.includes(c))])]
    : [...new Set(baseChars)];

  return {
    chars: combined,
    coveredSet,
    coveredCount: coveredCjk.length,
    totalCount: combined.length,
  };
}

export function formatUnicodeHex(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function buildFontSummary(payload: NormalizedFontPayload): ArtifactSummary {
  return buildFontArtifactSummary({ ...payload, specimen: { sampleText: payload.sampleText } });
}

export function buildFontStarterPrompt(
  projectName: string,
  projectId: string,
  artifactId: string,
  family: string,
): string {
  return [
    `Use /custom-font to forge a custom SIL OFL typeface "${family}" in project "${projectName}" (projectId="${projectId}", artifactId="${artifactId}").`,
    'Use font_artifact_op for prepare and compile with the same projectId and artifactId, passing the returned jobId to compile.',
    'Compile A-Z, a-z, and digits/punctuation batches with clean optical alignment and open the font artifact in Studio for specimen & glyph inspection.',
  ].join('\n');
}
