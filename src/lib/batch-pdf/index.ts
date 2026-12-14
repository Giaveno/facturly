import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  batches, comprobantes, excelInvoiceRows, invoices, issuedInvoices, ocrRows, photos,
} from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";
import { loadApprovedComprobantePdfInput, loadIssuedInvoicePdfInput } from "@/lib/invoices/read-model";
import { buildComprobantePdfModel, buildInvoicePdfModel, renderInvoicePdf } from "@/pdf/render";
import { createStoredZip, type ZipEntry } from "./zip";

const pdfConcurrency = 8;

function batchPdfCandidates(db: Db, batchId: string, clientId: string) {
  const comprobanteOrigin = sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${invoices.id}::text)`;
  return db.select({
    invoiceId: invoices.id,
    legacyId: issuedInvoices.id,
    comprobanteId: comprobantes.id,
  }).from(invoices)
    .leftJoin(ocrRows, eq(invoices.ocrRowId, ocrRows.id))
    .leftJoin(photos, eq(ocrRows.photoId, photos.id))
    .leftJoin(excelInvoiceRows, eq(invoices.excelRowId, excelInvoiceRows.id))
    .leftJoin(issuedInvoices, and(
      eq(issuedInvoices.invoiceId, invoices.id),
      isNotNull(issuedInvoices.cae),
    ))
    .leftJoin(comprobantes, and(
      eq(comprobantes.empresaId, invoices.clientId),
      eq(comprobantes.idempotencyKey, comprobanteOrigin),
      eq(comprobantes.estado, "aprobado"),
      isNotNull(comprobantes.cae),
    ))
    .where(and(
      eq(invoices.clientId, clientId),
      or(
        eq(photos.batchId, batchId),
        and(eq(excelInvoiceRows.batchId, batchId), eq(excelInvoiceRows.clientId, clientId), isNull(excelInvoiceRows.deletedAt)),
      ),
      or(isNotNull(issuedInvoices.id), isNotNull(comprobantes.id)),
    ))
    .orderBy(invoices.id);
}

type PdfCandidate =
  | { kind: "legacy"; id: string }
  | { kind: "comprobante"; id: string };

async function renderCandidate(db: Db, clientId: string, candidate: PdfCandidate) {
  const input = candidate.kind === "legacy"
    ? await loadIssuedInvoicePdfInput(db, candidate.id)
    : await loadApprovedComprobantePdfInput(db, candidate.id, clientId);
  if (!input) return null;

  const model = "empresaId" in input
    ? buildComprobantePdfModel(input)
    : buildInvoicePdfModel(input);
  const type = String(input.cbteTipo).padStart(3, "0");
  const pointOfSale = String(input.ptoVta).padStart(5, "0");
  const number = String(input.cbteNro).padStart(8, "0");
  return {
    stem: ["comprobante", type, pointOfSale, number].join("-"),
    bytes: await renderInvoicePdf(model),
  };
}

/** Builds a ZIP from persisted PDF inputs. A missing batch yields null. */
export async function buildBatchPdfZip(db: Db, batchId: string) {
  const [batch] = await db.select({ clientId: batches.clientId })
    .from(batches).where(eq(batches.id, batchId));
  if (!batch) return null;

  const records = await batchPdfCandidates(db, batchId, batch.clientId);
  const candidates: PdfCandidate[] = [];
  for (const record of records) {
    if (record.legacyId) candidates.push({ kind: "legacy", id: record.invoiceId });
    if (record.comprobanteId) candidates.push({ kind: "comprobante", id: record.comprobanteId });
  }

  const entries: ZipEntry[] = [];
  const filenames = new Map<string, number>();
  // Bound DB and renderer work per request. Keep the ZIP atomic if rendering fails.
  for (let offset = 0; offset < candidates.length; offset += pdfConcurrency) {
    const rendered = await Promise.all(candidates.slice(offset, offset + pdfConcurrency)
      .map(candidate => renderCandidate(db, batch.clientId, candidate)));
    for (const pdf of rendered) {
      if (!pdf) continue;
      // Different fiscal environments may reuse the same type, POS and number.
      const occurrence = (filenames.get(pdf.stem) ?? 0) + 1;
      filenames.set(pdf.stem, occurrence);
      const suffix = occurrence > 1 ? "-" + occurrence : "";
      entries.push({ name: pdf.stem + suffix + ".pdf", bytes: pdf.bytes });
    }
  }
  return createStoredZip(entries);
}
