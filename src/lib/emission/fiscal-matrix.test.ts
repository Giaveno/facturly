import { expect, it } from "vitest";
import { fecaReqToSolicitar } from "@/adapters/arca/wsfe";
import { validateComprobante } from "@/domain/comprobantes";
import { fiscalDate } from "@/domain/fiscal-date";
import { buildReviewFiscalData } from "@/domain/review-fiscal-data";
import { parseInvoiceWorkbook } from "@/lib/invoice-import/parser";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";
import { validatedExcelDraft } from "@/lib/invoice-import/validated-draft";
import { comprobanteToFecaReq } from "./comprobante-emission-service";

const recipients = [
  ["ri", "20123456786", 1, 1], ["monotributista", "30710145764", 6, 1],
  ["exento", "30717336905", 4, 6], ["consumidorFinal", "", 5, 6],
] as const;

for (const condicionIva of ["ri", "monotributista", "exento"] as const) {
  const rates = condicionIva === "ri" ? [10.5, 21, 27] : [0];
  for (const rate of rates) for (const [condition, cuit, ivaId, taxableType] of recipients) {
    it.each([1, 2, 3])(`${condicionIva} to ${condition} at ${rate}% concept %i from Excel to WSFE without transport`, concept => {
      const date = fiscalDate();
      const issuer = { cuit: "20329642330", condicionIva, ptoVta: 2 };
      const bytes = generateInvoiceTemplate([["case", date, cuit ? "Identificado" : "Consumidor final",
        cuit ? "Test" : "", cuit, "Test", concept, 2, "50", "100", rate || "", ...(concept === 1 ? [] : [date, date, date])]]);
      const parsed = parseInvoiceWorkbook({ bytes, issuerCondition: condicionIva });
      expect(parsed.errors).toEqual([]);
      const data = parsed.rows[0]!;
      const fiscal = buildReviewFiscalData({ issuerCondition: condicionIva, recipientMode: data.recipientMode,
        cuit, taxRate: data.taxRate, fields: { name: data.recipientName, amount: data.totalCentavos },
        source: { kind: "excel", fileName: "case.xlsx", fileRow: data.row, externalReference: "case", revision: 0, data },
      }, condition);
      const invoice = validatedExcelDraft(issuer, fiscal, date, "homologacion");
      const type = rate ? taxableType : 11;
      expect(invoice.cbteTipo).toBe(type);
      expect(fiscal.requiresLey27618Legend).toBe(condicionIva === "ri" && condition === "monotributista");
      const vat = rate === 21 ? 1736 : rate === 10.5 ? 950 : rate === 27 ? 2126 : 0;
      for (const cbteTipo of [type, type + 1, type + 2]) {
        const draft = validateComprobante({ ...invoice, cbteTipo });
        const original = cbteTipo === type ? undefined : { tipo: type, ptoVta: 2, nro: 9 } as const;
        const payload = fecaReqToSolicitar(comprobanteToFecaReq({ ...draft, cbteNro: 10,
          serviceFrom: draft.serviceFrom ?? null, serviceTo: draft.serviceTo ?? null, paymentDue: draft.paymentDue ?? null }, original));
        expect(payload).toMatchObject({ cbteTipo, concepto: concept, condicionIvaReceptorId: ivaId, docTipo: cuit ? 80 : 99,
          impTotalCentavos: 10000, impNetoCentavos: 10000 - vat, impIvaCentavos: vat });
        if (original) expect(payload.cbtesAsoc).toEqual([original]);
        if (concept !== 1) expect(payload).toMatchObject({ serviceFrom: date, serviceTo: date, fchVtoPago: date });
      }
      expect(() => validateComprobante({ ...invoice, cbteTipo: 99 })).toThrow("CbteTipo no admitido");
    });
  }
}
