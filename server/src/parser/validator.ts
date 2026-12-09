import { DirectoryEntry, UnclearFieldKey } from '../../../shared/types.js';

// Common printed abbreviations that legitimately end with a period
const ABBREVIATION_STEMS = new Set([
  'CO',
  'TPT',
  'CORPN',
  'CAR',
  'AHD',
  'BNG',
  'LTD',
  'PVT',
  'INC',
  'ST',
  'RD',
  'NO',
  'NR',
  'OPP',
  'DR',
  'MR',
  'MS',
  'RJ',
  'GJ',
  'MH',
  'TN',
  'AP',
  'UP',
  'MP',
  'DL',
  'HR',
  'PB',
  'WB',
  'KA',
  'KL',
  'TRPT',
  'TRANS',
  'ASSOC',
  'DIST',
  'MKT',
  'GOVT',
  'IND',
  'DEPT',
  'DIV',
]);

/**
 * Clean dotted leader separators and trim extra spaces while preserving
 * printed spellings, abbreviations, and intentional punctuation.
 */
export function cleanDirectoryText(raw: string): string {
  if (!raw) return '';

  // Preserve abbreviation period when an abbreviation is immediately followed by leader dots (e.g. "CO.." -> "CO. ")
  let text = raw.replace(
    /\b([A-Za-z]{2,6})\.{2,}/g,
    (_match, stem: string) => (ABBREVIATION_STEMS.has(stem.toUpperCase()) ? `${stem}. ` : ' ')
  );

  // Replace remaining 2+ leader dot/bullet/ellipsis characters with a space
  text = text.replace(/[.·•…‧․„*]{2,}/g, ' ');

  // Remove isolated leader glyphs often produced on dot edges
  text = text.replace(/[·•…‧․„*_¡«»]+/g, ' ');

  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();

  // Remove leading punctuation left over from dot leaders (e.g. ".ASLALI" or ", BAREJA" or "! ASLALI")
  text = text.replace(/^[,.;:!?/\-–—]+\s*/, '').trim();

  // Remove stray trailing exclamation mark after leader dots
  text = text.replace(/\s+!+$/, '').trim();

  // Remove stray space before commas/periods
  text = text.replace(/\s+,/g, ',').replace(/,([^\s])/g, ', $1');

  // Handle trailing period: keep if abbreviation or dotted initials (e.g. T.N., CO., CORPN., AHD.)
  if (text.endsWith('.')) {
    const spaceSeparated = text.replace(/\s+\.$/, '');
    if (spaceSeparated !== text) {
      text = spaceSeparated;
    }
    if (text.endsWith('.')) {
      const lastToken = text.split(/\s+/).pop() ?? '';
      const upperLast = lastToken.toUpperCase();
      const stem = upperLast.slice(0, -1);
      const hasInternalDot = /^[A-Za-z](\.[A-Za-z])+\.?$/.test(lastToken);
      const isShortAbbr = lastToken.length <= 4 && /^[A-Za-z]+\.$/.test(lastToken);
      const isKnownAbbr = ABBREVIATION_STEMS.has(stem);
      if (!hasInternalDot && !isShortAbbr && !isKnownAbbr) {
        text = text.slice(0, -1).trim();
      }
    }
  }

  return text.replace(/\s+/g, ' ').trim();
}

export interface ParsedPhoneResult {
  phone: string;
  unclear: boolean;
  remainderText: string;
}

/**
 * Validate and extract a printed phone number strictly as text.
 * Never guesses ambiguous or missing digits: if a phone candidate appears
 * unreadable or corrupted, returns phone="" and unclear=true.
 */
export function parsePhoneToken(
  raw: string,
  confidence = 1.0,
  minConfidence = 0.72
): ParsedPhoneResult {
  const trimmed = raw
    .replace(/^[.·•…‧․„,*_¡«»\s]+/, '')
    .replace(/[.·•…‧․„,*_¡«»\s]+$/, '')
    .trim();

  if (!trimmed) {
    return { phone: '', unclear: false, remainderText: '' };
  }

  // Case 1: Phone immediately followed by route text with no space, e.g. "9377645898TAMILNADU..."
  const stuckMatch = trimmed.match(/^(\+?\d[\d\s\-]{8,13}\d)\s*([A-Za-z(].*)$/);
  if (stuckMatch) {
    const digitsOnly = stuckMatch[1].replace(/[\s\-]/g, '');
    const rest = cleanDirectoryText(stuckMatch[2]);
    if (isValidDigitLength(digitsOnly) && confidence >= minConfidence) {
      return { phone: digitsOnly, unclear: false, remainderText: rest };
    }
    return { phone: '', unclear: true, remainderText: rest };
  }

  // Case 2: Pure phone candidate (digits, optional +, spaces, hyphens)
  if (/^[\+\d\s\-()]+$/.test(trimmed)) {
    const digitsOnly = trimmed.replace(/[^\d]/g, '');
    // Preserve leading '+' only if international; standard numbers keep leading zeroes intact
    const normalized = trimmed.startsWith('+') ? `+${digitsOnly}` : digitsOnly;
    if (isValidDigitLength(digitsOnly) && confidence >= minConfidence) {
      return { phone: normalized, unclear: false, remainderText: '' };
    }
    // Has digits, but too short/long or low confidence -> do not guess!
    if (digitsOnly.length >= 4) {
      return { phone: '', unclear: true, remainderText: '' };
    }
    return { phone: '', unclear: false, remainderText: '' };
  }

  // Case 3: Digit run contaminated by unreadable glyphs (e.g. 9825?25041, 9825O22736, 98XX...)
  const digitCount = (trimmed.match(/\d/g) ?? []).length;
  if (digitCount >= 3) {
    return { phone: '', unclear: true, remainderText: '' };
  }

  return { phone: '', unclear: false, remainderText: trimmed };
}

function isValidDigitLength(digitsOnly: string): boolean {
  // Indian mobile: 10 digits (typically starts 6-9, or general 10-digit),
  // Landline with STD code: 10-11 digits (with leading 0), 8-digit local landline, or 12 digits with country code 91
  return (
    digitsOnly.length === 10 ||
    digitsOnly.length === 11 ||
    digitsOnly.length === 8 ||
    (digitsOnly.length === 12 && digitsOnly.startsWith('91'))
  );
}

/**
 * Re-evaluates review notes and unclear fields on an entry after extraction or manual edits.
 */
export function buildReviewNote(
  unclearFields: UnclearFieldKey[],
  extraNotes: string[] = []
): string {
  const labels: Record<UnclearFieldKey, string> = {
    companyName: 'Company Name unclear',
    officeLocation: 'Office Location unclear',
    phone1: 'Phone 1 unclear',
    phone2: 'Phone 2 unclear',
    routeArea: 'Route / Service Area unclear',
  };

  const notes = new Set<string>();
  for (const field of unclearFields) {
    notes.add(labels[field]);
  }
  for (const note of extraNotes) {
    const cleaned = note.trim();
    if (cleaned) notes.add(cleaned);
  }
  return Array.from(notes).join('; ');
}

/**
 * Validates and normalizes an entry (whether from local OCR or external Vision AI).
 * Enforces all extraction rules:
 * - Preserves printed spellings
 * - Stores phone numbers strictly as text (never numeric)
 * - Leaves absent Phone 2 blank; flags unreadable phone digits without guessing
 * - Falls back to uploaded filename when printed page identifier is absent
 */
export function validateDirectoryEntry(
  raw: Partial<DirectoryEntry> & {
    imageId: string;
    imageName: string;
    id: string;
    phone1Confidence?: number;
    phone2Confidence?: number;
  },
  pageIdentifier: string | null,
  minPhoneConfidence = 0.72
): DirectoryEntry {
  const unclearSet = new Set<UnclearFieldKey>(raw.unclearFields ?? []);
  const extraNotes: string[] = [];

  const companyName = cleanDirectoryText(String(raw.companyName ?? ''));
  const officeLocation = cleanDirectoryText(String(raw.officeLocation ?? ''));
  let routeArea = cleanDirectoryText(String(raw.routeArea ?? ''));

  const p1Raw = String(raw.phone1 ?? '').trim();
  const p2Raw = String(raw.phone2 ?? '').trim();

  let phone1 = '';
  if (p1Raw) {
    const p1Conf = raw.phone1Confidence ?? raw.confidence ?? 1.0;
    const parsed1 = parsePhoneToken(p1Raw, p1Conf, minPhoneConfidence);
    phone1 = parsed1.phone;
    if (parsed1.unclear) unclearSet.add('phone1');
    if (parsed1.remainderText && !routeArea) {
      routeArea = parsed1.remainderText;
    }
  }

  let phone2 = '';
  if (p2Raw) {
    const p2Conf = raw.phone2Confidence ?? raw.confidence ?? 1.0;
    const parsed2 = parsePhoneToken(p2Raw, p2Conf, minPhoneConfidence);
    phone2 = parsed2.phone;
    if (parsed2.unclear) unclearSet.add('phone2');
    if (parsed2.remainderText) {
      routeArea = routeArea ? `${parsed2.remainderText} ${routeArea}` : parsed2.remainderText;
    }
  }

  // Flag missing critical fields without dropping the row
  if (!companyName) {
    unclearSet.add('companyName');
  }
  if (!phone1 && !unclearSet.has('phone1')) {
    unclearSet.add('phone1');
  }
  if (!routeArea) {
    unclearSet.add('routeArea');
  }

  // Keep any explicit note supplied by upstream AI/OCR if not redundant
  const existingNote = String(raw.reviewNote ?? '').trim();
  if (existingNote) {
    for (const part of existingNote.split(';')) {
      const p = part.trim();
      if (!p) continue;
      if (/phone\s*1\s*unclear/i.test(p)) unclearSet.add('phone1');
      else if (/phone\s*2\s*unclear/i.test(p)) unclearSet.add('phone2');
      else if (/company/i.test(p) && /unclear/i.test(p)) unclearSet.add('companyName');
      else if (/office|location/i.test(p) && /unclear/i.test(p)) unclearSet.add('officeLocation');
      else if (/route|service/i.test(p) && /unclear/i.test(p)) unclearSet.add('routeArea');
      else extraNotes.push(p);
    }
  }

  const unclearFields = Array.from(unclearSet);
  const reviewNote = buildReviewNote(unclearFields, extraNotes);
  const sourcePage = cleanDirectoryText(String(raw.sourcePage ?? '')) || pageIdentifier || raw.imageName;

  return {
    id: raw.id,
    companyName,
    officeLocation,
    phone1,
    phone2,
    routeArea,
    sourcePage,
    reviewNote,
    unclearFields,
    imageId: raw.imageId,
    imageName: raw.imageName,
    rowBox: raw.rowBox,
    fieldBoxes: raw.fieldBoxes,
    confidence: raw.confidence,
    isManual: raw.isManual,
  };
}
