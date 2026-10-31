import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
vi.mock("@/lib/db/client",()=>({getDb:()=>({})}));
vi.mock("@/lib/review/read-model",()=>({listReviewInvoices:vi.fn(async()=>[])}));
vi.mock("@/lib/emission/environment",()=>({resolveArcaEnvironment:()=>"homologacion"}));
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
import Page from "./page";
import { listReviewInvoices } from "@/lib/review/read-model";
const original:ReviewInvoiceRow={rowId:"original-ticket",invoiceId:"invoice",invoiceStatus:"EMITTED",status:"CONFIDENT",clientId:"company",razonSocial:"Issuer",issuerCuit:"20123456786",issuerCondition:"monotributista",ptoVta:1,recipientMode:"consumer_final",recipientModeSource:"manual",taxRate:null,cuit:null,cuitSource:null,fields:{name:"Original data",amount:100,date:"2026-10-28"},confidence:{},manualFields:[],blocked:false,failed:false,error:null,flagged:false};
describe("original ticket navigation",()=>{
 it("passes an explicit Facturas selection to the read-only history without adding it to pending",async()=>{
  vi.mocked(listReviewInvoices).mockResolvedValue([original]);
  const history=renderToStaticMarkup(await Page({searchParams:Promise.resolve({ticket:original.rowId})}));
  expect(history).toContain(`/api/rows/${original.rowId}/image`);
  expect(history).toContain("Ticket original · solo lectura");
  expect(history).not.toContain(">Editar datos<");expect(history).not.toContain(">Aprobar<");
  const active=renderToStaticMarkup(await Page());
  expect(active).not.toContain("Original data");expect(active).not.toContain(`/api/rows/${original.rowId}/image`);
 });
 it("does not substitute another historical ticket for a missing explicit selection",async()=>{
  vi.mocked(listReviewInvoices).mockResolvedValue([original]);
  const html=renderToStaticMarkup(await Page({searchParams:Promise.resolve({ticket:"missing"})}));
  expect(html).not.toContain("Original data");
 });
});
