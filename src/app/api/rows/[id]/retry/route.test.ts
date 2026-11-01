import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createApprovalSnapshot, parseApprovalSnapshot } from "@/domain/approval-snapshot";
import { materializeInvoice } from "@/lib/review/workflow";
import { createTestDb } from "@/test-support/test-db";
import { auditLog, batches, clients, invoices, ocrRows, photos, ocrDispatch, comprobantes, issuedInvoices, uploadFingerprints } from "@/lib/db/schema";
import { queueUpload } from "@/lib/pipeline/ingest";
import type { Db } from "@/lib/db/types";
vi.mock("@/lib/auth/session", async original => ({ ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: vi.fn() }));
const { testGetDb } = vi.hoisted(() => ({ testGetDb: vi.fn<() => import("@/lib/db/types").Db>() }));
vi.mock("@/lib/db/client", () => ({ getDb: testGetDb }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn(async () => ({})) } }));
import { requireAccountantSession, UnauthorizedError } from "@/lib/auth/session";
import { inngest } from "@/lib/inngest/client";
import { POST } from "./route";
let db: Db;
let close: () => Promise<void>;
let rowId: string;
function request(origin = "http://localhost") { return new Request("http://localhost/api", { method: "POST", headers: { origin, host: "localhost", "x-forwarded-proto": "http" } }); }
function params(id = rowId) { return { params: Promise.resolve({ id }) }; }
async function snapshot() {
  return { rows: await db.select().from(ocrRows), photos: await db.select().from(photos), batches: await db.select().from(batches), invoices: await db.select().from(invoices), audit: await db.select().from(auditLog), dispatch: await db.select().from(ocrDispatch), fiscal: await db.select().from(comprobantes), reservations: await db.select().from(issuedInvoices), fingerprints: await db.select().from(uploadFingerprints), companies: await db.select().from(clients) };
}
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  testGetDb.mockReturnValue(db);
  const [company] = await db.insert(clients).values({ cuit: "20123456786", razonSocial: "A", ptoVta: 1, condicionIva: "ri" }).returning();
  rowId = (await queueUpload(company!.id, [{ storageKey: "stored.jpg", image: new Uint8Array([0]) }], { db })).rows[0]!.id;
});
afterAll(async () => close());
it.each([
  ["invalid", "http://localhost", false, 400, "Invalid row id"],
  ["existing", "http://evil.test", false, 403, "Cross-origin request rejected"],
  ["existing", "http://localhost", false, 401, "Authentication required"],
  ["00000000-0000-4000-8000-000000000000", "http://localhost", true, 404, "Ticket not found"],
])("rejects %s/%s/%s with no writes or dispatch", async (id, origin, authenticated, status, error) => {
  vi.mocked(requireAccountantSession).mockImplementation(async () => { if (!authenticated) throw new UnauthorizedError(); });
  vi.mocked(inngest.send).mockClear();
  const before = await snapshot();
  const response = await POST(request(origin), params(id === "existing" ? rowId : id));
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error, correlationId: expect.any(String) });
  expect(await snapshot()).toEqual(before);
  expect(inngest.send).not.toHaveBeenCalled();
});
it("guards a real materialized PENDING invoice carrying only an approval snapshot without changing any stored state", async () => {
  const [company] = await db.select().from(clients);
  const uploaded = await queueUpload(company!.id, [{ storageKey: "snapshot-only.jpg", image: new Uint8Array([255, 216, 255, 24]) }], { db });
  const id = uploaded.rows[0]!.id;
  await db.update(ocrRows).set({ status: "FAILED", error: "Synthetic extraction failure", fields: { name: "Snapshot recipient", date: "2026-10-28", amount: 12100 }, taxRate: 21 }).where(eq(ocrRows.id, id));
  const invoice = await materializeInvoice(db, id);
  expect(invoice.status).toBe("PENDING");
  const [row] = await db.select().from(ocrRows).where(eq(ocrRows.id, id));
  const approvalSnapshot = createApprovalSnapshot(row!, company!, "homologacion");
  expect(parseApprovalSnapshot(approvalSnapshot)).toEqual(approvalSnapshot);
  await db.update(invoices).set({ approvalSnapshot }).where(eq(invoices.id, invoice.id));
  const before = await snapshot();
  expect(before.fingerprints).toHaveLength(1);
  for (const attempt of [
    { origin: "http://evil.test", authenticated: true, status: 403, error: "Cross-origin request rejected" },
    { origin: "http://localhost", authenticated: false, status: 401, error: "Authentication required" },
    { origin: "http://localhost", authenticated: true, status: 409, error: "OCR retry is not available for this ticket" },
  ]) {
    vi.mocked(requireAccountantSession).mockClear();
    vi.mocked(requireAccountantSession).mockImplementation(async () => { if (!attempt.authenticated) throw new UnauthorizedError(); });
    vi.mocked(inngest.send).mockClear();
    const response = await POST(request(attempt.origin), params(id));
    expect(response.status).toBe(attempt.status);
    expect(await response.json()).toEqual({ error: attempt.error, correlationId: expect.any(String) });
    if (attempt.status === 403) expect(requireAccountantSession).not.toHaveBeenCalled();
    expect(inngest.send).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
    const [original] = await db.select().from(invoices).where(eq(invoices.id, invoice.id));
    expect(original).toMatchObject({ ocrRowId: id, status: "PENDING", approvalSnapshot });
  }
});
it("recovers the exact persisted row repeatedly, without reupload or materialization", async () => {
  vi.mocked(requireAccountantSession).mockResolvedValue();
  const before = await snapshot();
  for (let i = 0; i < 2; i++) {
    const response = await POST(request(), params());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rowId, status: "PENDING" });
  }
  const after = await snapshot();
  expect({ ...after, dispatch: before.dispatch }).toEqual(before);
  expect(after.dispatch).toHaveLength(before.dispatch.length);
  expect(after.dispatch.find(intent => intent.rowId === rowId)!.attempt).toBe(before.dispatch.find(intent => intent.rowId === rowId)!.attempt);
  expect(after.dispatch.find(intent => intent.rowId === rowId)!.sentAt).not.toBeNull();
  expect(after.dispatch.filter(intent => intent.rowId !== rowId)).toEqual(before.dispatch.filter(intent => intent.rowId !== rowId));
  expect(inngest.send).toHaveBeenCalledWith({ id: expect.any(String), name: "ocr/row.pending", data: { rowId, attempt: expect.any(String) } });
});
