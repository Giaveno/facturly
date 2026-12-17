import { expect, it } from "vitest";
import { filterSales, recipientKey } from "./filter";
import type { Entry } from "./ledger";

const current = { date:"2026-02-01", pointOfSale:2, documentType:1, documentNumber:57, signedTotalCentavos:12345,
  detail:{ recipient:"20123456789", name:"Pérez", batch:"A" } } as Entry;
const historical = {...current, detail:undefined, date:"2025-12-09", signedTotalCentavos:-120};

it("orders equal dates by numeric point of sale, type and voucher number", () => {
  const rows = ([[2,1,9],[2,1,10],[2,1,26],[2,6,1],[10,1,2]] as const).map(([pos,type,number]) => ({
    ...current, pointOfSale:pos, documentType:type, documentNumber:number,
    fiscalKey:["produccion","20123456789",pos,type,number].join(":"),
  }));
  expect(filterSales(rows, {}).map(r => r.documentNumber)).toEqual([2,1,26,10,9]);
  expect(filterSales(rows, {order:"date", dir:"asc"}).map(r => r.documentNumber)).toEqual([9,10,26,1,2]);
});

it("combines inclusive ranges, recipient, search and origin", () => {
  expect(filterSales([current, historical], { from:"2026-02-01", to:"2026-02-01", recipient:"20-12345678-9", q:"péREZ", min:"123,45", max:"123.45", batch:"A", pos:"2", type:"1" })).toEqual([current]);
  expect(filterSales([current, historical], { year:"2025", status:"imported" })).toEqual([historical]);
  expect(filterSales([current, historical], { order:"total", dir:"asc" })).toEqual([historical,current]);
});

it("matches the same CUIT across names and includes linked credit adjustments in recipient history", () => {
  const invoice = {...current, fiscalKey:"produccion:20123456789:2:1:57", detail:{...current.detail!, docType:80}};
  const credit = {...invoice, fiscalKey:"produccion:20123456789:2:3:1", date:"2026-02-02", detail:{...invoice.detail, name:null}, signedTotalCentavos:-12345};
  const other = {...invoice, fiscalKey:"produccion:20123456789:2:1:58", detail:{...invoice.detail, recipient:"20999999990"}} as Entry;
  const key = recipientKey(invoice);
  expect(key).toBe("80:20123456789");
  expect(filterSales([invoice,credit,other], {person:key})).toEqual([credit,invoice]);
  expect(filterSales([invoice,credit,other], {recipient:"Pérez", person:key})).toEqual([credit,invoice]);
});

it.each([{ min:"1.001" }, { month:"2026-13" }, { from:"2026-02-30" }, { min:"3", max:"1" }])("rejects invalid filters", params => {
  expect(() => filterSales([current], params)).toThrow();
});
