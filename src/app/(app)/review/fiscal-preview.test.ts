import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import FiscalPreview from "./fiscal-preview";
const row: ReviewInvoiceRow = {
  rowId: "row", invoiceId: "invoice", invoiceStatus: "REVIEWED", status: "CORRECTED", cuit: null, cuitSource: null,
  recipientMode: "consumer_final", recipientModeSource: "manual", taxRate: null, issuerCondition: "monotributista",
  fields: { name: "Venta revisada", amount: 10000, date: "2026-10-29" }, confidence: {}, manualFields: [],
  issuerCuit: "20123456786", ptoVta: 1, clientId: "client", razonSocial: "Emisor", blocked: false, failed: false, error: null, flagged: false,
};
it("shows the production Factura C scope and Argentina approval date without claiming issuance", () => {
  const html = renderToStaticMarkup(createElement(FiscalPreview, { row, environment: "production" }));
  for (const text of ["Producción", "Factura C (011)", "monotributista", "Consumidor Final", "PES", "20123456786", "Argentina", "no se consultó ARCA", "todavía no está asignado"]) expect(html).toContain(text);
  expect(html).not.toContain("Día UTC");
});
it("preserves the homologation no-fiscal-validity warning", () => {
  const html = renderToStaticMarkup(createElement(FiscalPreview, { row, environment: "homologacion" }));
  expect(html).toContain("Homologación: sin validez fiscal"); expect(html).toContain("Factura C (011)");
});
