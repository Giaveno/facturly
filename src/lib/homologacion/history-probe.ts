import { XMLParser, XMLValidator } from "fast-xml-parser";
import { WSAA_HOMOLOGACION_URL, WSFE_HOMOLOGACION_URL, PADRON_HOMOLOGACION_URL, ARCA_SERVICE_PADRON } from "@/adapters/arca/constants";
import type { WsaaTransport } from "@/adapters/arca/wsaa";
import { createCredentialTaCache } from "@/adapters/arca/credential-ta-cache";
import type { TaCacheEntry, TaCacheStore } from "@/adapters/arca/ta-cache";
import { noopLogger, noopMetrics } from "@/adapters/arca/logger";
import { HOMOLOGACION_CALL_MS } from "@/adapters/arca/timeouts";
import { ArcaQueryError } from "@/adapters/arca/query-diagnostics";
import { ArcaError } from "@/adapters/arca/errors";
import { WsfeClient } from "@/adapters/arca/wsfe";
import { buildPadronLookupEnvelope, parsePadronLookup } from "@/adapters/arca/padron-lookup";
import { inspectCertificate, assertKeyMatchesCertificate } from "@/lib/credentials/pem";
import { decryptPrivateKey, deriveAesKey } from "@/lib/db/credentials";
import type { StoredCredentials } from "@/lib/db/credentials-repository";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface FailureDiagnostic {
  category: "timeout" | "network" | "http" | "soap-fault" | "invalid-response" | "denied" | "unclassified";
  httpStatus?: number;
  faultCode?: "alreadyAuthenticated" | "cms.cert.untrusted" | "service-unauthorized" | "unclassified";
}

class HistoryProbeError extends Error {
  constructor(readonly diagnostic: FailureDiagnostic, message: string = diagnostic.category) { super(message); }
}

function faultCode(value: unknown): NonNullable<FailureDiagnostic["faultCode"]> {
  if (typeof value !== "string") return "unclassified";
  const code = value.split(":").pop();
  if (code === "coe.alreadyAuthenticated" || code === "alreadyAuthenticated") return "alreadyAuthenticated";
  if (code === "cms.cert.untrusted") return "cms.cert.untrusted";
  if (code === "coe.notAuthorized" || code === "coe.service.notAuthorized") return "service-unauthorized";
  return "unclassified";
}

function failureDiagnostic(error: unknown, signal?: AbortSignal): FailureDiagnostic {
  if (signal?.aborted || (record(error) && (error.name === "TimeoutError" || error.name === "AbortError"))) return { category: "timeout" };
  if (error instanceof HistoryProbeError) return error.diagnostic;
  const query = error instanceof ArcaQueryError ? error.diagnostic : error instanceof ArcaError ? error : undefined;
  if (query) {
    if (query.category === "timeout" || query.category === "network") return { category: query.category };
    if (query.category === "http") return { category: "http", ...(typeof query.httpStatus === "number" && Number.isInteger(query.httpStatus) && query.httpStatus >= 100 && query.httpStatus <= 599 ? { httpStatus: query.httpStatus } : {}) };
    if (query.category === "soap-fault") return { category: "soap-fault", faultCode: faultCode(query.faultcode) };
    if (query.category === "malformed-response" || query.category === "response-too-large") return { category: "invalid-response" };
  }
  const cause = record(error) && record(error.cause) ? error.cause : undefined;
  const code = record(error) && typeof error.code === "string" ? error.code : cause?.code;
  if (typeof code === "string") {
    if (["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(code)) return { category: "timeout" };
    if (["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_SOCKET", "ERR_TLS_CERT_ALTNAME_INVALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_HAS_EXPIRED"].includes(code)) return { category: "network" };
  }
  return { category: "unclassified" };
}

function xmlBody(xml: string): Record<string, unknown> {
  try {
    if (xml.length > 1_048_576 || /<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw Error();
    const parsed: unknown = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false }).parse(xml);
    if (!record(parsed) || !record(parsed.Envelope) || !record(parsed.Envelope.Body)) throw Error();
    return parsed.Envelope.Body;
  } catch { throw new HistoryProbeError({ category: "invalid-response" }); }
}

export function createHistoryTransport(fetchFn: typeof fetch, wholeSignal: AbortSignal): WsaaTransport {
  let calls = 0;
  return { async post(url, body, headers) {
    const request = xmlBody(body);
    const operations = Object.keys(request);
    const allowed = url === WSFE_HOMOLOGACION_URL ? ["FEDummy", "FEParamGetPtosVenta", "FECompUltimoAutorizado", "FECompConsultar"] : url === PADRON_HOMOLOGACION_URL ? ["getPersona_v2"] : [];
    const permitted = (operation: string) => url === WSAA_HOMOLOGACION_URL ? operation === "loginCms" : allowed.includes(operation);
    const actions = Object.entries(headers).filter(([key]) => key.toLowerCase() === "soapaction");
    const expectedAction = url === WSFE_HOMOLOGACION_URL ? `"http://ar.gov.afip.dif.FEV1/${operations[0]}"` : "";
    if (operations.length !== 1 || !operations.every(operation => permitted(operation) && !Array.isArray(request[operation])) || actions.length > 1 || actions.some(([, action]) => action !== expectedAction)) throw new HistoryProbeError({ category: "denied" }, "transport-denied");
    if (wholeSignal.aborted) throw new HistoryProbeError({ category: "timeout" });
    if (calls >= 20) throw new HistoryProbeError({ category: "denied" }, "budget-exhausted");
    calls++;
    const signal = AbortSignal.any([wholeSignal, AbortSignal.timeout(HOMOLOGACION_CALL_MS)]);
    let response: Response;
    try { response = await fetchFn(url, { method: "POST", body, headers, redirect: "error", cache: "no-store", signal }); }
    catch (error) { throw new HistoryProbeError(failureDiagnostic(error, signal)); }
    if (Number(response.headers.get("content-length")) > 1_048_576) throw new HistoryProbeError({ category: "invalid-response" });
    if (!response.body) throw new HistoryProbeError(response.ok ? { category: "invalid-response" } : { category: "http", httpStatus: response.status });
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 1_048_576) throw new HistoryProbeError({ category: "invalid-response" });
        chunks.push(chunk.value);
      }
    } catch (error) { throw new HistoryProbeError(failureDiagnostic(error, signal)); }
    finally { await reader.cancel().catch(() => {}); }
    const text = Buffer.concat(chunks).toString("utf8");
    let data: Record<string, unknown>;
    try { data = xmlBody(text); }
    catch { throw new HistoryProbeError(response.ok ? { category: "invalid-response" } : { category: "http", httpStatus: response.status }); }
    if ("Fault" in data) {
      const fault = data.Fault;
      const code = faultCode(record(fault) ? fault.faultcode : undefined);
      if (url === WSAA_HOMOLOGACION_URL && code === "alreadyAuthenticated") throw new AlreadyAuthenticated();
      throw new HistoryProbeError({ category: "soap-fault", faultCode: code });
    }
    if (!response.ok) throw new HistoryProbeError({ category: "http", httpStatus: response.status });
    return text;
  } };
}

class AlreadyAuthenticated extends HistoryProbeError {
  constructor() { super({ category: "soap-fault", faultCode: "alreadyAuthenticated" }); }
}

export async function loadHistoryCredentials(connection: { query(sql: string): Promise<unknown>; close(): Promise<void> }, select: () => Promise<StoredCredentials | null>): Promise<StoredCredentials | null> {
  try {
    await connection.query("BEGIN READ ONLY");
    return await select();
  } finally {
    try { await connection.query("ROLLBACK"); }
    finally { await connection.close(); }
  }
}

export interface HistoryCategory {
  status: "not-run" | "found" | "absent" | "error";
  categoryId?: number;
  activityIds?: number[];
}

export function parseHistoryCategory(xml: string, cuit: string): HistoryCategory {
  const lookup = parsePadronLookup(xml, cuit);
  if (lookup.status === "not_found") return { status: "absent", activityIds: [] };
  const response = xmlBody(xml).getPersona_v2Response;
  if (!record(response) || !record(response.personaReturn)) throw new HistoryProbeError({ category: "invalid-response" });
  const person = response.personaReturn;
  const mono = record(person.datosMonotributo) ? person.datosMonotributo : {};
  const general = record(person.datosRegimenGeneral) ? person.datosRegimenGeneral : {};
  const id = (value: unknown): number | undefined => typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
  const categoryId = record(mono.categoriaMonotributo) ? id(mono.categoriaMonotributo.idCategoria) : undefined;
  const activityIds: number[] = [];
  for (const section of [mono.actividadMonotributista, mono.actividad, general.actividad]) {
    for (const item of Array.isArray(section) ? section : section === undefined ? [] : [section]) {
      const activity = record(item) ? id(item.idActividad) : undefined;
      if (activity === undefined) throw new HistoryProbeError({ category: "invalid-response" });
      if (!activityIds.includes(activity)) activityIds.push(activity);
    }
  }
  if (mono.categoriaMonotributo !== undefined && categoryId === undefined) throw new HistoryProbeError({ category: "invalid-response" });
  return { status: categoryId === undefined ? "absent" : "found", ...(categoryId === undefined ? {} : { categoryId }), activityIds: activityIds.slice(0, 100) };
}

interface HistoryInvoice {
  point: number;
  type: 11;
  number: number;
  date: string | null;
  totalCentavos: number | null;
  netCentavos: number | null;
  ivaCentavos: number | null;
}
export interface HistoryReport {
  environment: "homologacion";
  status: "complete" | "partial" | "failed";
  history: { status: "not-run" | "complete" | "error"; invoices: HistoryInvoice[]; points?: number[] };
  category: HistoryCategory;
  errors: string[];
  diagnostics?: Array<FailureDiagnostic & { stage: string }>;
}
function emptyReport(): HistoryReport {
  return { environment: "homologacion", status: "failed", history: { status: "not-run", invoices: [] }, category: { status: "not-run" }, errors: [] };
}

export async function runHistoryProbe(load: () => Promise<StoredCredentials | null>, aesKey: string, fetchFn: typeof fetch = fetch): Promise<HistoryReport> {
  const report = emptyReport();
  const signal = AbortSignal.timeout(90000);
  let credentials: { certPem: string; keyPem: string };
  let cuit: string;
  try {
    const stored = await load();
    signal.throwIfAborted();
    if (!stored) throw Error("missing");
    const certificate = inspectCertificate(stored.certPem);
    const start = Date.parse(certificate.notBefore), end = Date.parse(certificate.notAfter);
    if (!certificate.cuit || !Number.isFinite(start) || !Number.isFinite(end) || start > Date.now() || end <= Date.now()) throw Error("invalid");
    credentials = { certPem: stored.certPem, keyPem: decryptPrivateKey(stored.encryptedKey, deriveAesKey(aesKey)) };
    assertKeyMatchesCertificate(credentials.certPem, credentials.keyPem);
    cuit = certificate.cuit;
  } catch { report.errors.push("prerequisites-failed"); return report; }
  const transport = createHistoryTransport(fetchFn, signal);
  const entries = new Map<string, TaCacheEntry>();
  const store: TaCacheStore = {
    get: async key => entries.get(key) ?? null,
    put: async (key, entry) => { entries.set(key, entry); },
  };
  const cache = createCredentialTaCache({ url: WSAA_HOMOLOGACION_URL, credentials, transport, store, logger: noopLogger, metrics: noopMetrics });
  const wsfe = new WsfeClient({ url: WSFE_HOMOLOGACION_URL, transport });
  let stage = "wsfe-auth-failed";
  try {
    const ta = await cache.get("wsfe");
    stage = "history-query-failed";
    const auth = { token: ta.token, sign: ta.sign, cuit };
    const points = await wsfe.getPointsOfSale(auth);
    report.history.points = points.map(point => point.number);
    for (const point of points.filter(point => point.status === "available" && point.emissionType === "CAE").slice(0, 2)) {
      const number = await wsfe.ultimoAutorizado(auth, { ptoVta: point.number, cbteTipo: 11 });
      if (number <= 0) continue;
      const invoice = await wsfe.consultarComprobante(auth, { ptoVta: point.number, cbteTipo: 11, cbteNro: number });
      if (invoice.ptoVta !== point.number || invoice.cbteTipo !== 11 || invoice.cbteNro !== number) throw new HistoryProbeError({ category: "invalid-response" });
      report.history.invoices.push({ point: point.number, type: 11, number, date: invoice.fechaEmision, totalCentavos: invoice.impTotalCentavos, netCentavos: invoice.impNetoCentavos, ivaCentavos: invoice.impIvaCentavos });
    }
    report.history.status = "complete";
  } catch (error) {
    report.history.status = "error";
    report.errors.push(error instanceof AlreadyAuthenticated ? "wsaa-already-authenticated" : stage);
    (report.diagnostics ??= []).push({ stage, ...failureDiagnostic(error) });
    if (error instanceof AlreadyAuthenticated) return report;
  }
  stage = "constancia-auth-failed";
  try {
    const ta = await cache.get(ARCA_SERVICE_PADRON);
    stage = "category-query-failed";
    const xml = await transport.post(PADRON_HOMOLOGACION_URL, buildPadronLookupEnvelope({ token: ta.token, sign: ta.sign, cuitRepresentada: cuit }, cuit), { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "" });
    report.category = parseHistoryCategory(xml, cuit);
  } catch (error) {
    report.category = { status: "error" };
    report.errors.push(error instanceof AlreadyAuthenticated ? "wsaa-already-authenticated" : stage);
    (report.diagnostics ??= []).push({ stage, ...failureDiagnostic(error) });
  }
  report.status = report.errors.length ? (report.history.status === "complete" || report.category.status === "found" || report.category.status === "absent" || report.history.invoices.length > 0 ? "partial" : "failed") : "complete";
  return report;
}

export async function runHistoryCli(run: () => Promise<HistoryReport>, stdout: (text: string) => void, stderr: (text: string) => void): Promise<number> {
  void stderr; // Keep the CLI contract and never print sensitive diagnostic errors.
  let report: HistoryReport;
  try { report = await run(); }
  catch { report = emptyReport(); report.errors.push("prerequisites-failed"); }
  stdout(JSON.stringify(report));
  return report.status === "complete" ? 0 : 2;
}
