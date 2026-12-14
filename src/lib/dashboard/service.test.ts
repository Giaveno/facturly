import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import * as evidence from "@/lib/history-import/evidence";
import * as XLSX from "xlsx";
import { confirmHistoryImport } from "@/lib/history-import/service";
import { createTestDb } from "@/test-support/test-db";
import { clients, comprobantes, historyFiscalEvidence, historyImportReceipts } from "@/lib/db/schema";
import { getClientDashboard, getPortfolioDashboard } from "./service";

const cuit = "20123456786";
describe("dashboard public read models", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let clientId: string;
  beforeEach(async () => {
    handle = await createTestDb();
    const [client] = await handle.db.insert(clients).values({ cuit, razonSocial: "Synthetic", ptoVta: 9, condicionIva: "ri" }).returning();
    clientId = client!.id;
  });
  afterEach(async () => { await handle.close(); });
  async function imported(number: number, date = "2026-11-03", totalCentavos = 100, currency: "PES" | "DOL" = "PES", documentType: 11 | 12 | 13 = 11, pointOfSale = 1) {
    await handle.db.insert(historyFiscalEvidence).values({ clientId, issuerCuit: cuit, pointOfSale, documentType, documentNumber: number, date, currency, totalCentavos, exchangeRate: "1" });
  }
  async function receipt(from: string, to: string) {
    await handle.db.insert(historyImportReceipts).values({ clientId, issuerCuit: cuit, fileHash: crypto.randomUUID().replace(/-/g, "").padEnd(64, "a"), from, to, coverageDeclared: true, documentCount: 0, newCount: 0, matchedCount: 0 });
  }
  async function modern(total = 3000000, extra: Partial<typeof comprobantes.$inferInsert> = {}) {
    await handle.db.insert(comprobantes).values({ empresaId: clientId, ambiente: "produccion", emisorCuit: cuit, emisorCondicionIva: "ri", cbteTipo: 11, ptoVta: 2, cbteNro: 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: "2026-11-03", importeNetoCentavos: total, importeIvaCentavos: 0, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: total, estado: "aprobado", cae: "123", caeVto: "2026-11-13", idempotencyKey: crypto.randomUUID(), ...extra });
  }
  it("returns the persisted point of sale only on the detail client read", async () => {
    const transaction = vi.spyOn(handle.db, "transaction");
    const result = await getClientDashboard(handle.db, clientId, "2026-11-03");
    expect(result).toMatchObject({ status: "ready", client: { id: clientId, cuit, razonSocial: "Synthetic", condicionIva: "ri", ptoVta: 9 } });
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: "repeatable read", accessMode: "read only" });
    transaction.mockRestore();
  });
  it("preserves the portfolio client projection without a point-of-sale property", async () => {
    const result = await getPortfolioDashboard(handle.db, "2026-11-03");
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("ready");
    expect(result.clients.map(row => row.client)).toEqual([{ id: clientId, cuit, razonSocial: "Synthetic", condicionIva: "ri" }]);
    expect(result.clients[0]?.client).not.toHaveProperty("ptoVta");
  });
  it("counts nine fiscal identities, not ten, with imported/local provenance and no writes", async () => {
    await modern();
    for (let n = 51; n <= 58; n++) await imported(n, "2026-11-03", 31456250);
    await imported(1, "2026-11-03", 3000000, "PES", 11, 2);
    await receipt("2025-12-01", "2026-11-03");
    const result = await getClientDashboard(handle.db, clientId, "2026-11-03");
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("ready");
    expect(result.metrics?.currentMonth).toMatchObject({ documentCount: 9, lastDocumentDate: "2026-11-03", totals: [{ currency: "PES", totalCentavos: 254650000 }] });
    expect(result.metrics?.rolling12).toMatchObject({ from: "2025-12-01", to: "2026-11-03", documentCount: 9, coverage: "full" });
    expect(result.sources).toMatchObject({ localDocuments: 1, importedDocuments: 9, bothDocuments: 1 });
    expect(result.imports).toHaveLength(1);
    expect(result.threshold).toEqual({ status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" });
    expect(await getClientDashboard(handle.db, clientId, "2026-11-03")).toEqual(result);
    expect(await handle.db.select().from(historyImportReceipts)).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/docNro|authorizationCode|cae|receptor/i);
  });
  it("keeps dashboard totals stable after repeated and overlapping confirmed imports", async () => {
    const headers = ["Fecha", "Tipo", "Punto de Venta", "Número Desde", "Número Hasta", "Cód. Autorización", "Tipo Doc. Receptor", "Nro. Doc. Receptor", "Denominación Receptor", "Tipo Cambio", "Moneda", ...Array.from({ length: 16 }, (_, index) => `IVA ${index}`), "Imp. Total"];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[`Mis Comprobantes Emitidos - CUIT ${cuit}`], headers, ["03/11/2026", 11, 2, 1, 1, "123", "", "", "", 1, "PES", ...Array.from({ length: 16 }, () => ""), 30000]]), "Comprobantes");
    const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
    if (!(bytes instanceof Uint8Array)) throw new Error("fixture bytes");
    await modern();
    const request = { clientId, bytes, coverage: { from: "2026-11-01", to: "2026-11-03", coverageDeclared: true } };
    await confirmHistoryImport(handle.db, request);
    expect((await confirmHistoryImport(handle.db, request)).repeated).toBe(true);
    await confirmHistoryImport(handle.db, { ...request, coverage: { ...request.coverage, from: "2026-10-01" } });
    const result = await getClientDashboard(handle.db, clientId, "2026-11-03");
    if (result.status !== "ready") throw new Error("ready");
    expect(result.metrics?.currentMonth).toMatchObject({ documentCount: 1, coverage: "full", totals: [{ currency: "PES", totalCentavos: 3000000 }] });
    expect(result.imports).toHaveLength(2);
    expect(result.imports.every(item => item.newCount === 0 && item.matchedCount === 1)).toBe(true);
    expect(result.sources).toMatchObject({ localDocuments: 1, importedDocuments: 1, bothDocuments: 1 });
  });
  it("keeps signs/currencies, excludes future and outside window, and exposes exact inclusive boundaries", async () => {
    await imported(1, "2023-03-01", 1000);
    await imported(2, "2023-02-28", 9000);
    await imported(3, "2024-02-29", 300, "PES", 13);
    await imported(4, "2024-02-29", 200, "PES", 12);
    await imported(5, "2024-02-29", 700, "DOL", 13);
    await imported(6, "2024-03-01", 9999);
    const result = await getClientDashboard(handle.db, clientId, "2024-02-29");
    if (result.status !== "ready") throw new Error("ready");
    expect(result.metrics?.rolling12).toMatchObject({ from: "2023-03-01", to: "2024-02-29", documentCount: 4, lastDocumentDate: "2024-02-29", totals: [{ currency: "DOL", totalCentavos: -700 }, { currency: "PES", totalCentavos: 900 }] });
    expect(result.metrics?.currentMonth).toMatchObject({ documentCount: 3, totals: [{ currency: "DOL", totalCentavos: -700 }, { currency: "PES", totalCentavos: -100 }] });
    expect(result.metrics?.months).toHaveLength(12);
  });
  it("unions adjacent receipt days, exposes gaps and unknown blank months without certifying completeness", async () => {
    await receipt("2024-01-01", "2024-01-15");
    await receipt("2024-01-16", "2024-01-31");
    await receipt("2024-02-01", "2024-02-10");
    await receipt("2024-02-12", "2024-02-29");
    const result = await getClientDashboard(handle.db, clientId, "2024-02-29");
    if (result.status !== "ready" || !result.metrics) throw new Error("metrics");
    expect(result.metrics.months.at(-2)).toMatchObject({ coverage: "full", documentCount: 0, totals: [{ currency: "PES", totalCentavos: 0 }], uncovered: [] });
    expect(result.metrics.months.at(-1)).toMatchObject({ coverage: "partial", uncovered: [{ from: "2024-02-11", to: "2024-02-11" }] });
    expect(result.metrics.months[0]).toMatchObject({ coverage: "unknown", totals: [], uncovered: [{ from: "2023-03-01", to: "2023-03-31" }] });
    expect(result.metrics.rolling12.coverage).toBe("partial");
  });
  it("clips current month to Buenos Aires today and does not require future coverage", async () => {
    await receipt("2026-11-01", "2026-11-03");
    const result = await getClientDashboard(handle.db, clientId, new Date("2026-11-04T01:30:00Z"));
    if (result.status !== "ready") throw new Error("ready");
    expect(result.asOf).toBe("2026-11-03");
    expect(result.metrics?.currentMonth).toMatchObject({ from: "2026-11-01", to: "2026-11-03", coverage: "full", documentCount: 0 });
  });
  it("makes conflicts unavailable, never zero, while retaining receipts and safe warnings", async () => {
    await modern(1); await imported(1, "2026-11-03", 2, "PES", 11, 2); await receipt("2026-11-01", "2026-11-03");
    const result = await getClientDashboard(handle.db, clientId, "2026-11-03");
    expect(result).toMatchObject({ status: "ready", metrics: null, warnings: ["CONFLICTING_IDENTITY"] });
    if (result.status === "ready") expect(result.imports).toHaveLength(1);
  });
  it("reports overflow safely even when individual imported amounts are safe", async () => {
    await imported(1, "2026-11-03", Number.MAX_SAFE_INTEGER); await imported(2, "2026-11-03", 1);
    expect(await getClientDashboard(handle.db, clientId, "2026-11-03")).toMatchObject({ status: "ready", metrics: null, warnings: ["TOTAL_OVERFLOW"] });
  });
  it("excludes homologation and uncertain local evidence and does not infer coverage from local invoices", async () => {
    await modern(100, { ambiente: "homologacion" });
    await modern(100, { cbteNro: 2, estado: "incierto", cae: null });
    await modern(100, { cbteNro: 3 });
    const result = await getClientDashboard(handle.db, clientId, "2026-11-03");
    if (result.status !== "ready") throw new Error("ready");
    expect(result.metrics?.currentMonth).toMatchObject({ documentCount: 1, coverage: "unknown", totals: [{ currency: "PES", totalCentavos: 100 }] });
  });
  it("returns client-specific portfolio rows without merging currencies or broken clients", async () => {
    await imported(1, "2026-11-03", 2, "PES", 11, 2); await modern(1);
    const [other] = await handle.db.insert(clients).values({ cuit: "30710145764", razonSocial: "Other", ptoVta: 1, condicionIva: "monotributista" }).returning();
    const batchRead = vi.spyOn(evidence, "readHistoryEvidenceBatch");
    const transaction = vi.spyOn(handle.db, "transaction");
    const result = await getPortfolioDashboard(handle.db, "2026-11-03");
    expect(batchRead).toHaveBeenCalledTimes(1);
    expect(batchRead.mock.calls[0]?.[1]).toHaveLength(2);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "repeatable read", accessMode: "read only" });
    batchRead.mockRestore();
    transaction.mockRestore();
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("ready");
    expect(result.clients).toHaveLength(2);
    expect(result.clients.find(row => row.client.id === other!.id)?.metrics?.currentMonth.documentCount).toBe(0);
    expect(result.clients.find(row => row.client.id === clientId)).toMatchObject({ metrics: null, warnings: ["CONFLICTING_IDENTITY"] });
  });
  it("returns setup-required for an unmigrated isolated database, without leaking query details", async () => {
    const memory = new PGlite();
    try {
      const db = drizzle(memory, { schema });
      expect(await getClientDashboard(db, clientId, "2026-11-03")).toEqual({ status: "setup-required" });
      expect(await getPortfolioDashboard(db, "2026-11-03")).toEqual({ status: "setup-required" });
    } finally { await memory.close(); }
  });
  it("returns safe unavailable for unexpected database failure without leaking raw messages", async () => {
    const transaction = vi.spyOn(handle.db, "transaction").mockImplementation(() => { throw new Error("synthetic private database detail"); });
    try {
      expect(await getClientDashboard(handle.db, clientId, "2026-11-03")).toEqual({ status: "unavailable" });
      expect(await getPortfolioDashboard(handle.db, "2026-11-03")).toEqual({ status: "unavailable" });
    } finally { transaction.mockRestore(); }
  });
  it("does not attribute immutable old-issuer imports or coverage to an edited CUIT", async () => {
    await imported(1); await receipt("2026-11-01", "2026-11-03");
    const { eq } = await import("drizzle-orm");
    await handle.db.update(clients).set({ cuit: "30710145764" }).where(eq(clients.id, clientId));
    expect(await getClientDashboard(handle.db, clientId, "2026-11-03")).toMatchObject({ status: "ready", metrics: null, warnings: ["ISSUER_CHANGED"] });
  });
  it("returns safe invalid client/date results instead of database details", async () => {
    expect(await getClientDashboard(handle.db, "not-a-uuid", "2026-11-03")).toEqual({ status: "client-not-found" });
    expect(await getClientDashboard(handle.db, crypto.randomUUID(), "2026-11-03")).toEqual({ status: "client-not-found" });
    expect(await getClientDashboard(handle.db, clientId, "2024-02-30")).toEqual({ status: "invalid-as-of" });
  });
});
