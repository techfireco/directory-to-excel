import type { GrayImage } from './types';

const MAX_SKEW_DEGREES = 3;
const SKEW_STEP_DEGREES = 0.1;
/** Below this the page is treated as straight and left untouched. */
export const MIN_CORRECTED_SKEW_DEGREES = 0.15;
const MAX_SAMPLED_PIXELS = 60_000;

/**
 * Finds the angle at which ink lines up into the sharpest horizontal rows,
 * by shearing sampled ink points and scoring the row histogram.
 */
export function estimateSkewDegrees(mask: Uint8Array, width: number, height: number): number {
  const points = sampleInkPoints(mask, width, height);
  if (points.length < 100) return 0;

  let bestAngle = 0;
  let bestScore = -1;
  for (let a = -MAX_SKEW_DEGREES; a <= MAX_SKEW_DEGREES + 1e-9; a += SKEW_STEP_DEGREES) {
    const score = projectionScore(points, height, width, Math.tan((a * Math.PI) / 180));
    if (score > bestScore) {
      bestScore = score;
      bestAngle = a;
    }
  }
  return Math.round(bestAngle * 10) / 10;
}

function sampleInkPoints(mask: Uint8Array, width: number, height: number): Int32Array {
  let total = 0;
  for (let i = 0; i < mask.length; i++) total += mask[i];
  const stride = Math.max(1, Math.ceil(total / MAX_SAMPLED_PIXELS));
  const pts: number[] = [];
  let seen = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] && seen++ % stride === 0) pts.push(x, y);
    }
  }
  return Int32Array.from(pts);
}

function projectionScore(points: Int32Array, height: number, width: number, slope: number): number {
  const offset = Math.ceil(Math.abs(slope) * width);
  const bins = new Float64Array(height + 2 * offset + 1);
  for (let i = 0; i < points.length; i += 2) {
    const y = Math.round(points[i + 1] - points[i] * slope) + offset;
    if (y >= 0 && y < bins.length) bins[y]++;
  }
  let score = 0;
  for (let i = 0; i < bins.length; i++) score += bins[i] * bins[i];
  return score;
}

/** Straightens a page whose text lines slope by `degrees` (as estimateSkewDegrees reports). */
export function rotateGray(gray: GrayImage, degrees: number): GrayImage {
  const { width, height, data } = gray;
  const out = new Uint8Array(width * height).fill(255);
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = width / 2;
  const cy = height / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Inverse map: where in the source does this output pixel come from.
      const dx = x - cx;
      const dy = y - cy;
      const sx = cos * dx - sin * dy + cx;
      const sy = sin * dx + cos * dy + cy;
      out[y * width + x] = sampleBilinear(data, width, height, sx, sy);
    }
  }
  return { width, height, data: out };
}

function sampleBilinear(data: Uint8Array, width: number, height: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 255;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0;
  const fy = y - y0;
  const top = data[y0 * width + x0] * (1 - fx) + data[y0 * width + x1] * fx;
  const bottom = data[y1 * width + x0] * (1 - fx) + data[y1 * width + x1] * fx;
  return Math.round(top * (1 - fy) + bottom * fy);
}
