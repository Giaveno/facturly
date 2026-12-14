import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import { batches, clients, comprobantes, historyFiscalEvidence, historyImportObservations, historyImportReceipts, invoices, issuedInvoices, ocrRows, photos } from "@/lib/db/schema";
import { loadHistoryEvidence, readHistoryEvidence } from "./evidence";

const cuit = "20123456786";
describe("historical evidence sources and migration 0015", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let clientId: string;
  beforeEach(async () => {
    handle = await createTestDb();
    const [client] = await handle.db.insert(clients).values({ cuit, razonSocial: "Synthetic", ptoVta: 9, condicionIva: "ri" }).returning();
    clientId = client!.id;
  });
  afterEach(async () => { await handle.close(); });
  async function legacy(number: number, overrides: Partial<typeof issuedInvoices.$inferInsert> = {}, invoiceOverrides: Partial<typeof invoices.$inferInsert> = {}) {
    const [batch] = await handle.db.insert(batches).values({ clientId }).returning();
    const [photo] = await handle.db.insert(photos).values({ batchId: batch!.id, storageKey: "synthetic" }).returning();
    const [row] = await handle.db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Synthetic", amount: 30000, date: "2026-11-03" }, confidence: {} }).returning();
    const [invoice] = await handle.db.insert(invoices).values({ clientId, ocrRowId: row!.id, status: "EMITTED", fechaEmision: "2026-11-03", moneda: "PES", cotizacion: 1, importeTotalCentavos: 3000000, ...invoiceOverrides }).returning();
    await handle.db.insert(issuedInvoices).values({ invoiceId: invoice!.id, environment: "production", cuit, ptoVta: 2, cbteTipo: 11, cbteNro: number, cae: "12345678901234", importeTotalCentavos: 3000000, ...overrides });
  }
  async function modern(total = 3000000) {
    await handle.db.insert(comprobantes).values({ empresaId: clientId, ambiente: "produccion", emisorCuit: cuit, emisorCondicionIva: "ri", cbteTipo: 11, ptoVta: 2, cbteNro: 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: "2026-11-03", importeNetoCentavos: total, importeIvaCentavos: 0, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: total, estado: "aprobado", cae: "12345678901234", caeVto: "2026-11-13", idempotencyKey: crypto.randomUUID() });
  }
  it("selects only explicit fiscal fields, never receiver fields or broad table projections", async () => {
    await legacy(1); await modern();
    const select = vi.spyOn(handle.db, "select");
    expect(await readHistoryEvidence(handle.db, clientId)).toHaveLength(1);
    const selections = select.mock.calls.map(call => call[0]);
    expect(selections.length).toBeGreaterThan(0);
    for (const selection of selections) {
      expect(selection).toBeDefined();
      expect(Object.keys(selection ?? {})).not.toContain("invoice");
      expect(Object.keys(selection ?? {})).not.toContain("issued");
      expect(Object.keys(selection ?? {}).some(key => /receptor|docNro|docTipo|fields|credential|caeVto/i.test(key))).toBe(false);
    }
    select.mockRestore();
  });
  it("normalizes production/produccion and issuer formatting, deduplicating modern and legacy", async () => {
    await legacy(1, { cuit: "20-12345678-6" });
    await modern();
    expect(await loadHistoryEvidence(handle.db, clientId)).toHaveLength(2);
    const evidence = await readHistoryEvidence(handle.db, clientId);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ fiscalKey: `produccion:${cuit}:2:11:1`, totalCentavos: 3000000, currency: "PES", exchangeRate: "1" });
  });
  it("excludes legacy reservations, unknown environment, homologation, rejected and mismatched issuers", async () => {
    await legacy(1, { cae: null });
    await legacy(2, { environment: null });
    await legacy(3, { environment: "homologacion" });
    await legacy(4, {}, { status: "EMIT_FAILED" });
    await legacy(5, { cuit: "30710145764" });
    await legacy(6, {}, { status: "EMITTING" });
    expect(await readHistoryEvidence(handle.db, clientId)).toEqual([]);
  });
  it("fails closed on conflicting local-local evidence and unsafe amounts", async () => {
    await legacy(1);
    await modern(1);
    await expect(readHistoryEvidence(handle.db, clientId)).rejects.toThrow("CONFLICTING_IDENTITY");
    await legacy(2, { importeTotalCentavos: 9007199254740992 });
    await expect(loadHistoryEvidence(handle.db, clientId)).rejects.toThrow("INVALID_LOCAL_EVIDENCE");
  });
  it("migration enforces canonical uniqueness, safe production money, receipts, provenance and immutable rows", async () => {
    const base: typeof historyFiscalEvidence.$inferInsert = { clientId, issuerCuit: cuit, environment: "produccion", pointOfSale: 2, documentType: 11, documentNumber: 1, date: "2026-11-03", currency: "PES", totalCentavos: 3000000, exchangeRate: "1" };
    const [evidence] = await handle.db.insert(historyFiscalEvidence).values(base).returning();
    await expect(handle.db.insert(historyFiscalEvidence).values(base)).rejects.toThrow();
    await expect(handle.db.insert(historyFiscalEvidence).values({ ...base, documentNumber: 2, totalCentavos: 9007199254740992 })).rejects.toThrow();
    await expect(handle.db.execute(sql`INSERT INTO history_fiscal_evidence (client_id,issuer_cuit,environment,point_of_sale,document_type,document_number,document_date,currency,total_centavos,exchange_rate) VALUES (${clientId},${cuit},'homologacion',2,11,2,'2026-11-03','PES',100,'1')`)).rejects.toThrow();
    const receiptInput = { clientId, issuerCuit: cuit, fileHash: "a".repeat(64), from: "2026-01-01", to: "2026-12-31", coverageDeclared: true, documentCount: 1, newCount: 1, matchedCount: 0 };
    const [receipt] = await handle.db.insert(historyImportReceipts).values(receiptInput).returning();
    await expect(handle.db.insert(historyImportReceipts).values(receiptInput)).rejects.toThrow();
    await handle.db.insert(historyImportObservations).values({ receiptId: receipt!.id, evidenceId: evidence!.id, authorizationCode: "123" });
    await expect(handle.db.update(historyFiscalEvidence).set({ totalCentavos: 1 }).where(eq(historyFiscalEvidence.id, evidence!.id))).rejects.toThrow();
    await expect(handle.db.update(historyImportReceipts).set({ newCount: 0, matchedCount: 1 }).where(eq(historyImportReceipts.id, receipt!.id))).rejects.toThrow();
    await expect(handle.db.update(historyImportObservations).set({ authorizationCode: "456" })).rejects.toThrow();
    expect(await readHistoryEvidence(handle.db, clientId)).toMatchObject([{ totalCentavos: 3000000 }]);
  });
});
