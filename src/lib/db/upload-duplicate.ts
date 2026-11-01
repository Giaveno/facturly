import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { batches, photos, uploadFingerprints } from "./schema";
import type { Db } from "./types";
import type { BatchTransaction } from "@/lib/batches/batches";
import { validateStorageKey } from "@/adapters/storage/local-receipt-storage";
import type { ReceiptStorage } from "@/ports/receipt-storage";

export async function rememberUploadedBytes(tx: BatchTransaction, clientId: string, bytes: Uint8Array): Promise<boolean> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const inserted = await tx.insert(uploadFingerprints).values({ clientId, sha256 }).onConflictDoNothing().returning();
  return inserted.length > 0;
}

export async function backfillUploadFingerprints(db: Db, storage: Pick<ReceiptStorage, "get">) {
  const records = await db.select({ id: photos.id, clientId: batches.clientId, key: photos.storageKey }).from(photos).innerJoin(batches, eq(photos.batchId, batches.id));
  const unreadable: string[] = [];
  const result = { indexed: 0, alreadyKnown: 0, unreadable };
  for (const record of records) {
    let bytes: Uint8Array;
    try {
      validateStorageKey(record.key);
      bytes = await storage.get(record.key);
    } catch {
      result.unreadable.push(record.id);
      continue;
    }
    const inserted = await db.transaction(tx => rememberUploadedBytes(tx, record.clientId, bytes));
    if (inserted) result.indexed++;
    else result.alreadyKnown++;
  }
  return result;
}
