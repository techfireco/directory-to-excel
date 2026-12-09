import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CropSpec, OcrObservation, OcrResponse } from '../parser/directoryParser.js';
import { isTesseractAvailable, runTesseractOcr } from './tesseractOcr.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
function findProjectRoot(startDir: string): string {
  let dir = startDir;
  while (dir !== path.dirname(dir)) {
    if (fsSync.existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}
const PROJECT_ROOT = findProjectRoot(__dirname);
const OCR_DIR = path.join(PROJECT_ROOT, 'server/ocr');
const OCR_BIN = path.join(OCR_DIR, 'vision-ocr');
const OCR_SWIFT = path.join(OCR_DIR, 'vision-ocr.swift');

let compilePromise: Promise<void> | null = null;

export function isLocalOcrSupported(): boolean {
  return process.platform === 'darwin' || isTesseractAvailable();
}

export async function ensureLocalOcrBinary(): Promise<string> {
  if (process.platform !== 'darwin') {
    throw new Error('macOS Vision OCR binary is only used on macOS.');
  }
  if (fsSync.existsSync(OCR_BIN)) {
    return OCR_BIN;
  }
  if (!compilePromise) {
    compilePromise = execFileAsync('swiftc', ['-O', OCR_SWIFT, '-o', OCR_BIN], {
      timeout: 120_000,
    })
      .then(() => undefined)
      .finally(() => {
        compilePromise = null;
      });
  }
  await compilePromise;
  return OCR_BIN;
}

export async function runLocalVisionOcr(imagePath: string): Promise<{
  ocr: OcrResponse;
  runCrops: (crops: CropSpec[]) => Promise<Record<string, OcrObservation[]>>;
  engineLabel: string;
  cleanup?: () => Promise<void>;
}> {
  if (process.platform !== 'darwin') {
    const tess = await runTesseractOcr(imagePath);
    return { ...tess, engineLabel: 'Tesseract Layout OCR (Linux)' };
  }

  const bin = await ensureLocalOcrBinary();
  const { stdout } = await execFileAsync(bin, [imagePath], {
    maxBuffer: 25 * 1024 * 1024,
    timeout: 60_000,
  });

  const ocr: OcrResponse = JSON.parse(stdout);
  if (!ocr || !Array.isArray(ocr.observations)) {
    throw new Error('Local Vision OCR returned malformed output.');
  }

  const runCrops = async (crops: CropSpec[]): Promise<Record<string, OcrObservation[]>> => {
    if (crops.length === 0) return {};
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dir-excel-crops-'));
    const cropsFile = path.join(tmpDir, 'crops.json');
    try {
      await fs.writeFile(cropsFile, JSON.stringify(crops), 'utf8');
      const { stdout: cropStdout } = await execFileAsync(bin, [imagePath, '--crops-json', cropsFile], {
        maxBuffer: 25 * 1024 * 1024,
        timeout: 60_000,
      });
      const parsed: OcrResponse = JSON.parse(cropStdout);
      return parsed.crops ?? {};
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  return { ocr, runCrops, engineLabel: 'macOS Vision Layout OCR' };
}
