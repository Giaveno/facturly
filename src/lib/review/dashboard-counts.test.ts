import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { auditLog, batches, clients, comprobantes, emissionRequestItems, emissionRequests, excelInvoiceRows, invoiceImportReceipts, invoices, ocrRows, photos } from "@/lib/db/schema";
import type { NormalizedInvoiceRow } from "@/lib/invoice-import/contract";
import { countDashboardReview } from "./pagination";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";

let handle: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { handle = await createTestDb(); });
afterAll(async () => { await handle.close(); });
it("counts empty operational evidence as true zero", async () => {
  expect(await countDashboardReview(handle.db)).toEqual({ pending: 0, reviewed: 0, extractionFailed: 0, approved: 0 });
});
it("counts all dates and both sources once, excluding fiscal-only errors and stale terminal extraction failures without writes", async () => {
  const [owner] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Synthetic", ptoVta: 1, condicionIva: "ri" }).returning();
  if (!owner) throw new Error("fixture");
  const [batch] = await handle.db.insert(batches).values({ clientId: owner.id, name: "Synthetic" }).returning();
  if (!batch) throw new Error("fixture");
  const [photo] = await handle.db.insert(photos).values({ batchId: batch.id, storageKey: "synthetic" }).returning();
  if (!photo) throw new Error("fixture");
  const requestId = randomUUID();
  await handle.db.insert(emissionRequests).values({ id: requestId, scope: "synthetic", invoiceIds: [] });
  const states = ["PENDING", "REVIEWED", "APPROVED", "EMITTED", "REJECTED", "EMIT_ERROR", "EMIT_FAILED"] as const;
  for (const status of states) {
    const [row] = await handle.db.insert(ocrRows).values({ photoId: photo.id, status: "FAILED", fields: { name: "Synthetic", date: "2020-01-01", amount: 100 }, confidence: {} }).returning();
    if (!row) throw new Error("fixture");
    await handle.db.insert(invoices).values({ ocrRowId: row.id, clientId: owner.id, status });
  }
  for (const state of ["queued", "processing"] as const) {
    const [row] = await handle.db.insert(ocrRows).values({ photoId: photo.id, status: "FAILED", fields: { name: "Synthetic", date: "2020-01-01", amount: 100 }, confidence: {} }).returning();
    if (!row) throw new Error("fixture");
    const [invoice] = await handle.db.insert(invoices).values({ ocrRowId: row.id, clientId: owner.id, status: "APPROVED" }).returning();
    if (!invoice) throw new Error("fixture");
    await handle.db.insert(emissionRequestItems).values({ invoiceId: invoice.id, requestId, state });
  }
  for (const outcome of ["failed_permanent", "failed_transient"] as const) {
    const [row] = await handle.db.insert(ocrRows).values({ photoId: photo.id, status: "FAILED", fields: { name: "Synthetic", date: "2020-01-01", amount: 100 }, confidence: {} }).returning();
    if (!row) throw new Error("fixture");
    const [invoice] = await handle.db.insert(invoices).values({ ocrRowId: row.id, clientId: owner.id, status: "APPROVED" }).returning();
    if (!invoice) throw new Error("fixture");
    await handle.db.insert(emissionRequestItems).values({ invoiceId: invoice.id, requestId, state: "completed", result: { invoiceId: invoice.id, outcome } });
  }
  for (const status of ["PENDING", "REVIEWED"] as const) {
    const [row] = await handle.db.insert(ocrRows).values({ photoId: photo.id, status: "CONFIDENT", fields: { name: "Synthetic", date: "2020-01-01", amount: 100 }, confidence: {} }).returning();
    if (!row) throw new Error("fixture");
    await handle.db.insert(invoices).values([{ ocrRowId: row.id, clientId: owner.id, status }, { ocrRowId: row.id, clientId: owner.id, status }]);
  }
  await handle.db.insert(ocrRows).values({ photoId: photo.id, status: "PENDING", fields: { name: "Synthetic", date: "2020-01-01", amount: 100 }, confidence: {} });
  const [receipt] = await handle.db.insert(invoiceImportReceipts).values({ clientId: owner.id, batchId: batch.id, fileName: "synthetic.xlsx", fileHash: "synthetic", binding: "synthetic", newCount: 4, matchedCount: 0 }).returning();
  if (!receipt) throw new Error("fixture");
  const data: NormalizedInvoiceRow = { row: 1, externalReference: "synthetic", date: "2020-01-01", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Synthetic", concept: 1, quantity: "1", unitPriceCentavos: 100, totalCentavos: 100, taxRate: null };
  for (const status of ["PENDING", "REVIEWED", "APPROVED", "REJECTED"] as const) {
    const [row] = await handle.db.insert(excelInvoiceRows).values({ clientId: owner.id, batchId: batch.id, receiptId: receipt.id, externalReference: status, contentHash: status, original: data, data, deletedAt: status === "REJECTED" ? new Date() : null }).returning();
    if (!row) throw new Error("fixture");
    await handle.db.insert(invoices).values({ excelRowId: row.id, clientId: owner.id, status: status === "REJECTED" ? "PENDING" : status });
  }
  for (const [index, estado] of ["aprobado", "incierto", "rechazado", "pendiente"].entries()) {
    if (estado !== "aprobado" && estado !== "incierto" && estado !== "rechazado" && estado !== "pendiente") throw new Error("fixture");
    const [row] = await handle.db.insert(ocrRows).values({ photoId: photo.id, status: "FAILED", fields: { name: "Synthetic", date: "2020-01-01", amount: 100 }, confidence: {} }).returning();
    if (!row) throw new Error("fixture");
    const [invoice] = await handle.db.insert(invoices).values({ ocrRowId: row.id, clientId: owner.id, status: "PENDING" }).returning();
    if (!invoice) throw new Error("fixture");
    await handle.db.insert(comprobantes).values({ empresaId: owner.id, ambiente: "homologacion", emisorCuit: owner.cuit, emisorCondicionIva: "ri", cbteTipo: 1, ptoVta: 1, cbteNro: index + 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: "2020-01-01", importeNetoCentavos: 100, importeIvaCentavos: 0, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: 100, idempotencyKey: reviewIdempotencyKey(invoice.id), estado, cae: estado === "aprobado" ? "70000000000001" : null, caeVto: "2020-01-11" });
  }
  const before = { invoices: await handle.db.select().from(invoices), audits: await handle.db.select().from(auditLog), rows: await handle.db.select().from(ocrRows) };
  expect(await countDashboardReview(handle.db)).toEqual({ pending: 2, reviewed: 2, extractionFailed: 2, approved: 2 });
  const [sibling] = await handle.db.insert(clients).values({ cuit: "20329642330", razonSocial: "Sibling", ptoVta: 1, condicionIva: "ri" }).returning();
  if (!sibling) throw new Error("fixture");
  const [siblingBatch] = await handle.db.insert(batches).values({ clientId: sibling.id, name: "Sibling" }).returning();
  if (!siblingBatch) throw new Error("fixture");
  const [siblingPhoto] = await handle.db.insert(photos).values({ batchId: siblingBatch.id, storageKey: "sibling" }).returning();
  if (!siblingPhoto) throw new Error("fixture");
  await handle.db.insert(ocrRows).values({ photoId: siblingPhoto.id, status: "CONFIDENT", fields: { name: "Scoped receipt", amount: 100, date: "2019-01-01" }, confidence: {} });
  expect(await countDashboardReview(handle.db, owner.id)).toEqual({ pending: 2, reviewed: 2, extractionFailed: 2, approved: 2 });
  expect(await countDashboardReview(handle.db, sibling.id)).toEqual({ pending: 1, reviewed: 0, extractionFailed: 0, approved: 0 });
  expect(await countDashboardReview(handle.db)).toEqual({ pending: 3, reviewed: 2, extractionFailed: 2, approved: 2 });
  expect({ invoices: await handle.db.select().from(invoices), audits: await handle.db.select().from(auditLog), rows: (await handle.db.select().from(ocrRows)).filter(row => row.photoId === photo.id) }).toEqual(before);
});
