import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { batches, comprobantes, excelInvoiceRows, invoices, issuedInvoices, ocrRows, photos } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";

export function batchPdfCandidates(db: Pick<Db, "select">, batchId?: string) {
  // Reuse the canonical review idempotency key with a per-row invoice ID.
  const comprobanteOrigin = sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${invoices.id}::text)`;
  return db.select({
    batchId: sql<string>`${batches.id}`.as("batch_id"),
    invoiceId: invoices.id,
    legacyId: issuedInvoices.id,
    comprobanteId: comprobantes.id,
  }).from(invoices)
    .leftJoin(ocrRows, eq(invoices.ocrRowId, ocrRows.id))
    .leftJoin(photos, eq(ocrRows.photoId, photos.id))
    .leftJoin(excelInvoiceRows, and(
      eq(invoices.excelRowId, excelInvoiceRows.id),
      eq(excelInvoiceRows.clientId, invoices.clientId),
      isNull(excelInvoiceRows.deletedAt),
    ))
    .innerJoin(batches, and(
      eq(batches.id, sql`coalesce(${photos.batchId}, ${excelInvoiceRows.batchId})`),
      eq(batches.clientId, invoices.clientId),
    ))
    .leftJoin(issuedInvoices, and(
      eq(issuedInvoices.invoiceId, invoices.id),
      ne(issuedInvoices.cae, ""),
      isNotNull(issuedInvoices.caeFchVto),
      // Older issued rows may lack fields the single-invoice PDF reader requires.
      isNotNull(invoices.cbteTipo),
      isNotNull(invoices.fechaEmision),
      isNotNull(invoices.importeTotalCentavos),
      isNotNull(invoices.moneda),
      isNotNull(invoices.receptorDocTipo),
      isNotNull(invoices.receptorDocNro),
      isNotNull(invoices.condicionIvaReceptorId),
      isNotNull(invoices.receptorRazonSocial),
    ))
    .leftJoin(comprobantes, and(
      eq(comprobantes.empresaId, invoices.clientId),
      eq(comprobantes.idempotencyKey, comprobanteOrigin),
      eq(comprobantes.estado, "aprobado"),
      ne(comprobantes.cae, ""),
    ))
    .where(and(
      batchId ? eq(batches.id, batchId) : undefined,
      or(isNotNull(issuedInvoices.id), isNotNull(comprobantes.id)),
    ));
}

export async function listBatchIdsWithPdfs(db: Db) {
  const candidates = batchPdfCandidates(db).as("batch_pdf_candidates");
  const rows = await db.selectDistinct({ id: candidates.batchId }).from(candidates);
  return rows.map(row => row.id);
}