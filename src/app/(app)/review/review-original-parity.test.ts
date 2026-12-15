import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import type { ReviewPageResult } from "@/lib/review/pagination";
import { parseReviewQuery } from "@/lib/review/query";
import { emptyReviewCounts } from "@/lib/review/queue";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
import ReviewWorkbench from "./review-workbench";

const row: ReviewInvoiceRow = {
  rowId: "synthetic-row", invoiceId: "synthetic-invoice", invoiceStatus: "PENDING", status: "CONFIDENT",
  clientId: "synthetic-company", razonSocial: "Empresa de prueba", issuerCuit: "20123456786",
  issuerCondition: "monotributista", ptoVta: 1, recipientMode: "identified", recipientModeSource: "manual",
  taxRate: null, cuit: "30710145764", cuitSource: "manual", fields: { name: "Receptor de prueba", amount: 123400, date: "2026-10-28" },
  confidence: {}, manualFields: [], blocked: false, failed: false, error: null, flagged: false,
};
const page: ReviewPageResult = {
  rows: [row], counts: { ...emptyReviewCounts(), pending: 52, reviewed: 7, ready: 11, processing: 3, problems: 2, rejected: 4, history: 6 },
  total: 52, page: 1, pageCount: 3, query: parseReviewQuery({}), missingTicket: false, companies: [], batches: [],
};
const render = (pagination?: ReviewPageResult, input = row) => renderToStaticMarkup(createElement(ReviewWorkbench, {
  rows: [input], selectedRowId: input.rowId, environment: "homologacion", pagination,
}));
const css = readFileSync(new URL("./review-workbench.css", import.meta.url), "utf8");
const compact = css.replace(/\s+/g, "");

describe("ZIP review composition contracts (structural SSR and local style goldens, not pixel proof)", () => {
  it("groups search, state, batch and dates in the filter card above two separate cards", () => {
    const html = render(page);
    const filter = html.indexOf('class="review-filter-card"');
    const workspace = html.indexOf('class="review-workbench"');
    expect(filter).toBeGreaterThan(-1);
    expect(filter).toBeLessThan(html.indexOf('aria-label="Filtrar por estado"'));
    expect(html.indexOf('aria-label="Filtrar por estado"')).toBeLessThan(workspace);
    expect(html.indexOf('aria-label="Filtrar por lote"')).toBeLessThan(workspace);
    expect(html.indexOf('class="review-metrics"')).toBeLessThan(workspace);
    expect(html).toMatch(/class="queue"[\s\S]*?<\/aside>[\s\S]*?class="work-area"/);
    expect(html).not.toContain("<table");
  });

  it("uses complete canonical counts and labels unpaginated counts as loaded only", () => {
    const html = render(page);
    expect(html).toContain("85 registros coincidentes");
    expect(html).toContain("52 por revisar");
    expect(html).toContain("11 pendientes de facturar");
    expect(html).toContain("Los filtros usan la fecha del comprobante de origen");
    expect(render()).toContain("1 registros cargados");
    expect(render()).not.toContain("registros coincidentes");
  });

  it("puts recipient and amount on the first line, company second and status/date third", () => {
    expect(render()).toMatch(/class="queue-row"><strong>Receptor de prueba<\/strong><span class="queue-amount">[^<]+<\/span><\/div><div class="queue-sub">Empresa de prueba<\/div><div class="queue-meta"><span class="status-pill[^\"]*">[^<]+<\/span><span>2026-10-28<\/span>/);
  });

  it("keeps original and metadata left, identity and truthful steps in the form right", () => {
    const html = render();
    expect(html).toMatch(/class="work-content"><div class="review-original">[\s\S]*?class="original-meta"[\s\S]*?<\/div><\/div>\s*<section class="review-details"/);
    expect(html.indexOf('class="work-identity"')).toBeGreaterThan(html.indexOf('class="review-details"'));
    expect(html).not.toContain("mobile-work-tabs");
    expect(html).toContain('aria-label="Etapas de revisión"');
    expect(html).toMatch(/class="review-step done">1 · Datos/);
    expect(html).toMatch(/class="review-step current" aria-current="step">2 · Revisión/);
    expect(html).toMatch(/class="review-step">3 · Aprobación/);
    const unfinished = render(undefined, { ...row, status: "PENDING" });
    expect(unfinished).not.toMatch(/class="review-step done">1 · Datos/);
    const reviewed = render({ ...page, query: parseReviewQuery({ status: "reviewed" }) }, { ...row, invoiceStatus: "REVIEWED" });
    expect(reviewed).toMatch(/class="review-step done">2 · Revisión/);
    expect(reviewed).toMatch(/class="review-step current" aria-current="step">3 · Aprobación/);
  });

  it("pins source desktop dimensions, independent cards and final theme colors", () => {
    for (const golden of [
      "grid-template-columns:295pxminmax(0,1fr);gap:20px", "grid-template-columns:minmax(0,.92fr)minmax(290px,1fr)",
      "min-height:485px", "padding:17px", "font-size:11px", "font-size:13px", "font-size:9px",
      "background:#f0f8ff;box-shadow:inset3px0#e30b21", "color:#938797", "color:#342d36",
      "background:#f1f2f6", "background:#f9f9fc", "padding:12px15px", "min-height:350px", "padding:24px",
      "max-width:330px", "padding:13px15px", "padding:23px", "gap:14px", "margin-top:22px",
      "padding:18px20px", "min-height:35px", "padding:13px20px", "border-radius:11px",
    ]) expect(compact).toContain(golden);
    expect(compact).toMatch(/\.review-page\.review-workbench\{[^}]*border:0/);
    expect(compact).toMatch(/\.review-page\.queue\{[^}]*border:1pxsolid/);
    expect(compact).toMatch(/\.review-page\.work-area\{[^}]*border:1pxsolid/);
  });

  it("narrows the queue at 1250, stacks the original at 1140 and uses a vertical mobile list", () => {
    expect(compact).toMatch(/@media\(max-width:1250px\)\{[\s\S]*?grid-template-columns:240pxminmax\(0,1fr\);gap:15px/);
    expect(compact).toContain("@media(max-width:1140px){.review-page.work-content{grid-template-columns:minmax(0,1fr)");
    expect(compact).toContain("min-height:250px");
    expect(compact).toContain("min-height:200px;max-height:330px");
    expect(compact).toMatch(/@media\(max-width:1050px\)\{[\s\S]*?grid-template-columns:220pxminmax\(0,1fr\)/);
    expect(compact).toMatch(/@media\(max-width:760px\)\{[\s\S]*?grid-template-columns:1fr/);
    expect(compact).toContain("max-height:230px;overflow-y:auto");
    expect(compact).not.toMatch(/overflow-x:scroll|\.receipt-viewer\{display:none|\.review-details\{display:none/);
  });
});
