"use client";
import { emissionDiagnostic, emissionPhaseLabels } from "@/domain/emission-diagnostic";
import { fiscalDate } from "@/domain/fiscal-date";
import { AppSelect } from "@/components/ui/app-select";
import styles from "./emission-form.module.css";

import { useState, type FormEvent } from "react";

type Environment = "homologacion" | "production";
type Item = { descripcion: string; neto: string; alicuota: string };

interface FiscalError { code?: string | number; message?: string }

export function interpretEmissionResponse(data: Record<string, unknown>): { kind: "success" | "rejected" | "blocked" | "disabled"; text: string; retryAllowed: boolean } {
  const errors = Array.isArray(data.errors) ? data.errors : data.code ? [{ code: data.code, message: data.message ?? data.error }] : [];
  const detail = errors.map((error: FiscalError) => `${error.code ?? "ARCA"}: ${error.message ?? "Error fiscal"}`).join(" · ");
  const diagnostic = emissionDiagnostic(typeof data.errores === "string" ? data.errores : "");
  const storedError = diagnostic.phase ? `Fase: ${emissionPhaseLabels[diagnostic.phase] ?? diagnostic.phase}. Causa: ${diagnostic.cause}` : diagnostic.cause;
  const text = detail || storedError || (typeof data.error === "string" ? data.error : "") || (typeof data.message === "string" ? data.message : "") || "No se pudo emitir el comprobante.";
  if (data.code === "EMISSIONS_DISABLED") return { kind: "disabled", text: "La emisión está deshabilitada en este servidor (configuración)", retryAllowed: false };
  if (data.code === "EMISSIONS_HOMOLOGATION_REQUIRED") return { kind: "disabled", text, retryAllowed: false };
  if (data.estado === "aprobado") return { kind: "success", text: `Comprobante emitido${data.cae ? ` · CAE ${data.cae}` : ""}.`, retryAllowed: true };
  const blocked = data.estado === "incierto" || data.code === "SERIES_BLOCKED" || data.status === "incierto" || /serie bloqueada|incierto|conciliaci/i.test(String(text));
  return { kind: blocked ? "blocked" : "rejected", text: blocked ? `${text} No reintentes a ciegas: verificá la serie antes de continuar.` : text, retryAllowed: !blocked };
}

function newKey() {
  return crypto.randomUUID();
}

interface Company { id: string; razonSocial: string; cuit: string }

export default function EmissionForm({ environment, companies }: { environment: Environment; companies: Company[] }) {
  const [idempotencyKey, setIdempotencyKey] = useState(newKey);
  const [item, setItem] = useState<Item>({ descripcion: "", neto: "", alicuota: "21" });
  const [form, setForm] = useState({ empresaId: "", cbteTipo: "1", ptoVta: "1", concepto: "1", docTipo: "99", docNro: "0", condicionIvaReceptor: "5", fecha: fiscalDate() });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [retryAllowed, setRetryAllowed] = useState(true);

  const update = (name: string, value: string) => setForm((current) => ({ ...current, [name]: value }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !retryAllowed) return;
    setBusy(true);
    setFeedback(null);
    try {
      const netoCentavos = Math.round(Number(item.neto || 0) * 100);
      const alicuota = Number(item.alicuota);
      const ivaCentavos = Math.round(netoCentavos * alicuota / 100);
      const result = await fetch("/api/comprobantes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ ...form, ambiente: environment, idempotencyKey, cbteTipo: Number(form.cbteTipo), ptoVta: Number(form.ptoVta), concepto: Number(form.concepto), docTipo: Number(form.docTipo), condicionIvaReceptor: Number(form.condicionIvaReceptor), importeNetoCentavos: netoCentavos, importeIvaCentavos: ivaCentavos, importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: netoCentavos + ivaCentavos, items: [{ descripcion: item.descripcion, netoCentavos, ivaCentavos, exentoCentavos: 0, tributosCentavos: 0, totalCentavos: netoCentavos + ivaCentavos, alicuota }] }),
      });
      const data = await result.json().catch(() => ({}));
      const interpreted = interpretEmissionResponse(data);
      if (!result.ok || interpreted.kind !== "success") {
        setRetryAllowed(interpreted.retryAllowed);
        setFeedback({ kind: "error", text: interpreted.text });
        return;
      }
      setFeedback({ kind: "success", text: interpreted.text });
      setIdempotencyKey(newKey());
      setRetryAllowed(true);
    } catch {
      setFeedback({ kind: "error", text: "No se pudo conectar con el servicio. La clave se conserva para reintentar de forma segura." });
    } finally {
      setBusy(false);
    }
  }

  return <form className={`surface form-stack emission-form ${styles.form}`} onSubmit={submit} aria-label="Formulario de emisión">
    <p className={styles.keyNote}>Clave de idempotencia: <code>{idempotencyKey}</code>. Se reutiliza durante los reintentos de esta emisión.</p>
    <fieldset className={styles.section}><legend>Datos del comprobante</legend><div className={styles.fields}>
      <label className={styles.company}>Empresa emisora<AppSelect name="empresaId" required value={form.empresaId} onValueChange={value => update("empresaId", value)} placeholder="Seleccioná una empresa" options={companies.map(company => ({ value: company.id, label: `${company.razonSocial} · CUIT ${company.cuit}` }))} /></label>
      <label>CUIT emisor<input name="emisorCuit" inputMode="numeric" readOnly value={companies.find((company) => company.id === form.empresaId)?.cuit ?? ""} aria-readonly="true" /></label>
      <label>Tipo<AppSelect name="cbteTipo" value={form.cbteTipo} onValueChange={value => update("cbteTipo", value)} options={[{ value: "1", label: "Factura A" }, { value: "6", label: "Factura B" }, { value: "11", label: "Factura C" }]} /></label>
      <label>Concepto<AppSelect name="concepto" value={form.concepto} onValueChange={value => update("concepto", value)} options={[{ value: "1", label: "Productos" }, { value: "2", label: "Servicios" }, { value: "3", label: "Productos y servicios" }]} /></label>
      <label>Punto de venta<input name="ptoVta" type="number" min="1" required value={form.ptoVta} onChange={(e) => update("ptoVta", e.target.value)} /></label>
      <label>Fecha<input name="fecha" type="date" required value={form.fecha} onChange={(e) => update("fecha", e.target.value)} /></label>
    </div></fieldset>
    <fieldset className={styles.section}><legend>Destinatario</legend><div className={styles.fields}><label>Tipo de documento<input name="docTipo" inputMode="numeric" required value={form.docTipo} onChange={(e) => update("docTipo", e.target.value)} /></label><label>Número<input name="docNro" required value={form.docNro} onChange={(e) => update("docNro", e.target.value)} /></label><label>Condición IVA<input name="condicionIvaReceptor" inputMode="numeric" required value={form.condicionIvaReceptor} onChange={(e) => update("condicionIvaReceptor", e.target.value)} /></label></div></fieldset>
    <fieldset className={styles.section}><legend>Ítems e IVA</legend><div className={styles.itemFields}><label className={styles.description}>Descripción<input required value={item.descripcion} onChange={(e) => setItem({ ...item, descripcion: e.target.value })} /></label><label>Neto (pesos)<input type="number" min="0" step="0.01" required value={item.neto} onChange={(e) => setItem({ ...item, neto: e.target.value })} /></label><label>Alícuota IVA<AppSelect value={item.alicuota} onValueChange={value => setItem({ ...item, alicuota: value })} options={[{ value: "0", label: "0%" }, { value: "10.5", label: "10,5%" }, { value: "21", label: "21%" }, { value: "27", label: "27%" }]} /></label></div></fieldset>
    <div className={styles.footer}>
      <button type="submit" disabled={busy || !retryAllowed}>{busy ? "Emitiendo…" : "Emitir comprobante"}</button>
      {feedback && <p className={styles.feedback} role={feedback.kind === "error" ? "alert" : "status"}>{feedback.text}</p>}
    </div>
  </form>;
}
