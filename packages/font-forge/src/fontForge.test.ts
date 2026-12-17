import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as fontkit from 'fontkit';
import type { FontkitFont } from 'fontkit';
import {
  auditFontLicense,
  buildGridGeometry,
  compileFontFromGrid,
  decodeImageBuffer,
  detectGridLayout,
  encodePngBuffer,
  extractUniqueChars,
  loadFontkitFace,
  prepareFontGrid,
  signedArea,
  vectorizeInkCell,
  type BuiltinSkeletonId,
} from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_FONTS_DIR = path.resolve(__dirname, '../../../apps/desktop/src/renderer/src/assets/fonts');

describe('@antielement/font-forge', () => {
  describe('licenseAudit', () => {
    it('classifies commercial / proprietary font metadata as commercial-risk', () => {
      const mockCommercial = {
        familyName: 'Anthropic Serif',
        fullName: 'Anthropic Serif Regular',
        copyright: 'Copyright 2025 Commercial Foundry. All Rights Reserved.',
        name: { records: { manufacturer: { en: 'Monotype Imaging' } } },
      } as unknown as FontkitFont;

      const audit = auditFontLicense(mockCommercial);
      expect(audit.status).toBe('commercial-risk');
      expect(audit.warnings.length).toBeGreaterThan(0);
    });

    it('classifies SIL OFL licenseURL metadata as open-source', () => {
      const mockOfl = {
        familyName: 'Inter',
        fullName: 'Inter Bold',
        copyright: 'Copyright 2016 The Inter Project Authors',
        name: { records: { licenseURL: { en: 'https://openfontlicense.org' } } },
      } as unknown as FontkitFont;

      const audit = auditFontLicense(mockOfl);
      expect(audit.status).toBe('open-source');
      expect(audit.detectedLicense).toContain('SIL Open Font License');
      expect(audit.warnings).toHaveLength(0);
    });

    it('classifies missing metadata as unknown with advisory warning', () => {
      const mockUnknown = {
        familyName: 'Mystery Font',
        fullName: 'Mystery Font Regular',
        name: { records: {} },
      } as unknown as FontkitFont;

      const audit = auditFontLicense(mockUnknown);
      expect(audit.status).toBe('unknown');
      expect(audit.warnings.length).toBeGreaterThan(0);
    });

    it('rejects explicit non-modifiable license even when the font name matches open-source keywords', () => {
      const mockMisleading = {
        familyName: 'Noto Sans Custom',
        fullName: 'Noto Sans Custom Regular',
        name: {
          records: {
            license: { en: 'Proprietary. This font may not be modified.' },
          },
        },
      } as unknown as FontkitFont;

      const audit = auditFontLicense(mockMisleading);
      expect(audit.status).toBe('commercial-risk');
      expect(audit.warnings.length).toBeGreaterThan(0);
    });

    it('classifies all 5 built-in bundled SIL OFL skeleton fonts as open-source', () => {
      const files = [
        'inter-latin.woff2',
        'space-grotesk-latin.woff2',
        'plus-jakarta-sans-latin.woff2',
        'playfair-display-latin.woff2',
        'instrument-serif-latin.woff2',
      ];
      for (const file of files) {
        const face = loadFontkitFace(fs.readFileSync(path.join(BUNDLED_FONTS_DIR, file)));
        const audit = auditFontLicense(face);
        expect(audit.status, `Expected ${file} to be open-source`).toBe('open-source');
        expect(audit.detectedLicense).toContain('SIL Open Font License');
      }
    });
  });

  describe('charset & geometry helpers', () => {
    it('deduplicates CJK characters and rejects oversized batches > 16', () => {
      expect(extractUniqueChars('极简设计 极简 美学')).toEqual(['极', '简', '设', '计', '美', '学']);
      const cjkGeom = buildGridGeometry('cjk', 16);
      expect(cjkGeom.aspectRatio).toBe('1:1');
      expect(cjkGeom.cols).toBe(4);
      expect(cjkGeom.rows).toBe(4);
      expect(() => buildGridGeometry('cjk', 17)).toThrow(/at most 16/i);
    });
  });

  describe('sub-pixel Marching Squares + Schneider Bezier vectorizer', () => {
    it('keeps the long edges of a rounded slider straight between the cap and the thumb', () => {
      const width = 128;
      const height = 48;
      const gray = new Float32Array(width * height);
      // Two joined strokes with fractional pixel coverage, as in an antialiased icon.
      const cy = 24.3;
      const radius = 5.75;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const bar = Math.hypot(Math.max(16.7 - x, 0, x - 112.7), y - cy);
          const thumb = Math.hypot(x - 98.7, Math.max(0, Math.abs(y - cy) - 12));
          gray[y * width + x] = 255 * Math.min(1, Math.max(0, Math.min(bar, thumb) - radius + 0.5));
        }
      }

      const { contours, upscale } = vectorizeInkCell(gray, width, height);
      expect(contours).toHaveLength(1);
      const contour = contours[0]!;
      let start = contour.start;
      const offsets: number[] = [];
      for (const seg of contour.segments) {
        // Check the rendered midpoint, not just the endpoints used by the fitter.
        const midpoint = (axis: 'x' | 'y') => {
          const sum = start[axis] + seg.p1[axis];
          const mid = seg.type === 'L' ? sum / 2 : (sum + 3 * (seg.c1[axis] + seg.c2[axis])) / 8;
          return (mid + 0.5) / upscale - 0.5;
        };
        const x = midpoint('x');
        if (x > 21 && x < 88) offsets.push(midpoint('y') - cy);
        start = seg.p1;
      }
      expect(Math.min(...offsets)).toBeLessThan(0);
      expect(Math.max(...offsets)).toBeGreaterThan(0);
      for (const dy of offsets) expect(Math.abs(Math.abs(dy) - radius)).toBeLessThan(0.3);
    });

    it('levels noisy icon edges on both axes while preserving a deliberately sloped base', () => {
      const size = 128;
      const gray = new Float32Array(size * size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const edge = Math.max(
            14 + 0.08 * Math.sin(x / 5) - y,
            14 + 0.08 * Math.sin(y / 5) - x,
            y - 103 - 0.06 * x,
            x - 109,
          );
          gray[y * size + x] = 255 * Math.min(1, Math.max(0, edge + 0.5));
        }
      }
      const { contours, upscale } = vectorizeInkCell(gray, size, size, {
        straightenEdges: true, blurSigma: 2.1, fitError: 0.45,
      });
      expect(contours).toHaveLength(1);
      const contour = contours[0]!;
      const lines = contour.segments.flatMap((segment, i) => {
        if (segment.type !== 'L') return [];
        const from = i === 0 ? contour.start : contour.segments[i - 1]!.p1;
        return [{
          dx: (segment.p1.x - from.x) / upscale,
          dy: (segment.p1.y - from.y) / upscale,
        }];
      });
      expect(lines.some(({ dx, dy }) => Math.abs(dx) > 80 && dy === 0)).toBe(true);
      expect(lines.filter(({ dx, dy }) => Math.abs(dy) > 80 && dx === 0)).toHaveLength(2);
      expect(lines.some(({ dx, dy }) => Math.abs(dx) > 30 && Math.abs(dy / dx - 0.06) < 0.005)).toBe(true);
    });

    it('does not flatten the extrema of a circular icon', () => {
      const size = 128;
      const gray = new Float32Array(size * size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const r = Math.hypot(x - 64.2, y - 64.3);
          gray[y * size + x] = 255 * Math.min(1, Math.max(0, r - 50.5));
        }
      }
      const options = { blurSigma: 2.1, fitError: 0.45 };
      const baseline = vectorizeInkCell(gray, size, size, options);
      const result = vectorizeInkCell(gray, size, size, { ...options, straightenEdges: true });
      expect(result.contours).toHaveLength(1);
      expect(result.contours).toEqual(baseline.contours);
    });

    it('extracts both outer and inner hole contours cleanly from a smooth ring', () => {
      const size = 96;
      const gray = new Float32Array(size * size);
      const cx = size / 2;
      const cy = size / 2;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const r = Math.hypot(x - cx, y - cy);
          // Smooth anti-aliased ring between radius 18 and 36
          const outerAlpha = Math.max(0, Math.min(1, 36.5 - r));
          const innerAlpha = Math.max(0, Math.min(1, r - 17.5));
          const ink = Math.min(outerAlpha, innerAlpha);
          gray[y * size + x] = 255 * (1 - ink);
        }
      }

      const res = vectorizeInkCell(gray, size, size, { upscale: 2 });
      expect(res.contours).toHaveLength(2);
      const areas = res.contours.map((c) => Math.abs(signedArea(c.polygon))).sort((a, b) => b - a);
      // Expected outer area at 2x = pi * 72^2 ≈ 16286, inner = pi * 36^2 ≈ 4071
      expect(areas[0]).toBeGreaterThan(14000);
      expect(areas[0]).toBeLessThan(18500);
      expect(areas[1]).toBeGreaterThan(3200);
      expect(areas[1]).toBeLessThan(4900);
    });
  });

  describe('end-to-end SIL OFL grid prepare -> detect -> compile TTF/WOFF2', () => {
    it('renders Inter Bold 7x4 grid, compiles valid TTF & WOFF2, and round-trips through fontkit', async () => {
      const prepared = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        charsetPreset: 'latin-upper',
        styleBrief: 'Sculptural modern flared editorial serif',
      });

      expect(prepared.gridSpec.skeleton.licenseAudit.status).toBe('open-source');
      expect(prepared.missingSkeletonChars).toHaveLength(0);
      expect(prepared.pngBuffer.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      expect(prepared.promptTemplate).toContain('do NOT imitate or clone');

      const compiled = await compileFontFromGrid({
        familyName: 'Forge Inter Roundtrip',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
        generatedByHost: 'antigravity',
        styleSummary: 'Round-trip verification',
      });

      expect(compiled.alignment.method).toBe('guide-lines');
      expect(compiled.alignment.maxLineDriftPx).toBeLessThan(2);
      expect(compiled.warnings).toHaveLength(0);

      // Verify TrueType & WOFF2 binary signatures matching packages/daemon/src/store.ts
      expect([...compiled.ttfBuffer.subarray(0, 4)]).toEqual([0x00, 0x01, 0x00, 0x00]);
      expect(compiled.woff2Buffer.subarray(0, 4).toString('ascii')).toBe('wOF2');
      expect(compiled.woff2Buffer.length).toBeLessThan(compiled.ttfBuffer.length);

      // Verify exact inner counter counts on key Latin glyphs
      const byChar = new Map(compiled.glyphMetrics.map((m) => [m.char, m]));
      expect(byChar.get('A')?.holeCount).toBe(1);
      expect(byChar.get('B')?.holeCount).toBe(2);
      expect(byChar.get('D')?.holeCount).toBe(1);
      expect(byChar.get('O')?.holeCount).toBe(1);
      expect(byChar.get('P')?.holeCount).toBe(1);
      expect(byChar.get('R')?.holeCount).toBe(1);
      expect(byChar.get('&')?.holeCount).toBe(2);
      expect(byChar.get('!')?.contourCount).toBe(2);

      // Round-trip parse BOTH .ttf and .woff2 with fontkit
      const parsedTtf = fontkit.create(compiled.ttfBuffer) as FontkitFont;
      const parsedWoff2 = fontkit.create(compiled.woff2Buffer) as FontkitFont;
      expect(parsedTtf.familyName).toBe('Forge Inter Roundtrip');
      expect(parsedWoff2.familyName).toBe('Forge Inter Roundtrip');
      expect(parsedTtf.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
      expect(parsedTtf.hasGlyphForCodePoint('a'.codePointAt(0)!)).toBe(true); // lowercase fallback mapped
      expect(parsedTtf.hasGlyphForCodePoint('&'.codePointAt(0)!)).toBe(true);
      expect(compiled.licenseText).toContain('SIL Open Font License');

      // Regression guard: ensure no runaway Bezier control points escape sane UPM bounds
      for (const ch of prepared.gridSpec.chars) {
        const g = parsedTtf.glyphForCodePoint(ch.codePointAt(0)!);
        expect(g.bbox.minX).toBeGreaterThan(-400);
        expect(g.bbox.maxX).toBeLessThan(1600);
        expect(g.bbox.minY).toBeGreaterThan(-450);
        expect(g.bbox.maxY).toBeLessThan(1200);
      }
    }, 20_000);

    it('blocks commercial-risk custom font skeletons unless allowCommercialRisk is explicitly set', async () => {
      // Craft a minimal valid TTF via compileFontFromGrid whose copyright triggers commercial-risk
      const prepared = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        charsetPreset: 'latin-upper',
      });
      const compiled = await compileFontFromGrid({
        familyName: 'Proprietary Demo',
        gridSpec: {
          ...prepared.gridSpec,
          skeleton: {
            ...prepared.gridSpec.skeleton,
            fullName: 'Monotype Proprietary Demo All Rights Reserved',
            licenseAudit: {
              ...prepared.gridSpec.skeleton.licenseAudit,
              status: 'commercial-risk',
            },
          },
        },
        gridImageBuffer: prepared.pngBuffer,
      });

      await expect(
        prepareFontGrid({
          fontBuffer: compiled.ttfBuffer,
          charsetPreset: 'latin-upper',
        }),
      ).rejects.toThrow(/Blocked commercial-risk skeleton font/i);

      const overrideRes = await prepareFontGrid({
        fontBuffer: compiled.ttfBuffer,
        charsetPreset: 'latin-upper',
        allowCommercialRisk: true,
      });
      expect(overrideRes.gridSpec.skeleton.licenseAudit.status).toBe('commercial-risk');
    }, 20_000);

    it('writes styleName, weightClass, distinct non-ASCII PostScript names, and real binary kern table', async () => {
      const prepared = await prepareFontGrid({
        skeletonPreset: 'inter-bold' as BuiltinSkeletonId,
        charsetPreset: 'latin-upper',
      });

      const boldCompiled = await compileFontFromGrid({
        familyName: 'Studio Editorial',
        styleName: 'Bold',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      expect(boldCompiled.weightClass).toBe(700);
      expect(boldCompiled.cssStyle).toBe('normal');
      expect(boldCompiled.postscriptName).toMatch(/^StudioEditorial_[a-f0-9]{8}-Bold$/);

      for (const buf of [boldCompiled.ttfBuffer, boldCompiled.woff2Buffer]) {
        const parsed = fontkit.create(buf) as FontkitFont;
        expect(parsed.familyName).toBe('Studio Editorial');
        expect(parsed.subfamilyName).toBe('Bold');
        expect(parsed.fullName).toBe('Studio Editorial Bold');
        expect(parsed.postscriptName).toBe(boldCompiled.postscriptName);

        // Verify real binary TrueType kern table reduces 'AV' total advance width
        const kerned = parsed.layout('AV');
        const unkerned = parsed.layout('AV', { kern: false });
        const kernedWidth = kerned.positions.reduce((acc, p) => acc + p.xAdvance, 0);
        const unkernedWidth = unkerned.positions.reduce((acc, p) => acc + p.xAdvance, 0);
        expect(kernedWidth).toBeLessThan(unkernedWidth);
        expect(unkernedWidth - kernedWidth).toBe(55);
      }

      // Verify OS/2.usWeightClass in raw TTF binary equals 700
      const numTables = boldCompiled.ttfBuffer.readUInt16BE(4);
      let os2Weight = -1;
      for (let i = 0; i < numTables; i += 1) {
        const recOff = 12 + i * 16;
        const tag = boldCompiled.ttfBuffer.subarray(recOff, recOff + 4).toString('ascii');
        if (tag === 'OS/2') {
          const tableOff = boldCompiled.ttfBuffer.readUInt32BE(recOff + 8);
          os2Weight = boldCompiled.ttfBuffer.readUInt16BE(tableOff + 4);
        }
      }
      expect(os2Weight).toBe(700);

      // Distinct ASCII PostScript names for pure-Chinese family names
      const cnA = await compileFontFromGrid({
        familyName: '晨雾',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const cnB = await compileFontFromGrid({
        familyName: '山海',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      expect(cnA.postscriptName).not.toBe(cnB.postscriptName);
      expect(cnA.postscriptName).not.toBe('NanoCustomFont');
      expect((fontkit.create(cnA.ttfBuffer) as FontkitFont).postscriptName).toBe(cnA.postscriptName);
      expect((fontkit.create(cnB.ttfBuffer) as FontkitFont).postscriptName).toBe(cnB.postscriptName);
    }, 20_000);

    it('rejects all-blank grids and omits empty cells from cmap and coveredChars', async () => {
      // Latin built-in preset has no CJK glyphs -> prepareFontGrid fails fast
      await expect(
        prepareFontGrid({
          skeletonPreset: 'inter-bold',
          customText: '汉字测试',
        }),
      ).rejects.toThrow(/no glyphs for any requested character/i);

      const prepared = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        charsetPreset: 'latin-upper',
      });

      // 100% blank image (all black pixels erased) -> compileFontFromGrid refuses to compile
      const blankImg = decodeImageBuffer(prepared.pngBuffer);
      for (let i = 0; i < blankImg.data.length; i += 4) {
        if (Math.max(blankImg.data[i]!, blankImg.data[i + 1]!, blankImg.data[i + 2]!) < 160) {
          blankImg.data[i] = 255;
          blankImg.data[i + 1] = 255;
          blankImg.data[i + 2] = 255;
        }
      }
      await expect(
        compileFontFromGrid({
          familyName: 'Empty Grid Test',
          gridSpec: prepared.gridSpec,
          gridImageBuffer: encodePngBuffer(blankImg),
        }),
      ).rejects.toThrow(/No valid glyph contours/i);

      // Erase ONLY cell 'Q' (row 2, col 2) -> 'Q' must be omitted from cmap & coveredChars
      const partialImg = decodeImageBuffer(prepared.pngBuffer);
      const g = prepared.gridSpec.geometry;
      const qx0 = g.marginX + 2 * g.cellWidth + 4;
      const qy0 = g.marginY + 2 * g.cellHeight + 4;
      const qx1 = g.marginX + 3 * g.cellWidth - 4;
      const qy1 = g.marginY + 3 * g.cellHeight - 4;
      for (let y = qy0; y < qy1; y += 1) {
        for (let x = qx0; x < qx1; x += 1) {
          const idx = (y * partialImg.width + x) * 4;
          partialImg.data[idx] = 255;
          partialImg.data[idx + 1] = 255;
          partialImg.data[idx + 2] = 255;
        }
      }

      const partialRes = await compileFontFromGrid({
        familyName: 'Partial Grid Test',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: encodePngBuffer(partialImg),
      });
      expect(partialRes.missingChars).toEqual(['Q']);
      expect(partialRes.coveredChars).not.toContain('Q');
      expect(partialRes.coveredChars).toHaveLength(27);
      expect(partialRes.licenseText).not.toContain(' Q ');
      const parsedPartial = fontkit.create(partialRes.ttfBuffer) as FontkitFont;
      expect(parsedPartial.hasGlyphForCodePoint('Q'.codePointAt(0)!)).toBe(false);
      expect(parsedPartial.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
    }, 20_000);

    it('falls back gracefully to whitespace projection when a host image model omits cyan guide lines', async () => {
      const prepared = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        charsetPreset: 'latin-upper',
      });
      const decoded = decodeImageBuffer(prepared.pngBuffer);
      // Erase all pale-cyan & pale-pink guide lines to pure white
      for (let i = 0; i < decoded.data.length; i += 4) {
        const r = decoded.data[i]!;
        const g = decoded.data[i + 1]!;
        const b = decoded.data[i + 2]!;
        if (Math.max(r, g, b) > 160) {
          decoded.data[i] = 255;
          decoded.data[i + 1] = 255;
          decoded.data[i + 2] = 255;
        }
      }
      const noGuidePng = encodePngBuffer(decoded);
      const layout = detectGridLayout(decodeImageBuffer(noGuidePng), prepared.gridSpec);
      expect(layout.method).toBe('projection-fallback');
      expect(layout.warnings.some((w) => w.includes('projection'))).toBe(true);
      expect(layout.verticalLines).toHaveLength(8);
      expect(layout.horizontalLines).toHaveLength(5);
    });

    it('derives distinct style/PostScript names from weightClass alone and separates punctuation family variants', async () => {
      const prepared = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        customText: 'AV',
      });

      const w400 = await compileFontFromGrid({
        familyName: 'Weights',
        weightClass: 400,
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const w700 = await compileFontFromGrid({
        familyName: 'Weights',
        weightClass: 700,
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });

      expect(w400.styleName).toBe('Regular');
      expect(w700.styleName).toBe('Bold');
      expect(w400.postscriptName).toBe('Weights-Regular');
      expect(w700.postscriptName).toBe('Weights-Bold');

      for (const [res, expectedSub, expectedPs] of [
        [w400, 'Regular', 'Weights-Regular'],
        [w700, 'Bold', 'Weights-Bold'],
      ] as const) {
        for (const buf of [res.ttfBuffer, res.woff2Buffer]) {
          const face = fontkit.create(buf) as FontkitFont;
          expect(face.subfamilyName).toBe(expectedSub);
          expect(face.postscriptName).toBe(expectedPs);
        }
      }

      const demoNoSpace = await compileFontFromGrid({
        familyName: 'DemoSans',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const demoSpace = await compileFontFromGrid({
        familyName: 'Demo Sans',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const demoUnder = await compileFontFromGrid({
        familyName: 'Demo_Sans',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const demoHyphen = await compileFontFromGrid({
        familyName: 'Demo-Sans',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const longA = await compileFontFromGrid({
        familyName: 'VeryLongEditorialDisplayFamilyNameOneAlpha',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      const longB = await compileFontFromGrid({
        familyName: 'VeryLongEditorialDisplayFamilyNameOneBeta',
        gridSpec: prepared.gridSpec,
        gridImageBuffer: prepared.pngBuffer,
      });
      expect(demoNoSpace.postscriptName).toBe('DemoSans-Regular');
      expect(
        new Set([
          demoNoSpace.postscriptName,
          demoSpace.postscriptName,
          demoUnder.postscriptName,
          demoHyphen.postscriptName,
        ]).size,
      ).toBe(4);
      expect(longA.postscriptName).not.toBe(longB.postscriptName);
      expect(longA.postscriptName.length).toBeLessThanOrEqual(62);
      expect(longB.postscriptName.length).toBeLessThanOrEqual(62);
    }, 20_000);

    it('reports preserved glyphs truthfully when a retry grid has an empty cell', async () => {
      const prepAV = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        customText: 'AV',
      });
      const prepHQ = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        customText: 'HQ',
      });
      const first = await compileFontFromGrid({
        familyName: 'RetryBlank',
        gridSpec: prepAV.gridSpec,
        gridImageBuffer: prepAV.pngBuffer,
        mapLowercaseToUppercase: false,
      });
      const merged = await compileFontFromGrid({
        familyName: 'RetryBlank',
        gridSpec: prepHQ.gridSpec,
        gridImageBuffer: prepHQ.pngBuffer,
        baseGlyphs: first.compiledGlyphs,
        mapLowercaseToUppercase: false,
      });

      // Erase ONLY cell 'V' (row 0, col 1) in AV grid and recompile with merged baseGlyphs
      const blankV = decodeImageBuffer(prepAV.pngBuffer);
      const g = prepAV.gridSpec.geometry;
      const vx0 = g.marginX + g.cellWidth + 4;
      const vy0 = g.marginY + 4;
      const vx1 = g.marginX + 2 * g.cellWidth - 4;
      const vy1 = g.marginY + g.cellHeight - 4;
      for (let y = vy0; y < vy1; y += 1) {
        for (let x = vx0; x < vx1; x += 1) {
          const idx = (y * blankV.width + x) * 4;
          blankV.data[idx] = 255;
          blankV.data[idx + 1] = 255;
          blankV.data[idx + 2] = 255;
        }
      }

      const retried = await compileFontFromGrid({
        familyName: 'RetryBlank',
        gridSpec: prepAV.gridSpec,
        gridImageBuffer: encodePngBuffer(blankV),
        baseGlyphs: merged.compiledGlyphs,
        mapLowercaseToUppercase: false,
      });
      expect(retried.missingChars).toEqual([]);
      expect(retried.coveredChars).toEqual(['A', 'V', 'H', 'Q']);
      expect(retried.warnings.some((w) => w.includes('kept the existing glyph'))).toBe(true);
      expect(retried.warnings.some((w) => w.includes('omitted from cmap'))).toBe(false);
      for (const buf of [retried.ttfBuffer, retried.woff2Buffer]) {
        const face = fontkit.create(buf) as FontkitFont;
        expect(face.hasGlyphForCodePoint('V'.codePointAt(0)!)).toBe(true);
        expect(face.hasGlyphForCodePoint('A'.codePointAt(0)!)).toBe(true);
      }
    }, 20_000);

    it('tracks and attributes every active skeleton source across cross-skeleton multi-batch merges', async () => {
      const prepInter = await prepareFontGrid({
        skeletonPreset: 'inter-bold',
        customText: 'AV',
      });
      const prepSerif = await prepareFontGrid({
        skeletonPreset: 'instrument-serif',
        customText: 'WX',
      });

      const batch1 = await compileFontFromGrid({
        familyName: 'Hybrid Display',
        gridSpec: prepInter.gridSpec,
        gridImageBuffer: prepInter.pngBuffer,
      });
      const merged = await compileFontFromGrid({
        familyName: 'Hybrid Display',
        gridSpec: prepSerif.gridSpec,
        gridImageBuffer: prepSerif.pngBuffer,
        baseGlyphs: batch1.compiledGlyphs,
      });

      expect(merged.coveredChars).toEqual(['A', 'V', 'W', 'X']);
      expect(merged.activeSources).toHaveLength(2);
      const sourceFamilies = merged.activeSources.map((s) => s.fontFamily);
      expect(sourceFamilies).toContain('Inter');
      expect(sourceFamilies).toContain('Instrument Serif');
      expect(merged.licenseText).toContain('Inter');
      expect(merged.licenseText).toContain('Instrument Serif');
      expect(merged.licenseText).toContain('A V');
      expect(merged.licenseText).toContain('W X');
      const face = fontkit.create(merged.ttfBuffer) as FontkitFont;
      expect(face.copyright).toContain('Inter');
      expect(face.copyright).toContain('Instrument Serif');
    }, 20_000);
  });
});
