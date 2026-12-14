import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listBatchIdsWithPdfs } from "@/lib/batch-pdf/candidates";
import { requireAccountantSession, UnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import {
  batches, clients, comprobantes, excelInvoiceRows, invoiceImportReceipts,
  invoices, issuedInvoices, ocrRows, photos,
} from "@/lib/db/schema";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";
import { renderInvoicePdf } from "@/pdf/render";
import { createTestDb } from "@/test-support/test-db";
import { GET } from "./route";

vi.mock("@/lib/auth/session", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/session")>(),
  requireAccountantSession: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/pdf/render", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/pdf/render")>();
  return { ...actual, renderInvoicePdf: vi.fn(actual.renderInvoicePdf) };
});

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
const missingId = "00000000-0000-4000-8000-000000000000";
const fixtureDate = "2026-09-22";
const cae = "70000000000001";

let database: TestDb;
let owner: typeof clients.$inferSelect;
let otherClient: typeof clients.$inferSelect;

function requestBatch(id: string) {
  return GET(new Request("http://test/api/batches/" + id + "/pdf-zip"), {
    params: Promise.resolve({ id }),
  });
}

/** Follow the central directory to extract and validate each stored entry. */
async function readZip(response: Response) {
  const zip = Buffer.from(await response.arrayBuffer());
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let directory = zip.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < count; index++) {
    expect(zip.readUInt32LE(directory)).toBe(0x02014b50);
    expect(zip.readUInt16LE(directory + 10)).toBe(0);
    const size = zip.readUInt32LE(directory + 24);
    const nameLength = zip.readUInt16LE(directory + 28);
    const name = zip.toString("utf8", directory + 46, directory + 46 + nameLength);
    const local = zip.readUInt32LE(directory + 42);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const pdf = zip.subarray(start, start + size);
    expect(crc32(pdf)).toBe(zip.readUInt32LE(directory + 16));
    expect(entries.has(name)).toBe(false);
    entries.set(name, pdf);
    directory += 46 + nameLength + zip.readUInt16LE(directory + 30) + zip.readUInt16LE(directory + 32);
  }
  expect(directory).toBe(end);
  return entries;
}

async function createBatch(clientId = owner.id) {
  const [batch] = await database.db.insert(batches).values({ clientId, name: 'Lóte / "Abril"', createdAt: new Date("2026-04-01T01:30:00Z") }).returning();
  assert(batch);
  return batch;
}

async function seedPhotoInvoices(batchId: string, count: number, clientId = owner.id) {
  const photosForBatch = await database.db.insert(photos).values(
    Array.from({ length: count }, (_, index) => ({ batchId, storageKey: "fixture/" + index })),
  ).returning();
  const rows = await database.db.insert(ocrRows).values(
    photosForBatch.map(({ id }) => ({ photoId: id, fields: { name: "Fixture", amount: 10000, date: fixtureDate }, confidence: {} })),
  ).returning();
  return database.db.insert(invoices).values(rows.map(({ id }) => ({
    ocrRowId: id, clientId, status: "APPROVED" as const, cbteTipo: 6,
    fechaEmision: fixtureDate, importeTotalCentavos: 10000, moneda: "PES",
    receptorDocTipo: 99, receptorDocNro: 0, condicionIvaReceptorId: 5,
    receptorRazonSocial: "Consumidor Final",
  }))).returning();
}

function comprobante(invoiceId: string, cbteNro: number, changes: Partial<typeof comprobantes.$inferInsert> = {}): typeof comprobantes.$inferInsert {
  return {
    idempotencyKey: reviewIdempotencyKey(invoiceId),
    empresaId: owner.id, emisorCuit: owner.cuit, ambiente: "homologacion",
    emisorCondicionIva: "ri", cbteTipo: 6, ptoVta: 3, cbteNro,
    docTipo: 99, docNro: "0", condicionIvaReceptor: 5, fecha: fixtureDate,
    importeNetoCentavos: 10000, importeIvaCentavos: 0, importeExentoCentavos: 0,
    importeTributosCentavos: 0, importeTotalCentavos: 10000,
    estado: "aprobado", cae, caeVto: fixtureDate, ...changes,
  };
}

beforeAll(async () => {
  database = await createTestDb();
  const [primary, secondary] = await database.db.insert(clients).values([
    { cuit: "20123456789", razonSocial: "Emisora / Ágil", ptoVta: 3, condicionIva: "ri" },
    { cuit: "20987654321", razonSocial: "Other issuer", ptoVta: 3, condicionIva: "ri" },
  ]).returning();
  assert(primary && secondary);
  owner = primary;
  otherClient = secondary;
});

afterAll(async () => { await database?.close(); });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  vi.mocked(requireAccountantSession).mockResolvedValue(undefined);
  vi.mocked(getDb).mockReturnValue(database.db as unknown as ReturnType<typeof getDb>);
});

afterEach(() => { vi.unstubAllEnvs(); });

describe("GET /api/batches/[id]/pdf-zip", () => {
  it("validates the UUID before touching authentication or the database", async () => {
    expect((await requestBatch("invalid")).status).toBe(400);
    expect(requireAccountantSession).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("denies unauthenticated downloads before touching the database", async () => {
    vi.mocked(requireAccountantSession).mockRejectedValueOnce(new UnauthorizedError());
    expect((await requestBatch(missingId)).status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing batch", async () => {
    expect((await requestBatch(missingId)).status).toBe(404);
  });

  it("returns a valid empty ZIP for an existing batch with no issued PDFs", async () => {
    const batch = await createBatch();
    const response = await requestBatch(batch.id);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="Emisora-Agil-Lote-Abril-2026-03-31.zip"; filename*=UTF-8\'\'Emisora-%C3%81gil-L%C3%B3te-Abril-2026-03-31.zip',
    );
    expect(await listBatchIdsWithPdfs(database.db)).not.toContain(batch.id);
    expect((await readZip(response)).size).toBe(0);
    expect(renderInvoicePdf).not.toHaveBeenCalled();
  });

  it("limits long Unicode archive names in UTF-8 bytes while retaining company, batch and date", async () => {
    const [company] = await database.db.insert(clients).values({
      cuit: "20234567892", razonSocial: "Empresa " + "界".repeat(70), ptoVta: 3, condicionIva: "ri",
    }).returning();
    assert(company);
    const [batch] = await database.db.insert(batches).values({
      clientId: company.id, name: "Cierre " + "務".repeat(70), createdAt: new Date("2026-04-01T01:30:00Z"),
    }).returning();
    assert(batch);
    const response = await requestBatch(batch.id);
    expect(response.status).toBe(200);
    const encoded = response.headers.get("content-disposition")?.split("filename*=UTF-8''")[1];
    assert(encoded);
    const name = decodeURIComponent(encoded);
    expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(255);
    expect(name).toMatch(/^Empresa-界+-Cierre-務+-2026-03-31\.zip$/);
  });

  it("includes only authorized PDFs from the batch's company and keeps every fiscal filename unique", async () => {
    const batch = await createBatch();
    const otherBatch = await createBatch();
    const [legacy, reservation, modern, sameTuple, pending, rejected, uncertain, wrongCompany] =
      await seedPhotoInvoices(batch.id, 8);
    const [outside] = await seedPhotoInvoices(otherBatch.id, 1);
    const [wrongInvoiceOwner] = await seedPhotoInvoices(batch.id, 1, otherClient.id);
    assert(legacy && reservation && modern && sameTuple && pending && rejected && uncertain && wrongCompany);
    assert(outside && wrongInvoiceOwner);
    await database.db.insert(issuedInvoices).values([
      { invoiceId: legacy.id, cuit: owner.cuit, cbteTipo: 6, ptoVta: 3, cbteNro: 1, cae, caeFchVto: fixtureDate, importeTotalCentavos: 10000 },
      { invoiceId: reservation.id, cuit: owner.cuit, cbteTipo: 6, ptoVta: 3, cbteNro: 2, importeTotalCentavos: 10000 },
    ]);
    const [receipt] = await database.db.insert(invoiceImportReceipts).values({
      batchId: batch.id, clientId: owner.id, fileName: "fixture.xlsx", fileHash: "fixture",
      binding: "fixture", newCount: 1, matchedCount: 0,
    }).returning();
    assert(receipt);
    const excelData = {
      row: 2, externalReference: "fixture", date: fixtureDate, recipientMode: "consumer_final" as const,
      recipientName: "Consumidor Final", recipientCuit: "", description: "Fixture", concept: 1 as const,
      quantity: "1", unitPriceCentavos: 10000, totalCentavos: 10000, taxRate: 21,
    };
    const [excel] = await database.db.insert(excelInvoiceRows).values({
      batchId: batch.id, clientId: owner.id, receiptId: receipt.id, externalReference: "fixture",
      contentHash: "fixture", original: excelData, data: excelData,
    }).returning();
    assert(excel);
    const [excelInvoice] = await database.db.insert(invoices).values({
      excelRowId: excel.id, clientId: owner.id, status: "APPROVED",
    }).returning();
    assert(excelInvoice);
    await database.db.insert(comprobantes).values([
      comprobante(modern.id, 1, { cbteTipo: 1 }),
      comprobante(sameTuple.id, 1),
      comprobante(excelInvoice.id, 1, { ptoVta: 4 }),
      comprobante(pending.id, 3, { estado: "pendiente", cae: null, caeVto: null }),
      comprobante(rejected.id, 4, { estado: "rechazado" }),
      comprobante(uncertain.id, 5, { estado: "incierto", cae: null, caeVto: null }),
      comprobante(wrongCompany.id, 6, { empresaId: otherClient.id, emisorCuit: otherClient.cuit }),
      comprobante(outside.id, 7),
      comprobante(wrongInvoiceOwner.id, 8, { empresaId: otherClient.id, emisorCuit: otherClient.cuit }),
    ]);

    const response = await requestBatch(batch.id);
    expect(response.status).toBe(200);
    const files = await readZip(response);
    expect(await listBatchIdsWithPdfs(database.db)).toEqual(expect.arrayContaining([batch.id, otherBatch.id]));
    expect([...files.keys()].sort()).toEqual([
      "comprobante-001-00003-00000001.pdf",
      "comprobante-006-00003-00000001-2.pdf",
      "comprobante-006-00003-00000001.pdf",
      "comprobante-006-00004-00000001.pdf",
    ]);
    expect(renderInvoicePdf).toHaveBeenCalledTimes(4);
    for (const pdf of files.values()) {
      expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    }
  });

  it("does not advertise a ZIP for a legacy attempt with incomplete persisted PDF data", async () => {
    const batch = await createBatch();
    const [row] = await seedPhotoInvoices(batch.id, 1);
    assert(row);
    await database.db.insert(issuedInvoices).values({
      invoiceId: row.id, cuit: owner.cuit, cbteTipo: 6, ptoVta: 3, cbteNro: 20, cae,
      importeTotalCentavos: 10000,
    });

    expect(await listBatchIdsWithPdfs(database.db)).not.toContain(batch.id);
    expect((await readZip(await requestBatch(batch.id))).size).toBe(0);
  });

  it("returns a JSON error if an issued PDF fails to render", async () => {
    const batch = await createBatch();
    const [row] = await seedPhotoInvoices(batch.id, 1);
    assert(row);
    await database.db.insert(comprobantes).values(comprobante(row.id, 9));
    vi.mocked(renderInvoicePdf).mockRejectedValueOnce(new Error("fixture render failure"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await requestBatch(batch.id);
      expect(response.status).toBe(500);
      expect(response.headers.has("content-disposition")).toBe(false);
      expect(await response.json()).toMatchObject({ error: "PDF ZIP generation failed" });
    } finally {
      log.mockRestore();
    }
  });

  it("renders and returns all 500 synthetic invoices as distinct ZIP entries", async () => {
    const batch = await createBatch();
    const rows = await seedPhotoInvoices(batch.id, 500);
    await database.db.insert(comprobantes).values(rows.map(({ id }, index) => comprobante(id, 100 + index)));

    const response = await requestBatch(batch.id);
    expect(response.status).toBe(200);
    const files = await readZip(response);
    expect(files.size).toBe(500);
    expect(renderInvoicePdf).toHaveBeenCalledTimes(500);
    for (let number = 100; number < 600; number++) {
      const name = "comprobante-006-00003-" + String(number).padStart(8, "0") + ".pdf";
      expect(files.get(name)?.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    }
    for (const name of ["comprobante-006-00003-00000100.pdf", "comprobante-006-00003-00000599.pdf"]) {
      const pdf = files.get(name);
      assert(pdf);
      expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    }
  }, 30_000);
});
