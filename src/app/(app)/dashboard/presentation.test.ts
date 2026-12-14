import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardState, ClientSummary, PortfolioView, money } from "./presentation";
import { aggregateDashboard } from "@/lib/dashboard/aggregate";
import type { ClientDashboard } from "@/lib/dashboard/service";
import type { NormalizedHistoryDocument } from "@/lib/history-import/contract";
const client: ClientDashboard = { status: "ready", client: { id: "11111111-1111-4111-8111-111111111111", cuit: "20123456786", razonSocial: "Empresa sintética", condicionIva: "monotributista" }, asOf: "2026-01-31", metrics: aggregateDashboard([], [], "2026-01-31"), warnings: [], sources: { localDocuments: 0, importedDocuments: 0, bothDocuments: 0, localUpdatedAt: null, lastImportedAt: null }, imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
it("displays safe centavos exactly, including large amounts and negative credits", () => {
  expect(money(9007199254740991, "PES")).toBe("PES 90.071.992.547.409,91");
  expect(money(-1, "DOL")).toBe("DOL -0,01");
  expect(money(3000000, "PES")).toBe("PES 30.000,00");
});
it("renders explicit loading, unavailable and setup states with manual guidance", () => {
  const messages: Record<string, string> = { loading: "Cargando historial…", unavailable: "El historial no está disponible.", "setup-required": "Se requiere preparar el historial.", "client-not-found": "No se encontró el cliente." };
  for (const [status, message] of Object.entries(messages)) {
    const html = renderToStaticMarkup(React.createElement(DashboardState, { status }));
    expect(html).toContain(message); expect(html).not.toContain("Martin"); expect(html).toContain('role="status"');
    if (status === "setup-required") { expect(html).toContain("0015_history_imports.sql"); expect(html).toContain("no ejecuta migraciones"); }
  }
});
it("unknown history never means complete and charts have a data table, no emission actions", () => {
  const html = renderToStaticMarkup(React.createElement(ClientSummary, { dashboard: client }));
  expect(html).not.toContain("Martin"); expect(html).toContain("Corte al 2026-01-31");
  expect(html).toContain("Cobertura desconocida"); expect(html).toContain("Escalas oficiales no configuradas");
  expect(html).toContain("<table"); expect(html).toContain("Sin importaciones confirmadas"); expect(html).toContain("Sin evidencia monetaria");
  expect(html).not.toMatch(/href="[^\"]*(emission|approve|credit-note)/);
  expect(html).toContain("2025-02-01"); expect(html).toContain("2026-01-31");
});
it("renders accessible per-currency monthly charts and signed values alongside coverage", () => {
  const documents: NormalizedHistoryDocument[] = [{ fiscalKey: "synthetic", environment: "produccion", issuerCuit: client.client.cuit, pointOfSale: 1, documentType: 11, documentNumber: 1, date: "2026-01-15", currency: "PES", totalCentavos: 10000, signedTotalCentavos: 10000, exchangeRate: "1", authorizationCode: null }, { fiscalKey: "synthetic-credit", environment: "produccion", issuerCuit: client.client.cuit, pointOfSale: 1, documentType: 13, documentNumber: 2, date: "2026-01-16", currency: "DOL", totalCentavos: 100, signedTotalCentavos: -100, exchangeRate: "1000", authorizationCode: null }];
  const dashboard = { ...client, metrics: aggregateDashboard(documents, [{ from: "2026-01-01", to: "2026-01-31" }], client.asOf) };
  const html = renderToStaticMarkup(React.createElement(ClientSummary, { dashboard }));
  expect(html).toContain('role="img"'); expect(html).toContain("Totales mensuales PES"); expect(html).toContain("Totales mensuales DOL"); expect(html).toContain("PES 100,00"); expect(html).toContain("DOL -1,00"); expect(html).toContain("Cobertura parcial"); expect(html).toContain("Cobertura declarada del intervalo");
});
it("preserves the full shared summary composition including receipts when metrics are unavailable", () => {
  const dashboard: ClientDashboard = { ...client, metrics: null, sources: null, warnings: ["CONFLICTING_IDENTITY"], imports: [{ id: "synthetic-receipt", issuerCuit: client.client.cuit, from: "2020-01-01", to: "2020-01-31", coverageDeclared: true, documentCount: 3, newCount: 2, matchedCount: 1, createdAt: "2026-01-31T12:00:00Z" }] };
  const html = renderToStaticMarkup(React.createElement(ClientSummary, { dashboard }));
  expect(html).toContain("Corte al 2026-01-31");
  expect(html).toContain("Métricas no disponibles: CONFLICTING_IDENTITY");
  expect(html).toContain("Procedencia no disponible por advertencias de conciliación.");
  expect(html).toContain('<h2 id="imports-title">Historial de importaciones</h2>');
  expect(html).toContain("Recibo synthetic-receipt");
  expect(html).toContain("2020-01-01 a 2020-01-31");
  expect(html).toContain("3 documentos · 2 nuevos · 1 coincidentes al confirmar");
  expect(html).not.toContain("PES 0,00");
  expect(html.indexOf("Corte al")).toBeLessThan(html.indexOf("Métricas no disponibles"));
  expect(html.indexOf("Métricas no disponibles")).toBeLessThan(html.indexOf("Procedencia y actualización"));
  expect(html.indexOf("Procedencia y actualización")).toBeLessThan(html.indexOf("Historial de importaciones"));
});
it("portfolio links each client to detail and imports while preserving warnings", () => {
  const html = renderToStaticMarkup(React.createElement(PortfolioView, { result: { status: "ready", asOf: client.asOf, clients: [client, { ...client, client: { ...client.client, id: "other" }, metrics: null, sources: null, warnings: ["CONFLICTING_IDENTITY"] }] } }));
  expect(html).not.toContain("Martin"); expect(html).toContain("Cartera al 2026-01-31");
  expect(html).toContain(`/clients/${client.client.id}`); expect(html).toContain(`/clients/${client.client.id}#history-import`); expect(html).toContain("CONFLICTING_IDENTITY"); expect(html).not.toContain("/emission");
});
