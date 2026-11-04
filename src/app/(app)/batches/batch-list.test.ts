import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
import BatchList from "./batch-list";

describe("batch list", () => {
  it("provides empty guidance and an upload action", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { batches: [] }));
    expect(html).toContain("Todavía no hay lotes.");
    expect(html).toContain("Cargá comprobantes para crear un lote y seguir el trabajo de cada empresa.");
    expect(html).toMatch(/href="\/"[^>]*>.*Cargar comprobantes<\/a>/);
  });

  it.each([false, true])("renders zero counts and close eligibility when closed is %s", (closed) => {
    const html = renderToStaticMarkup(createElement(BatchList, { batches: [{ id: "batch & 2", name: "Empty batch", clientId: "company", company: "Synthetic company", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: closed ? new Date("2026-04-02T12:00:00Z") : null, closed, ticketCount: 0, counts: { pending: 0, reviewed: 0, processing: 0, problems: 0, rejected: 0, history: 0 } }] }));
    expect(html).toContain(closed ? "Cerrado" : "Abierto");
    expect(html).toContain('href="/review?batch=batch%20%26%202"');
    for (const label of ["Por revisar", "Revisados", "Procesando", "Con problemas", "Rechazados", "Emitidos"]) {
      expect(html).toMatch(new RegExp(`<dt>${label}</dt><dd>0</dd>`));
    }
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Renombrar/);
    expect(html).toMatch(closed ? /<button(?=[^>]*disabled)[^>]*>Cerrar lote/ : /<button(?![^>]*disabled)[^>]*>Cerrar lote/);
  });

  it("shows company, date, ticket counts, all states and scoped review navigation", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { batches: [{ id: "batch-1", name: "April", clientId: "company", company: "Synthetic company", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: null, closed: false, ticketCount: 200, counts: { pending: 120, reviewed: 20, processing: 10, problems: 5, rejected: 15, history: 30 } }] }));
    for (const label of ["April", "Synthetic company", "200", "2026", "Renombrar", "Cerrar lote"]) expect(html).toContain(label);
    for (const [label, count] of [["Por revisar", 120], ["Revisados", 20], ["Procesando", 10], ["Con problemas", 5], ["Rechazados", 15], ["Emitidos", 30]]) {
      expect(html).toContain(`<dt>${label}</dt><dd>${count}</dd>`);
    }
    expect(html).toContain('aria-label="Estado de los comprobantes"');
    expect(html).toContain('href="/review?batch=batch-1"');
    expect(html).toMatch(/<button(?=[^>]*disabled)[^>]*>Cerrar lote/);
  });
});
