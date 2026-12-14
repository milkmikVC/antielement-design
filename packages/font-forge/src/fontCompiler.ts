import svg2ttf from 'svg2ttf';
import wawoff2 from 'wawoff2';
import { detectGridLayout } from './gridDetector.js';
import { decodeImageBuffer, extractGuideFreeInkChannel } from './imageCodec.js';
import { buildDerivedLicenseText } from './licenseAudit.js';
import type {
  CompiledFontResult,
  CompileFontOptions,
  GlyphCompileMetric,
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
  // Positive `k` in SVG <hkern> pulls glyphs closer together (i.e. negative TrueType kern)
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
  // Determine containment depth for each contour in y-up font coordinates.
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
  // CW in y-up
  return `M${cx} ${cy + ry}L${cx + rx} ${cy}L${cx} ${cy - ry}L${cx - rx} ${cy}Z`;
}

function rectPath(x0: number, y0: number, x1: number, y1: number): string {
  // CW in y-up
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
 * TrueType winding verification, optical metrics, and kerning.
 */
export async function compileFontFromGrid(options: CompileFontOptions): Promise<CompiledFontResult> {
  const { gridSpec } = options;
  const familyName = options.familyName.trim();
  const styleName = (options.styleName ?? 'Regular').trim();
  if (!familyName) {
    throw new Error('familyName is required.');
  }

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
    // Prefer 'H' height; fallback to median height of flat uppercase letters or cap-to-base guide distance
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

  const builtGlyphs: BuiltSvgGlyph[] = [];
  const glyphMetrics: GlyphCompileMetric[] = [];
  const presentChars = new Set<string>();

  for (const item of extractions) {
    const cellWarnings: string[] = [];
    const gname = glyphNameForChar(item.char);
    const cp = item.char.codePointAt(0) ?? 0;

    if (item.contours.length === 0) {
      cellWarnings.push(`Glyph "${item.char}" produced 0 contours (empty or faint cell).`);
      warnings.push(cellWarnings[0]!);
      builtGlyphs.push({ char: item.char, glyphName: gname, advanceWidth: isCjk ? 1000 : 500, d: '' });
      glyphMetrics.push({
        char: item.char,
        unicode: cp,
        glyphName: gname,
        contourCount: 0,
        holeCount: 0,
        advanceWidth: isCjk ? 1000 : 500,
        bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        warnings: cellWarnings,
      });
      continue;
    }

    let fontContours: VectorContour[];
    let advanceWidth: number;

    if (!isCjk) {
      const basePx = alignment.baseLines?.[item.row] ?? item.cellCropY0 + item.heightUp / item.upscale * 0.78;
      const baseLocalUp = (basePx - item.cellCropY0) * item.upscale;

      // Preliminary y-up transform to measure bbox and normalize x/baseline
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

    presentChars.add(item.char);
    builtGlyphs.push({
      char: item.char,
      glyphName: gname,
      advanceWidth,
      d: pathD,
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

  // Titling all-caps fallback: map lowercase a-z -> uppercase A-Z when lowercase wasn't generated
  const hasAllUpper = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].every((ch) => presentChars.has(ch));
  const hasLower = [...'abcdefghijklmnopqrstuvwxyz'].some((ch) => presentChars.has(ch));
  const mapLower = options.mapLowercaseToUppercase ?? (!isCjk && hasAllUpper && !hasLower);
  if (mapLower) {
    const upperLookup = new Map(builtGlyphs.map((g) => [g.char, g]));
    for (const upper of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const lower = upper.toLowerCase();
      if (presentChars.has(lower)) continue;
      const src = upperLookup.get(upper);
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

  // Space & matching editorial punctuation
  const synthPunct = options.synthesizePunctuation ?? true;
  const addGlyphIfMissing = (char: string, advanceWidth: number, d: string) => {
    if (presentChars.has(char)) return;
    presentChars.add(char);
    builtGlyphs.push({ char, glyphName: glyphNameForChar(char), advanceWidth, d });
  };

  addGlyphIfMissing(' ', isCjk ? 330 : 260, '');
  if (isCjk) {
    addGlyphIfMissing('\u3000', 1000, '');
  }
  if (synthPunct) {
    addGlyphIfMissing('·', isCjk ? 500 : 240, diamondPath(isCjk ? 250 : 120, isCjk ? 380 : 355, 50, 50));
    if (!isCjk) {
      addGlyphIfMissing('.', 220, diamondPath(110, 56, 52, 54));
      addGlyphIfMissing(
        ',',
        220,
        'M110 112L160 56L95 -90L62 -72L92 16L60 56Z',
      );
      addGlyphIfMissing(':', 220, `${diamondPath(110, 120, 50, 52)} ${diamondPath(110, 460, 50, 52)}`);
      addGlyphIfMissing('-', 360, rectPath(45, 330, 315, 382));
      addGlyphIfMissing('–', 560, rectPath(45, 332, 515, 380));
      addGlyphIfMissing('—', 760, rectPath(45, 332, 715, 380));
      addGlyphIfMissing("'", 210, diamondPath(105, 650, 40, 62));
      addGlyphIfMissing('’', 210, diamondPath(105, 650, 40, 62));
    }
  }

  // Build SVG Font XML
  const ascent = isCjk ? CJK_ASCENT : LATIN_ASCENT;
  const descent = isCjk ? CJK_DESCENT : LATIN_DESCENT;
  const defaultAdv = isCjk ? 1000 : 650;
  const fontId = familyName.replace(/[^A-Za-z0-9_-]/g, '') || 'NanoCustomFont';

  const notdefD = isCjk
    ? 'M100 -40L100 800L900 800L900 -40ZM160 20L840 20L840 740L160 740Z'
    : 'M60 0L60 700L440 700L440 0ZM110 50L390 50L390 650L110 650Z';

  const xmlLines: string[] = [
    '<?xml version="1.0" standalone="no"?>',
    '<svg xmlns="http://www.w3.org/2000/svg">',
    '<defs>',
    `<font id="${escapeXmlAttr(fontId)}" horiz-adv-x="${defaultAdv}">`,
    `<font-face font-family="${escapeXmlAttr(familyName)}" font-weight="600" font-stretch="normal" units-per-em="${UPM}" ascent="${ascent}" descent="${descent}" cap-height="${isCjk ? 760 : LATIN_CAP_UPM}" x-height="${isCjk ? 760 : LATIN_CAP_UPM}" />`,
    `<missing-glyph horiz-adv-x="${isCjk ? 1000 : 500}" d="${notdefD}" />`,
  ];

  for (const g of builtGlyphs) {
    xmlLines.push(
      `<glyph glyph-name="${escapeXmlAttr(g.glyphName)}" unicode="${encodeUnicodeAttr(g.char)}" horiz-adv-x="${g.advanceWidth}" d="${g.d}" />`,
    );
  }

  // Add curated display kerning pairs for Latin (including lowercase mirrors if mapped)
  if (!isCjk) {
    for (const [u1, u2, k] of DISPLAY_KERN_PAIRS) {
      if (presentChars.has(u1) && presentChars.has(u2)) {
        xmlLines.push(`<hkern u1="${encodeUnicodeAttr(u1)}" u2="${encodeUnicodeAttr(u2)}" k="${k}" />`);
      }
      if (mapLower) {
        const l1 = u1.toLowerCase();
        const l2 = u2.toLowerCase();
        if (presentChars.has(l1) && presentChars.has(l2)) {
          xmlLines.push(`<hkern u1="${encodeUnicodeAttr(l1)}" u2="${encodeUnicodeAttr(l2)}" k="${k}" />`);
        }
        if (presentChars.has(u1) && presentChars.has(l2)) {
          xmlLines.push(`<hkern u1="${encodeUnicodeAttr(u1)}" u2="${encodeUnicodeAttr(l2)}" k="${k}" />`);
        }
      }
    }
  }

  xmlLines.push('</font>', '</defs>', '</svg>');
  const svgFontString = xmlLines.join('\n');

  const licenseText = buildDerivedLicenseText({
    familyName,
    skeletonFamily: gridSpec.skeleton.fontFamily,
    skeletonAudit: gridSpec.skeleton.licenseAudit,
    coveredChars: gridSpec.chars,
    generatedByHost: options.generatedByHost,
    styleSummary: options.styleSummary,
  });

  const ttfOut = svg2ttf(svgFontString, {
    copyright: `Derived via Antielement Font Forge from ${gridSpec.skeleton.fullName} (${gridSpec.skeleton.licenseAudit.status})`,
    description: `Custom display font "${familyName}" compiled by @antielement/font-forge.`,
    version: options.version ?? 'Version 1.0',
  });
  const ttfBuffer = Buffer.from(ttfOut.buffer);
  const woff2Buffer = Buffer.from(await wawoff2.compress(ttfBuffer));

  return {
    familyName,
    styleName,
    ttfBuffer,
    woff2Buffer,
    svgFontString,
    licenseText,
    alignment,
    glyphMetrics,
    warnings,
    coveredChars: [...gridSpec.chars],
  };
}
