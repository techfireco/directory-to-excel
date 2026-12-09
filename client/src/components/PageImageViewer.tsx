import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import type { DirectoryEntry } from '@shared/types';
import { rowNeedsReview } from '../types';

interface PageImageViewerProps {
  imageUrl?: string;
  imageName?: string;
  pageIdentifier?: string | null;
  pageHeading?: string | null;
  entriesForPage: DirectoryEntry[];
  selectedRowId: string | null;
  onSelectRow: (rowId: string) => void;
}

export function PageImageViewer({
  imageUrl,
  imageName,
  pageIdentifier,
  pageHeading,
  entriesForPage,
  selectedRowId,
  onSelectRow,
}: PageImageViewerProps) {
  const [zoom, setZoom] = useState(1);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeOverlayRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (activeOverlayRef.current && containerRef.current) {
      activeOverlayRef.current.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'smooth',
      });
    }
  }, [selectedRowId]);

  if (!imageUrl) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-stone-400">
        <ImageIcon className="mb-3 h-10 w-10 text-stone-300" />
        <p className="text-sm font-medium text-stone-500">No directory image selected</p>
        <p className="mt-1 text-xs text-stone-400">
          Upload one or more directory scans above to view and verify entries side-by-side.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-stone-100">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-stone-700" title={imageName}>
            {imageName}
          </span>
          {pageIdentifier && (
            <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200">
              Page: {pageIdentifier}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
            className="rounded p-1 text-stone-600 hover:bg-stone-200"
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-11 text-center font-mono text-[11px] text-stone-600">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
            className="rounded p-1 text-stone-600 hover:bg-stone-200"
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="rounded p-1 text-stone-600 hover:bg-stone-200"
            title="Reset zoom"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {pageHeading && (
        <div className="border-b border-stone-200 bg-stone-100/80 px-3 py-1 text-[11px] text-stone-500">
          <span className="font-semibold text-stone-600">Detected heading (excluded): </span>
          <span className="italic">{pageHeading}</span>
        </div>
      )}

      <div ref={containerRef} className="min-h-0 flex-1 overflow-auto p-3">
        <div
          className="relative mx-auto origin-top-left shadow-sm ring-1 ring-stone-300"
          style={{ width: `${zoom * 100}%` }}
        >
          <img
            src={imageUrl}
            alt={imageName ?? 'Directory page'}
            className="block h-auto w-full select-none bg-white"
            draggable={false}
          />
          {entriesForPage.map((entry) => {
            if (!entry.rowBox) return null;
            const isSelected = entry.id === selectedRowId;
            const needsReview = rowNeedsReview(entry);
            return (
              <button
                key={entry.id}
                ref={isSelected ? activeOverlayRef : undefined}
                type="button"
                onClick={() => onSelectRow(entry.id)}
                title={`${entry.companyName || 'Entry'}${
                  entry.reviewNote ? ` — ${entry.reviewNote}` : ''
                }`}
                style={{
                  left: `${Math.max(0, entry.rowBox.x - 0.005) * 100}%`,
                  top: `${Math.max(0, entry.rowBox.y - 0.002) * 100}%`,
                  width: `${Math.min(1, entry.rowBox.w + 0.01) * 100}%`,
                  height: `${(entry.rowBox.h + 0.004) * 100}%`,
                }}
                className={`absolute cursor-pointer rounded-[2px] transition-colors ${
                  isSelected
                    ? 'bg-indigo-500/18 ring-2 ring-indigo-600'
                    : needsReview
                      ? 'bg-amber-400/18 ring-1 ring-amber-500/80 hover:bg-amber-400/30'
                      : 'hover:bg-indigo-400/10'
                }`}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
