import crypto from 'node:crypto';
import * as fontkit from 'fontkit';
import type { FontkitFont } from 'fontkit';
import svg2ttf from 'svg2ttf';
import wawoff2 from 'wawoff2';
import { detectGridLayout } from './gridDetector.js';
import { decodeImageBuffer, extractGuideFreeInkChannel } from './imageCodec.js';
import { buildDerivedLicenseText } from './licenseAudit.js';
import { patchTtfBinary, type BinaryKernPair } from './ttfPatch.js';
import type {
  CompiledFontResult,
  CompiledGlyphRecord,
  CompileFontOptions,
  GlyphCompileMetric,
  GlyphSourceMeta,
  Point2D,
} from './types.js';
import {
  contourToSvgPath,
  mapContourPoints,
  pointInPolygon,
  reverseContour,
  signedArea,
  vectorizeInkCell,
  type VectorContour,
} from './vectorizer.js';

const UPM = 1000;
const LATIN_CAP_UPM = 720;
const LATIN_ASCENT = 820;
const LATIN_DESCENT = -200;

const CJK_EM_VISUAL = 860;
const CJK_ASCENT = 880;
const CJK_DESCENT = -120;
const CJK_CX = 500;
const CJK_CY = 380;

const LATIN_SIDEBEARINGS: Record<string, [number, number]> = {
  A: [22, 22], B: [52, 40], C: [42, 36], D: [52, 42], E: [52, 38], F: [52, 32], G: [42, 42],
  H: [54, 54], I: [56, 56], J: [28, 48], K: [52, 26], L: [52, 26], M: [48, 48], N: [50, 50],
  O: [40, 40], P: [52, 34], Q: [40, 40], R: [52, 30], S: [38, 38], T: [26, 26], U: [46, 46],
  V: [22, 22], W: [22, 22], X: [26, 26], Y: [22, 22], Z: [36, 36], '&': [40, 36], '!': [62, 62],
};

const LATIN_FLAT_BOTTOM = new Set([...'ABDEFHIKLMNPRTXYZ']);

const DISPLAY_KERN_PAIRS: Array<[string, string, number]> = [
  // Positive `k` pulls glyphs closer together (written as `-k` in TrueType `kern` table)
  ['A', 'V', 55], ['V', 'A', 55], ['A', 'W', 45], ['W', 'A', 45],
  ['A', 'Y', 60], ['Y', 'A', 60], ['A', 'T', 50], ['T', 'A', 50],
  ['L', 'T', 55], ['L', 'V', 55], ['L', 'W', 45], ['L', 'Y', 60],
  ['F', 'A', 50], ['P', 'A', 50], ['T', 'O', 30], ['O', 'T', 25],
  ['T', 'Y', 20], ['Y', 'O', 30], ['W', 'E', 20], ['W', 'O', 25],
  ['A', 'C', 22], ['A', 'G', 22], ['A', 'O', 24], ['A', 'Q', 24],
  ['V', 'O', 30], ['O', 'V', 25], ['R', 'O', 15], ['K', 'O', 20],
  ['N', 'A', 22], ['A', 'N', 18], ['E', 'L', 10], ['L', 'E', 12],
  ['A', 'F', 15], ['F', 'O', 25], ['R', 'M', 10], ['M', 'A', 20],
];

function styleNameForWeight(weightClass: number): string {
  const rounded = Math.max(100, Math.min(900, Math.round(weightClass)));
  const standard: Record<number, string> = {
    100: 'Thin',
    200: 'ExtraLight',
    300: 'Light',
    400: 'Regular',
    500: 'Medium',
    600: 'SemiBold',
    700: 'Bold',
    800: 'ExtraBold',
    900: 'Black',
  };
  return standard[rounded] ?? `W${rounded}`;
}

export function inferStyleMetrics(
  styleName?: string,
  explicitWeight?: number,
): { resolvedStyleName: string; weightClass: number; cssStyle: 'normal' | 'italic'; isItalic: boolean } {
  const rawStyle = styleName?.trim() ?? '';
  const hasExplicitWeight = typeof explicitWeight === 'number' && Number.isFinite(explicitWeight);
  const resolvedStyleName = rawStyle || (hasExplicitWeight ? styleNameForWeight(explicitWeight!) : 'Regular');
  const lower = resolvedStyleName.toLowerCase();
  const isItalic = /\b(italic|oblique)\b/.test(lower);
  let weightClass = hasExplicitWeight ? explicitWeight! : undefined;
  if (typeof weightClass !== 'number') {
    if (/thin|hairline/.test(lower)) weightClass = 100;
    else if (/extra[\s-]?light|ultra[\s-]?light/.test(lower)) weightClass = 200;
    else if (/\blight\b/.test(lower)) weightClass = 300;
    else if (/semi[\s-]?bold|demi[\s-]?bold/.test(lower)) weightClass = 600;
    else if (/extra[\s-]?bold|ultra[\s-]?bold/.test(lower)) weightClass = 800;
    else if (/black|heavy/.test(lower)) weightClass = 900;
    else if (/\bbold\b/.test(lower)) weightClass = 700;
    else if (/medium/.test(lower)) weightClass = 500;
    else weightClass = 400;
  }
  weightClass = Math.max(100, Math.min(900, Math.round(weightClass)));
  return {
    resolvedStyleName,
    weightClass,
    cssStyle: isItalic ? 'italic' : 'normal',
    isItalic,
  };
}

export function buildPostscriptName(familyName: string, styleName: string): string {
  const trimmedFamily = familyName.trim();
  const trimmedStyle = styleName.trim() || 'Regular';
  const asciiFamily = trimmedFamily.replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  const asciiStyle = trimmedStyle.replace(/[^A-Za-z0-9]/g, '').slice(0, 16) || 'Regular';
  // Only omit the hash when stripping non-alphanumerics and length clamping lose zero information
  // (e.g. "Weights" + "Bold" -> "Weights-Bold"). Any spaces ("Demo Sans" vs "DemoSans"),
  // punctuation ("Demo_Sans"), non-ASCII ("晨雾"), or truncation appends a deterministic hash
  // so distinct names never collide on their installable PostScript name.
  const familyLossless = asciiFamily.length > 0 && asciiFamily === trimmedFamily;
  const styleLossless = asciiStyle.length > 0 && asciiStyle === trimmedStyle;
  if (!familyLossless || !styleLossless) {
    const hash = crypto
      .createHash('sha256')
      .update(`${trimmedFamily}\0${trimmedStyle}`)
      .digest('hex')
      .slice(0, 8);
    return `${asciiFamily || 'NanoFont'}_${hash}-${asciiStyle}`.slice(0, 62);
  }
  return `${asciiFamily}-${asciiStyle}`.slice(0, 62);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function encodeUnicodeAttr(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp >= 0x20 && cp <= 0x7e && ch !== '&' && ch !== '"' && ch !== '<' && ch !== '>') {
    return ch;
  }
  return `&#x${cp.toString(16).toUpperCase()};`;
}

function glyphNameForChar(ch: string): string {
  const map: Record<string, string> = {
    ' ': 'space',
    '&': 'ampersand',
    '!': 'exclam',
    '.': 'period',
    ',': 'comma',
    ':': 'colon',
    '-': 'hyphen',
    '–': 'endash',
    '—': 'emdash',
    '·': 'periodcentered',
    "'": 'quotesingle',
    '’': 'quoteright',
    '(': 'parenleft',
    ')': 'parenright',
    '\u3000': 'ideographicspace',
  };
  if (map[ch]) return map[ch]!;
  if (/^[A-Za-z0-9]$/.test(ch)) return ch;
  const cp = ch.codePointAt(0) ?? 0;
  return `uni${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

function normalizeWindingForTrueType(contours: VectorContour[]): {
  normalized: VectorContour[];
  holeCount: number;
} {
  // Outer contours (even depth) -> CW (signedArea < 0 in y-up).
  // Inner holes (odd depth)     -> CCW (signedArea > 0 in y-up).
  const normalized: VectorContour[] = [];
  let holeCount = 0;

  for (let i = 0; i < contours.length; i += 1) {
    const ci = contours[i]!;
    const testPt = ci.polygon[0] ?? ci.start;
    let depth = 0;
    for (let j = 0; j < contours.length; j += 1) {
      if (i === j) continue;
      if (pointInPolygon(testPt, contours[j]!.polygon)) {
        depth += 1;
      }
    }
    const isHole = depth % 2 === 1;
    if (isHole) holeCount += 1;
    const area = signedArea(ci.polygon);
    const isCw = area < 0;
    const wantCw = !isHole;
    normalized.push(wantCw === isCw ? ci : reverseContour(ci));
  }

  return { normalized, holeCount };
}

function computeContoursBBox(contours: VectorContour[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of contours) {
    for (const p of c.polygon) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return { minX, minY, maxX, maxY };
}

function diamondPath(cx: number, cy: number, rx: number, ry: number): string {
  return `M${cx} ${cy + ry}L${cx + rx} ${cy}L${cx} ${cy - ry}L${cx - rx} ${cy}Z`;
}

function rectPath(x0: number, y0: number, x1: number, y1: number): string {
  return `M${x0} ${y0}L${x0} ${y1}L${x1} ${y1}L${x1} ${y0}Z`;
}

interface BuiltSvgGlyph {
  char: string;
  glyphName: string;
  advanceWidth: number;
  d: string;
}

/**
 * Compiles a Nano Banana 3 (or any image-editor) grid image into real binary `.ttf` + `.woff2`
 * font files with automatic guide detection, fallback alignment, sub-pixel Bezier vectorization,
 * TrueType winding verification, style/weight metadata, real binary `kern` table, and optional
 * multi-batch glyph merging.
 */
export async function compileFontFromGrid(options: CompileFontOptions): Promise<CompiledFontResult> {
  const { gridSpec } = options;
  const familyName = options.familyName.trim();
  if (!familyName) {
    throw new Error('familyName is required.');
  }

  const { resolvedStyleName: styleName, weightClass, cssStyle, isItalic } = inferStyleMetrics(
    options.styleName,
    options.weightClass,
  );
  const postscriptName = buildPostscriptName(familyName, styleName);
  const currentSourceMeta: GlyphSourceMeta = {
    fontFamily: gridSpec.skeleton.fontFamily,
    fullName: gridSpec.skeleton.fullName,
    licenseStatus: gridSpec.skeleton.licenseAudit.status,
    detectedLicense: gridSpec.skeleton.licenseAudit.detectedLicense,
    copyright: gridSpec.skeleton.licenseAudit.copyright,
    licenseURL: gridSpec.skeleton.licenseAudit.licenseURL,
  };

  const image = decodeImageBuffer(options.gridImageBuffer);
  const alignment = detectGridLayout(image, gridSpec);
  const warnings = [...alignment.warnings];

  const isCjk = gridSpec.mode === 'cjk';
  const vecOpts = {
    upscale: options.vectorize?.upscale ?? 3,
    inkThreshold: options.vectorize?.inkThreshold ?? (isCjk ? 138 : 136),
    blurSigma: options.vectorize?.blurSigma ?? (isCjk ? 0.65 : 0.75),
    cornerAngleDeg: options.vectorize?.cornerAngleDeg ?? (isCjk ? 42 : 46),
    fitError: options.vectorize?.fitError ?? (isCjk ? 0.55 : 0.65),
    minAreaPx: options.vectorize?.minAreaPx,
  };

  interface RawCellExtraction {
    char: string;
    row: number;
    col: number;
    contours: VectorContour[];
    cellCropY0: number;
    widthUp: number;
    heightUp: number;
    upscale: number;
  }

  const extractions: RawCellExtraction[] = [];
  const trimPad = isCjk ? 5 : 4;

  for (let idx = 0; idx < gridSpec.chars.length; idx += 1) {
    const char = gridSpec.chars[idx]!;
    const row = Math.floor(idx / gridSpec.geometry.cols);
    const col = idx % gridSpec.geometry.cols;
    const x0 = (alignment.verticalLines[col] ?? 0) + trimPad;
    const y0 = (alignment.horizontalLines[row] ?? 0) + trimPad;
    const x1 = (alignment.verticalLines[col + 1] ?? image.width) - trimPad;
    const y1 = (alignment.horizontalLines[row + 1] ?? image.height) - trimPad;

    const ink = extractGuideFreeInkChannel(image, x0, y0, x1, y1);
    const traced = vectorizeInkCell(ink.data, ink.width, ink.height, vecOpts);
    extractions.push({
      char,
      row,
      col,
      contours: traced.contours,
      cellCropY0: y0,
      widthUp: traced.widthUp,
      heightUp: traced.heightUp,
      upscale: traced.upscale,
    });
  }

  // Calibrate font-unit scale from detected metrics
  let scale: number;
  if (!isCjk) {
    const flatCaps = extractions.filter((e) => /^[EFHILMNTZ]$/.test(e.char) && e.contours.length > 0);
    const hCell = extractions.find((e) => e.char === 'H' && e.contours.length > 0);
    let refHeightUp = 0;
    if (hCell) {
      const bb = computeContoursBBox(hCell.contours);
      refHeightUp = bb.maxY - bb.minY;
    } else if (flatCaps.length > 0) {
      const heights = flatCaps
        .map((e) => {
          const bb = computeContoursBBox(e.contours);
          return bb.maxY - bb.minY;
        })
        .sort((a, b) => a - b);
      refHeightUp = heights[Math.floor(heights.length / 2)] ?? 0;
    }
    if (refHeightUp <= 10) {
      const avgCapPx =
        alignment.baseLines && alignment.capLines
          ? alignment.baseLines.reduce((acc, b, i) => acc + (b - (alignment.capLines?.[i] ?? 0)), 0) /
            Math.max(1, alignment.baseLines.length)
          : ((gridSpec.geometry.baselineY ?? 218) - (gridSpec.geometry.capY ?? 70)) *
            (image.height / gridSpec.geometry.height);
      refHeightUp = Math.max(20, avgCapPx * vecOpts.upscale);
    }
    scale = LATIN_CAP_UPM / refHeightUp;
  } else {
    const avgCellPx =
      ((alignment.verticalLines[gridSpec.geometry.cols] ?? image.width) - (alignment.verticalLines[0] ?? 0)) /
      gridSpec.geometry.cols;
    const emRatio =
      (gridSpec.geometry.cellWidth - 2 * (gridSpec.geometry.emBoxPadding ?? 50)) /
      gridSpec.geometry.cellWidth;
    const emPxUp = Math.max(20, avgCellPx * emRatio * vecOpts.upscale);
    scale = CJK_EM_VISUAL / emPxUp;
  }

  // Seed with any non-synthesized base glyphs from previous batches (multi-batch merge)
  const realGlyphsByChar = new Map<string, CompiledGlyphRecord>();
  for (const bg of options.baseGlyphs ?? []) {
    if (!bg || bg.synthesized || !bg.d || !bg.char) continue;
    realGlyphsByChar.set(bg.char, { ...bg, synthesized: false });
  }

  const glyphMetrics: GlyphCompileMetric[] = [];
  const missingChars: string[] = [];
  const emptyCellChars: string[] = [];
  let newValidCount = 0;

  for (const item of extractions) {
    const cellWarnings: string[] = [];
    const gname = glyphNameForChar(item.char);
    const cp = item.char.codePointAt(0) ?? 0;

    if (item.contours.length === 0) {
      emptyCellChars.push(item.char);
      const preservedPrev = realGlyphsByChar.get(item.char);
      if (preservedPrev) {
        // Previous batch already supplied a valid outline for this char and it remains in the compiled font.
        const msg = `Glyph "${item.char}" produced 0 contours in this grid image; kept the existing glyph from the previous version.`;
        cellWarnings.push(msg);
        warnings.push(msg);
        glyphMetrics.push({
          char: item.char,
          unicode: cp,
          glyphName: preservedPrev.glyphName,
          contourCount: 0,
          holeCount: 0,
          advanceWidth: preservedPrev.advanceWidth,
          bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
          warnings: cellWarnings,
        });
        continue;
      }
      // Do NOT emit an invisible blank glyph into cmap — omit it so CSS falls back cleanly!
      missingChars.push(item.char);
      const msg = `Glyph "${item.char}" produced 0 contours (empty or faint cell) and was omitted from cmap so fallback fonts can render it.`;
      cellWarnings.push(msg);
      warnings.push(msg);
      glyphMetrics.push({
        char: item.char,
        unicode: cp,
        glyphName: gname,
        contourCount: 0,
        holeCount: 0,
        advanceWidth: 0,
        bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        warnings: cellWarnings,
      });
      continue;
    }

    let fontContours: VectorContour[];
    let advanceWidth: number;

    if (!isCjk) {
      const basePx = alignment.baseLines?.[item.row] ?? item.cellCropY0 + (item.heightUp / item.upscale) * 0.78;
      const baseLocalUp = (basePx - item.cellCropY0) * item.upscale;

      const rawFont = item.contours.map((c) =>
        mapContourPoints(c, (p): Point2D => ({
          x: p.x * scale,
          y: (baseLocalUp - p.y) * scale,
        })),
      );
      const rawBb = computeContoursBBox(rawFont);
      const [lsb, rsb] = LATIN_SIDEBEARINGS[item.char] ?? [42, 42];
      const ySnap = LATIN_FLAT_BOTTOM.has(item.char) && Math.abs(rawBb.minY) < 28 ? -rawBb.minY : 0;

      fontContours = rawFont.map((c) =>
        mapContourPoints(c, (p): Point2D => ({
          x: p.x - rawBb.minX + lsb,
          y: p.y + ySnap,
        })),
      );
      advanceWidth = Math.max(180, Math.round(rawBb.maxX - rawBb.minX + lsb + rsb));
    } else {
      const cxUp = item.widthUp / 2;
      const cyUp = item.heightUp / 2;
      fontContours = item.contours.map((c) =>
        mapContourPoints(c, (p): Point2D => ({
          x: CJK_CX + (p.x - cxUp) * scale,
          y: CJK_CY - (p.y - cyUp) * scale,
        })),
      );
      advanceWidth = UPM;
    }

    const { normalized, holeCount } = normalizeWindingForTrueType(fontContours);
    const finalBb = computeContoursBBox(normalized);
    const pathD = normalized.map(contourToSvgPath).join(' ');

    newValidCount += 1;
    realGlyphsByChar.set(item.char, {
      char: item.char,
      glyphName: gname,
      advanceWidth,
      d: pathD,
      mode: gridSpec.mode,
      synthesized: false,
      source: currentSourceMeta,
    });

    glyphMetrics.push({
      char: item.char,
      unicode: cp,
      glyphName: gname,
      contourCount: normalized.length,
      holeCount,
      advanceWidth,
      bbox: {
        minX: Math.round(finalBb.minX),
        minY: Math.round(finalBb.minY),
        maxX: Math.round(finalBb.maxX),
        maxY: Math.round(finalBb.maxY),
      },
      warnings: cellWarnings,
    });
  }

  if (newValidCount === 0) {
    throw new Error(
      `No valid glyph contours were extracted from the grid image (${emptyCellChars.length}/${gridSpec.chars.length} cells empty: ${emptyCellChars.slice(0, 12).join('')}). ` +
        'Check that the generated image contains crisp black glyphs aligned inside the cells before compiling.',
    );
  }

  const compiledGlyphs = Array.from(realGlyphsByChar.values());
  const coveredChars = compiledGlyphs.map((g) => g.char);
  const hasAnyCjk = compiledGlyphs.some((g) => g.mode === 'cjk');
  const hasAnyLatin = compiledGlyphs.some((g) => g.mode === 'latin');

  // Assemble final SVG glyph list: real glyphs + optional lowercase fallback + matching punctuation
  const builtGlyphs: BuiltSvgGlyph[] = compiledGlyphs.map((g) => ({
    char: g.char,
    glyphName: g.glyphName,
    advanceWidth: g.advanceWidth,
    d: g.d,
  }));
  const presentChars = new Set<string>(coveredChars);

  const hasAllUpper = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].every((ch) => presentChars.has(ch));
  const hasRealLower = [...'abcdefghijklmnopqrstuvwxyz'].some((ch) => presentChars.has(ch));
  const mapLower = options.mapLowercaseToUppercase ?? (hasAnyLatin && hasAllUpper && !hasRealLower);
  if (mapLower) {
    for (const upper of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const lower = upper.toLowerCase();
      if (presentChars.has(lower)) continue;
      const src = realGlyphsByChar.get(upper);
      if (!src) continue;
      presentChars.add(lower);
      builtGlyphs.push({
        char: lower,
        glyphName: lower,
        advanceWidth: src.advanceWidth,
        d: src.d,
      });
    }
  }

  const synthPunct = options.synthesizePunctuation ?? true;
  const addGlyphIfMissing = (char: string, advanceWidth: number, d: string) => {
    if (presentChars.has(char)) return;
    presentChars.add(char);
    builtGlyphs.push({ char, glyphName: glyphNameForChar(char), advanceWidth, d });
  };

  addGlyphIfMissing(' ', hasAnyCjk && !hasAnyLatin ? 330 : 260, '');
  if (hasAnyCjk) {
    addGlyphIfMissing('\u3000', 1000, '');
  }
  if (synthPunct) {
    addGlyphIfMissing(
      '·',
      hasAnyCjk && !hasAnyLatin ? 500 : 240,
      diamondPath(hasAnyCjk && !hasAnyLatin ? 250 : 120, hasAnyCjk && !hasAnyLatin ? 380 : 355, 50, 50),
    );
    if (hasAnyLatin) {
      addGlyphIfMissing('.', 220, diamondPath(110, 56, 52, 54));
      addGlyphIfMissing(',', 220, 'M110 112L160 56L95 -90L62 -72L92 16L60 56Z');
      addGlyphIfMissing(':', 220, `${diamondPath(110, 120, 50, 52)} ${diamondPath(110, 460, 50, 52)}`);
      addGlyphIfMissing('-', 360, rectPath(45, 330, 315, 382));
      addGlyphIfMissing('–', 560, rectPath(45, 332, 515, 380));
      addGlyphIfMissing('—', 760, rectPath(45, 332, 715, 380));
      addGlyphIfMissing("'", 210, diamondPath(105, 650, 40, 62));
      addGlyphIfMissing('’', 210, diamondPath(105, 650, 40, 62));
    }
  }

  const ascent = hasAnyCjk ? CJK_ASCENT : LATIN_ASCENT;
  const descent = hasAnyCjk ? CJK_DESCENT : LATIN_DESCENT;
  const defaultAdv = hasAnyCjk && !hasAnyLatin ? 1000 : 650;
  const fullName = styleName.toLowerCase() === 'regular' ? familyName : `${familyName} ${styleName}`;

  const notdefD =
    hasAnyCjk && !hasAnyLatin
      ? 'M100 -40L100 800L900 800L900 -40ZM160 20L840 20L840 740L160 740Z'
      : 'M60 0L60 700L440 700L440 0ZM110 50L390 50L390 650L110 650Z';

  const xmlLines: string[] = [
    '<?xml version="1.0" standalone="no"?>',
    '<svg xmlns="http://www.w3.org/2000/svg">',
    '<defs>',
    `<font id="${escapeXmlAttr(postscriptName)}" horiz-adv-x="${defaultAdv}">`,
    `<font-face font-family="${escapeXmlAttr(familyName)}" font-style="${escapeXmlAttr(styleName)}" font-weight="${weightClass}" font-stretch="normal" units-per-em="${UPM}" ascent="${ascent}" descent="${descent}" cap-height="${hasAnyCjk && !hasAnyLatin ? 760 : LATIN_CAP_UPM}" x-height="${hasAnyCjk && !hasAnyLatin ? 760 : LATIN_CAP_UPM}" />`,
    `<missing-glyph horiz-adv-x="${hasAnyCjk && !hasAnyLatin ? 1000 : 500}" d="${notdefD}" />`,
  ];

  for (const g of builtGlyphs) {
    xmlLines.push(
      `<glyph glyph-name="${escapeXmlAttr(g.glyphName)}" unicode="${encodeUnicodeAttr(g.char)}" horiz-adv-x="${g.advanceWidth}" d="${g.d}" />`,
    );
  }

  // Keep <hkern> in SVG source for readability AND write real binary `kern` table below
  const resolvedKernChars: Array<[string, string, number]> = [];
  if (hasAnyLatin) {
    for (const [u1, u2, k] of DISPLAY_KERN_PAIRS) {
      if (presentChars.has(u1) && presentChars.has(u2)) {
        xmlLines.push(`<hkern u1="${encodeUnicodeAttr(u1)}" u2="${encodeUnicodeAttr(u2)}" k="${k}" />`);
        resolvedKernChars.push([u1, u2, -k]);
      }
      if (mapLower) {
        const l1 = u1.toLowerCase();
        const l2 = u2.toLowerCase();
        if (presentChars.has(l1) && presentChars.has(l2)) {
          xmlLines.push(`<hkern u1="${encodeUnicodeAttr(l1)}" u2="${encodeUnicodeAttr(l2)}" k="${k}" />`);
          resolvedKernChars.push([l1, l2, -k]);
        }
        if (presentChars.has(u1) && presentChars.has(l2)) {
          xmlLines.push(`<hkern u1="${encodeUnicodeAttr(u1)}" u2="${encodeUnicodeAttr(l2)}" k="${k}" />`);
          resolvedKernChars.push([u1, l2, -k]);
        }
      }
    }
  }

  xmlLines.push('</font>', '</defs>', '</svg>');
  const svgFontString = xmlLines.join('\n');

  // Aggregate deduplicated skeleton sources still actively represented in compiledGlyphs
  const sourceMap = new Map<string, GlyphSourceMeta & { chars: string[] }>();
  for (const g of compiledGlyphs) {
    const src = g.source ?? currentSourceMeta;
    const key = `${src.fullName}\0${src.fontFamily}\0${src.licenseStatus}\0${src.licenseURL ?? ''}`;
    let bucket = sourceMap.get(key);
    if (!bucket) {
      bucket = { ...src, chars: [] };
      sourceMap.set(key, bucket);
    }
    bucket.chars.push(g.char);
  }
  const activeSourcesWithChars = Array.from(sourceMap.values());
  const activeSources: GlyphSourceMeta[] = activeSourcesWithChars.map(({ chars: _c, ...meta }) => meta);

  const licenseText = buildDerivedLicenseText({
    familyName,
    skeletonFamily: gridSpec.skeleton.fontFamily,
    skeletonAudit: gridSpec.skeleton.licenseAudit,
    skeletonSources: activeSourcesWithChars,
    coveredChars,
    generatedByHost: options.generatedByHost,
    styleSummary: options.styleSummary,
  });

  const copyrightSourcesLabel = activeSources.map((s) => `${s.fullName} (${s.licenseStatus})`).join(' + ');
  const rawTtf = Buffer.from(
    svg2ttf(svgFontString, {
      id: postscriptName,
      familyname: familyName,
      subfamilyname: styleName,
      fullname: fullName,
      copyright: `Derived via Antielement Font Forge from ${copyrightSourcesLabel}`,
      description: `Custom display font "${fullName}" compiled by @antielement/font-forge.`,
      version: options.version ?? 'Version 1.0',
    }).buffer,
  );

  // Resolve exact glyph IDs from the compiled TTF to write a real binary TrueType `kern` Format 0 table
  const binaryKernPairs: BinaryKernPair[] = [];
  if (resolvedKernChars.length > 0) {
    const parsed = fontkit.create(rawTtf) as FontkitFont;
    for (const [c1, c2, value] of resolvedKernChars) {
      const cp1 = c1.codePointAt(0);
      const cp2 = c2.codePointAt(0);
      if (cp1 === undefined || cp2 === undefined) continue;
      if (!parsed.hasGlyphForCodePoint(cp1) || !parsed.hasGlyphForCodePoint(cp2)) continue;
      const g1 = parsed.glyphForCodePoint(cp1).id;
      const g2 = parsed.glyphForCodePoint(cp2).id;
      if (g1 > 0 && g2 > 0) {
        binaryKernPairs.push({ leftGid: g1, rightGid: g2, value });
      }
    }
  }

  const ttfBuffer = patchTtfBinary(rawTtf, {
    postscriptName,
    weightClass,
    isItalic,
    kernPairs: binaryKernPairs,
  });
  const woff2Buffer = Buffer.from(await wawoff2.compress(ttfBuffer));

  return {
    familyName,
    styleName,
    postscriptName,
    weightClass,
    cssStyle,
    ttfBuffer,
    woff2Buffer,
    svgFontString,
    licenseText,
    alignment,
    glyphMetrics,
    compiledGlyphs,
    activeSources,
    warnings,
    coveredChars,
    missingChars,
  };
}
