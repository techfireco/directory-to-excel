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

This repository includes a production [Dockerfile](Dockerfile) configured for Linux containers (such as Coolify):

- Installs `tesseract-ocr` (`eng`) for built-in local layout-aware OCR when no AI key is configured.
- Optionally uses `GEMINI_API_KEY` or `OPENAI_API_KEY` if configured in Coolify **Environment Variables**.
- Listens on port `3001` (`PORT=3001`) with a built-in `/api/health` healthcheck.

## Running Tests

```bash
npm test
```
