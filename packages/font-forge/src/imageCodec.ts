import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import type { RgbaImage } from './types.js';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47] as const;
const JPEG_SIG = [0xff, 0xd8] as const;

export function decodeImageBuffer(input: Uint8Array, maxPixels?: number): RgbaImage {
  if (input.length < 4) {
    throw new Error('Image buffer is too small to identify format.');
  }

  if (
    input[0] === PNG_SIG[0] &&
    input[1] === PNG_SIG[1] &&
    input[2] === PNG_SIG[2] &&
    input[3] === PNG_SIG[3]
  ) {
    if (maxPixels) {
      const header = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
      if (header.length < 24 || header.readUInt32BE(16) * header.readUInt32BE(20) > maxPixels) {
        throw new Error('Invalid or oversized PNG dimensions.');
      }
    }
    const parsed = PNG.sync.read(Buffer.from(input));
    return {
      width: parsed.width,
      height: parsed.height,
      data: new Uint8Array(parsed.data.buffer, parsed.data.byteOffset, parsed.data.byteLength),
    };
  }

  if (input[0] === JPEG_SIG[0] && input[1] === JPEG_SIG[1]) {
    const decoded = jpeg.decode(input, {
      useTArray: true,
      formatAsRGBA: true,
      ...(maxPixels ? { maxResolutionInMP: maxPixels / 1e6 } : {}),
    });
    return {
      width: decoded.width,
      height: decoded.height,
      data: decoded.data,
    };
  }

  throw new Error('Unsupported image format: expected PNG or JPEG grid image.');
}

export function encodePngBuffer(image: RgbaImage): Buffer {
  const png = new PNG({ width: image.width, height: image.height });
  png.data = Buffer.from(image.data);
  return PNG.sync.write(png);
}

/**
 * Extracts a single-channel ink image (0 = solid black ink, 255 = pure white background)
 * using `max(R, G, B)` so pale-cyan (#A8DFF2) and pale-pink (#F2B8C6) guide lines vanish
 * cleanly to near-255 while anti-aliased black edges remain smooth.
 */
export function extractGuideFreeInkChannel(
  image: RgbaImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { width: number; height: number; data: Float32Array } {
  const cx0 = Math.max(0, Math.min(image.width - 1, Math.floor(x0)));
  const cy0 = Math.max(0, Math.min(image.height - 1, Math.floor(y0)));
  const cx1 = Math.max(cx0 + 1, Math.min(image.width, Math.ceil(x1)));
  const cy1 = Math.max(cy0 + 1, Math.min(image.height, Math.ceil(y1)));
  const w = cx1 - cx0;
  const h = cy1 - cy0;
  const out = new Float32Array(w * h);

  for (let y = 0; y < h; y += 1) {
    const srcRow = (cy0 + y) * image.width;
    const dstRow = y * w;
    for (let x = 0; x < w; x += 1) {
      const idx = (srcRow + cx0 + x) * 4;
      const r = image.data[idx] ?? 255;
      const g = image.data[idx + 1] ?? 255;
      const b = image.data[idx + 2] ?? 255;
      const a = image.data[idx + 3] ?? 255;
      if (a < 255) {
        const alpha = a / 255;
        const br = r * alpha + 255 * (1 - alpha);
        const bg = g * alpha + 255 * (1 - alpha);
        const bb = b * alpha + 255 * (1 - alpha);
        out[dstRow + x] = Math.max(br, bg, bb);
      } else {
        out[dstRow + x] = Math.max(r, g, b);
      }
    }
  }

  return { width: w, height: h, data: out };
}

function cubicWeight(t: number): number {
  const a = -0.5; // Catmull-Rom bicubic kernel
  const absT = Math.abs(t);
  if (absT <= 1) {
    return (a + 2) * absT * absT * absT - (a + 3) * absT * absT + 1;
  }
  if (absT < 2) {
    return a * absT * absT * absT - 5 * a * absT * absT + 8 * a * absT - 4 * a;
  }
  return 0;
}

/**
 * High-quality bicubic (Catmull-Rom) upscaling on a float grayscale buffer.
 */
export function upscaleGrayBicubic(
  src: Float32Array,
  srcW: number,
  srcH: number,
  scale: number,
): { width: number; height: number; data: Float32Array } {
  if (scale <= 1) {
    return { width: srcW, height: srcH, data: new Float32Array(src) };
  }
  const dstW = Math.round(srcW * scale);
  const dstH = Math.round(srcH * scale);
  const temp = new Float32Array(dstW * srcH);
  const out = new Float32Array(dstW * dstH);

  // Horizontal pass
  for (let x = 0; x < dstW; x += 1) {
    const sx = (x + 0.5) / scale - 0.5;
    const ix = Math.floor(sx);
    const fx = sx - ix;
    const w0 = cubicWeight(fx + 1);
    const w1 = cubicWeight(fx);
    const w2 = cubicWeight(fx - 1);
    const w3 = cubicWeight(fx - 2);
    const x0 = Math.max(0, Math.min(srcW - 1, ix - 1));
    const x1 = Math.max(0, Math.min(srcW - 1, ix));
    const x2 = Math.max(0, Math.min(srcW - 1, ix + 1));
    const x3 = Math.max(0, Math.min(srcW - 1, ix + 2));

    for (let y = 0; y < srcH; y += 1) {
      const row = y * srcW;
      const v =
        (src[row + x0] ?? 255) * w0 +
        (src[row + x1] ?? 255) * w1 +
        (src[row + x2] ?? 255) * w2 +
        (src[row + x3] ?? 255) * w3;
      temp[y * dstW + x] = Math.max(0, Math.min(255, v));
    }
  }

  // Vertical pass
  for (let y = 0; y < dstH; y += 1) {
    const sy = (y + 0.5) / scale - 0.5;
    const iy = Math.floor(sy);
    const fy = sy - iy;
    const w0 = cubicWeight(fy + 1);
    const w1 = cubicWeight(fy);
    const w2 = cubicWeight(fy - 1);
    const w3 = cubicWeight(fy - 2);
    const y0 = Math.max(0, Math.min(srcH - 1, iy - 1)) * dstW;
    const y1 = Math.max(0, Math.min(srcH - 1, iy)) * dstW;
    const y2 = Math.max(0, Math.min(srcH - 1, iy + 1)) * dstW;
    const y3 = Math.max(0, Math.min(srcH - 1, iy + 2)) * dstW;
    const outRow = y * dstW;

    for (let x = 0; x < dstW; x += 1) {
      const v =
        (temp[y0 + x] ?? 255) * w0 +
        (temp[y1 + x] ?? 255) * w1 +
        (temp[y2 + x] ?? 255) * w2 +
        (temp[y3 + x] ?? 255) * w3;
      out[outRow + x] = Math.max(0, Math.min(255, v));
    }
  }

  return { width: dstW, height: dstH, data: out };
}

/**
 * Separable Gaussian blur on a float grayscale buffer to suppress JPEG ringing
 * before sub-pixel iso-contour extraction.
 */
export function gaussianBlurGray(
  src: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  if (sigma <= 0.05) {
    return new Float32Array(src);
  }
  const radius = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const val = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = val;
    sum += val;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] = (kernel[i] ?? 0) / sum;
  }

  const temp = new Float32Array(width * height);
  const out = new Float32Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = Math.max(0, Math.min(width - 1, x + k));
        acc += (src[row + sx] ?? 255) * (kernel[k + radius] ?? 0);
      }
      temp[row + x] = acc;
    }
  }

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = Math.max(0, Math.min(height - 1, y + k));
        acc += (temp[sy * width + x] ?? 255) * (kernel[k + radius] ?? 0);
      }
      out[row + x] = acc;
    }
  }

  return out;
}
