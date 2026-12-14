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
  prepareFontGrid,
  signedArea,
  vectorizeInkCell,
} from './index.js';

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
    });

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
    });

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
  });
});
