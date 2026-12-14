import type { EditableInvoiceField, InvoiceEditableDraft, InvoiceOverrides, InvoiceSelection } from "@/lib/invoice-import/contract";
import { calculateInvoiceTotal } from "@/lib/invoice-import/amounts";

export function excludeRow(selection: InvoiceSelection, row: number): InvoiceSelection {
  return { version: 1, excludedRows: [...new Set([...selection.excludedRows, row])].sort((left, right) => left - right) };
}
export function includedDrafts(drafts: InvoiceEditableDraft[], selection: InvoiceSelection) {
  return drafts.filter(draft => !selection.excludedRows.includes(draft.row));
}
export function editableDrafts(drafts: InvoiceEditableDraft[], overrides: InvoiceOverrides) {
  return drafts.map(draft => ({ ...draft, ...overrides.rows.find(edit => edit.row === draft.row)?.fields }));
}
export function updateOverrides(overrides: InvoiceOverrides, draft: InvoiceEditableDraft, field: EditableInvoiceField, value: string): InvoiceOverrides {
  const existing = overrides.rows.find(edit => edit.row === draft.row);
  const fields = { ...existing?.fields, [field]: value };
  if (field === "quantity" || field === "unitPrice") {
    const total = calculateInvoiceTotal(fields.quantity ?? draft.quantity, fields.unitPrice ?? draft.unitPrice);
    if (total !== null) fields.total = total;
  }
  const rows = overrides.rows.filter(edit => edit.row !== draft.row);
  rows.push({ row: draft.row, fields });
  return { version: 1, rows: rows.sort((left, right) => left.row - right.row) };
}
