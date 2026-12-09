import { DirectoryEntry, NormalizedBox, UnclearFieldKey } from '../../../shared/types.js';
import { cleanDirectoryText, parsePhoneToken, validateDirectoryEntry } from './validator.js';

export interface OcrCandidate {
  text: string;
  confidence: number;
}

export interface OcrObservation {
  text: string;
  confidence: number;
  alternatives?: OcrCandidate[];
  box: NormalizedBox;
}

export interface CropSpec {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrResponse {
  width: number;
  height: number;
  skewDeg?: number;
  phoneConfidenceThreshold?: number;
  textConfidenceThreshold?: number;
  observations: OcrObservation[];
  crops?: Record<string, OcrObservation[]>;
}

interface Token {
  text: string;
  rawText: string;
  confidence: number;
  x: number;
  y: number;
  w: number;
  h: number;
  xMid: number;
  yMid: number;
  isPhone: boolean;
  obsIndex: number;
}

interface RowCluster {
  tokens: Token[];
  yTop: number;
  yBot: number;
  yMid: number;
  rowBox: NormalizedBox;
}

function makeToken(
  text: string,
  rawText: string,
  confidence: number,
  box: NormalizedBox,
  obsIndex: number
): Token {
  return {
    text,
    rawText,
    confidence,
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    xMid: box.x + box.w / 2,
    yMid: box.y + box.h / 2,
    isPhone: looksLikePhoneToken(text),
    obsIndex,
  };
}

export function looksLikePhoneToken(raw: string): boolean {
  const cleaned = raw.replace(/^[.·•…‧․„,*_\s]+|[.·•…‧․„,*_\s]+$/g, '').trim();
  if (!cleaned) return false;
  // Pure or near-pure phone digits (8-12 digits, optional +, -, spaces)
  const digits = cleaned.replace(/[^\d]/g, '');
  if (/^[\+\d\s\-()]+$/.test(cleaned) && digits.length >= 6) {
    return true;
  }
  // Digit run contaminated with 1-2 OCR symbols (e.g. 9825?25041)
  if (digits.length >= 6 && cleaned.length <= 15 && !/[A-Za-z]{3,}/.test(cleaned)) {
    return true;
  }
  // Digit string heavily confused with digit-lookalike letters by Tesseract (e.g. 72B3BGOBH4)
  if (
    digits.length >= 4 &&
    cleaned.length >= 8 &&
    cleaned.length <= 13 &&
    /^[0-9OSBZIGlATBH?]+$/i.test(cleaned)
  ) {
    return true;
  }
  return false;
}

/**
 * Splits a single OCR observation that merged multiple fields across dot leaders
 * or missing spaces (e.g., "9377645898TAMILNADU...") into proportional sub-tokens.
 */
function splitObservation(obs: OcrObservation, obsIndex: number): Token[] {
  const raw = obs.text;
  if (!raw || !raw.trim()) return [];

  // Preserve abbreviation period before 2+ leader dots (e.g. "CO.." -> "CO.\u0001..")
  const DELIM = '\u0001';
  const prepared = raw.replace(
    /\b(CO|TPT|CORPN|CAR|AHD|BNG|LTD|PVT|INC|ST|RD|NO|NR|OPP|RJ)\.{2,}/gi,
    (_m, stem: string) => `${stem}.${DELIM}..`
  );

  let marked = prepared
    .replace(/[.·•…‧․„*]{2,}/g, (m) => `${DELIM}${m}${DELIM}`)
    .replace(/\s+[·•…‧․„*¡«»]+\s*/g, (m) => `${DELIM}${m}${DELIM}`)
    .replace(/(\b\d{8,12})\s+[.·•…‧․„*]+(?=[A-Za-z(])/g, `$1${DELIM}`)
    .replace(/(\b\d{8,12})(?=[A-Za-z(]{2,})/g, `$1${DELIM}`)
    .replace(/([A-Za-z),.])\s+[.·•…‧․„*]+(?=\d{7,12}\b)/g, `$1${DELIM}`);

  const pieces = marked.split(DELIM);
  const totalLen = Math.max(1, raw.length);
  const tokens: Token[] = [];

  let cursor = 0;
  for (const piece of pieces) {
    const pieceLen = piece.length;
    if (pieceLen === 0) continue;

    const cleanSearchPiece = piece.replace(/\.\.\s*$/, '');
    const foundAt = cleanSearchPiece ? raw.indexOf(cleanSearchPiece, cursor) : -1;
    const startIdx = foundAt >= 0 ? foundAt : cursor;
    cursor = Math.min(raw.length, startIdx + pieceLen);

    // Strip pure dot leaders and edge debris, but preserve a single trailing period on words/abbrs
    const stripped = piece
      .replace(/^[.·•…‧․„,*_\s¡«»]+/, '')
      .replace(/[.·•…‧․„*]{2,}$/, '')
      .replace(/[·•…‧․„,*_\s¡«»]+$/, '')
      .trim();
    if (!stripped) continue;

    const subParts = splitAdjacentPhoneAndText(stripped);
    let subOffset = 0;
    for (const sub of subParts) {
      const subClean = sub
        .replace(/^[.·•…‧․„,*_\s¡«»]+/, '')
        .replace(/[.·•…‧․„*]{2,}$/, '')
        .replace(/[·•…‧․„,*_\s¡«»]+$/, '')
        .trim();
      if (!subClean) continue;
      const subStartInPiece = piece.indexOf(sub, subOffset);
      const absStart = startIdx + (subStartInPiece >= 0 ? subStartInPiece : subOffset);
      subOffset = (subStartInPiece >= 0 ? subStartInPiece : subOffset) + sub.length;

      const x = obs.box.x + (absStart / totalLen) * obs.box.w;
      const w = Math.max(0.005, (sub.length / totalLen) * obs.box.w);
      tokens.push(
        makeToken(
          subClean,
          sub,
          obs.confidence,
          {
            x,
            y: obs.box.y,
            w,
            h: obs.box.h,
          },
          obsIndex
        )
      );
    }
  }

  return tokens;
}

function splitAdjacentPhoneAndText(text: string): string[] {
  // Check "<phone> <route text>" when Vision merged phone2 + route in one box
  const m1 = text.match(/^(\+?\d[\d\s\-]{7,13}\d)\s+([A-Za-z(].*)$/);
  if (m1) {
    return [m1[1], m1[2]];
  }
  // Check "<office> <phone>" when Vision merged office + phone1
  const m2 = text.match(/^(.+?)\s+(\+?\d[\d\-]{7,12}\d)$/);
  if (m2 && !/^\d+$/.test(m2[1])) {
    return [m2[1], m2[2]];
  }
  return [text];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function groupIntoRows(tokens: Token[], skewDeg = 0): RowCluster[] {
  if (tokens.length === 0) return [];
  const heights = tokens.map((t) => t.h).filter((h) => h >= 0.004 && h <= 0.06);
  const medH = heights.length > 0 ? median(heights) : 0.013;
  const yTolerance = Math.max(0.58 * medH, 0.0065);

  // Compensate for slight camera skew when grouping horizontal lines, keeping original boxes untouched
  const slope = Math.abs(skewDeg) > 0.35 && Math.abs(skewDeg) < 12 ? Math.tan((skewDeg * Math.PI) / 180) : 0;
  const yAligned = (t: Token) => t.yMid + slope * (t.xMid - 0.5);

  const sorted = [...tokens].sort((a, b) => yAligned(a) - yAligned(b));
  const groups: Token[][] = [];

  for (const tok of sorted) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup) {
      const meanY = lastGroup.reduce((s, t) => s + yAligned(t), 0) / lastGroup.length;
      if (Math.abs(yAligned(tok) - meanY) <= yTolerance) {
        lastGroup.push(tok);
        continue;
      }
    }
    groups.push([tok]);
  }

  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    const yTop = Math.min(...g.map((t) => t.y));
    const yBot = Math.max(...g.map((t) => t.y + t.h));
    const xMin = Math.min(...g.map((t) => t.x));
    const xMax = Math.max(...g.map((t) => t.x + t.w));
    return {
      tokens: g,
      yTop,
      yBot,
      yMid: (yTop + yBot) / 2,
      rowBox: {
        x: xMin,
        y: yTop,
        w: xMax - xMin,
        h: yBot - yTop,
      },
    };
  });
}

function isPageIdentifierText(text: string): boolean {
  const cleaned = cleanDirectoryText(text);
  if (!cleaned || cleaned.length > 26) return false;
  // Matches codes like "AHD - 40", "PAGE 40", "P. 12", "MUM-05", "40"
  if (/^[A-Z]{1,6}\s*[-–—]\s*\d{1,4}$/i.test(cleaned)) return true;
  if (/^P(AGE|G)?\.?\s*[-:]?\s*\d{1,4}$/i.test(cleaned)) return true;
  if (/^\d{1,4}$/.test(cleaned)) return true;
  return false;
}

function isLikelyHeadingRow(row: RowCluster, idx: number, totalRows: number): boolean {
  const hasPhone = row.tokens.some((t) => t.isPhone);
  if (hasPhone) return false;
  const fullText = cleanDirectoryText(row.tokens.map((t) => t.text).join(' '));
  if (!fullText) return true;

  // Top banner spanning wide across the top before entries start
  if (idx <= 2 && (row.yMid < 0.14 || row.rowBox.w > 0.32)) {
    return true;
  }
  // Very small noise line
  if (fullText.replace(/[^A-Za-z0-9]/g, '').length <= 2 && (idx === 0 || idx === totalRows - 1)) {
    return true;
  }
  return false;
}

function isDividerNoiseRow(row: RowCluster): boolean {
  if (row.tokens.some((t) => t.isPhone)) return false;
  const rawJoined = row.tokens.map((t) => t.text).join(' ');
  const cleaned = cleanDirectoryText(rawJoined);
  const alnum = cleaned.replace(/[^A-Za-z0-9]/g, '');
  if (!cleaned || alnum.length <= 2) return true;
  if (/[—_$]{2,}/.test(rawJoined) && alnum.length <= 4) return true;
  if (
    (row.yMid > 0.9 || row.yMid < 0.08) &&
    !isPageIdentifierText(cleaned) &&
    !/[A-Za-z]{4,}/.test(cleaned)
  ) {
    return true;
  }
  return false;
}

function isLikelyFooterRow(row: RowCluster, idx: number, totalRows: number): boolean {
  const hasPhone = row.tokens.some((t) => t.isPhone);
  if (hasPhone) return false;
  const fullText = cleanDirectoryText(row.tokens.map((t) => t.text).join(' '));
  if (!fullText) return true;

  const isNearBottom = row.yMid > 0.88 || idx >= totalRows - 2;
  if (!isNearBottom) return false;

  // Never discard a row that spans left-to-right like a company + route row missing phones
  const spansBothSides = row.rowBox.x < 0.15 && row.rowBox.x + row.rowBox.w > 0.65;
  if (spansBothSides) return false;

  if (isPageIdentifierText(fullText)) return true;
  if (fullText.length <= 24 && row.rowBox.x > 0.25) return true;
  return false;
}

interface ColumnLayout {
  hasPhone2Column: boolean;
  phoneSplitX: number;
  phone1LeftBound: number;
  phone2RightBound: number;
  hasOfficeColumn: boolean;
  officeThresholdX: number;
}

function inferColumnLayout(rows: RowCluster[]): ColumnLayout {
  const phoneTokens = rows.flatMap((r) => r.tokens.filter((t) => t.isPhone));
  const phoneXMids = phoneTokens.map((t) => t.xMid).sort((a, b) => a - b);

  let hasPhone2Column = false;
  let phoneSplitX = 0.52;
  let phone1LeftBound = 0.39;
  let phone2RightBound = 0.65;

  if (phoneXMids.length > 0) {
    // Look for largest horizontal gap between phone columns (> 0.055)
    let bestGap = 0;
    let bestSplit = 0;
    for (let i = 0; i < phoneXMids.length - 1; i++) {
      const gap = phoneXMids[i + 1] - phoneXMids[i];
      if (gap > bestGap) {
        bestGap = gap;
        bestSplit = (phoneXMids[i] + phoneXMids[i + 1]) / 2;
      }
    }

    if (bestGap > 0.055) {
      hasPhone2Column = true;
      phoneSplitX = bestSplit;
      const p1Tokens = phoneTokens.filter((t) => t.xMid < phoneSplitX);
      const p2Tokens = phoneTokens.filter((t) => t.xMid >= phoneSplitX);
      phone1LeftBound = (p1Tokens.length ? median(p1Tokens.map((t) => t.x)) : 0.4) - 0.02;
      phone2RightBound = (p2Tokens.length ? median(p2Tokens.map((t) => t.x + t.w)) : 0.64) + 0.01;
    } else {
      phone1LeftBound = median(phoneTokens.map((t) => t.x)) - 0.02;
      phone2RightBound = median(phoneTokens.map((t) => t.x + t.w)) + 0.01;
    }
  }

  // Infer office location vs company column split
  const officeStartSamples: number[] = [];
  const companyEndSamples: number[] = [];

  for (const row of rows) {
    const leftTokens = row.tokens.filter((t) => !t.isPhone && t.xMid < phone1LeftBound);
    // Merge very close fragments (< 0.012) to count visual clusters
    const clusters: { xMin: number; xMax: number }[] = [];
    for (const tok of leftTokens) {
      const prev = clusters[clusters.length - 1];
      if (prev && tok.x - prev.xMax < 0.012) {
        prev.xMax = Math.max(prev.xMax, tok.x + tok.w);
      } else {
        clusters.push({ xMin: tok.x, xMax: tok.x + tok.w });
      }
    }
    if (clusters.length >= 2) {
      companyEndSamples.push(clusters[0].xMax);
      officeStartSamples.push(clusters[clusters.length - 1].xMin);
    }
  }

  const hasOfficeColumn = officeStartSamples.length >= Math.max(2, rows.length * 0.12);
  let officeThresholdX = 0.285;
  if (hasOfficeColumn) {
    const medCompanyEnd = median(companyEndSamples);
    const medOfficeStart = median(officeStartSamples);
    officeThresholdX = Math.max(medCompanyEnd + 0.012, medOfficeStart - 0.028);
  }

  return {
    hasPhone2Column,
    phoneSplitX,
    phone1LeftBound,
    phone2RightBound,
    hasOfficeColumn,
    officeThresholdX,
  };
}

interface PreliminaryRow {
  row: RowCluster;
  companyTokens: Token[];
  officeTokens: Token[];
  phone1Token: Token | null;
  phone2Token: Token | null;
  routeTokens: Token[];
}

function assignRowColumns(row: RowCluster, layout: ColumnLayout): PreliminaryRow {
  const phones = row.tokens.filter((t) => t.isPhone);
  let phone1Token: Token | null = null;
  let phone2Token: Token | null = null;

  for (const p of phones) {
    if (layout.hasPhone2Column) {
      if (p.xMid < layout.phoneSplitX && !phone1Token) {
        phone1Token = p;
      } else if (!phone2Token) {
        phone2Token = p;
      }
    } else {
      if (!phone1Token) {
        phone1Token = p;
      } else if (!phone2Token) {
        phone2Token = p;
      }
    }
  }

  const effectivePhone1Start = phone1Token ? phone1Token.x : layout.phone1LeftBound;
  const effectiveRouteStart = phone2Token
    ? phone2Token.x + phone2Token.w
    : layout.hasPhone2Column
      ? layout.phone2RightBound
      : phone1Token
        ? phone1Token.x + phone1Token.w
        : layout.phone2RightBound;

  const companyTokens: Token[] = [];
  const officeTokens: Token[] = [];
  const routeTokens: Token[] = [];

  for (const tok of row.tokens) {
    if (tok === phone1Token || tok === phone2Token) continue;

    if (tok.xMid >= effectiveRouteStart - 0.008) {
      routeTokens.push(tok);
    } else if (layout.hasOfficeColumn && tok.x >= layout.officeThresholdX && tok.xMid < effectivePhone1Start + 0.015) {
      officeTokens.push(tok);
    } else if (tok.xMid < effectivePhone1Start + 0.015) {
      companyTokens.push(tok);
    } else if (tok.xMid >= layout.phone1LeftBound) {
      // Stranded non-phone token near Phone 2 / Route boundary
      if (tok.xMid >= layout.phoneSplitX + 0.05) {
        routeTokens.push(tok);
      } else {
        officeTokens.push(tok);
      }
    } else {
      companyTokens.push(tok);
    }
  }

  return { row, companyTokens, officeTokens, phone1Token, phone2Token, routeTokens };
}

function unionBox(tokens: Token[]): NormalizedBox | undefined {
  if (tokens.length === 0) return undefined;
  const xMin = Math.min(...tokens.map((t) => t.x));
  const yMin = Math.min(...tokens.map((t) => t.y));
  const xMax = Math.max(...tokens.map((t) => t.x + t.w));
  const yMax = Math.max(...tokens.map((t) => t.y + t.h));
  return { x: xMin, y: yMin, w: xMax - xMin, h: yMax - yMin };
}

function hasSuspiciousText(text: string): boolean {
  if (!text) return false;
  // Unexpected non-ASCII letters, stray brackets/symbols, or lowercase prefix glued to ALL-CAPS
  if (/[^\x20-\x7E]/.test(text)) return true;
  if (/[|\\~^`{}[\]¡«»!@#$%*]/.test(text)) return true;
  if (/^[a-z](?=[A-Z]{3,})/.test(text)) return true;
  const openCount = (text.match(/\(/g) ?? []).length;
  const closeCount = (text.match(/\)/g) ?? []).length;
  if (openCount !== closeCount) return true;
  return false;
}

export async function parseDirectoryOcr(
  ocr: OcrResponse,
  imageId: string,
  imageName: string,
  runCrops?: (crops: CropSpec[]) => Promise<Record<string, OcrObservation[]>>,
  debugLog?: string[]
): Promise<{
  entries: DirectoryEntry[];
  pageIdentifier: string | null;
  pageHeading: string | null;
}> {
  const splitTokens = ocr.observations.flatMap((obs, i) => splitObservation(obs, i));
  const allRows = groupIntoRows(splitTokens, ocr.skewDeg ?? 0);

  let pageHeading: string | null = null;
  let pageIdentifier: string | null = null;
  const dataRows: RowCluster[] = [];

  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i];
    if (isDividerNoiseRow(row)) {
      continue;
    }
    const joined = cleanDirectoryText(row.tokens.map((t) => t.text).join(' '));

    if (i <= 2 && isPageIdentifierText(joined) && !row.tokens.some((t) => t.isPhone)) {
      pageIdentifier = joined;
      continue;
    }
    if (isLikelyHeadingRow(row, i, allRows.length)) {
      if (!pageHeading && joined.length > 4) {
        pageHeading = joined;
      }
      continue;
    }
    if (isLikelyFooterRow(row, i, allRows.length)) {
      if (!pageIdentifier && joined) {
        pageIdentifier = joined;
      }
      continue;
    }
    dataRows.push(row);
  }

  const layout = inferColumnLayout(dataRows);
  debugLog?.push(`layout=${JSON.stringify(layout)}`);
  const prelimRows = dataRows.map((r) => assignRowColumns(r, layout));

  const minPhoneConf = ocr.phoneConfidenceThreshold ?? 0.72;
  const minTextConf = ocr.textConfidenceThreshold ?? 0.80;

  // Build targeted Pass-2 crops for clipped route prefixes, unclear phones, or noisy office cells
  if (runCrops && prelimRows.length > 0) {
    const cropSpecs: CropSpec[] = [];
    for (let idx = 0; idx < prelimRows.length; idx++) {
      const pr = prelimRows[idx];
      const prevBot = idx > 0 ? prelimRows[idx - 1].row.yBot : 0;
      const nextTop = idx + 1 < prelimRows.length ? prelimRows[idx + 1].row.yTop : 1;
      const safeTop = Math.max(pr.row.yTop - 0.004, (prevBot + pr.row.yTop) / 2);
      const safeBot = Math.min(pr.row.yBot + 0.004, (pr.row.yBot + nextTop) / 2);
      const h = Math.max(0.012, safeBot - safeTop);

      // 1) Route crop only when route was a separate box with suspicious gap/clip or empty/low-confidence
      const routeStart = pr.routeTokens.length > 0 ? pr.routeTokens[0].x : 1.0;
      const sharesPhone2Obs =
        pr.phone2Token !== null &&
        pr.routeTokens.length > 0 &&
        pr.routeTokens[0].obsIndex === pr.phone2Token.obsIndex;
      const routeAnchorX = pr.phone2Token
        ? Math.max(
            pr.phone2Token.x + pr.phone2Token.w + 0.008,
            layout.phone2RightBound + 0.002,
            pr.routeTokens.length > 0 ? routeStart - 0.055 : 0
          )
        : Math.max(layout.phone2RightBound + 0.002, pr.routeTokens.length > 0 ? routeStart - 0.055 : 0);
      const routeText = cleanDirectoryText(pr.routeTokens.map((t) => t.text).join(' '));

      if (
        pr.routeTokens.length === 0 ||
        (!sharesPhone2Obs && routeStart < 0.78 && routeStart - (pr.phone2Token ? pr.phone2Token.x + pr.phone2Token.w : layout.phone2RightBound) > 0.025) ||
        pr.routeTokens.some((t) => t.confidence < 0.9) ||
        hasSuspiciousText(routeText)
      ) {
        cropSpecs.push({
          id: `route-${idx}`,
          x: Math.min(0.95, routeAnchorX),
          y: safeTop,
          w: Math.max(0.04, 0.985 - routeAnchorX),
          h,
        });
      }

      // 2) Phone 1 re-crop if Pass 1 produced truncated/unclear/unparsed phone OR missing phone1
      if (pr.phone1Token) {
        const p1Check = parsePhoneToken(pr.phone1Token.text, pr.phone1Token.confidence, minPhoneConf);
        if (!p1Check.phone || p1Check.unclear) {
          const px = Math.max(0.01, Math.min(pr.phone1Token.x - 0.015, layout.phone1LeftBound - 0.005));
          const pw = Math.min(0.22, (layout.hasPhone2Column ? layout.phoneSplitX : layout.phone2RightBound) - px);
          if (pw > 0.04) {
            cropSpecs.push({ id: `phone1-${idx}`, x: px, y: safeTop, w: pw, h });
          }
        }
      } else if (layout.phone1LeftBound > 0) {
        const px = Math.max(0.01, layout.phone1LeftBound - 0.005);
        const pw = Math.min(0.22, (layout.hasPhone2Column ? layout.phoneSplitX : layout.phone2RightBound) - px);
        if (pw > 0.04) {
          cropSpecs.push({ id: `phone1-${idx}`, x: px, y: safeTop, w: pw, h });
        }
      }

      // 3) Phone 2 re-crop if Pass 1 produced truncated/unclear/unparsed phone2 OR missing on a 2-phone layout
      if (pr.phone2Token) {
        const p2Check = parsePhoneToken(pr.phone2Token.text, pr.phone2Token.confidence, minPhoneConf);
        if (!p2Check.phone || p2Check.unclear) {
          const px = Math.max(0.01, Math.min(pr.phone2Token.x - 0.02, layout.phoneSplitX + 0.004));
          const pw = Math.max(0.08, Math.min(0.22, layout.phone2RightBound - px + 0.015));
          cropSpecs.push({ id: `phone2-${idx}`, x: px, y: safeTop, w: pw, h });
        }
      } else if (layout.hasPhone2Column) {
        const px = Math.max(0.01, layout.phoneSplitX + 0.004);
        const pw = Math.max(0.06, Math.min(0.20, layout.phone2RightBound - px + 0.01));
        cropSpecs.push({ id: `phone2-${idx}`, x: px, y: safeTop, w: pw, h });
      }

      // 4) Office crop if office location missing or starts with dot-leader debris
      const companyMaxX = pr.companyTokens.length > 0 ? Math.max(...pr.companyTokens.map((t) => t.x + t.w)) : 0.25;
      const phone1MinX = pr.phone1Token ? pr.phone1Token.x : layout.phone1LeftBound;
      const officeText = cleanDirectoryText(pr.officeTokens.map((t) => t.text).join(' '));
      const officeRawJoined = pr.officeTokens.map((t) => t.rawText).join(' ');

      if (
        layout.hasOfficeColumn &&
        phone1MinX - companyMaxX > 0.045 &&
        (pr.officeTokens.length === 0 ||
          pr.officeTokens.some((t) => t.confidence < 0.92) ||
          hasSuspiciousText(officeText) ||
          hasSuspiciousText(officeRawJoined))
      ) {
        const ox = Math.max(companyMaxX + 0.003, layout.officeThresholdX - 0.01);
        const ow = Math.max(0.02, phone1MinX - 0.004 - ox);
        if (ow > 0.02) {
          cropSpecs.push({
            id: `office-${idx}`,
            x: ox,
            y: safeTop,
            w: ow,
            h,
          });
        }
      }
    }

    if (cropSpecs.length > 0) {
      debugLog?.push(
        `row0_p1=${prelimRows[0]?.phone1Token?.text}@${prelimRows[0]?.phone1Token?.confidence} row0_p2=${prelimRows[0]?.phone2Token?.text}@${prelimRows[0]?.phone2Token?.confidence} cropSpecs=${cropSpecs.length}`
      );
      try {
        const cropResults = await runCrops(cropSpecs);
        debugLog?.push(
          `phone1-0=${JSON.stringify(cropResults['phone1-0'] ?? null)} phone2-0=${JSON.stringify(cropResults['phone2-0'] ?? null)}`
        );
        for (let idx = 0; idx < prelimRows.length; idx++) {
          const pr = prelimRows[idx];

          const p1Obs = cropResults[`phone1-${idx}`];
          if (p1Obs && p1Obs.length > 0) {
            const p1Tokens = p1Obs.flatMap((o, k) => splitObservation(o, 1000 + k)).filter((t) => t.isPhone);
            for (const cand of p1Tokens) {
              const parsed = parsePhoneToken(cand.text, cand.confidence, minPhoneConf);
              if (parsed.phone && !parsed.unclear) {
                pr.phone1Token = pr.phone1Token
                  ? {
                      ...pr.phone1Token,
                      text: parsed.phone,
                      rawText: cand.rawText,
                      confidence: cand.confidence,
                    }
                  : {
                      ...cand,
                      text: parsed.phone,
                      x: layout.phone1LeftBound + 0.01,
                      y: pr.row.yTop,
                      w: 0.1,
                      h: pr.row.yBot - pr.row.yTop,
                      xMid: layout.phone1LeftBound + 0.06,
                      yMid: pr.row.yMid,
                    };
                break;
              }
            }
          }

          const p2Obs = cropResults[`phone2-${idx}`];
          if (p2Obs && p2Obs.length > 0) {
            const p2Tokens = p2Obs.flatMap((o, k) => splitObservation(o, 2000 + k)).filter((t) => t.isPhone);
            for (const cand of p2Tokens) {
              const parsed = parsePhoneToken(cand.text, cand.confidence, minPhoneConf);
              if (parsed.phone && !parsed.unclear) {
                pr.phone2Token = pr.phone2Token
                  ? {
                      ...pr.phone2Token,
                      text: parsed.phone,
                      rawText: cand.rawText,
                      confidence: cand.confidence,
                    }
                  : {
                      ...cand,
                      text: parsed.phone,
                      x: layout.phoneSplitX + 0.015,
                      y: pr.row.yTop,
                      w: 0.1,
                      h: pr.row.yBot - pr.row.yTop,
                      xMid: layout.phoneSplitX + 0.065,
                      yMid: pr.row.yMid,
                    };
                break;
              }
            }
          }

          const routeObs = cropResults[`route-${idx}`];
          if (routeObs && routeObs.length > 0) {
            const routeTokensFromCrop = routeObs
              .flatMap((o, k) => splitObservation(o, 3000 + k))
              .filter((t) => !t.isPhone && !/^\d{1,4}$/.test(t.text));
            const cropText = cleanDirectoryText(routeTokensFromCrop.map((t) => t.text).join(' '))
              .replace(/^[a-z](?=[A-Z]{3,})/, '');
            const origText = cleanDirectoryText(pr.routeTokens.map((t) => t.text).join(' '));
            if (
              cropText &&
              (!origText ||
                hasSuspiciousText(origText) ||
                (cropText.length >= origText.length + 2 && cropText.endsWith(origText.slice(-6))))
            ) {
              pr.routeTokens = routeTokensFromCrop.map((t) => ({
                ...t,
                x: Math.min(
                  0.985,
                  (pr.phone2Token ? pr.phone2Token.x + pr.phone2Token.w : layout.phone2RightBound) + 0.01
                ),
                y: pr.row.yTop,
                w: 0.25,
                h: pr.row.yBot - pr.row.yTop,
              }));
            }
          }

          const officeObs = cropResults[`office-${idx}`];
          if (officeObs && officeObs.length > 0) {
            const officeTokensFromCrop = officeObs
              .flatMap((o, k) => splitObservation(o, 4000 + k))
              .filter((t) => !t.isPhone);
            const cropText = cleanDirectoryText(officeTokensFromCrop.map((t) => t.text).join(' '));
            const origText = cleanDirectoryText(pr.officeTokens.map((t) => t.text).join(' '));
            if (cropText && (!origText || hasSuspiciousText(origText))) {
              pr.officeTokens = officeTokensFromCrop.map((t) => ({
                ...t,
                x: layout.officeThresholdX,
                y: pr.row.yTop,
                w: 0.08,
                h: pr.row.yBot - pr.row.yTop,
              }));
            }
          }
        }
      } catch (err) {
        debugLog?.push(`runCropsErr=${err instanceof Error ? err.message : String(err)}`);
        // Non-fatal: continue with Pass-1 results if targeted crop fails
      }
    }
  }

  // Check whether this directory page uses predominantly ALL-CAPS printing across letter characters
  const companyLetters = prelimRows
    .map((r) => r.companyTokens.map((x) => x.text).join('').replace(/[^A-Za-z]/g, ''))
    .join('');
  const upperLetters = companyLetters.replace(/[^A-Z]/g, '').length;
  const isMostlyAllCapsPage = companyLetters.length >= 20 && upperLetters / companyLetters.length >= 0.7;

  const entries: DirectoryEntry[] = prelimRows.map((pr, idx) => {
    const companyRaw = pr.companyTokens.map((t) => t.text).join(' ');
    const officeRaw = pr.officeTokens.map((t) => t.text).join(' ');
    const routeRaw = pr.routeTokens.map((t) => t.text).join(' ');

    const unclearFields: UnclearFieldKey[] = [];
    const checkField = (tokens: Token[], field: UnclearFieldKey, cleaned: string) => {
      const hasRawSuspicion = tokens.some((t) => hasSuspiciousText(t.rawText));
      const hasDoubleU = /\b[A-Z]*UU[A-Z]*\b/.test(cleaned);
      // Small-caps directory text often comes back from OCR as clean Title Case (e.g. "Poona", "Gujarat").
      // Flag mid-word case switches ("SiGMA", "NaGPuR", "CouRT"), digit-letter collisions ("4wiwadu"),
      // leaked phone runs in text columns, or non-alphabetic fragments (e.g. "0" instead of "NAROL").
      const hasDigitOrCaseGlitch =
        /[a-z][A-Z]/.test(cleaned) ||
        /[0-9][a-z]|[a-z][0-9]/.test(cleaned) ||
        /\d{7,}/.test(cleaned) ||
        (cleaned.length > 0 && !/[A-Za-z]{2,}/.test(cleaned)) ||
        (isMostlyAllCapsPage && /\b[a-z]{2,}\b/.test(cleaned));
      const isCleanPrintedText =
        /^[A-Za-z0-9\s.,&()/+-]{2,}$/.test(cleaned) && !hasDigitOrCaseGlitch;
      const isVeryLowConfNonClean =
        tokens.some((t) => t.confidence < minTextConf) && !isCleanPrintedText;
      if (
        isVeryLowConfNonClean ||
        hasSuspiciousText(cleaned) ||
        hasRawSuspicion ||
        hasDoubleU ||
        hasDigitOrCaseGlitch
      ) {
        unclearFields.push(field);
      }
    };

    const companyClean = cleanDirectoryText(companyRaw);
    const officeClean = cleanDirectoryText(officeRaw).replace(/^[a-z](?=[A-Z]{3,})/, '');
    const routeClean = cleanDirectoryText(routeRaw).replace(/^[a-z](?=[A-Z]{3,})/, '');

    checkField(pr.companyTokens, 'companyName', companyClean);
    checkField(pr.officeTokens, 'officeLocation', officeClean);
    checkField(pr.routeTokens, 'routeArea', routeClean);

    let phone1Str = '';
    if (pr.phone1Token) {
      const p1 = parsePhoneToken(pr.phone1Token.text, pr.phone1Token.confidence, minPhoneConf);
      phone1Str = p1.phone;
      if (p1.unclear) unclearFields.push('phone1');
    }

    let phone2Str = '';
    let extraRouteFromPhone2 = '';
    if (pr.phone2Token) {
      const p2 = parsePhoneToken(pr.phone2Token.text, pr.phone2Token.confidence, minPhoneConf);
      phone2Str = p2.phone;
      if (p2.unclear) unclearFields.push('phone2');
      if (p2.remainderText) extraRouteFromPhone2 = p2.remainderText;
    }

    const combinedRoute = extraRouteFromPhone2
      ? routeClean
        ? `${extraRouteFromPhone2} ${routeClean}`
        : extraRouteFromPhone2
      : routeClean;

    const allRowTokens = [
      ...pr.companyTokens,
      ...pr.officeTokens,
      ...(pr.phone1Token ? [pr.phone1Token] : []),
      ...(pr.phone2Token ? [pr.phone2Token] : []),
      ...pr.routeTokens,
    ];
    const minConfidence =
      allRowTokens.length > 0 ? Math.min(...allRowTokens.map((t) => t.confidence)) : 0;

    return validateDirectoryEntry(
      {
        id: `${imageId}-row-${idx + 1}`,
        companyName: companyClean,
        officeLocation: officeClean,
        phone1: phone1Str,
        phone2: phone2Str,
        routeArea: combinedRoute,
        sourcePage: pageIdentifier ?? imageName,
        unclearFields,
        imageId,
        imageName,
        rowBox: pr.row.rowBox,
        fieldBoxes: {
          companyName: unionBox(pr.companyTokens),
          officeLocation: unionBox(pr.officeTokens),
          phone1: pr.phone1Token
            ? {
                x: pr.phone1Token.x,
                y: pr.phone1Token.y,
                w: pr.phone1Token.w,
                h: pr.phone1Token.h,
              }
            : undefined,
          phone2: pr.phone2Token
            ? {
                x: pr.phone2Token.x,
                y: pr.phone2Token.y,
                w: pr.phone2Token.w,
                h: pr.phone2Token.h,
              }
            : undefined,
          routeArea: unionBox(pr.routeTokens),
        },
        confidence: minConfidence,
        phone1Confidence: pr.phone1Token?.confidence ?? 1.0,
        phone2Confidence: pr.phone2Token?.confidence ?? 1.0,
      },
      pageIdentifier,
      minPhoneConf
    );
  });

  return {
    entries,
    pageIdentifier,
    pageHeading,
  };
}
