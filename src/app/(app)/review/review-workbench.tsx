"use client";
import Link from "next/link";
import { AppSelect } from "@/components/ui/app-select";
import { FileText, LockKeyhole, Plus } from "lucide-react";
import React, { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import type { ReviewPageResult } from "@/lib/review/pagination";
import { reviewHref, type ReviewQuery } from "@/lib/review/query";
import { formatCentavos, parseToCentavos } from "@/domain/money";
import ReceiptViewer from "./receipt-viewer";
import ExcelDetails, { ExcelProvenance, conceptLabel } from "./excel-details";
import { createApprovalSnapshot } from "@/domain/approval-snapshot";
import { isVerifiedRecipientCondition, type VerifiedRecipientCondition } from "@/domain/review-fiscal-data";
import FiscalPreview from "./fiscal-preview";
import EmissionControls from "./emission-controls";
import ReadyWorkspace from "./ready-workspace";
import { isEditable, reviewBlockReason, statusLabel, reviewQueue, nextReviewTicket, type ReviewQueue } from "./workbench-state";
import { removeReviewDraft, clearReviewDrafts, retainReviewDrafts, retainReviewPageDrafts, restoreReviewDrafts, type ReviewDraft } from "./draft-cache";
import "./review-workbench.css";

type Draft = ReviewDraft;
const money = (amount:number) => new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS"}).format(amount/100);
const fromRow = (row:ReviewInvoiceRow):Draft => ({name:row.fields.name,cuit:row.cuit??"",date:row.fields.date,amount:formatCentavos(row.fields.amount),recipientMode:row.recipientMode,taxRate:row.taxRate === null ? "" : String(row.taxRate),...(row.source ? {description:row.source.data.description,quantity:row.source.data.quantity,unitPrice:formatCentavos(row.source.data.unitPriceCentavos),concept:String(row.source.data.concept),serviceFrom:row.source.data.serviceFrom??"",serviceTo:row.source.data.serviceTo??"",paymentDue:row.source.data.paymentDue??""} : {})});

export default function ReviewWorkbench({rows,environment,selectedRowId,batchId,pagination,prepareInvoice}: {rows:ReviewInvoiceRow[];environment?:"production"|"homologacion";selectedRowId?:string;batchId?:string;pagination?:ReviewPageResult;prepareInvoice?:(rowId:string)=>Promise<string>}) {
 const router = useRouter();
 const [deletedRows,setDeletedRows] = useState<string[]>([]);
 const [deletionNotice,setDeletionNotice] = useState("");
 const [selected,setSelected] = useState(selectedRowId??"");
 const [transitions,setTransitions] = useState<Record<string,{previous:string;next:string}>>({});
 const [issuer,setIssuer] = useState(pagination?.query.company || "all");
 const [query,setQuery] = useState(pagination?.query.q ?? "");
 const [filter,setFilter] = useState<ReviewQueue>(()=>{
  const initial=rows.find(item=>item.rowId===selectedRowId);
  return pagination?.query.status ?? (initial ? reviewQueue(initial) : "pending");
 });
 const [mode,setMode] = useState("details");
 const [drafts,setDrafts] = useState<Record<string,Draft>>({});
 const [editing,setEditing] = useState<Record<string,boolean>>({});
 const [cacheRestored,setCacheRestored] = useState(false);
 const [busy,setBusy] = useState(false);
 const [refreshing,startTransition] = useTransition();
 const [message,setMessage] = useState<{rowId:string;text:string}|null>(null);
 const approval = useRef<HTMLDialogElement>(null);
 const [approvalRow,setApprovalRow] = useState<string|null>(null);
 const [recipientCheck,setRecipientCheck] = useState<{ key:string; pending:boolean; condition?:VerifiedRecipientCondition; error?:string } | null>(null);
 const recipientRequest = useRef(0);
 const pending = busy || refreshing;
 const currentRows=rows.map(item=>{
  const transition=transitions[item.rowId];
  return transition && item.invoiceStatus===transition.previous ? {...item,invoiceStatus:transition.next} : item;
 });
 const visible = currentRows.filter(r=>!deletedRows.includes(r.rowId) && (pagination || ((issuer==="all" || r.clientId===issuer) && `${r.fields.name} ${r.cuit??""} ${r.rowId} ${r.razonSocial}`.toLocaleLowerCase("es-AR").includes(query.toLocaleLowerCase("es-AR")))) && reviewQueue(r)===filter);
 const row = visible.find(r=>r.rowId===selected) ?? visible[0];
 const dirtyIds = Object.keys(drafts).filter(id=>{if(deletedRows.includes(id))return false;const original=rows.find(r=>r.rowId===id);return original && JSON.stringify(drafts[id])!==JSON.stringify(fromRow(original));});
 const hasDirty = dirtyIds.length>0;
 useEffect(()=>{
  setTransitions(current=>{
   const retained=Object.fromEntries(Object.entries(current).filter(([id,transition])=>rows.some(item=>item.rowId===id && item.invoiceStatus===transition.previous)));
   return Object.keys(retained).length===Object.keys(current).length ? current : retained;
  });
 },[rows]);
 useEffect(()=>{
  if (pagination) setSelected(selectedRowId ?? "");
 },[pagination,selectedRowId]);
 useEffect(()=>{
  if (cacheRestored)return;
  const retained=restoreReviewDrafts(rows.map(item=>item.rowId));
  setDrafts(retained.drafts);setEditing(retained.editing);setCacheRestored(true);
 },[rows,cacheRestored]);
 useEffect(()=>{if(cacheRestored){if(pagination)retainReviewPageDrafts(rows.map(item=>item.rowId),Object.fromEntries(Object.entries(drafts).filter(([id])=>rows.some(row=>row.rowId===id))),Object.fromEntries(Object.entries(editing).filter(([id])=>rows.some(row=>row.rowId===id))));else retainReviewDrafts(drafts,editing);}},[drafts,editing,cacheRestored,pagination,rows]);
 useEffect(()=>{
  if (!hasDirty) return;
  const beforeUnload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
  const beforeNavigation=(event:MouseEvent)=>{const anchor=event.target instanceof Element ? event.target.closest("a[href]") : null;if(anchor && !(pagination && new URL(anchor.getAttribute("href")??"",window.location.href).pathname==="/review")){if(!window.confirm("Hay correcciones sin guardar. ¿Desea salir y descartarlas?")){event.preventDefault();event.stopPropagation();}else{clearReviewDrafts();}}};
  window.addEventListener("beforeunload",beforeUnload);
  document.addEventListener("click",beforeNavigation,true);
  return ()=>{window.removeEventListener("beforeunload",beforeUnload);document.removeEventListener("click",beforeNavigation,true);};
 },[hasDirty,pagination]);
 function update(key:keyof Draft,value:string) { if(!row)return;setDrafts(current=>({...current,[row.rowId]:{...(current[row.rowId]??fromRow(row)),[key]:value,...(key === "recipientMode" ? {cuit:""} : {})}})); }
 function cancel() {if(!row)return;if(dirtyIds.includes(row.rowId)&&!window.confirm("¿Descartar las correcciones sin guardar de este comprobante?"))return;setDrafts(current=>{const next={...current};delete next[row.rowId];return next;});setEditing(current=>({...current,[row.rowId]:false}));}
 function navigate(changes:Partial<ReviewQuery>) {
  if(pagination)router.push(reviewHref(pagination.query,{page:1,ticket:"",selected:"",...changes}),{scroll:false});
 }
 function selectTicket(id:string) {
  setSelected(id);
  if(pagination)router.replace(reviewHref(pagination.query,{ticket:"",selected:id}),{scroll:false});
 }
 function advance(targetId:string) {
  const next=nextReviewTicket(visible,targetId);
  setSelected(next);
  if(pagination)router.replace(reviewHref(pagination.query,{ticket:"",selected:next}),{scroll:false});
 }
 async function run(path:string,body:unknown,success:string,nextStatus?:string):Promise<boolean> {
  if(!row || pending)return false;
  const rowId=row.rowId;setBusy(true);setMessage(null);
  try {
   let actionPath=path;
   if(!row.invoiceId && prepareInvoice && path.startsWith("/api/invoices/")){
    const invoiceId=await prepareInvoice(rowId);
    actionPath=path.replace("/api/invoices//",`/api/invoices/${invoiceId}/`);
   }
   const response=await fetch(actionPath,{method:"POST",headers:{"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
   if(!response.ok){const result=await response.json().catch(()=>({}));setMessage({rowId,text:(path.endsWith("/corrections") || path.endsWith("/excel-source") || response.status===409)&&typeof result.error==="string"?result.error:response.status===409?"El comprobante cambió o no está listo para esta acción. Actualice los datos y vuelva a revisar.":response.status===401?"La sesión venció. Inicie sesión nuevamente.":"No se pudo completar la acción. Revise los datos e intente nuevamente."});return false;}
   setMessage({rowId,text:success});
   if(nextStatus){
    setTransitions(current=>({...current,[rowId]:{previous:row.invoiceStatus,next:nextStatus}}));
    advance(rowId);setDeletionNotice(`Comprobante ${rowId.slice(0,8)}: ${success}`);
   }
   if(pagination && !nextStatus) selectTicket(rowId);
   startTransition(()=>router.refresh());return true;
  } catch {setMessage({rowId,text:"No se pudo conectar con el servicio. Intente nuevamente."});return false;}
  finally {setBusy(false);}
 }
 async function save() {
  if(!row)return;const draft=drafts[row.rowId]??fromRow(row);
  let amount:number;try{amount=parseToCentavos(draft.amount.replace(",","."));}catch{setMessage({rowId:row.rowId,text:"Ingrese un importe válido, sin separador de miles y con hasta dos decimales."});return;}
  let body: unknown = {...draft,recipientMode:draft.recipientMode??row.recipientMode,taxRate:draft.taxRate ? Number(draft.taxRate) : null,cuit:draft.cuit.replace(/[ -]/g,""),amount};
  if (row.source) {
   let price: number;
   try { price=parseToCentavos((draft.unitPrice??"").replace(",",".")); } catch { setMessage({rowId:row.rowId,text:"Ingrese un precio unitario válido."}); return; }
   const concept=Number(draft.concept);
   body={revision:row.source.revision,date:draft.date,recipientMode:draft.recipientMode,recipientName:draft.name,recipientCuit:draft.recipientMode==="identified"?draft.cuit:"",description:draft.description,quantity:draft.quantity,unitPriceCentavos:price,totalCentavos:amount,concept,taxRate:draft.taxRate?Number(draft.taxRate):null,...(concept===1?{}:{serviceFrom:draft.serviceFrom,serviceTo:draft.serviceTo,paymentDue:draft.paymentDue})};
  }
  if(await run(row.source?`/api/invoices/${row.invoiceId}/excel-source`:`/api/rows/${row.rowId}/corrections`,body,"Correcciones guardadas. La revisión todavía no está confirmada.")){
   setEditing(current=>({...current,[row.rowId]:false}));setDrafts(current=>{const next={...current};delete next[row.rowId];return next;});
  }
 }
 async function permanentlyDelete() {
  if (!row || pending || !["PENDING","REVIEWED","REJECTED"].includes(row.invoiceStatus)) return;
  const target = row;
  const deletionPrompt=target.source?`Quitar la fila ${target.source.fileRow} de ${target.source.fileName} de la bandeja. Se conservarán los datos de origen, la referencia externa y la auditoría para impedir duplicados. No se emitirá esta factura. ¿Desea continuar?`:`Eliminar definitivamente el comprobante ${target.rowId.slice(0,8)}\nEmpresa: ${target.razonSocial}\nDestinatario: ${target.fields.name || "Sin identificar"}\nFecha: ${target.fields.date || "Sin identificar"} · Importe: ${money(target.fields.amount)}\n\nEsta acción es irreversible. Se eliminarán los datos extraídos y las facturas no fiscales asociadas. La imagen se eliminará si ningún otro comprobante la utiliza. Se conservará el historial de auditoría. ¿Desea continuar?`;
  if (!window.confirm(deletionPrompt)) return;
  setBusy(true);setMessage(null);setDeletionNotice("");
  try {
   const response = await fetch(target.source?`/api/invoices/${target.invoiceId}/excel-source`:`/api/rows/${target.rowId}`, {method:"DELETE"});
   const result = await response.json().catch(()=>null);
   if (!response.ok) {
    setMessage({rowId:target.rowId,text:response.status===409?"No se puede eliminar: el comprobante tiene actividad fiscal o cambió de estado. Actualice los datos.":response.status===401?"La sesión venció. Inicie sesión nuevamente.":"No se pudo eliminar el comprobante. Intente nuevamente."});return;
   }
   if (!result || !["complete","pending"].includes(result.cleanup)) {
    setMessage({rowId:target.rowId,text:"No se pudo confirmar el resultado. Actualice los datos antes de volver a intentar."});return;
   }
   removeReviewDraft(target.rowId);
   setDrafts(current=>{const next={...current};delete next[target.rowId];return next;});
   setEditing(current=>{const next={...current};delete next[target.rowId];return next;});
   setDeletedRows(current=>[...current,target.rowId]);
   advance(target.rowId);
   setDeletionNotice(target.source?"Fila Excel retirada de la bandeja. Se conservaron el origen y la referencia para impedir duplicados.":result.cleanup==="pending"?"Los datos del comprobante se eliminaron. La eliminación del archivo está pendiente y se reintentará automáticamente; todavía no se puede confirmar su eliminación definitiva.":"Comprobante eliminado definitivamente. Las imágenes compartidas con otros comprobantes y el historial de auditoría se conservaron.");
   startTransition(()=>router.refresh());
  } catch {setMessage({rowId:target.rowId,text:"No se pudo confirmar la eliminación. Actualice los datos y vuelva a intentar."});}
  finally {setBusy(false);}
 }
 function reject() {if(!row)return;const reason=window.prompt("Motivo del rechazo (obligatorio)");if(reason===null)return;if(!reason.trim()){setMessage({rowId:row.rowId,text:"Ingrese un motivo de rechazo."});return;}void run(`/api/invoices/${row.invoiceId}/reject`,{reason},"Comprobante rechazado; no se emitirá.","REJECTED");}
 const emitRow=currentRows.find(r=>r.rowId===approvalRow);
 const expectedApproval = emitRow && environment ? createApprovalSnapshot(
  { id:emitRow.rowId, ...emitRow },
  { cuit:emitRow.issuerCuit, razonSocial:emitRow.razonSocial, condicionIva:emitRow.issuerCondition, ptoVta:emitRow.ptoVta },
  environment,
 ) : null;
 const recipientKey = expectedApproval ? JSON.stringify(expectedApproval) : "";
 const currentCheck = recipientCheck?.key === recipientKey ? recipientCheck : null;
 const requiresRecipientCheck = expectedApproval?.recipientMode === "identified";
 function closeApproval() {
  recipientRequest.current++;
  setRecipientCheck(null);
  setApprovalRow(null);
  approval.current?.close();
 }
 async function checkRecipient() {
  if (!emitRow || !expectedApproval || !requiresRecipientCheck || currentCheck?.pending) return;
  const attempt = ++recipientRequest.current;
  setRecipientCheck({ key:recipientKey, pending:true });
  const finish = (result: { condition?:VerifiedRecipientCondition; error?:string }) => {
   if (attempt === recipientRequest.current) setRecipientCheck({ key:recipientKey, pending:false, ...result });
  };
  try {
   const response = await fetch(`/api/invoices/${emitRow.invoiceId}/approve`, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ preview:true, expected:expectedApproval }),
   });
   const data = await response.json().catch(() => null);
   if (response.ok && isVerifiedRecipientCondition(data?.recipientCondition)) finish({ condition:data.recipientCondition });
   else finish({ error:typeof data?.error === "string" ? data.error : "No se pudo verificar al destinatario en Padrón." });
  } catch {
   finish({ error:"No se pudo conectar con el servicio de consulta. Volvé a intentar." });
  }
 }
 function confirmApproval() {
  if (!emitRow || !expectedApproval || emitRow.rowId !== row?.rowId || (requiresRecipientCheck && !currentCheck?.condition)) return;
  const recipientCondition = currentCheck?.condition;
  closeApproval();
  void run(`/api/invoices/${emitRow.invoiceId}/approve`, { expected:expectedApproval, recipientCondition },
   "Aprobado. Pendiente de facturar; no se solicitó emisión.", "APPROVED");
 }
 const environmentLabel=environment==="production"?"Producción":environment==="homologacion"?"Homologación":"Entorno fiscal no disponible";
 const issuerList=[...new Map(rows.map(r=>[r.clientId,r])).values()];
 if(filter === "ready") return <ReadyWorkspace rows={visible} row={row} batchId={batchId} pagination={pagination} environment={environment} select={selectTicket} changeQueue={value=>{if(pagination)navigate({status:value});else setFilter(value);}} />;
 return <main className="page-content review-page">
  <div className="page-heading review-heading"><div><h1>Revisión de comprobantes</h1><p className="lede">El original de un lado. Tus decisiones del otro.</p></div><div className="heading-actions"><Link className="btn" href="/"><Plus size={16} aria-hidden="true" />Cargar comprobantes</Link></div></div>
  {batchId && <p className="draft-notice">Lote: {rows[0]?.batchName ?? batchId} · {pagination ? `${Object.values(pagination.counts).reduce((sum,value)=>sum+value,0)} tickets coincidentes` : `${rows.length} tickets cargados`} · <Link href="/batches">Volver a Lotes</Link></p>}
  {batchId && <EmissionControls key={`batch:${batchId}`} kind="batch" id={batchId} environment={environment} context={{batch:rows[0]?.batchName,issuer:rows[0]?.razonSocial,issuerCuit:rows[0]?.issuerCuit,pointOfSale:rows[0]?.ptoVta}} ready={(pagination?.counts.ready ?? currentRows.filter(item=>reviewQueue(item)==="ready").length)>0} />}
  {deletionNotice && <p className="draft-notice" role="status">{deletionNotice}</p>}
  {hasDirty && <p className="draft-notice" role="status">{dirtyIds.length} comprobante(s) con cambios sin guardar. Los borradores se conservan al cambiar de comprobante o filtro.</p>}
  <section className="review-filter-card" aria-label="Filtros de revisión">
   <div className="review-filters">
    <label className="search-field"><span className="sr-only">Buscar comprobante</span><span aria-hidden="true">Buscar</span><input type="search" placeholder="Nombre, CUIT, empresa o lote" value={query} disabled={pending} onChange={e=>setQuery(e.target.value)} onKeyDown={event=>{if(event.key==="Enter" && pagination){event.preventDefault();navigate({q:query});}}} /></label>
    <label className="issuer-select"><span>Empresa emisora</span><AppSelect value={issuer} disabled={pending} onValueChange={value=>{if(pagination)navigate({company:value==="all"?"":value,batch:""});else setIssuer(value);}} options={[{value:"all",label:"Todas las empresas"}, ...(pagination ? pagination.companies.map(company=>({value:company.id,label:company.name})) : issuerList.map(r=>({value:r.clientId,label:`${r.razonSocial} · CUIT ${r.issuerCuit} · PV ${r.ptoVta}`})))]} /></label>
    {pagination && <form className="review-query-controls" action="/review" onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);navigate({q:query,from:String(data.get("from")??""),to:String(data.get("to")??"")});}}>
     <label>Lote<AppSelect aria-label="Filtrar por lote" value={batchId??""} disabled={pending} onValueChange={value=>navigate({batch:value})} options={[{value:"",label:"Todos los lotes"}, ...pagination.batches.filter(batch=>!pagination.query.company || batch.clientId===pagination.query.company).map(batch=>({value:batch.id,label:batch.name}))]} /></label>
     <label>Desde<input type="date" name="from" defaultValue={pagination.query.from} key={`from:${pagination.query.from}`} /></label>
     <label>Hasta<input type="date" name="to" defaultValue={pagination.query.to} key={`to:${pagination.query.to}`} /></label>
     <button className="btn" type="submit" disabled={pending}>Aplicar filtros y búsqueda</button>
    </form>}
   </div>
   <div className="queue-filter" aria-label="Filtrar por estado">{([["pending","Por revisar"],["reviewed","Revisados"],["ready","Pendientes de facturar"],["processing","Procesando"],["problems","Con problemas"],["rejected","Rechazados"],["history","Historial"]] as const).map(([value,label])=><button type="button" key={value} aria-label={label} className={`filter-pill ${filter===value?"active":""}`} aria-pressed={filter===value} disabled={pending} onClick={()=>{if(pagination)navigate({status:value});else setFilter(value);}}>{label}{pagination && <span aria-hidden="true"> ({pagination.counts[value]})</span>}</button>)}</div>
   <div className="review-metrics"><span>{pagination ? `${Object.values(pagination.counts).reduce((sum,value)=>sum+value,0)} registros coincidentes · ${pagination.counts.pending} por revisar · ${pagination.counts.ready} pendientes de facturar` : `${currentRows.filter(item=>!deletedRows.includes(item.rowId)).length} registros cargados`}</span><span>Los filtros usan la fecha del comprobante de origen</span></div>
  </section>
  <div className="review-workbench">
   <aside className="queue" aria-label="Cola de revisión">
    <div className="queue-list" role="region" aria-label="Comprobantes de la bandeja" tabIndex={0}>
     {visible.map(item=><button type="button" key={item.rowId} className={`queue-item ${row?.rowId===item.rowId?"active":""}`} aria-pressed={row?.rowId===item.rowId} disabled={pending} onClick={()=>selectTicket(item.rowId)}>
      <div className="queue-row"><strong>{item.recipientMode === "consumer_final" ? "Consumidor Final" : item.fields.name || "Sin destinatario identificado"}</strong><span className="queue-amount">{item.fields.amount>0?money(item.fields.amount):"Importe sin extraer"}</span></div>
      <div className="queue-sub">{item.razonSocial}</div>
      <div className="queue-meta"><span className={`status-pill ${item.invoiceStatus==="REVIEWED"?"status-ready":"status-muted"}`}>{statusLabel(item)}</span><span>{item.fields.date || "Fecha sin identificar"}{dirtyIds.includes(item.rowId)?" · Sin guardar":""}</span></div>
     </button>)}
     {!visible.length&&<p className="queue-empty">No hay comprobantes para este filtro.</p>}
    </div>
    {pagination && <nav className="review-pagination" aria-label="Paginación de revisión"><p>{pagination.total} resultados · Página {pagination.page} de {pagination.pageCount}</p>{pagination.page>1 && <Link href={reviewHref(pagination.query,{page:pagination.page-1,ticket:"",selected:""})} scroll={false}>Anterior</Link>} {pagination.page<pagination.pageCount && <Link href={reviewHref(pagination.query,{page:pagination.page+1,ticket:"",selected:""})} scroll={false}>Siguiente</Link>}</nav>}
    <div className="queue-footer">Guardar ≠ confirmar revisión ≠ aprobar ≠ facturar</div>
   </aside>
  {row?<div className="work-area"><div className="work-content"><div className="review-original">{row.source?<ExcelProvenance source={row.source}/>:<ReceiptViewer key={row.rowId} rowId={row.rowId}/>}<div className="original-meta">Comprobante {row.rowId.slice(0,8)}<br/>{row.batchId ? <Link href={`/review?batch=${encodeURIComponent(row.batchId)}`}>{row.batchName ?? "Ver lote"}</Link> : "Sin lote"} · {row.source ? "Excel · datos estructurados sin imagen" : "Imagen original · OCR"}</div></div> <section className="review-details" aria-label="Datos extraídos"><div className="detail-body"><div className="work-identity"><FileText size={16} strokeWidth={1.6} aria-hidden="true" /><strong>Datos del comprobante</strong><span className="status-pill status-muted">{statusLabel(row)}</span></div><div className="detail-kicker"><span className="tiny-label">{filter==="history"?"Ticket original · solo lectura":"REVISIÓN DE DATOS"}</span></div><ol className="review-steps" aria-label="Etapas de revisión"><li className={`review-step ${row.status==="PENDING" || row.failed ? "current" : "done"}`} aria-current={row.status==="PENDING" || row.failed ? "step" : undefined}>1 · Datos</li><li className={`review-step ${row.invoiceStatus==="PENDING" ? (row.status==="PENDING" || row.failed ? "" : "current") : ["REVIEWED","APPROVED","QUEUED","EMITTING","EMIT_ERROR","EMIT_FAILED","EMITTED"].includes(row.invoiceStatus) ? "done" : ""}`.trim()} aria-current={row.invoiceStatus==="PENDING" && row.status!=="PENDING" && !row.failed ? "step" : undefined}>2 · Revisión</li><li className={`review-step ${row.invoiceStatus==="REVIEWED" ? "current" : ["APPROVED","QUEUED","EMITTING","EMIT_ERROR","EMIT_FAILED","EMITTED"].includes(row.invoiceStatus) ? "done" : ""}`.trim()} aria-current={row.invoiceStatus==="REVIEWED" ? "step" : undefined}>3 · Aprobación</li></ol><h2>{row.recipientMode === "consumer_final" ? "Consumidor Final" : row.fields.name||"Destinatario sin identificar"}</h2><div className="detail-summary">La empresa emisora y el destinatario son entidades distintas.</div><div className="issuer-block"><div><div className="issuer-caption">EMPRESA EMISORA · NO ES EL DESTINATARIO</div><strong>{row.razonSocial}</strong><small>CUIT {row.issuerCuit} · Punto de venta {String(row.ptoVta).padStart(4,"0")}</small></div><span className="lock-icon" aria-label="Emisor definido al cargar"><LockKeyhole size={16} strokeWidth={1.6} aria-hidden="true" /></span></div>
   {row.status==="PENDING"||row.failed?<div className="failed-state"><h3>{row.failed?"No se pudieron extraer los datos":"Esperando datos extraídos"}</h3><p>{row.failed ? "La extracción falló. La imagen guardada se conserva; puede reintentar sin subirla otra vez." : row.ocrScheduling === "unscheduled" ? "La carga está guardada, pero su programación OCR está pendiente. Puede recuperar el procesamiento sin volver a cargar el archivo." : row.ocrScheduling === "processing" ? "El OCR está procesando la imagen guardada. Si se interrumpe, la recuperación automática lo reprogramará después de 15 minutos." : "El OCR está programado. Actualice el estado para consultar el resultado."}</p>{row.failed && row.error && <p>Motivo: {row.error}</p>}{row.invoiceStatus === "PENDING" && (row.failed || row.ocrScheduling === "unscheduled") && <button type="button" className="btn btn-primary" disabled={pending} onClick={()=>void run(`/api/rows/${row.rowId}/retry`,undefined,"Programación OCR confirmada. La imagen guardada se procesará sin crear otro ticket.")}>{row.failed ? "Reintentar extracción" : "Recuperar procesamiento"}</button>}<button type="button" className="btn" disabled={pending} onClick={()=>startTransition(()=>router.refresh())}>Actualizar estado</button></div>:<><div className="detail-section-title">Destinatario / receptor</div><div className="field full"><label className="field-label" htmlFor="recipient-mode">Modo de destinatario</label>{editing[row.rowId]&&isEditable(row)?<AppSelect id="recipient-mode" value={(drafts[row.rowId]??fromRow(row)).recipientMode??row.recipientMode} disabled={pending} onValueChange={value=>update("recipientMode",value)} options={[{value:"consumer_final",label:"Consumidor Final"},{value:"identified",label:"Facturar a un CUIT"}]} />:<div className="read-value">{row.recipientMode === "consumer_final" ? "Consumidor Final" : "Facturar a un CUIT"}</div>}<p className="source-note">{row.recipientModeSource === "upload_default" ? "Modo predeterminado de la carga; no proviene del OCR." : row.recipientModeSource === "manual" ? "Modo seleccionado manualmente." : row.source ? "Modo indicado en la plantilla Excel." : "Modo conservado por migración; requiere nueva revisión."} Consultá la condición del CUIT en Padrón antes de aprobar. La aprobación requiere una condición verificable. Sin identificar: solo importes menores a $10.000.000. Para deducciones que requieren CUIT, no use el modo anónimo.</p></div><div className="detail-fields">{([['name','Nombre o razón social'],['cuit','CUIT del destinatario'],['date','Fecha del comprobante'],['amount','Importe total (ARS)']] as const).map(([key,label])=>{
    const draft=drafts[row.rowId]??fromRow(row);if(key==="cuit" && (editing[row.rowId]&&isEditable(row) ? draft.recipientMode??row.recipientMode : row.recipientMode)==="consumer_final")return null;const manual=row.manualFields.includes(key)||(key==="cuit"&&row.cuitSource==="manual");
    return <div className={`field ${key==="name"?"full":""}`} key={key}><label className="field-label" htmlFor={`review-${key}`}>{key === "name" && row.recipientMode === "consumer_final" ? (row.source?"Nombre de referencia (no receptor fiscal)":"Nombre extraído (solo referencia, no receptor fiscal)") : label}</label>{editing[row.rowId]&&isEditable(row)?<input id={`review-${key}`} type={key==="date"?"date":"text"} inputMode={key==="amount"?"decimal":key==="cuit"?"numeric":undefined} maxLength={key==="name"?200:key==="cuit"?13:undefined} value={draft[key]} disabled={pending} onChange={e=>update(key,e.target.value)}/>:<div id={`review-${key}`} className={`read-value ${key==="amount"?"amount":""}`}>{key==="amount"?money(row.fields.amount):key==="cuit"?(row.cuit||"Sin identificar"):row.fields[key]||"Sin identificar"}</div>}<div className="source-note">{manual?"Origen: corrección manual":key==="cuit"&&row.cuitSource==="registry"?"Origen: registro de pagadores":row.source?"Origen: Excel":"Origen: OCR"}</div></div>;
   })}{row.issuerCondition === "ri" && <div className="field"><label className="field-label" htmlFor="tax-rate">IVA de venta (productos gravados)</label>{editing[row.rowId]&&isEditable(row)?<AppSelect id="tax-rate" value={(drafts[row.rowId]??fromRow(row)).taxRate??""} disabled={pending} onValueChange={value=>update("taxRate",value)} options={[{value:"",label:"Seleccione la alícuota"},{value:"10.5",label:"10,5%"},{value:"21",label:"21%"},{value:"27",label:"27%"}]} />:<div className="read-value">{row.taxRate === null ? "Sin seleccionar" : `${row.taxRate}%`}</div>}<div className="source-note">Selección fiscal manual, no inferida del importe ni del OCR.</div></div>}<div className="field"><span className="field-label">Tipo de factura</span><div className="read-value">Se verifica antes de aprobar</div><div className="source-note">Según condición de IVA en ARCA; no es un dato de la imagen.</div></div></div>{row.source?<ExcelDetails source={row.source} draft={drafts[row.rowId]??fromRow(row)} editing={!!editing[row.rowId]&&isEditable(row)} disabled={pending} update={update}/>:<><p className="source-note">Solo productos (Concepto 1). No apruebe servicios, operaciones exentas ni ventas con tasas mixtas en este flujo.</p><p className="source-note">La fecha del comprobante no define la fecha de emisión fiscal.</p></>}</>}
   {row.possibleDuplicate && <div className="detail-alert" role="status"><div><strong>Posible ticket repetido · no es un archivo idéntico</strong><p>Coinciden fecha, importe e identidad cuando está disponible con otro ticket de esta empresa. Dos ventas legítimas pueden coincidir: compare los originales antes de decidir. Esta advertencia no rechaza, elimina, combina ni aprueba tickets.</p></div></div>}
   {["APPROVED","QUEUED","EMITTING","EMIT_ERROR","EMIT_FAILED","EMITTED"].includes(row.invoiceStatus) && <EmissionControls key={row.invoiceId} kind="invoice" id={row.invoiceId} environment={environment} context={{issuer:row.razonSocial,issuerCuit:row.issuerCuit,pointOfSale:row.ptoVta,recipient:row.recipientMode==="consumer_final"?"Consumidor Final":row.fields.name,recipientCuit:row.recipientMode==="identified"?row.cuit:null,amount:money(row.fields.amount),date:row.fields.date}} ready={row.invoiceStatus==="APPROVED"} />}
   </div><div className="detail-actions">{isEditable(row)?editing[row.rowId]?<><button type="button" className="btn btn-quiet" disabled={pending} onClick={cancel}>Cancelar</button><button type="button" className="btn btn-primary" disabled={pending} onClick={()=>void save()}>Guardar correcciones</button></>:<><button type="button" className="btn btn-quiet" disabled={pending} onClick={()=>{setEditing(current=>({...current,[row.rowId]:true}));setDrafts(current=>({...current,[row.rowId]:current[row.rowId]??fromRow(row)}));}}>Editar datos</button><button type="button" className="btn" disabled={pending || !!reviewBlockReason(row) || row.invoiceStatus!=="PENDING"} onClick={()=>void run(`/api/invoices/${row.invoiceId}/review`,undefined,"Revisión confirmada. La emisión todavía no fue aprobada.","REVIEWED")}>Confirmar revisión</button><button type="button" className="btn btn-primary" disabled={pending || !!reviewBlockReason(row) || row.invoiceStatus!=="REVIEWED"} title={row.invoiceStatus!=="REVIEWED"?"Primero debe confirmar la revisión":undefined} onClick={()=>{setApprovalRow(row.rowId);approval.current?.showModal();}}>Aprobar</button><button type="button" className="btn btn-danger" disabled={pending} onClick={reject}>Rechazar</button></>:<><span className="detail-actions-note">{statusLabel(row)} · Edición no disponible</span>{["PENDING","REVIEWED"].includes(row.invoiceStatus)&&<button type="button" className="btn btn-danger" disabled={pending} onClick={reject}>Rechazar</button>}</>}<button type="button" className="btn btn-danger" disabled={pending || !["PENDING","REVIEWED","REJECTED"].includes(row.invoiceStatus)} title={["PENDING","REVIEWED","REJECTED"].includes(row.invoiceStatus)?row.source?"Quitar de la bandeja conservando origen y referencia":"Eliminar datos y archivo sin posibilidad de recuperación":"No se puede eliminar un comprobante con actividad fiscal"} onClick={()=>void permanentlyDelete()}>{row.source?"Quitar fila de la bandeja":"Eliminar definitivamente"}</button></div>
   <p className="review-action-status" role="status">{pending ? "Procesando…" : message?.rowId === row.rowId ? message.text : ""}</p>
   {!editing[row.rowId] && reviewBlockReason(row) && <div className="detail-alert"><div><strong>No se puede confirmar</strong><p>{reviewBlockReason(row)}</p></div></div>}
   {row.invoiceStatus === "REVIEWED" && !editing[row.rowId] && environment && <details className="review-fiscal-details"><summary>Ver datos fiscales guardados</summary><FiscalPreview row={row} environment={environment} /></details>}
   </section></div></div>:<div className="work-area"><div className="work-empty"><h2>{rows.length?"No hay comprobantes en esta selección":"No hay comprobantes para revisar"}</h2><p>{rows.length?"Cambie la empresa o el filtro de búsqueda.":"Los comprobantes cargados aparecerán en esta bandeja."}</p><Link href="/">Cargar comprobantes</Link></div></div>}
  </div>
  <dialog ref={approval} className="approval-dialog" aria-labelledby="approval-title" onCancel={closeApproval}>
    <h2 id="approval-title">Aprobar y dejar pendiente de facturar</h2>
    <p>Aprobar no solicita emisión en ARCA.</p>
    {emitRow && <dl>
      <dt>Empresa emisora</dt><dd>{emitRow.razonSocial}<small>CUIT {emitRow.issuerCuit} · Punto de venta {String(emitRow.ptoVta).padStart(4,"0")}</small></dd>
      <dt>Destinatario</dt><dd>{emitRow.recipientMode === "consumer_final" ? "Consumidor Final" : emitRow.fields.name}<small>{emitRow.recipientMode === "consumer_final" ? "Sin identificar (documento 99 / 0)" : "CUIT " + emitRow.cuit}</small></dd>
      <dt>Importe total</dt><dd>{money(emitRow.fields.amount)}</dd>
      <dt>IVA de venta</dt><dd>{emitRow.issuerCondition === "ri" ? emitRow.taxRate + "%" : "No corresponde (Factura C)"}</dd>
      <dt>Concepto</dt><dd>{conceptLabel(emitRow.source?.data.concept ?? 1)}</dd>
      <dt>Entorno fiscal</dt><dd>{environmentLabel}</dd>
    </dl>}
    <div className="detail-alert">{environment ? "Entorno configurado: " + environmentLabel + "." : "Entorno fiscal no disponible."} Para emitir deberá confirmar una solicitud individual o del lote aprobado; podrá consultar los resultados por comprobante.</div>
    {requiresRecipientCheck && <div>
      <button type="button" className="btn" disabled={pending || currentCheck?.pending} onClick={() => void checkRecipient()}>
        {currentCheck?.pending ? "Consultando Padrón…" : "Consultar condición del destinatario"}
      </button>
      {currentCheck?.error && <p role="alert">{currentCheck.error}</p>}
    </div>}
    {emitRow && environment && <FiscalPreview row={emitRow} environment={environment} recipientCondition={currentCheck?.condition} />}
    <div className="approval-actions">
      <button type="button" className="btn" autoFocus onClick={closeApproval}>Cancelar</button>
      <button type="button" className="btn btn-primary" disabled={pending || !environment || !emitRow || emitRow.rowId !== row?.rowId || (requiresRecipientCheck && (!currentCheck?.condition || currentCheck.pending))} onClick={confirmApproval}>Confirmar aprobación</button>
    </div>
  </dialog>
 </main>;
}
