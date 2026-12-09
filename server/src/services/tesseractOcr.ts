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

interface Component {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  pixels: number[];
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

/**
 * Suppresses horizontal dotted/dashed leader runs in a grayscale image buffer
 * without removing real characters, punctuation periods, commas, or hyphens.
 */
export function suppressDotLeadersInGrayscale(
  gray: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(gray);
  const visited = new Uint8Array(width * height);
  const inkThreshold = 190;

  const components: Component[] = [];
  const queue = new Int32Array(width * height);

  // 8-neighbor connected components on dark pixels
  const dx = [-1, 0, 1, -1, 1, -1, 0, 1];
  const dy = [-1, -1, -1, 0, 0, 1, 1, 1];

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      if (visited[idx] || gray[idx] >= inkThreshold) continue;

      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = idx;
      visited[idx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      const pixels: number[] = [];

      while (qHead < qTail) {
        const cur = queue[qHead++];
        pixels.push(cur);
        const cx = cur % width;
        const cy = (cur - cx) / width;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // Abort tracking giant borders/margins (> 25% of page width/height)
        if (pixels.length > 50000) continue;

        for (let k = 0; k < 8; k++) {
          const nx = cx + dx[k];
          const ny = cy + dy[k];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (!visited[nIdx] && gray[nIdx] < inkThreshold) {
            visited[nIdx] = 1;
            queue[qTail++] = nIdx;
          }
        }
      }

      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      // Ignore full-page borders/lines
      if (w > width * 0.4 || h > height * 0.1) continue;

      components.push({
        minX,
        minY,
        maxX,
        maxY,
        w,
        h,
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        pixels,
      });
    }
  }

  // Estimate typical printed character height from non-dot glyph components
  const glyphHeights = components
    .filter((c) => c.h >= Math.max(10, height * 0.005) && c.h <= height * 0.04 && c.w >= 4)
    .map((c) => c.h)
    .sort((a, b) => a - b);

  const medCharH =
    glyphHeights.length > 0 ? glyphHeights[Math.floor(glyphHeights.length / 2)] : Math.round(height * 0.012);

  // Small dot-leader blobs (or 2-3 horizontally merged dots) are much shorter than letters/digits
  const maxDotH = Math.max(5, medCharH * 0.36);
  const maxDotW = Math.max(12, medCharH * 2.8);
  const dotCandidates = components
    .filter((c) => c.h <= maxDotH && c.w <= maxDotW && c.pixels.length <= maxDotH * maxDotW)
    .sort((a, b) => a.cy - b.cy || a.cx - b.cx);

  // Cluster dots into horizontal chains on the same baseline
  const yTol = Math.max(4, medCharH * 0.30);
  const maxGapX = Math.max(18, medCharH * 2.4);

  // Group roughly by horizontal scanband first
  const used = new Uint8Array(dotCandidates.length);
  for (let i = 0; i < dotCandidates.length; i++) {
    if (used[i]) continue;
    const seed = dotCandidates[i];
    const band = [i];
    for (let j = i + 1; j < dotCandidates.length; j++) {
      if (used[j]) continue;
      if (Math.abs(dotCandidates[j].cy - seed.cy) <= yTol) {
        band.push(j);
      } else if (dotCandidates[j].cy - seed.cy > yTol * 2) {
        break;
      }
    }

    band.sort((a, b) => dotCandidates[a].minX - dotCandidates[b].minX);

    // Split band into contiguous horizontal runs
    let run: number[] = [];
    const flushRun = () => {
      if (run.length >= 3) {
        for (const compIdx of run) {
          used[compIdx] = 1;
          const comp = dotCandidates[compIdx];
          const x0 = Math.max(0, comp.minX - 2);
          const x1 = Math.min(width - 1, comp.maxX + 2);
          const y0 = Math.max(0, comp.minY - 2);
          const y1 = Math.min(height - 1, comp.maxY + 2);
          for (let yy = y0; yy <= y1; yy++) {
            const off = yy * width;
            for (let xx = x0; xx <= x1; xx++) {
              out[off + xx] = 255;
            }
          }
        }
      }
      run = [];
    };

    for (const compIdx of band) {
      if (run.length === 0) {
        run.push(compIdx);
        continue;
      }
      const prev = dotCandidates[run[run.length - 1]];
      const cur = dotCandidates[compIdx];
      if (cur.minX - prev.maxX <= maxGapX) {
        run.push(compIdx);
      } else {
        flushRun();
        run.push(compIdx);
      }
    }
    flushRun();
  }

  return out;
}

function parseTsvToObservations(
  tsv: string,
  imgW: number,
  imgH: number,
  isCrop = false,
  isPhoneCrop = false
): OcrObservation[] {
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
      conf: confRaw >= 0 ? Math.min(1, confRaw / 100) : 0.4,
      text,
    });
  }

  // Sort by vertical center then horizontal x so sparse-mode (--psm 11) words merge cleanly
  words.sort((a, b) => {
    const ay = a.y + a.h / 2;
    const by = b.y + b.h / 2;
    if (Math.abs(ay - by) > Math.max(0.006, Math.min(a.h, b.h) * 0.5)) return ay - by;
    return a.x - b.x;
  });

  const observations: OcrObservation[] = [];
  let current: TsvWord[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const xMin = Math.min(...current.map((w) => w.x));
    const yMin = Math.min(...current.map((w) => w.y));
    const xMax = Math.max(...current.map((w) => w.x + w.w));
    const yMax = Math.max(...current.map((w) => w.y + w.h));
    const text = isPhoneCrop
      ? current.map((w) => w.text).join('')
      : current.map((w) => w.text).join(' ');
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
      const prevYMid = prev.y + prev.h / 2;
      const wYMid = w.y + w.h / 2;
      const sameRow = Math.abs(prevYMid - wYMid) <= Math.max(0.007, Math.min(prev.h, w.h) * 0.6);
      const gap = w.x - (prev.x + prev.w);
      const maxGap = isCrop ? 0.5 : 0.016;
      if (sameRow && gap >= -0.02 && gap <= maxGap) {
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

    const targetW = 2600;
    const scale = Math.max(1, Math.min(3.6, targetW / origW));
    const scaledW = Math.round(origW * scale);
    const scaledH = Math.round(origH * scale);

    // Upscale and enhance contrast before dot-leader suppression (no harsh sharpen haloing)
    const { data: grayBuf, info } = await sharp(imagePath)
      .rotate()
      .resize(scaledW, scaledH, { kernel: 'lanczos3' })
      .grayscale()
      .normalise()
      .linear(1.25, -20)
      .raw()
      .toBuffer({ resolveWithObject: true });

    const cleanedBuf = suppressDotLeadersInGrayscale(grayBuf, info.width, info.height);
    const processedPath = path.join(tmpDir, 'processed.png');
    await sharp(cleanedBuf, {
      raw: { width: info.width, height: info.height, channels: 1 },
    })
      .png()
      .toFile(processedPath);

    const { stdout: tsvOut } = await execFileAsync(
      'tesseract',
      [
        processedPath,
        'stdout',
        '--psm',
        '11',
        '-l',
        'eng',
        '-c',
        'tessedit_char_blacklist=[]{}|~@#$^_',
        'tsv',
      ],
      { maxBuffer: 25 * 1024 * 1024, timeout: 60_000 }
    );

    const observations = parseTsvToObservations(tsvOut, info.width, info.height);

    const runCrops = async (crops: CropSpec[]): Promise<Record<string, OcrObservation[]>> => {
      if (crops.length === 0) return {};
      const out: Record<string, OcrObservation[]> = {};

      const processOneCrop = async (spec: CropSpec) => {
        const left = Math.max(0, Math.min(info.width - 4, Math.floor(spec.x * info.width)));
        const top = Math.max(0, Math.min(info.height - 4, Math.floor(spec.y * info.height)));
        const width = Math.max(4, Math.min(info.width - left, Math.ceil(spec.w * info.width)));
        const height = Math.max(4, Math.min(info.height - top, Math.ceil(spec.h * info.height)));
        const cropPath = path.join(tmpDir, `crop-${spec.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`);

        const isPhoneCrop = spec.id.startsWith('phone');
        const zoom = isPhoneCrop ? 2 : 1;
        const pad = 24;
        const outW = width * zoom + pad * 2;
        const outH = height * zoom + pad * 2;

        let pipeline = sharp(processedPath)
          .extract({ left, top, width, height })
          .resize(width * zoom, height * zoom, { kernel: 'lanczos3' });

        if (isPhoneCrop) {
          pipeline = pipeline.threshold(180);
        }

        await pipeline
          .extend({
            top: pad,
            bottom: pad,
            left: pad,
            right: pad,
            background: { r: 255, g: 255, b: 255, alpha: 1 },
          })
          .png()
          .toFile(cropPath);

        const tessArgs = isPhoneCrop
          ? [
              cropPath,
              'stdout',
              '--psm',
              '7',
              '-l',
              'eng',
              '-c',
              'tessedit_char_whitelist=0123456789',
              'tsv',
            ]
          : [cropPath, 'stdout', '--psm', '7', '-l', 'eng', 'tsv'];

        let { stdout: cropTsv } = await execFileAsync('tesseract', tessArgs, {
          maxBuffer: 5 * 1024 * 1024,
          timeout: 15_000,
        });
        let parsed = parseTsvToObservations(cropTsv, outW, outH, true, isPhoneCrop);

        if (isPhoneCrop && parsed.length === 0) {
          const fallbackArgs = [
            cropPath,
            'stdout',
            '--psm',
            '6',
            '-l',
            'eng',
            '-c',
            'tessedit_char_whitelist=0123456789',
            'tsv',
          ];
          const res2 = await execFileAsync('tesseract', fallbackArgs, {
            maxBuffer: 5 * 1024 * 1024,
            timeout: 15_000,
          });
          parsed = parseTsvToObservations(res2.stdout, outW, outH, true, isPhoneCrop);
        }

        out[spec.id] = parsed;
      };

      const concurrency = 4;
      for (let i = 0; i < crops.length; i += concurrency) {
        await Promise.all(crops.slice(i, i + concurrency).map(processOneCrop));
      }
      return out;
    };

    return {
      ocr: {
        width: origW,
        height: origH,
        phoneConfidenceThreshold: 0.2,
        textConfidenceThreshold: 0.15,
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
