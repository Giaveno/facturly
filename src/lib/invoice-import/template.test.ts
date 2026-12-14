import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import { generateInvoiceTemplate } from "./template";
import { INVOICE_HEADERS, INVOICE_TEMPLATE_VERSION } from "./contract";

it("generates a downloadable XLSX with a version, exact Spanish headers and no fabricated sales or formulas", () => {
  const bytes = generateInvoiceTemplate();
  expect(bytes).toBeInstanceOf(Uint8Array);
  const book = XLSX.read(bytes, { type: "array", cellFormula: true });
  expect(book.SheetNames).toEqual(["Facturas"]);
  const sheet = book.Sheets.Facturas;
  if (!sheet) throw new Error("Missing template sheet");
  expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toEqual([[INVOICE_TEMPLATE_VERSION], INVOICE_HEADERS]);
  expect(Object.values(sheet).some(value => value && typeof value === "object" && "f" in value)).toBe(false);
});
