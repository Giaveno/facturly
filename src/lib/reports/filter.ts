import type { Entry } from "./ledger";

export type Filters = Record<string, string | undefined>;

function cents(input: string | undefined) {
  if (!input) return null;
  if (!/^-?\d+(?:[.,]\d{1,2})?$/.test(input)) throw new RangeError();
  const [whole, fraction = ""] = input.split(/[.,]/);
  const value = Number(whole + fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(value)) throw new RangeError();
  return value;
}

export function recipient(row: Entry) {
  const detail = row.detail;
  if (!detail) return "Sin datos";
  if (detail.docType === 99) return "Consumidor final";
  return [detail.name, detail.recipient].filter(Boolean).join(" · ") || "Sin datos";
}

function normalized(value: string) {
  return value.toLocaleLowerCase("es-AR").replace(/[\s-]/g, "");
}

export function recipientKey(row: Entry) {
  const d = row.detail;
  return d && d.docType && d.docType !== 99 && d.recipient
    ? d.docType + ":" + normalized(String(d.recipient))
    : recipient(row);
}

export function filterSales(rows: Entry[], p: Filters) {
  const min = cents(p.min), max = cents(p.max);
  for (const date of [p.from, p.to]) {
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0,10) !== date)) throw new RangeError();
  }
  if ((p.month && !/^\d{4}-(0[1-9]|1[012])$/.test(p.month)) ||
      (p.year && !/^\d{4}$/.test(p.year)) || (p.from && p.to && p.from > p.to) ||
      (min !== null && max !== null && min > max)) throw new RangeError();
  const search = normalized(p.recipient ?? "");
  const matches = search ? new Set(rows.filter(r => normalized(recipient(r)).includes(search)).map(recipientKey)) : null;
  const filtered = rows.filter(row =>
    (!p.month || row.date.startsWith(p.month)) && (!p.year || row.date.startsWith(p.year)) &&
    (!p.from || row.date >= p.from) && (!p.to || row.date <= p.to) &&
    (!p.batch || p.batch === row.detail?.batch) &&
    (!p.status || p.status === (row.detail ? "issued" : "imported")) &&
    (!p.type || Number(p.type) === row.documentType) && (!p.pos || Number(p.pos) === row.pointOfSale) &&
    (min === null || row.signedTotalCentavos >= min) && (max === null || row.signedTotalCentavos <= max) &&
    (!matches || matches.has(recipientKey(row))) && (!p.person || p.person === recipientKey(row)) &&
    (!p.q || normalized([row.documentNumber, row.authorizationCode, row.detail?.batchName, row.date, recipient(row)].join(" ")).includes(normalized(p.q)))
  );
  return filtered.sort((a,b) => {
    const order = p.order === "total" ? a.signedTotalCentavos - b.signedTotalCentavos :
      p.order === "number" ? a.documentNumber - b.documentNumber :
      p.order === "recipient" ? recipient(a).localeCompare(recipient(b), "es") : a.date.localeCompare(b.date);
    const series = a.pointOfSale - b.pointOfSale || a.documentType - b.documentType;
    return (p.dir === "asc" ? 1 : -1) * (order || series || a.documentNumber - b.documentNumber);
  });
}
