"use client";

import React, { useEffect, useState } from "react";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import FiscalProfileResult from "./fiscal-profile-result";
import { HOMOLOGATION_DISCLAIMER } from "@/lib/padron/contract";
import { createLookupWorkflow, initialLookupState } from "./lookup-workflow";
import styles from "./lookup.module.css";

export default function LookupForm({ fingerprint, enabled, environment = "homologacion" }: { fingerprint: string | null; enabled: boolean; environment?: ArcaEnvironment }) {
  const [state, setState] = useState(initialLookupState);
  const [workflow] = useState(() => createLookupWorkflow(fingerprint ?? "", setState, (...args) => fetch(...args), environment));
  useEffect(() => { workflow.setFingerprint(fingerprint ?? ""); }, [workflow, fingerprint]);
  useEffect(() => { workflow.activate(); return () => workflow.dispose(); }, [workflow]);
  const report = state.report;
  return <section className={styles.lookup}>
    <div className={styles.notice}>
      <p role="note"><strong>{environment === "homologacion" ? HOMOLOGATION_DISCLAIMER : "Producción: datos fiscales reales"}</strong></p>
      <p>{environment === "homologacion" ? "Esta consulta autentica con las credenciales guardadas y solicita datos de prueba al Padrón. No acredita habilitación para facturar." : "Esta consulta autentica con las credenciales guardadas y solicita datos fiscales reales a Constancia. No acredita habilitación para facturar."}</p>
    </div>
    <div className={styles.workspace}>
    <form className={styles.form} aria-labelledby="lookup-label" onSubmit={event => { event.preventDefault(); if (enabled) void workflow.check(); }}>
      <label id="lookup-label" htmlFor="lookup-cuit">CUIT a consultar</label>
      <input id="lookup-cuit" name="cuit" type="text" inputMode="numeric" autoComplete="off" maxLength={32} value={state.cuit} onChange={event => workflow.setCuit(event.target.value)} placeholder="30-12345678-9" disabled={!enabled || !fingerprint} aria-describedby="lookup-help" required />
      <p id="lookup-help" className={styles.help}>Se admiten espacios y guiones. Se valida el dígito verificador antes de consultar. Espere 15 segundos entre consultas de CUIT diferentes.</p>
      <button type="submit" disabled={!enabled || !fingerprint || !state.cuit || state.checking}>{state.checking ? "Consultando Padrón…" : "Consultar condición frente al IVA"}</button>
    </form>
    <div className={styles.boundaries}>
      {!enabled ? <p className={styles.unavailable}>Disponible solo con ARCA_ENV=homologacion o production.</p> : !fingerprint ? <p className={styles.unavailable}>Cargue un certificado válido en Credenciales ARCA y actualice esta página.</p> : null}
      <p>Solo consulta: no crea clientes, pagadores ni comprobantes, no modifica inscripciones y no emite facturas.</p>
    </div>
    </div>
    {state.error ? <p className={styles.error} role="alert">{state.error}</p> : null}
    {report ? <div className={styles.result} role="status" aria-labelledby="lookup-result-title">
      <FiscalProfileResult report={report} />
    </div> : null}
  </section>;
}
