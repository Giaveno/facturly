import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import { parseReviewQuery } from "@/lib/review/query";
import { emptyReviewCounts } from "@/lib/review/queue";
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/review/pagination", () => ({ listReviewPage: vi.fn() }));
vi.mock("./prepare-invoice", () => ({ prepareReviewInvoice: vi.fn() }));
vi.mock("@/lib/emission/environment", () => ({ resolveArcaEnvironment: () => "homologacion" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
import Page from "./page";
import { listReviewPage } from "@/lib/review/pagination";
const original: ReviewInvoiceRow = { rowId: "00000000-0000-4000-8000-000000000062", invoiceId: "invoice", invoiceStatus: "EMITTED", status: "CONFIDENT", clientId: "company", razonSocial: "Issuer", issuerCuit: "20123456786", issuerCondition: "monotributista", ptoVta: 1, recipientMode: "consumer_final", recipientModeSource: "manual", taxRate: null, cuit: null, cuitSource: null, fields: { name: "Original data", amount: 100, date: "2026-10-28" }, confidence: {}, manualFields: [], blocked: false, failed: false, error: null, flagged: false };
function result(rows: ReviewInvoiceRow[], query = parseReviewQuery({})) {
  return { rows, query, counts: { ...emptyReviewCounts(), pending: 60, history: 1 }, total: 60, page: query.page, pageCount: 3, missingTicket: false, companies: [{ id: "company", name: "Issuer" }], batches: [], selectedRowId: query.ticket || query.selected || undefined };
}
describe("bounded review page", () => {
  it.each(["batch", "ticket"])("keeps explicit %s identity authoritative over incompatible ambient company", async identity => {
    const id = "11111111-1111-4111-8111-111111111111";
    const params = { [identity]: id, company: "not-a-company", status: "ready" };
    const query = parseReviewQuery({ [identity]: id, status: "ready" });
    vi.mocked(listReviewPage).mockResolvedValue(result([], query));
    await Page({ searchParams: Promise.resolve(params) });
    expect(listReviewPage).toHaveBeenLastCalledWith({}, query);
  });
  it("uses the server page, complete counters and URL-backed filters rather than the legacy full-history read", async () => {
    const query = parseReviewQuery({ page: "2", q: "Payer", from: "2026-01-01", to: "2026-12-31" });
    vi.mocked(listReviewPage).mockResolvedValue(result([{ ...original, invoiceStatus: "PENDING" }], query));
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ page: "2", q: "Payer", from: "2026-01-01", to: "2026-12-31" }) }));
    expect(listReviewPage).toHaveBeenLastCalledWith({}, query);
    expect(html).toContain("Página 2 de 3");
    expect(html).toContain("60 resultados");
    expect(html).toContain('name="from"');
    expect(html).toContain("page=3");
  });
  it("passes an explicit original to read-only history without adding it to pending", async () => {
    const query = parseReviewQuery({ ticket: original.rowId, status: "history" });
    vi.mocked(listReviewPage).mockResolvedValue(result([original], query));
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ ticket: original.rowId }) }));
    expect(html).toContain(`/api/rows/${original.rowId}/image`);
    expect(html).toContain("Ticket original · solo lectura");
    expect(html).not.toContain(">Editar datos<");
    expect(html).not.toContain(">Aprobar<");
  });
  it("does not present a missing environment as homologation for approved invoices", async () => {
    vi.stubEnv("ARCA_ENV", undefined);
    try {
      const query = parseReviewQuery({ status: "ready" });
      vi.mocked(listReviewPage).mockResolvedValue(result([{ ...original, invoiceStatus: "APPROVED" }], query));
      const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ status: "ready" }) }));
      expect(html).toContain("Entorno fiscal no disponible");
      expect(html).not.toContain("Homologación · PRUEBA");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("does not substitute another historical ticket for a missing explicit selection", async () => {
    vi.mocked(listReviewPage).mockResolvedValue({ ...result([]), missingTicket: true });
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ ticket: "00000000-0000-4000-8000-000000000099" }) }));
    expect(html).toContain("Comprobante no encontrado");
    expect(html).not.toContain("Original data");
  });
});
