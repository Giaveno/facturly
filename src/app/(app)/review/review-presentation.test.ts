import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReviewPageResult } from "@/lib/review/pagination";
import { parseReviewQuery } from "@/lib/review/query";
import { emptyReviewCounts } from "@/lib/review/queue";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import ReviewWorkbench from "./review-workbench";

const render = (pagination?: ReviewPageResult) => renderToStaticMarkup(createElement(ReviewWorkbench, {
  rows: [],
  environment: "homologacion",
  pagination,
}));

describe("review presentation server markup (not browser layout verification)", () => {
  it("opens with a single descriptive heading and an icon-backed, plainly named upload link", () => {
    const html = render();
    expect(html.match(/<h1>/g)).toHaveLength(1);
    expect(html).toContain("<h1>Revisión de comprobantes</h1>");
    expect(html).not.toContain("01 / Flujo de trabajo");
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*><svg[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>Cargar comprobantes<\/a>/);
    expect(html).not.toContain("+ Nueva carga");
  });

  it("preserves honest empty guidance with a direct upload destination and a named keyboard queue", () => {
    const html = render();
    expect(html).toContain("No hay comprobantes para revisar");
    expect(html).toContain("Los comprobantes cargados aparecerán en esta bandeja.");
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>Cargar comprobantes<\/a>/);
    expect(html).toContain('role="region" aria-label="Comprobantes de la bandeja" tabindex="0"');
    expect(html).toContain('aria-label="Cola de revisión"');
  });

  it("preserves the batch and date filter form, search label and seven state choices", () => {
    const pagination: ReviewPageResult = {
      rows: [], counts: emptyReviewCounts(), total: 0, page: 1, pageCount: 1,
      query: parseReviewQuery({ from: "2026-01-01", to: "2026-01-31" }),
      missingTicket: false, companies: [], batches: [],
    };
    const html = render(pagination);
    expect(html).toMatch(/<form class="review-query-controls" action="\/review"/);
    expect(html).toContain('aria-label="Filtrar por lote"');
    expect(html).toMatch(/<input[^>]*type="date"[^>]*name="from"[^>]*value="2026-01-01"/);
    expect(html).toMatch(/<input[^>]*type="date"[^>]*name="to"[^>]*value="2026-01-31"/);
    expect(html).toContain(">Aplicar filtros y búsqueda</button>");
    expect(html).toContain('<span class="sr-only">Buscar comprobante</span>');
    for (const label of ["Por revisar", "Revisados", "Pendientes de facturar", "Procesando", "Con problemas", "Rechazados", "Historial"]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html).toContain('aria-label="Paginación de revisión"');
  });
});
