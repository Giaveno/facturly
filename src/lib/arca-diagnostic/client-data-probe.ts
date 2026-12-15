import { XMLParser, XMLValidator } from "fast-xml-parser";
import { WSAA_PRODUCTION_URL, WSFE_PRODUCTION_URL, PADRON_PRODUCTION_URL, ARCA_SERVICE_PADRON } from "@/adapters/arca/constants";
import { certificateFingerprint, createCredentialTaCache } from "@/adapters/arca/credential-ta-cache";
import type { TaCacheEntry, TaCacheStore } from "@/adapters/arca/ta-cache";
import type { WsaaTransport } from "@/adapters/arca/wsaa";
import { noopLogger, noopMetrics } from "@/adapters/arca/logger";
import { ArcaError, normalizeFaultCode } from "@/adapters/arca/errors";
import { ArcaQueryError } from "@/adapters/arca/query-diagnostics";
import { buildFeParamGetPtosVentaEnvelope, buildFecompConsultarEnvelope, buildFecompUltimoAutorizadoEnvelope, parseFeParamGetPtosVentaResponse, parseFecompConsultarResponse, parseFecompUltimoAutorizadoResponse } from "@/adapters/arca/wsfe";
import { buildPadronLookupEnvelope, parsePadronLookup } from "@/adapters/arca/padron-lookup";
import { inspectCertificate, assertKeyMatchesCertificate } from "@/lib/credentials/pem";
import { decryptPrivateKey, deriveAesKey } from "@/lib/db/credentials";
import type { CredentialsRepository, StoredCredentials } from "@/lib/db/credentials-repository";
import { isValidCuit } from "@/domain/cuit";

export const AUTHORIZED_CLIENT_ID = "7d678171-b632-46a0-a997-99c25b749e5c";
interface Target { id: string; razonSocial: string; cuit: string; condicionIva: string; ptoVta: number }
interface Identity { point: number; type: number; number: number }
interface Snapshot { target: Target; stored: StoredCredentials; tickets: Map<string, TaCacheEntry>; approved: Identity[] }
interface Connection { query(sql: string, values?: string[]): Promise<{ rows: unknown[] }>; close(): Promise<void> }
interface Diagnostic {
  stage: string;
  category: "timeout" | "network" | "http" | "soap-fault" | "malformed" | "denied";
  httpStatus?: number;
  faultCode?: ReturnType<typeof normalizeFaultCode>;
}
class ProbeError extends Error {
  constructor(readonly detail: Omit<Diagnostic, "stage">) { super(detail.category); }
}
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function deny(): never { throw new ProbeError({ category: "denied" }); }
function malformed(): never { throw new ProbeError({ category: "malformed" }); }
function numeric(value: unknown, maximum = 999999999, zero = false): number {
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) return malformed();
  const result = Number(value);
  return result >= (zero ? 0 : 1) && result <= maximum ? result : malformed();
}
function validTarget(value: unknown): value is Target {
  return object(value) && value.id === AUTHORIZED_CLIENT_ID && typeof value.razonSocial === "string" && value.razonSocial.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() === "eduardo giaveno" && typeof value.cuit === "string" && /^\d{11}$/.test(value.cuit) && isValidCuit(value.cuit) && value.condicionIva === "monotributista" && value.ptoVta === 2;
}
function identity(value: unknown): value is Identity {
  return object(value) && typeof value.point === "number" && Number.isInteger(value.point) && value.point >= 1 && value.point <= 99999 && typeof value.type === "number" && [11, 12, 13].includes(value.type) && typeof value.number === "number" && Number.isSafeInteger(value.number) && value.number >= 1 && value.number <= 99999999;
}
export async function loadClientData(connection: Connection, repository: CredentialsRepository, cache: Pick<TaCacheStore, "get">): Promise<Snapshot> {
  try {
    await connection.query("BEGIN READ ONLY");
    const selected = await connection.query('SELECT id, razon_social AS "razonSocial", cuit, condicion_iva AS "condicionIva", pto_vta AS "ptoVta" FROM clients WHERE id = $1', [AUTHORIZED_CLIENT_ID]);
    const target = selected.rows[0];
    if (selected.rows.length !== 1 || !validTarget(target)) return deny();
    const stored = await repository.get();
    if (!stored) return deny();
    const fingerprint = certificateFingerprint(stored.certPem);
    const tickets = new Map<string, TaCacheEntry>();
    for (const service of ["wsfe", ARCA_SERVICE_PADRON]) {
      const key = `${WSAA_PRODUCTION_URL}:${fingerprint}:${service}`;
      const entry = await cache.get(key);
      if (entry && entry.token && entry.sign && Number.isFinite(entry.expiresAt) && Number.isFinite(entry.issuedAt) && entry.expiresAt > Date.now()) tickets.set(key, entry);
    }
    const existing = await connection.query('SELECT pto_vta AS point, cbte_tipo AS type, cbte_nro::float8 AS number FROM comprobantes WHERE empresa_id = $1 AND emisor_cuit = $2 AND ambiente = \'produccion\' AND estado = \'aprobado\' AND cbte_tipo IN (11, 12, 13) AND cbte_nro IS NOT NULL', [AUTHORIZED_CLIENT_ID, target.cuit]);
    if (!existing.rows.every(identity)) return malformed();
    return { target, stored, tickets, approved: existing.rows };
  } finally {
    try { await connection.query("ROLLBACK"); }
    finally { await connection.close(); }
  }
}
function bodyOf(xml: string): Record<string, unknown> {
  try {
    if (Buffer.byteLength(xml, "utf8") > 1048576 || /<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) return malformed();
    const parsed: unknown = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false }).parse(xml);
    if (!object(parsed) || Object.keys(parsed).some(key => key !== "Envelope" && key !== "?xml") || !object(parsed.Envelope) || !object(parsed.Envelope.Body) || Object.keys(parsed.Envelope.Body).length !== 1) return malformed();
    return parsed.Envelope.Body;
  } catch { return malformed(); }
}
function keys(value: unknown, expected: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}
function requestAllowed(url: string, xml: string, headers: Record<string, string>, target: string, holder: string): boolean {
  const body = bodyOf(xml), operation = Object.keys(body)[0];
  if (!operation || !object(body[operation])) return false;
  const payload = body[operation];
  const actions = Object.entries(headers).filter(([key]) => key.toLowerCase() === "soapaction");
  if (Object.keys(headers).some(key => !["soapaction", "content-type"].includes(key.toLowerCase())) || actions.length > 1) return false;
  if (url === WSAA_PRODUCTION_URL) {
    return operation === "loginCms" && keys(payload, ["in0"]) && typeof payload.in0 === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(payload.in0) && actions.every(([, value]) => value === "") && /^(?:<\?xml version="1\.0" encoding="UTF-8"\?>)?<soapenv:Envelope xmlns:soapenv="http:\/\/schemas\.xmlsoap\.org\/soap\/envelope\/" xmlns:wsaa="http:\/\/wsaa\.view\.sua\.dvadac\.desein\.afip\.gov"><soapenv:Header\/><soapenv:Body><wsaa:loginCms><wsaa:in0>[A-Za-z0-9+/]+={0,2}<\/wsaa:in0><\/wsaa:loginCms><\/soapenv:Body><\/soapenv:Envelope>$/.test(xml);
  }
  if (url === PADRON_PRODUCTION_URL) {
    return operation === "getPersona_v2" && keys(payload, ["token", "sign", "cuitRepresentada", "idPersona"]) && typeof payload.token === "string" && typeof payload.sign === "string" && payload.cuitRepresentada === holder && payload.idPersona === target && actions.every(([, value]) => value === "") && xml === buildPadronLookupEnvelope({ token: payload.token, sign: payload.sign, cuitRepresentada: holder }, target);
  }
  if (url !== WSFE_PRODUCTION_URL || actions.length !== 1 || actions[0]?.[1] !== `"http://ar.gov.afip.dif.FEV1/${operation}"`) return false;
  const auth = payload.Auth;
  if (!keys(auth, ["Token", "Sign", "Cuit"]) || typeof auth.Token !== "string" || typeof auth.Sign !== "string" || auth.Cuit !== target) return false;
  const credentials = { token: auth.Token, sign: auth.Sign, cuit: target };
  if (operation === "FEParamGetPtosVenta") return xml === buildFeParamGetPtosVentaEnvelope(credentials);
  if (operation === "FECompUltimoAutorizado") {
    const ptoVta = numeric(payload.PtoVta, 99999), cbteTipo = numeric(payload.CbteTipo, 13);
    return [11, 12, 13].includes(cbteTipo) && xml === buildFecompUltimoAutorizadoEnvelope(credentials, { ptoVta, cbteTipo });
  }
  if (operation === "FECompConsultar" && object(payload.FeCompConsReq)) {
    const request = payload.FeCompConsReq;
    const ptoVta = numeric(request.PtoVta, 99999), cbteTipo = numeric(request.CbteTipo, 13), cbteNro = numeric(request.CbteNro, 99999999);
    return [11, 12, 13].includes(cbteTipo) && xml === buildFecompConsultarEnvelope(credentials, { ptoVta, cbteTipo, cbteNro });
  }
  return false;
}
function diagnostic(error: unknown, signal?: AbortSignal): Omit<Diagnostic, "stage"> {
  if (signal?.aborted || (object(error) && (error.name === "AbortError" || error.name === "TimeoutError"))) return { category: "timeout" };
  if (error instanceof ProbeError) return error.detail;
  const query = error instanceof ArcaQueryError ? error.diagnostic : error instanceof ArcaError ? error : undefined;
  if (query) {
    if (query.category === "timeout" || query.category === "network") return { category: query.category };
    if (query.category === "http" && typeof query.httpStatus === "number" && Number.isInteger(query.httpStatus) && query.httpStatus >= 100 && query.httpStatus <= 599) return { category: "http", httpStatus: query.httpStatus };
    if (query.category === "soap-fault") return { category: "soap-fault", faultCode: normalizeFaultCode(query.faultcode) };
    if (query.category === "provider-errors") return { category: "denied" };
    return { category: "malformed" };
  }
  return { category: "network" };
}
export function createClientDataTransport(fetchFn: typeof fetch, wholeSignal: AbortSignal, target: string, holder: string): WsaaTransport {
  if (!/^\d{11}$/.test(target) || !/^\d{11}$/.test(holder)) return deny();
  let calls = 0;
  return { async post(url, body, headers) {
    if (!requestAllowed(url, body, headers, target, holder)) return deny();
    if (wholeSignal.aborted) throw new ProbeError({ category: "timeout" });
    if (calls >= 24) return deny();
    calls++;
    const signal = AbortSignal.any([wholeSignal, AbortSignal.timeout(20000)]);
    try {
      const response = await fetchFn(url, { method: "POST", body, headers, redirect: "error", cache: "no-store", signal });
      if (response.redirected || (response.status >= 300 && response.status < 400)) return deny();
      if (Number(response.headers.get("content-length")) > 1048576) return malformed();
      if (!response.body) throw new ProbeError(response.ok ? { category: "malformed" } : { category: "http", httpStatus: response.status });
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let bytes = 0;
      const aborted = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener("abort", aborted, { once: true });
      try {
        while (true) {
          signal.throwIfAborted();
          const chunk = await reader.read();
          signal.throwIfAborted();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 1048576) return malformed();
          chunks.push(chunk.value);
        }
      } finally { signal.removeEventListener("abort", aborted); await reader.cancel().catch(() => {}); }
      const text = Buffer.concat(chunks).toString("utf8");
      let data: Record<string, unknown>;
      try { data = bodyOf(text); }
      catch { throw new ProbeError(response.ok ? { category: "malformed" } : { category: "http", httpStatus: response.status }); }
      if (Object.hasOwn(data, "Fault")) {
        const fault = data.Fault;
        throw new ProbeError({ category: "soap-fault", faultCode: normalizeFaultCode(object(fault) && typeof fault.faultcode === "string" ? fault.faultcode : undefined) });
      }
      if (!response.ok) throw new ProbeError({ category: "http", httpStatus: response.status });
      return text;
    } catch (error) { throw new ProbeError(diagnostic(error, signal)); }
  } };
}
interface Category {
  status: "not-run" | "found" | "absent" | "error";
  letter?: string;
  categoryId?: number;
  period?: number;
  activities?: Array<{ id: number; period?: number }>;
}
function period(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{4}(0[1-9]|1[0-2])$/.test(value)) return malformed();
  return Number(value);
}
export function parseClientCategory(xml: string, target: string): Category {
  const lookup = parsePadronLookup(xml, target);
  if (lookup.status === "not_found") return { status: "absent", activities: [] };
  const response = bodyOf(xml).getPersona_v2Response;
  if (!object(response) || !object(response.personaReturn)) return malformed();
  const person = response.personaReturn;
  const mono = object(person.datosMonotributo) ? person.datosMonotributo : {};
  const general = object(person.datosRegimenGeneral) ? person.datosRegimenGeneral : {};
  const result: Category = { status: mono.categoriaMonotributo === undefined ? "absent" : "found" };
  if (mono.categoriaMonotributo !== undefined) {
    const category = mono.categoriaMonotributo;
    if (!object(category)) return malformed();
    if (category.idCategoria !== undefined) result.categoryId = numeric(category.idCategoria);
    const description = typeof category.descripcionCategoria === "string" ? category.descripcionCategoria : "";
    const letter = /^(?:CATEGORIA |Categoría |Categoria )?([A-K])(?:$|\s)/.exec(description)?.[1];
    if (letter) result.letter = letter;
    if (!letter && result.categoryId === undefined) return malformed();
    const registered = period(category.periodo);
    if (registered !== undefined) result.period = registered;
  }
  result.activities = [];
  for (const section of [mono.actividadMonotributista, mono.actividad, general.actividad]) {
    const items: unknown[] = Array.isArray(section) ? section : section === undefined ? [] : [section];
    if (items.length > 100) return malformed();
    for (const item of items) {
      if (!object(item)) return malformed();
      const activity: { id: number; period?: number } = { id: numeric(item.idActividad) };
      const registered = period(item.periodo);
      if (registered !== undefined) activity.period = registered;
      if (!result.activities.some(existing => existing.id === activity.id && existing.period === activity.period)) result.activities.push(activity);
    }
  }
  return result;
}
interface Document extends Identity { date: string; currency: string; totalCentavos: number }
interface Total { currency: string; month: string; type: number; totalCentavos: number; count: number; firstDate: string; lastDate: string }
interface Series { point: number; type: number; lastNumber?: number; absentNumbers: number[] }
export interface ClientDataReport {
  client: "Eduardo Giaveno";
  environment: "production";
  sampleOnly: true;
  coverageUnknown: true;
  status: "complete" | "partial";
  points: number[];
  series: Series[];
  documents: Document[];
  totals: Total[];
  category: Category;
  comparison: { status: "omitted" | "compared"; matched?: number; notPresent?: number };
  diagnostics: Diagnostic[];
}
function emptyReport(): ClientDataReport {
  return { client: "Eduardo Giaveno", environment: "production", sampleOnly: true, coverageUnknown: true, status: "partial", points: [], series: [], documents: [], totals: [], category: { status: "not-run" }, comparison: { status: "omitted" }, diagnostics: [] };
}
function only602(error: unknown): boolean {
  const codes = error instanceof ArcaQueryError ? error.diagnostic.providerCodes : error instanceof ArcaError ? error.providerCodes : undefined;
  return codes !== undefined && codes.length > 0 && codes.every(code => code === 602);
}
export async function runClientDataProbe(load: () => Promise<Snapshot>, aesKey: string, fetchFn: typeof fetch = fetch): Promise<ClientDataReport> {
  const report = emptyReport(), signal = AbortSignal.timeout(180000);
  let snapshot: Snapshot, credentials: { certPem: string; keyPem: string }, holder: string;
  try {
    snapshot = await load();
    signal.throwIfAborted();
    if (!validTarget(snapshot.target)) return deny();
    const certificate = inspectCertificate(snapshot.stored.certPem);
    const start = Date.parse(certificate.notBefore), end = Date.parse(certificate.notAfter);
    if (!certificate.cuit || !Number.isFinite(start) || !Number.isFinite(end) || start > Date.now() || end <= Date.now()) return deny();
    holder = certificate.cuit;
    credentials = { certPem: snapshot.stored.certPem, keyPem: decryptPrivateKey(snapshot.stored.encryptedKey, deriveAesKey(aesKey)) };
    assertKeyMatchesCertificate(credentials.certPem, credentials.keyPem);
  } catch { report.diagnostics.push({ stage: "prerequisites", category: signal.aborted ? "timeout" : "denied" }); return report; }
  const entries = new Map(snapshot.tickets);
  const store: TaCacheStore = { get: async key => entries.get(key) ?? null, put: async (key, value) => { entries.set(key, value); } };
  const transport = createClientDataTransport(fetchFn, signal, snapshot.target.cuit, holder);
  const cache = createCredentialTaCache({ url: WSAA_PRODUCTION_URL, credentials, transport, store, logger: noopLogger, metrics: noopMetrics });
  const fail = (stage: string, error: unknown) => { report.diagnostics.push({ stage, ...diagnostic(error, signal) }); };
  let stage = "wsfe-auth";
  try {
    const ta = await cache.get("wsfe");
    const auth = { token: ta.token, sign: ta.sign, cuit: snapshot.target.cuit };
    const post = (operation: string, xml: string) => transport.post(WSFE_PRODUCTION_URL, xml, { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"http://ar.gov.afip.dif.FEV1/${operation}"` });
    stage = "points";
    const points = parseFeParamGetPtosVentaResponse(await post("FEParamGetPtosVenta", buildFeParamGetPtosVentaEnvelope(auth)));
    report.points = points.map(point => point.number);
    const selected = points.filter(point => point.status === "available" && point.emissionType === "CAE").sort((a, b) => Number(b.number === 2) - Number(a.number === 2) || a.number - b.number).slice(0, 2);
    for (const point of selected) for (const type of [11, 12, 13]) {
      const series: Series = { point: point.number, type, absentNumbers: [] };
      report.series.push(series);
      try {
        series.lastNumber = parseFecompUltimoAutorizadoResponse(await post("FECompUltimoAutorizado", buildFecompUltimoAutorizadoEnvelope(auth, { ptoVta: point.number, cbteTipo: type })));
      } catch (error) { fail("last-number", error); continue; }
      for (let number = series.lastNumber; number > 0 && number > series.lastNumber - 2; number--) {
        try {
          const invoice = parseFecompConsultarResponse(await post("FECompConsultar", buildFecompConsultarEnvelope(auth, { ptoVta: point.number, cbteTipo: type, cbteNro: number })));
          if (invoice.ptoVta !== point.number || invoice.cbteTipo !== type || invoice.cbteNro !== number || invoice.resultado !== "A" || invoice.emissionType !== "CAE" || !invoice.fechaEmision || !invoice.moneda || invoice.impTotalCentavos === null) return malformed();
          report.documents.push({ point: point.number, type, number, date: invoice.fechaEmision, currency: invoice.moneda, totalCentavos: invoice.impTotalCentavos * (type === 13 ? -1 : 1) });
        } catch (error) { if (only602(error)) series.absentNumbers.push(number); else fail("consultation", error); }
      }
    }
  } catch (error) { fail(stage, error); }
  stage = "constancia-auth";
  try {
    const ta = await cache.get(ARCA_SERVICE_PADRON);
    stage = "category";
    report.category = parseClientCategory(await transport.post(PADRON_PRODUCTION_URL, buildPadronLookupEnvelope({ token: ta.token, sign: ta.sign, cuitRepresentada: holder }, snapshot.target.cuit), { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "" }), snapshot.target.cuit);
  } catch (error) { report.category = { status: "error" }; fail(stage, error); }
  for (const document of report.documents) {
    const month = `${document.date.slice(0, 4)}-${document.date.slice(4, 6)}`;
    const total = report.totals.find(total => total.currency === document.currency && total.month === month && total.type === document.type);
    if (total) {
      total.totalCentavos += document.totalCentavos; total.count++;
      if (document.date < total.firstDate) total.firstDate = document.date;
      if (document.date > total.lastDate) total.lastDate = document.date;
    } else report.totals.push({ currency: document.currency, month, type: document.type, totalCentavos: document.totalCentavos, count: 1, firstDate: document.date, lastDate: document.date });
  }
  const matched = report.documents.filter(doc => snapshot.approved.some(existing => existing.point === doc.point && existing.type === doc.type && existing.number === doc.number)).length;
  report.comparison = { status: "compared", matched, notPresent: report.documents.length - matched };
  report.status = report.diagnostics.length ? "partial" : "complete";
  return report;
}
export async function runClientDataCli(run: () => Promise<ClientDataReport>, stdout: (text: string) => void, stderr: (text: string) => void): Promise<number> {
  void stderr; // Keep the CLI contract and never print sensitive diagnostic errors.
  let report: ClientDataReport;
  try { report = await run(); }
  catch { report = emptyReport(); report.diagnostics.push({ stage: "prerequisites", category: "denied" }); }
  stdout(JSON.stringify(report));
  return report.status === "complete" ? 0 : 2;
}
