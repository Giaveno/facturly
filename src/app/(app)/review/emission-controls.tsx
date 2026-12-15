"use client";

import type { BatchSummary } from "@/lib/emission/batch-summary";
import React, { useCallback, useEffect, useRef, useState } from "react";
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
  pilotBinding?: string;
  id: string;
  attempt: string;
  scope: string;
  invoiceIds: string[];
  dispatchedAt: string | null;
  failedAt?: string | null;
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

const currency = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });

export function BatchTotals({ summary }: { summary: BatchSummary }) {
  const { types, approved, pending, amounts } = summary;
  return <dl className={styles.context}>
    <dt>Aprobadas</dt><dd>{approved} · A {types.A} · B {types.B} · C {types.C}</dd>
    <dt>Sin aprobar</dt><dd>{pending}</dd>
    {amounts ? <>
      <dt>Neto</dt><dd>{currency.format(amounts.net / 100)}</dd>
      <dt>IVA</dt><dd>{currency.format(amounts.tax / 100)}</dd>
      <dt>Total aprobado</dt><dd>{currency.format(amounts.total / 100)}</dd>
    </> : approved > 0 && <><dt>Importes</dt><dd>Revisá los datos fiscales del lote.</dd></>}
  </dl>;
}

function RequestResults({ items, scheduled, stopped }: { items: RequestItem[]; scheduled: boolean; stopped: boolean }) {
  const { emitted, pending, problems } = countEmissionItems(items);
  const [expanded, setExpanded] = useState(false);
  return <>
    {items.length > 1 && <div className={styles.progress}>
      <progress aria-label="Comprobantes procesados" max={items.length} value={items.length - pending} />
      <span>{items.length - pending} de {items.length} procesados</span>
    </div>}
    <details className={styles.results} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{emitted} emitidas · {pending} pendientes · {problems} con problemas</summary>
    {expanded && <ul tabIndex={0} aria-label="Resultados por comprobante">{items.map(item => <li key={item.invoiceId}>Comprobante {item.invoiceId.slice(0, 8)}: {item.result ? emissionOutcomeLabel(item.result.outcome) : item.state === "processing" ? (stopped ? "Resultado por verificar" : "En emisión") : stopped ? "En pausa" : scheduled ? "En cola" : "Pendiente de programar"}{item.result?.error && <p>{item.result.error}</p>}</li>)}</ul>}
  </details></>;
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
  summary?: BatchSummary;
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
  const [enabled, setEnabled] = useState(false);
  const [summary, setSummary] = useState<BatchSummary>();
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("");
  const pendingIds = useRef(new Map<string, string>());
  const contexts = useRef(new Map<string, EmissionContext>());
  const pending = useRef(false);
  const version = useRef(0);
  const scope = `${kind}:${id}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [recovery, setRecovery] = useState<RequestView | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const endpoint = `/api/${kind === "invoice" ? "invoices" : "batches"}/${id}/emit`;
  const refresh = useCallback(async (targetScope = scope, targetEndpoint = endpoint) => {
    const token = ++version.current;
    const response = await fetch(targetEndpoint + "?summary=1", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok || !body || !Array.isArray(body.requests) || !body.requests.every(isRequestView)) throw new Error("Invalid request state");
    if (currentScope.current !== targetScope || token !== version.current) return;
    setEnabled(body.enabled === true);
    setSummary(body.summary ?? undefined);
    setRequests(body.requests);
    setLoaded(true);
  }, [endpoint, scope]);
  useEffect(() => {
    let active = true;
    setLoaded(false); setEnabled(false); setSummary(undefined); setRecovery(null); setRequests([]); setMessage(""); setConfirmation(null);
    void refresh().catch(() => {
      if (active) setMessage("No se pudo consultar la emisión. Actualice el estado antes de continuar.");
    });
    return () => { active = false; };
  }, [refresh]);

  const processing = requests.some(request => request.retryState === "active");
  useEffect(() => {
    if (!processing || busy || confirmation || recovery) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!active) return;
      if (!document.hidden && !pending.current) {
        try {
          await refresh();
          if (active) setMessage(previous => previous.startsWith("No se pudo actualizar el progreso") ? "" : previous);
        }
        catch { if (active) setMessage("No se pudo actualizar el progreso. Se volverá a consultar."); }
      }
      if (active) timer = setTimeout(poll, 4000);
    }
    timer = setTimeout(poll, 4000);
    return () => { active = false; clearTimeout(timer); };
  }, [processing, busy, confirmation, recovery, refresh]);

  const canStart = enabled && !processing && (kind === "invoice" ||
    (!!summary?.amounts && !summary.pending && summary.environment === environment));
  const [checkedIssuer, setCheckedIssuer] = useState(false);
  const [checkedSales, setCheckedSales] = useState(false);
  const confirmBatch = confirmation?.environment === "production" && confirmation.scope.startsWith("batch:");
  function open(request?: RequestView) {
    if (pending.current || !loaded || !enabled || (!request && !canStart) || !isExplicitArcaEnvironment(environment) || (request && request.confirmedEnvironment !== environment)) return;
    if (request && request.retryState !== "schedule" && request.retryState !== "retry") return;
    const targetScope = request?.scope ?? scope;
    if (!emissionRequestRoutes(scope, targetScope) || (request && kind === "invoice" && !request.invoiceIds.includes(id))) return;
    const currentContext = summary ? { batch: context.batch, issuer: summary.issuer, issuerCuit: summary.issuerCuit, pointOfSale: summary.pointOfSale, summary } : context;
    const originalContext = request ? {} : contexts.current.get(pendingIds.current.get(targetScope) ?? "") ?? currentContext;
    setCheckedIssuer(false);
    setCheckedSales(false);
    setConfirmation({ widgetScope: scope, scope: targetScope, context: { ...originalContext }, request, environment });
  }
  async function submit(snapshot: Confirmation) {
    if (!enabled || pending.current || currentScope.current !== snapshot.widgetScope) return;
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
      const response = await fetch(routes.post, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmed: true, confirmedEnvironment: snapshot.environment, requestId, retry: !!request, attempt: request?.attempt, checkedIssuer, checkedSales, batchBinding: request?.pilotBinding ?? snapshot.context.summary?.binding }) });
      const body: unknown = await response.json();
      const text = emissionSubmissionMessage(response.ok, body);
      if (currentScope.current === originalScope) {
        setMessage(text);
        await refresh(originalScope, routes.refresh).catch(() => {
          if (currentScope.current === originalScope) setMessage(`${text} No se pudo actualizar el estado.`);
        });
      }
      if (response.ok || (response.status === 409 && !request)) {
        pendingIds.current.delete(snapshot.scope);
        contexts.current.delete(requestId);
      }
      router.refresh();
    } catch { if (currentScope.current === originalScope) setMessage("No se pudo confirmar el resultado. Actualice el estado antes de reintentar; se conservará el identificador de solicitud."); }
    finally { pending.current = false; setBusy(false); }
  }
  async function recover(request: RequestView) {
    if (pending.current || enabled || kind !== "batch" || request.scope !== scope ||
        !environment || request.confirmedEnvironment !== environment) return;
    pending.current = true;
    setBusy(true);
    setRecovery(null);
    setMessage("Consultando los resultados guardados…");
    try {
      const response = await fetch("/api/batches/" + id + "/recover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmRecovery: true, requestId: request.id, attempt: request.attempt, environment }),
      });
      const result = await response.json();
      if (currentScope.current !== scope) return;
      setMessage(response.ok
        ? `Recuperadas: ${result.recovered} · Rechazadas: ${result.rejected} · Pendientes: ${result.pending} · Sin confirmar: ${result.unresolved}. La emisión sigue pausada.`
        : result.error ?? "Actualizá el estado antes de volver a intentar.");
    } catch {
      if (currentScope.current === scope) setMessage("Se perdió la conexión. Verificá el estado antes de volver a intentar.");
    } finally {
      if (currentScope.current === scope) {
        await refresh().catch(() => setMessage("Actualizá el estado del lote para comprobar la recuperación."));
        router.refresh();
      }
      pending.current = false;
      setBusy(false);
    }
  }

  const knownEnvironment = isExplicitArcaEnvironment(environment);
  const details = confirmation?.context;
  return <section className={styles.controls} aria-label={kind === "batch" ? "Emisión del lote" : "Emisión del comprobante"}>
    {summary && <>
      {summary.issuer && <p>{summary.issuer} · CUIT {summary.issuerCuit} · Punto de venta {String(summary.pointOfSale).padStart(4, "0")}</p>}
      <BatchTotals summary={summary} />
      {environment === "production" && summary.amounts && !summary.pending && !enabled &&
        <details><summary>Identificador del lote revisado</summary><code style={{ overflowWrap: "anywhere" }}>{summary.binding}</code>
          <p>Cambia al editar la selección o los datos fiscales. No habilita la emisión.</p></details>}
    </>}
    {loaded && !enabled && <p>Emisión desactivada</p>}
    {summary && summary.pending > 0 && <p>Completá la revisión antes de emitir el lote.</p>}
    {summary?.environment && summary.environment !== environment && <p>El entorno de aprobación difiere del entorno actual.</p>}
    <AlertDialog open={!!recovery} onOpenChange={open => { if (!open) setRecovery(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Recuperar lote interrumpido</AlertDialogTitle>
          <AlertDialogDescription>
            Se detendrá el intento seleccionado y se consultarán en ARCA los comprobantes con resultado incierto.
            Las ventas pendientes quedarán en pausa hasta que confirmes un reintento por separado.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {recovery && <>
          <p>{context.batch ?? id} · {environment === "production" ? "Producción" : "Homologación"}</p>
          <RetrySelectionSummary request={recovery} />
        </>}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction disabled={busy || enabled || !recovery} onClick={() => { if (recovery) void recover(recovery); }}>
            Recuperar sin emitir
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={!!confirmation} onOpenChange={value => { if (!value) setConfirmation(null); }}>
      {ready && (kind === "batch" || !requests.length) && <AlertDialogTrigger asChild><Button type="button" variant={kind === "batch" ? "outline" : "default"} size="lg" disabled={busy || !loaded || !knownEnvironment || !canStart} onClick={() => open()}>{kind === "batch" ? "Emitir lote" : "Emitir factura"}</Button></AlertDialogTrigger>}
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
        {details?.summary && <BatchTotals summary={details.summary} />}
        {confirmBatch && <fieldset>
          <legend>Confirmación del lote en producción</legend>
          <label><input type="checkbox" checked={checkedIssuer} onChange={e => setCheckedIssuer(e.target.checked)} /> Verifiqué la empresa y el punto de venta.</label>
          <label><input type="checkbox" checked={checkedSales} onChange={e => setCheckedSales(e.target.checked)} /> Revisé los destinatarios, la cantidad y los importes del lote original.</label>
        </fieldset>}
        <p className={styles.note}>Aprobar no emite. Confirmar solicita la emisión; el resultado fiscal se consulta después.</p>
        <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction disabled={busy || !enabled || !knownEnvironment || !confirmation || (confirmBatch && (!checkedIssuer || !checkedSales))} onClick={() => { if (confirmation) void submit(confirmation); }}>Confirmar solicitud</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {showRefresh && <Button type="button" variant="ghost" size="lg" disabled={busy} onClick={() => { if (pending.current) return; pending.current = true; setBusy(true); void refresh().then(() => { if (currentScope.current === scope) { setMessage(""); router.refresh(); } }).catch(() => { if (currentScope.current === scope) setMessage("No se pudo actualizar el estado de emisión."); }).finally(() => { pending.current = false; setBusy(false); }); }}>Actualizar emisión</Button>}
    <p role="status" className={styles.status}>{!knownEnvironment ? "Entorno fiscal no disponible." : message}</p>
    {requests.map(request => <div className={styles.request} key={request.id}>
      <p>Solicitud {request.id.slice(0, 8)} · {request.invoiceIds.length} comprobante(s) · {request.retryState === "done" ? "Finalizada" : request.failedAt ? "Intento detenido" : request.dispatchedAt ? "Programación confirmada" : "Programación pendiente"}</p>
      <RequestResults items={request.items} scheduled={!!request.dispatchedAt} stopped={!!request.failedAt} />
      {request.retryState === "active" && <p>El intento figura activo. El progreso se actualiza automáticamente.</p>}
      {kind === "batch" && request.scope === scope && request.confirmedEnvironment === environment && knownEnvironment && !enabled &&
        (request.retryState === "active" || request.retryState === "reconcile" || (request.retryState === "retry" && request.items.some(item => item.state === "processing" || item.result?.outcome === "failed_transient"))) &&
        <Button type="button" variant="outline" disabled={busy} onClick={() => setRecovery(request)}>Recuperar lote interrumpido</Button>}
      {request.retryState === "retry" && !enabled && <p>Las ventas pendientes quedan en pausa. El reintento requiere habilitar la emisión y confirmar por separado.</p>}
      {request.retryState === "reconcile" && <p>Hay reservas sin confirmar. Esperá a que termine el período de seguridad y volvé a consultar antes de reintentar.</p>}
      {request.retryState === "blocked" && <p>Esta solicitud no registra un entorno fiscal confirmado.</p>}
      {(request.retryState === "schedule" || request.retryState === "retry") && (request.confirmedEnvironment === null
        ? <p>Esta solicitud no registra un entorno fiscal confirmado. Consulte su estado; no se puede reintentar.</p>
        : request.confirmedEnvironment !== environment
          ? <p>Esta solicitud solo puede reintentarse en su entorno original: {request.confirmedEnvironment === "production" ? "Producción" : "Homologación"}.</p>
          : <Button type="button" variant="outline" size="lg" disabled={busy || !enabled} onClick={() => open(request)}>{request.retryState === "schedule" ? "Reintentar programación" : "Reintentar solicitud original"}</Button>)}
    </div>)}
  </section>;
}
