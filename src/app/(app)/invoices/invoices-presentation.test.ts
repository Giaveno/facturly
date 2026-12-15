import { readFileSync } from "node:fs";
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
import { MonthlyReport } from "../report-download";

it("shows the production scope of the monthly report and its month picker", () => {
  const markup = renderToStaticMarkup(createElement(MonthlyReport, { companyId: "example" }));
  expect(markup).toContain("Resumen mensual");
  expect(markup).toContain('type="month"');
  expect(markup).toContain("producción");
});
import ComprobantesList from "./comprobantes-list";

const css = readFileSync(new URL("./invoices.module.css", import.meta.url), "utf8");
const rule = (selector: string) => css.split("\n").find(line => line.startsWith(`${selector} {`)) ?? "";

describe("original invoice presentation tokens (not computed browser styles)", () => {
  it("uses the original header and final-theme white card without replacing inherited fonts", () => {
    expect(rule(".page .heading")).toContain("margin-bottom: 27px");
    expect(rule(".page .heading h1")).toContain("font-size: 28px; font-weight: 750; line-height: 1.35; letter-spacing: -1.1px");
    expect(rule('.heading :global(.lede)')).toContain("font-size: 12px; margin-top: 7px");
    expect(rule(".list")).toContain("border-radius: 11px");
    expect(rule(".list")).toContain("box-shadow: var(--shadow)");
    expect(css).not.toMatch(/Arial|Helvetica|clamp\(/);
  });

  it("keeps the real company toolbar and actions at original control density", () => {
    expect(rule('.list :global(.invoice-toolbar)')).toContain("gap: 12px; padding: 18px 20px");
    expect(rule('.list :global(.app-select-trigger)')).toContain("min-height: 35px");
    expect(rule('.list :global(.app-select-trigger)')).toContain("font-size: 10px");
    expect(css).toContain("font-family: inherit; font-size: 10px; font-weight: 600; line-height: 1.4");
    expect(css).toContain(".page .primary:hover { background: #c7071d");
    expect(css).toContain(":focus-visible");
  });

  it("matches final-theme table density while retaining wrapping and keyboard scroll regions", () => {
    expect(css).toContain("font-size: 11px; font-weight: 400");
    expect(css).toContain("color: #95899a; font-size: 9px; font-weight: 500; padding: 12px 20px; background: #fafafd");
    expect(css).toContain("padding: 15px 20px; font-size: 11px");
    expect(css).toContain("color: #938999; font-size: 9px; margin-top: 4px");
    expect(css).toContain("overflow-x: auto");
    expect(css).toContain("white-space: normal");
    expect(css).not.toMatch(/overflow:\s*hidden|text-overflow:\s*ellipsis/);
  });

  it("transfers the source breakpoints without hiding any actual controls", () => {
    expect(css).toContain("min-width: 860px;");
    expect(css).toContain("padding: 10px 12px");
    expect(css).toContain("@media (max-width: 760px)");
    expect(css).toContain("margin-bottom: 22px");
    expect(css).toContain("font-size: 24px");
    expect(css).toContain("padding: 15px; gap: 10px");
    expect(css).toContain("@media (min-width: 1550px)");
    expect(css).toContain("padding-top: 19px; padding-bottom: 19px");
    expect(css).not.toContain("display: none");
  });
});

describe("invoice presentation server markup (not browser layout verification)", () => {
  it("names the current section and gives neutral selection guidance before a company is selected", () => {
    const html = renderToStaticMarkup(createElement(ComprobantesList));
    expect(html).toContain('aria-labelledby="comprobantes-title"');
    expect(html).toContain("Empresa emisora");
    expect(html).toContain("Cargando empresas…");
    expect(html).not.toContain("Aún no hay comprobantes emitidos.");
    expect(html).not.toContain("<table");
  });

  it("separates historical records in a named keyboard scroll region without changing destinations", async () => {
    const html = renderToStaticMarkup(await Page({}));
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
