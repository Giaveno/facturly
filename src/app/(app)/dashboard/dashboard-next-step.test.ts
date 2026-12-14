import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardNextStep } from "./dashboard-next-step";
import { buildDashboardKpis } from "@/lib/dashboard/kpis";
it("keeps all canonical queues scoped and does not invent unresolved result counts", () => {
  const company = "11111111-1111-4111-8111-111111111111";
  const model = buildDashboardKpis({ status: "unavailable" }, null, { pending: 2, reviewed: 3, extractionFailed: 4, approved: 5 });
  const html = renderToStaticMarkup(React.createElement(DashboardNextStep, { model, company }));
  for (const status of ["pending", "reviewed", "problems", "ready"]) expect(html).toContain(`company=${company}&amp;status=${status}`);
  expect(html).toContain("2 pendientes"); expect(html).toContain("3 revisados"); expect(html).toContain("4 errores de extracción"); expect(html).toContain("5 aprobados, pendientes de emisión");
  expect(html).toContain("Conteo no disponible"); expect(html).toContain("también incluye problemas fiscales");
  expect(html).not.toContain("Listos para emitir");
});
it("retains global queue navigation and distinguishes an unavailable review", () => {
  const html = renderToStaticMarkup(React.createElement(DashboardNextStep, { model: buildDashboardKpis({ status: "unavailable" }, null, null) }));
  expect(html).toContain('href="/review?status=ready"'); expect(html).toContain("Revisión no disponible; no se reemplaza por cero.");
});
