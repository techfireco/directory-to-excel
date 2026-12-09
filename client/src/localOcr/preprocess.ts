import type { ColorImage, GrayImage } from './types';

/**
 * Levels cut on mean RGB brightness. Bold ink sits near 110, thin italic ink
 * near 130-160, the light pink watermark near 195 and paper at 255, so
 * everything brighter than the white point becomes paper.
 */
export const INK_BLACK_POINT = 125;
export const PAPER_WHITE_POINT = 200;

/** Gray value below which a pixel counts as ink for layout (mean RGB < ~175). */
export const INK_MASK_THRESHOLD = 170;

export function toCleanGray(
  image: ColorImage,
  blackPoint = INK_BLACK_POINT,
  whitePoint = PAPER_WHITE_POINT
): GrayImage {
  if (whitePoint <= blackPoint) {
    throw new Error('whitePoint must be greater than blackPoint.');
  }
  const { width, height, channels, data } = image;
  const out = new Uint8Array(width * height);
  const span = whitePoint - blackPoint;

  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    const mean = (data[p] + data[p + 1] + data[p + 2]) / 3;
    const level = ((mean - blackPoint) / span) * 255;
    out[i] = level <= 0 ? 0 : level >= 255 ? 255 : Math.round(level);
  }
  return { width, height, data: out };
}

/** 1 where the gray page has ink, 0 for paper. */
export function toInkMask(gray: GrayImage, threshold = INK_MASK_THRESHOLD): Uint8Array {
  const mask = new Uint8Array(gray.data.length);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = gray.data[i] < threshold ? 1 : 0;
  }
  return mask;
}
