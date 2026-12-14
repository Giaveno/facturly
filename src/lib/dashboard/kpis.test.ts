import { describe, expect, it } from "vitest";
import { aggregateDashboard } from "./aggregate";
import type { ClientDashboard, PortfolioDashboardResult } from "./service";
import { buildDashboardKpis } from "./kpis";

const date = "2026-11-11";
function client(id: string): ClientDashboard {
  return { status: "ready", client: { id, cuit: "20123456786", razonSocial: id, condicionIva: "ri" }, asOf: date, metrics: aggregateDashboard([], [], date), warnings: [], sources: null, imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
}
function portfolio(clients: ClientDashboard[]): PortfolioDashboardResult { return { status: "ready", asOf: date, clients }; }
const review = { pending: 2, reviewed: 3, extractionFailed: 4, approved: 5 };
describe("portfolio KPI read model", () => {
  it("keeps every currency, signed credits and exact centavos with incomplete observations", () => {
    const a = client("a"); const b = client("b");
    if (!a.metrics || !b.metrics) throw new Error("fixture");
    a.metrics.currentMonth.totals = [{ currency: "PES", totalCentavos: 101 }, { currency: "DOL", totalCentavos: -1 }];
    a.metrics.currentMonth.documentCount = 2;
    b.metrics.currentMonth.totals = [{ currency: "PES", totalCentavos: 202 }, { currency: "DOL", totalCentavos: -9 }];
    b.metrics.currentMonth.documentCount = 2;
    expect(buildDashboardKpis(portfolio([a, b]), null, review)).toMatchObject({ finance: { status: "ready", coverage: "unknown", documentCount: 4, totals: [{ currency: "DOL", totalCentavos: -10 }, { currency: "PES", totalCentavos: 303 }] }, review: { required: 9, approved: 5 } });
  });
  it("does not silently sum healthy clients when one has no metrics", () => {
    expect(buildDashboardKpis(portfolio([client("a"), { ...client("b"), metrics: null }]), null, review).finance).toEqual({ status: "unavailable", reason: "INCOMPLETE_METRICS" });
  });
  it("distinguishes full coverage zero, partial observations and unknown money", () => {
    const a = client("a");
    expect(buildDashboardKpis(portfolio([a]), null, review).finance).toMatchObject({ totals: [], documentCount: 0, coverage: "unknown" });
    a.metrics = aggregateDashboard([], [{ from: "2026-11-01", to: date }], date);
    expect(buildDashboardKpis(portfolio([a]), null, review).finance).toMatchObject({ totals: [{ currency: "PES", totalCentavos: 0 }], coverage: "full" });
    a.metrics.currentMonth.coverage = "partial";
    expect(buildDashboardKpis(portfolio([a]), null, review).finance).toMatchObject({ coverage: "partial" });
  });
  it("fails safely on money and document counter overflow independently of operations", () => {
    for (const kind of ["money", "count"]) {
      const a = client("a"); const b = client("b");
      if (!a.metrics || !b.metrics) throw new Error("fixture");
      if (kind === "money") { a.metrics.currentMonth.totals = [{ currency: "PES", totalCentavos: Number.MAX_SAFE_INTEGER }]; b.metrics.currentMonth.totals = [{ currency: "PES", totalCentavos: 1 }]; }
      else { a.metrics.currentMonth.documentCount = Number.MAX_SAFE_INTEGER; b.metrics.currentMonth.documentCount = 1; }
      expect(buildDashboardKpis(portfolio([a, b]), null, review)).toMatchObject({ finance: { status: "unavailable", reason: "TOTAL_OVERFLOW" }, companyCount: 2, review: { required: 9 } });
    }
  });
  it("validates the exact company ID set before reporting local delegation", () => {
    const p = portfolio([client("a"), client("b")]);
    expect(buildDashboardKpis(p, [{ id: "b", delegationEnabled: false }, { id: "a", delegationEnabled: true }], review).delegation).toEqual({ registered: 1, pending: 1 });
    for (const rows of [null, [{ id: "a", delegationEnabled: true }], [{ id: "a", delegationEnabled: true }, { id: "a", delegationEnabled: false }]]) expect(buildDashboardKpis(p, rows, review).delegation).toBeNull();
  });
  it("keeps operational zero distinct from unavailable and contains counter overflow", () => {
    const p = portfolio([]);
    expect(buildDashboardKpis(p, [], { pending: 0, reviewed: 0, extractionFailed: 0, approved: 0 })).toMatchObject({ companyCount: 0, delegation: { registered: 0, pending: 0 }, finance: { totals: [], documentCount: 0, coverage: "unknown" }, review: { required: 0 } });
    expect(buildDashboardKpis(p, null, null).review).toBeNull();
    expect(buildDashboardKpis(p, null, { ...review, pending: Number.MAX_SAFE_INTEGER }).review).toBeNull();
  });
  it("selects existing monthly metrics without changing current company metadata or review", () => {
    const a = client("a");
    if (!a.metrics) throw new Error("fixture");
    a.metrics.months[10]!.totals = [{ currency: "DOL", totalCentavos: -51 }];
    a.metrics.months[10]!.documentCount = 1;
    const selected = buildDashboardKpis(portfolio([a]), [{ id: "a", delegationEnabled: true }], review, "2026-10");
    expect(selected).toMatchObject({ month: "2026-10", financialTo: "2026-10-31", finance: { totals: [{ currency: "DOL", totalCentavos: -51 }], documentCount: 1 }, companyCount: 1, delegation: { registered: 1 }, review: { required: 9 } });
    expect(buildDashboardKpis(portfolio([a]), null, review).finance).toMatchObject({ documentCount: 0 });
    a.metrics.months = [];
    expect(buildDashboardKpis(portfolio([a]), null, review, "2026-10").finance.status).toBe("unavailable");
  });
  it("preserves failures without fabricating financial or company totals", () => {
    expect(buildDashboardKpis({ status: "setup-required" }, null, review)).toMatchObject({ companyCount: null, finance: { status: "unavailable" }, review: { required: 9 } });
  });
});
