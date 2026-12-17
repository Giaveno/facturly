"use client";

import React, { useEffect, useRef, useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import { fiscalDate } from "@/domain/fiscal-date";
import { saveDownload } from "./save-download";
import styles from "./report-download.module.css";

export function MonthlyReport({ companyId }: { companyId: string }) {
  const [month, setMonth] = useState(() => fiscalDate().slice(0, 7));
  return <div className={styles.monthly}>
    <label>Mes del informe
      <input type="month" value={month} onChange={event => setMonth(event.target.value)} />
    </label>
    <ReportDownload key={month} query={month ? new URLSearchParams({ companyId, month }).toString() : ""} label="Resumen mensual" />
    <small>Solo producción. Incluye los comprobantes emitidos e importados disponibles en Facturly.</small>
  </div>;
}

export function ReportDownload({ query, label, sales }: { query: string; label: string; sales?: boolean }) {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    if (!query || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    try {
      const response = await fetch((sales ? "/api/reports/sales?" : "/api/reports?") + query, { signal: controller.signal });
      if (response.status === 404) return setError("No hay comprobantes para esta selección.");
      if (response.status === 409) return setError("Hay datos fiscales inconsistentes. Revisá el historial de la empresa.");
      if (!response.ok || response.headers.get("content-type") !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
        throw new Error("Invalid report response");
      }
      const filename = /filename="([a-zA-Z0-9-]+\.xlsx)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
      if (!filename) throw new Error("Invalid report filename");
      const blob = await response.blob();
      if (!controller.signal.aborted) saveDownload(blob, filename);
    } catch {
      setError("No se pudo descargar el Excel. Volvé a intentarlo.");
    } finally {
      active.current = null;
      setPending(false);
    }
  }

  return <div className={styles.report}>
    <button type="button" onClick={download} disabled={pending || !query} aria-busy={pending}>
      <FileSpreadsheet size={14} aria-hidden="true" />{pending ? "Generando Excel…" : label}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
