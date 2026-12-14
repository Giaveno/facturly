import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseHistoryWorkbook, reconcileHistoryDocuments } from "./parser";
import { HistoryImportError, type HistoryImportErrorCode, type HistoryParseInput, type NormalizedHistoryDocument } from "./contract";

const cuit = "20123456786";
const coverage = { from: "2026-01-01", to: "2026-12-31", coverageDeclared: true };
const headers = ["Fecha", "Tipo", "Punto de Venta", "Número Desde", "Número Hasta", "Cód. Autorización", "Tipo Doc. Receptor", "Nro. Doc. Receptor", "Denominación Receptor", "Tipo Cambio", "Moneda", ...Array.from({ length: 16 }, (_, i) => `IVA ${i}`), "Imp. Total"];
function row(number = 51, total: string | number = 314562.5): (string | number)[] {
  return ["03/11/2026", 11, 1, number, number, "00012345678901", 80, "30999999999", "Synthetic receiver", 1, "$", ...Array.from({ length: 16 }, () => ""), total];
}
function fixture(rows: (string | number)[][] = [row()], title = `Mis Comprobantes Emitidos - CUIT ${cuit}`, mutate?: (sheet: XLSX.WorkSheet) => void, compression = true, date1904 = false): Uint8Array {
  const sheet = XLSX.utils.aoa_to_sheet([[title], headers, ...rows]);
  mutate?.(sheet);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Comprobantes");
  book.Workbook = { WBProps: { date1904 } };
  const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression });
  if (!(bytes instanceof Uint8Array)) throw new Error("fixture bytes");
  return bytes;
}
function corruptSheetXml(replace: (xml: string) => string, source = fixture(undefined, undefined, undefined, false)): Uint8Array {
  const bytes = Buffer.from(source);
  let central = bytes.readUInt32LE(bytes.length - 6);
  while (bytes.readUInt32LE(central) === 0x02014b50) {
    const nameSize = bytes.readUInt16LE(central + 28);
    const name = bytes.subarray(central + 46, central + 46 + nameSize).toString();
    if (name === "xl/worksheets/sheet1.xml") {
      const local = bytes.readUInt32LE(central + 42);
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const length = bytes.readUInt32LE(central + 24);
      const changed = Buffer.from(replace(bytes.subarray(start, start + length).toString()));
      if (changed.length !== length) throw new Error("fixture mutation must preserve length");
      changed.copy(bytes, start);
      let crc = -1;
      for (const byte of changed) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      bytes.writeUInt32LE((crc ^ -1) >>> 0, central + 16);
      bytes.writeUInt32LE((crc ^ -1) >>> 0, local + 14);
      return bytes;
    }
    central += 46 + nameSize + bytes.readUInt16LE(central + 30) + bytes.readUInt16LE(central + 32);
  }
  throw new Error("fixture sheet missing");
}
function withDirectories(names = ["_rels/", "xl/", "xl/_rels/", "xl/worksheets/"], payload = Buffer.alloc(0)): Uint8Array {
  const source = Buffer.from(fixture());
  const centralStart = source.readUInt32LE(source.length - 6);
  const count = source.readUInt16LE(source.length - 12);
  const locals: Buffer[] = [];
  const entries: Buffer[] = [];
  let offset = centralStart;
  let crc = -1;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  for (const name of names) {
    const encoded = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE((crc ^ -1) >>> 0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(payload.length, 22);
    local.writeUInt16LE(encoded.length, 26);
    locals.push(local, encoded, payload);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE((crc ^ -1) >>> 0, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(payload.length, 24);
    central.writeUInt16LE(encoded.length, 28);
    central.writeUInt32LE(offset, 42);
    entries.push(central, encoded);
    offset += local.length + encoded.length + payload.length;
  }
  const end = Buffer.from(source.subarray(source.length - 22));
  const extra = Buffer.concat(entries);
  end.writeUInt16LE(count + names.length, 8);
  end.writeUInt16LE(count + names.length, 10);
  end.writeUInt32LE(source.length - 22 - centralStart + extra.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([source.subarray(0, centralStart), ...locals, source.subarray(centralStart, source.length - 22), extra, end]);
}
function input(bytes = fixture()): HistoryParseInput { return { bytes, clientCuit: cuit, coverage }; }
function rejects(bytes: Uint8Array, code: HistoryImportErrorCode) {
  try { parseHistoryWorkbook(input(bytes)); throw new Error("Expected rejection"); }
  catch (error) { expect(error).toBeInstanceOf(HistoryImportError); expect(error).toMatchObject({ code }); }
}

describe("ARCA emitted history pure parser", () => {
  it("accepts the empty ZIP directory entries emitted by ARCA without changing parsed evidence", () => {
    const original = parseHistoryWorkbook(input());
    const actual = parseHistoryWorkbook(input(withDirectories()));
    expect(actual).toEqual({ ...original, fileHash: actual.fileHash });
    expect(actual.fileHash).not.toBe(original.fileHash);
  });
  it("rejects directory traversal, unknown directories and directories carrying payloads", () => {
    rejects(withDirectories(["../"]), "UNSUPPORTED_FORMAT");
    rejects(withDirectories(["xl/externalLinks/"]), "UNSUPPORTED_FORMAT");
    rejects(withDirectories(["xl/"], Buffer.from("hidden content")), "UNSUPPORTED_FORMAT");
  });
  it("normalizes nine invoices, reconciles existing evidence and repeats deterministically without receiver PII", () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(51 + i));
    const last = row(1, 30000); last[2] = 2; rows.push(last);
    const request = input(fixture(rows));
    const parsed = parseHistoryWorkbook(request);
    expect(parseHistoryWorkbook(request)).toEqual(parsed);
    expect(parsed.fileHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.issuerCuit).toBe(cuit);
    expect(parsed.coverage).toEqual(coverage);
    expect(parsed.documents).toHaveLength(9);
    expect(parsed.monthTotals).toEqual([{ month: "2026-11", currency: "PES", documentCount: 9, totalCentavos: 254650000 }]);
    expect(parsed.documents[0]).toEqual({ fiscalKey: `produccion:${cuit}:1:11:51`, environment: "produccion", issuerCuit: cuit, pointOfSale: 1, documentType: 11, documentNumber: 51, date: "2026-11-03", currency: "PES", totalCentavos: 31456250, signedTotalCentavos: 31456250, exchangeRate: "1", authorizationCode: "00012345678901" });
    const existing = parsed.documents.slice(8);
    const preview = reconcileHistoryDocuments(parsed.documents, existing);
    expect(preview.map(r => r.status)).toEqual([...Array.from({ length: 8 }, () => "new"), "matched"]);
    expect(existing[0]?.totalCentavos).toBe(3000000);
    const changed = existing.map(d => ({ ...d, totalCentavos: 1 }));
    expect(reconcileHistoryDocuments(parsed.documents, changed)[8]?.status).toBe("conflict");
    expect(JSON.stringify(parsed)).not.toContain("Synthetic receiver");
    expect(JSON.stringify(parsed)).not.toContain("30999999999");
  });
  it("preserves empty declared coverage rather than inventing documents", () => {
    expect(parseHistoryWorkbook(input(fixture([]))).documents).toEqual([]);
    expect(parseHistoryWorkbook(input(fixture([]))).monthTotals).toEqual([]);
  });
  it.each([1, 2, 3, 6, 7, 8, 11, 12, 13])("accepts supported type %s with credit signs", type => {
    const values = row(1, 0.29); values[1] = type;
    const result = parseHistoryWorkbook(input(fixture([values])));
    const signed = [3, 8, 13].includes(type) ? -29 : 29;
    expect(result.documents[0]?.signedTotalCentavos).toBe(signed);
    expect(result.monthTotals[0]?.totalCentavos).toBe(signed);
  });
  it("keeps foreign currency separate, accepts numeric authorization safely and typed date serials", () => {
    const values = row(); values[10] = "DOL"; values[9] = "1234.567890"; values[5] = 12345678901234;
    const parsed = parseHistoryWorkbook(input(fixture([row(), values.map((v, i) => i === 3 || i === 4 ? 52 : v)], undefined, sheet => { sheet.A4 = { t: "n", v: 46329, z: "dd/mm/yyyy" }; })));
    expect(parsed.documents[1]).toMatchObject({ currency: "DOL", exchangeRate: "1234.56789", authorizationCode: "12345678901234", date: "2026-11-03" });
    expect(parsed.monthTotals).toHaveLength(2);
  });
  it.each<[number, string | number, HistoryImportErrorCode]>([
    [0, "31/02/2026", "INVALID_DATE"], [0, "2026-11-03", "INVALID_DATE"], [0, "01/01/2027", "DATE_OUT_OF_RANGE"],
    [1, 99, "UNSUPPORTED_TYPE"], [2, 0, "INVALID_NUMBER"], [3, 1.1, "INVALID_NUMBER"], [4, 52, "NUMBER_RANGE"],
    [5, 9007199254740992, "INVALID_NUMBER"], [10, "EUR", "UNSUPPORTED_CURRENCY"], [9, -1, "INVALID_RATE"],
    [9, "1e3", "INVALID_RATE"], [27, -1, "INVALID_AMOUNT"], [27, 1.001, "INVALID_AMOUNT"], [27, "1.234,56", "INVALID_AMOUNT"],
    [27, 9007199254740991, "INVALID_AMOUNT"]
  ])("rejects malformed column %s value %s", (column, value, code) => {
    const values = row(); values[column] = value;
    rejects(fixture([values]), code);
  });
  it("rejects absent or impossible declarations and malformed CUIT", () => {
    for (const declared of [{ ...coverage, coverageDeclared: false }, { ...coverage, from: "2026-02-30" }, { ...coverage, from: "2027-01-01" }]) {
      expect(() => parseHistoryWorkbook({ ...input(), coverage: declared })).toThrow("INVALID_COVERAGE");
    }
    expect(() => parseHistoryWorkbook({ ...input(), clientCuit: "11111111111" })).toThrow("INVALID_CUIT");
  });
  it("rejects wrong issuer, received workbook, wrong headers, formulas anywhere and ambiguous numeric dates", () => {
    rejects(fixture([row()], "Mis Comprobantes Emitidos - CUIT 30712345671"), "ISSUER_MISMATCH");
    rejects(fixture([row()], `Mis Comprobantes Recibidos - CUIT ${cuit}`), "UNSUPPORTED_FORMAT");
    rejects(fixture([row()], undefined, sheet => { sheet.A2 = { t: "s", v: "Wrong" }; }), "INVALID_HEADERS");
    rejects(fixture([row()], undefined, sheet => { sheet.M3 = { t: "n", v: 1, f: "1+1" }; }), "FORMULA");
    rejects(fixture([row()], undefined, sheet => { sheet.A3 = { t: "n", v: 46329 }; }), "INVALID_DATE");
  });
  it.each(["I3", "M3"])("rejects uncached formula in %s before SheetJS discards it", address => {
    rejects(fixture([row()], undefined, sheet => { sheet[address] = { t: "n", f: 'WEBSERVICE("https://invalid.example/")' }; }), "FORMULA");
  });
  it.each([
    '<f>1+1</f>',
    '<x:f xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">1+1</x:f>',
    '<x:f xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" t="shared" si="0"/>'
  ])("rejects raw formula element %s", formula => {
    const bytes = fixture([row()], undefined, sheet => { sheet.I3 = { t: "s", v: "placeholder".repeat(30) }; }, false);
    rejects(corruptSheetXml(xml => xml.replace(/<c\b[^>]*\br="I3"[^>]*>[\s\S]*?<\/c>/, cell => `<c r="I3">${formula}</c>`.padEnd(cell.length)), bytes), "FORMULA");
  });
  it("does not mistake literal formula text, escaped tags, comments or CDATA for formula elements", () => {
    const literals = ['WEBSERVICE("https://invalid.example/")', '<f>1+1</f>', '<x:f xmlns:x="urn:test"/>'];
    for (const literal of literals) {
      const parsed = parseHistoryWorkbook(input(fixture([row()], undefined, sheet => { sheet.I3 = { t: "s", v: literal }; })));
      expect(parsed.documents[0]?.totalCentavos).toBe(31456250);
    }
    const bytes = fixture([row()], undefined, sheet => { sheet.I3 = { t: "s", v: "placeholder".repeat(30) }; }, false);
    const raw = '<c r="I3" t="inlineStr"><is><t><![CDATA[<f>not a formula</f>]]></t></is></c><!-- <f>not a node</f> -->';
    expect(parseHistoryWorkbook(input(corruptSheetXml(xml => xml.replace(/<c\b[^>]*\br="I3"[^>]*>[\s\S]*?<\/c>/, cell => raw.padEnd(cell.length)), bytes))).documents).toHaveLength(1);
  });
  it("preserves numeric dates with the 1904 date system at inclusive coverage boundaries", () => {
    const bytes = fixture([row()], undefined, sheet => { sheet.A3 = { t: "n", v: 46329 - 1462, z: "dd/mm/yyyy" }; }, true, true);
    const parsed = parseHistoryWorkbook({ ...input(bytes), coverage: { from: "2026-11-03", to: "2026-11-03", coverageDeclared: true } });
    expect(parsed.documents[0]?.date).toBe("2026-11-03");
    expect(parsed.monthTotals).toEqual([{ month: "2026-11", currency: "PES", documentCount: 1, totalCentavos: 31456250 }]);
  });
  it("rejects duplicate and conflicting fiscal identities instead of silently dropping rows", () => {
    rejects(fixture([row(), row()]), "DUPLICATE_IDENTITY");
    rejects(fixture([row(), row(51, 1)]), "CONFLICTING_IDENTITY");
  });
  it("rejects truncated/non ZIP, oversized compressed input and excessive sheet dimensions", () => {
    rejects(new Uint8Array([80, 75, 3, 4]), "UNSAFE_ZIP");
    rejects(new Uint8Array(5 * 1024 * 1024 + 1), "FILE_LIMIT");
    rejects(fixture([row()], undefined, sheet => { sheet["!ref"] = "A1:AB20003"; }), "SHEET_LIMIT");
  });
  it("rejects central directory size lies before parsing", () => {
    const bytes = Buffer.from(fixture());
    const central = bytes.indexOf(Buffer.from([80, 75, 1, 2]));
    bytes.writeUInt32LE(26 * 1024 * 1024, central + 24);
    rejects(bytes, "FILE_LIMIT");
  });
  it("rejects ZIP encryption, unsupported compression, path traversal, local metadata divergence and corrupt payloads", () => {
    for (const offset of [8, 10]) {
      const bytes = Buffer.from(fixture());
      const central = bytes.indexOf(Buffer.from([80, 75, 1, 2]));
      bytes.writeUInt16LE(offset === 8 ? 1 : 99, central + offset);
      rejects(bytes, "UNSAFE_ZIP");
    }
    const traversal = Buffer.from(fixture());
    const central = traversal.indexOf(Buffer.from([80, 75, 1, 2]));
    traversal.fill(46, central + 46, central + 48);
    rejects(traversal, "UNSUPPORTED_FORMAT");
    const divergent = Buffer.from(fixture()); divergent.writeUInt32LE(1, 22);
    rejects(divergent, "UNSAFE_ZIP");
    const corrupt = Buffer.from(fixture());
    const start = 30 + corrupt.readUInt16LE(26) + corrupt.readUInt16LE(28);
    corrupt[start] = (corrupt[start] ?? 0) ^ 255;
    rejects(corrupt, "UNSAFE_ZIP");
    const underreported = Buffer.from(fixture());
    const entry = underreported.indexOf(Buffer.from([80, 75, 1, 2]));
    underreported.writeUInt32LE(1, entry + 24); underreported.writeUInt32LE(1, 22);
    rejects(underreported, "UNSAFE_ZIP");
  });
  it("rejects out-of-bounds cells and external-link package parts", () => {
    rejects(fixture([row()], undefined, sheet => { sheet.AC3 = { t: "n", v: 1 }; sheet["!ref"] = "A1:AC3"; }), "SHEET_LIMIT");
    rejects(fixture([row()], undefined, sheet => { sheet.A3 = { t: "s", v: "03/11/2026", l: { Target: "https://invalid.example/" } }; }), "UNSUPPORTED_FORMAT");
  });
  it("rejects malformed OOXML even when the permissive XLSX reader could recover cells", () => {
    rejects(corruptSheetXml(xml => xml.replace("</worksheet>", "</worksheeX>")), "UNSUPPORTED_FORMAT");
  });
  it("rejects overflowing monthly sums", () => {
    rejects(fixture([row(1, "90071992547409.90"), row(2, "0.02")]), "TOTAL_OVERFLOW");
  });
  it("supports exact ARCA type labels without guessing unknown labels", () => {
    const values = row(); values[1] = "11 - Factura C";
    expect(parseHistoryWorkbook(input(fixture([values]))).documents[0]?.documentType).toBe(11);
    values[1] = "11 - Factura A";
    rejects(fixture([values]), "UNSUPPORTED_TYPE");
  });
  it("rejects numeric amounts beyond unambiguous Excel cent precision but permits exact decimal strings", () => {
    rejects(fixture([row(1, 90071992547409.9)]), "INVALID_AMOUNT");
    expect(parseHistoryWorkbook(input(fixture([row(1, "90071992547409.91")]))).documents[0]?.totalCentavos).toBe(9007199254740991);
  });
  it("accepts inclusive interval boundaries and distinguishes date, currency and rate conflicts", () => {
    const first = row(1, 1); first[0] = "01/01/2026";
    const last = row(2, 1); last[0] = "31/12/2026";
    const parsed = parseHistoryWorkbook(input(fixture([first, last])));
    expect(parsed.monthTotals).toEqual([
      { month: "2026-01", currency: "PES", documentCount: 1, totalCentavos: 100 },
      { month: "2026-12", currency: "PES", documentCount: 1, totalCentavos: 100 }
    ]);
    const variants: Partial<NormalizedHistoryDocument>[] = [{ date: "2026-02-01" }, { currency: "DOL" }, { exchangeRate: "2" }];
    for (const differences of variants) {
      const known = parsed.documents.map(d => ({ ...d, ...differences }));
      expect(reconcileHistoryDocuments(parsed.documents, known).map(r => r.status)).toEqual(["conflict", "conflict"]);
    }
  });
});
