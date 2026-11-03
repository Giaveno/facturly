import { describe, expect, it, vi } from "vitest";
import { buildFeParamGetPtosVentaEnvelope, parseFeParamGetPtosVentaResponse, WsfeClient } from "./wsfe";

const response = (content: string) => `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><FEParamGetPtosVentaResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FEParamGetPtosVentaResult>${content}</FEParamGetPtosVentaResult></FEParamGetPtosVentaResponse></s:Body></s:Envelope>`;
const point = (nro = "12345", emission = "CAE", blocked = "N", date = "") => `<PtoVenta><Nro>${nro}</Nro><EmisionTipo>${emission}</EmisionTipo><Bloqueado>${blocked}</Bloqueado>${date}</PtoVenta>`;
describe("FEParamGetPtosVenta read-only protocol", () => {
  it("builds only the authenticated query and uses its SOAPAction", async () => {
    const auth = { token: "token<&", sign: "sign<&", cuit: "30710145764" };
    const xml = buildFeParamGetPtosVentaEnvelope(auth);
    expect(xml).toContain("<ar:FEParamGetPtosVenta>"); expect(xml).toContain("token&lt;&amp;");
    expect(xml).not.toMatch(/FECAESolicitar|PtoVta|CbteTipo/);
    const transport = { post: vi.fn(async () => response("")) };
    expect(await new WsfeClient({ url: "trusted", transport }).getPointsOfSale(auth)).toEqual([]);
    expect(transport.post).toHaveBeenCalledWith("trusted", xml, expect.objectContaining({ SOAPAction: '"http://ar.gov.afip.dif.FEV1/FEParamGetPtosVenta"' }));
  });
  it("parses singleton, multiple and no points without losing five-digit numbers", () => {
    expect(parseFeParamGetPtosVentaResponse(response(`<ResultGet>${point()}</ResultGet>`))).toEqual([{ number: 12345, emissionType: "CAE", blocked: false, deregisteredOn: null, status: "available" }]);
    const result = parseFeParamGetPtosVentaResponse(response(`<ResultGet>${point("1", "CAE", "S")}${point("2", "CAEA")}${point("99998", "CAE", "N", "<FchBaja>20261028</FchBaja>")}</ResultGet>`));
    expect(result.map(p => p.status)).toEqual(["blocked", "available", "deregistered"]);
    expect(result[2]?.deregisteredOn).toBe("2026-10-28");
    for (const empty of ["", "<ResultGet/>", "<ResultGet></ResultGet>"]) expect(parseFeParamGetPtosVentaResponse(response(empty))).toEqual([]);
  });
  it.each([
    ["CAE - Monotributo", ""],
    ["CAE", "<FchBaja>NULL</FchBaja>"],
    ["CAE - Monotributo", "<FchBaja>NULL</FchBaja>"],
  ])("accepts the exact evidenced production label and no-deregistration sentinel: %s %s", (emission, date) => {
    expect(parseFeParamGetPtosVentaResponse(response(`<ResultGet>${point("1", emission, "N", date)}</ResultGet>`))).toEqual([
      { number: 1, emissionType: "CAE", blocked: false, deregisteredOn: null, status: "available" },
    ]);
  });
  it("preserves exact CAE and CAEA with omitted or empty deregistration dates", () => {
    for (const emissionType of ["CAE", "CAEA"]) {
      for (const date of ["", "<FchBaja/>"]) {
        expect(parseFeParamGetPtosVentaResponse(response(`<ResultGet>${point("1", emissionType, "N", date)}</ResultGet>`))).toEqual([
          { number: 1, emissionType, blocked: false, deregisteredOn: null, status: "available" },
        ]);
      }
    }
  });
  it.each([
    ["CAE - Monotributo", "S", "NULL", "CAE", true, null, "blocked"],
    ["CAE - Monotributo", "?", "NULL", "CAE", null, null, "unknown"],
    ["CAE - Monotributo", "N", "20260230", "CAE", false, null, "unknown"],
    ["CAE - Monotributo", "N", "20261028", "CAE", false, "2026-10-28", "deregistered"],
    ["CAE - Other", "N", "NULL", "unknown", false, null, "unknown"],
    ["CAE - Monotributo extra", "N", "NULL", "unknown", false, null, "unknown"],
    ["CAEA - Monotributo", "N", "NULL", "unknown", false, null, "unknown"],
    ["cae - monotributo", "N", "NULL", "unknown", false, null, "unknown"],
    ["CAE", "N", "null", "CAE", false, null, "unknown"],
    ["CAE", "N", "NUL", "CAE", false, null, "unknown"],
  ])("keeps production compatibility fail-closed: %s %s %s", (emission, blocked, date, emissionType, blockedValue, deregisteredOn, status) => {
    expect(parseFeParamGetPtosVentaResponse(response(`<ResultGet>${point("1", String(emission), String(blocked), `<FchBaja>${date}</FchBaja>`)}</ResultGet>`))).toEqual([
      { number: 1, emissionType, blocked: blockedValue, deregisteredOn, status },
    ]);
  });
  it.each([
    point("1", "unknown"), point("1", "CAE", "?"), point("1", "CAE", ""),
    point("1", "CAE", "N", "<FchBaja>00000000</FchBaja>"), point("1", "CAE", "N", "<FchBaja>20260230</FchBaja>"),
  ])("never marks unknown flags or malformed dates available: %s", value => {
    expect(parseFeParamGetPtosVentaResponse(response(`<ResultGet>${value}</ResultGet>`))[0]?.status).toBe("unknown");
  });
  it.each(["<bad>", "<Envelope><Body><Fault><faultstring>SECRET</faultstring></Fault></Body></Envelope>", response("<Errors><Err><Code>1</Code><Msg>SECRET</Msg></Err></Errors>"), response(`<ResultGet>${point("0")}</ResultGet>`), response(`<ResultGet>${point("1.2")}</ResultGet>`), response(`<ResultGet>${point("100000")}</ResultGet>`), response(`<ResultGet>${point("1")}${point("1")}</ResultGet>`), response("<ResultGet><other>SECRET</other></ResultGet>")])("rejects malformed and provider error responses without remote text", xml => {
    expect(() => parseFeParamGetPtosVentaResponse(xml)).toThrow("ARCA query failed");
    try { parseFeParamGetPtosVentaResponse(xml); } catch (error) { expect(String(error)).not.toContain("SECRET"); }
  });
});
