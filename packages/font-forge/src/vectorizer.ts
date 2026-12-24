import { gaussianBlurGray, upscaleGrayBicubic } from './imageCodec.js';
import type { Point2D, VectorizeOptions } from './types.js';

export type BezierSegment =
  | { type: 'L'; p1: Point2D }
  | { type: 'C'; c1: Point2D; c2: Point2D; p1: Point2D };

export interface VectorContour {
  start: Point2D;
  segments: BezierSegment[];
  /** Polygon sample points in the same coordinate space (for area/containment checks). */
  polygon: Point2D[];
}

function add(a: Point2D, b: Point2D): Point2D {
  return { x: a.x + b.x, y: a.y + b.y };
}

function sub(a: Point2D, b: Point2D): Point2D {
  return { x: a.x - b.x, y: a.y - b.y };
}

function scalePt(a: Point2D, s: number): Point2D {
  return { x: a.x * s, y: a.y * s };
}

function dot(a: Point2D, b: Point2D): number {
  return a.x * b.x + a.y * b.y;
}

function distSq(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function normalize(v: Point2D): Point2D {
  const len = Math.hypot(v.x, v.y);
  if (len < 1e-9) return { x: 1, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

/**
 * Signed area via shoelace formula.
 * In y-up font space: > 0 is counter-clockwise (CCW), < 0 is clockwise (CW).
 */
export function signedArea(pts: Point2D[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return 0.5 * sum;
}

export function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    if (
      a.y > pt.y !== b.y > pt.y &&
      pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y + 1e-12) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

// ============================================================================
// 1. Sub-pixel Marching Squares (exact discrete-edge topological stitching)
// ============================================================================

interface EdgeRef {
  key: string;
  pt: Point2D;
}

/**
 * Extracts closed, sub-pixel-accurate iso-contours where `gray < threshold` (dark ink).
 * Adds a 1px white pad around the field so every contour is strictly closed.
 */
export function extractIsoContours(
  gray: Float32Array,
  width: number,
  height: number,
  threshold: number,
): Point2D[][] {
  const pw = width + 2;
  const ph = height + 2;
  const field = new Float32Array(pw * ph);
  field.fill(255);
  for (let y = 0; y < height; y += 1) {
    const srcOff = y * width;
    const dstOff = (y + 1) * pw + 1;
    for (let x = 0; x < width; x += 1) {
      field[dstOff + x] = gray[srcOff + x] ?? 255;
    }
  }

  // Adjacency map: edgeKey -> next EdgeRef (directed so dark ink stays on one consistent side)
  const nextEdge = new Map<string, EdgeRef[]>();
  const edgePts = new Map<string, Point2D>();

  const addDirectedSeg = (from: EdgeRef, to: EdgeRef) => {
    edgePts.set(from.key, from.pt);
    edgePts.set(to.key, to.pt);
    let list = nextEdge.get(from.key);
    if (!list) {
      list = [];
      nextEdge.set(from.key, list);
    }
    list.push(to);
  };

  const interp = (v0: number, v1: number): number => {
    const denom = v1 - v0;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0.02, Math.min(0.98, (threshold - v0) / denom));
  };

  for (let y = 0; y < ph - 1; y += 1) {
    const r0 = y * pw;
    const r1 = (y + 1) * pw;
    for (let x = 0; x < pw - 1; x += 1) {
      const v0 = field[r0 + x]!; // top-left
      const v1 = field[r0 + x + 1]!; // top-right
      const v2 = field[r1 + x + 1]!; // bottom-right
      const v3 = field[r1 + x]!; // bottom-left

      const b0 = v0 < threshold ? 1 : 0;
      const b1 = v1 < threshold ? 1 : 0;
      const b2 = v2 < threshold ? 1 : 0;
      const b3 = v3 < threshold ? 1 : 0;
      const code = (b0 << 3) | (b1 << 2) | (b2 << 1) | b3;
      if (code === 0 || code === 15) continue;

      // Edge crossing points (shifted by -1 to undo padding)
      const top = (): EdgeRef => ({
        key: `H:${x}:${y}`,
        pt: { x: x + interp(v0, v1) - 1, y: y - 1 },
      });
      const right = (): EdgeRef => ({
        key: `V:${x + 1}:${y}`,
        pt: { x: x + 1 - 1, y: y + interp(v1, v2) - 1 },
      });
      const bottom = (): EdgeRef => ({
        key: `H:${x}:${y + 1}`,
        pt: { x: x + interp(v3, v2) - 1, y: y + 1 - 1 },
      });
      const left = (): EdgeRef => ({
        key: `V:${x}:${y}`,
        pt: { x: x - 1, y: y + interp(v0, v3) - 1 },
      });

      // Consistent CCW orientation around dark ink in y-down image coordinates
      switch (code) {
        case 1: // only b3 inside
          addDirectedSeg(left(), bottom());
          break;
        case 2: // only b2 inside
          addDirectedSeg(bottom(), right());
          break;
        case 3: // b2, b3 inside
          addDirectedSeg(left(), right());
          break;
        case 4: // only b1 inside
          addDirectedSeg(right(), top());
          break;
        case 5: {
          // Saddle: b1, b3 inside
          const centerInside = (v0 + v1 + v2 + v3) * 0.25 < threshold;
          if (centerInside) {
            addDirectedSeg(left(), top());
            addDirectedSeg(right(), bottom());
          } else {
            addDirectedSeg(left(), bottom());
            addDirectedSeg(right(), top());
          }
          break;
        }
        case 6: // b1, b2 inside
          addDirectedSeg(bottom(), top());
          break;
        case 7: // b1, b2, b3 inside
          addDirectedSeg(left(), top());
          break;
        case 8: // only b0 inside
          addDirectedSeg(top(), left());
          break;
        case 9: // b0, b3 inside
          addDirectedSeg(top(), bottom());
          break;
        case 10: {
          // Saddle: b0, b2 inside
          const centerInside = (v0 + v1 + v2 + v3) * 0.25 < threshold;
          if (centerInside) {
            addDirectedSeg(top(), right());
            addDirectedSeg(bottom(), left());
          } else {
            addDirectedSeg(top(), left());
            addDirectedSeg(bottom(), right());
          }
          break;
        }
        case 11: // b0, b2, b3 inside
          addDirectedSeg(top(), right());
          break;
        case 12: // b0, b1 inside
          addDirectedSeg(right(), left());
          break;
        case 13: // b0, b1, b3 inside
          addDirectedSeg(right(), bottom());
          break;
        case 14: // b0, b1, b2 inside
          addDirectedSeg(bottom(), left());
          break;
        default:
          break;
      }
    }
  }

  // Stitch directed segments into closed loops
  const loops: Point2D[][] = [];
  for (const [startKey, targets] of nextEdge.entries()) {
    while (targets.length > 0) {
      const loop: Point2D[] = [];
      let currKey = startKey;
      const startPt = edgePts.get(currKey);
      if (startPt) loop.push(startPt);

      let guard = 0;
      const maxSteps = pw * ph * 2;
      while (guard < maxSteps) {
        guard += 1;
        const list = nextEdge.get(currKey);
        if (!list || list.length === 0) break;
        const nxt = list.pop()!;
        if (nxt.key === startKey) {
          break;
        }
        loop.push(nxt.pt);
        currKey = nxt.key;
      }

      if (loop.length >= 4) {
        loops.push(loop);
      }
    }
  }

  return loops;
}

// ============================================================================
// 2. Micro-chatter pre-simplification & Corner Detection
// ============================================================================

function perpDistSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return distSq(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return (p.x - projX) * (p.x - projX) + (p.y - projY) * (p.y - projY);
}

function rdpOpen(pts: Point2D[], epsSq: number): Point2D[] {
  if (pts.length <= 2) return pts;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  let maxD = -1;
  let maxIdx = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = perpDistSq(pts[i]!, first, last);
    if (d > maxD) {
      maxD = d;
      maxIdx = i;
    }
  }
  if (maxD > epsSq) {
    const left = rdpOpen(pts.slice(0, maxIdx + 1), epsSq);
    const right = rdpOpen(pts.slice(maxIdx), epsSq);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function simplifyClosedPolyline(loop: Point2D[], eps: number): Point2D[] {
  if (loop.length < 6) return loop;
  // Split at the pair of farthest points (approx diameter) so RDP preserves symmetry
  const p0 = loop[0]!;
  let farIdx = 1;
  let maxD = -1;
  for (let i = 1; i < loop.length; i += 1) {
    const d = distSq(p0, loop[i]!);
    if (d > maxD) {
      maxD = d;
      farIdx = i;
    }
  }
  const epsSq = eps * eps;
  const half1 = rdpOpen(loop.slice(0, farIdx + 1), epsSq);
  const half2 = rdpOpen([...loop.slice(farIdx), p0], epsSq);
  const merged = [...half1.slice(0, -1), ...half2.slice(0, -1)];
  return merged.length >= 4 ? merged : loop;
}

function detectSharpCorners(loop: Point2D[], cornerAngleDeg: number, chordRadiusPx: number): number[] {
  const n = loop.length;
  if (n < 6) return [];

  // Cumulative arc length for scale-invariant chord lookback/lookahead
  const cumLen = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    cumLen[i + 1] = (cumLen[i] ?? 0) + dist(loop[i]!, loop[(i + 1) % n]!);
  }
  const totalLen = cumLen[n] ?? 0;
  if (totalLen < chordRadiusPx * 3) return [];

  const walkPoint = (idx: number, dir: -1 | 1, targetDist: number): Point2D => {
    let acc = 0;
    let cur = idx;
    for (let step = 0; step < n; step += 1) {
      const nxt = (cur + dir + n) % n;
      const segLen = dist(loop[cur]!, loop[nxt]!);
      if (acc + segLen >= targetDist && segLen > 1e-6) {
        const t = (targetDist - acc) / segLen;
        const a = loop[cur]!;
        const b = loop[nxt]!;
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      }
      acc += segLen;
      cur = nxt;
    }
    return loop[(idx + dir + n) % n]!;
  };

  const thresholdRad = (cornerAngleDeg * Math.PI) / 180;
  const angles = new Float64Array(n);

  for (let i = 0; i < n; i += 1) {
    const cur = loop[i]!;
    const prevPt = walkPoint(i, -1, chordRadiusPx);
    const nextPt = walkPoint(i, 1, chordRadiusPx);
    const vIn = normalize(sub(cur, prevPt));
    const vOut = normalize(sub(nextPt, cur));
    const cosA = Math.max(-1, Math.min(1, dot(vIn, vOut)));
    angles[i] = Math.acos(cosA); // 0 = straight, PI = 180-deg hairline turn
  }

  // Non-maximum suppression around local corner clusters
  const rawCorners: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = angles[i] ?? 0;
    if (a < thresholdRad) continue;
    // Check if local maximum within ~chordRadiusPx along loop
    let isMax = true;
    for (const dir of [-1, 1] as const) {
      let acc = 0;
      let cur = i;
      while (acc < chordRadiusPx * 0.9) {
        const nxt = (cur + dir + n) % n;
        if (nxt === i) break;
        acc += dist(loop[cur]!, loop[nxt]!);
        const na = angles[nxt] ?? 0;
        if (na > a || (na === a && nxt < i)) {
          isMax = false;
          break;
        }
        cur = nxt;
      }
      if (!isMax) break;
    }
    if (isMax) {
      rawCorners.push(i);
    }
  }

  return rawCorners;
}

function findExtremaIndices(loop: Point2D[]): number[] {
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (let i = 1; i < loop.length; i += 1) {
    const p = loop[i]!;
    if (p.x < loop[minX]!.x) minX = i;
    if (p.x > loop[maxX]!.x) maxX = i;
    if (p.y < loop[minY]!.y) minY = i;
    if (p.y > loop[maxY]!.y) maxY = i;
  }
  return Array.from(new Set([minX, maxX, minY, maxY])).sort((a, b) => a - b);
}

// ============================================================================
// 3. Philip J. Schneider's Cubic Bezier Curve Fitter (Graphics Gems, 1990)
// ============================================================================

function evalCubic(p0: Point2D, c1: Point2D, c2: Point2D, p1: Point2D, t: number): Point2D {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * c1.x + 3 * mt * t2 * c2.x + t2 * t * p1.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * c1.y + 3 * mt * t2 * c2.y + t2 * t * p1.y,
  };
}

function evalCubicDeriv1(p0: Point2D, c1: Point2D, c2: Point2D, p1: Point2D, t: number): Point2D {
  const mt = 1 - t;
  return {
    x: 3 * mt * mt * (c1.x - p0.x) + 6 * mt * t * (c2.x - c1.x) + 3 * t * t * (p1.x - c2.x),
    y: 3 * mt * mt * (c1.y - p0.y) + 6 * mt * t * (c2.y - c1.y) + 3 * t * t * (p1.y - c2.y),
  };
}

function evalCubicDeriv2(p0: Point2D, c1: Point2D, c2: Point2D, p1: Point2D, t: number): Point2D {
  const mt = 1 - t;
  return {
    x: 6 * mt * (c2.x - 2 * c1.x + p0.x) + 6 * t * (p1.x - 2 * c2.x + c1.x),
    y: 6 * mt * (c2.y - 2 * c1.y + p0.y) + 6 * t * (p1.y - 2 * c2.y + c1.y),
  };
}

function chordLengthParameterize(pts: Point2D[]): number[] {
  const u: number[] = [0];
  for (let i = 1; i < pts.length; i += 1) {
    u.push((u[i - 1] ?? 0) + dist(pts[i]!, pts[i - 1]!));
  }
  const total = u[u.length - 1] ?? 1;
  if (total < 1e-9) return u.map((_, i) => i / Math.max(1, pts.length - 1));
  return u.map((v) => v / total);
}

function generateBezier(
  pts: Point2D[],
  u: number[],
  tHat1: Point2D,
  tHat2: Point2D,
): [Point2D, Point2D, Point2D, Point2D] {
  const p0 = pts[0]!;
  const p3 = pts[pts.length - 1]!;
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < pts.length; i += 1) {
    const t = u[i]!;
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * mt * mt * t;
    const b2 = 3 * mt * t * t;
    const b3 = t * t * t;

    const a1 = scalePt(tHat1, b1);
    const a2 = scalePt(tHat2, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);

    const tmp = sub(
      pts[i]!,
      add(scalePt(p0, b0 + b1), scalePt(p3, b2 + b3)),
    );
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }

  const detC0C1 = c00 * c11 - c01 * c01;
  const detC0X = c00 * x1 - c01 * x0;
  const detXC1 = x0 * c11 - x1 * c01;

  let alphaL = Math.abs(detC0C1) < 1e-9 ? 0 : detXC1 / detC0C1;
  let alphaR = Math.abs(detC0C1) < 1e-9 ? 0 : detC0X / detC0C1;

  const segLength = dist(p0, p3);
  const eps = 1e-6 * segLength;
  const maxAlpha = Math.max(eps * 2, segLength * 0.95);
  if (
    !Number.isFinite(alphaL) ||
    !Number.isFinite(alphaR) ||
    alphaL < eps ||
    alphaR < eps ||
    alphaL > maxAlpha ||
    alphaR > maxAlpha
  ) {
    const fallback = segLength / 3;
    alphaL = fallback;
    alphaR = fallback;
  }

  return [p0, add(p0, scalePt(tHat1, alphaL)), add(p3, scalePt(tHat2, alphaR)), p3];
}

function computeMaxError(
  pts: Point2D[],
  bez: [Point2D, Point2D, Point2D, Point2D],
  u: number[],
): { maxDistSq: number; splitPoint: number } {
  let maxDistSq = 0;
  let splitPoint = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p = evalCubic(bez[0], bez[1], bez[2], bez[3], u[i]!);
    const d2 = distSq(p, pts[i]!);
    if (d2 >= maxDistSq) {
      maxDistSq = d2;
      splitPoint = i;
    }
  }
  return { maxDistSq, splitPoint };
}

function reparameterize(
  pts: Point2D[],
  u: number[],
  bez: [Point2D, Point2D, Point2D, Point2D],
): number[] {
  return u.map((t, i) => {
    const pt = pts[i]!;
    const q = evalCubic(bez[0], bez[1], bez[2], bez[3], t);
    const q1 = evalCubicDeriv1(bez[0], bez[1], bez[2], bez[3], t);
    const q2 = evalCubicDeriv2(bez[0], bez[1], bez[2], bez[3], t);
    const diff = sub(q, pt);
    const num = diff.x * q1.x + diff.y * q1.y;
    const den = q1.x * q1.x + q1.y * q1.y + diff.x * q2.x + diff.y * q2.y;
    if (Math.abs(den) < 1e-9) return t;
    return Math.max(0, Math.min(1, t - num / den));
  });
}

function estimateEndTangent(pts: Point2D[], fromStart: boolean): Point2D {
  const anchor = fromStart ? pts[0]! : pts[pts.length - 1]!;
  // Walk a short distance (~1.8px) along the span to stay faithful to local curvature near corners
  const step = fromStart ? 1 : -1;
  let idx = fromStart ? 1 : pts.length - 2;
  let chosen = pts[idx]!;
  while (idx >= 0 && idx < pts.length) {
    const p = pts[idx]!;
    chosen = p;
    if (dist(anchor, p) >= 1.8) break;
    idx += step;
  }
  return normalize(sub(chosen, anchor));
}

function fitSpanRecursive(
  pts: Point2D[],
  tHat1: Point2D,
  tHat2: Point2D,
  maxErrorSq: number,
  out: BezierSegment[],
  depth = 0,
): void {
  if (pts.length <= 2) {
    out.push({ type: 'L', p1: pts[pts.length - 1]! });
    return;
  }

  // Straight-line fast path: emit crisp exact `L` when chord deviation is tiny
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  let maxChordErrSq = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d2 = perpDistSq(pts[i]!, first, last);
    if (d2 > maxChordErrSq) maxChordErrSq = d2;
  }
  if (maxChordErrSq <= maxErrorSq * 0.35) {
    out.push({ type: 'L', p1: last });
    return;
  }

  let u = chordLengthParameterize(pts);
  let bez = generateBezier(pts, u, tHat1, tHat2);
  let err = computeMaxError(pts, bez, u);

  if (err.maxDistSq < maxErrorSq) {
    out.push({ type: 'C', c1: bez[1], c2: bez[2], p1: bez[3] });
    return;
  }

  if (err.maxDistSq < maxErrorSq * 4.5) {
    for (let iter = 0; iter < 4; iter += 1) {
      u = reparameterize(pts, u, bez);
      bez = generateBezier(pts, u, tHat1, tHat2);
      err = computeMaxError(pts, bez, u);
      if (err.maxDistSq < maxErrorSq) {
        out.push({ type: 'C', c1: bez[1], c2: bez[2], p1: bez[3] });
        return;
      }
    }
  }

  if (depth >= 10 || err.splitPoint <= 0 || err.splitPoint >= pts.length - 1) {
    out.push({ type: 'C', c1: bez[1], c2: bez[2], p1: bez[3] });
    return;
  }

  const sp = err.splitPoint;
  const vLeft = normalize(sub(pts[sp - 1]!, pts[sp]!));
  const vRight = normalize(sub(pts[sp]!, pts[sp + 1]!));
  const sumVec = add(vLeft, vRight);
  const tHatCenter =
    Math.hypot(sumVec.x, sumVec.y) < 1e-4
      ? normalize(sub(pts[sp - 1]!, pts[sp + 1]!))
      : normalize(sumVec);

  fitSpanRecursive(pts.slice(0, sp + 1), tHat1, tHatCenter, maxErrorSq, out, depth + 1);
  fitSpanRecursive(pts.slice(sp), scalePt(tHatCenter, -1), tHat2, maxErrorSq, out, depth + 1);
}

/** Level long, nearly axis-aligned runs and retain their direction at round joins. */
function straightenIconEdges(loop: Point2D[], upscale: number): Map<Point2D, Point2D> {
  const tangents = new Map<Point2D, Point2D>();
  const n = loop.length;
  for (const fixed of ['x', 'y'] as const) {
    const along = fixed === 'x' ? 'y' : 'x';
    // Adjacent grid crossings can be arbitrarily close. Use both neighbours
    // to estimate the direction, then check the spread of the entire run.
    const aligned = (i: number) => {
      const prev = loop[(i + n - 1) % n]!;
      const next = loop[(i + 1) % n]!;
      return Math.abs(next[fixed] - prev[fixed]) <= 0.09 * Math.abs(next[along] - prev[along]);
    };
    // Start off the edge so a run crossing the loop seam is processed once.
    const seam = loop.findIndex((_, i) => !aligned(i));
    if (seam < 0) continue;
    let i = seam + 1;
    while (i < seam + n) {
      if (!aligned(i)) {
        i++;
        continue;
      }
      const start = i;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      do {
        const value = loop[i % n]![fixed];
        sum += value;
        min = Math.min(min, value);
        max = Math.max(max, value);
        i++;
      } while (i < seam + n && aligned(i));
      const first = loop[start % n]!;
      const last = loop[(i - 1) % n]!;
      const length = Math.abs(last[along] - first[along]);
      // Limit movement in source pixels and relative to length so short
      // patches at the top or side of a circle aren't turned into chords.
      if (length < 5 * upscale || max - min > Math.min(0.3 * upscale, 0.01 * length)) continue;
      const level = sum / (i - start);
      for (let j = start; j < i; j++) loop[j % n]![fixed] = level;
      const direction = normalize(sub(last, first));
      tangents.set(first, direction);
      tangents.set(last, direction);
    }
  }
  return tangents;
}

function fitClosedLoopToBezier(
  loop: Point2D[],
  cornerAngleDeg: number,
  fitError: number,
  chordRadiusPx: number,
  edgeTangents?: ReadonlyMap<Point2D, Point2D>,
): VectorContour {
  // Simplify only for corner detection and containment. A long straight edge may
  // lose all interior samples here, letting a cubic bow between its endpoints.
  const polygon = simplifyClosedPolyline(loop, 0.14);
  const corners = detectSharpCorners(polygon, cornerAngleDeg, chordRadiusPx);
  const isSmoothClosed = corners.length === 0;
  const splits = isSmoothClosed ? findExtremaIndices(polygon) : corners;

  // Simplification keeps the original point objects. Fit and check errors against
  // the full spans while keeping the same corner and extrema locations.
  const splitPoints = new Set(splits.map((i) => polygon[i]!));
  edgeTangents?.forEach((_, point) => splitPoints.add(point));
  const splitIndices: number[] = [];
  loop.forEach((point, i) => {
    if (splitPoints.has(point)) splitIndices.push(i);
  });

  const n = loop.length;
  const maxErrorSq = fitError * fitError;
  const segments: BezierSegment[] = [];
  const startIdx = splitIndices[0]!;
  const startPt = loop[startIdx]!;

  for (let s = 0; s < splitIndices.length; s += 1) {
    const i0 = splitIndices[s]!;
    const i1 = splitIndices[(s + 1) % splitIndices.length]!;
    const span: Point2D[] = [];
    let cur = i0;
    while (true) {
      span.push(loop[cur]!);
      if (cur === i1 && span.length > 1) break;
      cur = (cur + 1) % n;
      if (span.length > n + 1) break;
    }

    let tHat1: Point2D;
    let tHat2: Point2D;
    if (isSmoothClosed) {
      // Smooth tangent across extrema split points
      const prev0 = loop[(i0 - 1 + n) % n]!;
      const next0 = loop[(i0 + 1) % n]!;
      tHat1 = normalize(sub(next0, prev0));
      const prev1 = loop[(i1 - 1 + n) % n]!;
      const next1 = loop[(i1 + 1) % n]!;
      tHat2 = normalize(sub(prev1, next1));
    } else {
      tHat1 = estimateEndTangent(span, true);
      tHat2 = estimateEndTangent(span, false);
    }

    const startDirection = edgeTangents?.get(loop[i0]!);
    const endDirection = edgeTangents?.get(loop[i1]!);
    if (startDirection) tHat1 = startDirection;
    if (endDirection) tHat2 = scalePt(endDirection, -1);
    fitSpanRecursive(span, tHat1, tHat2, maxErrorSq, segments);
  }

  return {
    start: startPt,
    segments,
    polygon,
  };
}

/**
 * Full cell vectorization pipeline:
 * Bicubic upscaling -> gentle Gaussian denoising -> sub-pixel Marching Squares ->
 * corner-preserving Schneider cubic Bezier fitting.
 */
export function vectorizeInkCell(
  ink: Float32Array,
  width: number,
  height: number,
  options: VectorizeOptions = {},
): { contours: VectorContour[]; upscale: number; widthUp: number; heightUp: number } {
  const upscale = options.upscale ?? 3;
  const threshold = options.inkThreshold ?? 136;
  const blurSigma = options.blurSigma ?? 0.75;
  const cornerAngleDeg = options.cornerAngleDeg ?? 46;
  const fitError = options.fitError ?? 0.6;
  const minAreaPx = options.minAreaPx ?? 16 * upscale * upscale * 0.25;

  const up = upscaleGrayBicubic(ink, width, height, upscale);
  const smoothed = gaussianBlurGray(up.data, up.width, up.height, blurSigma);
  const rawLoops = extractIsoContours(smoothed, up.width, up.height, threshold);

  const chordRadiusPx = 1.65 * upscale;
  const contours: VectorContour[] = [];

  for (const loop of rawLoops) {
    if (Math.abs(signedArea(loop)) < minAreaPx) continue;
    const edgeTangents = options.straightenEdges ? straightenIconEdges(loop, upscale) : undefined;
    contours.push(fitClosedLoopToBezier(loop, cornerAngleDeg, fitError, chordRadiusPx, edgeTangents));
  }

  return {
    contours,
    upscale,
    widthUp: up.width,
    heightUp: up.height,
  };
}

export function reverseContour(c: VectorContour): VectorContour {
  const ptsChain: Array<{ start: Point2D; seg: BezierSegment }> = [];
  let prev = c.start;
  for (const seg of c.segments) {
    ptsChain.push({ start: prev, seg });
    prev = seg.p1;
  }

  const revSegs: BezierSegment[] = [];
  const newStart = prev;
  for (let i = ptsChain.length - 1; i >= 0; i -= 1) {
    const item = ptsChain[i]!;
    if (item.seg.type === 'L') {
      revSegs.push({ type: 'L', p1: item.start });
    } else {
      revSegs.push({
        type: 'C',
        c1: item.seg.c2,
        c2: item.seg.c1,
        p1: item.start,
      });
    }
  }

  return {
    start: newStart,
    segments: revSegs,
    polygon: [...c.polygon].reverse(),
  };
}

export function mapContourPoints(c: VectorContour, fn: (p: Point2D) => Point2D): VectorContour {
  return {
    start: fn(c.start),
    segments: c.segments.map((seg) =>
      seg.type === 'L'
        ? { type: 'L', p1: fn(seg.p1) }
        : { type: 'C', c1: fn(seg.c1), c2: fn(seg.c2), p1: fn(seg.p1) },
    ),
    polygon: c.polygon.map(fn),
  };
}

export function contourToSvgPath(c: VectorContour): string {
  return formatContourPath(c, 1);
}

export function formatContourPath(c: VectorContour, precision: 1 | 2): string {
  const scale = 10 ** precision;
  const fmt = (n: number) => String(Math.round(n * scale) / scale);
  const parts: string[] = [`M${fmt(c.start.x)} ${fmt(c.start.y)}`];
  for (const seg of c.segments) {
    if (seg.type === 'L') {
      parts.push(`L${fmt(seg.p1.x)} ${fmt(seg.p1.y)}`);
    } else {
      parts.push(
        `C${fmt(seg.c1.x)} ${fmt(seg.c1.y)} ${fmt(seg.c2.x)} ${fmt(seg.c2.y)} ${fmt(seg.p1.x)} ${fmt(seg.p1.y)}`,
      );
    }
  }
  parts.push('Z');
  return parts.join('');
}
