export type UnclearFieldKey =
  | 'companyName'
  | 'officeLocation'
  | 'phone1'
  | 'phone2'
  | 'routeArea';

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DirectoryEntry {
  id: string;
  companyName: string;
  officeLocation: string;
  phone1: string;
  phone2: string;
  routeArea: string;
  sourcePage: string;
  reviewNote: string;
  unclearFields: UnclearFieldKey[];
  imageId: string;
  imageName: string;
  rowBox?: NormalizedBox;
  fieldBoxes?: Partial<Record<UnclearFieldKey, NormalizedBox>>;
  confidence?: number;
  isManual?: boolean;
}

export type ExtractionEngine = 'auto' | 'local' | 'gemini' | 'openai';

export interface EngineCapabilities {
  localAvailable: boolean;
  geminiConfigured: boolean;
  openaiConfigured: boolean;
  defaultEngine: ExtractionEngine;
}

export interface ExtractedPageResult {
  imageId: string;
  imageName: string;
  imageWidth: number;
  imageHeight: number;
  pageIdentifier: string | null;
  pageHeading: string | null;
  engineUsed: string;
  entries: DirectoryEntry[];
  warnings: string[];
}

export interface ExcelExportRow {
  companyName: string;
  officeLocation: string;
  phone1: string;
  phone2: string;
  routeArea: string;
  sourcePage: string;
  reviewNote: string;
}
