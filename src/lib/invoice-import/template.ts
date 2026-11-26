import * as XLSX from "xlsx";
import { INVOICE_HEADERS, INVOICE_SHEET_NAME, INVOICE_TEMPLATE_VERSION } from "./contract";

export function generateInvoiceTemplate(rows: (string | number)[][] = []): Uint8Array {
  const sheet = XLSX.utils.aoa_to_sheet([[INVOICE_TEMPLATE_VERSION], INVOICE_HEADERS, ...rows]);
  sheet["!cols"] = INVOICE_HEADERS.map(header => ({ wch: Math.max(20, header.length + 2) }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, INVOICE_SHEET_NAME);
  const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
  if (!(bytes instanceof Uint8Array)) throw new Error("Unable to generate invoice workbook");
  return bytes;
}
