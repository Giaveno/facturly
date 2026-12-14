import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";
import { XMLParser, XMLValidator } from "fast-xml-parser";

export type SafeWorkbookErrorCode = "UNSAFE_ZIP" | "FILE_LIMIT" | "SHEET_LIMIT" | "UNSUPPORTED_FORMAT" | "FORMULA";
export class SafeWorkbookError extends Error {
  constructor(readonly code: SafeWorkbookErrorCode) { super(code); this.name = "SafeWorkbookError"; }
}
export interface WorkbookLimits { maxRows: number; maxColumns: number }
const maxCompressed = 5 * 1024 * 1024;
const maxExpanded = 25 * 1024 * 1024;
function fail(code: SafeWorkbookErrorCode): never { throw new SafeWorkbookError(code); }
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function checkRange(reference: string, limits: WorkbookLimits): void {
  if (!/^[A-Z]+[1-9]\d*(?::[A-Z]+[1-9]\d*)?$/.test(reference)) fail("UNSUPPORTED_FORMAT");
  const range = XLSX.utils.decode_range(reference);
  if (range.s.r > range.e.r || range.s.c > range.e.c || range.e.r >= limits.maxRows || range.e.c >= limits.maxColumns) fail("SHEET_LIMIT");
}
function validateXml(name: string, data: Buffer, limits: WorkbookLimits): void {
  const text = data.toString("utf8");
  if (/<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["']external["']/i.test(text)) fail("UNSUPPORTED_FORMAT");
  try { if (XMLValidator.validate(text) !== true) fail("UNSUPPORTED_FORMAT"); }
  catch { fail("UNSUPPORTED_FORMAT"); }
  if (name.startsWith("xl/worksheets/")) {
    const parsed: unknown = new XMLParser({ preserveOrder: true, ignoreAttributes: true, removeNSPrefix: true, processEntities: false }).parse(text);
    const pending: unknown[] = [parsed];
    while (pending.length > 0) {
      const node = pending.pop();
      if (Array.isArray(node)) {
        for (const child of node) pending.push(child);
      } else if (node !== null && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
          if (key === "f") fail("FORMULA");
          if (key !== "#text") pending.push(value);
        }
      }
    }
    const dimension = /<dimension\b[^>]*\bref=["']([^"']+)["']/.exec(text)?.[1];
    if (dimension) checkRange(dimension, limits);
    if ((text.match(/<row\b/g)?.length ?? 0) > limits.maxRows || (text.match(/<c\b/g)?.length ?? 0) > limits.maxRows * limits.maxColumns) fail("SHEET_LIMIT");
    for (const match of text.matchAll(/<(?:row|c)\b[^>]*\br=["']([^"']+)["']/g)) {
      const ref = match[1];
      if (!ref) fail("UNSUPPORTED_FORMAT");
      if (/^\d+$/.test(ref)) { if (Number(ref) < 1 || Number(ref) > limits.maxRows) fail("SHEET_LIMIT"); }
      else checkRange(ref, limits);
    }
  }
}
function validateExtra(buffer: Buffer, start: number, size: number): void {
  const end = start + size;
  if (end > buffer.length) fail("UNSAFE_ZIP");
  let offset = start;
  while (offset < end) {
    if (offset + 4 > end || buffer.readUInt16LE(offset) === 1) fail("UNSAFE_ZIP");
    offset += 4 + buffer.readUInt16LE(offset + 2);
    if (offset > end) fail("UNSAFE_ZIP");
  }
}
function validateZip(bytes: Uint8Array, limits: WorkbookLimits): Buffer {
  if (bytes.byteLength > maxCompressed) fail("FILE_LIMIT");
  const buffer = Buffer.from(bytes);
  if (buffer.length < 22) fail("UNSAFE_ZIP");
  const end = buffer.length - 22;
  if (buffer.readUInt32LE(end) !== 0x06054b50 || buffer.readUInt16LE(end + 20) !== 0) fail("UNSAFE_ZIP");
  const count = buffer.readUInt16LE(end + 10);
  const centralSize = buffer.readUInt32LE(end + 12);
  const centralStart = buffer.readUInt32LE(end + 16);
  if (buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0 || buffer.readUInt16LE(end + 8) !== count || count === 0 || count > 128 || centralStart + centralSize !== end) fail("UNSAFE_ZIP");
  const names = new Set<string>();
  let position = centralStart;
  let localEnd = 0;
  let expanded = 0;
  for (let index = 0; index < count; index++) {
    if (position + 46 > end || buffer.readUInt32LE(position) !== 0x02014b50) fail("UNSAFE_ZIP");
    const flags = buffer.readUInt16LE(position + 8);
    const method = buffer.readUInt16LE(position + 10);
    const crc = buffer.readUInt32LE(position + 16);
    const compressed = buffer.readUInt32LE(position + 20);
    const size = buffer.readUInt32LE(position + 24);
    const nameLength = buffer.readUInt16LE(position + 28);
    const extraLength = buffer.readUInt16LE(position + 30);
    const commentLength = buffer.readUInt16LE(position + 32);
    const local = buffer.readUInt32LE(position + 42);
    expanded += size;
    if (expanded > maxExpanded) fail("FILE_LIMIT");
    if ((flags & ~0x800) !== 0 || ![0, 8].includes(method) || buffer.readUInt16LE(position + 34) !== 0 || position + 46 + nameLength + extraLength + commentLength > end) fail("UNSAFE_ZIP");
    const name = buffer.subarray(position + 46, position + 46 + nameLength).toString("utf8");
    const directory = ["_rels/", "docProps/", "xl/", "xl/_rels/", "xl/theme/", "xl/worksheets/"].includes(name);
    if (directory ? size !== 0 : !/^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core|custom)\.xml|xl\/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|metadata\.xml|_rels\/workbook\.xml\.rels|theme\/theme\d+\.xml|worksheets\/sheet\d+\.xml))$/.test(name)) fail("UNSUPPORTED_FORMAT");
    if (names.has(name) || local !== localEnd || local + 30 > centralStart || buffer.readUInt32LE(local) !== 0x04034b50) fail("UNSAFE_ZIP");
    names.add(name);
    validateExtra(buffer, position + 46 + nameLength, extraLength);
    const localNameLength = buffer.readUInt16LE(local + 26);
    const localExtraLength = buffer.readUInt16LE(local + 28);
    const dataStart = local + 30 + localNameLength + localExtraLength;
    localEnd = dataStart + compressed;
    if (localEnd > centralStart || buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method || buffer.readUInt32LE(local + 14) !== crc || buffer.readUInt32LE(local + 18) !== compressed || buffer.readUInt32LE(local + 22) !== size || buffer.subarray(local + 30, local + 30 + localNameLength).toString("utf8") !== name) fail("UNSAFE_ZIP");
    validateExtra(buffer, local + 30 + localNameLength, localExtraLength);
    const packed = buffer.subarray(dataStart, localEnd);
    let data: Buffer;
    try { data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, size) }); }
    catch { fail("UNSAFE_ZIP"); }
    if (data.length !== size || crc32(data) !== crc) fail("UNSAFE_ZIP");
    if (!directory) validateXml(name, data, limits);
    position += 46 + nameLength + extraLength + commentLength;
  }
  if (position !== end || localEnd !== centralStart || !names.has("[Content_Types].xml") || !names.has("xl/workbook.xml") || !names.has("_rels/.rels")) fail("UNSAFE_ZIP");
  return buffer;
}
export function readSafeWorkbook(bytes: Uint8Array, limits: WorkbookLimits): XLSX.WorkBook {
  const buffer = validateZip(bytes, limits);
  let book: XLSX.WorkBook;
  try { book = XLSX.read(buffer, { type: "buffer", cellFormula: true, cellNF: true, cellDates: false, bookVBA: false, WTF: true }); }
  catch { fail("UNSUPPORTED_FORMAT"); }
  if (book.SheetNames.length !== 1) fail("UNSUPPORTED_FORMAT");
  const name = book.SheetNames[0];
  const sheet = name ? book.Sheets[name] : undefined;
  if (!sheet || !sheet["!ref"]) fail("UNSUPPORTED_FORMAT");
  checkRange(sheet["!ref"], limits);
  let cells = 0;
  for (const key of Object.keys(sheet)) {
    if (key.startsWith("!")) continue;
    checkRange(key, limits);
    if (++cells > limits.maxRows * limits.maxColumns) fail("SHEET_LIMIT");
    if (sheet[key]?.t === "e") fail("UNSUPPORTED_FORMAT");
  }
  return book;
}
