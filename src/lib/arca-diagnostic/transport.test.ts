import { describe, expect, it, vi } from "vitest";
import { createDiagnosticTransport } from "./transport";
import { WSAA_PRODUCTION_URL, WSFE_PRODUCTION_URL } from "@/adapters/arca/constants";
import { buildLoginCmsEnvelope } from "@/adapters/arca/wsaa";
import { buildFeParamGetPtosVentaEnvelope } from "@/adapters/arca/wsfe";

const headers = { SOAPAction: '"http://ar.gov.afip.dif.FEV1/FEParamGetPtosVenta"' };
const request = buildFeParamGetPtosVentaEnvelope({ token: "SECRET", sign: "SECRET", cuit: "20123456786" });
describe("deny before dispatch", () => {
  it.each([
    ["https://example.com", request, headers],
    [WSAA_PRODUCTION_URL, request, headers],
    [WSFE_PRODUCTION_URL, request.replaceAll("FEParamGetPtosVenta", "FECAESolicitar"), headers],
    [WSFE_PRODUCTION_URL, request.replace("</soapenv:Body>", "<ar:Other/></soapenv:Body>"), headers],
    [WSFE_PRODUCTION_URL, request, { SOAPAction: "other" }],
  ])("denies unapproved request", async (url, body, h) => {
    const fetchFn = vi.fn<typeof fetch>();
    await expect(createDiagnosticTransport({ fetchFn }).post(url, body, h)).rejects.toThrow("Diagnostic transport failed.");
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("permits only fixed production calls, without redirects", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response("<ok/>"));
    const transport = createDiagnosticTransport({ fetchFn });
    await transport.post(WSAA_PRODUCTION_URL, buildLoginCmsEnvelope("abc"), { SOAPAction: "" });
    await transport.post(WSFE_PRODUCTION_URL, request, headers);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", method: "POST", cache: "no-store" });
  });
  it.each(["http", "fault", "malformed", "oversized", "network", "timeout"])("bounds and sanitizes %s", async kind => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => {
      if (kind === "network") throw new Error("SECRET_SENTINEL");
      if (kind === "timeout") return new Promise(() => {});
      return new Response(kind === "fault" ? "<Envelope><Body><Fault><faultstring>SECRET_SENTINEL</faultstring></Fault></Body></Envelope>" : kind === "malformed" ? "SECRET_SENTINEL" : kind === "oversized" ? "x".repeat(1_048_577) : "<ok/>", { status: kind === "http" ? 500 : 200 });
    });
    await expect(createDiagnosticTransport({ fetchFn, timeoutMs: 10 }).post(WSFE_PRODUCTION_URL, request, headers)).rejects.toThrow("Diagnostic transport failed.");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
