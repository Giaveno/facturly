import { describe, expect, it } from "vitest";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import { isEditable, reviewBlockReason, statusLabel, reviewQueue, nextReviewTicket } from "./workbench-state";
const row:ReviewInvoiceRow={recipientMode:"identified",recipientModeSource:"legacy_migration",taxRate:21,issuerCondition:"ri",rowId:"row",status:"CONFIDENT",cuit:"30710145764",cuitSource:"ocr",fields:{name:"Payer",amount:100,date:"2026-10-28"},confidence:{name:0.9},manualFields:[],issuerCuit:"20123456786",ptoVta:1,clientId:"client",razonSocial:"Issuer",blocked:false,failed:false,error:null,invoiceId:"invoice",invoiceStatus:"PENDING",flagged:false};
describe("workbench affordances",()=>{
 it("advances to the next visible ticket, wraps at the end and clears an empty queue",()=>{
  const visible=[row,{...row,rowId:"second"},{...row,rowId:"third"}];
  expect(nextReviewTicket(visible,"second")).toBe("third");
  expect(nextReviewTicket(visible,"third")).toBe("row");
  expect(nextReviewTicket([row],"row")).toBe("");
 });
 it.each([
  ["PENDING","CONFIDENT","pending"], ["REVIEWED","CORRECTED","reviewed"],
  ["PENDING","PENDING","processing"], ["APPROVED","CONFIDENT","processing"],
  ["EMITTING","CONFIDENT","processing"], ["PENDING","FAILED","problems"],
  ["EMIT_ERROR","CONFIDENT","problems"], ["EMIT_FAILED","CONFIDENT","problems"],
  ["REJECTED","CONFIDENT","rejected"], ["EMITTED","CONFIDENT","history"],
  ["UNKNOWN","CONFIDENT","problems"],
 ])("classifies %s / %s into %s without granting approval",(invoiceStatus,status,expected)=>{
  const input={...row,invoiceStatus,status,failed:status==="FAILED"};
  expect(reviewQueue(input)).toBe(expected);
  if (["problems","processing","rejected","history"].includes(expected)) expect(isEditable(input)).toBe(false);
 });
 it("keeps failed extraction locked even when its extraction status is stale",()=>{
  expect(reviewQueue({...row,failed:true})).toBe("problems");
  expect(isEditable({...row,failed:true})).toBe(false);
 });
 it("explains reconciliation before another uncertain emission",()=>{
  expect(reviewBlockReason({...row,invoiceStatus:"EMIT_ERROR"})).toContain("conciliar");
 });
 it("matches anonymous readiness and exact identification boundary",()=>{
  const cf={...row,recipientMode:"consumer_final" as const,cuit:null,fields:{...row.fields,name:"",amount:999999999}};
  expect(reviewBlockReason(cf)).toBeNull();expect(reviewBlockReason({...cf,fields:{...cf.fields,amount:1000000000}})).toMatch(/identificar/);
  expect(reviewBlockReason({...cf,taxRate:null})).toMatch(/alícuota/);
  expect(reviewBlockReason({...cf,taxRate:null,issuerCondition:"monotributista"})).toBeNull();
 });
 it("separates correction, confirmation and approval states",()=>{expect(isEditable(row)).toBe(true);expect(reviewBlockReason(row)).toBeNull();expect(statusLabel(row)).toBe("Pendiente de revisión");expect(statusLabel({...row,invoiceStatus:"REVIEWED"})).toBe("Revisado");expect(statusLabel({...row,invoiceStatus:"APPROVED"})).not.toBe("Emitido");});
 it.each(["APPROVED","EMITTING","EMITTED","EMIT_ERROR","EMIT_FAILED","REJECTED"])("terminal/in-flight %s is read-only even with flagged data",invoiceStatus=>{expect(isEditable({...row,invoiceStatus,flagged:true,blocked:true})).toBe(false);});
 it.each(["PENDING","FAILED"])("unfinished %s OCR cannot be edited or confirmed",status=>{const input={...row,status,failed:status==="FAILED"};expect(isEditable(input)).toBe(false);expect(reviewBlockReason(input)).not.toBeNull();});
 it("complete BLOCKED data can be confirmed without fake corrections",()=>{const input={...row,blocked:true,status:"BLOCKED"};expect(reviewBlockReason(input)).toBeNull();expect(statusLabel(input)).toBe("Pendiente de revisión");});
 it.each([{cuit:null},{fields:{...row.fields,name:""}},{fields:{...row.fields,date:"2026-02-30"}},{fields:{...row.fields,amount:0}}])("invalid required fields block confirmation: %j",invalid=>{expect(reviewBlockReason({...row,...invalid})).not.toBeNull();});
});
