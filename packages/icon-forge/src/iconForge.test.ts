import { describe, it, expect } from 'vitest';
import { decodeImageBuffer, renderGridPng } from '@antielement/font-forge';
import {
  builtinIcon,
  builtinOutlineWeight,
  compileIconGrid,
  gridPrompt,
  renderTemplate,
  geometry,
  type IconStyle,
} from './index.js';

async function fixture(style: IconStyle) {
  const { width, cellWidth, marginX } = geometry(4);
  const body = Array.from({ length: 4 }, (_, index) => {
    const x = marginX + ((index % 2) + 0.5) * cellWidth;
    const y = marginX + (Math.floor(index / 2) + 0.5) * cellWidth;
    const color = style === 'duotone' ? '#2563EB' : style === 'clay' ? '#f48161' : 'none';
    return `<circle cx="${x}" cy="${y}" r="200" stroke="black" stroke-width="32" fill="${color}"/>`;
  }).join('');
  return renderGridPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 ${width} ${width}"><rect width="100%" height="100%" fill="white"/>${body}</svg>`,
  );
}

describe('icon forge', () => {
  it('reads stroke widths only from comparable built-in outlines', () => {
    expect(builtinOutlineWeight(builtinIcon('lucide:mail')!)).toBe(2);
    expect(builtinOutlineWeight(builtinIcon('heroicons:bell')!)).toBe(1.5);
    expect(builtinOutlineWeight(builtinIcon('heroicons:bell-solid')!)).toBeUndefined();
  });

  it('resolves local skeletons and keeps custom concepts in the correct cells', async () => {
    expect(builtinIcon('heroicons:bell-solid')).toContain('<path');
    expect(builtinIcon('lucide:calendar')).toContain('currentColor');
    expect(builtinIcon('lucide:../../user')).toBeUndefined();
    const cells = [
      { name: 'lucide:calendar', reference: true },
      { name: 'custom:organize', brief: 'stack of three books' },
    ];
    const prompt = gridPrompt('outline', cells, '');
    expect(prompt).toContain('Row 1, column 2 — organize — stack of three books');
    const png = await renderTemplate(
      'outline',
      cells.map((cell) => builtinIcon(cell.name)),
    );
    expect(() => compileIconGrid(png, 'outline', cells)).toThrow(/Cell 2/);
  });

  it('discards all references and only offers weight correction as an alternative', async () => {
    const cells = [{ reference: true }, {}, {}, {}];
    const image = await fixture('outline');
    const original = compileIconGrid(image, 'outline', cells);
    const weight = original.icons[0]!.weight!;
    const output = compileIconGrid(image, 'outline', cells, weight + 0.3);
    expect(output.icons.map((i) => i.index)).toEqual([1, 2, 3]);
    expect(output.icons[0]!.content).toEqual(original.icons[0]!.content);
    expect(output.icons[0]!.adjusted?.content).toContain('stroke-width="0.3"');
    expect(output.warnings.join(' ')).toMatch(/line weight/);
    expect(() =>
      compileIconGrid(
        image,
        'outline',
        cells.map(() => ({ reference: true })),
      ),
    ).toThrow(/editable/);
    expect(() => compileIconGrid(image, 'duotone', cells)).toThrow(/blue accent/);
  });

  it('keeps the duotone ink and accent independently colorable', async () => {
    const { icons } = compileIconGrid(await fixture('duotone'), 'duotone', [{}, {}, {}, {}]);
    expect(icons).toHaveLength(4);
    for (const icon of icons) {
      expect(icon.content).toContain('var(--icon-accent, #2563EB)');
      expect(icon.content).toContain('fill="currentColor"');
      expect(icon.content.match(/<path /g)).toHaveLength(2);
    }
  });

  it('exports centered transparent PNGs and rejects invalid input geometry', async () => {
    const bytes = await fixture('clay');
    const { icons } = compileIconGrid(bytes, 'clay', [{}, {}, {}, {}]);
    const png = decodeImageBuffer(Buffer.from(icons[0]!.content.split(',')[1]!, 'base64'));
    expect(png.width).toEqual(png.height);
    expect(png.data[3]).toBe(0);
    const mid = Math.floor(png.width / 2);
    expect(png.data[4 * (mid * png.width + mid) + 3]).toBe(255);
    expect(() => compileIconGrid(bytes, 'clay', Array(10).fill({}))).toThrow(/grid size/);
    const bad = Buffer.from(bytes);
    bad.writeUInt32BE(100000, 16);
    expect(() => compileIconGrid(bad, 'clay', [{}])).toThrow(/oversized/);
  });
});
