import type { DetectedGridLayout, GridSpec, RgbaImage } from './types.js';

function findPeakInWindow(
  profile: Float64Array,
  expected: number,
  windowPx: number,
): { index: number; score: number } {
  const lo = Math.max(0, Math.round(expected) - windowPx);
  const hi = Math.min(profile.length - 1, Math.round(expected) + windowPx);
  let bestIdx = Math.max(0, Math.min(profile.length - 1, Math.round(expected)));
  let bestVal = -Infinity;
  for (let i = lo; i <= hi; i += 1) {
    const v = profile[i] ?? 0;
    if (v > bestVal) {
      bestVal = v;
      bestIdx = i;
    }
  }
  return { index: bestIdx, score: bestVal };
}

function findValleyInWindow(
  inkProfile: Float64Array,
  expected: number,
  windowPx: number,
): number {
  const lo = Math.max(0, Math.round(expected) - windowPx);
  const hi = Math.min(inkProfile.length - 1, Math.round(expected) + windowPx);
  let bestIdx = Math.max(0, Math.min(inkProfile.length - 1, Math.round(expected)));
  let bestScore = Infinity;
  for (let i = lo; i <= hi; i += 1) {
    // Prefer lowest ink density; break ties by closeness to expected coordinate
    const ink = inkProfile[i] ?? 0;
    const distPenalty = Math.abs(i - expected) * 0.002;
    const score = ink + distPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Locates exact grid cell boundaries and (for Latin) cap-height/baseline lines.
 * Uses pale-cyan / pale-pink chromatic guide detection first (sub-pixel accurate on
 * Nano Banana 3 outputs), and automatically falls back to dark-ink projection valleys
 * when a non-Nano-Banana host model omits guide lines.
 */
export function detectGridLayout(image: RgbaImage, gridSpec: Pick<GridSpec, 'mode' | 'geometry'>): DetectedGridLayout {
  const { width: W, height: H, data } = image;
  const g = gridSpec.geometry;
  const sx = W / g.width;
  const sy = H / g.height;

  const colCyan = new Float64Array(W);
  const rowCyan = new Float64Array(H);
  const rowPink = new Float64Array(H);
  const colInk = new Float64Array(W);
  const rowInk = new Float64Array(H);

  for (let y = 0; y < H; y += 1) {
    const rowOff = y * W;
    for (let x = 0; x < W; x += 1) {
      const idx = (rowOff + x) * 4;
      const r = data[idx] ?? 255;
      const gr = data[idx + 1] ?? 255;
      const b = data[idx + 2] ?? 255;

      // Pale cyan guide score: B > 180 and B - R > 15
      if (b > 180 && b - r > 15) {
        const s = b - r;
        colCyan[x] = (colCyan[x] ?? 0) + s;
        rowCyan[y] = (rowCyan[y] ?? 0) + s;
      }

      // Pale pink guide score: R > 200 and R - G > 10
      if (r > 200 && r - gr > 10) {
        const s = r - gr;
        rowPink[y] = (rowPink[y] ?? 0) + s;
      }

      // Dark neutral glyph ink density (ignores pale cyan/pink)
      const maxRgb = Math.max(r, gr, b);
      if (maxRgb < 140) {
        colInk[x] = (colInk[x] ?? 0) + 1;
        rowInk[y] = (rowInk[y] ?? 0) + 1;
      }
    }
  }

  for (let x = 0; x < W; x += 1) {
    colCyan[x] = (colCyan[x] ?? 0) / H;
    colInk[x] = (colInk[x] ?? 0) / H;
  }
  for (let y = 0; y < H; y += 1) {
    rowCyan[y] = (rowCyan[y] ?? 0) / W;
    rowPink[y] = (rowPink[y] ?? 0) / W;
    rowInk[y] = (rowInk[y] ?? 0) / W;
  }

  const expVx = Array.from({ length: g.cols + 1 }, (_, c) => (g.marginX + c * g.cellWidth) * sx);
  const expHy = Array.from({ length: g.rows + 1 }, (_, r) => (g.marginY + r * g.cellHeight) * sy);

  const searchWinX = Math.max(10, Math.round(W * 0.025));
  const searchWinY = Math.max(10, Math.round(H * 0.025));

  const cyanVPeaks = expVx.map((ep) => findPeakInWindow(colCyan, ep, searchWinX));
  const cyanHPeaks = expHy.map((ep) => findPeakInWindow(rowCyan, ep, searchWinY));

  const minCyanScore = 3.0;
  const strongVCount = cyanVPeaks.filter((p) => p.score >= minCyanScore).length;
  const strongHCount = cyanHPeaks.filter((p) => p.score >= minCyanScore).length;
  const guidesReliable = strongVCount >= g.cols && strongHCount >= g.rows;

  const warnings: string[] = [];
  let verticalLines: number[];
  let horizontalLines: number[];
  let method: DetectedGridLayout['method'];

  if (guidesReliable) {
    method = 'guide-lines';
    verticalLines = cyanVPeaks.map((p, i) => (p.score >= minCyanScore ? p.index : Math.round(expVx[i] ?? 0)));
    horizontalLines = cyanHPeaks.map((p, i) => (p.score >= minCyanScore ? p.index : Math.round(expHy[i] ?? 0)));
  } else {
    method = 'projection-fallback';
    warnings.push(
      'Pale-cyan grid guide lines were faint or missing in the generated image; fell back to whitespace projection alignment.',
    );
    verticalLines = expVx.map((ep, i) => {
      if (i === 0) return Math.max(0, Math.round(ep));
      if (i === expVx.length - 1) return Math.min(W - 1, Math.round(ep));
      return findValleyInWindow(colInk, ep, Math.round(g.cellWidth * sx * 0.22));
    });
    horizontalLines = expHy.map((ep, i) => {
      if (i === 0) return Math.max(0, Math.round(ep));
      if (i === expHy.length - 1) return Math.min(H - 1, Math.round(ep));
      return findValleyInWindow(rowInk, ep, Math.round(g.cellHeight * sy * 0.22));
    });
  }

  let maxLineDriftPx = 0;
  for (let i = 0; i < verticalLines.length; i += 1) {
    maxLineDriftPx = Math.max(maxLineDriftPx, Math.abs((verticalLines[i] ?? 0) - (expVx[i] ?? 0)));
  }
  for (let i = 0; i < horizontalLines.length; i += 1) {
    maxLineDriftPx = Math.max(maxLineDriftPx, Math.abs((horizontalLines[i] ?? 0) - (expHy[i] ?? 0)));
  }

  if (maxLineDriftPx > Math.max(12, Math.min(W, H) * 0.02)) {
    warnings.push(
      `Detected grid line drift of ${maxLineDriftPx.toFixed(1)}px relative to reference geometry; inspect glyph framing closely.`,
    );
  }

  let capLines: number[] | undefined;
  let baseLines: number[] | undefined;

  if (gridSpec.mode === 'latin') {
    const capOffset = g.capY ?? 70;
    const baseOffset = g.baselineY ?? 218;
    const expCap = Array.from({ length: g.rows }, (_, r) => (g.marginY + r * g.cellHeight + capOffset) * sy);
    const expBase = Array.from({ length: g.rows }, (_, r) => (g.marginY + r * g.cellHeight + baseOffset) * sy);

    const minPinkScore = 2.0;
    capLines = expCap.map((ep, r) => {
      const p = findPeakInWindow(rowPink, ep, searchWinY);
      if (p.score >= minPinkScore) return p.index;
      // Derive from detected row cell top when pink cap guide is missing
      const rowTop = horizontalLines[r] ?? 0;
      const rowBottom = horizontalLines[r + 1] ?? H;
      return Math.round(rowTop + ((rowBottom - rowTop) * capOffset) / g.cellHeight);
    });
    baseLines = expBase.map((ep, r) => {
      const p = findPeakInWindow(rowPink, ep, searchWinY);
      if (p.score >= minPinkScore) return p.index;
      const rowTop = horizontalLines[r] ?? 0;
      const rowBottom = horizontalLines[r + 1] ?? H;
      return Math.round(rowTop + ((rowBottom - rowTop) * baseOffset) / g.cellHeight);
    });
  }

  return {
    method,
    verticalLines,
    horizontalLines,
    capLines,
    baseLines,
    maxLineDriftPx: Math.round(maxLineDriftPx * 100) / 100,
    warnings,
  };
}
