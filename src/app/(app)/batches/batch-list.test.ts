import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
import BatchList from "./batch-list";

describe("batch list", () => {
  it("shows company, date, ticket counts, all states and scoped review navigation", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { batches: [{ id: "batch-1", name: "April", clientId: "company", company: "Synthetic company", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: null, closed: false, ticketCount: 200, counts: { pending: 120, reviewed: 20, processing: 10, problems: 5, rejected: 15, history: 30 } }] }));
    for (const label of ["April", "Synthetic company", "200", "Por revisar: 120", "Revisados: 20", "Procesando: 10", "Con problemas: 5", "Rechazados: 15", "Emitidos: 30", "2026", "Renombrar", "Cerrar lote"]) expect(html).toContain(label);
    expect(html).toContain('href="/review?batch=batch-1"');
    expect(html).toMatch(/<button(?=[^>]*disabled)[^>]*>Cerrar lote/);
  });
});
