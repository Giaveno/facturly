import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { BatchError } from "@/lib/batches/batches";
import { comprobantes, invoices, issuedInvoices, ocrDispatch, ocrRows } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { withRowLock } from "@/lib/review/locks";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";
import { writeAudit } from "@/lib/audit/audit";

export interface OcrEvent {
  id: string;
  name: "ocr/row.pending";
  data: { rowId: string; attempt: string };
}
export type OcrSender = (event: OcrEvent) => Promise<unknown>;

export async function dispatchOcrRow(db: Db, rowId: string, send: OcrSender): Promise<void> {
  const [intent] = await db.select().from(ocrDispatch).innerJoin(ocrRows, eq(ocrRows.id, ocrDispatch.rowId))
    .where(and(eq(ocrDispatch.rowId, rowId), isNull(ocrDispatch.sentAt), eq(ocrRows.status, "PENDING")));
  if (!intent) return;
  const attempt = intent.ocr_dispatch.attempt;
  await send({ id: `ocr-${rowId}-${attempt}`, name: "ocr/row.pending", data: { rowId, attempt } });
  await db.update(ocrDispatch).set({ sentAt: new Date() }).where(and(eq(ocrDispatch.rowId, rowId), eq(ocrDispatch.attempt, attempt)));
}

export async function recoverOcrDispatches(db: Db, send: OcrSender): Promise<number> {
  const intents = await db.select({ rowId: ocrDispatch.rowId }).from(ocrDispatch)
    .innerJoin(ocrRows, eq(ocrRows.id, ocrDispatch.rowId)).where(and(or(isNull(ocrDispatch.sentAt), lt(ocrDispatch.startedAt, new Date(Date.now() - 15 * 60_000))), eq(ocrRows.status, "PENDING"))).orderBy(ocrDispatch.rowId).limit(100);
  let scheduled = 0;
  for (const intent of intents) {
    try {
      await retryOcrRow(db, intent.rowId, send);
      scheduled++;
    } catch (error) {
      if (!(error instanceof BatchError) || error.status !== 409) throw error;
    }
  }
  return scheduled;
}

export async function retryOcrRow(db: Db, rowId: string, send: OcrSender): Promise<{ rowId: string; status: "PENDING" }> {
  await withRowLock(db, rowId, async tx => {
    const [row] = await tx.select().from(ocrRows).where(eq(ocrRows.id, rowId));
    if (!row) throw new BatchError(404, "Ticket not found");
    const existing = await tx.select().from(invoices).where(eq(invoices.ocrRowId, rowId));
    for (const invoice of existing) {
      const reservations = await tx.select({ id: issuedInvoices.id }).from(issuedInvoices).where(eq(issuedInvoices.invoiceId, invoice.id)).limit(1);
      const fiscal = await tx.select({ id: comprobantes.id }).from(comprobantes).where(and(eq(comprobantes.empresaId, invoice.clientId), eq(comprobantes.idempotencyKey, reviewIdempotencyKey(invoice.id)))).limit(1);
      if (invoice.status !== "PENDING" || invoice.approvalSnapshot || reservations.length || fiscal.length) throw new BatchError(409, "OCR retry is not available for this ticket");
    }
    if (row.status !== "FAILED" && row.status !== "PENDING") throw new BatchError(409, "OCR retry is not available for this ticket");
    const [intent] = await tx.select().from(ocrDispatch).where(eq(ocrDispatch.rowId, rowId));
    const stalled = intent?.startedAt && intent.startedAt.getTime() < Date.now() - 15 * 60_000;
    if (row.status === "FAILED" || stalled) {
      await tx.update(ocrRows).set({ status: "PENDING", error: null }).where(eq(ocrRows.id, rowId));
      await tx.insert(ocrDispatch).values({ rowId }).onConflictDoUpdate({ target: ocrDispatch.rowId, set: { attempt: randomUUID(), sentAt: null, startedAt: null } });
      await writeAudit(tx, { actor: "accountant", action: "row.ocr_retried", rowId });
    } else {
      await tx.insert(ocrDispatch).values({ rowId }).onConflictDoNothing();
    }
  });
  await dispatchOcrRow(db, rowId, send);
  return { rowId, status: "PENDING" };
}
