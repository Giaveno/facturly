import { emissionDiagnostic } from "@/domain/emission-diagnostic";
import { fiscalDate } from "@/domain/fiscal-date";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ArcaBusinessError } from "@/adapters/arca/errors";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import type { ArcaGateway } from "@/ports/arca-gateway";
import type { Db } from "@/lib/db/types";
import { createTestDb } from "@/test-support/test-db";
import { clients, comprobantes, emissionSeriesClaims, batches, photos, ocrRows, invoices, issuedInvoices } from "@/lib/db/schema";
import {
  emitComprobante,
  recoverSeriesClaim,
  verifyComprobante,
  EMISSION_UNCERTAIN_REASON,
  IDEMPOTENCY_CONFLICT_REASON,
  RECONCILIATION_NOT_FOUND_REASON,
  RECONCILIATION_UNCERTAIN_REASON,
  uncertainGraceMs,
  SERIES_BLOCKED_MESSAGE,
} from "./comprobante-emission-service";
import { acquireSeriesClaim, finishSeriesClaim, seriesKey } from "./series-claim";
import { recoverCanonicalSeries } from "./review-emission-service";

describe("comprobante emission service", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  const now = () => new Date("2026-10-29T12:00:00Z");

  beforeAll(async () => { handle = await createTestDb(); });
  it("checks the kill switch before any database access or gateway call, including default env", async () => {
    const db = new Proxy({} as Db, { get() { throw new Error("database touched"); } });
    const gateway = new Proxy({} as ArcaGateway, { get() { throw new Error("gateway touched"); } });
    vi.stubEnv("EMISSIONS_ENABLED", "false");
    try {
      for (const env of [undefined, { EMISSIONS_ENABLED: "false", ARCA_ENV: "homologacion" }]) {
        await expect(emitComprobante({ db, gateway, env }, {} as never)).rejects.toMatchObject({ code: "EMISSIONS_DISABLED" });
      }
    } finally { vi.unstubAllEnvs(); }
  });
  afterAll(async () => { await handle.close(); });
  beforeEach(async () => {
    await handle.db.delete(comprobantes);
    await handle.db.delete(emissionSeriesClaims);
    await handle.db.delete(issuedInvoices);
    await handle.db.delete(invoices);
    await handle.db.delete(ocrRows);
    await handle.db.delete(photos);
    await handle.db.delete(batches);
    await handle.db.delete(clients);
  });

  it("uses three WSFE call budgets by default and accepts a safe grace override", () => {
    expect(uncertainGraceMs("homologacion", {})).toBe(75_000);
    expect(uncertainGraceMs("production", {})).toBe(600_000);
    expect(uncertainGraceMs("homologacion", { ARCA_UNCERTAIN_GRACE_MS: "1234" })).toBe(1234);
  });

  it("rejects a recovery key that does not match its series input before database access", async () => {
    const forbiddenDb = new Proxy({} as Db, { get() { throw new Error("database access"); } });
    await expect(recoverSeriesClaim({ db: forbiddenDb, gateway: {} as ArcaGateway }, {
      key: seriesKey("homologacion", "20123456786", 1, 11),
      environment: "homologacion",
      emisorCuit: "20123456786",
      ptoVta: 1,
      cbteTipo: 1,
    })).rejects.toThrow("no coincide");
  });

  it("does not clear a newer uncertain claim generation during reconciliation", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    const timedOut = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (_req: unknown, _before: unknown, sent?: () => void) => { sent?.(); throw new Error("network timeout"); },
    };
    await emitComprobante({ db: handle.db, gateway: timedOut, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now, uncertainGraceMs: 0 }, input(empresa, "generation-a"));
    const key = seriesKey("homologacion", "20123456786", 1, 1);
    const recovering = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: async () => {
        await handle.db.update(emissionSeriesClaims).set({ leaseExpiresAtMs: 2_000, uncertainSinceMs: 2_000 }).where(eq(emissionSeriesClaims.seriesKey, key));
        return { cbteNro: 1, cae: "70000000000001", caeFchVto: "2026-11-08" };
      },
      issueInvoice: async () => { throw new Error("must not issue"); },
    };
    await expect(emitComprobante({ db: handle.db, gateway: recovering, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now, uncertainGraceMs: 0 }, input(empresa, "generation-b"))).rejects.toThrow(SERIES_BLOCKED_MESSAGE);
  });

  async function company(cuit = "20123456786") {
    const [row] = await handle.db.insert(clients).values({ cuit, razonSocial: "Empresa", ptoVta: 1, condicionIva: "ri" }).returning();
    return row!.id;
  }

  it.each(["login WSAA: certificado inválido", "armado del pedido: fecha inválida"])("keeps a pre-dispatch failure local: %s", async (cause) => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    const gateway = { getIvaCondition: base.getIvaCondition.bind(base), ultimoAutorizado: base.ultimoAutorizado.bind(base), issueInvoice: async () => { throw new Error(cause); } };
    const failed = await emitComprobante({ db: handle.db, gateway, now, env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" } }, input(empresa));
    expect(failed).toMatchObject({ estado: "rechazado", resultado: "L", errores: expect.any(String) });
    expect(emissionDiagnostic(failed.errores)).toEqual({ phase: "preparation", cause: `Fallo local antes de enviar a ARCA: ${cause}` });
    expect((await handle.db.select().from(emissionSeriesClaims))[0]).toMatchObject({ owner: null, uncertain: false });
    const next = await emitComprobante({ db: handle.db, gateway: base, now, env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" } }, input(empresa));
    expect(next).toMatchObject({ estado: "aprobado", cbteNro: 1 });
  });

  it.each([true, false])("verifies only the requested reservation and never emits (exists=%s)", async (exists) => {
    const empresa = await company();
    const target = await insertDraft(empresa, "verify-target", { estado: "incierto", cbteNro: 1 });
    await insertDraft(empresa, "verify-other", { estado: "incierto", cbteNro: 2 });
    const base = new ArcaGatewayFake(undefined, now);
    if (exists) await base.issueInvoice({ ...input(empresa), cuit: "20123456786", cbteNro: 1, receptorDocTipo: 99, receptorDocNro: 0, condicionIvaReceptorId: 5, receptorRazonSocial: "", fechaEmision: "2026-10-29", fechaVto: "2026-10-29", moneda: "PES", cotizacion: 1, importeNeto: 100, importeIva: 21, importeTotal: 121 } as never);
    const consult = vi.spyOn(base, "consultInvoice");
    const issue = vi.spyOn(base, "issueInvoice");
    const result = verifyComprobante({ db: handle.db, gateway: base, now, uncertainGraceMs: 0, env: { ARCA_ENV: "homologacion" } }, target.id, empresa);
    if (exists) await expect(result).resolves.toMatchObject({ estado: "aprobado" });
    else await expect(result).rejects.toThrow(RECONCILIATION_NOT_FOUND_REASON);
    expect(consult).toHaveBeenCalledTimes(1);
    expect(consult.mock.calls[0]?.[0].cbteNro).toBe(1);
    expect(issue).not.toHaveBeenCalled();
    const other = (await handle.db.select().from(comprobantes)).find(row => row.idempotencyKey === "verify-other");
    expect(other?.estado).toBe("incierto");
    expect((await handle.db.select().from(emissionSeriesClaims))[0]?.uncertain).toBe(true);
  });

  it("does not release or consult a reservation during its uncertain grace period", async () => {
    const empresa = await company();
    const target = await insertDraft(empresa, "verify-grace", { estado: "incierto", cbteNro: 1 });
    const key = seriesKey("homologacion", "20123456786", 1, 1);
    await acquireSeriesClaim(handle.db, key, "owner", now().getTime());
    await finishSeriesClaim(handle.db, key, "owner", false, now().getTime());
    const base = new ArcaGatewayFake(undefined, now);
    const consult = vi.spyOn(base, "consultInvoice");
    await expect(verifyComprobante({ db: handle.db, gateway: base, now, env: { ARCA_ENV: "homologacion" } }, target.id, empresa)).rejects.toThrow("período de seguridad");
    expect(consult).not.toHaveBeenCalled();
    expect((await handle.db.select().from(comprobantes))[0]?.estado).toBe("incierto");
  });

  it("retains the shared series blocker when a legacy reservation still needs recovery", async () => {
    const empresa = await company();
    const target = await insertDraft(empresa, "verify-legacy", { estado: "incierto", cbteNro: 1 });
    const [batch] = await handle.db.insert(batches).values({ clientId: empresa }).returning();
    const [photo] = await handle.db.insert(photos).values({ batchId: batch!.id, storageKey: "test" }).returning();
    const [ocr] = await handle.db.insert(ocrRows).values({ photoId: photo!.id, fields: { name: "Legacy", date: "2026-10-29", amount: 121 }, confidence: {} }).returning();
    const [invoice] = await handle.db.insert(invoices).values({ clientId: empresa, ocrRowId: ocr!.id }).returning();
    await handle.db.insert(issuedInvoices).values({ invoiceId: invoice!.id, cuit: "20123456786", ptoVta: 1, cbteTipo: 1, cbteNro: 2, importeTotalCentavos: 121, environment: "homologacion" });
    const base = new ArcaGatewayFake(undefined, now);
    const consult = vi.spyOn(base, "consultInvoice").mockResolvedValue({ cbteNro: 1, cae: "70000000000001", caeFchVto: "2026-11-08" });
    const result = await verifyComprobante({ db: handle.db, gateway: base, now, uncertainGraceMs: 0, env: { ARCA_ENV: "homologacion" } }, target.id, empresa);
    expect(result.estado).toBe("aprobado");
    expect(consult).toHaveBeenCalledTimes(1);
    expect((await handle.db.select().from(emissionSeriesClaims))[0]?.uncertain).toBe(true);
    expect((await handle.db.select().from(issuedInvoices))[0]?.cae).toBeNull();
  });

  function input(empresaId: string, idempotencyKey = crypto.randomUUID(), cuit = "20123456786") {
    return {
      empresaId, idempotencyKey, emisorCuit: cuit, emisorCondicionIva: "ri" as const,
      cbteTipo: 1, ptoVta: 1, concepto: 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5,
      fecha: "2026-10-29", importeNetoCentavos: 100, importeIvaCentavos: 21,
      importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: 121,
      items: [{ descripcion: "Servicio", netoCentavos: 100, ivaCentavos: 21, exentoCentavos: 0, tributosCentavos: 0, totalCentavos: 121, alicuota: 21 as const }],
    };
  }

  async function insertDraft(empresaId: string, idempotencyKey: string, overrides: Partial<typeof comprobantes.$inferInsert> = {}) {
    const value = input(empresaId, idempotencyKey);
    const [row] = await handle.db.insert(comprobantes).values({
      empresaId,
      ambiente: "homologacion",
      emisorCuit: value.emisorCuit,
      emisorCondicionIva: value.emisorCondicionIva,
      cbteTipo: value.cbteTipo,
      ptoVta: value.ptoVta,
      cbteNro: null,
      concepto: value.concepto,
      docTipo: value.docTipo,
      docNro: value.docNro,
      condicionIvaReceptor: value.condicionIvaReceptor,
      fecha: value.fecha,
      importeNetoCentavos: value.importeNetoCentavos,
      importeIvaCentavos: value.importeIvaCentavos,
      importeExentoCentavos: value.importeExentoCentavos,
      importeTributosCentavos: value.importeTributosCentavos,
      importeTotalCentavos: value.importeTotalCentavos,
      items: value.items,
      estado: "borrador",
      idempotencyKey,
      ...overrides,
    }).returning();
    return row!;
  }

  it.each([
    ["2026-10-30T01:30:00Z", "2026-10-29"], // 22:30 Argentina
    ["2026-10-30T03:30:00Z", "2026-10-30"], // 00:30 Argentina
  ])("persists the Argentina fiscal date and rejects tomorrow at %s", async (instant, expectedDate) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(instant));
    try {
      const empresa = await company();
      const base = new ArcaGatewayFake(undefined, () => new Date());
      const issueInvoice = vi.spyOn(base, "issueInvoice");
      const deps = { db: handle.db, gateway: base, env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" } };
      const request = { ...input(empresa), fecha: fiscalDate() };
      const result = await emitComprobante(deps, request);
      expect(result.estado).toBe("aprobado");
      const [stored] = await handle.db.select().from(comprobantes).where(eq(comprobantes.id, result.id));
      expect(stored!.fecha).toBe(expectedDate);
      expect(issueInvoice.mock.calls[0]![0].fechaEmision).toBe(expectedDate);
      const tomorrow = new Date(`${expectedDate}T12:00:00Z`);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      await expect(emitComprobante(deps, { ...request, idempotencyKey: crypto.randomUUID(), fecha: tomorrow.toISOString().slice(0, 10) })).rejects.toThrow("ventana");
      expect(issueInvoice).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("reserves under the series lock and is idempotent per company", async () => {
    const empresa = await company();
    const gateway = new ArcaGatewayFake(undefined, now);
    const request = input(empresa, "same-key");
    const first = await emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, request);
    const second = await emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, request);
    expect(first).toMatchObject({ estado: "aprobado", cbteNro: 1, emitted: true });
    expect(second).toMatchObject({ estado: "aprobado", cbteNro: 1, emitted: false });
    for (const patch of [
      { items: [{ ...request.items[0]!, descripcion: "Otro servicio" }] },
      { docTipo: 80, docNro: "30710145764" },
      { importeNetoCentavos: 200, importeIvaCentavos: 42, importeTotalCentavos: 242,
        items: [{ ...request.items[0]!, netoCentavos: 200, ivaCentavos: 42, totalCentavos: 242 }] },
    ]) {
      await expect(emitComprobante({ db: handle.db, gateway, env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now },
        { ...request, ...patch })).rejects.toThrow(IDEMPOTENCY_CONFLICT_REASON);
    }
    expect(await gateway.ultimoAutorizado(request.emisorCuit, 1, 1)).toBe(1);
  });

  it("keeps the same key independent across companies", async () => {
    const firstCompany = await company();
    const secondCompany = await company("30710145764");
    const gateway = new ArcaGatewayFake(undefined, now);
    const first = await emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(firstCompany, "same-key"));
    const second = await emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(secondCompany, "same-key", "30710145764"));
    expect(first.cbteNro).toBe(1);
    expect(second.cbteNro).toBe(1);
  });

  it("persists a rejection literally and does not retry a provider rejection", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    const gateway = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (_req: unknown, _before: unknown, sent?: () => void) => { sent?.(); throw new ArcaBusinessError("Importe inválido", { code: "10049" }); },
    };
    const result = await emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa));
    expect(result).toMatchObject({ estado: "rechazado", resultado: "R", cbteNro: 1 });
    expect(result.errores).toContain("10049");
  });

  it("releases the series after a definitive rejection so the next emission can proceed", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    const rejecting = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (_req: unknown, _before: unknown, sent?: () => void) => { sent?.(); throw new ArcaBusinessError("Importe inválido", { code: "10049" }); },
    };
    const rejected = await emitComprobante({ db: handle.db, gateway: rejecting, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "rejected"));
    const next = await emitComprobante({ db: handle.db, gateway: base, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "next-after-rejection"));
    expect(rejected.estado).toBe("rechazado");
    expect(next).toMatchObject({ estado: "aprobado", cbteNro: 1 });
  });

  it("blocks reuse after a timeout and a negative lookup, even after the grace period", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    const timedOut = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (_req: unknown, _before: unknown, sent?: () => void) => { sent?.(); throw new Error("network timeout"); },
    };
    const uncertain = await emitComprobante({ db: handle.db, gateway: timedOut, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "timeout"));
    expect(uncertain).toMatchObject({ estado: "incierto", cbteNro: 1, errores: expect.stringContaining(EMISSION_UNCERTAIN_REASON) });
    const issue = vi.spyOn(base, "issueInvoice");
    await expect(emitComprobante({ db: handle.db, gateway: base, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now, uncertainGraceMs: 0 }, input(empresa, "next"))).rejects.toThrow(RECONCILIATION_NOT_FOUND_REASON);
    expect(issue).not.toHaveBeenCalled();
    const [orphan] = await handle.db.select().from(comprobantes);
    expect(emissionDiagnostic(orphan!.errores)).toEqual({ phase: "reconciliation", cause: RECONCILIATION_NOT_FOUND_REASON });
    expect(orphan).toMatchObject({ estado: "incierto", resultado: null, cbteNro: 1 });
    expect((await handle.db.select().from(emissionSeriesClaims))[0]).toMatchObject({ uncertain: true, owner: null });
  });

  it("reconciles a timeout when ARCA did authorize the reserved number", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    const timedOutAfterAuthorization = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (...args: Parameters<typeof base.issueInvoice>) => {
        await base.issueInvoice(...args);
        throw new Error("response lost after ARCA authorization");
      },
    };
    const uncertain = await emitComprobante({ db: handle.db, gateway: timedOutAfterAuthorization, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "timeout-authorized"));
    expect(uncertain).toMatchObject({ estado: "incierto", cbteNro: 1 });

    const recovered = await emitComprobante({ db: handle.db, gateway: base, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now, uncertainGraceMs: 0 }, input(empresa, "after-reconciliation"));
    expect(recovered.cbteNro).toBe(2);
    const rows = await handle.db.select().from(comprobantes);
    expect(rows.find((row) => row.id === uncertain.id)).toMatchObject({ estado: "aprobado", cae: expect.any(String) });
  });

  it("serializes concurrent emissions for one fiscal series", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    let calls = 0;
    const gateway = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (request: Parameters<typeof base.issueInvoice>[0]) => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return base.issueInvoice(request);
      },
    };
    const [first, second] = await Promise.all([
      emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "concurrent-a")),
      emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "concurrent-b")),
    ]);
    expect([first.cbteNro, second.cbteNro].sort()).toEqual([1, 2]);
    expect(first.estado).toBe("aprobado");
    expect(second.estado).toBe("aprobado");
    expect(calls).toBe(2);
  });

  it.each(["602", "network"])("continues recovery across independent production series after %s", async failure => {
    const empresa = await company();
    const gateway = new ArcaGatewayFake(undefined, now);
    const issue = vi.spyOn(gateway, "issueInvoice");
    const consult = vi.spyOn(gateway, "consultInvoice").mockImplementation(async request => {
      if (request.ptoVta === 1 && request.cbteNro === 2) {
        if (failure === "network") throw new Error("connection lost");
        return null;
      }
      return { cbteNro: 1, cae: "70000000000001", caeFchVto: "2026-11-08" };
    });
    const db = handle.db;
    const ids: string[] = [];
    for (const ptoVta of [1, 2, 3]) {
      const key = seriesKey("production", "20123456786", ptoVta, 1);
      await acquireSeriesClaim(db, key, "crashed", now().getTime() - 600_000);
      if (ptoVta === 3) continue; // crash before any reservation
      const row = await insertDraft(empresa, "sweep-" + ptoVta, {
        ambiente: "produccion", estado: "pendiente", cbteNro: 1, ptoVta,
        createdAt: new Date(now().getTime() + ptoVta),
      });
      ids.push(row.id);
    }
    const blocked = await insertDraft(empresa, "sweep-second", {
      ambiente: "produccion", estado: "incierto", cbteNro: 2, ptoVta: 1, createdAt: new Date(now().getTime() + 3),
    });
    const deps = { db, gateway, now, env: { ARCA_ENV: "production", EMISSIONS_ENABLED: "false" } };
    expect(await recoverCanonicalSeries(deps)).toEqual([
      { invoiceId: ids[0], outcome: "already_emitted" },
      { invoiceId: blocked.id, outcome: "failed_transient" },
      { invoiceId: ids[1], outcome: "already_emitted" },
    ]);
    expect(consult.mock.calls.map(([r]) => [r.ptoVta, r.cbteNro])).toEqual([[1, 1], [1, 2], [2, 1]]);
    const claims = await db.select().from(emissionSeriesClaims).orderBy(emissionSeriesClaims.seriesKey);
    expect(claims.map(c => [c.owner, c.uncertain])).toEqual([[null, true], [null, false], [null, false]]);
    expect(await db.select({ estado: comprobantes.estado }).from(comprobantes).orderBy(comprobantes.ptoVta, comprobantes.cbteNro))
      .toEqual([{ estado: "aprobado" }, { estado: "incierto" }, { estado: "aprobado" }]);
    expect(issue).not.toHaveBeenCalled();
  });

  it("serializes orphan reconciliation with a concurrent emission claim", async () => {
    const empresa = await company();
    await insertDraft(empresa, "reconcile-race", { estado: "incierto", cbteNro: 1 });
    const key = seriesKey("homologacion", "20123456786", 1, 1);
    await acquireSeriesClaim(handle.db, key, "expired-owner", now().getTime() - 1);
    await finishSeriesClaim(handle.db, key, "expired-owner", true, now().getTime() - 1);
    const base = new ArcaGatewayFake(undefined, now);
    let consultStarted!: () => void;
    const started = new Promise<void>((resolve) => { consultStarted = resolve; });
    let releaseConsult!: () => void;
    const release = new Promise<void>((resolve) => { releaseConsult = resolve; });
    let consultCalls = 0;
    const gateway = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: async () => {
        consultCalls += 1;
        consultStarted();
        await release;
        return null;
      },
      issueInvoice: base.issueInvoice.bind(base),
    };
    const recovery = recoverSeriesClaim({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now, uncertainGraceMs: 0 }, {
      key, environment: "homologacion", emisorCuit: "20123456786", ptoVta: 1, cbteTipo: 1,
    });
    await started;
    const emission = emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "after-reconcile-race"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseConsult();
    await expect(recovery).rejects.toThrow(RECONCILIATION_NOT_FOUND_REASON);
    await expect(emission).rejects.toThrow(SERIES_BLOCKED_MESSAGE);
    expect(consultCalls).toBe(1);
    const [orphan] = await handle.db.select().from(comprobantes).where(eq(comprobantes.idempotencyKey, "reconcile-race"));
    expect(orphan).toMatchObject({ estado: "incierto", resultado: null, cbteNro: 1 });
    expect(await handle.db.select().from(comprobantes)).toHaveLength(1);
  });

  it("releases the number and records a local failure before ARCA is called", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    let issueCalls = 0;
    const gateway = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (...args: Parameters<typeof base.issueInvoice>) => {
        issueCalls += 1;
        return base.issueInvoice(...args);
      },
    };
    const result = await emitComprobante({
      db: handle.db,
      gateway,
      environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" },
      now,
      beforeArca: async () => { throw new Error("local dispatch preparation failed"); },
    }, input(empresa, "pre-arca-failure"));
    expect(result).toMatchObject({ estado: "rechazado", resultado: "L", cbteNro: 1 });
    expect(result.errores).toContain("local dispatch preparation failed");
    expect(issueCalls).toBe(0);
    const [persisted] = await handle.db.select().from(comprobantes);
    expect(persisted).toMatchObject({ estado: "rechazado", resultado: "L", cbteNro: 1 });
    const [claim] = await handle.db.select().from(emissionSeriesClaims);
    expect(claim).toMatchObject({ owner: null, uncertain: false });
  });

  it("revalidates the durable claim immediately before dispatch", async () => {
    const empresa = await company();
    const base = new ArcaGatewayFake(undefined, now);
    let arcaCalls = 0;
    const gateway = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (request: Parameters<typeof base.issueInvoice>[0], before?: () => Promise<void>) => {
        await before?.();
        arcaCalls += 1;
        return base.issueInvoice(request);
      },
    };
    const result = await emitComprobante({
      db: handle.db,
      gateway,
      environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" },
      now,
      beforeArca: async () => {
        await handle.db.update(emissionSeriesClaims).set({ owner: null });
      },
    }, input(empresa, "claim-lost"));
    expect(result.estado).toBe("rechazado");
    expect(result.resultado).toBe("L");
    expect(arcaCalls).toBe(0);
    expect(result.cbteNro).toBe(1);
  });

  it("stops before dispatch if the second WSFE sequence read goes backwards", async () => {
    const empresa = await company();
    const gateway = new ArcaGatewayFake(undefined, now);
    vi.spyOn(gateway, "ultimoAutorizado").mockResolvedValueOnce(3).mockResolvedValueOnce(2);
    const issue = vi.spyOn(gateway, "issueInvoice");
    const result = await emitComprobante({ db: handle.db, gateway, now,
      env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" } }, input(empresa));
    expect(result).toMatchObject({ estado: "rechazado", resultado: "L", emitted: false });
    expect(issue).not.toHaveBeenCalled();
  });

  it("does not overwrite an approval recovered while a late transport failure was pending", async () => {
    const empresa = await company();
    const gateway = new ArcaGatewayFake(undefined, now);
    const send = gateway.issueInvoice.bind(gateway);
    const issue = vi.spyOn(gateway, "issueInvoice").mockImplementation(async (...args) => {
      const result = await send(...args);
      await handle.db.update(comprobantes).set({ estado: "aprobado", resultado: "A", cae: result.cae, caeVto: result.caeFchVto });
      throw new Error("late timeout");
    });
    const deps = { db: handle.db, gateway, now, env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" } };
    const request = input(empresa);
    await expect(emitComprobante(deps, request)).rejects.toThrow("La reserva cambió");
    expect(await emitComprobante(deps, request)).toMatchObject({ estado: "aprobado", emitted: false, cbteNro: 1 });
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it("times recovery grace from a failed consultation and recovers with dispatch disabled", async () => {
    const empresa = await company();
    const row = await insertDraft(empresa, "restart", { estado: "incierto", cbteNro: 1 });
    const gateway = new ArcaGatewayFake(undefined, now);
    const issue = vi.spyOn(gateway, "issueInvoice");
    let time = row.updatedAt.getTime() + 120000;
    const consult = vi.spyOn(gateway, "consultInvoice").mockImplementationOnce(async () => {
      time += 90000;
      throw new Error("offline");
    }).mockResolvedValue({ cbteNro: 1, cae: "12345678901234", caeFchVto: "2026-11-08" });
    const deps = { db: handle.db, gateway, now: () => new Date(time), uncertainGraceMs: 60000,
      env: { EMISSIONS_ENABLED: "false", ARCA_ENV: "homologacion" } };
    const verify = () => verifyComprobante(deps, row.id, empresa);
    await expect(verify()).rejects.toThrow(RECONCILIATION_UNCERTAIN_REASON);
    await expect(verify()).rejects.toThrow("período de seguridad");
    time += 60001;
    expect(await verify()).toMatchObject({ estado: "aprobado", emitted: false, cae: "12345678901234" });
    expect(consult).toHaveBeenCalledTimes(2);
    expect(issue).not.toHaveBeenCalled();
  });

  it("consults and approves the reservation when ARCA advanced before dispatch", async () => {
    const empresa = await company();
    let latestCalls = 0;
    let consultCalls = 0;
    const gateway = {
      getIvaCondition: async () => "ri" as const,
      ultimoAutorizado: async () => latestCalls++ === 0 ? 0 : 1,
      consultInvoice: async () => {
        consultCalls += 1;
        return { cbteNro: 1, cae: "70000000000001", caeFchVto: "2026-11-08" };
      },
      issueInvoice: async () => { throw new Error("must not dispatch an already-authorized number"); },
    };
    const result = await emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "advanced-before-dispatch"));
    expect(result).toMatchObject({ estado: "aprobado", cbteNro: 1, cae: "70000000000001", emitted: false });
    expect(consultCalls).toBe(1);
  });

  it("rejects an idempotency key whose persisted fiscal tuple differs", async () => {
    const empresa = await company();
    await insertDraft(empresa, "tuple-conflict", { estado: "rechazado", cbteNro: 7, ptoVta: 2 });
    await expect(emitComprobante({ db: handle.db, gateway: new ArcaGatewayFake(undefined, now), environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "tuple-conflict")))
      .rejects.toThrow(IDEMPOTENCY_CONFLICT_REASON);
  });

  it("does not silently emit or return an existing borrador", async () => {
    const empresa = await company();
    const draft = await insertDraft(empresa, "existing-draft");
    let issueCalls = 0;
    const base = new ArcaGatewayFake(undefined, now);
    const gateway = {
      getIvaCondition: base.getIvaCondition.bind(base),
      ultimoAutorizado: base.ultimoAutorizado.bind(base),
      consultInvoice: base.consultInvoice.bind(base),
      issueInvoice: async (...args: Parameters<typeof base.issueInvoice>) => { issueCalls += 1; return base.issueInvoice(...args); },
    };
    await expect(emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "existing-draft")))
      .rejects.toThrow("borrador");
    expect(issueCalls).toBe(0);
    const [persisted] = await handle.db.select().from(comprobantes);
    expect(persisted!.id).toBe(draft.id);
    expect(persisted!.estado).toBe("borrador");
  });

  it("commits earlier orphan outcomes when a later reconciliation consult fails", async () => {
    const empresa = await company();
    await insertDraft(empresa, "orphan-fails", { estado: "incierto", cbteNro: 2 });
    await insertDraft(empresa, "orphan-approved", { estado: "incierto", cbteNro: 1 });
    const gateway = {
      getIvaCondition: async () => "ri" as const,
      ultimoAutorizado: async () => 2,
      consultInvoice: async (request: Parameters<NonNullable<ArcaGatewayFake["consultInvoice"]>>[0]) => {
        if (request.cbteNro === 2) throw new Error("consult timeout");
        return { cae: "70000000000001", caeFchVto: "2026-11-08", cbteNro: 1 };
      },
      issueInvoice: async () => { throw new Error("must not issue while reconciliation is uncertain"); },
    };
    await expect(emitComprobante({ db: handle.db, gateway, environment: "homologacion", env: { EMISSIONS_ENABLED: "true", ARCA_ENV: "homologacion" }, now }, input(empresa, "new-after-orphans")))
      .rejects.toThrow(RECONCILIATION_UNCERTAIN_REASON);
    const rows = await handle.db.select().from(comprobantes);
    expect(rows.find((row) => row.idempotencyKey === "orphan-approved")).toMatchObject({ estado: "aprobado", cae: "70000000000001" });
    expect(rows.find((row) => row.idempotencyKey === "orphan-fails")).toMatchObject({ estado: "incierto", errores: expect.stringContaining(RECONCILIATION_UNCERTAIN_REASON) });
  });
});
