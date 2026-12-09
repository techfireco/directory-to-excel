import { useEffect, useRef } from 'react';
import { AlertTriangle, Check, Plus, Trash2 } from 'lucide-react';
import type { DirectoryEntry } from '@shared/types';
import { EditableColumnKey, isUnclearColumn, rowNeedsReview } from '../types';

interface ResultsTableProps {
  entries: DirectoryEntry[];
  allEntriesOrderMap: Map<string, number>;
  selectedRowId: string | null;
  activeColumn: EditableColumnKey | null;
  onSelectCell: (rowId: string, column: EditableColumnKey) => void;
  onUpdateCell: (rowId: string, column: EditableColumnKey, value: string) => void;
  onResolveRow: (rowId: string) => void;
  onInsertRowAfter: (rowId: string) => void;
  onDeleteRow: (rowId: string) => void;
}

const COLUMNS: Array<{
  key: EditableColumnKey;
  label: string;
  widthClass: string;
  mono?: boolean;
  placeholder?: string;
}> = [
  { key: 'companyName', label: 'Company Name', widthClass: 'min-w-[210px]', placeholder: 'Company name' },
  { key: 'officeLocation', label: 'Office Location', widthClass: 'min-w-[130px]', placeholder: 'Office' },
  { key: 'phone1', label: 'Phone 1', widthClass: 'min-w-[125px]', mono: true, placeholder: 'Phone 1' },
  { key: 'phone2', label: 'Phone 2', widthClass: 'min-w-[125px]', mono: true, placeholder: '—' },
  { key: 'routeArea', label: 'Route / Service Area', widthClass: 'min-w-[240px]', placeholder: 'Route / service area' },
  { key: 'sourcePage', label: 'Source Page', widthClass: 'min-w-[115px]', placeholder: 'Source page' },
  { key: 'reviewNote', label: 'Review Note', widthClass: 'min-w-[175px]', placeholder: 'Optional note' },
];

export function ResultsTable({
  entries,
  allEntriesOrderMap,
  selectedRowId,
  activeColumn,
  onSelectCell,
  onUpdateCell,
  onResolveRow,
  onInsertRowAfter,
  onDeleteRow,
}: ResultsTableProps) {
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());

  useEffect(() => {
    if (!selectedRowId) return;
    const el = rowRefs.current.get(selectedRowId);
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedRowId]);

  if (entries.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-10 text-center text-stone-400">
        <p className="text-sm font-medium text-stone-500">No rows match the current view</p>
        <p className="mt-1 text-xs text-stone-400">
          Upload and extract directory scans above, clear the review filter, or add a row manually.
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-white">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="sticky top-0 z-10 border-b border-stone-300 bg-stone-100 text-[11px] font-semibold uppercase tracking-wide text-stone-600 shadow-[0_1px_0_0_#d6d3d1]">
          <tr>
            <th className="w-10 px-2.5 py-2.5 text-center">#</th>
            {COLUMNS.map((col) => (
              <th key={col.key} className={`px-2 py-2.5 ${col.widthClass}`}>
                {col.label}
              </th>
            ))}
            <th className="sticky right-0 w-24 bg-stone-100 px-2 py-2.5 text-center">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-200">
          {entries.map((entry) => {
            const isSelected = entry.id === selectedRowId;
            const needsReview = rowNeedsReview(entry);
            const rowNum = allEntriesOrderMap.get(entry.id) ?? 0;

            return (
              <tr
                key={entry.id}
                ref={(node) => {
                  if (node) rowRefs.current.set(entry.id, node);
                  else rowRefs.current.delete(entry.id);
                }}
                onClick={() => onSelectCell(entry.id, activeColumn ?? 'companyName')}
                className={`group transition-colors ${
                  isSelected
                    ? 'bg-indigo-50/80'
                    : needsReview
                      ? 'bg-amber-50/40 hover:bg-amber-50/70'
                      : 'hover:bg-stone-50'
                }`}
              >
                <td
                  className={`px-2 py-1.5 text-center font-mono text-[11px] ${
                    isSelected
                      ? 'border-l-4 border-l-indigo-600 font-semibold text-indigo-700'
                      : needsReview
                        ? 'border-l-4 border-l-amber-400 font-medium text-amber-800'
                        : 'border-l-4 border-l-transparent text-stone-400'
                  }`}
                >
                  {rowNum}
                </td>

                {COLUMNS.map((col) => {
                  const value = entry[col.key] ?? '';
                  const unclear = isUnclearColumn(entry, col.key);
                  const isNoteActive = col.key === 'reviewNote' && value.trim().length > 0;
                  const isActiveCell = isSelected && activeColumn === col.key;

                  return (
                    <td key={col.key} className="px-1 py-1 align-middle">
                      <div className="relative flex items-center">
                        <input
                          type="text"
                          value={value}
                          placeholder={col.placeholder}
                          aria-label={`${col.label} row ${rowNum}`}
                          onFocus={() => onSelectCell(entry.id, col.key)}
                          onChange={(e) => onUpdateCell(entry.id, col.key, e.target.value)}
                          className={`w-full rounded py-1 pl-2 text-xs transition outline-none ${
                            unclear ? 'pr-6' : 'pr-2'
                          } ${
                            col.mono ? 'font-mono tracking-tight' : ''
                          } ${
                            unclear
                              ? 'bg-amber-100/90 font-medium text-amber-950 ring-1 ring-amber-400 focus:bg-white focus:ring-2 focus:ring-indigo-500'
                              : isNoteActive
                                ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-300 focus:bg-white focus:ring-2 focus:ring-indigo-500'
                                : isActiveCell
                                  ? 'bg-white text-stone-900 ring-2 ring-indigo-500'
                                  : 'bg-transparent text-stone-800 hover:bg-stone-100/80 focus:bg-white focus:ring-2 focus:ring-indigo-500'
                          }`}
                        />
                        {unclear && (
                          <span
                            className="pointer-events-none absolute right-1.5 text-amber-600"
                            title={entry.reviewNote || 'Field needs review'}
                          >
                            <AlertTriangle className="h-3 w-3" />
                          </span>
                        )}
                      </div>
                    </td>
                  );
                })}

                <td
                  className={`sticky right-0 px-1.5 py-1 text-center ${
                    isSelected
                      ? 'bg-indigo-50/95'
                      : needsReview
                        ? 'bg-amber-50/95'
                        : 'bg-white group-hover:bg-stone-50'
                  }`}
                >
                  <div className="flex items-center justify-center gap-0.5">
                    {needsReview && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onResolveRow(entry.id);
                        }}
                        title="Clear review flag"
                        className="rounded p-1 text-emerald-700 hover:bg-emerald-100"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onInsertRowAfter(entry.id);
                      }}
                      title="Insert blank row below"
                      className="rounded p-1 text-stone-500 hover:bg-stone-200 hover:text-stone-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteRow(entry.id);
                      }}
                      title="Delete row"
                      className="rounded p-1 text-stone-400 hover:bg-rose-100 hover:text-rose-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
