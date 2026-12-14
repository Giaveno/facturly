export interface DeclaredCoverage {
  from: string;
  to: string;
  coverageDeclared: boolean;
}

export type HistoryDocumentType = 1 | 2 | 3 | 6 | 7 | 8 | 11 | 12 | 13;
export type HistoryCurrency = "PES" | "DOL";

export interface NormalizedHistoryDocument {
  fiscalKey: string;
  environment: "produccion";
  issuerCuit: string;
  pointOfSale: number;
  documentType: HistoryDocumentType;
  documentNumber: number;
  date: string;
  currency: HistoryCurrency;
  totalCentavos: number;
  signedTotalCentavos: number;
  exchangeRate: string;
  authorizationCode: string | null;
}

export interface HistoryMonthTotal {
  month: string;
  currency: HistoryCurrency;
  documentCount: number;
  totalCentavos: number;
}

export interface ParsedHistoryFile {
  fileHash: string;
  issuerCuit: string;
  coverage: DeclaredCoverage;
  documents: NormalizedHistoryDocument[];
  monthTotals: HistoryMonthTotal[];
}

export interface HistoryParseInput {
  bytes: Uint8Array;
  clientCuit: string;
  coverage: DeclaredCoverage;
}

export interface HistoryPreviewRow {
  document: NormalizedHistoryDocument;
  status: "new" | "matched" | "conflict";
}

export type HistoryImportErrorCode =
  | "INVALID_COVERAGE" | "INVALID_CUIT" | "ISSUER_MISMATCH"
  | "UNSUPPORTED_FORMAT" | "UNSAFE_ZIP" | "FILE_LIMIT" | "SHEET_LIMIT"
  | "INVALID_HEADERS" | "FORMULA" | "INVALID_DATE" | "DATE_OUT_OF_RANGE"
  | "INVALID_NUMBER" | "INVALID_AMOUNT" | "INVALID_RATE" | "UNSUPPORTED_TYPE"
  | "UNSUPPORTED_CURRENCY" | "NUMBER_RANGE" | "DUPLICATE_IDENTITY" | "CONFLICTING_IDENTITY"
  | "TOTAL_OVERFLOW";

export class HistoryImportError extends Error {
  constructor(public readonly code: HistoryImportErrorCode, public readonly row?: number) {
    super(row === undefined ? code : `${code}: row ${row}`);
    this.name = "HistoryImportError";
  }
}
