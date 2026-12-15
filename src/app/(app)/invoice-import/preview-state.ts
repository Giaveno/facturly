import type { EditableInvoiceField, InvoiceEditableDraft, InvoiceOverrides, InvoiceSelection } from "@/lib/invoice-import/contract";
import { calculateInvoiceTotal } from "@/lib/invoice-import/amounts";

export function previewTotals(rows: readonly { disposition: "new" | "matched" | "conflict"; totalCentavos: number }[]) {
  let newCount = 0, newAmount = 0, registeredAmount = 0;
  for (const row of rows) {
    if (row.disposition === "conflict") return null;
    if (row.disposition === "matched") registeredAmount += row.totalCentavos;
    else {
      newCount++;
      newAmount += row.totalCentavos;
    }
  }
  const total = newAmount + registeredAmount;
  return Number.isSafeInteger(total) ? { newCount, newAmount, registeredAmount, total } : null;
}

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
