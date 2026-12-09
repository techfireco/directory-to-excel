import { buildExcelWorkbook, EXCEL_HEADERS } from '../../../shared/excelWorkbook.js';
import { ExcelExportRow } from '../../../shared/types.js';

export { EXCEL_HEADERS };

export async function generateExcelWorkbook(rows: ExcelExportRow[]): Promise<Buffer> {
  return Buffer.from(await buildExcelWorkbook(rows));
}
