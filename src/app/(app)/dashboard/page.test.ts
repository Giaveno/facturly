import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), portfolio: vi.fn(), clients: vi.fn(), counts: vi.fn(), activity: vi.fn(), db: vi.fn(() => ({})) }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: mocks.auth }));
vi.mock("@/lib/db/client", () => ({ getDb: mocks.db }));
vi.mock("@/lib/dashboard/service", () => ({ getPortfolioDashboard: mocks.portfolio }));
vi.mock("@/lib/clients/clients", () => ({ listClients: mocks.clients }));
vi.mock("@/lib/review/pagination", () => ({ countDashboardReview: mocks.counts }));
vi.mock("@/lib/dashboard/activity", () => ({ getDashboardActivity: mocks.activity }));
import DashboardPage from "./page";
import { aggregateDashboard } from "@/lib/dashboard/aggregate";
const selectedId = "11111111-1111-4111-8111-111111111111";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue(undefined);
  mocks.portfolio.mockResolvedValue({ status: "ready", asOf: "2026-11-11", clients: [] });
  mocks.clients.mockResolvedValue([]);
  mocks.counts.mockResolvedValue({ pending: 0, reviewed: 0, extractionFailed: 0, approved: 0 });
  mocks.activity.mockResolvedValue({ status: "ready", events: [] });
});
it("authenticates before reads and composes the source dashboard rows", async () => {
  const html = renderToStaticMarkup(await DashboardPage({}));
  expect(mocks.auth.mock.invocationCallOrder[0]).toBeLessThan(mocks.portfolio.mock.invocationCallOrder[0]!);
  expect(mocks.clients).toHaveBeenCalledTimes(1); expect(mocks.counts).toHaveBeenCalledTimes(1);
  expect(html).toContain('aria-label="Tus empresas"');
  expect(html).toContain("No hay clientes registrados.");
  expect(html.indexOf("Facturación del mes")).toBeLessThan(html.indexOf("Evolución de facturación"));
  expect(html.indexOf("Evolución de facturación")).toBeLessThan(html.indexOf("Tu próximo paso"));
  expect(html.indexOf('aria-label="Tus empresas"')).toBeLessThan(html.indexOf('aria-label="Actividad reciente"'));
  expect(html).not.toContain("Cartera al corte actual");
});
it("rejects invalid scope without querying unfiltered operational counts", async () => {
  for (const params of [{ company: "bad" }, { company: [selectedId, selectedId] }, { month: "2026-13" }, { month: "2026-05" }, { month: ["2026-11", "2026-11"] }]) {
    const html = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve(params) }));
    expect(html).toContain("Filtros no válidos");
    expect(html).not.toContain("Facturación del mes");
    expect(mocks.counts).not.toHaveBeenCalled();
    expect(mocks.activity).not.toHaveBeenCalled();
  }
});
it("validates actual clients before scoping counts and keeps the current financial cutoff", async () => {
  const metrics = aggregateDashboard([], [], "2026-11-11");
  metrics.months[10]!.totals = [{ currency: "PES", totalCentavos: -101 }];
  const client = { status: "ready", client: { id: selectedId, razonSocial: "Elegida", cuit: "20123456786", condicionIva: "ri" }, asOf: "2026-11-11", metrics, warnings: [], sources: null, imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
  mocks.portfolio.mockResolvedValue({ status: "ready", asOf: "2026-11-11", clients: [client, { ...client, client: { ...client.client, id: "22222222-2222-4222-8222-222222222222", razonSocial: "Otra" } }] });
  mocks.clients.mockResolvedValue([{ id: selectedId, razonSocial: "Elegida", delegationEnabled: true }, { id: "22222222-2222-4222-8222-222222222222", razonSocial: "Otra", delegationEnabled: false }]);
  const html = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve({ company: selectedId, month: "2026-10" }) }));
  expect(mocks.clients.mock.invocationCallOrder[0]).toBeLessThan(mocks.counts.mock.invocationCallOrder[0]!);
  expect(mocks.counts).toHaveBeenCalledWith({}, selectedId);
  expect(mocks.portfolio).toHaveBeenCalledWith({});
  expect(html).toContain("PES -1,01"); expect(html).toContain("2026-10-31");
  expect(html).not.toContain('href="/clients/22222222-2222-4222-8222-222222222222"');
  expect(html).toContain("1 con delegación local registrada · 0 pendientes");
  expect(html).not.toContain("Delegaciones locales no disponibles");
  expect(html).toContain(`href="/?clientId=${selectedId}"`);
  expect(html).toContain(`company=${selectedId}&amp;status=pending`);
  expect(html).toContain("2026-11-11");
  expect(html).toContain("Evolución de facturación");
  const currentHtml = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve({ company: selectedId, month: "2026-11" }) }));
  const evolution = (markup: string) => markup.slice(markup.indexOf('<h2 id="dashboard-evolution-title"'), markup.indexOf('<section id="dashboard-next-step"'));
  expect(evolution(currentHtml)).toEqual(evolution(html));
  expect(currentHtml).toContain("2026-11-01 a 2026-11-11");
  expect(html).toContain('href="/emission"');
  expect(html).toContain("La emisión manual tiene su propia selección de empresa");
});
it("does not broaden unknown or unverifiable company selection and does not invent a missing snapshot", async () => {
  for (const companies of [[], null, [{ id: selectedId, razonSocial: "Elegida", delegationEnabled: true }]]) {
    mocks.counts.mockClear();
    if (companies === null) mocks.clients.mockRejectedValue(new Error("offline"));
    else mocks.clients.mockResolvedValue(companies);
    const html = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve({ company: selectedId }) }));
    expect(html).not.toContain("No hay clientes registrados.");
    if (companies?.length) expect(html).toContain("El historial no está disponible.");
    else expect(mocks.counts).not.toHaveBeenCalled();
  }
});
it("does not read anything if authentication fails", async () => {
  mocks.auth.mockRejectedValue(new Error("unauthorized"));
  await expect(DashboardPage({})).rejects.toThrow("unauthorized");
  expect(mocks.db).not.toHaveBeenCalled();
  expect(mocks.activity).not.toHaveBeenCalled();
});
it("contains supplementary failures without removing the healthy portfolio", async () => {
  mocks.clients.mockRejectedValue(new Error("offline")); mocks.counts.mockRejectedValue(new Error("offline"));
  const html = renderToStaticMarkup(await DashboardPage({}));
  expect(html).toContain('aria-label="Tus empresas"');
  expect(html).toContain("Delegaciones locales no disponibles"); expect(html).toContain("Revisión no disponible");
});
it("renders global business activity after authentication without company or month arguments", async () => {
  mocks.clients.mockResolvedValue([{ id: selectedId, razonSocial: "Elegida", delegationEnabled: true }]);
  mocks.activity.mockResolvedValue({ status: "ready", events: [{ id: "safe-event", action: "batch.closed", createdAt: "2026-11-11T12:00:00.000Z" }] });
  const html = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve({ company: selectedId, month: "2026-10" }) }));
  expect(mocks.activity).toHaveBeenCalledExactlyOnceWith({});
  expect(mocks.auth.mock.invocationCallOrder[0]).toBeLessThan(mocks.activity.mock.invocationCallOrder[0]!);
  expect(html).toContain("Actividad global del estudio · todas las empresas y fechas");
  expect(html).toContain("Lote cerrado");
  expect(html).toContain('dateTime="2026-11-11T12:00:00.000Z"');
});
it("contains activity read failures without removing financial or operational cards", async () => {
  mocks.activity.mockRejectedValue(new Error("private activity error"));
  const html = renderToStaticMarkup(await DashboardPage({}));
  expect(html).toContain("No se pudo cargar la actividad reciente");
  expect(html).toContain("Facturación del mes");
  expect(html).toContain("0 aprobados, pendientes de emisión");
  expect(html).toContain('aria-label="Tus empresas"');
  expect(html).not.toContain("private activity error");
});
it("preserves authenticated financial failure guidance and healthy review counts", async () => {
  mocks.portfolio.mockRejectedValue(new Error("offline"));
  const html = renderToStaticMarkup(await DashboardPage({}));
  expect(html).toContain("El historial no está disponible.");
  expect(html).toContain("Pendientes de revisión");
  expect(html).toContain("0 aprobados, pendientes de emisión");
});
