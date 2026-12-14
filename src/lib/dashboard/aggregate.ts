import type { HistoryCurrency, NormalizedHistoryDocument } from "@/lib/history-import/contract";

export type CoverageStatus = "full" | "partial" | "unknown";
export interface DateInterval { from: string; to: string }
export interface CurrencyTotal { currency: HistoryCurrency; totalCentavos: number }
export interface DashboardPeriod extends DateInterval {
  coverage: CoverageStatus;
  covered: DateInterval[];
  uncovered: DateInterval[];
  documentCount: number;
  lastDocumentDate: string | null;
  totals: CurrencyTotal[];
}
export interface DashboardMetrics {
  currentMonth: DashboardPeriod;
  rolling12: DashboardPeriod;
  months: DashboardPeriod[];
}

export function dashboardDate(value: string | Date = new Date()): string | null {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
    const part = (type: string) => parts.find(item => item.type === type)?.value;
    return dashboardDate(`${part("year")}-${part("month")}-${part("day")}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= "1900-01-01" && value <= "9998-12-31" ? value : null;
}
function shiftDay(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function monthStart(asOf: string, offset: number): string {
  const date = new Date(`${asOf.slice(0, 7)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 10);
}
export function unionIntervals(intervals: readonly DateInterval[]): DateInterval[] {
  const sorted = intervals.map(range => ({ ...range })).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const result: DateInterval[] = [];
  for (const range of sorted) {
    const previous = result.at(-1);
    if (previous && shiftDay(range.from, -1) <= previous.to) previous.to = previous.to > range.to ? previous.to : range.to;
    else result.push(range);
  }
  return result;
}

export function aggregateDashboard(documents: readonly NormalizedHistoryDocument[], declaredIntervals: readonly DateInterval[], asOf: string): DashboardMetrics {
  const intervals = unionIntervals(declaredIntervals);
  const start = monthStart(asOf, -11);
  const windowDocuments = documents.filter(document => document.date >= start && document.date <= asOf);
  const currencies = [...new Set<HistoryCurrency>(windowDocuments.map(document => document.currency))].sort();
  if (!currencies.length) currencies.push("PES");
  function period(from: string, to: string): DashboardPeriod {
    const covered = intervals.filter(range => range.from <= to && range.to >= from).map(range => ({ from: range.from < from ? from : range.from, to: range.to > to ? to : range.to }));
    const uncovered: DateInterval[] = [];
    let next = from;
    for (const range of covered) {
      if (next < range.from) uncovered.push({ from: next, to: shiftDay(range.from, -1) });
      next = shiftDay(range.to, 1);
    }
    if (next <= to) uncovered.push({ from: next, to });
    const coverage: CoverageStatus = !covered.length ? "unknown" : uncovered.length ? "partial" : "full";
    const selected = windowDocuments.filter(document => document.date >= from && document.date <= to);
    const totals = new Map<HistoryCurrency, bigint>();
    for (const document of selected) {
      if (!Number.isSafeInteger(document.signedTotalCentavos)) throw new Error("TOTAL_OVERFLOW");
      totals.set(document.currency, (totals.get(document.currency) ?? BigInt(0)) + BigInt(document.signedTotalCentavos));
    }
    if (coverage === "full") for (const currency of currencies) if (!totals.has(currency)) totals.set(currency, BigInt(0));
    const money = [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => {
      if (amount > BigInt(Number.MAX_SAFE_INTEGER) || amount < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error("TOTAL_OVERFLOW");
      return { currency, totalCentavos: Number(amount) };
    });
    return { from, to, coverage, covered, uncovered, documentCount: selected.length, lastDocumentDate: selected.reduce<string | null>((latest, document) => !latest || document.date > latest ? document.date : latest, null), totals: money };
  }
  const months = Array.from({ length: 12 }, (_, index) => {
    const offset = index - 11;
    return period(monthStart(asOf, offset), offset === 0 ? asOf : shiftDay(monthStart(asOf, offset + 1), -1));
  });
  return { currentMonth: period(monthStart(asOf, 0), asOf), rolling12: period(start, asOf), months };
}
