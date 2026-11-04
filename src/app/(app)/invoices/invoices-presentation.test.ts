import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/invoices/read-model", () => ({
  listIssuedInvoices: async () => [{ invoiceId: "old", rowId: "ticket original", batchId: "batch original", batchName: "Lote histórico", status: "EMITTED", razonSocial: "Empresa histórica", cbteTipo: 11, cbteNro: 3, cae: "123", importeTotalCentavos: 100 }],
  countApprovedComprobantes: async () => 2,
  listComprobanteTickets: async () => ({}),
  listComprobanteBatches: async () => ({}),
}));
vi.mock("@/lib/invoices/reconciliation", () => ({ listReservedAttempts: async () => [] }));

import Page from "./page";
import ComprobantesList from "./comprobantes-list";

describe("invoice presentation server markup (not browser layout verification)", () => {
  it("names the current section and gives neutral selection guidance before a company is selected", () => {
    const html = renderToStaticMarkup(createElement(ComprobantesList));
    expect(html).toContain('aria-labelledby="comprobantes-title"');
    expect(html).toContain("Empresa emisora");
    expect(html).toContain("Seleccioná una empresa para consultar sus comprobantes.");
    expect(html).not.toContain("Aún no hay comprobantes emitidos.");
    expect(html).not.toContain("<table");
  });

  it("separates historical records in a named keyboard scroll region without changing destinations", async () => {
    const html = renderToStaticMarkup(await Page());
    expect(html).toMatch(/role="region" aria-label="Comprobantes históricos, solo lectura" tabindex="0"/);
    expect(html).toContain('scope="col"');
    expect(html).toContain('aria-label="Históricos, solo lectura"');
    expect(html).toContain('aria-labelledby="reserved-attempts-title"');
    expect(html).toContain("No se importan ni se reenvían a ARCA.");
    expect(html).toContain('href="/api/invoices/old/pdf"');
    expect(html).toContain('href="/review?ticket=ticket%20original"');
    expect(html).toContain('href="/review?batch=batch%20original"');
    expect(html).toContain("2 comprobantes aprobados");
    expect(html).not.toContain('class="eyebrow"');
  });
});
