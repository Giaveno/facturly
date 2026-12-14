import { aggregateDashboard, dashboardDate } from "./aggregate";
import type { PortfolioDashboardResult } from "./service";
import { isUuid } from "@/lib/uuid";

export type DashboardSearchParams = Record<string, string | string[] | undefined>;
export type DashboardQuery = { status: "ready"; company: string; month: string } | { status: "invalid" | "unavailable" };

export function dashboardMonths(asOf: string | Date) {
  const date = dashboardDate(asOf);
  return date ? aggregateDashboard([], [], date).months.slice(-6) : [];
}

export function parseDashboardQuery(params: DashboardSearchParams, companies: readonly { id: string }[] | null, asOf: string | Date): DashboardQuery {
  const months = dashboardMonths(asOf);
  if (Array.isArray(params.company) || Array.isArray(params.month)) return { status: "invalid" };
  const company = params.company ?? "";
  const month = params.month ?? months.at(-1)?.from.slice(0, 7) ?? "";
  if ((company && !isUuid(company)) || !months.some(period => period.from.slice(0, 7) === month)) return { status: "invalid" };
  if (company && !companies) return { status: "unavailable" };
  if (company && !companies?.some(client => client.id === company)) return { status: "invalid" };
  return { status: "ready", company, month };
}

export function scopeDashboardPortfolio(portfolio: PortfolioDashboardResult, company: string): PortfolioDashboardResult {
  if (!company || portfolio.status !== "ready") return portfolio;
  const clients = portfolio.clients.filter(row => row.client.id === company);
  return clients.length === 1 ? { ...portfolio, clients } : { status: "unavailable" };
}
