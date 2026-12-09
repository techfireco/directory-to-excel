/** Decoded page pixels, RGB or RGBA, row-major. */
export interface ColorImage {
  width: number;
  height: number;
  channels: 3 | 4;
  data: Uint8Array | Uint8ClampedArray;
}

/** Single-channel page: 0 = ink, 255 = paper. */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Pixel box, x1/y1 exclusive. */
export interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type FieldKey = 'companyName' | 'officeLocation' | 'phone1' | 'phone2' | 'routeArea';

export interface RowLayout {
  band: PixelBox;
  fields: Partial<Record<FieldKey, PixelBox>>;
}

export interface PageLayout {
  rows: RowLayout[];
  headerBand: PixelBox | null;
  footerBand: PixelBox | null;
  gutterX: number;
  phoneWidth: number;
  skewDegrees: number;
}

export type RecognitionMode = 'text' | 'digits';

export interface RecognitionResult {
  text: string;
  /** Mean probability of the emitted characters, 0..1. */
  confidence: number;
  /** Lowest single-character probability, 0..1 (1 when nothing was emitted). */
  minCharConfidence: number;
  /** A second model's reading, present only when it disagrees with this one. */
  alternative?: string;
}

export interface LineRecognizer {
  recognize(gray: GrayImage, box: PixelBox, mode: RecognitionMode): Promise<RecognitionResult>;
}

export type ProgressCallback = (message: string, fraction: number) => void;
