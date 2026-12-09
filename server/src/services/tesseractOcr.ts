import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { CropSpec, OcrObservation, OcrResponse } from '../parser/directoryParser.js';

const execFileAsync = promisify(execFile);

interface TsvWord {
  block: number;
  par: number;
  line: number;
  x: number;
  y: number;
  w: number;
  h: number;
  conf: number;
  text: string;
}

let cachedTesseractAvail: boolean | null = null;

export function isTesseractAvailable(): boolean {
  if (cachedTesseractAvail !== null) return cachedTesseractAvail;
  try {
    execFileSync('tesseract', ['--version'], { stdio: 'ignore' });
    cachedTesseractAvail = true;
  } catch {
    cachedTesseractAvail = false;
  }
  return cachedTesseractAvail;
}

function parseTsvToObservations(tsv: string, imgW: number, imgH: number): OcrObservation[] {
  const lines = tsv.split(/\r?\n/);
  const words: TsvWord[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue;
    const text = cols.slice(11).join('\t').trim();
    if (!text) continue;

    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const confRaw = Number(cols[10]);

    if (!Number.isFinite(left) || !Number.isFinite(top) || width <= 0 || height <= 0) continue;

    words.push({
      block: Number(cols[2]),
      par: Number(cols[3]),
      line: Number(cols[4]),
      x: Math.max(0, left / imgW),
      y: Math.max(0, top / imgH),
      w: Math.min(1, width / imgW),
      h: Math.min(1, height / imgH),
      conf: confRaw >= 0 ? Math.min(1, confRaw / 100) : 0.5,
      text,
    });
  }

  // Group adjacent words in the same Tesseract line unless separated by a column gap
  const observations: OcrObservation[] = [];
  let current: TsvWord[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const xMin = Math.min(...current.map((w) => w.x));
    const yMin = Math.min(...current.map((w) => w.y));
    const xMax = Math.max(...current.map((w) => w.x + w.w));
    const yMax = Math.max(...current.map((w) => w.y + w.h));
    const text = current.map((w) => w.text).join(' ');
    const minConf = Math.min(...current.map((w) => w.conf));
    observations.push({
      text,
      confidence: minConf,
      alternatives: [{ text, confidence: minConf }],
      box: { x: xMin, y: yMin, w: xMax - xMin, h: yMax - yMin },
    });
    current = [];
  };

  for (const w of words) {
    const prev = current[current.length - 1];
    if (prev) {
      const sameLine =
        prev.block === w.block && prev.par === w.par && prev.line === w.line;
      const gap = w.x - (prev.x + prev.w);
      if (sameLine && gap >= -0.01 && gap <= 0.022) {
        current.push(w);
        continue;
      }
      flush();
    }
    current.push(w);
  }
  flush();

  return observations;
}

export async function runTesseractOcr(imagePath: string): Promise<{
  ocr: OcrResponse;
  runCrops: (crops: CropSpec[]) => Promise<Record<string, OcrObservation[]>>;
  cleanup: () => Promise<void>;
}> {
  if (!isTesseractAvailable()) {
    throw new Error(
      'Tesseract OCR is not installed in this environment. Install tesseract-ocr or configure GEMINI_API_KEY / OPENAI_API_KEY.'
    );
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dir-excel-tess-'));
  const cleanup = async () => {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    const meta = await sharp(imagePath).rotate().metadata();
    const origW = meta.width ?? 1000;
    const origH = meta.height ?? 1400;

    const targetW = 2400;
    const scale = Math.max(1, Math.min(3.2, targetW / origW));
    const scaledW = Math.round(origW * scale);
    const scaledH = Math.round(origH * scale);

    const processedPath = path.join(tmpDir, 'processed.png');
    await sharp(imagePath)
      .rotate()
      .resize(scaledW, scaledH, { kernel: 'lanczos3' })
      .grayscale()
      .sharpen({ sigma: 1.0 })
      .png()
      .toFile(processedPath);

    const { stdout: tsvOut } = await execFileAsync(
      'tesseract',
      [processedPath, 'stdout', '--psm', '6', '-l', 'eng', 'tsv'],
      { maxBuffer: 25 * 1024 * 1024, timeout: 60_000 }
    );

    const observations = parseTsvToObservations(tsvOut, scaledW, scaledH);

    const runCrops = async (crops: CropSpec[]): Promise<Record<string, OcrObservation[]>> => {
      if (crops.length === 0) return {};
      const out: Record<string, OcrObservation[]> = {};
      for (const spec of crops) {
        const left = Math.max(0, Math.min(scaledW - 4, Math.floor(spec.x * scaledW)));
        const top = Math.max(0, Math.min(scaledH - 4, Math.floor(spec.y * scaledH)));
        const width = Math.max(4, Math.min(scaledW - left, Math.ceil(spec.w * scaledW)));
        const height = Math.max(4, Math.min(scaledH - top, Math.ceil(spec.h * scaledH)));
        const cropPath = path.join(tmpDir, `crop-${spec.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`);

        await sharp(processedPath)
          .extract({ left, top, width, height })
          .extend({
            top: 16,
            bottom: 16,
            left: 16,
            right: 16,
            background: { r: 255, g: 255, b: 255, alpha: 1 },
          })
          .png()
          .toFile(cropPath);

        const { stdout: cropTsv } = await execFileAsync(
          'tesseract',
          [cropPath, 'stdout', '--psm', '7', '-l', 'eng', 'tsv'],
          { maxBuffer: 5 * 1024 * 1024, timeout: 15_000 }
        );
        out[spec.id] = parseTsvToObservations(cropTsv, width + 32, height + 32);
      }
      return out;
    };

    return {
      ocr: {
        width: origW,
        height: origH,
        observations,
        crops: {},
      },
      runCrops,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
