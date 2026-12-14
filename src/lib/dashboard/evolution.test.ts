import { expect, it } from "vitest";
import { aggregateDashboard } from "./aggregate";
import type { ClientDashboard, PortfolioDashboardResult } from "./service";
import { buildDashboardEvolution } from "./evolution";
const asOf = "2026-01-15";
function client(id: string): ClientDashboard {
  return { status: "ready", client: { id, cuit: "20123456786", razonSocial: id, condicionIva: "ri" }, asOf, metrics: aggregateDashboard([], [], asOf), warnings: [], sources: null, imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
}
function portfolio(clients: ClientDashboard[]): PortfolioDashboardResult { return { status: "ready", asOf, clients }; }
it("keeps the latest six months, separate signed currencies and unknown gaps", () => {
  const a = client("a"); const b = client("b");
  if (!a.metrics || !b.metrics) throw new Error("fixture");
  a.metrics.months[11]!.totals = [{ currency: "PES", totalCentavos: 101 }, { currency: "DOL", totalCentavos: -10 }];
  b.metrics.months[11]!.totals = [{ currency: "PES", totalCentavos: 202 }];
  const result = buildDashboardEvolution(portfolio([a, b]));
  expect(result.months.map(month => month.month)).toEqual(["2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01"]);
  expect(result.months[5]).toMatchObject({ finance: { status: "ready", totals: [{ currency: "DOL", totalCentavos: -10 }, { currency: "PES", totalCentavos: 303 }], coverage: "unknown" } });
  expect(result.months[0]?.finance).toMatchObject({ totals: [], coverage: "unknown" });
});
it("distinguishes full covered zero, missing periods, null metrics and safe integer overflow", () => {
  const a = client("a");
  a.metrics = aggregateDashboard([], [{ from: "2025-08-01", to: asOf }], asOf);
  expect(buildDashboardEvolution(portfolio([a])).months[0]?.finance).toMatchObject({ totals: [{ currency: "PES", totalCentavos: 0 }], coverage: "full" });
  a.metrics.months = a.metrics.months.slice(1);
  expect(buildDashboardEvolution(portfolio([a])).months[0]?.finance.status).toBe("ready");
  a.metrics.months = [];
  expect(buildDashboardEvolution(portfolio([a])).months[0]?.finance.status).toBe("unavailable");
  expect(buildDashboardEvolution(portfolio([{ ...a, metrics: null }])).months.every(month => month.finance.status === "unavailable")).toBe(true);
  const b = client("b"); a.metrics = aggregateDashboard([], [], asOf);
  a.metrics.months[11]!.totals = [{ currency: "PES", totalCentavos: Number.MAX_SAFE_INTEGER }];
  if (!b.metrics) throw new Error("fixture");
  b.metrics.months[11]!.totals = [{ currency: "PES", totalCentavos: 1 }];
  expect(buildDashboardEvolution(portfolio([a, b])).months[5]?.finance).toEqual({ status: "unavailable", reason: "TOTAL_OVERFLOW" });
});
