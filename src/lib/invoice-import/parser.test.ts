import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseInvoiceWorkbook } from "./parser";
import { generateInvoiceTemplate } from "./template";
import { INVOICE_HEADERS, INVOICE_TEMPLATE_VERSION, MAX_INVOICE_ROWS } from "./contract";

type Value = string | number;
function row(reference = "sale-001"): Value[] {
  return [reference, "2026-11-03", "Consumidor final", "", "", "Actual product description", "1 - Productos", "", "0.29", "0.29", ""];
}
function fixture(rows: Value[][], mutate?: (sheet: XLSX.WorkSheet, book: XLSX.WorkBook) => void): Uint8Array {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[INVOICE_TEMPLATE_VERSION], INVOICE_HEADERS, ...rows]);
  XLSX.utils.book_append_sheet(book, sheet, "Facturas");
  mutate?.(sheet, book);
  const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
  if (!(bytes instanceof Uint8Array)) throw new Error("Invalid fixture");
  return bytes;
}
function parse(bytes: Uint8Array) { return parseInvoiceWorkbook({ bytes, issuerCondition: "monotributista" }); }

describe("invoice workbook public parser", () => {
  it("roundtrips thirty invoices through the downloadable template without amount-based deduplication", () => {
    const book = XLSX.read(generateInvoiceTemplate(), { type: "array" });
    const sheet = book.Sheets.Facturas;
    if (!sheet) throw new Error("Missing sheet");
    XLSX.utils.sheet_add_aoa(sheet, Array.from({ length: 30 }, (_, i) => row(`sale-${i}`)), { origin: "A3" });
    const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
    if (!(bytes instanceof Uint8Array)) throw new Error("Invalid fixture");
    const parsed = parse(bytes);
    expect(parsed.errors).toEqual([]);
    expect(parsed.templateVersion).toBe(INVOICE_TEMPLATE_VERSION);
    expect(parsed.rows).toHaveLength(30);
    expect(parsed.rows[0]).toEqual({ row: 3, externalReference: "sale-0", date: "2026-11-03", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Actual product description", concept: 1, quantity: "1", unitPriceCentavos: 29, totalCentavos: 29, taxRate: null });
    expect(parse(bytes)).toEqual(parsed);
  });
  it("aggregates all row and column failures while keeping valid rows for preview", () => {
    const bad = row("bad"); bad[1] = "2026-02-30"; bad[5] = ""; bad[7] = 0; bad[8] = -1;
    const other = row("other"); other[2] = "Identificado"; other[3] = ""; other[4] = "11111111111";
    const parsed = parse(fixture([bad, other, row()]));
    expect(parsed.rows.map(value => value.externalReference)).toEqual(["sale-001"]);
    expect(parsed.errors.map(issue => [issue.row, issue.column])).toEqual([[3, "B"], [3, "F"], [3, "H"], [3, "I"], [4, "D"], [4, "E"]]);
    expect(parsed.errors.every(issue => issue.header && issue.message)).toBe(true);
  });
  it("flags both occurrences of repeated references and preserves distinct references with equal totals", () => {
    const parsed = parse(fixture([row(), row(), row("different")]));
    expect(parsed.errors.map(issue => [issue.row, issue.column, issue.code])).toEqual([[3, "A", "DUPLICATE_REFERENCE"], [4, "A", "DUPLICATE_REFERENCE"]]);
    expect(parsed.rows.map(value => value.externalReference)).toEqual(["different"]);
  });
  it("normalizes identified recipients without replacing the description", () => {
    const values = row(); values[2] = "Identificado"; values[3] = "  Synthetic name  "; values[4] = "20-12345678-6"; values[5] = "  Item with spaces  ";
    expect(parse(fixture([values])).rows[0]).toMatchObject({ recipientMode: "identified", recipientName: "Synthetic name", recipientCuit: "20123456786", description: "  Item with spaces  " });
  });
  it.each<[number, Value]>([
    [0, ""], [0, "x".repeat(101)], [1, "03/11/2026"], [2, ""], [2, "unknown"], [3, "x".repeat(201)], [4, "20123456786"],
    [5, "x".repeat(501)], [6, ""], [6, "unknown"], [7, "1e3"], [7, "0.0001"], [7, -1], [8, "1.234,56"], [8, 0], [8, 1.001], [8, 10000000000000], [8, "90071992547409.92"], [9, "1.001"], [10, 0], [10, 21],
  ])("rejects malformed or contradictory value in column %s: %s", (column, value) => {
    const values = row(); values[column] = value;
    const result = parse(fixture([values]));
    expect(result.rows).toEqual([]);
    expect(result.errors).toContainEqual(expect.objectContaining({ row: 3, column: XLSX.utils.encode_col(column) }));
  });
  it.each(["2 - Servicios", "3 - Productos y servicios", 2, 3])("requires and preserves service dates for concept %s", concept => {
    const values = row(); values[6] = concept;
    expect(parse(fixture([values])).errors.map(issue => issue.column)).toEqual(["L", "M", "N"]);
    values.push("2026-11-01", "2026-11-03", "2026-11-10");
    expect(parse(fixture([values])).rows[0]).toMatchObject({ serviceFrom: "2026-11-01", serviceTo: "2026-11-03", paymentDue: "2026-11-10" });
  });
  it("uses exact fractional quantity multiplication and rejects fractional cent totals, mismatch and overflow", () => {
    const exact = row("exact"); exact[7] = "1.250"; exact[8] = "0.80"; exact[9] = "1.00";
    expect(parse(fixture([exact])).rows[0]).toMatchObject({ quantity: "1.25", unitPriceCentavos: 80, totalCentavos: 100 });
    for (const [quantity, price, total] of [["0.5", "0.01", "0.01"], ["2", "0.29", "0.57"], ["999999999999999", "9999999999999", "1"]]) {
      const values = row(); values[7] = quantity ?? ""; values[8] = price ?? ""; values[9] = total ?? "";
      expect(parse(fixture([values])).errors).toContainEqual(expect.objectContaining({ column: "J", code: "TOTAL_MISMATCH" }));
    }
  });
  it("requires supported explicit fiscal rates for RI and preserves existing supported rates", () => {
    for (const rate of [10.5, 21, 27]) {
      const values = row(); values[10] = rate;
      const parsed = parseInvoiceWorkbook({ bytes: fixture([values]), issuerCondition: "ri" });
      expect(parsed.errors).toEqual([]);
      expect(parsed.rows[0]?.taxRate).toBe(rate);
    }
    for (const rate of ["", 0, 5, "10,5%", "unknown"]) {
      const values = row(); values[10] = rate;
      expect(parseInvoiceWorkbook({ bytes: fixture([values]), issuerCondition: "ri" }).rows).toEqual([]);
    }
  });
  it("enforces the existing anonymous identification threshold", () => {
    const values = row(); values[8] = "10000000"; values[9] = "10000000";
    expect(parse(fixture([values])).errors).toContainEqual(expect.objectContaining({ column: "C" }));
    values[8] = "9999999.99"; values[9] = "9999999.99";
    expect(parse(fixture([values])).errors).toEqual([]);
  });
  it("preserves typed Excel dates in both date systems and rejects ambiguous or fictitious dates", () => {
    for (const date1904 of [false, true]) {
      const bytes = fixture([row()], (sheet, book) => {
        book.Workbook = { WBProps: { date1904 } };
        sheet.B3 = { t: "n", v: date1904 ? 44867 : 46329, z: "dd/mm/yyyy" };
      });
      expect(parse(bytes).errors).toEqual([]);
      expect(parse(bytes).rows[0]?.date).toBe("2026-11-03");
    }
    const invalidCells: XLSX.CellObject[] = [{ t: "n", v: 46329 }, { t: "n", v: 60, z: "dd/mm/yyyy" }, { t: "n", v: 46329.5, z: "dd/mm/yyyy" }];
    for (const cell of invalidCells) {
      const parsed = parse(fixture([row()], sheet => { sheet.B3 = cell; }));
      expect(parsed.rows).toEqual([]);
      expect(parsed.errors).toContainEqual(expect.objectContaining({ row: 3, column: "B" }));
    }
  });
  it("accepts the inclusive row limit and a selected exempt issuer without inventing fiscal values", () => {
    const bytes = fixture(Array.from({ length: MAX_INVOICE_ROWS }, (_, index) => row(`limit-${index}`)));
    const parsed = parseInvoiceWorkbook({ bytes, issuerCondition: "exento" });
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(MAX_INVOICE_ROWS);
    expect(parsed.rows.at(-1)).toMatchObject({ row: MAX_INVOICE_ROWS + 2, taxRate: null, concept: 1 });
  });
  it("accepts sparse blank rows and empty templates without inventing invoices", () => {
    expect(parse(generateInvoiceTemplate())).toEqual({ templateVersion: INVOICE_TEMPLATE_VERSION, rows: [], drafts: [], originalDrafts: [], selection: { version: 1, excludedRows: [] }, excludedCount: 0, errors: [] });
    expect(parse(fixture([[], row(), []])).rows[0]?.row).toBe(4);
  });
  it("rejects unknown versions, headers, extra sheets and excessive dimensions as file errors", () => {
    for (const mutate of [
      (sheet: XLSX.WorkSheet) => { sheet.A1 = { t: "s", v: "unknown" }; },
      (sheet: XLSX.WorkSheet) => { sheet.A2 = { t: "s", v: "Unknown" }; },
      (_sheet: XLSX.WorkSheet, book: XLSX.WorkBook) => { XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["extra"]]), "Extra"); },
      (sheet: XLSX.WorkSheet) => { sheet["!ref"] = `A1:K${MAX_INVOICE_ROWS + 3}`; },
      (sheet: XLSX.WorkSheet) => { sheet["!ref"] = "A1:O3"; },
    ]) {
      const parsed = parse(fixture([row()], mutate));
      expect(parsed.rows).toEqual([]);
      expect(parsed.errors).toHaveLength(1);
      expect(parsed.errors[0]?.row).toBeNull();
    }
  });
  it("rejects cached and uncached formulas, external links, oversized and corrupt ZIPs before row parsing", () => {
    const sources = [
      fixture([row()], sheet => { sheet.F3 = { t: "n", f: "1+1", v: 2 }; }),
      fixture([row()], sheet => { sheet.F3 = { t: "n", f: "1+1" }; }),
      fixture([row()], sheet => { sheet.F3 = { t: "s", v: "description", l: { Target: "https://invalid.example/" } }; }),
      new Uint8Array(5 * 1024 * 1024 + 1), new Uint8Array([80, 75, 3, 4]),
    ];
    expect(sources.map(bytes => parse(bytes).errors[0]?.code)).toEqual(["FORMULA", "FORMULA", "UNSUPPORTED_FORMAT", "FILE_LIMIT", "UNSAFE_ZIP"]);
    expect(sources.every(bytes => parse(bytes).rows.length === 0)).toBe(true);
  });
});
