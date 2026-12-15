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

it.each([
  ["ri", "ri", "Factura A (001)", false],
  ["ri", "monotributista", "Factura A (001)", true],
  ["ri", "exento", "Factura B (006)", false],
  ["monotributista", "ri", "Factura C (011)", false],
  ["exento", "monotributista", "Factura C (011)", false],
] as const)("explains the verified %s → %s fiscal classification", (issuerCondition, recipientCondition, label, legend) => {
  const html = renderToStaticMarkup(createElement(FiscalPreview, {
    row: { ...row, issuerCondition, recipientMode: "identified", cuit: "30710145764", taxRate: issuerCondition === "ri" ? 21 : null },
    environment: "homologacion", recipientCondition,
  }));
  expect(html).toContain(label);
  expect(html).toContain("consultada en Padrón ARCA Homologación");
  expect(html.includes("Ley 27.618")).toBe(legend);
});
it("preserves the homologation no-fiscal-validity warning", () => {
  const html = renderToStaticMarkup(createElement(FiscalPreview, { row, environment: "homologacion" }));
  expect(html).toContain("Homologación: sin validez fiscal"); expect(html).toContain("Factura C (011)");
});
