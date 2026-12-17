"use client";

import { useEffect, useState, type FormEvent } from "react";
import { CircleCheck, RefreshCw, TriangleAlert } from "lucide-react";
import type { fiscalControl } from "@/lib/emission/fiscal-alerts";
import type { previewDebitNote } from "@/lib/emission/debit-note";
import { AppSelect } from "@/components/ui/app-select";
import styles from "./control.module.css";

type Control = Awaited<ReturnType<typeof fiscalControl>>;
type Preview = Awaited<ReturnType<typeof previewDebitNote>>;
const clock = new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short", hour12: false });
const printable = (value: string) => value.split("-").reverse().join("/");
const pesos = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const endpoint = "/api/control-fiscal";

export default function FiscalControlPage() {
  const [data, setData] = useState<Control>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setData(undefined);
          setError(result.error || "No se pudo consultar el estado fiscal.");
        } else { setData(result); setError(""); }
      } catch {
        if (!controller.signal.aborted) {
          setError("Se interrumpió el monitoreo. Volvé a consultar el estado fiscal.");
          setData(undefined);
        }
      } finally {
        if (!controller.signal.aborted) {
          setChecking(false);
          timer = setTimeout(check, 60000);
        }
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);
  return <main className={`page-content ${styles.page}`}>
    <header className="page-heading">
      <div><h1>Control fiscal</h1><p className="lede">Consulta local · Actualización cada minuto mientras esta pantalla esté abierta.</p></div>
      <button className="button secondary" disabled={checking} onClick={() => {
        setChecking(true);
        setError("");
        setRefresh(value => value + 1);
      }}>
        <RefreshCw size={15} aria-hidden="true" />
        {checking ? "Actualizando…" : error ? "Reintentar" : "Actualizar"}
      </button>
    </header>
    {error ? <p role="alert"><TriangleAlert size={17} aria-hidden="true" />{error}</p> : !data ? <p className="surface" role="status">Consultando el estado fiscal…</p> : <>
      <section className="surface">
        <div className={styles.header}><h2>Alertas de {data.environment === "production" ? "producción" : "homologación"}</h2>
          <small>Última consulta · {clock.format(new Date(data.checkedAt))} ART</small></div>
        {data.expires && <p>Vencimiento del certificado · {clock.format(new Date(data.expires))} ART</p>}
        <div aria-live="polite">{data.alerts.length === 0
          ? <p className={styles.ok}><CircleCheck size={17} />Sin alertas locales pendientes</p>
          : data.alerts.map(alert => <p className={styles[alert.severity]} key={alert.code}>
              <TriangleAlert size={17} /><span><strong>{alert.severity === "critical" ? "Prioridad alta" : "Aviso"}</strong> · {alert.message}</span>
            </p>)}</div>
      </section>
      <DebitForm key={JSON.stringify([data.environment, ...data.companies.map(company => company.id).sort()])} control={data} />
    </>}
  </main>;
}

function DebitForm({ control }: { control: Control }) {
  const [preview, setPreview] = useState<Preview>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  function clear() { setPreview(undefined); setProblem(""); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    clear();
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", "x-fiscal-environment": control.environment },
        signal: AbortSignal.timeout(15000), body: JSON.stringify({ ...fields, type: Number(fields.type), point: Number(fields.point), number: Number(fields.number) }) });
      const result = await response.json();
      if (!response.ok) setProblem(result.error || "No se pudo validar la nota.");
      else if (result.environment !== control.environment) setProblem("Cambió el ambiente. Actualizá la pantalla.");
      else setPreview(result);
    } catch { setProblem("No se pudo consultar la factura. Volvé a intentar."); }
    finally { setBusy(false); }
  }
  return <section className="surface">
    <h2>Simular nota de débito</h2>
    <p>Usá una factura aprobada de Facturly. Esta vista previa no guarda cambios, reserva números ni solicita CAE.</p>
    {control.companies.length === 0 ? <div className="empty-state" role="status">
      <strong>No hay empresas disponibles</strong>
      <p>Para simular una nota necesitás una empresa emisora con una factura aprobada.</p>
    </div> : <form onSubmit={submit} onChange={clear} aria-busy={busy}>
      <fieldset disabled={busy} className={styles.fields}>
        <label className={styles.wide}>Empresa emisora
          <AppSelect name="company" required disabled={busy} defaultValue="" placeholder="Elegí una empresa"
            options={control.companies.map(company => ({ value: company.id, label: company.name }))} />
        </label>
        <label>Factura original
          <AppSelect name="type" required disabled={busy} defaultValue="" placeholder="Elegí el tipo" options={[
            { value: "1", label: "Factura A" }, { value: "6", label: "Factura B" }, { value: "11", label: "Factura C" },
          ]} />
        </label>
        <label>Punto de venta<input name="point" inputMode="numeric" pattern="[0-9]{1,5}" placeholder="00002" required /></label>
        <label>Número de factura<input name="number" inputMode="numeric" pattern="[0-9]{1,8}" placeholder="00000001" required /></label>
        <label>Fecha del hecho<input name="eventDate" type="date" required /></label>
        <label className={styles.wide}>Total adicional en pesos (IVA incluido si corresponde)<input name="amount" inputMode="decimal" placeholder="0,00" required /></label>
        <label className={styles.full}>Motivo del ajuste<input name="reason" maxLength={250} required placeholder="Ej. Diferencia de precio" /></label>
      </fieldset>
      <button className="button" disabled={busy}>{busy ? "Validando…" : "Ver nota sin emitir"}</button>
    </form>}
    {problem && <p role="alert"><TriangleAlert size={17} aria-hidden="true" />{problem}</p>}
    {preview && <div className={styles.result} role="status">
      <div className={styles.header}><h3>Nota de débito {preview.type === 2 ? "A" : preview.type === 7 ? "B" : "C"}</h3><strong>Sin validez fiscal</strong></div>
      <p>{preview.issuer} · Factura {String(preview.original.point).padStart(5, "0")}-{String(preview.original.number).padStart(8, "0")}</p>
      <p>{preview.reason} · Hecho del {printable(preview.eventDate)} · Nota del {printable(preview.date)}</p>
      {preview.serviceFrom && preview.serviceTo && preview.paymentDue && <p>Servicio del {printable(preview.serviceFrom)} al {printable(preview.serviceTo)} · Pago hasta {printable(preview.paymentDue)}</p>}
      <p>Neto {pesos.format(preview.net / 100)} · {preview.type === 12 ? "Sin IVA discriminado" : `IVA (${preview.rate}%) ${pesos.format(preview.iva / 100)}`}</p>
      <strong className={styles.total}>Total adicional {pesos.format(preview.total / 100)}</strong>
    </div>}
  </section>;
}
