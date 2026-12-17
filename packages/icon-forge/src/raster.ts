import { encodePngBuffer, type RgbaImage, type GridGeometrySpec } from '@antielement/font-forge';

// Neutral borders avoid treating the blue accent as a cyan guide.
export function neutralLayout({ width, height, data }: RgbaImage, grid: GridGeometrySpec) {
  const cols = new Float64Array(width);
  const rows = new Float64Array(height);
  for (let i = 0; i < width * height; i++) {
    const r = data[i * 4]!,
      g = data[i * 4 + 1]!,
      b = data[i * 4 + 2]!;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < 185 || lum > 242 || Math.max(r, g, b) - Math.min(r, g, b) > 22) continue;
    const x = i % width,
      y = Math.floor(i / width);
    cols[x] = cols[x]! + (255 - lum) / height;
    rows[y] = rows[y]! + (255 - lum) / width;
  }
  let maxLineDriftPx = 0;
  let fallback = false;
  function lines(profile: Float64Array) {
    const span = Math.round(profile.length * 0.025);
    return Array.from({ length: grid.cols + 1 }, (_, i) => {
      const target = ((grid.marginX + i * grid.cellWidth) * profile.length) / grid.width;
      let peak = Math.round(target),
        score = 2;
      for (
        let p = Math.max(0, peak - span);
        p <= Math.min(profile.length - 1, Math.round(target) + span);
        p++
      ) {
        if (profile[p]! > score) {
          peak = p;
          score = profile[p]!;
        }
      }
      if (score === 2) fallback = true;
      maxLineDriftPx = Math.max(maxLineDriftPx, Math.abs(peak - target));
      return peak;
    });
  }
  const verticalLines = lines(cols),
    horizontalLines = lines(rows);
  return {
    verticalLines,
    horizontalLines,
    maxLineDriftPx,
    warnings: fallback ? ['Missing neutral guides. Verify cell order and framing.'] : [],
  };
}

export function splitColors(
  image: RgbaImage,
  left: number,
  top: number,
  width: number,
  height: number,
) {
  const data = new Float32Array(width * height);
  const blue = new Float32Array(width * height).fill(255);
  for (let p = 0; p < data.length; p++) {
    const offset = ((top + Math.floor(p / width)) * image.width + left + (p % width)) * 4;
    const r = image.data[offset]!,
      g = image.data[offset + 1]!,
      b = image.data[offset + 2]!;
    data[p] = Math.max(r, g, b);
    const excess = b - Math.max(r, g * 0.85);
    if (Math.min(r, g, b) > 224 && data[p]! - Math.min(r, g, b) < 24) {
      data[p] = 255;
      continue;
    }
    if (excess > 18 && b > 90) {
      blue[p] = 255 * (1 - Math.min(1, (excess - 15) / 85));
    }
  }
  // Tuck the accent under adjacent ink only. Never expand it onto empty paper.
  const accent = blue.slice();
  for (let p = 0; p < data.length; p++) {
    if (data[p]! > 185) continue;
    const x = p % width,
      y = Math.floor(p / width);
    for (let j = Math.max(0, y - 2); j <= Math.min(height - 1, y + 2); j++) {
      for (let k = Math.max(0, x - 2); k <= Math.min(width - 1, x + 2); k++) {
        accent[p] = Math.min(accent[p]!, blue[j * width + k]!);
      }
    }
  }
  return { width, height, data, accent };
}

export function cutout(image: RgbaImage, left: number, top: number, w: number, h: number) {
  const count = w * h;
  const rgba = new Uint8Array(count * 4);
  const distance = new Float32Array(count);
  const band = new Uint8Array(count).fill(255);
  const queue = new Int32Array(count);
  let end = 0;
  function visit(i: number, level: number) {
    if (band[i] !== 255 || (level === 0 && distance[i]! > 12)) return;
    band[i] = level;
    queue[end++] = i;
  }
  for (let i = 0; i < count; i++) {
    const x = i % w,
      y = Math.floor(i / w);
    const offset = ((top + y) * image.width + left + x) * 4;
    rgba.set(image.data.subarray(offset, offset + 4), i * 4);
    distance[i] = Math.hypot(255 - rgba[4 * i]!, 255 - rgba[4 * i + 1]!, 255 - rgba[4 * i + 2]!);
    if (!x || !y || x === w - 1 || y === h - 1) visit(i, 0);
  }
  function expand(i: number, level: number) {
    if (i % w) visit(i - 1, level);
    if (i % w < w - 1) visit(i + 1, level);
    if (i >= w) visit(i - w, level);
    if (i + w < count) visit(i + w, level);
  }
  // White exterior, then enclosed holes. Keep small specular highlights.
  for (let p = 0; p < end; p++) expand(queue[p]!, 0);
  for (let i = 0; i < count; i++) {
    if (band[i] !== 255 || distance[i]! > 9) continue;
    const start = end;
    visit(i, 0);
    for (let p = start; p < end; p++) expand(queue[p]!, 0);
    if (end - start < 60) {
      while (end > start) band[queue[--end]!] = 254;
    }
  }
  if (!end || end === count) throw new Error('Expected one visible object on white.');
  for (let p = 0; p < end; p++) {
    const i = queue[p]!;
    if (band[i]! < 2) expand(i, band[i]! + 1);
  }
  let minX = w,
    minY = h,
    maxX = -1,
    maxY = -1;
  for (let i = 0; i < count; i++) {
    const d = band[i]!,
      white = distance[i]!;
    const alpha =
      d === 0
        ? 0
        : d === 1
          ? Math.max(0, (white - 10) / 32)
          : d === 2
            ? Math.max(0.45, (white - 8) / 34)
            : 1;
    if (alpha <= 0.04) {
      rgba[4 * i + 3] = 0;
      continue;
    }
    if (alpha < 0.99) {
      for (let j = 4 * i; j < 4 * i + 3; j++) {
        rgba[j] = Math.max(0, Math.round(255 - (255 - rgba[j]!) / alpha));
      }
      rgba[i * 4 + 3] = Math.round(255 * alpha);
    }
    if (rgba[i * 4 + 3]! <= 20) continue;
    const x = i % w,
      y = Math.floor(i / w);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const bw = maxX - minX + 1,
    bh = maxY - minY + 1;
  if (Math.max(bw, bh) < 8) throw new Error('Empty raster cell.');
  const side = Math.ceil(Math.max(bw, bh) * 1.16);
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < bh; y++) {
    const src = ((y + minY) * w + minX) * 4;
    const dst = ((y + Math.floor((side - bh) / 2)) * side + Math.floor((side - bw) / 2)) * 4;
    data.set(rgba.subarray(src, src + bw * 4), dst);
  }
  return encodePngBuffer({ width: side, height: side, data });
}
