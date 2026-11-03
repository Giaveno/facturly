import { XMLParser, XMLValidator } from "fast-xml-parser";
import { WSAA_PRODUCTION_URL, WSFE_PRODUCTION_URL } from "@/adapters/arca/constants";
import { createCredentialTaCache } from "@/adapters/arca/credential-ta-cache";
import { ArcaAuthError } from "@/adapters/arca/errors";
import type { HttpTransport } from "@/adapters/arca/http";
import { noopLogger } from "@/adapters/arca/logger";
import { ArcaQueryError } from "@/adapters/arca/query-diagnostics";
import type { TaCacheStore } from "@/adapters/arca/ta-cache";
import { WsfeClient, type PointOfSale } from "@/adapters/arca/wsfe";
import { isValidCuit } from "@/domain/cuit";
import { assertKeyMatchesCertificate, inspectCertificate } from "@/lib/credentials/pem";

export interface DiagnosticInput {
  environment: string;
  certificate: string;
  privateKey: string;
  representedCuit: string;
  pointOfSale: number;
}
export type Classification = "available_cae" | "not_returned" | "not_available_cae";
export type DeregistrationMarker = "absent" | "empty" | "NULL" | "zero sentinel" | "date" | "unknown";
export type EmissionObservation =
  | { present: false; type: "missing" }
  | { present: true; type: "string"; length: number; escapedValue: string | null }
  | { present: true; type: "object" | "array" | "number" | "boolean" | "null" };
interface SelectedObservation {
  marker: DeregistrationMarker;
  emissionCode: string | null;
  emissionObservation: EmissionObservation;
}
function observeEmission(value: unknown): EmissionObservation {
  if (value === undefined) return { present: false, type: "missing" };
  if (typeof value === "string") return {
    present: true, type: "string", length: value.length,
    escapedValue: value.length <= 32 ? JSON.stringify(value).replace(/[\u007f-\uffff]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`) : null,
  };
  if (value === null) return { present: true, type: "null" };
  if (Array.isArray(value)) return { present: true, type: "array" };
  if (typeof value === "number") return { present: true, type: "number" };
  if (typeof value === "boolean") return { present: true, type: "boolean" };
  return { present: true, type: "object" };
}
export interface DiagnosticReport {
  classification: Classification;
  point: (Pick<PointOfSale, "emissionType" | "blocked" | "deregisteredOn"> & { deregistrationMarker: DeregistrationMarker; emissionCode: string | null; emissionObservation: EmissionObservation }) | null;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function selectedDateMarker(xml: string, number: number): SelectedObservation {
  const unknown: SelectedObservation = { marker: "unknown", emissionCode: null, emissionObservation: { present: false, type: "missing" } };
  if (xml.length > 1_048_576 || /<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) return unknown;
  const parsed: unknown = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, parseAttributeValue: false, trimValues: false }).parse(xml);
  let node: unknown = parsed;
  for (const key of ["Envelope", "Body", "FEParamGetPtosVentaResponse", "FEParamGetPtosVentaResult", "ResultGet"]) {
    if (!isRecord(node)) return unknown;
    node = node[key];
  }
  if (!isRecord(node)) return unknown;
  const items: unknown[] = Array.isArray(node.PtoVenta) ? node.PtoVenta : [node.PtoVenta];
  if (items.length > 10_000) return unknown;
  const point = items.find(item => isRecord(item) && typeof item.Nro === "string" && /^\d{1,5}$/.test(item.Nro.trim()) && Number(item.Nro) === number);
  if (!isRecord(point)) return unknown;
  const date = typeof point.FchBaja === "string" ? point.FchBaja.trim() : point.FchBaja;
  const code = typeof point.EmisionTipo === "string" ? point.EmisionTipo.trim() : point.EmisionTipo;
  return {
    marker: date === undefined ? "absent" : date === "" ? "empty" : date === "NULL" ? "NULL" :
      date === "00000000" ? "zero sentinel" : typeof date === "string" && /^\d{8}$/.test(date) ? "date" : "unknown",
    emissionCode: typeof code === "string" && /^[A-Z0-9]{1,16}$/.test(code) ? code : null,
    emissionObservation: observeEmission(point.EmisionTipo),
  };
}
export class DiagnosticError extends Error {
  constructor(readonly exitCode: number, message: string) { super(message); }
}
export function validInput(input: DiagnosticInput): boolean {
  return input.environment === "production" && !!input.certificate.trim() && !!input.privateKey.trim() &&
    /^\d{11}$/.test(input.representedCuit) && isValidCuit(input.representedCuit) &&
    Number.isInteger(input.pointOfSale) && input.pointOfSale >= 1 && input.pointOfSale <= 99999;
}
interface Dependencies {
  databaseUrl: string | undefined;
  readFile: (path: string) => Promise<string>;
  getStore: () => Promise<TaCacheStore>;
  transport: HttpTransport;
  clock?: () => Date;
}
export async function checkProductionConnectivity(input: DiagnosticInput, deps: Dependencies): Promise<DiagnosticReport> {
  if (!validInput(input)) throw new DiagnosticError(2, "Invalid arguments. Use --help.");
  if (!deps.databaseUrl?.trim()) throw new DiagnosticError(2, "DATABASE_URL is required.");
  const clock = deps.clock ?? (() => new Date());
  let certPem: string;
  let keyPem: string;
  let validUntil: number;
  try {
    certPem = await deps.readFile(input.certificate);
    keyPem = await deps.readFile(input.privateKey);
    const cert = inspectCertificate(certPem);
    validUntil = Date.parse(cert.notAfter);
    const from = Date.parse(cert.notBefore);
    if (!Number.isFinite(from) || !Number.isFinite(validUntil) || from > clock().getTime() || validUntil <= clock().getTime()) throw new Error();
    assertKeyMatchesCertificate(certPem, keyPem);
  } catch { throw new DiagnosticError(3, "Local certificate validation failed."); }
  let stage: "wsaa" | "wsfe" = "wsaa";
  try {
    const store = await deps.getStore();
    const cache = createCredentialTaCache({ url: WSAA_PRODUCTION_URL, credentials: { certPem, keyPem }, store, transport: deps.transport, clock, logger: noopLogger });
    const ticket = await cache.get("wsfe");
    const expiry = Date.parse(ticket.expirationTime);
    if (!ticket.token.trim() || !ticket.sign.trim() || !Number.isFinite(expiry) || expiry <= clock().getTime()) throw new Error();
    stage = "wsfe";
    let observation: SelectedObservation = { marker: "unknown", emissionCode: null, emissionObservation: { present: false, type: "missing" } };
    const transport: HttpTransport = { post: async (url, body, headers, onDispatched) => {
      const response = await deps.transport.post(url, body, headers, onDispatched);
      observation = selectedDateMarker(response, input.pointOfSale);
      return response;
    } };
    const points = await new WsfeClient({ url: WSFE_PRODUCTION_URL, transport }).getPointsOfSale({ ...ticket, cuit: input.representedCuit });
    if (clock().getTime() >= Math.min(expiry, validUntil)) throw new Error();
    const point = points.find(p => p.number === input.pointOfSale);
    if (!point) return { classification: "not_returned", point: null };
    const deregistrationMarker = observation.marker === "date" && !point.deregisteredOn ? "unknown" : observation.marker;
    return {
      classification: point.status === "available" && point.emissionType === "CAE" ? "available_cae" : "not_available_cae",
      point: { emissionType: point.emissionType, emissionObservation: observation.emissionObservation, emissionCode: observation.emissionCode, blocked: point.blocked, deregisteredOn: point.deregisteredOn, deregistrationMarker },
    };
  } catch (error) {
    if (error instanceof ArcaAuthError || (error instanceof ArcaQueryError && error.diagnostic.providerCodes?.some(code => [600, 601, 603, 604, 605, 606, 607, 608, 609].includes(code)))) throw new DiagnosticError(3, "Authentication or representation failed.");
    throw new DiagnosticError(4, `Production connectivity failed at ${stage}.`);
  }
}
