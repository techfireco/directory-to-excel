import type { DirectoryEntry, UnclearFieldKey } from '@shared/types';

export const SCORED_FIELDS: UnclearFieldKey[] = ['companyName', 'officeLocation', 'phone1', 'phone2', 'routeArea'];

export type ExpectedRow = Record<UnclearFieldKey, string>;

export interface FieldScore {
  total: number;
  correct: number;
  /** Wrong values the engine flagged for review (good: a person will look). */
  wrongFlagged: number;
  /** Correct values the engine flagged anyway (noise for the reviewer). */
  rightFlagged: number;
}

export interface Mismatch {
  row: number;
  field: UnclearFieldKey;
  got: string;
  want: string;
  flagged: boolean;
}

export interface ScoreReport {
  total: number;
  correct: number;
  byField: Record<UnclearFieldKey, FieldScore>;
  mismatches: Mismatch[];
}

export function normalizeForCompare(value: string): string {
  return value.toUpperCase().replace(/\s+/g, ' ').replace(/\s+([,.)])/g, '$1').trim();
}

/** Compares extracted rows to a transcription, row by row in page order. */
export function scoreEntries(entries: readonly DirectoryEntry[], expected: readonly ExpectedRow[]): ScoreReport {
  const byField = Object.fromEntries(
    SCORED_FIELDS.map((f) => [f, { total: 0, correct: 0, wrongFlagged: 0, rightFlagged: 0 }])
  ) as Record<UnclearFieldKey, FieldScore>;
  const mismatches: Mismatch[] = [];

  expected.forEach((want, i) => {
    const got = entries[i];
    for (const field of SCORED_FIELDS) {
      const gotValue = got ? got[field] : '';
      const flagged = got ? got.unclearFields.includes(field) : true;
      const ok = normalizeForCompare(gotValue) === normalizeForCompare(want[field]);
      const s = byField[field];
      byField[field] = {
        total: s.total + 1,
        correct: s.correct + (ok ? 1 : 0),
        wrongFlagged: s.wrongFlagged + (!ok && flagged ? 1 : 0),
        rightFlagged: s.rightFlagged + (ok && flagged ? 1 : 0),
      };
      if (!ok) mismatches.push({ row: i + 1, field, got: gotValue, want: want[field], flagged });
    }
  });

  const total = SCORED_FIELDS.reduce((n, f) => n + byField[f].total, 0);
  const correct = SCORED_FIELDS.reduce((n, f) => n + byField[f].correct, 0);
  return { total, correct, byField, mismatches };
}
