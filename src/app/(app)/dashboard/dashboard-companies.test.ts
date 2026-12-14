import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardCompanies } from "./dashboard-companies";
import { aggregateDashboard } from "@/lib/dashboard/aggregate";
import type { ClientDashboard, PortfolioDashboardResult } from "@/lib/dashboard/service";

function entry(id: string): ClientDashboard {
  const metrics = aggregateDashboard([], [], "2026-11-11");
  metrics.months[10]!.totals = [{ currency: "PES", totalCentavos: -101 }, { currency: "DOL", totalCentavos: 202 }];
  metrics.months[10]!.documentCount = 3;
  metrics.months[10]!.coverage = "partial";
  metrics.months[11]!.totals = [{ currency: "PES", totalCentavos: 99900 }];
  return { status: "ready", client: { id, razonSocial: `Empresa ${id}`, cuit: "20123456786", condicionIva: "ri" }, asOf: "2026-11-11", metrics, sources: null, warnings: [], imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
}
it("renders independent selected-month currency totals, identities and local delegation", () => {
  const result: PortfolioDashboardResult = { status: "ready", asOf: "2026-11-11", clients: [entry("a"), entry("b")] };
  const html = renderToStaticMarkup(React.createElement(DashboardCompanies, { result, month: "2026-10", companies: [{ id: "a", delegationEnabled: true }, { id: "b", delegationEnabled: false }] }));
  for (const id of ["a", "b"]) {
    const row = html.slice(html.indexOf(`Empresa ${id}</strong>`)).split("</tr>")[0]!;
    expect(row).toContain("PES -1,01");
    expect(row).toContain("DOL 2,02");
    expect(row).toContain("3 comprobantes · Cobertura parcial");
    expect(row).toContain(`href="/clients/${id}"`);
    expect(row).toContain(id === "a" ? "Registrada" : "Pendiente");
    expect(row).toContain("CUIT 20123456786");
    expect(row).not.toContain("999,00");
  }
});
it("keeps missing, zero, overflow and metadata-unknown states distinct", () => {
  const missing = entry("missing"); missing.metrics = null; missing.warnings = ["CONFLICTING_IDENTITY"];
  const zero = entry("zero"); zero.metrics!.months[10]!.totals = [{ currency: "PES", totalCentavos: 0 }];
  const overflow = entry("overflow"); overflow.metrics!.months[10]!.totals = [{ currency: "PES", totalCentavos: Number.MAX_SAFE_INTEGER + 1 }];
  const html = renderToStaticMarkup(React.createElement(DashboardCompanies, { result: { status: "ready", asOf: "2026-11-11", clients: [missing, zero, overflow] }, month: "2026-10", companies: null }));
  expect(html).toContain("Métricas no disponibles: CONFLICTING_IDENTITY");
  expect(html).toContain('href="/clients/missing#history-import"');
  expect(html).toContain("Última importación: No disponible");
  expect(html).toContain("Total fuera del rango seguro");
  expect(html).toContain("PES 0,00");
  expect(html).not.toMatch(/NaN|Infinity|>Registrada<|>Pendiente</);
});
