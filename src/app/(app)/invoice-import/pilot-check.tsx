"use client";

import React, { useEffect, useRef, useState } from "react";
import type { PilotPreview } from "@/lib/invoice-import/pilot-rehearsal";
import type { InvoiceOverrides, InvoiceSelection } from "@/lib/invoice-import/contract";
import { parseInvoiceAmount } from "@/lib/invoice-import/amounts";
import { Button } from "@/components/ui/button";
import styles from "./import-form.module.css";

const currency = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" });
const pesos = (cents: number) => currency.format(cents / 100);

export function PilotCheck({ pilot, file, overrides, selection, clientId }: {
  pilot: PilotPreview; file: File; overrides: InvoiceOverrides; selection: InvoiceSelection; clientId: string;
}) {
  const [issuer, setIssuer] = useState(false);
  const [sales, setSales] = useState(false);
  const [count, setCount] = useState("");
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState<"idle" | "checking" | "verified" | "stale" | "offline">("idle");
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const cents = parseInvoiceAmount(amount.trim().replace(",", "."));
  const matching = count === String(pilot.count) && cents === pilot.totalCents;
  const locked = status === "checking" || status === "verified" || status === "stale";
  const canVerify = pilot.binding && matching && issuer && sales && !locked;
  async function verify() {
    if (!canVerify || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setStatus("checking");
    const data = new FormData();
    data.append("file", file);
    data.append("overrides", JSON.stringify(overrides));
    data.append("selection", JSON.stringify(selection));
    data.append("pilotCheck", JSON.stringify({
      simulationOnly: true, checkedIssuer: issuer, checkedSales: sales, environment: pilot.environment,
      binding: pilot.binding, issuerCuit: pilot.issuerCuit, pointOfSale: pilot.pointOfSale,
      count: Number(count), totalCents: cents,
    }));
    try {
      const response = await fetch("/api/invoice-import/preview?clientId=" + encodeURIComponent(clientId),
        { method: "POST", body: data, signal: controller.signal });
      const result = await response.json();
      if (!controller.signal.aborted) setStatus(response.ok && result.simulationOnly === true && result.verified === true
        ? "verified" : "stale");
    } catch {
      if (!controller.signal.aborted) setStatus("offline");
    } finally { current.current = null; }
  }
  const { limits, groups } = pilot;
  return <details className={styles.simulation}>
    <summary>Ensayo del piloto A/B/C · {pilot.binding ? "Revisar y confirmar" : "Bloqueado"}</summary>
    <div className={styles.simulationBody}>
      <p><b>Producción · Facturación desactivada.</b> Este ensayo no importa ventas ni habilita la emisión.</p>
      <p>Máximos del piloto · {limits.maxInvoices} facturas · {pesos(limits.maxInvoiceCents)} por factura · {pesos(limits.maxBatchCents)} por lote</p>
      <p>{pilot.issuerName} · CUIT {pilot.issuerCuit} · Punto de venta {String(pilot.pointOfSale).padStart(5, "0")}</p>
      <p><b>{pilot.count} ventas nuevas por {pesos(pilot.totalCents)}</b> · A {groups.A.count} · B {groups.B.count} · C {groups.C.count} · Incluye todas las filas seleccionadas, aunque estén ocultas por un filtro.</p>
      {!pilot.binding ? <ul>{pilot.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul> : <>
        <fieldset className={styles.pilotChecks} disabled={locked}>
          <legend>Confirmación de prueba</legend>
          <label><input type="checkbox" checked={issuer} onChange={e => setIssuer(e.target.checked)} /> Revisé el emisor, el punto de venta y el entorno.</label>
          <label><input type="checkbox" checked={sales} onChange={e => setSales(e.target.checked)} /> Revisé los destinatarios, los tipos de factura y los importes.</label>
          <div>
            <label>Cantidad de facturas<input inputMode="numeric" autoComplete="off" value={count} onChange={e => setCount(e.target.value)} /></label>
            <label>Total en pesos sin separador de miles<input inputMode="decimal" autoComplete="off" value={amount} onChange={e => setAmount(e.target.value)} /></label>
          </div>
          {count && amount && !matching && <p>La cantidad o el total no coincide con el lote.</p>}
          <Button type="button" variant="outline" disabled={!canVerify} onClick={() => void verify()}>
            {status === "checking" ? "Verificando…" : "Validar ensayo sin emitir"}
          </Button>
        </fieldset>
        <p aria-live="polite">{status === "verified" ? "Ensayo validado. No se guardaron ventas ni se emitieron comprobantes."
          : status === "stale" ? "No se pudo validar el lote. Generá una nueva vista previa."
          : status === "offline" ? "Se perdió la conexión. Reintentá la verificación."
          : "Al validar se vuelven a consultar los CUIT identificados en Padrón."}</p>
      </>}
    </div>
  </details>;
}
