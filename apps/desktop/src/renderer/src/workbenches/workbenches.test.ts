import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildPaletteArtifactSummary, computeApcaContrast as sharedApca,
  exportPaletteTokensCss, generateColorRamp, normalizePaletteArtifactPayload,
  type ArtifactDetail, type ProjectManifest,
} from '@antielement/shared';
import { I18nProvider } from '../i18n';
import { TooltipProvider } from '../components/ui/tooltip';
import {
  countOpenItemComments,
  getItemComments,
  getLockedItemSet,
  sanitizeSvgMarkup,
  type CustomWorkbenchProps,
} from './sharedWorkbenchTypes';
import {
  createWorkbenchTranslator,
  enWorkbenchMessages,
  zhCNWorkbenchMessages,
} from './workbenchMessages';
import {
  buildIconSummary,
  deriveIconNameFromFilename,
  normalizeIconPayload,
} from './icon/iconHelpers';
import { IconWorkbench } from './icon/IconWorkbench';
import {
  buildDynamicFontFaceCss,
  buildFontSummary,
  computeGlyphCoverageStats,
  detectTabForGlyph,
  formatUnicodeHex,
  normalizeFontPayload,
} from './font/fontHelpers';
import { FontWorkbench } from './font/FontWorkbench';
import {
  computeApcaContrast,
  computeWcagContrast,
  formatOklchCss,
  generateClientColorRamp,
  hexToOklch,
  oklchToHex,
  RAMP_STEPS,
} from './palette/paletteColorMath';
import {
  buildPaletteSummary,
  createStarterPalettePayload,
  DEFAULT_DARK_SEMANTIC,
  DEFAULT_LIGHT_SEMANTIC,
  evaluateSemanticContrastPairs,
  exportPaletteAsCssVariables,
  exportPaletteAsTailwindV4Theme,
  normalizePalettePayload,
  parseImportedPaletteText,
  serializePalettePayload,
} from './palette/paletteHelpers';
import { PaletteWorkbench } from './palette/PaletteWorkbench';
import {
  buildLogoSummary,
  makeLogoCellKey,
  normalizeLogoPayload,
  pickBestMockupSvg,
  serializeLogoPayload,
} from './logo/logoHelpers';
import { LogoWorkbench } from './logo/LogoWorkbench';
import { formatArtifactSummaryLine, getWorkbenchComponent, getWorkbenchDescriptor } from './registry';
import { createStarterTypedPayload } from './types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

function collectWorkbenchSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectWorkbenchSourceFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) {
      acc.push(full);
    }
  }
  return acc;
}

function makeMockWorkbenchProps(
  payload: Record<string, unknown> | null,
  locked = false,
): CustomWorkbenchProps {
  const project: ProjectManifest = {
    id: 'demo-proj',
    name: 'Demo Studio Project',
    createdAt: '2026-12-27T00:00:00.000Z',
    updatedAt: '2026-12-27T00:00:00.000Z',
    artifacts: [],
  };
  const detail: ArtifactDetail & { payload?: Record<string, unknown> | null } = {
    meta: {
      id: 'sample-artifact',
      title: 'Sample Workbench Artifact',
      locked,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    },
    html: '',
    editModeDefaults: null,
    comments: [
      {
        id: 'c-1',
        artifactId: 'sample-artifact',
        anchor: {
          xRatio: 0.5,
          yRatio: 0.5,
          kind: 'icon',
          itemKey: 'custom:compass',
          label: 'custom:compass',
        } as ArtifactDetail['comments'][number]['anchor'],
        body: 'Slightly round the needle tip.',
        status: 'open',
        createdAt: '2026-12-27T00:00:00.000Z',
        updatedAt: '2026-12-27T00:00:00.000Z',
      },
    ],
    locks: {
      frames: [],
      elements: [],
      items: ['custom:compass', 'A', 'primary.500', 'mark:full'],
    } as ArtifactDetail['locks'],
    payload,
  };

  return {
    project,
    detail,
    daemonBaseUrl: 'http://127.0.0.1:29315',
    daemonSessionToken: 'tok-test',
    locked,
    busy: false,
    highlightedCommentId: 'c-1',
    onSavePayload: async () => {},
    onInvokeDomainOp: async <T,>() => ({}) as T,
    onToggleItemLock: async () => {},
    onCreateItemComment: async () => {},
  };
}

function renderWorkbenchHtml(element: React.ReactElement): string {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(TooltipProvider, null, element),
    ),
  );
}

describe('workbenchMessages bilingual parity', () => {
  it('keeps identical key sets across en and zh-CN', () => {
    const enKeys = Object.keys(enWorkbenchMessages).sort();
    const zhKeys = Object.keys(zhCNWorkbenchMessages).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it('has non-empty strings and matching placeholders for every key', () => {
    for (const [key, enVal] of Object.entries(enWorkbenchMessages)) {
      const zhVal = zhCNWorkbenchMessages[key as keyof typeof zhCNWorkbenchMessages];
      expect(enVal.trim().length, `en "${key}" empty`).toBeGreaterThan(0);
      expect(zhVal.trim().length, `zh-CN "${key}" empty`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhVal), `placeholder mismatch on "${key}"`).toEqual(
        extractPlaceholders(enVal),
      );
    }
  });

  it('interpolates parameters in both locales', () => {
    const enT = createWorkbenchTranslator('en');
    const zhT = createWorkbenchTranslator('zh-CN');
    expect(enT('wb.icon.candidatesTitle', { count: 3 })).toContain('3');
    expect(zhT('wb.icon.candidatesTitle', { count: 3 })).toContain('3');
  });
});

describe('shared workbench utilities', () => {
  it('sanitizes dangerous SVG tags and inline handlers while preserving currentColor and CSS vars', () => {
    const dirty = `
      <svg viewBox="0 0 24 24" onload="alert(1)">
        <script> evil() </script>
        <foreignObject><div>bad</div></foreignObject>
        <a href="javascript:evil()"><path d="M2 12h20" stroke="currentColor" fill="var(--icon-accent)" onclick="steal()" /></a>
      </svg>
    `;
    const clean = sanitizeSvgMarkup(dirty);
    expect(clean).toContain('<svg viewBox="0 0 24 24"');
    expect(clean).toContain('stroke="currentColor"');
    expect(clean).toContain('var(--icon-accent)');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('<foreignObject');
    expect(clean).not.toContain('onload');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('javascript:');
  });

  it('resolves per-item locks and pinpoint comment counts', () => {
    const props = makeMockWorkbenchProps(null);
    const lockedSet = getLockedItemSet(props.detail.locks);
    expect(lockedSet.has('custom:compass')).toBe(true);
    expect(lockedSet.has('A')).toBe(true);
    expect(lockedSet.has('B')).toBe(false);

    expect(getItemComments(props.detail.comments, 'icon', 'custom:compass')).toHaveLength(1);
    expect(countOpenItemComments(props.detail.comments, 'icon', 'custom:compass')).toBe(1);
    expect(countOpenItemComments(props.detail.comments, 'icon', 'custom:other')).toBe(0);
  });
});

describe('IconWorkbench data helpers', () => {
  it('normalizes catalog icons, histories, and primary + heavier (+addedWidth) candidates', () => {
    const payload = normalizeIconPayload({
      style: 'duotone',
      revision: 4,
      versions: {
        'v-old': {
          versionId: 'v-old',
          name: 'custom:compass',
          style: 'duotone',
          svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>',
          weight: 1.75,
        },
        'v-cand-1': {
          versionId: 'v-cand-1',
          name: 'custom:compass',
          style: 'duotone',
          svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
          weight: 1.8,
          addedWidth: 0,
        },
        'v-cand-heavy': {
          versionId: 'v-cand-heavy',
          name: 'custom:compass',
          style: 'duotone',
          svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-width="2.2"/></svg>',
          weight: 2.15,
          addedWidth: 0.35,
        },
      },
      icons: {
        'custom:compass': {
          current: 'v-old',
          history: ['v-old'],
        },
      },
    });

    expect(payload.style).toBe('duotone');
    expect(payload.revision).toBe(4);
    expect(payload.icons).toHaveLength(1);
    expect(payload.candidates).toHaveLength(1);
    expect(payload.candidates[0]?.primaryOption.versionId).toBe('v-cand-1');
    expect(payload.candidates[0]?.heavierOption?.versionId).toBe('v-cand-heavy');
    expect(payload.candidates[0]?.heavierOption?.addedWidth).toBe(0.35);

    const summary = buildIconSummary(payload);
    expect(summary).toMatchObject({
      kind: 'icon',
      style: 'duotone',
      count: 1,
      revision: 4,
      pendingCandidates: 1,
    });
  });

  it('derives clean custom icon names from dropped filenames', () => {
    expect(deriveIconNameFromFilename('Compass Rose_24px.svg')).toBe('custom:compass-rose-24px');
    expect(deriveIconNameFromFilename('custom:bell.svg')).toBe('custom:bell');
  });
});

describe('FontWorkbench specimen & glyph helpers', () => {
  it('normalizes styles, builds @font-face rules, and computes glyph coverage tabs', () => {
    const payload = normalizeFontPayload({
      family: 'Atelier Display',
      sampleText: 'Craft & Rhythm 2026',
      styles: [
        {
          id: 'reg',
          styleName: 'Regular',
          weight: 400,
          woff2File: 'atelier-regular.woff2',
          coveredChars: ['A', 'B', 'C', 'a', '1', '!', '设', '计'],
          skeletonFamily: 'Instrument Serif',
          licenseStatus: 'open-source',
        },
        {
          id: 'bold',
          styleName: 'Bold Italic',
          weight: 700,
          cssStyle: 'italic',
          woff2File: 'atelier-bold-italic.woff2',
          coveredChars: ['A', 'B'],
        },
      ],
    });

    expect(payload.family).toBe('Atelier Display');
    expect(payload.styles).toHaveLength(2);
    expect(payload.licenseAudit.status).toBe('open-source');
    expect(payload.licenseAudit.skeletonLineage).toContain('Instrument Serif');

    const upper = computeGlyphCoverageStats(payload.styles[0]!.coveredChars, 'upper');
    expect(upper.coveredCount).toBe(3);
    expect(upper.totalCount).toBe(26);

    const cjk = computeGlyphCoverageStats(payload.styles[0]!.coveredChars, 'cjk');
    expect(cjk.coveredCount).toBe(2);
    expect(cjk.chars).toEqual(['设', '计']);

    expect(detectTabForGlyph('Z')).toBe('upper');
    expect(detectTabForGlyph('m')).toBe('lower');
    expect(detectTabForGlyph('7')).toBe('digits-punct');
    expect(detectTabForGlyph('字')).toBe('cjk');
    expect(formatUnicodeHex('A')).toBe('U+0041');

    const cssBundle = buildDynamicFontFaceCss(
      payload,
      'proj-1',
      'font-art',
      'http://127.0.0.1:29315',
    );
    expect(cssBundle.css).toContain('@font-face');
    expect(cssBundle.css).toContain('atelier-regular.woff2');
    expect(cssBundle.css).toContain('font-weight: 700;');
    expect(cssBundle.css).toContain('font-style: italic;');

    const summary = buildFontSummary(payload);
    expect(summary).toMatchObject({
      kind: 'font',
      family: 'Atelier Display',
      styles: ['Regular', 'Bold Italic'],
      glyphCount: 8,
    });
  });
});

describe('PaletteWorkbench perceptual OKLCH & WCAG/APCA math', () => {
  it('round-trips Hex <-> OKLCH and generates monotonic 50-950 ramps', () => {
    const seed = '#c86446';
    const oklch = hexToOklch(seed);
    expect(oklch.l).toBeGreaterThan(0.45);
    expect(oklch.l).toBeLessThan(0.7);
    expect(oklch.c).toBeGreaterThan(0.08);
    expect(formatOklchCss(seed)).toMatch(/^oklch\(/);

    const roundTrip = oklchToHex(oklch.l, oklch.c, oklch.h);
    expect(computeWcagContrast(seed, roundTrip).ratio).toBeLessThan(1.05);

    const ramp = generateClientColorRamp(seed);
    expect(Object.keys(ramp)).toHaveLength(RAMP_STEPS.length);
    for (let i = 1; i < RAMP_STEPS.length; i += 1) {
      const prevStep = RAMP_STEPS[i - 1]!;
      const currStep = RAMP_STEPS[i]!;
      const prevL = hexToOklch(ramp[String(prevStep)]!).l;
      const currL = hexToOklch(ramp[String(currStep)]!).l;
      expect(prevL).toBeGreaterThan(currL);
    }
  });

  it('computes accurate WCAG ratios, APCA Lc scores, and flags low-contrast pairs', () => {
    expect(computeWcagContrast('#000000', '#ffffff').ratio).toBe(21);
    expect(computeWcagContrast('#000000', '#ffffff').level).toBe('AAA');

    const apcaLight = computeApcaContrast('#111318', '#ffffff');
    const apcaDark = computeApcaContrast('#f3f5f8', '#0b0d11');
    expect(apcaLight.lc).toBeGreaterThan(90);
    expect(apcaDark.lc).toBeLessThan(-90);
    expect(apcaDark.passBody).toBe(true);

    const healthyLight = evaluateSemanticContrastPairs(DEFAULT_LIGHT_SEMANTIC);
    const healthyDark = evaluateSemanticContrastPairs(DEFAULT_DARK_SEMANTIC);
    expect(healthyLight.every((p) => !p.lowContrast)).toBe(true);
    expect(healthyDark.every((p) => !p.lowContrast)).toBe(true);

    const broken = evaluateSemanticContrastPairs({
      ...DEFAULT_LIGHT_SEMANTIC,
      foreground: '#b8bcc4',
      background: '#ffffff',
    });
    const fgOnBg = broken.find((p) => p.id === 'foreground-on-background');
    expect(fgOnBg?.lowContrast).toBe(true);
  });

  it('imports and exports CSS Variables (:root) and Tailwind v4 @theme', () => {
    const starter = normalizePalettePayload(createStarterPalettePayload('#c86446'));
    const cssVars = exportPaletteAsCssVariables(starter);
    const twTheme = exportPaletteAsTailwindV4Theme(starter);

    expect(cssVars).toContain(':root {');
    expect(cssVars).toContain('--color-primary-500:');
    expect(cssVars).toContain('[data-theme="dark"]');
    expect(twTheme).toContain('@theme {');

    const reimported = normalizePalettePayload(parseImportedPaletteText(cssVars));
    expect(reimported.hasExplicitContent).toBe(true);
    expect(reimported.ramps.some((r) => r.id === 'primary')).toBe(true);
    expect(buildPaletteSummary(reimported).kind).toBe('palette');
  });
});

describe('LogoWorkbench matrix & mockup helpers', () => {
  it('normalizes 5x3 lockups x colorways matrix and selects best context mockup SVGs', () => {
    const markSvg = '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="24"/></svg>';
    const horizLightSvg = '<svg viewBox="0 0 180 48"><rect width="160" height="32"/></svg>';
    const faviconSvg = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';

    const payload = normalizeLogoPayload({
      brandName: 'Vibit',
      revision: 2,
      clearspaceRatio: 0.3,
      lockups: {
        mark: { full: { svg: markSvg } },
        horizontal: { 'mono-light': { svg: horizLightSvg } },
        favicon: { full: { svg: faviconSvg } },
      },
    });

    expect(Object.keys(payload.cells)).toHaveLength(15);
    expect(payload.populatedCount).toBe(3);
    expect(payload.cells[makeLogoCellKey('mark', 'full')]?.svg).toContain('<circle');
    expect(
      pickBestMockupSvg(payload, ['favicon', 'mark'], ['full']),
    ).toBe(faviconSvg);
    expect(
      pickBestMockupSvg(payload, ['horizontal', 'mark'], ['mono-light']),
    ).toBe(horizLightSvg);

    const roundTrip = normalizeLogoPayload(serializeLogoPayload(payload));
    expect(roundTrip.populatedCount).toBe(3);
    expect(buildLogoSummary(roundTrip)).toMatchObject({
      kind: 'logo',
      revision: 2,
    });
  });
});

describe('All 4 Workbench React components SSR smoke & UI states', () => {
  it('renders empty, populated, and locked read-only states cleanly for all 4 workbenches', () => {
    // Empty states
    expect(renderWorkbenchHtml(React.createElement(IconWorkbench, makeMockWorkbenchProps(null)))).toContain(
      'Icon Studio',
    );
    expect(renderWorkbenchHtml(React.createElement(FontWorkbench, makeMockWorkbenchProps(null)))).toContain(
      'Font Specimen',
    );
    expect(renderWorkbenchHtml(React.createElement(PaletteWorkbench, makeMockWorkbenchProps(null)))).toContain(
      'Perceptual Color',
    );
    expect(renderWorkbenchHtml(React.createElement(LogoWorkbench, makeMockWorkbenchProps(null)))).toContain(
      'Brand Mark',
    );

    // Populated & locked states
    const iconHtml = renderWorkbenchHtml(
      React.createElement(
        IconWorkbench,
        makeMockWorkbenchProps(
          {
            style: 'outline',
            revision: 1,
            icons: {
              'custom:compass': {
                svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>',
              },
            },
          },
          true,
        ),
      ),
    );
    expect(iconHtml).toContain('custom:compass');
    expect(iconHtml).toContain('read-only');

    const fontHtml = renderWorkbenchHtml(
      React.createElement(
        FontWorkbench,
        makeMockWorkbenchProps(
          {
            family: 'Vibit Sans',
            styles: [{ id: 'reg', styleName: 'Regular', weight: 400, coveredChars: ['A', 'B'] }],
          },
          true,
        ),
      ),
    );
    expect(fontHtml).toContain('Vibit Sans');
    expect(fontHtml).toContain('U+0041');

    const paletteHtml = renderWorkbenchHtml(
      React.createElement(
        PaletteWorkbench,
        makeMockWorkbenchProps(createStarterPalettePayload('#c86446'), true),
      ),
    );
    expect(paletteHtml).toContain('Brand Primary');
    expect(paletteHtml).toContain('WCAG');

    const logoHtml = renderWorkbenchHtml(
      React.createElement(
        LogoWorkbench,
        makeMockWorkbenchProps(
          {
            brandName: 'Vibit',
            lockups: {
              mark: {
                full: { svg: '<svg viewBox="0 0 32 32"><rect width="20" height="20"/></svg>' },
              },
            },
          },
          true,
        ),
      ),
    );
    expect(logoHtml).toContain('Vibit');
    expect(logoHtml).toContain('16×16 Favicon');
  });
});

describe('workbenches file-size and desktop-overlay guardrails', () => {
  it('keeps every non-test workbench source file <= 600 lines with zero raw global pointer listeners', () => {
    const files = collectWorkbenchSourceFiles(__dirname);
    expect(files.length).toBeGreaterThanOrEqual(16);

    const globalPointerListenerPattern =
      /(?:window|document)\.addEventListener\(\s*['"](?:pointerdown|mousedown|click)['"]/;

    for (const file of files) {
      const rel = path.relative(__dirname, file).split(path.sep).join('/');
      const src = fs.readFileSync(file, 'utf8');
      const lines = src.split(/\r?\n/);
      expect(lines.length, `${rel} exceeds 600 lines (${lines.length})`).toBeLessThanOrEqual(600);
      expect(
        globalPointerListenerPattern.test(src),
        `${rel} must not attach raw global pointer outside-dismiss listeners`,
      ).toBe(false);
      lines.forEach((line, idx) => {
        if (line.includes('fixed inset-0')) {
          expect(line, `${rel}:${idx + 1} missing ae-no-drag on fixed inset-0`).toContain(
            'ae-no-drag',
          );
        }
      });
    }
  });

  it('registers all 4 real custom workbenches in WorkbenchRegistry and round-trips daemon payload formats', () => {
    expect(getWorkbenchDescriptor('icon')).toMatchObject({
      isRegistered: true,
      Component: IconWorkbench,
    });
    expect(getWorkbenchDescriptor('font')).toMatchObject({
      isRegistered: true,
      Component: FontWorkbench,
    });
    expect(getWorkbenchDescriptor('palette')).toMatchObject({
      isRegistered: true,
      Component: PaletteWorkbench,
    });
    expect(getWorkbenchDescriptor('logo')).toMatchObject({
      isRegistered: true,
      Component: LogoWorkbench,
    });
    expect(getWorkbenchComponent('icon')).toBe(IconWorkbench);

    // Starter palette payload has array ramps (compatible with daemon paletteArtifactService) and empty starter UI
    const starterPal = createStarterTypedPayload('palette', 'Brand Palette');
    expect(Array.isArray(starterPal.payload.ramps)).toBe(true);
    expect(normalizePalettePayload(starterPal.payload).hasExplicitContent).toBe(false);

    // Daemon-shaped PaletteArtifactPayload (swatches array + semantic) round-trips cleanly
    const daemonPaletteNorm = normalizePalettePayload({
      schemaVersion: 1,
      ramps: [
        {
          id: 'primary',
          name: 'Primary',
          role: 'primary',
          seed: '#2563eb',
          swatches: [
            { step: 50, hex: '#eff6ff' },
            { step: 500, hex: '#2563eb' },
            { step: 950, hex: '#172554' },
          ],
        },
      ],
      semantic: {
        light: { ...DEFAULT_LIGHT_SEMANTIC, accent: '#2563eb' },
        dark: { ...DEFAULT_DARK_SEMANTIC, accent: '#60a5fa' },
      },
    });
    expect(daemonPaletteNorm.ramps[0]?.swatches['500']).toBe('#2563eb');
    expect(daemonPaletteNorm.semanticTokens.light.accent).toBe('#2563eb');

    // Daemon-shaped LogoArtifactPayload (nested variants[lockup][colorway]) round-trips cleanly
    const daemonLogoNorm = normalizeLogoPayload({
      schemaVersion: 1,
      brandName: 'Vibit',
      revision: 3,
      clearspaceRatio: 0.3,
      variants: {
        mark: {
          full: {
            current: 'ver-uuid-1',
            history: ['ver-uuid-1'],
            svg: '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#c86446"/></svg>',
          },
        },
      },
    });
    expect(daemonLogoNorm.populatedCount).toBe(1);
    expect(daemonLogoNorm.cells['mark:full']?.svg).toContain('<circle');
    const reserializedLogo = serializeLogoPayload(daemonLogoNorm);
    expect(reserializedLogo).toHaveProperty('variants.mark.full.current', 'ver-uuid-1');
  });
});

describe('workbench and daemon rule parity', () => {
  it('keeps stored icon version IDs restorable before previews load', () => {
    const { icons, candidates } = normalizeIconPayload({
      icons: { 'custom:one': {
        current: 'c', previous: 'b', history: ['a', 'b', 'c'], svg: '<svg><path d="M1 2"/></svg>',
      } },
    });
    expect(icons[0]?.history.map(v => v.versionId)).toEqual(['a', 'b', 'c']);
    expect(candidates).toHaveLength(0);
  });

  it('reads the desktop JSON download back without changing steps, themes or token names', () => {
    const original = normalizePalettePayload({
      ramps: [{ id: 'ink', seed: '#223344', swatches: { 95: '#ddeeff', 735: '#112233' } }],
      semantic: { light: { accent: '#bf6622' }, dark: { accent: '#fea968' } },
      customTokens: { borderFocus: { light: '#ffffff', dark: '#bbbbbb' } },
    });
    const download = JSON.stringify(serializePalettePayload(original));
    const restored = normalizePalettePayload(parseImportedPaletteText(download, normalizePalettePayload(null)));
    expect(restored.ramps).toEqual(original.ramps);
    expect(exportPaletteAsCssVariables(restored)).toEqual(exportPaletteAsCssVariables(original));
  });

  it('uses the same swatches, custom tokens, summary and accessibility results on both sides', () => {
    const seed = '#c86446';
    const canonical = normalizePaletteArtifactPayload({
      ramps: [{ id: 'brand', seed, swatches: generateColorRamp(seed, [100, 500, 700]) }],
      customTokens: { borderFocus: { light: '#ffffff', dark: '#bbbbbb' } },
    });
    const ui = normalizePalettePayload({ ...canonical });
    expect(buildPaletteSummary(ui)).toEqual(buildPaletteArtifactSummary(canonical));
    const starter = normalizePalettePayload(createStarterPalettePayload());
    expect(formatArtifactSummaryLine(buildPaletteSummary(starter))).toContain('3 ramps');
    expect(formatArtifactSummaryLine({ kind: 'palette', primaryColors: ['#fff'], tokenCount: 8 }))
      .not.toContain('ramp');
    expect(exportPaletteAsCssVariables(ui)).toEqual(exportPaletteTokensCss(canonical));
    expect(generateClientColorRamp(seed)).toEqual(
      Object.fromEntries(generateColorRamp(seed).map(({ step, hex }) => [step, hex])),
    );
    for (const fg of ['#667788', '#777777', '#d97757']) {
      expect(computeApcaContrast(fg, '#ffffff').passBody).toBe(sharedApca(fg, '#ffffff').bodyPass);
    }
  });
});
