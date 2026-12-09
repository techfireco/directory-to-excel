import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EngineCapabilities,
  ExcelExportRow,
  ExtractedPageResult,
  ExtractionEngine,
} from '../../shared/types.js';
import { parseDirectoryOcr } from './parser/directoryParser.js';
import { extractWithGeminiVision, extractWithOpenAiVision } from './services/aiVision.js';
import { generateExcelWorkbook } from './services/excelExport.js';
import { isLocalOcrSupported, runLocalVisionOcr } from './services/ocrRunner.js';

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
const DIST_CLIENT = path.join(PROJECT_ROOT, 'dist/client');

const app = express();
app.use(express.json({ limit: '15mb' }));
// Cross-origin isolation lets the in-browser OCR worker use several CPU threads.
app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB per image
  },
});

function detectImageType(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return null;
}

function getEngineCapabilities(): EngineCapabilities {
  const localAvailable = isLocalOcrSupported();
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const openaiConfigured = Boolean(process.env.OPENAI_API_KEY?.trim());

  const envMode = (process.env.EXTRACTION_ENGINE ?? 'auto').trim().toLowerCase();
  let defaultEngine: ExtractionEngine = 'local';

  if (envMode === 'gemini' && geminiConfigured) defaultEngine = 'gemini';
  else if (envMode === 'openai' && openaiConfigured) defaultEngine = 'openai';
  else if (envMode === 'local' && localAvailable) defaultEngine = 'local';
  else {
    // Auto mode: use configured Vision AI if provided, otherwise local macOS Vision OCR
    if (geminiConfigured) defaultEngine = 'gemini';
    else if (openaiConfigured) defaultEngine = 'openai';
    else defaultEngine = 'local';
  }

  return {
    localAvailable,
    geminiConfigured,
    openaiConfigured,
    defaultEngine,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    capabilities: getEngineCapabilities(),
  });
});

app.post('/api/extract', upload.single('image'), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'No image file provided.' });
    return;
  }

  const detected = detectImageType(file.buffer);
  if (!detected) {
    res.status(400).json({
      error: 'Unsupported or corrupted image file. Please upload a valid JPG, PNG, or WebP image.',
    });
    return;
  }

  const imageId = String(req.body?.imageId || `img-${Date.now()}`);
  const imageName = String(req.body?.imageName || file.originalname || 'directory-page');
  const requestedEngine = String(req.body?.engine || 'auto').toLowerCase() as ExtractionEngine;
  const caps = getEngineCapabilities();
  const effectiveEngine =
    requestedEngine === 'auto' ? caps.defaultEngine : requestedEngine;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dir-excel-img-'));
  const tmpFile = path.join(tmpDir, `upload${detected.ext}`);

  try {
    await fs.writeFile(tmpFile, file.buffer);

    let parsed: {
      entries: ExtractedPageResult['entries'];
      pageIdentifier: string | null;
      pageHeading: string | null;
    };
    let engineUsed = '';
    let imageWidth = 0;
    let imageHeight = 0;
    const warnings: string[] = [];

    if (effectiveEngine === 'gemini') {
      parsed = await extractWithGeminiVision(tmpFile, detected.mime, imageId, imageName);
      engineUsed = `Gemini Vision (${process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash'})`;
      // Also attach local row boxes when running on macOS so row-strip zoom highlights work
      if (caps.localAvailable) {
        let cleanup: (() => Promise<void>) | undefined;
        try {
          const local = await runLocalVisionOcr(tmpFile);
          cleanup = local.cleanup;
          imageWidth = local.ocr.width;
          imageHeight = local.ocr.height;
          const localParsed = await parseDirectoryOcr(local.ocr, imageId, imageName, local.runCrops);
          attachFallbackRowBoxes(parsed.entries, localParsed.entries);
        } catch {
          // Non-fatal: Vision AI entries remain valid without bounding boxes
        } finally {
          await cleanup?.();
        }
      }
    } else if (effectiveEngine === 'openai') {
      parsed = await extractWithOpenAiVision(tmpFile, detected.mime, imageId, imageName);
      engineUsed = `OpenAI Vision (${process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini'})`;
      if (caps.localAvailable) {
        let cleanup: (() => Promise<void>) | undefined;
        try {
          const local = await runLocalVisionOcr(tmpFile);
          cleanup = local.cleanup;
          imageWidth = local.ocr.width;
          imageHeight = local.ocr.height;
          const localParsed = await parseDirectoryOcr(local.ocr, imageId, imageName, local.runCrops);
          attachFallbackRowBoxes(parsed.entries, localParsed.entries);
        } catch {
          // Non-fatal
        } finally {
          await cleanup?.();
        }
      }
    } else {
      if (!caps.localAvailable) {
        res.status(503).json({
          error:
            'No local OCR engine is available on this host and no Vision AI key (GEMINI_API_KEY or OPENAI_API_KEY) is configured on the server.',
        });
        return;
      }
      const local = await runLocalVisionOcr(tmpFile);
      const debugLog: string[] = [];
      try {
        imageWidth = local.ocr.width;
        imageHeight = local.ocr.height;
        parsed = await parseDirectoryOcr(local.ocr, imageId, imageName, local.runCrops, debugLog);
        engineUsed = local.engineLabel;
        if (req.body?.debug === '1') {
          warnings.push(...debugLog);
        }
      } finally {
        await local.cleanup?.();
      }
    }

    if (parsed.entries.length === 0) {
      res.status(422).json({
        error:
          'No directory entries could be extracted from this image. Check that the photo is sharp, oriented upright, and shows printed company lines.',
      });
      return;
    }

    if (!parsed.pageIdentifier) {
      warnings.push(
        `Printed page identifier not detected — using filename "${imageName}" as Source Page.`
      );
    }

    const result: ExtractedPageResult = {
      imageId,
      imageName,
      imageWidth,
      imageHeight,
      pageIdentifier: parsed.pageIdentifier,
      pageHeading: parsed.pageHeading,
      engineUsed,
      entries: parsed.entries,
      warnings,
    };

    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected extraction error.';
    console.error('[extract error]', message);
    res.status(500).json({ error: message });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
});

/**
 * Matches AI-extracted entries to local OCR row boxes by phone1 or company prefix
 * so the Enlarged Line Inspector zooms smoothly to the right printed line.
 */
function attachFallbackRowBoxes(
  aiEntries: ExtractedPageResult['entries'],
  localEntries: ExtractedPageResult['entries']
): void {
  const used = new Set<number>();
  for (let i = 0; i < aiEntries.length; i++) {
    const ai = aiEntries[i];
    let matchIdx = localEntries.findIndex(
      (loc, j) => !used.has(j) && ai.phone1 && loc.phone1 === ai.phone1
    );
    if (matchIdx < 0 && ai.companyName) {
      const prefix = ai.companyName.slice(0, 12).toUpperCase();
      matchIdx = localEntries.findIndex(
        (loc, j) => !used.has(j) && loc.companyName.toUpperCase().startsWith(prefix)
      );
    }
    if (matchIdx >= 0) {
      used.add(matchIdx);
      ai.rowBox = localEntries[matchIdx].rowBox;
      ai.fieldBoxes = localEntries[matchIdx].fieldBoxes;
    }
  }
}

const preparedExports = new Map<
  string,
  { buffer: Buffer; filename: string; expiresAt: number }
>();

function sanitizeExportFilename(raw?: unknown): string {
  const cleaned = String(raw || 'directory-entries')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (cleaned || 'directory-entries').replace(/\.xlsx$/i, '') + '.xlsx';
}

app.post('/api/export/prepare', async (req, res) => {
  try {
    const rows = req.body?.rows as ExcelExportRow[] | undefined;
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: 'Cannot export an empty dataset. Extract or add at least one row.' });
      return;
    }

    const safeFilename = sanitizeExportFilename(req.body?.filename);
    const buffer = await generateExcelWorkbook(rows);
    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    // Clean expired entries
    const now = Date.now();
    for (const [k, v] of preparedExports.entries()) {
      if (v.expiresAt < now) preparedExports.delete(k);
    }

    preparedExports.set(token, {
      buffer,
      filename: safeFilename,
      expiresAt: now + 5 * 60_000,
    });

    res.json({
      downloadUrl: `/api/export/file/${encodeURIComponent(token)}`,
      filename: safeFilename,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate Excel workbook.';
    console.error('[export prepare error]', message);
    res.status(500).json({ error: message });
  }
});

app.get('/api/export/file/:token', (req, res) => {
  const item = preparedExports.get(req.params.token);
  if (!item || item.expiresAt < Date.now()) {
    preparedExports.delete(req.params.token);
    res.status(404).json({ error: 'Prepared Excel file has expired. Please click Download Excel again.' });
    return;
  }

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${item.filename}"`);
  res.setHeader('Content-Length', item.buffer.length);
  res.send(item.buffer);
});

app.post('/api/export', async (req, res) => {
  try {
    const rows = req.body?.rows as ExcelExportRow[] | undefined;
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: 'Cannot export an empty dataset. Extract or add at least one row.' });
      return;
    }

    const safeFilename = sanitizeExportFilename(req.body?.filename);
    const buffer = await generateExcelWorkbook(rows);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate Excel workbook.';
    console.error('[export error]', message);
    res.status(500).json({ error: message });
  }
});

// Serve built client assets when available (production or single-server run)
if (fsSync.existsSync(path.join(DIST_CLIENT, 'index.html'))) {
  app.use(express.static(DIST_CLIENT));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(DIST_CLIENT, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3001);
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    const caps = getEngineCapabilities();
    console.log(`Directory to Excel server listening on http://localhost:${PORT}`);
    console.log(
      `Capabilities: local=${caps.localAvailable}, gemini=${caps.geminiConfigured}, openai=${caps.openaiConfigured}, default=${caps.defaultEngine}`
    );
  });
}

export { app };
