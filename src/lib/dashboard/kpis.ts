import { aggregateDashboard, type CurrencyTotal, type CoverageStatus } from "./aggregate";
import type { PortfolioDashboardResult } from "./service";
import type { DashboardReviewCounts } from "@/lib/review/pagination";

export interface DelegationCompany { id: string; delegationEnabled: boolean }
type Finance = { status: "ready"; totals: CurrencyTotal[]; documentCount: number; coverage: CoverageStatus } | { status: "unavailable"; reason: "INCOMPLETE_METRICS" | "TOTAL_OVERFLOW" };
export interface DashboardKpiModel {
  asOf: string | null;
  month: string | null;
  financialTo: string | null;
  finance: Finance;
  companyCount: number | null;
  delegation: { registered: number; pending: number } | null;
  review: (DashboardReviewCounts & { required: number }) | null;
}
function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error("TOTAL_OVERFLOW");
  return Number(value);
}
function integer(value: number): bigint {
  if (!Number.isSafeInteger(value)) throw new Error("TOTAL_OVERFLOW");
  return BigInt(value);
}
function financeFor(portfolio: PortfolioDashboardResult, month?: string): Finance {
  if (portfolio.status !== "ready" || portfolio.clients.some(client => !client.metrics)) return { status: "unavailable", reason: "INCOMPLETE_METRICS" };
  try {
    const totals = new Map<CurrencyTotal["currency"], bigint>();
    let count = BigInt(0);
    let coverage: CoverageStatus = portfolio.clients.length ? "full" : "unknown";
    for (const client of portfolio.clients) {
      if (!client.metrics) return { status: "unavailable", reason: "INCOMPLETE_METRICS" };
      const period = month ? client.metrics.months.find(period => period.from.slice(0, 7) === month) : client.metrics.currentMonth;
      if (!period) return { status: "unavailable", reason: "INCOMPLETE_METRICS" };
      count += integer(period.documentCount);
      if (period.coverage === "unknown") coverage = "unknown";
      else if (period.coverage === "partial" && coverage === "full") coverage = "partial";
      for (const total of period.totals) totals.set(total.currency, (totals.get(total.currency) ?? BigInt(0)) + integer(total.totalCentavos));
    }
    return { status: "ready", documentCount: safeNumber(count), coverage, totals: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, total]) => ({ currency, totalCentavos: safeNumber(total) })) };
  } catch {
    return { status: "unavailable", reason: "TOTAL_OVERFLOW" };
  }
}
export function buildDashboardKpis(portfolio: PortfolioDashboardResult, companies: readonly DelegationCompany[] | null, counts: DashboardReviewCounts | null, month?: string): DashboardKpiModel {
  let delegation: DashboardKpiModel["delegation"] = null;
  if (portfolio.status === "ready" && companies) {
    const ids = new Set(portfolio.clients.map(client => client.client.id));
    if (ids.size === portfolio.clients.length && companies.length === ids.size && new Set(companies.map(company => company.id)).size === ids.size && companies.every(company => ids.has(company.id))) {
      const registered = companies.filter(company => company.delegationEnabled).length;
      delegation = { registered, pending: companies.length - registered };
    }
  }
  let review: DashboardKpiModel["review"] = null;
  if (counts) {
    try {
      if (Object.values(counts).some(value => value < 0)) throw new Error("INVALID_COUNT");
      for (const value of Object.values(counts)) integer(value);
      review = { ...counts, required: safeNumber(integer(counts.pending) + integer(counts.reviewed) + integer(counts.extractionFailed)) };
    } catch { review = null; }
  }
  const asOf = portfolio.status === "ready" ? portfolio.asOf : null;
  const selectedMonth = month ?? asOf?.slice(0, 7) ?? null;
  const financialTo = asOf ? aggregateDashboard([], [], asOf).months.find(period => period.from.slice(0, 7) === selectedMonth)?.to ?? null : null;
  return { asOf, month: selectedMonth, financialTo, finance: financeFor(portfolio, month), companyCount: portfolio.status === "ready" ? portfolio.clients.length : null, delegation, review };
}
