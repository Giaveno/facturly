import { INVOICE_SELECTION_VERSION, MAX_INVOICE_ROWS, MAX_SELECTION_BYTES, type InvoiceSelection } from "./contract";

export class InvoiceSelectionError extends Error {
  readonly status = 400;
  constructor() { super("Selección inválida. Use filas físicas únicas de la vista previa vigente."); }
}
export function validateInvoiceSelection(value: unknown, sourceRows: number[]): InvoiceSelection {
  if (value === undefined) return { version: INVOICE_SELECTION_VERSION, excludedRows: [] };
  if (value === null || typeof value !== "object" || Array.isArray(value) || !("version" in value) || !("excludedRows" in value) || Object.keys(value).some(key => !["version", "excludedRows"].includes(key)) || value.version !== INVOICE_SELECTION_VERSION || !Array.isArray(value.excludedRows) || value.excludedRows.length > MAX_INVOICE_ROWS || Buffer.byteLength(JSON.stringify(value)) > MAX_SELECTION_BYTES) throw new InvoiceSelectionError();
  const seen = new Set<number>();
  for (const row of value.excludedRows) {
    if (typeof row !== "number" || !Number.isSafeInteger(row) || !sourceRows.includes(row) || seen.has(row)) throw new InvoiceSelectionError();
    seen.add(row);
  }
  return { version: INVOICE_SELECTION_VERSION, excludedRows: [...seen].sort((a, b) => a - b) };
}
