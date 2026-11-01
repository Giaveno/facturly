import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { auditLog, batches, clients, ocrRows, photos } from "@/lib/db/schema";
import { queueUpload, processUpload } from "./ingest";
import { OcrFake } from "@/adapters/ocr/ocr.fake";
import type { Db } from "@/lib/db/types";

let db: Db;
let close: () => Promise<void>;
let company: string;
let other: string;
let serial = 0;
const image = (value: number) => ({ storageKey: `duplicate-${serial++}.jpg`, image: new Uint8Array([255, 216, 255, value]) });
async function snapshot() {
  return { batches: await db.select().from(batches), photos: await db.select().from(photos), rows: await db.select().from(ocrRows), audit: await db.select().from(auditLog) };
}
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const records = await db.insert(clients).values([
    { cuit: "20123456786", razonSocial: "A", ptoVta: 1, condicionIva: "ri" },
    { cuit: "30710145764", razonSocial: "B", ptoVta: 1, condicionIva: "ri" },
  ]).returning();
  company = records[0]!.id;
  other = records[1]!.id;
});
afterAll(async () => close());
it("rejects identical files within a request atomically", async () => {
  const before = await snapshot();
  await expect(queueUpload(company, [image(10), image(10)], { db })).rejects.toThrow("Identical file already uploaded for this company");
  expect(await snapshot()).toEqual(before);
});
it("rejects reupload across batches but permits identical bytes in another company", async () => {
  await queueUpload(company, [image(11)], { db });
  const before = await snapshot();
  await expect(queueUpload(company, [image(11)], { db })).rejects.toThrow("Identical file already uploaded for this company");
  expect(await snapshot()).toEqual(before);
  expect((await queueUpload(other, [image(11)], { db })).rows).toHaveLength(1);
});
it("concurrent identical uploads commit exactly one batch and row", async () => {
  const before = await snapshot();
  const result = await Promise.allSettled([queueUpload(company, [image(12)], { db }), queueUpload(company, [image(12)], { db })]);
  expect(result.filter(item => item.status === "fulfilled")).toHaveLength(1);
  const after = await snapshot();
  expect(after.rows.length).toBe(before.rows.length + 1);
  expect(after.photos.length).toBe(before.photos.length + 1);
  expect(after.batches.length).toBe(before.batches.length + 1);
  expect(after.audit).toEqual(before.audit);
});
it("retains synchronous fixture snapshots rather than treating fake OCR bytes as uploaded files", async () => {
  const result = await processUpload(company, [image(0), image(0)], { db, ocr: new OcrFake() });
  expect(result.rows).toHaveLength(2);
});
