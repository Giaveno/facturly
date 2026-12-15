import { eq } from "drizzle-orm";
import { ArcaBusinessError } from "@/adapters/arca/errors";
import { recoverBatch } from "@/lib/emission/recover-batch";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { fiscalDate } from "@/domain/fiscal-date";
import { validateComprobante } from "@/domain/comprobantes";
import { clients, comprobantes, emissionRequestItems, emissionRequests, emissionSeriesClaims, invoices } from "@/lib/db/schema";
import { batchEmissionRows, summarizeBatch } from "@/lib/emission/batch-summary";
import { comprobanteToFecaReq } from "@/lib/emission/comprobante-emission-service";
import { createEmissionRequest, getEmissionRequest } from "@/lib/emission/request-emission";
import { reviewEmissionInput } from "@/lib/emission/review-emission-service";
import { createTestDb } from "@/test-support/test-db";
import { previewInvoiceImport, confirmInvoiceImport } from "./service";
import { simulateExcelBatch } from "./simulation";
import { parseInvoiceWorkbook } from "./parser";
import { generateInvoiceTemplate } from "./template";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: async () => ({ fingerprint: "fixture" }) }));
vi.mock("@/lib/padron/lookup", () => ({ createPadronLookup: () => lookup }));

const env = { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "false" } as const;
const date = fiscalDate();
const recipients = ["20123456786", "30710145764", "30717336905", ""];
function workbook(size: number, taxable: boolean) {
  const prices = ["121", "110.50", "127", "121"];
  return generateInvoiceTemplate(Array.from({ length: size }, (_, index) => {
    const pos = index % 4;
    const cuit = recipients[pos]!;
    const price = taxable ? prices[pos]! : "100";
    const service = pos === 1;
    return ["sim-" + index, date, cuit ? "Identificado" : "Consumidor final", cuit ? "Synthetic" : "", cuit,
      "Synthetic sale", service ? 2 : 1, 1, price, price, taxable ? [21, 10.5, 27, 21][pos]! : "",
      ...(service ? [date, date, date] : [])];
  }));
}

it("separates unknown CUITs, registered rows and exclusions before totaling, and blocks invalid points of sale", () => {
  const issuer = { cuit: "30712345671", condicionIva: "ri", ptoVta: 1 } as const;
  const parsed = parseInvoiceWorkbook({ bytes: workbook(4, true), issuerCondition: "ri",
    selection: { version: 1, excludedRows: [5] } });
  expect(parsed.errors).toEqual([]);
  const rows = parsed.rows.map(row => ({ ...row, disposition: row.row === 3 ? "matched" as const : "new" as const }));
  const summary = simulateExcelBatch(issuer, "production", rows, {});
  expect(summary).toMatchObject({ registered: 1, review: { count: 1, total: 11050 },
    ready: { count: 1, net: 10000, iva: 2100, total: 12100 }, problems: [] });
  expect(simulateExcelBatch({ ...issuer, ptoVta: 0 }, "production", rows, {}))
    .toMatchObject({ ready: { count: 0 }, problems: [{ row: 6 }] });
  expect(simulateExcelBatch(issuer, "production", [{ ...rows[0]!, disposition: "conflict" }], {})).toBeNull();
});

it("previews production data with a fake registry without broadening the single-invoice pilot", async () => {
  expect(readEmissionsEnabled()).toBe(false);
  const handle = await createTestDb();
  try {
    const { db } = handle;
    const [issuer] = await db.insert(clients).values({
      cuit: "30712345671", razonSocial: "Synthetic preview", condicionIva: "ri", ptoVta: 3,
    }).returning();
    const input = { clientId: issuer!.id, bytes: workbook(4, true), fileName: "synthetic.xlsx", environment: "production" as const };
    lookup.mockImplementation(async (cuit: string) => {
      if (cuit === recipients[1]) throw new Error("offline");
      return { reason: "explicit_tax", condition: cuit === recipients[0] ? "ri" : "exento" };
    });
    const preview = await previewInvoiceImport(db, input);
    expect(preview.simulation).toMatchObject({
      groups: { A: { count: 1 }, B: { count: 2 }, C: { count: 0 } },
      ready: { count: 3, total: 36900 }, review: { count: 1, total: 11050 },
    });
    const gateway = vi.fn(() => new ArcaGatewayFake());
    await expect(confirmInvoiceImport(db, {
      ...input, binding: preview.binding, expectedConditions: preview.expectedConditions,
    }, { gateway })).rejects.toMatchObject({ status: 422 });
    expect(gateway).not.toHaveBeenCalled();
    expect(await db.select().from(invoices)).toEqual([]);
    expect(await db.select().from(emissionRequests)).toEqual([]);
  } finally {
    await handle.close();
  }
});

it("rehearses two Excel batches with 500 A/B/C documents entirely in memory while dispatch stays disabled", async () => {
  expect(readEmissionsEnabled()).toBe(false);
  const handle = await createTestDb();
  const { db } = handle;
  const gateway = new ArcaGatewayFake();
  const simulated = vi.spyOn(gateway, "issueInvoice");
  lookup.mockImplementation(async (cuit: string) => ({
    reason: "explicit_tax", condition: await gateway.getIvaCondition("", cuit),
  }));
  try {
    const sequence = new Map<number, number>();
    let totalCents = 0;
    for (const taxable of [true, false]) {
      const size = taxable ? 400 : 100;
      const [issuer] = await db.insert(clients).values({
        cuit: taxable ? "30712345671" : "20329642330", razonSocial: "Synthetic " + size,
        condicionIva: taxable ? "ri" : "monotributista", ptoVta: 3,
      }).returning();
      const input = { clientId: issuer!.id, bytes: workbook(size, taxable), fileName: "simulation.xlsx", environment: env.ARCA_ENV };
      const preview = await previewInvoiceImport(db, input);
      expect(preview.errors).toEqual([]);
      expect(preview.dateIssues).toEqual([]);
      const totals = taxable
        ? { count: 400, net: 4000000, iva: 795000, total: 4795000 }
        : { count: 100, net: 1000000, iva: 0, total: 1000000 };
      expect(preview.simulation).toMatchObject({ ready: totals, problems: [], review: { count: 0 } });
      const { groups } = preview.simulation!;
      expect([groups.A.count, groups.B.count, groups.C.count]).toEqual(taxable ? [200, 200, 0] : [0, 0, 100]);
      const confirmation = { ...input, binding: preview.binding, expectedConditions: preview.expectedConditions };
      const imported = await confirmInvoiceImport(db, confirmation, { gateway: () => gateway });
      expect(imported.approvedCount).toBe(size);
      const { batchId } = imported.receipt;
      const rows = await batchEmissionRows(db, batchId);
      const summary = summarizeBatch(rows);
      expect(summary.amounts).toEqual({ net: totals.net, tax: totals.iva, total: totals.total });
      expect(summary.types).toEqual({ A: groups.A.count, B: groups.B.count, C: groups.C.count });
      await expect(createEmissionRequest(db, randomUUID(), { batchId }, env.ARCA_ENV, false, env, undefined, summary.binding))
        .rejects.toMatchObject({ code: "EMISSIONS_DISABLED" });
      expect(simulated).toHaveBeenCalledTimes(taxable ? 0 : 400);

      // This loop can only reach the concrete memory fake. It never starts the live worker.
      for (const row of rows) {
        const data = await reviewEmissionInput({ db, gateway, env }, row.invoiceId!);
        const draft = validateComprobante({ ...data, ambiente: env.ARCA_ENV, estado: "borrador" });
        const cbteNro = (sequence.get(draft.cbteTipo) ?? 0) + 1;
        const request = comprobanteToFecaReq({ ...draft, cbteNro, serviceFrom: draft.serviceFrom ?? null,
          serviceTo: draft.serviceTo ?? null, paymentDue: draft.paymentDue ?? null });
        expect(request.cbteTipo).toBe(taxable ? ([1, 6].includes(request.condicionIvaReceptorId) ? 1 : 6) : 11);
        expect(request.importeTotal).toBe(request.importeNeto + request.importeIva);
        expect(request.importeTotal).toBe(row.total);
        if (request.concepto === 2) expect(request).toMatchObject({ serviceFrom: date, serviceTo: date, paymentDue: date });
        totalCents += request.importeTotal;
        const result = await gateway.issueInvoice(request);
        expect(await gateway.consultInvoice(request)).toEqual(result);
        sequence.set(request.cbteTipo, cbteNro);
      }
      const repeated = await confirmInvoiceImport(db, { ...confirmation, fileName: "copy.xlsx" }, { gateway: () => gateway });
      expect(repeated).toMatchObject({ repeated: true, approvedCount: 0 });
    }
    expect(Object.fromEntries(sequence)).toEqual({ 1: 200, 6: 200, 11: 100 });
    expect(simulated).toHaveBeenCalledTimes(500);
    expect(new Set(simulated.mock.calls.map(([req]) => [req.cuit, req.ptoVta, req.cbteTipo, req.cbteNro].join("-"))).size).toBe(500);
    expect(await db.select({ id: invoices.id }).from(invoices)).toHaveLength(500);
    expect(await db.select().from(comprobantes)).toEqual([]);
    expect(await db.select().from(emissionSeriesClaims)).toEqual([]);
    expect(await db.select().from(emissionRequests)).toEqual([]);
    expect(readEmissionsEnabled()).toBe(false);
    expect(totalCents).toBe(5795000);
    console.info("Simulación local sin emisión", {
      ventas: simulated.mock.calls.length, A: sequence.get(1), B: sequence.get(6), C: sequence.get(11),
      pesos: totalCents / 100,
    });
  } finally {
    await handle.close();
  }
}, 120_000);

it("reconciles lost A/B responses independently and resumes only unsent sales after partial rejection", async () => {
  expect(readEmissionsEnabled()).toBe(false);
  const handle = await createTestDb();
  const { db } = handle;
  const gateway = new ArcaGatewayFake();
  const authorize = gateway.issueInvoice.bind(gateway);
  const originalConsult = gateway.consultInvoice.bind(gateway);
  const issue = vi.spyOn(gateway, "issueInvoice");
  const head = vi.spyOn(gateway, "ultimoAutorizado");
  const consult = vi.spyOn(gateway, "consultInvoice");
  lookup.mockImplementation(async (cuit: string) => ({
    reason: "explicit_tax", condition: await gateway.getIvaCondition("", cuit),
  }));
  try {
    const [issuer] = await db.insert(clients).values({
      cuit: "30712345671", razonSocial: "Synthetic outage", condicionIva: "ri", ptoVta: 3,
    }).returning();
    const file = { clientId: issuer!.id, bytes: workbook(500, true), fileName: "mixed.xlsx", environment: env.ARCA_ENV };
    const preview = await previewInvoiceImport(db, file);
    expect(preview.simulation?.groups).toMatchObject({ A: { count: 250 }, B: { count: 250 } });
    const { receipt: { batchId } } = await confirmInvoiceImport(db,
      { ...file, binding: preview.binding, expectedConditions: preview.expectedConditions }, { gateway: () => gateway });
    const rows = await batchEmissionRows(db, batchId);
    const seriesA = rows.filter(row => row.type === 1);
    const seriesB = rows.filter(row => row.type === 6);
    const ids = seriesA.flatMap((a, i) => [a.invoiceId!, seriesB[i]!.invoiceId!]);
    expect(new Set(ids).size).toBe(500);
    expect(issue).not.toHaveBeenCalled();

    // Model the interrupted worker's durable checkpoints in PGlite. The normal
    // dispatch path is disabled throughout, including the separate retry below.
    const requestId = randomUUID();
    const attempt = randomUUID();
    const selection = { batchId, requestId, attempt, environment: env.ARCA_ENV };
    const sent = new Set<string>();
    const loseReply = new Map([[ids[248]!, 1], [ids[249]!, 6]]);
    const lost = new Map<string, string>();
    const rejected = new Set([ids[4]!, ids[5]!]);
    const fiscal: (typeof comprobantes.$inferInsert)[] = [];
    const items: (typeof emissionRequestItems.$inferInsert)[] = [];
    async function prepare(invoiceId: string) {
      const data = await reviewEmissionInput({ db, gateway, env }, invoiceId);
      const draft = validateComprobante({ ...data, ambiente: env.ARCA_ENV, estado: "borrador" });
      const cbteNro = 1 + await gateway.ultimoAutorizado(draft.emisorCuit, draft.ptoVta, draft.cbteTipo);
      const reservation = {
        ...draft, empresaId: data.empresaId, idempotencyKey: data.idempotencyKey, cbteNro,
        serviceFrom: draft.serviceFrom ?? null, serviceTo: draft.serviceTo ?? null, paymentDue: draft.paymentDue ?? null,
      };
      return { reservation, request: comprobanteToFecaReq(reservation) };
    }
    const send = async (id: string, request: ReturnType<typeof comprobanteToFecaReq>) => {
      expect(sent.has(id)).toBe(false);
      sent.add(id);
      if (loseReply.has(id)) {
        expect(request.cbteTipo).toBe(loseReply.get(id));
        issue.mockImplementationOnce(async req => {
          await authorize(req);
          throw new Error("connection dropped after authorization");
        });
      }
      return gateway.issueInvoice(request);
    };

    for (const [index, invoiceId] of ids.entries()) {
      const item = { requestId, invoiceId };
      if (index >= 250) {
        if (index < 252) {
          head.mockRejectedValueOnce(new Error("offline before reservation"));
          await expect(prepare(invoiceId)).rejects.toThrow("offline before reservation");
          items.push({ ...item, state: "completed", result: { invoiceId, outcome: "failed_transient" } });
        } else items.push({ ...item, state: "queued" });
        continue;
      }
      const { reservation, request } = await prepare(invoiceId);
      if (rejected.has(invoiceId)) {
        issue.mockRejectedValueOnce(new ArcaBusinessError("Synthetic rejection", { code: "10013" }));
        await expect(send(invoiceId, request)).rejects.toBeInstanceOf(ArcaBusinessError);
        fiscal.push({ ...reservation, estado: "rechazado", resultado: "R", errores: "Synthetic rejection" });
        // A was checkpointed. B was rejected before the worker could save its item result.
        items.push(request.cbteTipo === 1
          ? { ...item, state: "completed", result: { invoiceId, outcome: "failed_permanent" } }
          : { ...item, state: "processing" });
        continue;
      }
      if (loseReply.has(invoiceId)) {
        // Read the fake ledger independently of the connection that lost its reply.
        expect(request.cbteNro).toBe(124);
        await expect(send(invoiceId, request)).rejects.toThrow("connection dropped after authorization");
        const recorded = await originalConsult(request);
        expect(recorded?.cae).toBeTruthy();
        lost.set(reservation.idempotencyKey, recorded!.cae!);
        fiscal.push({ ...reservation, estado: "incierto" });
        items.push({ ...item, state: "completed", result: { invoiceId, outcome: "failed_transient" } });
      } else {
        const accepted = await send(invoiceId, request);
        fiscal.push({ ...reservation, estado: "aprobado", resultado: "A", cae: accepted.cae, caeVto: accepted.caeFchVto });
        items.push({ ...item, state: "completed", result: { invoiceId, outcome: "emitted" } });
      }
    }
    await db.insert(emissionRequests).values({
      id: requestId, scope: "batch:" + batchId, invoiceIds: ids, confirmedEnvironment: env.ARCA_ENV, attempt, dispatchedAt: new Date(),
    });
    await db.insert(emissionRequestItems).values(items);
    await db.insert(comprobantes).values(fiscal);
    const state = async () => (await getEmissionRequest(db, requestId))!;
    let time = Date.now() + 900_000;
    const deps = { db, env, gateway: () => gateway, now: () => new Date(time) };
    consult.mockImplementation(async req => {
      if (req.cbteTipo === 6) throw new Error("B consultation unavailable");
      return originalConsult(req);
    });
    expect(await recoverBatch(deps, selection)).toEqual({ recovered: 1, rejected: 1, pending: 250, unresolved: 1 });
    const partial = await state();
    expect(partial.retryState).toBe("reconcile");
    expect(partial.outcomes.filter(o => o.outcome === "failed_permanent").map(o => o.invoiceId)).toEqual([...rejected]);
    expect(consult.mock.calls.map(([r]) => [r.cbteTipo, r.cbteNro]).sort()).toEqual([[1, 124], [6, 124]]);
    await expect(recoverBatch(deps, selection)).rejects.toMatchObject({ status: 409 });
    expect(issue).toHaveBeenCalledTimes(250);

    consult.mockImplementation(originalConsult);
    time += 900_000;
    expect(await recoverBatch(deps, { ...selection, attempt: partial.attempt }))
      .toEqual({ recovered: 1, rejected: 0, pending: 250, unresolved: 0 });
    expect(consult).toHaveBeenCalledTimes(3);
    expect(consult.mock.lastCall?.[0]).toMatchObject({ cbteTipo: 6, cbteNro: 124 });
    const recovered = await state();
    expect(recovered.retryState).toBe("retry");
    expect(recovered.invoiceIds).toEqual(ids);
    expect(recovered.outcomes.filter(o => o.outcome === "already_emitted")).toHaveLength(2);
    const approved = await db.select().from(comprobantes).where(eq(comprobantes.estado, "aprobado"));
    expect(approved).toHaveLength(248);
    expect(lost.size).toBe(2);
    for (const [key, cae] of lost) expect(approved.find(row => row.idempotencyKey === key)?.cae).toBe(cae);
    await expect(createEmissionRequest(db, requestId, { batchId }, env.ARCA_ENV, true, env, recovered.attempt))
      .rejects.toMatchObject({ code: "EMISSIONS_DISABLED" });
    expect(issue).toHaveBeenCalledTimes(250);

    // Rehearse the next selection only in the memory provider. The DB stays paused.
    const pending = recovered.items.filter(item => item.state === "queued" && !item.result);
    expect(new Set(pending.map(item => item.invoiceId))).toEqual(new Set(ids.slice(250)));
    for (const { invoiceId } of pending) {
      const { request } = await prepare(invoiceId);
      await send(invoiceId, request);
    }
    expect(issue).toHaveBeenCalledTimes(500);
    expect(sent.size).toBe(500);
    const attempted = [...sent];
    for (const type of [1, 6]) {
      const numbers = issue.mock.calls.flatMap(([req], index) =>
        req.cbteTipo === type && !rejected.has(attempted[index]!) ? [req.cbteNro] : []);
      expect(numbers).toEqual(Array.from({ length: 249 }, (_, index) => index + 1));
      expect(await gateway.ultimoAutorizado(issuer!.cuit, issuer!.ptoVta, type)).toBe(249);
    }
    console.info("Lote mixto simulado", {
      ventas: sent.size, rechazadas: rejected.size, recuperadasPorConsulta: lost.size, pendientesReanudadas: pending.length,
    });
    expect((await state()).items).toEqual(recovered.items);
    expect(readEmissionsEnabled()).toBe(false);
  } finally {
    await handle.close();
  }
}, 120_000);
