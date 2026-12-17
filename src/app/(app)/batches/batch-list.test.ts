import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
import BatchList, { BatchStateCounts } from "./batch-list";

describe("batch list", () => {
  it("shows the source filter pills with the full array selected", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], batches: [] }));
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Todos los lotes<\/button>/);
    for (const label of ["Abiertos", "Cerrados"]) expect(html).toMatch(new RegExp(`<button[^>]*aria-pressed="false"[^>]*>${label}</button>`));
    expect(html).toContain("lucide-folder");
  });

  it.each(["pending", "reviewed", "ready", "processing", "problems"])("preserves the close blocker %s and escaped identities", (queue) => {
    const counts = { pending: 0, reviewed: 0, ready: 0, processing: 0, problems: 0, rejected: 0, history: 0, [queue]: 1 };
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], batches: [{ id: "a&b", name: "<April>", company: "A & B", clientId: "synthetic", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: null, closed: false, ticketCount: 1, counts }] }));
    expect(html).toContain("&lt;April&gt;");
    expect(html).toContain("A &amp; B");
    expect(html).toContain('href="/review?batch=a%26b"');
    expect(html).toContain("Pendientes de revisión");
    expect(html).toContain("Ver registros");
    expect(html).toMatch(/<button(?=[^>]*disabled)[^>]*>Cerrar lote/);
  });
  it.each([false, true])("renders mixed progress and retains emission gates including closed=%s", (closed) => {
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], environment: "homologacion", batches: [{ id: "mixed", name: "Mixed", company: "Synthetic", clientId: "synthetic", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: closed ? new Date("2026-04-02T12:00:00Z") : null, closed, ticketCount: 20, counts: { pending: 4, reviewed: 2, ready: 3, processing: 1, problems: 1, rejected: 2, history: 7 } }] }));
    expect(html).toContain("9 de 20 finalizados");
    expect(html).toContain("/review?batch=mixed&amp;status=problems");
    expect(html).toContain("/review?batch=mixed&amp;status=ready");
    expect(html).toContain("/reports?company=synthetic&amp;batch=mixed");
    expect(html).toContain("3 por emitir");
    expect(html).toContain('style="width:45%"');
    expect(html).toContain('style="width:15%"');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Emitir lote<\/button>/);
    expect(html).toContain("Actualizar emisión");
    expect(html).not.toContain("Entorno fiscal no disponible");
    expect(html).toContain('aria-label="Emisión del lote"');
    expect(html).toMatch(/<button(?=[^>]*disabled)[^>]*>Cerrar lote/);
  });

  it("provides empty guidance and an upload action", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], batches: [] }));
    expect(html).toContain("Todavía no hay lotes.");
    expect(html).toContain("Cargá comprobantes para crear un lote y seguir el trabajo de cada empresa.");
    expect(html).toMatch(/href="\/"[^>]*>.*Cargar comprobantes<\/a>/);
  });

  it.each([false, true])("renders zero counts and close eligibility when closed is %s", (closed) => {
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], batches: [{ id: "batch & 2", name: "Empty batch", clientId: "company", company: "Synthetic company", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: closed ? new Date("2026-04-02T12:00:00Z") : null, closed, ticketCount: 0, counts: { pending: 0, reviewed: 0, ready: 0, processing: 0, problems: 0, rejected: 0, history: 0 } }] }));
    expect(html).toContain(closed ? "Cerrado" : "Abierto");
    expect(html).toContain('style="width:0%"');
    expect(html).toContain("0 de 0 finalizados");
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>Detalle de estados<\/button>/);
    expect(html).not.toContain('aria-label="Estado de los comprobantes"');
    expect(html).toContain("Actualizar emisión");
    expect(html).toContain("Entorno fiscal no disponible");
    expect(html).toContain('href="/review?batch=batch%20%26%202"');
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Renombrar/);
    expect(html).toMatch(closed ? /<button(?=[^>]*disabled)[^>]*>Cerrar lote/ : /<button(?![^>]*disabled)[^>]*>Cerrar lote/);
  });

  it("keeps approved invoices pending issuance, exposes explicit batch emission and prevents closing", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], batches: [{ id: "batch-ready", name: "Approved", clientId: "company", company: "Synthetic", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: null, closed: false, ticketCount: 1, counts: { pending: 0, reviewed: 0, ready: 1, processing: 0, problems: 0, rejected: 0, history: 0 } }] }));
    expect(html).toContain("1 por emitir");
    expect(html).toContain("Emitir lote");
    expect(html).toContain("Entorno fiscal no disponible");
    expect(html).toContain('aria-label="Emisión del lote"');
    expect(html).toMatch(/<button(?=[^>]*disabled)[^>]*>Cerrar lote/);
  });

  it("shows company, date, ticket counts, all states and scoped review navigation", () => {
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [], batches: [{ id: "batch-1", name: "April", clientId: "company", company: "Synthetic company", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: null, closed: false, ticketCount: 200, counts: { pending: 120, reviewed: 20, ready: 0, processing: 10, problems: 5, rejected: 15, history: 30 } }] }));
    for (const label of ["April", "Synthetic company", "200", "2026", "Renombrar", "Cerrar lote"]) expect(html).toContain(label);
    expect(html).toContain("45 de 200 finalizados");
    expect(html).toContain('style="width:22.5%"');
    expect(html).toContain('href="/review?batch=batch-1"');
    expect(html).toMatch(/<button(?=[^>]*disabled)[^>]*>Cerrar lote/);
  });
  it("shows a ZIP download button only for a lot with authorized PDFs", () => {
    const batch = { id: "authorized", name: "Authorized", clientId: "company", company: "Synthetic", createdAt: new Date("2026-04-01T12:00:00Z"), closedAt: null, closed: false, ticketCount: 1, counts: { pending: 0, reviewed: 0, ready: 0, processing: 0, problems: 0, rejected: 0, history: 1 } };
    const html = renderToStaticMarkup(createElement(BatchList, { downloadableBatchIds: [batch.id], batches: [batch, { ...batch, id: "missing-pdf", name: "Incomplete" }] }));
    const cards = html.split("<article").slice(1);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain("Descargar facturas ZIP");
    expect(cards[1]).not.toContain("Descargar facturas ZIP");
    expect(cards[0]).toContain("Excel del lote");
    expect(cards[1]).not.toContain("Excel del lote");
  });

  it("keeps all fiscal counts available in the on-demand states dialog", () => {
    const counts = { pending: 120, reviewed: 20, ready: 0, processing: 10, problems: 5, rejected: 15, history: 30 };
    const html = renderToStaticMarkup(createElement(BatchStateCounts, { counts }));
    expect(html).toContain('aria-label="Estado de los comprobantes"');
    for (const [label, count] of [["Por revisar", 120], ["Revisados", 20], ["Pendientes de facturar", 0], ["Procesando", 10], ["Con problemas", 5], ["Rechazados", 15], ["Emitidos", 30]]) {
      expect(html).toContain(`<dt>${label}</dt><dd>${count}</dd>`);
    }
  });
});
