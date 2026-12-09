import { useEffect, useRef, useState } from 'react';
import { ZoomIn, Eye } from 'lucide-react';
import type { DirectoryEntry, UnclearFieldKey } from '@shared/types';
import type { EditableColumnKey } from '../types';

interface RowZoomStripProps {
  imageUrl?: string;
  imageName?: string;
  entry: DirectoryEntry | null;
  activeColumn: EditableColumnKey | null;
  rowNumber: number | null;
}

export function RowZoomStrip({
  imageUrl,
  imageName,
  entry,
  activeColumn,
  rowNumber,
}: RowZoomStripProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [stripScale, setStripScale] = useState<'fit' | '2x' | '3x'>('2x');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageUrl || !entry?.rowBox) return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = imageUrl;

    let cancelled = false;
    img.onload = () => {
      if (cancelled) return;
      const box = entry.rowBox!;
      const imgW = img.naturalWidth;
      const imgH = img.naturalHeight;

      // Vertical padding around the printed line while keeping adjacent lines minimal
      const padY = Math.max(box.h * 0.42, 0.006);
      const cropY = Math.max(0, (box.y - padY) * imgH);
      const cropBot = Math.min(imgH, (box.y + box.h + padY) * imgH);
      const cropH = Math.max(8, cropBot - cropY);

      const cropX = 0;
      const cropW = imgW;

      const renderScale = stripScale === '3x' ? 3 : stripScale === '2x' ? 2.4 : 2;
      const outW = Math.round(cropW * renderScale);
      const outH = Math.round(cropH * renderScale);

      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

      // Draw subtle focus bracket on the exact active column field if available
      let focusCenterRatio = 0.5;
      if (
        activeColumn &&
        activeColumn !== 'sourcePage' &&
        activeColumn !== 'reviewNote' &&
        entry.fieldBoxes
      ) {
        const fBox = entry.fieldBoxes[activeColumn as UnclearFieldKey];
        if (fBox) {
          focusCenterRatio = fBox.x + fBox.w / 2;
          const fx = fBox.x * outW;
          const fy = (fBox.y * imgH - cropY) * renderScale;
          const fw = fBox.w * outW;
          const fh = fBox.h * imgH * renderScale;
          ctx.save();
          ctx.strokeStyle = 'rgba(79, 70, 229, 0.92)';
          ctx.lineWidth = Math.max(2, renderScale * 1.1);
          ctx.fillStyle = 'rgba(79, 70, 229, 0.09)';
          ctx.fillRect(fx - 4, fy - 3, fw + 8, fh + 6);
          ctx.strokeRect(fx - 4, fy - 3, fw + 8, fh + 6);
          ctx.restore();
        }
      }

      // Center horizontal scroll on the active field when zoomed
      const scroller = scrollRef.current;
      if (scroller && stripScale !== 'fit') {
        requestAnimationFrame(() => {
          const maxScroll = scroller.scrollWidth - scroller.clientWidth;
          if (maxScroll > 0) {
            const targetX = focusCenterRatio * scroller.scrollWidth - scroller.clientWidth / 2;
            scroller.scrollLeft = Math.max(0, Math.min(maxScroll, targetX));
          }
        });
      }
    };

    return () => {
      cancelled = true;
    };
  }, [imageUrl, entry, activeColumn, stripScale]);

  return (
    <div className="border-b border-stone-200 bg-white px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-stone-700">
          <Eye className="h-3.5 w-3.5 text-indigo-600" />
          <span>Enlarged Line Inspector</span>
          {rowNumber !== null && entry && (
            <span className="shrink-0 whitespace-nowrap rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-stone-600">
              Row #{rowNumber} · {entry.sourcePage || imageName}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <ZoomIn className="mr-0.5 h-3.5 w-3.5 text-stone-400" />
          {(['fit', '2x', '3x'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setStripScale(mode)}
              className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition ${
                stripScale === mode
                  ? 'bg-indigo-600 text-white'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
              }`}
            >
              {mode === 'fit' ? 'Fit' : mode}
            </button>
          ))}
        </div>
      </div>

      {!entry ? (
        <div className="flex h-14 items-center justify-center rounded border border-dashed border-stone-200 bg-stone-50 text-xs text-stone-400">
          Select any row in the table to inspect the enlarged printed line
        </div>
      ) : !entry.rowBox || !imageUrl ? (
        <div className="flex h-14 items-center justify-center rounded border border-dashed border-stone-200 bg-stone-50 text-xs text-stone-500">
          Manual or unpositioned row — click any line on the page image below to inspect
        </div>
      ) : (
        <div className="space-y-1.5">
          <div
            ref={scrollRef}
            className="overflow-x-auto rounded border border-stone-300 bg-stone-100 shadow-inner"
          >
            <canvas
              ref={canvasRef}
              className={
                stripScale === 'fit'
                  ? 'block h-auto w-full'
                  : stripScale === '2x'
                    ? 'block h-auto w-[175%] max-w-none'
                    : 'block h-auto w-[250%] max-w-none'
              }
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-stone-600">
            <span className="truncate font-medium text-stone-800">{entry.companyName || '—'}</span>
            {entry.officeLocation && (
              <span className="text-stone-500">Office: {entry.officeLocation}</span>
            )}
            <span className="font-mono text-stone-800">
              P1: {entry.phone1 || <em className="text-amber-700">blank</em>}
            </span>
            <span className="font-mono text-stone-800">
              P2: {entry.phone2 || <em className="text-stone-400">blank</em>}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
