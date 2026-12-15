import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { requireAccountantSession, UnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { eq } from "drizzle-orm";
import { batches, clients, comprobantes, historyFiscalEvidence, invoices, issuedInvoices, photos, ocrRows } from "@/lib/db/schema";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";
import { createTestDb } from "@/test-support/test-db";
import { GET } from "./route";
import { GET as exportSales } from "./sales/route";

vi.mock("@/lib/auth/session", async original => ({
  ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));

let database: Awaited<ReturnType<typeof createTestDb>>;
let batchId: string;
let companyId: string;
const request = (query: string) => GET(new Request("http://test/api/reports?" + query));

beforeAll(async () => {
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  database = await createTestDb();
  ({ companyId, batchId } = await seedReports(database.db));
});

async function seedReports(db: typeof database.db) {
  const [company, other] = await db.insert(clients).values(["20123456789", "20234567891"].map(cuit => ({
    cuit, razonSocial: "=Empresa", ptoVta: 3, condicionIva: "ri" as const,
  }))).returning();
  assert(company && other);
  const companyId = company.id;
  const [batch] = await db.insert(batches).values({ clientId: companyId, name: "Ventas" }).returning();
  assert(batch);
  const batchId = batch.id;
  const [photo] = await db.insert(photos).values({ batchId, storageKey: "test" }).returning();
  assert(photo);
  const date = "2026-04-01";
  const rows = await db.insert(ocrRows).values([1, 2, 3].map(() => ({
    photoId: photo.id, fields: { name: "Test", amount: 12101, date }, confidence: {},
  }))).returning();
  const [modern, legacy, pending] = await db.insert(invoices).values(rows.map(row => ({
    ocrRowId: row.id, clientId: companyId, status: "EMITTED" as const, cbteTipo: 6,
    fechaEmision: date, importeTotalCentavos: 12101, moneda: "DOL", cotizacion: 1200,
    receptorDocTipo: 99, receptorDocNro: 0, condicionIvaReceptorId: 5, receptorRazonSocial: "Final",
  }))).returning();
  assert(modern && legacy && pending);
  await db.insert(issuedInvoices).values({
    invoiceId: legacy.id, environment: "production", cuit: company.cuit, ptoVta: 1,
    cbteTipo: 6, cbteNro: 22, cae: "01234567890123", caeFchVto: "2026-04-11", importeTotalCentavos: 12101,
  });
  const invoice = {
    empresaId: companyId, emisorCuit: company.cuit, ambiente: "produccion", emisorCondicionIva: "ri",
    ptoVta: 3, cbteTipo: 6, docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: date,
    importeNetoCentavos: 10001, importeIvaCentavos: 2100, importeExentoCentavos: 0,
    importeTributosCentavos: 0, importeTotalCentavos: 12101, estado: "aprobado",
    cae: "71234567890123", caeVto: "2026-04-11",
  } as const;
  await db.insert(comprobantes).values([
    { ...invoice, idempotencyKey: reviewIdempotencyKey(modern.id), cbteNro: 1 },
    { ...invoice, idempotencyKey: "credit", cbteNro: 2, cbteTipo: 8, fecha: "2026-04-30" },
    { ...invoice, idempotencyKey: "later", cbteNro: 3, fecha: "2026-05-01" },
    { ...invoice, idempotencyKey: "test", cbteNro: 4, ambiente: "homologacion" },
    { ...invoice, idempotencyKey: "other", cbteNro: 5, empresaId: other.id, emisorCuit: other.cuit },
    { ...invoice, idempotencyKey: reviewIdempotencyKey(pending.id), cbteNro: 6, estado: "rechazado" },
  ]);
  return { companyId, batchId };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(database.db as unknown as ReturnType<typeof getDb>);
});
afterAll(async () => { await database?.close(); vi.unstubAllEnvs(); });

it("restricts sales exports to authenticated production evidence in one batch", async () => {
  const url = new Request("http://test/api/reports/sales?company=" + companyId + "&batch=" + batchId);
  vi.mocked(requireAccountantSession).mockRejectedValueOnce(new UnauthorizedError());
  expect((await exportSales(url)).status).toBe(401);
  expect(getDb).not.toHaveBeenCalled();
  const response = await exportSales(url);
  expect(response.status).toBe(200);
  const book = XLSX.read(await response.arrayBuffer());
  const rows = XLSX.utils.sheet_to_json(book.Sheets.Detalle!);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ Número:1, Moneda:"PES", Lote:"Ventas" }),
    expect.objectContaining({ Número:22, Moneda:"DOL", Lote:"Ventas" }),
  ]));
});

it("includes production credits associated with a batch sale in filtered totals", async () => {
  const isolated = await createTestDb();
  try {
    const {db} = isolated;
    const ids = await seedReports(db);
    const [sale] = await db.select().from(comprobantes).where(eq(comprobantes.cbteNro, 1));
    assert(sale);
    await db.insert(comprobantes).values({...sale, id:undefined, idempotencyKey:"linked-credit", cbteTipo:8,
      cbteNro:40, comprobanteAsociadoId:sale.id, cae:"71234567890127"});
    vi.mocked(getDb).mockReturnValue(db as unknown as ReturnType<typeof getDb>);
    const response = await exportSales(new Request("http://test/api/reports/sales?company=" + ids.companyId + "&batch=" + ids.batchId));
    expect(response.status).toBe(200);
    const book = XLSX.read(await response.arrayBuffer());
    expect(XLSX.utils.sheet_to_json(book.Sheets.Resumen!)).toContainEqual(expect.objectContaining({Moneda:"PES",Tipo:"Total",Cantidad:2,Total:0}));
  } finally {
    await isolated.close();
  }
});

it("validates scope and fails closed without a session", async () => {
  expect((await request("batchId=no")).status).toBe(400);
  expect((await request("companyId=" + companyId + "&month=2026-13")).status).toBe(400);
  expect((await request("batchId=" + batchId + "&companyId=" + companyId)).status).toBe(400);
  vi.mocked(requireAccountantSession).mockRejectedValueOnce(new UnauthorizedError());
  expect((await request("batchId=" + batchId)).status).toBe(401);
  expect(getDb).not.toHaveBeenCalled();
});

async function workbook(query: string) {
  const response = await request(query);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toContain(".xlsx");
  const book = XLSX.read(await response.arrayBuffer(), { cellNF: true });
  return (name: string) => {
    const sheet = book.Sheets[name];
    assert(sheet);
    return XLSX.utils.sheet_to_json(sheet, { defval: null });
  };
}

it("exports authorized batch rows with numeric currency and exact CAE text", async () => {
  const sheet = await workbook("batchId=" + batchId);
  const rows = sheet("Comprobantes");
  expect(rows).toHaveLength(2);
  expect(rows).toMatchObject([
    { "Punto de venta": 1, Número: 22 },
    { "Punto de venta": 3, Número: 1 },
  ]);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ Empresa: "=Empresa", CAE: "71234567890123", Neto: 100.01, IVA: 21, Total: 121.01 }),
    expect.objectContaining({ CAE: "01234567890123", "Vencimiento CAE": "2026-04-11", Neto: null, Moneda: "DOL" }),
  ]));
});

it("groups signed production documents by fiscal month, company, type and currency", async () => {
  const sheet = await workbook("companyId=" + companyId + "&month=2026-04");
  expect(sheet("Detalle")).toHaveLength(3);
  expect(sheet("Resumen")).toEqual(expect.arrayContaining([
    expect.objectContaining({ Moneda: "PES", Tipo: 8, Comprobante: "Nota de crédito B", Cantidad: 1, Total: -121.01 }),
    expect.objectContaining({ Moneda: "PES", Tipo: "Total", Cantidad: 2, Total: 0 }),
    expect.objectContaining({ Moneda: "DOL", Tipo: "Total", Cantidad: 1, Total: 121.01 }),
  ]));
  expect((await request("companyId=" + companyId + "&month=2025-12")).status).toBe(404);
});

it("does not count the same imported document twice or combine two issuer CUITs", async ({ onTestFinished }) => {
  const isolated = await createTestDb();
  onTestFinished(() => isolated.close());
  const { companyId } = await seedReports(isolated.db);
  vi.mocked(getDb).mockReturnValue(isolated.db as unknown as ReturnType<typeof getDb>);
  const evidence = {
    clientId: companyId, issuerCuit: "20123456789", pointOfSale: 3, documentType: 6,
    documentNumber: 1, date: "2026-04-01", currency: "PES", totalCentavos: 12101, exchangeRate: "1",
  } as const;
  const query = "companyId=" + companyId + "&month=2026-04";
  await isolated.db.insert(historyFiscalEvidence).values(evidence);
  expect((await workbook(query))("Detalle")).toHaveLength(3);
  await isolated.db.insert(historyFiscalEvidence).values({ ...evidence, issuerCuit: "20345678901" });
  expect((await request(query)).status).toBe(409);
});

it("downloads 500 unique batch entries and rejects a changed fiscal owner", async () => {
  const { db } = database;
  const [issuer] = await db.insert(clients).values({
    cuit: "20456789123", razonSocial: "Ventas", ptoVta: 3, condicionIva: "ri",
  }).returning();
  assert(issuer);
  const [batch] = await db.insert(batches).values({ clientId: issuer.id, name: "500 ventas" }).returning();
  assert(batch);
  const pictures = await db.insert(photos).values(Array.from({ length: 500 }, (_, i) =>
    ({ batchId: batch.id, storageKey: "fixture-" + i }))).returning();
  const rows = await db.insert(ocrRows).values(pictures.map(p =>
    ({ photoId: p.id, fields: { name: "Test", date: "2026-04-01", amount: 12101 }, confidence: {} }))).returning();
  const sales = await db.insert(invoices).values(rows.map(row =>
    ({ clientId: issuer.id, ocrRowId: row.id, status: "APPROVED" as const }))).returning();
  const [sample] = await db.select().from(comprobantes).where(eq(comprobantes.cbteNro, 1));
  assert(sample);
  await db.insert(comprobantes).values(sales.map((sale, index) => ({
    ...sample, id: undefined, empresaId: issuer.id, emisorCuit: issuer.cuit, cbteNro: 599 - index, idempotencyKey: reviewIdempotencyKey(sale.id),
  })));
  const query = "batchId=" + batch.id;
  const records = (await workbook(query))("Comprobantes");
  expect(records).toHaveLength(500);
  expect(new Set(records.map(row => (row as { Número: number }).Número)).size).toBe(500);
  expect(records).toMatchObject(Array.from({ length: 500 }, (_, index) => ({ Número: 100 + index })));
  await db.update(clients).set({ cuit: "20345678901" }).where(eq(clients.id, issuer.id));
  try {
    expect((await request(query)).status).toBe(409);
  } finally {
    await db.update(clients).set({ cuit: issuer.cuit }).where(eq(clients.id, issuer.id));
  }
}, 30_000);
