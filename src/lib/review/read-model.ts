/**
 * Review read-model — the rows shown on the review screen, joined to their
 * client. This is a read concern unrelated to ingestion, so it lives here
 * rather than in the upload pipeline.
 */

import { and, eq, inArray, isNull } from "drizzle-orm";
import { excelInvoiceRows, invoiceImportReceipts } from "@/lib/db/schema";
import { excelReviewRow, type ExcelSource } from "@/lib/invoice-import/source";
import { auditLog, batches, clients, emissionRequestItems, invoices, ocrRows, photos, type CuitSource } from "@/lib/db/schema";
import { isValidCuit } from "@/domain/cuit";
import type { RecipientMode } from "@/domain/receipt";
import type { CondicionIVA } from "@/domain/policy";
import { materializeInvoice, ReviewRowNotFoundError } from "./workflow";
import type { OcrFields } from "@/ports/ocr-provider";
import type { Db } from "@/lib/db/types";
import { listComprobanteOrigins } from "@/lib/invoices/read-model";
import { projectInvoiceStatus } from "./queue";

export interface ReviewRow {
  rowId: string;
  source?: ExcelSource;
  createdAt?: Date;
  batchId?: string;
  batchName?: string;
  status: string;
  cuit: string | null;
  /** Where `cuit` came from: OCR, the registry read side, or a manual entry. */
  cuitSource: CuitSource | null;
  recipientMode: RecipientMode;
  recipientModeSource: string;
  taxRate: number | null;
  issuerCondition: CondicionIVA;
  fields: OcrFields;
  confidence: Record<string, number>;
  manualFields: string[];
  issuerCuit: string;
  ptoVta: number;
  clientId: string;
  razonSocial: string;
  /** UI hint only — see `isRowEmittable` for the real enforcement. */
  blocked: boolean;
  /** True when the async OCR crashed. A FAILED row is non-emittable AND, since
   * the C1 fix, can no longer be flipped to CORRECTED by payer resolution — it
   * requires a re-OCR (out of scope), never a CUIT assignment. */
  failed: boolean;
  /** The OCR failure reason, when `failed` is true. */
  error: string | null;
  possibleDuplicate?: boolean;
  ocrScheduling?: "unscheduled" | "scheduled" | "processing";
}

/**
 * A review row PLUS its materialized invoice — the shape the review page needs
 * to wire approve/reject/resolve actions (which operate on the invoice id and
 * the invoice status).
 */
export interface ReviewInvoiceRow extends ReviewRow {
  invoiceId: string;
  invoiceStatus: string;
  emissionRequestId?: string | null;
  emissionResult?: import("@/lib/emission/emission-service").EmissionBatchResult | null;
  /** True when the payer CUIT is missing/invalid — needs manual resolution. */
  flagged: boolean;
}

/**
 * Lists rows for the review table, joined to their client, with a `blocked`
 * flag the UI uses to hide the approve action (blocked rows are unapprovable).
 * The flag is a presentation hint; emission enforcement lives in
 * `@/domain/emission`.
 */
export async function listReviewRows(db: Db, batchId?: string, rowIds?: string[]): Promise<ReviewRow[]> {
  if (rowIds && !rowIds.length) return [];
  const rows = await db
    .select({
      rowId: ocrRows.id,
      createdAt: ocrRows.createdAt,
      batchId: batches.id,
      batchName: batches.name,
      status: ocrRows.status,
      cuit: ocrRows.cuit,
      cuitSource: ocrRows.cuitSource,
      recipientMode: ocrRows.recipientMode,
      recipientModeSource: ocrRows.recipientModeSource,
      taxRate: ocrRows.taxRate,
      issuerCondition: clients.condicionIva,
      fields: ocrRows.fields,
      confidence: ocrRows.confidence,
      issuerCuit: clients.cuit,
      ptoVta: clients.ptoVta,
      clientId: batches.clientId,
      razonSocial: clients.razonSocial,
      error: ocrRows.error,
    })
    .from(ocrRows)
    .innerJoin(photos, eq(ocrRows.photoId, photos.id))
    .innerJoin(batches, eq(photos.batchId, batches.id))
    .innerJoin(clients, eq(batches.clientId, clients.id))
    .where(and(batchId ? eq(batches.id, batchId) : undefined, rowIds ? inArray(ocrRows.id, rowIds) : undefined))
    .orderBy(ocrRows.createdAt);

  const corrections = await db.select({rowId:auditLog.rowId,payload:auditLog.payload}).from(auditLog).where(eq(auditLog.action,"row.corrected"));
  const excel = await db.select({ source: excelInvoiceRows, fileName: invoiceImportReceipts.fileName, batchId: batches.id, batchName: batches.name, client: clients }).from(excelInvoiceRows)
    .innerJoin(invoiceImportReceipts, eq(excelInvoiceRows.receiptId, invoiceImportReceipts.id)).innerJoin(batches, eq(excelInvoiceRows.batchId, batches.id)).innerJoin(clients, eq(excelInvoiceRows.clientId, clients.id))
    .where(and(isNull(excelInvoiceRows.deletedAt), batchId ? eq(batches.id, batchId) : undefined, rowIds ? inArray(excelInvoiceRows.id, rowIds) : undefined)).orderBy(excelInvoiceRows.createdAt, excelInvoiceRows.id);
  const imported: ReviewRow[] = excel.map(record => {
    const source = excelReviewRow(record.source, record.fileName);
    return { rowId: source.id, source: source.source, createdAt: source.createdAt, batchId: record.batchId, batchName: record.batchName, status: source.status, cuit: source.cuit, cuitSource: null, recipientMode: source.recipientMode, recipientModeSource: "excel", taxRate: source.taxRate, issuerCondition: record.client.condicionIva, fields: source.fields, confidence: {}, manualFields: record.source.revision > 1 ? ["name", "date", "amount"] : [], issuerCuit: record.client.cuit, ptoVta: record.client.ptoVta, clientId: record.client.id, razonSocial: record.client.razonSocial, blocked: false, failed: false, error: null };
  });
  return [...rows.map((r) => ({
    manualFields: [...new Set(corrections.filter(a=>a.rowId===r.rowId).flatMap(a=>{
      const fields = (a.payload as {changedFields?: unknown} | null)?.changedFields;
      return Array.isArray(fields) ? fields.filter((key): key is string=>typeof key === "string") : [];
    }))],
    ...r,
    blocked: r.status === "BLOCKED",
    failed: r.status === "FAILED",
  })), ...imported].sort((left, right) => (left.createdAt?.getTime() ?? 0) - (right.createdAt?.getTime() ?? 0) || left.rowId.localeCompare(right.rowId));
}

/** Materializes missing invoices without confirming review or rewinding fiscal state. */
export async function listReviewInvoices(db: Db, batchId?: string, materialize = true, rowIds?: string[]): Promise<ReviewInvoiceRow[]> {
  const rows = await listReviewRows(db, batchId, rowIds);
  const out: ReviewInvoiceRow[] = [];
  for (const r of rows) {
    let invoice: { id: string; status: string };
    try {
      if (materialize && !r.source) invoice = await materializeInvoice(db, r.rowId);
      else {
        const [existing] = await db.select({ id: invoices.id, status: invoices.status }).from(invoices).where(r.source ? eq(invoices.excelRowId, r.rowId) : eq(invoices.ocrRowId, r.rowId));
        invoice = existing ?? { id: "", status: "PENDING" };
      }
    }
    catch (error) {
      if (error instanceof ReviewRowNotFoundError) continue; // Deleted after initial fetch.
      throw error;
    }
    out.push({
      ...r,
      invoiceId: invoice.id,
      invoiceStatus: invoice.status,
      flagged: r.recipientMode === "identified" && (!r.cuit || !isValidCuit(r.cuit)),
    });
  }
  const results=new Map((await listComprobanteOrigins(db)).map(result=>[result.invoiceId,result.estado]));
  const requests = new Map((await db.select().from(emissionRequestItems)).map(item => [item.invoiceId, item]));
  return out.map(row => {
    const request = requests.get(row.invoiceId);
    return { ...row, emissionRequestId: request?.requestId ?? null, emissionResult: request?.result ?? null, invoiceStatus: projectInvoiceStatus(row.invoiceStatus, results.get(row.invoiceId), request?.state, request?.result?.outcome) };
  });
}
