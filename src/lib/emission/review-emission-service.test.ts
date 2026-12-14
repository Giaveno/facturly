import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { clients, batches, photos, ocrRows, comprobantes, issuedInvoices, emissionSeriesClaims } from "@/lib/db/schema";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { materializeInvoice, markInvoiceReviewed, approveInvoice } from "@/lib/review/workflow";
import { emitReviewedBatch, emitReviewedInvoice, recoverCanonicalSeries, reviewEmissionInput } from "./review-emission-service";
import { seriesKey } from "./series-claim";
import { eq } from "drizzle-orm";
import { matchesApprovalSnapshot } from "@/domain/approval-snapshot";

describe("review uses canonical emission", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  const now = () => new Date("2026-10-29T12:00:00Z");
  const env = { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" };
  beforeAll(async () => { handle = await createTestDb(); });
  afterAll(async () => { await handle.close(); });
  it("rejects an empty explicit selection instead of sweeping approved review invoices", async () => {
    const before = await handle.db.select().from(comprobantes);
    await expect(emitReviewedBatch({ db: handle.db, gateway: new ArcaGatewayFake(undefined, now), now, env, environment: "homologacion" }, [])).rejects.toThrow("Se requiere una selección explícita de comprobantes.");
    expect(await handle.db.select().from(comprobantes)).toEqual(before);
  });
  it("releases only expired claims from its environment when a worker stopped before reserving", async () => {
    const db = handle.db;
    const cuit = "20123456786";
    const expired = seriesKey("homologacion", cuit, 8, 11);
    const active = seriesKey("homologacion", cuit, 9, 11);
    const production = seriesKey("production", cuit, 8, 11);
    for (const [seriesKey, leaseExpiresAtMs] of [[expired, now().getTime() - 1], [active, now().getTime() + 1], [production, now().getTime() - 1]] as const) {
      await db.insert(emissionSeriesClaims).values({ seriesKey, owner: crypto.randomUUID(), leaseExpiresAtMs });
    }
    const gateway = new ArcaGatewayFake(undefined, now);
    const issue = vi.spyOn(gateway, "issueInvoice");
    const consult = vi.spyOn(gateway, "consultInvoice");
    await expect(recoverCanonicalSeries({ db, gateway, now, env })).resolves.toEqual([]);
    const owner = async (key: string) => (await db.select().from(emissionSeriesClaims).where(eq(emissionSeriesClaims.seriesKey, key)))[0]!.owner;
    expect(await owner(expired)).toBeNull();
    expect(await owner(active)).not.toBeNull();
    expect(await owner(production)).not.toBeNull();
    expect(issue).not.toHaveBeenCalled();
    expect(consult).not.toHaveBeenCalled();
  });
  it("replays one approved review invoice with a stable key and fallback item", async () => {
    const db = handle.db;
    const gateway = new ArcaGatewayFake(undefined, now);
    const [company] = await db.insert(clients).values({ cuit: "20123456786", razonSocial: "Empresa de prueba", condicionIva: "exento", ptoVta: 1 }).returning();
    const [batch] = await db.insert(batches).values({ clientId: company!.id }).returning();
    const [photo] = await db.insert(photos).values({ batchId: batch!.id, storageKey: "test.png" }).returning();
    const [row] = await db.insert(ocrRows).values({ photoId: photo!.id, recipientMode: "consumer_final", fields: { name: "Venta revisada", amount: 100000, date: "2026-10-29" }, confidence: {}, status: "CORRECTED" }).returning();
    const invoice = await materializeInvoice(db, row!.id);
    await markInvoiceReviewed(db, invoice.id);
    await approveInvoice(db, gateway, invoice.id, now, undefined, "homologacion");
    const replay = await approveInvoice(db, gateway, invoice.id, () => new Date("2026-10-30T12:00:00Z"), undefined, "homologacion");
    expect(replay.status).toBe("APPROVED");
    expect(replay.fechaEmision).toBe("2026-10-29");
    const deps = { db, gateway, now, env, environment: "homologacion" as const };
    const input = await reviewEmissionInput(deps, invoice.id);
    const snapshot = replay.approvalSnapshot!;
    expect(matchesApprovalSnapshot({ ...snapshot, itemSnapshot: "[]" }, snapshot)).toBe(false);
    expect(matchesApprovalSnapshot(snapshot, { ...snapshot, itemSnapshot: "[]" })).toBe(false);
    expect(input.idempotencyKey).toBe(`invoice:${invoice.id}:approve`);
    expect(input.items).toEqual([{ descripcion: "Venta revisada", netoCentavos: 100000, ivaCentavos: 0, exentoCentavos: 0, tributosCentavos: 0, totalCentavos: 100000, alicuota: 0 }]);
    const first = await emitReviewedInvoice(deps, invoice.id);
    const second = await emitReviewedInvoice(deps, invoice.id);
    expect(first.estado).toBe("aprobado");
    expect(second.id).toBe(first.id);
    expect(second.emitted).toBe(false);
    expect(await db.select().from(comprobantes)).toHaveLength(1);
    expect(await db.select().from(issuedInvoices)).toHaveLength(0);
    const batchResults = await emitReviewedBatch(deps, [crypto.randomUUID(), invoice.id]);
    expect(batchResults.map(result => result.outcome)).toEqual(["failed_transient", "already_emitted"]);
    const repeated = await emitReviewedBatch(deps, [invoice.id, invoice.id]);
    expect(repeated.map(result => result.outcome)).toEqual(["already_emitted", "already_emitted"]);
    expect(await db.select().from(comprobantes)).toHaveLength(1);
  });
});
