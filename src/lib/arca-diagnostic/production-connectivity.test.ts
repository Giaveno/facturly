import { describe, expect, it, vi } from "vitest";
import { generateSelfSignedCert } from "@/test-support/pkcs7";
import { certificateFingerprint } from "@/adapters/arca/credential-ta-cache";
import { WSAA_PRODUCTION_URL, WSFE_PRODUCTION_URL } from "@/adapters/arca/constants";
import type { TaCacheEntry } from "@/adapters/arca/ta-cache";
import { checkProductionConnectivity } from "./production-connectivity";
import { runCli } from "./cli";

const pair = generateSelfSignedCert("representative.example");
const input = { environment: "production", certificate: "synthetic-cert", privateKey: "synthetic-key", representedCuit: "20123456786", pointOfSale: 2 };
const args = ["--environment", input.environment, "--certificate", input.certificate, "--private-key", input.privateKey, "--represented-cuit", input.representedCuit, "--point-of-sale", String(input.pointOfSale)];
const ticket = { token: "SECRET_TOKEN", sign: "SECRET_SIGN", expiresAt: Date.now() + 3600000, issuedAt: Date.now() };
function setup(cached = true, point = "<Nro>2</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado>") {
  const entries = new Map<string, TaCacheEntry>([["unrelated", ticket]]);
  const key = `${WSAA_PRODUCTION_URL}:${certificateFingerprint(pair.certPem)}:wsfe`;
  if (cached) entries.set(key, ticket);
  const store = { get: vi.fn(async (k: string) => entries.get(k) ?? null), put: vi.fn(async (k: string, entry: TaCacheEntry) => { entries.set(k, entry); }), delete: vi.fn() };
  const transport = { post: vi.fn(async (url: string) => url === WSAA_PRODUCTION_URL ?
    `<Envelope><Body><loginCmsResponse><loginCmsReturn><![CDATA[<loginTicketResponse><header><expirationTime>${new Date(ticket.expiresAt).toISOString()}</expirationTime></header><credentials><token>SECRET_TOKEN</token><sign>SECRET_SIGN</sign></credentials></loginTicketResponse>]]></loginCmsReturn></loginCmsResponse></Body></Envelope>` :
    `<Envelope><Body><FEParamGetPtosVentaResponse><FEParamGetPtosVentaResult><ResultGet><PtoVenta>${point}</PtoVenta></ResultGet></FEParamGetPtosVentaResult></FEParamGetPtosVentaResponse></Body></Envelope>`) };
  const readFile = vi.fn(async (path: string) => path === input.certificate ? pair.certPem : pair.keyPem);
  const getStore = vi.fn(async () => store);
  return { entries, key, store, transport, readFile, getStore, databaseUrl: "synthetic-db", clock: () => new Date(ticket.issuedAt) };
}
describe("production connectivity service", () => {
  it.each([
    ["", "no", "missing", "omitted", "omitted"],
    ["<EmisionTipo/>", "yes", "string", "0", '\"\"'],
    ["<EmisionTipo>cae</EmisionTipo>", "yes", "string", "3", '\"cae\"'],
    ["<EmisionTipo>123</EmisionTipo>", "yes", "string", "3", '\"123\"'],
    ["<EmisionTipo>true</EmisionTipo>", "yes", "string", "4", '\"true\"'],
    ["<EmisionTipo>NULL</EmisionTipo>", "yes", "string", "4", '\"NULL\"'],
    ["<EmisionTipo>TOKEN</EmisionTipo>", "yes", "string", "5", '\"TOKEN\"'],
    ["<EmisionTipo>   </EmisionTipo>", "yes", "string", "3", '\"   \"'],
    ["<EmisionTipo>&quot;\\</EmisionTipo>", "yes", "string", "2", '\"\\\"\\\\\"'],
    ["<EmisionTipo>abcdefgh</EmisionTipo>", "yes", "string", "8", '\"abcdefgh\"'],
    ["<EmisionTipo>abcdefghi</EmisionTipo>", "yes", "string", "9", '\"abcdefghi\"'],
    ["<EmisionTipo>SECRET_TOKEN</EmisionTipo>", "yes", "string", "12", '\"SECRET_TOKEN\"'],
    ["<EmisionTipo>A1234567890123456</EmisionTipo>", "yes", "string", "17", '\"A1234567890123456\"'],
    [`<EmisionTipo>${"a".repeat(32)}</EmisionTipo>`, "yes", "string", "32", JSON.stringify("a".repeat(32))],
    [`<EmisionTipo>${"a".repeat(33)}</EmisionTipo>`, "yes", "string", "33", "omitted"],
    ["<EmisionTipo><![CDATA[abcdefgh\n\u001bé\u2028]]></EmisionTipo>", "yes", "string", "12", '\"abcdefgh\\n\\u001b\\u00e9\\u2028\"'],
    ["<EmisionTipo><![CDATA[a\n\u001bé\u2028]]></EmisionTipo>", "yes", "string", "5", '\"a\\n\\u001b\\u00e9\\u2028\"'],
    ["<EmisionTipo><nested>SECRET_TOKEN</nested></EmisionTipo>", "yes", "object", "omitted", "omitted"],
    ["<EmisionTipo>SECRET_TOKEN</EmisionTipo><EmisionTipo>SECRET_SIGN</EmisionTipo>", "yes", "array", "omitted", "omitted"],
  ])("prints only the selected unnormalized field: %s", async (emissionXml, presence, type, length, value) => {
    const deps = setup(true, `<Nro>3</Nro><EmisionTipo>OTHER_SECRET</EmisionTipo><Bloqueado>S</Bloqueado></PtoVenta><PtoVenta><Nro>2</Nro>${emissionXml}<Bloqueado>N</Bloqueado><FchBaja>NULL</FchBaja>`);
    const result = await runCli(args, value => checkProductionConnectivity(value, deps));
    expect(result.exitCode).toBe(5);
    expect(result.stdout).toBe("");
    expect(result.stderr.slice(result.stderr.indexOf("EmisionTipo present:"))).toBe(`EmisionTipo present: ${presence}\nEmisionTipo type: ${type}\nEmisionTipo length: ${length}\nEmisionTipo value: ${value}\n`);
    expect(result.stderr).toMatch(/^[\x20-\x7e\n]*$/);
    expect(result.stderr.split("\n")).toHaveLength(11);
    expect(result.stderr).not.toContain("OTHER_SECRET");
    if (!value.includes("SECRET_TOKEN")) expect(result.stderr).not.toContain("SECRET_TOKEN");
    expect(result.stderr).not.toContain("SECRET_SIGN");
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.store.put).not.toHaveBeenCalled();
    expect(deps.store.delete).not.toHaveBeenCalled();
    expect(deps.entries).toEqual(new Map([["unrelated", ticket], [deps.key, ticket]]));
  });
  it.each(["CAE", " CAE "])("accepts the intended NULL sentinel with existing XML normalization and preserves raw observation: %s", async emission => {
    const deps = setup(true, `<Nro>2</Nro><EmisionTipo>${emission}</EmisionTipo><Bloqueado>N</Bloqueado><FchBaja>NULL</FchBaja>`);
    expect(await runCli(args, value => checkProductionConnectivity(value, deps))).toEqual({
      exitCode: 0,
      stdout: `Production connectivity: configured point of sale available for CAE.\nEmission type: CAE\nBlocked: no\nDeregistration date: unknown\nFchBaja marker: NULL\nEmission code: CAE\nEmisionTipo present: yes\nEmisionTipo type: string\nEmisionTipo length: ${emission.length}\nEmisionTipo value: ${JSON.stringify(emission)}\n`,
      stderr: "",
    });
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.store.put).not.toHaveBeenCalled();
    expect(deps.store.delete).not.toHaveBeenCalled();
    expect(deps.entries).toEqual(new Map([["unrelated", ticket], [deps.key, ticket]]));
  });
  it("cache hit reuses canonical production scope without login or write; represented CUIT is independent", async () => {
    const deps = setup();
    expect(await checkProductionConnectivity(input, deps)).toEqual({ classification: "available_cae", point: { emissionObservation: { present: true, type: "string", length: 3, escapedValue: '\"CAE\"' }, emissionType: "CAE", emissionCode: "CAE", blocked: false, deregisteredOn: null, deregistrationMarker: "absent" } });
    expect(deps.store.get).toHaveBeenCalledWith(deps.key);
    expect(deps.store.put).not.toHaveBeenCalled();
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.transport.post.mock.calls[0]?.[0]).toBe(WSFE_PRODUCTION_URL);
    expect(JSON.stringify(deps.transport.post.mock.calls)).toContain("20123456786");
    expect(deps.entries.get("unrelated")).toEqual(ticket);
    expect(deps.store.delete).not.toHaveBeenCalled();
  });
  it("cold cache logs in once and persists only scoped technical ticket", async () => {
    const deps = setup(false);
    expect(await checkProductionConnectivity(input, deps)).toEqual({ classification: "available_cae", point: { emissionObservation: { present: true, type: "string", length: 3, escapedValue: '\"CAE\"' }, emissionType: "CAE", emissionCode: "CAE", blocked: false, deregisteredOn: null, deregistrationMarker: "absent" } });
    expect(deps.transport.post).toHaveBeenCalledTimes(2);
    expect(deps.store.put).toHaveBeenCalledExactlyOnceWith(deps.key, ticket);
    expect(deps.entries.get("unrelated")).toEqual(ticket);
    expect(deps.store.delete).not.toHaveBeenCalled();
  });
  it.each(["expired", "future", "mismatch", "missing-db", "invalid-input"])("rejects %s before cache/network", async kind => {
    const deps = setup();
    if (kind === "expired") deps.clock = () => new Date("2100-01-01");
    if (kind === "future") deps.clock = () => new Date("2000-01-01");
    if (kind === "mismatch") deps.readFile.mockImplementation(async path => path === input.certificate ? pair.certPem : generateSelfSignedCert().keyPem);
    if (kind === "missing-db") deps.databaseUrl = "";
    await expect(checkProductionConnectivity(kind === "invalid-input" ? { ...input, pointOfSale: 0 } : input, deps)).rejects.toThrow();
    expect(deps.getStore).not.toHaveBeenCalled();
    expect(deps.transport.post).not.toHaveBeenCalled();
    if (["missing-db", "invalid-input"].includes(kind)) expect(deps.readFile).not.toHaveBeenCalled();
  });
  it.each([
    ["<Nro>3</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado>", "not_returned"],
    ["<Nro>2</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>S</Bloqueado>", "not_available_cae"],
    ["<Nro>2</Nro><EmisionTipo>CAEA</EmisionTipo><Bloqueado>N</Bloqueado>", "not_available_cae"],
    ["<Nro>2</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado><FchBaja>20250101</FchBaja>", "not_available_cae"],
  ])("fails closed for unavailable configured point", async (point, classification) => {
    const deps = setup(true, point);
    expect(await checkProductionConnectivity(input, deps)).toMatchObject({ classification });
    expect(deps.store.put).not.toHaveBeenCalled();
  });
  it.each([
    ["", "absent", "available_cae", null],
    ["<FchBaja/>", "empty", "available_cae", null],
    ["<FchBaja>NULL</FchBaja>", "NULL", "available_cae", null],
    ["<FchBaja>00000000</FchBaja>", "zero sentinel", "not_available_cae", null],
    ["<FchBaja>20250101</FchBaja>", "date", "not_available_cae", "2025-01-01"],
    ["<FchBaja>20250230</FchBaja>", "unknown", "not_available_cae", null],
    ["<FchBaja>SECRET_SENTINEL</FchBaja>", "unknown", "not_available_cae", null],
    ["<FchBaja><nested>SECRET_SENTINEL</nested></FchBaja>", "unknown", "not_available_cae", null],
  ])("reports bounded selected point date marker %s", async (dateXml, deregistrationMarker, classification, deregisteredOn) => {
    const deps = setup(true, `<Nro>2</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado>${dateXml}`);
    expect(await checkProductionConnectivity(input, deps)).toEqual({ classification, point: { emissionObservation: { present: true, type: "string", length: 3, escapedValue: '\"CAE\"' }, emissionType: "CAE", emissionCode: "CAE", blocked: false, deregisteredOn, deregistrationMarker } });
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.store.put).not.toHaveBeenCalled();
    expect(deps.store.delete).not.toHaveBeenCalled();
  });
  it("omits long selected values and unrelated provider fields", async () => {
    const longValue = "SECRET_TOKEN_" + "X".repeat(20);
    expect(longValue).toHaveLength(33);
    const deps = setup(true, `<Nro>3</Nro><EmisionTipo>CAEA</EmisionTipo><Bloqueado>S</Bloqueado><FchBaja>20250101</FchBaja></PtoVenta><PtoVenta><Nro>2</Nro><EmisionTipo>${longValue}</EmisionTipo><Bloqueado>SECRET_SIGN</Bloqueado><FchBaja>SECRET_SENTINEL</FchBaja>`);
    const report = await checkProductionConnectivity(input, deps);
    expect(report).toEqual({ classification: "not_available_cae", point: { emissionObservation: { present: true, type: "string", length: 33, escapedValue: null }, emissionType: "unknown", emissionCode: null, blocked: null, deregisteredOn: null, deregistrationMarker: "unknown" } });
    expect(await runCli(args, async () => report)).toEqual({ exitCode: 5, stdout: "", stderr: "Production connectivity: configured point of sale not_available_cae.\nEmission type: unknown\nBlocked: unknown\nDeregistration date: unknown\nFchBaja marker: unknown\nEmission code: unknown\nEmisionTipo present: yes\nEmisionTipo type: string\nEmisionTipo length: 33\nEmisionTipo value: omitted\n" });
  });
  it.each([
    ["<EmisionTipo>CAEM</EmisionTipo>", "CAEM"],
    ["<EmisionTipo>CAEA</EmisionTipo>", "CAEA"],
    ["<EmisionTipo>A123456789012345</EmisionTipo>", "A123456789012345"],
    ["<EmisionTipo>A1234567890123456</EmisionTipo>", null],
    ["<EmisionTipo>SECRET_SENTINEL</EmisionTipo>", null],
    ["<EmisionTipo>SECRET_TOKEN</EmisionTipo>", null],
    ["<EmisionTipo>caem</EmisionTipo>", null],
    ["<EmisionTipo>CAE&#10;M</EmisionTipo>", null],
    ["<EmisionTipo>CAE&#27;[31m</EmisionTipo>", null],
    ["<EmisionTipo><nested>CAEM</nested></EmisionTipo>", null],
    ["<EmisionTipo>CAEM</EmisionTipo><EmisionTipo>CAE</EmisionTipo>", null],
    ["<EmisionTipo/>", null],
    ["", null],
  ])("observes only the selected point's bounded emission code: %s", async (emissionXml, emissionCode) => {
    const deps = setup(true, `<Nro>3</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>S</Bloqueado></PtoVenta><PtoVenta><Nro>2</Nro>${emissionXml}<Bloqueado>N</Bloqueado><FchBaja>NULL</FchBaja>`);
    const report = await checkProductionConnectivity(input, deps);
    expect(report).toMatchObject({ classification: "not_available_cae", point: { emissionType: emissionCode === "CAEA" ? "CAEA" : "unknown", emissionCode, blocked: false, deregisteredOn: null, deregistrationMarker: "NULL" } });
    expect(await runCli(args, async () => report)).toEqual({ exitCode: 5, stdout: "", stderr: `Production connectivity: configured point of sale not_available_cae.\nEmission type: ${emissionCode === "CAEA" ? "CAEA" : "unknown"}\nBlocked: no\nDeregistration date: unknown\nFchBaja marker: NULL\nEmission code: ${emissionCode ?? "unknown"}\nEmisionTipo present: ${report.point?.emissionObservation.present ? "yes" : "no"}\nEmisionTipo type: ${report.point?.emissionObservation.type}\nEmisionTipo length: ${report.point?.emissionObservation.type === "string" ? report.point.emissionObservation.length : "omitted"}\nEmisionTipo value: ${report.point?.emissionObservation.type === "string" ? report.point.emissionObservation.escapedValue ?? "omitted" : "omitted"}\n` });
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.store.put).not.toHaveBeenCalled();
    expect(deps.store.delete).not.toHaveBeenCalled();
    expect(deps.entries).toEqual(new Map([["unrelated", ticket], [deps.key, ticket]]));
  });
  it("missing point has no details", async () => {
    const deps = setup(true, "<Nro>3</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado>");
    expect(await checkProductionConnectivity(input, deps)).toEqual({ classification: "not_returned", point: null });
  });
  it.each(["malformed", "timeout"])("sanitizes %s without retry or cache mutation", async kind => {
    const deps = setup();
    if (kind === "malformed") deps.transport.post.mockResolvedValue("<SECRET_SENTINEL>");
    else deps.transport.post.mockRejectedValue(new Error("SECRET_SENTINEL"));
    expect(await runCli(args, value => checkProductionConnectivity(value, deps))).toEqual({ exitCode: 4, stdout: "", stderr: "Production connectivity failed at wsfe.\n" });
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.store.put).not.toHaveBeenCalled();
    expect(deps.store.delete).not.toHaveBeenCalled();
  });
  it("auth rejection never evicts or retries", async () => {
    const deps = setup();
    deps.transport.post.mockResolvedValue("<Envelope><Body><FEParamGetPtosVentaResponse><FEParamGetPtosVentaResult><Errors><Err><Code>601</Code><Msg>SECRET_SENTINEL</Msg></Err></Errors></FEParamGetPtosVentaResult></FEParamGetPtosVentaResponse></Body></Envelope>");
    expect(await runCli(args, value => checkProductionConnectivity(value, deps))).toEqual({ exitCode: 3, stdout: "", stderr: "Authentication or representation failed.\n" });
    expect(deps.transport.post).toHaveBeenCalledTimes(1);
    expect(deps.store.delete).not.toHaveBeenCalled();
    expect(deps.store.put).not.toHaveBeenCalled();
  });
});
