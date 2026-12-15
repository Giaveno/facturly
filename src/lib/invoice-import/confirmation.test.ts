import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { eq } from "drizzle-orm";
import { clients, excelInvoiceRows, invoiceImportReceipts, invoices, emissionRequests, auditLog } from "@/lib/db/schema";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { previewTotals } from "@/app/(app)/invoice-import/preview-state";
import { batchEmissionRows, summarizeBatch } from "@/lib/emission/batch-summary";
import { generateInvoiceTemplate } from "./template";
import { previewInvoiceImport, confirmInvoiceImport, type InvoiceImportInput } from "./service";

let handle: Awaited<ReturnType<typeof createTestDb>>;
let clientId: string;
const clock = () => new Date("2026-11-03T15:00:00Z");
const gateway = new ArcaGatewayFake(undefined, clock);
const issue = vi.spyOn(gateway, "issueInvoice");
const bytes = generateInvoiceTemplate([["corrected", "not a date", "Consumidor final", "", "", "", 1, "", "10", "10", ""]]);
const overrides = { version: 1, rows: [{ row: 3, fields: { date: "2026-11-03", description: "Corrected actual item" } }] };
async function stored() {
  return { invoices: await handle.db.select().from(invoices), sources: await handle.db.select().from(excelInvoiceRows), receipts: await handle.db.select().from(invoiceImportReceipts), audit: await handle.db.select().from(auditLog), requests: await handle.db.select().from(emissionRequests) };
}
const dependencies = { gateway: () => gateway, clock };
const input = (): InvoiceImportInput => ({ clientId, bytes, fileName: "synthetic.xlsx", environment: "homologacion", overrides });
beforeAll(async () => {
  handle = await createTestDb();
  const [client] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", condicionIva: "exento", ptoVta: 1 }).returning();
  clientId = client!.id;
});
afterAll(async () => { await handle?.close(); });
it("exposes every invalid source draft and atomically approves corrected preview without emission", async () => {
  const raw = await previewInvoiceImport(handle.db, { ...input(), overrides: undefined });
  expect(raw.drafts).toMatchObject([{ row: 3, date: "not a date", description: "" }]);
  const preview = await previewInvoiceImport(handle.db, input());
  expect(preview.errors).toEqual([]);
  expect(preview.rows[0]?.invoiceType).toBe(11);
  const result = await confirmInvoiceImport(handle.db, { ...input(), binding: preview.binding }, { gateway: () => gateway, clock });
  expect(result.approvedCount).toBe(1);
  const [invoice] = await handle.db.select().from(invoices);
  expect(invoice).toMatchObject({ status: "APPROVED", fechaEmision: "2026-11-03", importeTotalCentavos: 1000 });
  expect(invoice!.approvalSnapshot?.sourceSnapshot).toContain("Corrected actual item");
  const [source] = await handle.db.select().from(excelInvoiceRows);
  expect(source!.data.description).toBe("Corrected actual item");
  expect(source!.original.originalDraft).toMatchObject({ date: "not a date", description: "" });
  expect(await handle.db.select().from(emissionRequests)).toEqual([]);
  expect(issue).not.toHaveBeenCalled();
  expect((await handle.db.select().from(auditLog)).filter(a => a.action === "invoice.reviewed")).toEqual([]);
  const replay = await confirmInvoiceImport(handle.db, { ...input(), binding: preview.binding }, { gateway: () => { throw new Error("Replay must not build gateway"); }, clock });
  expect(replay).toMatchObject({ repeated: true, approvedCount: 0 });
  expect(await handle.db.select().from(invoiceImportReceipts)).toHaveLength(1);
});
it("rejects changed corrections and strict malformed row overrides without residual writes", async () => {
  const before = await handle.db.select().from(invoices);
  const preview = await previewInvoiceImport(handle.db, input());
  await expect(confirmInvoiceImport(handle.db, { ...input(), overrides: { version: 1, rows: [{ row: 3, fields: { date: "2026-11-03", description: "Different" } }] }, binding: preview.binding }, { gateway: () => gateway, clock })).rejects.toMatchObject({ status: 409 });
  for (const bad of [{ version: 1, rows: [{ row: 2, fields: {} }] }, { version: 1, rows: [{ row: 3, fields: { arbitrary: "x" } }] }, { version: 1, rows: [{ row: 3, fields: {} }, { row: 3, fields: {} }] }, { version: 2, rows: [] }]) {
    await expect(previewInvoiceImport(handle.db, { ...input(), overrides: bad })).rejects.toMatchObject({ status: 400 });
  }
  expect(await handle.db.select().from(invoices)).toEqual(before);
});
it("matches the original reupload after correction but conflicts on subsequent changed corrections", async () => {
  const file = generateInvoiceTemplate([["original-reupload", "2026-11-03", "Consumidor final", "", "", "Original item", 1, 1, "10", "10", ""]]);
  const base = { ...input(), bytes: file, overrides: undefined };
  const edited = { ...base, overrides: { version: 1, rows: [{ row: 3, fields: { description: "First correction" } }] } };
  const preview = await previewInvoiceImport(handle.db, edited);
  await confirmInvoiceImport(handle.db, { ...edited, binding: preview.binding }, dependencies);
  const before = await stored();
  const original = await previewInvoiceImport(handle.db, base);
  expect(original.rows[0]?.disposition).toBe("matched");
  const matched = await confirmInvoiceImport(handle.db, { ...base, binding: original.binding }, { gateway: () => { throw new Error("Matched rows must not reapprove"); }, clock });
  expect(matched).toMatchObject({ approvedCount: 0, receipt: { newCount: 0, matchedCount: 1 } });
  expect((await stored()).invoices).toEqual(before.invoices);
  const changed = { ...edited, overrides: { version: 1, rows: [{ row: 3, fields: { description: "Second correction" } }] } };
  const conflict = await previewInvoiceImport(handle.db, changed);
  expect(conflict.rows[0]?.disposition).toBe("conflict");
  expect(previewTotals(conflict.rows)).toBeNull();
  const saved = await stored();
  await expect(confirmInvoiceImport(handle.db, { ...changed, binding: conflict.binding }, dependencies)).rejects.toMatchObject({ status: 409 });
  expect(await stored()).toEqual(saved);
});
it("rolls back every source, receipt, audit and invoice when the last fiscal date fails", async () => {
  const good = ["rollback-first", "2026-11-03", "Consumidor final", "", "", "Valid first", 1, 1, "10", "10", ""];
  for (const last of [["rollback-date", "2020-01-01", "Consumidor final", "", "", "Old date", 1, 1, "10", "10", ""], ["review-date", "2020-01-01", "Identificado", "Synthetic receiver", "20123456786", "Old identified sale", 1, 1, "10", "10", ""]]) {
    const request = { ...input(), bytes: generateInvoiceTemplate([good, last]), overrides: undefined };
    const preview = await previewInvoiceImport(handle.db, request);
    expect(preview.errors).toEqual([]);
    const before = await stored();
    await expect(confirmInvoiceImport(handle.db, { ...request, binding: preview.binding }, dependencies)).rejects.toMatchObject({ status: 422, errors: [{ row: 4, field: "approval" }] });
    expect(await stored()).toEqual(before);
  }
  expect(issue).not.toHaveBeenCalled();
});
it("serializes identical and competing corrected confirmations without overwriting approval", async () => {
  const file = generateInvoiceTemplate([["concurrent-corrected", "2026-11-03", "Consumidor final", "", "", "Original", 1, 1, "10", "10", ""]]);
  const a = { ...input(), bytes: file, overrides: { version: 1, rows: [{ row: 3, fields: { description: "Winner" } }] } };
  const b = { ...a, overrides: { version: 1, rows: [{ row: 3, fields: { description: "Competitor" } }] } };
  const pa = await previewInvoiceImport(handle.db, a);
  const pb = await previewInvoiceImport(handle.db, b);
  const result = await Promise.allSettled([confirmInvoiceImport(handle.db, { ...a, binding: pa.binding }, dependencies), confirmInvoiceImport(handle.db, { ...a, binding: pa.binding }, dependencies), confirmInvoiceImport(handle.db, { ...b, binding: pb.binding }, dependencies)]);
  expect(result.filter(value => value.status === "fulfilled")).toHaveLength(2);
  expect(result.find(value => value.status === "rejected")).toMatchObject({ reason: { status: 409 } });
  const sources = await handle.db.select().from(excelInvoiceRows).where(eq(excelInvoiceRows.externalReference, "concurrent-corrected"));
  expect(sources).toHaveLength(1);
  expect(sources[0]?.data.description).toBe("Winner");
});
it("validates the point of sale and stages identified Excel sales without contacting Padrón", async () => {
  const file = generateInvoiceTemplate([["canonical-fiscal", "2026-11-03", "Identificado", "Synthetic receiver", "20123456786", "Synthetic item", 1, 1, "121", "121", "21"]]);
  await handle.db.update(clients).set({ condicionIva: "ri" }).where(eq(clients.id, clientId));
  const request = { ...input(), bytes: file, overrides: undefined };
  const preview = await previewInvoiceImport(handle.db, request);
  expect(preview.errors).toEqual([]);
  expect(preview.rows[0]?.invoiceType).toBeNull();
  const anonymous = await previewInvoiceImport(handle.db, {
    ...request,
    overrides: { version: 1, rows: [{ row: 3, fields: { recipientMode: "consumer_final", recipientCuit: "" } }] },
  });
  expect(anonymous.rows[0]?.invoiceType).toBe(6);
  const before = await stored();
  await handle.db.update(clients).set({ ptoVta: 0 }).where(eq(clients.id, clientId));
  const invalidConfig = await previewInvoiceImport(handle.db, request);
  await expect(confirmInvoiceImport(handle.db, { ...request, binding: invalidConfig.binding }, dependencies)).rejects.toMatchObject({ status: 422 });
  expect(await stored()).toEqual(before);
  await handle.db.update(clients).set({ ptoVta: 1 }).where(eq(clients.id, clientId));
  const valid = await previewInvoiceImport(handle.db, request);
  const buildGateway = vi.fn(() => gateway);
  const imported = await confirmInvoiceImport(handle.db, { ...request, binding: valid.binding }, { ...dependencies, gateway: buildGateway });
  expect(imported).toMatchObject({ approvedCount: 0, reviewedCount: 1, hasReviewed: true });
  const [source] = await handle.db.select().from(excelInvoiceRows).where(eq(excelInvoiceRows.receiptId, imported.receipt.id));
  const [staged] = await handle.db.select().from(invoices).where(eq(invoices.excelRowId, source!.id));
  expect(staged).toMatchObject({ status: "REVIEWED", approvalSnapshot: null, cbteTipo: null });
  expect(await confirmInvoiceImport(handle.db, { ...request, binding: valid.binding }, { ...dependencies, gateway: buildGateway }))
    .toMatchObject({ repeated: true, reviewedCount: 0, approvedCount: 0, hasReviewed: true });
  expect(buildGateway).not.toHaveBeenCalled();
  await handle.db.update(clients).set({ condicionIva: "exento" }).where(eq(clients.id, clientId));
});
it("replays a renamed Excel file and reconciles mixed VAT totals after exclusions without issuing", async () => {
  const db = handle.db;
  const [issuer] = await db.insert(clients).values({
    cuit: "30712345671", razonSocial: "Synthetic totals", condicionIva: "ri", ptoVta: 1,
  }).returning();
  const sale = (ref: string, quantity: number, price: string, total: string, rate: number) =>
    [ref, "2026-11-03", "Consumidor final", "", "", "Synthetic product", 1, quantity, price, total, rate];
  const existing = sale("old-sale", 1, "121", "121", 21);
  const first = { ...input(), clientId: issuer!.id, bytes: generateInvoiceTemplate([existing]), overrides: undefined };
  const original = await previewInvoiceImport(db, first);
  const saved = await confirmInvoiceImport(db, { ...first, binding: original.binding }, dependencies);
  const before = await stored();
  const renamed = { ...first, fileName: "copia-renombrada.xlsx" };
  const replay = await previewInvoiceImport(db, renamed);
  expect(replay.binding).toBe(original.binding);
  expect(previewTotals(replay.rows)).toEqual({ newCount: 0, newAmount: 0, registeredAmount: 12100, total: 12100 });
  expect(await confirmInvoiceImport(db, { ...renamed, binding: replay.binding }, dependencies))
    .toMatchObject({ repeated: true, approvedCount: 0, receipt: { id: saved.receipt.id } });
  expect(await stored()).toEqual(before);

  const mixed = { ...first, bytes: generateInvoiceTemplate([
    existing, sale("new-21", 3, "40.33", "120.99", 21),
    sale("excluded", 1, "127", "127", 27), sale("new-105", 1, "110.50", "110.50", 10.5),
  ]), selection: { version: 1, excludedRows: [5] } };
  const preview = await previewInvoiceImport(db, mixed);
  expect(preview.errors).toEqual([]);
  const totals = previewTotals(preview.rows);
  expect(totals).toEqual({ newCount: 2, newAmount: 23149, registeredAmount: 12100, total: 35249 });
  const result = await confirmInvoiceImport(db, { ...mixed, binding: preview.binding }, dependencies);
  expect(result).toMatchObject({ approvedCount: 2, receipt: { newCount: 2, matchedCount: 1 } });
  const summary = summarizeBatch(await batchEmissionRows(db, result.receipt.batchId));
  expect(summary).toMatchObject({ approved: 2, pending: 0, types: { B: 2 },
    amounts: { net: 19999, tax: 3150, total: totals!.newAmount } });
  expect((await stored()).requests).toEqual(before.requests);
  expect(issue).not.toHaveBeenCalled();
});

it("honors production admission and missing RI rate without any persisted work", async () => {
  const file = generateInvoiceTemplate([["pilot-blocked", "2026-11-03", "Consumidor final", "", "", "Synthetic", 1, 1, "10", "10", ""]]);
  const production: InvoiceImportInput = { ...input(), bytes: file, overrides: undefined, environment: "production" };
  const preview = await previewInvoiceImport(handle.db, production);
  const before = await stored();
  await expect(confirmInvoiceImport(handle.db, { ...production, binding: preview.binding }, dependencies)).rejects.toMatchObject({ status: 422 });
  expect(await stored()).toEqual(before);
  await handle.db.update(clients).set({ condicionIva: "ri" }).where(eq(clients.id, clientId));
  const ri: InvoiceImportInput = { ...production, environment: "homologacion" };
  const parsed = await previewInvoiceImport(handle.db, ri);
  expect(parsed.errors).toContainEqual(expect.objectContaining({ row: 3, column: "K" }));
  await expect(confirmInvoiceImport(handle.db, { ...ri, binding: parsed.binding }, dependencies)).rejects.toMatchObject({ status: 422 });
  await handle.db.update(clients).set({ condicionIva: "exento" }).where(eq(clients.id, clientId));
  expect(await stored()).toEqual(before);
});
