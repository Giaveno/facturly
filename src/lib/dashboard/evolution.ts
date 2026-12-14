import type { PortfolioDashboardResult } from "./service";
import { buildDashboardKpis, type DashboardKpiModel } from "./kpis";
import { dashboardMonths } from "./query";

export interface DashboardEvolutionModel {
  asOf: string | null;
  months: { month: string; to: string; finance: DashboardKpiModel["finance"] }[];
}

export function buildDashboardEvolution(portfolio: PortfolioDashboardResult): DashboardEvolutionModel {
  if (portfolio.status !== "ready") return { asOf: null, months: [] };
  return {
    asOf: portfolio.asOf,
    months: dashboardMonths(portfolio.asOf).map(period => {
      const month = period.from.slice(0, 7);
      return { month, to: period.to, finance: buildDashboardKpis(portfolio, null, null, month).finance };
    }),
  };
}
