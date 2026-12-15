import { isCreditNoteCbteTipo } from "@/domain/policy";
import type { NormalizedHistoryDocument } from "@/lib/history-import/contract";

export type Sale = Pick<NormalizedHistoryDocument, "date" | "currency" | "documentType" | "signedTotalCentavos"> & {
  net: number | null;
  vat: number | null;
};

function add(a: number, b: number) {
  if (!Number.isSafeInteger(b) || !Number.isSafeInteger(a + b)) throw new RangeError("Invalid report amount");
  return a + b;
}

function empty(currency: Sale["currency"]) {
  return { currency, count: 0, total: 0, credits: 0, debits: 0, net: 0 as number | null, vat: 0 as number | null };
}

export function breakdown<T extends Sale>(rows: T[], groupBy: (row: T) => string) {
  const groups = new Map<string, ReturnType<typeof empty> & { label: string }>();
  for (const row of rows) {
    const label = groupBy(row);
    const key = row.currency + ":" + label;
    const group = groups.get(key) ?? { ...empty(row.currency), label };
    const credit = isCreditNoteCbteTipo(row.documentType);
    group.count++;
    group.total = add(group.total, row.signedTotalCentavos);
    if (credit) group.credits = add(group.credits, row.signedTotalCentavos);
    if ([2, 7, 12].includes(row.documentType)) group.debits = add(group.debits, row.signedTotalCentavos);
    for (const field of ["net", "vat"] as const) {
      const value = row[field];
      const sum = group[field];
      group[field] = sum === null || value === null ? null : add(sum, credit ? -Math.abs(value) : value);
    }
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function compareMonths(rows: Sale[], month: string) {
  const start = new Date(month + "-01T00:00:00Z");
  start.setUTCMonth(start.getUTCMonth() - 1);
  const previous = start.toISOString().slice(0, 7);
  const groups = breakdown(rows.filter(r => [previous, month].includes(r.date.slice(0, 7))), r => r.date.slice(0, 7));
  return [...new Set(groups.map(group => group.currency))].map(currency => {
    const current = groups.find(g => g.currency === currency && g.label === month);
    const prior = groups.find(g => g.currency === currency && g.label === previous);
    return {
      currency, previous: prior?.total ?? 0, total: current?.total ?? 0, count: current?.count ?? 0,
      credits: current?.credits ?? 0, debits: current?.debits ?? 0,
      net: current ? current.net : 0, vat: current ? current.vat : 0,
    };
  });
}

const decimal = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const displayAmount = (cents: number | null) => cents === null ? "Sin datos" : decimal.format(cents / 100);

export function rateLabel(items: unknown, fallback: number | null) {
  const rates = Array.isArray(items) && items.length ? items.map(item => item?.alicuota) : [fallback];
  if (rates.some(rate => ![0, 10.5, 21, 27].includes(rate))) return "Sin datos";
  return new Set(rates).size > 1 ? "Varias alícuotas" : rates[0].toLocaleString("es-AR") + " %";
}
