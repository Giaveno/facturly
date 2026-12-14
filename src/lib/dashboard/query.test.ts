import { expect, it } from "vitest";
import { dashboardMonths, parseDashboardQuery, scopeDashboardPortfolio } from "./query";
const id = "11111111-1111-4111-8111-111111111111";
const companies = [{ id }];
it("uses the Buenos Aires cutoff and six calendar months across the year boundary", () => {
  expect(dashboardMonths(new Date("2026-01-01T02:00:00Z")) .map(period => period.from.slice(0, 7))).toEqual(["2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12"]);
});
it("preserves all/current defaults and deliberately accepts an empty company", () => {
  for (const params of [{}, { company: "" }]) expect(parseDashboardQuery(params, companies, "2026-01-15")).toEqual({ status: "ready", company: "", month: "2026-01" });
  expect(parseDashboardQuery({ company: id, month: "2025-08" }, companies, "2026-01-15")).toEqual({ status: "ready", company: id, month: "2025-08" });
});
it("rejects duplicate, malformed, unknown and out-of-window filters rather than broadening", () => {
  for (const params of [{ company: [id] }, { company: "bad" }, { company: "22222222-2222-4222-8222-222222222222" }, { month: ["2026-01"] }, { month: "2026-13" }, { month: "2025-07" }, { month: "2026-02" }, { month: "" }]) expect(parseDashboardQuery(params, companies, "2026-01-15").status).toBe("invalid");
  expect(parseDashboardQuery({ company: id }, null, "2026-01-15").status).toBe("unavailable");
});
it("does not turn a known company missing from the portfolio into an empty zero", () => {
  expect(scopeDashboardPortfolio({ status: "ready", asOf: "2026-01-15", clients: [] }, id)).toEqual({ status: "unavailable" });
});
