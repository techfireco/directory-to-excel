import { useRef, useState } from 'react';
import {
  Upload,
  FileImage,
  Loader2,
  CheckCircle2,
  AlertCircle,
  RotateCw,
  X,
  Play,
} from 'lucide-react';
import type { UploadedImageItem } from '../types';

interface UploadQueueProps {
  images: UploadedImageItem[];
  activeImageId: string | null;
  isExtracting: boolean;
  onFilesAdded: (files: File[]) => void;
  onSelectImage: (imageId: string) => void;
  onRemoveImage: (imageId: string) => void;
  onExtractAll: () => void;
  onRetryImage: (imageId: string) => void;
  uploadRejectedMessage: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UploadQueue({
  images,
  activeImageId,
  isExtracting,
  onFilesAdded,
  onSelectImage,
  onRemoveImage,
  onExtractAll,
  onRetryImage,
  uploadRejectedMessage,
}: UploadQueueProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const pendingCount = images.filter((i) => i.status === 'queued' || i.status === 'error').length;
  const doneCount = images.filter((i) => i.status === 'done').length;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onFilesAdded(files);
  };

  return (
    <section className="border-b border-stone-200 bg-white px-4 py-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          className={`flex shrink-0 cursor-pointer items-center gap-3 rounded-lg border-2 border-dashed px-4 py-2.5 transition ${
            isDragging
              ? 'border-indigo-500 bg-indigo-50/70'
              : 'border-stone-300 bg-stone-50/70 hover:border-indigo-400 hover:bg-indigo-50/30'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) onFilesAdded(files);
              e.target.value = '';
            }}
          />
          <div className="flex h-9 w-9 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200">
            <Upload className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-semibold text-stone-800">
              Drop directory scans or <span className="text-indigo-600 underline">browse</span>
            </p>
            <p className="text-[11px] text-stone-500">JPG, PNG, or WebP · Multi-page batch supported</p>
          </div>
        </div>

        {/* Extract CTA */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={images.length === 0 || isExtracting || pendingCount === 0}
            onClick={onExtractAll}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-500"
          >
            {isExtracting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Extracting ({doneCount}/{images.length})…</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>
                  Extract Entries
                  {pendingCount > 0 ? ` (${pendingCount})` : ''}
                </span>
              </>
            )}
          </button>
        </div>

        {/* Per-image progress strip */}
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pb-0.5">
          {images.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-stone-400">
              <FileImage className="h-4 w-4 shrink-0" />
              <span>No pages queued yet.</span>
            </div>
          ) : (
            images.map((img) => {
              const isActive = img.id === activeImageId;
              return (
                <div
                  key={img.id}
                  onClick={() => onSelectImage(img.id)}
                  className={`group relative flex min-w-[230px] max-w-[270px] shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 transition ${
                    isActive
                      ? 'border-indigo-500 bg-indigo-50/40 ring-1 ring-indigo-500'
                      : img.status === 'error'
                        ? 'border-rose-300 bg-rose-50/50'
                        : 'border-stone-200 bg-white hover:border-stone-300'
                  }`}
                >
                  <img
                    src={img.previewUrl}
                    alt={img.name}
                    className="h-10 w-8 shrink-0 rounded border border-stone-200 object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <p className="truncate text-xs font-medium text-stone-800" title={img.name}>
                        {img.name}
                      </p>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveImage(img.id);
                        }}
                        disabled={img.status === 'extracting'}
                        className="rounded p-0.5 text-stone-400 hover:bg-stone-200 hover:text-stone-700 disabled:opacity-30"
                        title="Remove image"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px]">
                      {img.status === 'queued' && (
                        <span className="text-stone-500">{formatBytes(img.size)} · Ready</span>
                      )}
                      {img.status === 'extracting' && (
                        <span className="inline-flex items-center gap-1 font-medium text-indigo-600">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>{img.progressText || 'Extracting…'}</span>
                        </span>
                      )}
                      {img.status === 'done' && (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          <span className="truncate">
                            {img.entryCount ?? 0} rows
                            {img.pageIdentifier ? ` · ${img.pageIdentifier}` : ''}
                          </span>
                        </span>
                      )}
                      {img.status === 'error' && (
                        <div className="flex items-center gap-1.5">
                          <span
                            className="inline-flex items-center gap-1 truncate font-medium text-rose-700"
                            title={img.error}
                          >
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span className="truncate">Failed</span>
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRetryImage(img.id);
                            }}
                            disabled={isExtracting}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            <RotateCw className="h-2.5 w-2.5" />
                            Retry
                          </button>
                        </div>
                      )}
                    </div>

                    {img.status === 'extracting' && (
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-indigo-100">
                        <div className="h-full w-2/3 animate-pulse rounded-full bg-indigo-600" />
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {uploadRejectedMessage && (
        <div className="mt-2 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{uploadRejectedMessage}</span>
        </div>
      )}
    </section>
  );
}
