import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { asc, eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { clients, comprobantes, emissionRequests } from "@/lib/db/schema";
import { createEmissionRequest, executeEmissionRequest, getEmissionRequest, markEmissionAttemptFailed } from "@/lib/emission/request-emission";
import { recoverSeriesClaim } from "@/lib/emission/comprobante-emission-service";
import { seriesKey } from "@/lib/emission/series-claim";
import { createTestDb } from "@/test-support/test-db";
import { updateOverrides } from "@/app/(app)/invoice-import/preview-state";
import { confirmInvoiceImport, previewInvoiceImport, type InvoiceImportInput } from "./service";
import { generateInvoiceTemplate } from "./template";

it("resumes a partially completed 500-invoice Excel batch without issuing duplicates", async () => {
  const size = 500;
  const completedBeforeStop = 250;
  const handle = await createTestDb();
  try {
    const { db } = handle;
    const now = () => new Date("2026-11-03T15:00:00Z");
    const gateway = new ArcaGatewayFake(undefined, now);
    const issue = vi.spyOn(gateway, "issueInvoice");
    const env = { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "true" };
    const deps = { db, gateway, now, env };
    const [client] = await db.insert(clients)
      .values({ cuit: "20123456786", razonSocial: "Synthetic batch issuer", condicionIva: "exento", ptoVta: 1 })
      .returning();
    const rows = Array.from({ length: size }, (_, index) =>
      [`large-batch-${index + 1}`, "2026-11-03", "Consumidor final", "", "", "Synthetic item", 1, 1, "100", "100", ""]);
    const input: InvoiceImportInput = {
      clientId: client!.id, bytes: generateInvoiceTemplate(rows), fileName: "synthetic-large-batch.xlsx", environment: "homologacion",
    };
    const started = performance.now();
    const initial = await previewInvoiceImport(db, input);
    const first = initial.originalDrafts?.[0];
    if (!first) throw new Error("Expected an editable first row");
    const quantity = updateOverrides(initial.overrides, first, "quantity", "2");
    const overrides = updateOverrides(quantity, first, "unitPrice", "1000");
    const corrected = { ...input, overrides };
    const preview = await previewInvoiceImport(db, corrected);
    const previewed = performance.now();
    expect(preview.errors).toEqual([]);
    expect(preview.rows).toHaveLength(size);
    expect(preview.rows[0]).toMatchObject({ quantity: "2", unitPriceCentavos: 100_000, totalCentavos: 200_000 });
    expect(preview.rows.reduce((sum, row) => sum + row.totalCentavos, 0)).toBe(5_190_000);
    const imported = await confirmInvoiceImport(db, { ...corrected, binding: preview.binding }, { gateway: () => gateway, clock: now });
    const approved = performance.now();
    expect(imported.approvedCount).toBe(size);
    expect(issue).not.toHaveBeenCalled();
    expect(await db.select().from(emissionRequests)).toEqual([]);

    const selection = { batchId: imported.receipt.batchId };
    const request = await createEmissionRequest(db, randomUUID(), selection, "homologacion", false, env);
    expect(request.invoiceIds).toHaveLength(size);
    const processing = performance.now();
    let checkpoints = 0;
    await expect(executeEmissionRequest(deps, request.id, request.attempt, async (_invoiceId, operation) => {
      if (checkpoints++ === completedBeforeStop) throw new Error("Synthetic interruption between invoices");
      return operation();
    })).rejects.toThrow("Synthetic interruption between invoices");
    const interrupted = performance.now();
    const saved = await getEmissionRequest(db, request.id);
    expect(saved?.items.filter(item => item.state === "completed")).toHaveLength(completedBeforeStop);
    expect(saved?.items.filter(item => item.state === "queued")).toHaveLength(size - completedBeforeStop);
    expect(issue).toHaveBeenCalledTimes(completedBeforeStop);

    await markEmissionAttemptFailed(db, request.id, request.attempt);
    const retry = await createEmissionRequest(db, request.id, selection, "homologacion", true, env, request.attempt);
    expect(retry.attempt).not.toBe(request.attempt);
    expect(retry.invoiceIds).toEqual(request.invoiceIds);
    await expect(executeEmissionRequest(deps, request.id, request.attempt)).rejects.toThrow("Intento de emisión obsoleto.");
    const outcomes = await executeEmissionRequest(deps, request.id, retry.attempt);
    const resumed = performance.now();
    expect(outcomes).toHaveLength(size);
    expect(outcomes.every(outcome => outcome.outcome === "emitted")).toBe(true);
    await executeEmissionRequest(deps, request.id, retry.attempt);
    expect(issue).toHaveBeenCalledTimes(size);
    expect(issue.mock.calls.filter(([request]) => request.importeTotal === 200_000)).toHaveLength(1);
    const fiscalRows = await db.select({ number: comprobantes.cbteNro, state: comprobantes.estado }).from(comprobantes);
    expect(fiscalRows).toHaveLength(size);
    expect(fiscalRows.every(row => row.state === "aprobado")).toBe(true);
    expect(new Set(fiscalRows.map(row => row.number)).size).toBe(size);
    console.info("Synthetic large batch timings (ms)", {
      preview: Math.round(previewed - started), approval: Math.round(approved - previewed),
      request: Math.round(processing - approved), beforeInterruption: Math.round(interrupted - processing),
      resume: Math.round(resumed - interrupted),
    });
  } finally {
    await handle.close();
  }
}, 120_000);

it("keeps completed Excel rows when the network drops before the next number lookup", async () => {
  const handle = await createTestDb();
  try {
    const { db } = handle;
    const now = () => new Date("2026-11-03T15:00:00Z");
    const gateway = new ArcaGatewayFake(undefined, now);
    const head = gateway.ultimoAutorizado.bind(gateway);
    const issue = vi.spyOn(gateway, "issueInvoice");
    let offline = true;
    vi.spyOn(gateway, "ultimoAutorizado").mockImplementation(async (...args) => {
      if (offline && issue.mock.calls.length >= 2) throw new Error("Synthetic connection lost");
      return head(...args);
    });
    const [client] = await db.insert(clients).values({
      cuit: "20123456786", razonSocial: "Synthetic offline issuer", condicionIva: "exento", ptoVta: 1,
    }).returning();
    const rows = Array.from({ length: 6 }, (_, i) =>
      ["offline-" + i, "2026-11-03", "Consumidor final", "", "", "Synthetic item", 1, 1, "100", "100", ""]);
    const input: InvoiceImportInput = {
      clientId: client!.id, bytes: generateInvoiceTemplate(rows), fileName: "offline.xlsx", environment: "homologacion",
    };
    const preview = await previewInvoiceImport(db, input);
    const imported = await confirmInvoiceImport(db, { ...input, binding: preview.binding }, { gateway: () => gateway, clock: now });
    const selection = { batchId: imported.receipt.batchId };
    // Only the isolated in-memory provider receives this simulated configuration.
    const env = { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "true" };
    const deps = { db, gateway, now, env };
    const original = await createEmissionRequest(db, randomUUID(), selection, "homologacion", false, env);
    const first = await executeEmissionRequest(deps, original.id, original.attempt);
    expect(first.map(item => item.outcome)).toEqual(["emitted", "emitted", ...Array(4).fill("failed_transient")]);
    expect(await getEmissionRequest(db, original.id)).toMatchObject({ retryState: "retry" });
    expect(await db.select().from(comprobantes)).toHaveLength(2);
    offline = false;
    const paused = { ...env, EMISSIONS_ENABLED: "false" };
    await expect(createEmissionRequest(db, original.id, selection, "homologacion", true, paused, original.attempt))
      .rejects.toMatchObject({ code: "EMISSIONS_DISABLED" });
    expect(issue).toHaveBeenCalledTimes(2);
    const retry = await createEmissionRequest(db, original.id, selection, "homologacion", true, env, original.attempt);
    expect(retry.invoiceIds).toEqual(original.invoiceIds);
    const results = await executeEmissionRequest(deps, retry.id, retry.attempt);
    expect(results.every(result => result.outcome === "emitted")).toBe(true);
    await executeEmissionRequest(deps, retry.id, retry.attempt);
    expect(issue.mock.calls.map(([req]) => req.cbteNro)).toEqual([1, 2, 3, 4, 5, 6]);
  } finally {
    await handle.close();
  }
}, 30_000);

it("reconciles an authorization with a lost response before sending the rest of the Excel batch", async () => {
  const handle = await createTestDb();
  try {
    const { db } = handle;
    let time = Date.parse("2026-11-03T15:00:00Z");
    const now = () => new Date(time);
    const gateway = new ArcaGatewayFake(undefined, now);
    const env = { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "true" };
    const deps = { db, gateway, now, env, uncertainGraceMs: 75_000 };
    const send = gateway.issueInvoice.bind(gateway);
    const consult = gateway.consultInvoice.bind(gateway);
    const providerCae = new Map<number, string>();
    const calls: string[] = [];
    const issue = vi.spyOn(gateway, "issueInvoice").mockImplementation(async (request, beforeDispatch, onDispatched) => {
      calls.push(`issue:${request.cbteNro}`);
      const result = await send(request, beforeDispatch, onDispatched);
      if (result.cae) providerCae.set(request.cbteNro, result.cae);
      if (request.cbteNro === 2) throw new Error("Synthetic response lost after authorization");
      return result;
    });
    let consultationAvailable = false;
    vi.spyOn(gateway, "consultInvoice").mockImplementation(async request => {
      calls.push(`consult:${request.cbteNro}`);
      if (!consultationAvailable) throw new Error("Synthetic consultation unavailable");
      return consult(request);
    });

    const [client] = await db.insert(clients)
      .values({ cuit: "20123456786", razonSocial: "Synthetic recovery issuer", condicionIva: "exento", ptoVta: 1 })
      .returning();
    const rows = Array.from({ length: 6 }, (_, index) =>
      [`lost-response-${index + 1}`, "2026-11-03", "Consumidor final", "", "", "Synthetic item", 1, 1, "100", "100", ""]);
    const input: InvoiceImportInput = {
      clientId: client!.id, bytes: generateInvoiceTemplate(rows), fileName: "synthetic-lost-response.xlsx", environment: "homologacion",
    };
    const preview = await previewInvoiceImport(db, input);
    expect(preview.errors).toEqual([]);
    const imported = await confirmInvoiceImport(db, { ...input, binding: preview.binding }, { gateway: () => gateway, clock: now });
    const selection = { batchId: imported.receipt.batchId };
    const request = await createEmissionRequest(db, randomUUID(), selection, "homologacion", false, env);
    const retry = (attempt: string) => createEmissionRequest(db, request.id, selection, "homologacion", true, env, attempt);

    const first = await executeEmissionRequest(deps, request.id, request.attempt);
    expect(first.map(row => row.outcome)).toEqual(["emitted", ...Array(5).fill("failed_transient")]);
    expect(calls).toEqual(["issue:1", "issue:2"]);
    const [uncertain] = await db.select().from(comprobantes).where(eq(comprobantes.cbteNro, 2));
    expect(uncertain).toMatchObject({ estado: "incierto", cae: null });
    expect(providerCae.get(2)).toEqual(expect.any(String));

    const recovery = { key: seriesKey("homologacion", uncertain!.emisorCuit, uncertain!.ptoVta, uncertain!.cbteTipo), environment: "homologacion" as const, emisorCuit: uncertain!.emisorCuit, ptoVta: uncertain!.ptoVta, cbteTipo: uncertain!.cbteTipo };
    await expect(retry(request.attempt)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("conciliación") });
    await expect(recoverSeriesClaim(deps, recovery)).rejects.toThrow();
    expect(calls).toEqual(["issue:1", "issue:2"]);

    time += 76_000;
    await expect(recoverSeriesClaim(deps, recovery)).rejects.toThrow();
    await expect(retry(request.attempt)).rejects.toMatchObject({ status: 409 });
    expect(calls.slice(2).length).toBeGreaterThan(0);
    expect(new Set(calls.slice(2))).toEqual(new Set(["consult:2"]));
    expect(issue).toHaveBeenCalledTimes(2);
    const [stillUncertain] = await db.select().from(comprobantes).where(eq(comprobantes.id, uncertain!.id));
    expect(stillUncertain).toMatchObject({ estado: "incierto", cae: null });

    consultationAvailable = true;
    // Start a later invocation after the grace period of the failed reconciliation.
    time += 76_000;
    await recoverSeriesClaim(deps, recovery);
    const recovered = await retry(request.attempt);
    const beforeRecovery = calls.length;
    const outcomes = await executeEmissionRequest(deps, request.id, recovered.attempt);
    expect(outcomes.map(row => row.outcome)).toEqual(["emitted", "already_emitted", ...Array(4).fill("emitted")]);
    expect(calls.slice(beforeRecovery)).toEqual(["issue:3", "issue:4", "issue:5", "issue:6"]);
    await executeEmissionRequest(deps, request.id, recovered.attempt);
    expect(issue).toHaveBeenCalledTimes(rows.length);
    const fiscal = await db.select().from(comprobantes).orderBy(asc(comprobantes.cbteNro));
    expect(fiscal.map(row => [row.cbteNro, row.estado])).toEqual(rows.map((_, i) => [i + 1, "aprobado"]));
    expect(fiscal[1]).toMatchObject({ id: uncertain!.id, cae: providerCae.get(2) });
  } finally {
    await handle.close();
  }
}, 30_000);
