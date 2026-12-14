"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import { isExplicitArcaEnvironment } from "@/lib/emission/presentation-environment";
import { isUuid } from "@/lib/uuid";
import styles from "./emission-controls.module.css";

interface RequestItem {
  invoiceId: string;
  state: string;
  result: { outcome: string; error?: string } | null;
}
interface RequestView {
  id: string;
  attempt: string;
  scope: string;
  invoiceIds: string[];
  dispatchedAt: string | null;
  confirmedEnvironment: "production" | "homologacion" | null;
  retryState?: "blocked" | "done" | "active" | "schedule" | "reconcile" | "retry";
  items: RequestItem[];
}
function isRequestView(value: unknown): value is RequestView {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !("attempt" in value) || typeof value.attempt !== "string" || !("scope" in value) || typeof value.scope !== "string" || !("invoiceIds" in value) || !Array.isArray(value.invoiceIds) || !value.invoiceIds.every(id => typeof id === "string") || !("items" in value) || !Array.isArray(value.items) || !("dispatchedAt" in value) || (value.dispatchedAt !== null && typeof value.dispatchedAt !== "string")) return false;
  if (!("confirmedEnvironment" in value) || (value.confirmedEnvironment !== null && !isExplicitArcaEnvironment(value.confirmedEnvironment))) return false;
  if ("retryState" in value && !["blocked", "done", "active", "schedule", "reconcile", "retry"].includes(value.retryState as string)) return false;
  return value.items.every((item: unknown) => {
    if (!item || typeof item !== "object" || !("invoiceId" in item) || typeof item.invoiceId !== "string" || !("state" in item) || typeof item.state !== "string" || !("result" in item)) return false;
    return item.result === null || (typeof item.result === "object" && item.result !== null && "outcome" in item.result && typeof item.result.outcome === "string" && (!("error" in item.result) || typeof item.result.error === "string"));
  });
}
export function emissionOutcomeLabel(outcome: string) {
  const labels: Record<string, string> = { emitted: "Emitida", already_emitted: "Ya emitida", failed_transient: "No completada; consulte el estado antes de reintentar", failed_permanent: "Rechazada; requiere revisión fiscal", failed_collision: "Reserva en conflicto; requiere revisión fiscal" };
  return labels[outcome] ?? "Resultado no disponible";
}

export function emissionSubmissionMessage(ok: boolean, body: unknown): string {
  if (!ok) return body && typeof body === "object" && "error" in body && typeof body.error === "string"
    ? body.error : "No se pudo confirmar la solicitud. Consulte el estado antes de reintentar.";
  if (body && typeof body === "object" && "dispatched" in body) {
    if (body.dispatched === true || ("request" in body && isRequestView(body.request) && body.request.dispatchedAt)) {
      return "Solicitud programada. Consulte el estado para conocer el resultado fiscal.";
    }
    if (body.dispatched === false) return "Solicitud guardada; programación pendiente.";
  }
  return "No se pudo confirmar la programación. Actualice el estado.";
}

export function countEmissionItems(items: readonly RequestItem[]) {
  return items.reduce((counts, item) => {
    if (!item.result) counts.pending++;
    else if (item.result.outcome === "emitted" || item.result.outcome === "already_emitted") counts.emitted++;
    else counts.problems++;
    return counts;
  }, { emitted: 0, pending: 0, problems: 0 });
}

function RequestResults({ items, scheduled }: { items: RequestItem[]; scheduled: boolean }) {
  const { emitted, pending, problems } = countEmissionItems(items);
  const [expanded, setExpanded] = useState(false);
  return <details className={styles.results} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{emitted} emitidas · {pending} pendientes · {problems} con problemas</summary>
    {expanded && <ul tabIndex={0} aria-label="Resultados por comprobante">{items.map(item => <li key={item.invoiceId}>Comprobante {item.invoiceId.slice(0, 8)}: {item.result ? emissionOutcomeLabel(item.result.outcome) : item.state === "processing" ? "En emisión" : scheduled ? "En cola" : "Pendiente de programar"}{item.result?.error && <p>{item.result.error}</p>}</li>)}</ul>}
  </details>;
}

export interface EmissionContext {
  issuer?: string;
  issuerCuit?: string;
  pointOfSale?: number;
  recipient?: string;
  recipientCuit?: string | null;
  amount?: string;
  date?: string;
  batch?: string;
}
interface Props {
  kind: "invoice" | "batch";
  id: string;
  ready?: boolean;
  environment?: "production" | "homologacion";
  context?: EmissionContext;
  showRefresh?: boolean;
}
interface Confirmation {
  widgetScope: string;
  scope: string;
  context: EmissionContext;
  request?: RequestView;
  environment: "production" | "homologacion";
}
function parseScope(scope: string) {
  const [kind, id, ...rest] = scope.split(":");
  if ((kind !== "invoice" && kind !== "batch") || !id || !isUuid(id) || rest.length) return null;
  return { kind, id, endpoint: `/api/${kind === "invoice" ? "invoices" : "batches"}/${id}/emit` };
}

export function emissionRequestRoutes(widgetScope: string, targetScope: string) {
  const widget = parseScope(widgetScope);
  const target = parseScope(targetScope);
  return widget && target ? { post: target.endpoint, refresh: widget.endpoint } : null;
}

export function RetrySelectionSummary({ request }: { request: Pick<RequestView, "scope" | "invoiceIds" | "id" | "attempt"> }) {
  const target = parseScope(request.scope);
  if (!target) return null;
  return <dl className={styles.context}>
    <dt>{target.kind === "batch" ? "Lote original" : "Comprobante original"}</dt><dd>{target.id}</dd>
    <dt>Comprobantes en la solicitud</dt><dd>{request.invoiceIds.length}</dd>
    <dt>Solicitud</dt><dd>{request.id}</dd>
    <dt>Intento observado</dt><dd>{request.attempt}</dd>
  </dl>;
}

export default function EmissionControls({ kind, id, ready = false, environment, context = {}, showRefresh = true }: Props) {
  const router = useRouter();
  const [requests, setRequests] = useState<RequestView[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("");
  const pendingIds = useRef(new Map<string, string>());
  const contexts = useRef(new Map<string, EmissionContext>());
  const pending = useRef(false);
  const version = useRef(0);
  const scope = `${kind}:${id}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const endpoint = `/api/${kind === "invoice" ? "invoices" : "batches"}/${id}/emit`;
  async function refresh(targetScope = scope, targetEndpoint = endpoint) {
    const token = ++version.current;
    const response = await fetch(targetEndpoint);
    const body: unknown = await response.json();
    if (!response.ok || !body || typeof body !== "object" || !("requests" in body) || !Array.isArray(body.requests) || !body.requests.every(isRequestView)) throw new Error("Invalid request state");
    if (currentScope.current !== targetScope || token !== version.current) return;
    setRequests(body.requests);
    setLoaded(true);
  }
  useEffect(() => {
    const token = ++version.current;
    setLoaded(false); setRequests([]); setMessage(""); setConfirmation(null);
    void fetch(endpoint).then(async response => {
      const body: unknown = await response.json();
      if (!response.ok || !body || typeof body !== "object" || !("requests" in body) || !Array.isArray(body.requests) || !body.requests.every(isRequestView)) throw new Error("Invalid request state");
      if (token === version.current && currentScope.current === scope) { setRequests(body.requests); setLoaded(true); }
    }).catch(() => { if (token === version.current) setMessage("No se pudo consultar la emisión. Actualice el estado antes de continuar."); });
    return () => { ++version.current; };
  }, [endpoint, scope]);
  function open(request?: RequestView) {
    if (pending.current || !loaded || !isExplicitArcaEnvironment(environment) || (request && request.confirmedEnvironment !== environment)) return;
    if (request && request.retryState !== "schedule" && request.retryState !== "retry") return;
    const targetScope = request?.scope ?? scope;
    if (!emissionRequestRoutes(scope, targetScope) || (request && kind === "invoice" && !request.invoiceIds.includes(id))) return;
    const originalContext = request ? {} : contexts.current.get(pendingIds.current.get(targetScope) ?? "") ?? context;
    setConfirmation({ widgetScope: scope, scope: targetScope, context: { ...originalContext }, request, environment });
  }
  async function submit(snapshot: Confirmation) {
    if (pending.current || currentScope.current !== snapshot.widgetScope) return;
    if (snapshot.environment !== environment) {
      setConfirmation(null);
      setMessage("El entorno fiscal cambió. Revise el entorno antes de volver a confirmar.");
      return;
    }
    const request = snapshot.request;
    const routes = emissionRequestRoutes(snapshot.widgetScope, snapshot.scope);
    if (!routes) return;
    pending.current = true;
    const requestId = request?.id ?? pendingIds.current.get(snapshot.scope) ?? crypto.randomUUID();
    pendingIds.current.set(snapshot.scope, requestId);
    if (!request) contexts.current.set(requestId, snapshot.context);
    const originalScope = snapshot.widgetScope;
    setBusy(true); setMessage(""); setConfirmation(null);
    try {
      const response = await fetch(routes.post, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmed: true, confirmedEnvironment: snapshot.environment, requestId, retry: !!request, attempt: request?.attempt }) });
      const body: unknown = await response.json();
      const text = emissionSubmissionMessage(response.ok, body);
      if (currentScope.current === originalScope) {
        setMessage(text);
        await refresh(originalScope, routes.refresh).catch(() => {
          if (currentScope.current === originalScope) setMessage(`${text} No se pudo actualizar el estado.`);
        });
      }
      if (response.ok) pendingIds.current.delete(snapshot.scope);
      router.refresh();
    } catch { if (currentScope.current === originalScope) setMessage("No se pudo confirmar el resultado. Actualice el estado antes de reintentar; se conservará el identificador de solicitud."); }
    finally { pending.current = false; setBusy(false); }
  }
  const knownEnvironment = isExplicitArcaEnvironment(environment);
  const details = confirmation?.context;
  return <section className={styles.controls} aria-label={kind === "batch" ? "Emisión del lote" : "Emisión del comprobante"}>
    <AlertDialog open={!!confirmation} onOpenChange={value => { if (!value) setConfirmation(null); }}>
      {ready && (kind === "batch" || !requests.length) && <AlertDialogTrigger asChild><Button type="button" variant={kind === "batch" ? "outline" : "default"} size="lg" disabled={busy || !loaded || !knownEnvironment} onClick={() => open()}>{kind === "batch" ? "Emitir lote" : "Emitir factura"}</Button></AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{confirmation?.request ? "Reintentar selección original" : kind === "batch" ? "Emitir lote aprobado" : "Emitir factura seleccionada"}</AlertDialogTitle><AlertDialogDescription>{confirmation?.environment === "homologacion" ? "Homologación · PRUEBA sin validez fiscal. Esta confirmación solicita una emisión de prueba en ARCA." : "Producción · Esta acción puede generar comprobantes fiscales reales en ARCA. Confirme únicamente si desea emitirlos."}</AlertDialogDescription></AlertDialogHeader>
        {confirmation?.request ? <p>Se conserva la selección de la solicitud original. No se agregarán comprobantes.</p> : kind === "batch" ? <p>Se solicitarán todos los comprobantes aprobados del lote, incluidos los que no están visibles en esta página. Se rechazará si falta aprobar alguno. No es solo la selección visible.</p> : <p>Se solicitará únicamente esta factura aprobada.</p>}
        {confirmation?.request ? <RetrySelectionSummary request={confirmation.request} /> : <dl className={styles.context}>
          {details?.batch && <><dt>Lote</dt><dd>{details.batch}</dd></>}
          {details?.issuer && <><dt>Empresa emisora</dt><dd>{details.issuer}</dd></>}
          {details?.issuerCuit && <><dt>CUIT emisor</dt><dd>{details.issuerCuit}</dd></>}
          {details?.pointOfSale !== undefined && <><dt>Punto de venta</dt><dd>{String(details.pointOfSale).padStart(4, "0")}</dd></>}
          {details?.recipient && <><dt>Destinatario</dt><dd>{details.recipient}{details.recipientCuit ? ` · CUIT ${details.recipientCuit}` : ""}</dd></>}
          {details?.date && <><dt>Fecha</dt><dd>{details.date}</dd></>}
          {details?.amount && <><dt>Importe (ARS)</dt><dd>{details.amount}</dd></>}
        </dl>}
        <p className={styles.note}>Aprobar no emite. Confirmar solicita la emisión; el resultado fiscal se consulta después.</p>
        <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction disabled={busy || !knownEnvironment || !confirmation} onClick={() => { if (confirmation) void submit(confirmation); }}>Confirmar solicitud</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {showRefresh && <Button type="button" variant="ghost" size="lg" disabled={busy} onClick={() => { if (pending.current) return; pending.current = true; setBusy(true); void refresh().then(() => { if (currentScope.current === scope) { setMessage(""); router.refresh(); } }).catch(() => { if (currentScope.current === scope) setMessage("No se pudo actualizar el estado de emisión."); }).finally(() => { pending.current = false; setBusy(false); }); }}>Actualizar emisión</Button>}
    <p role="status" className={styles.status}>{!knownEnvironment ? "Entorno fiscal no disponible." : message}</p>
    {requests.map(request => <div className={styles.request} key={request.id}>
      <p>Solicitud {request.id.slice(0, 8)} · {request.invoiceIds.length} comprobante(s) · {request.dispatchedAt ? "Programación confirmada" : "Programación pendiente"}</p>
      <RequestResults items={request.items} scheduled={!!request.dispatchedAt} />
      {request.retryState === "active" && <p>En cola o en proceso. Actualice el estado.</p>}
      {request.retryState === "reconcile" && <p>Verifique los comprobantes pendientes de conciliación antes de reintentar.</p>}
      {request.retryState === "blocked" && <p>Esta solicitud no registra un entorno fiscal confirmado.</p>}
      {(request.retryState === "schedule" || request.retryState === "retry") && (request.confirmedEnvironment === null
        ? <p>Esta solicitud no registra un entorno fiscal confirmado. Consulte su estado; no se puede reintentar.</p>
        : request.confirmedEnvironment !== environment
          ? <p>Esta solicitud solo puede reintentarse en su entorno original: {request.confirmedEnvironment === "production" ? "Producción" : "Homologación"}.</p>
          : <Button type="button" variant="outline" size="lg" disabled={busy} onClick={() => open(request)}>{request.retryState === "schedule" ? "Reintentar programación" : "Reintentar solicitud original"}</Button>)}
    </div>)}
  </section>;
}
