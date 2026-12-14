import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { ComprobanteEmissionDeps } from "./comprobante-emission-service";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { batches, clients, comprobantes, emissionRequests, invoices, ocrRows, photos } from "@/lib/db/schema";
import { materializeInvoice, markInvoiceReviewed, approveInvoice, rejectInvoice } from "@/lib/review/workflow";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { createEmissionRequest, dispatchEmissionRequest, executeEmissionRequest, getEmissionRequest, markEmissionAttemptFailed } from "./request-emission";
import { listReviewPage } from "@/lib/review/pagination";
import { listReviewInvoices } from "@/lib/review/read-model";
import { parseReviewQuery } from "@/lib/review/query";
import { registerGatewayEnvironment } from "./environment";

let handle: Awaited<ReturnType<typeof createTestDb>>;
let companyId: string;
const now = () => new Date("2026-10-29T12:00:00Z");
const env = { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" };
const gateway = new ArcaGatewayFake(undefined, now);
beforeAll(async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "true"); vi.stubEnv("ARCA_ENV", "homologacion");
  handle = await createTestDb();
  const [company] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", condicionIva: "exento", ptoVta: 1 }).returning();
  companyId = company!.id;
});
afterAll(async () => { await handle.close(); vi.unstubAllEnvs(); });
async function fixture(approve = true, existingBatchId?: string) {
  const db = handle.db;
  const batchId = existingBatchId ?? (await db.insert(batches).values({ clientId: companyId }).returning())[0]!.id;
  const [photo] = await db.insert(photos).values({ batchId, storageKey: "synthetic.png" }).returning();
  const [row] = await db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Product", amount: 10000, date: "2026-10-29" }, confidence: {}, status: "CORRECTED" }).returning();
  const invoice = await materializeInvoice(db, row!.id);
  if (approve) {
    await markInvoiceReviewed(db, invoice.id);
    await approveInvoice(db, gateway, invoice.id, now, undefined, "homologacion");
  }
  return { invoiceId: invoice.id, batchId, rowId: row!.id };
}
const deps = (): ComprobanteEmissionDeps => ({ db: handle.db, gateway, now, env, environment: "homologacion" });
it("approval is ready, request creation is durable and retries recover a failed dispatch without issuing", async () => {
  const row = await fixture();
  const requestId = randomUUID();
  const page = await listReviewPage(handle.db, parseReviewQuery({ batch: row.batchId, status: "ready" }));
  expect(page).toMatchObject({ total: 1, counts: { ready: 1, processing: 0 } });
  expect(await listReviewInvoices(handle.db, row.batchId)).toMatchObject([{ invoiceStatus: "APPROVED" }]);
  const request = await createEmissionRequest(handle.db, requestId, { invoiceId: row.invoiceId }, "homologacion");
  expect(request.invoiceIds).toEqual([row.invoiceId]);
  const send = vi.fn().mockRejectedValueOnce(new Error("offline"));
  expect(await dispatchEmissionRequest(handle.db, request.id, send, "homologacion")).toMatchObject({ dispatched: false });
  send.mockResolvedValueOnce(undefined);
  expect(await dispatchEmissionRequest(handle.db, request.id, send, "homologacion")).toMatchObject({ dispatched: true });
  expect(send).toHaveBeenLastCalledWith({ id: `${requestId}:${request.attempt}`, name: "emit/batch.requested", data: { requestId, attempt: request.attempt, idempotencyKey: `${requestId}:${request.attempt}` } });
  expect(await createEmissionRequest(handle.db, requestId, { invoiceId: row.invoiceId }, "homologacion")).toMatchObject({ id: requestId, invoiceIds: [row.invoiceId], attempt: request.attempt });
  expect(await handle.db.select().from(comprobantes)).toHaveLength(0);
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: row.batchId, status: "processing" }))).toMatchObject({ total: 1, counts: { ready: 0, processing: 1 } });
  expect(await listReviewInvoices(handle.db, row.batchId)).toMatchObject([{ invoiceStatus: "QUEUED", emissionRequestId: requestId }]);
});
it("binds a request key immutably and serializes overlapping ownership", async () => {
  const first = await fixture(); const second = await fixture();
  const requestId = randomUUID();
  await createEmissionRequest(handle.db, requestId, { invoiceId: first.invoiceId }, "homologacion");
  await expect(createEmissionRequest(handle.db, requestId, { invoiceId: second.invoiceId }, "homologacion")).rejects.toThrow("La solicitud ya pertenece a otra selección.");
  await expect(createEmissionRequest(handle.db, randomUUID(), { invoiceId: first.invoiceId }, "homologacion")).rejects.toThrow("El comprobante ya tiene una solicitud de emisión.");
  const concurrent = await Promise.allSettled([createEmissionRequest(handle.db, randomUUID(), { invoiceId: second.invoiceId }, "homologacion"), createEmissionRequest(handle.db, randomUUID(), { invoiceId: second.invoiceId }, "homologacion")]);
  expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
});
it("rejects batches with actionable unreviewed rows atomically, without changing invoices or counters", async () => {
  const row = await fixture(false);
  const requestId = randomUUID();
  const before = await listReviewPage(handle.db, parseReviewQuery({ batch: row.batchId }));
  const stored = await handle.db.select().from(invoices);
  await expect(createEmissionRequest(handle.db, requestId, { batchId: row.batchId }, "homologacion")).rejects.toThrow("El lote tiene comprobantes pendientes de aprobación.");
  expect(await getEmissionRequest(handle.db, requestId)).toBeNull();
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: row.batchId }))).toEqual(before);
  expect(await handle.db.select().from(invoices)).toEqual(stored);
});
it("issues only durable explicit selections, keeps canonical replay and exposes per-invoice results", async () => {
  const selected = await fixture(); const untouched = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { batchId: selected.batchId }, "homologacion");
  const result = await executeEmissionRequest(deps(), request.id, request.attempt);
  expect(result).toMatchObject([{ invoiceId: selected.invoiceId, outcome: "emitted" }]);
  expect(await executeEmissionRequest(deps(), request.id, request.attempt)).toEqual(result);
  expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ invoiceIds: [selected.invoiceId], outcomes: result });
  expect((await handle.db.select().from(comprobantes)).map(row => row.idempotencyKey)).toEqual([`invoice:${selected.invoiceId}:approve`]);
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: untouched.batchId, status: "ready" }))).toMatchObject({ total: 1 });
  await expect(executeEmissionRequest(deps(), randomUUID(), randomUUID())).rejects.toThrow("Solicitud de emisión inexistente.");
  await expect(executeEmissionRequest(deps(), request.id, randomUUID())).rejects.toThrow("Intento de emisión obsoleto.");
});
it("replays concurrent identical requests and keeps the frozen batch selection after new intake", async () => {
  const first = await fixture(); const second = await fixture(true, first.batchId);
  const requestId = randomUUID();
  const requests = await Promise.all([createEmissionRequest(handle.db, requestId, { batchId: first.batchId }, "homologacion"), createEmissionRequest(handle.db, requestId, { batchId: first.batchId }, "homologacion")]);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0]!.invoiceIds).toEqual([first.invoiceId, second.invoiceId].sort());
  const later = await fixture(false, first.batchId);
  const replay = await createEmissionRequest(handle.db, requestId, { batchId: first.batchId }, "homologacion");
  expect(replay.invoiceIds).toEqual(requests[0]!.invoiceIds);
  expect(replay.invoiceIds).not.toContain(later.invoiceId);
});
it("rejects a mixed ready/unreviewed batch without taking ownership of its approved rows", async () => {
  const ready = await fixture(); await fixture(false, ready.batchId);
  const requestId = randomUUID();
  const before = await listReviewPage(handle.db, parseReviewQuery({ batch: ready.batchId, status: "ready" }));
  await expect(createEmissionRequest(handle.db, requestId, { batchId: ready.batchId }, "homologacion")).rejects.toThrow("El lote tiene comprobantes pendientes de aprobación.");
  expect(await getEmissionRequest(handle.db, requestId)).toBeNull();
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: ready.batchId, status: "ready" }))).toEqual(before);
  expect(await createEmissionRequest(handle.db, randomUUID(), { invoiceId: ready.invoiceId }, "homologacion")).toMatchObject({ invoiceIds: [ready.invoiceId] });
});
it("emits a complete ready batch, excludes rejected and already-issued rows and retains individual results", async () => {
  const first = await fixture(); const second = await fixture(true, first.batchId);
  const rejected = await fixture(false, first.batchId); await rejectInvoice(handle.db, rejected.invoiceId, "Synthetic non-sale");
  const individual = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: first.invoiceId }, "homologacion");
  await executeEmissionRequest(deps(), individual.id, individual.attempt);
  const batch = await createEmissionRequest(handle.db, randomUUID(), { batchId: first.batchId }, "homologacion");
  expect(batch.invoiceIds).toEqual([second.invoiceId]);
  expect(await executeEmissionRequest(deps(), batch.id, batch.attempt)).toMatchObject([{ invoiceId: second.invoiceId, outcome: "emitted" }]);
  const page = await listReviewPage(handle.db, parseReviewQuery({ batch: first.batchId, status: "history" }));
  expect(page).toMatchObject({ total: 2, counts: { ready: 0, processing: 0, history: 2, rejected: 1 } });
  await expect(createEmissionRequest(handle.db, randomUUID(), { batchId: first.batchId }, "homologacion")).rejects.toThrow("No hay comprobantes pendientes de facturar en esta selección.");
});
it("persists snapshot failures and retries only failed rows under the original request and fiscal key", async () => {
  const first = await fixture(); const second = await fixture(true, first.batchId);
  const request = await createEmissionRequest(handle.db, randomUUID(), { batchId: first.batchId }, "homologacion");
  const [row] = await handle.db.select().from(ocrRows).where(eq(ocrRows.id, second.rowId));
  await handle.db.update(ocrRows).set({ fields: { ...row!.fields, name: "Changed after approval" } }).where(eq(ocrRows.id, second.rowId));
  const issued = vi.spyOn(gateway, "issueInvoice");
  const outcomes = await executeEmissionRequest(deps(), request.id, request.attempt);
  expect(outcomes).toEqual(expect.arrayContaining([expect.objectContaining({ invoiceId: first.invoiceId, outcome: "emitted" }), expect.objectContaining({ invoiceId: second.invoiceId, outcome: "failed_transient" })]));
  expect(issued).toHaveBeenCalledTimes(1);
  expect(await listReviewPage(handle.db, parseReviewQuery({ batch: first.batchId, status: "problems" }))).toMatchObject({ total: 1, counts: { history: 1, ready: 0 } });
  await handle.db.update(ocrRows).set({ fields: row!.fields }).where(eq(ocrRows.id, second.rowId));
  const retry = await createEmissionRequest(handle.db, request.id, { batchId: first.batchId }, "homologacion", true, env, request.attempt);
  expect(retry.id).toBe(request.id); expect(retry.invoiceIds).toEqual(request.invoiceIds); expect(retry.attempt).not.toBe(request.attempt);
  expect(retry.outcomes).toMatchObject([{ invoiceId: first.invoiceId, outcome: "emitted" }]);
  await expect(executeEmissionRequest(deps(), request.id, request.attempt)).rejects.toThrow("Intento de emisión obsoleto.");
  expect(await executeEmissionRequest(deps(), request.id, retry.attempt)).toEqual(expect.arrayContaining([expect.objectContaining({ invoiceId: first.invoiceId, outcome: "emitted" }), expect.objectContaining({ invoiceId: second.invoiceId, outcome: "emitted" })]));
  expect(issued).toHaveBeenCalledTimes(2);
  issued.mockRestore();
});
it("rejects an old checkpoint after explicit retry without overwriting the new queued attempt", async () => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  const [original] = await handle.db.select().from(ocrRows).where(eq(ocrRows.id, row.rowId));
  await handle.db.update(ocrRows).set({ fields: { ...original!.fields, name: "Changed" } }).where(eq(ocrRows.id, row.rowId));
  let release: (() => void) | undefined;
  let signal: (() => void) | undefined;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { signal = resolve; });
  const old = executeEmissionRequest(deps(), request.id, request.attempt, async (_id, operation) => { signal?.(); await hold; return operation(); });
  await reached;
  expect(await executeEmissionRequest(deps(), request.id, request.attempt)).toMatchObject([{ outcome: "failed_transient" }]);
  const retry = await createEmissionRequest(handle.db, request.id, { invoiceId: row.invoiceId }, "homologacion", true, env, request.attempt);
  release?.();
  await expect(old).rejects.toThrow("Intento de emisión obsoleto.");
  expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ attempt: retry.attempt, items: [{ state: "queued", result: null }], outcomes: [] });
});
it("rejects worker environment drift before any gateway activity", async () => {
  const first = await fixture(); await fixture(true, first.batchId);
  const request = await createEmissionRequest(handle.db, randomUUID(), { batchId: first.batchId }, "homologacion");
  const issue = vi.spyOn(gateway, "issueInvoice"); const head = vi.spyOn(gateway, "ultimoAutorizado");
  await expect(executeEmissionRequest({ ...deps(), env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "production", ARCA_PRODUCTION_PILOT_INVOICE_ID: first.invoiceId }, environment: "production" }, request.id, request.attempt)).rejects.toThrow("El entorno fiscal confirmado no coincide");
  expect(issue).not.toHaveBeenCalled(); expect(head).not.toHaveBeenCalled();
  expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ outcomes: [], items: [{ state: "queued" }, { state: "queued" }] });
  issue.mockRestore(); head.mockRestore();
});

it("still rejects every unselected ticket when a request matches production", async () => {
  const first = await fixture(); await fixture(true, first.batchId);
  const request = await createEmissionRequest(handle.db, randomUUID(), { batchId: first.batchId }, "homologacion");
  // Seed an invalid production batch that the public POST cannot create.
  await handle.db.update(emissionRequests).set({ confirmedEnvironment: "production" }).where(eq(emissionRequests.id, request.id));
  const issue = vi.spyOn(gateway, "issueInvoice"); const head = vi.spyOn(gateway, "ultimoAutorizado");
  try {
    await expect(executeEmissionRequest({ ...deps(), env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "production", ARCA_PRODUCTION_PILOT_INVOICE_ID: first.invoiceId }, environment: "production" }, request.id, request.attempt)).rejects.toThrow("El piloto productivo requiere el ticket revisado seleccionado.");
    expect(issue).not.toHaveBeenCalled(); expect(head).not.toHaveBeenCalled();
    expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ outcomes: [], items: [{ state: "queued" }, { state: "queued" }] });
  } finally { issue.mockRestore(); head.mockRestore(); }
});

it.each(["worker configuration", "persisted request"] as const)("rechecks %s inside a checkpoint before modifying an item or reserving", async change => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  const workerEnv = { ...env };
  const issue = vi.spyOn(gateway, "issueInvoice");
  const head = vi.spyOn(gateway, "ultimoAutorizado");
  try {
    await expect(executeEmissionRequest({ ...deps(), env: workerEnv }, request.id, request.attempt, async (_id, operation) => {
      if (change === "worker configuration") workerEnv.ARCA_ENV = "production";
      else await handle.db.update(emissionRequests).set({ confirmedEnvironment: "production" }).where(eq(emissionRequests.id, request.id));
      return operation();
    })).rejects.toThrow("El entorno fiscal confirmado no coincide");
    expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ attempt: request.attempt, items: request.items, outcomes: [] });
    expect(issue).not.toHaveBeenCalled(); expect(head).not.toHaveBeenCalled();
  } finally { issue.mockRestore(); head.mockRestore(); }
});

it("does not reserve or send if the worker environment changes during preflight", async () => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  const workerEnv = { ...env };
  const issue = vi.spyOn(gateway, "issueInvoice");
  const head = vi.spyOn(gateway, "ultimoAutorizado").mockImplementationOnce(async () => {
    workerEnv.ARCA_ENV = "production";
    return 1;
  });
  try {
    await expect(executeEmissionRequest({ ...deps(), env: workerEnv }, request.id, request.attempt)).rejects.toThrow("El entorno fiscal confirmado no coincide");
    const reservations = await handle.db.select().from(comprobantes).where(eq(comprobantes.idempotencyKey, `invoice:${row.invoiceId}:approve`));
    expect(reservations).toEqual([]);
    expect(issue).not.toHaveBeenCalled();
  } finally { issue.mockRestore(); head.mockRestore(); }
});

it("rejects the wrong registered gateway or an inconsistent dependency environment", async () => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  const wrongGateway = new ArcaGatewayFake(undefined, now);
  registerGatewayEnvironment(wrongGateway, "production");
  const issue = vi.spyOn(wrongGateway, "issueInvoice");
  const head = vi.spyOn(wrongGateway, "ultimoAutorizado");
  await expect(executeEmissionRequest({ ...deps(), gateway: wrongGateway }, request.id, request.attempt)).rejects.toThrow("El ambiente ARCA de la dependencia no coincide");
  await expect(executeEmissionRequest({ ...deps(), environment: "production" }, request.id, request.attempt)).rejects.toThrow("El ambiente ARCA de la dependencia no coincide");
  expect(issue).not.toHaveBeenCalled(); expect(head).not.toHaveBeenCalled();
  expect(await getEmissionRequest(handle.db, request.id)).toEqual(request);
});

it("keeps legacy requests readable but rejects worker, replay, retry and dispatch", async () => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  await handle.db.update(emissionRequests).set({ confirmedEnvironment: null }).where(eq(emissionRequests.id, request.id));
  const legacy = await getEmissionRequest(handle.db, request.id);
  expect(legacy).toMatchObject({ confirmedEnvironment: null, attempt: request.attempt });
  const send = vi.fn();
  const issue = vi.spyOn(gateway, "issueInvoice");
  const head = vi.spyOn(gateway, "ultimoAutorizado");
  try {
    await expect(executeEmissionRequest(deps(), request.id, request.attempt)).rejects.toThrow("no registra un entorno fiscal confirmado");
    await expect(createEmissionRequest(handle.db, request.id, { invoiceId: row.invoiceId }, "homologacion")).rejects.toMatchObject({ status: 409 });
    await expect(createEmissionRequest(handle.db, request.id, { invoiceId: row.invoiceId }, "homologacion", true, env, request.attempt)).rejects.toMatchObject({ status: 409 });
    await expect(dispatchEmissionRequest(handle.db, request.id, send, "homologacion")).rejects.toMatchObject({ status: 409 });
    expect(send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled(); expect(head).not.toHaveBeenCalled();
    expect(await getEmissionRequest(handle.db, request.id)).toEqual(legacy);
  } finally { issue.mockRestore(); head.mockRestore(); }
});
it("recovers an interrupted attempt and deduplicates concurrent retry intent using the observed attempt", async () => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  await dispatchEmissionRequest(handle.db, request.id, async () => undefined, "homologacion");
  await expect(executeEmissionRequest(deps(), request.id, request.attempt, async () => { throw new Error("Synthetic stopped worker"); })).rejects.toThrow("Synthetic stopped worker");
  const retry = () => createEmissionRequest(handle.db, request.id, { invoiceId: row.invoiceId }, "homologacion", true, env, request.attempt);
  await expect(retry()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("sigue programada") });
  expect((await getEmissionRequest(handle.db, request.id))?.attempt).toBe(request.attempt);
  await markEmissionAttemptFailed(handle.db, request.id, request.attempt);
  const attempts = await Promise.allSettled([retry(), retry()]);
  const succeeded = attempts.find(result => result.status === "fulfilled");
  const rejected = attempts.find(result => result.status === "rejected");
  expect(succeeded?.value.attempt).not.toBe(request.attempt);
  expect(rejected?.reason).toMatchObject({ status: 409, message: expect.stringContaining("obsoleto") });
  const current = succeeded!.value;
  expect(current.invoiceIds).toEqual([row.invoiceId]);
  await markEmissionAttemptFailed(handle.db, request.id, request.attempt);
  expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ attempt: current.attempt, failedAt: null, retryState: "schedule" });
  await expect(executeEmissionRequest(deps(), request.id, request.attempt)).rejects.toThrow("Intento de emisión obsoleto.");
  const issue = vi.spyOn(gateway, "issueInvoice");
  expect(await executeEmissionRequest(deps(), request.id, current.attempt)).toMatchObject([{ invoiceId: row.invoiceId, outcome: "emitted" }]);
  expect(issue).toHaveBeenCalledTimes(1);
  await expect(retry()).rejects.toMatchObject({ status: 409 });
  issue.mockRestore();
});
it("fences a stopped worker at reservation even if it resumes after the attempt rotates", async () => {
  const row = await fixture();
  const selection = { invoiceId: row.invoiceId };
  const request = await createEmissionRequest(handle.db, randomUUID(), selection, "homologacion");
  let release!: () => void;
  let reached!: () => void;
  const holding = new Promise<void>(resolve => { release = resolve; });
  const atHead = new Promise<void>(resolve => { reached = resolve; });
  const realHead = gateway.ultimoAutorizado.bind(gateway);
  const head = vi.spyOn(gateway, "ultimoAutorizado").mockImplementationOnce(async (...args) => {
    reached();
    await holding;
    return realHead(...args);
  });
  const issue = vi.spyOn(gateway, "issueInvoice");
  const old = executeEmissionRequest(deps(), request.id, request.attempt);
  const oldResult = expect(old).rejects.toThrow("Intento de emisión obsoleto.");
  try {
    await atHead;
    const retry = () => createEmissionRequest(handle.db, request.id, selection, "homologacion", true, env, request.attempt);
    await expect(retry()).rejects.toMatchObject({ status: 409 });
    await markEmissionAttemptFailed(handle.db, request.id, request.attempt);
    const current = await retry();
    release();
    await oldResult;
    expect(issue).not.toHaveBeenCalled();
    expect(await executeEmissionRequest(deps(), request.id, current.attempt)).toMatchObject([{ outcome: "emitted" }]);
    expect(issue).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await old.catch(() => {});
    head.mockRestore();
    issue.mockRestore();
  }
});
it("does not transfer a late dispatch acknowledgement to a replacement attempt", async () => {
  const row = await fixture();
  const selection = { invoiceId: row.invoiceId };
  const request = await createEmissionRequest(handle.db, randomUUID(), selection, "homologacion");
  let acknowledge!: () => void;
  let sent!: () => void;
  const delayed = new Promise<void>(resolve => { acknowledge = resolve; });
  const duringSend = new Promise<void>(resolve => { sent = resolve; });
  const dispatch = dispatchEmissionRequest(handle.db, request.id, () => { sent(); return delayed; }, "homologacion", env, request.attempt);
  const stale = expect(dispatch).rejects.toMatchObject({ status: 409, message: expect.stringContaining("obsoleto") });
  try {
    await duringSend;
    // Transport acknowledgement may still be in flight when the already-received
    // scheduler event terminates.
    await markEmissionAttemptFailed(handle.db, request.id, request.attempt);
    const replacement = await createEmissionRequest(handle.db, request.id, selection, "homologacion", true, env, request.attempt);
    acknowledge();
    await stale;
    expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ attempt: replacement.attempt, dispatchedAt: null, retryState: "schedule" });
  } finally { acknowledge(); await dispatch.catch(() => {}); }
});
it("canonical reservations serialize duplicate request execution without a second fiscal dispatch", async () => {
  const row = await fixture();
  const request = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: row.invoiceId }, "homologacion");
  const issued = vi.spyOn(gateway, "issueInvoice");
  const outcomes = await Promise.all([executeEmissionRequest(deps(), request.id, request.attempt), executeEmissionRequest(deps(), request.id, request.attempt)]);
  expect(outcomes.every(result => result.length === 1 && !result[0]!.outcome.startsWith("failed_"))).toBe(true);
  expect(issued).toHaveBeenCalledTimes(1);
  expect(await getEmissionRequest(handle.db, request.id)).toMatchObject({ items: [{ state: "completed", result: { invoiceId: row.invoiceId, outcome: "emitted" } }] });
  issued.mockRestore();
});
