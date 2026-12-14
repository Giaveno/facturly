import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import type { Db } from "@/lib/db/types";
import { clients, excelInvoiceRows, invoiceImportReceipts, invoices, photos, ocrRows, auditLog, emissionRequests } from "@/lib/db/schema";
import { UnauthorizedError } from "@/lib/auth/session";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { listReviewInvoices } from "@/lib/review/read-model";
import { executeEmissionRequest, getEmissionRequest } from "@/lib/emission/request-emission";
import { registerGatewayEnvironment } from "@/lib/emission/environment";
const seams = vi.hoisted(() => ({ db: vi.fn<() => Db>(), session: vi.fn<() => Promise<void>>(), gateway: vi.fn(), send: vi.fn() }));
const registry = vi.hoisted(() => ({ certificate: vi.fn(), lookup: vi.fn() }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: registry.certificate }));
vi.mock("@/lib/padron/lookup", () => ({ createPadronLookup: () => registry.lookup }));
vi.mock("@/lib/db/client", () => ({ getDb: seams.db }));
vi.mock("@/lib/auth/session", async original => ({ ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: seams.session }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: seams.gateway }));
vi.mock("@/lib/inngest/client", async original => {
  const { inngest } = await original<typeof import("@/lib/inngest/client")>();
  // Keep the real SDK function definitions, but never send a network event.
  inngest.send = seams.send;
  return { inngest };
});
import { emitBatchJob } from "@/jobs/emit";
import { recoverStuckEmissionsJob } from "@/jobs/recover";
import { POST as correctExcel, DELETE as deleteExcel } from "@/app/api/invoices/[id]/excel-source/route";
import { GET as template } from "./template/route";
import { POST as preview } from "./preview/route";
import { POST as confirm } from "./confirm/route";
import { GET as invoiceStatus, POST as emitInvoice } from "@/app/api/invoices/[id]/emit/route";
import { GET as batchStatus, POST as emitBatch } from "@/app/api/batches/[id]/emit/route";
let handle: Awaited<ReturnType<typeof createTestDb>>;
let clientId: string;
const now = () => new Date();
const gateway = new ArcaGatewayFake(undefined, now);
const issue = vi.spyOn(gateway, "issueInvoice");
const inlineSteps = { run: async (_id: string, operation: () => Promise<unknown>) => operation() };
function runJob(job: unknown, event?: unknown) {
  return (job as { fn: (ctx: unknown) => Promise<unknown> }).fn({ event, step: inlineSteps });
}
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit" }).format(now());
const context = (id: string) => ({ params: Promise.resolve({ id }) });
function workbook(prefix: string, count = 1) {
  return generateInvoiceTemplate(Array.from({ length: count }, (_, index) => [`${prefix}-${index}`, today(), "Consumidor final", "", "", `Real item ${index}`, index % 2 ? 2 : 1, "2", "50.00", "100.00", "", ...(index % 2 ? [today(), today(), today()] : ["", "", ""])]));
}
function upload(mode: string, bytes: Uint8Array, binding?: string, origin = "https://app.example.com", company = clientId, overrides?: unknown, selection?: unknown, expectedConditions?: unknown) {
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(bytes)]), "synthetic.xlsx");
  if (binding) { form.append("binding", binding); form.append("confirmed", "true"); }
  if (overrides !== undefined) form.append("overrides", JSON.stringify(overrides));
  if (expectedConditions) form.append("expectedConditions", JSON.stringify(expectedConditions));
  if (selection !== undefined) form.append("selection", JSON.stringify(selection));
  return new Request(`https://app.example.com/api/invoice-import/${mode}?clientId=${company}`, { method: "POST", headers: { host: "app.example.com", origin }, body: form });
}
function action(body?: unknown, method = "POST") {
  return new Request("https://app.example.com/api/test", { method, headers: { host: "app.example.com", origin: "https://app.example.com", "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}) });
}
async function stored() {
  return { invoices: await handle.db.select().from(invoices), sources: await handle.db.select().from(excelInvoiceRows), receipts: await handle.db.select().from(invoiceImportReceipts), photos: await handle.db.select().from(photos), ocr: await handle.db.select().from(ocrRows), audit: await handle.db.select().from(auditLog), requests: await handle.db.select().from(emissionRequests) };
}
beforeAll(async () => {
  handle = await createTestDb();
  const [client] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", condicionIva: "exento", ptoVta: 1 }).returning();
  clientId = client!.id;
});
beforeEach(() => {
  vi.clearAllMocks();
  registry.certificate.mockResolvedValue(null);
  seams.db.mockReturnValue(handle.db); seams.session.mockResolvedValue(undefined); seams.gateway.mockReturnValue(gateway); seams.send.mockResolvedValue(undefined);
  vi.stubEnv("ARCA_ENV", "homologacion"); vi.stubEnv("EMISSIONS_ENABLED", "true");
});
afterAll(async () => { await handle.close(); vi.unstubAllEnvs(); });
it("authenticates scoped template downloads and sets private XLSX headers", async () => {
  const response = await template(new Request(`https://app.example.com/api/invoice-import/template?clientId=${clientId}`));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toBe("attachment; filename=plantilla-facturas.xlsx");
  expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  const missing = await template(new Request(`https://app.example.com/api/invoice-import/template?clientId=${randomUUID()}`));
  expect(missing.status).toBe(404);
});
it("streams progress, fills blanks, compares names and retries only unresolved recipients", async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const sale = (id: string, cuit: string, name: string, date = today()) =>
    [id, date, "Identificado", name, cuit, "Item", 1, 1, "100", "100", ""];
  const bytes = generateInvoiceTemplate([
    sale("empty", "20123456786", ""),
    sale("same", "20123456786", "pérez, ana"),
    sale("different", "20123456786", "Otra empresa", "2020-01-01"),
    sale("failed", "30710145764", "Test"),
  ]);
  const id = randomUUID();
  async function run() {
    const request = upload("preview", bytes);
    request.headers.set("accept", "application/x-ndjson");
    request.headers.set("X-Preview-Id", id);
    const response = await preview(request);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
    const result = events.pop().preview;
    return { events, result };
  }
  registry.certificate.mockResolvedValue({ fingerprint: "synthetic" });
  registry.lookup.mockResolvedValueOnce({ reason: "explicit_tax", condition: "ri", razonSocial: "Ana Perez" })
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({ reason: "explicit_tax", condition: "exento", razonSocial: "Test" });
  const first = await run();
  expect(first.events.map(event => event.done)).toEqual([0, 1, 2]);
  expect(first.result.filled).toEqual([3]);
  expect(first.result.originalDrafts[0].recipientName).toBe("");
  expect(first.result.rows[0].recipientName).toBe("Ana Perez");
  expect(first.result.rows[2].recipientName).toBe("Otra empresa");
  expect(first.result.registry[4].mismatch).toBe(false);
  expect(first.result.registry[5].mismatch).toBe(true);
  expect(first.result.registry[6].problem).toContain("tardó demasiado");
  expect(first.result.dateIssues).toMatchObject([{ row: 5, field: "date" }]);
  const retry = await run();
  expect(retry.events).toEqual([{ done: 0, total: 1 }, { done: 1, total: 1 }]);
  expect(retry.result.expectedConditions).toEqual({ "20123456786": "ri", "30710145764": "exento" });
  expect(registry.lookup).toHaveBeenCalledTimes(3);
  expect(issue).not.toHaveBeenCalled();
});
it("queries a repeated CUIT once across 500 rows and leaves ambiguous evidence for review", async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const bytes = generateInvoiceTemplate(Array.from({ length: 500 }, (_, index) =>
    ["batch-" + index, today(), "Identificado", "Synthetic", "20123456786", "Item", 1, 1, "100", "100", ""]));
  registry.certificate.mockResolvedValueOnce({ fingerprint: "synthetic" });
  registry.lookup.mockResolvedValueOnce({ reason: "ambiguous_data", condition: "no-determinada" });
  const result = await (await preview(upload("preview", bytes))).json();
  expect(result.rows).toHaveLength(500);
  expect(result.expectedConditions).toEqual({});
  expect(registry.lookup).toHaveBeenCalledTimes(1);
});
it("checks distinct recipients per phase, approves stable rows and isolates missing or changed evidence", async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const [issuer] = await handle.db.insert(clients).values({ cuit: "30710145764", razonSocial: "Test RI", condicionIva: "ri", ptoVta: 1 }).returning();
  const sale = (ref: string, cuit: string) => [ref, today(), "Identificado", "Synthetic", cuit, "Item", 1, 1, "121", "121", "21"];
  const bytes = generateInvoiceTemplate([
    sale("stable-1", "20123456786"), sale("stable-2", "20-12345678-6"),
    sale("changed", "30710145764"), sale("failed", "20329642330"),
  ]);
  registry.certificate.mockResolvedValueOnce({ fingerprint: "synthetic" }).mockResolvedValueOnce({ fingerprint: "synthetic" });
  let changed = false;
  registry.lookup.mockImplementation(async (cuit: string) => {
    if (cuit === "20329642330") throw new Error("timeout");
    return { reason: "explicit_tax", condition: cuit === "30710145764" && !changed ? "exento" : "ri" };
  });
  const result = await (await preview(upload("preview", bytes, undefined, undefined, issuer!.id))).json();
  expect(result.errors).toEqual([]);
  expect(result.rows.map((row: { invoiceType: number | null }) => row.invoiceType)).toEqual([1, 1, 6, null]);
  expect(registry.lookup).toHaveBeenCalledTimes(3);
  const submit = (conditions: unknown) => confirm(upload("confirm", bytes, result.binding, undefined, issuer!.id, undefined, undefined, conditions));
  expect((await submit({ ...result.expectedConditions, "20123456786": "exento" })).status).toBe(409);
  changed = true;
  const imported = await (await submit(result.expectedConditions)).json();
  expect(imported).toMatchObject({ approvedCount: 2, reviewedCount: 2, hasReviewed: true });
  const rows = await listReviewInvoices(handle.db, imported.receipt.batchId);
  expect(rows.filter(row => row.invoiceStatus === "APPROVED").map(row => row.cuit)).toEqual(["20123456786", "20123456786"]);
  expect(await (await submit(result.expectedConditions)).json()).toMatchObject({ repeated: true });
  expect(registry.lookup).toHaveBeenCalledTimes(5);
  expect(issue).not.toHaveBeenCalled();
  expect(seams.send).not.toHaveBeenCalled();
});
it("routes identified Excel receipts without credentials to IVA verification before approval", async () => {
  const bytes = generateInvoiceTemplate([
    ["mixed-anonymous", today(), "Consumidor final", "", "", "Synthetic item", 1, 1, "100", "100", ""],
    ["mixed-identified", today(), "Identificado", "Synthetic receiver", "20123456786", "Synthetic item", 1, 1, "100", "100", ""],
  ]);
  const { binding } = await (await preview(upload("preview", bytes))).json();
  const lookup = vi.spyOn(gateway, "getIvaCondition");
  const response = await confirm(upload("confirm", bytes, binding));
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({ approvedCount: 1, reviewedCount: 1, hasReviewed: true });
  expect(result.reviewHref).toBe(`/review?batch=${result.receipt.batchId}&status=reviewed`);
  expect(result.readyHref).toBe(`/review?batch=${result.receipt.batchId}&status=ready`);
  const rows = await listReviewInvoices(handle.db, result.receipt.batchId);
  expect(rows.find(row => row.recipientMode === "identified")).toMatchObject({ invoiceStatus: "REVIEWED" });
  expect(rows.find(row => row.recipientMode === "consumer_final")).toMatchObject({ invoiceStatus: "APPROVED" });
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockRestore();
  expect(issue).not.toHaveBeenCalled();
  expect(seams.send).not.toHaveBeenCalled();
});
it.each([preview, confirm])("rejects cross-origin and unauthenticated uploads without database access", async endpoint => {
  const bytes = workbook("auth");
  const forbidden = await endpoint(upload("preview", bytes, undefined, "https://attacker.invalid"));
  expect(forbidden.status).toBe(403); expect(await forbidden.json()).toEqual({ error: "Solicitud de otro origen rechazada." });
  expect(seams.db).not.toHaveBeenCalled();
  seams.session.mockRejectedValueOnce(new UnauthorizedError());
  const denied = await endpoint(upload("preview", bytes));
  expect(denied.status).toBe(401); expect(await denied.json()).toEqual({ error: "Se requiere autenticación." });
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
});
it("rejects missing explicit confirmation, immutable file/config mismatch and erroneous workbooks without writes", async () => {
  const bytes = workbook("binding");
  const before = await stored();
  const response = await preview(upload("preview", bytes));
  expect(response.status).toBe(200);
  const value = await response.json();
  expect(value.errors).toEqual([]); expect(await stored()).toEqual(before);
  expect((await confirm(upload("confirm", bytes))).status).toBe(400);
  expect((await confirm(upload("confirm", workbook("different"), value.binding))).status).toBe(409);
  await handle.db.update(clients).set({ ptoVta: 2 }).where(eq(clients.id, clientId));
  expect((await confirm(upload("confirm", bytes, value.binding))).status).toBe(409);
  await handle.db.update(clients).set({ ptoVta: 1 }).where(eq(clients.id, clientId));
  const invalid = generateInvoiceTemplate([["bad", today(), "Consumidor final", "", "", "", 1, 0, -1, "100", ""], ["bad-two", "2026-02-30", "Identificado", "", "bad", "", 2, 0, -1, "100", ""]]);
  const parsedResponse = await preview(upload("preview", invalid));
  const parsed = await parsedResponse.json();
  expect(parsed.errors.some((error: { row: number }) => error.row === 3)).toBe(true);
  expect(parsed.errors.some((error: { row: number }) => error.row === 4)).toBe(true);
  expect((await confirm(upload("confirm", invalid, parsed.binding))).status).toBe(422);
  expect(await stored()).toEqual(before); expect(issue).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it("protects template downloads and rejects missing origins or malformed upload scope before database access", async () => {
  const foreign = await template(new Request(`https://app.example.com/api/invoice-import/template?clientId=${clientId}`, { headers: { host: "app.example.com", origin: "https://attacker.invalid" } }));
  expect(foreign.status).toBe(403);
  seams.session.mockRejectedValueOnce(new UnauthorizedError());
  expect((await template(new Request(`https://app.example.com/api/invoice-import/template?clientId=${clientId}`))).status).toBe(401);
  expect((await preview(new Request(`https://app.example.com/api/invoice-import/preview?clientId=${clientId}`, { method: "POST" }))).status).toBe(403);
  expect((await preview(upload("preview", workbook("invalid-scope"), undefined, "https://app.example.com", "bad"))).status).toBe(400);
  expect(seams.db).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
});
it("exposes revision-bound editing and honest row removal without OCR or fiscal activity", async () => {
  const bytes = workbook("http-edit");
  const parsed = await (await preview(upload("preview", bytes))).json();
  const imported = await (await confirm(upload("confirm", bytes, parsed.binding))).json();
  const [row] = await listReviewInvoices(handle.db, imported.receipt.batchId);
  if (!row?.source) throw new Error("Missing synthetic source");
  await handle.db.update(invoices).set({ status: "PENDING", approvalSnapshot: null }).where(eq(invoices.id, row.invoiceId));
  const values = { ...row.source.data, revision: row.source.revision, description: "Edited actual item" };
  const before = await stored();
  const invalid = await correctExcel(action({ ...values, quantity: "0" }), context(row.invoiceId));
  expect(invalid.status).toBe(400); expect(await stored()).toEqual(before);
  const corrected = await correctExcel(action(values), context(row.invoiceId));
  expect(corrected.status).toBe(200);
  expect(await corrected.json()).toEqual({ invoiceId: row.invoiceId, revision: 2, invoiceStatus: "PENDING" });
  const after = await stored();
  const stale = await correctExcel(action(values), context(row.invoiceId));
  expect(stale.status).toBe(409); expect(await stored()).toEqual(after);
  expect((await deleteExcel(action(undefined, "DELETE"), context(row.invoiceId))).status).toBe(200);
  const removedAgain = await deleteExcel(action(undefined, "DELETE"), context(row.invoiceId));
  expect(removedAgain.status).toBe(200); expect(await removedAgain.json()).toEqual({ deleted: false, cleanup: "complete" });
  expect((await correctExcel(action(values), context(row.invoiceId))).status).toBe(404);
  expect(await listReviewInvoices(handle.db, imported.receipt.batchId)).toEqual([]);
  expect((await confirm(upload("confirm", bytes, parsed.binding))).status).toBe(200);
  expect(await listReviewInvoices(handle.db, imported.receipt.batchId)).toEqual([]);
  expect(issue).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled();
  expect((await correctExcel(action(values), context(randomUUID()))).status).toBe(404);
});
it("corrects invalid extracted rows locally and binds the exact corrected payload through public HTTP", async () => {
  const bytes = generateInvoiceTemplate([["http-corrected", "invalid date", "Consumidor final", "", "", "", 1, "", "10", "10", ""]]);
  const before = await stored();
  const raw = await (await preview(upload("preview", bytes))).json();
  expect(raw.drafts).toMatchObject([{ row: 3, date: "invalid date", description: "" }]);
  expect(seams.gateway).not.toHaveBeenCalled();
  const overrides = { version: 1, rows: [{ row: 3, fields: { date: today(), description: "Corrected service", concept: "2", serviceFrom: today(), serviceTo: today(), paymentDue: today() } }] };
  const parsed = await (await preview(upload("preview", bytes, undefined, undefined, clientId, overrides))).json();
  expect(parsed.errors).toEqual([]);
  expect(await stored()).toEqual(before);
  expect((await confirm(upload("confirm", bytes, parsed.binding))).status).toBe(409);
  for (const invalid of [{ version: 1, rows: [{ row: 3, fields: { externalReference: "forged" } }] }, { version: 1, rows: [{ fields: {} }] }, { version: 1, rows: [{ row: 1003, fields: {} }] }, { version: 1, rows: [{ row: 3, fields: { description: "x".repeat(501) } }] }]) {
    const response = await preview(upload("preview", bytes, undefined, undefined, clientId, invalid));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Correcciones inválidas. Use filas físicas únicas y campos editables de la vista previa vigente." });
    expect(await stored()).toEqual(before);
  }
  const response = await confirm(upload("confirm", bytes, parsed.binding, undefined, clientId, overrides));
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.approvedCount).toBe(1);
  const after = await stored();
  const source = after.sources.find(row => row.externalReference === "http-corrected")!;
  expect(source.original.originalDraft).toMatchObject({ date: "invalid date", description: "" });
  expect(source.data).toMatchObject({ concept: 2, description: "Corrected service", serviceFrom: today(), serviceTo: today(), paymentDue: today() });
  expect(after.invoices.find(invoice => invoice.excelRowId === source.id)).toMatchObject({ status: "APPROVED", approvalSnapshot: { sourceSnapshot: JSON.stringify({ revision: 1, data: source.data }) } });
  expect(seams.gateway).toHaveBeenCalledTimes(1);
  expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
  expect((await confirm(upload("confirm", bytes, parsed.binding, undefined, clientId, overrides))).status).toBe(200);
  expect(seams.gateway).toHaveBeenCalledTimes(1);
  expect(await stored()).toEqual(after);
});
it("approves only explicitly included new rows, preserving excluded invalid, duplicate and existing rows", async () => {
  const existingBytes = workbook("subset-existing");
  const initial = await (await preview(upload("preview", existingBytes))).json();
  expect((await confirm(upload("confirm", existingBytes, initial.binding))).status).toBe(200);
  vi.clearAllMocks();
  const before = await stored();
  const bytes = generateInvoiceTemplate([
    ["subset-existing-0", today(), "Consumidor final", "", "", "Changed existing conflict", 1, 1, "10", "10", ""],
    ["subset-new", today(), "Consumidor final", "", "", "Included item", 1, 1, "10", "10", ""],
    ["subset-new", "invalid", "Consumidor final", "", "", "", 1, 0, "bad", "bad", ""],
    ["subset-existing-0", today(), "Consumidor final", "", "", "Real item 0", 1, "2", "50.00", "100.00", ""],
  ]);
  const selection = { version: 1, excludedRows: [6, 3, 5] };
  const request = (mode: string, binding?: string, selected: unknown = selection) => upload(mode, bytes, binding, undefined, clientId, undefined, selected);
  const raw = await (await preview(upload("preview", bytes))).json();
  expect(raw.errors.some((error: { code: string }) => error.code === "DUPLICATE_REFERENCE")).toBe(true);
  const response = await preview(request("preview"));
  expect(response.status).toBe(200);
  const parsed = await response.json();
  expect(parsed.errors).toEqual([]);
  expect(parsed.rows).toMatchObject([{ row: 4, disposition: "new" }]);
  expect(parsed.rows).toHaveLength(1);
  expect(parsed.drafts).toHaveLength(4);
  expect(parsed.originalDrafts).toHaveLength(4);
  expect(parsed.selection).toEqual({ version: 1, excludedRows: [3, 5, 6] });
  expect(parsed.excludedCount).toBe(3);
  expect(parsed.fileHash).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(await stored()).toEqual(before);
  for (const selected of [undefined, { version: 1, excludedRows: [3, 6] }]) {
    const stale = await confirm(upload("confirm", bytes, parsed.binding, undefined, clientId, undefined, selected));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "El archivo, la empresa o la configuración cambió. Genere una nueva vista previa." });
    expect(await stored()).toEqual(before);
  }
  const approved = await confirm(request("confirm", parsed.binding, parsed.selection));
  expect(approved.status).toBe(200);
  expect(await approved.json()).toMatchObject({ approvedCount: 1, receipt: { newCount: 1, matchedCount: 0, fileHash: parsed.fileHash } });
  const after = await stored();
  expect(after.invoices).toHaveLength(before.invoices.length + 1);
  for (const invoice of before.invoices) expect(after.invoices.find(value => value.id === invoice.id)).toEqual(invoice);
  for (const source of before.sources) expect(after.sources.find(value => value.id === source.id)).toEqual(source);
  const source = after.sources.find(value => value.externalReference === "subset-new");
  expect(source?.original.originalDraft).toEqual(parsed.originalDrafts.find((draft: { row: number }) => draft.row === 4));
  expect(after.invoices.find(value => value.excelRowId === source?.id)).toMatchObject({ status: "APPROVED" });
  expect(after.requests).toEqual(before.requests);
  expect(seams.gateway).toHaveBeenCalledTimes(1);
  const replay = await confirm(request("confirm", parsed.binding));
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ repeated: true, approvedCount: 0 });
  expect(await stored()).toEqual(after);
  expect(seams.gateway).toHaveBeenCalledTimes(1);
  expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
});
it("rejects malformed and empty selections with exact safe errors and no writes or approval", async () => {
  const bytes = workbook("selection-errors", 2);
  const before = await stored();
  for (const selection of [null, [], {}, { version: 2, excludedRows: [] }, { version: 1, excludedRows: [], rows: [] }, { version: 1, excludedRows: "3" }, { version: 1, excludedRows: ["3"] }, { version: 1, excludedRows: [3, 3] }, { version: 1, excludedRows: [2] }, { version: 1, excludedRows: [5] }, { version: 1, excludedRows: [3.5] }]) {
    for (const endpoint of [preview, confirm]) {
      const response = await endpoint(upload("preview", bytes, "a".repeat(64), undefined, clientId, undefined, selection));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Selección inválida. Use filas físicas únicas de la vista previa vigente." });
      expect(await stored()).toEqual(before);
    }
  }
  const selection = { version: 1, excludedRows: [4, 3] };
  const parsed = await (await preview(upload("preview", bytes, undefined, undefined, clientId, undefined, selection))).json();
  expect(parsed.rows).toEqual([]); expect(parsed.errors).toEqual([]);
  expect(parsed.excludedCount).toBe(2);
  const transaction = vi.spyOn(handle.db, "transaction");
  const response = await confirm(upload("confirm", bytes, parsed.binding, undefined, clientId, undefined, selection));
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "Seleccione al menos una fila para importar. No se importó ninguna fila." });
  expect(transaction).not.toHaveBeenCalled();
  transaction.mockRestore();
  const omitted = await confirm(upload("confirm", bytes, parsed.binding));
  expect(omitted.status).toBe(409);
  expect(await omitted.json()).toEqual({ error: "El archivo, la empresa o la configuración cambió. Genere una nueva vista previa." });
  expect(await stored()).toEqual(before);
  expect(seams.gateway).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
});
it("bounds and validates raw selection multipart fields without approval or persistence", async () => {
  const before = await stored();
  for (const variant of ["invalid-json", "oversized", "binary", "duplicate", "blank-row"]) {
    const form = new FormData();
    const bytes = generateInvoiceTemplate([["raw-selection", today(), "Consumidor final", "", "", "Item", 1, 1, "10", "10", ""], [], ["raw-last", today(), "Consumidor final", "", "", "Item", 1, 1, "10", "10", ""]]);
    form.append("file", new Blob([Buffer.from(bytes)]), "synthetic.xlsx");
    if (variant === "binary") form.append("selection", new Blob(["{}"]), "selection.json");
    else if (variant === "duplicate") { form.append("selection", "{}"); form.append("selection", "{}"); }
    else form.append("selection", variant === "invalid-json" ? "{" : variant === "oversized" ? " ".repeat(16385) : JSON.stringify({ version: 1, excludedRows: [4] }));
    const response = await preview(new Request(`https://app.example.com/api/invoice-import/preview?clientId=${clientId}`, { method: "POST", headers: { host: "app.example.com", origin: "https://app.example.com" }, body: form }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: variant === "duplicate" ? "Campos de importación inválidos." : "Selección inválida. Use filas físicas únicas de la vista previa vigente." });
    expect(await stored()).toEqual(before);
  }
  expect(seams.gateway).not.toHaveBeenCalled(); expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
});
it("rolls back the public HTTP import if an identified row has an out-of-window date", async () => {
  const bytes = generateInvoiceTemplate([["http-rollback-first", today(), "Consumidor final", "", "", "Good first", 1, 1, "10", "10", ""], ["http-rollback-last", "2020-01-01", "Identificado", "Synthetic receiver", "20123456786", "Failed last", 1, 1, "10", "10", ""]]);
  const parsed = await (await preview(upload("preview", bytes))).json();
  const before = await stored();
  const response = await confirm(upload("confirm", bytes, parsed.binding));
  expect(response.status).toBe(422);
  const result = await response.json();
  expect(result.errors).toMatchObject([{ row: 4, field: "approval" }]);
  expect(await stored()).toEqual(before);
  expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
});
it("reports a missing migration visibly without exposing database diagnostics", async () => {
  seams.db.mockImplementationOnce(() => { throw Object.assign(new Error("Synthetic schema error"), { code: "42P01" }); });
  const response = await preview(upload("preview", workbook("missing")));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ code: "SETUP_REQUIRED", error: "Falta preparar el esquema Excel. El operador debe revisar la migración 0017_excel_invoice_sources.sql; esta pantalla no la ejecuta." });
});
it("supports thirty invoices directly approved through import HTTP with separate fake-only emission", async () => {
  const bytes = workbook("http-thirty", 30);
  const parsed = await (await preview(upload("preview", bytes))).json();
  expect(parsed.errors).toEqual([]); expect(parsed.rows).toHaveLength(30);
  const response = await confirm(upload("confirm", bytes, parsed.binding));
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.receipt.newCount).toBe(30);
  const rows = await listReviewInvoices(handle.db, result.receipt.batchId);
  expect(result.approvedCount).toBe(30);
  expect(result.readyHref).toBe(`/review?batch=${result.receipt.batchId}&status=ready`);
  expect(rows.every(row => row.invoiceStatus === "APPROVED")).toBe(true);
  expect(seams.send).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
  const singleId = randomUUID();
  expect((await emitInvoice(action({ confirmed: true, confirmedEnvironment: "homologacion", requestId: singleId }), context(rows[0]!.invoiceId))).status).toBe(202);
  const request = await getEmissionRequest(handle.db, singleId);
  const deps = { db: handle.db, gateway, now, env: { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "true" } };
  await executeEmissionRequest(deps, singleId, request!.attempt);
  const singleStatus = await invoiceStatus(action(undefined, "GET"), context(rows[0]!.invoiceId));
  expect((await singleStatus.json()).requests[0].outcomes[0].outcome).toBe("emitted");
  const batchId = randomUUID();
  expect((await emitBatch(action({ confirmed: true, confirmedEnvironment: "homologacion", requestId: batchId }), context(result.receipt.batchId))).status).toBe(202);
  const batch = await getEmissionRequest(handle.db, batchId);
  expect(batch!.invoiceIds).toHaveLength(29);
  await executeEmissionRequest(deps, batchId, batch!.attempt);
  await executeEmissionRequest(deps, batchId, batch!.attempt);
  expect(issue).toHaveBeenCalledTimes(30);
  const status = await batchStatus(action(undefined, "GET"), context(result.receipt.batchId));
  expect((await status.json()).requests).toHaveLength(2);
  const replay = await confirm(upload("confirm", bytes, parsed.binding));
  expect((await replay.json()).repeated).toBe(true);
});

it("restores the original Excel request through batch status, recovery job and retry without duplicate sends", async () => {
  const [company] = await handle.db.insert(clients)
    .values({ cuit: "30717336905", razonSocial: "Synthetic recovery", condicionIva: "exento", ptoVta: 77 }).returning();
  const provider = new ArcaGatewayFake(undefined, now);
  registerGatewayEnvironment(provider, "homologacion");
  seams.gateway.mockReturnValue(provider);
  const issueNormally = provider.issueInvoice.bind(provider);
  const issued = vi.spyOn(provider, "issueInvoice").mockImplementation(async (req, guard, dispatched) => {
    const result = await issueNormally(req, guard, dispatched);
    if (req.cbteNro === 2) throw new Error("Synthetic outage after authorization");
    return result;
  });
  const consult = vi.spyOn(provider, "consultInvoice");
  const bytes = workbook("http-recovery", 5);
  const parsed = await (await preview(upload("preview", bytes, undefined, undefined, company!.id))).json();
  expect(parsed.errors).toEqual([]);
  const imported = await confirm(upload("confirm", bytes, parsed.binding, undefined, company!.id));
  expect(imported.status).toBe(200);
  const { receipt } = await imported.json();
  expect(seams.send).not.toHaveBeenCalled();
  expect(issued).not.toHaveBeenCalled();

  const scope = context(receipt.batchId);
  const command = { requestId: randomUUID(), confirmed: true, confirmedEnvironment: "homologacion" };
  const submit = (retry?: { retry: true; attempt: string }) => emitBatch(action({ ...command, ...retry }), scope);
  const load = async () => {
    const response = await batchStatus(action(undefined, "GET"), scope);
    expect(response.status).toBe(200);
    const { requests } = await response.json();
    expect(requests).toHaveLength(1);
    expect(requests[0].id).toBe(command.requestId);
    return requests[0];
  };
  const first = await submit();
  expect(first.status).toBe(202);
  const firstEvent = seams.send.mock.calls[0]?.[0];
  expect(firstEvent).toMatchObject({ name: "emit/batch.requested", data: { requestId: command.requestId } });
  await expect(runJob(emitBatchJob, firstEvent)).resolves.toMatchObject({ emitted: 1, failed: 4 });
  const interrupted = await load();
  expect(interrupted.outcomes.map((row: { outcome: string }) => row.outcome))
    .toEqual(["emitted", ...Array(4).fill("failed_transient")]);
  expect(issued.mock.calls.map(([req]) => req.cbteNro)).toEqual([1, 2]);
  expect(consult).not.toHaveBeenCalled();

  // Advance only Date, leaving DB IO and SDK promises on real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 76_000);
    await expect(runJob(recoverStuckEmissionsJob)).resolves.toMatchObject({ recovered: 1 });
  } finally { vi.useRealTimers(); }
  expect(consult.mock.calls.map(([req]) => req.cbteNro)).toEqual([2]);
  expect(issued).toHaveBeenCalledTimes(2);

  const retry = await submit({ retry: true, attempt: interrupted.attempt });
  expect(retry.status).toBe(202);
  expect(seams.send).toHaveBeenCalledTimes(2);
  const retryEvent = seams.send.mock.calls[1]?.[0];
  expect(retryEvent.data.attempt).not.toBe(interrupted.attempt);
  await expect(runJob(emitBatchJob, retryEvent)).resolves.toMatchObject({ emitted: 4, alreadyEmitted: 1, failed: 0 });
  await runJob(emitBatchJob, retryEvent);
  expect(issued.mock.calls.map(([req]) => req.cbteNro)).toEqual([1, 2, 3, 4, 5]);
  const completed = await load();
  expect(completed.outcomes.map((row: { outcome: string }) => row.outcome))
    .toEqual(["emitted", "already_emitted", "emitted", "emitted", "emitted"]);
});
