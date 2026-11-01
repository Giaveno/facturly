import { withRowLock } from "@/lib/review/locks";
import { eq } from "drizzle-orm";
import { ocrDispatch, ocrRows, photos } from "@/lib/db/schema";
import { classifyOcrRowStatus } from "@/lib/pipeline/ingest";
import { resolveRowCuit } from "./resolve-cuit";
import { writeAudit } from "@/lib/audit/audit";
import type { OcrProvider } from "@/ports/ocr-provider";
import type { Db } from "@/lib/db/types";

export type ImageReader = (storageKey: string) => Promise<Uint8Array>;

export async function processOcrRow(
  db: Db,
  ocr: OcrProvider,
  rowId: string,
  getImage: ImageReader,
  attempt?: string,
): Promise<{ id: string; status: string }> {
  const claim = await withRowLock(db, rowId, async tx => {
    const [row] = await tx.select().from(ocrRows).where(eq(ocrRows.id, rowId));
    if (!row || row.status !== "PENDING") return { status: row?.status ?? "DELETED" };
    await tx.insert(ocrDispatch).values({ rowId }).onConflictDoNothing();
    const [intent] = await tx.select().from(ocrDispatch).where(eq(ocrDispatch.rowId, rowId));
    if (!intent || intent.startedAt || (attempt && attempt !== intent.attempt)) return { status: row.status };
    await tx.update(ocrDispatch).set({ startedAt: new Date() }).where(eq(ocrDispatch.rowId, rowId));
    return { status: row.status, attempt: intent.attempt };
  });
  if (!claim.attempt) return { id: rowId, status: claim.status };
  const [photo] = await db.select({ storageKey: photos.storageKey }).from(photos).innerJoin(ocrRows, eq(ocrRows.photoId, photos.id)).where(eq(ocrRows.id, rowId));
  let result: Awaited<ReturnType<OcrProvider["extract"]>> | undefined;
  let failure: string | undefined;
  try {
    if (!photo) throw new Error("Stored image is unavailable");
    result = await ocr.extract(await getImage(photo.storageKey));
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  return withRowLock(db, rowId, async tx => {
    const [current] = await tx.select().from(ocrRows).where(eq(ocrRows.id, rowId));
    if (!current) return { id: rowId, status: "DELETED" };
    const [intent] = await tx.select().from(ocrDispatch).where(eq(ocrDispatch.rowId, rowId));
    if (current.status !== "PENDING" || intent?.attempt !== claim.attempt) return { id: rowId, status: current.status };
    if (!result) {
      await tx.update(ocrRows).set({ status: "FAILED", error: failure ?? "OCR failed" }).where(eq(ocrRows.id, rowId));
      return { id: rowId, status: "FAILED" };
    }
    const status = classifyOcrRowStatus(result.confidence);
    const { cuit, cuitSource, matchedBy } = await resolveRowCuit(tx, result, current.recipientMode);
    if (matchedBy) await writeAudit(tx, { actor: "system", action: "payer.cuit_registry_resolved", rowId, payload: { matchedBy } });
    await tx.update(ocrRows).set({ fields: result.fields, confidence: result.confidence, cuit, cuitSource, status, error: null }).where(eq(ocrRows.id, rowId));
    return { id: rowId, status };
  });
}
