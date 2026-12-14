import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardKpis } from "./dashboard-kpis";
import { buildDashboardKpis } from "@/lib/dashboard/kpis";
it("renders the four real headings, explicit scope and truthful operational links", () => {
  const model = buildDashboardKpis({ status: "ready", asOf: "2026-11-11", clients: [] }, [], { pending: 2, reviewed: 3, extractionFailed: 4, approved: 5 });
  const html = renderToStaticMarkup(React.createElement(DashboardKpis, { model }));
  for (const heading of ["Facturación del mes", "Comprobantes emitidos", "Empresas en gestión", "Pendientes de revisión"]) expect(html).toContain(`<h2>${heading}</h2>`);
  expect(html).toContain("Todas las empresas · Mes actual al corte 2026-11-11");
  expect(html).toContain("Sin evidencia monetaria");
  expect(html).toContain("Cobertura desconocida");
  expect(html).toContain("Todas las fechas · Conteos operativos al consultar");
  for (const status of ["pending", "reviewed", "problems", "ready"]) expect(html).toContain(`href="/review?status=${status}"`);
  expect(html).toContain("5 aprobados, pendientes de emisión");
  expect(html).toContain("también incluye problemas fiscales");
  expect(html).toContain("delegación local registrada");
  expect(html).not.toMatch(/listos para emitir|fiscalmente habilitad|%/i);
});
it("uses real company-scoped review routes for every operational link and names the selected scope", () => {
  const company = "11111111-1111-4111-8111-111111111111";
  const model = buildDashboardKpis({ status: "ready", asOf: "2026-11-11", clients: [] }, [], { pending: 2, reviewed: 3, extractionFailed: 4, approved: 5 }, "2026-10");
  const html = renderToStaticMarkup(React.createElement(DashboardKpis, { model, company, companyName: "Empresa seleccionada" }));
  expect(html).toContain("Empresa seleccionada · Mes financiero 2026-10");
  expect(html).toContain("2026-10-01 a 2026-10-31");
  for (const status of ["pending", "reviewed", "problems", "ready"]) expect(html).toContain(`href="/review?company=${company}&amp;status=${status}&amp;page=1"`);
  expect(html).toContain(`href="/clients/${company}"`);
  expect(html).toContain("Todas las fechas");
});
it("explains missing supplementary and financial evidence rather than showing false zero", () => {
  const html = renderToStaticMarkup(React.createElement(DashboardKpis, { model: buildDashboardKpis({ status: "unavailable" }, null, null) }));
  expect(html).toContain("Sin información");
  expect(html).toContain("Delegaciones locales no disponibles");
  expect(html).toContain("Revisión no disponible");
  expect(html).not.toContain("PES 0,00");
});
