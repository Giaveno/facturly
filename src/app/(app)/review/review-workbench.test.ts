import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
vi.mock("next/navigation",()=>({useRouter:()=>({refresh:vi.fn()})}));
import ReviewWorkbench from "./review-workbench";
const row:ReviewInvoiceRow={recipientMode:"identified",recipientModeSource:"legacy_migration",taxRate:21,issuerCondition:"ri",rowId:"00000000-0000-4000-8000-000000000000",status:"CONFIDENT",cuit:"30710145764",cuitSource:"ocr",fields:{name:"Real payer",amount:100,date:"2026-10-28"},confidence:{name:0.9},manualFields:[],issuerCuit:"20123456786",ptoVta:1,clientId:"client",razonSocial:"Actual issuer",blocked:false,failed:false,error:null,invoiceId:"invoice",invoiceStatus:"PENDING",flagged:false};
const render=(rows:ReviewInvoiceRow[],selectedRowId?:string)=>renderToStaticMarkup(createElement(ReviewWorkbench,{rows,environment:"homologacion",selectedRowId}));
describe("review workbench server markup (not browser verification)",()=>{
 it("shows truthful Excel provenance and item/service details without requesting an image",()=>{
  const imported: ReviewInvoiceRow = { ...row, recipientMode: "consumer_final", taxRate: null, issuerCondition: "exento", source: { kind: "excel", fileName: "synthetic.xlsx", fileRow: 7, externalReference: "sale-1", revision: 1, data: { row: 7, externalReference: "sale-1", date: "2026-10-28", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Real consulting service", concept: 2, quantity: "2", unitPriceCentavos: 50, totalCentavos: 100, taxRate: null, serviceFrom: "2026-10-01", serviceTo: "2026-10-28", paymentDue: "2026-11-01" } } };
  const html=render([imported]);
  expect(html).toContain("synthetic.xlsx"); expect(html).toContain("Fila 7");
  expect(html).toContain("Real consulting service"); expect(html).toContain("Servicios (2)");
  expect(html).not.toContain(`/api/rows/${row.rowId}/image`);
  expect(html).not.toContain("Origen: OCR"); expect(html).not.toContain("Solo productos");
  const reviewed=render([{...imported,invoiceStatus:"REVIEWED"}],row.rowId);
  expect(reviewed).toContain("2026-10-28"); expect(reviewed).toContain("2026-11-01");
  expect(reviewed).not.toContain("Día de la aprobación en Argentina");
 });
 it("defaults to Por revisar and excludes reviewed, processing, problematic, rejected and emitted tickets",()=>{
  const rows=[row,...["REVIEWED","APPROVED","EMIT_ERROR","REJECTED","EMITTED"].map(invoiceStatus=>({...row,rowId:invoiceStatus,invoiceStatus,fields:{...row.fields,name:`Only ${invoiceStatus}`}}))];
  const html=render(rows);
  expect(html).toMatch(/aria-pressed="true"[^>]*>Por revisar</);
  for(const status of ["REVIEWED","APPROVED","EMIT_ERROR","REJECTED","EMITTED"]) expect(html).not.toContain(`Only ${status}`);
  for(const label of ["Revisados","Procesando","Con problemas","Rechazados"]) expect(html).toContain(label);
 });
 it("opens an emitted original explicitly without restoring it to the active queue",()=>{
  const html=render([{...row,invoiceStatus:"EMITTED"}],row.rowId);
  expect(html).toContain(`/api/rows/${row.rowId}/image`);
  expect(html).toContain("Ticket original · solo lectura");
  expect(html).not.toContain(">Editar datos<");expect(html).not.toContain(">Aprobar<");
  expect(html).toMatch(/aria-pressed="true"[^>]*>Historial</);
 });
 it("renders explicit anonymous CF without presenting stale OCR CUIT as fiscal identity",()=>{
  const html=render([{...row,recipientMode:"consumer_final",recipientModeSource:"upload_default",cuit:"30710145764",issuerCondition:"monotributista",taxRate:null}]);
  expect(html).toContain("Consumidor Final");expect(html).toContain("Modo predeterminado de la carga");
  expect(html).not.toContain("CUIT del destinatario");expect(html).not.toContain("30710145764");
  expect(html).toContain("solo referencia, no receptor fiscal");expect(html).toContain("Solo productos");expect(html).not.toContain("\\u00");
 });
 it("explains identified verification and blocks RI without a selected taxable rate",()=>{
  const html=render([{...row,taxRate:null}]);expect(html).toContain("Facturar a un CUIT");expect(html).toContain("en Padrón antes de aprobar");
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Confirmar revisión<\/button>/);
 });
 it.each(["CONFIDENT","BLOCKED","CORRECTED"])("%s requires explicit review with no numerical certainty or exceptional warning",status=>{
  const html=render([{...row,status,blocked:status==="BLOCKED",confidence:{name:0.79,cuit:0.79,amount:0.79,date:0.79}}]);
  expect(html).toContain("Pendiente de revisión");
  expect(html).toMatch(/<button[^>]*class="btn"[^>]*>Confirmar revisión<\/button>/);
  expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Confirmar revisión<\/button>/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Aprobar<\/button>/);
  expect(html).not.toMatch(/79\s*%|certeza|Requiere atención|Requiere revisión|source-note alert/);
  expect(html).toContain("Origen: OCR");
 });
 it("manual provenance does not expose original confidence",()=>{const html=render([{...row,manualFields:["name"],confidence:{name:0.79}}]);expect(html).toContain("Origen: corrección manual");expect(html).not.toMatch(/79\s*%|certeza|OCR original/);});
 it("renders actual row/issuer/image endpoint, separate actions, and no simulated receipt",()=>{const html=render([row]);expect(html).toContain("Revisión de comprobantes");expect(html).not.toContain("Revisi?n");expect(html).toContain("Actual issuer");expect(html).toContain("Real payer");expect(html).toContain("20123456786");expect(html).toContain(`/api/rows/${row.rowId}/image`);expect(html).toContain("Confirmar revisión");expect(html).toContain("Editar datos");expect(html).toContain("Aprobar");expect(html).not.toContain("SIMULADA");expect(html).not.toContain("mock-emblem");});
 it("separates advisory ticket matches from identical-file rejection without disabling review",()=>{
  const html=render([{...row,possibleDuplicate:true}]);
  expect(html).toContain("Posible ticket repetido · no es un archivo idéntico");
  expect(html).toContain("Dos ventas legítimas pueden coincidir");
  expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Confirmar revisión<\/button>/);
 });
 it.each(["FAILED","PENDING"])("offers stored-image recovery for %s and exposes the problem",status=>{
  const html=render([{...row,status,failed:status==="FAILED",error:"Synthetic OCR failure",ocrScheduling:"unscheduled"}],row.rowId);
  expect(html).toContain(status==="FAILED"?"Reintentar extracción":"Recuperar procesamiento");
  expect(html).toContain(status==="FAILED"?"Synthetic OCR failure":"programación OCR está pendiente");
  expect(html).not.toContain(">Editar datos<");
 });
 it("does not offer OCR retry for fiscal or already scheduled rows",()=>{
  for(const invoiceStatus of ["APPROVED","EMITTED","EMIT_ERROR","EMIT_FAILED"]){
   const html=render([{...row,status:"FAILED",failed:true,invoiceStatus}],row.rowId);
   expect(html).not.toContain(">Reintentar extracción<");
  }
  expect(render([{...row,status:"PENDING",ocrScheduling:"scheduled"}],row.rowId)).not.toContain(">Recuperar procesamiento<");
 });
 it("offers a distinct pending issuance queue and explicit emission without claiming approval emits",()=>{
  const html=render([{...row,invoiceStatus:"APPROVED"}],row.rowId);
  expect(html).toContain('aria-label="Pendientes de facturar"');
  expect(html).toContain("Emitir factura");
  expect(html).toContain("Facturas listas para emitir");
  expect(html).not.toContain("Revisión de comprobantes");
  expect(html).not.toContain("receipt-viewer");
  expect(html).not.toContain("Eliminar definitivamente");
  expect(html).not.toContain("Esta acción puede iniciar una emisión fiscal en ARCA.");
 });
 it("renders empty state honestly",()=>{expect(render([])).toContain("No hay comprobantes para revisar");});
 it.each(["PENDING","FAILED"])("explains unfinished extraction %s and exposes no edit action",status=>{const html=render([{...row,status,failed:status==="FAILED"}],row.rowId);expect(html).not.toContain(">Editar datos<");expect(html).toContain("Actualizar estado");});
 it.each(["APPROVED","EMITTING","EMITTED","EMIT_ERROR","EMIT_FAILED","REJECTED"])("%s is read-only",invoiceStatus=>{const html=render([{...row,invoiceStatus}],row.rowId);if(invoiceStatus!=="APPROVED")expect(html).toContain("Edición no disponible");expect(html).not.toContain(">Editar datos<");expect(html).not.toContain(">Confirmar revisión<");});
});


describe("reviewed fiscal details", () => {
 it("shows every fiscal field for reviewed CF without using stale OCR identity", () => {
  const html = render([{...row, invoiceStatus:"REVIEWED", recipientMode:"consumer_final", fields:{...row.fields, amount:121000}}],row.rowId);
  for (const label of ["Detalle completo para facturar", "Factura B (006)", "PtoVta", "DocTipo", "DocNro", "CondicionIVAReceptorId", "CbteFch", "FchVtoPago", "MonId", "MonCotiz", "ImpNeto", "ImpIVA", "ImpTotal", "ImpTotConc", "ImpOpEx", "ImpTrib", "CantReg", "CbteDesde / CbteHasta", "Base", "Homologaci\u00f3n: sin validez fiscal"]) expect(html).toContain(label);
  expect(html).not.toContain("30710145764");
  expect(html).toContain("no extrae ni env\u00eda un detalle");
 });
 it("does not invent registry values or show a preview before review", () => {
  expect(render([row])).not.toContain("Detalle completo para facturar");
  const html=render([{...row, invoiceStatus:"REVIEWED"}],row.rowId);
  expect(html).toContain("Pendiente de verificar en Padr\u00f3n antes de aprobar");
  expect(html).not.toContain("Factura B (006)");
 });
 it("shows the exempt issuer's IVA treatment while waiting for the identified recipient", () => {
  const html=render([{...row, invoiceStatus:"REVIEWED", issuerCondition:"exento", taxRate:null}],row.rowId);
  expect(html).not.toContain("Factura C (011)"); expect(html).toContain("sin IVA");
  expect(html).toContain("Pendiente de verificar en Padr\u00f3n antes de aprobar");
 });
});
