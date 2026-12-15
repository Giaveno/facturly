import * as XLSX from "xlsx";
import type { NormalizedHistoryDocument } from "@/lib/history-import/contract";

export const documentNames: Record<number, string> = {
  1: "Factura A", 2: "Nota de débito A", 3: "Nota de crédito A",
  6: "Factura B", 7: "Nota de débito B", 8: "Nota de crédito B",
  11: "Factura C", 12: "Nota de débito C", 13: "Nota de crédito C",
};

type Row = Record<string, string | number | null>;
type Sheet = { name: string; rows: Row[] };
const money = new Set(["Neto", "IVA", "Exento", "Tributos", "Total"]);

export function writeWorkbook(sheets: Sheet[]) {
  const book = XLSX.utils.book_new();
  for (const { name, rows } of sheets) {
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet["!autofilter"] = { ref: sheet["!ref"]! };
    sheet["!cols"] = Object.keys(rows[0]!).map((header, column) => {
      let width = money.has(header) ? 17 : header.length + 5;
      rows.forEach((row, index) => {
        width = Math.max(width, String(row[header] ?? "").length + 3);
        if (money.has(header) && row[header] != null) {
          sheet[XLSX.utils.encode_cell({ r: index + 1, c: column })].z = "#,##0.00;[Red](#,##0.00);0.00";
        }
      });
      return { wch: Math.min(55, width) };
    });
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx", compression: true }));
}

export function monthlySheets(company: string, month: string, documents: NormalizedHistoryDocument[]): Sheet[] {
  const summary: Row[] = [];
  const detail: Row[] = [];
  const groups = new Map<string, Map<number | "Total", { count: number; cents: number }>>();
  for (const doc of documents) {
    const { currency, documentType, signedTotalCentavos } = doc;
    if (!groups.has(currency)) groups.set(currency, new Map());
    const types = groups.get(currency)!;
    for (const key of [documentType, "Total"] as const) {
      const group = types.get(key) ?? { count: 0, cents: 0 };
      group.count++;
      group.cents += signedTotalCentavos;
      if (!Number.isSafeInteger(group.cents)) throw new RangeError("Report total out of range");
      types.set(key, group);
    }
    detail.push({
      Fecha: doc.date, Tipo: documentType, Comprobante: documentNames[documentType]!, "Punto de venta": doc.pointOfSale, Número: doc.documentNumber,
      CAE: doc.authorizationCode, Moneda: currency, Total: signedTotalCentavos / 100,
    });
  }
  for (const [currency, types] of groups) {
    const keys = [...types.keys()].filter(key => key !== "Total").sort((a, b) => a - b);
    for (const key of [...keys, "Total"] as const) {
      const group = types.get(key)!;
      summary.push({
        Empresa: company, CUIT: documents[0]!.issuerCuit, Mes: month, Entorno: "Producción",
        Moneda: currency, Tipo: key, Comprobante: key === "Total" ? null : documentNames[key]!,
        Cantidad: group.count, Total: group.cents / 100,
      });
    }
  }
  return [{ name: "Resumen", rows: summary }, { name: "Detalle", rows: detail }];
}
