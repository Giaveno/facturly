import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import { clients, ocrRows } from "@/lib/db/schema";
import { queueUpload } from "@/lib/pipeline/ingest";
import { processOcrRow } from "./process";
import { OcrFake } from "@/adapters/ocr/ocr.fake";
import type { Db } from "@/lib/db/types";
let db: Db;
let close: () => Promise<void>;
let rowId: string;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const [company] = await db.insert(clients).values({ cuit: "20123456786", razonSocial: "A", ptoVta: 1, condicionIva: "ri" }).returning();
  rowId = (await queueUpload(company!.id, [{ storageKey: "stored.jpg", image: new Uint8Array([0]) }], { db })).rows[0]!.id;
});
afterAll(async () => close());
it("claims concurrent OCR deliveries before reading the stored image", async () => {
  const ocr = { extract: vi.fn((image: Uint8Array) => new OcrFake().extract(image)) };
  const read = vi.fn(async () => new Uint8Array([0]));
  await Promise.all([processOcrRow(db, ocr, rowId, read), processOcrRow(db, ocr, rowId, read)]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(ocr.extract).toHaveBeenCalledTimes(1);
  expect((await db.select().from(ocrRows).where(eq(ocrRows.id, rowId)))[0]!.status).toBe("CONFIDENT");
});
