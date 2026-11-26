import * as XLSX from "xlsx";
import { validateInvoiceOverrides } from "./overrides";
import { validateInvoiceSelection } from "./selection";
import { EDITABLE_FIELDS, type InvoiceEditableDraft } from "./contract";
import { isValidCuit } from "@/domain/cuit";
import { parseToCentavos } from "@/domain/money";
import { ANONYMOUS_IDENTIFICATION_THRESHOLD_CENTS, SUPPORTED_TAX_RATES } from "@/domain/receipt";
import { readSafeWorkbook, SafeWorkbookError } from "@/lib/xlsx/safe-workbook";
import { INVOICE_HEADERS, INVOICE_SHEET_NAME, INVOICE_TEMPLATE_VERSION, MAX_INVOICE_ROWS, type InvoiceImportErrorCode, type InvoiceImportIssue, type InvoiceParseInput, type InvoiceParseResult, type NormalizedInvoiceRow } from "./contract";

function issue(row: number | null, column: number | null, code: InvoiceImportErrorCode, message: string): InvoiceImportIssue {
  return { row, column: column === null ? null : XLSX.utils.encode_col(column), header: column === null ? null : INVOICE_HEADERS[column] ?? null, code, message };
}
function text(value: unknown): string { return typeof value === "string" ? value : ""; }
function blank(value: unknown): boolean { return value === undefined || value === ""; }
function amount(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "number" && (!Number.isFinite(value) || value >= 10000000000000)) return null;
  try { const cents = parseToCentavos(String(value)); return cents > 0 ? cents : null; }
  catch { return null; }
}
function validIso(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function invoiceDate(cell: XLSX.CellObject | undefined, date1904: boolean): string {
  if (typeof cell?.v === "string") return validIso(cell.v) ? cell.v : "";
  if (typeof cell?.v !== "number" || !Number.isSafeInteger(cell.v) || cell.v <= 0 || cell.v > 2958465 || typeof cell.z !== "string" || !XLSX.SSF.is_date(cell.z) || (!date1904 && cell.v === 60)) return "";
  const date = XLSX.SSF.parse_date_code(cell.v, { date1904 });
  if (!date) return "";
  const iso = `${String(date.y).padStart(4, "0")}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
  return validIso(iso) ? iso : "";
}
function quantity(value: unknown): { normalized: string; thousandths: bigint } | null {
  const raw = blank(value) ? "1" : typeof value === "number" || typeof value === "string" ? String(value) : "";
  if (!/^\d{1,15}(?:\.\d{1,3})?$/.test(raw)) return null;
  const [whole = "", fraction = ""] = raw.split(".");
  const thousandths = BigInt(whole) * BigInt(1000) + BigInt(fraction.padEnd(3, "0"));
  if (thousandths <= BigInt(0)) return null;
  const trimmed = fraction.replace(/0+$/, "");
  return { normalized: `${BigInt(whole)}${trimmed ? `.${trimmed}` : ""}`, thousandths };
}

export function parseInvoiceWorkbook(input: InvoiceParseInput): InvoiceParseResult {
  const errors: InvoiceImportIssue[] = [];
  const fileError = (code: InvoiceImportErrorCode, message: string): InvoiceParseResult => ({ templateVersion: null, rows: [], errors: [issue(null, null, code, message)] });
  let book: XLSX.WorkBook;
  try { book = readSafeWorkbook(input.bytes, { maxRows: MAX_INVOICE_ROWS + 2, maxColumns: INVOICE_HEADERS.length }); }
  catch (error) { return fileError(error instanceof SafeWorkbookError ? error.code : "UNSUPPORTED_FORMAT", "El archivo no es un XLSX seguro y admitido."); }
  const sheet = book.Sheets[INVOICE_SHEET_NAME];
  if (!sheet || sheet.A1?.v !== INVOICE_TEMPLATE_VERSION) return fileError("INVALID_TEMPLATE", "Utilice la plantilla de facturas vigente sin modificar su versión ni el nombre de la hoja.");
  for (const [column, header] of INVOICE_HEADERS.entries()) {
    if (sheet[XLSX.utils.encode_cell({ r: 1, c: column })]?.v !== header || (column > 0 && !blank(sheet[XLSX.utils.encode_cell({ r: 0, c: column })]?.v))) return fileError("INVALID_HEADERS", "No modifique los encabezados de la plantilla.");
  }
  if (!["ri", "monotributista", "exento"].includes(input.issuerCondition)) return fileError("INVALID_VALUE", "La condición de IVA del emisor debe provenir de la configuración seleccionada.");
  const rows: NormalizedInvoiceRow[] = [];
  const references = new Map<string, number[]>();
  const lastRow = XLSX.utils.decode_range(sheet["!ref"] ?? "A1").e.r;
  const originalDrafts: InvoiceEditableDraft[] = [];
  const draftForRow = (r: number): InvoiceEditableDraft => {
    const value = (c: number) => sheet[XLSX.utils.encode_cell({ r, c })]?.v;
    const raw = (c: number) => value(c) === undefined ? "" : String(value(c));
    const date = (c: number) => invoiceDate(sheet[XLSX.utils.encode_cell({ r, c })], book.Workbook?.WBProps?.date1904 === true) || raw(c);
    return { row: r + 1, externalReference: raw(0), date: date(1), recipientMode: raw(2) === "Consumidor final" ? "consumer_final" : raw(2) === "Identificado" ? "identified" : raw(2), recipientName: raw(3), recipientCuit: raw(4), description: raw(5), concept: raw(6).split(" - ")[0] ?? "", quantity: raw(7), unitPrice: raw(8), total: raw(9), taxRate: raw(10), serviceFrom: date(11), serviceTo: date(12), paymentDue: date(13) };
  };
  for (let r = 2; r <= lastRow; r++) {
    if (INVOICE_HEADERS.every((_, c) => blank(sheet[XLSX.utils.encode_cell({ r, c })]?.v))) continue;
    originalDrafts.push(draftForRow(r));
  }
  const sourceRows = originalDrafts.map(draft => draft.row);
  const selection = validateInvoiceSelection(input.selection, sourceRows);
  const excluded = new Set(selection.excludedRows);
  const overrides = validateInvoiceOverrides(input.overrides, sourceRows);
  const columns = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  for (const override of overrides.rows) {
    for (const [index, field] of EDITABLE_FIELDS.entries()) {
      const value = override.fields[field];
      if (value === undefined) continue;
      const converted = field === "recipientMode" ? value === "consumer_final" ? "Consumidor final" : value === "identified" ? "Identificado" : value : field === "concept" && ["1", "2", "3"].includes(value) ? Number(value) : value;
      sheet[XLSX.utils.encode_cell({ r: override.row - 1, c: columns[index]! })] = typeof converted === "number" ? { t: "n", v: converted } : { t: "s", v: converted };
    }
  }
  const drafts = originalDrafts.map(draft => draftForRow(draft.row - 1));
  for (let r = 2; r <= lastRow; r++) {
    const cells = INVOICE_HEADERS.map((_, c) => sheet[XLSX.utils.encode_cell({ r, c })]);
    const values: unknown[] = cells.map(cell => cell?.v);
    if (values.every(blank)) continue;
    const row = r + 1;
    if (excluded.has(row)) continue;
    const start = errors.length;
    const invalid = (column: number, message: string, code: InvoiceImportErrorCode = "INVALID_VALUE") => errors.push(issue(row, column, code, message));
    const externalReference = text(values[0]);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(externalReference)) invalid(0, "Ingrese una referencia estable de 1 a 100 caracteres: letras, números, punto, guion, barra, dos puntos o guion bajo.");
    else references.set(externalReference, [...(references.get(externalReference) ?? []), row]);
    const date = invoiceDate(cells[1], book.Workbook?.WBProps?.date1904 === true);
    if (!date) invalid(1, "Ingrese una fecha válida AAAA-MM-DD o una celda de fecha de Excel.");
    const recipientMode = values[2] === "Consumidor final" ? "consumer_final" : values[2] === "Identificado" ? "identified" : null;
    if (!recipientMode) invalid(2, "Seleccione Consumidor final o Identificado.");
    const recipientName = text(values[3]).trim();
    if ((!blank(values[3]) && typeof values[3] !== "string") || recipientName.length > 200 || (recipientMode === "identified" && !recipientName)) invalid(3, "Ingrese un nombre de hasta 200 caracteres; es obligatorio para destinatarios identificados.");
    const recipientCuit = typeof values[4] === "string" || typeof values[4] === "number" ? String(values[4]).replace(/[ -]/g, "") : "";
    if (recipientMode === "identified" && (!/^\d{11}$/.test(recipientCuit) || !isValidCuit(recipientCuit))) invalid(4, "Ingrese un CUIT válido para el destinatario identificado.");
    if (recipientMode === "consumer_final" && !blank(values[4])) invalid(4, "Deje el CUIT vacío para Consumidor final o seleccione Identificado.");
    const description = text(values[5]);
    if (!description.trim() || description.length > 500) invalid(5, "Ingrese la descripción real del ítem, de hasta 500 caracteres.");
    const concept = values[6] === "1 - Productos" || values[6] === 1 ? 1 : values[6] === "2 - Servicios" || values[6] === 2 ? 2 : values[6] === "3 - Productos y servicios" || values[6] === 3 ? 3 : null;
    if (!concept) invalid(6, "Seleccione 1 - Productos, 2 - Servicios o 3 - Productos y servicios.", "UNSUPPORTED_CONCEPT");
    const serviceFrom = invoiceDate(cells[11], book.Workbook?.WBProps?.date1904 === true);
    const serviceTo = invoiceDate(cells[12], book.Workbook?.WBProps?.date1904 === true);
    const paymentDue = invoiceDate(cells[13], book.Workbook?.WBProps?.date1904 === true);
    if (concept === 2 || concept === 3) {
      if (!serviceFrom) invalid(11, "Ingrese una fecha real de inicio del servicio.");
      if (!serviceTo || (serviceFrom && serviceTo < serviceFrom)) invalid(12, "El fin del servicio debe ser una fecha real igual o posterior al inicio.");
      if (!paymentDue || (date && paymentDue < date)) invalid(13, "El vencimiento de pago debe ser una fecha real igual o posterior a la fecha fiscal.");
    } else if (concept === 1) {
      for (const column of [11, 12, 13]) if (!blank(values[column])) invalid(column, "Deje las fechas de servicio vacías para Productos.");
    }
    const parsedQuantity = quantity(values[7]);
    if (!parsedQuantity) invalid(7, "La cantidad debe ser positiva, con hasta 15 dígitos enteros y 3 decimales; vacía equivale a 1.");
    const unitPriceCentavos = amount(values[8]);
    if (unitPriceCentavos === null) invalid(8, "Ingrese un precio unitario positivo, con hasta dos decimales y sin separadores de miles.");
    const totalCentavos = amount(values[9]);
    if (totalCentavos === null) invalid(9, "Ingrese un total positivo, con hasta dos decimales y sin separadores de miles.");
    if (parsedQuantity && unitPriceCentavos !== null && totalCentavos !== null && parsedQuantity.thousandths * BigInt(unitPriceCentavos) !== BigInt(totalCentavos) * BigInt(1000)) invalid(9, "El total debe coincidir exactamente con cantidad por precio unitario, sin fracciones de centavo ni redondeos.", "TOTAL_MISMATCH");
    if (recipientMode === "consumer_final" && totalCentavos !== null && totalCentavos >= ANONYMOUS_IDENTIFICATION_THRESHOLD_CENTS) invalid(2, "Desde $10.000.000 se requiere identificar al receptor mediante CUIT.");
    const rawRate = values[10];
    const taxRate = SUPPORTED_TAX_RATES.find(rate => rawRate === rate || rawRate === String(rate)) ?? null;
    if (input.issuerCondition === "ri" ? taxRate === null : !blank(rawRate)) invalid(10, input.issuerCondition === "ri" ? "Seleccione una alícuota admitida: 10.5, 21 o 27." : "Deje la alícuota vacía para comprobantes C; no discriminan IVA.");
    if (errors.length === start && recipientMode && concept && parsedQuantity && unitPriceCentavos !== null && totalCentavos !== null) {
      rows.push({ row, externalReference, date, recipientMode, recipientName, recipientCuit, description, concept, quantity: parsedQuantity.normalized, unitPriceCentavos, totalCentavos, taxRate, ...(concept === 1 ? {} : { serviceFrom, serviceTo, paymentDue }) });
    }
  }
  const duplicateRows = new Set<number>();
  for (const occurrences of references.values()) {
    if (occurrences.length < 2) continue;
    for (const row of occurrences) {
      duplicateRows.add(row);
      errors.push(issue(row, 0, "DUPLICATE_REFERENCE", "La referencia externa está repetida en el archivo. Cada venta debe tener su propia referencia estable."));
    }
  }
  errors.sort((left, right) => (left.row ?? 0) - (right.row ?? 0) || (left.column ?? "").localeCompare(right.column ?? ""));
  return { templateVersion: INVOICE_TEMPLATE_VERSION, rows: rows.filter(row => !duplicateRows.has(row.row)), drafts, originalDrafts, selection, excludedCount: selection.excludedRows.length, errors };
}
