import { charsetClassIndices, ctcGreedyDecode, digitClassIndices, DIRECTORY_TEXT_CHARSET } from './ctc';
import type { GrayImage, LineRecognizer, PixelBox, RecognitionMode, RecognitionResult } from './types';

/** PaddleOCR recognition input: 3 x 48 x W, at least 320 wide. */
export const REC_INPUT_HEIGHT = 48;
export const REC_MIN_INPUT_WIDTH = 320;
const REC_MAX_INPUT_WIDTH = 3200;
/** Padding added around a field crop, as a fraction of the crop height. */
const CROP_PAD_X_RATIO = 0.3;
const CROP_PAD_Y_RATIO = 0.12;

/** The parts of onnxruntime-web / onnxruntime-node that the recognizer uses. */
export interface OrtTensorLike {
  data: unknown;
  dims: readonly number[];
  dispose?: () => void;
}
export interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensorLike>>;
}
export interface OrtModuleLike {
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown;
}

export interface RecInput {
  data: Float32Array;
  width: number;
}

/**
 * Crops a field, scales it to 48 px high and normalises it the way PaddleOCR
 * does ((v / 255 - 0.5) / 0.5, gray copied to 3 channels, right-padded with 0).
 */
export function prepareRecInput(gray: GrayImage, box: PixelBox): RecInput {
  const crop = paddedCrop(gray, box);
  const cropW = crop.x1 - crop.x0;
  const cropH = crop.y1 - crop.y0;
  const scaledW = Math.min(REC_MAX_INPUT_WIDTH, Math.max(1, Math.ceil((REC_INPUT_HEIGHT * cropW) / cropH)));
  const width = Math.max(REC_MIN_INPUT_WIDTH, scaledW);
  const plane = width * REC_INPUT_HEIGHT;
  const data = new Float32Array(plane * 3);

  for (let y = 0; y < REC_INPUT_HEIGHT; y++) {
    const sy = crop.y0 + ((y + 0.5) * cropH) / REC_INPUT_HEIGHT - 0.5;
    for (let x = 0; x < scaledW; x++) {
      const sx = crop.x0 + ((x + 0.5) * cropW) / scaledW - 0.5;
      const v = (sampleGray(gray, sx, sy) / 255 - 0.5) / 0.5;
      const i = y * width + x;
      data[i] = v;
      data[plane + i] = v;
      data[2 * plane + i] = v;
    }
  }
  return { data, width };
}

function paddedCrop(gray: GrayImage, box: PixelBox): PixelBox {
  const h = Math.max(1, box.y1 - box.y0);
  const padX = Math.round(h * CROP_PAD_X_RATIO);
  const padY = Math.round(h * CROP_PAD_Y_RATIO);
  const x0 = Math.min(Math.max(0, box.x0 - padX), gray.width - 1);
  const y0 = Math.min(Math.max(0, box.y0 - padY), gray.height - 1);
  // Never collapse to an empty crop, even for a degenerate box.
  return {
    x0,
    y0,
    x1: Math.max(x0 + 1, Math.min(gray.width, box.x1 + padX)),
    y1: Math.max(y0 + 1, Math.min(gray.height, box.y1 + padY)),
  };
}

function sampleGray(gray: GrayImage, x: number, y: number): number {
  const { width, height, data } = gray;
  const cx = Math.min(Math.max(x, 0), width - 1);
  const cy = Math.min(Math.max(y, 0), height - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const top = data[y0 * width + x0] * (1 - fx) + data[y0 * width + x1] * fx;
  const bottom = data[y1 * width + x0] * (1 - fx) + data[y1 * width + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

export function createOnnxRecognizer(
  ort: OrtModuleLike,
  session: OrtSessionLike,
  dict: readonly string[]
): LineRecognizer {
  const digits = digitClassIndices(dict);
  const textClasses = charsetClassIndices(dict, DIRECTORY_TEXT_CHARSET);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  return {
    async recognize(gray: GrayImage, box: PixelBox, mode: RecognitionMode): Promise<RecognitionResult> {
      const input = prepareRecInput(gray, box);
      const tensor = new ort.Tensor('float32', input.data, [1, 3, REC_INPUT_HEIGHT, input.width]);
      const outputs = await session.run({ [inputName]: tensor });
      const out = outputs[outputName];
      if (!out || out.dims.length !== 3) {
        throw new Error('Recognition model returned an unexpected output shape.');
      }
      const [, timesteps, classes] = out.dims;
      const probs = out.data as Float32Array;
      const result = ctcGreedyDecode(probs, timesteps, classes, dict, mode === 'digits' ? digits : textClasses);
      out.dispose?.();
      return result;
    },
  };
}

/** Normalises a reading before two models' outputs are compared. */
export type ReadingNormalizer = (text: string, mode: RecognitionMode) => string;

/**
 * Reads every field with two different models. Where they agree the reading is
 * very likely right; where they differ, the second reading is attached so the
 * field can be flagged with both candidates for a person to pick.
 */
export function createCrossCheckRecognizer(
  primary: LineRecognizer,
  secondary: LineRecognizer,
  normalize: ReadingNormalizer
): LineRecognizer {
  return {
    async recognize(gray: GrayImage, box: PixelBox, mode: RecognitionMode): Promise<RecognitionResult> {
      const first = await primary.recognize(gray, box, mode);
      const second = await secondary.recognize(gray, box, mode);
      const a = normalize(first.text, mode);
      const b = normalize(second.text, mode);
      return a === b ? first : { ...first, alternative: b };
    },
  };
}
