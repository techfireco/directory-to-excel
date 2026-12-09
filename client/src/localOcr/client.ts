import type { ExcelExportRow, ExtractedPageResult } from '@shared/types';
import type { WorkerRequest, WorkerResponse } from './workerProtocol';

type ProgressHandler = (message: string, fraction: number) => void;

/** A page that has made no progress for this long is treated as a dead worker. */
const STALL_TIMEOUT_MS = 120_000;

interface Pending {
  resolve: (result: ExtractedPageResult) => void;
  reject: (error: Error) => void;
  onProgress?: ProgressHandler;
  timer: ReturnType<typeof setTimeout>;
}

let worker: Worker | null = null;
const pending = new Map<string, Pending>();

/** Rejects every waiting page and drops the worker so the next page starts a fresh one. */
function failAll(message: string): void {
  const error = new Error(message);
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(error);
  }
  pending.clear();
  worker?.terminate();
  worker = null;
}

function armStallTimer(requestId: string): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    if (pending.has(requestId)) failAll('On-device OCR stopped responding. Please retry this page.');
  }, STALL_TIMEOUT_MS);
}

function handleMessage(event: MessageEvent<WorkerResponse>): void {
  const msg = event.data;
  const entry = pending.get(msg.requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  if (msg.type === 'progress') {
    pending.set(msg.requestId, { ...entry, timer: armStallTimer(msg.requestId) });
    entry.onProgress?.(msg.message, msg.fraction);
    return;
  }
  pending.delete(msg.requestId);
  if (msg.type === 'result') entry.resolve(msg.result);
  else entry.reject(new Error(msg.error));
}

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  created.onmessage = handleMessage;
  created.onmessageerror = () => failAll('The on-device OCR worker sent an unreadable message.');
  created.onerror = (event) => failAll(event.message || 'The on-device OCR worker crashed.');
  worker = created;
  return created;
}

/** Extracts one directory page entirely in this browser; the image never leaves the device. */
export function extractPageOnDevice(
  file: File,
  imageId: string,
  imageName: string,
  onProgress?: ProgressHandler
): Promise<ExtractedPageResult> {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject, onProgress, timer: armStallTimer(requestId) });
    try {
      const request: WorkerRequest = { requestId, file, imageId, imageName };
      getWorker().postMessage(request);
    } catch (err) {
      clearTimeout(pending.get(requestId)?.timer);
      pending.delete(requestId);
      reject(err instanceof Error ? err : new Error('Could not start on-device OCR.'));
    }
  });
}

function safeFilename(raw: string): string {
  const cleaned = raw
    .replace(/\.xlsx$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'directory-entries';
}

/** Builds the .xlsx in the browser and starts the download; no server round trip. */
export async function downloadWorkbookOnDevice(rows: ExcelExportRow[], filename: string): Promise<void> {
  const { buildExcelWorkbook } = await import('@shared/excelWorkbook');
  const buffer = await buildExcelWorkbook(rows);
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeFilename(filename)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
