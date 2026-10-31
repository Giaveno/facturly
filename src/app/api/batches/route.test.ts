import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { clients } from "@/lib/db/schema";
import { queueUpload } from "@/lib/pipeline/ingest";
import { listBatches } from "@/lib/batches/batches";
vi.mock("@/lib/auth/session", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/auth/session")>(), requireAccountantSession: vi.fn() }));
const { testGetDb } = vi.hoisted(() => ({ testGetDb: vi.fn<() => import("@/lib/db/types").Db>() }));
vi.mock("@/lib/db/client", () => ({ getDb: testGetDb }));
import { requireAccountantSession, UnauthorizedError } from "@/lib/auth/session";
import { GET, POST } from "./route";

describe("batch API", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let id: string;
  beforeAll(async () => {
    handle = await createTestDb();
    testGetDb.mockReturnValue(handle.db);
    const [company] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", ptoVta: 1, condicionIva: "ri" }).returning();
    id = (await queueUpload(company!.id, [], { db: handle.db })).batchId;
  });
  afterAll(async () => { await handle.close(); });
  function request(body: unknown, origin = "https://app.test") {
    return new Request("http://app.test/api/batches", { method: "POST", headers: { host: "app.test", origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  }
  it("enforces auth and origin without changing records", async () => {
    const before = await listBatches(handle.db);
    vi.mocked(requireAccountantSession).mockRejectedValueOnce(new UnauthorizedError());
    expect((await GET()).status).toBe(401);
    expect((await POST(request({ id, action: "close" }, "http://evil.test"))).status).toBe(403);
    expect(await listBatches(handle.db)).toEqual(before);
  });
  it("rejects unfinished closure with exact status and leaves stored counts unchanged", async () => {
    const company = (await listBatches(handle.db))[0]!.clientId;
    const batch = await queueUpload(company, [{ storageKey: "synthetic.jpg", image: new Uint8Array([0]) }], { db: handle.db });
    const before = await listBatches(handle.db);
    const response = await POST(request({ id: batch.batchId, action: "close" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Batch still has unfinished work" });
    expect(await listBatches(handle.db)).toEqual(before);
    const listing = await GET();
    expect(listing.status).toBe(200);
    expect(await listing.json()).toEqual(JSON.parse(JSON.stringify(before)));
  });
  it("lists, renames and closes with exact errors and unchanged rejected state", async () => {
    expect((await GET()).status).toBe(200);
    const before = await listBatches(handle.db);
    for (const [body, status, error] of [
      [{ id: "bad", action: "close" }, 400, "id must be a valid UUID"],
      [{ id, action: "rename", name: "" }, 400, "Invalid batch name"],
      [{ id: randomUUID(), action: "close" }, 404, "Batch not found"],
      [{ id, action: "unknown" }, 400, "Invalid batch action"],
    ] satisfies [unknown, number, string][]) {
      const response = await POST(request(body));
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
      expect(await listBatches(handle.db)).toEqual(before);
    }
    expect((await POST(request({ id, action: "rename", name: "Named batch" }))).status).toBe(200);
    expect((await POST(request({ id, action: "close" }))).status).toBe(200);
    expect((await listBatches(handle.db)).find(batch => batch.id === id)).toMatchObject({ id, name: "Named batch", closed: true, ticketCount: 0 });
  });
});
