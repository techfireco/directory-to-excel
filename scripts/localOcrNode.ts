// Node harness for the browser OCR engine: same pipeline, onnxruntime-node instead of onnxruntime-web.
import fs from 'node:fs';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import { normalizeReading } from '../client/src/localOcr/normalize';
import { createCrossCheckRecognizer, createOnnxRecognizer } from '../client/src/localOcr/recognizer';
import type { ColorImage, LineRecognizer } from '../client/src/localOcr/types';

export const MODELS_DIR = path.resolve(import.meta.dirname, '../client/public/models');

/** "v6-small" loads one model; "v6-small+en-v5" cross-checks the first with the second. */
export async function loadNodeRecognizer(spec: string): Promise<LineRecognizer> {
  const [primary, secondary] = spec.split('+');
  if (!secondary) return loadSingleRecognizer(primary);
  return createCrossCheckRecognizer(
    await loadSingleRecognizer(primary),
    await loadSingleRecognizer(secondary),
    normalizeReading
  );
}

async function loadSingleRecognizer(modelName: string): Promise<LineRecognizer> {
  const dir = path.join(MODELS_DIR, modelName);
  const dict = JSON.parse(fs.readFileSync(path.join(dir, 'dict.json'), 'utf8')) as string[];
  const session = await ort.InferenceSession.create(path.join(dir, 'inference.onnx'), {
    logSeverityLevel: 3,
  });
  return createOnnxRecognizer(ort, session, dict);
}

export async function loadColorImage(file: string): Promise<ColorImage> {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3 && info.channels !== 4) {
    throw new Error(`Unsupported channel count ${info.channels} in ${file}`);
  }
  return { width: info.width, height: info.height, channels: info.channels, data };
}
