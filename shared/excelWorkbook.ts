import ExcelJS from 'exceljs';
import type { ExcelExportRow } from './types.js';

export const EXCEL_HEADERS = [
  'Company Name',
  'Office Location',
  'Phone 1',
  'Phone 2',
  'Route / Service Area',
  'Source Page',
  'Review Note',
] as const;

/** Builds the reviewed-directory workbook; runs on the server and in the browser. */
export async function buildExcelWorkbook(rows: ExcelExportRow[]): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Directory to Excel';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Directory Entries', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: EXCEL_HEADERS[0], key: 'companyName', width: 32 },
    { header: EXCEL_HEADERS[1], key: 'officeLocation', width: 20 },
    { header: EXCEL_HEADERS[2], key: 'phone1', width: 16, style: { numFmt: '@' } },
    { header: EXCEL_HEADERS[3], key: 'phone2', width: 16, style: { numFmt: '@' } },
    { header: EXCEL_HEADERS[4], key: 'routeArea', width: 42 },
    { header: EXCEL_HEADERS[5], key: 'sourcePage', width: 16 },
    { header: EXCEL_HEADERS[6], key: 'reviewNote', width: 26 },
  ];

  // Style frozen header row
  const headerRow = sheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
    };
  });

  // Track max lengths to set readable column widths
  const maxLens = EXCEL_HEADERS.map((h) => h.length + 4);

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const phone1Text = String(r.phone1 ?? '');
    const phone2Text = String(r.phone2 ?? '');
    const companyName = String(r.companyName ?? '');
    const officeLocation = String(r.officeLocation ?? '');
    const routeArea = String(r.routeArea ?? '');
    const sourcePage = String(r.sourcePage ?? '');
    const reviewNote = String(r.reviewNote ?? '');

    const rowValues = [
      companyName,
      officeLocation,
      phone1Text,
      phone2Text,
      routeArea,
      sourcePage,
      reviewNote,
    ];

    const addedRow = sheet.addRow(rowValues);
    addedRow.height = 20;

    // Force text storage for Phone 1 & Phone 2 so leading zeroes are strictly preserved
    for (const phoneColIdx of [3, 4]) {
      const cell = addedRow.getCell(phoneColIdx);
      cell.numFmt = '@';
      cell.value = String(rowValues[phoneColIdx - 1]);
    }

    addedRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = {
        name: colNumber === 3 || colNumber === 4 ? 'Consolas' : 'Calibri',
        size: 10.5,
        color: { argb: 'FF0F172A' },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: 'left',
        wrapText: colNumber === 5 || colNumber === 7,
      };
      cell.border = {
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
      if (reviewNote && colNumber === 7) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFEF3C7' },
        };
        cell.font = {
          name: 'Calibri',
          size: 10.5,
          bold: true,
          color: { argb: 'FF92400E' },
        };
      }
    });

    rowValues.forEach((val, idx) => {
      maxLens[idx] = Math.max(maxLens[idx], val.length + 3);
    });
  }

  // Clamp readable column widths
  const minWidths = [24, 16, 15, 15, 32, 14, 20];
  const maxWidths = [44, 28, 20, 20, 56, 26, 40];
  sheet.columns.forEach((col, idx) => {
    col.width = Math.min(maxWidths[idx], Math.max(minWidths[idx], maxLens[idx]));
  });

  // Enable AutoFilter across all headers and extracted rows
  const lastRowNum = Math.max(1, rows.length + 1);
  sheet.autoFilter = `A1:G${lastRowNum}`;

  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}
