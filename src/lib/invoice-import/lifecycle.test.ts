import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { createTestDb } from "@/test-support/test-db";
import { clients, invoices, photos, ocrRows, ocrDispatch, emissionRequests } from "@/lib/db/schema";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { previewInvoiceImport, confirmInvoiceImport as confirmImport, type InvoiceImportInput, type InvoiceImportConfirmation } from "./service";
import { INVOICE_EDIT_VERSION, INVOICE_HEADERS, INVOICE_SELECTION_VERSION, INVOICE_TEMPLATE_VERSION } from "./contract";
import { listReviewInvoices } from "@/lib/review/read-model";
import { listReviewPage } from "@/lib/review/pagination";
import { parseReviewQuery } from "@/lib/review/query";
import { approveInvoice, markInvoiceReviewed } from "@/lib/review/workflow";
import { createApprovalSnapshot } from "@/domain/approval-snapshot";
import { createEmissionRequest, executeEmissionRequest } from "@/lib/emission/request-emission";
import { reviewEmissionInput } from "@/lib/emission/review-emission-service";
import { listBatches } from "@/lib/batches/batches";
import { listComprobanteOrigins } from "@/lib/invoices/read-model";
import { saveExcelCorrections, deleteExcelRow } from "./review";
import { generateInvoiceTemplate } from "./template";
import { deleteReceiptRow } from "@/lib/review/delete";

let handle: Awaited<ReturnType<typeof createTestDb>>;
let clientId: string;
const now = () => new Date("2026-11-03T15:00:00Z");
const env = { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "true" };
const gateway = new ArcaGatewayFake(undefined, now);
const issue = vi.spyOn(gateway, "issueInvoice");
const confirmInvoiceImport = (db: Parameters<typeof confirmImport>[0], input: InvoiceImportConfirmation) => confirmImport(db, input, { gateway: () => gateway, clock: now });
async function legacyPending(id: string) {
  await handle.db.update(invoices).set({ status: "PENDING", approvalSnapshot: null }).where(eq(invoices.id, id));
}
function workbook(references: string[], changed = false, invalid = false): Uint8Array {
  const rows = references.map((reference, index) => [reference, "2026-11-03", "Consumidor final", "", "", changed ? "Changed sale" : `Real item ${reference}`, index % 2 ? "2 - Servicios" : "1 - Productos", "2", "50.00", invalid && index === 0 ? "99.00" : "100.00", "", ...(index % 2 ? ["2026-11-01", "2026-11-03", "2026-11-10"] : ["", "", ""])]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[INVOICE_TEMPLATE_VERSION], INVOICE_HEADERS, ...rows]), "Facturas");
  const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  if (!(bytes instanceof Uint8Array)) throw new Error("Invalid fixture");
  return bytes;
}
beforeAll(async () => {
  handle = await createTestDb();
  const [client] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", condicionIva: "exento", ptoVta: 1 }).returning();
  clientId = client!.id;
});
afterAll(async () => { await handle?.close(); });
const input = (bytes: Uint8Array): InvoiceImportInput => ({ clientId, bytes, fileName: "synthetic.xlsx", environment: "homologacion" });
async function counts() {
  return { invoices: (await handle.db.select().from(invoices)).length, photos: (await handle.db.select().from(photos)).length, ocr: (await handle.db.select().from(ocrRows)).length, requests: (await handle.db.select().from(emissionRequests)).length };
}
it("previews all errors with zero writes and refuses a silent valid subset", async () => {
  const bytes = workbook(["invalid", "valid"], false, true);
  const before = await counts();
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  expect(preview.errors).toContainEqual(expect.objectContaining({ row: 3, code: "TOTAL_MISMATCH" }));
  expect(preview.rows).toHaveLength(1);
  expect(await counts()).toEqual(before);
  await expect(confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding })).rejects.toMatchObject({ status: 422 });
  expect(await counts()).toEqual(before);
  expect(issue).not.toHaveBeenCalled();
});
it("binds confirmation to immutable file, client configuration and environment", async () => {
  const bytes = workbook(["binding"]);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  const before = await counts();
  await expect(confirmInvoiceImport(handle.db, { ...input(workbook(["binding"], true)), binding: preview.binding })).rejects.toMatchObject({ status: 409 });
  await expect(confirmInvoiceImport(handle.db, { ...input(bytes), environment: "production", binding: preview.binding })).rejects.toMatchObject({ status: 409 });
  expect(await counts()).toEqual(before);
});
it("imports thirty synthetic sources directly approved without emission, then explicitly emits one and the approved remainder safely", async () => {
  const references = Array.from({ length: 30 }, (_, index) => `lifecycle-${index}`);
  const bytes = workbook(references);
  const before = await counts();
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  expect(preview.errors).toEqual([]);
  expect(await counts()).toEqual(before);
  const imported = await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  expect(imported.receipt.newCount).toBe(30);
  expect(imported.receipt.matchedCount).toBe(0);
  const rows = await listReviewInvoices(handle.db, imported.receipt.batchId);
  expect(rows).toHaveLength(30);
  expect(rows.every(row => row.source?.kind === "excel" && row.invoiceStatus === "APPROVED")).toBe(true);
  expect(await counts()).toEqual({ ...before, invoices: before.invoices + 30 });
  expect((await listBatches(handle.db)).find(batch => batch.id === imported.receipt.batchId)?.ticketCount).toBe(30);
  expect((await listReviewPage(handle.db, parseReviewQuery({ batch: imported.receipt.batchId, status: "ready" }))).total).toBe(30);
  expect(imported.approvedCount).toBe(30);
  expect(issue).not.toHaveBeenCalled();
  const deps = { db: handle.db, gateway, now, env };
  const service = rows.find(row => row.source?.kind === "excel" && row.source.data.concept === 2)!;
  const fiscal = await reviewEmissionInput(deps, service.invoiceId);
  expect(fiscal).toMatchObject({ concepto: 2, fecha: "2026-11-03", serviceFrom: "2026-11-01", serviceTo: "2026-11-03", paymentDue: "2026-11-10", items: [{ descripcion: service.source?.data.description, cantidad: "2", precioUnitarioCentavos: 5000, totalCentavos: 10000 }] });
  const single = await createEmissionRequest(handle.db, randomUUID(), { invoiceId: rows[0]!.invoiceId }, "homologacion", false, env);
  expect((await executeEmissionRequest(deps, single.id, single.attempt))[0]?.outcome).toBe("emitted");
  await executeEmissionRequest(deps, single.id, single.attempt);
  expect(issue).toHaveBeenCalledTimes(1);
  const batch = await createEmissionRequest(handle.db, randomUUID(), { batchId: imported.receipt.batchId }, "homologacion", false, env);
  expect(batch.invoiceIds).toHaveLength(29);
  expect((await executeEmissionRequest(deps, batch.id, batch.attempt)).every(result => result.outcome === "emitted")).toBe(true);
  await executeEmissionRequest(deps, batch.id, batch.attempt);
  expect(issue).toHaveBeenCalledTimes(30);
  expect((await listComprobanteOrigins(handle.db)).filter(origin => origin.batchId === imported.receipt.batchId)).toHaveLength(30);
  const replay = await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  expect(replay.repeated).toBe(true);
  expect(replay.receipt.id).toBe(imported.receipt.id);
  expect((await listReviewInvoices(handle.db, imported.receipt.batchId)).every(row => row.invoiceStatus === "EMITTED")).toBe(true);
});
it("deduplicates reordered rows by stable reference and rejects changed content atomically", async () => {
  const refs = ["reorder-a", "reorder-b"];
  const bytes = workbook(refs);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  const before = await counts();
  const changed = workbook(["new-reference", "reorder-a"], true);
  const conflict = await previewInvoiceImport(handle.db, input(changed));
  await expect(confirmInvoiceImport(handle.db, { ...input(changed), binding: conflict.binding })).rejects.toMatchObject({ status: 409 });
  expect(await counts()).toEqual(before);
});
it("replays reordered rows and concurrent confirmations without duplicate invoices", async () => {
  const rows = ["stable-a", "stable-b"].map(reference => [reference, "2026-11-03", "Consumidor final", "", "", reference, 1, 1, "100", "100", ""]);
  const bytes = generateInvoiceTemplate(rows);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  const before = await counts();
  const confirmations = await Promise.all([confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding }), confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding })]);
  expect(confirmations[0].receipt.id).toBe(confirmations[1].receipt.id);
  const reversed = generateInvoiceTemplate([...rows].reverse());
  const repreview = await previewInvoiceImport(handle.db, input(reversed));
  expect(repreview.rows.every(row => row.disposition === "matched")).toBe(true);
  const replay = await confirmInvoiceImport(handle.db, { ...input(reversed), binding: repreview.binding });
  expect(replay.receipt).toMatchObject({ newCount: 0, matchedCount: 2, batchId: confirmations[0].receipt.batchId });
  expect(await counts()).toEqual({ ...before, invoices: before.invoices + 2 });
});
it("matches previously corrected rows across changed bindings but rejects real changes atomically", async () => {
  const bytes = workbook(["corrected-replay", "corrected-replay-sibling"], false, true);
  const corrected = (total: string) => ({
    ...input(bytes),
    overrides: { version: INVOICE_EDIT_VERSION, rows: [{ row: 3, fields: { total } }] },
  });
  const initial = corrected("100.00");
  const preview = await previewInvoiceImport(handle.db, initial);
  expect(preview.errors).toEqual([]);
  expect((await confirmInvoiceImport(handle.db, { ...initial, binding: preview.binding })).approvedCount).toBe(2);
  const before = await counts();

  const selected = { ...initial, selection: { version: INVOICE_SELECTION_VERSION, excludedRows: [4] } };
  const repreview = await previewInvoiceImport(handle.db, selected);
  expect(repreview.binding).not.toBe(preview.binding);
  expect(repreview.rows).toMatchObject([{ externalReference: "corrected-replay", disposition: "matched" }]);
  expect((await confirmInvoiceImport(handle.db, { ...selected, binding: repreview.binding })).receipt)
    .toMatchObject({ newCount: 0, matchedCount: 1 });

  const regenerated = input(generateInvoiceTemplate([
    ["corrected-replay", "2026-11-03", "Consumidor final", "", "", "Real item corrected-replay", 1, 2, "50", "100", ""],
  ]));
  const regeneratedPreview = await previewInvoiceImport(handle.db, regenerated);
  expect(regeneratedPreview.binding).not.toBe(preview.binding);
  expect(regeneratedPreview.rows).toMatchObject([{ externalReference: "corrected-replay", disposition: "matched" }]);
  expect((await confirmInvoiceImport(handle.db, { ...regenerated, binding: regeneratedPreview.binding })).approvedCount).toBe(0);

  const changed = {
    ...initial,
    bytes: workbook(["corrected-replay", "new-with-conflict"]),
    overrides: { version: INVOICE_EDIT_VERSION, rows: [{ row: 3, fields: { unitPrice: "51", total: "102" } }] },
  };
  const conflict = await previewInvoiceImport(handle.db, changed);
  expect(conflict.errors).toEqual([]);
  expect(conflict.rows.map(row => row.disposition)).toEqual(["conflict", "new"]);
  await expect(confirmInvoiceImport(handle.db, { ...changed, binding: conflict.binding })).rejects.toMatchObject({ status: 409 });
  expect(await counts()).toEqual(before);
});
it("preserves OCR scheduling, duplicate warnings and shared batches when Excel rows coexist", async () => {
  const bytes = workbook(["mixed-source"]);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  const imported = await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  const [photo] = await handle.db.insert(photos).values({ batchId: imported.receipt.batchId, storageKey: "synthetic-mixed.png" }).returning();
  const [receipt] = await handle.db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Same receipt", date: "2026-11-03", amount: 100 }, confidence: {}, status: "CONFIDENT" }).returning();
  await handle.db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Same receipt", date: "2026-11-03", amount: 100 }, confidence: {}, status: "CONFIDENT" });
  await handle.db.insert(ocrDispatch).values({ rowId: receipt!.id, sentAt: now() });
  const page = await listReviewPage(handle.db, parseReviewQuery({ ticket: receipt!.id }));
  expect(page.rows.find(row => row.rowId === receipt!.id)).toMatchObject({ possibleDuplicate: true, ocrScheduling: "scheduled" });
  const storage = { delete: vi.fn(async () => {}), put: vi.fn(async () => {}), get: vi.fn(async () => new Uint8Array()) };
  for (const row of page.rows.filter(row => !row.source)) await deleteReceiptRow(handle.db, storage, row.rowId);
  expect((await listBatches(handle.db)).find(batch => batch.id === imported.receipt.batchId)?.ticketCount).toBe(1);
  expect((await listReviewInvoices(handle.db, imported.receipt.batchId))[0]?.source?.externalReference).toBe("mixed-source");
});
it("retains reference tombstones when deleting unapproved Excel rows and never touches receipt storage", async () => {
  const bytes = workbook(["delete-source"]);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  const imported = await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  const [row] = await listReviewInvoices(handle.db, imported.receipt.batchId);
  await legacyPending(row!.invoiceId);
  expect(await deleteExcelRow(handle.db, row!.rowId)).toEqual({ deleted: true, cleanup: "complete" });
  expect(await listReviewInvoices(handle.db, imported.receipt.batchId)).toEqual([]);
  await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  expect(await listReviewInvoices(handle.db, imported.receipt.batchId)).toEqual([]);
});
it("rejects stale displayed approvals and protects approved Excel data from editing or removal", async () => {
  const bytes = workbook(["immutable-approval"]);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  const imported = await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  const [original] = await listReviewInvoices(handle.db, imported.receipt.batchId);
  if (!original?.source) throw new Error("Missing source");
  const client = { cuit: original.issuerCuit, razonSocial: original.razonSocial, ptoVta: original.ptoVta, condicionIva: original.issuerCondition };
  await legacyPending(original.invoiceId);
  const stale = createApprovalSnapshot({ id: original.rowId, ...original }, client, "homologacion");
  await saveExcelCorrections(handle.db, original.invoiceId, { ...original.source.data, description: "Fresh description", revision: 1 });
  await markInvoiceReviewed(handle.db, original.invoiceId);
  const isolatedGateway = new ArcaGatewayFake(undefined, now);
  const emit = vi.spyOn(isolatedGateway, "issueInvoice");
  await expect(approveInvoice(handle.db, isolatedGateway, original.invoiceId, now, stale, "homologacion")).rejects.toThrow(/stale/);
  const [current] = await listReviewInvoices(handle.db, imported.receipt.batchId);
  if (!current?.source) throw new Error("Missing current source");
  await approveInvoice(handle.db, isolatedGateway, current.invoiceId, now, createApprovalSnapshot({ id: current.rowId, ...current }, client, "homologacion"), "homologacion");
  await expect(saveExcelCorrections(handle.db, current.invoiceId, { ...current.source.data, revision: 2 })).rejects.toMatchObject({ status: 409 });
  await expect(deleteExcelRow(handle.db, current.rowId)).rejects.toMatchObject({ status: 409 });
  expect(emit).not.toHaveBeenCalled();
});
it("keeps Excel edits revision-bound and requires a fresh review", async () => {
  const bytes = workbook(["edit"]);
  const preview = await previewInvoiceImport(handle.db, input(bytes));
  const imported = await confirmInvoiceImport(handle.db, { ...input(bytes), binding: preview.binding });
  const [row] = await listReviewInvoices(handle.db, imported.receipt.batchId);
  if (!row?.source) throw new Error("Missing source");
  await legacyPending(row.invoiceId);
  await markInvoiceReviewed(handle.db, row.invoiceId);
  const change = { ...row.source.data, description: "Corrected real item", revision: row.source.revision };
  await saveExcelCorrections(handle.db, row.invoiceId, change);
  await expect(saveExcelCorrections(handle.db, row.invoiceId, change)).rejects.toMatchObject({ status: 409 });
  const [updated] = await listReviewInvoices(handle.db, imported.receipt.batchId);
  expect(updated).toMatchObject({ invoiceStatus: "PENDING", source: { revision: 2, data: { description: "Corrected real item" } } });
});
