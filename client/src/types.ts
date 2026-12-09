import type { DirectoryEntry, UnclearFieldKey } from '@shared/types';

export type ImageStatus = 'queued' | 'extracting' | 'done' | 'error';

export interface UploadedImageItem {
  id: string;
  file: File;
  name: string;
  size: number;
  previewUrl: string;
  status: ImageStatus;
  progressText?: string;
  error?: string;
  pageIdentifier?: string | null;
  pageHeading?: string | null;
  engineUsed?: string;
  warnings?: string[];
  entryCount?: number;
}

export type EditableColumnKey =
  | 'companyName'
  | 'officeLocation'
  | 'phone1'
  | 'phone2'
  | 'routeArea'
  | 'sourcePage'
  | 'reviewNote';

export interface SelectedCell {
  rowId: string;
  column: EditableColumnKey;
}

export function isUnclearColumn(
  entry: DirectoryEntry,
  col: EditableColumnKey
): boolean {
  if (col === 'sourcePage' || col === 'reviewNote') return false;
  return entry.unclearFields.includes(col as UnclearFieldKey);
}

export function rowNeedsReview(entry: DirectoryEntry): boolean {
  return entry.unclearFields.length > 0 || entry.reviewNote.trim().length > 0;
}
