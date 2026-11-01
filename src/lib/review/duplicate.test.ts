import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { clients } from "@/lib/db/schema";
import { processUpload } from "@/lib/pipeline/ingest";
import { listReviewPage } from "./pagination";
import { parseReviewQuery } from "./query";
import type { Db } from "@/lib/db/types";
let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await createTestDb()); });
afterAll(async () => close());
it("warns on coincident ticket date/amount/identity without rejecting or merging different photos", async () => {
  const [a, b] = await db.insert(clients).values([
    { cuit: "20123456786", razonSocial: "A", ptoVta: 1, condicionIva: "ri" },
    { cuit: "30710145764", razonSocial: "B", ptoVta: 1, condicionIva: "ri" },
  ]).returning();
  const upload = async (company: string, name: string, date: string) => processUpload(company, [{ storageKey: `${name}.jpg`, image: new Uint8Array([0]) }], { db, ocr: { extract: async () => ({ fields: { name, date, amount: 100 }, confidence: { name: 1, date: 1, amount: 1 } }) } });
  const first = await upload(a!.id, "Ana", "2026-10-28");
  await upload(b!.id, "Ana", "2026-10-28");
  const page = async () => listReviewPage(db, parseReviewQuery({ company: a!.id }));
  expect((await page()).rows[0]).toMatchObject({ possibleDuplicate: false });
  await upload(a!.id, "Other identity", "2026-10-28");
  await upload(a!.id, "Ana", "2026-10-29");
  expect((await page()).rows.find(row => row.rowId === first.rows[0]!.id)).toMatchObject({ possibleDuplicate: false });
  await upload(a!.id, "Ana", "2026-10-28");
  const result = await page();
  expect(result.total).toBe(4);
  expect(result.rows.filter(row => "possibleDuplicate" in row && row.possibleDuplicate)).toHaveLength(2);
  expect(result.rows.every(row => row.invoiceStatus === "PENDING" && row.status === "CONFIDENT")).toBe(true);
});
