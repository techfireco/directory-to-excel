/// <reference lib="webworker" />
// Runs the whole page extraction off the main thread, fully on-device.
import * as ort from 'onnxruntime-web/wasm';
import { extractDirectoryPage } from './extractPage';
import { normalizeReading } from './normalize';
import { createCrossCheckRecognizer, createOnnxRecognizer } from './recognizer';
import type { ColorImage, LineRecognizer } from './types';
import type { WorkerRequest, WorkerResponse } from './workerProtocol';

/** Primary reader, and a second model whose disagreements flag fields for review. */
const PRIMARY_MODEL = 'v6-small';
const CHECK_MODEL = 'en-v5';

declare const self: DedicatedWorkerGlobalScope;

// Model graphs carry harmless "unused initializer" warnings; only surface real errors.
ort.env.logLevel = 'error';

let recognizerPromise: Promise<LineRecognizer> | null = null;

function post(message: WorkerResponse): void {
  self.postMessage(message);
}

async function fetchOrThrow(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status}).`);
  return res;
}

async function loadModel(name: string): Promise<LineRecognizer> {
  const base = `${import.meta.env.BASE_URL}models/${name}/`;
  const [modelRes, dictRes] = await Promise.all([
    fetchOrThrow(`${base}inference.onnx`),
    fetchOrThrow(`${base}dict.json`),
  ]);
  const dict = (await dictRes.json()) as unknown;
  if (!Array.isArray(dict) || !dict.every((c) => typeof c === 'string')) {
    throw new Error(`Dictionary for model ${name} is malformed.`);
  }
  const session = await ort.InferenceSession.create(new Uint8Array(await modelRes.arrayBuffer()), {
    executionProviders: ['wasm'],
    logSeverityLevel: 3,
  });
  return createOnnxRecognizer(ort, session, dict);
}

function getRecognizer(requestId: string): Promise<LineRecognizer> {
  if (!recognizerPromise) {
    post({ type: 'progress', requestId, message: 'Loading OCR models (first time ~29 MB)…', fraction: 0 });
    recognizerPromise = Promise.all([loadModel(PRIMARY_MODEL), loadModel(CHECK_MODEL)])
      .then(([primary, check]) => createCrossCheckRecognizer(primary, check, normalizeReading))
      .catch((err: unknown) => {
        recognizerPromise = null;
        throw err;
      });
  }
  return recognizerPromise;
}

async function decodeImage(file: Blob): Promise<ColorImage> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot read images in a background worker.');
    ctx.drawImage(bitmap, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width, height, channels: 4, data };
  } finally {
    bitmap.close();
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { requestId, file, imageId, imageName } = event.data;
  try {
    const recognizer = await getRecognizer(requestId);
    const image = await decodeImage(file);
    const result = await extractDirectoryPage(image, recognizer, {
      imageId,
      imageName,
      onProgress: (message, fraction) => post({ type: 'progress', requestId, message, fraction }),
    });
    post({ type: 'result', requestId, result });
  } catch (err) {
    post({
      type: 'error',
      requestId,
      error: err instanceof Error ? err.message : 'On-device extraction failed.',
    });
  }
};
