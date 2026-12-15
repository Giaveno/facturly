import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { fiscalDate } from "@/domain/fiscal-date";
import { clients, comprobantes, emissionRequests, invoices } from "@/lib/db/schema";
import { approveInvoice } from "@/lib/review/workflow";
import { createTestDb } from "@/test-support/test-db";
import { confirmInvoiceImport, previewInvoiceImport } from "@/lib/invoice-import/service";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";
import { batchEmissionRows, summarizeBatch } from "./batch-summary";
import { createEmissionRequest, dispatchEmissionRequest, executeEmissionRequest, markEmissionAttemptFailed } from "./request-emission";
import { assertReviewedPilotRequest } from "./production-pilot";
import { emitReviewedInvoice } from "./review-emission-service";

vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: async () => ({ fingerprint: "fixture" }) }));
vi.mock("@/lib/padron/lookup", () => ({ createPadronLookup: () => async () => ({ reason: "explicit_tax", condition: "ri" }) }));

let handle: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { handle = await createTestDb(); });
afterAll(async () => { await handle.close(); });
afterEach(() => vi.unstubAllEnvs());

async function prepare(taxable: boolean, count: number, price: string) {
  vi.stubEnv("ARCA_ENV", "production");
  vi.stubEnv("ARCA_PRODUCTION_BATCH_REVIEW", "true");
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", "");
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  const db = handle.db;
  const gateway = new ArcaGatewayFake();
  const cuit = taxable ? "30712345671" : count === 10 ? "20329642330" : "30000000007";
  const [client] = await db.insert(clients).values({
    cuit, razonSocial: "Synthetic", ptoVta: 2,
    condicionIva: taxable ? "ri" : "monotributista",
  }).onConflictDoNothing().returning();
  const issuer = client ?? (await db.select().from(clients).where(eq(clients.cuit, cuit)))[0]!;
  const input = { clientId: issuer.id, environment: "production" as const, fileName: "offline.xlsx",
    bytes: generateInvoiceTemplate(Array.from({ length: count }, (_, i) => {
      const identified = taxable && i === 0;
      return [randomUUID(), fiscalDate(), identified ? "Identificado" : "Consumidor final", identified ? "Synthetic" : "",
        identified ? "20123456786" : "", "Synthetic", 1, 1, price, price, taxable ? 21 : ""];
    })) };
  const preview = await previewInvoiceImport(db, input);
  expect(preview.errors).toEqual([]);
  const staged = await confirmInvoiceImport(db, { ...input, binding: preview.binding, expectedConditions: preview.expectedConditions }, { gateway: () => gateway });
  expect(staged.approvedCount).toBe(0);
  const batchId = staged.receipt.batchId;
  for (const row of await batchEmissionRows(db, batchId)) {
    await approveInvoice(db, gateway, row.invoiceId!, undefined, undefined, "production", { expected: "ri", lookup: async () => "ri" });
  }
  const summary = summarizeBatch(await batchEmissionRows(db, batchId));
  // An injected configuration for this in-memory fake only. Process and .env stay paused.
  const env = { ARCA_ENV: "production", EMISSIONS_ENABLED: "true", ARCA_PRODUCTION_BATCH_REVIEW: "true",
    ARCA_PRODUCTION_BATCH_BINDING: summary.binding };
  return { db, gateway, env, batchId, summary };
}

it.each([[11, "1"], [1, "100000.01"], [6, "90000"]] as const)("rejects out-of-budget imports (%i x %s)", async (count, price) => {
  await expect(prepare(false, count, price)).rejects.toMatchObject({ status: 422, message: expect.stringContaining("piloto") });
});

it.each([true, false])("pins the original selection through dispatch, interruption and retry, taxable=%s", async taxable => {
  const { db, gateway, env, batchId, summary } = await prepare(taxable, 2, "100000");
  expect(summary.types).toEqual(taxable ? { A: 1, B: 1, C: 0 } : { A: 0, B: 0, C: 2 });
  const id = randomUUID();
  const create = (binding?: string, attempt?: string) =>
    createEmissionRequest(db, id, { batchId }, "production", !!attempt, env, attempt, binding);
  await expect(createEmissionRequest(db, id, { batchId }, "production", false, process.env, undefined, summary.binding)).rejects.toThrow(/deshabilitada/);
  await expect(create()).rejects.toThrow(/resumen/);
  await expect(create("a".repeat(64))).rejects.toThrow(/resumen/);
  const request = await create(summary.binding);
  const issue = gateway.issueInvoice.bind(gateway);
  const send = vi.spyOn(gateway, "issueInvoice").mockImplementation(async (req, before, sent) => {
    assertReviewedPilotRequest(req, env);
    return issue(req, before, sent);
  });
  const deps = { db, gateway, env };
  const run = () => executeEmissionRequest(deps, id, request.attempt);
  const first = request.invoiceIds[0]!;
  await expect(emitReviewedInvoice(deps, first)).rejects.toThrow();
  const change = (value: number) => db.update(invoices).set({ importeTotalCentavos: value }).where(eq(invoices.id, first));
  await change(9999999);
  const schedule = vi.fn();
  await expect(dispatchEmissionRequest(db, id, schedule, "production", env)).rejects.toThrow(/lote/);
  expect(schedule).not.toHaveBeenCalled();
  await expect(run()).rejects.toThrow(/lote/);
  await change(10000000);
  await db.update(emissionRequests).set({ invoiceIds: [first] }).where(eq(emissionRequests.id, id));
  await expect(run()).rejects.toThrow(/selección/);
  await db.update(emissionRequests).set({ invoiceIds: request.invoiceIds }).where(eq(emissionRequests.id, id));
  expect(send).not.toHaveBeenCalled();
  await dispatchEmissionRequest(db, id, schedule, "production", env);
  let step = 0;
  await expect(executeEmissionRequest(deps, id, request.attempt, async (_, operation) => {
    if (++step === 2) throw Error("interrupted");
    const result = await operation();
    expect(result.outcome).toBe("emitted");
    return result;
  })).rejects.toThrow("interrupted");
  await markEmissionAttemptFailed(db, id, request.attempt);
  await expect(create("f".repeat(64), request.attempt)).rejects.toThrow(/resumen/);
  const retry = await create(summary.binding, request.attempt);
  await expect(run()).rejects.toThrow(/obsoleto/);
  for (let i = 0; i < 2; i++) {
    const results = await executeEmissionRequest(deps, id, retry.attempt);
    expect(results.map(r => r.outcome)).toEqual(["emitted", "emitted"]);
  }
  expect(send).toHaveBeenCalledTimes(2);
  expect((await db.select().from(comprobantes)).filter(row => row.emisorCuit === summary.issuerCuit)).toHaveLength(2);
  expect(process.env.EMISSIONS_ENABLED).toBe("false");
});

it("accepts exactly ten invoices and the inclusive batch limit, then fences a change after reservation", async () => {
  const { db, gateway, env, batchId, summary } = await prepare(false, 10, "50000");
  expect(summary.amounts?.total).toBe(50000000);
  const request = await createEmissionRequest(db, randomUUID(), { batchId }, "production", false, env, undefined, summary.binding);
  expect(request.invoiceIds).toHaveLength(10);
  const sent = vi.fn();
  const provider = vi.spyOn(gateway, "issueInvoice").mockImplementation(async (_, before) => {
    await before?.();
    sent();
    throw Error("must not send");
  });
  const beforeArca = async () => {
    await db.update(invoices).set({ importeTotalCentavos: 5000001 }).where(eq(invoices.id, request.invoiceIds[9]!));
  };
  await expect(executeEmissionRequest({ db, gateway, env, beforeArca }, request.id, request.attempt)).rejects.toThrow(/lote/);
  expect(provider).toHaveBeenCalledOnce();
  expect(sent).not.toHaveBeenCalled();
});
