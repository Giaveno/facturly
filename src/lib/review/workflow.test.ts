import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test-support/test-db";
import {
  auditLog,
  batches,
  clients,
  invoices,
  issuedInvoices,
  ocrRows,
  payers,
  photos,
  delegations,
} from "@/lib/db/schema";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import {
  approveInvoice,
  DiscardReasonError,
  InvoiceStateError,
  loadInvoiceContext,
  markInvoiceReviewed,
  materializeInvoice,
  MAX_DISCARD_REASON_LENGTH,
  rejectInvoice,
} from "./workflow";
import { buildReviewFiscalData } from "@/domain/review-fiscal-data";
import { buildFecaReq } from "@/lib/emission/emission-service";
import { buildFecaesolicitarEnvelope, fecaReqToSolicitar } from "@/adapters/arca/wsfe";
import type { Db } from "@/lib/db/types";

const FIXED_DATE = new Date("2026-09-22T12:00:00.000Z");

describe("review workflow — invoice status machine (server-side)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let gateway: ArcaGatewayFake;
  let clientRiId: string;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    gateway = new ArcaGatewayFake(undefined, () => FIXED_DATE);
    const [client] = await db
      .insert(clients)
      .values({
        cuit: "20123456789",
        razonSocial: "EMISOR RI S.A.",
        ptoVta: 1,
        condicionIva: "ri",
      })
      .returning();
    clientRiId = client!.id;
  });

  beforeEach(async () => {
    await db.delete(auditLog);
    await db.delete(issuedInvoices);
    await db.delete(invoices);
    await db.delete(delegations);
    await db.delete(ocrRows);
    await db.delete(photos);
    await db.delete(batches);
    await db.delete(payers);
  });

  afterAll(async () => {
    await close();
  });

  async function seedRow(
    status: "PENDING" | "CONFIDENT" | "BLOCKED" | "CORRECTED",
    cuit: string | null,
  ) {
    const [batch] = await db
      .insert(batches)
      .values({ clientId: clientRiId })
      .returning();
    const [photo] = await db
      .insert(photos)
      .values({ batchId: batch!.id, storageKey: "k.jpg" })
      .returning();
    const [row] = await db
      .insert(ocrRows)
      .values({recipientMode:"identified",taxRate:21,
        photoId: photo!.id,
        fields: { name: "PAGADOR S.A.", amount: 121000, date: "2026-09-22" },
        confidence: { name: 0.9, amount: 0.9 },
        cuit,
        status,
      })
      .returning();
    return row!.id;
  }

  afterEach(() => vi.unstubAllEnvs());

  it("blocks unsupported production approval before mutation or registry consultation", async () => {
    const rowId = await seedRow("CORRECTED", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", inv.id);
    const before = await loadInvoiceContext(db, inv.id);
    const audits = await db.select().from(auditLog);
    const lookup = vi.spyOn(gateway, "getIvaCondition");
    await expect(approveInvoice(db, gateway, inv.id, () => FIXED_DATE, undefined, "production")).rejects.toMatchObject({ publicMessage: "El piloto productivo solo admite Factura C, monotributista, ARS y consumidor final." });
    expect(await loadInvoiceContext(db, inv.id)).toEqual(before);
    expect(await db.select().from(auditLog)).toEqual(audits);
    expect(lookup).not.toHaveBeenCalled(); lookup.mockRestore();
  });

  it("review preview matches the actual approved CF request fiscal values", async () => {
    const rowId = await seedRow("CORRECTED", null);
    await db.update(ocrRows).set({ recipientMode: "consumer_final" }).where(eq(ocrRows.id, rowId));
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    const ctx = await loadInvoiceContext(db, inv.id);
    const preview = buildReviewFiscalData({ ...ctx.row, issuerCondition: ctx.client.condicionIva }, null);
    const approved = await approveInvoice(db, gateway, inv.id, () => FIXED_DATE);
    const payload = fecaReqToSolicitar(buildFecaReq(approved, ctx.client, 42));
    expect(payload).toMatchObject({ cbteTipo: preview.cbteTipo, concepto: 1,
      docTipo: preview.receptorDocTipo, docNro: preview.receptorDocNro,
      condicionIvaReceptorId: preview.condicionIvaReceptorId,
      impNetoCentavos: preview.amounts.net, impIvaCentavos: preview.amounts.iva,
      impTotalCentavos: preview.amounts.total, monId: "PES", monCotiz: 1,
      cbteFch: "2026-09-22", fchVtoPago: "2026-09-22", cbteNro: 42, ptoVta: ctx.client.ptoVta,
      iva: [{ id: 5, baseImpCentavos: preview.amounts.net, importeCentavos: preview.amounts.iva }] });
    const soap = buildFecaesolicitarEnvelope({ cuit: ctx.client.cuit, token: "fake", sign: "fake" }, payload);
    for (const [tag, value] of Object.entries({ PtoVta: ctx.client.ptoVta, CbteTipo: preview.cbteTipo,
      DocTipo: preview.receptorDocTipo, DocNro: preview.receptorDocNro, CondicionIVAReceptorId: preview.condicionIvaReceptorId,
      ImpNeto: "1000.00", ImpIVA: "210.00", ImpTotal: "1210.00", CbteFch: "20260922", Concepto: 1, MonId: "PES" })) {
      expect(soap).toContain(`<ar:${tag}>${value}</ar:${tag}>`);
    }
    expect(soap).not.toContain("FchVtoPago");
    expect(soap).not.toContain("RazonSocial");
    expect(soap).not.toContain("Items");
  });

  it.each([
    ["2026-10-30T01:30:00Z", "2026-10-29"], // 22:30 Argentina
    ["2026-10-30T03:30:00Z", "2026-10-30"], // 00:30 Argentina
  ])("approval uses Argentina fiscal date at %s", async (instant, expectedDate) => {
    const rowId = await seedRow("CORRECTED", null);
    await db.update(ocrRows).set({ recipientMode: "consumer_final" }).where(eq(ocrRows.id, rowId));
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    const approved = await approveInvoice(db, gateway, inv.id, () => new Date(instant));
    expect(approved.fechaEmision).toBe(expectedDate);
    expect(approved.fechaVto).toBe(expectedDate);
  });
  it("materializes a CONFIDENT row as PENDING (awaiting review)", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    expect(inv.status).toBe("PENDING");
    const ctx = await loadInvoiceContext(db, inv.id);
    expect(ctx.invoice.importeTotalCentavos).toBe(121000);
  });

  it("materializes a BLOCKED row as PENDING; a corrected row still awaits explicit review", async () => {
    const rowId = await seedRow("BLOCKED", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    expect(inv.status).toBe("PENDING");

    // The human corrects the row, then the invoice re-syncs to REVIEWED.
    await db.update(ocrRows).set({ status: "CORRECTED" }).where(eq(ocrRows.id, rowId));
    const resynced = await materializeInvoice(db, rowId);
    expect(resynced.status).toBe("PENDING");
  });

  it("markInvoiceReviewed: PENDING → REVIEWED, and refuses a non-PENDING invoice", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    const reviewed = await markInvoiceReviewed(db, inv.id);
    expect(reviewed.status).toBe("REVIEWED");
    await expect(markInvoiceReviewed(db, inv.id)).rejects.toThrow(InvoiceStateError);
  });

  it("approveInvoice: RI → Monotributista resolves Factura A(1) + DocTipo 80 + condition id 6 + 21% IVA", async () => {
    const rowId = await seedRow("CORRECTED", "30710145764"); // monotributista payer
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    const approved = await approveInvoice(db, gateway, inv.id, () => FIXED_DATE);

    expect(approved.status).toBe("APPROVED");
    expect(approved.cbteTipo).toBe(1); // Factura A
    expect(approved.receptorDocTipo).toBe(80); // CUIT document type
    expect(approved.condicionIvaReceptorId).toBe(6); // monotributista (RG 5616)
    expect(approved.receptorDocNro).toBe(30710145764);
    expect(approved.importeNetoCentavos).toBe(100000);
    expect(approved.importeIvaCentavos).toBe(21000);
    expect(approved.importeTotalCentavos).toBe(121000);
    expect(approved.fechaEmision).toBe("2026-09-22");
    expect(approved.moneda).toBe("PES");

    // C5: approval is audited.
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.invoiceId, inv.id));
    expect(audits.some((a) => a.action === "invoice.approved")).toBe(true);
  });

  it("approveInvoice: RI → RI resolves Factura A(1) + DocTipo 80 + condition id 1", async () => {
    const rowId = await seedRow("CORRECTED", "20123456786"); // ri payer
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    const approved = await approveInvoice(db, gateway, inv.id, () => FIXED_DATE);
    expect(approved.cbteTipo).toBe(1);
    expect(approved.receptorDocTipo).toBe(80); // CUIT document type
    expect(approved.condicionIvaReceptorId).toBe(1); // ri (RG 5616)
  });

  it("keeps the invoice reviewed when the confirmed recipient condition changes", async () => {
    const rowId = await seedRow("CORRECTED", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    const check = { expected: "monotributista" as const, lookup: async () => "exento" as const };
    await expect(approveInvoice(db, gateway, inv.id, () => FIXED_DATE, undefined, "homologacion", check))
      .rejects.toMatchObject({ publicMessage: "Cambió la condición de IVA del destinatario. Volvé a consultar antes de aprobar." });
    expect((await loadInvoiceContext(db, inv.id)).invoice).toMatchObject({ status: "REVIEWED", approvalSnapshot: null });
    const approved = await approveInvoice(db, gateway, inv.id, () => FIXED_DATE, undefined, "homologacion", { ...check, expected: "exento" });
    expect(approved).toMatchObject({ status: "APPROVED", cbteTipo: 6, condicionIvaReceptorId: 4 });
  });

  it("missing payer CUIT cannot be confirmed or approved", async () => {
    const rowId = await seedRow("CORRECTED", null);
    const inv = await materializeInvoice(db, rowId);
    await expect(markInvoiceReviewed(db,inv.id)).rejects.toThrow(InvoiceStateError);
    await expect(approveInvoice(db,gateway,inv.id)).rejects.toThrow(InvoiceStateError);
    expect((await loadInvoiceContext(db,inv.id)).invoice.status).toBe("PENDING");
  });

  it("approveInvoice refuses a PENDING (not yet reviewed) invoice", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const inv = await materializeInvoice(db, rowId); // PENDING
    await expect(
      approveInvoice(db, gateway, inv.id, () => FIXED_DATE),
    ).rejects.toThrow(InvoiceStateError);
  });

  it("approveInvoice fails loudly on an unresolved payer condition (never CF)", async () => {
    const rowId = await seedRow("CORRECTED", "20345678906"); // valid CUIT, absent from Padrón A5
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db,inv.id);
    await expect(
      approveInvoice(db, gateway, inv.id, () => FIXED_DATE),
    ).rejects.toThrow(/no Padrón A5 condition/);
    // The invoice must NOT have been approved.
    const ctx = await loadInvoiceContext(db, inv.id);
    expect(ctx.invoice.status).toBe("REVIEWED");
    const audits = await db.select().from(auditLog).where(eq(auditLog.invoiceId,inv.id));
    expect(audits.some(a=>a.action==="invoice.flagged_review")).toBe(true);
  });

  it("rejectInvoice discards with a reason and soft-retains the row", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    const rejected = await rejectInvoice(db, inv.id, "non-sale transfer");
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.discardReason).toBe("non-sale transfer");

    // Soft-retained: the OCR row still exists.
    const [row] = await db.select().from(ocrRows).where(eq(ocrRows.id, rowId));
    expect(row).toBeDefined();

    // C5: rejection is audited.
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.invoiceId, inv.id));
    expect(audits.some((a) => a.action === "invoice.rejected")).toBe(true);
  });

  it("rejectInvoice requires a non-empty reason", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    await expect(rejectInvoice(db, inv.id, "   ")).rejects.toThrow(DiscardReasonError);
  });

  it("rejectInvoice bounds the discard reason length", async () => {
    const rowId = await seedRow("CONFIDENT", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    const tooLong = "x".repeat(MAX_DISCARD_REASON_LENGTH + 1);
    await expect(rejectInvoice(db, inv.id, tooLong)).rejects.toThrow(DiscardReasonError);
  });

  it("materializeInvoice never regresses a terminal/in-flight status (C2)", async () => {
    const rowId = await seedRow("CORRECTED", "30710145764");
    const inv = await materializeInvoice(db, rowId); // REVIEWED

    // Force the invoice into every terminal/in-flight state and re-materialize.
    for (const terminal of ["APPROVED", "EMITTING", "EMITTED", "EMIT_ERROR", "EMIT_FAILED", "REJECTED"] as const) {
      await db.update(invoices).set({ status: terminal }).where(eq(invoices.id, inv.id));
      const re = await materializeInvoice(db, rowId);
      expect(re.status).toBe(terminal); // the row is CORRECTED (⇒ REVIEWED), but must NOT regress
    }
  });

  it("rejectInvoice refuses an already-approved invoice", async () => {
    const rowId = await seedRow("CORRECTED", "30710145764");
    const inv = await materializeInvoice(db, rowId);
    await markInvoiceReviewed(db, inv.id);
    await approveInvoice(db, gateway, inv.id, () => FIXED_DATE);
    await expect(rejectInvoice(db, inv.id, "changed my mind")).rejects.toThrow(
      InvoiceStateError,
    );
  });
});
