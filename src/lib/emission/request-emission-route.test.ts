import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import type { Db } from "@/lib/db/types";
import type { EmissionRequestEvent } from "./request-emission";
import { batches, clients, ocrRows, photos } from "@/lib/db/schema";
import { materializeInvoice, markInvoiceReviewed, approveInvoice } from "@/lib/review/workflow";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { UnauthorizedError } from "@/lib/auth/session";
import { batchEmissionRows, summarizeBatch } from "./batch-summary";
import { getEmissionRequest } from "./request-emission";
import { listReviewPage } from "@/lib/review/pagination";
import { parseReviewQuery } from "@/lib/review/query";

const seams = vi.hoisted(() => ({ db: vi.fn<() => Db>(), session: vi.fn<() => Promise<void>>(), send: vi.fn<(event: EmissionRequestEvent) => Promise<unknown>>() }));
vi.mock("@/lib/db/client", () => ({ getDb: seams.db }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: seams.send } }));
vi.mock("@/lib/auth/session", async original => ({ ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: seams.session }));
import { GET as invoiceGet, POST as invoicePost } from "@/app/api/invoices/[id]/emit/route";
import { POST as recover } from "@/app/api/batches/[id]/recover/route";
import { GET as batchGet, POST as batchPost } from "@/app/api/batches/[id]/emit/route";

let handle: Awaited<ReturnType<typeof createTestDb>>;
let companyId: string;
const now = () => new Date("2026-10-29T12:00:00Z");
const gateway = new ArcaGatewayFake(undefined, now);
beforeAll(async () => {
  handle = await createTestDb();
  const [company] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", condicionIva: "exento", ptoVta: 1 }).returning();
  companyId = company!.id;
});
afterAll(async () => { await handle.close(); vi.unstubAllEnvs(); });
beforeEach(() => {
  vi.clearAllMocks();
  seams.db.mockReturnValue(handle.db); seams.session.mockResolvedValue(undefined); seams.send.mockResolvedValue(undefined);
  vi.stubEnv("EMISSIONS_ENABLED", "true"); vi.stubEnv("ARCA_ENV", "homologacion"); vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", undefined);
});
async function fixture(approved = true) {
  const [batch] = await handle.db.insert(batches).values({ clientId: companyId }).returning();
  const [photo] = await handle.db.insert(photos).values({ batchId: batch!.id, storageKey: "synthetic.png" }).returning();
  const [row] = await handle.db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Product", amount: 10000, date: "2026-10-29" }, confidence: {}, status: "CORRECTED" }).returning();
  const invoice = await materializeInvoice(handle.db, row!.id);
  if (approved) {
    await markInvoiceReviewed(handle.db, invoice.id);
    await approveInvoice(handle.db, gateway, invoice.id, now, undefined, "homologacion");
  }
  return { invoiceId: invoice.id, batchId: batch!.id };
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (method: "GET" | "POST", body?: unknown, origin = "https://app.example.com") => new Request("https://app.example.com/api/test/emit", { method, headers: { host: "app.example.com", origin, "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
it("recovers only the confirmed paused batch once and never dispatches a retry", async () => {
  const { batchId } = await fixture();
  const requestId = randomUUID();
  await batchPost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId }), context(batchId));
  const initial = await getEmissionRequest(handle.db, requestId);
  expect(initial?.retryState).toBe("active");
  seams.send.mockClear();
  const body = { requestId, attempt: initial!.attempt, environment: "homologacion", confirmRecovery: true };
  const submit = (patch = {}, id = batchId) => recover(request("POST", { ...body, ...patch }), context(id));
  expect((await submit()).status).toBe(409);
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  expect((await recover(request("POST", body, "https://other.invalid"), context(batchId))).status).toBe(403);
  seams.session.mockRejectedValueOnce(new UnauthorizedError());
  expect((await submit()).status).toBe(401);
  expect((await submit({ confirmRecovery: false })).status).toBe(400);
  expect((await submit({}, randomUUID())).status).toBe(404);
  expect((await submit({ environment: "production" })).status).toBe(409);
  expect((await submit({ attempt: randomUUID() })).status).toBe(409);
  const results = await Promise.all([submit(), submit()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await results.find(r => r.ok)!.json()).toEqual({ pending: 1, recovered: 0, rejected: 0, unresolved: 0 });
  expect(await getEmissionRequest(handle.db, requestId)).toMatchObject({ retryState: "retry", invoiceIds: initial!.invoiceIds });
  expect(seams.send).not.toHaveBeenCalled();
});

const endpoints = [
  { name: "invoice POST", handler: invoicePost, method: "POST" },
  { name: "invoice GET", handler: invoiceGet, method: "GET" },
  { name: "batch POST", handler: batchPost, method: "POST" },
  { name: "batch GET", handler: batchGet, method: "GET" },
] satisfies { name: string; handler: typeof invoicePost; method: "GET" | "POST" }[];
it.each(endpoints)("$name rejects malformed IDs before DB access", async ({ handler, method }) => {
  const response = await handler(request(method), context("bad"));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Identificador inválido.", correlationId: expect.any(String) });
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.session).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it.each(endpoints)("$name preserves real same-origin enforcement", async ({ handler, method }) => {
  const response = await handler(request(method, {}, "https://attacker.invalid"), context(randomUUID()));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "Cross-origin request rejected", correlationId: expect.any(String) });
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.session).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it.each(endpoints)("$name denies unauthenticated requests before DB access", async ({ handler, method }) => {
  seams.session.mockRejectedValueOnce(new UnauthorizedError());
  const response = await handler(request(method), context(randomUUID()));
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: "Authentication required", correlationId: expect.any(String) });
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it.each([{}, { confirmed: false, requestId: randomUUID() }, { confirmed: true }, { confirmed: true, requestId: "bad" }, { confirmed: true, requestId: randomUUID(), retry: "yes" }, { confirmed: true, requestId: randomUUID(), retry: true }, { confirmed: true, requestId: randomUUID(), retry: true, attempt: "bad" }])("requires explicit confirmation and a valid request identifier: %j", async body => {
  const response = await invoicePost(request("POST", body), context(randomUUID()));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Se requiere confirmar la emisión y un identificador de solicitud.", correlationId: expect.any(String) });
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it("preserves the disabled-emission gate without creating requests", async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const response = await batchPost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId: randomUUID() }), context(randomUUID()));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "La emisión está deshabilitada en este servidor (configuración)", code: "EMISSIONS_DISABLED", correlationId: expect.any(String) });
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it("keeps selected-production admission unchanged and leaves rejected work ready", async () => {
  const row = await fixture(); const requestId = randomUUID();
  const before = await listReviewPage(handle.db, parseReviewQuery({ batch: row.batchId, status: "ready" }));
  vi.stubEnv("ARCA_ENV", "production"); vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", randomUUID());
  const response = await invoicePost(request("POST", { confirmed: true, confirmedEnvironment: "production", requestId }), context(row.invoiceId));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "El piloto productivo requiere el ticket revisado seleccionado.", correlationId: expect.any(String) });
  expect(seams.send).not.toHaveBeenCalled(); expect(await getEmissionRequest(handle.db, requestId)).toBeNull();
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: row.batchId, status: "ready" }))).toEqual(before);
});
it("persists individual requests, reports dispatch failure and recovers the identical event through replay", async () => {
  const row = await fixture(); const requestId = randomUUID(); const body = { confirmed: true, confirmedEnvironment: "homologacion", requestId };
  seams.send.mockRejectedValueOnce(new Error("Synthetic dispatch failure"));
  const first = await invoicePost(request("POST", body), context(row.invoiceId));
  expect(first.status).toBe(202);
  const saved = await first.json();
  expect(saved).toMatchObject({ dispatched: false, request: { id: requestId, scope: `invoice:${row.invoiceId}`, invoiceIds: [row.invoiceId], outcomes: [], retryState: "schedule" } });
  const retryBody = { ...body, retry: true, attempt: saved.request.attempt };
  const second = await invoicePost(request("POST", retryBody), context(row.invoiceId));
  expect(second.status).toBe(202); expect(await second.json()).toMatchObject({ dispatched: true, request: { id: requestId } });
  expect(seams.send).toHaveBeenCalledTimes(2);
  expect(seams.send.mock.calls[0]).toEqual(seams.send.mock.calls[1]);
  expect(seams.send.mock.calls[0]?.[0].data).not.toHaveProperty("invoiceIds");
  const response = await invoiceGet(request("GET"), context(row.invoiceId));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ requests: [{ id: requestId, items: [{ invoiceId: row.invoiceId, state: "queued", result: null }] }] });
  const conflict = await invoicePost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId: randomUUID() }), context(row.invoiceId));
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({ error: "El comprobante ya tiene una solicitud de emisión.", requestId, correlationId: expect.any(String) });
  const retry = await invoicePost(request("POST", retryBody), context(row.invoiceId));
  expect(retry.status).toBe(409);
  const retried = await getEmissionRequest(handle.db, requestId);
  expect(retried).toMatchObject({ attempt: saved.request.attempt, invoiceIds: [row.invoiceId], retryState: "active" });
  const replay = await invoicePost(request("POST", body), context(row.invoiceId));
  expect(replay.status).toBe(202);
  expect(seams.send).toHaveBeenCalledTimes(2);
});
it("totals 500 approved invoices independently of page order and excludes completed and rejected items", async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const { batchId } = await fixture();
  const [template] = await batchEmissionRows(handle.db, batchId);
  const rows = Array.from({ length: 500 }, (_, index) => ({
    ...template!, invoiceId: randomUUID(), type: index < 200 ? 1 : index < 400 ? 6 : 11,
    net: 10000, tax: index < 400 ? 2100 : 0, total: index < 400 ? 12100 : 10000,
  }));
  const summary = summarizeBatch([...rows, { ...template!, status: "REJECTED" }, { ...template!, fiscalState: "aprobado" }]);
  expect(summary).toMatchObject({ approved: 500, pending: 0, types: { A: 200, B: 200, C: 100 },
    amounts: { net: 5000000, tax: 840000, total: 5840000 } });
  expect(summarizeBatch(rows.reverse()).binding).toBe(summary.binding);
  expect(seams.send).not.toHaveBeenCalled();
});

it("shows the whole batch while disabled and rejects a stale selection before scheduling", async () => {
  const approved = await fixture();
  const query = () => batchGet(new Request("https://app.example.com/api/test/emit?summary=1", {
    headers: { host: "app.example.com", origin: "https://app.example.com" },
  }), context(approved.batchId));
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const view = await (await query()).json();
  expect(view).toMatchObject({ enabled: false, requests: [], summary: {
    approved: 1, pending: 0, issuer: "Synthetic", issuerCuit: "20123456786", pointOfSale: 1,
    types: { A: 0, B: 0, C: 1 }, amounts: { net: 10000, tax: 0, total: 10000 },
  } });
  const [photo] = await handle.db.insert(photos).values({ batchId: approved.batchId, storageKey: "other.png" }).returning();
  const [row] = await handle.db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Other", amount: 20000, date: "2026-10-29" }, confidence: {}, status: "CORRECTED" }).returning();
  expect(await (await query()).json()).toMatchObject({ summary: { pending: 1, approved: 1 } });
  const invoice = await materializeInvoice(handle.db, row!.id);
  await markInvoiceReviewed(handle.db, invoice.id);
  await approveInvoice(handle.db, gateway, invoice.id, now, undefined, "homologacion");
  const requestId = randomUUID();
  const submit = () => batchPost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId, batchBinding: view.summary.binding }), context(approved.batchId));
  expect((await submit()).status).toBe(503);
  vi.stubEnv("EMISSIONS_ENABLED", "true");
  const response = await submit();
  expect(response.status).toBe(409);
  expect((await response.json()).error).toContain("Cambió el lote");
  expect(await getEmissionRequest(handle.db, requestId)).toBeNull();
  expect(seams.send).not.toHaveBeenCalled();
});

it("rejects an unapproved batch without writes or dispatch, then exposes one explicit approved-batch request", async () => {
  const unapproved = await fixture(false); const rejectedId = randomUUID();
  const before = await listReviewPage(handle.db, parseReviewQuery({ batch: unapproved.batchId }));
  const rejected = await batchPost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId: rejectedId }), context(unapproved.batchId));
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toEqual({ error: "El lote tiene comprobantes pendientes de aprobación.", correlationId: expect.any(String) });
  expect(await getEmissionRequest(handle.db, rejectedId)).toBeNull(); expect(seams.send).not.toHaveBeenCalled();
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: unapproved.batchId }))).toEqual(before);
  const approved = await fixture(); const requestId = randomUUID();
  const accepted = await batchPost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId }), context(approved.batchId));
  expect(accepted.status).toBe(202);
  expect(await accepted.json()).toMatchObject({ dispatched: true, request: { id: requestId, scope: `batch:${approved.batchId}`, invoiceIds: [approved.invoiceId] } });
  const status = await batchGet(request("GET"), context(approved.batchId));
  expect(status.status).toBe(200); expect(await status.json()).toMatchObject({ requests: [{ id: requestId }] });
  const unrelated = await batchGet(request("GET"), context(unapproved.batchId));
  expect(unrelated.status).toBe(200); expect(await unrelated.json()).toEqual({ requests: [] });
});

it.each([undefined, null, "produccion", "HOMOLOGACION", " production "])("rejects noncanonical confirmation %s before DB access or dispatch", async confirmedEnvironment => {
  const requestId = randomUUID();
  const response = await invoicePost(request("POST", { confirmed: true, confirmedEnvironment, requestId }), context(randomUUID()));
  expect(response.status).toBe(400);
  expect(seams.db).not.toHaveBeenCalled();
  expect(seams.send).not.toHaveBeenCalled();
  expect(await getEmissionRequest(handle.db, requestId)).toBeNull();
});

it("refuses a stale homologation confirmation after switching to production", async () => {
  const row = await fixture();
  const requestId = randomUUID();
  vi.stubEnv("ARCA_ENV", "production");
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", row.invoiceId);
  const response = await invoicePost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId }), context(row.invoiceId));
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining("El entorno fiscal confirmado no coincide") });
  expect(seams.db).not.toHaveBeenCalled();
  expect(seams.send).not.toHaveBeenCalled();
  expect(await getEmissionRequest(handle.db, requestId)).toBeNull();
});

it.each([undefined, "other"])("does not assume homologation for server environment %s", async configuredEnvironment => {
  const requestId = randomUUID();
  vi.stubEnv("ARCA_ENV", configuredEnvironment);
  const response = await invoicePost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId }), context(randomUUID()));
  expect(response.status).toBe(409);
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});

it("never replaces the stored environment on retry or replay", async () => {
  const row = await fixture();
  const requestId = randomUUID();
  expect((await invoicePost(request("POST", { confirmed: true, confirmedEnvironment: "homologacion", requestId }), context(row.invoiceId))).status).toBe(202);
  const original = await getEmissionRequest(handle.db, requestId);
  expect(original).toMatchObject({ confirmedEnvironment: "homologacion" });
  seams.send.mockClear();
  vi.stubEnv("ARCA_ENV", "production");
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", row.invoiceId);
  for (const retry of [false, true]) {
    const response = await invoicePost(request("POST", { confirmed: true, confirmedEnvironment: "production", requestId, retry, attempt: original!.attempt }), context(row.invoiceId));
    expect(response.status).toBe(409);
  }
  expect(seams.send).not.toHaveBeenCalled();
  expect(await getEmissionRequest(handle.db, requestId)).toEqual(original);
});

it("requires both operator checks before scheduling a production batch", async () => {
  const binding = "b".repeat(64);
  vi.stubEnv("ARCA_ENV", "production");
  vi.stubEnv("ARCA_PRODUCTION_BATCH_REVIEW", "true");
  vi.stubEnv("ARCA_PRODUCTION_BATCH_BINDING", binding);
  seams.send.mockClear();
  try {
    for (const checks of [{}, { checkedIssuer: true }, { checkedSales: true }]) {
      const response = await batchPost(request("POST", { requestId: randomUUID(), confirmed: true,
        confirmedEnvironment: "production", batchBinding: binding, ...checks }), context(randomUUID()));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/punto de venta/);
    }
    expect(seams.send).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});
