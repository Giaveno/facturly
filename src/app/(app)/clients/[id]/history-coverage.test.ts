import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ClientDashboard } from "@/lib/dashboard/service";
import type { NormalizedHistoryDocument } from "@/lib/history-import/contract";
import { aggregateDashboard } from "@/lib/dashboard/aggregate";
import HistoryCoverage from "./history-coverage";

const dashboard: ClientDashboard = { status: "ready", client: { id: "synthetic-company", cuit: "20123456786", razonSocial: "Empresa sintética", condicionIva: "ri" }, asOf: "2026-01-31", metrics: aggregateDashboard([], [], "2026-01-31"), warnings: [], sources: { localDocuments: 2, importedDocuments: 3, bothDocuments: 1, localUpdatedAt: null, lastImportedAt: "2026-02-01T12:00:00Z" }, imports: [{ id: "synthetic-receipt", issuerCuit: "20123456786", from: "2020-01-01", to: "2020-01-31", coverageDeclared: true, documentCount: 0, newCount: 0, matchedCount: 0, createdAt: "2026-02-01T12:00:00Z" }], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
function render(value = dashboard) { return renderToStaticMarkup(React.createElement(HistoryCoverage, { dashboard: value })); }
function monthlyTable(html: string) { return html.slice(html.indexOf("<table"), html.indexOf("</table>") + 8); }

it("shows the real 12-month window, inclusive receipt periods and non-additive provenance once", () => {
  const html = render();
  expect(html).toContain('id="company-history"');
  expect(html).toContain("Histórico y cobertura");
  expect(html).toContain("últimos 12 meses al corte");
  expect(html).toContain("2025-02-01 a 2026-01-31");
  expect(html).toContain("intervalos inclusivos");
  expect(html.match(/<h2[^>]*>Procedencia y actualización/g)).toHaveLength(1);
  expect(html).toContain("no sumar las fuentes");
  expect(html).toContain("claves fiscales distintas hasta el corte");
  expect(html).toContain("no necesariamente de los últimos 12 meses");
  expect(html).toContain("no certifican historia completa");
  expect(html.match(/href="#history-import"/g)).toHaveLength(1);
  expect(html).not.toMatch(/<select|type="date"|<button/);
});
it("keeps every receipt outside the financial window with confirmation metadata, not extra totals", () => {
  const html = render({ ...dashboard, imports: [...dashboard.imports, { ...dashboard.imports[0]!, id: "overlapping-receipt", coverageDeclared: false, documentCount: 5, newCount: 2, matchedCount: 3 }] });
  expect(html).toContain("Períodos declarados e importaciones confirmadas");
  for (const label of ["Desde", "Hasta", "Cobertura declarada", "CUIT emisor", "Recibo", "Confirmado", "Documentos al confirmar", "Nuevos al confirmar", "Coincidentes al confirmar"]) expect(html).toContain(label);
  expect(html).toContain("2020-01-01"); expect(html).toContain("2020-01-31");
  expect(html).toContain("20123456786"); expect(html).toContain("2026-02-01T12:00:00Z");
  expect(html.match(/<th scope="row">synthetic-receipt/g)).toHaveLength(1);
  expect(html).toContain("overlapping-receipt");
  expect(html).toContain("Todos los tipos y puntos de venta declarados");
  expect(html).toContain("Sin cobertura declarada");
  expect(html).toContain("no se suman entre recibos ni representan importes");
  expect(html).toContain("Un archivo sin documentos no certifica inactividad global");
  expect(html).not.toMatch(/Declarar sin actividad|filename|PES 0,00/);
});
it("does not hide real receipts when metrics and sources are unavailable", () => {
  const html = render({ ...dashboard, metrics: null, sources: null, warnings: ["CONFLICTING_IDENTITY"] });
  expect(html).toContain("Métricas no disponibles"); expect(html).toContain("CONFLICTING_IDENTITY");
  expect(html).toContain("no se muestran ceros"); expect(html).toContain("Procedencia no disponible");
  expect(html).toContain("synthetic-receipt"); expect(html).not.toContain("PES 0,00");
});
it.each(["full", "partial", "unknown"])("keeps %s coverage distinct from missing money and observed zero", coverage => {
  const ranges = coverage === "full" ? [{ from: "2025-02-01", to: "2026-01-31" }] : coverage === "partial" ? [{ from: "2026-01-01", to: "2026-01-15" }] : [];
  const html = render({ ...dashboard, metrics: aggregateDashboard([], ranges, dashboard.asOf), imports: [] });
  expect(html).toContain(coverage === "full" ? "Cobertura declarada del intervalo" : coverage === "partial" ? "Cobertura parcial" : "Cobertura desconocida");
  expect(monthlyTable(html).includes("PES 0,00")).toBe(coverage === "full");
  if (coverage !== "full") expect(monthlyTable(html)).toContain("Sin evidencia monetaria");
  expect(html).toContain("Sin importaciones confirmadas");
  expect(html).toContain("Los períodos sin información no representan facturación cero");
});
it("preserves signed amounts and currency precision without combining currencies", () => {
  const base: NormalizedHistoryDocument = { fiscalKey: "synthetic", environment: "produccion", issuerCuit: dashboard.client.cuit, pointOfSale: 1, documentType: 11, documentNumber: 1, date: "2026-01-15", currency: "PES", totalCentavos: 101, signedTotalCentavos: 101, exchangeRate: "1", authorizationCode: null };
  const html = render({ ...dashboard, metrics: aggregateDashboard([base, { ...base, fiscalKey: "credit", documentType: 13, currency: "DOL", totalCentavos: 1, signedTotalCentavos: -1 }], [], dashboard.asOf) });
  expect(monthlyTable(html)).toContain("PES 1,01"); expect(monthlyTable(html)).toContain("DOL -0,01");
  expect(html).toContain("Créditos restan; débitos suman");
  expect(html).toContain("No se convierten ni se suman monedas distintas");
});
