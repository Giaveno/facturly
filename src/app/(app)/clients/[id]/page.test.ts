import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientDashboard } from "@/lib/dashboard/service";

const mocks = vi.hoisted(() => ({ session: vi.fn(), database: vi.fn(), dashboard: vi.fn(), credentials: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: mocks.session }));
vi.mock("@/lib/db/client", () => ({ getDb: mocks.database }));
vi.mock("@/lib/dashboard/service", () => ({ getClientDashboard: mocks.dashboard }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: mocks.credentials }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import ClientPage from "./page";

const id = "11111111-1111-4111-8111-111111111111";
const dashboard: ClientDashboard = { status: "ready", client: { id, cuit: "20123456786", razonSocial: "Empresa sintética extensa", condicionIva: "ri" }, asOf: "2026-01-31", metrics: null, sources: null, warnings: ["CONFLICTING_IDENTITY"], imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
async function render() { return renderToStaticMarkup(await ClientPage({ params: Promise.resolve({ id }) })); }
beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({});
  mocks.database.mockReturnValue({ synthetic: true });
  mocks.dashboard.mockResolvedValue({ ...dashboard, client: { ...dashboard.client, ptoVta: 9 } });
  mocks.credentials.mockResolvedValue({ fingerprint: "synthetic-fingerprint" });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("identifies the company with Empresas breadcrumb and a functional return link", async () => {
  const html = await render();
  expect(html).toMatch(/<nav[^>]*aria-label="Ruta de navegación"/);
  expect(html).toContain('href="/clients">Empresas</a>');
  expect(html).toContain('<h1>Empresa sintética extensa</h1>');
  expect(html).toContain('href="/clients">Volver a empresas</a>');
});
it.each([9, 99998])("shows stored identity and minimum-four-digit POS %s without truncation", async ptoVta => {
  mocks.dashboard.mockResolvedValue({ ...dashboard, client: { ...dashboard.client, ptoVta } });
  const html = await render();
  expect(html).toContain('aria-hidden="true">ES</span>');
  expect(html).toContain("20-12345678-6");
  expect(html).toContain("Responsable inscripto");
  expect(html).toContain(`<dt>Punto de venta</dt><dd>${String(ptoVta).padStart(4, "0")}</dd>`);
});
it("omits absent POS rather than inventing zero while retaining persisted fiscal identity", async () => {
  mocks.dashboard.mockResolvedValue(dashboard);
  const html = await render();
  expect(html).toContain("Datos del emisor guardados");
  expect(html).not.toContain("Punto de venta");
  expect(html).not.toContain("0000");
});
it("links to all mounted sections without hiding the existing import deep link", async () => {
  const html = await render();
  expect(html).toContain('aria-label="Secciones de la empresa"');
  for (const [anchor, label] of [["company-summary", "Resumen"], ["company-fiscal", "Datos fiscales"], ["company-history", "Histórico y cobertura"], ["history-import", "Importar histórico"]]) {
    expect(html).toContain(`href="#${anchor}">${label}</a>`);
    expect(html.match(new RegExp(`id="${anchor}"`, "g"))).toHaveLength(1);
  }
  expect(html).toContain('href="#history-import">Importar histórico ARCA</a>');
  expect(html).not.toMatch(/role="tab|\shidden(?:\s|=|>)|display:\s*none/);
  expect(html).toContain("Exportá Mis Comprobantes Emitidos");
});
it("distinguishes stored issuer data from explicit live refresh without requests or invented readiness", async () => {
  vi.stubEnv("ARCA_ENV", "production");
  const fetch = vi.spyOn(globalThis, "fetch");
  const html = await render();
  expect(html).toContain("Datos del emisor guardados");
  expect(html).toContain("Estos datos están guardados en Facturly; no son una consulta actual a ARCA.");
  expect(html).toContain("La actualización del perfil es explícita");
  expect(html).toContain("no disponibles hasta una consulta satisfactoria");
  expect(html).toContain("CONFLICTING_IDENTITY");
  expect(html).not.toContain("Delegación registrada");
  expect(html).not.toContain("2. Confirmar importación");
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.dashboard).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, id);
});
it("authenticates before invalid UUID handling and performs no reads for invalid identity", async () => {
  const html = renderToStaticMarkup(await ClientPage({ params: Promise.resolve({ id: "invalid" }) }));
  expect(mocks.session).toHaveBeenCalledTimes(1);
  expect(mocks.database).not.toHaveBeenCalled();
  expect(mocks.dashboard).not.toHaveBeenCalled();
  expect(mocks.credentials).not.toHaveBeenCalled();
  expect(html).toContain("No se encontró el cliente.");
});
it("does not read company data when authentication rejects", async () => {
  mocks.session.mockRejectedValue(new Error("synthetic session denial"));
  await expect(render()).rejects.toThrow("synthetic session denial");
  expect(mocks.dashboard).not.toHaveBeenCalled();
  expect(mocks.database).not.toHaveBeenCalled();
});
it.each(["client-not-found", "setup-required", "unavailable"])("preserves %s failure rendering without credentials or import", async status => {
  mocks.dashboard.mockResolvedValue({ status });
  const html = await render();
  expect(html).toContain('role="status"');
  expect(html).not.toContain('id="history-import"');
  expect(mocks.credentials).not.toHaveBeenCalled();
  if (status === "client-not-found") expect(html).toContain("No se encontró el cliente.");
  if (status === "setup-required") expect(html).toContain("0015_history_imports.sql");
  if (status === "unavailable") expect(html).toContain("El historial no está disponible.");
});
it("keeps thrown read failures safe and renders with unavailable credentials", async () => {
  mocks.dashboard.mockRejectedValueOnce(new Error("synthetic private detail"));
  expect(await render()).toContain("El historial no está disponible.");
  mocks.dashboard.mockResolvedValue(dashboard);
  vi.stubEnv("ARCA_ENV", "production");
  mocks.credentials.mockRejectedValue(new Error("synthetic credential failure"));
  const html = await render();
  expect(html).toContain("Consulta no disponible.");
  expect(html).toContain('id="history-import"');
  expect(html).not.toContain("synthetic credential failure");
});
