import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import { auditLog, batches, clients, invoices, ocrRows, photos, ocrDispatch, issuedInvoices, comprobantes } from "@/lib/db/schema";
import { queueUpload } from "@/lib/pipeline/ingest";
import { dispatchOcrRow, retryOcrRow, recoverOcrDispatches, type OcrEvent } from "./recovery";
import { processOcrRow } from "./process";
import { OcrFake } from "@/adapters/ocr/ocr.fake";
import type { Db } from "@/lib/db/types";
let db: Db;
let close: () => Promise<void>;
let company: string;
let sequence = 0;
async function upload() {
  return (await queueUpload(company, [{ storageKey: `retry-${sequence}.jpg`, image: new Uint8Array([sequence++]) }], { db })).rows[0]!.id;
}
async function snapshot() {
  return { rows: await db.select().from(ocrRows), photos: await db.select().from(photos), batches: await db.select().from(batches), invoices: await db.select().from(invoices), audit: await db.select().from(auditLog), dispatch: await db.select().from(ocrDispatch), reservations: await db.select().from(issuedInvoices), fiscal: await db.select().from(comprobantes) };
}
beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const [record] = await db.insert(clients).values({ cuit: "20123456786", razonSocial: "A", ptoVta: 1, condicionIva: "ri" }).returning();
  company = record!.id;
});
afterAll(async () => close());
it("recovers persisted undispatched rows with stable delivery identity after partial scheduling", async () => {
  const id = await upload();
  const failing = vi.fn(async (event: OcrEvent) => { throw new Error(`offline ${event.id}`); });
  await expect(dispatchOcrRow(db, id, failing)).rejects.toThrow("offline");
  const sent: string[] = [];
  const send = vi.fn(async (event: { id: string }) => { sent.push(event.id); });
  expect(await recoverOcrDispatches(db, send)).toBe(1);
  expect(await recoverOcrDispatches(db, send)).toBe(0);
  expect(sent).toEqual([failing.mock.calls[0]![0].id]);
  expect((await db.select().from(ocrRows).where(eq(ocrRows.id, id)))[0]!.status).toBe("PENDING");
});
it("retries FAILED extraction from its stored image once across repeated and concurrent requests", async () => {
  const id = await upload();
  await processOcrRow(db, { extract: async () => { throw new Error("OCR unavailable"); } }, id, async () => new Uint8Array([0]));
  const before = await snapshot();
  const send = vi.fn(async (event: OcrEvent) => event.id);
  await Promise.all([retryOcrRow(db, id, send), retryOcrRow(db, id, send)]);
  await retryOcrRow(db, id, send);
  const after = await snapshot();
  expect(after.rows).toHaveLength(before.rows.length);
  expect(after.photos).toEqual(before.photos);
  expect(after.batches).toEqual(before.batches);
  expect(after.invoices).toEqual(before.invoices);
  expect(after.audit.length).toBe(before.audit.length + 1);
  expect(new Set(send.mock.calls.map(call => call[0].id)).size).toBe(1);
  const read = vi.fn(async () => new Uint8Array([0]));
  await processOcrRow(db, new OcrFake(), id, read);
  expect(read).toHaveBeenCalledWith(`retry-${sequence - 1}.jpg`);
  expect((await db.select().from(ocrRows).where(eq(ocrRows.id, id)))[0]!.status).toBe("CONFIDENT");
});
it.each(["APPROVED", "EMITTING", "EMITTED", "EMIT_ERROR", "EMIT_FAILED", "REJECTED", "REVIEWED"] as const)("never resets invoice %s or emits fiscal events", async status => {
  const id = await upload();
  await db.update(ocrRows).set({ status: "FAILED", error: "failed" }).where(eq(ocrRows.id, id));
  await db.insert(invoices).values({ ocrRowId: id, clientId: company, status });
  const before = await snapshot();
  const send = vi.fn(async () => {});
  await expect(retryOcrRow(db, id, send)).rejects.toThrow("OCR retry is not available for this ticket");
  expect(send).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);
});
it.each(["incierto", "rechazado", "aprobado", "pendiente"] as const)("retains canonical fiscal %s even if the legacy invoice is PENDING", async estado => {
  const id = await upload();
  await db.update(ocrRows).set({ status: "FAILED", error: "failed" }).where(eq(ocrRows.id, id));
  const [invoice] = await db.insert(invoices).values({ ocrRowId: id, clientId: company }).returning();
  const { reviewIdempotencyKey } = await import("@/lib/emission/review-emission-service");
  await db.insert(comprobantes).values({ empresaId: company, ambiente: "homologacion", emisorCuit: "20123456786", emisorCondicionIva: "ri", cbteTipo: 1, ptoVta: 1, cbteNro: sequence, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: "2026-10-28", importeNetoCentavos: 100, importeIvaCentavos: 0, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: 100, estado, cae: estado === "aprobado" ? "70000000000001" : null, caeVto: "2026-11-07", idempotencyKey: reviewIdempotencyKey(invoice!.id) });
  const before = await snapshot();
  const send = vi.fn(async () => {});
  await expect(retryOcrRow(db, id, send)).rejects.toThrow("OCR retry is not available for this ticket");
  expect(send).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);
});
it("rejects a PENDING invoice with a fiscal reservation without resetting its row", async () => {
  const id = await upload();
  await db.update(ocrRows).set({ status: "FAILED", error: "failed" }).where(eq(ocrRows.id, id));
  const [invoice] = await db.insert(invoices).values({ ocrRowId: id, clientId: company }).returning();
  await db.insert(issuedInvoices).values({ invoiceId: invoice!.id, cuit: "20123456786", ptoVta: 1, cbteTipo: 1, cbteNro: 1, importeTotalCentavos: 100 });
  const before = await snapshot();
  await expect(retryOcrRow(db, id, async () => {})).rejects.toThrow("OCR retry is not available for this ticket");
  expect(await snapshot()).toEqual(before);
});
it("recovers an interrupted OCR claim and rejects its late completion", async () => {
  const id = await upload();
  let release: (() => void) | undefined;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let reading: (() => void) | undefined;
  const started = new Promise<void>(resolve => { reading = resolve; });
  const old = processOcrRow(db, new OcrFake(), id, async () => { reading?.(); await waiting; return new Uint8Array([1]); });
  await started;
  await db.update(ocrDispatch).set({ startedAt: new Date(Date.now() - 16 * 60_000) }).where(eq(ocrDispatch.rowId, id));
  await retryOcrRow(db, id, async () => {});
  await processOcrRow(db, new OcrFake(), id, async () => new Uint8Array([0]));
  release?.();
  await old;
  expect((await db.select().from(ocrRows).where(eq(ocrRows.id, id)))[0]!.status).toBe("CONFIDENT");
});
it("fences a late dispatch acknowledgement and delivery after a failed retry creates a replacement intent", async () => {
  const id = await upload();
  let release: (() => void) | undefined;
  const acknowledgement = new Promise<void>(resolve => { release = resolve; });
  let notify: ((event: OcrEvent) => void) | undefined;
  const started = new Promise<OcrEvent>(resolve => { notify = resolve; });
  const oldDispatch = dispatchOcrRow(db, id, async event => { notify?.(event); await acknowledgement; });
  const oldEvent = await started;
  try {
    await db.update(ocrRows).set({ status: "FAILED", error: "Extraction failed before acknowledgement" }).where(eq(ocrRows.id, id));
    await expect(retryOcrRow(db, id, async () => { throw new Error("Replacement dispatch unavailable"); })).rejects.toThrow("Replacement dispatch unavailable");
  } finally { release?.(); await oldDispatch; }
  const [replacement] = await db.select().from(ocrDispatch).where(eq(ocrDispatch.rowId, id));
  expect(replacement!.attempt).not.toBe(oldEvent.data.attempt);
  expect(replacement!.sentAt).toBeNull();
  const before = await snapshot();
  const read = vi.fn(async () => new Uint8Array([0]));
  const extract = vi.fn((image: Uint8Array) => new OcrFake().extract(image));
  expect(await processOcrRow(db, { extract }, id, read, oldEvent.data.attempt)).toEqual({ id, status: "PENDING" });
  expect(read).not.toHaveBeenCalled();
  expect(extract).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);
  const send = vi.fn(async (event: OcrEvent) => event.id);
  expect(await recoverOcrDispatches(db, send)).toBe(1);
  expect(send).toHaveBeenCalledExactlyOnceWith({ id: `ocr-${id}-${replacement!.attempt}`, name: "ocr/row.pending", data: { rowId: id, attempt: replacement!.attempt } });
  expect(await recoverOcrDispatches(db, send)).toBe(0);
});
it("rejects nonexistent rows without changing data", async () => {
  const before = await snapshot();
  await expect(retryOcrRow(db, "00000000-0000-4000-8000-000000000000", async () => {})).rejects.toThrow("Ticket not found");
  expect(await snapshot()).toEqual(before);
});
