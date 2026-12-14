import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import EmissionControls, { countEmissionItems, emissionRequestRoutes, emissionSubmissionMessage, RetrySelectionSummary } from "./emission-controls";

const invoiceId = "10000000-0000-4000-8000-000000000001";
const batchId = "20000000-0000-4000-8000-000000000002";
const requestId = "30000000-0000-4000-8000-000000000003";
const attempt = "40000000-0000-4000-8000-000000000004";

describe("explicit emission controls", () => {
  it("distinguishes saved, programmed and unconfirmed responses", () => {
    expect(emissionSubmissionMessage(true, { dispatched: false })).toBe("Solicitud guardada; programación pendiente.");
    expect(emissionSubmissionMessage(true, { dispatched: true })).toContain("programada");
    expect(emissionSubmissionMessage(true, {})).toContain("No se pudo confirmar");
    expect(emissionSubmissionMessage(false, { error: "Error del servidor" })).toBe("Error del servidor");
  });
  it("counts every item of a large request without conflating pending items and failures", () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
      invoiceId: String(i), state: "queued", result: i < 250 ? { outcome: "already_emitted" } : i < 300 ? { outcome: "failed_transient" } : null,
    }));
    expect(countEmissionItems(items)).toEqual({ emitted: 250, pending: 200, problems: 50 });
  });
  it("fails closed when the trusted environment is missing", () => {
    const html = renderToStaticMarkup(createElement(EmissionControls, { kind: "invoice", id: "synthetic", ready: true }));
    expect(html).toContain("Entorno fiscal no disponible");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Emitir factura<\/button>/);
  });
  it("retains request-state access without offering new issuance for a non-ready invoice", () => {
    const html = renderToStaticMarkup(createElement(EmissionControls, { kind: "invoice", id: "synthetic" }));
    expect(html).toContain("Actualizar emisión");
    expect(html).not.toContain(">Emitir factura<");
  });
  it("posts a batch retry to its original batch but refreshes only the mounted invoice", () => {
    expect(emissionRequestRoutes(`invoice:${invoiceId}`, `batch:${batchId}`)).toEqual({
      post: `/api/batches/${batchId}/emit`,
      refresh: `/api/invoices/${invoiceId}/emit`,
    });
    expect(emissionRequestRoutes(`batch:${batchId}`, `invoice:${invoiceId}`)).toEqual({
      post: `/api/invoices/${invoiceId}/emit`,
      refresh: `/api/batches/${batchId}/emit`,
    });
    expect(emissionRequestRoutes(`invoice:${invoiceId}`, `batch:${batchId}:extra`)).toBeNull();
  });
  it("summarizes a large original batch without borrowing or listing invoice details", () => {
    const invoiceIds = Array.from({ length: 500 }, (_, i) => `synthetic-invoice-${i}`);
    const html = renderToStaticMarkup(createElement(RetrySelectionSummary, {
      request: { scope: `batch:${batchId}`, invoiceIds, id: requestId, attempt },
    }));
    expect(html).toContain(`<dt>Lote original</dt><dd>${batchId}</dd>`);
    expect(html).toContain("<dt>Comprobantes en la solicitud</dt><dd>500</dd>");
    expect(html).toContain(requestId);
    expect(html).toContain(attempt);
    expect(html).not.toMatch(/synthetic-invoice-|Destinatario|Importe/);
  });
  it("identifies a single invoice retry from the persisted scope", () => {
    const html = renderToStaticMarkup(createElement(RetrySelectionSummary, {
      request: { scope: `invoice:${invoiceId}`, invoiceIds: [invoiceId], id: requestId, attempt },
    }));
    expect(html).toContain(`<dt>Comprobante original</dt><dd>${invoiceId}</dd>`);
    expect(html).toContain("<dt>Comprobantes en la solicitud</dt><dd>1</dd>");
    expect(html).not.toContain("Lote original");
  });
});
