import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import { clients, comprobantes, invoices } from "@/lib/db/schema";
import { queueUpload, processUpload } from "@/lib/pipeline/ingest";
import { OcrFake } from "@/adapters/ocr/ocr.fake";
import { listReviewInvoices } from "@/lib/review/read-model";
import { closeBatch, listBatches, renameBatch } from "./batches";

describe("operational batches", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let company: string;
  let other: string;
  const images = [{ storageKey: "synthetic.jpg", image: new Uint8Array([0]) }];
  beforeAll(async () => {
    handle = await createTestDb();
    const rows = await handle.db.insert(clients).values([
      { cuit: "20123456786", razonSocial: "First", ptoVta: 1, condicionIva: "ri" },
      { cuit: "30710145764", razonSocial: "Second", ptoVta: 1, condicionIva: "ri" },
    ]).returning();
    company = rows[0]!.id;
    other = rows[1]!.id;
  });
  afterAll(async () => { await handle.close(); });

  it("creates an editable readable default and validates names without changing counts", async () => {
    const result = await queueUpload(company, images, { db: handle.db });
    const original = (await listBatches(handle.db)).find(batch => batch.id === result.batchId)!;
    expect(original.name).toMatch(/^Lote /);
    await renameBatch(handle.db, result.batchId, "  Abril  ");
    expect((await listBatches(handle.db)).find(batch => batch.id === result.batchId)?.name).toBe("Abril");
    const before = await listBatches(handle.db);
    for (const name of ["", " ", "a".repeat(101), "bad\nname", "<script>"]) {
      await expect(renameBatch(handle.db, result.batchId, name)).rejects.toThrow("Invalid batch name");
    }
    expect(await listBatches(handle.db)).toEqual(before);
    await renameBatch(handle.db, result.batchId, "a".repeat(100));
    expect((await listBatches(handle.db)).find(batch => batch.id === result.batchId)?.name).toHaveLength(100);
  });

  it("retains 200 tickets from twenty requests in one company and scopes review and counts", async () => {
    const first = await queueUpload(company, Array.from({ length: 10 }, () => images[0]!), { db: handle.db }, { name: "200 tickets" });
    for (let request = 1; request < 20; request++) {
      const result = await queueUpload(company, Array.from({ length: 10 }, () => images[0]!), { db: handle.db }, { batchId: first.batchId });
      expect(result.batchId).toBe(first.batchId);
    }
    const batch = (await listBatches(handle.db)).find(batch => batch.id === first.batchId)!;
    expect(batch).toMatchObject({ name: "200 tickets", clientId: company, ticketCount: 200, counts: { processing: 200, pending: 0 } });
    expect(await listReviewInvoices(handle.db, first.batchId)).toHaveLength(200);
    const before = await listBatches(handle.db);
    await expect(queueUpload(other, images, { db: handle.db }, { batchId: first.batchId })).rejects.toThrow("Batch belongs to another company");
    await expect(queueUpload(company, images, { db: handle.db }, { batchId: randomUUID() })).rejects.toThrow("Batch not found");
    await expect(closeBatch(handle.db, first.batchId)).rejects.toThrow("Batch still has unfinished work");
    expect(await listBatches(handle.db)).toEqual(before);
  });

  it("closes non-destructively only after terminal work and rejects subsequent appends", async () => {
    const result = await processUpload(company, images, { db: handle.db, ocr: new OcrFake() }, { name: "Terminal" });
    const [row] = await listReviewInvoices(handle.db, result.batchId);
    await handle.db.update(invoices).set({ status: "REJECTED", discardReason: "Synthetic rejection" }).where(eq(invoices.id, row!.invoiceId));
    await closeBatch(handle.db, result.batchId);
    const before = await listBatches(handle.db);
    expect(before.find(batch => batch.id === result.batchId)).toMatchObject({ ticketCount: 1, counts: { rejected: 1 }, closed: true });
    await expect(processUpload(company, images, { db: handle.db, ocr: new OcrFake() }, { batchId: result.batchId })).rejects.toThrow("Batch is closed");
    expect(await listBatches(handle.db)).toEqual(before);
    expect(await listReviewInvoices(handle.db, result.batchId)).toHaveLength(1);
  });

  it.each(["PENDING", "REVIEWED", "APPROVED", "EMITTING", "EMIT_ERROR", "EMIT_FAILED"] as const)("refuses closure with %s work without changing the public projection", async status => {
    const result = await processUpload(company, images, { db: handle.db, ocr: new OcrFake() });
    const [row] = await listReviewInvoices(handle.db, result.batchId);
    await handle.db.update(invoices).set({ status }).where(eq(invoices.id, row!.invoiceId));
    const before = await listBatches(handle.db);
    await expect(closeBatch(handle.db, result.batchId)).rejects.toThrow("Batch still has unfinished work");
    expect(await listBatches(handle.db)).toEqual(before);
  });

  it.each(["aprobado", "incierto", "rechazado", "pendiente"] as const)("counts canonical %s without fiscal writes and only closes approved results", async estado => {
    const result = await processUpload(company, images, { db: handle.db, ocr: new OcrFake() });
    const [row] = await listReviewInvoices(handle.db, result.batchId);
    await handle.db.update(invoices).set({ status: "APPROVED" }).where(eq(invoices.id, row!.invoiceId));
    const { reviewIdempotencyKey } = await import("@/lib/emission/review-emission-service");
    await handle.db.insert(comprobantes).values({ empresaId: company, ambiente: "homologacion", emisorCuit: "20123456786", emisorCondicionIva: "ri", cbteTipo: 1, ptoVta: 1, cbteNro: ["aprobado", "incierto", "rechazado", "pendiente"].indexOf(estado) + 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: "2026-04-01", importeNetoCentavos: 100, importeIvaCentavos: 0, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: 100, estado, cae: estado === "aprobado" ? "70000000000001" : null, caeVto: "2026-04-11", idempotencyKey: reviewIdempotencyKey(row!.invoiceId) });
    const before = await listBatches(handle.db);
    const batch = before.find(batch => batch.id === result.batchId)!;
    expect(batch.counts[estado === "aprobado" ? "history" : estado === "pendiente" ? "processing" : "problems"]).toBe(1);
    if (estado === "aprobado") await closeBatch(handle.db, result.batchId);
    else {
      await expect(closeBatch(handle.db, result.batchId)).rejects.toThrow("Batch still has unfinished work");
      expect(await listBatches(handle.db)).toEqual(before);
    }
    expect((await listReviewInvoices(handle.db, result.batchId))[0]?.invoiceStatus).toBe(estado === "aprobado" ? "EMITTED" : estado === "incierto" ? "EMIT_ERROR" : estado === "rechazado" ? "EMIT_FAILED" : "EMITTING");
  });

  it.each(["close-first", "append-first"])("serializes append versus close through their shared transaction boundary: %s", async order => {
    const result = await queueUpload(company, [], { db: handle.db });
    const close = () => closeBatch(handle.db, result.batchId);
    const append = () => queueUpload(company, images, { db: handle.db }, { batchId: result.batchId });
    const outcomes = await Promise.allSettled(order === "close-first" ? [close(), append()] : [append(), close()]);
    expect(outcomes.filter(outcome => outcome.status === "fulfilled")).toHaveLength(1);
    const batch = (await listBatches(handle.db)).find(batch => batch.id === result.batchId)!;
    expect(batch.closed ? batch.ticketCount === 0 : batch.ticketCount === 1).toBe(true);
  });
});
