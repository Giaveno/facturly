import { afterEach, afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { clients, batches, photos, ocrRows, invoices, comprobantes, emissionSeriesClaims, auditLog, excelInvoiceRows, invoiceImportReceipts } from "@/lib/db/schema";
import { materializeInvoice, markInvoiceReviewed, approveInvoice } from "@/lib/review/workflow";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { emitReviewedInvoice, reviewEmissionInput, recoverCanonicalSeries } from "./review-emission-service";
import { emitComprobante, verifyComprobante } from "./comprobante-emission-service";
import { eq } from "drizzle-orm";
import { ArcaGatewayProd } from "@/adapters/arca/arca-gateway.prod";
import { buildFecaesolicitarEnvelope, WsfeClient } from "@/adapters/arca/wsfe";
import { PadronA5Client } from "@/adapters/arca/padron";
import { confirmInvoiceImport, previewInvoiceImport } from "@/lib/invoice-import/service";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";

let handle: Awaited<ReturnType<typeof createTestDb>>;
const now = () => new Date("2026-10-29T12:00:00Z");
beforeAll(async () => { handle = await createTestDb(); });
afterAll(async () => { await handle.close(); });
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await handle.db.delete(comprobantes);
  await handle.db.delete(emissionSeriesClaims);
  await handle.db.delete(auditLog);
  await handle.db.delete(invoices);
  await handle.db.delete(excelInvoiceRows);
  await handle.db.delete(invoiceImportReceipts);
  await handle.db.delete(ocrRows);
  await handle.db.delete(photos);
  await handle.db.delete(batches);
  await handle.db.delete(clients);
});

async function reviewed(condition: "monotributista" | "exento" = "monotributista") {
  const db = handle.db;
  const gateway = new ArcaGatewayFake(undefined, now);
  const [company] = await db.insert(clients).values({ cuit: "20123456786", razonSocial: "Empresa de prueba", condicionIva: condition, ptoVta: 1 }).returning();
  const [batch] = await db.insert(batches).values({ clientId: company!.id }).returning();
  const [photo] = await db.insert(photos).values({ batchId: batch!.id, storageKey: "offline.png" }).returning();
  const [row] = await db.insert(ocrRows).values({ photoId: photo!.id, recipientMode: "consumer_final", fields: { name: "Venta revisada", amount: 100000, date: "2026-10-29" }, confidence: {}, status: "CORRECTED" }).returning();
  const invoice = await materializeInvoice(db, row!.id);
  await markInvoiceReviewed(db, invoice.id);
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", invoice.id);
  await approveInvoice(db, gateway, invoice.id, now, undefined, "production");
  const env = { EMISSIONS_ENABLED: "true", ARCA_ENV: "production", ARCA_PRODUCTION_PILOT_INVOICE_ID: invoice.id };
  return { db, gateway, invoice, env, now, clientId: company!.id };
}

async function reviewedService() {
  const db = handle.db;
  const gateway = new ArcaGatewayFake(undefined, now);
  const [client] = await db.insert(clients).values({ cuit: "20123456786", razonSocial: "Empresa de prueba", condicionIva: "monotributista", ptoVta: 2 }).returning();
  const service = ["synthetic-service", "2026-10-29", "Consumidor final", "", "", "Servicio de diseño", 2, 1, "15000", "15000", "", "2026-10-01", "2026-10-29", "2026-11-03"];
  const input = { clientId: client!.id, fileName: "synthetic.xlsx", environment: "production" as const };
  const gatewayFactory = vi.fn(() => gateway);
  const dependencies = { gateway: gatewayFactory, clock: now };
  for (const rows of [[service, ["other", ...service.slice(1)]], [service.map((value, i) => i === 6 ? 3 : value)]]) {
    const rejected = { ...input, bytes: generateInvoiceTemplate(rows) };
    const preview = await previewInvoiceImport(db, rejected);
    await expect(confirmInvoiceImport(db, { ...rejected, binding: preview.binding }, dependencies)).rejects.toMatchObject({ status: 422 });
  }
  expect(await db.select().from(invoices)).toEqual([]);
  const uploaded = { ...input, bytes: generateInvoiceTemplate([service]) };
  const { binding } = await previewInvoiceImport(db, uploaded);
  const staged = await confirmInvoiceImport(db, { ...uploaded, binding }, dependencies);
  const id = staged.pilotInvoiceId!;
  expect(id).toBeTruthy();
  expect(staged.approvedCount).toBe(0);
  expect(await confirmInvoiceImport(db, { ...uploaded, binding }, dependencies)).toMatchObject({ pilotInvoiceId: id, repeated: true });
  expect(gatewayFactory).not.toHaveBeenCalled();
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
  expect(invoice).toMatchObject({ status: "REVIEWED", approvalSnapshot: null });
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", "");
  await expect(approveInvoice(db, gateway, id, now, undefined, "production")).rejects.toMatchObject({ publicMessage: "El piloto productivo requiere el ticket revisado seleccionado." });
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", id);
  await approveInvoice(db, gateway, id, now, undefined, "production");
  expect(await db.select().from(comprobantes)).toEqual([]);
  const env = { EMISSIONS_ENABLED: "true", ARCA_ENV: "production", ARCA_PRODUCTION_PILOT_INVOICE_ID: id };
  return { db, invoice: invoice!, env, now };
}

it.each(["products", "services"] as const)("passes reviewed %s through the production adapter with a simulated provider", async concept => {
  const deps = concept === "services" ? await reviewedService() : await reviewed();
  const transport = { async post(): Promise<string> { throw new Error("must not use transport"); } };
  const wsfe = new WsfeClient({ url: "offline", transport });
  vi.spyOn(wsfe, "ultimoAutorizado").mockResolvedValue(0);
  const send = vi.spyOn(wsfe, "solicitar").mockImplementation(async (auth, request, before, sent) => {
    if (concept === "services") {
      expect(request).toMatchObject({ concepto: 2, serviceFrom: "2026-10-01", serviceTo: "2026-10-29", fchVtoPago: "2026-11-03" });
      const envelope = buildFecaesolicitarEnvelope(auth, request);
      expect(envelope).toContain("<ar:FchServDesde>20261001</ar:FchServDesde>");
      expect(envelope).toContain("<ar:FchServHasta>20261029</ar:FchServHasta>");
      expect(envelope).toContain("<ar:FchVtoPago>20261103</ar:FchVtoPago>");
    }
    await before?.();
    sent?.();
    return { resultado: "A", cae: "12345678901234", caeFchVto: "2026-11-08", cbteNro: 1, observaciones: [], errors: [] };
  });
  const gateway = new ArcaGatewayProd({
    taCache: { async get() { return { token: "offline-representative", sign: "offline-sign", expirationTime: "2099-01-01T00:00:00Z" }; }, async evict() {} },
    wsfe, padron: new PadronA5Client({ url: "offline", transport }),
    environment: "production", emissionsEnabled: true, env: deps.env,
  });
  const result = await emitReviewedInvoice({ ...deps, gateway }, deps.invoice.id);
  expect(result).toMatchObject({ estado: "aprobado", emitted: true, cbteNro: 1, cae: "12345678901234" });
  expect(await emitReviewedInvoice({ ...deps, gateway }, deps.invoice.id)).toMatchObject({ id: result.id, emitted: false });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toMatchObject({ cuit: "20123456786", token: "offline-representative" });
});

it("admits only the selected approved production ticket and replays its canonical key", async () => {
  const deps = await reviewed();
  const first = await emitReviewedInvoice(deps, deps.invoice.id);
  expect(first).toMatchObject({ estado: "aprobado", emitted: true, cbteNro: 1 });
  const second = await emitReviewedInvoice(deps, deps.invoice.id);
  expect(second).toMatchObject({ id: first.id, estado: "aprobado", emitted: false });
  const stored = await deps.db.select().from(comprobantes).where(eq(comprobantes.id, first.id));
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ ambiente: "produccion", idempotencyKey: `invoice:${deps.invoice.id}:approve` });
});

it.each([undefined, "", "another-invoice"])("rejects an unselected ticket (%s) before claims, reservations or gateway calls", async selected => {
  const deps = await reviewed();
  const reservations = await deps.db.select().from(comprobantes);
  const claims = await deps.db.select().from(emissionSeriesClaims);
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  const issue = vi.spyOn(deps.gateway, "issueInvoice");
  await expect(emitReviewedInvoice({ ...deps, env: { ...deps.env, ARCA_PRODUCTION_PILOT_INVOICE_ID: selected } }, deps.invoice.id)).rejects.toThrow("El piloto productivo requiere el ticket revisado seleccionado.");
  expect(await deps.db.select().from(comprobantes)).toEqual(reservations);
  expect(await deps.db.select().from(emissionSeriesClaims)).toEqual(claims);
  expect(last).not.toHaveBeenCalled();
  expect(issue).not.toHaveBeenCalled();
});

it.each([11, 13, 1, 6])("rejects manual input type %s even when it copies a reviewed key", async cbteTipo => {
  const deps = await reviewed();
  const input = await reviewEmissionInput(deps, deps.invoice.id);
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  const rows = await deps.db.select().from(comprobantes);
  const claims = await deps.db.select().from(emissionSeriesClaims);
  await expect(emitComprobante(deps, { ...input, cbteTipo })).rejects.toThrow("El piloto productivo requiere el ticket revisado seleccionado.");
  expect(await deps.db.select().from(comprobantes)).toEqual(rows);
  expect(await deps.db.select().from(emissionSeriesClaims)).toEqual(claims);
  expect(last).not.toHaveBeenCalled();
});

it.each([
  { moneda: "DOL" }, { cotizacion: 2 }, { receptorDocTipo: 80 }, { cbteTipo: 1 }, { cbteTipo: 6 },
  { condicionIvaReceptorId: 6 },
])("rejects out-of-scope approved fiscal data %j before claims or calls", async patch => {
  const deps = await reviewed();
  await deps.db.update(invoices).set(patch).where(eq(invoices.id, deps.invoice.id));
  const rows = await deps.db.select().from(comprobantes);
  const claims = await deps.db.select().from(emissionSeriesClaims);
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  await expect(emitReviewedInvoice(deps, deps.invoice.id)).rejects.toThrow("El piloto productivo solo admite Factura C, monotributista, ARS y consumidor final.");
  expect(await deps.db.select().from(comprobantes)).toEqual(rows);
  expect(await deps.db.select().from(emissionSeriesClaims)).toEqual(claims);
  expect(last).not.toHaveBeenCalled();
});

it("retains explicit approval and snapshot requirements for the selected ticket", async () => {
  const deps = await reviewed();
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  await deps.db.update(invoices).set({ status: "REVIEWED" }).where(eq(invoices.id, deps.invoice.id));
  await expect(emitReviewedInvoice(deps, deps.invoice.id)).rejects.toThrow("Solo se pueden emitir facturas de Revisión aprobadas.");
  await deps.db.update(invoices).set({ status: "APPROVED", approvalSnapshot: null }).where(eq(invoices.id, deps.invoice.id));
  await expect(emitReviewedInvoice(deps, deps.invoice.id)).rejects.toThrow();
  expect(await deps.db.select().from(comprobantes)).toEqual([]);
  expect(await deps.db.select().from(emissionSeriesClaims)).toEqual([]);
  expect(last).not.toHaveBeenCalled();
});

it("rejects a delayed approved ticket when its reviewed content changes", async () => {
  const deps = await reviewed();
  const [invoice] = await deps.db.select().from(invoices).where(eq(invoices.id, deps.invoice.id));
  if (!invoice?.ocrRowId) throw new Error("Expected OCR pilot fixture");
  await deps.db.update(ocrRows).set({ fields: { name: "Changed after approval", amount: 100000, date: "2026-10-29" } }).where(eq(ocrRows.id, invoice.ocrRowId));
  const issue = vi.spyOn(deps.gateway, "issueInvoice");
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  await expect(emitReviewedInvoice(deps, deps.invoice.id)).rejects.toThrow("La aprobación cambió; revise nuevamente los datos antes de emitir.");
  expect(issue).not.toHaveBeenCalled(); expect(last).not.toHaveBeenCalled();
  expect(await deps.db.select().from(comprobantes)).toEqual([]);
  expect(await deps.db.select().from(emissionSeriesClaims)).toEqual([]);
});

it("does not let selection override the issuance switch or changed issuer identity", async () => {
  const deps = await reviewed();
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  await expect(emitReviewedInvoice({ ...deps, env: { ...deps.env, EMISSIONS_ENABLED: "false" } }, deps.invoice.id)).rejects.toMatchObject({ code: "EMISSIONS_DISABLED" });
  await deps.db.update(clients).set({ ptoVta: 2 }).where(eq(clients.id, deps.clientId));
  await expect(emitReviewedInvoice(deps, deps.invoice.id)).rejects.toThrow("La aprobación cambió; revise nuevamente los datos antes de emitir.");
  expect(await deps.db.select().from(comprobantes)).toEqual([]);
  expect(await deps.db.select().from(emissionSeriesClaims)).toEqual([]);
  expect(last).not.toHaveBeenCalled();
});

it("rejects an exempt issuer without weakening homologation support", async () => {
  await expect(reviewed("exento")).rejects.toMatchObject({ publicMessage: "El piloto productivo solo admite Factura C, monotributista, ARS y consumidor final." });
  expect(await handle.db.select().from(comprobantes)).toEqual([]);
  expect(await handle.db.select().from(emissionSeriesClaims)).toEqual([]);
});

it("rejects dependency/configuration environment disagreement before issuance", async () => {
  const deps = await reviewed();
  const last = vi.spyOn(deps.gateway, "ultimoAutorizado");
  await expect(emitReviewedInvoice({ ...deps, environment: "homologacion" }, deps.invoice.id)).rejects.toThrow("El ambiente ARCA de la dependencia no coincide con ARCA_ENV.");
  expect(last).not.toHaveBeenCalled();
});

it.each(["canonical", "single"])("recovers %s production reservations read-only with issuance switched off", async mode => {
  const deps = await reviewed();
  const issue = vi.spyOn(deps.gateway, "issueInvoice").mockImplementation(async (_req, _before, sent) => { sent?.(); throw new Error("offline lost response"); });
  const reserved = await emitReviewedInvoice(deps, deps.invoice.id);
  expect(reserved.estado).toBe("incierto");
  issue.mockClear();
  const consult = vi.spyOn(deps.gateway, "consultInvoice");
  const recovery = { ...deps, now: () => new Date("2099-01-01T00:00:00Z"), uncertainGraceMs: 0, env: { ARCA_ENV: "production", EMISSIONS_ENABLED: "false" } };
  if (mode === "canonical") expect(await recoverCanonicalSeries(recovery)).toEqual([{ invoiceId: reserved.id, outcome: "failed_transient" }]);
  else await expect(verifyComprobante(recovery, reserved.id, deps.clientId)).rejects.toThrow("La serie sigue bloqueada");
  expect(consult).toHaveBeenCalledTimes(1);
  expect(issue).not.toHaveBeenCalled();
  expect((await deps.db.select().from(comprobantes))[0]).toMatchObject({ id: reserved.id, cbteNro: 1, estado: "incierto", resultado: null });
  expect((await deps.db.select().from(emissionSeriesClaims))[0]).toMatchObject({ owner: null, uncertain: true });
  consult.mockResolvedValueOnce({ cbteNro: 1, cae: "70000000000001", caeFchVto: "2026-11-08" });
  const later = { ...recovery, now: () => new Date("2099-01-01T00:15:00Z") };
  expect(await verifyComprobante(later, reserved.id, deps.clientId)).toMatchObject({ estado: "aprobado", emitted: false });
  expect((await deps.db.select().from(emissionSeriesClaims))[0]).toMatchObject({ owner: null, uncertain: false });
  expect(issue).not.toHaveBeenCalled();
});
