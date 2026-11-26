import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { readSafeWorkbook, SafeWorkbookError } from "./safe-workbook";

function fixture(mutate?: (sheet: XLSX.WorkSheet) => void): Uint8Array {
  const sheet = XLSX.utils.aoa_to_sheet([["safe"], ["value"]]);
  mutate?.(sheet);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Sheet");
  const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
  if (!(bytes instanceof Uint8Array)) throw new Error("Invalid fixture");
  return bytes;
}
const limits = { maxRows: 2, maxColumns: 1 };
function rejects(bytes: Uint8Array, code: string) {
  expect(() => readSafeWorkbook(bytes, limits)).toThrow(SafeWorkbookError);
  expect(() => readSafeWorkbook(bytes, limits)).toThrow(code);
}
describe("bounded shared workbook reader", () => {
  it("preserves cells exactly at configured row and column boundaries", () => {
    expect(readSafeWorkbook(fixture(), limits).Sheets.Sheet?.A2?.v).toBe("value");
  });
  it("enforces caller limits without expanding the historical parser policy", () => {
    rejects(fixture(sheet => { sheet["!ref"] = "A1:A3"; }), "SHEET_LIMIT");
    rejects(fixture(sheet => { sheet["!ref"] = "A1:B2"; }), "SHEET_LIMIT");
    const bytes = fixture(sheet => { sheet.A2 = { t: "n", f: "1+1" }; });
    rejects(bytes, "FORMULA");
    expect(() => readSafeWorkbook(bytes, { maxRows: 20002, maxColumns: 28 })).toThrow("FORMULA");
  });
  it("rejects forged expanded sizes before inflating any entry", () => {
    const bytes = Buffer.from(fixture());
    const central = bytes.indexOf(Buffer.from([80, 75, 1, 2]));
    bytes.writeUInt32LE(25 * 1024 * 1024 + 1, central + 24);
    rejects(bytes, "FILE_LIMIT");
  });
  it("rejects unsupported compression, local divergence, encryption and XML external links", () => {
    for (const [offset, value] of [[8, 1], [10, 99], [42, 1]]) {
      if (offset === undefined || value === undefined) throw new Error("Invalid mutation");
      const bytes = Buffer.from(fixture());
      const central = bytes.indexOf(Buffer.from([80, 75, 1, 2]));
      bytes.writeUInt16LE(value, central + offset);
      rejects(bytes, "UNSAFE_ZIP");
    }
    rejects(fixture(sheet => { sheet.A2 = { t: "s", v: "linked", l: { Target: "https://invalid.example/" } }; }), "UNSUPPORTED_FORMAT");
  });
});
