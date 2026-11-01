import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import type { Db } from "@/lib/db/types";
import {
  auditLog,
  batches,
  clients,
  comprobantes,
  emissionSeriesClaims,
  invoices,
  invoiceStatus,
  issuedInvoices,
  ocrRows,
  photos,
} from "@/lib/db/schema";
import { createApprovalSnapshot } from "@/domain/approval-snapshot";
import { writeAudit } from "@/lib/audit/audit";
import { countReviewBatches } from "@/lib/review/pagination";
import { ReviewRowNotFoundError } from "@/lib/review/workflow";

const mocks = vi.hoisted(() => ({ headers: vi.fn(), session: vi.fn(), getDb: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: mocks.session }));
vi.mock("@/lib/db/client", () => ({ getDb: mocks.getDb }));

import { prepareReviewInvoice } from "./prepare-invoice";

const missingRowId = "00000000-0000-4000-8000-000000000000";

describe("invoice preparation action with real isolated materialization", () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.headers.mockResolvedValue(new Headers({ host: "localhost", origin: "https://localhost" }));
    mocks.session.mockResolvedValue({});
    mocks.getDb.mockReturnValue(db);
    await db.delete(auditLog);
    await db.delete(issuedInvoices);
    await db.delete(invoices);
    await db.delete(ocrRows);
    await db.delete(photos);
    await db.delete(batches);
    await db.delete(clients);
  });

  afterAll(async () => {
    await close();
  });

  async function seedRow(cuit: string, amount = 121000) {
    const [client] = await db.insert(clients).values({
      cuit, razonSocial: `Company ${cuit}`, ptoVta: 1, condicionIva: "ri",
    }).returning();
    if (!client) throw new Error("Missing fixture company");
    const [batch] = await db.insert(batches).values({ clientId: client.id }).returning();
    if (!batch) throw new Error("Missing fixture batch");
    const [photo] = await db.insert(photos).values({ batchId: batch.id, storageKey: `${cuit}.jpg` }).returning();
    if (!photo) throw new Error("Missing fixture photo");
    const [row] = await db.insert(ocrRows).values({
      photoId: photo.id,
      fields: { name: "Receipt payer", amount, date: "2026-09-22" },
      confidence: { name: 0.9, amount: 0.9 },
      recipientMode: "consumer_final",
      taxRate: 21,
      status: "CORRECTED",
    }).returning();
    if (!row) throw new Error("Missing fixture OCR row");
    return { client, batch, photo, row };
  }

  async function storedState() {
    return {
      clients: await db.select().from(clients).orderBy(clients.id),
      batches: await db.select().from(batches).orderBy(batches.id),
      photos: await db.select().from(photos).orderBy(photos.id),
      rows: await db.select().from(ocrRows).orderBy(ocrRows.id),
      invoices: await db.select().from(invoices).orderBy(invoices.id),
      reservations: await db.select().from(issuedInvoices).orderBy(issuedInvoices.id),
      comprobantes: await db.select().from(comprobantes).orderBy(comprobantes.id),
      seriesClaims: await db.select().from(emissionSeriesClaims).orderBy(emissionSeriesClaims.seriesKey),
      audit: await db.select().from(auditLog).orderBy(auditLog.id),
      counters: (await countReviewBatches(db)).sort((left, right) =>
        left.batchId.localeCompare(right.batchId) || left.queue.localeCompare(right.queue)),
    };
  }

  it("creates only the requested row's PENDING identity with its actual company and reuses it", async () => {
    const unrelated = await seedRow("20123456789", 242000);
    const requested = await seedRow("30710145764");
    const before = await storedState();

    const invoiceId = await prepareReviewInvoice(requested.row.id);
    const [invoice] = await db.select().from(invoices);
    expect(invoice).toMatchObject({
      id: invoiceId, ocrRowId: requested.row.id, clientId: requested.client.id,
      status: "PENDING", importeTotalCentavos: 121000, approvalSnapshot: null,
      cbteTipo: null, fechaEmision: null,
    });
    expect(invoiceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await db.select().from(invoices).where(eq(invoices.ocrRowId, unrelated.row.id))).toEqual([]);
    const after = await storedState();
    expect(after).toEqual({ ...before, invoices: [invoice] });

    expect(await prepareReviewInvoice(requested.row.id)).toBe(invoiceId);
    expect(await prepareReviewInvoice(requested.row.id)).toBe(invoiceId);
    expect(await storedState()).toEqual(after);
    expect(mocks.session).toHaveBeenCalledTimes(3);
    expect(mocks.getDb).toHaveBeenCalledTimes(3);
  });

  it.each(invoiceStatus.enumValues)("returns the same %s invoice without resetting stored fiscal or approval data", async status => {
    const { client, row } = await seedRow("20123456789");
    const invoiceId = await prepareReviewInvoice(row.id);
    const fiscal = ["APPROVED", "EMITTING", "EMITTED", "EMIT_ERROR", "EMIT_FAILED"].includes(status);
    await db.update(invoices).set({
      status,
      discardReason: status === "REJECTED" ? "Non-sale transfer" : null,
      ...(fiscal ? {
        approvalSnapshot: createApprovalSnapshot(row, client, "homologacion"),
        cbteTipo: 6, receptorDocTipo: 99, receptorDocNro: 0,
        condicionIvaReceptorId: 5, receptorRazonSocial: "Consumidor Final",
        fechaEmision: "2026-09-22", fechaVto: "2026-09-22", moneda: "PES", cotizacion: 1,
        importeNetoCentavos: 100000, importeIvaCentavos: 21000,
        importeTotalCentavos: 121000, taxRate: 21,
      } : {}),
    }).where(eq(invoices.id, invoiceId));
    if (["EMITTING", "EMITTED", "EMIT_ERROR", "EMIT_FAILED"].includes(status)) {
      await db.insert(issuedInvoices).values({
        invoiceId, environment: "homologacion", cuit: client.cuit,
        ptoVta: client.ptoVta, cbteTipo: 6, cbteNro: 42, importeTotalCentavos: 121000,
        cae: status === "EMITTED" ? "12345678901234" : null,
        caeFchVto: status === "EMITTED" ? "2026-10-02" : null,
      });
    }
    await writeAudit(db, { actor: "accountant", action: "integration.fixture", invoiceId, rowId: row.id, payload: { status } });
    const before = await storedState();
    expect(before.invoices).toHaveLength(1);
    expect(before.invoices[0]?.status).toBe(status);
    if (fiscal) expect(before.invoices[0]?.approvalSnapshot).toEqual(createApprovalSnapshot(row, client, "homologacion"));

    expect(await prepareReviewInvoice(row.id)).toBe(invoiceId);
    expect(await prepareReviewInvoice(row.id)).toBe(invoiceId);
    expect(await storedState()).toEqual(before);
  });

  it.each(["authentication", "origin", "invalid UUID", "nonexistent UUID"])("rejects %s without changing stored data, fiscal reservations, counters or audit", async rejection => {
    const existing = await seedRow("20123456789");
    const invoiceId = await prepareReviewInvoice(existing.row.id);
    await writeAudit(db, { actor: "accountant", action: "integration.fixture", invoiceId, rowId: existing.row.id, payload: { retained: true } });
    const unprepared = await seedRow("30710145764");
    const before = await storedState();
    mocks.getDb.mockClear();
    mocks.session.mockClear();
    let rowId = unprepared.row.id;
    let message = "Authentication required";
    if (rejection === "authentication") mocks.session.mockRejectedValueOnce(new Error(message));
    if (rejection === "origin") {
      mocks.headers.mockResolvedValueOnce(new Headers({ host: "localhost", origin: "https://evil.invalid" }));
      message = "Cross-origin request rejected";
    }
    if (rejection === "invalid UUID") {
      rowId = "bad";
      message = "Invalid row id";
    }
    if (rejection === "nonexistent UUID") {
      rowId = missingRowId;
      message = `materializeInvoice: no OCR row ${rowId}`;
    }

    const result = prepareReviewInvoice(rowId);
    await expect(result).rejects.toThrow(message);
    if (rejection === "nonexistent UUID") await expect(result).rejects.toBeInstanceOf(ReviewRowNotFoundError);
    expect(mocks.getDb).toHaveBeenCalledTimes(rejection === "nonexistent UUID" ? 1 : 0);
    expect(mocks.session).toHaveBeenCalledTimes(["authentication", "nonexistent UUID"].includes(rejection) ? 1 : 0);
    expect(await storedState()).toEqual(before);
  });
});
