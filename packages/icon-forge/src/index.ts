import {
  decodeImageBuffer,
  detectGridLayout,
  extractGuideFreeInkChannel,
  formatContourPath,
  mapContourPoints,
  pointInPolygon,
  reverseContour,
  signedArea,
  vectorizeInkCell,
  type VectorContour,
} from '@antielement/font-forge';
import { geometry, type IconStyle } from './grid.js';
import { cutout, neutralLayout, splitColors } from './raster.js';

export * from './grid.js';
export { notices } from './notices.js';
export interface CompiledIcon {
  index: number;
  content: string;
  weight?: number;
  adjusted?: { content: string; addedWidth: number };
}

export function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return ordered.length ? (ordered[mid]! + ordered[ordered.length - 1 - mid]!) / 2 : 0;
}

function bounds(contours: VectorContour[]) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const contour of contours) {
    for (const { x, y } of contour.polygon) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    size: Math.max(right - left, bottom - top),
  };
}

// Keep holes counter-wound, including nested islands. 2 * filled area / perimeter
// approximates stroke weight for a family of thin, closed outline silhouettes.
function layer(contours: VectorContour[]) {
  let area = 0,
    length = 0;
  const d = contours
    .map((contour) => {
      const points = contour.polygon;
      const depth = contours.filter(
        (other) => other !== contour && pointInPolygon(points[0] ?? contour.start, other.polygon),
      ).length;
      const signed = signedArea(points);
      const positive = depth % 2 === 0;
      area += (positive ? 1 : -1) * Math.abs(signed);
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!,
          b = points[(i + 1) % points.length]!;
        length += Math.hypot(a.x - b.x, a.y - b.y);
      }
      return formatContourPath(signed >= 0 === positive ? contour : reverseContour(contour), 2);
    })
    .join('');
  return { d, weight: length ? Math.round((2000 * area) / length) / 1000 : 0 };
}

export function compileIconGrid(
  imageBytes: Uint8Array,
  style: IconStyle,
  cells: { reference?: boolean }[],
  referenceWeight?: number,
) {
  if (!cells.length || cells.length > (style === 'clay' ? 9 : 16))
    throw new Error('Invalid grid size.');
  const image = decodeImageBuffer(imageBytes, 4096 * 4096);
  const grid = geometry(cells.length);
  if (
    Math.abs(image.width / image.height - 1) > 0.04 ||
    image.width < grid.cols * 96 ||
    image.width > grid.cols * 1024
  )
    throw new Error('Expected a square sheet with 96–1024 pixels per cell.');
  const dual = style === 'duotone';
  const layout =
    dual || style === 'clay'
      ? neutralLayout(image, grid)
      : detectGridLayout(image, { mode: 'cjk', geometry: grid });
  const warnings = [...layout.warnings];
  const icons: CompiledIcon[] = [];
  const vectors = [];
  const pad = style === 'clay' ? 8 : dual ? 6 : 5;
  for (const [index, cell] of cells.entries()) {
    const col = index % grid.cols,
      row = Math.floor(index / grid.cols);
    const x = layout.verticalLines[col]! + pad,
      y = layout.horizontalLines[row]! + pad;
    const w = layout.verticalLines[col + 1]! - pad - x,
      h = layout.horizontalLines[row + 1]! - pad - y;
    if (w < 48 || h < 48) throw new Error('Inconsistent grid spacing.');
    if (style === 'clay') {
      if (!cell.reference) {
        const png = cutout(image, x, y, w, h);
        icons.push({ index, content: 'data:image/png;base64,' + png.toString('base64') });
      }
      continue;
    }
    const layers = dual ? splitColors(image, x, y, w, h) : undefined;
    const { data } = layers ?? extractGuideFreeInkChannel(image, x, y, x + w, y + h);
    const options = {
      upscale: 3,
      straightenEdges: true,
      fitError: 0.45,
      blurSigma: dual ? 2.4 : 2.1,
      cornerAngleDeg: dual ? 44 : 42,
      inkThreshold: dual ? 138 : 142,
      minAreaPx: dual ? 36 : 32,
    };
    const ink = vectorizeInkCell(data, w, h, options).contours;
    const accent = layers
      ? vectorizeInkCell(layers.accent, w, h, {
          ...options,
          inkThreshold: 145,
          minAreaPx: 60,
        }).contours
      : [];
    const box = bounds([...ink, ...accent]);
    if (!ink.length || box.size < 10 || ink.length + accent.length > 256) {
      if (cell.reference) continue;
      throw new Error(`Cell ${index + 1} is empty or too complex. Check the generated sheet.`);
    }
    if (!cell.reference && dual && !accent.length)
      throw new Error(`Cell ${index + 1} lacks its blue accent.`);
    vectors.push({ index, ink, accent, box });
  }
  if (vectors.length) {
    const sizes = vectors.map((v) => v.box.size).sort((a, b) => a - b);
    const gridScale = 19.6 / sizes[Math.floor(sizes.length / 2)]!;
    for (const { index, ink, accent, box } of vectors) {
      if (cells[index]!.reference) continue;
      const scale = gridScale * box.size > 21.8 ? 21.2 / box.size : gridScale;
      const transform = (c: VectorContour) =>
        mapContourPoints(c, (p) => ({
          x: 12 + (p.x - box.x) * scale,
          y: 12 + (p.y - box.y) * scale,
        }));
      const { d, weight } = layer(ink.map(transform));
      const color = layer(accent.map(transform));
      const start = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"';
      const content = dual
        ? `${start}><path class="ae-icon-accent" fill="var(--icon-accent, #2563EB)" d="${color.d}"/><path class="ae-icon-ink" fill="currentColor" d="${d}"/></svg>`
        : `${start} fill="currentColor"><path d="${d}"/></svg>`;
      icons.push({
        index,
        content,
        ...(style === 'outline' || style === 'chunky' ? { weight } : {}),
      });
    }
    const measured = median(icons.map((i) => i.weight ?? 0));
    if (measured && referenceWeight && Math.abs(measured / referenceWeight - 1) > 0.1) {
      const drift = Math.round(100 * (measured / referenceWeight - 1));
      warnings.push(
        `Estimated line weight change ${drift}%. Compare with the approved icons at 16 and 24 px.`,
      );
      const addedWidth = Math.round((referenceWeight - measured) * 100) / 100;
      if (addedWidth > 0 && addedWidth <= 0.5) {
        for (const icon of icons) {
          const stroke = `stroke="currentColor" stroke-linejoin="round" stroke-width="${addedWidth}"`;
          icon.adjusted = {
            content: icon.content.replace('<path ', `<path ${stroke} `),
            addedWidth,
          };
        }
        warnings.push('Optional heavier versions may narrow small holes. Review before selecting.');
      }
    }
  }
  if (!icons.length) throw new Error('No editable icons in this grid.');
  return { icons, warnings, driftPx: Math.round(layout.maxLineDriftPx * 100) / 100 };
}
