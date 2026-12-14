import { and, eq, isNull } from "drizzle-orm";
import { batches, excelInvoiceRows, invoiceImportReceipts, invoices, ocrRows } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import type { NormalizedInvoiceRow } from "./contract";

export interface ExcelSource {
  kind: "excel";
  fileName: string;
  fileRow: number;
  externalReference: string;
  revision: number;
  data: NormalizedInvoiceRow;
}
export type ReviewSourceRow = Omit<typeof ocrRows.$inferSelect, "photoId"> & { photoId?: string; source?: ExcelSource };
export type SourceReader = Pick<Db, "select">;
export function excelReviewRow(source: typeof excelInvoiceRows.$inferSelect, fileName: string): ReviewSourceRow {
  return { id: source.id, fields: { name: source.data.recipientName, date: source.data.date, amount: source.data.totalCentavos }, confidence: {}, cuit: source.data.recipientMode === "identified" ? source.data.recipientCuit : null, cuitSource: null, recipientMode: source.data.recipientMode, recipientModeSource: "excel", taxRate: source.data.taxRate, status: "CORRECTED", error: null, createdAt: source.createdAt, source: { kind: "excel", fileName, fileRow: source.original.row, externalReference: source.externalReference, revision: source.revision, data: source.data } };
}
export async function loadExcelReviewSource(db: SourceReader, id: string): Promise<ReviewSourceRow | null> {
  const [record] = await db.select({ source: excelInvoiceRows, fileName: invoiceImportReceipts.fileName }).from(excelInvoiceRows).innerJoin(invoiceImportReceipts, eq(excelInvoiceRows.receiptId, invoiceImportReceipts.id)).where(and(eq(excelInvoiceRows.id, id), isNull(excelInvoiceRows.deletedAt)));
  return record ? excelReviewRow(record.source, record.fileName) : null;
}
export async function excelInvoiceOrigins(db: SourceReader) {
  return db.select({ invoiceId: invoices.id, rowId: excelInvoiceRows.id, clientId: invoices.clientId, batchId: batches.id, batchName: batches.name }).from(invoices).innerJoin(excelInvoiceRows, and(eq(invoices.excelRowId, excelInvoiceRows.id), eq(invoices.clientId, excelInvoiceRows.clientId))).innerJoin(batches, eq(excelInvoiceRows.batchId, batches.id)).where(isNull(excelInvoiceRows.deletedAt));
}
