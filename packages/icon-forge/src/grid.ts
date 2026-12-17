import { icons as lucide } from '@iconify-json/lucide';
import { icons as heroicons } from '@iconify-json/heroicons';
import { renderGridPng, type GridGeometrySpec } from '@antielement/font-forge';

export type IconStyle = 'outline' | 'solid' | 'chunky' | 'duotone' | 'clay';
export const iconName = /^(?:lucide|heroicons|custom):[a-z0-9][a-z0-9-]{0,63}$/;

export function builtinIcon(name: string): string | undefined {
  if (!iconName.test(name)) return;
  const [prefix, key] = name.split(':');
  if (!key || prefix === 'custom') return;
  const set = prefix === 'lucide' ? lucide : heroicons;
  let id = key;
  for (let depth = 0; depth < 5; depth++) {
    const entry = set.icons[id];
    if (entry?.body) {
      const w = entry.width ?? set.width ?? 24;
      const h = entry.height ?? set.height ?? 24;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${entry.body}</svg>`;
    }
    const alias = set.aliases?.[id];
    if (!alias?.parent || alias.hFlip || alias.vFlip || alias.rotate) return;
    id = alias.parent;
  }
}

// Only compare explicit strokes from the bundled 24-unit outline sets. A
// filled silhouette (including Heroicons solid) has no comparable stroke.
export function builtinOutlineWeight(svg: string) {
  if (!svg.includes('viewBox="0 0 24 24"')) return;
  const width = svg.match(/\bstroke-width="([\d.]+)"/)?.[1];
  return width ? Number(width) : undefined;
}

export function geometry(count: number): GridGeometrySpec {
  const cols = Math.max(2, Math.ceil(Math.sqrt(count)));
  const width = cols === 3 ? 1536 : 1600;
  const marginX = cols === 3 ? 36 : 32;
  const cellWidth = (width - marginX * 2) / cols;
  return {
    width,
    height: width,
    aspectRatio: '1:1',
    cols,
    rows: cols,
    marginX,
    marginY: marginX,
    cellWidth,
    cellHeight: cellWidth,
    emBoxPadding: Math.round(cellWidth * 0.16),
  };
}

export function paintIcon(
  data: string,
  x: number,
  y: number,
  size: number,
  color: string,
  accent = '#2563eb',
) {
  const box = `x="${x}" y="${y}" width="${size}" height="${size}"`;
  if (data.startsWith('data:image/png;base64,')) return `<image ${box} href="${data}"/>`;
  return data
    .replace('<svg ', `<svg ${box} `)
    .replaceAll('currentColor', color)
    .replace(/var\(--icon-accent,[^)]+\)/g, accent);
}

export function renderTemplate(style: IconStyle, drawings: (string | undefined)[]) {
  const { width, cols, cellWidth: cell, marginX } = geometry(drawings.length);
  const neutral = style === 'duotone' || style === 'clay';
  let body = '<rect width="100%" height="100%" fill="white"/>';
  for (let i = 0; i <= cols; i++) {
    const a = marginX + i * cell;
    const end = width - marginX;
    body += `<path d="M${a} ${marginX}V${end}M${marginX} ${a}H${end}" stroke="${neutral ? '#e2e5ea' : '#a8dff2'}" stroke-width="2"/>`;
  }
  drawings.forEach((drawing, i) => {
    const x = marginX + ((i % cols) + 0.5) * cell;
    const y = marginX + (Math.floor(i / cols) + 0.5) * cell;
    const size = cell * 0.67;
    if (!neutral) {
      body += `<g fill="none" stroke="#f3c0cc"><rect x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}"/><circle cx="${x}" cy="${y}" r="${size / 2}" stroke-dasharray="6 5"/></g>`;
    }
    // Text-only concepts are described by cell position in the host prompt.
    if (drawing)
      body += paintIcon(
        drawing,
        x - size / 2,
        y - size / 2,
        size,
        style === 'chunky' ? '#b8b8b8' : '#111111',
      );
  });
  return renderGridPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}">${body}</svg>`,
  );
}

const directions: Record<IconStyle, string> = {
  solid: 'Flat solid black silhouettes, clear white cutouts and no outlines.',
  outline:
    'Flat black monoline outlines, straight rails, consistent thickness, crisp corners, open counters.',
  chunky: 'Bold rounded black tube outlines, approximately 2.75/24 thick. Keep small holes open.',
  duotone:
    'Exactly two flat colors, charcoal #111111 outlines and a distinct cobalt #2563EB accent inside each requested icon. No other colors.',
  clay: 'Clay 3D icons, consistent soft studio lighting, no pure white foreground, shadows or floor.',
};

export function gridPrompt(
  style: IconStyle,
  cells: { name: string; brief?: string; reference?: boolean }[],
  brief: string,
  referenceWeight = 0,
) {
  const { cols } = geometry(cells.length);
  return [
    `Edit this square ${cols} by ${cols} icon sheet. Preserve grid lines, margins, order and white background. Return the complete sheet. No text, labels or extra icons. Leave unused cells blank.`,
    'One centered icon per specified cell, about 55% of the cell width. Match approved references in stroke weight, scale and visual style. Preserve negative space at 16px.',
    directions[style],
    ...(style === 'outline' && referenceWeight
      ? [`Match the reference strokes at approximately ${Number(referenceWeight.toFixed(2))} units on a 24-unit canvas unless explicitly asked to change thickness.`]
      : []),
    brief,
    ...cells.map(
      (c, i) =>
        `Row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1} — ${c.name.split(':')[1]} — ${c.reference ? 'approved reference, leave unchanged' : c.brief || 'redesign'}`,
    ),
  ].join('\n');
}
