import { XMLParser, XMLValidator } from "fast-xml-parser";
import { WSAA_PRODUCTION_URL, WSFE_PRODUCTION_URL } from "@/adapters/arca/constants";
import { ArcaAuthError, ArcaBusinessError, classifyFaultCode, parseSoapFault } from "@/adapters/arca/errors";
import type { HttpTransport } from "@/adapters/arca/http";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function parse(xml: string): unknown {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw failure();
  return new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false }).parse(xml);
}
function failure() { return new ArcaBusinessError("Diagnostic transport failed."); }
function permitted(url: string, xml: string, headers: Record<string, string>) {
  const parsed = parse(xml);
  if (!record(parsed) || !record(parsed.Envelope) || !record(parsed.Envelope.Body)) return false;
  const body = parsed.Envelope.Body;
  const operation = url === WSAA_PRODUCTION_URL ? "loginCms" : url === WSFE_PRODUCTION_URL ? "FEParamGetPtosVenta" : "";
  if (!operation || Object.keys(body).length !== 1 || !record(body[operation])) return false;
  const action = operation === "loginCms" ? "" : '"http://ar.gov.afip.dif.FEV1/FEParamGetPtosVenta"';
  if (headers.SOAPAction !== action) return false;
  const payload = body[operation];
  if (operation === "loginCms") return Object.keys(payload).join() === "in0" && typeof payload.in0 === "string" && /^[A-Za-z0-9+/=]+$/.test(payload.in0);
  if (Object.keys(payload).join() !== "Auth" || !record(payload.Auth)) return false;
  return Object.keys(payload.Auth).sort().join() === "Cuit,Sign,Token" && Object.values(payload.Auth).every(value => typeof value === "string");
}

export function createDiagnosticTransport({ fetchFn = fetch, timeoutMs = 20_000 }: { fetchFn?: typeof fetch; timeoutMs?: number } = {}): HttpTransport {
  return { async post(url, body, headers) {
    if (!permitted(url, body, headers)) throw failure();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(failure()); }, timeoutMs);
    });
    const request = async () => {
      const response = await fetchFn(url, { method: "POST", body, headers, redirect: "error", cache: "no-store", signal: controller.signal });
      if (Number(response.headers.get("content-length")) > 1_048_576 || !response.body) throw failure();
      const reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => {}); };
      controller.signal.addEventListener("abort", cancel, { once: true });
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          controller.signal.throwIfAborted();
          const { done, value } = await reader.read();
          controller.signal.throwIfAborted();
          if (done) break;
          size += value.byteLength;
          if (size > 1_048_576) throw failure();
          chunks.push(value);
        }
      } finally { controller.signal.removeEventListener("abort", cancel); cancel(); }
      const text = Buffer.concat(chunks).toString("utf8");
      parse(text);
      const fault = parseSoapFault(text);
      if (fault) {
        if (classifyFaultCode(fault.faultcode) === "auth") throw new ArcaAuthError("Authentication or representation failed.");
        throw new ArcaBusinessError("Diagnostic transport failed.", { faultcode: fault.faultcode });
      }
      if (response.status === 401 || response.status === 403) throw new ArcaAuthError("Authentication or representation failed.");
      if (!response.ok) throw failure();
      return text;
    };
    try { return await Promise.race([request(), timeout]); }
    catch (error) { throw error instanceof ArcaAuthError || error instanceof ArcaBusinessError ? error : failure(); }
    finally { clearTimeout(timer!); controller.abort(); }
  } };
}
