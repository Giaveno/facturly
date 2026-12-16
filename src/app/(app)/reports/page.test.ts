import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Reports from "./page";

const company = { id: "a", razonSocial: "Empresa A", cuit: "123" };
const clients = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: vi.fn() }));
vi.mock("@/lib/clients/clients", () => ({ listClients: clients }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({ transaction: async () => [] }) }));
vi.mock("@/lib/reports/ledger", () => ({ recentBatches: async () => [] }));
vi.mock("@/components/ui/app-select", () => ({ AppSelect: () => null }));

async function render(params: Record<string, string>) {
  return renderToStaticMarkup(await Reports({ searchParams: Promise.resolve(params) }));
}

it("offers a way to add the first company instead of a dead form", async () => {
  clients.mockResolvedValue([]);
  const html = await render({});
  expect(html).toContain('href="/clients"');
  expect(html).not.toContain("Consultar empresa");
});

it("guides selection before querying and distinguishes an empty ledger from empty filters", async () => {
  clients.mockResolvedValue([company]);
  expect(await render({})).toContain("Seleccioná una empresa para");
  expect(await render({ company: "a" })).toContain("Todavía no hay ventas");
  expect(await render({ company: "a", recipient: "  ", q: " " })).toContain("Todavía no hay ventas");
  const filtered = await render({ company: "a", type: "7" });
  expect(filtered).toContain("Sin ventas para esta selección");
  expect(filtered).toContain('href="/reports?company=a"');
  expect(filtered).not.toContain("Excel de la selección");
  expect(await render({ company: "invalid" })).toContain('role="alert"');
});
