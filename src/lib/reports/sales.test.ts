import { expect, it } from "vitest";
import { breakdown, compareMonths, rateLabel, type Sale } from "./sales";

it("reads direct item VAT without attributing a mixed voucher to a single rate", () => {
  expect(rateLabel([{alicuota:10.5}], null)).toBe("10,5 %");
  expect(rateLabel([{alicuota:21}, {alicuota:27}], 21)).toBe("Varias alícuotas");
  expect(rateLabel([{}], 21)).toBe("Sin datos");
  expect(rateLabel(undefined, 21)).toBe("21 %");
});

const invoice: Sale = { date: "2026-01-15", currency: "PES", documentType: 1, signedTotalCentavos: 121, net: 100, vat: 21 };

it("compares across January without converting currencies and signs adjustments", () => {
  expect(compareMonths([
    invoice,
    { ...invoice, date: "2025-12-12" },
    { ...invoice, documentType: 3, signedTotalCentavos: -121 },
    { ...invoice, documentType: 7 },
    { ...invoice, currency: "DOL", net: null, vat: null },
  ], "2026-01")).toEqual([
    { currency: "PES", previous: 121, total: 121, net: 100, vat: 21, count: 3, credits: -121, debits: 121 },
    { currency: "DOL", previous: 0, total: 121, net: null, vat: null, count: 1, credits: 0, debits: 0 },
  ]);
});

it("keeps negative amounts negative on already signed historical credit notes", () => {
  expect(breakdown([{ ...invoice, documentType:3, signedTotalCentavos:-121, net:-100, vat:-21 }], () => "credits")[0])
    .toMatchObject({ net:-100, vat:-21, total:-121 });
});

it.each([500, 1000])("keeps integer precision for %i rows and suppresses incomplete tax totals", size => {
  const rows = Array.from({length: size}, () => invoice);
  expect(breakdown([...rows, {...invoice, net: null}], () => "all")[0])
    .toMatchObject({ count: size + 1, net: null, total: (size + 1) * 121 });
  expect(() => breakdown([...rows, {...invoice, signedTotalCentavos: Number.MAX_SAFE_INTEGER}], () => "all")).toThrow();
});
