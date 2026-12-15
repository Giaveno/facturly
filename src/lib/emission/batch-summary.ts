import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { comprobantes, excelInvoiceRows, invoices, ocrRows, photos } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { reviewIdempotencyKey } from "./review-emission-service";

export async function batchEmissionRows(db: Db, batchId: string) {
  const fields = {
    batchId: sql<string>`${batchId}::text`, recipient: invoices.condicionIvaReceptorId,
    invoiceId: invoices.id, status: invoices.status, fiscalState: comprobantes.estado,
    type: invoices.cbteTipo, net: invoices.importeNetoCentavos, tax: invoices.importeIvaCentavos,
    total: invoices.importeTotalCentavos, snapshot: invoices.approvalSnapshot,
  };
  const fiscalMatch = and(eq(comprobantes.empresaId, invoices.clientId),
    eq(comprobantes.idempotencyKey, sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${invoices.id}::text)`));
  const tickets = await db.select(fields).from(ocrRows)
    .innerJoin(photos, eq(ocrRows.photoId, photos.id))
    .leftJoin(invoices, eq(invoices.ocrRowId, ocrRows.id))
    .leftJoin(comprobantes, fiscalMatch)
    .where(eq(photos.batchId, batchId));
  const excel = await db.select(fields).from(excelInvoiceRows)
    .innerJoin(invoices, and(eq(invoices.excelRowId, excelInvoiceRows.id), eq(invoices.clientId, excelInvoiceRows.clientId)))
    .leftJoin(comprobantes, fiscalMatch)
    .where(and(eq(excelInvoiceRows.batchId, batchId), isNull(excelInvoiceRows.deletedAt)));
  return [...tickets, ...excel];
}

type BatchRow = Awaited<ReturnType<typeof batchEmissionRows>>[number];

export function pendingBatchRows(rows: BatchRow[]) {
  return rows.filter(row => row.fiscalState !== "aprobado" && row.status !== "EMITTED" && row.status !== "REJECTED");
}

export function summarizeBatch(rows: BatchRow[]) {
  const pending = pendingBatchRows(rows);
  const approved = pending.filter(row => row.status === "APPROVED" && row.invoiceId)
    .sort((a, b) => a.invoiceId!.localeCompare(b.invoiceId!));
  const issuer = approved[0]?.snapshot;
  const types = { A: 0, B: 0, C: 0 };
  let net = 0, tax = 0, total = 0;
  let complete = !!issuer;
  for (const row of approved) {
    if (row.type === 1) types.A++;
    else if (row.type === 6) types.B++;
    else if (row.type === 11) types.C++;
    else complete = false;
    if (!row.snapshot || row.snapshot.issuerCuit !== issuer?.issuerCuit || row.snapshot.ptoVta !== issuer?.ptoVta ||
        row.snapshot.environment !== issuer?.environment || row.snapshot.issuerName !== issuer?.issuerName ||
        row.net === null || row.tax === null || row.total === null || row.net + row.tax !== row.total) {
      complete = false;
      continue;
    }
    net += row.net;
    tax += row.tax;
    total += row.total;
  }
  complete = complete && [net, tax, total].every(Number.isSafeInteger);
  return {
    issuer: issuer?.issuerName, issuerCuit: issuer?.issuerCuit, pointOfSale: issuer?.ptoVta, environment: issuer?.environment,
    approved: approved.length, pending: pending.length - approved.length, types,
    amounts: complete ? { net, tax, total } : null,
    binding: createHash("sha256").update(JSON.stringify(approved)).digest("hex"),
  };
}

export type BatchSummary = ReturnType<typeof summarizeBatch>;
