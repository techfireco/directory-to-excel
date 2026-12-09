import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  FileSpreadsheet,
  Filter,
  HelpCircle,
  Plus,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import type {
  DirectoryEntry,
  EngineCapabilities,
  ExcelExportRow,
  ExtractedPageResult,
  ExtractionEngine,
  UnclearFieldKey,
} from '@shared/types';
import { PageImageViewer } from './components/PageImageViewer';
import { ResultsTable } from './components/ResultsTable';
import { RowZoomStrip } from './components/RowZoomStrip';
import { UploadQueue } from './components/UploadQueue';
import { downloadWorkbookOnDevice, extractPageOnDevice } from './localOcr/client';
import { EditableColumnKey, rowNeedsReview, UploadedImageItem } from './types';

/** 'browser' runs OCR in this tab; the others call the server. */
type EngineChoice = ExtractionEngine | 'browser';

const ACCEPTED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ACCEPTED_EXT = /\.(jpe?g|png|webp)$/i;

const AUTO_NOTE_LABELS: Record<UnclearFieldKey, string> = {
  companyName: 'Company Name unclear',
  officeLocation: 'Office Location unclear',
  phone1: 'Phone 1 unclear',
  phone2: 'Phone 2 unclear',
  routeArea: 'Route / Service Area unclear',
};

function removeAutoFieldNote(note: string, field: UnclearFieldKey): string {
  const target = AUTO_NOTE_LABELS[field].toLowerCase();
  return note
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.toLowerCase() !== target)
    .join('; ');
}

async function extractOnServer(
  item: UploadedImageItem,
  engine: ExtractionEngine
): Promise<ExtractedPageResult> {
  const formData = new FormData();
  formData.append('image', item.file);
  formData.append('imageId', item.id);
  formData.append('imageName', item.name);
  formData.append('engine', engine);

  const res = await fetch('/api/extract', { method: 'POST', body: formData });
  const body = (await res.json().catch(() => null)) as
    | (ExtractedPageResult & { error?: string })
    | { error?: string }
    | null;

  if (!res.ok || !body || !('entries' in body)) {
    throw new Error(body?.error || `Extraction failed with status ${res.status}.`);
  }
  return body as ExtractedPageResult;
}

export default function App() {
  const [images, setImages] = useState<UploadedImageItem[]>([]);
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [activeColumn, setActiveColumn] = useState<EditableColumnKey | null>('companyName');

  const [filterMode, setFilterMode] = useState<'all' | 'review'>('all');
  const [pageFilter, setPageFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<EngineChoice>('browser');
  const [showSetupModal, setShowSetupModal] = useState(false);

  const [isExtracting, setIsExtracting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [uploadRejectedMessage, setUploadRejectedMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const imagesRef = useRef<UploadedImageItem[]>(images);
  imagesRef.current = images;

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((data) => {
        if (data?.capabilities) {
          setCapabilities(data.capabilities);
        }
      })
      .catch(() => undefined);

    return () => {
      for (const img of imagesRef.current) {
        URL.revokeObjectURL(img.previewUrl);
      }
    };
  }, []);

  const handleFilesAdded = useCallback((files: File[]) => {
    const valid: UploadedImageItem[] = [];
    const rejected: string[] = [];

    for (const file of files) {
      if (ACCEPTED_MIME.has(file.type) || ACCEPTED_EXT.test(file.name)) {
        const id = `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        valid.push({
          id,
          file,
          name: file.name,
          size: file.size,
          previewUrl: URL.createObjectURL(file),
          status: 'queued',
        });
      } else {
        rejected.push(file.name);
      }
    }

    if (rejected.length > 0) {
      setUploadRejectedMessage(
        `Skipped unsupported file(s): ${rejected.join(', ')}. Only JPG, PNG, and WebP images are supported.`
      );
    } else {
      setUploadRejectedMessage(null);
    }

    if (valid.length > 0) {
      setImages((prev) => [...prev, ...valid]);
      setActiveImageId((curr) => curr ?? valid[0].id);
    }
  }, []);

  const handleRemoveImage = useCallback(
    (imageId: string) => {
      const target = imagesRef.current.find((i) => i.id === imageId);
      if (target) URL.revokeObjectURL(target.previewUrl);

      setImages((prev) => {
        const next = prev.filter((i) => i.id !== imageId);
        setActiveImageId((curr) => (curr === imageId ? (next[0]?.id ?? null) : curr));
        return next;
      });
      setEntries((prev) => prev.filter((e) => e.imageId !== imageId));
      setPageFilter((curr) => (curr === imageId ? 'all' : curr));
    },
    []
  );

  const extractSingleImage = useCallback(
    async (item: UploadedImageItem): Promise<boolean> => {
      setImages((prev) =>
        prev.map((img) =>
          img.id === item.id
            ? { ...img, status: 'extracting', progressText: 'Analyzing page layout…', error: undefined }
            : img
        )
      );
      setActiveImageId(item.id);

      try {
        const extracted =
          selectedEngine === 'browser'
            ? await extractPageOnDevice(item.file, item.id, item.name, (message, fraction) =>
                setImages((prev) =>
                  prev.map((img) =>
                    img.id === item.id
                      ? { ...img, progressText: `${message} (${Math.round(fraction * 100)}%)` }
                      : img
                  )
                )
              )
            : await extractOnServer(item, selectedEngine);

        setImages((prev) =>
          prev.map((img) =>
            img.id === item.id
              ? {
                  ...img,
                  status: 'done',
                  progressText: undefined,
                  error: undefined,
                  pageIdentifier: extracted.pageIdentifier,
                  pageHeading: extracted.pageHeading,
                  engineUsed: extracted.engineUsed,
                  warnings: extracted.warnings,
                  entryCount: extracted.entries.length,
                }
              : img
          )
        );

        // Insert/replace this page's entries in exact image batch order
        setEntries((prev) => {
          const orderIds = imagesRef.current.map((i) => i.id);
          const remaining = prev.filter((e) => e.imageId !== item.id);
          const combined = [...remaining, ...extracted.entries];
          const byImageOrder = new Map<string, number>();
          orderIds.forEach((id, idx) => byImageOrder.set(id, idx));
          // Keep relative row order within each image while ordering images by upload queue order
          const indexed = combined.map((entry, idx) => ({ entry, idx }));
          indexed.sort((a, b) => {
            const imgDiff =
              (byImageOrder.get(a.entry.imageId) ?? 9999) -
              (byImageOrder.get(b.entry.imageId) ?? 9999);
            if (imgDiff !== 0) return imgDiff;
            return a.idx - b.idx;
          });
          return indexed.map((x) => x.entry);
        });

        if (extracted.entries.length > 0) {
          setSelectedRowId((curr) => curr ?? extracted.entries[0].id);
        }
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Extraction failed.';
        setImages((prev) =>
          prev.map((img) =>
            img.id === item.id
              ? { ...img, status: 'error', progressText: undefined, error: message }
              : img
          )
        );
        return false;
      }
    },
    [selectedEngine]
  );

  const handleExtractAll = useCallback(async () => {
    const queue = imagesRef.current.filter((i) => i.status === 'queued' || i.status === 'error');
    if (queue.length === 0 || isExtracting) return;
    setIsExtracting(true);
    try {
      for (const item of queue) {
        await extractSingleImage(item);
      }
    } finally {
      setIsExtracting(false);
    }
  }, [extractSingleImage, isExtracting]);

  const handleRetryImage = useCallback(
    async (imageId: string) => {
      const target = imagesRef.current.find((i) => i.id === imageId);
      if (!target || isExtracting) return;
      setIsExtracting(true);
      try {
        await extractSingleImage(target);
      } finally {
        setIsExtracting(false);
      }
    },
    [extractSingleImage, isExtracting]
  );

  const handleSelectCell = useCallback(
    (rowId: string, column: EditableColumnKey) => {
      setSelectedRowId(rowId);
      setActiveColumn(column);
      const found = entries.find((e) => e.id === rowId);
      if (found && found.imageId !== 'manual') {
        setActiveImageId(found.imageId);
      }
    },
    [entries]
  );

  const handleUpdateCell = useCallback(
    (rowId: string, column: EditableColumnKey, value: string) => {
      setEntries((prev) =>
        prev.map((row) => {
          if (row.id !== rowId) return row;
          if (column === 'reviewNote') {
            const trimmed = value.trim();
            return {
              ...row,
              reviewNote: value,
              unclearFields: trimmed === '' ? [] : row.unclearFields,
            };
          }
          if (column === 'sourcePage') {
            return { ...row, sourcePage: value };
          }
          const fieldKey = column as UnclearFieldKey;
          const nextUnclear = row.unclearFields.filter((f) => f !== fieldKey);
          const nextNote = row.unclearFields.includes(fieldKey)
            ? removeAutoFieldNote(row.reviewNote, fieldKey)
            : row.reviewNote;
          return {
            ...row,
            [column]: value,
            unclearFields: nextUnclear,
            reviewNote: nextNote,
          };
        })
      );
    },
    []
  );

  const handleResolveRow = useCallback((rowId: string) => {
    setEntries((prev) =>
      prev.map((row) =>
        row.id === rowId ? { ...row, unclearFields: [], reviewNote: '' } : row
      )
    );
  }, []);

  const createBlankRow = useCallback((refRow?: DirectoryEntry): DirectoryEntry => {
    const fallbackImg =
      imagesRef.current.find((i) => i.id === activeImageId) ?? imagesRef.current[0];
    const imageId = refRow?.imageId ?? fallbackImg?.id ?? 'manual';
    const imageName = refRow?.imageName ?? fallbackImg?.name ?? 'Manual Entry';
    const sourcePage =
      refRow?.sourcePage ??
      fallbackImg?.pageIdentifier ??
      fallbackImg?.name ??
      'Manual Entry';

    return {
      id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      companyName: '',
      officeLocation: '',
      phone1: '',
      phone2: '',
      routeArea: '',
      sourcePage,
      reviewNote: '',
      unclearFields: [],
      imageId,
      imageName,
      isManual: true,
    };
  }, [activeImageId]);

  const handleAddRow = useCallback(() => {
    const newRow = createBlankRow();
    setEntries((prev) => [...prev, newRow]);
    setFilterMode('all');
    setSearchQuery('');
    setSelectedRowId(newRow.id);
    setActiveColumn('companyName');
  }, [createBlankRow]);

  const handleInsertRowAfter = useCallback(
    (afterRowId: string) => {
      const idx = entries.findIndex((e) => e.id === afterRowId);
      const refRow = idx >= 0 ? entries[idx] : undefined;
      const newRow = createBlankRow(refRow);
      setEntries((prev) => {
        const pos = prev.findIndex((e) => e.id === afterRowId);
        if (pos < 0) return [...prev, newRow];
        return [...prev.slice(0, pos + 1), newRow, ...prev.slice(pos + 1)];
      });
      setFilterMode('all');
      setSelectedRowId(newRow.id);
      setActiveColumn('companyName');
    },
    [createBlankRow, entries]
  );

  const handleDeleteRow = useCallback((rowId: string) => {
    setEntries((prev) => {
      const idx = prev.findIndex((e) => e.id === rowId);
      const next = prev.filter((e) => e.id !== rowId);
      setSelectedRowId((curr) => {
        if (curr !== rowId) return curr;
        if (next.length === 0) return null;
        return next[Math.min(idx, next.length - 1)].id;
      });
      return next;
    });
  }, []);

  // Always exports ALL reviewed/edited entries regardless of active preview filter
  const handleDownloadExcel = useCallback(async () => {
    if (entries.length === 0 || isExporting) return;
    setIsExporting(true);
    setExportError(null);
    try {
      const exportRows: ExcelExportRow[] = entries.map((e) => ({
        companyName: e.companyName,
        officeLocation: e.officeLocation,
        phone1: e.phone1,
        phone2: e.phone2,
        routeArea: e.routeArea,
        sourcePage: e.sourcePage,
        reviewNote: e.reviewNote,
      }));

      const firstPageId = imagesRef.current.find((i) => i.pageIdentifier)?.pageIdentifier;
      const filename = firstPageId
        ? `directory-${firstPageId}`
        : 'directory-entries';

      await downloadWorkbookOnDevice(exportRows, filename);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Excel export failed.');
    } finally {
      setIsExporting(false);
    }
  }, [entries, isExporting]);

  const allEntriesOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    entries.forEach((e, idx) => map.set(e.id, idx + 1));
    return map;
  }, [entries]);

  const needsReviewCount = useMemo(
    () => entries.filter(rowNeedsReview).length,
    [entries]
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filterMode === 'review' && !rowNeedsReview(entry)) return false;
      if (pageFilter !== 'all' && entry.imageId !== pageFilter) return false;
      if (!q) return true;
      return (
        entry.companyName.toLowerCase().includes(q) ||
        entry.officeLocation.toLowerCase().includes(q) ||
        entry.phone1.toLowerCase().includes(q) ||
        entry.phone2.toLowerCase().includes(q) ||
        entry.routeArea.toLowerCase().includes(q) ||
        entry.sourcePage.toLowerCase().includes(q) ||
        entry.reviewNote.toLowerCase().includes(q)
      );
    });
  }, [entries, filterMode, pageFilter, searchQuery]);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.id === selectedRowId) ?? null,
    [entries, selectedRowId]
  );

  const activeImage = useMemo(() => {
    if (selectedEntry && selectedEntry.imageId !== 'manual') {
      const match = images.find((i) => i.id === selectedEntry.imageId);
      if (match) return match;
    }
    return images.find((i) => i.id === activeImageId) ?? images[0] ?? null;
  }, [images, activeImageId, selectedEntry]);

  const entriesForActiveImage = useMemo(
    () => (activeImage ? entries.filter((e) => e.imageId === activeImage.id) : []),
    [entries, activeImage]
  );

  const failedImages = useMemo(
    () => images.filter((i) => i.status === 'error'),
    [images]
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-stone-50 text-stone-900">
      {/* Top App Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-stone-900 px-4 py-2.5 text-stone-100">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-indigo-500 text-white shadow-sm">
            <FileSpreadsheet className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-white">Directory to Excel</h1>
            <p className="text-[11px] text-stone-400">
              Layout-aware transport directory extraction, verification &amp; .xlsx export
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 text-xs">
            <Cpu className="h-3.5 w-3.5 text-indigo-400" />
            <label htmlFor="engine-select" className="text-stone-400">
              Engine:
            </label>
            <select
              id="engine-select"
              value={selectedEngine}
              onChange={(e) => setSelectedEngine(e.target.value as EngineChoice)}
              disabled={isExtracting}
              className="bg-transparent font-medium text-stone-100 outline-none"
            >
              <option value="browser" className="bg-stone-900">
                Browser OCR (on-device, private)
              </option>
              <option value="auto" className="bg-stone-900">
                Auto ({capabilities?.defaultEngine === 'gemini'
                  ? 'Gemini Vision'
                  : capabilities?.defaultEngine === 'openai'
                    ? 'OpenAI Vision'
                    : 'Local Layout OCR'})
              </option>
              {capabilities?.localAvailable !== false && (
                <option value="local" className="bg-stone-900">
                  Local Layout OCR (On-device)
                </option>
              )}
              {capabilities?.geminiConfigured && (
                <option value="gemini" className="bg-stone-900">
                  Gemini Vision AI
                </option>
              )}
              {capabilities?.openaiConfigured && (
                <option value="openai" className="bg-stone-900">
                  OpenAI Vision AI
                </option>
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={() => setShowSetupModal(true)}
            className="inline-flex items-center gap-1 rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 text-xs text-stone-300 hover:bg-stone-700 hover:text-white"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            <span>AI Setup</span>
          </button>
        </div>
      </header>

      {/* Drag-and-drop Upload & Per-Image Progress Queue */}
      <UploadQueue
        images={images}
        activeImageId={activeImage?.id ?? null}
        isExtracting={isExtracting}
        onFilesAdded={handleFilesAdded}
        onSelectImage={(id) => setActiveImageId(id)}
        onRemoveImage={handleRemoveImage}
        onExtractAll={handleExtractAll}
        onRetryImage={handleRetryImage}
        uploadRejectedMessage={uploadRejectedMessage}
      />

      {/* Extraction or Export Errors with Clear Retry */}
      {(failedImages.length > 0 || exportError) && (
        <div className="shrink-0 space-y-1.5 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
          {failedImages.map((img) => (
            <div key={img.id} className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>
                  <strong>{img.name}:</strong> {img.error}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleRetryImage(img.id)}
                disabled={isExtracting}
                className="inline-flex items-center gap-1 rounded bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <RotateCw className="h-3 w-3" />
                Retry {img.name}
              </button>
            </div>
          ))}
          {exportError && (
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>Export error: {exportError}</span>
            </div>
          )}
        </div>
      )}

      {/* Summary Metrics, Review Filter & Download Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-stone-100/80 px-4 py-2">
        <div className="flex flex-wrap items-center gap-3">
          {/* Stats */}
          <div className="flex items-center gap-2 text-xs">
            <span className="rounded-md bg-white px-2.5 py-1 font-semibold text-stone-800 shadow-xs ring-1 ring-stone-200">
              <span className="font-mono">{entries.length}</span> extracted{' '}
              {entries.length === 1 ? 'entry' : 'entries'}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold shadow-xs ring-1 ${
                needsReviewCount > 0
                  ? 'bg-amber-50 text-amber-800 ring-amber-300'
                  : 'bg-emerald-50 text-emerald-800 ring-emerald-200'
              }`}
            >
              {needsReviewCount > 0 ? (
                <AlertCircle className="h-3.5 w-3.5 text-amber-600" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              )}
              <span className="font-mono">{needsReviewCount}</span> need review
            </span>
          </div>

          {/* Filter Toggle */}
          <div className="flex items-center rounded-md bg-stone-200/70 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`rounded px-2.5 py-1 font-medium transition ${
                filterMode === 'all'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              All ({entries.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('review')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium transition ${
                filterMode === 'review'
                  ? 'bg-amber-500 text-white shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <Filter className="h-3 w-3" />
              Needs review ({needsReviewCount})
            </button>
          </div>

          {/* Page Filter (multi-image) */}
          {images.length > 1 && (
            <select
              value={pageFilter}
              onChange={(e) => setPageFilter(e.target.value)}
              className="rounded-md border border-stone-300 bg-white px-2 py-1 text-xs text-stone-700 outline-none focus:border-indigo-500"
            >
              <option value="all">All pages ({images.length})</option>
              {images.map((img) => (
                <option key={img.id} value={img.id}>
                  {img.pageIdentifier ? `${img.pageIdentifier} (${img.name})` : img.name}
                </option>
              ))}
            </select>
          )}

          {/* Search */}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search table…"
              className="w-44 rounded-md border border-stone-300 bg-white py-1 pr-6 pl-7 text-xs text-stone-800 outline-none focus:border-indigo-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-stone-400 hover:text-stone-700"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Add Row + Download Excel */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleAddRow}
            className="inline-flex items-center gap-1 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 shadow-xs transition hover:bg-stone-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Row
          </button>

          <button
            type="button"
            disabled={entries.length === 0 || isExporting}
            onClick={handleDownloadExcel}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-500"
            title="Downloads all extracted and edited rows regardless of preview filters"
          >
            <Download className="h-3.5 w-3.5" />
            <span>
              {isExporting
                ? 'Preparing .xlsx…'
                : `Download Excel (${entries.length})`}
            </span>
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left: Enlarged Line Strip + Original Image */}
        <div className="flex min-h-[280px] flex-col border-b border-stone-200 lg:min-h-0 lg:w-[44%] lg:border-r lg:border-b-0">
          <RowZoomStrip
            imageUrl={activeImage?.previewUrl}
            imageName={activeImage?.name}
            entry={selectedEntry}
            activeColumn={activeColumn}
            rowNumber={selectedEntry ? (allEntriesOrderMap.get(selectedEntry.id) ?? null) : null}
          />
          <PageImageViewer
            imageUrl={activeImage?.previewUrl}
            imageName={activeImage?.name}
            pageIdentifier={activeImage?.pageIdentifier}
            pageHeading={activeImage?.pageHeading}
            entriesForPage={entriesForActiveImage}
            selectedRowId={selectedRowId}
            onSelectRow={(id) => handleSelectCell(id, activeColumn ?? 'companyName')}
          />
        </div>

        {/* Right: Editable Results Table */}
        <div className="flex min-h-0 flex-1 flex-col">
          {filterMode === 'review' && entries.length > 0 && (
            <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
              <span>
                Showing only rows flagged for review ({filteredEntries.length} of {entries.length}).
                Exporting still includes all {entries.length} rows.
              </span>
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className="font-semibold underline hover:text-amber-950"
              >
                Show all rows
              </button>
            </div>
          )}
          <ResultsTable
            entries={filteredEntries}
            allEntriesOrderMap={allEntriesOrderMap}
            selectedRowId={selectedRowId}
            activeColumn={activeColumn}
            onSelectCell={handleSelectCell}
            onUpdateCell={handleUpdateCell}
            onResolveRow={handleResolveRow}
            onInsertRowAfter={handleInsertRowAfter}
            onDeleteRow={handleDeleteRow}
          />
        </div>
      </main>

      {/* AI Setup Instructions Modal */}
      {showSetupModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowSetupModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl ring-1 ring-stone-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-stone-200 pb-3">
              <h2 className="text-sm font-bold text-stone-900">
                Extraction Engine &amp; Server API Setup
              </h2>
              <button
                type="button"
                onClick={() => setShowSetupModal(false)}
                className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 space-y-3 text-xs leading-relaxed text-stone-700">
              <p>
                <strong>Built-in Local Layout OCR:</strong> Uses Apple&apos;s native Vision
                framework with 3× Lanczos upscaling, two-pass cell cropping, and layout-aware
                column alignment. Works offline out of the box with no API keys required.
              </p>
              <p>
                <strong>Optional Cloud Vision AI:</strong> To enable Google Gemini Vision or OpenAI
                Vision, add your key to a server-side <code className="rounded bg-stone-100 px-1 py-0.5">.env</code> file
                (copied from <code className="rounded bg-stone-100 px-1 py-0.5">.env.example</code>) and restart the server. API keys stay strictly on the server and are never sent to the browser.
              </p>
              <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 font-mono text-[11px] text-stone-100">
{`# .env (server-only)
GEMINI_API_KEY=your_gemini_api_key
# or
OPENAI_API_KEY=your_openai_api_key`}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
