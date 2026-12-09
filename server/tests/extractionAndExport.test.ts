import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { cleanDirectoryText, parsePhoneToken, validateDirectoryEntry } from '../src/parser/validator.js';
import { parseDirectoryOcr } from '../src/parser/directoryParser.js';
import { generateExcelWorkbook, EXCEL_HEADERS } from '../src/services/excelExport.js';
import { isLocalOcrSupported, runLocalVisionOcr } from '../src/services/ocrRunner.js';

const FIXTURE_IMAGE = process.env.FIXTURE_IMAGE_PATH || '';

test('cleanDirectoryText strips dot leaders while preserving printed spellings and abbreviations', () => {
  assert.equal(cleanDirectoryText('SARKAR ROADWAYS ..'), 'SARKAR ROADWAYS');
  assert.equal(cleanDirectoryText('SAURASHTRA TPT. CO..'), 'SAURASHTRA TPT. CO.');
  assert.equal(cleanDirectoryText('SHREE CHOUDHARY CARRYING CORPN. ..'), 'SHREE CHOUDHARY CARRYING CORPN.');
  assert.equal(cleanDirectoryText('..ASLALI, AHD.'), 'ASLALI, AHD.');
  assert.equal(cleanDirectoryText('SHREE BRAHAMNI ROADINES'), 'SHREE BRAHAMNI ROADINES');
  assert.equal(cleanDirectoryText('GUJRAT, SAWRASTRA'), 'GUJRAT, SAWRASTRA');
});

test('parsePhoneToken preserves leading zeroes, splits stuck route text, and never guesses unclear digits', () => {
  const leadingZero = parsePhoneToken('07925821234', 0.99);
  assert.equal(leadingZero.phone, '07925821234');
  assert.equal(leadingZero.unclear, false);

  const stuckRoute = parsePhoneToken('9377645898TAMILNADU, KERALA', 1.0);
  assert.equal(stuckRoute.phone, '9377645898');
  assert.equal(stuckRoute.remainderText, 'TAMILNADU, KERALA');
  assert.equal(stuckRoute.unclear, false);

  const unreadable = parsePhoneToken('9825?25041', 0.95);
  assert.equal(unreadable.phone, '');
  assert.equal(unreadable.unclear, true);

  const truncated = parsePhoneToken('9825325', 0.95);
  assert.equal(truncated.phone, '');
  assert.equal(truncated.unclear, true);

  const non91TwelveDigits = parsePhoneToken('937764589874', 0.95);
  assert.equal(non91TwelveDigits.phone, '');
  assert.equal(non91TwelveDigits.unclear, true);

  const valid91TwelveDigits = parsePhoneToken('919879545898', 0.95);
  assert.equal(valid91TwelveDigits.phone, '919879545898');
  assert.equal(valid91TwelveDigits.unclear, false);
});

test('parseDirectoryOcr accepts clean Title-Case small-caps without false review flags while flagging mixed-case glitches', async () => {
  const ocr = {
    width: 1000,
    height: 1000,
    textConfidenceThreshold: 0.15,
    phoneConfidenceThreshold: 0.2,
    observations: [
      { text: 'SARKAR ROADWAYS', confidence: 0.9, box: { x: 0.03, y: 0.1, w: 0.2, h: 0.015 } },
      { text: 'ASLALI', confidence: 0.85, box: { x: 0.34, y: 0.1, w: 0.05, h: 0.015 } },
      { text: '9558083907', confidence: 0.95, box: { x: 0.42, y: 0.1, w: 0.1, h: 0.015 } },
      { text: '9227083907', confidence: 0.95, box: { x: 0.55, y: 0.1, w: 0.1, h: 0.015 } },
      { text: 'Poona, Gujarat & Bangalore', confidence: 0.1, box: { x: 0.68, y: 0.1, w: 0.25, h: 0.015 } },

      { text: 'SHIVAM ROADWAYS', confidence: 0.9, box: { x: 0.03, y: 0.14, w: 0.2, h: 0.015 } },
      { text: 'NAROL', confidence: 0.9, box: { x: 0.34, y: 0.14, w: 0.05, h: 0.015 } },
      { text: '9158517629', confidence: 0.95, box: { x: 0.42, y: 0.14, w: 0.1, h: 0.015 } },
      { text: '9265210899', confidence: 0.95, box: { x: 0.55, y: 0.14, w: 0.1, h: 0.015 } },
      { text: 'MAHARASHTRA & SOUTH INDIA', confidence: 0.85, box: { x: 0.68, y: 0.14, w: 0.25, h: 0.015 } },

      { text: 'SHUBH ROADLINES', confidence: 0.9, box: { x: 0.03, y: 0.18, w: 0.2, h: 0.015 } },
      { text: '0', confidence: 0.9, box: { x: 0.34, y: 0.18, w: 0.05, h: 0.015 } },
      { text: '9327088855', confidence: 0.95, box: { x: 0.42, y: 0.18, w: 0.1, h: 0.015 } },
      { text: '8866444467', confidence: 0.95, box: { x: 0.55, y: 0.18, w: 0.1, h: 0.015 } },
      { text: '93776458987 4wiwadu', confidence: 0.85, box: { x: 0.68, y: 0.18, w: 0.2, h: 0.015 } },
    ],
  };

  const parsed = await parseDirectoryOcr(ocr, 'img-tc', 'test.png');
  assert.equal(parsed.entries.length, 3);
  assert.deepEqual(parsed.entries[0].unclearFields, []);
  assert.equal(parsed.entries[0].reviewNote, '');
  assert.equal(parsed.entries[0].routeArea, 'Poona, Gujarat & Bangalore');
  assert.deepEqual(parsed.entries[1].unclearFields, []);
  assert.ok(parsed.entries[2].unclearFields.includes('officeLocation'));
  assert.ok(parsed.entries[2].unclearFields.includes('routeArea'));
});

test('validateDirectoryEntry uses filename fallback when page identifier is absent and flags unreadable Phone 2', () => {
  const entry = validateDirectoryEntry(
    {
      id: 'row-1',
      imageId: 'img-1',
      imageName: 'page-scan-02.png',
      companyName: 'ALPHA TRANSPORT CO..',
      officeLocation: 'ASLALI',
      phone1: '02224567890',
      phone2: '9825X11223',
      routeArea: 'ALL MAHARASHTRA',
    },
    null
  );

  assert.equal(entry.companyName, 'ALPHA TRANSPORT CO.');
  assert.equal(entry.phone1, '02224567890');
  assert.equal(entry.phone2, '');
  assert.equal(entry.sourcePage, 'page-scan-02.png');
  assert.ok(entry.unclearFields.includes('phone2'));
  assert.match(entry.reviewNote, /Phone 2 unclear/);
});

test('generateExcelWorkbook preserves text phone formatting, leading zeroes, frozen header, autofilter, and duplicate rows', async () => {
  const buf = await generateExcelWorkbook([
    {
      companyName: 'SIGMA ROADWAYS',
      officeLocation: 'ASLALI',
      phone1: '08000957317',
      phone2: '9426057317',
      routeArea: 'MUMBAI & GUJRAT',
      sourcePage: 'AHD - 40',
      reviewNote: '',
    },
    {
      companyName: 'SIGMA ROADWAYS',
      officeLocation: 'ASLALI, AHD.',
      phone1: '08000957317',
      phone2: '9429356749',
      routeArea: 'MUMBAI LINE',
      sourcePage: 'AHD - 40',
      reviewNote: 'Edited check',
    },
  ]);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Directory Entries');
  assert.ok(ws, 'Worksheet should exist');

  assert.equal(ws.views[0]?.state, 'frozen');
  assert.equal((ws.views[0] as { ySplit?: number })?.ySplit, 1);
  assert.ok(ws.autoFilter, 'AutoFilter should be configured');

  const headerValues = ws.getRow(1).values as unknown[];
  assert.deepEqual(headerValues.slice(1, 8), [...EXCEL_HEADERS]);

  assert.equal(ws.rowCount, 3);
  assert.equal(ws.getRow(2).getCell(1).value, 'SIGMA ROADWAYS');
  assert.equal(ws.getRow(2).getCell(3).value, '08000957317');
  assert.equal(typeof ws.getRow(2).getCell(3).value, 'string');
  assert.equal(ws.getRow(2).getCell(3).numFmt, '@');
  assert.equal(ws.getRow(3).getCell(1).value, 'SIGMA ROADWAYS');
  assert.equal(ws.getRow(3).getCell(4).value, '9429356749');
  assert.equal(ws.getRow(3).getCell(7).value, 'Edited check');
});

test('fixture directory image extracts expected rows, duplicates, page metadata, and exports cleanly', async (t) => {
  if (!isLocalOcrSupported()) {
    t.skip('macOS Vision OCR not supported on this OS');
    return;
  }
  if (!FIXTURE_IMAGE || !fs.existsSync(FIXTURE_IMAGE)) {
    t.skip('FIXTURE_IMAGE_PATH not set or missing');
    return;
  }

  const { ocr, runCrops, cleanup } = await runLocalVisionOcr(FIXTURE_IMAGE);
  try {
    const parsed = await parseDirectoryOcr(ocr, 'fixture-1', 'media_1796818622864_0e502678.jpg', runCrops);

  assert.equal(parsed.pageIdentifier, 'AHD - 40');
  assert.ok(parsed.pageHeading?.includes('OPEN TRUCK'));
  assert.equal(parsed.entries.length, 51);

  // "AHD - 40" must never appear as a company row
  assert.equal(
    parsed.entries.some((e) => e.companyName.includes('AHD - 40')),
    false
  );

  // Sarkar Roadways check
  const sarkar = parsed.entries.find((e) => e.companyName === 'SARKAR ROADWAYS');
  assert.ok(sarkar);
  assert.equal(sarkar.phone1, '9558083907');
  assert.equal(sarkar.phone2, '9227083907');
  assert.equal(sarkar.sourcePage, 'AHD - 40');

  // Sigma Roadways duplicate preservation check
  const sigmas = parsed.entries.filter((e) => e.companyName === 'SIGMA ROADWAYS');
  assert.equal(sigmas.length, 2);
  assert.equal(sigmas[0].phone1, '8000957317');
  assert.equal(sigmas[0].phone2, '9426057317');
  assert.equal(sigmas[1].phone1, '8000957317');
  assert.equal(sigmas[1].phone2, '9429356749');

  // V-D Roadlines check
  const vd = parsed.entries.find((e) => e.companyName === 'V-D ROADLINES');
  assert.ok(vd);
  assert.equal(vd.phone1, '9825325041');
  assert.equal(vd.phone2, '');
  assert.equal(vd.routeArea, 'MAHARASHTRA, GUJARAT');

  // Simulate edit + export check
  sigmas[0].routeArea = 'MUMBAI & GUJRAT';
  const buf = await generateExcelWorkbook(parsed.entries);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Directory Entries')!;
    assert.equal(ws.rowCount, 52); // 1 header + 51 entries
    assert.equal(ws.getRow(11).getCell(5).value, 'MUMBAI & GUJRAT');
  } finally {
    await cleanup?.();
  }
});
