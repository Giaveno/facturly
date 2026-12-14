import { EDITABLE_FIELDS, INVOICE_EDIT_VERSION, MAX_INVOICE_ROWS, MAX_OVERRIDE_BYTES, type InvoiceOverrides } from "./contract";

export class InvoiceOverrideError extends Error {
  readonly status = 400;
  constructor() { super("Correcciones inválidas. Use filas físicas únicas y campos editables de la vista previa vigente."); }
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function validateInvoiceOverrides(value: unknown, sourceRows: number[]): InvoiceOverrides {
  if (value === undefined) return { version: INVOICE_EDIT_VERSION, rows: [] };
  if (!record(value) || Object.keys(value).some(key => !["version", "rows"].includes(key)) || value.version !== INVOICE_EDIT_VERSION || !Array.isArray(value.rows) || value.rows.length > MAX_INVOICE_ROWS || Buffer.byteLength(JSON.stringify(value)) > MAX_OVERRIDE_BYTES) throw new InvoiceOverrideError();
  const seen = new Set<number>();
  const rows: InvoiceOverrides["rows"] = [];
  for (const entry of value.rows) {
    if (!record(entry) || Object.keys(entry).some(key => !["row", "fields"].includes(key)) || typeof entry.row !== "number" || !Number.isSafeInteger(entry.row) || !sourceRows.includes(entry.row) || seen.has(entry.row) || !record(entry.fields)) throw new InvoiceOverrideError();
    seen.add(entry.row);
    const fields: InvoiceOverrides["rows"][number]["fields"] = {};
    for (const key of Object.keys(entry.fields)) if (!EDITABLE_FIELDS.some(field => field === key)) throw new InvoiceOverrideError();
    for (const field of EDITABLE_FIELDS) {
      const content = entry.fields[field];
      if (content === undefined) continue;
      if (typeof content !== "string" || content.length > (field === "description" ? 500 : field === "recipientName" ? 200 : 100)) throw new InvoiceOverrideError();
      fields[field] = content;
    }
    rows.push({ row: entry.row, fields });
  }
  return { version: INVOICE_EDIT_VERSION, rows: rows.sort((a, b) => a.row - b.row) };
}
