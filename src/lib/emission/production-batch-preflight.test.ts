import { describe, expect, it } from "vitest";
import { checkProductionBatch, type ProductionBatchCandidate, type ProductionBatchLimits } from "./production-batch-preflight";
import type { ApprovalSnapshot } from "@/domain/approval-snapshot";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const batchId = id(9999);
const snapshot: ApprovalSnapshot = {
  rowId: id(9998), name: "Sintético", cuit: "", recipientMode: "consumer_final", taxRate: null,
  date: "2026-12-08", amount: 100, issuerCuit: "30000000007", issuerName: "Emisor simulado",
  issuerCondition: "monotributista", ptoVta: 1, environment: "production",
};
const limits: ProductionBatchLimits = {
  batchId, issuerCuit: snapshot.issuerCuit, pointOfSale: 1, maxInvoices: 10, maxInvoiceCents: 100, maxBatchCents: 1000,
};
const candidates: ProductionBatchCandidate[] = Array.from({ length: 10 }, (_, i) => ({
  invoiceId: id(i + 1), batchId, status: "APPROVED", storedApproval: { ...snapshot, rowId: id(i + 1000) },
  currentApproval: { ...snapshot, rowId: id(i + 1000) }, receiptType: 11, currency: "PES", exchangeRate: 1, concept: 1, totalCents: 100,
}));
const [first, second] = candidates;
if (!first || !second) throw new Error("Expected at least two synthetic rows");
const selected = candidates.map(row => row.invoiceId);

describe("offline production batch preflight (not issuance admission)", () => {
  it("accepts the exact 10 synthetic approvals at all three limits, regardless of query ordering", () => {
    expect(checkProductionBatch(limits, "production", batchId, selected, [...candidates].reverse())).toEqual({ ok: true, totalCents: 1000 });
  });

  it.each([null, { ...limits, maxInvoiceCents: 0 }, { ...limits, maxInvoices: 1001 }, { ...limits, issuerCuit: "30000000008" }])(
    "rejects missing or invalid limits", policy => {
      expect(checkProductionBatch(policy, "production", batchId, selected, candidates)).toEqual({ ok: false, reason: "limits" });
    },
  );

  it("never treats a homologation confirmation or approval as production", () => {
    expect(checkProductionBatch(limits, "homologacion", batchId, selected, candidates)).toEqual({ ok: false, reason: "environment" });
    const homologation = { ...snapshot, environment: "homologacion" as const };
    const mixed = [{ ...first, storedApproval: homologation, currentApproval: homologation }, ...candidates.slice(1)];
    expect(checkProductionBatch(limits, "production", batchId, selected, mixed)).toEqual({ ok: false, reason: "environment" });
  });

  it("rejects replaced, repeated, removed and misattributed rows", () => {
    for (const rows of [
      [{ ...first, invoiceId: id(999) }, ...candidates.slice(1)], [second, ...candidates.slice(1)],
      candidates.slice(1), [{ ...first, batchId: id(888) }, ...candidates.slice(1)],
    ]) expect(checkProductionBatch(limits, "production", batchId, selected, rows)).toEqual({ ok: false, reason: "selection" });
    expect(checkProductionBatch(limits, "production", id(888), selected, candidates)).toEqual({ ok: false, reason: "selection" });
  });

  it("rejects a missing, pending or changed approval", () => {
    for (const row of [
      { ...first, status: "PENDING" }, { ...first, storedApproval: null },
      { ...first, currentApproval: { ...first.currentApproval, date: "2026-12-09" } },
    ]) expect(checkProductionBatch(limits, "production", batchId, selected, [row, ...candidates.slice(1)])).toEqual({ ok: false, reason: "approval" });
  });

  it.each([{ receiptType: 1 }, { concept: 2 }, { currency: "DOL" }, { exchangeRate: 2 }, { totalCents: 101 }])(
    "keeps the current fiscal scope", patch => {
      expect(checkProductionBatch(limits, "production", batchId, selected, [{ ...first, ...patch }, ...candidates.slice(1)])).toEqual({ ok: false, reason: "fiscal_scope" });
    },
  );

  it("enforces an explicit issuer and point of sale", () => {
    for (const policy of [{ ...limits, issuerCuit: "20123456786" }, { ...limits, pointOfSale: 2 }]) {
      expect(checkProductionBatch(policy, "production", batchId, selected, candidates)).toEqual({ ok: false, reason: "fiscal_scope" });
    }
  });

  it("rejects any count, individual amount or total that exceeds the configured limits", () => {
    for (const [policy, reason] of [
      [{ ...limits, maxInvoices: 9 }, "batch_limit"], [{ ...limits, maxBatchCents: 999 }, "batch_limit"],
      [{ ...limits, maxInvoiceCents: 99 }, "invoice_limit"],
    ] as const) expect(checkProductionBatch(policy, "production", batchId, selected, candidates)).toEqual({ ok: false, reason });
  });
});

describe("A/B/C pilot guard", () => {
  it("matches each receipt to verified IVA and the issuer, including the service dates", () => {
    const a: ApprovalSnapshot = { ...snapshot, issuerCondition: "ri", taxRate: 21, recipientMode: "identified", cuit: "20123456786" };
    const b: ApprovalSnapshot = { ...snapshot, rowId: id(72), issuerCondition: "ri", taxRate: 10.5 };
    const saleA: ProductionBatchCandidate = { ...first, storedApproval: a, currentApproval: a, receiptType: 1, verifiedRecipient: "ri" };
    const saleB: ProductionBatchCandidate = { ...second, storedApproval: b, currentApproval: b, receiptType: 6, concept: 2,
      serviceFrom: b.date, serviceTo: b.date, paymentDue: b.date };
    const check = (left: ProductionBatchCandidate, right: ProductionBatchCandidate) =>
      checkProductionBatch(limits, "production", batchId, selected.slice(0, 2), [left, right]);
    expect(check(saleA, saleB)).toEqual({ ok: true, totalCents: 200 });
    expect(check({ ...saleA, verifiedRecipient: "monotributista" }, saleB).ok).toBe(true);
    expect(check({ ...saleA, verifiedRecipient: "exento" }, saleB).ok).toBe(false);
    expect(check({ ...saleA, verifiedRecipient: undefined }, saleB).ok).toBe(false);
    expect(check(saleA, { ...saleB, paymentDue: undefined }).ok).toBe(false);
    expect(check(saleA, second).ok).toBe(false);
    expect(check(saleA, { ...saleA, invoiceId: second.invoiceId }).ok).toBe(false);
  });

  it("does not allow a wider policy or the previous 500-row exercise to override the pilot caps", () => {
    for (const patch of [{ maxInvoices: 500 }, { maxInvoiceCents: 10000001, maxBatchCents: 50000000 },
      { maxBatchCents: 50000001 }, { pointOfSale: 100000 }]) {
      expect(checkProductionBatch({ ...limits, ...patch }, "production", batchId, selected, candidates))
        .toEqual({ ok: false, reason: "limits" });
    }
  });
});
