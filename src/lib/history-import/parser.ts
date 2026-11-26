import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import { readSafeWorkbook, SafeWorkbookError } from "@/lib/xlsx/safe-workbook";
import { isValidCuit } from "@/domain/cuit";
import { parseToCentavos, sumCentavos } from "@/domain/money";
import { HistoryImportError, type HistoryImportErrorCode, type HistoryParseInput, type ParsedHistoryFile, type NormalizedHistoryDocument, type HistoryPreviewRow, type HistoryDocumentType, type HistoryMonthTotal } from "./contract";

const leadingHeaders = ["Fecha", "Tipo", "Punto de Venta", "Número Desde", "Número Hasta", "Cód. Autorización", "Tipo Doc. Receptor", "Nro. Doc. Receptor", "Denominación Receptor", "Tipo Cambio", "Moneda"];

function fail(code: HistoryImportErrorCode, row?: number): never { throw new HistoryImportError(code, row); }

function validIso(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01" || value > "9999-12-31") return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function cellValue(cell: XLSX.CellObject | undefined): unknown { return cell?.v; }

function dateValue(cell: XLSX.CellObject | undefined, row: number, date1904: boolean): string {
  const value = cellValue(cell);
  let iso: string;
  if (typeof value === "string" && /^\d{2}\/\d{2}\/\d{4}$/.test(value)) iso = `${value.slice(6)}-${value.slice(3, 5)}-${value.slice(0, 2)}`;
  else if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2958465 && typeof cell?.z === "string" && XLSX.SSF.is_date(cell.z)) {
    if (!date1904 && value === 60) fail("INVALID_DATE", row);
    const date = XLSX.SSF.parse_date_code(value, { date1904 });
    if (!date) fail("INVALID_DATE", row);
    iso = `${String(date.y).padStart(4, "0")}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
  } else fail("INVALID_DATE", row);
  if (!validIso(iso)) fail("INVALID_DATE", row);
  return iso;
}

function integer(value: unknown, row: number, max = Number.MAX_SAFE_INTEGER): number {
  if ((typeof value !== "string" || !/^\d+$/.test(value)) && typeof value !== "number") fail("INVALID_NUMBER", row);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) fail("INVALID_NUMBER", row);
  return number;
}

function documentType(value: unknown, row: number): HistoryDocumentType {
  const labels: Readonly<Record<string, HistoryDocumentType>> = {
    "1 - Factura A": 1, "2 - Nota de Débito A": 2, "3 - Nota de Crédito A": 3,
    "6 - Factura B": 6, "7 - Nota de Débito B": 7, "8 - Nota de Crédito B": 8,
    "11 - Factura C": 11, "12 - Nota de Débito C": 12, "13 - Nota de Crédito C": 13,
  };
  const number = typeof value === "string" ? (/^\d+$/.test(value) ? Number(value) : labels[value]) : value;
  switch (number) {
    case 1: case 2: case 3: case 6: case 7: case 8: case 11: case 12: case 13: return number;
    default: fail("UNSUPPORTED_TYPE", row);
  }
}

function amount(value: unknown, row: number): number {
  if (typeof value !== "string" && typeof value !== "number") fail("INVALID_AMOUNT", row);
  if (typeof value === "number" && value >= 10000000000000) fail("INVALID_AMOUNT", row);
  try { return parseToCentavos(String(value)); } catch { fail("INVALID_AMOUNT", row); }
}

function rate(value: unknown, row: number): string {
  if (typeof value !== "string" && typeof value !== "number") fail("INVALID_RATE", row);
  const raw = String(value);
  if (!/^\d{1,9}(?:\.\d{1,10})?$/.test(raw) || !/[1-9]/.test(raw)) fail("INVALID_RATE", row);
  const [whole = "", fraction = ""] = raw.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `${whole.replace(/^0+(?=\d)/, "")}${trimmed ? `.${trimmed}` : ""}`;
}

function sameEvidence(left: NormalizedHistoryDocument, right: NormalizedHistoryDocument): boolean {
  return left.fiscalKey === right.fiscalKey && left.date === right.date && left.currency === right.currency && left.totalCentavos === right.totalCentavos && left.exchangeRate === right.exchangeRate;
}

function monthlyTotals(documents: NormalizedHistoryDocument[]): HistoryMonthTotal[] {
  const totals = new Map<string, HistoryMonthTotal>();
  for (const document of documents) {
    const month = document.date.slice(0, 7);
    const key = `${month}:${document.currency}`;
    const total = totals.get(key) ?? { month, currency: document.currency, documentCount: 0, totalCentavos: 0 };
    try {
      if (total.totalCentavos >= 0 && document.signedTotalCentavos >= 0) total.totalCentavos = sumCentavos(total.totalCentavos, document.totalCentavos);
      else if (total.totalCentavos <= 0 && document.signedTotalCentavos <= 0) total.totalCentavos = -sumCentavos(Math.abs(total.totalCentavos), document.totalCentavos);
      else total.totalCentavos += document.signedTotalCentavos;
    } catch { fail("TOTAL_OVERFLOW"); }
    if (!Number.isSafeInteger(total.totalCentavos)) fail("TOTAL_OVERFLOW");
    total.documentCount++;
    totals.set(key, total);
  }
  return [...totals.values()].sort((a, b) => `${a.month}:${a.currency}`.localeCompare(`${b.month}:${b.currency}`));
}

export function parseHistoryWorkbook(input: HistoryParseInput): ParsedHistoryFile {
  const { coverage } = input;
  if (coverage.coverageDeclared !== true || !validIso(coverage.from) || !validIso(coverage.to) || coverage.from > coverage.to) fail("INVALID_COVERAGE");
  const issuerCuit = input.clientCuit.replace(/[- ]/g, "");
  if (!/^\d{11}$/.test(issuerCuit) || !isValidCuit(issuerCuit)) fail("INVALID_CUIT");
  const bytes = input.bytes;
  let book: XLSX.WorkBook;
  try { book = readSafeWorkbook(bytes, { maxRows: 20002, maxColumns: 28 }); }
  catch (error) { fail(error instanceof SafeWorkbookError ? error.code : "UNSUPPORTED_FORMAT"); }
  if (book.SheetNames.length !== 1) fail("UNSUPPORTED_FORMAT");
  const sheetName = book.SheetNames[0];
  const sheet = sheetName ? book.Sheets[sheetName] : undefined;
  if (!sheet || !sheet["!ref"]) fail("UNSUPPORTED_FORMAT");
  const title = cellValue(sheet.A1);
  const match = typeof title === "string" ? /^Mis Comprobantes Emitidos - CUIT\s+(\d{11})\s*$/.exec(title) : null;
  if (!match) fail("UNSUPPORTED_FORMAT");
  if (match[1] !== issuerCuit) fail("ISSUER_MISMATCH");
  for (let col = 0; col < 28; col++) {
    const value = cellValue(sheet[XLSX.utils.encode_cell({ r: 1, c: col })]);
    const expected = leadingHeaders[col] ?? (col === 27 ? "Imp. Total" : undefined);
    if (typeof value !== "string" || !value.trim() || (expected !== undefined && value !== expected)) fail("INVALID_HEADERS");
  }
  const documents: NormalizedHistoryDocument[] = [];
  const identities = new Map<string, NormalizedHistoryDocument>();
  const lastRow = XLSX.utils.decode_range(sheet["!ref"]).e.r;
  for (let r = 2; r <= lastRow; r++) {
    const cells = Array.from({ length: 28 }, (_, c) => sheet[XLSX.utils.encode_cell({ r, c })]);
    if (cells.every(cell => cellValue(cell) === undefined || cellValue(cell) === "")) continue;
    const row = r + 1;
    const date = dateValue(cells[0], row, book.Workbook?.WBProps?.date1904 === true);
    if (date < coverage.from || date > coverage.to) fail("DATE_OUT_OF_RANGE", row);
    const type = documentType(cellValue(cells[1]), row);
    const pointOfSale = integer(cellValue(cells[2]), row, 99999);
    const documentNumber = integer(cellValue(cells[3]), row, 99999999);
    if (documentNumber !== integer(cellValue(cells[4]), row, 99999999)) fail("NUMBER_RANGE", row);
    const rawAuthorization = cellValue(cells[5]);
    let authorizationCode: string | null = null;
    if (rawAuthorization !== undefined && rawAuthorization !== "") {
      if (typeof rawAuthorization === "number") authorizationCode = String(integer(rawAuthorization, row));
      else if (typeof rawAuthorization === "string" && /^\d{1,32}$/.test(rawAuthorization)) authorizationCode = rawAuthorization;
      else fail("INVALID_NUMBER", row);
    }
    const rawCurrency = cellValue(cells[10]);
    const currency = rawCurrency === "$" ? "PES" : rawCurrency;
    if (currency !== "PES" && currency !== "DOL") fail("UNSUPPORTED_CURRENCY", row);
    const exchangeRate = rate(cellValue(cells[9]), row);
    if (currency === "PES" && exchangeRate !== "1") fail("INVALID_RATE", row);
    const totalCentavos = amount(cellValue(cells[27]), row);
    const document: NormalizedHistoryDocument = {
      fiscalKey: `produccion:${issuerCuit}:${pointOfSale}:${type}:${documentNumber}`,
      environment: "produccion", issuerCuit, pointOfSale, documentType: type, documentNumber, date, currency,
      totalCentavos, signedTotalCentavos: [3, 8, 13].includes(type) ? -totalCentavos : totalCentavos,
      exchangeRate, authorizationCode,
    };
    const previous = identities.get(document.fiscalKey);
    if (previous) fail(sameEvidence(previous, document) && previous.authorizationCode === authorizationCode ? "DUPLICATE_IDENTITY" : "CONFLICTING_IDENTITY", row);
    identities.set(document.fiscalKey, document);
    documents.push(document);
  }
  return { fileHash: createHash("sha256").update(bytes).digest("hex"), issuerCuit, coverage: { ...coverage }, documents, monthTotals: monthlyTotals(documents) };
}

export function reconcileHistoryDocuments(documents: readonly NormalizedHistoryDocument[], known: readonly NormalizedHistoryDocument[]): HistoryPreviewRow[] {
  const existing = new Map<string, NormalizedHistoryDocument[]>();
  for (const document of known) {
    const records = existing.get(document.fiscalKey) ?? [];
    records.push(document);
    existing.set(document.fiscalKey, records);
  }
  return documents.map(document => {
    const matches = existing.get(document.fiscalKey);
    return { document, status: !matches ? "new" : matches.every(record => sameEvidence(record, document)) ? "matched" : "conflict" };
  });
}
