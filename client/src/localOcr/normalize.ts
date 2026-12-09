import type { UnclearFieldKey } from '@shared/types';
import type { RecognitionResult } from './types';

/** Phones read with less certainty than this are kept but flagged for review. */
export const PHONE_MIN_CONFIDENCE = 0.9;
export const PHONE_MIN_CHAR_CONFIDENCE = 0.6;
/** Text fields read with less certainty than this are flagged for review. */
export const TEXT_MIN_CONFIDENCE = 0.8;
export const PHONE_DIGITS = 10;

export const FIELD_LABELS: Record<UnclearFieldKey, string> = {
  companyName: 'Company Name',
  officeLocation: 'Office Location',
  phone1: 'Phone 1',
  phone2: 'Phone 2',
  routeArea: 'Route / Service Area',
};

export interface FieldReading {
  value: string;
  /** Set when a person should check this field; explains why. */
  issue: string | null;
}

/** Abbreviations ("CO.", "AHD.", "CAR.") are short; a full stop after a longer word is a leader dot. */
const MAX_ABBREVIATION_LETTERS = 4;

function dropLeaderPeriod(text: string): string {
  const m = text.match(/([A-Z0-9]+)\.$/i);
  if (!m || m[1].length <= MAX_ABBREVIATION_LETTERS) return text;
  return text.slice(0, -1);
}

/** Printed small caps read as mixed case; the directory is all capitals. */
export function cleanText(raw: string): string {
  const spaced = raw
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s*&\s*/g, ' & ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,:;'_-]+/, '')
    .replace(/[\s,:;_-]+$/, '')
    .replace(/\.{2,}$/, '.')
    .replace(/\s+\.$/, '')
    .trim()
    .toUpperCase();
  return dropLeaderPeriod(spaced);
}

/** Comparable form of a reading: digits for phones, cleaned capitals for text. */
export function normalizeReading(text: string, mode: 'text' | 'digits'): string {
  return mode === 'digits' ? text.replace(/\D/g, '') : cleanText(text);
}

function disagreement(label: string, alternative: string): string {
  return `${label} check (other reading: ${alternative || 'blank'})`;
}

export function readTextField(field: UnclearFieldKey, rec: RecognitionResult | null): FieldReading {
  if (!rec) return { value: '', issue: null };
  const value = cleanText(rec.text);
  if (!value) return { value: '', issue: `${FIELD_LABELS[field]} unclear` };
  if (rec.alternative !== undefined) {
    return { value, issue: disagreement(FIELD_LABELS[field], rec.alternative) };
  }
  if (rec.confidence < TEXT_MIN_CONFIDENCE) {
    return { value, issue: `${FIELD_LABELS[field]} low confidence` };
  }
  return { value, issue: null };
}

/**
 * Phones are never guessed: a read that is not exactly 10 digits is left blank
 * and the raw read goes into the review note. A 10-digit read with weak
 * characters is kept but flagged.
 */
export function readPhoneField(field: 'phone1' | 'phone2', rec: RecognitionResult | null): FieldReading {
  if (!rec) return { value: '', issue: null };
  const digits = rec.text.replace(/\D/g, '');
  const label = FIELD_LABELS[field];
  if (digits.length === 0) return { value: '', issue: `${label} unclear` };
  if (digits.length !== PHONE_DIGITS) {
    return { value: '', issue: `${label} unclear (read ${digits})` };
  }
  if (rec.alternative !== undefined) {
    return { value: digits, issue: disagreement(label, rec.alternative) };
  }
  if (rec.confidence < PHONE_MIN_CONFIDENCE || rec.minCharConfidence < PHONE_MIN_CHAR_CONFIDENCE) {
    return { value: digits, issue: `${label} low confidence` };
  }
  return { value: digits, issue: null };
}

/** Pulls a page id such as "AHD - 40" out of a footer read. */
export function parsePageIdentifier(raw: string): string | null {
  const m = raw.toUpperCase().match(/([A-Z]{2,6})\s*[-–]\s*(\d{1,4})/);
  return m ? `${m[1]} - ${m[2]}` : null;
}
