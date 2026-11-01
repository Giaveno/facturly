import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDb } from "@/test-support/test-db";
import { auditLog, batches, clients, invoices, ocrDispatch, ocrRows, photos, receiptCleanup, uploadFingerprints } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { retryReceiptCleanup } from "@/lib/review/delete";
const state = vi.hoisted(() => ({ root: "", writes: 0, failAt: 0, failOwnedAt: 0, failDelete: false }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: vi.fn(async () => {}), isUnauthorizedError: () => false }));
const { testGetDb } = vi.hoisted(() => ({ testGetDb: vi.fn<() => import("@/lib/db/types").Db>() }));
vi.mock("@/lib/db/client", () => ({ getDb: testGetDb }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({})) } }));
vi.mock("@/adapters/storage/local-receipt-storage", async original => {
  const actual = await original<typeof import("@/adapters/storage/local-receipt-storage")>();
  return { ...actual, LocalReceiptStorage: class extends actual.LocalReceiptStorage {
    constructor() { super(state.root); }
    async put(key: string, bytes: Uint8Array, type: string) {
      if (++state.writes === state.failAt) throw new Error("Synthetic filesystem failure");
      await super.put(key, bytes, type);
      if (state.writes === state.failOwnedAt) throw new actual.ReceiptStorageWriteError(key);
    }
    async delete(key: string) {
      if (state.failDelete) throw new Error("Synthetic cleanup failure");
      return super.delete(key);
    }
  } };
});
import { inngest } from "@/lib/inngest/client";
import { LocalReceiptStorage } from "@/adapters/storage/local-receipt-storage";
import { POST } from "./route";
let db: Db;
let close: () => Promise<void>;
let company: string;
let other: string;
async function upload(values: number[], clientId = company) {
  const form = new FormData();
  form.set("clientId", clientId);
  for (const value of values) form.append("photos", new File([new Uint8Array([255, 216, 255, value])], "receipt.jpg", { type: "image/jpeg" }));
  return POST(new Request("https://app.test/api/upload", { method: "POST", body: form, headers: { host: "app.test", origin: "https://app.test" } }));
}
async function snapshot() {
  return { rows: await db.select().from(ocrRows), batches: await db.select().from(batches), photos: await db.select().from(photos), invoices: await db.select().from(invoices), audit: await db.select().from(auditLog), hashes: await db.select().from(uploadFingerprints), files: await readdir(state.root) };
}
beforeAll(async () => {
  state.root = await mkdtemp(join(tmpdir(), "facturly-upload-recovery-"));
  ({ db, close } = await createTestDb());
  testGetDb.mockReturnValue(db);
  const records = await db.insert(clients).values([
    { cuit: "20123456786", razonSocial: "A", ptoVta: 1, condicionIva: "ri" },
    { cuit: "30710145764", razonSocial: "B", ptoVta: 1, condicionIva: "ri" },
  ]).returning();
  company = records[0]!.id;
  other = records[1]!.id;
});
beforeEach(() => { state.writes = 0; state.failAt = 0; state.failOwnedAt = 0; state.failDelete = false; vi.mocked(inngest.send).mockClear(); });
afterAll(async () => { await close(); await rm(state.root, { recursive: true, force: true }); });
it("rejects intra-request identical files without rows, counters, audit or orphaned files", async () => {
  const before = await snapshot();
  const response = await upload([1, 1]);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Identical file already uploaded for this company", correlationId: expect.any(String) });
  expect(await snapshot()).toEqual(before);
  expect(inngest.send).not.toHaveBeenCalled();
});
it("rejects reupload across batches but preserves original storage and allows another company", async () => {
  expect((await upload([2])).status).toBe(201);
  const before = await snapshot();
  const response = await upload([2]);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Identical file already uploaded for this company", correlationId: expect.any(String) });
  expect(await snapshot()).toEqual(before);
  expect((await upload([2], other)).status).toBe(201);
});
it("concurrent identical requests leave one durable row and one owned file", async () => {
  const before = await snapshot();
  const responses = await Promise.all([upload([3]), upload([3])]);
  expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  const after = await snapshot();
  expect(after.rows.length).toBe(before.rows.length + 1);
  expect(after.batches.length).toBe(before.batches.length + 1);
  expect(after.files.length).toBe(before.files.length + 1);
  expect(after.audit).toEqual(before.audit);
});
it("compensates filesystem failure without deleting shared existing files", async () => {
  const before = await snapshot();
  state.failAt = 2;
  const response = await upload([4, 5]);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "Upload failed", correlationId: expect.any(String) });
  expect(await snapshot()).toEqual(before);
  expect(inngest.send).not.toHaveBeenCalled();
});
it("compensates a partially written file only when the adapter proves ownership", async () => {
  const before = await snapshot();
  state.failOwnedAt = 2;
  expect((await upload([10, 11])).status).toBe(500);
  expect(await snapshot()).toEqual(before);
});
it("retains failed compensation in the existing cleanup outbox", async () => {
  const before = await snapshot();
  state.failAt = 2;
  state.failDelete = true;
  expect((await upload([6, 7])).status).toBe(500);
  expect((await db.select().from(receiptCleanup)).filter(entry => !entry.completedAt)).toHaveLength(1);
  state.failDelete = false;
  expect(await retryReceiptCleanup(db, new LocalReceiptStorage())).toEqual({ completed: 1, pending: 0 });
  expect(await snapshot()).toEqual(before);
});
it("keeps a partially scheduled upload recoverable and rejects reupload", async () => {
  vi.mocked(inngest.send).mockResolvedValueOnce({ ids: [] }).mockRejectedValueOnce(new Error("offline"));
  const response = await upload([8, 9]);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Upload was saved, but processing could not be fully scheduled. Open Review to recover scheduling; do not upload it again.", correlationId: expect.any(String), saved: true, batchId: expect.any(String), rows: [{ id: expect.any(String), status: "PENDING", cuit: null }, { id: expect.any(String), status: "PENDING", cuit: null }] });
  const before = await snapshot();
  expect((await upload([8, 9])).status).toBe(409);
  expect(await snapshot()).toEqual(before);
  expect((await db.select().from(ocrDispatch)).filter(intent => !intent.sentAt)).toHaveLength(1);
});
