# Directory to Excel

A full-stack web application that extracts structured company entries from photos or scans of printed transport directories, displays them alongside an enlarged line-verification inspector and editable table, and exports reviewed data to a genuine `.xlsx` workbook.

## Features

- **Batch Image Upload**: Drag-and-drop or browse multiple JPG, PNG, or WebP directory pages with per-image extraction progress and one-click retry on failures.
- **Layout-Aware Extraction**:
  - Built-in local macOS Vision OCR engine (`server/ocr/vision-ocr.swift`) with adaptive Lanczos upscaling, luminance sharpening, skew compensation, and targeted second-pass cell cropping.
  - Optional server-side Cloud Vision AI (`GEMINI_API_KEY` or `OPENAI_API_KEY`), keeping API keys strictly on the server.
- **Rule-Enforcing Parser & Validator**:
  - Preserves exact top-to-bottom order and vertical row alignment.
  - Keeps Office Location separate from Route / Service Area and preserves printed spellings and abbreviations without silent auto-correction.
  - Preserves duplicate company names as distinct rows.
  - Leaves genuinely absent Phone 2 blank; leaves unreadable digits blank and flags them (e.g., `Phone 2 unclear`) without guessing.
  - Captures printed page identifiers (e.g., `AHD - 40`) as `Source Page` metadata, falling back to filename when absent, and excludes page headings/footers from company entries.
- **Interactive Review Workbench**:
  - Split-screen layout pairing the original page image and an **Enlarged Line Inspector** canvas with an inline-editable results table.
  - Highlights unclear fields, supports a **Needs review** filter (without excluding rows from export), inline editing, adding missed rows, and deleting incorrect rows.
- **Genuine Excel (`.xlsx`) Export**:
  - Exports all reviewed rows with frozen header row, AutoFilter, readable column widths, and strict text formatting (`@`) on Phone 1 and Phone 2 so leading zeroes are preserved.

## Browser OCR (on-device, default engine)

The default engine runs entirely in the browser tab: the page image never leaves the device, and any modern browser works (no macOS, no API key).

How it reads a page, line by line:

1. **Colour cleanup**: a levels cut on RGB brightness keeps printed ink and drops the light pink watermark.
2. **Geometry first**: red rules split off the header and footer (page id such as `AHD - 40`); a horizontal ink profile gives one band per printed line; dotted leaders are found by their steady rhythm (same size, same baseline, even pitch) and become field separators; the Phone 1 | Phone 2 gutter is the empty mid-page column with dense columns on both sides.
3. **Field-by-field recognition**: each field crop goes through official PaddleOCR recognition models (`PP-OCRv6_small_rec`, cross-checked by `en_PP-OCRv5_mobile_rec`) with ONNX Runtime Web in a Web Worker. Phones decode with digits only; text decodes with the directory's character set.
4. **Honest review flags**: a phone that is not exactly 10 digits is left blank and flagged. Where the two models disagree, the field is flagged and the review note shows the other reading.

Measured on a sample page (51 rows; sample pages are kept out of this public repo, put your own in `client/src/localOcr/__fixtures__/`): phones 100/102, names 48/51, routes 42/51, office locations 19/51 (tiny italic print). 38 of the 46 wrong cells are flagged for review. About 12 s per page in Chrome with multi-threading, about 35 s without it.

```bash
npm run setup:ocr   # downloads the models (~29 MB) into client/public/models
npm run eval:ocr    # scores the engine against the hand transcription
```

Multi-threading needs cross-origin isolation. The Express server and the Vite dev server send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. If a proxy in front of the app strips them, OCR still works, just single-threaded.

## Prerequisites & Setup

- **Node.js** 20+ and **npm**
- **macOS with Swift/Xcode Command Line Tools** for the built-in local Vision OCR engine (or configure an external Vision AI key in `.env` on any OS).

### 1. Install dependencies & build

```bash
npm install
npm run build
```

This compiles the native `server/ocr/vision-ocr` helper binary, builds the React client into `dist/client`, and compiles the Express TypeScript server into `dist/server`.

### 2. Optional: Configure External Vision AI Keys

No API key is required on macOS — the built-in local layout OCR runs offline out of the box.

To optionally enable Google Gemini Vision or OpenAI Vision, copy `.env.example` to `.env` and add your server-side key:

```bash
cp .env.example .env
```

Edit `.env`:

```env
PORT=3001
EXTRACTION_ENGINE=auto
GEMINI_API_KEY=your_gemini_api_key_here
# or:
OPENAI_API_KEY=your_openai_api_key_here
```

Keys are read only by the Express server (`server/src/index.ts`) and are never exposed to client code.

## Running the App

### Production / Single-Server Mode

```bash
npm run build
npm start
```

Open `http://localhost:3001`.

### Development Mode (Hot Reload)

```bash
npm run dev
```

Runs the Express API on `http://localhost:3001` and the Vite dev server on `http://localhost:5173` (proxying `/api/*`).

## Docker / Coolify Deployment

The build downloads the browser OCR models from huggingface.co/PaddlePaddle, so the build step needs internet access.

This repository includes a production [Dockerfile](Dockerfile) configured for Linux containers (such as Coolify):

- Installs `tesseract-ocr` (`eng`) for built-in local layout-aware OCR when no AI key is configured.
- Optionally uses `GEMINI_API_KEY` or `OPENAI_API_KEY` if configured in Coolify **Environment Variables**.
- Listens on port `3001` (`PORT=3001`) with a built-in `/api/health` healthcheck.

## Running Tests

```bash
npm test
```
