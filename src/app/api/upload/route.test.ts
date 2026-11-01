import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Thin route over already-tested services. We mock the session seam, DB, ingest
// and Inngest; the same-origin (CSRF) check and the upload guard run for real so
// the route-level security behaviours (401 unauth, 403 cross-origin) are proven.
vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return { ...actual, requireAccountantSession: vi.fn() };
});
const { testGetDb } = vi.hoisted(() => ({ testGetDb: vi.fn<() => import("@/lib/db/types").Db>() }));
vi.mock("@/lib/db/client", () => ({ getDb: testGetDb }));
vi.mock("@/lib/pipeline/ingest", () => ({ queueUpload: vi.fn() }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn() } }));
const storagePut = vi.fn();
const storageDelete = vi.fn();
vi.mock("@/adapters/storage/local-receipt-storage", async original => ({
  ...await original<typeof import("@/adapters/storage/local-receipt-storage")>(),
  LocalReceiptStorage: class { put = storagePut; delete = storageDelete; get = vi.fn(); },
}));

import {
  requireAccountantSession,
  UnauthorizedError,
} from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { queueUpload } from "@/lib/pipeline/ingest";
import { inngest } from "@/lib/inngest/client";
import { POST as uploadPOST } from "@/app/api/upload/route";
import { createTestDb } from "@/test-support/test-db";
import { clients } from "@/lib/db/schema";
import { listBatches, closeBatch } from "@/lib/batches/batches";
import { randomUUID } from "node:crypto";

describe("upload batch integration", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let company: string;
  let other: string;
  beforeAll(async () => {
    handle = await createTestDb();
    const records = await handle.db.insert(clients).values([
      { cuit: "20123456786", razonSocial: "First", ptoVta: 1, condicionIva: "ri" },
      { cuit: "30710145764", razonSocial: "Second", ptoVta: 1, condicionIva: "ri" },
    ]).returning();
    company = records[0]!.id;
    other = records[1]!.id;
  });
  afterAll(async () => { await handle.close(); });
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(requireAccountantSession).mockResolvedValue(undefined);
    testGetDb.mockReturnValue(handle.db);
    const actual = await vi.importActual<typeof import("@/lib/pipeline/ingest")>("@/lib/pipeline/ingest");
    vi.mocked(queueUpload).mockImplementation(actual.queueUpload);
    vi.mocked(inngest.send).mockResolvedValue({} as never);
  });
  let imageSequence = 0;
  async function upload(clientId: string, batchId?: string, batchName?: string) {
    const form = new FormData();
    form.set("clientId", clientId);
    if (batchId !== undefined) form.set("batchId", batchId);
    if (batchName !== undefined) form.set("batchName", batchName);
    form.append("photos", new File([new Uint8Array([0xff, 0xd8, 0xff, imageSequence++])], "synthetic.jpg", { type: "image/jpeg" }));
    return uploadPOST(new Request("http://app.test/api/upload", { method: "POST", headers: { host: "app.test" }, body: form }));
  }
  it("preserves old uploads and appends only to the selected open company batch", async () => {
    const first = await upload(company);
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody.rows).toHaveLength(1);
    const second = await upload(company);
    expect(second.status).toBe(201);
    expect((await second.json()).batchId).not.toBe(firstBody.batchId);
    const append = await upload(company, firstBody.batchId);
    expect(append.status).toBe(201);
    expect((await append.json()).batchId).toBe(firstBody.batchId);
    expect((await listBatches(handle.db)).find(batch => batch.id === firstBody.batchId)?.ticketCount).toBe(2);
    const before = await listBatches(handle.db);
    for (const [clientId, batchId, name, status, error] of [
      [other, firstBody.batchId, undefined, 409, "Batch belongs to another company"],
      [company, randomUUID(), undefined, 404, "Batch not found"],
      [company, "bad", undefined, 400, "batchId must be a valid UUID"],
      [company, undefined, "bad\nname", 400, "Invalid batch name"],
      [company, firstBody.batchId, "new name", 400, "Cannot name an existing batch during upload"],
    ] satisfies [string, string | undefined, string | undefined, number, string][]) {
      const response = await upload(clientId, batchId, name);
      expect(response.status).toBe(status);
      expect((await response.json()).error).toBe(error);
      expect(await listBatches(handle.db)).toEqual(before);
    }
    const empty = await queueUpload(company, [], { db: handle.db });
    await closeBatch(handle.db, empty.batchId);
    const closedBefore = await listBatches(handle.db);
    const rejected = await upload(company, empty.batchId);
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error).toBe("Batch is closed");
    expect(await listBatches(handle.db)).toEqual(closedBefore);
  });
});

function request(init?: { origin?: string; contentLength?: number }): Request {
  const headers = new Headers();
  headers.set("host", "app.example.com");
  if (init?.origin) headers.set("origin", init.origin);
  if (init?.contentLength !== undefined) {
    headers.set("content-length", String(init.contentLength));
  }
  return new Request("http://app.example.com/api/upload", {
    method: "POST",
    headers,
  });
}

describe("upload route — server-side auth (W1) + same-origin (W2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireAccountantSession).mockImplementation(async () => {
      throw new UnauthorizedError();
    });
  });

  it("W1: an unauthenticated upload gets 401 (no OCR cost, no rows)", async () => {
    const res = await uploadPOST(request());
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Authentication required");
    expect(getDb).not.toHaveBeenCalled();
    expect(queueUpload).not.toHaveBeenCalled();
    expect(inngest.send).not.toHaveBeenCalled();
  });

  it("W2: a cross-origin upload is rejected with 403 BEFORE auth", async () => {
    vi.mocked(requireAccountantSession).mockImplementation(async () => {});
    const res = await uploadPOST(
      request({ origin: "https://evil.example.net" }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("Cross-origin request rejected");
    // The origin check runs first: auth must never be reached.
    expect(requireAccountantSession).not.toHaveBeenCalled();
  });

  it("W2: a same-origin upload passes the origin gate (reaches auth → 401)", async () => {
    const res = await uploadPOST(
      request({ origin: "https://app.example.com" }),
    );
    // NOT 403 — the origin gate passed; the next gate (auth) denied.
    expect(res.status).toBe(401);
    expect(requireAccountantSession).toHaveBeenCalledTimes(1);
  });

  it("preserves committed rows and files when event dispatch fails", async () => {
    vi.mocked(requireAccountantSession).mockImplementation(async () => {});
    const handle = await createTestDb();
    testGetDb.mockReturnValue(handle.db);
    const [company] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Partial", ptoVta: 1, condicionIva: "ri" }).returning();
    const actual = await vi.importActual<typeof import("@/lib/pipeline/ingest")>("@/lib/pipeline/ingest");
    vi.mocked(queueUpload).mockImplementation(actual.queueUpload);
    vi.mocked(inngest.send).mockResolvedValueOnce({} as never).mockRejectedValueOnce(new Error("private path"));
    const form = new FormData();
    form.set("clientId", company!.id);
    form.append("photos", new File([new Uint8Array([0xff, 0xd8, 0xff, 1])], "receipt.jpg", { type: "image/jpeg" }));
    form.append("photos", new File([new Uint8Array([0xff, 0xd8, 0xff, 2])], "receipt-2.jpg", { type: "image/jpeg" }));
    const req = new Request("http://app.example.com/api/upload", { method: "POST", headers: { host: "app.example.com" }, body: form });

    const res = await uploadPOST(req);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/saved/i);
    expect(storageDelete).not.toHaveBeenCalled();
    expect(queueUpload).toHaveBeenCalledTimes(1);
    expect(inngest.send).toHaveBeenCalledTimes(2);
    await handle.close();
  });
});
