import type {
  DirectoryEntry,
  ExtractedPageResult,
  NormalizedBox,
  UnclearFieldKey,
} from '@shared/types';
import { estimateSkewDegrees, MIN_CORRECTED_SKEW_DEGREES, rotateGray } from './deskew';
import { analyzeLayout } from './layout';
import {
  cleanText,
  FIELD_LABELS,
  parsePageIdentifier,
  readPhoneField,
  readTextField,
  type FieldReading,
} from './normalize';
import { toCleanGray, toInkMask } from './preprocess';
import type {
  ColorImage,
  GrayImage,
  LineRecognizer,
  PixelBox,
  ProgressCallback,
  RecognitionResult,
  RowLayout,
} from './types';

export const LOCAL_ENGINE_LABEL = 'Browser OCR (PaddleOCR, on-device)';
const TEXT_FIELDS = ['companyName', 'officeLocation', 'routeArea'] as const;
const PHONE_FIELDS = ['phone1', 'phone2'] as const;

/** Gentler levels for the recognizer than for layout: thin italic strokes must survive. */
export const REC_BLACK_POINT = 90;
export const REC_WHITE_POINT = 215;

export interface ExtractPageOptions {
  imageId: string;
  imageName: string;
  onProgress?: ProgressCallback;
}

export async function extractDirectoryPage(
  image: ColorImage,
  recognizer: LineRecognizer,
  options: ExtractPageOptions
): Promise<ExtractedPageResult> {
  const report = options.onProgress ?? (() => undefined);
  report('Cleaning page and finding rows…', 0.02);

  const { gray, skewDegrees } = straighten(toCleanGray(image));
  const layout = analyzeLayout(toInkMask(gray), gray.width, gray.height);
  const softGray = toCleanGray(image, REC_BLACK_POINT, REC_WHITE_POINT);
  const recGray = paintPaper(rotateIfNeeded(softGray, skewDegrees), layout.leaderBoxes);
  const warnings = layoutWarnings(layout.rows.length, skewDegrees);

  const pageIdentifier = await readBand(recognizer, recGray, layout.footerBand, parsePageIdentifier);
  const pageHeading = await readBand(recognizer, recGray, layout.headerBand, (t) => cleanText(t) || null);
  const sourcePage = pageIdentifier ?? options.imageName;

  const entries: DirectoryEntry[] = [];
  for (let i = 0; i < layout.rows.length; i++) {
    report(`Reading row ${i + 1} of ${layout.rows.length}…`, 0.05 + (0.95 * i) / layout.rows.length);
    entries.push(await readRow(recognizer, recGray, layout.rows[i], i, { ...options, sourcePage }));
  }
  report('Done', 1);

  return {
    imageId: options.imageId,
    imageName: options.imageName,
    imageWidth: image.width,
    imageHeight: image.height,
    pageIdentifier,
    pageHeading,
    engineUsed: LOCAL_ENGINE_LABEL,
    entries,
    warnings,
  };
}

function straighten(gray: GrayImage): { gray: GrayImage; skewDegrees: number } {
  const skewDegrees = estimateSkewDegrees(toInkMask(gray), gray.width, gray.height);
  return { gray: rotateIfNeeded(gray, skewDegrees), skewDegrees };
}

function rotateIfNeeded(gray: GrayImage, skewDegrees: number): GrayImage {
  return Math.abs(skewDegrees) < MIN_CORRECTED_SKEW_DEGREES ? gray : rotateGray(gray, skewDegrees);
}

function layoutWarnings(rowCount: number, skewDegrees: number): string[] {
  const warnings: string[] = [];
  if (rowCount === 0) warnings.push('No directory rows were found on this page.');
  if (Math.abs(skewDegrees) >= 2) {
    warnings.push(`Page was tilted ${skewDegrees.toFixed(1)}°; check rows near the edges.`);
  }
  return warnings;
}

/** Copy of the page with the given boxes (leader dots) turned to paper. */
function paintPaper(gray: GrayImage, boxes: readonly PixelBox[]): GrayImage {
  const data = new Uint8Array(gray.data);
  for (const b of boxes) {
    for (let y = b.y0; y < b.y1; y++) data.fill(255, y * gray.width + b.x0, y * gray.width + b.x1);
  }
  return { ...gray, data };
}

async function readBand<T>(
  recognizer: LineRecognizer,
  gray: GrayImage,
  band: PixelBox | null,
  parse: (text: string) => T | null
): Promise<T | null> {
  if (!band) return null;
  const ink = inkBounds(gray, band);
  if (!ink) return null;
  const rec = await recognizer.recognize(gray, ink, 'text');
  return parse(rec.text);
}

function inkBounds(gray: GrayImage, region: PixelBox): PixelBox | null {
  const mask = toInkMask(gray);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      if (!mask[y * gray.width + x]) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x + 1);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y + 1);
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

interface RowContext extends ExtractPageOptions {
  sourcePage: string;
}

async function readRow(
  recognizer: LineRecognizer,
  gray: GrayImage,
  row: RowLayout,
  index: number,
  ctx: RowContext
): Promise<DirectoryEntry> {
  const readings = {} as Record<UnclearFieldKey, FieldReading>;
  const confidences: number[] = [];

  for (const field of [...TEXT_FIELDS, ...PHONE_FIELDS]) {
    const box = row.fields[field];
    const isPhone = field === 'phone1' || field === 'phone2';
    const rec = box ? await recognizeField(recognizer, gray, lineBox(box, row.band), isPhone) : null;
    if (rec === 'failed') {
      readings[field] = { value: '', issue: `${FIELD_LABELS[field]} unclear (could not be read)` };
      continue;
    }
    if (rec) confidences.push(rec.confidence);
    readings[field] = isPhone ? readPhoneField(field, rec) : readTextField(field, rec);
  }
  if (!row.fields.companyName) readings.companyName = { value: '', issue: 'Company Name unclear' };
  if (!row.fields.phone1) readings.phone1 = { value: '', issue: 'Phone 1 unclear' };

  const unclearFields = (Object.keys(readings) as UnclearFieldKey[]).filter((k) => readings[k].issue);
  return {
    id: `${ctx.imageId}-local-${index + 1}`,
    companyName: readings.companyName.value,
    officeLocation: readings.officeLocation.value,
    phone1: readings.phone1.value,
    phone2: readings.phone2.value,
    routeArea: readings.routeArea.value,
    sourcePage: ctx.sourcePage,
    reviewNote: unclearFields.map((k) => readings[k].issue).join('; '),
    unclearFields,
    imageId: ctx.imageId,
    imageName: ctx.imageName,
    rowBox: normalizeBox(row.band, gray),
    fieldBoxes: normalizeFieldBoxes(row, gray),
    confidence: confidences.length ? Math.min(...confidences) : 0,
  };
}

/** One unreadable field must not fail the whole page; it is flagged instead. */
async function recognizeField(
  recognizer: LineRecognizer,
  gray: GrayImage,
  box: PixelBox,
  isPhone: boolean
): Promise<RecognitionResult | 'failed'> {
  try {
    return await recognizer.recognize(gray, box, isPhone ? 'digits' : 'text');
  } catch {
    return 'failed';
  }
}

/** Field crop: its own columns, the full row height (measured better than a tight ink box). */
function lineBox(field: PixelBox, band: PixelBox): PixelBox {
  return { x0: field.x0, x1: field.x1, y0: Math.min(band.y0, field.y0), y1: Math.max(band.y1, field.y1) };
}

function normalizeBox(b: PixelBox, gray: GrayImage): NormalizedBox {
  return {
    x: b.x0 / gray.width,
    y: b.y0 / gray.height,
    w: (b.x1 - b.x0) / gray.width,
    h: (b.y1 - b.y0) / gray.height,
  };
}

function normalizeFieldBoxes(row: RowLayout, gray: GrayImage): Partial<Record<UnclearFieldKey, NormalizedBox>> {
  const out: Partial<Record<UnclearFieldKey, NormalizedBox>> = {};
  for (const [key, box] of Object.entries(row.fields)) {
    if (box) out[key as UnclearFieldKey] = normalizeBox(lineBox(box, row.band), gray);
  }
  return out;
}
