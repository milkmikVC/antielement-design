import {
  decodeImageBuffer,
  formatContourPath,
  mapContourPoints,
  pointInPolygon,
  reverseContour,
  signedArea,
  vectorizeInkCell,
  type RgbaImage,
  type VectorContour,
} from '@antielement/font-forge';
import { StoreError } from '../store.js';
import type { LogoLockup, OklabColor } from './contractTypes.js';
import { hexToOklch, oklabToHex, oklchToOklab, rgbBytesToOklab } from './paletteEngine.js';

export {
  buildLogoGenerationPrompt,
  buildMultiSizeIco,
  deriveLogoColorwaySvg,
  renderLogoSheetTemplate,
  renderSvgAtPixelSize,
} from './logoBrandKit.js';

export interface VectorizedLogoCandidate {
  optionIndex: number;
  svg: string;
  palette: string[];
  viewBox: string;
  width: number;
  height: number;
}

function oklabDist(a: OklabColor, b: OklabColor): number {
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

function medianNum(vals: number[]): number {
  if (vals.length === 0) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function estimateBackgroundLab(
  image: RgbaImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): OklabColor {
  const ls: number[] = [];
  const as: number[] = [];
  const bs: number[] = [];
  const sample = (x: number, y: number) => {
    const idx = (y * image.width + x) * 4;
    const alpha = (image.data[idx + 3] ?? 255) / 255;
    const r = Math.round((image.data[idx] ?? 255) * alpha + 255 * (1 - alpha));
    const g = Math.round((image.data[idx + 1] ?? 255) * alpha + 255 * (1 - alpha));
    const b = Math.round((image.data[idx + 2] ?? 255) * alpha + 255 * (1 - alpha));
    const lab = rgbBytesToOklab(r, g, b);
    ls.push(lab.L);
    as.push(lab.a);
    bs.push(lab.b);
  };

  const stepX = Math.max(1, Math.floor((x1 - x0) / 32));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 32));
  for (let x = x0; x < x1; x += stepX) {
    sample(x, y0);
    sample(x, Math.max(y0, y1 - 1));
  }
  for (let y = y0; y < y1; y += stepY) {
    sample(x0, y);
    sample(Math.max(x0, x1 - 1), y);
  }
  return { L: medianNum(ls), a: medianNum(as), b: medianNum(bs) };
}

function quantizeForegroundClusters(
  samples: OklabColor[],
  maxColors: number,
  bgLab: OklabColor,
  targetPalette?: string[],
): OklabColor[] {
  if (targetPalette && targetPalette.length > 0) {
    const explicit = targetPalette
      .slice(0, 4)
      .map((hex) => oklchToOklab(hexToOklch(hex)))
      .filter((lab) => oklabDist(lab, bgLab) > 0.07);
    if (explicit.length > 0) return explicit;
  }

  const kMax = Math.max(1, Math.min(4, maxColors, samples.length));
  const maxSamples = 2400;
  const stride = Math.max(1, Math.floor(samples.length / maxSamples));
  const pool: OklabColor[] = [];
  for (let i = 0; i < samples.length; i += stride) pool.push(samples[i]!);

  const centroids: OklabColor[] = [{ ...pool[0]! }];
  while (centroids.length < kMax) {
    let bestPt: OklabColor | null = null;
    let bestDist = -1;
    for (const pt of pool) {
      let minD = Infinity;
      for (const c of centroids) {
        const d = oklabDist(pt, c);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestPt = pt;
      }
    }
    if (!bestPt || bestDist < 0.065) break;
    centroids.push({ ...bestPt });
  }

  const counts = new Int32Array(centroids.length);
  for (let iter = 0; iter < 10; iter += 1) {
    const sumL = new Float64Array(centroids.length);
    const sumA = new Float64Array(centroids.length);
    const sumB = new Float64Array(centroids.length);
    counts.fill(0);

    for (const pt of pool) {
      let bestK = 0;
      let bestD = Infinity;
      for (let k = 0; k < centroids.length; k += 1) {
        const d = oklabDist(pt, centroids[k]!);
        if (d < bestD) {
          bestD = d;
          bestK = k;
        }
      }
      counts[bestK] = (counts[bestK] ?? 0) + 1;
      sumL[bestK] = (sumL[bestK] ?? 0) + pt.L;
      sumA[bestK] = (sumA[bestK] ?? 0) + pt.a;
      sumB[bestK] = (sumB[bestK] ?? 0) + pt.b;
    }

    for (let k = 0; k < centroids.length; k += 1) {
      const n = counts[k] ?? 0;
      if (n > 0) {
        centroids[k] = {
          L: (sumL[k] ?? 0) / n,
          a: (sumA[k] ?? 0) / n,
          b: (sumB[k] ?? 0) / n,
        };
      }
    }
  }

  let active = centroids
    .map((lab, i) => ({ lab, count: counts[i] ?? 0 }))
    .filter((c) => c.count >= Math.max(2, pool.length * 0.008));
  if (active.length === 0) active = [{ lab: centroids[0]!, count: pool.length }];

  let merged = true;
  while (merged && active.length > 1) {
    merged = false;
    for (let i = 0; i < active.length && !merged; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const ci = active[i]!;
        const cj = active[j]!;
        if (oklabDist(ci.lab, cj.lab) < 0.075) {
          const total = ci.count + cj.count;
          active[i] = {
            lab: {
              L: (ci.lab.L * ci.count + cj.lab.L * cj.count) / total,
              a: (ci.lab.a * ci.count + cj.lab.a * cj.count) / total,
              b: (ci.lab.b * ci.count + cj.lab.b * cj.count) / total,
            },
            count: total,
          };
          active.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }

  active.sort((a, b) => b.count - a.count);
  return active.map((c) => c.lab);
}

function serializeWoundLayerPath(contours: VectorContour[]): string {
  return contours
    .map((contour) => {
      const pts = contour.polygon;
      const depth = contours.filter(
        (other) => other !== contour && pointInPolygon(pts[0] ?? contour.start, other.polygon),
      ).length;
      const signed = signedArea(pts);
      const wantPositive = depth % 2 === 0;
      return formatContourPath(signed >= 0 === wantPositive ? contour : reverseContour(contour), 2);
    })
    .join('');
}

export function vectorizeLogoRegion(
  image: RgbaImage,
  region: { x0: number; y0: number; x1: number; y1: number },
  options: {
    optionIndex?: number;
    maxColors?: number;
    targetPalette?: string[];
    majorAxisUnits?: number;
    preserveSquareViewBox?: boolean;
  } = {},
): VectorizedLogoCandidate | null {
  const x0 = Math.max(0, Math.floor(region.x0));
  const y0 = Math.max(0, Math.floor(region.y0));
  const x1 = Math.min(image.width, Math.ceil(region.x1));
  const y1 = Math.min(image.height, Math.ceil(region.y1));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 32 || h < 32) return null;

  const bgLab = estimateBackgroundLab(image, x0, y0, x1, y1);
  const total = w * h;
  const pixelLabs: OklabColor[] = new Array(total);
  const bgDists = new Float32Array(total);
  const fgMask = new Uint8Array(total);

  for (let y = 0; y < h; y += 1) {
    const srcRow = (y0 + y) * image.width;
    const dstRow = y * w;
    for (let x = 0; x < w; x += 1) {
      const idx = (srcRow + x0 + x) * 4;
      const a = (image.data[idx + 3] ?? 255) / 255;
      if (a < 0.08) {
        pixelLabs[dstRow + x] = bgLab;
        bgDists[dstRow + x] = 0;
        continue;
      }
      const r = Math.round((image.data[idx] ?? 255) * a + 255 * (1 - a));
      const g = Math.round((image.data[idx + 1] ?? 255) * a + 255 * (1 - a));
      const b = Math.round((image.data[idx + 2] ?? 255) * a + 255 * (1 - a));
      const lab = rgbBytesToOklab(r, g, b);
      const d = oklabDist(lab, bgLab);
      pixelLabs[dstRow + x] = lab;
      bgDists[dstRow + x] = d;
      const nearEdge = x < 6 || y < 6 || x >= w - 6 || y >= h - 6;
      if (d > (nearEdge ? 0.16 : 0.085)) fgMask[dstRow + x] = 1;
    }
  }

  const interiorSamples: OklabColor[] = [];
  const allFgSamples: OklabColor[] = [];
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      const p = row + x;
      if (!fgMask[p]) continue;
      const lab = pixelLabs[p]!;
      allFgSamples.push(lab);
      if (
        x > 0 &&
        x < w - 1 &&
        y > 0 &&
        y < h - 1 &&
        bgDists[p]! > 0.13 &&
        fgMask[p - 1] &&
        fgMask[p + 1] &&
        fgMask[p - w] &&
        fgMask[p + w]
      ) {
        interiorSamples.push(lab);
      }
    }
  }

  if (allFgSamples.length < 24) return null;

  const clusters = quantizeForegroundClusters(
    interiorSamples.length >= 24 ? interiorSamples : allFgSamples,
    options.maxColors ?? 4,
    bgLab,
    options.targetPalette,
  );

  const assignedCluster = new Int16Array(total).fill(-1);
  for (let p = 0; p < total; p += 1) {
    if (bgDists[p]! <= 0.04) continue;
    const lab = pixelLabs[p]!;
    let bestK = 0;
    let bestD = Infinity;
    for (let k = 0; k < clusters.length; k += 1) {
      const d = oklabDist(lab, clusters[k]!);
      if (d < bestD) {
        bestD = d;
        bestK = k;
      }
    }
    assignedCluster[p] = bestK;
  }

  const upscale = Math.max(w, h) >= 640 ? 2 : 3;
  const minAreaPx = Math.max(18, Math.round(w * h * upscale * upscale * 0.000015));
  const rawLayers: Array<{ hex: string; contours: VectorContour[] }> = [];

  for (let k = 0; k < clusters.length; k += 1) {
    const field = new Float32Array(total).fill(255);
    for (let p = 0; p < total; p += 1) {
      const owner = assignedCluster[p]!;
      if (owner < 0) continue;
      const cov = Math.max(0, Math.min(1, (bgDists[p]! - 0.04) / 0.11));
      if (owner === k) {
        field[p] = 255 * (1 - cov);
      } else if (owner > k && cov > 0.6) {
        const x = p % w;
        const y = Math.floor(p / w);
        const touchesK =
          (x > 0 && assignedCluster[p - 1] === k) ||
          (x < w - 1 && assignedCluster[p + 1] === k) ||
          (y > 0 && assignedCluster[p - w] === k) ||
          (y < h - 1 && assignedCluster[p + w] === k);
        if (touchesK) field[p] = 72;
      }
    }

    const traced = vectorizeInkCell(field, w, h, {
      upscale,
      blurSigma: 0.9,
      inkThreshold: 128,
      cornerAngleDeg: 43,
      fitError: 0.55,
      straightenEdges: false,
      minAreaPx,
    });
    if (traced.contours.length > 0) {
      rawLayers.push({ hex: oklabToHex(clusters[k]!), contours: traced.contours });
    }
  }

  if (rawLayers.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const layer of rawLayers) {
    for (const c of layer.contours) {
      for (const pt of c.polygon) {
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
  }
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const majorUnits = options.majorAxisUnits ?? 512;
  const aspect = bw / bh;
  const forceSquare = options.preserveSquareViewBox ?? (aspect >= 0.72 && aspect <= 1.38);

  const outW = forceSquare
    ? majorUnits
    : aspect > 1
      ? majorUnits
      : Math.max(128, Math.round((majorUnits * aspect) / 8) * 8);
  const outH = forceSquare
    ? majorUnits
    : aspect > 1
      ? Math.max(128, Math.round(majorUnits / aspect / 8) * 8)
      : majorUnits;

  const scale = Math.min((outW * 0.84) / bw, (outH * 0.84) / bh);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const outCx = outW * 0.5;
  const outCy = outH * 0.5;

  const palette: string[] = [];
  const pathEls: string[] = [];

  for (const layer of rawLayers) {
    const transformed = layer.contours.map((c) =>
      mapContourPoints(c, (pt) => ({
        x: outCx + (pt.x - cx) * scale,
        y: outCy + (pt.y - cy) * scale,
      })),
    );
    const d = serializeWoundLayerPath(transformed);
    if (d) {
      if (!palette.includes(layer.hex)) palette.push(layer.hex);
      pathEls.push(`<path fill="${layer.hex}" d="${d}"/>`);
    }
  }

  if (pathEls.length === 0) return null;

  const viewBox = `0 0 ${outW} ${outH}`;
  return {
    optionIndex: options.optionIndex ?? 1,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${pathEls.join('')}</svg>`,
    palette,
    viewBox,
    width: outW,
    height: outH,
  };
}

export function compileLogoSheet(
  imageBytes: Uint8Array,
  options: {
    mode?: 'single' | '2x2';
    lockup?: LogoLockup;
    maxColors?: number;
    targetPalette?: string[];
  } = {},
): { candidates: VectorizedLogoCandidate[]; warnings: string[] } {
  const image = decodeImageBuffer(imageBytes, 4096 * 4096);
  if (image.width < 128 || image.height < 128) {
    throw new StoreError(400, 'Logo image must be at least 128×128 pixels.');
  }

  const mode = options.mode ?? 'single';
  const preserveSquareViewBox =
    options.lockup === 'mark' || options.lockup === 'favicon' || options.lockup === 'stacked';
  const warnings: string[] = [];
  const candidates: VectorizedLogoCandidate[] = [];

  if (mode === '2x2') {
    const midX = Math.floor(image.width / 2);
    const midY = Math.floor(image.height / 2);
    const pad = Math.max(8, Math.round(Math.min(image.width, image.height) * 0.02));
    const regions = [
      { x0: pad, y0: pad, x1: midX - pad, y1: midY - pad },
      { x0: midX + pad, y0: pad, x1: image.width - pad, y1: midY - pad },
      { x0: pad, y0: midY + pad, x1: midX - pad, y1: image.height - pad },
      { x0: midX + pad, y0: midY + pad, x1: image.width - pad, y1: image.height - pad },
    ];
    regions.forEach((reg, idx) => {
      const vec = vectorizeLogoRegion(image, reg, {
        optionIndex: idx + 1,
        maxColors: options.maxColors ?? 4,
        targetPalette: options.targetPalette,
        preserveSquareViewBox,
      });
      if (vec) candidates.push(vec);
      else warnings.push(`Quadrant ${idx + 1} was empty and skipped.`);
    });
  } else {
    const pad = Math.max(6, Math.round(Math.min(image.width, image.height) * 0.015));
    const vec = vectorizeLogoRegion(
      image,
      { x0: pad, y0: pad, x1: image.width - pad, y1: image.height - pad },
      {
        optionIndex: 1,
        maxColors: options.maxColors ?? 4,
        targetPalette: options.targetPalette,
        preserveSquareViewBox,
      },
    );
    if (vec) candidates.push(vec);
  }

  if (candidates.length === 0) {
    throw new StoreError(400, 'No distinct vectorizable logo shapes were detected on the canvas.');
  }

  return { candidates, warnings };
}
