import path from 'node:path';
import type {
  DesignSystemAssetGroupInput,
  DesignSystemColorToken,
  DesignSystemComponentPreviewInput,
  DesignSystemDocEntry,
  DesignSystemFileEntry,
  DesignSystemNavChild,
  DesignSystemNavItem,
  DesignSystemPackage,
  DesignSystemSimpleToken,
  DesignSystemTokens,
  DesignSystemTypeGroup,
  UpsertDesignSystemPackageInput,
} from '@antielement/shared';

interface RawDesignSystemJson {
  v?: number;
  layout?: string;
  title?: string;
  namespace?: string;
  tagline?: string;
  assetGroups?: Record<
    string,
    {
      name?: string;
      tile?: 'xs' | 's' | 'm' | 'l';
      order?: string[];
      files?: Record<
        string,
        {
          name?: string;
          blob?: string;
          size?: number;
          type?: string;
        }
      >;
    }
  >;
  docs?: {
    readme?: string;
  };
  lastChange?: {
    by?: string;
    at?: string;
    via?: string;
    note?: string;
  };
}

interface ParsedComponentEntry {
  name: string;
  group: string;
  subtitle?: string;
  height: number;
  previewPath: string;
  rawHtml: string;
  preparedHtml?: string;
  readme?: string;
  readmePath?: string;
}

interface ParsedAssetGroupEntry {
  key: string;
  name: string;
  tile: 'xs' | 's' | 'm' | 'l';
  readme?: string;
  readmePath?: string;
  items: Array<{
    name: string;
    path: string;
    dataUri: string;
    mimeType: string;
  }>;
}

export interface BuiltDesignSystemOutput {
  html: string;
  pkg: DesignSystemPackage;
  designMd: string;
  filesToWrite: Map<string, Buffer>;
  importedAssets: number;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.ts': 'text/typescript',
  '.html': 'text/html',
  '.htm': 'text/html',
};

function getMimeType(relPath: string): string {
  const ext = path.posix.extname(relPath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function classifyFileKind(relPath: string): DesignSystemFileEntry['kind'] {
  const ext = path.posix.extname(relPath).toLowerCase();
  if (ext === '.md') return 'markdown';
  if (ext === '.json') return 'json';
  if (ext === '.css') return 'css';
  if (ext === '.ts' || ext === '.tsx') return 'ts';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.svg') return 'svg';
  if (ext === '.woff' || ext === '.woff2' || ext === '.ttf' || ext === '.otf') return 'font';
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.gif' || ext === '.webp') {
    return 'image';
  }
  return 'other';
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'item';
}

function escapeHtmlAttr(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function escapeHtmlText(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeJsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function normalizePosix(p: string): string {
  return path.posix.normalize(p.replace(/\\/g, '/')).replace(/^(\.\/)+/, '');
}

function bufferToDataUri(buf: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buf.toString('base64')}`;
}

export function isClaudeDesignSystemBundle(files: Map<string, Buffer>): boolean {
  if (files.has('design-system.json')) {
    return true;
  }
  if (files.has('tokens.json')) {
    for (const key of files.keys()) {
      if (/^components\/[^/]+\/preview\.html$/i.test(key)) {
        return true;
      }
    }
  }
  return false;
}

export function parseDsCardHeader(html: string): {
  group?: string;
  height?: number;
  subtitle?: string;
} {
  const head = html.slice(0, 800);
  const match = head.match(/<!--\s*@dsCard\b([\s\S]*?)-->/i);
  if (!match?.[1]) {
    return {};
  }
  const body = match[1];
  const decodeAttr = (v: string) =>
    v
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');

  const groupMatch = body.match(/\bgroup=(?:"([^"]*)"|'([^']*)'|([^\s]+))/i);
  const subtitleMatch = body.match(/\bsubtitle=(?:"([^"]*)"|'([^']*)'|([^\s]+))/i);
  const heightMatch = body.match(/\bheight=(\d+)/i);

  return {
    group: groupMatch ? decodeAttr(groupMatch[1] ?? groupMatch[2] ?? groupMatch[3] ?? '') : undefined,
    subtitle: subtitleMatch
      ? decodeAttr(subtitleMatch[1] ?? subtitleMatch[2] ?? subtitleMatch[3] ?? '')
      : undefined,
    height: heightMatch?.[1] ? Number(heightMatch[1]) : undefined,
  };
}

function escapeCssIdentDots(name: string): string {
  return name.replace(/\./g, '\\.');
}

function pickSystemColors(tokens: DesignSystemTokens | undefined): {
  pageBg: string;
  surfaceBg: string;
  sectionBg: string;
  text: string;
  muted: string;
  subtle: string;
  border: string;
  primary: string;
  primarySoft: string;
  fontSans: string;
  fontMono: string;
} {
  const colors = tokens?.color?.tokens ?? [];
  const findColor = (patterns: RegExp[], fallback: string): string => {
    for (const pat of patterns) {
      const hit = colors.find((c) => pat.test(c.name) && !/dark/i.test(c.name));
      if (hit?.value) return hit.value;
    }
    return fallback;
  };

  return {
    pageBg: findColor([/bg-page$/i, /^bg$/i, /surface$/i], '#f6f7f9'),
    surfaceBg: findColor([/bg-surface$/i, /^surface$/i, /elevated/i], '#ffffff'),
    sectionBg: findColor([/bg-section$/i, /bg-inset$/i, /surface-elevated/i], '#f1f3f5'),
    text: findColor([/color-text$/i, /^ink$/i, /^fg$/i, /foreground$/i], '#111318'),
    muted: findColor([/text-muted$/i, /^muted$/i], '#5c6268'),
    subtle: findColor([/text-subtle$/i, /^subtle$/i], '#848b93'),
    border: findColor([/color-border$/i, /^border$/i], 'rgba(17, 19, 24, 0.1)'),
    primary: findColor([/color-primary$/i, /^accent$/i, /^primary$/i], '#1a73e8'),
    primarySoft: findColor([/primary-muted$/i, /accent-soft$/i], 'rgba(26, 115, 232, 0.1)'),
    fontSans:
      tokens?.type?.families?.sans ??
      '"Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontMono:
      tokens?.type?.families?.mono ??
      '"SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
  };
}

export function synthesizeTokensCss(
  tokens: DesignSystemTokens | undefined,
  files: Map<string, Buffer>,
): string {
  const lines: string[] = [];

  for (const font of tokens?.type?.fonts ?? []) {
    if (!font.file) continue;
    const normPath = normalizePosix(font.file);
    const buf =
      files.get(normPath) ??
      Array.from(files.entries()).find(([k]) => k.toLowerCase() === normPath.toLowerCase())?.[1];
    if (!buf) continue;
    const mime = getMimeType(normPath);
    const format = normPath.endsWith('.woff2')
      ? 'woff2'
      : normPath.endsWith('.woff')
        ? 'woff'
        : normPath.endsWith('.ttf')
          ? 'truetype'
          : 'opentype';
    lines.push(`@font-face {`);
    lines.push(`  font-family: ${JSON.stringify(font.family)};`);
    lines.push(`  src: url('${bufferToDataUri(buf, mime)}') format('${format}');`);
    if (font.weight) lines.push(`  font-weight: ${font.weight};`);
    if (font.style) lines.push(`  font-style: ${font.style};`);
    if (font.unicodeRange) lines.push(`  unicode-range: ${font.unicodeRange};`);
    lines.push(`  font-display: swap;`);
    lines.push(`}`);
  }

  const rootVars: string[] = [];
  for (const c of tokens?.color?.tokens ?? []) {
    rootVars.push(`  --${escapeCssIdentDots(c.name)}: ${c.value};`);
  }
  if (tokens?.type?.families) {
    for (const [key, val] of Object.entries(tokens.type.families)) {
      rootVars.push(`  --font-${escapeCssIdentDots(key)}: ${val};`);
    }
  }
  const simpleCats = [
    tokens?.spacing,
    tokens?.radius,
    tokens?.shadow,
    tokens?.squircle,
    tokens?.layout,
    tokens?.motion,
  ];
  for (const cat of simpleCats) {
    for (const t of cat?.tokens ?? []) {
      rootVars.push(`  --${escapeCssIdentDots(t.name)}: ${t.value};`);
    }
  }

  if (rootVars.length > 0) {
    lines.push(`:root {\n${rootVars.join('\n')}\n}`);
  }

  const palette = pickSystemColors(tokens);
  lines.push(
    `html, body { margin: 0; font-family: ${palette.fontSans}; color: ${palette.text}; background: ${palette.surfaceBg}; -webkit-font-smoothing: antialiased; }`,
  );

  for (const group of tokens?.type?.groups ?? []) {
    const familyVar = group.family ? `var(--font-${group.family}, ${palette.fontSans})` : palette.fontSans;
    for (const style of group.styles ?? []) {
      if (!/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(style.name)) continue;
      const decls: string[] = [
        `font-family: ${familyVar};`,
        `font-size: ${String(style.fontSize)};`,
      ];
      if (style.lineHeight !== undefined) decls.push(`line-height: ${String(style.lineHeight)};`);
      if (style.fontWeight !== undefined) decls.push(`font-weight: ${String(style.fontWeight)};`);
      if (style.letterSpacing !== undefined) decls.push(`letter-spacing: ${String(style.letterSpacing)};`);
      lines.push(`.${style.name} { ${decls.join(' ')} }`);
    }
  }

  return lines.join('\n');
}

function resolveFileRefToDataUri(
  basePath: string,
  rawRef: string,
  blobMap: Map<string, string>,
  files: Map<string, Buffer>,
): string | null {
  const withoutHash = rawRef.split('#')[0] ?? '';
  const cleaned = (withoutHash.split('?')[0] ?? '').trim();
  if (!cleaned || /^(https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(cleaned)) {
    return null;
  }
  const normalizedBlob = cleaned.replace(/^\//, '');
  if (blobMap.has(cleaned)) return blobMap.get(cleaned)!;
  if (blobMap.has(`/${normalizedBlob}`)) return blobMap.get(`/${normalizedBlob}`)!;
  if (blobMap.has(normalizedBlob)) return blobMap.get(normalizedBlob)!;

  const baseDir = path.posix.dirname(basePath);
  const candidate = normalizePosix(
    cleaned.startsWith('/') ? cleaned.slice(1) : baseDir === '.' ? cleaned : `${baseDir}/${cleaned}`,
  );
  const direct = normalizePosix(cleaned.replace(/^\//, ''));
  const target = files.has(candidate) ? candidate : files.has(direct) ? direct : null;
  if (!target) {
    return null;
  }
  return bufferToDataUri(files.get(target)!, getMimeType(target));
}

function preparePreviewHtml(
  rawHtml: string,
  basePath: string,
  tokensCss: string,
  bundleCss: string,
  blobMap: Map<string, string>,
  files: Map<string, Buffer>,
): string {
  let html = rawHtml;

  // Replace /_blob/<hash> or relative asset refs in src / poster / href / url(...)
  html = html.replace(/\b(src|poster)=["']([^"']+)["']/gi, (full, attr, ref) => {
    const uri = resolveFileRefToDataUri(basePath, String(ref), blobMap, files);
    return uri ? `${attr}="${uri}"` : full;
  });

  html = html.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, ref) => {
    const uri = resolveFileRefToDataUri(basePath, String(ref), blobMap, files);
    return uri ? `url(${quote || '"'}${uri}${quote || '"'})` : full;
  });

  const injectedStyles = [
    tokensCss ? `<style data-ae-ds-tokens="1">\n${tokensCss}\n</style>` : '',
    bundleCss ? `<style data-ae-ds-bundle="1">\n${bundleCss}\n</style>` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const liveVarScript = `<script data-ae-ds-live="1">window.addEventListener('message',function(e){var d=e&&e.data;if(d&&d.type==='__ae_ds_set_var'&&d.cssVar){document.documentElement.style.setProperty(d.cssVar,String(d.value||''));}});<\/script>`;

  if (injectedStyles) {
    if (/<head\b[^>]*>/i.test(html)) {
      html = html.replace(/<head\b([^>]*)>/i, `<head$1>\n${injectedStyles}`);
    } else if (/<html\b[^>]*>/i.test(html)) {
      html = html.replace(/<html\b([^>]*)>/i, `<html$1>\n<head>\n${injectedStyles}\n</head>`);
    } else {
      html = `${injectedStyles}\n${html}`;
    }
  }

  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${liveVarScript}\n</body>`);
  }
  return `${html}\n${liveVarScript}`;
}

function categorizeColorToken(token: DesignSystemColorToken): string {
  const n = token.name.toLowerCase();
  if (/dark/.test(n)) return 'Dark Variant Tokens';
  if (/chart/.test(n)) return 'Data Visualization';
  if (/destructive|error|warning|success/.test(n)) return 'Semantic Status';
  if (/primary|accent|focus|tool|selection|calendar/.test(n)) return 'Brand, Accent & Focus';
  if (/border|divider/.test(n)) return 'Borders & Dividers';
  if (/bg|surface|scrim|stop/.test(n)) return 'Surfaces & Backgrounds';
  if (/text|ink|fg/.test(n)) return 'Typography & Ink';
  return 'Other Tokens';
}

function extractContrastBadge(usage?: string): { text: string; warn: boolean } | null {
  if (!usage) return null;
  const ratio = usage.match(/(\d+(?:\.\d+)?(?:\s*[–-]\s*\d+(?:\.\d+)?)?:1)/);
  const warn = /⚠|低于|below/i.test(usage);
  if (!ratio && !warn) return null;
  return {
    text: ratio ? ratio[1]! : 'Low contrast',
    warn,
  };
}

function parseNumericSize(val: unknown): number | null {
  const trimmed = String(val ?? '').trim();
  if (/^[\d.]+px$/i.test(trimmed)) return parseFloat(trimmed);
  if (/^[\d.]+rem$/i.test(trimmed)) return parseFloat(trimmed) * 16;
  if (/^[\d.]+$/.test(trimmed)) return parseFloat(trimmed);
  return null;
}

function cleanUsageSnippet(usage?: string): string {
  if (!usage) return '';
  return usage.replace(/`([^`]+)`/g, '$1').trim();
}

function extractPrimaryFontLabel(familyCss: string): string {
  const first = (familyCss.split(',')[0] ?? '').trim();
  return first.replace(/^['"]+|['"]+$/g, '') || 'System UI';
}

function splitNumericUnit(val: string | number): { num: string; unit: string } | null {
  const raw = String(val ?? '').trim();
  const match = raw.match(/^(-?\d+(?:\.\d+)?)\s*(px|rem|em|%|ms|s)?$/i);
  if (!match?.[1]) return null;
  return {
    num: match[1],
    unit: match[2] ?? '',
  };
}

function formatNumericSizePill(val: string | number): string {
  const parsed = splitNumericUnit(val);
  if (!parsed) return String(val ?? '');
  return parsed.num;
}

function buildDesignMdFromSystem(
  title: string,
  tokens: DesignSystemTokens | undefined,
  rootReadme: string,
  componentNames: string[],
  assetGroupSummary: Array<{ name: string; count: number }>,
): string {
  const palette = pickSystemColors(tokens);
  const colorSummary: Record<string, string> = {};
  for (const c of (tokens?.color?.tokens ?? []).slice(0, 16)) {
    colorSummary[c.name] = c.value;
  }

  const frontMatterLines = [
    '---',
    'schemaVersion: 2',
    `name: ${JSON.stringify(title)}`,
    'packageDir: "design-system"',
    'tokens:',
    '  colors:',
    `    surface: ${JSON.stringify(palette.surfaceBg)}`,
    `    background: ${JSON.stringify(palette.pageBg)}`,
    `    ink: ${JSON.stringify(palette.text)}`,
    `    muted: ${JSON.stringify(palette.muted)}`,
    `    accent: ${JSON.stringify(palette.primary)}`,
    `    border: ${JSON.stringify(palette.border)}`,
    ...Object.entries(colorSummary)
      .filter(([k]) => !['surface', 'background', 'ink', 'muted', 'accent', 'border'].includes(k))
      .slice(0, 10)
      .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`),
    '  typography:',
    `    sans: ${JSON.stringify(palette.fontSans)}`,
    `    mono: ${JSON.stringify(palette.fontMono)}`,
    ...(tokens?.spacing?.tokens?.length
      ? [`  spacingCount: ${tokens.spacing.tokens.length}`]
      : []),
    ...(tokens?.radius?.tokens?.length
      ? [`  radiusCount: ${tokens.radius.tokens.length}`]
      : []),
    ...(tokens?.shadow?.tokens?.length
      ? [`  shadowCount: ${tokens.shadow.tokens.length}`]
      : []),
    ...(componentNames.length > 0 ? [`  components: ${JSON.stringify(componentNames)}`] : []),
    ...(assetGroupSummary.length > 0
      ? [
          '  assets:',
          ...assetGroupSummary.map((g) => `    ${JSON.stringify(g.name)}: ${g.count}`),
        ]
      : []),
    '---',
  ];

  const body = rootReadme.trim()
    ? rootReadme.trim()
    : `# ${title} Design System\n\nStructured Design System v2 managed under \`design-system/\`.`;

  return `${frontMatterLines.join('\n')}\n\n${body}\n`;
}

function buildVisualCanvasHtml(options: {
  title: string;
  tagline?: string;
  source: 'claude-design' | 'antielement';
  tokens?: DesignSystemTokens;
  tokensCss: string;
  coverPreviewHtml?: string;
  coverHeight: number;
  components: ParsedComponentEntry[];
  assetGroups: ParsedAssetGroupEntry[];
  lastChange?: RawDesignSystemJson['lastChange'];
}): { html: string; nav: DesignSystemNavItem[]; frameCount: number } {
  const {
    title,
    tagline,
    tokens,
    tokensCss,
    coverPreviewHtml,
    coverHeight,
    components,
    assetGroups,
    lastChange,
  } = options;
  const palette = pickSystemColors(tokens);

  const frames: string[] = [];
  const nav: DesignSystemNavItem[] = [];

  const totalAssets = assetGroups.reduce((sum, g) => sum + g.items.length, 0);
  const totalColors = tokens?.color?.tokens?.length ?? 0;
  const totalTypeStyles = (tokens?.type?.groups ?? []).reduce(
    (sum, g) => sum + (g.styles?.length ?? 0),
    0,
  );

  // --- Row 1: Cover + Colors + Typography ---
  const coverFrameId = 'ds-overview';
  if (coverPreviewHtml) {
    frames.push(`
    <section
      data-ae-frame="${coverFrameId}"
      data-title="Overview"
      data-note="${escapeHtmlAttr(`${title} · ${components.length} components · ${totalColors} color tokens`)}"
      data-width="1040"
      data-height="${coverHeight + 88}"
      data-ae-row="1"
    >
      <div class="ds-board ds-cover-board" data-dc-id="ds-cover">
        <div class="ds-cover-iframe-wrap">
          <iframe
            class="ds-card-frame"
            sandbox="allow-scripts"
            title="${escapeHtmlAttr(title)} Cover"
            srcdoc="${escapeHtmlAttr(coverPreviewHtml)}"
            style="width:100%;height:${coverHeight}px;border:0;display:block;border-radius:12px;"
          ></iframe>
        </div>
        <div class="ds-cover-meta-bar">
          <div class="ds-chip-row">
            <span class="ds-meta-chip">${totalColors} Colors</span>
            <span class="ds-meta-chip">${totalTypeStyles} Type Styles</span>
            <span class="ds-meta-chip">${components.length} Components</span>
            ${totalAssets > 0 ? `<span class="ds-meta-chip">${totalAssets} Assets</span>` : ''}
          </div>
          ${
            lastChange?.via || lastChange?.at
              ? `<span class="ds-meta-muted">${escapeHtmlText(
                  [lastChange.via, lastChange.at?.slice(0, 10)].filter(Boolean).join(' · '),
                )}</span>`
              : ''
          }
        </div>
      </div>
    </section>`);
  } else {
    const sampleSwatches = (tokens?.color?.tokens ?? []).slice(0, 6);
    frames.push(`
    <section
      data-ae-frame="${coverFrameId}"
      data-title="Overview"
      data-note="${escapeHtmlAttr(`${title} · Visual Token & Component System`)}"
      data-width="1040"
      data-height="360"
      data-ae-row="1"
    >
      <div class="ds-board ds-generated-cover" data-dc-id="ds-cover">
        <div class="ds-cover-left">
          <div class="ds-eyebrow">DESIGN SYSTEM V2</div>
          <h1 class="ds-cover-title">${escapeHtmlText(title)}</h1>
          <p class="ds-cover-tagline">${escapeHtmlText(
            tagline || 'Tokens, visual grammar, component primitives, and production assets.',
          )}</p>
          <div class="ds-chip-row" style="margin-top:20px;">
            <span class="ds-meta-chip">${totalColors} Colors</span>
            <span class="ds-meta-chip">${totalTypeStyles} Type Styles</span>
            <span class="ds-meta-chip">${components.length} Components</span>
            ${totalAssets > 0 ? `<span class="ds-meta-chip">${totalAssets} Assets</span>` : ''}
          </div>
        </div>
        <div class="ds-cover-art">
          <div class="ds-cover-slab" style="background:${escapeHtmlAttr(palette.primary)};"></div>
          <div class="ds-cover-mini-grid">
            ${sampleSwatches
              .map(
                (s) =>
                  `<div class="ds-cover-swatch" title="${escapeHtmlAttr(s.name)}" style="background:${escapeHtmlAttr(s.value)};"></div>`,
              )
              .join('')}
          </div>
        </div>
      </div>
    </section>`);
  }
  nav.push({
    id: 'overview',
    label: 'Overview',
    icon: 'heroicons:book-open',
    frameId: coverFrameId,
  });

  // Colors frame
  const colorTokens = tokens?.color?.tokens ?? [];
  if (colorTokens.length > 0) {
    const grouped = new Map<string, DesignSystemColorToken[]>();
    for (const tok of colorTokens) {
      const cat = categorizeColorToken(tok);
      const list = grouped.get(cat) ?? [];
      list.push(tok);
      grouped.set(cat, list);
    }
    const colorGroupsHtml = Array.from(grouped.entries())
      .map(([groupName, items]) => {
        const cards = items
          .map((c) => {
            const contrast = extractContrastBadge(c.usage);
            return `
            <div class="ds-color-card">
              <div
                class="ds-color-swatch"
                role="button"
                tabindex="0"
                title="Edit ${escapeHtmlAttr(c.name)}"
                data-ds-token-edit="color"
                data-token-name="${escapeHtmlAttr(c.name)}"
                data-token-value="${escapeHtmlAttr(c.value)}"
                style="background:${escapeHtmlAttr(c.value)};"
              ></div>
              <div class="ds-color-info">
                <div class="ds-color-head">
                  <code class="ds-token-name">--${escapeHtmlText(c.name)}</code>
                  ${
                    contrast
                      ? `<span class="ds-contrast-badge ${contrast.warn ? 'warn' : ''}">${escapeHtmlText(contrast.text)}</span>`
                      : ''
                  }
                </div>
                <button
                  type="button"
                  class="ds-pill ds-color-pill"
                  data-ds-token-edit="color"
                  data-token-name="${escapeHtmlAttr(c.name)}"
                  data-token-value="${escapeHtmlAttr(c.value)}"
                >
                  <span class="ds-pill-dot" style="background:${escapeHtmlAttr(c.value)};"></span>
                  <span class="ds-pill-label">${escapeHtmlText(c.value)}</span>
                </button>
                ${
                  c.usage
                    ? `<div class="ds-token-usage">${escapeHtmlText(cleanUsageSnippet(c.usage))}</div>`
                    : ''
                }
              </div>
            </div>`;
          })
          .join('');
        return `
        <div class="ds-section-block">
          <div class="ds-section-heading">${escapeHtmlText(groupName)} <span>${items.length}</span></div>
          <div class="ds-color-grid">${cards}</div>
        </div>`;
      })
      .join('');

    const estHeight = Math.min(2600, Math.max(640, 180 + Math.ceil(colorTokens.length / 4) * 140 + grouped.size * 48));
    frames.push(`
    <section
      data-ae-frame="ds-colors"
      data-title="Colors"
      data-note="${totalColors} semantic tokens"
      data-width="1240"
      data-height="${estHeight}"
      data-ae-row="1"
    >
      <div class="ds-board ds-pad" data-dc-id="ds-colors">
        <div class="ds-board-header">
          <div>
            <div class="ds-board-kicker">FOUNDATIONS · COLOR</div>
            <h2 class="ds-board-title">Color Palette &amp; Semantic Tokens</h2>
          </div>
          <span class="ds-meta-chip">${totalColors} tokens</span>
        </div>
        ${colorGroupsHtml}
      </div>
    </section>`);
    nav.push({
      id: 'colors',
      label: 'Colors',
      icon: 'heroicons:swatch',
      frameId: 'ds-colors',
      badge: totalColors,
    });
  }

  // Typography frame
  const typeGroups = tokens?.type?.groups ?? [];
  const typeFamilies = tokens?.type?.families ?? {};
  if (typeGroups.length > 0 || Object.keys(typeFamilies).length > 0) {
    const familyCards = Object.entries(typeFamilies)
      .map(
        ([key, val]) => `
        <div class="ds-family-pill">
          <span class="ds-family-key">--font-${escapeHtmlText(key)}</span>
          <span class="ds-family-val">${escapeHtmlText(val)}</span>
        </div>`,
      )
      .join('');

    const groupsHtml = typeGroups
      .map((grp: DesignSystemTypeGroup) => {
        const famKey = grp.family || 'sans';
        const famCss = grp.family ? typeFamilies[grp.family] ?? palette.fontSans : palette.fontSans;
        const famLabel = extractPrimaryFontLabel(famCss);
        const famRef = grp.family ? `var(--font-${grp.family}, ${palette.fontSans})` : palette.fontSans;
        const rows = grp.styles
          .map((st) => {
            const sampleText = st.sample || `${st.name} — The quick brown fox jumps`;
            const metaLine = [
              String(st.fontSize),
              st.lineHeight !== undefined ? `LH ${st.lineHeight}` : '',
              st.fontWeight !== undefined ? `W${st.fontWeight}` : '',
              st.letterSpacing !== undefined ? `LS ${st.letterSpacing}` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            const styleKey = `${grp.name}::${st.name}`;
            const sizeShort = formatNumericSizePill(st.fontSize);
            return `
            <div class="ds-type-row">
              <div class="ds-type-meta-col">
                <code class="ds-token-name">${escapeHtmlText(st.name)}</code>
                <div class="ds-token-val" data-ds-type-meta="${escapeHtmlAttr(styleKey)}">${escapeHtmlText(metaLine)}</div>
                ${
                  st.usage
                    ? `<div class="ds-token-usage">${escapeHtmlText(cleanUsageSnippet(st.usage))}</div>`
                    : ''
                }
              </div>
              <div class="ds-type-specimen-col">
                <div
                  class="ds-type-specimen"
                  data-ds-type-specimen="${escapeHtmlAttr(styleKey)}"
                  style="font-family:${escapeHtmlAttr(famRef)};font-size:${escapeHtmlAttr(st.fontSize)};${
                    st.lineHeight !== undefined ? `line-height:${escapeHtmlAttr(st.lineHeight)};` : ''
                  }${st.fontWeight !== undefined ? `font-weight:${escapeHtmlAttr(st.fontWeight)};` : ''}${
                    st.letterSpacing !== undefined ? `letter-spacing:${escapeHtmlAttr(st.letterSpacing)};` : ''
                  }"
                >${escapeHtmlText(sampleText)}</div>
                <button
                  type="button"
                  class="ds-pill ds-type-pill"
                  data-ds-token-edit="type"
                  data-group-name="${escapeHtmlAttr(grp.name)}"
                  data-style-name="${escapeHtmlAttr(st.name)}"
                  data-family-key="${escapeHtmlAttr(famKey)}"
                  data-family-label="${escapeHtmlAttr(famLabel)}"
                  data-font-size="${escapeHtmlAttr(st.fontSize)}"
                  data-line-height="${escapeHtmlAttr(st.lineHeight ?? '')}"
                  data-font-weight="${escapeHtmlAttr(st.fontWeight ?? '400')}"
                  data-letter-spacing="${escapeHtmlAttr(st.letterSpacing ?? '0em')}"
                >${escapeHtmlText(`${famLabel} · ${sizeShort}`)}</button>
              </div>
            </div>`;
          })
          .join('');
        return `
        <div class="ds-section-block">
          <div class="ds-section-heading">${escapeHtmlText(grp.name)} <span>${grp.styles.length}</span></div>
          ${grp.note ? `<p class="ds-section-note">${escapeHtmlText(cleanUsageSnippet(grp.note))}</p>` : ''}
          <div class="ds-type-list">${rows}</div>
        </div>`;
      })
      .join('');

    const estHeight = Math.min(2400, Math.max(620, 220 + totalTypeStyles * 76 + typeGroups.length * 64));
    frames.push(`
    <section
      data-ae-frame="ds-typography"
      data-title="Typography"
      data-note="${totalTypeStyles} type styles across ${typeGroups.length} groups"
      data-width="1240"
      data-height="${estHeight}"
      data-ae-row="1"
    >
      <div class="ds-board ds-pad" data-dc-id="ds-typography">
        <div class="ds-board-header">
          <div>
            <div class="ds-board-kicker">FOUNDATIONS · TYPOGRAPHY</div>
            <h2 class="ds-board-title">Font Families &amp; Type Scale</h2>
          </div>
          <span class="ds-meta-chip">${totalTypeStyles} styles</span>
        </div>
        ${familyCards ? `<div class="ds-family-row">${familyCards}</div>` : ''}
        ${groupsHtml}
      </div>
    </section>`);
    nav.push({
      id: 'typography',
      label: 'Typography',
      icon: 'lucide:type',
      frameId: 'ds-typography',
      badge: totalTypeStyles,
    });
  }

  // --- Row 2: Spacing, Corner radius, Shadows, Squircle, Layout, Motion ---
  const addSimpleScaleFrame = (
    id: string,
    label: string,
    icon: string,
    category: { note?: string; tokens: DesignSystemSimpleToken[] } | undefined,
    renderFn: (items: DesignSystemSimpleToken[]) => string,
    width: number,
    height: number,
  ) => {
    if (!category || !category.tokens?.length) return;
    frames.push(`
    <section
      data-ae-frame="${id}"
      data-title="${escapeHtmlAttr(label)}"
      data-note="${category.tokens.length} tokens"
      data-width="${width}"
      data-height="${height}"
      data-ae-row="2"
    >
      <div class="ds-board ds-pad" data-dc-id="${id}">
        <div class="ds-board-header">
          <div>
            <div class="ds-board-kicker">FOUNDATIONS · ${escapeHtmlText(label.toUpperCase())}</div>
            <h2 class="ds-board-title">${escapeHtmlText(label)}</h2>
          </div>
          <span class="ds-meta-chip">${category.tokens.length} tokens</span>
        </div>
        ${
          category.note
            ? `<p class="ds-section-note" style="margin-bottom:20px;">${escapeHtmlText(cleanUsageSnippet(category.note))}</p>`
            : ''
        }
        ${renderFn(category.tokens)}
      </div>
    </section>`);
    nav.push({
      id: id.replace(/^ds-/, ''),
      label,
      icon,
      frameId: id,
      badge: category.tokens.length,
    });
  };

  const renderNumericPill = (
    category: 'spacing' | 'radius' | 'layout' | 'squircle' | 'motion',
    token: DesignSystemSimpleToken,
  ): string => {
    const parsed = splitNumericUnit(token.value);
    if (!parsed) {
      return `<div class="ds-token-val">${escapeHtmlText(token.value)}</div>`;
    }
    return `
      <label class="ds-px-pill" data-ds-px-wrap="${escapeHtmlAttr(token.name)}">
        <input
          type="text"
          inputmode="decimal"
          class="ds-px-input"
          value="${escapeHtmlAttr(parsed.num)}"
          aria-label="${escapeHtmlAttr(token.name)}"
          data-ds-token-edit="simple"
          data-token-category="${escapeHtmlAttr(category)}"
          data-token-name="${escapeHtmlAttr(token.name)}"
          data-token-unit="${escapeHtmlAttr(parsed.unit)}"
        />
        ${parsed.unit ? `<span class="ds-px-unit">${escapeHtmlText(parsed.unit)}</span>` : ''}
      </label>`;
  };

  addSimpleScaleFrame(
    'ds-spacing',
    'Spacing',
    'lucide:move-horizontal',
    tokens?.spacing,
    (items) => {
      const rows = items
        .map((t) => {
          const px = parseNumericSize(t.value) ?? 16;
          const barW = Math.max(4, Math.min(240, px * 3));
          return `
          <div class="ds-scale-row">
            <div class="ds-scale-label">
              <code class="ds-token-name">--${escapeHtmlText(t.name)}</code>
              ${renderNumericPill('spacing', t)}
            </div>
            <div class="ds-scale-visual">
              <div class="ds-spacing-bar" data-ds-spacing-bar="${escapeHtmlAttr(t.name)}" style="width:${barW}px;"></div>
            </div>
            <div class="ds-scale-usage">${escapeHtmlText(cleanUsageSnippet(t.usage))}</div>
          </div>`;
        })
        .join('');
      return `<div class="ds-scale-list">${rows}</div>`;
    },
    960,
    Math.max(480, 200 + (tokens?.spacing?.tokens?.length ?? 0) * 52),
  );

  addSimpleScaleFrame(
    'ds-radius',
    'Corner radius',
    'lucide:square-round-corner',
    tokens?.radius,
    (items) => {
      const cards = items
        .map((t) => {
          const isSquircle = /track|control|inset/i.test(t.name) || /superellipse/i.test(t.usage ?? '');
          return `
          <div class="ds-token-card">
            <div class="ds-radius-demo-wrap">
              <div
                class="ds-radius-box"
                data-ds-radius-box="${escapeHtmlAttr(t.name)}"
                style="border-radius:${escapeHtmlAttr(t.value)};${isSquircle ? 'corner-shape:superellipse(1.5);' : ''}"
              ></div>
            </div>
            <code class="ds-token-name">--${escapeHtmlText(t.name)}</code>
            ${renderNumericPill('radius', t)}
            ${t.usage ? `<div class="ds-token-usage">${escapeHtmlText(cleanUsageSnippet(t.usage))}</div>` : ''}
          </div>`;
        })
        .join('');
      return `<div class="ds-card-grid-3">${cards}</div>`;
    },
    980,
    Math.max(460, 220 + Math.ceil((tokens?.radius?.tokens?.length ?? 0) / 3) * 195),
  );

  addSimpleScaleFrame(
    'ds-shadows',
    'Shadows',
    'heroicons:square-2-stack',
    tokens?.shadow,
    (items) => {
      const cards = items
        .map(
          (t) => `
          <div class="ds-shadow-item">
            <div class="ds-shadow-stage">
              <div class="ds-shadow-box" style="box-shadow:${escapeHtmlAttr(t.value)};"></div>
            </div>
            <code class="ds-token-name">--${escapeHtmlText(t.name)}</code>
            <div class="ds-token-val ds-mono-wrap">${escapeHtmlText(t.value)}</div>
            ${t.usage ? `<div class="ds-token-usage">${escapeHtmlText(cleanUsageSnippet(t.usage))}</div>` : ''}
          </div>`,
        )
        .join('');
      return `<div class="ds-card-grid-3">${cards}</div>`;
    },
    1180,
    Math.max(540, 220 + Math.ceil((tokens?.shadow?.tokens?.length ?? 0) / 3) * 230),
  );

  addSimpleScaleFrame(
    'ds-squircle',
    'Squircle',
    'lucide:circle-dot',
    tokens?.squircle,
    (items) => {
      const factor = parseFloat(String(items[0]?.value ?? '0.752')) || 0.752;
      const cards = items
        .map(
          (t) => `
          <div class="ds-squircle-compare">
            <div class="ds-squircle-pair">
              <div>
                <div class="ds-squircle-sample" style="border-radius:18px;corner-shape:superellipse(1.5);"></div>
                <div class="ds-token-val" style="margin-top:8px;">Native superellipse(1.5) · 18px</div>
              </div>
              <div>
                <div class="ds-squircle-sample" data-ds-squircle-fallback="${escapeHtmlAttr(t.name)}" style="border-radius:${(18 * factor).toFixed(1)}px;"></div>
                <div class="ds-token-val" style="margin-top:8px;">Fallback × ${escapeHtmlText(t.value)}</div>
              </div>
            </div>
            <div style="margin-top:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
              <div>
                <code class="ds-token-name">--${escapeHtmlText(t.name)}</code>
                ${t.usage ? `<div class="ds-token-usage">${escapeHtmlText(cleanUsageSnippet(t.usage))}</div>` : ''}
              </div>
              ${renderNumericPill('squircle', t)}
            </div>
          </div>`,
        )
        .join('');
      return `<div>${cards}</div>`;
    },
    840,
    460,
  );

  addSimpleScaleFrame(
    'ds-layout',
    'Layout',
    'lucide:layout-panel-left',
    tokens?.layout,
    (items) => {
      const maxPx = 900;
      const rows = items
        .map((t) => {
          const px = parseNumericSize(t.value) ?? 400;
          const pct = Math.max(12, Math.min(100, Math.round((px / maxPx) * 100)));
          return `
          <div class="ds-layout-row">
            <div class="ds-scale-label">
              <code class="ds-token-name">--${escapeHtmlText(t.name)}</code>
              ${renderNumericPill('layout', t)}
            </div>
            <div class="ds-layout-track">
              <div class="ds-layout-fill" data-ds-layout-bar="${escapeHtmlAttr(t.name)}" style="width:${pct}%;"></div>
            </div>
            <div class="ds-scale-usage">${escapeHtmlText(cleanUsageSnippet(t.usage))}</div>
          </div>`;
        })
        .join('');
      return `<div class="ds-scale-list">${rows}</div>`;
    },
    1040,
    Math.max(460, 210 + (tokens?.layout?.tokens?.length ?? 0) * 64),
  );

  addSimpleScaleFrame(
    'ds-motion',
    'Motion',
    'lucide:sparkles',
    tokens?.motion,
    (items) => {
      const cards = items
        .map(
          (t) => `
          <div class="ds-token-card">
            <code class="ds-token-name">--${escapeHtmlText(t.name)}</code>
            ${renderNumericPill('motion', t)}
            ${t.usage ? `<div class="ds-token-usage">${escapeHtmlText(cleanUsageSnippet(t.usage))}</div>` : ''}
          </div>`,
        )
        .join('');
      return `<div class="ds-card-grid-3">${cards}</div>`;
    },
    960,
    Math.max(420, 210 + Math.ceil((tokens?.motion?.tokens?.length ?? 0) / 3) * 150),
  );

  // --- Row 3+: Components grouped by @dsCard group ---
  if (components.length > 0) {
    const byGroup = new Map<string, ParsedComponentEntry[]>();
    for (const comp of components) {
      const list = byGroup.get(comp.group) ?? [];
      list.push(comp);
      byGroup.set(comp.group, list);
    }

    const compChildren: DesignSystemNavChild[] = [];
    const entries = Array.from(byGroup.entries());
    entries.forEach(([groupName, groupItems], idx) => {
      const frameId = `ds-components-${sanitizeSlug(groupName)}`;
      const rowNum = 3 + Math.floor(idx / 3);
      const cardsHtml = groupItems
        .map((comp) => {
          const h = Math.max(110, Math.min(720, comp.height || 240));
          return `
          <div class="ds-comp-card" data-dc-id="comp-${escapeHtmlAttr(sanitizeSlug(comp.name))}">
            <div class="ds-comp-card-head">
              <div>
                <div class="ds-comp-title">${escapeHtmlText(comp.name)}</div>
                ${
                  comp.subtitle
                    ? `<div class="ds-comp-sub">${escapeHtmlText(comp.subtitle)}</div>`
                    : ''
                }
              </div>
              <span class="ds-comp-dim">${h}px</span>
            </div>
            <div class="ds-comp-stage">
              <iframe
                class="ds-card-frame"
                sandbox="allow-scripts"
                title="${escapeHtmlAttr(comp.name)}"
                srcdoc="${escapeHtmlAttr(comp.preparedHtml ?? comp.rawHtml)}"
                style="width:100%;height:${h}px;border:0;display:block;border-radius:10px;background:${escapeHtmlAttr(palette.pageBg)};"
              ></iframe>
            </div>
          </div>`;
        })
        .join('');

      const estHeight = Math.max(
        480,
        140 +
          groupItems.reduce((acc, c) => acc + Math.max(110, Math.min(720, c.height || 240)) + 84, 0),
      );
      frames.push(`
      <section
        data-ae-frame="${frameId}"
        data-title="Components · ${escapeHtmlAttr(groupName)}"
        data-note="${groupItems.length} component(s)"
        data-width="1120"
        data-height="${estHeight}"
        data-ae-row="${rowNum}"
      >
        <div class="ds-board ds-pad" data-dc-id="${frameId}">
          <div class="ds-board-header">
            <div>
              <div class="ds-board-kicker">COMPONENTS · ${escapeHtmlText(groupName.toUpperCase())}</div>
              <h2 class="ds-board-title">${escapeHtmlText(groupName)}</h2>
            </div>
            <span class="ds-meta-chip">${groupItems.length} components</span>
          </div>
          <div class="ds-comp-stack">${cardsHtml}</div>
        </div>
      </section>`);

      compChildren.push({
        id: sanitizeSlug(groupName),
        label: groupName,
        subtitle: `${groupItems.length}`,
        frameId,
      });
    });

    nav.push({
      id: 'components',
      label: 'Components',
      icon: 'heroicons:cube',
      frameId: compChildren[0]!.frameId,
      badge: components.length,
      children: compChildren,
    });
  }

  // --- Assets Frame ---
  if (assetGroups.length > 0 && totalAssets > 0) {
    const assetsRow = 3 + Math.ceil(Math.max(1, nav.find((n) => n.id === 'components')?.children?.length ?? 0) / 3);
    const groupsHtml = assetGroups
      .filter((g) => g.items.length > 0)
      .map((grp) => {
        const sizeClass =
          grp.tile === 'l' ? 'tile-l' : grp.tile === 'm' ? 'tile-m' : grp.tile === 's' ? 'tile-s' : 'tile-xs';
        const tiles = grp.items
          .map(
            (item) => `
            <div class="ds-asset-tile ${sizeClass}">
              <div class="ds-asset-preview">
                <img src="${escapeHtmlAttr(item.dataUri)}" alt="${escapeHtmlAttr(item.name)}" />
              </div>
              <div class="ds-asset-name" title="${escapeHtmlAttr(item.name)}">${escapeHtmlText(item.name)}</div>
            </div>`,
          )
          .join('');
        return `
        <div class="ds-section-block">
          <div class="ds-section-heading">${escapeHtmlText(grp.name)} <span>${grp.items.length}</span></div>
          <div class="ds-asset-grid ${sizeClass}">${tiles}</div>
        </div>`;
      })
      .join('');

    const estHeight = Math.min(2000, Math.max(540, 200 + totalAssets * 30 + assetGroups.length * 90));
    frames.push(`
    <section
      data-ae-frame="ds-assets"
      data-title="Assets"
      data-note="${totalAssets} icons, logos & brand assets"
      data-width="1160"
      data-height="${estHeight}"
      data-ae-row="${assetsRow}"
    >
      <div class="ds-board ds-pad" data-dc-id="ds-assets">
        <div class="ds-board-header">
          <div>
            <div class="ds-board-kicker">FOUNDATIONS · ASSETS</div>
            <h2 class="ds-board-title">Icons, Logos &amp; Brand Marks</h2>
          </div>
          <span class="ds-meta-chip">${totalAssets} assets</span>
        </div>
        ${groupsHtml}
      </div>
    </section>`);
    nav.push({
      id: 'assets',
      label: 'Assets',
      icon: 'heroicons:photo',
      frameId: 'ds-assets',
      badge: totalAssets,
    });
  }

  const tweakDefaults = {
    accentColor: palette.primary,
    dark: false,
  };

  const html = `<!doctype html>
<html lang="en" data-dark="false">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtmlText(title)}</title>
    <style data-ae-ds-tokens="1">
${tokensCss}
    </style>
    <style>
      :root {
        --ae-ds-accent: ${palette.primary};
      }
      * { box-sizing: border-box; }
      [data-ae-frame] {
        width: 100%;
        min-height: 100%;
        background: ${palette.pageBg};
        color: ${palette.text};
        font-family: ${palette.fontSans};
        -webkit-font-smoothing: antialiased;
      }
      html[data-dark="true"] [data-ae-frame] {
        background: #0f1116;
        color: #f3f5f8;
      }
      .ds-board {
        width: 100%;
      }
      .ds-pad {
        padding: 36px 40px 44px;
      }
      .ds-cover-board {
        padding: 20px;
      }
      .ds-cover-iframe-wrap {
        border-radius: 14px;
        overflow: hidden;
        border: 1px solid ${palette.border};
        background: ${palette.surfaceBg};
      }
      .ds-cover-meta-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding: 14px 4px 2px;
      }
      .ds-generated-cover {
        display: grid;
        grid-template-columns: 1.35fr 1fr;
        gap: 32px;
        padding: 36px 40px;
        min-height: 360px;
        align-items: center;
        background: ${palette.surfaceBg};
      }
      .ds-eyebrow {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.1em;
        color: var(--ae-ds-accent);
        margin-bottom: 10px;
      }
      .ds-cover-title {
        margin: 0;
        font-size: 46px;
        line-height: 1.05;
        font-weight: 700;
        letter-spacing: -0.025em;
      }
      .ds-cover-tagline {
        margin: 12px 0 0;
        font-size: 15px;
        line-height: 1.55;
        color: ${palette.muted};
        max-width: 520px;
      }
      .ds-cover-art {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .ds-cover-slab {
        height: 132px;
        border-radius: 16px;
      }
      .ds-cover-mini-grid {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 8px;
      }
      .ds-cover-swatch {
        height: 44px;
        border-radius: 10px;
        border: 1px solid ${palette.border};
      }
      .ds-chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .ds-meta-chip {
        display: inline-flex;
        align-items: center;
        height: 26px;
        padding: 0 10px;
        border-radius: 999px;
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        font-size: 12px;
        font-weight: 600;
        color: ${palette.text};
      }
      .ds-meta-muted {
        font-size: 12px;
        color: ${palette.muted};
      }
      .ds-board-header {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 16px;
        padding-bottom: 18px;
        margin-bottom: 24px;
        border-bottom: 1px solid ${palette.border};
      }
      .ds-board-kicker {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        color: var(--ae-ds-accent);
        margin-bottom: 4px;
      }
      .ds-board-title {
        margin: 0;
        font-size: 24px;
        line-height: 1.2;
        font-weight: 700;
        letter-spacing: -0.02em;
      }
      .ds-section-block {
        margin-bottom: 28px;
      }
      .ds-section-block:last-child {
        margin-bottom: 0;
      }
      .ds-section-heading {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        font-weight: 700;
        margin-bottom: 12px;
      }
      .ds-section-heading span {
        font-size: 11px;
        font-weight: 600;
        color: ${palette.muted};
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 999px;
        padding: 1px 8px;
      }
      .ds-section-note {
        margin: 0 0 14px;
        font-size: 13px;
        line-height: 1.5;
        color: ${palette.muted};
      }
      .ds-color-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
      }
      .ds-color-card {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 12px;
        overflow: hidden;
        display: flex;
        flex-direction: column;
      }
      .ds-color-swatch {
        height: 56px;
        border-bottom: 1px solid ${palette.border};
      }
      .ds-color-info {
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ds-color-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .ds-token-name {
        font-family: ${palette.fontMono};
        font-size: 11.5px;
        font-weight: 600;
        color: ${palette.text};
        word-break: break-word;
      }
      .ds-token-val {
        font-family: ${palette.fontMono};
        font-size: 11px;
        color: ${palette.muted};
      }
      .ds-mono-wrap {
        word-break: break-word;
        line-height: 1.45;
      }
      .ds-token-usage {
        font-size: 11.5px;
        line-height: 1.45;
        color: ${palette.muted};
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .ds-contrast-badge {
        font-family: ${palette.fontMono};
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(22, 128, 77, 0.1);
        color: #16804d;
        white-space: nowrap;
      }
      .ds-contrast-badge.warn {
        background: rgba(245, 158, 11, 0.14);
        color: #b45309;
      }
      .ds-family-row {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-bottom: 22px;
      }
      .ds-family-pill {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 10px;
        padding: 10px 14px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ds-family-key {
        font-family: ${palette.fontMono};
        font-size: 11px;
        font-weight: 700;
        color: var(--ae-ds-accent);
      }
      .ds-family-val {
        font-family: ${palette.fontMono};
        font-size: 11.5px;
        color: ${palette.muted};
      }
      .ds-type-list {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 14px;
        overflow: hidden;
      }
      .ds-type-row {
        display: grid;
        grid-template-columns: 320px minmax(0, 1fr);
        gap: 24px;
        align-items: center;
        padding: 16px 20px;
        border-bottom: 1px solid ${palette.border};
      }
      .ds-type-row:last-child { border-bottom: 0; }
      .ds-type-meta-col {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ds-type-specimen {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ds-scale-list {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 14px;
        overflow: hidden;
      }
      .ds-scale-row, .ds-layout-row {
        display: grid;
        grid-template-columns: 220px 260px minmax(0, 1fr);
        gap: 16px;
        align-items: center;
        padding: 12px 18px;
        border-bottom: 1px solid ${palette.border};
      }
      .ds-scale-row:last-child, .ds-layout-row:last-child { border-bottom: 0; }
      .ds-scale-label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .ds-spacing-bar {
        height: 14px;
        border-radius: 4px;
        background: var(--ae-ds-accent);
      }
      .ds-layout-track {
        height: 12px;
        border-radius: 999px;
        background: ${palette.sectionBg};
        overflow: hidden;
      }
      .ds-layout-fill {
        height: 100%;
        border-radius: 999px;
        background: var(--ae-ds-accent);
      }
      .ds-scale-usage {
        font-size: 12px;
        color: ${palette.muted};
      }
      .ds-card-grid-3 {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 16px;
      }
      .ds-token-card, .ds-shadow-item {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 14px;
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .ds-radius-demo-wrap {
        height: 82px;
        border-radius: 10px;
        background: ${palette.sectionBg};
        display: flex;
        align-items: center;
        justify-content: center;
        margin-bottom: 6px;
      }
      .ds-radius-box {
        width: 58px;
        height: 58px;
        background: ${palette.surfaceBg};
        border: 2px solid var(--ae-ds-accent);
      }
      .ds-shadow-stage {
        height: 106px;
        border-radius: 10px;
        background: ${palette.pageBg};
        display: flex;
        align-items: center;
        justify-content: center;
        margin-bottom: 6px;
      }
      .ds-shadow-box {
        width: 124px;
        height: 60px;
        border-radius: 12px;
        background: ${palette.surfaceBg};
      }
      .ds-squircle-compare {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 14px;
        padding: 24px;
      }
      .ds-squircle-pair {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 20px;
      }
      .ds-squircle-sample {
        height: 92px;
        background: ${palette.primarySoft};
        border: 2px solid var(--ae-ds-accent);
      }
      .ds-comp-stack {
        display: flex;
        flex-direction: column;
        gap: 20px;
      }
      .ds-comp-card {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 16px;
        padding: 16px;
      }
      .ds-comp-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 12px;
      }
      .ds-comp-title {
        font-size: 14px;
        font-weight: 700;
      }
      .ds-comp-sub {
        font-size: 12px;
        color: ${palette.muted};
        margin-top: 2px;
      }
      .ds-comp-dim {
        font-family: ${palette.fontMono};
        font-size: 11px;
        color: ${palette.subtle};
      }
      .ds-comp-stage {
        border-radius: 10px;
        overflow: hidden;
        border: 1px solid ${palette.border};
      }
      .ds-asset-grid {
        display: grid;
        gap: 12px;
        grid-template-columns: repeat(6, minmax(0, 1fr));
      }
      .ds-asset-grid.tile-l {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .ds-asset-grid.tile-m, .ds-asset-grid.tile-s {
        grid-template-columns: repeat(5, minmax(0, 1fr));
      }
      .ds-asset-tile {
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
        border-radius: 12px;
        padding: 14px 10px 10px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
      }
      .ds-asset-preview {
        height: 36px;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .ds-asset-tile.tile-l .ds-asset-preview {
        height: 54px;
      }
      .ds-asset-preview img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
      }
      .ds-asset-name {
        font-family: ${palette.fontMono};
        font-size: 11px;
        color: ${palette.muted};
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ds-color-swatch {
        cursor: pointer;
        transition: opacity 120ms ease;
      }
      .ds-color-swatch:hover {
        opacity: 0.92;
      }
      .ds-pill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 28px;
        padding: 0 10px 0 7px;
        border-radius: 999px;
        border: 1px solid ${palette.border};
        background: ${palette.sectionBg};
        color: ${palette.text};
        font-family: ${palette.fontSans};
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
        max-width: 100%;
      }
      .ds-pill:hover {
        border-color: rgba(26, 115, 232, 0.45);
        background: ${palette.surfaceBg};
      }
      .ds-pill[data-active="1"] {
        border-color: #1a73e8;
        box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.18);
        background: ${palette.surfaceBg};
      }
      .ds-color-pill {
        align-self: flex-start;
        margin: 2px 0;
      }
      .ds-pill-dot {
        width: 14px;
        height: 14px;
        border-radius: 4px;
        border: 1px solid rgba(17, 19, 24, 0.14);
        flex-shrink: 0;
      }
      .ds-pill-label {
        font-family: ${palette.fontMono};
        font-size: 11.5px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ds-type-specimen-col {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
      }
      .ds-type-pill {
        padding: 0 11px;
        font-size: 12px;
      }
      .ds-px-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 28px;
        min-width: 82px;
        max-width: 118px;
        padding: 0 9px;
        border-radius: 999px;
        border: 1px solid ${palette.border};
        background: ${palette.sectionBg};
        transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
      }
      .ds-px-pill:focus-within {
        border-color: #1a73e8;
        box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.18);
        background: ${palette.surfaceBg};
      }
      .ds-px-input {
        width: 100%;
        min-width: 28px;
        border: 0;
        background: transparent;
        outline: none;
        font-family: ${palette.fontMono};
        font-size: 12px;
        font-weight: 600;
        color: ${palette.text};
      }
      .ds-px-unit {
        font-family: ${palette.fontMono};
        font-size: 11px;
        color: ${palette.subtle};
        user-select: none;
        flex-shrink: 0;
      }
    </style>
  </head>
  <body>
    ${frames.join('\n')}
    <script>
      const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/${escapeJsonForHtml(tweakDefaults)}/*EDITMODE-END*/;
      const DS_TYPE_FAMILIES = ${escapeJsonForHtml(typeFamilies)};
      const tweakState = Object.assign({}, TWEAK_DEFAULTS);
      function applyTweaks() {
        const root = document.documentElement;
        root.style.setProperty('--ae-ds-accent', String(tweakState.accentColor || ${JSON.stringify(palette.primary)}));
        root.setAttribute('data-dark', tweakState.dark ? 'true' : 'false');
      }
      window.addEventListener('antielement:tweaks', (event) => {
        Object.assign(tweakState, event.detail || {});
        applyTweaks();
      });

      function broadcastDsCssVar(cssVar, value) {
        document.documentElement.style.setProperty(cssVar, String(value || ''));
        document.querySelectorAll('iframe.ds-card-frame').forEach((frame) => {
          try {
            if (frame.contentWindow) {
              frame.contentWindow.postMessage({ type: '__ae_ds_set_var', cssVar, value }, '*');
            }
          } catch (_e) {}
        });
      }

      function setActiveEditorTrigger(el) {
        document.querySelectorAll('[data-ds-token-edit][data-active="1"]').forEach((node) => {
          node.removeAttribute('data-active');
        });
        if (el) el.setAttribute('data-active', '1');
      }

      function applySimpleTokenDom(category, name, rawValue) {
        broadcastDsCssVar('--' + name, rawValue);
        const numMatch = String(rawValue).trim().match(/^(-?\\d+(?:\\.\\d+)?)\\s*(px|rem|em|%|ms|s)?$/i);
        const numVal = numMatch ? parseFloat(numMatch[1]) : NaN;
        const unit = numMatch ? (numMatch[2] || '') : '';
        const pxVal = Number.isFinite(numVal) ? (unit.toLowerCase() === 'rem' ? numVal * 16 : numVal) : NaN;
        if (category === 'spacing' && Number.isFinite(pxVal)) {
          const bar = document.querySelector('[data-ds-spacing-bar="' + CSS.escape(name) + '"]');
          if (bar) bar.style.width = Math.max(4, Math.min(240, pxVal * 3)) + 'px';
        } else if (category === 'radius') {
          const box = document.querySelector('[data-ds-radius-box="' + CSS.escape(name) + '"]');
          if (box) box.style.borderRadius = String(rawValue);
        } else if (category === 'layout' && Number.isFinite(pxVal)) {
          const lbar = document.querySelector('[data-ds-layout-bar="' + CSS.escape(name) + '"]');
          if (lbar) lbar.style.width = Math.max(12, Math.min(100, Math.round((pxVal / 900) * 100))) + '%';
        } else if (category === 'squircle' && Number.isFinite(numVal)) {
          const sq = document.querySelector('[data-ds-squircle-fallback="' + CSS.escape(name) + '"]');
          if (sq) sq.style.borderRadius = (18 * numVal).toFixed(1) + 'px';
        }
      }

      function applyColorTokenDom(name, value) {
        broadcastDsCssVar('--' + name, value);
        document.querySelectorAll('[data-ds-token-edit="color"]').forEach((el) => {
          if (el.getAttribute('data-token-name') !== name) return;
          el.setAttribute('data-token-value', value);
          if (el.classList.contains('ds-color-swatch')) {
            el.style.background = value;
          } else {
            const dot = el.querySelector('.ds-pill-dot');
            const lbl = el.querySelector('.ds-pill-label');
            if (dot) dot.style.background = value;
            if (lbl) lbl.textContent = value;
          }
        });
      }

      function applyTypeTokenDom(payload) {
        const isPreview = Boolean(payload.preview);
        const key = payload.groupName + '::' + payload.styleName;
        const spec = document.querySelector('[data-ds-type-specimen="' + CSS.escape(key) + '"]');
        const meta = document.querySelector('[data-ds-type-meta="' + CSS.escape(key) + '"]');
        const groupPills = [];
        let pill = null;
        document.querySelectorAll('[data-ds-token-edit="type"]').forEach((el) => {
          if (el.getAttribute('data-group-name') === payload.groupName) {
            groupPills.push(el);
            if (el.getAttribute('data-style-name') === payload.styleName) {
              pill = el;
            }
          }
        });
        const famCss = payload.familyCss || (payload.familyKey && DS_TYPE_FAMILIES[payload.familyKey]) || '';
        const famLabel = payload.familyLabel || (famCss ? famCss.split(',')[0].replace(/['"]/g, '').trim() : '');
        if (famCss) {
          groupPills.forEach((gp) => {
            const stName = gp.getAttribute('data-style-name');
            if (!stName) return;
            const gSpec = document.querySelector('[data-ds-type-specimen="' + CSS.escape(payload.groupName + '::' + stName) + '"]');
            if (gSpec) gSpec.style.fontFamily = famCss;
          });
        }
        if (spec) {
          if (famCss) spec.style.fontFamily = famCss;
          if (payload.fontSize !== undefined && payload.fontSize !== '') spec.style.fontSize = String(payload.fontSize);
          if (payload.lineHeight !== undefined && payload.lineHeight !== '') spec.style.lineHeight = String(payload.lineHeight);
          if (payload.fontWeight !== undefined && payload.fontWeight !== '') spec.style.fontWeight = String(payload.fontWeight);
          if (payload.letterSpacing !== undefined && payload.letterSpacing !== '') spec.style.letterSpacing = String(payload.letterSpacing);
        }
        if (isPreview) {
          return;
        }
        if (payload.familyKey && famCss) {
          DS_TYPE_FAMILIES[payload.familyKey] = famCss;
        }
        if (famCss) {
          groupPills.forEach((gp) => {
            if (payload.familyKey) gp.setAttribute('data-family-key', String(payload.familyKey));
            if (famLabel) gp.setAttribute('data-family-label', famLabel);
            const gSize = String(gp.getAttribute('data-font-size') || '').replace(/px$/i, '').trim();
            gp.textContent = (famLabel || gp.getAttribute('data-family-label') || 'Sans') + ' · ' + gSize;
          });
        }
        if (meta) {
          const parts = [
            payload.fontSize ? String(payload.fontSize) : '',
            payload.lineHeight ? 'LH ' + payload.lineHeight : '',
            payload.fontWeight !== undefined && payload.fontWeight !== '' ? 'W' + payload.fontWeight : '',
            payload.letterSpacing ? 'LS ' + payload.letterSpacing : ''
          ].filter(Boolean);
          meta.textContent = parts.join(' · ');
        }
        if (pill) {
          if (payload.familyKey) pill.setAttribute('data-family-key', String(payload.familyKey));
          if (famLabel) pill.setAttribute('data-family-label', famLabel);
          if (payload.fontSize !== undefined) pill.setAttribute('data-font-size', String(payload.fontSize));
          if (payload.lineHeight !== undefined) pill.setAttribute('data-line-height', String(payload.lineHeight));
          if (payload.fontWeight !== undefined) pill.setAttribute('data-font-weight', String(payload.fontWeight));
          if (payload.letterSpacing !== undefined) pill.setAttribute('data-letter-spacing', String(payload.letterSpacing));
          const sizeNum = String(payload.fontSize || '').replace(/px$/i, '').trim();
          pill.textContent = (famLabel || pill.getAttribute('data-family-label') || 'Sans') + ' · ' + sizeNum;
        }
      }

      document.addEventListener('click', (event) => {
        const trigger = event.target && event.target.closest ? event.target.closest('[data-ds-token-edit="color"], [data-ds-token-edit="type"]') : null;
        if (!trigger) return;
        event.preventDefault();
        event.stopPropagation();
        const kind = trigger.getAttribute('data-ds-token-edit');
        const r = trigger.getBoundingClientRect();
        const rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        setActiveEditorTrigger(trigger);
        if (kind === 'color') {
          window.parent.postMessage({
            type: '__studio_ds_open_editor',
            editorKind: 'color',
            tokenName: trigger.getAttribute('data-token-name'),
            value: trigger.getAttribute('data-token-value'),
            rect: rect
          }, '*');
        } else if (kind === 'type') {
          window.parent.postMessage({
            type: '__studio_ds_open_editor',
            editorKind: 'type',
            groupName: trigger.getAttribute('data-group-name'),
            styleName: trigger.getAttribute('data-style-name'),
            familyKey: trigger.getAttribute('data-family-key') || 'sans',
            familyLabel: trigger.getAttribute('data-family-label') || 'Sans',
            families: DS_TYPE_FAMILIES,
            fontSize: trigger.getAttribute('data-font-size') || '14px',
            lineHeight: trigger.getAttribute('data-line-height') || '20px',
            fontWeight: trigger.getAttribute('data-font-weight') || '500',
            letterSpacing: trigger.getAttribute('data-letter-spacing') || '0em',
            rect: rect
          }, '*');
        }
      });

      const simpleCommitTimers = {};
      function emitSimpleCommit(inputEl, immediate) {
        const category = inputEl.getAttribute('data-token-category');
        const name = inputEl.getAttribute('data-token-name');
        const unit = inputEl.getAttribute('data-token-unit') || '';
        const rawNum = inputEl.value.trim();
        if (!category || !name || !/^-?\\d+(?:\\.\\d+)?$/.test(rawNum)) return;
        const fullValue = rawNum + unit;
        applySimpleTokenDom(category, name, fullValue);
        if (simpleCommitTimers[name]) clearTimeout(simpleCommitTimers[name]);
        const send = () => {
          window.parent.postMessage({
            type: '__studio_ds_token_commit',
            patch: { kind: 'simple', category: category, name: name, value: fullValue }
          }, '*');
        };
        if (immediate) send();
        else simpleCommitTimers[name] = setTimeout(send, 260);
      }

      document.addEventListener('input', (event) => {
        const inp = event.target && event.target.closest ? event.target.closest('.ds-px-input') : null;
        if (!inp) return;
        emitSimpleCommit(inp, false);
      });

      document.addEventListener('keydown', (event) => {
        const inp = event.target && event.target.closest ? event.target.closest('.ds-px-input') : null;
        if (!inp) return;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          const cur = parseFloat(inp.value);
          if (!Number.isFinite(cur)) return;
          const unit = inp.getAttribute('data-token-unit') || '';
          const step = (!unit && Math.abs(cur) < 2) ? 0.01 : (event.shiftKey ? 4 : 1);
          const next = event.key === 'ArrowUp' ? cur + step : cur - step;
          inp.value = String(Number(next.toFixed(3)));
          emitSimpleCommit(inp, false);
        } else if (event.key === 'Enter') {
          emitSimpleCommit(inp, true);
          inp.blur();
        }
      });

      document.addEventListener('change', (event) => {
        const inp = event.target && event.target.closest ? event.target.closest('.ds-px-input') : null;
        if (!inp) return;
        emitSimpleCommit(inp, true);
      });

      window.addEventListener('message', (event) => {
        const d = event.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === '__studio_ds_live_token_update' && d.patch) {
          const p = d.patch;
          if (p.kind === 'color') {
            applyColorTokenDom(p.name, p.value);
          } else if (p.kind === 'type') {
            applyTypeTokenDom(d.view || p);
          } else if (p.kind === 'simple') {
            applySimpleTokenDom(p.category, p.name, p.value);
          }
        } else if (d.type === '__studio_ds_close_editor') {
          setActiveEditorTrigger(null);
        }
      });

      window.parent.postMessage({ type: '__edit_mode_available' }, '*');
      applyTweaks();
    </script>
  </body>
</html>`;

  return { html, nav, frameCount: frames.length };
}

function finalizePackageAndBuild(options: {
  source: 'claude-design' | 'antielement';
  title: string;
  namespace?: string;
  tagline?: string;
  tokens?: DesignSystemTokens;
  rootReadme: string;
  bundleCss: string;
  typeDefs: string;
  coverPreviewHtml?: string;
  coverHeight: number;
  components: ParsedComponentEntry[];
  assetGroups: ParsedAssetGroupEntry[];
  filesToWrite: Map<string, Buffer>;
  blobMap: Map<string, string>;
  lastChange?: RawDesignSystemJson['lastChange'];
}): BuiltDesignSystemOutput {
  const {
    source,
    title,
    namespace,
    tagline,
    tokens,
    rootReadme,
    bundleCss,
    typeDefs,
    coverPreviewHtml,
    coverHeight,
    components,
    assetGroups,
    filesToWrite,
    blobMap,
    lastChange,
  } = options;

  const tokensCss = synthesizeTokensCss(tokens, filesToWrite);
  if (tokensCss) {
    filesToWrite.set('tokens.css', Buffer.from(tokensCss, 'utf8'));
  }

  const preparedCoverHtml = coverPreviewHtml
    ? preparePreviewHtml(
        coverPreviewHtml,
        'components/Cover/preview.html',
        tokensCss,
        bundleCss,
        blobMap,
        filesToWrite,
      )
    : undefined;

  for (const comp of components) {
    comp.preparedHtml = preparePreviewHtml(
      comp.rawHtml,
      comp.previewPath,
      tokensCss,
      bundleCss,
      blobMap,
      filesToWrite,
    );
  }

  const canvas = buildVisualCanvasHtml({
    title,
    tagline,
    source,
    tokens,
    tokensCss,
    coverPreviewHtml: preparedCoverHtml,
    coverHeight,
    components,
    assetGroups,
    lastChange,
  });

  const docs: DesignSystemDocEntry[] = [];
  if (rootReadme.trim()) {
    docs.push({
      id: 'doc-readme',
      title: 'Design Guidelines (README.md)',
      path: 'README.md',
      category: 'overview',
      format: 'markdown',
      content: rootReadme.trim(),
      frameId: 'ds-overview',
    });
  }

  for (const comp of components) {
    if (comp.readme?.trim()) {
      docs.push({
        id: `doc-comp-${sanitizeSlug(comp.name)}`,
        title: comp.name,
        path: comp.readmePath || `components/${comp.name}/README.md`,
        category: 'component',
        format: 'markdown',
        group: comp.group,
        content: comp.readme.trim(),
        frameId: `ds-components-${sanitizeSlug(comp.group)}`,
      });
    }
  }

  for (const grp of assetGroups) {
    if (grp.readme?.trim()) {
      docs.push({
        id: `doc-asset-${sanitizeSlug(grp.name)}`,
        title: `${grp.name} Assets`,
        path: grp.readmePath || `assets/${grp.name}/README.md`,
        category: 'asset',
        format: 'markdown',
        content: grp.readme.trim(),
        frameId: 'ds-assets',
      });
    }
  }

  if (filesToWrite.has('tokens.json')) {
    docs.push({
      id: 'doc-tokens-json',
      title: 'tokens.json',
      path: 'tokens.json',
      category: 'code',
      format: 'code',
      content: filesToWrite.get('tokens.json')!.toString('utf8'),
    });
  }
  if (bundleCss.trim()) {
    docs.push({
      id: 'doc-bundle-css',
      title: 'components/bundle.css',
      path: 'components/bundle.css',
      category: 'code',
      format: 'code',
      content: bundleCss,
    });
  }
  if (typeDefs.trim()) {
    docs.push({
      id: 'doc-index-dts',
      title: 'components/index.d.ts',
      path: 'components/index.d.ts',
      category: 'code',
      format: 'code',
      content: typeDefs,
    });
  }

  const filesList: DesignSystemFileEntry[] = Array.from(filesToWrite.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([filePath, buf]) => ({
      path: filePath,
      size: buf.byteLength,
      kind: classifyFileKind(filePath),
    }));

  const totalAssets = assetGroups.reduce((sum, g) => sum + g.items.length, 0);
  const pkg: DesignSystemPackage = {
    schemaVersion: 2,
    source,
    title,
    ...(namespace ? { namespace } : {}),
    ...(tagline ? { tagline } : {}),
    syncedAt: new Date().toISOString(),
    ...(lastChange ? { lastChange } : {}),
    ...(tokens ? { tokens } : {}),
    nav: canvas.nav,
    docs,
    files: filesList,
    hasBundleCss: Boolean(bundleCss.trim()),
    hasTypeDefs: Boolean(typeDefs.trim()),
    componentCount: components.length,
    assetCount: totalAssets,
  };

  const designMd = buildDesignMdFromSystem(
    title,
    tokens,
    rootReadme,
    components.map((c) => c.name),
    assetGroups.map((g) => ({ name: g.name, count: g.items.length })),
  );

  return {
    html: canvas.html,
    pkg,
    designMd,
    filesToWrite,
    importedAssets: totalAssets + (tokens?.type?.fonts?.length ?? 0),
  };
}

export function buildFromClaudeDesignSystemBundle(
  bundleFiles: Map<string, Buffer>,
  options?: { titleOverride?: string; source?: 'claude-design' | 'antielement' },
): BuiltDesignSystemOutput {
  const filesToWrite = new Map<string, Buffer>(bundleFiles);

  let dsJson: RawDesignSystemJson = {};
  if (bundleFiles.has('design-system.json')) {
    try {
      dsJson = JSON.parse(bundleFiles.get('design-system.json')!.toString('utf8')) as RawDesignSystemJson;
    } catch {
      dsJson = {};
    }
  }

  let tokens: DesignSystemTokens | undefined;
  if (bundleFiles.has('tokens.json')) {
    try {
      tokens = JSON.parse(bundleFiles.get('tokens.json')!.toString('utf8')) as DesignSystemTokens;
    } catch {
      tokens = undefined;
    }
  }

  const title =
    options?.titleOverride?.trim() ||
    dsJson.title?.trim() ||
    tokens?.name?.trim() ||
    'Imported Design System';

  const rootReadmeBuf =
    bundleFiles.get('README.md') ??
    bundleFiles.get('readme.md') ??
    bundleFiles.get('DESIGN.md') ??
    (dsJson.docs?.readme ? bundleFiles.get(normalizePosix(dsJson.docs.readme.replace(/^project\//i, ''))) : undefined);
  const rootReadme = rootReadmeBuf ? rootReadmeBuf.toString('utf8') : '';

  const bundleCss = bundleFiles.get('components/bundle.css')?.toString('utf8') ?? '';
  const typeDefs = bundleFiles.get('components/index.d.ts')?.toString('utf8') ?? '';

  // Map /_blob/<hash> from design-system.json assetGroups
  const blobMap = new Map<string, string>();
  const assetGroups: ParsedAssetGroupEntry[] = [];

  if (dsJson.assetGroups) {
    for (const [groupKey, groupMeta] of Object.entries(dsJson.assetGroups)) {
      const groupName = groupMeta.name || groupKey;
      const orderedNames = groupMeta.order?.length
        ? groupMeta.order
        : Object.keys(groupMeta.files ?? {});
      const items: ParsedAssetGroupEntry['items'] = [];
      for (const fileName of orderedNames) {
        const relPath = `assets/${groupKey}/${fileName}`;
        const buf =
          bundleFiles.get(relPath) ??
          Array.from(bundleFiles.entries()).find(
            ([k]) => k.toLowerCase() === relPath.toLowerCase(),
          )?.[1];
        if (!buf) continue;
        const metaFile = groupMeta.files?.[fileName];
        const mimeType = metaFile?.type || getMimeType(relPath);
        const dataUri = bufferToDataUri(buf, mimeType);
        if (metaFile?.blob) {
          blobMap.set(`/_blob/${metaFile.blob}`, dataUri);
          blobMap.set(`_blob/${metaFile.blob}`, dataUri);
        }
        items.push({ name: fileName, path: relPath, dataUri, mimeType });
      }
      const readmePath = `assets/${groupKey}/README.md`;
      const readmeBuf = bundleFiles.get(readmePath);
      assetGroups.push({
        key: groupKey,
        name: groupName,
        tile: groupMeta.tile ?? 's',
        readme: readmeBuf?.toString('utf8'),
        readmePath: readmeBuf ? readmePath : undefined,
        items,
      });
    }
  } else {
    // Fallback: scan assets/<group>/*
    const byGroup = new Map<string, ParsedAssetGroupEntry>();
    for (const [relPath, buf] of bundleFiles.entries()) {
      const m = relPath.match(/^assets\/([^/]+)\/(.+)$/i);
      if (!m) continue;
      const groupName = m[1]!;
      const fileName = m[2]!;
      const grp = byGroup.get(groupName) ?? {
        key: groupName,
        name: groupName,
        tile: 's',
        items: [],
      };
      if (fileName.toLowerCase() === 'readme.md') {
        grp.readme = buf.toString('utf8');
        grp.readmePath = relPath;
      } else {
        const mimeType = getMimeType(relPath);
        grp.items.push({
          name: fileName,
          path: relPath,
          dataUri: bufferToDataUri(buf, mimeType),
          mimeType,
        });
      }
      byGroup.set(groupName, grp);
    }
    assetGroups.push(...byGroup.values());
  }

  // Parse components/*/preview.html
  let coverPreviewHtml: string | undefined;
  let coverHeight = 288;
  const components: ParsedComponentEntry[] = [];

  const previewKeys = Array.from(bundleFiles.keys())
    .filter((k) => /^components\/[^/]+\/preview\.html$/i.test(k))
    .sort((a, b) => a.localeCompare(b));

  for (const previewPath of previewKeys) {
    const match = previewPath.match(/^components\/([^/]+)\/preview\.html$/i);
    if (!match?.[1]) continue;
    const compName = match[1];
    const rawHtml = bundleFiles.get(previewPath)!.toString('utf8');
    const dsCard = parseDsCardHeader(rawHtml);

    if (compName.toLowerCase() === 'cover') {
      coverPreviewHtml = rawHtml;
      coverHeight = dsCard.height ?? 288;
      continue;
    }

    const readmePath = `components/${compName}/README.md`;
    const readmeBuf = bundleFiles.get(readmePath);
    components.push({
      name: compName,
      group: dsCard.group?.trim() || 'Components',
      subtitle: dsCard.subtitle,
      height: dsCard.height ?? 240,
      previewPath,
      rawHtml,
      readme: readmeBuf?.toString('utf8'),
      readmePath: readmeBuf ? readmePath : undefined,
    });
  }

  return finalizePackageAndBuild({
    source: options?.source ?? 'claude-design',
    title,
    namespace: dsJson.namespace,
    tagline: dsJson.tagline,
    tokens,
    rootReadme,
    bundleCss,
    typeDefs,
    coverPreviewHtml,
    coverHeight,
    components,
    assetGroups,
    filesToWrite,
    blobMap,
    lastChange: dsJson.lastChange,
  });
}

export function rebuildDesignSystemFromFiles(
  files: Map<string, Buffer>,
  options?: { source?: 'claude-design' | 'antielement'; titleOverride?: string },
): BuiltDesignSystemOutput {
  return buildFromClaudeDesignSystemBundle(files, options);
}

export function buildFromPackageInput(
  input: UpsertDesignSystemPackageInput,
  extraFontBuffers?: Map<string, Buffer>,
): BuiltDesignSystemOutput {
  const title =
    input.title?.trim() ||
    input.tokens?.name?.trim() ||
    'Design System';

  const filesToWrite = new Map<string, Buffer>();
  if (extraFontBuffers) {
    for (const [relPath, buf] of extraFontBuffers.entries()) {
      filesToWrite.set(normalizePosix(relPath), buf);
    }
  }
  const tokensJsonStr = JSON.stringify(input.tokens, null, 2) + '\n';
  filesToWrite.set('tokens.json', Buffer.from(tokensJsonStr, 'utf8'));

  const rootReadme = input.readme?.trim() ?? '';
  if (rootReadme) {
    filesToWrite.set('README.md', Buffer.from(rootReadme + '\n', 'utf8'));
  }

  const bundleCss = input.bundleCss?.trim() ?? '';
  if (bundleCss) {
    filesToWrite.set('components/bundle.css', Buffer.from(bundleCss + '\n', 'utf8'));
  }

  const typeDefs = input.typeDefs?.trim() ?? '';
  if (typeDefs) {
    filesToWrite.set('components/index.d.ts', Buffer.from(typeDefs + '\n', 'utf8'));
  }

  const components: ParsedComponentEntry[] = [];
  for (const comp of (input.componentPreviews ?? []) as DesignSystemComponentPreviewInput[]) {
    const cleanName = comp.name.trim();
    if (!cleanName) continue;
    const previewPath = `components/${cleanName}/preview.html`;
    const parsedHeader = parseDsCardHeader(comp.html);
    filesToWrite.set(previewPath, Buffer.from(comp.html, 'utf8'));
    let readmePath: string | undefined;
    if (comp.readme?.trim()) {
      readmePath = `components/${cleanName}/README.md`;
      filesToWrite.set(readmePath, Buffer.from(comp.readme.trim() + '\n', 'utf8'));
    }
    components.push({
      name: cleanName,
      group: comp.group?.trim() || parsedHeader.group?.trim() || 'Components',
      subtitle: comp.subtitle?.trim() || parsedHeader.subtitle,
      height: comp.height ?? parsedHeader.height ?? 240,
      previewPath,
      rawHtml: comp.html,
      readme: comp.readme?.trim(),
      readmePath,
    });
  }

  const assetGroups: ParsedAssetGroupEntry[] = [];
  for (const [groupKey, grp] of Object.entries(
    (input.assetGroups ?? {}) as Record<string, DesignSystemAssetGroupInput>,
  )) {
    const groupName = grp.name || groupKey;
    let readmePath: string | undefined;
    if (grp.readme?.trim()) {
      readmePath = `assets/${groupKey}/README.md`;
      filesToWrite.set(readmePath, Buffer.from(grp.readme.trim() + '\n', 'utf8'));
    }
    const items: ParsedAssetGroupEntry['items'] = [];
    for (const f of grp.files ?? []) {
      const relPath = `assets/${groupKey}/${f.name}`;
      const buf =
        f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : Buffer.from(f.content, 'utf8');
      filesToWrite.set(relPath, buf);
      const mimeType = f.mimeType || getMimeType(relPath);
      items.push({
        name: f.name,
        path: relPath,
        dataUri: bufferToDataUri(buf, mimeType),
        mimeType,
      });
    }
    assetGroups.push({
      key: groupKey,
      name: groupName,
      tile: grp.tile ?? 's',
      readme: grp.readme?.trim(),
      readmePath,
      items,
    });
  }

  return finalizePackageAndBuild({
    source: input.source ?? 'antielement',
    title,
    namespace: input.namespace,
    tagline: input.tagline,
    tokens: input.tokens,
    rootReadme,
    bundleCss,
    typeDefs,
    coverHeight: 340,
    components,
    assetGroups,
    filesToWrite,
    blobMap: new Map(),
  });
}
