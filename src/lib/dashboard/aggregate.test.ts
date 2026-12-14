import { describe, expect, it } from "vitest";
import type { NormalizedHistoryDocument } from "@/lib/history-import/contract";
import { aggregateDashboard, dashboardDate } from "./aggregate";

function document(documentNumber: number, signedTotalCentavos: number, date = "2024-02-29"): NormalizedHistoryDocument {
  return { environment: "produccion", issuerCuit: "20123456786", pointOfSale: 1, documentType: signedTotalCentavos < 0 ? 13 : 11, documentNumber, fiscalKey: `produccion:20123456786:1:${signedTotalCentavos < 0 ? 13 : 11}:${documentNumber}`, currency: "PES", totalCentavos: Math.abs(signedTotalCentavos), signedTotalCentavos, date, exchangeRate: "1", authorizationCode: null };
}
describe("pure dashboard aggregation of canonical evidence", () => {
  it("sums exact signed centavos without order-dependent floating point loss", () => {
    const documents = [document(1, Number.MAX_SAFE_INTEGER), document(2, 1), document(3, -Number.MAX_SAFE_INTEGER)];
    for (const records of [documents, [...documents].reverse()]) {
      const metrics = aggregateDashboard(records, [], "2024-02-29");
      expect(metrics.currentMonth.totals).toEqual([{ currency: "PES", totalCentavos: 1 }]);
      expect(metrics.rolling12.documentCount).toBe(3);
    }
  });
  it("rejects final positive and negative overflow instead of rounding", () => {
    for (const sign of [1, -1]) expect(() => aggregateDashboard([document(1, sign * Number.MAX_SAFE_INTEGER), document(2, sign)], [], "2024-02-29")).toThrow("TOTAL_OVERFLOW");
  });
  it("unions nested/overlapping coverage and clips it to an inclusive leap month", () => {
    const metrics = aggregateDashboard([], [{ from: "2024-01-31", to: "2024-02-20" }, { from: "2024-02-04", to: "2024-02-10" }, { from: "2024-02-18", to: "2024-03-03" }], "2024-02-29");
    expect(metrics.currentMonth).toEqual({ from: "2024-02-01", to: "2024-02-29", coverage: "full", covered: [{ from: "2024-02-01", to: "2024-02-29" }], uncovered: [], documentCount: 0, lastDocumentDate: null, totals: [{ currency: "PES", totalCentavos: 0 }] });
    expect(metrics.months.at(-2)?.uncovered).toEqual([{ from: "2024-01-01", to: "2024-01-30" }]);
  });
  it("does not infer a complete month from a known document or from undeclared intervals", () => {
    expect(aggregateDashboard([document(1, 100)], [], "2024-02-29").currentMonth).toMatchObject({ coverage: "unknown", documentCount: 1, totals: [{ currency: "PES", totalCentavos: 100 }], uncovered: [{ from: "2024-02-01", to: "2024-02-29" }] });
    expect(aggregateDashboard([], [], "2024-02-29").currentMonth.totals).toEqual([]);
  });
  it("validates calendar dates and converts instants at Buenos Aires midnight", () => {
    expect(dashboardDate("2023-02-29")).toBeNull();
    expect(dashboardDate("2024-2-29")).toBeNull();
    expect(dashboardDate(new Date("invalid"))).toBeNull();
    expect(dashboardDate(new Date("2024-03-01T02:59:59Z"))).toBe("2024-02-29");
    expect(dashboardDate(new Date("2024-03-01T03:00:00Z"))).toBe("2024-03-01");
  });
});
