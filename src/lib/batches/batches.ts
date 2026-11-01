import { desc, eq } from "drizzle-orm";
import { batches, clients } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { countReviewBatches } from "@/lib/review/pagination";
import { emptyReviewCounts } from "@/lib/review/queue";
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
  const totals = await countReviewBatches(db);
  const byBatch = new Map(records.map(batch => [batch.id, emptyReviewCounts()]));
  for (const total of totals) {
    const counts = byBatch.get(total.batchId);
    if (counts) counts[total.queue] = Number(total.count);
  }
  return records.map(batch => {
    const counts = byBatch.get(batch.id) ?? emptyReviewCounts();
    return { ...batch, closed: batch.closedAt !== null, ticketCount: Object.values(counts).reduce((sum, value) => sum + value, 0), counts };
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
    const totals = await countReviewBatches(tx, id);
    if (totals.some(total => !["history", "rejected"].includes(total.queue) && Number(total.count) > 0)) {
      throw new BatchError(409, "Batch still has unfinished work");
    }
    await tx.update(batches).set({ closedAt: new Date() }).where(eq(batches.id, id));
    await writeAudit(tx, { actor: "accountant", action: "batch.closed", payload: { batchId: id } });
  });
}
