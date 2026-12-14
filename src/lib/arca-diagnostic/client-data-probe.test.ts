import { beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import forge from "node-forge";
import { createCredentialTaCache } from "@/adapters/arca/credential-ta-cache";
import { inspectCertificate } from "@/lib/credentials/pem";
import { WSAA_PRODUCTION_URL, WSFE_PRODUCTION_URL, PADRON_PRODUCTION_URL, WSFE_HOMOLOGACION_URL } from "@/adapters/arca/constants";
import { buildFeParamGetPtosVentaEnvelope, buildFecompConsultarEnvelope, buildFecompUltimoAutorizadoEnvelope } from "@/adapters/arca/wsfe";
import { buildPadronLookupEnvelope } from "@/adapters/arca/padron-lookup";
import { AUTHORIZED_CLIENT_ID, createClientDataTransport, loadClientData, runClientDataProbe, runClientDataCli, parseClientCategory } from "./client-data-probe";

vi.mock("@/adapters/arca/credential-ta-cache", () => ({ certificateFingerprint: vi.fn(() => "fingerprint"), createCredentialTaCache: vi.fn() }));
vi.mock("@/lib/credentials/pem", () => ({ inspectCertificate: vi.fn(), assertKeyMatchesCertificate: vi.fn() }));
vi.mock("@/lib/db/credentials", () => ({ decryptPrivateKey: vi.fn(() => "PRIVATE KEY"), deriveAesKey: vi.fn(() => Buffer.alloc(32)) }));
const target = { id: "7d678171-b632-46a0-a997-99c25b749e5c", razonSocial: "Eduardo Giaveno", cuit: "20329642330", condicionIva: "monotributista", ptoVta: 2 };
const holder = "20111111112";
const stored = { certPem: "CERTIFICATE", encryptedKey: { keyCiphertext: "SECRET", iv: "SECRET", authTag: "SECRET" } };
const auth = { token: "SECRET_TOKEN", sign: "SECRET_SIGN", cuit: target.cuit };
const entry = { token: auth.token, sign: auth.sign, issuedAt: Date.now(), expiresAt: Date.now() + 3600000 };
const seed = new Map([[`${WSAA_PRODUCTION_URL}:fingerprint:wsfe`, entry], [`${WSAA_PRODUCTION_URL}:fingerprint:ws_sr_constancia_inscripcion`, entry]]);
const get = vi.fn<ReturnType<typeof createCredentialTaCache>["get"]>();
const evict = vi.fn<ReturnType<typeof createCredentialTaCache>["evict"]>();
const soap = (body: string) => `<Envelope><Body>${body}</Body></Envelope>`;
const category = (data = "") => soap(`<getPersona_v2Response><personaReturn><datosGenerales><idPersona>${target.cuit}</idPersona><razonSocial>PRIVATE NAME</razonSocial></datosGenerales>${data}</personaReturn></getPersona_v2Response>`);
const snapshot = () => ({ target, stored, tickets: new Map(seed), approved: [{ point: 2, type: 11, number: 3 }] });
const headers = (operation: string) => ({ "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"http://ar.gov.afip.dif.FEV1/${operation}"` });
beforeEach(() => {
  vi.restoreAllMocks();
  get.mockReset().mockResolvedValue({ token: auth.token, sign: auth.sign, expirationTime: "2099-01-01" });
  evict.mockReset();
  vi.mocked(createCredentialTaCache).mockReset().mockReturnValue({ get, evict });
  vi.mocked(inspectCertificate).mockReturnValue({ cuit: holder, fingerprint: "fingerprint", subjectCn: "PRIVATE NAME", notBefore: "2020-01-01", notAfter: "2099-01-01" });
});

it("pins parameterized client SELECT, scoped cache reads and identity-only comparison; closes before returning", async () => {
  const events: string[] = [];
  const query = vi.fn(async (sql: string, values?: string[]) => {
    events.push(sql);
    if (sql.includes("FROM clients")) { expect(values).toEqual([AUTHORIZED_CLIENT_ID]); expect(sql).toContain("WHERE id = $1"); return { rows: [target] }; }
    if (sql.includes("FROM comprobantes")) { expect(values).toEqual([AUTHORIZED_CLIENT_ID, target.cuit]); expect(sql).not.toMatch(/SELECT \*/i); return { rows: [{ point: 2, type: 11, number: 3 }] }; }
    return { rows: [] };
  });
  const cached = vi.fn(async (key: string) => seed.get(key) ?? null);
  const result = await loadClientData({ query, close: async () => { events.push("closed-and-pool-ended"); } }, { get: async () => stored }, { get: cached });
  expect(result.target).toEqual(target);
  expect(result.tickets).toEqual(seed);
  expect(cached.mock.calls).toEqual([...seed.keys()].map(key => [key]));
  expect(events[0]).toBe("BEGIN READ ONLY");
  expect(events.slice(-2)).toEqual(["ROLLBACK", "closed-and-pool-ended"]);
  expect(events.join(" ")).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
});

it.each([{ ...target, id: "other" }, { ...target, razonSocial: "Another company" }])("rejects an unapproved resolved client and still closes", async row => {
  const repository = { get: vi.fn(async () => stored) }, cache = { get: vi.fn(async () => entry) };
  const close = vi.fn(async () => {});
  const query = vi.fn(async () => ({ rows: [row] }));
  await expect(loadClientData({ query, close }, repository, cache)).rejects.toThrow();
  expect(repository.get).not.toHaveBeenCalled(); expect(cache.get).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  expect(query.mock.calls.at(-1)).toEqual(["ROLLBACK"]);
});

it("rejects emission, alternate endpoints, mixed/repeated operations, wrong target, wrong holder and payload additions before fetch", async () => {
  const fetchFn = vi.fn<typeof fetch>();
  const transport = createClientDataTransport(fetchFn, AbortSignal.timeout(180000), target.cuit, holder);
  const valid = buildFeParamGetPtosVentaEnvelope(auth);
  for (const [url, body, h] of [
    [WSFE_HOMOLOGACION_URL, valid, headers("FEParamGetPtosVenta")],
    [WSFE_PRODUCTION_URL + "?redirect", valid, headers("FEParamGetPtosVenta")],
    [WSFE_PRODUCTION_URL, valid.replaceAll("FEParamGetPtosVenta", "FECAESolicitar"), headers("FECAESolicitar")],
    [WSFE_PRODUCTION_URL, valid.replace(target.cuit, holder), headers("FEParamGetPtosVenta")],
    [WSFE_PRODUCTION_URL, valid.replace("</soapenv:Body>", "<FECAESolicitar/></soapenv:Body>"), headers("FEParamGetPtosVenta")],
    [WSFE_PRODUCTION_URL, valid.replace("</ar:Auth>", "<ar:Cuit>123</ar:Cuit></ar:Auth>"), headers("FEParamGetPtosVenta")],
    [WSFE_PRODUCTION_URL, valid, headers("FECAESolicitar")],
    [PADRON_PRODUCTION_URL, buildPadronLookupEnvelope({ ...auth, cuitRepresentada: holder }, holder), {}],
    [PADRON_PRODUCTION_URL, buildPadronLookupEnvelope({ ...auth, cuitRepresentada: target.cuit }, target.cuit), {}],
    [WSFE_PRODUCTION_URL, buildFecompUltimoAutorizadoEnvelope(auth, { ptoVta: 2, cbteTipo: 1 }), headers("FECompUltimoAutorizado")],
  ] satisfies Array<[string, string, Record<string, string>]>) await expect(transport.post(url, body, h)).rejects.toThrow();
  expect(fetchFn).not.toHaveBeenCalled();
});

it("sets redirect:error, enforces 24-call/20-second limits and no retry", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response(soap("<ok/>")));
  const transport = createClientDataTransport(fetchFn, new AbortController().signal, target.cuit, holder);
  for (let i = 0; i < 24; i++) await transport.post(WSFE_PRODUCTION_URL, buildFeParamGetPtosVentaEnvelope(auth), headers("FEParamGetPtosVenta"));
  await expect(transport.post(WSFE_PRODUCTION_URL, buildFeParamGetPtosVentaEnvelope(auth), headers("FEParamGetPtosVenta"))).rejects.toThrow();
  expect(fetchFn).toHaveBeenCalledTimes(24); expect(timeout.mock.calls).toEqual(Array.from({ length: 24 }, () => [20000]));
  expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
});

it("rejects an unapproved snapshot before auth or fetch and emits only fixed JSON with exit2", async () => {
  const fetchFn = vi.fn<typeof fetch>(), out: string[] = [], err: string[] = [];
  const code = await runClientDataCli(() => runClientDataProbe(async () => ({ ...snapshot(), target: { ...target, id: "other" } }), "SECRET", fetchFn), text => out.push(text), text => err.push(text));
  expect(code).toBe(2); expect(get).not.toHaveBeenCalled(); expect(fetchFn).not.toHaveBeenCalled(); expect(err).toEqual([]);
  expect(out).toEqual(['{"client":"Eduardo Giaveno","environment":"production","sampleOnly":true,"coverageUnknown":true,"status":"partial","points":[],"series":[],"documents":[],"totals":[],"category":{"status":"not-run"},"comparison":{"status":"omitted"},"diagnostics":[{"stage":"prerequisites","category":"denied"}]}']);
});

const pointResponse = soap('<FEParamGetPtosVentaResponse><FEParamGetPtosVentaResult><ResultGet>' + [3, 2, 4].map(n => `<PtoVenta><Nro>${n}</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado></PtoVenta>`).join("") + '</ResultGet></FEParamGetPtosVentaResult></FEParamGetPtosVentaResponse>');
function responder(categoryFails = false, absent = false): typeof fetch {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const body = String(init?.body);
    if (url === PADRON_PRODUCTION_URL) {
      expect(body).toContain(`<cuitRepresentada>${holder}</cuitRepresentada>`); expect(body).toContain(`<idPersona>${target.cuit}</idPersona>`);
      return categoryFails ? new Response("SECRET", { status: 403 }) : new Response(category('<datosMonotributo><categoriaMonotributo><idCategoria>10</idCategoria><descripcionCategoria>CATEGORIA B</descripcionCategoria><periodo>202601</periodo></categoriaMonotributo></datosMonotributo>'));
    }
    expect(body).toContain(`<ar:Cuit>${target.cuit}</ar:Cuit>`);
    if (body.includes("FEParamGetPtosVenta")) return new Response(pointResponse);
    if (body.includes("FECompUltimoAutorizado")) return new Response(soap('<FECompUltimoAutorizadoResponse><FECompUltimoAutorizadoResult><CbteNro>3</CbteNro></FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse>'));
    const point = /<ar:PtoVta>(\d+)/.exec(body)?.[1], type = /<ar:CbteTipo>(\d+)/.exec(body)?.[1], number = /<ar:CbteNro>(\d+)/.exec(body)?.[1];
    const result = absent ? '<Errors><Err><Code>602</Code><Msg>SECRET</Msg></Err></Errors>' : `<ResultGet><PtoVta>${point}</PtoVta><CbteTipo>${type}</CbteTipo><CbteDesde>${number}</CbteDesde><CbteHasta>${number}</CbteHasta><Resultado>A</Resultado><EmisionTipo>CAE</EmisionTipo><CodAutorizacion>12345678901234</CodAutorizacion><FchVto>20260201</FchVto><CbteFch>2026010${number}</CbteFch><ImpTotal>10.25</ImpTotal><MonId>${point === "2" ? "PES" : "DOL"}</MonId><DocTipo>80</DocTipo><DocNro>${target.cuit}</DocNro></ResultGet>`;
    return new Response(soap(`<FECompConsultarResponse><FECompConsultarResult>${result}</FECompConsultarResult></FECompConsultarResponse>`));
  });
}

it("samples latest two for types11/12/13 at max2 points preferring2, signed grouped currencies, no secrets, exit0", async () => {
  const fetchFn = responder(), out: string[] = [], err: string[] = [];
  const code = await runClientDataCli(() => runClientDataProbe(async () => snapshot(), "SECRET", fetchFn), text => out.push(text), text => err.push(text));
  expect(code).toBe(0); expect(err).toEqual([]); expect(fetchFn).toHaveBeenCalledTimes(20);
  const report: unknown = JSON.parse(out[0] ?? "");
  expect(report).toMatchObject({ sampleOnly: true, coverageUnknown: true, status: "complete", category: { status: "found", letter: "B", period: 202601 }, comparison: { status: "compared", matched: 1, notPresent: 11 }, totals: expect.arrayContaining([
    { currency: "PES", month: "2026-01", type: 11, totalCentavos: 2050, count: 2, firstDate: "20260102", lastDate: "20260103" },
    { currency: "DOL", month: "2026-01", type: 12, totalCentavos: 2050, count: 2, firstDate: "20260102", lastDate: "20260103" },
    { currency: "PES", month: "2026-01", type: 13, totalCentavos: -2050, count: 2, firstDate: "20260102", lastDate: "20260103" },
  ]) });
  expect(out[0]).not.toMatch(/SECRET|PRIVATE|20329642330|20111111112|12345678901234|https:|recipient|docNro|cae/i);
  const calls = vi.mocked(fetchFn).mock.calls.map(call => String(call[1]?.body));
  expect(calls.filter(body => body.includes("FECompConsultar"))).toHaveLength(12);
  expect(calls.find(body => body.includes("FECompConsultar"))).toContain("<ar:PtoVta>2</ar:PtoVta>");
  expect(calls.join("")).not.toContain("<ar:PtoVta>4</ar:PtoVta>"); expect(get.mock.calls).toEqual([["wsfe"], ["ws_sr_constancia_inscripcion"]]); expect(evict).not.toHaveBeenCalled();
  const options = vi.mocked(createCredentialTaCache).mock.calls[0]?.[0];
  expect(options).toBeDefined();
  for (const [key, value] of seed) expect(await options?.store.get(key)).toEqual(value);
  await options?.store.put("new-memory-ticket", entry);
  expect(await options?.store.get("new-memory-ticket")).toEqual(entry); expect(seed.has("new-memory-ticket")).toBe(false);
});

it("keeps WSFE successes when optional category fails, exit2, and handles only602 as absence", async () => {
  const out: string[] = [];
  expect(await runClientDataCli(() => runClientDataProbe(async () => snapshot(), "SECRET", responder(true, true)), text => out.push(text), () => {})).toBe(2);
  expect(JSON.parse(out[0] ?? "")).toMatchObject({ status: "partial", documents: [], totals: [], series: expect.arrayContaining([{ point: 2, type: 11, lastNumber: 3, absentNumbers: [3, 2] }]), diagnostics: [{ stage: "category", category: "http", httpStatus: 403 }] });
  const bad = vi.fn<typeof fetch>().mockImplementation(async () => new Response(pointResponse.replace(/<ResultGet>[\s\S]*<\/ResultGet>/, '<Errors><Err><Code>601</Code><Msg>SECRET</Msg></Err></Errors>')));
  const report = await runClientDataProbe(async () => snapshot(), "SECRET", bad);
  expect(report.status).toBe("partial"); expect(report.series).toEqual([]); expect(report.diagnostics).toContainEqual({ stage: "points", category: "denied" });
});

it("extracts the category letter from an official activity-qualified description", () => {
  const xml = category("<datosMonotributo><categoriaMonotributo><idCategoria>36</idCategoria><descripcionCategoria>B LOCACIONES DE SERVICIO</descripcionCategoria><periodo>202601</periodo></categoriaMonotributo></datosMonotributo>");
  expect(parseClientCategory(xml, target.cuit)).toEqual({ status: "found", letter: "B", categoryId: 36, period: 202601, activities: [] });
});

it("strictly projects category letters, numeric activity IDs and periods without arbitrary text", () => {
  const data = (description: string) => category(`<datosMonotributo><categoriaMonotributo><idCategoria>10</idCategoria><descripcionCategoria>${description}</descripcionCategoria><periodo>202601</periodo></categoriaMonotributo><actividadMonotributista><idActividad>620100</idActividad><periodo>202501</periodo><descripcionActividad>PRIVATE</descripcionActividad></actividadMonotributista></datosMonotributo>`);
  expect(parseClientCategory(data("CATEGORIA K"), target.cuit)).toEqual({ status: "found", letter: "K", categoryId: 10, period: 202601, activities: [{ id: 620100, period: 202501 }] });
  expect(parseClientCategory(data("PRIVATE"), target.cuit)).toEqual({ status: "found", categoryId: 10, period: 202601, activities: [{ id: 620100, period: 202501 }] });
});

it.each([
  { kind: "timeout", expected: { category: "timeout" } },
  { kind: "network", expected: { category: "network" } },
  { kind: "http", expected: { category: "http", httpStatus: 503 } },
  { kind: "malformed", expected: { category: "malformed" } },
  { kind: "fault", expected: { category: "soap-fault", faultCode: "coe.notAuthorized" } },
  { kind: "unknown-fault", expected: { category: "soap-fault", faultCode: "unknown" } },
  { kind: "redirect", expected: { category: "denied" } },
])("preserves categorical $kind failures without text, retries, false zero or receiver data", async ({ kind, expected }) => {
  const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => {
    if (kind === "timeout") throw new DOMException("SECRET", "TimeoutError");
    if (kind === "network") throw new TypeError("SECRET");
    if (kind === "http") return new Response("SECRET", { status: 503 });
    if (kind === "malformed") return new Response("SECRET");
    if (kind === "redirect") return new Response("SECRET", { status: 302, headers: { Location: "https://unapproved.invalid" } });
    return new Response(soap(`<Fault><faultcode>${kind === "fault" ? "ns:coe.notAuthorized" : "SECRET"}</faultcode><faultstring>SECRET</faultstring></Fault>`), { status: 500 });
  });
  const out: string[] = [], err: string[] = [];
  expect(await runClientDataCli(() => runClientDataProbe(async () => snapshot(), "SECRET", fetchFn), text => out.push(text), text => err.push(text))).toBe(2);
  expect(JSON.parse(out[0] ?? "")).toMatchObject({ series: [], documents: [], totals: [], category: { status: "error" }, diagnostics: [{ stage: "points", ...expected }, { stage: "category", ...expected }] });
  expect(out[0]).not.toMatch(/SECRET|https:|20329642330|20111111112/); expect(err).toEqual([]); expect(fetchFn).toHaveBeenCalledTimes(2); expect(evict).not.toHaveBeenCalled();
});

it("reuses valid scoped persisted entries through the REAL cache factory without any WSAA call or persistent writes", async () => {
  const actual = await vi.importActual<typeof import("@/adapters/arca/credential-ta-cache")>("@/adapters/arca/credential-ta-cache");
  const keys = forge.pki.rsa.generateKeyPair(1024), cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey; cert.serialNumber = "01"; cert.validity.notBefore = new Date("2020-01-01"); cert.validity.notAfter = new Date("2099-01-01");
  cert.setSubject([{ name: "commonName", value: "offline test" }]); cert.setIssuer([{ name: "commonName", value: "offline test" }]); cert.sign(keys.privateKey);
  const certPem = forge.pki.certificateToPem(cert), fingerprint = actual.certificateFingerprint(certPem);
  const tickets = new Map([[`${WSAA_PRODUCTION_URL}:${fingerprint}:wsfe`, entry], [`${WSAA_PRODUCTION_URL}:${fingerprint}:ws_sr_constancia_inscripcion`, entry]]);
  vi.mocked(createCredentialTaCache).mockImplementation(actual.createCredentialTaCache);
  const fetchFn = responder();
  const report = await runClientDataProbe(async () => ({ ...snapshot(), stored: { ...stored, certPem }, tickets }), "SECRET", fetchFn);
  expect(report.status).toBe("complete"); expect(fetchFn).toHaveBeenCalledTimes(20);
  expect(vi.mocked(fetchFn).mock.calls.every(call => call[0] !== WSAA_PRODUCTION_URL)).toBe(true);
  expect(tickets.size).toBe(2); expect([...tickets.values()]).toEqual([entry, entry]);
});

it("keeps entrypoint argument-free, shared-auth only, and avoids live execution in tests", () => {
  const script = readFileSync("scripts/arca-client-data-readonly.ts", "utf8");
  const source = readFileSync("src/lib/arca-diagnostic/client-data-probe.ts", "utf8");
  expect(script).toContain("process.argv.length !== 2"); expect(script).toContain("process.loadEnvFile("); expect(script).toContain("pool.end()");
  expect(source).toContain("createCredentialTaCache("); expect(source).not.toMatch(/\.evict\(|new WsaaClient|\.loginCms\(|\.solicitar\(/);
  expect(script + source).not.toMatch(/console\.(error|warn)|BEGIN READ WRITE|FECAESolicitar|\.insert\(|\.update\(|\.delete\(/);
});
