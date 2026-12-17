import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/invoices/read-model", () => ({ listIssuedInvoices: vi.fn(async () => []), countApprovedComprobantes: vi.fn(async () => 2), listComprobanteTickets: vi.fn(async () => ({})), listComprobanteBatches: vi.fn(async () => ({})) }));
vi.mock("@/lib/invoices/reconciliation", () => ({ listReservedAttempts: async () => [] }));
vi.mock("./reserved-attempts", () => ({ ReservedAttempts: () => null }));
vi.mock("./comprobantes-list", () => ({ default: () => null }));
import Page from "./page";
import { countApprovedComprobantes, listIssuedInvoices } from "@/lib/invoices/read-model";
describe("invoices approved count", () => {
  it("uses singular wording for a single approved document", async () => {
    vi.mocked(countApprovedComprobantes).mockResolvedValueOnce(1);
    const html = renderToStaticMarkup(await Page({}));
    expect(html).toContain("1 comprobante aprobado");
  });
  it("requests only the current historical page and one lookahead row", async () => {
    vi.mocked(listIssuedInvoices).mockResolvedValueOnce(Array.from({length:26}, (_,index) => ({
      invoiceId:String(index), rowId:"row", batchId:"batch", razonSocial:"Empresa " + index,
    })) as never);
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ historyPage:"2" }) }));
    expect(listIssuedInvoices).toHaveBeenCalledWith({}, { offset:25, limit:26 });
    expect(html).toContain("Empresa 24");
    expect(html).not.toContain("Empresa 25");
    expect(html).toContain("historyPage=3");
  });
  it("separates legacy records as historical read-only, never as new fiscal state", async () => {
    vi.mocked(listIssuedInvoices).mockResolvedValueOnce([{ invoiceId: "old", rowId: "original", batchId: "original-batch", batchName: "Lote histórico", status: "EMITTED", razonSocial: "Histórico", cbteTipo: 11, cbteNro: 3, cae: "123", importeTotalCentavos: 100 }] as never);
    const html = renderToStaticMarkup(await Page({}));
    expect(html).toContain("Históricos, solo lectura");
    expect(html).toContain('/review?ticket=original');
    expect(html).toContain('Ver ticket original');
    expect(html).toContain('/review?batch=original-batch');
    expect(html).toContain('Lote histórico');
    expect(html).not.toContain("EMITTED");
    expect(html).toContain("No se importan ni se reenvían a ARCA");
  });
  it("counts modern approved comprobantes even when the legacy invoice list is empty", async () => {
    const html = renderToStaticMarkup(await Page({}));
    expect(html).toContain("2 comprobantes aprobados");
    expect(html).not.toContain("empty-state");
    expect(html).not.toContain("<table");
  });
  it("shows the empty state only when neither source contains issued invoices", async () => {
    vi.mocked(countApprovedComprobantes).mockResolvedValueOnce(0);
    const html = renderToStaticMarkup(await Page({}));
    expect(html).toContain("empty-state");
    expect(html).toContain('href="/review"');
    expect(html).toContain("Ir a revisión");
    expect(html).toContain("0 comprobantes aprobados");
  });
});
