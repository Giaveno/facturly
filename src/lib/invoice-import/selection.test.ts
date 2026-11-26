import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseInvoiceWorkbook } from "./parser";
import { generateInvoiceTemplate } from "./template";

const row = ["duplicate", "2026-11-03", "Consumidor final", "", "", "Actual item", 1, 1, "10", "10", ""];
const bytes = generateInvoiceTemplate([row, [...row.slice(0, 1), "invalid", ...row.slice(2)]]);
it("normalizes and checks duplicates only on included physical rows while retaining every draft", () => {
  const result = parseInvoiceWorkbook({ bytes, issuerCondition: "exento", selection: { version: 1, excludedRows: [4] } });
  expect(result.errors).toEqual([]);
  expect(result.rows).toMatchObject([{ row: 3, externalReference: "duplicate" }]);
  expect(result.rows).toHaveLength(1);
  expect(result.drafts).toHaveLength(2);
  expect(result.originalDrafts?.[1]?.date).toBe("invalid");
  expect(result.selection).toEqual({ version: 1, excludedRows: [4] });
  expect(result.excludedCount).toBe(1);
});
it("preserves omission and overrides behavior and canonicalizes exclusion order", () => {
  const overrides = { version: 1, rows: [{ row: 4, fields: { date: "2026-11-03", description: "Correction" } }] };
  const omitted = parseInvoiceWorkbook({ bytes, issuerCondition: "exento", overrides });
  const explicit = parseInvoiceWorkbook({ bytes, issuerCondition: "exento", overrides, selection: { version: 1, excludedRows: [] } });
  expect(explicit).toEqual(omitted);
  expect(omitted.errors.map(error => error.code)).toEqual(["DUPLICATE_REFERENCE", "DUPLICATE_REFERENCE"]);
  const excluded = parseInvoiceWorkbook({ bytes, issuerCondition: "exento", overrides, selection: { version: 1, excludedRows: [4, 3] } });
  expect(excluded.selection).toEqual({ version: 1, excludedRows: [3, 4] });
  expect(excluded.drafts?.[1]?.description).toBe("Correction");
  expect(excluded.originalDrafts?.[1]?.description).toBe("Actual item");
  expect(excluded.rows).toEqual([]);
});
it("never bypasses original workbook structure or formula security for excluded rows", () => {
  for (const change of ["header", "formula"]) {
    const book = XLSX.read(bytes, { type: "array" });
    const sheet = book.Sheets.Facturas!;
    if (change === "header") sheet.A2 = { t: "s", v: "Wrong" };
    else sheet.F4 = { t: "n", f: "1+1", v: 2 };
    const unsafe: Uint8Array = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    const result = parseInvoiceWorkbook({ bytes: unsafe, issuerCondition: "exento", selection: { version: 1, excludedRows: [3, 4] } });
    expect(result.rows).toEqual([]);
    expect(result.errors).toMatchObject([{ row: null, code: change === "header" ? "INVALID_HEADERS" : "FORMULA" }]);
  }
});
