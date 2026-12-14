import { expect, it, vi } from "vitest";
import { buildFecaesolicitarEnvelope, fecaReqToSolicitar, parseFecompConsultarResponse, WsfeClient } from "@/adapters/arca/wsfe";
import type { FECAEReq } from "@/ports/arca-gateway";
const base: FECAEReq = { cuit: "20123456786", ptoVta: 1, cbteTipo: 11, cbteNro: 1, receptorDocTipo: 99, receptorDocNro: 0, condicionIvaReceptorId: 5, receptorRazonSocial: "Consumidor Final", fechaEmision: "2026-11-03", fechaVto: "2026-11-03", moneda: "PES", cotizacion: 1, importeNeto: 10000, importeIva: 0, importeTotal: 10000 };
const auth = { cuit: base.cuit, token: "synthetic-token", sign: "synthetic-sign" };
it.each([2, 3] satisfies (2 | 3)[])("serializes actual service period and payment due for concept %s", concepto => {
  const request = fecaReqToSolicitar({ ...base, concepto, serviceFrom: "2026-11-01", serviceTo: "2026-11-03", paymentDue: "2026-11-10" });
  const xml = buildFecaesolicitarEnvelope(auth, request);
  for (const field of [`<ar:Concepto>${concepto}</ar:Concepto>`, "<ar:FchServDesde>20261101</ar:FchServDesde>", "<ar:FchServHasta>20261103</ar:FchServHasta>", "<ar:FchVtoPago>20261110</ar:FchVtoPago>"]) expect(xml).toContain(field);
  expect(xml).not.toContain("<ar:Iva>");
});
it("preserves product requests without service fields and rejects missing dates before transport", async () => {
  const product = buildFecaesolicitarEnvelope(auth, fecaReqToSolicitar(base));
  expect(product).toContain("<ar:Concepto>1</ar:Concepto>");
  expect(product).not.toMatch(/FchServ|FchVtoPago/);
  expect(() => fecaReqToSolicitar({ ...base, concepto: 2 })).toThrow(/servicio/);
  const transport = { post: vi.fn<() => Promise<string>>() };
  const wsfe = new WsfeClient({ url: "https://synthetic.invalid", transport });
  await expect(wsfe.solicitar(auth, { ...fecaReqToSolicitar(base), concepto: 3 })).rejects.toThrow(/servicio/);
  expect(transport.post).not.toHaveBeenCalled();
});
it("retains real service dates in read-only fiscal reconciliation evidence", () => {
  const xml = '<Envelope><Body><FECompConsultarResponse><FECompConsultarResult><ResultGet><Resultado>A</Resultado><EmisionTipo>CAE</EmisionTipo><CodAutorizacion>12345678901234</CodAutorizacion><FchVto>20261113</FchVto><Concepto>2</Concepto><FchServDesde>20261101</FchServDesde><FchServHasta>20261103</FchServHasta><FchVtoPago>20261110</FchVtoPago></ResultGet></FECompConsultarResult></FECompConsultarResponse></Body></Envelope>';
  expect(parseFecompConsultarResponse(xml)).toMatchObject({ concepto: 2, serviceFrom: "20261101", serviceTo: "20261103", paymentDue: "20261110" });
});
