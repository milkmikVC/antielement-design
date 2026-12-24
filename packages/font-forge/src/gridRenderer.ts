import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as fontkit from 'fontkit';
import type { FontkitCollection, FontkitFont } from 'fontkit';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { auditFontLicense } from './licenseAudit.js';
import type {
  BuiltinSkeletonId,
  CharsetPreset,
  FontGridMode,
  GridGeometrySpec,
  GridSpec,
  PreparedFontGrid,
  PrepareFontGridOptions,
} from './types.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PRESET_CHARS: Record<CharsetPreset, string[]> = {
  'latin-upper': [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ&!'],
  'latin-lower': [...'abcdefghijklmnopqrstuvwxyz.,'],
  'digits-punct': [...'0123456789.,:-()'],
};

const BUILTIN_SKELETON_FILES: Record<BuiltinSkeletonId, { file: string; defaultWeight?: number }> = {
  'inter-bold': { file: 'inter-latin.woff2', defaultWeight: 700 },
  'space-grotesk-bold': { file: 'space-grotesk-latin.woff2', defaultWeight: 700 },
  'plus-jakarta-sans-bold': { file: 'plus-jakarta-sans-latin.woff2', defaultWeight: 700 },
  'playfair-display-bold': { file: 'playfair-display-latin.woff2', defaultWeight: 700 },
  'instrument-serif': { file: 'instrument-serif-latin.woff2' },
};

let resvgInitPromise: Promise<void> | null = null;

function resolveResvgWasmPath(): string {
  const envPath = process.env.ANTIELEMENT_RESVG_WASM_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const packaged = path.join(resourcesPath, 'font-forge', 'resvg.wasm');
    if (fs.existsSync(packaged)) {
      return packaged;
    }
  }
  const sibling = path.join(__dirname, 'resvg.wasm');
  if (fs.existsSync(sibling)) {
    return sibling;
  }
  return require.resolve('@resvg/resvg-wasm/index_bg.wasm');
}

async function ensureResvgInitialized(): Promise<void> {
  if (!resvgInitPromise) {
    resvgInitPromise = (async () => {
      const wasmPath = resolveResvgWasmPath();
      const wasmBytes = fs.readFileSync(wasmPath);
      await initWasm(wasmBytes);
    })();
  }
  await resvgInitPromise;
}

export async function renderGridPng(svg: string): Promise<Buffer> {
  await ensureResvgInitialized();
  const renderer = new Resvg(svg);
  try {
    const image = renderer.render();
    try {
      return Buffer.from(image.asPng());
    } finally {
      image.free();
    }
  } finally {
    renderer.free();
  }
}

function resolveDefaultBuiltinFontsDir(): string {
  const envDir = process.env.ANTIELEMENT_BUILTIN_FONTS_DIR?.trim();
  if (envDir && fs.existsSync(envDir)) {
    return envDir;
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const packaged = path.join(resourcesPath, 'font-forge', 'skeletons');
    if (fs.existsSync(packaged)) {
      return packaged;
    }
  }
  // Works from packages/font-forge/src, packages/font-forge/dist, and bundled apps/desktop/out/main
  const candidates = [
    path.resolve(__dirname, '../../../apps/desktop/src/renderer/src/assets/fonts'),
    path.resolve(__dirname, '../../src/renderer/src/assets/fonts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

function isFontCollection(font: FontkitFont | FontkitCollection): font is FontkitCollection {
  return Array.isArray((font as FontkitCollection).fonts);
}

export function loadFontkitFace(buffer: Uint8Array, options?: { ttcIndex?: number; weight?: number }): FontkitFont {
  const created = fontkit.create(buffer);
  let face: FontkitFont;
  if (isFontCollection(created)) {
    const idx = options?.ttcIndex ?? 0;
    const picked = created.fonts[idx] ?? created.fonts[0];
    if (!picked) {
      throw new Error('Font collection contains no font faces.');
    }
    face = picked;
  } else {
    face = created;
  }

  if (options?.weight && face.variationAxes?.wght) {
    const axis = face.variationAxes.wght;
    const clamped = Math.max(axis.min, Math.min(axis.max, options.weight));
    face = face.getVariation({ wght: clamped });
  }
  return face;
}

export function isCjkChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  );
}

export function extractUniqueChars(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ch of Array.from(text)) {
    if (/\s/.test(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x21) continue;
    if (!seen.has(ch)) {
      seen.add(ch);
      out.push(ch);
    }
  }
  return out;
}

export function buildGridGeometry(mode: FontGridMode, charCount: number): GridGeometrySpec {
  if (mode === 'cjk') {
    if (charCount > 16) {
      throw new Error(
        `CJK grid supports at most 16 characters per 1:1 4x4 sheet (received ${charCount}). Split into multiple 16-character batches.`,
      );
    }
    return {
      width: 1600,
      height: 1600,
      aspectRatio: '1:1',
      cols: 4,
      rows: 4,
      marginX: 32,
      marginY: 32,
      cellWidth: 384,
      cellHeight: 384,
      emBoxPadding: 50,
    };
  }

  if (charCount <= 16) {
    return {
      width: 1600,
      height: 1600,
      aspectRatio: '1:1',
      cols: 4,
      rows: 4,
      marginX: 32,
      marginY: 32,
      cellWidth: 384,
      cellHeight: 384,
      capY: 94,
      baselineY: 290,
    };
  }

  if (charCount > 28) {
    throw new Error(
      `Latin grid supports at most 28 characters per 3:2 7x4 sheet (received ${charCount}). Split into multiple batches.`,
    );
  }

  return {
    width: 1800,
    height: 1200,
    aspectRatio: '3:2',
    cols: 7,
    rows: 4,
    marginX: 25,
    marginY: 24,
    cellWidth: 250,
    cellHeight: 288,
    capY: 70,
    baselineY: 218,
  };
}

function buildStylePromptTemplate(gridSpec: GridSpec, styleBrief?: string): string {
  const { mode, chars, geometry } = gridSpec;
  const rows: string[] = [];
  for (let r = 0; r < geometry.rows; r += 1) {
    const slice = chars.slice(r * geometry.cols, (r + 1) * geometry.cols);
    if (slice.length > 0) {
      rows.push(`  - Row ${r + 1}: ${slice.join(', ')}`);
    }
  }

  const direction =
    styleBrief?.trim() ||
    (mode === 'cjk'
      ? 'Contemporary high-contrast sculptural editorial display Songti (bold architectural verticals, crisp unbroken slender horizontals, sharp triangular knife-cut finials, balanced optical weight)'
      : 'Original high-contrast sculptural flared editorial display serif (authoritative vertical stems, crisp slender crossbars, subtle concave flared chisel terminals, expressive curves)');

  const guideInstructions =
    mode === 'cjk'
      ? 'Keep the exact pale-cyan outer grid lines (#A8DFF2) and pale-pink inner square em-box guides (#F3C0CC) in their original positions. Center every character strictly inside its pale-pink square without touching any pale-cyan border.'
      : 'Keep the exact pale-cyan cell grid lines (#A8DFF2) and pale-pink cap-height & baseline guides (#F6D8E0 / #F2B8C6) in their original positions. Center every glyph horizontally in its cell, resting cleanly on the pale-pink baseline and aligning cleanly to the pale-pink cap-height guide without touching any pale-cyan border.';

  return [
    `Edit this ${geometry.aspectRatio} ${geometry.cols}x${geometry.rows} typeface specimen grid using aspect ratio ${geometry.aspectRatio} to redesign ALL ${chars.length} glyphs into a single cohesive, original custom display typeface.`,
    '',
    `Style Direction (abstract typographic traits only — do NOT imitate or clone any trademarked commercial font):`,
    `- ${direction}`,
    '',
    `Exact character mapping (keep every glyph in its exact original cell):`,
    ...rows,
    '',
    'Strict vector-extraction & consistency rules:',
    '1. Every glyph must share identical stroke weight, contrast ratio, terminal language, and optical rhythm across all rows.',
    '2. Render 100% flat solid pure jet black (#000000) fills ONLY on a pure flat white (#FFFFFF) background. NO gradients, NO shadows, NO 3D shading, NO paper texture, NO grain, NO extra labels.',
    '3. Keep all enclosed counters/holes clean, open, and clearly separated so automated Bezier vectorization stays razor-sharp.',
    `4. ${guideInstructions}`,
  ].join('\n');
}

/**
 * Generates an aligned cyan/pink specimen grid PNG + GridSpec + copyright-safe prompt template
 * from a SIL OFL built-in preset or user-provided skeleton font.
 */
export async function prepareFontGrid(options: PrepareFontGridOptions = {}): Promise<PreparedFontGrid> {
  let fontBuffer: Uint8Array;
  let sourceType: GridSpec['skeleton']['sourceType'];
  let presetId: BuiltinSkeletonId | undefined;
  let targetWeight = options.weight;

  if (options.fontBuffer) {
    fontBuffer = options.fontBuffer;
    sourceType = 'custom-buffer';
  } else if (options.fontPath) {
    fontBuffer = fs.readFileSync(options.fontPath);
    sourceType = 'custom-file';
  } else {
    presetId = options.skeletonPreset ?? 'inter-bold';
    const presetMeta = BUILTIN_SKELETON_FILES[presetId];
    const fontsDir = options.builtinFontsDir ?? resolveDefaultBuiltinFontsDir();
    const resolved = path.join(fontsDir, presetMeta.file);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Built-in SIL OFL skeleton font not found at "${resolved}".`);
    }
    fontBuffer = fs.readFileSync(resolved);
    sourceType = 'builtin-ofl';
    targetWeight = targetWeight ?? presetMeta.defaultWeight;
  }

  const face = loadFontkitFace(fontBuffer, {
    ttcIndex: options.ttcIndex,
    weight: targetWeight,
  });
  const licenseAudit = auditFontLicense(face);

  if (sourceType !== 'builtin-ofl' && licenseAudit.status === 'commercial-risk' && !options.allowCommercialRisk) {
    throw new Error(
      `Blocked commercial-risk skeleton font "${licenseAudit.fullName}": ${licenseAudit.warnings.join(' ')} ` +
        'Switch to a built-in SIL OFL skeleton preset or pass allowCommercialRisk: true after explicit user confirmation.',
    );
  }

  const chars = options.customText
    ? extractUniqueChars(options.customText)
    : [...PRESET_CHARS[options.charsetPreset ?? 'latin-upper']];

  if (chars.length === 0) {
    throw new Error('Character list is empty; provide charsetPreset or non-empty customText.');
  }

  const mode: FontGridMode = options.mode ?? (chars.some(isCjkChar) ? 'cjk' : 'latin');
  const geometry = buildGridGeometry(mode, chars.length);

  // Calibrate glyph scaling cleanly inside the cell
  let scale: number;
  if (mode === 'latin') {
    const targetCap = (geometry.baselineY ?? 218) - (geometry.capY ?? 70);
    const refGlyph = face.hasGlyphForCodePoint(0x48) ? face.glyphForCodePoint(0x48) : null; // 'H'
    const refCap =
      refGlyph && refGlyph.bbox.maxY > refGlyph.bbox.minY
        ? refGlyph.bbox.maxY - Math.max(0, refGlyph.bbox.minY)
        : face.capHeight || face.unitsPerEm * 0.72;
    scale = targetCap / refCap;
  } else {
    const innerEm = geometry.cellWidth - 2 * (geometry.emBoxPadding ?? 50);
    scale = (innerEm * 0.92) / face.unitsPerEm;
  }

  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${geometry.width}" height="${geometry.height}" viewBox="0 0 ${geometry.width} ${geometry.height}">`,
    `<rect x="0" y="0" width="${geometry.width}" height="${geometry.height}" fill="#FFFFFF"/>`,
  ];

  // Draw pale-pink internal guides first (behind glyphs and cyan borders)
  if (mode === 'latin') {
    const capY = geometry.capY ?? 70;
    const baseY = geometry.baselineY ?? 218;
    const xEnd = geometry.width - geometry.marginX;
    for (let r = 0; r < geometry.rows; r += 1) {
      const rowTop = geometry.marginY + r * geometry.cellHeight;
      svgParts.push(
        `<line x1="${geometry.marginX}" y1="${rowTop + capY}" x2="${xEnd}" y2="${rowTop + capY}" stroke="#F6D8E0" stroke-width="2"/>`,
      );
      svgParts.push(
        `<line x1="${geometry.marginX}" y1="${rowTop + baseY}" x2="${xEnd}" y2="${rowTop + baseY}" stroke="#F2B8C6" stroke-width="2"/>`,
      );
    }
  } else {
    const pad = geometry.emBoxPadding ?? 50;
    const innerSize = geometry.cellWidth - 2 * pad;
    for (let r = 0; r < geometry.rows; r += 1) {
      for (let c = 0; c < geometry.cols; c += 1) {
        const bx = geometry.marginX + c * geometry.cellWidth + pad;
        const by = geometry.marginY + r * geometry.cellHeight + pad;
        svgParts.push(
          `<rect x="${bx}" y="${by}" width="${innerSize}" height="${innerSize}" fill="none" stroke="#F3C0CC" stroke-width="2"/>`,
        );
      }
    }
  }

  // Draw pale-cyan outer cell grid
  const gridRight = geometry.marginX + geometry.cols * geometry.cellWidth;
  const gridBottom = geometry.marginY + geometry.rows * geometry.cellHeight;
  for (let c = 0; c <= geometry.cols; c += 1) {
    const x = geometry.marginX + c * geometry.cellWidth;
    svgParts.push(
      `<line x1="${x}" y1="${geometry.marginY}" x2="${x}" y2="${gridBottom}" stroke="#A8DFF2" stroke-width="2"/>`,
    );
  }
  for (let r = 0; r <= geometry.rows; r += 1) {
    const y = geometry.marginY + r * geometry.cellHeight;
    svgParts.push(
      `<line x1="${geometry.marginX}" y1="${y}" x2="${gridRight}" y2="${y}" stroke="#A8DFF2" stroke-width="2"/>`,
    );
  }

  // Render every glyph vector path into its cell (fontkit paths are y-up, SVG is y-down)
  const missingSkeletonChars: string[] = [];
  for (let idx = 0; idx < chars.length; idx += 1) {
    const ch = chars[idx]!;
    const cp = ch.codePointAt(0);
    if (cp === undefined || !face.hasGlyphForCodePoint(cp)) {
      missingSkeletonChars.push(ch);
      continue;
    }

    const glyph = face.glyphForCodePoint(cp);
    const d = glyph.path.toSVG();
    if (!d) {
      missingSkeletonChars.push(ch);
      continue;
    }

    const row = Math.floor(idx / geometry.cols);
    const col = idx % geometry.cols;
    const cellX = geometry.marginX + col * geometry.cellWidth;
    const cellY = geometry.marginY + row * geometry.cellHeight;
    const bbox = glyph.bbox;
    const glyphCenterX = (bbox.minX + bbox.maxX) / 2;

    // Prevent ultra-wide glyphs (like W/M) from approaching cyan cell dividers
    const maxGlyphWidthPx = geometry.cellWidth - 38;
    const naturalWidthPx = (bbox.maxX - bbox.minX) * scale;
    const effectiveScale =
      naturalWidthPx > maxGlyphWidthPx && naturalWidthPx > 0
        ? scale * (maxGlyphWidthPx / naturalWidthPx)
        : scale;

    const tx = cellX + geometry.cellWidth / 2 - glyphCenterX * effectiveScale;
    let ty: number;
    if (mode === 'latin') {
      ty = cellY + (geometry.baselineY ?? 218);
    } else {
      const glyphCenterY = (bbox.minY + bbox.maxY) / 2;
      ty = cellY + geometry.cellHeight / 2 + glyphCenterY * effectiveScale;
    }

    svgParts.push(
      `<path d="${d}" fill="#000000" transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${effectiveScale.toFixed(5)} ${(-effectiveScale).toFixed(5)})"/>`,
    );
  }

  svgParts.push('</svg>');

  if (missingSkeletonChars.length === chars.length) {
    throw new Error(
      `Skeleton font "${licenseAudit.fullName}" has no glyphs for any requested character (${chars.slice(0, 8).join('')}). ` +
        (mode === 'cjk'
          ? 'Built-in presets are Latin-only; pass an open-source CJK font (e.g. Noto Sans SC / MiSans) via fontPath.'
          : 'Choose a skeleton preset or font file that covers the requested character set.'),
    );
  }

  const svgString = svgParts.join('\n');

  await ensureResvgInitialized();
  const rendered = new Resvg(svgString, {
    fitTo: { mode: 'original' },
  }).render();
  const pngBuffer = Buffer.from(rendered.asPng());

  const gridSpec: GridSpec = {
    schemaVersion: 1,
    mode,
    chars,
    geometry,
    skeleton: {
      sourceType,
      presetId,
      fontFamily: licenseAudit.fontFamily,
      fullName: licenseAudit.fullName,
      licenseAudit,
    },
  };

  return {
    pngBuffer,
    svgString,
    gridSpec,
    promptTemplate: buildStylePromptTemplate(gridSpec, options.styleBrief),
    missingSkeletonChars,
  };
}
