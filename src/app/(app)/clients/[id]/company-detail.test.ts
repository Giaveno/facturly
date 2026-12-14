import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ClientDashboard } from "@/lib/dashboard/service";
import { aggregateDashboard } from "@/lib/dashboard/aggregate";
import { ClientOverview } from "../../dashboard/presentation";
import CompanyDetail from "./company-detail";
import FiscalProfile from "./fiscal-profile";
import ImportForm from "./import-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const dashboard: ClientDashboard = { status: "ready", client: { id: "11111111-1111-4111-8111-111111111111", cuit: "20123456786", razonSocial: "Empresa sintética", condicionIva: "monotributista", ptoVta: 99998 }, asOf: "2026-01-31", metrics: aggregateDashboard([], [], "2026-01-31"), warnings: [], sources: null, imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
function elements(node: React.ReactNode): React.ReactElement<{ children?: React.ReactNode }>[] {
  const result: React.ReactElement<{ children?: React.ReactNode }>[] = [];
  React.Children.forEach(node, child => {
    if (React.isValidElement<{ children?: React.ReactNode }>(child)) {
      result.push(child, ...elements(child.props.children));
    }
  });
  return result;
}
it("preserves real summary props and fiscal/import identity keys without introducing requests", () => {
  const tree = elements(CompanyDetail({ dashboard, environment: "production", fingerprint: "synthetic" }));
  const summary = tree.find(element => element.type === ClientOverview);
  const profile = tree.find(element => element.type === FiscalProfile);
  const form = tree.find(element => element.type === ImportForm);
  expect(summary?.props).toEqual({ dashboard });
  expect(profile?.props).toEqual({ cuit: dashboard.client.cuit, environment: "production", fingerprint: "synthetic" });
  expect(profile?.key).toBe(`${dashboard.client.id}-${dashboard.client.cuit}-production-synthetic`);
  expect(form?.props).toEqual({ clientId: dashboard.client.id });
  expect(form?.key).toBe(`${dashboard.client.id}-${dashboard.client.cuit}`);
});
it("separates the overview from history with unique mounted anchors and unchanged import", () => {
  const html = renderToStaticMarkup(React.createElement(CompanyDetail, { dashboard, environment: null, fingerprint: null }));
  expect(html).toContain('href="#company-history">Histórico y cobertura</a>');
  expect(html.match(/id="company-history"/g)).toHaveLength(1);
  expect(html.match(/id="monthly-title"/g)).toHaveLength(1);
  expect(html.match(/id="history-import"/g)).toHaveLength(1);
  const overview = html.slice(html.indexOf('id="company-summary"'), html.indexOf('id="company-fiscal"'));
  expect(overview).toContain("Mes actual");
  expect(overview).toContain("Últimos 12 meses calendario");
  expect(overview).not.toContain("Evolución mensual observada");
  expect(overview).not.toContain("Procedencia y actualización");
  expect(overview).not.toContain("Historial de importaciones");
});
it.each(["ri", "monotributista", "exento", "consumidorFinal"])("renders human IVA label for %s with unknown coverage unchanged", condicionIva => {
  if (condicionIva !== "ri" && condicionIva !== "monotributista" && condicionIva !== "exento" && condicionIva !== "consumidorFinal") throw new Error("invalid fixture");
  const labels = { ri: "Responsable inscripto", monotributista: "Monotributista", exento: "Exento", consumidorFinal: "Consumidor final" };
  const html = renderToStaticMarkup(React.createElement(CompanyDetail, { dashboard: { ...dashboard, client: { ...dashboard.client, condicionIva } }, environment: null, fingerprint: null }));
  expect(html).toContain(labels[condicionIva]);
  expect(html).toContain("Cobertura desconocida");
  expect(html).toContain("Sin evidencia monetaria");
  expect(html).toContain("Sin importaciones confirmadas");
  expect(html).toContain("Consulta no disponible");
  expect(html).toContain('id="history-import"');
});
it("escapes long issuer names without omitting identity or five-digit POS", () => {
  const name = "Empresa <sintética> & comercial ".repeat(12);
  const html = renderToStaticMarkup(React.createElement(CompanyDetail, { dashboard: { ...dashboard, client: { ...dashboard.client, razonSocial: name } }, environment: null, fingerprint: null }));
  expect(html).toContain("Empresa &lt;sintética&gt; &amp; comercial");
  expect(html).not.toContain("<sintética>");
  expect(html).toContain("99998");
  expect(html).not.toContain("9999</dd>");
});
