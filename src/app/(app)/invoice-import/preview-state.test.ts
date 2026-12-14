import { expect, it } from "vitest";
import { editableDrafts, updateOverrides, excludeRow, includedDrafts } from "./preview-state";
import type { InvoiceEditableDraft, InvoiceOverrides } from "@/lib/invoice-import/contract";
const draft: InvoiceEditableDraft = { row: 3, externalReference: "synthetic", date: "invalid", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "", concept: "1", quantity: "", unitPrice: "1.00", total: "wrong", taxRate: "", serviceFrom: "", serviceTo: "", paymentDue: "" };
it("keeps semantically invalid physical source drafts editable and preserves all rows", () => {
  expect(editableDrafts([draft], { version: 1, rows: [] })).toEqual([draft]);
  const overrides = updateOverrides({ version: 1, rows: [] }, draft, "total", "1.00");
  expect(editableDrafts([draft], overrides)).toEqual([{ ...draft, total: "1.00" }]);
  expect(overrides).toEqual({ version: 1, rows: [{ row: 3, fields: { total: "1.00" } }] });
});
it("excludes physical rows canonically without losing invalid drafts or corrections", () => {
  const source = [draft, { ...draft, row: 9 }, { ...draft, row: 4 }];
  const prior = { version: 1, excludedRows: [9] } satisfies import("@/lib/invoice-import/contract").InvoiceSelection;
  const selection = excludeRow(prior, 3);
  expect(excludeRow(selection, 3)).toEqual({ version: 1, excludedRows: [3, 9] });
  expect(includedDrafts(source, selection)).toEqual([source[2]]);
  expect(source).toEqual([draft, { ...draft, row: 9 }, { ...draft, row: 4 }]);
  expect(includedDrafts(source, excludeRow(selection, 4))).toEqual([]);
});
it("derives the exact next snapshot for automatic revalidation without mutating the prior selection or corrections", () => {
  const source = [1250, 2500, 3750].map((amount, index) => ({ ...draft, row: index + 3, total: `${amount}.00` }));
  const prior = { version: 1, excludedRows: [] } satisfies import("@/lib/invoice-import/contract").InvoiceSelection;
  const overrides = updateOverrides({ version: 1, rows: [] }, source[0]!, "description", "Corregido");
  const next = excludeRow(prior, 4);
  const included = includedDrafts(editableDrafts(source, overrides), next);
  expect(included.map(row => row.row)).toEqual([3, 5]);
  expect(included.reduce((sum, row) => sum + Number(row.total), 0)).toBe(5000);
  expect(included[0]?.description).toBe("Corregido");
  expect(prior.excludedRows).toEqual([]);
  expect(overrides).toEqual({ version: 1, rows: [{ row: 3, fields: { description: "Corregido" } }] });
  expect(includedDrafts(source, excludeRow(excludeRow(next, 3), 5))).toEqual([]);
});
it("retains other corrections and sends explicit blank quantity and decimal pesos", () => {
  const prior: InvoiceOverrides = { version: 1, rows: [{ row: 3, fields: { unitPrice: "12.34", description: "Corrected" } }] };
  expect(updateOverrides(prior, draft, "quantity", "")).toEqual({ version: 1, rows: [{ row: 3, fields: { unitPrice: "12.34", description: "Corrected", quantity: "" } }] });
});
