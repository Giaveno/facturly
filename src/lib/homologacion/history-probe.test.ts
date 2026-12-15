import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHistoryTransport, loadHistoryCredentials, parseHistoryCategory, runHistoryCli, runHistoryProbe } from "./history-probe";
import { createCredentialTaCache } from "@/adapters/arca/credential-ta-cache";
import { noopLogger, noopMetrics } from "@/adapters/arca/logger";
import { HOMOLOGACION_CALL_MS } from "@/adapters/arca/timeouts";
import { ArcaQueryError } from "@/adapters/arca/query-diagnostics";
import { WsfeClient, type FecompConsultarResult } from "@/adapters/arca/wsfe";
import { inspectCertificate, assertKeyMatchesCertificate } from "@/lib/credentials/pem";
import type { StoredCredentials } from "@/lib/db/credentials-repository";

vi.mock("@/adapters/arca/credential-ta-cache", () => ({ createCredentialTaCache: vi.fn() }));

const getTicket = vi.fn<ReturnType<typeof createCredentialTaCache>["get"]>();
const evictTicket = vi.fn<ReturnType<typeof createCredentialTaCache>["evict"]>();

vi.mock("@/lib/credentials/pem", () => ({ inspectCertificate: vi.fn(), assertKeyMatchesCertificate: vi.fn() }));
vi.mock("@/lib/db/credentials", () => ({ decryptPrivateKey: vi.fn(() => "PRIVATE KEY"), deriveAesKey: vi.fn(() => Buffer.alloc(32)) }));

const stored: StoredCredentials = { certPem: "CERTIFICATE", encryptedKey: { keyCiphertext: "ciphertext", iv: "iv", authTag: "tag" } };
const certificate = { cuit: "20329642330", fingerprint: "private", subjectCn: "PRIVATE NAME", notBefore: "2020-01-01", notAfter: "2099-01-01" };

beforeEach(() => {
  vi.restoreAllMocks();
  getTicket.mockReset();
  evictTicket.mockReset();
  vi.mocked(createCredentialTaCache).mockReset().mockReturnValue({ get: getTicket, evict: evictTicket });
  vi.mocked(inspectCertificate).mockReset().mockReturnValue(certificate);
  vi.mocked(assertKeyMatchesCertificate).mockReset();
});
import { WSAA_HOMOLOGACION_URL, WSFE_HOMOLOGACION_URL, WSFE_PRODUCTION_URL } from "@/adapters/arca/constants";

const soap = (operation: string) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><${operation}/></s:Body></s:Envelope>`;

describe("isolated history probe", () => {
  it("rejects production, writes, mixed operations and endpoint mismatches before fetch", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const transport = createHistoryTransport(fetchFn, AbortSignal.timeout(90000));
    for (const [url, body] of [[WSFE_PRODUCTION_URL, soap("FEDummy")], [WSFE_HOMOLOGACION_URL, soap("FECAESolicitar")], [WSAA_HOMOLOGACION_URL, soap("FEDummy")], [WSFE_HOMOLOGACION_URL, soap("FEDummy").replace("<FEDummy/>", "<FEDummy/><FECAESolicitar/>")]]) {
      await expect(transport.post(url!, body!, {})).rejects.toThrow("transport-denied");
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects repeated operations and conflicting SOAPAction before network", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const transport = createHistoryTransport(fetchFn, AbortSignal.timeout(90000));
    await expect(transport.post(WSFE_HOMOLOGACION_URL, soap("FEDummy").replace("<FEDummy/>", "<FEDummy/><FEDummy/>"), {})).rejects.toThrow("transport-denied");
    await expect(transport.post(WSFE_HOMOLOGACION_URL, soap("FEDummy"), { SOAPAction: "FECAESolicitar" })).rejects.toThrow("transport-denied");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("pins redirects, bounds calls, and never retries faults", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response(soap("FEDummyResponse")));
    const transport = createHistoryTransport(fetchFn, AbortSignal.timeout(90000));
    for (let i = 0; i < 20; i++) await transport.post(WSFE_HOMOLOGACION_URL, soap("FEDummy"), {});
    await expect(transport.post(WSFE_HOMOLOGACION_URL, soap("FEDummy"), {})).rejects.toThrow("budget-exhausted");
    expect(fetchFn).toHaveBeenCalledTimes(20);
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", cache: "no-store", method: "POST" });
  });

  it("uses the existing homologation call budget without changing the whole-run deadline", async () => {
    const wholeSignal = AbortSignal.timeout(90000);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response(soap("FEDummyResponse")));
    await createHistoryTransport(fetchFn, wholeSignal).post(WSFE_HOMOLOGACION_URL, soap("FEDummy"), {});
    expect(timeout.mock.calls).toEqual([[HOMOLOGACION_CALL_MS]]);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(wholeSignal.aborted).toBe(false);
  });

  it("uses only read-only transaction and closes before returning credentials", async () => {
    const events: string[] = [];
    const connection = { query: async (sql: string) => { events.push(sql); }, close: async () => { events.push("close"); } };
    const result = await loadHistoryCredentials(connection, async () => { events.push("repository-select"); return null; });
    expect(result).toBeNull();
    expect(events).toEqual(["BEGIN READ ONLY", "repository-select", "ROLLBACK", "close"]);
  });

  it("rolls back and closes even on repository failure", async () => {
    const query = vi.fn<(sql: string) => Promise<void>>().mockResolvedValue(undefined), close = vi.fn(async () => {});
    await expect(loadHistoryCredentials({ query, close }, async () => { throw Error("secret"); })).rejects.toThrow();
    expect(query.mock.calls).toEqual([["BEGIN READ ONLY"], ["ROLLBACK"]]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("prints exact categorical JSON and exit 2 without exception text", async () => {
    const stdout: string[] = [], stderr: string[] = [];
    const code = await runHistoryCli(async () => { throw Error("private key token CUIT secret"); }, text => stdout.push(text), text => stderr.push(text));
    expect(code).toBe(2);
    expect(stdout).toEqual(['{"environment":"homologacion","status":"failed","history":{"status":"not-run","invoices":[]},"category":{"status":"not-run"},"errors":["prerequisites-failed"]}']);
    expect(stderr).toEqual([]);
  });

  it.each(["expired", "invalid", "mismatch", "missing-cuit"])("rejects %s credentials before authentication or network", async kind => {
    if (kind === "expired") vi.mocked(inspectCertificate).mockReturnValue({ ...certificate, notAfter: "2020-01-01" });
    if (kind === "invalid") vi.mocked(inspectCertificate).mockImplementation(() => { throw Error("PRIVATE"); });
    if (kind === "mismatch") vi.mocked(assertKeyMatchesCertificate).mockImplementation(() => { throw Error("PRIVATE"); });
    if (kind === "missing-cuit") vi.mocked(inspectCertificate).mockReturnValue({ ...certificate, cuit: null });
    const auth = getTicket;
    const fetchFn = vi.fn<typeof fetch>();
    const report = await runHistoryProbe(async () => stored, "secret", fetchFn);
    expect(report.errors).toEqual(["prerequisites-failed"]);
    expect(report.status).toBe("failed");
    expect(auth).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("authenticates each service once, consults only two active CAE points, and returns sanitized partial results", async () => {
    const auth = getTicket.mockResolvedValue({ token: "SECRET TOKEN", sign: "SECRET SIGN", expirationTime: "2099-01-01" });
    vi.spyOn(WsfeClient.prototype, "getPointsOfSale").mockResolvedValue([
      { number: 1, emissionType: "CAE", blocked: true, deregisteredOn: null, status: "blocked" },
      ...[2, 3, 4].map(number => ({ number, emissionType: "CAE", blocked: false, deregisteredOn: null, status: "available" } satisfies Awaited<ReturnType<WsfeClient["getPointsOfSale"]>>[number])),
    ]);
    const ultimo = vi.spyOn(WsfeClient.prototype, "ultimoAutorizado").mockResolvedValueOnce(7).mockResolvedValueOnce(0);
    const invoice: FecompConsultarResult = { emissionType: "CAE", ptoVta: 2, cbteTipo: 11, cbteNro: 7, docTipo: 80, docNro: 20329642330, fechaEmision: "20260101", impTotalCentavos: 100, impNetoCentavos: 100, impIvaCentavos: 0, moneda: "PES", cotizacion: 1, resultado: "A", cae: "PRIVATE CAE", caeFchVto: "20260110" };
    const consult = vi.spyOn(WsfeClient.prototype, "consultarComprobante").mockResolvedValue(invoice);
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(Error("PRIVATE SOAP"));
    const stdout: string[] = [], stderr: string[] = [];
    const exit = await runHistoryCli(() => runHistoryProbe(async () => stored, "secret", fetchFn), text => stdout.push(text), text => stderr.push(text));
    expect(exit).toBe(2);
    expect(stdout).toEqual(['{"environment":"homologacion","status":"partial","history":{"status":"complete","invoices":[{"point":2,"type":11,"number":7,"date":"20260101","totalCentavos":100,"netCentavos":100,"ivaCentavos":0}],"points":[1,2,3,4]},"category":{"status":"error"},"errors":["category-query-failed"],"diagnostics":[{"stage":"category-query-failed","category":"unclassified"}]}']);
    expect(stderr).toEqual([]);
    expect(auth.mock.calls).toEqual([["wsfe"], ["ws_sr_constancia_inscripcion"]]);
    expect(createCredentialTaCache).toHaveBeenCalledOnce();
    expect(evictTicket).not.toHaveBeenCalled();
    expect(ultimo.mock.calls.map(call => call[1])).toEqual([{ ptoVta: 2, cbteTipo: 11 }, { ptoVta: 3, cbteTipo: 11 }]);
    expect(consult).toHaveBeenCalledOnce();
    expect(consult.mock.calls[0]?.[0].cuit).toBe(certificate.cuit);
  });

  it("reports successful absence explicitly with exit zero and no persons", async () => {
    getTicket.mockResolvedValue({ token: "TOKEN", sign: "SIGN", expirationTime: "2099-01-01" });
    vi.spyOn(WsfeClient.prototype, "getPointsOfSale").mockResolvedValue([]);
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response(`<Envelope><Body><getPersona_v2Response><personaReturn><datosGenerales><idPersona>${certificate.cuit}</idPersona><razonSocial>PRIVATE NAME</razonSocial></datosGenerales></personaReturn></getPersona_v2Response></Body></Envelope>`));
    const stdout: string[] = [], stderr: string[] = [];
    expect(await runHistoryCli(() => runHistoryProbe(async () => stored, "secret", fetchFn), text => stdout.push(text), text => stderr.push(text))).toBe(0);
    expect(stdout).toEqual(['{"environment":"homologacion","status":"complete","history":{"status":"complete","invoices":[],"points":[]},"category":{"status":"absent","activityIds":[]},"errors":[]}']);
    expect(stderr).toEqual([]);
  });

  it("stops categorically on alreadyAuthenticated without a second login", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response(soap("Fault").replace("<Fault/>", "<Fault><faultcode>ns:coe.alreadyAuthenticated</faultcode><faultstring>PRIVATE</faultstring></Fault>"), { status: 500 }));
    const auth = getTicket.mockImplementation(async () => {
      const options = vi.mocked(createCredentialTaCache).mock.calls[0]?.[0];
      if (!options) throw Error("factory-not-called");
      await options.transport.post(WSAA_HOMOLOGACION_URL, soap("loginCms"), {});
      throw Error("unreachable");
    });
    const report = await runHistoryProbe(async () => stored, "secret", fetchFn);
    expect(report.errors).toEqual(["wsaa-already-authenticated"]);
    expect(report.category.status).toBe("not-run");
    expect(auth).toHaveBeenCalledOnce();
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it.each([
    { kind: "timeout", expected: { category: "timeout" } },
    { kind: "network", expected: { category: "network" } },
    { kind: "http", expected: { category: "http", httpStatus: 403 } },
    { kind: "certificate", expected: { category: "soap-fault", faultCode: "cms.cert.untrusted" } },
    { kind: "unauthorized", expected: { category: "soap-fault", faultCode: "service-unauthorized" } },
    { kind: "unknown-fault", expected: { category: "soap-fault", faultCode: "unclassified" } },
    { kind: "invalid-response", expected: { category: "invalid-response" } },
    { kind: "denied", expected: { category: "denied" } },
    { kind: "unknown-error", expected: { category: "unclassified" } },
  ])("prints only fixed safe diagnostics for $kind without retries", async ({ kind, expected }) => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => {
      if (kind === "timeout") throw new DOMException("PRIVATE token sign CUIT", "TimeoutError");
      if (kind === "network") throw new TypeError("PRIVATE token sign CUIT", { cause: { code: "ECONNRESET", message: "PRIVATE", address: "PRIVATE" } });
      if (kind === "unknown-error") throw new Error("PRIVATE", { cause: { code: "PRIVATE", stack: "PRIVATE" } });
      if (kind === "http") return new Response("PRIVATE token sign CUIT", { status: 403 });
      if (kind === "invalid-response") return new Response("PRIVATE token sign CUIT");
      const code = kind === "certificate" ? "cms.cert.untrusted" : kind === "unauthorized" ? "coe.notAuthorized" : "PRIVATE";
      return new Response(`<Envelope><Body><Fault><faultcode>ns:${code}</faultcode><faultstring>PRIVATE token sign CUIT</faultstring><detail>PRIVATE</detail></Fault></Body></Envelope>`, { status: 500 });
    });
    getTicket.mockImplementation(async () => {
      const options = vi.mocked(createCredentialTaCache).mock.calls[0]?.[0];
      if (!options) throw Error("factory-not-called");
      await options.transport.post(kind === "denied" ? WSFE_PRODUCTION_URL : WSAA_HOMOLOGACION_URL, soap("loginCms"), {});
      throw Error("unreachable");
    });
    const stdout: string[] = [], stderr: string[] = [];
    const exit = await runHistoryCli(() => runHistoryProbe(async () => stored, "PRIVATE", fetchFn), text => stdout.push(text), text => stderr.push(text));
    expect(exit).toBe(2);
    expect(stdout).toEqual([JSON.stringify({ environment: "homologacion", status: "failed", history: { status: "error", invoices: [] }, category: { status: "error" }, errors: ["wsfe-auth-failed", "constancia-auth-failed"], diagnostics: [{ stage: "wsfe-auth-failed", ...expected }, { stage: "constancia-auth-failed", ...expected }] })]);
    expect(stderr).toEqual([]);
    expect(getTicket.mock.calls).toEqual([["wsfe"], ["ws_sr_constancia_inscripcion"]]);
    expect(fetchFn).toHaveBeenCalledTimes(kind === "denied" ? 0 : 2);
    expect(evictTicket).not.toHaveBeenCalled();
  });

  it("projects cache query diagnostics without copying arbitrary diagnostic fields", async () => {
    getTicket.mockRejectedValue(new ArcaQueryError("wsaa", "timeout", { faultcode: "PRIVATE", faultstring: "PRIVATE" }));
    const report = await runHistoryProbe(async () => stored, "PRIVATE", vi.fn<typeof fetch>());
    expect(report).toEqual({ environment: "homologacion", status: "failed", history: { status: "error", invoices: [] }, category: { status: "error" }, errors: ["wsfe-auth-failed", "constancia-auth-failed"], diagnostics: [{ stage: "wsfe-auth-failed", category: "timeout" }, { stage: "constancia-auth-failed", category: "timeout" }] });
  });

  it("uses a fresh nonpersistent service-separated store per run and silent cache observers", async () => {
    getTicket.mockRejectedValue(Error("PRIVATE"));
    const events: string[] = [];
    const connection = { query: async (sql: string) => { events.push(sql); }, close: async () => { events.push("close"); } };
    const load = () => loadHistoryCredentials(connection, async () => { events.push("select"); return stored; });
    const fetchFn = vi.fn<typeof fetch>();
    await runHistoryProbe(load, "secret", fetchFn);
    const first = vi.mocked(createCredentialTaCache).mock.calls[0]?.[0];
    if (!first) throw Error("factory-not-called");
    expect(first).toMatchObject({ url: WSAA_HOMOLOGACION_URL, credentials: { certPem: stored.certPem, keyPem: "PRIVATE KEY" }, logger: noopLogger, metrics: noopMetrics });
    const entry = { token: "PRIVATE", sign: "PRIVATE", expiresAt: 9999999999999, issuedAt: 1 };
    await first.store.put("certificate:wsfe", entry);
    expect(await first.store.get("certificate:wsfe")).toEqual(entry);
    expect(await first.store.get("certificate:ws_sr_constancia_inscripcion")).toBeNull();
    await first.store.put("certificate:ws_sr_constancia_inscripcion", { ...entry, token: "OTHER" });
    expect(await first.store.get("certificate:wsfe")).toEqual(entry);
    await runHistoryProbe(load, "secret", fetchFn);
    const second = vi.mocked(createCredentialTaCache).mock.calls[1]?.[0];
    if (!second) throw Error("factory-not-called");
    expect(second.store).not.toBe(first.store);
    expect(await second.store.get("certificate:wsfe")).toBeNull();
    expect(await second.store.get("certificate:ws_sr_constancia_inscripcion")).toBeNull();
    expect(getTicket.mock.calls).toEqual([["wsfe"], ["ws_sr_constancia_inscripcion"], ["wsfe"], ["ws_sr_constancia_inscripcion"]]);
    expect(events).toEqual(["BEGIN READ ONLY", "select", "ROLLBACK", "close", "BEGIN READ ONLY", "select", "ROLLBACK", "close"]);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(evictTicket).not.toHaveBeenCalled();
  });

  it("includes monotributo actividad while retaining legacy and general activities without duplicates", () => {
    const xml = `<Envelope><Body><getPersona_v2Response><personaReturn><datosGenerales><idPersona>20329642330</idPersona></datosGenerales><datosMonotributo><categoriaMonotributo><idCategoria>10</idCategoria></categoriaMonotributo><actividadMonotributista><idActividad>620100</idActividad></actividadMonotributista><actividad><idActividad>620100</idActividad></actividad><actividad><idActividad>620400</idActividad><descripcionActividad>PRIVATE NAME</descripcionActividad></actividad></datosMonotributo><datosRegimenGeneral><actividad><idActividad>620200</idActividad></actividad><actividad><idActividad>620300</idActividad></actividad></datosRegimenGeneral></personaReturn></getPersona_v2Response></Body></Envelope>`;
    expect(parseHistoryCategory(xml, "20329642330")).toEqual({ status: "found", categoryId: 10, activityIds: [620100, 620400, 620200, 620300] });
  });

  it("distinguishes absent category from provider errors and exposes only documented IDs", () => {
    const response = (data: string) => `<Envelope><Body><getPersona_v2Response><personaReturn><datosGenerales><idPersona>20329642330</idPersona></datosGenerales>${data}</personaReturn></getPersona_v2Response></Body></Envelope>`;
    expect(parseHistoryCategory(response(""), "20329642330")).toEqual({ status: "absent", activityIds: [] });
    expect(parseHistoryCategory(response("<datosMonotributo><categoriaMonotributo><idCategoria>10</idCategoria><descripcionCategoria>PRIVATE NAME</descripcionCategoria></categoriaMonotributo><actividadMonotributista><idActividad>620100</idActividad></actividadMonotributista></datosMonotributo>"), "20329642330")).toEqual({ status: "found", categoryId: 10, activityIds: [620100] });
    expect(() => parseHistoryCategory(response("<errorMonotributo>PRIVATE</errorMonotributo>"), "20329642330")).toThrow();
  });
});
