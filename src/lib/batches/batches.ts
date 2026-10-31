import { desc, eq } from "drizzle-orm";
import { batches, clients } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { listReviewInvoices } from "@/lib/review/read-model";
import { reviewQueue, type ReviewQueue } from "@/app/(app)/review/workbench-state";
import { writeAudit } from "@/lib/audit/audit";

export type BatchTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
export interface BatchSelection { batchId?: string; name?: string }
export class BatchError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function validateBatchName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 100 || /[\p{Cc}\p{Cf}<>]/u.test(name)) {
    throw new BatchError(400, "Invalid batch name");
  }
  return trimmed;
}
export async function lockBatch(tx: BatchTransaction, id: string) {
  const [batch] = await tx.select().from(batches).where(eq(batches.id, id)).for("update");
  if (!batch) throw new BatchError(404, "Batch not found");
  return batch;
}
export async function selectUploadBatch(tx: BatchTransaction, clientId: string, selection: BatchSelection) {
  if (selection.batchId) {
    if (selection.name !== undefined) throw new BatchError(400, "Cannot name an existing batch during upload");
    const batch = await lockBatch(tx, selection.batchId);
    if (batch.clientId !== clientId) throw new BatchError(409, "Batch belongs to another company");
    if (batch.closedAt) throw new BatchError(409, "Batch is closed");
    return batch;
  }
  const name = selection.name === undefined ? undefined : validateBatchName(selection.name);
  const [batch] = await tx.insert(batches).values({ clientId, name }).returning();
  if (!batch) throw new Error("Failed to create batch");
  return batch;
}
export async function listBatches(db: Db) {
  const records = await db.select({ id: batches.id, name: batches.name, clientId: batches.clientId, company: clients.razonSocial, createdAt: batches.createdAt, closedAt: batches.closedAt })
    .from(batches).innerJoin(clients, eq(batches.clientId, clients.id)).orderBy(desc(batches.createdAt), batches.id);
  const rows = await listReviewInvoices(db, undefined, false);
  return records.map(batch => {
    const counts: Record<ReviewQueue, number> = { pending: 0, reviewed: 0, processing: 0, problems: 0, rejected: 0, history: 0 };
    const tickets = rows.filter(row => row.batchId === batch.id);
    for (const ticket of tickets) counts[reviewQueue(ticket)]++;
    return { ...batch, closed: batch.closedAt !== null, ticketCount: tickets.length, counts };
  });
}
export async function renameBatch(db: Db, id: string, name: string) {
  const validated = validateBatchName(name);
  return db.transaction(async tx => {
    await lockBatch(tx, id);
    await tx.update(batches).set({ name: validated }).where(eq(batches.id, id));
    await writeAudit(tx, { actor: "accountant", action: "batch.renamed", payload: { batchId: id, name: validated } });
  });
}
export async function closeBatch(db: Db, id: string) {
  return db.transaction(async tx => {
    const batch = await lockBatch(tx, id);
    if (batch.closedAt) return;
    const rows = await listReviewInvoices(tx, id, false);
    if (rows.some(row => !["history", "rejected"].includes(reviewQueue(row)))) {
      throw new BatchError(409, "Batch still has unfinished work");
    }
    await tx.update(batches).set({ closedAt: new Date() }).where(eq(batches.id, id));
    await writeAudit(tx, { actor: "accountant", action: "batch.closed", payload: { batchId: id } });
  });
}
