"use client";
import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import { isPadronLookupReport, type PadronLookupReport } from "@/lib/padron/contract";
import FiscalProfileResult from "../../cuit-lookup/fiscal-profile-result";
import styles from "../../dashboard/dashboard.module.css";
export default function FiscalProfile({ cuit, fingerprint, environment }: { cuit: string; fingerprint: string | null; environment: ArcaEnvironment | null }) {
  const [report, setReport] = useState<PadronLookupReport | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  async function refresh() {
    if (active.current || !fingerprint || !environment) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setReport(null); setMessage(null);
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch("/api/padron/lookup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cuit, fingerprint }), signal: controller.signal });
      const body: unknown = await response.json();
      if (active.current !== controller) return;
      if (response.ok && isPadronLookupReport(body) && body.cuit === cuit.replace(/[\s-]/g, "") && body.fingerprint === fingerprint && body.environment === environment) setReport(body);
      else setMessage("No se pudo actualizar el perfil fiscal. Revisá las credenciales o esperá antes de reintentar. No se asignaron categoría ni actividades.");
    } catch {
      if (active.current === controller) setMessage("La consulta no está disponible. Esto no impide importar el historial XLSX.");
    } finally {
      clearTimeout(timeout);
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }
  return <section className={`surface ${styles.card}`} aria-labelledby="profile-title"><h2 id="profile-title">Perfil fiscal actual</h2><p>La actualización del perfil es explícita y no reconstruye categorías históricas.</p><p>Ambiente de consulta: {environment === "production" ? "Producción" : environment === "homologacion" ? "Homologación (datos de prueba, no situación real)" : "No configurado"}. El historial XLSX corresponde siempre a producción.</p>{!fingerprint || !environment ? <p>Consulta no disponible. Revisá las <Link href="/credentials">credenciales y el ambiente configurado</Link>. Podés importar Excel sin consultar ARCA.</p> : null}<button className="button secondary" type="button" disabled={busy || !fingerprint || !environment} onClick={() => { void refresh(); }}>{busy ? "Consultando…" : "Actualizar categoría y actividades"}</button><p role="status" aria-live="polite">{message ?? (busy ? "Consultando Constancia…" : "")}</p>{report ? <FiscalProfileResult report={report} /> : <p>Categoría y actividades: no disponibles hasta una consulta satisfactoria.</p>}<p>Escalas oficiales no configuradas</p></section>;
}
