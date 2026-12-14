import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import { clients, comprobantes } from "@/lib/db/schema";
import { confirmHistoryImport, previewHistoryImport, listHistoryImports, listHistoryImportObservations } from "./service";
import { readHistoryEvidence } from "./evidence";

const cuit = "20123456786";
const coverage = { from: "2026-01-01", to: "2026-12-31", coverageDeclared: true };
const headers = ["Fecha", "Tipo", "Punto de Venta", "Número Desde", "Número Hasta", "Cód. Autorización", "Tipo Doc. Receptor", "Nro. Doc. Receptor", "Denominación Receptor", "Tipo Cambio", "Moneda", ...Array.from({ length: 16 }, (_, i) => `IVA ${i}`), "Imp. Total"];
function workbook(numbers = [51], total = 314562.5, currency = "PES", type = 11): Uint8Array {
  const rows = numbers.map(n => ["03/11/2026", type, n === 1 ? 2 : 1, n, n, "12345678901234", 80, "30999999999", "Synthetic receiver", 1, currency, ...Array.from({ length: 16 }, () => ""), n === 1 ? 30000 : total]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[`Mis Comprobantes Emitidos - CUIT ${cuit}`], headers, ...rows]), "Comprobantes");
  const bytes: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
  if (!(bytes instanceof Uint8Array)) throw new Error("fixture bytes");
  return bytes;
}

describe("transactional historical import", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let clientId: string;
  beforeEach(async () => {
    handle = await createTestDb();
    const [client] = await handle.db.insert(clients).values({ cuit, razonSocial: "Synthetic issuer", ptoVta: 9, condicionIva: "monotributista" }).returning();
    clientId = client!.id;
  });
  afterEach(async () => { await handle.close(); });
  const request = (bytes = workbook()) => ({ clientId, bytes, coverage });
  async function local(overrides: Partial<typeof comprobantes.$inferInsert> = {}) {
    await handle.db.insert(comprobantes).values({ empresaId: clientId, ambiente: "produccion", emisorCuit: cuit, emisorCondicionIva: "monotributista", cbteTipo: 11, ptoVta: 2, cbteNro: 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: "2026-11-03", importeNetoCentavos: 3000000, importeIvaCentavos: 0, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: 3000000, estado: "aprobado", cae: "123", caeVto: "2026-11-13", idempotencyKey: crypto.randomUUID(), ...overrides });
  }
  it("previews nine documents without writes then confirms eight new and one matched, retaining observations", async () => {
    await local();
    const input = request(workbook([51, 52, 53, 54, 55, 56, 57, 58, 1]));
    const preview = await previewHistoryImport(handle.db, input);
    expect(preview.counts).toEqual({ new: 8, matched: 1, conflict: 0 });
    expect(preview.monthTotals).toEqual([{ month: "2026-11", currency: "PES", documentCount: 9, totalCentavos: 254650000 }]);
    expect(await listHistoryImports(handle.db, clientId)).toEqual([]);
    const confirmed = await confirmHistoryImport(handle.db, input);
    expect(confirmed.receipt).toMatchObject({ newCount: 8, matchedCount: 1, documentCount: 9, issuerCuit: cuit, coverageDeclared: true });
    expect(confirmed.repeated).toBe(false);
    const observations = await listHistoryImportObservations(handle.db, clientId, confirmed.receipt.id);
    expect(observations).toHaveLength(9);
    expect(observations.every(source => source.authorizationCode === "12345678901234")).toBe(true);
    expect(await listHistoryImportObservations(handle.db, crypto.randomUUID(), confirmed.receipt.id)).toEqual([]);
    expect(await readHistoryEvidence(handle.db, clientId)).toHaveLength(9);
    expect((await previewHistoryImport(handle.db, input)).counts).toEqual({ new: 0, matched: 9, conflict: 0 });
    expect((await handle.db.select().from(clients).where(eq(clients.id, clientId)))[0]?.ptoVta).toBe(9);
    expect(JSON.stringify(confirmed)).not.toContain("Synthetic receiver");
  });
  it("repeats exact file and coverage idempotently and merges overlapping identities once", async () => {
    const first = await confirmHistoryImport(handle.db, request(workbook([51, 52])));
    expect(await confirmHistoryImport(handle.db, request(workbook([51, 52])))).toEqual({ receipt: first.receipt, repeated: true });
    const next = await confirmHistoryImport(handle.db, request(workbook([52, 53])));
    expect(next.receipt).toMatchObject({ newCount: 1, matchedCount: 1 });
    expect(await listHistoryImports(handle.db, clientId)).toHaveLength(2);
    expect(await readHistoryEvidence(handle.db, clientId)).toHaveLength(3);
  });
  it.each(["amount", "currency", "date"])("exposes %s conflict and rolls back entire receipt and coverage", async variant => {
    await confirmHistoryImport(handle.db, request());
    const baseline = await listHistoryImports(handle.db, clientId);
    let bytes = workbook([52, 51], variant === "amount" ? 1 : 314562.5, variant === "currency" ? "DOL" : "PES");
    if (variant === "date") {
      const book = XLSX.read(bytes); const sheet = book.Sheets.Comprobantes;
      if (!sheet) throw new Error("sheet");
      sheet.A4 = { t: "s", v: "04/11/2026" };
      const result: unknown = XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true });
      if (!(result instanceof Uint8Array)) throw new Error("bytes"); bytes = result;
    }
    const input = { ...request(bytes), coverage: { ...coverage, from: "2025-01-01" } };
    expect((await previewHistoryImport(handle.db, input)).counts).toEqual({ new: 1, matched: 0, conflict: 1 });
    await expect(confirmHistoryImport(handle.db, input)).rejects.toThrow("CONFLICTING_IDENTITY");
    expect(await listHistoryImports(handle.db, clientId)).toEqual(baseline);
    expect((await previewHistoryImport(handle.db, request(workbook([52])))).counts.new).toBe(1);
  });
  it("serializes concurrent repeats and overlaps", async () => {
    const results = await Promise.all([confirmHistoryImport(handle.db, request(workbook([51, 52]))), confirmHistoryImport(handle.db, request(workbook([51, 52]))), confirmHistoryImport(handle.db, request(workbook([52, 53])))]);
    expect(results.filter(r => r.repeated)).toHaveLength(1);
    expect((await listHistoryImports(handle.db, clientId)).reduce((n, r) => n + r.newCount, 0)).toBe(3);
    expect(await readHistoryEvidence(handle.db, clientId)).toHaveLength(3);
  });
  it("rolls back inserts made before a canonical ownership conflict", async () => {
    await confirmHistoryImport(handle.db, request());
    await handle.db.update(clients).set({ cuit: "30710145764" }).where(eq(clients.id, clientId));
    const [other] = await handle.db.insert(clients).values({ cuit, razonSocial: "New owner", ptoVta: 7, condicionIva: "ri" }).returning();
    const input = { ...request(workbook([52, 51])), clientId: other!.id };
    await expect(confirmHistoryImport(handle.db, input)).rejects.toThrow("CONFLICTING_IDENTITY");
    expect(await listHistoryImports(handle.db, other!.id)).toEqual([]);
    expect(await readHistoryEvidence(handle.db, other!.id)).toEqual([]);
    expect((await previewHistoryImport(handle.db, { ...input, bytes: workbook([52]) })).counts.new).toBe(1);
    expect(await listHistoryImports(handle.db, clientId)).toHaveLength(1);
  });
  it("allows only one concurrent conflicting confirmation and keeps its counters", async () => {
    const outcomes = await Promise.allSettled([confirmHistoryImport(handle.db, request(workbook([51], 10))), confirmHistoryImport(handle.db, request(workbook([51], 20)))]);
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const failed = outcomes.find(result => result.status === "rejected");
    if (!failed || failed.status !== "rejected") throw new Error("expected conflict");
    expect(failed.reason).toMatchObject({ message: "CONFLICTING_IDENTITY" });
    expect(await listHistoryImports(handle.db, clientId)).toMatchObject([{ newCount: 1, matchedCount: 0, documentCount: 1 }]);
    expect(await readHistoryEvidence(handle.db, clientId)).toHaveLength(1);
  });
  it("treats an extended declared interval as a new receipt, not new documents", async () => {
    await confirmHistoryImport(handle.db, request());
    const input = { ...request(), coverage: { ...coverage, from: "2025-01-01" } };
    expect((await confirmHistoryImport(handle.db, input)).receipt).toMatchObject({ newCount: 0, matchedCount: 1, from: "2025-01-01" });
    expect(await listHistoryImports(handle.db, clientId)).toHaveLength(2);
    expect(await readHistoryEvidence(handle.db, clientId)).toHaveLength(1);
    await expect(confirmHistoryImport(handle.db, request(new Uint8Array([0])))).rejects.toThrow("UNSAFE_ZIP");
    expect(await listHistoryImports(handle.db, clientId)).toHaveLength(2);
  });
  it("keeps credit signs and currencies separate and persists empty coverage", async () => {
    await confirmHistoryImport(handle.db, request(workbook([51], 10, "DOL", 13)));
    await confirmHistoryImport(handle.db, request(workbook([52], 20)));
    const evidence = await readHistoryEvidence(handle.db, clientId);
    expect(evidence.map(d => [d.currency, d.signedTotalCentavos]).sort()).toEqual([["DOL", -1000], ["PES", 2000]]);
    const empty = await confirmHistoryImport(handle.db, request(workbook([])));
    expect(empty.receipt).toMatchObject({ documentCount: 0, coverageDeclared: true, from: coverage.from, to: coverage.to });
  });
  it("rejects mismatched hash and unknown client with no writes; snapshots survive CUIT edit", async () => {
    await expect(confirmHistoryImport(handle.db, { ...request(), expectedFileHash: "wrong" })).rejects.toThrow("FILE_HASH_MISMATCH");
    await expect(previewHistoryImport(handle.db, { ...request(), clientId: crypto.randomUUID() })).rejects.toThrow("CLIENT_NOT_FOUND");
    expect(await listHistoryImports(handle.db, clientId)).toEqual([]);
    await confirmHistoryImport(handle.db, request());
    await handle.db.update(clients).set({ cuit: "30710145764" }).where(eq(clients.id, clientId));
    expect((await readHistoryEvidence(handle.db, clientId))[0]?.issuerCuit).toBe(cuit);
    expect((await listHistoryImports(handle.db, clientId))[0]?.issuerCuit).toBe(cuit);
    await expect(previewHistoryImport(handle.db, request())).rejects.toThrow("ISSUER_MISMATCH");
  });
  it("only reconciles approved production issuer-matching local evidence", async () => {
    await local({ ambiente: "homologacion" });
    await local({ cbteNro: 2, estado: "incierto", cae: null });
    await local({ cbteNro: 3, estado: "rechazado", cae: null });
    await local({ cbteNro: 4, emisorCuit: "30710145764" });
    expect(await readHistoryEvidence(handle.db, clientId)).toEqual([]);
    expect((await previewHistoryImport(handle.db, request(workbook([1])))).counts.new).toBe(1);
  });
});
